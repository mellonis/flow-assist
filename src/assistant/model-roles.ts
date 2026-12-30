// What a model is and what it can hold (`config.ai`): the window of each model ref,
// the role marks on the catalogue entries, the `ai.providers` records a ref resolves
// against, and the catalogue ladder every lookup climbs (entry over `base` over global
// over built-in). A conversation runs ONE model ref; an agent file and the `subagent`
// tool ask for a ROLE, so a file that travels between machines names `fast` and the
// machine says what that runs on WITHIN the provider the conversation is scoped to
// (ask-children-spec.md (models)); a scope's `model:` names a class or a
// `<provider>/<id>` ref, resolved by the ladder the same way. Pure: `config.ai` in,
// values out.
import { DEFAULT_CONTEXT_WINDOW, short } from './context-meter.js';
import type { PanelRow } from './command-panel.js';

const name = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
// A window as configured: a whole positive number, or no value at all. A fraction, a
// string or a boolean is none — the schema takes `z.number().int().positive()`, and a
// hand-edited file that breaks it must never become a zero window.
const positive = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined;

// The first model's ref: the catalogue entry carrying `role: 'default'` — the bare id
// when its provider is the marked-default one (what a bare id means at resolution),
// `<provider>/<id>` otherwise. No carrier means no first model: there is no fallback
// to a provider's first catalogue model — no marked first model, no model id sent.
export function baseModel(ai: unknown): string | undefined {
  const first = firstModel(ai);
  return first ? refOf(ai, first.provider, first.id) : undefined;
}

// The catalogue of `ai.providers.<id>`: an empty map for an absent provider, or a
// record that carries no catalogue.
const catalogueOf = (ai: unknown, provider: string | undefined): Record<string, unknown> =>
  asRecord(asRecord(providerEntry(ai, provider))?.models) ?? {};

// The model id carrying `role` WITHIN a provider — the marked-default provider when
// none is given — or undefined when that provider holds none or is not there (the
// start then degrades: the conversation's model, and one note).
export function roleModel(ai: unknown, role: unknown, provider?: string): string | undefined {
  const key = name(role);
  if (!key) return undefined;
  for (const [mid, entry] of Object.entries(catalogueOf(ai, provider ?? markedDefaultId(ai)))) {
    if (asRecord(entry)?.role === key) return mid;
  }
  return undefined;
}

// The window of a model ref: its catalogue entry's own `contextWindow`, the
// provider's `base` field, `ai.contextWindow`, else 200k. A conversation measures
// against the window of the model it runs — `ctx N%`, the automatic compaction, the
// recall threshold.
export function modelWindow(ai: unknown, model: string | undefined): number {
  return positive(entryField(ai, model, 'contextWindow').value) ?? DEFAULT_CONTEXT_WINDOW;
}

// What a start that asked for a role gets: the holder's ref WITHIN the provider the
// conversation is scoped to, or the line the chat and the tool say when that provider
// holds no such role. The work goes on either way.
export function roleStart(ai: unknown, role: unknown, provider?: string): { model?: string; note?: string } {
  const key = name(role);
  if (!key) return {};
  const pid = provider ?? markedDefaultId(ai);
  const holder = roleModel(ai, key, pid);
  if (holder) return { model: refOf(ai, pid, holder) };
  return {
    note: pid
      ? `role "${key}" is not held here (${pid}) — using the conversation's model`
      : `role "${key}" is not held here — using the conversation's model`,
  };
}

// A model ref as a scope's `model:` writes it: a CLASS (`default`, `fast`, `deep` — the
// role words a catalogue entry carries) or a model REF (`<provider>/<id>`, or a bare id
// within the run's provider).
export type ModelRef = { kind: 'class'; name: string } | { kind: 'ref'; provider?: string; id: string };

// The words a class is: a bare word that is one of them names a class, and any other
// text names a model of the run's provider.
const CLASS_NAMES: readonly string[] = ['default', 'fast', 'deep'];

// The classes a class falls back to within the run's provider, nearest first, when the
// provider holds no holder of the one asked for.
const CLASS_FALLBACK: Record<string, readonly string[]> = {
  deep: ['fast', 'default'],
  fast: ['default'],
  default: [],
};

// What a scope's `model:` names: a class word, or a ref. A string carrying a `/` names
// its provider before the first one (the provider is checked against `ai.providers` at
// resolution, which has the config); any other word is a bare model id within the run's
// provider.
export function parseModelRef(raw: string): ModelRef {
  const text = raw.trim();
  if (CLASS_NAMES.includes(text)) return { kind: 'class', name: text };
  const cut = text.indexOf('/');
  if (cut > 0) return { kind: 'ref', provider: text.slice(0, cut), id: text.slice(cut + 1) };
  return { kind: 'ref', id: text };
}

