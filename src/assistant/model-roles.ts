// What a model is and what it can hold (`config.ai`): the window of each model ref,
// the roles a person defines, the one place a role becomes a model id, the
// `ai.providers` records a ref resolves against, and the catalogue ladder every
// lookup climbs (entry over `base` over global over built-in). A conversation
// runs ONE model id; an agent file and the `subagent` tool ask for a ROLE, so a file that
// travels between machines names `fast` and the machine says what that runs on
// (ask-children-spec.md (models)). Pure: `config.ai` in, values out.
import { DEFAULT_CONTEXT_WINDOW } from './context-meter.js';

interface AiConfig {
  model?: unknown;
  contextWindow?: unknown;
  models?: Record<string, { contextWindow?: unknown } | undefined>;
  roles?: Record<string, unknown>;
}

const asAi = (ai: unknown): AiConfig => (ai && typeof ai === 'object' ? (ai as AiConfig) : {});
const name = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
// A window as configured: a whole positive number, or no value at all. A fraction, a
// string or a boolean is none — the schema takes `z.number().int().positive()`, and a
// hand-edited file that breaks it must never become a zero window.
const positive = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined;

// `ai.model` as written — a model id, never a role.
export function baseModel(ai: unknown): string | undefined {
  return name(asAi(ai).model);
}

// The model id a role runs on this machine, or undefined when `ai.roles` does not define
// it (the start then degrades: the conversation's model, and one note).
export function roleModel(ai: unknown, role: unknown): string | undefined {
  const key = name(role);
  return key ? name(asAi(ai).roles?.[key]) : undefined;
}

// The window of a model ref: its catalogue entry's own `contextWindow`, the
// provider's `base` field, `ai.contextWindow`, else 200k. A conversation measures
// against the window of the model it runs — `ctx N%`, the automatic compaction, the
// recall threshold.
export function modelWindow(ai: unknown, model: string | undefined): number {
  return positive(entryField(ai, model, 'contextWindow').value) ?? DEFAULT_CONTEXT_WINDOW;
}

// What a start that asked for a role gets: the model id, or the line the chat and the
// tool say when the role is not defined here. The work goes on either way.
export function roleStart(ai: unknown, role: unknown): { model?: string; note?: string } {
  const key = name(role);
  if (!key) return {};
  const model = roleModel(ai, key);
  return model ? { model } : { note: `role "${key}" is not defined (ai.roles) — using the conversation's model` };
}

// A name `/model` offers. `name` is what the person types (`default`, a role, or a
// catalogue id); `model` the id it runs — null for the reset, which puts the session back
// on `ai.model`; `label` what the chat and the panel read; `window` what the conversation
// would measure against.
export type ModelRow = { name: string; model: string | null; label: string; window?: number };

// The word that takes a session back to `ai.model`. Reserved: no role or id shadows it.
const RESET = 'default';

// The keys of a record in `config.ai`, or none: a hand-edited file may say anything.
const keysOf = (v: unknown): string[] => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : []);

// Every name `/model` offers, in the order the panel draws it: the reset, then the roles
// (`ai.roles`, in the order its keys come), then the ids of `ai.models` no role names. A
// role and an id of the same name are one row — the role's — so a name means one thing.
// Pure: `ai` in, rows out.
export function modelRows(ai: unknown): ModelRow[] {
  const cfg = asAi(ai);
  const base = baseModel(ai);
  const rows: ModelRow[] = [{ name: RESET, model: null, label: base ? `${RESET} (${base})` : RESET, window: modelWindow(ai, base) }];
  const named = new Set([RESET]);
  const mapped = new Set<string>();
  for (const role of keysOf(cfg.roles)) {
    const key = name(role);
    const model = key ? roleModel(ai, key) : undefined;
    if (!key || !model || named.has(key)) continue;
    named.add(key);
    mapped.add(model);
    rows.push({ name: key, model, label: `${key} → ${model}`, window: modelWindow(ai, model) });
  }
  for (const id of keysOf(cfg.models)) {
    const key = name(id);
    if (!key || named.has(key) || mapped.has(key)) continue;
    named.add(key);
    rows.push({ name: key, model: key, label: key, window: modelWindow(ai, key) });
  }
  return rows;
}

