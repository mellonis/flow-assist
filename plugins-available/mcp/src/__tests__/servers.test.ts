// The servers over the run, against fake servers and a fake clock: a server that failed
// at start is tried again on the schedule and its group arrives when it answers; a
// 401/403 is not tried again; a server that drops is; disable, enable, restart, add and
// remove act at once and leave no attempt behind them.
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, test } from 'bun:test';
import { PROTOCOL_VERSION, type Fetcher } from '../client.ts';
import { EXT, PROTOCOL_MODERN } from '../extensions.ts';
import { authReason, createServerManager, type ServerEvent } from '../servers.ts';
import { stopAllServers } from '../stdio.ts';
import { fakeTimers } from './fixtures/fake-timers.ts';

afterEach(() => stopAllServers());

// A server that answers with `status` (a number) or as MCP ('ok') — switchable while the
// test runs. `era` is the era it speaks: a legacy server answers `server/discover` with
// `-32601`, a modern one with its version list and the extensions it advertises.
function flaky(initial: number | 'ok' = 'ok', opts: { era?: 'legacy' | 'modern'; extensions?: Record<string, Record<string, never>>; legacyExtensions?: Record<string, Record<string, never>>; skills?: unknown[] } = {}) {
  const box = { mode: initial as number | 'ok', calls: [] as string[], skills: (opts.skills ?? []) as unknown[] };
  const fetch: Fetcher = async (_url, init) => {
    const body = JSON.parse(String(init.body));
    box.calls.push(body.method);
    if (box.mode !== 'ok') return new Response('gateway', { status: box.mode });
    if (body.id === undefined) return new Response(null, { status: 202 });
    if (body.method === 'server/discover' && opts.era === 'modern')
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { supportedVersions: [PROTOCOL_MODERN], capabilities: { tools: {}, ...(opts.extensions ? { extensions: opts.extensions } : {}) } } });
    const result = body.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, serverInfo: { name: 'Tracker', version: '1' }, capabilities: { tools: {}, ...(opts.legacyExtensions ? { extensions: opts.legacyExtensions } : {}) } }
      : body.method === 'tools/list' ? { tools: [{ name: 'find', annotations: { readOnlyHint: true } }, { name: 'edit' }] }
      : body.method === 'tools/call' ? { content: [{ type: 'text', text: 'ok' }] }
      : body.method === 'skills/list' ? { skills: box.skills }
      : undefined;
    if (!result) return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: `Method not found: ${body.method}` } });
    return Response.json({ jsonrpc: '2.0', id: body.id, result });
  };
  return { box, fetch };
}

const schedule = { delays: [5_000, 15_000, 60_000], every: 300_000 };

describe('a server that is not there', () => {
  test('failed at start, it is tried again after 5 s, 15 s, 60 s, then every 5 minutes; when it answers its group arrives', async () => {
    const s = flaky(502);
    const t = fakeTimers();
    const events: ServerEvent[] = [];
    const m = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], { fetch: s.fetch, schedule, timers: t.timers, onChange: (e) => { if (e) events.push(e); } });
    await m.start();
    expect(m.groups()).toEqual([]);
    expect(m.list()[0]).toMatchObject({ state: 'failed', reason: 'HTTP 502: gateway', nextAt: 1_005_000 });
    expect(t.delays()).toEqual([5_000]);
    await t.advance(5_000);
    expect(t.delays()).toEqual([15_000]);
    await t.advance(15_000);
    expect(t.delays()).toEqual([60_000]);
    await t.advance(60_000);
    expect(t.delays()).toEqual([300_000]);
    await t.advance(300_000);
    expect(t.delays()).toEqual([300_000]);
    s.box.mode = 'ok';
    await t.advance(300_000);
    expect(m.groups().map((g) => g.id)).toEqual(['mcp:tracker']);
    expect(m.list()[0]).toMatchObject({ state: 'connected', tools: [{ name: 'find' }, { name: 'edit' }], readOnly: 0 });
    expect(t.count()).toBe(0);
    expect(events.at(-1)).toEqual({ kind: 'connected', name: 'tracker', tools: 2 });
  });

  test('a 401 or a 403 is the token: not tried again, and the reason says so', async () => {
    for (const status of [401, 403]) {
      const s = flaky(status);
      const t = fakeTimers();
      const m = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], { fetch: s.fetch, schedule, timers: t.timers });
      await m.start();
      expect(m.list()[0]).toMatchObject({ state: 'failed', auth: true, reason: authReason(status) });
      expect(m.list()[0]!.nextAt).toBeUndefined();
      expect(t.count()).toBe(0);
      await t.advance(1_000_000);
      // The probe and the handshake: a legacy server's whole cost to the attempt.
      expect(s.box.calls).toEqual(['server/discover', 'initialize']);
      // A restart is the person saying it is fixed.
      s.box.mode = 'ok';
      await m.restart('tracker');
      expect(m.list()[0]!.state).toBe('connected');
    }
  });

  test('a connected server whose call finds the line down loses its group and is tried again', async () => {
    const s = flaky('ok');
    const t = fakeTimers();
    const events: ServerEvent[] = [];
    const m = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], { fetch: s.fetch, schedule, timers: t.timers, onChange: (e) => { if (e) events.push(e); } });
    await m.start();
    const group = m.groups()[0]!;
    // The gateway goes down between two calls: the call says so, and the group goes.
    s.box.mode = 502;
    const out = await group.exec('tracker:find', {});
    expect(out.text).toContain('ERROR from tracker:find');
    expect(m.groups()).toEqual([]);
    expect(events[0]).toMatchObject({ kind: 'connected', name: 'tracker', first: true });
    expect(events[1]).toMatchObject({ kind: 'dropped', name: 'tracker' });
    expect(t.delays()).toEqual([5_000]);
    s.box.mode = 'ok';
    await t.advance(5_000);
    expect(m.groups().map((g) => g.id)).toEqual(['mcp:tracker']);
  });
});

