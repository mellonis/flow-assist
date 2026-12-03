// Host services container. `createServices` wires the generic host services into
// a single `HostServices` object that plugins read via `host.services`. The generic
// slice (cache/log/memory/config/chatLLM/compactChat/openBrowser/copyToClipboard)
// is initialized here, BEFORE plugins load; the React-bound slice
// (showMessage/pushLog/notify/logs/view) is bound by the App on every render
// (they need the render loop) — see app.tsx.

import { spawn } from 'node:child_process';
import { createCacheService } from './services/cache.js';
import { createLogService } from './services/log.js';
import { globalMemoryService } from './services/memory.js';
import { agentChat, maxRoundsOf, maxTurnTokensOf } from '../assistant/agent.js';
import { copyToClipboard as platformCopy } from '../assistant/copy.js';
import { toolLoadingMode } from '../assistant/tool-loading.js';
import { toolResultCapFromConfig } from '../assistant/tool-result-cap.js';
import { imageLimits } from '../assistant/images.js';
import { answerCeiling, llmOpts } from '../assistant/llm-endpoint.js';
import type { AgentResult, AgentOpts, ChatMessage, ToolLogger } from '../assistant/agent.js';
import type { AiToolDef, ToolRegistry } from '../loader/tools.js';
import type { PluginRepo } from '../loader/repo.js';
import type { CacheService } from './services/cache.js';
import type { LogService } from './services/log.js';
import type { Memory } from './services/memory.js';
import type { ViewRenderers } from '../assistant/views.js';
import type { ContextItem } from '../assistant/screen-context.js';

// The assistant memory as a plugin reads and updates it: the global workspace's facts
// as one list (./services/memory.ts, `globalMemoryService`); `filePath` is the global
// `memory/` directory.
export interface MemoryService {
  load(): Memory[];
  save(list: Memory[]): void;
  filePath(): string;
}

