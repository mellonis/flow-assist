# The session picker opens on every project's sessions

## Intent

`/sessions` (Ctrl+S) opens on the current project's sessions, and a Tab takes you to
all of them. The session you are in is only said in its status cell (`this chat`), and
on a long grouped list that is easy to miss. Open on everything by default, and make
the row that is this chat's stand out. (Issue 162.)

## Goals

- The picker opens on every session, grouped by project — the current project's group
  first (as `pickerGroups` already keeps it), newest first inside a group.
- Tab flips to the current project's sessions and back; the hint keeps naming what Tab
  would show.
- The row that is this chat's (`lock === 'ours'`) is distinguished at a glance: its own
  ground, the person's own (`m.userBg`) with its own ink (`m.text`). The `this chat` text
  stays in the status cell as it is drawn today.

## Non-goals

- No change to what a status means, when a session is written, or which keys act
  (`⏎`, `^p`, `^x`, `^r`, `^n`, the filter).
- No new palette colours: `userBg` is an existing chat role.
- The cursor row keeps its look (`›`, bold accent title) — the mark must serve with the
  cursor anywhere on the list.

## Constraints

- A window that paints its own ground sets its own ink (chat-spec): the marked row sets
  `color: m.text` on the same box that carries the ground.
- One session stays one terminal line; the ground changes no layout, no widths.

## Approaches

**Where the default lives.** Flip `pickerStart`'s scope to `'all'` (chosen — one line;
the heading, the counter and the hint already branch on `scope === 'all'`, and Tab's
flip is symmetric). Or add a third scope to the cycle — needless: two views are what
people pick between.

**How the row is marked.** A ground of its own (chosen — this is how the chat marks
whose row it is; a coloured row is what the eye finds). A gutter glyph beside `›` —
cheap, but a `●` in a dense list is still hunting. A distinctly coloured title —
collides with the cursor's own bold accent title, so the two states could not be told
apart when they meet.

## Decided how

- `pickerStart` returns `scope: 'all'`; `pickerKey`'s Tab already flips both ways and
  resettles the cursor.
- `ListRow` takes an optional `style`, spread on its outer box in both branches (the
  hovered one too), and `sessionRow` passes `{ backgroundColor: m.userBg, color: m.text }`
  for `r.lock === 'ours'`.
- The heading (`… · all · N`), the `N of T` counter and the hint already read the scope;
  the empty lines stay — `No saved sessions yet.` is the default view's, and the
  project view's line naming Tab keeps its wording (Tab still shows all).
- Where the behavior is stated in words: `docs/usage.md` (The session picker) and the
  session-picker rule line in `AGENTS.md`, plus a CHANGELOG entry.

## Left to the builder

How the e2e pins the group headers and the marked row in a frame (ground colour is
theme data; the frame text is what a test can see).
