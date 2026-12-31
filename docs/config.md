# Config & environment

Where settings live, how to set them, and the environment variables flow-assist reads.
What the assistant may change on its own is on [safety.md](safety.md), "What the
assistant may set or save".

## Settings and environment

- **Config**: `~/.config/flow-assist/config.json` — schema comes from each
  plugin's `configSchema` (see `config get`).
- **Setting a value**: `config set <key> <value>` saves it to `config.local.json`;
  inside the app, `:config set --session <key> <value>` changes it for that run only —
  nothing is written, and the next start has the saved value again.
  The TUI is a client of the machine's one daemon (`docs/usage.md`, "The one brain"), and
  the two processes hold their own config. `:config set` in the TUI changes the CLIENT's
  own keys — `ui.*`, `theme.*`, `keys.*`, `keycaps.*`, and the chat plugin's own settings —
  which the screen uses at once; a client key read only when the TUI starts (`ui.mouse`,
  `ui.hover`, `keys`, `theme`, `keycaps`) takes effect at the next TUI start and the toast
  says so. A key the DAEMON reads (`ai.*`, `shell.*`, `web.*`, `fs.*`,
  `agents.*`, `pipelines.*`, `sessions.*`, `memory.*`, `project.*`, `workspace.*`, `user.*`,
  `cache.*`, `debug.*`, and a plugin's `roots` — with `plugins` and `plugins.<name>`,
  which hold them) is refused there with the way out:
  `flow-assist config set <key> <value>` from a shell, then `flow-assist serve --reload`.
  A key the daemon reads only at its start (`ai.providers`,
  `ai.disabledTools`, the plugin set) waits for a daemon
  restart — `flow-assist serve --stop`, then `flow-assist serve` — and the reload names it.
  Tab completes a key from the whole schema, set or not (`agents.maxAuto`, `ai.taskRounds`), and
  the values of an enum or a boolean key. A key that holds a map (`keys`, `theme`) completes as
  itself, not by the names inside it.
  `config unset <key>` removes a saved value (`:config unset --session <key>` only the
  one for this run). `config get <key>` says where the value comes from: `session`,
  `local` (`config.local.json`), `config` (`config.json`) or `default`. A catalogue
  leaf of `ai.providers` that is unset also names the rung its value resolves from:
  `via ai.providers.<id>.base`, `via ai.<field>` or `built-in` (see "The model",
  below).
