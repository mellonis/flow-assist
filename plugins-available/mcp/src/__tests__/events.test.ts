// The events a server offers (SEP-3415): the canonical cursor key and its files, the
// subscription check, the event types' annotations, the captures, and the poll loop's
// timers, errors and pushes — plus the server key that is not polled at all.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { createMcpClient, type Fetcher, type McpClient } from '../client.ts';
import { canonicalJson, cursorKey, cursorPath, readCursor, writeCursor } from '../cursors.ts';
import { capturesOf, checkSubscriptions, goodEventTypes, startEvents, subscriptionsOf, type EventSubscription, type EventType } from '../events.ts';
import { EXT, PROTOCOL_MODERN } from '../extensions.ts';
import type { ServerSpec } from '../index.ts';
import { RETRY } from '../servers.ts';
import { fakeTimers } from './fixtures/fake-timers.ts';

const dirs: string[] = [];
const tempDir = (): string => { const dir = mkdtempSync(join(tmpdir(), 'mcp-events-')); dirs.push(dir); return dir; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const issueUpdated: EventType = {
  name: 'issue.updated',
  delivery: ['poll'],
  inputSchema: { type: 'object', properties: { repo: { type: 'string', 'x-mcp-header': 'Repo' } } },
};

type PollAnswer =
  | { result: Record<string, unknown> }
  | { error: { code: number; message: string; data?: unknown } }
  | { status: number };

// A modern MCP server that offers events: `events/list` answers `box.types`, and
// `events/poll` answers whatever `box.answer` says for the poll's index.
function eventServer(opts: { types?: unknown[] } = {}) {
  const box = {
    types: (opts.types ?? [issueUpdated]) as unknown[],
    listCalls: 0,
    polls: [] as Array<{ params: { name: string; arguments: Record<string, unknown>; cursor: string | null }; headers: Record<string, string> }>,
    answer: (_n: number): PollAnswer => ({ result: {} }),
  };
  const fetch: Fetcher = async (_url, init) => {
    const body = JSON.parse(String(init.body)) as { id?: number; method: string; params?: any };
    const headers = (init.headers ?? {}) as Record<string, string>;
    if (body.id === undefined) return new Response(null, { status: 202 });
    if (body.method === 'server/discover')
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { supportedVersions: [PROTOCOL_MODERN], capabilities: { tools: {}, extensions: { [EXT.events]: {} } } } });
    if (body.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: body.id, result: { tools: [] } });
    if (body.method === 'events/list') {
      box.listCalls++;
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { events: box.types } });
    }
    if (body.method === 'events/poll') {
      const n = box.polls.length;
      box.polls.push({ params: body.params, headers });
      const answer = box.answer(n);
      if ('status' in answer) return new Response('down', { status: answer.status });
      if ('error' in answer) return Response.json({ jsonrpc: '2.0', id: body.id, error: answer.error });
      return Response.json({ jsonrpc: '2.0', id: body.id, result: answer.result });
    }
    return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: `Method not found: ${body.method}` } });
  };
  return { box, fetch };
}

async function modernClient(fetch: Fetcher): Promise<McpClient> {
  const client = createMcpClient({ url: 'http://x', fetch, extensions: { skills: false, tasks: false, events: true } });
  await client.connect();
  return client;
}

// Runs pending microtasks and then the fake clock, so a fetch chain the timer started
// settles before the assertions read it.
async function tick(t: ReturnType<typeof fakeTimers>, ms = 0): Promise<void> {
  await Bun.sleep(2);
  await t.advance(ms);
  await Bun.sleep(5);
}

const SPEC: ServerSpec = { url: 'http://x', events: { issue_updated: { name: 'issue.updated', arguments: { repo: 'flow-assist' } } } };

function depsFor(client: McpClient, t: ReturnType<typeof fakeTimers>, over: Partial<Parameters<typeof startEvents>[0]> = {}) {
  const lines: string[] = [];
  const pushed: Array<{ kind: string; payload: unknown }> = [];
  const spec = SPEC;
  const deps = {
    server: 'tracker',
    client,
    subs: subscriptionsOf(spec),
    types: async (): Promise<EventType[]> => goodEventTypes(await client.listEvents(), (line) => lines.push(`tracker: ${line}`)),
    timers: t.timers,
    log: (line: string) => lines.push(line),
    push: (event: { kind: string; payload: unknown }) => pushed.push(event),
    retry: RETRY,
    ...over,
  };
  return { deps, lines, pushed };
}

