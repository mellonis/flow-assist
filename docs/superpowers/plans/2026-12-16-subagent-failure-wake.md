# Subagent Failure Wake Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A failed child's end opens a follow-up turn for its parent model with the resume route; subtree pauses account per descendant; listings collapse resting children; `start` refuses a label held by a failed child.

**Architecture:** Approach A from the spec — failures ride the existing answer path. The delivered result item carries the child's outcome (`childOutcome` on `InboxItem`); the turn-end else branch exempts a non-quiet failed result from the rows-only landing; the resume hint rides the delivered text. No new inbox kind, no wire/session change, no new config key.

**Tech Stack:** TypeScript 7 (native tsc, NodeNext, strict), Bun 1.4 tests (`bun test`), no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-16-subagent-failure-wake-design.md`

## Global Constraints

- Comments: English, present tense, describe the code as it is (no history).
- `ai.backgroundFollowUp !== false` governs failure wakes; no new config key anywhere in this wave.
- `MAX_WAKES` untouched (shell ends only).
- A quiet (`stopped`) row never starts a turn, alone or beside a failed one.
- The parent's own failed/limited turn never self-resumes: only a CHILD's failed result exempts the landing.
- Parked sessions stay rows-only (`registry.ts:460` unchanged).
- `docs/internal/agents/ask-children-spec.md` updates in the same commit as the code it describes.
- No `Co-Authored-By` trailers. Commits per task.
- Test pattern source: `src/assistant/__tests__/child-stop.test.ts` (children on the rig) and `src/assistant/__tests__/subagent-command.test.ts` (listing/parse, pure functions). Prove each new test fails on the pre-fix behavior before implementing.

## Review Focus

- **Failure storm:** several children fail at once → exactly ONE follow-up turn (inbox batches). Test in Task 2.
- **Quiet beside failed:** a person-stopped quiet row landing with a failed row starts nothing by itself and lands BEFORE the wake's message. Test in Task 2.
- **Hidden but reachable:** a resting child hidden from the listing still resolves by label from `tell`/`stop`/`close`. Test in Task 4.
- **Parked session:** a failed result landing on a parked/reopened session stays rows-only, no turn, no crash. Test in Task 2.
- **Empty resting set:** `/subagent list all`, the `a` toggle and the collapsed default draw no summary line when nothing rests. Test in Tasks 4–5.

---

### Task 1: The result item carries the outcome; failed text names the resume route

**Files:**
- Modify: `src/assistant/conversation-types.ts` (InboxItem, `childResultText` at :376)
- Modify: `src/assistant/conversation.ts` (`handTo`, ~:1690)
- Test: `src/assistant/__tests__/conversation.test.ts`

**Interfaces:**
- Consumes: `ChildResult` (`outcome: Outcome`), `InboxItem`, `childResultText(label, r)`.
- Produces: `InboxItem.childOutcome?: Outcome` — set ONLY for `kind: 'result'` items, by `handTo`. `childResultText` for `outcome: 'failed'` appends one line: `tell <label> continue — the child sleeps with its history; close <label> ends it`. Later tasks read `childOutcome`.

- [ ] **Step 1: Write the failing tests** (`conversation.test.ts`, following `child-stop.test.ts`'s child rig patterns)

```ts
test('a delivered failed result carries childOutcome and the resume line', () => {
  // run a child whose turn fails (scripted model throws/loop — child-stop patterns);
  // take the owner conversation's inbox delivery: the item has childOutcome === 'failed'
  // and its text ends with the `tell <label> continue` line naming the child's label.
});
test('an answered result carries childOutcome "answer" and no resume line', () => { /* same rig, answering child */ });
test('a stopped (person) result stays quiet, no resume line', () => { /* stop a working child; quiet === true */ });
```

- [ ] **Step 2: Run to verify they fail**

Run: `bun test src/assistant/__tests__/conversation.test.ts`
Expected: FAIL — `childOutcome` missing on the item, no resume line in the text.

- [ ] **Step 3: Implement**

`InboxItem` gains `childOutcome?: Outcome`. `handTo` passes `childOutcome: r.outcome` in its `deliver` call. `childResultText`: for `'failed'`, append the resume line after the body (label interpolated; no special runaway case — the error text already names it).

- [ ] **Step 4: Run to verify they pass** — same command, PASS.

- [ ] **Step 5: Commit** — `feat(children): a failed result carries its outcome and the resume route`

### Task 2: The turn-end exemption — a failed result opens the follow-up

**Files:**
- Modify: `src/assistant/conversation.ts` (turn-end else branch, ~:2573-2584)
- Test: `src/assistant/__tests__/conversation.test.ts`

**Interfaces:**
- Consumes: `InboxItem.childOutcome` (Task 1), `takeInbox(mode)` semantics.
- Produces: the exemption rule — the else branch calls `this.takeInbox('turn')` instead of `'rows'` when the turn's own end is `failed` AND `this.inbox.some((i) => !i.quiet && i.childOutcome === 'failed')`. NOTHING else changes: the stopped-turn route (`:2569`, `stopped ? 'rows' : 'turn'`) stays; an `atLimit` end stays rows-only; a child's own `afterAnswer` (`ok ? 'turn' : 'rows'`) stays; `registry.park` stays rows-only.

- [ ] **Step 1: Write the failing tests**

```ts
test('a parent turn ending failed still opens the follow-up when a child result failed', () => {
  // child fails while the parent's turn is busy failing (scripted model errors);
  // at the parent's turn end the inbox lands AND a follow-up turn opens: the model's
  // next request (recorded by the scripted model) carries the framed child result.
});
test('a stopped parent turn keeps a waiting child failure rows-only', () => {
  // the parent's turn is stopped (person) while a failed child result waits: rows land,
  // no follow-up turn opens.
});
test('a turn ending at the limit keeps a waiting child failure rows-only', () => { /* atLimit route untouched */ });
test('a quiet stopped row beside a failed one starts nothing by itself', () => {
  // person-stopped child row + failed child row in one landing: the follow-up message
  // is the FAILED item; the quiet row landed before it; exactly one follow-up turn.
});
test('two failed results land as ONE follow-up turn, not two', () => { /* storm batching */ });
test('backgroundFollowUp: false keeps failures as rows', () => { /* opts ai.backgroundFollowUp === false */ });
test('a parked session lands a failed result rows-only', () => {
  // registry-park pattern (registry-park.test.ts): reopen a session with a failed result
  // waiting — takeInbox('rows') path unchanged; no turn; no crash.
});
```

- [ ] **Step 2: Run to verify they fail** — `bun test src/assistant/__tests__/conversation.test.ts` — FAIL (rows-only today).

- [ ] **Step 3: Implement the one-line rule in the else branch** — the exemption predicate reads `childOutcome` (Task 1); the pipeline-trigger special case in the same branch keeps precedence unchanged.

- [ ] **Step 4: Run to verify they pass** — PASS, plus `bun test src/assistant/__tests__/registry-park.test.ts` stays green.

- [ ] **Step 5: Commit** — `feat(children): a child's failure opens the parent's follow-up turn`

### Task 3: A subtree pause journals every descendant (they stay live-asleep)

**Files:**
- Modify: `src/assistant/conversation.ts` (`stopSubtree` :960 and the paused unwind in `run`/`again`)
- Test: `src/assistant/__tests__/child-stop.test.ts`

**Interfaces:**
- Consumes: `about()` journal routing, `pausedBy`/`owed` bookkeeping.
- Produces: every descendant that held a run state (working OR delayed/skipped) leaves, on the OWNER conversation's journal, one line `<grandchild> stopped with <parent> — partial kept: N chars` (no partial clause when none). NO `release`: descendants keep today's pause semantics — live, sleeping, addressable by label, in the saved session. (Design ruling: the issue's `endedChildren` clause is superseded by the core rule «stop pauses… every node sleeps… addressable».)

- [ ] **Step 1: Write the failing test**

```ts
test('stopping a parent journals each descendant; they stay addressable', () => {
  // parent -> child A (working, mid-turn) -> grandchildren A1 (working), A2 (delayed).
  // stop the parent by glyph: the owner journal gains one line per descendant naming it
  // and its partial; A, A1, A2 are STILL live sleeping children (tell/close by label
  // resolve; the saved session keeps them); their own sub-journals carry their end rows.
});
```

- [ ] **Step 2: Run to verify it fails** — `bun test src/assistant/__tests__/child-stop.test.ts` — FAIL (one tree-wide line; grandchildren missing).

- [ ] **Step 3: Implement** — route the per-descendant stop line through the owner's journal (`about` with the owner as the route, or the `journalLine` path `startChild` already uses); make sure EVERY descendant that aborts (working, delayed, skipped) writes its own line — the `skipped` unwind included. Do not call `release` on any paused descendant.

- [ ] **Step 4: Run to verify it passes** — PASS; `bun test src/assistant/__tests__/child-stop.test.ts src/assistant/__tests__/conversation.test.ts` all green.

- [ ] **Step 5: Commit** — `feat(children): a subtree pause reports every descendant it stops`

### Task 4: The listing collapses resting children

**Files:**
- Modify: `src/assistant/conversation-types.ts` (`RunningChild`, `TreeNode` — declare `failed?: boolean` here, nobody sets it until Task 6)
- Modify: `src/assistant/subagent-command.ts` (`subagentListing` :144, `parseSubagentLine`, the `list` line type)
- Test: `src/assistant/__tests__/subagent-command.test.ts`

**Interfaces:**
- Consumes: `RunningChild` (`status`, `answered`, `failed?`), `EndedChild`.
- Produces: `subagentListing(running, ended, now?, opts?: { all?: boolean; forModel?: boolean }): string` — default collapsed; the collapsed line's route hint follows the audience: the person's reads `◦ N children resting — list all to show them`, the model's (`forModel: true`, set by the op) reads `◦ N children resting (tell and close still reach them by label)` — it never names a route the model cannot take. `ListLine` gains `all?: boolean` for `{ kind: 'list', all?: true }`; `RunningChild.failed?`/`TreeNode.failed?` declared (Task 6 sets them). A child with `failed` reads `failed` as its state word and is never resting.

- [ ] **Step 1: Write the failing tests** (pure functions, no rig)

```ts
test('the collapsed listing hides resting children behind one summary line', () => {
  // 2 working + 3 idle-answered: rows for the 2, then `◦ 3 children resting — list all to show them`,
  // then the ended rows. Numbers count the LISTED rows only.
});
test('an unread answered child stays visible', () => { /* idle + answered:false -> shown as sleeping */ });
test('list all shows every row and no summary line', () => { /* opts { all: true } */ });
test('no resting children -> no summary line in either form', () => { /* empty-set guard, both forms */ });
test('parse: bare /subagent lists collapsed; /subagent list all sets all', () => { /* parseSubagentLine */ });
test('the collapsed line follows the audience: the person names list all, the model names label reach', () => {
  // forModel: true -> `◦ N children resting (tell and close still reach them by label)`;
  // default -> `◦ N children resting — list all to show them`.
});
test('a hidden resting child stays reachable by label', () => {
  // tellTargetIndex resolves a LABEL hit against `running` regardless of the collapsed
  // listing's rows; a number resolves only among the listed rows (nthWithLabel).
});
```

- [ ] **Step 2: Run to verify they fail** — `bun test src/assistant/__tests__/subagent-command.test.ts` — FAIL.

- [ ] **Step 3: Implement** — resting = `status === 'idle' && answered`; the collapsed summary line only when `resting > 0`; `parseSubagentLine` accepts `all` after `list` (and after bare `/subagent list` only — `all` alone is not a verb).

- [ ] **Step 4: Run to verify they pass** — PASS.

- [ ] **Step 5: Commit** — `feat(subagent): the listing folds resting children behind one line`

### Task 5: The work panel folds resting children; `a` shows them

**Files:**
- Modify: `src/assistant/agent-tree.ts` (`agentsPanelRows` :80)
- Modify: `src/plugins/assistant.ts` (the Agents `openPanel`, ~:3810)
- Test: `src/assistant/__tests__/agent-tree.test.ts`

**Interfaces:**
- Consumes: `agentsPanelRows(nodes, ended, now, asking, endedShells, chatModel)`; `TreeNode` (`status`, `resting?` — Task 4's R6 fact: last run ended `answer`).
- Produces: `agentsPanelRows(..., opts?: { all?: boolean })` — same collapse as Task 4, one `PanelRow` with id `resting` and text `◦ N children resting — a shows them` (only when N > 0). The panel's `keys` getter gains `{ key: 'a', label: 'resting', run: ... }` toggling a `showResting` ref (present only when resting rows exist). The resting predicate mirrors Task 4's R6 ruling: `TreeNode.resting` (idle + last run answered), NOT the `answered` pending-read badge; the failed mark (Task 6) never rests.

- [ ] **Step 1: Write the failing tests** — same four shapes as Task 4 against `agentsPanelRows` (collapsed default, unread visible, `all` full, empty-set guard).

- [ ] **Step 2: Run to verify they fail** — `bun test src/assistant/__tests__/agent-tree.test.ts` — FAIL.

- [ ] **Step 3: Implement** the rows change; then the panel key: a `showResting` closure ref, `rows: () => agentsPanelRows(..., { all: showResting.current })`, the key in the getter. Follow the existing `stopKeys`/`watchKey` style.

- [ ] **Step 4: Run to verify they pass** — PASS.

- [ ] **Step 5: Commit** — `feat(panel): the agents panel folds resting children; a shows them`

### Task 6: A failed child is marked; start refuses its label

**Files:**
- Modify: `src/assistant/conversation-types.ts` (`RunningChild`, `TreeNode` — `failed?: boolean`)
- Modify: `src/assistant/conversation.ts` (the postlude of `run`'s `goesOn` branch, ~:1785)
- Modify: `src/plugins/assistant.ts` (the `begin` start path, ~:3999)
- Modify: `src/assistant/agent-tree.ts` + `src/assistant/subagent-command.ts` (the failed state word, riding Task 4/5's fields)
- Test: `src/assistant/__tests__/conversation.test.ts`, `src/assistant/__tests__/subagent-command.test.ts`

**Interfaces:**
- Consumes: the `run` postlude (`goesOn && !paused`), `TreeNode` → panel/listing rows.
- Produces: `RunningChild.failed?: true` set when a child's run ends `failed` and the child stays (cleared when a later turn answers — the label frees; set again by a later failure); `TreeNode.failed?` carries it; both listings show `failed` as the state word; `start` with a label matching a live failed child refuses: `«<label>» holds a failed child — tell <target> continue to resume, or close it first` (target as the listing shows it). `uniqueLabel` suffixing stays for every other collision. Failed children are never resting (Task 4) — this mark is why.

- [ ] **Step 1: Write the failing tests**

```ts
test('a child that failed and stayed is marked failed in the tree and listings', () => {
  // failed child: TreeNode.failed === true; subagentListing shows `failed`, not `sleeping`;
  // the child is NOT collapsed into the resting line.
});
test('start on a failed child\'s label refuses and names the resume route', () => {
  // /subagent <same label words...> -> refusal line, no child started, no uniqueLabel suffix.
});
test('start on a sleeping-answered child\'s label still suffixes -2', () => { /* today's behavior kept */ });
```

- [ ] **Step 2: Run to verify they fail** — FAIL.

- [ ] **Step 3: Implement** — the mark in the postlude; carry through `TreeNode` (tree building in `conversation.ts`'s `tree()`); the refusal at `begin` before `subagentLabel` is consulted (check the live tree's failed children first); the state word in both row builders.

- [ ] **Step 4: A failed child's close hands over its last words** — the close verb's RESULT TEXT carries one line `«<label>» closed — last said: <lastAnswerOf, one line>` for a failed child that ever said anything (in the op's return to the model and in the person's toast alike); a failed child that never said anything closes with today's one line. Test: both shapes.

- [ ] **Step 5: Run to verify they pass** — PASS.

- [ ] **Step 6: Commit** — `feat(children): a failed child is named; its label refuses a duplicate start`

### Task 7: Spec, tool description, CHANGELOG

**Files:**
- Modify: `docs/internal/agents/ask-children-spec.md`
- Modify: `src/plugins/assistant.ts` (the `subagent` tool's description block)
- Modify: `CHANGELOG.md` (under `## Unreleased`)
- Modify: `docs/internal/agents/plugins-runtime-spec.md` + `packages/wire` notes IF the wire carry needs its own clause (`TreeNodeData.resting`/`failed?` and `WireReply.said?` — additive-optional fields Task 4/6 added; the spec owns them here per Task 6's review)
- Test: existing spec-citation tests (`plugin-skills.e2e.test.ts` is untouched; if a spec-section test exists for ask-children-spec, keep it green)

**Interfaces:**
- Consumes: everything above.
- Produces: the spec's failure-wake clause (the item exemption, the holds that still apply, the batch rule, parked-sessions exception), the listing-filter clause, the start-refusal clause; the tool description gains one sentence: a child's failure opens the parent's turn with the resume route; `list` shows live unrest children plus a resting count.

- [ ] **Step 1: Write the spec clauses and the description sentence** — present tense, no history.
- [ ] **Step 2: CHANGELOG entry** under `## Unreleased`, one bullet per user-visible change (wake, subtree lines, listings, refusal).
- [ ] **Step 3: Run the affected suites** — `bun test src/assistant/__tests__/ src/__tests__/subagent-shape.test.ts` — all green (the tool description change must not break `subagent-shape`).
- [ ] **Step 4: Commit** — `docs(children): the failure wake, the folded listings and the start refusal in the spec`

### Task 8: The gate

- [ ] **Step 1:** `bun run typecheck && bun run test:gate` — expect exit 0 with the single known red #156 counted apart.
- [ ] **Step 2:** Fix anything new; re-run until the verdict is green-with-known-reds.
- [ ] **Step 3:** Commit any fixups; the branch is ready for review.