- **The look**: `ui.theme` is `system` (the default), `light` or `dark`. `system` follows
  the terminal's own light/dark scheme as it changes (macOS switches it by itself and
  the terminal follows); `light` and `dark` pin one whatever the terminal says. It is
  read live: `:config set ui.theme dark` in the running app repaints it at once; a value
  written into `config.local.json` from outside a running app is read at the next start —
  there is no file watcher. See [usage.md](usage.md), "The look". The key is the
  person's — the assistant has no mark for it. The palette is a set of
  overrides per scheme: `theme.dark` and `theme.light` each hold `base` — the 16 roles
  (`bg text muted border accent selected highlight danger ok warn fieldBg fieldText
  fieldBorder panelBg highlightStrong highlightText`, meant in [plugins.md](plugins.md),
  "Screens") — and one record per surface (`chat`, `log`, each plugin that declares
  `colors`). A value is a colour or `${base.<role>}`, which resolves inside its scheme.
  Only what you set is saved: a key you leave out takes the host's default for that
  scheme, so `:config set theme.dark.base.accent '#d77757'` moves everything that
  refers to `accent` in the dark scheme and nothing in the light one, and
  `:config unset theme.dark.base.accent` hands it back. The chat's keys, at
  `theme.<scheme>.chat`: `accent`, `shell`, `assistantAccent`, `userBg` (the person's
  messages), `fieldBg`, `bgAccent`/`bgBg` (a background result), `warn`, `ok`,
  `add`/`del` (a diff row: what came in, what went out — the `✎` block, a diff the
  assistant writes and the `/diff` panel alike) with `addBg`/`delBg` (the ground those
  rows sit on), `idleBorder`, `askBg`/`askInk` (a kept question and the answer it got),
  the markdown prose of an answer — `mdHeading`, `mdCode`, `mdLink`, `mdList`,
  `mdQuote` — `pulse`, `thought`, `plan`, and the context bar's segments
  (`ctxInstructions`, `ctxTools`, `ctxMemory`, `ctxPlan`, `ctxSummary`, `ctxScreen`,
  `ctxMessages`, `ctxImages`). A plugin's keys live at `theme.<scheme>.<plugin>.<key>`.
  A surface takes the 16 roles and its own keys — the chat's above, the keycaps' `bg`
  and `text`, a plugin's the keys its manifest's `colors` declares — and `config set`
  refuses any other key, naming it; a plugin whose manifest cannot be read (one not
  installed) is not checked. A hand-edited theme never keeps the app from starting: a
  value that is no colour, a key its surface does not draw, and a surface nothing draws
  are left out and named once, on the start screen and in the log.
  Flat `theme.*` keys, `theme.modals.*` and `plugins.<name>.colors` are the old format:
  they are not applied, and the start screen and the log name them (a one-shot prompt
  names them on stderr), with the words to remove one that `config.json` holds.
  `flow-assist config migrate-theme` moves them under `theme.dark` (what differs from
  the host's palette, `${token}`s rewritten to `${base.<role>}`) and unsets the old
  keys; a key written in `config.json` is named, not touched, and a value that has no
  place in the new format is listed as dropped.
- **A side question** (`/btw`): `ui.btw` is `chat` (the default) or `dialog` — where the
  answer to a `/btw` question is presented, as a row pair in the conversation or in a
  modal over it. Read live: `:config set ui.btw dialog` changes the next ask in the
  running app. The key is the person's — the assistant has no mark for it.
- **The model**: an endpoint is one record under `ai.providers`, and a conversation
  runs one model of it, named by a **ref** — `<provider>/<model>`, or a bare model id
  on the record marked `default: true`:

  ```jsonc
  {
    "ai": {
      "providers": {
        "RWB": {
          "default": true,                     // what a bare model id means
          "wire": "openai",                    // 'openai' (the default) | 'anthropic'
          "name": "RWB LLM",                   // what the UI calls it — the id when unset
          "baseUrl": "https://llm.example.com/api/v1",
          "tokenEnv": "RWB_LLM_TOKEN",
          "base": { "reasoning": "toggle", "maxThinkingChars": 32000, "input": ["text", "image"] },
          "models": {
            "coder":      { "role": "default", "name": "Coder", "contextWindow": 512000 },
            "coder-mini": { "role": "fast", "contextWindow": 262144 }
          }
        },
        "RWB2": {
          "wire": "openai",
          "name": "RWB LLM 2",
          "baseUrl": "https://gateway.example.com/v1",
          "tokenEnv": "RWB_LLM_2_TOKEN",
          "models": {
            "Qwen3.8": { "role": "deep", "contextWindow": 1010000, "maxTokens": 32000 }
          }
        }
      }
    }
  }
  ```

  The record's key is the machine id its refs use — a plain word, no `.` and no `/` in
  it (the schema refuses one); the optional `name` is what the panel, the notes and the
  start screen call it. `wire` is `openai` — an OpenAI-compatible chat-completions API —
  or `anthropic`, Anthropic's own Messages API: a record that names no `baseUrl` and no
  `tokenEnv` takes that wire's own defaults (`https://api.anthropic.com/v1`,
  `ANTHROPIC_API_KEY`). A base URL of your own includes the `/v1` — requests go to
  `<baseUrl>/messages` on the Anthropic wire. Exactly one record carries
  `default: true`, the mark is true-only (an explicit `false` is refused), and the
  schema refuses the whole map when the marks are missing or doubled — the issue names
  the ids. The tools, the system prompt and the turn so far are cached between
  requests, the context meter counts the cached part, and the model's thinking shows
  in the chat as one `▸ thought` fold per round, where the model thought it (`^o`
  opens them all).

  **The catalogue and the ladder.** `models` is the record's catalogue, keyed by model
  id; an entry says what one model can hold — `contextWindow`, `maxTokens` (that
  model's own answer ceiling, sent to the provider as `max_tokens` on this wire, on
  the OpenAI-compatible one, and on the compaction request), `maxThinkingChars` (the
  run guard's length cap for one round's thinking), `reasoning` (`effort` or `toggle`)
  with `effort`, `role`, `name` and `input`. Every field but the identity ones
  (`role`, `name`, `input`) climbs a ladder: the entry's own value, else the record's
  `base` field, else the global `ai.<field>` key (`ai.contextWindow`, `ai.maxTokens` —
  the only two that have one), else the built-in default. `config get
  ai.providers.RWB2.models.qwen3.maxTokens` names the rung an unset leaf resolves
  from. An id holding a dot cannot be reached through these key paths: a dotted
  model id is set and read only with its record's `models` map whole
  (`config set ai.providers.RWB2.models '{…}'`), and provider ids exclude dots
  by schema. One answer's ceiling resolves as `ai.maxTokens` over everything, else the
  ladder's value, else the room the window leaves after what the conversation last
  sent — `min(32 000, max(1 024, floor(window × 0.99) − input − 1 024))`. A provider
  that refuses the field by name is asked once more without it (the OpenAI-compatible
  wire) or at 8 192 (this one), and the refusal is remembered for the run. Thinking
  counts against the ceiling: `config set ai.thinking '{"adaptive":true}'` asks a model
  on an `anthropic` record to think as much as it sees fit and shows a summary of it;
  a fixed `'{"budgetTokens":4096}'` is for older models only (the current ones refuse
  it), and a budget that leaves the answer less than 1024 tokens under the ceiling is
  lowered (the log says so at start; a ceiling that shrinks with the window lowers it
  silently later in the conversation). Unset, the model thinks as it does by default
  and its thinking is not shown.

  **The upgrade is by hand, once.** The flat keys (`ai.provider`, `ai.baseUrl`,
  `ai.tokenEnv`, `ai.model`, `ai.models`, `ai.roles`) are gone from the schema.
  The resolution still reads them wherever no provider record resolves:
  `ai.provider` picks the wire (each with its own defaults — the
  OpenAI-compatible floor reads the token from `LLM_TOKEN` unless `ai.tokenEnv`
  names another), `ai.baseUrl` carries the endpoint, and `ai.model` names the
  model the config runs (it answers only where no record carries
  `role: 'default'`). The start refuses on them, naming the keys and where they
  go:

  ```sh
  config: ai.provider/ai.baseUrl/ai.tokenEnv/ai.model/ai.models/ai.roles are gone — move them to ai.providers.default (docs/config.md)
  ```

  The move is your edit: one `ai.providers.default` record marked `default: true`,
  holding wire, base URL, token variable and the catalogue; `ai.model`'s id becomes
  that record's model carrying `role: 'default'`; each `ai.roles.<name>` becomes
  `role: <name>` on the entry it named. The host rewrites nothing — the guard asks
  about your hand-made change once, as about any.

  **The gate is two-tier.** At a start, every record's resolution is checked. The
  marked-default record's missing base URL or token refuses to start:

  ```sh
  config: the default provider (ai.providers.default) is not fully configured — set its baseUrl and the token env (tokenEnv, default LLM_TOKEN); chat/prompt need both
  ```

  Any other record's failure is one note on the start screen and in the log
  (`ai.providers.RWB2 is not fully configured — set its baseUrl and the token env
  (tokenEnv, default RWB_LLM_2_TOKEN); a conversation that names it needs both`), so a
  secondary endpoint whose token is not exported yet never keeps the app from starting.
  The model id is a gate condition through the map's invariants: a config whose
  `ai.providers` carries no model marked `role: 'default'` is refused at load
  (`ai.providers marks no first model — one model must carry role: default`); a config
  with no `ai.providers` at all sends no model id and each endpoint's own default
  answers. Discovery runs per record
  too: each endpoint's own `/models` is asked once at start (the marked-default one
  first) and fills in the limits you have not set yourself — in an entry or the
  record's `base`; a record that fails logs once and never blocks the others.
