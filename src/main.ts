// The CLI. Classifies argv into a subcommand (`parseCli`), then `main` dispatches: no
// args → interactive TUI (`renderApp`), `--daemon` → the shared brain raised (or found)
// and then the same TUI on it, `config …` → the config subcommand
// (get/set/unset/help on the host schema), `plugins ls|install|trust|remove|update` →
// the plugin repo, `serve …` → the brain daemon, any other argv → a one-shot `<prompt>`:
// one headless conversation (src/assistant/oneshot.ts), and `--help`/`--version`. `--daemon`
// beside anything else is a usage refusal.
//
// The program's entry point is `cli.ts`, which sets NODE_ENV only while it imports this
// module (see there); this one is never run directly, so a test imports its pure
// helpers without starting anything. The heavy lifting (config, plugins, registry,
// TUI, agent) lives in the modules below; here they are only wired together.

// First, before any module that reads the environment as it loads: where this
// installation lives, and its `.env` (see install.ts).
import { projectRoot, availableDir, enabledDir } from './install.js';
import { existsSync } from 'node:fs';
import { TtyBackend, isInteractive } from '@flowtty/tty-backend';
import { configStartupNotes, guardConfigFiles, inConfigJson, inModelShell, loadConfig, settingsChangedSince, settingsFileHashes } from './config/load.js';

import {
  configSource,
  configValue,
  hostStateDir,
  parseValue,
  setConfigValue,
  unsetConfigValue,
  configWarnings,
} from './config/load.js';
import { parseConfigArgs } from './config/commands.js';
import { droppedReason, migrateTheme } from './playback/palette-migrate.js';
import { manifestSurfaceKeys } from './loader/palette-manifest.js';
import { buildModels, themeStartNotes } from './playback/theme.js';
import { oldThemeKeys } from './playback/palette-config.js';
import { createPluginRepo } from './loader/repo.js';
import { stopRemotePlugins } from './remote/lifecycle.js';
import { noPluginsNote } from './loader/install-root.js';
import { fetchPluginFromRegistry } from './loader/registry-download.js';
import { installPluginArchive, isArchiveSource } from './loader/archive-install.js';
import { checkPluginTrust, isPluginName, shownName, trustCommand, trustPlugin, unreadableTrustText, untrustPlugin, untrustedText, type Untrusted } from './loader/trust.js';
import { createInterface } from 'node:readline/promises';
import { memoryRecordNotes } from './assistant/memory-trust.js';
import type { PluginRepo } from './loader/repo.js';
import type { PluginRepo as RepoShape } from './loader/host-group.js';
import { loadPlugins, loadTrustedPlugin } from './loader/build.js';
import { createLatePlugins } from './loader/late.js';
import { assembleToolRegistry, pluginConfigs } from './loader/tools.js';
import { renderApp } from './runtime/app.js';
import { redactSecrets, refreshSecrets } from './assistant/secrets.js';
import { consoleBridge } from './runtime/console-log.js';
import { Conversation } from './assistant/conversation.js';
import { oneShotOutcome } from './assistant/oneshot.js';
import { createBrain } from './assistant/brain.js';
import { daemonAnswers, SocketBrainClient } from './server/client.js';
import { daemonSocketPath, serve, startDetachedDaemon, stopDaemon, type DetachOutcome, type StopOutcome } from './server/daemon.js';
import { exitOnSignals, runExitHooks } from './assistant/sessions.js';
import { ONESHOT_WITHHELD } from './assistant/conversation-turn.js';
import { createServices } from './runtime/services.js';
import { hostVersion } from './version.js';
import { renderChatModal, renderHelp, renderLogModal, renderReminder } from './views/modals.js';
import { purgePluginMemories } from './runtime/services/memory.js';
import { mouseOption } from './config/mouse.js';

// The built-in modal renderers. The host knows no domain: these
// are the surfaces for the built-in chat/help/log modals, handed to plugins as
// a `renders` bundle so core.ts reads viewRegistry.help, log.ts viewRegistry.log
// and assistant.ts viewRegistry.chat. Without them the modals collapse to the
// NOOP_VIEW placeholder and render blank.
const renders = { chat: renderChatModal, help: renderHelp, log: renderLogModal, reminder: renderReminder };

// The project root holds the plugin sources in `plugins-available/` and the ACTIVE
// set in `plugins-enabled/` (a symlink dir): a source checkout's root, else the
// directory the compiled binary is installed in, else the working directory — see
// `resolveInstallRoot`, settled in install.ts. Registry downloads are wired to the
// real fetcher (`fetchPluginFromRegistry`): when a source is absent locally, `plugins
// install/update` fetch it from a GitLab Generic Packages Registry, which needs a
// FLOW_ASSIST_PLUGIN_REGISTRY_TOKEN (read-only). If the token is unset, the repo falls
// back to "not available locally" cleanly.
//
// The registry fetcher reads env defaults at construction (FLOW_ASSIST_PLUGIN_REGISTRY_URL /
// FLOW_ASSIST_PLUGIN_REGISTRY_PROJECT / FLOW_ASSIST_PLUGIN_REGISTRY_TOKEN) so the CLI still runs `plugins ls`
// without a token; a missing token only surfaces as an error at download time.
const fetchPlugin = fetchPluginFromRegistry({
  baseUrl: process.env.FLOW_ASSIST_PLUGIN_REGISTRY_URL,
  projectId: process.env.FLOW_ASSIST_PLUGIN_REGISTRY_PROJECT,
  token: process.env.FLOW_ASSIST_PLUGIN_REGISTRY_TOKEN ?? process.env.GITLAB_TOKEN,
  availableDir,
});

