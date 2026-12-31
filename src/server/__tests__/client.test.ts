// The wire client's queue across a dropped connection (src/server/client.ts). A frame is
// written to one connection whole or not at all: a half-written head is not a frame and
// dies with its connection — the next one carries whole lines only — while a frame never
// begun waits and goes out on it. And what the client does NOT promise: a VERB written into
// a connection that then dies is lost for good (at-most-once per connection); the hardening
// for later is an idempotent request id on the wire. An `attach` is a read and is the one
// frame a drop carries again, whose answer the caller waits for.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import { WIRE_V } from '@flow-assist/wire';
import { BRAIN_GONE, BRAIN_REFUSED, brainLostLine } from '../../assistant/brain-lost.ts';
import { WRITE_ORIGINS } from '../../assistant/conversation-types.ts';
import { BUSY_ASK_MS, SocketBrainClient, attachDaemon, type ClientSocket, type ConnectFn } from '../client.ts';
import { LocalBrainClient } from '../local.ts';
import type { Attached, BrainEvent } from '../protocol.ts';

const waitUntil = async (ok: () => boolean, ms = 2_000, what = 'the condition'): Promise<void> => {
  const until = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > until) throw new Error(`waitUntil: ${what} never held`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

// A scripted connection: what reaches `write` is recorded, and a `partial` cap makes the
// next writes short — as a full kernel buffer does — so a frame can end half sent.
class FakeConn implements ClientSocket {
  readonly written: Uint8Array[] = [];
  partial = Number.POSITIVE_INFINITY;
  ended = false;
  constructor(private readonly handlers: Parameters<ConnectFn>[0]['socket']) {}
  open(): void { this.handlers.open(); }
  drop(): void { this.handlers.close(); }
  say(frame: unknown): void { this.handlers.data(this, Buffer.from(`${JSON.stringify(frame)}\n`)); }
  write(chunk: Uint8Array): number {
    const n = Math.min(this.partial, chunk.length);
    this.written.push(chunk.subarray(0, n));
    return n;
  }
  end(): void { this.ended = true; }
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

test('a half-written frame dies with its connection; the next one carries whole lines only', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);

  // The handshake goes out whole; then the kernel full, the big frame is only half taken
  // when the connection dies. The frame behind it was never begun. Neither send is
  // awaited: what these pins hold is the frames' path, and a send's promise answers with
  // the acceptance the daemon gives — which the scripted connection here never does.
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  conns[0]!.partial = 12;
  void client.send('big', 'x'.repeat(200));
  void client.send('big', 'after the loss');
  // The connection died mid-frame: what it held is cut, no line of it complete.
  expect(conns[0]!.lines().at(-1)!.endsWith('}')).toBe(false);
  conns[0]!.drop();

  await waitUntil(() => conns.length === 2, 2_000, 'the reconnect');
  const lines = conns[1]!.lines();
  // Every line the new connection is handed is one whole frame — no fragment of the half
  // frame ever reaches a daemon, where it would be refused and lost. The frame that never
  // started is still queued and goes out on this connection, behind the new handshake.
  const frames = lines.map((l) => JSON.parse(l) as { n?: number; op?: string; id?: string; text?: string });
  expect(frames.map((f) => f.op)).toEqual(['subscribe', 'events', 'snapshot', 'send', 'attach']);
  const send = frames.find((f) => f.op === 'send')!;
  expect(send.text).toBe('after the loss');
  expect(send.id).toBe('big');
});

// The connection's first frame states the dialect the client speaks, the one the wire
// package names: a daemon reads it before the first op and refuses another by name.
test('the first frame of a connection states the wire dialect', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const frames = conns[0]!.lines().map((l) => JSON.parse(l) as { v?: number; op?: string });
  expect(frames[0]).toMatchObject({ v: WIRE_V, op: 'subscribe' });
  // Stated once, on the frame that opens the connection: what follows needs it no more.
  expect(frames.slice(1).every((f) => f.v === undefined)).toBe(true);
});

test('a frame written while the connection is down waits and goes out whole on the next one', async () => {
  let calls = 0;
  const conns: FakeConn[] = [];
  const connect: ConnectFn = (opts) => {
    calls++;
    if (calls === 1) return Promise.reject(new Error('nothing there yet'));
    const conn = new FakeConn(opts.socket);
    conns.push(conn);
    conn.open();
    return Promise.resolve(conn);
  };
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);

  // Written while there is no connection at all: the frame waits in the queue and goes out
  // whole on the first connection there is (the promise's acceptance waits for a daemon
  // that can answer — this pin does not wait on it).
  void client.send('desk', 'queued while down');
  await waitUntil(() => conns.length === 1, 2_000, 'the reconnect');
  const frames = conns[0]!.lines().map((l) => JSON.parse(l) as { op?: string; text?: string });
  expect(frames.map((f) => f.op)).toEqual(['subscribe', 'events', 'snapshot', 'send', 'attach']);
  expect(frames.find((f) => f.op === 'send')!.text).toBe('queued while down');
});

test('an attach is a read: a drop before its answer carries it to the next connection, whose answer resolves it', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const read = client.attach();
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'attach'), 2_000, 'the attach');
  // Its request number now: the handshake carries a refill `attach` of its own, and the
  // caller's read keeps its own number wherever it travels.
  const n0 = conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).filter((f) => f.op === 'attach').at(-1)!.n!;
  // The connection dies before the daemon answers. The answer is the brain's, not this
  // connection's, so the read goes out again whole on the next one — same request number.
  conns[0]!.drop();
  await waitUntil(() => conns.length === 2, 2_000, 'the reconnect');
  const read2 = (): Array<{ n?: number; op?: string }> => conns[1]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string });
  await waitUntil(() => read2().some((f) => f.op === 'attach'), 2_000, 'the attach on the new connection');
  const frames = read2();
  expect(frames.map((f) => f.op)).toEqual(['subscribe', 'events', 'snapshot', 'attach', 'attach']);

  const attached = frames.find((f) => f.op === 'attach' && f.n === n0)!;
  conns[1]!.say({
    n: attached.n,
    ok: true,
    conversations: [{ id: 'desk', status: 'working' }],
    rows: [{ id: 'desk', rows: [{ role: 'user', content: 'begin' }] }],
  });
  const got = await read;
  expect(got.conversations).toMatchObject([{ id: 'desk', status: 'working' }]);
  expect(got.rows).toMatchObject([{ id: 'desk', rows: [{ role: 'user', content: 'begin' }] }]);
  // The snapshot the client holds is the one the answer carried, not a line pushed to a
  // process that may have missed it.
  expect(client.snapshot().conversations).toMatchObject([{ id: 'desk', status: 'working' }]);
});

