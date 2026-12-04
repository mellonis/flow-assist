// `serve --reload`: the daemon re-reads its settings files and lays the values it can
// take on the running config, without touching a turn in flight. The brain's own keys
// live under `ai` and are read per request, so they apply at once; every other changed
// key is structural for the running daemon (the plugin set, the sessions' directory, the
// client's drawing) and is named for the restart the person chooses with `serve --stop`
// and `serve`.
import { loadConfig, rememberLayers, setDeep, unsetDeep } from './load.js';
import { refreshSecrets } from '../assistant/secrets.js';
import { refreshToolRegistry } from '../loader/tools.js';

export interface ReloadReport {
  applied: string[];
  needsRestart: string[];
}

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

// What a reload does to `running`, the object the running brain reads. `load` and
// `rebuildTools` are the seams a test drives: the files' read and the registry rebuild.
// The reply is the CLI's own list — what took effect now, and what waits for a restart.
export function reloadConfig(
  running: Record<string, unknown>,
  opts: { load?: () => Record<string, unknown>; rebuildTools?: () => void } = {},
): ReloadReport {
  const next = (opts.load ?? (() => loadConfig({ acceptFiles: true })))();
  const keys: string[] = [];
  changed(running, next, '', keys);
  const applied: string[] = [];
  const needsRestart: string[] = [];
  const ai = (key: string): boolean => key === 'ai' || key.startsWith('ai.');
  for (const key of keys) {
    if (!ai(key)) { needsRestart.push(key); continue; }
    // The brain reads `ai` per request: the new value is laid on the object it reads.
    const value = key.split('.').reduce<unknown>((node, part) => (isPlain(node) ? node[part] : undefined), next);
    if (value === undefined) unsetDeep(running, key);
    else setDeep(running, key, structuredClone(value));
    applied.push(key);
  }
  // The files' layers move with the reload, so `config get` and a later save answer
  // from what they say now — including the structural keys the process did not take.
  rememberLayers(running, next);
  if (applied.length) {
    // The named secret (a new `ai.tokenEnv`) and the tool registry (a new
    // `ai.disabledTools`) are read again from the object the brain now holds.
    refreshSecrets(running);
    (opts.rebuildTools ?? refreshToolRegistry)();
  }
  return { applied, needsRestart };
}
