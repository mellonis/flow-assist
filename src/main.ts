// The CLI. Classifies argv into a subcommand (`parseCli`), then `main` dispatches: no
// args → the machine's one brain, raised when it is not up, and the interactive TUI
// attached to it as a client; `config …` → the config subcommand
// (get/set/unset/help on the host schema), `plugins ls|install|trust|remove|update` →
// the plugin repo, `serve …` → the brain daemon (foreground, detached, stopped or
// reloaded), any other argv → a one-shot `<prompt>`: one headless conversation with its
// own brain (src/assistant/oneshot.ts), and `--help`/`--version`.
//
// The program's entry point is `cli.ts`, which sets NODE_ENV only while it imports this
// module (see there); this one is never run directly, so a test imports its pure
// helpers without starting anything. The heavy lifting (config, plugins, registry,
// TUI, agent) lives in the modules below; here they are only wired together.

// First, before any module that reads the environment as it loads: where this
// installation lives, and its `.env` (see install.ts).
import { projectRoot, availableDir, enabledDir } from './install.js';
import { existsSync, readdirSync } from 'node:fs';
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
import { pluginListing, pluginRemoveNote, pluginTrustNote } from './loader/plugin-words.js';
import { isPluginName, trustCommand, trustPlugin, untrustPlugin, type TrustOptions, type Untrusted } from './loader/trust.js';
import { createInterface } from 'node:readline/promises';
import { memoryRecordNotes } from './assistant/memory-trust.js';
import type { PluginRepo } from './loader/repo.js';
import type { PluginRepo as RepoShape } from './loader/host-group.js';
import { loadPlugins, loadTrustedPlugin, readPluginSchemas } from './loader/build.js';
import { createLatePlugins } from './loader/late.js';
import { assembleToolRegistry } from './loader/tools.js';
import { renderApp } from './runtime/app.js';
import { redactSecrets, refreshSecrets } from './assistant/secrets.js';
import { discoverModelLimits } from './assistant/model-discovery.js';
import { consoleBridge } from './runtime/console-log.js';
import { Conversation } from './assistant/conversation.js';
import { oneShotOutcome } from './assistant/oneshot.js';
import { createBrain } from './assistant/brain.js';
import { AT_WALL, listEntries, scheduleAdd, scheduleHistoryLines, schedulePause as schedulePauseLocal, scheduleRemove, scheduleResume as scheduleResumeLocal, type ScheduleEnv } from './assistant/schedules.js';
import { attachDaemon, daemonAnswers, type AttachOutcome, type SocketBrainClient } from './server/client.js';
import { daemonSocketPath, serve, startDetachedDaemon, stopDaemon, type DetachOutcome, type StopOutcome } from './server/daemon.js';
import { exitOnSignals, runExitHooks } from './assistant/sessions.js';
import { ONESHOT_WITHHELD } from './assistant/conversation-turn.js';
import { createServices } from './runtime/services.js';
import type { PipelineLaunchSpec, ReloadOutcome, ScheduleEntryRow, ScheduleSpec, WriteOutcome } from './server/protocol.js';
import { randomUUID } from 'node:crypto';
import { hostVersion } from './version.js';
import { renderChatModal, renderHelp, renderLogModal, renderReminder } from './views/modals.js';
import { purgePluginMemories } from './runtime/services/memory.js';
import { completionCandidates, type CompletionData } from './cli/completion.js';
import { completionScript } from './cli/completion-scripts.js';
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
// the CLI refuses — a retired flag, or a subcommand's word it does not know.
export type ParseResult =
  | { cmd: 'interactive'; args: string[]; socket?: string }
  | { cmd: 'config'; args: string[] }
  | { cmd: 'plugins'; args: string[] }
  | { cmd: 'serve'; args: string[] }
  | { cmd: 'schedule'; args: string[] }
  | { cmd: 'pipeline'; args: string[] }
  | { cmd: 'prompt'; args: string[]; allowWrites?: true }
  | { cmd: 'usage'; args: string[] }
  | { cmd: 'help'; args: string[] }
  | { cmd: 'version'; args: string[] }
  | { cmd: 'completion'; args: string[] }
  | { cmd: 'complete'; args: string[] };

// Maps argv to a subcommand. Pure: no I/O, no config reads — easy to unit-test.
// `--daemon` is retired: it is never a prompt's text, and it is refused in any spelling
// (the usage line names what replaced it: `flow-assist` alone). Then the first word,
// case-insensitively, names `help`/`version`/`config`/`plugins`/`serve`/`completion`
// (with `--help`/`-h`/`--version`/`-v` as their short forms); `__complete` is the
// read-only seam the shell's Tab calls (src/cli/completion-scripts.ts); an empty argv
// starts the interactive TUI; ANY other argv is a prompt. `--allow-writes` counts only
// before the prompt: once the prompt has begun, it is a word of it.
export function parseCli(argv: string[]): ParseResult {
  const args = argv ?? [];
  const first = (args[0] ?? '').toLowerCase();

  // The completion seam answers for the shell's Tab and never errors (see
  // runComplete): it is classified before the retired-flag guard, so a prompt's words
  // beside `--daemon` cannot make a Tab press print a usage refusal to the terminal.
  if (first === '__complete') return { cmd: 'complete', args: args.slice(1) };
  if (args.some((a) => a.toLowerCase() === '--daemon')) return { cmd: 'usage', args };
  if (first === '--help' || first === '-h' || first === 'help') return { cmd: 'help', args };
  if (first === '--version' || first === '-v' || first === 'version') return { cmd: 'version', args };
  if (first === 'config') return { cmd: 'config', args: args.slice(1) };
  if (first === 'plugins') return { cmd: 'plugins', args: args.slice(1) };
  if (first === 'serve') return { cmd: 'serve', args: args.slice(1) };
  if (first === 'schedule') return { cmd: 'schedule', args: args.slice(1) };
  if (first === 'pipeline') return { cmd: 'pipeline', args: args.slice(1) };
  if (first === 'completion') return { cmd: 'completion', args: args.slice(1) };
  if (args.length === 0) return { cmd: 'interactive', args: [] };
  // `--socket <path>` (or `--socket=<path>`): the TUI attaches to a daemon at another
  // socket — a brain on another host reached through an ssh local forward — and never
  // raises or stops a local one. A word of the CLI only before the prompt: once a prompt
  // has begun, `--socket` is prompt text. A missing value, or a word after the value, is
  // a usage refusal, never a silent prompt.
  if (first === '--socket' || first.startsWith('--socket=')) {
    const inline = first.startsWith('--socket=');
    const value = inline ? args[0].slice('--socket='.length) : args[1];
    const words = inline ? 1 : 2;
    // A missing value, a blank one, another flag in the value's place (`--socket --help`),
    // or a word after the value is a usage refusal, never a silent prompt.
    if (value === undefined || value.trim() === '' || value.trim().startsWith('-') || args.length > words) return { cmd: 'usage', args };
    return { cmd: 'interactive', args: [], socket: value.trim() };
  }
  if (args[0] === '--allow-writes') return { cmd: 'prompt', args: args.slice(1), allowWrites: true };
  return { cmd: 'prompt', args };
}

