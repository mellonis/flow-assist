# leak-2 measurement — which objects the working day retains

Date: 2026-12-09. Issue: #166. Driver: `scripts/leak-repro.ts`. This file is the
evidence record tasks 2 and 3 work from: what was measured, with what mechanics,
the numbers as they came out, the holders named by data, and — last — what this
measurement does not explain.

## What runs

`scripts/leak-repro.ts` raises, in one run:

- a real brain daemon — `bun --inspect=127.0.0.1:<port> src/cli.ts serve`;
- a real TUI client — `bun --inspect=127.0.0.1:<port> src/cli.ts` on a real pty
  (120x40 window — `pty-shim.py`, written by the driver: fork, `TIOCSWINSZ`,
  `setsid` + `TIOCSCTTY`, two-way relay over stdio; the host has no pty for
  `script`, whose `tcgetattr` refuses a socket);
- a scripted model over a real HTTP socket (OpenAI-compatible SSE), whose
  rounds the run scripts up front.

One heavy turn is `run_command` rounds in a conversation — each call prints
`--payload` bytes — followed by a `todo` add/start/complete for the turn's own
item (a completion carrying evidence is what walks the journal), and a closing
answer. The first turn is typed into the TUI's own field (`F`, then the prompt
and Enter); the rest go over the wire (`send`), as the chat sends them. The
typed turn is REQUIRED — the driver fails the run when the keys do not reach
the chat (`typed: true` in every recorded run below), because a run whose turn
goes only over the wire measures a client that never opened a conversation.
The driver answers the y/n each command parks (`answerConfirm`), as the person
would. Turn boundaries are the daemon's own `turn-end` events.

Both processes carry `FLOW_ASSIST_LEAK_COUNTS=1`; before and after the turns
the driver reads every counted collection and the process's heap sizes through
the inspector's `Runtime.evaluate`, and writes a heap snapshot of each process.

## The mechanics — and the one deviation from the brief

Bun 1.4.2's inspector serves **`Runtime` alone**. Probed on this machine, over
`--inspect`'s WebSocket: `Runtime.enable` and `Runtime.evaluate` answer;
`HeapProfiler.takeHeapSnapshot` answers `'HeapProfiler' domain was not found`
(and in-process `inspector.Session` answers `'HeapProfiler.takeHeapSnapshot'
wasn't found`). So `HeapProfiler.takeHeapSnapshot` is **not available in Bun
1.4** — the sanctioned fallback path is taken, and one thing is better than the
fallback planned: `node:v8`'s `writeHeapSnapshot` works in Bun and writes a
**real V8 `.heapsnapshot`** (standard `snapshot.meta` / `nodes` / `edges` /
`strings` JSON). The snapshots are therefore genuine snapshot files, written
**inside** the measured process through the counted hook
(`globalThis.__leakSnapshot`, `src/assistant/leak-counts.ts`) and fetched via
`Runtime.evaluate` — the one CDP method Bun serves.

Isolation: every child runs with `XDG_CONFIG_HOME` pointed at a fresh temp
directory of the run (the pattern `src/__tests__/brain-daemon.rig.test.ts`
uses for children), so the config, the daemon socket, the sessions and the
journals are the run's own — nothing of a live flow-assist is read, written or
signalled. `NODE_ENV` stays `production` in the children **on purpose**: under
`NODE_ENV=test` every process resolves its own per-process temp state dir
(`hostStateDir`), and a daemon a TUI raised could never share its socket with
the TUI that raised it — the rendezvous needs one state dir both sides resolve.

## The runs

Three runs. The **light** run shrinks the payload (200 B instead of 800 000)
while every carrier stays on — it shows the walk's bytes following the output,
not a carrier switched off. The **nowalk** run is the one-carrier-disabled run:
the same heavy shape with `FLOW_ASSIST_LEAK_NO_JOURNAL_WALK=1`, the switch that
makes the journal walk read its file on every call and keep no rows
(`journalRowsTo` bypasses the cache).

| | heavy | light | nowalk |
|---|---|---|---|
| invocation | `--turns 2 --calls 25 --payload 800000` | `--turns 2 --calls 25 --payload 200` | `--turns 2 --calls 25 --payload 800000 --no-journal-walk` |
| typed turn | true | true | true |
| turns driven (typed + wire) | 3 | 3 | 3 |
| model requests | 88 | 87 | 88 |
| command rounds scripted / completed in the journal | 75 / 58 | 75 / 75 | 75 / 65 |
| run directory | `/var/folders/…/leak-repro-heavy-bw0zil` | `/var/folders/…/leak-repro-light-IETGlO` | `/var/folders/…/leak-repro-nowalk-VVJBcN` |

