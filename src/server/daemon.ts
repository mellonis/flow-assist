// `flow-assist serve`: the session brain as a daemon (plan: the brain apart, wagon 1).
// One brain, one process: the registry every conversation is made through, the mirror a
// menu-bar watcher reads, and the session locks — held here, never by a client. The door
// is a unix socket in the host state dir (`flow-assist.sock`, 0600), speaking the shapes
// of `./protocol.ts` as JSON lines: a request per verb, a reply to each, and the read
// side pushed as it moves. A connection's first frame states the wire's dialect
// (`WIRE_V`); another one is refused by name and the connection ends behind the line.
//
// One daemon per state dir. A second `serve` finds the lock beside the socket and
// refuses to start (`<socket>.lock`, the session lock's stale-takeover rules —
// src/assistant/sessions.ts); the process that holds it is the one the sessions belong
// to. The daemon's brain asks (canAsk: true): a y/n parks in the conversation and is
// answered by whichever client holds the ask, and one with nobody attached simply waits.
//
// One way out: a termination signal (SIGTERM, SIGHUP, SIGINT) runs the brain's ordered
// shutdown once — jobs killed, sessions saved and unlocked, journals closed, runs aborted
// with their stop key, the mirror stopped last — and the process then ends by that signal
// (src/assistant/brain.ts). A connection closing is a client leaving, never the work
// ending — except a `!!` window it owned: that run is released after a bounded grace, so
// a terminal that dies without a word cannot hold its session busy and locked forever.
//
// The daemon runs the host's whole tool world (the plugins the install enables), and its
// services carry the toast channels into the wire: what the host would show a person the
// daemon sends a client, redacted at the boundary — a socket leaves this process.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { LineSplitter } from '@flow-assist/remote';
import { WIRE_V } from '@flow-assist/wire';
import { applyConfigChange, checkConfigFiles, declineConfigChange, guardConfigFiles, hostStateDir, loadConfig } from '../config/load.js';
import { createBrain } from '../assistant/brain.js';
import type { Conversation } from '../assistant/conversation.js';
import { WRITE_ORIGINS } from '../assistant/conversation-types.js';
import { acquireLock, defaultPidAlive, lockPath, makeLockToken, readLock, releaseLock, sessionsDir } from '../assistant/sessions.js';
import { redactDeep, redactSecrets } from '../assistant/secrets.js';
import { installMemoryTelemetry } from '../assistant/memory-telemetry.js';
import { usageReply } from '../assistant/usage-command.js';
import { collectContext, type ContextItem } from '../assistant/screen-context.js';
import type { AskQuestion, AskState } from '../assistant/ask.js';
import { AUTO_CYCLE, type AutoMode } from '../assistant/auto.js';
import type { ResolvedScope } from '../assistant/scope-resolve.js';
import { DROP_PARTS } from '../assistant/scope-file.js';
import type { PreloadedSkill } from '../assistant/agent-skills.js';
import { LocalBrainClient, servicesForBrain } from './local.js';
import { agentPluginsOf } from '../assistant/agent-plugins.js';
import { pluginSkillsOf } from '../assistant/plugin-skills.js';
import { setupBrainPlugins } from './brain-plugins.js';
import { canRunPipeline, runPipeline, type PipelineCaller } from '../assistant/pipeline-door.js';
import { fireTrigger, TRIGGER_PIPELINE_DISABLED, TRIGGER_RULE_REFUSED } from '../assistant/trigger-engine.js';
import { migrateSchedulesRegistry, registryMigrationDue } from '../assistant/schedule-migrate.js';
import { daemonAnswers, INTERACTIVE_LEAVE_GRACE_MS } from './client.js';
import { createServices, type StampedPluginEvent } from '../runtime/services.js';
import { BUILTIN_PLUGINS, createRemoteScreens, type ScreenResult } from '../runtime/screens.js';
import { createScreenBroker, skippedCoach, type DaemonSkips } from './screen-broker.js';
import { binaryChangedSince, buildLoadReport } from './load-report.js';
import { createSnapshotPush } from './snapshot-push.js';
import { busyFacts, workInFlight } from './busy-work.js';
import { buildKeys } from '../loader/registry.js';
import { workOwner } from '../runtime/background-work.js';
import { loadPlugins } from '../loader/build.js';
import { assembleToolRegistry, pluginConfigs } from '../loader/tools.js';
import { createPluginRepo, type PluginRepo } from '../loader/repo.js';
import { fetchPluginFromRegistry } from '../loader/registry-download.js';
import { projectRoot, availableDir, enabledDir } from '../install.js';
import { renderChatModal, renderHelp, renderLogModal, renderReminder } from '../views/modals.js';
import type { AnswerOutcome, BrainEvent, CdTarget, InteractiveRecord, NewSessionCarry, PipelineFact, PipelineLaunchSpec, PipelineLiveRow, PipelineRunOptions, PipelineSource, PipelineTriggerSpec, RunRow, ScheduleSpec, ScreenItem, ScreenOpenedResult, SkillLoadOutcome, SkillSend, StartChildSpec, WirePush, WireReply, WireRequest, WriteOrigin } from './protocol.js';

// The built-in modal renderers, as `main` hands them to the loader: a plugin whose shape
// draws a view reads them, and a daemon loads plugins the same way the TUI does.
const renders = { chat: renderChatModal, help: renderHelp, log: renderLogModal, reminder: renderReminder };

// Bun's unix-socket API — the two calls this file needs; its full type definitions are
// not part of the typecheck (the same convention as `packages/remote/src/serve.ts`).
interface WireSocket { data: PeerState | undefined; write(chunk: Uint8Array): number; end(): void }
interface PeerState { feed(d: Uint8Array): void; flush(): void; leave(): void }
declare const Bun: {
  listen(opts: {
    unix: string;
    socket: {
      open(socket: WireSocket): void;
      data(socket: WireSocket, data: Uint8Array): void;
      close(socket: WireSocket): void;
      error(socket: WireSocket, error: Error): void;
      drain(socket: WireSocket): void;
    };
  }): { stop(force?: boolean): void };
};

export const DAEMON_SOCKET = 'flow-assist.sock';
// The daemon's own words when it is raised detached: a file in the state dir, appended to
// across raises and never truncated by the parent that spawned it.
export const DAEMON_SERVE_LOG = 'flow-assist.serve.log';

// How long the daemon's exit gives a run it aborted to write its closing journal lines.
// The wait is polled because unwinding is not always a microtask: a model request's is,
// but a turn inside a command writes its `call` line and its `end` line only once the
// child is reaped, and a child that outlives the process-group kill holds the output pipe
// until `runShell`'s close grace expires. It is bounded, so a run that cannot unwind never
// holds the exit.
const SETTLE_POLL_MS = 25;
const SETTLE_MAX_MS = 1_000;

// How often the daemon asks the schedule registry whether a slot came due. It is the
// machine's own tick, not a config key: a minute-aligned cron line is found inside the
// first interval after it, and a slept window is covered on the start's first tick.
const SCHEDULE_TICK_MS = 30_000;

// How many bytes of undelivered pushes one peer may have queued before its snapshot
// pushes are dropped rather than queued: past this the peer has stopped reading (a client
// pinned on a big heap), and keeping a whole copy of the read side for it on every
// movement is what turns one slow client into a daemon that eats the machine. One fresh
// frame goes out when the queue drains. Events and replies are always queued: a snapshot
// is the whole state rebuilt from nothing, so the next one stands for every one dropped.
export const PEER_QUEUE_MAX_BYTES = 8 * 1024 * 1024;

// Where the daemon listens: the host state dir's own file, resolved on every call (under
// `bun test` a temp dir of the process, never the person's).
export const daemonSocketPath = (stateDir: string = hostStateDir()): string => path.join(stateDir, DAEMON_SOCKET);

export interface ServeDeps {
  // The config and the plugin repository `main` already read; a standalone call reads its
  // own (a test that drives `serve` directly).
  config?: Record<string, unknown>;
  repo?: PluginRepo;
  // The enabled plugins this daemon loads; the host's own when absent. A test that drives
  // `serve` over a plugin of its own names its directory here.
  enabledDir?: string;
}

// A client as the daemon writes to it: the connection's line queue, and what of the read
// side it asked for (`subscribe`, `events`). `send` is a push and is dropped once the
// daemon is stopping; `reply` answers a request the client waits on, so a peer still
// connected is written to whatever the daemon's state — an honest refusal beats a line the
// client never hears. `close` ends the connection behind the one line a refused handshake
// earns; `greeted` says whether the connection has stated the wire it speaks — its first
// frame does, and absence means this daemon's own.
interface Peer {
  send(line: string): void;
  // A snapshot push: the whole read side. Dropped for a peer whose queue is past
  // `PEER_QUEUE_MAX_BYTES`, with one fresh frame sent when it catches up.
  sendSnapshot(line: string): void;
  reply(line: string): void;
  close(): void;
  greeted: boolean;
  wants: { snapshot: boolean; events: boolean };
  // The conversation this peer draws now (one screen, one conversation). It is what the
  // daemon clears when the peer dies without saying it left.
  shown: string | null;
}

// Whether some peer still draws the conversation a leaving peer drew: two clients on one
// conversation are one presence, so one leaving changes nothing while the other shows it.
export const shownElsewhere = (peers: Iterable<{ shown: string | null }>, id: string): boolean =>
  [...peers].some((p) => p.shown === id);

// One `openScreen` push as it goes on the wire: the same secret rule every event leaves
// this process under (R17), a screen's `params` included.
export const screenPush = (event: BrainEvent): WirePush => ({ push: 'event', event: redactDeep(event) });

// The runs reply as the daemon writes it: the ledger's finished rows and, when it drives
// any, the live runs beside them — both crossed by the redaction door every line leaving
// this process passes.
export const runsReply = (rows: RunRow[], live?: PipelineLiveRow[]): { runs: RunRow[]; live?: PipelineLiveRow[] } => ({
  runs: redactDeep(rows),
  ...(live && live.length ? { live: redactDeep(live) } : {}),
});

// The release's own words: the program did not come back because its terminal did.
export const INTERACTIVE_LEFT_REASON = '!!: the terminal left before the program came back';

