# Promises, oracles, reviewers — implementation plan (2026-12-04)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every plan item names its design line, a dropped design line sits on screen as an unassigned promise, the UI frame scenarios can fail a check, and a whole-task completion claim stands behind a named review verdict.

**Architecture:** Three independent tracks behind two wagons. Wagon A (Tasks 1–4) is the plan↔design link: `source` on plan items, the unassigned-promise inventory in the plan object (session state beside the plan), its two visibilities (the model's `planBlock`, the drawn `▾ plan`), and one new handoff lane. Wagon B (Tasks 5–8) is the oracle and the reviewer seat: an `--expect` mode over the existing `scripts/ui-frames.ts` scenarios with a seeded regression set, a documented `@reviewer` agent-file convention, and two new claims clamps in `baseStatic`.

**Tech Stack:** Bun + TypeScript, React terminal UI (flowtty), `bun test`. No new dependencies.

**Spec:** `docs/internal/plans/2026-12-04-promises-oracles-reviewers.md` (the plan argues from the spec; executors read both).

## Global Constraints

- Specs, plans and code comments in English; commits authored `Ruslan Gilmullin <mellonis@yandex.ru>`, no attribution trailers.
- Each task commit carries its `CHANGELOG.md` entry and any documented contract update (`docs/internal/agents/sessions-journal-spec.md`, root `AGENTS.md`) in the same commit as the code.
- `<no source>` is the literal sentinel spelling ("not from the design"); case-insensitive on read, stored absent.
- Session state is additive-keyed only: `version` stays 1 (`sessions.ts:87-89`); new keys are optional and normalized at load.
- Prompt budget is a gate, never the thing weakened: `base < WINDOW*0.8` (`src/__tests__/queue-mid-turn.rig.test.ts`) and `base < WINDOW*0.4` (`src/__tests__/auto-compact.e2e.test.ts`). Wave-1 pinned phrases stay uncut (asserted in `src/assistant/__tests__/system-prompt.test.ts` and `compaction.test.ts`); copy that does not fit is paid for by trimming non-pinned prose in `baseStatic` (identity, `writeLangDirective`, `todo` schema descriptions).
- "Green" per task = focused tests pass AND a full `bun test` adds no failure beyond the wave baseline captured at start (`ppr-baseline.txt` in the temp dir; master carries known failures and two known flakes — `subagent-left.rig` toast race, `anthropic.e2e` thinking-latch).
- Review cadence (human instruction, carried from the previous wave): tests-only between tasks; review gates at Wagon A and Wagon B ends plus one final whole-branch review, each with at most one fix wave.

## Review Focus

- A session saved before this change (plan items with no `source`) must load, list and rewrite cleanly — Task 1 tests.
- Records are per source: two items sharing one source leave one promise when both drop, and a decided promise whose source reappears is a NEW promise the decision does not swallow — Task 2 tests.
- An open promise must survive compaction AND a restart (the summary lane and the session key are two rails) — Task 4 tests.
- A scenario with zero expectations must not read as a green proof, and a miss must name scenario + checkpoint and exit 1 — Task 5 tests.
- The prompt base after both new clamp sentences stays under both budget thresholds — Task 8 gate.

---

## Wave start

- [ ] **Step 0: Capture the baseline** (`bun test > <tmp>/ppr-baseline.txt`, record the failing names). Every task's "green" compares against this file; the two known flakes (`subagent-left.rig` toast race, `anthropic.e2e` thinking-latch) re-run serially before being called new.

## Wagon A — the plan answers to its source

### Task 1: `source` on plan items

**Files:**
- Modify: `src/assistant/plan.ts` (TodoItem, normalizer, `describeItem`, `exec` add/set/update)
- Modify: `src/loader/tools-core.ts` (the `todo` schema, lines ~492-509)
- Modify: `src/assistant/sessions.ts` (the `Session.plan` item type, ~line 84)
- Test: `src/assistant/__tests__/plan.test.ts`, `src/loader/__tests__/tools.test.ts`, `src/assistant/__tests__/conversation-session.test.ts`
- Docs: `docs/internal/agents/sessions-journal-spec.md`, `AGENTS.md`, `CHANGELOG.md`

**Interfaces:**
- Consumes: `TodoItem` and `exec` as they stand; the `evidence` refusal style.
- Produces:
  - `TodoItem.source?: string` — absent means `<no source>` (or a legacy item). Kept by `snapshot`, kept by `load`.
  - `normalizeSource(raw: unknown): string | undefined` — trims; returns `undefined` for the sentinel `<no source>` (case-insensitive) and for an absent/empty value. Length and missing-value refusals happen in `exec`, not here.
  - Refusal copy (exact): missing — `Plan items name their source — the design line each item implements, or <no source>.\n${render()}`; too long — `Plan item source is too long — name the design line in a few words.\n${render()}`. Clamp: 120 characters after trim.
  - `describeItem` suffix: the line ends `(${word})` today; with a stored source it ends `(${word}) [← ${source}]`.
  - Tool schema: `add` takes `items: [{ text, source }]` (plain strings refused at runtime) or `text` + top-level `source`; `set` entries are `{ text, status?, evidence?, source }` with `source` in `required`; `update` takes `source` too. The descriptions teach the sentinel.

- [ ] **Step 1: Write the failing tests** (`src/assistant/__tests__/plan.test.ts`)

Names and assertions: 'an entry names its source — add, set and update refuse one that does not' (each refusal contains `Plan items name their source` and the plan is untouched); '`<no source>` is an explicit marker: the item stores none and echoes none' (`snapshot()` shows no `source`, `describeItem` has no suffix); 'a plain string add entry is refused — a source is named, not defaulted'; 'the list echoes each item's source' (`list` output contains `[← the unread counter]`); 'a source longer than 120 characters is refused' (refusal contains `too long`); 'an item keeps its source across save and load, and a legacy item loads without one' (`load` of `[{id:'t1',text:'x',status:'done'}]` gives no `source`).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test src/assistant/__tests__/plan.test.ts`
Expected: the new names FAIL (`normalizeSource`/`source` undefined or missing).

- [ ] **Step 3: Implement in `src/assistant/plan.ts`**

`normalizeSource` as above; `exec` validates `source` on every entry of `add`/`set`/`update` (missing/empty → refusal, >120 chars → refusal, before any mutation, all-or-nothing like `evidence`); `TodoItem.source` stored when the normalizer returns a value; `describeItem` suffix.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test src/assistant/__tests__/plan.test.ts` — Expected: PASS.

- [ ] **Step 5: Schema tests, implement, pass** (`src/loader/__tests__/tools.test.ts`, `src/loader/tools-core.ts`)

Test 'the todo schema names source on add, set and update entries': `todos` item `required` contains `source`; `items` item `required` contains `text` and `source`; a top-level `source` param exists. Implement the schema changes and the descriptions (teach `<no source>`). Run until green.

- [ ] **Step 6: Session round-trip tests, implement, pass** (`src/assistant/__tests__/conversation-session.test.ts`, `src/assistant/sessions.ts`)

Test 'a session keeps each plan item's source' (save → load → `snapshot()` carries it) and the legacy half of Step 1's load test through `applySession`. Add `source?: string` to the `Session.plan` item type with a wave-1-style comment; `Plan.load` keeps `source` when present and not the sentinel.

- [ ] **Step 7: Docs and commit**

Update the `todo` contract in `docs/internal/agents/sessions-journal-spec.md` and its echo in root `AGENTS.md` (each entry names its `<source>` or `<no source>`); CHANGELOG entry (a plan item names the design line it implements).

```bash
git add src/assistant/plan.ts src/loader/tools-core.ts src/assistant/sessions.ts \
  src/assistant/__tests__/plan.test.ts src/loader/__tests__/tools.test.ts \
  src/assistant/__tests__/conversation-session.test.ts \
  docs/internal/agents/sessions-journal-spec.md AGENTS.md CHANGELOG.md
git commit -m "feat: a plan item names the design line it implements"
```

### Task 2: the unassigned promise inventory

**Files:**
- Modify: `src/assistant/plan.ts` (promise records, transitions, `decide`, `list` block)
- Modify: `src/assistant/sessions.ts` (`Session.promises?`), `src/assistant/conversation-session.ts` (snapshot/apply)
- Modify: `src/loader/tools-core.ts` (`decide` in the `action` enum, `reason` param)
- Test: `src/assistant/__tests__/plan.test.ts`, `src/assistant/__tests__/conversation-session.test.ts`, `src/loader/__tests__/tools.test.ts`
- Docs: `docs/internal/agents/sessions-journal-spec.md`, `AGENTS.md`, `CHANGELOG.md`
**Interfaces:**
- Consumes: Task 1's `TodoItem.source`, `normalizeSource`.
- Produces:
  - `type PromiseItem = { source: string; text: string; decision?: string }` (re-exported beside `TodoItem` in `tools-core.ts:285`). A record with `decision` is closed.
  - `Plan.promises(): PromiseItem[]` — every record, insertion order.
  - `Plan.load(saved, promised?: PromiseItem[])` — second optional argument; `applySession` passes `s.promises`.
  - Transitions (pinned): a drop without done (`remove`, `clear`, `set` omitting the text) of an item with a stored `source` keeps `{source, text}` as an open record (replacing an open record of the same source — one record per source) **only when no other live item carries that source**; `add`/`set`/`update` naming a real `source` claims (removes) the open record of that source; moving an item off a source (`update`/`set` to `<no source>` or another source) releases the old source as an open record when no other live item carries it; a done transition leaves no record.
  - `todo { action: 'decide', text: '<source or promise text>', reason: '<why>' }` — resolves an OPEN record by `source` (exact, then case-insensitive) or by its `text` (exact, then case-insensitive); sets `decision: reason`. Refusals (exact): unknown — `No unassigned promise named "${text}".\n${promiseList()}`; no reason — `A decision names its reason — say why this promise needs no task.\n${promiseList()}`.
  - `list` appends, when open records exist: the line `Unassigned promises:` then `◇ ${source} — ${text}` per open record (closed records are not listed).

- [ ] **Step 1: Write the failing tests** (`src/assistant/__tests__/plan.test.ts`)

'a dropped item's source becomes an unassigned promise' (one test each for `remove`, `set`-omission, `clear`); 'an item naming a promise's source claims it back'; 'an update to <no source> releases its source to the inventory'; 'moving to another source releases the old one'; 'a done item leaves no promise behind'; 'a decision closes a promise and keeps its reason, the record stays'; 'deciding on nothing named is refused, and a decision without a reason is refused'; 'two items sharing a source leave one promise when both drop'; 'removing one of two items sharing a source leaves no promise while the other carries it'; 'a decided promise whose source reappears is a new promise — the decision is not swallowed'.

- [ ] **Step 2: Run to verify they fail**

Run: `bun test src/assistant/__tests__/plan.test.ts` — Expected: FAIL on `promises`/`decide`.

- [ ] **Step 3: Implement the inventory in `src/assistant/plan.ts`**

Record store inside `createPlan`, the transitions exactly as pinned, `decide`, and the `list` block. No record for a `done` source.

- [ ] **Step 4: Run to verify they pass**

Run: `bun test src/assistant/__tests__/plan.test.ts` — Expected: PASS.

- [ ] **Step 5: Session round-trip** (`src/assistant/__tests__/conversation-session.test.ts`, `sessions.ts`, `conversation-session.ts`)

Test 'promises ride a save and a load — closed records with their reason too'. `Session.promises?: PromiseItem[]` (additive comment after `outcome`'s precedent); `snapshotSession` writes `c.plan.promises()`; `applySession` passes them to `load`. Run until green.

- [ ] **Step 6: Tool schema** (`src/loader/__tests__/tools.test.ts`, `tools-core.ts`)

Test 'todo takes a decide action with a reason' (enum contains `decide`; `reason` param exists). Implement; run until green.

- [ ] **Step 7: Docs and commit**

`sessions-journal-spec.md` + `AGENTS.md` (the promise lifecycle and `decide`, in the same sections Task 1 touched); CHANGELOG.

```bash
git add src/assistant/plan.ts src/assistant/sessions.ts src/assistant/conversation-session.ts \
  src/loader/tools-core.ts src/assistant/__tests__/plan.test.ts \
  src/assistant/__tests__/conversation-session.test.ts src/loader/__tests__/tools.test.ts \
  docs/internal/agents/sessions-journal-spec.md AGENTS.md CHANGELOG.md
git commit -m "feat: a dropped design line becomes an unassigned promise"
```

### Task 3: the inventory on screen and in the model's block

**Files:**
- Modify: `src/assistant/system-prompt.ts` (`planBlock`, ~line 103)
- Modify: `src/views/modals.ts` (`planView`/`planBlockRows`/`planLine`, ~lines 2294-2322, drawing at 2823-2838) and `src/plugins/assistant.ts` (the `todo` prop, ~lines 3313/3384/3400/4375)
- Test: `src/assistant/__tests__/system-prompt.test.ts`, `src/views/__tests__/modals.test.ts`
- Docs: `CHANGELOG.md`

**Interfaces:**
- Consumes: Task 2's `PromiseItem` (`source` is all the drawing needs).
- Produces:
  - `planBlock` gains, after `describePlan(plan)`, when open records exist: the lead line `Unassigned promises — each needs a task or a decision:` then `◇ ${source} — ${text}` per open record. Empty inventory → block unchanged (no lead line).
  - The drawn `▾ plan` block: promise rows after the item window and its summary row — `◇ ${source}` in `m.warn`, at most 3 rows, then `+N promises`; `planBlockRows` counts them. The one-row fallback (`planLine`) appends ` · ◇ ${source}` (+ ` +N` when more) on both the normal and the `plan · ☑ all done` line.
  - The `todo` prop of `ChatRoomInput` gains `promises?: { source: string }[]`.
- [ ] **Step 1: Failing tests** — `system-prompt.test.ts`: 'the plan block names each unassigned promise, nothing when the inventory is empty' (asserts the lead line and `◇ the unread counter — …`); `modals.test.ts`: 'a promise row sits under the plan, and the one-row fallback names the first' (frames on `backend.lastFrame`, the prompt's `rowOf` idiom).
- [ ] **Step 2: Run to verify they fail** — `bun test src/assistant/__tests__/system-prompt.test.ts src/views/__tests__/modals.test.ts` — FAIL.
- [ ] **Step 3: Implement** the three Produces items (drawing only — no behaviour in the view layer).
- [ ] **Step 4: Run to verify they pass.**
- [ ] **Step 5: CHANGELOG entry** (an unassigned promise has its own line on screen and in the model's block) **and commit**

```bash
git add src/assistant/system-prompt.ts src/views/modals.ts src/plugins/assistant.ts \
  src/assistant/__tests__/system-prompt.test.ts src/views/__tests__/modals.test.ts CHANGELOG.md
git commit -m "feat: an unassigned promise has a line of its own on screen"
```

### Task 4: the `Promises` handoff lane

**Files:**
- Modify: `src/assistant/compaction.ts` (`HANDOFF_SECTIONS` line 12, `HEADING` 17-24, `SPELLING` 80-87, `compactionInstruction` 38-52)
- Test: `src/assistant/__tests__/compaction.test.ts` (fixture churn from the new required section), `src/__tests__/compact-handoff.e2e.test.ts`
- Docs: `CHANGELOG.md`

**Interfaces:**
- Consumes: Task 2's open records via the visible blocks.
- Produces:
  - `HANDOFF_SECTIONS` = `['Goal', 'Done (verified)', 'Claims', 'Promises', 'In progress', 'Open decisions', 'Facts learned']`; `SPELLING['Promises'] = /^promises?(?![a-z])/i`; `summaryProblem` requires it like the rest (it iterates `HANDOFF_SECTIONS`).
  - The instruction line (exact): `## Promises — what the design promised that no task carries: an unassigned promise per line, each with its design line, "none" when every promise has a task or a recorded decision.`
- [ ] **Step 1: Failing tests** — 'a summary with no Promises section is refused'; 'a carried promise keeps its design line' (`summaryProblem` clean on a `## Promises` lane naming a source). Then update every fixture that assembles the full section set (the 23-row matrix included) to carry the lane.
- [ ] **Step 2: Run** — `bun test src/assistant/__tests__/compaction.test.ts` — the two new names FAIL, then green after fixtures.
- [ ] **Step 3: Implement** the section, spelling and instruction (compaction instruction copy is off the base budget — it rides the compaction message).
- [ ] **Step 4: Review-Focus pin** (`src/__tests__/compact-handoff.e2e.test.ts`): 'an open promise survives the fold' — after a compaction, the handoff text carries `## Promises` naming the dropped source; the restored session's block still lists it (Task 2's key). Run the file green.
- [ ] **Step 5: Commit**