// The daemon's own words of itself ride the `attach` answer, and each answer decides for
// the daemon that sent it: one carrying the report fills `daemonReport()`, and one
// carrying none — a daemon that reports nothing — clears it, so words are never spoken
// about a daemon that is gone. A malformed `null` reads as absent: the returned
// attachment and `daemonReport()` cannot disagree.
test('an attach answer carrying daemon fills daemonReport; one without it clears it', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  expect(client.daemonReport()).toBeUndefined();

  const ops = (): Array<{ n?: number; op?: string }> => conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string });
  // One attach round trip: the caller's own read, answered by the daemon's frame.
  const round = async (body: Record<string, unknown>): Promise<Attached> => {
    const before = ops().filter((f) => f.op === 'attach').length;
    const read = client.attach();
    await waitUntil(() => ops().filter((f) => f.op === 'attach').length > before, 2_000, 'the attach');
    const n = ops().filter((f) => f.op === 'attach').at(-1)!.n!;
    conns[0]!.say({ n, ok: true, conversations: [], rows: [], ...body });
    return read;
  };

  // A daemon that sends no report keeps the client silent.
  await round({});
  expect(client.daemonReport()).toBeUndefined();

  const report = {
    startedAt: '2026-12-05T09:00:00.000Z',
    loaded: ['core', 'notes'],
    skipped: [{ name: 'bad', why: 'incompatible: built for host API 3' }],
  };
  await round({ daemon: report });
  expect(client.daemonReport()).toEqual(report);

  // The next answer decides again: one without the field clears the report, and what the
  // attachment carries is what the frame said — absent, not filled in.
  const cleared = await round({});
  expect(cleared.daemon).toBeUndefined();
  expect(client.daemonReport()).toBeUndefined();

  await round({ daemon: report });
  expect(client.daemonReport()).toEqual(report);
  const malformed = await round({ daemon: null });
  expect(malformed.daemon).toBeUndefined();
  expect(client.daemonReport()).toBeUndefined();
});

// A verb whose whole frame was written and whose reply dies with the connection: the caller
// is settled when the connection goes, never left waiting for `close()`.
test('a dropped connection settles an unanswered send and askUser: send says false', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const sent = client.send('desk', 'go');
  const asked = client.askUser('desk', [{ question: 'value?', options: [] }]);
  await waitUntil(() => {
    const ops = conns[0]!.lines().map((l) => (JSON.parse(l) as { op?: string }).op);
    return ops.includes('send') && ops.includes('askUser');
  }, 2_000, 'both verbs on the wire');
  // The connection dies before the daemon answers either. Both frames are whole on it, so
  // neither is asked again; the callers are told instead of hanging.
  conns[0]!.drop();
  const settled = <T>(p: Promise<T>): Promise<T | 'waiting'> =>
    Promise.race([p, new Promise<'waiting'>((r) => setTimeout(() => r('waiting'), 1_000))]);
  // Nothing says the daemon took the turn up, so the truthful answer is that nothing was
  // sent — the chat gives the typed line back.
  expect(await settled(sent)).toBe(false);
  expect(await settled(asked.catch((e: Error) => `rejected: ${e.message}`)))
    .toBe('rejected: askUser: the request was lost with the connection');
});

// The `busy` ask is bounded: a daemon that takes the connection and answers nothing must
// not hold `serve --stop`'s guard open forever. At `BUSY_ASK_MS` the ask gives up and
// speaks none — the same silence as a refusal, never a guess at what a kill would end.
test('the busy ask gives up at the bound and speaks none', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  const started = Date.now();
  const asked = client.busyWork();
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'busy'), 2_000, 'the busy read on the wire');
  // The daemon answers nothing at all. The wait is the bound's own — it holds for it,
  // and gives up within it plus the timer's slack.
  expect(await asked).toBeNull();
  const held = Date.now() - started;
  expect(held).toBeGreaterThanOrEqual(BUSY_ASK_MS - 50);
  expect(held).toBeLessThan(BUSY_ASK_MS + 2_000);
});

// A connection the client has replaced says nothing about the one that replaced it: a late
// `close`/`error` from the old socket must not clobber the live connection.
test('a superseded connection’s late close leaves the live one alone', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  conns[0]!.drop();
  await waitUntil(() => conns.length === 2, 2_000, 'the reconnect');
  await waitUntil(() => conns[1]!.lines().length >= 3, 2_000, 'the new handshake');
  conns[1]!.say({ n: 0, ok: true });
  await waitUntil(() => client.connection === 'up', 2_000, 'the live handshake');
  // The dead connection reports itself again, after the new one is live.
  conns[0]!.drop();
  // The live connection is still the one the client writes to, and the client still reads
  // the brain as up — a stale close honoured would say `down` and bring a third one.
  client.stop('desk', 'esc');
  await waitUntil(() => conns[1]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'stop'), 2_000, 'the stop on the live connection');
  expect(client.connection).toBe('up');
  // A line a superseded connection still delivers is not read either: no snapshot it
  // carries lands in the read side.
  conns[0]!.say({ push: 'snapshot', snapshot: { conversations: [{ id: 'ghost', title: 'ghost', status: 'working', tree: [], queue: [], ask: null, snap: C.snap }] } });
  expect(client.snapshot().conversations).toEqual([]);
  expect(conns).toHaveLength(2);
});

// The drawn screen's identity (`draw`): a view holding one re-renders exactly when
// something in it moves — the contract chat-spec.md pins for `useSyncExternalStore`. The
// same for an id nothing draws: the screen of a conversation that has not begun is ONE
// object too, whatever else the connection carries.
test('a screen is one object until something in it moves, empty ids included', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  // The screen of a conversation that has not begun is the same object between reads and
  // across pushes about anything else — a store handed a fresh object per read would
  // re-render (and re-layout) forever.
  const empty = client.draw('never-begun');
  expect(client.draw('never-begun')).toBe(empty);
  conns[0]!.say({ push: 'snapshot', snapshot: { conversations: [] } });
  expect(client.draw('never-begun')).toBe(empty);

  conns[0]!.say({ push: 'snapshot', snapshot: { conversations: [{ id: 'desk', title: 'desk', status: 'working', tree: [], queue: [], ask: null, snap: C.snap }] } });
  const first = client.draw('desk');
  expect(client.draw('desk')).toBe(first);
  // A push about ANOTHER conversation leaves this one standing.
  conns[0]!.say({ push: 'event', event: { type: 'rows', id: 'other', rows: [{ role: 'user', content: 'x' }] } });
  expect(client.draw('desk')).toBe(first);
  // The transcript is the rows channel's list: it moves exactly when the channel replaces
  // it, and once.
  conns[0]!.say({ push: 'event', event: { type: 'rows', id: 'desk', rows: [{ role: 'user', content: 'hi' }] } });
  const second = client.draw('desk');
  expect(second).not.toBe(first);
  expect(second.messages).toHaveLength(1);
  expect(client.draw('desk')).toBe(second);
});