export async function serve(stateDir: string, deps: ServeDeps = {}): Promise<void> {
  const socket = path.join(stateDir, DAEMON_SOCKET);
  const config = deps.config ?? loadConfig();
  const repo = deps.repo ?? createPluginRepo({
    availableDir,
    enabledDir,
    projectRoot,
    fetchPlugin: fetchPluginFromRegistry({
      baseUrl: process.env.FLOW_ASSIST_PLUGIN_REGISTRY_URL,
      projectId: process.env.FLOW_ASSIST_PLUGIN_REGISTRY_PROJECT,
      token: process.env.FLOW_ASSIST_PLUGIN_REGISTRY_TOKEN ?? process.env.GITLAB_TOKEN,
      availableDir,
    }),
  });
  // One lock per daemon, held for its life: a live holder refuses this start; a dead one
  // (a pid no longer alive on this host) is taken over, as a session lock is.
  const token = makeLockToken();
  const lock = acquireLock(stateDir, DAEMON_SOCKET, token);
  if (lock.status === 'held') {
    console.error(`flow-assist serve: ${socket} is held by another daemon (pid ${lock.holder.pid}, since ${lock.holder.at}) — nothing started`);
    process.exitCode = 1;
    return;
  }
  try {
    // We own the name: a socket file a dead daemon left behind is removed before binding.
    try { fs.unlinkSync(socket); } catch { /* nothing stale to remove */ }
    // The boot facts the daemon's load report is built from at every `attach`: when this
    // daemon booted, the names its loader kept, and why it skipped the rest — the loader's
    // own map, kept here beside the report it feeds rather than folded into one built
    // once. They stand as boot left them: `loaded` and `skipped` never move, and only the
    // binary hint is taken again at each ask.
    const startedAt = new Date();
    // The daemon's own binary under its boot stamp: every `attach` compares the file
    // again (`binaryChangedSince`), so a binary replaced under this process is known
    // without waiting for a restart. A file that cannot be stat'ed at boot leaves no
    // stamp, and the hint then answers neither way.
    let binaryMtimeMsAtStart: number | null = null;
    try { binaryMtimeMsAtStart = fs.statSync(process.execPath).mtimeMs; } catch { /* no stamp to compare against */ }
    const skipped = new Map<string, string>();
    const plugins = await loadPlugins({ config, repo, renders, enabledDir: deps.enabledDir ?? enabledDir, skipped });
    // The same facts in the form the refusal words consult (src/server/screen-broker.ts):
    // given to both text sites — the screen broker's refusals and, through the services'
    // flatten onto every tool's ctx, the `tools_load` answer. The map is held live, so a
    // refusal worded later reads it as it stands then.
    const skips: DaemonSkips = { startedAt: startedAt.toISOString(), skipped };
    const loadedNames = plugins.map((p) => p.name);
    const tools = assembleToolRegistry({ plugins, config, repo: repo as never, screens: true });
    const services = createServices({ config, tools, repo, onExit: () => {} });
    // A plugin's log line reaches the daemon's own log and its stderr: the brain draws no
    // screen, the log file `--detach` writes is the stderr stream, and a brain-half
    // setup's lines (an MCP server connecting, a store seeded) must not vanish. The line
    // leaves the process, so it passes `redactSecrets` as every stderr line does.
    services.pushLog = (line: string) => {
      services.log.append(line);
      console.error(redactSecrets(line));
    };
    // The host's channels into one brain: a toast the services raise (a session left
    // waiting, a background shell's end, the registry's failed park) reaches the wire; the
    // host side is the base services' own no-ops — nothing here draws.
    let hub: LocalBrainClient | null = null;
    const daemonServices = servicesForBrain(services as unknown as Record<string, unknown>, (text) => hub?.toast(text));
    // The plugins that may offer agent files to the MODEL (skills and agents, listed in
    // every prompt build): the brain reads them from the services this process holds. The
    // App binds its own view of the same service (src/runtime/app.tsx) — here the loader
    // has already done the filtering: `loadPlugins` hands only trusted, finished plugins,
    // one it skipped is absent, so no untrusted list is left to run and the client's own
    // disables stay its runtime choice (the same rule the remote screens door speaks).
    (daemonServices as Record<string, unknown>).agentPlugins = () => agentPluginsOf(plugins, {
      builtins: BUILTIN_PLUGINS,
      disabled: new Set(),
      untrusted: [],
    });
    // The skills the loaded plugins serve, under the same filter: the brain is where a
    // `brainOnly` plugin like `mcp` runs, so its skills are read here (docs/plugins.md,
    // "Skills a plugin serves"). A failed hook or entry is one log line naming the plugin.
    (daemonServices as Record<string, unknown>).pluginSkills = () => pluginSkillsOf(plugins, {
      builtins: BUILTIN_PLUGINS,
      disabled: new Set(),
      untrusted: [],
    }, (p, why) => services.pushLog(`[${p}] skills failed: ${why}`));
    // A settings file changed outside the host is asked about in the chat before it is
    // applied: the daemon is the process that owns the file and the turns, so the guard
    // is armed here (`serve` starts it from `main`).
    guardConfigFiles();
    (daemonServices as Record<string, unknown>).configChanges = {
      check: () => checkConfigFiles(),
      apply: (change: Parameters<typeof applyConfigChange>[1]) => applyConfigChange(config, change, { pluginConfigs: pluginConfigs(plugins) }),
      decline: (change: Parameters<typeof declineConfigChange>[0]) => declineConfigChange(change),
    };
    const brain = createBrain({
      config: () => config,
      services: () => daemonServices,
      // Nothing draws here: a client redraws from the stream it is pushed.
      notify: () => { /* the wire is the redraw */ },
      sessionsDir: () => sessionsDir(config),
      // R7: a y/n round-trips to a client and waits; with none attached it stays parked.
      canAsk: true,
      // The screen the client uploaded for this conversation, then what this daemon's OWN
      // plugin instances show (`chatContext`, bound below): a brain-only plugin's only
      // instance lives here, and a two-half plugin's brain-side one holds the truth its
      // client projects. Both appended where the App's `chatContext` is appended in
      // process — at the very end of every request, never into the history.
      screenOf: (c) => [
        ...(hub?.screenItems(c) ?? []),
        ...((daemonServices.chatContext as (() => ContextItem[]) | undefined)?.() ?? []),
      ],
      // This daemon's loader facts: the diagnostics a `tools_load` refusal words its skip
      // from (src/assistant/tool-loading.ts). The screen broker takes the same facts
      // directly when it is built below.
      daemonSkips: skips,
      // The daemon is the process that owns its sessions: it flushes them at exit.
      exitHook: true,
    });
    hub = new LocalBrainClient(brain, { repo, enabledDir: deps.enabledDir ?? enabledDir });
    // Set by the first termination signal: from that moment nothing new is let into the
    // brain — a frame is not pushed to a client, a request is answered, never started, and
    // a plugin's launch or trigger is refused by name.
    let stopping = false;
    const stopped = (): { refused: string } => ({ refused: 'the daemon is stopping' });
    // The peers this daemon writes to. Declared before the plugins' brain setup below, so
    // a plugin's `setup` can fire an event or count its listeners.
    const peers = new Set<Peer>();
    // The event fanout: a push goes to the peers that asked for events. The snapshot
    // fanout is its own (`snapshotPush` below) — it builds its line once, per window, and
    // gives it to the peers that asked for the read side (`sendSnapshotLine`).
    const broadcast = (frame: WirePush): void => {
      const line = JSON.stringify(frame);
      for (const peer of peers) if (peer.wants.events) peer.send(line);
    };
    const sendSnapshotLine = (line: string): void => {
      for (const peer of peers) if (peer.wants.snapshot) peer.sendSnapshot(line);
    };
    // The plugin-event bus (docs/plugins.md, "One half telling the other: `pluginEvent`"):
    // a plugin's brain half fires one event and every attached app hears it — pushed as a
    // `pluginEvent` frame with the instant of the push stamped on it and a secret taken
    // out first (R17), and dropped in silence when nobody is listening: there is nowhere
    // to put it, and a client that arrives later hears nothing of it (a push is never
    // queued). The listener count is the number of peers that asked for `events` — the
    // same count the screen broker answers its `clients()` with — and the watches are
    // told only when that number MOVES, whatever the connections behind it do.
    const listeningCount = (): number => {
      let n = 0;
      for (const peer of peers) if (peer.wants.events) n += 1;
      return n;
    };
    const listenerWatchers = new Set<(count: number) => void>();
    let listeners = 0;
    const listenersMoved = (): void => {
      const n = listeningCount();
      if (n === listeners) return;
      listeners = n;
      for (const cb of [...listenerWatchers]) {
        try { cb(n); } catch { /* a watcher is never fatal */ }
      }
    };
    // A rule the trigger engine refuses is said once per (plugin, rule): a plugin pushing
    // the same bad rule in a loop says it once, not on every event. The pair is the full
    // plugin name and the full rule — never the clipped line the log prints — so two long
    // rules sharing a prefix each say their own refusal, and past its cap the set starts
    // over rather than grow without bound. A note about a disabled pipeline is held the
    // same way, keyed by the plugin and the whole line (rule and pipeline), so each
    // disabled pipeline bound to a rule says its note once. Other engine lines — a dropped
    // capture, a failed claim release — pass through every time, redacted as every line
    // leaving the daemon is.
    const SAID_REFUSALS_MAX = 256;
    const saidTriggerRefusals = new Set<string>();
    const saidRefusal = (plugin: string, rule: string): boolean => {
      const key = `${plugin}\u0000${rule}`;
      if (saidTriggerRefusals.has(key)) return true;
      if (saidTriggerRefusals.size >= SAID_REFUSALS_MAX) saidTriggerRefusals.clear();
      saidTriggerRefusals.add(key);
      return false;
    };
    const triggerLog = (line: string): void => {
      (daemonServices.pushLog as ((line: string) => void) | undefined)?.(redactSecrets(line));
    };
    const pushPluginEvent = (event: StampedPluginEvent): void => {
      broadcast({
        push: 'event',
        event: redactDeep({
          type: 'pluginEvent',
          plugin: event.plugin,
          kind: event.kind,
          ...(event.payload !== undefined ? { payload: event.payload } : {}),
          at: Date.now(),
        }),
      });
      // The event starts the pipelines the person's config binds to its rule: the rule
      // rides the event's kind, the captures its payload. The fanout above stands whatever
      // the rule says — an event with no binding still reaches every attached app.
      const log = (line: string): void => {
        if (line.startsWith(TRIGGER_RULE_REFUSED) && saidRefusal(event.plugin, event.kind)) return;
        if (line.startsWith(TRIGGER_PIPELINE_DISABLED) && saidRefusal(event.plugin, line)) return;
        triggerLog(line);
      };
      const host = { ...hub!.pipelineDoor(), log };
      void fireTrigger(host, { plugin: event.plugin, rule: event.kind, payload: event.payload })
        .catch((e: unknown) => {
          triggerLog(`[${event.plugin}] the trigger for rule «${event.kind}» failed: ${e instanceof Error ? e.message : String(e)}`);
        });
    };
    const onListenersChange = (cb: (count: number) => void): (() => void) => {
      listenerWatchers.add(cb);
      return () => { listenerWatchers.delete(cb); };
    };
    // The brain half's `setup()` runs HERE, before a turn: a brain-only plugin's only
    // setup, and a two-half plugin's second one (`docs/plugins.md`). The pair is the
    // daemon's own — services, config, keys, identity, no UI — and is kept for the hooks
    // the daemon calls later (`afterWrite`). The gates beside the seams are the belt: a
    // plugin's async code may fire inside the settle window, where the seams' own probe
    // refuses anyway, and neither door lets new work in.
    const brainApis = setupBrainPlugins({
      config,
      services: daemonServices,
      plugins,
      launchPipeline: (spec) => (stopping ? Promise.resolve(stopped()) : hub!.pipelineLaunch(spec)),
      triggerPipeline: (spec) => (stopping ? Promise.resolve(stopped()) : hub!.pipelineTrigger(spec)),
      // A brain-half plugin's run of a named pipeline goes through the same door the
      // person's and a schedule's do, with the plugin as the caller: `allow` is checked
      // against the plugin's own name and only the person's start records trust. `opts`
      // carries the rehearsal flag, the occurrence's dedupe key and the project the run
      // starts in; `project` names the project `canRun` asks about.
      runPipeline: (plugin, name, args, opts) => {
        // A record the door can read: a non-object `args` or `opts` from a plugin is
        // coerced rather than reaching the door as anything else.
        const a = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>;
        const o = (opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {}) as { dryRun?: boolean; dedupeKey?: string; project?: string };
        const project = typeof o.project === 'string' ? o.project : undefined;
        const caller: PipelineCaller = { kind: 'plugin', name: plugin, ...(project !== undefined ? { project } : {}) };
        return runPipeline(hub!.pipelineDoor(project), caller, name, a, {
          ...(o.dryRun ? { dryRun: true } : {}),
          ...(typeof o.dedupeKey === 'string' ? { dedupeKey: o.dedupeKey } : {}),
        });
      },
      canRunPipeline: (plugin, name, project) => {
        const p = typeof project === 'string' ? project : undefined;
        const caller: PipelineCaller = { kind: 'plugin', name: plugin, ...(p !== undefined ? { project: p } : {}) };
        return canRunPipeline(hub!.pipelineDoor(p), caller, name);
      },
      pushPluginEvent,
      listenerCount: listeningCount,
      onListenersChange,
    });
    // The daemon's schedule interval (and the start's own catch-up tick), cleared by the
    // one way out.
    let scheduleTimer: ReturnType<typeof setInterval> | null = null;
    // Which interactive runs a peer opened, and the releases armed for a peer that left.
    // A run is peer-affine: a terminal that dies without saying so leaves the brain's
    // `interactiveRun` live, and the only other caller of the abort verb is that terminal.
    const interactiveOwners = new Map<Peer, Set<string>>();
    const leaveReleases = new Map<string, ReturnType<typeof setTimeout>>();
    const forgetInteractive = (id: string): void => {
      const timer = leaveReleases.get(id);
      if (timer) { clearTimeout(timer); leaveReleases.delete(id); }
      for (const [peer, owned] of interactiveOwners) {
        if (owned.delete(id) && owned.size === 0) interactiveOwners.delete(peer);
      }
    };
    const armRelease = (id: string): void => {
      if (leaveReleases.has(id) || stopping) return;
      const timer = setTimeout(() => {
        leaveReleases.delete(id);
        if (stopping) return;
        // The run's peer is gone for good: release it and put the conversation away, as a
        // client leaving would. A run the returning client already settled is left alone.
        void hub!.releaseLeftInteractive(id, INTERACTIVE_LEFT_REASON);
      }, INTERACTIVE_LEAVE_GRACE_MS);
      (timer as unknown as { unref?(): void }).unref?.();
      leaveReleases.set(id, timer);
    };
    const peerLeft = (peer: Peer): void => {
      const owned = interactiveOwners.get(peer);
      interactiveOwners.delete(peer);
      for (const id of owned ?? []) {
        // Another live peer may still hold the same run; only a run nobody here owns is
        // armed, so a second client attached to it keeps it alive.
        let held = false;
        for (const set of interactiveOwners.values()) if (set.has(id)) { held = true; break; }
        if (!held) armRelease(id);
      }
      // A screen that dies without saying so leaves the conversation it drew: its claim
      // on the end goes — and a pipeline reads it as the person leaving — only when no
      // other peer still shows the same conversation.
      const drawn = peer.shown;
      peer.shown = null;
      if (drawn && !shownElsewhere(peers, drawn)) void hub!.screenLeft(drawn);
      // The peer is gone and its want of `events` with it (the count moved under
      // `peers`): the watches hear the fall, whoever is still listening.
      listenersMoved();
    };
    // Every channel the socket carries leaves this process: a secret is taken out before
    // it is written, `rows`, `turn-end` and `toast` alike (R17).
    // The read side lands coalesced (`src/server/snapshot-push.ts`): a streaming turn
    // moves many times a second, and one snapshot is the whole state of every
    // conversation.
    const snapshotPush = createSnapshotPush({
      build: () => JSON.stringify({ push: 'snapshot', snapshot: redactDeep(hub!.snapshot()) } satisfies WirePush),
      send: sendSnapshotLine,
    });
    hub.subscribe(() => snapshotPush.push());
    hub.events((ev) => broadcast({ push: 'event', event: redactDeep(ev) }));

    // The client draws the plugins' screens; the brain validates and asks it, and the
    // model reads the client's answer (src/runtime/screens.ts, src/server/screen-broker.ts).
    // The loader facts with it: the broker's refusals name the daemon's own skip for a
    // plugin its loader skipped. The `tools_load` answer words its skip from the same
    // facts — handed to the brain on the host's own seam beside `screenOf`
    // (src/assistant/brain.ts), never as a key on the services every tool's ctx carries.
    const screenBroker = createScreenBroker({
      clients: listeningCount,
      idOf: (owner) => {
        let c = owner as unknown as Conversation;
        while (c.parent) c = c.parent;
        return hub!.idFor(c);
      },
      push: (event) => broadcast(screenPush(event)),
      skips,
    });
    // What this running host resolved at boot: every action the host and its plugins bind,
    // to the binding ids the person's config resolves it to. `keys` is `appliesOnRestart`,
    // so this map — and never the settings files' possibly newer one — is what the host
    // acts on today; a client reads it back on `hello` (`buildKeys` is the same function
    // the App builds its own keys with).
    const effectiveKeys = buildKeys(plugins, config);
    (daemonServices as Record<string, unknown>).screens = createRemoteScreens({
      plugins,
      builtins: BUILTIN_PLUGINS,
      // `loadPlugins` hands this list only trusted, finished plugins: one it skipped is
      // absent, so the remote door's "no plugin X is loaded" is the truth for it. A
      // plugin the CLIENT disabled is its own runtime choice, refused by the client's
      // screens service where the person made it.
      disabled: new Set(),
      untrusted: () => [],
      starting: () => [],
      keys: effectiveKeys,
      request: (screen, params) => screenBroker.request(workOwner(), screen, params),
      // The loader facts reach this door's refusals the same way they reach the broker's
      // and `tools_load`'s: the one words helper over the same live handles.
      skipLine: (name) => skippedCoach(skips, name),
      log: (line) => console.error(line),
    });
    // The chat turn's end is the marker (`Conversation.runTurn`): at least one write was
    // applied. Every plugin the DAEMON holds re-reads what it is showing — a brain-only
    // plugin's only instance lives here, and a two-half plugin's brain half does too.
    // Then the client's own instance is told once (`writeApplied`): its screen holds the
    // document. One event per turn, whatever the turn's write count. The only call sites
    // are a turn's end under `asConversationWork`; an absent owner is a host bug — say
    // nothing rather than invent a conversation.
    (daemonServices as Record<string, unknown>).afterWrite = async () => {
      const pushLog = daemonServices.pushLog as ((line: string) => void) | undefined;
      for (const plugin of plugins) {
        const api = brainApis[plugin.name];
        if (!api || !plugin.afterWrite) continue;
        try {
          await plugin.afterWrite(api);
        } catch (e) {
          pushLog?.(`[${plugin.name}] refresh after a write failed: ${(e as Error).message}`);
        }
      }
      const owner = workOwner();
      if (owner && typeof (owner as { key?: unknown }).key === 'string') hub!.writeApplied(owner as Conversation);
    };
    // What this daemon's plugins show now, asked before every request the way the App asks
    // its own half (`src/runtime/app.tsx`): each plugin's OWN instance, in load order, so a
    // brain-only plugin and a two-half plugin's brain half describe the state they hold.
    // `collectContext` is the same pipeline the App uses — a plugin without the hook gives
    // nothing, items are cleaned and capped, and a hook that throws is said once in the log
    // (the host's log channel, redacted as every line that leaves this process). The
    // result is the brain's screen source beside the client's upload (`screenOf`).
    const contextFailed = new Set<string>();
    (daemonServices as Record<string, unknown>).chatContext = () =>
      collectContext(plugins, (name) => brainApis[name], (name, e) => {
        if (contextFailed.has(name)) return;
        contextFailed.add(name);
        const pushLog = daemonServices.pushLog as ((line: string) => void) | undefined;
        pushLog?.(`[${name}] chatContext failed: ${(e as Error)?.message ?? String(e)}`);
      });

    // The rows a conversation already holds, for a client that arrives mid-session: the
    // hub says them once to a listener that is dropped at once.
    const backlog = (): BrainEvent[] => {
      const got: BrainEvent[] = [];
      const off = hub!.events((ev) => got.push(ev));
      off();
      return got.map((ev) => redactDeep(ev));
    };

    const answer = (peer: Peer, n: number, body: Record<string, unknown> = {}): void => {
      // A movement the request made waits at the end of the push window (`snapshotPush`):
      // write it now, so it stands before this reply on the wire and a client reading its
      // read side right after the answer sees what the verb did.
      snapshotPush.flush();
      peer.reply(JSON.stringify({ n, ok: true, ...body } satisfies WireReply));
    };
    const refuse = (peer: Peer, n: number, error: string, extra: Record<string, unknown> = {}): void => {
      peer.reply(JSON.stringify({ n, ok: false, error, ...extra } satisfies WireReply));
    };
    // What an answer verb says when the ask it names is already settled or gone: first
    // submit wins, and the refusal is marked `stale` for a machine reading it.
    const STALE_ANSWER = 'stale: the ask is already answered or has gone away';
    // An answer verb's reply carries the ask's fate under `outcome` (the wire's own
    // vocabulary), beside the `ok`/`stale`/`error` words a wagon-1 client reads. Every
    // string that leaves this process is redacted first.
    const settle = async (peer: Peer, n: number, outcome: AnswerOutcome | Promise<AnswerOutcome>): Promise<void> => {
      const fate = redactDeep(await outcome);
      if (fate.ok === 'applied') answer(peer, n, { outcome: fate });
      else if (fate.ok === 'stale') refuse(peer, n, STALE_ANSWER, { stale: true, outcome: fate });
      else if (fate.ok === 'refused') refuse(peer, n, fate.error, { outcome: fate });
      // `lost` is the CLIENT's word for a frame that died with the connection — the daemon
      // is the one answering, so it never crosses this door; if a caller ever hands one
      // back, the reply claims nothing on the brain's behalf.
      else refuse(peer, n, 'unknown: the brain did not say whether that answer was taken', { outcome: fate });
    };
    // What a `/skill` verb did, as its reply carries it: the fate word its outcome names
    // (`sent`, `asked`, `note`) or the refusal in its own words. Every word that leaves
    // this process is redacted first.
    const skillFate = (peer: Peer, n: number, got: SkillLoadOutcome): void => {
      if (got.ok === 'refused') { refuse(peer, n, redactSecrets(got.error)); return; }
      answer(peer, n, 'sent' in got ? { sent: true } : 'asked' in got ? { asked: true } : { note: redactSecrets(got.note) });
    };
    // An answer verb refused before it reached the brain (a missing wizard state, a
    // settlement the wire does not carry): the reply names the verb and carries the same
    // fate object a settled answer would.
    const refuseAnswer = (peer: Peer, n: number, error: string): void => {
      const clean = redactSecrets(error);
      const fate: AnswerOutcome = { ok: 'refused', error: clean };
      refuse(peer, n, clean, { outcome: fate });
    };
    // The wizard state an answer verb carries: plain data the brain applies its own rules
    // to. A request that is not an object is refused by the verb that wanted it.
    const askState = (raw: unknown): AskState | null =>
      raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as AskState : null;
    // The questions `askUser` parks: one or more questions, each a question line and a list
    // of options (a free-text question holds none). A shape the brain cannot run is refused
    // BY NAME (`questions[0].options[1].label is required`), never parked as an empty ask
    // whose body says nothing.
    const askQuestions = (raw: unknown): AskQuestion[] | string => {
      if (!Array.isArray(raw) || raw.length === 0) return 'askUser: questions must be a non-empty list of question objects';
      for (const [i, q] of raw.entries()) {
        if (!q || typeof q !== 'object' || Array.isArray(q)) return `askUser: questions[${i}] must be a question object`;
        const { question, options, header, multiSelect } = q as { question?: unknown; options?: unknown; header?: unknown; multiSelect?: unknown };
        if (typeof question !== 'string' || !question.trim()) return `askUser: questions[${i}].question is required`;
        if (!Array.isArray(options)) return `askUser: questions[${i}].options must be a list of options`;
        for (const [j, o] of options.entries()) {
          if (!o || typeof o !== 'object' || Array.isArray(o)) return `askUser: questions[${i}].options[${j}] must be a label and a description`;
          const label = (o as { label?: unknown }).label;
          if (typeof label !== 'string' || !label.trim()) return `askUser: questions[${i}].options[${j}].label is required`;
        }
        if (header !== undefined && typeof header !== 'string') return `askUser: questions[${i}].header must be a string`;
        if (multiSelect !== undefined && typeof multiSelect !== 'boolean') return `askUser: questions[${i}].multiSelect must be a boolean`;
      }
      return raw as AskQuestion[];
    };
    // The terminal's `!!` upload: the recording, the command's argv and the run's own
    // result are all required. Without the result the brain would invent an `exit ?` and
    // lose a `cd`. A shape the brain cannot land is refused by name before it reaches the
    // conversation.
    const interactiveRecord = (raw: unknown): InteractiveRecord | string => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'recordInteractive: the recording is required';
      const r = raw as { recording?: unknown; argv?: unknown; result?: unknown };
      if (typeof r.recording !== 'string') return 'recordInteractive: recording must be a string';
      if (!Array.isArray(r.argv) || r.argv.some((a) => typeof a !== 'string')) return 'recordInteractive: argv must be an array of strings';
      // Required: without the exit word and the directory the run ended in the brain would
      // invent an `exit ?` and lose a `cd`.
      if (!r.result || typeof r.result !== 'object' || Array.isArray(r.result)) return 'recordInteractive: result is required';
      return raw as InteractiveRecord;
    };
    // The screen a client uploads: a list of items, each a label and a text. Anything
    // else is refused by name before the brain cleans and stores it.
    const screenItems = (raw: unknown): ScreenItem[] | string => {
      if (!Array.isArray(raw)) return 'setScreen: items must be a list';
      const items: ScreenItem[] = [];
      for (const one of raw) {
        if (!one || typeof one !== 'object' || Array.isArray(one)) return 'setScreen: an item is a label and a text';
        const { label, text } = one as { label?: unknown; text?: unknown };
        if (typeof label !== 'string' || typeof text !== 'string') return 'setScreen: an item is a label and a text';
        items.push({ label, text });
      }
      return items;
    };
    // What the client did with an `openScreen` request, in its own words: opened (or
    // deferred), or refused for a reason. Empty words are no answer and are refused by
    // name rather than handed to the model.
    const screenOpenedResult = (raw: unknown): ScreenOpenedResult | string => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'screenOpened: the result is required';
      const r = raw as { ok?: unknown; deferred?: unknown; text?: unknown; refused?: unknown };
      if (r.ok === true) {
        if (typeof r.text !== 'string' || !r.text.trim()) return 'screenOpened: the result text is required';
        return { ok: true, ...(r.deferred === true ? { deferred: true } : {}), text: r.text };
      }
      if (typeof r.refused === 'string' && r.refused.trim()) return { refused: r.refused };
      return 'screenOpened: the result must say ok or refused';
    };
    // Where `/cd` sends the brain's shell: the default, the previous directory, or one the
    // client resolved. A shape the brain cannot read is refused by name.
    const cdTarget = (raw: unknown): CdTarget | string => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'setCwd: the target is required';
      const t = raw as { kind?: unknown; dir?: unknown };
      if (t.kind === 'default' || t.kind === 'previous') return { kind: t.kind };
      if (t.kind === 'dir' && typeof t.dir === 'string' && t.dir) return { kind: 'dir', dir: t.dir };
      return 'setCwd: target must be default, previous or a directory';
    };
    // A pipeline's launch: the agent file, the project, the work's own key and the source
    // that asked for it. A field of the wrong kind is refused by name, never handed to the
    // brain as half a spec. The source is the caller's CLAIM — a person, a schedule slot, a
    // plugin's event or a plugin's own call; a same-user process can forge it, and the
    // run's rows carry `origin: pipeline` so no reader takes them for the person's words.
    // The project is optional: absent, the run starts in the shell's default directory.
    const pipelineSpec = (raw: unknown): PipelineLaunchSpec | string => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'pipelineLaunch: the spec is required';
      const s = raw as Record<string, unknown>;
      if (typeof s.agentFile !== 'string' || !s.agentFile.trim()) return 'pipelineLaunch: an agent file is required';
      if (s.project !== undefined && (typeof s.project !== 'string' || !s.project.trim())) return 'pipelineLaunch: a project must be a directory path';
      if (typeof s.dedupeKey !== 'string' || !s.dedupeKey.trim()) return 'pipelineLaunch: a dedupeKey is required';
      const rawSource = s.source;
      if (!rawSource || typeof rawSource !== 'object' || Array.isArray(rawSource)) return 'pipelineLaunch: a source is required';
      const source = rawSource as Record<string, unknown>;
      let kind: PipelineSource;
      if (source.kind === 'person') kind = { kind: 'person' };
      else if (source.kind === 'schedule' && typeof source.id === 'string' && source.id.trim()) kind = { kind: 'schedule', id: source.id };
      else if (source.kind === 'event' && typeof source.plugin === 'string' && source.plugin.trim() && typeof source.key === 'string' && source.key.trim()) kind = { kind: 'event', plugin: source.plugin, key: source.key };
      else if (source.kind === 'plugin' && typeof source.plugin === 'string' && source.plugin.trim()) kind = { kind: 'plugin', plugin: source.plugin };
      else return 'pipelineLaunch: source must be person, a schedule with an id, an event with a plugin and a key, or a plugin call with a plugin';
      const spec: PipelineLaunchSpec = { agentFile: s.agentFile, dedupeKey: s.dedupeKey, source: kind };
      if (s.project !== undefined) spec.project = s.project as string;
      if (s.pipeline !== undefined) {
        if (typeof s.pipeline !== 'string' || !s.pipeline.trim()) return 'pipelineLaunch: pipeline must be non-empty text';
        spec.pipeline = s.pipeline;
      }
      if (s.dryRun !== undefined) {
        if (typeof s.dryRun !== 'boolean') return 'pipelineLaunch: dryRun must be true or false';
        spec.dryRun = s.dryRun;
      }
      if (s.params !== undefined) {
        if (!s.params || typeof s.params !== 'object' || Array.isArray(s.params)) return 'pipelineLaunch: params must be an object of names and text values';
        const params: Record<string, string> = {};
        for (const [name, value] of Object.entries(s.params as Record<string, unknown>)) {
          if (typeof value !== 'string') return `pipelineLaunch: params.${name} must be text`;
          params[name] = value;
        }
        spec.params = params;
      }
      if (s.draft !== undefined) {
        if (typeof s.draft !== 'string') return 'pipelineLaunch: draft must be text';
        spec.draft = s.draft;
      }
      if (s.facts !== undefined) {
        if (!Array.isArray(s.facts)) return 'pipelineLaunch: facts must be a list';
        const facts: PipelineFact[] = [];
        for (const [i, f] of s.facts.entries()) {
          if (!f || typeof f !== 'object' || Array.isArray(f)) return `pipelineLaunch: facts[${i}] must be a label and a text`;
          const { label, text } = f as { label?: unknown; text?: unknown };
          if (typeof label !== 'string' || typeof text !== 'string') return `pipelineLaunch: facts[${i}] must be a label and a text`;
          facts.push({ label, text });
        }
        spec.facts = facts;
      }
      if (s.caughtUp !== undefined) {
        if (typeof s.caughtUp !== 'boolean') return 'pipelineLaunch: caughtUp must be true or false';
        spec.caughtUp = s.caughtUp;
      }
      return spec;
    };
    // A trigger's shape: the chain's key, the source that fired, and the facts it brings.
    // The source is the caller's CLAIM, as a launch's is; the message a run reads is data
    // either way.
    const pipelineTriggerSpec = (raw: unknown): PipelineTriggerSpec | string => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'pipelineTrigger: the spec is required';
      const s = raw as Record<string, unknown>;
      if (typeof s.dedupeKey !== 'string' || !s.dedupeKey.trim()) return 'pipelineTrigger: a dedupeKey is required';
      const rawSource = s.source;
      if (!rawSource || typeof rawSource !== 'object' || Array.isArray(rawSource)) return 'pipelineTrigger: a source is required';
      const source = rawSource as Record<string, unknown>;
      let kind: PipelineSource;
      if (source.kind === 'person') kind = { kind: 'person' };
      else if (source.kind === 'schedule' && typeof source.id === 'string' && source.id.trim()) kind = { kind: 'schedule', id: source.id };
      else if (source.kind === 'event' && typeof source.plugin === 'string' && source.plugin.trim() && typeof source.key === 'string' && source.key.trim()) kind = { kind: 'event', plugin: source.plugin, key: source.key };
      else if (source.kind === 'plugin' && typeof source.plugin === 'string' && source.plugin.trim()) kind = { kind: 'plugin', plugin: source.plugin };
      else return 'pipelineTrigger: source must be person, a schedule with an id, an event with a plugin and a key, or a plugin call with a plugin';
      const spec: PipelineTriggerSpec = { dedupeKey: s.dedupeKey, source: kind };
      if (s.facts !== undefined) {
        if (!Array.isArray(s.facts)) return 'pipelineTrigger: facts must be a list';
        const facts: PipelineFact[] = [];
        for (const [i, f] of s.facts.entries()) {
          if (!f || typeof f !== 'object' || Array.isArray(f)) return `pipelineTrigger: facts[${i}] must be a label and a text`;
          const { label, text } = f as { label?: unknown; text?: unknown };
          if (typeof label !== 'string' || typeof text !== 'string') return `pipelineTrigger: facts[${i}] must be a label and a text`;
          facts.push({ label, text });
        }
        spec.facts = facts;
      }
      return spec;
    };
    // A schedule entry's shape: the pipeline it names, one of cron, at or every, and the
    // optional fields around them. A field of the wrong kind or an empty word is refused
    // by name — an entry that half-exists would fire a run nobody described.
    const scheduleSpec = (raw: unknown): ScheduleSpec | string => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'scheduleAdd: the schedule spec is required';
      const s = raw as Record<string, unknown>;
      if (typeof s.pipeline !== 'string' || !s.pipeline.trim()) return 'scheduleAdd: a pipeline name is required';
      for (const [key, what] of [['cron', 'a cron line'], ['at', 'a moment'], ['every', 'an interval'], ['timezone', 'a time zone'], ['project', 'a project directory'], ['id', 'an id']] as const) {
        if (s[key] !== undefined && (typeof s[key] !== 'string' || !(s[key] as string).trim())) return `scheduleAdd: ${what} must be non-empty text`;
      }
      if (s.enabled !== undefined && typeof s.enabled !== 'boolean') return 'scheduleAdd: enabled must be true or false';
      if (s.catchUp !== undefined && s.catchUp !== 'once') return 'scheduleAdd: catchUp is once or absent';
      if (s.dryRun !== undefined && s.dryRun !== true) return 'scheduleAdd: dryRun is true or absent';
      let args: Record<string, string> | undefined;
      if (s.args !== undefined) {
        if (!s.args || typeof s.args !== 'object' || Array.isArray(s.args)) return 'scheduleAdd: args must be an object of names and text values';
        args = {};
        for (const [name, value] of Object.entries(s.args as Record<string, unknown>)) {
          if (typeof value !== 'string') return `scheduleAdd: args.${name} must be text`;
          args[name] = value;
        }
      }
      return {
        pipeline: s.pipeline,
        ...(s.id !== undefined ? { id: s.id as string } : {}),
        ...(s.cron !== undefined ? { cron: s.cron as string } : {}),
        ...(s.at !== undefined ? { at: s.at as string } : {}),
        ...(s.every !== undefined ? { every: s.every as string } : {}),
        ...(s.timezone !== undefined ? { timezone: s.timezone as string } : {}),
        ...(args !== undefined ? { args } : {}),
        ...(s.catchUp !== undefined ? { catchUp: 'once' as const } : {}),
        ...(s.dryRun !== undefined ? { dryRun: true as const } : {}),
        ...(s.enabled !== undefined ? { enabled: s.enabled } : {}),
        ...(s.project !== undefined ? { project: s.project as string } : {}),
      };
    };
    // The facts `/memory forget` and `/memory accept` name: their scope and id, and — for
    // an accept — the hash the listing showed.
    const memoryFacts = (raw: unknown, hash: boolean): Array<{ scope: 'global' | 'project'; id: string; hash?: string }> | string => {
      if (!Array.isArray(raw) || raw.length === 0) return `memory: a non-empty list of facts is required`;
      const out: Array<{ scope: 'global' | 'project'; id: string; hash?: string }> = [];
      for (const [i, f] of raw.entries()) {
        if (!f || typeof f !== 'object' || Array.isArray(f)) return `memory: facts[${i}] must be a fact`;
        const { scope, id: fact, hash: h } = f as { scope?: unknown; id?: unknown; hash?: unknown };
        if (scope !== 'global' && scope !== 'project') return `memory: facts[${i}].scope must be global or project`;
        if (typeof fact !== 'string' || !fact) return `memory: facts[${i}].id is required`;
        if (hash && (typeof h !== 'string' || !h)) return `memory: facts[${i}].hash is required`;
        out.push({ scope, id: fact, ...(hash ? { hash: h as string } : {}) });
      }
      return out;
    };
    // Who wrote a message into a living session, as the wire states it. This is a CLAIM,
    // not a proof: a same-user process can forge it (the socket is 0600 in the host state
    // dir, so the boundary is the machine's user by construction). What the check stops is
    // the accident: a host process spawned from a model-run command carries
    // `FLOW_ASSIST_MODEL_SHELL=1`, its client declares `model-shell`, and every
    // person-voiced verb (`send`, `enqueue`, `resume`) refuses it. `post` takes a plugin's
    // data only. An absent origin is today's behaviour (a wagon-1 client) and is accepted
    // on `send`/`enqueue`.
    const writeOrigin = (raw: unknown): WriteOrigin | null =>
      typeof raw === 'string' && (WRITE_ORIGINS as readonly string[]).includes(raw) ? raw as WriteOrigin : null;
    const personVoice = (verb: string, raw: unknown): string | null => {
      if (raw === undefined) return null;
      const origin = writeOrigin(raw);
      if (!origin) return `${verb}: origin must be person, plugin or model-shell`;
      if (origin === 'model-shell') return `${verb}: a model-run process cannot write as the person — post the data instead`;
      if (origin !== 'person') return `${verb}: only the person writes these words — post outside data instead`;
      return null;
    };
    // A reload approves `ai.*`: a model-run process never does that for the person, and
    // a plugin never writes the person's settings — the person's own command is the path.
    const reloadVoice = (raw: unknown): string | null => {
      if (raw === undefined) return null;
      const origin = writeOrigin(raw);
      if (!origin) return 'reload: origin must be person, plugin or model-shell';
      if (origin === 'model-shell') return 'reload: a model-run process cannot reload the person\'s settings — the person runs `flow-assist serve --reload`';
      if (origin !== 'person') return 'reload: only the person reloads the settings — run `flow-assist serve --reload`';
      return null;
    };
    const dataVoice = (verb: string, raw: unknown): string | null => {
      const origin = writeOrigin(raw);
      if (!origin) return `${verb}: origin must be person, plugin or model-shell`;
      if (origin === 'model-shell') return `${verb}: a model-run process cannot write into a session`;
      if (origin !== 'plugin') return `${verb}: outside data is posted by a plugin — resume writes the person's words`;
      return null;
    };

    const handle = async (peer: Peer, line: string): Promise<void> => {
      let req: WireRequest;
      try { req = JSON.parse(line) as WireRequest; } catch {
        refuse(peer, 0, 'the daemon reads one JSON request per line');
        return;
      }
      const n = typeof req?.n === 'number' ? req.n : 0;
      const id = typeof req.id === 'string' ? req.id : '';
      // The first frame states the wire its client speaks; a wagon-1 client states
      // nothing, which means this daemon's own. Another dialect is refused by name on
      // `n: 0` — the frame was never taken up — and the connection ends behind the line:
      // a peer that cannot read our answers is not handed a stream it would misread.
      if (!peer.greeted) {
        peer.greeted = true;
        const stated = (req as { v?: unknown } | null)?.v;
        if (stated !== undefined && stated !== WIRE_V) {
          refuse(peer, 0, `the daemon speaks wire ${WIRE_V}`);
          peer.close();
          return;
        }
      }
      // The brain is closing: a verb that would start, continue or answer work is refused
      // by name — a conversation must not be born into a brain that is already shut.
      if (stopping) { refuse(peer, n, 'the daemon is stopping'); return; }
      try {
        switch (req.op) {
          case 'snapshot':
            answer(peer, n, { snapshot: redactDeep(hub!.snapshot()) });
            return;
          case 'hello':
            // The flip's greeting: the marker a client checks before it builds a screen —
            // and beside it the map its own face must stencil (the reply's `keys`): what
            // THIS host resolved at boot, never the settings files' newer state. Redacted
            // like every line that leaves this process.
            answer(peer, n, redactDeep({ flip: 1, keys: effectiveKeys }));
            return;
          case 'reload': {
            // The settings files read again: `ai.*` laid on the running config (the brain
            // reads it per request), every structural key named for the person's restart.
            // A turn in flight is never touched. The origin is the person's claim, as on
            // `send`: this command approves `ai.*`, and the model never approves it.
            const no = reloadVoice((req as { origin?: unknown }).origin);
            if (no) { refuse(peer, n, no); return; }
            const report = await hub!.reload();
            if ('refused' in report) refuse(peer, n, redactSecrets(report.refused));
            else answer(peer, n, { applied: report.applied, needsRestart: report.needsRestart });
            return;
          }
          case 'attach': {
            // A client's re-answer: the running conversations and their rows, read from the
            // brain now — a client that reattached shows what it missed from this answer,
            // never from a line it had to catch. The daemon says of itself at the same
            // door: its boot facts — when it booted, what its loader kept and skipped
            // then — and whether its binary file stands as at boot (the one fact taken
            // again at report time), redacted like every line that leaves this process.
            const attached = redactDeep(await hub!.attach());
            const report = redactDeep(buildLoadReport({
              startedAt,
              loaded: loadedNames,
              skipped,
              binaryChanged: binaryChangedSince(binaryMtimeMsAtStart, process.execPath),
            }));
            answer(peer, n, { conversations: attached.conversations, rows: attached.rows, daemon: report });
            return;
          }
          case 'subscribe':
            peer.wants.snapshot = true;
            answer(peer, n);
            peer.send(JSON.stringify({ push: 'snapshot', snapshot: redactDeep(hub!.snapshot()) } satisfies WirePush));
            return;
          case 'events':
            peer.wants.events = true;
            answer(peer, n);
            for (const ev of backlog()) peer.send(JSON.stringify({ push: 'event', event: ev } satisfies WirePush));
            // This peer is a listener now — the count moves and the daemon-side watches
            // hear it, after the replay so the push and the backlog arrive in order.
            listenersMoved();
            return;
          case 'send': {
            if (!id) { refuse(peer, n, 'send: an id is required'); return; }
            const voice = personVoice('send', req.origin);
            if (voice) { refuse(peer, n, voice); return; }
            // A person's voice is checked here; the brain's own door flips the wheel of a
            // pipeline run this send reaches (`LocalBrainClient.send`).
            const opts = sendOpts(req.opts);
            if (typeof opts === 'string') { refuse(peer, n, opts); return; }
            // R18: an id nobody names yet begins a conversation of its own, kept under the
            // client's name; one already known continues. The reply is the acceptance —
            // the turn's end rides the event stream.
            hub!.start(id);
            const accepted = await hub!.send(id, typeof req.text === 'string' ? req.text : '', opts);
            answer(peer, n, { id, accepted });
            return;
          }
          case 'stop':
            hub!.stop(id, typeof req.key === 'string' ? req.key : '');
            answer(peer, n);
            return;
          case 'answerConfirm': {
            // The wire settles the conversation's own wait or the one a watched node
            // offers (`node`) — the two scopes the chat's keys answer. `by` carries the
            // two settlements the wire knows: the person's key, and a dismissal — which
            // never grants consent, whatever `ok` says. `ok` is the person's key itself: a
            // value that is not a boolean is refused by name, never coerced into a `no`
            // the reply would call `applied`. A `by` the wire does not carry is refused
            // the same way.
            if (typeof req.ok !== 'boolean') { refuseAnswer(peer, n, 'answerConfirm: ok must be true or false'); return; }
            const by = req.by === undefined ? 'person' : String(req.by);
            if (by !== 'person' && by !== 'dismiss') { refuseAnswer(peer, n, `answerConfirm by ${by} is unavailable over the daemon`); return; }
            const opts: { by?: 'person' | 'dismiss'; node?: string; askId?: string } = {};
            if (by === 'dismiss') opts.by = 'dismiss';
            if (typeof req.node === 'string' && req.node) opts.node = req.node;
            if (typeof req.askId === 'string' && req.askId) opts.askId = req.askId;
            await settle(peer, n, hub!.answerConfirm(id, req.ok, opts));
            return;
          }
          case 'answerAsk': {
            const opts: { askId?: string } = {};
            if (typeof req.askId === 'string' && req.askId) opts.askId = req.askId;
            await settle(peer, n, hub!.answerAsk(id, typeof req.text === 'string' ? req.text : '', opts));
            return;
          }
          case 'setQuestion': {
            const state = askState(req.state);
            if (!state) { refuseAnswer(peer, n, 'setQuestion: the wizard state is required'); return; }
            const opts: { askId?: string } = {};
            if (typeof req.askId === 'string' && req.askId) opts.askId = req.askId;
            await settle(peer, n, hub!.setQuestion(id, state, opts));
            return;
          }
          case 'answerQuestion': {
            const state = askState(req.state);
            if (!state) { refuseAnswer(peer, n, 'answerQuestion: the wizard state is required'); return; }
            const opts: { askId?: string } = {};
            if (typeof req.askId === 'string' && req.askId) opts.askId = req.askId;
            await settle(peer, n, hub!.answerQuestion(id, state, opts));
            return;
          }
          case 'stepParentAsk': {
            const state = askState(req.state);
            if (!state) { refuseAnswer(peer, n, 'stepParentAsk: the wizard state is required'); return; }
            const opts: { node?: string; askId?: string } = {};
            if (typeof req.node === 'string' && req.node) opts.node = req.node;
            if (typeof req.askId === 'string' && req.askId) opts.askId = req.askId;
            await settle(peer, n, hub!.stepParentAsk(id, state, opts));
            return;
          }
          case 'markRead': {
            // A client read a session's end: the picker's `done` moves to `idle`, and the
            // answer it carries is untouched. A session the daemon does not run is refused
            // in the verb's own name.
            if (!id) { refuse(peer, n, 'markRead: an id is required'); return; }
            const read = redactDeep(await hub!.markRead(id));
            if (read.ok === true) answer(peer, n);
            else refuse(peer, n, read.error);
            return;
          }
          case 'loadedList': {
            // What the named conversation's model may load: the skills and agents its
            // prompt build lists, discovered at that conversation's own shell root — the
            // daemon's own reading, so a client's menus promise the world the model is
            // given. A conversation the daemon does not run is refused in the verb's own
            // name; the list and the refusal alike leave redacted like every line of this
            // process.
            if (!id) { refuse(peer, n, 'loadedList: an id is required'); return; }
            const got = await hub!.loadedList(id);
            if (got.ok === 'refused') { refuse(peer, n, redactSecrets(got.error)); return; }
            answer(peer, n, { list: redactDeep(got.list) });
            return;
          }
          case 'skillLoad': {
            // `/skill <name> [text]`: the person's command, whole, on the daemon — the
            // trust-record write, the read after the person's yes and `frameSkill` are the
            // brain's own. A reply of `asked` says the y/n went out on the chat's own
            // channel; the person's answer completes the flow and its notes land as rows.
            // The words of every note and refusal are the host's own and leave redacted.
            if (!id) { refuse(peer, n, 'skillLoad: an id is required'); return; }
            if (typeof req.name !== 'string' || !req.name.trim()) { refuse(peer, n, 'skillLoad: a name is required'); return; }
            skillFate(peer, n, await hub!.skillLoad(id, req.name, typeof req.text === 'string' ? req.text : ''));
            return;
          }
          case 'skillTrust': {
            // `/skill trust <name>`: the person's record, with nothing sent to the model.
            if (!id) { refuse(peer, n, 'skillTrust: an id is required'); return; }
            if (typeof req.name !== 'string' || !req.name.trim()) { refuse(peer, n, 'skillTrust: a name is required'); return; }
            skillFate(peer, n, await hub!.skillTrust(id, req.name));
            return;
          }
          case 'agentTrust': {
            // The trust record for an agent file — what `/subagent @agent`'s first start
            // records through — kept on the daemon, never on a face. No start rides this
            // verb: it writes the record the person stood by, or refuses in the host's
            // own words. `hash` binds the record to the bytes the person was asked about
            // (or the bytes a start ran); a hash the disk no longer carries is refused
            // and nothing is recorded.
            if (!id) { refuse(peer, n, 'agentTrust: an id is required'); return; }
            if (typeof req.name !== 'string' || !req.name.trim()) { refuse(peer, n, 'agentTrust: a name is required'); return; }
            if (req.hash !== undefined && (typeof req.hash !== 'string' || !req.hash)) { refuse(peer, n, 'agentTrust: a hash must be a string'); return; }
            const got = await hub!.agentTrust(id, req.name, typeof req.hash === 'string' ? req.hash : undefined);
            if (got.ok === 'refused') refuse(peer, n, redactSecrets(got.error));
            else answer(peer, n);
            return;
          }
          case 'pluginList': {
            // The plugin registry is the brain's state: the listing `plugins ls` draws,
            // whole and read-only, from the one home of its words
            // (src/loader/plugin-words.ts), redacted like every line that leaves this
            // process.
            const got = await hub!.pluginList();
            if (got.ok === 'refused') { refuse(peer, n, redactSecrets(got.error)); return; }
            answer(peer, n, { plugins: redactDeep(got.plugins), lines: redactDeep(got.lines) });
            return;
          }
          case 'pluginTrust': {
            // `plugins trust <name>`: the person's record, written here — never on a
            // face. `yes` is the CLI's `--yes`: the second call after the person answered
            // the retarget question the first refusal carries under `confirm`. Every word
            // is the CLI's own and leaves redacted.
            if (typeof req.name !== 'string' || !req.name.trim()) { refuse(peer, n, 'pluginTrust: a name is required'); return; }
            const got = await hub!.pluginTrust(req.name, req.yes === true);
            if (got.ok === 'refused') refuse(peer, n, redactSecrets(got.error), got.confirm ? { confirm: redactDeep(got.confirm) } : {});
            else answer(peer, n, { note: redactSecrets(got.note) });
            return;
          }
          case 'pluginRemove': {
            // `plugins remove <name>`: the unlinking and the forgetting are the brain's
            // own; the answer is the CLI's line, redacted like every line that leaves.
            if (typeof req.name !== 'string' || !req.name.trim()) { refuse(peer, n, 'pluginRemove: a name is required'); return; }
            const got = await hub!.pluginRemove(req.name);
            if (got.ok === 'refused') refuse(peer, n, redactSecrets(got.error));
            else answer(peer, n, { note: redactSecrets(got.note) });
            return;
          }
          case 'answerSeen': {
            // A child's later answer was read on screen: its tree row stops saying `answered`.
            if (!id) { refuse(peer, n, 'answerSeen: an id is required'); return; }
            if (typeof req.node !== 'string' || !req.node) { refuse(peer, n, 'answerSeen: a node is required'); return; }
            const seen = await hub!.answerSeen(id, req.node);
            if ('refused' in seen) refuse(peer, n, redactSecrets(seen.refused));
            else answer(peer, n);
            return;
          }
          case 'sessions': {
            // The picker's list and its statuses are the brain's: read over the socket,
            // redacted like every line that leaves this process.
            answer(peer, n, { sessions: redactDeep(await hub!.sessions()) });
            return;
          }
          case 'maintain': {
            // The records are the brain's: it prunes and sweeps in this process, where
            // the sessions' locks live, and says what went. A refusal is its own words.
            const kept = await hub!.maintain();
            if ('refused' in kept) refuse(peer, n, redactSecrets(kept.refused));
            else answer(peer, n, { pruned: kept.pruned, swept: kept.swept });
            return;
          }
          case 'exportSession': {
            // `/export [path]`: the person's command, whole, on the daemon — the session's
            // journal read here and the document written here (0600, `wx`, never over a
            // file that is already there). The note and every refusal are the host's own
            // sentences (`src/assistant/export-command.ts`), and leave redacted like every
            // line of this process.
            if (!id) { refuse(peer, n, 'exportSession: an id is required'); return; }
            const exported = await hub!.exportSession(id, typeof req.path === 'string' ? req.path : '');
            if (exported.ok === 'refused') refuse(peer, n, redactSecrets(exported.error));
            else answer(peer, n, { note: redactSecrets(exported.note) });
            return;
          }
          case 'pipelineLaunch': {
            // A pipeline: a headless session on the brain, driven to its declared outcome.
            // The source is the caller's claim (a person, a schedule, a plugin's event, a
            // plugin's own call); the run's own legs carry `origin: pipeline`, and a
            // launch that is not the person's own may only use an agent file the person's
            // record accepts.
            const spec = pipelineSpec(req.spec);
            if (typeof spec === 'string') { refuse(peer, n, spec); return; }
            const launched = await hub!.pipelineLaunch(spec);
            if ('refused' in launched) refuse(peer, n, redactSecrets(launched.refused));
            else answer(peer, n, { sessionId: launched.sessionId });
            return;
          }
          case 'pipelineTrigger': {
            // A trigger walks into a chain that is already live. A field of the wrong
            // kind is refused before the brain sees it; the brain refuses a key with no
            // live run in the trigger's own words and never starts one.
            const spec = pipelineTriggerSpec(req.spec);
            if (typeof spec === 'string') { refuse(peer, n, spec); return; }
            const delivered = await hub!.pipelineTrigger(spec);
            if ('refused' in delivered) refuse(peer, n, redactSecrets(delivered.refused));
            else answer(peer, n, { deliveredTo: delivered.deliveredTo, deferrals: delivered.deferrals });
            return;
          }
          case 'pipelineRuns': {
            // The ledger's finished rows and the runs the brain drives now: a read of the
            // brain's own state, redacted like every line that leaves this process. The
            // pipeline filter narrows the rows by the name they carry, across the lanes.
            const sourceKey = typeof req.sourceKey === 'string' ? req.sourceKey : undefined;
            const pipeline = typeof req.pipeline === 'string' && req.pipeline.trim() ? req.pipeline : undefined;
            const reply = await hub!.pipelineRuns(sourceKey, pipeline);
            answer(peer, n, runsReply(reply.rows, reply.live));
            return;
          }
          case 'pipelineList': {
            // The definitions the daemon reads for the project the caller names (or, with
            // none, the person's and the plugins' own): broken ones are listed with their
            // reason, and every line leaves this process redacted.
            const project = typeof req.project === 'string' && req.project.trim() ? req.project : undefined;
            const reply = await hub!.pipelineList(project);
            answer(peer, n, { rows: redactDeep(reply.rows), shadowed: redactDeep(reply.shadowed), errors: redactDeep(reply.errors) });
            return;
          }
          case 'pipelineDetail': {
            // One pipeline's detail as `/pipeline show` and the desk draw it. A name no
            // definition carries is the brain's own refusal, redacted like every line.
            if (typeof req.name !== 'string' || !req.name.trim()) { refuse(peer, n, 'pipelineDetail: a name is required'); return; }
            const project = typeof req.project === 'string' && req.project.trim() ? req.project : undefined;
            const reply = await hub!.pipelineDetail(req.name, project);
            if ('refused' in reply) { refuse(peer, n, redactSecrets(reply.refused)); return; }
            answer(peer, n, {
              entry: redactDeep(reply.entry),
              ...(reply.agent ? { agent: redactDeep(reply.agent) } : {}),
              schedules: redactDeep(reply.schedules),
              ...(reply.scheduleError ? { scheduleError: redactSecrets(reply.scheduleError) } : {}),
              runs: redactDeep(reply.runs),
            });
            return;
          }
          case 'pipelineRun': {
            // The person's own run of a pipeline by name: a field of the wrong kind is
            // refused before the brain sees it, and the door's own result crosses under
            // `result` — its reason included — so a client reads the refusal the door gave.
            if (typeof req.name !== 'string' || !req.name.trim()) { refuse(peer, n, 'pipelineRun: a name is required'); return; }
            const rawArgs = req.args;
            if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) { refuse(peer, n, 'pipelineRun: args must be an object of argument names and values'); return; }
            const rawOpts = req.opts;
            if (rawOpts !== undefined && (!rawOpts || typeof rawOpts !== 'object' || Array.isArray(rawOpts))) { refuse(peer, n, 'pipelineRun: opts must be an object'); return; }
            const o = (rawOpts ?? {}) as Record<string, unknown>;
            if (o.dryRun !== undefined && typeof o.dryRun !== 'boolean') { refuse(peer, n, 'pipelineRun: dryRun must be true or false'); return; }
            if (o.dedupeKey !== undefined && (typeof o.dedupeKey !== 'string' || !o.dedupeKey.trim())) { refuse(peer, n, 'pipelineRun: a dedupeKey must be text'); return; }
            if (o.project !== undefined && (typeof o.project !== 'string' || !o.project.trim())) { refuse(peer, n, 'pipelineRun: a project must be a directory path'); return; }
            const opts: PipelineRunOptions = {
              ...(o.dryRun === true ? { dryRun: true } : {}),
              ...(typeof o.dedupeKey === 'string' ? { dedupeKey: o.dedupeKey } : {}),
              ...(typeof o.project === 'string' ? { project: o.project } : {}),
            };
            const result = await hub!.pipelineRun(req.name, rawArgs as Record<string, unknown>, opts);
            answer(peer, n, { result: redactDeep(result) });
            return;
          }
          case 'pipelineCanRun': {
            // Whether the person may run the pipeline now: the door's own answer, under
            // `can` so its `ok` never stands in for the wire's.
            if (typeof req.name !== 'string' || !req.name.trim()) { refuse(peer, n, 'pipelineCanRun: a name is required'); return; }
            const project = typeof req.project === 'string' && req.project.trim() ? req.project : undefined;
            const can = await hub!.pipelineCanRun(req.name, project);
            answer(peer, n, { can: redactDeep(can) });
            return;
          }
          case 'pipelineEnable':
          case 'pipelineDisable': {
            // The person's own lever over a pipeline writes their `pipelines.disabled`
            // list; the brain looks the definition up in the project the caller names (or
            // among the person's and the plugins' own) and refuses a name none carries,
            // writing nothing. Its words leave this process redacted.
            if (typeof req.name !== 'string' || !req.name.trim()) { refuse(peer, n, `${req.op}: a name is required`); return; }
            if (req.project !== undefined && (typeof req.project !== 'string' || !req.project.trim())) { refuse(peer, n, `${req.op}: a project must be a directory path`); return; }
            const project = typeof req.project === 'string' ? req.project : undefined;
            const fate = req.op === 'pipelineDisable'
              ? await hub!.pipelineDisable(req.name, project)
              : await hub!.pipelineEnable(req.name, project);
            if ('refused' in fate) refuse(peer, n, redactSecrets(fate.refused));
            else answer(peer, n);
            return;
          }
          case 'pipelineNew': {
            // A stub definition in the person's own files: the brain holds the name to the
            // pipeline grammar, refuses a name a file already carries with that file, and
            // writes `<host state>/pipelines/<name>.yaml`. Its words leave redacted.
            if (typeof req.name !== 'string' || !req.name.trim()) { refuse(peer, n, 'pipelineNew: a name is required'); return; }
            if (req.project !== undefined && (typeof req.project !== 'string' || !req.project.trim())) { refuse(peer, n, 'pipelineNew: a project must be a directory path'); return; }
            const project = typeof req.project === 'string' ? req.project : undefined;
            const made = await hub!.pipelineNew(req.name, project);
            if ('refused' in made) refuse(peer, n, redactSecrets(made.refused));
            else answer(peer, n);
            return;
          }
          case 'pipelineRemove': {
            // A definition removed from the person's own files only: the brain looks the
            // definition up in the project the caller names (or among the person's and the
            // plugins' own), refuses a project's or a plugin's with the file to edit, and
            // removes the person's file alone. Its words leave this process redacted.
            if (typeof req.name !== 'string' || !req.name.trim()) { refuse(peer, n, 'pipelineRemove: a name is required'); return; }
            if (req.project !== undefined && (typeof req.project !== 'string' || !req.project.trim())) { refuse(peer, n, 'pipelineRemove: a project must be a directory path'); return; }
            const project = typeof req.project === 'string' ? req.project : undefined;
            const removed = await hub!.pipelineRemove(req.name, project);
            if ('refused' in removed) refuse(peer, n, redactSecrets(removed.refused));
            else answer(peer, n);
            return;
          }
          case 'pipelineRecover': {
            // The pickup sweep: the brain resumes the open pipeline runs from its own
            // record, under its own voice. The reply names the sessions it resumed, or the
            // runs it held out in its own words (a changed agent file, a record with no
            // hash). The daemon also runs the same sweep at boot; this is a client's poke.
            const swept = await hub!.pipelineRecover();
            if ('refused' in swept) refuse(peer, n, redactSecrets(swept.refused));
            else answer(peer, n, { recovered: redactDeep(swept.recovered) });
            return;
          }
          case 'scheduleAdd': {
            // A schedule is the person's act: the brain records trust in its agent file
            // before the entry lands. A bad line, zone, project or record is its own words.
            const spec = scheduleSpec(req.spec);
            if (typeof spec === 'string') { refuse(peer, n, spec); return; }
            const added = await hub!.scheduleAdd(spec);
            if ('refused' in added) refuse(peer, n, redactSecrets(added.refused));
            else answer(peer, n, { id: added.id });
            return;
          }
          case 'scheduleRemove': {
            if (!id) { refuse(peer, n, 'scheduleRemove: an id is required'); return; }
            const removed = await hub!.scheduleRemove(id);
            if ('refused' in removed) refuse(peer, n, redactSecrets(removed.refused));
            else answer(peer, n);
            return;
          }
          case 'scheduleList': {
            // The entries are the person's own file and the daemon's state; the text they
            // carry is redacted like every line that leaves this process.
            answer(peer, n, { schedules: redactDeep(await hub!.scheduleList()) });
            return;
          }
          case 'schedulePause':
          case 'scheduleResume': {
            // The person's own pause lever writes their `schedules.disabled` list, never
            // the shared entry file; the brain trims and holds the id to the entry-id
            // grammar, and an id no entry carries stays named until resume.
            if (!id) { refuse(peer, n, `${req.op}: an id is required`); return; }
            const fate = req.op === 'schedulePause' ? await hub!.schedulePause(id) : await hub!.scheduleResume(id);
            if ('refused' in fate) refuse(peer, n, redactSecrets(fate.refused));
            else answer(peer, n);
            return;
          }
          case 'triggersList': {
            // The bindings are the person's own config; the text they carry is redacted
            // like every line that leaves this process.
            answer(peer, n, { triggers: redactDeep(await hub!.triggersList()) });
            return;
          }
          case 'triggersPause':
          case 'triggersResume': {
            // The person's own pause lever writes `triggers.<rule>.paused` in their config;
            // the brain trims the rule name and holds it to the plain-word grammar.
            const rule = typeof req.rule === 'string' ? req.rule : '';
            if (!rule) { refuse(peer, n, `${req.op}: a rule name is required`); return; }
            const fate = req.op === 'triggersPause' ? await hub!.triggersPause(rule) : await hub!.triggersResume(rule);
            if ('refused' in fate) refuse(peer, n, redactSecrets(fate.refused));
            else answer(peer, n);
            return;
          }
          case 'triggersRemove': {
            // A binding taken out of the person's config: the brain trims the rule name
            // and holds it to the same grammar a pause holds it to.
            const rule = typeof req.rule === 'string' ? req.rule : '';
            if (!rule) { refuse(peer, n, 'triggersRemove: a rule name is required'); return; }
            const fate = await hub!.triggersRemove(rule);
            if ('refused' in fate) refuse(peer, n, redactSecrets(fate.refused));
            else answer(peer, n);
            return;
          }
          case 'rename': {
            if (!id) { refuse(peer, n, 'rename: an id is required'); return; }
            if (typeof req.title !== 'string') { refuse(peer, n, 'rename: a title is required'); return; }
            const renamed = await hub!.rename(id, req.title);
            if ('refused' in renamed) refuse(peer, n, redactSecrets(renamed.refused));
            else answer(peer, n);
            return;
          }
          case 'moveToProject': {
            if (!id) { refuse(peer, n, 'moveToProject: an id is required'); return; }
            const project = typeof req.project === 'string' && req.project ? req.project : null;
            const moved = await hub!.moveToProject(id, project);
            if ('refused' in moved) refuse(peer, n, redactSecrets(moved.refused));
            else answer(peer, n);
            return;
          }
          case 'remove': {
            if (!id) { refuse(peer, n, 'remove: an id is required'); return; }
            const removed = await hub!.remove(id);
            if ('refused' in removed) refuse(peer, n, redactSecrets(removed.refused));
            else answer(peer, n);
            return;
          }
          case 'archive': {
            if (!id) { refuse(peer, n, 'archive: an id is required'); return; }
            const archived = await hub!.archive(id);
            if ('refused' in archived) refuse(peer, n, redactSecrets(archived.refused));
            else answer(peer, n);
            return;
          }
          case 'unarchive': {
            if (!id) { refuse(peer, n, 'unarchive: an id is required'); return; }
            const unarchived = await hub!.unarchive(id);
            if ('refused' in unarchived) refuse(peer, n, redactSecrets(unarchived.refused));
            else answer(peer, n);
            return;
          }
          case 'newSession': {
            // A fresh session of the brain's own, answered with the id the client names it
            // by. The carry is the chat the client left (its history, turn, verb and drawn
            // rows); a malformed one is refused by name before the brain sees it.
            const carry = sessionCarry(req.carry);
            if (typeof carry === 'string') { refuse(peer, n, carry); return; }
            const made = await hub!.newSession(carry);
            answer(peer, n, { id: made.id });
            return;
          }
          case 'close': {
            // The session's end: `park` writes it, releases its lock and is refused while
            // it still has work; `clear` writes it closed; `parent` stops its children.
            if (!id) { refuse(peer, n, 'close: an id is required'); return; }
            const kind = req.kind === 'park' || req.kind === 'clear' ? req.kind : null;
            if (!kind) { refuse(peer, n, 'close: kind must be park or clear'); return; }
            const closed = await hub!.close(id, kind);
            if ('refused' in closed) refuse(peer, n, redactSecrets(closed.refused));
            else answer(peer, n);
            return;
          }
          case 'fork': {
            // The branch is the brain's: the copy is built from its conversation, never
            // shipped from a client. The reply names the row it made by its id alone; a
            // branch's title is its own, read where the branch is drawn.
            if (!id) { refuse(peer, n, 'fork: an id is required'); return; }
            const kind = req.kind === 'fork' || req.kind === 'btw' ? req.kind : null;
            if (!kind) { refuse(peer, n, 'fork: kind must be fork or btw'); return; }
            const text = typeof req.text === 'string' ? req.text : undefined;
            const forked = await hub!.fork(id, kind, text);
            if ('refused' in forked) refuse(peer, n, redactSecrets(forked.refused));
            else answer(peer, n, { id: forked.id });
            return;
          }
          case 'persist': {
            // The session as it stands now is written; a session the daemon does not run is
            // refused in the verb's own name.
            if (!id) { refuse(peer, n, 'persist: an id is required'); return; }
            const kept = await hub!.persist(id);
            if ('refused' in kept) refuse(peer, n, redactSecrets(kept.refused));
            else answer(peer, n);
            return;
          }
          case 'openSession': {
            // A saved session is opened on the brain under its own id: the file read, the
            // lock taken, the conversation restored. The screen draws it by that id.
            if (!id) { refuse(peer, n, 'openSession: an id is required'); return; }
            const opened = await hub!.openSession(id);
            if ('refused' in opened) refuse(peer, n, redactSecrets(opened.refused));
            else answer(peer, n, { ...(opened.takenBack ? { takenBack: true } : {}), ...(opened.draft !== undefined ? { draft: opened.draft } : {}) });
            return;
          }
          case 'show': {
            // The conversation the client draws now moves the brain's on-screen pointer —
            // what result toasts and the wake rules read, and what sees an end at its
            // landing. `end: false` is a cover over it or a chat closed: what lands stays
            // unread. A closed or unknown id is refused; a client that has drawn another
            // one since drops the refusal or the acceptance alike.
            if (!id) { refuse(peer, n, 'show: an id is required'); return; }
            const claim = (req as { end?: unknown }).end;
            const shown = await hub!.show(id, claim === false ? { end: false } : claim === true ? { end: true } : undefined);
            if ('refused' in shown) refuse(peer, n, redactSecrets(shown.refused));
            else {
              // The peer draws this conversation now: it is the presence a dead terminal's
              // disconnect clears (`peerLeft`).
              peer.shown = id;
              answer(peer, n);
            }
            return;
          }
          case 'compact': {
            // `/compact`: the conversation's own compaction. Acceptance only — the end is
            // a turn-end on the stream.
            if (!id) { refuse(peer, n, 'compact: an id is required'); return; }
            const compacted = await hub!.compact(id);
            if ('refused' in compacted) refuse(peer, n, redactSecrets(compacted.refused));
            else answer(peer, n);
            return;
          }
          case 'btw': {
            // `/btw`: the aside runs in the conversation; its block and answer are rows.
            if (!id) { refuse(peer, n, 'btw: an id is required'); return; }
            if (typeof req.text !== 'string' || !req.text.trim()) { refuse(peer, n, 'btw: a question is required'); return; }
            const aside = await hub!.btw(id, req.text);
            if ('refused' in aside) refuse(peer, n, redactSecrets(aside.refused));
            else answer(peer, n);
            return;
          }
          case 'setCwd': {
            // The person's `/cd`: the shell's directory moves on the brain, held to the
            // roots by real path; the answer names where it is now.
            if (!id) { refuse(peer, n, 'setCwd: an id is required'); return; }
            const target = cdTarget(req.target);
            if (typeof target === 'string') { refuse(peer, n, target); return; }
            const moved = await hub!.setCwd(id, target);
            if ('refused' in moved) refuse(peer, n, redactSecrets(moved.refused));
            else answer(peer, n, { cwd: moved.cwd });
            return;
          }
          case 'completePath': {
            // A path word's completion — the read-only listing seam the `/cd` and shell-
            // mode completers read a directory through: the word as typed, resolved
            // against the conversation's own shell directory. The wall (a word never
            // reads as a flag, never walks out of the roots) is the brain's own door
            // (`LocalBrainClient` runs the chat field's completer), so this case carries
            // the frame's shape alone; every string of the answer leaves redacted like
            // every line of this process.
            if (!id) { refuse(peer, n, 'completePath: an id is required'); return; }
            const word = req.word;
            if (typeof word !== 'string') { refuse(peer, n, 'completePath: the word is required'); return; }
            const got = await hub!.completePath(id, word, req.dirsOnly === true);
            if (got.ok === 'refused') { refuse(peer, n, redactSecrets(got.error)); return; }
            answer(peer, n, redactDeep({ candidates: got.candidates, names: got.names, cwd: got.cwd }));
            return;
          }
          case 'startChild': {
            // A child the person starts: the brain schedules it, gives it its slot and runs
            // its first turn. The reply names the node a later message and a stop reach.
            // This is the most powerful verb that carries no `origin` claim: the spec's
            // `by: 'person'` and its journal line are the client's word for the person's
            // own voice, taken as a claim and never as proof — one more case of the
            // records that stop the accident, not a same-user process that forges them.
            if (!id) { refuse(peer, n, 'startChild: an id is required'); return; }
            const spec = startChildSpec(req.spec);
            if (typeof spec === 'string') { refuse(peer, n, spec); return; }
            const started = await hub!.startChild(id, spec);
            if ('refused' in started) refuse(peer, n, redactSecrets(started.refused));
            else answer(peer, n, { node: started.node });
            return;
          }
          case 'children': {
            // The children a conversation runs and the ones that ended: a read, redacted
            // like every line that leaves this process.
            if (!id) { refuse(peer, n, 'children: an id is required'); return; }
            answer(peer, n, { children: redactDeep(await hub!.children(id)) });
            return;
          }
          case 'tellChild': {
            // A message to a child that stayed after its answer.
            if (!id) { refuse(peer, n, 'tellChild: an id is required'); return; }
            if (typeof req.node !== 'string' || !req.node) { refuse(peer, n, 'tellChild: a child is required'); return; }
            if (typeof req.text !== 'string') { refuse(peer, n, 'tellChild: a message is required'); return; }
            const told = await hub!.tellChild(id, req.node, req.text);
            if ('refused' in told) refuse(peer, n, redactSecrets(told.refused));
            else answer(peer, n);
            return;
          }
          case 'stopChild': {
            // A child's subtree, or — a null node — every child of the conversation.
            if (!id) { refuse(peer, n, 'stopChild: an id is required'); return; }
            if (req.node !== null && typeof req.node !== 'string') { refuse(peer, n, 'stopChild: node must be a child or null'); return; }
            const stopped = await hub!.stopChild(id, req.node as string | null);
            if ('refused' in stopped) refuse(peer, n, redactSecrets(stopped.refused));
            else answer(peer, n);
            return;
          }
          case 'closeChild': {
            // A child's subtree ENDS: refused while anything in it works.
            if (!id) { refuse(peer, n, 'closeChild: an id is required'); return; }
            if (typeof req.node !== 'string' || !req.node) { refuse(peer, n, 'closeChild: a child is required'); return; }
            const closed = await hub!.closeChild(id, req.node);
            if ('refused' in closed) refuse(peer, n, redactSecrets(closed.refused));
            else answer(peer, n, closed.said ? { said: closed.said } : {});
            return;
          }
          case 'memory': {
            // The person's memory as `/memory` reads it: a read of the files.
            if (!id) { refuse(peer, n, 'memory: an id is required'); return; }
            answer(peer, n, { memory: redactDeep(await hub!.memory(id)) });
            return;
          }
          case 'forgetMemory': {
            // `/memory forget`: the named facts' files are removed in their scopes.
            if (!id) { refuse(peer, n, 'forgetMemory: an id is required'); return; }
            const facts = memoryFacts(req.facts, false);
            if (typeof facts === 'string') { refuse(peer, n, facts); return; }
            const forgotten = await hub!.forgetMemory(id, facts as Array<{ scope: 'global' | 'project'; id: string }>);
            if ('refused' in forgotten) refuse(peer, n, redactSecrets(forgotten.refused));
            else answer(peer, n);
            return;
          }
          case 'acceptMemory': {
            // `/memory accept`: the hash the listing showed is recorded for each fact.
            if (!id) { refuse(peer, n, 'acceptMemory: an id is required'); return; }
            const facts = memoryFacts(req.facts, true);
            if (typeof facts === 'string') { refuse(peer, n, facts); return; }
            const accepted = await hub!.acceptMemory(id, facts as Array<{ scope: 'global' | 'project'; id: string; hash: string }>);
            if ('refused' in accepted) refuse(peer, n, redactSecrets(accepted.refused));
            else answer(peer, n);
            return;
          }
          case 'usage': {
            // `/usage`: the report body the session's home knows — the same body the
            // chat's `/usage` draws, its words one home (src/assistant/usage-command.ts).
            // Read-only — it runs no turn and writes nothing. The reply carries the body
            // as the LINES a face draws and whole, redacted like every line that leaves
            // this process.
            if (!id) { refuse(peer, n, 'usage: an id is required'); return; }
            try {
              const text = await hub!.usage(id, typeof req.arg === 'string' ? req.arg : '');
              answer(peer, n, usageReply(redactSecrets(text)));
            } catch (e) {
              refuse(peer, n, redactSecrets(e instanceof Error ? e.message : String(e)));
            }
            return;
          }
          case 'note': {
            // A line the screen says into the conversation: display only, and redacted
            // here like every line a client hands the brain.
            if (!id) { refuse(peer, n, 'note: an id is required'); return; }
            if (typeof req.text !== 'string' || !req.text.trim()) { refuse(peer, n, 'note: a line is required'); return; }
            const noted = await hub!.note(id, redactSecrets(req.text));
            if ('refused' in noted) refuse(peer, n, redactSecrets(noted.refused));
            else answer(peer, n);
            return;
          }
          case 'pluginNote': {
            // A plugin's news into a conversation: held to a running turn's end there.
            if (!id) { refuse(peer, n, 'pluginNote: an id is required'); return; }
            if (typeof req.text !== 'string' || !req.text.trim()) { refuse(peer, n, 'pluginNote: a line is required'); return; }
            const noted = await hub!.pluginNote(id, redactSecrets(req.text));
            if ('refused' in noted) refuse(peer, n, redactSecrets(noted.refused));
            else answer(peer, n);
            return;
          }
          case 'setDraft': {
            // The chat's field, as the session keeps it; not drawn, so nothing is reported.
            if (!id) { refuse(peer, n, 'setDraft: an id is required'); return; }
            if (typeof req.text !== 'string') { refuse(peer, n, 'setDraft: text is required'); return; }
            const kept = await hub!.setDraft(id, req.text);
            if ('refused' in kept) refuse(peer, n, redactSecrets(kept.refused));
            else answer(peer, n);
            return;
          }
          case 'retire': {
            // The screen left this conversation; the brain decides park-now or park-later.
            if (!id) { refuse(peer, n, 'retire: an id is required'); return; }
            const retired = await hub!.retire(id);
            if ('refused' in retired) refuse(peer, n, redactSecrets(retired.refused));
            else {
              // A screen that says it left draws nothing more: a later disconnect must not
              // read a stale conversation as its own presence.
              if (peer.shown === id) peer.shown = null;
              answer(peer, n);
            }
            return;
          }
          case 'attachImage': {
            // The person attached an image: the PATH crosses the socket, never the bytes.
            // The brain reads the file, checks it and keeps the ref; a path it cannot read
            // as an image is refused in the loader's own words.
            if (!id) { refuse(peer, n, 'attachImage: an id is required'); return; }
            if (typeof req.path !== 'string' || !req.path.trim()) { refuse(peer, n, 'attachImage: a path is required'); return; }
            const attached = await hub!.attachImage(id, req.path);
            if ('refused' in attached) refuse(peer, n, redactSecrets(attached.refused));
            else answer(peer, n, { image: attached.n });
            return;
          }
          case 'askConfirm': {
            // A y/n the chat's own flows open (the `/agent` and `/skill` trust question):
            // parked here, settled by whichever client holds the ask, and told to every
            // client on the `ask-done` event so the flow that asked goes on wherever the
            // answer came from.
            const request = req.request as { title?: unknown; line?: unknown; hint?: unknown } | undefined;
            if (!request || (['title', 'line', 'hint'] as const).some((f) => typeof request[f] !== 'string')) {
              refuse(peer, n, 'askConfirm: its title, line and hint are required'); return;
            }
            const name = req.name === 'skill' ? 'skill' : 'agent';
            // Nothing waits on the promise tail here: the flow that asked is told when the
            // ask settles — `ask-done`, whoever settles it — while a park that cannot even
            // begin (a conversation nothing names) is refused on the reply, in the verb's
            // own words.
            void hub!.askConfirm(id, { title: request.title as string, line: request.line as string, hint: request.hint as string }, name)
              .catch(() => {});
            answer(peer, n);
            return;
          }
          case 'askUser': {
            // The chat's own question wizard: parked on the brain, its identity on the read
            // side and the `ask` event. Whoever holds the ask answers it; the reply carries
            // the state the wizard settled with. A shape the brain cannot run is refused by
            // name before it reaches the conversation — and a second question while one
            // waits is handed back in the verb's own name, carrying nothing away.
            if (!id) { refuse(peer, n, 'askUser: an id is required'); return; }
            const questions = askQuestions(req.questions);
            if (typeof questions === 'string') { refuse(peer, n, questions); return; }
            try {
              answer(peer, n, { state: redactDeep(await hub!.askUser(id, questions)) });
            } catch (e) {
              const why = e instanceof Error ? e.message : String(e);
              refuse(peer, n, redactSecrets(why.startsWith('askUser') ? why : `askUser: ${why}`));
            }
            return;
          }
          case 'enqueue': {
            const voice = personVoice('enqueue', req.origin);
            if (voice) { refuse(peer, n, voice); return; }
            hub!.enqueue(id, typeof req.text === 'string' ? req.text : '');
            answer(peer, n);
            return;
          }
          case 'setScreen': {
            // What the person's screens show now, uploaded by the client that draws them.
            // It is never a message and never the journal's: the brain keeps it for this
            // conversation's request ends. A screen that arrives before the conversation
            // has a turn is stored under the client's id and read when the turn builds.
            if (!id) { refuse(peer, n, 'setScreen: an id is required'); return; }
            const items = screenItems(req.items);
            if (typeof items === 'string') { refuse(peer, n, items); return; }
            hub!.setScreen(id, items);
            answer(peer, n);
            return;
          }
          case 'screenOpened': {
            // The client's answer to an `openScreen` push, in its own words. A reply for
            // a request no one waits on (or another conversation's) settles nothing: the
            // request id is the identity a reply must present, and the waiting tool goes
            // on to its own answer or the bound.
            if (!id) { refuse(peer, n, 'screenOpened: an id is required'); return; }
            if (typeof req.request !== 'string' || !req.request) { refuse(peer, n, 'screenOpened: the request is required'); return; }
            const result = screenOpenedResult(req.result);
            if (typeof result === 'string') { refuse(peer, n, result); return; }
            const screen: ScreenResult = 'ok' in result
              ? { ok: true, ...(result.deferred ? { deferred: true } : {}), text: result.text }
              : { ok: false, text: result.refused };
            if (!screenBroker.answer(id, req.request, screen)) {
              refuse(peer, n, 'screenOpened: no screen request waits for that answer');
              return;
            }
            answer(peer, n);
            return;
          }
          case 'engine': {
            // The engine state is a READ of the conversation: the plan, the prompt
            // history, the queue's texts, the auto mode and the shell's directory. It
            // leaves this process like every other line — redacted first.
            if (!id) { refuse(peer, n, 'engine: an id is required'); return; }
            answer(peer, n, { engine: redactDeep(await hub!.engine(id)) });
            return;
          }
          case 'busy': {
            // What a KILL of this daemon would end — the `serve` killers' guard: this
            // daemon's own running turns (a turn waiting on the person's answer included:
            // it is not ended), the children that run below them and the background jobs
            // that run. The rows come from the hub's live list and tree — the same reads
            // `backgroundInFlight` aggregates — `busyFacts` names what a kill ends and
            // `workInFlight` says it. The words leave redacted: a title or a command can
            // carry a secret.
            answer(peer, n, { running: redactDeep(workInFlight(busyFacts(hub!.snapshot().conversations))) });
            return;
          }
          case 'context': {
            // `/context`: the brain's own reading of how full its next request would be,
            // made where its screens, plan, summary and history are. A read, redacted like
            // every line that leaves this process.
            if (!id) { refuse(peer, n, 'context: an id is required'); return; }
            answer(peer, n, { context: redactDeep(await hub!.context(id)) });
            return;
          }
          case 'setModel': {
            // `/model`: the session's model, chosen from the config's own names; `null` is
            // the config's model. A name the config does not know is refused in the
            // picker's own words.
            if (!id) { refuse(peer, n, 'setModel: an id is required'); return; }
            if (req.model !== null && typeof req.model !== 'string') { refuse(peer, n, 'setModel: a model or null is required'); return; }
            const picked = await hub!.setModel(id, req.model as string | null);
            if ('refused' in picked) refuse(peer, n, redactSecrets(picked.refused));
            else answer(peer, n);
            return;
          }
          case 'setEffort': {
            // `/effort`: one of the current model's levels, or `null` for the model's own.
            if (!id) { refuse(peer, n, 'setEffort: an id is required'); return; }
            if (req.effort !== null && typeof req.effort !== 'string') { refuse(peer, n, 'setEffort: an effort or null is required'); return; }
            const level = await hub!.setEffort(id, req.effort as string | null);
            if ('refused' in level) refuse(peer, n, redactSecrets(level.refused));
            else answer(peer, n);
            return;
          }
          case 'shell': {
            // The person's `!command` and `!cmd &` run on the brain: its directory, its
            // roots, its process. The rows and the end go down the stream; the reply says
            // only whether the verb took the command up.
            if (!id) { refuse(peer, n, 'shell: an id is required'); return; }
            if (typeof req.cmd !== 'string') { refuse(peer, n, 'shell: a command is required'); return; }
            const took = await hub!.shell(id, req.cmd, req.background === true ? { background: true } : {});
            if ('refused' in took) refuse(peer, n, redactSecrets(took.refused));
            else answer(peer, n);
            return;
          }
          case 'jobs': {
            // The background shells of the conversation's subtree: a read, redacted like
            // every line that leaves this process (a command may carry a pasted secret).
            if (!id) { refuse(peer, n, 'jobs: an id is required'); return; }
            answer(peer, n, { jobs: redactDeep(await hub!.jobs(id)) });
            return;
          }
          case 'jobOutput': {
            // One background shell's output as its pager draws it: a read, redacted at
            // the boundary like every line that leaves this process.
            if (!id) { refuse(peer, n, 'jobOutput: an id is required'); return; }
            if (typeof req.name !== 'string' || !req.name) { refuse(peer, n, 'jobOutput: a job name is required'); return; }
            answer(peer, n, { jobOutput: redactDeep(await hub!.jobOutput(id, req.name)) });
            return;
          }
          case 'killJob': {
            // The person ends a background shell of the conversation's subtree.
            if (!id) { refuse(peer, n, 'killJob: an id is required'); return; }
            if (typeof req.name !== 'string' || !req.name) { refuse(peer, n, 'killJob: a job name is required'); return; }
            const killed = await hub!.killJob(id, req.name);
            if ('refused' in killed) refuse(peer, n, redactSecrets(killed.refused));
            else answer(peer, n);
            return;
          }
          case 'shellEnv': {
            // The world a terminal's `!!` runs in — the ONE read that carries an
            // environment, and the one reply that is not redacted: a value replaced by
            // its mark would run the person's program with a mark for its token. The
            // socket is the user's own (0600, in the host state dir).
            if (!id) { refuse(peer, n, 'shellEnv: an id is required'); return; }
            answer(peer, n, { shellEnv: await hub!.shellEnv(id) });
            return;
          }
          case 'interactiveStart': {
            // The terminal's `!!` begins: the brain holds the conversation busy from here,
            // so a background shell's wake or another client cannot take the window.
            if (!id) { refuse(peer, n, 'interactiveStart: an id is required'); return; }
            if (typeof req.line !== 'string' || !req.line.trim()) { refuse(peer, n, 'interactiveStart: a command is required'); return; }
            const started = await hub!.interactiveStart(id, req.line);
            if ('refused' in started) refuse(peer, n, redactSecrets(started.refused));
            else {
              answer(peer, n);
              // The run belongs to this peer: its departure arms the bounded release. A
              // pending release from an earlier start is dropped — this run is alive.
              forgetInteractive(id);
              const owned = interactiveOwners.get(peer) ?? new Set<string>();
              owned.add(id);
              interactiveOwners.set(peer, owned);
            }
            return;
          }
          case 'recordInteractive': {
            // The terminal's `!!` came back: its recording lands on the brain as data,
            // with the same block, journal lines and follow-up ask an in-process run
            // leaves. The upload's shape is checked by name before the brain sees it.
            if (!id) { refuse(peer, n, 'recordInteractive: an id is required'); return; }
            const record = interactiveRecord(req.record);
            if (typeof record === 'string') { refuse(peer, n, record); return; }
            const landed = await hub!.recordInteractive(id, record);
            if ('refused' in landed) refuse(peer, n, redactSecrets(landed.refused));
            else { answer(peer, n); forgetInteractive(id); }
            return;
          }
          case 'interactiveAbort': {
            // The terminal's run did not return a recording: let the conversation go. The
            // reason is the terminal's own words, kept out of the journal — it never ran
            // here — and redacted on the refusal path like every line.
            if (!id) { refuse(peer, n, 'interactiveAbort: an id is required'); return; }
            const aborted = await hub!.interactiveAbort(id, typeof req.reason === 'string' ? req.reason : '');
            if ('refused' in aborted) refuse(peer, n, redactSecrets(aborted.refused));
            else { answer(peer, n); forgetInteractive(id); }
            return;
          }
          case 'setAutoMode': {
            // The three rungs the picker cycles, and nothing else: a mode the chat cannot
            // draw is refused by name before the brain sees it.
            if (!id) { refuse(peer, n, 'setAutoMode: an id is required'); return; }
            if (typeof req.mode !== 'string' || !(AUTO_CYCLE as readonly string[]).includes(req.mode)) {
              refuse(peer, n, 'setAutoMode: mode must be ask, reads or all'); return;
            }
            const set = await hub!.setAutoMode(id, req.mode as AutoMode);
            if ('refused' in set) refuse(peer, n, redactSecrets(set.refused));
            else answer(peer, n);
            return;
          }
          case 'holdQueue':
          case 'releaseQueue': {
            // ⇥'s hold on the person's own queued messages, and its let-go: the brain's
            // queue, so a client's copy of the screen is never the truth of what waits
            // where.
            if (!id) { refuse(peer, n, `${req.op}: an id is required`); return; }
            const moved = await (req.op === 'holdQueue' ? hub!.holdQueue(id) : hub!.releaseQueue(id));
            if ('refused' in moved) refuse(peer, n, redactSecrets(moved.refused));
            else answer(peer, n);
            return;
          }
          case 'takeBackLast': {
            // ↑'s exit: the line comes back to the client and leaves the brain's queue.
            // It crosses a socket, so it is redacted first, like every other line.
            if (!id) { refuse(peer, n, 'takeBackLast: an id is required'); return; }
            const taken = await hub!.takeBackLast(id);
            if ('refused' in taken) refuse(peer, n, redactSecrets(taken.refused));
            else answer(peer, n, { text: taken.text === null ? null : redactSecrets(taken.text) });
            return;
          }
          case 'takeBackAllOwn': {
            // ↑'s other exit: EVERY own queued line back at once, in order. Each crosses a
            // socket, so the list is redacted first, like every other line.
            if (!id) { refuse(peer, n, 'takeBackAllOwn: an id is required'); return; }
            const takenAll = await hub!.takeBackAllOwn(id);
            if ('refused' in takenAll) refuse(peer, n, redactSecrets(takenAll.refused));
            else answer(peer, n, { ownTexts: takenAll.texts === null ? null : redactDeep(takenAll.texts) });
            return;
          }
          case 'restoreQueue': {
            // A failed run's exit: the whole queue back to the field, in order.
            if (!id) { refuse(peer, n, 'restoreQueue: an id is required'); return; }
            const restored = await hub!.restoreQueue(id);
            if ('refused' in restored) refuse(peer, n, redactSecrets(restored.refused));
            else answer(peer, n, { texts: redactDeep(restored.texts) });
            return;
          }
          case 'pushPrompt': {
            // A `/command` the chat ran itself joins the conversation's ↑/↓ history here,
            // so the session saves it and a reconnect still offers it. The verb records
            // the person's own line and starts no turn.
            if (!id) { refuse(peer, n, 'pushPrompt: an id is required'); return; }
            if (typeof req.line !== 'string') { refuse(peer, n, 'pushPrompt: a line is required'); return; }
            const pushed = await hub!.pushPrompt(id, req.line);
            if ('refused' in pushed) refuse(peer, n, redactSecrets(pushed.refused));
            else answer(peer, n);
            return;
          }
          case 'resume': {
            // The person's own words into a LIVING session: idle → a turn, working → the
            // queue, and a closed or unknown session is refused in the verb's own words.
            // The origin is the caller's, but the answer is the daemon's: only the
            // person's voice resumes, never a plugin's and never a model-run process's.
            if (!id) { refuse(peer, n, 'resume: an id is required'); return; }
            if (req.origin === undefined) { refuse(peer, n, 'resume: origin must be person, plugin or model-shell'); return; }
            const voice = personVoice('resume', req.origin);
            if (voice) { refuse(peer, n, voice); return; }
            const resumed = await hub!.resume(id, typeof req.text === 'string' ? req.text : '', 'person');
            if ('refused' in resumed) refuse(peer, n, redactSecrets(resumed.refused));
            else answer(peer, n);
            return;
          }
          case 'post': {
            // Outside data into a living session: framed as a plugin's message by the
            // conversation itself (`frameItem`), never the person's words. A plugin writes
            // it; a model-run process is refused, as it is for `resume`.
            if (!id) { refuse(peer, n, 'post: an id is required'); return; }
            const voice = dataVoice('post', req.origin);
            if (voice) { refuse(peer, n, voice); return; }
            const posted = await hub!.post(id, typeof req.text === 'string' ? req.text : '', 'plugin');
            if ('refused' in posted) refuse(peer, n, redactSecrets(posted.refused));
            else answer(peer, n);
            return;
          }
          case 'pluginCall': {
            // One half of a plugin calling the other (`Plugin.call`, src/loader/plugin.ts):
            // the verb names the plugin, its call word and the arguments, and this routes
            // them into that plugin's own `call` hook — the pair the daemon holds for it
            // (`brainApis`). What the hook returns is the reply's `value`, redacted like
            // every line that leaves this process; a hook that throws is answered in its
            // own message, and a plugin this daemon carries no hook of says so by name.
            const name = typeof req.plugin === 'string' ? req.plugin : '';
            const api = brainApis[name];
            const plugin = plugins.find((p) => p.name === name);
            if (!api || !plugin) { refuse(peer, n, `no plugin «${name}» is loaded here`); return; }
            if (!plugin.call) { refuse(peer, n, `«${name}» takes no such calls`); return; }
            try {
              const value = await plugin.call(api, typeof req.call === 'string' ? req.call : '', req.args);
              answer(peer, n, { value: redactDeep(value) });
            } catch (e) {
              refuse(peer, n, redactSecrets(`«${name}» call failed: ${e instanceof Error ? e.message : String(e)}`));
            }
            return;
          }
          default:
            // A verb the wire does not carry is answered by name — never dropped in silence.
            refuse(peer, n, `${String(req.op ?? 'that')} is unavailable over the daemon`);
        }
      } catch (e) {
        refuse(peer, n, redactSecrets(e instanceof Error ? e.message : String(e)));
      }
    };

    // `Bun.listen` creates the socket, so the umask is what makes it 0600 from birth — the
    // chmod below states it for a file that already existed. The umask is process-wide and
    // is put back at once; a file creation elsewhere in this window is the listener's own.
    const umask = process.umask(0o177);
    let server: ReturnType<typeof Bun.listen>;
    try {
      server = Bun.listen({
      unix: socket,
      socket: {
        open(conn) {
          // One peer's outbound lines, and how many bytes of them wait. A snapshot push is
          // dropped rather than queued once the queue is past `PEER_QUEUE_MAX_BYTES`: a peer
          // that stopped reading is behind, and the next snapshot carries the whole state
          // anyway — one fresh frame goes out when the queue drains. Every other line
          // (events, replies) is queued whatever the queue holds.
          const queue: Uint8Array[] = [];
          let queuedBytes = 0;
          let gone = false;
          // A refused handshake's line is the last thing this connection hears or says:
          // once it is written the socket ends, and no frame behind it is read.
          let refused = false;
          // A snapshot push was dropped for this peer while it was behind: one fresh frame
          // goes out when its queue is empty.
          let resendSnapshot = false;
          const enqueue = (line: string): void => { const bytes = Buffer.from(`${line}\n`); queue.push(bytes); queuedBytes += bytes.length; };
          const flush = (): void => {
            while (!gone && queue.length) {
              const head = queue[0]!;
              const written = conn.write(head);
              if (written >= head.length) { queuedBytes -= head.length; queue.shift(); continue; }
              if (written > 0) { queue[0] = head.subarray(written); queuedBytes -= written; }
              return;
            }
            if (!gone && !refused && resendSnapshot && !stopping && hub) {
              // Caught up: the read side as it stands now, on top of what was queued.
              resendSnapshot = false;
              peer.sendSnapshot(JSON.stringify({ push: 'snapshot', snapshot: redactDeep(hub.snapshot()) } satisfies WirePush));
              return;
            }
            if (refused && !gone) { gone = true; peers.delete(peer); conn.end(); }
          };
          const peer: Peer = {
            wants: { snapshot: false, events: false },
            greeted: false,
            shown: null,
            // A push is dropped once the daemon is stopping; a reply to a request is not.
            send: (line) => { if (gone || refused || stopping) return; enqueue(line); flush(); },
            // A snapshot is the whole state rebuilt from nothing: a peer that is behind
            // takes the next one instead of a queue of stale ones.
            sendSnapshot: (line) => {
              if (gone || refused || stopping) return;
              if (queuedBytes >= PEER_QUEUE_MAX_BYTES) { resendSnapshot = true; return; }
              enqueue(line); flush();
            },
            reply: (line) => { if (gone) return; enqueue(line); flush(); },
            close: () => { refused = true; flush(); },
          };
          peers.add(peer);
          // One streaming decoder here too: a character split across two chunks is
          // completed by the next one rather than read as two broken halves.
          const decoder = new TextDecoder();
          const splitter = new LineSplitter((line) => { if (!refused) void handle(peer, line); });
          conn.data = {
            feed: (d) => splitter.feed(decoder.decode(d, { stream: true })),
            flush,
            // A connection leaving is a CLIENT leaving, never the work ending: its frames,
            // its queue and its place in the broadcast go; the brain runs on — its turns,
            // its mirror and its sessions' locks stay — and nothing of it is closed here.
            // The one exception is a `!!` window it owned: that run is released after a
            // bounded grace if no client comes back for it (`peerLeft`).
            leave: () => {
              if (gone) return;
              gone = true;
              queue.length = 0;
              queuedBytes = 0;
              resendSnapshot = false;
              peers.delete(peer);
              peerLeft(peer);
            },
          };
        },
        data(conn, d) { conn.data?.feed(d); },
        drain(conn) { conn.data?.flush(); },
        close(conn) { conn.data?.leave(); },
        error(conn) { conn.data?.leave(); },
      },
      });
    } finally {
      process.umask(umask);
    }
    // The person's own account only, as every file the host keeps: the socket is 0600.
    fs.chmodSync(socket, 0o600);
    console.error(`flow-assist serve: listening on ${socket}`);
    // The daemon's memory record (src/assistant/memory-telemetry.ts): a sample line every
    // half minute beside the settings and a heap snapshot at each rung the process crosses.
    installMemoryTelemetry({ role: 'daemon', dir: stateDir, say: (line) => console.error(line) });

    // The schedule tick: the registry is read every interval, and the start's own tick
    // covers a window the machine slept through. A tick that throws is one line, never a
    // dead daemon; the interval is unref'd so it bounds nothing but its own work.
    const runScheduleTick = (): void => {
      if (stopping) return;
      void hub!.tickSchedules().catch((e) => {
        console.error(redactSecrets(`schedules: ${e instanceof Error ? e.message : String(e)}`));
      });
    };
    // The pickup sweep at boot: a daemon that was re-opened after a crash resumes the runs
    // its own record says were still open. The same sweep is the client's poke after a
    // crash re-open (`pipelineRecover`), and it runs before the first schedule tick so a
    // resumed run holds its lane before a catch-up asks for one.
    void hub!.pipelineRecover().then((swept) => {
      if ('refused' in swept) console.error(redactSecrets(`pipelineRecover: ${swept.refused}`));
      else if (swept.recovered.length) console.error(`pipelineRecover: resumed ${swept.recovered.length} run(s)`);
    }).catch((e) => {
      console.error(redactSecrets(`pipelineRecover: ${e instanceof Error ? e.message : String(e)}`));
    });
    // The one-time migration out of the old schedules registry runs before the first tick:
    // the entries it writes are the ones the tick reads. It runs only while no mark exists
    // and the registry file is there; a refused pass says so and leaves the mark unwritten.
    if (registryMigrationDue()) {
      // The agent files each row names are resolved with the live config (for
      // `shell.roots`) and the plugins loaded above, as a launch resolves them.
      const migrated = migrateSchedulesRegistry(Date.now(), {
        config,
        plugins: agentPluginsOf(plugins, { builtins: BUILTIN_PLUGINS, disabled: new Set(), untrusted: [] }),
      });
      if (!migrated.ok) console.error(redactSecrets(`schedules: migration: ${migrated.message}`));
      else if (migrated.entries > 0) console.error(`schedules: migrated ${migrated.entries} entry(ies) from the registry, ${migrated.definitions} definition(s)`);
    }
    runScheduleTick();
    scheduleTimer = setInterval(runScheduleTick, SCHEDULE_TICK_MS);
    (scheduleTimer as unknown as { unref?(): void }).unref?.();

    // ── the one way out
    // A termination signal runs the brain's ordered shutdown once and then ends this
    // process; nothing else here ends it (a client's death is a client's). The handlers stay
    // until the shutdown has run, and the signal is re-raised at the end, so the wait status
    // names it and nothing is swallowed.
    const signals = ['SIGTERM', 'SIGHUP', 'SIGINT'] as const;
    const handlers = Object.fromEntries(signals.map((sig) => [sig, () => shutdown(sig)])) as Record<(typeof signals)[number], () => void>;
    function shutdown(signal: (typeof signals)[number]): void {
      // A second signal, or one of another kind, lands on the same one shutdown. Our
      // listeners stay until it has run — a signal arriving while it runs is absorbed, not
      // left to take the process mid-shutdown — and go just before the signal is re-raised.
      if (stopping) return;
      stopping = true;
      // What is running now, read before the close empties the registry: a turn, a
      // `!command`, a slash command — a child's as well as a session's. A run parked on a
      // y/n or on an answer from its parent never unwinds (the shutdown answers neither),
      // so waiting on it would only burn the deadline.
      const settling: Conversation[] = [];
      const walk = (c: Conversation): void => {
        if (c.busy && !c.confirm && !c.parentAsk) settling.push(c);
        for (const child of c.children) walk(child);
      };
      for (const c of brain.registry.live()) walk(c);
      // The ordered shutdown of the one brain (src/assistant/brain.ts): every background
      // shell killed, every session saved and its lock released, each child's stop-line
      // written, every run in flight aborted with `exit` as its stop key, and the mirror
      // stopped last. A pending y/n is left pending — it is nobody's to answer here.
      brain.closeAll('server');
      const deadline = Date.now() + SETTLE_MAX_MS;
      const finish = (): void => {
        for (const sig of signals) process.off(sig, handlers[sig]);
        // The schedule interval goes with the daemon: no tick may launch into a closing brain.
        if (scheduleTimer) { clearInterval(scheduleTimer); scheduleTimer = null; }
        // A snapshot frame waiting at the end of its window goes with it too.
        snapshotPush.stop();
        // The name goes with the daemon: the next `serve` binds afresh, and no lock is
        // left behind to be taken over as stale.
        try { server.stop(true); } catch { /* the listener is already down */ }
        try { fs.unlinkSync(socket); } catch { /* already gone */ }
        releaseLock(stateDir, DAEMON_SOCKET, token);
        // Not swallowed: with no listener of ours left the signal ends the process and the
        // wait status names it; a listener someone else still holds makes the exit plain.
        if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
        else process.exit(0);
      };
      // A run the abort cut off writes its closing lines as it unwinds: a model request's
      // in a microtask, a command's once its child is reaped (or after `runShell`'s close
      // grace). Let them land before the signal takes the process, and stop waiting at the
      // deadline so a run that cannot unwind never holds the exit.
      const settle = (): void => {
        if (settling.some((c) => c.busy) && Date.now() < deadline) { setTimeout(settle, SETTLE_POLL_MS); return; }
        finish();
      };
      settle();
    }
    for (const sig of signals) process.on(sig, handlers[sig]);
  } catch (e) {
    releaseLock(stateDir, DAEMON_SOCKET, token);
    try { fs.unlinkSync(socket); } catch { /* never bound */ }
    throw e;
  }
}

