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
function dataOfCall(ev: JournalEvent): Array<{ field: 'raw' | 'result'; data: string }> {
  const omitted = ev.omitted as Record<string, unknown> | undefined;
  const replaced = (field: 'raw' | 'result'): boolean => omitted != null && typeof omitted === 'object' && field in omitted;
  const out: Array<{ field: 'raw' | 'result'; data: string }> = [];
  if (typeof ev.raw === 'string' && !replaced('raw')) out.push({ field: 'raw', data: ev.raw });
  if (typeof ev.result === 'string' && !replaced('result')) out.push({ field: 'result', data: ev.result });
  return out;
}

// Where an item's bytes sit among the rows the build saw: one row's column, or a run's
// chunk rows [from, to). The build keeps these locators, never the bytes; the seam
// re-reads the journal by them when a recall asks.
export type RowLocator = { row: number; field: 'raw' | 'result' | 'output' } | { from: number; to: number };
export type KeptLoad = (locator: RowLocator) => string;

// The bytes one locator names, out of rows as the build saw them: a column of one row, or
// a run's chunk texts joined. The seam hands this the journal read again.
export function rowBytes(rows: readonly JournalEvent[], loc: RowLocator): string {
  if ('row' in loc) {
    const v = rows[loc.row]?.[loc.field];
    return typeof v === 'string' ? v : '';
  }
  const out: string[] = [];
  for (let i = loc.from; i < loc.to; i++) {
    const ev = rows[i];
    if (ev?.t === 'shell-out' && typeof ev.text === 'string') out.push(ev.text);
  }
  return out.join('');
}

// An item's `content`: the bytes where the caller holds the rows already (tests and
// callers alike), a getter resolving through the seam otherwise — so a cached index
// never grows into a copy of the journal.
function lazyContent(item: BulkyItem, eager: string | undefined, load: KeptLoad | undefined, make: () => string): void {
  if (!load) { item.content = eager; return; }
  Object.defineProperty(item, 'content', { get: make, enumerable: true, configurable: true });
}

// One `res` item per kept string of each owned `call` row, bulky at or over `minChars` —
// the same bound `bulkyItems` applies to a tool message. Content shared by several rows
// is one item, named by the first row that held it. A loaded skill is never bulky: the
// model is told to follow it for the whole task.
export function keptResultItems(rows: readonly JournalEvent[], own: JournalOwn | null, minChars: number, load?: KeptLoad): BulkyItem[] {
  const out = new Map<string, BulkyItem>();
  for (let i = 0; i < rows.length; i++) {
    const ev = rows[i]!;
    if (ev.t !== 'call' || ev.name === SKILL_TOOL || !rowOwned(ev, own)) continue;
    for (const { field, data } of dataOfCall(ev)) {
      if (data.length < minChars) continue;
      const hash = hashOf(data);
      const id = itemId('res', hash);
      if (out.has(id)) continue;
      const args = typeof ev.args === 'string' ? ev.args : JSON.stringify(ev.args ?? {});
      const item: BulkyItem = {
        id, hash, kind: 'res',
        stub: resultStub(id, data, { name: String(ev.name ?? 'tool'), args }),
        chars: data.length, lines: countLines(data),
        callId: typeof ev.id === 'string' ? ev.id : undefined,
        toolName: String(ev.name ?? 'tool'),
      };
      lazyContent(item, data, load, () => load!({ row: i, field }));
      out.set(id, item);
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
export function keptOutputItems(rows: readonly JournalEvent[], own: JournalOwn | null, load?: KeptLoad): BulkyItem[] {
  const out = new Map<string, BulkyItem>();
  // A live run's content is what the journal kept, trimmed of its trailing blank lines,
  // then the notes: the cap disclosure and the `shell-end` status line. The same words
  // whether the bytes come from the build's own rows or a re-read.
  const compose = (joined: string, capped: number | null, status: string): string =>
    [joined.replace(/\n+$/, ''), capped == null ? '' : outputCapNote(capped), status ? `(${status})` : ''].filter(Boolean).join('\n');
  const add = (id: string, hash: string, eager: string, meta: ShellMeta | null, make: () => string): void => {
    if (out.has(id)) return;
    const item: BulkyItem = { id, hash, kind: 'out', stub: shellStub(id, meta, eager), chars: eager.length, lines: countLines(eager) };
    lazyContent(item, eager, load, make);
    out.set(id, item);
  };
  // The run a `shell` row opened: its command, how it ran, the output as it arrived (and
  // where its chunk rows sit), and how much the whole run printed when the journal cut its
  // tail (`capped`).
  let run: { command: string; interactive: boolean; chunks: string[]; rowList: number[]; capped: number | null } | null = null;
  for (let i = 0; i < rows.length; i++) {
    const ev = rows[i]!;
    if (!rowOwned(ev, own)) continue;
    if (ev.t === 'shell') {
      const command = typeof ev.command === 'string' ? ev.command : '';
      if (typeof ev.output === 'string') {
        const hash = hashOf(ev.output);
        add(itemId('out', hash), hash, ev.output, null, () => load!({ row: i, field: 'output' }));
        run = null;
        continue;
      }
      run = { command, interactive: ev.interactive === true, chunks: [], rowList: [], capped: null };
    } else if (ev.t === 'shell-out' && run) {
      if (typeof ev.text === 'string') { run.chunks.push(ev.text); run.rowList.push(i); }
      // A row claiming the recording was capped takes its claim only with a number to
      // name the total — rows are disk input, and a claim with no amount makes no note.
      if (ev.capped === true && typeof ev.total === 'number' && Number.isFinite(ev.total)) run.capped = ev.total;
    } else if (ev.t === 'shell-end' && run) {
      const status = typeof ev.status === 'string' ? ev.status : '';
      const capped = run.capped;
      const content = compose(run.chunks.join(''), capped, status);
      const from = run.rowList[0] ?? 0;
      const to = (run.rowList[run.rowList.length - 1] ?? from - 1) + 1;
      // The id `shell-end` recorded, in the one shape `conversation-shell.ts` writes it
      // (`out:<8 hex>`): rows are disk input, and an id in any other shape is not one a
      // stub ever named — the row names no item, never one whose id would travel as far
      // as an error text.
      const id = typeof ev.outId === 'string' && /^out:[0-9a-f]{8}$/.test(ev.outId) ? ev.outId : '';
      // The journal records the id, not the message bytes it hashes: the digest the id
      // carries is all there is to keep beside it.
      if (id) {
        add(id, id.slice(id.indexOf(':') + 1), content, {
          command: run.command, outcome: status || '?',
          ms: Number(ev.ms) || 0, lines: countLines(run.chunks.join('').replace(/\n+$/, '')),
          ...(run.interactive ? { interactive: true } : {}),
        }, () => compose(load!({ from, to }), capped, status));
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