// A y/n the chat's own flow opened (`askConfirm`) is settled by the `ask-done` EVENT, not
// by its reply: a whole frame is parked on the daemon and survives the connection. A drop
// must keep the waiter — with it gone the flow would read "nobody consented" while the ask
// is still on the brain, and answer the one guard without the person.
test('a drop with a parked y/n keeps the waiter, and a later ask-done settles it', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const asked = client.askConfirm('desk', { title: 'skill «demo»', line: '/skill demo', hint: 'the person may load it' }, 'skill');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'askConfirm'), 2_000, 'the ask on the wire');
  // The daemon has parked it; its `ok` reply dies with the connection.
  conns[0]!.drop();
  await waitUntil(() => conns.length === 2, 2_000, 'the reconnect');
  await waitUntil(() => conns[1]!.lines().length >= 3, 2_000, 'the new handshake');
  // The same ask offered to the reattached client is answered, and the flow that asked
  // takes the outcome — never a silent null.
  conns[1]!.say({ push: 'event', event: { type: 'ask-done', id: 'desk', ok: true } });
  const settled = await Promise.race([asked, new Promise<'waiting'>((r) => setTimeout(() => r('waiting'), 1_000))]);
  expect(settled).toBe(true);
});

// An ask whose frame never reached the daemon (cut with the connection) is not parked
// anywhere: nobody can consent, and the waiter is told so.
test('a drop with an ask that never landed settles as nobody consented', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  conns[0]!.partial = 12;
  const asked = client.askConfirm('desk', { title: 'skill «demo»', line: '/skill demo', hint: 'the person may load it' }, 'skill');
  await waitUntil(() => conns[0]!.written.some((c) => !Buffer.from(c).toString('utf8').includes('\n')), 2_000, 'a half-written ask');
  conns[0]!.drop();
  const settled = await Promise.race([asked, new Promise<'waiting'>((r) => setTimeout(() => r('waiting'), 1_000))]);
  expect(settled).toBeNull();
});

test('an answer verb answers with its outcome, stale included — never a silent no-op', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  // The daemon's reply carries the answer's fate; the caller reads it as `AnswerOutcome`.
  const answered = client.answerConfirm('desk', true);
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'answerConfirm'), 2_000, 'the answer');
  const applied = conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).find((f) => f.op === 'answerConfirm')!;
  conns[0]!.say({ n: applied.n, ok: true, outcome: { ok: 'applied' } });
  expect(await answered).toEqual({ ok: 'applied' });

  const again = client.answerAsk('desk', 'one more');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'answerAsk'), 2_000, 'the second answer');
  const stale = conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).find((f) => f.op === 'answerAsk')!;
  conns[0]!.say({ n: stale.n, ok: false, error: 'stale: the ask is already answered or has gone away', stale: true, outcome: { ok: 'stale' } });
  expect(await again).toEqual({ ok: 'stale' });
});

test('mark read answers applied or refused, and a lost frame names the verb', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const read = client.markRead('desk');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'markRead'), 2_000, 'the read mark');
  const frame = conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).find((f) => f.op === 'markRead')!;
  conns[0]!.say({ n: frame.n, ok: true });
  expect(await read).toEqual({ ok: true });

  const refused = client.markRead('nothing-here');
  await waitUntil(() => conns[0]!.lines()
    .filter((l) => (JSON.parse(l) as { op?: string }).op === 'markRead').length >= 2, 2_000, 'the refused read mark');
  const second = conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).filter((f) => f.op === 'markRead').at(-1)!;
  conns[0]!.say({ n: second.n, ok: false, error: 'markRead: no live conversation nothing-here' });
  expect(await refused).toEqual({ ok: 'refused', error: 'markRead: no live conversation nothing-here' });

  // A frame the connection dies with never reaches the brain: the caller is told so, in
  // the verb's own name, rather than left waiting.
  const lost = client.markRead('desk');
  await waitUntil(() => conns[0]!.lines()
    .filter((l) => (JSON.parse(l) as { op?: string }).op === 'markRead').length >= 3, 2_000, 'the lost read mark');
  conns[0]!.drop();
  expect(await lost).toEqual({ ok: 'refused', error: 'markRead: the request was lost with the connection' });
});

// What `snap` is on the wire when a test cares nothing for its fields.
const C = {
  snap: {
    version: 1, busy: null, activity: { label: '', phase: 'thinking', verb: '', toolCount: 0, turnTokens: 0 },
    pendingConfirm: null, pendingQuestion: null, queued: [], autoMode: 'ask', continueOffer: false, emptyAnswer: false,
  },
};

test('the host and the wire name one origin vocabulary', () => {
  const artifact = JSON.parse(fs.readFileSync(new URL('../../../packages/wire/schema.json', import.meta.url), 'utf8')) as {
    $defs: { WriteOrigin: { enum: string[] } };
  };
  // One list, two faces: the host's runtime vocabulary and the artifact a client generates
  // from. A value added to one without the other fails here.
  expect([...artifact.$defs.WriteOrigin.enum].sort()).toEqual([...WRITE_ORIGINS].sort());
});

test('a reconnect refreshes history and the line goes', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  // The daemon's handshake is what says `up`: a socket that merely opened is no brain.
  conns[0]!.say({ n: 0, ok: true });
  await waitUntil(() => client.connection === 'up', 2_000, 'the handshake up');
  expect(brainLostLine(client.connection)).toBeNull();

  // What the brain held before the loss.
  const before = client.attach();
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'attach'), 2_000, 'the first attach');
  const n0 = conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).filter((f) => f.op === 'attach').at(-1)!.n!;
  conns[0]!.say({ n: n0, ok: true, conversations: [{ id: 'desk', title: 'desk', status: 'working', tree: [], queue: [], ask: null, snap: C.snap }], rows: [{ id: 'desk', rows: [{ role: 'user', content: 'before' }] }] });
  await before;
  expect(client.draw('desk').messages).toMatchObject([{ content: 'before' }]);

  // The loss: the connection is gone and the standing line stands until a NEW handshake.
  conns[0]!.drop();
  await waitUntil(() => client.connection === 'down', 2_000, 'the drop');
  expect(brainLostLine(client.connection)).toBe(BRAIN_GONE);
  expect(events).toContainEqual({ type: 'down' });

  // A reconnect is not an `up`: the client does not guess the brain is back.
  await waitUntil(() => conns.length === 2, 2_000, 'the reconnect');
  await waitUntil(() => conns[1]!.lines().length >= 3, 2_000, 'the new handshake');
  expect(client.connection).toBe('down');

  // The daemon answers again: the line goes, and `attach` replaces the history a client
  // away missed with the brain's own.
  conns[1]!.say({ n: 0, ok: true });
  await waitUntil(() => client.connection === 'up', 2_000, 'the up after the return');
  expect(brainLostLine(client.connection)).toBeNull();
  const again = client.attach();
  await waitUntil(() => conns[1]!.lines().filter((l) => (JSON.parse(l) as { op?: string }).op === 'attach').length >= 2, 2_000, 'the reclaim');
  const n1 = conns[1]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).filter((f) => f.op === 'attach').at(-1)!.n!;
  conns[1]!.say({ n: n1, ok: true, conversations: [{ id: 'desk', title: 'desk', status: 'idle', tree: [], queue: [], ask: null, snap: C.snap }], rows: [{ id: 'desk', rows: [{ role: 'user', content: 'before' }, { role: 'assistant', content: 'after the return' }] }] });
  await again;
  expect(client.draw('desk').messages).toMatchObject([{ content: 'before' }, { content: 'after the return' }]);
});

