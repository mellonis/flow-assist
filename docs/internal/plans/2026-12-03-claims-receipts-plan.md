# Claims carry receipts — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every completion claim — a plan checkbox, a summary `Done` line, a done-list in an answer — carries a receipt: a reference to a tool result the host recorded, resolved against the journal.

**Architecture:** A small receipt layer resolves evidence references against the journal's recorded calls/results (the live tool-result history is not the authority — a compaction fold resets it). The `todo` tool's `done` transitions take per-entry `evidence` and refuse without resolvable receipts; the compaction summary splits `Done (verified)` from `Claims` and its gate rejects unreceipted `Done` lines; every presented handoff carries a fixed note that it is the previous model's own account.

**Tech Stack:** TypeScript 7 (strict, NodeNext), Bun 1.4 (`bun test`), the existing assistant loop modules.

**Spec:** `docs/internal/plans/2026-12-03-claims-receipts.md` (this plan argues from it; executors read both).

## Global Constraints

- Specs, plans and code comments in English (root `AGENTS.md`); comments state what the code is, never how it got there.
- A behavior change gets a `CHANGELOG.md` entry; a documented contract (root `AGENTS.md` echo of the plan tool, `docs/internal/agents/sessions-journal-spec.md` plan section) is updated **in the same commit** as the code that changes it.
- Commit messages follow the repo's existing English conventional style (see `git log`), no attribution trailers.
- Tests: `bun test` from the flow-assist checkout root; green at the start of every task and green when it ends.
- The journal (`src/assistant/journal.ts`) is the receipt authority: resolution must not depend on `toolResultHistory`/`c.api`, which `conversation-turn.ts` resets at compaction (auto fold and `/compact`).
- No silent bypass: wherever a `done` transition can run, a receipt resolver is threaded in or the transition is refused; a future carve-out must be a named constant with a comment.

## Review Focus

