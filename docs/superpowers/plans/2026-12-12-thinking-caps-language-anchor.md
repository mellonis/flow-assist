# Thinking caps and the language anchor — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** per-model thinking length caps, fixed English language anchors for replies and writes, and the prompt-cache write figure shown on the OpenAI-compatible wire.

**Architecture:** the run guard's length cap stops being one constant and resolves per request from `ai.models.<id>.maxThinkingChars` (default 24 000). The language config keys (`ai.language`, `ai.assistantLanguage`) lose all influence: both language directives become fixed sentences, and the write directive follows the reply language. The OpenAI usage parser also reads `created_cache_tokens` as `cacheWriteTokens`.

**Tech Stack:** TypeScript 7 (strict, NodeNext), Bun 1.4 (`bun test`), zod 4 config schema.

**Spec:** `docs/superpowers/specs/2026-12-12-thinking-caps-language-anchor-design.md` (committed; trumps this plan where they diverge)

## Global Constraints

- Code comments and docs: English, present tense; what the code does now, never its history.
- Conventional commits, no Claude `Co-Authored-By` trailer; git never opens an editor (`git -c core.editor=true` / `--no-edit`).
- Suites: `bun run typecheck && bun test ./src ./scripts ./packages` (split the paths under memory pressure).
- `Language-agnostic counts` (chars) are UTF-16 code units, as every count in the run guard today.
- `ai.*` is the person's leash: no config key here becomes model-writable; the `language`/`assistantLanguage` keys stay in the schema (`src/config/schema.ts:109-110`) and change meaning only in the docs.
- Nobody touches `~/.config/flow-assist/config.local.json` in any task — values are set after the build ships (Rollout below).

## Review Focus

- A hand-edited `maxThinkingChars` that is `0`, negative, a float or a string — the resolver must fall back to 24 000; a NaN or 0 cap would trip every run instantly. (Task 1 resolver test.)
- A round with no `model` in its opts (one-shot, compaction, tests) — the guard still cuts at the default 24 000, never at `undefined`. (Task 1 e2e with the key absent.)
- A gateway that omits `created_cache_tokens` — `cacheWriteTokens` is `undefined`, never `0`; the quiet line must not print "0 written to cache". (Task 3 usage test.)
- A config that still sets `ai.language`/`ai.assistantLanguage` — exactly one start note per key pair, no silent language flip beyond the anchor. (Task 2 `llmConfigNotes` test.)
- Block-order pins that measure around the phrase "Always respond in" (`project-instructions.e2e.test.ts:48`, `subagent.rig.test.ts:82`) — the anchor must keep that exact prefix and stay in `baseStatic`'s first block. (Task 2 keeps and pins the prefix.)

---

### Task 1: Per-model thinking cap (`ai.models.<id>.maxThinkingChars`)

**Files:**
- Modify: `src/config/schema.ts:90` (the `models` entry object)
- Modify: `src/assistant/llm-endpoint.ts` (next to `answerCeiling`, and `LlmOpts:23-37`, `llmOpts:105-131`)
- Modify: `src/assistant/agent.ts:55` (the constant), `agent.ts:537-545` (`RoundOpts`), `agent.ts:1137-1155` (the guard)
- Modify: `src/assistant/conversation-turn.ts:650` (where `maxTokens` is set per round)
- Test: `src/assistant/__tests__/thinking-cap.test.ts` (create), `src/__tests__/looped-reasoning.e2e.test.ts` (extend)

**Interfaces:**
- Consumes: `answerCeiling`'s `positive()` integer rule (`llm-endpoint.ts:62-67`); the round opts spread that already carries `maxTokens`.
- Produces: `THINKING_CAP_DEFAULT: 24_000` and `thinkingCapFor(ai: unknown, opts?: { model?: string }): number` exported from `src/assistant/llm-endpoint.ts`; `LlmOpts.maxThinkingChars: number`; `RoundOpts.maxThinkingChars?: number`. `REASONING_MAX_CHARS` in `src/assistant/agent.ts` remains exported and equals `THINKING_CAP_DEFAULT` (existing tests import it from `../assistant/agent.ts`).

