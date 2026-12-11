// The `res:` items the host kept — derived from a conversation's journal, never from
// the model's history, which /compact, shedding and trimming empty while the journal
// still holds what a stub named.
//
// A `call` row keeps its result twice at most: `raw` is a framed or cut result's data
// (what `resultData`, ./tool-results.ts, reads), and `result` is the text the model was
// given. Each string the row kept is a candidate for a `res:` id — the same content hash
// the message's item carries, so a stub's id finds the data it named. A field the
// journal replaced (its `omitted` mark) is kept no more; `raw: null` is a tool that said
// there is no data, and such a row yields no unframed candidate.
//
// Pure: the caller hands the rows in, and owns them (`rowOwned`).
import type { JournalEvent } from './journal.js';
import { countLines, hashOf, itemId, resultStub, type BulkyItem } from './recall.js';
import { SKILL_TOOL } from './skill-file.js';
import { rowOwned, type JournalOwn } from './tool-results.js';

// The byte-strings a call row kept: the data (`raw`) first, then the sent text
// (`result`) — an unframed result's whole text, or the framed text beside a kept raw. A
// `raw` key that is not a string is the tool's own "no data": the text then is not its
// data and names no item.
function dataOfCall(ev: JournalEvent): string[] {
  const omitted = (ev.omitted ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  if (typeof ev.raw === 'string' && !('raw' in omitted)) out.push(ev.raw);
  if ((!('raw' in ev) || typeof ev.raw === 'string') && typeof ev.result === 'string' && !('result' in omitted)) out.push(ev.result);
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