// ─── the stop
// `flow-assist serve --stop` stops the one daemon by name: the lock names its pid, a name
// guard keeps a reused pid from being signalled, and the wait for the lock's release is
// bounded. SIGTERM is the whole mechanism — the daemon's own ordered shutdown does the
// stopping (see `serve` above). The lock is never written or unlinked here: a stale one
// stays for the next `serve`'s takeover rules.
export type StopOutcome =
  | { kind: 'stopped'; pid: number }
  | { kind: 'none' }
  | { kind: 'timeout'; pid: number }
  | { kind: 'failed'; error: string };

export interface StopOptions {
  // The name a pid carries, for the guard before any signal; a test's own seam.
  procName?: (pid: number) => string | null;
  // How long the lock's release is waited for, in ~50 ms polls.
  waitMs?: number;
}

// The daemon's ordered shutdown saves and unlocks its sessions before it exits, so the
// lock's release lags the signal by about a second.
const STOP_WAIT_MS = 2_000;
const STOP_POLL_MS = 50;

// What `ps` answers, as the part this module reads; the default is the real `ps`.
type PsRun = (command: string, args: string[]) => { status: number | null; stdout?: string | Buffer | null; error?: Error };

// The command line a pid was started with: the arguments `ps` reports (`args=`), never its
// `comm=` — macOS cuts `comm` to `MAXCOMLEN` (16 characters), which truncates an installed
// binary's path to something that proves nothing. The first word of `args=` is the full exec
// path. A pid `ps` cannot read answers null, and no signal follows.
export function processName(pid: number, read: PsRun = (command, args) => spawnSync(command, args, { encoding: 'utf8', timeout: 2_000 })): string | null {
  const r = read('ps', ['-p', String(pid), '-o', 'args=']);
  if (r.error || r.status !== 0) return null;
  const line = String(r.stdout ?? '').trim();
  return line || null;
}