// What a model ref resolves to: the model the run takes, and — when the exact ask was
// not met — one note saying what was asked and what is used instead. Never an error: a
// ref that resolves to nothing leaves `model` out, and the run keeps the conversation's
// model.
// - A ref naming a provider resolves against THAT provider's catalogue, whatever the
//   run's provider is;
// - a bare id resolves within the run's provider (the argument, else the marked-default
//   one);
// - a class resolves within the run's provider along the ladder: the asked class, its
//   nearest classes (`deep` → `fast` → `default`, `fast` → `default`), the first model
//   that provider holds, and the first model anywhere (`firstModel`) when the provider
//   holds none at all.
export function resolveModelRef(ai: unknown, ref: ModelRef, provider?: string): { model?: string; note?: string } {
  const pid = provider ?? markedDefaultId(ai);
  if (ref.kind === 'class') return classStart(ai, ref.name, pid);
  if (ref.provider !== undefined) {
    const p = ref.provider;
    if (Object.prototype.hasOwnProperty.call(catalogueOf(ai, p), ref.id)) return { model: refOf(ai, p, ref.id) };
    return { note: `model "${p}/${ref.id}" is not held here — using the conversation's model` };
  }
  if (pid && Object.prototype.hasOwnProperty.call(catalogueOf(ai, pid), ref.id)) return { model: refOf(ai, pid, ref.id) };
  return {
    note: pid
      ? `model "${ref.id}" is not held here (${pid}) — using the conversation's model`
      : `model "${ref.id}" is not held here — using the conversation's model`,
  };
}

// A class within the run's provider, climbed: the asked class, its nearest classes, the
// first model the provider holds, else the first model anywhere. Every rung but the
// asked one is one note naming what was asked and what is used.
function classStart(ai: unknown, asked: string, pid: string | undefined): { model?: string; note?: string } {
  const held = (cls: string): string | undefined => roleModel(ai, cls, pid);
  const holder = held(asked);
  if (holder && pid) return { model: refOf(ai, pid, holder) };
  for (const cls of CLASS_FALLBACK[asked] ?? []) {
    const near = held(cls);
    if (near && pid) return { model: refOf(ai, pid, near), note: `model class "${asked}" is not held here — using "${cls}"` };
  }
  const own = pid ? Object.keys(catalogueOf(ai, pid))[0] : undefined;
  if (own && pid) return { model: refOf(ai, pid, own), note: `model class "${asked}" is not held here — using "${own}"` };
  const first = firstModel(ai);
  if (first) return { model: refOf(ai, first.provider, first.id), note: `model class "${asked}" is not held here — using "${first.id}"` };
  return {
    note: pid
      ? `model class "${asked}" is not held here (${pid}) — using the conversation's model`
      : `model class "${asked}" is not held here — using the conversation's model`,
  };
}

// A name `/model` offers. `name` is what the person types (`default`, a bare id of the
// scope's catalogue, or a ref); `model` what the session runs for it — null for the
// reset, which puts the session back on the first model; `label` what the chat and the
// panel read; `window` what the conversation would measure against; `provider`,
// `providerName` and `role` attribute the row to the catalogue entry it names.
export type ModelRow = {
  name: string;
  model: string | null;
  label: string;
  window?: number;
  provider?: string;
  providerName?: string;
  role?: string;
};

// The word that takes a session back to the first model. Reserved: no role or id
// shadows it.
const RESET = 'default';

// The display name of a catalogue entry: its own `name`, the id when unset.
const displayNameOf = (ai: unknown, provider: string, id: string): string =>
  name(asRecord(catalogueOf(ai, provider)[id])?.name) ?? id;

// The provider's display name: its own `name`, the id when unset. The `/model` panel's
// group headers read it — an empty catalogue has no rows to read a name from.
export const providerNameOf = (ai: unknown, provider: string): string =>
  name(providerEntry(ai, provider)?.name) ?? provider;

// One catalogue entry as a row: the scope's rows are typed as the bare id and run the
// ref `refOf` gives (bare on the marked-default provider); the other providers' rows
// are typed and run as the ref `<provider>/<id>`.
const rowFor = (ai: unknown, pid: string, id: string, entry: unknown, scope: boolean): ModelRow => {
  const role = name(asRecord(entry)?.role);
  const model = scope ? refOf(ai, pid, id) : `${pid}/${id}`;
  const label = displayNameOf(ai, pid, id);
  return {
    name: scope ? id : `${pid}/${id}`,
    model,
    label: role ? `${label} · ${role}` : label,
    window: modelWindow(ai, model),
    provider: pid,
    providerName: providerNameOf(ai, pid),
    ...(role ? { role } : {}),
  };
};

// Every name `/model` offers, in the order the list draws it: the reset, then the scope
// provider's catalogue as bare rows, then every other provider's catalogue as refs —
// each provider's entries in key order. `scope` is the asking conversation's provider
// (the marked-default provider when none is given); an id named RESET is never a row —
// the reset means it. Pure: `ai` in, rows out.
export function modelRows(ai: unknown, scope?: string): ModelRow[] {
  const first = firstModel(ai);
  const base = baseModel(ai);
  const rows: ModelRow[] = [{
    name: RESET,
    model: null,
    label: first ? `${RESET} (${displayNameOf(ai, first.provider, first.id)} · ${providerNameOf(ai, first.provider)})` : RESET,
    window: modelWindow(ai, base),
  }];
  const pid = scope ?? markedDefaultId(ai);
  for (const [other, raw] of Object.entries(providersOf(ai))) {
    if (!asRecord(raw) || other !== pid) continue;
    for (const [id, entry] of Object.entries(catalogueOf(ai, other))) {
      if (id !== RESET) rows.push(rowFor(ai, other, id, entry, true));
    }
  }
  for (const [other, raw] of Object.entries(providersOf(ai))) {
    if (!asRecord(raw) || other === pid) continue;
    for (const [id, entry] of Object.entries(catalogueOf(ai, other))) {
      if (id !== RESET) rows.push(rowFor(ai, other, id, entry, false));
    }
  }
  return rows;
}

