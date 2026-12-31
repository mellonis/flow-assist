// A clock that moves only when told, for the plugin's tests: the timer callbacks run on
// `advance`, and nothing waits on real time to take them.
import type { Timers } from '../../timers.ts';

export function fakeTimers() {
  let now = 1_000_000;
  let seq = 0;
  const pending = new Map<number, { at: number; fn: () => void; ms: number }>();
  const timers: Timers = {
    now: () => now,
    set: (fn, ms) => { const id = ++seq; pending.set(id, { at: now + ms, fn, ms }); return id; },
    clear: (id) => { pending.delete(id as number); },
  };
  return {
    timers,
    delays: () => [...pending.values()].map((p) => p.ms),
    count: () => pending.size,
    // Moves the clock by `ms`, runs every timer whose time has come, and lets the
    // promises those callbacks started settle.
    async advance(ms: number) {
      now += ms;
      for (const [id, p] of [...pending]) if (p.at <= now) { pending.delete(id); p.fn(); }
      for (let i = 0; i < 20; i++) await Promise.resolve();
      await Bun.sleep(5);
    },
  };
}
