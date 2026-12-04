# Promises, oracles, reviewers — design (2026-12-04)

Issue: the leftovers of the "completion claims outrun verification" issue (#140, items 4, 6, 7) — the family the claims-receipts wave (2026-12-03) explicitly left to its own designs.

## Intent

The claims-receipts wave made every claim carry a receipt. Three structural gaps around that remain, one per audience the failing session never reached: the **source** (a design promise can vanish from the plan with no trace), the **machine** (UI promises have no executable check — the person's keyboard was the only one), and a **second pair of eyes** (the failing session had zero outside looks across its whole cycle). This wave closes each with the cheapest structural fix the issue names.

## Goals

1. **A plan item answers to a source.** Every `todo add`/`set`/`update` entry **names** the design line it implements — a short reference, or the explicit marker `<no source>` ("not from the design"). A silent default is not allowed: a call that leaves `source` out is refused, so no rewrite can quietly erase a link. A dropped or deleted item's source becomes an **unassigned promise** when no other live item still carries that source: a visible line in the plan block — the model's `planBlock` and the drawn `▾ plan` — until an item claims that source again or the promise is closed by a recorded decision. The unassigned list rides compaction the way goals do (its own handoff lane, and session state beside the plan).
2. **The UI driver gets a verdict.** `scripts/ui-frames.ts` scenarios declare expectations on named checkpoints — strings present (and optionally absent) on the frame at that checkpoint. A `--expect` mode runs the scenarios and exits non-zero on the first family of misses: `0` all held, `1` an expectation missed, `2` unknown scenario (as today). This wave seeds expectations across the existing checkpoints as a **regression set**, and a UI claim in the model's copy names the scenario that shows it.
3. **A completion claim has a seat for an independent look.** An `@reviewer` agent-file convention: a named agent profile whose prompt is "check the work against the design" and whose report ends in a verdict line (`Verdict: approve` / `Verdict: needs fixes: …`). A prompt rule — the third claims clamp — says an ensemble completion claim in the final answer ("done", "ready", "fixed", "complete" about the task as a whole) names the review verdict it stands on; with none, the wording goes to the honest shelf ("claimed, not verified") or names what remains.

## Non-goals

- **Structural reviewer routing** (a claim-shaped final answer forced through a reviewer turn) — the follow-up issue. Its seams and flag sit in "Left to the builder" below so the follow-up does not re-recon.
- Host-side parsing or enforcement of `Verdict:` lines — the cheap step is a convention plus copy; enforcement is the structural step's.
- Expectations on events or full frames in `ui-frames.ts` — strings on the frame only; a scenario's own size is where its strings are checked.
- Seeding the promise inventory by reading a design document — the model names sources as it plans; a design line it never names at all is the reviewer seat's target (item 7's whole point: a review driven by the design as checklist).
- Re-running named checks on resume (`/verify`) — unchanged non-goal from the claims-receipts design.

## Anti-goals

- **Prompt growth slipping past the context budget.** The tests pin `base < WINDOW*0.8` (`queue-mid-turn.rig`) and `base < WINDOW*0.4` (`auto-compact.e2e`), and the last wave's copy went 38 and 2 tokens over before it was trimmed. Every task here that adds wording to the base (the directive, the `todo` schema, `planBlock`) either stays within the budget with the tests green or compensates with trims elsewhere in the base copy — the tests are the gate, never the thing weakened.
- A promise inventory that reads as punishment. An unassigned promise is honest visible work — like the `Claims` lane, legal and honorable — and a promise closed by a recorded decision ("dropped: superseded by …") is a success, not a confession.
- A reviewer verdict standing in for receipts. Evidence stays mandatory; the verdict is a second seat beside it, never a substitute.
- Full-frame snapshots as expectations: frames shake with width and styles; a check is a meaningful string at the checkpoint.

## Constraints

- Specs, plans and code comments in English; a behavior change gets a `CHANGELOG.md` entry and any documented contract is updated in the same commit (root `AGENTS.md`). The `todo` contract lives in `docs/internal/agents/sessions-journal-spec.md` and is echoed in the root `AGENTS.md` — the `source` and promise additions update both in the same commit as the code.
- **Session state is additive-keyed**: `version` stays 1 and a reader that knows no key ignores it (`sessions.ts:87-89`). `TodoItem.source` and the `promises` list follow the `evidence` precedent: optional keys, normalized in `Plan.load`/`loadSession`, no version bump.
- A subagent's report reaches the parent as text, delivered by `childResultText` — the parent's `subagent` call with that recorded result is the receipt (the claims-receipts constraint). A review verdict rides exactly this channel: the delivered report's trailing `Verdict:` line.
- `scripts/ui-frames.ts` stays an eyes tool by default — assertions only under `--expect`. The test suite does not run it (nothing wires scripts into `bun test`), so its exit code is its interface.

## The hows (decided)

### Item 4 — the source link and the unassigned promise inventory

1. **Source reference, named everywhere.** Every `todo` entry that creates or changes an item names its `source`: `add` entries are `{ text, source }` objects and `set`/`update` entries carry `source` — the design line, or the explicit marker `<no source>`. A call that leaves `source` out of an entry is **refused** (the house style: the whole call refused, the plan untouched, the message naming the rule), so "not from the design" is always a statement, never a default. A plain-string `add` entry is refused on the same rule. `source` is a short free-text reference (clamped short — the issue: "keep the reference short"). Stored as `TodoItem.source?`, kept by `snapshot`/`load` like `evidence`. `todo list` echoes each item's `source`, so a rewrite can always restate what is stored.
2. **What becomes an unassigned promise.** An item that carried a `source` and left the plan without being done — `remove`, `clear`, or a `set` that omits its text — leaves its source in the **promise inventory** when no other live item still carries it (`Session.promises?`: `{ source, text }[]`, text = the item's last text). A done item's source leaves the world closed, not unassigned: the claim closed with its evidence. The turn-end reset fires only on an all-done plan and so drops nothing into the inventory.
3. **What claims or closes a promise.** An item added (or updated) with a source already in the inventory **claims** it — the promise leaves the inventory and belongs to the plan again. An item moved to `<no source>` while its old source is unclaimed returns that source to the inventory: the design line is again carried by no task. A promise is **closed by an explicit decision**: a `todo` action that names the promise and a short reason; the record keeps `source`, the reason, and exits the visible inventory (kept in session state as the audit trail of the decision). "A design change is fine — as a recorded decision, not silence."
4. **Where the inventory is visible.** The model's block (`planBlock`, `system-prompt.ts`) gains one line per unassigned promise after the plan — nothing when the inventory is empty. The drawn `▾ plan` block (`modals.ts`) gains its own rows under the items (and the one-row `planLine` fallback counts them) so a dropped promise "sits as an empty line on screen every step". Compaction carries the unassigned list in a handoff lane of its own ("promises the design made that no task carries"; `none` when empty), exactly like `Goal` is carried — a required section like the rest.

### Item 6 — expectations and a verdict for `ui-frames.ts`

1. **Expectations ride the checkpoint.** `ui.frame(title, expect?)` where `expect` is strings the frame at that checkpoint must contain (and optionally must not). A scenario declares its expectations where it takes the frame — one artifact, no second list to drift; the checkpoint is named by the scenario key plus the frame title it hangs on. In default (eyes) mode expectations print alongside the frame and are not enforced; under `--expect` each is checked at capture time against the same `ui.backend.lastFrame`/`lastBuffer` already printed.
2. **Verdict and exit code.** `--expect` prints one line per expectation (held / missed, with the scenario, checkpoint and missing string) and exits `1` if any missed, `0` if all held, `2` for an unknown scenario as today. The script's header ("it asserts nothing — behaviour belongs in the tests, this is for eyes") is rewritten to state the two modes: eyes by default, a check under `--expect`.
3. **The regression set and its width policy.** This wave seeds expectations across the meaningful checkpoints of the existing scenarios — a maintainer-declared regression set over the behaviors the frames already show, written exactly like the checks a UI change owes. Width policy: `--expect` runs each scenario at its canonical size (its own `ownSize` or the script default) and refuses an explicit `--size`, so the set is checked against one frame shape; expectations name stable UI strings, not layout. `bun run ui:check` in `package.json` runs `ui-frames --expect` over all scenarios — the one-command gate.
4. **The social layer.** The directive gains one short sentence: a claim about UI behavior (a key, a counter, scrolling) names the `ui-frames` scenario that shows it, and it stands on an `--expect` run of that scenario — the run's command and its result in the journal are the claim's receipt, the same spirit as the done-lists rule.

### Item 7 — the reviewer seat (the cheap step)

1. **The `@reviewer` convention.** No loader change: existing agent-file discovery (`findAgents`: project `.flow-assist/agents/*.md`, person's `agents/*.md`, plugin agents) already carries named profiles. The convention is the name and the shape: a `reviewer` agent file whose body reads the design and the working tree as a checklist (the design, **not** the plan the code was written from), and whose report ends with one of `Verdict: approve` / `Verdict: needs fixes: …`. The wave ships a template on the shelf agent files already live on (examples alongside the docs that describe agent files), with the verdict shape stated in its header comment.
2. **The prompt rule — the third claims clamp.** `baseStatic`'s directive already holds two clamps (a write claim stands on a write result; a done-list item stands on a receipt). The third: an ensemble completion claim in the final answer names the review verdict behind it; with no verdict the answer reports what it did and what remains, or puts the whole under "claimed, not verified" — it does not declare the task done. Budget copy: one or two sentences, tested against the two budget tests like the last wave's.
3. **What the verdict is, mechanically, in this wave:** text in a delivered subagent report the model can cite; no parsing, no routing. The follow-up issue records the structural step: route a claim-shaped final answer through a reviewer turn, with the seams named in "Left to the builder".

## Left to the builder

- The spelling of the `todo` close/decide action and its parameters (name, reason field), and the length clamp of `source`.
- The drawn shape of unassigned promise rows in `modals.ts` (marker, color, placement vs the plan's summary row; the `planLine` one-row fallback wording) and the `planBlock` line wording; how `describePlan`/`list` echo an item's `source`.
- The handoff lane's exact heading and instruction wording (and the fixture updates the new `HANDOFF_SECTIONS` entry costs across the compaction tests).
- Whether frames still print in `--expect` mode (the default assumption is yes — a miss is easier to see with the frame beside it) and the exact per-expectation line format.
- Whether a checkpoint anchor is just the frame title or title plus scenario index — titles are unique per scenario today; the check must not silently stop matching if a title is renamed (a missing checkpoint is a miss).
- The scenario-by-scenario layout of the regression set (expectations inline at each `ui.frame` call, in the scenario order) and which of the existing checkpoints are "meaningful" enough for a first row vs left for later.
- The reviewer template's exact shelf (an `examples/` file vs a documented snippet in the agent-files doc page) and wording; a fixture or test that pins the verdict-line convention where it is code-visible.
- The load-time reading of legacy items with no `source` key (absent = source-less; a rewrite names `<no source>` to keep them so) and the remaining edges of `clear` on a plan with live sourced items.
- **Structural reviewer routing (the follow-up issue), recorded so it needs no re-recon:** the interception seams are `agent.ts:1125` (the round with zero tool calls — the answer) and `runTurn`'s `onLiveCommit` `isAnswer` path in `conversation-turn.ts:735-743`; a config flag belongs under `ai.*`, which is leashed (`LEASH_ROOTS`) — person-set via `config set`, not `config_set`; the flag reaches the loop through `runTurn`'s `turnOpts` or the branch that runs the reviewer round.

## What success looks like

A design promise dropped from the plan sits as its own line on the person's screen and in the model's block until it is claimed or decided — it cannot quietly vanish, and no rewrite can erase a link without naming `<no source>`. A claim about a key or a counter names a scenario, and that scenario runs as a check over the seeded regression set: `bun run ui:check` is red the moment the claim stops being true. A final answer that declares the task done either names a reviewer's verdict or reads as "claimed, not verified" — the same two-shelf honesty the receipts wave gave to done-lists, now at the scale of the whole answer.
