// The daemon's dictate broker: the machine behind the wire's dictation verbs. One
// dictation-capable peer holds the seat (declare, at hello); every other peer asks —
// start, stop, cancel — and each ask becomes a request id the holder hears as a
// `dictateControl` push and answers with a `dictateResult` report matched back by id.
// While the run lives, the holder's `partial` reports fan out to the one peer the run
// belongs to. Pure module: peers enter as `DictatePeer`, the pushes leave through
// `deps.control`/`deps.partial` (redaction is the caller's door), and every wait is
// bounded — silence past the bound is not a verdict, only a refusal naming the holder.
import type { DictateControlEvent, DictatePartialEvent } from '@flow-assist/wire';

// How long a waiting ask gives the holder. Generous for the final leg — the streaming
// pass has already done most of the work — and the same bound covers a start awaiting
// its `accepted`.
export const DICTATE_FINAL_MS = 60_000;

export interface DictatePeer {
  send(line: string): void;
}

export type DictateAnswer =
  | { ok: true; preparing?: true }
  | { ok: true; text: string; capped?: boolean }
  | { ok: false; error: string };

export interface DictateBrokerDeps {
  // Targeted push to ONE peer, redaction applied by the caller (the daemon's door).
  control: (peer: DictatePeer, ev: DictateControlEvent) => void;
  // Fan-out to the asking peer.
  partial: (peer: DictatePeer, ev: DictatePartialEvent) => void;
  // Test clock seam, reserved: the waits themselves run on setTimeout.
  now?: () => number;
  // A test's shorter bound, or the production one.
  waitMs?: number;
}

export interface DictateBroker {
  // The hello mark: the first connected declarer holds the seat, later ones are idle.
  declare(peer: DictatePeer): 'held' | 'taken';
  // The connection left: the holder's leaving ends the recording for everyone and
  // frees the seat; an asker's leaving cancels its run upstream and drops its waits.
  release(peer: DictatePeer): void;
  // The asker's verb. start and stop wait for the holder's report or the bound; cancel
  // answers at once — the engine reports no `cancelled` kind, so nothing to wait for.
  dictate(peer: DictatePeer, action: 'start' | 'stop' | 'cancel', language?: string): Promise<DictateAnswer>;
  // The holder's report. True when it settled or fed the request it names; false when
  // it belongs to no live request — a late answer, a stray, or a wordless transcript.
  result(peer: DictatePeer, body: {
    request: string;
    kind: 'accepted' | 'partial' | 'final' | 'preparing' | 'error';
    text?: string;
    capped?: boolean;
    error?: string;
  }): boolean;
}

// One open ask. The request id the holder echoes back is the map's key, and the first
// answer for an id wins.
interface Waiting {
  peer: DictatePeer;
  action: 'start' | 'stop';
  resolve: (answer: DictateAnswer) => void;
  timer: ReturnType<typeof setTimeout>;
}

// The machine's one recording, from the moment a start is pushed (a second start is
// refused while a run exists, waiting or live) to the moment it ends — a final, an
// error on its owner's report, a cancel, or a leaving peer.
interface Run {
  request: string;
  owner: DictatePeer;
}

const NO_HOLDER = 'flow-assist-menubar is not connected — dictation runs on the menu bar app.';
const ALREADY_RECORDING = 'already recording — started by flow-assist-menubar.';
const HOLDER_LEFT = 'flow-assist-menubar left — the recording ended.';
const NO_ANSWER = 'flow-assist-menubar did not answer in time.';
const CANCELLED = 'dictation cancelled.';
const ASKER_LEFT = 'dictation cancelled — the client that asked left.';
const NOTHING_RECORDING = 'nothing is recording.';
// The stop from a peer that started no run: it learns only that it has none of its own —
// never that another client's recording is live, nor who owns it.
const NO_RUN_OF_YOURS = 'no dictation run of yours is active.';
const WORDLESS_ERROR = 'the dictation engine reported an error.';

