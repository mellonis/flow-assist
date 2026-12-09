# Minors Cleanup (one wave, both repos) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the deferred minors the two finished runs left: prose that
overstates, two honesty gaps on `eas`' rare open paths, and the `res` item
identity collapse in recall.

**Architecture:** Behavior changes are three small seams — `bulkyItems`' item
key and `findItem`'s lookup in flow-assist, `capToolResult`'s default route and
`recallResult`'s header beside them, and `openScreen`/`openScreenThroughHost`
in the `eas` plugin. Everything else is prose that must match the code.

**Tech Stack:** TypeScript (Bun, strict); flow-assist host + the `eas` plugin
under `flow-assist-plugins`.

**Spec:** `docs/superpowers/specs/2026-12-09-minors-cleanup-design.md` (in the
flow-assist worktree — the plan argues from it; executors read both).

## Global Constraints

- Code, comments and docs in English, present tense. The `eas` model-facing
  strings stay Russian and in the plugin's own voice.
- Commits `Ruslan Gilmullin <mellonis@yandex.ru>`, no attribution trailers.
- No `HOST_API` change; the four cut notes (`cutNote`) stay byte-for-byte as
  they are.
- Where the work happens: the host repo work runs in the worktree
  `/Users/gilmullin.ruslan4/.local/share/opencode/worktree/d9f5a2/cut-result-recall`
  (branch `cut-result-recall`; `master` is fast-forwarded to it at delivery —
  do not touch the main checkout, which sits on `cd-recents`). The plugin work
  runs in `/Users/gilmullin.ruslan4/Developer/mellonis-workspace/flowtty-things/flow-assist-plugins`
  (on `master`).
- Per task, only the tests the task names. The wave ends with the one full
  gate per repo (Task 5). Host suite acceptance: no new failures against the
  known pre-existing red `src/__tests__/plugin-chat-command.e2e.test.ts:259`
  (it reproduces on `master`).
- One wave = one implementer; tasks commit as they go (one commit per task).
  Delivery after review: fast-forward host `master`, push both repos, rebuild
  and reinstall the host binary (`bun run test:binary` first), restart the
  daemon.

## Review Focus

1. Two messages carrying the same data (one cut, one whole): `recall` by their
   shared id must answer once, never "matches more than one" — Task 1's
   `findItem` test.
2. A recalled item whose content IS the kept cut copy: the header must not
   imply whole-ness — Task 2's `recallResult` test.
3. `capToolResult` called without a route (a future caller forgetting): the
   note must promise nothing — Task 2's default-route test.
4. The identity change must not break single-message replacement through
   `apiHistory` — Task 1 runs the whole `recall.test.ts`.
5. A contract-violating host mid-deferral: the seam answers honestly and does
   no store work in that branch — Task 4's shapeless-reply test asserts the
   store is untouched alongside the words.

---

### Task 1: `res` item identity — one item per message shape