- A `complete` right after a mid-turn compaction, citing pre-fold work, resolves from the journal even though the live history is empty (Task 1's pins).
- A batch `set` with one unresolvable reference: the whole call refuses and the plan is untouched (Task 2).
- Restart: `evidence` survives session save/load; an already-`done` item re-listed in `set` stays `done` on its old receipt (Task 2).
- A `Done` summary line naming a test but no result ("ran the tests") is refused; one naming the result ("137 pass") passes (Task 4).
- A handoff shown at restart resume carries the anchor note, not only a mid-turn fold (Task 5).

---

### Task 1: Receipts resolve against the journal

**Files:**
- Create: `src/assistant/receipts.ts`
- Test: `src/assistant/__tests__/receipts.test.ts`

**Interfaces:**
- Consumes: the journal's recorded tool calls and results (`src/assistant/journal.ts` rows carry the call id used by `findToolResult`, `src/assistant/tool-results.ts:66`) and whatever read path `sessions.ts` already gives tests.
- Produces: `type ReceiptStatus = { ok: true; tool: string; text: string } | { ok: false; error: string }`; `type ReceiptResolver = (ref: string) => ReceiptStatus`; `journalReceipts(rows: readonly <journal call rows>[]): ReceiptResolver` in `src/assistant/receipts.ts`. Later tasks take `ReceiptResolver` — they never read the journal themselves.

- [ ] **Step 1: Write the failing tests** in `receipts.test.ts`: `a recorded call with a result resolves` (ref = the call's id → `{ok: true}`, `tool` and `text` of that result), `an unknown reference is refused with a message naming it`, `a call still in flight (no result yet) is refused`, `resolution reads the journal rows, not the live history` (rows contain the call; a resolver built from them resolves with an empty live history — the assertion is that `journalReceipts` takes rows and nothing else), `the latest result wins when ids repeat` (a re-run with the same id resolves to the later result).
- [ ] **Step 2: Run `bun test receipts` — expect FAIL** (module not defined).
- [ ] **Step 3: Implement `journalReceipts` in `src/assistant/receipts.ts`** — the smallest resolver: index the rows' calls by id on construction; `ERROR:`/`DECLINED:`-style results are receipts too (their `text` is the result), only a missing result is refused.
- [ ] **Step 4: Run `bun test receipts` — PASS; then `bun test` — green.**
- [ ] **Step 5: Commit** (with the CHANGELOG entry this introduces): `feat: receipts resolve against the journal`

### Task 2: `todo` done transitions require evidence

**Files:**
- Modify: `src/assistant/plan.ts` (`TodoItem`, `load`, `exec`, item rendering)
- Modify: `src/loader/tools-core.ts:479-493` (the `todo` tool schema)
- Modify: the tool-context wiring that owns `ctx.plan` (`src/assistant/agent.ts`, `src/loader/tools-core.ts` `execChatTool`/`processPlan`) — thread a `ReceiptResolver`
- Test: `src/assistant/__tests__/plan.test.ts` (extend)

**Interfaces:**
- Consumes: `ReceiptResolver` from Task 1.
- Produces: `TodoItem` gains `evidence?: string[]` (receipt refs as resolved — stored on the item, preserved by `snapshot`/`load`); `Plan.exec(args: Record<string, unknown>, notify?: () => void, receipts?: ReceiptResolver)` — `receipts` is required for any transition to `done` and its absence refuses (`'Plan item cannot be marked done without evidence — name the tool call that finished it.'`); `set`'s `todos` entries accept `evidence?: string[]`. Refusal shape: one message, the plan rendered after it (the file's existing `{ error }` style), plan untouched.

- [ ] **Step 1: Write the failing tests** (extend `plan.test.ts`): `complete without evidence is refused` (refusal text names evidence), `an unresolvable reference refuses and leaves the plan untouched`, `a resolvable reference completes the item and stores it` (`evidence` shows in `snapshot()`), `a batch set with one bad reference changes nothing` (all-or-nothing: prior items keep their statuses), `an already-done item re-listed in set keeps its receipt` (no new `evidence` needed; the old value survives), `evidence survives load` (snapshot → new plan's `load` → still `done` with the same refs).
- [ ] **Step 2: Run `bun test plan` — expect FAIL.**
- [ ] **Step 3: Implement** the schema (`evidence` root param for `complete`, per-entry `evidence` in `todos`), the `exec` gating (transitions into `done` only: `complete`, and `set` entries reaching `done`; `uncomplete`/`update`/plain already-`done` untouched), and the wiring that builds the resolver from the conversation's journal into `ctx.plan`'s `exec`. The strict-everywhere rule: a call path with no conversation threads a resolver or refuses `done`.
- [ ] **Step 4: Update the tool description and the contract docs in the same commit**: the `todo` description sentence about `complete` (it now names `evidence`), the root `AGENTS.md` plan paragraph, and `docs/internal/agents/sessions-journal-spec.md`'s plan section; CHANGELOG entry.
- [ ] **Step 5: Run `bun test plan` — PASS; `bun test` — green. Commit** `feat: todo done transitions carry evidence`
- [ ] **Step 6:** one integration pin in the tools' test file: `a chat tool call completes an item only with a receipt` — `execChatTool` with `action=complete`, no `evidence` → refusal in the tool result; with the id of a recorded call → done.

### Task 3: Done-lists name receipts

**Files:**
- Modify: `src/assistant/system-prompt.ts:69` (the claim-clamp directive in `baseStatic`)
- Test: `src/assistant/__tests__/system-prompt.test.ts` (extend)

**Interfaces:**
- Consumes: none of the runtime; this is directive copy with meaning pinned by the spec ("a checkbox or a task title is not a receipt — the receipt is the command/tool call and the result as seen").
- Produces: the directive text shape other prompts/tests may cite: the done-list rule lives beside the existing "never claim you changed something unless a write tool returned success".

- [ ] **Step 1: Write the failing tests**: `the done-list rule requires receipts` (the rendered base prompt contains the rule that a done/implemented/verified list names only items with a result the model saw; asserts on the stable words of the rule), `the claims lane is named in the prompt` (the phrase "claimed, not verified" appears where lists are discussed).
- [ ] **Step 2: Run `bun test system-prompt` — expect FAIL.**
- [ ] **Step 3: Implement** the directive addition — two or three sentences, no new structure.
- [ ] **Step 4: Run `bun test system-prompt` — PASS; `bun test` — green.** Add the CHANGELOG line for the directive (it changes what the loop demands of an answer) and **Commit** `feat: done lists name receipts`

### Task 4: The summary splits `Done (verified)` from `Claims`

**Files:**
- Modify: `src/assistant/compaction.ts:12,36-62,89` (sections, prompt, gate, retry wording)
- Test: `src/assistant/__tests__/compaction.test.ts` (extend)

**Interfaces:**
- Consumes: none (text gates over the summary's own lines).
- Produces: `SECTIONS` heads `Done (verified)` and gains `Claims` beside it (unverified statements — capabilities, "should work", unchecked promises — while `Open decisions` and `Facts learned` keep their meaning); `summaryProblem(summary: string)` gains the receipt rule for `Done` lines; the retry prompt names "move the line to `Claims`". Constants' names stay the file's own.

- [ ] **Step 1: Write the failing tests**: `a done line without a result is refused` (`summaryProblem` returns a problem naming the line; candidates: `Implemented the widget` / `Ran the tests`), `a done line with its result passes` (`Ran bun test — 137 pass`), `a claims line needs no receipt` (`The w key probably switches views` under `Claims` is fine), `the sections carry both lanes` (prompt asks for `Done (verified)` and `Claims`).
- [ ] **Step 2: Run `bun test compaction` — expect FAIL.**
- [ ] **Step 3: Implement** — section list, the gate's line check (a result remnant: a number with pass/fail, or a tool/command name with an outcome word — the smallest heuristic that refuses "ran the tests" and passes "137 pass"), and the retry prompt instruction to move the line to `Claims`, not to dress it up (spec's words).
- [ ] **Step 4: Run `bun test compaction` — PASS; `bun test` — green. Commit** `feat: summary separates Done (verified) from Claims`

### Task 5: Every presented handoff carries the anchor note

**Files:**
- Modify: `src/assistant/compaction.ts` (the note constant beside `RESUMED_NOTE`)
- Modify: `src/assistant/conversation-turn.ts:504` (apply where `RESUMED_NOTE` is applied)
- Modify: `src/assistant/system-prompt.ts` (`summaryBlock`) or `conversation-session.ts:349-350` (the restored-session path) — wherever a summary is presented to the model gets the note once
- Test: `src/assistant/__tests__/compaction.test.ts`, `src/assistant/__tests__/conversation-*.test.ts` (whichever covers resume today)

**Interfaces:**
- Consumes: `Claims` from Task 4 (the note names the two lanes).
- Produces: `HANDOFF_NOTE` (its meaning fixed by the spec: the handoff is the previous model's own account; its `Done` lines are verified only as far as their receipts; its `Claims` lines are unchecked statements) exported from `compaction.ts`, presented wherever a handoff is presented.

- [ ] **Step 1: Write the failing tests**: `a resumed message carries the handoff note` (after an auto fold the continued message includes `HANDOFF_NOTE`), `a restored session presents the note` (summary block of a restarted session includes it), `an explicit compact leaves the note behind` (the `/compact` path's handed-off summary carries it).
- [ ] **Step 2: Run the focused tests — expect FAIL.**
- [ ] **Step 3: Implement** — one constant, applied at every presentation site the tests name.
- [ ] **Step 4: Update `CHANGELOG.md` in the same commit. Run `bun test` — green. Commit** `feat: every handoff says it is the previous model's account`

---

## Self-review notes

- Spec coverage: Goals 1–4 map to Tasks 2, 3, 4, 5; the receipt layer a Goal-1 dependency is Task 1. Non-goals (plan↔design link, UI oracle, `/verify`) have no task on purpose. The left-to-builder items (id form, journal read path, gate heuristic, prompt wording) stay open inside their tasks.
- Type consistency: `ReceiptResolver`/`ReceiptStatus` produced in Task 1 and consumed in Task 2; `evidence?: string[]` on `TodoItem` and on `set` entries; `HANDOFF_NOTE` produced in Task 5 and named in the note's own tests.
- Review Focus lines each pin a test in the task that owns the code (Tasks 1, 2, 4, 5); the batch-refusal and restart pins are Task 2's.
