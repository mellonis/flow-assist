# The reviewer's verdict is a record — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A claim-shaped final answer names a verdict the session record holds; where none exists, the host routes exactly one `@reviewer` turn and the answer names the verdict it returns.

**Architecture:** A pure module (`src/assistant/reviews.ts`) owns the claim pattern, the verdict parser and the naming line. A verdict is parsed where a child's report is delivered (`childResultText` channel) and stored as an additive `Session.verdicts` key. The zero-tool round's answer-fix seam runs a `claimReview` hook supplied by `runTurn`: record hit → the answer is fixed with the verdict named; miss → one reviewer child (the `@reviewer` profile through the same spawn path the `subagent` tool uses), or a rule-naming bounce when none can run.

**Tech Stack:** TypeScript (Bun test, zod config schema), React-terminal host (no UI change in this wave).

**Spec:** `docs/internal/plans/2026-12-05-reviewer-record.md` (the design argues from `2026-12-04-promises-oracles-reviewers.md`, item 7).

## Global Constraints

- English for code, comments, docs and test names; the CHANGELOG entry in the same commit as the behavior (`CHANGELOG.md`, `## Unreleased` top).
- Commits: `Ruslan Gilmullin <mellonis@yandex.ru>`, no attribution trailers; src imports end `.js`, tests import `.ts` (the established style).
- Session state is additive-keyed: `version` stays 1, a reader that knows no key ignores it (`sessions.ts`); `verdicts` follows the `evidence`/`promises` precedent.
- Prompt budget gates hold unchanged: `src/__tests__/queue-mid-turn.rig.test.ts` `base < WINDOW*0.8`, `src/__tests__/auto-compact.e2e.test.ts` `base < WINDOW*0.4`. `baseStatic` copy is NOT touched in this wave (the third clamp already landed); the routed reviewer's prompt is per-review runtime copy, off the base budget. If any change moves `base`, trim non-pinned prose first — never the pinned claims phrases.
- Receipts stay mandatory: a verdict is a second seat beside `evidence`, never a substitute (design anti-goal).
- The verdict is parsed ONLY from a delivered child report's trailing line — never from the answer text.

## Review Focus

- A passing remark ("the build is done", "the tests are green") must NOT be taken as a completion claim and must trigger neither routing nor a bounce — Task 1's `claimShaped` matrix.
- A child report whose last line is no `Verdict:` line stores nothing and names nothing; a claim behind it must not fabricate one — Task 2 and Task 4 (the bounce).
- An SDD-style run that already delivered a verdict must see zero reviewer spawns on its claim-shaped answer — Task 3's record-hit rig.
- A `needs fixes` verdict is named as it stands: no repair loop, no second review — Task 4's rig pin.
- `ai.reviewer: 'ask'` declined by the person routes nothing and leaves the answer untouched — Task 5's rig pin.

---

### Task 1: `reviews.ts` — the claim pattern, the verdict parser, the naming line

**Files:**
- Create: `src/assistant/reviews.ts`
- Test: `src/assistant/__tests__/reviews.test.ts`

**Interfaces:**
- Consumes: nothing (pure).
- Produces (later tasks rely on these exact names):
  - `type ReviewVerdictKind = 'approve' | 'needs-fixes'`
  - `type ReviewVerdict = { kind: ReviewVerdictKind; text: string }` (`text` = '' for `approve`, the findings tail for `needs fixes`)
  - `claimShaped(answer: string): boolean`
  - `verdictOf(report: string): ReviewVerdict | null`
  - `nameVerdict(v: ReviewVerdict, from: string): string` — the one line the fixed answer gains (see Step 1 for its exact text)

- [ ] **Step 1: Write the failing tests** (`reviews.test.ts`)

