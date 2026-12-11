// The `res:` items the host kept — derived from a conversation's journal, never from
// the model's history, which /compact, shedding and trimming empty while the journal
// still holds what a stub named.
//
// A `call` row keeps its result as `raw` (a framed or cut result's data) and `result`
// (the text the model was given). Every kept byte-string the row holds is a candidate
// for a `res:` id — the data `resultData` (./tool-results.ts) reads for the row, and the
// sent text itself. A field the journal replaced (its `omitted` mark) is kept no more.
// Matching is by hash, so a candidate that names no message's id is never asked for and
// keeping both costs nothing.
//
// Pure: the caller hands the rows in, and owns them (`rowOwned`).
import type { JournalEvent } from './journal.js';
import { countLines, hashOf, itemId, resultStub, type BulkyItem } from './recall.js';
import { SKILL_TOOL } from './skill-file.js';
import { rowOwned, type JournalOwn } from './tool-results.js';

// Every kept byte-string of a call row: `raw` (a framed or cut result's data) first, then
// `result` (its sent text), each unless the journal replaced it. `raw: null` is a tool
// that returned no data of its own, so the text is what `resultData` reads — still a
// candidate.
function dataOfCall(ev: JournalEvent): string[] {
  const omitted = (ev.omitted ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  if (typeof ev.raw === 'string' && !('raw' in omitted)) out.push(ev.raw);
  if (typeof ev.result === 'string' && !('result' in omitted)) out.push(ev.result);
  return out;
}

// One `res` item per kept string of each owned `call` row, bulky at or over `minChars` —
// the same bound `bulkyItems` applies to a tool message. Content shared by several rows
// is one item, named by the first row that held it. A loaded skill is never bulky: the
// model is told to follow it for the whole task.
export function keptResultItems(rows: readonly JournalEvent[], own: JournalOwn | null, minChars: number): BulkyItem[] {
  const out = new Map<string, BulkyItem>();
  for (const ev of rows) {
    if (ev.t !== 'call' || ev.name === SKILL_TOOL || !rowOwned(ev, own)) continue;
    for (const data of dataOfCall(ev)) {
      if (data.length < minChars) continue;
      const hash = hashOf(data);
      const id = itemId('res', hash);
      if (out.has(id)) continue;
      const args = typeof ev.args === 'string' ? ev.args : JSON.stringify(ev.args ?? {});
      out.set(id, {
        id, hash, kind: 'res',
        stub: resultStub(id, data, { name: String(ev.name ?? 'tool'), args }),
        chars: data.length, lines: countLines(data), content: data,
        callId: typeof ev.id === 'string' ? ev.id : undefined,
      });
    }
  }
  return [...out.values()];
}