- **The assistant's language** (`ai.language`, `ai.assistantLanguage`) steers nothing:
  the reply is English unless you explicitly ask for another language in the chat, and
  what it writes or persists follows the reply language. Both keys stay in the schema so
  an older config still loads, and the log says once at start that they steer nothing.
- **Steering the model's tool calls** (`ai.parallelToolCalls`): `true` asks the model to
  emit several tool calls in one message, `false` asks it to keep to one. The steering
  rides as `parallel_tool_calls` on the OpenAI-compatible wire, only while tools are
  active; on the Anthropic wire it is a no-op. Unset — nothing is sent and the
  provider's own default holds (usually parallel calls, for models that allow them).
  The key is the person's — the assistant has no mark for it.
- **Concurrent tool execution** (`ai.parallelRuns`, on by default): the host may run a
  round's independent read-only tool calls together, keeping their results in the order
  the model wrote the calls. `config set ai.parallelRuns false` returns the sequential
  behaviour, one call after another. Writes and the host's own shell tools
  (e.g. `run_command`, `cd` — they share one working directory) are always
  sequential, each write with its own y/n; a plugin tool may declare `serial: true`
  to never join a batch — also the person's.
- **Environment**: the host reads `LLM_TOKEN` (or the variable each provider's
  `tokenEnv` names — `ANTHROPIC_API_KEY` for a record whose `wire` is `anthropic` and
  names none) and the optional `FLOW_ASSIST_PLUGIN_REGISTRY_URL` /
  `FLOW_ASSIST_PLUGIN_REGISTRY_PROJECT` / `FLOW_ASSIST_PLUGIN_REGISTRY_TOKEN` — see `.env.example`.
  A plugin documents its own variables and declares them in its manifest's
  `requiredSettings`. Secrets belong in env, not in the config file.
