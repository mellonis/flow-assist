// The person's schedule entries file and the daemon's per-entry state.
//
// The file is `<host state>/schedules.yaml`, resolved on every call; there is no
// project-level schedule file — a schedule is the person's own decision, not a property
// of a project. It holds one block sequence of entries:
//
//   - id: morning-digest          # optional; a NAME (letters, digits and -), unique in the file
//     pipeline: release-notes     # the pipeline the entry runs
//     project: /path/to/repo      # optional; absent, the run starts with no project
//     timezone: Europe/Moscow     # optional; the wall a cron line and a bare wall time read on
//     cron: "0 9 * * *"           # exactly one of cron, at, every
//     at: "2024-06-01T09:00:00+03:00"
//     every: 1h
//     args:                       # optional; values are literal text
//       version: "$latest"
//     catchUp: once               # optional; the one catch-up run a missed slot gets
//     dryRun: true                # optional; a run of the entry is a rehearsal
//     enabled: false              # optional; false turns the entry off for everyone
//
// An entry written without `id:` gets a uuid, written once back into the file on the
// first read (comments and unknown keys around it stay). The write-back is verified
// before it lands: the text still has to parse to the same list with only the new `id:`
// lines added, or nothing is written. A block whose head cannot take an `id:` — a flow
// map, a scalar — keeps its id in the hash instead, as does every entry when the file
// cannot be written. "A file the host could not write" means an unwritable state
// directory: the write is a temp beside the file renamed over it, so a read-only file
// itself is replaced as soon as the directory allows the rename. A write-back racing
// another writer (the daemon beside a CLI) is last-writer-wins; a write based on text
// that already moved is skipped, and the next read mints what is missing. The hash of
// (pipeline, kind, line, timezone, project) is a fallback, not the design: editing the
// line changes the id that the person's own pause state (`schedules.disabled`) names.
//
// Appending and removing splice the text by the entry's line span, so comments, unknown
// keys, formatting and the entries beside a faulty one stay as they are. Rewriting the
// file from the parsed list (`writePersonEntries`) is for a whole new list, and it
// refuses an entry that would not read back.
//
// A file that cannot be read is never an empty one: the read answers `unreadable` and a
// tick fires nothing from it. YAML that does not parse, or a root that is not a list of
// entries, makes the whole file unreadable; a single entry's own fault (a bad or
// duplicate id, two kinds or none, a value of the wrong sort) is an error line naming it
// while the entries beside it still read.
//
// The state file `<host state>/pipelines/schedules-state.json` holds, per entry id, the
// `nextAt`, the `every` anchor and the `spent` mark — the machine's, not the shared
// file's. Every write is 0600, a temp beside the file renamed over it, parents made.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir } from '../config/load.js';
import { AGENT_NAME } from './agent-file.js';
import { parseYaml } from './yaml-lite.js';

export interface ScheduleEntry {
  id: string;
  pipeline: string;
  cron?: string;
  at?: string;
  every?: string;
  timezone?: string;
  args?: Record<string, string>;
  catchUp?: 'once';
  dryRun?: true;
  enabled?: boolean;
  project?: string;
  origin: { kind: 'person'; path: string };
}

export interface ScheduleEntryRow extends ScheduleEntry {
  nextAt?: string | null;
  // The state's `spent` mark, carried so a `nextAt: null` reads as done rather than as
  // not planned yet.
  spent?: boolean;
  broken?: string;
  off?: 'file' | 'you';
}

export interface ScheduleFile {
  path: string;
  entries: ScheduleEntry[];
  errors: Array<{ line: number; message: string }>;
}

export interface EntryState {
  nextAt: string | null;
  anchorAt?: string;
  spent?: boolean;
  // The last instant the tick saw the entry off (either lever). A pause that spans a
  // restart is never replayed as a missed window: the resumed entry advances past now.
  pausedAt?: string;
}

// An entry as the file holds it: the `id:` may be absent, and there is no origin to carry.
export type EntrySeed = Omit<ScheduleEntry, 'id' | 'origin'> & { id?: string };

// The person's own schedule file: one file, no project-level one. Resolved on every call
// — an import-time path would pin a test's temp dir or the person's own state.
export function schedulesFilePath(): string {
  return path.join(hostStateDir(), 'schedules.yaml');
}