// The service bundle handed to plugins as `host.services`. The React-bound members
// (showMessage/pushLog/notify/logs/view) are mutable — the App reassigns them
// each render so they stay fresh; the rest is stable.
export interface HostServices {
  cache: CacheService;
  log: LogService;
  memory: MemoryService;
  config: Record<string, unknown>;
  chatLLM: (messages: ChatMessage[], opts?: AgentOpts & Record<string, unknown>) => Promise<AgentResult>;
  pluginAiTools: AiToolDef[];
  openBrowser: (url: string) => void;
  copyToClipboard: (text: string) => void;
  // The image on the system clipboard, written to a private temporary file (the chat's
  // `/image`, Ctrl+V, an empty paste). Bound by `renderApp`; a test passes a fake.
  clipboardImage?: () => import('../assistant/images.js').ClipboardImage;
  // Hands the terminal to another program for the duration of `fn` and takes it back
  // with a full repaint (flowtty's `suspend`) — the chat's `!!command`. The App binds
  // it; the default, with no terminal, just runs `fn`.
  suspend: <T>(fn: () => T | Promise<T>) => Promise<T>;
  // What `!!command` runs with (src/assistant/interactive.ts): which `script` there is,
  // the process, the signals. Only tests pass one; absent means the machine's own.
  interactive?: import('../assistant/interactive.js').InteractiveDeps;
  // The settings files changed outside the host (src/config/load.ts, the guard):
  // `check` lists what waits for the person's answer, `apply` lays a change on the
  // running config, `decline` keeps it off until restart. Bound by `renderApp`.
  configChanges?: {
    check: () => import('../config/load.js').ConfigChange[];
    apply: (change: import('../config/load.js').ConfigChange) => { applied: string[]; restart: string[] };
    decline: (change: import('../config/load.js').ConfigChange) => string | null;
  };
  showMessage: (msg: string) => void;
  // The screens plugins declare, and the rules they open by (./screens.ts) — the model's
  // `ui_open` and the chat's turn end reach them here. Bound by `renderApp`.
  screens?: import('./screens.js').Screens;
  // The plugins that may offer agent files now: loaded, enabled, trusted. Bound by
  // `renderApp`.
  agentPlugins?: () => import('../assistant/agent-find.js').PluginAgentSource[];
  onExit: () => void;
  clearCache: () => void;
  // Counts cache flushes. A flush empties the cache but changes nothing on screen — the
  // board and the issue that are open keep showing what they loaded — so `x` looked
  // like it did nothing. A plugin that draws cached data watches this number
  // (`useEffect(..., [host.services.cacheEpoch])`) and reloads what it is showing.
  cacheEpoch: number;
  pushLog: (entry: string) => void;
  notify: () => void;
  logs: string[];
  // Schedules a timed reminder that fires in the TUI after `ms` milliseconds: it
  // presents the reminder as a centered top-most banner (`showReminder`) plus a
  // log entry. The delivery reads the LIVE React-bound channels at fire time (they
  // are reassigned each render), so a reminder still lands if the App re-rendered
  // after it was scheduled.
  setReminder: (text: string, ms: number) => void;
  // The reminder currently shown (the core plugin's `reminder` component reads
  // this — null/undefined means none is showing). Set by `showReminder`, cleared
  // by `dismissReminder` (bound by the App; the component's Esc/Enter handler
  // calls it).
  reminder: string | null;
  showReminder: (text: string) => void;
  dismissReminder: () => void;
  // Gets the person's attention when they may not be looking: a desktop
  // notification, or the terminal bell where none reaches the terminal (flowtty's
  // `notify` decides, and rings at most once a second). The App binds it; the
  // default is a no-op. Used by a fired reminder and by a background result that
  // lands while the chat is closed.
  alert: (title: string, body?: string) => void;
  // Puts text on the person's clipboard and says whether it got there: the terminal's
  // own clipboard sequence (OSC 52, through flowtty) where one went out, else the
  // platform's tool (`copyToClipboard` in assistant/copy.ts — pbcopy, wl-copy, xclip,
  // xsel). Apple Terminal has no OSC 52, so there it is always the tool. The App binds
  // it; the default, with no terminal at all, goes straight to the tool.
  copy: (text: string) => { ok: true } | { ok: false; error: string };
  // Opens a plugin surface as a favored overlay: the value names the surface
  // (plugin-defined), and while set the input race gives that surface the key.
  // The default is a no-op; the App rebinds it (app.tsx) so it mutates the shared
  // `ui.overlay` and re-renders. Generic — the tracker uses it for its detail view.
  setOverlay: (overlay: string | null) => void;
  // Pins the appearance the app draws in (src/playback/theme-mode.ts): `system` follows
  // the terminal's own light/dark scheme, `light` and `dark` hold one whatever the
  // terminal says. The palette is re-resolved in place at once — the same resolve the
  // terminal's own scheme change does — so the whole screen repaints: the host's own
  // side, every window and every plugin palette.
  // The default is a no-op; the App binds it (app.tsx).
  setThemeMode: (mode: import('../playback/theme-mode.js').ThemeMode) => void;
  // Puts a message into the chat from OUTSIDE the conversation — a plugin's press, a
  // background item — into the session whose work it is, framed as a plugin item (never
  // as the person's words). It never interrupts a running turn: what is posted lands
  // when the turn ends and starts the follow-up turn there (`Conversation.deliver`).
  // The default is a no-op; the App rebinds it (app.tsx) over the chat's own `post`
  // (src/plugins/assistant.ts), so every plugin's `host.services` view sees it.
  postToChat: (text: string) => void;
  // What an armed Ctrl+C / Ctrl+D / Ctrl+Z says (`^c again to exit`), '' when none is
  // armed. The App owns the arm (src/runtime/exit-keys.ts); the chat draws it on its
  // status line, the App on the bottom row of every other screen.
  armedHint: string;
  // Where the chat is docked beside the plugin's screen (src/runtime/panel-layout.ts),
  // null while it is not a panel. The App lays the screen out and says it here, before
  // any plugin renders; the chat reads its side from it, and which pane a click is in.
  chatDock: import('./panel-layout.js').PanelLayout | null;
  // Who has the keys besides the chat, asked live: the runtime's own panel (`:plugins`)
  // and the `:` line each hold every key while they are up. The chat draws no
  // subagent's y/n under the panel, and counts no answer from a stretch it did not
  // have the keyboard for.
  hostKeys: () => { panel: boolean; line: boolean };
  // The chat's side of two plugin hooks (`chatContext` / `afterWrite` in the plugin
  // shape): what the person's screens show now — every plugin's items, in load order,
  // sanitized and capped (src/assistant/screen-context.ts; a plugin with only the
  // deprecated `chatSubject` gives one item) — and "a write was applied, reload what
  // you show", sent to every plugin. The App binds both over the mounted plugins; the
  // defaults answer nothing and do nothing.
  chatContext: () => ContextItem[];
  afterWrite: () => Promise<void>;
  // Every view renderer the chat can draw a tool's block with: the host's own
  // `console` plus each plugin's, qualified `<plugin>:<kind>` (src/loader/registry.ts).
  // Bound by the App from the mounted plugins; absent means only `console` renders.
  viewRenderers?: ViewRenderers;
  // A line of a plugin's news in the chat, as a note — display only, never sent to the
  // model — drawn with the plugin's name in front (`[mcp] webstorm connected — 23
  // tools`). One that arrives while a turn runs is held until the turn ends: a note in
  // the middle would split the turn's message. The App binds it per plugin, in the
  // services view each plugin is given; the default drops it (a one-shot prompt has no
  // chat — say it in the log too).
  chatNote: (text: string) => void;
  // A config value set the way `config set` sets it (src/config/load.ts,
  // `setConfigValue`): checked against the schema, saved to config.local.json — or kept
  // for this run only with `session` — and laid on the running config. `unsetConfig` is
  // `config unset`, its key checked against the schema too. Bound per plugin and held
  // to that plugin's own `plugins.<name>` (`ownSettingsRefusal`): a plugin never
  // reaches the model's endpoint, the shell or another plugin's settings. The default
  // refuses.
  setConfig: (key: string, value: unknown, opts?: { session?: boolean }) => { ok: true; value: unknown; restart: boolean } | { ok: false; error: string };
  unsetConfig: (key: string, opts?: { session?: boolean }) => { ok: true; value: unknown; restart: boolean } | { ok: false; error: string };
  // The session brain this App's chat drives, and the client it acts through
  // (`src/assistant/brain.ts`, `src/server/protocol.ts`): the registry every conversation
  // is made through, the mirror of the live sessions, and the read/write surface. The App
  // defines both when it makes this bundle; a headless one (the one-shot prompt, a test
  // rig) has neither and builds its own brain.
  brain?: import('../assistant/brain.js').Brain;
  brainClient?: import('../server/protocol.js').BrainClient;
  // The brain apart, when a `flow-assist serve` daemon answers on this state dir
  // (`src/server/client.ts`): the wire client for daemon consumers. The chat draws its
  // conversations and answers them through `brainClient` in every mode (protocol `draw`
  // and the verbs); the engine conveniences behind `brainClient` — a session's save, the
  // shell, the plan — still run over the in-process brain.
  daemonClient?: import('../server/protocol.js').BrainClient;
}

