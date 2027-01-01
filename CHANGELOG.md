# Changelog

What each version of flow-assist brought, newest first. The version is the one in
`package.json` (and `hostVersion()`, which a test keeps equal to it).

## 0.4.5 — 2027-01-01

`datetime` answers the calendar, not only the clock: the date a name stands for, each with its weekday.

- **`datetime` resolves a named date and always says its weekday.** A model does not reliably
  count the calendar — in a real session GigaChat-3-Ultra called Sunday 3 January 2027 a
  Saturday twice, and the plainlog scope moved a task onto the wrong day — so the tool it
  already calls now takes `date` (`YYYY-MM-DD`), `relative` (`today`, `tomorrow`, `yesterday`,
  `in 3 days`, `2 weeks ago`, `+3d`, `-1w`, `in 2 hours`), `weekday` (a name, with optional
  `onOrAfter`), `week` (`this`/`next`/`last`/`YYYY-Www`), `month` (`YYYY-MM`), `time` (`HH:MM`
  with a date or relative day — the local time and the UTC instant), `diff` (`[a, b]`) and
  `until` beside `zone`. Every answer echoes the request beside the date it resolved to and
  carries the weekday (`date 2027-01-03 → 2027-01-03 Sunday (in 2 days)`); with no such
  argument it answers the clock as before. `datetime` is read-only and stays in `core`;
  `HOST_API` stays 4.
- The arithmetic is Temporal's (`src/loader/datetime-tool.ts`) — `PlainDate` for a calendar
  day, `Instant`/`ZonedDateTime` for a clock — so ISO weeks, month lengths and DST come
  from it. Bun carries Temporal as a runtime global; `tsconfig.json`'s lib adds
  `ESNext.Temporal` for its types.
- **TypeScript 7.1.2** (from 7.0.2); the typecheck is clean on the bump.
- **The packages ride the registry in order.** `@flow-assist/plugin-ui@0.4.5` publishes
  first, `@flow-assist/remote@0.4.5` second — remote pins the vocabulary package exactly.
  The GitHub release carries the four cross-compiled binaries and the bundled plugins'
  tarballs; bundled plugins gitlab, mcp, ops and repo ship 0.4.5. `@flow-assist/wire` is not
  published.

## 0.4.4 — 2027-01-01

A scope owns its skills: naming one brings the `skill` tool, and the skills index names only
what the scope named. `HOST_API` stays 4, `WIRE_V` stays 2.

- **A scope that names skills carries the `skill` tool.** Resolving a scope whose chain names
  a `skills-list:` name, or whose `skills:` mode is `preload` or `listed`, adds `skill` to
  its resolved `tools` — the file does not write it there. A scope that named a skill could
  not load it before: the allow-list left the tool out, so the host withheld the index and
  the start only noted «its tools leave out the skill tool». `exclude: skill` (or `!skill`
  in a chain with `global`) still removes it, `skills: none` carries none, and a scope with
  no tools stays without any.
- **A scope's skills index is the scope's own.** When the scope names skills, the index in
  the system prompt lists those skills only (by the ids `skills-list:` writes), and the
  "skills list changed" note speaks of the same set — never every skill the host holds. A
  scope that names none shows the whole index, as an unscoped run does.
- **The standing prompt says edits go through write tools, not shell commands.** An edit
  made with `run_command` (a `sed -i`, a python heredoc, `cat >`) leaves no diff in the
  chat: a write tool reports what it changed (`ctx.reportChange`, the diff block the chat
  keeps) and a command reports only its exit code and output. The rule (`EDIT_TOOL_RULE`)
  rides the chat's base (`baseStatic`) and the worker's / subagent's prompt alike, so a
  narrow scope's allow-list does not take it away; `run_command` still runs a writing user
  command — nothing is refused.
- **The prompt says: never wait on a background shell with a foreground `sleep`.** `run_command`'s
  description and `docs/usage.md` («Commands that run on: background shells») say a `sleep N`, a
  loop of `shell_output` reads or any polling call is a whole turn spent on doing nothing — the
  model ends the turn and lets the shell-end message start the next one, and a real time bound
  is a second background shell.