// The daemon's program as the guard reads it. The FIRST word is the executable's path: a
// compiled `flow-assist` names itself there, and the `serve` word it was started with says
// it is the daemon rather than an interactive run on a stale lock. A source run is the
// runtime's pid, which may carry its own flags before the entry script, so its runtime and
// the entry script stand anywhere after the first word beside the `serve` word. Every other
// first word names an executable, which is this program by the FILE it points at: a
// versioned install behind a symlink is re-executed under the real file's name (`detachArgv`)
// and is ours whatever that file is called. A command that merely spells either name (`vim
// src/cli.ts serve`, `tool --prefix=/x/flow-assist serve`) never has a runtime first, and a
// file of its own under any name is another program.
const DAEMON_BINARY = /(^|\/)flow-assist$/;
const DAEMON_ENTRY = /(^|\/)src\/cli\.ts$/;
const DAEMON_RUNTIME = /(^|\/)(bun|node)$/;

// The same FILE is the same program whatever its path is spelled or its file is called:
// both names resolve to their real file and are compared whole. A path that no longer
// resolves — the daemon outlives a deleted binary — proves nothing and is not ours.
function sameProgramFile(execPath: string): boolean {
  if (!execPath) return false;
  try {
    return fs.realpathSync(execPath) === fs.realpathSync(process.execPath);
  } catch {
    return false;
  }
}

