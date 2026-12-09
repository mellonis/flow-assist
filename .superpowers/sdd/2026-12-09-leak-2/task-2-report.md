# Task 2 report — leak-2: the heavy-field window on the live transcript

Issue #166. Task 2 of the leak-2 wave, worktree `leak-2`. Brief: `.superpowers/sdd/2026-12-09-leak-2/task-2-brief.md`
(including its **Scope amendment**); design:
`docs/superpowers/specs/2026-12-09-leak-2-design.md` ("What a live conversation
keeps" + Review Focus 1–3); evidence:
`docs/internal/agents/leak-2-measurement.md`.

## What I built

**The constant and the mark** (`src/assistant/conversation-types.ts`, beside
`ChatMsg`):

- `HEAVY_KEEP_TURNS = 2` — a heavy field stays for the turn it arrived in and
  this many finished turns after it.
- `SHED = 'shed'` and `ShedMark { raw?: number }` — the field a row carries in
  place of a `raw` that was let go, holding how many characters went.

**The shedder** — `src/assistant/heavy-window.ts`, two pure functions:

- `shedViews(messages)` — the transcript the chat draws: a view record past the
  window loses `data` and carries `shed: <chars>` instead; the record's `kind`,
  `phase`, `startedAt`, `callId`, `seq`, `turn` and `rows` stay. Rows nothing is
  shed from keep their identity; when nothing is shed the list itself stands.
- `shedHistory(api, keepFrom)` — the model's history: a tool message before
  `keepFrom` loses `raw` (its content, which the model read, stays) and carries
  `[SHED]: { raw: <chars> }`.
- `historyKeepFrom(api)` — the cut for a history read from a file, by the save's
  own turn rule (`sessions.ts`'s `trimHistory`: a `user`/`bg`/`shell` message
  begins a turn).

**Where it runs** (`Conversation`): `noteTurnStart()` records the turn's place
in `api` (`apiStarts`, a ring of `HEAVY_KEEP_TURNS + 1` entries); `shedHeavy()`
replaces the two lists. Both boundaries are wired:

- `runTurn` records the start before the question joins `api`, and sheds at the
  turn's end — right before `c.persist()`, the same moment the saved copy is
  trimmed by `saveSession`/`trimScreen`;
- `applySession` sheds a history read in, with `historyKeepFrom` as the cut.

**The frame reads the mark** (`src/assistant/views.ts`): `ViewRecord.shed?: number`;
`frameView` draws one dim row — `▸ <kind> · its data is no longer kept (<n>
characters let go)` — before it looks for a renderer. The chat's gutter mark is
skipped for such a record (`src/views/modals.ts`): a missing exit code must not
read as a failure mark.

**The journal read-back (the scope amendment)**:

- `findToolResult` (`src/assistant/tool-results.ts`) takes a `journalRaw` port.
  A shed row whose data the journal has pipes those bytes unchanged; a journal
  with none (no journal, a line without `raw`) answers in words naming the call
  and what is missing.
- `agent.ts` reads the port from `toolCtx.journalRaw` (destructured out of the
  tools' ctx like `toolResultHistory`) and hands it to the lookup.
- `conversation-turn.ts` provides it: the last `call` journal row of that id for
  the conversation's own journal (`journalRows(journalId)`), whose `raw` is the
  tool's whole data.

**The mark stays host-side**: `withAttachedImages` takes `SHED` off a round's
copy of the history exactly as it takes `raw`/`rawOmitted`, so no provider sees
it (`apiHistory` builds later turns' copies from known fields alone). The pipe
test asserts no request carries it.

**Display** is otherwise untouched: the row's content, the step text, the
block's place and its stub are drawn; nothing a reader already has moves.

## Tests — `src/__tests__/display-window.rig.test.ts` (6)

A `conversationRig` with one guest plugin: `heavy_result` returns
`{ text, raw }` (the raw a later `stdinFrom` pipes) and `heavy_view` opens a
`console` block whose data is its output.

1. **a shed call's raw pipes from the journal intact** — after the window the
   row carries `shed.raw` and no `raw`; `run_command` with `stdinFrom` on that
   call runs after the y/n and `wc -c` prints exactly the returned data's
   length; the row still reads as its stub afterwards, and no request carries
   the mark.
2. **a shed call no journal can answer reads as gone, never silence and never
   the bytes** (the miss path, `sessions: false`) — no y/n is parked, the tool
   result starts `ERROR:`, names `"call_0"`, says the data was let go and that
   there is none to read back, and carries no payload bytes.
3. **shedding replaces the list, it never edits a row in place** — the list and
   the shed row are new objects, a row/record a drawn layout holds keeps its
   fields, the new record has `shed` and no `data`, and exactly
   `HEAVY_KEEP_TURNS + 1` blocks keep theirs.
4. **a view record sheds its data and keeps the rows it drew** — the rows drawn
   before the shed still hold the output and the command; a fresh layout draws
   the stub (no output), with no outcome mark.
5. **heavy fields stop at `HEAVY_KEEP_TURNS`** — a 10-turn conversation: each
   turn's result raw is present only for the newest three turns, the older ones
   carry the mark; the view records behave the same, exactly three keeping data.
6. **a session file that holds every turn is read in with its window** — the
   saved file is edited to re-add `raw`/`data` to every turn (a file without
   the window), then reopened: the read-in cuts it to the newest three turns.

## Test status

`bun run typecheck` clean (host and tests). Per-path runs on this machine (one
`bun test <path>` per invocation — several paths in one invocation is one
filter to Bun and matches nothing):

| path | result |
|---|---|
| `src/__tests__/display-window.rig.test.ts` | 6 pass / 0 fail |
| `src/__tests__/images.e2e.test.ts` | 13 / 0 |
| `src/__tests__/recall.e2e.test.ts` | 8 / 0 |
| `src/__tests__/sessions-per-project.e2e.test.ts` | 10 / 0 |
| `src/__tests__/stdin-from.e2e.test.ts` | 4 / 0 |
| `src/__tests__/live-views.e2e.test.ts` | 15 / 0 |
| `src/__tests__/chat.e2e.test.ts` | 28 / 0 |
| `src/__tests__/chat-modes.e2e.test.ts` | 47 / 0 |
| `src/__tests__/sessions.e2e.test.ts` | 16 / 0 |
| `src/__tests__/session-picker.e2e.test.ts` | 19 / 0 |
| `src/__tests__/headless-session.e2e.test.ts` | 13 / 0 |
| `src/__tests__/view-memory.e2e.test.ts` | 13 / 0 |
| `src/__tests__/chat-context.e2e.test.ts` | 14 / 0 |
| `src/__tests__/brain-daemon.rig.test.ts` | 87 / 0 |
| `src/__tests__/subagent.rig.test.ts` | 28 / 0 |
| `src/__tests__/background.rig.test.ts` | 12 / 0 |
| `src/__tests__/fold-inherit.rig.test.ts` | 4 / 0 |
| `src/__tests__/stopped-row.e2e.test.ts` | 3 / 0 |
| `src/__tests__/detached-save.rig.test.ts` | 2 / 0 |
| `src/__tests__/shell-person.rig.test.ts` | 14 / 0 |
| `src/__tests__/pager.e2e.test.ts` | 16 / 0 |
| `src/__tests__/ask-person.rig.test.ts` | 5 / 0 |
| `src/__tests__/subagent-watch.e2e.test.ts` | 44 / 0 |
| `src/__tests__/plugin-chat-command.e2e.test.ts` | 27 / 1 (the known #156 red) |
| `src/assistant` (94 files) | 1354 / 0 |
| `src/views` | 188 / 0 |
| `src/server` | 196 / 0 |
| `src/loader` | 217 / 0 |
| `src/runtime` | 95 / 0 |
| `src/playback` | 73 / 0 |
| `src/plugins` | 2 / 0 |
| `src/config` | 122 / 0 |
| `src/cli` | 21 / 0 |
| `packages` | 45 / 0 |
| `src/assistant/__tests__/tool-results.test.ts` | 16 / 0 |
| `src/assistant/__tests__/sessions.test.ts` | 73 / 0 |
| `src/assistant/__tests__/conversation-session.test.ts` | 28 / 0 |
| `src/assistant/__tests__/conversation-rows.test.ts` | 3 / 0 |
| `src/assistant/__tests__/conversation-snapshot.test.ts` | 4 / 0 |

Also run as one path: `bun test ./src/__tests__` (the e2e suite, 216 files) —
see "The whole e2e path" below.

Known reds: `plugin-chat-command.e2e` is the wave's #156 red (27 pass / 1 fail
standing alone, the same failure the whole-path run shows); `chat.e2e` "a slash
command completes inline" passed in the run above. `src/remote` and the
`plugins-available/` plugins' own suites are untouched by this change and were
not run.

## The whole e2e path

`bun test ./src/__tests__` — **2208 pass, 1 skip, 2 fail** across 216 files
(838 s, one process). The two reds are not this change's:

- `plugin-chat-command.e2e` — "a click on a row of a panel that does not follow
  moves the cursor without reading the plugin's rows": the wave's known red
  (#156). It fails the same way standing alone (27 pass / 1 fail).
- `pager.e2e` — "the pager is a reader: typing, ⏎, ^o and a click inside it
  change nothing, and nothing is sent": green standing alone (16 pass / 0 fail,
  10.3 s). A load flake of a single-process run, the shape Task 1 recorded; the
  named load flakes stand alone green too (`brain-daemon` 87/0, `ask-person.rig`
  5/0, `subagent-watch` 44/0).

## Commits

Base: `6f11c32` (Task 1's record plus the design's scope amendment).

- `af7c7ec` — the window, the shedder, the journal read-back, the tests.
- `cca400c` — the mark taken off a round's copy (found while reviewing the
  wire path; one test assertion added), and two comments in the module.
- this report.

## Choices a reviewer must see

1. **The shedder's name and module**: `shedViews` / `shedHistory` (+
   `historyKeepFrom`) in `src/assistant/heavy-window.ts`. Constants beside
   `ChatMsg` as the brief asked.
2. **Where the window's size counts**: at each turn boundary the newest
   `HEAVY_KEEP_TURNS + 1` turns keep their heavy fields. A turn that is live
   adds its own turn key on top until its boundary, so during a turn the list
   can hold up to `HEAVY_KEEP_TURNS + 2` turns' data; at rest it holds
   `HEAVY_KEEP_TURNS + 1`. This keeps the design's "live turn + two completed"
   true at every boundary and matches the plan's "the newest three do".
3. **Turn clocks, not turn numbers.** The transcript's window is keyed by where
   a record's `turn` stands in the list (`shedViews`), so a restored session
   (whose `c.turn` restarts) is windowed the same way. The api's window is keyed
   by `apiStarts` (positions recorded by `noteTurnStart`); a history read from a
   file is cut by the save's own `trimHistory` turn rule, so no ordering
   assumption crosses a restore.
4. **The saved copy follows the live list** — the shed rows are what
   `saveSession` writes (trimScreen itself is untouched), so a restart does not
   load the data back. A record's `shed` mark rides the session file.
5. **A `!command`'s block** is a view record like any other and its data is
   windowed with the turn it belongs to: after the window its drawn block is the
   stub. Its text is still in the row's `content` and the journal's `shell-out`
   lines. This follows the design's "a view record's data" without a special
   case; a reviewer who wants the person's own commands exempt would say so.
6. **A run of `!command`s between turns** shares the newest turn's key, so it is
   kept with that turn (the window is counted in turns, not in commands).
7. **`journalRaw` reads through `journalRows`**, i.e. the `journalWalked` cache
   Task 3 bounds; a shed pipe is rare (a model call that names an old id).
8. **Not windowed**, on purpose: a `!command`'s model-side `shell` message
   content (recall stubs it), the api's `images` refs, `parts` (already capped),
   a row's content and steps.

## What I did not do

- No change to `journalWalked` (the measured retainer is Task 3's).
- No "while I am here" fixes. `trimScreen`, `RAW_MAX`, `VIEW_DATA_MAX` and the
  model wire are untouched.
- No counted reading was taken (`FLOW_ASSIST_LEAK_COUNTS=1` is optional in the
  brief). The window's effect is pinned by shape in the tests: a 10-turn
  conversation keeps three turns' `raw` (≤ 3 × `RAW_MAX`) and three blocks'
  data (≤ 3 × `VIEW_DATA_MAX`) instead of ten.
