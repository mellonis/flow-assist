// The events a server offers (SEP-3415): the person's subscriptions, the check against
// the event types the server lists, the event types' annotations, the captures an event
// carries, and the poll loop — one timer per subscription, its cursor on disk, its
// errors, its backoff and the trigger events it pushes.
import { McpError, type McpClient } from './client.ts';
import { cursorKey, cursorPath, readCursor, writeCursor } from './cursors.ts';
import type { ServerSpec } from './index.ts';
import { isHeaderMismatch, toolParams, type ParamSpec } from './params.ts';
import { SKILL_SEGMENT } from './skills.ts';
import type { Timers } from './timers.ts';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// One event type the server lists: its wire name, how it may be delivered (`poll` is the
// delivery this plugin speaks) and the schema its arguments mirror through `x-mcp-header`.
export type EventType = { name: string; delivery?: string[]; inputSchema?: Record<string, unknown> };

// One subscription the person wrote on a server's `events` block: the trigger rule it
// fires, the server's event type and the arguments the event's inputSchema takes.
export type EventSubscription = { rule: string; name: string; arguments: Record<string, unknown> };

// The subscriptions a server's spec carries, in the order they were written.
export function subscriptionsOf(spec: ServerSpec): EventSubscription[] {
  const events = spec.events;
  if (!isRecord(events)) return [];
  const out: EventSubscription[] = [];
  for (const [rule, entry] of Object.entries(events)) {
    if (!isRecord(entry) || typeof entry.name !== 'string' || entry.name === '') continue;
    out.push({ rule, name: entry.name, arguments: isRecord(entry.arguments) ? entry.arguments : {} });
  }
  return out;
}

// Which subscriptions the server can serve: a subscription whose event type it does not
// list, or lists without `poll` delivery, is dropped with one line and never polled.
export function checkSubscriptions(server: string, subs: readonly EventSubscription[], types: readonly EventType[], log: (line: string) => void): EventSubscription[] {
  const offered = new Map(types.map((t) => [t.name, t]));
  const kept: EventSubscription[] = [];
  for (const sub of subs) {
    const type = offered.get(sub.name);
    if (!type) {
      log(`${server}: events «${sub.rule}» — the server does not offer «${sub.name}»`);
      continue;
    }
    if (!type.delivery || !type.delivery.includes('poll')) {
      log(`${server}: events «${sub.rule}» — the server offers it without poll delivery`);
      continue;
    }
    kept.push(sub);
  }
  return kept;
}

// The listed event types that hold together: a nameless entry is dropped, and an event
// type whose `inputSchema` breaks the `x-mcp-header` constraints is excluded with one
// note, as a tool is.
export function goodEventTypes(types: readonly unknown[], note: (line: string) => void): EventType[] {
  const out: EventType[] = [];
  for (const raw of types) {
    if (!isRecord(raw) || typeof raw.name !== 'string' || raw.name === '') continue;
    const inputSchema = isRecord(raw.inputSchema) ? raw.inputSchema : undefined;
    const checked = toolParams(inputSchema);
    if (!checked.ok) {
      note(`event «${raw.name}» excluded — ${checked.reason}`);
      continue;
    }
    const type: EventType = { name: raw.name };
    if (Array.isArray(raw.delivery)) type.delivery = raw.delivery.filter((d): d is string => typeof d === 'string');
    if (inputSchema) type.inputSchema = inputSchema;
    out.push(type);
  }
  return out;
}

// What an event gives a trigger rule to capture: the top-level string, number and
// boolean fields of its `data` object; no `data`, or nothing scalar in it, is `{}`.
export function capturesOf(event: unknown): Record<string, unknown> {
  if (!isRecord(event) || !isRecord(event.data)) return {};
  const entries: Array<[string, unknown]> = [];
  for (const [name, value] of Object.entries(event.data)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') entries.push([name, value]);
  }
  return Object.fromEntries(entries);
}