function namesDaemon(name: string): boolean {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.includes('serve')) return false;
  const first = words[0] ?? '';
  if (DAEMON_RUNTIME.test(first)) return words.some((word) => DAEMON_ENTRY.test(word));
  return DAEMON_BINARY.test(first) || sameProgramFile(first);
}

export async function stopDaemon(stateDir: string, opts: StopOptions = {}): Promise<StopOutcome> {
  const file = lockPath(stateDir, DAEMON_SOCKET);
  const procName = opts.procName ?? processName;
  try {
    const holder = readLock(file);
    if (!holder || !Number.isInteger(holder.pid) || holder.pid <= 0) return { kind: 'none' };
    const pid = holder.pid;
    // The lock's pid is the only identity: this very process, a dead one, or one that does
    // not name this program is not a daemon this command may stop (a reused pid is left
    // alone, and no signal ever reaches the stop itself).
    if (pid === process.pid) return { kind: 'none' };
    if (!defaultPidAlive(pid)) return { kind: 'none' };
    const name = procName(pid);
    if (!name || !namesDaemon(name)) return { kind: 'none' };
    try {
      process.kill(pid, 'SIGTERM');
    } catch (e) {
      // Gone between the liveness check and the signal: nothing is running.
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') return { kind: 'none' };
      throw e;
    }
    // The release is the lock's disappearance or a holder pid change — never a re-write
    // and never an unlink of our own.
    const deadline = Date.now() + (opts.waitMs ?? STOP_WAIT_MS);
    for (;;) {
      const now = readLock(file);
      if (!now || now.pid !== pid) return { kind: 'stopped', pid };
      if (Date.now() >= deadline) return { kind: 'timeout', pid };
      await new Promise((r) => setTimeout(r, STOP_POLL_MS));
    }
  } catch (e) {
    return { kind: 'failed', error: redactSecrets(e instanceof Error ? e.message : String(e)) };
  }
}

