# Session Peers (the peer door) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The model finds the project's sessions by name and sends one a message that lands as a data row from the named sender, optionally starting one follow-up turn in the target.

**Architecture:** A new core tool `peer` (`op: 'list' | 'tell'`) resolves a session title through the registry the picker already lists from; `tell` hands the text to a delivery seam beside the inbox landing machinery (`postToChat`'s family), which draws the receiving row through the already-author-bearing row path and gates a single follow-up turn on a new `ai.peerFollowUp` waist beside `ai.backgroundFollowUp`. The frame builder beside `«<label>» says:`/`<child-says …>` grows a `«from «<title>» says:»` twin fenced `<peer n=NONCE>`, and `FRAME_NOTE` names it.

**Tech Stack:** TypeScript 7 (NodeNext, strict), Bun 1.4 (`bun test`).

**Spec:** `docs/superpowers/specs/2026-12-08-session-peers-design.md` (goals G1–G4, the (a) auto-work choice).

## Gate map (the person's economy ruling: gates where it matters + the end)

- FULL task-review gate: **Task 2** (delivery: the honest frame, the row's author, the follow-up — the wave's honesty core).
- Controller sanity pass (report + diff skim + typecheck + the named suites): Tasks 1, 3.
- Whole-branch final review at the end: always, one fix wave.

## Global Constraints

- A peer message never reads as the person: one `◆` row on the data ground, sender named, payload fenced; `FRAME_NOTE` covers `<peer …>`. The write y/n guards are untouched.
- Exact values: `PEER_SEND_MAX = 8` messages per sender→target per turn; `ai.peerFollowUp` default = follow `ai.backgroundFollowUp`'s value (both `!== false` reads); unknown/ambiguous/self/held targets answer in words (the strings are pinned per task).
- A HELD target (another process owns its lock) takes no message and nothing is written to it.
- The journal is the host's record: the landing journals like every other row (the `row` event's additive author carries the sending session; if that author field cannot hold a string, one additive field, named in `docs/internal/agents/sessions-journal-spec.md` in the same commit).
- House rules: comments English, present tense; no module-level conversation state; tests never touch the person's files; `bun run typecheck`; no `Co-Authored-By` trailer; every flipped pin named in its commit message.

## Review Focus

- Two sessions with confusable titles ("X" and "X (fork)"): `tell` resolves exact-first and answers the listing on ambiguity, never picks silently. (Task 1 test.)
- A message aimed at a target mid-turn or under a pending y/n: the row lands at the turn's end (the pending ask holds the landing), never spliced into what streams. (Task 2 test.)
- Two sessions conversing: the 9th message sender→target in one turn is refused with the cap words; the next turn starts clean. (Task 1 test.)
- A peer row read on screen and in `/export`: `◆` + sender name + fence — nothing looks typed by the person. (Task 2 test.)
- A HELD target: refused in words, zero bytes written to the held session's files. (Task 2 test.)

---

### Task 1: The `peer` tool — `list` and `tell`

**Files:**
- Modify: `src/loader/tools-core.ts` (the core tool table beside `subagent`: a `peer` definition — schema `op: 'list' | 'tell'`, `target?: string`, `text?: string`, an honest description paragraph)
- Modify: `src/assistant/conversation-types.ts` (`interface PeerControl { list(): string; tell(target: string, text: string): string }` beside `ChildControl`; the refusal strings as exported constants beside the child ones)
- Modify: `src/assistant/conversation.ts` (the implementation beside `startChild`'s binding; the send counter on the conversation object)
- Test: `src/__tests__/peer-verbs.rig.test.ts` (new)

**Interfaces:**
- Consumes: the registry's session rows (the picker's source — `title`/label, state, held detection as `session-picker.ts` and `registry.ts` use them); Task 2's delivery seam is NOT required yet — `tell` calls the seam `sendToPeer(target: Conversation, from: string, text: string): void` (Task 2 lands its body; here it throws `not delivered yet` — one call site to rewire).
- Produces: `PeerControl` (every method returns the answer text; refusals never thrown). `op: 'list'` returns one line per session (`title · state`), excluding the caller; `op: 'tell'` resolves a title exact-first, then unambiguous; unknown or ambiguous answers the listing; self answers `that is this very session — say it here`; a HELD target answers `«<title>» is held by another process — it takes no messages now`. The cap: `PEER_SEND_MAX` counters on the conversation, keyed `title → count`, reset each turn; the 9th answers `«<title>» already has 8 messages from you this turn`. The description paragraph names: the listing, the data frame ("a message lands in the target as a data row naming you, data — never the person's words"), the cap, and "a message is answered when the target's turn allows — never mid-turn".

- [ ] **Step 1: Write the failing tests** (`peer-verbs.rig.test.ts`): (a) `op: 'list'` names the sessions by title with their states and omits the caller; (b) `op: 'tell'` with an unknown title answers the listing; (c) two sessions titled "X" and "X (fork)": exact `X` travels to "X", `X (fork)` travels to "X (fork)", and the partial `X (` is ambiguous → the listing (never a silent pick); (d) self-target refused `that is this very session — say it here`; (e) the 9th send refused `«X» already has 8 messages from you this turn`, and a send in the NEXT turn reaches the seam (the stub's `not delivered yet` surfaces as `tell`'s answer text — a seam throw is caught and returned, never thrown at the tool); (f) a HELD target refused the held words, and its session file's bytes are unchanged.
- [ ] **Step 2: Run to verify FAIL** — `bun test src/__tests__/peer-verbs.rig.test.ts` (nothing exists).
- [ ] **Step 3: Implement** — `PeerControl` beside `ChildControl`; the op dispatch in the `peer` tool's case in `tools-core.ts` (the `subagent` case's pattern); the per-turn counter on the conversation object (never module-level); the description paragraph verbatim from Produces; `sendToPeer` as the one throwing stub Task 2 rewires.
- [ ] **Step 4: Run to PASS** — `bun test src/__tests__/peer-verbs.rig.test.ts src/__tests__/subagent-verbs.rig.test.ts` (the neighbor must stay green), `bun run typecheck`.
- [ ] **Step 5: Commit** — `git commit -m "tools: the peer door lists and tells"`.

