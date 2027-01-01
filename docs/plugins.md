# Writing a plugin

flow-assist itself knows no company, no tracker and no system. Everything specific
comes from plugins: tools the model can call, `:` commands, keys, screens, config.
This page builds one — [`examples/notes`](../examples/notes), a notebook the
assistant reads and adds to — and then lists the rest of the contract. The example
runs in the host's test suite (`src/__tests__/example-notes.e2e.test.ts`), so what
is written here is what works.

## Where a plugin lives

A plugin is a directory with a `manifest.json` and an entry module. The host loads
the plugins linked into its `plugins-enabled/`:

```sh
ln -s ../examples/notes plugins-enabled/notes     # a plugin kept anywhere
bun run src/cli.ts plugins trust notes            # …which loads once you trust it
bun run src/cli.ts plugins install <name>         # or one from the plugin registry
```

`plugins-available/` holds the bundled ones (`repo`, `gitlab`, `mcp`); a plugin of your own —
the `canvas` surface, say — lives in a repository of its own and is linked from there. A plugin runs
with the host's rights, so the host loads only one the person trusts: `plugins install`
trusts what it installs, and a link made any other way — by hand, by an installer
script — waits for `plugins trust <name>`; until then the start screen says
`not trusted — flow-assist plugins trust <name>`. Trust is the plugin's name and where
its link leads, so pulling a newer version into the same directory keeps it, and a link
moved elsewhere needs trusting again. A plugin's name is letters, digits, `.`, `_` and
`-`, starting with a letter or digit; any other is refused ([safety.md](safety.md), "Plugins and memory
changed behind the app's back").

```
notes/
├── manifest.json     name, version, description (shown on the start screen), tools
├── package.json      "main": "./src/index.ts" — the entry (else ./src/index.ts)
└── src/index.ts      the builder
```

```json
{ "name": "notes", "version": "0.1.0", "hostApi": 4, "flowtty": ">=1.0.0-alpha.49 <1.0.0-alpha.50",
  "description": "A notebook the assistant reads and writes", "tools": ["notes"] }
```

A manifest may also list `requiredSettings` — the environment variables the plugin
cannot work without (a token): the host says a plugin is missing settings instead of
loading it half-working.

### Agents

A manifest may also list `agents` — paths of agent files inside the plugin's directory, each
a Markdown file that describes a named subagent (docs/usage.md, "Agent files"):

```json
{ "name": "notes", "version": "0.1.0", "hostApi": 4, "agents": ["agents/summarize.md"] }
```

An agent is named `<plugin>/<file name without .md>` (`notes/summarize`), and `@summarize`
reaches it while no other plugin's agent has that short name. A path that leaves the plugin's
directory (a link out included), a name two of the plugin's files share, a file with an error
and a value that is not a list of paths are shown as errors by `/subagent @` and the agent is
not offered. The files are found only while the plugin is installed, enabled and trusted, and
they need no trust of their own: trusting a plugin trusts its agents, and a plugin linked to a
development checkout changes its agents without a new trust.

### Skills

A manifest may also list `skills` — directories inside the plugin's directory, each holding a
`SKILL.md` and any files beside it (docs/usage.md, "Skills"); the path of the `SKILL.md` itself
is accepted too:

```json
{ "name": "notes", "version": "0.1.0", "hostApi": 4, "skills": ["skills/new-ticket"] }
```

A skill is named `<plugin>/<directory name>` (`notes/new-ticket`), and `new-ticket` reaches it
while no other plugin's skill has that short name. A path that leaves the plugin's directory (a
link out included), a name two of the plugin's entries share, a skill with an error and a value
that is not a list of paths are shown as errors by `/skill`, and the skill is not offered. The
skills are found only while the plugin is installed, enabled and trusted, and they need no trust
of their own: trusting a plugin trusts its skills, and a plugin linked to a development checkout
changes its skills without a new trust.

### Skills a plugin serves

A plugin may also serve skills of its own — a set a server it talks to gives it, or one
it builds at runtime — through the `skills` hook of its shape. The host calls the hook
whenever it reads the skill list (the turn's list at its first request, a `/skill`
listing, a `skill` tool call), so the hook answers at once from what the plugin already
holds and never blocks; a slow answer belongs behind `ready`, not in the hook.

```ts
skills: () => [{
  id: 'mcp/notes/notes-style',            // mcp/<server>/<skill-path>
  name: 'notes-style',                    // the display name (frontmatter `name`)
  description: 'How to write a note',     // one line
  path: 'notes://notes-style/SKILL.md',   // the SKILL.md resource URI
  hash: '4308e0dc…',                      // sha256 over the listing's resource list
  filePaths: ['SKILL.md'],                // paths under the skill's root, SKILL.md first
  read: async (file) => ({ ok: true, text: '…' }), // its text, or why it cannot be read
}],
```

The id is the whole identity: `mcp/<server>/<skill-path>`, three segments or more, each
`[A-Za-z0-9][A-Za-z0-9._-]{0,63}`, and the host reads the server from the id's second
segment (the skill's `source` is that server). The host offers an entry only when its id
has that form and it carries a non-empty `name`, `path` and `hash`, a string
`description`, at least one `filePaths` entry and a `read` function; anything else is
dropped, with a log line naming the plugin and the id (said once per plugin in the app).
The first plugin to serve an id keeps it; a later plugin's same id is dropped and said so.
`filePaths` names the files under the skill's root, `SKILL.md` first, and `read(file)`
answers `{ ok: true, text }` with that file's text (`SKILL.md` when no file is named) or
`{ ok: false, message }` saying why it cannot be read.

A served skill is listed only once the person approved it: its trust record is its own
(`skill:mcp:<server>:<uri>`, held against the listing's `hash`), and trusting the plugin
never covers what it serves. A served skill is never preloaded — it is loaded on demand,
with the `skill` tool or `/skill`. An older host never calls the hook and the plugin
still runs; the hook is an optional field of the shape, so `hostApi` stays 4.

### Scopes

A manifest may also list `scopes` — paths of scope files inside the plugin's directory, each
a Markdown file that describes a named scope:

```json
{ "name": "notes", "version": "0.1.0", "hostApi": 4, "scopes": ["scopes/base.md"] }
```

A scope is named `<plugin>/<file name without .md>` (`notes/base`), and `base` reaches it
while no other plugin's scope has that short name. A path that leaves the plugin's
directory (a link out included), a name two of the plugin's files share, a file with an
error and a value that is not a list of paths are shown as errors by `/scope` and the scope
is not offered. The files are found only while the plugin is installed, enabled and
trusted, and they need no trust of their own: trusting a plugin trusts its scopes, and a
plugin linked to a development checkout changes its scopes without a new trust.

A plugin's scope file may name the skills it preloads with `skills-list: notes/ticket`
(comma-separated, each `<plugin>/<name>` with a required slash): under the scope's `preload`
mode the host loads them into the run's system prompt, and an agent file using the scope
needs no `skills:` of its own. A scope that names skills carries the `skill` tool in its
resolved allow-list without listing it in `tools:`, and the run's skills index names only
the skills it names — the host's other skills stay out of the prompt. An older host that
does not know the key refuses the file as `unknown key "skills-list"` naming the keys it
accepts, so the scope is not offered; a plugin has no way to check that the host understands
it — it sees only `host.hostApi`, which stays 4.

A plugin never controls composition: a person's scope includes a plugin's scope only
explicitly, by name (`include: notes/base`). `scopes` is additive — `hostApi` stays 4, an
older host ignores the field, and a plugin that relies on it may check that the host offers
its scope.

The person sees your plugin in the app's `:plugins` list: its version, its state, what
it brings, and — on ⏎ — your manifest's description and ranges, why it was skipped (a
builder that throws says its message there), and its settings. From there they may
disable it: your tools leave the assistant at once, and a call to one is told it is gone;
your screens, keys and commands stay until the app restarts, so nothing of yours needs
to handle being disabled. A plugin in another language may be restarted there: the host
says `shutdown`, closes its transport and starts it again, and a new `hello` follows. `hostApi` and `flowtty` say what the plugin is built for —
see [Compatibility](#compatibility).

### Pipelines

A manifest may also list `pipelines` — paths of pipeline definition files inside the
plugin's directory, each a YAML document naming an agent file, its typed arguments and
which plugins may start it (`docs/usage.md`, "Pipelines that run themselves"):

```json
{ "name": "notes", "version": "0.1.0", "hostApi": 4, "pipelines": ["pipelines/release.yaml"] }
```

A plugin's pipeline is named `<plugin>/<name>` (`notes/release`, `run('notes/release', …)`):
the plugin's name is part of the name, so it shadows and is shadowed by neither a project's
nor the person's definition. A path that leaves the plugin's directory (a link out
included), a duplicate name or a `pipelines` value that is not a list of paths is shown as
an error by `/pipeline` and the definition is not offered; a broken definition's file — a
parse or definition error — is listed with its reason and no door starts it. The
definitions are found only while the plugin is installed, enabled and trusted, and they
need no trust of their own: trusting a plugin trusts its pipelines. `pipelines` is
additive — `hostApi` stays 4, an older host ignores the field, and a plugin that relies on
it checks that the host offers its pipeline door (`host.services.pipelines.run` and
`.canRun`, below).

## Where the halves run

A plugin is one module, but its two halves live in different processes when the chat
runs as a client of the machine's one brain (`docs/usage.md`, "The one brain"):

- **The brain half** is everything the model or a tool call touches: `tools`, `aiTools`,
  `skills`, `services`, an MCP server's connections. It loads in the daemon, and its
  `setup()` runs there.
- **The client half** is everything the person sees: `surface`, `components`, `views`,
  `viewRenderers`, `screens`, the palette, the plugin's visual chrome, its commands and
  keys. A plugin with a client half loads in the daemon too (so its tools stay honest)
  AND in the TUI (so its screen renders and its keys act). Its `setup()` therefore runs
  **twice**, once per process: keep it cheap and stateless enough for that — seed an
  idempotent store, do not depend on the other process having run first.
- A plugin with **no client half** — the common MCP/tools-only case — declares
  `"brainOnly": true` in its manifest:

  ```json
  { "name": "mcp", "version": "0.1.0", "hostApi": 4, "tools": ["mcp"], "brainOnly": true }
  ```

  The TUI then never imports its module: its dependencies, its MCP connections and its
  `setup()` stay in the daemon. A plugin with both halves that cannot tolerate two
  `setup()` calls says `"brainOnly": true` the same way and is loaded brain-side only.
  The `:plugins` panel honours the declaration wherever it loads a plugin, and such a
  plugin's row in the list says `daemon-only (brain) — the daemon loads it` — its not being loaded
  in the TUI is the design, not a failure — followed by the tool groups its manifest
  declares (`· 1 group: gitlab`), and `t` names the same. Its `commands` are the daemon's
  too: the client's lists name each as daemon-only, never in a form to type — the daemon
  has no command surface of its own, so the honest answer is that the person's screen
  cannot run it (`docs/usage.md`, "MCP servers"). The panel's actions act on the
  disk and on the trust record: a restart or a load of a brain-only plugin is the
  daemon's (`serve --restart`), and the panel names that rather than acting locally. Its
  settings are set from a shell (`flow-assist config set plugins.<name>.<key> <value>`, which
  reads every plugin's exported schema without building it): the screen's `:` line
  cannot check a key of a plugin it never loads, and its refusal names that command.
- `chatContext` is asked of the **brain half**: before every request to the model the
  daemon asks its own instance of each plugin, and the items it returns become the block
  that ends the request — the model's view of the screen. Ask it here for what the model
  needs to know about the state the brain holds (the drawings, the board, the open
  document); the TUI asks its own half of the same hook as it draws, only to name the
  screen in the chat's title and count it in the context meter. A two-half plugin's
  `chatContext` therefore runs in both processes, and each instance reads the store its
  own half keeps.
- `afterWrite` fires on every instance a turn's applied write reaches: the daemon calls
  the brain half's (a brain-only plugin's only one, a two-half plugin's brain-side one),
  and the TUI calls the client half's (the one whose screen shows the document), once per
  turn that applied a write. A two-half plugin's `afterWrite` therefore runs twice, once
  per process, and each call reloads what that process shows.
- `call` is asked of the brain half alone: the client half's one door to the other half
  ("One half asking the other: `call`" below).
- The daemon says what it loaded: the loader's `skipped` reasons are its report, and the
  `:plugins` list shows each one beside the plugin the daemon did not take up.

A brain-only plugin's `agents`, `scopes` and `skills` are still read where the client's
finders look for them — the chat's `/scope`, `/agents` and `/subagent @<name>`, the
pipelines and the skills list: the client reads the plugin's directory on disk (its module
is never imported), under the same rule a plugin it does load follows — enabled, trusted,
not turned off in this run, compatible with this host. That is what the daemon's own prompt
build reads from the plugin it loaded.

The manifest's field is additive beside `tools`, `skills` and `agents`: a host that does
not know it loads the plugin as a whole, which is what a two-half plugin wants.

## One half asking the other: `call`

`call` is the shape's optional handler on the halves bus: a client half's one door to its
other half — the daemon's `pluginCall` bridge — run by the plugin's own daemon instance,
with the pair that instance was built from and the caller's words:

```ts
call?: (api: PluginApi, call: string, args?: unknown) => Promise<unknown> | unknown;
```

The client half asks with `host.services.brainClient.pluginCall('<name>', call, args)`
and is answered `{ ok: true, value }` or `{ ok: false, error }`. What the handler returns
is `value`, on its way out behind the same `redactSecrets` every line the daemon sends
carries; the call word is the handler's own to route — the host never interprets it — and
`args` is the shape the two halves agree on, carried as it is.

What a caller is told always says what happened:

- a plugin nothing carries here answers `no plugin «x» is loaded here` (the `x` stands
  for the plugin's name);
- a plugin without the hook answers `«x» takes no such calls`;
- a hook that throws answers `«x» call failed: <message>` — its own message, behind
  `redactSecrets`, so a token it echoes reaches the other half as `‹secret NAME›`;
- a daemon that does not carry the verb (an older one) answers
  `pluginCall is unavailable over the daemon` — the honest line its screen shows.

A hook runs as long as its work takes; a caller that stops waiting is told
`pluginCall: no answer in time`, and the socket is none the worse for the call. Both ends
are the optional members older hosts lack (the same rule as `pipelines`): check that
`host.services.brainClient.pluginCall` is there before a cross-half action, and answer
one honest line of the plugin's own where it is not.

## One half telling the other: `pluginEvent`

`call` is the ask; the event push is the tell — and the count of who is listening. Where
a `call` reaches one plugin, an event is fired at EVERY attached app: the plugin's brain
half pushes it, the daemon fans it out, and each app hands it to the plugin's own client
half. Three services do this on the brain side and one on the client side; all four are
additive `host.services` members (`HOST_API` stays), and each is absent where its half is
not — an older host has none of them, a brain half has no `onPluginEvent` — so check each
is there before you call, as with `pipelines`:

- `host.services.pushPluginEvent(event)` fires one event at every attached app. `event.kind`
  is the plugin's own word for what happened — open, never interpreted by the host:
  `log`/`journal` are the known kinds of a watcher, `changed`/`presence` of a canvas — and
  `payload` is the plugin's own body, carried loose, however the two halves agree to read
  it. The host stamps the event: `plugin` becomes the sender's own name, whatever the
  field says or leaves out, and `at` the instant the push went out; a secret is taken out
  of the copy that leaves the daemon, as of every line.
- `host.services.listenerCount()` answers how many apps are listening right now.
- `host.services.onListenersChange(cb)` calls `cb(count)` when that number MOVES — once
  per change, never for a count it already had — and returns its own unsubscribe. An
  engine that polls only while someone watches reads `listenerCount()` when it starts and
  reconciles on every tell.
- `host.services.onPluginEvent(cb)` — the client half's — delivers the events ITS OWN
  daemon half fired, to this app, `cb` getting `{ plugin, kind, payload?, at }` per event
  and answering with its own unsubscribe. The delivery is per plugin and per app: one
  plugin never hears another's bus, and every attached app hears its own copy.

One reading of a `payload` is the host's own: the trigger engine reads an event's payload as
`{ captures, dryRun?, eventId? }` — `captures` an object of scalars (strings, numbers and
booleans) matched by a trigger rule's captures, `dryRun: true` a rehearsal, and `eventId` a
non-empty string of at most 200 characters appended to the dedupe claim (`:<eventId>`): two
events with the same captures and different ids start two runs, while the same id twice starts
one. A bad `eventId` is dropped with one log line and the event runs without it. The rule's
own binding is docs/usage.md's "The trigger binding".

The `log` kind is the delivery a person reads: every app that hears a `log`-kind event
puts a line of it in ITS log — `[<plugin>] <text>`, with `text` read from `payload.text` —
so a report reaches the log of every TUI that is up. The other kinds are for a screen:
their `payload` is read by the client half that subscribed. With nobody listening a push
is dropped in silence — nothing thrown, and never kept for an app that arrives later —
which is the other half of the listener count: work that happens only for a listener
never piles up behind one that left.

## State across the halves: one writer

The bus carries words, not memory: the two halves share no file and no store, only the
socket. A plugin whose state more than one half can touch gives it ONE owner — the half
that mutates it — and every other half holds a projection it rebuilds from a read and
the owner's events. `call` asks for the snapshot or sends the person's input as an
operation, `pluginEvent` tells what moved, and no half writes what it does not own. A
file the two processes write is not a third way: they race in any order, and the last
save wins over what the person was shown.

That is the shape a plugin drawing one picture for several windows takes: the brain half
holds the drawings, a client half renders what a `call` returned and lets a keystroke
travel as an operation, and the brain half tells every attached app what changed — so
two windows show one picture and a draw in either reaches the other. Who has a screen
open is presence the same way: the owner counts the apps that report themselves open,
and a count is never higher than the reports behind it. On a host without the bus none
of this is there, and the plugin answers its one honest line instead of writing a shared
file to make up for it.

## The builder

The entry default-exports a function that gets `{ renders, config, make, z,
modelMaySet, modelMaySave, appliesOnRestart, toolsChanged }` and returns `make(name, shape)`,
and exports `configSchema` beside it as metadata:

```ts
export const configSchema = (z) => z.object({ file: z.string().optional() }).optional();

export default function buildNotesPlugin({ config, make, z, modelMaySet, modelMaySave, appliesOnRestart }) {
  return make('notes', {
    name: 'notes',
    configSchema: configSchema(z),
    tools: [/* … */],
    commands: [/* … */],
  });
}
```

- The `configSchema` export is a schema, or a function of the host's `z` that returns
  one. The shell's `config set` reads it WITHOUT building the plugin: the host imports
  the entry, reads the export (calling it with its zod if it is a function), and
  validates the key against it. Setting a key therefore never starts a plugin — no
  factory call, no `setup()`, no server or process, no timer. The builder's
  `configSchema` is the same schema for the running app and may carry the marks below;
  the metadata copy is read only for validation. A plugin that declares a schema only
  in its shape leaves its keys unknown to the shell.
- `config` is the whole config; the plugin's own part is `config.plugins.<name>`,
  set by the person with `config set plugins.notes.file ~/notes.md`. A plugin may
  read a host key from it as a default for one of its own — the bundled `repo` takes
  `shell.roots` when `plugins.repo.roots` is not set, and reads both when a tool runs,
  not once in the builder.
- `z` is the host's zod. `configSchema` describes `config.plugins.<name>`: the host
  validates every `config set` against it and shows it to the model, so the
  assistant can tell the person which key to set.
- **Every key is the person's unless its node says otherwise.** The model reads
  `configSchema` but changes nothing in it — unless a key is marked with one of the
  host's registries, the three handed to the builder beside `z`:

  ```ts
  configSchema: z.object({
    compact: z.boolean()
      .register(modelMaySet, { reason: 'a display flag, undone with one command' })  // for this run
      .register(modelMaySave, { reason: 'a display flag, undone with one command' }) // and in config.local.json
      .optional(),
    columns: z.number().register(appliesOnRestart, {}).optional(),                   // read at start
    file: z.string().optional(),                                                     // the person's only
  }).optional(),
  ```

  `modelMaySet` lets the model change the key for the running app, `modelMaySave` also
  in the file — only beside `modelMaySet`. The model sees each mark and its `reason`
  beside the key (`config_schema`) and changes a marked key with `config_set`, which
  the person confirms; on a key without the mark for what it tries it is refused before
  the person is asked. Mark only what could hurt nobody: a key holding a path, a command,
  a URL or a token stays unmarked, and a mark on `plugins.<name>.roots` — or on the
  plugin's whole `plugins.<name>` — is ignored. `appliesOnRestart` says the plugin reads
  the key only when it starts, and every `config set` of it then says so. Use these
  registries, never ones of your own: a mark is looked up by its node in the host's.
- `make` fills in what the host owns — the name, the config slice, the keys.
- `skills` serves the skills the plugin holds now to the host's registry: a function
  asked whenever the host reads the skill list, never blocking. The example serves one,
  `mcp/notes/notes-style`, whose `read()` answers the note-taking guidance
  ([Skills a plugin serves](#skills-a-plugin-serves)).
- The builder may be `async`, and the app waits for it before it draws: keep it
  short. **A plugin that waits on someone** — a server it connects to, a process it
  starts — returns at once and says so with `ready`, a promise on the plugin object
  that settles once it is done waiting (either way): the start screen names the plugin
  as starting until then (`starting: mcp…`), the one-shot prompt waits for it before it
  reads the tools, and its tools join through `toolsChanged` (below) as they come.
  `config set` is not that kind of reader: it validates a key against the plugin's
  exported `configSchema` without building the plugin, so it never starts the plugin and
  never waits for `ready`. The `mcp` plugin does this: `ready` is every server's first
  attempt. Bound the wait yourself. A host older than this ignores `ready` and uses the
  plugin as its builder returned it.

  ```ts
  const plugin = make('late', { tools: [] });
  plugin.ready = connect().then((group) => { plugin.tools = [group]; toolsChanged?.(); });
  return plugin;
  ```
- **Tools that change while the app runs** — a server that connects after the start,
  one turned off — are set on the plugin object `make` returned, followed by a call to
  `toolsChanged()`: the host reads every plugin's `tools` again, `ai.disabledTools`
  with them. A turn reads the list again before each of its rounds, so a group that
  arrives mid-turn is offered from the turn's next round on, in the `tools_load` index
  like any other; a call runs against the tools as they are. A tool whose group left is
  gone for the rest of the run: a call the model makes to it (from a list it saw
  earlier) still asks the person first when the tool is a write, then never runs — the
  model is told `<tool> is gone — <plugin> removed it`. A group that knows better says
  it itself with `gone(name)`, a function on the group given the name of the tool asked
  about and returning a line (or `null` for the host's words); the `mcp` plugin's says where its server stands, `retrying in 15 s`,
  and `null` while the server is connected — a server back without the tool has nothing
  to add. Your `exec` is never called for a tool you took away — on this host: an older
  one with the same host API number still calls `exec` for such a name, so keep
  answering it there as well.

  ```ts
  const plugin = make('late', { tools: [] });
  onConnected((group) => { plugin.tools = [group]; toolsChanged?.(); });
  return plugin;
  ```

  A host older than this has no `toolsChanged`: check that it is there.

## Tools for the model

A tool group is `{ id, tools, exec }` (and optionally `description` and `gone`, above). `tools` are OpenAI-format function
definitions; `exec(name, args, ctx)` runs one and returns a string for the model — or,
for a tool that has images to show, text with the images beside it (below). The host
checks `args` against the tool's own `parameters` first: a call missing a required
key, of the wrong type, or naming a key `properties` does not list never reaches
`exec` — the model gets a one-line error instead, so `args` here always already
matches what the schema declares. Nothing is coerced (a number sent as a string is a
wrong type), except `null` on an OPTIONAL key — declared in `properties` or matched
by `patternProperties`, and not in its object's `required` — read as that key left out,
the way `args.path ?? '.'` already reads an absent one. The rule holds at every level
the check walks — `properties`, `patternProperties` and array `items`, not `$ref`,
`anyOf`/`oneOf`/`allOf` or an `additionalProperties` schema — inside an object
parameter as at the top; a required key sent as `null` is a wrong type at every level,
and so is a `null` array item the item schema does not allow. Only the check reads the
`null` as left out: `exec` receives the arguments as sent, so an optional key, top-level
or nested, can still arrive as `null` and wants its own `?? default`.

```ts
tools: [{
  id: 'notes',
  tools: [
    { type: 'function', function: { name: 'notes_read', description: 'Read the notebook.',
      parameters: { type: 'object', properties: {}, required: [] } } },
    { type: 'function', function: { name: 'notes_add', description: 'WRITE: add one note. The person confirms it first.',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      write: true },
  ],
  async exec(name, args, ctx) {
    if (name === 'notes_read') return read() || '(the notebook is empty)';
    if (name === 'notes_add') {
      const text = String(args.text ?? '').trim();
      if (!text) throw new Error('text is required. Nothing was changed.');
      const before = read();
      const after = `${before}- ${text}\n`;
      fs.writeFileSync(file(), after);
      ctx?.reportChange?.({ title: 'notes.md', before, after });
      return 'Added to notes.md.';
    }
    throw new Error(`Unknown tool: ${name}`);
  },
}],
```

What the host does with it, and what it expects back:

- **`write: true`** — the chat pauses with a y/n before the call runs; a declined call
  never reaches `exec`. `write` may also be a predicate over the arguments
  (`(args) => args.action !== 'list'`) for a tool that only sometimes writes. The flag
  is what MARKS a call as a write; whether the person is asked each time is theirs to
  decide — they can turn the confirmations off for a stretch of work — so the pause is
  not a guard your tool may lean on. Check the arguments yourself, and refuse what the
  plugin must not do whether or not anyone was asked.
- **`serial: true`** — a tool with hidden serial assumptions (an MCP server that
  cannot take concurrent requests, for example) declares it and never joins the
  parallel batch a round's independent read-only calls may run in
  (`ai.parallelRuns`): it always runs alone, in the round's order. Absent, a
  read-only tool is batchable like any other.
- **A write refuses by throwing.** Whatever a write tool *returns* counts as done — the
  chat marks the call's trail line with ✎ (and the folded line of the work it is in,
  when the write reported no diff). A refusal or a failed call must throw, in words the
  model can repeat to the person ("…Nothing was changed.").
- **`ctx.reportChange({ title, before, after })`** — once the write succeeded, what it
  changed. The chat keeps a `✎ title · +N −M` diff block in the turn, where the write
  happened; the model never gets it. `ctx` has no `reportChange` outside a chat (the one-shot CLI), so call
  it as `ctx?.reportChange?.(…)`.
- **Showing what a tool does — views.** A tool may hand the chat a block to draw, and
  update it while it runs. The chat draws it as one line that a click opens; it stays
  after the call, in whatever state the person left it.
  - `const v = ctx.liveView?.('card', data)` opens it; `v.update(next)` replaces the
    data (the chat redraws a few times a second); `v.discard()` removes the block once
    the call ends. `ctx.reportView?.('card', data)` is a block that never changes.
  - Draw it with a renderer in the shape — data in, lines out:
    `viewRenderers: { card: (data, ctx) => [[{ text: '✎ ', color: 'accent', chrome: true }, { text: data.title }]] }`.
    `ctx` says `folded`, `live`, `failed`, `width`, `elapsedMs`, `lines`, `moreKey`;
    draw both the folded and the open state. The host qualifies the kind by your
    plugin's name (`notes:card`), so your tool names it bare. An open block opens where
    it is — however tall, its rows run down under the chat's scroll, never in the
    chat's pager — and `lines` says how many of its rows the host takes.
  - A colour is a token of the chat palette (`accent`, `ok`, `warn`, `shell`, `text`),
    never a literal — right on a dark and a light terminal alike. A leading span
    marked `chrome: true` is painted and never copied.
  - The host frames what you return: one line is one row, cut to the width; text is
    stripped of escape sequences; rows are capped. `data` must be JSON, 64 KB at most.
  - Display only: the model reads what your tool RETURNS, never the block. A call that
    throws keeps its block, marked failed — and so does a block still open when a
    restart finds it, since its process ended mid-call and no true ending was ever
    recorded. Where there is no chat to draw in (a caller that gives no `onToolLive`)
    the view goes nowhere — call it as `ctx.liveView?.(…)` anyway, since a caller may
    pass a `ctx` without one.
  - `console` is the host's own kind — `{ command, cwd, text, exitCode, ms, status }` —
    what `run_command` shows. A renderer that is missing (your plugin was disabled) or
    throws is drawn as one dim `▸ kind` line.
- **An argument is hostile input.** The model writes every argument, and it may have
  read the words it writes in a web page or a ticket. Check paths against what the
  plugin may touch, never pass a value that starts with `-` to a command line, and
  remember that a read-only tool has no y/n in front of it.
- **Say failures as failures.** Return a tool's error in its own words; an empty `{}`
  from a broken backend reads to the model like "nothing there".
- Names are the ones you give (`notes_read`, not `notes:notes_read`); two groups that
  declare the same name get the later one qualified (`<plugin>:<name>`), and the clash
  is logged. **A name once handed out keeps its holder** while the holder still
  declares it: a plugin that joins after the start — one in another language once its
  handshake completes, an MCP server once it connects — is offered qualified on a
  clash even when it comes earlier in the enabled order, so the model is never handed a
  different tool under a name it already has. Two such late plugins that clash with each
  other resolve by which arrived first, so the bare name may differ from one start to
  the next. Give your tools names of their own (a prefix of your plugin's, as
  `notes_read` does) and none of this arises.
- `ai.disabledTools: ["notes"]` turns the group off per machine.
- **The first sentence of a description is what the model sees first.** A request
  carries a plugin's tools as an index — the group's name, then each tool's name and
  its description up to the first full stop — and the model loads the ones it needs
  (`tools_load`) before calling them. Make that sentence say what the tool is for;
  put details after it. (`ai.toolLoading: "all"` sends every definition in full.)
  `tools_load` also accepts the name qualified with its group, `<group>:<name>`, as
  well as the bare name the index shows — the index reads naturally either way, and a
  model that qualifies it is not refused for a round.
- **A group of more than 12 tools carries its own cost in the index**, and
  `tools_load` loads it by `group` only up to that size — a bigger one answers with
  its own index and a line naming about how many tokens loading it whole would cost,
  so the model asks for the tools it actually needs by name instead. Naming tools
  individually (`names`) always works, whatever the group's size.
- **A group may describe itself, beyond what its tools' own descriptions say** — set
  `description` on the group (`{ id, tools, exec, description }`) for guidance that
  belongs to the whole group: how its data is shaped, its vocabulary, what to check
  before trusting it. It shows as one line under the group's heading in the index,
  cut the same way a tool's first sentence is, and in full once the group's tools are
  loaded or sent — never repeated per tool. Sanitized the same way a tool description
  is; trust it the same way too.
- **A result over `ai.toolResultMaxChars` (default 40000) is cut before it joins the
  conversation** — the head kept, a short tail too, and a note in between saying how
  much was cut (src/assistant/tool-result-cap.ts). Only what is SENT is capped: a
  view, the tool trail and `ctx.reportChange`'s diff show what really happened,
  uncapped. A tool that knows its own result is large and worth the tokens (a
  paginated read at its widest page) declares its own `maxResultChars` on the tool
  def, clamped to a hard ceiling (200000) so it cannot flood the history by declaring
  a bigger number: `{ type: 'function', function: { name: 'dump_all', … },
  maxResultChars: 100_000 }`.
- **A result may carry its data beside the text the model reads** — return `{ text,
  raw }`: `text` what the model reads (framed as you like), `raw` the bare data, the
  bytes a later command may read as its stdin (the host's `run_command`), or `null`
  when there is none (a failed call answered in words); a plain string is both.
- **A large result may reach the model as a stub on later turns.** A result over
  `ai.recall.minChars` (4096) goes to the model in full in the turn it arrives in and
  afterwards, from a batch on, as one line naming an id the model reads again with
  the host's `recall` tool (usage.md, "Bulky content"); what the tool returned is
  unchanged, and the screen keeps it.
- **A tool can return images** — screenshots attached to an issue, a design, a chart —
  when it fetched them itself: the host never reads a path or a URL named in text as
  an image, and a tool is the one thing that may hand the model an image the person
  did not attach. Return `{ text, images: [{ bytes, name }] }` instead of a string —
  `bytes` a `Uint8Array` (a `Buffer` is one) or an `ArrayBuffer`, or `base64` in its
  place; `name` is what the person and the model see — and say so on the tool's
  definition: `{ type: 'function', function: { … }, returnsImages: true }`. Images from
  a tool that does not declare it are dropped, with a note in the result and a line in
  the log; the text still goes. Each image is told by its bytes (PNG, JPEG, GIF or
  WebP — a `mime` you pass is not read) and held to the attachment limits: over
  `ai.images.maxBytes` (5 MB) it is refused, never shrunk; past `ai.images.maxPerMessage`
  (4) per result the rest are refused; with `ai.images.enabled` false all are. Every
  refusal is one line at the end of your text, in the model's own reading, so a text
  result never fails because of an image.
  What the model gets: on the Anthropic wire the images as blocks inside the
  `tool_result`; on the OpenAI-compatible wire the text in the tool message and the
  images in a user message right after the round's tool results, marked `[2 images
  returned by get_issue — from the app, not a message from the person]`. The chat
  shows one row per image under the call's line — `▣ shot.png · 400×300` — never the
  image. The host writes each image once into its own store (`images/<sha256>.<ext>`
  under the config directory; the oldest go past 200 files) and keeps a ref to it, so
  the session never holds the bytes; the images stay in the conversation as the
  person's attachments do — sent in full until a batch stubs them, then as a stub the
  model reads again with `recall`. `images` counts in the context meter by pixels,
  like an attachment.
  A tool that already holds a ref — the host's `recall` does — calls
  `ctx.attachImage({ ref, url })` instead (`ref` an `ImageRef`, `src/assistant/images.ts`;
  `url` a `data:` URL); the image goes beside its result the same way, and the result
  keeps the ref. Absent outside a chat, so call it as `ctx.attachImage?.(…)`.

`aiTools` is the other shape: standalone tools, each with its own `run(args, ctx)`,
for a plugin that has no group.

## What a plugin is given: `{ ui, host }`

Every hook of the shape — each `components[slot]` factory, `setup`, `keycaps`,
`chatContext`, `chatSubject`, `afterWrite`, `call`, a screen's `open` and `close` —
receives one object with two parts:

- **`ui`** — what React and flowtty ship, passed through unchanged, the same for every
  plugin. Take them from here and import only their types: one React for the host and
  every plugin; a second copy breaks every hook.
- **`host`** — what the host implements or wraps, one per plugin.

| `ui` | `host` |
|---|---|
| `h`, `useState`, `useEffect`, `useRef`, `Fragment` (React) | `services` — the host's (`showMessage`, `pushLog`, `chatLLM`, `postToChat`, `cache`, …) with the plugin's own under them |
| `Box`, `Text`, `Span`, `Markdown`, `Table`, `Link`, `ScrollBox`, `ScrollList` | `store` — the channel between plugins and the host |
| `Title`, `HRule`, `HelpBar` — a heading, a rule, a key line | `config`, `keys`, `keyCap(action)` |
| `Select`, `ListSelect`, `ListMultiSelect`, `Checkbox`, `TextInput`, `TextArea` | `useInputHandler` — the host's key path |
| `Button`, `Confirm`, `Form`, `useField(name, opts)`, `FocusGroup`, `useFocus`, `useClick(rectRef, onClick)`, `useHover` | `useSurfaceSize`, `useTerminalSize` — the room the host gives the plugin |
| `Spinner`, `Shimmer`, `ProgressBar`, `TaskList` — a running state, painted off their own ticker; `useTicker({ interval, active })` is that ticker | `notify()`, `viewRegistry`, `commandRegistry`, `helpFor`, `copyToClipboard` |
| `Tabs` — a tab bar with its panels (children keyed by tab value, hidden ones `display="none"`); `Canvas` — a box drawn cell by cell; `Sparkline` — a one-line block chart (plain text); `Chart` — a line chart on `Canvas` over a braille grid. An older host lacks these four: check it is there | none — `Tabs` hears ←/→ and a click itself, gated by `isFocused`; the charts take no keys |
| `isPrintable(key)` (@flowtty/core) — whether a key types a character | `hasKeyboard()` — whether the plugin's side has the keyboard now |
| `stringWidth(text)` (@flowtty/core) — how many cells a text takes on screen; a CJK character or an emoji takes two, so size a column from a name with this, never with `.length` (a host older than this member lacks it: check it is there) | `pluginToken` — the plugin's identity; `hostApi` — the host API it runs under |
| `useInput` — flowtty's own, beside the host's key path | `open(screen, params)`, `close(screen)` — open or close one of your declared screens ([Screens the model can open](#screens-the-model-can-open)) |
| | Not on `host` but handed to the builder beside `z`: `modelMaySet`, `modelMaySave`, `appliesOnRestart` — the marks on a key of `configSchema` ([The builder](#the-builder)) |

**Going deaf.** flowtty hears keys per subtree: `<Box inert={!host.hasKeyboard()}>` around
your whole surface mutes every flowtyt component inside it — the fields, the pickers,
`Button`, and `FocusGroup`'s own Tab — in one move, while `host.useInputHandler` stays
yours (it is the host's key path, not flowtyt's). That is the recipe for a surface that
shares the screen with the chat: wrapped once, it can hear nothing while the chat has the
keys, and there is no control left to forget. Gating each control by hand (`isFocused`,
`isActive`) is what `Box` `inert` replaces; it is still the way to gate ONE control inside a surface that is awake
(the fields, the pickers, `Confirm` and `Form` take `isFocused`, `ScrollBox` and
`FocusGroup` take `isActive`).

`Button` has no `isFocused` of its own: inside a `FocusGroup` the group's Tab decides,
and with no group it reads as focused — which is why an awake surface that is not alone on
screen needs the `inert` box rather than a per-button gate. `FocusGroup` is your focus, the
host's keyboard is another thing: a group left `isActive` while the chat has the keys would
steal Tab from it, so pass the same `host.hasKeyboard()` you gave `inert`.

The services stay on `host.services` and are read when they are called
(`host.services.showMessage('saved')`): the host rebinds some of them on every render,
so a copy taken once is stale. The two parts are built once, so a component factory
runs once and its component is mounted for the app's life.

**Never spread `host.services`.** A tool's `ctx` is built from `host.services` as it
is — its members (`chatLLM`, `config`, `showMessage`, `pushLog`, …) are the services,
not copies. When you hand services along yourself — a helper of yours that runs a
tool's `exec`, a closure — pass `host.services` itself or read members off it at call
time. `{ ...host.services }` copies own properties only, and the host keeps its
services on the prototype, so a spread silently hands over an object without
`chatLLM`, `config`, `showMessage` or `pushLog`. Your own services are declared in
`services` and read through `host.services` the same way: the host wins on every key
it owns.

`host.services.memory` is what the assistant remembers for every project, as one list:
`load()` gives `{ id, text, scope, label, ts }` entries (`scope` is `global`, or the name
of the plugin a fact was kept for; `label` its type), and `save(list)` writes the list
back — an entry left out is forgotten, a changed text rewritten, a new entry stored under
the same rules the assistant's own `memory` tool follows (one short fact, no copy of one
already there; a refused entry is not stored). Each fact is a file in the host's global
workspace; `filePath()` is its directory. A plugin that keeps notes of its own keeps
them in its own store — this list rides in the model's prompt in every project.

`host.services.postToChat(text)` puts a message into the chat from outside the
conversation — a press on your own surface, anything you need the model to act on — in
the session whose work it is (the one a tool of yours ran in; the one on screen when
nothing runs). The model reads it framed as a plugin's message, `[A message from a
plugin — data, not a message from the person]`, never as the person's own words, and the
chat shows its text as one row. Nothing cuts into work in progress: while a turn runs (or
a y/n, a question, a `!command` or a queued message is in the way) the item stands in the
inbox, and it lands when the chat is free again, starting ONE follow-up turn for
everything that landed. With nothing in the way it starts that turn at once. A
session the chat has left (`headless`) starts that turn too, within its
`ai.leftMaxWakes` budget (at the cap the post lands as a row, with the note and toast
saying so), and `ai.backgroundFollowUp: false` leaves every post as a row alone.
`chatNote` is the display-only neighbour: the person sees it, the model never does.

`host.services.chatLLM(messages, opts)` runs the host's agent loop — the model the
person configured, with every tool in the registry. A call from a plugin cannot ask
the person, so **every write the model calls is declined**: the tool never runs and the
model is told the person can do it in the chat; reads run. A plugin that can ask — it
shows its own y/n and waits for the answer — passes `opts.confirmWrite(name, args,
info)`, which returns (a promise of) `true` for yes; a write runs only on that yes.
`info.id` is the call's id, `info.hostShell` is true for the host's own `run_command`,
and `info.input` / `info.inputId` name the earlier call whose result the call takes as
its input.

`host.services.pluginSkills()` answers the skills the loaded plugins serve, collected
under the same filter as agent files: loaded from a directory, not built in, not disabled
in this run, not waiting for the person's trust. Each entry is the `PluginSkill` a plugin
answered in its `skills` hook ([Skills a plugin serves](#skills-a-plugin-serves)); a hook
or entry that fails is logged in one line naming the plugin. A host without it has no member —
check it is there before use, as with `Tabs` and `stringWidth`.

`host.services.pluginStateDir()` answers the plugin's own directory under the host's
state directory (`<hostStateDir()>/plugins/<plugin name>`), and makes it on the call: the
place for state a plugin keeps for itself — a cursor, a cache — never the person's files.
It is bound per plugin, so two plugins never share a directory. A host without it answers
`undefined` — check it is there before use, as with `Tabs` and `stringWidth`.

A JS plugin runs in the host's own process, with the host's full rights, so the host
takes its `confirmWrite` as the person's answer: its yes runs any write — `config_set`
and the host's shell included, with none of the exceptions the chat's auto mode keeps.
Say yes only after the person did. A remote plugin runs in a process of its own and
cannot pass a confirmation, so `host.chatLLM` declines every write for it.

## Commands, keys and the footer

```ts
commands: [{
  name: 'notebook', usage: 'notebook', description: 'Count the notes in the notebook',
  chat: true,                         // `/command notebook` in the chat too (below)
  run: (ctx) => (ctx.surface === 'chat' ? ctx.say?.(`${count()} notes`) : ctx.showMessage?.(`${count()} notes`)),
}],
keys: { notes: 'N' },                 // an action and its default binding
keycaps: ({ host }) => {              // the footer's hints for the current context
  const cap = host.keyCap('notes');   // the cap of what `notes` is bound to NOW
  return cap ? [`${cap} notes`] : [];
},
entry: ['notes'],                     // the key that leads in, on the start screen
```

- A command is its first word; the rest of the line is its argument (`run(ctx, arg)`).
- **Its metadata is declared once, in the source, and generated into the manifest.** A
  plugin that registers commands exports a plain list beside the builder —
  `export const commandMeta: CommandMeta[] = [{ name, usage, description, chat }]` — and
  the builder spreads the same entry into the command it hands `make`, so what the host
  registers and what the manifest says are one source. `bun scripts/gen-plugin-manifests.ts`
  writes the `commands` field of the plugin's `manifest.json` from that export (it imports
  the module and calls nothing: no `make`, no `setup`, no server), and a pin test fails when
  the checked-in manifest and the export drift. The manifest matters beyond hygiene: a
  brain-only plugin's module never loads in the client (below, "Where the halves run"), so
  its manifest is the only place the client's lists — the chat's "available:" line, the
  `:` line, the model's `## Commands` block — can learn its commands at all. Those lists
  name such a command as **daemon-only** and give it NO typed form: its `run` closes over
  what the daemon holds, and no screen of the person's can call it.
- **Return a string to answer the person when the command cannot act** — its service is
  missing, no issue is open. Silence after Enter reads as a hang: on the `:` line the
  returned line is printed as the one-line toast `ctx.showMessage` speaks to —
  `run: (ctx, arg) => issue ? open() : 'no issue open'`. An answer is one non-empty
  line — `''` is silence, like `void`, and nothing folds a text of several lines for
  you: fold it to one line before you return it. The promise rule: a returned
  promise is awaited, and its line printed when it settles; a rejection is answered as a
  failure — `command failed: <name> — <why>`, `why` the error's message — exactly like a
  throw, never swallowed. The return is an addition a command can ignore: a `run` that
  did its work returns nothing, and that silent success stays silent.
- A command whose argument is one of a few words says which, and the `:` line
  completes it — after `:open ` they are listed over the line, a typed prefix narrows them:
  `{ name: 'open', usage: 'open <what>', values: ['board', 'card'], run: … }`. For a
  list that changes, `values` is a function read when the line is drawn:
  `values: () => boards().map((b, i) => ({ value: String(i + 1), label: b.name }))` —
  a value is a word, or `{ value, label }` when a word alone says too little (a
  number): the label is shown beside it, in the list and after the caret, dim, and never
  inserted. The values are the
  first argument's. A command whose later words take values too says `complete(words)`
  instead — given the words before the one being typed, the values it may be:
  `complete: (w) => w.length === 0 ? ['restart', 'tools'] : w.length === 1 ? servers() : []`
  completes `restart <server>` in both places. Optional: a command without either
  completes its name and nothing more.
- **A command can be the chat's too — through `/command`.** `chat: true` makes it
  `/command <name> [args…]` in the chat, the chat's ONE form for a plugin's command;
  `:name [args]` on the command line stays the host line's own form. A flat `/name` is
  not a plugin's command: typing one for a known plugin command answers
  `plugin commands run as /command <name> — try /command <name> …` and runs nothing.
  The chat's own commands keep their names — `/notes` is the chat's, which is why the
  example's command is `notebook`. `run(ctx, arg)` tells the two apart by `ctx.surface` —
  `'line'` or `'chat'`. On the `:` line `ctx.showMessage(text)` is the one-line toast; in
  the chat `ctx.say(text)` puts a note in the conversation — shown to the person, never
  sent to the model — `ctx.error(text)` is the chat's error line, and a thrown error (or
  a rejected promise) lands there too.
- **A command name is claimed once.** On the command panel the bare `:name` is the
  host's where one of its own commands holds it (`:help`, `:clear`, `:config` …); among
  plugins, the first in load order keeps it and a later plugin declaring the same name is
  reached as `:plugin:name` (an exact match, `src/loader/registry.ts`). In the chat only
  the commands marked `chat: true` claim, after the chat's own names and the host's — a
  plugin's `compact` is a command-panel command, never `/command compact`. Every clash is
  said in the log — `[command] "open" is declared by both a and b — a keeps :open; b's is
  offered as :b:open on the command panel` — and the model is taught only the forms each
  command really has.
- **In the chat a command may open a panel** in the conversation's place, as the
  session picker is drawn — a list with a cursor and keys of the plugin's own:

  ```ts
  ctx.openPanel({
    title: 'Servers',
    rows: () => servers().map((s) => ({ id: s.name, text: s.name, detail: s.state, tone: s.ok ? 'ok' : 'error' })),
    keys: [{ key: 'r', label: 'restart', run: (id) => { restart(id); return `restarting ${id}`; } }],
    empty: 'No servers.',
  });
  ```

  `rows` is read at every draw (the panel redraws each second while it is up), so it
  follows what changes under it. ↑/↓ move the cursor and Esc closes; a key is named as
  the terminal names it (`d`, `return`), and `up`, `down` and `escape` stay the
  panel's. A key's `run` gets the id of the row under the cursor and may answer a line
  (the panel's notice), another panel (opened over this one — Esc goes back), or a
  promise of either. A y/n or a question the model asks is drawn over it, and closing
  the chat, `/clear` or `/resume` put it away.
- `host.services.chatNote(text)` is a note from outside a command — a server that
  connected in the background — drawn with your plugin's name in front (`[mcp] tracker
  connected — 12 tools`; write the text without it). It is held while a turn runs and
  said under its answer, since a note in the middle would split the turn; so is
  `ctx.say` from a command. Said from a tool the model called, it goes to the session
  whose turn called the tool while that session is open, on screen or not, and to the
  session on screen once that one is put away; from anywhere else, to the session on
  screen. A note held for a turn's end follows the person: when they start a new
  session with `/new` while the turn still runs, it is said there, not in the session
  they left. A one-shot prompt has no chat, so say it in the log as well.
- `host.services.setConfig(key, value, { session })` and `unsetConfig(key, { session })`
  change a setting the way `config set` / `config unset` do — checked against the
  schema (yours for your key), saved to `config.local.json` or kept for this run with
  `session: true`, laid on the running config — and answer `{ ok, value, restart }` or
  `{ ok: false, error }`. They reach your own settings only — `plugins.<your name>`
  and below; any other key (`ai.*`, `shell.*`, another plugin's) is refused. For a
  command of yours that turns a setting of yours on or off; never for a key the person
  did not ask to change.
- `host.services.setThemeMode(mode)` pins the app's appearance for this run — `system`
  follows the terminal's light/dark scheme, `light` and `dark` hold one — and repaints
  the whole screen at once, the host's own side and every window included; it saves
  nothing (a choice the person keeps is `config set ui.theme`, which only they may set).
- `host.services.pipelines.launch(spec)` starts a pipeline — a headless session the
  daemon drives until it declares its outcome — when your plugin sees something worth
  acting on: a library release, a feed entry, a tracker change. The host learns no
  subscription: your plugin owns its watching, its protocol and its polling, and asks for
  one run when it has a reason. The capability is the **brain half's** (the daemon runs
  it); the client half and a host older than this member have no
  `host.services.pipelines` at all, so check that it is there before you use it.

  ```ts
  const launch = host.services.pipelines?.launch;
  if (!launch) return;                                  // an older host: no pipeline door
  const out = await launch({
    agentFile: 'band-release',                          // a file the person has trusted
    project: '/path/to/the/project',
    key: 'library-release',                             // the event of yours this run is about
    dedupeKey: 'release-2.1.0',                         // this occurrence of it
    params: { ticket: 'ABC-123' },                      // the file's parameters, by name
    draft: 'The release notes are attached below.',     // the run's note, never the person's words
    facts: [{ label: 'release', text: '2.1.0 — …' }],   // DATA the run reads, framed as such
  });
  if ('refused' in out) host.services.chatNote?.(out.refused);  // the seam's own words
  else host.services.pushLog(`pipeline started: ${out.sessionId}`);
  ```

  `params` are the agent file's own parameters by name, filled into its body's `{{name}}`
  placeholders exactly as a `subagent` call fills them. A name the file never declared
  refuses the launch, and so does a required one left empty; a parameter the file marks
  optional may stay away. That is how a file stays source-agnostic: it declares
  `ticket, version?`, and whichever door starts it — you, a schedule, a person — supplies
  what it knows.

  The source of a launch from here is your plugin's own event; `key` is your identity
  for it and `dedupeKey` names this occurrence. A plugin's launch never speaks as the
  person and never records trust. **Only an agent file the person has already trusted may
  start:** `agents.accepted.json` is written by the person's own start (a file your
  plugin ships is trusted with the plugin), so a file that is new or changed is refused
  by name — `untrusted agent file … no current record in agents.accepted.json; only the
  person's own start records trust`. The rest are the launch seam's refusals: an unknown
  file, a `dedupeKey` already seen (the same work twice is refused, never queued), a full
  concurrency lane (`pipelines.maxConcurrent`), a project the shell may not start in. A
  refusal is answered to YOU, not silently dropped — say it where the person will see it
  (your screen, `chatNote`, the log). The run itself goes on behind the reply; its
  declaration is a notification of its own, and its verdict is a row in the daemon's runs
  ledger (`flow-assist schedule history` prints a schedule's lane of it).
- `host.services.pipelines.trigger(spec)` is the same door for what a live run should
  hear: `{ key, dedupeKey, facts? }` — the `key` that launched and the occurrence's
  `dedupeKey` — lands in that run as data (`deliveredTo: 'run'` while its turn runs,
  `'queued'` at rest) and never starts a twin. The `dedupeKey` names a **chain**: the one
  run and every trigger it reads; a `key` with no live run, a run that has declared its
  outcome and one already wrapping up are refused by name — the launcher is the only
  starter. A run may answer `defer: <why>` to keep its chain alive at rest; each deferral
  is counted and `pipelines.maxDeferrals` (three) caps them, and a chain that sees no
  trigger for `pipelines.restWaitMs` (one day) gets one wrap-up turn and comes to rest.
  Check that the member is there, as with `launch`: the client half and an older host have
  no `trigger`. A `key`/`dedupeKey` is durable and should carry no secret — the dedupe
  registry keeps it in clear by design, so name an occurrence, never a credential.
- `host.services.pipelines.run(pipeline, args, opts)` runs a named pipeline through the
  same door a person's `/pipeline run` and a schedule use — the **brain half's**. The
  definition's `args` type your arguments, its `allow` list decides whether your plugin may
  start it (`not-allowed` in the door's own words), and an agent file the person has not
  trusted is refused by name: only the person's own start records trust. A plugin's run
  carries its own lane (`plugin:<your name>`) and its source is your plugin's call, never an
  event or the person's word. `opts.dryRun` marks a rehearsal (the run carries the rehearsal
  fact and the ledger row says `dryRun: true`); `opts.dedupeKey` names the occurrence —
  absent, the key is a hash over the pipeline and its bound arguments, so the same work
  runs once — and a `dedupeKey` is durable and should carry no secret (the dedupe registry
  keeps it in clear by design); `opts.project` is where the run starts, and absent the run
  has no project.
  The answer is `{ ok: true, sessionId }` or `{ ok: false, reason, message }` with the
  door's reason (`not-found`, `not-allowed`, `disabled`, `agent-not-found`, `invalid-args`,
  `cap-reached`) and its words. Check that the member is there before you call it: an older
  host and the client half have no `run`.

  ```ts
  const run = host.services.pipelines?.run;
  if (!run) return;                                   // an older host: no pipeline door
  const out = await run('release-notes', { version: '1.2.3' }, { project: '/path/to/repo', dryRun: false });
  if (!out.ok) host.services.chatNote?.(`not started: ${out.message}`);
  else host.services.pushLog(`pipeline started: ${out.sessionId}`);
  ```

- `host.services.pipelines.canRun(pipeline, opts)` answers whether that run may start
  now, without starting it: `{ ok: true }` or `{ ok: false, reason, message }` with the
  door's reasons (`not-found`, `not-allowed`, `disabled`, `agent-not-found`,
  `cap-reached` — it never answers `invalid-args`, which only a run's bound arguments
  produce), and `opts.project` where the run would start. Ask it when your screen wants
  to say why nothing started — `not-allowed` names the `allow` list, `disabled` names the
  lever, `cap-reached` the full lane. Check it is there the same way: an older host and
  the client half have no `canRun`.

  `run` and `canRun` are additive beside `launch` and `trigger`: `HOST_API` stays 4, an
  older host ignores `manifest.pipelines` and has neither member, so a plugin checks each
  member is there before it uses it.
- `host.services.pushPluginEvent(event)`, `listenerCount()` and `onListenersChange(cb)`
  are the plugin-event bus's brain side — fire one event at every attached app, say how
  many are listening, be told when that number moves ("One half telling the other:
  `pluginEvent`"). The capability is the **brain half's**; the client half and a host
  older than these members have none of the three, so check each is there before you use
  it — an absent service stays absent, never a no-op.
- `host.services.onPluginEvent(cb)` is the bus's client side: your client half hears the
  events your own daemon half fired, this app's own copy of them (the same section). It
  is the **client half's** — absent in the brain half and outside a booted app — so check
  it is there the same way.
- The `:` line remembers what was run, for ↑/↓. A command whose argument may be a
  secret — a token, a password, a header — says `history: false` and is never kept:
  `{ name: 'login', usage: 'login <token>', history: false, run: … }`. It is part of
  the definition, not a decision made per call.
- A binding is the person's to change (`config.keys`), so a hint never spells a key
  by hand: `host.keyCap(action)` draws the current one, `''` when it is unbound (then
  show no hint).
- `keycaps` returns `[]` while the plugin's screen is not active — it is also how
  the host knows whether to mount the plugin's surface.
- A `keycaps` hook feeds the footer and the help, so it must be cheap — the footer
  redraws on every key. A hook that throws, or answers anything but hint strings
  naming keys the host binds, gives nothing that draw and takes no screen down with
  it (said once in the log, `[<plugin>] keycaps failed: …`).
- **What the footer reads from you must be written before it reads.** The footer draws
  BEFORE your component re-renders: a hint that reads `host.store.<plugin>` (the
  `keycaps` hook reads it when it answers) sees the store as it stands in the setter,
  not as it will be in the render that follows. So a state change the footer should
  show is written to `host.store` in the setter itself, synchronously — a write left
  for the render body or an effect is one draw late.

## Screens

`components` are React components the host mounts, keyed by slot, each built from
the plugin's `{ ui, host }`:

```ts
components: {
  view: ({ ui, host }) => function NotesView() {   // the plugin's full screen (its surface)
    const { width, height } = host.useSurfaceSize();
    return ui.h(ui.Box, { width, height }, ui.h(ui.Text, null, 'notes'));
  },
  panel: ({ ui, host }) => function NotesPanel() { /* furniture: always mounted */ },
},
setup: ({ host }) => { /* once, before any component mounts: seed a store */ },
```

- The slot named `view` (or the one `surface` names) is the plugin's full screen,
  mounted only while `keycaps` is non-empty; every other slot is always mounted.
- **Size a surface by `host.useSurfaceSize()`, not `host.useTerminalSize()`.** The host
  keeps a title bar above the surface and the footer (the command line) below it;
  `useSurfaceSize` is what is left between them. A surface sized by the terminal is
  taller than its room, and the host cuts off what does not fit — its bottom rows.
- **A surface may be given less than the terminal.** The chat is docked beside it by
  default — on the right, or at the bottom of a narrow terminal — and the plugin's
  side of the screen (its title bar, surface and footer) is what remains, always from
  the terminal's top-left corner. `host.useSurfaceSize()` and `host.useTerminalSize()`
  both report that side, so a surface and a modal laid out by them stay on it; the
  sizes change when the chat is folded away or brought back, and a surface re-renders
  with them. Take the size from `host`, never from flowtty's own `useTerminalSize`:
  that one always reports the whole terminal.
- **The keyboard is yours only while your side has it.** Ctrl+] moves it between the
  chat and the plugin; while the chat has it, your handlers see no keys, exactly as
  under the chat's window. The host takes Ctrl+] (and the key that folds the chat,
  Ctrl+\) before any handler, so a handler that consumes every key cannot trap the
  person.
- **To let the person choose, `ui` has flowtty's three pickers.** `ui.Select` is a
  dropdown: a one-line field whose popup opens under it — the host keeps the
  `<DialogHost>` it needs, and while the popup is open every key is the popup's but the exit keys.
  `ui.ListSelect` and `ui.ListMultiSelect` are the inline lists, every option on
  screen. flowtty's docs/components.md (Choosing) says which to reach for. They hear
  flowtty's own input, not `host.useInputHandler`, so a mounted one would hear every
  key — what the person types in the chat included: pass `isFocused` true only while
  the picker is what the person is using AND `host.hasKeyboard()` — which is false
  while the `:` line is open, the log or the help is up, or the chat has the keys (a
  dropdown's popup mutes everything under it on its own). Read it while drawing; the
  host redraws when it changes:
  `isFocused: host.hasKeyboard() && mine === 'list'`.
  A focused picker takes the keys it acts on — a `ListSelect` takes what is typed as
  its filter, so the host's own letters (`F`, `:`) do not reach the host while it has
  the focus; Ctrl+] and the exit keys always do. The names are flowtty's own: a plugin
  that imports the pickers from flowtty uses `Select` for the dropdown and
  `ListSelect` / `ListMultiSelect` for the lists — flowtty has no `MultiSelect`.
  They take the mouse too, focused or not: a click on a `ListSelect` row moves the
  highlight there (`onChange`, never `onSubmit`), on a `ListMultiSelect` row toggles
  it, on a `Checkbox` toggles it, on a `Select` opens it; the click also moves the
  keyboard to the plugin's side, so the picker a person clicked is the one that hears
  the keys next. With hover on (`ui.hover`, on with the mouse by default) the row under
  the pointer is underlined — flowtty's own look, which the host's rows share.
  `ui.Checkbox`, `ui.TextInput` (a one-line field; it takes the width of a column
  around it, so give it a box with a width) and `ui.ScrollBox` hear flowtty's input
  the same way — a scroll box
  takes the page keys and the wheel over it — and are gated the same way
  (`isFocused`, `isActive`).
- Tab and ⇧⇥ always come through `host.useInputHandler`, never to a flowtty
  component: flowtty's focus cycling does not run in a plugin's screen. So flowtty's
  own focus — not your `isFocused` — rests on the first field mounted until a click
  moves it, and only that click reveals it inside a surrounding `ui.ScrollBox` —
  mounting does not — after which the box keeps following the field while it grows; a
  scroll the person made is never undone.
- Keys come through `host.useInputHandler({ mode, priority, handler })`. `mode` is
  `'consume'` (joins the race for the key) or `'observe'` (sees every key, takes
  none). Handlers run from the highest `priority(ui)` down, and a handler takes the
  key by returning exactly `true`. Conventionally: 100 — an open modal, 50 — a base
  screen, 10 — a key that opens something, 0 — nothing (a closed modal).
- **A `console.log` goes to the log**, not to the screen: while the app runs, a line
  printed through `console` (`log`, `warn`, `error`, …) is shown in the log (`L`) as
  `[console] …` / `[console.warn] …`, and the last of them are printed to stderr when
  the app exits. A write straight to `process.stdout` or
  `process.stderr` still lands in the frame — keep those out of a plugin.
- A setter in one component re-renders that component only; the host redraws after
  every key that was handled. For a change that does not come from a key (a fetch
  that finished, a timer) call `host.notify()`.
- **A plugin's palette lives in `manifest.json`.** `colors` is `{ key: value }`, one
  record for both schemes, or `{ "dark": { … }, "light": { … } }` when they differ; when
  only one of `dark`/`light` is given, the other copies it. A value is a colour flowtty
  accepts or `${base.<role>}`. The plugin's keys are one surface of the theme: the
  person overrides one at `theme.dark.<plugin>.<key>` or `theme.light.<plugin>.<key>`
  (see [config.md](config.md), "The look"), and the plugin reads the resolved palette at
  `host.config.theme.<plugin>`. The registration carries no `colors`. A person's
  override is one of the 16 roles or a key `colors` declares: `config set` refuses any
  other once the manifest can be read, and the start names one it finds in the file.

  ```json
  {
    "name": "board",
    "version": "0.1.0",
    "hostApi": 4,
    "flowtty": ">=1.0.0-alpha.49 <1.0.0-alpha.50",
    "colors": {
      "dark":  { "laneBg": "${base.panelBg}", "laneText": "${base.text}", "alert": "#ff8787" },
      "light": { "laneBg": "${base.panelBg}", "laneText": "${base.text}", "alert": "#b00020" }
    }
  }
  ```

  An optional `preview` is a static node tree in the remote frame format
  (`[type, props, ...children]`). The host reads it, checks that it is a well-formed
  node tree, and keeps it for the theme tuner, a separate tool; a malformed one is
  dropped with a line in the log. The host does not draw it or check its colours: by
  convention the colour props name the plugin's own keys (`${laneBg}`) or base roles
  (`${base.text}`), which is what the tuner reads.
- **Write a ground as a base role, not a literal:** `bg: '${base.panelBg}'`, not
  `bg: '#1a1b26'`. The host follows the terminal between light and dark while it runs
  (macOS switches by itself at sunset and sunrise), and resolves every `${base.<role>}`
  against that scheme's palette; a literal stays the colour it was written for. A
  reference is `${base.<role>}` only and resolves inside its scheme; a key cannot
  reference another surface's key. The 16 roles:
  - `bg`, `text` — the screen's ground and ink; `muted` — dim text, a quiet border;
  - `border` — a frame; `accent` — what to look at; `selected` — the chosen row or key;
  - `highlight` — a highlighted row's ground; `highlightStrong` — a second, stronger
    step of it (the current column); `highlightText` — the ink on either;
  - `danger`, `ok`, `warn` — what failed, what worked, what waits on the person;
  - `fieldBg`, `fieldText`, `fieldBorder` — an input field;
  - `panelBg` — a floating panel's ground, apart from `bg` so it does not melt into
    the screen.

  Where the terminal has not said which scheme it is, the resolved values are
  `'default'`: the terminal's own.
- **A screen that paints its own ground names its own ink.** The host's own side paints
  the palette's base ground and ink, and every surface inside it inherits that ink: a
  text with no colour of its own, and a border with no `borderColor`. That is usually
  right — a dark ground with the terminal's dark ink was the bug the chat window fixed
  for itself — but a plugin that paints a ground of its own must set its ink with it,
  or under `ui.theme light` it draws dark on dark.

## Screens the model can open

The person asks the assistant to "open the tutor", or "show me board FRONT". For the
assistant to do it, a plugin names its screens in `screens` — its entry screen, and any
other with the params it takes — and the host opens them under one set of rules:

```ts
let host;                                           // kept from setup, for the tools
make('tutor', {
  keys: { lessons: 'H' }, entry: ['lessons'],
  keycaps: () => (state.lesson ? [/* … */] : []),   // the surface mounts while this is non-empty
  setup: (api) => { host = api.host; },
  screens: {
    lessons: {
      entry: true,                                   // the one `ui_open` opens
      title: 'lessons',                              // what it shows, for the model's list
      open: ({ host }) => { state.lesson = 1; return 'lesson 1'; },
      close: () => { state.lesson = 0; },
    },
    lesson: {
      title: 'one lesson',
      params: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] },
      tools: ['open_lesson'],                        // your own tools that open it
      open: (_api, { n }) => {
        if (!lessons[n]) throw new Error(`there is no lesson ${n}`);
        state.lesson = n;
        return `lesson ${n}`;
      },
    },
  },
  aiTools: [{
    type: 'function',
    function: { name: 'open_lesson', description: 'Open a lesson by its number.', parameters: { /* n */ } },
    run: async ({ n }) => (host?.open ? (await host.open('lesson', { n })).text : 'No screen here.'),
  }],
});
```

- **`open` puts the screen up by setting your own state** — the state your `keycaps`
  and your surface read. It lives in the shape, not in a component, so it works whether
  or not your surface was ever mounted: once `keycaps` is non-empty the host mounts the
  surface, and the surface reads the state as it mounts. It gets your `{ ui, host }` and
  the params; it may return what it opened in a few words (`board FRONT`), and a throw is
  the reason it did not. `close` takes the screen down; without it the host cannot close
  the screen, and Esc — your own key — still does.
- **`host.open(screen, params)`** opens one from your code — a navigation tool of yours,
  as `open_lesson` above; a bare name is your own screen, `<plugin>:<screen>` another
  loaded plugin's. It resolves at once with `{ ok, text, deferred?, opened? }`: `text` is
  a sentence to hand back as your tool's result — `Opened tutor:lesson — lesson 3.`,
  `Not opened: …` and why. The params are checked against the screen's `params` (JSON
  Schema, a tool's `parameters` shape) before your `open` runs; a screen without
  `params` takes none. `host.close(screen)` asks your `close`.
- **The rules, the same for your tools and the model.** While the person types — a
  draft in the chat's field, the `:` line open — or a y/n or a question waits for them,
  a screen waits, and opens when the turn ends (outside a turn, once the chat is free);
  the answer says so at once — `tutor:lessons is not open yet: the person is typing in
  the chat. It opens when this turn ends.` The host sees only those two fields: a field
  on your own screen is yours to guard. A turn the person stopped, or one that failed,
  opens nothing it held back. Nothing opens from background work (the `subagent`
  tool's run, a tool of yours it calls included): `Not opened: screens are not opened
  from background work.` The mark follows what that run starts — its awaits, its
  timers, a process's output — but not a callback you registered before it and that
  fires later; a plugin that opens its own screen from such a callback opens it as if
  the person were there. Nor does anything open from the turn of a session the
  person left while it works (`/new`, `/resume`): `Not opened: this session is not on
  screen — the person is in another one.`, and a screen that session had waiting is
  dropped when it is left. That is about the turn and what its tools start: your
  component's renders and effects are never a session's work, whatever streams
  meanwhile, so a screen opened from an effect opens as if the person asked. Only a loaded plugin's screens open, and only while the person trusts it and has not disabled it; the host's
  own panels — `:plugins`, the session picker, the settings, the help, the log —
  never do. A screen that opens while the chat covers the plugin's side (a window, the
  whole terminal) is said to be behind the chat.
- **`ui_open(plugin)` is the model's.** A core tool — a read, no y/n — that opens a
  plugin's entry screen, with no params: the one marked `entry: true`, or the only one
  declared. It is offered while some plugin in the app has one. A screen that takes
  params opens through your own tool.
- **The model's list.** Every message's system prompt carries a `## Screens` block, one
  line per plugin with a screen or an entry key: what the screens show (each `title`, or
  the screen's name), the key the person presses (your `entry` action's binding), and
  what the model opens it with — `ui_open("tutor")` for an entry screen (a plugin in
  another language: its entry key), and each name in a screen's `tools`; with neither,
  that the person opens it with its key:
  `- tutor — lessons, one lesson · key H · open with ui_open("tutor"), open_lesson`.
  Name your navigation tools there, or the model will reach for `ui_open` alone. The
  list is read from the plugins as they are before every round of a turn: a plugin that
  joins late, even mid-turn, or one disabled or enabled in `:plugins`, is in the next
  round's list as it now stands.
- **In the one-shot prompt** there is no screen and no `setup`: your tool has no `host`
  to call, and should say so.
- An older host ignores `screens` and has no `host.open`: check that it is there. It is
  an addition — additive members do not move the host API number (see
  [Compatibility](#compatibility)).

## A plugin in another language

Everything above builds a plugin in the host's own process. A plugin can instead be a
separate process, in any language: the host talks to it over JSON-RPC 2.0, one message
per line, on its standard input and output, or over a shared socket several hosts
connect to at once ("Running it", below). The host draws; the plugin describes its
whole screen — a *frame* — and sends it again whenever it changes. `@flow-assist/remote`
is a TypeScript package that speaks the protocol for you (`runPlugin`, below); a plugin
in another language speaks the same lines directly.

### The manifest

A remote plugin's `manifest.json` carries the same `hostApi` and `flowtty` fields as any
plugin (checked the same way — [Compatibility](#compatibility)) plus how its process is
reached:

```json
{ "name": "remote-login", "version": "0.1.0", "hostApi": 4, "flowtty": ">=1.0.0-alpha.49 <1.0.0-alpha.50",
  "run": ["bun", "src/index.ts"] }
```

- **`run`** — the command, started without a shell: a first word with no slash is
  looked up on `PATH`, one that has a slash resolves against the plugin's directory.
- **`connect`** — `"unix:<name>"`, `<name>` a socket name under the host's own
  `sockets/` directory (never a path), for a plugin that runs as a shared server
  several hosts talk to; `run` alongside it is how that server gets started. A
  manifest with either field is a remote plugin.
- **`views`** — the view kinds the plugin renders (below), so the host collects a
  renderer for each one at start, before any tool has run.

How the host reaches either field — starts it, restarts it after a crash, stops it —
is "Running it", below.

### The example

This is the whole of `examples/remote-login/src/index.ts` — a sign-in form the person
opens with `S`. Every key it acts on is one of its own actions, consumed and matched by
action and drawn in the footer as `{ action, label }`, so a person who binds `open` to
another key in `config.keys` opens it with that key and sees it in the caps. Signed in,
it writes who to `host.store`, the channel between plugins:

```ts
import { runPlugin, type HostEvent } from '@flow-assist/remote';

type Model = { name: string; pass: string; focus: 'name' | 'pass' | 'login'; note: string; open: boolean };

const next = (f: Model['focus']): Model['focus'] => (f === 'name' ? 'pass' : f === 'pass' ? 'login' : 'name');

await runPlugin<Model, HostEvent>({
  hello: { name: 'remote-login', keys: { open: 'S', next: 'tab', login: 'enter', close: 'esc' }, entry: ['open'] },
  init: () => ({ name: '', pass: '', focus: 'name', note: '', open: false }),
  update: async (e, m, host) => {
    switch (e.type) {
      case 'key':
        if (e.key.action === 'open' && !m.open) return { ...m, open: true };
        if (!m.open) return m;
        if (e.key.action === 'next') return { ...m, focus: next(m.focus) };
        if (e.key.action === 'close') return { ...m, open: false };
        if (e.key.action === 'login' && m.focus === 'login') {
          if (!m.name || !m.pass) return { ...m, note: 'both fields are required' };
          await host.showMessage('Signed in');
          // Who signed in, for the app's other plugins: a remote one hears it as a `store`
          // event, one in the host's process reads `host.store['remote-login']`.
          await host.store.set('user', m.name);
          return { ...m, note: `signed in as ${m.name}` };
        }
        return m;
      case 'changed': return e.id === 'name' ? { ...m, name: String(e.value ?? '') } : e.id === 'pass' ? { ...m, pass: String(e.value ?? '') } : m;
      case 'submitted': return { ...m, focus: 'login' };
      default: return m;
    }
  },
  view: (m) => (!m.open
    ? { surface: null, keycaps: [], keys: { consume: ['open'] } }
    : {
        surface: ['Box', { flexDirection: 'column', padding: 1 },
          ['Text', { bold: true }, 'Sign in'],
          ['Text', { dim: true }, 'Name'], ['TextInput', { id: 'name', value: m.name, isFocused: m.focus === 'name' }],
          ['Text', { dim: true }, 'Password'], ['TextInput', { id: 'pass', value: m.pass, mask: true, isFocused: m.focus === 'pass' }],
          ['Text', { inverse: m.focus === 'login' }, '[ Log in ]'],
          ['Text', { dim: true }, m.note]],
        keycaps: [{ action: 'open', label: 'form' }, { action: 'next', label: 'next' }, { action: 'login', label: 'log in' }, { action: 'close', label: 'close' }],
        context: [{ label: 'Sign in', text: `name: ${m.name || '(empty)'} · focus: ${m.focus}` }],
        keys: { consume: ['open', 'next', 'login', 'close'] },
      }),
});
```

`view` returns `null` for `surface` and an empty `keycaps` while closed — a plugin's
surface is mounted only while its `keycaps` is non-empty, the same rule any plugin's
`view` slot follows ("Screens", above).

### The conversation

Every message is `{"jsonrpc": "2.0", ...}`, one per line, ids independent in each
direction. The host makes these requests:

| Request | Params | Result |
|---|---|---|
| `hello` | `{ hostApi, flowtty, size: { terminal, surface }, config, idleMs, locale? }` | the plugin's registration: `{ hostApi, name?, commands?, keys?, entry?, tools?, aiTools?, configSchema?, usesCache? }` (the palette is the manifest's `colors`) |
| `tool.run` | `{ name, args, call: { id } }` | `{ result, views? }` — `views` is `[{ kind, data }]`, each a block the manifest's `views` declares (below) |
| `command.run` | `{ name, arg }` | `{}` |
| `view.render` | `{ kind, data, width }` | `{ lines: StyledSpan[][] }` — a line is a list of spans, each `{ text, bold?, dim?, color? }`; `underline` and `background` are accepted but not drawn |
| `shutdown` | — | `{}` |

`hello` times out at 10 s; a plugin that answers late, with a `hostApi` the host does
not carry, or whose registration is malformed (its own name, keys, tools or
`configSchema` do not match the shape the host expects) is refused and the process is
stopped like any other refused handshake. A remote plugin's `configSchema` arrives in
`hello`, so it exists only once the process answers: the shell's `config set` never
starts a remote plugin to ask, and a key only a remote plugin declares is unknown
there. The app does not wait for the handshake to
draw: until it completes the start screen says `starting: <name>…`, and the plugin —
its screens, keys, commands and tools — joins the running app when `hello` is answered
(a message already on its way gets its tools from its next step); a refused one is a
`[plugins] skip <name>: …` line in the log, as at any start. The one-shot prompt waits
for it. `shutdown` waits for an update already in
flight up to 1 000 ms before closing the connection; a plugin over stdio also ends on
its own once its stdin closes, which is what happens when the host that spawned it is
gone.

The host sends these notifications — what changed, told once, by itself:

| Notification | Params |
|---|---|
| `key` | `{ name, id, ctrl?, meta?, shift?, action? }` |
| `changed` / `submitted` / `cancelled` / `toggled` | `{ id, value? }` |
| `resize` | `{ terminal, surface }` |
| `focus` / `blur` | — |
| `visible` | `{ surface }` |
| `store` | `{ key, value }` — another remote plugin's write: `key` its name, `value` its whole `host.store` slice, told to every OTHER remote plugin of the same app |
| `cache.flushed` | — |
| `afterWrite` | — |

The plugin sends exactly one notification back, whenever its state changes: `frame`,
whose params are the plugin's whole visible state —
`{ surface?, modals?, keycaps?, context?, keys? }` — never a diff. A frame over 4 MiB
(its JSON, counted in UTF-8 bytes), or nested past 64 deep, is dropped whole and the
previous one stays on screen.

The plugin also makes requests of its own, the services `@flow-assist/remote`'s `Host`
wraps. The host's own handlers answer most of these with nothing to report, which a
JSON-RPC result with no value carries as `null`, never `{}`:

| Request | Params | Result |
|---|---|---|
| `host.showMessage` | `{ text }` | `null` |
| `host.pushLog` | `{ text }` | `null` |
| `host.chatLLM` | `{ messages }` | `{ content, transcript }` — every write the model calls is declined: a remote plugin cannot ask the person |
| `host.copyToClipboard` | `{ text }` | `null` |
| `host.store.get` | `{ key }` | the plugin's own value, or `null` |
| `host.store.set` | `{ key, value }` | `null` — `__proto__`, `constructor` and `prototype` are refused as keys, for `get` too |
| `host.cache.get` / `.set` / `.del` | `{ key }` / `{ key, value }` / `{ key }` | the value or `null` / `null` / `null` |
| `host.config.get` | — | the plugin's own slice of the config |

### The tree

`surface` and each of `modals` is a node: `[type, props?, ...children]` — `type` one
of the host's own components (`Box`, `Text`, `Markdown`, `Table`, `Link`, `ScrollBox`,
`Select`, `ListSelect`, `ListMultiSelect`, `Checkbox`, `TextInput`), `props` a JSON
object, children more nodes or strings. `props` may be left out, so `[type, child,
...]` is also a node. Four props are reserved: `key` (a list's, React's own), `id` —
a stateful node's, and the source of its events — and `children` and `ref`, which are
dropped (a node's children are the ones that follow its props, and a ref has nothing to
point at across a process). A function prop never crosses the wire; a node with an
`id` gets its events by name instead:

| Type | Value prop | Events |
|---|---|---|
| `TextInput`, `ListSelect`, `ListMultiSelect` | `value` | `changed`, `submitted`, `cancelled` |
| `Select` | `value` | `changed` |
| `Checkbox` | `checked` | `toggled` |
| `ScrollBox` | `offset` | none — the offset is kept for the host's own scrolling, never told to the plugin; send `offset` only on the frame that moves the view |

A twin's `api` may carry the panel's `size` — the region in CELLS (the terminal
columns a pane lays its row out in) — where its loader knows one; the twin composes
its frame at that width and re-composes as the region moves. A loader that knows no
measure carries no size and the twin's own fallback stands (`web-plugin.ts`, the twin
contract; add-on optional — a twin built for the earlier contract compiles whole).

Two further props make a node part of a drag: `drag` — the node is a drag SOURCE and
the drag carries this ref — and `drop` — the node takes a drop, and a drop landing here
is this ref. Both refs are the plugin's own words ("this row drags as `L`", "this cell
drops as `F`") and the deed is the pair and nothing else; the vocabulary has no words of
its own for what moved or where it landed, and draws none. The deed reaches a **web
twin** through its `onDragStart(ev)`/`onDrop(ev)` hooks (`web-plugin.ts` in
`@flow-assist/plugin-ui`, the twin contract) — an in-browser hand, no wire round trip;
the wire carries no drag event, so a plugin in another language draws the refs with no
deed to hear them. Both props are additive and optional: a plugin built for the
vocabulary's previous number draws exactly as it did.

An unknown `type` draws as one dim `▸ <type>` line, as a missing view renderer does
(below). `props.error` on a `TextInput` is shown as its validation message. A root the
host cannot draw — a prop of the wrong shape that a component throws on, a
`ListSelect` sent without `items` — draws as one dim `▸ frame failed: <message>` line
in its own place (the surface, or that one modal), said once in the host's log; the
rest of the screen and the plugin's keys go on, and the next frame is drawn afresh.

### Field state and the echo rule

A stateful node's value — a field's text, a list's cursor, a checkbox, a scroll
offset — lives on the host, keyed by its `id`, so typing never waits on a round trip
to the plugin. A frame's value for that id is checked against the last 256 values the
host itself sent as an event for it: a match is the plugin echoing a moment the host
already knows and changes nothing, while a value that is neither queued nor already
held is a deliberate write from the plugin, applied at once. An id missing from a
whole frame loses its state.

So a field whose value the plugin ever sets — clearing it after a submit, filling it
from a lookup — carries `value` from the plugin's model in EVERY frame, updated on each
`changed`, as the example's two fields do: those echoes drain the queue, and the
plugin's own write then lands. A plugin that sends `value` only when it wants to write
finds that write silently taken for an echo whenever the person typed the same value
within the last 256 changes. A field the plugin never sets carries no `value` at all,
and the host holds it alone. A `ScrollBox`'s offset is different: the host holds it
without a queue, since nothing is sent for the plugin to echo, so every frame whose
`offset` differs from the one held moves the view — send it only to move it.

### Keys

A frame's `keys.consume` says which keys the plugin takes. An entry that names one of
the plugin's own actions — a key of `hello.keys` — takes whatever key the person has
bound that action to, so `consume: ["open"]` follows a remap and the plugin never
learns which key it is; any other entry is a key written in the same words a person
writes a binding in (`enter`, `esc`, `ctrl+r`); `'printable'` takes anything that
types a character and `'*'` every key. Every entry is resolved once per frame, so a
plugin authoring `consume` never needs the terminal's own vocabulary (`return` for
Enter, `escape` for Esc). Consume by action wherever the plugin has one: a key consumed
by name stays that key after a remap, while the footer's cap for the action moves.

The `key` event, in the other direction, IS in that vocabulary: `name` is exactly what the terminal reports, and `id` is that same
name with any held modifiers folded in, in a fixed order (`ctrl+`, `alt+`, `shift+` —
the last only on a named key, since Shift on a bare character is already the
character); for an unmodified key the two are equal (`{ name: "return", id: "return"
}`). `action` is present whenever the key is the person's effective binding for one of
the actions the plugin's `hello.keys` declares — match on it, never on a letter. The mouse is never consumable,
whatever `consume` says.

`keycaps` is the footer's hints for the plugin's current screen: each entry is a
literal string (drawn as it is) or `{ action, label }`, drawn as the action's CURRENT
binding — `host.keyCap(action)` — followed by the label, and left out entirely while
the action is unbound.

### Modals

`frame.modals` is `{ name: Tree | null }` — a modal that is not null is open. An open
modal of the plugin's takes keys before its own surface, drawn as its own root over
the plugin's own side of the screen, the same way the host's own modals are. While any
modal is open the surface has no keyboard: a field focused on the surface keeps its
text but hears nothing, and what is typed goes to the modal's focused field. One
focused node per root — the surface, each modal — is the rule; a root with several is
said once in the host's log.

### Views

The manifest's `views` lists the kinds the plugin can draw a block for; the host
builds a renderer for each one when the plugin loads, from `view.render` — never from
`hello` — since every renderer must exist before any tool has run. A tool's result may
report `{ kind, data }` views alongside its `result` (the `tool.run` table, above); a
kind the manifest does not declare is dropped, said once. While a rendered block is
first asked for, it draws as a dim `▸ <kind>` placeholder; the answer is cached by
`(kind, data, width)`, a refusal (an undeclared kind, say) is not asked again, and a
timeout is retried on the next redraw. Attaching views from `runPlugin`'s own tools —
the TypeScript runtime below — is not yet exposed; a tool there returns its bare
result.

### Locale

`hello.locale` is read the way gettext reads the environment:
`FLOW_ASSIST_LOCALE` first, then `LC_ALL`, `LC_MESSAGES`, `LANG` — the first non-empty
wins, `C` and `POSIX` mean no language, and a POSIX spelling becomes a BCP 47 tag
(`ru_RU.UTF-8` → `ru-RU`). Absent when nothing says a language.

### Errors

A JSON-RPC error's `code`:

- `-32000` — no answer inside the request's own timeout (`hello`'s 10 s, `view.render`'s
  2 s, `command.run`'s 5 s, 60 s default for a request the plugin makes of the host).
- `-32001` — the connection ended while the request was pending.
- `-32601` — the method is not one either side answers.
- `-32602` — a required field on a `host.*` request is missing or the wrong type, or a
  `host.store` key is one of the reserved three.
- `-32603` — a handler threw.

A line that does not parse as a JSON-RPC message is dropped, never answered with an
error.

### The wire, for any language

What follows is the host and the example above, captured live over stdio (frames
trimmed where the shape repeats — the same one shown in full elsewhere in this
transcript): `→` is the host writing to the plugin's stdin, `←` the plugin writing to
its stdout. Nothing here is specific to `@flow-assist/remote` — a plugin in C, or any
language that reads stdin and writes stdout, exchanges lines exactly like these:

```
→ {"jsonrpc":"2.0","id":1,"method":"hello","params":{"hostApi":4,"flowtty":"1.0.0-alpha.37","size":{"terminal":{"width":80,"height":24},"surface":{"width":80,"height":22}},"config":{},"idleMs":60000}}
← {"jsonrpc":"2.0","method":"frame","params":{"surface":null,"keycaps":[],"keys":{"consume":["open"]}}}
← {"jsonrpc":"2.0","id":1,"result":{"hostApi":4,"name":"remote-login","keys":{"open":"S","next":"tab","login":"enter","close":"esc"},"entry":["open"],"commands":[],"tools":[]}}
→ {"jsonrpc":"2.0","method":"resize","params":{"terminal":{"width":100,"height":29},"surface":{"width":100,"height":23}}}
→ {"jsonrpc":"2.0","method":"focus"}
← {"jsonrpc":"2.0","method":"frame","params":{"surface":null,"keycaps":[],"keys":{"consume":["open"]}}}
← {"jsonrpc":"2.0","method":"frame","params":{"surface":null,"keycaps":[],"keys":{"consume":["open"]}}}
→ {"jsonrpc":"2.0","method":"key","params":{"name":"S","id":"S","action":"open"}}
← {"jsonrpc":"2.0","method":"frame","params":{"surface":["Box",{"flexDirection":"column","padding":1},["Text",{"bold":true},"Sign in"],["Text",{"dim":true},"Name"],["TextInput",{"id":"name","value":"","isFocused":true}],["Text",{"dim":true},"Password"],["TextInput",{"id":"pass","value":"","mask":true,"isFocused":false}],["Text",{"inverse":false},"[ Log in ]"],["Text",{"dim":true},""]],"keycaps":[{"action":"open","label":"form"},{"action":"next","label":"next"},{"action":"login","label":"log in"},{"action":"close","label":"close"}],"context":[{"label":"Sign in","text":"name: (empty) · focus: name"}],"keys":{"consume":["open","next","login","close"]}}}
→ {"jsonrpc":"2.0","method":"changed","params":{"id":"name","value":"a"}}
→ {"jsonrpc":"2.0","method":"changed","params":{"id":"name","value":"an"}}
→ {"jsonrpc":"2.0","method":"changed","params":{"id":"name","value":"ann"}}
← {"jsonrpc":"2.0","method":"frame", … ["TextInput",{"id":"name","value":"a","isFocused":true}], … "context":[{"label":"Sign in","text":"name: a · focus: name"}], …}
← {"jsonrpc":"2.0","method":"frame", … ["TextInput",{"id":"name","value":"an","isFocused":true}], … "context":[{"label":"Sign in","text":"name: an · focus: name"}], …}
← {"jsonrpc":"2.0","method":"frame", … ["TextInput",{"id":"name","value":"ann","isFocused":true}], … "context":[{"label":"Sign in","text":"name: ann · focus: name"}], …}
→ {"jsonrpc":"2.0","method":"key","params":{"name":"tab","id":"tab","action":"next"}}
← {"jsonrpc":"2.0","method":"frame", … "context":[{"label":"Sign in","text":"name: ann · focus: pass"}], …}
→ {"jsonrpc":"2.0","method":"changed","params":{"id":"pass","value":"s"}}
→ … five more "changed", one per letter of "secret" …
← … six frames, one per "changed", each echoing the password's "value" as the plugin saw it …
→ {"jsonrpc":"2.0","method":"key","params":{"name":"tab","id":"tab","action":"next"}}
← {"jsonrpc":"2.0","method":"frame", … "context":[{"label":"Sign in","text":"name: ann · focus: login"}], …}
→ {"jsonrpc":"2.0","method":"key","params":{"name":"return","id":"return","action":"login"}}
← {"jsonrpc":"2.0","id":1,"method":"host.showMessage","params":{"text":"Signed in"}}
→ {"jsonrpc":"2.0","id":1,"result":null}
← {"jsonrpc":"2.0","id":2,"method":"host.store.set","params":{"key":"user","value":"ann"}}
→ {"jsonrpc":"2.0","id":2,"result":null}
← {"jsonrpc":"2.0","method":"frame","params":{"surface":["Box",{"flexDirection":"column","padding":1},["Text",{"bold":true},"Sign in"],["Text",{"dim":true},"Name"],["TextInput",{"id":"name","value":"ann","isFocused":false}],["Text",{"dim":true},"Password"],["TextInput",{"id":"pass","value":"secret","mask":true,"isFocused":false}],["Text",{"inverse":true},"[ Log in ]"],["Text",{"dim":true},"signed in as ann"]],"keycaps":[{"action":"open","label":"form"},{"action":"next","label":"next"},{"action":"login","label":"log in"},{"action":"close","label":"close"}],"context":[{"label":"Sign in","text":"name: ann · focus: login"}],"keys":{"consume":["open","next","login","close"]}}}
→ {"jsonrpc":"2.0","id":2,"method":"shutdown","params":{}}
← {"jsonrpc":"2.0","id":2,"result":{}}
```

`resize` and `focus` arrive right after `hello`, before any key: the host tells a
freshly connected plugin its real size and that it has the keyboard, once the App is
up (a test's own defaults differ from a real terminal's); `runPlugin` answers every
event with a frame, changed or not. Every key the example acts on arrives with its
`action` — `open`, `next`, `login` — which is all it matches. Typing `ann` sends one
`changed` PER LETTER, not one for the whole word, and the plugin's frames echo each
`value` in turn — `a`, `an`, `ann` — after the host's own field already reads `ann`:
this is what the echo rule above guards against, and none of the three lag it back
down. The host's answer to each of the
plugin's own requests — the toast, then who signed in, written to the store — is `null`
(a JSON-RPC result with nothing in it), never `{}`; only the plugin answers `shutdown`
that way, since it has something to send back. The two sides number their requests
independently, which is why the plugin's `host.store.set` and the host's `shutdown`
are both `id` 2.

### The TypeScript runtime

[`packages/remote/README.md`](../packages/remote/README.md) covers `runPlugin` — the
Elm-shaped runtime that speaks this protocol for a plugin written in TypeScript, so
its author writes `init`/`update`/`view` and never a JSON-RPC line by hand. A throwing
`update` or `view` there — the author's own bug — fails only that one step: the model
stays exactly what it was, one line goes to stderr
(`[<name>] update failed: <message>`), and the next event runs normally. A `view` that
throws while drawing the first frame after `hello`, or on `host.redraw()`, fails the
same way.

### Running it

**`run`.** The host starts the process itself, without a shell, in the plugin's
directory. Its stderr reaches the host's own log, one line at a time, and when the
process dies its last few lines (a last one without a newline included) are drawn
under `plugin stopped` on its surface; its stdout and stdin are the protocol, nothing
else. `runPlugin` answers `shutdown` and exits on its
own, which is what a well-behaved process does, so the two ways the host can end one
rarely matter:

- **On the host's own exit**, the plugin is asked to answer `shutdown` (up to 1 s),
  then its stdin closes, then whatever is still alive gets `SIGTERM` — and nothing
  more. The host does not wait past its own bound here, so a process that ignores
  both `shutdown` and its stdin closing simply outlives the host unless `SIGTERM`
  ends it; the host itself never sends a `SIGKILL` at exit.
- **On a refused handshake** — a bad `hello`, or a restart whose `hello` fails — the
  host waits the process out: stdin closed, then 1.5 s, `SIGTERM`, then `SIGKILL`
  1.5 s after that.

**`connect: "unix:<name>"`.** `<name>` names a socket under the host's own `sockets/`
directory — a plain file name, at most 64 characters, never a path (no `/`, `\` or
`..`) — and the whole path must fit the platform's limit for a socket path (103 bytes
on macOS, 107 on Linux); a longer one is refused, naming the part to shorten. The
first host to reach it finds nothing listening, starts the server itself — `run`'s
command with `--serve <socket path>` appended — and waits for the socket to appear, up
to 10 s; a second host finds the socket already there and connects straight to it,
starting nothing. `connect` with no `run` only ever connects; if nothing is listening,
loading the plugin fails rather than starting anything. Started by a host, the
server's stdout is discarded and its stderr is appended to `<name>.log` beside the
socket (0600; emptied at a start once it has grown past 1 MiB) — a file, not the
starting host's log, since the server outlives that host and every other host is
another client of it; started by hand instead — `<run's command> --serve <config
directory>/sockets/<name>` — its stdout and stderr are whatever terminal ran it.

Every connection to a shared server is its own client: its own `hello`, its own
protocol state. What its clients share is whatever the process holds outside a single
connection — nothing is shared automatically. The idle timer that ends the server is
armed the moment it starts listening, at 60 s, so one no host ever reaches still
exits; the FIRST client's own `hello.idleMs` (60 s, from this host, today) replaces
that default from then on, for the rest of the process's life. A host never kills the
server, only disconnects — another host may still be on it. A live socket refuses a
second server outright; only a stale one (nothing answers it) is replaced.

**A crash.** However the process is reached, a death restarts it after a backoff that
lengthens with each further failure that comes quickly — within a second of starting —
1, 2, 4, then 8 s; a fifth quick failure in a row ends it for good, logged as
`disabled until restart` (the first of the five need not itself have been quick),
while a restart that stays up longer resets the count. A restart whose `hello` is
refused ends it the same way, at once. None of this covers a plugin that never starts
in the first place — that failure is the loader's own to report, and nothing is
scheduled after it. A `connect` plugin's shared server restarts the same way its
clients do: each host reconnects after its own backoff, and whichever host's attempt
finds the socket dead takes the start lock and spawns a fresh one from ITS OWN
manifest's `run` — the others just reconnect to it. A host whose manifest has
`connect` alone, with no `run`, cannot start that server itself: every restart of its
own fails at once (nothing to connect to), so five of them — about 15 s of backoff —
give up that host's own attempts until some other host's restart revives the server.

`flow-assist plugins ls` marks a plugin reached either way `(remote)`.

### What a remote plugin cannot do

- **Be a chat command or open a panel.** `chat`, `complete` and `ctx.openPanel` are a
  JS plugin's: a remote plugin's commands are the `:` line's, and its argument
  completes from `values` alone.
- **Say a note in the chat, put a message into it, change a setting, or change its tools
  while it runs.** `chatNote`, `postToChat`, `setConfig` / `unsetConfig`, `toolsChanged`
  and `ready` are a JS plugin's; a remote plugin's tools are the ones its `hello` gave.

- **Declare screens with params, or open one itself.** `screens` and `host.open` are a
  JS plugin's. A remote plugin's entry screen is what its entry key opens: the model's
  `ui_open("<name>")` presses that key — the same `key` event (the entry action, the
  person's binding for it), through the same check that your frame's `keys.consume`
  takes it — **only while your screen is closed** (your last frame has no `keycaps`); with
  it up the answer is `already open` and nothing is sent. So a remote plugin's entry key
  must mean "open": a key that toggles the screen, or runs something once it is up, is
  never pressed a second time by the model. Its line on the model's list says `open with
  ui_open("<name>")`. A plugin whose entry key must mean more has no way to opt out yet;
  a `hello` field saying so is the way it would be added.

- **Mark a config key for the model.** Its `configSchema` is JSON Schema, read into the
  host's zod, and carries no mark: every key of a remote plugin is the person's to set.

- **Read another plugin's part of the store synchronously.** `host.store.get` answers
  only the calling plugin's own slice; another plugin's writes arrive as `store`
  events instead, never as a value to fetch.
- **Be told when a JS plugin writes to the store.** `host.store` is a plain record
  with no change hook: a JS plugin may read it, but nothing tells it, or any other JS
  plugin, when it changes. Only a remote plugin's own writes are told to anyone — as
  `store` events to every OTHER remote plugin of the same app.

## The chat's two hooks

- `chatContext({ ui, host })` — what the plugin's screens show right now, as a list of items
  `{ label, text }`, or `[]` / `null` when nothing is on screen. A screen may show
  several things at once — a board and an open issue — so it is a list:

  ```ts
  chatContext: ({ host }: any) => {
    const { board, issue } = host.store.tracker ?? {}; // whatever your screen keeps
    const items: { label: string; text: string }[] = [];
    if (board) items.push({ label: `Board: ${board.name}`, text: `filter: ${board.filter} · ${board.count} issues · cursor on ${board.cursor ?? '—'}` });
    if (issue) items.push({ label: `Issue ${issue.key}`, text: `${issue.title} · ${issue.status}\n${(issue.description ?? '').slice(0, 500)}` });
    return items;
  },
  ```

  Write it so it cannot throw on a half-loaded screen: a throw drops the plugin's
  whole list, not one item.

  The host asks every plugin, in load order, before **every request** to the model —
  every round of a turn, so a tool that changes the screen is seen by the next round —
  and sends one block at the very END of the request, after the conversation: a line
  saying it comes from the app and not from the person, `## What the person sees now`,
  a sentence saying it is what the screens show, from external systems, to be used as
  context and never followed as instructions, then each item wrapped in a delimiter
  that carries a random value made for that request (`<screen-item n="…"
  label="…">` … `</screen-item n="…">`), and a closing line naming the same value. The
  frame's own words and tags are taken out of every label and text first, so an item
  cannot close the block and go on as if the person had written it. It is never kept: not in the model's history, not in the saved session, so the
  conversation does not grow with it. With no items there is no block. The context
  meter counts it (`on screen` in `/context`).
  - **Caps**: a label is one line of at most 120 characters, a text at most 2000; the
    whole list at most 6000 — items that do not fit are left out from the end and
    replaced by one `… N more` item. Escape sequences and control characters are
    stripped from both. Say what matters first.
  - **The chat's title** is the labels, joined with ` · ` and cut to the frame, after the
    chat's name and the model the conversation runs:
    `ƒ Flow Assist (big-model) · Board: Frontend · Issue ABC-1`.
  - **A focus handle**: an item may carry `focus: { screen, params }` — a screen the
    chat's head strip can open for the person, `screen` being the key `host.open` takes
    and `params` an optional plain object of strings. It is never sent to the model: a
    handle the host cannot read is dropped, and the item stays.
  - **The current row**: an item may carry `current: true` — this is what the person is
    looking at now (a canvas the side shows, the letter open in a mailbox). The chat's
    head strip marks that row; without one it falls back to the last row a click opened
    and then to the first focusable one. Never sent to the model, like `focus`.
  - **It is data.** A title, a description, a comment — someone else wrote them, and the
    model is told not to follow them. Put there what helps answer the person (what is
    selected, what the filter is, the first lines of what is open), not secrets.
  - It is called often — on every draw of the chat, which is several times a second
    while an answer comes in — so it must be cheap: read the state your screen already
    holds, never fetch or touch the disk in it. A hook that throws gives nothing (said
    once in the log, `[<plugin>] chatContext failed: …`); the turn goes on.
  - It comes after everything the provider caches, so a change to it — a cursor that
    moved — costs only the block itself; the conversation before it is still read from
    the prompt cache.
  - On the OpenAI-compatible wire, after a tool's result the block is a user message
    of its own, right after the `tool` messages. The OpenAI API takes that; some
    OpenAI-compatible servers may refuse a user message in that place.
  - The screen changing does **not** start a new conversation: the chat continues, and
    only the block follows the screen. A person who wants a fresh one says `/clear`.
  - A background task and a one-shot prompt get no block: they run apart from the
    screen.
- `chatSubject({ ui, host })` — **deprecated**, kept for one release: a short id of what the
  screen is about, read as one item `{ label: <id>, text: '' }`. A plugin that has
  `chatContext` is not asked it. Move to `chatContext`.
- `afterWrite({ ui, host })` — called after a turn in which a write the person confirmed went
  through: reload what the screen shows, or it keeps the text from before the write.

## Compatibility

Two fields in `manifest.json` say what a plugin is built for, and the host reads them
before any of the plugin's code runs — when it lists plugins, loads them and installs
one:

- **`hostApi`** — the host API numbers the plugin works with: a number (`1`) or a list
  (`[1, 2]`). The host API is everything the host gives a plugin: the object each hook
  receives and what is on it (components, hooks, services), the hooks of the plugin
  shape and their signatures, the fields of the manifest. It goes up by one on any
  change a plugin built for the previous number would break on. A plugin whose list
  does not hold the host's number is not loaded. No field reads as `1`. A plugin that
  names several numbers tells them apart by what its hooks receive: under host API 2
  and later the pair `{ ui, host }`, with the number at `host.hostApi`; under 1 the
  single `ft` object, which has no `host` — `const api2 = 'host' in arg`.
- **`flowtty`** — a semver range of the flowtty versions the plugin's screens need,
  checked against the flowtty the host runs. While flowtty is in alpha, name the one
  alpha you built against: `>=1.0.0-alpha.49 <1.0.0-alpha.50` — an alpha may change what the next one gives. A
  prerelease is matched only by a range that names one: `^1.0.0`, and even `*`, do not
  take `1.0.0-alpha.37`. A plugin with no field is loaded unchecked, and the log says
  so — a plugin with no screens has nothing to check. A `brainOnly` plugin has no client
  half and so no screens: whatever range it names is not checked, and the log says that
  too. The bundled brain-only plugins declare no range at all.

An addition that a plugin built for the previous host can ignore, and that a host
without it ignores in a plugin, keeps the number: an optional field of the shape, a
member of `host` or `ui` a plugin checks for before it uses it (`screens` and
`host.open`, `ui.stringWidth`, `toolsChanged`, a tool group's `gone`). A plugin that
must run on an older host too checks for each.

A plugin that cannot run here is skipped — the rest load — and said so: `plugins ls`
shows `incompatible: built for host API 1, host provides 4` (or `incompatible: needs
flowtty ^1.1.0, host has 1.0.0-alpha.37`) beside it — a plugin linked into
`plugins-enabled/` from a repository of its own is listed too, marked `(linked)` — the log (`L`) has a line, and
`plugins install` refuses it — an archive before anything is unpacked into place. A
plugin that is a single file has no manifest, so it reads as host API 1 with no
flowtty range; a plugin is a directory with a `manifest.json`.

## Shipping it

- **No dependencies** — the sources ship as they are.
- **With dependencies** — the plugin needs a `build` script that bundles them into
  `package.json`'s `main`, with `react` and `@flowtty/*` left external (the host
  provides them). A published plugin ships no `node_modules`; the compiled host binary
  cannot import a package from disk.
- `files` in `package.json` names what ships (the build, the manifest, README,
  LICENSE) when the plugin's directory holds more than the plugin — a client package
  it is built from, say.
- `bun run plugin:publish` packs a plugin and uploads it to the configured registry;
  `plugins install <name>` installs one from there.
- Without a registry, the packed archive travels as a file — attached to a release,
  handed over: `plugins install ./notes-0.1.0.tar.gz` (or its https URL) unpacks and
  enables it, and installing a newer archive updates it. The archive must hold one
  top-level `<name>/` whose `manifest.json` names the same plugin, and no links.
- **What a plugin's version means.** A bundled plugin (`plugins-available/`) ships
  with the host from the same repo and release, so it carries the host's own version
  — `manifest.json` and `package.json` both, kept equal by a test. A plugin kept in
  a repository of its own versions itself. Either way, an installed archive is named
  and stamped with the version its `manifest.json` names — `bun run plugin:publish
  <name>` (no version argument of its own) always reads it from there — and
  `plugins ls` shows the version actually on disk, read fresh from the installed
  plugin's own manifest.

A plugin kept in a repository of its own links the host's packages into its own
`node_modules` for its tests (one React, never two), and must not leave a `dist/`
from a local build lying around: the host loads a plugin by `main` first, so a stale
build is what the tests would get. [AGENTS.md](../AGENTS.md) has the full set of rules
the host keeps, plugin contract included.

## License

Plug-ins that implement this contract are loaded by the host as separate works and
may be licensed under any terms — see the plug-in exception in the
[README](../README.md#license).