test('the wire says up/down — a client never guesses', async () => {
  // The in-process client is never away: the same shape, one honest word.
  const local = new LocalBrainClient({ registry: { onChange() {}, live: () => [] } } as never);
  expect(local.connection).toBe('up');

  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  // A connection that has not answered its handshake is DOWN, not up: nothing about an
  // open socket says the brain behind it is there.
  expect(client.connection).toBe('down');

  conns[0]!.say({ n: 0, ok: true });
  await waitUntil(() => client.connection === 'up', 2_000, 'the daemon says up');
  conns[0]!.drop();
  await waitUntil(() => client.connection === 'down', 2_000, 'the daemon says down');
  await waitUntil(() => conns.length === 2, 2_000, 'the reconnect');
  await waitUntil(() => conns[1]!.lines().length >= 3, 2_000, 'the new handshake');
  // The reconnected socket alone says nothing: only the daemon's handshake may.
  expect(client.connection).toBe('down');

  // A daemon of another dialect refuses the handshake by name: the client says so,
  // rather than reading a refusal as a brain it can use.
  conns[1]!.say({ n: 0, ok: false, error: 'the daemon speaks wire 2' });
  await waitUntil(() => client.connection === 'refused(2)', 2_000, 'the refused dialect');
  expect(events).toContainEqual({ type: 'refused', dialect: '2' });
  expect(brainLostLine(client.connection)).toBe(BRAIN_REFUSED);
});

test('a stopping daemon on n:0 is a lost brain, not a strange wire', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  conns[0]!.say({ n: 0, ok: true });
  await waitUntil(() => client.connection === 'up', 2_000, 'the handshake up');

  // `stop` and `enqueue` go without a request number, and the daemon answers them on
  // `n: 0` too. A shutdown's refusal on that number is not a dialect: the client stays
  // up until the socket dies, then says the brain is gone — the standing line stands.
  conns[0]!.say({ n: 0, ok: false, error: 'the daemon is stopping' });
  await new Promise((r) => setTimeout(r, 10));
  expect(client.connection).toBe('up');
  conns[0]!.drop();
  await waitUntil(() => client.connection === 'down', 2_000, 'the drop');
  expect(brainLostLine(client.connection)).toBe(BRAIN_GONE);

  // A malformed line answers on `n: 0` the same way and is just as little a dialect.
  await waitUntil(() => conns.length === 2, 2_000, 'the reconnect');
  await waitUntil(() => conns[1]!.lines().length >= 3, 2_000, 'the new handshake');
  conns[1]!.say({ n: 0, ok: false, error: 'the daemon reads one JSON request per line' });
  conns[1]!.drop();
  await waitUntil(() => client.connection === 'down', 2_000, 'the second drop');
  expect(brainLostLine(client.connection)).toBe(BRAIN_GONE);
});

test('a handshake refused while the daemon stops ends down, never refused(unknown)', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  // The reconnect landed in the shutdown window: the greeting itself is refused with the
  // daemon's stopping words. That is not a wire mismatch, and the dead socket must leave
  // the client `down` — never stuck `refused(unknown)` with no line and no refusal.
  conns[0]!.say({ n: 0, ok: false, error: 'the daemon is stopping' });
  conns[0]!.drop();
  await waitUntil(() => client.connection === 'down', 2_000, 'the stopped handshake');
  expect(brainLostLine(client.connection)).toBe(BRAIN_GONE);
  expect(String(client.connection)).not.toContain('refused');
});

// The engine read is a read: its answer is the state or a refusal, never `undefined` on a
// malformed `ok` that would leave the screen dereferencing a missing plan.
test('the engine read refuses an answer that carries no state', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const asked = client.engine('desk');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'engine'), 2_000, 'the engine frame');
  const frame = conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).find((f) => f.op === 'engine')!;
  conns[0]!.say({ n: frame.n, ok: true });
  await expect(asked).rejects.toThrow('engine: the daemon answered without the state');

  // A state with holes is refused whole: one missing field is not a screen's state.
  const partial = client.engine('desk');
  await waitUntil(() => conns[0]!.lines().filter((l) => (JSON.parse(l) as { op?: string }).op === 'engine').length === 2, 2_000, 'the second engine frame');
  const last = conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).filter((f) => f.op === 'engine').at(-1)!;
  conns[0]!.say({ n: last.n, ok: true, engine: { plan: [], prompts: [], queue: [], autoMode: 'ask' } });
  await expect(partial).rejects.toThrow('engine: the daemon answered without the state');
});

// A snapshot push carries everything a screen reads of a session without a live object:
// the name, the model and effort, the usage and the child rows the watch draws. A rebuilt
// screen stands for its predecessor while a push says the same, and a child's new row
// replaces it as a row of the session does.
test('a snapshot push carries what the screen reads: the name, the model, the usage and the child rows', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  const snap = {
    version: 1,
    busy: null,
    activity: { label: '', phase: 'thinking', verb: '', toolCount: 0, turnTokens: 0 },
    pendingConfirm: null,
    pendingQuestion: null,
    queued: [],
    autoMode: 'ask',
    continueOffer: false,
    emptyAnswer: false,
    sessionId: 's-1',
    title: 'A named session',
    project: '/p/app',
    model: 'scripted',
    effort: 'high',
    summary: 'the handoff',
    usage: { promptTokens: 120, completionTokens: 30 },
    segmentStartedAt: 1_700_000_000_000,
    images: [1, 2],
    imageBriefs: [{ n: 1, name: 'a.png' }, { n: 2, name: 'b.png' }],
    children: [{ node: 'n1', label: 'maker', path: ['maker'], ask: null, rows: [{ role: 'assistant', content: 'the child' }] }],
  };
  const info = { id: 'desk', sessionId: 's-1', title: 'A named session', status: 'idle', tree: [], queue: [], ask: null, snap };
  conns[0]!.say({ push: 'snapshot', snapshot: { conversations: [info] } });

  const draw = client.draw('desk');
  expect(draw).toMatchObject({ sessionId: 's-1', title: 'A named session', project: '/p/app', model: 'scripted', effort: 'high', summary: 'the handoff', segmentStartedAt: 1_700_000_000_000, images: [1, 2] });
  expect(draw.imageBriefs).toEqual(snap.imageBriefs!);
  expect(draw.usage).toEqual({ promptTokens: 120, completionTokens: 30 });
  expect(draw.children).toHaveLength(1);
  expect(draw.children![0]!.rows).toEqual([{ role: 'assistant', content: 'the child' }]);

  // The same values in a new object keep the screen a view holds; a child's row moves it.
  const held = client.draw('desk');
  conns[0]!.say({ push: 'snapshot', snapshot: { conversations: [{ ...info, snap: { ...snap } }] } });
  expect(client.draw('desk')).toBe(held);
  conns[0]!.say({ push: 'snapshot', snapshot: { conversations: [{ ...info, snap: { ...snap, children: [{ ...snap.children[0]!, rows: [...snap.children[0]!.rows, { role: 'assistant', content: 'more' }] }] } }] } });
  expect(client.draw('desk')).not.toBe(held);
  expect(client.draw('desk').children![0]!.rows).toHaveLength(2);
});

