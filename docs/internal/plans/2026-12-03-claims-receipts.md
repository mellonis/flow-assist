# Claims carry receipts — design (2026-12-03)

Issue: claims outrun verification (#140, items 1, 5, 2, 3 — the "verification of claims" family).

## Intent

A completion claim ("done", "fixed", "ready") is a statement about the world, and the loop has nothing that distinguishes it from a mood. The evidence for every claim already exists — every tool call and its raw result sit in the journal and in `toolResultHistory` — but nothing correlates the two. This change makes claims falsifiable in the three places they are made: a plan checkbox, a compaction summary, and a done-list in an answer. Each requires a **receipt** — a reference to a tool result the host has recorded — or the claim lives in a marked `Claims` lane instead of among the done.

## Goals

1. **Plan completion is gated.** The plan's transition to `done` takes required `evidence`; the host refuses a transition whose reference it cannot resolve to a recorded tool result.
2. **Receipt-required copy.** A list presented as done / implemented / verified in an answer names only items with receipts in this conversation; anything else goes under "claimed, not verified" or "not done".
3. **The summary splits `Done` from `Claims`.** A `Done` line names the command/test and the result as seen; statements without one land in `Claims`; the summary gate refuses `Done` lines with no result behind them.
4. **Resume re-anchors.** The continued message carries a fixed note beside `RESUMED_NOTE`: the handoff is the previous model's own account of itself — verify its `Done` lines against the working tree before building on them, and treat its `Claims` lines as the first thing to check.

## Non-goals

- The plan↔design link and the unassigned-promise inventory — its own design (item 4 of #140).
- UI oracle verdicts and a structural reviewer seat — later designs (items 6, 7 of #140).
- A `/verify` command re-running every named check — a possible follow-up; the resume note is the floor.
- Changing what the journal records — it already records every call and result, host-written.

## Anti-goals

- Free-text evidence ("tests pass") accepted as a receipt: that reopens the exact failure this closes.
- Pressuring the model to fabricate receipts. `Claims` must be a legal, honorable lane; a task that genuinely produced no observable result is closed through `Claims`, honestly.
- New confirmations on doing: the gate is on claiming. Ordinary tool calls and writes are untouched.
- Summary inflation: longer handoffs freeze false claims more confidently; the sections get sharper, not bigger.

## Constraints

- Specs, plans and code comments in English (root `AGENTS.md`); a behavior change gets a `CHANGELOG.md` entry and any documented contract is updated in the same commit as the code.
- The plan (`todo`) contract is recorded in `docs/internal/agents/sessions-journal-spec.md` and echoed in the root `AGENTS.md`; the summary contract lives in `src/assistant/compaction.ts`; the resume path applies `RESUMED_NOTE` in `src/assistant/conversation-turn.ts` and restores state in `conversation-session.ts`; the claim-clamp directive is `baseStatic` in `src/assistant/system-prompt.ts`.
- Sub-agent reports reach the parent as text (`ask-children` answers). The receipt for delegated work is the delivered report itself — the parent's `subagent` call with its recorded result is what a checkbox cites; the child's own call ids ride along as prose inside the report and are not resolvable at the parent's gate.

## The hows (decided)

1. **Evidence reference.** Every transition to `done` (`complete`, and any `set` entry whose status reaches `done`) takes `evidence`, valued as identifiers of tool calls of this conversation. The **journal is the authority** the reference resolves against — not the live tool-result history, which a compaction fold resets: a receipt must survive compaction and a restart, because the fold lands mid-task exactly in the long work this change targets. The host refuses when the reference names no recorded call (unknown id, or a call still in flight with no result). One resolved receipt closes one checkbox; several may be listed. A write-tool success — including an `ERROR:`/`DECLINED:` result — counts as a receipt (reproducing a failure is a checkbox a refused call closes). Batch `set`: `evidence` is per `todos` entry that transitions to `done`, the call is all-or-nothing (the whole `set` is refused, the plan untouched, consistent with `exec`'s error style), and an item already `done` that is re-listed as `done` is not a transition — it keeps its stored receipt. With a gate but no conversation behind it (a bare `execChatTool` run), the rule is strict everywhere: the caller threads a history source or `complete` is refused; there is no silent bypass, and any future carve-out must be a named, explicit one.
2. **Copy clamp.** `baseStatic` gains the rule: a list presented as done/implemented/verified names only items whose receipt exists in this conversation; everything else is under a "claimed, not verified" heading or in the not-done list. A checkbox or a task title is not a receipt — the receipt is the command/tool call and the result as seen.
3. **Summary sections.** The handoff's `Done` section becomes `Done (verified)` — every line names what was run/seen (`results` test name and `x pass`, the write that returned success) — and `Claims` carries what is believed but unverified: capabilities, "should work", promises not yet checked. The summary gate (`summaryProblem`) refuses a `Done` line with no result remnant; the retry prompt instructs moving the line to `Claims` rather than dressing it up.
4. **Resume anchor.** A fixed line wherever a handoff is presented — beside `RESUMED_NOTE` on a mid-turn fold, and in the summary block a restored session and an explicit `/compact` leave behind: the handoff is the previous model's own account; its `Done` lines are verified only as well as their receipts and must be trusted no further than the working tree confirms them; its `Claims` lines are unchecked statements, not facts.

## Left to the builder

- The exact identifier form of `evidence` (call id vs sequence number) and the journal read path it resolves through — the journal is the authority; resolution must not depend on the live tool-result history that compaction resets. Whether an index is persisted in the session state or rows are scanned on demand is the builder's cost call.
- Exact prompt wording of the copy clamp and the resume line — this design pins their meaning, not their prose.
- Gate mechanics of `summaryProblem` (which line shape counts as "a result remnant") and its test fixtures.
- How `evidence` is carried per `todos` entry in the tool schema — per-entry field in whatever shape the existing tool schema style favors.

## What success looks like

A checked box that no recorded result backs is refused at the moment of checking; a `Done` summary line without a receipt cannot survive compaction; a done-list in an answer without receipts is a rule a reviewer can point at; and after any compaction the model is told, in its own context, that the handoff is its predecessor's opinion.
