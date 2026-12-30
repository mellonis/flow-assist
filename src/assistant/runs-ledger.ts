// A pipeline's two records in the daemon's own state: the runs ledger — one append-only
// JSONL per source, a row per run — and the dedupe registry, the claim a launch writes
// BEFORE its first turn so a crash cannot twin it.
//
// A row's verdict is a fact, not a door closing: `outcome` says the run declared its end,
// `stopped` and `cancelled` that it came to rest without a declaration or was given up.
// A run whose process died or was shut down mid-work leaves a row with NO verdict — the
// work is still open, and recovery reads those open rows at start.
//
// Both records live under `<host state>/pipelines/`, resolved on every call (a test's
// state directory is a temp one of its process, and an import-time path would pin the
// person's own). Files are 0600 and directories 0700: a run's summary is model text.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir } from '../config/load.js';
import { CONTEXT_TEXT_MAX } from './screen-context.js';
import { redactSecrets } from './secrets.js';
import type { PipelineSource, RunRow } from '../server/protocol.js';

// What a launch claims before the run starts: the key it was given, the source's own id,
// the session it made, and when. The record is the whole defense against a twin — a
// second launch reads it and refuses — so it lands before any turn can run.
//
// A reservation for an older slot a catch-up run covers names that run through `runKey`
// (its own dedupe key); the run's own record leaves it out. Retention reads it to find the
// run whose verdict closes the guard.
export interface DedupeRecord {
  dedupeKey: string;
  sourceKey: string;
  sessionId: string;
  at: string;
  runKey?: string;
  // The agent file the run works under and the hash the person's record accepted when it
  // claimed the key: recovery re-reads the file and re-installs its block, and a record
  // whose file no longer hashes to this is held out, never auto-run. A claim from before
  // these fields existed names neither — recovery refuses it by name rather than guess.
  agentFile?: string;
  agentHash?: string;
  // The parameter values the door supplied, so a resumed run's instructions read as they
  // did before the crash — the session file keeps no copy of them. Absent for a run
  // launched without any (a schedule, a file with no parameters).
  params?: Record<string, string>;
  // The pipeline the run was launched as, when its door named one — the name the runs
  // are read by, across every lane its doors use. Absent for a launch that names none.
  pipeline?: string;
  // The pickup sweep stamped the claim before it resumed the run: the record says the
  // work was recovered, and the run's own row carries the same stamp.
  recovered?: boolean;
}

export const pipelinesDir = (): string => path.join(hostStateDir(), 'pipelines');
const runsDir = (): string => path.join(pipelinesDir(), 'runs');
export const dedupePath = (): string => path.join(pipelinesDir(), 'dedupe.json');

// The source as its ledger names it: one id per source, whatever kind it is. A schedule's
// is its own id, an event's its plugin and key, a plugin's call its own lane named for
// the plugin, the person's the single `person` lane.
export function sourceKeyOf(source: PipelineSource): string {
  switch (source.kind) {
    case 'person':
      return 'person';
    case 'schedule':
      return `schedule:${source.id}`;
    case 'event':
      return `event:${source.plugin}:${source.key}`;
    case 'plugin':
      return `plugin:${source.plugin}`;
  }
}

// A source id as a file name: readable, and a short hash keeps two ids that sanitise to
// the same words apart.
function fileOf(sourceKey: string): string {
  const readable = sourceKey.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'source';
  const digest = crypto.createHash('sha256').update(sourceKey).digest('hex').slice(0, 8);
  return `${readable}-${digest}.jsonl`;
}
const runsFile = (sourceKey: string): string => path.join(runsDir(), fileOf(sourceKey));

// A private file written whole: a temp beside it, renamed over it.
function writePrivate(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}

const isRecord = (v: unknown): v is DedupeRecord => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return typeof r.dedupeKey === 'string' && typeof r.sourceKey === 'string'
    && typeof r.sessionId === 'string' && typeof r.at === 'string'
    && (r.runKey === undefined || typeof r.runKey === 'string')
    && (r.agentFile === undefined || typeof r.agentFile === 'string')
    && (r.agentHash === undefined || typeof r.agentHash === 'string')
    && (r.recovered === undefined || typeof r.recovered === 'boolean');
};

// The registry as one read found it: its claims, or the fact that it cannot be trusted.
// A registry that cannot be read is NOT an empty one — a launch that cannot read it
// cannot tell a twin from a first run, so it refuses. A missing file is a registry with
// no claims yet, not a failure.
interface DedupeFile {
  unreadable: boolean;
  records: DedupeRecord[];
}

function readDedupeFile(): DedupeFile {
  let raw: string;
  try { raw = fs.readFileSync(dedupePath(), 'utf8'); }
  catch (e) { return { unreadable: (e as NodeJS.ErrnoException).code !== 'ENOENT', records: [] }; }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(isRecord)) return { unreadable: true, records: [] };
    return { unreadable: false, records: parsed };
  } catch { return { unreadable: true, records: [] }; }
}

// Every claim the daemon holds, in the order it made them. The read side shows what it
// could parse; the launch's guard is `seenDedupe`, which also says when the read failed.
export function readDedupe(): DedupeRecord[] {
  return readDedupeFile().records;
}

