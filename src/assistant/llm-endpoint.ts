// Where the model is and how it is reached, read from `config.ai` in ONE place. Every
// caller that talks to the model — the chat, /compact, a background task, the one-shot
// prompt — spreads `llmOpts(ai)` into its call, and the start-up gate checks the same
// resolution (`config/load.ts`), so a default (the base URL, the token variable) can
// never hold in one of them and not in another. Pure: the environment is passed in.
//
// `provider` picks the wire: unset or anything but 'anthropic' is an OpenAI-compatible
// chat-completions API (`{baseUrl}/chat/completions`, a bearer token), 'anthropic' is
// Anthropic's own Messages API (./anthropic.ts). What the host keeps — the history, the
// sessions — has one shape for both; only the request and the stream differ.

import { RETRIES_DEFAULT, RETRY_DELAY_DEFAULT, SILENCE_BETWEEN_DEFAULT, SILENCE_FIRST_DEFAULT, type SilenceOpts } from './llm-retry.js';
import { baseModel, modelWindow } from './model-roles.js';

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

// Read as written by a person: `Anthropic` and ` anthropic ` are anthropic.
export function providerOf(ai: unknown): Provider {
  const p = (ai as { provider?: unknown } | null | undefined)?.provider;
  return typeof p === 'string' && p.trim().toLowerCase() === 'anthropic' ? 'anthropic' : 'openai';
}

// A count a person wrote: a whole number above zero. Anything else is absent, so a
// hand-edited value never becomes a zero ceiling or a zero cap.
const positiveInteger = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined;

// A silence pause a person wrote, in seconds: a finite number at or above 0 is kept
// (0 — that phase has no ceiling), anything else a hand left there takes the default.
const pauseSeconds = (v: unknown, dflt: number): number =>
  (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : dflt);

// The ceiling one answer may take, in tokens — what both wires send as `max_tokens`. The
// person's `ai.maxTokens` is over everything; else the model's own entry in `ai.models`;
// else the room its window leaves after what this conversation last sent, kept between
// the floor and the cap. A model with no `inputTokens` said yet (a first request) gets
// the whole window's room. Pure: `config.ai` in, a number out.
export function answerCeiling(ai: unknown, opts: { model?: string; inputTokens?: number } = {}): number {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const ceiling = positiveInteger(a.maxTokens);
  if (ceiling) return ceiling;
  const model = opts.model?.trim() || baseModel(a);
  const models = (a.models && typeof a.models === 'object' ? a.models : {}) as Record<string, { maxTokens?: unknown } | undefined>;
  const own = positiveInteger(model ? models[model]?.maxTokens : undefined);
  if (own) return own;
  const room = Math.floor(modelWindow(a, model) * 0.99) - Math.max(0, opts.inputTokens ?? 0) - ANSWER_CEILING_MIN;
  return Math.min(ANSWER_CEILING_MAX, Math.max(ANSWER_CEILING_MIN, room));
}

// The most thinking one round may keep, in characters — the run guard's length cap
// (`ai.models.<id>.maxThinkingChars`, src/assistant/agent.ts). The model's own entry
// wins; every other model and a junk value get the host's default. The guard watches
// the live stream, where only characters are observable, so the unit is a text length,
// never a token budget. Pure: `config.ai` in, a number out.
export const THINKING_CAP_DEFAULT = 24_000;

export function thinkingCapFor(ai: unknown, opts: { model?: string } = {}): number {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const model = opts.model?.trim() || baseModel(a);
  const models = (a.models && typeof a.models === 'object' ? a.models : {}) as Record<string, { maxThinkingChars?: unknown } | undefined>;
  return positiveInteger(model ? models[model]?.maxThinkingChars : undefined) ?? THINKING_CAP_DEFAULT;
}