// ─── the detached raise
// `flow-assist serve --detach` raises the one daemon and returns: the same program is
// re-executed with `serve` as a detached child (its own session, so the terminal's SIGHUP
// never reaches it) whose stdio is APPENDED to `<stateDir>/flow-assist.serve.log` — a pipe
// to a parent that is leaving would kill the writer. The parent reports only once the
// socket answers, so "listening" is never a guess. A live holder of the lock that names a
// daemon and answers its socket already is the goal state: no second daemon is raised. Any
// other holder — a recycled pid, a daemon still binding its socket — falls through to the
// spawn, whose own lock refusal is the honest failure.
export type DetachOutcome =
  | { kind: 'started'; pid: number; socket: string }
  | { kind: 'running'; pid: number; socket: string }
  | { kind: 'failed'; error: string; log: string };

export interface DetachOptions {
  // How long the socket is waited for, in milliseconds (`DETACH_POLL_MS` is the poll).
  deadlineMs?: number;
  // The socket probe, the spawn and the child's environment: a test drives the outcomes
  // without a real daemon.
  answers?: (socket: string) => Promise<boolean>;
  spawnChild?: (argv: string[], log: string) => DetachChild;
  env?: NodeJS.ProcessEnv;
  // The held lock's pid name, as `stopDaemon` reads it: a test drives a name without
  // depending on this host's processes.
  procName?: (pid: number) => string | null;
}

