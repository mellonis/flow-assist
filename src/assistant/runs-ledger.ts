// A pipeline's two records in the daemon's own state: the runs ledger — one append-only
// JSONL per source, a row per finished run — and the dedupe registry, the claim a launch
// writes BEFORE its first turn so a crash cannot twin it.
//
// Both live under `<host state>/pipelines/`, resolved on every call (a test's state
// directory is a temp one of its process, and an import-time path would pin the person's
// own). Files are 0600 and directories 0700: a run's summary is model text.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir } from '../config/load.js';
import { redactSecrets } from './secrets.js';
import type { PipelineSource, RunRow } from '../server/protocol.js';

// What a launch claims before the run starts: the key it was given, the source's own id,
// the session it made, and when. The record is the whole defense against a twin — a
// second launch reads it and refuses — so it lands before any turn can run.
export interface DedupeRecord {
  dedupeKey: string;
  sourceKey: string;
  sessionId: string;
  at: string;
}

export const pipelinesDir = (): string => path.join(hostStateDir(), 'pipelines');
const runsDir = (): string => path.join(pipelinesDir(), 'runs');
const dedupePath = (): string => path.join(pipelinesDir(), 'dedupe.json');

// The source as its ledger names it: one id per source, whatever kind it is. A schedule's
// is its own id, an event's its plugin and key, the person's the single `person` lane.
export function sourceKeyOf(source: PipelineSource): string {
  switch (source.kind) {
    case 'person':
      return 'person';
    case 'schedule':
      return `schedule:${source.id}`;
    case 'event':
      return `event:${source.plugin}:${source.key}`;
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

// A private file written whole: a temp beside it, renamed over it. A read that cannot
// parse is not fatal — it is a record to be rewritten by the next write.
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
    && typeof r.sessionId === 'string' && typeof r.at === 'string';
};

function readDedupeFile(): DedupeRecord[] {
  let raw: string;
  try { raw = fs.readFileSync(dedupePath(), 'utf8'); } catch { return []; }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isRecord);
  } catch { return []; }
}

// Every claim the daemon holds, in the order it made them.
export function readDedupe(): DedupeRecord[] {
  return readDedupeFile();
}

// The claim a launch of this source with this key already made, or undefined.
export function seenDedupe(sourceKey: string, dedupeKey: string): DedupeRecord | undefined {
  return readDedupeFile().find((r) => r.sourceKey === sourceKey && r.dedupeKey === dedupeKey);
}

// One claim. A key already held is left as it is: first write wins, as the first launch
// wins the name. The record holds ids and a stamp, never model or person text — redacting
// a key here would part the claim from the key a second launch asks about.
export function recordDedupe(record: DedupeRecord): void {
  const records = readDedupeFile();
  if (records.some((r) => r.sourceKey === record.sourceKey && r.dedupeKey === record.dedupeKey)) return;
  records.push(record);
  writePrivate(dedupePath(), `${JSON.stringify(records, null, 2)}\n`);
}

const isRow = (v: unknown): v is RunRow => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return typeof r.sourceKey === 'string' && typeof r.dedupeKey === 'string'
    && typeof r.startedAt === 'string' && Array.isArray(r.deferrals);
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

// One finished run appended, and the source's ledger held to its bound: past `keep` rows
// the oldest go, so the file is a window on the runs, never an unbounded log. The text the
// model and a trigger wrote is redacted before it is written; the ids stay as they are —
// they are the lanes a reader asks by.
export function appendRun(row: RunRow, keep: number): void {
  const file = runsFile(row.sourceKey);
  const safe: RunRow = {
    ...row,
    ...(row.summary ? { summary: redactSecrets(row.summary) } : {}),
    deferrals: row.deferrals.map((d) => ({ ...d, reason: redactSecrets(d.reason) })),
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