// Where the host looked for plugins, when it found none; null when there are some.
async function missingPluginsNote(repo: PluginRepo): Promise<string | null> {
  return noPluginsNote(enabledDir, (await repo.enabledPlugins()).length, existsSync);
}

// The classified command. `prompt` keeps the full argv so `main` can join it into
// the user's prompt text; `config`/`plugins` keep the subcommand args. `usage` is argv
// carrying `--daemon` beside anything else — a refusal, never a prompt.
export type ParseResult =
  | { cmd: 'interactive'; args: string[] }
  | { cmd: 'daemon'; args: string[] }
  | { cmd: 'config'; args: string[] }
  | { cmd: 'plugins'; args: string[] }
  | { cmd: 'serve'; args: string[] }
  | { cmd: 'prompt'; args: string[]; allowWrites?: true }
  | { cmd: 'usage'; args: string[] }
  | { cmd: 'help'; args: string[] }
  | { cmd: 'version'; args: string[] };

// Maps argv to a subcommand. Pure: no I/O, no config reads — easy to unit-test.
// `--daemon` (in any case) alone starts the interactive TUI on the shared brain; any other argv carrying
// it is a usage refusal, so the flag is never read as a prompt's text and never passed to
// someone else's subcommand. Then the first word, case-insensitively, names
// `help`/`version`/`config`/`plugins`/`serve` (with `--help`/`-h`/`--version`/`-v` as their
// short forms); an empty argv starts the interactive TUI; ANY other argv is a prompt.
// `--allow-writes` counts only before the prompt: once the prompt has begun, it is a word
// of it.
export function parseCli(argv: string[]): ParseResult {
  const args = argv ?? [];
  const first = (args[0] ?? '').toLowerCase();

  if (args.some((a) => a.toLowerCase() === '--daemon')) return args.length === 1 ? { cmd: 'daemon', args: [] } : { cmd: 'usage', args };
  if (first === '--help' || first === '-h' || first === 'help') return { cmd: 'help', args };
  if (first === '--version' || first === '-v' || first === 'version') return { cmd: 'version', args };
  if (first === 'config') return { cmd: 'config', args: args.slice(1) };
  if (first === 'plugins') return { cmd: 'plugins', args: args.slice(1) };
  if (first === 'serve') return { cmd: 'serve', args: args.slice(1) };
  if (args.length === 0) return { cmd: 'interactive', args: [] };
  if (args[0] === '--allow-writes') return { cmd: 'prompt', args: args.slice(1), allowWrites: true };
  return { cmd: 'prompt', args };
}

// What `serve` does with the words after it: `--stop` stops the one daemon, `-d`/`--detach`
// raises it detached, nothing runs it in the foreground, and every other word — a bare
// `stop`, a misspelled flag, an extra flag — is a usage refusal, never a silent start.
export function parseServeArgs(args: string[]): 'serve' | 'stop' | 'detach' | 'usage' {
  if (args.length === 0) return 'serve';
  if (args.length > 1) return 'usage';
  switch (args[0]) {
    case '--stop': return 'stop';
    case '-d':
    case '--detach': return 'detach';
    default: return 'usage';
  }
}