describe('the cursor key and its files', () => {
  test('canonicalJson sorts object keys at every depth and writes no spaces', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: 2 } })).toBe('{"a":{"c":2,"d":[3,{"y":2,"z":1}]},"b":1}');
    expect(canonicalJson({ arguments: { repo: 'x' }, name: 'e' })).toBe('{"arguments":{"repo":"x"},"name":"e"}');
  });

  test('cursorKey is the sha256 of the canonical arguments and name, stable under key order', () => {
    const args = { repo: 'flow-assist', nested: { b: 2, a: 1 } };
    const expected = createHash('sha256').update(canonicalJson({ arguments: args, name: 'issue.updated' })).digest('hex');
    expect(cursorKey('issue.updated', args)).toBe(expected);
    expect(cursorKey('issue.updated', { nested: { a: 1, b: 2 }, repo: 'flow-assist' })).toBe(expected);
    expect(cursorKey('issue.closed', args)).not.toBe(expected);
    expect(cursorKey('issue.updated', { ...args, repo: 'other' })).not.toBe(expected);
    expect(cursorKey('issue.updated', {})).toBe(createHash('sha256').update(canonicalJson({ arguments: {}, name: 'issue.updated' })).digest('hex'));
  });

  test('cursorPath is <dir>/events/<server>/<key>.json and refuses a server key that is not a segment', () => {
    const dir = tempDir();
    expect(cursorPath(dir, 'tracker', 'k1')).toBe(join(dir, 'events', 'tracker', 'k1.json'));
    expect(cursorPath(dir, 'a.b', 'k1')).toBe(join(dir, 'events', 'a.b', 'k1.json'));
    for (const bad of ['a/b', '../x', '..', '']) {
      expect(() => cursorPath(dir, bad, 'k1')).toThrow(`not a server key: ${bad}`);
    }
    expect(existsSync(join(dir, 'events'))).toBe(false);
  });

  test('a cursor file reads its string, null for cursor null, and undefined when missing or corrupt', () => {
    const dir = tempDir();
    const file = join(dir, 'events', 'tracker', 'k1.json');
    expect(readCursor(file)).toBeUndefined();
    writeCursor(file, 'c1');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ cursor: 'c1' });
    expect(readCursor(file)).toBe('c1');
    writeCursor(file, null);
    expect(readCursor(file)).toBeNull();
    writeFileSync(file, 'not json');
    expect(readCursor(file)).toBeUndefined();
    writeFileSync(file, JSON.stringify({ cursor: 5 }));
    expect(readCursor(file)).toBeUndefined();
    // The write goes through a temporary file beside it and leaves none behind.
    writeCursor(file, 'c2');
    expect(readdirSync(join(dir, 'events', 'tracker'))).toEqual(['k1.json']);
  });
});

