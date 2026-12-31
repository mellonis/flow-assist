// Host App shell + two-phase input dispatch. `renderApp` builds what a plugin is given,
// `{ ui, host }` (src/runtime/plugin-api.ts), once per plugin and hands it to every
// plugin's `components[slot]` factory and hooks, then renders a
// minimal shell: a title bar, a content slot for the active view, the plugin
// component overlay (each modal gates itself via its own state — closed modals
// return null), and a bottom line (command line / toast message / footer hints).
// Input is dispatched two-phase: observers never consume, then the consumer race
// (`partitionInput`/`runConsumers`), then the host fallback (command line `:`,
// Esc back, `x` clear cache; quitting is `:quit` or Ctrl+C twice — the three keys that
// take a second press are the App's own, before any of this: src/runtime/exit-keys.ts).

import { pluginConfigs } from '../loader/tools.js';
import { Box, Text, DialogHost, render, useApp, useColorScheme, useInput, useTerminalSize, type CopyEvent } from '@flowtty/react';
import { editorReducer, nextGrapheme, type Backend, type Key } from '@flowtty/core';
import { Fragment, createContext, createElement as h, useContext, useEffect, useRef, useState } from 'react';
import { HOST_API } from '../version.js';
import type { PluginApi, PluginHost, PluginUi } from './plugin-api.js';
import type { PluginEvent } from '../server/protocol.js';
import { identityToken } from './plugin-identity.js';
import { makePluginUi } from './plugin-ui.js';
import { createServices, ownSettingsRefusal } from './services.js';
import type { HostServices } from './services.js';
import { registerInputHandler, useToast } from './hooks.js';
import type { LazyInputEntry } from './hooks.js';
import {
  buildCommandRegistry,
  buildKeys,
  buildViewRegistry,
  collectViewRenderers,
  commandContextFor,
  cacheInPlay,
  composeFooterHints,
  findIn,
  helpFor as helpForRegistry,
  keycapHints,
  oncePerPlugin,
  partitionInput,
  runConsumers,
} from '../loader/registry.js';
import { BASE_COMMAND_NAMES, BASE_COMMANDS, HOST_CHAT_COMMANDS, completeCommand, describeConfigValue, flattenConfigPaths, parseConfigArgs, unquoteValue } from '../config/commands.js';
import { cellWidth } from '../cells.js';
import { lineTab, lineViewWithList, listKey, newListState, type ListState, type TabWalk } from '../config/commandline.js';
import { hostConfigSchema, isDaemonKey } from '../config/schema.js';
import {
  applyConfigChange,
  checkConfigFiles,
  configSource,
  configValue,
  declineConfigChange,
  parseValue,
  RESTART_NOTE,
  resetSessionConfig,
  saveConfigSetting,
  configSchemaAt,
  inConfigJson,
  setConfigValue,
  unsetConfigValue,
} from '../config/load.js';
import { bindingGlyph, isKey, isMouseKey, keyGlyph } from '../playback/keys.js';
import { ARM_MS, armHint, armKeyOf, armStep, type Arm } from './exit-keys.js';
import { createFrameMeter, metered, type FrameMeter } from './frame-stats.js';
import { copyToClipboard } from '../assistant/copy.js';
import { readClipboardImage, type ClipboardImage } from '../assistant/images.js';
import { legacyRootsNote } from '../assistant/shell.js';
import { redactSecrets, refreshSecrets } from '../assistant/secrets.js';
import { llmConfigNotes } from '../assistant/llm-endpoint.js';
import { collectContext } from '../assistant/screen-context.js';
import { baseInk, buildModels, resolveAppTheme, themeStartNotes } from '../playback/theme.js';
import type { ColorScheme, ResolvedTheme } from '../playback/theme.js';
import { oldThemeKeys, paletteKeys, type SurfaceKeys } from '../playback/palette-config.js';
import { schemeFor, type ThemeMode } from '../playback/theme-mode.js';
import type { Command } from '../loader/plugin.js';
import type { Plugin, PluginShape } from '../loader/plugin.js';
import { renderHome } from '../views/home.js';
import { createLatePlugins, joinIndex, type LatePlugins } from '../loader/late.js';
import { createPluginsPanel, type PluginSite } from './plugins-panel.js';
import { binaryNote, daemonNote, expectedPlugins, type ExpectedPlugin } from './daemon-compare.js';
import type { DaemonReport } from '../server/protocol.js';
import { panelKey as commandPanelKey, panelAnswer, panelKeys, panelRows, panelStart, panelTop, type PanelSpec, type PanelState } from '../assistant/command-panel.js';
import { renderCommandPanel, renderCompletionList } from '../views/modals.js';
import { HELP_KEY } from '../views/hints.js';
import { redactDeep } from '../assistant/secrets.js';
import { isRemotePlugin, stopRemotePlugin } from '../remote/index.js';
import { UntrustedPluginError } from '../loader/build.js';
import { BUILTIN_PLUGINS, createScreens } from './screens.js';
import { agentPluginsOf, brainOnlyPluginsOf } from '../assistant/agent-plugins.js';
import { pluginSkillsOf } from '../assistant/plugin-skills.js';
import { pluginStateDirFor } from './plugin-state.js';
import { commandClaims, commandClashNote } from '../loader/command-claims.js';
import { CHAT_COMMANDS } from '../assistant/chat-commands.js';
import type { DaemonOnlyCommand } from '../loader/manifest-commands.js';
import { daemonOnlyCommandNamed, daemonOnlyCommandRoute } from './daemon-commands.js';
import { outsideWork } from './background-work.js';
import { FOOTER_ROWS, TITLE_ROWS, chatModeOf, panelLayout, type ChatMode, type PanelLayout } from './panel-layout.js';

// The host's own plugins: they ARE the host, so the start screen does not list them
// among the guests.
// The host's furniture drawn over everything, the docked chat included, and the corner
// of the terminal each piece places itself from: the reminder is laid out over the
// whole terminal from its top-left corner, and the keycaps panel floats in from the
// bottom-right one.
const TOP_LAYER: Record<string, 'topLeft' | 'bottomRight'> = { 'core:reminder': 'topLeft', 'keycaps:keycaps': 'bottomRight' };

// ─── Two-phase input dispatch ────────────────────────────────────────────────
// Observers (mode 'observe') always run, never consume; then the consumer race
// (`partitionInput`/`runConsumers` — the first handler returning STRICT `true`
// short-circuits); then the host fallback. `registry` may hold lazy `{ get }`
// wrappers or resolved entries; `partitionInput` unwraps lazily either way.
type UiState = {
  cmdOpen?: boolean;
  // The runtime's own panel (`:plugins`) is up and holds the keys.
  hostPanel?: boolean;
  modalActive?: boolean;
  view?: string;
  overlay?: string;
};
type InputKey = { name?: string; [k: string]: unknown };

export function twoPhaseDispatch(
  registry: LazyInputEntry[],
  ui: UiState = {},
  key: InputKey = {},
  fallback?: () => boolean,
): boolean {
  // A mouse button (press / drag / release) is flowtty's drag-selection, which runs
  // on its own path whatever a handler returns. Almost nothing here is written for
  // one, and several read an unknown key as "any key": the y/n pause and an open
  // question swallow every key, the command line's catch-all consumes it, the keycaps
  // panel would draw a cap per dragged cell — and every consumed key costs a
  // re-render. So a button reaches ONLY a handler that asked for it (`mouse: true`),
  // and never the host fallback: a handler that opts in knows what is under the
  // pointer, which is the whole of what a button means.
  if (isMouseKey(key.name)) {
    const { consumers } = partitionInput(registry, ui);
    return runConsumers(consumers.filter((c) => c.mouse === true), key, ui);
  }
  const { observers, consumers } = partitionInput(registry, ui);
  for (const o of observers) o.handler(key, ui); // observers never consume
  if (runConsumers(consumers, key, ui)) return true;
  return fallback ? fallback() : false;
}

// ─── Host service bindings the App reassigns each render ───────────────────
// `createServices` (services.ts) wires the generic slice with no-op stubs for
// the React-bound members (showMessage/pushLog/notify/logs/view). The App
// reassigns them per render so plugins reading `host.services` see the live
// channels (same object, mutated by reference).
type ReactBoundServices = {
  showMessage: (msg: string) => void;
  pushLog: (entry: string) => void;
  notify: () => void;
  logs: string[];
  reminder: string | null;
  showReminder: (text: string) => void;
  dismissReminder: () => void;
};

// ─── App shell ──────────────────────────────────────────────────────────────
export interface RenderAppInput {
  plugins: Plugin[];
  config: Record<string, unknown>;
  onExit: () => void;
  // The renders bundle the load step handed each plugin builder; accepted here so
  // runtime plugin loading can thread it through, unused by the App itself
  // (components, not views, mount here).
  renders?: Record<string, unknown>;
  // The assembled tool registry — passed to `createServices` so the synthetic
  // `<plugin>:aiTools` groups populate `pluginAiTools`. Optional: a test that
  // needs no tools leaves it out.
  tools?: import('../loader/tools.js').ToolRegistry;
  // How long a toast stays, in ms (default `TOAST_MS`, 4 s). Only tests change it.
  toastMs?: number;
  // Reads the image on the system clipboard into a file (`readClipboardImage`, the
  // platform's tools). Only tests pass one — a fake clipboard, no tools run.
  clipboardImage?: () => ClipboardImage;
  // Where the host looked for plugins when it found none (`noPluginsNote`). It goes
  // into the log and onto the start screen: a binary started from the wrong place
  // otherwise just looks like an assistant with fewer tools.
  pluginsNote?: string;
  // What the loader said about the plugins it skipped (`loadPlugins`' notes): each goes
  // into the log.
  loadNotes?: string[];
  // What the chat's `!!command` runs with — which `script`, the process, the signals.
  // Only tests pass one: the test backend has no terminal to hand to a program.
  interactive?: import('../assistant/interactive.js').InteractiveDeps;
  // What the TTY backend took off the console while it holds the screen (its
  // `onConsole`, src/runtime/console-log.ts): each line goes to the log.
  consoleLog?: import('./console-log.js').ConsoleBridge;
  // What the frames cost, per kind of input (src/runtime/frame-stats.ts). A test passes
  // its own to read the frames; the app makes one, whose slow frames go to the log.
  frameMeter?: FrameMeter;
  // The plugins still starting when the app draws (src/loader/late.ts): each joins the
  // list when it is ready, a skip goes to the log, and the start screen names the ones
  // still on their way.
  late?: LatePlugins;
  // The enabled plugins the person has not trusted (src/loader/trust.ts): not loaded, and
  // named on the start screen with the command that trusts each.
  untrusted?: import('../loader/trust.js').Untrusted[];
  // What the start screen says of the trust records, once: the plugins the first start
  // trusted, a record that cannot be read.
  trustNotes?: string[];
  // What the loader knew, for the `:plugins` panel (src/runtime/plugins-panel.ts): the
  // plugin repository, how to load one plugin again, why each was skipped. Absent: the
  // panel lists the plugins in the app and cannot change them.
  site?: PluginSite;
  // The client this App drives its conversations through: the SocketBrainClient of the
  // machine's one brain (`main.ts`), or a test rig's in-process client over its own
  // brain. The App builds no brain of its own; it is handed the door and every screen
  // read and write goes through it. Given the App's host services, so a rig can build
  // its own brain on them.
  brainClient: (services: HostServices) => import('../server/protocol.js').BrainClient;
  // Whose settings the `:config set` line writes. `'brain'` (the default) is an
  // in-process brain sharing this config object, so a value set here is live at once.
  // `'client'` is the socket TUI: the daemon holds its own config, so a key the daemon
  // reads is refused with the CLI command and `serve --reload`, and only the client's own
  // keys (`ui`, `theme`, `keys`, chrome) are set live.
  settingsOwner?: 'client' | 'brain';
}

// Command-line state lives in a single stable `{ current }` object created in
// `renderApp` (not inside the App body) so the host fallback and the render both
// see the SAME object across re-renders — a per-render object would reset the
// line to closed/empty on every `notify()` (a real runtime defect).
interface CommandLineState {
  open: boolean;
  input: string;
  // Where the next key edits: the person's caret, an index into `input` (the line is
  // one row, so the caret is the only thing that says where a key goes).
  caret: number;
  // History of executed `:`-commands + the cursor index. `historyIdx` = -1 (or
  // history.length) means "the live edit buffer, not a recalled line"; up
  // decrements toward the newest recallable entry, down returns toward the
  // buffer. Reloaded from the persisted log on restart (below).
  history: string[];
  historyIdx: number;
  // A Tab walk through the completion candidates (see config/commandline.ts).
  walk: TabWalk | null;
  // The completion list's selection, its Esc and its height.
  list: ListState;
}

// The host's chrome around a plugin's surface (the title bar and the footer, three rows
// apiece) is counted where the panel's layout needs it too.
export { TITLE_ROWS, FOOTER_ROWS };