```ts
// claimShaped — the claim is about the task as a whole (the last non-empty line):
test('a last line that declares the task done is a claim', ...)      // 'Done.' / 'The task is done.' / 'All done.' / 'This is ready.' / 'Fixed.' / 'We are complete.' → true
test('a work remark about one artifact is not a completion claim', ...) // 'The build is done.' / 'The tests are green.' / 'The migration is complete.' → false
test('a completion word before the last line claims nothing', ...)      // 'Done.\nOne thing remains: the doc.' → false (the LAST line is the claim position)

// verdictOf — only the LAST non-empty line counts, exact prefix `Verdict: `:
test('an approve tail parses', ...)          // '...\nVerdict: approve' → { kind: 'approve', text: '' }
test('a needs-fixes tail parses with its findings', ...) // '...\nVerdict: needs fixes: the seal is unchecked' → { kind: 'needs-fixes', text: 'the seal is unchecked' }
test('a report whose last line is no verdict stores nothing', ...) // 'Looks done.\nVerdict: approve\nlate prose' → null ; and 'no verdict here' → null

// nameVerdict — the exact trailing line the fixed answer gains:
test('the naming line names kind, text and source', ...)
```

`nameVerdict({ kind: 'approve' }, 'reviewer')` → `'Stands on the reviewer\'s verdict: approve — reviewer'`;
`nameVerdict({ kind: 'needs-fixes', text: 'the seal is unchecked' }, 'reviewer')` →
`'Stands on the reviewer\'s verdict: needs fixes: the seal is unchecked — reviewer'`.

`claimShaped` rule (the matrix above is its law): take the answer's last non-empty line. It is a claim when the line is just `Done|Ready|Fixed|Complete|Completed` (punctuation optional), or when its subject is task-level — `the task|this task|the job|the work|it|everything|all|we|I` — before a `done|ready|fixed|complete|completed` predicate. A completion word with a named artifact subject ("the build", "the tests") is a remark. Conservative by design: the matrix, not a wide net.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test src/assistant/__tests__/reviews.test.ts`
Expected: FAIL — `reviews.ts` does not exist.

