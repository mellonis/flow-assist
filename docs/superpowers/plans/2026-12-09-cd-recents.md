# `/cd` recents in the completion — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/cd`'s completion offers the directories this session's shell has visited,
newest first, above the filesystem entries.

**Architecture:** The list accumulates in `ShellState` at the one place a move sticks
(`createShellState`'s `setCwd` in `src/assistant/shell.ts`), rides the session file as
additive `recentCwd?: string[]` (`conversation-session.ts` builds/restores it beside
`shellCwd`), reaches the client with the conversation snapshot that already carries
`shellCwd`, and flows into `completePath` through a new `PathDeps.recent` — consumed
only by `chatComplete`'s `/cd` branch.

**Tech Stack:** TypeScript 7 (strict, NodeNext), `bun test`; no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-09-cd-recents-design.md`

## Global Constraints

- `RECENT_CWD_MAX` is 12; newest first; a re-visited directory moves to the top
  (dedupe by real path).
- A recent outside `shell.roots` is never offered — checked by real path at offer
  time (`allowed(realOf(abs), roots)`, `roots: []` — anywhere).
- `cd -` keeps its own one-step previous; only `/cd`'s completion offers recents (the
  bang path and shell mode keep `recent` unset).
- The session state gets one additive field `recentCwd?: string[]`; `version` stays 1;
  a wrong shape parses as `[]`.
- No new history file, no new palette colours, no key changes.

## Review Focus

- A path with spaces: the offered candidate is escaped the way the field spells one
  (`a\ b`), and `cdChatTarget`'s unescape round-trips it to the real directory.
- A recent whose directory has gone (or left the roots since) — the roots check drops
  it from the offer; a deleted-but-allowed recent is still offered (no stat per
  keystroke, the listing's own trade) and `/cd` refuses it in its own words.
- `/cd ` with an empty word shows every recent above the entries, newest first, with
  no duplicates of what the listing already offers under that word.
- A session file written by an older host (no `recentCwd`) loads and saves as today —
  empty list, no garbage, `cd -` unaffected.
- The plain `/cd` bare and `/cd -` paths record their effective directories like any
  move (the start directory is the list's first entry).

---

### Task 1: The list lives with the shell and rides the session

**Files:**
- Modify: `src/assistant/shell.ts` (`ShellState`, `createShellState` at :186)
- Modify: `src/assistant/conversation-session.ts:202` (build) and `:547` (restore)
- Modify: `src/assistant/sessions.ts:146` (`SessionState`), `:551` (parse)
- Modify: `src/server/protocol.ts` (`EngineState`, the draw snapshot beside `shellCwd`)
- Modify: `src/server/local.ts:1206` and `:1770` (the two `shellCwd` fills)

**Interfaces:**
- Consumes: `createShellState(config, initial?, onSet?, start?)`, `c.shell.saved()/cwd()`.
- Produces:
  - `RECENT_CWD_MAX = 12` exported from `src/assistant/shell.ts`.
  - `ShellState.recents(): string[]` — newest first, real-path deduped, ≤ 12,
    starting with the start directory; every `setCwd` (including `null` — the default)
    records the EFFECTIVE directory it leaves the shell in.
  - `createShellState(config, initial?, onSet?, start?, recent: readonly string[] = [])`
    — restored list seeded before the moves of this run.
  - `SessionState.recentCwd?: string[]`; the state build writes `recentCwd: c.shell.recents()`;
    the restore passes it back; parse keeps only strings, `[]` when absent.
  - Both `shellCwd`-carrying wire shapes gain `recentCwd` (`string[]` on `EngineState`,
    `recentCwd?: string[]` on the draw snapshot).

- [ ] **Step 1: Write the failing tests** in `src/assistant/__tests__/shell.test.ts`:
  `createShellState` yields `[start]` on a fresh state; `setCwd` to three distinct
  directories yields newest first; a revisit moves its entry to the front; two spellings
  of one directory (`/x/y`, `/x/y/`) count once (real-path dedupe); a thirteenth move
  keeps twelve; `setCwd(null)` (bare `/cd`) records the start directory at the front
  (deduped); a restored `recent` goes on as the list was. In
  `src/assistant/__tests__/conversation-session.test.ts`: the state build round-trips
  `recentCwd` through save and restore (a moved conversation keeps its list; a state
  without the field restores an empty one).
- [ ] **Step 2: Run them to verify they fail**

Run: `bun test src/assistant/__tests__/shell.test.ts src/assistant/__tests__/conversation-session.test.ts`
Expected: FAIL — `recents is not a function`, `s.recentCwd` undefined.

- [ ] **Step 3: Implement** — `recents` in `ShellState` (an array kept inside
  `createShellState`, updated in the `setCwd` closure with `effective()` after the set:
  `realOf` dedupe, unshift, `slice(0, RECENT_CWD_MAX)`); the `recent` parameter seeds it;
  `conversation-session.ts` writes `recentCwd: c.shell.recents()` and restores through
  the parameter; `sessions.ts` adds the field beside `shellCwd` (parse tolerant like
  `tools`); the two wire shapes and their fills pass the list through.
- [ ] **Step 4: Run the tests and the touched neighbours**

Run: `bun test src/assistant/__tests__/shell.test.ts src/assistant/__tests__/conversation-session.test.ts src/assistant/__tests__/sessions.test.ts src/server/__tests__/local.test.ts`
Expected: PASS (the whole files).

- [ ] **Step 5: Commit**

```bash
git add src/assistant/shell.ts src/assistant/conversation-session.ts src/assistant/sessions.ts src/server/protocol.ts src/server/local.ts
git commit -m "the shell remembers where it has been this session"
```

### Task 2: `/cd`'s completion offers them

**Files:**
- Modify: `src/config/fieldcomplete.ts` (`PathDeps`, `completePath`)
- Modify: `src/plugins/assistant.ts:1537` (`chatComplete`'s `/cd` branch)
- Test: `src/config/__tests__/fieldcomplete.test.ts`
- Test: `src/__tests__/field-completion.e2e.test.ts`

**Interfaces:**
- Consumes: `ShellState.recents()` through the draw snapshot's `recentCwd`.
- Produces: `PathDeps.recent?: readonly string[]` — `completePath` offers the matching
  recents BEFORE the listing entries, each drawn as its `~`-shortened absolute path
  with names escaped as the field spells them; matching is path prefix on the `~`-form
  or basename prefix; the roots rule drops what is outside; the listing's own
  candidates win a same-string duplicate; the recents' share never exceeds
  `RECENT_CWD_MAX`.

- [ ] **Step 1: Write the failing tests** in `fieldcomplete.test.ts`:
  (`recent: ['/home/u/Developer/flow-assist', '/home/u/notes']`, word `''`) → those two
  candidates first, each `~/…`, followed by the listing's; word `flow` matches the
  basename rule; word `~/De` matches the path-prefix rule with the `~`-form; a recent
  under a directory with a space offers `~/a\ b` escaped and round-trips through the
  field's unescape; a recent whose
  candidate string equals a listing entry's is offered once; a recent outside `roots` is
  not offered; a recent past the cap is not offered. In
  `field-completion.e2e.test.ts`: after a real `/cd` move in the app, `/cd ` + Tab shows
  the moved-to directory above the entries, and shell mode's own completion shows no
  recents.
- [ ] **Step 2: Run them to verify they fail**

Run: `bun test src/config/__tests__/fieldcomplete.test.ts src/__tests__/field-completion.e2e.test.ts`
Expected: FAIL — no `recent` in `PathDeps`; the popup lists only entries.

- [ ] **Step 3: Implement** — the merge in `completePath` (a `recentCandidates(word, deps)`
  beside it: `~`-form via `deps.home ?? os.homedir()`, `escapeName` on the path's own
  spaces, the two prefix rules, `allowed(realOf(abs), deps.roots)`, dedupe against the
  listing's candidates, cap); `chatComplete` passes
  `recent: client.draw(convId()).recentCwd ?? []` in the `dirsOnly` branch only.
- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test src/config/__tests__/fieldcomplete.test.ts src/__tests__/field-completion.e2e.test.ts`
Expected: PASS (the whole files).

- [ ] **Step 5: Commit**

```bash
git add src/config/fieldcomplete.ts src/plugins/assistant.ts src/config/__tests__/fieldcomplete.test.ts src/__tests__/field-completion.e2e.test.ts
git commit -m "/cd's completion offers the directories this session has been in"
```

### Task 3: The words and the end gate

**Files:**
- Modify: `docs/usage.md` — Completion (one line: `/cd`'s recents) and
  `Moving the directory: cd and /cd`
- Modify: `docs/internal/agents/sessions-journal-spec.md` — the state file's field list
  (`recentCwd` beside `shellCwd`)
- Modify: `AGENTS.md` — the "Sessions survive a restart" field enumeration
- Modify: `CHANGELOG.md` — one entry under Unreleased

- [ ] **Step 1: Rewrite the places' wording** to the behavior the code now has;
  no new behavior promised.
- [ ] **Step 2: The end gate**

Run: `bun run typecheck && bun test ./src ./scripts ./packages`
Expected: the suite at its master baseline (the one pre-existing
`plugin-chat-command.e2e` failure of issue 156 allowed), nothing new red.

- [ ] **Step 3: Commit**

```bash
git add docs/usage.md docs/internal/agents/sessions-journal-spec.md AGENTS.md CHANGELOG.md
git commit -m "docs: /cd remembers the directories you visited"
```
