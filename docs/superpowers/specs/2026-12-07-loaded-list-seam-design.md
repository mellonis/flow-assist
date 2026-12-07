# The loaded list: one truth, the daemon's — the client shows it

Date: 2026-12-07
Size: small change (one host seam), short design.

## Intent and why

The skills and agents a conversation's model is offered are discovered by the
daemon, at the conversation's own shell root (`conversation-turn.ts`, the same
`findSkills`/`findAgents` every prompt build reads). The client's menus and
completions (`/skill`, `/subagent`, the plugin `assistant`'s `skillsFound()` /
`agentsFound()` in `plugins/assistant.ts`) scan on their own: their own `cwd`,
their own read of the trust record, their own hashing of the same directories.
Two scans disagree quietly — different project roots for `.flow-assist/skills`,
different trust-read moments — and the menu can promise a skill the model will
never see. The menu must be a projection of the daemon's answer: the daemon
holds truth, the client shows it — the single-writer law this house already
builds on.

## Goals

- The client's skill and agent listings come from the daemon's discovery, at
  the conversation's shell root: what the menu offers is exactly what that
  conversation's prompt build would list.
- One discovery path: `findSkills`/`findAgents` run in the daemon only.
- Single-writer law: the daemon answers; the client keeps a projection and
  never scans.

## Non-goals

- Trust UX changes: the trust record stays a host-state file, `/skill trust`
  still writes it; the daemon re-reads the record on every answer, so a write
  converges by the next read. Marking a listed skill as "needs trust" in the
  menu is a later nicety, not here.
- Plugin commands and screens in the same door — the door is shaped to grow,
  nothing else moves through it now.
- Layer A stays as it is (the daemon-side `agentPlugins` service the prompt
  reads).

## Anti-goals

- The menu must never be able to show a list the daemon would refuse: no
  client-side filtering "improving" on the daemon's answer, no second root.
- No push-on-every-snapshot: the list changes rarely, freshness is won by
  re-asking, not by inflating every frame.

## Constraints

- Completions are synchronous (`complete: (before) => [...]`), so the client
  cannot await the daemon mid-keystroke: it serves a cached per-conversation
  answer (a projection) while the wire answer refreshes it.
- The wire op is named by a conversation id — the same guard the host asks
  (`askConfirm`, `askUser`) use: an attached client asks about its own
  conversations only.
- `LocalBrainClient` implements the same op in-process: one code path in the
  caller, two transports.
- Specs and comments in English; present tense (AGENTS.md).

## Approaches

- **A. One op — the daemon answers with what is loaded (picked).** The client
  asks per conversation; the daemon answers from its own
  `findSkills`/`findAgents` at the conversation's root, the identical source
  the prompt build reads. The client caches the answer and serves menus from
  it. One door closes the whole family (root, trust-read time, double scan);
  extensible for plugin commands later.
- **B. Two narrow ops, `skillList` / `agentList`.** Symmetric to the finders,
  smallest diff per op — but two round trips per menu, and the family grows one
  door at a time around one question asked twice.
- **C. Push the list with the daemon's snapshot.** Menus never wait — but the
  list changes rarely, the frame cost is paid always, and freshness rules are
  heavier than a cheap re-ask.

Picked A: it is the only shape where the seam is one question ("what may this
conversation load?") rather than a mirror of an internal function.

## Decisions (mine, for the plan to honor)

- **Root: the model's.** Project skills resolve from the conversation's shell
  root, never the client's current directory. The menu is a promise about the
  conversation; a promise about the client's cwd would lie.
- **Projection, not read-through:** the first menu open may serve a cached
  answer filled at attach; a change converges at the next ask. Asynchronous
  refresh triggers are a builder's detail below.
- **Trust filtering stays prompt-side.** The answer lists discovered skills and
  agents; whether a skill's text reaches the model is the prompt's
  `trustedSkillsNow` gate, already pinned.

## What is left to the builder

- Op name and reply shape (names, ids, one-line descriptions — enough for
  completions and the `subagent`/`skill` menus).
- Refresh triggers (attach, plugin reload, after a trust write) and where the
  cache lives (per conversation id).
- The pin set — the seam crossed a real `serve` again: a serve rig pin where
  the client's list equals the model's prompt block (same names), a pin that
  project skills resolve from the conversation's root rather than the client's,
  a local-mode parity pin, and a regression that the daemon asks nothing of a
  conversation the client is not attached to.