- **Where `.env` is read from**: Bun loads `.env` from the **directory you start
  the app in** — the current working directory, which is the install directory
  only when you start it from there (and never the config directory). This holds
  for `bun run src/cli.ts`, the linked `flow-assist` command and a compiled binary
  alike. So a `.env` in the install directory (next to `.env.example`) is found
  only when you start the app from there; started from a project, the app sees no
  `LLM_TOKEN` and no plugin token (a tracker's, say). To have the tokens wherever
  you start it, export them in your shell profile instead (`export LLM_TOKEN=…` in
  `~/.zshrc`), or start the app from the directory that holds the `.env`.
- **Who you are**: `config set user.name <name>` (and optionally `user.login`)
  lets the assistant address you. Unset, nothing about you is sent to the LLM.
- **Agent files**: `agents.maxAuto` (`ask`, `reads` or `all`; `reads` when unset) is the
  highest auto mode an agent file may run in — its own `auto:` line says what it asks for,
  and the lower of the two applies. Only you can set it; the assistant cannot. See
  [usage.md](usage.md), "Agent files".
- **Pipelines**: `pipelines.maxConcurrent` (2) — how many runs may be in flight at once;
  `pipelines.maxDeferrals` (3) — how many times one chain may wait for its next trigger;
  `pipelines.askWaitMs` (900 000 — fifteen minutes) — how long an unattended y/n or
  question waits before its no-answer path; `pipelines.handbackMs` (300 000 — five
  minutes) — how long a person's takeover may sit without them before the wheel goes back
  to the daemon; `pipelines.keepRuns` (200) — how many runs one source's ledger keeps;
  `pipelines.restWaitMs` (86 400 000 — one day) — how long a deferred chain waits for its
  next trigger before a single wrap-up turn. They are the daemon's and the person's, never
  the model's. See [usage.md](usage.md), "Pipelines that run themselves".
- **Project instructions**: each `AGENTS.md` between the shell's directory and its
  `shell.roots` entry rides in the system prompt — see
  [usage.md](usage.md), "Project instructions". `project.instructionsCap` says how
  many bytes of each file are read (32 768 when unset; `0` — no cut, the files ride
  whole). A file under the cap is never touched; one over it is cut at a line
  boundary and the cut is said — a note in the prompt with how many lines were left
  out, and the chat's note naming the cap. How big your instructions are is your
  editorial call; only you can set the key, and the assistant cannot. The chat names
  the chain's share of the context window when it grows large, and `/context` shows
  it as `instructions`.
- **Reading the web** (`web_fetch`): `web.allowlist`, `web.maxBytes` and
  `web.timeoutMs` — see [safety.md](safety.md), "Reading the web".

## Models and roles

Work asks for a model by **role**, and a role is a mark on a catalogue entry: an agent
file's `model:` line or the `subagent` tool's `model` argument names `fast` or `deep`,
and the model whose entry carries the mark serves it — within the provider the
conversation runs on. A role is a word that travels between machines; the model ids
are each config's own.

```sh
flow-assist config set ai.providers '{"RWB":{"default":true,"wire":"openai","baseUrl":"https://llm.example.com/api/v1","tokenEnv":"RWB_LLM_TOKEN","models":{"coder":{"role":"default","contextWindow":512000}}}}'
flow-assist config set ai.providers.RWB.models.coder-mini '{"role":"fast","contextWindow":262144}'
flow-assist config set ai.providers.RWB.models.big-model '{"contextWindow":512000,"maxTokens":16000}'
flow-assist config set ai.providers.RWB2.models.thinker '{"reasoning":"effort","effort":"high"}'
```

A set of one leaf (`ai.providers.RWB2.baseUrl …`) re-checks the map's invariants over
what the files would hold after the write — on a map that does not yet carry its one
`default: true` mark, the set is refused (`ai.providers marks none — exactly one
provider must carry default: true`): write the whole record first, or set
`ai.providers` whole, as above. Any set under `ai.providers` waits for the next start
and says so.

- **`role: 'default'`** is the first model — exactly one model in the whole map carries
  it: a map with none is refused at load (`ai.providers marks no first model — one model
  must carry role: default`), and a second is refused with the issue naming both refs. A
  conversation without a model of its own starts there, and `/model default` returns to
  it.
- **`fast` and `deep`** are held per provider, and several models may carry the same role
  — within one record or across records; a role resolves to the first model of the
  provider's catalogue that carries it. A role the conversation's provider does not hold
  is not an error: the work runs on the conversation's model and one note says so (`role
  "deep" is not held here (RWB) — using the conversation's model`).
- **A scope's `model:` is a model ref** — a class (`default`, `fast`, `deep`) or
  `<provider>/<id>`. A class climbs a ladder within the run's provider: the class asked
  for, the nearest classes below it (`deep` → `fast` → `default`, `fast` → `default`), the
  first model that provider holds, the first model anywhere — each rung but the asked one
  with a note saying what was used. A ref that names a provider resolves against that
  provider's catalogue, whatever provider the conversation runs on (see
  [usage.md](usage.md), "Scopes").
