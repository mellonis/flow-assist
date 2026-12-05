# Basket C — reproduction matrix

Base: `12e9b10` (master tip), branch `flake-c`.
Load for every "loaded" row: six `while :; do :; done` CPU loops (family) or eight
(single-file stress), one `bun test` process unless a row says otherwise. The family
invocation is the six files in one run:

```
bun test src/__tests__/answer-anchor.e2e.test.ts src/__tests__/turn-order.e2e.test.ts \
  src/__tests__/chat-modes.e2e.test.ts src/__tests__/exit-keys.e2e.test.ts \
  src/__tests__/perf.e2e.test.ts src/__tests__/subagent-left.rig.test.ts
```

## Before the fix (matrix, 99 tests per run)

| run | load | pass | fail |
|---|---|---|---|
| 1 | 6 loops | 82 | 17 |
| 2 | 6 loops | 83 | 16 |
| 3 | 6 loops | 82 | 17 |

Failing names and the essence of each assertion diff:

| name | runs 1/2/3 | diff |
|---|---|---|
| answer-anchor: a long answer stops at its first line, under the pinned question, and stays there through the stream | F/F/F | `topRow` = `""` — the held round's lines had not been painted |
| answer-anchor: a person who scrolled up during the answer keeps their place | F/F/F | same: `answer line 01` not drawn after `settle(20)` |
| answer-anchor: back at the end mid-answer, the list follows again | F/F/F | frame stopped at `answer line 20`; the second window had not landed before the page-downs |
| answer-anchor: the chat opened again mid-answer follows the end it opens at | F/F/F | `answer line 01` not drawn |
| answer-anchor: back at the end by the wheel mid-answer, the list follows again | F/F/F | `answer line 01` not drawn |
| answer-anchor: an anchored round that turns into a step leaves the reader where the turn began | F/F/F | `round one 01` not drawn |
| turn-order: open: every round stays exactly where it was drawn | F/F/F | first `look()` read before round 1's text was painted |
| turn-order: step: a step's text stays in full where it was drawn | F/F/F | `rowOf('I will change b to 42.')` = -1 |
| turn-order: the answer gets its ƒ only once its round has ended | F/F/F | `Done: b is now` absent from the mid-stream frame |
| turn-order: a Next: line is its step without the token | F/F/F | `read app.ts` not drawn |
| turn-order: Esc mid-round keeps what was written where it was | F/F/F | `There are three entries,` = -1 before Esc |
| turn-order: Esc on a round that began with its Next: plan | F/F/F | `read the file.` = -1 |
| turn-order: Esc on a round known to carry a call keeps it as a step | F/F/F | `Now I count them.` = -1 |
| chat-modes: the chat goes on streaming while the plugin has the keyboard | F/F/F | `Half` absent right after Enter; later `Half and the rest.` absent after release |
| chat-modes: /mode window gives the window, /mode full the whole terminal | F/P/F | `Started` absent while the round was held |
| exit-keys: Ctrl+C while an answer is coming stops it, as Esc does | F/F/F | `Looking,` absent right after Enter |
| perf: typing while a turn runs draws no conversation row again either | F/F/F | `working on it` absent while the round was held |

Essence of every diff: the frame was read before the live-redraw window
(`LIVE_REDRAW_MS`, 200 ms, `src/assistant/coalesce.ts`) painted the streamed text. The
waits were `settle(20)` ≈ 80 ms (or a `press` ≈ 40 ms); c04fcde moved the paint behind
the window, so the wait is on a count instead of on the screen's state. No product row
was dropped: the same text appeared a moment later, and every failure is a missing
needle, never a duplicated or misplaced one.

## After c97df18 (test waits on state)

| run | load | pass | fail |
|---|---|---|---|
| 1 | 6 loops | 99 | 0 |
| 2 | 6 loops | 99 | 0 |
| 3 | 6 loops | 99 | 0 |
| 4 | 6 loops | 99 | 0 |
| 5 | 6 loops | 99 | 0 |
| dry 1 | none | 99 | 0 |
| dry 2 | none | 99 | 0 |
| dry 3 | none | 99 | 0 |

These dry 1–3 are on `c97df18`, before `9c383f4`; the final-tree dry runs below
supersede them.

## Candidate: shell-job.rig "the last twenty"

Attempts on the base, honest setups:

- single test, whole file × 6 no load: 6/6 pass
- single test × 8 under 8 loops: 8/8 pass
- whole file × 5 under 8 loops: 5/5 pass
- whole file × 2 concurrent copies under 12 loops: 2/2 pass
- single test × 30 under 12 loops: 30/30 pass
- 4 concurrent copies of the test × 12 loops: 4/4 pass

