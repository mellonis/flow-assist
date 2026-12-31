// The daemon's snapshot fanout (`src/server/snapshot-push.ts`): the first movement writes
// a frame at once, the movements inside the window share one frame at its end, and the
// frame is built when it is written. A fake clock drives the window, so nothing waits.
import { expect, test } from 'bun:test';
import { createSnapshotPush } from '../snapshot-push.ts';

function rig(everyMs = 200) {
  let now = 0;
  let nextId = 1;
  let version = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const sent: string[] = [];
  const push = createSnapshotPush({
    build: () => `frame ${++version}@${now}`,
    send: (line) => sent.push(line),
    everyMs,
    now: () => now,
    schedule: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    cancel: (handle) => { timers.delete(handle as number); },
  });
  const advance = (ms: number): void => {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); }
  };
  return { push, sent, advance, timers };
}

test('the first movement writes its frame at once; movements inside the window share one frame at its end', () => {
  const r = rig();
  r.push.push();
  expect(r.sent).toEqual(['frame 1@0']);
  r.advance(50);
  r.push.push();
  r.push.push();
  // Still inside the window: nothing more went out.
  expect(r.sent).toHaveLength(1);
  expect(r.timers.size).toBe(1);
  r.advance(150);
  // One frame for the two movements, built at the window's end.
  expect(r.sent).toEqual(['frame 1@0', 'frame 2@200']);
  expect(r.timers.size).toBe(0);
});

test('a movement after the window has passed writes at once again', () => {
  const r = rig();
  r.push.push();
  r.advance(500);
  r.push.push();
  expect(r.sent).toEqual(['frame 1@0', 'frame 2@500']);
  expect(r.timers.size).toBe(0);
});

test('flush writes the waiting frame now, and nothing when none waits', () => {
  const r = rig();
  r.push.flush();
  expect(r.sent).toEqual([]);
  r.push.push();
  r.advance(50);
  r.push.push();
  r.push.flush();
  expect(r.sent).toEqual(['frame 1@0', 'frame 2@50']);
  expect(r.timers.size).toBe(0);
  // The window starts again from the frame just written.
  r.push.push();
  expect(r.sent).toHaveLength(2);
  expect(r.timers.size).toBe(1);
});

test('stop clears a waiting frame and nothing is written after it', () => {
  const r = rig();
  r.push.push();
  r.advance(50);
  r.push.push();
  expect(r.timers.size).toBe(1);
  r.push.stop();
  expect(r.timers.size).toBe(0);
  r.advance(1000);
  r.push.push();
  expect(r.sent).toEqual(['frame 1@0']);
});
