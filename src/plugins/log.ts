// Plugin «log»: the log modal (the host's last messages). Self-sufficient: owns
// its state (open/closed) and input. Its state lives in `ui.useState`
// (a plugin may not import react directly), and `addTrigger` is taken from the
// host's registry.

import { addTrigger, chatHoldsKeys } from '../loader/registry.js';
import { keyId } from '../playback/keys.js';
import { HELP_KEY } from '../views/hints.js';
import type { Make } from '../loader/plugin.js';
import type { Plugin } from '../loader/plugin.js';
import type { PluginApi } from '../runtime/plugin-api.js';

type BuildLogParams = {
  renders: Record<string, unknown>;
  config: Record<string, unknown>;
  make: Make;
};

export function buildLogPlugin({ renders, config, make }: BuildLogParams): Plugin {
  return make('log', {
    name: 'log',
    commands: [],
    // A capital opens something big: `F` the assistant (Flow Assist), `L` the log (a plugin's board
    // would be `B`). Lower-case letters stay free for what is inside a screen.
    keys: { log: 'L' },
    // `l` opened the log and nothing on screen said so. The footer names it while
    // the log is closed — by the cap of whatever `log` is bound to now.
    usesCache: false,
    keycaps: (api) => {
      const p = (api as PluginApi).host as { keyCap?: (action: string) => string; store?: { log?: { open?: boolean } } };
      if (p.store?.log?.open) return [];
      const cap = p.keyCap?.('log') ?? '';
      return cap ? [`${cap} log`] : [];
    },
    views: { log: renders.log },
    components: {
      // The log modal — fully self-sufficient: owns its state (open/closed) and input.
      // Opened by the host via host.store.log.openLog() (from the monolithic dispatcher
      // keys.log). Esc closes it wherever the keyboard is (a consumer at 180 over the
      // chat's 150, under the reminder's 200); its letters — the key bound to `log` and
      // `q` — close it at its own door and type into a focused chat's field, the log
      // reading on beside the typing. Everything else is swallowed at its own door and
      // goes on to the chat where the chat holds the keys. Registers a consumer that is
      // 0 while closed: a closed modal intercepts nothing.
      log: (api) => {
        const { ui, host } = api as PluginApi;
        return function LogModal() {
          const { width, height } = host.useTerminalSize();
          // Inline of the tracker's useLog hook: the plugin may not import react, so
          // it reads `ui.useState` instead. `pushLog` is the host's (host.services), so
          // the log-tick re-render channel lives on the host side — here we keep only
          // the modal state.
          const [logModal, setLogModalState] = ui.useState(false);
          // The mini key dialog over the log: `?` opens it, Esc or `?` closes it and
          // every other key is swallowed while it is up.
          const [keyHelp, setKeyHelp] = ui.useState(false);
          // What the footer reads (`store.log.open`) is patched HERE, synchronously: the
          // host draws its footer before this component re-renders, so a value assigned
          // during render is one frame stale — `l log` would stay up over the open log.
          const setLogModal = (open: boolean) => {
            const store = host.store as Record<string, any>;
            store.log = { ...(store.log ?? {}), open };
            setLogModalState(open);
            if (!open) setKeyHelp(false);
            // …and the host is told, or its footer keeps the hint of the state before.
            host.notify();
          };
          host.useInputHandler({
            mode: 'consume',
            priority: (ui) => ui.cmdOpen ? 0 : (logModal ? 180 : 0),
            handler: (key) => {
              if (!logModal) return false;
              // A modifier is part of the key: the modal's own keys are the plain ones
              // (`keyId` folds Shift into a character — `L` is Shift+l — and keeps it on
              // a named key — `shift+up` is not `up`).
              const plain = keyId({ name: key.name, ctrl: key.ctrl, meta: key.meta, shift: key.shift }) === key.name;
              // The key dialog holds the keyboard: Esc or `?` closes it, every other key
              // is swallowed.
              if (keyHelp) {
                if (plain && (key.name === 'escape' || key.name === HELP_KEY)) { setKeyHelp(false); host.notify(); }
                return true;
              }
              // Esc is the log's over the typing: it closes it wherever the keyboard is,
              // and the keyboard stays with its holder.
              if (plain && key.name === 'escape') { setLogModal(false); return true; }
              // The window's own plain keys pass to the act waiting beneath them (the
              // box's own, or the view's handle).
              if (plain && ['up', 'down', 'pageup', 'pagedown', 'home', 'end', 'wheelup', 'wheeldown'].includes(key.name)) return false;
              // With the chat's keys held, what is not Esc is the typing: a letter goes
              // into the field and the log reads on beside it — the designed
              // coexistence, `L` included.
              if (chatHoldsKeys(host.store)) return false;
              // `?` opens the log's own mini key dialog.
              if (plain && key.name === HELP_KEY) { setKeyHelp(true); host.notify(); return true; }
              // At its own door the log closes by the key that opened it — whatever
              // `log` is bound to now, not a letter written here — and by q; every
              // other key is swallowed with it. A chord is a different key: while the
              // log is open it is swallowed with everything else the window does not
              // own, and reaches no consumer below.
              const mine = ([] as string[]).concat(host.keys.log ?? []);
              if (plain && (mine.includes(key.name) || key.name === 'q')) {
                setLogModal(false);
                return true;
              }
              return true;
            },
          });
          // Publish the API to the host so it can open the modal from the monolith.
          (host.store as Record<string, any>).log = {
            ...((host.store as Record<string, any>).log ?? {}),
            openLog: () => { setLogModal(true); host.notify(); },
          };
          // Trigger-open: the plugin itself knows `l` opens the log, not the host.
          addTrigger({ host, action: 'log', isOpen: () => logModal, open: () => { setLogModal(true); host.notify(); } });
          // The view runs on every render whatever is open — its hooks (the window's
          // ScrollBox handle and metrics) keep one order — and what it returns is the
          // tree the open modal shows. The log's revision is read LIVE: its buffer's
          // length stops rising at the ring's cap, and the counter is what tells the
          // window the log grew.
          const tree = (host.viewRegistry.log as (p: Record<string, unknown>) => unknown)({
            width,
            height,
            theme: host.config.theme,
            logs: (host.services as Record<string, unknown>).logs,
            revision: (host.services as { log: { revision(): number } }).log.revision(),
            keyHelp,
          });
          return logModal ? tree : null;
        };
      },
    },
  });
}

export default buildLogPlugin;