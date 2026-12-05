// A dead terminal ends its presence: the daemon clears a conversation's claim on its end
// only when no other peer still draws the same conversation. Two clients on one
// conversation are one presence, and one client leaving another's screen changes nothing.
import { expect, test } from 'bun:test';
import { shownElsewhere } from '../daemon.ts';

test('a dead screen clears only what no other peer draws', () => {
  const first = { shown: 'session-1' };
  const other = { shown: 'session-2' };
  // The screen that drew it is still connected: its own presence stands.
  expect(shownElsewhere([first, other], 'session-1')).toBe(true);
  // A second screen draws the same conversation: the first leaving does not end presence.
  expect(shownElsewhere([other, { shown: 'session-1' }], 'session-1')).toBe(true);
  // The last screen that drew it has left: nothing shows the conversation now.
  expect(shownElsewhere([other], 'session-1')).toBe(false);
  expect(shownElsewhere([], 'session-1')).toBe(false);
});
