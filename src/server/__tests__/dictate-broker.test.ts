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

test('a preparing report settles the waiting start and records nothing — the seat stays free', async () => {
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  // The model bundle is downloading: the start answers with the preparing shape —
  // an ok that is not an accepted start — and no run exists behind it.
  const waiting = broker.dictate(asker, 'start');
  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'preparing' })).toBe(true);
  expect(await waiting).toEqual({ ok: true, preparing: true });

  // Nothing is recorded: the person's next start reaches the holder with a fresh
  // request id, never the already-recording refusal.
  const next = broker.dictate(asker, 'start');
  expect(controls).toHaveLength(2);
  expect(controls[1]!.ev.request).not.toBe(controls[0]!.ev.request);
  expect(broker.result(holder, { request: controls[1]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await next).toEqual({ ok: true });
});

test('a preparing report with no waiting start, or answering a stop, is a stray', async () => {
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  // Nobody waits: the report belongs to no request the machine holds.
  expect(broker.result(holder, { request: 'dictate-404', kind: 'preparing' })).toBe(false);

  // A stop waits while a run lives; the bundle is already there, and a preparing
  // answering it settles nothing.
  const started = broker.dictate(asker, 'start');
  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'accepted' })).toBe(true);
  await started;
  const stopped = broker.dictate(asker, 'stop');
  expect(broker.result(holder, { request: controls[1]!.ev.request, kind: 'preparing' })).toBe(false);
  expect(broker.result(holder, { request: controls[1]!.ev.request, kind: 'final', text: 'done' })).toBe(true);
  expect(await stopped).toEqual({ ok: true, text: 'done' });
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

// A door the test can break and heal, for the pushes: a throw from deps.control is the
// daemon's send failing under the broker's feet. The seat is declared, like withHolder.
const withBreakableDoor = () => {
  let broken = false;
  const controls: Array<{ peer: FakePeer; ev: DictateControlEvent }> = [];
  const partials: Array<{ peer: FakePeer; ev: DictatePartialEvent }> = [];
  const broker = createDictateBroker({
    control: (peer, ev) => {
      if (broken) throw new Error('socket closed');
      controls.push({ peer: peer as FakePeer, ev });
    },
    partial: (peer, ev) => partials.push({ peer: peer as FakePeer, ev }),
    waitMs: 20,
  });
  const holder = fakePeer();
  expect(broker.declare(holder)).toBe('held');
  return { broker, controls, partials, holder, setBroken: (v: boolean) => { broken = v; } };
};