**Files:**
- Modify: `src/assistant/recall.ts` (`bulkyItems`' `add`/`out` key, `findItem`)
- Test: `src/assistant/__tests__/recall.test.ts`

**Interfaces:**
- Consumes: `ChatMessage`, `hashOf`, `itemId` (existing, same file); `resultData`
  arrives through `bulkyItems`' `dataOf` as today.
- Produces: `bulkyItems` keeps MULTIPLE items sharing one `id` (one per
  distinct `contentHash`); `findItem(items, query): Found` answers at most one
  item per distinct id (its `ok: true` item is the first hit of that id).
  Nothing else changes shape.

- [ ] **Step 1: Write the failing test** — in `src/assistant/__tests__/recall.test.ts`:

```ts
test('bulkyItems keeps one item per message shape of the same data', () => {
  // two tool messages: same data (>= minChars), different content — one carries
  // a cut note. Items: two rows, one shared id, two content hashes.
  // expect(items.length).toBe(2); expect(items[0]!.id).toBe(items[1]!.id);
  // expect(items[0]!.contentHash).not.toBe(items[1]!.contentHash)
});

test('findItem answers once for an id shared by two items', () => {
  // full id -> ok:true with one item; a prefix that matches only that id -> ok:true;
  // two entries whose ids share the prefix only with each other stay ambiguous
});

test('applyRecall stubs both shapes of the same data', () => {
  // stubbed set holds the shared id: both tool messages come back as their stub
});
```

- [ ] **Step 2: Run the file to verify it fails**

Run: `bun test src/assistant/__tests__/recall.test.ts`
Expected: FAIL — `items.length` is 1 (the second message's shape is dropped),
and the shared-id lookup of `findItem` errors with "matches more than one".

- [ ] **Step 3: Implement in `src/assistant/recall.ts`**

`bulkyItems`: key the `out` map by `item.id` for `img`/`out`, and by
`${item.id}\u0000${item.contentHash}` for `res` (same file, the `add` closure —
pass the key as `add`'s second argument or compute it at each call site).
`findItem`: dedupe `hits` by `id` (a `Map<string, BulkyItem>`, first wins)
BEFORE the one-or-many check; the ambiguity error lists one row per id.

- [ ] **Step 4: Run the file to verify it passes**

Run: `bun test src/assistant/__tests__/recall.test.ts`
Expected: PASS — the whole file, old tests included.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/recall.ts src/assistant/__tests__/recall.test.ts
git commit -m "tools: a res item per message shape, recall by id answers once"
```

- [ ] **Step 6: Commit the wave's documents**

```bash
git add docs/superpowers/specs/2026-12-09-minors-cleanup-design.md docs/superpowers/plans/2026-12-09-minors-cleanup-plan.md
git commit -m "spec: minors cleanup — design and plan"
```

---

### Task 2: honest notes — the cut's default and a recalled cut copy

**Files:**
- Modify: `src/assistant/tool-result-cap.ts:53` (the default value of `route`)
- Modify: `src/assistant/recall.ts` (`recallResult`, non-image branch)
- Test: `src/assistant/__tests__/tool-result-cap.test.ts`, `src/assistant/__tests__/recall.test.ts`

**Interfaces:**
- Produces: `capToolResult(text, max)` without `route` cuts with
  `{ kind: 'no-data' }`; `recallResult` for a non-image item whose `content`
  satisfies `wasCut(content)` returns
  `[recalled ${item.id} — ${item.lines} lines — a cut copy; its note says what is missing]\n…`
  (the suffix sits before the newline; whole content keeps the current header).

- [ ] **Step 1: Write the failing tests**

`tool-result-cap.test.ts`:
```ts
test('capToolResult without a route promises nothing', () => {
  // capToolResult(big, 100) — the note is the no-data one ("kept no data beside
  // its text: run the tool again if you need the rest"): no `recall(`, no `stdinFrom`
});
```
`recall.test.ts`:
```ts
test('a recalled cut copy says it is', () => {
  // item.content = the tool's own text + a real `[cut: ...]` note -> header carries
  // "— a cut copy; its note says what is missing"; content without a note -> header as now
});
```

- [ ] **Step 2: Run both files to verify they fail**

Run: `bun test src/assistant/__tests__/tool-result-cap.test.ts src/assistant/__tests__/recall.test.ts`
Expected: FAIL on both new tests (default note names the pipe; the header has
no clause). Note any OLD test that asserted the pipe note through the default
and move its fixture to pass an explicit route.

- [ ] **Step 3: Implement**

`tool-result-cap.ts:53`: `route: CutRoute = { kind: 'no-data' }`.
`recall.ts` `recallResult`: import `wasCut` from `./tool-result-cap.js`
(a value import beside the existing one; no new module cycle) and add the
suffix above when `item.kind !== 'img' && wasCut(item.content ?? '')`.

- [ ] **Step 4: Run both files to verify they pass**

Run: `bun test src/assistant/__tests__/tool-result-cap.test.ts src/assistant/__tests__/recall.test.ts`
Expected: PASS, both files whole.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/tool-result-cap.ts src/assistant/recall.ts src/assistant/__tests__/tool-result-cap.test.ts src/assistant/__tests__/recall.test.ts
git commit -m "tools: a default that promises nothing; a recalled cut copy says it is"
```

---

### Task 3: the prose says what the code does (flow-assist)

**Files:**
- Modify: `docs/usage.md` (three sentences), `AGENTS.md` (one), `src/loader/tools-core.ts` (the `ai.recall` description), `src/assistant/tool-results.ts:39-43` (one comment)
- Test: `src/loader/__tests__/tools.test.ts` (fixture runs only — no new tests)

**Interfaces:** prose only; no behavior.

- [ ] **Step 1: Apply the wording changes**

1. Where `docs/usage.md` says a `recall("<res id>")` returns the kept data,
   couple it with the ceiling: the clause `— whole while it fits the recall
   ceiling (200 000); past it the note names the pipe —` in that sentence.
2. `docs/usage.md`'s "sent in full in the turn they arrive in": append
   `(a tool result past \`ai.toolResultMaxChars\` excepted — see the cut below)`.
3. Every "over `minChars`" / "over 4096" naming the BULKY boundary becomes
   "at or over" (`AGENTS.md`, `docs/usage.md`, `src/loader/tools-core.ts`'s
   `ai.recall` text "whose kept data is over minChars"). Never touch "not over
   1 MiB", "over `RAW_MAX`" or "over twice" — those are strict bounds.
4. `src/assistant/tool-results.ts` above `cutRouteFor`: one comment naming the
   bare-name edge — the route is claimed by the name `recall`, which is the
   core tool's identity tool; a different tool under that bare word would get
   the route without the ceiling's promise.

- [ ] **Step 2: Verify**

Run: `bun test src/loader/__tests__/tools.test.ts` (the config-text fixtures)
Expected: PASS (move any fixture that quotes a changed sentence).
Run: `grep -rn "over \`minChars\`" src docs AGENTS.md` → only hits that are not
the boundary claim may remain; `grep -n "at or over" AGENTS.md docs/usage.md`
→ present.

- [ ] **Step 3: Commit**

```bash
git add docs/usage.md AGENTS.md src/loader/tools-core.ts src/assistant/tool-results.ts src/loader/__tests__/tools.test.ts
git commit -m "docs: the recall prose says what the code does"
```

---

### Task 4: `eas` — honest rare paths, true description, version 0.2.2

**Files:**
- Modify: `eas/src/main.ts` (`openScreen`'s letter branch, `openScreenThroughHost`'s shapeless branch), `eas/src/tools/descriptions.ts` (`mail_show`, `mail_current` unchanged), `eas/README.md` (one line), `eas/manifest.json` + `eas/package.json` (0.2.1 → 0.2.2)
- Test: `eas/src/__tests__/screens.test.ts`

**Interfaces:**
- `plugin.screens.letter.open(api, params)` with a missing/empty `id` throws
  `Error('не назван id письма')` before any load.
- `openScreenThroughHost` with a host whose `open` returns `undefined` or an
  object without a `text` string answers `{ ok: false, text: 'неизвестно, открылось ли: хост не ответил' }`;
  with `{ ok: false }` and no text it answers `{ ok: false, text: 'не открыто: хост не назвал причину' }`.
  No store work in either case.

- [ ] **Step 1: Write the failing tests** — in `eas/src/__tests__/screens.test.ts`:

```ts
test('a letter open without an id refuses instead of claiming', async () => {
  // plugin.screens.letter.open(API(host), {}) rejects /'не назван id письма'/
});

test('a host that answers nothing gets the truth, not an open', async () => {
  // host stub open: () => undefined -> tool result { ok: false, text: 'неизвестно,
  // открылось ли: хост не ответил' }; open: () => ({ ok: false }) -> { ok: false,
  // text: 'не открыто: хост не назвал причину' }; store untouched (personOpened false)
});
```
Flip the existing shapeless-host test (it pins `открыт список писем`) to the
new honest lines.

- [ ] **Step 2: Run the file to verify it fails**

Run: `cd eas && bun test src/__tests__/screens.test.ts`
Expected: FAIL — the open resolves with `открыто письмо `; the shapeless branch
claims success.

- [ ] **Step 3: Implement**

`eas/src/main.ts`: in `openScreen`'s letter branch, throw
`new Error('не назван id письма')` when `id` is empty (before `loadLetter`);
in `openScreenThroughHost`, replace the invented-success branch with the two
answers above (a text-less `{ok:true}` without text uses the `неизвестно` line
too — it confirms nothing readable). Keep every line the host returns verbatim.

- [ ] **Step 4: Contract-drift guard** — in `eas/src/__tests__/screens.test.ts`,
type-only imports of `ScreenDecl` and `ScreenResult` from the host source the
way `palette.test.ts` reaches it
(`../../../../flow-assist/src/runtime/screens.js`), and one assignment test:
the shape's `screens` entries and the stub's `open` return must satisfy those
types (a compile-time pin; any assertion on the imported types is enough).

- [ ] **Step 5: Prose + version**

`mail_show`'s description must say it opens the screen (may wait while the
person is busy), reads from the server, and changes no server state — Russian,
the plugin's voice; proposed: `Показывает на экране список писем, одно письмо или календарь: экран меняет и по серверу читает, письмо не трогает; если человек занят — откроет, когда ход закончится.` (the implementer
may adjust to the file's voice; the facts must all be in). `eas/README.md`:
one line under the screens section — the two entry ways fall back on different
folders (`mail_show` an omitted `folder` → cache, else the inbox; the screen's
own open → the folder the mail list is on). Versions 0.2.2 in both files.

- [ ] **Step 6: Run the file, then the plugin's full gate**

Run: `cd eas && bun test src/__tests__/screens.test.ts` → PASS.
Run: `cd eas && bun test` → all green (255+ tests; the suite is the gate).

- [ ] **Step 7: Commit**

```bash
git add eas/src/main.ts eas/src/tools/descriptions.ts eas/README.md eas/manifest.json eas/package.json eas/src/__tests__/screens.test.ts
git commit -m "eas: honest answers on the rare open paths; version 0.2.2"
```

---

### Task 5: the wave's gates, then delivery

**Files:** none — gates, report and delivery only (the design + plan ride the
wave's document commit in Task 1's Step 6).

- [ ] **Step 1: Host gate** (from the flow-assist worktree):
`bun run typecheck && bun test ./src ./scripts ./packages`
Expected: typecheck PASS; the only failure is the known pre-existing
`plugin-chat-command.e2e.test.ts:259`; anything else is a regression.

- [ ] **Step 2: Plugin gate** (`cd eas && bun test`): all green (already run in
Task 4 → rerun only if the host gate forced a change here).

- [ ] **Step 3: Report** — the wave report lists per finding before → after
and the RED/GREEN evidence, and names the two gate outputs verbatim.

- [ ] **Step 4: Delivery** (after review): fast-forward host `master`
(`git fetch . cut-result-recall:master` in the main checkout — never switch its
branch), push both repos, `bun run test:binary` + `bun run build:binary` in the
worktree, install with the dated backup of `~/flow-assist/flow-assist`, restart
the daemon, confirm `plugins ls` shows `eas v0.2.2`.