// The child a raise hands back: only what the wait reads — its pid, `unref` (the child
// must not keep this program alive) and the two events that end the wait early.
// `node:child_process`'s ChildProcess fits it as is; a test's fake has the same shape.
export interface DetachChild {
  readonly pid?: number;
  unref(): void;
  on(event: 'exit' | 'error', listener: (...args: any[]) => void): unknown;
}

export interface DetachSpawnOptions {
  detached: true;
  stdio: ['ignore', 'ignore', number];
  env: NodeJS.ProcessEnv;
}

export type DetachSpawn = (command: string, args: string[], options: DetachSpawnOptions) => DetachChild;

const DETACH_DEADLINE_MS = 5_000;
const DETACH_POLL_MS = 50;

// The virtual filesystem a compiled binary's modules live in (`src/loader/install-root.ts`).
const inBundle = (dir: string): boolean => dir.includes('bunfs') || dir.includes('~BUN');

// The command that raises a daemon of the SAME program: a compiled binary re-runs itself
// with `serve`; a source run is its runtime (`bun`) with the entry script and `serve`. Both
// carry the `serve` word the stop's name guard reads.
export function detachArgv(program: { execPath: string; dirname: string } = { execPath: process.execPath, dirname: import.meta.dirname }): string[] {
  if (inBundle(program.dirname)) return [program.execPath, 'serve'];
  return [program.execPath, path.resolve(program.dirname, '../cli.ts'), 'serve'];
}

