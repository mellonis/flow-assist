// The clock and the timers the plugin's waits go through — injected, so a test runs a
// retry schedule or a task poll without waiting it. `realTimers` unrefs its timers so
// they never hold the program open.
export type Timers = {
  now: () => number;
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
};
export const realTimers: Timers = {
  now: () => Date.now(),
  set: (fn, ms) => {
    const t = setTimeout(fn, ms);
    (t as { unref?: () => void }).unref?.();
    return t;
  },
  clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};