// ─── main ─────────────────────────────────────────────────────────────────────
export async function main(argv: string[], io: ConfigIo = consoleIo): Promise<void> {
  const parsed = parseCli(argv);
  const config = loadConfig();
  // The secrets this config and the environment name, taken out of every text the
  // model, the screen and the records see (src/assistant/secrets.ts).
  refreshSecrets(config);
  // A settings file changed since it was last accepted is not used (src/config/load.ts,
  // the guard): the app asks about it; with no chat to ask in, the reason is said.
  if (parsed.cmd === 'config' || parsed.cmd === 'plugins' || parsed.cmd === 'prompt' || parsed.cmd === 'serve') {
    for (const note of configStartupNotes()) console.error(note);
  }
  const repo = createPluginRepo({ availableDir, enabledDir, projectRoot, fetchPlugin });

  switch (parsed.cmd) {
    case 'help':
      printUsage(io.out);
      return;
    case 'version':
      console.log(hostVersion());
      return;
    case 'usage':
      // A refusal is a failure: the usage text goes to stderr with exit 2, as the serve
      // flags' own refusal does.
      printUsage(io.err);
      process.exitCode = 2;
      return;
    case 'config':
      await runConfig(parsed.args, config, repo);
      return;
    case 'plugins':
      await runPlugins(parsed.args, config, repo);
      return;
    case 'prompt':
      if (!parsed.args.length) {
        console.error('flow-assist: --allow-writes needs a prompt after it:  flow-assist --allow-writes "your request"');
        process.exitCode = 1;
        return;
      }
      gateLlmConfig(config);
      process.exitCode = await runPrompt(parsed.args, config, repo, parsed.allowWrites ? { allowWrites: true } : {});
      return;
    case 'interactive':
      gateLlmConfig(config);
      await runInteractive(config, repo);
      return;
    case 'daemon':
      // The shared brain first, the TUI on it after — and no local brain when the daemon
      // does not come up (runDaemonTui says the honest line and stops).
      gateLlmConfig(config);
      await runDaemonTui(hostStateDir(), io, () => runInteractive(config, repo));
      return;
    case 'serve': {
      // The brain apart: one daemon per state dir, its socket beside the settings. `--stop`
      // and `--detach` are thin commands of their own and need no LLM config; nothing after
      // `serve` but the flags this build knows is a refusal.
      const action = parseServeArgs(parsed.args);
      if (action === 'stop') { await runServeStop(hostStateDir(), io); return; }
      if (action === 'detach') { await runServeDetach(hostStateDir(), io); return; }
      // A refusal is a failure: the usage text goes to stderr with exit 2, while a daemon
      // that could not start exits 1 with its log.
      if (action !== 'serve') { printUsage(io.err); process.exitCode = 2; return; }
      // Its config and the plugin repository are the ones this process just read.
      gateLlmConfig(config);
      await serve(hostStateDir(), { config, repo });
      return;
    }
  }
}

// `serve --stop`'s lines, in the CLI family's words: a stop and nothing-to-stop are both
// goal states (exit 0) and go to stdout; a daemon still holding its lock, or a stop that
// failed, is a failure (exit 1) and goes to stderr, redacted as every stderr line is.
// `stopDaemon` catches its own throws and redacts them into `failed`; `stop` is the seam a
// test drives the outcomes through.
export async function runServeStop(
  stateDir: string,
  io: ConfigIo = consoleIo,
  stop: (dir: string) => Promise<StopOutcome> = stopDaemon,
): Promise<void> {
  const outcome = await stop(stateDir);
  switch (outcome.kind) {
    case 'stopped':
      io.out(`stopped (pid ${outcome.pid})`);
      return;
    case 'none':
      io.out('no daemon is running');
      return;
    case 'timeout':
      io.err('the daemon did not stop');
      process.exitCode = 1;
      return;
    case 'failed':
      io.err(redactSecrets(outcome.error));
      process.exitCode = 1;
      return;
  }
}

// The one line a daemon that did not come up is said with, by both `serve --detach` and
// `--daemon`: it names the log the child's own words are in and never quotes them, as the
// log can carry a secret. Not coming up is a failure, so the exit is 1.
function daemonNotUp(io: ConfigIo, log: string): void {
  io.err(redactSecrets(`the daemon did not come up — see ${log}`));
  process.exitCode = 1;
}

// `serve --detach`'s lines, in the CLI family's words: a raised daemon and one already
// running are both goal states (exit 0) and go to stdout; a raise that did not come up is
// a failure (exit 1) and goes to stderr, naming the log the child's own words are in —
// never quoting it, as it can carry a secret. `raise` is the seam a test drives the
// outcomes through.
export async function runServeDetach(
  stateDir: string,
  io: ConfigIo = consoleIo,
  raise: (dir: string) => Promise<DetachOutcome> = startDetachedDaemon,
): Promise<void> {
  const outcome = await raise(stateDir);
  switch (outcome.kind) {
    case 'started':
      io.out(redactSecrets(`flow-assist serve: listening on ${outcome.socket} (pid ${outcome.pid})`));
      return;
    case 'running':
      io.out(`a daemon is already running (pid ${outcome.pid})`);
      return;
    case 'failed':
      daemonNotUp(io, outcome.log);
      return;
  }
}

// `--daemon`'s dispatch: the shared brain is raised (or found already up) FIRST, and the
// interactive entry runs only on it — `'started'` and `'running'` are the same happy path,
// so nothing is said before the screen takes over. A raise that did not come up stops
// here: the honest line names the log (never quoting it, as it can carry a secret), the
// exit is 1, and no TUI starts on a local brain the person did not ask for. `io` is where
// the lines go, `tui` is the interactive entry and `raise` is the seam a test drives the
// outcomes through.
export async function runDaemonTui(
  stateDir: string,
  io: ConfigIo = consoleIo,
  tui: () => Promise<void>,
  raise: (dir: string) => Promise<DetachOutcome> = startDetachedDaemon,
): Promise<void> {
  const outcome = await raise(stateDir);
  if (outcome.kind === 'failed') return daemonNotUp(io, outcome.log);
  await tui();
}

// ─── config subcommand ────────────────────────────────────────────────────────
// `io` is where the lines go — the console, or a test's own lists.
// What `config set`/`unset` says when the model's command ran it (src/config/load.ts).
const MODEL_SHELL_NOTE = 'config: saved to config.local.json, but it waits for the person\'s yes in flow-assist — a command the assistant runs cannot accept a setting';

