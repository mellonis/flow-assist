// The client's dictate verb (src/server/client.ts): the ask rides the wire as one frame
// matched by its request number, and the reply settles the caller with the daemon
// broker's own answer — `{ ok: true }` for an accepted start, the transcript for a stop,
// the refusal in the broker's words. The run's partials are pushes, not replies: they
// reach `events()` subscribers as the wire's own event, untouched by the request
// plumbing. In-process there is no menubar to hold the seat, so the local door refuses
// the verb where the caller stands, in words that say where dictation runs.
import { afterEach, expect, test } from 'bun:test';
import { SocketBrainClient, type ClientSocket, type ConnectFn } from '../client.ts';
import { LocalBrainClient } from '../local.ts';
import type { DictateAnswer } from '../protocol.ts';

const waitUntil = async (ok: () => boolean, ms = 2_000, what = 'the condition'): Promise<void> => {
  const until = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > until) throw new Error(`waitUntil: ${what} never held`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

// The fake-daemon connection of client.test.ts: what reaches `write` is recorded, and
// `say` feeds one line back as the daemon's answer.
class FakeConn implements ClientSocket {
  readonly written: Uint8Array[] = [];
  constructor(private readonly handlers: Parameters<ConnectFn>[0]['socket']) {}
  open(): void { this.handlers.open(); }
  drop(): void { this.handlers.close(); }
  say(frame: unknown): void { this.handlers.data(this, Buffer.from(`${JSON.stringify(frame)}\n`)); }
  write(chunk: Uint8Array): number {
    this.written.push(chunk);
    return chunk.length;
  }
  end(): void {}
  unref(): void {}
  lines(): string[] { return Buffer.concat(this.written).toString('utf8').split('\n').filter((l) => l.length); }
}

const clients: SocketBrainClient[] = [];
afterEach(() => { for (const c of clients.splice(0)) c.closeConnection(); });

function wire(): { conns: FakeConn[]; connect: ConnectFn } {
  const conns: FakeConn[] = [];
  const connect: ConnectFn = (opts) => {
    const conn = new FakeConn(opts.socket);
    conns.push(conn);
    conn.open();
    return Promise.resolve(conn);
  };
  return { conns, connect };
}

// A connected client: the handshake answered, the daemon said up, so a verb's frame goes
// out whole and its reply is matched by the request number on the wire.
async function connected(): Promise<{ conns: FakeConn[]; client: SocketBrainClient }> {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  conns[0]!.say({ n: 0, ok: true });
  await waitUntil(() => client.connection === 'up', 2_000, 'the handshake');
  return { conns, client };
}

interface DictateFrame { n?: number; op?: string; action?: string }

// The verb's frame the fake daemon has heard last, with the request number it carries.
const dictateFrame = (conns: FakeConn[]): DictateFrame =>
  conns[0]!.lines().map((l) => JSON.parse(l) as DictateFrame).filter((f) => f.op === 'dictate').at(-1)!;

test('a start rides the wire as one frame and resolves `{ ok: true }` from its own reply', async () => {
  const { conns, client } = await connected();

  const before = conns[0]!.lines().length;
  const start = client.dictate('start');
  await waitUntil(() => conns[0]!.lines().length > before, 2_000, 'the dictate frame');
  const said = dictateFrame(conns);
  expect(said).toMatchObject({ op: 'dictate', action: 'start' });
  expect(typeof said.n).toBe('number');

  // A reply for a request nobody waits on settles nothing: the ask keeps waiting for its
  // own number's answer.
  conns[0]!.say({ n: (said.n ?? 0) + 1_000, ok: true });
  const raced = await Promise.race([start, new Promise<'waiting'>((r) => setTimeout(() => r('waiting'), 50))]);
  expect(raced).toBe('waiting');

  conns[0]!.say({ n: said.n, ok: true });
  expect(await start).toEqual({ ok: true });
});

test('a reply that carries `preparing` resolves the verb with that shape', async () => {
  const { conns, client } = await connected();

  const start = client.dictate('start');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as DictateFrame).op === 'dictate'), 2_000, 'the start frame');
  // The broker's preparing shape, carried whole: an ok that is not an accepted start.
  conns[0]!.say({ n: dictateFrame(conns).n, ok: true, preparing: true });
  expect(await start).toEqual({ ok: true, preparing: true });

  // A bare ok stays the accepted shape it was — preparing rides beside it, it does not
  // replace it.
  const accepted = client.dictate('start');
  await waitUntil(() => conns[0]!.lines().filter((l) => (JSON.parse(l) as DictateFrame).op === 'dictate').length === 2, 2_000, 'the second start');
  const lines = conns[0]!.lines().map((l) => JSON.parse(l) as DictateFrame).filter((f) => f.op === 'dictate');
  conns[0]!.say({ n: lines.at(-1)!.n, ok: true });
  const said = await accepted;
  expect(said).toEqual({ ok: true });
  expect('preparing' in said).toBe(false);
});

