# Named Model Providers (`ai.providers`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the flat `ai.provider/baseUrl/tokenEnv/model/models/roles` keys with a providers map — `ai.providers.<id>` (wire, baseUrl, tokenEnv, `base` fields, models catalogue) with role marks over the enum `default | fast | deep`, a grouped `/model` picker, per-provider gate/discovery/secrets, and per-model image modalities.

**Architecture:** One resolution path in `src/assistant/llm-endpoint.ts` (`resolveRef` → `llmOptsFor`; `llmOpts` becomes its ref-less case). Model identity is marks on catalogue entries (a mark follows renames where a string key would break). The schema carries the invariants and they are re-checked at `config set`/`unset` time. The upgrade is manual: flat keys are dropped, one start line names them.

**Tech Stack:** TypeScript 7.0.2 (native `tsc`), Bun 1.4 (`bun test`), zod 4, React 19 (plugin surfaces untouched).

**Spec:** `docs/superpowers/specs/2026-12-15-ai-providers-design.md` (APPROVED 2026-12-15)

## Global Constraints

- Gate from repo root: `bun run typecheck && bun run test:gate` — must pass; the suite runs with `plugins-available/` empty (a host test never loads a real plugin). Known red #156 is counted apart by the gate, never blended.
- Comments and doc text in English, present tense; no history comments ("used to", "was renamed") — history lives in CHANGELOG.md only.
- No HOST_API bump: plugin-facing API, hook shapes, `docs/plugins.md` untouched. Everything under `ai` stays on the model's leash (`isLeashKey`) — no new `modelMaySet`/`modelMaySave` marks.
- The role enum is exactly `'default' | 'fast' | 'deep'`. The provider mark is `default: z.literal(true).optional()` — true-only; absence is "not the default"; an explicit `false` is refused.
- Provider ids never contain `/` (schema regex `^[^/]+$`).
- The whole `providers` node is `.register(appliesOnRestart, {})`.
- Sessions' `model` field stays `string` (a ref) — no session-shape change; old bare ids resolve against the marked-default provider.
- Docs land in the same commit as the code they describe: `docs/config.md`, `docs/internal/agents/model-wire-spec.md`, the `config_schema` key text in `src/loader/tools-core.ts`, `CHANGELOG.md`.
- Commits: no Co-Authored-By trailers; author is the configured `mellonis@yandex.ru`.
- Secrets: values are never logged or journaled; `redactSecrets`/`SecretSet` behavior only grows (more token variables named).

## Review Focus

1. **A ref naming a provider that was removed/renamed mid-run** (config edited while sessions live) — the next request and every child start degrade with one readable note and the work goes on; never a throw, never a silent wrong endpoint. Pinned by: Task 1 (resolveRef unknown-provider test), Task 3 (roleStart degrade test), Task 4 (llmOptsFor unknown-provider test).
2. **An old session restored with a bare id that only a non-default catalogue carries** — the picker never offers it (`no model or role … here`) and the request fails in the endpoint's own words; the failure is the report. Pinned by: Task 3 (modelChoice refusal test), Task 4 (bare-id-on-wrong-provider resolution test).
3. **Two providers each holding the same role** — a child on EITHER provider gets ITS provider's holder, never the other's; the schema refuses two holders in ONE provider. Pinned by: Task 3 (scoped roleStart test), Task 5 (per-provider refinement test).
4. **A hand-edited settings file with two `default: true` providers (or zero)** — the guard asks before it applies and `config set`/`unset` refuse at write time; an invalid record is never written. Pinned by: Task 5 (refinement tests + set-time refusal tests).
5. **An image attached while the conversation runs a text-only model** — refused/named at attach and at the per-request conversion (`[image not sent: …]`), never a 400 from the API; `ai.images.enabled false` still wins. Pinned by: Task 9 (resolveImage gate test + attach refusal test).

---

### Task 1: Ref resolution and `llmOptsFor` (new code beside `llmOpts`)

**Files:**
- Modify: `src/assistant/llm-endpoint.ts`
- Test: `src/assistant/__tests__/llm-endpoint.test.ts`

