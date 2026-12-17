// The dictate broker (src/server/dictate-broker.ts): one dictation-capable peer holds
// the seat, an asking peer's start/stop/cancel round-trips through it with request-id
// matching, and the engine's partials fan out to the one asker the run belongs to.
// Fake peers are plain objects — the daemon's door (deps.control/deps.partial) is where
// the pushes land, so the tests read them back out of recorded arrays.
import { expect, test } from 'bun:test';
import type { DictateControlEvent, DictatePartialEvent } from '@flow-assist/wire';
import { createDictateBroker, DICTATE_FINAL_MS } from '../dictate-broker.ts';

interface FakePeer {
  send(line: string): void;
  lines: string[];
}
const fakePeer = (): FakePeer => {
  const lines: string[] = [];
  return { send: (line: string) => { lines.push(line); }, lines };
};

// Every broker runs on a 20 ms bound so a wait the test forgets to settle resolves on
// its own instead of hanging the suite on the production minute.
const harness = () => {
  const controls: Array<{ peer: FakePeer; ev: DictateControlEvent }> = [];
  const partials: Array<{ peer: FakePeer; ev: DictatePartialEvent }> = [];
  const broker = createDictateBroker({
    control: (peer, ev) => controls.push({ peer: peer as FakePeer, ev }),
    partial: (peer, ev) => partials.push({ peer: peer as FakePeer, ev }),
    waitMs: 20,
  });
  return { broker, controls, partials };
};

const withHolder = () => {
  const h = harness();
  const holder = fakePeer();
  expect(h.broker.declare(holder)).toBe('held');
  return { ...h, holder };
};

test('a start with no declarer is refused in the machine\'s own words, nothing pushed', async () => {
  const { broker, controls } = harness();
  const peer = fakePeer();
  const answer = await broker.dictate(peer, 'start');
  expect(answer).toEqual({ ok: false, error: 'flow-assist-menubar is not connected — dictation runs on the menu bar app.' });
  expect(controls).toHaveLength(0);
  // The broker touches no socket itself: the pushes leave only through the deps.
  expect(peer.lines).toHaveLength(0);
});

test('a start reaches exactly the holder, with the language when given and without the key when not', async () => {
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  const withLanguage = broker.dictate(asker, 'start', 'ru');
  expect(controls).toHaveLength(1);
  expect(controls[0]!.peer).toBe(holder);
  expect(controls[0]!.ev).toMatchObject({ type: 'dictateControl', action: 'start', language: 'ru' });
  expect(controls[0]!.ev.request.startsWith('dictate-')).toBe(true);

  // The engine refuses; the run is gone, and the next ask goes out with no language
  // key at all — never present-and-undefined.
  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'error', error: 'no model' })).toBe(true);
  expect(await withLanguage).toEqual({ ok: false, error: 'no model' });

  const without = broker.dictate(asker, 'start');
  expect(controls).toHaveLength(2);
  expect('language' in controls[1]!.ev).toBe(false);
  expect(broker.result(holder, { request: controls[1]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await without).toEqual({ ok: true });
});

test('a second declarer is idle while the first holds', async () => {
  const { broker, controls, holder } = withHolder();
  const second = fakePeer();
  expect(broker.declare(second)).toBe('taken');

  const asker = fakePeer();
  const waiting = broker.dictate(asker, 'start');
  // One push, to the holder — the idle declarer hears nothing.
  expect(controls).toHaveLength(1);
  expect(controls[0]!.peer).toBe(holder);

  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await waiting).toEqual({ ok: true });
});

test('a second start while a recording is active is refused, naming the holder', async () => {
  const { broker, controls, holder } = withHolder();
  const first = fakePeer();
  const active = broker.dictate(first, 'start');
  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await active).toEqual({ ok: true });

  // From another client — and the push count stays at one.
  const second = fakePeer();
  expect(await broker.dictate(second, 'start')).toEqual({ ok: false, error: 'already recording — started by flow-assist-menubar.' });
  expect(controls).toHaveLength(1);
});

test('a partial reaches only that run\'s asker, while the run waits', async () => {
  const { broker, controls, partials, holder } = withHolder();
  const asker = fakePeer();
  const bystander = fakePeer();
  const waiting = broker.dictate(asker, 'start');
  const request = controls[0]!.ev.request;
  expect(broker.result(holder, { request, kind: 'accepted' })).toBe(true);
  expect(await waiting).toEqual({ ok: true });

  expect(broker.result(holder, { request, kind: 'partial', text: 'hello ' })).toBe(true);
  expect(partials).toHaveLength(1);
  expect(partials[0]!.peer).toBe(asker);
  expect(partials[0]!.ev).toEqual({ type: 'dictatePartial', request, text: 'hello ' });
});

