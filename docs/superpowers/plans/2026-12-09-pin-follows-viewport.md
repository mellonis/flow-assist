# Pin-follows-viewport Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the pinned question over the conversation captions the rows on screen — it names the question whose answer the visible rows are, not the newest question of the chat.

**Architecture:** one rule in the conversation's row renderer (`src/views/modals.ts`, the `ChatMessages`' pin): the pin is the newest user message entirely above the viewport top, painted as today; no such message, or the top row is a question's own row, and no pin is painted. Rows learn the message they came from (`n`) so the pin can fold that message's text.

**Tech Stack:** TypeScript, React 19, `@flowtty/react`; `bun test` e2e against the scripted-model harness (`src/__tests__/helpers/scripted.ts`).

**Spec:** `docs/superpowers/specs/2026-12-09-pin-follows-viewport-design.md`

## Global Constraints

- The pin is paint only: nothing is sent, stored or journalled because of it.
- The pin stays ONE row: the message's text folded (`/[\s\p{Cc}]+/gu` → one space, trimmed), cut at the width with `…` (`headClusters(text, 60)` as today).
- `MIN_ROWS_TO_PIN` and the pin's overlay geometry (`absolute`, `top: 0`, the person's own ground, `selectable: false`) are unchanged; a click on the pin still lands on the pin and reads no row (`Viewport.pinned` keeps meaning "the pin is painted over the top row").
- The scroll anchoring (`anchorRow`, `scrollTo.pin`, "a block's first row under the pin") reads the pin's row the same way and is untouched: the pin is one row whether it names the newest question or an older one.
- Comments and test names in English, present tense; no history words (`used to`, `no longer`, `previously`).

## Review Focus

- Scrolled up inside an older answer while a newer question exists — the pin must name the older question (the case the issue reports). → Task 1 test a.
- The streaming end — the question rolled up over its own answer keeps pinning exactly as before. → pinned by Task 1's tests only through existing `answer-anchor.e2e` claims; a reviewer reruns that suite.
- The boundary between two questions — the pin flips to the older question as the newer one's rows enter the screen, and away from it as they leave. → Task 1 test b.
- The top row IS a question's own row — the pin is gone (the question is right there; a pin over it would cover it with another question). → Task 1 test c.
- A question typed over several lines — the pin folds it to one row, cut with an ellipsis. → existing pins in `chat-modes.e2e`/`answer-anchor.e2e` cover the folding; a reviewer checks the fold helper is fed the pinned message, not a row.

---

### Task 1: The pin's rule and its tests

**Files:**
- Modify: `src/views/modals.ts` — `ChatRow` (add `n?: number`), `chatRows` (stamp `n` per row), the pin scan and `pinned`/`stickyText` (~L187, ~L2171, ~L2194–2231)
- Test: `src/__tests__/answer-anchor.e2e.test.ts` (it owns "Where the eye is left"; its `conversation()` helper reads the drawn rows)

**Interfaces:**
- Consumes: `chatRows(messages, o)` rows carry `role` and `first` (as today); `view.top`/`view.height` from the list; `MIN_ROWS_TO_PIN`.
- Produces: `ChatRow.n?: number` — the index in `messages` of the message the row came from; `chatRows` stamps it on every row it builds. Later readers (none planned) may use it as the row↔message answer.

- [ ] **Step 1: Write the failing tests** in `src/__tests__/answer-anchor.e2e.test.ts`

Boot one conversation with two turns (the harness's `ScriptedModel` scripts turn by turn); the questions' text comes back in the pin folded to one row, so keep each question to one line.

```ts
test('the pin names the question whose answer the visible rows are', async () => {
  // Q1 → a long answer of numbered lines; Q2 → a short answer. Scrolled up so the
  // viewport sits inside Q1's answer, the pin names Q1 — not the newest question.
  const model = new ScriptedModel();
  model.script([{ text: items('first', 1, 40) }], [{ text: 'short answer' }]);
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('what is the first thing');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('first 40'));
  await ui.type('and the second');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('short answer'));
  await ui.press('pageup');
  await ui.press('pageup');
  const rows = conversation(ui.backend.lastFrame);
  expect(rows[0]).toContain('❯ what is the first thing');
  expect(rows.join('\n')).not.toContain('' /* the pin is one row: no second pin */ 'and the second' + ' at row 0');
});

test("the pin flips at a question's boundary and goes where the question itself is on screen", async () => {
  // The same two turns. One page down from the older answer, the newer question's own
  // row reaches the screen's top: the pin is gone — the question captions itself. One
  // page further down, the pin is the newer question again.
  …
});

test("the top row of a question leaves no pin over it", async () => {
  // Scrolled so the newest question's own row is the screen's top row: no `❯ ` over it.
  …
});
```

The exact scrolls are chosen by probing the two-turn world's rows (the plan fixes the
claims, not the page counts: a test may use `pageup`/`pagedown` or the wheel until the
named row reaches the named place, once, then assert).

