# #191 — Chat head strip — Implementation Plan

**Issue:** #191 on mellonis/flow-assist (decisions settled there; this plan only says how).
**Lands in:** 0.3.0, on the `scope-layer` branch, before the release commit (Task 11).
**Ruling from the person:** a `chatContext` item gains an optional **focus handle** — additive to
the plugin contract, no `HOST_API` bump; the strip row calls the screens service to focus it.

## Goal

1. The where-line (`whereNote`) and the on-screen labels leave the transcript and the frame
   border and become one **sticky head strip** above the chat's messages.
2. The strip unfolds in place (click or `i`):
   - an **on screen** group listing what the plugins report in `chatContext`, the current one
     marked, each navigable (focus that canvas / open that plugin screen);
   - the **details**: model, project, shell, project instructions, memory — taken from the
     notes the host already says (`model: …`, `Project instructions: …`, `now in …`,
     `Conversation cleared. …`), which stop being drawn as transcript rows.
3. The frame border carries only `ƒ Flow Assist (model)` again (no ` · <subject>` tail).

## Changes

### 1. `ContextItem.focus` — `src/assistant/screen-context.ts`
- `export interface ContextItem { label: string; text: string; focus?: { screen: string; params?: Record<string, unknown> } }`
- `cleanItem` keeps `focus` when `focus.screen` is a non-empty string (cap 200); `params` kept only as a plain object of string values (cap 8 keys, value 200 chars each); anything else drops `focus` (the item stays).
- **Never sent to the model**: `screenBlock` keeps using `label` and `text` only (assert in a test that a `focus` never appears in the block).
- `docs/plugins.md`: one line under "The chat's two hooks" — an item may carry `focus: { screen, params }`; the person's strip offers a row that opens that screen. Additive: `HOST_API` stays 4.

### 2. The canvas plugin adds the handle — `../flow-assist-plugins/canvas/src/store.ts`
- `registryItems` items become `{ label, text, focus: { screen: `<plugin>:<screen>`, params: { canvas: id } } }` — the screens service's key for the canvas's show screen (`SHOW_SCREEN` in `tools.ts`, so the host passes that constant through the plugin's own `open` with `{ canvas: id }`). Build the key from the plugin name and the constant; never spell it by hand.
- The outline item (`chatContext`) carries the same handle for the selected canvas.
- Run the plugin's own tests; its README/CHANGELOG line. Commit in that repo separately (not part of the host commit).

### 3. Head strip — `src/views/modals.ts`
- `renderChatModal` props: replace `where?: string` with:
  ```ts
  head?: {
    where: string;                                  // the whereNote line, '' — no strip
    open: boolean;
    details: Array<{ label: string; value: string }>;   // model, project, shell, instructions, memory
    screens: Array<{ label: string; current?: true; focus?: { screen: string; params?: Record<string, unknown> } }>;
  } | null;
  ```
- Drawn as the first child of `chatColumn` (instead of the `where` Text): closed = one row ` <where>  ▸ info` (screen chip `▸ N screens` when `screens.length`); open = the where row with `▾ info`, then `· on screen` rows (current marked `▸`, clickable ones no marker; non-focusable rows dim, not clickable), then `· <label>  <value>` rows, one per detail.
- All strip rows `selectable: false`; `chrome` (never copied by a drag).
- Row budget: keep `(where ? 1 : 0)` accounting for the closed strip; when open, the strip takes `1 + rows` more — add to `besides` so the transcript shrinks, never overflows (`chatRoom`).
- Yield on a short panel: below `MIN_ROWS_TO_PIN` rows the strip does not draw (same rule as the pin).
- No strip when `head` is null or `where === ''`.

### 4. The plugin — `src/plugins/assistant.ts`
- New local state `const [headOpen, setHeadOpen] = useState(false)`; a new key action `headInfo` in the plugin's `keys` (default `'i'`), handled in the chat's input handler with `isKey(host.keys.headInfo, key)` after the fold keys and before text input (never while the field holds text or a modal is open); the hint names it through `host.keyCap('headInfo')`, never a literal `i`.
- Build the `head` prop:
  - `where` = `whereNote(...)` as today.
  - `screens` = `screenNow()` items mapped `{ label, focus }`; `current` = the one whose `focus.screen` was last opened by the chat (or whose label matches the canvas `chathead` currently selected — simplest: the plugin keeps `lastFocusedRef` set when a row is clicked; first row is current when none).
  - `details` = from the newest note rows of four prefixes (`model: `, `Project instructions: `, `now in `, `Conversation cleared.`) **plus** live fallbacks (`snap.model`, `snap.project`, `cwdNow()`).
- **Notes stop being transcript rows**: when building `messages` for `renderChatModal`, drop `role: 'note'` rows whose text starts with one of those four prefixes (a pure helper `headNotesOf(rows)` in `src/assistant/session-text.ts` returning `{ visible, details }`). The rows stay in the conversation, the journal and `/export`.
- **Navigation**: a click on a strip screen row calls `(host.services as { screens }).open(null, focus.screen, focus.params ?? {})` — the same door `ui_open` uses (`src/runtime/screens.ts`), so a deferred/refused open keeps its own words shown as a note/toast. A failure says its text through `showMessage` (toast), never a transcript row.
- **Click handling**: extend the chat's `mousedown`/`mouseup` branch: a click whose `y` lies in the strip's rect (compute from the viewport top minus strip rows, or from a rect the strip reports through a ref — pick one and keep it simple) toggles open when on the where row, or activates the row under the cursor when open.
- **subject**: stop passing `subject: contextTitle(screen)` (border shows `chatName` only; keep `subject` prop for the watch/pager paths).

### 5. Docs & tests
- `docs/usage.md`: a short paragraph under the chat's section — the head strip, `i`, what the rows do (focus a canvas, open a plugin screen).
- `docs/plugins.md`: the `focus` handle (Task 1).
- `scripts/ui-frames.ts`: a scenario per state — closed strip, open strip with two screens and details — pinned with `--expect` (`bun run ui:check`).
- Unit tests: `cleanItem` keeps/drops `focus`; `screenBlock` never carries it; `headNotesOf` splits notes into details and visible rows; `whereNote` unchanged.
- e2e: a chat with a canvas open shows the strip, `i` unfolds it, all labels appear, the note rows (`model: …`, `Project instructions: …`) are gone from the transcript but still drawn in the strip.

## Gates

`bun run typecheck` + touched test files per step; `bun run ui:check` for the frames; the full gate once, before the release commit (`Task 11`).