// A session born in-process is pinned to its process key at birth and carries its session id
// only once it is first saved; the picker and the live take-back ask by that id. The brain
// resolves both names as one conversation, so a draw asked by either carries the rows its pin
// received — never an empty draw because the row cache is keyed by the other name.
test('a draw asked by a session id carries the rows its pin received', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  const rows = [
    { role: 'user', content: 'before the fork' },
    { role: 'assistant', content: 'the answer that stayed' },
  ];
  conns[0]!.say({ push: 'snapshot', snapshot: { conversations: [{ id: 'c5', sessionId: 'S', title: 'a session', status: 'idle', tree: [], queue: [], ask: null, snap: C.snap }] } });
  conns[0]!.say({ push: 'event', event: { type: 'rows', id: 'c5', rows } });

  expect(client.draw('c5').messages).toHaveLength(2);
  expect(client.draw('S').messages).toEqual(client.draw('c5').messages);
});

// A conversation the brain dropped — closed, parked, retired — takes its kept transcript
// and screen with it: what returns is the brain's to send again, never a copy this client
// kept from before it left.
test('a conversation that left the snapshot is forgotten with its transcript and its screen', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  conns[0]!.say({ n: 0, ok: true });
  const desk = { id: 'desk', sessionId: 'S', title: 'desk', status: 'idle', tree: [], queue: [], ask: null, snap: C.snap };
  const screens = (c: FakeConn) => c.lines().filter((l) => l.includes('"op":"setScreen"'));
  conns[0]!.say({ push: 'snapshot', snapshot: { conversations: [desk] } });
  conns[0]!.say({ push: 'event', event: { type: 'rows', id: 'desk', rows: [{ role: 'user', content: 'hi' }] } });
  const board = [{ label: 'Board', text: 'cursor on ABC-12' }];
  client.setScreen('desk', board);
  await waitUntil(() => screens(conns[0]!).length === 1, 2_000, 'the upload');
  const held = client.draw('desk');
  expect(held.messages).toHaveLength(1);

  // The conversation is gone from the brain and opens again.
  conns[0]!.say({ push: 'snapshot', snapshot: { conversations: [] } });
  conns[0]!.say({ push: 'snapshot', snapshot: { conversations: [desk] } });
  const back = client.draw('desk');
  expect(back.messages).toEqual([]); // the transcript is the brain's to send again
  expect(back).not.toBe(held); // what the draw shows moved: a new screen object
  // The brain kept no screen for a conversation it dropped: the upload goes again.
  client.setScreen('desk', board);
  await waitUntil(() => screens(conns[0]!).length === 2, 2_000, 'the re-upload');
  conns[0]!.say({ push: 'event', event: { type: 'rows', id: 'desk', rows: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'again' }] } });
  expect(client.draw('desk').messages).toHaveLength(2);
});

test('the context read refuses an answer that carries no reading', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  const op = (name: string) => conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).filter((f) => f.op === name).at(-1)!;

  const bare = client.context('desk');
  await waitUntil(() => !!op('context'), 2_000, 'the context frame');
  conns[0]!.say({ n: op('context').n, ok: true });
  await expect(bare).rejects.toThrow('context: the daemon answered without the reading');

  // A reading with a hole (no ratio) is refused whole, never drawn as an empty bar.
  const holey = client.context('desk');
  await waitUntil(() => conns[0]!.lines().filter((l) => (JSON.parse(l) as { op?: string }).op === 'context').length === 2, 2_000, 'the second context frame');
  conns[0]!.say({ n: op('context').n, ok: true, context: { reading: { used: 1, window: 2, measured: true, parts: [] }, stubbed: 0, recalled: 0 } });
  await expect(holey).rejects.toThrow('context: the daemon answered without the reading');
});

// A fresh session is an action, never a read: a frame the connection dies with is refused,
// never asked again (a second session is not the one the person asked for). A fork's reply
// names the row it made; one without an id is refused rather than handed on as an empty
// branch.
test('a lost fresh session is refused, and a fork answers the row it made', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  const op = (c: FakeConn, name: string) =>
    c.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).filter((f) => f.op === name).at(-1);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const carry = { prompts: ['an earlier question'], turn: 3, verb: 'Reading', drawnRows: [{ role: 'note', content: 'as drawn' }] };
  const made = client.newSession(carry);
  await waitUntil(() => !!op(conns[0]!, 'newSession'), 2_000, 'the new session frame');
  expect((op(conns[0]!, 'newSession') as { carry?: unknown }).carry).toEqual(carry);
  conns[0]!.say({ n: op(conns[0]!, 'newSession')!.n, ok: true, id: 'desk-2' });
  expect(await made).toEqual({ id: 'desk-2' });

  // The next frame dies with the connection: nothing says a session exists, so the caller
  // is told, never invented an id.
  const lost = client.newSession();
  await waitUntil(() => conns[0]!.lines().filter((l) => (JSON.parse(l) as { op?: string }).op === 'newSession').length === 2, 2_000, 'the second new session');
  conns[0]!.drop();
  await expect(lost).rejects.toThrow('newSession: the request was lost with the connection');

  await waitUntil(() => conns.length === 2, 2_000, 'the reconnect');
  await waitUntil(() => conns[1]!.lines().length >= 3, 2_000, 'the new handshake');
  const fork = client.fork('desk', 'fork');
  await waitUntil(() => !!op(conns[1]!, 'fork'), 2_000, 'the fork frame');
  conns[1]!.say({ n: op(conns[1]!, 'fork')!.n, ok: false, error: 'fork: the context this question was asked in is gone' });
  expect(await fork).toEqual({ refused: 'fork: the context this question was asked in is gone' });

  const malformed = client.fork('desk', 'fork');
  await waitUntil(() => conns[1]!.lines().filter((l) => (JSON.parse(l) as { op?: string }).op === 'fork').length === 2, 2_000, 'the second fork');
  conns[1]!.say({ n: op(conns[1]!, 'fork')!.n, ok: true });
  expect(await malformed).toEqual({ refused: 'fork: the daemon answered without the branch' });
});

