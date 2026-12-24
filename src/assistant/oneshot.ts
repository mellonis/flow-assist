// The one-shot prompt's conversation (`flow-assist "<prompt>"`, AGENTS.md "CLI"): what it
// is handed, and what the end of its one turn means on the command line.
import { redactSecrets } from './secrets.js';
import { limitKeyName } from './rounds.js';
import type { TurnEnd } from './conversation-types.js';

// What the one-shot prints and how it exits, from how its turn ended — decided by the
// outcome, never by whether an answer has text (a failed turn can leave cut text in the
// list):
// - an answer: the answer on stdout, exit 0 — a turn that ended with reasoning and no
//   text prints an empty line;
// - a limit (`ai.maxRounds`, `ai.maxTurnTokens`): said on stderr, exit 2 — the rounds
//   carry the key that bounded them (a one-shot runs a session's own cap, `ai.maxRounds`);
// - a failure: the error on stderr, as the command line prints any error, exit 1;
// - nothing sent (`end` null: an empty prompt): said on stderr, exit 1.
// An answer the loop guard cut carries one stderr line beside all of these. The text
// before the cut is delivered as the answer (its own outcome, exit 0); a cut from the
// answer's first characters kept nothing and answers nothing — the limit's exit 2.
// A settings file changed on disk during the run (`settingsChanged`) adds one line after
// these and never changes the exit code: the change is not applied (src/config/load.ts,
// the guard). Every stderr line passes `redactSecrets`, as every line the chat shows
// does: a provider's error and a tool's arguments can carry a secret.
// Nothing in a one-shot stops its turn; a signal ends the process.
export const SETTINGS_CHANGED_LINE = 'settings file changed outside flow-assist — not applied';
export interface OneShotOutcome { out?: string; err?: string; code: 0 | 1 | 2 }
export function oneShotOutcome(end: TurnEnd | null, answer: string, settingsChanged = false): OneShotOutcome {
  const said = turnOutcome(end, answer);
  if (!settingsChanged) return said;
  return { ...said, err: `${said.err ?? ''}${redactSecrets(SETTINGS_CHANGED_LINE)}\n` };
}
function turnOutcome(end: TurnEnd | null, answer: string): OneShotOutcome {
  if (!end) return { err: 'flow-assist: the prompt is empty — flow-assist "your request"\n', code: 1 };
  const looped = Number(end.looped ?? 0) > 0 ? `${redactSecrets(loopLine(Number(end.looped), end.channel))}\n` : '';
  if (end.outcome === 'answer' || end.outcome === 'empty') {
    // A loop that kept the head delivers it, saying what was dropped; one that kept
    // nothing answers nothing at all.
    if (!looped) return { out: `${answer}\n`, code: 0 };
    return end.outcome === 'answer' ? { out: `${answer}\n`, err: looped, code: 0 } : { err: looped, code: 2 };
  }
  if (end.outcome === 'limit' && end.limit) return { err: `${redactSecrets(limitLine(end.limit))}\n${looped}`, code: 2 };
  return { err: `${redactSecrets(end.error ?? `the turn ended: ${end.outcome}`)}\n${looped}`, code: 1 };
}

// The limit a turn stopped at, as the journal's export says it.
export function limitLine(limit: NonNullable<TurnEnd['limit']>): string {
  const what = limit.by === 'tokens' ? `${limit.turnTokens ?? 0} tokens (ai.maxTurnTokens)` : `${limit.rounds} rounds (${limitKeyName(limit.key)})`;
  return `flow-assist: stopped after ${what} — no answer${limit.lastStep ? `; last step: ${limit.lastStep}` : ''}`;
}

// The loop a turn was cut at, as the chat's warn line says it (`loopTurn` closes the
// model's history beside it). A THINKING cut ran away rather than looped and leaves
// debris, not a loop — said in its own words; the answer's line is today's.
export function loopLine(dropped: number, channel?: 'answer' | 'reasoning'): string {
  return channel === 'reasoning'
    ? `flow-assist: the thinking ran away (${dropped} chars dropped) — the debris is not kept in the model's history`
    : `flow-assist: the answer was looping (${dropped} chars dropped) — the loop is not kept in the model's history`;
}
