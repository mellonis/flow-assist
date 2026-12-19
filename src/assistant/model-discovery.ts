// Start-time model autodiscovery: what the model endpoints' own `GET {baseUrl}/models`
// say about the models the config names, used to fill what the person left unset. The
// ledger was clear that the numbers matter — a sent `max_tokens` above the family's real
// output spec gives a degenerate round twice the room it should — and the endpoint
// already advertises the limits (`max_tokens` / `max_output_tokens`, `max_model_len`,
// `context_window`, `max_input_tokens`), so no external catalog service is needed.
//
// Every `ai.providers.<id>` record is asked at ITS OWN `baseUrl` with the token its
// `tokenEnv` names — the marked-default record first, then the rest in key order — and
// each fills THAT record's `models` catalogue. A provider that fails logs one line in
// its own words and never blocks the others. A config with no providers asks the one
// flat endpoint (`ai.baseUrl` / `ai.tokenEnv` / `ai.provider`).
//
// The resolution ladder:
//   (1) a value the person set in config ALWAYS wins — a key present on the model entry,
//       or on the provider's `base`, is never filled over;
//   (2) the endpoint's entry fills a missing key. Its `max_tokens` may OVERSTATE the
//       family's real spec (seen: 64000 where the operator's table says 16000), so the
//       fill is capped: the min of the endpoint's value and a configured cap
//       (`ai.maxTokens` / `ai.contextWindow`), and never over the built-in answer
//       ceiling. The fill says its source ("limits from the endpoint's /models") and
//       names where it landed (`ai.models` or `ai.providers.<id>.models`) so the person
//       can check it and pin their own value.
//   (3) a model absent from the list keeps its configured value, else the built-in 32k
//       default — said in a log note. The single-model retrieve (`GET /models/{id}`) is
//       NOT a fallback: gateways of this family answer it 404.
//
// A failed fetch (network, 5xx, non-JSON) is logged once in the failing thing's own
// words and never blocks or breaks startup — per provider: one record's failure is one
// line and the other records are still asked. What a log line carries is examined first:
// model ids and limit numbers only, never a value read off the wire — the response may
// carry token-looking strings, and they are data, not something to echo. The token
// header is resolved PER CALL (the environment is read where the request is made).
//
// The fill touches the config object in memory and nothing else: the settings files
// stay the person's, and `config get` keeps saying where every set value comes from.
import { llmOpts, ANSWER_CEILING_MAX, endpointOf } from './llm-endpoint.js';
import { markedDefaultId, providerEntry, providersOf } from './model-roles.js';
import { redactSecrets } from './secrets.js';

// The wording of rule (2)'s note — the phrase the person checks against the corridor's
// note; and the ceiling the note shows when nothing is filled for a model.
const FROM_ENDPOINT = "limits from the endpoint's /models";

// How long a catalog question may take: a discovery bounds its wait, it never hangs.
export const DISCOVERY_TIMEOUT_MS = 5_000;

// What the endpoint's entry says about one model — only the two limits this host hand
// on: the output limit (`max_tokens`, or `max_output_tokens` where an endpoint names it
// so) becomes `ai.models.<id>.maxTokens`, the window fields (`max_model_len`,
// `context_window`, `max_input_tokens`) `ai.models.<id>.contextWindow`.
export interface DiscoveredLimits { maxTokens?: number; contextWindow?: number }
export type ModelCatalog = Map<string, DiscoveredLimits>;

const posInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined);

// The smallest of the limits the entry states, or nothing when it states none. Two
// names for one limit are common (an endpoint re-brands its catalogue); the smaller
// wins so an overstated figure never reaches the config.
const smallest = (...values: unknown[]): number | undefined => {
  let out: number | undefined;
  for (const v of values) {
    const n = posInt(v);
    if (n !== undefined && (out === undefined || n < out)) out = n;
  }
  return out;
};

// A value as a plain record: an object, or nothing — a hand-written config may say
// anything.
const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;

