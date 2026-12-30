// Plugin «core»: base commands (view/quit/back/clear/config/cache/help) and the
// help modal (components.help). Commands are a bare dispatcher over the app-glue
// (ctx); there are almost no view components: the host keeps only the `help`
// modal and `views.help` — a plugin brings its own views.

import { chatHoldsKeys } from '../loader/registry.js';
import { HELP_KEY } from '../views/hints.js';
import type { Make } from '../loader/plugin.js';
import type { Plugin } from '../loader/plugin.js';
import type { PluginApi } from '../runtime/plugin-api.js';
// The seam is typed against the host services, so a rename of the answer channel is a
// type error here, never a silent `?? []`.
import type { HostServices } from '../runtime/services.js';

// The app-glue dispatched to by core commands. All members are optional because a
// plugin command may be merged with a base command of the same name, or the host
// may not provide every glue method.
interface CoreCtx {
  setView?(view: string): void;
  showMessage?(msg: string): void;
  onExit?(): void;
  back?(): void;
  clearCache?(): void;
  runConfigCommand?(arg: string): void;
  runCacheCommand?(arg: string): void;
  setHelpModal?(open: boolean): void;
}

type BuildCoreParams = {
  renders: Record<string, unknown>;
  config: Record<string, unknown>;
  make: Make;
};

export function buildCorePlugin({ renders, config, make }: BuildCoreParams): Plugin {
  // `name` is in the shape too: PluginShape requires it, and `make` re-injects it
  // (the make arg wins) — harmless, just satisfies the type.
  return make('core', {
    name: 'core',
    commands: [
      { name: 'quit', run: (ctx) => (ctx as CoreCtx).onExit?.() },
      { name: 'clear', run: (ctx) => { (ctx as CoreCtx).clearCache?.(); (ctx as CoreCtx).showMessage?.('Cache cleared'); } },
      { name: 'config', run: (ctx, arg) => (ctx as CoreCtx).runConfigCommand?.(arg ?? '') },
      { name: 'cache', run: (ctx, arg) => (ctx as CoreCtx).runCacheCommand?.(arg ?? '') },
      { name: 'help', run: (ctx) => (ctx as CoreCtx).setHelpModal?.(true) },
    ],
    // The host's hotkeys (commandLine/quit/back/…) live in HOST_DEFAULT_KEYS — core
    // keeps its own `keys` field empty.
    keys: {},
    // The host's base views.
    views: {
      help: renders.help,
      reminder: renders.reminder,
    },
    components: {
      // Help — a self-sufficient modal on core: owns its state and input. Opened by
      // the :help command (via ctx.setHelpModal). Esc closes it wherever the keyboard
      // is; `q` closes it at its own door, while a letter at the focused chat's field
      // stays the field's. It is a consumer: 180 when open (over the chat's 150, under
      // the reminder's 200), 0 otherwise.
      help: (api) => {
        const { ui, host } = api as PluginApi;
        return function HelpModal() {
          const { width, height } = host.useTerminalSize();
          const [helpModal, setHelpModalState] = ui.useState(false);
          // The mini key dialog over the help: `?` opens it, Esc or `?` closes it and
          // every other key is swallowed while it is up.
          const [keyHelp, setKeyHelp] = ui.useState(false);
          const setHelpModal = (open: boolean) => { setHelpModalState(open); if (!open) setKeyHelp(false); };
          // The key rows are the plugins' `keycaps` answers AT THE MOMENT the help
          // opened — the state it was called from, which its own handler then freezes
          // (it eats every key). A string per answer, as the footer composes them; the
          // view lists the ones that act and says the list is scoped. Read once per
          // open, so a background change beneath cannot move the list mid-read — and
          // the chat's own copy of the help (drawn over the chat while it is open)
          // reads the SAME snapshot from `store.help`.
          const openedHints = ui.useRef<string[] | null>(null);
          if (!helpModal) openedHints.current = null;
          else openedHints.current ??= (host.services as unknown as HostServices).keycapHints?.() ?? [];
          host.useInputHandler({
            mode: 'consume',
            // 180 while the help draws: above the chat's 150, so Esc reaches the help
            // first whatever the chat focus, and below the reminder's 200, whose Esc
            // dismisses it first. A closed modal intercepts nothing (0).
            priority: (ui) => ui.cmdOpen ? 0 : (helpModal ? 180 : 0),
            handler: (key) => {
              if (!helpModal) return false;
              const help = key.name === HELP_KEY && !key.ctrl && !key.meta;
              // The key dialog holds the keyboard: Esc or `?` closes it, every other
              // key is swallowed.
              if (keyHelp) {
                if (key.name === 'escape' || help) { setKeyHelp(false); host.notify(); }
                return true;
              }
              // Esc is the help's over the typing: it closes it wherever the keyboard
              // is, and the keyboard stays with its holder.
              if (key.name === 'escape') { setHelpModal(false); return true; }
              // With the keyboard its own, `q` closes and every other key is the
              // modal's swallow. With the chat's keys held, what is not Esc is the
              // typing — `q` is a letter and goes into the field, while the help reads
              // on above it.
              if (chatHoldsKeys(host.store)) return false;
              if (help) { setKeyHelp(true); host.notify(); return true; }
              if (key.name === 'q') { setHelpModal(false); return true; }
              // PgUp/PgDn and the wheel are the scroll box's — it hears them before this
              // race.
              return true;
            },
          });
          host.store.help = { setHelpModal, helpModal, keyHints: openedHints.current ?? [], keyHelp };
          if (!helpModal) return null;
          return (host.viewRegistry.help as (p: Record<string, unknown>) => unknown)({ width, height, theme: host.config.theme, helpOpen: helpModal, commands: host.commandRegistry, keys: host.keys, keyHints: openedHints.current, keyHelp });
        };
      },
      // Reminder — a centered, top-most NON-blocking banner (like keycaps), driven
      // by services.reminder (set by the `remind` tool's timer, cleared by the
      // App-bound dismissReminder). It consumes ONLY the close keys (Esc/Enter) so
      // it never hijacks the keyboard — every other key falls through to whatever
      // was active. Priority 200 beats the modals (180) so it truly sits on top;
      // the renderer uses zIndex 20 (keycaps is 10) for the same reason.
      reminder: (api) => {
        const { ui, host } = api as PluginApi;
        const sx = host.services as { reminder?: string | null; dismissReminder?: () => void };
        return function Reminder() {
          const { width, height } = host.useTerminalSize();
          const active = !!sx.reminder;
          host.useInputHandler({
            mode: 'consume',
            priority: () => (active ? 200 : 0),
            handler: (key) => {
              if (!active) return false;
              if (key.name === 'escape' || key.name === 'return') {
                sx.dismissReminder?.();
                return true;
              }
              return false;
            },
          });
          if (!active) return null;
          return (host.viewRegistry.reminder as (p: Record<string, unknown>) => unknown)({ width, height, theme: host.config.theme, text: sx.reminder });
        };
      },
    },
  });
}

export default buildCorePlugin;