// The detached child: the log is opened for appending (0600) and closed in this process
// once the child has its own copy; nothing here truncates it, so what a daemon said before
// it died is still there to read.
export function spawnDetached(argv: string[], log: string, opts: { env?: NodeJS.ProcessEnv; spawn?: DetachSpawn } = {}): DetachChild {
  // The state dir is made first: on a fresh machine (a first start from the model's shell)
  // the log's directory may not exist yet, and a daemon that failed would have no log to
  // name. It is the host's own directory: 0700, as every directory the host keeps.
  fs.mkdirSync(path.dirname(log), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(log, 'a', 0o600);
  try {
    try { fs.fchmodSync(fd, 0o600); } catch { /* platform without chmod semantics */ }
    return (opts.spawn ?? spawn)(argv[0]!, argv.slice(1), { detached: true, stdio: ['ignore', 'ignore', fd], env: opts.env ?? process.env });
  } finally {
    fs.closeSync(fd); // the child has its own copy
  }
}

export async function startDetachedDaemon(stateDir: string, opts: DetachOptions = {}): Promise<DetachOutcome> {
  const socket = path.join(stateDir, DAEMON_SOCKET);
  const log = path.join(stateDir, DAEMON_SERVE_LOG);
  const answers = opts.answers ?? daemonAnswers;
  const procName = opts.procName ?? processName;
  try {
    // A live holder of the lock is a daemon only when it is one by name AND its socket
    // answers: a recycled pid or a daemon still taking its first breath (the lock is taken
    // before the socket is bound) is not "already running". Both fall through to the
    // spawn, whose own lock refusal is the honest failure — never a TUI on a local brain.
    const held = readLock(lockPath(stateDir, DAEMON_SOCKET));
    if (held && Number.isInteger(held.pid) && held.pid > 0 && defaultPidAlive(held.pid)) {
      const name = procName(held.pid);
      if (name && namesDaemon(name) && await answers(socket)) {
        return { kind: 'running', pid: held.pid, socket };
      }
    }
    const spawnChild = opts.spawnChild ?? ((argv: string[], logPath: string) => spawnDetached(argv, logPath, opts.env === undefined ? {} : { env: opts.env }));
    const child = spawnChild(detachArgv(), log);
    // A child that ends before the socket answers is the honest failure, said at once
    // instead of holding the wait for the whole deadline: `error` is a command that never
    // started, `exit` a process that ended.
    let ended: string | null = null;
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => { ended ??= signal ? `exited (${signal})` : `exited (exit ${code ?? 0})`; });
    child.on('error', (e: Error) => { ended ??= `could not start (${e.message})`; });
    // The child outlives this program: the wait below is this parent's, never a handle the
    // child needs to stay alive.
    child.unref();
    const deadline = Date.now() + (opts.deadlineMs ?? DETACH_DEADLINE_MS);
    for (;;) {
      // "Listening" means the socket answered.
      if (await answers(socket)) {
        // The pid is the lock's (the holder that answered), the child's own while the lock
        // is not readable yet, and 0 only when neither names one.
        const holder = readLock(lockPath(stateDir, DAEMON_SOCKET));
        const pid = holder && Number.isInteger(holder.pid) && holder.pid > 0 ? holder.pid : child.pid ?? 0;
        return { kind: 'started', pid, socket };
      }
      if (ended) return { kind: 'failed', error: redactSecrets(`the daemon ${ended} before answering on ${socket}`), log };
      if (Date.now() >= deadline) return { kind: 'failed', error: redactSecrets(`the daemon did not answer on ${socket} within ${opts.deadlineMs ?? DETACH_DEADLINE_MS} ms`), log };
      await new Promise((r) => setTimeout(r, DETACH_POLL_MS));
    }
  } catch (e) {
    // A log that cannot be opened, a probe that throws: the failure in its own words, never
    // a success. The log is named, its contents never quoted.
    return { kind: 'failed', error: redactSecrets(e instanceof Error ? e.message : String(e)), log };
  }
}

// The carry a `newSession` may bring: the chat the client leaves, as plain data. A field
// of the wrong kind is refused by name, never handed to the brain as half a carry.
export function sessionCarry(raw: unknown): NewSessionCarry | string | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'newSession: carry must be an object';
  const c = raw as Record<string, unknown>;
  const out: NewSessionCarry = {};
  if (c.prompts !== undefined) {
    if (!Array.isArray(c.prompts) || !c.prompts.every((p) => typeof p === 'string')) return 'newSession: carry.prompts must be a list of lines';
    out.prompts = c.prompts as string[];
  }
  if (c.turn !== undefined) {
    if (typeof c.turn !== 'number' || !Number.isInteger(c.turn) || c.turn < 0) return 'newSession: carry.turn must be a whole number';
    out.turn = c.turn;
  }
  if (c.verb !== undefined) {
    if (typeof c.verb !== 'string') return 'newSession: carry.verb must be a word';
    out.verb = c.verb;
  }
  if (c.drawnRows !== undefined) {
    if (c.drawnRows !== null && (!Array.isArray(c.drawnRows) || !c.drawnRows.every((r) => !!r && typeof r === 'object' && !Array.isArray(r)))) {
      return 'newSession: carry.drawnRows must be the rows the chat drew';
    }
    out.drawnRows = c.drawnRows as NewSessionCarry['drawnRows'];
  }
  if (c.scope !== undefined) {
    const scope = scopeSpec(c.scope, 'newSession');
    if (typeof scope === 'string') return scope;
    out.scope = scope;
  }
  return out;
}

// What a `send` may carry besides the text: the two flags the surface names and the
// `/skill` body (plain data, the model reads it as the message) — R20. Anything else a
// host-only call site passes is refused by name, never dropped in silence.
function sendOpts(raw: unknown): { steered?: boolean; fromInbox?: boolean; skill?: SkillSend } | string {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'send: opts must be an object';
  const opts: { steered?: boolean; fromInbox?: boolean; skill?: SkillSend } = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key === 'steered' || key === 'fromInbox') {
      // The wire refuses a wrong kind rather than reading it as false: a flag sent as a
      // string is a caller bug, and silencing it would send the message the other way.
      if (typeof value !== 'boolean') return `send: opts.${key} must be true or false`;
      if (value) opts[key] = true;
      continue;
    }
    if (key === 'skill') {
      const skill = skillOf(value, 'send: skill must carry its id, source, path, hash and framed body');
      if (typeof skill === 'string') return skill;
      opts.skill = skill;
      continue;
    }
    return `send opts.${key} is unavailable over the daemon`;
  }
  return opts;
}

// A child the person starts, as the wire states it: the shape `Conversation.startChild`
// takes. A field of the wrong kind is refused by name, never handed to the brain as
// half a spec.
export function startChildSpec(raw: unknown): StartChildSpec | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'startChild: the spec is required';
  const c = raw as Record<string, unknown>;
  if (c.kind !== 'task' && c.kind !== 'subagent') return 'startChild: kind must be task or subagent';
  if (typeof c.label !== 'string' || !c.label) return 'startChild: a label is required';
  if (typeof c.prompt !== 'string' || !c.prompt) return 'startChild: a prompt is required';
  if (typeof c.journalLine !== 'string' || !c.journalLine) return 'startChild: its journal line is required';
  const spec: StartChildSpec = { kind: c.kind, label: c.label, prompt: c.prompt, journalLine: c.journalLine };
  if (c.summary !== undefined) { if (typeof c.summary !== 'string') return 'startChild: summary must be text'; spec.summary = c.summary; }
  // `head` is still accepted for an older client and ignored: the child's task is its
  // first message and the preloaded bodies ride its system prompt.
  if (c.head !== undefined && typeof c.head !== 'string') return 'startChild: head must be text';
  if (c.preloadText !== undefined) { if (typeof c.preloadText !== 'string') return 'startChild: preloadText must be text'; spec.preloadText = c.preloadText; }
  if (c.model !== undefined) { if (typeof c.model !== 'string') return 'startChild: model must be a word'; spec.model = c.model; }
  if (c.writes !== undefined) {
    if (c.writes !== 'ask' && c.writes !== 'allow' && c.writes !== 'deny') return 'startChild: writes must be ask, allow or deny';
    spec.writes = c.writes;
  }
  if (c.toolGroups !== undefined) {
    if (!Array.isArray(c.toolGroups) || c.toolGroups.some((g) => typeof g !== 'string')) return 'startChild: toolGroups must be words';
    spec.toolGroups = c.toolGroups as string[];
  }
  if (c.skills !== undefined) {
    if (!Array.isArray(c.skills)) return 'startChild: skills must carry id, source, path and hash';
    const skills: PreloadedSkill[] = [];
    for (const k of c.skills) {
      const skill = preloadedSkillOf(k, 'startChild: skills must carry id, source, path and hash');
      if (typeof skill === 'string') return skill;
      skills.push(skill);
    }
    spec.skills = skills;
  }
  if (c.agent !== undefined) {
    const a = c.agent as Record<string, unknown> | null;
    if (!a || typeof a !== 'object' || (['id', 'hash', 'source'] as const).some((f) => typeof a[f] !== 'string')) return 'startChild: agent must carry its id, hash and source';
    spec.agent = a as StartChildSpec['agent'];
  }
  if (c.autoMode !== undefined) {
    if (c.autoMode !== null && !(AUTO_CYCLE as readonly string[]).includes(String(c.autoMode))) return 'startChild: autoMode must be ask, reads or all';
    spec.autoMode = c.autoMode as StartChildSpec['autoMode'];
  }
  if (c.scope !== undefined) {
    const scope = scopeSpec(c.scope, 'startChild');
    if (typeof scope === 'string') return scope;
    spec.scope = scope;
  }
  return spec;
}

// A resolved scope as the wire states it — what a child start and a fresh session both
// carry. A field of the wrong kind is refused by name, the refusal prefixed with the verb
// it came from.
export function scopeSpec(raw: unknown, where: string): ResolvedScope | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return `${where}: scope must be a resolved scope`;
  const s = raw as Record<string, unknown>;
  if (typeof s.name !== 'string' || !s.name) return `${where}: scope.name must be a word`;
  if (!Array.isArray(s.tools) || s.tools.some((t) => typeof t !== 'string')) return `${where}: scope.tools must be words`;
  if (s.skills !== 'none' && s.skills !== 'listed' && s.skills !== 'preload') return `${where}: scope.skills must be none, listed or preload`;
  if (!Array.isArray(s.preload) || s.preload.some((p) => typeof p !== 'string')) return `${where}: scope.preload must be words`;
  if (!Array.isArray(s.drop) || s.drop.some((d) => typeof d !== 'string' || !(DROP_PARTS as readonly string[]).includes(d))) return `${where}: scope.drop must name prompt parts`;
  if (s.model !== undefined && typeof s.model !== 'string') return `${where}: scope.model must be a word`;
  if (s.auto !== null && !(AUTO_CYCLE as readonly string[]).includes(String(s.auto))) return `${where}: scope.auto must be ask, reads or all`;
  if (s.writes !== null && s.writes !== 'ask' && s.writes !== 'allow' && s.writes !== 'deny') return `${where}: scope.writes must be ask, allow or deny`;
  return {
    name: s.name,
    tools: [...(s.tools as string[])],
    skills: s.skills as ResolvedScope['skills'],
    preload: [...(s.preload as string[])],
    drop: [...(s.drop as ResolvedScope['drop'])],
    ...(s.model !== undefined ? { model: s.model as string } : {}),
    auto: s.auto as ResolvedScope['auto'],
    writes: s.writes as ResolvedScope['writes'],
  };
}

// The fields a `/skill` body carries, as `SkillSend` declares them.
const SKILL_FIELDS = ['id', 'source', 'path', 'hash', 'framed'] as const satisfies readonly (keyof SkillSend)[];

// One skill body off the wire: every field is a string, and the shape is `protocol.ts`'s
// own `SkillSend` — the daemon's validation and the type cannot name different fields.
function skillOf(value: unknown, why: string): SkillSend | string {
  const skill = value as Record<string, unknown> | null;
  if (!skill || typeof skill !== 'object' || SKILL_FIELDS.some((f) => typeof skill[f] !== 'string')) return why;
  return {
    id: skill.id as string,
    source: skill.source as string,
    path: skill.path as string,
    hash: skill.hash as string,
    framed: skill.framed as string,
  };
}

// The fields a preloaded skill carries with a child start, as `StartChildSpec.skills`
// declares them (`PreloadedSkill` without the body): the skill's id, the kind of its source,
// the file it was read from and the hash of what was read. The body itself rides the prompt,
// never this list, so `framed` is not asked for here.
const PRELOADED_SKILL_FIELDS = ['id', 'source', 'path', 'hash'] as const satisfies readonly (keyof PreloadedSkill)[];

// One preloaded skill off the wire: every field a string, and the shape `protocol.ts`'s
// `StartChildSpec['skills']` — the daemon's validation and the type cannot name different
// fields. `scope` is the scope that named the skill, when one did.
function preloadedSkillOf(value: unknown, why: string): PreloadedSkill | string {
  const skill = value as Record<string, unknown> | null;
  if (!skill || typeof skill !== 'object' || PRELOADED_SKILL_FIELDS.some((f) => typeof skill[f] !== 'string')) return why;
  if (skill.scope !== undefined && typeof skill.scope !== 'string') return why;
  return {
    id: skill.id as string,
    source: skill.source as string,
    path: skill.path as string,
    hash: skill.hash as string,
    ...(skill.scope !== undefined ? { scope: skill.scope as string } : {}),
  };
}