export interface CreateServicesOptions {
  config: Record<string, unknown>;
  tools?: ToolRegistry;
  repo?: PluginRepo;
  onExit: () => void;
  // The App's session brain and the client over it, made when first asked: an app with no
  // chat starts neither a mirror nor a lock. Left out: the bundle carries neither.
  brain?: () => import('../assistant/brain.js').Brain;
  brainClient?: () => import('../server/protocol.js').BrainClient;
  daemonClient?: () => import('../server/protocol.js').BrainClient;
}

// Why a plugin may not set `key` through its config services, or null: only its own
// settings, `plugins.<plugin>` and below, are its to change.
export function ownSettingsRefusal(plugin: string, key: string): string | null {
  const own = `plugins.${plugin}`;
  return key === own || key.startsWith(`${own}.`) ? null : `config: a plugin changes only its own settings — ${key} is not under ${own}`;
}

// Opens a URL in the system browser (the generic primitive). The tracker builds
// `issueUrl(target)`; the host only opens. `spawn` is detached + unref'd so the
// TUI is not tied to the browser process.
export function openInBrowser(url: string): void {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  const child = spawn(command, [url], { detached: true, stdio: 'ignore' });
  child.unref();
}

// Copies text to the system clipboard. Best-effort: a failure (no clipboard
// tool) is silently ignored so it never breaks the host. The tracker keeps its
// own copyToClipboard too; the host exposes it as a generic primitive.
export function copyToClipboard(text: string): void {
  try {
    const proc = process.platform === 'darwin'
      ? spawn('pbcopy')
      : process.platform === 'win32'
        ? spawn('clip')
        : spawn('xclip', ['-selection', 'clipboard']);
    proc.stdin.write(text);
    proc.stdin.end();
  } catch {
    // Clipboard is a nice-to-have; a failure must not throw.
  }
}