"completed in the journal" counts `call` rows named `run_command` (plus 6–9
`todo` calls per run); the gap is the conversations' AUTOMATIC COMPACTION
attempts eating scripted rounds — see the reconciliation below. Every figure in
this record is over what the journals record.

Each run writes `readings.json` (both processes, before/after), four
`.heapsnapshot` files and `analysis-{client,daemon}.txt` (the analyzer's full
tables; `bun scripts/leak-repro.ts analyze A B` re-runs one). The run
directories are a temp of this machine and are not kept for ever; the numbers
below are the record.

## The numbers

### Heap before and after

| process | run | heapUsed before | heapUsed after | self sizes before | self sizes after | reachable before | reachable after |
|---|---|---|---|---|---|---|---|
| TUI client | heavy | 45.6 MiB | 62.8 MiB | 44.10 MiB / 104 843 nodes | 49.02 MiB / 111 284 nodes | 44.01 MiB | 48.58 MiB (+4.57) |
| TUI client | light | 45.6 MiB | 67.3 MiB | 44.09 MiB | 49.25 MiB | 44.00 MiB | 49.06 MiB (+5.07) |
| TUI client | nowalk | 45.6 MiB | 74.0 MiB | 44.11 MiB | 49.58 MiB | 44.01 MiB | 49.21 MiB (+5.19) |
| daemon | heavy | 9.2 MiB | 108.8 MiB | 24.36 MiB / 82 146 nodes | 123.20 MiB / 94 006 nodes | 24.26 MiB | 29.76 MiB (+5.50) |
| daemon | light | 9.2 MiB | 32.9 MiB | 24.34 MiB | 30.04 MiB | 24.24 MiB | 29.62 MiB (+5.38) |
| daemon | nowalk | 9.2 MiB | 128.9 MiB | 24.36 MiB / 82 142 nodes | 31.98 MiB / 91 563 nodes | 24.26 MiB | 30.69 MiB (+6.43) |

The two snapshots of every run differ measurably — both the node counts and
both size sums move — which is the run's proof of life. `heapUsed` is the least
of these numbers: it counts garbage no collection has taken yet and its
after-value moves with collection timing (the nowalk daemon reads 128.9 MiB
against 108.8 for the same work done); the self sums and the counted readings
are the measure.

`reachability` is the analyzer's walk from the snapshot's roots, following
every edge kind: what a collection keeps — an upper bound for liveness as it
stands (it follows weak edges too), and an **undercount for the one holder
whose links the snapshot does not record at all**: a `WeakMap`'s entries.
Verified at the node: the `journalWalked` WeakMap in the daemon's after
snapshot has exactly one edge, to its Structure. Data held only by that map is
live in the process and invisible to the snapshot's edge graph; the counters
read it.

### Counted readings (the suspect maps, per collection)

| collection | holder | heavy before → after | light before → after | nowalk (walk off) |
|---|---|---|---|---|
| `rowsById` (transcript mirror) | TUI client (SocketBrainClient) | 0 rows / 2 B → **124 rows / 238 480 B** (2 conversations) | 0 rows / 2 B → 158 rows / 52 177 B | 0 rows → 138 rows / 266 546 B |
| `draws` (kept draws, shares rows) | TUI client | 1 178 B → **56 255 B** (2 entries) | 1 178 B → 27 931 B | → 2 entries |
| `screens` (last screen per name) | TUI client | 0 entries → 0 entries | 0 entries → 0 entries | 0 entries |
| `loadedCache` (assistant plugin UI) | TUI client | 1 entry / 629 B → 629 B | 629 B → 629 B | 1 entry / 633 B |
| `journalWalked` (journal walk cache) | daemon | — → **50 883 878 B** (606 rows, 2 files) | — → 156 169 B (323 rows, 2 files) | **absent — the map never fills (0 B kept)** |
| `screens`/`draws` of the in-process door | daemon (LocalBrainClient) | 0 → 0 entries | 0 → 0 entries | 0 entries |

The `journalWalked` figure is measured by walking the map's live values (JSON
bytes of the rows it holds) — and the walk cache's size follows the output's
size in the measured ratios: 46 400 000 characters of recorded output leave
50 883 878 counted bytes in the heavy run (15 000 characters leave 156 169 in
the light run), and the heavy count stands 311 bytes from the run's whole
journal on disk (50 884 189 B) — the walk caches what the file holds. The
nowalk run is the carrier switch: with the walk keeping nothing, the daemon's
whole `«string»` growth falls from **+98 722 550 B** to **+2 997 218 B** and the
payload strings' section of its analysis is empty.

### Retained size by constructor — the top of the growth (heavy run)

Client, reachable self bytes: `FunctionCodeBlock` +4 299 478 (lazily compiled
code), `«string»` +147 754 reachable (+486 978 of all strings incl. garbage),
`FiberNode` +58 688 (React), `Structure` +74 368 — the client's data growth is
small next to its code growth.

