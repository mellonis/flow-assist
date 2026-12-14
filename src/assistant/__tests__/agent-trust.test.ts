// The trust seam's own words: the agent kind's twin of the skill family's moved-content
// note, and the record-refusal sentence both kinds speak. One home each
// (`src/assistant/agent-trust.ts`), each cited against the twin it follows.
import { expect, test } from 'bun:test';
import { agentMovedNote, recordRefusedNote } from '../agent-trust.ts';

test('the agent kind\'s moved-content refusal is the skill twin\'s own sentence in the agent\'s voice', () => {
  // The twin of `skillMovedNote` (src/assistant/skill-command.ts:51): the bytes the record
  // would cover moved away from the ones the person was asked about (or the start ran) —
  // nothing was recorded and nothing started, and running the command again is the way
  // back. The file is named the agent kind's way (`@<id>`), the sentence is the twin's.
  expect(agentMovedNote('nightly')).toBe('@nightly changed while you were asked — nothing was recorded and nothing started; run /subagent @nightly again.');
  expect(agentMovedNote('tk/ticket')).toBe('@tk/ticket changed while you were asked — nothing was recorded and nothing started; run /subagent @tk/ticket again.');
});

test('the record refusal names the file in its own kind\'s spelling', () => {
  // One sentence (`recordRefusedNote`), the subject naming the kind: `skill «deploy»`,
  // `@nightly`.
  expect(recordRefusedNote('@nightly')).toBe('@nightly was not recorded: the trust record cannot be written here.');
  expect(recordRefusedNote('skill «deploy»')).toBe('skill «deploy» was not recorded: the trust record cannot be written here.');
});
