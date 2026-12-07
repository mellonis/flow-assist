// One round's thinking as a STORE keeps it — the journal's rows and `end`, the saved
// `messages[].reasoning` and its `parts` copy — when the thinking went long. What the
// stream guard forwards is bounded already (./loop-guard.ts, `REASONING_MAX_CHARS` in
// ./agent.ts); this is the storage cap on top of it: the debt is paid by keeping the head
// and saying how much was dropped, never by keeping the debris whole.
//
// Text at or under the head is kept byte-identical — a round's thinking stores exactly
// what it is while it fits. Above it, the head plus one note line that names the cut's
// true count, so the length the guard stopped at stays readable out of the kept text.
// The note says `runaway` only where the round's guard tripped (`tripped`): a verdict
// about the round, made where the record knows it, never guessed from the length.
//
// A text that already carries a cut note is a head already capped and comes back
// unchanged: a store fed its own output (the journal import of a session this code
// wrote) never doubles the note and never re-derives the count over the tail it lives
// in.
//
// Pure: no imports, no config, no clock. Lengths are UTF-16 code units, as every count
// on this wave.

// How much of a round's thinking a store keeps whole.
export const REASONING_HEAD_CHARS = 8_000;

// The note a kept head ends with, however the wording named the cut.
const CUT_NOTE = /\n… \[\d+ chars of (?:runaway )?thinking cut\]$/;

// One round's thinking as a store keeps it: byte-identical at or under the head or
// already capped, else the head plus `… [N chars of thinking cut]` (or `… [N chars of
// runaway thinking cut]` where `tripped`) with N what was dropped.
export function capReasoning(text: string, tripped = false): string {
  const s = String(text ?? '');
  if (s.length <= REASONING_HEAD_CHARS || CUT_NOTE.test(s)) return s;
  return `${s.slice(0, REASONING_HEAD_CHARS)}\n… [${s.length - REASONING_HEAD_CHARS} chars of ${tripped ? 'runaway ' : ''}thinking cut]`;
}