**Interfaces:**
- Produces (Tasks 2, 4, 6, 7, 8 rely on these):
  - `export function markedDefaultId(ai: unknown): string | undefined` — the id of the provider carrying `default: true`; first in key order if several; `undefined` when none or no `providers`.
  - `export function firstModel(ai: unknown): { provider: string | undefined; id: string } | undefined` — the entry carrying `role: 'default'` anywhere in the map, as `{provider, id}`; `undefined` when no entry carries it (no fallback to a provider's first catalogue model — the design floor: no marked first model, no model id sent).
  - `export function resolveRef(ai: unknown, ref: string): { provider?: string; id: string }` — trim; contains `/` and the text before the FIRST `/` names a provider → `{provider, id: rest}`; otherwise `{id: ref}` (bare = the marked-default provider at resolution time).
  - `export function providerEntry(ai: unknown, id: string | undefined): Record<string, unknown> | undefined` — `ai.providers.<id>`.
  - `export function llmOptsFor(ai: unknown, env: Record<string, string | undefined>, ref: string | undefined): LlmOpts`
- Consumes: today's `LlmOpts`, `ANTHROPIC_BASE_URL`, `RETRIES_DEFAULT`/`RETRY_DELAY_DEFAULT`/`SILENCE_*` (`llm-endpoint.ts:12-55`).

- [ ] **Step 1: Write the failing tests** in `llm-endpoint.test.ts` (new describe block; `ai` fixtures in the NEW shape):

```ts
const PROVIDERS = { providers: {
  RWB:  { default: true, wire: 'openai', baseUrl: 'https://rwb/v1', tokenEnv: 'T1',
          models: { coder: { role: 'default', contextWindow: 512000 }, mini: { role: 'fast' } } },
  RWB2: { wire: 'openai', baseUrl: 'https://rwb2/v1', tokenEnv: 'T2',
          models: { big: { role: 'deep', contextWindow: 1048576 } } },
} };
// markedDefaultId(PROVIDERS) === 'RWB'; markedDefaultId({}) === undefined
// firstModel(PROVIDERS) === { provider: 'RWB', id: 'coder' }; firstModel({}) === undefined
// a map with NO role:'default' carrier (drop the mark from coder): firstModel undefined —
// and llmOptsFor(that map, env, undefined) sends NO model id (model undefined), the design floor
// resolveRef(PROVIDERS, 'RWB2/big') === { provider: 'RWB2', id: 'big' }
// resolveRef(PROVIDERS, 'mini')     === { id: 'mini' }              (bare)
// resolveRef(PROVIDERS, 'RWB/coder') === { provider: 'RWB', id: 'coder' }
// resolveRef({}, 'x/y')             === { id: 'x/y' }              (no providers — whole string is a bare id)
// llmOptsFor(PROVIDERS, { T2: 'tok2' }, 'RWB2/big') === { provider: 'openai', baseUrl: 'https://rwb2/v1', model: 'big', token: 'tok2', tokenEnv: 'T2', maxTokens: 32000, maxThinkingChars: 24000, retries: 10, retryDelay: 3, silence: { first: 300, between: 60 } }
// llmOptsFor(PROVIDERS, { T1: 't1' }, 'mini')  — bare id on the marked provider: baseUrl https://rwb/v1, token t1, tokenEnv 'T1'
// llmOptsFor(PROVIDERS, {}, undefined) — no role:'default' carrier… here RWB/coder IS the carrier: same as firstModel's ref; model 'coder'
// llmOptsFor({ providers: { A: { wire: 'anthropic' } }, }, {}, undefined) — no default mark, no first model: provider 'openai', tokenEnv 'LLM_TOKEN', no baseUrl, no model (the no-provider floor)
// llmOptsFor(PROVIDERS, {}, 'GONE/x') — unknown provider: falls back to the marked-default entry (RWB) with model kept as the ref string 'GONE/x'
// an entry with wire 'anthropic' and no tokenEnv: tokenEnv 'ANTHROPIC_API_KEY', baseUrl defaults to ANTHROPIC_BASE_URL when unset
```

- [ ] **Step 2: Run** `bun test src/assistant/__tests__/llm-endpoint.test.ts` — Expected: FAIL (functions not defined).
- [ ] **Step 3: Implement** the five exports in `llm-endpoint.ts`. `llmOptsFor` reads the entry's `wire` (anything but `'anthropic'` → `'openai'`, as `providerOf` reads today), `baseUrl`, `tokenEnv` (wire default when unset), token from `env[tokenEnv]`, model id from the ref; `maxTokens`/`maxThinkingChars` come from today's `answerCeiling(ai, { model: refString })` / `thinkingCapFor(ai, { model: refString })` (still flat-reading this task — Task 2 makes them ref-aware); `retries`/`retryDelay`/`silence` stay global (`ai.*`). Unknown provider (or no marked default) → the no-provider defaults with the ref kept as the model id.
- [ ] **Step 4: Run** the file — Expected: PASS. `llmOpts` is untouched; every other suite still green (`bun test src/assistant/__tests__/llm-endpoint.test.ts src/assistant/__tests__/model-roles.test.ts`).
- [ ] **Step 5: Commit** `feat(llm): resolveRef + llmOptsFor beside llmOpts (providers shape)`.

### Task 2: Ref-aware catalogue ladder and `withModel(ai, opts, ref)`

**Files:**
- Modify: `src/assistant/llm-endpoint.ts` (`modelWindow` :38→def in model-roles; `answerCeiling` :78; `thinkingCapFor` :97; `withModel` :177), `src/assistant/model-roles.ts` (`modelWindow`), `src/assistant/thinking.ts` (`effortChoices` :43, `thinkingOf` :51, `effortLevel` :75)
- Modify (call sites): `src/assistant/conversation-turn.ts:639,1487`, `src/assistant/conversation.ts:1904`, `src/runtime/services.ts:321-328`, `src/assistant/conversation-turn.ts:377-388` (`answerCeilingFor`/`retryCeilingFor`)
- Test: `src/assistant/__tests__/llm-endpoint.test.ts`, `src/assistant/__tests__/thinking-cap.test.ts`, `src/assistant/__tests__/model-roles.test.ts`

**Interfaces:**
- Produces:
  - `export function withModel(ai: unknown, opts: LlmOpts, ref: string | undefined): LlmOpts` — `ref` undefined/empty → `opts` unchanged; else resolve (`resolveRef`; undefined provider → `markedDefaultId`), entry found → override `provider`/`baseUrl`/`token`/`tokenEnv`/`model` from the entry (+ env), and recompute `maxTokens`/`maxThinkingChars` from the ref's catalogue; entry not found → `opts` with `model: ref` (today's behavior).
  - `modelWindow(ai, model?: string)`, `answerCeiling(ai, opts?)`, `thinkingCapFor(ai, opts?)` — the `model` argument is now a REF; each resolves entry → provider `base` → global `ai.*` → built-in (`modelWindow`: entry `contextWindow` → base → `ai.contextWindow` → 200000; `answerCeiling`: `ai.maxTokens` → entry/base `maxTokens` → room; `thinkingCapFor`: entry/base → 24000). `base` never carries `role`/`name`/`input`.
  - `thinking.ts`'s three functions take the ref and read the ref's entry+base for `reasoning`/`effort`.
