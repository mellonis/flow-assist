# A left session follows up on its own, within a budget

Date: 2026-12-23
Size: small change (one landing rule, one budget for a left session, one config
key) — short design.
Approved by the person on 2026-12-23: the session on screen is unlimited (no
wake counter at all); a session the chat has left starts at most 25 turns of
its own between two messages from the person — `ai.leftMaxWakes`; reach is
every landing (a task's result, a subagent's answer, a child's question, a peer
message and the end of the model's own background shell).

## Intent and why

A person gave a session a job, the model started subagents, the person left for
another session, and the subagent came back — into the session nobody watches.
The result landed as a row and the model was not woken: a conversation the chat
has left (`headless`) starts no turn for anything in its inbox. The person
expected the work to go on until the tasks were closed, without the chat open.

## Goals

- **G1 — a landing wakes the session it lands in, left or on screen.** A task's
  result, a subagent's answer, a child's question addressed to the conversation,
  a peer message and the end of the model's own background shell start one
  follow-up turn the way they do when the session is on screen.
  `ai.backgroundFollowUp` still gates the result turns, `ai.peerFollowUp` a peer
  landing's, and a quiet item (a stop) still lands as a row only.
- **G2 — the session on screen has no wake counter.** A landing there starts
  its follow-up turn however many times in a row it lands. The `MAX_WAKES` cap
  and `wakeRun` count are gone; so is the "woken N times in a row without a
  message from you" line.
- **G3 — a left session has one budget, set by `ai.leftMaxWakes`.** While the
  home session is left (`headless`), it starts at most `ai.leftMaxWakes` turns of
  its own between two messages from the person, whatever woke them. Unset means
  `LEFT_MAX_WAKES` = 25. The count lives on the home session, so a subagent the
  person started below it spends the same budget. A message from the person or
  taking the session back on screen resets it. At the cap every landing becomes
  a row, and a note row plus a toast say the model was not woken and will read
  it with the person's next message. A pipeline trigger stays exempt (it is the
  work the run exists for, and spends no budget).
- **G4 — a child's question reaches the model in a left session.** A
  model-started child's `ask_parent` addressed to a left session lands in its
  inbox and is answered by the woken turn (`answer_child`) instead of `NO_ANSWER`
  on the spot. A child the person started still asks the person (unchanged).
  At the cap the question lands as a row and settles as `NO_ANSWER` through the
  existing rows-only path.
- **G5 — the session still parks when its work is done.** A woken turn is busy,
  so the registry's watch keeps it loaded; once quiescent it parks and lands what
  waits as rows, as before.

## Non-goals

- A knob for the on-screen behaviour: the session on screen has no counter and
  nothing to configure.
- Changing what starts a turn (the knobs, the quiet rule, a pending y/n or
  question holding the inbox, a queue carrying the inbox) — only who is allowed
  to start one and how many, while left.
- The `peer` delivery path, the `shell` job machinery, the registry's park and
  attention bookkeeping.

## Anti-goals

- No silent spin: the budget is bounded and hitting it is said on screen (note
  row + toast); the count is reset by the person's own message and by returning
  to the session.
- No background authority: a wake turns the model loose on data it was handed
  (child results, peer messages) — writes stay behind the y/n, the frame rule
  stands unchanged.

## Constraints (house rules this sits under)

- "A conversation nobody draws starts no turn" is written in `docs/usage.md`,
  `docs/internal/agents/ask-children-spec.md`,
  `docs/internal/agents/sessions-journal-spec.md`,
  `docs/internal/agents/shell-jobs-spec.md` and AGENTS.md (the inbox bullet, the
  `subagent` bullet's `MAX_WAKES` aside, the `peer` bullet) — each is updated in
  the same commit. The `MAX_WAKES` mentions become `ai.leftMaxWakes` where the
  left-session budget is meant and disappear where the on-screen cap was.
- `ai.leftMaxWakes` sits under `ai`, so it is on the model's leash
  (`isLeashKey`): the model neither sees nor sets it; the person sets it with
  `config set ai.leftMaxWakes N`. It is read on every landing (no
  `appliesOnRestart`), beside the `ai.backgroundFollowUp`/`ai.peerFollowUp` read
  in `takeInbox`.
- Existing tests that pin the old rule flip or are rewritten:
  `peer-delivery.rig.test.ts` ("a target the chat left keeps the landing
  row-only"), `shell-background.rig.test.ts` ("a session the chat has left does
  not wake", "even when the host still names it as the one on screen", "a
  session that is not the one on screen does not wake"), and
  `subagent-shell-wake.rig.test.ts` (the `MAX_WAKES` loop — now unlimited on
  screen, so the shell-wake test either drops the cap case or moves it to a
  left session).
- Comments English, present tense, no history; tests never touch the person's
  files.

## Approaches

1. **(U2) Unlimited on screen, one budget for a left session [CHOSEN]** — the
   `headless` refusals go; the wake cap exists only while left, 25 (set by
   `ai.leftMaxWakes`), and covers every landing. On screen nothing changes in
   what wakes the model; the shell loop guard (`MAX_WAKES` = 3) is removed, and
   with it the "woken N times" note and toast branch.
2. (U1) One number, 25, everywhere — simpler, but it caps results on screen that
   are uncapped today and cuts the shell guard to 25. Rejected by the person:
   the session on screen should follow up without a limit.
3. (B) Two numbers, one predicate — 3 for shell ends on screen, 25 for a left
   session. Rejected by the same call: no counter on screen at all.
4. (C) Extract the whole landing-policy matrix into one pure function — deepest
   and most testable, but a refactor beyond the behaviour asked for.

## The how, as decided

- **One constant, one key**: `LEFT_MAX_WAKES = 25` (`conversation.ts`) is the
  default; `ai.leftMaxWakes` (`src/config/schema.ts`, beside `peerFollowUp`, an
  `int().positive().optional()`) overrides it. `MAX_WAKES` is removed; a test or
  doc naming it is updated. `KEY_DEFAULTS` (`src/loader/tools-core.ts`) carries
  the `ai.leftMaxWakes` line so the assistant explains the key accurately.
- **One counter on the home session**: the left-session wake count lives on
  `homeSession()`; a turn started from the inbox anywhere in the tree while the
  home session is headless spends it; a message from the person in that session
  and `reclaim` reset it. Read at one seam: "may this conversation start an
  inbox turn now?" — true on screen, and while left `< leftMaxWakes`.
- **The refusals that go**: `headless` in `takeInbox`'s turn condition,
  `home.headless` and the "shown" check in `mayWake`, `to.headless` in
  `routeParentAsk`, the "shown" check that keeps a non-shown session from waking
  (`mayWake`'s last line), the `wakeCapped()` branch and the
  `woken`-only-counts-shells rule.
- **`mayWake`** keeps only what is not about who is on screen or how many
  times: a session, or a subagent the person started; and a question or y/n
  drawn in the session above holds a subagent's wake too.
- **At the cap** (left session only): the ordinary rows-only landing; a note
  row and one toast for the landing the cap held, worded for a left session
  ("left — the model was woken 25 times in a row without a message from you, so
  it reads this with your next message"); the shell-wake `woke: false` event
  stays for a held shell end.
- **Peer messages**: `ai.peerFollowUp` keeps deciding whether a peer landing
  starts a turn; the left budget bounds it like any other landing.

## What is left to the builder

Exact names (the counter's field and accessor on the home session, the note and
toast strings, the `shell-wake` event's shape), where the predicate sits in
`conversation.ts`, the exact reading of the cap boundary (the budget's worth of
turns start; the next landing is a row), where the `ai.leftMaxWakes` read lives,
and the test names.