describe('subscriptions and event types', () => {
  test('subscriptionsOf maps the events block to rule, name and arguments, an omitted arguments being {}', () => {
    expect(subscriptionsOf({ url: 'x', events: { issue_updated: { name: 'issue.updated' }, closed: { name: 'issue.closed', arguments: { a: 1 } } } })).toEqual([
      { rule: 'issue_updated', name: 'issue.updated', arguments: {} },
      { rule: 'closed', name: 'issue.closed', arguments: { a: 1 } },
    ]);
    expect(subscriptionsOf({ url: 'x' })).toEqual([]);
  });

  test('a missing event type and one without poll delivery are refused with the spec lines; a poll one survives', () => {
    const logs: string[] = [];
    const subs: EventSubscription[] = [
      { rule: 'issued', name: 'issue.updated', arguments: {} },
      { rule: 'missing', name: 'nope', arguments: {} },
      { rule: 'pushed', name: 'issue.pushed', arguments: {} },
      { rule: 'nodelivery', name: 'issue.bare', arguments: {} },
    ];
    const types: EventType[] = [
      { name: 'issue.updated', delivery: ['poll', 'stream'] },
      { name: 'issue.pushed', delivery: ['stream'] },
      { name: 'issue.bare' },
    ];
    expect(checkSubscriptions('tracker', subs, types, (line) => logs.push(line))).toEqual([subs[0]]);
    expect(logs).toEqual([
      'tracker: events «missing» — the server does not offer «nope»',
      'tracker: events «pushed» — the server offers it without poll delivery',
      'tracker: events «nodelivery» — the server offers it without poll delivery',
    ]);
  });

  test('an event type whose x-mcp-header annotation breaks the constraints is excluded with one note', () => {
    const notes: string[] = [];
    const kept = goodEventTypes([
      { name: 'good', delivery: ['poll'], inputSchema: { type: 'object', properties: { repo: { type: 'string', 'x-mcp-header': 'Repo' } } } },
      { name: 'bad', delivery: ['poll'], inputSchema: { type: 'object', properties: { n: { type: 'number', 'x-mcp-header': 'N' } } } },
      { name: 'plain' },
      { delivery: ['poll'] },
      'not a record',
    ], (line) => notes.push(line));
    expect(kept.map((t) => t.name)).toEqual(['good', 'plain']);
    expect(notes).toEqual(['event «bad» excluded — type number is not mirrored; only string, integer and boolean are']);
  });

  test('capturesOf keeps the top-level strings, numbers and booleans of data and nothing else', () => {
    expect(capturesOf(undefined)).toEqual({});
    expect(capturesOf({ data: 'x' })).toEqual({});
    expect(capturesOf({ data: { s: 'a', n: 1, b: false, o: { x: 1 }, a: [1], z: null } })).toEqual({ s: 'a', n: 1, b: false });
  });
});

