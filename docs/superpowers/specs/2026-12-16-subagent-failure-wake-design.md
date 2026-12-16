# Subagent failure wake, resting listings, subtree accounting — design

Issue #180. The wave's rule, in one line: **no child sleeps or dies without its parent
learning why — and a failure makes the parent model act.**

## Intent and why

The PIUI-41 review session stacked three failures into one invisible outcome:

1. A subagent died with `the thinking ran away (24001 chars) before any answer was
   written`. The failure row reached the parent's chat as data, but no turn opened —
   the parent model learned of it by accident and could not act; the next launch of the
   same brief started a duplicate instead of resuming.
2. A model-stopped review agent had already started two grandchildren. `stopSubtree`
   paused the whole tree: the grandchildren died with one line for the whole tree, no
   per-child accounting, their partial work unsurfaced.
3. `/subagent list` showed six rows where four children had already delivered their
   reports — every resting child cluttered the listing and pushed the model to ask the
   person what was going on.

## Goals

1. A failed child's end opens a follow-up turn for the parent model, carrying the
   failure words and the resume route.
2. `stopSubtree` journals one line per stopped descendant, each addressable in
   `endedChildren`.
3. Resting children collapse in every listing; the person and the model both get a
   count and an explicit way to show them.
4. `start` refuses a label held by a live failed-not-closed child, pointing at it;
   `tell` resumes that child in place.

## Non-goals

- A child the PERSON stopped stays quiet — they just stopped it and asked for no more.
- A subtree the MODEL stopped wakes nobody: the model is the actor; it gets journal
  rows, not a turn.
- `MAX_WAKES` stays shell-only; failure wakes do not feed it.
- The parent's own failed turn still does not self-resume — a failure wake carries only
  a CHILD's failure, never the parent's.
- No new inbox item kind, no wire or session-shape change, no new config key.

## Anti-goals (what would make this a failure even if it works)

- A failure storm opening one turn per child: landings batch — one turn per batch.
- A wake reaching a parked, closed or headless conversation.
- Resting children losing reach by LABEL from `stop`/`tell`/`close` (number-reach of a
  hidden row is acceptable — it was hidden deliberately).
- A quiet (person-stopped) row starting a turn because it shares a landing with a
  failure.

## Constraints

- `ai.backgroundFollowUp` stays the master knob: a person who turned follow-up off
  keeps getting rows, their choice.
- The existing holds keep holding: `inboxHeld` (a pending y/n or question), a
  person-spawned subagent's mid-turn hold, a parked session's rows-only landing.
- `docs/internal/agents/ask-children-spec.md` updates in the same commit as the code;
  the `subagent` tool description gains the failure-wake sentence (the model is told
  the contract, not a kinder one).

## Approaches considered

- **A — failures ride the answer path (picked).** A failed child result is exempt from
  the turn-end rows-only landing: it opens the follow-up turn exactly as an answer
  would, governed by `ai.backgroundFollowUp`. The resume hint rides the delivered text.
  No new surface: same inbox kind, same frame, same knob.
- **B — a dedicated failure wake.** A new inbox kind `failure` with its own
  `<child-failed>` frame and its own knob (`ai.failureFollowUp` or always-on). Rejected:
  a second door to the same place — new item kind, schema key, spec section and tests
  for what A gets almost free. Revisit only if "a failure wakes even with follow-up
  off" becomes a principle.
- **C — minimal un-eating.** Only fix the rows-only gap in the turn-end else branch.
  Rejected: leaves the resume hint, the explicit no-silent-death rule and the
  restart-first guarantees undone; the same incident recurs with a smaller footnote.

## The how, as decided

### 1. Failure → wake turn (issue ask 2)

Today a child's result reaches the parent through `handTo` (`conversation.ts`) →
`deliver({ kind: 'result', quiet: outcome === 'stopped' })` → `takeInbox()`. The gap:
the turn-end else branch (`:2578`) lands the inbox rows-only after a failed/stopped/
limit turn — a rule written for the parent's own failure, which eats a child's failure
arriving at the same boundary.

- **Scope of the exemption (ruling):** the turn-end else branch takes `'turn'` over
  `'rows'` ONLY when the parent's own turn ended `failed` (not stopped, not
  `atLimit`) and a non-quiet `kind: 'result'` item with `outcome: 'failed'` waits.
  A stopped turn keeps rows-only — the person just stopped the work and asked for no
  more; an `atLimit` turn keeps rows-only — the limit's `⏎ continue` is the person's
  route and the bound stays theirs; a child's own turn end (`afterAnswer`,
  `ok ? 'turn' : 'rows'`) keeps today's shape — a child never self-resumes on its
  own failure, and a grandchild's failure surfaces when its parent is woken (the
  parent's own failure already reached the session model, which can `tell` it);
  `registry.park` stays rows-only (a parked conversation wakes for nothing).
- `handTo` marks the delivered item with the child's `outcome` (an optional field on
  the existing `InboxItem` — the only shape change, host-internal). The mark rides with
  the item so `takeInbox` never re-derives it from the text.