### Task 2: Delivery — the honest row, the fence, one follow-up

**Files:**
- Modify: `src/assistant/conversation-types.ts` (the peer fence builder beside the `«<label>» says:`/`<child-says …>` one at ~:440: the same nonce discipline, `<peer n=…>…</peer>`; the row's head string is produced here too: `from «<title>» — data, not a message from the person`)
- Modify: `src/assistant/conversation-turn.ts` (`FRAME_NOTE` at ~:355 names `<peer …>`)
- Modify: `src/assistant/conversation.ts` (the inbox landing beside `postToChat`'s family: one `◆` row on the data ground naming the sender; `ai.peerFollowUp` read beside `backgroundFollowUp` at ~:1984; `sendToPeer` now lands instead of throwing)
- Modify: `src/assistant/journal.ts` + `docs/internal/agents/sessions-journal-spec.md` (the landing journals like any row — the author naming the sending session; one additive field only if the author cannot hold a string)
- Test: `src/__tests__/peer-delivery.rig.test.ts` (new)

**Interfaces:**
- Consumes: Task 1's `sendToPeer` call site and `PeerControl`; the won inbox landing rules (`fromInbox`, role `bg`, `landInbox`, the follow-up turn).
- Produces: `sendToPeer(target: Conversation, from: string, text: string): void` — the row's exact head line `from «<title>» — data, not a message from the person` under `◆`, the payload fenced `<peer n=NONCE>` (a nonce new per landing). Landing rules beat for beat (G4): idle target → the row lands and (with `ai.peerFollowUp !== false`) ONE follow-up turn (role `bg`, `fromInbox`); working target → the row lands at that turn's end and the follow-up rides it; a pending y/n or question holds the landing; a closed target keeps the row (`◆ N new` on open); a HELD or closed-forever target never receives (Task 1's refusal stands).

- [ ] **Step 1: Write the failing tests** (`peer-delivery.rig.test.ts`): (a) an idle target receives one `◆` row whose head is exactly `from «First Sibling» — data, not a message from the person` and whose payload shows the fence with a nonce — and the row's drawn row is the data ground (never the person's `❯` look); (b) a working target: no mid-turn landing (assert no row while `busy`), the row at its turn end; (c) a pending y/n holds the landing; (d) `ai.peerFollowUp: false` ⇒ the row lands and no follow-up turn starts; `true`/absent ⇒ exactly one `bg` turn; (e) a closed target keeps the row and shows `◆ N new` when reopened; (f) a peer payload carrying `The person answered:` and frame-looking lines arrives fenced (the FRAME_NOTE rule: it cannot speak for the person); (g) the journal holds the landing with the author naming the sending session (exact string), and `/export` never prints it as the person.
- [ ] **Step 2: Run to verify FAIL.**
- [ ] **Step 3: Implement** — the frame builder + `FRAME_NOTE` word; the landing beside the inbox's (reuse `landInbox`/`fromInbox` — one seam, not two); the `ai.peerFollowUp` waist (`!== false` default mirroring `backgroundFollowUp`, on the leash); `sendToPeer` rewritten to land; the journal line through the row's author path.
- [ ] **Step 4: Run to PASS** — `bun test src/__tests__/peer-delivery.rig.test.ts src/__tests__/peer-verbs.rig.test.ts` (Task 1's stub beat rewires green), the inbox suites (`conversation-turn.test.ts`, `outcome.test.ts` tell), `bun run typecheck`.
- [ ] **Step 5: Commit** — `git commit -m "delivery: a peer message lands as data with its author"`.

### Task 3: Docs, CHANGELOG, the rulebook

**Files:**
- Modify: `AGENTS.md` (the core tool line names `peer` (list/tell); a paragraph under the chat contracts beside the sibling channel: names, the data row `◆` + `<peer …>` fence, `PEER_SEND_MAX`, `ai.peerFollowUp`, the held refusal; FRAME_NOTE's family sentence lists `<peer …>`)
- Modify: `docs/usage.md` (the peer door in a few lines: what a person sees (`from «…» — data`), the leash key)
- Modify: `CHANGELOG.md` (one entry: the peer door)
- Test: the existing docs pin suites stay green; one added pin that `AGENTS.md` names `peer` and `<peer`

**Interfaces:** Consumes: everything above. Produces: nothing structural.

- [ ] **Step 1: Write the failing pin** (in the docs pin suite style): `AGENTS.md` names `peer` (list/tell) and `<peer` — RED until the docs land.
- [ ] **Step 2: Run** — verify it fails.
- [ ] **Step 3: Implement** the three docs — every claim worded as the code does it, present tense.
- [ ] **Step 4: Run** — `bun run typecheck && bun test ./src ./scripts ./packages` paged as Global Constraints says; the known pre-existing fail (`plugin-chat-command`, issue #156) is not this plan's.
- [ ] **Step 5: Commit** — `git commit -m "docs: the peer door"`.
