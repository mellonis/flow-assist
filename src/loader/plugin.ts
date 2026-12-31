// Plugin factory. Each plugin module (`src/loader/plugins/*` or the host's
// plugins-enabled/) exports a `build<X>Plugin({ renders, config, make })` and
// wraps its shape in `make`, which injects the name, the config slice
// (`config.plugins.<name>`) and the `keys` field (default hotkeys; `[]` =
// disabled). Extracted into its own module so the registry (`registry.ts`) and
// the plugins themselves can both import it without a cycle.
import type { ContextItem } from '../assistant/screen-context.js';
import type { ArgComplete, ArgValues } from '../config/commands.js';
import type { PluginApi } from '../runtime/plugin-api.js';
import type { ScreenDecl } from '../runtime/screens.js';

export type { ContextItem, ScreenDecl };

// A skill a plugin serves to the host's registry (`docs/plugins.md`, "Skills a plugin
// serves"). Its id is the whole identity — `mcp/<server>/<skill-path>` — and the host
// reads the server from the id's second segment.
export interface PluginSkill {
  id: string;          // mcp/<server>/<skill-path>
  name: string;        // the display name (frontmatter `name`)
  description: string; // one line
  path: string;        // the SKILL.md resource URI
  hash: string;        // sha256 over the listing's resource list (uri + digest, in order)
  filePaths: string[]; // paths under the skill's root, SKILL.md first
  read(file?: string): Promise<{ ok: true; text: string } | { ok: false; message: string }>;
}

// Input shape — the plugin author supplies this; `make` fills in the host-owned
// fields (`name`, `config`, `keys`). `keyActions` is a legacy alias for `keys`;
// `modals` is accepted but not part of the resolved `Plugin` contract.
export type PluginShape = {
  name: string;
  commands?: Command[];
  keys?: Record<string, string | string[]>;
  keyActions?: Record<string, string | string[]>;
  views?: Record<string, unknown>;
  // How the blocks this plugin's tools report are drawn: kind → renderer, qualified
  // `<plugin>:<kind>` by the host (docs/plugins.md, "Showing what a tool does").
  viewRenderers?: Record<string, (data: unknown, ctx: unknown) => unknown>;
  surface?: string;
  modals?: string[];
  configSchema?: unknown;
  components?: Record<string, (api: unknown) => unknown>;
  tools?: unknown[];
  services?: Record<string, unknown>;
  aiTools?: unknown[];
  // Context-aware footer hints: a function of `{ ui, host }` returning the `<key>: <label>`
  // hints for the plugin's CURRENT context, or `[]` when its surface is inactive.
  // The host footer = its base (`: commands`) + concat of each plugin's
  // non-empty `keycaps`. Optional — absent/null means `() => []`.
  // The key in a hint is `host.keyCap('<action>')` — the cap of what the action is
  // bound to NOW — never a letter written in the plugin: the person can remap it,
  // and the hint would then name a key that does nothing. `''` means unbound: show
  // no hint for it.
  keycaps?: (api: unknown) => string[];
  // The key actions that lead INTO the plugin from the host's start screen (e.g.
  // `['boardPicker']`). The start screen names these beside the plugin; without
  // `entry` it lists every key the plugin binds.
  entry?: string[];
  // The screens the host may open for the plugin — its entry screen and any other, each
  // with the params it takes and the function that puts it up (src/runtime/screens.ts;
  // docs/plugins.md, "Screens the model can open"). A plugin's own tools open one with
  // `host.open(screen, params)`, the model an entry screen with `ui_open`.
  screens?: Record<string, ScreenDecl>;
  // One line saying what the plugin is — shown on the start screen. Taken from the
  // plugin's manifest.json when the shape does not set it.
  description?: string;
  // Whether the plugin keeps data in `services.cache` (default true). The footer
  // offers "flush cache" only while such a plugin is showing hints; a plugin with
  // nothing in the cache says `false`, so its hint does not advertise one.
  usesCache?: boolean;
  // A per-plugin setup hook the host calls ONCE with the plugin's `{ ui, host }` before any
  // of its components mount. A plugin uses it to seed its cross-component store
  // channel (e.g. tracker's `createTrackerStore(host)`), so hooks that read the
  // store during render never see an uninitialized one.
  setup?: (api: unknown) => unknown;
  // What the plugin's screens show right now, as items the model reads and the chat's
  // title names: `{ label: 'Board: Frontend', text: 'filter: mine · cursor on ABC-12' }`.
  // Asked before every request; the host sanitizes and caps them and frames them as
  // data (docs/plugins.md, "The chat's two hooks"). `[]` / `null` — nothing on screen.
  chatContext?: (api: unknown) => ContextItem[] | null | undefined;
  // Deprecated — `chatContext` replaces it: one short id of what the screen is about,
  // read as a single item with no text. Ignored when the plugin has `chatContext`.
  chatSubject?: (api: unknown) => string | null | undefined;
  // Called after a chat turn in which a write tool was confirmed and applied, so a
  // plugin reloads what it shows — otherwise the screen keeps the text from before
  // the write. May return a promise; a failure is logged.
  afterWrite?: (api: unknown) => unknown;
  // One half of a plugin calling the other across the daemon socket
  // (`BrainClient.pluginCall`, `src/server/protocol.ts`): the hook a client half's
  // `host.services.brainClient.pluginCall('<plugin>', call, args)` reaches in the
  // plugin's DAEMON instance — its brain half (`docs/plugins.md`, "Where the halves
  // run"), given that instance's pair, the caller's call word and its arguments. What it
  // returns is the caller's `{ ok: true, value }`; a throw is answered as
  // `«<plugin>» call failed: <message>`. Optional: a plugin without it answers
  // `«<plugin>» takes no such calls`.
  call?: (api: PluginApi, call: string, args?: unknown) => Promise<unknown> | unknown;
  // Settles once the plugin is done with what it waits on at start — the `mcp` plugin's
  // first attempt at every server, connected or not. The app draws without waiting for
  // it and names the plugin as starting until then; the one-shot prompt and the CLI wait
  // for it before they read the tools (docs/plugins.md, the builder's `ready`).
  ready?: Promise<unknown>;
  // The skills the plugin serves now — a server it talks to, a set it builds at runtime.
  // The host asks whenever it reads the skill list (the turn's list at its first request,
  // a `/skill` listing, a `skill` tool call): answer at once from what the plugin already
  // holds, never block. An older host never calls the hook and the plugin still runs
  // (docs/plugins.md, "Skills a plugin serves").
  skills?: () => PluginSkill[];
};

