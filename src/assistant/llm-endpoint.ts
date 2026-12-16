// Where the model is and how it is reached, read from `config.ai` in ONE place. Every
// caller that talks to the model — the chat, /compact, a background task, the one-shot
// prompt — spreads `llmOpts(ai)` into its call, and the start-up gate checks the same
// resolution (`config/load.ts`), so a default (the base URL, the token variable) can
// never hold in one of them and not in another. Pure: the environment is passed in.
//
// The endpoint a request takes is an `ai.providers.<id>` record (`wire`, `baseUrl`,
// `tokenEnv`, `models`): a ref resolves to the entry it names, and the resolution
// without a ref runs the entry carrying `role: 'default'` on the provider marked
// `default: true`. A config whose providers resolve to nothing reads the flat keys
// (`provider`, `baseUrl`, `model`, `tokenEnv`) instead. What the host keeps — the
// history, the sessions — has one shape for both wires; only the request and the
// stream differ: an OpenAI-compatible chat-completions API (`{baseUrl}/chat/completions`,
// a bearer token) or Anthropic's own Messages API (./anthropic.ts).

import { RETRIES_DEFAULT, RETRY_DELAY_DEFAULT, SILENCE_BETWEEN_DEFAULT, SILENCE_FIRST_DEFAULT, type SilenceOpts } from './llm-retry.js';
import { baseModel, entryField, firstModel, ladderSource, markedDefaultId, modelWindow, providerEntry, providersOf, resolveRef, roleModel } from './model-roles.js';

// The named-provider resolvers live in ./model-roles.ts (the catalogue ladder reads
// them there); they are re-exported from here because the endpoint is where a caller
// meets them.
export { firstModel, markedDefaultId, providerEntry, resolveRef } from './model-roles.js';

export type Provider = 'openai' | 'anthropic';

// How the model is asked to think, on the Anthropic wire. `adaptive` lets the model
// decide how much (the current models' only thinking mode — a fixed budget is refused
// there with a 400); `budgetTokens` is the fixed budget older models take. Absent: the
// request says nothing and the model's own default holds.
export interface ThinkingConfig { adaptive?: boolean; budgetTokens?: number }

export interface LlmOpts {
  provider: Provider;
  baseUrl?: string;
  model?: string;
  token?: string;
  // The variable the token is read from — named in the error when it is not set.
  tokenEnv: string;
  // The ceiling on one answer, sent as `max_tokens` on both wires (`answerCeiling`).
  maxTokens: number;
  // The most thinking one round may keep, in characters (`thinkingCapFor`): the run
  // guard's length cap for this model.
  maxThinkingChars: number;
  thinking?: ThinkingConfig;
  // How many times a request that failed for a reason that passes is repeated, and the
  // seconds before each repeat (./llm-retry.ts).
  retries: number;
  retryDelay: number;
  // The silence ceiling of this request's wire (./llm-retry.ts): the two pauses, in
  // seconds, `ai.silence` resolves to.
  silence: SilenceOpts;
}

export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';

// How long one answer may run: never over this, never under the floor the API's own
// thinking needs, and never past the room the window has left.
export const ANSWER_CEILING_MAX = 32_000;
export const ANSWER_CEILING_MIN = 1_024;

// The ceiling a provider that refuses the resolved one by name is asked for next: the
// smallest output cap a current model is assumed to take. One retry only — a refusal of
// this value stands, and both wires remember it for the process (`./wire-fields.ts`).
export const CEILING_FALLBACK = 8_192;

// A wire as written: `Anthropic` and ` anthropic ` are anthropic; anything else (an
// unknown value included) is an OpenAI-compatible chat-completions API.
const wireOf = (v: unknown): Provider =>
  typeof v === 'string' && v.trim().toLowerCase() === 'anthropic' ? 'anthropic' : 'openai';

// A provider record as written: an object, or nothing — a hand-written `providers`
// may say anything.
const recordOf = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;

// A count a person wrote: a whole number above zero. Anything else is absent, so a
// hand-edited value never becomes a zero ceiling or a zero cap.
const positiveInteger = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined;