// What a typed name chooses: the reset, the id a role runs, or an id of the catalogue —
// an id a role maps to is still an id the person may name. Anything else is the line that
// sends them to the list.
export function modelChoice(ai: unknown, asked: unknown): { model: string | null } | { error: string } {
  const key = typeof asked === 'string' ? asked.trim() : '';
  if (key === RESET) return { model: null };
  const role = roleModel(ai, key);
  if (role) return { model: role };
  const catalogue = new Set(keysOf(asAi(ai).models).map(name).filter((id): id is string => !!id));
  if (catalogue.has(key)) return { model: key };
  const shown = typeof asked === 'string' ? key : String(asked ?? '');
  return { error: `no model or role "${shown}" here (/model lists them)` };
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
// `role: 'default'` anywhere in the provider maps, first in key order. Nothing carrying
// it means no first model — there is no fallback to a provider's first catalogue model:
// no marked first model, no model id sent.
export function firstModel(ai: unknown): { provider: string | undefined; id: string } | undefined {
  for (const [pid, raw] of Object.entries(providersOf(ai))) {
    for (const [mid, entry] of Object.entries(asRecord(asRecord(raw)?.models) ?? {})) {
      if (asRecord(entry)?.role === 'default') return { provider: pid, id: mid };
    }
  }
  return undefined;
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

// Which rung of the catalogue ladder a field resolved from: the model entry's own, the
// provider's `base`, the global `ai.<field>` key, or the built-in the caller owns.
export type CatalogRung = 'model' | 'base' | 'ai' | 'built-in';

// Fields that are a model's identity — read from the entry alone, never inherited from
// a provider's `base` or a global key.
const IDENTITY_FIELDS = new Set(['role', 'name', 'input']);

// A value the host reads for the field: windows and caps are positive integers, the
// reasoning shape is one of the two it knows, an effort level is a word. Anything else —
// a zero window, an unknown shape — is no value, and the climb goes on. A field with no
// rule of its own is read when it is present.
const isPositive = (v: unknown): boolean => positive(v) !== undefined;
const readsAs: Record<string, (v: unknown) => boolean> = {
  contextWindow: isPositive,
  maxTokens: isPositive,
  maxThinkingChars: isPositive,
  reasoning: (v) => v === 'effort' || v === 'toggle',
  effort: (v) => typeof v === 'string' && v !== '',
};
const reads = (field: string, v: unknown): boolean => (readsAs[field] ?? ((x: unknown) => x !== undefined))(v);

// The value a catalogue field resolves to for a model ref, and the rung it resolved
// from: the model entry's own field, the provider's `base` field, the global
// `ai.<field>` key, or nothing — the built-in rung, whose value is the caller's own
// default. The ref resolves as `resolveRef` does — `<provider>/<id>`, or a bare id on
// the marked-default provider; with no provider entry to resolve to, the flat
// `ai.models` entry is the model rung, so a config without providers reads as it always
// has. Identity fields (`role`, `name`, `input`) are read from the entry alone. Pure:
// `config.ai` in, a value and its rung out.
export function entryField(ai: unknown, ref: string | undefined, field: string): { value: unknown; rung: CatalogRung } {
  const text = name(ref);
  let entry: Record<string, unknown> | undefined;
  let base: Record<string, unknown> | undefined;
  if (text) {
    const r = resolveRef(ai, text);
    const pe = providerEntry(ai, r.provider ?? markedDefaultId(ai));
    const flat = asRecord(asRecord(ai)?.models);
    entry = pe ? asRecord(asRecord(pe.models)?.[r.id]) : asRecord(flat?.[r.id]);
    base = pe ? asRecord(pe.base) : undefined;
  }
  const inherited = !IDENTITY_FIELDS.has(field);
  if (entry && reads(field, entry[field])) return { value: entry[field], rung: 'model' };
  if (inherited && base && reads(field, base[field])) return { value: base[field], rung: 'base' };
  if (inherited && reads(field, asRecord(ai)?.[field])) return { value: asRecord(ai)?.[field], rung: 'ai' };
  return { value: undefined, rung: 'built-in' };
}