export type StartEventsDeps = {
  server: string;
  client: McpClient;
  subs: readonly EventSubscription[];
  types: () => Promise<EventType[]>;
  timers: Timers;
  stateDir?: () => string | undefined;
  log: (line: string) => void;
  push: (event: { kind: string; payload: unknown }) => void;
  // The backoff a transport failure follows (`RETRY` in servers.ts), passed in so this
  // module reaches no further than the client and the pure helpers.
  retry: { delays: readonly number[]; every: number };
};

type Loop = {
  sub: EventSubscription;
  // Set when the server offers the subscription and the event type holds together.
  accepted: boolean;
  cursor: string | null;
  // The `x-mcp-header` annotations the event's `inputSchema` mirrors into headers.
  params: ParamSpec[];
  timer?: unknown;
  done: boolean;
  // How many transport failures in a row: the index into `RETRY`.
  backoff: number;
  truncated: boolean;
  mismatch: boolean;
};

// The poll loops for one connection's subscriptions, each on its own timer. A server
// whose key is not a valid skill-id segment is not polled at all — no listing, no poll,
// no timer and no cursor file — because no path is ever built from that key. `stop` ends
// every loop and clears its timers; the stored cursors stay on disk for the next run.
export function startEvents(deps: StartEventsDeps): { stop(): void } {
  const { server, client, subs, types, timers, stateDir, log, push, retry } = deps;
  if (!SKILL_SEGMENT.test(server)) {
    log(`${server}: events not polled — the server's name is not a valid skill-id segment`);
    return { stop() {} };
  }
  if (!subs.length) return { stop() {} };

  let stopped = false;
  let noDirSaid = false;
  const loops: Loop[] = subs.map((sub) => ({
    sub, accepted: false, cursor: null, params: [], done: false, backoff: 0, truncated: false, mismatch: false,
  }));

  const dirNow = (): string | undefined => stateDir?.();
  const fileOf = (sub: EventSubscription, dir: string): string => cursorPath(dir, server, cursorKey(sub.name, sub.arguments));

  function stop(): void {
    if (stopped) return;
    stopped = true;
    for (const loop of loops) {
      loop.done = true;
      if (loop.timer !== undefined) { timers.clear(loop.timer); loop.timer = undefined; }
    }
  }

  function arm(loop: Loop, ms: number): void {
    if (stopped || loop.done) return;
    if (loop.timer !== undefined) { timers.clear(loop.timer); loop.timer = undefined; }
    loop.timer = timers.set(() => { loop.timer = undefined; void poll(loop); }, ms);
  }

  // The cursor's home is resolved at each write, as the host's services are the moment's.
  // A file that cannot be written is not kept; the poll carries on regardless.
  function write(loop: Loop, cursor: string | null): void {
    const dir = dirNow();
    if (!dir) return;
    try { writeCursor(fileOf(loop.sub, dir), cursor); } catch { /* not kept */ }
  }

  function terminal(loop: Loop, err: unknown): void {
    if (loop.done) return;
    loop.done = true;
    if (loop.timer !== undefined) { timers.clear(loop.timer); loop.timer = undefined; }
    log(`${server}: events «${loop.sub.rule}» stopped — ${messageOf(err)}`);
  }

  // A transport failure: the line, not the server's answer. It backs off on the server's
  // retry schedule and polls again from the same cursor.
  function backoff(loop: Loop): void {
    const delay = loop.backoff < retry.delays.length ? retry.delays[loop.backoff]! : retry.every;
    loop.backoff++;
    arm(loop, delay);
  }

  async function poll(loop: Loop): Promise<void> {
    if (stopped || loop.done) return;
    if (!(await boot) || stopped || loop.done || !loop.accepted) return;
    let result: unknown;
    try {
      result = await client.pollEvents(loop.sub.name, loop.sub.arguments, loop.cursor, loop.params);
    } catch (err) {
      if (stopped || loop.done) return;
      // A HeaderMismatch says the mirrored headers do not match the event's schema:
      // re-read the event types once, rebuild the header plan and poll again at once; a
      // second mismatch in a row is terminal, as any other JSON-RPC error is.
      if (isHeaderMismatch(err)) {
        if (loop.mismatch) { terminal(loop, err); return; }
        loop.mismatch = true;
        try {
          const fresh = await types();
          if (stopped || loop.done) return;
          const type = fresh.find((t) => t.name === loop.sub.name);
          const checked = toolParams(type?.inputSchema);
          loop.params = checked.ok ? checked.params : [];
        } catch (again) {
          if (stopped || loop.done) return;
          if (isHeaderMismatch(again) || (again instanceof McpError && again.rpc === true)) { terminal(loop, again); return; }
          backoff(loop);
          return;
        }
        arm(loop, 0);
        return;
      }
      if (err instanceof McpError && err.rpc === true) {
        // The SEP's poll-mode termination: a stale cursor schema is dropped, any other
        // cursor stays for the next connect, and the subscription is done for good.
        if (err.code === -32026 && isRecord(err.data) && err.data.reason === 'schema_changed') write(loop, null);
        terminal(loop, err);
        return;
      }
      backoff(loop);
      return;
    }
    if (stopped || loop.done) return;
    const r = isRecord(result) ? result : {};
    for (const event of Array.isArray(r.events) ? r.events : []) {
      const eventId = isRecord(event) && typeof event.eventId === 'string' ? event.eventId : undefined;
      // A host bus that refuses one event loses that event, never the subscription: the
      // rest of the answer is read, the cursor kept and the next poll armed.
      try { push({ kind: loop.sub.rule, payload: { captures: capturesOf(event), ...(eventId !== undefined ? { eventId } : {}) } }); } catch { /* refused */ }
    }
    // An answer's cursor is the poll's new starting point, even when it is `null`: the
    // file says `null` too, so a restart starts where this poll left off.
    const cursor = typeof r.cursor === 'string' ? r.cursor : null;
    loop.cursor = cursor;
    write(loop, cursor);
    loop.backoff = 0;
    loop.mismatch = false;
    if (r.truncated === true && !loop.truncated) {
      loop.truncated = true;
      log(`${server}: events «${loop.sub.rule}» — the server dropped events beyond its retention`);
    }
    const next = typeof r.nextPollMs === 'number' && Number.isFinite(r.nextPollMs) ? Math.max(1000, r.nextPollMs) : 1000;
    arm(loop, r.hasMore === true ? 0 : next);
  }

  // The event types are read once per run, before any poll: a subscription the server
  // does not offer is refused with one line and never polled, and a listing that fails
  // leaves the subscription unpolled with one line saying why.
  const boot = (async (): Promise<boolean> => {
    let listed: EventType[];
    try {
      listed = await types();
    } catch (err) {
      if (!stopped) log(`${server}: events unavailable — ${messageOf(err)}`);
      return false;
    }
    if (stopped) return false;
    const accepted = checkSubscriptions(server, subs, listed, log);
    for (const loop of loops) {
      if (!accepted.includes(loop.sub)) continue;
      const type = listed.find((t) => t.name === loop.sub.name);
      const checked = toolParams(type?.inputSchema);
      loop.params = checked.ok ? checked.params : [];
      const dir = dirNow();
      if (dir) loop.cursor = readCursor(fileOf(loop.sub, dir)) ?? null;
      else if (!noDirSaid) {
        noDirSaid = true;
        log(`${server}: events — no plugin state directory, cursors are not kept`);
      }
      loop.accepted = true;
    }
    return true;
  })().catch((err) => {
    if (!stopped) log(`${server}: events unavailable — ${messageOf(err)}`);
    return false;
  });

  for (const loop of loops) arm(loop, 0);
  return { stop };
}
