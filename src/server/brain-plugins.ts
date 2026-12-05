// The brain half's plugin pairs: the daemon builds one `{ ui, host }` for every plugin
// it loads and runs its `setup()` there, before any turn of the model (docs/plugins.md,
// "Where the halves run"). A brain-only plugin gets its only setup here; a plugin with
// both halves gets a second one in the TUI — once per process, as the design states.
//
// The host surface is the daemon's own: `services` (the log, a toast, the conversation's
// news), the config and the resolved keys, and the plugin's identity. It has NO UI and
// NO components — nothing draws here; a component factory and every screen hook run in
// the client half.
import { HOST_API } from '../version.js';
import { buildKeys } from '../loader/registry.js';
import { pluginConfigs } from '../loader/tools.js';
import { configSchemaAt, setConfigValue, unsetConfigValue } from '../config/load.js';
import { hostConfigSchema } from '../config/schema.js';
import { identityToken } from '../runtime/plugin-identity.js';
import { ownSettingsRefusal } from '../runtime/services.js';
import type { Plugin } from '../loader/plugin.js';
import type { PluginApi, PluginHost, PluginUi } from '../runtime/plugin-api.js';
import type { ScreenResult } from '../runtime/screens.js';

export interface BrainPluginInput {
  config: Record<string, unknown>;
  // What the daemon's services offer: `pushLog`, `showMessage`/`alert` (a toast on the
  // wire), and the conversation's news. No App is behind them.
  services: Record<string, unknown>;
  plugins: Plugin[];
}

// The one `{ ui, host }` a plugin's brain half is given. `ui` is empty by contract: a
// brain half that needs to draw belongs in the client half, and a component factory
// never runs here.
export function brainPluginApi(plugin: Plugin, opts: BrainPluginInput): PluginApi {
  const pServices = Object.create(opts.services) as Record<string, unknown>;
  // The person's screens are the CLIENT'S: the daemon's `screens` service (its screen
  // broker asks the client, `src/server/screen-broker.ts`) is this half's only door to
  // them — the same binding the App makes on its side (`src/runtime/app.tsx`). The
  // service is read at call time: the daemon wires it after the plugins load.
  type ScreensDoor = {
    open: (from: string | null, screen: string, params?: unknown) => Promise<ScreenResult>;
    close: (from: string, screen: string) => Promise<ScreenResult>;
  };
  const screens = (): ScreensDoor | undefined => opts.services.screens as ScreensDoor | undefined;
  // The conversation's news, as the App's own view says it: prefixed with the plugin's
  // name, held to the end of a running turn by the chat. The daemon has no drawn
  // conversation of its own, so the line is a toast on the wire — the same channel a
  // service's `showMessage` uses.
  pServices.chatNote = (text: unknown) => {
    (opts.services.showMessage as ((t: string) => void) | undefined)?.(`[${plugin.name}] ${String(text ?? '')}`);
  };
  const scope = (key: string, unset: boolean): string | null => ownSettingsRefusal(plugin.name, key)
    ?? (unset && !configSchemaAt(hostConfigSchema, key, pluginConfigs(opts.plugins)) ? `config: unknown key ${key}` : null);
  pServices.setConfig = (key: string, value: unknown, o?: { session?: boolean }) => {
    const no = scope(key, false);
    return no ? { ok: false as const, error: no } : setConfigValue(opts.config, key, value, { scope: o?.session ? 'session' : 'saved', pluginConfigs: pluginConfigs(opts.plugins) });
  };
  pServices.unsetConfig = (key: string, o?: { session?: boolean }) => {
    const no = scope(key, true);
    return no ? { ok: false as const, error: no } : unsetConfigValue(opts.config, key, { scope: o?.session ? 'session' : 'saved', pluginConfigs: pluginConfigs(opts.plugins) });
  };
  const host = {
    hostApi: HOST_API,
    config: opts.config,
    keys: buildKeys(opts.plugins, opts.config),
    services: pServices,
    store: {},
    pluginToken: identityToken(plugin.name),
    // Nothing draws: a brain-half plugin that asks to redraw has no screen here.
    notify: () => {},
    useTerminalSize: () => ({ width: 0, height: 0 }),
    useSurfaceSize: () => ({ width: 0, height: 0 }),
    useInputHandler: () => {},
    keyCap: () => '',
    viewRegistry: {},
    commandRegistry: [],
    helpFor: () => '',
    hasKeyboard: () => false,
    open: (screen: string, params?: Record<string, unknown>) => screens()?.open(plugin.name, screen, params)
      ?? Promise.resolve({ ok: false, text: 'Not opened: this host cannot open a screen.' }),
    close: (screen: string) => screens()?.close(plugin.name, screen)
      ?? Promise.resolve({ ok: false, text: 'Not closed: this host cannot open a screen.' }),
  } as unknown as PluginHost;
  return { ui: {} as PluginUi, host };
}

// Runs every plugin's `setup()` in the daemon and returns the pairs, by name, for the
// hooks the daemon calls later (`afterWrite`). A throw is the plugin's own and is not
// swallowed here: the daemon's start fails with it, as the App's would.
export function setupBrainPlugins(opts: BrainPluginInput): Record<string, PluginApi> {
  const apis: Record<string, PluginApi> = {};
  for (const plugin of opts.plugins) {
    const api = brainPluginApi(plugin, opts);
    plugin.setup?.(api);
    apis[plugin.name] = api;
  }
  return apis;
}