```bash
git add src/assistant/compaction.ts src/assistant/__tests__/compaction.test.ts \
  src/__tests__/compact-handoff.e2e.test.ts CHANGELOG.md
git commit -m "feat: the handoff carries unassigned promises like it carries goals"
```

**→ Wagon A review gate.**

---

## Wagon B — the oracle and the reviewer seat

### Task 5: `ui-frames --expect`

**Files:**
- Create: `src/__tests__/helpers/ui-expect.ts` (pure matcher + report; `scripts/ui-frames.ts:23` already imports from this helpers directory)
- Create: `src/__tests__/ui-expect.test.ts`, `src/__tests__/ui-frames-expect.test.ts` (spawn smoke)
- Modify: `scripts/ui-frames.ts` (the `frame` closure at 75-81, argv at 26-31, header 1-17), `package.json`

**Interfaces:**
- Produces:
  - `type FrameExpect = { has?: string[]; not?: string[] }`
  - `checkFrameExpect(e: FrameExpect, frameText: string): { ok: true } | { ok: false; missing: string[]; unexpected: string[] }`
  - Report lines (exact): held — `ok   ${scenario} · ${checkpoint} — ${n} checks`; miss — `MISS ${scenario} · ${checkpoint} — missing: "${s}"` (one line per missing/unexpected string, `unexpected: "${s}"`); a run's totals line — `scenarios: ${n} · checks: ${m} · missed: ${k}`; a scenario that declared no expectations prints `no checks` after its banner.
  - `frame(title: string, expect?: FrameExpect)`; `--expect` checks each expectation at capture against the same `ui.backend.lastFrame` the frame prints and prints the report lines; exit `1` when any missed, `0` when none, `2` for an unknown scenario or `--expect` with `--size` (error: `--expect checks the canonical size — drop --size`). The header's "It asserts nothing — behaviour belongs in the tests, this is for eyes." is rewritten to state the two modes.
  - `package.json`: `"ui:check": "bun scripts/ui-frames.ts --expect"`.