Daemon, all nodes: `«string»` **+98 722 550**; reachable only: +921 348 — the
payload strings the run produced are **not garbage-collected between a turn
ends and the snapshot is written**, and their paths (below) name the holder
that keeps them; the reachable column counts what a collection would take from
node graphs the snapshot can walk, which for WeakMap-held data (the counting
above) is nothing. `FunctionCodeBlock` +4 015 767, `Object` + 88 971.

### Top retainers and their paths (heavy run, daemon's after snapshot)

The five largest new strings are the run's tool output — 524 304 bytes each:
524 288 payload characters (two of the 262 144-character output chunks one
`call-out` row carries, joined into one string somewhere between the stream and
the record — the join site is not what this measurement pins) plus the string
header. Every one of them walks up the same way:

```
— string "0123456789abcdef\n…" (524 304 bytes)
    text ▸ Object            the journal row of the call-out (`{ id, t, name, at, text }`)
    [461] ▸ Array            the walked rows array of one journal file
    rows ▸ Object            journalWalked's value — `{ size, rows }` per file
```

(Same shape for indices 441/431/421/400 — one per call's output. The chain
ends there not because the walk is wrong but because the next link is the
WeakMap's, which the snapshot does not record.)

The property-edge scan of both snapshots names the suspects where their own
field names are on objects (edges in the daemon's after snapshot): `api` (2,
`Conversation` — the model history, whose tool messages carry `raw` for
piping), `content` (203, `Conversation` + message objects), `views` (121),
`messages` (6, `Conversation`), `liveBuf` (2, `Conversation`), `journalWalked`
(1, held by the module environment), `draws` (1, `LocalBrainClient`), and in
the client `rowsById`/`rowsSeq`/`draws`/`screens` (1 each, `SocketBrainClient`).

### The sizes reconcile — what each row holds (heavy run)

The heavy run offered 75 command rounds of 800 000 bytes (60 000 000 in all).
The journals record 58 completed commands (13 in the typed conversation, 45 in
the wire one) plus 6 `todo` calls. The other rounds' calls never started, and
the daemon's log says why: 21 of the run's 88 model requests were the
conversations' AUTOMATIC COMPACTION attempts (`[compact] the automatic
compaction failed … JSON Parse error: Unexpected identifier "data"`), each of
which consumes a scripted round and cannot be answered by a tool call. The
light run's history never grew enough to trigger compaction and all 75 of its
commands completed; the nowalk run records 65.

What the completed heavy-run calls leave behind, counted in the journal's own
rows:

- **46 400 000 characters in `call-out` rows** — one call's whole output as it
  arrived, chunked at the stream's own cuts (one row up to 262 144 characters;
  each call's chunks sum to its 800 000 exactly: 13 × 800 000 in one
  conversation's journal, 45 × 800 000 in the other's).
- **1 182 815 characters in `call` rows' `result`** — the framed text the tool
  returned (the output's head, the exit line, ~20 400 a call), not the whole.
  The `call` rows carry no `raw` field in this run: the whole output is in the
  `call-out` rows already.
- a few thousand in `start`/`confirm`/`answer`/`end` rows and the calls' args.

JSON escaping adds about one byte per newline — the 46 400 000 output
characters hold 2 729 411 newlines — so the walk cache's counted **50 883 878
bytes** reads as 46 400 000 + 1 182 815 + 2 729 411 + the small rows and the
JSON keys: within a percent of the count, and 311 bytes from the two journal
files on disk (50 884 189 B). The ratio to the nominal 60 000 000 is 85%
because 58 of 75 commands completed (77%): every figure here is over what the
record holds.

### What the numbers say, in one line per holder

1. **`journalWalked` (daemon) is the run's measured retainer**: the whole
   walked rows of each journal file are kept in RAM per conversation — 50 883 878
   counted bytes after three heavy turns here, and the journal's `call-out`
   rows carry each command's output whole (chunked at the stream's cuts, one
   row up to 262 144 characters) while its `call` rows carry the framed result
   (~20 400 characters a call; the rows' documented `raw` field is absent in
   this run). This is where the payload strings live: `text` on the rows it
   walked. The nowalk run turns the carrier off and the growth goes with it —
   the daemon's `«string»` delta falls from +98.7 MB to +3.0 MB. The design
   already plans this cache's bound — the measurement says the bound is worth
   its cost.
2. **The live transcript in the TUI client (`rowsById`) grows with the
   conversation and keeps whole what it mirrors** — 238 480 B across 124 rows
   in three turns here, and the light run shows the output share of it
   (52 177 B at 200-byte outputs vs 238 480 B at 800 000 — the display rows
   keep view data and call detail beside the text). `draws` shares those rows
   (56 255 B for 2 entries). Bounded by nothing today; the window the design
   decided goes here.
3. **The model history (`Conversation.api`) and the recall store are the
   payload's other seats on the model side** — the property scan finds
   `api`/`content`/`raw` on the Conversation. In these runs their share is
   small: with the walk off the whole daemon's `«string»` growth is +3.0 MB
   over 58–65 completed 800 000-byte calls (the bulky results go out as recall
   stubs — the daemon logs `[recall] 2 bulky items now go as stubs`), so the
   journal walk is where this workload's bytes sit.
4. **`loadedCache`, the client's `screens` and the in-process door's `screens`
   and `draws` held nothing this run grows**: 629 B, 0 entries, 0 entries.
   They are cheap here and still worth the bounds the design assigns them —
   a run with many conversations (what the picker shows over a day) is not
   this run.

## What the measurement does NOT explain

The issue's shape — a TUI client at ~16 GB while a daemon at ~190 MB holds the
same conversations — is **not** what this run reproduces: here the daemon's
retention (50.9 MB of journal walk in three turns) dwarfs the client's
(0.24 MB of mirrored rows), and the client's heap movement is mostly lazily
compiled code, not data. What this run does not carry over from the person's
day: hundreds of turns and conversations in one session, conversations opened
and closed across a day, images, plugin screens behind `screens`, idle hours
with the same rows re-rendered, and reconnect flaps whose `attach` replays the
transcript. So either the 16 GB sits in a carrier this run does not exercise
(the candidates are the ones named above — the transcript mirror's rows, the
draws) and grows on the person's shape rather than this one, or it sits in a
layer of the TUI this measurement does not count (flowtty's own structures:
the group diff shows `FiberNode`/`Structure` movement on every render). The
number that says which is a counted reading of `rowsById`/`draws` per
conversation **on the person's own client**, over an afternoon — the hooks
that report it are in the tree behind `FLOW_ASSIST_LEAK_COUNTS=1`. A second
thing this run cannot speak for: the gap between `heapUsed` and the snapshot's
self sums (the heavy client reads 62.8 MiB against 49.02 MiB of node self
sizes) is V8's own overhead and garbage the snapshot does not decide for us.

The tool has a size limit of its own, and it falls exactly where the person
would most want it: `loadSnapshot` reads and `JSON.parse`s the whole
`.heapsnapshot` into one value, and the analyzer builds per-node maps over it.
That is fine for the hundreds-of-megabyte snapshots of these runs and is not
possible for a snapshot of the issue's ~16 GB client — multi-gigabyte JSON
cannot be held that way. Reading that client's snapshot needs the analyzer to
stream the `nodes`/`edges`/`strings` arrays (out of this task's scope), or the
counted readings, which cost the measured process nothing.

## Where to look next (tasks 2 and 3)

- `src/server/client.ts` — `rowsById`, `rowsSeq`, `draws`, `screens`
  (the socket client's transcript and screen mirrors; `installLeakReading`
  names them in a reading).
- `src/assistant/conversation-session.ts` — `journalWalked` (measured holder
  of the run's payload strings).
- `src/server/local.ts` — the in-process door's `screens`/`draws`
  (`installLeakReading`).
- `src/plugins/assistant.ts` — `loadedCache` (its reading is a line in every
  counted run; nothing measured requires its bound yet).

## Reproducing

```
bun scripts/leak-repro.ts --tag heavy --turns 2 --calls 25 --payload 800000 --keep
bun scripts/leak-repro.ts --tag light --turns 2 --calls 25 --payload 200 --keep
bun scripts/leak-repro.ts --tag nowalk --turns 2 --calls 25 --payload 800000 --no-journal-walk --keep
bun scripts/leak-repro.ts analyze <before.heapsnapshot> <after.heapsnapshot>
```

Counted readings need `FLOW_ASSIST_LEAK_COUNTS=1` (the driver sets it for its
children). The tests for the hooks:
`bun test src/assistant/__tests__/leak-counts.test.ts`.

## Test status at the report

`bun run typecheck` is clean. The suite runs per path on this machine (one
`bun test <path>` per invocation — several paths in one invocation is one
filter to Bun and matches nothing): `src/assistant` 1353 pass, `src/loader`
217, `src/config` 122, `src/runtime` 95, `src/plugins` 2, `src/views` 188,
`src/playback` 73, `src/remote` 97, `src/server` 196, `src/cli` 21,
`packages` 45 — all green. `scripts` holds no test files (bun: "filters did
not match any test files"). `src/__tests__` (the e2e suite, 215 files):
2203 pass, 1 skip, 1 fail — the known red #156 (`plugin-chat-command.e2e`,
"a click on a row of a panel that does not follow…"). A whole-suite
`bun test ./src`-style run in ONE process starves on this machine and its
knock-on timeouts are not verdicts.
