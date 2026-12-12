// One round's thinking as a STORE keeps it — the journal's rows and `end`, the saved
// `messages[].reasoning` and its `parts` copy — when the thinking went long. What the
// stream guard forwards is bounded already (./loop-guard.ts, read in ./agent.ts: the
// model's `maxThinkingChars`, `REASONING_MAX_CHARS` when unset); this is the storage cap
// on top of it: the debt is paid by keeping the head and saying how much was dropped,
// never by keeping the debris whole.
//
// Text at or under the head is kept byte-identical — a round's thinking stores exactly
// what it is while it fits. Above it, the head plus one note line that names the cut's
// true count, so the length the guard stopped at stays readable out of the kept text.
// The note says `runaway` only where the round's guard tripped (`tripped`): a verdict
// about the round, made where the record knows it, never guessed from the length.
//
// A capped head is recognized by its SHAPE — the head of exactly the kept width, the
// note as its last line, nothing after — never by a note-shaped tail alone: real
// thinking ends in any words and oversize text wearing a tail is oversize text all the
// same. A text whose shape is that of a capped head comes back unchanged: a store fed
// its own output (the journal import of a session this code wrote) never doubles the
// note and never re-derives the count over the tail it lives in.
//
// Pure: no imports, no config, no clock. Lengths are UTF-16 code units, as every count
// on this wave.

// How much of a round's thinking a store keeps whole.
export const REASONING_HEAD_CHARS = 8_000;

// The note line a kept head ends with — `… [N chars of thinking cut]`, or
// `… [N chars of runaway thinking cut]` where the guard tripped — with N exactly as the
// store prints it: plain digits, no leading zero.
const CUT_NOTE = /^\n… \[([1-9][0-9]*) chars of (?:runaway )?thinking cut\]$/;

// The shape `capReasoning` writes: the head of exactly `REASONING_HEAD_CHARS` code
// units, the note as the last line, and nothing after it. The undecidable rest is one
// genuine head + perfect note arriving as real content — accepted whole at one bounded
// note, whatever the text behind it.
function isCappedShape(s: string): boolean {
  const nl = s.lastIndexOf('\n');
  return nl === REASONING_HEAD_CHARS && CUT_NOTE.test(s.slice(nl));
}

// One round's thinking as a store keeps it: byte-identical at or under the head or of
// the capped shape, else the head plus `… [N chars of thinking cut]` (or `… [N chars of
// runaway thinking cut]` where `tripped`) with N what was dropped.
export function capReasoning(text: string, tripped = false): string {
  const s = String(text ?? '');
  if (s.length <= REASONING_HEAD_CHARS || isCappedShape(s)) return s;
  return `${s.slice(0, REASONING_HEAD_CHARS)}\n… [${s.length - REASONING_HEAD_CHARS} chars of ${tripped ? 'runaway ' : ''}thinking cut]`;
}

// One message's aggregate thinking as a store keeps it (`messages[].reasoning` runs its
// rounds together): split at the note lines and cap each segment on its own. A segment
// of capped shape comes back byte-identical — its note is the cut it stands for — and a
// run between the notes caps against its own head, so one round's count is never
// re-derived over another's.
export function capStoredThinking(text: string, tripped = false): string {
  const s = String(text ?? '');
  const scan = /\n… \[\d+ chars of (?:runaway )?thinking cut\]/g;
  let out = '';
  let at = 0;
  for (let m = scan.exec(s); m; m = scan.exec(s)) {
    const end = m.index + m[0].length;
    out += capReasoning(s.slice(at, end), tripped);
    at = end;
  }
  return out + capReasoning(s.slice(at), tripped);
}