- [ ] **Step 1: Failing matcher tests** (`src/__tests__/ui-expect.test.ts`): 'a frame that holds what is expected passes'; 'a miss names the missing string'; 'not: an absent string is a miss when present'; the report strings above; 'a scenario with no checks is marked, not green'.
- [ ] **Step 2: Run → fail; implement `src/__tests__/helpers/ui-expect.ts`; run → pass.**
- [ ] **Step 3: Failing spawn smoke** (`src/__tests__/ui-frames-expect.test.ts`): `Bun.spawn(['bun','scripts/ui-frames.ts','--expect','input'])` exit `0` and stdout matching the totals line `/scenarios: 1 · checks: \d+ · missed: 0/` (do NOT assert a per-checkpoint `ok` line — Task 6 fills the expectations and must not break this test); `['--expect','--size','80x24','input']` exit `2`; `['--expect','nope']` exit `2`. Run → fail.
- [ ] **Step 4: Implement in `scripts/ui-frames.ts`** (the closure signature, the `--expect` collect-and-check path, exit codes, size refusal, header rewrite). Run the smoke green.
- [ ] **Step 5: Hand-check the miss path:** add a bogus `has` to one frame, run `bun scripts/ui-frames.ts --expect <that scenario>`, see `MISS …` and exit 1; revert.
- [ ] **Step 6: Run `bun run ui:check`** — exits 0, `no checks` markers present (the set lands in Task 6).
- [ ] **Step 7: Commit**

