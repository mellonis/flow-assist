// The coalescers the chat holds a fast stream to. What is pinned here is the reason they
// exist: work that arrives faster than a terminal can use it costs ONE run per window, not
// one per arrival — and nothing that arrived is lost. The scheduler is injected, so the
// tests say when a window ends instead of waiting for a real clock.
import { expect, test } from 'bun:test';
import { batcher, LIVE_REDRAW_MS } from '../coalesce.ts';

// A clock the test moves: `fire()` runs what the window asked for.
const clock = () => {
  const calls: Array<() => void> = [];
  return {
    schedule: (fn: () => void) => { calls.push(fn); return 0 as unknown as ReturnType<typeof setTimeout>; },
    pending: () => calls.length,
    fire: () => { const all = calls.splice(0); for (const fn of all) fn(); },
  };
};

test('a burst of arrivals is one run, and the run reads what accumulated', () => {
  const t = clock();
  let runs = 0;
  let seen = 0;
  let arrived = 0;
  const b = batcher(20, () => { runs++; seen = arrived; }, t.schedule);
  for (let i = 0; i < 50; i++) { arrived++; b.arm(); }
  expect(runs).toBe(0);           // nothing is drawn before the window ends
  expect(t.pending()).toBe(1);    // one window, not fifty
  t.fire();
  expect(runs).toBe(1);
  expect(seen).toBe(50);          // everything that arrived, not only the first
});

test('a second window opens after the first one ran', () => {
  const t = clock();
  let runs = 0;
  const b = batcher(10, () => { runs++; }, t.schedule);
  b.arm();
  t.fire();
  b.arm();
  expect(t.pending()).toBe(1);
  t.fire();
  expect(runs).toBe(2);
});

test('flush runs a pending window now, and only a pending one', () => {
  const t = clock();
  let runs = 0;
  const b = batcher(LIVE_REDRAW_MS, () => { runs++; }, t.schedule);
  b.flush();
  expect(runs).toBe(0);           // nobody asked for a run: nothing is drawn
  b.arm();
  b.flush();
  expect(runs).toBe(1);
  t.fire();                       // the timer the window had is spent, not doubled
  expect(runs).toBe(1);
  b.flush();
  expect(runs).toBe(1);
});

test('cancel drops the pending run — a finished state is never drawn over', () => {
  const t = clock();
  let runs = 0;
  const b = batcher(10, () => { runs++; }, t.schedule);
  b.arm();
  b.cancel();
  expect(t.pending()).toBe(1);    // the timer object stays with the scheduler…
  t.fire();
  expect(runs).toBe(0);           // …and the run it would have made is gone
  b.arm();
  t.fire();
  expect(runs).toBe(1);           // a later arrival still gets its run
});
