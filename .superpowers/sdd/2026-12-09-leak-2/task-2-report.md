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
| `src/__tests__/display-window.rig.test.ts` | 11 pass / 0 fail (5 added in fix round 1) |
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
| `src/assistant/__tests__/tool-results.test.ts` | 20 / 0 (4 added in fix round 1) |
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
5. **A `!command`'s block** is EXEMPT from the window (the person's ruling in fix
   round 1): its output is the scrollback the design's anti-goal protects, so
   `shedViews` leaves every `role: 'shell'` row's records alone. A `!command` is
   also not a turn for the window's clock, on the live ring and on the read-in
   alike.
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

---

# Fix round 1 (review: 1 Critical + 4 Important; findings 2–4 and the ruled extensions here)

Ruled to Task 3, not touched: "the named retainer (`journalWalked`) is not
fixed".

## Critical — `journalRaw` could pipe a child task's bytes

**Fixed.** The journal read-back is `journalCallRaw(rows, id, own)`
(`src/assistant/tool-results.ts`): it takes the conversation's OWN `call` line
alone. A session takes only untagged rows (a task's or a file-less subagent's
lines ride the same file tagged `task`/`subagent`); a task takes only its own
tag. Another conversation's line with the same provider id is skipped and the
scan goes on to an older line of our own. The port at
`src/assistant/conversation-turn.ts` passes the task tag
(`c.kind === 'task' ? { task: c.label } : null`). The same function carries
finding 4's guard (below).

**Covering tests** (`src/assistant/__tests__/tool-results.test.ts`):
"a child's call row is never read as this conversation's data" (the child's line
stands later with the same id; our line wins; a child-only file answers null),
"a task reads its own tagged lines alone",
"a shed result pipes only the conversation's own line; a child's is refused in
words" (a `findToolResult` with a `journalRaw` over a child-only file refuses;
the words are checked for no child bytes).

**Command:** `bun test ./src/assistant/__tests__/tool-results.test.ts`

```
 20 pass
 0 fail
 46 expect() calls
Ran 20 tests across 1 file. [38.00ms]
```

Proven on the bug (the tag/omission guards removed, then restored):

```
(fail) journalCallRaw > a child's call row is never read as this conversation's data [0.60ms]
(fail) journalCallRaw > a task reads its own tagged lines alone [0.14ms]
(fail) journalCallRaw > a line whose data the journal dropped is not the omission note [0.15ms]
(fail) journalCallRaw > a shed result pipes only the conversation's own line; a child's is refused in words [0.16ms]
 16 pass
 4 fail
```

Residual (named in the concerns): two sibling tasks that share one label and
reuse one provider id could still match each other's tag; the session case the
finding reports is exact.

## Important 2 — the window's cut went stale whenever `c.api` was replaced or restored

**Fixed.**

- `applySession` seeds the ring from the file's own messages:
  `c.apiStarts = historyTurnStarts(c.api)` (the places the newest
  `HEAVY_KEEP_TURNS + 1` turns begin at), then sheds. The next turn's end pushes
  one place and drops the oldest, so the window moves by one turn instead of
  shedding the whole restored tail.
- Both places that replace the history reset the places: automatic compaction
  (`conversation-turn.ts`'s `beforeRequest`) and `/compact`. `shedHeavy` derives
  the cut from the list when the ring is empty
  (`this.apiStarts[0] ?? historyTurnStarts(this.api)[0] ?? 0`).
- The ruled extension: a carried conversation's `drawnRows` (what its save
  writes until the chat draws it) is the shed list after the read-in
  (`if (c.drawnRows) c.drawnRows = c.messages`).

**Covering tests** (`src/__tests__/display-window.rig.test.ts`):
"a restored window keeps its newest turns through the next turn" (a whole file
reopened, then one more heavy turn: exactly `HEAVY_KEEP_TURNS + 1` results keep
their raw — the restored tail is not shed whole),
"a compaction does not move the window onto the live turn" (three turns,
`/compact`, one heavy turn: the live turn's result keeps its raw and its block
its data).

**Commands:** `bun test ./src/__tests__/display-window.rig.test.ts`

```
 11 pass
 0 fail
 115 expect() calls
Ran 11 tests across 1 file. [595.00ms]
```

Proven on each bug (patched, run, restored):

