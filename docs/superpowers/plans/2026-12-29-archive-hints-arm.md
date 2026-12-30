# Archive sessions, short hint rows with a key dialog, second-press deletes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three GitHub issues in one arc: #188 archive sessions (hide + journal gzip, unarchive), #189 modal hint rows name a few keys and `?` opens a mini key list, #190 destructive keys take a second press (`^x ^x`) instead of a y/n step.

**Architecture:** Pure state machines stay pure (`session-picker.ts`, `command-panel.ts`, `exit-keys.ts`); the brain/session store owns the disk (`sessions.ts`, `server/local.ts`); views draw (`views/modals.ts`, new `views/hints.ts`). The arming helper in `src/runtime/exit-keys.ts` is generalised for every second-press guard.

**Tech Stack:** TypeScript 7 (native tsc), Bun 1.4, React 19 + flowtty, zod 4.

**Spec:** GitHub issues #188, #189, #190 on mellonis/flow-assist (their bodies are the spec) plus the Rulings section below.

## Rulings (decisions the issues left open)

1. **Archive storage**: additive `archivedAt?: string` (ISO) in the session JSON (`SESSION_VERSION` stays 1); state file patched in place (tmp+rename, `redactDeep`) so `rev`, `updatedAt` and `messages` are untouched. No directory move.
2. **Archive compresses journals**: `<id>.log.jsonl` → `<id>.log.jsonl.gz` and `<id>.sub/*.log.jsonl` likewise, tmp+rename, source unlinked after; `archivedAt` is written LAST so a crash mid-way resumes. Unarchive gunzips back and removes `archivedAt`.
3. **Who is refused**: archive/unarchive refuse `held` (another process), `ours` (this chat's own session) and `here` (this process still runs it) — same words as delete/move.
4. **No arm for archive** (reversible). `^a` in the picker archives the row in `all`/`project`, unarchives it in the `archived` scope.
5. **Scope**: Tab cycles `all → project → archived → all` (`PickerScope = 'all' | 'project' | 'archived'`). Archived rows never appear in `all`/`project` nor match the filter there. Header count uses the scope's own rows.
6. **Archived rows**: `⏎` refused (`"x" is archived — ^a unarchives it`); `^p` refused (`"x" is archived — unarchive it first`); `^r` rename and `^x` twice delete allowed.
7. **Attention/retention**: brain `sessions()` still lists archived rows (flagged) so the archived scope can show them; unseen/waiting marks, `peers()`, start-screen continuation and `pruneSessions` ignore archived sessions; archived sessions do not count toward `KEEP_SESSIONS`.
8. **`/usage` is untouched**: it reads its own shard `usage-<host>.jsonl` (`src/assistant/usage-log.ts`), never the session files; archiving touches only `<id>.json`, `<id>.log.jsonl[.gz]`, `<id>.sub/`. The e2e test pins `/usage` output before and after an archive.
9. **Arming is universal** (`second-press` helper in `src/runtime/exit-keys.ts`, `ARM_MS` 2000, any other key disarms). Picker `^x`: first press arms, the notice row says `^x again to delete «title»`, second press within `ARM_MS` on the same row deletes; any other key or cursor move disarms.
10. **Work panel `^d`**: first press arms the row (row text shows the question `stop x? ^d again` / `kill x? ^d again`), second press within `ARM_MS` on the same row stops/kills; cursor move disarms. The `y`/`n` keys are gone. The y/n block (`askConfirm`) for model write confirmations stays as is.
11. **Text commands stay as typed** (`/memory forget`, `/command mcp remove`): no arm (a typed command is deliberate).
12. **Hint key is `?`**: on screens without a text field it always opens the mini key dialog; on a screen with a text field (session picker filter, question block typing) it opens the dialog only while the field/filter is EMPTY, else it types. The diff's `?` (`diffHelp`) now opens the same mini key dialog instead of the big help modal. `^h` is NOT used (legacy terminals decode Ctrl+H 0x08 as Backspace).
13. **Hint fitting**: one table per screen (`Hint = { cap, label }`), the drawn row keeps only the tokens that fit whole within the row width (never cut mid-token), and `? keys` is always the last token. The mini dialog lists the full table, one `cap  label` row each, scrolling when tall, closed by Esc or `?`.

## Global Constraints

- Comments in English, present tense, no history ("used to", "now", "no longer") — AGENTS.md.
- Never spell a key symbol by hand: `keyGlyph`/`CAP` (`src/playback/keys.ts`, `src/views/modals.ts`).
- Pure modules stay pure (`session-picker.ts`, `command-panel.ts`, `exit-keys.ts` take `now` as a parameter; no `Date.now()` inside).
- A write tool/session write refuses by naming the lock state in the existing words.
- Tests: `bun test <file>` while working; the full gate is `bun run typecheck && bun run test:gate`, run at the end.
- One commit per task; conventional commit messages.

## Review Focus

- An archived session's journal `.gz` left orphaned after a crash between gzip and the `archivedAt` patch — re-running archive must skip an already-`.gz` file rather than fail.
- A `.sub` directory of an archived session must not be taken for an orphan by `pruneSessions`/`isSubDir` (its journal is now `.gz`).
- A second `^x` after the cursor moved to another row must not delete the new row.
- `?` typed into the picker filter when the filter already holds text must filter, not open the dialog.
- Narrow width (e.g. 42 cols): the hint row must not cut a token mid-way and the `? keys` token stays visible.

---

### Task 1: Second-press helper + session picker `^x ^x`

**Files:**
- Modify: `src/runtime/exit-keys.ts`, `src/runtime/__tests__/exit-keys.test.ts`
- Modify: `src/assistant/session-picker.ts`
- Modify: `src/views/modals.ts` (`renderSessionPicker`, `CAP`, `renderChatModal` props)
- Modify: `src/plugins/assistant.ts` (`pickerKey` call site, `pickerAction` unchanged)
- Test: `src/assistant/__tests__/session-picker.test.ts`, `src/__tests__/session-picker.e2e.test.ts`, `src/__tests__/sessions-per-project.e2e.test.ts`, `src/views/__tests__/modals.test.ts`

**Interfaces:**
- `src/runtime/exit-keys.ts`:
  - `export type Arm = { key: string; at: number } | null;`
  - `export function armStep(arm: Arm, key: string, now: number, ms?: number): { arm: Arm; fire: boolean }` — `ms` defaults to `ARM_MS`.
  - `armKeyOf` and `armHint` keep their signatures (`armHint` checks `arm.key === 'z'`).
- `src/assistant/session-picker.ts`:
  - `export type PickerMode = 'list' | 'rename';`
  - `PickerState` gains `armed: { id: string; at: number } | null`; `pickerStart` sets `armed: null`.
  - `export function pickerKey(state: PickerState, key: PickerKey, width = 60, now = Date.now()): PickerStep`
  - `export const PICKER_ARMED_MS = ARM_MS` (re-export for tests).
- `src/views/modals.ts`:
  - `renderSessionPicker` drops the delete-mode field/`deleteKeys`/`doomed` branches; `message` = `error ? '⚠ '+error : picker.notice`.
  - The armed line is drawn by the renderer, not stored: when `!picker.notice && !error && picker.armed`, find the row by id in `picker.rows` and draw `${CAP.pickDelete} again to delete «${cutStep(title)}»` in `m.warn` (same row as `message`).
  - `renderChatModal` no longer takes delete-mode picker state (no API change besides passing `picker`).
- `src/plugins/assistant.ts`: `pickerKey(p, key)` keeps working (now defaults); nothing else changes.

- [ ] **Step 1:** Update `src/runtime/__tests__/exit-keys.test.ts`: add a test that `armStep(null, 'ctrl+x', 1000)` arms, `armStep(arm, 'ctrl+x', 1000 + 1999).fire === true`, `armStep(arm, 'other', t)` arms the other key, and `armStep(arm, 'ctrl+x', 1000 + 2000).fire === false`.
- [ ] **Step 2:** Implement the generalised `Arm`/`armStep` in `exit-keys.ts`; fix `src/runtime/app.tsx` if the type change requires it. Run `bun test src/runtime/__tests__/exit-keys.test.ts src/__tests__/exit-keys.e2e.test.ts`.
- [ ] **Step 3:** Rewrite the delete tests in `src/assistant/__tests__/session-picker.test.ts`:
  - `press(pickerStart(ROWS), 'down', 'down', ctrl('x'))` → `state.armed` = `{ id: 'c', at }`, no action;
  - a second `ctrl('x')` within 2 s → action `{ kind: 'delete', id: 'c' }`, `armed` null;
  - a second `ctrl('x')` after `now + 2000` → armed again, no action;
  - `'down'` or any letter between presses → `armed` null (disarm);
  - `'down'` to another row then `ctrl('x')` → arms that row, does not delete;
  - refusals unchanged (`held`, `ours`, `here` notices).
  - `press` helper passes an explicit `now` (base 1000 + counter) through `pickerKey(..., undefined?)`: change helper to `pickerKey(s, k, 60, now)`.
- [ ] **Step 4:** Implement `session-picker.ts`: drop `mode: 'delete'`, add `armed`, implement the `^x` arm/fire, clear `armed` on every other key (including `up`/`down`/letters/Tab).
- [ ] **Step 5:** Implement the renderer change in `views/modals.ts` and update `src/views/__tests__/modals.test.ts` picker tests (delete prompt line at ~1932–1955 becomes the armed line without a `y deletes it for good` / delete-only hint suppression; hint row stays).
- [ ] **Step 6:** Update e2e tests `src/__tests__/session-picker.e2e.test.ts` and `src/__tests__/sessions-per-project.e2e.test.ts`: the delete flow is `^x`, `^x` (no `y`/`n`), frame contains `^x again to delete «…»`.
- [ ] **Step 7:** Run `bun test src/assistant/__tests__/session-picker.test.ts src/views/__tests__/modals.test.ts src/__tests__/session-picker.e2e.test.ts src/__tests__/sessions-per-project.e2e.test.ts`; commit.

### Task 2: Work panel `^d ^d` stop/kill

**Files:**
- Modify: `src/assistant/agent-tree.ts` (`stopQuestion`), `src/plugins/assistant.ts` (work panel closure ~3050–3230), `src/assistant/__tests__/agent-tree.test.ts`, `src/__tests__/work-picker.e2e.test.ts`

**Interfaces:**
- `stopQuestion(node)` keeps its signature; text becomes `kill <label>? ^d again` for `kind: 'shell'` and `stop <label>[ and N below it]? ^d again` otherwise (`keyGlyph({ name: 'd', ctrl: true })`).
- Work panel closure: replace `pending`/`answerKeys` with `armed: Pending | null` + `armedAt: number` (clock `askClock.now()`); `stopKey` (`ctrl+d`): matching armed row within `ARM_MS` → performs the kill/stop; else arms and redraws; the panel's `onCursor` clears `armed`; `get keys()` returns `rows().length ? [openKey, stopKey, ...tabKeys, ...showAll] : [...]` always (no `answerKeys`).

- [ ] **Step 1:** Update `agent-tree.test.ts` `stopQuestion` expectations to the `^d again` wording.
- [ ] **Step 2:** Implement the panel changes; update `work-picker.e2e.test.ts` (and any other e2e asserting `y yes · n no` / `answerKeys`) to press `^d` twice.
- [ ] **Step 3:** Run `bun test src/assistant/__tests__/agent-tree.test.ts src/__tests__/work-picker.e2e.test.ts`; commit.

### Task 3: Archive core — sessions store + journal gzip

**Files:**
- Modify: `src/assistant/session-paths.ts`, `src/assistant/sessions.ts`
- Test: `src/assistant/__tests__/sessions.test.ts`

**Interfaces:**
- `session-paths.ts`: `export const JOURNAL_GZ_EXT = '.log.jsonl.gz'; export function journalGzPath(dir: string, id: string): string` (same id check as `journalPath`).
- `sessions.ts`:
  - `Session.archivedAt?: string`; `SessionInfo.archived: boolean`; `SessionRow.archived?: string`.
  - `export type ArchiveOutcome = 'archived' | 'held' | 'ours' | 'missing';`
  - `export function archiveSession(dir: string, id: string, token: string, deps?: LockDeps): ArchiveOutcome`
  - `export type UnarchiveOutcome = 'unarchived' | 'held' | 'ours' | 'missing' | 'not-archived';`
  - `export function unarchiveSession(dir: string, id: string, token: string, deps?: LockDeps): UnarchiveOutcome`
  - Internal: `gzipJournalFile(file)` (tmp `<file>.gz.tmp` → rename to `<file>.gz`, then unlink source; skip when source absent), `gunzipJournalFile(file)` (inverse, `zlib.gunzipSync`), each `<id>.sub/*.log.jsonl` handled the same.
  - `archiveSession` patches the JSON in place (tmp + rename, `redactDeep`, 0600) adding `archivedAt: new Date().toISOString()` LAST; `removeStateFile(dir, id)`; idempotent when already archived.
  - `unarchiveSession` gunzips back and deletes `archivedAt` from the JSON.
  - Tree walkers recognise `.log.jsonl.gz`: `isSubDir`, `orphanSubs`, `deleteSession`, `sweepJournals` (skips archived sessions), `moveSessionToProject` (refuses archived with `'archived'` outcome).
  - `pruneSessions`: archived sessions never pruned and not counted toward `keep`.

- [ ] **Step 1:** Tests in `sessions.test.ts`: archive compresses journal (file gone, `.gz` present, gunzip equals original bytes), state JSON keeps `rev`/`updatedAt`/`messages` and gains `archivedAt`; `sessionRows` row carries `archived`; unarchive restores journal name and bytes and drops `archivedAt`; held lock → `'held'`; `ours` → `'ours'`; missing → `'missing'`; second archive is a no-op `'archived'`; `pruneSessions(root, 1)` with one active + two archived keeps all three; `.sub` journal gz does not make `pruneSessions` delete the `.sub` dir; `moveSessionToProject` of an archived session returns `'archived'`.
- [ ] **Step 2:** Implement; run `bun test src/assistant/__tests__/sessions.test.ts src/assistant/__tests__/journal.test.ts`; commit.

### Task 4: Archive verbs through brain + protocol + client

**Files:**
- Modify: `src/server/protocol.ts`, `src/server/client.ts`, `src/server/daemon.ts`, `src/server/local.ts`, `src/assistant/registry.ts` (`peers` excludes archived)

**Interfaces:**
- `protocol.ts` `BrainClient`: `archive(id: string): Promise<WriteOutcome>; unarchive(id: string): Promise<WriteOutcome>;`
- `client.ts`: `writeOp('archive', { op: 'archive', id })` and `writeOp('unarchive', { op: 'unarchive', id })`.
- `daemon.ts`: `case 'archive'` / `case 'unarchive'` (id required, dispatch to hub, refuse with `redactSecrets`).
- `local.ts`: `archive(id)` / `unarchive(id)` methods mirroring `remove`: live here → `heldLive(live, 'archived')` / wording for unarchive; parked → `archiveSession`/`unarchiveSession`; refusal words in `sessionRefusal` extended. `sessions()` keeps archived rows, excludes archived ids from `keepUnseen` and `forget`s them for attention.
- `registry.ts` `peers()` filters out rows with `archived`.

- [ ] **Step 1:** Add brain-level tests (search existing tests for `remove`/`moveToProject` in `src/server/__tests__/` or e2e `sessions-per-project.e2e.test.ts`) covering archive/unarchive round-trip and refusal on a live session.
- [ ] **Step 2:** Implement; run those test files; commit.

### Task 5: Picker archive scope, `^a` key, render

**Files:**
- Modify: `src/assistant/session-picker.ts`, `src/views/modals.ts` (`renderSessionPicker`), `src/plugins/assistant.ts` (`pickerAction`)
- Test: `src/assistant/__tests__/session-picker.test.ts`, `src/views/__tests__/modals.test.ts`, `src/__tests__/session-picker.e2e.test.ts`

**Interfaces:**
- `export type PickerScope = 'all' | 'project' | 'archived'`.
- `PickerAction` gains `{ kind: 'archive'; id: string }` and `{ kind: 'unarchive'; id: string }`.
- `pickerGroups`: `all`/`project` exclude `r.archived`; `archived` shows only rows with `r.archived` (same project grouping, newest first).
- Tab: `all → project → archived → all`. Heading `Sessions · archived · N`.
- `^a`: archived scope → `unarchive` action; other scopes → `archive` action; refuses `held`/`ours`/`here` with the existing wording (`… cannot be archived` / `… cannot be unarchived`).
- `⏎` in archived scope: notice `"x" is archived — ^a unarchives it`; `^p`: notice `"x" is archived — unarchive it first`.
- `plugins/assistant.ts` `pickerAction`: cases call `client.archive` / `client.unarchive` with `showWrite(fate, \`Archived «${title}»\`, title)` / `Unarchived «…»`.
- `renderSessionPicker`: hint row adds `${CAP.pickArchive} archive` / `unarchive`; archived rows draw a dim `archived <when>` mark from `row.archived`.

- [ ] **Step 1:** Unit tests in `session-picker.test.ts` (scope filter, Tab cycle, `^a` action and refusals, `⏎`/`^p` notices in archived scope).
- [ ] **Step 2:** Implement; update picker render tests + e2e; run them; commit.

### Task 6: Hint rows fit whole tokens + `?` mini key dialog

**Files:**
- Create: `src/views/hints.ts`
- Modify: `src/views/modals.ts` (picker, command panel & sheet, log, diff panel/fullscreen, help footer, btw, pager; new `renderKeyHelp`)
- Modify: `src/plugins/assistant.ts`, `src/plugins/log.ts`, `src/plugins/core.ts` (owners of the `?` key state)
- Test: new `src/views/__tests__/hints.test.ts`, new `src/__tests__/key-help.e2e.test.ts`, plus existing tests touching hint strings

**Interfaces (`src/views/hints.ts`):**
- `export interface Hint { cap: string; label: string }`
- `export const HELP_KEY = '?';`
- `export const KEY_HELP_HINT: Hint = { cap: HELP_KEY, label: 'keys' };`
- `export function hintText(h: Hint): string` → `${h.cap} ${h.label}`
- `export function fitHints(hints: readonly Hint[], width: number): { shown: Hint[]; row: string }` — fits whole `hintText` tokens joined ` · ` within `width`, always keeping `KEY_HELP_HINT` last (reserving its width + 3 for separator).
- `export function keyHelpRows(hints: readonly Hint[]): Array<{ cap: string; label: string }>` (cap column padded by max cap width in `renderKeyHelp`).

**Render:**
- `renderKeyHelp({ width, height, theme, hints, docked })` in `views/modals.ts`: `frame(m, 'Keys', …)`, one row per `cap  label`, ScrollBox, footer `Esc close`.
- Each owner: a boolean state `keyHelp`; `?` opens it (rule 12); while open Esc or `?` closes and every other key is swallowed; the modal draws over itself (zIndex above its modal).
- Screens and their tables:
  - session picker: `↑↓ pick, ⏎ open, Esc close, ⇥ scope, ^n new, ^r rename, ^p move, ^a archive, ^x delete` — drawn row = `fitHints(all, inner)` (orders: pick · open · close · ? keys; the rest in the dialog).
  - command panel/sheet: `Esc <word>, ←→ tabs, ↑/↓ pick, ...panel.keys` — drawn row keeps esc, pick, first two keys, `? keys`; dialog lists all.
  - log: `↑↓ a line, PgUp/PgDn a page, the wheel, Home/End, Esc close` — drawn row `↑↓ a line · Esc close · ? keys`.
  - diff panel/fullscreen and btw dialog and pager and help footer likewise.
- The chat composer's `hintKeys` and the ask/confirm blocks also use `fitHints` with `? keys` appended; `?` opens the dialog only while the field is empty.

- [ ] **Step 1:** `hints.test.ts`: `fitHints` never cuts a token; always ends with `? keys`; width 42 with the picker table shows at least pick/open/close keys; `keyHelpRows` returns the whole table.
- [ ] **Step 2:** Implement `hints.ts` + `renderKeyHelp`, wire the picker, command panel/sheet, log, diff, btw, pager, help footer and composer/ask/confirm; update existing tests whose hint-row assertions change (e.g. `src/views/__tests__/modals.test.ts` ~1225, ~2033, ~3803; `src/__tests__/log-help.e2e.test.ts`; `src/__tests__/work-picker.e2e.test.ts`; `src/__tests__/btw-dialog.e2e.test.ts`).
- [ ] **Step 3:** `key-help.e2e.test.ts`: open the sessions picker, press `?` → dialog shows the full list including `^x delete` and `^a archive`; Esc returns to picker; `?` typed into a non-empty filter filters instead of opening the dialog.
- [ ] **Step 4:** Run the touched tests; commit.

### Task 7: Docs, CHANGELOG, full gate

- [ ] **Step 1:** `docs/usage.md` — archive scope + `^a` + `^x ^x`, `?` key dialog; `CHANGELOG.md` entry; `docs/plugins.md` only if a plugin-visible contract changed (command panel `onKey` none — no change).
- [ ] **Step 2:** Run `bun run typecheck && bun run test:gate`; fix failures; commit.
- [ ] **Step 3:** Final whole-branch review.
