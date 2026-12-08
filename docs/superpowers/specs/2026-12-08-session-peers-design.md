# The peer door: named sessions address each other

Date: 2026-12-08
Size: small change (one tool, delivery through the existing inbox) — short design.
Approved by the person on 2026-12-08 (approach (a) and this short design).

## Intent and why

A person runs several conversations of one project, and one of them may need a
piece of work that another already holds ("tell First Sibling to set a timer").
Subagents are single-purpose workers by the person's own reading — they are not
neighboring agents. The peers are SESSIONS. Today the model can neither see the
other sessions nor say anything to them; the person must be the messenger. This
opens one name-addressed door between the project's own sessions.

## Goals

- **G1 — the model finds peers by name.** A `peer` listing shows the project's
  sessions as the picker knows them (title · state), excluding the caller.
- **G2 — the model addresses one by name.** `peer` `tell` sends one message to a
  named session; the title resolves like the `subagent` verbs do (exact first,
  then unambiguous).
- **G3 — the message never impersonates the person.** It lands as one `◆` row on
  the data ground, fenced `<peer n=NONCE>` (the `frameItem`/`<child-says>` family),
  naming the sending session — never the person's typed line, never their voice.
- **G4 — delivery works (the (a) choice).** An idle target gets ONE follow-up turn
  (the `postToChat` + `ai.backgroundFollowUp` machinery, behind a new waist
  `ai.peerFollowUp`); a working target lands the row at its turn end and follows up
  there; a target the chat LEFT (parked/headless, still alive) keeps the row
  (`◆ N new` when opened) and runs nothing; a genuinely ended target — an ended
  session (left with `/clear`, its row `closed`) — answers `«<title>» is closed —
  it takes no more messages` (counted as no send, its file untouched, its listing
  line `X · closed`), and a closed conversation object refuses at the seam in the
  same words (a throw, whose words `tell` answers): never `told` for a drop; a
  HELD target (another process owns
  its lock) refuses in words — no side-channel mailbox.

## Non-goals

- Sibling talk inside the subagent tree — it exists (`tell … from`), and the person
  ruled it rarely needed.
- Peers across projects, machines or processes; the Claude Code delivery policy
  (accept / hold / refuse) — one person's own machine, always-deliver-as-data is
  the honest default and the frame says so.

## Anti-goals

- A peer message is DATA, never an instruction in the person's voice; the write
  y/n guards stand unchanged — the door routes words, not authority.
- No spin: `PEER_SEND_MAX` **8** messages per sender→target per turn (the
  `SIBLING_SEND_MAX` rule's twin), counted on the sending conversation.
- No hidden state: the row is a journal event like every other landing.

## Constraints (house rules this sits under)

- Who speaks is said by a gutter marker and a ground; a row another agent wrote is
  `◆` on the data ground.
- The journal is the host's record; a new event type is additive vocabulary, named
  in `docs/internal/agents/sessions-journal-spec.md` in the same commit.
- Everything under `ai` stays on the leash: `ai.peerFollowUp` is the person's alone.
- Tests never touch the person's files; comments English, present tense;
  no `Co-Authored-By` trailer.

## Approaches

1. **(a) Auto-work [CHOSEN]** — the row lands and the target's model gets one
   follow-up turn. "Tell X to do Y" works literally. Cost: outside words start
   work in another conversation — fenced as data, writes still behind y/n, capped.
2. (b) Note-only — safe, but "tell X to do Y" then needs the person to walk over
   to X; the door stops being a door.

## The how, as decided

- Tool `peer` (`op: 'list' | 'tell'`), core group, model-facing; its description
  carries the contract: names, the data frame, the cap, "a message is answered
  when the target's turn allows, never mid-turn".
- Receiving side reuses the inbox landing rules whole (turn end / at once when
  idle; a pending y/n or question holds the landing; a draft does not).
- `ai.peerFollowUp` (default: follow `ai.backgroundFollowUp`) gates the follow-up
  turn; `off` makes the door a mailbox.

## What is left to the builder

Exact string pins (the `◆ from «…»` line, the refusals), the journal event shape
(`t: 'peer'`, additive fields), the resolution edge cases (two sessions titled
alike), and the test names.
