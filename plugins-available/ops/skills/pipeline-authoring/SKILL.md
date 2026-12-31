---
name: pipeline-authoring
description: Load when writing or reviewing a flow-assist pipeline definition, a schedule entry or a trigger binding. Where the three files live, the keys each takes, the dedupe rules, and the docs/usage.md headings that hold the contract.
---

# Writing a pipeline, a schedule entry or a trigger binding

This is a route, not the contract. The contract is docs/usage.md of the flow-assist
checkout; a reference marked with the section sign is that page's heading, spelled
exactly as its heading. Read the section the task needs; nothing here overrides it.

## The three files

- **A pipeline definition** is a YAML file named after its pipeline
  («§ The pipeline file»): the project's `<git root>/.flow-assist/pipelines/<name>.yaml`
  (read only inside `shell.roots`, as the project's agent files are); yours,
  `pipelines/<name>.yaml` in the host state directory (the config directory,
  `~/.config/flow-assist`); or a plugin's files listed under `pipelines` in its
  `manifest.json` and named `<plugin>/<name>`. The basename before `.yaml` is the
  name — letters, digits and `-`; `name` is not a key of the document and is
  refused there. A project's definition shadows yours of the same name; a plugin's
  name carries its plugin, so it competes with neither.
- **A schedule entry** lives in your one `schedules.yaml` in the config directory —
  there is no project-level schedule file («§ The schedule file»).
- **A trigger binding** lives in your config under `triggers.<rule>`
  («§ The trigger binding»). `triggers` is the person's alone — a leash root the
  model can never write. The binding is written by hand or with
  `flow-assist config set`, and the desk refuses to make one («§ The pipeline desk»).

## The pipeline document

Keys: `description`, `agent`, `args`, `allow`, `disabled`, `seed` — nothing else
(«§ The pipeline file»).

- `agent` names an agent file; scope, model and the writes envelope come from that
  file, never from the pipeline.
- `args` declares the run's typed arguments: each `type` is `string`, `number` or
  `boolean`; `required` is true unless it says `false`; optionally `default`,
  `pattern` (strings only), `enum` (strings only) and `description`. `args` and the
  agent file's `params` are one set of names: every argument is a parameter of that
  file, and a parameter the file requires is declared or carries a real default — a
  pipeline may demand more than the file does, never less. The door checks the
  agreement when it reads the definition for a run, and `schedule add` checks it too.
  A run with an undeclared name, a missing required argument, or a value off its
  `type`, `pattern` or `enum` refuses `invalid-args` before it starts.
- `allow` says which plugins may start it: `'*'`, a list of plugin names, or `[]` —
  absent reads as `[]`. It gates a plugin's `run(name)` (and its `canRun`) only: your
  own start, a schedule entry, a trigger binding and a plugin's `launch` never meet
  it, though every automatic start still needs the agent file's trust record.
- `disabled: true` is the definition's own off switch: only editing the file turns it
  on, and clearing `pipelines.disabled` does not. The automatic doors — a schedule
  slot, an event binding, a plugin's `run` — refuse it, while you may still run it
  explicitly («§ Enable and pause»).
- `seed` is free text the run gets as its own note (the launch's draft), never an
  argument.
- A document with an unknown key or a bad value is **broken**: the desk and
  `/pipeline list` show its reason and no door starts it.

## The schedule entry

One list in `schedules.yaml`, each entry naming one pipeline and exactly one kind
(«§ The schedule file»):

- `cron` — the five-field line (`*`, `*/n`, a value, a range, lists of those); the
  entry must name `timezone`, the wall the line reads on. A cron line without one is
  broken and never fires.
- `at` — one moment: an ISO instant with its offset, or a wall time
  `YYYY-MM-DD HH:MM` (e.g. `2026-06-01 09:00`) with the entry's `timezone`.
- `every` — `<n>m|h|d`, with a floor of one minute, counted from the moment the daemon
  first sees the entry.

Also on an entry: `args` fills the pipeline's arguments with literal text, checked
when the files are read — an `args` value that does not bind (a missing required
argument, a blank one, a value off its `type`, `pattern` or `enum`, or an undeclared
name) makes the entry broken; `catchUp: once` gives one catch-up run at the next
start for slots missed while the host was down (absent replays nothing); `dryRun: true`
makes its runs rehearsals; `enabled: false` turns the entry off for everyone sharing
the file; `project` is where the run starts (absent — no project); `id` names the
entry (letters, digits and `-`, unique in the file) and an entry written without one
gets a uuid written back into the file on the first read. `schedule add` writes an
entry with `catchUp: once` and `enabled: true` — `--no-catch-up` leaves the catch-up
out.

## The trigger binding

```json
{ "triggers": { "<rule>": { "pipelines": ["<name>"], "project": "/path", "paused": false } } }
```

The rule is a plain word with no `.` or `/` in it — it is a config path segment, so
`flow-assist config set triggers.<rule>.pipelines '["<name>"]'` reaches its keys.
`paused` absent reads as false; `project` absent means the run starts with no project.
A plugin raises an event over `host.services.pushPluginEvent` (docs/plugins.md, "One
half telling the other: `pluginEvent`") carrying `captures` — scalars: strings, finite
numbers and booleans — and an optional `dryRun` («§ The trigger binding»). The
captures fill the pipeline's arguments of the same name; nothing else from the event
passes, a capture no argument declares is dropped with a log line, and a required
argument the event does not capture means that pipeline does not start for this
event, while the pipelines beside it on the rule are judged on their own. A binding
for a rule no plugin raises is inert and waits.

## Dedupe: one claim per piece of work

A run holds a claim under its dedupe key; the same key presented again starts no twin.

- **An event** — once per `(rule, pipeline, captures)`, under
  `event:<plugin>:<rule>:<pipeline>:<hash>`, the hash over the bound argument values
  with the names sorted. A run refused before it started (`cap-reached`, `disabled`,
  `agent-not-found`, `invalid-args`) releases its claim, so the next observation may
  start it.
- **A schedule slot** — `schedule:<id>@<plannedAt>`, the planned instant in ISO form; a
  missed window with `catchUp: once` packs its slots into one run and claims each.
- **A plugin's `run()`** — the default key is
  `plugin:<plugin>:<pipeline>:<hash>` over the bound arguments, so the same work runs
  once.
- **A rehearsal** (`dryRun: true` on a schedule entry, an event or a plugin's run, or
  `/pipeline run --dry-run`) reads no claim and writes none: it is never blocked by a
  real claim — an event's, a schedule slot's, a plugin's — and never spends one.

## Where the rest is

- The four doors, a run's session title and the wheel hand-back —
  «§ Pipelines that run themselves».
- What is off and which lever says so — «§ Enable and pause».
- `/pipeline`, `/schedule` and `/triggers` — «§ The chat commands».
- The `P` desk, its rows, `r`/`e`/`p`/`^X ^X`/`^N` — «§ The pipeline desk».
- A run with no project — «§ A run without a project».