- **Refs** name a model across providers: `<provider>/<model>` for another record's
  model, a bare model id for the marked-default record's. The text before the first
  `/` is read as a provider only when one by that name exists, so a bare id may still
  name a model whose own id contains a `/` (an OpenRouter-style id on the marked-default
  record). What you type is always a ref or a role word — an entry's `name` is what
  the UI calls it, never what matches (see [usage.md](usage.md), "The model this
  conversation runs").
- **A child stays on its provider.** A subagent or task inherits the conversation's
  provider, and a role resolves within that provider's catalogue — same provider,
  different model. The `subagent` tool's `model` argument is a ROLE the person marked on
  a model of this conversation's provider, never a way to another endpoint; switching
  provider is your act, `/model` with a ref. A scope's `model:` ref that names a provider
  (`<provider>/<id>`) resolves against the provider it names, whatever provider the
  conversation runs on (see [usage.md](usage.md), "Scopes").
- **`input`** on a catalogue entry names the modalities the model takes
  (`["text", "image"]`); unset reads as both. A model without `image` in its entry
  gets an attached image's name as text with a one-line note instead of the bytes —
  never the API's 400 — and a tool's images are dropped with a note the same way;
  `ai.images.enabled false` still turns images off for every model first.
- **`reasoning` and `effort`** on a catalogue entry say how that model is asked to
  think — the shape of the one field the wire carries. The shape is declared because a
  gateway ignores a field it does not know without a word, and a guessed key would be
  silence itself: `effort` sends one `reasoning_effort` field with the level the entry
  names (`low`, `medium`, `high`); `toggle` sends `chat_template_kwargs.enable_thinking`
  — on for any level but `off` — for the vLLM/Qwen3 family where thinking is switched.
  An `effort` model sends the level as written; a `toggle` model turns thinking on for
  every level but `off`, which turns it off. Unset — and on a value this host does not
  know, said once in the log — the request carries no thinking field at all, whatever
  the shape: the provider's own default speaks. The levels a picker offers are what
  the shape can say — `off`/`on` for `toggle`, `low`/`medium`/`high` for `effort`.
- **`maxThinkingChars`** on a catalogue entry (or the record's `base`), in characters,
  is the most thinking one round on that model may keep. The run guard watches the
  live stream and cuts a round past it; a round that had written no answer yet ends
  the turn as `stopped (the thinking ran away (N chars) before any answer was
  written)`. 24 000 when unset, for every model. The unit is characters, never tokens
  — only the text is observable while the stream runs. Name it for a model that thinks
  longer than the default: `flow-assist config set ai.providers.RWB.models.coder
  '{"maxThinkingChars":48000}'`.
- **`ai.contextWindow`** (200 000 otherwise) is a ladder rung: the window of a model
  the catalogue does not name. The window of a named model is its entry's
  `contextWindow`, or the record's `base.contextWindow`; the context meter (`ctx N%`),
  the automatic compaction and the recall measure against the window of the model the
  work runs — so a subagent on a `deep` model with a big window counts against that,
  not the chat's.
- **A provider id is a plain word; a model id may carry a dot.** A `.` or a `/` in a
  record's key is refused by the schema. A model id may carry either, but every
  config key is a dot path, so `config set
  ai.providers.RWB.models.big-model.v2.contextWindow 512000` reads `big-model` and
  `v2` as two keys and is refused (`unknown key`). Set the whole entry in one call
  instead: `flow-assist config set ai.providers.RWB.models.big-model.v2
  '{"contextWindow":512000}'`, or write it in `config.json`.

Each conversation runs one model: the session's own if you chose one in the chat with
`/model` (it lives in that session's file, not here), what its role resolved to when it
started (a subagent or task with no role runs the model of the conversation that started
it), else the first model. `/model` takes a role word, an id of this conversation's
provider, a ref for another provider's model, or `default` — the reset to the first
model — and writes nothing to the config: a session that chose its own model keeps it
while the config changes under it (see [usage.md](usage.md), "The model this
conversation runs"). A name it does not know is refused with `no model or role "nope"
here (/model lists them)`.

The whole `ai.providers` map sits under `ai`, the model's own leash: only you can set
it (see [safety.md](safety.md), "What the assistant may set or save"), and it waits
for the next start — a set under it, by you or by `flow-assist config set`, takes
effect at the next start and says so. The map's invariants (exactly one
`default: true`, exactly one model carrying `role: 'default'`, and any number of holders
for the other roles) are re-checked
over the whole subtree before anything is written — by `config set`, by the settings
guard, and at `serve --reload`; a change that would land an incoherent map is refused
with the schema's issue, naming the ids and the role.

## Plugins

Source lives in `plugins-available/<name>/`. Enable a plugin with

```sh
bun run src/cli.ts plugins install <name>     # symlinks plugins-enabled/<name>
bun run src/cli.ts plugins install ./notes-0.1.0.tar.gz          # a plugin archive
bun run src/cli.ts plugins install https://…/notes-0.1.0.tar.gz  # or its https URL
```

An archive is what `plugin:publish` packs: one top-level `<name>/` with the plugin's
`manifest.json`. It is unpacked into `plugins-available/` and enabled; one with a
link, a `..` or anything outside that directory is refused before a byte is written.
A newer archive replaces one installed from an archive; a plugin you checked out is
never overwritten.

A plugin loads only when you trust it. `plugins install` trusts what it installs; a
plugin put into `plugins-enabled/` another way — a link you made by hand, an installer
script that unpacks and links — is named on the start screen as `not trusted —
flow-assist plugins trust <name>` until you run that. An installer script that unpacks
each version into the same `plugins-available/<name>` and links
`../plugins-available/<name>` keeps a plugin trusted across updates; a plugin new to it
needs one `plugins trust`. A link that now leads somewhere else shows both places, and
`plugins trust` asks before it trusts the new one (`--yes` answers for you). The first
start after upgrading trusts everything already enabled, once, and the start screen
lists it. `plugins ls` marks an untrusted plugin, and `plugins remove` forgets the
trust. In the app, `:plugins` lists them, disables and enables one (its link waits in
`plugins-enabled/.disabled/`, still installed; a disable forgets the trust, so an enabled
plugin waits for `y` or `plugins trust`; `plugins install` enables it again too),
restarts one in another language and trusts one (docs/usage.md, "Plugins:
`:plugins`"). See
[safety.md](safety.md), "Plugins and memory changed behind the app's back".

```sh
bun run src/cli.ts plugins trust <name>       # trust a plugin in plugins-enabled/
```

Each plugin ships a `manifest.json` and a `shape` (commands/keys/views/surfaces/
aiTools/services/tools/configSchema). Tool groups are delivered by plugins; there
is no separate tools repo.

Plugins here: `gitlab` (glab CLI), `repo` (local clones and git) and `mcp` — the tools of
MCP servers, reached over Streamable HTTP or started as a command (Safari's
`safaridriver --mcp`), each call asked about first (`plugins-available/mcp/README.md`). A
plugin's settings are set like the host's: `config set plugins.<name>.<key> <value>` —
`config set` knows a plugin's keys only where the plugin declares a `configSchema`; one
that declares none keeps its settings hand-edited in `config.local.json` (the `canvas`
plugin is one). `repo`
reads and writes only inside `plugins.repo.roots`, and without it inside the shell's
`shell.roots`; it also carries the skill `repo/change-discipline`, rules for a code
change from the ticket to the merge request (docs/usage.md, "Skills"). A config that
still sets the roots as `fs.roots` works for one more
release, and the log (`L`) says where to move it.

The chat's own `plugins.assistant.mode` (`panel` or `full`) is where it opens,
and it is what `/mode` saves: `/mode full` moves the chat now and writes the key to
`config.local.json`, so the next start opens the same way (it is read at start, which is
why `config set` of it says it waits for the next start). A mistyped `/mode`, a bare
`/mode` and `/mode window` save nothing.

`plugins.assistant.pickerScope: true` makes `^n` in the sessions picker open the scope
chooser first (the new session may then be started under a scope); off by default, `^n`
starts the session at once. `/new @@<scope>` needs no flag and starts a scoped session
any time (docs/usage.md, "Scopes").

Writing one: [plugins.md](plugins.md).
