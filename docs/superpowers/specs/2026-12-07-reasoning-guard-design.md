# The reasoning guard: runaway thinking is stopped where it starts

Date: 2026-12-07
Size: small change (one cluster: the round's stream guard and what the round stores), short design.
Approved in conversation: every decision below was ruled by the person on 2026-12-07.

## Intent and why

A long, tool-heavy turn can make the model's thinking run away into repetition
(a multilingual salad, then one filler word ×10 998 to the byte end, 198 861
characters, the whole `max_tokens` budget spent, an empty answer). The loop
guard watches the ANSWER only (`agent.ts:1068`) — the thinking stream passes
untouched — and the episode is then misreported as "cut at the answer budget".
The reproduction is a bare HTTP request; the full evidence, the config levers
and the tiered fixes live in issue #155. This wave implements the code half of
Tier B plus the Tier C telemetry.

## Goals

- **G1 — the thinking stream is guarded.** Exact self-repetition in
  `roundReasoning` stops the round where the run began, keeping the head before
  it (the same rule the answer already has: "a looped answer is stopped where
  the repeat began").
- **G2 — a deterministic length ceiling on one round's kept thinking**
  (24 000 characters). A slow salad that never exact-repeats is cut at the
  ceiling with the same abort.
- **G3 — honest words.** Small thinking + `finish_reason: 'length'` keeps the
  budget line; a runaway says "the thinking ran away (N chars) before any
  answer was written" — never "cut at the answer budget" when it was not.
- **G4 — bounded state.** A runaway's ending is stored as head + note
  (`… [N chars of runaway thinking cut]`), never wholesale; `messages[].parts`
  references the reasoning instead of carrying a second copy.
- **G5 — the recurrence is visible.** The `end` journal event carries
  `reasoningChars` and `maxRepeatRun`, so a regression shows up in aggregate.

## Non-goals

- Config levers (Tier A) — already applied by hand: `ai.models.*.maxTokens
  16000`, `contextWindow` per model, `ai.toolResultMaxChars 12000`.
- Adaptive `max_tokens` fitting, early stubbing of tool results, the gateway
  bug report, the `/models` alias (Tier C 1/2/3/5) — separate work.
- Per-turn token caps (deliberately refused: truncating a turn mid-work hurt
  more than it saved).
- Turning thinking off (deliberately refused).

## Anti-goals

- **No probabilistic detection.** Entropy/n-gram heuristics are refused: false
  positives on legitimate repetition (tables, code listings). Only exact
  self-repetition and a hard length ceiling.
- The guard never eats legitimate text: the kept head is everything before the
  run, and a healthy round is byte-identical to what it is today.
- The stored reasoning's shape stays what readers know (`reasoning` field);
  only its runaway tail becomes a note.

## Constraints (house rules this sits under)

- "A looped answer is stopped where the repeat began" (`AGENTS.md`): the
  reasoning guard restores this sentence for the thinking channel.
- "A failure is reported as a failure, in the failing thing's own words."
- The journal is the host's record; a tool never writes it. The `end` event is
  the host's own row (`journal.ts` vocabulary); `version` unions do not grow
  values where a reader's enum is closed (additive fields only).
- Tests never touch the person's files; paths resolve per call. Comments in
  English, present tense. Commits carry no `Co-Authored-By` trailer.

## Approaches considered

1. Soft detection (entropy, duplicate n-grams) — rejected (anti-goal above).
2. Guard-only without a length cap — rejected: the incident's first 16k were
   coherent prose that never exact-repeated before the salad; a cap is the only
   deterministic catch for that shape.
3. **Chosen: exact-run guard + hard length cap + honest wording + bounded
   storage**, each a few dozen lines against the existing seams (`loopGuard`,
   `agent.ts`'s round assembly, `conversation-turn.ts`'s end handling).

## What is left to the builder

Exact test names beyond the pins below, the wording of the runaway note, and
whether `loop-guard.ts` gains a second instance or a parameter. The plan pins
the signatures and the edits' bounds.
