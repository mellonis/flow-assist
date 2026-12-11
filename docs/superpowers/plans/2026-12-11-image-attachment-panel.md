# The Attachment Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** While a message with attached images is being composed, a line under the chat field names the files — expandable to one row per image, each row carrying the field's own `[Image #N]` so the row and the token are one anchor.

**Architecture:** The brain's snapshot carries an additive `imageBriefs` (`n`, name, size) beside the token numbers; a pure builder (`src/views/attach-panel.ts`) turns the field's tokens and the briefs into pre-cut rows; `renderChatModal` draws them under the field and reserves their height where the field's own rows are counted; a bound action (`attachPanel`, `ctrl+t`) flips the summary/rows state in the screen.

**Tech Stack:** TypeScript (strict, NodeNext), Bun 1.4.x, React 19 + `@flowtty/react` (`h(...)`); tests `bun test ./src` — frame unit in `src/views/__tests__`, live behaviour in `src/__tests__/images.e2e.test.ts`, wire in `src/server/__tests__`.

**Spec:** `docs/superpowers/specs/2026-12-11-image-attachment-panel-design.md` (issue #172)

## Global Constraints

- `bun run typecheck && bun test ./src ./scripts ./packages` must pass at every task's end.
- Comments in English, present tense, describing the code as it is — no history ("used to", "now does").
- Every cut counts cells per grapheme cluster (`cutStep`/`cellWidth`, the way `src/views/modals.ts` cuts); every panel row fits its wrap and never wraps onto a second row.
- Every file name the panel draws passes `redactSecrets` — a name is untrusted text.
- No key glyph is written by hand in a row or a hint: the suffix is the glyph the caller drew (`host.keyCap('attachPanel')`).
- Panel rows are chrome: `selectable: false`.
- No `HOST_API` bump and no version bump: the panel is chat UI, the plugin contract untouched.
- Tests never touch the person's own files; temp paths resolve per call, never at import.
- Commit messages follow the log's style (`chat: …`, `docs: …`), no Co-Authored-By trailer.

## Review Focus

1. A long or a wide-glyph (CJK, emoji) file name on a narrow docked chat: every row fits the width by cells and ends `…`, never wrapping. *(Task 2 tests `a narrow wrap drops the suffix and the size first` and `a wide name is cut by cells`.)*
2. The expanded panel on a short dock crowds nothing: its rows are reserved where the field's rows are, so the plan gives way by the existing rule and the hint row is never clipped out of the box (#165's territory). *(Task 3 test `the plan gives way before the panel is clipped`.)*
3. A file name that reads as a secret is drawn as its redaction mark, never in the clear. *(Task 2 test `a secret-looking name is drawn redacted`.)*
4. A token in the field whose brief the snapshot does not carry (older than `IMAGE_TOKENS_MAX`) is skipped — no crash, no invented name. *(Task 2 test `a token with no brief is not listed`; Task 3 frame test with a brief-less token.)*
5. With a y/n or a question standing in the field's place nothing of the panel is drawn, and the key claims nothing — text typed meanwhile is never eaten. *(Task 3 test `a confirm stands in the field's place and no panel is drawn`; Task 4 test `the key claims nothing without rows`.)*

---

### Task 1: `ImageBrief` and the snapshot's `imageBriefs`

**Files:**
- Modify: `src/assistant/images.ts` — `ImageBrief` beside `ImageRef` (:28)
- Modify: `src/server/protocol.ts` — `SnapData.imageBriefs` (:275) and the `IMAGE_TOKENS_MAX` comment (:212)
- Modify: `src/server/local.ts:1861` — the snapshot builder
- Modify: `src/plugins/assistant.ts:585-588` — the screen's readers
- Test: `src/server/__tests__/local.test.ts`, `src/server/__tests__/client.test.ts`

**Interfaces:**
- Consumes: `ImageRef` (`src/assistant/images.ts`), `Conversation.images: Map<number, ImageRef>` (`src/assistant/conversation.ts:248`), `IMAGE_TOKENS_MAX` (`src/server/protocol.ts:215`).
- Produces:
  - `export interface ImageBrief { n: number; name: string; width?: number; height?: number }` in `src/assistant/images.ts`.
  - `SnapData.imageBriefs?: ImageBrief[]` — the newest `IMAGE_TOKENS_MAX` entries, the same order and window as `images`. Additive: `images: number[]` is untouched.
  - `imageBriefs(): readonly ImageBrief[]` beside `imageNumbers()` in `src/plugins/assistant.ts` — a read of `convRef.current?.imageBriefs ?? []`.

- [ ] **Step 1: Write the failing tests.**

In `src/server/__tests__/local.test.ts`, extend `"the pushed read side carries the session's name, its model, effort, usage and its images"` (the fixture attaches `shot.png` — `png(4, 4)` written to `path.join(rig.root, 'shot.png')`, `attachImage` reports `n: 1`): the subscriber's pushed JSON gains the brief beside the numbers and the `draw` match gains it too —

```ts
expect(pushed).toEqual([JSON.stringify({ images: [1], imageBriefs: [{ n: 1, name: 'shot.png', width: 4, height: 4 }], notes: 0 })]);
// …and in the `draw` matchObject:
imageBriefs: [{ n: 1, name: 'shot.png', width: 4, height: 4 }],
```

In `src/server/__tests__/client.test.ts`, `"a snapshot push carries what the screen reads…"`: the fabricated `snap` gains `imageBriefs: [{ n: 1, name: 'a.png' }, { n: 2, name: 'b.png' }]` beside `images: [1, 2]`, and after the `toMatchObject` —

```ts
expect(draw.imageBriefs).toEqual(snap.imageBriefs!);
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/server/__tests__/local.test.ts src/server/__tests__/client.test.ts`
Expected: FAIL — `imageBriefs` is undefined on the push and on `draw`.

- [ ] **Step 3: Implement the brief and its snapshot field**

`ImageBrief` in `src/assistant/images.ts`; in `src/server/local.ts:1861`, beside `images: [...c.images.keys()].slice(-IMAGE_TOKENS_MAX)`, map the same slice of entries to `{ n, name, … }`, spreading `width`/`height` only when the ref has them (as `loadImageFile` does at `src/assistant/images.ts:294`); `SnapData.imageBriefs?: ImageBrief[]` with a comment in the file's style (what each `[Image #N]` stands for: the newest names and sizes, the same window as `images`); `imageBriefs()` beside `imageNumbers()` (`src/plugins/assistant.ts:587`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/server/__tests__/local.test.ts src/server/__tests__/client.test.ts`
Expected: PASS. Then `bun run typecheck` — clean.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/images.ts src/server/protocol.ts src/server/local.ts src/plugins/assistant.ts src/server/__tests__/local.test.ts src/server/__tests__/client.test.ts
git commit -m "chat: the snapshot names what each image token stands for"
```

---

### Task 2: `attachPanelRows` — the rows, pure

**Files:**
- Create: `src/views/attach-panel.ts`
- Test: `src/views/__tests__/attach-panel.test.ts`

**Interfaces:**
- Consumes: `ImageBrief` (Task 1), `imagesNamed` (`src/assistant/images.ts:136`), `redactSecrets` (`src/assistant/secrets.ts`), the cut helpers the frame uses (`cutStep`/`cellWidth`, imported as `src/views/modals.ts` imports them).
- Produces:
  - `export type PanelSpan = { text: string; tone: 'accent' | 'text' | 'dim' }`
  - `export function attachPanelRows(input: string, briefs: readonly ImageBrief[], opts: { expanded: boolean; cap: string; wrap: number }): PanelSpan[][]`

`input` is the FIELD's text only — the panel is about the message being sent. `cap` is the already-drawn key glyph (`''` when the action is unbound). Rows are pre-cut to `wrap` cells and redacted.

- [ ] **Step 1: Write the failing tests** in `src/views/__tests__/attach-panel.test.ts`, with `briefs = [{ n: 1, name: 'shot.png', width: 1000, height: 750 }, { n: 2, name: 'error.png' }]`:

```ts
test('no token named in the field — no rows', () => {
  expect(attachPanelRows('hello', briefs, { expanded: false, cap: '^t', wrap: 60 })).toEqual([]);
  expect(attachPanelRows('hello', [], { expanded: true, cap: '^t', wrap: 60 })).toEqual([]);
});

test('the collapsed line names the files with their numbers, once each, ascending', () => {
  const rows = attachPanelRows('[Image #1] [Image #1] [Image #2] look', briefs, { expanded: false, cap: '^t', wrap: 80 });
  expect(rows.map((r) => r.map((s) => s.text).join(''))).toEqual(['▣ 2 — #1 shot.png, #2 error.png   ^t more']);
  expect(rows[0]![1]).toEqual({ text: '2 — ', tone: 'text' });
  expect(rows[0]![2]).toEqual({ text: '#1', tone: 'accent' });
});

test('expanded rows spell the token as the field does, with the name and the size', () => {
  const rows = attachPanelRows('[Image #2] [Image #1] look', briefs, { expanded: true, cap: '^t', wrap: 80 });
  expect(rows.map((r) => r.map((s) => s.text).join(''))).toEqual([
    '▣ [Image #1] shot.png · 1000×750   ^t less',
    '▣ [Image #2] error.png',
  ]);
});

test('an unbound key draws no suffix', () => {
  expect(attachPanelRows('[Image #1]', briefs, { expanded: false, cap: '', wrap: 60 })[0]!.at(-1)!.text).toBe(' shot.png');
});

test('a token with no brief is not listed', () => {
  expect(attachPanelRows('[Image #9] look', briefs, { expanded: false, cap: '^t', wrap: 60 })).toEqual([]);
});

test('a secret-looking name is drawn redacted', () => {
  const rows = attachPanelRows('[Image #1]', [{ n: 1, name: 'sk-live-0123456789abcdef-shot.png' }], { expanded: true, cap: '', wrap: 80 });
  expect(rows[0]!.map((s) => s.text).join('')).not.toContain('sk-live-0123456789abcdef');
});

test('a narrow wrap drops the suffix and the size first and cuts the name per cluster', () => {
  const rows = attachPanelRows('[Image #1]', [{ n: 1, name: 'a-very-long-screenshot-name.png', width: 100, height: 100 }],
    { expanded: true, cap: '^t', wrap: 20 });
  const text = rows[0]!.map((s) => s.text).join('');
  expect(text.endsWith('…')).toBe(true);
  expect(cellWidth(text)).toBeLessThanOrEqual(20);
});

test('a wide name is cut by cells, never pushing the row past the wrap', () => {
  const rows = attachPanelRows('[Image #1]', [{ n: 1, name: 'スクリーンショット.png' }], { expanded: true, cap: '', wrap: 16 });
  for (const row of rows) expect(cellWidth(row.map((s) => s.text).join(''))).toBeLessThanOrEqual(16);
});
```

(The secret test needs one in the test's own secret set — the suite's `test-setup`/`secrets` helpers already set one for other tests; use `setSecretValues`-style setup as `src/assistant/__tests__` do, or name the file after the harness's own test token.)

**Erratum:** the span literal `text: '2 — '` is the shipped code's — the collapsed row's count is the listed attachments (2 here), the joined string above is its own witness, and the literal first carried the wrong count `'1 — '`; the code needs no correction, only this line's witness against one being "fixed" back.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/views/__tests__/attach-panel.test.ts`
Expected: FAIL — `attachPanelRows` is not defined.

- [ ] **Step 3: Implement `attachPanelRows` in `src/views/attach-panel.ts`**

Rules, exactly:
- Membership: the numbers `imagesNamed(input, new Set(briefs.map((b) => b.n)))` names, deduped, ascending `n`; a brief whose `n` is not named in `input` is skipped; no rows when none are named.
- Collapsed — one row: `▣ ` accent, `N — ` text (`N` the row count), then per brief `#n` accent + ` name` text joined with `, ` (the name runs redacted), finally `   <cap> more` as one dim span (omitted when `cap` is `''`).
- Expanded — one row per brief: `▣ ` accent, `[Image #n]` accent (the field's own spelling, `[Image #1]` with the same space), ` name` text (redacted), ` · WxH` dim when the brief has `width`/`height` (the `×` is U+00D7), and on the first row only `   <cap> less` dim.
- Overflow: drop the suffix span first, then the size span; what still exceeds `wrap` is cut from the TAIL of the last content span with the frame's cluster-aware cut and ends `…`. No row may exceed `wrap` cells.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/views/__tests__/attach-panel.test.ts`
Expected: PASS. Then `bun run typecheck` — clean.

- [ ] **Step 5: Commit**

```bash
git add src/views/attach-panel.ts src/views/__tests__/attach-panel.test.ts
git commit -m "chat: the attachment rows the panel draws"
```

---

### Task 3: the frame draws the panel

**Files:**
- Modify: `src/views/modals.ts` — `renderChatModal`'s props (:2653-2670/:2780-2860), the base builder where `visible` and `fieldPlace` are measured (:2560-2620, `fieldStrip` at :2606), the field branch of the strip (:3130-3180)
- Modify: `src/plugins/assistant.ts` — `chatProps` (:5301-5345) gains `imageBriefs: [...imageBriefs()]`
- Test: `src/views/__tests__/modals.test.ts` (frame tests render `renderChatModal` with `baseChat`, as at :52), `src/__tests__/images.e2e.test.ts`
- Docs: `docs/internal/agents/chat-spec.md` — the bottom box's row order

**Interfaces:**
- Consumes: `attachPanelRows` (Task 2), `ImageBrief` (Task 1), `imageBriefs()` (Task 1).
- Produces: three optional props on `renderChatModal` (defaults keep every existing call valid):
  - `imageBriefs?: ImageBrief[]` (default `[]`) — beside `imageNumbers`, which stays the token colouring (`imageTokenRanges`).
  - `attachOpen?: boolean` (default `false`) — summary line vs rows.
  - `attachKey?: string` (default `''`) — the keycap glyph, passed as `cap` to the builder.

- [ ] **Step 1: Write the failing tests.**

Frame tests in `src/views/__tests__/modals.test.ts` (render with `h(renderChatModal, { ...baseChat, ... })` and read the frame's text as the file's tests do), all with
`input: '[Image #1] [Image #2] look'`, `imageBriefs: [{ n: 1, name: 'shot.png', width: 1000, height: 750 }, { n: 2, name: 'error.png' }]`, `attachKey: '^t'`:

```ts
test('the line under the field names the files being sent', …)      // text contains '▣ 2 — #1 shot.png, #2 error.png   ^t more'
test('an open panel spells the tokens and drops the summary', …)    // attachOpen: true — contains '▣ [Image #1] shot.png · 1000×750   ^t less' and '▣ [Image #2] error.png', NOT the summary line
test('no attachment — no panel', …)                                  // input: 'hello', same briefs — no '▣'
test('a confirm stands in the field\'s place and no panel is drawn', …) // pendingConfirm: { name: 'write_file', args: '{"path":"a.ts"}' } (the shape modals.test.ts:702 uses) — no '▣'
test('a brief-less token is not named', …)                           // input names [Image #9] only — no '▣'
test('the plan gives way before the panel is clipped', …)            // see below
```

The height test: with a non-empty `todo` plan and `attachOpen: true`, find the smallest `height` at which the frame draws the full plan (`▾ plan`); one row less must draw the one-line plan (`▸ …`) while the `▣` rows AND the hint's `history` text are both still in the frame — nothing clipped out of the box.

An e2e case in `src/__tests__/images.e2e.test.ts` (copy the two-image test's setup): after attaching two files the frame contains `▣ 2 — #1` and both file names; after `ui.press('backspace')` over one token it reads `▣ 1 — #2` with the second name.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/views/__tests__/modals.test.ts src/__tests__/images.e2e.test.ts`
Expected: FAIL — no `▣` rows anywhere in the frame.

- [ ] **Step 3: Implement the panel in `renderChatModal`** and thread `imageBriefs` into `chatProps`.

Compute the rows ONCE, where the base builder measures the field's place (`visible`/`fieldPlace`, `src/views/modals.ts:2560-2620`): `attachPanelRows(input, imageBriefs, { expanded: attachOpen ?? false, cap: attachKey ?? '', wrap: boxW - 4 })`, and add their count to `fieldPlace` so `fieldStrip`/`besides` reserve them (the plan gives way first). Draw them at the end of the field's ground box (`h(Box, { flexDirection: 'column', backgroundColor: m.fieldBg, selectable: false }, …)`, right after the `visible.map(...)` rows), one row per result row — spans as `h(Text, { wrap: 'none', color: palette[m.tone] })` on the `theme.chat` palette the frame already uses (`m.accent`, `m.text`, dim as the hint row draws it). They are drawn only in the field branch — the y/n, the question, the context panel and the pager draw the field's place and no panel with it.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/views/__tests__/modals.test.ts src/__tests__/images.e2e.test.ts`
Expected: PASS. Then `bun run typecheck && bun test ./src` — clean.

- [ ] **Step 5: Document the row order** in `docs/internal/agents/chat-spec.md`: the bottom box's rows gain the attachment line (between the field's rows and the empty row above the hint), its two states, and the rule "only in the field's place; a token with no brief is skipped" — in that page's voice.

- [ ] **Step 6: Commit**

```bash
git add src/views/modals.ts src/plugins/assistant.ts src/views/__tests__/modals.test.ts src/__tests__/images.e2e.test.ts docs/internal/agents/chat-spec.md
git commit -m "chat: the attachment panel under the field"
```

---

### Task 4: the `attachPanel` key

**Files:**
- Modify: `src/plugins/assistant.ts` — the `keys` shape (:338), the chat component's state beside `chatProps` (:5301-5345), the key dispatch beside `isKey(host.keys.details …)` (:4663 and the branch it lives in)
- Test: `src/__tests__/images.e2e.test.ts`
- Docs: `docs/usage.md` (:1179-1189, the images section), `CHANGELOG.md` (`## Unreleased`)

**Interfaces:**
- Consumes: `renderChatModal`'s `attachOpen`/`attachKey` (Task 3), `firstGlyph`/`host.keyCap` (`src/playback/keys.ts`, `host.keyCap('attachPanel')` as `forkKey: host.keyCap('btwFork')` is drawn at :5321).
- Produces: `attachPanel: 'ctrl+t'` in the assistant plugin's `keys` (so `config.keys.attachPanel` moves it and every hint follows, exactly as `details`); `const [attachOpen, setAttachOpen] = ui.useState(false)` in the chat component.

- [ ] **Step 1: Write the failing e2e tests** in `src/__tests__/images.e2e.test.ts` (the two-image setup again):

```ts
test('ctrl+t opens the files\' names and folds them again', …)   // after two attaches: '▣ 2 — #1 …' present;
  // ui.backend.press({ name: 't', ctrl: true }) — the key form images.e2e.test.ts:86 uses:
  // rows '▣ [Image #1]' and '▣ [Image #2]' present, the summary gone; press again — the summary is back.
test('the key claims nothing without rows', …)                   // a token-free field: the chord inserts nothing,
  // deletes nothing (the typed text is intact) and draws no '▣'.
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/__tests__/images.e2e.test.ts`
Expected: FAIL — the chord toggles nothing.

- [ ] **Step 3: Implement the binding and the state**

`attachPanel: 'ctrl+t'` in the `keys` block at `src/plugins/assistant.ts:338` (chosen over the editor's chords — `ctrl+a/e/w/k/u/d`, flowtty's `editorReducer` in `flowtty/packages/core/src/editor.ts` — and the host's own `ctrl+s`, `ctrl+o`/`ctrl+r`, `ctrl+]`, `ctrl+\`, `ctrl+f`, `ctrl+i`, `ctrl+v`). The handler answers beside `details`, and claims the chord only when the panel has rows: the field's place is free (not the pager, not a watch, no `pendingConfirm`, no `pendingQuestion`) and the field names a brief (`imagesNamed(inputRef.current, imageIds())`). It flips `attachOpen`. `chatProps` gains `attachOpen` and `attachKey: host.keyCap('attachPanel')`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/__tests__/images.e2e.test.ts`
Expected: PASS. Then `bun run typecheck && bun test ./src ./scripts ./packages` — clean.

- [ ] **Step 5: Document the key and the feature.**

`docs/usage.md`, the images paragraph: after "It becomes an `[Image #1]` …" add the panel — a line under the field names the files while your message holds one, `^t more` opens a row per image with the token's own `[Image #N]`, `config set keys.attachPanel <key>` moves the key. `CHANGELOG.md` `## Unreleased`: **The chat names the images you are sending** — one line per the changelog's voice.

- [ ] **Step 6: Commit**

```bash
git add src/plugins/assistant.ts src/__tests__/images.e2e.test.ts docs/usage.md CHANGELOG.md
git commit -m "chat: one key opens the attachments' names"
```
