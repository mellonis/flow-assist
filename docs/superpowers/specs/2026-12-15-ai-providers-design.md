# Design: named model providers — `ai.providers` — 2026-12-15

Status: DRAFT. Approach B picked by the person from A/B/C; the flat endpoint
keys are DROPPED in the same release (migrate once, no dual-shape period); the
default provider is a required `default: true` field, schema-enforced to
exactly one; model entries carry ONE `role` field over a closed enum —
`'default' | 'fast' | 'deep'` — where `default` names the FIRST MODEL (one
across the map, replacing `ai.model`) and the other roles are scoped to their
PROVIDER (at most one holder per role per provider — many providers may each
carry `deep`; a child resolves roles within the conversation's provider and
can never change provider); a provider's and a model's record key is the
machine id its refs use, an optional `name` is what the UI calls it, and a
provider's `base` fields are what its models inherit — entry → base → global
`ai.*` → built-in; a model entry's `input` modalities gate images per model
(the global `ai.images.enabled` stays the master off — with two providers a
global lever alone is wrong: one gateway takes images, the other does not)
(the person's refinements). Builder check done on the
pre-role revision — its five questions are settled below; the role mechanism
rides the same rails the check validated (resolution choke point, panel,
migration pass). Approval pending.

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
same thing". And a child of a conversation stays on its conversation's
endpoint: roles pick models WITHIN the conversation's provider — a subagent
started by the model can never move itself to another provider.

## Goals

- **G1 · Endpoints are named providers.** `ai.providers.<id>` carries a wire
  (`openai` | `anthropic`), base URL, token variable and model catalogue; the
  old flat endpoint keys no longer exist. Exactly one provider is marked
  `default: true` — the schema refuses anything else (zero, two), so a valid
  config always answers "which endpoint do the bare ids mean".
- **G2 · One ref, one conversation — and a child keeps it.** A conversation
  runs ONE model — a model **ref**: `id/model` for a named provider, a bare id
  for the provider marked `default: true`. `/model` offers and accepts refs
  and role words (the person's act, and the one way a conversation changes
  provider). A child inherits the conversation's provider and can never leave
  it: a role resolves WITHIN that provider, and absent a holder the child
  keeps the conversation's model.
- **G3 · Existing setups migrate once, silently, and keep working.** The host
  rewrites an old-shape settings file into `ai.providers.default` (marked
  `default: true`) on first start (atomic, its own write, one line said);
  sessions holding bare ids keep their meaning; `ai.model` becomes the
  `default` role; `ai.roles` become role marks on the migrated provider.
- **G4 · Per-provider machinery.** Start-time model autodiscovery asks each
  endpoint's `/models` and fills that provider's catalogue; the secret set
  names every provider's token variable; the start-up gate checks every
  provider's resolution — refusing only on the marked-default provider's
  failure.
- **G5 · Work and UI name things differently.** A provider's and a model's
  record key is the machine name — what refs, sessions and every resolver
  say; the optional `name` is what the panel, the notes and the start screen
  call it — the id when unset. A rename of the entry moves the refs (the
  person rewrites their own refs); flipping a mark moves what the bare ids
  (provider) or a role (model) mean without touching anything else.
- **G6 · Roles are provider-scoped marks over a closed enum.** One `role`
  field per model entry, over the enum the host knows. The model carrying
  `default` is the first model — ONE across the map. Every other role is held
  per provider — at most one model per role within a provider, and as many
  providers may carry the role as have a model for it. An agent file's
  `model:` names a role; the conversation's provider's holder serves it; an
  unheld role degrades to the conversation's model with a note, as today.

## Non-goals

- **Mixing providers inside one turn** — the conversation's ref picks the wire
  and endpoint; a failover to another provider is not a retry (`llm-retry`
  repeats the same endpoint).
- **Per-provider or per-model `thinking`, `retries`, `silence`** — those knobs
  stay global on `ai`. A provider entry holds what an endpoint is (wire, base
  URL, token variable, models); a model entry holds what a model is (window,
  ceiling, thinking shape, role, `name`).
- **No provider-only refs** — a ref always names `id/model`; "whatever that
  provider's main model is" is not a thing (roles already pin one model; a
  second way to say a model is a way to be wrong).