describe('what counts as the server dropping', () => {
  // A server whose `tools/call` is answered by `onCall` (a Response, or a promise that
  // never settles), everything else as a healthy MCP server — `ping` included — until
  // `dead` is set, when nothing answers at all.
  function server(onCall: (init: RequestInit) => Promise<Response> | Response) {
    const s = flaky('ok');
    const box = { dead: false, pings: 0 };
    const hang = (init: RequestInit) => new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    const fetch: Fetcher = async (u, init) => {
      if (box.dead) return hang(init);
      const body = JSON.parse(String(init.body));
      if (body.method === 'tools/call') return onCall(init);
      if (body.method === 'ping') { box.pings++; return Response.json({ jsonrpc: '2.0', id: body.id, result: {} }); }
      return s.fetch(u, init);
    };
    return { box, fetch, hang };
  }
  const spec = { url: 'http://x', timeoutMs: 30, connectTimeoutMs: 30 };

  // A broken tool, not a broken line: the model reads the call's error, the server — asked
  // whether it is there, and answering — keeps its tools.
  test('a 500 or a 404 answering one call is that tool\'s error; the server keeps its tools', async () => {
    for (const status of [500, 404]) {
      const srv = server(() => new Response('boom', { status }));
      const t = fakeTimers();
      const m = createServerManager([{ name: 'tracker', spec }], { fetch: srv.fetch, schedule, timers: t.timers });
      await m.start();
      const out = await m.groups()[0]!.exec('tracker:find', {});
      expect(out.text).toContain(`HTTP ${status}`);
      await Bun.sleep(20);
      expect(m.groups().map((g) => g.id)).toEqual(['mcp:tracker']);
      expect(t.count()).toBe(0);
    }
  });

  test('a slow call that times out is that call\'s error: the server answers a ping and keeps its tools', async () => {
    const srv = server((init) => srv.hang(init));
    const t = fakeTimers();
    const m = createServerManager([{ name: 'wiki', spec }], { fetch: srv.fetch, schedule, timers: t.timers });
    await m.start();
    const out = await m.groups()[0]!.exec('wiki:find', {});
    expect(out.text).toContain('no answer in 30 ms');
    await Bun.sleep(20);
    expect(srv.box.pings).toBe(1);
    expect(m.list()[0]!.state).toBe('connected');
    expect(m.groups().map((g) => g.id)).toEqual(['mcp:wiki']);
    expect(t.count()).toBe(0);
  });

  test('a call that times out on a server that is gone drops it: the ping gets no answer either', async () => {
    const srv = server((init) => { srv.box.dead = true; return srv.hang(init); });
    const t = fakeTimers();
    const m = createServerManager([{ name: 'wiki', spec }], { fetch: srv.fetch, schedule, timers: t.timers });
    await m.start();
    await m.groups()[0]!.exec('wiki:find', {});
    for (let i = 0; i < 20 && m.groups().length; i++) await Bun.sleep(10);
    expect(m.groups()).toEqual([]);
    expect(m.list()[0]!.state).toBe('failed');
    expect(t.delays()).toEqual([5_000]);
  });

  test('a transport failure is a drop at once: 502/503/504, a refused connection', async () => {
    const cases: Array<[string, () => Promise<Response>]> = [
      ['503', async () => new Response('down', { status: 503 })],
      ['504', async () => new Response('slow', { status: 504 })],
      ['refused', async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:1'); }],
    ];
    for (const [label, broken] of cases) {
      const srv = server(broken);
      const t = fakeTimers();
      const m = createServerManager([{ name: 'tracker', spec }], { fetch: srv.fetch, schedule, timers: t.timers });
      await m.start();
      await m.groups()[0]!.exec('tracker:find', {});
      expect([label, m.groups()]).toEqual([label, []]);
      expect(srv.box.pings).toBe(0);
      expect(t.delays()).toEqual([5_000]);
    }
  });
});

describe('an answer the server gives to a ping, and a session it forgot', () => {
  // A server that has never heard of `ping` answers it with a JSON-RPC error — it is
  // there, and keeps its tools.
  test('a ping answered with a JSON-RPC error counts as an answer', async () => {
    const s = flaky('ok');
    let calls = 0;
    const fetch: Fetcher = async (u, init) => {
      const body = JSON.parse(String(init.body));
      if (body.method === 'ping') return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
      if (body.method === 'tools/call') { calls++; return new Response('boom', { status: 500 }); }
      return s.fetch(u, init);
    };
    const t = fakeTimers();
    const m = createServerManager([{ name: 'ide', spec: { url: 'http://x' } }], { fetch, schedule, timers: t.timers });
    await m.start();
    await m.groups()[0]!.exec('ide:find', {});
    await Bun.sleep(20);
    expect(calls).toBe(1);
    expect(m.list()[0]!.state).toBe('connected');
    expect(t.count()).toBe(0);
  });

  // Streamable HTTP answers 404 to a session id it no longer knows: the call and the
  // ping both get it, a new session is started, and the call is made again — once.
  test('a session the server forgot: a new one is started and the call made again, once', async () => {
    let session = 'S1';
    let forgotten = false;
    const seen: Array<[string, string | null]> = [];
    const fetch: Fetcher = async (_u, init) => {
      const body = JSON.parse(String(init.body));
      const sid = (init.headers as Record<string, string>)['mcp-session-id'] ?? null;
      seen.push([body.method, sid]);
      if (body.method !== 'initialize' && forgotten && sid === 'S1') return new Response('unknown session', { status: 404 });
      if (body.id === undefined) return new Response(null, { status: 202 });
      if (body.method === 'initialize') {
        if (forgotten) session = 'S2';
        return Response.json({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: PROTOCOL_VERSION, serverInfo: { name: 'Wiki' }, capabilities: {} } }, { headers: { 'mcp-session-id': session } });
      }
      if (body.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'search' }] } });
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: `found in ${sid}` }] } });
    };
    const t = fakeTimers();
    const m = createServerManager([{ name: 'wiki', spec: { url: 'http://x' } }], { fetch, schedule, timers: t.timers });
    await m.start();
    forgotten = true;
    const out = await m.groups()[0]!.exec('wiki:search', {});
    expect(out.text).toContain('found in S2');
    expect(m.list()[0]!.state).toBe('connected');
    expect(seen.filter(([method]) => method === 'tools/call').map(([, sid]) => sid)).toEqual(['S1', 'S2']);
    expect(t.count()).toBe(0);
  });

  // The legacy 404 starts a new connection, and a new connection is probed again: what
  // the entry records is the new answer's — a server that moved era or dropped an
  // extension since is shown as it is now.
  test('a legacy 404 re-connect refreshes the era, the version and the extensions the entry records', async () => {
    let forgotten = false;
    let upgraded = false;
    const fetch: Fetcher = async (_u, init) => {
      const body = JSON.parse(String(init.body));
      const sid = (init.headers as Record<string, string>)['mcp-session-id'] ?? null;
      if (body.method !== 'initialize' && body.method !== 'server/discover' && forgotten && sid === 'S1') return new Response('unknown session', { status: 404 });
      if (body.id === undefined) return new Response(null, { status: 202 });
      if (body.method === 'server/discover') {
        if (!upgraded) return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
        return Response.json({ jsonrpc: '2.0', id: body.id, result: { supportedVersions: [PROTOCOL_MODERN], capabilities: { extensions: { [EXT.skills]: {}, [EXT.tasks]: {} } } } });
      }
      if (body.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: PROTOCOL_VERSION, serverInfo: { name: 'Wiki' }, capabilities: {} } }, { headers: { 'mcp-session-id': 'S1' } });
      if (body.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'search' }] } });
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'ok' }] } });
    };
    const t = fakeTimers();
    const m = createServerManager([{ name: 'wiki', spec: { url: 'http://x' } }], { fetch, schedule, timers: t.timers });
    await m.start();
    expect(m.list()[0]).toMatchObject({ era: 'legacy', protocolVersion: PROTOCOL_VERSION, extensions: [] });
    upgraded = true;
    forgotten = true;
    await m.groups()[0]!.exec('wiki:search', {});
    expect(m.list()[0]).toMatchObject({ state: 'connected', era: 'modern', protocolVersion: PROTOCOL_MODERN, extensions: ['skills', 'tasks'] });
    expect(t.count()).toBe(0);
  });

  // A turn's tool list is fixed at its start: a call to a server that dropped since
  // reaches its group's last dispatch and says where the server stands.
  test('a call to a server that dropped says it is not connected and when it is tried next', async () => {
    const s = flaky('ok');
    const t = fakeTimers();
    const m = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], { fetch: s.fetch, schedule, timers: t.timers });
    await m.start();
    const group = m.groups()[0]!;
    s.box.mode = 502;
    await group.exec('tracker:find', {});
    expect(m.groups()).toEqual([]);
    await expect(group.exec('tracker:find', {})).rejects.toThrow('tracker is not connected — retrying in 5 s');
    m.disable('tracker');
    await expect(group.exec('tracker:find', {})).rejects.toThrow('tracker is disabled');
  });

  // `/mcp remove` in the middle of a turn: the turn's call is told the person removed the
  // server — never that it came back and the tool should be called again. The host asks
  // the group the same through `gone` once the group has left the registry.
  // The server came back, without one of its tools: the host asks the old group why the
  // tool left, and must not be told to call it again — it is not coming back. A direct
  // call to the old group still says the server is there again.
  test('a server back without a tool: the old group has nothing to add for the host', async () => {
    let tools: Array<{ name: string }> = [{ name: 'find' }, { name: 'edit' }];
    const fetch: Fetcher = async (_u, init) => {
      const body = JSON.parse(String(init.body));
      if (body.id === undefined) return new Response(null, { status: 202 });
      const result = body.method === 'initialize' ? { protocolVersion: PROTOCOL_VERSION, serverInfo: { name: 'T', version: '1' }, capabilities: { tools: {} } }
        : body.method === 'tools/list' ? { tools } : { content: [{ type: 'text', text: 'ok' }] };
      return Response.json({ jsonrpc: '2.0', id: body.id, result });
    };
    const t = fakeTimers();
    const m = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], { fetch, schedule, timers: t.timers });
    await m.start();
    const old = m.groups()[0]!;
    tools = [{ name: 'find' }];
    await m.restart('tracker');
    expect(m.groups()[0]).not.toBe(old);
    expect(old.gone()).toBeNull();
    await expect(old.exec('tracker:edit', {})).rejects.toThrow('call the tool again');
  });

  test('a call to a server removed since says the person removed it', async () => {
    const s = flaky('ok');
    const t = fakeTimers();
    const m = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], { fetch: s.fetch, schedule, timers: t.timers });
    await m.start();
    const group = m.groups()[0]!;
    expect(group.gone()).toBeNull();
    m.remove('tracker');
    expect(m.groups()).toEqual([]);
    await expect(group.exec('tracker:find', {})).rejects.toThrow('tracker was removed by the person');
    expect(group.gone()).toBe('tracker was removed by the person');
  });
});

