# Pin-shows-only-❯ Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the pinned question is only ever a `❯ ` question — anything else that starts a topic ends its caption and is met with silence, and no pin covers a topic's own first row.

**Architecture:** the pin's scan becomes one exported pure function, `pinRow(rows, viewTop)`, in `src/views/modals.ts`: walk back from the viewport top for the newest topic-start row; pin it only if it is a `❯` question; every other topic-start means silence. The component keeps its MIN_ROWS_TO_PIN gate and overlay, reading `pinRow`'s answer (or -1). Unit tests pin the row vocabulary; e2e tests pin the drawn frames.

**Tech Stack:** TypeScript, React 19, `@flowtty/react`; `bun test` e2e against the scripted-model harness (`src/__tests__/helpers/scripted.ts`).

**Spec:** `docs/superpowers/specs/2026-12-10-pin-persons-line-design.md`

## Global Constraints

- The pin is paint only; nothing is sent, stored or journalled because of it.
- The pin stays ONE row: the message's text folded (`/[\s\p{Cc}]+/gu` → one space, trimmed), cut at the width with `…` (`headClusters(text, 60)` as today). Its face matches the row it names: bold `❯ ` for a typed question, dim `❯ ` for a `hostAsk` (`quiet`); the ground stays the person's (`m.userBg`).
- The vocabulary, one notion read three ways (the scan, the `rows[view.top]` guard, the drawn face):
  - **`❯` candidates** (may pin): `role === 'user' && first && !authored` — typed questions and `hostAsk` (`quiet`) alike.
  - **topic-starts** (end a caption; never pin themselves): first rows of `role === 'user' && !authored` (incl. `hostAsk`), `shell` (`!`/`‼`), `view` (a confirmed command), `bg` (a job), `ask` (`?`).
  - **not topic-starts** (keep the caption above them): `assistant` (`ƒ`, `→`), `authored` (`◆` deliveries — the work of the question under way), `note` (`·`), `btw`/`btw-answer`, `✎` change rows.