// The part of the terminal a subtree is drawn in. With the chat docked beside it, a
// plugin's side of the screen is smaller than the terminal, and everything drawn there
// — its surface, its modals, the host's own furniture — is laid out as on a smaller
// terminal; the chat is given its panel the same way. Unset: the whole terminal.
// flowtty's own size context is not exported, so this reaches what a plugin reads
// through `host` (`host.useTerminalSize`, `host.useSurfaceSize`), not flowtty's hook itself.
const AreaContext = createContext<{ width: number; height: number } | null>(null);
export function useAreaSize(): { width: number; height: number } {
  const terminal = useTerminalSize();
  return useContext(AreaContext) ?? terminal;
}

// The room a plugin's surface has: its side of the screen less the title bar and the
// footer. A surface that sized itself by the terminal was four rows taller than its room
// and pushed the command line off the screen.
export function useSurfaceSize(): { width: number; height: number } {
  const { width, height } = useAreaSize();
  return { width, height: Math.max(1, height - TITLE_ROWS - FOOTER_ROWS) };
}

// What the App reads of the chat (the assistant plugin publishes it on `host.store.chat`;
// its `setup` seeds the first three before anything renders).
type ChatStore = {
  open?: boolean;
  mode?: ChatMode;
  focus?: 'chat' | 'plugin';
  ctrlKey?: (k: InputKey) => 'handled' | 'field' | undefined;
  // Ctrl+] (`chatFocus`) and the collapse key (`chatCollapse`): true when the chat acted.
  panelKey?: (which: 'focus' | 'collapse') => boolean;
  // A click at a cell: the chat moves the keyboard to the pane under it.
  pointer?: (x: number, y: number) => void;
  // A key the host took first: the chat notes it as the person's last keystroke.
  noteKey?: () => void;
  // The `services.postToChat` channel (src/plugins/assistant.ts): put a message into
  // the session whose work it is from outside the conversation — a plugin's press, a
  // background item — framed as a plugin item, never as the person's words.
  post?: (text: string) => void;
  // The rows the open chat needs at a panel `width` columns wide to show a pending
  // question or y/n whole; 0 when nothing is pending.
  needRows?: (width: number) => number;
  // The running turn's status, drawn on the plugin's bottom row while the panel is
  // collapsed on the right; null when nothing runs.
  statusRow?: unknown;
  // How the chat is drawn now: `panel` docked, else over the plugin's side.
  layout?: ChatMode;
  // Read at call time, for the screens (./screens.ts): a turn, a `!command` or a slash
  // command runs; the field holds a draft; a y/n or a question waits for the person.
  busy?: () => boolean;
  typing?: () => boolean;
  asking?: () => boolean;
};

// Where the host hears a key, in a fixed order whatever was mounted when:
//   1. The host's chords (`first`): the exit keys, Ctrl+], the collapse key, where a
//      press landed — `HostChords`, a capture handler: it hears every key before the
//      ordinary handlers (flowtty's capture phase), before any component can take it.
//   2. Whatever flowtty component takes the key: a dropdown's popup, a focused field
//      or list, a scroll box — each takes the keys it acts on.
//   3. The host's key path (`last`, `twoPhaseDispatch`): plugin handlers, the chat, the
//      host fallback — for a key nothing took. Tab and ⇧⇥ come here straight from
//      step 1: the DialogHost's FocusGroup above the App would take them otherwise.
// flowtty has no phase after the ordinary handlers, and those go in mount order — a
// plugin's surface opened after boot comes after anything of the App's — so step 3 is
// a second pass: the backend's key listener is wrapped (`hostKeyed`), and a key nothing
// took in pass 1 goes round again, where `HostChords`, the first capture handler, runs
// step 3 and takes it — no other handler hears it twice, and step 3 runs inside
// flowtty's own synchronous render, as every handler does. A mouse button runs step 3
// straight after pass 1 instead: a second press or release would redo the selection.
// While a dropdown's popup is open flowtty mutes the App's subtree, `HostChords` with
// it: the exit keys are then heard by `HostExit`, a capture handler beside the
// DialogHost, so they still take two presses; nothing else of the host's runs.
interface HostKeyPath {
  // `muted`: the App's subtree is muted (a popup is open) — the exit keys only.
  first: (key: InputKey, muted: boolean) => unknown;
  last: (key: InputKey) => unknown;
  // A press that flowtty's mouse controller took for a box's `onClick` before any
  // handler heard it: the chat is told where it landed, as step 1 tells it of any other.
  pressed: (key: InputKey) => void;
  pass: 1 | 2;
  // Whether `HostChords` heard the key in pass 1 — whether the App's subtree was live.
  heard: boolean;
}