describe('the person\'s levers', () => {
  test('a server disabled at start is never connected; enable connects it, disable takes it off and clears its retry', async () => {
    const s = flaky('ok');
    const t = fakeTimers();
    const m = createServerManager([{ name: 'tracker', spec: { url: 'http://x', enabled: false } }], { fetch: s.fetch, schedule, timers: t.timers });
    await m.start();
    expect(s.box.calls).toEqual([]);
    expect(m.list()[0]!.state).toBe('disabled');
    await m.enable('tracker');
    expect(m.groups()).toHaveLength(1);
    m.disable('tracker');
    expect(m.groups()).toEqual([]);
    // Failing, then turned off: no attempt is left behind.
    s.box.mode = 502;
    await m.enable('tracker');
    expect(t.count()).toBe(1);
    m.disable('tracker');
    expect(t.count()).toBe(0);
    s.box.mode = 'ok';
    await t.advance(1_000_000);
    expect(m.list()[0]!.state).toBe('disabled');
  });

  test('restart tries now and starts the backoff over', async () => {
    const s = flaky(502);
    const t = fakeTimers();
    const m = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], { fetch: s.fetch, schedule, timers: t.timers });
    await m.start();
    await t.advance(5_000);
    expect(t.delays()).toEqual([15_000]);
    await m.restart('tracker');
    expect(t.delays()).toEqual([5_000]);
  });

  test('an attempt that finishes after the server was turned off brings nothing back', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const s = flaky('ok');
    const slow: Fetcher = async (u, i) => { await gate; return s.fetch(u, i); };
    const m = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], { fetch: slow, schedule, timers: fakeTimers().timers });
    const started = m.start();
    m.disable('tracker');
    release();
    await started;
    expect(m.groups()).toEqual([]);
    expect(m.list()[0]!.state).toBe('disabled');
  });

  test('add connects a new server; remove lets it go; stop clears every timer', async () => {
    const s = flaky(502);
    const t = fakeTimers();
    const m = createServerManager([], { fetch: s.fetch, schedule, timers: t.timers });
    await m.add('tracker', { url: 'http://x' });
    expect(m.list().map((v) => [v.name, v.state])).toEqual([['tracker', 'failed']]);
    expect(t.count()).toBe(1);
    m.remove('tracker');
    expect(m.list()).toEqual([]);
    expect(t.count()).toBe(0);
    await m.add('other', { url: 'http://x' });
    m.stop();
    expect(t.count()).toBe(0);
  });
});

