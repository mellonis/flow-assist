# Task 4 report — the after measurement, the sweep, the record

Status: DONE

Base: 3e5e059 (Task 3 complete). Worktree:
`/Users/gilmullin.ruslan4/.local/share/opencode/worktree/d9f5a2/leak-2`, branch `leak-2`.

## Commits

- `227c28e` — leak-2: the record carries the after measurement, and its three doc minors
- `c0c358c` — leak-2: the changelog names the bounds and the retainer's measured number
- the last commit of the branch — leak-2: task 4 report — the after-numbers, the sweep, the
  record (this file, added with `-f` like the other task reports; `.superpowers/` is
  gitignored)

## What ran

The reproduction of `docs/internal/agents/leak-2-measurement.md`, three runs of
`scripts/leak-repro.ts` on this tree, same options as the before runs, each with its own
fresh `XDG_CONFIG_HOME` (the driver's own isolation) and its own temp directory:

| run | invocation | typed | requests | turn ends | run directory |
|---|---|---|---|---|---|
| heavy-fixed | `--turns 2 --calls 25 --payload 800000 --keep` | true | 88 | 3 | `/var/folders/…/leak-repro-heavy-fixed-17qFwh` |
| light-fixed | `--turns 2 --calls 25 --payload 200 --keep` | true | 87 | 3 | `/var/folders/…/leak-repro-light-fixed-AW56AR` |
| nowalk-fixed | `--turns 2 --calls 25 --payload 800000 --no-journal-walk --keep` | true | 88 | 3 | `/var/folders/…/leak-repro-nowalk-fixed-il3L8o` |

The before runs are still on this machine beside them (`leak-repro-heavy-bw0zil`,
`-light-IETGlO`, `-nowalk-VVJBcN`), so both sides of every number below come from the same
driver, the same options and the same isolation. No process was signalled except the ones
each run spawned; the driver kills only its own children.

Only the driver was run; nothing else on the machine was touched. No subagents.

## The before → after numbers

### Heap (the same table as the record)

| process | run | heapUsed before | heapUsed after | self sizes before | self sizes after | reachable before | reachable after |
|---|---|---|---|---|---|---|---|
| TUI client | heavy | 45.6 MiB | 62.8 MiB → **76.5 MiB** | 44.10 → **44.17 MiB** / 104 843 → **104 853** nodes | 49.02 → **49.68 MiB** / 111 284 → **111 376** nodes | 44.01 → **44.07 MiB** | 48.58 (+4.57) → **49.31 (+5.23)** |
| TUI client | light | 45.6 | 67.3 → **75.1** | 44.09 → **44.17** | 49.25 → **49.37** | 44.00 → **44.07** | +5.07 → **+5.12** |
| TUI client | nowalk | 45.6 | 74.0 → **78.5** | 44.11 → **44.15** | 49.58 → **49.72** | 44.01 → **44.05** | +5.19 → **+5.30** |
| daemon | heavy | 9.2 | 108.8 → **88.3** | 24.36 → **24.42 MiB** / 82 146 → **82 253** nodes | 123.20 → **62.07 MiB** / 94 006 → **92 704** nodes | 24.26 → **24.32 MiB** | +5.50 → **+6.48** |
| daemon | light | 9.2 | 32.9 → **35.0** | 24.34 → **24.42** | 30.04 → **30.36** | 24.24 → **24.33** | +5.38 → **+5.61** |
| daemon | nowalk | 9.2 | 128.9 → **129.0** | 24.36 → **24.41** | 31.98 → **32.07** | 24.26 → **24.32** | +6.43 → **+6.46** |

`heapUsed` stays the least of these measures and moves with collection timing; the client's
after-value reads higher (76.5 vs 62.8) while its node self sums read 0.66 MiB higher —
and this run did more work (65 completed commands against 58), which is the whole of that
difference: 0.085 MiB of client node growth per completed command in both runs.

### Counted readings (the suspect maps)

| collection | holder | heavy before → after | light before → after | nowalk (walk off) |
|---|---|---|---|---|
| `rowsById` (transcript mirror) | TUI client | 0 → **138 rows / 266 857 B** | 0 → 158 rows / 52 533 B | 0 → 138 / 266 922 |
| `draws` (kept draws, shares rows) | TUI client | 1 178 B → 137 110 B (2 entries) | 1 196 B → 28 325 B | 1 199 B → 137 145 B |
| `screens` (last screen per name) | TUI client | 0 → 0 entries | 0 → 0 | 0 |
| `loadedCache` (assistant plugin UI) | TUI client | 1 entry / 653 B → 653 B | 653 B → 653 B | 1 entry / 657 B |
| `journalWalked` (journal walk cache) | daemon | — → **16 643 503 B** (202 rows, 2 files); was **50 883 878 B** (606 rows) | — → 157 462 B (323 rows); was 156 169 B | **absent — the map never fills** |
| door's `screens`/`draws` | daemon | 0 → 0 entries | 0 → 0 | 0 |

### What the numbers show, in words

- **The measured retainer is bounded.** The heavy run's two journals hold **57 028 408 B**
  on disk (65 completed commands, 52 000 000 output characters; the before run's 58 and
  46 400 000) and the walk caches **16 643 503 B in 202 rows** — 8 286 913 and 8 356 590
  per file, both under the 8 MiB ceiling: at this output size `JOURNAL_WALK_MAX_BYTES`
  bites long before `JOURNAL_WALK_TAIL` (2 000 rows). The before run's walk was
  50 883 878 B in 606 rows, a copy of its journals to the byte. The walk no longer mirrors
  the file; a row past the tail reads from the file, so a receipt and a shed call's data
  still answer (`src/__tests__/memory-bounds.rig.test.ts`).
- **The light run is unchanged** (157 462 B against 156 169): 323 rows of 200-byte
  outputs stay under both bounds, so the bound costs nothing on a shape that never needed
  it. **The nowalk run is unchanged** (+2 999 482 B of daemon `«string»` growth against
  +2 997 218): the carrier switch still attributes the walk, and with the walk keeping
  nothing the bound has nothing to bound.
- **The heavy-field window does not bite in this reproduction**, and the report says so:
  the typed conversation runs one turn and the wire one two, so every finished turn is
  inside the live turn plus the two `HEAVY_KEEP_TURNS` keeps — nothing is shed. The
  window's contract rests on `src/__tests__/display-window.rig.test.ts`, not on this run.
- **The client's display mirror is unchanged per command** (4.1 KB a command both sides,
  0.085 MiB of node growth a command): it is not where the payload sits — the model
  history and the journal walk are. The client's largest single new node in every run
  (before and after) is one 16 777 344-byte `ArrayBuffer` — Yoga's WASM linear memory,
  absent from the boot snapshot and the same size every time, not growth.