// The backend as flowtty sees it: each key it reports goes through the host's passes.
function hostKeyed(root: Backend, path: HostKeyPath): Backend {
  return new Proxy(root, {
    get(target, prop) {
      if (prop === 'onKey' && typeof target.onKey === 'function') {
        return (listener: (key: never) => unknown) => target.onKey!(((key: InputKey) => {
          path.pass = 1;
          path.heard = false;
          if (listener(key as never) === true) {
            // A press a box's `onClick` took (a plugin's list, a checkbox) is withheld from
            // every input handler, `HostChords` included; where it landed is still told.
            if (!path.heard && key.name === 'mousedown') path.pressed(key);
            return true;
          }
          if (!path.heard) return false;
          if (isMouseKey(key.name)) {
            path.last(key);
            return false;
          }
          path.pass = 2;
          try {
            listener(key as never);
          } finally {
            path.pass = 1;
          }
          return false;
        }) as never);
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

// Steps 1 and 3 of `HostKeyPath` — the App's first child, so the first capture handler
// in the App's subtree for the App's life.
function HostChords({ path }: { path: HostKeyPath }) {
  useInput((key) => {
    if (path.pass === 1) {
      path.heard = true;
      const k = key as unknown as InputKey;
      if (path.first(k, false) === true) return true;
      // Tab and ⇧⇥ are the host's key path's at once — the chat completes and steps
      // its auto mode with them, a plugin's handlers hear them — never flowtty's focus
      // cycling above the App, which would take them whenever two fields are mounted.
      if (k.name === 'tab') {
        path.last(k);
        return true;
      }
      return undefined;
    }
    path.last(key as unknown as InputKey);
    return true;
  }, { capture: true });
  return null;
}

// The exit keys while a popup mutes the App — beside the DialogHost, so never muted,
// and mounted after it, so it hears a key after `HostChords`.
function HostExit({ path }: { path: HostKeyPath }) {
  useInput((key) => (path.pass === 1 && !path.heard ? path.first(key as unknown as InputKey, true) : undefined), { capture: true });
  return null;
}

// Whether the plugin's side has the keyboard — `host.hasKeyboard()`, which a plugin
// gates its flowtty pickers, checkboxes and scroll boxes with. Not while the `:` line is
// open, the log or the help is up, or the chat has the keys (open, and not docked with
// the focus on the plugin). While a dropdown's popup is open flowtty mutes everything
// under it, whatever this says.
export function pluginHasKeyboard(store: Record<string, unknown>, ui: { cmdOpen?: boolean; hostPanel?: boolean }): boolean {
  if (ui.cmdOpen || ui.hostPanel) return false;
  const s = store as { log?: { open?: boolean }; help?: { helpModal?: boolean }; chat?: { open?: boolean; focus?: string } };
  if (s.log?.open || s.help?.helpModal) return false;
  return !(s.chat?.open && s.chat.focus !== 'plugin');
}

// Whether a host modal is drawn (`ui.modalActive`): the help, the log, or a host panel
// with the keyboard — the session picker, the work picker, the pipeline desk, the pager.
// While one is drawn its Esc reaches it first whatever the chat focus, and at its own
// door its letters close it (the modals' consumers sit above the chat's); a trigger key
// opens nothing over it (src/loader/registry.ts).
export function modalActiveOf(store: Record<string, unknown>, hostPanel: boolean): boolean {
  const s = store as {
    log?: { open?: boolean };
    help?: { helpModal?: boolean };
    chat?: { pickerUp?: boolean; workUp?: boolean; deskUp?: boolean; pagerUp?: boolean };
  };
  return hostPanel || !!s.log?.open || !!s.help?.helpModal || !!s.chat?.pickerUp || !!s.chat?.workUp || !!s.chat?.deskUp || !!s.chat?.pagerUp;
}

// How often a console line may redraw the App (see `consoleLog` in renderApp) — the
// chat's own rate for a view that updates fast.
const CONSOLE_REDRAW_MS = 200;

// The width the `:` line's field is laid out in: the footer's box pads both sides, and
// that padding is chrome. The key handler (the editor reducer's motion) and the drawn
// completion list are read from the same number, so the offer never sits past the row.
const lineFieldWidth = (width: number): number => Math.max(1, width - 2);

export async function renderApp(
  root: Backend,
  { plugins, config, onExit, renders: _renders = {}, tools, toastMs, clipboardImage, pluginsNote, loadNotes = [], interactive, consoleLog, frameMeter, late: lateIn, untrusted: untrustedIn = [], trustNotes = [], site: siteIn, brainClient, settingsOwner = 'brain' }: RenderAppInput,
) {
  // Plugins join the running app through one hub: the loader's, or one of the App's own
  // for a plugin the `:plugins` panel enables or restarts.
  const late: LatePlugins = lateIn ?? createLatePlugins();
  const site: PluginSite = siteIn ?? { skipped: new Map(), untrusted: untrustedIn };
  // The start screen's untrusted list is the panel's: a plugin trusted there leaves it.
  const untrusted = site.untrusted;
  // Resolve config.theme into the palette of the scheme on screen BEFORE anything reads
  // it (createServices, the plugins' `host` and every renderer read `config.theme`):
  // both schemes' models are built once from the host's surfaces, the plugins' palettes
  // and the person's `theme.<scheme>` overrides (src/playback/theme.ts). The person's
  // theme as the files give it is kept apart: the scheme can change while the app runs
  // (App re-resolves then), and a plugin that joins builds the models again from it.
  // An app starts on an empty session: a value `config set --session` laid over the
  // files belongs to the run that set it (src/config/load.ts).
  resetSessionConfig();
  // The secrets the host knows, from this config and the environment: every choke
  // point that takes them out of text reads this set (src/assistant/secrets.ts).
  refreshSecrets(config);
  const userTheme: unknown = config.theme;
  // What of the person's theme is not applied, said once: in the log and on the start
  // screen (src/playback/theme.ts, `themeStartNotes`). A plugin still starting is judged
  // when it joins (`rebuildFromPlugins`).
  let themeModels = buildModels(userTheme, plugins, { pending: late.starting() });
  const saidUndrawn = new Set(themeModels.ignored.filter((i) => i.why === 'key').map((i) => i.path));
  const themeNotes = themeStartNotes(themeModels.ignored, oldThemeKeys(config), (key) => inConfigJson(config, key));
  // Which keys a loaded plugin's surface draws, for `:config set theme.*`: its manifest's
  // `colors` and the roles; a plugin not loaded here is not known, and its key is taken.
  const loadedSurfaceKeys: SurfaceKeys = (surface) => {
    const p = plugins.find((x) => x.name === surface);
    return p ? paletteKeys(p.palette) : null;
  };
  // The appearance is a MODE (`ui.theme`, src/playback/theme-mode.ts): `system` follows
  // the terminal's own light/dark scheme, `light` and `dark` pin one whatever the
  // terminal says. `seenConfigMode` is what the config last said, so a mode a plugin
  // pinned (below) is not undone by the next render.
  const configThemeMode = (): ThemeMode | undefined => (config.ui as { theme?: ThemeMode } | undefined)?.theme;
  let seenConfigMode: ThemeMode | undefined = configThemeMode();
  let pinnedScheme: ThemeMode | null = seenConfigMode ?? 'system';
  let terminalScheme: ColorScheme = root.colorScheme?.().scheme ?? 'unknown';
  let themeScheme: ColorScheme = schemeFor(pinnedScheme, terminalScheme);
  config.theme = resolveAppTheme(themeModels, themeScheme);
  // The ONE place a resolved palette is laid into the running app's theme object — the
  // same object the plugins and the renderers were given (a plugin may hold the
  // reference), emptied and refilled, never replaced. The resolve above builds it; every
  // later change (a plugin joining, the terminal's scheme, a pinned mode) comes here.
  const applyTheme = (scheme: ColorScheme) => {
    themeScheme = scheme;
    const theme = config.theme as Record<string, unknown>;
    const next = resolveAppTheme(themeModels, scheme);
    for (const key of Object.keys(theme)) delete theme[key];
    Object.assign(theme, next);
  };
  // ── the one door ──────────────────────────────────────────────────────────
  // The chat draws its conversations and answers them through ONE client — the
  // machine's socket client in the TUI (`main.ts`), a test rig's in-process client over
  // its own brain. The App makes no brain and holds no session lock of its own; a
  // headless run (the one-shot prompt) builds its brain outside this bundle. Made on
  // first use, so a plugin reads the same object every time.
  let services!: HostServices;
  let theClient: import('../server/protocol.js').BrainClient | null = null;
  const clientOf = (): import('../server/protocol.js').BrainClient => (theClient ??= brainClient(services));
  services = createServices({ config, tools, onExit, brainClient: clientOf });
  // A brain's toasts reach the person through the App's own channel: the brain raises
  // what it would show a person (a session left waiting, a background shell's end, the
  // mirror's failed park) and this is where a client says it — as a toast, already
  // redacted at the socket. One event stream, the client's own. The halves bus rides it
  // too: a `pluginEvent` push is told to the plugin's own subscribers (`onPluginEvent`,
  // bound per plugin below — an event is for its other half) and a `log`-kind line lands
  // in THIS app's log, so every attached app's log reads it. A subscriber is never fatal.
  const pluginEventListeners = new Set<(ev: PluginEvent) => void>();
  clientOf().events((ev) => {
    if (ev.type === 'toast') { services.showMessage(ev.text); return; }
    if (ev.type !== 'pluginEvent') return;
    if (ev.kind === 'log') {
      const text = (ev.payload as { text?: unknown } | undefined)?.text;
      logLine(`[${ev.plugin}] ${typeof text === 'string' ? text : JSON.stringify(ev.payload ?? null)}`);
      redraw();
    }
    for (const cb of [...pluginEventListeners]) {
      try { cb(ev); } catch { /* a subscriber is never fatal */ }
    }
  });
  // What the daemon said of its own loader at the last attach (`BrainClient.daemonReport`)
  // reaches the `:plugins` panel through the site's seam; a client that reports nothing —
  // a daemon from before the report — leaves every compare surface silent.
  site.daemonReport ??= () => clientOf().daemonReport();
  (services as unknown as HostServices).clipboardImage = clipboardImage ?? (() => readClipboardImage());
  if (interactive) (services as unknown as HostServices).interactive = interactive;
  // A settings file changed outside the host is asked about in the chat before it is
  // applied (src/config/load.ts, the guard; armed by `runInteractive`).
  (services as unknown as HostServices).configChanges = {
    check: () => checkConfigFiles(),
    apply: (change) => applyConfigChange(config, change, { pluginConfigs: pluginConfigs(plugins) }),
    decline: (change) => declineConfigChange(change),
  };
  if (pluginsNote) services.log.append(`[plugins] ${pluginsNote}`);
  for (const line of loadNotes) services.log.append(line);
  // A config that still sets the roots as `fs.roots` is read, and said once in the log.
  const rootsNote = legacyRootsNote(config);
  if (rootsNote) services.log.append(`[config] ${rootsNote}`);
  for (const note of themeNotes) services.log.append(`[config] ${note}`);
  for (const note of llmConfigNotes(config.ai)) services.log.append(`[config] ${note}`);
  // A console line reaches the log as soon as it is printed, and an open log shows it:
  // while the log is open the App is asked to redraw, at most once per
  // CONSOLE_REDRAW_MS. Not per line, as `pushLog` does, and not while the log is closed:
  // a plugin that prints on every render (a debug line left in a view) is redrawn by
  // the redraw its line asked for and prints again. With the log closed nothing redraws
  // for it; with the log open it costs a few frames a second.
  let pushLogBound = false;
  let logOpen = () => false;
  let consoleRedraw: ReturnType<typeof setTimeout> | null = null;
  consoleLog?.attach((line) => {
    services.log.append(line);
    if (!pushLogBound || consoleRedraw || !logOpen()) return;
    consoleRedraw = setTimeout(() => {
      consoleRedraw = null;
      const bound = services as unknown as ReactBoundServices;
      bound.logs = services.log.read();
      bound.notify();
    }, CONSOLE_REDRAW_MS);
    consoleRedraw.unref?.();
  });
  // Every painted frame is counted here; a slow one leaves a line in the log without
  // asking for a redraw (the log shows it the next time it is drawn) — a redraw per
  // slow frame could be one more slow frame.
  const meter = frameMeter ?? createFrameMeter({ onSlow: (line) => services.log.append(line) });
  const viewRegistry = buildViewRegistry(plugins);
  // The runtime's own panel (`:plugins`), drawn over the plugin's side; null — none.
  const hostPanel: { current: PanelState | null } = { current: null };
  let openHostPanel: (spec: PanelSpec) => void = () => undefined;
  // Disabled while the app runs and still loaded (src/runtime/plugins-panel.ts).
  const disabledNow = new Set<string>();
  const logLine = (line: string) => {
    services.log.append(line);
    (services as unknown as ReactBoundServices).logs = services.log.read();
  };
  const redraw = () => (services as unknown as ReactBoundServices).notify();
  // ── the note at the daemon's attach ─────────────────────────────────────────
  // One line while the daemon's world and the disk disagree: `daemonNote` names what
  // its loader has not taken up, `binaryNote` the file that changed under it. The
  // surface is one note of one line — the log's entries are lines and the start
  // screen's note slot is one wrapped string — so the two sayings stand one after the
  // other, they and their words untouched (`src/runtime/daemon-compare.ts`), a single
  // space between. It feeds where `pluginsNote` feeds: the log and the start screen.
  // Silence is the feature: a daemon that reports nothing (one from before this
  // report) and a report that matches say nothing anywhere.
  const expectedOf = async (): Promise<ExpectedPlugin[]> => {
    // The enabled, non-refused entries less the untrusted names — the same reader
    // shape as `:plugins`' own (`src/runtime/plugins-panel.ts`, R9): a plugin the
    // person turned off is never counted among the daemon has not loaded.
    const entries = (await site.repo?.list()) ?? [];
    return expectedPlugins(entries.filter((e) => e.active && !e.refused), site.untrusted.map((u) => u.name));
  };
  const attachNoteOf = async (report: DaemonReport): Promise<string | null> =>
    [daemonNote(await expectedOf(), report), binaryNote(report)].filter(Boolean).join(' ') || null;
  let attachNote: string | null = null;
  // What the start screen's note slot draws: the plugins' empty-place line
  // (`pluginsNote`, `noPluginsNote`) and the attach note as one string — one place,
  // one line.
  const shownNote = (): string | undefined => [pluginsNote, attachNote].filter(Boolean).join(' ') || undefined;
  // The note follows the report: the client re-asks `attach` on every connection, and
  // each answer carries a fresh report object (or none — words of a daemon that is gone
  // are never kept over the one answered now). So the `subscribe` ticks recompute only
  // when the report moved — a streaming transcript's pushes never re-read the disk —
  // and a fresh one replaces or clears the line. Two computations never race: one that
  // lands after a newer one is dropped.
  let noteReportSeen = false;
  let noteReport: DaemonReport | undefined;
  let noteSeq = 0;
  const recomputeAttachNote = () => {
    const report = site.daemonReport?.();
    if (noteReportSeen && report === noteReport) return;
    noteReportSeen = true;
    noteReport = report;
    const seq = ++noteSeq;
    if (!report) {
      if (attachNote) { attachNote = null; redraw(); }
      return;
    }
    void attachNoteOf(report).then((next) => {
      if (seq !== noteSeq || next === attachNote) return;
      attachNote = next;
      // The log is the record: each wording gets its one line as it stands, and the
      // match that clears the note adds nothing of its own.
      if (next) logLine(`[plugins] ${next}`);
      redraw();
    }, () => {
      // A recomputation that cannot be read leaves NO note: silence beats a stale
      // claim — what cannot be confirmed right now is never left standing, and a note
      // standing from an earlier answer is cleared with it.
      if (seq !== noteSeq || !attachNote) return;
      attachNote = null;
      redraw();
    });
  };
  recomputeAttachNote();
  clientOf().subscribe(recomputeAttachNote);
  // What a plugin pins (`host.services.setThemeMode`, src/playback/theme-mode.ts): the
  // mode is stored and the palette re-resolved in place at once — the same resolve the
  // terminal's own scheme change does — then the screen is drawn again with it. A mode
  // set as a config value (`ui.theme`) reaches the same resolve through the App's own
  // read of it, so there is one helper, not two.
  const setThemeMode = (mode: ThemeMode) => {
    pinnedScheme = mode;
    // A mode the config names is the app's agreement with it: a preview of the config's
    // own mode, or a save that wrote `ui.theme` before the pin. Recorded here so
    // the reconcile below agrees with the write instead of reading it as an outside
    // change to pin over.
    if (configThemeMode() === mode) seenConfigMode = mode;
    terminalScheme = root.colorScheme?.().scheme ?? terminalScheme;
    applyTheme(schemeFor(mode, terminalScheme));
    redraw();
  };
  // The host's own commands. `plugins` carries its `run`: on the `:` line it opens the
  // runtime's panel, in the chat (`chat: true`) the same panel in the chat's frame.
  const hostCommands: Command[] = BASE_COMMANDS.map((c) => (HOST_CHAT_COMMANDS.includes(c.name)
    ? { ...c, chat: true, run: (ctx?: unknown) => {
      const c2 = ctx as { surface?: string; openPanel?: (spec: PanelSpec) => void } | undefined;
      if (c2?.surface === 'chat' && typeof c2.openPanel === 'function') c2.openPanel(pluginsPanel.spec());
      else openHostPanel(pluginsPanel.spec());
    } }
    : c));
  const commandRegistry = buildCommandRegistry(plugins, hostCommands);
  // A bare command name is claimed once per scope (src/loader/command-claims.ts): the
  // panel's over ALL commands, the chat's over the chat commands with the chat's/host's
  // names seeded. Every clash the model names is said in the log — once, as the tools'
  // own is, not again at every rebuild — with the chat's answer where it differs.
  const saidCommandClashes = new Set<string>();
  const noteCommandClashes = () => {
    const all = plugins.flatMap((p) => (p.commands ?? []).map((c) => ({ plugin: p.name, name: String(c.name ?? ''), chat: c.chat === true })));
    const panel = commandClaims(all, BASE_COMMAND_NAMES);
    const chat = commandClaims(all.filter((c) => c.chat), [...CHAT_COMMANDS, ...HOST_CHAT_COMMANDS]);
    for (const clash of panel.clashes) {
      const line = commandClashNote(clash, chat.winners);
      if (saidCommandClashes.has(line)) continue;
      saidCommandClashes.add(line);
      logLine(line);
    }
  };
  noteCommandClashes();
  // A key refused for an action is said once, however often the keys are built again.
  const keyNotes = new Set<string>();
  const keyNote = (line: string) => { if (!keyNotes.has(line)) { keyNotes.add(line); services.log.append(line); } };
  const keys = buildKeys(plugins, config, undefined, keyNote);
  const pluginsPanel = createPluginsPanel({
    plugins, builtins: BUILTIN_PLUGINS, config, keys, site, disabledNow,
    starting: () => late.starting(),
    withhold: (name, on) => { tools?.withhold?.(name, on); rebuildFromPlugins(); redraw(); },
    unload: (plugin, why) => {
      tools?.leaving?.(plugin.name, why ?? null);
      const at = plugins.indexOf(plugin);
      if (at >= 0) plugins.splice(at, 1);
      rebuildFromPlugins();
      redraw();
    },
    join: async (name) => {
      if (!site.load) return;
      // Its place in the enabled order as it is now — a plugin disabled at the start has
      // none in the order the loader set.
      if (site.repo) { try { late.order(await site.repo.enabledPlugins()); } catch { /* the order the loader set */ } }
      const loading = site.load(name);
      // Not trusted now (its link moved, its trust forgotten): not loaded, and its row
      // says so with where it led and where it leads.
      loading.catch((e: unknown) => {
        if (!(e instanceof UntrustedPluginError)) return;
        const at = site.untrusted.findIndex((u) => u.name === name);
        if (at >= 0) site.untrusted.splice(at, 1, e.untrusted); else site.untrusted.push(e.untrusted);
      });
      late.expect(name, loading);
      redraw();
    },
    stop: (plugin) => stopRemotePlugin(plugin) ?? Promise.resolve(),
    notify: redraw,
    log: logLine,
  });

  // A plugin that joins after the first frame goes into the SAME list, and what was
  // built from the list is built again INTO the objects already handed out — the keys
  // (every plugin's `host.keys`), the view and command registries, the palette, the tool
  // registry and its aiTools — so nothing that holds one needs it handed again, and no
  // component is mounted anew.
  const rebuildFromPlugins = () => {
    const nextKeys = buildKeys(plugins, config, undefined, keyNote);
    for (const action of Object.keys(keys)) delete keys[action];
    Object.assign(keys, nextKeys);
    Object.assign(viewRegistry, buildViewRegistry(plugins));
    commandRegistry.splice(0, commandRegistry.length, ...buildCommandRegistry(plugins, hostCommands));
    noteCommandClashes();
    // The palette follows the config and the mode, not the timing of a plugin's arrival.
    themeModels = buildModels(userTheme, plugins, { pending: late.starting() });
    // A key of a plugin that has joined since is judged now; what was said is not said again.
    const fresh = themeModels.ignored.filter((i) => i.why === 'key' && !saidUndrawn.has(i.path)).map((i) => i.path);
    for (const p of fresh) saidUndrawn.add(p);
    for (const note of themeStartNotes(fresh.map((path) => ({ path, why: 'key' as const })), [], () => false)) services.log.append(`[config] ${note}`);
    applyTheme(schemeFor(pinnedScheme ?? 'system', terminalScheme));
    tools?.refresh?.();
    const aiTools = (services as unknown as HostServices).pluginAiTools;
    aiTools.splice(0, aiTools.length, ...(tools?.groups ?? []).filter((g) => g.id.endsWith(':aiTools')).flatMap((g) => g.tools as typeof aiTools));
  };
  const helpFor = (reg: unknown) => helpForRegistry(reg as Command[]);

  // The screens a plugin declares, opened by its own tools (`host.open`) and by the
  // model's `ui_open`, under one set of rules (./screens.ts). What they read of the App —
  // each plugin's pair, the chat's state — the App hands over as it renders.
  const live: { apis: Record<string, PluginApi>; store: Record<string, unknown> } = { apis: {}, store: {} };
  const liveChat = () => (live.store as { chat?: ChatStore }).chat;
  const screens = createScreens({
    plugins, builtins: BUILTIN_PLUGINS, disabled: disabledNow, keys,
    untrusted: () => site.untrusted,
    starting: () => late.starting(),
    apiOf: (name) => live.apis[name],
    busy: () => !!liveChat()?.busy?.(),
    blocker: () => (ui.cmdOpen ? 'the person is typing on the : line'
      : liveChat()?.asking?.() ? 'a question waits for the person\'s answer'
      : liveChat()?.typing?.() ? 'the person is typing in the chat' : null),
    asking: () => !!liveChat()?.asking?.(),
    covered: () => { const c = liveChat(); return !!c?.open && !!c.layout && c.layout !== 'panel'; },
    notify: redraw,
    log: logLine,
    say: (line) => (services as unknown as ReactBoundServices).showMessage(line),
  });
  (services as unknown as HostServices).screens = screens;
  // The plugins whose `agents` and `scopes` the chat's finders read: what this process
  // loaded, and the brain-only ones it never loads — the daemon's own prompt build sees
  // both, so `/scope` and `/subagent @` must resolve the same files here.
  (services as unknown as HostServices).agentPlugins = () => {
    const skip = { builtins: BUILTIN_PLUGINS, disabled: disabledNow, untrusted: site.untrusted };
    return [...agentPluginsOf(plugins, skip), ...brainOnlyPluginsOf(site.enabledDir, { ...skip, trust: site.trust })];
  };
  // The skills the loaded plugins serve, over the same plugins: a hook or entry that fails
  // is one line in the log per plugin, as a broken `keycaps` is (the `chatContext` rule).
  const skillsBad = oncePerPlugin((name, why) => {
    const line = `[${name}] skills failed: ${why}`;
    queueMicrotask(() => (services as unknown as ReactBoundServices).pushLog(line));
  });
  (services as unknown as HostServices).pluginSkills = () => pluginSkillsOf(plugins, { builtins: BUILTIN_PLUGINS, disabled: disabledNow, untrusted: site.untrusted }, skillsBad);
  // A brain-only plugin's commands: this process never imports its module, so its manifest
  // is all there is of them (src/loader/manifest-commands.ts). Read once at start from the
  // repository's own listing — enabled, trusted, `brainOnly` — and not re-read per key: a
  // link the `:plugins` panel moves while the app runs has a stale answer until the next
  // start, and the answer it gives is the same either way — the command cannot run here.
  let daemonOnly: DaemonOnlyCommand[] = [];
  void (async () => {
    try {
      const entries = (await site.repo?.list()) ?? [];
      daemonOnly = entries
        .filter((e) => e.active && e.brainOnly === true && !e.refused && !!e.commands?.length)
        .filter((e) => !site.untrusted.some((u) => u.name === e.name))
        .map((e) => ({ plugin: e.name, commands: e.commands! }));
    } catch { /* a listing that cannot be read leaves the lists silent, never wrong */ }
  })();
  (services as unknown as HostServices).daemonOnlyCommands = () => daemonOnly;
  // The key hints the footer composes (src/loader/registry.ts): the plugins' `keycaps`
  // answers plus the host's own (`x flush cache` where it plays). More than one surface
  // asks — the footer's draw, the `x` flush gate, a surface's mount, the help's
  // snapshot — and one guard stands behind all of them: whichever asks FIRST, a hook
  // that throws or answers garbage is named in the log once per plugin, never per
  // redraw (the `chatContext` rule), so a broken keycaps says so from its first use.
  // The line goes through `pushLog` — the same channel a `chatContext` failure takes,
  // redraw included — and is queued: `pushLog` sets the App's state, and a setState
  // while the App renders is React's "cannot update a component while rendering a
  // different component".
  const keycapsBad = oncePerPlugin((name, why) => {
    const line = `[${name}] keycaps failed: ${why}`;
    queueMicrotask(() => (services as unknown as ReactBoundServices).pushLog(line));
  });
  // Every ask of the seam goes through here — one guarded collector behind all of them.
  const keycapAsks = {
    footer: () => composeFooterHints(plugins, live.apis, keys, keycapsBad),
    of: (p: PluginShape) => keycapHints([p], live.apis, keys, keycapsBad),
    cacheInPlay: () => cacheInPlay(plugins, live.apis, keys, keycapsBad),
  };
  (services as unknown as HostServices).keycapHints = keycapAsks.footer;

  // Shared per-app mutable state (created ONCE; read by the App and the
  // fallback handler so a re-render never resets them).
  const ui: UiState = {
    cmdOpen: false,
    // `modalActive` is LIVE: every read counts what is drawn NOW (modalActiveOf, over
    // the stores the modals write from their own render bodies). A snapshot taken in an
    // App render freezes one key pass too early — a modal's close repaints its own
    // subtree — and a stale true keeps the trigger gates shut over an ordinary screen.
    get modalActive(): boolean { return modalActiveOf(live.store, !!ui.hostPanel); },
  };
  (services as unknown as HostServices).hostKeys = () => ({ panel: !!ui.hostPanel, line: !!ui.cmdOpen });
  const cmdline = { current: { open: false, input: '', caret: 0, history: [], historyIdx: -1, walk: null, list: newListState() } as CommandLineState };
  // The host's place in key delivery (see `HostKeyPath`); the App fills in its steps.
  const keyPath: HostKeyPath = { first: () => undefined, last: () => undefined, pressed: () => undefined, pass: 1, heard: false };

  function App() {
    const inputRegistryRef = useRef<LazyInputEntry[]>([]);
    const armRef = useRef<Arm>(null);
    const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [, setTick] = useState(0);
    // The runtime panel's mini key dialog (`?`): its own state, over the panel.
    const [hostKeyHelp, setHostKeyHelp] = useState(false);
    const toast = useToast(toastMs);
    const app = useApp();
    // A redraw is asked from inside a turn too — a conversation's, a tool's — and what
    // React then renders, a plugin's component and its effects included, is nobody's
    // work (./background-work.ts).
    const notify = () => outsideWork(() => setTick((t) => t + 1));
    // The terminal switched between light and dark (macOS does it by itself at
    // sunset and sunrise): lay the other scheme's palette into the SAME theme object
    // — a plugin may hold a reference to it — before anything below renders with it.
    // A pinned mode (`ui.theme`, or a plugin's `setThemeMode`) answers its own scheme
    // whatever the terminal says.
    const { scheme } = useColorScheme();
    terminalScheme = scheme;
    // `ui.theme` is a live key: a value set while the app runs (`config set ui.theme
    // light`) is read here and is the mode from then on. A mode a plugin pinned is not
    // undone by a render that follows it — the config still says what it said.
    const fromConfig = configThemeMode();
    if (fromConfig !== seenConfigMode) { seenConfigMode = fromConfig; pinnedScheme = fromConfig ?? 'system'; }
    const wanted = schemeFor(pinnedScheme ?? 'system', terminalScheme);
    if (wanted !== themeScheme) applyTheme(wanted);

    // React-bound services rebound on every render (merged into the shared
    // `services` object so plugins see the live channels). `showMessage` uses
    // the toast (auto-clears after 4s); `pushLog` appends to the log buffer and
    // refreshes `logs` for the log modal to read.
    (services as unknown as ReactBoundServices).showMessage = (msg) => toast.showMessage(redactSecrets(String(msg)));
    (services as unknown as ReactBoundServices).pushLog = (entry) => {
      services.log.append(entry);
      (services as unknown as ReactBoundServices).logs = services.log.read();
      notify();
    };
    pushLogBound = true;
    logOpen = () => !!(hostBase.store as { log?: { open?: boolean } }).log?.open;
    (services as unknown as ReactBoundServices).notify = notify;
    (services as unknown as ReactBoundServices).logs = services.log.read();
    // Reminder banner: `showReminder` is the `remind` tool's timer delivery (the
    // core `reminder` component reads `services.reminder` and draws a centered
    // top-most banner); `dismissReminder` is what its Esc/Enter handler calls.
    (services as unknown as ReactBoundServices).reminder ??= null;
    (services as unknown as ReactBoundServices).showReminder = (text) => {
      (services as unknown as ReactBoundServices).reminder = text;
      notify();
    };
    (services as unknown as ReactBoundServices).dismissReminder = () => {
      (services as unknown as ReactBoundServices).reminder = null;
      notify();
    };
    (services as unknown as HostServices).alert = (title, body) => app.notify(title, body);
    // The terminal handed to another program and taken back (the chat's `!!command`).
    (services as unknown as HostServices).suspend = (fn) => app.suspend(fn);
    // The terminal's clipboard first; the platform's tool where no sequence went out.
    // `app.copy` fires `onCopy` too (source 'api'), which leaves an api copy alone —
    // the caller says what it copied, so the toast is not shown twice.
    (services as unknown as HostServices).copy = (text) => (app.copy(text) ? { ok: true } : copyToClipboard(text));
    // Overlay channel: a plugin opens its overlay surface (e.g. a tracker's
    // detail view) by calling `services.setOverlay(name)`; it mutates the shared
    // `ui.overlay` the input race reads and re-renders so the surface repaints.
    // `null`/undefined closes it (falls back to the base consumer race).
    (services as unknown as HostServices).setOverlay = (overlay) => {
      ui.overlay = overlay ?? undefined;
      notify();
    };
    // The appearance channel (src/playback/theme-mode.ts): a plugin pins `system`, `light`
    // or `dark`; the mode is stored and the palette re-resolved in place at once, then the
    // screen is drawn with it. `ui.theme` in the config reaches the same helper.
    (services as unknown as HostServices).setThemeMode = setThemeMode;
    // The chat's outside channel (`postToChat`), on the SHARED services every plugin's
    // per-plugin view inherits from: the assistant registers the deliverer on its chat
    // store each render, so this delegate always asks the current one (`liveChat`, read
    // at call time). Bound here as the other live channels are — without it a plugin's
    // press could only reach the chat through the assistant's own services view.
    (services as unknown as HostServices).postToChat = (text: string) => liveChat()?.post?.(text);

    // What every plugin is given is built ONCE per App (stable objects): `ui`, shared by
    // every plugin, and the host's part, of which each plugin gets its own copy with its
    // services view and identity (below). The useInputHandler closes over the SAME
    // inputRegistryRef the App reads in dispatch, so plugin handlers registered during
    // render land in the registry the App consumes.
    const apiRef = useRef<{ ui: PluginUi; host: PluginHost } | null>(null);
    if (!apiRef.current) {
      apiRef.current = {
        ui: makePluginUi(),
        host: {
          hostApi: HOST_API,
          useTerminalSize: useAreaSize,
          useSurfaceSize,
          useInputHandler: (opts) => registerInputHandler(inputRegistryRef, opts as Parameters<typeof registerInputHandler>[1]),
          store: {},
          services: services as unknown as Record<string, unknown>,
          config,
          keys,
          keyCap: (action: string) => bindingGlyph(keys[action]),
          viewRegistry,
          commandRegistry,
          helpFor,
          notify,
          copyToClipboard: services.copyToClipboard,
          hasKeyboard: () => pluginHasKeyboard(apiRef.current!.host.store, ui),
        },
      };
    }
    const { ui: pluginUi, host: hostBase } = apiRef.current;

    // Mount each plugin's `components[slot]` factory EXACTLY once: keep only
    // the component FUNCTION (stable identity → no remount, state preserved),
    // but render a fresh element each App render (so a modal re-renders on
    // `notify()` and re-reads shared mutable state like `services.logs`). Each
    // plugin's factory receives `{ ui, host }` with its OWN `host` — its services view
    // and the HOST-ISSUED identity token bound in the closure (`identityToken(p.name)`),
    // so the memory `plugin` scope resolves to the true owner — a caller or LLM cannot
    // forge this value.
    // Each plugin's pair, captured so the footer can call the plugin's `keycaps` with
    // the SAME objects the plugin reads its live state from. Filled where a plugin's
    // components are built (below), once per plugin; a ref, so it survives every
    // render after that. The pairs are stable, and the services/store they point at
    // are mutated live, so re-reading them each render stays fresh.
    const apiMap = useRef<Record<string, PluginApi>>({}).current;
    live.apis = apiMap;
    live.store = hostBase.store;
    // The plugins whose `chatContext` threw and was logged — once each, for the run.
    const contextFailed = useRef(new Set<string>()).current;
    // Built per plugin, once: a plugin that joins after the first frame gets its own on
    // the render after it joins, and every plugin already mounted keeps its component
    // types — built again, they would be new types, and React would mount the chat anew
    // (its turn, its draft, its queue gone) and every plugin's screen with it.
    type Comps = { Comp: () => unknown; key: string; plugin: PluginShape; surface: boolean }[];
    const compsOf = useRef(new Map<Plugin, Comps>()).current;
    for (const p of plugins) {
      if (compsOf.has(p)) continue;
      const comps: Comps = [];
      compsOf.set(p, comps);
      // Host contract (AGENTS.md §shape): a plugin's `services` are exposed
      // through `host.services`, but the HOST must win on keys it owns — a
      // plugin's no-op `showMessage`/`openBrowser` must never clobber the real
      // toast/browser. Build a per-plugin view with the host services as the
      // prototype (host wins via lookup) and only the plugin-OWNED keys (the
      // lazy getters like `detail`/`boardData`) as own props, preserving their
      // getter descriptors so they stay live.
      const pServices = Object.create(services) as Record<string, unknown>;
      if (p.services) {
        for (const key of Object.keys(p.services)) {
          if (key in services) continue;
          const desc = Object.getOwnPropertyDescriptor(p.services, key);
          if (desc) Object.defineProperty(pServices, key, desc);
        }
      }
      // The services that act for a plugin are bound to it, as own props of its view:
      // its news in the chat carries its name, and its config writes reach only its
      // own settings (`ownSettingsRefusal`), set the way `:config set` sets them.
      const name = p.name;
      const scope = (key: string, unset: boolean): string | null => ownSettingsRefusal(name, key)
        ?? (unset && !configSchemaAt(hostConfigSchema, key, pluginConfigs(plugins)) ? `config: unknown key ${key}` : null);
      pServices.chatNote = (text: unknown) => (hostBase.store as { chat?: { note?: (t: string) => void } }).chat?.note?.(`[${name}] ${String(text ?? '')}`);
      pServices.pluginStateDir = () => pluginStateDirFor(name);
      pServices.setConfig = (key: string, value: unknown, opts?: { session?: boolean }) => {
        const no = scope(key, false);
        return no ? { ok: false, error: no } : setConfigValue(config, key, value, { scope: opts?.session ? 'session' : 'saved', pluginConfigs: pluginConfigs(plugins) });
      };
      pServices.unsetConfig = (key: string, opts?: { session?: boolean }) => {
        const no = scope(key, true);
        return no ? { ok: false, error: no } : unsetConfigValue(config, key, { scope: opts?.session ? 'session' : 'saved', pluginConfigs: pluginConfigs(plugins) });
      };
      // The halves bus on this side: the plugin's own half hears the events its daemon
      // half fired (`onPluginEvent`), as each attached app receives them — the delivery a
      // projection rebuilds itself from. The host holds it to the plugin's own name, the
      // way the daemon stamps the send: an event is for its other half, and one plugin
      // never hears another's bus.
      pServices.onPluginEvent = (cb: (event: PluginEvent) => void): (() => void) => {
        const hear = (ev: PluginEvent): void => { if (ev.plugin === name) cb(ev); };
        pluginEventListeners.add(hear);
        return () => { pluginEventListeners.delete(hear); };
      };
      // `setup` seeds the plugin's cross-component store BEFORE any component
      // mounts, so hooks reading the store during render don't throw.
      // `open` / `close` act for this plugin: a bare screen name is its own (./screens.ts).
      const api: PluginApi = { ui: pluginUi, host: { ...hostBase, services: pServices, pluginToken: identityToken(p.name), open: (screen, params) => screens.open(name, screen, params), close: (screen) => screens.close(name, screen) } };
      apiMap[p.name] = api;
      p.setup?.(api);
      for (const [slot, factory] of Object.entries(p.components ?? {})) {
        const Comp = factory(api);
        // A plugin's SURFACE — its own full screen — is the slot named `view`, or
        // named after `shape.surface`. Everything else (modals, triggers, the
        // workspace that feeds them) is furniture and is always mounted.
        const surface = slot === 'view' || (!!p.surface && slot === p.surface);
        if (typeof Comp === 'function') comps.push({ Comp: Comp as () => unknown, key: `${p.name}:${slot}`, plugin: p, surface });
      }
    }
    const overlayComps = plugins.flatMap((p) => compsOf.get(p) ?? []);
    // A screen that waited for the person (their draft, the `:` line, a y/n) opens once
    // nothing holds it back and no turn runs; a turn's own end opens it too (the chat
    // calls `screens.afterTurn`).
    useEffect(() => { screens.settle(); });
    // The plugins still starting join here as they come (src/loader/late.ts); what waited
    // for the App to listen is handed over at once.
    useEffect(() => late.listen((event) => {
      if (event.kind === 'joined') {
        const name = event.plugin.name;
        tools?.leaving?.(name, null);
        // Disabled from the panel while it was still starting: it is not mounted, and a
        // plugin in another language is stopped.
        if (disabledNow.has(name)) {
          disabledNow.delete(name);
          tools?.withhold?.(name, false);
          if (isRemotePlugin(event.plugin)) void stopRemotePlugin(event.plugin);
          services.log.append(`[plugins] ${name} was disabled while it started — not loaded`);
          (services as unknown as ReactBoundServices).logs = services.log.read();
          notify();
          return;
        }
        // Its place in the enabled order, whenever it arrived: the keys, the palette, the
        // screen context and the start screen follow the config, not the timing.
        plugins.splice(joinIndex(plugins, name, late.rank), 0, event.plugin);
        site.skipped.delete(name);
        rebuildFromPlugins();
      } else if (event.kind === 'skipped' || event.kind === 'note') {
        if (event.kind === 'skipped') { site.skipped.set(event.name, event.why); tools?.leaving?.(event.name, null); }
        services.log.append(event.line);
        (services as unknown as ReactBoundServices).logs = services.log.read();
      }
      notify();
    }), []);
    // The runtime's panel (`:plugins`): drawn over the plugin's side, it holds the keys
    // while it is up (step 1 of the key path, below), and a tick redraws it every second
    // so what it says of a plugin starting moves.
    openHostPanel = (spec) => {
      hostPanel.current = panelStart(spec);
      ui.hostPanel = true;
      notify();
    };
    const setHostPanel = (next: PanelState | null) => {
      hostPanel.current = next;
      ui.hostPanel = !!next;
      if (!next) setHostKeyHelp(false);
      notify();
    };
    const hostPanelUp = !!hostPanel.current;
    useEffect(() => {
      if (!hostPanelUp) return;
      const t = setInterval(notify, 1000);
      (t as { unref?: () => void }).unref?.();
      return () => clearInterval(t);
    }, [hostPanelUp]);
    // A key's answer: a line for the notice, or a panel over it — laid on the panel it ran
    // in, and dropped when that one has gone meanwhile.
    const hostPanelKey = (k: InputKey) => {
      const step = commandPanelKey(hostPanel.current!, k as never);
      setHostPanel(step.state);
      if (!step.run || !step.state) return;
      const at = panelTop(step.state);
      const reset = step.run.def.reset;
      const apply = (answer: unknown) => {
        const cur = hostPanel.current;
        if (!cur || panelTop(cur) !== at) return;
        setHostPanel(panelAnswer(cur, answer, reset));
      };
      const fail = (e: unknown) => apply(`⚠ ${(e as Error)?.message ?? String(e)}`);
      try {
        const r = step.run.def.run(step.run.id);
        if (r && typeof (r as Promise<unknown>).then === 'function') (r as Promise<unknown>).then(apply, fail);
        else apply(r);
      } catch (e) { fail(e); }
    };

    // Every view renderer, the host's and each plugin's: the chat draws a tool's block
    // with the renderer its kind names (src/loader/registry.ts).
    (services as unknown as HostServices).viewRenderers = collectViewRenderers(plugins as never);

    // The chat's two plugin hooks (AGENTS.md, plugin contract). Each plugin is asked
    // with its OWN runtime — the one its services and store live on; the chat's
    // runtime cannot see another plugin's services.
    // Asked on every draw of the chat and before every request: a plugin whose hook
    // throws gives nothing, and it is said in the log once per plugin, not per draw.
    // The log line is written after the draw, never during it: pushLog sets the App's
    // state, and a setState while the chat renders is React's "cannot update a
    // component while rendering a different component".
    (services as unknown as HostServices).chatContext = () =>
      collectContext(plugins as Plugin[], (name) => apiMap[name], (name, e) => {
        if (contextFailed.has(name)) return;
        contextFailed.add(name);
        const line = `[${name}] chatContext failed: ${(e as Error)?.message ?? String(e)}`;
        queueMicrotask(() => (services as unknown as ReactBoundServices).pushLog(line));
      });
    (services as unknown as HostServices).afterWrite = async () => {
      for (const p of plugins) {
        const api = apiMap[p.name];
        if (!api || !(p as Plugin).afterWrite) continue;
        try {
          await (p as Plugin).afterWrite!(api);
        } catch (e) {
          (services as unknown as ReactBoundServices).pushLog(`[${p.name}] refresh after a write failed: ${(e as Error).message}`);
        }
      }
    };

    // ── Host command-line handlers (F1) ─────────────────────────────────────
    // The `:config`/`:cache` commands route to the same config-write modules
    // the CLI `config` subcommand uses; `:view`/`:back` just record the active
    // view (the host renders no surface — a tracker plugin supplies the views).
    // All feedback lands in the command-line toast.
    const setHelpModalOpen = (open: boolean): void => {
      const h = (hostBase.store as { help?: { setHelpModal?: (o: boolean) => void } } | undefined)?.help;
      if (h?.setHelpModal) h.setHelpModal(open);
      notify();
    };
    const toggleKeycaps = (arg: string): void => {
      const k = (hostBase.store as { keycaps?: { toggle?: (a: string) => void } } | undefined)?.keycaps;
      if (k?.toggle) k.toggle(arg);
    };
    // A key this screen cannot check — a tools-only plugin's settings, which the daemon
    // loads and the client does not — names the command that reads every plugin's schema.
    const configWayOut = (key: string, verb: 'set' | 'unset', error: string): string =>
      /^config: unknown key plugins\./.test(error)
        ? `${error} — flow-assist config ${verb} ${key}${verb === 'set' ? ' <value>' : ''} reads every plugin's schema; this screen does not load that plugin`
        : error;
    // In the socket TUI the daemon holds its own config: a key it reads is the daemon's,
    // and setting it here would apply to this window only. The way out is the CLI command
    // and the reload. A key the client owns stays live below.
    const daemonKeyWayOut = (key: string, verb: 'set' | 'unset'): string =>
      `config: ${key} is the daemon's — flow-assist config ${verb} ${key}${verb === 'set' ? ' <value>' : ''}, then flow-assist serve --reload`;
    const runConfigCmd = (arg: string): void => {
      const parts = String(arg ?? '').trim().split(/\s+/).filter(Boolean);
      const { sub, key, value, session } = parseConfigArgs(parts);
      if (sub === 'get' && key) {
        toast.showMessage(describeConfigValue(key, configValue(config, key), configSource(config, key)));
        return;
      }
      if ((sub === 'set' || sub === 'unset') && key && settingsOwner === 'client' && isDaemonKey(key)) {
        toast.showMessage(daemonKeyWayOut(key, sub));
        return;
      }
      // The one path every `config set` takes (src/config/load.ts): the schema's check,
      // then the session or config.local.json, and the running app's config — so the
      // value is live at once wherever it is read when it is used.
      if (sub === 'set' && key && value !== undefined) {
        const res = setConfigValue(config, key, parseValue(unquoteValue(value)), { scope: session ? 'session' : 'saved', pluginConfigs: pluginConfigs(plugins), surfaceKeys: loadedSurfaceKeys });
        toast.showMessage(res.ok ? `${describeConfigValue(key, res.value, session ? 'session' : 'local')}${res.restart ? ` — ${RESTART_NOTE}` : ''}` : configWayOut(key, 'set', res.error));
        return;
      }
      // The reverse (`unsetConfigValue`): the session's value goes, and without --session
      // the saved one too; the line says what the key is now and where that comes from.
      if (sub === 'unset' && key) {
        const res = unsetConfigValue(config, key, { scope: session ? 'session' : 'saved', pluginConfigs: pluginConfigs(plugins) });
        toast.showMessage(res.ok ? `config: unset ${key} — now ${describeConfigValue(key, res.value, configSource(config, key))}${res.restart ? ` — ${RESTART_NOTE}` : ''}` : configWayOut(key, 'unset', res.error));
        return;
      }
      if (sub === 'migrate-theme') {
        toast.showMessage('config: migrate-theme runs from a shell — flow-assist config migrate-theme');
        return;
      }
      const paths = flattenConfigPaths(config);
      toast.showMessage(paths.length ? paths.map((p) => `${p.path}=${JSON.stringify(p.value)}`).join('  ') : 'no config keys');
    };
    const runCacheCmd = (arg: string): void => {
      const v = String(arg ?? '').trim().toLowerCase();
      const cur = (config.cache as { enabled?: boolean } | undefined)?.enabled;
      if (v === 'on' || v === 'off') {
        const next = v === 'on';
        saveConfigSetting('cache.enabled', next);
        config.cache = { ...((config.cache as object) ?? {}), enabled: next };
        toast.showMessage(`cache ${next ? 'on' : 'off'}`);
      } else {
        toast.showMessage(`cache ${cur ? 'on' : 'off'}`);
      }
    };
    // What the frames have cost: the whole report into the log, its gist in the toast.
    const runPerfCmd = (): void => {
      // The last line through `pushLog`, which refreshes an open log once for them all.
      const lines = meter.report();
      for (const line of lines.slice(0, -1)) services.log.append(line);
      (services as unknown as ReactBoundServices).pushLog(lines.at(-1)!);
      toast.showMessage(`${meter.headline()} — the report is in the log`);
    };
    // Base host commands (the BASE_COMMANDS metadata has no `run`). Dispatches
    // the unprefixed names to the ctx closures; plugin commands carry their own
    // `run` and are dispatched separately. `:quit`/`:clear` stay works — they
    // are base commands here (a plugin's namespaced `core:quit` also works via
    // its own `run`).
    const runHostCommand = (name: string, arg: string): void => {
      switch (name) {
        case 'quit': case 'q': onExit(); break;
        case 'clear': case 'clear-cache': services.clearCache(); toast.showMessage('Cache cleared'); break;
        case 'config': runConfigCmd(arg); break;
        case 'cache': runCacheCmd(arg); break;
        case 'help': case '?': setHelpModalOpen(true); break;
        case 'keycaps': toggleKeycaps(arg); break;
        case 'perf': runPerfCmd(); break;
        case 'plugins': openHostPanel(pluginsPanel.spec()); break;
        // A typo is answered, not swallowed: silence after Enter reads as a hang.
        default: {
          // A brain-only plugin's command is declared in a manifest this client can read,
          // and it cannot run here (its `run` closes over what the daemon holds). Naming
          // the fact beats `Unknown command` — the person's command exists, just not on
          // this screen — and beats a form that would do nothing.
          const declared = (services as unknown as HostServices).daemonOnlyCommands?.() ?? [];
          const daemon = daemonOnlyCommandNamed(declared, name);
          if (name) toast.showMessage(daemon ? daemonOnlyCommandRoute(daemon.plugin) : `Unknown command: ${name} — try :help`);
        };
      }
    };

    // Host fallback for the two-phase dispatch result: `:` toggles the command
    // line, Enter runs the command, Esc closes it, arrow/type edits it, `q`/Ctrl+c
    // exits, `x` clears the cache, `b` opens the browser (no target in a
    // tracker-agnostic host — consumes the key, defers the URL to a tracker).
    // One completer for what is drawn and for what Tab does, so they cannot disagree.
    // A daemon-only name completes here too — from the same list the dispatch below
    // resolves, labelled with the one shared sentence.
    const completeLine = (text: string) => completeCommand(
      text,
      commandRegistry as never,
      config,
      hostConfigSchema,
      (services as unknown as HostServices).daemonOnlyCommands?.() ?? [],
    );
    // A line recalled from history: the caret after it, and the list marked
    // `fromHistory` (src/config/commandline.ts) — no list and no rest until a content
    // edit clears the mark; the Tab hint stays.
    const recallLine = (text: string) => {
      if (text !== cmdline.current.input) cmdline.current.list.fromHistory = true;
      cmdline.current.input = text;
      cmdline.current.caret = text.length;
      notify();
    };
    const hostFallback = (key: InputKey): boolean => {
      const name = key.name ?? '';
      // `:` OPENS the command line (when it is closed). It never toggles it closed
      // again: with the line open, `:` edits the buffer (below), and closing the line
      // is Esc's job.
      if (isKey(keys.commandLine, name) && !cmdline.current.open) {
        cmdline.current.open = true;
        // The line opens empty, the caret at its start.
        cmdline.current.caret = 0;
        ui.cmdOpen = true;
        notify();
        return true;
      }
      // While the command line is open, Esc closes it and every other key edits
      // the input. The global one-shot actions (q/x/b) apply to the CLOSED state
      // only — with the box open they must type into `:back`/`:quit` instead of
      // firing quit/clearCache/openBrowser (a real runtime defect).
      if (cmdline.current.open) {
        // The completion list over the line, while candidates are left to complete —
        // a lone one included: ↑/↓ and ⇧⇥ move its
        // selection, ⇥ and ⏎ take it (⏎ never runs the line then), Esc closes the list
        // and keeps the text. It belongs to the line's last word, so it holds keys only
        // while the caret is at the end — as the chat's field. Ahead of the keys below,
        // whose Esc closes the line and whose ↑/↓ walk the history — with no list open
        // they are all theirs.
        if (cmdline.current.caret === cmdline.current.input.length && !key.ctrl && !key.meta && !(name === 'return' && key.shift)) {
          const step = listKey(cmdline.current.input, cmdline.current.list, { name, shift: !!key.shift }, completeLine);
          if (step.handled) {
            if (step.input !== undefined) { cmdline.current.input = step.input; cmdline.current.caret = step.input.length; cmdline.current.walk = null; }
            notify();
            return true;
          }
        }
        if (isKey(keys.back, name)) {
          cmdline.current.open = false;
          ui.cmdOpen = false;
          // Discard the half-typed buffer on close so the next `:` opens fresh.
          cmdline.current.input = '';
          cmdline.current.caret = 0;
          cmdline.current.historyIdx = cmdline.current.history.length;
          notify();
          return true;
        }
        // With the line open, the open key never closes it (Esc does). On an EMPTY line
        // it does nothing, so a doubled `:` still opens a clean line; anywhere else it is
        // a character like any other — a URL, a time, `host:port` or `repo:git_status`
        // keeps its colons.
        if (isKey(keys.commandLine, name) && cmdline.current.input === '') return true;
        // Up/Down recall the `:`-command history (the executed commands below).
        // Up walks back toward the oldest entry, Down toward the newest; past the
        // newest you land back on the live edit buffer. historyIdx starts at
        // history.length (buffer), so Up immediately recalls the newest entry. A
        // recalled line puts the caret after it, ready to be typed on at the end
        // (`recallLine`).
        if (name === 'up') {
          const h = cmdline.current.history;
          if (h.length && cmdline.current.historyIdx > 0) {
            cmdline.current.historyIdx -= 1;
            recallLine(h[cmdline.current.historyIdx]!);
          }
          return true;
        }
        if (name === 'down') {
          const h = cmdline.current.history;
          if (cmdline.current.historyIdx < h.length) {
            cmdline.current.historyIdx += 1;
            recallLine(h[cmdline.current.historyIdx] ?? '');
          }
          return true;
        }
        // Tab takes the completion offered inline, then walks the other candidates
        // (config/commandline.ts). It replaces the WORD being completed — a command
        // name, or a `config get|set|unset` argument — wherever the caret was, and
        // leaves the caret after the whole line.
        if (name === 'tab') {
          const next = lineTab(cmdline.current.input, cmdline.current.walk, completeLine);
          cmdline.current.input = next.input;
          cmdline.current.caret = cmdline.current.input.length;
          cmdline.current.walk = next.walk;
          notify();
          return true;
        }
        // The rest of the line's keys are the chat field's: flowtty's `editorReducer`,
        // single-line. The caret moves by character and by word, Home/End, Backspace,
        // Delete and the kill bindings edit where the caret is, and a paste goes in
        // there; Enter submits. Esc has its own branch above (it closes the line).
        const value = cmdline.current.input;
        // A paste goes in whole, colons and all, a line break or other control character
        // as a space: the line is one row, and a pasted newline must not run the command.
        // The reducer reads `width` only for a multiline field's wrapped motion; the line
        // is one row, so this is the row's width and nothing wraps.
        const editorKey: Key = {
          name,
          sequence: '',
          ctrl: !!key.ctrl,
          meta: !!key.meta,
          shift: !!key.shift,
          ...(name === 'paste' ? { text: String((key as { text?: unknown }).text ?? '').replace(/\r\n|[\u0000-\u001f\u007f]/g, ' ') } : {}),
        };
        const act = editorReducer({ value, cursor: cmdline.current.caret }, editorKey, { multiline: false, width: lineFieldWidth(region.width) });
        if (act.kind === 'edit') {
          // A content edit ends the history recall (`ListState.fromHistory`), and only a
          // value change counts: a moved caret alone brings no list back.
          if (act.state.value !== value) cmdline.current.list.fromHistory = false;
          cmdline.current.input = act.state.value;
          cmdline.current.caret = act.state.cursor;
          notify();
          return true;
        }
        // `cancel` never reaches here (Esc closed the line above); `noop` is a key the
        // line has no meaning for. Either way the text stays as it is.
        if (act.kind !== 'submit') return true;
        // ⏎ runs the command. This is a HOST concern — it must not depend on
        // the plugin-namespaced `open` action: tracker defines `open:'enter'`
        // (open an issue), which overrides the host's `open:['enter','return']`
        // in buildKeys and drops `return` — yet the real TTY reports Enter as
        // `{name:'return'}` (see TtyBackend). Relying on isKey(keys.open, name)
        // there made `:help`/`:ask` silently dead on Enter in a real terminal
        // while working in a headless probe that pressed `enter`. Check the key
        // directly.
        const input = cmdline.current.input.trim();
        // The command is the FIRST WORD; the rest is its argument. Looking up the
        // whole line instead would fail to find every plugin command given an
        // argument — `:ask hi`, a tracker's `:open ABC-1` — and fall through to the
        // host's own dispatch, which knows nothing of it and says nothing.
        const [head = '', ...rest] = input.split(/\s+/);
        const cmd = findIn(commandRegistry, head);
        const arg = rest.join(' ');
        // The command context carries the REAL closures (F1): setView/back
        // mutate ui state + notify, setHelpModal opens core's help modal via
        // host.store.help, runConfigCommand/runCacheCommand route to the
        // config/cache handlers. Before, most were no-ops/absent, so
        // `:help`/`:config`/`:back`/`:cache`/`:view` were silent.
        const ctx = {
          // Where the command runs: here, the `:` line — the chat runs a command marked
          // `chat` with `surface: 'chat'` and its own `say` / `openPanel`.
          surface: 'line',
          showMessage: (m: string) => toast.showMessage(redactSecrets(String(m))),
          setView: (v: string) => { ui.view = v; notify(); },
          onExit,
          back: () => { ui.view = undefined; notify(); },
          clearCache: () => services.clearCache(),
          runConfigCommand: (a: string) => runConfigCmd(a),
          runCacheCommand: (a: string) => runCacheCmd(a),
          setHelpModal: (open: boolean) => setHelpModalOpen(open),
          toggleKeycaps: (a: string) => toggleKeycaps(a),
          // `:ask`/`:chat` route to the assistant plugin's live `openChat`,
          // published on the shared host.store.chat by its ChatModal (the same
          // bridge pattern setHelpModal uses for the help modal). Absent until
          // the chat surface mounts — the optional chaining makes it a no-op,
          // exactly like the other not-yet-mounted plugin channels.
          openChat: (t?: string) => (hostBase.store as { chat?: { openChat?: (t?: string) => void } } | undefined)?.chat?.openChat?.(t),
        };
        if (cmd?.run) {
          // What the command answers the person is read from what `run` returns (a
          // promise of it is awaited) or throws — never swallowed: silence after Enter
          // reads as a hang. It is said through the same one-line toast `Unknown
          // command:` speaks in. A `run` that acted returns nothing, and that silence
          // is its success.
          const say = (line: string) => { toast.showMessage(redactSecrets(line)); notify(); };
          const failed = (e: unknown) => say(`command failed: ${cmd.name} — ${e instanceof Error ? e.message : String(e)}`);
          try {
            // A plugin command (`tracker:open`) forwards its `run(ctx, arg)` into a
            // plugin-specific ctx (TrackerCommandCtx). The base ctx carries only
            // host-owned closures — a `:open`/`:board` would find no `openIssue`
            // and silently no-op. Extend it with the OWNING plugin's own-key
            // services (mutated live by its mount) so tracker commands reach real
            // nav/modals; the host base closures stay on top (name collisions win
            // for the host — `showMessage` stays the toast, not a plugin no-op).
            const ctxForCmd = commandContextFor(cmd, ctx, apiMap as never);
            const out = cmd.run(ctxForCmd as never, arg);
            if (out && typeof (out as Promise<string | void>).then === 'function') {
              void (out as Promise<string | void>).then((line) => { if (typeof line === 'string') say(line); }, failed);
            } else if (typeof out === 'string') {
              say(out);
            }
          } catch (e) {
            // A throw is an answer too — `command failed:` says why — and never takes
            // the shell down.
            failed(e);
          }
        } else {
          // Base commands (BASE_COMMANDS) have no `run` — dispatch by name.
          runHostCommand(cmd?.name ?? head, arg);
        }
        // Remember the executed command (no empty lines) and CLEAR the buffer so
        // the next `:` opens fresh — before, the leftover input was shown again
        // on the next open (a real defect).
        // A command that says `history: false` (its argument may be a secret) is not.
        if (input && cmd?.history !== false) cmdline.current.history.push(input);
        cmdline.current.historyIdx = cmdline.current.history.length;
        cmdline.current.input = '';
        cmdline.current.caret = 0;
        cmdline.current.open = false;
        ui.cmdOpen = false;
        notify();
        return true;
      }
      // Command line closed: the global host action keys fire here.
      if (isKey(keys.quit, name)) {
        onExit();
        return true;
      }
      if (isKey(keys.back, name)) {
        ui.cmdOpen = false;
        notify();
        return true;
      }
      // `x` flushes the cache only while the footer offers it — while a plugin that
      // keeps something there is on screen. `:clear` works from anywhere.
      if (isKey(keys.clearCache, name) && keycapAsks.cacheInPlay()) {
        services.clearCache();
        toast.showMessage('Cache cleared');
        return true;
      }
      // `openBrowser` (b), `prev`, `next` and `open` are NOT handled here: the host only
      // gives them a default so plugins share one vocabulary.
      return false;
    };

    // Ctrl+C / Ctrl+D / Ctrl+Z take a second press, everywhere in the app
    // (src/runtime/exit-keys.ts). The arm is the host's, one for the whole screen; the
    // chat draws its hint on its status line (`services.armedHint`), any other screen
    // on the bottom row.
    const setArm = (next: Arm) => {
      armRef.current = next;
      if (armTimer.current) { clearTimeout(armTimer.current); armTimer.current = null; }
      if (next) armTimer.current = setTimeout(() => { armRef.current = null; armTimer.current = null; (services as unknown as HostServices).armedHint = ''; notify(); }, ARM_MS);
      (services as unknown as HostServices).armedHint = armHint(next);
    };
    useEffect(() => () => { if (armTimer.current) clearTimeout(armTimer.current); }, []);
    const chatStore = () => (hostBase.store as { chat?: ChatStore } | undefined)?.chat;

    // Step 1 of the host's key path (`HostKeyPath`): the host's own keys, before any
    // component on screen. A flowtty component takes the keys it acts on (a focused
    // list takes what is typed as its filter), and one in a
    // plugin's screen would otherwise keep the person from the chat.
    const firstStep: HostKeyPath['first'] = (k, popup) => {
      // A popup open over the screen has every key but the exit keys: they arm and fire
      // as everywhere else, and nothing under the popup is asked.
      // The three keys flowtty lets an app take before the terminal backend acts
      // (exit, exit, suspend). Taken here, before any handler: the y/n pause, an open
      // question and a modal's catch-all consume EVERY key, and would otherwise
      // swallow the only key that quits. The chat speaks first — Ctrl+C stops a turn
      // that is running, Ctrl+D in a field with text is the editor's forward delete.
      const armKey = armKeyOf(k);
      if (armKey) {
        // The `:` line owns the keyboard while it is open: the chat's field is not asked.
        const claim = ui.cmdOpen || popup ? undefined : chatStore()?.ctrlKey?.(k);
        if (claim === 'handled') { setArm(null); notify(); return true; }
        if (claim !== 'field') {
          const step = armStep(armRef.current, armKey, Date.now());
          setArm(step.arm);
          notify();
          if (!step.fire) return true;
          // The second press. Ctrl+Z is let through: the backend hands the terminal
          // back and stops the process, and repaints on `fg`. Ctrl+C / Ctrl+D leave
          // the way `:quit` does.
          if (armKey === 'z') return false;
          onExit();
          return true;
        }
        // The field's: the chat's editor deletes forward. Consumed whatever the
        // editor made of it — let through, the backend would exit.
        setArm(null);
        if (twoPhaseDispatch(inputRegistryRef.current, ui, k, () => hostFallback(k))) notify();
        return true;
      } else if (armRef.current && !isMouseKey(k.name)) {
        setArm(null);
        notify();
      }
      if (popup) return undefined;
      // Ctrl+] moves the keyboard between the chat and the plugin, and the collapse key
      // folds the docked chat away and back. Taken here, before any handler, as the
      // exit keys are: a plugin that consumes every key, or one of its modals, must
      // never be able to keep the person from the chat. Not while the `:` line is
      // open, though: it owns the keyboard then (as with the exit keys above), and a
      // chat opened over it would leave what is typed going into a line nobody sees.
      const chat = chatStore();
      const panelKey = ui.cmdOpen ? null : isKey(keys.chatFocus ?? [], k) ? 'focus' : isKey(keys.chatCollapse ?? [], k) ? 'collapse' : null;
      // The runtime's panel never keeps the person from the chat: the chat taking the
      // keyboard closes it.
      if (panelKey && chat?.panelKey?.(panelKey)) { if (hostPanel.current) setHostPanel(null); notify(); return true; }
      // The runtime's panel holds every other key while it is up — ↑/↓, Esc and its own
      // keys — as the `:` line does; a mouse button goes on its way (a drag still
      // selects). While the chat waits for an answer (a y/n, a question) none of its own
      // keys acts: a `y` meant for the chat must never trust a plugin here.
      if (hostPanel.current && !ui.cmdOpen && !isMouseKey(k.name)) {
        const helpKey = k.name === HELP_KEY && !k.ctrl && !k.meta;
        // The key dialog holds the keyboard: Esc or `?` closes it, every other key is
        // swallowed.
        if (hostKeyHelp) {
          if (k.name === 'escape' || helpKey) { setHostKeyHelp(false); notify(); }
          return true;
        }
        // What the chat needs rows for is what it shows: its own question or y/n, or
        // a subagent's y/n drawn at the keys it has. A subagent's y/n is not drawn
        // under this panel, so it does not hold the panel's keys.
        const waits = (chat?.needRows?.(80) ?? 0) > 0;
        if (waits && !['up', 'down', 'escape'].includes(String(k.name))) {
          const cap = bindingGlyph(keys.chatFocus);
          setHostPanel({ ...hostPanel.current, notice: `⚠ the chat waits for your answer${cap ? ` — ${cap} to answer it` : ''}; nothing here acts until then` });
          return true;
        }
        if (helpKey) { setHostKeyHelp(true); notify(); return true; }
        hostPanelKey(k);
        return true;
      }
      // A press anywhere tells the chat which pane it landed in (the keyboard follows
      // it). The button goes on its usual path: a click in the panel may open a fold, and a
      // drag still selects.
      if (k.name === 'mousedown' && typeof k.x === 'number' && typeof k.y === 'number') {
        // Where a press lands, in the log (`L`): which side takes the keyboard is the
        // chat's decision (`store.chat.pointer`), and a press that makes no line here
        // never arrived as a mouse report at all.
        services.pushLog(`[pointer] press (${k.x},${k.y})`);
        chat?.pointer?.(k.x, k.y);
      }
      return undefined;
    };
    // A key taken here never reaches the chat's handler; the chat still notes it as the
    // person's last keystroke, so a subagent's y/n cannot be answered right after it.
    keyPath.first = (k, popup) => {
      const taken = firstStep(k, popup);
      if (taken === true && !isMouseKey(k.name)) chatStore()?.noteKey?.();
      return taken;
    };
    keyPath.pressed = (k) => {
      // A press a component's own box took (a picker's row, a checkbox) is withheld
      // from the App's handlers — the log still says it arrived and where it landed.
      if (typeof k.x === 'number' && typeof k.y === 'number') {
        services.pushLog(`[pointer] press (${k.x},${k.y}) — taken by a box`);
        chatStore()?.pointer?.(k.x, k.y);
      }
    };
    // Step 3: the host's key path, for a key no component took. A handled key is
    // followed by a redraw: a plugin keeps its state in one component and draws it in a
    // sibling, and the sibling redraws when the HOST does.
    // `twoPhaseDispatch`'s true means "handled — redraw", not "consume": the chat
    // answers true for every key. So nothing is consumed here.
    keyPath.last = (k) => {
      if (twoPhaseDispatch(inputRegistryRef.current, ui, k, () => hostFallback(k))) notify();
      return undefined;
    };

    // The header, the content slot (host has no single base surface yet — a
    // placeholder the overlay may sit over), the plugin overlay, and the bottom
    // line (command line / toast message / footer hints).
    // Footer hints: the host base (`: commands`, plus `quit` if config binds it to a
    // key) + each plugin's non-empty `keycaps({ ui, host })`. A plugin returns `[]` when
    // its surface is inactive, so an empty screen collapses to `: commands`; `x flush
    // cache` joins only while a plugin that caches is on screen. Each plugin's pair
    // comes from `apiMap`, built by `overlayComps`; its services and store are mutated
    // live, so reading them here each render stays fresh.
    const { width: termWidth, height: termHeight } = useTerminalSize();
    // Where the chat is. Divided (`panel`), the terminal splits between the plugin's
    // side — title bar, surface, footer, always at the top-left corner — and the
    // chat's panel. The chat never covers what is on screen: while a plugin's surface
    // is up the terminal divides, whatever the mode says — `full` is the whole terminal
    // only while nothing sits on the plugin's side.
    const surfaceActive = (p: PluginShape): boolean => {
      const kc = (p as Plugin).keycaps;
      const api = apiMap[p.name];
      // Through the guarded ask, not the raw hook: a keycaps that throws gives nothing —
      // its surface simply stays unmounted — and never takes the render down.
      return !kc || !api ? true : keycapAsks.of(p).length > 0;
    };
    const atHome = !overlayComps.some((c) => c.surface && surfaceActive(c.plugin));
    const chat = chatStore();
    const assistantCfg = (config.plugins as Record<string, Record<string, unknown> | undefined> | undefined)?.assistant;
    const mode: ChatMode | null = chat ? chat.mode ?? chatModeOf(assistantCfg) : null;
    const panelCfg = (assistantCfg?.panel as { side?: unknown; size?: unknown } | undefined) ?? {};
    const share = !!chat && (mode === 'panel' || !atHome);
    let layout: PanelLayout | null = share
      ? panelLayout({ width: termWidth, height: termHeight, ...panelCfg, collapsed: !chat?.open })
      : null;
    // A question or a y/n the open chat must show whole: the panel is given the rows it
    // needs at the width it has — or, when that would leave the plugin less than its
    // least, the chat has the terminal until it is answered.
    const need = layout && chat?.open ? chat.needRows?.(layout.panel.width) ?? 0 : 0;
    if (layout && need > layout.panel.height) layout = panelLayout({ width: termWidth, height: termHeight, ...panelCfg, collapsed: false, need });
    // A terminal too small for the panel's least and the plugin's has no room to divide
    // at all: `chatDock` is null for as long as it is that small, and the chat reads
    // that as having the terminal (src/runtime/panel-layout.ts, `fits`).
    const dock: PanelLayout | null = layout?.fits ? layout : null;
    (services as unknown as HostServices).chatDock = dock;
    const region = dock ? dock.region : { width: termWidth, height: termHeight };
    // The side with the keyboard is marked: the chat's frame in its accent, or — the
    // plugin's side — the title bar in the same colour.
    const pluginFocused = !!dock && !dock.collapsed && chat?.focus === 'plugin';
    const chatAccent = (config.theme as ResolvedTheme | undefined)?.chat?.accent;
    // The host's own side is not a modal: it reads the base roles for its ground, its
    // ink and its two accents, and `baseInk` leaves out what the palette left to the
    // terminal — so `ui.theme` reaches the start screen and the `:` line too.
    const base = baseInk(config.theme as ResolvedTheme | undefined);
    const hints = keycapAsks.footer().join(' · ');

    const title = String((config.app as { title?: string } | undefined)?.title ?? 'flow-assist');
    // `bottom` is the command-line buffer (with a leading `: `), the active toast,
    // or the footer hints — which START with `: commands` (part of the host base),
    // so no extra `: ` literal is prepended here.
    // An armed Ctrl+C / Ctrl+D / Ctrl+Z says so first; the open chat says it on its own
    // status line instead.
    const armed = chat?.open && !pluginFocused ? '' : (services as unknown as HostServices).armedHint;
    // Collapsed on the right, the chat's running turn says what it is doing here; so does
    // a closed chat's y/n or question left waiting. A bottom panel
    // says it on its own strip.
    const status = chat && !chat.open && (dock ? dock.side === 'right' : true) && !armed && !toast.message ? chat.statusRow : null;
    const bottom = armed || toast.message || hints;
    // The command line completes inline: the untyped rest of the
    // suggestion after the caret. The candidates left to complete — a lone one
    // included — sit over the line in a list as tall as the candidates in view.
    const shownLine = cmdline.current.open ? lineViewWithList(cmdline.current.input, cmdline.current.caret, cmdline.current.walk, cmdline.current.list, completeLine) : null;
    const line = shownLine?.view ?? null;
    // The line as drawn: the text before the caret, the caret cell — the whole cluster
    // under it, or a space at the end — and the text after it. With an offer the caret
    // sits on the first offered character instead, so there is no cell of its own.
    const lineInput = cmdline.current.input;
    const lineCaret = line?.caret ?? 0;
    const caretCell = line && !line.ghost ? lineInput.slice(lineCaret, nextGrapheme(lineInput, lineCaret)) : '';
    // The runtime's panel as it is drawn: its rows as they are now, redacted — a
    // plugin's settings and its links' places may hold what should not be on screen.
    const hostView = hostPanel.current ? (() => {
      const state = hostPanel.current!;
      const { rows, error } = panelRows(state);
      const top = panelTop(state);
      // The strip's tabs are read at every draw, like its rows; a `tabs()` that throws draws
      // no strip rather than taking the screen down.
      const tabs = (() => { try { return top.tabs?.() ?? []; } catch { return []; } })();
      return redactDeep({
        title: top.title, rows: rows.map((r) => ({ ...r })), cursor: Math.min(state.cursor, Math.max(0, rows.length - 1)),
        notice: error ? `⚠ ${error}` : state.notice, empty: top.empty ?? '',
        keys: panelKeys(state).map((k) => ({ cap: keyGlyph(k.key), label: k.label })), nested: state.stack.length > 1,
        look: top.look ?? 'window', tabs,
      });
    })() : null;

    const isChat = (c: { key: string }) => c.key === 'assistant:chat';
    const chatComp = overlayComps.find(isChat);
    // What floats over the whole terminal, the chat included: a fired reminder and the
    // keycaps panel (the keys being pressed, wherever they go).
    const isTop = (c: { key: string }) => c.key in TOP_LAYER;
    // A layer of no size of its own, at one corner of the terminal: what it holds places
    // itself from that corner, and the layer takes no room — and no pointer: a box that
    // covered the screen would be what every drag started in, and no pane's own
    // selection bounds would hold.
    const layer = (corner: 'topLeft' | 'bottomRight') =>
      h(Box, { position: 'absolute', top: corner === 'topLeft' ? 0 : termHeight, left: corner === 'topLeft' ? 0 : termWidth, width: 0, height: 0, zIndex: 6 },
        overlayComps.filter((c) => TOP_LAYER[c.key] === corner).map(({ Comp, key }) => h(Comp as any, { key })));
    // Two slots, in every mode and in the same order — only their props change. A
    // component that moved from one parent to another would be mounted anew, and the
    // chat would lose the turn it is writing, the draft and the queue with every
    // `/mode`; so would a plugin's screen.
    // Docked, the chat's slot is ABSOLUTE at the panel's own rect: the plugin's side is
    // sized and placed by itself, and the chat's own overlays (a bottom strip) resolve
    // against the nearest positioned box — which must be the chat's area, not the
    // terminal's origin.
    const panelBox = dock
      ? { position: 'absolute' as const, top: dock.panel.top, left: dock.panel.left, width: dock.panel.width, height: dock.panel.height, overflow: 'hidden' as const, zIndex: 5 }
      // Over everything: the chat's own window is laid out over the whole terminal
      // (and steps the screen behind it back). Closed, it takes no room at all.
      : chat?.open
        ? { position: 'absolute' as const, top: 0, left: 0, width: termWidth, height: termHeight, zIndex: 5 }
        : { position: 'absolute' as const, top: 0, left: 0, width: 0, height: 0 };
    const panelArea = dock ? { width: dock.panel.width, height: dock.panel.height } : { width: termWidth, height: termHeight };
    return h(
      Box,
      { flexDirection: dock?.side === 'right' ? 'row' : 'column', width: termWidth, height: termHeight },
      h(HostChords, { path: keyPath }),
      h(AreaContext.Provider, { value: region },
      // The plugin's side of the screen. A drag that starts here stays here — never
      // into the panel beside it.
      h(Box, { flexDirection: 'column', width: region.width, height: region.height, flexShrink: 0, overflow: 'hidden', selectionScope: true,
        ...(base.bg ? { backgroundColor: base.bg } : {}), ...(base.text ? { color: base.text } : {}) },
      // The title bar names the app over a guest's screen; the start screen says it itself.
      // Chrome, not text: a drag that runs over the title bar or the footer copies
      // nothing from them.
      atHome ? h(Box, { height: 1 }) : h(Box, { padding: 1, selectable: false }, h(Text, { bold: true, ...(pluginFocused ? { color: chatAccent } : {}) }, title)),
      // A plugin is a guest: its surface takes the screen only while the plugin says
      // its context is active — `keycaps` non-empty, which is already the
      // contract ("returns [] when its surface is inactive"). Until then the screen
      // is the host's own. A plugin with no `keycaps` cannot say, and keeps the old
      // behaviour of being shown always.
      // `zIndex: 1` — the content is a layer ABOVE the footer. flowtty stacks by
      // zIndex only among siblings, so a floating panel inside it (the keycaps, at the
      // bottom right) lost to the footer — drawn later, one level up — whatever its
      // own zIndex, and the footer's text ran over the panel's frame. It also puts
      // the footer under a modal's dimmed backdrop, like everything else behind it.
      h(Box, { flexGrow: 1, zIndex: 1 },
        overlayComps.filter((c) => !isChat(c) && !isTop(c) && (!c.surface || surfaceActive(c.plugin))).map(({ Comp, key }) => h(Comp as any, { key })),
        atHome ? renderHome({ title, plugins, keys, builtins: BUILTIN_PLUGINS, width: region.width, accent: base.selected, pluginsNote: shownNote(), attachNote: attachNote ?? undefined, starting: late?.starting(), untrusted, trustNotes, configNotes: themeNotes }) : null),
      // The bottom row, and the one place on this screen a drag has something to
      // copy: the command the person typed. Marking the box `selectable: false`
      // whole would be right for what surrounds the command, but would swallow the
      // command with it, so a long `:config set …` could not be copied out to be
      // fixed or shared. It follows the rule the chat's rows follow instead (the
      // gutter is chrome, the text is not): the typed text is the only selectable
      // thing here, everything drawn around it says `selectable: false`.
      // `selectionScope` keeps a drag that starts here on this row and inside the
      // padding — it never runs up into the screen above, and the padding cells never
      // come back as spaces around what was copied.
      h(Box, { padding: 1, flexDirection: 'column', selectionScope: true },
        // `dim`, not `dimColor` — the latter is another library's prop; flowtty does
        // not know it, so an `as any` would hide that the footer is never dimmed.
        line
          ? h(Box, { flexDirection: 'column' },
            h(Box, { flexDirection: 'row' },
              // The prompt, the inline offer and the candidate list are the host
              // speaking, not text anyone asked for: a copy of the command line is
              // what was typed and nothing else.
              h(Text, { bold: true, color: base.border, selectable: false }, ': '),
              lineCaret > 0 ? h(Text, null, lineInput.slice(0, lineCaret)) : null,
              // The caret sits ON the character under it — the whole cluster, a flag or
              // an emoji with its modifiers included — and on a space at the end of the
              // line. With an offer, it sits on the first offered character instead, as
              // in the chat's field.
              line.ghost
                ? [h(Text, { key: 'g0', inverse: true, dim: true, color: base.border, selectable: false }, line.ghost[0]), h(Text, { key: 'g1', dim: true, color: base.border, selectable: false }, line.ghost.slice(1))]
                : h(Text, { inverse: true, ...(caretCell ? {} : { selectable: false }) }, caretCell || ' '),
              lineInput.length > lineCaret + caretCell.length ? h(Text, null, lineInput.slice(lineCaret + caretCell.length)) : null,
              // What the offered candidate's label says (a value declared as
              // `{ value, label }`): said, dim, never part of the command.
              line.label ? h(Text, { dim: true, wrap: 'truncate', selectable: false }, ` ${redactSecrets(line.label)}`) : null,
              line.others.length ? h(Text, { dim: true, wrap: 'truncate', selectable: false }, `  ${keyGlyph('tab')} ${line.others.slice(0, 12).join(' · ')}`) : null))
          : status
            ? h(Box, { flexDirection: 'row', selectable: false }, status as never, h(Text, { dim: true, wrap: 'truncate' }, ` · ${bottom}`))
            : h(Text, { dim: true, selectable: false }, bottom),
      ))),
      // The `:` line's completion list as an overlay the content layer cannot paint
      // over: the content is this column's `zIndex: 1` layer, and a parent paints its
      // absolute children after its stack-flow ones whatever their zIndex. The rows hang
      // just above the line row — `region.height - 2` is its row, the bottom box being
      // `padding: 1` around one line row — and take no layout height; their ground
      // covers the rows they land on.
      line && shownLine?.list
        ? h(Box, { position: 'absolute', top: region.height - 2 - shownLine.list.height, left: 0, width: region.width, paddingLeft: 1, flexDirection: 'column', selectable: false, ...(base.bg ? { backgroundColor: base.bg } : {}) },
            renderCompletionList(shownLine.list, lineFieldWidth(region.width), 2 + cellWidth(lineInput.slice(0, lineCaret))))
        : null,
      h(AreaContext.Provider, { value: panelArea },
        h(Box, panelBox, chatComp ? h(chatComp.Comp as any, { key: chatComp.key }) : null)),
      // The runtime's panel, over the plugin's side — above the chat's window, which the
      // `:` line it was opened from could not have been typed into.
      hostView ? renderCommandPanel({ width: region.width, height: region.height, theme: config.theme as ResolvedTheme, panel: hostView, plain: true, keyHelp: hostKeyHelp }) : null,
      h(AreaContext.Provider, { value: { width: termWidth, height: termHeight } }, layer('topLeft'), layer('bottomRight')),
    );
  }

  // A drag over the screen selects and, on release, copies (flowtty's copy-on-select;
  // the backend has the mouse on unless `ui.mouse` is false). `onCopy` is read through
  // `services`, whose toast the App rebinds on every render.
  // A <DialogHost> at the root: a plugin's `ui.Select` opens its popup through it (a
  // floating dialog anchored under the field, in frame cells — which is why it sits at
  // the frame's origin). While a popup is open every key is the popup's but the exit
  // keys (`HostKeyPath`).
  // The meter hears each key where the terminal reports it, under the host's key path
  // (which hands a key nothing took to flowtty twice), and every frame flowtty paints.
  const rendered = await render(h(Fragment, null, h(DialogHost, null, h(App)), h(HostExit, { path: keyPath })), hostKeyed(metered(root, meter), keyPath), {
    onFrame: (stats) => meter.frame(stats),
    onCopy: (event) => onCopySelection(event, {
      say: (msg) => (services as unknown as ReactBoundServices).showMessage(msg),
      fallback: (text) => copyToClipboard(text),
    }),
  });
  // The app's own host services go back with the render handle: a test reaches a channel
  // the way a plugin does (`setThemeMode`), not through the terminal.
  return Object.assign(rendered, { services });
}

// What a finished copy does beyond flowtty's own clipboard write. It fires for every
// copy, delivered or not; only a DRAG is handled here — an api copy
// (`services.copy`) already ran the fallback and its caller says what it copied.
// Where no clipboard sequence went out (Apple Terminal has no OSC 52) the platform's
// tool takes the text. It never throws: flowtty calls it on the key path, and a throw
// would take the app down through its error path.
export function onCopySelection(
  { text, delivered, source }: CopyEvent,
  { say, fallback }: { say: (msg: string) => void; fallback: (text: string) => { ok: boolean; error?: string } },
): void {
  if (source !== 'selection') return;
  try {
    const done = delivered ? { ok: true } : fallback(text);
    say(done.ok ? `Copied ${Array.from(text).length} chars` : `Copy failed — ${done.error ?? 'no clipboard'}`);
  } catch (err) {
    try { say(`Copy failed — ${err instanceof Error ? err.message : String(err)}`); } catch { /* nothing left to tell */ }
  }
}