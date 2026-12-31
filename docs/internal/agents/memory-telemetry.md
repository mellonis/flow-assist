# memory telemetry — what each process keeps on disk

The TUI client (`flow-assist`) and the brain daemon (`flow-assist serve`) each write a
memory record into the host's state directory (`hostStateDir()`; `~/.config/flow-assist`
normally). The record exists so a run that ends in a frozen machine leaves its evidence on
disk: the Jetsam report names which process grew, this names what it held and how fast it
grew. Nothing is sent anywhere, and neither process needs a flag, a terminal or an
inspector attached.

Source: `src/assistant/memory-telemetry.ts`. Readback: `bun scripts/memory-report.ts
[stateDir]`.

## The files

| file | what it is |
|---|---|
| `<stateDir>/memory-telemetry.jsonl` | one JSON line per sample, both processes appending to it |
| `<stateDir>/memory-snapshots/<role>-<pid>-<rung>M.heapsnapshot` | a real V8 heap snapshot (`node:v8`'s `writeHeapSnapshot`), written when the process crosses a rung — only with `FLOW_ASSIST_HEAP_SNAPSHOT=1` |

A sample line:

```json
{"at":"2026-12-31T09:00:00.000Z","role":"tui","pid":1234,"rss":171933696,"heapTotal":12367872,
 "heapUsed":7278093,"external":2262564,"arrayBuffers":2087,
 "gauges":{"brainClient1.conversations":1,"brainClient1.rows":23,"brainClient1.draws":1,"brainClient1.screens":0}}
```

`role` is `tui` or `daemon`. The sizes are `process.memoryUsage()`'s, in bytes. `gauges`
are the counts of the collections that can grow with a working day, read at that sample.
A line that took a snapshot also carries `snapshot` (the file's path) and `snapshotBytes`.

## When it writes

A process takes a sample at start and then every `SAMPLE_EVERY_MS` (30 s). The interval is
unref'd: it never holds a process open. The file is capped at `TELEMETRY_MAX_BYTES` (2 MiB):
past that the oldest lines go and the newest `TELEMETRY_KEEP_LINES` (4000 — some two days
of samples) stay. The trim writes a temp file beside the record and renames it over, so
the other process appending at the same moment never meets a truncated file; a torn line
a reader could still meet is skipped.

A **heap snapshot** is written only when the process was started with
`FLOW_ASSIST_HEAP_SNAPSHOT=1`: the sample line is what a process keeps by default. With
the snapshots armed, one is written when the process's resident size first reaches a rung
of `SNAPSHOT_RUNGS` — 1 GiB, 2 GiB, 4 GiB — with a ceiling of `SNAPSHOT_CEILING` (6 GiB):
a process already larger than that has no room left to walk its heap again, so no
snapshot is taken there. Each rung is taken once per process; the rung written marks every
lower rung as written too. The snapshot is written synchronously on the process's own
thread (as `v8.writeHeapSnapshot` works in Bun), so a sample that writes one stalls that
process for its duration, and it leaves the process's resident size holding the whole
heap it walked until the process ends — a write of a 163 MB heap left a process at
1.1 GiB of resident memory that never came back. That is why it is opt-in: a long-lived
client that crossed a rung paid it at every rung it crossed, and a client at several
gigabytes of resident memory spends its time in collection. Crossing a rung also says one
line through the process's own log: `[memory] tui 1234: resident 1024 MB — heap snapshot
written to …` (the serve log for the daemon, the app's log `L` for the TUI); a failed
write says why instead.

## What the gauges read

- `brainClient<N>.conversations`, `.rows`, `.draws`, `.screens` — the socket client's
  transcript mirror and its screen and draw caches (`src/server/client.ts`).
- `localBrain<N>.conversations`, `.live`, `.children`, `.draws`, `.screens` — the daemon's
  in-process door: the ids it pinned, the registry's live conversations, the children they
  run, and its screen and draw caches (`src/server/local.ts`).

A gauge is a count only — a `size` or a sum over a small map, never a serialisation of
what the map holds. A holder that needs a name unique across live instances carries an
ordinal. `telemetryGauge(name, owner, read)` holds its owner weakly: a client or a door
that is collected takes its gauges with it at the next sample, so the record never keeps
alive what it measures. The call returns a function that removes the gauge; a gauge that
throws is left out of that sample.

Bytes per collection stay behind `FLOW_ASSIST_LEAK_COUNTS=1` (`src/assistant/leak-counts.ts`,
`docs/internal/agents/leak-2-measurement.md`): they serialise what the collection holds and
cost too much for a sample that runs through a working day.

## Reading a record

`bun scripts/memory-report.ts [stateDir]` groups the lines by `role#pid` and prints the
span of the record, the resident and heap sizes at the first and last sample and the
largest, the gauges' first and last values, and the snapshots written. With no argument it
reads the host's own state directory.

For a snapshot, `bun scripts/leak-repro.ts analyze A B` compares two `.heapsnapshot`
files (what grew, by constructor and by node, with the retainer paths). That analyzer
reads a whole snapshot with `JSON.parse`, which is fine for the hundreds-of-megabytes
snapshots of a measurement run; a snapshot of a multi-gigabyte heap needs a streaming
reader or the counted readings instead.

## Turning it off

`FLOW_ASSIST_MEMORY_TELEMETRY=0` in a process's environment: read at install, so the
process either keeps the record or never pays for it. `FLOW_ASSIST_HEAP_SNAPSHOT=1` is
what arms the heap snapshots (off by default). Nothing else changes — the record is the
host's own and touches no wire, no config key and no plugin contract.