```
# seeding removed at the read-in (the ring emptied, the cut passed explicitly)
(fail) a restored window keeps its newest turns through the next turn [34.31ms]
 10 pass
 1 fail

# the /compact reset removed
(fail) a compaction does not move the window onto the live turn [52.73ms]
 10 pass
 1 fail
```

The automatic-compaction reset is the same statement in the same shape; the
explicit `/compact` is the one the test pins.

## Important 3 — `shedViews` keyed by the `turn` value, not the turn's place

**Fixed.** A turn is now a RUN of view records that share one `turn`, counted
from the end of the list; a record with no `turn` is a run of its own. A
restored session's counter restarting cannot widen the window — a new turn 1 and
a saved turn 1 are different runs because they do not stand together. The
module's header says this (it claimed the value was the key).

**Covering test:** "a turn number that restarts after a restore does not widen
the window" — three saved turns, reopened (counter restarts), one new heavy turn
stamped `turn 1`: exactly `HEAVY_KEEP_TURNS + 1` blocks keep their data, the
saved first turn is shed.

**Command / output:** as above — 11 pass. Proven on the bug (value-keying
restored):

```
(fail) a turn number that restarts after a restore does not widen the window [26.55ms]
 10 pass
 1 fail
```

## Important 4 — a journal line over `JOURNAL_LINE_MAX` yielded the omission note as `raw`

**Fixed** in `journalCallRaw`: a `call` line whose `omitted` map names `raw` has
the data no more and answers null, never the note. A note on another field says
nothing about the data and still pipes.

**Covering test:** "a line whose data the journal dropped is not the omission
note" (both sides). Proven with the guards removed (the same four-fail run as
the Critical above).

## Ruled extension — one rule for "turn" on both clocks

**Fixed.** `beginsTurn` is the person's message or a background result
(`user`/`bg`); a `!command` is not a turn. The restore rule
(`historyTurnStarts`) and the live ring (`noteTurnStart`, one entry per
`runTurn`) now agree: a command begins no turn either way. Pinned with one test.

**Covering test:** "a !command is not a turn for the window, on either side" —
three heavy turns, a `!command`, a fourth turn: the live window keeps three
turns' data; saved and reopened, the second turn's raw is still inside the
window (counting the command as a turn would have cut it away).

**Command / output:** as above — 11 pass. Proven on the bug (`shell` added to
`beginsTurn`):

```
(fail) a !command is not a turn for the window, on either side [57.99ms]
 10 pass
 1 fail
```

Residual (concern): in a restored history a mid-turn steered `user` message is
indistinguishable from a turn's first message, so the read-in may count it as a
turn and shed one turn earlier than the live ring had. Bounded by the number of
steered messages.

## Ruled extension — the person's own `!command`/`!!command` block is exempt

**Fixed.** `shedViews` returns every `role: 'shell'` row untouched (a `!command`
and a `!!command` are the same row): the output is the scrollback the design's
anti-goal protects, and the save keeps it too.

**Covering test:** "the person's own !command block is never shed" — a command,
then enough turns to move the window far past it: its block still holds its
output and carries no mark, while a model's block beside it is shed.

**Command / output:** as above — 11 pass. Proven on the bug (the exemption
removed):

```
(fail) the person's own !command block is never shed [54.34ms]
 10 pass
 1 fail
```

## Round 1 — other runs

`bun run typecheck` clean. Re-run after the fixes, all green:
`src/assistant` 1358 pass / 0 fail (94 files); `src/views` 188 / 0;
`src/server` 196 / 0; `src/__tests__/journal.rig.test.ts` 21 / 0;
`stdin-from.e2e` 4 / 0; `recall.e2e` 8 / 0; `images.e2e` 13 / 0;
`live-views.e2e` 15 / 0; `sessions-per-project.e2e` 10 / 0;
`chat.e2e` 28 / 0; `brain-daemon.rig` 87 / 0.

The whole e2e path (`bun test ./src/__tests__`) on this round is recorded
below.

### The whole e2e path, round 1

`bun test ./src/__tests__` — **2213 pass, 1 skip, 2 fail** across 216 files
(857 s, one process). The two reds are the ones the branch already carries, not
this round's:

- `plugin-chat-command.e2e` — the wave's known #156 red (27 pass / 1 fail
  standing alone).
- `pager.e2e` — "the pager is a reader…", green standing alone (16 pass / 0
  fail); the load flake of a single-process run recorded in round 1.
