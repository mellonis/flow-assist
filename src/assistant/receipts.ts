// Receipts: does the journal record back a claim? A completion claim carries a
// reference to a tool call — the call id `findToolResult` resolves (./tool-results.ts) —
// and this answers whether the journal recorded a result for that call. The journal's
// rows are the authority, never the live tool-result history: a compaction fold resets
// that history and a restart drops it, while a receipt must survive both.
//
// A reference resolves to the text the tool returned as the call's result, whatever the
// call's outcome — an `ERROR:`/`DECLINED:`-style result is a receipt too, since
// reproducing a failure is a claim a refused call closes. Only a missing result is
// refused: a call still in flight backs nothing yet. A repeated id (a provider's ids are
// not unique across rounds) resolves to the latest recorded result.
//
// Pure: the caller hands in the journal's rows as read (readJournal, ./journal.ts) — the
// resolver reads those rows and nothing else. `older` is the same file read whole, for a
// caller whose rows are a TAIL (a walk cache keeps a bound, ../assistant/conversation-session.ts):
// it is called only when the given rows do not answer, so a receipt past the tail reaches
// the row the file still holds instead of reading as a call the record never made.
import type { JournalEvent } from './journal.js';

// What a claim's reference resolves to: the call's tool and the result text the journal
// recorded for it, or why nothing recorded backs the claim.
export type ReceiptStatus = { ok: true; tool: string; text: string } | { ok: false; error: string };

// Resolves one claim's reference against the journal's rows. Later gates take one of
// these and never read the journal themselves.
export type ReceiptResolver = (ref: string) => ReceiptStatus;

// The calls and their results of one run of rows, in the order recorded: every `call`
// row's result by its id (a repeated id keeps its latest), and every id a call row
// mentions at all.
function indexRows(rows: readonly JournalEvent[]): { results: Map<string, { tool: string; text: string }>; started: Set<string> } {
  const results = new Map<string, { tool: string; text: string }>();
  const started = new Set<string>();
  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id : '';
    if (!id) continue; // a call with no id cannot be referenced
    if (row.t === 'call-start' || row.t === 'call') started.add(id);
    if (row.t !== 'call') continue;
    const text = row.result;
    if (typeof text !== 'string') continue; // a call recorded with no result — refused below
    results.set(id, { tool: typeof row.name === 'string' ? row.name : 'tool', text });
  }
  return { results, started };
}

// A resolver over the journal's rows, calls and their results in the order recorded.
// The rows are indexed once, here: every `call` row's result is kept by its id, so a
// repeated id ends on its latest result. An id no `call` row carries a result for was
// only started (`call-start`) — refused as still in flight.
export function journalReceipts(rows: readonly JournalEvent[], older?: () => readonly JournalEvent[]): ReceiptResolver {
  const index = indexRows(rows);
  let whole: ReturnType<typeof indexRows> | null = null;
  const wholeIndex = (): ReturnType<typeof indexRows> => (whole ??= indexRows(older!()));
  return (ref) => {
    const asked = ref.trim();
    // The tail's latest result first: a result in it is the newest one for the id.
    const hit = index.results.get(asked) ?? (older ? wholeIndex().results.get(asked) : undefined);
    if (hit) return { ok: true, tool: hit.tool, text: hit.text };
    // An id started in the tail may have finished before it: the file answers that.
    if (index.started.has(asked) || (older && wholeIndex().started.has(asked))) {
      return { ok: false, error: `the call "${asked}" has no recorded result yet` };
    }
    return { ok: false, error: `no recorded tool call "${asked}" — its id is the \`[call id: …]\` line at the end of that call's result` };
  };
}