- [ ] **Step 3: Implement `reviews.ts`** — the three exports and the two types per Step 1; the inspect is the matrix, nothing wider.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test src/assistant/__tests__/reviews.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/reviews.ts src/assistant/__tests__/reviews.test.ts
git -c user.name="Ruslan Gilmullin" -c user.email="mellonis@yandex.ru" commit -m "feat: the claim pattern and the verdict parser"
```

### Task 2: The verdict record — parsed at delivery, kept additively

**Files:**
- Modify: `src/assistant/conversation.ts` (the child-report delivery at the `childResultText(spec.label, r)` call, ~line 1414)
- Modify: `src/assistant/sessions.ts` (`Session` interface + the `loadSession` normalization beside `promises`)
- Modify: `src/assistant/reviews.ts` — `latestVerdict` beside Task 1's exports
- Test: `src/assistant/__tests__/conversation-session.test.ts` (extend)

**Interfaces:**
- Consumes: `verdictOf` (Task 1).
- Produces:
  - `Session.verdicts?: { kind: 'approve' | 'needs-fixes'; text: string; from: string; at: string }[]` — appended at delivery; `from` = the child's label; `at` = the delivery timestamp (ISO).
  - `latestVerdict(s: { verdicts?: { kind: 'approve' | 'needs-fixes'; text: string; from: string; at: string }[] }): { kind: 'approve' | 'needs-fixes'; text: string; from: string } | null` — the newest entry or null (in `reviews.ts`; Task 3 consumes it).

- [ ] **Step 1: Write the failing tests** (extend `conversation-session.test.ts`)

```ts
test('a delivered report with a verdict tail records the verdict; without one it records nothing', ...)
// drive a child through the rig; its report ends 'Verdict: approve' → session.verdicts = [{ kind:'approve', text:'', from:<label>, at: <iso> }]
// a second child report with no tail → verdicts unchanged
test('the verdicts key survives a save and load, and an older session without it reads whole', ...)
```

- [ ] **Step 2: Run the tests to verify they fail** — `bun test src/assistant/__tests__/conversation-session.test.ts` — Expected: the new tests FAIL.

- [ ] **Step 3: Implement** — at the delivery point call `verdictOf(r.text)` (a failed/stopped child carries no verdict — parse only `outcome === 'answer'` reports), append to `c`'s session record via `latestVerdict`'s home list, and normalize `verdicts` in `loadSession` like `promises`. Add `latestVerdict` to `reviews.ts` reading a `Session`-shaped `{ verdicts?: ... }`.

- [ ] **Step 4: Run the tests to verify they pass** (whole file).

- [ ] **Step 5: Commit** — `git add … && git commit -m "feat: a delivered verdict is kept in the session record"` (same author flags as Task 1).

### Task 3: The interception hook — record hit fixes the answer with the verdict named

**Files:**
- Modify: `src/config/schema.ts` — `ai.reviewer: z.enum(['off','ask','on']).optional()` (default `off`; leashed via `LEASH_ROOTS` already — person-set through `config set`).
- Modify: `src/assistant/conversation-turn.ts` — `turnOpts` carries `claimReview?: (draft: string) => Promise<{ answer: string } | { bounce: string } | null>` (the tagged contract: `null` — not claim-shaped / seat `off`, fix the draft as today; `{ answer }` — fix THIS text as the answer; `{ bounce }` — the seam below continues the turn with the bounce as a user message). Task 3 implements it: `null` when the answer is not claim-shaped or the flag is `off`, `{ answer: <draft with `\n\n${nameVerdict(v, v.from)}` appended> }` on a record hit, `null` while no record hit (Tasks 4–5 fill the miss paths).
- Modify: `src/assistant/agent.ts:1125`-seam — the zero-tool round becomes: `const review = opts.claimReview ? await opts.claimReview(roundContent) : null;` — `null` → `content = roundContent` as today; `{ answer }` → `content = review.answer`; `{ bounce }` → push the bounce as `role: 'user'` into the round history (the existing `current.push` + `continue` pattern) and the round is not the answer. Then `answered = true` and the unchanged commit/break only on the fix paths.
- Test: `src/__tests__/reviewer-seat.rig.test.ts` (the subagent rig pattern of `src/__tests__/subagent-left.rig.test.ts`)

**Interfaces:**
- Consumes: `claimShaped`, `nameVerdict`, `latestVerdict` (Tasks 1–2), the session record.
- Produces: the `claimReview` option surface; the `ai.reviewer` config key.

- [ ] **Step 1: Write the failing tests** (`reviewer-seat.rig.test.ts`)

```ts
test('a claim-shaped answer names the verdict already in the record — no reviewer run', ...)
// seed the record with a verdict (any delivered report — Task 2's channel) BEFORE the final answer;
// the scripted model then answers 'Done.'; expect: zero reviewer spawns, the answer ends
// with nameVerdict's line for the seeded verdict.
test('a passing remark is fixed untouched', ...)   // answer 'The build is done.' → no naming line appended
test('with the seat off the answer is untouched', ...) // claim-shaped answer, ai.reviewer absent/off → no naming line
```

- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement** the flag, the `turnOpts.claimReview` plumbing and the seam branch (one `await` before `break`; the drawn rows and `onLiveCommit` fire once, on the fixed text).
- [ ] **Step 4: Run to verify they pass.**
- [ ] **Step 5: Commit** — `"feat: a completion claim names the verdict in the record"`.

### Task 4: The routed reviewer turn, and the bounce when none can run

**Files:**
- Modify: `src/assistant/conversation-turn.ts` — the `claimReview` miss path: resolve `resolveAgent('reviewer', found)` (`src/assistant/agent-find.ts`); found → spawn exactly one child through the same spawn path the `subagent` tool uses (`src/assistant/agent-model.ts`: `agentRef`, the outcome await), `ChildSpec { kind: 'subagent', label: 'reviewer', by: 'model', prompt: <the draft answer + the replayed plan block>, agent: <the resolved AgentRef> }`; await it; the delivered report lands in the conversation through the usual `childResultText` delivery (Task 2's parse records its verdict); return the draft with `nameVerdict` appended. No verdict came back (no tail / failed / stopped) or no reviewer profile exists → return the draft UNFIXED and push one bounce line into the model's history (the existing `current.push({ role: 'user', … })` + continue pattern at the agent seam) — the hook answers `{ bounce: <the copy> }`, the seam pushes it and continues: `Call the whole task done only behind a named reviewer's verdict: <why — no reviewer agent file / the review left no "Verdict:" line>. Say what was done and what remains — "claimed, not verified".`
- Test: `src/__tests__/reviewer-seat.rig.test.ts` (extend)