test('a final settles the waiting stop with its text and capped', async () => {
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  const startRequest = controls[0]!.ev.request;
  expect(broker.result(holder, { request: startRequest, kind: 'accepted' })).toBe(true);
  expect(await started).toEqual({ ok: true });

  const stopped = broker.dictate(asker, 'stop');
  expect(controls[1]!.ev).toMatchObject({ type: 'dictateControl', action: 'stop' });
  const stopRequest = controls[1]!.ev.request;
  expect(broker.result(holder, { request: stopRequest, kind: 'final', text: 'done', capped: true })).toBe(true);
  expect(await stopped).toEqual({ ok: true, text: 'done', capped: true });

  // A final without `capped` leaves the key out of the answer rather than carrying an
  // undefined one: a fresh run, a stop, a bare final.
  const started2 = broker.dictate(asker, 'start');
  expect(broker.result(holder, { request: controls[2]!.ev.request, kind: 'accepted' })).toBe(true);
  const stopped2 = broker.dictate(asker, 'stop');
  expect(broker.result(holder, { request: controls[3]!.ev.request, kind: 'final', text: 'again' })).toBe(true);
  const answer = await stopped2;
  expect(answer).toEqual({ ok: true, text: 'again' });
  expect('capped' in answer).toBe(false);
});

test('an error settles the waiting promise as a failure and leaves the machine usable', async () => {
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  const waiting = broker.dictate(asker, 'start');
  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'error', error: 'microphone is denied' })).toBe(true);
  expect(await waiting).toEqual({ ok: false, error: 'microphone is denied' });

  // The failed run did not wedge the machine: the next start is pushed to the holder.
  const next = broker.dictate(asker, 'start');
  expect(controls).toHaveLength(2);
  expect(broker.result(holder, { request: controls[1]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await next).toEqual({ ok: true });
});

test('a late partial after the final settles nothing — no throw, no fan-out', async () => {
  const { broker, controls, partials, holder } = withHolder();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'accepted' })).toBe(true);
  const stopped = broker.dictate(asker, 'stop');
  expect(broker.result(holder, { request: controls[1]!.ev.request, kind: 'final', text: 'done' })).toBe(true);
  await stopped;

  // The run is over: a straggler partial for its request is dropped whole.
  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'partial', text: 'straggler' })).toBe(false);
  expect(partials).toHaveLength(0);
});

test('the holder leaving fails the pending stop and frees the seat for a new declarer', async () => {
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'accepted' })).toBe(true);
  const stopped = broker.dictate(asker, 'stop');

  broker.release(holder);
  expect(await stopped).toEqual({ ok: false, error: 'flow-assist-menubar left — the recording ended.' });

  // The seat is free: the next declarer takes it and the next start reaches it.
  const next = fakePeer();
  expect(broker.declare(next)).toBe('held');
  const restarted = broker.dictate(asker, 'start');
  expect(controls[2]!.peer).toBe(next);
  expect(broker.result(next, { request: controls[2]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await restarted).toEqual({ ok: true });
});

test('an asker leaving sends the cancel upstream and drops its own waits', async () => {
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  const startRequest = controls[0]!.ev.request;
  expect(broker.result(holder, { request: startRequest, kind: 'accepted' })).toBe(true);
  const stopped = broker.dictate(asker, 'stop');

  broker.release(asker);
  expect(await stopped).toEqual({ ok: false, error: 'dictation cancelled — the client that asked left.' });
  expect(controls[2]!.ev).toEqual({ type: 'dictateControl', request: startRequest, action: 'cancel' });

  // The run went with the asker: another client may start anew.
  const other = fakePeer();
  const next = broker.dictate(other, 'start');
  expect(controls[3]!.ev.action).toBe('start');
  expect(broker.result(holder, { request: controls[3]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await next).toEqual({ ok: true });
});

test('silence past the bound resolves the refusal in the holder\'s name and clears the wait', async () => {
  expect(DICTATE_FINAL_MS).toBe(60_000);
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  const answer = await broker.dictate(asker, 'start');
  expect(answer).toEqual({ ok: false, error: 'flow-assist-menubar did not answer in time.' });

  // The timed-out run did not wedge the machine.
  const next = broker.dictate(asker, 'start');
  expect(controls).toHaveLength(2);
  expect(broker.result(holder, { request: controls[1]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await next).toEqual({ ok: true });
});

test('a cancel discards the wait, tells the holder, and answers at once', async () => {
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  const startRequest = controls[0]!.ev.request;
  expect(broker.result(holder, { request: startRequest, kind: 'accepted' })).toBe(true);
  const stopped = broker.dictate(asker, 'stop');

  expect(await broker.dictate(asker, 'cancel')).toEqual({ ok: true });
  expect(await stopped).toEqual({ ok: false, error: 'dictation cancelled.' });
  expect(controls[2]!.ev).toEqual({ type: 'dictateControl', request: startRequest, action: 'cancel' });

  // The run is gone: a fresh start is pushed to the holder again.
  const next = broker.dictate(asker, 'start');
  expect(controls).toHaveLength(4);
  expect(broker.result(holder, { request: controls[3]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await next).toEqual({ ok: true });
});

test('a wordless partial or final settles nothing — the wire check the artifact cannot carry', () => {
  const { broker, controls, partials, holder } = withHolder();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  const request = controls[0]!.ev.request;
  expect(broker.result(holder, { request, kind: 'partial' })).toBe(false);
  expect(broker.result(holder, { request, kind: 'final' })).toBe(false);
  expect(partials).toHaveLength(0);

  // The ask still waits for its own answer after the wordless reports.
  expect(broker.result(holder, { request, kind: 'accepted' })).toBe(true);
  expect(started).resolves.toEqual({ ok: true });
});