// The registry as one read found it, for a caller that must tell "no claim" from "cannot
// read" and then ask many keys of the same list: a tick reads it once, never per slot.
export function readDedupeSnapshot(): { unreadable: boolean; records: DedupeRecord[] } {
  return readDedupeFile();
}

// One key in a snapshot, without another read of the file.
export function seenIn(records: readonly DedupeRecord[], sourceKey: string, dedupeKey: string): DedupeRecord | undefined {
  return records.find((r) => r.sourceKey === sourceKey && r.dedupeKey === dedupeKey);
}

// How long a claim lives: a month. The number is a named constant (not a config key)
// because it bounds the registry's growth, not a preference. A claim guarding a run still
// at work is never pruned — its ledger row has no verdict yet, and deleting it would open
// the twin window it closes.
export const DEDUPE_RETENTION_MS = 30 * 24 * 60 * 60_000;

// The claims left after the retention pass, written once when any go. A claim whose run's
// row has rolled out of the ledger's window is past its retention too: the ledger answers
// for a bounded number of runs, and a month-old slot re-run today is not a twin.
export function pruneDedupe(records: readonly DedupeRecord[], nowMs: number): DedupeRecord[] {
  const cutoff = nowMs - DEDUPE_RETENTION_MS;
  const rowsBySource = new Map<string, RunRow[]>();
  const rowsOf = (sourceKey: string): RunRow[] => {
    let rows = rowsBySource.get(sourceKey);
    if (!rows) {
      rows = parseRows(runsFile(sourceKey));
      rowsBySource.set(sourceKey, rows);
    }
    return rows;
  };
  const guardsOpenRun = (record: DedupeRecord): boolean => {
    const runKey = record.runKey ?? record.dedupeKey;
    return rowsOf(record.sourceKey).some((r) => r.dedupeKey === runKey && r.verdict === undefined);
  };
  const kept = records.filter((record) => {
    const at = Date.parse(record.at);
    return !Number.isFinite(at) || at >= cutoff || guardsOpenRun(record);
  });
  if (kept.length === records.length) return [...records];
  writePrivate(dedupePath(), `${JSON.stringify(kept, null, 2)}\n`);
  return kept;
}

// What the registry says about one key: its claim when the file was read, or that the
// file could not be read at all. The two are never the same answer.
export type DedupeLookup =
  | { unreadable: true }
  | { unreadable: false; seen?: DedupeRecord };

export function seenDedupe(sourceKey: string, dedupeKey: string): DedupeLookup {
  const { unreadable, records } = readDedupeFile();
  if (unreadable) return { unreadable: true };
  return { unreadable: false, seen: records.find((r) => r.sourceKey === sourceKey && r.dedupeKey === dedupeKey) };
}

// One claim. A key already held is left as it is: first write wins, as the first launch
// wins the name. The record holds ids and a stamp, never model or person text — redacting
// a key here would part the claim from the key a second launch asks about. A claim is
// written only over a registry that was read: writing over an unreadable file would drop
// the claims it holds, and a twin is exactly what they guard against.
export function recordDedupe(record: DedupeRecord): void {
  recordDedupeMany([record]);
}

// Several claims at once, over ONE read and one write: a catch-up run covers its older
// instants with one pass, not a rewrite per slot. First write wins per key, as one claim's
// write does.
export function recordDedupeMany(claims: readonly DedupeRecord[]): void {
  if (!claims.length) return;
  const { unreadable, records } = readDedupeFile();
  if (unreadable) throw new Error(`the dedupe registry ${dedupePath()} cannot be read`);
  let moved = false;
  for (const claim of claims) {
    if (records.some((r) => r.sourceKey === claim.sourceKey && r.dedupeKey === claim.dedupeKey)) continue;
    records.push(claim);
    moved = true;
  }
  if (moved) writePrivate(dedupePath(), `${JSON.stringify(records, null, 2)}\n`);
}

// A reserved claim names the run that covers it (by that run's dedupe key); once the launch
// answers, the run's session id is stamped over it. Keys the registry does not hold are left
// alone — a claim another process made is never rewritten here.
export function stampDedupeSession(sourceKey: string, dedupeKeys: readonly string[], sessionId: string): void {
  if (!dedupeKeys.length) return;
  const { unreadable, records } = readDedupeFile();
  if (unreadable) throw new Error(`the dedupe registry ${dedupePath()} cannot be read`);
  let moved = false;
  for (const record of records) {
    if (record.sourceKey !== sourceKey || !dedupeKeys.includes(record.dedupeKey)) continue;
    if (record.sessionId === sessionId) continue;
    record.sessionId = sessionId;
    moved = true;
  }
  if (moved) writePrivate(dedupePath(), `${JSON.stringify(records, null, 2)}\n`);
}

