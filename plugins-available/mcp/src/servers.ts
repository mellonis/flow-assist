// The servers over the run: each one's state, and getting it back when it is not there.
//
// A server is `connecting`, `connected`, `failed` or `disabled`. One that fails to
// connect — at start or later — or drops once connected (a call finds the line refused
// or reset or a gateway's 502/503/504, a stdio process exits; a call that timed out or
// got another 5xx or a 404 drops it only when a `ping` after it gets no answer either)
// is tried again in the background,
// after 5 s, 15 s and 60 s, then every 5 minutes, until it answers. A 401 or 403 is not
// tried again: that is the token, not the network, and the reason says so; `restart`
// tries it again once the person has fixed it. A server that connects hands its group
// to `onChange`, which puts it into the tool index (the plugin calls the host's
// `toolsChanged`); one that connects after its first attempt is said in the chat too.
// The first attempts run in the background (`start`): the app draws without them.
//
// Every attempt carries the server's generation: `disable`, `restart` and `remove` start
// a new one, and an attempt that finishes under an older generation lets go of what it
// made rather than bringing back a group the person has just turned off.
//
// The timers never hold the program open (unref'd, so `config set plugins.…` still
// exits), and `stop` clears them all — the plugin calls it when the program exits.

import { McpError, createMcpClient as createHttp, type ConnectInfo, type Fetcher, type McpClient, type McpTool } from './client.ts';
import { createStdioClient } from './stdio.ts';
import { DEFAULT_EXTENSIONS, EXT, supportedExtensions, type Era, type ExtensionName, type McpExtensions } from './extensions.ts';
import { inSeconds, specProblem, toolGroup, unknownReadOnly, type ServerSpec } from './index.ts';
import { goodEventTypes, startEvents, subscriptionsOf } from './events.ts';
import { bindSkill, listSkills as listServerSkills, type PluginSkill } from './skills.ts';
import { realTimers, type Timers } from './timers.ts';
export { realTimers };
export type { Timers };

export type ServerState = 'connecting' | 'connected' | 'failed' | 'disabled';

// When a server that is not there is tried again: after each of `delays` in turn, then
// every `every`.
export type RetrySchedule = { delays: number[]; every: number };
export const RETRY: RetrySchedule = { delays: [5_000, 15_000, 60_000], every: 300_000 };

type Group = ReturnType<typeof toolGroup>;

export type ServerView = {
  name: string;
  transport: 'http' | 'stdio';
  state: ServerState;
  // Why it failed, as the server or the line said it.
  reason?: string;
  // When it is tried next (a clock time), absent when it is not.
  nextAt?: number;
  // A 401/403: not tried again until `restart`.
  auth?: boolean;
  tools: McpTool[];
  // The tools that run without asking — the person's `readOnly`, or `trusted` and the
  // server's own read-only claim.
  readOnly: number;
  // The server's own name and version, once it answered.
  detail?: string;
  unknownReadOnly?: string[];
  // What the connection speaks and what it supports, once it answered: the era, the
  // protocol version it settled on, the extensions both sides declared, and how many
  // skills its last listing held. Each is set only when it has a value.
  era?: Era;
  protocolVersion?: string;
  extensions?: ExtensionName[];
  skillCount?: number;
};

type Entry = ServerView & {
  spec: ServerSpec;
  // The question in flight whether the server is there — one at a time.
  checking?: Promise<Verdict>;
  gen: number;
  attempt: number;
  timer?: unknown;
  client?: McpClient;
  group?: Group;
  // The skills the last `skills/list` offered, each bound to this connection's client.
  skillList: PluginSkill[];
  // The event loops this connection runs, if it serves the person's subscriptions.
  events?: { stop(): void };
  // `/command mcp remove` took it out of the run: a call from a turn that saw its tools is told
  // so, never that it came back.
  removed?: true;
};

export type ServerEvent =
  // It connected — `first` on the first attempt at it, else after a retry, a restart,
  // an enable, an add.
  | { kind: 'connected'; name: string; tools: number; first?: true }
  // It failed, on its first attempt (`first`) or later, or dropped.
  | { kind: 'failed'; name: string; reason: string; retryInMs?: number; auth?: boolean; first?: true }
  | { kind: 'dropped'; name: string; reason: string };

