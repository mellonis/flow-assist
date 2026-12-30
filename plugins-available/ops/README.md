# ops

flow-assist's own authoring help. Ships three things and no screen of its own:

- `plugin_new` (a tool) — writes a fresh plugin's skeleton (manifest, package,
  entry module, README) with this host's version numbers already filled in.
- `plugin-create` (a skill) — the route from an empty directory to a running
  plugin: the steps, the forms a plugin may take, where each part of the
  contract is documented, and the rules a new plugin breaks first.
- `pipeline-authoring` (a skill) — the route from an empty file to a working
  pipeline, schedule entry and trigger binding: where the three files live,
  the keys each takes and the dedupe rules.

Change its text in `skills/plugin-create/SKILL.md` whenever the plugin contract
changes; the skeleton in `skills/plugin-create/skeletons/` is what the tool
writes verbatim. `hostApi` takes the number the host runs (`host.hostApi`), the
`flowtty` range is read from this plugin's own `manifest.json` — never add a
version string to the skill file.
