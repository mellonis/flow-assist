// The daemon's snapshot fanout, coalesced. A snapshot push is the whole read side — every
// conversation's drawn state — and every movement of any conversation asks for one. A
// streaming turn moves many times a second (the activity verb, the tool count, the token
// count, a child's row), so the fanout writes one frame per `everyMs`, built when it is
// written and carrying the state as it stands then. The first movement after a quiet spell
// goes out at once — a screen reacts at once — and the movements landing inside the window
// share the one frame at its end; nothing is lost, only the frames in between.
//
// The push is the daemon's own, not a conversation's: `LocalBrainClient` already coalesces
// the child stream to one push per event-loop turn, and this window is what keeps a busy
// turn from writing a megabyte frame several times a second (src/server/daemon.ts).

// The least time between two snapshot frames. A window long enough that a streaming turn
// (many movements a second) sends a few frames a second instead of one per movement, and
// short enough that what the frames carry reads as live.
export const SNAPSHOT_PUSH_EVERY_MS = 200;

export interface SnapshotPushOptions {
  // The one line of the frame, as the wire writes it (`{ push: 'snapshot', snapshot }`).
  build: () => string;
  // Where the line goes — every peer that asked for the read side.
  send: (line: string) => void;
  everyMs?: number;
  // The clock and the timer seams: a test drives the window without waiting on it.
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

export interface SnapshotPush {
  // Something moved: write the frame now, or fold this into the one waiting at the end
  // of the window.
  push(): void;
  // Write the frame waiting at the end of the window now; none waits, nothing is written.
  flush(): void;
  // End the push: a timer still waiting is cleared and writes nothing.
  stop(): void;
}

export function createSnapshotPush(opts: SnapshotPushOptions): SnapshotPush {
  const everyMs = opts.everyMs ?? SNAPSHOT_PUSH_EVERY_MS;
  const now = opts.now ?? (() => Date.now());
  const schedule = opts.schedule ?? ((fn: () => void, ms: number) => {
    const timer = setTimeout(fn, ms);
    (timer as unknown as { unref?: () => void }).unref?.();
    return timer;
  });
  const cancel = opts.cancel ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let lastAt = Number.NEGATIVE_INFINITY;
  let timer: unknown = null;
  let stopped = false;
  const write = (): void => { lastAt = now(); opts.send(opts.build()); };
  return {
    push() {
      if (stopped || timer !== null) return;
      const wait = everyMs - (now() - lastAt);
      if (wait <= 0) { write(); return; }
      timer = schedule(() => { timer = null; if (!stopped) write(); }, wait);
    },
    flush() {
      if (timer === null) return;
      cancel(timer);
      timer = null;
      if (!stopped) write();
    },
    stop() {
      stopped = true;
      if (timer !== null) { cancel(timer); timer = null; }
    },
  };
}