type ConfigIo = { out: (line: string) => void; err: (line: string) => void };
const consoleIo: ConfigIo = { out: (l) => console.log(l), err: (l) => console.error(l) };

export async function runConfig(args: string[], config: Record<string, unknown>, repo?: PluginRepo, io: ConfigIo = consoleIo): Promise<void> {
  const { sub, key, value, session } = parseConfigArgs(args);

  // The value on stdout as it has always been (`config get x | jq` reads it bare), and
  // where it comes from on stderr.
  if (sub === 'get' && key) {
    const v = configValue(config, key);
    io.out(v === undefined ? `no key ${key}` : JSON.stringify(v));
    io.err(`source: ${configSource(config, key)}`);
    return;
  }

  // A session value lives as long as the app that holds it; this process ends with
  // the command, so there is no session here to lay it on.
  if (session) {
    io.err(`config: --session changes a setting for a running app only — inside it, run :config ${sub} --session ${key ?? '<key>'}${sub === 'set' ? ` ${value ?? '<value>'}` : ''}`);
    process.exitCode = 1;
    return;
  }

  if (sub === 'set' && key && value !== undefined) {
    // A plugin's key is validated by the plugin's own schema — so the plugins are loaded
    // (only for such a key: everything else needs none of them).
    const schemas = key.startsWith('plugins.') && repo ? pluginConfigs(await loadPlugins({ config, repo, renders, enabledDir })) : undefined;
    // The one path every `config set` takes (src/config/load.ts). A value is only
    // echoed once it is really on disk: printing it before a failed write would read
    // as "saved".
    // A key of a plugin's palette is checked against what its manifest declares — read
    // from the manifest, no plugin code run.
    const surfaceKeys = (key === 'theme' || key.startsWith('theme.')) && repo ? manifestSurfaceKeys(enabledDir, await repo.enabledPlugins()) : undefined;
    const res = setConfigValue(config, key, parseValue(value), { scope: 'saved', pluginConfigs: schemas, surfaceKeys });
    if (!res.ok) {
      io.out(res.error);
      process.exitCode = 1;
      return;
    }
    io.out(JSON.stringify(res.value));
    if (inModelShell()) io.err(MODEL_SHELL_NOTE);
    return;
  }

  if (sub === 'unset' && key) {
    const res = unsetConfigValue(config, key, { scope: 'saved' });
    if (!res.ok) {
      io.out(res.error);
      process.exitCode = 1;
      return;
    }
    io.out(`config: unset ${key}`);
    if (inModelShell()) io.err(MODEL_SHELL_NOTE);
    return;
  }

  if (sub === 'migrate-theme') {
    runMigrateTheme(config, io);
    return;
  }

  printConfigHelp();
}

// `config migrate-theme`: the old flat `theme.*` and each plugin's `colors` move under
// `theme.dark`, through the host's own write path. An old key is unset where it was
// written; one in config.json is not the host's to change — it is named, not touched.
function runMigrateTheme(config: Record<string, unknown>, io: ConfigIo): void {
  const plan = migrateTheme(config);
  if (!plan.set.length && !plan.unset.length && !plan.dropped.length) {
    io.out('nothing to migrate');
    return;
  }
  const fail = (error: string): void => {
    io.out(error);
    process.exitCode = 1;
  };
  for (const [key, value] of plan.set) {
    const res = setConfigValue(config, key, value, { scope: 'saved' });
    if (!res.ok) return fail(res.error);
    io.out(`set ${key} ${value}`);
  }
  for (const key of plan.dropped) io.out(`dropped ${key} (${droppedReason(key, config)})`);
  // Sources first: an unset changes what `configSource` answers.
  const sources = new Map(plan.unset.map((key) => [key, configSource(config, key)]));
  for (const key of plan.unset) {
    if (sources.get(key) === 'config') {
      io.out(`kept ${key} (written in config.json — remove it there by hand)`);
      continue;
    }
    const res = unsetConfigValue(config, key, { scope: 'saved' });
    if (!res.ok) return fail(res.error);
    io.out(`unset ${key}`);
  }
  if (inModelShell()) io.err(MODEL_SHELL_NOTE);
}

// ─── plugins subcommand ───────────────────────────────────────────────────────
// Where the plugins are and where the lines go: the install's own and the console,
// unless a test gives its own. A plugin the person installs here is trusted — its name
// and where its link leads (src/loader/trust.ts) — and so is one they name to
// `plugins trust`; a host process started from a command the model runs records
// neither, and says so.
// `confirm` asks the person a y/n (a terminal's, when stdin is one; none otherwise).
export type PluginsDeps = { availableDir: string; enabledDir: string; io?: ConfigIo; confirm?: ((question: string) => Promise<boolean>) | null };

// What an install says when the model's command ran it: installed, not trusted.
const notTrustedYet = (name: string) => `plugin '${name}' is not trusted: a command the assistant runs cannot trust a plugin — run \`${trustCommand(name)}\` yourself`;

// A y/n on the terminal, when there is one to ask on.
function terminalConfirm(): ((question: string) => Promise<boolean>) | null {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return null;
  return async (question) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try { return /^y(es)?$/i.test((await rl.question(`${question} (y/n) `)).trim()); } finally { rl.close(); }
  };
}