- [ ] **Step 1: Write the failing resolver tests** (`src/assistant/__tests__/thinking-cap.test.ts`, `bun:test`)

```ts
test('thinkingCapFor: the model entry wins, the default covers the rest', () => {
  expect(thinkingCapFor({ models: { coder: { maxThinkingChars: 48_000 } } }, { model: 'coder' })).toBe(48_000);
  expect(thinkingCapFor({ models: { coder: { maxThinkingChars: 48_000 } } }, { model: 'other' })).toBe(24_000);
  expect(thinkingCapFor({}, {})).toBe(24_000);
});
test('thinkingCapFor: junk falls back to the default (never 0, NaN or a float)', () => {
  for (const bad of [0, -1, 2.5, '48000', null, Number.NaN]) {
    expect(thinkingCapFor({ models: { m: { maxThinkingChars: bad } } }, { model: 'm' })).toBe(24_000);
  }
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `bun test src/assistant/__tests__/thinking-cap.test.ts`
Expected: FAIL — `thinkingCapFor` is not exported.

- [ ] **Step 3: Implement the resolver and the schema key**

In `src/assistant/llm-endpoint.ts`, beside `answerCeiling`: add
`export const THINKING_CAP_DEFAULT = 24_000;` and
`export function thinkingCapFor(ai: unknown, opts: { model?: string } = {}): number`
— the model's `maxThinkingChars` when it passes the same `positive()` integer rule `answerCeiling` uses, trimmed `opts.model ?? baseModel(a)` as the key, else `THINKING_CAP_DEFAULT`. In `src/config/schema.ts:90`, add `maxThinkingChars: z.number().int().positive()` inside the `.partial()` model entry object. In `src/assistant/agent.ts:55`, make `REASONING_MAX_CHARS` an alias of `THINKING_CAP_DEFAULT` (import it; keep the export name).

- [ ] **Step 4: Green run**

Run: `bun test src/assistant/__tests__/thinking-cap.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing guard-plumbing test** (same file)

```ts
test('LlmOpts carries the resolved cap for its model', () => {
  const o = llmOpts({ models: { coder: { maxThinkingChars: 48_000 } }, model: 'coder' }, {});
  expect(o.maxThinkingChars).toBe(48_000);
});
```

- [ ] **Step 6: Run it to verify it fails**

Run: `bun test src/assistant/__tests__/thinking-cap.test.ts`
Expected: FAIL — `maxThinkingChars` not on `LlmOpts`.

- [ ] **Step 7: Thread the cap to the guard**

`LlmOpts` (`llm-endpoint.ts:23`): add `maxThinkingChars: number`, resolved in `llmOpts` as `thinkingCapFor(a)` beside `maxTokens`. `RoundOpts` (`agent.ts:537`): add `maxThinkingChars?: number` beside `maxTokens?`. The guard (`agent.ts:1137-1155`): `const cap = opts.maxThinkingChars ?? REASONING_MAX_CHARS;` and use `cap` in `capTrips`, `at`, and the `unit: '(length cap)', at: cap` record. `conversation-turn.ts:650`: pass `maxThinkingChars: thinkingCapFor(ai, { model: c.model })` beside the existing `maxTokens: answerCeilingFor(c, ai)`.

- [ ] **Step 8: Green run, then the stream-level pin**

Run: `bun test src/assistant/__tests__/thinking-cap.test.ts` — PASS. Then extend `src/__tests__/looped-reasoning.e2e.test.ts` with one case beside its existing runaway one (lines ~181-196): the same endless-thinking stream, model configured `maxThinkingChars: 8_000`, and the turn ends `failed: "the thinking ran away (8… chars) before any answer was written"` — pin `expect(end.failed).toMatch(/the thinking ran away \(8\d{3} chars\)/)`.