// What a builder hands to `make`: the host injects the name.
export type PluginInput = Omit<PluginShape, 'name'> & { name?: string };

// A plugin command. The host prefixes the command name at load time; the base
// fields (`usage`/`minArgs`/`maxArgs`/`description`/`run`) are optional because
// a plugin command may rely on being merged with a base command of the same name
// (source behaviour) or declare only `name` + `run`.
export type Command = {
  name: string;
  aliases?: string[];
  usage?: string;
  minArgs?: number;
  maxArgs?: number;
  description?: string;
  // `false` keeps the command out of the `:` line's ↑/↓ history — for a command whose
  // argument may carry a secret (a token, a header). Declared, never decided per call.
  history?: boolean;
  // The values the first argument takes, and the `:` line completes it from: a list
  // of words, or a function read when the line is drawn (for a list that changes);
  // a value may be `{ value, label }` to show a word beside it (docs/plugins.md,
  // "Commands, keys and the footer"). Optional, so a plugin without it is unchanged.
  values?: ArgValues;
  // The values of every word of the argument, given the words before it — for a later
  // word that takes a value too (`mcp disable <server>`). Takes over from `values`.
  complete?: ArgComplete;
  // `true` — the command is also the chat's `/name`, run with the chat's ctx (`surface:
  // 'chat'`, `say`, `openPanel` — docs/plugins.md, "Commands, keys and the footer"). The
  // chat's own commands keep their names.
  chat?: boolean;
  // What `run` returns is its answer to the person for a command that cannot act: the
  // `:` line prints a returned line as its one-line toast, and awaits a promise of one.
  // A `run` that acted returns nothing — that silence is its success. A throw (or a
  // rejection) is answered too, never swallowed: `command failed: <name> — <why>` on
  // the `:` line, the chat's error line in the chat.
  run?: (ctx?: unknown, arg?: string) => string | void | Promise<string | void>;
};

