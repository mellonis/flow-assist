# ops

flow-assist's own authoring help. Ships five things and no screen of its own:

- `plugin_new` (a tool) — writes a fresh plugin's skeleton (manifest, package,
  entry module, README) with this host's version numbers already filled in.
- `plugin-create` (a skill) — the route from an empty directory to a running
  plugin: the steps, the forms a plugin may take, where each part of the
  contract is documented, and the rules a new plugin breaks first
  (docs/plugins.md).
- `plugin-migrate` (a skill) — the route from a host update that breaks a
  plugin to a plugin that fits again: what the numbers mean and the order to
  check a plugin in (docs/plugins.md).
- `pipeline-authoring` (a skill) — the route from an empty file to a working
  pipeline, schedule entry and trigger binding: where the three files live,
  the keys each takes and the dedupe rules (docs/usage.md).
- `agent-authoring` (a skill) — the route for writing or fixing an agent file,
  a scope or a skill: where each file lives, the header keys, the name and
  parameter rules, and the rules the model breaks first (docs/usage.md).

Change its text in `skills/plugin-create/SKILL.md` whenever the plugin contract
changes; the skeleton in `skills/plugin-create/skeletons/` is what the tool
writes verbatim. `hostApi` takes the number the host runs (`host.hostApi`), the
`flowtty` range is read from this plugin's own `manifest.json` — never add a
version string to the skill file.
