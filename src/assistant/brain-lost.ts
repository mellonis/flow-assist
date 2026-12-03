// The lost-brain contract as data and two small draws over it: the standing line a
// client shows while its brain is gone, and the mark an answer carries when the loss cut
// it off. The client owns no outcome here — the brain's own record replaces the mark the
// moment a reconnect hands it back.
import type { ConnectionState, RowData } from '../server/protocol.js';

// The person's wording, verbatim: the standing line while the brain is away and idle,
// and the refusal a message typed into a gone brain gets (its text stays in the field).
export const BRAIN_GONE = 'the brain is gone — flow-assist serve -d';

// The quiet mark on an answer the loss cut off, in the `stopped (Esc)` family.
export const INTERRUPTED = 'interrupted — the brain is gone';

// The line a view draws for a brain it cannot reach, else null: a refused dialect is a
// different fate (the client cannot talk to this daemon), and an up brain has no line.
export function brainGoneLine(connection: ConnectionState): string | null {
  return connection === 'down' ? BRAIN_GONE : null;
}

// The transcript a dropped brain leaves behind: the last answer on screen is marked as
// interrupted, and nothing else in it moves. A list with no answer to mark is returned
// as it is, so a view's rows keep their identity when there is nothing to say.
export function markInterrupted(rows: readonly RowData[]): RowData[] {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.role !== 'assistant') continue;
    if (row.interrupted === true) return rows as RowData[];
    const next = rows.slice();
    next[i] = { ...row, interrupted: true };
    return next;
  }
  return rows as RowData[];
}
