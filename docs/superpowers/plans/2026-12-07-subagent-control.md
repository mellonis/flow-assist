# Subagent Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the model `list / stop / tell / close` over the children it started, always-visible child state in its prompt, and a child lifecycle where the work sleeps and any message wakes it.

**Architecture:** The verbs are one `op` on the existing `subagent` tool, reaching a `ChildControl` seam bound on the tool ctx beside `childSlots` (`conversation-turn.ts`); the machinery is the conversation's own (`Conversation.stopSubtree` = pause the tree, new `closeSubtree`, `receive`/`resume` wake turns). Sleeping children ride the session's state file; the prompt gets a `childrenBlock` beside `planBlock`.

**Tech Stack:** TypeScript 7 (NodeNext, strict), Bun 1.4 (`bun test`), React 19 + flowtty only where the picker text changes.

**Spec:** `docs/superpowers/specs/2026-12-07-subagent-control-design.md` (this plan argues from the spec; executors read both).

## Global Constraints

- `stop` = PAUSE the whole subtree (every running aborted turn keeps its partial, delivered once as `stopped:`; everything sleeps and stays addressable). `close` = END the whole subtree, refused while anything in it works. Force paths (`close('parent')`, `--force`, `clear`) are untouched.
- Wake set: a message addressed to the child and a result landing from one of its own children. Nothing else wakes a sleeping child.
- A wake turn's answer rides up as a result to `resultRecipient(child.parent)`, delivered at the owner's turn end — the person's message and the model's alike. The "results arrive at the turn's end, never mid-turn" contract stands.
- Voice: a model `tell` reaches the child framed as its parent model's words (the `answer_child` rule: never the person's words); `/subagent tell` reaches it as the person's words.
- Ownership: the model may `list/stop/tell/close` only children with `ChildSpec.by === 'model'`; a person may act on any child. The cap refusal is a host act, never the model's.
- Sleeping counts as idle in the host's bookkeeping (park, `serve --stop`, picker delete/move are not blocked by it); only a running turn (in the subtree) blocks those.
- The sleeping cap is **8** per conversation; past it a start is refused, naming what to close. A working child never counts against it.
- A sibling message is capped at **8** per sender per turn (`SIBLING_SEND_MAX`); past it the send is refused in words. Nothing travels up (a child talks up with `ask_parent` and its result) and nothing crosses conversations.
- A sleeping child persists in the session's state file and lives no longer than its session.
- House rules: tool arguments are hostile input (targets matched against live nodes/labels, never interpolated); tool state never module-level; a tool never writes the journal (`about(...)`/`StoppedBy` do it in the host code); `HOST_API` unchanged; comments in English, present tense; commit messages never carry a `Co-Authored-By` trailer; `bun run typecheck && bun test ./src ./scripts ./packages` from the host root (page the suites: full `bun test ./src` is not one sitting).

## Review Focus

- A wake turn's answer arrives at an owner that is itself sleeping or mid-turn: a mid-turn owner queues it in the inbox and it lands at that turn's end; a sleeping owner is WOKEN by the landing (one wake turn, the kept queue riding along) — never start a turn inside another turn either way. (Task 3 test.)
- `stop` racing a turn that is ending: the partial is delivered exactly once — never twice, never dropped. (Task 2 test.)
- `close` racing a grandchild that starts working between the guard and the close: refuse, no half-closed tree. (Task 4 test.)
- Save → load of a sleeping child: its messages and queue are intact and one `tell` wakes it; two saved conversations never share a child. (Task 6 test.)
- A hostile label (newline, `·`, frame-looking text) in the children block: one line per child, no injected second line. (Task 1 test.)
- A sibling message must arrive as the SENDER child's words and never read as the person's; the spin cap refuses the 9th send in one turn and resets on the next. (Task 8 test.)

---

### Task 1: The children block in the prompt

**Files:**
- Modify: `src/assistant/system-prompt.ts` (`systemParts` at :149; add `childrenBlock` beside the other block builders)
- Modify: `src/assistant/conversation-turn.ts` (`systemPromptOf` :154-156, the `sysParts` builder :305, `subagentHead` :316)
- Test: `src/__tests__/children-block.test.ts` (new)