// What the log says once at start about `config.ai` — never a refusal to start: the
// schema has always taken any string as `ai.provider`, so an older config may hold a
// value this host does not know, and it still works as the OpenAI-compatible API it
// always meant. `thinkingParams` (./anthropic.ts) is the rule the budget note describes.
// A model's `ai.models.<id>.reasoning` value this host does not know is said the same
// way: the request goes out with no thinking field, never a guessed one (./thinking.ts).
// `ai.language` and `ai.assistantLanguage` keep their schema place but steer nothing;
// either one set is named once, so an upgrade never flips the reply language silently.
export function llmConfigNotes(ai: unknown): string[] {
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
  const o = llmOpts(ai, {});
  const budget = o.thinking?.budgetTokens;
  if (o.provider === 'anthropic' && budget && budget > o.maxTokens - 1024) {
    const ceiling = Math.max(o.maxTokens, ANSWER_CEILING_MIN * 2);
    notes.push(`ai.thinking.budgetTokens ${budget} does not fit under the answer ceiling of ${o.maxTokens} with room for the answer — sent as ${ceiling - ANSWER_CEILING_MIN}${ceiling > o.maxTokens ? ` with max_tokens ${ceiling}` : ''}; raise ai.maxTokens to keep the budget`);
  }
  return notes;
}

export function llmOpts(ai: unknown, env: Record<string, string | undefined> = process.env): LlmOpts {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const provider = providerOf(a);
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
  const tokenEnv = str(a.tokenEnv) ?? (provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'LLM_TOKEN');
  const baseUrl = str(a.baseUrl) ?? (provider === 'anthropic' ? ANTHROPIC_BASE_URL : undefined);
  const maxTokens = answerCeiling(a);
  const maxThinkingChars = thinkingCapFor(a);
  const t = a.thinking as { adaptive?: unknown; budgetTokens?: unknown } | undefined;
  const thinking: ThinkingConfig | undefined = t && typeof t === 'object'
    ? t.adaptive === true
      ? { adaptive: true }
      : typeof t.budgetTokens === 'number' && t.budgetTokens > 0 ? { budgetTokens: Math.floor(t.budgetTokens) } : undefined
    : undefined;
  return {
    provider,
    ...(baseUrl ? { baseUrl } : {}),
    ...(str(a.model) ? { model: a.model as string } : {}),
    ...(env[tokenEnv] ? { token: env[tokenEnv] } : {}),
    tokenEnv,
    maxTokens,
    maxThinkingChars,
    ...(thinking ? { thinking } : {}),
    retries: typeof a.retries === 'number' && Number.isInteger(a.retries) && a.retries >= 0 ? a.retries : RETRIES_DEFAULT,
    retryDelay: typeof a.retryDelay === 'number' && Number.isFinite(a.retryDelay) && a.retryDelay >= 0 ? a.retryDelay : RETRY_DELAY_DEFAULT,
    silence: {
      first: pauseSeconds((a.silence as { firstBytes?: unknown } | null | undefined)?.firstBytes, SILENCE_FIRST_DEFAULT),
      between: pauseSeconds((a.silence as { betweenBytes?: unknown } | null | undefined)?.betweenBytes, SILENCE_BETWEEN_DEFAULT),
    },
  };
}

// The same options on another model: a conversation that runs a model of its own (a
// child's role) overrides what `ai.model` says, and everything else stays.
export function withModel(opts: LlmOpts, model: string | undefined): LlmOpts {
  const id = model?.trim();
  return id ? { ...opts, model: id } : opts;
}

// --- The named-provider shape: `ai.providers.<id>` records -----------------------------
//
// Each record carries a `wire`, a `baseUrl`, a `tokenEnv` and a `models` map; one record
// may carry `default: true`. A ref names what a conversation runs: `<provider>/<id>`, or
// a bare id the marked-default provider carries. Pure: `config.ai` in, values out.

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;

const providersOf = (ai: unknown): Record<string, unknown> =>
  asRecord(asRecord(ai)?.providers) ?? {};

// The id of the provider carrying `default: true`; the first in key order when several
// are marked. Undefined when none is marked or the config has no `providers`.
export function markedDefaultId(ai: unknown): string | undefined {
  for (const [id, raw] of Object.entries(providersOf(ai))) {
    if (asRecord(raw)?.default === true) return id;
  }
  return undefined;
}

