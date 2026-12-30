// The one-time migration out of the old schedules registry.
//
// The registry at `<host state>/pipelines/schedules.json` holds rows that name an agent
// file, a cron line and a zone. Each distinct agent file becomes a generated person-level
// pipeline definition (`<host state>/pipelines/<agent name>.yaml`: the agent, its
// arguments from the rows' parameter names as optional strings, `allow: []`, and the row's
// draftSeed as the definition's `seed`), and each row becomes a schedule entry naming that
// pipeline, keeping its id, project, timezone, parameters and enabled flag and writing
// `catchUp: once` explicitly. The rows' `nextAt` values seed the state file.
//
// A successful pass writes the mark `<host state>/pipelines/schedules-migrated.json`
// (`{ at, entries }`); a pass after the mark does nothing. A registry that cannot be read
// — or a row whose id, agent name or shape refuses by name — returns `{ ok: false }`,
// writes nothing and leaves the mark unwritten: an unreadable file is never an empty one,
// and a person's schedules are never dropped silently.
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir } from '../config/load.js';
import { AGENT_NAME } from './agent-file.js';
import { parseYaml } from './yaml-lite.js';
import {
  entryIdFault,
  readScheduleFiles,
  readScheduleState,
  schedulesFilePath,
  writePersonEntries,
  writeScheduleState,
  type EntryState,
  type ScheduleEntry,
} from './schedule-file.js';
import { personPipelinesDir, writePersonPipeline, type ArgSpec, type PipelineDoc } from './pipeline-defs.js';

// One row as the old registry held it. `project` is optional here: a row without one stays
// without a project.
export interface LegacyScheduleRow {
  id: string;
  line: string;
  tz: string;
  agentFile: string;
  project?: string;
  params?: Record<string, string>;
  draftSeed?: string;
  enabled: boolean;
  nextAt?: string | null;
}

export type MigrateResult =
  | { ok: true; entries: number; definitions: number }
  | { ok: false; message: string };

// The old registry and the once-mark, resolved through `hostStateDir()` on every call so a
// test's temp state directory is the one a read or a write reaches.
export const legacyRegistryPath = (): string => path.join(hostStateDir(), 'pipelines', 'schedules.json');
export const migrationMarkPath = (): string => path.join(hostStateDir(), 'pipelines', 'schedules-migrated.json');

// A private file written whole: a temp beside it, renamed over it, the temp removed when
// the rename does not go through.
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

// The mark is present and reads as one the migration writes: `{ at, entries }`.
export function registryMigrated(): boolean {
  let raw: string;
  try {
    raw = fs.readFileSync(migrationMarkPath(), 'utf8');
  } catch {
    return false;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const mark = parsed as Record<string, unknown>;
    return typeof mark.at === 'string' && typeof mark.entries === 'number';
  } catch {
    return false;
  }
}

// A migration is due when no mark exists and the old registry file is there.
export function registryMigrationDue(): boolean {
  return !registryMigrated() && fs.existsSync(legacyRegistryPath());
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isParamMap = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
  && Object.values(v as Record<string, unknown>).every((x) => typeof x === 'string');

// One row as the registry holds it, or why the row cannot be read.
function rowOf(raw: unknown, index: number): { ok: true; row: LegacyScheduleRow } | { ok: false; message: string } {
  const at = `schedules[${index}]`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: `${at} is not a row` };
  const r = raw as Record<string, unknown>;
  if (!isText(r.id)) return { ok: false, message: `${at} has no id` };
  if (!isText(r.line)) return { ok: false, message: `${at} (${r.id}) has no schedule line` };
  if (!isText(r.tz)) return { ok: false, message: `${at} (${r.id}) has no time zone` };
  if (!isText(r.agentFile)) return { ok: false, message: `${at} (${r.id}) names no agent file` };
  if (typeof r.enabled !== 'boolean') return { ok: false, message: `${at} (${r.id}) enabled is not true or false` };
  if (r.project !== undefined && r.project !== null && typeof r.project !== 'string') return { ok: false, message: `${at} (${r.id}) project is not text` };
  if (r.params !== undefined && !isParamMap(r.params)) return { ok: false, message: `${at} (${r.id}) params is not a map of names and text values` };
  if (r.draftSeed !== undefined && typeof r.draftSeed !== 'string') return { ok: false, message: `${at} (${r.id}) draftSeed is not text` };
  if (r.nextAt !== undefined && r.nextAt !== null && (typeof r.nextAt !== 'string' || Number.isNaN(Date.parse(r.nextAt)))) {
    return { ok: false, message: `${at} (${r.id}) nextAt is not an instant` };
  }
  const project = isText(r.project) ? r.project : undefined;
  return {
    ok: true,
    row: {
      id: r.id,
      line: r.line,
      tz: r.tz,
      agentFile: r.agentFile,
      ...(project !== undefined ? { project } : {}),
      ...(r.params !== undefined ? { params: r.params } : {}),
      ...(r.draftSeed !== undefined ? { draftSeed: r.draftSeed } : {}),
      enabled: r.enabled,
      nextAt: (r.nextAt as string | null | undefined) ?? null,
    },
  };
}

