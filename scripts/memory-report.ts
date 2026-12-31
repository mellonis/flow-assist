// Reads the memory telemetry a state directory holds (`src/assistant/memory-telemetry.ts`,
// `docs/internal/agents/memory-telemetry.md`) and prints, per process that wrote a sample,
// the span of the record, its resident and heap sizes at the first and last sample and the
// largest, the gauges' first and last values, and the heap snapshots written beside it.
//
//   bun scripts/memory-report.ts [stateDir]
//
// With no argument it reads the host's own state directory, where `flow-assist` and
// `flow-assist serve` write theirs.
import { hostStateDir } from '../src/config/load.js';
import { readTelemetry, telemetrySnapshots, type MemorySample } from '../src/assistant/memory-telemetry.js';

const dir = process.argv[2] ?? hostStateDir();
const samples = readTelemetry(dir);
const mib = (bytes: number): string => `${(bytes / 1048576).toFixed(0)} MB`;

if (!samples.length) {
  console.log(`no memory telemetry in ${dir} — a process writes it at start; FLOW_ASSIST_MEMORY_TELEMETRY=0 turns it off`);
} else {
  const groups = new Map<string, MemorySample[]>();
  for (const s of samples) {
    const key = `${s.role}#${s.pid}`;
    const list = groups.get(key);
    if (list) list.push(s);
    else groups.set(key, [s]);
  }
  for (const [key, list] of groups) {
    const first = list[0]!;
    const last = list[list.length - 1]!;
    const maxRss = Math.max(...list.map((s) => s.rss));
    const maxHeap = Math.max(...list.map((s) => s.heapUsed));
    console.log(`\n== ${key} — ${list.length} sample(s), ${first.at} → ${last.at}`);
    console.log(`   rss: ${mib(first.rss)} → ${mib(last.rss)} (max ${mib(maxRss)})`);
    console.log(`   heapUsed: ${mib(first.heapUsed)} → ${mib(last.heapUsed)} (max ${mib(maxHeap)})`);
    const names = new Set([...Object.keys(first.gauges), ...Object.keys(last.gauges)]);
    for (const name of [...names].sort()) {
      const a = first.gauges[name];
      const b = last.gauges[name];
      if (a === b) console.log(`   ${name}: ${b}`);
      else console.log(`   ${name}: ${a} → ${b}`);
    }
    for (const s of list) if (s.snapshot) console.log(`   snapshot: ${s.snapshot}${s.snapshotBytes ? ` (${mib(s.snapshotBytes)})` : ''}`);
  }
  const shots = telemetrySnapshots(dir);
  if (shots.length) console.log(`\nheap snapshots in ${dir}/memory-snapshots:\n  ${shots.join('\n  ')}`);
}
