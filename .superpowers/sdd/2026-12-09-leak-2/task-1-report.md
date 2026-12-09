# Task 1 report — leak-2: measure which objects are retained

Issue #166 (the TUI client retains ~16 GB over a working day while the brain
daemon holds the same data at ~190 MB). This task measures; the fix tasks work
from the evidence here and from `docs/internal/agents/leak-2-measurement.md`
(the evidence record, which is the fuller tables' home).

## What I built

- `src/assistant/leak-counts.ts` — counted instrumentation behind
  `FLOW_ASSIST_LEAK_COUNTS=1`. Two ways to expose a collection: `leakTrack`
  (generic: entries + JSON bytes, one entry per collection) and `leakRegister`
  (a provider in the collection's own shape). It publishes two hooks a
  measurement reaches through the inspector's `Runtime.evaluate`:
  `globalThis.__leakCounts()` (every reading + `process.memoryUsage()`) and
  `globalThis.__leakSnapshot(file)` (a real V8 `.heapsnapshot` via `node:v8`).
  Plus the one-carrier switch `leakNoJournalWalk()`
  (`FLOW_ASSIST_LEAK_NO_JOURNAL_WALK=1`).
- Hooks at the audited suspects: the socket client's `rowsById`/`rowsSeq`/
  `draws`/`screens` (`installLeakReading`, `src/server/client.ts`), the
  in-process door's `screens`/`draws` (`src/server/local.ts`), `journalWalked`
  (`src/assistant/conversation-session.ts`), the assistant plugin's
  `loadedCache` (`src/plugins/assistant.ts`).
- `scripts/leak-repro.ts` — the driven reproduction and the heap-snapshot
  analyzer. It raises a real `bun src/cli.ts serve` daemon and a real
  `bun src/cli.ts` TUI on a run's own state dir, serves a scripted model over a
  real HTTP socket, drives one heavy turn **through the TUI's own field** (the
  run fails when the keys do not reach the chat) plus wire turns, answers the
  y/n each command parks as the person would, and writes `.heapsnapshot` files
  of both processes before and after. The analyzer diffs two snapshots by
  group (constructor), walks the top new nodes up to their roots, separates
  reachable from uncollected, and scans for the suspects' own field names.
- `src/assistant/__tests__/leak-counts.test.ts` — the hooks' tests (flag off
  registers nothing; the reading; one collection one entry; the snapshot
  writes a real snapshot file).

## How I ran it

- Isolation: every child runs with `XDG_CONFIG_HOME` pointed at a fresh temp
  directory of the run — config, socket, sessions and journals are the run's
  own; nothing of a live flow-assist is read, written or signalled. `NODE_ENV`
  stays `production` in the children on purpose: under `NODE_ENV=test` each
  process resolves its own per-process temp state dir and a raised daemon could
  never share its socket with the TUI that raised it.
- The TUI runs on a real pty (120x40) via `pty-shim.py` (the host has no pty
  for `script`, whose `tcgetattr` refuses a socket).
- Snapshots: Bun 1.4.2's inspector serves **`Runtime` alone** — probed:
  `HeapProfiler.takeHeapSnapshot` answers `'HeapProfiler' domain was not found`
  — so the sanctioned fallback path is taken, and one thing is better than it
  planned: `node:v8`'s `writeHeapSnapshot` works and writes real snapshot
  files in the measured processes.
- Three runs (all `--turns 2 --calls 25`, three turns each including the typed
  one, `typed: true` in all):

| | heavy | light | nowalk |
|---|---|---|---|
| invocation | `--payload 800000` | `--payload 200` | `--payload 800000 --no-journal-walk` |
| what varies | — | the payload shrinks; every carrier on | the journal walk keeps no rows (one-carrier-disabled) |
| model requests | 88 | 87 | 88 |
| command rounds scripted / journaled as done | 75 / 58 | 75 / 75 | 75 / 65 |

## The numbers