// The catalog out of a `/models` body: an OpenAI-style `{ data: [...] }`, or a bare
// array. An entry is named by `id`; a limit field that is not a positive integer is not
// a limit. A limit the endpoint names twice takes the SMALLER — a window or an output
// limit the endpoint states too high lets the compaction counter or the request wait
// past the real figure. A body that names no model list gives an empty catalog (the
// caller says so).
export function parseModelCatalog(body: unknown): ModelCatalog {
  const out: ModelCatalog = new Map();
  const list = Array.isArray(body) ? body : Array.isArray((body as { data?: unknown } | null | undefined)?.data)
    ? (body as { data: unknown[] }).data
    : [];
  for (const raw of list) {
    const e = raw as {
      id?: unknown;
      max_tokens?: unknown;
      max_output_tokens?: unknown;
      max_model_len?: unknown;
      context_window?: unknown;
      max_input_tokens?: unknown;
    } | null | undefined;
    if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !e.id.trim()) continue;
    const limits: DiscoveredLimits = {};
    const maxTokens = smallest(e.max_tokens, e.max_output_tokens);
    if (maxTokens !== undefined) limits.maxTokens = maxTokens;
    const window = smallest(e.max_model_len, e.context_window, e.max_input_tokens);
    if (window !== undefined) limits.contextWindow = window;
    if (limits.maxTokens !== undefined || limits.contextWindow !== undefined) out.set(e.id.trim(), limits);
  }
  return out;
}

// The models the config names: the catalogue's ids, `ai.model`, and what `ai.roles` maps
// to — the ids whose numbers the ladder resolves.
function namedModels(ai: unknown): string[] {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const keys = (v: unknown): string[] => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : []);
  const values = (v: unknown): string[] => (v && typeof v === 'object' && !Array.isArray(v) ? Object.values(v).filter((x): x is string => typeof x === 'string' && !!x.trim()) : []);
  return [...new Set([...keys(a.models), ...(typeof a.model === 'string' && a.model.trim() ? [a.model.trim()] : []), ...values(a.roles)])];
}

// Rule (1)-(3), pure over the config object it is given (filled in place): every entry
// of the catalogue that exists — an id the endpoint lists but the config does not is
// never added, so the catalogue stays the person's own. `pid` names the provider whose
// record is filled (`ai.providers.<pid>.models`, its `base` fields counting as set);
// without it the flat `ai.models` is filled. Returns the log lines: one naming the
// source for what was filled, one per model that keeps the built-in default.
export function fillModelLimits(ai: unknown, discovered: ModelCatalog, pid?: string): string[] {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  // The catalogue the fill writes and the notes name: the provider record's `models`
  // when `pid` names one, the flat `ai.models` without.
  const pe = pid === undefined ? undefined : providerEntry(ai, pid);
  if (pid !== undefined && !pe) return []; // a record that is not an object — the gate says so, the fill does not
  const base = pe ? asRecord(pe.base) : undefined;
  const models = ((pe ? asRecord(pe.models) : asRecord(a.models)) ?? {}) as Record<string, Record<string, unknown>>;
  const prefix = pe ? `ai.providers.${pid}.models` : 'ai.models';
  // A configured cap — the person's own ceiling or window — bounds a fill (min), on top
  // of the absolute cap under a `max_tokens` the endpoint may overstate.
  const maxCap = posInt(a.maxTokens) ?? ANSWER_CEILING_MAX;
  const windowCap = posInt(a.contextWindow);
  // A field the person set — on the model entry or, under a provider, its `base` — is
  // never filled over: the fill only adds what is missing.
  const personSet = (entry: Record<string, unknown>, field: string): boolean =>
    entry[field] != null || base?.[field] != null;
  const filled: string[] = [];
  for (const [id, entry] of Object.entries(models)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const got = discovered.get(id);
    if (!got) continue;
    if (got.maxTokens !== undefined && !personSet(entry, 'maxTokens')) {
      entry.maxTokens = Math.min(got.maxTokens, maxCap);
      filled.push(`${id} maxTokens ${entry.maxTokens}`);
    }
    if (got.contextWindow !== undefined && !personSet(entry, 'contextWindow')) {
      entry.contextWindow = windowCap !== undefined ? Math.min(got.contextWindow, windowCap) : got.contextWindow;
      filled.push(`${id} contextWindow ${entry.contextWindow}`);
    }
  }
  const notes: string[] = [];
  if (filled.length) {
    notes.push(`${prefix}: ${filled.join(' · ')} — ${FROM_ENDPOINT}, capped by the configured values; set ${prefix}.<id>.maxTokens to pin your own`);
  }
  // Rule (3): a named model the list does not carry keeps its configured value — and
  // when it has none, the built-in default stands and is said once per model. Under a
  // provider the named models are the record's own catalogue keys; the configured value
  // climbs the entry, its `base`, then the global key.
  const known = new Set(discovered.keys());
  const named = pe ? Object.keys(models) : namedModels(a);
  for (const id of named) {
    if (known.has(id)) continue;
    const configured = posInt(models[id]?.maxTokens) ?? (base ? posInt(base.maxTokens) : undefined) ?? posInt(a.maxTokens);
    if (configured !== undefined) continue;
    notes.push(`${prefix}: ${id} is not in ${FROM_ENDPOINT} — keeping the built-in 32k answer ceiling; set ${prefix}.${id}.maxTokens to pin it`);
  }
  return notes;
}

