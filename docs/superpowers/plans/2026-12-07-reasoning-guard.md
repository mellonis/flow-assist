# Reasoning Guard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A runaway thinking stream is stopped where its repetition starts (or at a hard length cap), the failure is named honestly, and its debris is never stored whole.

**Architecture:** The thinking deltas flow through the same redaction-forwarding path as the answer (`agent.ts`'s `onThink` beside `onLive`); a second `createLoopGuard()` instance watches the accumulated THINKING exactly as `loopGuard` watches the answer, with a `REASONING_MAX_CHARS` cap as the non-repeating case. Storage goes through one new `capReasoning` helper; the `end` journal row gains two additive fields for recurrence detection.

**Tech Stack:** TypeScript 7 (NodeNext, strict), Bun 1.4 (`bun test`).

**Spec:** `docs/superpowers/specs/2026-12-07-reasoning-guard-design.md` (issue #155 carries the evidence).

## Gate map (the person's ruling: gates only where it matters)

- FULL task-review gate: **Task 1** and **Task 3**.
- Controller sanity pass (report + diff skim + typecheck/suites): Tasks 2, 4.
- Whole-branch final review: always, at the end.

## Global Constraints

- Healthy rounds are **byte-identical** to today: no change to answer text, reasoning text, or timing unless the guard trips (exact-repeat run ≥ `LOOP_MIN_RUN` 400 code units, or reasoning past the cap).
- Exact values: `REASONING_MAX_CHARS = 24_000` (one round's streamed thinking); storage head `8 000` chars; storage note `… [N chars of runaway thinking cut]` when the round's guard tripped, `… [N chars of thinking cut]` when it did not (a healthy over-cap round must not be called runaway — controller ruling 2026-12-07) (N = chars dropped); the runaway failure line `the thinking ran away (N chars) before any answer was written`; the true budget cut keeps `the reply was cut at the answer budget`.
- The guard sees REDACTED text (after `secretStream.push`), like the answer guard; the flush in `finally` passes the guard too — the kept text never moves after it is kept.
- Journal changes are ADDITIVE only (`reasoningChars?`, `maxRepeatRun?`; a reader's enum never grows). The journal is the host's record; a tool never writes it.
- House rules: comments English, present tense; no module-level conversation state; tests never touch the person's files; `bun run typecheck`; no `Co-Authored-By` trailer; commit messages below verbatim.

## Review Focus

- A healthy round must come out byte-identical (both channels) — the regression pin belongs to Task 1.
- The kept head ends exactly at the run's start, never inside a repeat — boundary pin (run of exactly 400 units), Task 1.
- Both trips abort the ROUND and not the turn: one `end` row, the turn ends as today's looped-answer does — Task 1/2.
- A session saved by the OLD code with a huge raw reasoning still loads and draws — Task 3.
- `maxRepeatRun` reports the true run across both channels and 0 on a clean turn — Task 4.

---

### Task 1: The reasoning guard (loop + length cap)

**Files:**
- Modify: `src/assistant/agent.ts` (the round assembly ~1048-1120: beside `roundContent`/`loopGuard`/`onLive`, add the thinking accumulator and its guard; the `looped` record and `roundStop` reuse)
- Modify: `src/assistant/loop-guard.ts` (no behavior change expected — reuse `createLoopGuard`)
- Test: `src/__tests__/looped-reasoning.e2e.test.ts` (model it on `looped-answer.e2e.test.ts`)

**Interfaces:**
- Consumes: `createLoopGuard(opts?): LoopGuard` with `LoopGuard.push(text): LoopHit | null` (`LoopHit { at: number; unit: string; dropped: number }`), `LOOP_MIN_RUN = 400` — `src/assistant/loop-guard.ts:27-45`.
- Produces: the round's `looped` record gains `channel: 'answer' | 'reasoning'` (additive; today's answer hit keeps `channel: 'answer'`, omitted is read as answer) and, for a cap trip, `channel: 'reasoning'` with `unit: '(length cap)'` and `at = REASONING_MAX_CHARS`. Export from `agent.ts` (or the round-result type it already fills): `reasoningStopped: { kind: 'loop' | 'cap'; at: number; dropped: number } | null` is NOT a new public seam — the existing `looped`/`end.looped` channel is extended and Task 2 reads it.

- [ ] **Step 1: Write the failing tests** (`src/__tests__/looped-reasoning.e2e.test.ts`):
  (a) a scripted model streams healthy reasoning then a 400+-unit exact repeat → the round aborts, the kept reasoning ends at `LoopHit.at` (assert the tail is not inside a repeat and the stored text contains the healthy head), and the answer never appears;
  (b) streaming reasoning of 24 001+ chars with NO repeat → the round aborts at `REASONING_MAX_CHARS`, kept head is exactly 24 000 chars;
  (c) a healthy round (short reasoning, real answer) is **byte-identical** to its pre-change shape (assert exact strings);
  (d) a repeat run of exactly 399 units is NOT a trip and runs to its natural end.
- [ ] **Step 2: Run to verify FAIL** — `bun test src/__tests__/looped-reasoning.e2e.test.ts` — expected: (a)/(b) do not abort (no guard on thinking), (c) fails only against the new record shape if it asserts it; note which.
- [ ] **Step 3: Implement in `agent.ts`** — mirror the `onLive` dance for thinking: accumulate the redacted thinking (`thinkStream.push` output) into `roundThink`, `thinkGuard.push(roundThink)`, on hit set `looped = { channel: 'reasoning', … }` once and `roundStop.abort()`, slice `roundThink` to `hit.at`; the `finally` flush passes the guard the same way. The cap: `roundThink.length >= REASONING_MAX_CHARS` trips once with `at = REASONING_MAX_CHARS`. Keep the answer path untouched.
- [ ] **Step 4: Run to PASS** — `bun test src/__tests__/looped-reasoning.e2e.test.ts`, then `bun test src/__tests__/looped-answer.e2e.test.ts` (unchanged), `bun run typecheck`.
- [ ] **Step 5: Commit** — `git commit -m "guard: the thinking loop is stopped where it starts"`.

### Task 2: Honest words for a runaway

**Files:**
- Modify: `src/assistant/conversation-turn.ts` (`budgetCut` at ~:914 and `failure = 'the reply was cut at the answer budget'` at :991)
- Test: extend `src/__tests__/looped-reasoning.e2e.test.ts` (two beats)

**Interfaces:**
- Consumes: Task 1's extended `looped` record (`channel`, `dropped`).
- Produces: for `channel: 'reasoning'` the turn's kept failure line reads `the thinking ran away (N chars) before any answer was written` (N = streamed thinking chars of the round); the true budget cut (`reasoning` short + `finish_reason: 'length'`) keeps `budgetTurn(2)` and `the reply was cut at the answer budget` byte-identical. `budgetNudge`/`budgetTurn` in `system-prompt.ts` are untouched.

- [ ] **Step 1: Write the failing tests**: (a) runaway reasoning round → the visible failure line contains `the thinking ran away` and the char count; (b) small reasoning + `finish_reason: 'length'` → still `the reply was cut at the answer budget`, byte-identical to today.
- [ ] **Step 2: Run to verify FAIL** on (a).
- [ ] **Step 3: Implement** — split the guard at `:914`/`:991` on the `looped.channel` it already holds.
- [ ] **Step 4: Run to PASS** — `bun test src/__tests__/looped-reasoning.e2e.test.ts`; `bun run typecheck`.
- [ ] **Step 5: Commit** — `git commit -m "say the thinking ran away, not the budget"`.

### Task 3: Bounded storage of thinking

**Files:**
- Create: `src/assistant/reasoning-cap.ts`
- Modify: `src/assistant/conversation-turn.ts` (the `answer`/`step` journal row's `reasoning: c.roundReasoning`; the parts copy near `addReasoning` usage)
- Modify: `src/assistant/conversation-session.ts:261` (`reasoning: c.roundReasoning` on the closing `end`)
- Test: `src/__tests__/reasoning-storage.test.ts`

**Interfaces:**
- Consumes: the round's `roundReasoning` as it stands.
- Produces: `capReasoning(text: string, tripped?: boolean): string` — byte-identical for ≤8 000 chars; above it, `text.slice(0, 8000) + '\n… [N chars of runaway thinking cut]'` (tripped) or `'\n… [N chars of thinking cut]'` (healthy) where N = `text.length - 8000`; idempotent (an already-capped string passes through unchanged). Every STORE of thinking goes through it (journal rows, `messages[].reasoning` and its `parts` copy, the closing `end`, and the old-session import path `rowOf`); what the person sees LIVE during the round is unchanged (live rows stream raw).

- [ ] **Step 1: Write the failing tests** (`src/__tests__/reasoning-storage.test.ts`): (a) a unit pin of `capReasoning` (both sides of 8 000, exact note text with the exact N); (b) a run with runaway reasoning → the journal `answer` row and the saved `messages[].reasoning` BOTH equal the capped string (not 198k), and the two are equal to each other (no unbounded second copy); (c) a session file written by the old code (a fixture with a huge raw `reasoning` string) still loads and its message still draws.
- [ ] **Step 2: Run to verify FAIL.**
- [ ] **Step 3: Implement** `reasoning-cap.ts` and thread `capReasoning` at the three stores.
- [ ] **Step 4: Run to PASS** — `bun test src/__tests__/reasoning-storage.test.ts src/__tests__/looped-reasoning.e2e.test.ts`; `bun run typecheck`.
- [ ] **Step 5: Commit** — `git commit -m "keep the head of a runaway, never the debris"`.

### Task 4: Telemetry on the `end` row

**Files:**
- Modify: `src/assistant/conversation-turn.ts:1081` (the `end` row)
- Modify: `docs/internal/agents/sessions-journal-spec.md` (the `end` event's field list)
- Test: extend `src/__tests__/reasoning-storage.test.ts`

**Interfaces:**
- Consumes: the turn's round bookkeeping (`looped` hits, the streamed thinking length).
- Produces: `end` gains `reasoningChars?: number` (thinking chars streamed this turn, BEFORE storage caps) and `maxRepeatRun?: number` (the longest exact run any guard reported this turn; 0 when none) — both omitted when 0/absent, additive only.

- [ ] **Step 1: Write the failing test**: a run with a runaway thinking turn → its `end` row carries `reasoningChars > 24_000`-class value and `maxRepeatRun` ≥ `LOOP_MIN_RUN`; a clean turn's `end` omits both.
- [ ] **Step 2: Run to verify FAIL.**
- [ ] **Step 3: Implement** (+ the spec doc line, worded as the code does it).
- [ ] **Step 4: Run to PASS** — `bun test src/__tests__/reasoning-storage.test.ts`; `bun run typecheck`.
- [ ] **Step 5: Commit** — `git commit -m "the end row says how far the thinking ran"`.