export async function runPlugins(args: string[], config: Record<string, unknown>, repo: PluginRepo, deps: PluginsDeps = { availableDir, enabledDir }): Promise<void> {
  const io = deps.io ?? consoleIo;
  const sub = (args[0] ?? '').toLowerCase();
  const yes = args.includes('--yes');
  const name = args.slice(1).find((a) => a !== '--yes');
  // The person's own install is their word that the plugin, as installed now, may load.
  // From a command the model runs it is not: whatever was trusted under the name is
  // forgotten, so what it installed never loads on an old word. Says which it was.
  const trustInstalled = (installed: string): string => {
    if (inModelShell()) {
      untrustPlugin(deps.enabledDir, installed);
      io.err(notTrustedYet(installed));
      return 'installed, not trusted';
    }
    const t = trustPlugin(deps.enabledDir, installed, { yes: true });
    if (!t.ok) { io.err(t.error); return 'installed, not trusted'; }
    return 'installed and trusted';
  };

  if (sub === 'ls' || sub === 'list') {
    const entries = await repo.list();
    // Read only: listing never runs the first start or forgets anything.
    const check = checkPluginTrust(deps.enabledDir, await repo.enabledPlugins(), { readOnly: true });
    const untrusted = new Map(check.untrusted.map((u) => [u.name, u]));
    if (check.unreadable) io.out(unreadableTrustText(check.unreadable));
    for (const e of entries) {
      const u = untrusted.get(e.name);
      if (u?.refused || !isPluginName(e.name)) {
        io.out(`${shownName(e.name)}  [${untrustedText({ name: e.name, refused: true })}]`);
        continue;
      }
      const state = e.disabled ? 'disabled' : e.active ? (u ? `active, ${untrustedText(u)}` : 'active') : 'inactive';
      const source = e.source && e.source !== 'git' ? ` (${e.source})` : '';
      const missing = e.missingDeps.length ? `  missing: ${e.missingDeps.join(',')}` : '';
      const settingMiss = e.missingSettings?.length ? `  missing settings: ${e.missingSettings.join(',')}` : '';
      const incompatible = e.broken ? '  broken link' : e.incompatible ? `  ${e.incompatible}` : '';
      io.out(`${e.name}  v${e.version || '-'}  [${state}]${source}${incompatible}${missing}${settingMiss}`);
    }
    const note = noPluginsNote(deps.enabledDir, (await repo.enabledPlugins()).length, existsSync);
    if (note) io.out(note);
    return;
  }

  // An archive (a .tar.gz path or an https URL) is unpacked into plugins-available/
  // and enabled; a name is linked from there or fetched from the registry.
  if (sub === 'install' && name && isArchiveSource(name)) {
    const res = await installPluginArchive(name, { availableDir: deps.availableDir, enabledDir: deps.enabledDir });
    if (res.ok && res.name) {
      const trusted = trustInstalled(res.name);
      const how = res.replaced ? `${res.previousVersion ? `replaced (was v${res.previousVersion})` : 'replaced'}, ${trusted.replace('installed, ', '').replace('installed and ', '')}` : trusted;
      io.out(`plugin '${res.name}'${res.version ? ` v${res.version}` : ''} ${how} — restart the assistant for the change to take effect`);
    } else io.out(`plugins install: ${res.error}`);
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (sub === 'install' && name) {
    const res = await repo.install(name);
    io.out(res.ok ? `plugin '${name}' ${trustInstalled(name)} — restart the assistant for the change to take effect` : res.error ?? '');
    if (!res.ok) process.exitCode = 1;
    return;
  }

  // A plugin linked or unpacked into plugins-enabled/ some other way — by hand, by a
  // kit's installer, or one whose link now leads elsewhere — loads once trusted here.
  // A link that leads elsewhere than when it was trusted is shown with both targets and
  // recorded only after a yes: `--yes`, or the person's y/n on a terminal.
  if (sub === 'trust' && name) {
    let res = trustPlugin(deps.enabledDir, name, { yes });
    if (!res.ok && res.confirm) {
      io.err(`plugin '${name}' was trusted at ${res.confirm.was}`);
      io.err(`its link now leads to ${res.confirm.now}`);
      const ask = deps.confirm === undefined ? terminalConfirm() : deps.confirm;
      if (!ask) {
        io.err(`not trusted — run \`${trustCommand(name)} --yes\` to trust the new target`);
        process.exitCode = 1;
        return;
      }
      if (!(await ask(`trust '${name}' at ${res.confirm.now}?`))) {
        io.err(`plugin '${name}' is not trusted`);
        process.exitCode = 1;
        return;
      }
      res = trustPlugin(deps.enabledDir, name, { yes: true });
    }
    if (res.ok) io.out(`plugin '${name}' trusted: ${res.target}${res.was ? ` (was ${res.was})` : ''} — restart the assistant for the change to take effect`);
    else {
      io.err(res.error);
      process.exitCode = 1;
    }
    return;
  }

  if (sub === 'remove' && name) {
    const res = await repo.remove(name);
    // On a successful uninstall, purge the plugin's memory (its `plugin`-scope facts)
    // so they don't linger after the plugin is gone.
    if (res.ok) purgePluginMemories(config, name);
    // The person's removal: the trust and its tombstone both go. From a command the
    // assistant runs, the tombstone stays, so a link put back elsewhere still shows
    // where it led before and its trust still asks.
    if (res.ok) untrustPlugin(deps.enabledDir, name, { clear: !inModelShell() });
    io.out(res.ok ? `plugin '${name}' removed — restart the assistant for the change to take effect` : res.error ?? '');
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (sub === 'update') {
    const res = await repo.update(name);
    io.out(res.ok ? (name ? `plugin '${name}' updated — restart the assistant for the change to take effect` : 'plugins updated — restart the assistant for the change to take effect') : res.error ?? '');
    if (!res.ok) process.exitCode = 1;
    return;
  }

  printPluginsHelp(io);
}

// ─── LLM config gate ──────────────────────────────────────────────────────────
// Hard gate for LLM-facing subcommands (interactive TUI, one-shot prompt): if the
// config is invalid or the LLM is not fully configured, print every warning and
// refuse to start (exit 1). A soft warning alone would let the TUI boot, render,
// and only fail mid-chat — the user prefers to fail fast at startup. `config` and
// `plugins` subcommands do NOT need the LLM, so they are never gated here.
function gateLlmConfig(config: Record<string, unknown>): void {
  const warnings = configWarnings(config);
  if (!warnings.length) return;
  for (const w of warnings) console.error(w);
  console.error('config: refusing to start — set the config above (e.g. `config set ai.baseUrl <url>`), then retry.');
  process.exit(1);
}

// ─── one-shot prompt ──────────────────────────────────────────────────────────
// What a one-shot run is handed besides its prompt: `allowWrites` from the command
// line, and where it reads its plugins and writes its answer — the install's own and
// the process's streams unless a test gives its own. It returns the exit code
// (`src/assistant/oneshot.ts`, `oneShotOutcome`).
export type PromptDeps = {
  allowWrites?: boolean;
  enabledDir?: string;
  out?: (text: string) => void;
  err?: (text: string) => void;
};

export async function runPrompt(args: string[], config: Record<string, unknown>, repo: PluginRepo, deps: PromptDeps = {}): Promise<number> {
  // The settings files as the run finds them: one that changes on disk while it runs is
  // said at the end, and not applied (src/config/load.ts, the guard).
  const settingsBefore = settingsFileHashes();
  const prompt = args.join(' ');
  const dir = deps.enabledDir ?? enabledDir;
  const out = deps.out ?? ((text: string) => { process.stdout.write(text); });
  const err = deps.err ?? ((text: string) => { process.stderr.write(text); });
  let conv: Conversation | null = null;
  let stateFiles: { stop(): void } | null = null;
  try {
    const plugins = await loadPlugins({ config, repo, renders, enabledDir: dir });
    // What of the theme the app would not apply, said as its start says it — on stderr.
    const theme = buildModels(config.theme, plugins);
    for (const line of themeStartNotes(theme.ignored, oldThemeKeys(config), (key) => inConfigJson(config, key))) err(`[config] ${line}\n`);
    const registry = assembleToolRegistry({ plugins, config, repo: repo as unknown as RepoShape });
    // On stderr, so an answer piped elsewhere stays clean.
    const note = noPluginsNote(dir, (await repo.enabledPlugins()).length, existsSync);
    if (note) err(`[plugins] ${note}\n`);
    // The host's services with the REAL primitives (open_browser spawns `open`), and its
    // `chatLLM`, which applies the config's limits and tool loading as the chat's does.
    const services = createServices({ config, tools: registry, repo, onExit: () => {} });
    // One conversation nobody can answer: every write declined, or — `--allow-writes` —
    // the person's yes given in advance, each write said on stderr as it runs.
    // Headless: nobody to ask (`canAsk: false`), no screen, no sessions directory — so no
    // session file, no journal, no lock — and no App to redraw. The services are the host's
    // own (`createServices`), whose `chatLLM` applies the config's limits, tool loading,
    // result cap, image limits and endpoint, as the chat's does. Nothing is shown, so
    // `current` finds nothing, and there is no settings-file service: the guard never asks
    // here. Every run of the model it makes withholds `ONESHOT_WITHHELD`, the turn's own and
    // each a tool starts through `ctx.chatLLM` alike: a nested run offered `subagent` or
    // `remind` could leave work or a timer running after the answer prints.
    const brain = createBrain({
      config: () => config,
      services: () => services as unknown as Record<string, unknown>,
      notify: () => {},
      // Each repeat of a failed model request is said on stderr, redacted as every other
      // line of it: the provider's error body is in it.
      retryNotice: (line) => err(`${redactSecrets(line)}\n`),
      sessionsDir: () => null,
      canAsk: false,
      withhold: ONESHOT_WITHHELD,
    });
    const conversations = brain.registry;
    // The brain's mirror of live sessions writes nothing here — a one-shot run neither
    // saves a session nor continues one — and its timer goes in the `finally` with the
    // conversation.
    stateFiles = brain.stateFiles;
    conv = conversations.fresh({
      kind: 'oneshot',
      policy: deps.allowWrites ? { kind: 'allow-writes', say: (line) => err(`${line}\n`) } : { kind: 'none' },
    });
    const sent = await conv.send(prompt);
    const said = oneShotOutcome(sent ? conv.lastEnd : null, conv.lastAnswer(), settingsChangedSince(settingsBefore));
    if (said.out !== undefined) out(said.out);
    if (said.err) err(said.err);
    return said.code;
  } catch (e) {
    // A throw on the way (the plugin repository unreadable, a provider's client failing
    // outside the turn) reaches the command line's own printing (src/cli.ts), its
    // message redacted as every other stderr line. A plugin that fails to load is not a
    // throw: the loader skips it, and its line is redacted there (`skipLine`).
    throw new Error(redactSecrets(e instanceof Error ? e.message : String(e)), { cause: e });
  } finally {
    // Its timers go with it (the save it arms, with nowhere to save), or they would hold
    // the process open.
    stateFiles?.stop();
    conv?.close('exit');
  }
}

// ─── interactive TUI ──────────────────────────────────────────────────────────
// The mouse and its hover, from `ui.mouse` and `ui.hover` (src/config/mouse.ts).
export { mouseEnabled, mouseOption } from './config/mouse.js';

// The TUI needs a terminal on BOTH ends: it draws on stdout and reads keys from
// stdin. Started in a pipe, in CI or with its input redirected, flowtty ≥
// 1.0.0-alpha.12 throws rather than writing escape codes into the pipe (or, with
// stdin piped, quitting at once with nothing said). Either way the person deserves
// a sentence and the way that does work without a terminal.
export function interactiveRefusal(stdout: { isTTY?: boolean }, stdin: { isTTY?: boolean }, interactive = isInteractive): string | null {
  if (interactive(stdout as never) && stdin.isTTY) return null;
  return [
    'flow-assist: the interactive screen needs a terminal (stdin and stdout).',
    'Without one, ask in one shot:  flow-assist "your question"',
    'Config and plugins work anywhere:  flow-assist config get <key> · flow-assist plugins ls',
  ].join('\n');
}

async function runInteractive(config: Record<string, unknown>, repo: PluginRepo): Promise<void> {
  const refusal = interactiveRefusal(process.stdout, process.stdin);
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  // From here on the settings files are what `main` read: a change the app does not make
  // itself is asked about in the chat before it is applied (src/config/load.ts).
  guardConfigFiles();
  // What the loader skipped, and why, goes into the app's log too.
  const loadNotes: string[] = [];
  // The screen is drawn at once: a remote plugin's process and a plugin that waits on
  // its servers join the app when they are ready (src/loader/late.ts). The one-shot
  // prompt and the CLI wait for everything instead — they read the tools once.
  const late = createLatePlugins();
  // An enabled plugin the person has not trusted is not loaded; the start screen names it.
  const untrusted: Untrusted[] = [];
  const trustNotes: string[] = [];
  // Why each plugin was skipped — the `:plugins` panel says it on the plugin's row.
  const skipped = new Map<string, string>();
  const plugins = await loadPlugins({ config, repo, renders, enabledDir, notes: loadNotes, late, untrusted, trustNotes, skipped });
  // What the `:plugins` panel needs to enable, restart and trust a plugin while the app
  // runs (src/runtime/plugins-panel.ts): the same dirs, and the loader's own way to load
  // one — its trust checked first, and loaded from where it was trusted.
  const site = { repo, enabledDir, skipped, untrusted, load: (name: string) => loadTrustedPlugin(name, { config, enabledDir, renders, log: (line) => late.note(line) }) };
  // The app opens the plugins' screens (`ui_open`); the one-shot prompt has none.
  const registry = assembleToolRegistry({ plugins, config, repo: repo as unknown as RepoShape, screens: true });
  // The backend holds the console while it owns the screen; with `onConsole` set every
  // line goes to the log (`L`) at once and nothing is printed again at exit.
  const consoleLog = consoleBridge();
  const backend = new TtyBackend(process.stdout, process.stdin, { mouse: mouseOption(config), onConsole: consoleLog.onConsole });

  let handle: { unmount(): void } | undefined;
  // The daemon's client, when one answers on this state dir, made once for the app's life
  // and closed with it. The App reads it only as `services.daemonClient` — nothing of the
  // chat does yet (see the seam in services.ts).
  let daemon: SocketBrainClient | null = null;
  // Guards against a second call landing while the first is still waiting on remote
  // plugins to stop — the exit path runs once.
  let exiting = false;
  const onExit = () => {
    if (exiting) return;
    exiting = true;
    try { daemon?.closeConnection(); } catch { /* a closed connection is already gone */ }
    // The sessions' exit hooks first, while nothing has been awaited: every live
    // conversation is saved, unlocked and closed, and each task still running says so in
    // its session's journal (./assistant/registry.ts, `closeAll`). The unmount after it
    // finds nothing left to write.
    runExitHooks();
    // Each in its own try: a failing unmount never keeps the process from exiting.
    try { handle?.unmount(); } catch (e) { process.stderr.write(`unmount failed: ${(e as Error)?.message ?? e}\n`); }
    try { backend.dispose?.(); } catch (e) { process.stderr.write(`dispose failed: ${(e as Error)?.message ?? e}\n`); }
    // What was printed through the console while the app ran, now that the terminal is
    // the shell's again: the log that showed it is gone with the app.
    try {
      const printed = consoleLog.kept();
      if (printed.length) process.stderr.write(`${printed.join('\n')}\n`);
    } catch (e) { process.stderr.write(`console replay failed: ${(e as Error)?.message ?? e}\n`); }
    // Every remote plugin gets a chance to say `shutdown` and its transport a chance
    // to close cleanly (./remote/lifecycle.ts) before the process itself goes; the
    // exit hook (./remote/transport-stdio.ts) is the backstop for whatever this
    // leaves running.
    const exit = () => process.exit(0);
    void stopRemotePlugins().then(exit, exit);
  };
  // A termination signal exits the way quitting does. Registered before the app's own
  // listener, so the sessions' exit hooks run before its unmount; one arriving again
  // finds `exiting` set.
  exitOnSignals(onExit);
  // The daemon's door, when one answers on this state dir: this process attaches to it at
  // its start, so a TUI opened beside a running daemon is a client of it at once. The
  // chat draws and answers its conversations through `brainClient` (see `daemonClient` in
  // services.ts and app.tsx), while the engine conveniences behind it still run on the
  // in-process brain — the seam the plan's last wagon closes; the client's own handshake
  // re-asks what a reopened view needs, and `attach` is the read a reclaim makes.
  const socket = daemonSocketPath();
  let daemonClient: (() => SocketBrainClient) | undefined;
  if (await daemonAnswers(socket)) {
    daemon ??= new SocketBrainClient(socket);
    daemonClient = () => daemon!;
  }
  const pluginsNote = await missingPluginsNote(repo);
  handle = await renderApp(backend, { plugins, config, renders: {}, tools: registry, onExit, pluginsNote: pluginsNote ?? undefined, loadNotes, consoleLog, late, untrusted, trustNotes: [...trustNotes, ...memoryRecordNotes()], site, ...(daemonClient ? { daemonClient } : {}) });
}

// ─── help text ────────────────────────────────────────────────────────────────
function printUsage(out: (line: string) => void = consoleIo.out): void {
  out(
    [
      'flow-assist',
      '',
      'Usage:',
      '  flow-assist                       Start the interactive TUI',
      '  flow-assist config <cmd> ...      get|set|unset|help on host config',
      '  flow-assist plugins <cmd> ...     ls|install|trust|remove|update plugins',
      '  flow-assist serve                 Run the session brain as a daemon (the TUI',
      '                                    attaches to it when its socket answers)',
      '  flow-assist serve --stop          Stop the running session brain',
      '  flow-assist serve --detach        Raise the daemon detached (-d)',
      '  flow-assist --daemon              Start the TUI on the shared brain (raises the daemon)',
      '  flow-assist <prompt>              One-shot chat with the loaded tool registry;',
      '                                    it declines every write, as it cannot ask',
      '  flow-assist --allow-writes <prompt>',
      '                                    One-shot chat whose writes run unasked, each said',
      '                                    on stderr (config_set, an unlisted web_fetch and',
      '                                    a plugin\'s run_command are still declined)',
      '  flow-assist --help                Show this help',
      '  flow-assist --version             Show the host version',
    ].join('\n'),
  );
}

function printConfigHelp(): void {
  console.log(
    [
      'config subcommands:',
      '  config get <key>            Print the value at a dot path (or "no key <key>");',
      '                              where it comes from (local, config, default) on stderr',
      '  config set <key> <value>    Save a value to config.local.json (validated against the schema)',
      '                              Inside the app, :config set --session <key> <value> sets it for that run only',
      '  config unset <key>          Remove a key from config.local.json',
      '  config migrate-theme        Move the old flat theme and each plugin\'s colors into theme.dark',
      '  config help                 Show this help',
      '',
      'Example keys: ai.model, ai.baseUrl, cache.enabled, debug.logTools, memory.file',
    ].join('\n'),
  );
}

function printPluginsHelp(io: ConfigIo = consoleIo): void {
  io.out(
    [
      'plugins subcommands:',
      '  plugins ls                List available plugins',
      '  plugins install <name>    Install and trust a plugin (symlink from plugins-available)',
      '  plugins install <file>    Install and trust a plugin archive (.tar.gz, a path or an https URL)',
      '  plugins trust <name>      Trust a plugin in plugins-enabled that was put there another way',
      '                            (--yes: trust it though its link leads elsewhere than it did)',
      '  plugins remove <name>     Remove a plugin (unlink from plugins-enabled)',
      '  plugins update [name]     Re-fetch registry-managed plugins (an archive: install the newer one)',
    ].join('\n'),
  );
}
