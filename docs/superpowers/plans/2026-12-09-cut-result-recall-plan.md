# Cut tool results stay readable whole — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A tool result the cap cut comes back whole through `recall`, nothing is ever re-cut in silence, and the cut note says how to read the rest.

**Architecture:** The kept data (`RAW_RESULT`, the same source `findToolResult` pipes) becomes the `res` item's content and its identity — `resultData(m)` in `src/assistant/tool-results.ts` is the one definition every reader uses. The note `capToolResult` puts where it cut carries a `CutRoute` (recall id / pipe only / not kept), composed by `cutRouteFor` from the tool's name and the data. `recall`'s own result declares `maxResultChars: TOOL_RESULT_MAX_CHARS_CEILING` so it is never re-cut at the default cap.

**Tech Stack:** TypeScript (tsc strict, Bun test), zod config schema.

**Spec:** `docs/superpowers/specs/2026-12-09-cut-result-recall-design.md` (issue 167).

## Global Constraints

- English for code, comments, docs and test names; comments in the present tense; the CHANGELOG entry in the same commit as the behavior (`CHANGELOG.md`, `## Unreleased` top).
- Commits: `Ruslan Gilmullin <mellonis@yandex.ru>`, no attribution trailers; src imports end `.js`; a test file matches the import spelling of the file it edits (the repo's test tree is mixed).
- No `HOST_API` change (`src/version.ts` untouched); `maxResultChars` (`src/loader/tools.ts`) keeps its meaning and its ceiling.
- The note wording is contract: `wasCut`'s regex and every test quoting the note move together; the run gate is `grep -rn "ask the tool for less" src docs AGENTS.md` → no hits.
- The suite runs green with `plugins-available/` empty: `bun run typecheck && bun test ./src ./scripts ./packages` — **run once, at Task 4's Step 3 (the end)**; per task, run only the tests the task names (`bun test <files>`), by the human partner's call.
- A test resolves its temp paths per call and touches no file of the person's.

## Review Focus

- A cut result's content is a copy of its data, and the data never reaches the request path (`apiHistory` strips `raw`): if the item were matched by its data hash, stubbing would silently stop for every cut result — Task 1's stub-application test runs through `apiHistory`, never a direct feed.
- A session saved under the old id source keeps stale ids in `RecallState.stubbed`: nothing must crash, the messages stay whole until the next batch, and a `recall` of a stale id answers `nothing matches "…"` — Task 1's stale-id test.
- The plan-reminder seam re-inserts `RAW_RESULT` after the cut (`agent.ts`): the note's id and the item's id must still agree there — Task 2's reminder pin.
- A `recall` result that is itself cut must name the pipe route only (no recall-of-a-recall loop) and its own stub must still point back at the recalled item — Task 3's test.
- `out` (a `!command`'s output) item ids must not change: an `out:` id the model read in an earlier turn stays recallable — Task 1's shell-id test.

---

### Task 1: `resultData` — the data the item holds, hashes and matches

**Files:**
- Modify: `src/assistant/tool-results.ts`
- Modify: `src/assistant/recall.ts` (`bulkyItems`' `res` branch, `applyRecall`'s match)
- Test: `src/assistant/__tests__/tool-results.test.ts`, `src/assistant/__tests__/recall.test.ts`

**Interfaces:**
- Consumes: `ChatMessage`, `RAW_RESULT` (`tool-results.ts`), `BulkyItem`, `hashOf`, `itemId` (`recall.ts`).
- Produces: `resultData(m: ChatMessage): string` in `src/assistant/tool-results.ts` — the data a `role: 'tool'` message kept: `m.raw` when it is a string, else the content under its `OK: ` tag. A `res` item's `hash`/id is `hashOf(resultData(m))`, and its `content`/`chars`/`lines` describe that data. **Matching** (`applyRecall`) is by `contentHash`/`contentChars` — the hash and length of the message's CONTENT as the stored history has it: a request's history carries no `raw` (`apiHistory` strips it), so the data cannot be the matching key. `out` items are unchanged (a `shell` message's content is its data).

- [ ] **Step 1: Write the failing tests**

In `tool-results.test.ts` (fixture: `const data = 'x'.repeat(60_000)`, message content `OK: head\n…cut note…\ntail` with `{ raw: data }`):

```ts
test('a res item holds the data, not the cut copy, and is hashed on the data', () => {
  const items = bulkyItems(h, 4096);
  expect(items[0]!.content).toBe(data);
  expect(items[0]!.chars).toBe(data.length);
  expect(items[0]!.id).toBe(`res:${hashOf(data).slice(0, 8)}`);
});

test('findToolResult resolves the res alias by the data hash and returns the data', () => {
  expect(findToolResult(h, items[0]!.id, { items })).toMatchObject({ ok: true, text: data });
});

test('the direct id lookup finds the kept data — "was kept cut" is a refusal only where nothing was kept', () => {
  expect(findToolResult(h, 'c1')).toMatchObject({ ok: true, text: data });
});

test('the early stub fires on the data size, not the cut copy', () => {
  const ai = { toolResultMaxChars: 40_000 }; // bound 80_000
  expect(isStubbed(items[0]!, new Set(), ai)).toBe(false);            // 60k of data, 40k copy
  const bigger = bulkyItems([{ ...h[1], raw: 'x'.repeat(100_000) }], 4096);
  expect(isStubbed(bigger[0]!, new Set(), ai)).toBe(true);
});
```

In `recall.test.ts`:

```ts
test('a recalled cut result comes back whole — the data, no tag, no cut note', () => {
  expect(recallResult(item, {}).text).toBe(`[recalled ${item.id} — ${item.lines} lines]\n${data}`);
});

test('applyRecall stubs a cut result through the real path — `apiHistory(h)` (no raw) then applyRecall', () => {
  const out = applyRecall(apiHistory(h), items, new Set([items[0]!.id]), ai);
  expect(out[1]!.content).toBe(items[0]!.stub);
});

test('a stale stubbed id (a session saved under the old id source) is ignored, not an error', () => {
  expect(applyRecall(h, items, new Set(['res:deadbeef']), ai)).toEqual(h);
});

test('a shell item id stays its content hash — an old out: id remains recallable', () => {
  const [sh] = bulkyItems([{ role: 'shell', content: out, shell: meta }], 10);
  expect(sh!.id).toBe(`out:${hashOf(out).slice(0, 8)}`);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test src/assistant/__tests__/recall.test.ts src/assistant/__tests__/tool-results.test.ts`
Expected: FAIL — `resultData` is not defined; item content is the cut copy; the stub does not apply.

- [ ] **Step 3: Implement threading `resultData` through**

`resultData(m)` lives beside `toolReturn` in `src/assistant/tool-results.ts`. Then: `bulkyItems` takes the data reader as a parameter (`bulkyItems(api, minChars, dataOf)` — callers pass `resultData`; no runtime import cycle `recall.ts` ↔ `tool-results.ts`), its `res` branch stores and counts `dataOf(m)` and records `contentHash`/`contentChars` of the message's content; `applyRecall` matches a `res` item by that content hash with its length prefilter on `contentChars` (`out` keeps matching on `m.content`); `findToolResult`'s alias match (`tool-results.ts`, the `hashOf(m.content)` line) reads `resultData(m)`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test src/assistant/__tests__/recall.test.ts src/assistant/__tests__/tool-results.test.ts`
Expected: PASS.

- [ ] **Step 5: Find and fix id fixtures**

Run: `grep -rn "res:[0-9a-f]\{8\}" src` and rerun the two test files from Step 4.
Expected: every fixture quoting a hard-coded `res:<8 hex>` (e.g. `recall.test.ts`'s `res:c02b9f15`) is recomputed from `hashOf` of the data it now stands for, and the two files PASS.

- [ ] **Step 6: Commit**

```bash
git add src/assistant/tool-results.ts src/assistant/recall.ts src/assistant/__tests__/tool-results.test.ts src/assistant/__tests__/recall.test.ts
git commit -m "recall: a res item holds the kept data, hashed on the data"
```

---

### Task 2: The cut note says the routes — `CutRoute` on `capToolResult`

**Files:**
- Modify: `src/assistant/tool-result-cap.ts`
- Modify: `src/assistant/tool-results.ts` (`cutRouteFor`)
- Modify: `src/assistant/agent.ts` (~1556-1568, the cut site)
- Test: `src/assistant/__tests__/tool-result-cap.test.ts`, `src/assistant/__tests__/tool-results.test.ts`, `src/assistant/__tests__/agent.test.ts`

**Interfaces:**
- Consumes: `resultData` (Task 1), `RAW_MAX` (`tool-results.ts`), `itemId`/`hashOf` (`recall.ts`).
- Produces, in `src/assistant/tool-result-cap.ts`:

```ts
export type CutRoute =
  | { kind: 'recall'; recallId: string }
  | { kind: 'pipe' }
  | { kind: 'omitted' };
export function capToolResult(text: string, max: number, route?: CutRoute): string;
```

and in `src/assistant/tool-results.ts`:

```ts
export function cutRouteFor(tool: string, data: string): CutRoute;
// data.length > RAW_MAX → { kind: 'omitted' };
// tool === 'recall'      → { kind: 'pipe' };
// else                   → { kind: 'recall', recallId: itemId('res', hashOf(data)) }.
```

The three notes, exact (the fixed parts `wasCut` matches):

```
\n… [cut: <max> of <total> characters — the whole result is kept: recall("<recallId>") returns it for one turn, or pipe this call's data to a command (stdinFrom)]\n
\n… [cut: <max> of <total> characters — the whole text is kept: pipe this call's data to a command (stdinFrom) and take the part you need]\n
\n… [cut: <max> of <total> characters — the rest was not kept (data over 1 MiB is not kept for piping): run the tool again if you need it]\n
```

`wasCut`'s regex matches the shape `\n… \[cut: \d+ of \d+ characters — [^\]]*\]\n` and nothing else — the skill file's own note (`… [cut: N characters in all]`, `src/assistant/skill-model.ts`) is not one and must not match.

- [ ] **Step 1: Write the failing tests**

In `tool-result-cap.test.ts`:

```ts
test('the note names the recall id and the routes', () => {
  expect(capToolResult(text, 1000, { kind: 'recall', recallId: 'res:1a2b3c4d' }))
    .toContain('the whole result is kept: recall("res:1a2b3c4d") returns it for one turn, or pipe this call\'s data');
});

test('the three notes and wasCut; the skill file note is not one', () => {
  expect(wasCut(capToolResult('x'.repeat(1000), 100, { kind: 'pipe' }))).toBe(true);
  expect(wasCut(capToolResult('x'.repeat(1000), 100, { kind: 'omitted' }))).toBe(true);
  expect(wasCut('… [cut: 900 characters in all]')).toBe(false);
});
```

In `tool-results.test.ts`:

```ts
test('cutRouteFor: over RAW_MAX — omitted; the recall tool itself — pipe only; else the data hash', () => {
  expect(cutRouteFor('get_report', 'y'.repeat(RAW_MAX + 1))).toEqual({ kind: 'omitted' });
  expect(cutRouteFor('recall', data)).toEqual({ kind: 'pipe' });
  expect(cutRouteFor('get_report', data)).toEqual({ kind: 'recall', recallId: `res:${hashOf(data).slice(0, 8)}` });
});
```

In `agent.test.ts` (the `runToolTurnWithResult` rig): a cut result's note carries `recall("res:…")` whose id equals the `res` item's id of that result, and a result of a `recall`-named def carries the pipe note and no `recall(`.

In `tool-results.test.ts`, the plan-reminder seam (`agent.ts` inserts `raw` after the cut, content grows with the reminder):

```ts
test("the reminder seam's raw keeps the note's id — the id is the data hash however the content grew", () => {
  const m = { role: 'tool', tool_call_id: 'c1', content: `OK: ${data}\n\nPLAN REMINDER`, raw: data };
  const [item] = bulkyItems([call('c1', 'get_report'), m], 4096);
  expect(item!.id).toBe(`res:${hashOf(data).slice(0, 8)}`);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test src/assistant/__tests__/tool-result-cap.test.ts src/assistant/__tests__/tool-results.test.ts src/assistant/__tests__/agent.test.ts`
Expected: FAIL — `CutRoute` and `cutRouteFor` do not exist; the note still reads `characters in all — ask the tool for less`.

- [ ] **Step 3: Implement `CutRoute`, `cutRouteFor` and the note rendering**

Apply the Interfaces block. `capToolResult`'s default `route` is `{ kind: 'pipe' }`. At the cut site in `agent.ts`: `const data = whole === undefined ? detailStr : whole;` and `capToolResult(modelToolResult(outcome, detailStr), resultCap, cutRouteFor(tc.name, data))` (the `SKILL_TOOL` branch untouched). `tool-result-cap.ts` must not import `tool-results.ts` (it would close a cycle) — only `tool-results.ts` imports the `CutRoute` type.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test src/assistant/__tests__/tool-result-cap.test.ts src/assistant/__tests__/tool-results.test.ts src/assistant/__tests__/agent.test.ts`
Expected: PASS.

- [ ] **Step 5: Move every quoting fixture**

Run: `grep -rn "ask the tool for less" src docs AGENTS.md`, fix what it names — fixtures in `tool-results.test.ts`, `agent.test.ts` (the `docs/internal/agents/model-wire-spec.md` prose is Task 4) — and rerun the three test files from Step 4.
Expected: no test fixture quotes the old wording; the three files PASS.

- [ ] **Step 6: Commit**

```bash
git add src/assistant/tool-result-cap.ts src/assistant/tool-results.ts src/assistant/agent.ts src/assistant/__tests__/*.ts
git commit -m "tools: the cut note names the routes back to the whole result"
```

---

### Task 3: `recall`'s own result is not re-cut

**Files:**
- Modify: `src/loader/tools-core.ts` (the `recall` tool def)
- Test: `src/assistant/__tests__/recall.test.ts`

**Interfaces:**
- Consumes: `TOOL_RESULT_MAX_CHARS_CEILING` (`src/assistant/tool-result-cap.ts`), `resolveToolResultCap`.
- Produces: the `recall` ToolDef carries `maxResultChars: TOOL_RESULT_MAX_CHARS_CEILING` (never sent to the provider, as `write`/`run` are not).

- [ ] **Step 1: Write the failing test**

In `recall.test.ts`:

```ts
test('the recall def declares the ceiling — a recalled item is never re-cut at the default cap', () => {
  const def = coreTools({}).tools.find((t) => t.function.name === 'recall')!;
  expect(def.maxResultChars).toBe(TOOL_RESULT_MAX_CHARS_CEILING);
  expect(resolveToolResultCap(TOOL_RESULT_MAX_CHARS_DEFAULT, def.maxResultChars)).toBe(200_000);
});

test('a recall result over the ceiling is cut with the pipe note, and its stub names the recalled item', () => {
  const data = 'y'.repeat(250_000);
  const hash = hashOf(data);
  const id = itemId('res', hash);
  const item: BulkyItem = { id, hash, kind: 'res', stub: '', chars: data.length, lines: 1, content: data, callId: 'c1' };
  const returned = recallResult(item, {}).text; // `[recalled res:… — 1 lines]\n` + the data
  const cut = capToolResult(`OK: ${returned}`, TOOL_RESULT_MAX_CHARS_CEILING, cutRouteFor('recall', returned));
  expect(cut).toContain('the whole text is kept: pipe this call\'s data');
  expect(cut).not.toContain('recall(');
  const [itsItem] = bulkyItems([call('c2', 'recall'), { role: 'tool', tool_call_id: 'c2', content: cut, raw: returned }], 4096);
  expect(itsItem!.stub).toContain(`recall("${id}")`); // back at the recalled item
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bun test src/assistant/__tests__/recall.test.ts`
Expected: FAIL — the def carries no `maxResultChars`.

- [ ] **Step 3: Add `maxResultChars: TOOL_RESULT_MAX_CHARS_CEILING` to the `recall` def**

One field beside `write`/`returnsImages`' pattern in `src/loader/tools.ts`, set on the `recall` entry of the core list in `src/loader/tools-core.ts`, with a one-line comment in the present tense.

- [ ] **Step 4: Run the test to verify it passes**

Run: `bun test src/assistant/__tests__/recall.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/loader/tools-core.ts src/assistant/__tests__/recall.test.ts
git commit -m "recall: its own result carries the ceiling, never the default cap"
```

---

### Task 4: CHANGELOG, docs, full suite

**Files:**
- Modify: `CHANGELOG.md` (`## Unreleased` top)
- Modify: `docs/usage.md`, `AGENTS.md`, `docs/internal/agents/model-wire-spec.md` (the cut-note spec line)
- Modify: `src/loader/tools-core.ts` (`config_schema` text for `ai.toolResultMaxChars` and `ai.recall` where it describes the note)

**Interfaces:** none (prose only).

- [ ] **Step 1: Write the CHANGELOG entry at `## Unreleased` top**

Exact: `- **A cut tool result can be read whole.** What a tool returned past \`ai.toolResultMaxChars\` is kept beside its result, and \`recall\` now brings THAT back — the data, not the cut copy; \`recall\`'s own answer is never re-cut at the default cap. The cut note says how much is kept of how much and how to read the rest: \`recall("<id>")\`, or pipe the call's data (\`stdinFrom\`).`

- [ ] **Step 2: Update the prose**

`docs/usage.md`, `AGENTS.md` and `docs/internal/agents/model-wire-spec.md` describe the note's wording and the `res:` id ("a hash of its content" → the data it recalls) as the code now does; the `config_schema` text under `ai.toolResultMaxChars`/`ai.recall` follows.

- [ ] **Step 3: Run the review gates**

Run: `bun run typecheck && bun test ./src ./scripts ./packages`, then `grep -rn "ask the tool for less\|characters in all" src docs AGENTS.md`.
Expected: suite PASS; the only remaining hits are the skill file's own note (`src/assistant/skill-model.ts`) and its tests.

- [ ] **Step 4: Commit**

```bash
git add CHANGELOG.md docs/usage.md AGENTS.md docs/internal/agents/model-wire-spec.md src/loader/tools-core.ts
git commit -m "docs: a cut result stays readable whole"
```