test('the cap\'s auto-stop final with no pending stop keeps the transcript, and the owner\'s next stop settles it', async () => {
  const { broker, controls, partials, holder } = withHolder();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  const runRequest = controls[0]!.ev.request;
  expect(broker.result(holder, { request: runRequest, kind: 'accepted' })).toBe(true);
  expect(await started).toEqual({ ok: true });

  // The engine hits the 2-minute cap and auto-stops, echoing the run's own id; no
  // stop was ever asked. The report belongs to the live run: consumed, not a stray —
  // and the transcript is kept for the run's owner, never dropped.
  expect(broker.result(holder, { request: runRequest, kind: 'final', text: 'capped transcript', capped: true })).toBe(true);
  expect(partials).toHaveLength(0);

  // The owner's next stop settles the kept transcript, though no run is live: the
  // TUI's stop ask ends with the words the cap cut off, `capped` noted.
  expect(await broker.dictate(asker, 'stop')).toEqual({ ok: true, text: 'capped transcript', capped: true });

  // Paid once: the second stop reads the plain refusal — no run, no payout.
  expect(await broker.dictate(asker, 'stop')).toEqual({ ok: false, error: 'nothing is recording.' });

  // The seat is fresh: a start reaches the holder under a new request id, and the
  // fresh run's stop takes its own path — no payout answers for it.
  const next = broker.dictate(asker, 'start');
  expect(controls).toHaveLength(2);
  expect(controls[1]!.ev.request).not.toBe(runRequest);
  expect(broker.result(holder, { request: controls[1]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await next).toEqual({ ok: true });

  const stopped = broker.dictate(asker, 'stop');
  expect(controls[2]!.ev).toMatchObject({ type: 'dictateControl', action: 'stop' });
  expect(broker.result(holder, { request: controls[2]!.ev.request, kind: 'final', text: 'fresh words' })).toBe(true);
  expect(await stopped).toEqual({ ok: true, text: 'fresh words' });
});

test('a bystander\'s stop never settles the kept transcript — the payout waits for its owner', async () => {
  const { broker, controls, holder } = withHolder();
  const owner = fakePeer();
  const bystander = fakePeer();

  const started = broker.dictate(owner, 'start');
  const runRequest = controls[0]!.ev.request;
  expect(broker.result(holder, { request: runRequest, kind: 'accepted' })).toBe(true);
  expect(await started).toEqual({ ok: true });

  // The cap's auto-stop keeps the transcript for the run's owner.
  expect(broker.result(holder, { request: runRequest, kind: 'final', text: 'the owner\'s words', capped: true })).toBe(true);

  // The bystander's stop ends nothing and learns only that it has no run of its own —
  // the kept transcript is not handed to a stranger, and the payout stands.
  expect(await broker.dictate(bystander, 'stop')).toEqual({ ok: false, error: 'no dictation run of yours is active.' });

  // The owner's stop settles it whole, exactly once.
  expect(await broker.dictate(owner, 'stop')).toEqual({ ok: true, text: 'the owner\'s words', capped: true });
  expect(await broker.dictate(owner, 'stop')).toEqual({ ok: false, error: 'nothing is recording.' });
});

test('the owner\'s cancel discards the kept transcript — the person said cancel', async () => {
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  const runRequest = controls[0]!.ev.request;
  expect(broker.result(holder, { request: runRequest, kind: 'accepted' })).toBe(true);
  expect(await started).toEqual({ ok: true });

  expect(broker.result(holder, { request: runRequest, kind: 'final', text: 'never kept', capped: true })).toBe(true);

  // The cancel answers at once (the run is already over at the engine — no push), and
  // the payout goes with it: the person's next stop reads the plain refusal.
  expect(await broker.dictate(asker, 'cancel')).toEqual({ ok: true });
  expect(await broker.dictate(asker, 'stop')).toEqual({ ok: false, error: 'nothing is recording.' });
});

test('a stop from a client that owns no run is refused, and the owner\'s recording goes on', async () => {
  const { broker, controls, partials, holder } = withHolder();
  const owner = fakePeer();
  const bystander = fakePeer();

  const started = broker.dictate(owner, 'start');
  const runRequest = controls[0]!.ev.request;
  expect(broker.result(holder, { request: runRequest, kind: 'accepted' })).toBe(true);
  expect(await started).toEqual({ ok: true });

  // The stranger's stop ends nothing and learns nothing: the machine's own words name
  // no run, no owner, no recording — and no stop push reaches the holder.
  expect(await broker.dictate(bystander, 'stop')).toEqual({ ok: false, error: 'no dictation run of yours is active.' });
  expect(controls).toHaveLength(1);

  // The owner's recording is untouched: its partial still fans to it alone.
  expect(broker.result(holder, { request: runRequest, kind: 'partial', text: 'still going ' })).toBe(true);
  expect(partials).toHaveLength(1);
  expect(partials[0]!.peer).toBe(owner);

  // The owner's own stop still settles with the transcript.
  const stopped = broker.dictate(owner, 'stop');
  expect(controls[1]!.ev).toMatchObject({ type: 'dictateControl', action: 'stop' });
  expect(broker.result(holder, { request: controls[1]!.ev.request, kind: 'final', text: 'the owner\'s line' })).toBe(true);
  expect(await stopped).toEqual({ ok: true, text: 'the owner\'s line' });
});

test('an auto-stop final echoing the run\'s own id settles the owner\'s waiting stop', async () => {
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  const runRequest = controls[0]!.ev.request;
  expect(broker.result(holder, { request: runRequest, kind: 'accepted' })).toBe(true);
  expect(await started).toEqual({ ok: true });

  // The owner's stop waits; the engine auto-stops and answers the RUN's id, not the
  // stop's — the fallback settles the owner's own wait with the transcript, and the
  // run ends so the next start is not refused for a recording that is over.
  const stopped = broker.dictate(asker, 'stop');
  expect(broker.result(holder, { request: runRequest, kind: 'final', text: 'auto transcript' })).toBe(true);
  expect(await stopped).toEqual({ ok: true, text: 'auto transcript' });

  const next = broker.dictate(asker, 'start');
  // The pushes so far: the first start, the owner's stop, and the fresh start.
  expect(controls).toHaveLength(3);
  expect(broker.result(holder, { request: controls[2]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await next).toEqual({ ok: true });
});

test('a holder swap clears the kept transcript — the new holder\'s seat owes nothing to the gone run', async () => {
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  const runRequest = controls[0]!.ev.request;
  expect(broker.result(holder, { request: runRequest, kind: 'accepted' })).toBe(true);
  expect(await started).toEqual({ ok: true });

  // The cap's auto-stop keeps the transcript for the owner's next stop.
  expect(broker.result(holder, { request: runRequest, kind: 'final', text: 'auto transcript', capped: true })).toBe(true);

  // The holder leaves and a new declarer takes the seat: the kept transcript went
  // with the old holder — the new one never saw the run — and the owner's stop reads
  // the plain refusal.
  broker.release(holder);
  const next = fakePeer();
  expect(broker.declare(next)).toBe('held');
  expect(await broker.dictate(asker, 'stop')).toEqual({ ok: false, error: 'nothing is recording.' });
});

test('a fresh start leaves the kept transcript behind — the machine holds one loose end at most', async () => {
  const { broker, controls, holder } = withHolder();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  const runRequest = controls[0]!.ev.request;
  expect(broker.result(holder, { request: runRequest, kind: 'accepted' })).toBe(true);
  expect(await started).toEqual({ ok: true });

  // The cap keeps the transcript, and the person starts over instead of stopping:
  // the fresh run takes the seat, and the kept transcript goes with it.
  expect(broker.result(holder, { request: runRequest, kind: 'final', text: 'left behind', capped: true })).toBe(true);
  const next = broker.dictate(asker, 'start');
  expect(controls).toHaveLength(2);
  expect(controls[1]!.ev.request).not.toBe(runRequest);
  expect(broker.result(holder, { request: controls[1]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await next).toEqual({ ok: true });

  // The fresh run stops through its own path and settles with its own words — the
  // kept transcript answers for no later stop.
  const stopped = broker.dictate(asker, 'stop');
  expect(controls[2]!.ev).toMatchObject({ type: 'dictateControl', action: 'stop' });
  expect(broker.result(holder, { request: controls[2]!.ev.request, kind: 'final', text: 'fresh words' })).toBe(true);
  expect(await stopped).toEqual({ ok: true, text: 'fresh words' });
  expect(await broker.dictate(asker, 'stop')).toEqual({ ok: false, error: 'nothing is recording.' });
});

test('a throwing door unwinds the start it was about to serve and leaves the machine usable', async () => {
  const { broker, controls, setBroken, holder } = withBreakableDoor();
  const asker = fakePeer();

  setBroken(true);
  expect(await broker.dictate(asker, 'start')).toEqual({ ok: false, error: 'flow-assist-menubar could not be reached — socket closed.' });

  // No stranded wait, no zombie run: the healed door carries the next start whole.
  setBroken(false);
  const next = broker.dictate(asker, 'start');
  expect(controls).toHaveLength(1);
  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await next).toEqual({ ok: true });
});

test('a throwing door unwinds the stop it was about to serve, and the run stays for a later cancel', async () => {
  const { broker, controls, setBroken, holder } = withBreakableDoor();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await started).toEqual({ ok: true });

  setBroken(true);
  expect(await broker.dictate(asker, 'stop')).toEqual({ ok: false, error: 'flow-assist-menubar could not be reached — socket closed.' });

  // The holder never heard the stop, so the run stands: the healed door carries the
  // cancel that ends it.
  setBroken(false);
  expect(await broker.dictate(asker, 'cancel')).toEqual({ ok: true });
  expect(controls[1]!.ev).toMatchObject({ type: 'dictateControl', action: 'cancel' });
});

test('a throwing door turns the cancel\'s own answer into the readable refusal, run discarded', async () => {
  const { broker, controls, setBroken, holder } = withBreakableDoor();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await started).toEqual({ ok: true });

  setBroken(true);
  expect(await broker.dictate(asker, 'cancel')).toEqual({ ok: false, error: 'flow-assist-menubar could not be reached — socket closed.' });

  // The run went with the discard either way: the healed door carries a fresh start.
  setBroken(false);
  const next = broker.dictate(asker, 'start');
  expect(controls).toHaveLength(2);
  expect(broker.result(holder, { request: controls[1]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await next).toEqual({ ok: true });
});

test('a throwing door under release lets no escape out, ends the run, and drops the pending stop', async () => {
  const { broker, controls, setBroken, holder } = withBreakableDoor();
  const asker = fakePeer();

  const started = broker.dictate(asker, 'start');
  expect(broker.result(holder, { request: controls[0]!.ev.request, kind: 'accepted' })).toBe(true);
  const stopped = broker.dictate(asker, 'stop');

  setBroken(true);
  expect(() => broker.release(asker)).not.toThrow();
  expect(await stopped).toEqual({ ok: false, error: 'dictation cancelled — the client that asked left.' });

  // The run went with the asker whatever the door did: the healed door carries a
  // fresh start. (The landed pushes are start, stop, and the fresh start — the
  // release's cancel push is the one that never made it out.)
  setBroken(false);
  const next = broker.dictate(asker, 'start');
  expect(controls).toHaveLength(3);
  expect(broker.result(holder, { request: controls[2]!.ev.request, kind: 'accepted' })).toBe(true);
  expect(await next).toEqual({ ok: true });
});
