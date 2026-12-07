// Start-time model autodiscovery: what the model endpoint's own `GET {baseUrl}/models`
// says about the models the config names, used to fill what the person left unset. The
// ledger was clear that the numbers matter — a sent `max_tokens` above the family's real
// output spec gives a degenerate round twice the room it should — and the endpoint
// already advertises the limits (`max_tokens`, `max_model_len`, `context_window`, a Kong
// router over vLLM-style backends), so no external catalog service is needed.
//
// The resolution ladder:
//   (1) a value the person set in config ALWAYS wins — a key present in `ai.models.<id>`
//       is never filled over;
//   (2) the endpoint's entry fills a missing key. Its `max_tokens` may OVERSTATE the
//       family's real spec (seen: 64000 where the operator's table says 16000), so the
//       fill is capped: the min of the endpoint's value and a configured cap
//       (`ai.maxTokens` / `ai.contextWindow`), and never over the built-in answer
//       ceiling. The fill says its source ("limits from the endpoint's /models") so the
//       person can check it and pin their own value.
//   (3) a model absent from the list keeps its configured value, else the built-in 32k
//       default — said in a log note. The single-model retrieve (`GET /models/{id}`) is
//       NOT a fallback: gateways of this family answer it 404.
//
// A failed fetch (network, 5xx, non-JSON) is logged once in the failing thing's own
// words and never blocks or breaks startup. What a log line carries is examined first:
// model ids and limit numbers only, never a value read off the wire — the response may
// carry token-looking strings, and they are data, not something to echo. The token
// header is resolved PER CALL (the environment is read where the request is made).
//
// The fill touches the config object in memory and nothing else: the settings files
// stay the person's, and `config get` keeps saying where every set value comes from.
import { llmOpts, ANSWER_CEILING_MAX } from './llm-endpoint.js';
import { redactSecrets } from './secrets.js';

// The wording of rule (2)'s note — the phrase the person checks against the corridor's
// note; and the ceiling the note shows when nothing is filled for a model.
const FROM_ENDPOINT = "limits from the endpoint's /models";

// How long a catalog question may take: a discovery bounds its wait, it never hangs.
export const DISCOVERY_TIMEOUT_MS = 5_000;

// What the endpoint's entry says about one model — only the two limits this host hand
// on: `max_tokens` becomes `ai.models.<id>.maxTokens`, the window fields
// (`max_model_len`, `context_window`) `ai.models.<id>.contextWindow`.
export interface DiscoveredLimits { maxTokens?: number; contextWindow?: number }
export type ModelCatalog = Map<string, DiscoveredLimits>;

const posInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined);

