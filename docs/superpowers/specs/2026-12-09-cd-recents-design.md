# `/cd` completion offers the directories you visited

## Intent

`/cd`'s completion is a plain filesystem listing — the only memory of where the
shell has been is `cd -`, one step back. The person who works across a handful of
directories retypes them every time. Offer the recently visited directories among
the completion's variants. (Issue 161.)

## Goals

- Every place this session's shell has been is a completion candidate for `/cd`:
  the starting directory, `/cd` moves, `!`-commands' own `cd` moves and the model's —
  the list is where the sticky directory changes, whichever door moved it.
- Newest first, at most a dozen; a directory re-visited moves to the top (dedupe by
  real path).
- The typed word filters them the way it filters the listing: a path prefix
  (`~/Dev`, `/us`, `Do` against a `~`-form) or a basename prefix (`flow` for
  `~/…/flow-assist`). Recents sit ABOVE the filesystem entries; typing a full path
  completes exactly as it does now.
- A recent outside `shell.roots` is never offered — the roots rule stands at offer
  time (the moved check is by real path, as `completePath` does it).

## Non-goals

- `cd -` stays what it is: the brain's own one-step previous. The list is not its
  memory.
- No new history file on disk: the list rides the session file beside `shellCwd`.
- No cross-session or cross-project list; no offering recents to `run_command` or
  the model's `cd` tool — this is the person's completion.
- No new palette colours, no key changes.

## Constraints

- The shell's directory is the brain's (one `setCwd`/move path answers where it is);
  the list accumulates there and reaches the client with the conversation snapshot
  that already carries `shellCwd`.
- A tool-argument path stays hostile-input rules: recents are data offered as
  candidates, never commands; `~` is expanded, a value starting with `-` is never a
  path word (the completion writes text into the field — the parser still reads it).
- One session row stays one row: the offering list is the completion popup's own job.

## Approaches

**Where the list lives.** Server side, in the conversation's shell state, saved with
the session (chosen — every move funnels through one sticky-directory write, and the
session file already carries `shellCwd`; additive `recentCwd?: string[]`). Client-side
accumulation from the `now in …` notes would miss moves the client cannot see and
would not survive a restart. A new history file contradicts the non-goal.

**How a word matches a recent.** Path prefix after `~` expansion, or basename prefix
(chosen — covers `/cd ~/Dev`, `/cd Pro`, `/cd flow`). A fuzzy match would order
candidates unpredictably in a list people read to learn their own paths.

**Where recents meet the listing.** One merged `CompleteResult` from `completePath`
via a new `PathDeps.recent?: readonly string[]` (chosen — `chatComplete` stays thin,
and the unit tests pin the merge beside the listing's own rules). Folding recents
into `chatComplete` instead would put matching rules where the path spelling rules
are not.

## Decided how

- The conversation keeps `recentCwd: string[]` — newest first, real-path deduped,
  capped at `RECENT_CWD_MAX` (12), starting with the start directory; filled at the
  single place a move sticks (the brain's shell state), whatever door moved it.
- It rides the session state file as additive `recentCwd?: string[]` (parse skips a
  wrong shape; a missing field reads as `[]`), and the conversation snapshot carries
  it beside `shellCwd`.
- `completePath` takes `PathDeps.recent`, offers the matching recents before the
  listing entries (each DRAWN as its directory's own name — the popup cuts a long row
  from the right, where the tail that tells rows apart would die — and TAKEN as its
  `~`-shortened, escaped full path), drops the ones outside the roots and the ones the
  listing already shows for the same directory, and never grows past the cap.
- `chatComplete`'s `/cd` branch passes the snapshot's list (the `dirsOnly` path) —
  shell-mode's own completion (`~`-clean) keeps `recent` unset: only `/cd` offers them.

## Left to the builder

The e2e shape of "Tab shows the recents above the entries" (the popup is drawn by the
completion list; its rows are what a test can see).
