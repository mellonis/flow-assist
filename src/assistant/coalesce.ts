// Work that arrives faster than a terminal can use it. A command printing thousands of
// lines a second, or a model streaming tens of deltas a second, would have the chat lay
// out its growing rows on every chunk — and the screen, the keys and the timers wait on
// that work. A `Batcher` holds the redraw to one run per window: the run reads whatever
// accumulated since the last one, so nothing is lost, only drawn fewer times.
//
// `flush` is for the moments a person must see at once (a block's first and its last
// state); `cancel` drops a pending run whose result would be stale or already given — and
// a run that was cancelled never happens, even when its timer has already fired.
export const LIVE_REDRAW_MS = 200;

export interface Batcher {
  // Ask for a run in `ms` unless one is already asked for.
  arm(): void;
  // Run now if a run was pending — never a run nobody asked for.
  flush(): void;
  // Drop a pending run without running it.
  cancel(): void;
}

export function batcher(
  ms: number,
  run: () => void,
  schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = setTimeout,
): Batcher {
  let armed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // What tells a fired timer from the window it belonged to: `cancel` and `flush` spend
  // the window, so a run already queued cannot land on a state that moved past it.
  let window = 0;
  const drop = (): void => {
    if (!armed) return;
    if (timer !== null) clearTimeout(timer);
    armed = false;
    timer = null;
    window++;
  };
  return {
    arm(): void {
      if (armed) return;
      armed = true;
      const mine = ++window;
      timer = schedule(() => {
        if (!armed || mine !== window) return;
        armed = false;
        timer = null;
        run();
      }, ms);
    },
    flush(): void {
      if (!armed) return;
      drop();
      run();
    },
    cancel(): void {
      drop();
    },
  };
}