// What a connection's era comes to: `server/discover` answers it, the entry records the
// era, the version it settled on and the extensions both sides declared, a modern
// connection has no session to start over, and events the person asked for but the
// server cannot serve are said once per connect — the connection stays.
describe('the era of a connection', () => {
  test('the entry records the era, its version and the extensions both sides declared', async () => {
    const t = fakeTimers();
    const modern = flaky('ok', { era: 'modern', extensions: { [EXT.skills]: {}, [EXT.tasks]: {} } });
    const m = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], { fetch: modern.fetch, schedule, timers: t.timers });
    await m.start();
    expect(m.list()[0]).toMatchObject({ state: 'connected', era: 'modern', protocolVersion: PROTOCOL_MODERN, extensions: ['skills', 'tasks'] });

    const legacy = flaky('ok', { era: 'legacy' });
    const m2 = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], { fetch: legacy.fetch, schedule, timers: t.timers });
    await m2.start();
    expect(m2.list()[0]).toMatchObject({ state: 'connected', era: 'legacy', protocolVersion: PROTOCOL_VERSION, extensions: [] });
  });

  test('a modern server is pinged with server/discover, and that answer keeps it', async () => {
    const s = flaky('ok', { era: 'modern' });
    const fetch: Fetcher = async (u, init) => {
      const body = JSON.parse(String(init.body));
      if (body.method === 'tools/call') { s.box.calls.push('tools/call'); return new Response('boom', { status: 500 }); }
      return s.fetch(u, init);
    };
    const t = fakeTimers();
    const m = createServerManager([{ name: 'tracker', spec: { url: 'http://x', timeoutMs: 30, connectTimeoutMs: 30 } }], { fetch, schedule, timers: t.timers });
    await m.start();
    expect(s.box.calls).toEqual(['server/discover', 'tools/list']);
    await m.groups()[0]!.exec('tracker:find', {});
    expect(s.box.calls).toEqual(['server/discover', 'tools/list', 'tools/call', 'server/discover']);
    expect(m.list()[0]!.state).toBe('connected');
    expect(t.count()).toBe(0);
  });

  test('a 404 to a modern ping drops the server — a modern connection has no session to forget', async () => {
    const s = flaky('ok', { era: 'modern' });
    let gone = false;
    const fetch: Fetcher = async (u, init) => {
      if (gone) return new Response('unknown session', { status: 404 });
      return s.fetch(u, init);
    };
    const t = fakeTimers();
    const events: ServerEvent[] = [];
    const m = createServerManager([{ name: 'wiki', spec: { url: 'http://x' } }], { fetch, schedule, timers: t.timers, onChange: (e) => { if (e) events.push(e); } });
    await m.start();
    gone = true;
    await m.groups()[0]!.exec('wiki:find', {});
    expect(m.groups()).toEqual([]);
    expect(m.list()[0]!.state).toBe('failed');
    expect(events.some((ev) => ev.kind === 'dropped' && ev.name === 'wiki')).toBe(true);
    // A legacy 404 starts a session over as `initialize`; this one is simply gone.
    expect(s.box.calls).not.toContain('initialize');
    expect(t.delays()).toEqual([5_000]);
  });

  test('events asked for but not served: one line per connect, and the connection stays', async () => {
    const ext = { skills: true, tasks: true, events: true };
    const lines: string[] = [];
    const legacy = flaky('ok', { era: 'legacy' });
    const t = fakeTimers();
    const m = createServerManager([{ name: 'webstorm', spec: { url: 'http://x' } }], {
      fetch: legacy.fetch, schedule, timers: t.timers, extensions: ext, onLog: (line) => lines.push(line),
    });
    await m.start();
    expect(m.list()[0]!.state).toBe('connected');
    expect(lines).toEqual(['webstorm: events unavailable — the server is legacy']);
    // Once per connect, not once per manager.
    await m.restart('webstorm');
    expect(lines).toEqual(['webstorm: events unavailable — the server is legacy', 'webstorm: events unavailable — the server is legacy']);

    const modern = flaky('ok', { era: 'modern', extensions: { [EXT.skills]: {} } });
    const modernLines: string[] = [];
    const m2 = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], {
      fetch: modern.fetch, schedule, timers: t.timers, extensions: ext, onLog: (line) => modernLines.push(line),
    });
    await m2.start();
    expect(modernLines).toEqual(['tracker: events unavailable — the server does not advertise io.modelcontextprotocol/events']);

    // A modern server that advertises events, and a person who did not ask for them: silent.
    const withEvents = flaky('ok', { era: 'modern', extensions: { [EXT.events]: {} } });
    const quiet: string[] = [];
    const m3 = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], {
      fetch: withEvents.fetch, schedule, timers: t.timers, extensions: ext, onLog: (line) => quiet.push(line),
    });
    await m3.start();
    expect(quiet).toEqual([]);

    const off: string[] = [];
    const m4 = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], {
      fetch: legacy.fetch, schedule, timers: t.timers, onLog: (line) => off.push(line),
    });
    await m4.start();
    expect(off).toEqual([]);
  });
});