- **No open role vocabulary** — the enum is the whole set; a new role is a
  host commit (schema value + CHANGELOG line), never a config key.
- **No HOST_API change.** Plugin-facing API, `config_schema`'s mark mechanics
  and the leash are untouched; no `docs/plugins.md` turn, no bump.
- **No model-alias layer beyond roles** — the role marks already name what a
  travelling agent file means.

## Anti-goals

- A second way to resolve the endpoint: `llm-endpoint.ts` stays the ONE place
  the model's config is read; a second resolver beside it would split the
  guarantee the start-up gate checks.
- A dual-shape period: the flat keys are not deprecated-and-kept; they are
  gone from the schema, and the one-time migration is the only reader they
  ever get.
- A reserved provider or model name: `default` the WORD stays what it is today
  (the `/model` reset — and now the role that names the first model), but no
  provider id or model id is magic — the markers are the `default: true`
  field and the `role` field, so a rename never changes what bare ids, the
  first model or a role mean.
- **A role that reaches across providers** — the child's provider is the
  conversation's, by construction; nothing in the config or in a tool call
  can move it.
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
  are dropped with it (the person's call): one shape after this release. The
  first model and the roles are ONE mechanism — a `role` mark on a model
  entry — for the same reason the default provider is a flag: a mark follows
  renames where a string key (`ai.model`, `ai.roles.<name>`) would break, and
  one field cannot disagree with itself. Roles are scoped to the provider —
  the child's endpoint is the conversation's, and the schema, not discipline,
  holds it there.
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
        "models": {
          "coder":      { "role": "default", "name": "Coder", "contextWindow": 512000 },
          "coder-mini": { "role": "fast", "contextWindow": 262144 }
        }
      },
      "RWB2": {
        "default": false,
        "wire": "openai",
        "name": "RWB LLM 2",
        "baseUrl": "https://llm-gateway.portal.wb.ru/v1",
        "tokenEnv": "WB_LLM_2_TOKEN",
        "base": { "reasoning": "toggle", "maxThinkingChars": 32000 },
        "models": {
          "Qwen3.8":   { "role": "deep", "name": "Qwen 3.8", "contextWindow": 1010000, "maxTokens": 32000 },
          "ergo":      { "role": "fast", "contextWindow": 1048576 },
          "Qwen-large":{ "role": "deep", "contextWindow": 2000000 }
        }
      }
    },

    // `default` → the first model, ONE across the map (RWB/coder).
    // `fast` and `deep` are per provider: RWB holds fast, RWB2 holds fast
    // and deep (many deep models across providers — one per provider).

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
- **Provider entries.** Exactly one `default: true` across the map, enforced
  by the schema: a refinement refuses zero or several with a readable issue
  naming the ids (`ai.providers marks 2 defaults (RWB, RWB2) — exactly one` /
  `… marks none — exactly one`). A refused file is not applied, as any
  schema-invalid settings file — the person fixes the mark and the guard asks
  again; the migration always produces a valid file (it never writes beside an
  existing record — below). A config with NO `providers` key at all (a fresh
  setup) stays valid — its bare ids are the pre-provider world and resolve
  with the no-provider defaults (the openai wire, `LLM_TOKEN`, no base URL).
- **Model entries — one `role` field.** `role` (optional, over the closed
  enum `'default' | 'fast' | 'deep'`) is the entry's whole standing:
  - `default` — the FIRST MODEL, at most one ACROSS THE MAP: what a
    conversation starts on and what `/model`'s reset returns to, the role
    `ai.model` played. No carrier: no model id is sent and the endpoint's own
    default answers — exactly today's unset-`ai.model` state.
  - every other value — held PER PROVIDER, at most one model per role within
    a provider (the schema's per-provider refinement; the issue names the
    provider and the role): as many providers as want may each carry `deep`.
    The holder serves the role for conversations ON THAT PROVIDER.
  A role no provider holds, or one the conversation's provider does not hold:
  the existing degrade, `role "deep" is not held here (RWB) — using the
  conversation's model`. `name` is the UI's name — the id when unset. What
  the person types is always the ref or the role word; a `name` never matches
  (`modelChoice` matches refs, role words and the reset word, never a label).
