# Subagent control: the model's hand on the work it starts

Date: 2026-12-07
Size: project (a new model surface, a child-lifecycle change, docs and tests), full design.

## Intent and why

The model starts children (`subagent`) and then has no hand on them. It cannot
list what runs, stop it, steer it, continue it after it answered, or clean it
up — and it says so honestly when the person asks ("stop that subagent") ,
which is the complaint this design answers (issue #154). The person has all of
that except the last, through `/subagent list|stop|tell`, but the person cannot
be the messenger for a conversation they are not holding.

Prior art, from the same issue's research: Claude Code gives the parent
`TaskStop(task_id)` and `SendMessage` — a message queues a running worker for
its next turn and RESUMES a finished one ("Resumed agent. Its final report is
not in this message"), and only a finished shell task is unrecoverable. OpenCode
stays person-only for stopping (per-child `session.interrupt`) but lets the
parent follow up a child by `sessionID` into its current run. Both keep the
contract we keep: a child's result arrives at the turn's end.

## Goals

- **G1 — verbs.** The model acts on the children of its own conversation:
  `list`, `stop`, `tell`, `close` (below). The same verbs, words and states the
  person's `/subagent` uses; one new symmetric verb for the person: `close`.
- **G2 — visibility.** The model always sees its live children (label, kind,
  state) as part of the prompt build. The blindfold is the root complaint: a
  stop with no listing is a guess at labels.
- **G3 — a child is not thrown away after its answer.** It sleeps with its
  conversation and a message wakes it — "continue it for touch-ups" is one
  `tell`, not a new child and a re-told context. Tasks included: "a child runs
  once" goes away.
- **G4 — ownership.** The model acts on the children it started
  (`ChildSpec.by === 'model'`). A child the person started (`/subagent @name`)
  is the person's: refused, naming the person's own path. Ownership is checked
  once, in one place, for every verb.
- **G5 — one rule.** What a person learns on one screen holds on the next: the
  model's verbs and the person's command are the same system, and every act
  journals who made it (`by: 'model'` / `by: 'person'`).
- **G6 — siblings can talk.** A child addresses a message to a named sibling
  through its parent's `tell` (`from` names one of the model's own children):
  targets are the parent's children only — never up, never across
  conversations. Delivery and wake are the message verb's own rules, and the
  text arrives framed as the SENDER child's words, never the person's. Capped
  at 8 messages per sender per turn (`SIBLING_SEND_MAX`) so two agents cannot
  spin each other. Messaging is not control: `stop`/`close` keep the ownership
  rule. Cross-session peers stay out (a separate door, if ever).

## Non-goals
- **Nothing beyond the session's own life.** A sleeping child persists with
  its session (the session's state file carries it) and lives exactly as long
  as that session: a TUI restart is free (the daemon holds the work), a
  graceful `serve --stop` keeps what is sleeping, and `--force` discards the
  living state — journals stay as the record either way. Whether `--force`
  should also drop the journals is revisited later. `serve --stop` itself is
  untouched: it says "work is running" and sends nothing (confirmed existing
  behaviour).
- **Plugin API** (`HOST_API`): untouched — this is host-internal and
  model-facing, nothing a plugin is handed changes.
- **Mid-turn results or child progress in the parent** beyond what exists: a
  child's answer still lands at the turn's end, never in the middle of one.

## Anti-goals

- **A one-verb way to destroy in-flight work.** `close` refuses a working
  child ("stop it first"). The destructive path is always two deliberate acts.
- **Silent acts.** Every verb's result says what happened and to whom; every
  refusal names the alternative (`ask the person`, `stop it first`).
- **Wake-on-anything**: only a message addressed to the child wakes a sleeping
  one. Nothing wakes a context because the clock moved.
- **An auto wind-down**: no host path sends messages on the person's behalf —
  the daemon stop included.

## Constraints (the house rules this sits under)

- Tool arguments are hostile input: a target is matched against the live
  children's own node keys and labels, and an ambiguous or unknown target is a
  readable refusal — never interpolated into anything.
- "A tool that can never work is not offered": the verbs travel with
  `subagent` and are withheld wherever `subagent` is (`ONESHOT_WITHHELD`).
- "Tool state that describes a conversation is never module-level": the verbs
  read the `Conversation` in front of them (its `children`), never a map.
- The journal is the host's record; a tool never writes it. The acts land as
  the conversation's own lines (`about(...)`, `StoppedBy`) in the paths that
  already write them.
- Model honesty: the descriptions promise what happens ("a message to a
  working child is answered at its turn end"), never a kinder contract.

## The lifecycle (approaches considered)

1. **Finishing is final.** "Continue" spawns a new child carrying the context.
   Cheap, no new state — but the context is re-told every time, which is
   exactly the friction being removed. Rejected.
2. **Durable children, like sessions.** Survive restarts, addressable for
   days. A second persistence surface, "nearly sessions", for work that is a
   piece of a session. Rejected for now.
3. **Chosen: a child lives while there is work in it.** Working → sleeping
   (its conversation kept in the daemon) → a message wakes it → back to
   sleeping. Death only by `close`, a force path, or the cap. The seam exists
   today: `receive` already queues for a working child and `resume`/`again`
   runs a later turn for a keeping one (`subagent-command.ts` → `local.ts
   tellChild` → `Conversation.receive`); the change is that staying is no
   longer "person-started subagent only" and `run()` no longer drops the child
   after `handTo` (`close('park')` today).

   A sleeping child rides the session's state file — the hybrid the person
   picked: it lives as long as its session and no longer. And **sleeping
   counts as idle in the host's bookkeeping**: it blocks no park, no
   `serve --stop`, no picker delete or move. Only a child whose turn (or a
   descendant's turn) runs blocks those, exactly as plain work does today —
   otherwise routine sleep would hold every lock forever.

   **Cap** (my call, adjustable): at most 8 sleeping children per
   conversation. Past the cap the start is REFUSED and the result names the
   sleeping children to clean up with `close` — cleanup is the agent's job
   (the person's own suggestion, "maybe the agent prunes subagents"), and the
   host never silently drops a context on a start nobody saw. A working child
   does not count against the cap.

### Semantics — a change to today's words

Today `/subagent stop` ENDS the child (`has stopped`, nothing reaches it
again). Under lifecycle 3 that is the wrong split: the person's word for this
is "приостановить", and ending must be its own verb. So:

- **`stop` = pause, and the tree stands with it.** The current turn is
  aborted and every descendant pauses with it: each keeps what it had
  written and reports once (`<label> stopped: …`), each sleeps, each stays
  addressable. A later `tell` wakes any of them with a fresh turn.
- **`close` = end, and the tree closes with it.** Refused while anything in
  the tree works ("stop it first" — and `stop` pauses the whole tree, so the
  two deliberate acts stay two). Address gone, nothing wakes it; the journal
  stays as the record (the session's delete takes state + journal together,
  as today).
- **Force paths stay as they are** (`close('parent')`, `--force`, `clear`):
  they end.

### Shutdown, as it stands

`serve --stop` with live work says the work is running and sends nothing. The
person either asks the top agent to pause the work (the `stop` cascade down
the chain — its own future work, the follow-up mechanisms) or `--force`. Both
are already the behaviour or already the plan; nothing here changes them.

## How it is built

### The model surface: one tool with verbs, state in the prompt

- **A — one `subagent` tool with `op`** (chosen): `op: list | stop | tell |
  close`, and a bare `subagent(task: …)` stays "start", so every call written
  today keeps working. Mirrors the person's `/subagent` exactly; one name
  claimed once in the registry.
- **B — four small tools** `subagent_list|stop|tell|close`: shorter
  descriptions and schemas, but four names and a pick per act. Runner-up.
- **C — visibility as prompt state** (taken, for the visibility half): a short
  framed block in the prompt build, re-read every round like the project's
  instructions, listing live children only —

  ```
  [children: review · task · working · node r1 · tests · subagent · sleeping · node t2]
  ```

  and nothing at all when there are none (zero cost when idle). Framed as
  data under `FRAME_NOTE` rules. This is the only half that cures "the model
  did not know it had children", and it costs tokens per request — the block
  stays one line per child.

### The verbs, in the existing seams

- `list` — one line per live child (`label · kind · state · node`), then the
  ended ones with their outcome. The node keys are what the other verbs take.
- `stop` — `stopSubtree`'s machinery (`conversation.ts`) with the pause
  semantics above.
- `tell` — `receive` extended with one more origin: the model's message
  reaches the child FRAMED as its parent's words (the `answer_child` rule —
  "fenced as the model's words, never as the person's"), while `/subagent
  tell` stays the person's own words; a child is never told the person said
  something they did not. The ownership fence is one-directional: the model
  may touch only its own children (G4), the person may `tell`/`stop`/`close`
  any of them.
  Delivery: a working child queues (`sent: 'queued'`, reached at its next
  boundary — today its turn end, `afterAnswer`), a sleeping one gets a wake
  turn (`sent: 'started'`). **The wake set**: a message addressed to the child
  and a result from one of its own children; anything queued before a pause
  rides along with the next wake and never wakes on its own.
  A living task now takes its children's results the way a subagent does
  (`resultRecipient` — "never a task" died with "a child runs once"): a
  resumed task must learn what its own children did.
  **Where a wake turn's own answer lands** — one rule, person's and model's
  message alike: it rides up as a result, into the owner's inbox, delivered
  at the owner's turn end (the `◆` row and the ordinary landing rules follow:
  `ai.backgroundFollowUp` may start one turn for what landed, several
  answers land together, a pending y/n holds the landing, and a sleeping
  owner is WOKEN by the landing — one wake turn, its kept queue riding
  along, never a turn inside a turn). The person's quiet chat with
  their subagent therefore answers out loud in the chat — chosen knowingly:
  one rule beats a quiet corner.
- `close` — `close('park')` on a sleeping child plus the release/bookkeeping
  the end already does; refused while it works.
- Ownership check in one place before any of them acts.

### What the person sees

- `/subagent` gains `close`; its listing gains the `sleeping` state and the
  same node/labels the model sees.
- The work picker's `ctrl+d` becomes pause (its question and cap stay as they
  are); the rows read `sleeping` where they read `working` after a pause.
  Everything else (`/subagent stop` spelling, `tell`) is unchanged.

## What's left to the builder

- Arg names and schema strictness (`op` required vs bare-means-start; `node`
  vs `label` as the target name).
- Where the visibility block sits in the prompt build (order beside the
  instructions block; line cap; label width) and its exact frame.
- Journal/event naming for the new acts (`stoppedBy: 'model'`, a close by
  cap), and the spec doc updates (`ask-children-spec.md`, the sessions/journal
  spec where the `subagent` events are listed).
- The `run()` refactor (`goesOn` for every kind, `resultRecipient` on wake
  turns, `ai.taskRounds` against a wake turn's own round count) — internal,
  but it is where the old "a child runs once" lives.
- The cap's default (8) and its refusal wording; whether a refused start names
  the child it would have closed.
- Docs and tests, per below.

## Tests to pin

- `list`'s shape; ownership: the model refused on the person's child (and the
  person's own verbs untouched); a bad/ambiguous target refused readably.
- `stop` pauses: the partial text is delivered exactly once as `stopped:`,
  the WHOLE subtree sleeps with it (a working grandchild keeps its partial and
  sleeps too), everything stays addressable, and a `tell` gives a turn whose
  answer reaches the owner at the turn's end — the person's `tell` and the
  model's alike.
- `close` closes the whole subtree and refuses while anything in it works;
  after it, nothing wakes.
- A task survives its first answer and a later `tell` runs a second turn
  ("a child runs once" is gone).
- The visibility block lists live children, disappears when there are none,
  and never spills across conversations (no module-level state).
- The cap refuses a start past 8 sleeping children and names what to close; a
  working child is never counted against it.
- A model `tell` reaches the child framed as the parent's words; the person's
  stays the person's. The person can act on any child; the model only its own.
- A sleeping child blocks nothing (park, `serve --stop`, picker) and travels
  with the session's state; it dies with the session and with `--force`.

## Decisions from the builder check (2026-12-07)

Both were put to the person and answered:

1. **A pause stands the whole tree; a close closes the whole tree.** `stop`
   on a parent pauses the subtree (each keeps its partial and sleeps); `close`
   ends the subtree and refuses while anything in it works.
2. **Every wake turn's answer rides up** — person's message and model's
   message alike (variants A1 + B2). One rule over a quiet corner.

## Docs to update

`AGENTS.md` (the "A conversation starts a child of its own" bullet and the
core tool list), `docs/usage.md` (`/subagent` section: `close`, `sleeping`,
pause semantics), `docs/internal/agents/ask-children-spec.md` (the lifecycle,
the verbs, the ownership line), `CHANGELOG.md` at the release.
