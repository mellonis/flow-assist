// The hint's registry-wide background count: what the conversations the chat left still
// hold (`src/runtime/background-work.ts`, `backgroundInFlight`).
import { expect, test } from 'bun:test';
import { backgroundInFlight, type BackgroundWorkRow } from '../background-work';

const row = (id: string, busy: string | null, tree: { kind: string; status: string }[] = []): BackgroundWorkRow =>
  ({ id, tree, snap: { busy } });

test('a shell that still runs, a child arming, queued or running, and the session\'s own turn each count', () => {
  const conversations: BackgroundWorkRow[] = [
    row('on-screen', 'turn', [{ kind: 'task', status: 'working' }]),
    row('left', 'turn', [
      { kind: 'shell', status: 'working' },
      { kind: 'task', status: 'working' },
      { kind: 'task', status: 'queued' },
      { kind: 'task', status: 'delayed' },
    ]),
    row('resting', null, [{ kind: 'task', status: 'idle' }, { kind: 'shell', status: 'done' }]),
  ];
  // The conversation on screen is the caller's own; the left one holds five items.
  expect(backgroundInFlight(conversations, 'on-screen')).toBe(5);
});

test('a left session with a shell and its own turn counts both; a resting one counts nothing', () => {
  expect(backgroundInFlight([row('left', 'turn', [{ kind: 'shell', status: 'working' }])], 'on-screen')).toBe(2);
  expect(backgroundInFlight([row('left', null, [{ kind: 'task', status: 'idle' }])], 'on-screen')).toBe(0);
});
