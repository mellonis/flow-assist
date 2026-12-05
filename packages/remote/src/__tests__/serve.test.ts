import { expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPeer, LineSplitter, servePlugin, type PeerIo } from '../index';
import { serveConnections } from '../serve';

function sock(): { dir: string; path: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-serve-'));
  return { dir, path: path.join(dir, 's.sock') };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A client over the socket, as a host would connect.
async function client(socketPath: string): Promise<{ peer: ReturnType<typeof createPeer>; end: () => void }> {
  const lines: Array<(l: string) => void> = [];
  const splitter = new LineSplitter((l) => lines.forEach((f) => f(l)));
  const decoder = new TextDecoder();
  const conn = await Bun.connect({ unix: socketPath, socket: { data: (_s, d) => splitter.feed(decoder.decode(d, { stream: true })), open() {}, close() {}, error() {} } });
  const io: PeerIo = { send: (l) => { conn.write(`${l}\n`); }, onLine: (f) => { lines.push(f); } };
  return { peer: createPeer(io), end: () => conn.end() };
}

let shared = 0; // one per PROCESS: what a shared server's clients all see

// A hand-rolled per-connection handler, the same shape `remote-fake-plugin.ts` uses:
// answers `hello` with its own client number, notifies one frame, shares one counter
// across every connection, answers `tool.run` from it, and resolves once `shutdown`
// is answered.
async function handleConnection(io: PeerIo): Promise<void> {
  const peer = createPeer(io);
  let me = 0;
  await new Promise<void>((resolveShutdown) => {
    peer.onRequest('hello', () => {
      me = ++shared;
      setTimeout(() => peer.notify('frame', ['Text', {}, `client ${me} shared ${shared}`]), 0);
      return { hostApi: 4, name: 'fake' };
    });
    peer.onNotify('key', () => { shared++; });
    peer.onRequest('tool.run', () => ({ result: `shared=${shared}` }));
    peer.onRequest('shutdown', () => { resolveShutdown(); return {}; });
  });
}

test('two clients get their own hello and frames; what the process holds is seen by both; idleMs comes from the first hello and stays', async () => {
  const { dir, path: p } = sock();
  try {
    const listening = new Promise<void>((r) => { serveConnections(handleConnection, p, { onListening: r, defaultIdleMs: 60_000 }); });
    await listening;
    const a = await client(p); const b = await client(p);
    const aFrames: unknown[] = []; const bFrames: unknown[] = [];
    a.peer.onNotify('frame', (f) => aFrames.push(f)); b.peer.onNotify('frame', (f) => bFrames.push(f));
    expect(await a.peer.request('hello', { hostApi: 4, config: {}, idleMs: 50 })).toMatchObject({ name: 'fake' });
    expect(await b.peer.request('hello', { hostApi: 4, config: {}, idleMs: 60_000 })).toMatchObject({ name: 'fake' });
    await wait(20);
    expect(JSON.stringify(aFrames.at(-1))).toContain('client 1');
    expect(JSON.stringify(bFrames.at(-1))).toContain('client 2');
    a.peer.notify('key', { name: 'k', id: 'k' });
    await wait(20);
    expect(await b.peer.request('tool.run', { name: 'shared', args: {}, call: { id: '1' } })).toEqual({ result: 'shared=3' });
    // The first hello said 50 ms: after the last client leaves the server is gone by then.
    a.end(); b.end();
    await wait(200);
    await expect(Bun.connect({ unix: p, socket: { data() {}, open() {}, close() {}, error() {} } })).rejects.toThrow();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a stale socket file is replaced, and ending leaves no signal listener behind', async () => {
  const before = { term: process.listenerCount('SIGTERM'), int: process.listenerCount('SIGINT') };
  const { dir, path: p } = sock();
  try {
    fs.writeFileSync(p, '');
    const listening = new Promise<void>((r) => { serveConnections(handleConnection, p, { onListening: r, defaultIdleMs: 30 }); });
    await listening;
    const c = await client(p);
    expect(await c.peer.request('hello', { hostApi: 4, config: {} })).toMatchObject({ name: 'fake' });
    c.end();
    await wait(100);
    expect(process.listenerCount('SIGTERM')).toBe(before.term);
    expect(process.listenerCount('SIGINT')).toBe(before.int);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The socket file is the server's face: a host that can see it can ask the process to
// stop. The signal listeners therefore exist by the time `Bun.listen` creates it, so a
// SIGTERM in that window unlinks the socket instead of falling to the default and
// leaving a stale file behind. This pin counts the listeners exactly at `Bun.listen`.
test('the socket is created only once a signal can stop the server', async () => {
  const { dir, path: p } = sock();
  const before = process.listenerCount('SIGTERM');
  const realListen = Bun.listen;
  let listenersAtListen = -1;
  (Bun as unknown as { listen: (opts: unknown) => unknown }).listen = (opts: unknown) => {
    listenersAtListen = process.listenerCount('SIGTERM');
    return realListen(opts as Parameters<typeof realListen>[0]);
  };
  const stop = new AbortController();
  let serving: Promise<void> | undefined;
  try {
    // The start's own promise is observed: a listen that fails rejects `listening` with
    // its error, so the test fails on the failure rather than waiting for a callback.
    const listening = new Promise<void>((resolve, reject) => {
      serving = serveConnections(handleConnection, p, { onListening: resolve, signal: stop.signal, defaultIdleMs: 60_000 });
      serving.catch(reject);
    });
    await listening;
    expect(listenersAtListen).toBe(before + 1);
  } finally {
    (Bun as unknown as { listen: typeof realListen }).listen = realListen;
    stop.abort();
    await serving;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a server no client ever reaches still idle-exits, on the default idle armed at listen time', async () => {
  const { dir, path: p } = sock();
  try {
    await serveConnections(handleConnection, p, { defaultIdleMs: 50 });
    await expect(Bun.connect({ unix: p, socket: { data() {}, open() {}, close() {}, error() {} } })).rejects.toThrow();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a live server keeps its socket: a second serveConnections on the same path is refused, and the first still answers a client', async () => {
  const { dir, path: p } = sock();
  try {
    const listening = new Promise<void>((r) => { serveConnections(handleConnection, p, { onListening: r, defaultIdleMs: 50 }); });
    await listening;
    await expect(serveConnections(handleConnection, p, { defaultIdleMs: 50 })).rejects.toThrow(`${p} is already served`);
    const c = await client(p);
    expect(await c.peer.request('hello', { hostApi: 4, config: {} })).toMatchObject({ name: 'fake' });
    c.end();
    await wait(100);
    await expect(Bun.connect({ unix: p, socket: { data() {}, open() {}, close() {}, error() {} } })).rejects.toThrow();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a stop with clients still attached ends cleanly and leaves no dangling idle timer behind', async () => {
  const { dir, path: p } = sock();
  const setTimeoutSpy = spyOn(globalThis, 'setTimeout');
  try {
    let resolveListening: () => void = () => {};
    const listening = new Promise<void>((r) => { resolveListening = r; });
    const stop = new AbortController();
    const finished = serveConnections(handleConnection, p, { onListening: () => resolveListening(), defaultIdleMs: 60_000, signal: stop.signal });
    await listening;
    const a = await client(p); const b = await client(p);
    await a.peer.request('hello', { hostApi: 4, config: {} });
    await b.peer.request('hello', { hostApi: 4, config: {} });
    const callsBefore = setTimeoutSpy.mock.calls.length;
    // The stop seam runs the same `finish` a signal does, without signalling this test
    // process (a real SIGTERM would re-raise and end it); the signal path itself is
    // the keepalive child's test below.
    stop.abort();
    await finished;
    // Bun's forced close of the two still-open sockets runs their `close` handlers
    // asynchronously; give any buggy re-arm a chance to happen before checking.
    // `Bun.sleep`, not the spied-on `setTimeout`, so the wait itself is not counted.
    await Bun.sleep(50);
    expect(setTimeoutSpy.mock.calls.length).toBe(callsBefore);
    a.end(); b.end();
  } finally {
    setTimeoutSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// `runPlugin --serve` in a process of its own, whose author keeps a timer running.
const KEEPALIVE = path.join(import.meta.dir, 'fixtures', 'keepalive-serve.ts');
const exitOf = async (proc: ReturnType<typeof Bun.spawn>, ms = 3_000) => {
  const r = await Promise.race([proc.exited.then(() => 'exited' as const), Bun.sleep(ms).then(() => 'timeout' as const)]);
  if (r === 'timeout') { proc.kill('SIGKILL'); await proc.exited; }
  return { r, code: proc.exitCode, signal: proc.signalCode };
};
async function listeningOn(p: string): Promise<void> {
  for (let i = 0; i < 200 && !fs.existsSync(p); i++) await Bun.sleep(10);
  if (!fs.existsSync(p)) throw new Error(`nothing listened on ${p}`);
}

test('a --serve plugin that holds a handle of its own still exits once its idle timer ends it', async () => {
  const { dir, path: p } = sock();
  const proc = Bun.spawn(['bun', KEEPALIVE, '--serve', p], { env: { ...process.env }, stdout: 'ignore', stderr: 'inherit' });
  try {
    await listeningOn(p);
    const c = await client(p);
    await c.peer.request('hello', { hostApi: 4, config: {}, idleMs: 50 });
    c.end();
    expect(await exitOf(proc)).toEqual({ r: 'exited', code: 0, signal: null });
    expect(fs.existsSync(p)).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 10_000);

test('a --serve plugin that holds a handle of its own ends on SIGTERM, by that signal, its socket removed', async () => {
  const { dir, path: p } = sock();
  const proc = Bun.spawn(['bun', KEEPALIVE, '--serve', p], { env: { ...process.env }, stdout: 'ignore', stderr: 'inherit' });
  try {
    await listeningOn(p);
    proc.kill('SIGTERM');
    const { r, signal } = await exitOf(proc);
    expect({ r, signal }).toEqual({ r: 'exited', signal: 'SIGTERM' });
    expect(fs.existsSync(p)).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 10_000);

test("a client that drops without shutdown ends its servePlugin, so the server drops that client's state", async () => {
  const { dir, path: p } = sock();
  const stop = new AbortController();
  let ended = 0;
  try {
    await new Promise<void>((r) => {
      void serveConnections((io) => servePlugin({ hello: { name: 'drop' }, init: () => ({}), update: (_e, m) => m, view: () => ({ surface: null }) }, io).then(() => { ended++; }), p, { onListening: r, signal: stop.signal });
    });
    const c = await client(p);
    expect(await c.peer.request('hello', { hostApi: 4, config: {} })).toMatchObject({ name: 'drop' });
    c.end(); // gone, no `shutdown`
    for (let i = 0; i < 200 && ended === 0; i++) await Bun.sleep(10);
    expect(ended).toBe(1);
  } finally {
    stop.abort();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a client's last answers reach it whole: the connection ends only once what is queued for it has been written", async () => {
  const { dir, path: p } = sock();
  const stop = new AbortController();
  const big = 'кадр '.repeat(400_000); // ~2.4 MB, far past the socket's buffer
  try {
    await new Promise<void>((r) => {
      void serveConnections(async (io) => {
        const peer = createPeer(io);
        await new Promise<void>((done) => {
          // A frame, then the answer queued behind it, then the connection is done.
          peer.onRequest('shutdown', () => { peer.notify('frame', big); setTimeout(done, 0); return {}; });
        });
      }, p, { onListening: r, signal: stop.signal });
    });
    const c = await client(p);
    const frames: unknown[] = [];
    c.peer.onNotify('frame', (f) => frames.push(f));
    expect(await c.peer.request('shutdown', {}, 5_000)).toEqual({});
    expect(frames).toEqual([big]);
  } finally {
    stop.abort();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 10_000);