**Interfaces:**
- Consumes: everything above; `childResultText` delivery (Task 2).
- Produces: the routed-report semantics the record already stores; the bounce copy (pinned verbatim).

- [ ] **Step 1: Write the failing tests**

```ts
test('a claim with no verdict behind it runs one reviewer, and the answer names its verdict', ...)
// scripted child answers with a trailing 'Verdict: approve'; expect exactly one reviewer spawn,
// its report delivered as a row, and the answer's trailing nameVerdict line.
test('a needs-fixes verdict is named as it stands — no second run, no repair loop', ...)
// the routed child answers 'Verdict: needs fixes: the seal is unchecked'; expect one spawn only
// and the answer naming 'needs fixes: the seal is unchecked'.
test('a review that leaves no verdict line bounces the claim, naming the rule', ...)
// the child answers with no tail; expect the bounce copy in the model's history and the answer
// reading "claimed, not verified" (the clamp's shelf) on the model's next round.
test('no reviewer agent file bounces the claim too', ...)
```

- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement** the miss path (the spawn is the same machinery as the `subagent` tool; the reviewer child is one short turn — no repair loop of any kind).
- [ ] **Step 4: Run to verify they pass.**
- [ ] **Step 5: Commit** — `"feat: a claim with no verdict behind it runs the reviewer seat once"`.

### Task 5: `ask` mode, docs, and the gates

**Files:**
- Modify: `src/assistant/conversation-turn.ts` — `ai.reviewer: 'ask'`: before Task 4's spawn, the existing confirm machinery offers the run (`PendingConfirm`; y → the routed turn, n → the draft lands untouched — the person's seat).
- Modify: `docs/usage.md` — the "Agent files" page's reviewer part gains one short paragraph: the structural step, the `ai.reviewer` flag (`off`/`ask`/`on`, default `off`, set with `config set ai.reviewer on`), and the naming line's shape.
- Modify: `CHANGELOG.md` — one entry under `## Unreleased`.
- Test: `src/__tests__/reviewer-seat.rig.test.ts` (extend) + the budget gates as a run.

**Interfaces:**
- Consumes: everything above.
- Produces: the documented contract.

- [ ] **Step 1: Write the failing tests**

```ts
test('ask asks before routing — y runs the seat, n leaves the answer untouched', ...)
// two rig runs under ai.reviewer 'ask': one answering the y/n yes (the child runs, verdict named),
// one no (no spawn, no naming line).
```

- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement** the y/n; write the docs paragraph and the CHANGELOG entry (the entry covers the whole wave: the record, the seat, the flag).
- [ ] **Step 4: Run the gates**

```bash
bun test src/assistant/__tests__/reviews.test.ts src/assistant/__tests__/conversation-session.test.ts src/__tests__/reviewer-seat.rig.test.ts
bun test src/__tests__/queue-mid-turn.rig.test.ts src/__tests__/auto-compact.e2e.test.ts   # base margins hold
bun run typecheck
```
Expected: PASS, `typecheck` clean; the two budget tests unchanged under their thresholds.

- [ ] **Step 5: Commit** — `"feat: the reviewer seat is a flag the person holds"`.
