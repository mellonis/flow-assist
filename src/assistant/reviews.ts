// A final answer's shape, a review report's verdict, and the newest verdict a session
// keeps. A turn that says the task is done has nothing behind it unless the session holds
// a review, and a reviewer's report names its verdict on its LAST non-empty line. Both
// reads are of that one line: a completion word earlier in the answer decides nothing, and
// prose after a verdict stores nothing.
//
// The parsers read strings and the caller decides what an absence means. The record is
// read here, never written: the session (./sessions.ts) owns its shape and its load;
// `latestVerdict` only names the entry that stands.
export type ReviewVerdictKind = 'approve' | 'needs-fixes';

// `text` is '' for an approval; a needs-fixes verdict carries the findings tail as the
// reviewer wrote it.
export type ReviewVerdict = { kind: ReviewVerdictKind; text: string };

// A verdict as the session record keeps it: the verdict itself, the label of the child
// whose report carried it, and the ISO instant it was delivered.
export type RecordedVerdict = ReviewVerdict & { from: string; at: string };

// The only position a claim or a verdict is read from.
function lastLine(text: string): string {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = (lines[i] ?? '').trim();
    if (line) return line;
  }
  return '';
}

// The subjects that make a completion word a claim about the WHOLE task. Behind any
// other subject ("the build", "the tests") the word is a remark about one artifact, and
// the task itself is still owed.
const TASK_SUBJECT = String.raw`(?:the task|this task|the job|the work|it|everything|all|we|i|this)`;
const COMPLETION = String.raw`(?:done|ready|fixed|complete|completed)`;

// A bare completion word — "Done." — or a task-level subject and one. Each must be the
// whole line: a finish followed by a caveat ("Done, but the doc remains") is not a
// claim, and the matrix is the law rather than a wide net.
const BARE_CLAIM = new RegExp(`^${COMPLETION}[.!?]*$`, 'i');
const SUBJECT_CLAIM = new RegExp(
  `^${TASK_SUBJECT}\\b(?:\\s+(?:is|are|was|were|am|'s|’s))?\\s+${COMPLETION}[.!?]*$`,
  'i',
);

// Does this answer declare the task as a whole done? Read from the last non-empty line
// only: an answer that says "Done." and then names what remains is not a claim.
export function claimShaped(answer: string): boolean {
  const line = lastLine(answer);
  return line !== '' && (BARE_CLAIM.test(line) || SUBJECT_CLAIM.test(line));
}

// The exact prefix a verdict line wears. Only the line's end is a verdict position — a
// report the reviewer kept writing after its verdict holds no verdict at all.
const VERDICT_PREFIX = 'Verdict: ';

// The verdict a report ends on, or null when its last non-empty line names none.
// The prefix is read exactly — case-sensitive — unlike `claimShaped`'s pattern: a
// reviewer writes `Verdict:`, and a prose `verdict:` is not the record's.
export function verdictOf(report: string): ReviewVerdict | null {
  const line = lastLine(report);
  if (!line.startsWith(VERDICT_PREFIX)) return null;
  const rest = line.slice(VERDICT_PREFIX.length).trim();
  if (rest === 'approve') return { kind: 'approve', text: '' };
  const findings = /^needs fixes(?::\s*(.*))?$/.exec(rest);
  if (findings) return { kind: 'needs-fixes', text: (findings[1] ?? '').trim() };
  return null;
}

// The newest verdict in a session's record, or null when it holds none. A claim stands on
// the last report delivered, so an earlier verdict is history, not the seat it names.
export function latestVerdict(s: { verdicts?: RecordedVerdict[] }): { kind: ReviewVerdictKind; text: string; from: string } | null {
  const last = s.verdicts?.at(-1);
  return last ? { kind: last.kind, text: last.text, from: last.from } : null;
}

// The one line a fixed answer gains: which verdict it stands on, and whose. `from` names
// the seat the verdict came from, so a reader can follow the claim to its report.
export function nameVerdict(v: ReviewVerdict, from: string): string {
  const label = v.kind === 'approve' ? 'approve' : v.text ? `needs fixes: ${v.text}` : 'needs fixes';
  return `Stands on the ${from}'s verdict: ${label} — ${from}`;
}
