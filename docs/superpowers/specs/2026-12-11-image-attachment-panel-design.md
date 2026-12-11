# The attachment panel under the chat field — design

2026-12-11 · issue #172 · small change, short design

## Intent and why

What OpenCode does, and it is worth having here: when an image is added to a message, a
panel under the input names the files attached. In flow-assist the only trace of an
attachment is the token it leaves in the text — `[Image #N]`, a number to remember by.
The file's name (`ImageRef.name`) reaches nothing the person composes in; it appears
only later as a recall stub, which is the model's copy of the message. Backspace removes
a token; which file leaves with it is the same guess. The panel makes the names visible
and ties every row to the token it stands for, so removing one is unambiguous.

## Goals

- While the message being composed names at least one attachment, one line under the
  field names the files; it expands into one row per image.
- Every name carries its token number in the field's own spelling — the row and the
  `[Image #N]` in the text are one anchor (the number, in short form, is in the
  collapsed line too).
- Nothing to show — zero rows, nothing moves.

## Non-goals

- Thumbnails or previews: the chat never shows the image itself — one `▣` row per image
  is the rule.
- A picker, a drag target, or anything the model can open.
- Removing an attachment from the panel (a key, a click): a follow-up, not this change —
  it would be a second route to one action and a new binding. Removal stays the text
  (backspace on the token), and the numbers make which one to remove unambiguous.
- The images a queued message names: the queue line already heads its text.

## Constraints

- Names reach the screen over the brain's push: the snapshot carries token numbers only
  today. The wire addition is ADDITIVE (`imageBriefs` beside `images`) — an older daemon
  answering the socket keeps the chat working. No brief on the wire — no row; the panel
  never invents a name.
- The panel's height comes out of the transcript by the existing rules (`fieldStrip` /
  `besides` in `renderChatModal`), the plan giving way first.
- Every name passes `redactSecrets` before it is drawn — a file name is untrusted text,
  like the `where` note and the completion label.
- The toggle is a bound action; its hint is drawn through `host.keyCap('attachPanel')` —
  never a key symbol written by hand.
- Panel rows are chrome: `selectable: false`.

## Approaches

1. **One line under the field, expandable into rows (chosen)** — OpenCode's shape. One
   row in rest; the cost grows only for a multi-image message when the names are asked
   for.
2. **Rows under the field, always on.** Rejected: several rows of height on every
   multi-image compose, no fold; the narrow dock (#165) has none to spare.
3. **One summary line only.** Rejected: names cut on a narrow terminal — exactly where
   this bites, the guess returns.
4. **The name written into the token text**, `[Image #1 shot.png]`. Rejected: the token
   IS the sent text and the copied command — it bloats the message and what the model
   reads.
5. **A panel expanding over the transcript.** Rejected: an overlay covers the newest
   answer.

## Decisions

- Collapsed (one row): `▣ 2 — #1 shot.png, #2 error.png   ^t more` — `▣ ` and the `#n`
  anchors in the accent (the field's token colour), names as typed, the keycap suffix
  dim. Expanded: rows `▣ [Image #N] name · 1000×750`, the keycap `less` on the first row
  only; the size is dropped where the file has none.
- Ordering: token number ascending (attach order). A token named twice in the text lists
  once; a token with no brief in the snapshot is skipped.
- Cut: the keycap suffix goes first, then the size; what still overflows is cut from the
  tail of the last content span per grapheme cluster (`cutStep`/`cellWidth`) ending `…`.
  Every row fits the wrap; a row never wraps.
- The panel follows the tokens **in the field**: what is seen is what goes. A token
  deleted takes its row with it on the next draw.
- With a y/n or a question standing in the field's place the panel is not drawn, and the
  key claims nothing.
- The key: `attachPanel`, `ctrl+t`. The editor's own chords are taken (`ctrl+a/e/w/k/u/d`
  in flowtty's `editorReducer`) and so are the host's (`ctrl+s`, `ctrl+o`/`ctrl+r`,
  `ctrl+]`, `ctrl+\`, `ctrl+f`, `ctrl+i`'s image hint, the clipboard `ctrl+v`). The
  action is claimed only while the panel has rows — `ctrl+t` with nothing attached stays
  the person's key.

## To the builder

- `ImageBrief { n, name, width?, height? }` lives beside `ImageRef` in
  `src/assistant/images.ts`; `SnapData.imageBriefs` is additive, the same
  `IMAGE_TOKENS_MAX` window and order as `images`.
- The row builder is pure (`src/views/attach-panel.ts`) — tested without a frame; the
  frame tests render `renderChatModal` and the live behaviour rides
  `src/__tests__/images.e2e.test.ts`.
- Keys accessors: the screen reads the briefs beside `imageNumbers()`
  (`src/plugins/assistant.ts:585`); the row's keycap is `host.keyCap('attachPanel')`,
  as `forkKey` is drawn.
- No `HOST_API` bump: the panel is chat UI, the plugin contract is untouched. No
  version bump; the CHANGELOG's `## Unreleased` gets the entry at the key's task.