- Consumes: Task 1's `resolveRef`/`markedDefaultId`/`firstModel`.

- [ ] **Step 1: Write the failing tests**: ladder tests (entry over base over global over built-in, per field; `role`/`name` never inherited); `withModel(ai, opts, 'RWB2/big')` switches provider+baseUrl+token+model on a PROVIDERS fixture; `withModel(ai, opts, undefined)` returns `opts` unchanged; `withModel(ai, opts, 'GONE/x')` keeps opts, sets the model id.
- [ ] **Step 2: Run** the three test files — Expected: FAIL.
- [ ] **Step 3: Implement** the ladder (one internal helper `entryField(ai, ref, field)` in `model-roles.ts`, returning the value and its rung `'model' | 'base' | 'ai' | 'built-in'` — Task 5's provenance reuses the rung) and the new `withModel`.
- [ ] **Step 4: Switch the call sites**: `conversation-turn.ts:639` → `const llm = withModel(ai, llmOpts(ai), c.model)`; `:1487` → `withModel(ai, llmOpts(ai), c.model)`; `conversation.ts:1904` → same shape; `services.ts:321-328` → spread `...withModel(config.ai, llmOpts(config.ai), typeof opts?.model === 'string' ? opts.model : undefined)` and pass the same ref to `answerCeiling`/`thinkingCapFor`. `answerCeilingFor`/`retryCeilingFor` already pass `c.model` — now a ref; `baseModel(ai)` still flat-reads `ai.model` here (Task 3 changes its semantics).
- [ ] **Step 5: Run** `bun test src/assistant src/runtime` — Expected: PASS (rigs still run: bare ids with no providers resolve as today).
- [ ] **Step 6: Commit** `feat(llm): ref-aware catalogue ladder and withModel(ai, opts, ref)`.

### Task 3: model-roles by mark — baseModel, scoped roles, attributed rows

**Files:**
- Modify: `src/assistant/model-roles.ts`, `src/assistant/agent-model.ts:53`, `src/assistant/conversation-turn.ts:305,388`, `src/assistant/pipeline-recovery.ts:394`, `src/assistant/pipeline-runs.ts:567`, `src/loader/tools-core.ts:931`, `src/plugins/assistant.ts:3345,3398,3413,3972`, `src/server/local.ts:1641,1645`, `src/assistant/llm-endpoint.ts:82,99` (baseModel callers), `src/assistant/conversation.ts:2702-2703`
- Test: `src/assistant/__tests__/model-roles.test.ts`

**Interfaces:**
- Produces:
  - `baseModel(ai): string | undefined` — the FIRST MODEL's ref: the entry carrying `role: 'default'`, as `id` when its provider is the marked-default one, else `id/model`. Same name, new semantics.
  - `roleModel(ai, role, provider?: string): string | undefined` — the model id carrying `role` WITHIN `provider` (default-marked provider when absent); `undefined` when that provider holds none.
  - `roleStart(ai, role, provider?: string): { model?: string; note?: string }` — held → `{ model: refOf(provider, id) }`; unheld → the note `role "<role>" is not held here (<provider>) — using the conversation's model`.
  - `modelRows(ai, scope?: string): ModelRow[]` — `ModelRow` gains `provider?: string; providerName?: string; role?: string`. Order: the reset row (label `default (<name · providerName>)` of the first model), then the scope provider's catalogue ids as bare rows (label `name` + role mark ` · <role>`, `providerName` set), then each other provider's rows as refs in key order. `scope` = the asking conversation's provider (marked-default when absent).
  - `modelChoice(ai, asked, scope?: string)` — the reset word, a role word resolved within the scope (via `roleModel`), a ref; unknown → the existing error shape.
  - `conversation.providerOf(): string | undefined` on `Conversation` — `resolveRef(ai, this.model ?? baseModel(ai)).provider ?? markedDefaultId(ai)` (`conversation.ts`, beside `effectiveModel`).
- Consumes: Task 1's `resolveRef`/`markedDefaultId`; Task 2's ladder.

- [ ] **Step 1: Write the failing tests** in `model-roles.test.ts` (rewrite for marks; fixtures in the new shape): `baseModel` returns the marked model's ref (bare on the default provider, `id/model` elsewhere); `roleModel`/`roleStart` scoped — two providers each holding `fast` resolve to their OWN holders; unheld → the note, no model; `modelRows` order/attribution (reset, scope rows bare with marks, others as refs); `modelChoice` accepts role words within scope and refs, refuses unknowns.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** in `model-roles.ts`; keep `RESET = 'default'` reserved as today.
- [ ] **Step 4: Switch the call sites**: every `roleStart(ai, role)` gains the scope — `agent-model.ts:53` takes it from the starter (a new optional `provider?: () => string | undefined` on `AgentStarter`, fed by the callers at `tools-core.ts:931`/`conversation-turn.ts:305`/`pipeline-*` from the starting conversation's `providerOf()`); `plugins/assistant.ts:3345,3398,3413,3972` and `server/local.ts:1641,1645` pass the live conversation's scope (`target().providerOf()`); `conversation.ts:2702` `effectiveModel()` stays `this.model ?? baseModel(ai)` (now a ref); `conversation-turn.ts:388`/`conversation.ts:2703` pass refs as they already do.
- [ ] **Step 5: Run** `bun test src/assistant src/loader src/plugins src/server` — Expected: PASS.
- [ ] **Step 6: Commit** `feat(models): roles by mark scoped to the provider; baseModel is the first model's ref`.

### Task 4: `llmOpts` cutover, secrets, notes — and the suite moves to the new shape

**Files:**
- Modify: `src/assistant/llm-endpoint.ts` (`llmOpts` :143 becomes `llmOptsFor(ai, env, undefined)`; drop `providerOf`; `llmConfigNotes` :112 walks providers), `src/assistant/secrets.ts:66`, test helpers `src/__tests__/helpers/scripted.ts:421`, `src/__tests__/helpers/conversation.ts:90`
- Modify (test ripple, grep-driven): `src/assistant/__tests__/anthropic.test.ts:257-278`, `llm-retry.test.ts:566-577`, `thinking-cap.test.ts:27`, `model-roles.test.ts:123-128`, and every e2e with a custom `ai:` block (`recall.e2e`, `queue-mid-turn.rig`, `sessions.e2e:527`, `tool-images.e2e:134`, `context-meter.test:268`, `auto-compact.e2e:27`, `btw-answer.test:19`, `chat-context.e2e:281`, …)
- Test: the files above.

**Interfaces:**
- Produces: `export function providerTokenEnvs(ai: unknown, env: Record<string, string | undefined>): string[]` — the marked-default resolution's `tokenEnv` plus every entry's `tokenEnv` (deduped); `secrets.ts` unions it into `named`.
- `llmConfigNotes(ai)` — per provider entry: unknown `wire` note; the anthropic `budgetTokens` note per anthropic-wire entry; the stale `ai.language` note stays.

- [ ] **Step 1: Write the failing tests**: rewrite `anthropic.test.ts:257-278`'s `llmOpts` block for `llmOptsFor`/providers fixtures (same expectations, new shape — including the no-provider floor `llmOpts({}, {})`); a secrets test with two providers' `tokenEnv` both landing in `set.names`; an `llmConfigNotes` test (unknown wire on ONE provider names it).
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement**: `llmOpts` → one-line delegation to `llmOptsFor(ai, env, undefined)`; delete `providerOf`; `llmConfigNotes` loop; `providerTokenEnvs` + the `secrets.ts:66` union.
- [ ] **Step 4: Flip the helpers** to the new shape — `scripted.ts:421` and `conversation.ts:90`: `ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, model: 'scripted', toolLoading: 'all' }` (keep `process.env.LLM_TOKEN`).
- [ ] **Step 5: Sweep the ripple**: `grep -rn "provider: 'anthropic'\|provider: 'openai'" src --include='*.test.ts'` and `grep -rn "ai: {" src/__tests__` — move each custom `ai` block into `providers.default` (or a named provider when the test means a second endpoint). An `ai.provider: 'anthropic'` block becomes `providers: { default: { default: true, wire: 'anthropic', … } }`.
- [ ] **Step 6: Run** `bun run typecheck && bun test src` — Expected: PASS (the full suite; fix what the sweep missed until green).
- [ ] **Step 7: Commit** `feat(llm): llmOpts resolves the providers map; the suite speaks the new shape`.

### Task 5: Schema rewrite, invariants at set time, provenance

**Files:**
- Modify: `src/config/schema.ts:71-118` (the `ai` object), `src/config/load.ts` (`setConfigValue` :570, `unsetConfigValue` :602, `configSource` :543-550), `src/assistant/model-roles.ts` (`ladderSource`)
- Test: `src/config/__tests__/session.test.ts`, new `src/config/__tests__/providers-schema.test.ts`

**Interfaces:**
- Produces:
  - The `ai` object: `providers: z.record(z.string().regex(/^[^/]+$/), PROVIDER_ENTRY).superRefine(invariants).register(appliesOnRestart, {}).optional()` where `PROVIDER_ENTRY = z.object({ default: z.literal(true).optional(), name: z.string().optional(), wire: z.enum(['openai','anthropic']).optional(), baseUrl: z.string().optional(), tokenEnv: z.string().optional(), base: META.partial().optional(), models: z.record(z.string(), MODEL_ENTRY.partial()).optional() })`, `META = z.object({ contextWindow: int.positive(), maxTokens: int.positive(), maxThinkingChars: int.positive(), effort: z.string(), reasoning: z.enum(['effort','toggle']) })`, `MODEL_ENTRY = META.extend({ role: z.enum(['default','fast','deep']), name: z.string(), input: z.array(z.enum(['text','image'])) })`. The flat `provider`/`baseUrl`/`tokenEnv`/`model`/`models`/`roles` keys are DELETED. Verify `.superRefine(...).register(...)` chains in zod 4 — if `register` is not on the refined type, wrap: put the mark registration on the parent `ai` object's `providers` node via `configMarks`' ancestor walk being tested anyway (Step 3's test decides).
  - `invariants(val, ctx)`: zero marked → issue `ai.providers marks none — exactly one provider must carry default: true`; ≥2 → `ai.providers marks N defaults (<ids joined) — exactly one`; per provider per non-`default` role value, ≥2 holders → `ai.providers.<id> marks N models with role "<role>" — at most one per provider`; `role: 'default'` ≥2 across the map → `ai.providers marks N first models (<refs>) — at most one`.
  - `ladderSource(ai, ref, field): 'model' | 'base' | 'ai' | 'built-in'` in `model-roles.ts` — which rung a catalogue field resolves from (reuses Task 2's `entryField`).
  - `configSource(config, key)` — for a key matching `ai.providers.<id>.models.<m>.<field>` or `…base.<field>` whose value is `undefined`: return the ladder word (`via ai.providers.<id>.base` / `via ai.<global>` / `built-in`). Set values keep today's layer words.
- Consumes: Task 2's `entryField`; the note that `configMarks` restart IS inherited along the path (`load.ts:747`) — the node registration reaches every leaf.

- [ ] **Step 1: Write the failing tests** (`providers-schema.test.ts`): exactly-one refinement (zero/two refused with the readable issue, one accepted, explicit `default: false` refused, a provider id with `/` refused); role refinements (two `default`-role models across the map refused; two same-role models in ONE provider refused with the provider+role named; the same role held in each of two providers accepted); a config with no `providers` key valid. In `session.test.ts`: `setConfigValue` under `ai.providers` re-checks the whole `ai` subtree over the post-write value — marking a second `default: true` refuses (`{ok: false, error}` naming the ids) and writes nothing; `unsetConfigValue` removing the only mark refuses; a legal set passes and lands.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** the schema shapes and `invariants`; in `setConfigValue`/`unsetConfigValue`, after the existing leaf check and before any write: when `key === 'ai' || key.startsWith('ai.')`, re-parse the post-write `ai` value with `hostConfigSchema.shape.ai` and on issues return `{ ok: false, error: firstIssueMessage }` (build the post-write value with `setDeep` on a `structuredClone` of `configValueView(config)` for `set`, and the un-set view for `unset`).
- [ ] **Step 4: Provenance**: extend `configSource` with the ladder rung for unset catalogue leaves; pin with a test (`config get` words: `via ai.providers.RWB2.base`, `via ai.contextWindow`, `built-in`).
- [ ] **Step 5: Run** `bun test src/config` — Expected: PASS.
- [ ] **Step 6: Commit** `feat(config): providers schema with marker invariants, checked at set time; ladder provenance`.

### Task 6: The gate — two tiers and the flat-keys line

**Files:**
- Modify: `src/config/load.ts:950-972` (`configWarnings`)
- Test: new `src/config/__tests__/gate.test.ts`

**Interfaces:**
- `configWarnings(config)` returns refusal lines only; the per-provider failures of NON-default providers are NOTES and go to `llmConfigNotes` (Task 4's loop — a provider whose `baseUrl`/token is missing gets one line there; `app.tsx:530` prints them).
- Refusal lines: the schema parse issues (as today); the flat-keys line — `config: ai.provider/ai.baseUrl/ai.tokenEnv/ai.model/ai.models/ai.roles are gone — move them to ai.providers.default (docs/config.md)` when any of those keys sits in `config.ai`; the marked-default provider's line — `config: the default provider (ai.providers.<id>) is not fully configured — set its baseUrl and the token env (tokenEnv, default <resolved>); chat/prompt need both` when its `baseUrl` or token is missing (no providers at all → the same line with `ai.providers.default`). The model id is no longer a gate condition (the design's unset-first-model floor); the line suggests `…models.<id>` instead.

- [ ] **Step 1: Write the failing tests** (`gate.test.ts`, pure over `configWarnings`): old-shape file → the flat-keys line AND the not-configured line (both); new-shape valid → `[]`; new-shape with the default provider's token missing → the default line; a second provider missing everything → NOT in `configWarnings` (it is a note — asserted via `llmConfigNotes` containing it).
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** in `configWarnings` (detection: the six flat key names present in `config.ai`; the default tier via `llmOpts(ai)` exactly as today, wording updated; drop the `!llm.model` condition). Add the per-provider note lines to `llmConfigNotes`' provider loop.
- [ ] **Step 4: Run** `bun test src/config src/runtime` (`app.tsx:530` consumes `llmConfigNotes`) — Expected: PASS.
- [ ] **Step 5: Commit** `feat(config): the gate in two tiers; flat keys named once at start`.

### Task 7: Discovery per provider

**Files:**
- Modify: `src/assistant/model-discovery.ts` (`discoverModelLimits` :129, `fillModelLimits` :85)
- Test: `src/assistant/__tests__/model-discovery.test.ts`

**Interfaces:**
- `discoverModelLimits(ai, opts)` — loops EVERY entry of `ai.providers` (the marked-default first): `GET <entry.baseUrl>/models` with `Bearer env[entry.tokenEnv]`, fills THAT entry's `models` catalogue under today's rules (a person-set key — in the entry or its `base` — is never filled over; the fill capped; `DISCOVERY_TIMEOUT_MS`); a failing provider is logged once in its own words and never blocks the others. No providers → today's single-endpoint behavior against the no-provider defaults.
- The fill's note wording keeps `limits from the endpoint's /models` and names the provider (`ai.providers.<id>`).

- [ ] **Step 1: Write the failing tests**: two providers, two different `baseUrl`s — the fake `fetch` records both URLs and BOTH auth headers (per-provider `tokenEnv`); a person-set `contextWindow` in one entry is never filled over while the other entry's missing fields fill; one provider's endpoint 500s — its note lands, the other still fills; no `providers` key → today's single-endpoint path unchanged.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** the loop (the existing `parseModelCatalog`/`fillModelLimits` per entry; `fillModelLimits` gains the entry argument).
- [ ] **Step 4: Run** `bun test src/assistant/__tests__/model-discovery.test.ts` and the `main.ts` call sites' suites — Expected: PASS (`main.ts:298,308,336` unchanged).
- [ ] **Step 5: Commit** `feat(discovery): each provider's catalogue filled from its own /models`.

### Task 8: The `/model` surfaces — grouped panel, scoped choice

**Files:**
- Modify: `src/plugins/assistant.ts:1495-1498` (Tab `values`), `:3343-3358` (set path scope), `:3393-3418` (the bare `/model` PanelSpec), `src/server/local.ts:1637-1653` (`setModel` scope)
- Test: `src/assistant/__tests__/model-roles.test.ts` (rows already attributed — Task 3); a UI-frames check via `scripts/ui-frames.ts` is optional and manual.

**Interfaces:**
- Consumes: Task 3's `modelRows(ai, scope)` / `modelChoice(ai, asked, scope)`; `PanelRow` with `kind: 'group'` (`command-panel.ts:13-24` — drawn dim, no key runs on it).
- The bare `/model` panel's `rows()` builds: the reset row first (`id: 'default'`, text `default (Coder · RWB LLM)` — the first model by its and its provider's `name`, ids when unset), then per provider in key order — the marked-default FIRST — a group header `{ id: 'group:<pid>', text: <providerName> + (marked ? ' · default' : ''), kind: 'group' }` followed by that provider's model rows `{ id: r.name (the typeable ref/bare id), text: <model name> + (r.role ? ` · ${r.role}` : ''), detail: r.window ? short(r.window) : undefined, tone: r.model === snap.modelSet ? 'ok' : undefined }`. An empty catalogue still shows its header.
- The Tab `values` list (`:1498`) stays a flat `ArgValue[]` (no group support in `ListRow`) in `modelRows` order — labels already carry the provider name.
- Scope: both `setModel` paths pass `conversation.providerOf()` into `modelChoice`.

- [ ] **Step 1: Write the failing test** — a small pure helper `modelPanelRows(ai, scope, modelSet): PanelRow[]` extracted beside the panel code (so the grouping is unit-tested): reset row, group headers in order with the mark said, model rows with marks and windows, empty-catalogue header. Place it in `src/plugins/assistant.ts` (exported) and test from `src/assistant/__tests__/model-roles.test.ts` or a new `src/plugins/__tests__/model-panel.test.ts`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** the helper and wire it into the PanelSpec at `:3393-3418`; add the scope to the two `modelChoice` call sites.
- [ ] **Step 4: Run** `bun test src/plugins src/server` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(model): /model grouped by provider; role words scoped to the conversation's provider`.

### Task 9: Per-model image modalities

**Files:**
- Modify: `src/assistant/images.ts` (`ResolvedImage` :325 gains `why: 'model'`; `wireMessages` :331 wording for it), new export `modelTakesImages(ai, ref?): boolean`; `src/assistant/conversation.ts:2819` (`resolveImage` gate); `src/server/local.ts:1469` (attach gate)
- Test: the images suite (grep `wireMessages` under `src/**/__tests__` — `tool-images.e2e.test.ts` and the images unit file), `src/__tests__/tool-images.e2e.test.ts`

**Interfaces:**
- `export function modelTakesImages(ai: unknown, ref: string | undefined): boolean` — the ref's entry `input`; unset (or no entry) → `true` (today's behavior); `ai.images.enabled false` is orthogonal and still wins first.
- `resolveImage` (conversation.ts:2819): after the `enabled` check — `if (!modelTakesImages(ai, this.effectiveModel())) return { ok: false, why: 'model' }`.
- `wireMessages`'s `why: 'model'` path appends `[image not sent: <name> — the model takes no images]` to the message text (the `off` path's pattern, `images.ts:340`).
- The attach gate (`server/local.ts:1469`): when the session's model takes no images → refuse with `attachImage: <model> takes no images (input) — the image is not attached`.

- [ ] **Step 1: Write the failing tests**: unit — `modelTakesImages` (unset → true; `input: ['text']` → false; base-inherited `input` honored); `wireMessages` with a `why: 'model'` resolve appends the name line; e2e — a rig whose default model carries `input: ['text']` (Task 4's helper shape + `models.scripted.input`), attach an image, send: the request carries the name text and NO image part; `ai.images.enabled false` still refuses first with the off wording.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** the three pieces above.
- [ ] **Step 4: Run** `bun test src/assistant src/__tests__/tool-images.e2e.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(images): per-model input modalities gate attach and conversion`.

### Task 10: Descriptions, docs, changelog (the same-commit rule)

**Files:**
- Modify: `src/loader/tools-core.ts` (`ai.provider` key text :128-132 — replaced by the `ai.providers` shape, the ref syntax, the role marks, and per-model `input`; the `subagent` tool's `model` description :505 — roles are now per-provider marks: "a ROLE the person marked on a model of this conversation's provider (fast, deep)"),
- Modify: `docs/config.md` (the ai section: the providers shape, the upgrade move, examples `config set ai.providers.RWB2.baseUrl …`), `docs/internal/agents/model-wire-spec.md` (the `llmOpts` section :539-546 → `llmOptsFor`/refs/roles-by-mark), `CHANGELOG.md` (new entry: the shape, the manual move, what a person must change)

**Interfaces:** none — prose and schema-text only.

- [ ] **Step 1: Rewrite** the four surfaces per the spec's wording (the marker invariants, the ref syntax, the scoped roles, the manual upgrade move). No code changes in this task.
- [ ] **Step 2: Run** `bun run typecheck && bun test src/loader` — Expected: PASS (the `tools-core` description text is asserted somewhere? grep `ai.provider` under `src/**/__tests__` — update that assertion in the same step).
- [ ] **Step 3: Commit** `docs: the providers shape in config_schema, config.md, the wire spec, CHANGELOG`.

### Task 11: The gate run

- [ ] **Step 1: Run** `bun run typecheck && bun run test:gate` from the repo root. Expected: the final verdict counts no NEW reds (known red #156 may appear, counted apart).
- [ ] **Step 2: Fix** whatever the gate names (per-file reruns: `bun test <file>`), then rerun the gate.
- [ ] **Step 3: Commit** any fixups as their own commits (`fix(...)`), never amend across tasks.

## Self-Review

- Spec coverage: resolver (T1-2), roles by mark scoped (T3), cutover+secrets+notes (T4), schema+invariants+provenance (T5), gate tiers+flat-keys line (T6), discovery per provider (T7), grouped picker+scoped choice (T8), modalities (T9), docs/descriptions (T10), whole-gate (T11). The manual upgrade is T5/T6/T10 (schema drop + the start line + the documented move) — no migration code, per the spec. The one-shot path needs no separate task: it rides `conversation-turn`'s turn loop (T2/T4). `configMarks` restart inheritance: pinned in T5 Step 1's set-time tests (a deep provider leaf set is `restart: true`).
- Step scan: every step names one artifact (a test's assertions, a signature, a command); the ripple sweeps name the grep that finds their work.
- Type consistency: `withModel(ai, opts, ref)` and `modelChoice(ai, asked, scope)` are spelled the same in every task that touches them; `resolveRef`'s return `{ provider?: string; id: string }` is the currency of Tasks 1-4.
- Review Focus: each of the five has its pinning test named in its owning task.
- Proportion: the plan is ~half the spec's length; code blocks carry signatures and assertions, never bodies.