export type ManagerDeps = {
  fetch?: Fetcher;
  env?: Record<string, string | undefined>;
  schedule?: RetrySchedule;
  timers?: Timers;
  // Which extensions the client offers its servers; the clean defaults
  // (`DEFAULT_EXTENSIONS`) when absent.
  extensions?: McpExtensions;
  // The manager's own lines: the plugin hands in its `log`, so every line goes through
  // one prefix and one place.
  onLog?: (line: string) => void;
  // Something changed that the tool index or the list shows.
  onChange?: (event?: ServerEvent) => void;
  // The server's entry as the plugin's config has it NOW. `restart` and `enable` read
  // it before they connect, so a setting changed since build applies on that attempt;
  // absent (an older host), the entry the manager was built with stands.
  reread?: (name: string) => ServerSpec | undefined;
  // Where the event cursors live — the host's per-plugin directory. Absent (an older
  // host, or none given) leaves no cursor file and starts every subscription from now.
  stateDir?: () => string | undefined;
  // Where an event a server pushes goes — the host's plugin events. Absent drops them.
  push?: (event: { kind: string; payload: unknown }) => void;
};

const expand = (s: string, env: Record<string, string | undefined>) => s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, v: string) => env[v] ?? '');

// The reason a 401/403 is given: the server refused the credentials, so trying again
// would only be refused again.
export const authReason = (status: number) => `HTTP ${status} — the server refuses the token (headers), not tried again; fix it, then /command mcp restart`;

const isAuth = (e: unknown) => e instanceof McpError && (e.status === 401 || e.status === 403);
// A call that says the connection is gone, rather than that the call failed: the line
// refused or reset, a gateway's 502/503/504, a stdio process gone.
const TRANSPORT_STATUS = new Set([502, 503, 504]);
const isLost = (e: unknown) => e instanceof McpError && (e.lost === true || (e.status !== undefined && TRANSPORT_STATUS.has(e.status)));
// A call that failed in a way that may be the call's or the server's: no answer in time
// (a slow search), a server error, a 404 (the tool's own "not found", or a session the
// server forgot). The server is asked whether it is there (`ping`): an answer keeps it
// and the call's error goes to the model; a 404 to the ping too is the session, and a
// new one is started and the call made again, once; no answer drops it. Anything else —
// a 401, a 400 — is that call's error alone.
const isDoubt = (e: unknown) => e instanceof McpError && (e.timeout === true || (e.status !== undefined && (e.status >= 500 || e.status === 404)));
type Verdict = 'kept' | 'retry' | 'dropped';

