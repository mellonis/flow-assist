# Plan — the work strip and the watched child (host)

Spec: `docs/superpowers/specs/2026-12-24-work-strip-and-watch-design.md`.
Branch: `next`. Whole-suite gate (`bun run typecheck && bun run test:gate`) once at
the end; per task only the named files.

## Task 1 — ↑ closes the strip whatever its row count

Where: `src/assistant/command-panel.ts` (`panelKey`'s `up` branch drops `rows.length > 1`),
`src/views/modals.ts` (`pickToken`: a one-row list with `upAtTopCloses` at cursor 0 still says
`↑ close`; zero rows says no pick token).
Tests: `src/assistant/__tests__/command-panel.test.ts` (the `single` case now closes),
`src/views/__tests__/modals.test.ts` (strip hint on one row), `src/__tests__/work-picker.e2e.test.ts`
(one subagent: `↑` closes the strip; two rows still walk first).
Done: `bun test src/assistant/__tests__/command-panel.test.ts src/views/__tests__/modals.test.ts src/__tests__/work-picker.e2e.test.ts`.

## Task 2 — the watch ticks while its node lives; working state line shimmers and ends with …

Where: `src/views/modals.ts` (watch state row: while `watch.working` and no `ask`, the state
text is drawn through `Shimmer` with `TOOL_PULSE`; `src/assistant/watch.ts` `watchState` or the
plugin's `watchView`: a working node's state ends with `…` when it does not already end with one),
`src/plugins/assistant.ts` (a 600 ms interval while a watch shows a node with `ended === null`,
calling `host.notify()`; cleared in `endWatch`, when the watched node ends, on session change and
on unmount).
Tests: `src/views/__tests__/modals.test.ts` (the working state line is a shimmer / carries `…`;
an ended line and a stop question keep their plain face), `src/views/__tests__/watch-state` if a
pure helper is added, `src/__tests__/subagent-watch.e2e.test.ts` (a running view's seconds move
while watched with no key pressed; the tick stops after Esc).
Done: `bun test src/views/__tests__/modals.test.ts src/__tests__/subagent-watch.e2e.test.ts`.

## Task 3 — a click folds the watched rows

Where: `src/views/modals.ts` (the watch `ScrollList` reports its layout and scroll — `onLayout`
/`onScroll`/`onMetrics` into a `watchViewportRef` the plugin owns; the row renderer gets `hover`
as the conversation's does), `src/plugins/assistant.ts` (`mouse()`: with `watchRef.current` up, a
click on a watched row carrying a fold toggles it in `watchFoldsRef` via `toggleFold`, opening a
block puts its first row at the top; a drag still copies and never folds).
Tests: `src/__tests__/subagent-watch.e2e.test.ts` (the old "a click in the watched rows folds
nothing" flips: a click folds the watched block; a drag does not), `src/views/__tests__/modals.test.ts`
as needed.
Done: `bun test src/__tests__/subagent-watch.e2e.test.ts`.

## Task 4 — the strip is a sheet inside the chat's own frame

Where: `src/views/modals.ts` — `renderChatModal` draws a `look: 'bottom'` panel inside the chat
box in the field strip's place (the field is not drawn while the strip is up): tab row, a dim
`─` rule, the list rows, the hint row; the ground is `chat.fieldBg`; no `border`, no
`borderTitle`, no absolute overlay. Height by content: tabs (1 when there are tabs and room) +
rule (1) + rows (as many as the list has, capped so the whole strip is at most `STRIP_ROWS` = 12)
+ hint (1); the list shrinks first, the tab row and the rule go before the list falls under two
rows; the chat box shorter than that gives the strip its height. `renderCommandPanel`'s strip
look keeps only what the in-frame sheet needs (or its strip branch is folded into the chat
render).
Tests: `src/views/__tests__/modals.test.ts` (no second frame; the strip's rows inside the chat's
box; a two-row list draws a short strip; a long list caps at 12; field hidden), `src/__tests__/work-picker.e2e.test.ts`
(the frame has the chat's single frame around the strip; row selection and tabs still work),
`src/views/__tests__/` measure tests (`pendingChatRows`/`chatRoom` if they counted the strip).
Done: `bun test src/views/__tests__/modals.test.ts src/__tests__/work-picker.e2e.test.ts`.

## Task 5 — the strip stays while a child is watched

Where: `src/plugins/assistant.ts` — `openKey` keeps the panel after `startWatch`/`openJobView`;
the key handler gives the strip's own keys to the panel while it is up (↑↓ cursor, `⏎` opens,
←→ tabs, `ctrl+d`) ahead of the watch branch, the rest of the keys still reaching the watch
(`details`, `end`, `x`, `y`/`n`, the stop question); with a watch up, `Esc` and ↑ on the first
row end the watch and close the strip (in the session they only close the strip); `⏎` on the
row already watched does nothing.
Tests: `src/__tests__/work-picker.e2e.test.ts`, `src/__tests__/subagent-watch.e2e.test.ts`,
`src/__tests__/subagent-requests-keys.e2e.test.ts` (as needed): the strip is still drawn after
`⏎`; ↑↓ move its cursor without switching; `⏎` switches the watch; `Esc` goes back and the strip
is gone; `ctrl+o`/`x` still work in the watch with the strip up.
Done: `bun test src/__tests__/work-picker.e2e.test.ts src/__tests__/subagent-watch.e2e.test.ts src/__tests__/subagent-requests-keys.e2e.test.ts`.

## Task 6 — the strip hides resting and ended rows

Where: `src/assistant/work-panel.ts` (`workRows` gains an `activeOnly` option, or the
plugin filters before calling: a subagent row whose detail is `sleeping`/`answered` and is
not `asking` is hidden; a shell row whose state is an ended word is hidden; ended live
subagents never reach the tree, so nothing else); `src/plugins/assistant.ts` (the strip's
`rows()`/`tabs()` read one `activeOnly` flag that starts true, `a` toggles it, the tab
labels count shown rows and say `+N` hidden; the strip's hint names `a all` while anything
is hidden; the `↓` door still opens on any row — a session with only sleeping children
still shows its strip with the tab counts).
Tests: `src/assistant/__tests__/work-panel.test.ts` (hidden rules: sleeping/answered/ended
hidden unless asking; `+N` counts), `src/__tests__/work-picker.e2e.test.ts` (a sleeping
child is not a row; `a` shows it; an asking one is always shown; a shell that ended is
hidden).
Done: `bun test src/assistant/__tests__/work-panel.test.ts src/__tests__/work-picker.e2e.test.ts`.

## Task 7 — a session switched to keeps its place

Where: `src/views/modals.ts` — the conversation list is mounted per session (a `key` on
`ChatMessages`/its `ScrollBox`, from a prop the plugin passes: the session's id), and it takes a
remembered place (`rowAnchor` shape) applied once the rows are drawn (or the end when none);
`src/plugins/assistant.ts` — `applySessionView`/`restoreView`: view memory applied by the
session's id for a taken-back session and for one read from its file alike; the place of a
file-read session is handed to the list, not computed against the rows left; `leave` keeps
recording the place by session id.
Tests: `src/__tests__/view-memory.e2e.test.ts` (a session left scrolled up and then parked comes
back at its line through `/resume`, though it was read from its file; a session left at its end
comes back at its end and follows; a switch after a long session starts at the end, not at the
old offset), `src/__tests__/sessions.e2e.test.ts` as needed.
Done: `bun test src/__tests__/view-memory.e2e.test.ts src/__tests__/sessions.e2e.test.ts`.

## Task 8 — docs

Where: `docs/usage.md` (The hint row and the work strip; The work picker; Watching a subagent or
task: the strip inside the frame, height by content, ↑ close on any list, the strip staying
while watching, Esc/↑ back, click folding, the tick), `AGENTS.md` (~line 317: the strip's height
and place), `docs/internal/agents/ask-children-spec.md` (watch keys / strip).
Done: `bun test src/__tests__/docs.test.ts src/__tests__/docs-agents.test.ts` (if present).

## Task 9 — the chat does not jump a line while the first thinking streams

Seen by the person in the TUI (panel mode, a full transcript that already scrolls): while the
FIRST thinking of a turn streams, the chat draws one line more than it does a moment later —
then that line is gone and the content above it jumps (the transcript is anchored at its end,
so a row added or removed moves every line). A rig probe (a full transcript of six turns, the
reasoning delivered in twelve timed chunks, `src/__tests__/tmp-probe-thinking.e2e.test.ts`,
now deleted) did NOT show the drop: rows went 2 → 5 → 8 (at the answer), with no shrink — so
the row lives somewhere the scripted model does not reach, or on a shape the rig did not take.

Where to look first: `src/views/modals.ts` — the live round's rows: `buildMessageRows` (the
`m.reasoning`-only branch ~1567 vs the reasoning segment ~1606, their `gap: true` rows),
`groupedRows`/`adopt` (the `▸ + 1 thought` summary arriving and its latch), `thoughtDone`, and
the switch from a live round to the committed answer/step; `src/assistant/conversation-turn.ts`
`paintStream` (what the message holds while reasoning streams: `reasoning` AND `parts`) and
`onLiveCommit`; `src/plugins/assistant.ts` `watchView`/`chatRows` inputs if the watch is up.
The suspect is a row that exists only while the round is live — a thought header or its gap
counted twice, the `m.reasoning` branch and the parts branch both drawing, or the group
summary standing beside its own header until the round settles.

Acceptance: from the turn's first reasoning chunk to its end the transcript's row count never
drops when the thinking settles: the rows the first thinking draws are still there (or were
never drawn); nothing above moves by a row when the thought ends. Pin it in
`src/views/__tests__/modals.test.ts` (`chatRows` for a live reasoning-only assistant message
and for the same message settled give the same rows / the same count) and, if a live frame can
be held, in a new `src/__tests__/thinking-rows.e2e.test.ts` (a `thinking` + `hold` script on a
full transcript: the transcript's rows before and after the answer are the same length).
Done: `bun test src/views/__tests__/modals.test.ts` plus any new e2e file.

## Task 10 — the round-cap line names the key that stopped it

Reported by the person: a background task stopped at 12 rounds showed
`stopped after 12 rounds (ai.maxRounds) — ⏎ continue · last: read_file {…}`, so a raised
`ai.maxRounds` looked ignored. A background task (`turnShape` `task`, `taskCap: true`) is
capped by `ai.taskRounds` (default 12), not `ai.maxRounds` — `conversation-turn.ts:99,699` —
but the words hardcode `ai.maxRounds` in every place that says it: the chat's limit row
(`src/views/modals.ts:1669`), the model's own round-cap note (`src/assistant/system-prompt.ts:20`),
the journal's `roundLimit` line (`src/assistant/journal.ts:611`) and the one-shot's stderr
(`src/assistant/oneshot.ts:44`). The message also passes no word of which cap applied.

Where: `src/assistant/agent.ts` — the round limit result carries which key bounded it (a
`limitKey?: 'taskRounds' | 'maxRounds'` set where `maxRounds` is chosen, or the caller stamps
it: `conversation-turn.ts` knows `shape.taskCap`); `conversation-turn.ts` stores it on the
message (`roundLimitKey`) and passes it to `roundCapTurn`; `modals.ts` draws
`(${m.roundLimitKey === 'taskRounds' ? 'ai.taskRounds' : 'ai.maxRounds'})`; `journal.ts`,
`oneshot.ts`, `system-prompt.ts` read the same key.
Tests: `src/assistant/__tests__/agent*.test.ts` or `src/__tests__/round-cap.e2e.test.ts` (a
session turn still says `(ai.maxRounds)`); a background-task cap test in
`src/__tests__/background.rig.test.ts` / `subagent-verbs.rig.test.ts` saying `(ai.taskRounds)`;
`src/assistant/__tests__/system-prompt*.test.ts` if present.
Done: `bun test src/__tests__/round-cap.e2e.test.ts src/__tests__/one-shot-conversation.e2e.test.ts`
plus the task-cap test file.