export function createDictateBroker(deps: DictateBrokerDeps): DictateBroker {
  const waits = new Map<string, Waiting>();
  let holder: DictatePeer | null = null;
  let run: Run | null = null;
  // The transcript a run ended by the engine's own final leaves behind — the 2-minute
  // cap's auto-stop, which answers no stop anyone asked. Kept on the run's take-back,
  // it is paid to the run OWNER's next stop, once: `dictate` settles it with the
  // transcript though no run is live. The owner's cancel discards it (the person said
  // cancel — the text never landed), a fresh run leaves it behind, and a leaving peer
  // drops it — a payout settles for its owner alone, and the seat's new holder never
  // saw the run.
  let payout: { owner: DictatePeer; answer: DictateAnswer } | null = null;
  let seq = 0;
  const bound = deps.waitMs ?? DICTATE_FINAL_MS;

  // First answer wins: the timer goes with the wait, and a second report for the same
  // request finds nothing to settle.
  const settle = (request: string, answer: DictateAnswer): boolean => {
    const waiting = waits.get(request);
    if (!waiting) return false;
    clearTimeout(waiting.timer);
    waits.delete(request);
    waiting.resolve(answer);
    return true;
  };

  const wait = (peer: DictatePeer, action: 'start' | 'stop'): { request: string; promise: Promise<DictateAnswer> } => {
    const request = `dictate-${++seq}`;
    const promise = new Promise<DictateAnswer>((resolve) => {
      const timer = setTimeout(() => {
        waits.delete(request);
        // A start that never got its answer takes the run with it, so the machine does
        // not refuse every later start for a recording nobody confirmed. A stop that
        // timed out leaves the run standing: the holder may still be recording, and a
        // later cancel is what tells it so.
        if (action === 'start' && run && run.request === request) run = null;
        resolve({ ok: false, error: NO_ANSWER });
      }, bound);
      (timer as unknown as { unref?(): void }).unref?.();
      waits.set(request, { peer, action, resolve, timer });
    });
    return { request, promise };
  };

  const dropWaitsOf = (peer: DictatePeer, answer: DictateAnswer) => {
    for (const [request, waiting] of waits) {
      if (waiting.peer !== peer) continue;
      clearTimeout(waiting.timer);
      waits.delete(request);
      waiting.resolve(answer);
    }
  };

  // A final without `capped` leaves the key out of the answer rather than carrying an
  // undefined one.
  const finalAnswer = (text: string, capped?: boolean): DictateAnswer =>
    capped === undefined ? { ok: true, text } : { ok: true, text, capped };

  // The words for a push the daemon's door refused to carry, in the screen-broker's
  // manner: the reason is the throw's own.
  const notReached = (e: unknown) => `flow-assist-menubar could not be reached — ${e instanceof Error ? e.message : String(e)}.`;

  return {
    declare: (peer) => {
      if (holder === null || peer === holder) {
        holder = peer;
        return 'held';
      }
      return 'taken';
    },

    release: (peer) => {
      if (peer === holder) {
        // The seat's holder is gone: the recording ended for everyone, every pending
        // ask fails in the machine's own words, and the seat is free to take again.
        for (const [, waiting] of waits) {
          clearTimeout(waiting.timer);
          waiting.resolve({ ok: false, error: HOLDER_LEFT });
        }
        waits.clear();
        run = null;
        holder = null;
        // The kept transcript went with the seat's old holder: the new holder never
        // saw the run, so the owner's stop reads the plain refusal after a swap.
        payout = null;
        return;
      }
      // An asking peer left: its own asks are dropped (their caller would be talking
      // to a dead socket), and its run is cancelled upstream so the mic is not left
      // hot with nobody owning it.
      dropWaitsOf(peer, { ok: false, error: ASKER_LEFT });
      // A kept transcript whose owner left can never be paid — the peer is gone — and
      // goes with the asks.
      if (payout && payout.owner === peer) payout = null;
      const h = holder;
      if (run && run.owner === peer && h) {
        const request = run.request;
        // The run ends with its owner whatever the push does; nothing waits under
        // this push, so a broken door strands nothing.
        run = null;
        try {
          deps.control(h, { type: 'dictateControl', request, action: 'cancel' });
        } catch { /* the holder could not be told — the run is over regardless */ }
      }
    },

    dictate: (peer, action, language) => {
      if (action === 'start') {
        const h = holder;
        if (!h) return Promise.resolve({ ok: false, error: NO_HOLDER });
        if (run) return Promise.resolve({ ok: false, error: ALREADY_RECORDING });
        const { request, promise } = wait(peer, 'start');
        run = { request, owner: peer };
        // The language rides the control event only when the daemon holds one; the key
        // is left out whole, never present-and-undefined.
        try {
          deps.control(h, language === undefined
            ? { type: 'dictateControl', request, action: 'start' }
            : { type: 'dictateControl', request, action: 'start', language });
        } catch (e) {
          // A broken door unwinds the ask it was about to serve — the wait, the run,
          // and the caller's promise, which reads a refusal instead of hanging.
          const answer: DictateAnswer = { ok: false, error: notReached(e) };
          const stranded = waits.get(request);
          if (stranded) {
            clearTimeout(stranded.timer);
            waits.delete(request);
            stranded.resolve(answer);
          }
          run = null;
          return promise;
        }
        // A fresh run leaves the last engine-ended run's kept transcript behind: the
        // machine holds one loose end at most.
        payout = null;
        return promise;
      }
      if (action === 'stop') {
        const h = holder;
        if (!h) return Promise.resolve({ ok: false, error: NO_HOLDER });
        if (!run) {
          // The engine ended this peer's run on its own — the cap's auto-stop — and
          // its transcript waits here: the payout settles once, though no run is live.
          if (payout && payout.owner === peer) {
            const answer = payout.answer;
            payout = null;
            return Promise.resolve(answer);
          }
          // A bystander's stop never settles a payout that is not theirs, and reads
          // the same words a stranger's stop reads while a run is live.
          if (payout) return Promise.resolve({ ok: false, error: NO_RUN_OF_YOURS });
          return Promise.resolve({ ok: false, error: NOTHING_RECORDING });
        }
        // The recording belongs to the client that started it until it stops or
        // cancels: a stranger's stop ends nothing and learns only that it has none of
        // its own — the machine names no run, no owner, no recording.
        if (run.owner !== peer) return Promise.resolve({ ok: false, error: NO_RUN_OF_YOURS });
        const { request, promise } = wait(peer, 'stop');
        try {
          deps.control(h, { type: 'dictateControl', request, action: 'stop' });
        } catch (e) {
          // A broken door unwinds the wait and answers the caller; the run stays —
          // the holder never heard the stop, so it may still be recording.
          const answer: DictateAnswer = { ok: false, error: notReached(e) };
          const stranded = waits.get(request);
          if (stranded) {
            clearTimeout(stranded.timer);
            waits.delete(request);
            stranded.resolve(answer);
          }
          return promise;
        }
        return promise;
      }
      // cancel: the asker's own discard. Its pending asks settle at once (nothing
      // succeeded), the holder is told to drop the run, and the answer is immediate.
      dropWaitsOf(peer, { ok: false, error: CANCELLED });
      // The payout owner's cancel discards it: the person said cancel, and the kept
      // transcript was never theirs to keep.
      if (payout && payout.owner === peer) payout = null;
      const h = holder;
      if (run && run.owner === peer && h) {
        const request = run.request;
        run = null;
        try {
          deps.control(h, { type: 'dictateControl', request, action: 'cancel' });
          return Promise.resolve({ ok: true });
        } catch (e) {
          // The run is discarded on this side either way; the caller still reads why
          // the holder may not have heard it.
          return Promise.resolve({ ok: false, error: notReached(e) });
        }
      }
      return Promise.resolve({ ok: true });
    },

    result: (peer, body) => {
      // Reports speak for the peer that holds the seat; anyone else's are noise.
      if (peer !== holder) return false;
      if (body.kind === 'partial') {
        // A wordless transcript is refused — the wire schema's own check, repeated
        // here because the rendered artifact cannot carry it.
        if (body.text === undefined) return false;
        // The transcript so far is a push, not an answer: it fans to the run's owner
        // and settles nothing. Once the run is over — after the final, a cancel, or a
        // leaving peer — a late partial is dropped whole.
        if (!run || run.request !== body.request) return false;
        deps.partial(run.owner, { type: 'dictatePartial', request: body.request, text: body.text });
        return true;
      }
      if (body.kind === 'accepted') {
        return settle(body.request, { ok: true });
      }
      if (body.kind === 'preparing') {
        // The model bundle is downloading and nothing was recorded: the start the
        // report answers is settled with the preparing shape, and the run — created
        // when the ask went out — is taken back, so the seat stays free and the
        // person's next start reaches the holder with a fresh request id. A
        // preparing with no waiting start, or one answering a stop, is a stray.
        const waiting = waits.get(body.request);
        if (!waiting || waiting.action !== 'start') return false;
        settle(body.request, { ok: true, preparing: true });
        if (run && run.request === body.request) run = null;
        return true;
      }
      if (body.kind === 'error') {
        const waiting = waits.get(body.request);
        if (!waiting) return false;
        settle(body.request, { ok: false, error: body.error ?? WORDLESS_ERROR });
        // The owner's own ask failed: the run is over, and a later start is not
        // refused for it. An error on a bystander's stop leaves the owner's recording
        // standing.
        if (run && run.owner === waiting.peer) run = null;
        return true;
      }
      // final: settles the waiting stop — by the request id it names, or, when the
      // holder reports against the run's own id (an engine's auto-stop answers no
      // stop), by the run's pending stop.
      if (body.text === undefined) return false;
      let done = false;
      const waiting = waits.get(body.request);
      if (waiting && waiting.action === 'stop') {
        done = settle(body.request, finalAnswer(body.text, body.capped));
      }
      // With no stop to settle — the engine auto-stopped and echoed the run's own id —
      // the report still belongs to the live run it names: it is consumed (`true`), and
      // the run still ends, so a later start is not refused for a recording that is
      // over. The transcript is the person's speech either way: when nobody's stop
      // waited for it, it is KEPT as the run owner's payout, and their next stop
      // settles it instead of reading a bare "nothing is recording".
      let kept = false;
      if (!done && run && run.request === body.request) {
        for (const [request, pending] of waits) {
          if (pending.action !== 'stop') continue;
          // The run's final settles its OWNER's stop alone; a stranger's pending stop,
          // if one somehow stands, is not settled by someone else's recording — it
          // takes its own bound.
          if (pending.peer !== run.owner) continue;
          clearTimeout(pending.timer);
          waits.delete(request);
          pending.resolve(finalAnswer(body.text, body.capped));
          done = true;
          break;
        }
        // Nobody's stop waited: the transcript rides on the run's take-back.
        if (!done) {
          payout = { owner: run.owner, answer: finalAnswer(body.text, body.capped) };
          kept = true;
        }
      }
      // The transcript is the end of the recording, whoever asked for the stop.
      if (done || kept) run = null;
      return done || kept;
    },
  };
}