```bash
git add src/__tests__/helpers/ui-expect.ts src/__tests__/ui-expect.test.ts \
  src/__tests__/ui-frames-expect.test.ts scripts/ui-frames.ts package.json
git commit -m "feat: ui-frames scenarios can be checked, not just looked at"
```

### Task 6: the regression set

**Files:**
- Modify: `scripts/ui-frames.ts` (scenario bodies only)

**Interfaces:**
- Consumes: Task 5's `FrameExpect` shape on `ui.frame`.
- Produces: expectations at the meaningful checkpoints of all 12 scenarios (`input`, `completion`, `multiline`, `streaming`, `tools`, `turn`, `bg`, `pauses`, `answer`, `runOutput`, `live-command`, `panelRight`/`panelBottom`, `diff`). Every scenario ends with at least one check.
- [ ] **Step 1-13: per scenario** — run `bun scripts/ui-frames.ts <scenario>` to read its frames; add `expect: { has: [...] }` at each meaningful checkpoint with the stable strings the frame shows (labels, markers, hint words, panel titles; never caret-column or wrapping artifacts); run `bun scripts/ui-frames.ts --expect <scenario>` green after each.
- [ ] **Step 14: `bun run ui:check`** — exit 0, totals `checks: N` with no `no checks` line, N printed in the step's report.
- [ ] **Step 15: Commit**

