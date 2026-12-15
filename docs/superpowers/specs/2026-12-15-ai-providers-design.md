# Design: named model providers — `ai.providers` — 2026-12-15

Status: DRAFT. Approach B picked by the person from A/B/C; builder check pending.

## Intent and why

The host reaches the model through exactly one wire, one base URL and one token
variable (`ai.provider`, `ai.baseUrl`, `ai.tokenEnv`). The person has two
endpoints side by side — the corporate OpenAI-compatible gate and a LiteLLM
gateway with its own token — and wants both live in one app: a conversation
switches between them with `/model`, an agent file asks for a role and the
machine decides which endpoint serves it. `ai.models` already holds a catalogue
of models, but only their metadata; every model today rides the one endpoint.
OpenCode's provider map is the reference the person configured first and liked.

## Goals

- **G1 · Two or more endpoints coexist.** Each named provider carries its own
  wire (`openai` | `anthropic`), base URL, token variable and model catalogue.
- **G2 · One ref, one conversation.** A conversation still runs ONE model — a
  model **ref** now: `name/id` for a named provider, a bare id for the default
  (today's `ai.*`). `/model` offers and accepts refs; roles map to refs;
  children and compaction follow the conversation's ref.
- **G3 · Nothing breaks that exists.** A config without `ai.providers` behaves
  exactly as today; sessions holding bare ids restore as they are; the flat
  `ai.*` keys remain the default provider, unchanged in meaning.
- **G4 · Per-provider machinery.** Start-time model autodiscovery asks each
  endpoint's `/models` and fills that provider's catalogue; the secret set
  names every provider's token variable; the start-up gate checks every
  provider's resolution.

## Non-goals

- **Mixing providers inside one turn** — the conversation's ref picks the wire
  and endpoint; a failover to another provider is not a retry (`llm-retry`
  repeats the same endpoint).
- **Per-provider `thinking`, `retries`, `silence`** — those knobs stay global.
  A provider entry holds only what an endpoint is: wire, base URL, token
  variable, models.
- **No HOST_API change.** Plugin-facing API, `config_schema`'s mark mechanics
  and the leash are untouched; no `docs/plugins.md` turn, no bump.
- **No model-alias layer beyond roles** — `ai.roles` already names what a
  travelling agent file means.

## Anti-goals

- A second way to resolve the endpoint: `llm-endpoint.ts` stays the ONE place
  `config.ai` is read; a second resolver beside it would split the guarantee
  the start-up gate checks.
- The model gaining a new writable surface: `ai.providers` sits under `ai`,
  which the leash already holds (`isLeashKey`).

## Constraints

- **Endpoint keys change together or not at all** — the whole `providers` node
  is `appliesOnRestart`, same reasoning as the schema comment on
  `ai.provider`/`ai.baseUrl`/`ai.tokenEnv`.
- **Secrets**: the set is built from the config's named variables and
  `llmOpts(...).tokenEnv`; every provider's `tokenEnv` must join it
  (`secrets.ts` rebuilds on every config change).
- **Ceiling-refusal memory** (`wire-fields.ts`) is keyed wire + base URL +
  model already — provider-safe as it stands; no change.
- **Pure resolvers tested directly**; the suite passes with
  `plugins-available/` empty; comments and specs in English, present tense.
- **Docs in the same commit**: `docs/config.md`, the wire spec's `llmOpts`
  section (`docs/internal/agents/model-wire-spec.md`), the `config_schema`
  key descriptions in `src/loader/tools-core.ts`, a `CHANGELOG.md` entry.

## Approaches

- **A — model-scoped endpoint fields** (`ai.models.<id>.baseUrl/tokenEnv`,
  the host's `ai.*` as fallback). Smallest diff — `withModel()` is already the
  choke point — but the provider identity dissolves into per-model fields:
  no place to say "these five models share an endpoint", no per-provider
  discovery, and the ref syntax `name/id` would be invented anyway for `/model`
  to name them.
- **B — a providers map** (`ai.providers.<name>` → endpoint + catalogue;
  refs `name/id`) *(chosen)*. Explicit, one place per endpoint, discovery and
  secrets loop per provider, roles and the panel speak refs. The cost is the
  ref flowing through `model-roles.ts`, the `/model` panel and
  `answerCeiling`/`thinkingCapFor`/`modelWindow` lookups — all pure functions
  over `config.ai`, so the blast radius is bounded and testable.
- **C — one gateway fronts both endpoints** (LiteLLM proxies the corporate
  gate). Zero host code, but it makes the host's honesty depend on a server's
  routing config the person does not own here, and it cannot serve a second
  **wire** (`anthropic`) at all.

## The design

### Config shape

```jsonc
{
  "ai": {
    // the DEFAULT provider, exactly as today — provider, baseUrl, tokenEnv,
    // model, models, roles, and every global knob (retries, thinking, …)
    "provider": "openai",
    "baseUrl": "https://llm.wb.ru/api/v1",
    "tokenEnv": "WB_LLM_TOKEN",
    "model": "coder",
    "models": { "coder": { "contextWindow": 512000 } },

    "providers": {
      "RWB2": {
        "wire": "openai",                        // 'openai' (default) | 'anthropic'
        "baseUrl": "https://llm-gateway.portal.wb.ru/v1",
        "tokenEnv": "WB_LLM_2_TOKEN",
        "models": {
          "Qwen3.8": { "contextWindow": 1010000, "maxTokens": 32000 },
          "ergo":    { "contextWindow": 1048576 }
        }
      }
    },
    "roles": { "fast": "RWB2/Qwen3.8" }          // roles map to REFS; bare ids stay valid
  }
}
```

- A **ref** is `name/id` where `name` is a key of `ai.providers`; a bare id is
  the default provider. Parsing is forgiving, one rule: if the text before the
  first `/` names a provider, it is a named ref; otherwise the whole string is
  a bare id (a default-provider id containing `/` still works unless it
  collides with a provider name — documented in `docs/config.md`).
- A provider entry's `models` catalogue carries the same fields as `ai.models`
  (contextWindow, maxTokens, maxThinkingChars, reasoning, effort).
- `ai.model` may hold a ref (a session that starts on a named provider).
- `roles` stays one global namespace: a role maps to a ref, wherever it points.

### Resolution — `src/assistant/llm-endpoint.ts`

- `llmOpts(ai, env)` keeps its signature and meaning: the DEFAULT provider.
  New pure helpers beside it:
  - `resolveRef(ai, ref): { provider?: string; id: string }` — the parse rule
    above, unknown provider included as data (the callers word the note).
  - `llmOptsFor(ai, env, ref): LlmOpts` — `llmOpts` of the ref's provider
    entry (`wire`→`provider`, `baseUrl`, `tokenEnv`), the model id set, and
    catalogue lookups from that provider's `models`; a bare ref is `llmOpts`
    plus the model id. A ref naming an unknown provider resolves to the
    default provider with the ref kept as the model id — the caller says one
    note (`provider "RWB2" is not defined (ai.providers) — using the default
    endpoint`), the work goes on either way.
- `withModel(ai, opts, ref)` — gains the config argument; it resolves the ref
  and returns the options of THAT provider (wire, base URL, token, and the
  model's own `maxTokens`/`maxThinkingChars` via the existing
  `answerCeiling`/`thinkingCapFor`, which become ref-aware: a named ref reads
  `providers.<name>.models.<id>`, a bare id reads `ai.models.<id>`).
- `modelWindow(ai, ref)` likewise resolves the ref's catalogue.
- The four call sites that carry a conversation's model switch to the
  ref-aware form: `conversation-turn.ts` (the chat round; the compaction
  request), `conversation.ts` (the request fields' derivation),
  `runtime/services.ts` and the one-shot path — the exact per-site wiring is
  the builder's walk (the call-site list in this doc is the map, not the
  patch). `agent.ts`'s `roundFor` and `anthropic.ts` branch on
  `opts.provider` already — once `LlmOpts.provider` is the conversation's own,
  the wires need no structural change.
- `llmConfigNotes(ai)` walks every provider: an unknown `wire` value, an
  unknown provider named by a role or by `ai.model`, and (on the anthropic
  wire) the existing `ai.thinking.budgetTokens` note per provider.

### The `/model` panel — `src/assistant/model-roles.ts`

- `modelRows(ai)`: the reset row, then the roles (label `fast → RWB2/Qwen3.8`),
  then each named provider's catalogue ids as refs in `ai.providers` key order
  (label `RWB2/Qwen3.8`), then the default catalogue's ids not otherwise
  shown. A row's `window` reads the ref's catalogue.
- `modelChoice(ai, asked)` accepts refs; an unknown provider answers the
  existing error shape (`no model or role "RWB2/ergo" here (/model lists
  them)`).
- The conversation stores the ref string as its model; the session file's
  `model` field is already a string — no shape change, old sessions restore.

### Start-up gate and autodiscovery

- `config/load.ts`'s gate checks `llmOptsFor` for every provider the config
  names (token variable missing, base URL absurd — the same checks the default
  gets), in `ai.providers` key order.
- `model-discovery.ts` fetches `GET {baseUrl}/models` once per provider —
  default and named — with that provider's token header, and fills that
  provider's catalogue under the same rules (a person-set key is never filled
  over; the fill is capped; failures logged once each, non-blocking).

### Secrets, schema, leash

- `buildSecretSet` adds every `providers.<name>.tokenEnv` to the named set
  (beside the `${VAR}` refs and `ai.tokenEnv`).
- Schema: `providers: z.record(z.string(), z.object({ wire: z.enum(['openai','anthropic']), baseUrl: z.string(), tokenEnv: z.string(), models: <same record as ai.models> }).partial()).register(appliesOnRestart, {}).optional()` —
  the endpoint of a provider changes together or not at all.
- The leash needs no change: everything under `ai` is already the person's.
- `config_schema`'s key descriptions (`tools-core.ts`) for `ai.provider`,
  `ai.baseUrl`, `ai.tokenEnv` say the named-providers form and the ref syntax.

## Tests

- Unit (pure, direct): `resolveRef` (bare, named, unknown provider, id with
  `/`), `llmOptsFor` (defaults inherited, overrides win, per-provider
  catalogue), `modelWindow`/`answerCeiling`/`thinkingCapFor` on refs,
  `modelRows`/`modelChoice` with providers and roles, `llmConfigNotes`
  (unknown wire, unknown provider, anthropic thinking per provider), secrets
  with two token variables.
- E2E: a conversation `/model` to a named ref served by a second scripted
  endpoint; a child started on a role naming a named ref; a session restored
  with a ref; the settings guard asking on a `providers` change; the existing
  suite green with no `providers` key (compatibility).

## What's left to the builder

- The call-site walk: every `withModel(llmOpts(ai), …)` becomes
  `withModel(ai, llmOpts(ai), …)` (or `llmOptsFor`), site by site — the map is
  above; the exact shape at each site follows the existing flow.
- Where a per-turn `AgentOpts` receives its `LlmOpts` (the conversation builds
  them) — follow the existing path, do not invent a second one.
- The second-endpoint test fixture for discovery and the e2e rig.
- Wording of the two note lines (unknown provider, discovery per provider) in
  the host's voice.

## Size

A project, contained: one resolution module extended, one panel module
extended, two per-provider loops (gate, discovery), one schema node, secrets'
named set, docs and a changelog line. No HOST_API bump, no session-shape
change, no migration.