// What a typed name chooses: the reset, a role word resolved WITHIN the scope, or a ref
// whose provider's catalogue carries its id (a bare id is the scope's own). Anything
// else is the line that sends them to the list.
export function modelChoice(ai: unknown, asked: unknown, scope?: string): { model: string | null } | { error: string } {
  const key = typeof asked === 'string' ? asked.trim() : '';
  if (key === RESET) return { model: null };
  const pid = scope ?? markedDefaultId(ai);
  const holder = roleModel(ai, key, pid);
  if (holder) return { model: refOf(ai, pid, holder) };
  const r = resolveRef(ai, key);
  if (Object.prototype.hasOwnProperty.call(catalogueOf(ai, r.provider ?? pid), r.id)) {
    return { model: r.provider ? `${r.provider}/${r.id}` : refOf(ai, pid, r.id) };
  }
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

// The `ai.providers` records as written: an empty map for an absent or non-object one.
export const providersOf = (ai: unknown): Record<string, unknown> =>
  asRecord(asRecord(ai)?.providers) ?? {};

// A model of a provider as a ref: the bare id when the provider is the marked-default
// one (a bare id means that provider at resolution), `<provider>/<id>` otherwise.
const refOf = (ai: unknown, provider: string | undefined, id: string): string =>
  provider && provider !== markedDefaultId(ai) ? `${provider}/${id}` : id;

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
// no marked first model, no model id sent. The provider is a key of the map it was found
// in, so it is always a string — empty only for a hand-written `providers` with an empty
// id, which the schema refuses.
export function firstModel(ai: unknown): { provider: string; id: string } | undefined {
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

// The fields the global `ai.<field>` rung answers: the two the schema carries there
// (`ai.contextWindow`, `ai.maxTokens`). The rest — how far thinking runs, the shape it
// rides the wire in, the effort level — live on the catalogue entry and the provider's
// `base` alone, so their climb stops at the `base` rung.
const GLOBAL_FIELDS = new Set(['contextWindow', 'maxTokens']);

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
  const global = inherited && GLOBAL_FIELDS.has(field);
  if (entry && reads(field, entry[field])) return { value: entry[field], rung: 'model' };
  if (inherited && base && reads(field, base[field])) return { value: base[field], rung: 'base' };
  if (global && reads(field, asRecord(ai)?.[field])) return { value: asRecord(ai)?.[field], rung: 'ai' };
  return { value: undefined, rung: 'built-in' };
}

// Which rung of the catalogue ladder a field resolves from for a model ref — the model
// entry's own, the provider's `base`, the global `ai.<field>` key (the fields that have
// one), or the built-in the caller owns. The word `configSource` names for an unset
// catalogue leaf. Pure: `config.ai` in, a rung out.
export function ladderSource(ai: unknown, ref: string | undefined, field: string): CatalogRung {
  return entryField(ai, ref, field).rung;
}

// The bare `/model` panel's rows: the reset first, then per provider — the marked-default
// one first, the rest in key order — a dim group header followed by that provider's
// models as `modelRows` types them for the scope (the scope's own as bare ids, the other
// providers' as refs). The mark is the choice the session names (`modelSet`): the reset
// row while it names no model of its own. A provider with an empty catalogue still shows
// its header. Pure: `config.ai` in, panel rows out. The TUI's panel and the daemon's
// wire draw (`modelPanel`) share this one builder.
export function modelPanelRows(ai: unknown, scope: string | undefined, modelSet: string | null | undefined): PanelRow[] {
  const set = modelSet ?? null;
  const rows = modelRows(ai, scope);
  const reset = rows[0];
  if (!reset) return [];
  const panel: PanelRow[] = [{
    id: reset.name,
    text: reset.label,
    ...(reset.window ? { detail: short(reset.window) } : {}),
    ...(reset.model === set ? { tone: 'ok' as const } : {}),
  }];
  const ids = Object.keys(providersOf(ai));
  const defaultId = markedDefaultId(ai);
  for (const pid of defaultId ? [defaultId, ...ids.filter((id) => id !== defaultId)] : ids) {
    const provider = providerNameOf(ai, pid);
    panel.push({ id: `group:${pid}`, text: pid === defaultId ? `${provider} · default` : provider, kind: 'group' });
    for (const r of rows.filter((row) => row.provider === pid)) {
      panel.push({
        id: r.name,
        text: r.label,
        ...(r.window ? { detail: short(r.window) } : {}),
        ...(r.model === set ? { tone: 'ok' as const } : {}),
      });
    }
  }
  return panel;
}
