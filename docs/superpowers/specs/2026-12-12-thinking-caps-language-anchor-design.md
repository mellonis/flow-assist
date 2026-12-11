# Thinking caps and the language anchor — design

Date: 2026-12-12. Scope: the thinking runaway cap, the assistant's language
directive, and one cache figure the OpenAI-compatible wire loses today.

## Intent and why

Three findings from an investigation of recorded turns (17 session journals,
direct probes against the configured gateway) drive this change:

1. A healthy run of thinking passes 24 000 characters. A probe with a real
   journal seed produced 34 681 characters of coherent thinking (11 615
   reasoning tokens, ended on its own, good answer). The run guard's length
   cap (`REASONING_MAX_CHARS`, 24 000) kills such a run mid-flight and, when
   the round has written no answer yet, ends the whole turn as
   `stopped (the thinking ran away ...)`. The cap is one number for every
   model, while the models differ: `coder` runs thinking 2–3× longer than
   `coder-medium` on identical prompts (measured).
2. The assistant's language directive is `Always respond in ${langCode}.` —
   with the two-letter code filled in, `Always respond in ru.` A malformed
   one-liner does not hold the language: in two translation-heavy sessions
   the model switched mid-turn to fluent Chinese/Japanese sentences inside
   Russian turns. A strong anchor does hold: the same models in another host
   with the directive "Always respond in English unless the user explicitly
   asks for another language" show no language drift in 50k messages.
3. The gateway reports prompt-cache writes in
   `usage.prompt_tokens_details.created_cache_tokens`; the OpenAI-compatible
   wire reads only `cached_tokens`, so the "written to cache" figure never
   shows although the data is on the wire.

## Goals

- The thinking length cap is configurable per model, with the current
  24 000 as the default.
- The language directives become fixed anchors: English replies unless the
  person explicitly asks for another language; never a language switch to
  what the context, files or tool output speak; writes follow the reply
  language.
- The cache-write figure is read and shown on the OpenAI-compatible wire.

## Non-goals

- No change to what happens when the cap trips: the round is still cut and
  aborted and a round with no answer still ends its turn (`stopped (the
  thinking ran away ...)`). A softer outcome (keep the turn alive, answer
  without thinking) is deferred by the person ("no for now").
- No garbage/script-mix detector in the run guard. The measured "garbage" is
  coherent text in another language (covered by the anchor) or isolated
  cross-lingual synonym tokens (<2% of rows); true corruption is two
  replacement characters in all recorded data.
- No temperature or sampling fields in requests; the investigation ruled
  them out as the drift cause (neither host sends them).
- No token-denominated enforcement. The guard watches the live stream, where
  only characters are observable; `reasoning_tokens` arrives with usage at
  round end and may be reported, never enforced.

## Constraints

- The cap must be live: enforcement reads accumulated thinking text during
  streaming, so the unit is UTF-16 characters, as every count in the run
  guard today.
- The resolved cap is per request: the round knows its model
  (`opts.model`), the guard must read the cap for that model.
- `ai.*` is the person's leash: the new key is set by the person only; the
  model cannot mark or write it (`config_set` list unchanged).
- Docs and code comments in English, present tense. Conventional commits,
  no Claude trailer.

## Approaches

1. **Per-model `ai.models.<id>.maxThinkingChars` (chosen).** Mirrors the
   existing per-model `maxTokens` and the `answerCeiling` precedence style
   (model entry first, global default after). Trade-off: one more key per
   model to tune — accepted, since the models measurably differ in thinking
   length.
2. **One global `ai.thinkingMaxChars`.** Cheapest, but a single number
   cannot serve a model that thinks 2–3× longer than another; the observed
   problem is exactly the difference between models. Rejected.
3. **Cap in reasoning tokens.** Truthful unit (the gateway reports
   `reasoning_tokens`), but not observable while the stream runs; the guard
   would have to estimate 3–4 chars/token and trip on an estimate.
   Rejected for enforcement.

## Decisions