// Skills a server serves (SEP-2640): listed on every connect into the entry, answered by
// `skills()` in config order, and let go with the server — on a reconnect, a lost call,
// disable or remove.
describe('the skills a server serves', () => {
  const digest = 'sha256:' + 'a'.repeat(64);
  const skillOf = (uri: string, name: string, description: string) => ({
    uri,
    frontmatter: { name, description },
    resources: [{ uri, digest, size: 10 }],
  });
  const git = (description: string) => skillOf('skill://git-workflow/SKILL.md', 'git-workflow', description);

  test('a legacy server that advertises skills lists them; a reconnect re-lists; a lost call, disable and remove take them', async () => {
    const s = flaky('ok', { era: 'legacy', legacyExtensions: { [EXT.skills]: {} }, skills: [git('Follow the rules')] });
    const t = fakeTimers();
    const m = createServerManager([{ name: 'webstorm', spec: { url: 'http://x' } }], { fetch: s.fetch, schedule, timers: t.timers });
    await m.start();
    expect(s.box.calls).toContain('skills/list');
    expect(m.skills().map((k) => [k.id, k.description])).toEqual([['mcp/webstorm/git-workflow', 'Follow the rules']]);
    expect(m.list()[0]).toMatchObject({ extensions: ['skills'], skillCount: 1, era: 'legacy' });
    // A reconnect reads the listing again: a changed description arrives.
    s.box.skills = [git('New rules')];
    await m.restart('webstorm');
    expect(m.skills().map((k) => k.description)).toEqual(['New rules']);
    // A lost call drops the skills with the tools.
    s.box.mode = 502;
    await m.groups()[0]!.exec('webstorm:find', {});
    expect(m.skills()).toEqual([]);
    expect(m.list()[0]!.skillCount).toBeUndefined();
    // Back again, then disabled and removed: the skills go with it.
    s.box.mode = 'ok';
    await m.restart('webstorm');
    expect(m.skills()).toHaveLength(1);
    m.disable('webstorm');
    expect(m.skills()).toEqual([]);
    await m.enable('webstorm');
    expect(m.skills()).toHaveLength(1);
    m.remove('webstorm');
    expect(m.skills()).toEqual([]);
  });

  test('a skills/list that fails leaves the server connected with its tools and lists no skills, one line saying so', async () => {
    const s = flaky('ok', { era: 'legacy', legacyExtensions: { [EXT.skills]: {} } });
    const base = s.fetch;
    const fetch: Fetcher = async (url, init) => {
      const body = JSON.parse(String(init.body));
      if (body.method === 'skills/list') return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32603, message: 'the skills index is broken' } });
      return base(url, init);
    };
    const t = fakeTimers();
    const lines: string[] = [];
    const m = createServerManager([{ name: 'webstorm', spec: { url: 'http://x' } }], {
      fetch, schedule, timers: t.timers, onLog: (line) => lines.push(line),
    });
    await m.start();
    expect(m.list()[0]).toMatchObject({ state: 'connected', extensions: ['skills'], skillCount: 0 });
    expect(m.groups().map((g) => g.id)).toEqual(['mcp:webstorm']);
    expect(m.skills()).toEqual([]);
    expect(lines).toEqual(['webstorm: skills unavailable — the skills index is broken (-32603)']);
    expect(t.count()).toBe(0);
  });

  test('a modern server that does not advertise skills sends no skills/list', async () => {
    const s = flaky('ok', { era: 'modern' });
    const t = fakeTimers();
    const m = createServerManager([{ name: 'tracker', spec: { url: 'http://x' } }], { fetch: s.fetch, schedule, timers: t.timers });
    await m.start();
    expect(s.box.calls).not.toContain('skills/list');
    expect(m.skills()).toEqual([]);
    expect('skillCount' in m.list()[0]!).toBe(false);
  });
});