- **A provider's `base` fields are what its models inherit.** Every catalogue
  lookup climbs one ladder — the model entry's own field, else the provider's
  `base` field, else the global `ai.*` key, else the built-in default — and
  `modelWindow`, `answerCeiling`, `thinkingCapFor` and `thinking.ts`'s
  reasoning/effort all read it. The global level already exists
  (`ai.contextWindow`, `ai.maxTokens`), so the chain completes without a
  global base. `role` and `name` never inherit — they are identity, not
  metadata. The base is a SIBLING of `models`, never a member of it: a
  `__base__`-style key inside the record would be a reserved name the refs,
  the picker and the discovery all had to special-case — the one pattern this
  design removed everywhere else.
- **`input` gates images per model.** An entry may name its modalities
  (`input: ["text", "image"]`); unset reads as both — today's behavior, where
  the API cannot be asked and images are on (`ai.images.enabled` stays the
  master off). The gate lives where the conversion already is
  (`images.ts`'s per-request ref → parts) and at the attach: a model without
  `image` takes an attached image's NAME as text with a one-line note (the
  `/compact` precedent), never a 400 from the API, and one image-blind model
  never forces images off for the others.

### Migration — one time, at load

Precedent: the `memory.json` list that migrated once into the global
workspace, claimed by an atomic rename. The settings guard accepts the host's
own writes, so a migrated file is not asked about.

- Trigger: a settings layer (`config.json` or `config.local.json`) still holds
  any flat key (`ai.provider`, `ai.baseUrl`, `ai.tokenEnv`, `ai.model`,
  `ai.models`, `ai.roles`). Idempotent — a migrated file has none, so it never
  fires twice.
- **A `providers` record already present changes nothing the record holds**:
  the flat keys are then leftovers (an older host wrote them; the newer shape
  won), and the migration removes them from both layers, says the line, and
  touches the record not at all — it never adds an entry beside an existing
  one, so the exactly-one invariant cannot be broken by a migration. No
  `providers` key: the merge below proceeds.
- The flat values of BOTH layers merge into one `providers.default` entry —
  written into the highest-priority layer that held any of them
  (`config.local.json` over `config.json`) — with `default: true` (it WAS the
  default) and no `name` (the UI reads `default`, which is what it was);
  the flat keys are removed from both layers. `wire` comes from `ai.provider`
  (any value but `anthropic` — including an unknown one — is `openai`, as
  `providerOf` reads today); `baseUrl`, `tokenEnv` from theirs; `ai.models`
  becomes the entry's catalogue. `ai.model` set: its id becomes — or joins —
  an entry of that catalogue carrying `role: 'default'` (an entry the
  catalogue never named is created bare, carrying only the role); `ai.model`
  unset: nothing carries `default`, which the at-most-one rule allows.
  `ai.roles.<name>`: the named model's entry (the value is an old-world bare
  id, resolved on the migrated provider; an entry the catalogue never named is
  created bare) carries `role: <name>` — over the enum's non-`default`
  values; per-provider scoping makes the mark trivially right (one provider
  exists). **Collisions, which the old shape allowed and the one field
  cannot**: `ai.model` naming an entry that `ai.roles` also names — the
  `default` role wins, the other is dropped (behavior-preserving: an agent
  file asking the dropped role gets the conversation's model, which is that
  very model); two role names on one entry — the first in `ai.roles` key
  order wins, the other dropped; a role whose name is outside the enum, or
  whose model cannot be resolved, is dropped. Every drop is named by the line,
  with what to do (re-map onto an enum role or mark another model).
