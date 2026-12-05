// The shape of a claim and the title a review verdict wears. A final answer that says
// the task is done has nothing behind it unless the session holds a review, and a
// reviewer's report names its verdict on its LAST non-empty line. Both reads are of that
// one line, so a completion word earlier in a turn decides nothing.
import { expect, test } from 'bun:test';
import { claimShaped, nameVerdict, verdictOf } from '../reviews.ts';

// The matrix: the whole-task claims the session must not take for a review.
const claims = [
  'Done.',
  'The task is done.',
  'All done.',
  'This is ready.',
  'Fixed.',
  'We are complete.',
];

// A completion word about one artifact is a remark about the work, not the task.
const remarks = ['The build is done.', 'The tests are green.', 'The migration is complete.'];

test('a last line that declares the task done is a claim', () => {
  for (const answer of claims) expect(claimShaped(answer)).toBe(true);
  // The last non-empty line, whatever trailing blank lines follow it.
  expect(claimShaped('The task is done.\n\n')).toBe(true);
});

test('a work remark about one artifact is not a completion claim', () => {
  for (const answer of remarks) expect(claimShaped(answer)).toBe(false);
});

test('a completion word before the last line claims nothing', () => {
  // The LAST line is the claim position.
  expect(claimShaped('Done.\nOne thing remains: the doc.')).toBe(false);
});

test('an approve tail parses', () => {
  expect(verdictOf('The seal is checked.\nVerdict: approve')).toEqual({ kind: 'approve', text: '' });
  // Trailing blank lines after the verdict change nothing.
  expect(verdictOf('The seal is checked.\nVerdict: approve\n')).toEqual({ kind: 'approve', text: '' });
});

test('a needs-fixes tail parses with its findings', () => {
  expect(verdictOf('The seal is loose.\nVerdict: needs fixes: the seal is unchecked')).toEqual({
    kind: 'needs-fixes',
    text: 'the seal is unchecked',
  });
});

test('a report whose last line is no verdict stores nothing', () => {
  expect(verdictOf('Looks done.\nVerdict: approve\nlate prose')).toBeNull();
  expect(verdictOf('no verdict here')).toBeNull();
});

test('the naming line names kind, text and source', () => {
  expect(nameVerdict({ kind: 'approve', text: '' }, 'reviewer')).toBe(
    "Stands on the reviewer's verdict: approve — reviewer",
  );
  expect(nameVerdict({ kind: 'needs-fixes', text: 'the seal is unchecked' }, 'reviewer')).toBe(
    "Stands on the reviewer's verdict: needs fixes: the seal is unchecked — reviewer",
  );
});

test('a needs-fixes verdict without findings names the kind alone', () => {
  expect(nameVerdict({ kind: 'needs-fixes', text: '' }, 'reviewer')).toBe(
    "Stands on the reviewer's verdict: needs fixes — reviewer",
  );
});