// The model a conversation without one of its own runs: the entry carrying
// `role: 'default'` anywhere in the provider maps, first in key order; when nothing
// carries it, the first model of the marked-default provider. Undefined when there is
// neither.
export function firstModel(ai: unknown): { provider: string | undefined; id: string } | undefined {
  const providers = providersOf(ai);
  for (const [pid, raw] of Object.entries(providers)) {
    for (const [mid, entry] of Object.entries(asRecord(asRecord(raw)?.models) ?? {})) {
      if (asRecord(entry)?.role === 'default') return { provider: pid, id: mid };
    }
  }
  const marked = markedDefaultId(ai);
  const first = marked ? Object.keys(asRecord(asRecord(providers[marked])?.models) ?? {})[0] : undefined;
  return marked && first ? { provider: marked, id: first } : undefined;
}

// The entry `ai.providers.<id>`: undefined for an absent id, an entry that is not an
// object, or a key the record does not own — a hand-written `providers` may say anything.
export function providerEntry(ai: unknown, id: string | undefined): Record<string, unknown> | undefined {
  if (!id) return undefined;
  const providers = asRecord(asRecord(ai)?.providers);
  if (!providers || !Object.prototype.hasOwnProperty.call(providers, id)) return undefined;
  return asRecord(providers[id]);
}

// A ref as written: trimmed; `<provider>/<id>` when the text before the FIRST `/` names a
// provider in `ai.providers`; otherwise the whole string is the bare id — the
// marked-default provider carries it at resolution time.
export function resolveRef(ai: unknown, ref: string): { provider?: string; id: string } {
  const text = ref.trim();
  const cut = text.indexOf('/');
  if (cut > 0 && providerEntry(ai, text.slice(0, cut))) {
    return { provider: text.slice(0, cut), id: text.slice(cut + 1) };
  }
  return { id: text };
}

// The options for a named provider: `ref` resolved against `ai.providers` — a bare id on
// the marked-default provider, the first model's carrier when no ref is given — and
// everything the entry does not carry falls to the wire's own default (an `anthropic`
// wire its own token variable and base URL, anything else the OpenAI-compatible one).
// The ceilings read the flat `ai.models` (`answerCeiling` / `thinkingCapFor`). Pure: the
// environment is passed in.
export function llmOptsFor(ai: unknown, env: Record<string, string | undefined>, ref: string | undefined): LlmOpts {
  const a = (ai && typeof ai === 'object' ? ai : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
  let entry: Record<string, unknown> | undefined;
  let model: string | undefined;
  const text = str(ref);
  if (text) {
    const r = resolveRef(ai, text);
    // A bare id — or one whose provider name is unknown — rides the marked-default
    // entry, with the ref kept as the model id.
    entry = providerEntry(ai, r.provider ?? markedDefaultId(ai));
    model = r.id;
  } else {
    const first = firstModel(ai);
    if (first) {
      entry = providerEntry(ai, first.provider);
      model = first.id;
    }
  }
  // The entry's `wire`, read as `providerOf` reads `ai.provider`: 'anthropic' is
  // Anthropic's own API, anything else (absent included) the OpenAI-compatible one.
  const w = entry?.wire;
  const wire: Provider = typeof w === 'string' && w.trim().toLowerCase() === 'anthropic' ? 'anthropic' : 'openai';
  const tokenEnv = str(entry?.tokenEnv) ?? (wire === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'LLM_TOKEN');
  const baseUrl = str(entry?.baseUrl) ?? (wire === 'anthropic' ? ANTHROPIC_BASE_URL : undefined);
  return {
    provider: wire,
    ...(baseUrl ? { baseUrl } : {}),
    ...(model ? { model } : {}),
    ...(env[tokenEnv] ? { token: env[tokenEnv] } : {}),
    tokenEnv,
    maxTokens: answerCeiling(ai, { model }),
    maxThinkingChars: thinkingCapFor(ai, { model }),
    retries: typeof a.retries === 'number' && Number.isInteger(a.retries) && a.retries >= 0 ? a.retries : RETRIES_DEFAULT,
    retryDelay: typeof a.retryDelay === 'number' && Number.isFinite(a.retryDelay) && a.retryDelay >= 0 ? a.retryDelay : RETRY_DELAY_DEFAULT,
    silence: {
      first: pauseSeconds((a.silence as { firstBytes?: unknown } | null | undefined)?.firstBytes, SILENCE_FIRST_DEFAULT),
      between: pauseSeconds((a.silence as { betweenBytes?: unknown } | null | undefined)?.betweenBytes, SILENCE_BETWEEN_DEFAULT),
    },
  };
}