- [ ] **Step 2: Run the tests to see them fail**

Run: `bun test src/__tests__/answer-anchor.e2e.test.ts`
Expected: the new tests fail (the pin names the newest question over older rows; the row-0 assertions answer `Received: …and the second…`), the rest stay green.

- [ ] **Step 3: Implement the rule** in `src/views/modals.ts`

Past `lastUserText`'s scan (~L2194) the pin becomes:

- `pinKey` — the newest row `i < view.top` with `rows[i].role === 'user' && rows[i].first`, found by one backwards walk from `view.top - 1`; `pinText` — that row's message `messages[rows[i].n!]` content folded as today (the same `.replace(/[\s\p{Cc}]+/gu, ' ').trim()`), then `headClusters`/`…` as today.
- `pinned = !!view && view.height >= MIN_ROWS_TO_PIN && pinKey >= 0 && rows[view.top]?.role !== 'user'` — `lastUserKey`'s two arms are gone; the question's own top row answers `role === 'user'` (a quiet `!command` row too).
- `chatRows` stamps `n: <message index>` on every row it builds; `ChatRow` gains `n?: number` with one comment line ("the message the row came from (`messages`' index) — what the pin reads its text from").
- `lastUserKey`/`lastUserText` (the last-question scans) go away; `stickyText`/`sticky`/the overlay and `pinnedRef` keep their shape, reading `pinText`/`pinned`.

- [ ] **Step 4: Run the tests to see them pass**

Run: `bun test src/__tests__/answer-anchor.e2e.test.ts`
Expected: PASS, every claim of the suite (the `conversation()` rows helper's `toHaveLength(19)` included).

- [ ] **Step 5: Rerun the suites that read the pin's rows**

Run: `bun test src/__tests__/answer-anchor.e2e.test.ts src/__tests__/chat-modes.e2e.test.ts src/__tests__/pager.e2e.test.ts`
Expected: PASS — the streaming pin (`answer-anchor`), the question-fits-whole and anchor rows (`chat-modes`), the pager's anchored answer (`pager`).

- [ ] **Step 6: Commit**

```bash
git add src/views/modals.ts src/__tests__/answer-anchor.e2e.test.ts
git commit -m "the pinned question follows the reading"
```

### Task 2: The docs and the gates

**Files:**
- Modify: `docs/internal/agents/chat-spec.md` ("Where the eye is left" — the pinned-question line), `CHANGELOG.md`
- No test: the docs' claims are Task 1's tests.

**Interfaces:**
- Consumes: the rule from Task 1.

- [ ] **Step 1: Write the rule in `docs/internal/agents/chat-spec.md`**

In "Where the eye is left", where the pinned question is named, state it in one sentence each: the pin captions the rows on screen — the newest question whose rows have all left the top; with the question's own rows on the top, or no question above, no pin.

- [ ] **Step 2: Write the `CHANGELOG.md` entry** under `## Unreleased`: the pinned question follows the reading — it names the question whose answer the visible rows are (one line, the same words the spec uses).

- [ ] **Step 3: Run the gates**

Run: `bun run typecheck && bun test ./src ./scripts ./packages`
Expected: PASS everywhere except the known `plugin-chat-command` click pin (issue #164, red on master before this branch).

- [ ] **Step 4: Commit**

```bash
git add docs/internal/agents/chat-spec.md CHANGELOG.md
git commit -m "docs: the pinned question follows the reading"
```