// Assembles the HostServices container. The generic slice is fully wired here;
// the React-bound slice (showMessage/pushLog/notify/logs/view) defaults to
// no-ops/stubs and is rebound by the App on every render. `tools` (the assembled
// ToolRegistry) is the source of plugin ai-tools: the synthetic
// `<plugin>:aiTools` groups carry the run-bearing defs the agent loop needs as
// `extraTools`. `repo` is accepted (the registry already owns it) but is not
// consumed directly.
export function createServices({ config, tools, repo, onExit, brain, brainClient, daemonClient }: CreateServicesOptions): HostServices {
  const cache = createCacheService(config);
  const log = createLogService(config);
  const memory: MemoryService = globalMemoryService(config);
  const pluginAiTools = (tools?.groups ?? [])
    .filter((g) => g.id.endsWith(':aiTools'))
    .flatMap((g) => g.tools as AiToolDef[]);

  const services: HostServices = {
    cache,
    log,
    memory,
    config,
    // `logToolRun` is wired from the log service so config.debug.logTools
    // (which `log.logToolRun` gates on) actually logs tool calls — the agent's
    // no-op default would otherwise leave it inert. A caller-supplied
    // `logToolRun` wins over ours.
    // `ai.toolLoading` is applied here, once, for the chat and a background task alike;
    // a caller that names a mode keeps it. So is the endpoint (`llmOpts`: the provider,
    // base URL, model, token): a plugin that passes only some of it still reaches the
    // model the person configured, on the wire they chose. A write goes to the caller's
    // `confirmWrite` — the chat's y/n, a background task's always-no — and with none it
    // is declined: a plugin that cannot ask the person gets no writes.
    chatLLM: (messages, opts) => agentChat(messages, {
      toolLoading: toolLoadingMode(config.ai),
      toolResultMaxChars: toolResultCapFromConfig(config.ai),
      // `ai.images` holds a tool's returned images to the same limits as an attachment.
      imageLimits: imageLimits(config.ai),
      // `ai.maxRounds` and `ai.maxTurnTokens` bound a turn; a caller that names its own
      // keeps it.
      maxRounds: maxRoundsOf(config.ai),
      maxTurnTokens: maxTurnTokensOf(config.ai),
      ...llmOpts(config.ai),
      // A caller that names a model gets that model's own ceiling (`answerCeiling`): its
      // catalogue entry, else the room its window leaves. The caller's own `maxTokens`,
      // when it has one, wins below — a turn knows what it has already sent.
      maxTokens: answerCeiling(config.ai, { model: typeof opts?.model === 'string' ? opts.model : undefined }),
      ...opts,
      logToolRun: (opts?.logToolRun as ToolLogger | undefined) ?? log.logToolRun,
    }),
    pluginAiTools,
    openBrowser: openInBrowser,
    copyToClipboard,
    showMessage: () => {},
    onExit,
    clearCache: () => { cache.clear(); services.cacheEpoch += 1; },
    cacheEpoch: 0,
    pushLog: () => {},
    notify: () => {},
    logs: log.read(),
    setReminder: () => {},
    reminder: null,
    showReminder: () => {},
    dismissReminder: () => {},
    alert: () => {},
    suspend: async (fn) => fn(),
    copy: (text) => platformCopy(text),
    setOverlay: () => {},
    setThemeMode: () => {},
    postToChat: () => {},
    armedHint: '',
    chatDock: null,
    hostKeys: () => ({ panel: false, line: false }),
    chatContext: () => [],
    afterWrite: async () => {},
    chatNote: () => {},
    setConfig: () => ({ ok: false, error: 'config: no app to set it in' }),
    unsetConfig: () => ({ ok: false, error: 'config: no app to unset it in' }),
  };
  // Read the LIVE channels at fire time (the App reassigns showMessage/pushLog/
  // notify each render), so the reminder is delivered even if a render happened
  // after scheduling. setTimeout keeps the host alive for it — the interactive
  // TUI is long-running; a one-shot CLI exits before it fires. The banner is the
  // visual (the core `reminder` component reads services.reminder); the log line
  // keeps the audit trail.
  services.setReminder = (text, ms) => {
    setTimeout(() => {
      services.showReminder(text);
      services.pushLog(`⏰ Reminder: ${text}`);
      services.alert('⏰ Reminder', text);
    }, ms);
  };
  // The brain and its client are the App's, made on first use: a plugin reads them as it
  // reads any other service, and the same objects come back every time. Not enumerable:
  // flattening a services view into a tool's ctx must not make a brain by doing it.
  if (brain) Object.defineProperty(services, 'brain', { get: brain });
  if (brainClient) Object.defineProperty(services, 'brainClient', { get: brainClient });
  // The daemon's own client, when a `flow-assist serve` answers on this state dir: the
  // seam daemon consumers reach the brain apart through. The chat drives its
  // conversations through `brainClient` — one code path in both modes — and the live
  // objects behind that client are still this process's own brain (see the plan's last
  // wagon): the TUI is not a client end to end yet.
  if (daemonClient) Object.defineProperty(services, 'daemonClient', { get: daemonClient });
  return services;
}
