# Basket C — the flaky family: report

Branch `flake-c`, base `12e9b10` (master tip). Every gate below is the six-file family
(`answer-anchor`, `turn-order`, `chat-modes`, `exit-keys`, `perf`, `subagent-left.rig`),
99 tests per run; "load" is six `while :; do :; done` loops beside the run. The full
matrix is `.superpowers/basket-c-matrix.md`.

## Status

The six files are deterministic: **5/5 runs green under load and 3/3 dry on the final
tree after the last wave** (`236085d` + `9f0865a`, 99/99 each). The family's baseline
moves from 15–18 floating names to **0**. `subagent-left` is unchanged and never
failed (evidence below). The two candidates: SIGTERM is a real product race, fixed and
proved; "the last twenty" did not reproduce (30+ honest attempts), and the premise
hardening there is a HYPOTHESIS, not a reproduced failure.

## The family — root cause (class b, test waits on time)

`c04fcde` put the streamed text behind `LIVE_REDRAW_MS` (200 ms) in
`src/assistant/coalesce.ts`: deltas accumulate and are painted once per window. The
tests read `ui.backend.lastFrame` after `settle(20)` (~80 ms) or a key press (~40 ms) —
before the window that carries the text they assert on. Every diff is a *missing*
needle (the frame shows the previous step or an empty row), never a duplicated or
misplaced row, so the product is not losing content; the wait is on a count of hops
while the painted state arrives later. That is the redraw/streaming race the pile
remembered, and it is exactly the c04fcde window.

No timeout grew. Each affected read now waits on the screen's own state: the text the
test is about (`shown`) or the turn's end (`turnOver`), with the wait naming itself on
give-up. One extra event wait was added where a test paged before the second window had
landed, and one where a release had to wait for the next request (`model.requests`).

Commit `c97df18` — `test: read a streamed frame after it is drawn, not after a count of
settles` (5 files, no product change). A follow-up `9c383f4` waits for the model's own
next hold before releasing it in the two multi-round tests (a request is recorded a
moment before its stream reaches that hold).

Per name (all class b, all fixed by `c97df18`):

| name | what the wait is now |
|---|---|
| answer-anchor: a long answer stops at its first line… | `answer line 01` drawn / turn over |
| answer-anchor: a person who scrolled up… | `answer line 01` drawn / turn over |
| answer-anchor: back at the end mid-answer… | `answer line 01` drawn / `answer line 40` drawn |
| answer-anchor: the chat opened again mid-answer… | `answer line 01` drawn / `answer line 40` drawn |
| answer-anchor: back at the end by the wheel… | `answer line 01` drawn / `answer line 40` drawn |
| answer-anchor: an anchored round that turns into a step… | `round one 01` drawn / second request / turn over |
| answer-anchor: background result under an anchored answer | requests 3 + `answer line 01` drawn / turn over |
| answer-anchor: background result under a short answer | the result row drawn |
| turn-order: open: every round stays exactly where it was drawn | each round's text before its `look()` |
| turn-order: step: a step's text stays in full… | each round's text |
| turn-order: the answer gets its ƒ… | each round's text |
| turn-order: a Next: line is its step… | `read app.ts` / second request / `Three entries.` |
| turn-order: Esc mid-round… | `There are three entries,` drawn |
| turn-order: Esc on a round that began with its Next:… | `read the file.` drawn |
| turn-order: Esc on a round known to carry a call… | `Now I count them.` drawn |
| chat-modes: the chat goes on streaming while the plugin has the keyboard | `Half` / `Half and the rest.` |
| chat-modes: /mode window gives the window… | `Started` / `Started and finished.` |
| exit-keys: Ctrl+C while an answer is coming… | `Looking,` / `stopped (^c)` |
| exit-keys: Ctrl+Z … ends the turn | `done.` |
| exit-keys: a failed turn does not send the queue | `upstream is down` |
| perf: typing while a turn runs… | `working on it` drawn |

`subagent-left` (the seventh file, 7 tests) has no per-name fix: it never failed in 5
base runs alone (7/7, no load) and 5 loaded family runs (99/99 each, its 7/7 included);
unchanged; covered by the aggregate gate. The last fixed settles in `turn-order` and
`answer-anchor` (fold and mode reads) became event reads in `9f0865a`, with the rest of
the family untouched by that commit.