Heap before/after (`heapUsed`, self sizes of the snapshot's nodes, and what is
reachable from the snapshot's roots):

| process | run | heapUsed | self sizes | reachable |
|---|---|---|---|---|
| TUI client | heavy | 45.6 → 62.8 MiB | 44.10 → 49.02 MiB | 44.01 → 48.58 MiB |
| TUI client | light | 45.6 → 67.3 MiB | 44.09 → 49.25 MiB | 44.00 → 49.06 MiB |
| TUI client | nowalk | 45.6 → 74.0 MiB | 44.11 → 49.58 MiB | 44.01 → 49.21 MiB |
| daemon | heavy | 9.2 → 108.8 MiB | 24.36 → 123.20 MiB | 24.26 → 29.76 MiB |
| daemon | light | 9.2 → 32.9 MiB | 24.34 → 30.04 MiB | 24.24 → 29.62 MiB |
| daemon | nowalk | 9.2 → 128.9 MiB | 24.36 → 31.98 MiB | 24.26 → 30.69 MiB |

The two snapshots of every run differ measurably (the run's proof of life).
`heapUsed` counts garbage too and moves with collection timing (the nowalk
daemon reads higher than the heavy one); the self sums, the reachable sums and
the counted readings are the measure. A `.heapsnapshot` holds uncollected
garbage as well; `writeHeapSnapshot` forces no collection. And a `WeakMap`'s
value links are **not** in the snapshot's edge graph (verified at the node: the
`journalWalked` WeakMap has one edge, to its Structure), so "reachable" is an
undercount for WeakMap-held data and the counters read what the graph cannot.

Counted readings (the suspect maps):

| collection (holder) | heavy | light | nowalk |
|---|---|---|---|
| `rowsById` (TUI client) | 0 → 124 rows / **238 480 B** | 0 → 158 rows / 52 177 B | 0 → 138 rows / 266 546 B |
| `draws` (TUI client, shares rows) | 1 178 → **56 255 B** | → 27 931 B | → 2 entries |
| `screens` (TUI client) | 0 → 0 | 0 → 0 | 0 → 0 |
| `loadedCache` (TUI client) | 629 B | 629 B | 633 B |
| `journalWalked` (daemon) | — → **50 883 878 B** (606 rows) | — → 156 169 B (323 rows) | **absent — 0 B kept** |
| door `screens`/`draws` (daemon) | 0 → 0 | 0 → 0 | 0 → 0 |

The one-carrier switch is the decisive confirmation: with the walk cache off
the daemon's whole `«string»` growth falls from **+98 722 550 B to +2 997 218
B** and the payload strings' section of its analysis is empty.

## The named retainers, with paths (heavy run, daemon)

The five largest new strings are the run's tool output — 524 304 bytes each
(524 288 payload characters = two 262 144-character `call-out` chunks joined
into one string; the join site is not what this measurement pins) plus the
string header — and each walks up the same way:

```
— string "0123456789abcdef\n…" (524 304 bytes)
    text ▸ Object            the call-out journal row ({ id, t, name, at, text })
    [461] ▸ Array            the walked rows array of one journal file
    rows ▸ Object            journalWalked's value — { size, rows } per file
```

(That chain ends at the WeakMap because the snapshot records no WeakMap entry
links.) Ranked by measured bytes, the top holders are:

1. **`journalWalked` (daemon)** — 50 883 878 B counted after three heavy
   turns; the walk-off run's +98.7 MB → +3.0 MB is its share.
2. **`rowsById`/`draws` (TUI client)** — 238 480 B + 56 255 B over two
   conversations: whole rows (text + `parts` + `views`).
3. **`Conversation.api` + the recall store (daemon)** — small here: with the
   walk off the daemon retains only +3.0 MB of strings over 58–65 × 800 000
   byte calls; bulky results go out as recall stubs
   (`[recall] 2 bulky items now go as stubs`).
4. **`loadedCache`** — 629 B; nothing this run grows.
5. **`screens`/`draws` (client and door)** — 0 entries this run.

## The sizes reconcile

The heavy run offered 75 command rounds × 800 000 bytes (60 000 000). The
journals record 58 completed commands (compact tally: `{"runs":58,"todos":6,
"outChars":46400000,"outRows":418,"maxChunk":262144,"resultChars":1182815}`) —
21 of the run's 88 model requests were automatic-compaction attempts eating
scripted rounds (the daemon log says so). What the completed calls leave:
46 400 000 output characters in `call-out` rows (chunked at the stream's cuts,
one row ≤ 262 144, each call's chunks summing to its 800 000 exactly),
1 182 815 in `call` rows' framed `result` (~20 400 a call; no `raw` field on
these rows), a few thousand in small rows, and ~2 729 411 JSON-escaped
newlines. Sum ≈ 50.9 MB vs the counted 50 883 878 B — within a percent, and
311 bytes from the two journal files on disk (50 884 189 B). 85% of the
nominal is what the record holds (77% of the commands completed).

## What the measurement does NOT explain

The issue's shape — a TUI client at ~16 GB while the daemon sits at ~190 MB —
is **not** what this run reproduces: the daemon per-turn retention dwarfs the
client's here (50.9 MB of journal walk against 0.24 MB of mirrored rows). Of
the person's day these runs carry none of: hundreds of turns in one session,
conversations opened and closed across a day, images, plugin screens behind
`screens`, idle hours of re-rendering, reconnect flaps whose `attach` replays
the transcript. So the 16 GB either sits in a carrier this run does not
exercise (the candidates: `rowsById`/`draws`) or in a TUI layer this
measurement does not count (flowtty's own structures; the group diff shows
`FiberNode`/`Structure` movement on every render). The number that decides is
a counted reading of `rowsById`/`draws` on the person's own client over an
afternoon — the hooks that report it sit behind `FLOW_ASSIST_LEAK_COUNTS=1`.
Unpinned as well: where two output chunks join into the 524 288-character
strings (the holder is pinned, the join is not); the `heapUsed`-vs-self-sums
gap (V8 overhead + garbage); and the tool's own size limit — the analyzer
loads a snapshot whole (`readFileSync` + `JSON.parse`), fine for these runs'
hundreds of MB and impossible for the issue's 16 GB one, which needs the
arrays streamed (out of this task's scope).

Test status at the first report: `bun run typecheck` clean; per-path suite
sweep (one `bun test <path>` per invocation — several paths in one invocation
is one filter to Bun and matches nothing): `src/assistant` 1353 pass,
`src/loader` 217, `src/config` 122, `src/runtime` 95, `src/plugins` 2,
`src/views` 188, `src/playback` 73, `src/remote` 97, `src/server` 196,
`src/cli` 21, `packages` 45 — all green; `scripts` holds no test files;
`src/__tests__` 2203 pass / 1 skip / 1 fail = the known red #156
(`plugin-chat-command.e2e`). A whole-suite run in one process starves on this
machine and its knock-on timeouts are not verdicts.

---

# Fix round 1 (review: spec ❌ + 5 Important)

## 1. `leakTrack` pushed one entry per render (`src/plugins/assistant.ts:1406`)

**Fixed** in `src/assistant/leak-counts.ts`: a `WeakSet` of the collections
already tracked makes `leakTrack` one entry per collection whichever component
renders how often (`trackedSeen`); the reading reports its `trackedCollections`
count so the dedupe is observable. The render body's call needs no ref flag.

**Covering test:** `src/assistant/__tests__/leak-counts.test.ts` — "tracking
one collection twice yields one counter" (the second name for the same
collection never registers; another collection does), among the file's five.

**Command:** `bun test src/assistant/__tests__/leak-counts.test.ts`

```
bun test v1.4.2 (744846f84)

 5 pass
 0 fail
 19 expect() calls
Ran 5 tests across 1 file. [87.00ms]
```

## 2. The record said the typed turn as fact; the driver treated it as best-effort

**Fixed** both sides. `scripts/leak-repro.ts` now FAILS the run when the typed
prompt does not start a turn ("the run's turn must go through the TUI's field,
so this run fails instead of measuring something else") — no wire fallback
remains; the run table above and the record's carry `typed: true` per run.

**Covering test:** the driver's smoke run (its run table carries the row).

**Command:** `bun scripts/leak-repro.ts --tag smoke --turns 1 --calls 2 --payload 2000`

```
[run] before: client heapUsed 45.6 MiB, daemon 9.2 MiB → …/snapshots/client-before.heapsnapshot
[run] after:  client heapUsed 50.1 MiB, daemon 12.7 MiB → …/snapshots/client-after.heapsnapshot
[run] model requests: 12, turn ends: 2, typed prompt: true
[run] counted, after the turn: brainClient1.transcript(14 rows, 15331 B) …
```

## 3. "The payload carrier is off" overstated the light run; no carrier was switched off

**Fixed** by ADDING the decisive run (the review's preference). The switch is
`FLOW_ASSIST_LEAK_NO_JOURNAL_WALK=1` (`leakNoJournalWalk`,
`src/assistant/leak-counts.ts`): `journalRowsTo` then reads its file on every
call and keeps no rows. The driver's `--no-journal-walk` sets it for the
children. The record's wording now says what each run is (light: the payload
shrinks, every carrier on; nowalk: the one-carrier-disabled run) and carries
the nowalk numbers.

**Covering:** the nowalk run itself (its counted reading shows the carrier
empty) beside the heavy run.

**Command:** `bun scripts/leak-repro.ts --tag nowalk --turns 2 --calls 25 --payload 800000 --no-journal-walk --keep`

```
[run] the journal walk keeps no rows (FLOW_ASSIST_LEAK_NO_JOURNAL_WALK=1)
[run] model requests: 88, turn ends: 3, typed prompt: true
[run] counted, after the turn: brainClient1.transcript(138 rows, 266546 B) assistantPlugin.loadedCache(1 entries, 633 B) | daemon: localBrain1.caches({"screens":{"count":0,…},"draws":{"count":0,…})
```

(the `journalWalked` reading is absent — the map never fills) and from the
same run's daemon analysis:

```
before: 82142 nodes, 24.36 MiB; reachable 80954 nodes, 24.26 MiB
after:  91563 nodes, 31.98 MiB; reachable 89706 nodes, 30.69 MiB
group            nodes +      bytes +   reachable +
«string»          3062       2997218       1764406
```

against the heavy run's `«string» 4590 +98722550` — the walk cache is the
carrier.

## 4. The headline arithmetic did not reconcile; one word overclaimed

**Fixed** in `docs/internal/agents/leak-2-measurement.md` ("The sizes
reconcile — what each row holds"): 75 rounds × 800 000 B offered vs 58
completed (21 of 88 requests were auto-compaction attempts eating scripted
rounds; the daemon log says so); `call-out` rows hold each call's output whole
in ≤ 262 144-character chunks summing exactly 800 000; `call.result` is the
framed ~20 400 characters (no `raw` on these rows); +2 729 411 escaped
newlines; sum within a percent of the counted 50 883 878 B and 311 bytes from
the journal files. "exactly" is replaced by the measured ratios (50 883 878 of
50 884 189 file bytes; 85% of nominal; 77% of commands completed).

**Covering:** the journal tally probe (record change; no unit test applies).

**Command:** `bun -e '<journal tally over leak-repro-heavy-bw0zil/sessions/**.log.jsonl>'`

```
{"runs":58,"todos":6,"outChars":46400000,"outRows":418,"maxChunk":262144,"resultChars":1182815}
```

## 5. `loadSnapshot` holds the whole snapshot in memory

**Fixed** per the review's preference — the limit is stated in the record's
"what the measurement does NOT explain": the analyzer loads a snapshot whole
(`readFileSync` + `JSON.parse` + per-node maps), fine for these runs' hundreds
of MB and impossible for the issue's 16 GB client, which needs the `nodes`/
`edges`/`strings` arrays streamed (out of this round's scope). The counted
readings remain available at that size — they cost the measured process
nothing beyond walking the maps.

**Covering:** none (doc-only); the statement matches the code it describes
(`loadSnapshot`, `scripts/leak-repro.ts`).

**Command:** `bun run typecheck`

```
$ tsc --noEmit && bun run typecheck:tests
$ tsc -p tsconfig.test.json
```

## Round 1 — test summary

`bun run typecheck` clean. `bun test src/assistant/__tests__/leak-counts.test.ts
src/assistant/__tests__/conversation-session.test.ts
src/assistant/__tests__/conversation-rows.test.ts` → 36 pass / 0 fail.
Driver smoke (typed: true) and the nowalk carrier run both exit 0 with the
numbers above.