// A string as written: non-empty once trimmed, else absent.
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

// A silence pause a person wrote, in seconds: a finite number at or above 0 is kept
// (0 — that phase has no ceiling), anything else a hand left there takes the default.
const pauseSeconds = (v: unknown, dflt: number): number =>
  (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : dflt);

// The ceiling one answer may take, in tokens — what both wires send as `max_tokens`. The
// person's `ai.maxTokens` is over everything; else the model's own entry — climbed
// through the catalogue ladder (`entryField`: the ref's entry, then the provider's
// `base`); else the room its window leaves after what this conversation last sent, kept
// between the floor and the cap. A model with no `inputTokens` said yet (a first
// request) gets the whole window's room. Pure: `config.ai` in, a number out.
export function answerCeiling(ai: unknown, opts: { model?: string; inputTokens?: number } = {}): number {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const ceiling = positiveInteger(a.maxTokens);
  if (ceiling) return ceiling;
  const model = opts.model?.trim() || baseModel(a);
  const own = positiveInteger(entryField(ai, model, 'maxTokens').value);
  if (own) return own;
  const room = Math.floor(modelWindow(a, model) * 0.99) - Math.max(0, opts.inputTokens ?? 0) - ANSWER_CEILING_MIN;
  return Math.min(ANSWER_CEILING_MAX, Math.max(ANSWER_CEILING_MIN, room));
}

// The most thinking one round may keep, in characters — the run guard's length cap
// (`ai.models.<id>.maxThinkingChars`, src/assistant/agent.ts). The model's own entry
// wins, then the provider's `base` field; every other model and a junk value get the
// host's default. The guard watches the live stream, where only characters are
// observable, so the unit is a text length, never a token budget. Pure: `config.ai` in,
// a number out.
export const THINKING_CAP_DEFAULT = 24_000;

export function thinkingCapFor(ai: unknown, opts: { model?: string } = {}): number {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const model = opts.model?.trim() || baseModel(a);
  return positiveInteger(entryField(ai, model, 'maxThinkingChars').value) ?? THINKING_CAP_DEFAULT;
}

