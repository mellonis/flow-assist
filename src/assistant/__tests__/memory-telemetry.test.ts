// The always-on memory record (`src/assistant/memory-telemetry.ts`): every process writes
// a sample line to its state directory, the gauges a holder registers ride in it, and a
// rung crossed writes a heap snapshot once. The tests drive the sampler with a fake
// `usage` and a fake snapshot writer, so nothing here waits on the clock or on the heap.
import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installMemoryTelemetry, readTelemetry, SNAPSHOT_CEILING, SNAPSHOT_DIR, SNAPSHOT_ENV, TELEMETRY_FILE, telemetryGauge, telemetryGauges, telemetrySnapshots, type MemoryUsageLike } from '../memory-telemetry.ts';

const dirs: string[] = [];
const stops: Array<() => void> = [];
const tempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-telemetry-'));
  dirs.push(dir);
  return dir;
};
const usageOf = (rss: number): MemoryUsageLike => ({ rss, heapTotal: rss / 4, heapUsed: rss / 8, external: 1024, arrayBuffers: 512 });
const readLines = (file: string): Array<Record<string, unknown>> => fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.length > 0).map((l) => JSON.parse(l) as Record<string, unknown>);

afterEach(() => {
  delete process.env.FLOW_ASSIST_MEMORY_TELEMETRY;
  delete process.env[SNAPSHOT_ENV];
  for (const stop of stops.splice(0)) stop();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('memory-telemetry', () => {
  test('a sample appends one JSON line with the process memory and the gauges', () => {
    const dir = tempDir();
    const holder = { rows: 7 };
    stops.push(telemetryGauge('test.telemetry.rows', holder, (h) => h.rows));
    const t = installMemoryTelemetry({ role: 'tui', dir, intervalMs: 60_000, usage: () => usageOf(200 * 1048576), now: () => Date.parse('2026-12-31T09:00:00.000Z') });
    stops.push(t.stop);
    const lines = readLines(path.join(dir, TELEMETRY_FILE));
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line.role).toBe('tui');
    expect(line.pid).toBe(process.pid);
    expect(line.at).toBe('2026-12-31T09:00:00.000Z');
    expect(line.rss).toBe(200 * 1048576);
    expect(line.heapUsed).toBe(Math.round(200 * 1048576 / 8));
    expect((line.gauges as Record<string, number>)['test.telemetry.rows']).toBe(7);
  });

  test('a gauge that throws is left out, the rest of the sample is written', () => {
    const dir = tempDir();
    const holder = { n: 3 };
    stops.push(telemetryGauge('test.telemetry.bad', holder, () => { throw new Error('boom'); }));
    stops.push(telemetryGauge('test.telemetry.good', holder, (h) => h.n));
    const t = installMemoryTelemetry({ role: 'tui', dir, intervalMs: 60_000, usage: () => usageOf(100) });
    stops.push(t.stop);
    const gauges = readLines(path.join(dir, TELEMETRY_FILE))[0]!.gauges as Record<string, number>;
    expect(gauges['test.telemetry.bad']).toBeUndefined();
    expect(gauges['test.telemetry.good']).toBe(3);
  });

  test('the interval samples again and stop ends it', async () => {
    const dir = tempDir();
    let reads = 0;
    const t = installMemoryTelemetry({ role: 'tui', dir, intervalMs: 15, usage: () => { reads++; return usageOf(100); } });
    stops.push(t.stop);
    await new Promise((r) => setTimeout(r, 60));
    t.stop();
    const atStop = reads;
    expect(atStop).toBeGreaterThanOrEqual(2);
    await new Promise((r) => setTimeout(r, 40));
    expect(reads).toBe(atStop);
  });

  test('crossing a rung writes one heap snapshot and records its path', () => {
    const dir = tempDir();
    const written: string[] = [];
    const says: string[] = [];
    const t = installMemoryTelemetry({
      role: 'tui', dir, intervalMs: 60_000,
      usage: () => usageOf(1.5 * 1024 ** 3),
      rungs: [1024 ** 3, 2 * 1024 ** 3],
      snapshots: true,
      writeSnapshot: (file) => { written.push(file); fs.writeFileSync(file, '{"snapshot":{}}'); },
      say: (line) => says.push(line),
    });
    stops.push(t.stop);
    const line = readLines(path.join(dir, TELEMETRY_FILE))[0]!;
    expect(written).toHaveLength(1);
    expect(written[0]).toContain('tui-');
    expect(written[0]).toEndWith('1024M.heapsnapshot');
    expect(line.snapshot).toBe(written[0]);
    expect(line.snapshotBytes).toBe(15);
    expect(says).toHaveLength(1);
    // The rung is written once: a second sample at the same size writes none.
    t.sample();
    expect(written).toHaveLength(1);
  });

  test('a rung crossed writes no heap snapshot unless the snapshots are armed, and the sample still lands', () => {
    const dir = tempDir();
    const written: string[] = [];
    const t = installMemoryTelemetry({
      role: 'tui', dir, intervalMs: 60_000,
      usage: () => usageOf(1.5 * 1024 ** 3),
      rungs: [1024 ** 3],
      writeSnapshot: (file) => { written.push(file); },
    });
    stops.push(t.stop);
    expect(written).toHaveLength(0);
    const line = readLines(path.join(dir, TELEMETRY_FILE))[0]!;
    expect(line.rss).toBe(1.5 * 1024 ** 3);
    expect(line.snapshot).toBeUndefined();
    expect(fs.existsSync(path.join(dir, SNAPSHOT_DIR))).toBe(false);
  });

  test('FLOW_ASSIST_HEAP_SNAPSHOT=1 arms the snapshots in a process that passed no option', () => {
    process.env[SNAPSHOT_ENV] = '1';
    const dir = tempDir();
    const written: string[] = [];
    const t = installMemoryTelemetry({
      role: 'tui', dir, intervalMs: 60_000,
      usage: () => usageOf(1.5 * 1024 ** 3),
      rungs: [1024 ** 3],
      writeSnapshot: (file) => { written.push(file); },
    });
    stops.push(t.stop);
    expect(written).toHaveLength(1);
    expect(readLines(path.join(dir, TELEMETRY_FILE))[0]!.snapshot).toBe(written[0]);
  });

  test('a process past the ceiling takes no snapshot', () => {
    const dir = tempDir();
    const written: string[] = [];
    const t = installMemoryTelemetry({
      role: 'tui', dir, intervalMs: 60_000,
      usage: () => usageOf(SNAPSHOT_CEILING + 1024 ** 3),
      rungs: [1024 ** 3],
      snapshots: true,
      writeSnapshot: (file) => { written.push(file); },
    });
    stops.push(t.stop);
    expect(written).toHaveLength(0);
    expect(readLines(path.join(dir, TELEMETRY_FILE))[0]!.snapshot).toBeUndefined();
  });

  test('a snapshot writer that throws is said once and the sample is still written', () => {
    const dir = tempDir();
    const says: string[] = [];
    const t = installMemoryTelemetry({
      role: 'daemon', dir, intervalMs: 60_000,
      usage: () => usageOf(1.2 * 1024 ** 3),
      rungs: [1024 ** 3],
      snapshots: true,
      writeSnapshot: () => { throw new Error('no room'); },
      say: (line) => says.push(line),
    });
    stops.push(t.stop);
    expect(says.some((s) => s.includes('no room'))).toBe(true);
    const line = readLines(path.join(dir, TELEMETRY_FILE))[0]!;
    expect(line.role).toBe('daemon');
    expect(line.snapshot).toBeUndefined();
  });

  test('the record is trimmed past its cap to the newest lines', () => {
    const dir = tempDir();
    const file = path.join(dir, TELEMETRY_FILE);
    // Enough lines to pass the 2 MiB cap (5000 lines of ~420 bytes).
    const old = Array.from({ length: 5000 }, (_v, i) => JSON.stringify({ at: 'x', i, pad: 'p'.repeat(400) })).join('\n') + '\n';
    fs.writeFileSync(file, old);
    const t = installMemoryTelemetry({ role: 'tui', dir, intervalMs: 60_000, usage: () => usageOf(100) });
    stops.push(t.stop);
    const lines = readLines(file);
    expect(lines.length).toBeLessThanOrEqual(4001);
    expect(lines[lines.length - 1]!.role).toBe('tui');
    expect(lines[0]!.i as number).toBeGreaterThan(0);
  });

  test('a gauge follows its owner and leaves when the owner is released', () => {
    const holder = { n: 4 };
    const remove = telemetryGauge('test.telemetry.owned', holder, (h) => h.n);
    expect(telemetryGauges()['test.telemetry.owned']).toBe(4);
    holder.n = 9;
    expect(telemetryGauges()['test.telemetry.owned']).toBe(9);
    remove();
    expect(telemetryGauges()['test.telemetry.owned']).toBeUndefined();
  });

  test('a gauge whose owner was collected is dropped from the reading', async () => {
    let holder: { n: number } | null = { n: 5 };
    telemetryGauge('test.telemetry.weak', holder, (h) => h.n);
    expect(telemetryGauges()['test.telemetry.weak']).toBe(5);
    holder = null;
    // A full collection of a fresh, unreferenced object: the gauge's owner is gone and
    // the reading lets it go instead of keeping it alive.
    for (let i = 0; i < 4 && telemetryGauges()['test.telemetry.weak'] !== undefined; i++) {
      (Bun as unknown as { gc?: (force: boolean) => void }).gc?.(true);
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(telemetryGauges()['test.telemetry.weak']).toBeUndefined();
  });

  test('readTelemetry reads the lines back and skips a torn one', () => {
    const dir = tempDir();
    const t = installMemoryTelemetry({ role: 'tui', dir, intervalMs: 60_000, usage: () => usageOf(100) });
    stops.push(t.stop);
    fs.appendFileSync(path.join(dir, TELEMETRY_FILE), '{"at":"torn');
    const samples = readTelemetry(dir);
    expect(samples).toHaveLength(1);
    expect(samples[0]!.role).toBe('tui');
    expect(readTelemetry(path.join(dir, 'nothing-here'))).toEqual([]);
  });

  test('telemetrySnapshots lists the snapshot files, newest first', () => {
    const dir = tempDir();
    const sub = path.join(dir, SNAPSHOT_DIR);
    fs.mkdirSync(sub, { recursive: true });
    const old = path.join(sub, 'tui-1-1024M.heapsnapshot');
    const fresh = path.join(sub, 'tui-1-2048M.heapsnapshot');
    fs.writeFileSync(old, '{}');
    fs.writeFileSync(fresh, '{}');
    fs.utimesSync(old, new Date('2026-12-31T08:00:00Z'), new Date('2026-12-31T08:00:00Z'));
    fs.utimesSync(fresh, new Date('2026-12-31T09:00:00Z'), new Date('2026-12-31T09:00:00Z'));
    fs.writeFileSync(path.join(sub, 'notes.txt'), 'not a snapshot');
    expect(telemetrySnapshots(dir)).toEqual([fresh, old]);
    expect(telemetrySnapshots(path.join(dir, 'none'))).toEqual([]);
  });

  test('FLOW_ASSIST_MEMORY_TELEMETRY=0 installs nothing and writes nothing', () => {
    process.env.FLOW_ASSIST_MEMORY_TELEMETRY = '0';
    const dir = tempDir();
    const t = installMemoryTelemetry({ role: 'tui', dir, intervalMs: 60_000, usage: () => usageOf(100) });
    stops.push(t.stop);
    expect(t.sample()).toBeNull();
    expect(fs.existsSync(path.join(dir, TELEMETRY_FILE))).toBe(false);
  });
});
