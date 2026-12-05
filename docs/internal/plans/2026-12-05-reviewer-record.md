# The reviewer's verdict is a record, not a claim — design (2026-12-05)

The structural follow-up of `2026-12-04-promises-oracles-reviewers.md` (item 7's cheap
step landed: the `@reviewer` convention, the third claims clamp, the verdict as trusted
prose). This closes the hole that wave named: a model can name a `Verdict:` it never
saw, because the host parses nothing and routes nothing.

## Intent

A final answer that claims the task done is only allowed to name a verdict that exists
in the session record. The verdict is a fact the host parsed out of a delivered
subagent report — never prose the answer carries. Where no verdict exists, the host
routes one.

## Goals

- **Check the record first.** A claim-shaped final answer ("done", "fixed", "ready",
  "complete" about the task as a whole — the shape the third clamp names) is held
  before it is fixed as the answer. The host reads the record of delivered subagent
  reports for a reviewer verdict (a trailing `Verdict: approve` / `Verdict: needs
  fixes: …` line, parsed where the report is delivered — the `childResultText`
  channel, never the answer text). The claim is rewritten to name the verdict it
  stands on.
- **Route where the record is empty.** A session that already reviewed (an SDD-style
  run: subagents drove the work to `approve`) pays nothing — its record carries the
  verdict. A session with none gets exactly one reviewer turn (the `@reviewer`
  profile): the report lands in the conversation, its verdict is parsed into the
  record, and the claim names it.
- **A flag decides the seat.** `ai.*` (leashed — person-set through `config set`,
  never `config_set`): `off` (today's prompt-only clamp), `ask` (the y/n before
  routing), `on`.

## Non-goals

- No review where one already stands. A verdict in the record is the review: no
  second reviewer turn, no re-review after fixes.
- No repair loop. `needs fixes` is not a machine problem to iterate away.
- The verdict never stands in for receipts. Evidence stays mandatory; the verdict is
  a second seat beside it (the 2026-12-04 anti-goal, unchanged).
- The prompt clamps are not rewritten. The third clamp already teaches the shape; this
  wave makes it a fact.

## Anti-goals

- Prose trusted as fact: if the verdict cannot be parsed from a delivered report, it
  does not exist — the claim cannot name it.
- The person's seat taken by the machine: a `needs fixes` verdict ships in the answer
  named as it stands. Fixing, re-reviewing, believing — the person decides.
- An unbounded turn: routing costs exactly one reviewer turn; `ask` costs one y/n.

## Approaches (decided 2026-12-05)

1. **Check the record, else route (chosen).** The host verifies a verdict exists in
   the delivered-report record; routing happens only to fill an empty one. Costs an
   SDD-style run nothing (it reviewed already), gives a naked run the seat, and closes
   the hole on both paths because the verdict is parsed into the record at delivery.
2. **Always route a reviewer on a claim-shaped answer (rejected).** Simple, but every
   SDD run pays a second review for work already reviewed — the double cost that made
   structural routing look redundant next to the skills layer.
3. **Prompt-only clamp (rejected — the status quo).** Instructions need compliance;
   the hole is exactly that compliance is unauditable.

And for `needs fixes` once a verdict stands: **A — the answer names the verdict as it
stands** (chosen). B (a fix round plus a re-review) turns every claim-shaped answer
into an open-ended turn; C (loop to approve with a cap) prices unpredictably and takes
the person's seat. `approve` inside an SDD run already happens where it belongs — in
the work loop, before the final answer.

## The hows (decided)

1. **Where the verdict lives.** Parsed at the moment a subagent report is delivered
   (the same channel the 2026-12-04 constraints name), stored in the session record as
   an additive key — no version bump, a reader that knows no key ignores it. A
   delivery with no parseable `Verdict:` tail stores nothing.
2. **The interception seams** (from `2026-12-04-promises-oracles-reviewers.md`, "Left
   to the builder"): `agent.ts:1125` — the round with zero tool calls is where the
   answer is fixed; `conversation-turn.ts:735-743` — the `onLiveCommit` `isAnswer`
   path, before `runTurn`'s `finally` fixes `c.lastEnd` and `afterTurn` runs. The flag
   reaches the loop through `runTurn`'s `turnOpts` or the branch that runs the
   reviewer round.
3. **Fails loudly.** A claim-shaped final answer with no verdict behind it is bounced
   at the verdict, not at the person's keyboard: the message names the rule (name the
   verdict that stands behind the claim), exactly as a refused `todo` call names its
   rule.

## Left to the builder

- The flag's exact name under `ai.*`, its `ask` wording, and where the y/n rides (the
  existing confirm machinery).
- The claim pattern: the concrete matching for "done/fixed/ready/complete about the
  task as a whole" — conservative enough that a passing remark ("the build is done")
  is not a completion claim.
- The record key for stored verdicts (shape: verdict kind, its text, which report it
  came from) and whether the newest verdict wins or the claim names the one beside
  its own work.
- The routed reviewer turn's prompt text — paid from the 19/12-token budget margins;
  trim non-pinned prose first, never the pinned claims phrases — and whether the
  routed round carries the draft answer, the plan, or both as its checklist input.
- The bounce message wording, the rewritten claim's naming shape ("stands on the
  reviewer's verdict: …"), and the tests that pin them.

## What success looks like

A final answer that declares the task done names a verdict the record holds. An
SDD-style run that already reviewed changes not a word of its flow and pays not one
extra token. A naked run gets the seat exactly once. And when the record holds no
verdict and the routing refuses to hide that, the claim reads "claimed, not verified"
— the same two-shelf honesty the receipts wave gave to done-lists, now bound to a
checked fact.
