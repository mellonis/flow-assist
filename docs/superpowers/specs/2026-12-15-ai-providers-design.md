# Design: named model providers — `ai.providers` — 2026-12-15

Status: DRAFT. Approach B picked by the person from A/B/C; the flat endpoint
keys are DROPPED in the same release (the person's call: migrate once, no
dual-shape period); the default provider is marked by a required `default:
true` field — the schema enforces ONE AND ONLY ONE marked provider; a
provider's record key is the machine id its refs use and its optional `name`
is what the UI calls it (the person's refinements). Builder check pending.

## Intent and why

The host reaches the model through exactly one wire, one base URL and one token
variable (`ai.provider`, `ai.baseUrl`, `ai.tokenEnv`). The person has two
endpoints side by side — the corporate OpenAI-compatible gate and a LiteLLM
gateway with its own token — and wants both live in one app: a conversation
switches between them with `/model`, an agent file asks for a role and the
machine decides which endpoint serves it. OpenCode's provider map is the
reference the person configured first and liked.

The person also chose not to carry two shapes: the flat `ai.*` endpoint keys go
away in the same release that adds `ai.providers`, and the host migrates an
existing settings file once. One shape, one resolver, no "two ways to say the
same thing".

## Goals

- **G1 · Endpoints are named providers.** `ai.providers.<id>` carries a wire
  (`openai` | `anthropic`), base URL, token variable and model catalogue; the
  old flat endpoint keys no longer exist. Exactly one provider is marked
  `default: true` — the schema refuses anything else (zero, two), so a valid
  config always answers "which endpoint do the bare ids mean".
- **G2 · One ref, one conversation.** A conversation still runs ONE model — a
  model **ref**: `id/model` for a named provider, a bare id for the provider
  marked `default: true`. `/model` offers and accepts refs; roles map to refs;
  children and compaction follow the conversation's ref.
- **G3 · Existing setups migrate once, silently, and keep working.** The host
  rewrites an old-shape settings file into `ai.providers.default` (marked
  `default: true`) on first start (atomic, its own write, one line said);
  sessions holding bare ids and roles naming bare ids keep their meaning.
- **G4 · Per-provider machinery.** Start-time model autodiscovery asks each
  endpoint's `/models` and fills that provider's catalogue; the secret set
  names every provider's token variable; the start-up gate checks every
  provider's resolution.
- **G5 · Work and UI name a provider differently.** The record key (`<id>`) is
  the machine name — what refs, roles, `ai.model`, sessions and every resolver
  say; the optional `name` is what the panel, the notes and the start screen
  call it — the id when unset. A rename of the entry moves the refs (the
  person rewrites their own refs); flipping `default: true` moves the bare ids
  without touching anything else.

## Non-goals

- **Mixing providers inside one turn** — the conversation's ref picks the wire
  and endpoint; a failover to another provider is not a retry (`llm-retry`
  repeats the same endpoint).
- **Per-provider `thinking`, `retries`, `silence`** — those knobs stay global
  on `ai`. A provider entry holds only what an endpoint is: wire, base URL,
  token variable, models — plus its two names (`default`, `name`).
- **No HOST_API change.** Plugin-facing API, `config_schema`'s mark mechanics
  and the leash are untouched; no `docs/plugins.md` turn, no bump.
- **No model-alias layer beyond roles** — `ai.roles` already names what a
  travelling agent file means.

## Anti-goals

- A second way to resolve the endpoint: `llm-endpoint.ts` stays the ONE place
  the model's config is read; a second resolver beside it would split the
  guarantee the start-up gate checks.
- A dual-shape period: the flat keys are not deprecated-and-kept; they are
  gone from the schema, and the one-time migration is the only reader they
  ever get.
- A reserved provider name: `default` is an ordinary id — the marker is the
  `default: true` field, so a rename never changes what bare ids mean.
- The model gaining a new writable surface: `ai.providers` sits under `ai`,
  which the leash already holds (`isLeashKey`).

## Constraints

- **Endpoint keys change together or not at all** — the whole `providers` node
  is `appliesOnRestart`, same reasoning as the schema comment that stood on
  `ai.provider`/`ai.baseUrl`/`ai.tokenEnv`.
- **Secrets**: the set is built from the config's named variables and every
  provider's `tokenEnv`; `secrets.ts` rebuilds on every config change.
- **Ceiling-refusal memory** (`wire-fields.ts`) is keyed wire + base URL +
  model already — provider-safe as it stands; no change.
- **Pure resolvers tested directly**; the suite passes with
  `plugins-available/` empty; comments and specs in English, present tense.
- **Docs in the same commit**: `docs/config.md`, the wire spec's `llmOpts`
  section (`docs/internal/agents/model-wire-spec.md`), the `config_schema`
  key descriptions in `src/loader/tools-core.ts`, a `CHANGELOG.md` entry
  saying what a person must change (nothing — the host migrates; a
  hand-written config may keep the flat keys, it migrates too).

## Approaches

- **A — model-scoped endpoint fields** (`ai.models.<id>.baseUrl/tokenEnv`,
  the host's `ai.*` as fallback). Smallest diff — `withModel()` is already the
  choke point — but the provider identity dissolves into per-model fields:
  no place to say "these five models share an endpoint", no per-provider
  discovery, and the ref syntax `id/model` would be invented anyway for
  `/model` to name them.
- **B — a providers map** (`ai.providers.<id>` → endpoint + catalogue;
  refs `id/model`) *(chosen)*. Explicit, one place per endpoint, discovery and
  secrets loop per provider, roles and the panel speak refs. The cost is the
  ref flowing through `model-roles.ts`, the `/model` panel and
  `answerCeiling`/`thinkingCapFor`/`modelWindow` lookups — all pure functions
  over the config, so the blast radius is bounded and testable. The flat keys
  are dropped with it (the person's call): one shape after this release.
- **C — one gateway fronts both endpoints** (LiteLLM proxies the corporate
  gate). Zero host code, but it makes the host's honesty depend on a server's
  routing config the person does not own here, and it cannot serve a second
  **wire** (`anthropic`) at all.

## The design

### Config shape

```jsonc
{
  "ai": {
    // Endpoint shape — the ONLY one. The record key is the machine id; the
    // optional `name` is what the UI calls it.
    "providers": {
      "RWB": {
        "default": true,                     // what a bare model id means
        "wire": "openai",                    // 'openai' (default) | 'anthropic'
        "name": "RWB LLM",                   // the UI's name — the id when unset
        "baseUrl": "https://llm.wb.ru/api/v1",
        "tokenEnv": "WB_LLM_TOKEN",
        "models": { "coder": { "contextWindow": 512000 } }
      },
      "RWB2": {
        "default": false,
        "wire": "openai",
        "name": "RWB LLM 2",
        "baseUrl": "https://llm-gateway.portal.wb.ru/v1",
        "tokenEnv": "WB_LLM_2_TOKEN",
        "models": {
          "Qwen3.8": { "contextWindow": 1010000, "maxTokens": 32000 },
          "ergo":    { "contextWindow": 1048576 }
        }
      }
    },

    // The conversation's first model — a REF (bare id = the default-marked
    // provider). `RWB/coder` and `coder` are the same model here.
    "model": "RWB/coder",
    // Roles map to refs; bare ids stay valid. One global namespace.
    "roles": { "fast": "RWB2/Qwen3.8" },

    // Global knobs stay here, provider-independent: maxTokens, thinking,
    // retries, retryDelay, silence, stream, contextWindow, images, recall,
    // toolLoading, disabledTools, … (unchanged in meaning).
    "thinking": { "adaptive": true }
  }
}
```

- A **ref** is `id/model` where `id` is a key of `ai.providers`; a bare id is
  the provider marked `default: true`. Parsing is exact — an id never contains
  `/` (the schema refuses one; the load notes a file that carries it): the
  text before the first `/` is the id, the rest the model id; a string with no
  `/` is a bare id. A bare id may still name a model whose own id contains
  `/` (an OpenRouter-style id on the default provider) — the prefix is only
  read as a provider when one by that name exists.
- A provider entry's `models` catalogue carries the same fields the flat
  `ai.models` carried (contextWindow, maxTokens, maxThinkingChars, reasoning,
  effort).
- **Exactly one `default: true`, enforced by the schema.** `default` is a
  required boolean on every entry; a refinement on the `providers` record
  refuses a config where the count of marked entries is not one, with a
  readable issue naming the ids (`ai.providers marks 2 defaults (RWB, RWB2) —
  exactly one` / `… marks none — exactly one`). A refused file is not applied,
  as any schema-invalid settings file — the person fixes the mark and the
  guard asks again; the migration always produces a valid file, and a config
  with NO `providers` key at all (a fresh setup) stays valid — its bare ids
  are the pre-provider world and resolve with the no-provider defaults (the
  openai wire, `LLM_TOKEN`, no base URL).

### Migration — one time, at load

Precedent: the `memory.json` list that migrated once into the global
workspace, claimed by an atomic rename. The settings guard accepts the host's
own writes, so a migrated file is not asked about.

- Trigger: a settings layer (`config.json` or `config.local.json`) still holds
  any flat endpoint key (`ai.provider`, `ai.baseUrl`, `ai.tokenEnv`,
  `ai.model`, `ai.models`). Idempotent — a migrated file has none, so it never
  fires twice.
- The flat values of BOTH layers merge into one `providers.default` entry —
  written into the highest-priority layer that held any of them
  (`config.local.json` over `config.json`) — with `default: true` (it WAS the
  default) and no `name` (the UI reads `default`, which is what it was);
  the flat keys are removed from both layers. `wire` comes from `ai.provider`
  (any value but `anthropic` — including an unknown one — is `openai`, as
  `providerOf` reads today), `baseUrl`, `tokenEnv`, `models` from their flat
  keys; `ai.model` STAYS top-level as the ref it now is (a bare id keeps
  meaning the marked provider). `ai.roles` stays top-level unchanged.
- The write is atomic (temp file + rename, the workspace's own pattern), the
  guard's accepted hash updates for the file the host wrote, and ONE line is
  said (`ai.provider/ai.baseUrl/ai.tokenEnv/ai.models moved to
  ai.providers.default`) — on the log and the start screen's note channel.
- A layer that cannot be written (read-only mount) does not block: the flat
  keys resolve in memory for the run, the line says the file was left as it
  is, and the next start tries again.
- The schema drops the flat keys; a config file that gains them later (an
  older host wrote it on another machine) is simply migrated on the next load
  — the trigger is the keys' presence, not a stored flag.

### Resolution — `src/assistant/llm-endpoint.ts`

- One path: `llmOptsFor(ai, env, ref): LlmOpts` resolves a ref against
  `ai.providers`; a bare ref reads the marked-default entry — the schema
  guarantees there is exactly one whenever `providers` exists at all.
  `llmOpts(ai, env)` stays as the name every existing caller uses — it is
  `llmOptsFor(ai, env, undefined)`, the marked-default provider (or the
  no-provider defaults when `providers` is absent, exactly what today's unset
  flat keys give).
- The ref's provider entry supplies wire→`provider`, `baseUrl`, `tokenEnv`,
  and the catalogue lookups: `modelWindow`, `answerCeiling`,
  `thinkingCapFor` become ref-aware (a named ref reads
  `providers.<id>.models.<model>`; a bare id reads the marked provider's
  catalogue). `thinking.ts`'s reasoning/effort resolution follows the same
  catalogue.
- `withModel(ai, opts, ref)` — gains the config argument; it resolves the ref
  and returns the options of THAT provider. The call sites that carry a
  conversation's model switch to the ref-aware form:
  `conversation-turn.ts` (the chat round; the compaction request),
  `conversation.ts` (the request fields' derivation), `runtime/services.ts`
  and the one-shot path — the exact per-site wiring is the builder's walk
  (the call-site list is the map, not the patch). `agent.ts`'s `roundFor` and
  `anthropic.ts` branch on `opts.provider` already — once `LlmOpts.provider`
  is the conversation's own, the wires need no structural change.
- A ref naming an unknown provider resolves to the marked-default provider
  with the ref kept as the model id — the caller says one note
  (`provider "RWB2" is not defined (ai.providers) — using the default
  provider`), the work goes on either way. No `providers` key either: the
  no-provider defaults plus the same note.
- `llmConfigNotes(ai)` walks every provider: an unknown `wire` value, an
  unknown provider named by a role or by `ai.model`, and (on the anthropic
  wire) the existing `ai.thinking.budgetTokens` note per provider. The marker
  count needs no note here — the schema already refused a wrong one.

### The `/model` panel — `src/assistant/model-roles.ts`

- `modelRows(ai)`: the reset row, then the roles (label `fast → Qwen3.8 · RWB
  LLM 2`), then the marked-default provider's catalogue ids as bare rows (as
  the panel lists them today), then each other provider's catalogue ids as
  refs in `ai.providers` key order. What the person TYPES stays the ref
  (`RWB2/Qwen3.8`) — `modelChoice` matches on refs; a row's `label` draws the
  provider's `name` (`Qwen3.8 · RWB LLM 2`), the id when `name` is unset. A
  row's `window` reads the ref's catalogue.
- `modelChoice(ai, asked)` accepts refs; an unknown provider answers the
  existing error shape (`no model or role "RWB2/ergo" here (/model lists
  them)`).
- The conversation stores the ref string as its model; the session file's
  `model` field is already a string — no shape change, old sessions restore
  (their bare ids now mean the marked provider).

### Start-up gate and autodiscovery

- `config/load.ts`'s gate checks `llmOptsFor` for every provider the config
  names (token variable missing, base URL absurd — the same checks the flat
  form got), the marked-default provider first, then `ai.providers` key order.
- `model-discovery.ts` fetches `GET {baseUrl}/models` once per provider —
  each with that provider's token header — and fills that provider's catalogue
  under the same rules (a person-set key is never filled over; the fill is
  capped; failures logged once each, non-blocking).

### Secrets, schema, leash

- `buildSecretSet` adds every `providers.<id>.tokenEnv` to the named set
  (beside the `${VAR}` refs).
- Schema: the flat `provider`/`baseUrl`/`tokenEnv`/`models` keys are removed;
  `providers: z.record(z.string().regex(no-slash), z.object({ default: z.boolean() — REQUIRED, name: z.string(), wire: z.enum(['openai','anthropic']), baseUrl: z.string(), tokenEnv: z.string(), models: <the catalogue record> }).partial-with-default-required).superRefine(exactly one default: true).register(appliesOnRestart, {}).optional()` —
  the endpoint of a provider changes together or not at all, and the record as
  a whole carries exactly one marker (the refinement's issue is worded for the
  person: it names the marked ids, or says none is marked).
- The leash needs no change: everything under `ai` is already the person's.
- `config_schema`'s key descriptions (`tools-core.ts`) are rewritten for the
  provider shape and the ref syntax; the old `ai.provider` description goes.

## Tests

- Migration (the new surface): a flat file migrates once and idempotently;
  keys spanning both layers land merged in the higher-priority one; the guard
  accepts the host's write without asking; the one line is said; an
  unwritable layer resolves in memory with its line; a migrated file never
  fires the trigger again.
- Schema tests: the exactly-one refinement — zero marked and two marked are
  refused with the readable issue, exactly one is accepted, `default` missing
  from an entry is refused; a config with no `providers` key is valid.
- Unit (pure, direct): `resolveRef` (bare, named, unknown provider, id with
  `/` as a model id), `llmOptsFor` (per-provider defaults and overrides, the
  no-`providers` floor), `modelWindow`/`answerCeiling`/
  `thinkingCapFor` on refs, `modelRows`/`modelChoice` with providers, roles
  and `name` labels, `llmConfigNotes` (unknown wire, unknown provider,
  anthropic thinking per provider), secrets with several token
  variables.
- E2E: a conversation `/model` to a named ref served by a second scripted
  endpoint; a child started on a role naming a named ref; a session restored
  with a bare id (now the marked provider) and with a ref; a provider renamed
  with its `default: true` kept — bare-id sessions still resolve; the settings
  guard asking on a hand-made `providers` change; the existing suite green
  after its boots speak the new shape.

## What's left to the builder

- The call-site walk: every `withModel(llmOpts(ai), …)` becomes
  `withModel(ai, llmOpts(ai), …)` (or `llmOptsFor`), site by site — the map is
  above; the exact shape at each site follows the existing flow.
- Where a per-turn `AgentOpts` receives its `LlmOpts` (the conversation builds
  them) — follow the existing path, do not invent a second one.
- The migration's layer walk (which file holds which key, the merge rule
  above) against `loadConfig`'s real layer code.
- The second-endpoint test fixture for discovery and the e2e rig; the suite's
  boots move to the new shape mechanically.
- Wording of the note lines (migration, unknown provider, discovery per
  provider) and of the exactly-one schema issue, in the host's voice.

## Size

A project, contained: one resolution module extended, one panel module
extended, one migration pass, two per-provider loops (gate, discovery), one
schema rewrite, secrets' named set, docs and a changelog line. No HOST_API
bump, no session-shape change; the one migration pass replaces what a
deprecation period would have been.