// What the log says once at start about `config.ai` — never a refusal to start: a wire
// this host does not know still works as the OpenAI-compatible API it was read as, and
// a thinking budget the ceiling cannot hold is sent clipped (`thinkingParams`,
// ./anthropic.ts). A model's `ai.models.<id>.reasoning` value this host does not know
// is said the same way: the request goes out with no thinking field, never a guessed
// one (./thinking.ts). `ai.language` and `ai.assistantLanguage` keep their schema place
// but steer nothing; either one set is named once, so an upgrade never flips the reply
// language silently.
export function llmConfigNotes(ai: unknown, env: Record<string, string | undefined> = process.env): string[] {
  const notes: string[] = [];
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const staleLanguage = [
    typeof a.language === 'string' && a.language.trim() ? 'ai.language' : '',
    typeof a.assistantLanguage === 'string' && a.assistantLanguage.trim() ? 'ai.assistantLanguage' : '',
  ].filter(Boolean);
  if (staleLanguage.length) {
    notes.push(`${staleLanguage.join('/')} no longer steers the assistant's language — the reply is English unless the person asks for another one`);
  }
  const p = typeof a.provider === 'string' ? a.provider.trim().toLowerCase() : '';
  if (p && p !== 'anthropic' && p !== 'openai') {
    notes.push(`ai.provider "${String(a.provider)}" is not one this host knows — read as an OpenAI-compatible API; the other one is "anthropic"`);
  }
  const models = (a.models && typeof a.models === 'object' ? a.models : {}) as Record<string, unknown>;
  for (const [id, raw] of Object.entries(models)) {
    const entry = raw as { reasoning?: unknown } | null | undefined;
    const shape = entry && typeof entry === 'object' ? entry.reasoning : undefined;
    if (shape !== undefined && shape !== 'effort' && shape !== 'toggle') {
      notes.push(`ai.models.${id}.reasoning "${String(shape)}" is not one this host knows — the request goes out with no thinking field; the two are "effort" and "toggle"`);
    }
  }
  // Per provider record: an unknown wire is said naming its own entry.
  for (const [id, raw] of Object.entries(providersOf(a))) {
    const entry = recordOf(raw);
    if (!entry) continue;
    const w = typeof entry.wire === 'string' ? entry.wire.trim().toLowerCase() : '';
    if (w && w !== 'anthropic' && w !== 'openai') {
      notes.push(`ai.providers.${id}.wire "${String(entry.wire)}" is not one this host knows — read as an OpenAI-compatible API; the other one is "anthropic"`);
    }
  }
  // A provider that is not the marked default and misses its endpoint is one note: the
  // gate refuses only on the default tier, and a secondary endpoint a token has not
  // reached yet must never keep the app from starting on the default. The marked
  // default's own failure is the gate's line, never said twice here.
  const marked = markedDefaultId(a);
  for (const [id, raw] of Object.entries(providersOf(a))) {
    if (id === marked) continue;
    const entry = recordOf(raw);
    if (!entry) continue;
    const { tokenEnv, baseUrl } = endpointOf(entry);
    if (baseUrl && env[tokenEnv]) continue;
    notes.push(`ai.providers.${id} is not fully configured — set its baseUrl and the token env (tokenEnv, default ${tokenEnv}); a conversation that names it needs both`);
  }
  // The Anthropic wire's thinking budget, checked against every ceiling the config can
  // resolve it under: the resolution the callers run, then each anthropic-wire entry's
  // own first model. Said once per ceiling. The advice names the key whose value set
  // the ceiling — the catalogue leaf the ladder resolved it from (the model entry's own,
  // else the provider's `base`), else the global lever.
  const budgetNote = (o: LlmOpts, ref: string | undefined): string | undefined => {
    const budget = o.thinking?.budgetTokens;
    if (o.provider !== 'anthropic' || !budget || budget <= o.maxTokens - 1024) return undefined;
    const ceiling = Math.max(o.maxTokens, ANSWER_CEILING_MIN * 2);
    return `ai.thinking.budgetTokens ${budget} does not fit under the answer ceiling of ${o.maxTokens} with room for the answer — sent as ${ceiling - ANSWER_CEILING_MIN}${ceiling > o.maxTokens ? ` with max_tokens ${ceiling}` : ''}; raise ${ceilingKey(a, ref)} to keep the budget`;
  };
  const said = new Set<string>();
  const first = firstModel(a);
  const resolvedRef = first ? (first.provider ? `${first.provider}/${first.id}` : first.id) : str(a.model);
  const resolved = budgetNote(llmOpts(ai, {}), resolvedRef);
  if (resolved) said.add(resolved);
  for (const [id, raw] of Object.entries(providersOf(a))) {
    const entry = recordOf(raw);
    if (!entry || wireOf(entry.wire) !== 'anthropic') continue;
    const mid = roleModel(a, 'default', id);
    // No carrier: the floor sends no model id on this entry, so no ceiling of its own
    // applies here — a conversation that names a ref is clipped at that ref's ceiling.
    if (!mid) continue;
    const ref = `${id}/${mid}`;
    const note = budgetNote(llmOptsFor(a, {}, ref), ref);
    if (note) said.add(note);
  }
  notes.push(...said);
  return notes;
}

// The config key whose value set one answer's ceiling for a model ref: the catalogue
// leaf the ladder resolved it from — the model entry's own, else the provider's `base`
// — else the global lever. A ref with no entry to resolve to reads the flat `ai.models`
// entry the removed shape carried. Pure: `config.ai` in, a key path out.
function ceilingKey(a: Record<string, unknown>, ref: string | undefined): string {
  const rung = ladderSource(a, ref, 'maxTokens');
  if (rung !== 'model' && rung !== 'base') return 'ai.maxTokens';
  const text = str(ref);
  const r = text ? resolveRef(a, text) : { id: '' };
  const pid = r.provider ?? markedDefaultId(a);
  if (rung === 'base') return pid ? `ai.providers.${pid}.base.maxTokens` : 'ai.maxTokens';
  return pid && providerEntry(a, pid) ? `ai.providers.${pid}.models.${r.id}.maxTokens` : `ai.models.${r.id}.maxTokens`;
}