// The queue's exits answer with the line(s) the brain removed from its queue; `null` is an
// empty queue, not a failure.
test('the queue exits carry the lines the brain hands back', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  const reply = async (op: string, body: Record<string, unknown>, run: () => Promise<unknown>): Promise<unknown> => {
    const asked = run();
    await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === op), 2_000, `the ${op} frame`);
    const frame = conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).filter((f) => f.op === op).at(-1)!;
    conns[0]!.say({ n: frame.n, ok: true, ...body });
    return asked;
  };
  expect(await reply('takeBackLast', { text: 'next' }, () => client.takeBackLast('desk'))).toEqual({ ok: true, text: 'next' });
  expect(await reply('takeBackLast', { text: null }, () => client.takeBackLast('desk'))).toEqual({ ok: true, text: null });
  expect(await reply('restoreQueue', { texts: ['one', 'two'] }, () => client.restoreQueue('desk'))).toEqual({ ok: true, texts: ['one', 'two'] });
});

// A path word's completion over the wire: the frame carries the conversation and the word
// as typed, the reply comes back as the completer's candidates and the directory they are
// relative to. The web's `/cd` and shell-mode completers read this same seam.
test('completePath carries the word and reads the candidates back', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  const lastN = (): number => (JSON.parse(conns[0]!.lines().at(-1)!) as { n: number }).n;

  const listed = client.completePath('desk', 'pro', true);
  await waitUntil(() => (JSON.parse(conns[0]!.lines().at(-1)!) as { op?: string }).op === 'completePath', 2_000, 'the completePath frame');
  expect(JSON.parse(conns[0]!.lines().at(-1)!)).toMatchObject({ op: 'completePath', id: 'desk', word: 'pro', dirsOnly: true });
  conns[0]!.say({ n: lastN(), ok: true, candidates: ['proj/'], names: { 'proj/': 'proj/' }, cwd: '/work' });
  expect(await listed).toEqual({ ok: true, candidates: ['proj/'], names: { 'proj/': 'proj/' }, cwd: '/work' });

  // `dirsOnly` is sent only when it is asked for — the frame is the request 1:1.
  const shellWord = client.completePath('desk', 'pro');
  await waitUntil(() => (JSON.parse(conns[0]!.lines().at(-1)!) as { op?: string }).op === 'completePath', 2_000, 'the second frame');
  expect(JSON.parse(conns[0]!.lines().at(-1)!)).not.toHaveProperty('dirsOnly');
  conns[0]!.say({ n: lastN(), ok: true, candidates: [], names: {}, cwd: '/work' });
  expect(await shellWord).toEqual({ ok: true, candidates: [], names: {}, cwd: '/work' });

  // A refusal is the daemon's own words; a malformed `ok` — an answer that carries
  // neither candidates nor cwd — is never read as an empty offer (an empty listing is a
  // reply that carries `[]`).
  const refused = client.completePath('desk', '-rf');
  conns[0]!.say({ n: lastN(), ok: false, error: 'completePath: a value is required, not another flag (met "-rf")' });
  expect(await refused).toEqual({ ok: 'refused', error: 'completePath: a value is required, not another flag (met "-rf")' });

  const malformed = client.completePath('desk', 'pro');
  conns[0]!.say({ n: lastN(), ok: true });
  expect(await malformed).toEqual({ ok: 'refused', error: 'completePath: the daemon answered without the candidates' });
});

test('the daemon answers an environment in exactly one place: the shellEnv reply', () => {
  // A source pin beside the schema's: no other reply may carry an environment, so the
  // world a terminal's `!!` runs in has one door. A line that answers it is named.
  const source = fs.readFileSync(new URL('../daemon.ts', import.meta.url), 'utf8');
  const sites = source.split('\n').filter((line) => /answer\([^)]*shellEnv/.test(line));
  expect(sites).toHaveLength(1);
  expect(sites[0]).toContain('shellEnv');
});

test('a screen is uploaded once per change, and sent again on a reconnect', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  conns[0]!.say({ n: 0, ok: true });
  const screens = (c: FakeConn) => c.lines().filter((l) => l.includes('"op":"setScreen"'));

  const board = [{ label: 'Board', text: 'cursor on ABC-12' }];
  client.setScreen('desk', board);
  await waitUntil(() => screens(conns[0]!).length === 1, 2_000, 'the upload');
  // The same screen twice is one upload: the render that asked again costs nothing.
  client.setScreen('desk', board);
  expect(screens(conns[0]!)).toHaveLength(1);

  // A brain that went away has no screen: a reconnect hands it the last one again.
  conns[0]!.drop();
  await waitUntil(() => conns.length === 2, 2_000, 'the reconnect');
  conns[1]!.say({ n: 0, ok: true });
  await waitUntil(() => screens(conns[1]!).length === 1, 2_000, 'the re-upload');
});

// The verbs the screen's commands reach the brain with answer a value, and a reply that
// lacks it is a malformed `ok`: refused in the verb's own name, never drawn as an empty
// one. An ACTION (openSession, setCwd, startChild) whose frame dies with the connection is
// lost, not asked again — the brain may have taken it.
test('the value-carrying verbs refuse a malformed answer and never invent one for a lost frame', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  const lastN = (): number => (JSON.parse(conns[0]!.lines().at(-1)!) as { n: number }).n;

  const cwd = client.setCwd('desk', { kind: 'default' });
  conns[0]!.say({ n: lastN(), ok: true });
  expect(await cwd).toEqual({ refused: 'setCwd: the daemon answered without the directory' });

  const kids = client.children('desk');
  conns[0]!.say({ n: lastN(), ok: true, children: { running: [{ node: 1 }], ended: [] } });
  await expect(kids).rejects.toThrow('children: the daemon answered without the list');

  const memory = client.memory('desk');
  conns[0]!.say({ n: lastN(), ok: true, memory: { global: [], project: [] } });
  await expect(memory).rejects.toThrow('memory: the daemon answered without the lists');

  const child = client.startChild('desk', { kind: 'subagent', label: 'helper', prompt: 'work', journalLine: '/subagent work' });
  conns[0]!.say({ n: lastN(), ok: true });
  expect(await child).toEqual({ refused: 'startChild: the daemon answered without the child' });

  // An action's frame dies with the connection: the answer says the request was lost, and
  // the verb is never sent twice.
  const lost = client.openSession('saved');
  conns[0]!.drop();
  expect(await lost).toEqual({ refused: 'openSession: the request was lost with the connection' });
  await waitUntil(() => conns.length === 2, 2_000, 'the reconnect');
  expect(conns[1]!.lines().some((l) => l.includes('openSession'))).toBe(false);
});

