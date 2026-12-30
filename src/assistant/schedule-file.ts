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
// first read (the text around it — comments, unknown keys — is kept). A file the host
// cannot write names the entry by a hash of what identifies it (pipeline, kind, line,
// timezone, project) instead: a fallback, since editing the line changes the id that the
// person's own pause state (`schedules.disabled`) names.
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
}

// An entry as the file holds it: the `id:` may be absent, and there is no origin to carry.
export type EntrySeed = Omit<ScheduleEntry, 'id' | 'origin'> & { id?: string };

// The person's own schedule file: one file, no project-level one. Resolved on every call
// — an import-time path would pin a test's temp dir or the person's own state.
export function schedulesFilePath(): string {
  return path.join(hostStateDir(), 'schedules.yaml');
}

// The daemon's per-entry state, beside the claims. Resolved on every call.
const stateFilePath = (): string => path.join(hostStateDir(), 'pipelines', 'schedules-state.json');

// A private file written whole: a temp beside it, renamed over it.
function writePrivate(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}

// One entry's span in the file's text: the 1-based line of its `- `, the last line that
// belongs to it, and the indent its keys stand at.
interface Block {
  start: number;
  end: number;
  indent: number;
  contentIndent: number;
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

// The top-level sequence's items, or null when the root is not a plain sequence (the
// parsed value decides the file's shape; this only locates the lines).
function blocksOf(raw: string): Block[] | null {
  const lines = contentLines(raw);
  if (lines.length === 0) return [];
  const root = lines[0]!.indent;
  if (!isSeqItem(lines[0]!.text)) return null;
  const blocks: Block[] = [];
  for (const line of lines) {
    if (line.indent === root && isSeqItem(line.text)) {
      const afterDash = line.text.slice(1);
      const body = afterDash.trimStart();
      const contentIndent = root + 1 + (afterDash.length - body.length);
      blocks.push({ start: line.n, end: line.n, indent: root, contentIndent });
      continue;
    }
    if (line.indent <= root) return null;
    blocks[blocks.length - 1]!.end = line.n;
  }
  return blocks;
}

// The line a key stands on inside one block, or undefined when the block does not hold
// it. Only the entry's own key indent is read, so a key of the same name under `args:`
// does not answer for it.
function keyLine(raw: string, block: Block | null, key: string): number | undefined {
  if (!block) return undefined;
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
      indent = lead + 1 + (afterDash.length - body.length);
    }
    if (indent !== block.contentIndent) continue;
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

// The `id:` lines written into the entries that lack one, in one pass over the text:
// the entry's first line becomes `- id: <uuid>` and the text it carried moves to the
// next line at the entry's key indent. Comments and unknown keys are untouched.
function insertIds(raw: string, inserts: Array<{ block: Block; id: string }>): string {
  const rows = raw.split('\n');
  const ordered = [...inserts].sort((a, b) => b.block.start - a.block.start);
  for (const { block, id } of ordered) {
    const idx = block.start - 1;
    const original = rows[idx] ?? '';
    const cr = original.endsWith('\r') ? '\r' : '';
    const row = cr === '' ? original : original.slice(0, -1);
    const pad = ' '.repeat(block.contentIndent);
    const afterDash = row.slice(block.indent + 1);
    const body = afterDash.trimStart();
    if (body === '') {
      rows.splice(idx + 1, 0, `${pad}id: ${id}${cr}`);
      continue;
    }
    rows[idx] = `${' '.repeat(block.indent)}- id: ${id}${cr}`;
    rows.splice(idx + 1, 0, `${pad}${body}${cr}`);
  }
  return rows.join('\n');
}

interface PersonRead {
  file: ScheduleFile;
  unreadable: boolean;
}

// One read of the file at `file`, with the uuids written back for entries that lack an
// id (and the hash fallback when the write does not go through).
function readPersonFileAt(file: string): PersonRead {
  const errors: Array<{ line: number; message: string }> = [];
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { file: { path: file, entries: [], errors: [] }, unreadable: false };
    return {
      file: { path: file, entries: [], errors: [{ line: 1, message: `the file cannot be read (${code ?? 'error'})` }] },
      unreadable: true,
    };
  }

  const parsed = parseYaml(raw);
  if (!parsed.ok) {
    const m = /^line (\d+): ([\s\S]*)$/.exec(parsed.error);
    const error = m ? { line: Number(m[1]), message: m[2]! } : { line: 1, message: parsed.error };
    return { file: { path: file, entries: [], errors: [error] }, unreadable: true };
  }
  if (parsed.value === null) return { file: { path: file, entries: [], errors: [] }, unreadable: false };
  if (!Array.isArray(parsed.value)) {
    return {
      file: { path: file, entries: [], errors: [{ line: 1, message: 'the schedule file is not a list of entries' }] },
      unreadable: true,
    };
  }

  const blocks = blocksOf(raw) ?? [];
  const parsedItems: Array<{ seed: EntrySeed; block: Block | null }> = [];
  for (let i = 0; i < parsed.value.length; i++) {
    const block = blocks[i] ?? null;
    const seed = parseEntryItem(parsed.value[i], block, raw, errors);
    if (seed !== null) parsedItems.push({ seed, block });
  }