- **Cap key and precedence.** `ai.models.<id>.maxThinkingChars`, optional,
  positive integer; resolved per request as `the model's entry ?? 24_000`.
  The hard-coded `REASONING_MAX_CHARS` stops being the runtime value and
  keeps only the default's role (exact naming is the builder's).
- **Values for this machine** (the person's `config.local.json`):
  `coder` 48 000; `coder-medium` 24 000; `coder-mini` 24 000.
- **Trip semantics stay exactly as today** (non-goal above): cut at the
  cap, abort the round, `stopped (the thinking ran away (N chars) ...)` and
  the run's kept head stays what the store keeps (`reasoning-cap.ts`).
- **Language directives become fixed anchors** (the person's call: anchor
  English; writes follow the reply language). Both sentences of the base
  prompt and the `languageDirective` used in the subagent head:

  > Always respond in English unless the user explicitly asks for another
  > language. Never switch to another language because the context, files
  > or tool output are written in it.

  and the write directive, where `writeLangDirective` stands today:

  > When you write or persist content — memory, config set/unset, fs, or
  > any write tool — write in the language you are responding in.

  The derivation the person named: with no explicit request for another
  language the reply is English, so the writes are English too; a reply the
  person asked to be in Russian carries Russian writes.
- **`ai.language` / `ai.assistantLanguage` lose all influence** (reading (a)
  of the builder check). `chatLanguage`/`langCode` (`agent.ts:396-405`) are
  removed, their tests deleted or rewritten to pin the anchor wording
  (`system-prompt.test.ts`'s "Always respond in ru" pin becomes the anchor
  text; the `chatLanguage` pins in `agent.test.ts` and
  `one-shot-conversation.e2e.test.ts` go). The keys stay in the schema, and
  `docs/config.md` records that they steer nothing. When either key is set
  in the person's config, the start log gets one `llmConfigNotes`-style
  note saying the key no longer steers the assistant's language — a silent
  flip of reply language on upgrade is the one outcome this avoids (the
  controller's call, from the builder check).
- The stale comments that describe the keyed behavior
  (`agent.ts:2-3`, `agent.ts:397-399`, `src/plugins/assistant.ts:8`) are
  rewritten in the same wave (comment-accuracy constraint).
- **Cache figure.** The OpenAI-compatible usage parser also reads
  `prompt_tokens_details.created_cache_tokens` as `cacheWriteTokens`, so
  `contextFootnote` shows "… written to cache" on this wire as it does on
  the Anthropic one. `cachedTokens` handling is unchanged.

## What is left to the builder

- Exact naming and placement of the default constant and the resolver, and
  where the resolved value enters the round's guard plumbing (`LlmOpts` /
  round opts) — the guard reads `REASONING_MAX_CHARS` at `agent.ts:1143`.
- The config schema node for `maxThinkingChars` (where `ai.models` entries
  are defined) and its `config get/set` behaviour.
- Tests: resolver precedence (model entry over default, default when
  absent); a stream-level test that a long thinking run is cut at the
  configured cap (48 000 under `coder`, 24 000 by default); an usage test
  that `created_cache_tokens` lands in `cacheWriteTokens`; system-prompt
  tests pinning both anchor sentences and the write directive's
  "in the language you are responding in"; the `chatLanguage` pins coming
  out (`agent.test.ts`, `system-prompt.test.ts`,
  `one-shot-conversation.e2e.test.ts`); a `llmConfigNotes` note pinned when
  `ai.language`/`ai.assistantLanguage` is set. The suite runs as
  `bun run typecheck && bun test ./src ./scripts ./packages` in splits when
  memory is tight.
- `docs/config.md` entries and a CHANGELOG line.

## Out of wave, recorded

- A softer trip outcome (the turn survives the cap) — deferred by the person.
- A garbage/script-mix guard in the run guard — deferred; the language
  anchor covers the observed language drift.
- Reporting `reasoning_tokens` in the quiet line — optional, not requested.
