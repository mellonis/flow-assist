// Compaction, the pure parts: what the model is asked to write when the conversation
// is folded into a summary, what is accepted back, and when the chat compacts by itself.
// Tool-call markup is stripped from a summary by ./tool-markup.ts.
//
// The summary is a HANDOFF — written for the model that continues the work, never
// for the person: fixed sections, no question, no pleasantries. It REPLACES the
// previous one, which the model is shown and told to carry forward, so what rides in
// the system context stays one document rather than a pile of old replies.

import { estimateTokens } from './context-meter.js';

export const HANDOFF_SECTIONS = ['Goal', 'Done (verified)', 'Claims', 'In progress', 'Open decisions', 'Facts learned'] as const;

// How each heading is recognised: at the start of a line, after any `#`, `*`, `_`
// or list mark, in any case. "Done" answers for "Done (verified)" and "Open
// questions" counts for "Open decisions".
const HEADING: Record<(typeof HANDOFF_SECTIONS)[number], RegExp> = {
  'Goal': /^[\s#*_>-]*goals?\b/im,
  'Done (verified)': /^[\s#*_>-]*done\b/im,
  'Claims': /^[\s#*_>-]*claims?\b/im,
  'In progress': /^[\s#*_>-]*in progress\b/im,
  'Open decisions': /^[\s#*_>-]*open (?:decisions|questions)\b/im,
  'Facts learned': /^[\s#*_>-]*facts\b/im,
};

// A summary under BOTH of these is too short for what it replaces: under 1% of the
// compacted tokens, and under this many characters. A small conversation may well
// fold into a few lines; a long session may not.
export const SHORT_SHARE = 0.01;
export const SHORT_CHARS = 1500;

// How long a handoff is asked to be: about 2% of the compacted tokens, in words (a
// token is about three quarters of a word), between 150 and 3000.
export function handoffWords(compactedTokens: number): number {
  return Math.min(3000, Math.max(150, Math.round(compactedTokens * 0.02 * 0.75 / 10) * 10));
}

export function compactionInstruction(compactedTokens = 0): string {
  return [
    'You are writing a HANDOFF. The conversation below is being compacted: everything in it is replaced by what you write, and a model that has not seen it continues the work from your text alone. Write for that model, not for the person — no question to the person, no greeting, no offer, no closing line.',
    '',
    'Use exactly these sections, each under its own heading, in this order:',
    '## Goal — what the person wants overall, in their terms.',
    '## Done (verified) — what is finished and was seen to be so. Every line names the result behind it: the commit (hash and subject) and the file path, the command and what it answered ("bun test — 137 pass", "`pmt deploy` — Declined"), the write that returned success.',
    '## Claims — what is believed but not verified: capabilities, what "should work", promises not yet checked. This lane is legal and honorable, never a punishment — a task that produced nothing observable is closed here honestly. Write "none" when there is nothing in it.',
    '## In progress — what was being done when the conversation was cut, and the exact next step.',
    '## Open decisions — questions waiting for the person and choices not yet made; "none" when there are none.',
    '## Facts learned — pitfalls hit, conventions of this repository or project, commands and flags that work or fail, names and values that matter.',
    '',
    `When a previous handoff is given, yours REPLACES it: carry forward everything in it that still holds, and drop what was settled or went stale. Keep the specifics — names, paths, numbers, error texts — the next model cannot recover them. Plain text under the headings; never write a tool call. Scale the length to the work: a long session needs a long handoff — this one is about ${Math.round(compactedTokens / 100) / 10}k tokens, so write at least about ${handoffWords(compactedTokens).toLocaleString('en-US')} words.`,
  ].join('\n');
}

// The result behind a Done line: a number with a pass/fail word ("137 pass"), a tool
// or command named — a code span, an identifier, a work verb — with an outcome word
// ("`pmt deploy` — Declined"), or a commit named by its hash beside a commit or work
// word ("commit a1b2c3d … — src/engine.pm", "Shipped the parser fix in 4f2a9c1").
// "Ran the tests" and "Implemented the widget" carry none of it; a negative result is
// a result.
const RESULT_COUNT = /\b\d[\d,_]*(?:\.\d+)?[ \t]+(?:tests?|checks?|specs?|cases?)?[ \t]*(?:pass(?:ed)?|fail(?:ed|ures?)?)\b|\b(?:pass(?:ed)?|fail(?:ed|ures?)?)\s*[:=#]?\s*\d/i;
const OUTCOME_WORD = /\b(?:pass(?:ed)?|fail(?:ed|ures?)?|ok|succe(?:ss|eded)\w*|errors?|declin\w*|reject\w*|refus\w*|worked)\b/i;
const NAMED_WORK = /`[^`\n]+`|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\b(?:writ\w*|read\w*|run\w*|ran|test\w*|build\w*|check\w*|command\w*|call\w*|todo|tool\w*|deploy\w*|lint\w*|install\w*|commit\w*|fix\w*|shipp\w*|merg\w*|land\w*)\b/i;
// A commit named by its abbreviation: a word of hex, 7–40 characters, holding a digit
// and an a–f letter together. "4f2a9c1" names one; "decade", "123456" and "20261203"
// name nothing.
const HEX_WORD = /\b[0-9a-f]{7,40}\b/gi;
const hasCommitHash = (line: string) => {
  for (const m of line.matchAll(HEX_WORD)) if (/\d/.test(m[0]) && /[a-f]/i.test(m[0])) return true;
  return false;
};
const hasResult = (line: string) => RESULT_COUNT.test(line) || (NAMED_WORK.test(line) && (OUTCOME_WORD.test(line) || hasCommitHash(line)));

// A line's content after its marks: the leading `#`, `*`, `_`, `>`, dash and list marks
// go first, as they do for a claim.
const MARKS = /^[\s#*_>\u2013\u2014-]*(?:\d+[.)]\s*)?/;

// What each heading begins with — its whole spelling, longest first — matched at the
// start of a line's content. "Done" answers for "Done (verified)" and "Open questions"
// counts for "Open decisions", as HEADING reads them.
const SPELLING: Record<(typeof HANDOFF_SECTIONS)[number], RegExp> = {
  'Goal': /^goals?(?![a-z])/i,
  'Done (verified)': /^(?:done \(verified\)|done)(?![a-z])/i,
  'Claims': /^claims?(?![a-z])/i,
  'In progress': /^in progress(?![a-z])/i,
  'Open decisions': /^open (?:decisions|questions)(?![a-z])/i,
  'Facts learned': /^facts(?: learned)?(?![a-z])/i,
};

// A line written as a list item: a bullet or a numbered mark before its content.
const LIST_ITEM = /^[\s>#]*(?:[-+\u2013\u2014*]|\d+[.)])\s+/;

// The heading a line carries, when it starts with one: which section, and what the line
// says past the spelling. The tail is null only when the remainder after the spelling is
// nothing but the heading's own marks (space, `:`, `*`, `_`) — the heading on its own.
// Any less disciplined punctuation is sentence prose: "Claims." is a line of the lane it
// sits in, never the heading, and its tail is what the line says.
function headingShape(stripped: string): { section: (typeof HANDOFF_SECTIONS)[number]; tail: string | null } | null {
  for (const section of HANDOFF_SECTIONS) {
    const m = SPELLING[section].exec(stripped);
    if (!m) continue;
    const rest = stripped.slice(m[0].length);
    if (/^[\s:*_]*$/.test(rest)) return { section, tail: null };
    return { section, tail: rest.replace(/^[\s:,.\u2013\u2014*_]+/, '').trim() };
  }
  return null;
}

// The Done lane's claim lines: what sits under a Done heading until the next heading
// that is the heading itself, one line each, list marks aside — label-shaped prose
// ("Claims: …", "Claims.") with it, which names no lane and hides nothing — and the
// tail a Done-shaped heading carries, which is that lane's first claim. The lane may
// stand empty or say "none" — nothing was seen here — and say so honestly.
function doneClaims(text: string): string[] {
  const claims: string[] = [];
  const push = (claim: string) => { if (claim && !/^\(?none\)?[.!]?$/i.test(claim)) claims.push(claim); };
  let inDone = false;
  for (const raw of text.split('\n')) {
    const stripped = raw.replace(MARKS, '').trim();
    const shape = headingShape(stripped);
    // The heading on its own — the spelling's remainder is nothing but its own marks —
    // moves between lanes and carries no claim of its own, list mark or not. Everything
    // else is prose of the lane it sits in: every line of the Done lane but the heading
    // itself is a claim with a receipt behind it, a list item named like another section
    // included ("- Claims: fixed the gate", "- Claims."), alone or not — it opens no
    // lane and lets no later line out, and the retry's "move the line to `Claims`" is
    // exactly what it owes.
    if (shape && (shape.tail === null || !LIST_ITEM.test(raw))) {
      if (shape.tail === null) { inDone = shape.section === 'Done (verified)'; continue; }
      // A heading that says more than its spelling is no boundary either. Its tail
      // answers in the lane the heading names: a Done tail is checked like any Done line
      // and opens the Done lane where it lands; a tail naming another lane is a claim of
      // that lane — a Claims claim carries no receipt.
      if (shape.section === 'Done (verified)') {
        inDone = true;
        push(shape.tail);
      }
      continue;
    }
    if (!inDone) continue;
    push(shape?.tail || stripped);
  }
  return claims;
}

// Why a summary is not a usable handoff, or null when it is.
export function summaryProblem(summary: string, compactedTokens: number): string | null {
  const text = summary.trim();
  const missing = HANDOFF_SECTIONS.filter((s) => !HEADING[s].test(text));
  const problems: string[] = [];
  if (!text) problems.push('it is empty');
  else if (missing.length) problems.push(`it is missing the sections ${missing.join(', ')}`);
  if (text && text.length < SHORT_CHARS && estimateTokens(text) < SHORT_SHARE * compactedTokens) {
    problems.push(`it is too short — ${text.length} characters for ~${Math.round(compactedTokens / 1000)}k tokens compacted`);
  }
  for (const claim of doneClaims(text)) {
    if (!hasResult(claim)) problems.push(`its Done line "${claim}" carries no result behind it`);
  }
  return problems.length ? problems.join('; ') : null;
}

// What the second attempt is told about the first.
export function retryNote(problem: string): string {
  return `Your first answer was not a usable handoff: ${problem}. Write it again — all ${HANDOFF_SECTIONS.length} sections under their headings, with the specifics that let the work go on. A Done line carries the result behind it; one with no result is a claim — move the line to \`Claims\` rather than dressing it up.`;
}

// ── Automatic compaction (`ai.autoCompact`) ──
// Before a request that would pass `threshold` of the window in use, the conversation
// is compacted first. On unless `enabled` is false; the threshold is held to 0.5–0.95
// — lower compacts all the time, higher leaves no room for the answer.
export interface AutoCompact { enabled: boolean; threshold: number }
export const AUTO_COMPACT_DEFAULTS: AutoCompact = { enabled: true, threshold: 0.8 };

export function autoCompactLimits(ai: unknown): AutoCompact {
  const c = (ai as { autoCompact?: { enabled?: unknown; threshold?: unknown } } | undefined)?.autoCompact ?? {};
  const t = typeof c.threshold === 'number' && Number.isFinite(c.threshold) ? Math.min(0.95, Math.max(0.5, c.threshold)) : AUTO_COMPACT_DEFAULTS.threshold;
  return { enabled: c.enabled !== false, threshold: t };
}

// Would a request of `tokens` pass the threshold?
export function overThreshold(tokens: number, window: number, limits: AutoCompact): boolean {
  return limits.enabled && window > 0 && tokens > limits.threshold * window;
}

// What the person's message says to the model once the work on it so far was folded
// into the handoff mid-turn: the question alone would read as not yet begun.
export const RESUMED_NOTE = '[The work on this message so far was compacted into the handoff in the system context — continue from its next step; do not start over.]';

// The anchor note carried with every handoff presented to the model — in the summary
// block (./system-prompt.ts) and beside RESUMED_NOTE on a mid-turn fold. It says whose
// account the handoff is and how its two lanes are read.
export const HANDOFF_NOTE = '[The handoff is the previous model\'s own account of itself — verify its Done (verified) lines only as far as their receipts and the working tree confirm them, and treat its Claims lines as unchecked statements, not facts.]';