type RegistryRead =
  | { kind: 'absent' }
  | { kind: 'unreadable'; message: string }
  | { kind: 'ok'; rows: LegacyScheduleRow[] };

// The registry read once: a missing file is nothing to migrate; a file that does not parse
// or holds a row the shape cannot read is unreadable, never an empty registry.
function readLegacyRegistry(): RegistryRead {
  let raw: string;
  try {
    raw = fs.readFileSync(legacyRegistryPath(), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' };
    return { kind: 'unreadable', message: `the schedules registry ${legacyRegistryPath()} cannot be read: ${(e as Error).message}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { kind: 'unreadable', message: `the schedules registry ${legacyRegistryPath()} is not JSON: ${(e as Error).message}` };
  }
  // The file holds either the rows themselves or `{ schedules: rows }`.
  const list: unknown = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).schedules)
      ? (parsed as Record<string, unknown>).schedules
      : null;
  if (list === null) return { kind: 'unreadable', message: `the schedules registry ${legacyRegistryPath()} is not a list of schedules` };
  const rows: LegacyScheduleRow[] = [];
  for (let i = 0; i < (list as unknown[]).length; i++) {
    const read = rowOf((list as unknown[])[i], i);
    if (!read.ok) return { kind: 'unreadable', message: `the schedules registry ${legacyRegistryPath()}: ${read.message}` };
    rows.push(read.row);
  }
  return { kind: 'ok', rows };
}

// A schedule entry as the file writes it, from an existing row: the shape's own keys only.
function plainEntry(e: ScheduleEntry): ScheduleEntry {
  return {
    id: e.id,
    pipeline: e.pipeline,
    ...(e.project !== undefined ? { project: e.project } : {}),
    ...(e.timezone !== undefined ? { timezone: e.timezone } : {}),
    ...(e.cron !== undefined ? { cron: e.cron } : {}),
    ...(e.at !== undefined ? { at: e.at } : {}),
    ...(e.every !== undefined ? { every: e.every } : {}),
    ...(e.args !== undefined ? { args: e.args } : {}),
    ...(e.catchUp !== undefined ? { catchUp: e.catchUp } : {}),
    ...(e.dryRun === true ? { dryRun: true as const } : {}),
    ...(e.enabled !== undefined ? { enabled: e.enabled } : {}),
    origin: e.origin,
  };
}

// Two values as the YAML reader reads them: the same keys and values, key order aside.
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

// What the migration writes as a definition's document: the agent, its arguments as
// optional strings, no plugin allowed (`allow: []`) and the row's draftSeed as the seed.
function definitionDoc(agentFile: string, args: Record<string, ArgSpec>, seed: string | undefined): PipelineDoc {
  return {
    agent: agentFile,
    ...(Object.keys(args).length > 0 ? { args } : {}),
    allow: [],
    ...(seed !== undefined ? { seed } : {}),
  };
}

// The definitions the rows generate, one per distinct agent file, in registry order.
function definitionsOf(rows: readonly LegacyScheduleRow[]): Map<string, PipelineDoc> {
  const names = new Map<string, Set<string>>();
  const seeds = new Map<string, string>();
  for (const row of rows) {
    if (!names.has(row.agentFile)) names.set(row.agentFile, new Set());
    for (const key of Object.keys(row.params ?? {})) names.get(row.agentFile)!.add(key);
    if (row.draftSeed !== undefined && !seeds.has(row.agentFile)) seeds.set(row.agentFile, row.draftSeed);
  }
  const out = new Map<string, PipelineDoc>();
  for (const [agentFile, keys] of names) {
    const args: Record<string, ArgSpec> = {};
    for (const key of [...keys].sort()) args[key] = { type: 'string', required: false };
    out.set(agentFile, definitionDoc(agentFile, args, seeds.get(agentFile)));
  }
  return out;
}

// The once-migration: read the old registry once, write one generated definition per
// distinct agent file, one entry per registry row, the rows' `nextAt` into the state file,
// and only then the mark. Any fault above the writes returns `{ ok: false }` with the
// registry and the mark untouched.
export function migrateSchedulesRegistry(now: number): MigrateResult {
  if (registryMigrated()) return { ok: true, entries: 0, definitions: 0 };
  const registry = readLegacyRegistry();
  if (registry.kind === 'absent') return { ok: true, entries: 0, definitions: 0 };
  if (registry.kind === 'unreadable') return { ok: false, message: registry.message };
  const { rows } = registry;

  // Every row is judged before anything is written: an id the entry rule refuses, a
  // repeated id, or an agent file that is not a pipeline name refuses the whole pass.
  const ids = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const idFaultText = entryIdFault(row.id);
    if (idFaultText !== null) return { ok: false, message: `the schedules registry row ${i} (${row.id}): ${idFaultText}` };
    if (ids.has(row.id)) return { ok: false, message: `the schedules registry uses the id «${row.id}» twice` };
    ids.add(row.id);
    if (!AGENT_NAME.test(row.agentFile)) {
      return { ok: false, message: `the schedules registry row ${i} (${row.id}) names an agent file «${row.agentFile}» that is not a pipeline name — letters, digits and - only` };
    }
  }

  const definitions = definitionsOf(rows);
  // A generated definition's file is written only when it is not there; a file already
  // holding something else is the person's own and refuses the pass rather than being
  // overwritten.
  for (const [name, doc] of definitions) {
    const file = path.join(personPipelinesDir(), `${name}.yaml`);
    if (!fs.existsSync(file)) continue;
    let value: unknown;
    try {
      const read = parseYaml(fs.readFileSync(file, 'utf8'));
      if (!read.ok) return { ok: false, message: `the pipeline definition ${file} already exists and cannot be read — the migration leaves it untouched` };
      value = read.value;
    } catch (e) {
      return { ok: false, message: `the pipeline definition ${file} cannot be read: ${(e as Error).message} — the migration leaves it untouched` };
    }
    if (!same(value, doc)) return { ok: false, message: `the generated pipeline definition ${file} already exists and differs — the migration leaves it untouched` };
  }

  const existing = readScheduleFiles();
  if (existing.unreadable) return { ok: false, message: `the schedule file ${schedulesFilePath()} cannot be read — the migration writes nothing` };
  const state = readScheduleState();
  if (state.unreadable) return { ok: false, message: 'the schedules state file cannot be read — the migration writes nothing' };

  const migratedEntries: ScheduleEntry[] = rows.map((row) => ({
    id: row.id,
    pipeline: row.agentFile,
    ...(row.project !== undefined ? { project: row.project } : {}),
    timezone: row.tz,
    cron: row.line,
    ...(row.params !== undefined && Object.keys(row.params).length > 0 ? { args: row.params } : {}),
    catchUp: 'once',
    enabled: row.enabled,
    origin: { kind: 'person' as const, path: schedulesFilePath() },
  }));
  const kept = existing.entries.filter((e) => !ids.has(e.id)).map(plainEntry);
  const nextState: Record<string, EntryState> = { ...state.states };
  for (const row of rows) {
    nextState[row.id] = { ...(nextState[row.id] ?? {}), nextAt: row.nextAt ?? null };
  }

  try {
    for (const [name, doc] of definitions) {
      const file = path.join(personPipelinesDir(), `${name}.yaml`);
      if (!fs.existsSync(file)) writePersonPipeline(name, doc);
    }
    writePersonEntries([...kept, ...migratedEntries]);
    writeScheduleState(nextState);
    writePrivate(migrationMarkPath(), `${JSON.stringify({ at: new Date(now).toISOString(), entries: rows.length }, null, 2)}\n`);
  } catch (e) {
    return { ok: false, message: `the schedule migration could not be written: ${e instanceof Error ? e.message : String(e)}` };
  }
  return { ok: true, entries: rows.length, definitions: definitions.size };
}