export function createServerManager(servers: Array<{ name: string; spec: ServerSpec }>, deps: ManagerDeps = {}) {
  const env = deps.env ?? process.env;
  const schedule = deps.schedule ?? RETRY;
  const timers = deps.timers ?? realTimers;
  const ext = deps.extensions ?? DEFAULT_EXTENSIONS;
  const entries = new Map<string, Entry>();
  let stopped = false;

  // The manager's own lines go through the plugin's `log`, so every one of them carries
  // the same prefix and reaches the same place.
  const note = (line: string) => deps.onLog?.(line);

  const make = (name: string, spec: ServerSpec): Entry => ({
    name, spec, transport: spec.command !== undefined ? 'stdio' : 'http',
    state: spec.enabled === false ? 'disabled' : 'connecting', tools: [], readOnly: 0, skillList: [], gen: 0, attempt: 0,
  });
  for (const { name, spec } of servers) entries.set(name, make(name, spec));

  const changed = (event?: ServerEvent) => deps.onChange?.(event);

  // Lets go of whatever the server holds now: its timer, its client, its group.
  const letGo = (e: Entry) => {
    if (e.timer !== undefined) { timers.clear(e.timer); e.timer = undefined; }
    e.events?.stop();
    e.events = undefined;
    e.nextAt = undefined;
    const client = e.client;
    e.client = undefined;
    e.group = undefined;
    e.skillList = [];
    delete e.skillCount;
    try { client?.close(); } catch { /* already gone */ }
  };

  const clientFor = (e: Entry, gen: number): McpClient => {
    const { spec, name } = e;
    const timeouts = { timeoutMs: spec.timeoutMs, connectTimeoutMs: spec.connectTimeoutMs };
    // What the client declares to this server, where a line about what it met goes, and
    // the clock a task poll waits on.
    const protocol = { ...timeouts, extensions: ext, onNote: (line: string) => note(`${name}: ${line}`), timers };
    if (spec.command !== undefined) {
      return createStdioClient({
        name,
        command: spec.command,
        args: spec.args,
        env: Object.fromEntries(Object.entries(spec.env ?? {}).map(([k, v]) => [k, expand(String(v), env)])),
        ...protocol,
        onDead: (err) => lost(e, gen, err),
      });
    }
    return createHttp({
      url: expand(spec.url!, env),
      headers: Object.fromEntries(Object.entries(spec.headers ?? {}).map(([k, v]) => [k, expand(String(v), env)])),
      fetch: deps.fetch,
      ...protocol,
    });
  };

  // Tried again after the next delay of the schedule — never after a 401/403, never
  // for a server turned off, never once stopped.
  const retryLater = (e: Entry) => {
    if (stopped || e.auth || e.state === 'disabled') return undefined;
    const delay = e.attempt < schedule.delays.length ? schedule.delays[e.attempt]! : schedule.every;
    e.attempt++;
    e.nextAt = timers.now() + delay;
    const gen = e.gen;
    e.timer = timers.set(() => {
      e.timer = undefined;
      if (gen !== e.gen || stopped) return;
      void connect(e, true);
    }, delay);
    return delay;
  };

  const fail = (e: Entry, err: unknown, later: boolean) => {
    letGo(e);
    const auth = isAuth(err);
    e.state = 'failed';
    e.auth = auth || undefined;
    e.reason = auth ? authReason((err as McpError).status!) : (err as Error)?.message ?? String(err);
    e.tools = [];
    e.readOnly = 0;
    const retryInMs = retryLater(e);
    changed({ kind: 'failed', name: e.name, reason: e.reason, ...(retryInMs !== undefined ? { retryInMs } : {}), ...(auth ? { auth } : {}), ...(later ? {} : { first: true as const }) });
  };

  // A connected server's line went down (a call found it so, or its process exited):
  // its group goes — a tool that cannot work is not offered — and it is tried again.
  const lost = (e: Entry, gen: number, err: unknown) => {
    if (gen !== e.gen || e.state !== 'connected') return;
    e.gen++;
    letGo(e);
    const reason = isAuth(err) ? authReason((err as McpError).status!) : (err as Error)?.message ?? String(err);
    changed({ kind: 'dropped', name: e.name, reason });
    fail(e, err, true);
  };

  // What a connection turned out to speak and to support, recorded on the entry: the era,
  // the version it settled on, and the extensions both sides declared.
  const record = (e: Entry, info: ConnectInfo): ExtensionName[] => {
    e.era = info.era;
    e.protocolVersion = info.protocolVersion;
    e.extensions = supportedExtensions(info.era, ext, info.extensions);
    return e.extensions;
  };

  // The skills a connection that supports the skills extension lists, validated and bound
  // to its client; a connection that does not support them lists none. A listing that
  // fails does not take the connection down: its tools work, it lists no skills, and the
  // line says why.
  const listSkillsFor = async (e: Entry, client: McpClient, supported: readonly ExtensionName[]): Promise<PluginSkill[]> => {
    if (!supported.includes('skills')) return [];
    try {
      return listServerSkills(e.name, await client.listSkills(), note).map((r) => bindSkill(r, client));
    } catch (err) {
      note(`${e.name}: skills unavailable — ${(err as Error)?.message ?? String(err)}`);
      return [];
    }
  };

  // The event loops a connection that supports events runs for the person's
  // subscriptions: whatever loops an earlier connection left are stopped first, the loops
  // start only when the connection supports events and the server has subscriptions, and
  // the event types are read once inside `startEvents`. The handle lives on the entry, so
  // letting go of the server takes the timers with it.
  const startEventsFor = (e: Entry, client: McpClient, supported: readonly ExtensionName[]): void => {
    e.events?.stop();
    e.events = undefined;
    if (!supported.includes('events') || !e.spec.events) return;
    const subs = subscriptionsOf(e.spec);
    if (!subs.length) return;
    e.events = startEvents({
      server: e.name,
      client,
      subs,
      types: async () => goodEventTypes(await client.listEvents(), (line) => note(`${e.name}: ${line}`)),
      timers,
      stateDir: deps.stateDir,
      log: note,
      push: deps.push ?? (() => {}),
      retry: schedule,
    });
  };

  // Is the server there? One question at a time per server. A 404 to a legacy ping is a
  // session the server forgot: a new one is started (the client drops its session id),
  // and the call is made again. A modern connection has no session, so a 404 there is
  // the server gone. A server that does not answer is dropped with the ping's own reason.
  const check = (e: Entry, gen: number, client: McpClient & { forgetSession?: () => void }): Promise<Verdict> => {
    e.checking ??= (async (): Promise<Verdict> => {
      try {
        await client.ping();
        return 'kept';
      } catch (err) {
        if (err instanceof McpError && err.status === 404 && client.era === 'legacy' && client.forgetSession) {
          try {
            client.forgetSession();
            // The new connection is probed again, so what the entry records is the new
            // answer's: a server may have moved to another era or dropped an extension,
            // and its skills are listed again against the new connection.
            const info = await client.connect();
            if (gen !== e.gen) return 'dropped';
            const recorded = record(e, info);
            const skills = await listSkillsFor(e, client, recorded);
            // The listing is awaited, so a disable or a restart may land meanwhile: the
            // generation is checked again, as `connect()` checks its own await, so this
            // attempt never writes into an entry a later one owns or starts event loops on
            // a client it closed.
            if (gen !== e.gen) return 'dropped';
            e.skillList = skills;
            if (recorded.includes('skills')) e.skillCount = skills.length;
            else delete e.skillCount;
            // The new connection's events: loops an earlier connection ran are stopped,
            // and a connection that supports events starts its own from a fresh listing.
            startEventsFor(e, client, recorded);
            return 'retry';
          } catch (again) { lost(e, gen, again); return 'dropped'; }
        }
        lost(e, gen, err);
        return 'dropped';
      }
    })().finally(() => { e.checking = undefined; });
    return e.checking;
  };
  // What a call to a group that no longer answers is told.
  const notConnected = (e: Entry): string =>
    e.removed ? `${e.name} was removed by the person`
    : e.state === 'disabled' ? `${e.name} is disabled`
    : e.state === 'connected' ? `${e.name} was connected again since — call the tool again`
    : e.nextAt !== undefined ? `${e.name} is not connected — retrying in ${inSeconds(e.nextAt, timers.now())}`
    : `${e.name} is not connected — ${e.reason ?? 'no answer'}`;

  // One attempt. `later` — not the first: its success is news for the chat.
  async function connect(e: Entry, later: boolean): Promise<void> {
    const problem = specProblem(e.spec);
    if (problem) {
      letGo(e);
      e.tools = [];
      e.readOnly = 0;
      e.state = 'failed';
      e.reason = problem;
      changed({ kind: 'failed', name: e.name, reason: problem, ...(later ? {} : { first: true as const }) });
      return;
    }
    const gen = ++e.gen;
    letGo(e);
    e.state = 'connecting';
    e.reason = undefined;
    e.auth = undefined;
    if (later) changed();
    const client = clientFor(e, gen);
    e.client = client;
    try {
      // Both steps are bounded by `connectTimeoutMs` each.
      const info = await client.connect();
      const tools = await client.listTools();
      if (gen !== e.gen) { try { client.close(); } catch { /* gone */ } return; }
      // The skills the connection supports, listed once on every connect: a reconnect
      // reads a changed listing again, and each skill is bound to this connection's client.
      const skills = await listSkillsFor(e, client, supportedExtensions(info.era, ext, info.extensions));
      if (gen !== e.gen) { try { client.close(); } catch { /* gone */ } return; }
      const group = toolGroup(e.name, e.spec, client, tools, info.instructions, {
        onFail: (err) => {
          if (isLost(err)) { lost(e, gen, err); return 'dropped'; }
          return isDoubt(err) ? check(e, gen, client) : 'kept';
        },
        status: () => (gen === e.gen && e.state === 'connected' ? null : notConnected(e)),
        // Asked by the host once the group left its registry: a server that came back
        // without the tool has nothing to add — the host's own `is gone` answers, never a
        // "call the tool again" the call would only loop on.
        gone: () => (e.state === 'connected' && !e.removed ? null : notConnected(e)),
      });
      e.state = 'connected';
      e.attempt = 0;
      e.group = group;
      e.tools = tools;
      e.readOnly = group.tools.filter((t) => !t.write).length;
      e.detail = `${info.serverName ?? 'server'}${info.serverVersion ? ` ${info.serverVersion}` : ''}`;
      // What this connection turned out to speak and to support.
      const recorded = record(e, info);
      e.skillList = skills;
      if (recorded.includes('skills')) e.skillCount = skills.length;
      const unknown = unknownReadOnly(e.spec, tools);
      e.unknownReadOnly = unknown.length ? unknown : undefined;
      changed({ kind: 'connected', name: e.name, tools: tools.length, ...(later ? {} : { first: true as const }) });
      // The person asked for events and this server cannot serve them: the connection
      // stays, its tools work, and the line is said once per connect.
      if (ext.events && !recorded.includes('events'))
        note(`${e.name}: events unavailable — ${info.era === 'legacy' ? 'the server is legacy' : `the server does not advertise ${EXT.events}`}`);
      startEventsFor(e, client, recorded);
    } catch (err) {
      if (gen !== e.gen) return;
      // A server started as a command that did not make it through the handshake is
      // stopped, not left running for nothing.
      e.client = undefined;
      try { client.close(); } catch { /* gone */ }
      fail(e, err, later);
    }
  }

  const get = (name: string) => entries.get(name);
  // The entry the config has now, taken on by a restart or an enable — the transport
  // label follows it, so the list never says `http` for a server now run as a command.
  const adopt = (e: Entry, spec: ServerSpec): void => {
    e.spec = spec;
    e.transport = spec.command !== undefined ? 'stdio' : 'http';
  };

  return {
    // The first attempt at every server not turned off, all at once; it settles once
    // each has connected or failed. Nobody waits for it but the one-shot prompt and the
    // CLI (the plugin's `ready`). A server that fails here is tried again in the
    // background.
    async start(): Promise<void> {
      await Promise.all([...entries.values()].filter((e) => e.state !== 'disabled').map((e) => connect(e, false)));
    },
    // The groups of the servers connected now, in the order they are configured.
    groups(): Group[] {
      return [...entries.values()].flatMap((e) => (e.state === 'connected' && e.group ? [e.group] : []));
    },
    list(): ServerView[] {
      return [...entries.values()].map(({ spec: _s, gen: _g, attempt: _a, timer: _t, client: _c, group: _gr, skillList: _sl, events: _ev, checking: _ch, ...view }) => ({ ...view }));
    },
    // The skills of the servers connected now, in the order they are configured.
    skills(): PluginSkill[] {
      return [...entries.values()].flatMap((e) => e.skillList);
    },
    has: (name: string) => entries.has(name),
    // Off at once: its group goes, a stdio process is stopped, no retry is left.
    disable(name: string): boolean {
      const e = get(name);
      if (!e) return false;
      e.gen++;
      letGo(e);
      e.state = 'disabled';
      e.reason = undefined;
      e.auth = undefined;
      e.attempt = 0;
      e.tools = [];
      e.readOnly = 0;
      changed();
      return true;
    },
    // On again: connected now, and tried again as ever when it does not answer. The
    // server's entry is read again from the config, so a cap changed since start applies.
    enable(name: string): Promise<void> | null {
      const e = get(name);
      if (!e) return null;
      e.attempt = 0;
      const now = deps.reread?.(name);
      if (now) adopt(e, now);
      e.spec = { ...e.spec, enabled: true };
      return connect(e, true);
    },
    // Now, whatever it is doing — the backoff starts over, and the entry is read again
    // from the config so a cap changed since start applies.
    restart(name: string): Promise<void> | null {
      const e = get(name);
      if (!e || e.state === 'disabled') return null;
      e.attempt = 0;
      const now = deps.reread?.(name);
      if (now) adopt(e, now);
      return connect(e, true);
    },
    add(name: string, spec: ServerSpec): Promise<void> {
      const e = make(name, spec);
      entries.set(name, e);
      changed();
      return connect(e, true);
    },
    remove(name: string): boolean {
      const e = get(name);
      if (!e) return false;
      e.gen++;
      letGo(e);
      e.removed = true;
      entries.delete(name);
      changed();
      return true;
    },
    // Every timer cleared and every client let go: the program is ending.
    stop(): void {
      stopped = true;
      for (const e of entries.values()) { e.gen++; letGo(e); }
    },
  };
}
export type ServerManager = ReturnType<typeof createServerManager>;
