// The lost-brain contract as data and two small draws over it: the standing line a
// client shows while its brain is gone, and the mark an answer carries when the loss cut
// it off. The client owns no outcome here — the brain's own record replaces the mark the
// moment a reconnect hands it back.
import type { ConnectionState, RowData } from '../server/protocol.js';

// The person's wording, verbatim: the standing line while the brain is away and idle,
// and the refusal a message typed into a gone brain gets (its text stays in the field).
export const BRAIN_GONE = 'the brain is gone — flow-assist serve -d';

// The line a view draws for a brain it cannot talk to: another dialect, stopped with
// the one command that retires it. The caller redacts what it draws (secrets.ts).
export const BRAIN_REFUSED = 'the brain speaks another wire — flow-assist serve --stop';

// The quiet mark on an answer the loss cut off, in the `stopped (Esc)` family.
export const INTERRUPTED = 'interrupted — the brain is gone';

// The line a view draws for a brain it cannot reach, else null: `down` is the gone
// brain the contract words, a refused dialect its own sibling line, and an up brain has
// no line.
export function brainLostLine(connection: ConnectionState): string | null {
  if (connection === 'down') return BRAIN_GONE;
  return connection.startsWith('refused(') ? BRAIN_REFUSED : null;
}

// The transcript a dropped brain leaves behind: the answer at the tail of the list is
// marked as interrupted, and nothing else in it moves. A tail that is not an answer —
// the person's own row of a turn whose first token never came, a command's own row —
// carries the mark for nobody, and the list keeps its identity.
export function markInterrupted(rows: readonly RowData[]): RowData[] {
  const last = rows.at(-1);
  if (!last || last.role !== 'assistant' || last.interrupted === true) return rows as RowData[];
  const next = rows.slice();
  next[next.length - 1] = { ...last, interrupted: true };
  return next;
}

// What a lost connection marks: an answer only while a TURN is what was running — never
// a shell or a slash command, whose busy state is not an answer being written — and only
// the list's tail (`markInterrupted`). Anything else keeps the list as it is.
export function interruptedRows(connection: ConnectionState, busy: string | null, rows: readonly RowData[]): RowData[] {
  return connection === 'down' && busy === 'turn' ? markInterrupted(rows) : rows as RowData[];
}