// The TUI's attach: the handshake is awaited before a screen, and the flip's greeting is
// asked after it. A wagon-1 daemon answers the handshake (the wire only grows inside a
// dialect) but not `hello`: the CLI's meeting, not a brain this client may claim.
test('attachDaemon refuses a daemon that answers the handshake but not the flip\'s greeting', async () => {
  let closed = false;
  const old = {
    connection: 'down' as const,
    events: (fn: (ev: BrainEvent) => void) => { setTimeout(() => fn({ type: 'up' }), 0); return () => {}; },
    hello: async () => false,
    closeConnection: () => { closed = true; },
  };
  const out = await attachDaemon('/sock', { newClient: () => old as never, timeoutMs: 200 });
  expect(out).toEqual({ kind: 'refused', reason: 'verbs' });
  expect(closed).toBe(true);
});

test('attachDaemon says up for a daemon of the flip, and a silent handshake is a failure', async () => {
  let closed = false;
  const flip = {
    connection: 'down' as const,
    events: (fn: (ev: BrainEvent) => void) => { setTimeout(() => fn({ type: 'up' }), 0); return () => {}; },
    hello: async () => true,
    closeConnection: () => { closed = true; },
  };
  const up = await attachDaemon('/sock', { newClient: () => flip as never, timeoutMs: 200 });
  expect(up.kind).toBe('up');

  const silent = {
    connection: 'down' as const,
    events: () => () => {},
    hello: async () => true,
    closeConnection: () => { closed = true; },
  };
  const gone = await attachDaemon('/sock', { newClient: () => silent as never, timeoutMs: 20 });
  expect(gone.kind).toBe('failed');
  expect(closed).toBe(true);
});

// The daemon's `send` answer is the turn's acceptance: a brain that is busy, or that
// refuses the turn, answers `accepted: false`, and the client must hand that back — never
// read a present reply as "sent".
test('a send the daemon did not take answers false over the wire', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  const sent = client.send('desk', 'while it works');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'send'), 2_000, 'the send');
  const frame = conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).find((f) => f.op === 'send')!;
  conns[0]!.say({ n: frame.n, ok: true, id: 'desk', accepted: false });
  expect(await sent).toBe(false);
});

// An `attach` answer speaks for the moment it was asked: a rows push the same conversation
// received after the ask is newer, and the answer must not put the older list back.
test('an attach answer does not overwrite rows a push delivered while it was in flight', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const read = client.attach();
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'attach'), 2_000, 'the attach');
  const attached = conns[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).filter((f) => f.op === 'attach').at(-1)!;
  // The row lands after the ask was sent but before the answer: the newer state.
  conns[0]!.say({ push: 'event', event: { type: 'rows', id: 'desk', rows: [{ role: 'user', content: 'newer' }] } });
  conns[0]!.say({ n: attached.n, ok: true, conversations: [{ id: 'desk', title: 'desk', status: 'idle', tree: [], queue: [], ask: null, snap: C.snap }], rows: [{ id: 'desk', rows: [{ role: 'user', content: 'stale' }] }] });
  await read;
  expect(client.draw('desk').messages).toMatchObject([{ content: 'newer' }]);
});

// A closed door has nobody to answer: the verbs the chat may still call settle at once in
// their own words instead of registering a pending the client will never hear back on.
test('a closed client settles send, askUser and askConfirm instead of parking them', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');
  client.closeConnection();

  expect(await client.send('desk', 'gone')).toBe(false);
  await expect(client.askUser('desk', [{ question: 'value?', options: [] }]))
    .rejects.toThrow('the daemon client is closed');
  expect(await client.askConfirm('desk', { title: 'skill', line: '/skill', hint: 'trust it' })).toBeNull();
  // Nothing was written for them: the socket ended with the close.
  expect(conns).toHaveLength(1);
});

// The pipeline door's verbs on the wire: the daemon's reply shapes for the list, the
// detail, the person's run and canRun, and the pipeline filter's frame beside them.
test('schedule pause and resume cross the wire, and a daemon refusal keeps its words', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const paused = client.schedulePause('morning-digest');
  const refused = client.scheduleResume('bad id');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'scheduleResume'), 2_000, 'the verbs');

  const sent = conns[0]!.lines()
    .map((l) => JSON.parse(l) as { n?: number; op?: string; id?: string })
    .filter((f) => String(f.op).startsWith('schedule'));
  expect(sent.map((f) => f.op)).toEqual(['schedulePause', 'scheduleResume']);
  expect(sent.map((f) => f.id)).toEqual(['morning-digest', 'bad id']);
  conns[0]!.say({ n: sent[0]!.n, ok: true });
  conns[0]!.say({ n: sent[1]!.n, ok: false, error: 'scheduleResume: the id «bad id» is not an id — letters, digits and - only' });
  expect(await paused).toEqual({ ok: true });
  expect(await refused).toEqual({ refused: 'scheduleResume: the id «bad id» is not an id — letters, digits and - only' });
});

// The trigger bindings on the wire: pause and resume carry the rule name and keep the
// brain's refusal in its own words, and the list is a read whose answer must carry whole
// rows (a malformed or missing list is refused, never shown as "no bindings").
test('triggers list, pause and resume cross the wire, and a malformed list is refused', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const listed = client.triggersList();
  const paused = client.triggersPause('release-watcher');
  const refused = client.triggersResume('bad.rule');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'triggersResume'), 2_000, 'the verbs');

  const sent = conns[0]!.lines()
    .map((l) => JSON.parse(l) as { n?: number; op?: string; rule?: string })
    .filter((f) => String(f.op).startsWith('triggers'));
  expect(sent.map((f) => f.op)).toEqual(['triggersList', 'triggersPause', 'triggersResume']);
  expect(sent.slice(1).map((f) => f.rule)).toEqual(['release-watcher', 'bad.rule']);
  conns[0]!.say({ n: sent[0]!.n, ok: true, triggers: [{ rule: 'release-watcher', pipelines: ['release-notes'], paused: false }] });
  conns[0]!.say({ n: sent[1]!.n, ok: true });
  conns[0]!.say({ n: sent[2]!.n, ok: false, error: 'triggersResume: the rule «bad.rule» is not a rule name — a plain word, no "." or "/" in it' });
  expect(await listed).toEqual([{ rule: 'release-watcher', pipelines: ['release-notes'], paused: false }]);
  expect(await paused).toEqual({ ok: true });
  expect(await refused).toEqual({ refused: 'triggersResume: the rule «bad.rule» is not a rule name — a plain word, no "." or "/" in it' });

  // A reply with no well-formed rows is refused: the door never invents an empty list.
  const { conns: conns2, connect: connect2 } = wire();
  const second = new SocketBrainClient('sock', connect2);
  clients.push(second);
  await waitUntil(() => conns2[0]!.lines().length >= 3, 2_000, 'the handshake');
  const bad = second.triggersList();
  await waitUntil(() => conns2[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'triggersList'), 2_000, 'the list');
  const frame = conns2[0]!.lines().map((l) => JSON.parse(l) as { n?: number; op?: string }).find((f) => f.op === 'triggersList')!;
  conns2[0]!.say({ n: frame.n, ok: true, triggers: [{ rule: 'x', pipelines: 'nope', paused: false }] });
  await expect(bad).rejects.toThrow('triggersList: the daemon answered without the triggers');
});