- **What remains unexplained** is in the record's own section: the person's client-side
  16 GB is not reproduced here and Tasks 1–3 never reproduced it either; the carriers a
  real working day exercises and these runs do not are named there (hundreds of turns and
  conversations in one session, conversations opened and closed across a day, images,
  plugin screens behind `screens`, idle hours of re-render, reconnect flaps). The wave
  bounds the carriers it measured and makes no claim about the 16 GB. The record's closing
  sentence is the collection recipe for a real day: `FLOW_ASSIST_LEAK_COUNTS=1` on the
  person's own client, two `__leakCounts()` readings an hour apart.

## The record's deferred doc minors (fixed in the same file)

1. **The call-out row cap no longer contradicts itself.** Both places say the same,
   correct thing: a `call-out` row's text is capped per stream push at 262 144 characters,
   and the flush joins consecutive pushes into one string — the 524 288-character top
   string of the before run is two pushes (the join site is not what the measurement
   pins). The holder line ("what the numbers say") uses the same wording.
2. **The residual is named as measured.** The "a few thousand" bullet is now
   **571 652 bytes** (the remainder the two figures above leave, 1.1% of the count), and
   the reconciliation sentence spells the sum out (`46 400 000 + 1 182 815 + 2 729 411 +
   571 652`).
3. **The Reproducing block carries its prerequisites**: `python3` (the driver writes and
   runs `pty-shim.py` for the TUI's real pty) and a fresh `XDG_CONFIG_HOME` per run (the
   driver makes one and points both children at it, so no live flow-assist state is read,
   written or signalled).

Two smaller edits in the same sitting: the before section's test-status heading now says
"at the before measurement" (the after sweep follows it), and "Bounded by nothing today"
reads "Bounded by nothing at this measurement" so the before record does not speak for the
fixed tree.

## CHANGELOG.md

One entry at the top of `## Unreleased`, house voice, one bound per clause with its
constant: `JOURNAL_WALK_TAIL` (2000), `JOURNAL_WALK_MAX_BYTES` (8 MiB),
`HEAVY_KEEP_TURNS` (2), `SCREENS_OVERFLOW` (64), `LOADED_CACHE_OVERFLOW` (0). The
retainer is named with its measured number (50 883 878 B → 16 643 503 B).

## The sweep

`bun run typecheck` — clean (flat and tests projects).

Per-path verdicts, one `bun test <path>` per invocation (several paths in one invocation
is one filter to Bun and matches nothing; a whole-suite single-process run starves on this
machine and its knock-on timeouts are not verdicts):

| path | verdict |
|---|---|
| `src/assistant` | 1358 pass / 0 fail |
| `src/loader` | 217 pass / 0 fail |
| `src/config` | 122 pass / 0 fail |
| `src/runtime` | 95 pass / 0 fail |
| `src/plugins` | 2 pass / 0 fail |
| `src/views` | 188 pass / 0 fail |
| `src/playback` | 73 pass / 0 fail |
| `src/remote` | 97 pass / 0 fail |
| `src/server` | 196 pass / 0 fail |
| `src/cli` | 21 pass / 0 fail |
| `packages` | 45 pass / 0 fail |
| `scripts` | no test files ("filters did not match any test files"), as before |
| `src/__tests__` | 2222 pass / 1 skip / 1 fail — the known red #156 (`plugin-chat-command.e2e`, "a click on a row of a panel that does not follow moves the cursor without reading the plugin's rows"); 217 files, the two this wave adds included |

No load flake fired in the sweep (brain-daemon "y/n from a client that died",
subagent-watch under load, ask-person.rig all green; `pager.e2e` green
standalone, as always).

## What broke

Nothing. The only red is the known one, named above; every path holds its
verdict as its own `N pass / M fail`.

## Concerns

- The reproduction exercises the journal walk's bound but not the heavy-field window (the
  scripted day is three turns; the window needs more than three per conversation). The
  record says so; the window's own rig test is its evidence.
- The run directories of both sittings are kept under the machine's temp
  (`leak-repro-*-fixed-*`, `leak-repro-{heavy,light,nowalk}-*`); they are large (57 MB of
  journals in the heavy runs) and safe to delete.
- The final whole-branch review is the controller's to open; this task leaves the branch
  at the commits above with nothing uncommitted.
