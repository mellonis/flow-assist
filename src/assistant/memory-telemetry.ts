// Always-on memory telemetry for the two long-lived processes: the TUI client and the
// brain daemon. Every `SAMPLE_EVERY_MS` a process appends one JSON line to
// `<stateDir>/memory-telemetry.jsonl` — its own heap sizes taken in bytes, plus one
// number per registered gauge (the collections that can grow with a working day). A run
// that ends in a frozen machine leaves its evidence on disk: the Jetsam report says which
// process grew, this record says how fast and what it held.
//
// The heap snapshot is the costly part and is opt-in: with `FLOW_ASSIST_HEAP_SNAPSHOT=1`
// a process whose resident memory crosses a rung of `SNAPSHOT_RUNGS` writes a V8
// `.heapsnapshot` (through `node:v8`, which works in Bun) beside the record. Left on,
// that write runs on the process's own thread and costs it the heap's size in resident
// memory that comes back only with the process — a long-lived client pays it at every
// rung it crosses. So the sample line is what a process keeps by default.
//
// The record is the host's own, beside the settings: nothing is sent anywhere, and a
// process writes only the few hundred bytes a sample line costs.
// `FLOW_ASSIST_MEMORY_TELEMETRY=0` turns the record off for a process (read at install,
// so the process either keeps the record or never pays for it).
//
// `docs/internal/agents/memory-telemetry.md` describes the files and how to read them.

import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';

export const TELEMETRY_FILE = 'memory-telemetry.jsonl';
export const SNAPSHOT_DIR = 'memory-snapshots';
// The variable that arms the heap snapshots: `1` writes one at each rung crossed.
export const SNAPSHOT_ENV = 'FLOW_ASSIST_HEAP_SNAPSHOT';
// How often a process takes a sample. A day is 2880 lines (well inside the file's own
// cap); a leak that grows from 200 MB to 2 GB across twenty minutes shows its slope in
// forty samples.
export const SAMPLE_EVERY_MS = 30_000;
// The rungs a process's resident memory crosses: with the snapshots armed
// (`SNAPSHOT_ENV`), each one crossed writes one heap snapshot, once per process. The
// first rung sits above a healthy start (the TUI rests at a few hundred MB) and below
// the size a snapshot can still be written at: a snapshot doubles the heap it walks, so
// it is taken while there is room to take it.
export const SNAPSHOT_RUNGS: readonly number[] = [1024 ** 3, 2 * 1024 ** 3, 4 * 1024 ** 3];
// A process above this resident size is past the point a snapshot can help: writing one
// would cost memory the machine no longer has.
export const SNAPSHOT_CEILING = 6 * 1024 ** 3;
// The record's own bound. Past the byte cap the oldest lines go; the newest
// `TELEMETRY_KEEP_LINES` stay, which at one sample every 30 s is the last two days.
export const TELEMETRY_MAX_BYTES = 2 * 1024 * 1024;
export const TELEMETRY_KEEP_LINES = 4000;

// What one sample reads of the process's memory (`process.memoryUsage()`'s shape).
export interface MemoryUsageLike {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
}

export interface MemorySample extends MemoryUsageLike {
  at: string;
  role: string;
  pid: number;
  gauges: Record<string, number>;
  snapshot?: string;
  snapshotBytes?: number;
}

// A cheap reading of one collection a holder keeps — the count it holds now. Read at
// every sample, so it must cost nothing: a `size`, a sum over a small map, never a
// serialisation of what the map holds. The gauge holds its owner WEAKLY: a client or a
// door that is gone takes its gauges with it at the next sample, so the telemetry never
// keeps alive what it measures.
interface Gauge { owner: WeakRef<object>; read: (owner: object) => number }
const gauges = new Map<string, Gauge>();

// Registers one gauge on `owner`; the returned function removes it. Names are the
// reading's own: two live holders of the same kind carry an ordinal
// (`brainClient1.rows`), so they never share one reading.
export function telemetryGauge<T extends object>(name: string, owner: T, read: (owner: T) => number): () => void {
  const entry: Gauge = { owner: new WeakRef(owner), read: (o) => read(o as T) };
  gauges.set(name, entry);
  return () => { if (gauges.get(name) === entry) gauges.delete(name); };
}

// Every gauge's reading as of now. A gauge whose owner was collected drops out here; a
// gauge that throws is left out of this sample.
export function telemetryGauges(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, entry] of gauges) {
    const owner = entry.owner.deref();
    if (owner === undefined) { gauges.delete(name); continue; }
    try {
      const v = entry.read(owner);
      if (Number.isFinite(v)) out[name] = Math.round(v);
    } catch { /* a gauge is never fatal */ }
  }
  return out;
}

export interface MemoryTelemetryOptions {
  // What names the process in its lines and in its snapshot files: `tui` or `daemon`.
  role: string;
  // The host's state directory — beside the settings, where the record lives.
  dir: string;
  intervalMs?: number;
  now?: () => number;
  usage?: () => MemoryUsageLike;
  // The snapshot writer; `v8.writeHeapSnapshot` in a process, a stub in a test.
  writeSnapshot?: (file: string) => unknown;
  // Whether a rung crossed writes a heap snapshot: `SNAPSHOT_ENV` in a process, a value
  // of its own in a test. Absent — the record's default, samples only.
  snapshots?: boolean;
  rungs?: readonly number[];
  ceiling?: number;
  // One line when a snapshot is written or fails; the process's own log, never the screen.
  say?: (line: string) => void;
}