// The person's own lever over a pipeline is an action, like a schedule's pause: the name
// and the project ride the frame, the daemon's refusal crosses in its own words, and the
// bare `ok` is the applied write.
test('the pipeline lever verbs cross the wire: enable and disable carry the name and keep the brain\'s words', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const off = client.pipelineDisable('release-notes', '/proj');
  const on = client.pipelineEnable('gone');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'pipelineEnable'), 2_000, 'the verbs');

  const sent = conns[0]!.lines()
    .map((l) => JSON.parse(l) as { n?: number; op?: string } & Record<string, unknown>)
    .filter((f) => f.op === 'pipelineDisable' || f.op === 'pipelineEnable');
  expect(sent.map((f) => f.op)).toEqual(['pipelineDisable', 'pipelineEnable']);
  expect(sent[0]).toMatchObject({ name: 'release-notes', project: '/proj' });
  expect(sent[1]).toMatchObject({ name: 'gone' });
  expect(sent[1]!.project).toBeUndefined();
  conns[0]!.say({ n: sent[0]!.n, ok: true });
  conns[0]!.say({ n: sent[1]!.n, ok: false, error: 'pipelineEnable: no pipeline named «gone»' });
  expect(await off).toEqual({ ok: true });
  expect(await on).toEqual({ refused: 'pipelineEnable: no pipeline named «gone»' });
});

// The desk's new and remove verbs are actions like the levers: the name rides the frame
// and the daemon's refusal crosses in its own words.
test('pipelineNew, pipelineRemove and triggersRemove cross the wire with their names', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const made = client.pipelineNew('fresh', '/proj');
  const removed = client.pipelineRemove('release-notes', '/proj');
  const unbound = client.triggersRemove('release-watcher');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'triggersRemove'), 2_000, 'the verbs');
  const sent = conns[0]!.lines()
    .map((l) => JSON.parse(l) as { n?: number; op?: string } & Record<string, unknown>)
    .filter((f) => f.op === 'pipelineNew' || f.op === 'pipelineRemove' || f.op === 'triggersRemove');
  expect(sent.map((f) => f.op)).toEqual(['pipelineNew', 'pipelineRemove', 'triggersRemove']);
  expect(sent[0]).toMatchObject({ name: 'fresh', project: '/proj' });
  expect(sent[1]).toMatchObject({ name: 'release-notes', project: '/proj' });
  expect(sent[2]).toMatchObject({ rule: 'release-watcher' });
  conns[0]!.say({ n: sent[0]!.n, ok: true });
  conns[0]!.say({ n: sent[1]!.n, ok: true });
  conns[0]!.say({ n: sent[2]!.n, ok: false, error: 'triggersRemove: no binding named «release-watcher»' });
  expect(await made).toEqual({ ok: true });
  expect(await removed).toEqual({ ok: true });
  expect(await unbound).toEqual({ refused: 'triggersRemove: no binding named «release-watcher»' });
});

test('the pipeline door verbs cross the wire: list, detail, run, canRun and the pipeline filter', async () => {
  const { conns, connect } = wire();
  const client = new SocketBrainClient('sock', connect);
  clients.push(client);
  await waitUntil(() => conns[0]!.lines().length >= 3, 2_000, 'the handshake');

  const list = client.pipelineList('/proj');
  const detail = client.pipelineDetail('release-notes', '/proj');
  const ran = client.pipelineRun('release-notes', { version: '1.2.3' }, { project: '/proj' });
  const bad = client.pipelineRun('release-notes', {}, { project: '/proj' });
  const can = client.pipelineCanRun('release-notes', '/proj');
  const runs = client.pipelineRuns(undefined, 'release-notes');
  await waitUntil(() => conns[0]!.lines().some((l) => (JSON.parse(l) as { op?: string }).op === 'pipelineRuns'), 2_000, 'the verbs');

  const sent = conns[0]!.lines()
    .map((l) => JSON.parse(l) as { n?: number; op?: string } & Record<string, unknown>)
    .filter((f) => String(f.op).startsWith('pipeline'));
  expect(sent.map((f) => f.op)).toEqual(['pipelineList', 'pipelineDetail', 'pipelineRun', 'pipelineRun', 'pipelineCanRun', 'pipelineRuns']);
  expect(sent[0]).toMatchObject({ project: '/proj' });
  expect(sent[1]).toMatchObject({ name: 'release-notes', project: '/proj' });
  expect(sent[2]).toMatchObject({ name: 'release-notes', args: { version: '1.2.3' }, opts: { project: '/proj' } });
  // The pipeline filter names the pipeline and no lane: the read spans every lane.
  expect(sent[5]).toMatchObject({ pipeline: 'release-notes' });
  expect(sent[5]!.sourceKey).toBeUndefined();

  const nOf = (i: number): number => sent[i]!.n!;
  conns[0]!.say({ n: nOf(0), ok: true, rows: [{ name: 'release-notes', agent: 'job' }], shadowed: [], errors: [] });
  conns[0]!.say({ n: nOf(1), ok: true, entry: { name: 'release-notes' }, schedules: [], scheduleError: 'the schedules registry /x cannot be read', runs: [] });
  conns[0]!.say({ n: nOf(2), ok: true, result: { ok: true, sessionId: 's-1' } });
  conns[0]!.say({ n: nOf(3), ok: true, result: { ok: false, reason: 'invalid-args', message: 'the argument «version» is required and no value was given' } });
  conns[0]!.say({ n: nOf(4), ok: true, can: { ok: false, reason: 'disabled', message: 'the pipeline «release-notes» is disabled in its definition' } });
  conns[0]!.say({ n: nOf(5), ok: true, runs: [{ sourceKey: 'person', dedupeKey: 'k', startedAt: '2027-01-01T00:00:00.000Z', deferrals: [], pipeline: 'release-notes' }] });

  expect(await list).toEqual({ ok: true, rows: [{ name: 'release-notes', agent: 'job' }], shadowed: [], errors: [] });
  expect(await detail).toMatchObject({ ok: true, entry: { name: 'release-notes' }, schedules: [], scheduleError: expect.stringContaining('cannot be read'), runs: [] });
  expect(await ran).toEqual({ ok: true, sessionId: 's-1' });
  expect(await bad).toEqual({ ok: false, reason: 'invalid-args', message: expect.stringContaining('version') });
  expect(await can).toEqual({ ok: false, reason: 'disabled', message: expect.stringContaining('disabled') });
  expect((await runs).rows.map((r) => r.pipeline)).toEqual(['release-notes']);
});