test('the daemon\'s refusal resolves in the caller\'s words', async () => {
  const { conns, client } = await connected();

  const stop = client.dictate('stop');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as DictateFrame).op === 'dictate'), 2_000, 'the stop frame');
  // The daemon broker's own refusal, carried by the reply whole: the caller reads the
  // broker's words, never a rewording of them.
  conns[0]!.say({ n: dictateFrame(conns).n, ok: false, error: 'nothing is recording.' });
  expect(await stop).toEqual({ ok: false, error: 'nothing is recording.' });
});

test('a stop\'s final resolves the transcript, carrying `capped` only when the reply names it', async () => {
  const { conns, client } = await connected();

  const first = client.dictate('stop');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as DictateFrame).op === 'dictate'), 2_000, 'the stop frame');
  conns[0]!.say({ n: dictateFrame(conns).n, ok: true, text: 'hello there' });
  const said = await first;
  expect(said).toEqual({ ok: true, text: 'hello there' });
  expect('capped' in said).toBe(false);

  // A reply that names the cap carries it: the caller reads the same shape the wire sent.
  const second = client.dictate('stop');
  await waitUntil(() => conns[0]!.lines().filter((l) => (JSON.parse(l) as DictateFrame).op === 'dictate').length === 2, 2_000, 'the second stop');
  const lines = conns[0]!.lines().map((l) => JSON.parse(l) as DictateFrame).filter((f) => f.op === 'dictate');
  conns[0]!.say({ n: lines.at(-1)!.n, ok: true, text: 'the long transcript', capped: true });
  expect(await second).toEqual({ ok: true, text: 'the long transcript', capped: true });
});

test('two asks in flight settle from their own numbers, never from each other\'s', async () => {
  const { conns, client } = await connected();

  const start = client.dictate('start');
  const stop = client.dictate('stop');
  await waitUntil(() => conns[0]!.lines().filter((l) => (JSON.parse(l) as DictateFrame).op === 'dictate').length === 2, 2_000, 'both frames');
  const [firstN, secondN] = conns[0]!.lines().map((l) => JSON.parse(l) as DictateFrame).filter((f) => f.op === 'dictate').map((f) => f.n!);

  // The stop's transcript settles the stop; the start keeps waiting for its own answer.
  conns[0]!.say({ n: secondN, ok: true, text: 'words' });
  expect(await stop).toEqual({ ok: true, text: 'words' });
  const raced = await Promise.race([start, new Promise<'waiting'>((r) => setTimeout(() => r('waiting'), 50))]);
  expect(raced).toBe('waiting');

  conns[0]!.say({ n: firstN, ok: true });
  expect(await start).toEqual({ ok: true });
});

test('a dictatePartial push reaches events() subscribers as the wire\'s own event', async () => {
  const { conns, client } = await connected();

  const events: unknown[] = [];
  client.events((ev) => events.push(ev));
  conns[0]!.say({ push: 'event', event: { type: 'dictatePartial', request: 'dictate-3', text: 'the transcript so far' } });
  await waitUntil(() => events.length > 0, 2_000, 'the partial push');
  expect(events).toContainEqual({ type: 'dictatePartial', request: 'dictate-3', text: 'the transcript so far' });
});

test('the local door refuses the verb where the caller stands', async () => {
  // No socket, no brain to reach: the answer is the refusal itself, whole.
  const local = new LocalBrainClient({ registry: { onChange() {}, live: () => [] } } as never);
  const said: DictateAnswer = await local.dictate('start');
  expect(said).toEqual({ ok: false, error: 'dictation runs with the daemon — no menubar is reachable from an in-process brain.' });
});

test('a daemon that answers nothing gives the caller up at the bound, as a refusal', async () => {
  const { conns } = wire();
  const client = new SocketBrainClient('sock', (opts) => {
    const conn = new FakeConn(opts.socket);
    conns.push(conn);
    conn.open();
    return Promise.resolve(conn);
  }, 30_000, 40);
  clients.push(client);
  conns[0]!.say({ n: 0, ok: true });
  await waitUntil(() => client.connection === 'up', 2_000, 'the handshake');

  const started = Date.now();
  const answer = await client.dictate('start');
  expect(answer).toEqual({ ok: false, error: 'dictate: no answer in time' });
  expect(Date.now() - started).toBeGreaterThanOrEqual(30);
});