```bash
git add scripts/ui-frames.ts
git commit -m "test: the ui frames carry their expectations"
```

### Task 7: the `@reviewer` convention

**Files:**
- Modify: `docs/usage.md` ("Agent files", line ~472)
- Create: `src/__tests__/reviewer-template.test.ts`

**Interfaces:**
- Produces: the documented template (pinned copy) — a `reviewer.md` agent file:

```markdown
---
description: checks work against the design and ends with a verdict
writes: deny
auto: reads
---
You are the reviewer. Read the design document the task names, then the working
tree. The DESIGN is the checklist — not the plan the code was written from. Walk
its promises one by one and say where each stands: implemented (name the file
and line), missing, or changed by a recorded decision.

End your report with exactly one line:
Verdict: approve
or
Verdict: needs fixes: <one line per finding>
```

  plus a short convention paragraph beside it: a completion claim in the final answer names a verdict from an `@reviewer` run; the verdict line is the last line of the review's report; the review reads the design, never the plan.
- [ ] **Step 1: Failing test** (`src/__tests__/reviewer-template.test.ts`) — 'the documented reviewer template ends in the verdict lines': reads `docs/usage.md`, asserts `Verdict: approve` and `Verdict: needs fixes` appear in one fenced block that names `reviewer.md`.
- [ ] **Step 2: Run → fail; write the docs section (the template above, verbatim) and its paragraph; run → pass.**
- [ ] **Step 3: Commit**

