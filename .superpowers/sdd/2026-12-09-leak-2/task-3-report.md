# Task 3 report — bounded `journalWalked`, evicted `screens` and `loadedCache`

Task 3 of the leak-2 wave (issue #166). Worktree
`/Users/gilmullin.ruslan4/.local/share/opencode/worktree/d9f5a2/leak-2`, branch `leak-2`.
Base: `5eab4ae` (Task 2 complete).

## What was built

### 1. `journalWalked` keeps a tail (`src/assistant/conversation-session.ts`)

The cache behind `Conversation.journalRows(from)` used to keep every row of every journal
file it ever read — the measurement's measured retainer: **50 883 878 B after three heavy
turns in 606 rows** (`docs/internal/agents/leak-2-measurement.md`).

- `JOURNAL_WALK_TAIL = 2000` — the newest rows kept per file; oldest dropped first.
- `JOURNAL_WALK_MAX_BYTES = 8 * 1024 * 1024` — the same tail bounded in the walk's own
  unit (JSON bytes per file).
- The cache entry carries the kept rows, each row's JSON size and their sum; `trimWalk`
  drops from the front while either bound is exceeded. The newest row is always kept,
  however large (a `call-out` row can reach `JOURNAL_LINE_MAX`).
- `journalRowsWholeTo(c, from)` / `Conversation.journalRowsWhole(from)` read the file
  whole and keep nothing: the miss path.

**A choice a reviewer must see — the byte ceiling, a second constant beside the brief's.**
The plan fixes `JOURNAL_WALK_TAIL = 2000` **rows**, and `docs/internal/agents/leak-2-measurement.md`
fixes the number it must bound: 50 883 878 B in **606** rows. 606 < 2000, so the row tail
alone leaves the measured run's retainer whole — Task 4's after-run would show no change
and the wave's headline fix would prove nothing. The design's decision is "a **bounded**
tail per conversation (a named constant)"; the bound the retainer needs is bytes. I kept
the row tail exactly as specified and added the byte ceiling as its other half, with a
test (`the walk keeps a byte ceiling as well as its row tail`) that fails on rows alone:
200 `call-out` chunks of 64 KiB are 12.8 MB and only 200 rows, and the tail keeps
≤ 8 MiB of them. Cost if the reviewer disagrees: delete the constant and the `bytes`/
`sizes` fields; the row tail stays.

### 2. The miss path answers, never silently (the tail's contract)

Two consumers read through the walk; both now take a lazy whole-file fallback:

- `journalReceipts(rows, older?)` (`src/assistant/receipts.ts`) — indexes the tail once;
  a ref the tail does not answer indexes the whole file once and answers from it. A
  result found in the tail still wins (the newest result for a reused id).
- `journalCallRaw(rows, id, own, older?)` (`src/assistant/tool-results.ts`) — scans the
  tail; only when the tail holds **no `call` line with that id at all** does it scan the
  whole file. A call found with no data (`raw: null`, an omission note) answers null and
  is not looked for again.
- `src/assistant/conversation-turn.ts` wires both:
  `journalReceipts(c.journalRows(id), () => c.journalRowsWhole(id))` and
  `journalCallRaw(..., () => c.journalRowsWhole(id))`.

Why lazy and not "rows are the whole file, cache the tail": the walk exists so a `todo`
claim check does not re-parse a 50 MB journal on every call; reading whole on every call
is exactly what the measured `FLOW_ASSIST_LEAK_NO_JOURNAL_WALK=1` run does. The fallback
runs only on a miss (a call/receipt older than 2000 rows), a rare path whose transient
whole-file parse is the nowalk path's normal cost.

The receipt case has one wrinkle the test pins: the tail holds the **in-flight**
`call-start` of the very call that cites an older result (a provider reuses `call_0` per
response). A resolver that trusts `started` alone answers "no recorded result yet"; the
fallback's recorded result wins, which is the "latest recorded result" rule the module
documents.

### 3. `screens` — live names plus `SCREENS_OVERFLOW` (`src/server/local.ts`)

- `SCREENS_OVERFLOW = 64` (names).
- `pruneScreens()` keeps every name a live conversation answers to as a screen id — the
  pinned id, its `sessionId` and its process key, the same three `screenItems` reads —
  plus the 64 names that left most recently; the name that left longest ago goes first.
  An upload touches its own key, and `unwatch` re-seats the leaving conversation's screens
  at the newest end before the drop, so the order is last use and last leave, never first
  upload.
- Called from `setScreen` (the only way the map grows) and from `unwatch` (the client's
  close path: the registry's `closed` event reaches it through the watch, and `sync`
  reaches it for a conversation closed before it was watched). The parked-session screen
  the design protects is kept within the overflow: a reopen under the same name still
  reads it, and the next upload replaces it.

### 4. `loadedCache` — one entry per live conversation (`src/plugins/assistant.ts`)

- `LOADED_CACHE_OVERFLOW = 0`.
- `pruneLoaded(cache, live, keepLeft = LOADED_CACHE_OVERFLOW)` drops every entry whose
  conversation is not in `live`.
- Wired with `client.subscribe(...)`: the registry's close reaches the screen as the
  brain's list moving. The names kept are a conversation's own id **and** its
  `sessionId` — the chat names a conversation by either (a first snapshot before the
  session existed keeps the client's key). The callback returns early while the map is
  empty, so an idle chat pays no `snapshot()` build.

## Tests — `src/__tests__/memory-bounds.rig.test.ts` (new)

| # | Test | What it pins |
|---|---|---|
| 1 | `a receipt past the walk's tail reads the row from the journal file` | `JOURNAL_WALK_TAIL = 2000`; after 2001 rows the tail holds 2000 and no `call_0` `call` row; a `todo complete` citing it is accepted (Review Focus 4) |
| 2 | `the walk keeps a byte ceiling as well as its row tail` | `JOURNAL_WALK_MAX_BYTES = 8 MiB`; 12.8 MB of chunks in 200 rows are kept under 8 MiB; the newest row survives |
| 3 | `a shed call older than the walk's tail still pipes its raw whole` | a shed call outside the tail pipes its `raw` from the journal file intact (Review Focus 1 × the tail) |
| 4 | `the uploaded screens keep the live names and SCREENS_OVERFLOW of the left ones` | `SCREENS_OVERFLOW = 64`; 100 left names → the newest 64 kept, the oldest gone; the live one kept |
| 5 | `a closed conversation keeps its screen within the overflow, and a reopen uploads again` | close → the screen is an overflow name; reopen under the same name reads it; the next upload reaches the request (Review Focus 5) |
| 6 | `the screens of the sessions that left last outlive the ones that left first` | the overflow orders by when a session left, never by first upload: the screen uploaded first and left last survives |
| 7 | `the loaded-list projection keeps an entry per conversation the brain lists` | `LOADED_CACHE_OVERFLOW = 0` and the prune's rule |
| 8 | `a closed conversation leaves the loaded-list projection` | the real app: `/new` twice, the counted reading shows one entry, never two or three (Review Focus 5) |

### Failing before the fix (evidence each pin bites)

With the two fallbacks unwired in `conversation-turn.ts`:

```
(fail) a receipt past the walk's tail reads the row from the journal file
  - "status": "done" → "status": "pending" (no evidence)      # the tail's call-start won
(fail) a shed call older than the walk's tail still pipes its raw whole
  ERROR: run_command: stdinFrom — the data of "call_0" (heavy_result) was let go …
```

With `trimWalk` disabled:

```
(fail) the walk keeps a byte ceiling as well as its row tail
  Expected: <= 8388608   Received: 13126747
(fail) a receipt past the walk's tail reads the row from the journal file
(fail) a shed call older than the walk's tail still pipes its raw whole
```

With `pruneScreens` not called:

```
(fail) the uploaded screens keep the live names and SCREENS_OVERFLOW of the left ones
  expect(screenOf('gone-35')).toBe(0)  Received: 1
```

With the `loadedCache` subscription removed:

```
error: settleUntil: the condition never held in 400 settles: the left conversation's entry is gone
```

### Green runs

```
$ bun test ./src/__tests__/memory-bounds.rig.test.ts
8 pass, 0 fail, 30 expect() calls — Ran 8 tests across 1 file.

$ bun run typecheck
$ tsc --noEmit && bun run typecheck:tests   (clean)

$ bun test ./src/server                      196 pass, 0 fail
$ bun test ./src/assistant                  1358 pass, 0 fail
$ bun test ./src/plugins                       2 pass, 0 fail
$ bun test ./src/loader                      217 pass, 0 fail
$ bun test ./src/config                      122 pass, 0 fail
$ bun test ./src/runtime                      95 pass, 0 fail
$ bun test ./src/views                       188 pass, 0 fail
```

Targeted end-to-end files (one path per invocation):

```
$ bun test ./src/__tests__/display-window.rig.test.ts        11 pass, 0 fail
$ bun test ./src/__tests__/subagent.rig.test.ts              28 pass, 0 fail
$ bun test ./src/__tests__/loaded-list.e2e.test.ts            4 pass, 0 fail
$ bun test ./src/__tests__/journal.e2e.test.ts                6 pass, 0 fail
$ bun test ./src/__tests__/stdin-from.e2e.test.ts             4 pass, 0 fail
$ bun test ./src/__tests__/compact-handoff.e2e.test.ts        8 pass, 0 fail
$ bun test ./src/__tests__/chat.e2e.test.ts                  28 pass, 0 fail
$ bun test ./src/__tests__/chat-modes.e2e.test.ts            47 pass, 0 fail
$ bun test ./src/__tests__/subagent-ask.e2e.test.ts          30 pass, 0 fail
$ bun test ./src/__tests__/one-shot-conversation.e2e.test.ts 23 pass, 0 fail
$ bun test ./src/__tests__/sessions-per-project.e2e.test.ts  10 pass, 0 fail
$ bun test ./src/__tests__/brain-daemon.rig.test.ts          87 pass, 0 fail
```

Whole `src/__tests__` directory (one process, 217 files):

```
$ bun test ./src/__tests__
 2221 pass
 1 skip
 1 fail
 11227 expect() calls
Ran 2223 tests across 217 files. [960.19s]
```

The one fail is the known red, never this wave's — standalone it is the only failure in
its file:

```
$ bun test ./src/__tests__/plugin-chat-command.e2e.test.ts
 27 pass, 1 fail
(fail) a click on a row of a panel that does not follow moves the cursor without reading the plugin's rows
```

`pager.e2e.test.ts` (the whole-suite load flake) is 16 pass / 0 fail standalone.
`packages`: 45 pass / 0 fail.

## Choices and limits a reviewer must see

1. **The byte ceiling** (above) — the one addition beyond the brief's constants.
2. **`journalRowsTo` now returns the tail**, not the whole file. Its two callers are the
   only ones in the tree; both take the whole-file fallback. A future caller that assumes
   "all rows" is wrong by construction — the doc comment says so.
3. **The fallback reads the whole file, not a slice.** Byte-offset slicing would need
   per-row offsets the reader does not track; a miss is rare and the whole-file parse is
   the nowalk path's normal cost, kept for the life of one call only.
4. **Pruning `screens` happens on `setScreen` and on the client's unwatch**, not on a
   timer: the map grows only through `setScreen`, and a close reaches `unwatch` through
   the watch (or `sync` for an unwatched one), so the invariant "live names +
   SCREENS_OVERFLOW" holds after every operation that can change either side.
5. **The `loadedCache` test reads the counted instrumentation** (`FLOW_ASSIST_LEAK_COUNTS=1`):
   the map is a component ref with no other observable. The test sets the flag for itself
   and removes it in `afterEach`.
6. **`LOADED_CACHE_OVERFLOW` is 0** and the prune takes a `keepLeft` parameter, so the
   constant is real rather than decorative. The design says a closed conversation's entry
   is dropped, with no overflow for this map.
7. **Not done here:** the leak-repro after-run. Task 4 owns re-running
   `scripts/leak-repro.ts`; the counted reading still reports the walk's tail per file
   (`rows`, `walkedBytes`, `fileBytes`), so its after-numbers are comparable to the
   before-ones. A crude expectation from the constants: with the heavy run's two journal
   files the walk now holds ≤ 8 MiB each (≤ 16 MiB total) against the measured
   50 883 878 B, and stays flat however many turns follow.

## Fix round 1/5 (full-gate review)

The review's verdict: spec ✅, quality approved, with 1 Important and 2 convention fixes.
`JOURNAL_WALK_MAX_BYTES` is blessed and stays.

### Important — `pruneScreens` dropped by first upload, not by when the name left

`Map.set` on an existing key keeps its insertion order, so `screens`' order was the FIRST
upload: a conversation open since the start held the oldest slot among the left names and
its screen went first after its close — while the constant's doc promises "the person's
last few sessions", the ones a reopen is likeliest to read.

Fix, in two places:

- `setScreen` touches its key (`delete` then `set`): an upload is a use, so a live
  conversation's screen is ordered by last use.
- `unwatch` re-seats the leaving conversation's screens at the newest end (the names it
  answered to are collected before `ids.delete(c)`) and then prunes: the overflow orders
  by when a session LEFT, which is what a reopen reads.

Covering test — `the screens of the sessions that left last outlive the ones that left
first`: three screens uploaded `x, y, z` and left `y, z, x` with the overflow full; `x`
must survive and the longest-gone name must not. With the `unwatch` re-seat removed it
fails on `x` (the upload touch alone is not enough — the review's point):

```
$ bun test ./src/__tests__/memory-bounds.rig.test.ts -t "left last"
error: expect(received).toBe(expected)
Expected: 1
Received: 0
(fail) the screens of the sessions that left last outlive the ones that left first
```

Green with both parts:

```
$ bun test ./src/__tests__/memory-bounds.rig.test.ts
8 pass, 0 fail, 30 expect() calls — Ran 8 tests across 1 file.
```

### Convention 1 — no issue numbers in code comments

The rig test's header cited `(issue #166)`; it now cites the durable page
`docs/internal/agents/leak-2-measurement.md` instead. A scan of every file this round
touches finds no `#NNN` and no `issue #`.

### Convention 2 — a comment states the rule, never the history

`JOURNAL_WALK_MAX_BYTES`'s comment narrated what three heavy turns once held, and the
`JOURNAL_WALK_TAIL` block above said "was the measured retainer". Both now state the rule
in the present: a session left open all day appends without bound, so the walk keeps a
tail; a row count is not a byte bound (one `call-out` row carries up to `JOURNAL_LINE_MAX`),
so the tail is bounded in bytes too — the size the measurement reads it in, with the doc
link carrying the numbers.

### Round re-runs

```
$ bun run typecheck                                     clean
$ bun test ./src/__tests__/memory-bounds.rig.test.ts     8 pass, 0 fail
$ bun test ./src/server                                196 pass, 0 fail
$ bun test ./src/assistant                            1358 pass, 0 fail
$ bun test ./src/plugins                                 2 pass, 0 fail
$ bun test ./src/__tests__/brain-daemon.rig.test.ts     87 pass, 0 fail
```