// Events a server offers (SEP-3415): the event types are listed on connect, the loops
// start only after that list answered, a server dropped, disabled or removed takes its
// event timers with it, and a reconnect checks the list again.
describe('the events a server offers', () => {
  const ext = { skills: true, tasks: true, events: true };
  const spec = { url: 'http://x', events: { issue_updated: { name: 'issue.updated', arguments: { repo: 'flow-assist' } } } };

  // A modern MCP server that advertises events: `events/list` answers `box.types` and
  // `events/poll` answers `box.answer`; `box.callStatus` makes a `tools/call` fail with
  // that HTTP status.
  function eventsServer() {
    const box = {
      calls: [] as string[],
      types: [{ name: 'issue.updated', delivery: ['poll'], inputSchema: { type: 'object', properties: { repo: { type: 'string', 'x-mcp-header': 'Repo' } } } }] as unknown[],
      polls: [] as Array<{ params: { name: string; arguments: Record<string, unknown>; cursor: string | null }; headers: Record<string, string> }>,
      answer: (_n: number): { result: Record<string, unknown> } => ({ result: { events: [] } }),
      callStatus: undefined as number | undefined,
    };
    const fetch: Fetcher = async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { id?: number; method: string; params?: Record<string, unknown> };
      const headers = (init.headers ?? {}) as Record<string, string>;
      box.calls.push(body.method);
      if (body.id === undefined) return new Response(null, { status: 202 });
      if (body.method === 'server/discover')
        return Response.json({ jsonrpc: '2.0', id: body.id, result: { supportedVersions: [PROTOCOL_MODERN], capabilities: { tools: {}, extensions: { [EXT.events]: {} } } } });
      if (body.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'find' }] } });
      if (body.method === 'events/list') return Response.json({ jsonrpc: '2.0', id: body.id, result: { events: box.types } });
      if (body.method === 'events/poll') {
        box.polls.push({ params: body.params as { name: string; arguments: Record<string, unknown>; cursor: string | null }, headers });
        return Response.json({ jsonrpc: '2.0', id: body.id, result: box.answer(box.polls.length - 1).result });
      }
      if (body.method === 'tools/call') {
        if (box.callStatus !== undefined) return new Response('down', { status: box.callStatus });
        return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'ok' }] } });
      }
      return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: `Method not found: ${body.method}` } });
    };
    return { box, fetch };
  }

  const settle = async () => { await Bun.sleep(2); };

  test('a connect with events lists the event types and starts polling only after the list answered', async () => {
    const s = eventsServer();
    const seen: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const fetch: Fetcher = async (url, init) => {
      const body = JSON.parse(String(init.body)) as { method: string };
      seen.push(body.method);
      if (body.method === 'events/list') await gate;
      return s.fetch(url, init);
    };
    const t = fakeTimers();
    const m = createServerManager([{ name: 'tracker', spec }], { fetch, schedule, timers: t.timers, extensions: ext });
    await m.start();
    await settle();
    expect(seen).toContain('events/list');
    expect(m.list()[0]!.state).toBe('connected');
    await t.advance(0);
    await Bun.sleep(5);
    expect(seen).not.toContain('events/poll');
    release();
    await Bun.sleep(10);
    expect(seen).toContain('events/poll');
    expect(seen.indexOf('events/list')).toBeLessThan(seen.indexOf('events/poll'));
    expect(s.box.polls[0]!.params).toMatchObject({ name: 'issue.updated', arguments: { repo: 'flow-assist' }, cursor: null });
    expect(s.box.polls[0]!.headers['Mcp-Param-Repo']).toBe('flow-assist');
    m.stop();
  });

  test('a dropped, disabled or removed server stops its event timers', async () => {
    // A lost line: the group goes, the server is retried on the schedule, and the event
    // timer is gone with it.
    {
      const s = eventsServer();
      const t = fakeTimers();
      const m = createServerManager([{ name: 'tracker', spec }], { fetch: s.fetch, schedule, timers: t.timers, extensions: ext });
      await m.start();
      await Bun.sleep(2);
      await t.advance(0);
      await Bun.sleep(5);
      expect(s.box.polls).toHaveLength(1);
      expect(t.delays()).toEqual([1000]);
      s.box.callStatus = 503;
      await m.groups()[0]!.exec('tracker:find', {});
      expect(m.groups()).toEqual([]);
      expect(t.delays()).toEqual([5_000]);
      m.stop();
    }
    // Disabled and removed: nothing is left pending at all.
    for (const what of ['disabled', 'removed'] as const) {
      const s = eventsServer();
      const t = fakeTimers();
      const m = createServerManager([{ name: 'tracker', spec }], { fetch: s.fetch, schedule, timers: t.timers, extensions: ext });
      await m.start();
      await Bun.sleep(2);
      await t.advance(0);
      await Bun.sleep(5);
      expect(t.count()).toBe(1);
      if (what === 'disabled') { expect(m.disable('tracker')).toBe(true); expect(t.count()).toBe(0); }
      else { expect(m.remove('tracker')).toBe(true); expect(t.count()).toBe(0); }
      await Bun.sleep(5);
      await t.advance(1000);
      expect(s.box.polls).toHaveLength(1);
      m.stop();
    }
  });

  // A legacy 404 starts a new connection, and the new connection is probed again: a
  // server that came up modern with events gets its event loops checked and started.
  test('a legacy 404 re-connect that lands on a modern server with events starts its loops', async () => {
    let forgotten = false;
    const polls: Array<{ name: string; cursor: string | null }> = [];
    const fetch: Fetcher = async (_u, init) => {
      const body = JSON.parse(String(init.body));
      const sid = (init.headers as Record<string, string>)['mcp-session-id'] ?? null;
      if (body.method !== 'initialize' && body.method !== 'server/discover' && forgotten && sid === 'S1') return new Response('unknown session', { status: 404 });
      if (body.id === undefined) return new Response(null, { status: 202 });
      if (body.method === 'server/discover') {
        if (!forgotten) return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
        return Response.json({ jsonrpc: '2.0', id: body.id, result: { supportedVersions: [PROTOCOL_MODERN], capabilities: { tools: {}, extensions: { [EXT.events]: {} } } } });
      }
      if (body.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: PROTOCOL_VERSION, serverInfo: { name: 'Wiki' }, capabilities: {} } }, { headers: { 'mcp-session-id': 'S1' } });
      if (body.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'search' }] } });
      if (body.method === 'events/list') return Response.json({ jsonrpc: '2.0', id: body.id, result: { events: s.box.types } });
      if (body.method === 'events/poll') {
        polls.push({ name: body.params.name, cursor: body.params.cursor });
        return Response.json({ jsonrpc: '2.0', id: body.id, result: { events: [] } });
      }
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'ok' }] } });
    };
    const s = { box: { types: [{ name: 'issue.updated', delivery: ['poll'] }] as unknown[] } };
    const t = fakeTimers();
    const m = createServerManager([{ name: 'tracker', spec }], { fetch, schedule, timers: t.timers, extensions: ext });
    await m.start();
    expect(m.list()[0]).toMatchObject({ state: 'connected', era: 'legacy' });
    expect(t.count()).toBe(0);
    forgotten = true;
    await m.groups()[0]!.exec('tracker:search', {});
    await Bun.sleep(20);
    expect(m.list()[0]).toMatchObject({ state: 'connected', era: 'modern', extensions: ['events'] });
    await Bun.sleep(2);
    await t.advance(0);
    await Bun.sleep(5);
    expect(polls).toEqual([{ name: 'issue.updated', cursor: null }]);
    m.stop();
  });

  test('a reconnect reads events/list again and starts the loops fresh', async () => {
    const s = eventsServer();
    const t = fakeTimers();
    const m = createServerManager([{ name: 'tracker', spec }], { fetch: s.fetch, schedule, timers: t.timers, extensions: ext });
    await m.start();
    await Bun.sleep(2);
    await t.advance(0);
    await Bun.sleep(5);
    expect(s.box.polls).toHaveLength(1);
    expect(s.box.calls.filter((c) => c === 'events/list')).toHaveLength(1);
    await m.restart('tracker');
    await Bun.sleep(2);
    expect(s.box.calls.filter((c) => c === 'events/list')).toHaveLength(2);
    await t.advance(0);
    await Bun.sleep(5);
    expect(s.box.polls).toHaveLength(2);
    expect(s.box.polls[1]!.params.cursor).toBeNull();
    expect(t.delays()).toEqual([1000]);
    m.stop();
  });
});