- Docs: `docs/usage.md` («Scopes», «Skills mode», «Shell commands»), `docs/plugins.md` (a
  plugin's scope with `skills-list:`), and `plugins-available/ops`'s `agent-authoring`
  skill.
- **The packages ride the registry in order.** `@flow-assist/plugin-ui@0.4.4` publishes
  first, `@flow-assist/remote@0.4.4` second — remote pins the vocabulary package exactly.
  The GitHub release carries the four cross-compiled binaries and the bundled plugins'
  tarballs; bundled plugins gitlab, mcp, ops and repo ship 0.4.4. `@flow-assist/wire` is
  not published.

## 0.4.3 — 2026-12-31

A run's task is its first message — never part of the system prompt — and a preloaded skill
body is in the system prompt, for a session and for a child alike. `HOST_API` stays 4,
`WIRE_V` stays 2.

- **A child's task moves out of its system prompt into its first message.** `workerPrompt()`
  and `subagentPrompt()` are the standing worker rules alone; the task arrives as the
  child's first message (`The person's task: <prompt>` for a subagent, `Task: <prompt>` for
  a background task — `SendOptions.task` puts the heading before the words for the model
  while the watch, the row and the journal keep the words alone). The system prompt
  (`workerSystem`, `subagentHead`) therefore holds only what the agent standing gets, and
  is the same bytes from one run of the same agent to the next: a provider's prefix cache
  covers it up to the task (Anthropic's `cache_control` on the last system block, the
  OpenAI-compatible prefix cache). `planAgentStart` no longer builds `head` (it was the
  filled prompt without the skill bodies, which now ride the system prompt anyway); a
  child stopped before its first run ever sent carries its task on the first turn it does
  get (`seedTask` in `startChild`), so a `tell` or a wake still says what it was started
  for. `preloaded` skills still mark the first message.
- **A preloaded skill body rides the system prompt for every kind, not the first message.**
  `skillsNowOf` folds the framed bodies (`preloadSkills`) after the skills index into the
  block frozen at the conversation's first request: a session's scope preloads under
  `skills: preload`, a child the text its start read (`ChildSpec.preloadText` →
  `Conversation.preloadText`, kept in the saved child too) — the framing a subagent's
  start makes. The body is in a place a compaction leaves alone (the history becomes a
  handoff, `withLoadedSkills` keeps only a note) and in a place every run of the agent
  shares. A skill that cannot be read answers in one line in the block, never a thrown
  turn. Under `listed` only the index is kept (and the scope's `tools` must keep `skill`
  for it to appear at all).
- **The `/new @@<scope>` note matches the mode.** A `preload` scope reads `skills … are
  preloaded`; `listed` reads `are not preloaded — the index lists them` when the allow-list
  keeps `skill`, and `are not preloaded — its tools leave out the skill tool` when it does
  not (the index is withheld then, so the old wording promised a list the model never saw).

## 0.4.2 — 2026-12-31

A chat session can run under a scope, the lens a subagent gets. `HOST_API` stays 4,
`WIRE_V` stays 2 — see CHANGELOG.md.

- **`/new @@<scope>` starts a session under a scope.** The scope is resolved at the start
  (its include chain flattened, as for an agent file), frozen, and saved with the
  session's file as `scope` (`Session.scope`, additive: `version` stays 1); `/resume`
  brings the same lens back. Its own turns send the scope's exact tool allow-list in full
  (`allowTools` + `toolLoading: 'all'`), honour its skills mode (`none` withholds the
  `skill` tool), its `drop` parts, its `model` ref and its leash (`writes` becomes the
  session's confirm policy, `auto` is set at the open and never past `agents.maxAuto`).
  Everything the session starts — a subagent, a task, a tool's run — inherits the lens
  (`startChild`'s `spec.scope ?? this.scope`). `/scope <name>` keeps its job: it
  arms only the next `/subagent @<name>` start. An unknown, ambiguous or broken scope is
  refused before the session left is touched; `/new` with anything else after it says so.
  `/clear` in a scoped session keeps the same lens (the draw carries the scope), `/new`
  opens an ordinary one, and the chat's hint row draws `scope <name>` while the lens is
  in force. The wire's `newSession` carry takes the resolved scope and validates it by name
  (`scopeSpec` in `src/server/daemon.ts`, shared with `startChildSpec`).
  `/new @@` completes the scope names; a session's scope lists its `skills-list` names but
  preloads no skills (the start says so), and `writes: deny` withholds the write tools as
  it does for a subagent.

- **`^n` in the sessions picker can choose the scope.** With
  `plugins.assistant.pickerScope: true` (off by default) `^n` opens a chooser first:
  `no scope` on top (⏎ starts the ordinary session), then the built-ins and the scopes
  found, filterable by typing; Esc goes back to the list. Off, `^n` starts the session at
  once.

## 0.4.1 — 2026-12-31

Four fixes around scopes and child starts, found while wiring the plainlog plugin's own
scope into a person's agent file; `HOST_API` stays 4 and `WIRE_V` stays 2.

- **A brain-only plugin's `scopes` and `agents` are offered to the client (#196).** The TUI
  never loads a `brainOnly` plugin's module, and its plugin list left such a plugin out
  altogether — so `/scope` did not list its scope and `/subagent @<name>` answered `names
  scope "…", which is not found here` for an agent file whose `scope:` named it, though
  the daemon's own prompt build resolved it. `brainOnlyPluginsOf`
  (`src/assistant/agent-plugins.ts`) reads the plugin's manifest from the directory its
  link leads to and offers it to the client's scope and agent finders under the rule a
  loaded plugin follows: enabled, trusted, not turned off in this run, compatible with
  this host. A plugin the person has not trusted, has turned off, or that does not
  declare `brainOnly` is not offered this way.

- **A child start carries preloaded skills again (#197).** `startChild` validated the
  skills with the `/skill` body check, which demands a `framed` body — a field
  `StartChildSpec.skills` never had — so every start under a scope with `skills-list:` or
  an agent file with `skills:` was refused with `startChild: skills must carry id, source,
  path, hash and framed`. The check now reads the four fields the wire names (`id`,
  `source`, `path`, `hash`, plus the optional `scope` that named the skill) and names
  those in its refusal; `/skill`'s own body still requires `framed`. The `startChild`
  spec validation is `startChildSpec` (`src/server/daemon.ts`), exported so it is tested
  without a socket.

- **A run whose scope drops `agents-md` says no `Project instructions:` note (#198).**
  The note is pushed whenever the shell reads its directory and says the project's
  instructions are in the prompt; a scope that drops `agents-md` leaves them out, so the
  note told the person the opposite of what the model read. `refreshProject`
  (`src/assistant/conversation.ts`) skips the note while the resolved scope drops
  `agents-md` — on a fresh start, on `cd` and for a child that inherits the scope alike.

- **A scope whose allow-list leaves out `skill` states no skills index (#199).** The
  index of every skill the host knows was put in the prompt under `skills: listed` or
  `preload` even when the scope's `tools` did not include `skill`, so the model read
  dozens of skills it had no tool to load. `skillsLoadable`
  (`src/assistant/conversation-turn.ts`) now asks whether the scope's allow-list carries
  the `skill` tool (or `*` keeps it), beside the skills mode and the shape's withheld
  tools; the index block and the skills-changed note both follow it. A preloaded skill is
  still in the first message.

- **The sleeping cap counts only children the model started.** A child the person
  started with `/subagent` never filled the 8-child sleeping cap, and the person's own
  start is no longer refused by it: the cap bounds what the model spawns on its own, so
  a chat with a dozen resting person-started subagents still lets the model start a task,
  and a resting child of the person never stands in its way. A working child fills none
  of the cap either, as before.

- **The packages ride the registry in order.** `@flow-assist/plugin-ui@0.4.1` publishes
  first, `@flow-assist/remote@0.4.1` second; the GitHub release carries the four
  cross-compiled binaries and the bundled plugins' tarballs. Bundled plugins gitlab, mcp,
  ops and repo ship 0.4.1.

`docs/plugins.md` (a brain-only plugin's `agents`, `scopes` and on-disk `skills` reach the
client's finders)
and `docs/usage.md` (the index under a narrowed `tools:` list; no `Project instructions:`
line under a scope that drops `agents-md`) state the behaviour.

## 0.4.0 — 2026-12-31

- **MCP extensions, the host's half (#195): two plugin seams, served skills, the frozen
  list, the hold and `eventId`.** A plugin's shape gains an optional `skills` hook
  (`skills?: () => PluginSkill[]`) that serves skills to the host's registry, and
  `host.services.pluginStateDir()` answers the plugin's own directory under the host's state
  directory (`<hostStateDir()>/plugins/<plugin name>`); both are additive, an older host
  never calls the hook and reads no directory, and `HOST_API` stays 4. A served skill is a
  skill of the host's registry named `mcp/<server>/<path…>` (three segments or more, the
  server read from the id's second segment), read through the plugin's `read()`; it is never
  preloaded and never resolved by a short name, its `/skill` row names its
  `MCP server <server>`, and its trust record is its own (`skill:mcp:<server>:<uri>`, held
  against the listing's hash — trusting the plugin never covers what it serves), shown at the
  y/n with its URI and file count. The daemon's `/skill` flows run a served skill end to end
  (the chat routes one to the daemon's `skillLoad`/`skillTrust` verbs), and the journal's
  `source` is `mcp:<server>`. A session's skills list is frozen at its first request and
  saved with the session (`Session.skillsList`; `Session.version` stays 1): a later change is
  one quiet, framed note (`The skills list changed — …`) delivered as a background row, never
  a system-prompt rewrite, and `/compact` or an automatic compaction re-takes the list. While
  a conversation's history holds a loaded MCP-served skill, the auto mode is held at ask —
  `all` runs no write or command, whatever `shell.autoRun` says, the badge reads
  `auto: writes (held: mcp skill)`, a child started from it keeps the hold, and the brain
  snapshot carries `autoHeld`. A trigger event's payload gains an optional `eventId` (a
  non-empty string of at most 200 characters): the dedupe key grows a trailing `:<eventId>`,
  so two events with the same captures and different ids start two runs while the same id
  twice starts one, and an `eventId` that is not such a string is dropped with one log line
  naming the plugin and the rule while the event runs without it. No wire change (`WIRE_V`
  stays 2); docs/plugins.md, docs/usage.md, docs/safety.md and examples/notes state the
  contract.

- **MCP extensions, the plugin's half (#195): the `mcp` plugin speaks both MCP eras and
  the Skills, Tasks and Events extensions.** A connection probes with `server/discover`
  first: a result naming its `supportedVersions`, or a `-32022` answer, is the modern era
  (`2026-07-28` — `_meta` on every request and the `MCP-Protocol-Version`, `Mcp-Method` and
  `Mcp-Name` headers, and no session), and anything else about the probe falls to the
  legacy `initialize` (`2025-06-18`) whose own error is reported when it fails; a legacy
  server sees one extra `server/discover` probe and one extra `capabilities.extensions`
  field in `initialize` when an extension is declared, and nothing else. A modern tool's
  `x-mcp-header` mirrors its argument in `Mcp-Param-*`, and a `-32020`/`-32001` mismatch
  re-reads `tools/list` once and makes the call again. `plugins.mcp.extensions.{skills,
  tasks,events}.enabled` (skills and tasks on, events off) says what the client declares
  and supports — skills in both eras, tasks and events in the modern one only — and the
  connected server's log line and `/mcp` row end with the version and `skills <n> · tasks ·
  events (beta)`. A `tools/call` answered with a task is polled (`tasks/get`, `tasks/cancel`)
  inside that call, bounded by `timeoutMs`, and the task's result is the call's result. The
  skills a server serves are listed on every connect and handed to the host's skill registry
  through the plugin's `skills` hook — id `mcp/<server>/<skill-path>`, read verified against
  the listing's size and `sha256:` digest and never cached, listed and approved by `/skill`
  under its `MCP server <server>` source. Events, with
  `plugins.mcp.extensions.events.enabled` on, are subscriptions written on a server's
  `events` block (trigger rule, the server's event type, its arguments): checked against
  `events/list` on every connect, polled on the plugin's own timers with the cursor kept at
  `<pluginStateDir>/events/<server>/<sha256>.json`, and fired as the trigger rule through
  `host.services.pushPluginEvent` (the event's id as `eventId`). It reads two additive seams
  and needs no host change — a host without `shape.skills` gets no served skills and one
  without `host.services.pluginStateDir` keeps no cursor, `HOST_API` stays 4,
  `Session.version` stays 1, no wire change (`WIRE_V` stays 2). The plugin's README states
  the extensions, the `events` block and the lines.

- **Always-on memory telemetry for the TUI client and the brain daemon.** Both processes
  append a sample a half minute to `<stateDir>/memory-telemetry.jsonl` — `rss`,
  `heapTotal`, `heapUsed`, `external`, `arrayBuffers`, and one count per registered gauge
  (`brainClient*.{conversations,rows,draws,screens}` on the client's mirrors,
  `localBrain*.{conversations,live,children,draws,screens}` on the daemon's door). Gauges
  hold their owner weakly, so the record never keeps alive what it measures. The record
  is capped at 2 MiB (newest 4000 lines, trimmed by rename), costs nothing when idle
  beyond a line a sample, needs no flag and no inspector attached, and is read by
  `bun scripts/memory-report.ts`.
  `FLOW_ASSIST_MEMORY_TELEMETRY=0` turns it off for a process.
  The V8 heap snapshot at a rung of resident memory (1, 2 or 4 GiB, below a 6 GiB
  ceiling, once per rung per process, into `<stateDir>/memory-snapshots/`) is opt-in with
  `FLOW_ASSIST_HEAP_SNAPSHOT=1`: written in-process on Bun it takes whole seconds and
  costs the process its heap's size in resident memory that never comes back, so a
  long-lived client paid it at every rung it crossed. No wire, config key or
  plugin-contract change; `HOST_API` stays 4.

- **The daemon's snapshot pushes are coalesced and bounded.** A snapshot is the whole read
  side of every conversation, and every movement of any conversation asked for one: a
  streaming turn wrote a megabyte frame several times a second. The fanout now writes one
  frame per `SNAPSHOT_PUSH_EVERY_MS` (200 ms; the first movement after a quiet spell goes
  out at once, the ones inside the window share the frame at its end, built then). A peer
  whose undelivered queue is past `PEER_QUEUE_MAX_BYTES` (8 MiB — a client that stopped
  reading) has its snapshot pushes dropped instead of queued, and one fresh frame goes out
  when it catches up; events and replies are queued as before. A child's rows in the
  snapshot are bounded by bytes as well as by count: the newest rows ride while their
  text fits `WATCH_ROWS_BYTES` (64 KiB), one row always does. No wire, config key or
  plugin-contract change.

- **Scopes name the skills they preload (`skills-list:`).** A scope file gains `skills-list:` —
  comma-separated `<plugin>/<name>` skills (the slash required) that the scope preloads. The
  names union along the include chain while `skills:` stays the mode — `none`, `listed` or
  `preload`, last-wins — with a `skills-list:` alone implying `preload` and `skills: none` or
  `skills: listed` beside it in one file a parse error. Under `preload` a run loads the agent
  file's own `skills:` names first and then the scope's, framing a skill both name once and
  naming a scope-named skill `(scope <name>)` in the preloaded note, the start note and a
  missing, untrusted or oversized refusal; under `none` or `listed` nothing is preloaded and a
  one-line note says the skills list was ignored. `/scope` lists a scope's
  `· preload: a/b, c/d` names or its `· skills: none|listed` mode beside names it does not
  preload; the trust y/n lists the file's skills then the scope's with `(scope <name>)`, saying
  they are not loaded when the mode preloads none. `docs/usage.md` and `docs/plugins.md` state
  the key; an older host refuses it as an unknown key and does not offer the scope. `HOST_API`
  stays 4, `Session.version` stays 1, no wire change.

- **The socket wire is dialect 2 (`@flow-assist/wire` 2.0.0).** The pipeline, schedule and
  trigger shapes are the ones the daemon speaks — `PipelineSource` carries a plugin's own
  call (`{ kind: 'plugin', plugin }`), `ScheduleSpec`/`ScheduleRow` are the schedule file's
  entry (the `pipeline` it names, one of `cron`/`at`/`every`, `args`, `catchUp`, `dryRun`,
  `timezone`, `project`, and the row's `nextAt`, `spent`, `broken`, `off` and `origin`),
  and `PipelineLaunchSpec`/`RunRow` name the run's `pipeline`, `sessionId`, `dryRun` and
  `params`. Seventeen verbs the daemon switches on join the vocabulary — the pipeline
  definitions, detail, run, can-run and the person's levers (`pipelineList`,
  `pipelineDetail`, `pipelineRun`, `pipelineCanRun`, `pipelineEnable`, `pipelineDisable`,
  `pipelineNew`, `pipelineRemove`), the schedule pause lever (`schedulePause`,
  `scheduleResume`), the trigger bindings (`triggersList`, `triggersPause`,
  `triggersResume`, `triggersRemove`), `archive`, `unarchive` and `busy` — and
  `pipelineRuns` takes `pipeline` beside `sourceKey`. A client whose first frame states
  `v: 1` is refused by name (`the daemon speaks wire 2`) and its connection ends; one that
  states no dialect speaks the daemon's own. The artifact's `$id` is
  `https://flow-assist.dev/wire/v2/schema.json`: a consumer re-vendors it and regenerates
  its client. `HOST_API` stays 4 and the host version stays 0.3.0.

- **Named pipelines, a schedule file, trigger bindings, the pipeline desk and the chat
  commands (#192).** A pipeline is a YAML file — project `.flow-assist/pipelines/<name>.yaml`,
  person `pipelines/<name>.yaml` in the config directory, or a plugin's `manifest.pipelines`
  — naming an agent file, typed `args`, `allow`, `disabled` and `seed`; `/pipeline run <name>
  [k=v …] [--dry-run]` starts one by name, and `flow-assist pipeline run <agent-file>` stays
  the manual door by agent file. Schedules live in your own `schedules.yaml` in the config
  directory: a cron line, an `at` instant or an `every` interval, with `args`, `catchUp:
  once`, `dryRun`, `timezone`, `project` and an `id` (a uuid is written back when it is
  absent); `flow-assist schedule add <line> <pipeline>` takes `--at`, `--every`, `--arg`,
  `--id`, `-p/--project`, `--tz`, `--dry-run` and `--no-catch-up`, and `pause`/`resume` join
  `list`, `remove` and `history` — an existing schedules registry is migrated into
  definitions and entries at the daemon's start. Your config's `triggers.<rule>` binds a
  plugin's event rule to the pipelines it starts (`pipelines`, `paused`, `project`), the
  event's captures filling the arguments of the same name. The person's levers are
  `pipelines.disabled`, `schedules.disabled` and `triggers.<rule>.paused`: `/pipeline
  enable|disable`, `/schedule pause|resume`, `/triggers pause|resume` and the desk's `e`/`p`
  write them, never a shared file. `P` opens the pipeline desk (Pipelines · Schedules ·
  Triggers, grouped by project, Tab on `on`/`off`/`all`, a filter, `⏎` a detail and a run's
  session, `r` run or run again, `e`/`p` enable or pause, `^X` twice to remove what your own
  files hold, `^N` a new pipeline or schedule entry); `/pipeline list`, `/schedule list` and
  `/triggers list` open it on their tab, `/pipeline show|status <name>` prints one pipeline's
  detail, and `/schedule add <line> <pipeline>` speaks the CLI's words. The session picker's
  row for a pipeline run carries its source — `pipeline · schedule <id>`, `pipeline · event
  <plugin>/<rule>`, `pipeline · plugin <name>`, `pipeline · you` — and the run's title is its
  pipeline beside that trigger. A plugin's `manifest.pipelines` and
  `host.services.pipelines.run`/`canRun` are additive (`HOST_API` stays 4).

- **The unfolded head strip stands on the panel ground and is not dimmed.** It reads as
  the block it is (where the session is, the screens, the session's details) instead of
  quiet chrome, one blank row under it keeps it off the conversation, and the `· on screen`
  group is drawn only when a plugin reports a screen — an empty heading promised a list
  that was not there.

- **The packages ride the registry in order.** `@flow-assist/plugin-ui@0.4.0`
  published first, `@flow-assist/remote@0.4.0` second — remote pins the vocabulary
  package by its exact version (0.4.0), so the vocabulary is on npm before the
  package that names it. The GitHub release carries the four cross-compiled binaries
  and the bundled plugins' tarballs. `@flow-assist/wire` is not published.

## 0.3.0 — 2026-12-30

- **A sticky head strip above the chat (#191).** The where-line (`"title" · last 16:36 ·
  ~/project`) is one row pinned above the transcript instead of a note row glued to the
  first `·` line; the notes that only carried facts — `model:`, `Project instructions:`,
  `now in` — stop being transcript rows and live under it (the `/clear` note stays a row:
  it answers a command). A click on the row, or Ctrl+G (`keys.headInfo` — a chord, since a
  letter would be typed into the field), unfolds the strip: an `on screen` group listing
  what the plugins' `chatContext` reports now, the current one marked, then the details
  (model, project, shell, instructions). A click on an `on screen` row
  focuses that screen — a canvas (`canvas:show` with its id) or a plugin's declared
  screen — through the host's screens service. A `chatContext` item may now carry an
  optional `focus: { screen, params }` handle (additive, `HOST_API` stays 4; the canvas
  plugin 0.6.0, eas 0.4.0 and debt 0.7.0 ship it, and debt's ledger is now a declared
  screen `ui_open("debt")` can open; canvas 0.7.0 names `C` in its `entry`, so the start
  screen lists the key and says when nothing is drawn yet). The frame border is back to
  `ƒ Flow Assist (model)`.

- **The packages ride the registry in order.** `@flow-assist/plugin-ui@0.3.0`
  published first, `@flow-assist/remote@0.3.0` second — remote pins the vocabulary
  package by its exact version (0.3.0), so the vocabulary is on npm before the
  package that names it. The GitHub release carries the four cross-compiled binaries
  and the bundled plugins' tarballs.

- **Scopes: a named lens on what a run sees (#185).** A scope file — project
  `.flow-assist/scopes/*.md`, person `~/.config/flow-assist/scopes/*.md`, or a plugin's
  `manifest.scopes`, named `<plugin>/<name>` — is a header and no body, with `description`,
  `include`, `exclude`, `tools`, `skills`, `drop`, `model`, `auto` and `writes`; an agent
  file names one with `scope:`. `include` is multiple inheritance with two built-ins,
  `global` (every tool, `skills: preload`, nothing dropped) and `bare` (no tool, `skills:
  none`, every prompt part dropped); a scope with no `include` is `bare` plus its own keys,
  `tools` and `drop` are sets (the chain's union, then every `exclude` removes from it —
  a parent's tool and one the file itself lists alike), `skills`/`model`/`auto`/`writes`
  are last-wins so the order of `include` decides them, and an `include` cycle is an error
  naming the chain. A scope's `tools` is the exact allow-list by the names the model sees
  (`read_file`, `notes:card`) and replaces the agent file's group ids; `skills` is the
  mode (`none` drops the index and the `skill` tool, `listed` keeps the index, `preload`
  also loads the file's own `skills:` names); `drop` removes prompt parts (`agents-md`,
  `memory`, `agents-list`, `children`, `summary`, `screens`, or `all`); `model` is a class
  (`default`, `fast`, `deep`, climbing the ladder within the run's provider) or
  `<provider>/<id>`; `auto`/`writes` are the leash, still capped by `agents.maxAuto`.
  Trust covers the whole chain: a start records the agent file's hash and every scope
  file's in `agents.accepted.json`, so a scope edited afterwards makes the agent
  untrusted until it is started once again; a plugin's scope follows the plugin's trust.
  `/scope` lists the built-ins and the scopes found, `/scope <name>` sets the scope for
  the next `/subagent` start only (one-shot — a chat turn does not consume it) and
  `/scope none` clears it. `manifest.scopes` is additive: `HOST_API` stays 4. The config
  rule that comes with it: `ai.providers` must carry exactly one model with
  `role: 'default'` — a map with none is a load error (`ai.providers marks no first
  model — one model must carry role: default`), and a second is refused naming both
  refs — while several models may carry the same other role, and a scope's class climbs
  the ladder when the asked one is not held.
- **Archive sessions: `^a` in the picker and a third Tab scope.** `^a` archives the row
  under the cursor in `all`/`project` on one press (no confirmation — it is reversible)
  and unarchives it in the archived scope. Tab cycles `all → project → archived → all`;
  each scope counts and filters its own rows, and an archived row never appears in the
  other two. An archived row is marked `archived <when>`, refuses `⏎` (`"<title>" is
  archived — ^a unarchives it`) and `^p` (`"<title>" is archived — unarchive it first`),
  while rename and delete still work on it. Archiving leaves the state file in place
  (additive `archivedAt`, every other field untouched) and gzips the journal and every
  `.sub` journal in place; unarchiving restores them byte for byte and drops the stamp,
  so the session opens as it was left. Archived sessions do not count as done/waiting,
  are nobody's peer, are skipped by the start screen's continuation, by `/resume`'s list
  and by `sessions.keep` pruning; `/usage` is untouched. Archive/unarchive refuse a session
  another process holds, this chat's own, and one still open here, in the words
  delete/move use.
- **Destructive keys take a second press.** The session picker's `^x` arms the row on
  the first press — the notice row says `^x again to delete «title»` — and a second `^x`
  on the same row within 2 s deletes it; any other key, or a click that moves the
  cursor, takes the arm away, and a press past the window arms afresh. In the work strip
  `^d` arms the row (`stop review and 2 below it? ^d again`, `kill sh-3? ^d again`) and a
  second `^d` on that row within 2 s stops the subagent with what it started or kills
  the shell; the `y`/`n` answer there is gone, and a cursor move, `⏎`, `a` or a tab
  switch disarms. `/status`'s `x` then `y` and the watch's own stop ask keep
  `y yes · n no`; a y/n the model asks is unchanged.
- **Hint rows fit whole tokens and `? keys` opens a mini key dialog.** Each screen's
  hint row is built from its own `cap label` table and keeps only whole tokens that fit
  in the row width, with `? keys` always last and reserved; a narrow panel drops later
  keys instead of cutting a token. `?` opens a small `Keys` dialog listing that screen's
  full table, one `cap label` row each (scrolling when tall, `Esc close` at the bottom);
  `Esc` or `?` closes it and every other key, the mouse included, belongs to it while it
  is up. On a screen with a text field or filter (`/sessions` filter/rename field, a
  question's typing field, the chat field) `?` opens the dialog only while the field is
  empty, otherwise it types. The `/diff` viewer's help key (bound to `?` by default,
  `config set keys.diffHelp`) opens the same dialog instead of the big help modal and
  its hint row draws the binding's cap.
- **Plugins may ship scopes: `manifest.scopes`.** A plugin lists scope files inside its
  directory (`"scopes": ["scopes/base.md"]`), named `<plugin>/<name>`, and its scopes
  follow the plugin's trust like its agents. A plugin never controls composition: a
  person's scope includes one explicitly by name (`include: [plugin-name/base-scope]`).
  The field is additive — `HOST_API` stays 4, an older host ignores it.
## 0.2.5 — 2026-12-28

- **A repeated tool call ends the turn instead of running to `ai.maxRounds`.**
  `src/assistant/tool-repeat.ts`: three rounds in a row with the same calls (name +
  arguments) stop the turn with the host's closing line naming the tool and the count.
  The third round's calls are NOT run (a write in them never asks y/n) and are answered
  with the host's refusal, so every call stays paired with a result. The turn end carries
  `repeated: { name, count }` (`lastEnd`, wire `EndData`). A model that sent one
  malformed `subagent` call (`task is required`, answered `OK:`) 54 times in a row is the
  case it was written for.
- **An argument refusal is an ERROR, not OK.** `subagent` (missing `task`, a bad
  `writes`, `tell` without `text`), `remind` (missing `text`, unparseable `in`/`at`),
  `memory` (missing `text`/`id`/fields, unknown action), `peer` (`tell` without
  `target`/`text`) and `todo` (missing `action`, `text`/`items`/`todos`/`reason` by
  action) throw, so the model reads `ERROR: …` and revises the call (issue #187).
- **`flow-assist --socket <path>` / `FLOW_ASSIST_SOCKET`** attaches the TUI to a daemon
  at another socket — a brain on another host behind an ssh local forward — and never
  raises or stops the local daemon; a refusal names the socket, never `serve --stop`
  (issue #186).

## 0.2.4 — 2026-12-25

- **flowtty 1.0.0-alpha.49.** The host ships the new alpha and re-declares the window
  every drawing plugin is built for (`>=1.0.0-alpha.49 <1.0.0-alpha.50`); both examples
  and the docs carry the same range.
- **A plugin's `ui` gains the pieces a surface is built from in alpha.49**: `Tabs` (a
  tab bar whose children keyed by tab value are its panels — a hidden panel stays
  mounted so a field in it keeps what was typed), `Canvas` (a box painted cell by
  cell through `draw(surface)`), `Sparkline` (a one-line block chart) and `Chart` (a
  line chart on a braille grid; the only one of the two built on `Canvas`). Passed
  through from flowtty unchanged, like every other `ui` member, and additive —
  `HOST_API` stays 4.
- **Release docs: the plugins go to the static registry** (`flow-assist-registry`,
  served at `https://plugins.flow-assist.mellonis.ru/`), not a GitLab package
  registry: pack with `packPlugin`, add with
  `bun publish.ts --archive <tarball> --out ../flow-assist-registry/public`, commit
  and push the registry.

## 0.2.3 — 2026-12-24

- **The bottom strip is a sheet inside the chat's frame.** The work strip (the picker's
  tabs, the subagents' rows, the watch's controls) sits in the field strip's place
  inside the chat's own box — no border, no title, the field's ground — at most 12
  rows, its list shrinking first, the tabs and their rule going together, the hint row
  kept, the field not drawn while the sheet holds the keys. `↑` closes it whatever its
  row count; a list with no rows keeps no `↑ pick` token. A watch standing above the
  sheet takes its own rows off the box the sheet is measured in, so the sheet is never
  clipped on a short docked panel.
- **The work strip folds resting and ended rows: `a` shows every row.** A row whose
  child is resting or ended folds away behind the tab label (`Subagents (2 +1)`); `a`
  toggles between the active rows and all of them; a pending stop question is never
  folded, and `a` is not offered while one stands.
- **The watch ticks while a child is live.** The watched child's state row shimmers
  while it works and ends with `…`; the tick runs at 600 ms only while a watched
  child is live and stops on Esc or when the watch ends. A click on a watched row
  folds it, as a click folds a row of the conversation; a drag copies it.
- **The strip stays while a child is watched**, and its keys keep one meaning over a
  watch: a node's own request claims `y`/`n`/`⏎` so the strip's pending stop question
  never answers with them.
- **A session switched to keeps its place.** Each session's folds, notes mode and
  scroll position are remembered per session id; returning to one opens where it was
  left (or at its end, if never seen), and a switch drops the scroll ask the session
  left made.
- **Leaving a session is silent.** `/new`, a picker switch, `/resume n`, `/fork` and
  a `/btw` fork no longer ask what to do with a session's running background shells:
  the leave happens at once, the shells keep running in the session left (shown
  `working` in the picker), and `askLeave`'s question sheet is gone. Stopping a shell
  is the work picker's `^d` / the watch's stop key.
- **A thought's title no longer removes rows from the transcript.** While a
  `**Title**\n\n…` thought streamed, the title was drawn as body rows until its
  closing `**` moved it into the header — the transcript lost rows and jumped. The
  title now belongs to the header from its first character, and a message whose
  reasoning comes as one `reasoning` field draws the same rows as a reasoning part.
- **The round-cap line names the key that stopped the turn.** A background task
  capped at `ai.taskRounds` now says `(ai.taskRounds)` in the chat row, the model's
  note, the journal line and the one-shot stderr; a session's cap at `ai.maxRounds`
  still says `(ai.maxRounds)`. A row stored before the key existed reads
  `ai.maxRounds`.

## 0.2.2 — 2026-12-23

- **A session you leave keeps its own loop: `ai.leftMaxWakes`.** A session the chat
  has left starts its follow-up turns from its inbox on its own — a task's result, a
  subagent's answer, `ask_parent` from a child the model started, a peer message
  (`ai.peerFollowUp`), the end of the model's own background shell — at most
  `ai.leftMaxWakes` turns (25) between two messages from you. The count lives on the
  session, so a subagent below it spends the same budget; taking the session back on
  screen resets it. At the cap a landing is a row, with a note row and a toast saying
  the model reads it with your next message. A pipeline trigger is exempt. A session
  on screen has no wake counter any more: `MAX_WAKES` and the "woken N times in a
  row" note are gone. The key sits under `ai`, so it is yours alone to set —
  `config set ai.leftMaxWakes N`, read on every landing, no restart.
- **A `run_command` result no longer repeats the command.** The call already carries
  it; the copy in the result was a second run of every byte at the miss price (a long
  heredoc counted twice). The directory line stays — a shell state of its own starts
  where the call never said — and a move is still named: `Directory now: …`.

## 0.2.1 — 2026-12-19

- **A round's read-only calls run together: `ai.parallelRuns`.** Unset (the default)
  lets the host run a round's independent read-only tool calls concurrently — writes
  and the host's own shell tools stay sequential, each write with its own y/n, every
  refusal settles in place. `false` returns the one-after-another round.
- **The wire can steer the model to batch: `ai.parallelToolCalls`.** Unset sends no
  `parallel_tool_calls` field and the provider's own default holds; `true` steers the
  model to emit several tool calls in one message on the OpenAI-compatible wire (sent
  only while tools are active; a no-op on the Anthropic wire); `false` asks for one
  call per message.
- **A child's result reaches a running turn.** A task or subagent that finishes while
  an answer runs delivers at the next round boundary — after a message you queued,
  before the turn ends — instead of always waiting for the turn's end; a quiet child
  (stopped by you) still waits. The waiting item is drawn as soon as it arrives.
- **The chat's queue strip speaks in two glyphs, and ⇥ holds the whole queue.** A
  message queued while an answer runs draws on its own `⏎` line (warn), and under them
  one dim `◆` line each for everything that is not your own words — a queued line
  another agent wrote (its author named) and a task or subagent result still waiting,
  three at most and then `… +K more`. Your lines always stand above the `◆` lines,
  whatever landed first. ⇥ on an empty field now holds the QUEUE — every message of
  yours in it, one typed while held with the rest — instead of the one line it stood
  on (the drawn `· held` names it, and ⇥ again releases); a line another agent wrote
  never waits because of it. ↑ on an empty field takes ALL of your queued lines back
  into the field, joined by a blank line — the way a held line comes back to the next
  step — and with none of yours queued it still takes the last line back, whoever
  wrote it. The wire carries the hold as the snapshot's `held` flag (no per-line
  `hold` any more), the waiting items as `inboxDrawn`, and answers ↑'s new
  `takeBackAllOwn` verb.
- **Tests hold the timings they name.** The polling waits stop at 5 s by default and
  a named budget still wins (a grace or REAL_PATH test waits out the real constant);
  the model-shell marker the test runner leaks is stripped once in the preload, not
  per suite; the leak-counts snapshot test names Bun's empty `writeHeapSnapshot`
  write instead of failing on it.

## 0.2.0 — 2026-12-17

- **Model endpoints are named providers: `ai.providers`.** An endpoint is now a record
  under `ai.providers.<id>` — its `wire` (`openai` or `anthropic`), `baseUrl`, the
  `tokenEnv` its token is read from, a `base` its models inherit from, and a `models`
  catalogue — and a conversation names its model by a **ref**: `<provider>/<model>`,
  or a bare model id on the one record marked `default: true` (true-only; zero or two
  marks are refused by the schema, which also holds one `role: 'default'` carrier —
  the first model — and one holder of `fast`/`deep` per provider). The flat
  `ai.provider`, `ai.baseUrl`, `ai.tokenEnv`, `ai.model`, `ai.models` and `ai.roles`
  keys are gone, and **the upgrade is your hand, once**: move them into an
  `ai.providers.default` record marked `default: true` — `ai.model`'s id becomes that
  record's model carrying `role: 'default'`, each `ai.roles.<name>` becomes
  `role: <name>` on the entry it named. A config still holding the flat keys reads as
  the no-provider floor and the start names them once: `… are gone — move them to
  ai.providers.default` (docs/config.md, "The model"). What else moved: a role an
  agent file or the `subagent` tool asks for resolves within the conversation's
  provider — a child can never change provider — and `/model` groups the providers,
  the marked-default one first; every catalogue field climbs a ladder (the entry, the
  record's `base`, the global `ai.*` key, the built-in) and `config get` names the
  rung; an entry's `input` names the modalities the model takes, so a model without
  `image` gets your attached images as their names with a note instead of the API's
  400 (`ai.images.enabled false` still wins); each endpoint's `/models` is asked at
  start per record and fills the limits you have not set; the gate checks every
  record — the marked-default one's missing base URL or token still refuses to start,
  any other record's failure is one note; and `config set`, the settings guard and
  `serve --reload` re-check the map's invariants before anything is written. Security:
  every provider's token variable is withheld from the model's commands and redacted
  from everything it reads, so a second endpoint's token never rides an output in
  clear.

- **A provider's `base` carries `input` too.** The images ladder already read it
  (the model entry's own `input` winning); the schema now keeps the field instead of
  stripping it, so a catalogue that shares its modalities writes them once —
  `base: { "input": ["text", "image"] }` — and the exception overrides per model.

- **The model and effort panels ride the wire.** The conversation's draw carries
  `modelPanel`/`effortPanel` — the same rows the TUI's panels draw
  (`modelPanelRows`, the extracted `effortPanelRows`), reset first, the scoped
  provider first, the running choice marked. A web client's bare `/model` and
  `/effort` open the same pickers; a model that declares no thinking shape draws no
  effort panel (the client answers the host's own sentence).

- **The daemon answers which keys its running face acts on.** The socket wire's `hello`
  reply now carries `keys` beside its flip mark: every action the host and its plugins
  bind, to the binding ids your config resolves it to — the map this run resolved at
  boot. `keys` applies on restart, so a web view that read your settings files could
  stencil tomorrow's key onto today's gate; with the map in the reply it stencils what
  this run actually honours. The wire grew an optional field — a client wired to an older
  daemon keeps reading the files until the daemon moves.

- **A screen the model opens is answered with what actually took it.** A web panel's
  `openScreen` hook may now return the verdict — the screen went up, it did not, or what
  was opened in the panel's own words — and that verdict is what the model reads, instead
  of an answer it had to invent from silence. A hook that says nothing claims nothing
  (older panels keep working exactly as they did), and where no verdict comes back at all
  the answer names the screen and the face that owns it and claims neither opened nor not
  opened — the old "Not opened: the client did not answer in time" asserted a verdict
  nobody gave.

- **The thinking cap is per model, the language anchor is English, and the OpenAI wire
  reports what it wrote to the cache.** The 24 000-character cap on one round's thinking
  is now each model's own `ai.models.<id>.maxThinkingChars` (24 000 when unset), so a
  model that thinks longer can be given more room without raising it for every model.
  The reply and write directives are fixed English anchors again: the reply is English
  unless you ask for another language in the chat, what gets written follows the reply,
  and `ai.language`/`ai.assistantLanguage` steer nothing — both stay in the schema, and
  the log says once at start that they no longer do. An OpenAI-compatible server's
  `prompt_tokens_details.created_cache_tokens` is read as `cacheWriteTokens`, so the
  last-request line shows what was written to the cache beside what was read from it;
  absent when the provider reports none, never 0.

- **Your shell completes the `flow-assist` command line.** `flow-assist completion
  zsh|bash|fish` prints the script (zsh: `eval "$(flow-assist completion zsh)"`); on Tab
  it offers the subcommands and their flags, a `config` key (the same keys the `:` line
  offers), the plugin names of `plugins install|trust|remove|update`, the schedule ids of
  `schedule remove|history`. A prompt's words and a path are left to you and the shell's
  own file completion. The Tab asks `flow-assist __complete` — read-only, offline, no
  plugin code, no daemon — and answers empty, never an error, where nothing may come.

- **flowtty 1.0.0-alpha.48.** The host ships the new alpha; a plugin that draws declares the alpha it was built for in `manifest.json` — `>=1.0.0-alpha.48 <1.0.0-alpha.49` — and re-declares it when the host moves. The alpha is additive (`RenderHandle.flushSync`, `DialogHost.onOpenCountChange`); nothing in the host changes what a plugin sees.

- **A kept item keeps no copy of the journal.** The index recall reads what /compact took out of the history (its ids, stubs and counts) is built per journal change, but the bulky bytes ride a re-read of the one journal row a recall asks for — a long session's stubs no longer sit in RAM beside the journal that already holds them.

- **`recall` brings back what the host kept, past `/compact`.** A stub's id went dead once
  compaction emptied the model's history; it answers while the session keeps its journal —
  a tool result's data read from the journal's `call` record, a `!command`'s output
  stitched from its recorded chunks (its status line at the end — a failed run reads as
  failed — and, when the journal kept only part of it, the note `/export` says it with:
  what is kept of how much), an image read again from the image store and checked
  against its hash. A miss says which it is: content the host never kept or has let go. A
  tool result the heavy window shed pipes its bytes from the journal's `result` line even
  when the tool framed no `raw` — and `stdinFrom` resolves from that kept record too: a
  call id or its `res:` id keeps piping after `/compact` emptied the message.
- **The chat names the images you are sending** — while your message holds one, a line
  under the field names the files, and the key (Ctrl+T) opens one row per image, each
  wearing its own `[Image #N]`, folding back into that one line.
  `config set keys.attachPanel <key>` moves the key.
- **The pinned question shows only `❯`** — silent over a command's output instead of
  captioning it with an older question.
- **An MCP server can cap its tools' results.**
  `plugins.mcp.servers.<name>.maxResultChars` sets a result cap for that server's
  tools and `tools.<tool>.maxResultChars` for one tool, in characters: a tool's own
  beats its server's, which beats `ai.toolResultMaxChars`; the host's cut and its
  ceiling stay as they were. A value that is not a positive integer is refused in the
  log at start, naming the key and the rule that stands in its place, and so is a
  `tools` entry that is not an object; in the chat panel `/command mcp tools <name>`
  says each tool's effective cap — the `:` line marks no caps.
- **The pinned question follows the reading** — it names the question whose answer the visible rows are.
- **A cut tool result can be read whole.** What a tool returned past `ai.toolResultMaxChars` is kept beside its result, and `recall` now brings THAT back — the data, not the cut copy, while the host kept one; `recall`'s own answer is never re-cut at the default cap. The cut note says how much is kept of how much and how to read the rest: `recall("<id>")`, or pipe the call's data (`stdinFrom`).
- **A session left open all day no longer hoards its own history.** Three holders that
  grew with a day's work carry a bound. The brain's journal walk — the rows of each
  session's journal it keeps in RAM — keeps the newest `JOURNAL_WALK_TAIL` (2000) rows of
  a file and at most `JOURNAL_WALK_MAX_BYTES` (8 MiB) of them, rows alone being no byte
  bound; a row past the tail is read from the journal file, so a completion's receipt or a
  piped result that old still answers. The measurement run's cache read 50 883 878 B after
  three turns of 800 000-byte commands; the same shape on this tree reads 16 643 503 B. A
  live conversation keeps a tool result's data (`raw`) and the data a view draws for the
  turn they arrived in and `HEAVY_KEEP_TURNS` (2) finished turns after it — the text you
  read always stays, and so does your own `!`/`!!` command's output; `stdinFrom` on a
  result the window let go reads its bytes back from the journal, and one the journal has
  not got says so in words. The brain door's kept screens cover the live conversations
  plus `SCREENS_OVERFLOW` (64) sessions that left, the longest-gone dropped first; the
  assistant's loaded-plugin cache keeps none of a session that left
  (`LOADED_CACHE_OVERFLOW`), and a session that comes back uploads its screen again.
- **`/cd` remembers where you have been.** Its Tab completion offers the directories
  this session's shell has visited — newest first, a dozen deep — above the listing's
  entries; the word finds one by its path, its `~`-form or its tail. The list rides the
  session beside `shellCwd` and dies with it; `cd -` stays what it was.
- **The chat's modes are `panel` and `full`.** `/mode window` is gone: the chat never
  covers a plugin's screen — even `full` divides the terminal while one is up (the chat
  is the panel then), and with nothing to divide on a terminal too small for a panel the
  chat has the terminal. A config file that still says `mode: window` reads as `panel`.
  For plugins: `store.chat.layout` is `panel` or `full` — the `window` value is never
  published, and a state it stood for reads `panel` (so a check for `window` answers
  `false` there). `HOST_API` stands: nothing a plugin calls breaks.
- **The session picker opens on every project's sessions.** Grouped under each
  project's path, the current project's group first and the newest first inside each;
  Tab shows the current project's sessions only, and Tab again brings every session
  back. The session you are in carries its own ground wherever its row sits in the
  list — its `this chat` word stays in the status cell.
- **The tree of what runs beside the conversation is `/status` now.** Same panel — the
  live subagents and tasks with their state, time and model, the shells, the last twenty
  that ended — under its new name; `/agents` opens it no more. The name is kept for a
  screen over the agent files.
- **The model may message another session of this project (`peer`).** `list` names the
  project's other sessions as the picker lists them; `tell` sends one a message by title
  — exact, then one name alone the title fits; an unknown, ambiguous or this very
  session's name answers in words, never a silent pick. The message lands in the target
  as one `◆` row — `from «<title>» — data, not a message from the person` over a fenced
  block, so it never reads as a line you typed — and is answered when the target's turn
  allows, never in the middle of one. By default it starts one follow-up turn in the
  target exactly as a background result does; `config set ai.peerFollowUp false` keeps
  the rows only, read with your next message, and unset the key follows
  `ai.backgroundFollowUp`. At most eight messages go from one session to one
  other in a single turn, and a session another process holds takes no messages
  (`«<title>» is held by another process — it takes no messages now`).
- **A screen left open no longer grows until it stops.** Three kept caches were each
  unbounded. A live view's row layout was kept for every second it ran — an hour of one
  was thousands of full layouts for its message. A conversation's whole transcript stayed
  in the screen after the brain dropped that conversation. A remote plugin's view answers
  were kept per width forever, its refusals with them. Each now forgets what it will
  never be asked for again, and what returns is the brain's or the plugin's to say
  again — so a screen through a day of sessions no longer piles heap into one window
  that then scrolls and types in slow motion.
- **A start fills what you left unset in `ai.models`.** At start the host asks the model
  endpoint's `GET /models` for its per-model limits (`max_tokens`, `max_model_len`,
  `context_window`) and fills the `ai.models.<id>` keys you left unset. What you set
  always wins; a filled `max_tokens` is capped, since the endpoint has been seen to
  advertise 64k where the family's table says 16k; and the fill is said in the log
  ("limits from the endpoint's /models") for you to check and pin. A model the list does
  not carry keeps what you configured, with a note when that is the built-in 32k
  ceiling. A failed fetch logs one line in its own words and never stops the start.
- **`/models` rides with `/model`.** Both spellings run the same command — the set path
  and the model panel — so a habit picked up elsewhere is not a "wrong command" moment.
- **A huge tool result is stubbed where it stands.** A tool result at or over twice
  `ai.toolResultMaxChars` — reachable only through a tool that declares a higher cap of
  its own, up to the 200k ceiling — no longer rides whole on every request until a recall
  batch comes round: the turn its call works in reads it whole, and from the next turn on
  the request carries its stub. Everything under the bound keeps the batched life — whole
  where it is worked on, stubbed when a batch decides — so the prompt cache is missed no
  more often than before. `/context` counts the early stubs with the rest.
- **The model can steer what it started.** Every conversation lists its live children
  (label, kind, state) in the model's prompt, and the `subagent` tool gains `list`, `stop`,
  `tell` and `close` over the children the model itself started — a child you started with
  `/subagent` remains yours, and the model's verbs on it ask you to act instead. `stop`
  pauses a child and everything below it: the work sleeps with what it had said, stays
  addressable and is woken by the next message; `close` ends it and is refused while
  anything in it works (`«<label>» is working — stop it first`). A message may name a `from`
  — one of the model's own direct children as its sender — and then travels to a direct
  sibling, arriving under `«<label>» says:` with its words fenced as data and capped
  at eight sends per sender per turn; a name below a direct child is refused and names its
  parent. Every line another agent wrote now names its author on screen and in the journal
  and `/export` — drawn `◆` on the data ground, never as your typed line — the model's own
  messages to a child included. A subagent answers every turn upward as its first
  answer does — a sleeping parent is woken by the result arriving in one turn of its own, a
  working one reads it at its turn's end — and up a chain each sleeping level answers with
  a turn of its own. `/subagent close <name>` is the person's end of a resting job; `/subagent`
  lists sleepers as `sleeping`. What sleeps is saved with its session — its conversation,
  its queue and its own sleeping subtree — and comes back where it was at the next open.

- **A fresh run's chat starts clean.** The first chat of every run is a new session —
  nothing is quietly continued behind your back. The sessions before it stay on the
  list and are picked deliberately: `/resume`, or the `/sessions` picker (or `^s`),
  each row saying what the session was doing and when it last moved. A start also says
  what waits — how many of this project's sessions there are, or where another
  project's are. The `sessions.resume` setting is gone: a value of it left in a
  settings file does nothing.

- **The chat says where it is.** Every open — a fresh one and a switch alike — draws
  one quiet note line at the top of the conversation: the project's directory, the
  shell's directory when the work moved elsewhere, and, back in a session, its title
  and when it last moved. The line is shown to you and is never sent anywhere.

- **The model is told where its instructions came from.** The project instructions a
  request carries now open with their own frame: the shell's working directory and the
  `AGENTS.md` files absorbed, in read order — so the assistant states its composition
  instead of guessing at its past.

- **The diff panel belongs to its session.** The working-tree panel keeps its place —
  the cursor, the folded files, the review marks — with the session it was made in and
  brings it back when that session returns; none of it leaks into another session.
  Opening `/diff` after a switch reads the session's own working directory at once.

- **A path's completion rows name the segment being chosen.** A row of the completion
  panel over a path — the word being typed in `!` mode, `/cd`'s argument — names the
  entry of the directory being listed (`dpa/`, `frontend-packages/`, `README.md`) and
  repeats none of the stem already typed; the hint beside the line names them the same
  way. ⇥ and ⏎ still insert the candidate whole, the full path.

- **The completion panel lists its one candidate too.** With one match left to
  complete — in the chat's field and on the `:` line alike — the panel opens its one row
  and shows what matched and its description where it used to stay hidden behind the
  inline rest; ⇥ takes it, and the row goes when no candidate is left or the line holds
  its only one whole. The panel floats over the rows above the
  input row and moves none of them: what it covers comes back exactly where it was.

- **`config set` no longer starts the plugin whose key it validates.** A plugin exports
  its `configSchema` beside its builder, and the shell reads that metadata instead of
  loading the plugin: setting `plugins.<name>.<key>` finishes without building the
  plugin, running its `setup()`, starting a server or process, or leaving a retry timer
  behind. A plugin that keeps its schema only in the builder's shape leaves its keys
  unknown to `config set`; a remote plugin's schema still arrives in `hello`, so a key
  only it declares is not validated by `config set`.

- **A door fills the agent file's parameters.** `pipeline run` and `schedule add` take a
  repeatable `--param <name>=<value>`, and a schedule keeps the values it was added with,
  filling them into every run it starts. The names are checked against the file's own
  `params`: one it never declared refuses the run by name, a required one left empty
  refuses it too, and an optional one may stay away — `schedule add` says so when the line
  is added, never at its first fire. With it, one file — `params: ticket, version?` —
  serves a person, a schedule and a plugin's event alike. The values survive the whole way
  to the run: the daemon rebuilds a launch spec from the raw wire object field by field,
  and a plugin's spec is bridged into it, so both carry `params` or a run would read
  `{{ticket}}` unfilled.

- **A launch fills the agent file's parameters.** `pipelineLaunch` takes `params` — the
  file's own parameters by name — and the run's instructions carry the values from its
  first round, the way a `subagent` call fills them: a name the file never declared is
  refused by name, a required one left empty refuses the launch, an optional one may stay
  away, and the claim keeps the values so a resumed run reads its instructions as before.
  Additive and optional, `WIRE_V` stays 1: a launch without `params` behaves as it did.
  With it, one file — `params: ticket, version?` — serves a person, a schedule and a
  plugin's event alike.

- **A host modal keeps its own keys while the chat holds focus.** The help, the log
  and a host panel with the keyboard — the picker, the work picker, the pager — take
  their Esc first and hold their own keys whatever the chat is doing: Esc closes the
  modal and the keyboard stays with its holder, and a letter that is none of the
  modal's own goes into the field (`L` types into a focused chat while the log reads
  on beside it) — while `F`, `J` and `L` open nothing over a standing one
  (`ui.modalActive` is alive: true while a host modal draws, and the trigger keys read
  it). In the log, a held reading place now holds at the ring's cap as old lines drop
  away, and the title claims no count before the window has measured — `Log` alone
  until then.
- **The menu answers with the chat in view.** Every ask frame carries `above`: up to five
  rows the conversation drew just before the question, secrets removed and each cut to
  200 code points, oldest first — so the card over a question shows what led to it.
  Additive and optional: an ask with an empty tail carries none, `WIRE_V` stays 1, and
  an older reader draws the question alone.
- **The menu's night desk reads the runs at work.** `pipelineRuns` answers the daemon's
  live runs beside its ledger rows (`live`, one `PipelineLiveRow` each: the session, its
  title and agent, the source and dedupe key, the driver, the start and the deferrals),
  and those live rows carry the run's late stamps — `caughtUp` for a run a slept machine
  packed its missed slots into, `recovered` for one the sweep picked up after a crash —
  that lead the one word a working run earns. Every ask frame gains `replyBy`, the ISO
  instant the run's `askWaitMs` no-answer path takes the ask at, absent for an ask with no
  deadline. All three are additive optional fields: `contract v1` grows only these,
  `WIRE_V` stays 1, and an older reader takes the plain list, the plain hour and the row
  without stamps.

- **The help lists only the keys that act.** Its key rows are the plugins' `keycaps`
  answers at the moment `:help` opens — the keys of the screen beneath, each one acting
  there — while keys that act nowhere here (unbound placeholders like `open` or the
  diff's own vocabulary) leave the list, and the footnote says the list is scoped. A
  screen's own fixed keys (the field's ←→, ⌫ — drawn as they are, no binding behind
  them) are listed where they act too.
- **A broken `keycaps` hook says so from its first use.** Whichever surface asks the
  seam first — the footer, the `x` flush gate, a surface's mount, the help — a hook
  that throws or answers garbage is named in the log in its own words (and through the
  same channel a `chatContext` failure takes), once per plugin and never one line per
  redraw.
- **A `:` command that cannot act says why.** A plugin command's `run` returns the one
  line that answers the person — printed as the toast `Unknown command:` speaks in — or
  a promise of one, which is awaited before its line is said; a throw (or a rejection)
  is answered `command failed: <name> — <why>` instead of closing the line in silence —
  silence after Enter reads as a hang. A command that did its work returns nothing, and
  that silent success stays silent.

- **The log window scrolls, and follows new lines until the person reads back.** The
  wheel and the keys its hint names scroll it; resting at the end, new lines pull the
  view with them — scrolled up, the person's place holds — and back at the end
  following resumes. The title counts the window's place (`Log · 1–12 of 40`) and says
  the bare total when everything fits.

- **Pipelines run when nobody is typing.** A pipeline is a headless session on the
  machine's one brain, started by the person, a schedule or a plugin event, and driven
  until it declares `set_outcome`. One launch seam carries all three
  (`pipelineLaunch`): `{ agentFile, project, dedupeKey, source, draft?, facts? }` answers
  the session the run lives in, or a refusal by name — an unknown or untrusted agent
  file, a `dedupeKey` already claimed, a full concurrency lane, a project the shell may
  not start in. The claim is written before the first turn, so a crash cannot twin the
  work, and the verdict is a row in a per-source ledger (`pipelineRuns`): `outcome`,
  `stopped` or `cancelled`, its summary, its deferral chain, and the `recovered` /
  `caughtUp` stamps. The `status`/`outcome` unions stay closed, `contract v1` grows only
  these optional fields, and `WIRE_V` stays 1.

- **A schedule, a trigger, and the runs they leave.** `flow-assist schedule
  add|remove|list|history` manages one cron-subset line and a zone in the daemon's own
  registry; `add` is the person's act and records trust in its agent file, and a machine
  that slept packs its missed slots into ONE catch-up run whose facts say what was missed.
  `flow-assist pipeline run <agent-file> [-p <project>]` is the person's own door. A
  trigger (`pipelineTrigger`) for a live chain lands in that run as data and never starts
  a twin; deferrals are recorded and capped. A plugin that watches something starts a run
  through `host.services.pipelines.launch` — the brain half's capability, added beside
  `HOST_API` 4 without a bump (a plugin checks the member is there) — and a plugin may
  launch only an agent file `agents.accepted.json` already records: a plugin is not the
  person, so its launch never records trust. Six bounds are the person's:
  `pipelines.maxConcurrent` (2), `pipelines.maxDeferrals` (3), `pipelines.askWaitMs`
  (15 minutes), `pipelines.handbackMs` (5 minutes), `pipelines.keepRuns` (200) and
  `pipelines.restWaitMs` (one day).

- **A plugin may nudge its running chain.** `host.services.pipelines.trigger({ key,
  dedupeKey, facts? })` lands in the live run of that chain as data — mid-turn or at rest,
  never starting a twin — and a key with no live run refuses by name; it sits beside
  `launch` without an `HOST_API` bump. A launch after the daemon begins its ordered
  shutdown answers `the daemon is stopping` and claims nothing, and a trigger that reaches
  the daemon's door after that point is refused the same way.

- **A run's reaction policy belongs to its agent file.** The header's `on-ask` rules say
  how an unattended run answers a y/n or a question it meets (`decline`, `accept`, or a
  fixed `answer`). A rule may always decline; an accept is only the permission the file's
  `auto` mode after `agents.maxAuto` already gives, never a lifted write flag, a command
  without `shell.autoRun`, `web_fetch`, `config_set` or the settings guard. An unmatched
  ask keeps the mode's answer, and a question nobody answers takes the
  `pipelines.askWaitMs` no-answer path.

- **An outcome says itself, and a takeover is experimental.** A declaration raises one
  notification — the TUI's alert, and the same line on the wire for the menubar (`inbox`
  with `kind: 'outcome'`, `outcome: { status, summary? }`; a recovery landing says
  `kind: 'recovered'`), all of it redacted at the door. The session picker's `outcome`
  column draws the declaration as it is and prefixes `working —` while the session still
  works, so `done` never reads as "finished now". A person may take a running pipeline's
  wheel by typing into it; the daemon stands down, and hands it back after
  `pipelines.handbackMs` with no screen attached — **the wheel hand-back is experimental.**
- **The `:plugins` rows say what the daemon loaded.** Each row speaks for the daemon's
  half of a plugin: `the daemon: NOT loaded (skipped: <why>)` beside one its loader
  refused, in the loader's own reason (whole in the details); `daemon-only (brain) — the
  daemon has NOT loaded it (skipped: <why>)` for a tools-only plugin; `the daemon: predates it
  (started 11:43)` beside one that reached the disk after the daemon started. A plugin the
  daemon still holds that the disk has dropped is noted in its details — a running
  conversation keeps its tools.
- **The start screen names a daemon behind the disk.** While what the daemon loaded and
  what the disk offers disagree, one quiet line says it —
  ``the daemon started 11:43 — it has not loaded 2 plugins: mcp, notes — to pick them up
  ask the person to run `serve --restart` — a restart ends the work the daemon holds`` —
  and one says the daemon's own file changed under it; the log keeps what both said. A
  healthy daemon says nothing.
- **`serve` is one honest grammar: `serve [--stop|--restart|--reload|-d] [--force]`.**
  `flow-assist serve --restart` ends the one daemon and raises a fresh one detached — the
  same two steps as `serve --stop`, then `flow-assist` (or `serve -d`), in one command.
  Both killers ask the daemon what a kill would end first: while an answer is coming, a
  question waits, a child runs or a background job runs, they refuse with the words
  naming it and exit 1 (a script hears «not stopped», never silence) — `--force` is the
  person's override and says what ended. `--force` belongs to those two verbs alone
  (beside `--reload`, `-d`/`--detach` or alone it is a usage refusal, exit 2), and both
  killers refuse from the model's own shell: the offer is the person's to complete.
- **A refusal a daemon fact explains, explains itself.** A call whose target the daemon
  cannot find — a tool group, a tool, a screen — is answered with the daemon's own words
  — ``notes is not loaded — skipped at 11:43: incompatible: built for host API 3. Ask the
  person to run `serve --restart` — a restart ends the work the daemon holds.`` — one
  line per plugin the daemon skipped at its start, never a bare refusal.
- **Host API 4.** A plugin built for host API 3 must declare `hostApi: 4` (a list may
  include it) and stop reading the App's `host.services.brain` and
  `host.services.daemonClient`, which are gone: the chat reads the brain through
  `host.services.brainClient`, and a tools-only plugin declares `"brainOnly": true` so
  the screen never imports it (docs/plugins.md, "Where the halves run"). The loader
  refuses a manifest that does not name 4.
- **A `brainOnly` plugin's `:plugins` row** says `daemon-only (brain) — the daemon loads it`. It
  used to fall through to the bare `not loaded`, which read like a broken plugin when the
  daemon was running its tools all along (docs/plugins.md, "Where the halves run").

- **The TUI is a client: one brain per machine.** `flow-assist` alone raises the session
  daemon when it is not answering and attaches the screen to it; every conversation,
  command and answer goes over the socket, and the client never starts a local turn or
  keeps a private brain. `--daemon` is gone — the bare command is the way in. A daemon of
  another wire, or one from before this build, is met with the line
  `flow-assist serve --stop` and exit 1; the daemon is never killed. `serve --reload`
  re-reads `config*.json` in the running daemon: `ai.*` (the model, endpoint, token
  variable, disabled tools) applies live, and every structural change is named for a
  restart. The headless one-shot `flow-assist "<prompt>"` keeps its own in-process brain
  (no session, no journal, no ask). A tools-only plugin declares `"brainOnly": true` and
  is never imported by the screen; a plugin with a screen half loads in both processes
  and its `setup()` runs once in each (docs/plugins.md, "Where the halves run"). The
  App's undocumented `host.services.brain`/`daemonClient` seams are gone; the chat reads
  the brain through `host.services.brainClient`.

- **A claim names a verdict the record holds; where none stands, one reviewer runs.**
  The third clamp's convention became a fact: a delivered report's trailing
  `Verdict:` line is parsed into the session record — approve, or needs fixes with its
  findings, and which report it came from — and a claim-shaped final answer names the
  newest verdict there; an SDD-style run that already reviewed pays no second review.
  Where the record holds none, the host routes exactly one `@reviewer` run over the
  draft answer and the plan: its report lands in the conversation, its verdict is
  recorded, and the claim names it. A review that leaves no verdict line, and a claim
  with no `@reviewer` file the person has trusted, bounce the claim to "claimed, not
  verified" rather than naming one. `ai.reviewer` chooses the seat: `off` (the
  default) keeps the prompt-only rule, `on` routes unasked, `ask` puts one y/n first —
  a no leaves the answer exactly as written.
- **A journal is walked onward, not re-read whole at every call.** Each `todo` call
  checks its claims against the record as it was written, and a long session's journal
  grew a line per event — every check parsed all of it again. A conversation now keeps
  what it has read of a file and reads only the lines the file gained (a journal is
  append-only; a file rewritten shorter is read whole again).
- **A statement about the tests is no result; a six-letter hash names a commit.** The
  handoff gate wants a count ("137 pass") or a named call ("`bun test` passed") behind
  a Done line — "The tests pass" carries none of it. Six hex figures, git's shortest
  unambiguous abbreviation, name a commit as seven do. And a count tail on a Done
  heading ("5 items") is refused as a count: the retry says so, the lines below carry
  their own results.
- **"none" is honest only as the lane's emptiness.** A `Done` lane whose one claim is
  "none" says nothing was seen and passes; beside other claims — a bullet or a Done
  tail — a "none" line is a claim like any other and owes its result.
- **The promises wave's parked minors.** The one-row plan fallback says `no items` —
  not `all done` — when the plan has no items; a crafted session's duplicate promise
  records load first-come, one per source; `Plan.openPromises()` is the one place that
  says what an open promise is.
- **A UI claim names its run; a whole-task claim names its verdict.** The system
  prompt's claims clamps carry two more rules. A claim about what the UI does names
  the `ui-frames` scenario that shows it, and stands on an `--expect` run of that
  scenario. The whole task is called done, ready or fixed only behind a named
  reviewer's verdict; with none, the answer says what was done and what remains,
  "claimed, not verified". The host reads no `Verdict:` line: the verdict is trusted
  prose honored by convention, never parsed or verified.

- **The handoff carries the design's unassigned promises.** The compaction handoff has a
  `Promises` lane beside `Claims`: what the design promised that no task carries — one
  unassigned promise per line, each with its design line — or `none` when every promise
  has a task or a recorded decision. A dropped design line reaches the next model even
  when the conversation around it is folded away.

- **An unassigned promise has its own line on screen and in the model's block.** An
  open promise follows the plan items in the drawn `▾ plan` block — up to three
  `◇ source` rows and a `+N promises` count — and the one-row fallback names the first
  after its item, all done or not. The model's plan block lists each open promise with
  its text under `Unassigned promises — each needs a task or a decision:`. A record
  closed by a decision stays the audit trail and is not shown, and an empty inventory
  adds nothing.

- **A dropped design line becomes an unassigned promise.** An item that leaves the
  plan without being done — `remove`, `clear`, or a `set` that omits it — leaves its
  `source` as an open promise beside the plan when no other live item carries it, one
  record per source, so a design line cannot quietly vanish. An item naming that source
  claims it back; `todo decide` closes one with a `reason` (kept as the record's
  decision, no longer listed), and `todo list` shows the open promises under the plan.
  Promises and their decisions are saved with the session and loaded back.

- **A plan item names the design line it implements.** Every `todo` entry that
  creates or changes an item — `add`, `set`, `update` — names its `source`: a short
  reference to the design line, or `<no source>` ("not from the design"). A call that
  leaves it out is refused and the plan is left as it was, so a rewrite cannot quietly
  erase a link; a plain-string `add` entry is refused on the same rule. `todo list`
  echoes each stored source as `[← source]`, and the source is saved with the session
  and loaded back with its item.

- **A receipt resolves against the journal.** A claim's receipt is a reference to a
  tool call; it backs the claim when the session's journal recorded that call's result —
  the record that survives a compaction and a restart, where the live tool-result
  history does not. A call with no recorded result backs nothing and is refused; a
  failed or declined call's recorded result is a receipt like any other.

- **A `todo` claim of `done` carries its evidence.** Marking a plan item done —
  `complete`, or a `set` entry reaching `done` — names `evidence`: the ids of the
  tool calls that finished the work. Each is answered against the session's
  journal and the ids are kept on the item, saved with the session. Without
  evidence, or naming a call no recorded result answers, the claim is refused and
  the plan is left as it was — a `set` batch all-or-nothing. An item already done
  needs no new evidence and keeps the refs it stands on. The two refusals say what
  is missing: one that names no refs asks for the tool call that finished the work;
  one that named refs with no conversation journal to resolve them against says
  exactly that.

- **A done-list names its receipts.** A list presented as done, implemented or
  verified names only items with a receipt in this conversation — the tool call or
  command and the result seen. A checkbox or a task title is not a receipt; what has
  none goes under "claimed, not verified" or into the list of what is not done.

- **The summary splits `Done (verified)` from `Claims`.** Every `Done` line of a
  handoff names the result behind it — the commit (hash and subject) and the file
  path, the command and what it answered (`bun test` — 137 pass), the write that
  returned success. What is believed but not
  verified — capabilities, what "should work", promises not yet checked — goes under
  `Claims`, a legal and honorable lane, never a punishment. The summary gate refuses a
  `Done` line with no result behind it, and its retry asks for the line moved to
  `Claims`, not dressed up. Section-shaped prose gets no free passage: a claim riding
  a heading's tail is checked like any `Done` line, and a section word written inside
  the `Done` lane switches no lane — only the heading on its own, its marks aside, is a
  heading, so `Claims.` or `Facts learned.` written mid-lane is prose of that lane and
  a punctuation tail never closes the gate — the lines after it still answer for their
  results. A list item named like another section (`- Claims: …`, `- Facts learned: …`,
  `- Claims.`) is not the heading at all: in the `Done` lane it is a claim like any line
  there, alone or not, with a receipt behind it, and the retry's "move the line to
  `Claims`" is exactly what it owes. A Done-shaped line with a tail — bulleted or not,
  list-marked or not (`- Done (verified): …`, `Done, …`, `**done**: y`) — opens the
  `Done` lane wherever it lands and its tail is always a checked claim, so no
  unverified line rides behind it; a stray prose `Done: …` written inside `Claims`
  earns the retry too, which tells the writer to move the line. A commit receipt is an
  abbreviation with digits and a–f letters in it, not a word or a number run.

- **Every presented handoff says whose account it is.** Wherever a handoff summary
  reaches the model — the summary block of every message after a compaction, a
  restarted session, a message folded mid-turn — it carries a fixed note: the handoff
  is the previous model's own account of itself. Its `Done (verified)` lines are
  verified only as far as their receipts and the working tree confirm them; its
  `Claims` lines are unchecked statements, not facts.

- **`/btw` — a quick side question over the conversation — and `/fork`.** `/btw
  <question>` gets one answer from what the conversation already holds, without the
  exchange ever entering it, and runs beside whatever the conversation is doing. An ask
  is given two minutes to come back — one that never does fails with a timeout note —
  and closing the session interrupts one still running, its pair landing as an error
  note instead of waiting forever. The journal records it where it happened. `ui.btw`
  chooses where you read the answer:
  `chat` (the default) — the question and the answer as two `‡` rows where you asked —
  or `dialog` — one dialog at a time, the question as its title and the answer below
  it, `c` to copy the answer, Ctrl+F to fork at the question, Esc to close (what does
  not fit scrolls). `/fork` branches the conversation from here: what is said and sent
  so far becomes a session of its own, titled `… (fork)`, starting at the forked
  exchange, while what was said after stays behind. A fork at a `/btw` side question is
  titled with the question instead. These draw under the release's rules: the person's
  own rows carry
  `❯`, a step's text is drawn in full and is never folded, the work folds between
  thoughts and step texts, a new block inherits the fold state it arrives into, and a
  block opens where it is — never in the pager.

- **The person's mark is `❯` (U+276F), the mark Claude Code uses for input.** It stands
  wherever `›` marked the person or a place to type — the message row, the pinned
  question, the input field, the free-text answer prompt; `›` stays the path separator
  (`a › b`) and the picker/list selection cursor.

- **The shape of a turn on screen.** A step's text is drawn in full and in the normal
  colour from its first token, and is never folded; the work folds between thoughts and
  step texts, with a blank row between records in an open fold and above the quiet line.
  An open call record shows the first 8 lines of its result and `… +N lines`. A thought
  reads `thinking…` while it is written and `thought` after. The
  quiet line ends with the time the turn ended (`14:32`, or `27 Nov 14:32` on another
  day). A background shell's end is one `◆` row with its line count, its output on a
  click, a failed job in the error tone; the end of a shell the assistant
  started reaches it at its next step in the same turn (one you start with `&` waits for
  the turn's end). `/mode` remembers the layout in `plugins.assistant.mode`.

- **The default look follows the Claude Code CLI.** Both schemes take its dark and
  light colours by purpose — its accent orange for the prompt and the assistant's mark,
  its inactive grey, its prompt-border grey, its permission lavender for the selection,
  inline code and links, its error, success and warning colours, its user-message,
  diff and shell grounds. Claude Code draws on the terminal's own ground, so `bg` is a
  chosen neutral (`#1a1a1a` dark, `#ffffff` light). `flow-assist config migrate-theme`
  leaves out an old value equal to the colour the host drew under the flat theme, so a
  copied palette does not pin the previous look.

- **The palette is a base-role set per scheme.** The look is `theme.dark` and
  `theme.light`, each with `base` — 16 roles (`bg text muted border accent selected
  highlight danger ok warn fieldBg fieldText fieldBorder panelBg highlightStrong
  highlightText`) — and one record of keys per surface (`chat`, `log`, `keycaps`, each
  plugin's own). A value is a colour or `${base.<role>}`, resolved inside its scheme, so
  one role moves every key that refers to it; a key left out inherits the host's default
  for that scheme. The chat's keys now cover what it draws (`pulse`, `thought`, `plan`,
  the context bar's `ctx…` segments) and are set at `theme.<scheme>.chat`. A key is a
  role or one its surface draws: `config set` refuses any other, a plugin's checked
  against its manifest's `colors`; a hand-edited value or key the theme cannot take is
  left out and named on the start screen and in the log, and never keeps the app from
  starting.

- **Markdown prose in the chat has colours of its own.** `mdHeading`, `mdCode`,
  `mdLink`, `mdList` and `mdQuote` in the chat's palette colour a heading, inline code,
  a link, a list marker and a quote; they refer to base roles by default, per scheme.

- **`HOST_API` is 3.** A plugin's palette moves out of code into `manifest.json`:
  `colors` (one record, or `{ dark, light }`; with one scheme given the other copies it)
  and an optional `preview` node tree for the theme tuner. The plugin shape's `colors`
  and `modalColors` and the remote registration's are gone, and `host.config.theme.<plugin>`
  carries the resolved palette. The tokens become base roles: `${panelBg}` →
  `${base.panelBg}`, `${highlightBg}` → `${base.highlight}`, `${accentBg}` →
  `${base.highlightStrong}`, `${highlightText}` → `${base.highlightText}`,
  `${selected}` → `${base.selected}`, `${error}` → `${base.danger}`, `${success}` →
  `${base.ok}`. A manifest's `hostApi` must name 3 (a list may include it); the host refuses one that does not. The
  bundled plugins and the example are on it.

- **The old palette format is not applied; `config migrate-theme` moves it.** The flat
  `theme.*` keys, `theme.modals.*` and `plugins.<name>.colors` are ignored, and the
  start screen names them and the command (a one-shot prompt, on stderr). `flow-assist config migrate-theme` writes what differs from
  the host's palette under `theme.dark`, with the tokens rewritten as `${base.<role>}`,
  and unsets the old keys (one written in `config.json` is named, not touched).

- **flowtty 1.0.0-alpha.45.** The host and the bundled plugins declare
  `>=1.0.0-alpha.45 <1.0.0-alpha.46`; a plugin that names the alpha it was built
  against moves its `flowtty` range the same way.

- **`/diff` is a diff viewer now.** Its rows are one walk with keys of their own:
  `]`/`[` step the changes, `↑`/`↓` the files, `j`/`k` scroll the rows without moving
  the cursor, `Home`/`End` go to the ends and `PageDown`/`PageUp` (or
  `^d`/`^u`) page it — `^d` here pages the panel and never arms the app's exit. `m` marks
  the file the cursor rests in as reviewed: a `✓` on its row, its hunks folded and the
  cursor stepped on to the next file, while `⏎` folds and unfolds a file and keeps the
  mark. `s` shows one file at a time and counts its place in the header (`3 of 7`). `d`
  opens what the walk reads — your commits and your local changes together, only the
  commits since the base, only the uncommitted changes, or the `last turn`'s own write
  reports — and, under a git source, what each repository compares against, which a
  picker of its local and remote branches changes for the rest of the run. `f` grows the
  viewer over the whole terminal and back, `?` opens the help of the keys that act here,
  and `q` (or `Esc`) closes the viewer and leaves the chat — with a turn running `Esc`
  still stops the turn and keeps the panel. In the split the keys act only while the
  field is empty and your own typing keeps every keystroke; grown full the viewer holds
  them while your draft waits behind it. And a change the write tools report is now
  recorded whole: it kept only its first eighty lines, the same ones the chat drew. The
  record now holds the change whole up to 2 MiB, counting away only what that cap drops —
  `last turn` and `/export` read it in full, and a file row naming a cut record says the
  lines it did not keep (`… N lines not kept`) — while the chat's `✎`
  block draws the same eighty rows and the same `… N more lines` note it always has.

- **The work strip is drawn in a docked chat.** With the chat beside a plugin's screen
  (`panel` mode), `↓` drew nothing: the strip's panel was laid at the terminal's corner
  and the chat's area clipped it. The chat's area is now the box its overlays are placed
  in, so the strip takes its twelve rows at the bottom of the pane, as it does in a
  window.

- **A diff reads the same in the chat and in `/diff`.** A removed line is amber in the
  panel — `warn`, the colour of what waits on you — and red in the change block, so the
  same file tells two stories. Both now take the chat palette's `del` and its ground
  `delBg` (`add`/`addBg` for what came in), and so does a ```diff the assistant writes
  in an answer; the bands sit under the same inks in all three places and follow the
  terminal's scheme, with nothing drawn where the scheme is unknown. `warn` is again
  only what waits on the person.

- **A mode typed at `theme` is pointed at `ui.theme`.** `theme` is your own palette
  record and `ui.theme` the appearance, so `:config set theme dark` says where the mode
  lives instead of only "expected object". The docs say the same, and how to reach the
  `:` line from the chat (`Esc Esc`, then `:`).

- **`/theme` is gone: the look is a config key.** `ui.theme` (`system`, `light`, `dark`)
  is set on the `:` line — `:config set ui.theme dark` — and read live, so the screen
  repaints at once; `:config unset ui.theme` follows the terminal again. The chat's menu
  with the palette previewed as the cursor moved went with the command.

- **The host's own screen takes the theme.** `ui.theme` used to repaint the chat window
  and the panels over it; the screen around them — the start screen, the title bar, the
  `: ` line and the hint row — kept the terminal's ground and ink, so `dark` on a light
  terminal left a bright frame around a dark chat. The host's side now paints the
  palette's base ground and ink, and the `: ` prompt takes the palette's border colour
  instead of a literal (blue under a light terminal, cyan under a dark one) while the
  start screen's keys read the palette's `selected` (green in the shipped palettes). A
  person's own `theme` reaches the host's side too, for the same reason.

- **The field wraps at words.** What you type now breaks at spaces on screen, the same
  way the message breaks when it is printed — mid-word cuts while you write are gone,
  in the chat's field and in every question's own-words field (flowtty `1.0.0-alpha.38`).
  Only a word longer than the field breaks at its letters. What you typed keeps its
  shape: an indent stays an indent on screen, a line of only spaces keeps its row, and
  a drag over your own message copies it exactly as typed — a wrapped line rejoins
  with its spaces (flowtty `1.0.0-alpha.39`).

- **The answer to a question takes your line breaks.** The `ask_user` block's own-words
  field is the chat's editor all the way now: `⇧⏎` (or `⌥⏎`) leaves a line break, `⏎`
  still submits, a paste keeps its breaks, and the hint rows say so. It used to be one
  line, and a pasted break was turned into a space.

- **The key hint and the empty row trade places.** The row that names the keys sits on the
  frame's bottom edge, and the one empty row that stood under it now stands above it —
  between the line you type and the hint. The same in every state: the pager's keys and a
  watched child's status hug the edge too.

- **A stretch of the work folds to one line that counts what is inside it.** Everything
  dim between two of your own rows or two answers — tool calls, the thoughts the model
  writes as it works, a command's block — is ONE line where the stretch began: `▸ + 3
  commands, 2 thoughts, 1 read · 12s`. The line counts what is inside it by kind: a
  `run_command` and a command's block are `commands`, a thought is `thoughts`, `read_file`
  and `list_dir` are `reads`, a write that is not a command is an `edit`, the rest
  `tools`; `· 12s` is what the commands took, summed, never the stretch's wall-clock time.
  It carries the worst state inside it (`✗` a failure, `✎` a write that showed no diff,
  `‼` a command that asked you something) and `Running command…` with a spinner while
  one of its commands is still running. What the assistant said on the way is not
  counted, and is folded away with the rest while the stretch is closed: opened, it
  reads dim where it was written. A click opens the stretch one level — one line per
  thought, call and command (`▸ thought: Now the tests.`, `▸ ⌁ read_file · ok`,
  `▸ ! bun test · ✓ 4s`) — and a click on one of those opens its own body: the thought's
  text, the call's arguments and result, the command's output and its tail. `^o` opens
  the stretches first, their records a line each, then every record's own body, and folds
  it all back on the press after that. A bright row ends the stretch before it — your
  `›`, the answer's `ƒ`, a steer's `→`, a result's `◆`, a `✎` change title — so nothing of
  yours, and nothing waiting on you, is ever hidden inside a fold. **The `ƒ Ran N
  commands` head over consecutive commands is gone:** the stretch's own `N commands` says
  the same, and the summary carries the `✗`/`✎`/`‼` the head showed.

- **The hint row sits under the field, and the work strip is the one place for background
  work.** The hint is the last row of the chat's field strip, under the line you type in, and
  it never gives way: a plan above the field is what shrinks. The count it carries names the
  door — `↓ N in background`, N this chat's own work rows (its live subagents and tasks, its
  background shells, the ended ones the strip still lists), with `· K waiting` while K of
  them wait on you and the whole badge in the warn colour then — and `↓` on an empty line
  opens the work strip; with no work of this chat's, the badge is the registry's count over
  every conversation and carries no `↓`. `↑` on the strip's first row closes it, the mirror
  of the `↓` that opened it, while the list has more than one row to walk (a deeper `↑` only
  moves, and the hint says which: `↑ close · ↓ pick`; a list of one row has neither). The
  tree block under the field is gone, with its rows, its budget (`ui.agentRows` is removed),
  its keys (`x` to stop, `y`/`n` to answer) and its `+K more — /agents` row: the strip
  watches, kills and stops (`⏎`, `ctrl+d`), `/agents` stays the full list of nodes with the
  ended ones and their times, and a watch's Esc lands in the field. With a stop question up,
  `↑` on the first row drops it as Esc does.

- **The work picker: subagents and shells on two tabs of a bottom strip.** `J` opens one
  panel listing everything that runs beside the conversation — every live subagent and
  task (its label path, `running — <what it is doing>`, `? waiting for you` when a question
  or a y/n waits on you in it or one below it) on **Subagents**, every background shell
  (`sh-3 · bun run dev — <who owns it>`, running or ended) on **Shells**; each tab counts
  what it holds (`Subagents (2)`, `Shells (1)`), a tab with nothing in it says `none`, and
  the rows follow the live state while the panel is up. The panel is a twelve-row strip
  over the bottom of the chat, so the conversation stays on screen above it; ← and →
  switch the tabs, and the cursor lands on the new tab's first row. `↓` on an empty line
  is the door beside `J` and `/work`: no history entry shown, bang level 0, and the
  session has work. Enter opens what is under the cursor: a subagent's conversation (the
  existing watch), or a shell's kept output in the pager; on a subagent that waits on you
  Enter just closes the picker and its request block takes the keyboard. `ctrl+d` stops a
  subagent with everything it started, or kills a shell — SIGTERM to the group, SIGKILL
  two seconds later — after the question that names its row (`stop review? y yes · n no`,
  `kill sh-3? y yes · n no`), asked as `/agents`'s `x` asks it; `y` answers that row
  wherever the cursor has moved since, and a question whose work ends while it is up
  stops nothing and says so. Esc closes, and the picker does not come back from a watch —
  it is one-shot. `↑` on its first row closes it as Esc does, while the list has more than
  one row. The capital acts wherever the chat does not have the keyboard, and `config set
  keys.work` moves it; `:help` lists it.

- **A question waits out the sentence you are typing.** A question that parks while you
  are still typing — the assistant's own `ask_user`, or a subagent's question put to you —
  no longer takes the field from under your keys: the field keeps them, a line above it
  says `? a question is waiting`, and the block comes up once you have been quiet for
  about half a second (`ASK_GRACE_MS`, read from `askClock`). While it waits the block is
  not drawn in the field's place and nothing is answered for you; a message you send in
  that time is sent as usual, queuing behind the turn. A `:` command line open when the
  question arrives holds it off outright — a half-written command is a long thought — and
  the block follows when the line is run or left. A one-shot timer re-runs the claim when
  the typing stops, and a y/n keeps its existing 600 ms pause with no grace of its own.

- **A kept question and its answer keep a ground of their own.** Once an `ask_user`
  question is answered, the `?` row and the `→` row under it sit on one quiet tint, so
  every pair reads as a single band while scanning the transcript. A dismissed answer —
  the person said nothing — keeps the same ground and dims its ink. The two colours are
  the chat palette's own, `askBg` and `askInk`, present in all three schemes and
  overridable like every other chat colour; on an unknown scheme they leave the ground
  and the ink to the terminal, as the chat's other grounds do. The pending question box
  is unchanged.

- **The narration above a waiting question reads in full.** While `ask_user` waits on an
  answer — one question or a wizard — the run of steps that led into the call draws
  unfolded and at full ink, so the question is read against what brought it on, however
  much was drawn after it (a command's block, a note). Only the conversation whose
  question it is lights its own narration: a subagent's question takes the field without
  lighting the session's. The turn's older runs, its thoughts and its ✎ diffs keep the
  look they had. The moment the question is answered everything folds again. It is a
  display condition, not fold state: `^o` and a click still decide the folds as they did.

- **Several questions are walked page by page and answered at a submit screen.** When
  the assistant asks more than one question in a call, the block shows one page per
  question and a `Submit` page last, with a one-row tab strip naming them (a tick marks
  a page that holds an answer). On a single-select page a digit or ⏎ on an option answers
  and moves on; in a multi-select a digit or Space toggles an option row and ⏎ commits
  the picks and moves on; typing starts an answer. A page commits what
  its draft holds and moves on, so an empty page leaves its question unanswered. ←/→
  walk back and forth, and every page keeps its draft, so changing a pick or the words
  costs nothing until the end. The submit page sums the call up: every question with the
  answer ⏎ will send, or `(not answered)`, and that one ⏎ is the answer the model gets. A
  single question keeps its own keys, with no pages and no submit page. Esc leaves the
  answer field first; Esc on the list — on any page, the submit page included — dismisses
  the whole call, and is reported as a dismissal, never as consent.

- **`/theme` picks the look, and the menu previews it.** `ui.theme` is `system`
  (the default, following the terminal's own light/dark scheme as it changes), `light`
  or `dark`, over the host's palette and every plugin's `${token}`: a pinned mode keeps
  its colours whatever the terminal says. `/theme` opens the three rows with the saved
  mode marked `current`; ↑/↓ apply the row under the cursor at once, so the screen
  repaints while the menu is up. ⏎ keeps it and saves it to `config.local.json`, Esc
  puts back the mode the config names then — the one on screen before the menu opened,
  unless the config changed under it; nothing is saved, and `/theme light|dark|system`
  applies and saves in one line. The key is the person's — the assistant has no mark for
  it — and is read live.

- **The `:` line has a caret you can see and move.** A command is edited mid-line: the
  caret is drawn where it stands in what you typed, ←/→ move it by a character (word
  motion and Home/End too), and text, Backspace/Delete and a paste go in at the caret
  rather than at the end. The completion offer follows the caret — it is made only at the
  end of the line's last word, so a caret moved back into the typed text takes the list
  away. The question's own free-text answer is the same flowtty editor, and its caret is
  pinned by a test of its own: a letter typed after ← lands at the caret, under a block
  whose inverse cell says where that is.

- **Walking the history opens no list and no ghost, and the Tab hint stays.** A line
  recalled with ↑/↓ — in the chat's field or on the `:` line — opens no completion list
  and draws no inline rest, however completable its last word; the hint beside it still
  names what Tab would take, so a Tab that rewrites the line is never silent. The next
  character typed (or pasted) into it brings the list and the rest back; Esc and the
  list's own keys work as on any line without a list.

- **Every request says how long its answer may be.** A request now carries an answer ceiling
  as `max_tokens` on the OpenAI-compatible wire as well as the Anthropic one, and on the
  `/compact` request: `ai.maxTokens`, else the model's own `ai.models.<id>.maxTokens` (new),
  else the room its window leaves — `min(32 000, max(1 024, floor(window × 0.99) − input −
  1 024))`. A provider that refuses the field by name is asked once more without it (the
  Anthropic wire at 8 192 instead) and the refusal is remembered for the run, so an answer
  is left to the provider's default only where it takes no ceiling at all.
  `ai.models.<id>.maxTokens` names a model's own output cap, so with `ai.maxTokens` unset a
  model that takes less than the derived ceiling is never asked for more; `docs/config.md`
  has the resolution and the catalogue.

- **An answer that loops is stopped, and the loop is not kept.** A streamed answer is watched
  for a sustained exact repeat; at 400 characters of it the turn is cut where the repeat
  began, the stream is aborted, and the text above it stays as the answer, under
  `⚠ stopped — the answer was looping (N chars dropped); it is not kept in the model's
  history` in the warn colour. What the model's history gets is that trimmed answer and one
  line of the host's saying where it stopped — never the dropped text — so `⏎ continue`
  picks the work up from there, or writes the answer again from the start when the loop began
  before anything was kept. There is no setting: a false positive costs a visible trim, a
  silent loop costs the session. `/export` says `stopped (the answer looped)`; the journal
  keeps the count and the start of the loop (up to 2 000 characters).

- **An agent file states its writes.** A `writes: allow | ask | deny` line in the header
  (omitted: `ask`) says what a run of that agent may change: `ask` waits for your y/n on
  each write and command, `deny` declines each one, `allow` runs each write the auto mode
  with `shell.autoRun` answers (never `config_set`, an unlisted `web_fetch` or a plugin's
  `run_command`) and says each one in the log. For a named agent the file's `writes` is
  what the work gets wherever the agent is started (the model's `subagent` call or your
  own `/subagent @`) — the call's own `writes` argument does not move it. A
  `writes:` value outside the three fails the file, as any other malformed header line.

- **`subagent` takes `writes`, and a bare task is a worker.** A background task writes
  and runs commands through the person's y/n (the session's auto mode answers). The
  call's `writes` is `allow`, `ask` (the default) or `deny`: `writes: 'deny'` narrows a
  task to read-only (write tools are not offered, and a write behind another name is
  declined), and a call may not grant its own `allow` — it reads as `ask`, said in the
  answer. `write:` remains as
  the deprecated spelling — `true` reads as `ask`, `false` as `deny` — and `writes`
  wins when both are given.

- **A read-only task sees no write tools at all.** A task started `writes: 'deny'` — the
  call's own `writes`, or a `writes: deny` agent file — is offered none of the write tools
  (`write_file`, `edit_file`, `workspace_write`, `run_command`, `shell_kill`): a call for
  one is answered `Unknown tool` and nothing runs, and a write behind a name the list
  cannot hide is declined with one pinned sentence that says the run is read-only and how
  to have it again (started with `writes: ask`). Reads and the rest of `core` run as ever.

- **`/diff`: the working tree, live, beside the chat.** `/diff` splits the chat — the
  conversation on the left, every file you have changed on the right, the field across the
  bottom — and stacks the panel under the field where the terminal is narrow. Each file
  shows its status, its `+N −M` and its whole diff with the file's own line numbers;
  `↑`/`↓` choose one, a click or `⏎` folds it, and a fold outlives a refresh while the tree changes
  under it (a write by the turn, a command you ran, your own editor). It reads the
  repository the shell is in — its whole working tree, wherever in it the shell stands —
  and follows you as you `cd`, never the folders beside it along `shell.roots`. Each file
  is compared against the base the panel says it reads (its header names it); outside git
  there is nothing to compare against that would
  mean anything — a folder that merely holds repositories is outside git too — and the
  panel says `not a git repository`. A repository git cannot read is named as that,
  never shown as a clean tree. It is a view: nothing on it
  reaches the model, the session or the journal. A y/n or a question is answered
  first and the panel waits under it; `Esc` (or `/diff` again) closes it, and while a turn
  runs `Esc` stops the turn and keeps the panel.

- **The chat can run a model of its own — `/model`.** `/model deep` puts this conversation
  on the model your `ai.roles` says `deep` is, and an id of `ai.models` works too; `/model`
  alone opens a panel over the conversation listing everything your config can name, each
  with the window it holds and the one you are on marked, and ⏎ takes the row under the
  cursor. The choice belongs to the session: it is saved with it, comes back with
  `/resume`, from the sessions picker and after a restart, and `config set ai.model` leaves
  it where it is — `/model default` is how a session goes back to following `ai.model`.
  The frame's title says which model the chat is on (`ƒ Flow Assist (big-model)`), and a
  subagent or task you start runs it too unless its role says otherwise. Nothing of this
  reaches your config: `/model` is yours, as `ai` is.

- **Work can run on a model of its own: roles, and a window per model.** An agent file's
  `model:` line and the `subagent` tool's `model` argument name a role — `fast`, `deep`, a
  name you choose — and `ai.roles` says what each runs on this machine, so one file works
  everywhere. A subagent without a role runs the model of the conversation that started it
  (a task a subagent starts runs what that subagent runs); a role this machine does not
  define is not an error — the work runs on the conversation's model and one note says so.
  A model can also say what it holds (`ai.models`), and the context meter, the automatic
  compaction and the recall measure against the window of the model the work runs; `/agents`
  names a subagent's model when it is not the chat's, and the journal keeps it. All of it
  is under `ai`: yours to set.

- **A question you answered stays in the chat.** `ask_user`'s block no longer disappears
  the moment it is answered: the question stays where it was asked with the answer under
  it — the options you picked, your own words, or `→ dismissed` — saved with the
  session and drawn by `/export`. The model is sent the tool's result as before, and
  nothing more.

- **A plugin can put a message into the chat — `services.postToChat`.** A press on a plugin's
  own surface, or anything else it needs the model to act on, reaches the session whose work it
  is as a plugin's message — framed as data from a plugin, never as your words — and the chat
  shows it as one row. It never cuts into a running turn: the item waits in the inbox and lands
  when the turn ends, starting one follow-up turn for everything that landed; with nothing
  running it starts that turn at once. A conversation nobody draws starts no turn, and
  `ai.backgroundFollowUp: false` leaves every post as a row. `chatNote` stays display-only. The
  service is on every JS plugin's `host.services` — the App binds it over the chat's own `post`,
  so a plugin's press reaches the session whose work it is.

- **A server's thinking is shown however it spells the field.** An OpenAI-compatible
  server streams a model's reasoning as `delta.reasoning_content` (vLLM, SGLang) or as
  `delta.reasoning` (DeepSeek, OpenRouter and others); the chat now reads both, so a
  `▸ thought` block appears where it used to be dropped silently.

- **Each thought in the chat is drawn where the model thought it.** Reasoning arrives
  round by round, and a turn now keeps every round's thinking as an ordered part of the
  turn instead of one block at its top: two rounds that thought are two `▸ thought`
  headers with the tool call between them, in the order it happened. A thought's header
  is `thinking` while the turn still runs and `thought` once it moves on, a leading
  bold `**Title**` line becomes the header's name. A session saved before this change
  keeps drawing its one reasoning block as it always did.

- **Completion opens a list.** In the chat's field and in the `:` line, two or more candidates
  open a list over the line by themselves: each row is the name and what it is (a command's
  description, a config key's value (masked at a secret-looking key) and meaning, an agent's
  description and its `recorded` / `unrecorded` / `changed since recorded` mark, a skill's description, a session's title). ↑/↓
  move the selection and ⇥ takes it; ⏎ takes it only after an arrow moved the selection (and then
  does not send), otherwise ⏎ sends or runs the line as typed.
  Esc closes the list and keeps the text until it changes. At most eight rows show, scrolled
  around the selection with a count (`3/41`), and the list keeps its height while you type.
  One candidate still completes inline with ⇥; with the list closed, ↑/↓ keep their jobs
  (history, earlier messages; `↓` opens the work strip). The `⇥ a · b` row of other candidates
  is gone.

- **Agents the assistant cannot start are visible, and `:config set` completes keys that are not set yet.**
  The assistant's list of agents ends with one line naming, by `@name` only, the agents found that you have
  not started (or changed since you did), so it can ask you to start one once. `/subagent @` and its
  completion mark each agent `recorded`, `unrecorded` or `changed since recorded`. `:config set agents.`
  offers `agents.maxAuto` and `ai.` offers `ai.taskRounds` on a config that sets neither: key completion
  walks the whole schema, and enum values complete too.

- **A subagent you started is woken by the end of its own background shell.** Like a session, it
  starts a turn when a shell its model started ends, while it is idle with no question drawn, under the
  session on screen, in its own auto mode and round cap, at most three times in a row without a
  message from you, and unless `ai.backgroundFollowUp` is false. The answer of a woken turn stays
  with the subagent for you (its row reads `answered`); it does not go to the assistant of the session. A task, and a subagent the
  assistant started, are not woken: their shells end with their run. The `run_command` and
  `shell_output` descriptions say so.

- **An agent never starts itself.** The conversation running an agent file, and every conversation
  below it, leaves that file out of the agents the assistant may start, and the `subagent` call for it
  is refused with a reply that says it already is that agent and should do the work itself. The
  check is by the file (its source and real path), so a child of one agent that runs another may start
  neither.

- **Background shells: the row of a shell the assistant started leaves once it has the end, and opening an ended row reads it.**
  When a request to the assistant carries the end of a shell it started, its row leaves the tree; the
  job stays in `/agents` with its output. A wake held back (the cap, another session on screen,
  `ai.backgroundFollowUp: false`) keeps the row until your next message carries the end. The row of a
  shell you started with `!cmd &` stays until you open it. ⏎ on an ended row opens its output, which
  reads it, and `x` there says there is nothing to stop; on a running row `x` asks to
  kill. The `run_command` and `shell_output` descriptions tell the assistant not to call `shell_output`
  in a loop to wait for the end, which comes to it by itself and usually starts its next turn.

- **Fix: commands started from the assistant see `NODE_ENV` as your shell has it.** The assistant sets
  `NODE_ENV=production` only while it loads its own modules (so React runs its faster build) and then
  puts your value back, an unset variable included. `!command`, `run_command`, background shells and
  plugin processes do not inherit `production`, so `npm install` run from the assistant installs
  devDependencies.

- **A background task's round cap is a setting, and a read-only task says why it cannot write.**
  `ai.taskRounds` (12 by default; 0 is no round cap, and then `ai.maxTurnTokens` bounds the task) sets how
  many rounds a task takes, an agent file the assistant started included; subagents and sessions keep
  `ai.maxRounds`. A write declined in a task started without `write: true` tells the model the task
  is read-only and can be started again with `write: true`, instead of the plain "must explicitly
  confirm". The `subagent` tool, `run_command` and the `shell` note say that a read-only task cannot run
  commands, that one with `write: true` asks you for each, and that long work with many commands belongs
  in the conversation or in an agent file.

- **Background shells: a command that runs on while the conversation goes on.** `!bun run dev &`
  (a trailing, unquoted `&`; `&&`, `\&`, quoted ones and `#` comments stay plain) starts one with your
  whole environment, and the assistant starts one with `run_command` and `background: true`, after the
  same y/n and under the same `shell.autoRun` and `shell.roots` rules. The assistant's call waits
  2 seconds and answers with an id (`sh-1`) and the lines so far; a command that ends sooner is an
  ordinary result (one that left a program running in its group has it stopped, and says so). `shell_output` reads a shell (new lines, `since`, `tail`, or `grep` for a literal,
  100 lines at most), `shell_kill` stops one of its conversation after a y/n (SIGTERM, SIGKILL after
  2 seconds; `shell.autoRun` frees it as it frees `run_command`) and `shell_list` lists them.
  `shell.maxBackground` (4) shells run at once and each keeps its last `shell.jobChars` (64000)
  characters. A shell is a row in the work strip's Shells tab (`sh-3 · bun run dev`, with its
  state and owner) and in `/agents` (`○ sh-3 · bun run dev · running 4m · 312 lines`): ⏎
  opens its whole kept output in the pager, `ctrl+d` in the strip, or `x` then `y` in
  `/agents`, stops it, and the last 20 ended ones stay in `/agents`. A shell's end (exit
  code, duration, last 20 lines) goes to the conversation
  that started it, as data, with a toast. The end of a shell the assistant started wakes it to a turn of
  its own only when the conversation is idle with nothing asked, the session is the one on screen, the
  turn runs under its own auto mode and round cap, and fewer than three such turns have run without a
  message from you. Leaving a session with shells running asks (`s` stop, `k` keep, Esc); `/clear` and
  the close of the subagent that started them stop them, quitting kills them, and shells that outlive a
  killed flow-assist are listed in a note at the next start, never stopped. The journal and `/export`
  record `job-start`, `job-out` and `job-end` by id.
- **The `repo` plugin carries a skill, `repo/change-discipline`.** Rules for a code change from
  the ticket to the merge request: find every consumer of shared code before changing it and
  list them in the merge request; keep the reach the behaviour had and widen it only on the
  person's word, preferring a parameter from the consumer; a ticket describes the problem and
  its acceptance criteria, not the place in the code; an open question stops the change — ask,
  or choose the existing behaviour and say so; a test for every "must not", at the consumer when
  the behaviour depends on it; nothing outside the task (formatter changes to other files, an
  altered environment); a review against the ticket before publishing.
- **Skills: instructions the assistant loads on demand.** A directory with a `SKILL.md` (a
  header with `name` and `description`, then the instructions; other keys are ignored, so a skill
  written for another assistant loads as it is) in the project's `.flow-assist/skills/`, in
  `~/.config/flow-assist/skills/` or listed by a plugin's manifest under `skills`. The system
  prompt lists the skills the assistant may load, and the `skill` tool returns one's text, or a file
  beside it, framed as the skill's own words. `/skill` lists them, `/skill <name> [text]` sends a
  turn with one loaded, and `/skill trust <name>` records one without loading it. Trust covers the
  skill's whole directory: a project skill asks at your first use and after any file in it
  changes, yours is recorded at your first use, a plugin's follows the plugin, and the assistant
  loads only what is recorded. A loaded skill's body is never stubbed or cut (a file beside it is cut at the tool-result limit), and a compaction summary
  names the skills that were loaded. An agent file's `skills:` key loads skills into the agent's
  first message. The journal records a person's or an agent's load as `skill-load`.
- **Agent files: a named subagent in a Markdown file.** A file in the project's
  `.flow-assist/agents/` (read only inside `shell.roots`), in `~/.config/flow-assist/agents/`
  or listed by a plugin's manifest under `agents` has a header (`description`, `params`,
  `tools`, `auto`) and a prompt with `{{param}}` places. `/subagent @<name> <arguments>`
  starts it (the last parameter takes the rest of the line, `name=value` works, a missing
  value is asked for) and `/subagent @` lists the files with their errors as `path:line`. It
  runs in the auto mode its file asks for, never above `agents.maxAuto` (`reads` unless you
  set it), and `tools:` narrows its tool groups, inherited by what it starts. A project file asks
  at its first start and after it changes; yours is recorded at your start; a plugin's follows
  the plugin. The assistant starts a file you have started with the `subagent` tool's `agent`
  and `args`, from a list in its system prompt. The journal records the file's path and hash.
- **A task or a subagent can ask its parent a question.** With `ask_parent` it asks one question
  and waits, its place given up as for a y/n (`asking` in its work strip row, `? <name> · asks
  its parent` in `/agents`); the answer is its tool result. A question from a task goes to the conversation its result would go
  to, whose assistant reads it as data in a turn of its own and answers with `answer_child` in that
  same turn, asking you first if it must (the child reads that answer fenced as the model's words,
  never as yours); with no answer by the end of that turn, or when that conversation
  closes or cannot take a turn (left, or `ai.backgroundFollowUp: false`), the asker is told to go
  on with its best assumption. A subagent you started asks you: the question is drawn in the field's place
  (only while the field is empty; with a draft, one line says it waits), after your own y/n and
  question, and Esc gives no answer, even after you typed (a number or a space is text);
  the assistant never sees it. The journal and `/export` keep
  the question and who answered it.
- **A task a subagent starts reports to that subagent, and the assistant reads results as
  data.** A child's result goes to the nearest session, or subagent you started, above it
  (a task above it is passed over); none open, it goes nowhere. A subagent that receives
  one runs a turn on it through a slot, once its current turn ends and together with your
  queued message, and when that turn read a result its answer goes up the same way; an
  answer to a turn that read only your message stays in the subagent (`answered`).
  `ai.backgroundFollowUp: false` keeps rows only, and a stopped child's result lands quiet.
  Whatever lands in an inbox, a result or a plugin's post, reaches the model in a frame
  that marks it as data and not your words, and the system prompt says so; you, the journal
  and `/export` see the plain text. A subagent you stop keeps the results that waited in
  its inbox as rows in its journal and export.
- **A subagent you start stays after its answer, and you can write to it.** Its first answer
  lands in the conversation as a `◆` message, as a background task's does; the subagent then rests (`idle` in its
  work strip row, `◦ <name> · idle` in `/agents`, `idle` in `/subagent`) with no slot and no timer, until you stop it
  (`ctrl+d` then `y` on its strip row, `x` then `y` in `/agents`, `/subagent stop`), `/clear`
  it, or flow-assist exits. A task, and a subagent the assistant starts, end with their answer.
- **`/subagent tell <number or name> <text>`** sends a message to a subagent you started. A
  resting one runs a turn of its own on it, with its original task in front of it, taking a
  slot for that turn like any job; a working one takes it at its next step. The answer to a
  message stays with the subagent: the row reads `answered` until you open it (⏎ on the row)
  and read it, and the assistant never sees it. A task, a subagent the assistant started and
  one that has ended refuse the message. A subagent's y/n in a later turn is asked as in the
  first. A prompt that begins with the word `tell` is read as this command, as one that
  begins with `stop` is read as the stop; put another word first to use it as a prompt.
- **A session left with a subagent in it stays open in the process.** It is not put away
  while a subagent rests, so coming back finds the subagent in the same conversation; the
  picker reads it `here` with the session's own status, and it is put away when its last
  subagent ends. Such a session says what lands in it while you are away as a put-away one
  does: its own unread answer (`● «title» finished — its answer is unread`) and a later
  answer of a subagent you wrote to (`● «name» answered — open the session to read it`),
  and it counts in the footer's `●` until you have read them. A subagent does not survive a restart; its journal and `/export` keep its
  conversation.
- **A subagent's journal says each answer.** The session's journal gets an `answered` line
  per answer of a subagent you started, and the `end` line when the subagent ends; `/export` draws `*Subagent «name» answered*` and, for one still
  resting, a block summarised `did not finish`.

- **The auto mode is saved with its session and said when it comes back.** A session left in
  `reads` or `all` opens in that mode again after a restart that continues it, with `/resume`
  and from the session picker, and the conversation gets one note, for example `auto: writes
  + commands — restored with this session` (worded as the hint line, with `shell.autoRun` as
  it stands then). A mode change is written the way other edits are, so a kill right after
  Shift+Tab keeps it. A session saved by an older version, or in `ask`, opens asking and says
  nothing; `/clear`, `/new`, a subagent and a task start asking. `shell.autoRun` is
  still needed for commands, and `web_fetch` outside the allowlist and `config_set` still ask.

- **A request to the model that fails for a reason that passes is made again.** A 429, 500,
  502, 503, 504 or 529, the same arriving as an error event in an Anthropic stream, and a
  connection that could not be made or was lost before the answer began are waited out and
  repeated, on both wires and in `/compact` and the automatic compaction, and in a model
  request a plugin or a tool makes itself (without showing the wait). A one-shot prompt
  says each repeat on stderr. A chat turn's status line reads `LLM 429 · retry 2/10 in 3 s`
  and counts down; a subagent's, a task's and a compaction's wait is a log line. Esc ends
  the wait and stops the turn. Nothing is repeated once the request has shown a word, a
  thought or a tool call, so an answer is never shown twice. After the last try the turn
  fails with the provider's words and `— gave up after 10 retries`.
- **`ai.retries` and `ai.retryDelay`** set how many times (10; 0 makes one request) and how
  many seconds apart (3, at most 60). A provider's `Retry-After` is waited instead, up to a
  minute.

- **A subagent's whole conversation is on disk, beside its session.** It keeps a journal of
  its own, `<id>.sub/<child>.log.jsonl` next to the session's, holding what a session's
  journal holds: what it was asked, its steps, its answer, every call with its result and the
  y/n it was given. A subagent started by another is in the same `.sub` directory; the
  `parent` field of each file's first line names the one above it. A background task has no
  file; its calls are written to the journal of whoever started it, so a task a subagent
  starts is in that subagent's file. A session with nothing saved yet gives its subagents no
  file, and their calls go to the session's journal, tagged, as a task's do.
- **A subagent's calls are not written into its parent's journal; the parent's `subagent`
  lines carry an `id`** naming the subagent's file. The session's journal keeps the start and
  the end of each subagent.
- **Deleting, pruning, sweeping and moving a session take its subagents' journals with it.**
  The `.sub` directory goes when the session is deleted from the picker, pruned beyond
  `sessions.keep`, or has its journal removed by `sessions.journalDays`, and moves when the
  session moves to another project. A `.sub` directory with neither a state file nor a
  journal beside it is removed at prune, unless that session's lock is held.
- **`/export` shows each subagent's conversation folded where it started.** Under the line
  that says a subagent started, a folded block named `<label> · <outcome>` holds its journal
  as a session's is drawn, with a block of its own inside it for each subagent it started. A
  journal that is not there is one line saying so.
- **A child names its assumptions in its result, and `ask_user` is not in a child's tools.**
  Where a task or subagent finds something open it makes a reasonable assumption and says
  which one; a round is not spent on a question that can only be refused. The one-shot
  prompt answers that nobody is there to ask.
- **⏎ on a subagent's or task's row, or on a live row in `/agents`, shows that child's
  conversation.** Its rows take the list's place, folded as the chat folds its own; PgUp/PgDn
  and the wheel scroll them, End jumps to the end, and the details key opens or folds all of
  them. The frame title names the path (`ƒ Flow Assist (big-model) · fix-tests › read-logs`).
  The hint row says what the node is doing (`⚙ <latest step>`, `⏸ waiting
  for a y/n`, `○ queued`), with `x stop · Esc back` on the right. Esc steps back and does
  not stop the child, landing in the field, where a y/n waiting anywhere in the tree is shown
  at once. `x` asks `stop <name> and N below it? y yes · n no` in the hint row, and `y` stops
  the node and what it started. The sessions key opens the picker; Ctrl+C never stops your conversation's turn from here
  and arms the exit; every other key, ⇧⇥ included, is swallowed, so nothing is typed, sent or
  queued. A node that ends
  stays on screen as it was, the hint row reading `ended: done` (or `failed`, `stopped`,
  `limit`, `empty`), until Esc; a node you stopped reads `ended: stopped` even if it had not
  begun. An ended row cannot be watched.
- **A y/n of the watched child, or of a node below it, is answered in the watch.** It is
  drawn at the bottom as the same block the conversation shows (`⚠ fix-tests › read-logs ·
  Confirm write: run_command`, `y yes · n no`) and answered by `y` or `n` alone, 600 ms
  after it appears and after your last key; ⏎ and Esc never answer it, and Esc steps back
  with the request still waiting. While one is up `x` is not offered and a stop question
  that was open is dropped, so a `y` means one thing. The oldest request of the tree, when it
  belongs to another node, is one line, `⏸ <name> waits for a y/n — Esc to answer`. The conversation's own y/n or question,
  the settings file's y/n included, ends the watch; the y/n waits the same pause.
- **A question of the conversation's own that arrives while another holder has the keys — a
  watch, a child's block — takes no key for 600 ms.** A ⏎ on its way there does not pick an
  option. With neither on screen a question takes keys at once.

- **`/agents` shows the whole tree.** In the conversation's place: the live nodes in tree
  order with the time each has spent, then the last twenty that ended with how they ended.
  `x` and `y` stop the node under the cursor, as the work strip's `ctrl+d` does; Esc closes
  it. A shell's row, live or ended, opens its kept output in the pager with ⏎. A subagent's
  y/n is not drawn or answerable while it is open.
- **A y/n of the conversation's own that arrives over a command's panel or a watch takes no
  answer for 600 ms.** A `y` on its way to the panel or
  to the stop question does not approve the write. It applies to every command's panel,
  a plugin's included; with neither on screen an own y/n is answered at once, as before.
- **`/subagent` starts a job beside the chat, and it may write.** `/subagent <prompt>` (or
  `/sub`) hands the prompt, as typed, to a subagent that works while you go on talking;
  its answer lands as a `◆ <label> finished:` message. `--with-context` first on the line
  hands over the conversation's summary (what `/compact` left) and nothing else of the
  history. `/subagent` alone lists the conversation's jobs, numbered (one that waits for
  your answer reads `waiting`), and the last twenty that ended; `/subagent stop <number
  or name>` stops one with whatever it started, and what it had written so far comes back
  as a `◆ <label> stopped:` message, with one toast and no follow-up turn. The model's
  tool for the same job is called `subagent`, not `background`; the jobs it starts are
  still tasks. A background job that is stopped says `stopped` and gives the text it had,
  where it read `failed: stopped`.
- **A subagent's writes ask you, in the conversation that started it.** Each write a
  subagent you started attempts (a command, a file change, a fetch off the allowlist)
  stops for your y/n. The request is drawn where you type, titled with the subagent's
  name, and answered with `y` or `n` alone, only on an empty line and only after a short
  pause (a key pressed as the block appears, as the chat gets the keyboard back, or right
  after another, types a letter instead); ⏎ and Esc never answer it. With text in the
  line, or in shell mode, one line above it says the subagent waits, and your text stays
  yours. It is not drawn under the plugins panel, and it does not undock a docked chat
  (the plan gives way, and on a terminal too small even so, a line names `/subagent stop`
  for it); a chat that is already a window shows it there. One request shows at a time, the oldest
  first, and your own conversation's y/n comes before them (when it takes the place of a
  subagent's block, its keys wait the same short pause). An open picker, panel or
  pager stays open: the request shows after it closes. A subagent that waits does not
  hold one of the places for running jobs. `/subagent --auto <prompt>` starts it in the
  auto mode `all`, and a command still asks unless `shell.autoRun` is on; the mode of the
  conversation you start it from never passes to a subagent. The assistant's `subagent`
  tool takes `write: true` for a task that may ask you the same way; without it a write
  is declined, and a task that cannot ask cannot start one that can. A subagent cannot
  ask you a question, and the y/n for a changed settings file is asked in a chat session only, never in a subagent.
- **A background task is a conversation of its own.** A task that runs out of its twelve
  rounds now says so at the end of its result (`stopped after 12 rounds — last: …`),
  where it read `finished:` with no output or a partial text. Esc during the turn that
  started a task no longer stops a tool the task runs, such as its `web_fetch`: a task
  has its own abort. `/clear` stops the cleared session's tasks
  (below). A task cannot `recall` the chat's bulky items.
  Two settings: `ai.subagentDepth` (2 by default, at least 1) is how deep a chain of
  tasks starting tasks may go, and the refusal names it; `sessions.maxRunning` (4 by
  default) bounds the tasks running at once to one less than it, three at the default,
  as before.
- **A task's result goes home, to the session that started it.** After `/new`, `/resume`
  or the picker's ⏎ while a task runs, its result is a row in the session it was started
  from — in that session's file and journal — not in the chat on screen, which gets only
  the toast, naming the other session (`⏳ <label> done — in «<title>»`, or `in an
  untitled session`), and no row and no `◆ N new`. A result that lands in a session you
  left starts no follow-up turn: it is read with the next message sent there (your own
  session still gets its follow-up, even behind an open picker). A task started by a
  task that has already ended delivers into the session too, not into whatever the chat
  shows. A session left while its tasks run stays open in this process, locked, until
  they end — another flow-assist process sees it `in use elsewhere` meanwhile; the
  picker shows it `here · working`, and ⏎ takes it back as it was, with its draft.
  `/clear` now stops the cleared session's tasks: a running one is stopped and says
  nothing on screen (the log says `[bg] <label> stopped with its conversation`), a
  delayed one is cancelled. `done` reads wider: a session whose last row is a background
  result nobody has seen reads `done` in the picker, and the chat's own row can read
  `this chat · done` (its own turn's status: its tasks are the `N in background` count).
  A task stopped by `/clear` or by the app exiting writes a `task-end` line into its
  session's journal, so a journal no longer ends mid-task without saying why, and reads
  as stopped, never as `failed`, on screen and in the log; `/export` shows it, with its
  time, as `*<label> stopped (clear)*` or `(exit)`.
- **Quitting stops every command still running.** At exit, a `!command` or a model's
  `run_command` still running in any conversation is stopped — its process group is
  killed — where before only a background task's was.
- **An open session picker follows a session held here as it is put away.** When a
  session you left while its tasks ran ends and is put away, its `here · working` row
  becomes the file's status without a key press.
- **A session you leave while it works goes on working, and waits for you if it needs an
  answer.** `/resume`, the picker's ⏎ and `/new` no longer refuse while an answer, a
  `!command` or a slash command runs. The session you leave goes on here, in this process,
  and stays locked — another flow-assist process reads it `in use elsewhere` — and the
  picker shows it `here · working`; ⏎ on its row or `/resume <n>` takes it back as you
  left it, draft and all. It is put away once nothing of its own is left — its turn, its
  background tasks, a y/n or a question, a queued message — and from then on its row reads
  its file's status (`done`, until you have seen the answer). A left session that reaches
  a y/n or a question waits, `here · waiting`, and says so once with a toast and a system
  alert: `⏸ «<title>» waits for your answer — a y/n` (`a settings y/n`, `a question`; `an
  untitled session` with no title); taken back and left again unanswered, it says so
  again. Keys typed in another session answer nothing there: you open it and answer. A
  left turn that is stopped or fails puts its queued messages into that session's saved
  draft, ahead of what you had typed there, where a turn on screen puts them back into the
  field. The turn's timer, the ↑ history and a `/memory` listing follow the session on
  screen: the timer runs again for a session taken back while it works, a message a left
  session sends mid-turn stays out of the new session's ↑ history, and a `/memory` listing
  is forgotten on a switch, so `/memory accept <n>` asks for a fresh one. A row of a
  session held here cannot be deleted or moved yet, and the picker says why: `"<title>" is
  still open here — it cannot be deleted until it is put away`. A `run_command` stopped by
  `^c` or at the exit names the key (`stopped (^c)`, `stopped (exit)`). **A limit:** Esc
  reaches only the session on screen — open the other one to stop its turn. Two things do
  not change: a plugin's news held for a turn's end still follows you to the new session
  on `/new`, and `!` while the assistant works is still refused.
- **The hint row says how many other sessions need you.** Under the chat's field it shows
  `⏸ N` — other sessions open here that wait for your answer — and `● N` — sessions you
  left that were put away with an answer you have not read; a part that is zero is not
  shown, nothing is drawn when both are, and the session on screen never counts itself.
  The count stays on the row while a turn streams. `● N` goes down when you open such a
  session here or delete it, and, the next time you open the session list, for one that
  another flow-assist process took, that was read elsewhere or whose file is gone; a
  session moved to another project stays counted. A session you left that finishes its turn says so once, by a toast
  only and no system alert: `● «<title>» finished — its answer is unread` (`an untitled
  session` with no title); one left already at rest says nothing, and a background task's
  result is named by the task's own toast (`⏳ <task> done — in «<title>»`) and adds no
  second one. `N in background` now counts the running turn of a session you left, as one
  more. The note that the memory record is missing (`<path> is missing — no memory fact is
  sent until the next start, which accepts every fact stored then; /memory lists them`) is
  said again in the session on screen when it was first said in one you had left. Two
  limits: with the chat folded away there is no hint row, so the toasts (and the alert of a
  session that waits) are the only signals; and the `●` count does not survive a restart —
  the picker's `done`, read from the files, does.
- **A session taken back while it is still open here keeps its view.** A session you left
  while it works or waits (`here · working`, `here · waiting`) now comes back through the
  picker's ⏎ or `/resume <n>` with its unfolded blocks and its notes mode as you left them,
  at the line you were reading — still the same line when rows arrived meanwhile — or at
  the end if you were there, and with the caret where it stood in your draft; before, it
  came back folded and at the end. **Limits:** a session that was put away while you were
  elsewhere comes back as any saved session does, folded and at the end, since none of this
  is saved in its file; and a draft that grew while you were away — a stopped or failed turn
  puts its queued messages ahead of it — comes back with the caret at its end.
- **What a turn calls belongs to its session, not to whatever is on screen.** A settings
  file changed outside flow-assist is asked about in one session at a time: while a
  session you left holds that y/n, the one on screen does not ask it too, and a change
  answered or taken in another session meanwhile is not asked again. The answer is checked
  against the file once more, and one that comes too late changes nothing and says `<file>
  was already answered, or changed again since — nothing done here.` A turn of a session
  you left opens no screen, because the screen is showing another session: `ui_open` and a
  plugin's `host.open` are refused there (`this session is not on screen — the person is
  in another one`), and a screen that session had waiting for its turn's end is dropped
  when you leave it. A background task still opens none; the follow-up turn its result
  starts in its session is that session's own turn, not background work, and may open one
  — after a task started by another task it was refused. A message or a note a plugin's
  tool posts into the chat goes to the session whose turn called the tool, on screen or
  not, and to the session on screen once that one is put away.
- **A duration is shown in whole seconds.** The turn's timer, a command's line, the
  `Ran N commands` head, a recall stub and `/export` read `<1s`, `12s`, `3m 5s` and,
  past an hour, `1h 2m`, where they showed tenths (`12.4 s`).
- **The one-shot prompt prints its answer once, and says when it stopped at a limit.**
  `flow-assist "<prompt>"` no longer streams: the steps it takes and the answer as it is
  written are not printed, and the answer comes once, when it is done — a script piping
  the one-shot sees no streaming. `ai.maxRounds` and `ai.maxTurnTokens` now bound it as
  they bound the chat, and a turn stopped by one says so on stderr and exits with code 2
  (a failure stays code 1). Its model is now told what the chat's is: the language and
  the short `Next:` line before a tool, who it is talking to, and the memory's index. It
  is not offered `background`, `subagent` or `remind`, which have nothing to deliver to
  without the app — nor is a model run a plugin's tool starts inside it — and its `todo`
  plan is its own. An empty prompt (`flow-assist ""`) is
  refused with code 1 instead of being sent. A failure or a limit it says on stderr, and
  an error thrown before the turn starts, has a known secret replaced by its mark, as
  the chat's lines and the `--allow-writes` line already do. A settings file changed on
  disk while it runs is said at the end in one line (`settings file changed outside
  flow-assist — not applied`) and not applied; the exit code is the turn's.
- **A known secret no longer shows in part where a long step or a plugin's error is
  printed.** A turn stopped at `ai.maxRounds` or `ai.maxTurnTokens` names its last step
  cut to 80 characters; the step is now redacted before it is cut, so a secret the cut
  went through is its mark rather than its first characters — in the chat's "stopped
  after … · last:" line, in the session journal's record of the stop, and in the note
  that tells the model where it stopped, as in the one-shot's limit line. The loader's
  lines are redacted as well: `[plugins] skip <name>: <why>` for a plugin that fails to
  load, `builtin skipped`, and what a plugin in another language says — on stderr and in
  the app's log alike.
- **Bun 1.4.** The host is developed, tested and compiled on Bun 1.4.2; `engines`
  asks for 1.4 or later. The compiled binary needs no Bun on the machine it runs on.
- **The assistant opens a plugin's screen when you ask.** "Open the tutor" used to get
  "I cannot open anything" — the assistant knew a plugin's tools, not its screens or the
  key that opens them. Now every message tells it each plugin's screens, the key you
  press and how it opens one, and `ui_open` opens a plugin's entry screen; a board or an
  issue opens through the plugin's own tools. Opening asks no y/n, never happens over
  your typing or a question waiting for you — it waits for the end of the turn and says
  so — and never reaches `:plugins`, `/mcp`, the sessions or the settings, or a plugin
  you have not trusted or have disabled. A plugin in another language opens at its entry,
  as its key opens it.
  **For plugin authors:** declare your screens in `screens` — the entry screen and any
  other with the params it takes, each with an `open` that sets your state — and open
  them from your tools with `host.open(screen, params)`, whose answer is a sentence to
  return as the tool's result; name those tools in the screen's `tools` so the model
  uses them (docs/plugins.md, "Screens the model can open"). Optional, so the host API
  number stays; check `host.open` is there before calling it.
- **`:plugins`: the plugins, their states and what you can do to them.** `:plugins` on
  the `:` command line lists every plugin with its version, its state — `active`,
  `starting…`, `skipped: <why>`, `missing settings: …`, `not trusted`, `disabled` — and
  what it brings (tool groups, tools, keys). It works with the chat closed, which makes
  it the place to look when a plugin is broken; `/plugins` in the chat opens the same
  list in the chat's frame. ⏎ shows a plugin's details (its ranges, why it was skipped,
  its settings with the missing ones marked), `t` its tools, `r` restarts a plugin in
  another language, `d` disables or enables one — disabled, its tools leave the
  assistant at once and its screens and keys go at the next restart; its link waits in
  `plugins-enabled/.disabled/`, still installed, `plugins ls` says `disabled`, and its
  trust is forgotten, so enabled again it waits for `y` — and `y` trusts one, showing
  where its link leads (both places when it moved) and waiting for a second `y`. Every
  plugin the list loads is checked for trust again and loaded from where it was trusted:
  a link a command moved meanwhile loads nothing. A start loads each trusted plugin from
  that place too, never through its link again.
  Installing, removing and updating stay `flow-assist plugins …`.
  **For plugin authors:** nothing to change; the person can now disable your plugin
  while the app runs (docs/plugins.md, "Where a plugin lives").
- **A tool a plugin takes away is gone for the rest of the run.** A plugin that dropped
  a tool while the app ran (a server turned off or gone) left it callable by its name: a
  model that had seen it could still run it. Now such a call never runs, and the model is
  told why — `<tool> is gone — <plugin> removed it`. After `/mcp remove`, a call from the step already running is told the
  server was removed by you, not that it came back and should be called again.
  **For plugin authors:** a tool group may say for itself why its tools went, with
  `gone: () => string | null` (docs/plugins.md); your `exec` is no longer called for a
  tool you took away — an older host with the same API number still calls it, so keep
  answering there. The host API number is unchanged.
- **The examples show what a plugin can do now.** `examples/notes`' command is
  `notebook`, marked `chat: true`, so it answers `/notebook` in the chat with a note as
  well as `:notebook` on the command line (the chat's own `/notes` keeps its name); its
  block's `✎` marker is `chrome`, so a drag copies the note alone; and its `file` key
  says why it carries no mark for the model. `examples/remote-login` writes who signed
  in to `host.store`, which the app's other plugins read. docs/plugins.md, its wire
  transcript and `@flow-assist/remote`'s README match them, and a test holds both
  examples' manifests to this host. **For plugin authors:** nothing changes in the
  contract; copy from the examples again if you started from them.
- **The bundled `gitlab` and `repo` plugins declare no dependencies.** Their stale
  flowtty alpha.2 and zod devDependencies and their lockfiles are gone: their sources
  import only Node's modules, and `repo`'s tests take zod from the host's checkout, as
  `mcp`'s do.
- **flowtty 1.0.0-alpha.37: Shift+Enter starts a new line.** The TTY backend asks the
  terminal for the kitty keyboard protocol, so in kitty, Ghostty, WezTerm, foot,
  Alacritty and iTerm2 3.5+ Shift+Enter is its own key and breaks the line; the hints
  name it first, `⇧⏎/⌥⏎ new line`, since Terminal.app still sends it as Enter. Alt+Enter
  and backslash-then-Enter work as before; docs/usage.md says which works where. In
  those terminals Esc arrives at once, and Ctrl+[, Ctrl+I and Ctrl+M are keys of their
  own rather than Esc, Tab and Enter — nothing in the host was bound to them. A
  `ScrollBox` around a focusable flowtty field reveals it only when a click moves
  flowtty's own focus onto that field — Tab goes to the host in a plugin's screen, not
  to flowtty — and while the focused field grows; mounting and auto-focus move
  nothing, and a scroll the person made is never undone.
  **For plugin authors:** declare `"flowtty": ">=1.0.0-alpha.37 <1.0.0-alpha.38"` — a
  manifest still declaring the alpha.36 range is refused as incompatible. The host
  API number is unchanged.

- **A plugin loads only when you trust it, and a memory the app did not write is not
  sent.** A command could leave something the app trusts at its next start — a link in
  `plugins-enabled/`, which runs with the app's rights, or a file in the assistant's
  `memory/`, which rides in every later request. Now the app records what it put there
  itself. A plugin in `plugins-enabled/` that you did not install or trust is not
  loaded; the start screen and the log say `not trusted — flow-assist plugins trust
  <name>`. `plugins install` trusts what it installs, the new `plugins trust <name>`
  trusts a plugin linked by hand or by an installer script, `plugins remove` forgets
  it, and `plugins ls` marks an untrusted one. Trust is the plugin's name and where its
  link leads, so updating it in place keeps it. A link that now leads elsewhere shows
  both places on the start screen, and `plugins trust` shows both and asks first
  (`--yes` answers for you). A plugin's name is letters, digits, `.`, `_` and `-`; any
  other entry is refused. A plugin the assistant installs is not trusted until you run
  `plugins trust`, whatever was trusted under that name before; a link that is gone is
  forgotten at the next start, though where it led is kept, so a link put back
  elsewhere still shows both places and asks. `plugins install` from your terminal
  says `installed and trusted`.
  A memory fact changed or added outside the app is left out of every request, of a
  plugin's list and of `MEMORY.md`, and shown in `/memory` as `changed outside
  flow-assist` together with the line a request would carry for it; `/memory accept <n>`
  (or `all`, which is only what that listing showed) sends it again as the listing
  showed it, and refuses if the file changed since. A memory record deleted while the
  app runs sends no fact until the next start, and the chat says so. A `memory.json` that turns up after the first start is moved into files as
  before, but its facts wait for `/memory accept` too.
  The first start after upgrading — with no record yet — trusts the plugins already
  enabled and accepts the facts already stored, once, and the start screen names the
  plugins; a plugins or memory directory first met after that starts with nothing
  trusted; a deleted record makes the next start a first start again, and its screen
  says so. A record that cannot be read trusts nothing, and the start screen says how
  to go on. From a command the assistant runs, `plugins trust` is refused and nothing
  is recorded. Like the settings guard, this stops accidents, not a command set on
  getting round it — docs/safety.md says where it stops.
  **For installer scripts:** one that unpacks each version into the same
  `plugins-available/<name>` and links `../plugins-available/<name>`, without the binary,
  keeps an updated plugin trusted; a plugin new to that install needs
  `flow-assist plugins trust <name>` once.
- **A background run and the one-shot prompt read the project's instructions once per
  directory.** Both built the `## Project instructions` section through a closure that
  walked the directory and reread every `AGENTS.md` again before every round, even when
  the shell had not moved — up to twelve reads for a twelve-round task, and a file
  edited mid-task could change the prompt under a running round. They now read it once
  when their shell's directory is set and keep it until `cd` moves it, the same rule
  the chat's own reading follows.
- **A block scrolled to its top starts under the pinned question, not behind it.** A
  run of steps, a command's output, a trail of calls or the reasoning, opened to its
  first row, landed that row on the very top of the conversation — where the pinned
  question is painted over it once the list is tall enough to pin. The rule is the
  same for every kind of block; closing one still leaves the eye on the exact screen
  row it was on.
- **The screen is drawn at once.** The app waited for every plugin before its first
  frame — a plugin in another language until its process had started and answered, the
  `mcp` plugin until every server had — which cost one and a half to three seconds at
  every start, more with a slow server. Now it draws straight away (about 0.2 s here),
  and the start screen says what is still on its way, `starting: tutor, mcp…`,
  until each has joined or failed. A plugin that joins brings everything with it — its
  line on the start screen and the key that leads in, its keys, screens, commands and
  tools — without a restart and without touching the chat; one that fails is a
  `[plugins] skip …` line in the log, as before. An MCP server's tools join as it
  answers. A message sent before then runs with the tools there are, and gets the new
  ones from its next step; a write among them still asks. A plugin that joins late takes
  its place in the enabled order, and a tool name the model already has stays with its
  tool: a late plugin's tool of the same name is offered as `<plugin>:<name>`, said in
  the log. What a plugin's process writes to stderr while it starts goes to the log
  (`L`), no longer to the terminal after the app ends. Quitting while a plugin is still
  starting stops its process too. The plugins also load side by side rather than one
  after another. `/mcp restart` of a server whose entry is invalid (both `url` and
  `command`, say) now says why in the log instead of nothing. The one-shot prompt (`flow-assist "…"`) still
  waits for every plugin and server before it asks the model.
  **For plugin authors:** a builder that waits on someone — a server, a process —
  returns at once and sets `ready`, a promise that settles when it is done waiting; the
  app names the plugin as starting until then, and the one-shot prompt waits for it. Its
  tools join through `toolsChanged`, which now reaches a turn already running from its
  next round. An addition: the host API number is unchanged.

- **flowtty 1.0.0-alpha.35.** A wheel flick over a run of identical reports in one
  read is now one `wheelup` / `wheeldown` key with a `count` — the run's length,
  absent for a lone notch — instead of one key per notch. `ScrollBox` and
  `ScrollList` scroll `wheelStep × count` on their own; the chat's own wheel path,
  taken while a docked chat is not focused, honors `count` too.
  **For plugin authors:** declare `"flowtty": ">=1.0.0-alpha.35 <1.0.0-alpha.36"` — a
  manifest still declaring the alpha.34 range is refused as incompatible. The host
  API number is unchanged.
- **What the assistant said between its tool calls opens in the conversation, however
  long.** A click on a folded run of steps taller than the conversation put it in the
  pager, in the conversation's place, until Esc; now it opens where it is, read beside
  the rest. The pager reads one thing: a background shell's kept output, opened with
  `⏎` on its row in the work strip or `/agents`.
- **Back to the end of the conversation in one step.** Scrolled up — or with a long
  answer resting at its first line — a `↓` sits in the conversation's bottom-right
  corner, `↓ new` once something has arrived since. A click on it or End brings the
  conversation to its end (with text after the caret in a draft, End still moves the caret);
  `config set keys.toEnd <key>` moves the key.
- **`stopped (Esc)` is the last line of its turn.** A turn stopped while a command's
  block (or another tool's view) was the newest thing in it drew the label above that
  block. The label now stands under everything the turn did — a call that was still
  running at Esc and finished included, its ✎ above the label when it wrote. The same
  holds for a failed turn and one that stopped at `ai.maxRounds`.
- **The caret stands where you are, after a CJK character or an emoji too.** In the
  chat's field the caret was drawn one cell off for every wide character before it;
  the session picker's rename and filter fields could draw it on half of an emoji. The
  pinned question and the y/n block's capped text are cut between characters, never
  through an emoji.
- **A colon typed or pasted into the `:` line stays.** `:config set ai.baseUrl
  https://…` kept `https//…`: every `:` typed while the line was open was dropped, and
  a paste did not reach the line at all. Now `:` opens the line when it is closed and
  is a character once something is typed (on an empty line it still does nothing); a
  paste goes in whole, its line breaks as spaces.
- **Typing and scrolling in a long conversation are lighter.** A key typed into the
  field no longer draws the conversation above it again — the rows in view are left
  as they are, while an answer is being written too — and a wheel step draws only the
  rows that come into view.
- **`:perf` says how fast the app answers.** Every frame is counted by the input that
  led to it — typing, the wheel, another key or click, or none (a redraw) — and `:perf`
  reports the median, p95 and slowest wait from the input to the screen for each, over
  the last 200 frames, into the log, with the p95s in the toast. A frame slower than
  50 ms leaves one line in the log with what it cost, at most one a second (the slow
  frames in between are counted into the next line).
- **flowtty 1.0.0-alpha.34.** Scrolling and typing in a long conversation are
  lighter: a re-render no longer re-applies the layout of every box it touched, only
  of the boxes whose layout changed, so a wheel flick or a keystroke no longer lays
  the whole visible part of the conversation out again.
  **For plugin authors:** declare `"flowtty": ">=1.0.0-alpha.34 <1.0.0-alpha.35"` — a
  manifest still declaring the alpha.33 range is refused as incompatible. The host
  API number is unchanged.
- The README is short; the manual lives in docs/usage.md, docs/safety.md and
  docs/config.md.
- **What a click acts on shows it under the pointer.** A fold line in the chat — a
  turn's `▸ N tools`, a folded run of steps, the thinking header, a command's line and
  its `… N lines cut` — is underlined while the pointer is over it, the look flowtty
  gives its own pickers; the answer, your message and an open block's text never
  change. The session picker's rows and a command panel's (`/mcp`) are underlined the
  same way, and a click on one puts the cursor there (⏎ still opens). A plugin's
  flowtty pickers underline their rows too. Moving the pointer redraws only the row it
  enters and the one it leaves. On with the mouse; `config set ui.hover false` keeps
  the mouse without the motion reports (takes effect on restart).
- **flowtty 1.0.0-alpha.33.** A box can take a click itself (`onClick`), and
  flowtty's pickers do: a click on a plugin's list row moves the highlight there, on a
  multi-select row or a checkbox toggles it, on a dropdown opens it. Such a press is
  taken before any key handler, so the host tells the chat where it landed itself — a
  click on a plugin's list in the docked layout still moves the keyboard to the plugin.
  A remote plugin's list or dropdown sent without an `id` no longer throws when clicked
  or moved through: nothing holds its value, so the change goes nowhere. Two new key
  names, the pointer moving and leaving the window, get short caps.
  **For plugin authors:** declare `"flowtty": ">=1.0.0-alpha.33 <1.0.0-alpha.34"` — a
  manifest still declaring the alpha.31 range is refused as incompatible. The host
  API number is unchanged.
- **The assistant reacts when background work comes back.** A background task's result
  waits until the answer being written ends — it never cuts into a turn — then lands in
  the chat, and the assistant takes it up: in one turn for everything that came back
  together, or in the turn of a message you had queued, which it reads with them. A
  draft in the field stays put and a closed chat still gets the turn (with `◆ N new` and
  a notification); a y/n or a question waiting for you holds the results until you
  answer, and a turn you stop — or one that stopped at a limit, keeping its `⏎ continue`
  — lands them without a new turn.
  `config set ai.backgroundFollowUp false` keeps them as messages only.
- **Known secrets never reach the assistant or the records.** Every token the app
  knows — the variables the config names (`${VAR}`, `ai.tokenEnv`), any variable whose
  name says it is a token, key, secret, password or cookie, a credential written into
  the config — is replaced by `‹secret NAME›` in tool results, command output (streamed,
  a token split across chunks included, and base64 or URL-encoded forms too), views, the
  assistant's answer, what a plugin says in the chat (notes, `/mcp`'s list, toasts) and
  the log, before it is sent, drawn, saved or journaled. An MCP header that names a
  variable counts as it is sent.
- **The assistant's commands start without your tokens.** `run_command` starts with every
  secret variable the app knows taken out of its environment and says which, by name,
  once per conversation; `shell.passEnv` (yours to set, never the assistant's) lists
  the ones a command may see. Your own `!command` keeps the whole environment. Like the
  redaction, this stops accidental exposure, not a command written to find a token
  (docs/safety.md says how one could); running commands unasked stays your trust decision.
- **A settings file changed behind the app's back is asked about, not applied.** The
  app remembers the settings it accepted; a change to `config.local.json` or
  `config.json` it did not make — a command's, another terminal's, an edit while it
  was off — leaves it on the accepted settings, and the chat asks `… changed outside
  flow-assist — apply? (y/n)` with the keys that changed. Yes applies it; no puts the
  accepted settings back and keeps the change beside the file as `.rejected-<time>`,
  so a restart or a crash never brings it in. A one-shot prompt or a `config` command
  refuses a changed file and says why. A `flow-assist config set` the assistant runs as
  a command writes the file but still waits for your yes.
- **A shell run is marked by how it ran, not by `$`.** The console block, the y/n and
  the tool trail for `run_command`, the pager and `/export` now draw `!` for an
  ordinary run and `‼` for an interactive `!!` one — the same two characters the
  field's own prompt already used at bang level 1/2 — so the screen and what the model
  is told (the recall stub, the `--allow-writes` stderr line) always agree.
- **An MCP server that is not there at start is tried again, not dropped for the run.**
  A server that fails to connect — a gateway that answered 502 just then, an IDE not open
  yet — or drops later (refused, reset, a gateway's 502/503/504, a process that exits;
  a call that times out or gets another 5xx or a 404 stays that call's error while the
  server answers a ping, and a session the server forgot is started anew and the call
  made again) is tried again in
  the background after 5 s, 15 s and 60 s, then
  every 5 minutes. When it answers, its tools join at your next message with no restart,
  and the chat says `[mcp] <name> connected — N tools`. A 401 or 403 is not tried again:
  the reason says it is the token. A server started as a command that exits is started
  again the same way.
- **`/mcp` shows the MCP servers and changes them from the chat.** A list in the
  conversation's place — each server's transport, state (`connected · 23 tools`,
  `failed — HTTP 502 · retrying in 12 s`, `disabled`) and read-only count — with keys to
  disable or enable one at once, restart it or see its tools; `:mcp` says it in a line.
  `/mcp disable|enable <name>` is saved (`--session` for this run only), `/mcp restart`
  tries now, `/mcp add <name> <url | command…>` and `/mcp remove <name>` edit
  `config.local.json`, `/mcp tools <name>` lists a server's tools. Headers and env are
  never taken from the chat — they hold secrets; `config set` sets them.
- **For plugin authors:** a command with `chat: true` is also the chat's `/name`; it may
  say a note (`ctx.say`), open a panel with keys of its own (`ctx.openPanel`) and
  complete every word of its argument (`complete(words)`). `host.services.chatNote` (a
  note drawn with the plugin's name), `setConfig` and `unsetConfig` (the plugin's own
  settings only) are new services.
- **For plugin authors:** a plugin whose tool groups change while the app runs sets
  `tools` on its plugin object and calls `toolsChanged()`, handed to its builder.
- **The session picker can move a session into the current project (`^p`).** Its state
  file and journal move under the current project's mirror directory, its `project`
  field is rewritten, and an empty source directory is cleaned up. Refused for a
  session another process holds, this chat's own open one ("switch away first"), or
  one already in this project.
- **`/cd <dir>` moves the shell's directory yourself, without asking the assistant.**
  It follows `!cd`'s own rule (free to go anywhere with no `shell.roots` configured,
  held to them by the real path otherwise), Tab completes to directories inside the
  roots only, `/cd` alone goes back to the starting directory, and `/cd -` to the one
  before the last move.
- **The shell starts where you started flow-assist, not always in the first root.**
  Started inside a project already under a `shell.roots` entry, commands, the project's
  own `AGENTS.md`, the session and every memory fact now land in that project, not in
  the root's — started outside every root, the first one still takes over, and the chat
  says so once at start-up. `/clear` and `/new` return to that same starting directory,
  and a background task now starts where its parent conversation's shell currently is,
  never at that default.
- **The assistant has a workspace of its own per project.** Drafts, notes, plans and
  findings it was asked to keep go to `artifacts/` in the project's agent workspace
  (`projects/` in the config directory, under a mirror of the project's path), written
  with `workspace_write` and read back with `workspace_read` / `workspace_list`. A write
  there asks no y/n — nothing of yours is touched — and is shown in the chat as a change
  naming its path and kept in the session's journal; nothing outside the workspace can
  be reached through these tools, a link included, and a file read back is the
  assistant's own earlier note, never your instruction. The `repo` plugin's `write_file`,
  refused outside its roots, now names the workspace as the place for a draft.
  `/workspace` lists this project's workspace and `/workspace <path>` shows a file of it
  in the chat — to you only, it is not sent to the assistant.
- **The memory is kept per project, as files, and only its index is sent.** Each fact
  the assistant remembers is a file of its own — `memory/<id>.md` with a name, a
  description and a type — in the agent workspace of the conversation's project, or in
  the global one for what holds everywhere (`scope: "project" | "global"`, project by
  default), with `memory/MEMORY.md` indexing them. The system prompt carries that index,
  a line per fact, framed as the assistant's own earlier notes rather than your
  instructions; it reads a fact in full when its line matters. A fact written in one
  project never reaches another's prompt. `/memory` lists this project's facts and every
  project's, and `/memory forget project|global|all` empties either. The memory an older
  version kept in `memory.json` moves into the global workspace on the first start —
  once; the old file is kept as `memory.json.migrated` — and a note says how many facts
  moved, so ones that belong to a single project can be moved there.
- **The plan is drawn in its own order, with checkboxes and no numbers, and says what
  is being worked on.** Items used to be listed by state with a number beside each —
  numbers the assistant and you read differently, and a new plan could start at 6. Now
  the plan keeps its order, shows flowtty's checkboxes (☐ pending, ⊟ in progress, ☑ done)
  and no numbers; the assistant names items by an id of their own (`t1`, `t2`, …, new
  for each plan) or by their text. When it works with nothing marked in progress, it is
  reminded once in the turn to mark the item it is on.
- **The session list says what each session is doing.** A word on each row: `this chat ·
  working` while an answer or a command runs in this chat, `in use elsewhere` for one
  another flow-assist process has open, and `done` for a session whose last answer came
  while the chat was closed and has not been seen since — opening the chat on it, or
  opening it in the chat, marks it seen.
- **Sessions are kept per project.** A session belongs to the project it started in —
  the git repository holding the shell's directory at its first message, when it lies
  inside the `shell.roots` entry holding that directory (a root that is a whole
  workspace keeps each repository a project of its own); that root when no repository
  lies between it and the directory; outside every root the nearest repository — and its
  files live under a mirror of that path, `sessions/Users/me/app/<id>.json` with its
  journal beside it. A start continues the current project's newest session, and in a
  project with none yet starts a new one and says where the others are; `/sessions`
  opens on the current project's sessions and Tab shows every session, grouped under
  each project's path; `/resume` numbers the current project's only. `sessions.keep`
  (50) counts per project. Sessions saved by an older version load where they are, as
  sessions with no project, and are never moved.
- **A plugin that asks the model something no longer lets it write.** A plugin's
  `chatLLM` — and a remote plugin's `host.chatLLM` — ran every write the model called
  without asking you. Now each write there is declined unless the plugin asks you
  itself (a JS plugin passes its own `confirmWrite`; a remote plugin cannot, so its
  writes are always declined).
- **A one-shot prompt no longer runs writes without asking.** `flow-assist "<prompt>"`
  has nobody to answer a y/n, yet it ran every write the model called — a command, a
  file edit, a tracker change — so one instruction planted in a page or a ticket it read
  was a command run on your machine. It now declines each write and the model is told
  you can do it in the chat; reads run as before. `flow-assist --allow-writes "<prompt>"`
  lets writes run, each said on stderr as it runs; `config_set` and a `web_fetch`
  outside `web.allowlist` are still declined.
- **`tools_load`'s `group` accepts a tool's own name.** A `group` that names no group
  is read the way `names` already reads one: a tool's own name, qualified
  (`<group>:<name>`) or bare, loads that tool instead of erroring, and the answer says
  it loaded the tool.
- **A recovered tool trail is yellow, not red.** The trail's header and a folded run's
  `✗` mark now take red only when a failed call was never followed by a later,
  successful call of the same tool; a failure the model went on to retry
  successfully draws yellow instead. A write shows as `✎` in whichever of these
  colours applies — it no longer turns the trail yellow on its own.
- **`ctx N%` climbs with a long turn instead of jumping once at the end.** Each round
  of a turn already reported its usage; now the reading is drawn from it right away,
  so you see the context fill up round by round rather than only when the answer
  arrives. A provider that reports no usage still shows the estimate.
- **A message you send while the assistant works reaches it after the current step.**
  It used to wait for the whole turn to end, so a correction arrived after the work it
  meant to steer. Now it goes in between two rounds of tool calls, as your message, and
  the assistant carries on with it in view; the line over the field says `reaches the
  model after this step`, ↑ still takes it back until then, and ⇥ on the empty field
  holds it for the end of the turn instead.
- **Long work is no longer cut off at 64 rounds, and carrying on is one key.** A turn
  may take 150 rounds (`ai.maxRounds`; 0 is no cap) and spend 2,000,000 tokens across its
  requests (`ai.maxTurnTokens`, counting each prompt without the part read from the
  provider's cache, plus the answer; 0 is no budget) — whichever comes first ends it.
  The chat then says where it stopped — `stopped after 150 rounds (ai.maxRounds) —
  ⏎ continue · last: <the last call>` — and Enter on the empty field sends "continue", so
  you no longer type it.
- **A tool call the model writes as text is asked for again instead of ending the
  turn.** Some models now and then write their call as text in the answer — DSML,
  `<tool_call>`, `<function_calls>` — so nothing runs and the turn stops on raw markup.
  The chat now tells the model once that its call was written as text (naming the tools
  it has when it named one that does not exist) and gives it another round; the screen
  shows a dim `tool call written as text — asked again` in place of the markup, and the
  markup is never kept in the conversation. A second such answer in a row ends the turn.
- **The chat compacts the conversation by itself before it overflows.** Before a request
  that would pass 80% of the context window, the chat folds the conversation into a
  handoff first — the same as `/compact`, with its row marked `── compacted · auto ──` —
  and then sends. It happens between two requests, never between a tool call and its
  result, so a long turn can compact in its middle and carry on from where it was.
  `ai.autoCompact.threshold` moves the point (0.5 to 0.95 of `ai.contextWindow`), and
  `config set ai.autoCompact.enabled false` leaves compaction to `/compact` alone.
- **`/compact` writes a handoff for the model that goes on, not a reply to you.** The
  summary comes in fixed sections — the goal, what is done (with commits, paths and the
  commands that worked), what is in progress and its exact next step, the open
  decisions, the facts learned — with no question to you and no pleasantries, so the
  assistant keeps its place after a compaction. It is made from the whole conversation
  rather than its last thirty messages, and it replaces the previous summary instead of
  piling up after it: the model is shown the old one and carries forward what still
  holds. A summary that comes back without the sections, or far too short for what it
  replaces, is asked for once more; if that fails too the old summary is kept with the
  new text and the `── compacted ──` row says `incomplete, previous kept`. Tool-call text
  a model wrote by mistake (`<tool_call>`, DSML and the like) never reaches the summary.
- **A command block keeps the whole command.** The command a person or the model ran
  is kept whole, up to 16 KiB rather than the old 300 characters, its own line breaks
  included: a folded row still cuts it (reserving room for the duration and the
  outcome first), but the opened block never does, wrapping each of its lines across
  its own rows instead — up to eight of them, past which a dim note stands in for the
  rest, so a long command can never push the output or the outcome out of the block.
- **Interactive mode (`!!`) draws as one glyph, and a command's marker says how it
  ran.** `‼` (U+203C) replaces the two-character `!!` in the prompt and on a running
  interactive command's own gutter marker. Every command's marker is dim while it
  runs, then turns green on exit 0 or the error colour otherwise.
- **Every session keeps a journal of everything that happened in it.** Beside the
  saved session, `sessions/<id>.log.jsonl` records each row you saw; each tool call
  when it starts, the y/n you answered, and when it ends, with its whole arguments and
  result (not the cut the model was given — and for a tool that frames its answer, such
  as an MCP server's, the data behind the frame); the calls of the background tasks
  it started, under each task's name; each `/compact` with its summary — line by line
  as it happens, so a crash loses nothing, and never trimmed: a long session's
  beginning is no longer lost. A command — yours or the assistant's — is recorded
  when it starts, with its whole output as it arrives (up to 8 MiB per command, more
  than the screen and the assistant keep), and its exit when it ends. A journal lives exactly as long as its session;
  `sessions.journalDays` (0 by default) removes one not written to for that many
  days, and the session says so in a note. `/export [path]` turns it into a markdown
  document to read — each tool call folded with its arguments and result, the
  summaries in place — in the shell's directory unless you name a path, never over a
  file that is there. The saved session itself counts its limit of 400 in messages of
  the conversation: the blocks of the commands the assistant ran have a smaller limit
  of their own (100), so a session that runs many commands no longer loses what was
  said twice as fast. The model's side of it is cut where a turn begins, never between
  a tool call and its result — a cut there left a session the Anthropic API refused on
  the next message after a restart.
- **Commands can run without asking, when you say so twice.** `config set shell.autoRun
  true` together with `/auto all` (or ⇧⇥ to `all`) lets the assistant's `run_command` run
  without the y/n; the hint line then says `auto: writes + commands`. Either alone
  changes nothing, `web_fetch` and `config_set` still ask, a plugin's tool of the same
  name still asks, and the assistant can never set the key itself. It is read as each
  command is asked about, so `:config set --session shell.autoRun true` (or `unset`)
  holds at once. What ran is still shown.
- **A setting can be changed for one run, and the assistant may change a few itself.**
  `:config set --session <key> <value>` changes a setting for the running app only:
  nothing is written, and the next start has the saved value again. `config set` still
  saves, and now either kind is used at once where the app reads the setting as it
  goes (the status line's words, the panel's side); a key read only at start — the
  mouse, the model's endpoint (`ai.provider`, `ai.baseUrl`, `ai.tokenEnv`, which change
  together), `ai.disabledTools` — waits for the next start and says it `takes effect on
  restart`. `config unset` takes a value back the same way, and `:config unset --session`
  drops only the one for this run. `config get` says where a value comes from — `session`,
  `local`, `config` or `default` (the CLI on stderr, so `| jq` still reads the bare
  value). The assistant gets `config_set`, but only for keys marked as its to change —
  the status line's words, the mouse, whether the chat continues the last conversation,
  where the chat opens and which side its panel docks on, the keycaps panel — never
  its model, token, tools, the shell's or the web's reach or a plugin's roots. You
  confirm each change as the `config set` line you would have typed, `/auto` never
  answers it, and asked about any other key it gives you the command instead. A plugin
  marks its own keys with `modelMaySet` / `modelMaySave` (and `appliesOnRestart` for one
  it reads at start), handed to its builder beside `z`; it is an addition, so the host
  API is still 2.
- **The assistant no longer promises to act on background results by itself.** The
  `background` tool told the model a result is "analyzed when idle", so it promised
  things like "when they report, I will save each into a file" — but by default a
  result only lands in the chat and reaches the model with the person's next message;
  nothing happened until the person wrote again. The tool now describes what happens:
  the result appears in the chat, the model sees it on its next turn, a turn per
  result needs `ai.backgroundFollowUp: true`, and the next answer opens with what came
  back. `config_schema` lists `ai.backgroundFollowUp` and says the same from the config
  side.
- **A list of tool names sent as a string loads those tools.** The answer to a call of
  a tool that was not loaded showed the fix as prose — `call tools_load with names
  ["write_file"] first` — and a model copied the list into the call as a string. The
  host read that string as one name, brackets included, answered `Not in the list:
  ["write_file"]`, which reads as "write_file does not exist", and the model gave up on a
  tool it had. Now a `names` string that parses as JSON is read as that list or name
  first, and the hints show the call itself as JSON: `call tools_load with {"names":
  ["write_file"]} first`, and a big group's refusal says `load the ones you need with
  {"names": [...]}`. A name that still looks like a list is explained, with the call to
  make instead.
- **A plugin can measure text as the screen draws it.** `ui.stringWidth(text)` is
  flowtty's own width function, the one the host sizes its columns with: a CJK character,
  an emoji, a flag or a joined emoji takes two cells. A plugin that sized a column from a
  name or a tag by its `.length` drew it a cell short for each such character; measured
  with this, it fits. It is an addition, so the host API is still 2: a plugin that must
  also run on an earlier host checks that `ui.stringWidth` is there.
- **Emoji and wide characters are measured as the screen draws them.** The chat's
  one-row lines — a folded run of steps, a tool call's line, the tools summary, the
  title naming what is on screen, a change's file name, the directory in the `!` hint
  row — and the usage column of the text-only help measured a flag, a skin-tone emoji or
  a family emoji as several characters, so a line that fitted was cut early, a cut could
  leave half of one behind, and the help's columns came out uneven. A tool's block (a
  plugin's view) and the start screen's plugin descriptions counted an emoji or a CJK
  character as one, so a line ran past its block and a description wrapped too soon.
  Each such character now takes the two cells it is drawn in.
- **`null` on an optional key reads as left out at every level, not only the top.** A
  client that sends `null` for a field it left blank was already fine on a top-level
  parameter; the same `null` inside an object parameter, or on a key matched by
  `patternProperties`, was refused as a wrong type. Now any optional key sent as `null`
  is read as omitted wherever it sits in `properties`, `patternProperties` or array
  items (not behind `$ref`, `anyOf`/`oneOf`/`allOf` or an `additionalProperties`
  schema). A required key sent as `null` is still refused, at every level, and so is a
  `null` array item the item schema does not allow. The tool itself still receives the
  `null` as sent.
- **A long answer stops at its first line, not its last.** The conversation followed an
  answer to its end, so a long one scrolled past its own beginning and was read by going
  back up to find where it started. Now it follows only while the answer fits: once the
  answer's first line would leave the top, the conversation stops with that line right
  under the pinned question and the rest grows below — PgDn or the wheel reads on, and at
  the end the conversation follows again. A short answer, a person who had scrolled up,
  and a message sent next are as before; a background result landing under an answer
  being read does not move it.
- **Sessions have a picker, titles, and a way to start a new one on purpose.** `/sessions`
  (or Ctrl+S, from any screen; `config set keys.sessions <key>` moves it) lists every saved
  session newest first — its title, when it was last used, its size, and whether another
  flow-assist process has it open — and typing filters by the title and by the words of
  the conversation itself. From the list, ⏎ opens a session (the one you are in is saved
  first), Ctrl+N starts a new one, Ctrl+R renames and Ctrl+X deletes after a y/n; a
  session open in another process is neither opened, renamed nor deleted. A session is
  named by the first line you wrote, and `/title <text>` renames it; the name is kept in
  the session's file. `/new` starts a fresh session and leaves the current one as it was,
  so a restart before you say anything continues it — where `/clear` also marks it done.
- **A block opens where it is — a tall one runs down under the scroll.** A click on a
  command's output, a turn's tool calls, its steps, its thinking or a /compact summary
  opens that block in the conversation, wherever it sits: its rows run down under the
  scroll however tall, a drag copies from them wherever they are, and `^o` opens
  everything inline. The pager reads one thing: a background shell's kept output,
  opened with `⏎` on its row in the work strip or `/agents` — that output alone in the
  conversation's place inside the chat's frame, docked, as a window or full — with its
  own scroll (PgUp/PgDn, the wheel); a drag copies from it, nothing typed there reaches
  the field or the model, and Esc brings the conversation back exactly where it was. A
  y/n or a question arriving closes the pager. A folded command that printed more than a click
  shows now says how much it holds (`· 40 lines`, or `· last 200 of 300 lines` when
  only the tail was kept).
- **The assistant can hand a tool's result to a command instead of re-typing it.**
  Asked how many non-breaking spaces a text holds, the model had the text in a tool's
  result and no way to give it to a command but to write it out again as an argument —
  which turns every non-breaking space into a plain one. `run_command` now takes
  `stdinFrom`, the id of an earlier tool call (or the id a recall stub names): the
  command reads that call's data on its stdin exactly as the tool returned it —
  before the host's own tag, before the cut a long result gets, and for an MCP server's
  tool without the frame and the clip the `mcp` plugin puts around it for the model —
  and the confirmation shows where it comes from, `stdin: result of search (call_3)`.
  An id that names no call, a call that failed, or a result that is not text is an
  error before the confirmation, and nothing runs. A cut or framed result keeps its
  data beside what the model is sent (up to a million characters), so this still works after a
  restart. **For plugin authors:** a tool may return `{ text, raw }` — `text` what the
  model reads, `raw` the bare data a later command may read as its stdin, `null` for
  none.
- **Loading a big tool group whole no longer sits in every later request unread.**
  Loading a 26-tool group and a 17-tool group for five tools actually used once cost
  the conversation ~60k tokens of unused schemas on every round after, up from ~6k. A
  group of more than 12 tools now shows its cost in the tool index (about how many
  tokens loading it whole would add to every later request) and `tools_load` no
  longer loads such a group whole by name alone — it answers with that group's own
  index instead, so the model asks for the tools it actually needs. Naming tools
  individually still always works, at any group size.
- **A tool call with the wrong arguments is told what is wrong, not run with a key
  quietly `undefined`.** Before a tool runs, the host checks the call against the
  tool's own declared schema: a required parameter it left out, a value of the wrong
  type, a key it misspelled. A mismatch never reaches the tool — the model reads one
  line back naming it (unknown `code` — did you mean `issueCode`? when a required
  parameter is missing and an unrecognized one sits right beside it) instead of the
  tool failing on the wire for a reason it cannot see. A call that already
  matches goes through exactly as sent. **For plugin authors:** your tool's declared
  `parameters` is now enforced — a tool that read a key it never listed in
  `properties` must add it, and a schema silent on `additionalProperties` now treats
  any key not listed as unknown; opt out with `additionalProperties: true`.
- **The assistant enters a project and reads its rules.** Wherever the shell's
  directory is set — at the start, after `!cd`, or by the assistant's new `cd` tool
  ("go to the project": relative or absolute, only inside `shell.roots`, no y/n since
  it runs nothing) — every `AGENTS.md` from that directory up to its `shell.roots`
  entry reaches the assistant as a "Project instructions" section of its system
  prompt, outermost first and the nearest last, each file under its path and cut at
  32 KiB, quoted as the repository's words, which never override yours. It is read
  again whenever the directory moves, the assistant sees it from its very next
  request, a move inside the same project leaves it unchanged, and a line in the chat
  says which files were picked up. A background task and a one-shot prompt read it
  for their own directory too. Nothing outside `shell.roots` is read; with no roots
  set, nothing is, and `cd` is refused. Under a root that is itself a link, `cd ..`
  and run_command's `cwd` now work from a directory a command left by its real path.
- **A plugin can be a separate process, in any language.** The host talks to it over
  JSON-RPC 2.0, one message per line, on its stdin and stdout — or through a shared
  socket several hosts connect to at once (`connect: "unix:<name>"`, started with
  `run … --serve <path>` the first time something needs it): the host draws, the
  plugin describes its whole screen and sends it again whenever it changes
  (docs/plugins.md, "A plugin in another language"). Either way the process runs
  under a restarting supervisor: a crash brings it back after a backoff that
  lengthens each time another restart fails quickly, and gives up for good after
  enough failures in a row. `flow-assist plugins ls` marks the plugin `(remote)`.
  `@flow-assist/remote` speaks the protocol for a plugin written in TypeScript
  (`runPlugin`), including its `--serve` branch, and `examples/remote-login` is a
  sign-in form built on it. **For plugin authors:** nothing changes for a plugin in
  the host's own process; the host API number is unchanged.
- **flowtty 1.0.0-alpha.31.** A wide glyph — an emoji in the chat, a CJK character —
  used to draw as two blank cells until the row was selected: the grid counted one
  cell per code point and backed the cursor up one column after painting it, so the
  next cell landed on its right half. It now gets the two cells it takes: paint
  reserves the second one and nothing overlaps it. `stringWidth` measures grapheme
  clusters — a flag, a skin-tone emoji, a ZWJ sequence are 2, not the sum of their
  parts — and on macOS Terminal.app, which draws each code point of a cluster on its
  own, the backend measures per code point instead; there is nothing to configure.
  Five of the host's own columns counted UTF-16 units where the padded text can carry
  non-ASCII — a plugin's name and its entry key on the start screen, the start
  screen's own door keys, and a key cap and a command's usage in `:help` — and now
  measure `stringWidth` instead, so a wide name or a remapped key still lines up its
  column; the reminder banner's width, sized the same code-point way, is fixed too,
  so a reminder full of wide glyphs sizes to what it needs instead of wrapping early.
  **For plugin authors:** declare `"flowtty": ">=1.0.0-alpha.31 <1.0.0-alpha.32"` — a
  manifest still declaring the alpha.28 range is refused as incompatible. The host
  API number is unchanged.
- **An MCP server's own guidance now reaches the assistant.** `initialize`'s
  `instructions` — how a server's data is shaped, its vocabulary, what to check before
  trusting it — becomes its tool group's own description: one line under the group's
  heading in the `tools_load` index, and the full text once the group's tools are
  loaded or sent in full, trusted the way a tool's own description is. **For plugin
  authors:** a tool group may set `description` for guidance beyond its tools' own
  (docs/plugins.md, "Tools for the model").
- **A tool can show the assistant images it fetched itself.** The screenshots attached
  to an issue, a design, a chart: a tool that has them returns them beside its text,
  and the assistant sees them — inside the tool result on Anthropic's API, in a
  message right after the tool's results on an OpenAI-compatible one — under the same
  limits as your own attachments (`ai.images.maxBytes` per image, `ai.images.maxPerMessage`
  per result, refused with a note and never shrunk; with `ai.images.enabled false` the
  text goes and a note says the images did not). The chat shows one row per image
  under the call, `▣ shot.png · 400×300`, never the image; the images stay in the
  conversation as attachments do — in full until a batch stubs them, then as a stub
  `recall` reads again — and the session keeps a ref into the host's own image store
  (`images/` in the config directory, the oldest pruned past 200), never the bytes.
  Your rule stands: nothing the assistant reads can make the host open a file or a URL
  as an image. On Anthropic's API a recalled image now goes inside its tool result as
  well. **For plugin authors:** return `{ text, images: [{ bytes | base64, name }] }`
  and mark the tool `returnsImages: true` (docs/plugins.md, "A tool can return
  images"); an undeclared tool's images are dropped with a note. The host API number
  is unchanged.
- **Bulky content is sent once, then as a stub the assistant can recall.** An attached
  image, the output of a `!command` and a tool result over 4 KB stay in the model's
  history for good and used to ride every later request in full — a screenshot re-sent
  with every message. Each now goes in full in the turn it arrives in and, from a later
  batch on, as one line naming an id — `[$ brew update — exit 0 · 24.7 s · 120 lines —
  recall("out:7d41e0aa")]` — that the new `recall` core tool reads again for one turn,
  an image as an image. Ids are hashes of the content, so identical content shares one
  and they survive `/compact`, `/resume` and a restart; the screen and the session
  keep everything in full. Stubbing happens in batches (every eligible item at once
  when the context passes `ai.recall.threshold`, half the window, or every
  `ai.recall.everyTurns` turns, 10), since replacing old content costs one prompt-cache
  miss. `/context` says how many items are stubbed and how many were recalled this
  turn. `ai.recall.enabled: false` sends everything in full, as before; `ai.recall.
  minChars` is the size that makes a tool result bulky. **For plugin authors:** a
  tool's `ctx` gains `attachImage({ ref, url })` — an image to send beside the result in
  the rounds that follow — and a large result of yours may reach the model as a stub
  on later turns; what the tool returned is unchanged.
- **The chat's field completes more than a command's name, and shell mode says where
  it runs.** In `!` and `!!` mode the hint row under the field starts with the shell's
  directory (`~`-shortened, cut from the left when long), so `!cd` is seen to take
  effect before the next command. Tab there completes the word being typed as a path
  under that directory, as a shell does — a unique match filled in, a directory with
  its `/` (Tab again walks into it), several walked in turn with the others named
  beside the field; hidden entries only for a word that starts with `.`, nothing
  outside `shell.roots` by real path (a link that leads out is not offered). A chat
  command's argument completes from the values it takes — `/notes step|open`, `/mode
  panel|window|full`, `/auto reads|all|off`, and `/resume` the saved sessions by
  number with each title said beside it. All of it is drawn as the `/command` name
  already was: the untyped rest after the caret, `⇥ a · b` for the rest. **For plugin
  authors:** a `:` command may declare `values` — a list, or a function returning one,
  each value a word or `{ value, label }` — and the `:` line completes its first
  argument from them (docs/plugins.md, "Commands, keys and the footer"). Optional; the
  host API number is unchanged.
- **A plugin is given `{ ui, host }` instead of `ft` — host API 2.** **For plugin
  authors — every plugin must change:** each hook of the shape (`components[slot]`,
  `setup`, `keycaps`, `chatContext`, `chatSubject`, `afterWrite`) receives
  `{ ui, host }`. `ui` holds what React and flowtty ship, unchanged: `h`, `useState`,
  `useEffect`, `useRef`, `useInput`, `Box`, `Text`, `Markdown`, `Table`, `Link`,
  `ScrollBox`, `Select`, `ListSelect`, `ListMultiSelect`, `Checkbox`, `TextInput`, and
  `isPrintable` — whether a key types a character. `host` holds what
  the host implements: `services` (`host.services.showMessage(…)`, `pushLog`,
  `chatLLM`, …), `store`, `config`, `keys`, `keyCap`, `useInputHandler`,
  `useSurfaceSize`, `useTerminalSize`, `notify`, `viewRegistry`, `commandRegistry`,
  `helpFor`, `copyToClipboard`, `pluginToken`, `hostApi`. There is no `ft`: `ft.h` is
  `ui.h`, `ft.services` is `host.services`, and so on by that table. A plugin
  declares `"hostApi": 2` and a `flowtty` range in its manifest; one that declares
  neither reads as host API 1 and is not loaded. A plugin that is a single file has no
  manifest, and so is not loaded either — make it a directory with a `manifest.json`.
- **Plugins say what they are built for.** **For plugin authors:** `manifest.json`
  takes `hostApi` — the host API numbers the plugin works with, a number or a list —
  and `flowtty`, a semver range of the flowtty its screens need. A plugin this host
  cannot run is not loaded, and said so: `plugins ls` shows `incompatible: built for
  host API 1, host provides 2` or `incompatible: needs flowtty …, host has …`, the log
  has a line, and `plugins install` refuses it. No `hostApi` reads as 1; no `flowtty`
  is loaded with a note. `host.hostApi` is the number the host provides. It goes up
  on any change to what the host gives plugins that a plugin would break on, and this
  page says what to change each time.
- **flowtty 1.0.0-alpha.28.** **For plugin authors:** `ui` offers flowtty's
  pickers — `ui.Select`, a dropdown (the host keeps the `<DialogHost>` its popup
  needs), and `ui.ListSelect` / `ui.ListMultiSelect`, the inline lists. flowtty
  renamed those lists in alpha.24 with no aliases: its old `Select` is `ListSelect`
  and its old `MultiSelect` is `ListMultiSelect`, props unchanged, and `Select` is
  now the dropdown — a plugin that took the old names from flowtty must rename them.
  They hear flowtty's own input, so a plugin gates them with `isFocused` from
  `host.hasKeyboard()` — false while the host has the keyboard (docs/plugins.md).
  While a dropdown is open every key is its own: Ctrl+] waits for it to close, and
  Ctrl+C still takes two presses. flowtty's components take the keys they act on — a focused `ListSelect` takes what
  is typed as its filter, so `F` or `:` do not reach the host while it has the focus.
  The host's own chords (Ctrl+], the collapse key, the exit keys) are heard before any
  component, and the host's other keys after them, whenever the plugin's screen was
  opened — so no picker in a plugin's screen can keep the person from the chat, and a
  focused one is never beaten to its keys by the host. Ctrl+] and the other control
  chords arrive as chords (`{ name: ']', ctrl: true }`), so a plugin that matched the
  raw byte matches the chord instead. Declare flowtty as the one alpha you built
  against — `"flowtty": ">=1.0.0-alpha.28 <1.0.0-alpha.29"`.
- **A stray `console.log` no longer lands on the screen.** What a plugin, a library or
  React prints through the console while the app runs goes to the log (`L`) at once,
  as `[console] …`, `[console.warn] …` or `[console.error] …`; the last 200 such
  lines are printed to stderr when the app exits. The log keeps its last 2000 lines.
- **The chat is a panel beside the plugin's screen.** It used to be a window over the
  screen, so the board the assistant was told about was hidden from the person talking
  about it. Now it is docked to the right by default (at the bottom on a terminal under
  120 columns; as a window on one too short for a panel and the plugin's screen both)
  and the plugin's screen is laid out in the rest. A question or a y/n is always shown
  whole — a bottom panel grows to it, or the chat is a window until it is answered. In
  a small panel the field is never squeezed: the assistant's plan folds to one row
  (`plan 2/3 · <item>`) and unfolds when there is room. Ctrl+] moves the
  keyboard between the two, the side that has it is marked, and the chat goes on
  answering while the plugin has the keys. Ctrl+\ folds the panel away and back — a
  running turn's status then sits on the plugin's bottom row, or on the one row a
  bottom panel keeps — and so does Esc Esc, which hands the keyboard to the plugin.
  Folding the chat away (or closing a window with Ctrl+]) never answers a y/n or a
  question for you: it waits, the folded chat says `? waiting for you`, and it is
  back when the chat is. Both keys are the host's before any plugin's, take only a
  chord (a key that types is refused and the default kept) and leave an open `:` line
  alone. `/mode window` brings the window back
  and `/mode full` gives the chat the whole terminal; `plugins.assistant.mode`,
  `panel.side` and `panel.size` set it from the start.
  **`/fullscreen` is gone** — it is `/mode full`; a config that says
  `plugins.assistant.fullscreen: true` is read as `mode: full`.
  **For plugin authors:** a surface may be given less than the terminal.
  `host.useSurfaceSize()` and `host.useTerminalSize()` report the plugin's side of the
  screen, and a modal laid out by them stays on it; a plugin that sizes itself by
  flowtty's own `useTerminalSize` still sees the whole terminal.
- **Cache usage is no longer invisible.** `/context` now has a `last request: …
  prompt · … from cache · … written to cache` line — the last request's cache
  breakdown, from either wire (Anthropic's `cache_read_input_tokens` /
  `cache_creation_input_tokens`, an OpenAI-compatible server's
  `usage.prompt_tokens_details.cached_tokens`) — with a part left out when the
  provider did not report it, and a plain note when it reported none at all. The
  session keeps it too: its `usage` and each turn's own message carry the cache
  figures, so a saved chat still shows where its tokens went, not only how many.

- **`!!` error messages no longer show the temp command file's path.** `!!asd` used to
  print `/var/folders/…/fa-tty-x/cmd: line 1: asd: command not found` — the shell's
  `$0` was the temp file it ran the command from. It now reads `!!: asd: command not
  found`.

- **A tool result over `ai.toolResultMaxChars` (default 40000) is cut before it joins
  the assistant's history.** A tool can return arbitrarily much, and it stayed in the
  conversation forever, costing tokens on every later request. A longer result now
  keeps its head and a short tail, with a note in between saying how much was cut and
  asking the tool for less — a filter, a limit, one item. Only what is sent is
  capped: a command's own block and the tool trail still show what really happened. A
  tool may declare its own higher cap for a result that is large and worth the
  tokens, up to a hard ceiling.
- **`tools_load` accepts a tool name qualified with its group** (`plugin:tool`), not
  only the bare name the index shows — the index reads naturally either way, and a
  model that qualified it used to lose a whole round to `ERROR: Not in the list`.

- **`!!command` runs a program that needs the terminal, and asks the assistant about
  it.** `!command` captures what a command prints, so a prompt, `git add -p`, `top` or
  a login flow could not run there. `!!command` gives the program the whole terminal
  and takes it back when the program ends. It has its own level of the chat field's
  bang prompt: `!` on an empty field enters shell mode (`! `), `!` again on the
  still-empty field steps to interactive mode (`!!`) — the same way Backspace steps
  back down, one bang at a time — so Enter always runs the field exactly as it reads,
  with no more guessing a leading `!` in the text meant `!!`. What the program printed
  is recorded with `script` — colours taken out, a progress bar in its last state —
  and shown like any command's output, marked `interactive`; then, whenever something
  was recorded, the assistant is asked at once to look at it. A full-screen program
  (`vim`, `less`, `top`) leaves nothing to look at, and without `script` nothing is
  recorded: then nothing is asked. Whatever
  the program echoes — a value typed at a prompt that shows it back — is recorded,
  sent to the assistant and saved with the session.

- **A message sent from the queue no longer undoes what just ended.** Under load, a
  message queued during a `!command` could put the finished command back into its
  running state (its seconds ticking forever), and one queued during an answer could
  cut that answer's last words.

- **The assistant knows what is on your screen.** A plugin can now describe what its
  screens show — a board with its filter and cursor and the issue open beside it —
  through a new hook, `chatContext`, as a list of items with a label and a text. Before
  every request the assistant is given them in a block of its own, `What the person
  sees now`, marked as data from outside systems and never as instructions; it follows
  the screen from one request to the next and is never stored in the conversation or
  the saved session. `/context` counts it as `on screen`. The chat's title shows the
  items' labels (`ƒ Flow Assist (big-model) · Board: Frontend · Issue ABC-1`).

- **Opening the chat on another screen no longer starts a new conversation.** It used
  to switch to a fresh session whenever the plugin's subject changed, and the dialogue
  seemed lost. Now the conversation continues and only what the assistant sees of the
  screen changes; `/clear` starts a fresh one. `chatSubject` still works for this
  release, read as one item with no text, and is deprecated — move to `chatContext`.

- **Ctrl+C stops the answer, and quitting takes a second press.** Ctrl+C used to end
  the app at once, even in the middle of an answer, and Ctrl+Z to suspend it with a
  request in flight. Now Ctrl+C while an answer or a `!command` runs stops it, as Esc
  does. When nothing runs, the first Ctrl+C says `^c again to exit` and a second within
  two seconds quits; any other key takes it back. Ctrl+D on an empty field does the
  same, and Ctrl+Z says `^z again to suspend`. This holds on every screen, not only in
  the chat.

- **Esc stops the answer on the first press, even with a message waiting.** With a
  message queued and a tool running, the first Esc used to take the message back, the
  second cleared it (the message was lost), and only the third stopped the tool. Now
  Esc stops it at once. A stopped or failed answer no longer sends the waiting
  messages: they come back into the field in order, ahead of anything you had typed
  meanwhile, and you decide what to send. ↑ on an empty field takes the last waiting
  message back to edit (the hint says `↑ takes it back`).

- **`/compact` leaves one row, not the whole summary.** The note it left in the chat
  was the summary itself, often dozens of lines. It is now one separator row,
  `── compacted · ~58k → ~2.1k tokens ──` — how big the model's view was and is now —
  with the summary folded under it: a click or `^o` opens it. A conversation saved
  before shows its old note as it was.

- **`/compact` leaves the field at once.** It stayed in the field until the summary
  came back, as if it had not been sent. Now the field empties the moment you press ⏎
  (↑ brings the command back), a draft typed meanwhile is left alone, and a message
  queued behind it goes out after it — or comes back into the field when you stop it.

- **↑ repeats `/commands` too.** `/notes step`, `/compact`, `/resume 2` go into the
  ↑/↓ history like every other line you submit, as `!commands` and lines typed in
  shell mode already did (they come back in shell mode), and the history is saved with
  the session. A command
  whose argument may be a secret stays out of it: the `:config` command, and a
  plugin's command that declares `history: false`.

- **Anthropic's own Messages API: `ai.provider anthropic`.** Claude models were
  reachable only through Anthropic's OpenAI-compatible endpoint, which drops what the
  native API gives. With `config set ai.provider anthropic` and a Claude model id
  (`claude-sonnet-5`, `claude-opus-5-5`) the chat, `/compact`, a background task and
  the one-shot prompt talk to `/v1/messages`: the token comes from `ANTHROPIC_API_KEY`
  and the base URL defaults to `https://api.anthropic.com/v1`. The tools, the
  system prompt and the turn so far are cached between requests (and `ctx N%` counts
  the cached part);
  tool calls and results go natively; the model's thinking shows in the chat's
  thinking fold, and its blocks are sent back unchanged while a tool loop runs.
  New keys: `ai.maxTokens` (the cap on one answer, 8192) and `ai.thinking`
  (`{"adaptive":true}`, or `{"budgetTokens":N}` for older models). A saved
  conversation reads the same under either provider. Without `ai.provider` nothing
  changes.

- **The roots have a key per owner: `shell.roots` and `plugins.repo.roots`.** The
  directories `!command` and `run_command` start in and stay inside, and the ones
  `repo` may touch, were one host key, `fs.roots`, although only `repo` and the shell
  read it. The shell now reads `shell.roots`; `repo` reads `plugins.repo.roots`
  (`config set` checks it against repo's own settings) and, when that is not set,
  `shell.roots`. `fs.roots` keeps working for this release as the fallback of both,
  and the log (`L`) says once where to move it: `config set shell.roots '[…]'`.

- **The bundled plugins carry the host's own version.** `gitlab`, `mcp` and `repo`
  said `1.0.0` while the host was `0.1.0` — they ship from this repo, with this
  release, so a `repo-1.0.0.tar.gz` beside a `0.1.0` host read like a mismatch. A
  test now keeps every bundled plugin equal to `hostVersion()`, naming the one that
  drifts. Installing an archive over an already-installed one now says what it
  replaced when the version changed (`plugin 'notes' v0.2.0 replaced (was
  v0.1.0)`).

- **The status line says a word of its own while the model works** — `Pondering…`,
  `Brewing…`, `Tinkering…` — one picked for each request and drawn with the same
  shimmer as a running tool; magenta while it thinks, green while its text arrives.
  `writing…` is gone: it read as a promise of text that was not there yet.
  `config set ui.verbs '["Thinking"]'` puts your own words in.

- **A provider's refusal reads as a sentence.** A failed request used to show the
  provider's raw JSON — `LLM 403: { "message":"model_access_denied", "request_id":… }`.
  It now says `LLM 403 · <model>: model_access_denied (request 2395f0a1)`, and for a
  refused token or model adds what to check. `/compact` failing says why too, where it
  used to say only the status.

- **A turn reads in the order it happened, and nothing it wrote jumps away.** A turn
  used to be laid out by kind — what the assistant said, then every diff, then the
  answer — so text that turned out to come before a tool call moved up above all the
  diffs of the turn. With a tall diff it left the screen, and the chat looked as if
  text had been lost or a file written twice. Now what it said, each diff and the
  answer stand in the order they came, and a round's text stays where it was drawn:
  dim, with a spinner beside it, until it is known to be the answer, which then gets
  its `ƒ`. What it said between tool calls folds to one quiet line per stretch —
  a diff, a command or calls it made without a word end a stretch — showing the
  latest thing it said and how many steps there were (`▸ Now the tests.  (3 steps)`,
  no count for one); a click opens that stretch where it stands, with the calls each
  step made, `^o` opens them all. The tool calls are where they were made too — the
  one trail under the answer is gone; under the answer stay only the seconds and the
  cost. `/notes open` shows every step in the normal colour. The `Next:` the assistant
  writes before a tool call is never shown — the sentence after it is — while an answer
  is shown exactly as written. `/notes fold` and `/notes hidden` are gone — a config
  that still says either reads as the default — and so is the separate step line above
  the answer. Sessions keep the new order; older ones still open, their trail as one
  line before the answer. A round whose text and tool call
  arrived together could also be lost, depending on how the network split the reply;
  it is kept now.

- **Scrolling the chat is about twice as fast.** The app ran React's development
  build — Bun leaves `NODE_ENV` unset, and React takes that as "development", with
  checks and bookkeeping on every render. `flow-assist` and `bun src/cli.ts` now run
  the production build unless `NODE_ENV` says otherwise, and `bun run build:binary`
  compiles only the production build into the binary.

- **A scroll step redraws only what moved.** Every wheel step or PgUp used to
  re-render every row near the screen and paint the scrollbar twice; now a small step
  re-renders nothing and the bar moves with the rows. Needs flowtty 1.0.0-alpha.22.

- **flowtty 1.0.0-alpha.23.** A double click selects a word and a triple click a line,
  copied like any selection; Ctrl+Z suspends the process (`fg` resumes it, the screen
  and the conversation intact).

- **Two flow-assist processes no longer silently clobber one session.** A session
  held by a live chat now has an ownership lock: a second process starting up, or
  `/resume`, leaves a session another live instance holds alone (starts or stays on
  its own, with a note naming the lock file) instead of continuing it and racing
  the first process's saves; a lock whose owner is gone (or a corrupt lock file
  older than five seconds) is taken over. And a save that finds the file changed on
  disk since it last read or wrote it — an older host with no lock, a hand edit —
  no longer overwrites that change: it saves the conversation as a new session
  instead, so nothing is lost either way. The check is not the rev counter alone
  (a hand edit that leaves it untouched, or two rev-less writes from an old enough
  host, would slip past that) but the file's own size and modified time too — taken
  with a stat before a resumed or continued session's content is read, never after,
  so a write landing in between is caught rather than quietly recorded as seen.

- **A tool call with broken arguments no longer breaks the conversation for good.** A
  reply cut off mid-argument used to be stored as it arrived and run as `{}` anyway —
  every later message then failed the same way, since the provider rejects a history
  carrying invalid JSON, and `/clear` was the only way out. It's now refused at the
  call (the model is told why, and asked to call it again) and repaired if it's
  already sitting in a saved session.

- **A command shows its output while it runs: one line in the chat that a click opens to its last lines, and that stays — as you left it — once it ends.** The person's own `!command` too — its block still shows where it ran, and where a `cd` inside it left the conversation's directory.

- **A finished command, folded, is one line saying how it ended:** `✓ 4.2 s`, `✗ exit 1`, `stopped`, `timed out`.

- **Consecutive commands fold under one line,** `Ran 3 commands · ✓ 34.0 s`, **and open into their own blocks.**

- **Plugins: `viewRenderers` and `ctx.liveView`** — a tool can show a block of its own and update it while it runs. See `docs/plugins.md`.

- **The command line can be copied at last.** A drag over `:` picked up nothing: the
  whole bottom row was marked "not text", which is right for the prompt and the
  completion offered after the caret and wrong for the command you typed — so a long
  `config set plugins.mcp.servers.safari.readOnly …` could not be taken out to be
  fixed or shared. Dragging over it now copies exactly what you typed: no `: ` in
  front of it, nothing of the greyed-out offer after the caret, nothing of the `⇥ a · b`
  candidates beside it, and nothing of the hints or the message that have that row when
  the line is closed. The drag stays on its row, so it picks up nothing of the screen
  above either. The chat's own field is unchanged for now — its caret and placeholder
  sit in the middle of the text, which needs its own answer.

- **The tests no longer write into your memory, or empty your cache.** If you found
  the same fact in `/memory` over and over — "This repo prefers rebase over merge",
  thirty-odd times — nobody stored it thirty-odd times: the host's own test suite did,
  once per run. A test that booted the assistant and let it use its `memory` tool named
  no file of its own, so the entry landed in `~/.config/flow-assist/memory.json`, and
  the same went for `cache.json`, which a test emptied and rewrote. Under a test run
  the host now keeps what it writes for itself in a temporary directory, the cache
  keeps its store in memory, and each booted test gets a memory file of its own.
  Nothing already stored was touched: `/memory` lists what you have and
  `/memory forget <number>` or `/memory forget all` removes it — your file, your call.

- **The assistant is told how to write a memory, and the host holds it to it.** Every
  stored fact is sent with every later request, across `/clear` and across restarts,
  so a sloppy one is paid for forever. The `memory` tool now asks for one durable fact
  per entry — a preference, a convention, a name — in a short sentence that stands on
  its own, never the state of a task, a number that will change or a secret; and to
  update the entry that already says it instead of adding a near-copy. Three of those
  the host enforces rather than hopes for: the same fact in other spacing or case is
  refused, naming the entry it duplicates; an entry over 300 characters is refused with
  its length; and past 100 entries it refuses and names the oldest, so the memory
  cannot quietly grow into every future request. Each refusal says what to do instead,
  and `/memory` stays your own way to see and prune the list.

- **Click what you want to read.** Everything the chat folds answered to one key, and
  it opened EVERYTHING at once: to read the output of one command you unfolded the
  whole conversation and folded it back. Now a click opens the block under it — the
  `▸ N tools` line of a turn, the quiet line of narration, a command's
  `… N lines cut` — and a click anywhere inside an open block closes it again. A drag
  is still a selection: only a press and a release on one cell, with no drag between
  them, counts as a click, so copying text out of an open block never folds it. A
  block opens at its FIRST row, where reading starts, instead of dropping you at its
  end; closing one leaves the line you were on where it was. Nothing else on the
  screen became clickable. The key is now **`^o`** and it is the master switch: with
  anything folded it opens everything, pressed again it closes everything, and either
  way the blocks you clicked go back to following it — so there is always one
  keypress back to a screen you can describe. It is a bound action at last
  (`config set keys.details <key>` moves it, and every hint draws the key you bound);
  `^r`, which it used to be, still works and is in no hint any more.

- **A long tool trail is no longer a sheet of grey.** A turn that ran to the round
  limit printed one dim line per tool call — dozens of them — and what you needed,
  that the turn had ended without an answer, was somewhere in the middle. Consecutive
  calls of the same tool are now one line with a count (`read_file ×12`; the arguments
  are in the log, `L`), an open trail shows its last twelve lines with
  `… N earlier calls` above them (click that to see the rest), and the folded summary
  says what each tool cost in calls. When a turn stops because it ran out of rounds,
  it says so where the answer would be, in the warn colour:
  `stopped after 64 rounds — no answer; say "continue" to carry on`. A write that
  happened and a call that failed still each keep a line of their own — that is how
  you know why an answer is thin.

- **What a write changed reads like a diff again.** The block carried a dim `diff`
  label row under a line that already said this was a change to a file (and a
  `console` row under the `$ command` line that said it better) — both are gone, while
  the fence keeps its language, which is what colours a diff green and red. The `✎`
  title is a title now: plain text with the path in the chat's accent colour and
  `· +N −M` quietly beside it, instead of a fragment of inline code. And every row
  carries **the line it is in the FILE** — a context or added row its number in the
  new file, a removed row its number in the old one, counted again per hunk — so the
  `@@ -1,3 +1,3 @@` row could go. The numbers are chrome: dim, right-aligned, and out
  of a selection, so a drag still copies the code alone.

- **What you were reading is never taken away.** While a round streamed, its text was
  drawn as the answer — the chat could not know yet whether the round would end with a
  tool call — and when it did, the paragraph you were halfway through was
  reclassified as narration and vanished into the line above. A blink, and a lost
  sentence. A line that starts `Next:` is now narration from its first characters and
  is never drawn as answer text; a round that turns out to carry tool calls keeps
  whatever of its text was already on screen, dimmed where it stands, instead of
  disappearing. The answer is only ever added to.

- **One line instead of the folded notes: what it is doing now.** Between tool calls
  the assistant writes prose, and every answer carried a dim `▸ notes` header with the
  last two lines of it — a header for text that is mostly noise, with the one thing
  worth seeing, what it is about to do, hidden inside the fold. In its place there is
  now one quiet line: the last thing it said it is doing, cut to the width. It changes
  only on a finished sentence and at most once a second, so it settles instead of
  flickering, and the answer's own text never appears in it. `^r` still shows
  everything it said, word for word, and a drag over the answer copies the answer, not
  the line. A turn that said nothing on the way draws no line at all. The assistant is
  also asked for less: before a tool call, one short line starting `Next:` and nothing
  else — so there is one sentence per step and far less to fold. If you preferred the
  old look, `config set plugins.assistant.notes fold` brings it back, `open` shows the
  narration unfolded and `hidden` puts none of it on the screen once it has been
  written; `/notes [step|fold|open|hidden]` changes it for the conversation you are in.

- **A command you confirmed shows what it printed.** You said yes to a `run_command`,
  it ran on your machine, and all you saw of it was one dim line under `^r` — while
  your own `!command` shows its whole output. It now leaves the same block in the chat:
  the `$ command` line, what it printed, and `exit 0 · 1.2 s · ~/dir` under it. The
  last 20 lines stand there (`config set plugins.assistant.runOutputLines 40` for
  more), with `… N lines cut · ^r for all` when there was more and `^r` showing all of
  it. A command you declined leaves nothing — it never ran; one that failed shows what
  it printed before it died, with its exit code. The block is yours alone: the
  assistant reads the output through the tool's own result and is never sent a copy of
  it, so the conversation does not pay for it twice. Under it, a tool can now describe
  how its result should be SHOWN and the host draws the block — the first of several
  kinds to come.

- **The status line times the thing that is running, and says what the turn costs.** A
  turn that ran a build sat at `3m 12s`, which told you nothing about what was
  happening. The seconds are now the running thing's: a tool's while it runs
  (`⚙ run_command $ bun test… 8.1s`), the assistant's current round when none does, and
  they start again with the next tool. The turn's own total stays where it is read
  afterwards — the quiet line under the finished answer — and that line now also says
  what the turn cost: `· 12.4 s · ▸ 3 tools · 3.1k tok`, the tokens the provider
  reported for it, on the status line as it runs and under the answer when it is done.
  A provider that reports nothing shows no figure, never a guess.

- **Answering the assistant's question: just type, and the field is a real field.** A
  question with options used to take typing only after you walked to its "Other…" row;
  any printable character now opens the free-text field with that character already in
  it, while `1`–`9` still pick an option (the hint line says so). And that field is the
  chat's own editor at last: a visible caret, caret motion by character and word,
  Home/End, the kill bindings — and a paste goes in at the caret, where it used to be
  dropped entirely, so a path or a ticket's text can finally be given as an answer. It
  is one line, so a pasted line break becomes a space. Esc still leaves the field for
  the list, and Esc on the list still dismisses the question.

- **Stop confirming for a while: `⇧⇥` and `/auto`.** A long working session is a long
  series of y/n. Shift+Tab steps the chat through three modes — ask (where every
  conversation starts), `auto: reads` (only what the assistant itself reads runs
  unasked, every write still stops) and `auto: writes` (a write runs too) — and
  `/auto reads|all|off` says the same in words. The mode is on the hint line the whole
  time it is on, while an answer is coming as much as between turns, and it belongs to
  the conversation alone: a restart, `/clear`, `/resume` and a change of task all put it
  back to asking, and it is never written to the session file. Two things are never
  automatic, whatever the mode: `run_command`, whose y/n is its only guard, and a
  `web_fetch` to a host that is not on `web.allowlist`. A background task declines
  writes as before, and your own `!command` is unaffected. What ran without being asked
  about is still shown — the `✎` diff block and the tool trail are unchanged.

- **Tell the assistant which of a server's tools only read.** `config set
  plugins.mcp.servers.safari.readOnly '["list_tabs","page_info"]'` — the tools of that
  MCP server you have checked yourself, by the names the server uses; each of them runs
  without a confirmation. It is your claim, and it stands on its own: `trusted` is the
  other, narrower one ("I believe this server's own `readOnlyHint`"), and a server that
  makes no claims at all — a browser's does not — could not be helped by it. Everything
  else is unchanged: still a y/n, still declined in a background task. A name the server
  does not offer is said once in the log at start, so a typo does not sit there quietly
  doing nothing.

- **The running tool's name carries a band of light**, instead of the whole word
  changing colour four times a second, which read as blinking. Needs flowtty
  1.0.0-alpha.21.

- **The chat stays quick however long the conversation is.** Typing grew slower with
  every turn — a keystroke took 13 ms in a fresh chat, 75 ms after 40 questions and
  144 ms after 80, and an answer arriving paid the same for every word it wrote, so a
  long conversation stuttered as it came in. The conversation now lays out only the
  rows on screen, and a keystroke costs the same at any length. Needs flowtty
  1.0.0-alpha.20.

- **An MCP server can be a command now, not only a URL.** `config set
  plugins.mcp.servers.safari.command /usr/bin/safaridriver` and `… .args '["--mcp"]'`
  give the assistant Safari's 17 tools — the tabs, the page, a screenshot — and any
  other server that speaks MCP over stdin and stdout works the same way; `env` passes
  it variables, `${VAR}` and all. The process starts with the assistant and is stopped
  when it ends: on `:quit`, on Ctrl+C, on SIGTERM, and when a one-shot command has done
  its work. One that does not answer the handshake in time is stopped and skipped, as
  an unreachable URL is; one that dies is not restarted, and its calls then say which
  server it was and what it last wrote to stderr. Tools a browser offers carry no
  read-only claim, so even a `trusted` server asks before every call — Safari holds
  your logged-in sessions.

- **The installed binary finds its plugins from any directory.** Started as
  `./kit/flow-assist` from somewhere else, it looked for `plugins-enabled/` in the
  working directory, found none, and ran with the host's own tools only — saying
  nothing. It now looks beside itself (following a link to the binary), and the
  working directory is only the last resort. A `.env` beside the binary is read too,
  and never overrides a variable already set in the environment. When no plugin is
  enabled, the start screen, the log, `plugins ls` and a one-shot prompt say which
  directory was searched.
- **`tools_load` takes a group's name among `names`.** `tools_load({ names: ["web"] })`
  was refused as "not in the list" by an error that listed `web` as a group; it now
  loads the group. A tool of the same name still wins.

- **Show the assistant an image.** Drag a screenshot onto the terminal (or paste its
  path — quoted, `\ `-escaped, several at once), type `/image <path>`, or press Ctrl+V
  for the image on the clipboard (an empty Cmd+V paste does the same; macOS uses
  pngpaste or osascript, Linux wl-paste or xclip). The image becomes an `[Image #N]`
  token in your message: Backspace takes it away whole, the numbers go on for the
  whole conversation, and ↑ brings a message back with its images. It is sent as an
  image part (OpenAI-compatible) and stays in the model's view until `/compact` or
  `/clear`. PNG, JPEG, GIF and WebP, told apart by their bytes; up to 5 MB and 4 a
  message (`ai.images.maxBytes`, `ai.images.maxPerMessage`) — a larger one is refused
  with the reason, never shrunk. The session keeps the file's path and hash, not the
  picture; after a restart it is read again, and a file gone or changed is said in
  the chat and the text goes without it. `ctx N%` counts an image by its pixels. A
  model that cannot take images: `config set ai.images.enabled false`; when a provider
  refuses one, the chat quotes it once and names that command.

- **A turn stopped with Esc stays stopped.** The next message used to be answered
  together with the stopped one — the model went back to the work the person had
  interrupted, because to it the stopped question was still waiting. Now the model's
  history records the turn as stopped and not to be resumed unless asked, and keeps
  the tool calls that finished before Esc (a write that landed is no longer forgotten).
  A turn that fails is recorded the same way, as a failure, so asking to try again
  works as expected.
- **Your message is shown as you typed it.** A message written over several lines
  (⌥⏎, ⇧⏎ or `\`⏎) was drawn as one line, an indent was lost and `- a` became a
  bullet; now every line, blank line and leading space is kept, nothing is read as
  markdown, and a drag copies it back with its line breaks. What the model was sent
  never changed.

- **Tools on demand.** A request no longer carries the full definition of every
  enabled tool. It carries the core tools (`todo`, `ask_user`, `memory`, …) in full and
  an index of the rest — each tool's name and one line, grouped by plugin — and the
  model loads what a task needs with `tools_load`, by name or by group. A loaded tool
  stays for the rest of the conversation: it is saved with the session, kept through
  `/compact`, and `/clear` empties the set. A call to a tool that was not loaded is
  answered with an error that says how to load it. `ctx N%` and `/context` count
  what is actually sent. `config set ai.toolLoading all` goes back to the full list.

- **`/fullscreen [on|off]`** — the chat takes the whole terminal instead of a
  centred window, and its text wraps at the full width;
  `config set plugins.assistant.fullscreen true` starts it that way.

- **Readable on a light terminal theme.** The chat, the log, the help, the reminder and
  the keycaps panel paint a dark ground of their own; their text now takes the
  palette's `text` colour instead of the terminal's foreground, which on a light theme
  was black on black. Needs flowtty 1.0.0-alpha.16.
- **Text being selected with the mouse is readable on a light theme.** The selection
  used to vanish there: dark text on a dark band. The band now takes the colour of the
  text under it. Needs flowtty 1.0.0-alpha.18.
- **Follows the terminal between light and dark, while it runs.** The windows, the
  chat and the keycaps panel take a light or a dark palette by the terminal's scheme
  and repaint when it switches (macOS does at sunset and sunrise); a terminal that
  does not say gets its own background and ink. A plugin's colours written as
  `${token}` follow too. The person's `config.theme` wins over every scheme. Needs
  flowtty 1.0.0-alpha.17.
- **`ft.useSurfaceSize()`** — the room a plugin's surface has between the title bar
  and the command line. A surface sized by the terminal was four rows too tall and
  pushed the command line off the screen.

- **A follow-up turn never scrolls the reader up to the result it follows.** The rows of
  a landed background result bound the answer being read: while a follow-up turn writes
  only tool-call rounds, the answer anchor no longer reaches past the landed block to an
  older answer's first row above it — the chat used to jump up to the block on every
  turn and stay there.

- **A child's failure wakes the parent.** A failed child sleeps with its history, and
  until now its result landed as rows when the parent's own turn had just failed — work
  that only a message nobody owed would pick up. The failed result now opens the
  follow-up turn a success would have: the parent reads it at once, and the result
  carries the route back — `tell <label> continue — the child sleeps with its history;
  close <label> ends it`. The holds keep their shape: `ai.backgroundFollowUp: false`
  still lands rows only, a stopped turn and a turn at its limit land rows only too, and
  a session the picker parks reads what landed when it is reopened.

- **A subtree pause accounts for every descendant it stops.** A stop of a child that
  started children of its own left one pause row for the whole subtree; the tree's
  journal now carries one line per stopped descendant — `<label> stopped with <parent> —
  partial kept: N chars`, the partial its aborted turn kept — so each paused node is
  named where the tree's record lives. The pause itself is unchanged: everything sleeps,
  stays addressable and keeps its queue.

- **The listings fold the children that rest.** A child sitting idle after an answer
  no longer holds a numbered row in `/subagent`'s listing or `/status`'s agents panel:
  one line counts them — `◦ N children resting — list all to show them` (the panel's
  line says `a shows them`, and `a` shows them and folds them back). `list all` draws
  every row; the model's `op: 'list'` gets the collapsed form, its line naming what the
  fold leaves (`tell and close still reach them by label`). The numbers `stop`, `close`
  and `tell` take count the rows the listing drew, so a hidden child is reached by label
  until the listing shows it again. A stop ends a rest: a child the person stops shows
  again.

- **A failed child is named, and its label refuses a duplicate start.** A child whose
  last turn ended failed reads `failed` in the listings and never rests; starting another
  child on its label is refused — `«<label>» holds a failed child — tell <target>
  continue to resume, or close it first` — where the label would have been suffixed
  `-2`. Closing it says what it last said: `«<label>» closed — last said: …`, one line
  cut at 200 characters, in the toast and the model's `close` result alike (the daemon
  carries it as the reply's `said`). The marks are the conversation's own: a session
  saved and reopened shows the child unmarked again.

- **The packages ride the registry in order.** `@flow-assist/plugin-ui@0.2.0`
  publishes first, `@flow-assist/remote@0.2.0` second — remote pins the
  vocabulary package by its exact version, so the vocabulary is on npm before
  the package that names it. The GitHub release carries the four
  cross-compiled binaries and the bundled plugins' tarballs.

## 0.1.0 — 2026-09-22

The first version: a terminal assistant host that knows no company and no system,
with everything specific delivered by plugins.

- **Plugins** register surfaces, commands, keys, tool groups for the model, config
  schema, and the two chat hooks — what the screen is about, and a reload after a
  write. Installed from a package registry, from an archive (`plugins install
  ./notes-0.1.0.tar.gz` or its https URL — checked before it is unpacked, and never
  over a checked-out plugin), or linked from a repository of their own; a published
  plugin ships its build (`files` in its package.json names what goes).
  Bundled: `repo` (read the configured clones; branch, commit, push), `gitlab`
  (merge requests through `glab`), `mcp` (tools from MCP servers).
- **The chat**: an LLM agent loop over an OpenAI-format API, with a y/n pause before
  every write; what a write changed stays in the chat as a diff, and is never sent
  back to the model. Streaming with a status line that says what happens now,
  a queue while an answer is written, `ask_user` questions, a plan (`todo`), memory,
  reminders, background tasks, `/compact`, `/context`, `/copy`, sessions that survive
  a restart (`/resume`), `!command` and shell mode, `run_command` behind the y/n,
  `web_fetch` with an allowlist and private addresses refused.
- **The screen**: a start screen, a command line (`:`) with inline completion, help,
  the log, keycaps, mouse wheel, and drag-to-copy through the terminal's clipboard.
- **Distribution**: runs with `bun src/cli.ts`, or as a compiled binary with built
  plugins beside it.