describe('the poll loop', () => {
  test('the first poll sends the subscription with cursor null, the event name as Mcp-Name and its x-mcp-header as Mcp-Param-*', async () => {
    const s = eventServer();
    s.box.answer = () => ({ result: { events: [], cursor: 'c1' } });
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const dir = tempDir();
    const { deps } = depsFor(client, t, { stateDir: () => dir });
    const h = startEvents(deps);
    await tick(t);
    expect(s.box.polls).toHaveLength(1);
    expect(s.box.polls[0]!.params).toMatchObject({ name: 'issue.updated', arguments: { repo: 'flow-assist' }, cursor: null });
    expect(s.box.polls[0]!.headers['Mcp-Name']).toBe('issue.updated');
    expect(s.box.polls[0]!.headers['Mcp-Param-Repo']).toBe('flow-assist');
    expect(t.delays()).toEqual([1000]);
    h.stop();
    expect(t.count()).toBe(0);
  });

  test('a returned cursor is written to the file and a second startEvents resumes from it', async () => {
    const s = eventServer();
    let n = 0;
    s.box.answer = () => ({ result: { events: [], cursor: `c${++n}` } });
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const dir = tempDir();
    const file = cursorPath(dir, 'tracker', cursorKey('issue.updated', { repo: 'flow-assist' }));
    const { deps } = depsFor(client, t, { stateDir: () => dir });
    const h = startEvents(deps);
    await tick(t);
    expect(readCursor(file)).toBe('c1');
    h.stop();
    const h2 = startEvents(deps);
    await tick(t);
    expect(s.box.polls).toHaveLength(2);
    expect(s.box.polls[1]!.params.cursor).toBe('c1');
    expect(readCursor(file)).toBe('c2');
    h2.stop();
  });

  test('an answer without a cursor clears the stored one and the next poll sends null', async () => {
    const s = eventServer();
    s.box.answer = (n) => (n === 0 ? { result: { events: [] } } : { result: { events: [], cursor: 'c2' } });
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const dir = tempDir();
    const file = cursorPath(dir, 'tracker', cursorKey('issue.updated', { repo: 'flow-assist' }));
    writeCursor(file, 'c-old');
    const { deps } = depsFor(client, t, { stateDir: () => dir });
    const h = startEvents(deps);
    await tick(t);
    expect(s.box.polls[0]!.params.cursor).toBe('c-old');
    expect(readCursor(file)).toBeNull();
    await tick(t, 1000);
    expect(s.box.polls[1]!.params.cursor).toBeNull();
    expect(readCursor(file)).toBe('c2');
    h.stop();
  });

  test('a push that throws loses that event and leaves the subscription polling', async () => {
    const s = eventServer();
    s.box.answer = (n) => (n === 0
      ? { result: { events: [{ eventId: 'e-1', data: { repo: 'a' } }, { eventId: 'e-2', data: { repo: 'b' } }], cursor: 'c1' } }
      : { result: { events: [], cursor: 'c2' } });
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const dir = tempDir();
    const file = cursorPath(dir, 'tracker', cursorKey('issue.updated', { repo: 'flow-assist' }));
    const refusals: string[] = [];
    const { deps } = depsFor(client, t, {
      stateDir: () => dir,
      push: (event) => { refusals.push(String((event.payload as { eventId?: string }).eventId)); throw new Error('the host bus refused it'); },
    });
    const h = startEvents(deps);
    await tick(t);
    expect(refusals).toEqual(['e-1', 'e-2']);
    expect(readCursor(file)).toBe('c1');
    expect(t.delays()).toEqual([1000]);
    await tick(t, 1000);
    expect(s.box.polls).toHaveLength(2);
    expect(s.box.polls[1]!.params.cursor).toBe('c1');
    expect(readCursor(file)).toBe('c2');
    h.stop();
  });

  test('nextPollMs sets the next wait raised to a 1000 ms floor, and an omitted one waits 1000 ms', async () => {
    for (const [nextPollMs, expected] of [[0, 1000], [250, 1000], [5000, 5000], [undefined, 1000]] as const) {
      const s = eventServer();
      s.box.answer = () => ({ result: { events: [], ...(nextPollMs === undefined ? {} : { nextPollMs }) } });
      const client = await modernClient(s.fetch);
      const t = fakeTimers();
      const { deps } = depsFor(client, t, { stateDir: () => undefined });
      const h = startEvents(deps);
      await tick(t);
      expect([nextPollMs, t.delays()]).toEqual([nextPollMs, [expected]]);
      h.stop();
    }
  });

  test('hasMore true re-polls on a timer at 0 without moving the clock', async () => {
    const s = eventServer();
    s.box.answer = (n) => ({ result: { events: [], hasMore: n === 0, nextPollMs: 5000 } });
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const { deps } = depsFor(client, t, { stateDir: () => undefined });
    const h = startEvents(deps);
    await tick(t);
    expect(s.box.polls).toHaveLength(1);
    expect(t.delays()).toEqual([0]);
    await tick(t, 0);
    expect(s.box.polls).toHaveLength(2);
    expect(t.delays()).toEqual([5000]);
    h.stop();
  });

  test('truncated true logs its line once across two truncated answers and continues with the returned cursor', async () => {
    const s = eventServer();
    let n = 0;
    s.box.answer = () => ({ result: { events: [], truncated: true, cursor: `t${++n}` } });
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const dir = tempDir();
    const { deps, lines } = depsFor(client, t, { stateDir: () => dir });
    const h = startEvents(deps);
    await tick(t);
    await tick(t, 1000);
    expect(s.box.polls).toHaveLength(2);
    expect(s.box.polls[1]!.params.cursor).toBe('t1');
    expect(lines.filter((l) => l.includes('dropped events beyond its retention'))).toEqual(['tracker: events «issue_updated» — the server dropped events beyond its retention']);
    h.stop();
  });

  test('each event is pushed with its captures and eventId, never dryRun; an event without eventId pushes none', async () => {
    const s = eventServer();
    s.box.answer = () => ({
      result: {
        events: [
          { eventId: 'e-1', data: { repo: 'flow-assist', count: 2, urgent: true, nested: { a: 1 }, list: [1], nil: null } },
          { data: { repo: 'other' } },
        ],
        cursor: 'c1',
      },
    });
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const dir = tempDir();
    const { deps, pushed } = depsFor(client, t, { stateDir: () => dir });
    const h = startEvents(deps);
    await tick(t);
    expect(pushed).toEqual([
      { kind: 'issue_updated', payload: { captures: { repo: 'flow-assist', count: 2, urgent: true }, eventId: 'e-1' } },
      { kind: 'issue_updated', payload: { captures: { repo: 'other' } } },
    ]);
    expect('eventId' in (pushed[1]!.payload as Record<string, unknown>)).toBe(false);
    expect('dryRun' in (pushed[0]!.payload as Record<string, unknown>)).toBe(false);
    h.stop();
  });

  test('a JSON-RPC error stops the subscription with one line and the stored cursor is kept', async () => {
    for (const code of [-32023, -32602]) {
      const s = eventServer();
      let n = 0;
      s.box.answer = () => (n++ === 0 ? { result: { events: [], cursor: 'c1' } } : { error: { code, message: 'gone' } });
      const client = await modernClient(s.fetch);
      const t = fakeTimers();
      const dir = tempDir();
      const file = cursorPath(dir, 'tracker', cursorKey('issue.updated', { repo: 'flow-assist' }));
      const { deps, lines } = depsFor(client, t, { stateDir: () => dir });
      const h = startEvents(deps);
      await tick(t);
      await tick(t, 1000);
      expect(lines).toContain(`tracker: events «issue_updated» stopped — gone (${code})`);
      expect(readCursor(file)).toBe('c1');
      expect(t.count()).toBe(0);
      await tick(t, 100_000);
      expect(s.box.polls).toHaveLength(2);
      h.stop();
    }
  });

  test('schema_changed drops the stored cursor; any other -32026 keeps it', async () => {
    const cases: Array<[unknown, string | null]> = [[{ reason: 'schema_changed' }, null], [{ reason: 'other' }, 'c1'], ['not an object', 'c1']];
    for (const [data, expected] of cases) {
      const s = eventServer();
      let n = 0;
      s.box.answer = () => (n++ === 0 ? { result: { events: [], cursor: 'c1' } } : { error: { code: -32026, message: 'schema moved', data } });
      const client = await modernClient(s.fetch);
      const t = fakeTimers();
      const dir = tempDir();
      const file = cursorPath(dir, 'tracker', cursorKey('issue.updated', { repo: 'flow-assist' }));
      const { deps, lines } = depsFor(client, t, { stateDir: () => dir });
      const h = startEvents(deps);
      await tick(t);
      await tick(t, 1000);
      expect([data, readCursor(file) ?? null]).toEqual([data, expected]);
      expect(lines).toContain('tracker: events «issue_updated» stopped — schema moved (-32026)');
      expect(t.count()).toBe(0);
      h.stop();
    }
  });

  test('a 503 backs off on RETRY and resumes the same stored cursor', async () => {
    const s = eventServer();
    s.box.answer = (n) => (n < 4 ? { status: 503 } : { result: { events: [], cursor: 'c1' } });
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const dir = tempDir();
    const file = cursorPath(dir, 'tracker', cursorKey('issue.updated', { repo: 'flow-assist' }));
    writeCursor(file, 'c0');
    const { deps } = depsFor(client, t, { stateDir: () => dir });
    const h = startEvents(deps);
    await tick(t);
    expect(t.delays()).toEqual([RETRY.delays[0]]);
    await tick(t, RETRY.delays[0]!);
    expect(t.delays()).toEqual([RETRY.delays[1]]);
    await tick(t, RETRY.delays[1]!);
    expect(t.delays()).toEqual([RETRY.delays[2]]);
    await tick(t, RETRY.delays[2]!);
    expect(t.delays()).toEqual([RETRY.every]);
    await tick(t, RETRY.every);
    expect(s.box.polls).toHaveLength(5);
    expect(s.box.polls.map((p) => p.params.cursor)).toEqual(['c0', 'c0', 'c0', 'c0', 'c0']);
    expect(readCursor(file)).toBe('c1');
    expect(t.delays()).toEqual([1000]);
    h.stop();
  });

  test('a HeaderMismatch re-reads events/list once, rebuilds the header plan from the fresh schema and re-polls', async () => {
    const s = eventServer();
    const fresh: EventType = {
      name: 'issue.updated',
      delivery: ['poll'],
      inputSchema: { type: 'object', properties: { repo: { type: 'string', 'x-mcp-header': 'Fresh' } } },
    };
    s.box.answer = (n) => {
      if (n === 0) { s.box.types = [fresh]; return { error: { code: -32020, message: 'header mismatch' } }; }
      return { result: { events: [], cursor: 'c1' } };
    };
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const dir = tempDir();
    const { deps, lines } = depsFor(client, t, { stateDir: () => dir });
    const h = startEvents(deps);
    await tick(t);
    expect(s.box.listCalls).toBe(2);
    expect(s.box.polls).toHaveLength(1);
    expect(s.box.polls[0]!.headers['Mcp-Param-Repo']).toBe('flow-assist');
    await tick(t, 0);
    expect(s.box.polls).toHaveLength(2);
    expect(s.box.polls[1]!.headers['Mcp-Param-Fresh']).toBe('flow-assist');
    expect(s.box.polls[1]!.headers['Mcp-Param-Repo']).toBeUndefined();
    expect(s.box.listCalls).toBe(2);
    expect(lines).toEqual([]);
    expect(t.delays()).toEqual([1000]);
    h.stop();
  });

  test('a second HeaderMismatch in a row stops the subscription', async () => {
    const s = eventServer();
    s.box.answer = () => ({ error: { code: -32020, message: 'header mismatch' } });
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const dir = tempDir();
    const { deps, lines } = depsFor(client, t, { stateDir: () => dir });
    const h = startEvents(deps);
    await tick(t);
    await tick(t, 0);
    expect(s.box.listCalls).toBe(2);
    expect(lines).toEqual(['tracker: events «issue_updated» stopped — header mismatch (-32020)']);
    expect(t.count()).toBe(0);
    h.stop();
  });

  test('no state directory: no file, cursor null, and the one line once for two subscriptions', async () => {
    const s = eventServer({ types: [issueUpdated, { name: 'issue.closed', delivery: ['poll'] }] });
    s.box.answer = () => ({ result: { events: [] } });
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const dir = tempDir();
    const { deps, lines } = depsFor(client, t, {
      stateDir: () => undefined,
      subs: [
        { rule: 'issue_updated', name: 'issue.updated', arguments: { repo: 'flow-assist' } },
        { rule: 'issue_closed', name: 'issue.closed', arguments: {} },
      ],
    });
    const h = startEvents(deps);
    await tick(t);
    expect(s.box.polls).toHaveLength(2);
    expect(s.box.polls.map((p) => p.params.cursor)).toEqual([null, null]);
    expect(lines.filter((l) => l.includes('cursors are not kept'))).toEqual(['tracker: events — no plugin state directory, cursors are not kept']);
    expect(existsSync(join(dir, 'events'))).toBe(false);
    h.stop();
  });

  test('a subscription the server does not offer is refused with one line and never polled', async () => {
    const s = eventServer({ types: [{ name: 'issue.updated', delivery: ['poll'] }] });
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const dir = tempDir();
    const { deps, lines } = depsFor(client, t, {
      stateDir: () => dir,
      subs: [{ rule: 'issue_closed', name: 'issue.closed', arguments: {} }],
    });
    const h = startEvents(deps);
    await tick(t);
    expect(s.box.polls).toEqual([]);
    expect(lines).toEqual(['tracker: events «issue_closed» — the server does not offer «issue.closed»']);
    expect(t.count()).toBe(0);
    expect(existsSync(join(dir, 'events'))).toBe(false);
    h.stop();
  });

  test('a server key that is not a valid segment is not polled at all', async () => {
    const s = eventServer();
    const client = await modernClient(s.fetch);
    const t = fakeTimers();
    const dir = tempDir();
    const { deps, lines } = depsFor(client, t, { server: 'a/b', stateDir: () => dir });
    const h = startEvents(deps);
    expect(t.count()).toBe(0);
    await tick(t);
    expect(s.box.listCalls).toBe(0);
    expect(s.box.polls).toEqual([]);
    expect(existsSync(join(dir, 'events'))).toBe(false);
    expect(lines).toEqual(['a/b: events not polled — the server\'s name is not a valid skill-id segment']);
    h.stop();
  });
});
