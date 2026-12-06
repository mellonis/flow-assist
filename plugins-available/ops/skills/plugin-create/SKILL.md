---
name: plugin-create
description: Load when writing or reviewing a flow-assist plugin, any language and any size. Five steps from an empty directory, the forms a plugin may take, where each part of the contract is documented, and the rules a new plugin breaks first.
---

# Writing a flow-assist plugin

This is a route, not the contract. The contract is docs/plugins.md of the
flow-assist checkout. Open it and read the section the task needs; a reference
marked with the section sign is that file's heading, spelled exactly as its
heading. This file never overrides what it says, and no version number ever
appears here — a plugin's manifest takes its numbers from the host (through
`plugin_new`), never from this file.

## 1. From an empty directory

1. `plugin_new name "<one line>"` — writes `manifest.json`, `package.json`,
   `src/index.ts` and `README.md` into ./name. Stand inside the flow-assist pod
   (next to `plugins-available/mcp`) or ask the person to be placed there — the
   link in step 3 is spelled relative to it.
2. Read `«src/index.ts»` as it is and cut what the task does not need — `tools`,
   `commands`, `components`, `setup`, each block says what removing it costs.
   `keycaps` returning a non-empty list means "my screen is active": a plugin
   with no screen keeps it empty or absent
   («§ Commands, keys and the footer»).
3. Enable: `ln -s ../name plugins-enabled/name`, then `plugins trust name`.
4. Run the host and look: `:plugins` the panel, `L` the log — a plugin that fails
   to load is named there in its own words.
5. The skeleton is a working plugin: `«manifest.json»`, `«package.json»` and
   `«src/index.ts»` are one whole of four files (the shape the host's own tests
   execute against). Read the three of them together the first time; the walk
   in "Writing a plugin" builds the same one a step at a time.

## 2. The forms a plugin may take

- **Tools and `:` commands only, no screen** — the smallest form. `brainOnly` in
  the manifest when the daemon runs the work (MCP, a browser) and the UI half
  has no reason to load its module; a brain-only plugin's manifest is read
  before its code and its screen never mounts («§ Where the halves run»).
- **A screen** — `components.view` plus `keycaps` and `entry` («§ Screens»); its
  manifest names the versions it fits («§ Compatibility»).
- **Not a JS plugin at all**: `run`/`connect` makes it a process in another
  language («§ A plugin in another language»).

## 3. Where each part of the contract lives

- Plugin layout, manifest, trust — «§ Where a plugin lives»
- The shape's hooks, the builder, `make` — «§ The builder»
- Tools, `ctx`, edits, y/n — «§ Tools for the model»
- `ui`, `host`, the room a surface gets — «§ What a plugin is given: `{ ui, host }`»
- Commands, keys, footer hints — «§ Commands, keys and the footer»
- A screen the host mounts — «§ Screens»; one the model opens —
  «§ Screens the model can open»
- The chat's `chatContext`, `afterWrite` — «§ The chat's two hooks»
- The version ranges a manifest names — «§ Compatibility»
- Shipping: dependencies, `build`, packs — «§ Shipping it»

"Commands, keys and the footer" and "What a plugin is given" together answer how
a surface shares the screen with the chat.

## 4. The rules a new plugin breaks first

1. `{ ui, host }` — hooks flow from `ui`, types from `ui`'s imports
   («§ What a plugin is given: `{ ui, host }`»). A second React breaks every hook.
2. Never spread `host.services`: hand it along, read members at call time. A
   spread copies own properties only and silently drops `chatLLM`, `config`,
   `showMessage`, `pushLog` («§ What a plugin is given: `{ ui, host }`»).
3. A write tool refuses by throwing. What it returns counts as done
   («§ Tools for the model»).
4. `ctx?.reportChange?.(…)`, `ctx?.attachImage?.(…)`: outside the chat there is
   no `ctx` to call («§ Tools for the model»).
5. What a footer hint reads from you is written in the setter, synchronously:
   the host draws the footer before the surface re-renders
   («§ Commands, keys and the footer»).
6. `keycaps` answers `<cap> <label>` hints, the cap from `host.keyCap('<action>')`,
   and `[]` while the screen is not active («§ Commands, keys and the footer»).
7. Layout by `host.useSurfaceSize()`, never by terminal size: the host cuts what
   does not fit («§ Screens»).
8. Colours live in `manifest.json`'s `colors` — `${base.<role>}` where a host
   colour is meant — not in the shape («§ Where a plugin lives»).

## 5. Next, read

- docs/plugins.md top to bottom the first time: the walk "Writing a plugin"
  builds one plugin through every hook this skeleton touches.
- docs/usage.md for how the app behaves (the chat, keys, sessions);
  docs/config.md for config and plugins management.

A plugin is a guest on the person's screen and runs with the app's rights. A step
they did not ask for that would reach beyond this plugin's own files stops here.