// The options one request to the model takes: the resolution without a ref — the first
// model's carrier, or the flat keys when no provider resolves. The start-up gate
// (`config/load.ts`), the model limits' discovery (`./model-discovery.ts`) and the
// secrets set (`./secrets.ts`) read the same resolution.
export function llmOpts(ai: unknown, env: Record<string, string | undefined> = process.env): LlmOpts {
  return llmOptsFor(ai, env, undefined);
}

// The same options on another model: a conversation that runs a ref of its own (a
// session's model, a child's role) resolves it against `ai.providers` — the entry it
// names supplies the wire, the base URL, the token variable and the token, the model
// becomes the ref's id, and the ceilings climb the ladder at the ref's own catalogue.
// A ref of `undefined` leaves the options as they are (they already are the first
// model's resolution); a ref with no entry to resolve to keeps them and sets the model
// id — the bare-id behavior a flat config runs on.
export function withModel(ai: unknown, opts: LlmOpts, ref: string | undefined, env: Record<string, string | undefined> = process.env): LlmOpts {
  const text = str(ref);
  if (!text) return opts;
  const r = resolveRef(ai, text);
  const entry = providerEntry(ai, r.provider ?? markedDefaultId(ai));
  if (!entry) return { ...opts, model: text };
  const { provider, tokenEnv, baseUrl } = endpointOf(entry);
  const token = env[tokenEnv];
  const next: LlmOpts = {
    ...opts,
    provider,
    model: r.id,
    tokenEnv,
    // The ceilings climb the ladder at the ref's own catalogue.
    maxTokens: answerCeiling(ai, { model: text }),
    maxThinkingChars: thinkingCapFor(ai, { model: text }),
  };
  // A field the entry does not carry is dropped, never kept from the options the
  // conversation leaves: the old endpoint's base URL or token must not ride the new.
  next.baseUrl = baseUrl;
  next.token = token;
  return next;
}

// The line a caller says when the ref it resolves names a provider no record carries:
// the resolution rides the marked-default record with the whole ref as the model id
// (`withModel`), and the person is said so once. A bare id names no provider and a
// config with no marked-default record has nothing to fall back to — neither is this
// note's case. Pure: `config.ai` in, a line out.
export function unknownProviderNote(ai: unknown, ref: string | undefined): string | undefined {
  const text = str(ref);
  if (!text) return undefined;
  const cut = text.indexOf('/');
  if (cut <= 0) return undefined;
  const pid = text.slice(0, cut);
  if (providerEntry(ai, pid) || !providerEntry(ai, markedDefaultId(ai))) return undefined;
  return `provider "${pid}" is not defined (ai.providers) — using the default provider`;
}

// --- The named-provider shape: `ai.providers.<id>` records -----------------------------
//
// Each record carries a `wire`, a `baseUrl`, a `tokenEnv` and a `models` map; one record
// may carry `default: true`. The resolvers a ref climbs live in ./model-roles.ts, beside
// the catalogue ladder. Pure: `config.ai` in, values out.

// The endpoint an entry names: its wire, its token variable and its base URL — each
// the wire's own default when the record says nothing (an `anthropic` wire its own
// token variable and base URL, anything else the OpenAI-compatible ones).
export function endpointOf(entry: Record<string, unknown> | undefined): { provider: Provider; tokenEnv: string; baseUrl: string | undefined } {
  const wire = wireOf(entry?.wire);
  return {
    provider: wire,
    tokenEnv: str(entry?.tokenEnv) ?? (wire === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'LLM_TOKEN'),
    baseUrl: str(entry?.baseUrl) ?? (wire === 'anthropic' ? ANTHROPIC_BASE_URL : undefined),
  };
}