// What `serve` does with the words after it: `--stop` stops the one daemon, `--restart`
// stops it and raises it detached, `-d`/`--detach` raises it detached, `--reload`
// re-reads the settings, nothing runs it in the foreground, and `--force` rides beside
// the two verbs that kill work — `--stop`/`--restart` — naming the price. That is a
// grammar, not a hole: at most one verb and at most the flag that belongs to it (either
// order), and every other shape — a bare `stop`, a misspelled flag, `--force` beside
// `--reload`/`-d` or alone, a third word — is a usage refusal, never a silent start.
// The usage refusal is where `--force`'s place is named (`printUsage` shows the verb
// list with the flag under the killers).
export type ServeArgs = { kind: 'serve' | 'stop' | 'restart' | 'reload' | 'detach'; force: boolean } | { kind: 'usage' };

export function parseServeArgs(args: string[]): ServeArgs {
  if (args.length === 0) return { kind: 'serve', force: false };
  if (args.length > 2) return { kind: 'usage' };
  let kind: 'serve' | 'stop' | 'restart' | 'reload' | 'detach' | null = null;
  let force = false;
  for (const word of args) {
    if (word === '--force') {
      if (force) return { kind: 'usage' };
      force = true;
      continue;
    }
    if (kind !== null) return { kind: 'usage' };
    switch (word) {
      case '--stop': kind = 'stop'; break;
      case '--restart': kind = 'restart'; break;
      case '-d':
      case '--detach': kind = 'detach'; break;
      case '--reload': kind = 'reload'; break;
      default: return { kind: 'usage' };
    }
  }
  // The verb the bare command is: `serve` (and nothing else) runs it in the foreground.
  kind ??= 'serve';
  // `--force` names what a kill ends, so it belongs only to the verbs that kill — beside
  // `serve`, `-d` or `--reload` it is refused, its place named in the usage text.
  if (force && kind !== 'stop' && kind !== 'restart') return { kind: 'usage' };
  return { kind, force };
}

// ─── completion subcommand ────────────────────────────────────────────────────
// `__complete <prior words…> <prefix>` answers the words that may come next after a
// command line, one per line — the shell's Tab hook (src/cli/completion-scripts.ts)
// calls it. It is read-only and offline and it exits 0 whatever it answers: a Tab
// press must never break the shell. `flow-assist completion <shell>` prints that
// hook's script.
export type CompleteDeps = {
  // The loaded config (its keys complete); the real one is read when none is given.
  config?: unknown;
  pluginNames?: () => Promise<readonly string[]> | readonly string[];
  scheduleIds?: () => readonly string[];
};