- `pinRow(rows: ChatRow[], viewTop: number): number` returns the index of the row to pin, or -1 for silence — silence also when `rows[viewTop]` is a topic-start row (it captions itself) or a `role === 'user' && !authored` row (the pinned question's own rows are on screen). The answer's `ƒ` first row, `◆` deliveries and `note` rows at `viewTop` do NOT silence (the core #169 case: the question rolls up over its own answer).
- `MIN_ROWS_TO_PIN`, the overlay geometry (`absolute`, `top: 0`, `selectable: false`), `Viewport.pinned`'s meaning, and the scroll anchoring (`anchorRow`, `scrollTo.pin`) are unchanged. The click path reads `pinRow`'s answer the same way the paint does (no second definition of the rule).
- The previous `lastUserKey`/`pinKey` scans (~modals.ts:2204–2230) go away or fold into `pinRow`; the `sent` scan at ~2210 (`user | shell | bg`) is a different question and stays as it is.
- Comments and test names in English, present tense; no history words (`used to`, `no longer`, `previously`).

## Review Focus

- A command's own first row at the viewport top: no pin covers it (it captions itself). → Task 1 e2e (c).
- A command's output filling the screen: silence, not the older question's words. → Task 1 e2e (a).
- Mid-turn `◆` delivery: the question's caption survives it (delivery rows are not topic-starts). → Task 1 unit.
- A `hostAsk` (`quiet`) line pins with the dim `❯ ` face; an `authored` line never pins. → Task 1 unit + face wiring.
- A click where the pin JUST was (a scroll took it away, click in the same gap) lands on the row under it — the row folds; it is not eaten as a pin click. → Task 2 e2e.

---

### Task 1: `pinRow` — the vocabulary, the wiring, the world tests

**Files:**
- Modify: `src/views/modals.ts` — add exported `pinRow`, replace the pin scan/guard (~L2204–2230 region: `lastUserKey`/`pinKey`/`pinned`), the pin's face (`sticky`'s marker reads `rows[pinKey].quiet`)
- Test: `src/views/__tests__/modals.test.ts` (vocabulary matrix), `src/__tests__/answer-anchor.e2e.test.ts` (drawn frames; its `pinWorld`/`conversation()` helpers)

**Interfaces:**
- Consumes: `ChatRow` fields `role`, `first`, `quiet?`, `authored?`, `n?` (as stamped by `chatRows`); `view.top` from the list; `MIN_ROWS_TO_PIN`.
- Produces: `pinRow(rows: ChatRow[], viewTop: number): number` — the index of the row to pin, or -1. Task 2 and the click path read this only.

- [ ] **Step 1: Write the failing unit tests** in `src/views/__tests__/modals.test.ts`

A table over the vocabulary; each case is a small rows array of `{ role, first, quiet?, authored? }` rows (cast to `ChatRow`, `spans: []`) and the expected `pinRow(rows, viewTop)`:

```ts
test('pinRow names the newest ❯ question above the viewport top', …)      // silence rules: case → expected
// candidates (pin): typed question (role user, first) → its index; hostAsk (quiet: true) → its index
// topic-starts (silence, -1): shell / view / bg / ask first rows
// authored (pass over): an authored row between the question and viewTop → the question's index
// guard: rows[viewTop].first (any role) → -1; rows[viewTop] a user non-authored later row of the
//        pinned question → -1; pinned question's rows scrolled past → older question's index
```

Assert every row of the matrix; the exact case list is the Global Constraints' three-kind vocabulary plus the two silence rows of `pinRow`'s contract.

- [ ] **Step 2: Run the unit tests to see them fail**

Run: `bun test src/views/__tests__/modals.test.ts`
Expected: FAIL — `pinRow` is not exported from `src/views/modals.ts`.

- [ ] **Step 3: Implement `pinRow` in `src/views/modals.ts` and wire it in**

Signature exactly `export function pinRow(rows: ChatRow[], viewTop: number): number`. One backwards walk from `Math.min(viewTop, rows.length) - 1` (keep the metrics-lag bound and its comment): at the newest topic-start row (`first` and one of the vocabulary's topic kinds), stop; if that row is a `❯` candidate (`role === 'user' && !authored`) and the guard rows hold (`rows[viewTop]` is not a topic-start row and not a `role === 'user' && !authored` row — see Global Constraints; `ƒ`, `◆`, `note` rows at `viewTop` never silence), return its index; otherwise -1. The component's `pinned` becomes `!!view && view.height >= MIN_ROWS_TO_PIN && pinRow(rows, view.top) >= 0`; `pinText`/`pinFace` read `rows[pinRow(...)]` (`quiet` → dim `❯ `, else bold; text folded and cut as today from `messages[row.n]`). The old `lastUserKey`/`pinKey` scans go away.

- [ ] **Step 4: Run the unit tests to see them pass**

Run: `bun test src/views/__tests__/modals.test.ts`
Expected: PASS, the whole matrix.

- [ ] **Step 5: Write the failing e2e world tests** in `src/__tests__/answer-anchor.e2e.test.ts`

Three claims on the drawn frame (`conversation()` rows; a world of one question with a long answer, then a typed `!`-command with long output — the command's text one line):

```ts
test('the pin is silent over a command’s output', …)          // scrolled into the command’s rows: no `❯ ` at row 0
test('the pin keeps its question while the command’s rows are below the eye', …) // (b) command rows entering at the
                               // screen bottom: still `❯ <question>` at row 0; past the boundary: silence
test('a command’s own first row is never covered by the pin', …) // that row at the viewport top: no `❯ ` over it
```

The exact scrolls, as before, are chosen once by probing the world's rows, then asserted.

- [ ] **Step 6: Run the e2e suite to see the new tests fail and the old ones pass**

Run: `bun test src/__tests__/answer-anchor.e2e.test.ts src/views/__tests__/modals.test.ts`
Expected: the unit matrix green (Step 4), the three new e2e FAIL (`Received: " ❯ what is the first thing"` where silence is asserted), the suite's existing claims green.

- [ ] **Step 7: Fix anything the frames disagree on** (the e2e asserts the unit's rule through the real renderer; if the two disagree, the vocabulary or the guard is wrong, not the test)

- [ ] **Step 8: Commit**

```bash
git add src/views/modals.ts src/views/__tests__/modals.test.ts src/__tests__/answer-anchor.e2e.test.ts
git commit -m "the pin shows only ❯"
```

### Task 2: the click's second direction, the docs, the gates

**Files:**
- Modify: `src/__tests__/answer-anchor.e2e.test.ts` (one new test), `docs/internal/agents/chat-spec.md` ("Where the eye is left"), `CHANGELOG.md`
- No code: the click path already reads `pinRow`'s answer after Task 1; this task's test proves the vanished-pin direction.

**Interfaces:**
- Consumes: `pinRow` from Task 1 (the click path's notion of the pin is that function; no second rule).

- [ ] **Step 1: Write the failing test** in `src/__tests__/answer-anchor.e2e.test.ts`

```ts
test('a click where the pin just was lands on the row under it', () => {
  // The pin is silent over a bg topic, and a bg job's own job line (`◆ … · 300 lines`)
  // folds its output: scroll past the boundary that silences the pin, land that fold
  // line at the viewport top, click it — the fold opens. A click eaten as a pin click
  // leaves it closed. Scroll and click in the same gap: nothing in between.
});
```

Stage it like Task 1's world (the fix wave's stale-`false` test stages its own fold world the same way: `ui.backend.mouse('down'/'up', x, y)`). `shell`/`bg` conversation rows are never fold-stretch rows, so the fold must be the job line's own (`jobEndParts`). If the harness cannot launch a `bg` job deterministically, the window at a foldable row is limited to a `view` block's folds or a shrink below `MIN_ROWS_TO_PIN` — report that as a concern rather than weakening the assertions.

- [ ] **Step 2: Run it to see it fail**

Run: `bun test src/__tests__/answer-anchor.e2e.test.ts`
Expected: the new test FAIL (the fold stays closed), everything else green. If it passes BEFORE any change, the test does not stage the window — rework it (the re-tell fix is covered in both directions only when the window is real).

- [ ] **Step 3: Decide from the failure** — the re-`tell` on pin flip already reports both directions; if the test stays red on behavior, fix `src/views/modals.ts`'s flip re-report (one clause), keeping `Viewport.pinned`'s meaning. If it goes green once staged properly, no code changes.

- [ ] **Step 4: Run the covering suites**

Run: `bun test src/__tests__/answer-anchor.e2e.test.ts src/__tests__/chat-modes.e2e.test.ts src/__tests__/pager.e2e.test.ts src/views/__tests__/modals.test.ts`
Expected: PASS except nothing — all green.

- [ ] **Step 5: Write the docs**

`docs/internal/agents/chat-spec.md`, "Where the eye is left": restate the pinned-question sentence — the pin shows only `❯` questions (typed, and `hostAsk` in its dim face); the newest one whose rows have left the top and whose topic still owns the rows on screen; any other topic (`!`-command, `bg`, `view`, `ask`) ends the caption and is met with silence; nothing covers a topic's own first row. Then `CHANGELOG.md` under `## Unreleased` (top of the list, newest first): one line — the pinned question shows only `❯`: silent over a command's output instead of captioning it with an older question.

- [ ] **Step 6: Run the gates**

Run: `bun run typecheck && bun test ./src ./scripts ./packages` (once, log to `/private/var/folders/dz/dbt0x_n177g27qyjf4zbnqqh0000gp/T/opencode/`, read the tail and any failures from the log)
Expected: PASS everywhere except the known `plugin-chat-command` click pin (issue #164, red on master). Frame-equality flakes under this worktree's long path (a `where`/`· last HH:MM` chip) and one load flake (`brain-daemon.rig`, `local.test` watch budget) are known environmental — confirm each is green standalone before calling it environmental.

- [ ] **Step 7: Commit**

```bash
git add src/__tests__/answer-anchor.e2e.test.ts docs/internal/agents/chat-spec.md CHANGELOG.md
git commit -m "docs: the pin shows only ❯"
```