// A recovered claim: the pickup sweep stamps it before the drive begins, so the durable
// record says the run was picked up even if the process dies again before its row lands.
// Only the flag moves — the key, the session and the source stay as the launch wrote them.
export function markDedupeRecovered(sourceKey: string, dedupeKey: string): void {
  const { unreadable, records } = readDedupeFile();
  if (unreadable) throw new Error(`the dedupe registry ${dedupePath()} cannot be read`);
  let found = false;
  let moved = false;
  for (const record of records) {
    if (record.sourceKey !== sourceKey || record.dedupeKey !== dedupeKey) continue;
    found = true;
    if (record.recovered === true) continue;
    record.recovered = true;
    moved = true;
  }
  if (!found) throw new Error(`the claim for dedupeKey ${dedupeKey} is gone from the dedupe registry`);
  if (moved) writePrivate(dedupePath(), `${JSON.stringify(records, null, 2)}\n`);
}

// Claims a launch never earned: they go as one write, so the next tick may retry the
// window. The caller passes only claims it has just read as reservations — a key a real
// run holds is not in its list.
export function forgetDedupe(sourceKey: string, dedupeKeys: readonly string[]): void {
  if (!dedupeKeys.length) return;
  const { unreadable, records } = readDedupeFile();
  if (unreadable) throw new Error(`the dedupe registry ${dedupePath()} cannot be read`);
  const kept = records.filter((r) => r.sourceKey !== sourceKey || !dedupeKeys.includes(r.dedupeKey));
  if (kept.length === records.length) return;
  writePrivate(dedupePath(), `${JSON.stringify(kept, null, 2)}\n`);
}

const isRow = (v: unknown): v is RunRow => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return typeof r.sourceKey === 'string' && typeof r.dedupeKey === 'string'
    && typeof r.startedAt === 'string' && Array.isArray(r.deferrals)
    && (r.driver === undefined || r.driver === 'auto' || r.driver === 'person')
    && (r.recovered === undefined || typeof r.recovered === 'boolean')
    && (r.handedBack === undefined || typeof r.handedBack === 'boolean');
};

function parseRows(file: string): RunRow[] {
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const rows: RunRow[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (isRow(parsed)) rows.push(parsed);
    } catch { /* a line cut by a crash is not a row */ }
  }
  return rows;
}

const newestFirst = (a: RunRow, b: RunRow): number => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0);

// The rows of one source's ledger, or of every source when none is named — newest first.
export function readRuns(sourceKey?: string): RunRow[] {
  if (sourceKey !== undefined) return parseRows(runsFile(sourceKey)).sort(newestFirst);
  let names: string[] = [];
  try { names = fs.readdirSync(runsDir()).filter((n) => n.endsWith('.jsonl')); } catch { return []; }
  return names.flatMap((n) => parseRows(path.join(runsDir(), n))).sort(newestFirst);
}

// The rows of one source's ledger in APPEND order — the order `appendRun` writes and trims
// by. A reader asking how far back the kept window reaches must use this order, never the
// start stamps: a long run writes its row near its end with the stamp it launched under,
// so its `startedAt` says nothing about when the row joined the window.
export function readRunsInWriteOrder(sourceKey: string): RunRow[] {
  return parseRows(runsFile(sourceKey));
}

// The newest row a key's ledger holds, BY WRITE ORDER: the ledger is append-only, so the
// last row written for a key is its latest state. A verdict row is written after the
// crash row it closes, so write order — not a timestamp that two rows can share — decides
// which row speaks for the key now.
export function latestRun(sourceKey: string, dedupeKey: string): RunRow | undefined {
  let latest: RunRow | undefined;
  for (const row of parseRows(runsFile(sourceKey))) if (row.dedupeKey === dedupeKey) latest = row;
  return latest;
}

// A deferral's reason is model text: the ledger holds it to the same cap as a fact's,
// after redaction so a cut can never split a secret mark open.
const DEFERRAL_REASON_MAX = CONTEXT_TEXT_MAX;

// One finished run appended, and the source's ledger held to its bound: past `keep` rows
// the oldest go, so the file is a window on the runs, never an unbounded log. The text the
// model and a trigger wrote, and the argument values a launch was given, are redacted
// before they are written; the ids stay as they are — they are the lanes a reader asks by.
// `endedAt` is the row's APPEND MOMENT, not the run's real end: recovery reads it to say
// how far back the kept window reaches, so a stamp near the end would make the window look
// younger than it is and reopen the attestation window non-conservatively.
export function appendRun(row: RunRow, keep: number): void {
  const file = runsFile(row.sourceKey);
  const safe: RunRow = {
    ...row,
    ...(row.summary ? { summary: redactSecrets(row.summary) } : {}),
    ...(row.params
      ? { params: Object.fromEntries(Object.entries(row.params).map(([name, value]) => [name, redactSecrets(value)])) }
      : {}),
    deferrals: row.deferrals.map((d) => ({ ...d, reason: redactSecrets(d.reason).slice(0, DEFERRAL_REASON_MAX) })),
  };
  const existing = parseRows(file);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.appendFileSync(file, `${JSON.stringify(safe)}\n`, { mode: 0o600 });
  const all = [...existing, safe];
  if (all.length > keep) {
    const kept = all.slice(all.length - keep);
    writePrivate(file, kept.map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
}
