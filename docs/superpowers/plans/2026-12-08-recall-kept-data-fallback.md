# Recall of Kept Data Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `recall("<id>")` resolves an item from what the host kept (journal, image store, session image refs) when the item is no longer in the model's history after compaction — making the cut note's promise true.

**Architecture:** A new pure module derives `BulkyItem`s from journal rows and image refs; `Conversation` supplies them lazily (cached by journal file stamp) through `RecallSource.kept`, and the `recall` tool looks at live + kept items in one `findItem` call. One additive journal field (`shell-end.outId`) records the `out:` id whose hashed bytes (`formatShell`'s copy) the journal does not hold.

**Tech Stack:** TypeScript (strict, NodeNext), Bun; test suites `src/assistant/__tests__` (pure) and `src/__tests__/*.rig.test.ts` (rig).

**Spec:** `docs/superpowers/specs/2026-12-08-recall-kept-data-fallback-design.md` (issue #171)

## Global Constraints

- `bun run typecheck && bun test ./src ./scripts ./packages` must pass at every task's end.
- Comments in English, present tense, describing the code as it is — no history ("used to", "now does").
- `src/assistant/recall.ts` stays pure (no I/O); journal and image-store access happen only at the Conversation seam.
- Item ids stay content hashes — `img|out|res` + first 8 hex of sha256 of the item's data; `out:` keeps hashing the message's `forModel` content.
- No tool writes the journal; the fallback only reads it.
- Journal row ownership: a session's rows are untagged, a task's carry `{ task: <label> }`, a subagent's `{ subagent: <label> }` (`JournalOwn`, `src/assistant/tool-results.ts`). Every lookup honours it exactly as `findCallRaw` does today.
- Tests resolve `hostStateDir()` and temp paths on EVERY call, never at import; no test touches the person's own files.
- Commit messages follow the log's conventional style with no Co-Authored-By trailer.

## Review Focus

1. A `call` row whose `raw`/`result` the journal replaced with its omission note (over `JOURNAL_LINE_MAX`) answers an honest miss — never the note bytes or the wrong field. *(Task 1 test `a replaced field is never recalled`, Task 2 pin.)*
2. A task's tagged `call` rows never surface in the parent session's kept items, and a child sees only its own. *(Task 1 test `rows of another conversation are not ours` — the same ownership rule `findCallRaw` honours.)*
3. The same id present live AND kept resolves to one item — never `matches more than one`. *(Task 5 test `a kept twin of a live item is not ambiguity`.)*
4. Two `recall` calls in one turn must not re-hash the journal twice — the cache rebuilds only when the journal file's stamp changes. *(Task 5 test `the kept items are built once per journal`.)*
5. A kept item over the recall ceiling (200 000) is cut with the pipe note exactly as a live one — never silently. *(Task 5: kept-item variant of the existing `recall.test.ts` ceiling test.)*

---

### Task 1: `res:` kept items (pure) + shared row ownership

**Files:**
- Modify: `src/assistant/tool-results.ts` (export `rowOwned` from `findCallRaw`'s ownership test at :121-123)
- Modify: `src/assistant/recall.ts` (export `resultStub` — currently module-private at :140)
- Create: `src/assistant/recall-kept.ts`
- Test: `src/assistant/__tests__/recall-kept.test.ts`

**Interfaces:**
- Consumes: `JournalEvent` (`journal.ts`), `JournalOwn`, `resultData` semantics (`tool-results.ts`), `BulkyItem`, `itemId`, `hashOf`, `resultStub` (`recall.ts`).
- Produces:
  - `rowOwned(ev: JournalEvent, own: JournalOwn | null): boolean` — exact predicate `findCallRaw` uses today (a session takes untagged rows alone; a child takes its own tag alone).
  - `keptResultItems(rows: readonly JournalEvent[], own: JournalOwn | null, minChars: number): BulkyItem[]` — one item per kept byte-string of each owned `call` row, deduped by id (first row wins).

- [ ] **Step 1: Write the failing tests** in `src/assistant/__tests__/recall-kept.test.ts`:

```ts
test('a call row becomes a res item per kept field — the id hashes the data', () => {
  const data = 'x'.repeat(5000);
  const rows = [{ t: 'call', id: 'c1', name: 'read_file', args: { path: 'a.ts' }, outcome: 'ok', result: data }];
  const items = keptResultItems(rows, null, 4096);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ id: itemId('res', hashOf(data)), kind: 'res', content: data, callId: 'c1', chars: 5000 });
  expect(items[0]!.stub).toBe(`[read_file a.ts — 1 lines — recall("${items[0]!.id}")]`);
});

test('a framed row offers raw and result both; a replaced field is never recalled', () => {
  const raw = 'd'.repeat(5000), framed = 't'.repeat(5000);
  const both = keptResultItems([{ t: 'call', id: 'c', name: 'w', args: {}, result: framed, raw }], null, 4096);
  expect(both.map((i) => i.id).sort()).toEqual([itemId('res', hashOf(framed)), itemId('res', hashOf(raw))].sort());
  expect(keptResultItems([{ t: 'call', id: 'c', name: 'w', args: {}, result: framed, raw: '[not kept: 9000 — over the journal\'s 4 MB line bound]', omitted: { raw: 9000 } }], null, 4096)
    .map((i) => i.id)).toEqual([itemId('res', hashOf(framed))]);
  expect(keptResultItems([{ t: 'call', id: 'c', name: 'w', args: {}, result: framed, raw: null }], null, 4096))
    .map((i) => i.id)).toEqual([itemId('res', hashOf(framed))]);
});

(The `raw: null` row still offers `result`: the one definition of a result's data — `resultData` in `tool-results.ts` — falls back to the content under its `OK: ` tag when the tool kept no raw, so the id the stub names is the hash of that text.)
test('rows of another conversation are not ours', () => {
  const data = 'y'.repeat(5000);
  const rows = [{ t: 'call', id: 'c', name: 'w', args: {}, result: data, task: 'worker' }];
  expect(keptResultItems(rows, null, 4096)).toEqual([]);
  expect(keptResultItems(rows, { task: 'worker' }, 4096)).toHaveLength(1);
});

test('a skill result is never an item; a small one is not bulky', () => {
  const rows = [{ t: 'call', id: 'c', name: SKILL_TOOL, args: {}, result: 'y'.repeat(5000) },
                { t: 'call', id: 'c2', name: 'w', args: {}, result: 'small' }];
  expect(keptResultItems(rows, null, 4096)).toEqual([]);
});
```

(Run order within `raw: null` case: `raw` is null — tool said "no data" — the row yields no item whatever `result` holds. Duplicate data across two rows dedupes to one item — cover with one more assertion if left implicit.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/assistant/__tests__/recall-kept.test.ts` — FAIL (module not found).

- [ ] **Step 3: Implement**

In `tool-results.ts` export the ownership predicate:
```ts
export function rowOwned(ev: JournalEvent, own: JournalOwn | null): boolean
```
(body: the `mine`/untagged test from `findCallRaw:121-123`; `findCallRaw` calls it). In `recall.ts` export `resultStub` as-is.

Create `src/assistant/recall-kept.ts` (pure — no I/O):
```ts
export function keptResultItems(rows: readonly JournalEvent[], own: JournalOwn | null, minChars: number): BulkyItem[]
```
Per owned `call` row (skip `name === SKILL_TOOL`), per kept candidate from this rule:
```ts
// The data a call row kept — every field holding it in the shape the message kept it
// in (`resultData`): `raw` (a framed result's data) and `result` (an unframed result's
// whole text) each hash to a `res:` id. A field the journal replaced (its `omitted`
// mark) is kept no more; `raw: null` is a tool that said there is no data.
function dataOfCall(ev: JournalEvent): string[] {
  const omitted = (ev.omitted ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  if (typeof ev.raw === 'string' && !('raw' in omitted)) out.push(ev.raw);
  if (typeof ev.result === 'string' && !('result' in omitted)) out.push(ev.result);
  return out;
}
```
candidate ≥ `minChars` → item `{ id: itemId('res', hashOf(d)), hash: hashOf(d), kind: 'res', stub: resultStub(id, d, { name: String(ev.name ?? 'tool'), args: typeof ev.args === 'string' ? ev.args : JSON.stringify(ev.args ?? {}) }), chars: d.length, lines: countLines(d), content: d, callId: typeof ev.id === 'string' ? ev.id : undefined }`. Dedupe by `id`. (`countLines` is `recall.ts`'s — export it or count in place.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/assistant/__tests__/recall-kept.test.ts src/assistant/__tests__/tool-results.test.ts` — PASS.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/recall-kept.ts src/assistant/tool-results.ts src/assistant/recall.ts src/assistant/__tests__/recall-kept.test.ts
git commit -m "feat: recall kept results — res items from journal call rows"
```

---

### Task 2: a shed unframed result pipes from the journal `result` (adjacent gap)

**Files:**
- Modify: `src/assistant/tool-results.ts:116-133` (`findCallRaw`)
- Test: `src/assistant/__tests__/tool-results.test.ts:184-250` (the `journalCallRaw` describe)

**Interfaces:**
- Consumes: Task 1's `rowOwned`; `JournalEvent`.
- Produces: `journalCallRaw`'s data rule — `raw` when the row has a `raw` key (string kept, `null` refused, omitted refused); `result` when the row has no `raw` key and `result` is a kept string. Signature unchanged.

- [ ] **Step 1: Write the failing test**

```ts
test('an unframed shed result pipes its bytes from the journal result line', () => {
  const ours = [{ t: 'call', id: 'call_0', name: 'w', result: 'THE WHOLE DETAIL' }];
  expect(journalCallRaw(ours, 'call_0', null, undefined, 'w')).toBe('THE WHOLE DETAIL');
});

test('a row whose result the journal replaced is refused, never the note', () => {
  const ours = [{ t: 'call', id: 'call_0', name: 'w', result: '[not kept: 9000 — over the journal\'s 4 MB line bound]', omitted: { result: 9000 } }];
  expect(journalCallRaw(ours, 'call_0', null, undefined, 'w')).toBeNull();
});
```

- [ ] **Step 2: Run to verify the first fails today** — `bun test src/assistant/__tests__/tool-results.test.ts` — the first is FAIL (`null` today), revise the existing `omitted.result` expectation to the new rule in the same step.

- [ ] **Step 3: Implement** — in `findCallRaw`, after the hit/ownership/name/tie logic:
```
omitted = ev.omitted ?? {}
'raw' in ev   → raw = typeof ev.raw === 'string' && !('raw' in omitted) ? ev.raw : null
'raw' absent  → raw = typeof ev.result === 'string' && !('result' in omitted) ? ev.result : null
```
Update the function's comment above it (`:99-100`) to say a row's `result` is an unframed call's data, and a replaced field is refused in either shape.

- [ ] **Step 4: Run tests** — `bun test src/assistant/__tests__/tool-results.test.ts` — PASS.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/tool-results.ts src/assistant/__tests__/tool-results.test.ts
git commit -m "fix: pipe a shed unframed result from the journal result line"
```

---

### Task 3: `out:` id recorded on `shell-end` + kept output items

**Files:**
- Modify: `src/assistant/conversation-shell.ts:161-170` (record `outId`)
- Modify: `src/assistant/journal.ts` (header comment for the `shell-end` event, :39 area)
- Modify: `src/assistant/recall.ts` (export `shellStub` — module-private at :119)
- Modify: `src/assistant/recall-kept.ts`
- Test: `src/assistant/__tests__/recall-kept.test.ts`, `src/assistant/__tests__/conversation-shell.test.ts`

**Interfaces:**
- Consumes: Task 1's `rowOwned`; `hashOf`, `itemId`, `shellStub`, `ShellMeta` (`recall.ts`); `outputJournal` chunk shape (`{ t: 'shell-out', text }`, capped marker `{ t: 'shell-out', capped: true, total }`, `journal.ts:200-247`); imported-shape row `{ t: 'shell', command, output, interactive? }` (`journal.ts:296`).
- Produces:
  - Journal event `shell-end` gains `outId?: string` — `itemId('out', hashOf(forModel))` of the message the run pushes (`JournalEvent` is `Record<string, unknown>` — no type change; the field is additive).
  - `keptOutputItems(rows: readonly JournalEvent[], own: JournalOwn | null): BulkyItem[]`.

- [ ] **Step 1: Write the failing tests**

In `recall-kept.test.ts`:
```ts
test('a shell run becomes an out item from its recorded id and stitched output', () => {
  const rows = [
    { t: 'shell', command: 'seq 1 3', cwd: '~/w' },
    { t: 'shell-out', text: '1\n2\n3\n' },
    { t: 'shell-end', command: 'seq 1 3', status: 'exit 0', ms: 42, outId: 'out:12345678' },
  ];
  const [item] = keptOutputItems(rows, null);
  expect(item).toMatchObject({ id: 'out:12345678', kind: 'out', content: '1\n2\n3' });
  expect(item!.stub.startsWith('[! seq 1 3 — exit 0')).toBe(true); // shellStub(id, meta, '')
  expect(item!.stub).toContain('3 lines');
  expect(item!.stub).toContain('recall("out:12345678")');
});

test('an imported shell row keeps its exact bytes under the same id', () => {
  const output = 'The person ran a shell command in /w:\n\n! ls\n(exit 0 · 1s)\n```\n1\n```';
  const [item] = keptOutputItems([{ t: 'shell', command: 'ls', output }], null);
  expect(item).toMatchObject({ id: itemId('out', hashOf(output)), content: output });
});

test('a foreign row inside a run contributes nothing; a run with no outId is skipped', () => {
  const rows = [
    { t: 'shell', command: 'a' }, { t: 'shell-out', text: 'x\n' },
    { t: 'shell-out', text: 'NOT OURS\n', task: 'worker' },
    { t: 'shell-end', command: 'a', status: 'exit 0', ms: 1, outId: 'out:12345678' },
    { t: 'shell', command: 'b' }, { t: 'shell-end', command: 'b', status: 'exit 0', ms: 1 },
  ];
  const items = keptOutputItems(rows, null);
  expect(items).toHaveLength(1);
  expect(items[0]!.content).toBe('x');
});
```
In `conversation-shell.test.ts` (its existing `!`/`!!` journal-kind pattern, :36/:69/:100): after a run, assert the journaled `shell-end` row's `outId` equals `itemId('out', hashOf(<content of the shell message pushed to `rig.conv.api`>))` and `itemId`/`hashOf` of that content match `rig.conv.recallItems()`'s `out` item id.

- [ ] **Step 2: Run to verify they fail** — both files FAIL.

- [ ] **Step 3: Implement**

`conversation-shell.ts`: move `formatShell` (today :170) above the try-path `shell-end` write (today :168) — after `outJournal.end()` — and add the field:
```ts
const outId = itemId('out', hashOf(forModel));
c.journalTo(journalId, { t: 'shell-end', command: cmd, status: shellOutcome(r, timeoutMs), ms: r.ms, outId });
```
(`itemId`/`hashOf` from `./recall.js`.) The catch-path `shell-end` (:213) gains no `outId` — a run that threw pushed no message. The field is recorded even when `seen`/`c.closed` keeps the message out of `api`: the id names the output the journal holds, whoever reads it later.

`recall.ts`: export `shellStub` as-is.

`recall-kept.ts`:
```ts
export function keptOutputItems(rows: readonly JournalEvent[], own: JournalOwn | null): BulkyItem[]
```
- A `shell` row with a string `output` (the imported shape) → `{ id: itemId('out', hashOf(output)), content: output }`, stub from `firstArg`-style meta read off the text (`shellStub(id, null, output)` handles it today).
- A live run: an owned `shell` row opens it, owned `shell-out` rows append `text`, an owned `shell-end` closes it; a foreign row inside is ignored. `content` = chunks joined, trailing newlines stripped (`r.output.replace(/\n+$/, '')` as `conversation-shell.ts:196` does); `id` = `shell-end.outId`, run skipped when absent; meta `{ command: <shell row>, outcome: shell-end.status, ms: shell-end.ms, lines: countLines(content), interactive? }`; stub `shellStub(id, meta, '')`.
- Dedupe by id.

- [ ] **Step 4: Run tests** — `bun test src/assistant/__tests__/recall-kept.test.ts src/assistant/__tests__/conversation-shell.test.ts src/__tests__/journal.rig.test.ts` — PASS (the journal kind tests see `shell-end` gain a field — update their shape assertions if they pin exact event objects).

- [ ] **Step 5: Commit**

```bash
git add src/assistant/conversation-shell.ts src/assistant/recall.ts src/assistant/recall-kept.ts src/assistant/journal.ts src/assistant/__tests__/recall-kept.test.ts src/assistant/__tests__/conversation-shell.test.ts
git commit -m "feat: record a shell output item id on shell-end; kept out items"
```

---

### Task 4: `img:` kept items from refs and the image store

**Files:**
- Modify: `src/assistant/tool-images.ts` (add `storedImageRefs`)
- Modify: `src/assistant/recall-kept.ts`
- Test: `src/assistant/__tests__/tool-images.test.ts` (or the store's existing test file), `src/assistant/__tests__/recall-kept.test.ts`

**Interfaces:**
- Consumes: `ImageRef` (`src/assistant/images.ts:28-37`), `imageStub`, `itemId`, `hashOf` (`recall.ts`), the image store (`images/<sha256>.<ext>` under `hostStateDir()`, prune keeps 200 newest).
- Produces:
  - `storedImageRefs(): ImageRef[]` — each store file as a minimal ref: `name` the filename, `path` its realpath, `sha256` from the filename, `mime` from the extension, `bytes` its size; `n: 0`, no `width`/`height`. Store dir resolved on every call.
  - `keptImageItems(refs: readonly ImageRef[]): BulkyItem[]` — `{ id: itemId('img', ref.sha256), hash: ref.sha256, kind: 'img', stub: imageStub(ref), chars: 0, lines: 0, ref }`, deduped by id.

- [ ] **Step 1: Write the failing tests**

```ts
test('a store file becomes an img item keyed by its sha', () => {
  // write a file under the store dir (tool-images' own store-path helper) named images/<sha>.png
  const refs = storedImageRefs();
  const item = keptImageItems(refs).find((i) => i.id === itemId('img', sha));
  expect(item).toMatchObject({ kind: 'img', ref: expect.objectContaining({ sha256: sha, name: `${sha}.png`, path: expect.any(String) }) });
});
test('a session ref resolves to the same id; duplicates dedupe', () => {
  expect(keptImageItems([refA, refA])).toHaveLength(1);
});
```

- [ ] **Step 2: Run to verify they fail.**

- [ ] **Step 3: Implement** as per Interfaces. `pruneImageStore`/`IMAGE_STORE_KEEP` behaviour unchanged.

- [ ] **Step 4: Run tests** — `bun test src/assistant/__tests__/tool-images.test.ts src/assistant/__tests__/recall-kept.test.ts` — PASS.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/tool-images.ts src/assistant/recall-kept.ts src/assistant/__tests__/
git commit -m "feat: img items from the image store and the session's refs"
```

---

### Task 5: the seam, the tool exec and the copy

**Files:**
- Modify: `src/assistant/conversation-session.ts` (add `journalStampTo` beside `journalRowsTo`/`journalRowsWholeTo`, :382-439)
- Modify: `src/assistant/conversation.ts:2597-2612` (the `── recall and the meter` section)
- Modify: `src/assistant/recall.ts:295-318` (`RecallSource`, the miss text)
- Modify: `src/assistant/conversation-turn.ts:891-895` (the `ctx.recall` wiring)
- Modify: `src/loader/tools-core.ts:628-661` (def description + exec)
- Test: `src/assistant/__tests__/recall.test.ts`, new `src/__tests__/recall-kept.rig.test.ts`

**Interfaces:**
- Consumes: Task 1's `keptResultItems`, Task 3's `keptOutputItems`, Task 4's `keptImageItems`/`storedImageRefs`; `journalRowsWholeTo` (conversation-session.ts:416 — the journal read whole); the `own` expression of `journalRaw`'s wiring (`conversation-turn.ts:879`: `c.kind === 'task' ? { task: c.label } : null`).
- Produces:
  - `journalStampTo(journalId: …): { size: number; mtimeMs: number } | null` — the journal file's stat, resolved per call (`journalFileOf`), `null` when there is no file.
  - `Conversation.keptRecallItems(): BulkyItem[]` — `keptResultItems(rows, own, recallLimits(ai).minChars)` + `keptOutputItems(rows, own)` + `keptImageItems([...c.images.values(), ...storedImageRefs()])`, `rows` = the journal read whole; cached as `{ stamp, items }` beside `itemsCache`, rebuilt when `journalStampTo` answers differently.
  - `RecallSource` gains `kept?(): BulkyItem[]`.
  - `findItem`'s miss text (recall.ts:318) becomes exactly:
    `nothing matches "${q}" — an item that was stubbed names its id in its stub, e.g. recall("out:7d41e0aa"); what the host kept comes back even after /compact, so this id is of content the host never kept or has let go`

- [ ] **Step 1: Write the failing tests**

In `recall.test.ts`:
```ts
test('a kept twin of a live item is not ambiguity', () => {
  const item = <a res item>;
  expect(findItem([item, { ...item }], item.id)).toMatchObject({ ok: true, item: { id: item.id } });
  expect(findItem([item, { ...item }], item.id.slice(0, 5))).toMatchObject({ ok: true });
});
test('the miss text says kept data survives compaction', () => {
  expect(findItem([], 'res:deadbeef').error)
    .toBe('nothing matches "res:deadbeef" — an item that was stubbed names its id in its stub, e.g. recall("out:7d41e0aa"); what the host kept comes back even after /compact, so this id is of content the host never kept or has let go');
});
test('the exec reads live and kept items alike', async () => {
  // coreTools({}).exec('recall', { id: item.id }, ctx) with
  // ctx.recall = { items: () => [], kept: () => [item] } → the recalled text
});
```
(Existing ambiguity pins at recall.test.ts:182/:219 stay byte-identical.)

New `src/__tests__/recall-kept.rig.test.ts`, three tests following `journal.rig.test.ts`'s patterns (`rig.conv.runShell(...)`, `rig.conv.compact()` at :76, scripted model rounds):
```ts
test('recall brings a tool result back after /compact', ...)   // scripted round 1: a tool call to a core tool with a deterministic result;
                                                               // const [item] = rig.conv.recallItems(); rig.conv.compact();
                                                               // scripted round 2: a recall call with item.id — assert the result holds item.content
test('recall brings a !command output back after /compact', ...) // rig.conv.runShell('seq 1 3000'); same shape
test('the kept items are built once per journal', ...)          // after compaction, two keptRecallItems() calls return the identical array
                                                                // (===) until the journal grows; a new append makes the next call rebuild
```

- [ ] **Step 2: Run to verify they fail** — `bun test src/assistant/__tests__/recall.test.ts src/__tests__/recall-kept.rig.test.ts`.

- [ ] **Step 3: Implement**

- `journalStampTo` beside the other journal readers; delegation on `Conversation` beside `journalRows` (conversation.ts:1313).
- `keptRecallItems()` in the `── recall and the meter` section: the cache is `{ stamp: {size,mtimeMs} | null, items } | null`; `own` as `journalRaw`'s wiring; `minChars` from `recallLimits(this.deps.config().ai)`.
- `recall.ts`: add `kept?(): BulkyItem[]` to `RecallSource`; replace the miss text with the exact string above (the module's header comment gets one line: what the host kept answers from the kept record after compaction).
- `conversation-turn.ts`: `kept: () => c.keptRecallItems()` in the same object literal as `items: () => c.recallItems()`.
- `tools-core.ts` exec: `const found = findItem([...ctx.recall.items(), ...(ctx.recall.kept?.() ?? [])], String(args.id ?? ''));` — live items first so they win on a shared id. Def description: after "…call again in a later turn if it is needed again." add exactly ` What the host kept of an item comes back even after a compaction — the id still answers while the session keeps its journal.`

- [ ] **Step 4: Run tests** — `bun test src/assistant/__tests__/recall.test.ts src/__tests__/recall-kept.rig.test.ts src/loader/__tests__` — PASS.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/conversation-session.ts src/assistant/conversation.ts src/assistant/recall.ts src/assistant/conversation-turn.ts src/loader/tools-core.ts src/assistant/__tests__/recall.test.ts src/__tests__/recall-kept.rig.test.ts
git commit -m "feat: recall reads what the host kept after compaction"
```

---

### Task 6: docs and changelog

**Files:**
- Modify: `docs/usage.md` (the stub/recall passage, ~:1195-1215)
- Modify: `docs/internal/agents/sessions-journal-spec.md` (`shell-end` gains `outId`)
- Modify: `docs/internal/agents/model-wire-spec.md` (the recall passage, ~:128-157: the kept-record fallback and what "survives /compact" means for an id)
- Modify: `CHANGELOG.md` (`## Unreleased`)

**Interfaces:** none — copy only.

- [ ] **Step 1: Update `docs/usage.md`** — in the recall passage add, in its voice: an id keeps answering after `/compact` while the host kept the data — the journal or the image store is read back; what was never kept says so.
- [ ] **Step 2: Update `sessions-journal-spec.md`** — the `shell-end` event line gains `outId` (the item id of the output it closes), and one sentence on `call` rows' `result`/`raw` being the data recall and `stdinFrom` read.
- [ ] **Step 2b: Update `model-wire-spec.md`** — its recall passage (:128-157): what the kept-record fallback changes (an id answers after `/compact` while the host kept the data) and the tool's miss wording.
- [ ] **Step 3: Add a `CHANGELOG.md` entry under `## Unreleased`** in the file's style (bold lead + prose): recall now brings back what the host kept — a tool result's data, a `!command`'s output, an image — even after the history was compacted; the id answers while the session keeps its journal; a shed unframed result can be piped from the journal `result` line.
- [ ] **Step 4: Full check** — `bun run typecheck && bun test ./src ./scripts ./packages` — PASS.
- [ ] **Step 5: Commit**

```bash
git add docs/usage.md docs/internal/agents/sessions-journal-spec.md docs/internal/agents/model-wire-spec.md CHANGELOG.md
git commit -m "docs: recall of kept data — usage, journal spec, changelog"
```