Evidence: before the fix, 17/16/17 failures in three loaded runs; after `c97df18`,
99/99 in five loaded and three dry runs; on the final tree after `9f0865a`, 99/99 in
three dry runs and five loaded runs (matrix, "After c97df18" and "Final tree"). The
compiled binary's own check, `FLOW_ASSIST_BINARY_TEST=1 bun test
src/__tests__/binary.test.ts`, passed 8/8 in 1.82 s on the same tree.

## Candidate: `packages/remote` "a --serve plugin … ends on SIGTERM" — class a (product race)

`serveConnections` called `Bun.listen` (which creates the unix socket) **before**
`process.on('SIGTERM' | 'SIGINT')`. A host that can see the socket can stop the process
right then; in that window the signal took its default action — the process ended *by*
the signal but `finish` never ran, so the socket file stayed behind. The test's last
assertion is exactly that file's absence, and the window widens under load (it did not
reproduce in 30 single-test runs on this machine, so the race was proved from the code
instead, with a planted test):

- on the base, `process.listenerCount('SIGTERM')` measured **at `Bun.listen` time** is
  `0`;
- after the fix it is `before + 1` — the count measured before the server starts, plus
  its one SIGTERM listener — and the planted test fails on the old ordering and passes.
  The start's own promise is awaited, so a listen failure fails the test.

Commit `5959895` — `fix: a --serve server can be stopped the moment its socket is
visible` (listeners installed before the socket exists, removed if the listen throws;
`serve.test.ts` gains the planted ordering test). Evidence: `serve.test.ts` 5/5 under
load, 3/3 dry (10/10 each); the whole `packages` suite 42/42.

## Candidate: `shell-job.rig` "the last twenty" — class b (test premise), not reproduced

This name never failed in this environment: 30 single-test runs under 12 CPU loops,
the whole file 5× under 8 loops, two concurrent copies of the file under 12 loops, and
four concurrent copies of the test under 12 loops — all green. I could not reproduce
the 2/3 report here, so the work is code-read (stated in the matrix).

**HYPOTHESIS (no reproduction, no failing diff):** this is a code-read guess at the
cause, not a demonstrated one. The test assumed these non-events were the cause:

1. its `start` helper required every job's process group to be *alive* when it
   returned. That is right for a job a test kills (`sleep …`), but wrong for `true`,
   which is allowed to be gone before the first look; a legal end was read as a broken
   start. The helper now takes a per-call `mayEnd`, so the `sleep 30` jobs keep the
   alive-at-return pin.
2. before killing the kept job it waited for `total > 0` — any output — then asserted
   the whole buffer line `kept\n`. The line is now awaited whole; the kill cannot cut
   the premise.

Commit `d2d93e3` — `test: a background job may end before its first look, and its line
is read whole`. No timeout grew. Evidence: whole file 5/5 under load, 3/3 dry (22/22
each). **Residual:** unproven in this environment — the reported 2/3 could not be
reproduced, so this is the one name whose flake rate is not directly demonstrated
fixed; the changed premises are the only ones in the file that are not events, and the
change is a hypothesis, not a fix proved by a failing diff.

## Names outside the basket (reported, not chased)

`bun test ./src ./scripts` (4242 tests) on the tree before the last wave: **4235 pass,
1 skip, 6 fail**. The six family files passed in that same run. No base full-suite
baseline exists, so these are **not claimed "new"** — they are simply outside the
basket's scope. The reviewer classified each by the file:line that failed:

| file:line | name | class |
|---|---|---|
| `src/__tests__/diff-panel.e2e.test.ts:1303` | `? opens the help and q closes the viewer` | b |
| `src/__tests__/diff-panel.e2e.test.ts:1419` | `every key the hint row advertises acts` | b |
| `src/__tests__/plugin-chat-command.e2e.test.ts:185` | `a click on a row of a panel that does not follow moves the cursor without reading the plugin's rows` | b |
| `src/__tests__/hover.e2e.test.ts:159` | `a move is never a key: it redraws no plugin, disarms no Esc, answers no y/n, and a click with a move inside its cell is still a click` | b |
| `src/__tests__/subagent-watch.e2e.test.ts:187` | `a child past the screen's 20-child draw budget names the budget in its watch — a withheld row list is never silent` | d (5 s wall-clock, 21 boots) |
| `src/remote/__tests__/transport-stdio.test.ts:77` | `a child that ignores SIGTERM is ended by SIGKILL, and is really gone` | b/c (process readiness) |

They are outside the basket's scope; they are recorded here and in the matrix, not
fixed or chased.

## Status summary

| family | before | after |
|---|---|---|
| answer-anchor / turn-order / chat-modes / exit-keys / perf / subagent-left | 15–18 floating names | 0 (5/5 loaded, 3/3 dry, final tree + `9f0865a`) |
| shell-job.rig "the last twenty" | reported 2/3, not reproducible here | 5/5 loaded, 3/3 dry; premise change is a hypothesis |
| packages/remote `--serve … SIGTERM` | green isolated, race in code | fixed; 5/5 loaded, 3/3 dry |


## Concerns

- The six-file family is green because the waits now watch the screen; if a real
  product regression ever stops painting a round, the waits fail loudly with the text
  they waited for (not a silent pass).
- The 200 ms window itself is untouched: it is the design c04fcde chose, and no budget
  number moved in this ticket.
- "the last twenty"'s residual is honest above; if it reappears on a slower machine,
  the failing assertion will now name a different premise (the count/ID assertions),
  which points at the end-list bookkeeping rather than at the start helper.
