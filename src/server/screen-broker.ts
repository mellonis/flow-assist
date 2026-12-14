// The brain's half of `openScreen` (src/runtime/screens.ts is the client's): a push to
// the client that draws the screens, and the answer that client gives in its own words.
//
// The request carries an opaque id, and a reply is taken only by the request it names,
// for the conversation it was raised in: a late answer from a client that lost its turn
// settles nothing (`false`), and the waiting `ui_open` goes on until its own answer or
// the bound. Silence gives the brain NO verdict — the client may have taken the screen
// and answered nothing (a web twin whose hook returns nothing has none to give its
// loader). The words then name the screen and whose face owns it, and claim nothing
// about it: never a fabricated "opened", never a "not opened" nobody said.
import { redactSecrets } from '../assistant/secrets.js';
import type { WorkOwner } from '../runtime/background-work.js';
import type { ScreenResult } from '../runtime/screens.js';
import { parseScreenId } from '../runtime/screen-id.js';
import { restartCost, startedHHMM } from '../runtime/daemon-compare.js';

// One open request, as it crosses the event stream. `plugin` is the screen's key
// (`<plugin>:<screen>`), and `request` is what the client echoes back.
export interface OpenScreenEvent {
  type: 'openScreen';
  id: string;
  request: string;
  plugin: string;
  params: Record<string, unknown>;
}

// How long a waiting tool gives a client that is attached but silent. Bounded so a
// broken client cannot hold a turn open forever; a screen is not worth more than a few
// seconds of a person's answer.
export const SCREEN_REPLY_MS = 10_000;

// The daemon's loader facts (`serve` keeps the live handles, src/server/daemon.ts): when
// the daemon booted — the time every skip is stamped with — and why its loader skipped
// each plugin, in the loader's own words (never rewritten). The wire form of the load
// report is built from the same handles; a refusal consults them as it words itself.
export interface DaemonSkips {
  startedAt: string;
  skipped: ReadonlyMap<string, string>;
}

// The one shared words helper (and the words it makes are a contract): the coaching line
// a refusal gains when the name it refused is a plugin the daemon's own loader skipped at
// boot — the cause in the loader's own words, the time the daemon skipped it, the fix
// and what that fix costs. A name no skip explains gains no line at all: a refusal
// unrelated to staleness is never decorated. The name may be a screen key or a qualified
// tool (`<plugin>:<name>`); the plugin it names is what is matched.
export function skippedCoach(skips: DaemonSkips | undefined, requested: string): string {
  if (!skips) return '';
  const name = parseScreenId(requested)?.plugin ?? requested;
  const why = skips.skipped.get(name);
  return why === undefined ? '' : `${name} is not loaded — skipped at ${startedHHMM(skips.startedAt)}: ${why}. Ask the person to run \`serve --restart\`${restartCost}.`;
}

export interface ScreenBrokerDeps {
  // How many clients are listening for events right now. Zero is a client that is not
  // reachable — the turn gets a refusal at once.
  clients: () => number;
  // The conversation id this client knows the work by.
  idOf: (owner: WorkOwner) => string;
  // Pushes the event to every listening client (the door redacts it).
  push: (ev: OpenScreenEvent) => void;
  // A test's shorter bound, or the production one.
  waitMs?: number;
  // The daemon's loader facts: the NO_CLIENT/no-answer texts name the daemon's own skip
  // for a plugin it skipped at boot. Absent — where there is no daemon, or no facts — the
  // texts are as they always were.
  skips?: DaemonSkips;
}

export interface ScreenBroker {
  // Asks the client that draws the screens to open `plugin`; resolves with what it says.
  request(owner: WorkOwner | undefined, plugin: string, params: Record<string, unknown>): Promise<ScreenResult>;
  // The client's answer. True when it settled the request it names, false when the
  // answer belongs to no waiting request or to another conversation.
  answer(id: string, request: string, result: ScreenResult): boolean;
}

interface Waiting {
  id: string;
  resolve: (result: ScreenResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

const NO_CLIENT = 'Not opened: the client is not reachable — no window is attached to the brain.';
const NO_OWNER = 'Not opened: this work belongs to no conversation the client draws.';
// Silence is not a verdict: the words name the screen and whose face owns it, and claim
// nothing about whether it opened — the screen lives on whichever face draws it, and
// only that face can say what it did with the request. Every listening client is asked;
// none answered.
const noAnswer = (plugin: string) => `No verdict on ${plugin}: no client answered in time — the screen lives on whichever face draws it, and the brain claims nothing about whether it opened.`;

export function createScreenBroker(d: ScreenBrokerDeps): ScreenBroker {
  const waits = new Map<string, Waiting>();
  let seq = 0;

  return {
    request: async (owner, plugin, params) => {
      if (!owner) return { ok: false, text: NO_OWNER };
      let id: string;
      try { id = d.idOf(owner); } catch { return { ok: false, text: NO_OWNER }; }
      if (!id) return { ok: false, text: NO_OWNER };
      // The daemon's own skip, said under the refusal when it explains the plugin this
      // request names; '' leaves the texts exactly as they are.
      const coach = skippedCoach(d.skips, plugin);
      const refusal = (text: string) => (coach ? `${text}\n${coach}` : text);
      if (d.clients() <= 0) return { ok: false, text: refusal(NO_CLIENT) };

      const request = `screen-${++seq}`;
      const result = new Promise<ScreenResult>((resolve) => {
        const timer = setTimeout(() => {
          waits.delete(request);
          resolve({ ok: false, text: refusal(noAnswer(plugin)) });
        }, d.waitMs ?? SCREEN_REPLY_MS);
        (timer as unknown as { unref?(): void }).unref?.();
        waits.set(request, { id, resolve, timer });
      });
      try {
        d.push({ type: 'openScreen', id, request, plugin, params });
      } catch (e) {
        const waiting = waits.get(request);
        if (waiting) { clearTimeout(waiting.timer); waits.delete(request); }
        return { ok: false, text: `Not opened: the client could not be reached — ${e instanceof Error ? e.message : String(e)}.` };
      }
      return result;
    },

    answer: (id, request, result) => {
      const waiting = waits.get(request);
      // A reply for a request no one waits on, or for another conversation, is dropped:
      // first answer wins, and the request id is what proves which one it is.
      if (!waiting || waiting.id !== id) return false;
      clearTimeout(waiting.timer);
      waits.delete(request);
      // The client's words are the model's words, through the one choke point a socket
      // line passes: a secret that reached a screen never reaches the model.
      waiting.resolve({ ...result, text: redactSecrets(result.text) });
      return true;
    },
  };
}