- The write is atomic (temp file + rename, the workspace's own pattern), the
  guard's accepted hash updates for the file the host wrote, and ONE line is
  said (`ai.provider/ai.baseUrl/ai.tokenEnv/ai.models/ai.model/ai.roles moved
  to ai.providers.default`) — on the log and the start screen's note channel.
- A layer that cannot be written (read-only mount) does not block: the flat
  keys resolve in memory for the run, the line says the file was left as it
  is, and the next start tries again.
- The schema drops the flat keys; a config file that gains them later (an
  older host wrote it on another machine) is simply migrated on the next load
  — the trigger is the keys' presence, not a stored flag.

### Resolution — `src/assistant/llm-endpoint.ts`

- One path: `llmOptsFor(ai, env, ref): LlmOpts`. A ref resolves against
  `ai.providers`: the ref's provider entry supplies wire→`provider`,
  `baseUrl`, `tokenEnv`, and the catalogue lookups read
  `providers.<id>.models.<model>` — through the inheritance ladder (entry →
  the provider's `base` → the global `ai.*` → the built-in): `modelWindow`,
  `answerCeiling`, `thinkingCapFor` become ref-aware; `thinking.ts`'s
  reasoning/effort resolution follows the same catalogue and ladder.
- A ref ABSENT means the FIRST MODEL — the model carrying the `default` role:
  `llmOptsFor(ai, env, undefined)` is `llmOptsFor(ai, env, thatRef)` —
  wherever it lives (it may live on a provider that is not marked default).
  No `default` carrier: the marked-default provider with no model id — the
  unset-`ai.model` floor; no `providers` key: the no-provider defaults.
- `llmOpts(ai, env)` stays as the name every existing caller uses — it is
  `llmOptsFor(ai, env, undefined)`, the first model's options.
- `withModel(ai, opts, ref)` — gains the config argument; it resolves the ref
  and returns the options of THAT provider and model; a ref of `undefined`
  returns `opts` unchanged (it already is the first model's resolution). The
  call sites that carry a conversation's model pass the conversation's model
  as the ref — `withModel(ai, llmOpts(ai), c.model)`, where `c.model` is
  `undefined` exactly for a session running the first model: the sites never
  split the provider from the model, so a first model on a non-default
  provider resolves whole. The sites: `conversation-turn.ts` (the chat round;
  the compaction request), `conversation.ts` (the request fields'
  derivation), `runtime/services.ts` and the one-shot path — the exact
  per-site wiring is the builder's walk (the call-site list is the map, not
  the patch). `agent.ts`'s `roundFor` and `anthropic.ts` branch on
  `opts.provider` already — once `LlmOpts.provider` is the conversation's
  own, the wires need no structural change.
- **A child's options never leave the conversation's provider.** `roleStart`
  gains the conversation's provider: the role's holder is looked up WITHIN
  that provider's catalogue; the child's ref is that holder's — same provider,
  different model — or, unheld, the conversation's own model plus the note.
  `withModel` therefore swaps the model id inside one provider entry, never
  the entry: provider switching happens only through `/model`, the person's
  act.
- A ref naming an unknown provider or an unknown model resolves to the
  marked-default provider with the ref kept as the model id — the caller says
  one note (`provider "RWB2" is not defined (ai.providers) — using the
  default provider`), the work goes on either way. A bare id that only a
  non-default provider's catalogue carries is simply not offered and not
  matched (`no model or role "Qwen3.8" here (/model lists them)`); an old
  session holding one fails the request in the endpoint's own words — the
  failure is the report.
- `llmConfigNotes(ai)` walks every provider: an unknown `wire` value, and (on
  the anthropic wire) the existing `ai.thinking.budgetTokens` note per
  provider. The marker counts need no note here — the schema already refused
  a wrong one.

### The `/model` picker — grouped by provider — `src/assistant/model-rows.ts`

- The picker draws GROUPS, the repo panel's own pattern (`kind: 'group'` rows
  — `group:local`, `group:remote` — not selectable, the keys skip them): one
  header row per provider, the marked-default provider first, then the rest in
  `ai.providers` key order, each header the provider's `name` (the id when
  unset) with its mark said (`· default`); under it that provider's models,
  each row the model's `name` (the id when unset) plus its role mark (`·
  fast`). Rows of the scope provider are typed as bare ids; rows of the others
  as refs (`RWB2/Qwen3.8`). The reset row stands above the groups
  (`default (Coder · RWB LLM)` — the model carrying the `default` role). A
  provider with an empty catalogue still shows its header — the group says
  what the endpoint is, and the person sees the catalogue is empty.
- `modelRows(ai, scope?)` stays the data source and gains the attribution:
  every row knows its provider (id and `name`) and its role mark; the picker
  derives the groups from the rows. The scope is the asking conversation's
  provider (the marked-default provider when absent). A row's `window` reads
  the ref's catalogue.
- `modelChoice(ai, asked, scope)`: the reset word, a role word resolved within
  the scope, a ref. An unknown provider answers the existing error shape (`no
  model or role "RWB2/ergo" here (/model lists them)`).
- The conversation stores the ref string as its model; the session file's
  `model` field is already a string — no shape change, old sessions restore
  (their bare ids now mean the marked-default provider).
- `roleStart`/`roleModel` resolve by mark within the given provider: a child
  whose agent file names `fast` runs that provider's `fast` holder whole,
  never the role's model id on another provider.

### Start-up gate and autodiscovery

- `config/load.ts`'s gate checks `llmOptsFor` for EVERY provider the config
  names, referenced or not — a provider can be pre-configured before its
  token exists. Two tiers: the marked-default provider's failure refuses
  startup exactly as the flat gate did (exit 1 for the TUI and the one-shot —
  it is the endpoint the app runs on); every OTHER provider's failure is one
  note each (log + start screen), so a person whose secondary token is not
  exported in cron or CI still starts on the default.
- `model-discovery.ts` fetches `GET {baseUrl}/models` once per provider —
  each with that provider's token header — and fills that provider's catalogue
  under the same rules (a person-set key — in the entry or the provider's
  `base` — is never filled over; the fill is capped; failures logged once
  each, non-blocking).

### Secrets, schema, leash

- `buildSecretSet` adds every `providers.<id>.tokenEnv` to the named set
  (beside the `${VAR}` refs).
- Schema: the flat `provider`/`baseUrl`/`tokenEnv`/`model`/`models`/`roles`
  keys are removed; `providers: z.record(z.string().regex(no-slash), z.object({
  default: z.boolean() — REQUIRED on the provider, name: z.string(), wire:
  z.enum(['openai','anthropic']), baseUrl: z.string(), tokenEnv: z.string(),
  base: z.object({ contextWindow…, maxTokens…, maxThinkingChars…, reasoning…,
  effort… }).partial(),
  models: z.record(z.string(), z.object({ role: z.enum(['default','fast','deep']),
  name: z.string(), input: z.array(z.enum(['text','image'])), contextWindow…, maxTokens…, maxThinkingChars…, reasoning…,
  effort… }).partial()) }).partial-with-default-required)
  .superRefine(exactly one provider default: true; at most one model carrying
  `default` across the map; at most one model per non-default role value
  WITHIN each provider).register(appliesOnRestart, {}).optional()` — the
  endpoint of a provider changes together or not at all, and the record as a
  whole carries its marker invariants (each issue worded for the person: it
  names the ids and the role).
- The leash needs no change: everything under `ai` is already the person's.
- **`config set` / `unset` / `get` on the new shape.** The mechanics are the
  existing ones — a dotted key is checked against its schema node before
  anything is written, `setDeep` creates the intermediate records (so
  `config set ai.providers.RWB2.baseUrl …` creates RWB2), `config get` says
  where a value comes from — with three additions the shape demands:
  - **The record's invariants are checked at set time.** The refinements live
    on the `providers` record, a leaf write cannot see them: every set AND
    unset under `ai.providers` re-runs the three invariants over the
    post-write record and refuses with the issue (naming the ids and the
    role) — a file that breaks exactly-one-default, at-most-one-first-model
    or one-holder-per-role-per-provider is never written, by the CLI or by a
    hand edit caught at the guard. Unsetting the only `default: true` is the
    same refusal.
  - **The `appliesOnRestart` mark reaches every leaf.** The node carries the
    registration; `config set ai.providers.RWB2.models.ergo.role fast` must
    be marked restart-bound like `ai.baseUrl` was (the `theme`/`keys` nodes
    already behave this way — the builder verifies `configMarks`' ancestor
    walk and pins it with a test). A session set of any provider key says it
    waits for the next start.
  - **`config get` names the ladder rung.** For a leaf under `models` or
    `base`, the provenance is not just the layer: when the leaf is unset, the
    line says what the ladder resolves to — `via ai.providers.RWB2.base`, `via
    ai.contextWindow`, or `built-in` — read from the shared pure ladder,
    never a second read. A set leaf names its layer as any key does.
- `config_schema`'s key descriptions (`tools-core.ts`) are rewritten for the
  provider shape, the ref syntax and the role marks; the old
  `ai.provider`/`ai.model`/`ai.roles` descriptions go.

## Tests

- Migration (the new surface): a flat file migrates once and idempotently;
  keys spanning both layers land merged in the higher-priority one; `ai.model`
  set marks its model `default` (creating the entry when the catalogue never
  named it), `ai.model` unset marks nothing; `ai.roles` become marks on the
  migrated provider (an unknown-model or out-of-enum role dropped, the line
  naming it); the three collision rules (default wins over a role, first key
  order wins between two roles, out-of-enum or unresolvable dropped) each
  named by the line; a file that already holds a `providers` record loses only
  its flat keys — the record untouched, no second default created; the guard
  accepts the host's write without asking; the one line is said; an
  unwritable layer resolves in memory with its line; a migrated file never
  fires the trigger again.
- Schema tests: the exactly-one provider refinement — zero and two marked are
  refused with the readable issue, one is accepted, `default` missing from a
  provider entry is refused; the role refinements — two models carrying
  `default` across the map refused; two models of ONE provider carrying the
  same non-default role refused (the issue names the provider and the role);
  the same role held by one model in EACH of two providers accepted; a value
  outside the enum refused by the enum itself; a config with no `providers`
  key is valid; a provider id with `/` is refused.
- Unit (pure, direct): `resolveRef` (bare, named, unknown provider, id with
  `/` as a model id), `llmOptsFor` (per-provider defaults and overrides; the
  first model as the ref-less resolution — a `default`-carrying model on a
  non-default provider included; the no-carrier and no-`providers` floors),
  `modelWindow`/`answerCeiling`/`thinkingCapFor` on refs, the inheritance
  ladder (entry over `base` over global `ai.*` over the built-in; `role` and
  `name` never inherited), `roleStart`/
  `roleModel` scoped to the conversation's provider (held → that provider's
  holder; unheld → the degrade note; the child's provider never changes),
  `modelRows`/`modelChoice` with the scope argument (grouped rows: provider
  headers, marks, bare ids in the scope and refs outside it), `llmConfigNotes`
  (unknown wire, anthropic thinking per provider), secrets with several token
  variables, and the config-command surface: a set under `ai.providers` that
  breaks an invariant is refused with the issue and writes nothing (set and
  unset alike), the restart mark reads on a deep provider leaf, `config get`
  names the ladder rung for an unset model leaf; images gated per model — a
  model without `image` in `input` takes attached images as their names with a
  note (at the conversion site and at the attach), unset keeps both, and
  `ai.images.enabled false` still wins.
- E2E: a conversation `/model` to a named ref served by a second scripted
  endpoint; a child started on a role whose holder lives on the conversation's
  (non-default) provider; a child on a provider that does not hold the role —
  the degrade note and the conversation's model; a session restored with a
  bare id (now the marked provider) and with a ref; a provider or model
  renamed with its mark kept — bare-id sessions, the first model and the roles
  still resolve; the gate's two tiers (default failure refuses; secondary
  failure notes and starts); the settings guard asking on a hand-made
  `providers` change; the existing suite green after its boots speak the new
  shape.

## What's left to the builder

- The call-site walk: every `withModel(llmOpts(ai), …)` becomes
  `withModel(ai, llmOpts(ai), c.model)`, site by site — the map is above; the
  exact shape at each site follows the existing flow.
- Where a per-turn `AgentOpts` receives its `LlmOpts` (the conversation builds
  them) — follow the existing path, do not invent a second one; the child
  path passes the conversation's provider into `roleStart`.
- The migration's layer walk (which file holds which key, the merge,
  skip and collision rules above) against `loadConfig`'s real layer code.
- The second-endpoint test fixture for discovery and the e2e rig; the suite's
  boots move to the new shape mechanically.
- Wording of the note lines (migration drops, unknown provider, unheld role,
  gate's secondary tier, discovery per provider) and of the schema issues, in
  the host's voice.

## Size

A project, contained: one resolution module extended, one panel module
extended, one migration pass, two per-provider loops (gate, discovery), one
schema rewrite (with its marker refinements), secrets' named set, docs and a
changelog line. No HOST_API bump, no session-shape change; the one migration
pass replaces what a deprecation period would have been.
