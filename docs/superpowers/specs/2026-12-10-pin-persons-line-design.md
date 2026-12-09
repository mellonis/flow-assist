# Design: the pin shows only `❯`

## Intent

The pin captions the rows on screen with the question whose answer they are
(#169). Reading "a question" as every `role === 'user'` first row pins an
authored `◆` result or a dim `hostAsk` as the person's own question, and
typed commands (`shell`), background jobs (`bg`), asks and notes neither pin nor
shield: an older question's words cover a command's own row and caption output
they do not answer. The person ruled: **the pin shows only `❯`** — the question
prompt face, which only the person's typed question and `hostAsk` wear — and
never anything else (issue #170).

## Goals

- The pin's candidates are picked by role, never by glyph — the person's typed
  question (`user`, un-authored, bold `❯ `) and `hostAsk` (its dim `❯ `). The
  `btw` aside's question draws `❯ ` and is not a candidate. An `authored`,
  `shell`, `bg`, `ask` or `note` first row never becomes the pin and is never
  folded into it with the `❯ ` mark on the person's ground.
- A question's caption ends where the person's NEXT topic begins: the start of
  a typed `❯` question, a `!`/`‼` command (`shell`), a `bg` job, or a `?` ask. Such
  a topic's rows are never captioned by the earlier question — the pin is silent
  there (nothing over wrong words), and no pin ever covers that topic's first row:
  it captions itself. A confirmed `view` command block is the topic's work and
  keeps the caption — the model's run the person confirmed, record lines
  included, folded or open.
- What stays inside a topic's span keeps its caption: answers (`ƒ`, `→`),
  `◆` deliveries (the work of the question under way), `✎` change titles,
  `·` notes.
- The pin's own behavior is otherwise untouched: one folded row, the same fold
  and cut, the same overlay geometry, `MIN_ROWS_TO_PIN`, the click semantics. A
  `hostAsk` pin keeps that row's dim face (a dim `❯ ` on the person's ground,
  quiet or not), so the pin's face always matches the row it names.
- New tests: the rule above (candidates, boundaries, silence) and the missing
  second direction of the click fix — after a scroll that takes the pin away, a
  click on where it was must not eat the row under it.

## Non-goals

- No pin for anything but `❯`: no `!`-command pin, no `◆` pin, no mirroring of
  markers (`view`/`bg`/`ask`/`note` stay silent over their rows).
- No settings, no keys, no second pin.
- The scroll anchoring (`anchorRow`, `scrollTo.pin`) is untouched, as is
  everything about what is sent, recorded or saved.

## Constraints

- The row vocabulary is the one the code already keeps: a "topic start" is the
  person's act family and nothing else — the line-starts the conversation treats
  as the person's side (`user` un-authored, `shell`, `bg`) and `ask` (its own
  exchange). A confirmed `view` command is the model's run the person confirmed —
  the work of the topic under way, no ground of its own. The scan, the
  `rows[view.top]` guard and the drawn face must read that vocabulary the same
  way — one notion, one reading.
- Paint only; comments and tests in English, present tense.

## Approaches

- **Chosen — only `❯`, silence over other topics (the person's pick).** The pin
  is what it looks like: a `❯ ` question. Questions fill it; every other topic
  ends the previous caption and is met with silence. Costs: over a long `shell`
  command's output there is no caption at all (absence over a wrong or foreign
  caption — the same trade the #169 design took when no question is above).
- Rejected — the pin mirrors the line it names (own marker and ground per kind:
  `! `, `◆ `, `? `). The most informative, but the pin stops being "the
  question" and every row kind grows pin artwork; the person chose `❯` only.
- Rejected — questions only as candidates, with no topic boundary (an older
  question keeps captioning a command's output): that is the reported bug.

## Decisions taken by the author

- The boundary set is the person's act family (`user`, `shell`, `bg`, `ask`); a
  confirmed `view` command is the model's run the person confirmed — the work of
  the topic under way.
- `hostAsk` (dim `❯ `, the host's request sent on the person's side) pins with
  its dim face — ruled by the person's "only `❯`" (its rows draw `❯`); easy to
  flip to "never" later.
- `note` and `✎` change titles do NOT end a caption: they add no topic of their
  own. `btw` asides keep their exchange; they are not pin candidates.

## What is left to the builder

The pin scan and guard near `lastUserKey`/`pinKey` in `src/views/modals.ts`, the
`rows[view.top]` readers that must agree with it (the click path included), the
tests in `src/__tests__/answer-anchor.e2e.test.ts` (its `pinWorld`), and the
spec/CHANGELOG lines. The pin's text folding keeps reading the message the row
stamps (`n`); a `hostAsk` fold is that message's text with the dim face.