- The wake words: `childResultText` for a failed outcome appends one line naming the
  resume route by LABEL (the ops and commands take a label; ambiguity is already
  refused): `tell <label> continue — the child sleeps with its history; close <label>
  ends it`. A thinking runaway needs no special line: the failure text already names
  it, the child's history is closed with `loopTurn` and kept, and the wake's route
  (`tell … continue` with a shortened brief) is the resume.
- The landing stays one turn per batch (`landInbox(keepLast)` + `send` as for answers).

### 2. Subtree pause reports every child it stops (issue ask 4)

**Ruling (from the core rule «stop pauses… every node sleeps with what it had said,
addressable»):** a paused descendant keeps today's pause semantics — it stays a live
sleeping node of its own parent, addressable by label, its queue kept for the next
wake. It is NOT released into `endedChildren` (a release would unaddress it, drop it
from the saved session and orphan the object). The wave's addition is the
ACCOUNTING: every descendant that held a run state (working OR delayed/skipped)
leaves, on the OWNER conversation's journal, one line —
`<grandchild> stopped with <parent> — partial kept: N chars` (no partial clause when
none) — and its own sub-journal end row as today. The model reaches a lost
grandchild through its parent (`tell <parent-label> continue`), whose wake resumes
the subtree's work; a grandchild whose parent closed is `stopChildren`'s today
behavior, unchanged (a close is an end, not a pause).

### 3. The listing hides resting children (issue ask 1)

Resting = an idle child whose LAST run ended `answer` — the delivery of the result to
the owner's chat IS the news channel (the incident's "four had already delivered their
reports" names exactly this fact), so a pending-read badge is not the predicate. The
code's `answered` field (`answerPending`, later-turns only) keeps its badge meaning
wherever shown; the listing reads a dedicated `resting` fact recorded by the run
postludes. A failed child (last turn end failed — see §4) is never resting.

- `subagentListing(running, ended, now, opts?: { all?: boolean })`: default collapses
  resting rows into one line — `◦ N children resting — list all to show them` — and
  shows working / waiting / asks / delayed / idle-unread plus the ended rows as today.
  `all: true` draws every row.
- `/subagent list all` — `parseSubagentLine` gains the `all` argument for `list`; bare
  `/subagent` (the common glance) collapses.
- The model's `op: 'list'` sends the collapsed default plus the count. **Ruling:** the
  model gets NO expand argument — the collapsed line never names a route the model
  cannot take; it states the reach that survives: `◦ N children resting (tell and
  close still reach them by label)`. The PERSON's line names `list all`.
- The work panel (J) maps `TreeNode`s into `WorkSub` rows: same collapse, an `a` key
  toggles show-resting within the panel (keyActions vocabulary; the hint row names it).
  `agentsPanelRows` serves the J panel and `/status` alike — one collapse for both
  surfaces, the toggle among the panel's keys. **Ruling:** a hidden resting row's
  row-anchored acts (stop, watch) wait until shown — the hide is deliberate; the
  label routes of `/subagent` still reach it.
- Numbering counts LISTED rows only: a hidden resting child is reachable by label, not
  by number, until shown.

### 4. Wake-first, restart-second (issue ask 3)

**Ruling on the failed predicate:** `failed` = the child's LAST turn end was failed —
a flag set when a run ends `failed` and the child stays, cleared when a later turn
answers (the resume answered; the label frees), set again by a later failure. The
first-turn case is covered (a failed first run sets it). A `close` removes the child;
nothing sticky survives it.

- `start` with a label held by a live failed-not-closed child refuses instead of
  suffixing: `«<label>» holds a failed child — tell <target> continue to resume, or
  close it first`. The refusal names the target the way the listing shows it. The
  `uniqueLabel` suffixing stays for every other collision (a sleeping-but-answered or
  working child of the same label keeps today's behavior), and the refusal LIFTS once
  a resume answers.
- `close` on a failed child ends it as today; **Ruling:** the close's own result text
  carries what the child last said — one line (`<label> closed — last said: …`) in the
  op's return to the model and in the person's toast alike, failed children only, only
  when anything exists; the journal end line and the inbox stay as today. A subtree
  CLOSE's descendants are cleared by `stopChildren` as today — a close is an end, not
  a pause; goal 2's accounting covers pauses.

### 5. Spec, docs, tool description

- `ask-children-spec.md`: the failure-wake clause (the item exemption, the holds that
  still apply, the batch rule), the listing filter, the start refusal.
- The `subagent` tool's description: a failure opens the parent's turn with the resume
  route; `list` shows live unrest children and a resting count.
- `CHANGELOG.md` under `## Unreleased`.

## What's left to the builder

- The `InboxItem` field name for the child outcome (suggestion: `childOutcome`, set
  only for `kind: 'result'`).
- Whether the failed child's row in `op: 'list'` carries a `(failed)` state word
  beside `sleeping` — suggested yes, one word.
- Test placement: conversation-level tests for the wake turn and the holds,
  `subagent-command` tests for the listing and the refusal, one e2e for the wake turn
  reaching the model's history. Prove each new test fails on the pre-fix behavior.
- The work panel's `a` binding and its hint-row wording.
