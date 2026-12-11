// The `res:` and `out:` items the host kept — derived from a conversation's journal, never
// from the model's history, which /compact, shedding and trimming empty while the journal
// still holds what a stub named.
//
// A `call` row keeps its result as `raw` (a framed or cut result's data) and `result`
// (the tool's returned text — `ToolRun.detail`, before the cap; the copy the model reads
// may be a cut of it). Every kept byte-string the row holds is a candidate for a `res:`
// id — the data `resultData` (./tool-results.ts) reads for the row, and the result text
// itself. A field the journal replaced (its `omitted` mark) is kept no more.
// Matching is by hash, so a candidate that names no message's id is never asked for and
// keeping both costs nothing.
//
// An `out:` item is a shell run's output. An imported `shell` row keeps the message
// itself (`output`, the copy the model read); a live run is stitched from its
// `shell-out` chunks and named by the id its `shell-end` recorded, which hashes the
// message the run pushed. A run that recorded no id pushed no message.
//
// An `img:` item is an image the host still holds a file for — one the person attached,
// one a tool returned, or a store file read back as a ref. The ref is what `recall`
// resolves again: the file is read on the way out and checked against its hash, so an
// item whose file is gone answers as gone. The same image reached by a session's map and
// by the store is one item.
//
// Pure: the caller hands the rows in, and owns them (`rowOwned`).
import type { ImageRef } from './images.js';
import { outputCapNote, type JournalEvent } from './journal.js';
import { countLines, hashOf, imageStub, itemId, resultStub, shellStub, type BulkyItem, type ShellMeta } from './recall.js';
import { SKILL_TOOL } from './skill-file.js';
import { rowOwned, type JournalOwn } from './tool-results.js';

// Every kept byte-string of a call row: `raw` (a framed or cut result's data) first, then
// `result` (the tool's returned text), each unless the journal replaced it. `raw: null` is
// a tool that returned no data of its own, so the text is what `resultData` reads — still
// a candidate. Rows are disk input: `omitted` is a mark object and any other value in its
// place is no mark (the guard `findCallRaw` keeps, ./tool-results.ts).
function dataOfCall(ev: JournalEvent): string[] {
  const omitted = ev.omitted as Record<string, unknown> | undefined;
  const replaced = (field: 'raw' | 'result'): boolean => omitted != null && typeof omitted === 'object' && field in omitted;
  const out: string[] = [];
  if (typeof ev.raw === 'string' && !replaced('raw')) out.push(ev.raw);
  if (typeof ev.result === 'string' && !replaced('result')) out.push(ev.result);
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
        toolName: String(ev.name ?? 'tool'),
      });
    }
  }
  return [...out.values()];
}

// One `out` item per shell run the journal holds, in the order their rows appear: an
// imported message is its own content, a live run is its stitched output named by the id
// its `shell-end` recorded. A live run's content is the output the journal kept, then —
// where its tail is gone — the note saying what is kept of how much (the words /export
// says it in, ./journal.ts `outputCapNote`), then the `shell-end` status line in the
// shape `formatShell` writes it (`(exit 0)`): a recalled failed run reads as failed. The
// id stays what `outId` recorded — the hash of the message the run pushed, never of this
// content. A run whose `shell-end` recorded no id pushed no message and is skipped; rows
// of another conversation contribute nothing; one id is one item.
export function keptOutputItems(rows: readonly JournalEvent[], own: JournalOwn | null): BulkyItem[] {
  const out = new Map<string, BulkyItem>();
  const add = (id: string, hash: string, content: string, meta: ShellMeta | null): void => {
    if (out.has(id)) return;
    out.set(id, { id, hash, kind: 'out', stub: shellStub(id, meta, content), chars: content.length, lines: countLines(content), content });
  };
  // The run a `shell` row opened: its command, how it ran, the output as it arrived, and
  // how much the whole run printed when the journal cut its tail (`capped`).
  let run: { command: string; interactive: boolean; chunks: string[]; capped: number | null } | null = null;
  for (const ev of rows) {
    if (!rowOwned(ev, own)) continue;
    if (ev.t === 'shell') {
      const command = typeof ev.command === 'string' ? ev.command : '';
      if (typeof ev.output === 'string') {
        const hash = hashOf(ev.output);
        add(itemId('out', hash), hash, ev.output, null);
        run = null;
        continue;
      }
      run = { command, interactive: ev.interactive === true, chunks: [], capped: null };
    } else if (ev.t === 'shell-out' && run) {
      if (typeof ev.text === 'string') run.chunks.push(ev.text);
      // A row claiming the recording was capped takes its claim only with a number to
      // name the total — rows are disk input, and a claim with no amount makes no note.
      if (ev.capped === true && typeof ev.total === 'number' && Number.isFinite(ev.total)) run.capped = ev.total;
    } else if (ev.t === 'shell-end' && run) {
      const body = run.chunks.join('').replace(/\n+$/, '');
      const content = [
        body,
        run.capped == null ? '' : outputCapNote(run.capped),
        typeof ev.status === 'string' && ev.status ? `(${ev.status})` : '',
      ].filter(Boolean).join('\n');
      // The id `shell-end` recorded, in the one shape `conversation-shell.ts` writes it
      // (`out:<8 hex>`): rows are disk input, and an id in any other shape is not one a
      // stub ever named — the row names no item, never one whose id would travel as far
      // as an error text.
      const id = typeof ev.outId === 'string' && /^out:[0-9a-f]{8}$/.test(ev.outId) ? ev.outId : '';
      // The journal records the id, not the message bytes it hashes: the digest the id
      // carries is all there is to keep beside it.
      if (id) {
        add(id, id.slice(id.indexOf(':') + 1), content, {
          command: run.command, outcome: typeof ev.status === 'string' ? ev.status : '?',
          ms: Number(ev.ms) || 0, lines: countLines(body), ...(run.interactive ? { interactive: true } : {}),
        });
      }
      run = null;
    }
  }
  return [...out.values()];
}

// One `img` item per image ref, named by its sha256: the stub `imageStub` makes from the
// ref, no text of its own (`chars`/`lines` 0 — an image is billed by its pixels, not its
// bytes). A ref without a hash names no item; the first ref of an id is the one kept.
export function keptImageItems(refs: readonly ImageRef[]): BulkyItem[] {
  const out = new Map<string, BulkyItem>();
  for (const ref of refs) {
    if (!ref || typeof ref.sha256 !== 'string') continue;
    const id = itemId('img', ref.sha256);
    if (out.has(id)) continue;
    out.set(id, { id, hash: ref.sha256, kind: 'img', stub: imageStub(ref), chars: 0, lines: 0, ref });
  }
  return [...out.values()];
}
