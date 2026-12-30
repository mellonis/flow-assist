# Pipelines: named, triggerable agent runs — the spec

> The spec is GitHub issue #192 (labels: 0.3.1 candidate). Its body is copied below
> verbatim; the four implementation plans beside it are
> `2026-12-30-pipelines-{a-defs,b-schedules,c-triggers,d-screen}-plan.md`, and
> `2026-12-30-agent-authoring-skill-plan.md` is #193.

---

#110 (scheduled agents) and #112 (event-triggered agents) described the clock and the event as two features. They are one: **a named pipeline with a trigger**. What differs between them is only what starts the run.

A **pipeline** is a named agent run: the agent file to work under, its typed arguments, and which plugins may start it. It has three doors — a schedule, an event, and the person explicitly — and all three land the same launch seam the daemon already has (`src/assistant/pipeline-runs.ts`).

## Pipeline definition

`.flow-assist/pipelines/<name>.yaml` (project) and `<hostStateDir()>/pipelines/<name>.yaml` (person; `<configDir()>` in production), plus a plugin's `manifest.pipelines` — a list of paths inside the plugin's directory, the same shape as `manifest.agents` and `manifest.scopes` (each a path relative to the plugin's directory, read the same way `agent-find.ts` reads `manifest.agents`), named `<plugin>/<name>`. Precedence: project > person > plugin. A pipeline's name is its file's basename without `.yaml`, held to the agent file's own name grammar (`NAME` in `src/assistant/agent-file.ts`): a name that fails it is refused when the file is read.

```yaml
description: File a ticket and open a draft MR for a new release
agent: release-notes
args:
  version:
    type: string
    required: true
    pattern: "^[0-9]+[.][0-9]+[.][0-9]+$"
    description: Release version, e.g. 1.2.3
  channel:
    type: string
    required: false
    default: stable
    enum: [stable, beta]
allow:
  - release-watcher
```

- `agent` names an agent file by name — resolved project > person > plugin exactly as any start resolves it. The reader marks a definition **broken** when the file cannot be used as one — unreadable, a key the document's shape does not know, a missing or blank `agent`, an argument spec that does not read, a `pattern` that does not compile: `/pipeline list` shows it with the reason, no door starts it, and it becomes a working pipeline the moment the file is fixed. An `agent` naming a file that resolves to nothing is not a broken file: the door refuses the run with `agent-not-found`, and `/pipeline show` and the desk's detail draw it as `not found`.
- `name` is not a key of the document — it is the file's basename without `.yaml`, and a `name:` written in the YAML is refused as an unknown key.
- `args` declares the run's typed arguments. A required argument with no value, a name the pipeline never declared, a value failing `type` / `pattern` / `enum` refuses the run before it starts.
- A non-string argument is rendered to the param's text when it fills the file's `{{name}}` (`agent-file.ts` interpolates text); `pattern` applies to strings only. `args` and the agent file's `params` are one set of names, checked when a door reads the definition for a run — and by `schedule add`: a pipeline whose `args` names an argument the file never declares, or that leaves a required `param` of the file undeclared, refuses the run (`invalid-args`; `canRun` answers `not-found` with the reason). It is not a broken file: `/pipeline list` still lists it.
- `allow` names which plugins may start this pipeline: `'*'`, a list of plugin names, or `[]` — only a person. Absent reads as `[]`. A schedule entry and an event binding are the person's own files and bypass `allow` as a person does — the person chose the pipeline; a plugin calling `run()` is what `allow` gates.
- `allow` gates **this** door. The existing `host.services.pipelines.launch({ agentFile, … })` door is untouched and still gated by trust alone; a plugin that wants the person's `allow` goes through the pipeline. Both gates apply in any case: `allow` decides who may start this pipeline, and `agents.accepted.json` still decides whether the agent file may start at all — a plugin's start never records trust, the person's own start does.
- Scope and the writes envelope come from the agent file (#185, closed): a pipeline never overrides them.

## Schedule

A schedule file at the person's own `<hostStateDir()>/schedules.yaml` (through `hostStateDir()`, as every file the host keeps), holding one list of entries. There is no project-level schedule file: a schedule is the person's own decision, not a property of a project. Each entry names a pipeline and, optionally, a `project` — absent, the run starts with no project (see "A run without a project").

```yaml
- pipeline: release-notes
  project: /path/to/repo
  cron: "0 9 * * *"
  timezone: Europe/Moscow
  catchUp: once
  enabled: true
- pipeline: nightly-check
  every: 1h
  enabled: true
- pipeline: release-notes
  cron: "0 9 * * 1"
  args:
    version: "$latest"
    channel: beta
  enabled: true
- pipeline: release-notes
  at: "2024-06-01T09:00:00+03:00"
  dryRun: true
  enabled: true
```

**Kinds.** `cron:` is the five-field subset read on `timezone`'s wall; `at:` is one moment (an ISO instant with its offset, or a wall time with a `timezone`); `every:` is a plain interval written `<n><unit>` — `m`, `h`, `d` (`30m`, `1h`, `2d`), with a floor of one minute: the tick is 30 s (`SCHEDULE_TICK_MS`, `daemon.ts`), and an entry under a minute is a named refusal, not a run per tick. `dryRun: true` on any entry makes its runs rehearsals. Exactly one of the three on an entry — two is a named refusal. `catchUp: once` opts that entry into one catch-up run at the next start; absent, slots missed while flow-assist was down are not replayed.

- **`args:`** on an entry fills the pipeline's typed arguments, as `ScheduleSpec.params` does today (`--param n=v`); it is checked when the files are read, and a required argument with no value and no default in `args` makes the entry **broken** — listed with the reason, firing nothing. A value here is literal text (a release version from a file is written out, not substituted).
- `every:` is anchored at the entry's own add time (the instant its first slot is planned): slots fall at `anchor + k × every`.
- `at:` fires once; the entry itself stays in the file, and the daemon's state marks it spent (`nextAt: null`) — a spent one-shot is shown as spent, not silently removed. With `catchUp: once` an `at:` passed while the host was down fires once at the next start; without it, it never fires and is marked spent the same way.
- **Projects, from the daemon's side.** The daemon has no cwd, so a project-level *pipeline* file is read for a project it already knows — the `project` of a live session, of a run in the ledger, or of the person's own schedule entry or trigger binding — and held to `shell.roots` by real path (`realOf`, `isLinkOut`), the rule `agent-find.ts` applies to `.flow-assist/agents`: a directory that is a link out of the roots is not read. The daemon reads a project's pipeline files at each access — it does not cache them, as `findAgents` reads agent files. A project none of those names is reached the first time the person runs `/pipeline` or `/schedule` in it (the shell's cwd is then known) and registers it with its own schedule entry, trigger binding or a `/pipeline` listing — from then on the daemon knows the project by that entry.
- **Migration.** The file replaces the host-state registry `<host state>/pipelines/schedules.json` as the one place schedules live. A registry entry names an `agentFile` (`ScheduleSpec`), a file entry names a `pipeline` — so migration writes both: for each distinct `agentFile` a **generated person-level definition** `<hostStateDir()>/pipelines/<agent name>.yaml` (`agent: <that file>`, its `args` from the file's `params`, `allow: []`), and an entry in `<hostStateDir()>/schedules.yaml` naming that pipeline, keeping `project` and getting `catchUp: once` written explicitly (the registry caught up by default, the file's default is no replay). The entries' `nextAt` seed the state file, and the registry path is not read again. An entry's `draftSeed` has no home in the entry shape: a definition carries an optional `seed` key (free text, never an argument), migration writes the row's `draftSeed` there, and a run with no seed of its own passes it as the launch's `draft`.
- **The CLI verb changes with the shape.** `flow-assist schedule add` today is `add <line> <agentFile> [-p|--project] [--tz] [--param n=v] [--seed]`; it becomes `add <line> <pipeline>` with `--at` and `--every` for the two new kinds and `--arg n=v` for a typed argument (the line stays a positional; there is no `--cron`). `list|remove|history` keep their names and read the file; `pause` / `resume` join them. An unreadable file is never an empty one, and a tick fires nothing while it is unreadable.
- **`enabled: false`** turns the entry off for everyone sharing the file; the person's own lever is `schedules.disabled` in their config (below), which `/schedule pause` writes and `/schedule resume` clears. Either way an entry that is off fires nothing, a slot that comes due while it is off is consumed and `nextAt` moves past it, and the desk says which of the two turned it off. **Paused time is not missed time**: while an entry is off its slots are not packed into a catch-up — turning it back on (`/schedule resume`, or clearing the file's `enabled`) advances `nextAt` to the next instant after now, so a schedule paused for three days starts fresh, never with one run covering the pause.
- **An entry's id.** A registry entry got its id from the daemon (`crypto.randomUUID()`), and the ledger's `sourceKey` and the dedupe key (`schedule:<id>@<instant>`) are built on it. An entry in the file names itself: **an `id:` the person writes** — the agent file's own name grammar (`NAME`, `src/assistant/agent-file.ts`) and unique in the file, which is also what a person types (`/schedule pause morning-digest`) — and an entry without one gets the daemon's: a `uuid` written once into the file. A file the host could not write is named by a hash of what identifies the entry (pipeline, kind, line, tz, project) instead — a fallback, not the design, since a line edited under it changes the id and the person's pause on it (`schedules.disabled` names the id) stops matching. A migrated registry entry keeps its id.
- **Where an entry's state lives.** `nextAt` and the anchor an `every:` counts from are the daemon's, not the file's — a team shares the entry, not when this machine last ran it. The state sits in `<host state>/pipelines/schedules-state.json`, keyed by the entry's id, beside the claims. An entry with no state yet is anchored the first time the daemon sees it (the `every:` anchor's "add time"), and a spent `at:` is spent in that state alone.
- **A skipped slot.** A slot that finds the lane full leaves `nextAt` where it was, so the next tick tries again; if several instants have accumulated by then the tick packs them into one run, as it packs a catch-up — a backlog never fires as several runs. A slot skipped because its pipeline is disabled advances `nextAt` past it — the pipeline is off, not busy. In both cases the last outcome stands as it was.

## A run without a project

`project` is optional on every door — a schedule entry, a trigger binding, a person's `/pipeline run`, a plugin's `run()`. A run with no project starts in the shell's default directory (`c.shell.setCwd(null)`), does not read project-level agent files, scopes or pipelines (the person's and the plugins' are still read), does not read `AGENTS.md` (`projectBlock` is empty), and its session carries `project: null` — the ledger row has no project field. It is not a sandbox: `shell.roots` is the person's config and still bounds the run as it bounds any session — a run without a project is a run without project context, not a run without limits. A pipeline definition never carries a project — the project is the door's to give, so one pipeline runs in any project, or in none.

## Event binding

The **person's** own config binds an event to pipelines — a plugin can name events, only the person can make one start something:

```yaml
triggers:
  release-watcher:
    pipelines: [release-notes]
    project: /path/to/repo
```

In `src/config/schema.ts` the subtree is `triggers: Record<string, { pipelines: string[]; paused?: boolean; project?: string }>` — `config set triggers.<rule>.pipelines '[…]'`, `…paused true` and `…project /path/to/repo` all reach their keys; `paused` absent reads as `false`, `project` absent means the run starts with no project.

A rule name is a plain word (`[^./]+`, as a provider id is): it is a config path segment, so `config set triggers.<rule>.pipelines '[…]'` must reach it. The host refuses an event whose rule carries `.` or `/`, and says so to the plugin that pushed it. `triggers` is the person's alone — unmarkable, listed read-only by `config_schema`, and in `isLeashKey` beside `ai`, `shell`, `web`: the model can never bind an event to anything.

A plugin raises a structured event over the existing plugin-event bus (`host.services.pushPluginEvent`, whose carrier is `PluginEventSpec { plugin?, kind, payload? }` in `src/runtime/services.ts`): the rule rides `kind`, the captures ride `payload` as `{ captures, dryRun? }`, and the note text the bus also carries stays display-only. The host reads that payload and nothing else. A plugin documents the rules it raises (in `docs/plugins.md`, beside its other capabilities), and the person binds them by name in `triggers`. A binding for a rule no plugin raises is inert — it waits for a plugin to raise it, and checks nothing. `/triggers pause <rule>` on an inert binding is a no-op: the binding is stored, paused, and does nothing either way. A plugin with no binding raises a note and nothing more — and an empty list (`pipelines: []`) is the same as no binding: the event raises a note and starts nothing.

**Captures → arguments.** A capture fills the argument of the same name: `captures: { version: '2.2.4' }` fills `args.version`. Nothing else is passed — the text of the post that raised the event never enters the prompt. A capture no argument declares is dropped with a note; a required argument with no capture means that pipeline does not start for this event (the plugin hears nothing — a missing capture is an ordinary event, not a refusal). The argument spec is the whole filter: `pattern`, `enum` and `type` are what #112 called `when`. Each pipeline in `pipelines:` is judged on its own — one that does not match does not stop the others.

**A rehearsal** is marked on the run's row (`RunRow.dryRun?: true`) so the desk and `pipelineRuns` show it as one; it writes no claim, so `pipelineRecover`'s sweep (which resumes runs whose claim has no verdict) never picks a rehearsal up, and a rehearsal cut off by a crash is simply gone.

**A rehearsal event** carries `dryRun: true` beside its rule: the event is `{ rule, captures, dryRun? }`. Every door can rehearse — the event's flag, `run(pipeline, args, { dryRun: true })` for a plugin, `/pipeline run --dry-run <name> …` for a person, a schedule entry's `dryRun: true` — and each sets the run's `dryRun` flag (`PipelineRunOpts.dryRun`). It is not an argument, so neither `args` nor the file's `params` ever list it: the run reads it the way any pipeline run reads the host's own facts — one item in the context the model is given (a `rehearsal` fact that is `true` only for a dry run) and the instruction line beside it that says writes are rehearsed and nothing is changed.

**Once per event.** A fired event is one claim in the runs ledger's dedupe registry (`src/assistant/runs-ledger.ts`, `<host state>/pipelines/dedupe.json`), keyed `event:<plugin>:<rule>:<pipeline>:<hash of the captures>` — the pipeline is in the key because one rule may name several pipelines and each must fire its own run — pruned after `DEDUPE_RETENTION_MS` (30 days, the value the code holds today) unless its run is still open. A reconnect, a catch-up or a repeated post presents the same key and starts nothing. A **rehearsal** neither reads nor writes a claim (`dryRun` is outside the key): it is never blocked by a real event's claim, and it never spends one — a rehearsal of an announcement must not make the announcement unstartable. A run **refused** before it started (`cap-reached`, `disabled`, `agent-not-found`, `invalid-args`) releases its claim, as the schedule seam retires its reservation — the event is not spent just because the lane was full, and the plugin hears the reason. The other doors keep their own keys — a schedule slot `schedule:<id>@<plannedAt ISO>`, so a daily pipeline fires daily, and a plugin's `launch`/`trigger` door its `dedupeKey`, as today. A plugin's `run()` defaults its claim to `plugin:<plugin>:<pipeline>:<argsHash>`, a hash of (pipeline, args) — the same pair fires once; a plugin that wants the same args again passes a fresh `opts.dedupeKey`.

## Enable and pause: where the flags live

Three words with three meanings, kept apart:

- a **schedule entry's** `enabled: true|false` — the file's own say (a team's default, written by hand); absent reads as `true`. Commands never write it: `/schedule pause` writes the person's own `schedules.disabled` below, so pausing never edits a shared file.
- a **pipeline's** `disabled: true` in its definition file — the shop's default for that pipeline, meaningful only when true; and the person's own lever beside the existing settings: `pipelines.disabled: [<name>, …]` in the person's config, written by `/pipeline enable <name>` (removes it) and `/pipeline disable <name>` (adds it). It is a list, not `pipelines.<name>.enabled`: `pipelines` is already a typed settings object (`pipelines.maxConcurrent`, `pipelines.keepRuns`, …) and a pipeline named like a setting would collide with it. A pipeline is off when the person's list names it or — with the list silent about it — its definition says `disabled: true`.
- a **trigger binding's** `triggers.<rule>.paused: true` in the person's config, written by `/triggers pause <rule>` / `/triggers resume <rule>` (default `false`).

A schedule entry has a person's lever of its own as well: **`schedules.disabled: [<entry id>, …]`** in the person's config, written by `/schedule pause` / `/schedule resume` — because pausing a noisy entry written in a project file the team shares must not be a commit. An entry is off when its own `enabled: false` says so or the person's list names it; the desk shows which (`off in the file` / `off by you`).

All of them sit under keys the model may not write (`triggers`, `pipelines.disabled`, `schedules.disabled` in `isLeashKey` beside `ai`, `shell`, `web`), as `allow` and the binding itself do — and in `DAEMON_ROOTS` (`src/config/schema.ts`), beside `pipelines`: a key not there is the client's own, which the running daemon never reads, so `config set schedules.disabled …` would write it and the tick would keep firing. A schedule's `canRun` call that answers `disabled` makes the slot advance past it — the pipeline is off, not busy (see "A skipped slot"); a `cap-reached` answer is not the schedule's question at all — the tick learns the lane is full from the launch's refusal and leaves `nextAt` where it was.

## Explicit run

`/pipeline run release-notes version=1.2.3` — the person bypasses `allow`, and the start records trust in the agent file as any start of theirs does.

## What the ledger says: the pipeline is a field, not the lane

Today a run's lane is its *source*: `sourceKeyOf` (`runs-ledger.ts`) gives `schedule:<id>`, `event:<plugin>:<key>` or `person`, `PipelineLaunchSpec` has no pipeline name at all, and a ledger file is per lane. Two things that need per-pipeline answers cannot be read off that: two pipelines bound to one rule share one file, a pipeline named by three schedule entries is spread over three, and every person's run of every pipeline sits in one lane.

- `PipelineLaunchSpec` gains `pipeline?: string` (the definition's name; absent for a `launch({ agentFile })` call that names no pipeline) — carried on the claim (`DedupeRecord.pipeline`) and written on the run's row (`RunRow.pipeline`).
- A plugin's pipeline call lands in the lane `plugin:<plugin>`, its own beside `schedule:` and `event:`; the pipeline's name is on the row's `pipeline` field, as for every door.
- The lane stays the source, so `flow-assist schedule history <id>` and every existing ledger file keep their meaning; a pipeline's runs are the rows that carry its name, across lanes — what the desk's Pipelines tab and `/pipeline status` read (the `pipelineRuns` read gains a filter by pipeline).
- `pipelines.keepRuns` bounds one lane's file, as today; a pipeline's history is the union of the lanes that carry it, each bounded on its own.

## The screen: the pipeline desk, and runs in the session picker

**A run needs no screen of its own**: a pipeline run already is a session (`pipeline-runs.ts` launches one through the registry), so it is in the session picker (`Ctrl+S`, `/sessions`) and in the work strip's counts. Two additions make it readable there — **the run's own session title**, since today the first line of `launchMessage` (`pipeline-runs.ts`) is what a session's title is taken from and it reads `[Pipeline run: schedule «…» — the host's own voice, not the person's]`: a run titles its session `<pipeline name> · <trigger>` (`release-notes · schedule 09:00`, `release-notes · event repo/release-watcher`, `release-notes · you`), the same words the ledger rows and the desk use; the run's session record carries where it came from — an additive `source` key in the session file (as `promises` / `verdicts` are: `version` stays 1, an older reader ignores it), written at launch, read back on `SessionRow` (`src/assistant/sessions.ts`): `{ kind: 'pipeline'; name: string; agent: string; trigger: PipelineSource }` — the trigger is the launch seam's own `PipelineSource` (`{ kind: 'person' } | { kind: 'schedule'; id } | { kind: 'event'; plugin; key }`, where `key` is the rule the ticket calls a rule), so no second vocabulary for the same thing — present only on a run's session, absent on every ordinary one, and surviving a restart because the record holds it, not the claim (whose `agentFile` lives 30 days); `Enter` opens a live run the way it opens any live session of this brain (the brain's list reports a run it drives as `ours`, which the picker shows as `here` and opens); taking the wheel is not Enter's doing — the first message the person types does it (`personWrite`, `pipeline-runs.ts`), as it does today.

**The definitions get one interactive surface — the pipeline desk**: a picker in the session picker's shape (`src/assistant/session-picker.ts`, a pure state machine: a filter field, a cursor, one `notice` line, keys that refuse with a reason). Each `… list` command opens it on its tab; a capital key beside `J` — `P` — opens it on the Pipelines tab.

| tab | one row each | the row says |
| --- | --- | --- |
| Pipelines | a definition | name, agent, argument count, next run from any schedule naming it (within the schedules the desk has read — the current project and the projects it lists; no daemon-wide scan), last outcome of any door with its trigger; `⚠` and the reason when broken, `off` when off |
| Schedules | an entry | its line (`0 9 * * *`, `every 1h`, `at: …`), zone, pipeline, next run, last outcome, `paused` |
| Triggers | a binding | rule, the plugin that raises it, the pipelines it starts, `paused`, last fire and its outcome |

`next run` counts only the schedules the desk read: the current project's and the person's own, plus any other project the desk lists. A pipeline named by a schedule in a project the desk has not read shows no next run — the desk never scans every project the daemon knows.

`Tab` walks the scopes (`on` / `off` / `all`) — a filter, not the session picker's grouping: the desk still groups its rows by project, the current project first, as the session picker does. The text filter runs over what was read — read when the desk opens, never per keystroke. The keys repeat the session picker's meanings:

- `Enter` — the detail in a panel: description, agent (with its scope, skills, model), declared args, `allow`, the schedules and bindings that start it, the last runs from the ledger (when, trigger, verdict); `Enter` on a run opens its session — the row carries `sessionId` (a new field on `RunRow`, written at the run's end beside its claim's session), so a row whose claim was pruned still opens. A row from before `sessionId` resolves its session through the claim (`DedupeRecord.sessionId`); a claim pruned after 30 days leaves the row with `session gone`, and `Enter` is not offered on it.
- `r` — on the Pipelines tab: run the pipeline now with the definition's declared defaults; an argument that has no default is refused by the definition, and a prefilled one-line args field is a follow-up, not this ticket (the detail panel's `r` runs the pipeline it shows). On a Schedules or Triggers row `r` runs the pipeline that entry or binding starts; on a ledger row in the detail, re-runs it with the same args.
- `e` / `p` — enable and disable a pipeline, pause and resume a schedule entry or a trigger binding. They work on any pipeline — a project's, the person's or a plugin's — and write the person's own config (`pipelines.disabled`, `schedules.disabled`, `triggers.<rule>.paused`), never a shared file; the person's list only ever turns a pipeline off — `p` clears their own entry and nothing else, so a pipeline whose definition says `disabled: true` stays off and the desk says `off in the file` (the file, or its author, is the only way to turn it on). A schedule entry's `p` adds its id to `schedules.disabled` and `p` again clears it — the same asymmetry, its own `enabled: false` being the file's say.
- `^X ^X` — remove, and only from the person's own files: a schedule entry in `<hostStateDir()>/schedules.yaml`, a binding in the person's config, a definition in `<hostStateDir()>/pipelines/`. An entry in a project file or a plugin is refused with the file to edit — the host never rewrites a shared file.
- `^N` — new in the person's own directory: a pipeline writes a stub `<hostStateDir()>/pipelines/<name>.yaml` (the name, then the file to edit), a schedule entry appends to `<hostStateDir()>/schedules.yaml` (the line, then the pipeline); a name whose file already exists refuses with that file's path — the desk never overwrites a file — and the notice says so. `hostStateDir()` wherever a path is named — it is `configDir()` in production and a temp dir under `bun test` (`configDir()` itself is the real `~/.config/flow-assist` whatever `NODE_ENV` says, so code never calls it for these files). A `^N` binding is not offered: `triggers` is the person's own config, written by hand.
- `Esc` — clears the filter, then closes.

An empty tab is never a blank screen: it says what is missing and what makes one — `no pipelines yet — ^N makes one`, `no schedule entries`, `no bindings — a rule is bound in your config under triggers`. A tab that has rows but none in the current scope says so (`3 off — Tab shows all`).

Editing a definition's body (agent, args, allow) is a file edit: the desk shows it and never rewrites it. Its file writes are adding and removing an entry in the person's own directory and writing `id:` on a new one.

The text commands stay the contract, as `/sessions` does: each `… list` opens the desk on its tab, `/pipeline show <name>` and `/pipeline status <name>` print the detail into the log — the same detail the desk's `Enter` panel draws, from one read, `pipelineDetail(name)` — and the CLI verbs (`flow-assist schedule list|history …`) print the same facts to a terminal. The desk is the interactive doorway to the same reads and writes.

## Types

```ts
interface PipelineDef {
  name: string;             // derived: the file's basename without `.yaml`
  description?: string;
  agent: string;
  args: Record<string, ArgSpec>;
  allow: '*' | string[];
}

interface ArgSpec {
  type: 'string' | 'number' | 'boolean';
  required?: boolean;       // default: true
  default?: string | number | boolean;
  pattern?: string;         // regex for string
  enum?: readonly string[];
  description?: string;
}

interface PipelineRunOpts {
  dryRun?: boolean;         // metadata, not args
  dedupeKey?: string;       // overrides the default hash of (pipeline, args)
}

type PipelineRunResult =
  | { ok: true; sessionId: string }
  | { ok: false; reason: 'not-found' | 'not-allowed' | 'disabled' | 'invalid-args' | 'cap-reached' | 'agent-not-found'; message: string };

// Whether a door may start a pipeline right now, without starting it: the same judgments as
// a run, answered as a reason. A schedule asks it to skip a disabled pipeline silently, a
// plugin to tell the person why nothing started.
function canRun(pipeline: string, caller: { kind: 'person' } | { kind: 'plugin'; name: string } | { kind: 'schedule'; id: string } | { kind: 'event'; plugin: string; rule: string }): { ok: true } | { ok: false; reason: 'not-found' | 'not-allowed' | 'disabled' | 'agent-not-found' | 'cap-reached' };
```

A plugin's `run()` presents `{ kind: 'plugin'; plugin }` as its `PipelineSource` — a new kind of `PipelineSource` (`src/server/protocol.ts`) — and its lane is `plugin:<plugin>`, a lane of its own, distinct from `schedule:<id>` and `event:<plugin>:<key>`. Three places switch on the kind and each gets its case: `sourceKeyOf` (`runs-ledger.ts`, a `switch` with no default), `sourceLabel` (`pipeline-runs.ts` — it would otherwise label the call "an event from …"), and the session's `source.trigger`. The pipeline's name rides `PipelineLaunchSpec.pipeline` (the field, not the lane), as it does for every door.

`sessionId` is the one the launch seam already answers (`PipelineLaunchOutcome` in `src/server/protocol.ts`): a run is a session, and its row in the ledger and its screen are that session's. It is present only when the run started — a door that never reached a session answers `ok: false` with its reason, never an empty id.

## Decisions

| Aspect | Decision |
| --- | --- |
| Pipeline → agent file | By name, project > person > plugin |
| A schedule entry's `args` | Fills the pipeline's typed arguments; checked when the files are read; a required one missing makes the entry broken |
| `args` vs the file's `params` | One set of names; a mismatch is checked when a door reads the definition for a run (and by `schedule add`) and refuses the run as `invalid-args` — not a broken file |
| Scope | From the agent file (#185); a pipeline does not override it |
| `allow` | In the pipeline definition: `'*'`, a list of plugin names, or `[]` (person only) |
| `allow` vs the existing launch door | `allow` gates the pipeline door only; `launch({ agentFile })` stays and trust gating still applies to both |
| Explicit run | A person bypasses `allow` |
| `dryRun` per door | The event carries `dryRun: true`; `run(pipeline, args, { dryRun: true })`; `/pipeline run --dry-run`; a schedule entry's `dryRun: true` |
| `disabled` reason | A disabled pipeline answers `disabled` — distinct from `not-allowed` |
| Definition's own lever | `disabled: true` in the YAML (not `enabled`), the shop's default; the person's list wins when it names the pipeline |
| Name | From the file's basename, never a key of the document |
| Broken definition | A file the reader cannot use as a definition (an unknown key, a missing or blank `agent`, an argument spec that does not read): listed with its reason, no door starts it. An `agent` naming nothing is refused at the door (`agent-not-found`) and drawn `not found` in detail |
| Flags' store | `pipelines.disabled: string[]` (a list, beside the existing settings — not `pipelines.<name>.enabled`, which the settings object would swallow), `schedules.disabled: string[]`, `triggers.<rule>.paused`; all unmarkable, and none of them written into a shared file |
| Schedule entry's id | An `id:` the team writes on a shared entry (a slug, typeable); else the daemon's `uuid` written once into the person's own file; else a hash of its identity in a file the host never writes. A migrated registry entry keeps its id |
| Paused time | Not missed time: resuming advances `nextAt` past now, never a catch-up over the pause |
| A run's title | `<pipeline> · <trigger>` — set by the run, never the launch header's first line |
| Attribution | `pipeline` on the launch spec, the claim and the run row; the lane stays the source, so `schedule history` and every existing ledger file keep their meaning |
| Project | Optional on every door — a schedule entry, a trigger binding, a `/pipeline run`, a plugin's `run()`. A run with no project starts in the shell's default directory, reads no project files and no `AGENTS.md`; `shell.roots` still bound it. A definition never carries a project |
| Schedules and triggers | Person-level only — `<hostStateDir()>/schedules.yaml` and `triggers` in the person's config; no project-level schedule file, no project-level binding |
| Project-level pipelines | Read at each access to a project, not cached; visible once the daemon knows the project (live session, run in the ledger, `/pipeline` or `/schedule` in it) |
| Schedule entry's state | `nextAt` and the `every` anchor live in `<host state>/pipelines/schedules-state.json` keyed by id, not in the file |
| The screen | The session picker for runs (with `source` on the row, `Enter` taking the wheel); one pipeline desk (Pipelines · Schedules · Triggers) in the picker's shape, opened by each `list` and a capital key; the text commands stay the contract |
| Plugin API | `host.services.pipelines.run(pipeline, args, opts?)` / `.canRun(pipeline)` — the pipeline door beside `launch` / `trigger`, additive |
| `manifest.pipelines` | Additive, like `manifest.scopes`: `HOST_API` stays 4, an older host ignores the field and a plugin that relies on it checks that the host offers its pipelines |
| `dryRun` | A field of `PipelineRunOpts`, not an argument; read as a fact and an instruction line |
| Running cap | One `pipelines.maxConcurrent` for all sources; a schedule slot that finds the lane full waits (`nextAt` unmoved, a backlog packs into one run), a disabled pipeline's slot advances past it, an explicit run gets `cap-reached` |
| Event wire | `pushPluginEvent` with `kind` = rule, `payload` = `{ captures, dryRun? }`; the note text is never read |
| Dedupe | One key per door: `event:<plugin>:<rule>:<pipeline>:<capturesHash>` for an event, `schedule:<id>@<plannedAt ISO>` for a slot, `plugin:<plugin>:<pipeline>:<argsHash>` for a plugin's `run()` (its `opts.dedupeKey` when given, else a hash of (pipeline, args)), the plugin's own `dedupeKey` for `launch`/`trigger` — claims in the runs ledger's dedupe registry (30-day retention, kept while the run is open). A rehearsal reads and writes no claim; a refused launch releases its claim |
| Captures → args | By name; undeclared captures dropped with a note; a required argument with no capture does not start; the argument spec (`pattern`, `enum`, `type`) is the `when` |
| Rules | A plain word (`[^./]+`); a binding for a rule no plugin raises is inert |
| `triggers` | The person's alone: unmarkable, in `isLeashKey`, read-only in `config_schema` |
| `status` / `canRun` | Both needed; `canRun` answers the reason without starting |
| Pipeline not found | Logged and answered to the plugin as `not-found` |
| Unknown argument | Error, refused before the run starts |
| Last outcome | Last run of any source, with its trigger named |
| Chat commands | `/pipeline list`, `show`, `run`, `status`, `enable` / `disable`; `/schedule list`, `add`, `pause` / `resume`, `remove`; `/triggers list`, `pause <rule>`, `resume <rule>` |
| `/pipeline disable` | Blocks automatic runs: its schedule slots are skipped and advance, an event binding raises a note and does not start; a person may still run it explicitly |
| Pipeline-level scope override | Not needed (for now) |
| One process holds it | Confirmed by code — see "What already holds" |

## Dependencies

| Ticket | State | What it gives | Blocks? |
| --- | --- | --- | --- |
| #109 agent files | closed | Named agent file with parameters, tools, on-ask rules — still current; a pipeline points at one | No |
| #85 `/subagent` | closed | Background job harness; the pipeline seam supersedes the "session made for the run" idea | No |
| #185 agent scope | closed | Scope and model ref the agent file carries; a pipeline inherits it | No |
| #108 scoped pre-authorization | **open** | A scoped grant of named tools and argument constraints for an unattended run | No — deliberate last, optional. Unattended asks use the pipeline seam's existing `pipelines.askWaitMs` deadline, the agent file's `on-ask` rules and the `min(agent.auto, agents.maxAuto)` envelope; anything beyond ends the run with a `stopped` outcome saying where it stopped |
| #105 actionable notifications | **open** | A toast stack with actions (`prompt`, `open`) and a documented `notify` service | No — today the run reports itself through the pipeline outcome alert and `chatNote`. #105 upgrades that: the run's end notification carries an `open` action for what it produced (the session, the MR), and the start notification a `prompt` action |
| #107 worktrees | **open** | `repo` worktree tools + the agent's shell moving into a worktree | No — the driving case (update project, draft MR) runs under the usual y/n and raw git today. #107 upgrades it: the pipeline's run gets a worktree as its working directory |
| #106 notification actions that start a subagent | open | A notification action that starts a subagent | No |
| #193 authoring skills for agent files and scopes | open | An `ops` skill for agent files and scopes — the surfaces that exist today and have no skill at all | No — #192 adds the pipelines/schedules skill itself and leaves the older gap to its own ticket |

## What already exists (0.3.0)

- `src/assistant/schedules.ts` — five-field cron subset, zone arithmetic, registry at `<host state>/pipelines/schedules.json`, `ScheduleEngine` tick (30 s, `SCHEDULE_TICK_MS`), catch-up packing (`instantsBetween`, `MISSED_WINDOW_MAX`), dedupe claims and reservations (`runs-ledger.ts`), `listSchedules` / `addSchedule` / `removeSchedule`.
- CLI `flow-assist schedule add|list|remove|history` (`src/main.ts`), completion in `src/cli/completion.ts`.
- `src/assistant/pipeline-runs.ts` — `launch(PipelineLaunchSpec)`: headless session, `pipelines.maxConcurrent` lane, unattended asks bounded by `pipelines.askWaitMs`, agent file `on-ask` rules, writes envelope `min(agent.auto, agents.maxAuto)`, runs ledger, outcome notification, crash recovery.
- `host.services.pipelines.launch(spec)` / `.trigger(spec)`, `host.services.pushPluginEvent`, `host.services.chatNote` (`src/runtime/services.ts`, `src/server/brain-plugins.ts`, `docs/plugins.md`).
- `docs/usage.md` "Pipelines that run themselves"; `ScheduleSpec` / `ScheduleRow` in `src/server/protocol.ts`; `HOST_API = 4`.

## What already holds: one process, one run

- **One daemon per state dir** — `src/server/daemon.ts` takes a lock beside the socket (`<socket>.lock`, `acquireLock`, `O_EXCL`; a dead pid's lock is taken over by the next `serve`, a live one refuses to start). `ScheduleEngine` lives in the one `LocalBrain` the daemon hosts (`src/server/local.ts`). Two processes of the same person cannot both tick the registry.
- **Dedupe claims** back the lock: a slot's key is `schedule:<id>@<plannedAt ISO>`; the run claims it before its first turn (record-first), a crash between fire and ledger write cannot re-fire it, and a reservation whose run never started is released by the next tick.
- **The running cap** is one `pipelines.maxConcurrent` across every source already (`PipelineRuns`, `pipeline-runs.ts:553`): a launch when the lane is full is refused by name.
- **Added in this ticket**: a schedule slot that meets a full lane waits instead of failing, and a disabled pipeline's slot advances; the event door gets its own key (rule, pipeline, captures) beside the schedule's own; schedules leave the host-state registry for the shareable file; the pipeline definitions and their typed `args` give every door one name to launch by.

## What is added

- Named pipeline definitions (files + `manifest.pipelines`), typed `args`, `allow`, `PipelineRunOpts.dryRun`, `PipelineRunResult` / `canRun`; `project` optional on every door, a run without one starting in the shell's default directory with no project files.
- Schedule kinds `at` and `every`, per-entry `catchUp: once` opt-in, the shareable schedules file and the registry migration, the pause/enable lever.
- `triggers` subtree, `pipelines.disabled` and `schedules.disabled` in `src/config/schema.ts` (`isLeashKey` covers all three); the event → pipeline binding with the `(rule, pipeline, captures)` dedupe.
- `/pipeline`, `/schedule` and `/triggers` chat commands (each `list` showing next run and last outcome), and the pipeline desk behind them — one picker, three tabs (see "The screen").
- New daemon verbs behind them (`src/server/protocol.ts`, `client.ts`, `local.ts`): `pipelineList` (the definitions with their broken/off state), `pipelineRuns` with a pipeline filter, `schedulePause` / `scheduleResume`, and trigger reads/writes (`triggersList`, `triggersPause`, `triggersResume`) — beside the existing `pipelineLaunch`, `pipelineTrigger`, `pipelineRuns`, `pipelineRecover`, `scheduleAdd/Remove/List`.
- A run's own session title and `source` — an additive key in the session record, read on `SessionRow` — and `RunRow.sessionId`.
- An `ops` skill for authoring the three files — the ops plugin's `skills/` gains one beside `plugin-create` and `plugin-migrate`, and the plugin-contract test's citation rule grows to accept a second source (`docs/plugins.md` *or* `docs/usage.md`), since a schedule or a pipeline is a usage surface, not a plugin one.
- `manifest.pipelines` and the pipeline door on `host.services.pipelines` — `run(pipeline, args, opts?)` and `canRun(pipeline)`, beside the existing `launch` / `trigger` — are additive, as `manifest.scopes` is: `HOST_API` stays 4, an older host ignores the field and has no `run`/`canRun`, and a plugin checks that the member it calls is there before calling it (`docs/plugins.md` names the members in the same commit). `docs/usage.md` for the chat/CLI surface; `scripts/ui-frames.ts` for the new commands.

## Not in this ticket

- #108 scoped pre-authorization (last, optional).
- #105 actionable notifications — noted above where it upgrades the run's notifications.
- #107 worktrees — noted above where it upgrades the driving case.
- #106 notification actions that start a subagent.


