// The daemon's per-entry state, beside the claims. Resolved on every call.
export const scheduleStatePath = (): string => path.join(hostStateDir(), 'pipelines', 'schedules-state.json');

// How many times one read reads the file again after writing ids back into it. A second
// pass finds the ids already there; a writer that keeps stripping them stops the loop.
const WRITE_BACK_READS_MAX = 3;

// A private file written whole: a temp beside it, renamed over it, the temp removed when
// the rename does not go through. The parent is made 0700 only where it does not exist —
// `writePrivate` in workspace.ts chmods the parent on every write, which would reopen a
// sealed state directory and let a write through where the host cannot write.
function writePrivate(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
    throw e;
  }
}

// Two parsed values are the same: the same keys and values, key order aside.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => same(v, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Record<string, unknown>);
    const kb = Object.keys(b as Record<string, unknown>);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k)
      && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

// One entry's span in the file's text: the 1-based line of its `- `, the last content
// line that belongs to it, the column of the dash, and the column its keys stand at —
// read from the lines themselves, so a block indented unlike its neighbours is seen.
// `spliceable` says an `id:` can be put at the block's head without changing how the rest
// reads; a flow map, a scalar and a nested sequence carry no key column.
interface Block {
  start: number;
  end: number;
  indent: number;
  keyIndent: number | null;
  spliceable: boolean;
}

interface ContentLine {
  n: number;
  indent: number;
  text: string;
}

// The lines that carry content: blank and comment-only lines are skipped, so neither
// ends a block.
function contentLines(raw: string): ContentLine[] {
  const out: ContentLine[] = [];
  const rows = raw.split('\n');
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!.endsWith('\r') ? rows[i]!.slice(0, -1) : rows[i]!;
    const text = row.trim();
    if (text === '' || text.startsWith('#')) continue;
    out.push({ n: i + 1, indent: /^[ \t]*/.exec(row)![0].length, text });
  }
  return out;
}