// The whole question: ask every provider's `/models`, fill what the person left unset,
// and log the outcome. Every entry of `ai.providers` is asked at ITS OWN `baseUrl` with
// the token its `tokenEnv` names — the marked-default entry first, then the rest in key
// order — and each fills THAT entry's catalogue. A config with no providers asks the one
// flat endpoint. Resolves when it is done — success or failure — and NEVER rejects: a
// failed fetch, a bad status, a non-JSON body each log one line in the failing thing's
// own words, naming the provider it happened at, and leave the configured values as they
// are; one provider's failure never blocks the others.
// The seam a test replaces: a fetch, one call per provider asked.
export type FetchModel = (url: string, init?: RequestInit) => Promise<Response>;

export async function discoverModelLimits(ai: unknown, opts: {
  env?: Record<string, string | undefined>;
  fetch?: FetchModel;
  log?: (line: string) => void;
  signal?: AbortSignal;
} = {}): Promise<void> {
  const log = opts.log ?? ((line: string) => console.error(line));
  const said = (line: string) => log(redactSecrets(line));
  const env = opts.env ?? process.env;
  const fetch_ = opts.fetch ?? fetch;
  // One endpoint's question: the provider record's own baseUrl and token variable when
  // `pid` names one (its wire's own default when the record says nothing), the flat
  // resolution without. Bounded per entry — a discovery never hangs — and every failure
  // is one line, never a throw.
  const ask = async (pid: string | undefined): Promise<void> => {
    // The line names where the answer lands: the provider record, or the flat keys.
    const where = pid === undefined ? 'ai.models' : `ai.providers.${pid}`;
    try {
      // The resolution is per CALL: the token variable is read where the request is made,
      // never at an import.
      let baseUrl: string | undefined;
      let token: string | undefined;
      if (pid === undefined) {
        const o = llmOpts(ai, env);
        baseUrl = o.baseUrl;
        token = o.token;
      } else {
        const entry = providerEntry(ai, pid);
        if (!entry) return; // a record that is not an object — the gate says so, discovery does not
        const ep = endpointOf(entry);
        baseUrl = ep.baseUrl;
        token = env[ep.tokenEnv] || undefined;
      }
      if (!baseUrl) return; // nothing to ask — no endpoint, no note for a missing one
      const res = await fetch_(`${baseUrl.replace(/\/+$/, '')}/models`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
        signal: opts.signal ?? AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      });
      if (!res.ok) {
        said(`${where}: the endpoint's /models answered HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''} — keeping the configured values`);
        return;
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        said(`${where}: the endpoint's /models answered non-JSON — keeping the configured values`);
        return;
      }
      const discovered = parseModelCatalog(body);
      const limits = [...discovered.values()].some((l) => l.maxTokens !== undefined || l.contextWindow !== undefined);
      if (!limits) {
        said(`${where}: the endpoint's /models names no limits — keeping the configured values`);
        return;
      }
      for (const line of fillModelLimits(ai, discovered, pid)) said(line);
    } catch (e) {
      said(`${where}: no answer from the endpoint's /models (${e instanceof Error ? e.message : String(e)}) — keeping the configured values`);
    }
  };
  const ids = Object.keys(providersOf(ai));
  if (!ids.length) {
    await ask(undefined);
    return;
  }
  // The marked-default record is asked first, then the rest in key order.
  const marked = markedDefaultId(ai);
  const ordered = marked !== undefined && ids.includes(marked) ? [marked, ...ids.filter((id) => id !== marked)] : ids;
  for (const id of ordered) await ask(id);
}