// The catalog out of a `/models` body: an OpenAI-style `{ data: [...] }`, or a bare
// array. An entry is named by `id`; a limit field that is not a positive integer is not
// a limit. When both window fields are present the SMALLER is kept — a window the
// endpoint states too high lets the compaction counter wait past the real window.
// A body that names no model list gives an empty catalog (the caller says so).
export function parseModelCatalog(body: unknown): ModelCatalog {
  const out: ModelCatalog = new Map();
  const list = Array.isArray(body) ? body : Array.isArray((body as { data?: unknown } | null | undefined)?.data)
    ? (body as { data: unknown[] }).data
    : [];
  for (const raw of list) {
    const e = raw as { id?: unknown; max_tokens?: unknown; max_model_len?: unknown; context_window?: unknown } | null | undefined;
    if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !e.id.trim()) continue;
    const limits: DiscoveredLimits = {};
    const maxTokens = posInt(e.max_tokens);
    if (maxTokens !== undefined) limits.maxTokens = maxTokens;
    const a = posInt(e.max_model_len);
    const b = posInt(e.context_window);
    const window = a !== undefined && b !== undefined ? Math.min(a, b) : (a ?? b);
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
// of `ai.models` that exists — an id the endpoint lists but the config does not is never
// added, so the `/model` catalogue stays the person's own. Returns the log lines: one
// naming the source for what was filled, one per model that keeps the built-in default.
export function fillModelLimits(ai: unknown, discovered: ModelCatalog): string[] {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const models = (a.models && typeof a.models === 'object' && !Array.isArray(a.models) ? a.models : {}) as Record<string, Record<string, unknown>>;
  // A configured cap — the person's own ceiling or window — bounds a fill (min), on top
  // of the absolute cap under a `max_tokens` the endpoint may overstate.
  const maxCap = posInt(a.maxTokens) ?? ANSWER_CEILING_MAX;
  const windowCap = posInt(a.contextWindow);
  const filled: string[] = [];
  for (const [id, entry] of Object.entries(models)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const got = discovered.get(id);
    if (!got) continue;
    if (got.maxTokens !== undefined && entry.maxTokens == null) {
      entry.maxTokens = Math.min(got.maxTokens, maxCap);
      filled.push(`${id} maxTokens ${entry.maxTokens}`);
    }
    if (got.contextWindow !== undefined && entry.contextWindow == null) {
      entry.contextWindow = windowCap !== undefined ? Math.min(got.contextWindow, windowCap) : got.contextWindow;
      filled.push(`${id} contextWindow ${entry.contextWindow}`);
    }
  }
  const notes: string[] = [];
  if (filled.length) {
    notes.push(`ai.models: ${filled.join(' · ')} — ${FROM_ENDPOINT}, capped by the configured values; set ai.models.<id>.maxTokens to pin your own`);
  }
  // Rule (3): a named model the list does not carry keeps its configured value — and
  // when it has none, the built-in default stands and is said once per model.
  const known = new Set(discovered.keys());
  for (const id of namedModels(a)) {
    if (known.has(id)) continue;
    const configured = posInt(models[id]?.maxTokens) ?? posInt(a.maxTokens);
    if (configured !== undefined) continue;
    notes.push(`ai.models: ${id} is not in ${FROM_ENDPOINT} — keeping the built-in 32k answer ceiling; set ai.models.${id}.maxTokens to pin it`);
  }
  return notes;
}

// The whole question: ask the endpoint's `/models`, fill what the person left unset, and
// log the outcome. Resolves when it is done — success or failure — and NEVER rejects: a
// failed fetch, a bad status, a non-JSON body each log one line in the failing thing's
// own words and leave the configured values as they are.
// The seam a test replaces: a fetch of one URL, nothing more.
export type FetchModel = (url: string, init?: RequestInit) => Promise<Response>;

export async function discoverModelLimits(ai: unknown, opts: {
  env?: Record<string, string | undefined>;
  fetch?: FetchModel;
  log?: (line: string) => void;
  signal?: AbortSignal;
} = {}): Promise<void> {
  const log = opts.log ?? ((line: string) => console.error(line));
  const said = (line: string) => log(redactSecrets(line));
  try {
    // The resolution is per CALL: the token variable is read where the request is made,
    // never at an import.
    const o = llmOpts(ai, opts.env ?? process.env);
    if (!o.baseUrl) return; // nothing to ask — no endpoint, no note for a missing one
    const res = await (opts.fetch ?? fetch)(`${o.baseUrl.replace(/\/+$/, '')}/models`, {
      headers: o.token ? { authorization: `Bearer ${o.token}` } : {},
      signal: opts.signal ?? AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
    if (!res.ok) {
      said(`ai.models: the endpoint's /models answered HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''} — keeping the configured values`);
      return;
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      said("ai.models: the endpoint's /models answered non-JSON — keeping the configured values");
      return;
    }
    const discovered = parseModelCatalog(body);
    const limits = [...discovered.values()].some((l) => l.maxTokens !== undefined || l.contextWindow !== undefined);
    if (!limits) {
      said("ai.models: the endpoint's /models names no limits — keeping the configured values");
      return;
    }
    for (const line of fillModelLimits(ai, discovered)) said(line);
  } catch (e) {
    said(`ai.models: no answer from the endpoint's /models (${e instanceof Error ? e.message : String(e)}) — keeping the configured values`);
  }
}