```bash
git add docs/usage.md src/__tests__/reviewer-template.test.ts
git commit -m "docs: the reviewer seat — an agent file convention with a verdict"
```

### Task 8: the two claims clamps, and the budget

**Files:**
- Modify: `src/assistant/system-prompt.ts` (`baseStatic`'s `directive`, line ~75)
- Test: `src/assistant/__tests__/system-prompt.test.ts`; budget gates `src/__tests__/queue-mid-turn.rig.test.ts`, `src/__tests__/auto-compact.e2e.test.ts` (run only — never edited)
- Docs: `CHANGELOG.md`

**Interfaces:**
- Consumes: Task 7's verdict convention (named in copy), Task 5's `--expect` run (named in copy).
- Produces: two sentences appended to the claims-clamp family in `directive` (exact):
  - `A claim about what the UI does names the ui-frames scenario that shows it, and stands on an --expect run of that scenario.`
  - `Call the whole task done, ready or fixed only behind a named reviewer's verdict; with none, say what was done and what remains — "claimed, not verified".`
- [ ] **Step 1: Measure the headroom.** Add a temporary `console.log('base', base)` above the asserts in both budget tests, run `bun test src/__tests__/queue-mid-turn.rig.test.ts src/__tests__/auto-compact.e2e.test.ts`, record both numbers against their thresholds (`WINDOW*0.8`, `WINDOW*0.4`), revert the log.
- [ ] **Step 2: Failing tests** (`system-prompt.test.ts`) — 'the claims clamps name the scenario and the verdict': both sentences appear in the system prompt.
- [ ] **Step 3: Implement** the two sentences at the end of the claims-clamp part of `directive`.
- [ ] **Step 4: Budget gate.** Run both budget tests. If either exceeds: trim NON-pinned prose in `baseStatic` (identity, `writeLangDirective`, `todo` schema descriptions in `tools-core.ts`) — same rule, fewer words; wave-1 pinned phrases stay verbatim — until both pass. If the recorded headroom of Step 1 is negative before the new copy, trim first, then add.
- [ ] **Step 5: CHANGELOG entry** (a whole-task completion claim stands behind a named review verdict; a UI claim names its scenario) and run the focus suites + a full `bun test` against the baseline.
- [ ] **Step 6: Commit**

```bash
git add src/assistant/system-prompt.ts src/loader/tools-core.ts \
  src/assistant/__tests__/system-prompt.test.ts CHANGELOG.md
git commit -m "feat: completion claims stand behind a review verdict"
```

**→ Wagon B review gate, then the final whole-branch review.**