No reproduction on this machine. **Hypothesis (no reproduction, no failing diff):** the
only non-event premises were the `start` helper's demand that a job's process group be
alive (legal for `true` to be gone) and the wait for *any* output before killing a
`kept` line. Both were hardened in `d2d93e3`; the alive-at-return pin is now per-call
(`mayEnd`), so the `sleep 30` jobs keep it. 5/5 under load and 3/3 dry afterwards; on
the final tree after `9f0865a` the whole file re-ran 22/22 × 5 under 8 loops
(5.23–7.26 s), one focused run of the `mayEnd` change included.

## Candidate: packages/remote --serve SIGTERM

- single test × 30 under 12 loops on the base: 30/30 pass
- the race was proved from the code instead: `Bun.listen` created the unix socket
  before `process.on('SIGTERM' | 'SIGINT')` ran. A planted probe test measured
  `process.listenerCount('SIGTERM')` at `Bun.listen` time: **0** on the base, and
  `before + 1` after `5959895` (`9f0865a` also awaits the start's own promise, so a
  failed listen fails the test). With the old order a SIGTERM in that window took the
  default action, the process ended by the signal and the socket file stayed behind —
  exactly the assertion the test makes on a loaded machine.
- after the fix: `serve.test.ts` 5/5 under 8 loops, 3/3 dry (10 tests per run); on the
  final tree after `9f0865a`, 10/10 × 5 under 8 loops (0.786–0.814 s).

## Final tree (c97df18 + 9c383f4 + d2d93e3 + 5959895 + 236085d + 9f0865a)

Every row below is on the final tree after the last wave (`9f0865a` makes
`turn-order`'s fold reads and `answer-anchor`'s last settles event reads; no budget
changed):

| run | load | pass | fail | wall |
|---|---|---|---|---|
| 1 | 6 loops | 99 | 0 | 46.5 s |
| 2 | 6 loops | 99 | 0 | 46.5 s |
| 3 | 6 loops | 99 | 0 | 46.5 s |
| 4 | 6 loops | 99 | 0 | 46.1 s |
| 5 | 6 loops | 99 | 0 | 46.0 s |
| dry 1 | none | 99 | 0 | 45.8 s |
| dry 2 | none | 99 | 0 | 45.8 s |
| dry 3 | none | 99 | 0 | 46.0 s |

The dry trio is on this final tree with no CPU loops present (an earlier trio run
before `9c383f4`, and a first pass here that coincided with eight orphaned loops from
an interrupted stress run, are superseded, not reused). `subagent-left` (7 tests), the
seventh file in every row, was also run alone 5× dry: 7/7 each (0.45–0.51 s). It never
failed in 5 base runs alone (7/7, no load) and 5 loaded family runs (99/99 each, its
7/7 included); unchanged; covered by the aggregate gate.

Candidates, final tree, five loaded runs each, after the wave:

- `shell-job.rig.test.ts` 22/22 × 5 (5.23–7.26 s per run)
- `packages/remote/src/__tests__/serve.test.ts` 10/10 × 5 (0.786–0.814 s per run)

## Full suite on the tree before the last wave

`bun test ./src ./scripts`: 4235 pass, 1 skip (the compiled-binary test), 6 fail in
4242 tests / 363 files / 988 s. The six family files are green in that run. No base
full-suite baseline exists, so these are not claimed new; they are **outside the
basket's scope**, classified by the file:line the reviewer named:

| file:line | name | class |
|---|---|---|
| `src/__tests__/diff-panel.e2e.test.ts:1303` | `? opens the help and q closes the viewer` | b |
| `src/__tests__/diff-panel.e2e.test.ts:1419` | `every key the hint row advertises acts` | b |
| `src/__tests__/plugin-chat-command.e2e.test.ts:185` | `a click on a row of a panel that does not follow moves the cursor without reading the plugin's rows` | b |
| `src/__tests__/hover.e2e.test.ts:159` | `a move is never a key: it redraws no plugin, disarms no Esc, answers no y/n, and a click with a move inside its cell is still a click` | b |
| `src/__tests__/subagent-watch.e2e.test.ts:187` | `a child past the screen's 20-child draw budget names the budget in its watch — a withheld row list is never silent` | d (5 s wall-clock, 21 boots) |
| `src/remote/__tests__/transport-stdio.test.ts:77` | `a child that ignores SIGTERM is ended by SIGKILL, and is really gone` | b/c (process readiness) |

They are recorded, not fixed or chased: none of these files is in the basket.

The binary's own check, `FLOW_ASSIST_BINARY_TEST=1 bun test
src/__tests__/binary.test.ts`, passed 8/8 in 1.82 s on this tree.