**Interfaces:**
- Consumes: `Conversation.runningChildren()` (`src/assistant/conversation.ts:758`) → `RunningChild[]` with `label`, `kind`, `status`; `Conversation.nodeByKey`-style node keys (the child's `key`).
- Produces: `childrenBlock(c: Conversation): string` — one line per live child, `label · kind · state · node` where `state` prints `working` / `waiting` / `asks` / `delayed` for the like-named statuses and **`sleeping` for `idle`**; `''` when there is no live child. Newlines in a label collapse to spaces before formatting (hostile input). `systemParts(config, screens, memory, plan, summary, promises, children: string)` — one new trailing parameter, `children` inserted into the block set beside `plan`.

- [ ] **Step 1: Write the failing test** (`src/__tests__/children-block.test.ts`): a conversation with a task `review` (status working) and a subagent `tests` (idle) renders `childrenBlock` containing exactly the lines `review · task · working · <key>` and `tests · subagent · sleeping · <key>`; a label `"a\nb · c"` renders one line; a conversation with no children renders `''`.
- [ ] **Step 2: Run it to verify it fails** — `bun test src/__tests__/children-block.test.ts` — expected FAIL: `childrenBlock` is not defined.
- [ ] **Step 3: Implement `childrenBlock` and thread `children` through `systemParts` / `systemPromptOf` / `subagentHead`** — the block joins the parts with the same framing the plan block uses and is re-derived per round (it is passed as a string rebuilt wherever `memoryBlock()` is called today).
- [ ] **Step 4: Run tests** — `bun test src/__tests__/children-block.test.ts` PASS; `bun test src/assistant/__tests__ src/__tests__/subagent.rig.test.ts` stays green.
- [ ] **Step 5: Commit** — `git add -A && git commit -m "prompt: the live children are always on the model's desk"`.

### Task 2: Pause the tree, sleep instead of close

**Files:**
- Modify: `src/assistant/conversation.ts` (`stopSubtree` :886-903, `idle`/`endIdle` :906-1013, `stopChildren` :1034-1044, `staying` :145/:1454-1458, `receive` :961-988)
- Modify: `src/assistant/conversation-types.ts` (`StoppedBy` :103 — add `'model'`; `RunningChild.status` :433 unchanged, listings print `sleeping`)
- Test: `src/__tests__/subagent-pause.rig.test.ts` (new)

**Interfaces:**
- Consumes: `run()`'s `outcomeOf`/`ChildResult` ("a turn stopped mid-answer keeps what it had written", `conversation.ts:1470-1478`).
- Produces: `stopSubtree(glyph: string, by: StoppedBy = 'person'): boolean` — **pause**: aborts every running turn in the subtree; each aborted run yields its partial once (`outcome: 'stopped'`); every node sleeps (`idleNow`), nothing closes, `stopRequested` is no longer set (a slept child accepts messages). Returns `false` only for an already closed conversation. A sleeping target answers as a no-op `true`. `staying` is true for every started child (task and subagent, `by` either). `receive(text, origin: 'person' | 'model' | ...)` accepts `'model'` for a child the model owns and delivers it `steered` (the frame names the parent model as the author); the person's path is unchanged.

- [ ] **Step 1: Write the failing test** (`subagent-pause.rig.test.ts`): (a) a running child with a partial answer is stopped → the parent gets exactly one `stopped:` result carrying the partial, the child still takes a `takeQueued` message afterwards; (b) a child with a working grandchild is stopped → the grandchild's run aborts too and both sleep (assert `runningChildren()` shows both `idle`), neither is closed; (c) stopping an already-sleeping child returns `true` and delivers nothing; (d) a `receive(text, 'model')` lands in the child's turn framed as its parent model's words (the frame note is present, the line is not the person's), while a person's `receive` stays their plain words.
- [ ] **Step 2: Run to verify FAIL** — `bun test src/__tests__/subagent-pause.rig.test.ts` — expected FAIL (the partial delivery is absent / the child closes).
- [ ] **Step 3: Implement** — rework `stopSubtree` per the Interfaces block; keep `endIdle`/`close('park')` for the paths that truly end (Task 4's `closeSubtree`, force paths); journal the pause with `stoppedBy` as today, `'model'` now allowed.
- [ ] **Step 4: Run** — `bun test src/__tests__/subagent-pause.rig.test.ts` PASS; `bun test src/__tests__/subagent.rig.test.ts src/__tests__/subagent-stays.rig.test.ts` PASS (update only assertions that pinned the old "stop ends" behaviour; every such change is listed in the commit message).
- [ ] **Step 5: Commit** — `git commit -m "children: a stop pauses the tree, and the tree sleeps"`.

### Task 3: Wake answers ride up; tasks take their children's results

**Files:**
- Modify: `src/assistant/conversation.ts` (`run()`/`afterAnswer`/`again` :1481-1600, `resultRecipient` :1370)
- Test: `src/__tests__/subagent-wake.rig.test.ts` (new)

**Interfaces:**
- Consumes: `handTo(home, r)` (the first-answer delivery), `takeInbox`/`landInbox`, `markAnswered`.
- Produces: `again(text, turn)` delivers EVERY turn's answer through `handTo(resultRecipient(child.parent), r)` — the `turn.readResult` split is gone; `markAnswered` still marks the row. `resultRecipient` accepts a task as a destination (the "never a task" clause dies).

- [ ] **Step 1: Write the failing test** (`subagent-wake.rig.test.ts`): (a) a person's `receive` into a sleeping subagent yields a result in the session's inbox (`◆` delivery data), not just `answerPending`; (b) a task with a finished child: the child's result lands in the task and a later `tell` turn reports it upward; (c) a wake answer addressed to an owner that is itself sleeping waits in the owner's inbox and lands at its next turn end (never starts a turn during another turn — assert no `send` while `busy`).
- [ ] **Step 2: Run to verify FAIL.**
- [ ] **Step 3: Implement** per the Interfaces block; the delivery keeps `quiet: false`/`true` semantics of the first result and the fixture frames unchanged.
- [ ] **Step 4: Run** — new tests PASS; `bun test src/__tests__/subagent-stays.rig.test.ts src/__tests__/subagent-wait.rig.test.ts` PASS (the pinned "a later answer stays" assertions flip to the new rule; each flip named in the commit message). Also flip here the fixtures deferrred to this task by Task 2's review: the `task-home` routing and `leave-busy` suites (+ their error) — each named in the commit message.
- [ ] **Step 5: Commit** — `git commit -m "children: a wake turn answers upward, and a task hears its own"`.

### Task 4: The `subagent` tool verbs

**Files:**
- Modify: `src/loader/tools-core.ts` (tool def :485-486 area: `parameters` gains `op`, `target`, `text`; `case 'subagent'` :861-950 gains the op dispatch before the start path)
- Modify: `src/assistant/conversation-types.ts` (add `ChildControl`)
- Modify: `src/assistant/conversation-turn.ts` (bind `childControl` in the tool-ctx construction where `childSlots: c.deps.children` is bound, :755-780)
- Modify: `src/assistant/child-schedule.ts` (the sleeping-cap refusal beside the `ai.subagentDepth` refusal)
- Test: `src/__tests__/subagent-verbs.rig.test.ts` (new)

**Interfaces:**
- Consumes: Task 2's `stopSubtree(..., by)`, `receive(text, 'model')`, `nodeByKey`, `runningChildren`; the cap rule (Global Constraints).
- Produces: `interface ChildControl { list(): string; stop(target: string): string; tell(target: string, text: string): string; close(target: string): string }` — every method returns the tool's answer text (refusals included, never thrown). `op: 'list' | 'stop' | 'tell' | 'close'` on the `subagent` tool; a bare call (no `op`) is the unchanged start path `op: 'start'`. Resolution of `target`: a node key first, then an unambiguous label; an unknown or ambiguous target returns the listing. Ownership enforced inside `ChildControl` on every TARGETED verb (`stop`/`tell`/`close` — `list` names every child and is not gated) (a child `by !== 'model'` answers `«label» is the person's — ask them (/subagent stop)`) — model only; the person's verbs are not gated. `closeSubtree(by: 'model'): { closed: true } | { refused: string }` on `Conversation` — refused `«label» is working — stop it first` while any turn in the subtree runs. The tool description gains one honest paragraph: the verbs, the wake/answer contract ("a message is answered at the child's turn end"), and the ownership rule.

- [ ] **Step 1: Write the failing test** (`subagent-verbs.rig.test.ts`): (a) `op: 'list'` returns the four fields per child; (b) `op: 'stop'` on the model's own task pauses it and answers `stopped`; (c) `op: 'tell'` on a person-started subagent is refused naming `/subagent`; the person's `/subagent tell` still works; (d) `op: 'close'` on a sleeping child ends it (no later wake), on a working grandchild's parent is refused `stop it first`; close racing a late `send` refuses cleanly (no half-closed tree); (e) an ambiguous label returns the listing; (f) a start past 8 sleeping children is refused naming `close`.
- [ ] **Step 2: Run to verify FAIL.**
- [ ] **Step 3: Implement** — `ChildControl` in `conversation-types.ts`, implemented beside `startChild`'s binding; the op dispatch in `case 'subagent'` returns the control's answer; `closeSubtree` per the Interfaces block (Task 2's machinery reused for the abort-and-report half).
- [ ] **Step 4: Run** — new tests PASS; `bun run typecheck` clean; `bun test src/loader` green.
- [ ] **Step 5: Commit** — `git commit -m "tools: subagent gains list, stop, tell and close"`.

### Task 5: The person's `close`, listing words, picker words

**Files:**
- Modify: `src/assistant/subagent-command.ts` (`SubagentLine` :15 area gains `{ kind: 'close'; target: string }`; `parseSubagentLine` :41; add `closeTargetIndex` beside `stopTargetIndex` :110; `subagentListing` :129 — print `sleeping`)
- Modify: `src/plugins/assistant.ts` (:3700-3740 — a `close` branch beside `stop`/`tell`)
- Modify: `src/server/local.ts` (`closeChild(id, node)` beside `stopChild` :919-935)
- Test: `src/__tests__/subagent-close.e2e.test.ts` (new or extend `subagent-watch.e2e.test.ts`)

**Interfaces:**
- Consumes: `Conversation.closeSubtree(by: 'person')` (Task 4), the daemon-side `WriteOutcome` pattern of `local.ts stopChild`.
- Produces: `/subagent close <n|name>` — the parser's `{ kind: 'close'; target }`; the daemon's `closeChild`. The listing's state word for `idle` is `sleeping`; the work picker's `ctrl+d` line keeps "stop" (it pauses) and the row after it reads `sleeping`.

- [ ] **Step 1: Write the failing test**: `/subagent close 2` on a sleeping subagent ends it (`/subagent` lists it under ended, `outcome: closed`); on a working one prints `«label» is working — stop it first`; `parseSubagentLine('close 2')` yields the `close` kind.
- [ ] **Step 2: Run to verify FAIL.**
- [ ] **Step 3: Implement** — parser, listing, the command branch, `local.ts closeChild` (same refusal texts as the tool's; the fork/journal rules of `stopChild` apply).
- [ ] **Step 4: Run** — new tests PASS; `bun test src/__tests__/subagent-watch.e2e.test.ts src/__tests__/work-picker.e2e.test.ts` green (any pinned wording updated is named in the commit message).
- [ ] **Step 5: Commit** — `git commit -m "commands: /subagent close, and a sleeping row reads sleeping"`.

### Task 6: Sleeping is idle; a sleeping child rides its session

**Files:**
- Modify: `src/assistant/registry.ts` (the `quiescent` children clause — counting only children whose subtree runs)
- Modify: `src/server/busy-work.ts` (a sleeping child is not busy) and `src/server/local.ts` (`heldLive` :1096 wording)
- Modify: `src/assistant/sessions.ts` (`Session` shape + `saveSession`) and `src/assistant/conversation-session.ts` (:371 snapshot path)
- Test: `src/__tests__/sleeping-persistence.test.ts` (new)

**Interfaces:**
- Consumes: the session snapshot machinery (`saveSession(home, snap)`), Tasks 2–4's child state.
- Produces: `Session.children?: SavedChild[]` where `SavedChild = { key: string; label: string; kind: 'task' | 'subagent'; by: 'model' | 'person'; task: string; model?: string; queue: { text: string; by: 'person' | 'model' }[]; messages: ChatMessage[]; subJournalId?: string; children?: SavedChild[] }` (the same message shape the session's own `history` keeps; queue entries carry their `by` so a model's queued message reloads framed as the model's, never the person's; `children` is the node's own SLEEPING subtree — the whole sleeping tree round-trips, and any running member anywhere blocks the save exactly as a busy session blocks today). Loading rebuilds the children under the restored conversation and journals NO act (no `subagent start` line — loading is not an act; the original lines stay in the journal) and reuses the child's sub-journal by its saved `subJournalId` (never recreated or orphaned); a `tell` then wakes one (Task 2's machinery). `heldLive` reads `…until its work has ended` (no "any subagent you started is stopped").

- [ ] **Step 1: Write the failing test** (`sleeping-persistence.test.ts`): (a) a session with two sleeping children and one queued message each round-trips `saveSession`/load — labels, kinds, `by`, the message history and the queues survive, and `receive` wakes exactly one; a second saved session carries none of these children; (b) `quiescent` is true with only sleeping children; (c) label `"line1\nline2"` round-trips as one field (no injection into the state file).
- [ ] **Step 2: Run to verify FAIL.**
- [ ] **Step 3: Implement** — the `SavedChild` shape wired through the existing snapshot/restore paths; the busy/quiescent clauses per Global Constraints.
- [ ] **Step 4: Run** — new tests PASS; `bun test src/assistant/__tests__/conversation-session.test.ts src/assistant/__tests__/sessions*` (the suites that exist beside them) green; the `headless-session` fixtures deferrred here by Task 2's review flip with the `quiescent` clause — each named in the commit message.
- [ ] **Step 5: Commit** — `git commit -m "sessions: a sleeping child is saved with its session"`.

### Task 7: Docs, CHANGELOG, the rulebook

**Files:**
- Modify: `AGENTS.md` ("A conversation starts a child of its own" bullet: the verbs, pause/close semantics, wake/answer routing per the wake-set RULING — a sleeping owner is woken by a result landing, a mid-turn owner queues it to the turn's end — the ownership line, the sibling send and its cap, and the wake-cascade note (a wake turn per sleeping level, outside `MAX_WAKES`); the core tool list names the `subagent` ops; also the stale line the Task 3 review names)
- Modify: `docs/usage.md` (`/subagent` section: `close`, `sleeping`, stop = pause, a message `from` a sibling)
- Modify: `docs/internal/agents/ask-children-spec.md` (the lifecycle, the verbs, wake set, answer routing)
- Modify: `CHANGELOG.md` (one entry: the verbs, the lifecycle change)
- Modify (the two parked code debts named by the Task 5 review): the lone-pause export fold — an ADDITIVE marker on the pause's journal row so a still-sleeping child's fold reads `sleeping`, not `stopped` (the wave's own additive pattern: `stoppedBy`, `ended: 'closed'`); and the `/agents` panel + watch `stateOf` G5 divergence — unify the word or name the divergence in the spec (Task 7's call, one line either way)
- Modify: `docs/usage.md` (also the stale "any subagent you started is stopped" line — the Task 6 review's wording debt)
- Test: `src/__tests__/docs-agents.test.ts` (the existing AGENTS.md pin suites, if any, must stay green; the pause-fold marker gets one exact-text pin)

**Interfaces:** Consumes: everything above. Produces: nothing structural.

- [ ] **Step 1: Write the failing test where one exists** — a doc pin that the `/subagent` verbs are named in `docs/usage.md` (add only if a similar pin exists; otherwise this task starts at Step 3).
- [ ] **Step 2: Run** — verify it fails.
- [ ] **Step 3: Implement** the four doc edits — every claim worded as the code does it, present tense, no history.
- [ ] **Step 4: Run** — `bun run typecheck && bun test ./src ./scripts ./packages` paged as Global Constraints says; the memory/config/cli failures named in `AGENTS.md` (Testing) are pre-existing and are not this plan's.
- [ ] **Step 5: Commit** — `git commit -m "docs: the subagent control surface"`.

### Task 8: The sibling channel

**Files:**
- Modify: `src/assistant/conversation-types.ts` (`ChildControl.tell` gains `from?: string`; the `ReceiveFrom` type for `receive`)
- Modify: `src/assistant/conversation.ts` (`receive` frames a sibling's words; the per-turn send counter on the conversation)
- Modify: the `subagent` tool's description (the `tell` paragraph names `from` and the cap)
- Test: `src/__tests__/subagent-sibling.rig.test.ts` (new)

**Interfaces:**
- Consumes: Task 4's `ChildControl.tell`, Task 2's `receive`/wake machinery and the answer-rides-up rule (Task 3).
- Produces: `tell(target, text, from?)` where `from` names one of the model's OWN children (node key or unambiguous label); an unknown `from`, or a `from` naming a child the person started, is refused in words. `receive(text, from: ReceiveFrom)` with `ReceiveFrom = 'model' | 'person' | { sibling: string }` — the two existing values keep today's frames byte-for-byte; `{ sibling }` reads as the sender child's words (`«<label>» says: …`), never the person's. Spin cap: `SIBLING_SEND_MAX = 8` messages per sending child per turn, counted on the conversation (never module state); a send past it answers `«<label>» already sent 8 messages this turn`. A sibling message to a sleeping child wakes it (one wake rule everywhere) and its wake answer rides up like every other.

- [ ] **Step 1: Write the failing test** (`subagent-sibling.rig.test.ts`): (a) a message `from` one child to a sleeping sibling wakes it and the delivered text carries the sender's frame (assert the person's voice is nowhere in it); (b) to a working sibling it lands at the next boundary, not mid-turn; (c) unknown or ambiguous `from`, and `from` naming a person-started child, are refused naming why; (d) a 9th message in one turn is refused with the cap words, and a later turn's count starts clean; (e) one sibling message changes nothing else (owner listing, ownership refusals untouched).
- [ ] **Step 2: Run to verify FAIL.**
- [ ] **Step 3: Implement** — `from` in `ChildControl.tell`, the sibling frame in `receive`, the counter on the conversation object, the description paragraph.
- [ ] **Step 4: Run** — new tests PASS; `bun test src/__tests__/subagent-*.rig.test.ts` green; `bun run typecheck` clean.
- [ ] **Step 5: Commit** — `git commit -m "siblings: a message between two children, framed and capped"`.