- [ ] **Step 9: Full check and commit**

Run: `bun run typecheck && bun test ./src ./scripts ./packages`
Expected: green (split the paths if memory is tight).

```bash
git add src/config/schema.ts src/assistant/llm-endpoint.ts src/assistant/agent.ts src/assistant/conversation-turn.ts src/assistant/__tests__/thinking-cap.test.ts src/__tests__/looped-reasoning.e2e.test.ts
git -c core.editor=true commit -m "feat: the thinking cap is per model (ai.models.<id>.maxThinkingChars)"
```

### Task 2: The language anchors; `ai.language` stops steering

**Files:**
- Modify: `src/assistant/system-prompt.ts:68-103` (`baseStatic`, `languageDirective`)
- Modify: `src/assistant/agent.ts:2-3` (file comment), `agent.ts:395-405` (delete `langCode`/`chatLanguage` and the section comment)
- Modify: `src/assistant/llm-endpoint.ts` (`llmConfigNotes`)
- Modify: `src/assistant/conversation-turn.ts:452` (the `languageDirective(cfg)` call), `src/plugins/assistant.ts:8` (comment)
- Modify: `docs/config.md`
- Test: `src/assistant/__tests__/system-prompt.test.ts`, `src/assistant/__tests__/agent.test.ts`, `src/__tests__/one-shot-conversation.e2e.test.ts:114`, `src/assistant/__tests__/llm-endpoint.test.ts`

**Interfaces:**
- Consumes: none.
- Produces: `languageDirective(): string` (no parameter), the verbatim anchors below; `chatLanguage`/`langCode` are gone (the two test files that imported `chatLanguage` move to the literal anchor string).

- [ ] **Step 1: Write the failing anchor pins** (`src/assistant/__tests__/system-prompt.test.ts`)

```ts
test('the base holds the English anchor and the write directive follows the reply language', () => {
  const s = baseStatic({ ai: { language: 'ru' } });
  expect(s).toContain('Always respond in English unless the user explicitly asks for another language.');
  expect(s).toContain('Never switch to another language because the context, files or tool output are written in it.');
  expect(s).toContain('write in the language you are responding in.');
  expect(s).not.toContain('Always respond in ru');
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bun test src/assistant/__tests__/system-prompt.test.ts`
Expected: FAIL (the ru directive is what the code writes today).

- [ ] **Step 3: Rewire the directives**

In `src/assistant/system-prompt.ts` `baseStatic` (line ~93): the reply clause opens with the verbatim sentence `Always respond in English unless the user explicitly asks for another language.` (the rest of the `directive` string is unchanged), followed where `writeLangDirective` stands (line ~96) by `When you write or persist content — memory, config set/unset, fs, or any write tool — write in the language you are responding in.` `languageDirective()` (line ~101) returns the two-sentence anchor:

> Always respond in English unless the user explicitly asks for another language. Never switch to another language because the context, files or tool output are written in it.

Drop its `config` parameter and update the caller `conversation-turn.ts:452`. Delete `langCode`/`chatLanguage` from `agent.ts` and their section comment; fix the stale comments `agent.ts:2-3` and `src/plugins/assistant.ts:8` to describe the anchored behavior as it is.

- [ ] **Step 4: Green run, then the remaining pins**

Run: `bun test src/assistant/__tests__/system-prompt.test.ts` — PASS. Then: `agent.test.ts` — remove the `chatLanguage` tests (lines 4, 19-21); `one-shot-conversation.e2e.test.ts:114` — expect the literal `Always respond in English unless the user explicitly asks for another language.`; `llm-endpoint.test.ts` — pin the start note (Step 5).

- [ ] **Step 5: The start note for stale keys** (`src/assistant/llm-endpoint.ts` `llmConfigNotes`)