  // The ids a file names itself: the `NAME` grammar, once each.
  const used = new Map<string, number>();
  const identified: Array<{ seed: EntrySeed; block: Block | null }> = [];
  for (const item of parsedItems) {
    const { seed, block } = item;
    if (seed.id === undefined) {
      identified.push(item);
      continue;
    }
    const line = keyLine(raw, block, 'id') ?? block?.start ?? 1;
    if (!AGENT_NAME.test(seed.id)) {
      errors.push({ line, message: `the id «${seed.id}» is not an id — letters, digits and - only` });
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

  // An entry with no id gets a uuid, written once into the file; a file the host cannot
  // write leaves the entry named by the hash of its identity.
  const missing = identified.filter((item) => item.seed.id === undefined);
  let written = false;
  const minted = new Map<EntrySeed, string>();
  if (missing.length > 0) {
    const inserts: Array<{ block: Block; id: string }> = [];
    for (const item of missing) {
      const id = crypto.randomUUID();
      minted.set(item.seed, id);
      if (item.block) inserts.push({ block: item.block, id });
    }
    if (inserts.length === missing.length) {
      try {
        writePrivate(file, insertIds(raw, inserts));
        written = true;
      } catch {
        written = false;
      }
    }
  }

  const entries: ScheduleEntry[] = identified.map(({ seed }) => {
    const id = seed.id ?? (written ? minted.get(seed)! : hashIdentity(seed));
    return { id, ...seed, origin: { kind: 'person' as const, path: file } };
  });
  return { file: { path: file, entries, errors }, unreadable: false };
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
    return AGENT_NAME.test(entry.id) ? entry.id : hashIdentity(entry);
  }
  const want = identityKey(entry);
  const read = readPersonFileAt(path);
  const found = read.file.entries.find((e) => identityKey(e) === want);
  return found?.id ?? hashIdentity(entry);
}

// A scalar as the file writes it: quoted when the plain form would read back as another
// value or not at all.
function scalar(text: string): string {
  if (text === '' || /^\s|\s$/.test(text)) return JSON.stringify(text);
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(text)) return JSON.stringify(text);
  if (text.includes(': ') || text.includes(' #') || text.includes('\t') || text.includes('\n')) return JSON.stringify(text);
  if (/^(?:true|false|null|~)$/.test(text)) return JSON.stringify(text);
  if (/^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(text)) return JSON.stringify(text);
  return text;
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
      for (const [name, value] of Object.entries(e.args)) lines.push(`  ${scalar(name)}: ${scalar(value)}`);
    }
    if (e.catchUp !== undefined) lines.push(`catchUp: ${e.catchUp}`);
    if (e.dryRun === true) lines.push('dryRun: true');
    if (e.enabled !== undefined) lines.push(`enabled: ${e.enabled ? 'true' : 'false'}`);
    out.push(`- ${lines[0]}`);
    for (const line of lines.slice(1)) out.push(`  ${line}`);
  }
  return out.length === 0 ? '' : `${out.join('\n')}\n`;
}

// The person's entries written whole: 0600, atomic, parents made.
export function writePersonEntries(entries: readonly ScheduleEntry[]): void {
  writePrivate(schedulesFilePath(), stringifyEntries(entries));
}

// One entry added at the end of the person's file. A file that cannot be read is not
// overwritten, and an entry that could not be read back is refused before any write.
export function appendPersonEntry(entry: ScheduleEntry): void {
  const file = schedulesFilePath();
  const read = readPersonFileAt(file);
  if (read.unreadable) throw new Error(`the schedule file ${file} cannot be read — nothing is written`);
  const entries = read.file.entries;
  if (!AGENT_NAME.test(entry.id)) throw new Error(`the id «${entry.id}» is not an id — letters, digits and - only`);
  if (entries.some((e) => e.id === entry.id)) throw new Error(`a schedule entry with the id «${entry.id}» is already in ${file}`);
  if (kindOfEntry(entry) === null) throw new Error('an entry is exactly one of cron, at or every');
  writePrivate(file, stringifyEntries([...entries, { ...entry, origin: { kind: 'person', path: file } }]));
}

// One entry taken out of the person's file by its id.
export function removePersonEntry(id: string): { ok: true } | { refused: string } {
  const file = schedulesFilePath();
  const read = readPersonFileAt(file);
  if (read.unreadable) return { refused: `the schedule file ${file} cannot be read — nothing is written` };
  const entries = read.file.entries;
  const kept = entries.filter((e) => e.id !== id);
  if (kept.length === entries.length) return { refused: `no schedule entry has the id «${id}»` };
  try {
    writePrivate(file, stringifyEntries(kept));
  } catch (e) {
    return { refused: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

function isEntryState(v: unknown): v is EntryState {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  if (!(r.nextAt === null || typeof r.nextAt === 'string')) return false;
  if (r.anchorAt !== undefined && typeof r.anchorAt !== 'string') return false;
  if (r.spent !== undefined && typeof r.spent !== 'boolean') return false;
  return true;
}

// The daemon's per-entry state by id; a state file that cannot be read is never an empty
// one, so a tick can stay silent rather than re-anchor every `every` entry.
export function readScheduleState(): { states: Record<string, EntryState>; unreadable: boolean } {
  let raw: string;
  try {
    raw = fs.readFileSync(stateFilePath(), 'utf8');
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
    if (!isEntryState(value)) return { states: {}, unreadable: true };
    pairs.push([id, value]);
  }
  return { states: Object.fromEntries(pairs), unreadable: false };
}

// The state written whole: 0600, atomic, parents made.
export function writeScheduleState(next: Record<string, EntryState>): void {
  writePrivate(stateFilePath(), `${JSON.stringify(next, null, 2)}\n`);
}
