// The one shape a declaration can take — the invariant the note row and the mirror that
// reads the session file rely on: a status from the closed union, `artifact` and
// `summary` single lines within the cap, and the stamp a full ISO instant of the
// conversation's own. It is held wherever a declaration enters: `Conversation.setOutcome`
// (the writer's repair — a break becomes a space, an over-cap value is refused whole) and
// `outcomeRead` in the session reader. The model's arguments are hostile input like every
// other tool's: a rule that lived only in the tool's description is a rule it may ignore.
//
// The cap is the memory entry's OWN — this re-export is one binding behind two names, so
// one measure of "one short line" runs through the host and the two cannot drift. The
// length is counted as memory counts it (`String.length`). Read at call time only: this
// module sits on the memory → workspace → sessions seam, where a load-time read of the
// constant would see the memory module still evaluating.
import { MEMORY_TEXT_MAX } from '../runtime/services/memory.js';
import type { OutcomeInput } from './conversation-types.js';

export { MEMORY_TEXT_MAX as OUTCOME_TEXT_MAX };

// The stamp `setOutcome` writes and a saved outcome is read with: one full ISO instant —
// the conversation's, never the model's words.
export const OUTCOME_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// The ledger's late-run stamps as a line leads with them: `recovered — `, `caught up — `,
// or `recovered, caught up — `. The flags come from the run's ledger row (a run resumed
// after a crash, a run that covers slots a slept machine missed) and never from the
// declaration's summary; a declaration that says `done` cannot fake a stamp. One builder
// for every renderer — the notification's key, the picker's cell — so the words and their
// order cannot drift. The order is `recovered` first, then `caught up`.
export function outcomeStamps(o: { caughtUp?: boolean; recovered?: boolean }): string {
  const stamps = [o.recovered ? 'recovered' : '', o.caughtUp ? 'caught up' : ''].filter(Boolean);
  return stamps.length ? `${stamps.join(', ')} — ` : '';
}

// The declaration held to its shape, or the word that refuses it. A break becomes a
// space — the note row and the mirror draw a line, not a paragraph — an empty value is
// left out, and a value over the cap is refused whole, never cut: the model re-says it
// shorter instead of the session keeping half a sentence.
export function outcomeInput(o: { status?: unknown; artifact?: unknown; summary?: unknown }): OutcomeInput | string {
  const status = o.status;
  if (status !== 'done' && status !== 'failed') return 'set_outcome: status must be "done" or "failed" — nothing was recorded.';
  // One line of plain text: whitespace and control characters become one space, as a
  // header label is held (`headLabel`) — this string is drawn on a terminal.
  const clean = (v: unknown): string => (typeof v === 'string' ? v.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '');
  const artifact = clean(o.artifact);
  const summary = clean(o.summary);
  for (const [key, text] of [['artifact', artifact], ['summary', summary]] as const) {
    if (text.length > MEMORY_TEXT_MAX) return `set_outcome: ${key} is ${text.length} characters — ${MEMORY_TEXT_MAX} at most. Nothing was recorded.`;
  }
  return { status, ...(artifact ? { artifact } : {}), ...(summary ? { summary } : {}) };
}
