// One round's thinking as a STORE keeps it — the journal's rows and `end`, the saved
// `messages[].reasoning` and its `parts` copy — when the thinking ran away. What the
// stream guard forwards is bounded already (./loop-guard.ts, `REASONING_MAX_CHARS` in
// ./agent.ts); this is the storage cap on top of it: a runaway's debt is paid by keeping
// the head and saying how much was dropped, never by keeping the debris whole.
//
// Text at or under the head is kept byte-identical — a healthy round's thinking stores
// exactly what it is. Above it, the head plus one note line that names the cut's true
// count, so the length the guard stopped at stays readable out of the kept text.
//
// Pure: no imports, no config, no clock. Lengths are UTF-16 code units, as every count
// on this wave.

// How much of a round's thinking a store keeps whole.
export const REASONING_HEAD_CHARS = 8_000;

// One round's thinking as a store keeps it: byte-identical at or under the head, the
// head plus `… [N chars of runaway thinking cut]` above it (N what was dropped).
export function capReasoning(text: string): string {
  const s = String(text ?? '');
  if (s.length <= REASONING_HEAD_CHARS) return s;
  return `${s.slice(0, REASONING_HEAD_CHARS)}\n… [${s.length - REASONING_HEAD_CHARS} chars of runaway thinking cut]`;
}