export interface MemoryTelemetry {
  // Takes one sample and appends its line; null when the record is off or a sample is
  // already being taken (a sample is synchronous — the snapshot writer included).
  sample(): MemorySample | null;
  stop(): void;
}

const roundMiB = (bytes: number): number => Math.round(bytes / 1048576);

// Drops the oldest lines once the record is past its cap. A record that cannot be
// trimmed is still a record: the failure is swallowed, the samples go on.
function trimRecord(file: string, maxBytes: number = TELEMETRY_MAX_BYTES, keepLines: number = TELEMETRY_KEEP_LINES): void {
  try {
    if (fs.statSync(file).size <= maxBytes) return;
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.length > 0);
    // Written beside and renamed over: the other process appends to the same record, so
    // the file is never left truncated under it.
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, lines.slice(-keepLines).join('\n') + '\n');
    fs.renameSync(temp, file);
  } catch { /* a record that cannot be trimmed is still a record */ }
}

// Installs the record in this process: one sample now (the baseline), then one every
// `intervalMs` on an interval that never holds the process alive. The process records
// its memory and the gauges registered so far; with the snapshots armed
// (`SNAPSHOT_ENV`) it also writes a heap snapshot on each rung crossed.
export function installMemoryTelemetry(opts: MemoryTelemetryOptions): MemoryTelemetry {
  if (process.env.FLOW_ASSIST_MEMORY_TELEMETRY === '0') return { sample: () => null, stop: () => {} };
  const file = path.join(opts.dir, TELEMETRY_FILE);
  const snapDir = path.join(opts.dir, SNAPSHOT_DIR);
  const intervalMs = opts.intervalMs ?? SAMPLE_EVERY_MS;
  const now = opts.now ?? Date.now;
  const usage = opts.usage ?? (() => process.memoryUsage());
  const writeSnapshot = opts.writeSnapshot ?? ((target: string) => v8.writeHeapSnapshot(target));
  const rungs = [...(opts.rungs ?? SNAPSHOT_RUNGS)].sort((a, b) => a - b);
  const ceiling = opts.ceiling ?? SNAPSHOT_CEILING;
  const snapshots = opts.snapshots ?? process.env[SNAPSHOT_ENV] === '1';
  const taken = new Set<number>();
  let busy = false;

  const sample = (): MemorySample | null => {
    if (busy) return null;
    busy = true;
    try {
      const m = usage();
      const out: MemorySample = {
        at: new Date(now()).toISOString(),
        role: opts.role,
        pid: process.pid,
        rss: m.rss,
        heapTotal: m.heapTotal,
        heapUsed: m.heapUsed,
        external: m.external,
        arrayBuffers: m.arrayBuffers,
        gauges: telemetryGauges(),
      };
      // One snapshot per rung crossed, and none past the ceiling: the process that is
      // already too large has no room to walk its heap again.
      if (snapshots && m.rss < ceiling) {
        const rung = rungs.filter((r) => m.rss >= r && !taken.has(r)).pop();
        if (rung !== undefined) {
          for (const r of rungs) if (r <= rung) taken.add(r);
          try {
            fs.mkdirSync(snapDir, { recursive: true });
            const target = path.join(snapDir, `${opts.role}-${process.pid}-${roundMiB(rung)}M.heapsnapshot`);
            writeSnapshot(target);
            let bytes = 0;
            try { bytes = fs.statSync(target).size; } catch { /* nothing on disk to measure */ }
            out.snapshot = target;
            out.snapshotBytes = bytes;
            opts.say?.(`[memory] ${opts.role} ${process.pid}: resident ${roundMiB(m.rss)} MB — heap snapshot written to ${target}`);
          } catch (e) {
            opts.say?.(`[memory] ${opts.role} ${process.pid}: heap snapshot failed: ${(e as Error).message}`);
          }
        }
      }
      try {
        fs.mkdirSync(opts.dir, { recursive: true });
        fs.appendFileSync(file, JSON.stringify(out) + '\n');
        trimRecord(file);
      } catch { /* a record that cannot be written is still a sample */ }
      return out;
    } catch {
      return null;
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(sample, intervalMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  sample();
  return { sample, stop: () => clearInterval(timer) };
}

// The record a state directory holds, oldest first. A line that does not parse is skipped:
// the file is a debugging aid, and a torn line (the process that wrote it did not survive)
// is not an error.
export function readTelemetry(dir: string): MemorySample[] {
  let text = '';
  try { text = fs.readFileSync(path.join(dir, TELEMETRY_FILE), 'utf8'); } catch { return []; }
  const out: MemorySample[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const v = JSON.parse(line) as MemorySample;
      if (v && typeof v === 'object') out.push(v);
    } catch { /* a torn line is skipped */ }
  }
  return out;
}

// The heap snapshots the state directory holds, newest first.
export function telemetrySnapshots(dir: string): string[] {
  const sub = path.join(dir, SNAPSHOT_DIR);
  try {
    return fs.readdirSync(sub)
      .filter((name) => name.endsWith('.heapsnapshot'))
      .map((name) => path.join(sub, name))
      .sort((a, b) => {
        try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs; } catch { return 0; }
      });
  } catch { return []; }
}