// The options for a named provider: `ref` resolved against `ai.providers` — a bare id on
// the marked-default provider, the first model's carrier when no ref is given — and
// everything the entry does not carry falls to the wire's own default (`endpointOf`).
// The ceilings climb the ladder at the model's own ref (`answerCeiling` /
// `thinkingCapFor`). Pure: the environment is passed in.
export function llmOptsFor(ai: unknown, env: Record<string, string | undefined>, ref: string | undefined): LlmOpts {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  let entry: Record<string, unknown> | undefined;
  let model: string | undefined;
  // The ceilings climb the ladder at the model's own ref: the ref as written, or the
  // carrier's — qualified, so a carrier on a non-default provider is read from its own
  // catalogue.
  let ceilingRef: string | undefined;
  const text = str(ref);
  if (text) {
    const r = resolveRef(ai, text);
    // A bare id — or one whose provider name is unknown — rides the marked-default
    // entry, with the ref kept as the model id.
    entry = providerEntry(ai, r.provider ?? markedDefaultId(ai));
    model = r.id;
    ceilingRef = text;
  } else {
    // No ref: the carrier's provider and model when one is marked; with no carrier, no
    // model id at all, and the marked-default entry still supplies the endpoint.
    const first = firstModel(ai);
    entry = providerEntry(ai, first?.provider ?? markedDefaultId(ai));
    model = first?.id;
    ceilingRef = first && first.provider ? `${first.provider}/${first.id}` : first?.id;
  }
  // A config whose providers resolve to nothing — none written at all, or no entry the
  // resolution reaches — reads the endpoint from the flat keys: `provider` picks the
  // wire (each with its own defaults), `tokenEnv` and `baseUrl` carry the endpoint.
  if (!entry) {
    entry = {
      wire: wireOf(a.provider),
      ...(str(a.tokenEnv) ? { tokenEnv: a.tokenEnv } : {}),
      ...(str(a.baseUrl) ? { baseUrl: a.baseUrl } : {}),
    };
  }
  // No carrier (or no entry to resolve one on) and a flat `ai.model`: that names the
  // one model the config runs.
  if (!model) model = str(a.model);
  const { provider: wire, tokenEnv, baseUrl } = endpointOf(entry);
  const t = a.thinking as { adaptive?: unknown; budgetTokens?: unknown } | undefined;
  const thinking: ThinkingConfig | undefined = t && typeof t === 'object'
    ? t.adaptive === true
      ? { adaptive: true }
      : typeof t.budgetTokens === 'number' && t.budgetTokens > 0 ? { budgetTokens: Math.floor(t.budgetTokens) } : undefined
    : undefined;
  return {
    provider: wire,
    ...(baseUrl ? { baseUrl } : {}),
    ...(model ? { model } : {}),
    ...(env[tokenEnv] ? { token: env[tokenEnv] } : {}),
    tokenEnv,
    maxTokens: answerCeiling(ai, { model: ceilingRef }),
    maxThinkingChars: thinkingCapFor(ai, { model: ceilingRef }),
    ...(thinking ? { thinking } : {}),
    retries: typeof a.retries === 'number' && Number.isInteger(a.retries) && a.retries >= 0 ? a.retries : RETRIES_DEFAULT,
    retryDelay: typeof a.retryDelay === 'number' && Number.isFinite(a.retryDelay) && a.retryDelay >= 0 ? a.retryDelay : RETRY_DELAY_DEFAULT,
    silence: {
      first: pauseSeconds((a.silence as { firstBytes?: unknown } | null | undefined)?.firstBytes, SILENCE_FIRST_DEFAULT),
      between: pauseSeconds((a.silence as { betweenBytes?: unknown } | null | undefined)?.betweenBytes, SILENCE_BETWEEN_DEFAULT),
    },
  };
}

// Every token variable the config's LLM endpoints name: the resolution the callers run
// (`llmOpts` — the first model's carrier, or the flat keys when no provider resolves)
// and each provider record's own, each defaulted by its wire. Deduped, first-seen
// first. The secrets set withholds and redacts every name here (./secrets.ts), so a
// second endpoint's token never rides the model's commands or its output in clear.
export function providerTokenEnvs(ai: unknown): string[] {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const out = new Set<string>([llmOptsFor(a, {}, undefined).tokenEnv]);
  for (const raw of Object.values(providersOf(a))) {
    const entry = recordOf(raw);
    if (entry) out.add(endpointOf(entry).tokenEnv);
  }
  return [...out];
}
