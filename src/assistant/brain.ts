// The session brain: the registry every conversation of a host is made through and the
// mirror of its live sessions, built from plain dependencies so it lives outside React
// (registry.ts, state-file.ts). A component that draws the chat hands it its config,
// services and notifier; the one-shot prompt builds the same brain the same way.
import { ConversationRegistry } from './registry.js';
import { startStateFiles, stateSources, type StateFileInput } from './state-file.js';

export interface BrainInit {
  config: () => Record<string, unknown>;
  services: () => Record<string, unknown>;
  notify: () => void;
  // Where the sessions live; null — kept in memory, so no session file, no journal and
  // no lock, and the mirror writes nothing.
  sessionsDir: () => string | null;
  canAsk: boolean;
  pluginToken?: symbol;
  // Tool names every run of the model this brain's conversations make is not offered.
  withhold?: readonly string[];
  // Told each repeat of a failed model request, besides the log (ConversationDeps).
  retryNotice?: (line: string) => void;
  // A conversation's own screen (the daemon's uploaded one), read at request-build;
  // absent — the App's `chatContext` is one list for every conversation.
  screenOf?: (c: import('./conversation.js').Conversation) => import('./screen-context.js').ContextItem[];
  // The daemon's loader facts (src/server/screen-broker.ts): its boot time and the skips
  // its loader left in its own words — the diagnostics a `tools_load` refusal coaches
  // from. Absent where the host is not a daemon.
  daemonSkips?: import('../server/screen-broker.js').DaemonSkips;
  // One exit hook for the registry (`closeAll('exit')` at the process's exit).
  exitHook?: boolean;
}

export interface Brain {
  registry: ConversationRegistry;
  // The running config this brain's conversations read (the App's object, or a daemon's
  // own): a reload lays the live values on the same object.
  config: () => Record<string, unknown>;
  // The host's services live, as the conversations read them (a brain-side driver — the
  // pipeline launcher — reads `agentPlugins` and says a log line through the same object).
  services: () => Record<string, unknown>;
  // The mirror's writer (state-file.ts): `stop` ends it, `flushNow` ticks it once.
  stateFiles: { stop(): void; flushNow(): void };
  // Whether this brain has begun its one ordered shutdown (`closeAll`): the pipeline
  // seam reads it before letting new work in.
  closed(): boolean;
  closeAll(reason: 'exit' | 'server'): void;
}

export function createBrain(init: BrainInit): Brain {
  // The one registry of this brain: it holds the lock token that makes a session's lock
  // this host's own, what is said once for all its conversations, and the exit hook.
  const registry = new ConversationRegistry({
    config: init.config,
    services: init.services,
    notify: init.notify,
    sessionsDir: init.sessionsDir,
    canAsk: init.canAsk,
    ...(init.pluginToken !== undefined ? { pluginToken: init.pluginToken } : {}),
    ...(init.withhold !== undefined ? { withhold: init.withhold } : {}),
    ...(init.retryNotice ? { retryNotice: init.retryNotice } : {}),
    ...(init.screenOf ? { screenOf: init.screenOf } : {}),
    ...(init.daemonSkips ? { daemonSkips: init.daemonSkips } : {}),
    exitHook: init.exitHook,
  });
  // The state files a menu-bar watcher reads (state-file.ts): each live session's
  // snapshot mirrored beside its own `<id>.json`, written only when it changed. A task or
  // a subagent is a node of its session's tree, never a session of its own.
  const root = init.sessionsDir();
  const stateFiles = startStateFiles({
    dir: root,
    dirOf: (i: StateFileInput) => registry.bySession(i.id)?.homes.get(i.id) ?? root,
    sources: stateSources(registry, process.pid),
  });
  let closed = false;
  return {
    registry,
    config: init.config,
    services: init.services,
    stateFiles,
    closed: () => closed,
    // The one ordered shutdown of a brain, run once however often it is asked: a second
    // signal, a client detaching while it runs or a re-entrant call finds the work done.
    // It is the registry's own exit close, whole and in its order — every background shell
    // killed, every live conversation's last change saved and its lock released, each task
    // still counted stopped in its journal, every run in flight aborted with `exit` as its
    // stop key — and the mirror stopped after it, last. So a watcher reads the last
    // snapshot of a live session up to the moment the sessions close, and no tick ever
    // sees the empty list a close leaves behind and removes the file with it. A server
    // stopping ends its conversations the way a process leaving does; a pending y/n is
    // left as it is, never answered here.
    closeAll(reason: 'exit' | 'server'): void {
      if (closed) return;
      closed = true;
      try {
        registry.closeAll(reason === 'server' ? 'exit' : reason);
      } finally {
        stateFiles.stop();
      }
    },
  };
}
