# The session picker opens on every project's sessions — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/sessions` opens on every project's sessions, grouped by project, and the row
that is this chat's carries its own ground.

**Architecture:** One state default flips in `pickerStart` (`scope: 'all'`); the render
already branches its heading, counter and hint on the scope. The mark is one style on the
row's outer box, fed through `ListRow` as an optional `style`. No state, no schema, no
new palette roles.

**Tech Stack:** TypeScript 7 (strict, NodeNext), React 19 + `@flowtty/react`, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-09-sessions-all-default-design.md`

## Global Constraints

- No new palette colours: the marked row uses `m.userBg` with `color: m.text` (a window
  that paints its own ground sets its own ink — chat-spec).
- One session row stays one terminal line; the ground changes no layout or widths.
- The cursor row's look (`› `, bold accent title) is untouched; the two look apart when
  the cursor sits on the marked row.
- Keys, statuses, statuses' meanings and write rules: unchanged.

## Review Focus

- The cursor on the marked row: both marks must read at once (`›` first, ground under
  the whole row), not one overriding the other.
- The hovered row keeps its ground (the hover branch of `ListRow` must spread `style` too).
- In the `all` scope the current project's group must stay first (`pickerGroups` seeds it),
  and rows within a group stay newest first after a filter.
- The `N of T` counter and the heading stay truthful after a filter in the flipped default.
- The rename/delete y-n line and `^p`/`^x`/`^r` refusals keep their text; only the opening
  view changed.

---

### Task 1: The default view is the `all` scope

**Files:**
- Modify: `src/assistant/session-picker.ts:37-38` (`pickerStart`)
- Test: `src/assistant/__tests__/session-picker.test.ts` (the scope test at :144)
- Test: `src/__tests__/session-picker.e2e.test.ts` (the pins that open the picker)

**Interfaces:**
- Consumes: `pickerStart(rows: SessionRow[], project: string | null = null): PickerState`,
  `pickerKey`'s Tab flip (already symmetric).
- Produces: `pickerStart` seeds `scope: 'all'`; nothing else changes shape.

- [ ] **Step 1: Write the failing tests** in `session-picker.test.ts`: `pickerStart` returns
  `scope === 'all'`; a `tab` press lands on `'project'` and the next returns `'all'`;
  `pickerGroups(pickerStart(rows, '/repo/here'))` returns the project groups with
  `/repo/here`'s first. In `session-picker.e2e.test.ts`, update the opening pins to the
  grouped `all` view (project headers as `cutLeft` draws them, every session listed) and
  one test that `tab` lands on the project-only view.
- [ ] **Step 2: Run them to verify they fail**

Run: `bun test src/assistant/__tests__/session-picker.test.ts src/__tests__/session-picker.e2e.test.ts`
Expected: FAIL — `start.scope` is `'project'`; the e2e frame carries no foreign
project's rows.

- [ ] **Step 3: Flip the default** — `pickerStart` returns `scope: 'all'`; one line, the
  comment above the type at `session-picker.ts:14` updated to say which scope opens first.
- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test src/assistant/__tests__/session-picker.test.ts src/__tests__/session-picker.e2e.test.ts`
Expected: PASS (the whole files).

- [ ] **Step 5: Commit**

```bash
git add src/assistant/session-picker.ts src/assistant/__tests__/session-picker.test.ts src/__tests__/session-picker.e2e.test.ts
git commit -m "the session picker opens on every project's sessions"
```

### Task 2: The row this chat sits in carries its own ground

**Files:**
- Modify: `src/views/modals.ts:1959-1964` (`ListRow`, `HoveredListRow`)
- Modify: `src/views/modals.ts` `sessionRow` inside `renderSessionPicker` (~:3263)
- Test: `src/views/__tests__/modals.test.ts` (a picker row-styles test, next to the
  picker's other pins)

**Interfaces:**
- Consumes: `SessionRow.lock === 'ours'`; `theme.chat.userBg` / `theme.chat.text`.
- Produces: `ListRow({ hover, onClick, draw, style })` — `style?: Record<string, unknown>`
  spread on the row's outer box in both branches.

- [ ] **Step 1: Write the failing test** in `modals.test.ts`: render `renderSessionPicker`
  with one `lock: 'ours'` row in an `all`-scope state (a fixed `theme`), walk the returned
  element tree to that row's outer `Box`, and assert its props carry
  `backgroundColor: theme.chat.userBg` and `color: theme.chat.text`; assert the other
  rows carry neither, and that the cursor's row keeps `› ` in its mark cell with the
  ground under it when both meet.
- [ ] **Step 2: Run it to verify it fails**

Run: `bun test src/views/__tests__/modals.test.ts`
Expected: FAIL — the ours row's box carries no ground.

- [ ] **Step 3: Extend `ListRow` and mark the row** — `style?: Record<string, unknown>`
  spread on `box` in `ListRow` and forwarded to `HoveredListRow`'s box; `sessionRow`
  passes `{ backgroundColor: m.userBg, color: m.text }` where `r.lock === 'ours'`
  (the `mark` cell's own text styling stays as it is).
- [ ] **Step 4: Run the test to verify it passes**

Run: `bun test src/views/__tests__/modals.test.ts`
Expected: PASS (the whole file).

- [ ] **Step 5: Commit**

```bash
git add src/views/modals.ts src/views/__tests__/modals.test.ts
git commit -m "the session this chat is in is marked in the picker"
```

### Task 3: The words and the end gate

**Files:**
- Modify: `docs/usage.md` — The session picker (opens on all, grouped; Tab's view; the
  marked row)
- Modify: `AGENTS.md` — the session-picker rule line ("opens on the current project's
  sessions, Tab for all")
- Modify: `CHANGELOG.md` — one entry under Unreleased

- [ ] **Step 1: Rewrite the three places' wording** to the behavior the code now has;
  no new behavior promised.
- [ ] **Step 2: The end gate**

Run: `bun run typecheck && bun test ./src ./scripts ./packages`
Expected: the suite at its master baseline (the one pre-existing
`plugin-chat-command.e2e` failure of issue 156 allowed), nothing new red.

- [ ] **Step 3: Commit**

```bash
git add docs/usage.md AGENTS.md CHANGELOG.md
git commit -m "docs: the picker opens on all the sessions"
```
