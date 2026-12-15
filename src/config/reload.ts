// `serve --reload`: the daemon re-reads its settings files and lays the values it can
// take on the running config, without touching a turn in flight. The brain's own keys
// live under `ai` and are read per request, so they apply at once; every other changed
// key is structural for the running daemon (the plugin set, the sessions' directory, the
// client's drawing) and is named for the restart the person chooses with `serve --stop`
// and `serve`.
//
// The guard's law holds here too: a settings file the host did not accept is never
// applied silently. A file that does not parse refuses the reload in the daemon's own
// words and changes nothing; the files are recorded as accepted only after the apply —
// and every touched key — succeeds, so a failed rebuild is rolled back, not half-done.
import { aiSubtreeCheck, readConfigForReload, rememberLayers, setDeep, unsetDeep } from './load.js';
import { redactSecrets, refreshSecrets } from '../assistant/secrets.js';
import { refreshToolRegistry } from '../loader/tools.js';

export interface ReloadReport {
  applied: string[];
  needsRestart: string[];
}

export type ReloadFate = ReloadReport | { refused: string };

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// The dotted keys at which two configs differ, leaves only: an object that differs in
// one child is that child's key (a whole `ai` object is never the change it reports).
function changed(a: Record<string, unknown>, b: Record<string, unknown>, prefix: string, out: string[]): void {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    const at = prefix ? `${prefix}.${key}` : key;
    const av = a[key];
    const bv = b[key];
    // A slice the runtime created and the files do not hold (`make` seeds
    // `config.plugins`) is not a setting change.
    if (av !== undefined && bv === undefined && isPlain(av) && !Object.keys(av).length) continue;
    if (av === undefined && bv !== undefined && isPlain(bv) && !Object.keys(bv).length) continue;
    if (isPlain(av) && isPlain(bv)) { changed(av, bv, at, out); continue; }
    if (JSON.stringify(av) !== JSON.stringify(bv)) out.push(at);
  }
}

// The value at a dotted key, undefined when the path does not lead to one.
const at = (o: Record<string, unknown>, key: string): unknown =>
  key.split('.').reduce<unknown>((node, part) => (isPlain(node) ? node[part] : undefined), o);

// What a reload does to `running`, the object the running brain reads. `load` and
// `rebuildTools` are the seams a test drives: the files' read and the registry rebuild.
// The reply is the CLI's own list — what took effect now, and what waits for a restart —
// or the refusal that changed nothing.
export function reloadConfig(
  running: Record<string, unknown>,
  opts: { load?: () => Record<string, unknown>; rebuildTools?: () => void } = {},
): ReloadFate {
  let next: Record<string, unknown>;
  let accept: (() => void) | null = null;
  if (opts.load) next = opts.load();
  else {
    const read = readConfigForReload();
    if (!read.ok) return { refused: read.refused };
    next = read.config;
    accept = read.accept;
  }
  const keys: string[] = [];
  changed(running, next, '', keys);
  const applied: string[] = [];
  const needsRestart: string[] = [];
  const ai = (key: string): boolean => key === 'ai' || key.startsWith('ai.');
  // The providers invariants a `config set` is refused with hold for the files a reload
  // reads: a reload that would leave the `ai` subtree incoherent is refused before
  // anything is applied, and the files are not recorded as accepted.
  if (keys.some(ai)) {
    const refused = aiSubtreeCheck(next);
    if (refused) return { refused: `reload: ${refused} — nothing was applied` };
  }
  // What each touched key held before, for the rollback a failed rebuild needs.
  const before = new Map<string, unknown>();
  for (const key of keys) {
    if (!ai(key)) { needsRestart.push(key); continue; }
    // The brain reads `ai` per request: the new value is laid on the object it reads.
    before.set(key, at(running, key));
    const value = at(next, key);
    if (value === undefined) unsetDeep(running, key);
    else setDeep(running, key, structuredClone(value));
    applied.push(key);
  }
  try {
    if (applied.length) {
      // The named secret (a new `ai.tokenEnv`) and the tool registry (a new
      // `ai.disabledTools`) are read again from the object the brain holds.
      refreshSecrets(running);
      (opts.rebuildTools ?? refreshToolRegistry)();
    }
  } catch (e) {
    // Nothing was applied: every touched key goes back, and the readers are pointed at
    // the config that worked before this command.
    for (const [key, value] of before) {
      if (value === undefined) unsetDeep(running, key);
      else setDeep(running, key, structuredClone(value));
    }
    try {
      refreshSecrets(running);
      (opts.rebuildTools ?? refreshToolRegistry)();
    } catch { /* the config before the reload is the one that worked */ }
    return { refused: redactSecrets(`reload: ${e instanceof Error ? e.message : String(e)} — nothing was applied`) };
  }
  // The files' layers move with the reload, so `config get` and a later save answer
  // from what they say now — including the structural keys the process did not take.
  rememberLayers(running, next);
  // Acceptance is the apply's, never the read's.
  accept?.();
  return { applied, needsRestart };
}