const isSeqItem = (text: string): boolean => /^-(?:\s|$)/.test(text);
// A mapping key as the entry writes one: a plain word or a quoted string, then `: `.
const KEY_TEXT = /^(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*'):(?:\s|$)/;

// The top-level sequence's items, or null when the root is not a plain sequence (the
// parsed value decides the file's shape; this only locates the lines).
function blocksOf(raw: string): Block[] | null {
  const lines = contentLines(raw);
  if (lines.length === 0) return [];
  const root = lines[0]!.indent;
  if (!isSeqItem(lines[0]!.text)) return null;
  const spans: Array<{ start: number; end: number; lines: ContentLine[] }> = [];
  for (const line of lines) {
    if (line.indent === root && isSeqItem(line.text)) {
      spans.push({ start: line.n, end: line.n, lines: [line] });
      continue;
    }
    if (line.indent <= root) return null;
    const last = spans[spans.length - 1]!;
    last.end = line.n;
    last.lines.push(line);
  }
  return spans.map((span) => describeBlock(root, span.start, span.end, span.lines));
}

function describeBlock(indent: number, start: number, end: number, lines: ContentLine[]): Block {
  const blank: Block = { start, end, indent, keyIndent: null, spliceable: false };
  const first = lines[0]!;
  const afterDash = first.text.slice(1);
  const body = afterDash.trimStart();
  const rest = lines.slice(1);
  if (body === '') {
    // A dash alone: its keys stand at the indent of the lines under it.
    if (rest.length === 0) return blank;
    const keyIndent = rest[0]!.indent;
    const keys = rest.filter((l) => l.indent === keyIndent);
    const ok = keys.every((l) => KEY_TEXT.test(l.text)) && rest.every((l) => l.indent >= keyIndent);
    return { start, end, indent, keyIndent: ok ? keyIndent : null, spliceable: ok };
  }
  if (body.startsWith('{') || body.startsWith('[') || isSeqItem(body) || !KEY_TEXT.test(body)) return blank;
  // An inline mapping: the first key stands just after the dash, the rest below it.
  const keyIndent = indent + 1 + (afterDash.length - body.length);
  const ok = rest.every((l) => l.indent >= keyIndent && (l.indent !== keyIndent || KEY_TEXT.test(l.text)));
  return { start, end, indent, keyIndent, spliceable: ok };
}

// The line a key stands on inside one block, or undefined when the block does not hold
// it. Only the entry's own key column is read, so a key of the same name under `args:`
// does not answer for it.
function keyLine(raw: string, block: Block | null, key: string): number | undefined {
  if (!block || block.keyIndent === null) return undefined;
  const rows = raw.split('\n');
  for (let i = block.start - 1; i < block.end; i++) {
    const row = rows[i]!.endsWith('\r') ? rows[i]!.slice(0, -1) : rows[i]!;
    const lead = /^[ \t]*/.exec(row)![0].length;
    let rest = row.slice(lead);
    let indent = lead;
    if (i === block.start - 1 && isSeqItem(rest)) {
      const afterDash = rest.slice(1);
      const body = afterDash.trimStart();
      rest = body;
      if (rest === '') continue;
      indent = lead + 1 + (afterDash.length - body.length);
    }
    if (indent !== block.keyIndent) continue;
    const at = /^([A-Za-z0-9_-]+):(?:\s|$)/.exec(rest);
    if (at && at[1] === key) return i + 1;
  }
  return undefined;
}

const KINDS = ['cron', 'at', 'every'] as const;

interface KindLine {
  kind: 'cron' | 'at' | 'every';
  line: string;
}

// The one kind an entry names, or null when it names none or more than one.
function kindOfEntry(entry: Pick<ScheduleEntry, 'cron' | 'at' | 'every'>): KindLine | null {
  const present = KINDS.filter((k) => typeof entry[k] === 'string' && entry[k] !== '');
  if (present.length !== 1) return null;
  const kind = present[0]!;
  return { kind, line: entry[kind]! };
}

// What identifies an entry on its own — the projection the hash fallback is taken over.
function hashIdentity(entry: EntrySeed): string {
  const k = kindOfEntry(entry);
  const key = JSON.stringify([entry.pipeline ?? '', k?.kind ?? '', k?.line ?? '', entry.timezone ?? '', entry.project ?? '']);
  return `h-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
}

// The same identity read from a named entry, for matching an entry against the file.
function identityKey(entry: EntrySeed): string {
  const k = kindOfEntry(entry);
  const args = entry.args ? Object.entries(entry.args).sort(([a], [b]) => a.localeCompare(b)) : [];
  return JSON.stringify([
    entry.pipeline ?? '',
    k?.kind ?? '',
    k?.line ?? '',
    entry.timezone ?? '',
    entry.project ?? '',
    args,
    entry.catchUp ?? '',
    entry.dryRun === true,
    entry.enabled !== false,
  ]);
}

// One entry of the parsed list, read into the shape with every fault named by its line.
// The same judgments hold for an entry about to be written (`parseFaults`).
function parseEntryItem(
  value: unknown,
  block: Block | null,
  raw: string,
  errors: Array<{ line: number; message: string }>,
): EntrySeed | null {
  const start = block?.start ?? 1;
  const at = (key: string): number => keyLine(raw, block, key) ?? start;
  const before = errors.length;
  const fail = (key: string | null, message: string): void => {
    errors.push({ line: key === null ? start : at(key), message });
  };

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(null, 'an entry must be a mapping of keys');
    return null;
  }
  const r = value as Record<string, unknown>;

  const textField = (key: string): string | undefined => {
    const v = r[key];
    if (v === undefined) return undefined;
    if (typeof v !== 'string' || v.trim() === '') {
      fail(key, `${key} is text`);
      return undefined;
    }
    return v;
  };

  let pipeline: string | undefined;
  if (typeof r.pipeline === 'string' && r.pipeline.trim() !== '') pipeline = r.pipeline;
  else fail('pipeline', 'an entry needs a pipeline name');

  const id = typeof r.id === 'string' && r.id !== '' ? r.id : undefined;
  if (r.id !== undefined && (typeof r.id !== 'string' || r.id === '')) fail('id', 'the id is a name — letters, digits and - only');

  const kinds: Array<{ key: (typeof KINDS)[number]; line: number; text: string }> = [];
  for (const key of KINDS) {
    const v = r[key];
    if (v === undefined) continue;
    if (typeof v !== 'string' || v.trim() === '') {
      fail(key, `${key} is text`);
      continue;
    }
    kinds.push({ key, line: at(key), text: v });
  }
  const named = pipeline ?? 'an entry';
  if (kinds.length === 0) {
    fail(null, `entry «${named}» names no kind — write one of cron, at or every`);
  } else if (kinds.length > 1) {
    const last = kinds.reduce((a, b) => (b.line > a.line ? b : a));
    const names = kinds.map((k) => k.key).join(' and ');
    errors.push({ line: last.line, message: `entry «${named}» names more than one kind — ${names}; an entry is exactly one of cron, at or every` });
  }

  const timezone = textField('timezone');
  const project = textField('project');

  let args: Record<string, string> | undefined;
  if (r.args !== undefined) {
    if (!r.args || typeof r.args !== 'object' || Array.isArray(r.args)) {
      fail('args', 'args is a mapping of argument names to literal text');
    } else {
      const read: Record<string, string> = {};
      for (const [name, v] of Object.entries(r.args as Record<string, unknown>)) {
        if (name.trim() === '') {
          fail('args', 'an argument name is empty');
          continue;
        }
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') read[name] = String(v);
        else fail('args', `args.${name} is literal text`);
      }
      args = read;
    }
  }

  let catchUp: 'once' | undefined;
  if (r.catchUp !== undefined) {
    if (r.catchUp === 'once') catchUp = 'once';
    else fail('catchUp', 'catchUp is once or absent');
  }

  let dryRun: true | undefined;
  if (r.dryRun !== undefined) {
    if (typeof r.dryRun !== 'boolean') fail('dryRun', 'dryRun is true or absent');
    else if (r.dryRun) dryRun = true;
  }

  let enabled: boolean | undefined;
  if (r.enabled !== undefined) {
    if (typeof r.enabled !== 'boolean') fail('enabled', 'enabled is true or false');
    else enabled = r.enabled;
  }

  if (errors.length > before || pipeline === undefined) return null;

  const entry: EntrySeed = { pipeline };
  if (id !== undefined) entry.id = id;
  const kind = kinds[0]!;
  entry[kind.key] = kind.text;
  if (timezone !== undefined) entry.timezone = timezone;
  if (project !== undefined) entry.project = project;
  if (args !== undefined) entry.args = args;
  if (catchUp !== undefined) entry.catchUp = catchUp;
  if (dryRun !== undefined) entry.dryRun = dryRun;
  if (enabled !== undefined) entry.enabled = enabled;
  return entry;
}

// The faults an entry carries as a write would read it: the same judgments a read makes,
// so an entry that would not read back is never written. `args` is held to text on both
// sides — the reader would take a bare number for text, the writer would not survive it.
function parseFaults(entry: ScheduleEntry): string[] {
  const errors: Array<{ line: number; message: string }> = [];
  const raw: Record<string, unknown> = { ...entry };
  delete raw.origin;
  delete raw.id;
  parseEntryItem(raw, null, '', errors);
  const faults = new Set(errors.map((e) => e.message));
  if (entry.args !== undefined && entry.args !== null && typeof entry.args === 'object' && !Array.isArray(entry.args)) {
    for (const [name, value] of Object.entries(entry.args as Record<string, unknown>)) {
      if (typeof name !== 'string' || name.trim() === '') faults.add('an argument name is empty');
      if (typeof value !== 'string') faults.add(`args.${name} is literal text`);
    }
  }
  return [...faults];
}

// The longest an entry id may be: the grammar's letters, digits and `-`, a name a person
// types — never a pasted paragraph parked in their config or their file.
export const ENTRY_ID_MAX = 64;

// An id shown in a refusal, clipped so a pasted paragraph is not echoed whole.
const shownId = (id: string): string => (id.length > 40 ? `${id.slice(0, 40)}…` : id);

// Why an id is not an entry id, or null when it is one: the grammar (`AGENT_NAME`) and the
// length cap, one rule for the add, the file read and the pause/resume verbs.
export function entryIdFault(id: unknown): string | null {
  if (typeof id !== 'string') return `the id «${String(id)}» is not an id — letters, digits and - only`;
  if (id.length > ENTRY_ID_MAX) return `the id «${shownId(id)}» is too long — ${id.length} characters, at most ${ENTRY_ID_MAX}`;
  if (!AGENT_NAME.test(id)) return `the id «${shownId(id)}» is not an id — letters, digits and - only`;
  return null;
}

const idFault = (id: unknown): string | null => entryIdFault(id);

// The `id:` lines written into the entries that lack one, in one pass over the text:
// the entry's first line becomes `- id: <uuid>` and the text it carried moves to the
// next line at the entry's key column; a bare dash gets the `id:` line under it.
// Comments and unknown keys are untouched. Only a `spliceable` block is passed in, and
// the caller verifies the result before it writes.
function insertIds(raw: string, inserts: Array<{ block: Block; id: string }>): string {
  const rows = raw.split('\n');
  const ordered = [...inserts].sort((a, b) => b.block.start - a.block.start);
  for (const { block, id } of ordered) {
    const idx = block.start - 1;
    const original = rows[idx] ?? '';
    const cr = original.endsWith('\r') ? '\r' : '';
    const row = cr === '' ? original : original.slice(0, -1);
    const pad = ' '.repeat(block.keyIndent!);
    const body = row.slice(block.indent + 1).trimStart();
    if (body === '') {
      rows.splice(idx + 1, 0, `${pad}id: ${id}${cr}`);
      continue;
    }
    // The `id:` key stands at the entry's own key column, however wide the gap after its dash.
    rows[idx] = `${' '.repeat(block.indent)}-${' '.repeat(block.keyIndent! - block.indent - 1)}id: ${id}${cr}`;
    rows.splice(idx + 1, 0, `${pad}${body}${cr}`);
  }
  return rows.join('\n');
}

// The text with the entry at `block` taken out: its lines go, every other line stays.
function spliceOut(raw: string, block: Block): string {
  const rows = raw.split('\n');
  rows.splice(block.start - 1, block.end - block.start + 1);
  return rows.join('\n');
}

// The entries as the file reads them, with an `id:` added where one was inserted, must
// equal what the text holds: same length, same items, nothing else moved.
function insertedReadBack(next: string, before: readonly unknown[], inserted: ReadonlyArray<{ index: number; id: string }>): boolean {
  const parsed = parseYaml(next);
  if (!parsed.ok || !Array.isArray(parsed.value)) return false;
  if (parsed.value.length !== before.length) return false;
  const byIndex = new Map(inserted.map((i) => [i.index, i.id]));
  for (let i = 0; i < before.length; i++) {
    const id = byIndex.get(i);
    const expected = id === undefined ? before[i] : { ...(before[i] as Record<string, unknown>), id };
    if (!same(parsed.value[i], expected)) return false;
  }
  return true;
}

// Where a readable entry sits in the file: its index in the parsed list and its block.
interface Span {
  id: string;
  index: number;
  block: Block | null;
}

interface PersonRead {
  file: ScheduleFile;
  unreadable: boolean;
  // The text as read (null when the file is absent), the parsed list, where each
  // readable entry sits in it, and whether the file is a block sequence at all.
  raw: string | null;
  items: unknown[] | null;
  spans: Span[];
  blockStyle: boolean;
}

// One read of the file at `file`, with the uuids written back for entries that lack an
// id (and the hash fallback when the write does not go through). A read whose write-back
// lands reads the text again, so the raw text, the parsed items and the spans a caller
// splices against all carry the ids the file now holds. `depth` bounds that re-read.
function readPersonFileAt(file: string, depth = 0): PersonRead {
  const errors: Array<{ line: number; message: string }> = [];
  const empty: PersonRead = { file: { path: file, entries: [], errors }, unreadable: false, raw: null, items: null, spans: [], blockStyle: true };
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return empty;
    errors.push({ line: 1, message: `the file cannot be read (${code ?? 'error'})` });
    return { ...empty, file: { path: file, entries: [], errors }, unreadable: true };
  }

  const parsed = parseYaml(raw);
  if (!parsed.ok) {
    const m = /^line (\d+): ([\s\S]*)$/.exec(parsed.error);
    errors.push(m ? { line: Number(m[1]), message: m[2]! } : { line: 1, message: parsed.error });
    return { ...empty, file: { path: file, entries: [], errors }, raw, unreadable: true };
  }
  if (parsed.value === null) {
    return { file: { path: file, entries: [], errors: [] }, unreadable: false, raw, items: [], spans: [], blockStyle: blocksOf(raw) !== null };
  }
  if (!Array.isArray(parsed.value)) {
    errors.push({ line: 1, message: 'the schedule file is not a list of entries' });
    return { ...empty, file: { path: file, entries: [], errors }, raw, unreadable: true };
  }

  const blocks = blocksOf(raw);
  const blockList = blocks ?? [];
  const parsedItems: Array<{ seed: EntrySeed; block: Block | null; index: number }> = [];
  for (let i = 0; i < parsed.value.length; i++) {
    const block = blockList[i] ?? null;
    const seed = parseEntryItem(parsed.value[i], block, raw, errors);
    if (seed !== null) parsedItems.push({ seed, block, index: i });
  }

  // The ids a file names itself: the `NAME` grammar, once each.
  const used = new Map<string, number>();
  const identified: Array<{ seed: EntrySeed; block: Block | null; index: number }> = [];
  for (const item of parsedItems) {
    const { seed, block } = item;
    if (seed.id === undefined) {
      identified.push(item);
      continue;
    }
    const line = keyLine(raw, block, 'id') ?? block?.start ?? 1;
    const idFaultText = entryIdFault(seed.id);
    if (idFaultText !== null) {
      errors.push({ line, message: idFaultText });
      continue;
    }
    const first = used.get(seed.id);
    if (first !== undefined) {
      errors.push({ line, message: `the id «${seed.id}» is already used at line ${first}` });
      continue;
    }
    used.set(seed.id, line);
    identified.push(item);
  }

  // An entry with no id gets a uuid, written once into the file. The write lands only
  // when the very text it was built on is still there (a concurrent writer wins and the
  // next read mints again) and when the result reads back as the same list with the new
  // `id:` lines added. A block that cannot take an `id:` at its head, and every entry
  // when the write does not go through, is named by the hash of its identity.
  const missing = identified.filter((item) => item.seed.id === undefined);
  const minted = new Map<(typeof missing)[number], string>();
  for (const item of missing) minted.set(item, crypto.randomUUID());
  const inserts = missing
    .filter((item) => item.block?.spliceable === true)
    .map((item) => ({ item, block: item.block!, id: minted.get(item)!, index: item.index }));
  const landed = new Map<(typeof missing)[number], string>();
  // A write is always followed by a re-read, so the text, the items and the spans this
  // read answers with all carry the ids the file now holds.
  if (inserts.length > 0 && depth < WRITE_BACK_READS_MAX) {
    try {
      if (fs.readFileSync(file, 'utf8') === raw) {
        const next = insertIds(raw, inserts.map(({ block, id }) => ({ block, id })));
        if (insertedReadBack(next, parsed.value, inserts)) {
          writePrivate(file, next);
          for (const insert of inserts) landed.set(insert.item, insert.id);
          return readPersonFileAt(file, depth + 1);
        }
      }
    } catch {
      // The write does not go through: every entry without an id takes its hash below.
    }
  }

  const entries: ScheduleEntry[] = [];
  const spans: Span[] = [];
  for (const item of identified) {
    const id = item.seed.id ?? landed.get(item) ?? hashIdentity(item.seed);
    entries.push({ id, ...item.seed, origin: { kind: 'person' as const, path: file } });
    spans.push({ id, index: item.index, block: item.block });
  }
  return { file: { path: file, entries, errors }, unreadable: false, raw, items: parsed.value, spans, blockStyle: blocks !== null };
}

// The person's entries, every fault named, and whether the file could be read at all. An
// entry the file itself turns off carries `off: 'file'`; the person's own pause is the
// caller's to lay on (`schedules.disabled`).
export function readScheduleFiles(): {
  entries: ScheduleEntryRow[];
  errors: Array<{ path: string; message: string }>;
  unreadable: boolean;
} {
  const read = readPersonFileAt(schedulesFilePath());
  const entries: ScheduleEntryRow[] = read.file.entries.map((e) => (e.enabled === false ? { ...e, off: 'file' as const } : e));
  return {
    entries,
    errors: read.file.errors.map((e) => ({ path: read.file.path, message: `line ${e.line}: ${e.message}` })),
    unreadable: read.unreadable,
  };
}

// The id an entry is known by in the file at `path`: the `id:` it writes, else a uuid
// written once into the file on this read, else — when the file cannot be written, or
// holds no such entry — the hash of what identifies it.
export function entryIdOf(entry: EntrySeed, path: string): string {
  if (typeof entry.id === 'string' && entry.id !== '') {
    return entryIdFault(entry.id) === null ? entry.id : hashIdentity(entry);
  }
  const want = identityKey(entry);
  const read = readPersonFileAt(path);
  const found = read.file.entries.find((e) => identityKey(e) === want);
  return found?.id ?? hashIdentity(entry);
}

// A scalar as the file writes it: quoted when the plain form would read back as another
// value, carry a character the reader treats as structure or as whitespace, or not read
// at all. `JSON.stringify` escapes every control character the reader unescapes.
function scalar(text: string): string {
  if (text === '' || /^\s|\s$/.test(text) || /[\x00-\x1f\x7f]/.test(text)) return JSON.stringify(text);
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(text)) return JSON.stringify(text);
  if (text.includes(': ') || text.includes(' #')) return JSON.stringify(text);
  if (/^(?:true|false|null|~)$/.test(text)) return JSON.stringify(text);
  if (/^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(text)) return JSON.stringify(text);
  return text;
}

// An entry as the file's own keys, without the origin — what a read of it must give back.
function plainEntry(entry: ScheduleEntry): Record<string, unknown> {
  const out: Record<string, unknown> = { id: entry.id, pipeline: entry.pipeline };
  if (entry.project !== undefined) out.project = entry.project;
  if (entry.timezone !== undefined) out.timezone = entry.timezone;
  if (entry.cron !== undefined) out.cron = entry.cron;
  if (entry.at !== undefined) out.at = entry.at;
  if (entry.every !== undefined) out.every = entry.every;
  if (entry.args && Object.keys(entry.args).length > 0) out.args = entry.args;
  if (entry.catchUp !== undefined) out.catchUp = entry.catchUp;
  if (entry.dryRun === true) out.dryRun = true;
  if (entry.enabled !== undefined) out.enabled = entry.enabled;
  return out;
}

// The entries as the file's text: one block sequence, the keys in the file's own order.
function stringifyEntries(entries: readonly ScheduleEntry[]): string {
  const out: string[] = [];
  for (const e of entries) {
    const lines: string[] = [];
    lines.push(`id: ${scalar(e.id)}`);
    lines.push(`pipeline: ${scalar(e.pipeline)}`);
    if (e.project !== undefined) lines.push(`project: ${scalar(e.project)}`);
    if (e.timezone !== undefined) lines.push(`timezone: ${scalar(e.timezone)}`);
    if (e.cron !== undefined) lines.push(`cron: ${scalar(e.cron)}`);
    if (e.at !== undefined) lines.push(`at: ${scalar(e.at)}`);
    if (e.every !== undefined) lines.push(`every: ${scalar(e.every)}`);
    if (e.args && Object.keys(e.args).length > 0) {
      lines.push('args:');
      for (const [name, value] of Object.entries(e.args)) lines.push(`  ${scalar(String(name))}: ${scalar(String(value))}`);
    }
    if (e.catchUp !== undefined) lines.push(`catchUp: ${e.catchUp}`);
    if (e.dryRun === true) lines.push('dryRun: true');
    if (e.enabled !== undefined) lines.push(`enabled: ${e.enabled ? 'true' : 'false'}`);
    out.push(`- ${lines[0]}`);
    for (const line of lines.slice(1)) out.push(`  ${line}`);
  }
  return out.length === 0 ? '' : `${out.join('\n')}\n`;
}

// The person's entries written whole: 0600, atomic, parents made. Every entry is checked
// as a read would check it, and an entry that would not read back refuses the write.
export function writePersonEntries(entries: readonly ScheduleEntry[]): void {
  const faults: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const bad = idFault(entry.id);
    if (bad !== null) faults.push(bad);
    else if (seen.has(entry.id)) faults.push(`the id «${entry.id}» is used twice`);
    else seen.add(entry.id);
    faults.push(...parseFaults(entry));
  }
  if (faults.length > 0) throw new Error(`writePersonEntries: ${faults.join('; ')} — nothing is written`);
  writePrivate(schedulesFilePath(), stringifyEntries(entries));
}

// One entry added at the end of the person's file, as a block appended to the text: the
// comments, unknown keys and entries beside it stay as they are. A file that cannot be
// read is not written, and the result must read back as the list as it stood plus the entry.
export function appendPersonEntry(entry: ScheduleEntry): void {
  const file = schedulesFilePath();
  const read = readPersonFileAt(file);
  if (read.unreadable) throw new Error(`the schedule file ${file} cannot be read — nothing is written`);
  const faults: string[] = [];
  const bad = idFault(entry.id);
  if (bad !== null) faults.push(bad);
  else if (read.file.entries.some((e) => e.id === entry.id)) faults.push(`a schedule entry with the id «${entry.id}» is already in ${file}`);
  faults.push(...parseFaults(entry));
  if (faults.length > 0) throw new Error(`${faults.join('; ')} — nothing is written`);
  if (!read.blockStyle) throw new Error(`the schedule file ${file} is not a block list of entries — edit it by hand`);

  const raw = read.raw ?? '';
  // A file written with CRLF line ends keeps them: the new block takes the file's own.
  const crlf = raw.includes('\r\n');
  const block = stringifyEntries([entry]);
  const text = crlf ? block.replaceAll('\n', '\r\n') : block;
  const nl = crlf ? '\r\n' : '\n';
  const next = raw === '' || raw.endsWith('\n') ? raw + text : `${raw}${nl}${text}`;
  const before = read.items ?? [];
  const parsed = parseYaml(next);
  const value = parsed.ok && Array.isArray(parsed.value) ? parsed.value : null;
  const ok = value !== null && value.length === before.length + 1
    && before.every((item, i) => same(value[i], item))
    && same(value[before.length], plainEntry(entry));
  if (!ok) throw new Error(`the new entry did not read back from ${file} — nothing is written`);
  writePrivate(file, next);
}

// One entry taken out of the person's file by its id, as its lines cut from the text:
// the comments, unknown keys and other entries stay as they are, a faulty entry included.
export function removePersonEntry(id: string): { ok: true } | { refused: string } {
  const file = schedulesFilePath();
  const read = readPersonFileAt(file);
  if (read.unreadable) return { refused: `the schedule file ${file} cannot be read — nothing is written` };
  const span = read.spans.find((s) => s.id === id);
  if (!span) return { refused: `no schedule entry has the id «${id}»` };
  if (!span.block) return { refused: `the entry «${id}» is not a block entry in ${file} — edit it by hand` };
  const before = read.items ?? [];
  const next = spliceOut(read.raw ?? '', span.block);
  const rest = before.filter((_, i) => i !== span.index);
  // An emptied document (or one left with comments only) parses to null: no entries.
  const parsed = parseYaml(next);
  const value = parsed.ok ? (parsed.value === null ? [] : parsed.value) : null;
  const ok = Array.isArray(value)
    && value.length === rest.length
    && value.every((item, i) => same(item, rest[i]));
  if (!ok) return { refused: `removing «${id}» from ${file} did not read back — nothing is written` };
  try {
    writePrivate(file, next);
  } catch (e) {
    return { refused: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

// One state entry as the file holds it: `nextAt` absent reads as null (nothing planned
// yet), a value of the wrong sort makes the state unreadable.
function stateOf(v: unknown): EntryState | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (r.nextAt !== undefined && r.nextAt !== null && typeof r.nextAt !== 'string') return null;
  if (r.anchorAt !== undefined && typeof r.anchorAt !== 'string') return null;
  if (r.spent !== undefined && typeof r.spent !== 'boolean') return null;
  if (r.pausedAt !== undefined && typeof r.pausedAt !== 'string') return null;
  const state: EntryState = { nextAt: typeof r.nextAt === 'string' ? r.nextAt : null };
  if (r.anchorAt !== undefined) state.anchorAt = r.anchorAt;
  if (r.spent !== undefined) state.spent = r.spent;
  if (r.pausedAt !== undefined) state.pausedAt = r.pausedAt;
  return state;
}

// The daemon's per-entry state by id; a state file that cannot be read is never an empty
// one, so a tick can stay silent rather than re-anchor every `every` entry.
export function readScheduleState(): { states: Record<string, EntryState>; unreadable: boolean } {
  let raw: string;
  try {
    raw = fs.readFileSync(scheduleStatePath(), 'utf8');
  } catch (e) {
    return { states: {}, unreadable: (e as NodeJS.ErrnoException).code !== 'ENOENT' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { states: {}, unreadable: true };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { states: {}, unreadable: true };
  const pairs: Array<[string, EntryState]> = [];
  for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
    const state = stateOf(value);
    if (state === null) return { states: {}, unreadable: true };
    pairs.push([id, state]);
  }
  return { states: Object.fromEntries(pairs), unreadable: false };
}

// The state written whole: 0600, atomic, parents made.
export function writeScheduleState(next: Record<string, EntryState>): void {
  writePrivate(scheduleStatePath(), `${JSON.stringify(next, null, 2)}\n`);
}