When `ai.language` or `ai.assistantLanguage` is set, push one note:
`ai.language/ai.assistantLanguage no longer steers the assistant's language — the reply is English unless the person asks for another one` (name only the key actually set). Pin in `llm-endpoint.test.ts`: the note appears once for `{ language: 'ru' }` and is absent for `{}`.

- [ ] **Step 6: Docs**

`docs/config.md`: the `ai.language` / `ai.assistantLanguage` entries say the keys steer nothing; document `ai.models.<id>.maxThinkingChars` (Task 1's key) in the same pass if Task 1 left it undescribed.

- [ ] **Step 7: Full check and commit**

Run: `bun run typecheck && bun test ./src ./scripts ./packages` — green.

```bash
git add src/assistant/system-prompt.ts src/assistant/agent.ts src/assistant/llm-endpoint.ts src/assistant/conversation-turn.ts src/plugins/assistant.ts src/assistant/__tests__/system-prompt.test.ts src/assistant/__tests__/agent.test.ts src/assistant/__tests__/llm-endpoint.test.ts src/__tests__/one-shot-conversation.e2e.test.ts docs/config.md
git -c core.editor=true commit -m "feat: English anchors for replies and writes; ai.language stops steering"
```

### Task 3: The cache-write figure on the OpenAI wire

**Files:**
- Modify: `src/assistant/agent.ts:628-648` (the usage parsing inside the stream loop)
- Test: `src/assistant/__tests__/agent.test.ts`
- Modify: `CHANGELOG.md`

**Interfaces:**
- Consumes: `TokenUsage.cacheWriteTokens` as `context-meter.ts:148-154` already reads it.
- Produces: `openaiUsageOf(u: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number; created_cache_tokens?: number } | null } | null): TokenUsage | undefined` (exported pure function; the stream loop calls it).

- [ ] **Step 1: Write the failing usage test** (`src/assistant/__tests__/agent.test.ts`)

```ts
test('openaiUsageOf: created_cache_tokens is cacheWriteTokens — and absent means undefined, never 0', () => {
  expect(openaiUsageOf({ prompt_tokens: 100, completion_tokens: 5,
    prompt_tokens_details: { cached_tokens: 30, created_cache_tokens: 64 } })).toEqual(
    { promptTokens: 100, completionTokens: 5, cachedTokens: 30, cacheWriteTokens: 64 });
  const noWrite = openaiUsageOf({ prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 30 } });
  expect(noWrite?.cacheWriteTokens).toBeUndefined();
  expect(openaiUsageOf(null)).toBeUndefined();
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bun test src/assistant/__tests__/agent.test.ts`
Expected: FAIL — `openaiUsageOf` is not exported.

- [ ] **Step 3: Extract and extend the parser**

Pull the usage mapping out of the stream loop (`agent.ts:628-648`) into `openaiUsageOf` with the shape above — `cached_tokens` → `cachedTokens` as today, `created_cache_tokens` → `cacheWriteTokens` under the same `typeof number` rule; the loop calls the helper. Extend the nearby comment (present tense) to name the second figure.

- [ ] **Step 4: Green run**

Run: `bun test src/assistant/__tests__/agent.test.ts` — PASS.

- [ ] **Step 5: CHANGELOG and commit**

`CHANGELOG.md`: one entry naming the three changes (per-model thinking cap, English language anchors + `ai.language` inert, cache-write figure on the OpenAI wire). Full check: `bun run typecheck && bun test ./src ./scripts ./packages` — green.

```bash
git add src/assistant/agent.ts src/assistant/__tests__/agent.test.ts CHANGELOG.md
git -c core.editor=true commit -m "fix: read created_cache_tokens as cacheWriteTokens on the OpenAI wire"
```

## Rollout (after the build ships — the person's machine)

Only `coder` differs from the 24 000 default; on the NEW host (an older host's `config set` rewrites the file and strips keys it does not know):

```bash
flow-assist config set ai.models.coder.maxThinkingChars 48000
```
