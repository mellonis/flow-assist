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
  // One exit hook for the registry (`closeAll('exit')` at the process's exit).
  exitHook?: boolean;
}

export interface Brain {
  registry: ConversationRegistry;
  stateFiles: { stop(): void };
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
  return {
    registry,
    stateFiles,
    // The registry's synchronous exit close (`registry.closeAll`): every live
    // conversation's last change is written and its lock released, in that order, each
    // task still counted says in its journal that it stopped, and all of them close. The
    // mirror stops first, so no snapshot is written of a conversation that is closing.
    // A server stopping ends its conversations the way a process leaving does.
    closeAll(reason: 'exit' | 'server'): void {
      stateFiles.stop();
      registry.closeAll(reason === 'server' ? 'exit' : reason);
    },
  };
}