// Resolved plugin — `make`'s output. `config` is the plugin's config slice,
// `keys` is the normalized binding map (`Record<string, string[]>`).
export interface Plugin {
  name: string;
  config: Record<string, unknown>;
  keys: Record<string, string[]>;
  commands?: Command[];
  views?: Record<string, unknown>;
  // How the blocks this plugin's tools report are drawn: kind → renderer, qualified
  // `<plugin>:<kind>` by the host (docs/plugins.md, "Showing what a tool does").
  viewRenderers?: Record<string, (data: unknown, ctx: unknown) => unknown>;
  surface?: string;
  // The defaults of the plugin's surface per scheme and its specimen, set by the loader
  // from the plugin's manifest.json (`colors`, `preview` — ./palette-manifest.ts); a
  // plugin's code does not set them. The surface resolves into `theme.<plugin>`.
  palette?: { dark: Record<string, string>; light: Record<string, string> };
  preview?: unknown;
  configSchema?: unknown;
  components?: Record<string, (api: unknown) => unknown>;
  tools?: unknown[];
  services?: Record<string, unknown>;
  aiTools?: unknown[];
  keycaps?: (api: unknown) => string[];
  entry?: string[];
  screens?: Record<string, ScreenDecl>;
  description?: string;
  usesCache?: boolean;
  // Where the plugin lives on disk, set by the loader (the place its trust was checked
  // at); absent on a built-in. The host resolves the files a manifest lists against it.
  dir?: string;
  // The manifest's `brainOnly` (src/loader/compat.ts), set by the loader: no client half,
  // so the client never imports it and its `commands` cannot run on the person's screen.
  // The model's `## Commands` block says so rather than name a form that does not work.
  brainOnly?: boolean;
  setup?: (api: unknown) => unknown;
  chatContext?: (api: unknown) => ContextItem[] | null | undefined;
  chatSubject?: (api: unknown) => string | null | undefined;
  afterWrite?: (api: unknown) => unknown;
  // One half of a plugin calling the other across the daemon socket
  // (`BrainClient.pluginCall`, `src/server/protocol.ts`): the hook a client half's
  // `host.services.brainClient.pluginCall('<plugin>', call, args)` reaches in the
  // plugin's DAEMON instance — its brain half — given that instance's pair, the caller's
  // call word and its arguments. What it returns is the caller's `{ ok: true, value }`;
  // a throw is answered as `«<plugin>» call failed: <message>`. Optional: a plugin
  // without it answers `«<plugin>» takes no such calls`.
  call?: (api: PluginApi, call: string, args?: unknown) => Promise<unknown> | unknown;
  ready?: Promise<unknown>;
  // The skills the plugin serves now, as on the shape: asked whenever the host reads the
  // skill list, and answered at once from what the plugin already holds.
  skills?: () => PluginSkill[];
}

export type MakeFactoryConfig = {
  plugins?: Record<string, Record<string, unknown>>;
};

// Returns a `make(name, shape)` function that closes over `config`. `make`
// injects the plugin name, its config slice (`config.plugins.<name>`) and the
// `keys` field (default hotkeys; `keyActions` is the legacy alias for `keys`).
// `[]` = the action is disabled.
// The slice is the config's own object, put in place when the config has none: a value
// set while the app runs (`config set`, the model's `config_set`) is laid on the
// running config, and a plugin handed a detached `{}` would never see it.
export function makeFactory(config: MakeFactoryConfig = {}) {
  return (name: string, shape: PluginInput): Plugin => {
    const plugins = (config.plugins ??= {});
    const own = plugins[name];
    // A value that is not an object (a hand-edited `true`) is left as it is.
    const slice = own === undefined ? (plugins[name] = {}) : own && typeof own === 'object' && !Array.isArray(own) ? own : {};
    return {
      ...shape,
      name,
      config: slice,
      keys: (shape.keys ?? shape.keyActions ?? {}) as Record<string, string[]>,
    };
  };
}

export type Make = ReturnType<typeof makeFactory>;