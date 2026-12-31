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
import { pluginStateDirFor } from '../runtime/plugin-state.js';
import { redactSecrets } from '../assistant/secrets.js';
import type { Plugin } from '../loader/plugin.js';
import type { PluginApi, PluginHost, PluginUi } from '../runtime/plugin-api.js';
import type { PipelinesService, PluginEventSpec, PluginPipelineSpec, PluginTriggerSpec, StampedPluginEvent } from '../runtime/services.js';
import type { CanRun, PipelineLaunchOutcome, PipelineLaunchSpec, PipelineRunOptions, PipelineRunResult, PipelineTriggerOutcome, PipelineTriggerSpec } from './protocol.js';
import type { ScreenResult } from '../runtime/screens.js';

export interface BrainPluginInput {
  config: Record<string, unknown>;
  // What the daemon's services offer: `pushLog`, `showMessage`/`alert` (a toast on the
  // wire), and the conversation's news. No App is behind them.
  services: Record<string, unknown>;
  plugins: Plugin[];
  // The daemon's launch and trigger seams, when the brain has them: a brain half's
  // `host.services.pipelines.launch`/`.trigger` calls them under the plugin's own event
  // source. Absent leaves that member off the surface entirely, as an older host has it.
  launchPipeline?: (spec: PipelineLaunchSpec) => Promise<PipelineLaunchOutcome>;
  triggerPipeline?: (spec: PipelineTriggerSpec) => Promise<PipelineTriggerOutcome>;
  // The daemon's plugin door onto the named pipelines: a brain half's
  // `host.services.pipelines.run(pipeline, args, opts)` and `.canRun(pipeline, opts)` call
  // them with the plugin's own name as the caller, so the definition's `allow` list is
  // checked against it. Absent leaves each member off the surface entirely, as an older
  // host has it.
  runPipeline?: (plugin: string, pipeline: string, args?: Record<string, unknown>, opts?: PipelineRunOptions) => Promise<PipelineRunResult>;
  canRunPipeline?: (plugin: string, pipeline: string, project?: string) => Promise<CanRun>;
  // The daemon's plugin-event bus, when the host has one: `pushPluginEvent` fans one
  // event at every attached app (dropped in silence when none is listening), stamped
  // with the sender's identity and the instant the daemon records; `listenerCount` and
  // `onListenersChange` say how many apps listen now and when that number moves — what a
  // daemon-side engine gates its work on. Absent leaves each service off the plugin's
  // surface entirely, as an older host has it.
  pushPluginEvent?: (event: StampedPluginEvent) => void;
  listenerCount?: () => number;
  onListenersChange?: (cb: (count: number) => void) => () => void;
}

// The spec the daemon's seam takes from a plugin: the source is the plugin's own event,
// whatever a plugin's code wrote, and the event key is the plugin's own identity for it.
// A launch never becomes the person's, so it never records trust.
export function pipelineLaunchSpec(plugin: string, spec: PluginPipelineSpec): PipelineLaunchSpec {
  const s = (spec && typeof spec === 'object' ? spec : {}) as PluginPipelineSpec;
  return {
    agentFile: s.agentFile,
    project: s.project,
    dedupeKey: s.dedupeKey,
    source: { kind: 'event', plugin, key: s.key },
    ...(s.params !== undefined ? { params: s.params } : {}),
    ...(s.draft !== undefined ? { draft: s.draft } : {}),
    ...(s.facts !== undefined ? { facts: s.facts } : {}),
  };
}

// The spec the daemon's trigger seam takes from a plugin: the same plugin event that
// launched a chain, re-observed, with the occurrence the chain holds. The seam's
// `trigger()` is the vocabulary — it cleans and caps the facts and delivers; this only
// wraps the source, whatever a plugin's code wrote.
export function pipelineTriggerSpec(plugin: string, spec: PluginTriggerSpec): PipelineTriggerSpec {
  const s = (spec && typeof spec === 'object' ? spec : {}) as PluginTriggerSpec;
  return {
    dedupeKey: s.dedupeKey,
    source: { kind: 'event', plugin, key: s.key },
    ...(s.facts !== undefined ? { facts: s.facts } : {}),
  };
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
  // The plugin's own directory under the host's state directory: named for this plugin,
  // so it is bound here and in the App's per-plugin view, never in `createServices`.
  pServices.pluginStateDir = () => pluginStateDirFor(plugin.name);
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
  // A plugin's own doors to the launch and trigger seams: the source is an event of its
  // own, so it can never speak as the person, and every refusal passes the same redaction
  // every line leaving the daemon does. A host without a seam leaves that member absent.
  const pipelines: PipelinesService = {};
  if (opts.launchPipeline) {
    const launch = opts.launchPipeline;
    pipelines.launch = async (spec) => {
      const out = await launch(pipelineLaunchSpec(plugin.name, spec));
      return 'refused' in out ? { refused: redactSecrets(out.refused) } : out;
    };
  }
  if (opts.triggerPipeline) {
    const trigger = opts.triggerPipeline;
    pipelines.trigger = async (spec) => {
      const out = await trigger(pipelineTriggerSpec(plugin.name, spec));
      return 'refused' in out ? { refused: redactSecrets(out.refused) } : out;
    };
  }
  // The named-pipeline door: the plugin's own name is the caller, so the definition's
  // `allow` list decides, and a refusal's message leaves the daemon redacted as every
  // line does.
  if (opts.runPipeline) {
    const run = opts.runPipeline;
    // `args` and `opts` are coerced the way the launch and trigger specs are: a plugin's
    // code may hand a non-object, and the door reads a record.
    pipelines.run = async (pipeline, args, runOpts) => {
      const a = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>;
      const o = (runOpts && typeof runOpts === 'object' && !Array.isArray(runOpts) ? runOpts : {}) as PipelineRunOptions;
      const out = await run(plugin.name, pipeline, a, o);
      return out.ok ? out : { ...out, message: redactSecrets(out.message) };
    };
  }
  if (opts.canRunPipeline) {
    const canRun = opts.canRunPipeline;
    pipelines.canRun = async (pipeline, canOpts) => {
      const o = (canOpts && typeof canOpts === 'object' && !Array.isArray(canOpts) ? canOpts : {}) as { project?: string };
      const project = typeof o.project === 'string' ? o.project : undefined;
      const out = await canRun(plugin.name, pipeline, project);
      return out.ok ? out : { ...out, message: redactSecrets(out.message) };
    };
  }
  if (pipelines.launch || pipelines.trigger || pipelines.run || pipelines.canRun) pServices.pipelines = pipelines;
  // The daemon's plugin-event bus: one event goes to every attached app — each app's
  // plugin-own subscribers there and, for a `log` kind, its log. The host stamps every
  // event with THIS plugin's identity, the way it stamps a pipeline's source
  // (`pipelineLaunchSpec` above): whatever a call writes in its `plugin` field or leaves
  // out, the event names who fired it. The count and its watch are what an engine gates
  // on — "watch only while someone is listening". Absent on a host without the bus: each
  // key is left off entirely, so a plugin checks before it calls.
  if (opts.pushPluginEvent) {
    const push = opts.pushPluginEvent;
    pServices.pushPluginEvent = (event: PluginEventSpec) => push({ ...event, plugin: plugin.name });
  }
  if (opts.listenerCount) pServices.listenerCount = opts.listenerCount;
  if (opts.onListenersChange) pServices.onListenersChange = opts.onListenersChange;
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