// The plugin names on disk that `plugins` would accept — what a Tab needs is the name
// list, never a plugin's code, and never a directory entry the loader refuses on sight.
export function localPluginNames(dirs: readonly string[] = [availableDir, enabledDir]): string[] {
  const names = new Set<string>();
  for (const dir of dirs) {
    try { for (const e of readdirSync(dir, { withFileTypes: true })) if ((e.isDirectory() || e.isSymbolicLink()) && isPluginName(e.name)) names.add(e.name); }
    catch { /* a directory that is not there lists nothing */ }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

// The schedule entries' ids, in file order; an unreadable file lists nothing.
function localScheduleIds(): string[] {
  try { return listEntries().map((s) => s.id); } catch { return []; }
}

export async function runComplete(args: string[], io: ConfigIo = consoleIo, deps: CompleteDeps = {}): Promise<void> {
  // Not one word on the line: there is nothing being completed.
  if (!args.length) return;
  const prefix = args[args.length - 1]!;
  const prior = args.slice(0, -1);
  // Each list is read only for the family that offers it: a Tab on `config` never
  // lists the plugin directories or the schedule entries, and one on `plugins` never
  // reads the config.
  const family = (prior[0] ?? '').toLowerCase();
  const data: CompletionData = {};
  if (family === 'config') data.config = deps.config ?? loadConfig();
  if (family === 'plugins') data.pluginNames = await (deps.pluginNames ? deps.pluginNames() : localPluginNames());
  if (family === 'schedule') data.scheduleIds = deps.scheduleIds ? deps.scheduleIds() : localScheduleIds();
  for (const word of completionCandidates(prior, prefix, data)) io.out(word);
}

export function runCompletionScript(args: string[], io: ConfigIo = consoleIo): void {
  const script = completionScript(args[0] ?? '');
  if (script === null) {
    io.err('usage: flow-assist completion zsh|bash|fish');
    process.exitCode = 2;
    return;
  }
  for (const line of script.replace(/\n$/, '').split('\n')) io.out(line);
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
    case 'complete':
      await runComplete(parsed.args, io);
      return;
    case 'completion':
      runCompletionScript(parsed.args, io);
      return;
    case 'usage':
      // A refusal is a failure: the usage text goes to stderr with exit 2, as the serve
      // flags' own refusal does. A retired `--daemon` is named with what replaced it, and
      // a malformed `--socket` says what it needs.
      if ((parsed.args[0] ?? '').toLowerCase().startsWith('--socket')) console.error('flow-assist: --socket needs one path:  flow-assist --socket <path>');
      printUsage(io.err, { daemonRetired: parsed.args.some((a) => a.toLowerCase() === '--daemon') });
      process.exitCode = 2;
      return;
    case 'config':
      await runConfig(parsed.args, config, repo);
      return;
    case 'plugins':
      await runPlugins(parsed.args, config, repo);
      return;
    case 'schedule':
      await runSchedule(parsed.args, config, io);
      return;
    case 'pipeline':
      await runPipeline(parsed.args, io);
      return;
    case 'prompt':
      if (!parsed.args.length) {
        console.error('flow-assist: --allow-writes needs a prompt after it:  flow-assist --allow-writes "your request"');
        process.exitCode = 1;
        return;
      }
      gateLlmConfig(config);
      // The endpoint's /models fills what the person left unset (model-discovery.ts) —
      // bounded and best-effort: a failed fetch logs one line and never stops the start.
      await discoverModelLimits(config.ai);
      process.exitCode = await runPrompt(parsed.args, config, repo, parsed.allowWrites ? { allowWrites: true } : {});
      return;
    case 'interactive': {
      // The machine's one brain: raised when it does not answer, attached as a client
      // when it does. A raise that cannot come up stops here — no local brain, no
      // half-started screen (runDaemonTui says the honest line and stops). A socket
      // named from outside (`--socket`, FLOW_ASSIST_SOCKET — the flag wins) is a daemon
      // this machine does not raise or stop: the TUI attaches there and nowhere else.
      gateLlmConfig(config);
      // The screen must draw now; the fill lands when the endpoint answers — the brain
      // it attaches to runs the catalog question itself (./assistant/model-discovery.ts).
      void discoverModelLimits(config.ai);
      const socket = resolveInteractiveSocket(parsed.socket, process.env.FLOW_ASSIST_SOCKET);
      const tui = (client: SocketBrainClient) => runInteractive(config, repo, client);
      if (socket) await runDaemonTuiAttached(socket, io, tui);
      else await runDaemonTui(hostStateDir(), io, tui);
      return;
    }
    case 'serve': {
      // The brain apart: one daemon per state dir, its socket beside the settings.
      // `--stop`, `--restart`, `--detach` and `--reload` are thin commands of their own
      // and need no LLM config; nothing after `serve` but the flags this build knows is a
      // refusal.
      const action = parseServeArgs(parsed.args);
      if (action.kind === 'stop') { await runServeStop(hostStateDir(), io, stopDaemon, { force: action.force }); return; }
      if (action.kind === 'restart') { await runServeRestart(hostStateDir(), io, stopDaemon, { force: action.force }); return; }
      if (action.kind === 'detach') { await runServeDetach(hostStateDir(), io); return; }
      if (action.kind === 'reload') {
        // The model's own shell cannot reload the person's settings: a reload approves
        // `ai.*`, and the model never approves it for the person.
        if (inModelShell()) {
          io.err('serve --reload: a model-run process cannot reload the person\'s settings');
          process.exitCode = 2;
          return;
        }
        await runServeReload(hostStateDir(), io);
        return;
      }
      // A refusal is a failure: the usage text goes to stderr with exit 2, while a daemon
      // that could not start exits 1 with its log.
      if (action.kind !== 'serve') { printUsage(io.err); process.exitCode = 2; return; }
      // Its config and the plugin repository are the ones this process just read.
      gateLlmConfig(config);
      await discoverModelLimits(config.ai);
      await serve(hostStateDir(), { config, repo });
      return;
    }
  }
}

// What this state dir's daemon says a kill would end (the `busy` read), or `null` when it
// cannot say: no daemon answering, or one from before the verb — its readable refusal is
// where the old-daemon grace rules, every new surface keeping its silence over such a one
// while the kill travels by pid and lock. Never a guess: only the daemon's own words turn
// a kill away.
export async function daemonWorkWords(
  stateDir: string,
  attach: (socket: string) => Promise<AttachOutcome> = attachDaemon,
): Promise<string[] | null> {
  const socket = daemonSocketPath(stateDir);
  if (!(await daemonAnswers(socket))) return null;
  const attached = await attach(socket);
  if (attached.kind !== 'up') return null;
  try {
    return await attached.client.busyWork();
  } finally {
    attached.client.closeConnection();
  }
}

// The seam shape both killers take beside their stop: the busy ask (`ask`) and `--force`.
export type KillOpts = { ask?: (dir: string) => Promise<string[] | null>; force?: boolean };

// The guard both killers lead with, and the report a forced kill answers with. The
// model's own shell refuses FIRST — before `--force`, before the busy ask: the killers are
// the person's (the offer is theirs to complete — the model is told to tell them), so a
// model-run stop hears the voice refusal whatever the daemon is doing, even when its own
// turn is what made the daemon busy.
//
// Then the busy ask runs — best effort, whatever the flags say: it is the gate's evidence
// and the report's words at once. Without `--force`, words of what a kill would end turn
// the kill away (exit 1 — a script hears «not stopped», never silence); `--force` turns
// that gate off and carries the same words to the caller as what the kill ended, to be
// said beside the stop line. `[]`/`null` (nothing running, or a daemon that cannot say —
// the old-daemon grace) is silence either way. `ok: false` means the guard refused and
// nothing may be signalled.
type KillGate = { ok: true; ended: string[] } | { ok: false };

async function killGate(stateDir: string, io: ConfigIo, verb: 'stop' | 'restart', opts: KillOpts): Promise<KillGate> {
  if (inModelShell()) {
    io.err(`serve --${verb}: a model-run process cannot ${verb} the person's daemon`);
    process.exitCode = 1;
    return { ok: false };
  }
  const words = (await (opts.ask ?? daemonWorkWords)(stateDir)) ?? [];
  if (opts.force) return { ok: true, ended: words };
  if (!words.length) return { ok: true, ended: [] };
  io.err(redactSecrets(`an answer is on its way — ${words.join('; ')}; Esc it first, or run \`serve --${verb} --force\``));
  process.exitCode = 1;
  return { ok: false };
}

// The words one stop outcome earns, said where it stands: a stop and nothing-to-stop are
// goal states (exit 0) and the kill came to an end, a daemon still holding its lock, or a
// stop that failed, is a failure (exit 1) and nothing may follow it. Shared by
// `serve --stop` and `serve --restart`, so one outcome has one line here; it answers with
// the kind it said, so only a stop that really happened reports what it ended.
function sayStop(io: ConfigIo, outcome: StopOutcome): StopOutcome['kind'] {
  switch (outcome.kind) {
    case 'stopped':
      io.out(`stopped (pid ${outcome.pid})`);
      return outcome.kind;
    case 'none':
      io.out('no daemon is running');
      return outcome.kind;
    case 'timeout':
      io.err('the daemon did not stop');
      process.exitCode = 1;
      return outcome.kind;
    case 'failed':
      io.err(redactSecrets(outcome.error));
      process.exitCode = 1;
      return outcome.kind;
  }
}

// What a kill ended, said beside the stop line: the daemon's own words of what it held —
// `workInFlight`'s, from the busy ask — one line. Only a stop that really happened has
// ended anything; an ask with no words, or a daemon that cannot say (the old-daemon
// grace), is the pid line alone.
function sayEnded(io: ConfigIo, ended: readonly string[]): void {
  if (ended.length) io.out(redactSecrets(ended.join('; ')));
}

// `serve --stop`'s lines, in the CLI family's words, after the guard lets it pass.
// `stopDaemon` catches its own throws and redacts them into `failed`; `stop` and `ask`
// are the seams a test drives the outcomes and the guard through.
export async function runServeStop(
  stateDir: string,
  io: ConfigIo = consoleIo,
  stop: (dir: string) => Promise<StopOutcome> = stopDaemon,
  opts: KillOpts = {},
): Promise<void> {
  const gate = await killGate(stateDir, io, 'stop', opts);
  if (!gate.ok) return;
  if (sayStop(io, await stop(stateDir)) === 'stopped') sayEnded(io, gate.ended);
}

// `serve --restart`'s deliverable: the one daemon ended and one raised in its place — the
// same two steps the person types today, run as one command. The guard comes first; a
// stop that did not come to an end raises nothing (the old daemon still holds the name),
// and its failure is the run's. Each step's own line is said as it lands, with what the
// kill ended between them. `stop`, `raise` and `ask` are the seams a test drives the
// steps through.
export async function runServeRestart(
  stateDir: string,
  io: ConfigIo = consoleIo,
  stop: (dir: string) => Promise<StopOutcome> = stopDaemon,
  opts: KillOpts & { raise?: (dir: string) => Promise<DetachOutcome> } = {},
): Promise<void> {
  const gate = await killGate(stateDir, io, 'restart', opts);
  if (!gate.ok) return;
  const kind = sayStop(io, await stop(stateDir));
  if (kind === 'stopped') sayEnded(io, gate.ended);
  if (kind !== 'stopped' && kind !== 'none') return;
  sayRaised(io, await (opts.raise ?? startDetachedDaemon)(stateDir));
}

// The one line a daemon that did not come up is said with, by `serve --detach` and the
// entry's raise: it names the log the child's own words are in and never quotes them, as
// the log can carry a secret. Not coming up is a failure, so the exit is 1.
function daemonNotUp(io: ConfigIo, log: string): void {
  io.err(redactSecrets(`the daemon did not come up — see ${log}`));
  process.exitCode = 1;
}

// The words one raise outcome earns, shared by `serve --detach`, `serve --restart` and
// the entry: a raised daemon and one already running are both goal states (exit 0) on
// stdout; a raise that did not come up is a failure (exit 1).
function sayRaised(io: ConfigIo, outcome: DetachOutcome): void {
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

// `serve --detach`'s lines, in the CLI family's words. `raise` is the seam a test drives
// the outcomes through.
export async function runServeDetach(
  stateDir: string,
  io: ConfigIo = consoleIo,
  raise: (dir: string) => Promise<DetachOutcome> = startDetachedDaemon,
): Promise<void> {
  sayRaised(io, await raise(stateDir));
}

// `serve --reload`'s deliverable: the daemon's own answer to the reload verb, or why it
// was not reached. A daemon of another wire (or one without the flip's verbs) is the
// same meeting the TUI has: the CLI names `flow-assist serve --stop` and stops there.
export type ReloadRun =
  | { kind: 'none' }
  | { kind: 'done'; outcome: ReloadOutcome }
  | { kind: 'refused'; error: string }
  | { kind: 'failed'; error: string };

// The default reload: the one daemon that answers this state dir's socket is asked on the
// wire (`reload`), and the client is closed whatever it answered. Nothing is started and
// nothing is stopped — a daemon with live turns keeps them.
export async function reloadDaemon(stateDir: string, attach: (socket: string) => Promise<AttachOutcome> = attachDaemon): Promise<ReloadRun> {
  const socket = daemonSocketPath(stateDir);
  if (!(await daemonAnswers(socket))) return { kind: 'none' };
  const attached = await attach(socket);
  if (attached.kind === 'refused') return { kind: 'refused', error: 'flow-assist serve --stop' };
  if (attached.kind === 'failed') return { kind: 'failed', error: attached.error };
  try {
    return { kind: 'done', outcome: await attached.client.reload() };
  } finally {
    attached.client.closeConnection();
  }
}

// `serve --reload`'s lines, in the CLI's own words: what the daemon applied live, then
// every setting it cannot apply without a new process, with the command that restarts
// it. A daemon that answers with a refusal is a failure (exit 1); a reload with nothing
// changed is the goal state (exit 0).
export async function runServeReload(
  stateDir: string,
  io: ConfigIo = consoleIo,
  reload: (dir: string) => Promise<ReloadRun> = reloadDaemon,
): Promise<void> {
  const run = await reload(stateDir);
  switch (run.kind) {
    case 'none':
      io.err('no daemon is running — flow-assist serve raises it');
      process.exitCode = 1;
      return;
    case 'refused':
      io.err(run.error);
      process.exitCode = 1;
      return;
    case 'failed':
      io.err(redactSecrets(run.error));
      process.exitCode = 1;
      return;
    case 'done': {
      const outcome = run.outcome;
      if ('refused' in outcome) {
        io.err(redactSecrets(outcome.refused));
        process.exitCode = 1;
        return;
      }
      if (!outcome.applied.length && !outcome.needsRestart.length) { io.out('nothing changed'); return; }
      for (const key of outcome.applied) io.out(`applied ${key}`);
      for (const key of outcome.needsRestart) io.out(`needs a restart — flow-assist serve --stop, then flow-assist serve: ${key}`);
      return;
    }
  }
}

// Which socket the TUI attaches to instead of raising the local daemon: the flag wins
// over the environment (`FLOW_ASSIST_SOCKET`); an empty or blank one is absent.
export function resolveInteractiveSocket(flag: string | undefined, env: string | undefined): string | undefined {
  const picked = flag !== undefined ? flag : env;
  const trimmed = (picked ?? '').trim();
  return trimmed === '' ? undefined : trimmed;
}

// `flow-assist` alone: the machine's one brain is raised (or found already up) FIRST,
// then the TUI attaches to it as a client — `'started'` and `'running'` are the same
// happy path, so nothing is said before the screen takes over. A raise that did not come
// up stops here: the honest line names the log (never quoting it, as it can carry a
// secret), the exit is 1, and no TUI starts on a brain of its own. A local daemon of
// another wire — or one that does not carry the flip's verbs — is met with the CLI's one
// line naming `flow-assist serve --stop`; the daemon itself is never stopped or killed
// here, it may have live turns and other clients. `io` is where the lines go, `tui` is
// the interactive entry (handed the attached client), `raise` and `attach` are the
// seams a test drives the outcomes through.
export async function runDaemonTui(
  stateDir: string,
  io: ConfigIo = consoleIo,
  tui: (client: SocketBrainClient) => Promise<void>,
  raise: (dir: string) => Promise<DetachOutcome> = startDetachedDaemon,
  attach: (socket: string) => Promise<AttachOutcome> = attachDaemon,
): Promise<void> {
  const outcome = await raise(stateDir);
  if (outcome.kind === 'failed') return daemonNotUp(io, outcome.log);
  return attachAndRun(outcome.socket, io, tui, attach, false);
}

// The TUI on a daemon at a socket named from outside (`--socket`, FLOW_ASSIST_SOCKET):
// a brain another machine or another container holds, reached through an ssh local
// forward. Nothing is raised and nothing is stopped here — a daemon that does not answer
// is the tunnel's or the remote host's business, and a daemon of another wire is not
// this machine's to end.
export async function runDaemonTuiAttached(
  socket: string,
  io: ConfigIo = consoleIo,
  tui: (client: SocketBrainClient) => Promise<void>,
  attach: (socket: string) => Promise<AttachOutcome> = attachDaemon,
): Promise<void> {
  return attachAndRun(socket, io, tui, attach, true);
}

async function attachAndRun(
  socket: string,
  io: ConfigIo,
  tui: (client: SocketBrainClient) => Promise<void>,
  attach: (socket: string) => Promise<AttachOutcome>,
  remote: boolean,
): Promise<void> {
  const attached = await attach(socket);
  switch (attached.kind) {
    case 'up':
      await tui(attached.client);
      return;
    case 'refused':
      // A local refusal is VERBATIM: the one command that ends a daemon of another wire.
      // The CLI says the line and exits; it never stops the daemon itself. A remote one
      // is not this machine's to stop — the socket is named instead.
      io.err(remote ? `flow-assist: the daemon at ${socket} speaks another wire — this build cannot attach to it` : 'flow-assist serve --stop');
      process.exitCode = 1;
      return;
    case 'failed':
      io.err(redactSecrets(attached.error));
      process.exitCode = 1;
      return;
  }
}

// ─── config subcommand ────────────────────────────────────────────────────────
// `io` is where the lines go — the console, or a test's own lists.
// What `config set`/`unset` says when the model's command ran it (src/config/load.ts).
const MODEL_SHELL_NOTE = 'config: saved to config.local.json, but it waits for the person\'s yes in flow-assist — a command the assistant runs cannot accept a setting';

type ConfigIo = { out: (line: string) => void; err: (line: string) => void };
const consoleIo: ConfigIo = { out: (l) => console.log(l), err: (l) => console.error(l) };
export type ConfigDeps = { enabledDir?: string; trust?: TrustOptions };

export async function runConfig(args: string[], config: Record<string, unknown>, repo?: PluginRepo, io: ConfigIo = consoleIo, deps: ConfigDeps = {}): Promise<void> {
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
    // A plugin's key is validated by the plugin's own schema — read as metadata, so
    // setting a key never starts the plugin (only for such a key: everything else needs
    // none of them).
    const schemas = key.startsWith('plugins.') && repo ? await readPluginSchemas({ config, repo, enabledDir: deps.enabledDir ?? enabledDir, trust: deps.trust }) : undefined;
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
    // The listing is one home with the daemon's own (`src/loader/plugin-words.ts`): the
    // rows are the loader's truths. Read only: listing never runs the first start or
    // forgets anything.
    const { lines } = await pluginListing({ repo, enabledDir: deps.enabledDir });
    for (const line of lines) io.out(line);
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
    if (res.ok) io.out(pluginTrustNote(name, res.target, res.was));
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
    io.out(res.ok ? pluginRemoveNote(name) : res.error ?? '');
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

// ─── schedule subcommand ─────────────────────────────────────────────────────
// The entries are the person's own file in the host state, and the daemon reads them
// before every tick; the person's CLI writes them directly. `add` is the person's act and
// records trust in the agent file its pipeline names — a model-run process cannot (the
// trust write refuses, and the add names it). `history` prints the same runs ledger the
// daemon appends to, newest first.
export type ScheduleCliDeps = {
  host?: ScheduleEnv;
  // The entries read `add` echoes back; a test hands one that fails to pin the refusal.
  list?: () => ScheduleEntryRow[];
  // The brain client the pause/resume levers cross when a daemon answers; a test hands its
  // own to watch the verb it spoke.
  client?: Pick<SocketBrainClient, 'schedulePause' | 'scheduleResume'>;
  attach?: (socket: string) => Promise<AttachOutcome>;
};

// The value a flag took, or the refusal naming the flag and the word it met: a value that
// starts with `-` is another flag, never a path or a value.
function flagValue(flag: string, value: string | undefined): string | { refused: string } {
  if (value === undefined) return { refused: `${flag}: a value is required` };
  if (value.startsWith('-')) return { refused: `${flag}: a value is required, not another flag (met "${value}")` };
  return value;
}

// The flags after the positional words: `add` takes `-p/--project`, `--tz`, `--arg`,
// `--id`, `--dry-run`, `--no-catch-up` and the two kind flags `--at` / `--every`;
// `pipeline run` takes `-p/--project` and `--param`. Any other flag is a usage refusal,
// never a quietly ignored word. The names a file declares are checked by the launch and
// the schedule's own add — the command line only carries what it was told.
type ScheduleFlagResult = {
  positional: string[];
  project?: string;
  tz?: string;
  args?: Record<string, string>;
  params?: Record<string, string>;
  at?: string;
  every?: string;
  id?: string;
  dryRun?: true;
  noCatchUp?: true;
} | { refused: string };

function scheduleFlags(args: readonly string[], opts: { mode?: 'schedule' | 'pipeline' } = {}): ScheduleFlagResult {
  const pipelineMode = opts.mode === 'pipeline';
  const positional: string[] = [];
  let project: string | undefined;
  let tz: string | undefined;
  let at: string | undefined;
  let every: string | undefined;
  let id: string | undefined;
  let argsValues: Record<string, string> | undefined;
  let params: Record<string, string> | undefined;
  let dryRun = false;
  let noCatchUp = false;
  const pair = (flag: string, value: string): { name: string; text: string } | { refused: string } => {
    const what = flag === '--arg' ? 'an argument' : 'a parameter';
    const eq = value.indexOf('=');
    if (eq <= 0) return { refused: `${flag}: write ${what} as <name>=<value> (met "${value}")` };
    const name = value.slice(0, eq).trim();
    if (!name) return { refused: `${flag}: ${what} needs a name (met "${value}")` };
    return { name, text: value.slice(eq + 1) };
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '-p' || arg === '--project') {
      const value = flagValue('-p/--project', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      project = value;
    } else if (arg === '--tz' && !pipelineMode) {
      const value = flagValue('--tz', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      tz = value;
    } else if (arg === '--arg' && !pipelineMode) {
      const value = flagValue('--arg', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      const parsed = pair('--arg', value);
      if ('refused' in parsed) return parsed;
      argsValues = { ...(argsValues ?? {}), [parsed.name]: parsed.text };
    } else if (arg === '--param' && pipelineMode) {
      const value = flagValue('--param', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      const parsed = pair('--param', value);
      if ('refused' in parsed) return parsed;
      params = { ...(params ?? {}), [parsed.name]: parsed.text };
    } else if (arg === '--at' && !pipelineMode) {
      const value = flagValue('--at', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      at = value;
    } else if (arg === '--every' && !pipelineMode) {
      const value = flagValue('--every', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      every = value;
    } else if (arg === '--id' && !pipelineMode) {
      const value = flagValue('--id', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      id = value;
    } else if (arg === '--dry-run' && !pipelineMode) {
      dryRun = true;
    } else if (arg === '--no-catch-up' && !pipelineMode) {
      noCatchUp = true;
    } else if (arg.startsWith('-')) {
      return { refused: `unknown flag "${arg}"` };
    } else {
      positional.push(arg);
    }
  }
  return {
    positional,
    ...(project !== undefined ? { project } : {}),
    ...(tz !== undefined ? { tz } : {}),
    ...(argsValues !== undefined ? { args: argsValues } : {}),
    ...(params !== undefined ? { params } : {}),
    ...(at !== undefined ? { at } : {}),
    ...(every !== undefined ? { every } : {}),
    ...(id !== undefined ? { id } : {}),
    ...(dryRun ? { dryRun: true as const } : {}),
    ...(noCatchUp ? { noCatchUp: true as const } : {}),
  };
}

export async function runSchedule(args: string[], config: Record<string, unknown>, io: ConfigIo = consoleIo, deps: ScheduleCliDeps = {}): Promise<void> {
  const sub = (args[0] ?? '').toLowerCase();
  const rest = args.slice(1);
  const host = deps.host ?? { config: () => config };

  if (sub === 'add') {
    const parsed = scheduleFlags(rest);
    if (!parsed || 'refused' in parsed) {
      if (parsed && 'refused' in parsed) io.err(redactSecrets(parsed.refused));
      printUsage(io.err);
      process.exitCode = 2;
      return;
    }
    const byKind = parsed.at !== undefined || parsed.every !== undefined;
    if (parsed.positional.length !== (byKind ? 1 : 2)) { printUsage(io.err); process.exitCode = 2; return; }
    const pipeline = byKind ? parsed.positional[0]! : parsed.positional[1]!;
    const cron = byKind ? undefined : parsed.positional[0]!;
    // The machine's own zone unless the person names one: a cron line or a bare wall time
    // reads the wall the person lives on, not UTC.
    let timezone = parsed.tz;
    if (timezone === undefined && (cron !== undefined || (parsed.at !== undefined && AT_WALL.test(parsed.at.trim())))) {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    }
    const spec: ScheduleSpec = {
      ...(parsed.id !== undefined ? { id: parsed.id } : {}),
      pipeline,
      ...(cron !== undefined ? { cron } : {}),
      ...(parsed.at !== undefined ? { at: parsed.at } : {}),
      ...(parsed.every !== undefined ? { every: parsed.every } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      ...(parsed.project !== undefined ? { project: parsed.project } : {}),
      ...(parsed.args !== undefined ? { args: parsed.args } : {}),
      ...(parsed.noCatchUp ? {} : { catchUp: 'once' as const }),
      ...(parsed.dryRun ? { dryRun: true as const } : {}),
      enabled: true,
    };
    const added = scheduleAdd(host, spec);
    if ('refused' in added) {
      io.err(redactSecrets(added.refused));
      process.exitCode = 1;
      return;
    }
    // The add wrote the entry; a read-back that fails is said by name, never as `next at
    // never` — the entry is in the person's file, and the daemon plans its first instant.
    let row: ScheduleEntryRow | undefined;
    try { row = (deps.list ?? (() => listEntries({ config })))().find((s) => s.id === added.id); }
    catch (e) {
      io.out(redactSecrets(`schedule ${added.id} added — the next instant is unknown: the schedule file could not be read back (${e instanceof Error ? e.message : String(e)})`));
      return;
    }
    const next = row?.nextAt;
    io.out(redactSecrets(`schedule ${added.id} added${next ? ` — next at ${next}` : ''}`));
    return;
  }

  if (sub === 'remove') {
    if (rest.length !== 1) { printUsage(io.err); process.exitCode = 2; return; }
    const removed = scheduleRemove(rest[0]!);
    if ('refused' in removed) {
      io.err(redactSecrets(removed.refused));
      process.exitCode = 1;
      return;
    }
    io.out(`schedule ${rest[0]} removed`);
    return;
  }

  if (sub === 'list' || sub === 'ls') {
    if (rest.length) { printUsage(io.err); process.exitCode = 2; return; }
    let rows: ScheduleEntryRow[];
    try { rows = listEntries({ config }); } catch (e) {
      io.err(redactSecrets(e instanceof Error ? e.message : String(e)));
      process.exitCode = 1;
      return;
    }
    if (!rows.length) { io.out('no schedules'); return; }
    io.out('id  kind  pipeline  next  off-by');
    for (const row of rows) {
      const kind = row.cron !== undefined ? row.cron : row.at !== undefined ? `at ${row.at}` : row.every !== undefined ? `every ${row.every}` : 'no kind';
      const next = row.spent ? 'spent' : row.nextAt ?? 'not planned';
      const parts = [row.id, kind, row.pipeline, next, row.off ?? ''];
      if (row.broken !== undefined) parts.push(`broken: ${row.broken}`);
      io.out(redactSecrets(parts.filter((part) => part !== '').join('  ')));
    }
    return;
  }

  if (sub === 'pause' || sub === 'resume') {
    if (rest.length !== 1) { printUsage(io.err); process.exitCode = 2; return; }
    const verb = sub;
    const rawId = rest[0]!;
    let lever: Pick<SocketBrainClient, 'schedulePause' | 'scheduleResume'>;
    let close = (): void => {};
    if (deps.client !== undefined) {
      lever = deps.client;
    } else {
      const socket = daemonSocketPath(hostStateDir());
      if (await daemonAnswers(socket)) {
        const attached = await (deps.attach ?? attachDaemon)(socket);
        // A daemon that answers the socket but fails the handshake is a wire this build
        // cannot speak to: its refusal stands, and the lever does not fall through to a
        // local write a running daemon's live config would never see.
        if (attached.kind !== 'up') {
          if (attached.kind === 'refused') {
            io.err(attached.reason === 'wire'
              ? `flow-assist: the daemon at ${socket} speaks another wire — this build cannot attach to it`
              : 'flow-assist serve --stop');
          } else io.err(redactSecrets(attached.error));
          process.exitCode = 1;
          return;
        }
        lever = attached.client;
        close = () => attached.client.closeConnection();
      } else {
        // No daemon answers: the lever lands in the person's settings file for the next
        // start, through the same writer the daemon's own verb uses.
        lever = {
          schedulePause: async (id) => schedulePauseLocal(config, id),
          scheduleResume: async (id) => scheduleResumeLocal(config, id),
        };
      }
    }
    try {
      const outcome: WriteOutcome = verb === 'pause' ? await lever.schedulePause(rawId) : await lever.scheduleResume(rawId);
      if ('refused' in outcome) {
        io.err(redactSecrets(outcome.refused));
        process.exitCode = 1;
        return;
      }
      io.out(`schedule ${rawId.trim()} ${verb === 'pause' ? 'paused' : 'resumed'}`);
    } finally {
      close();
    }
    return;
  }

  if (sub === 'history') {
    if (rest.length !== 1) { printUsage(io.err); process.exitCode = 2; return; }
    const lines = scheduleHistoryLines(rest[0]!);
    if (!lines.length) { io.out(`no runs for ${rest[0]}`); return; }
    // The formatter already redacts each row's summary; the choke point stands at the
    // line's source, so nothing needs a second pass here.
    for (const line of lines) io.out(line);
    return;
  }

  printUsage(io.err);
  process.exitCode = 2;
}

// ─── pipeline subcommand ─────────────────────────────────────────────────────
// The person's manual door: a run as the person, on the machine's one brain. The CLI runs
// in the person's OWN process, so the model-shell marker is read HERE — over the socket the
// daemon's env is what `inModelShell()` sees inside the brain, and a launch the model's
// command started would otherwise read as the person's. `source: { kind: 'person' }` stays
// a CLAIM on the wire, as every origin is; this check is the accident guard, not a proof.
export interface PipelineCliDeps {
  raise?: (dir: string) => Promise<DetachOutcome>;
  attach?: (socket: string) => Promise<AttachOutcome>;
  cwd?: () => string;
  uuid?: () => string;
}

export async function runPipeline(args: string[], io: ConfigIo = consoleIo, deps: PipelineCliDeps = {}): Promise<void> {
  const sub = (args[0] ?? '').toLowerCase();
  if (sub !== 'run') { printUsage(io.err); process.exitCode = 2; return; }
  const parsed = scheduleFlags(args.slice(1), { mode: 'pipeline' });
  if (!parsed || 'refused' in parsed) {
    if (parsed && 'refused' in parsed) io.err(redactSecrets(parsed.refused));
    printUsage(io.err);
    process.exitCode = 2;
    return;
  }
  if (parsed.positional.length !== 1) {
    printUsage(io.err);
    process.exitCode = 2;
    return;
  }
  if (inModelShell()) {
    io.err('pipeline run: a model-run process cannot start a run as the person — the person runs it at their own terminal');
    process.exitCode = 2;
    return;
  }
  const agentFile = parsed.positional[0]!;
  const project = parsed.project ?? (deps.cwd ?? (() => process.cwd()))();
  const raise = deps.raise ?? startDetachedDaemon;
  const attach = deps.attach ?? attachDaemon;
  const raised = await raise(hostStateDir());
  if (raised.kind === 'failed') return daemonNotUp(io, raised.log);
  const attached = await attach(raised.socket);
  if (attached.kind === 'refused') { io.err('flow-assist serve --stop'); process.exitCode = 1; return; }
  if (attached.kind === 'failed') { io.err(redactSecrets(attached.error)); process.exitCode = 1; return; }
  const spec: PipelineLaunchSpec = {
    agentFile,
    project,
    // Every person's launch is its own work: a fresh key, never the same work twice.
    dedupeKey: `person:${(deps.uuid ?? (() => randomUUID()))()}`,
    source: { kind: 'person' },
    ...(parsed.params !== undefined ? { params: parsed.params } : {}),
  };
  try {
    const launched = await attached.client.pipelineLaunch(spec);
    if ('refused' in launched) {
      io.err(redactSecrets(launched.refused));
      process.exitCode = 1;
      return;
    }
    io.out(redactSecrets(`pipeline run: started in session ${launched.sessionId}`));
  } finally {
    attached.client.closeConnection();
  }
}

// ─── LLM config gate ──────────────────────────────────────────────────────────
// Hard gate for LLM-facing subcommands (interactive TUI, one-shot prompt, serve): if
// the config is invalid or the default provider is not fully configured, print every
// refusal line and refuse to start (exit 1). A soft warning alone would let the TUI
// boot, render, and only fail mid-chat — the user prefers to fail fast at startup.
// `config` and `plugins` subcommands do NOT need the LLM, so they are never gated here.
function gateLlmConfig(config: Record<string, unknown>): void {
  const warnings = configWarnings(config);
  if (!warnings.length) return;
  for (const w of warnings) console.error(w);
  console.error('config: refusing to start — set the config above, then retry.');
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

async function runInteractive(config: Record<string, unknown>, repo: PluginRepo, client: SocketBrainClient): Promise<void> {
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
  const plugins = await loadPlugins({ config, repo, renders, enabledDir, notes: loadNotes, late, untrusted, trustNotes, skipped, role: 'client' });
  // What the `:plugins` panel needs to enable, restart and trust a plugin while the app
  // runs (src/runtime/plugins-panel.ts): the same dirs, and the loader's own way to load
  // one — its trust checked first, and loaded from where it was trusted. A brain-only
  // plugin is the daemon's: the panel says so instead of importing it here.
  const site = { repo, enabledDir, skipped, untrusted, load: (name: string) => loadTrustedPlugin(name, { config, enabledDir, renders, log: (line) => late.note(line), role: 'client' }) };
  // The app opens the plugins' screens (`ui_open`); the one-shot prompt has none.
  const registry = assembleToolRegistry({ plugins, config, repo: repo as unknown as RepoShape, screens: true });
  // The backend holds the console while it owns the screen; with `onConsole` set every
  // line goes to the log (`L`) at once and nothing is printed again at exit.
  const consoleLog = consoleBridge();
  const backend = new TtyBackend(process.stdout, process.stdin, { mouse: mouseOption(config), onConsole: consoleLog.onConsole });

  let handle: { unmount(): void } | undefined;
  // Guards against a second call landing while the first is still waiting on remote
  // plugins to stop — the exit path runs once.
  let exiting = false;
  const onExit = () => {
    if (exiting) return;
    exiting = true;
    // The brain is another process: this client only lets go of its socket. Its live
    // turns and its sessions stay where they are (a client merely detaches).
    try { client.closeConnection(); } catch { /* a closed connection is already gone */ }
    // Whatever exit hooks this process registered run first, while nothing is awaited —
    // a remote plugin's transport, a timer of the client's own. This process holds no
    // conversation: the brain keeps them, and a client that leaves only detaches.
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
  // The screen is a CLIENT of the brain raised (or found) before it: every screen read
  // and every write speaks through this one socket client, and no local brain exists in
  // this process. The client's handshake re-asks what a reopened view needs, and
  // `attach` is the read a reclaim makes.
  const pluginsNote = await missingPluginsNote(repo);
  handle = await renderApp(backend, { plugins, config, renders: {}, tools: registry, onExit, pluginsNote: pluginsNote ?? undefined, loadNotes, consoleLog, late, untrusted, trustNotes: [...trustNotes, ...memoryRecordNotes()], site, brainClient: () => client, settingsOwner: 'client' });
}

// ─── help text ────────────────────────────────────────────────────────────────
// One line for the entry the person uses (`flow-assist` alone raises the machine's one
// brain and attaches to it), then the brain's own subcommands. `daemonRetired` is the
// refusal's one line: `--daemon` is gone and this is what replaced it.
function printUsage(out: (line: string) => void = consoleIo.out, opts: { daemonRetired?: boolean } = {}): void {
  out(
    [
      'flow-assist',
      ...(opts.daemonRetired ? ['--daemon is gone: flow-assist alone raises the daemon and attaches to it'] : []),
      '',
      'Usage:',
      '  flow-assist                       Start the TUI on the machine\'s one brain,',
      '                                    raising the daemon when it is not up',
      '  flow-assist --socket <path>        Attach the TUI to a daemon at another socket',
      '                                    (FLOW_ASSIST_SOCKET when the flag is absent);',
      '                                    never raises or stops a local daemon',
      '  flow-assist serve [--stop|--restart|--reload|-d] [--force]',
      '                                    Run the session brain as a daemon; --stop',
      '                                    (stop it), --restart (stop, then raise),',
      '                                    --detach (-d), --reload (ai.* applies live,',
      '                                    the rest waits for a restart). --force rides',
      '                                    --stop/--restart and ends what the daemon',
      '                                    holds — nothing else takes it',
      '  flow-assist config <cmd> ...      get|set|unset|help — one key at a time',
      '  flow-assist plugins <cmd> ...     ls|install|trust|remove|update',
      '  flow-assist schedule <cmd> ...    add|remove|list|history|pause|resume — one entry',
      '                                    per pipeline; add <line> <pipeline> or --at',
      '                                    <instant> / --every <n><unit>; --arg <name>=<value>,',
      '                                    --id <slug>, -p/--project <path>, --tz <zone>,',
      '                                    --dry-run, --no-catch-up; add records trust in',
      '                                    the pipeline\'s agent file',
      '  flow-assist pipeline run <file>   Start a run as the person; -p <project>',
      '                                    --param <name>=<value> fills its parameters',
      '  flow-assist completion <zsh|bash|fish>',
      '                                    Print the shell completion script',
      '                                    (eval "$(flow-assist completion zsh)")',
      '  flow-assist <prompt>              One shot, no session; declines every write',
      '                                    unless --allow-writes, each said on stderr',
      '  flow-assist --help | --version',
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
      'Example keys: ai.maxTokens, ai.providers.default.baseUrl, cache.enabled, debug.logTools, memory.file',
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
