# Design: the pinned question follows the reading

## Intent

The chat pins one question above the conversation when that question's row is
scrolled out of view — the caption of what the reader is looking at, so they know
which question the text below belongs to. The pin now always shows the LAST
question: reading history leaves the newest question hanging over old text. The
pin should show the question that owns the visible rows.

## Goals

- The pin shows the newest question whose first row is above the viewport top.
  Scrolling up past a question flips the pin to the previous one at that boundary;
  scrolling back down flips it back.
- The pin keeps everything it does today: one row (a question typed over several
  lines is folded to one, whitespace and control characters folded, cut at the
  width with an ellipsis), painted over the box's top row so a click lands on the
  pin and not on the row under it, the person's own ground, and no pin when the
  question's own row is on screen or the conversation is too short to pin
  (`MIN_ROWS_TO_PIN` unchanged).

## Non-goals

- The scroll anchoring is untouched: `anchorRow`, "a block opened puts its first
  row under the pin", the eye-landing rules read the pin's row the same way.
- No settings, no keys, no second pin.
- Nothing changes about what is sent, recorded or saved — this is paint only.

## Constraints

- Which question is shown is decided from the rows the message carries (the row
  index of a message's first row in the content), the same facts the pin binds to
  today (`lastUserKey` in `src/views/modals.ts`).
- A changed pin must not shift what is read: it is an absolute overlay at the
  box's top row, independent of which message it shows.

## Approaches

- **Chosen — the question above the viewport.** The scan keeps the newest user
  message whose first row is above `view.top`; that is the pin. None above, no
  pin. One rule for both the streaming end (the question rols up over its answer)
  and history (the reader scrolls past question after question); the pin flips at
  a question's boundary, where the reader's own eyes move.
- Rejected — the newest question above, falling back to the FIRST question below
  when nothing is above (so the top of history still says what is coming). It
  reads wrong as a caption: a question about rows below the pin would caption rows
  above it. The case is small (the opening of a conversation) and honesty costs
  less than the caption's meaning.
- Rejected — keep the last question always (today's rule): that is the report.

## What is left to the builder

The scan and the two derived values (`pinned`, `stickyText`) in
`src/views/modals.ts`; the tests that pin the eye rules (`answer-anchor.e2e`,
`chat-modes.e2e`) keep their claims — the pin is one row either way — and a new
pin follows the questions as the reader scrolls.
