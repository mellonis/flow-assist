# The work strip and the watched child

Date: 2026-12-24
Size: medium — one screen area (the bottom strip), the watch view, and the
session-switch view restore; host and web.
Decided by the person on 2026-12-24 (the questions are theirs, the answers in
brackets): ↑ closes the strip always [1A]; the watch's timer and words follow
the main screen's [fixed]; the watched rows fold on a click [3]; the strip is a
sheet inside the chat's own frame, height by content, a dim rule under the
tabs, the field's ground [4A + C]; the strip stays while a child is watched,
opencode's behaviour (up/down pick, ⏎ opens, Esc/↑ at top back) [5A]; switching
sessions keeps the place read or left [6]; web carries the same [7].

## Intent and why

The work strip (the `↓` door: the session's subagents and background shells)
was a second framed window laid over the chat's bottom rows. A person watching
a subagent had five complaints: ↑ did not close a one-row strip; the watch's
timers froze until a key was pressed; the mouse did nothing in the watched
rows; the strip had a frame of its own; picking a child closed the strip so
another could not be picked without closing the one chosen. Two more came
along: the watch's state line (`⚙ Sketching`) had neither the main screen's
shimmer nor its ellipsis, and a session switched to sometimes opened at its
start or middle instead of the place it was left at.

## Goals

- **G1 — the strip is a part of the chat, not a second frame.** A panel with
  `look: 'bottom'` is drawn inside the chat's own box, in the place of the
  field strip (the field is not drawn while the strip holds the keys): one
  row of tabs (`Subagents (n)  Shells (m)`), one dim rule `─` under them, the
  list rows, one hint row. Its height follows its content — tabs + rule +
  rows + hint — capped so the whole strip is at most `STRIP_ROWS` (12) rows;
  a chat box shorter than that gives the strip its whole height, the list
  window shrinking first, the tab row and the rule going before the list
  falls under two rows. The ground is `chat.fieldBg` (the field's own
  ground); the text keeps the chat palette. No `border`, no `borderTitle`,
  no absolute overlay. A window panel (`look` absent or `'window'`), the
  stop question, a pending y/n or question keep their behaviour.
- **G2 — ↑ closes the strip, a row is not needed.** A strip that says
  `upAtTopCloses` closes on ↑ from its first row whatever the list holds —
  one row included. The hint says `↑ close` on the first row and `↑↓ pick`
  elsewhere (the `↑ close` token is drawn for a one-row list too; a list
  whose rows are zero keeps no pick token).
- **G3 — the strip stays while a child is watched.** Choosing a subagent row
  (`⏎`) starts the watch and leaves the strip up — the picker is no longer
  one-shot for a subagent or a shell. While the strip is up it owns its keys
  ahead of the watch: ↑/↓ move its cursor, `⏎` opens the row under it (another
  child: the watch switches to it; the child already watched: nothing
  happens; a shell: its pager opens and the watch ends, as today), ←/→ switch
  tabs, `ctrl+d` asks to stop the row. `Esc`, and ↑ on the first row, leave
  the watch — back to the session — and close the strip; in the session
  itself they only close the strip. A key the strip does not declare (the
  watch's own: `details`, `end`, `x`, a child's `y`/`n`, the stop question's
  `y`/`n`) still reaches the watch and the session beneath the strip. With
  the strip closed the watch keeps its keys as they are.
- **G4 — the watch ticks while its node lives and speaks the main screen's
  words.** While a watch shows a node that has not ended, the chat re-renders
  every 600 ms (`host.notify`), so the watched rows' seconds and the state
  line move without a key; the tick stops when the watch ends, when the
  watched node ends, and on unmount. A working node's state line draws its
  state through `Shimmer` (the same pulse as the main status line's tool
  label) and the state word ends with `…` when it does not already end with
  one (a tool label's `⚙ read_file(a.ts)…` already does); a request standing
  in its place, an ended node's `ended: …` and the stop question keep their
  plain warn or dim face.
- **G5 — a click folds a watched row.** The watched list reports its rect and
  scroll position (as the conversation's list does); a click on a row that
  carries a `fold` toggles it in the watch's own folds (`toggleFold`, the
  chat's rule: a block opens where it is, a click on its first row puts that
  row at the top under the pinned question), and a drag still copies and
  never folds. A hovered fold line underlines as in the conversation.
- **G6 — a session switched to keeps its place.** The session's view (folds,
  notes mode, place in the list, caret, diff view) comes back for the session
  by its own id whether the brain took it back live or read it from its file:
  the conversation list is mounted fresh for the session that comes on screen
  (no offset, follow flag or measured height of the session left), the place
  remembered when the session was left is applied once its rows are drawn
  (an anchor row, `rowAnchor`/`anchorRow`), and a session left at its end
  opens at its end and follows what arrives. A session never seen or left at
  its start opens folded, on the config's notes mode, at its end.
- **G7 — web carries the same.** The web client draws the same strip inside
  its chat column (tabs, rule, rows, hint, content height, the field ground),
  closes it on ↑ and Esc, keeps it while watching, and has a watch view with
  the same keys, the same 600 ms tick while a node works, the same working
  state line and click-folding rows; switching sessions restores the same
  place (folds, notes, list place, caret). The web's own gaps beside the host
  met while doing this are fixed in the same round.
- **G8 — the strip shows work, not the quiet rows.** A subagent row that is not
  active — `sleeping`, `answered` — and a shell row that has ended (`exited`,
  `killed`) are hidden from the strip by default; the tab counter says how many
  are hidden (`Subagents (2)  Shells (1)` counts the shown ones, a `+N` says the
  hidden), and `a` shows every row (the key `/status` already uses for its
  resting rows). While any is hidden, a row that waits on the person (`? waiting
  for you`, a y/n) is never hidden. Same in web.

## Non-goals

- A wire change: `ChildDraw` and `tree` already cross the wire; the host's
  screen reads what the push carries.
- The strip's click on a row: it still puts the cursor there and does not
  open the row.
- The session picker's or the log's look: only a `look: 'bottom'` panel draws
  inside the chat box.
- The model's view (tools, prompts, inbox) and the brain's state machine.

## Facts the plan relies on

- `src/assistant/command-panel.ts`: `upAtTopCloses` closes only when
  `rows.length > 1` (`panelKey`); `PanelSpec.tabs`, `PanelKeyDef.reset`.
- `src/views/modals.ts`: `renderCommandPanel` (strip look: absolute overlay,
  `border: 'round'`, `STRIP_ROWS = 12`, `tabRow`), `renderChatModal` composes
  the strip beside the chat for `look: 'bottom'`; the chat's field strip sits
  under `backgroundColor: m.fieldBg`; the watch list is a `ScrollList<ChatRow>`
  in the chat column with `anchor: 'bottom'`, `chatRowRenderer`; the watch
  state row is a plain `Text` with `wrap: 'truncate'`; `ChatMessages` holds the
  scroll state (metrics, view, following, wanted) and reports its viewport
  through `onViewport`; `rowAnchor`/`anchorRow` convert a place to and from
  rows.
- `src/plugins/assistant.ts`: the chat component — `openWork` (PanelSpec,
  `openKey` calls `setPanel(null)` after `startWatch`/`openJobView`), the key
  handler (`if (focused && watchRef.current)` before `if (panelRef.current)`),
  `watchView` (rows from `ChildDraw`, `state: watchState(...)`), the ticker
  `startTicker`/`tickRef` (120 ms, busy only), `mouse()` (returns false while
  a watch is up), `leave`/`adopt`/`openSession`/`applySessionView`/`restoreView`
  (view memory by session id, `of` passed only for `takenBack`), `viewMemory`
  (`ViewMemory`, `KEEP_VIEWS`), `startWatch`/`endWatch`/`openJobView`.
- `src/views/modals.ts` `ChatMessages` is mounted in the chat column without a
  key; its `ScrollBox` anchors at the bottom (`anchor: 'bottom'`).
- The web (`flow-assist-web`): `web/src/ui/App.tsx` (Transcript keyed by the
  selected session, JobsStrip for shells, tree from ConversationInfo),
  `web/src/ui/Transcript.tsx` (clickable folds, follow via `follow.ts`),
  `web/src/clock.ts` (600 ms `chatClock.watch`), wire types carry `ChildDraw`
  and `tree`.
