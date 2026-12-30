// The person's trigger bindings: a structured event a plugin raises names a rule, and the
// `triggers` subtree of the person's own config binds that rule to the pipelines an event
// starts. This module is pure: it reads the subtree the config object holds and never
// touches the disk or the daemon.
import type { TriggerRow } from '../server/protocol.js';

// A rule name is a plain word — a config path segment, so `config set
// triggers.<rule>.pipelines '[…]'` reaches it (the same grammar as a provider id).
export const RULE_NAME = /^[^./]+$/;

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => !!v && typeof v === 'object' && !Array.isArray(v);

// One binding as the config holds it: the rule name is its key, the pipelines default to
// none (an entry with no pipelines starts nothing), `paused` reads as false when absent,
// and `project` is omitted when absent or empty.
function bindingOf(rule: string, raw: unknown): TriggerRow | null {
  if (!isPlain(raw)) return null;
  const pipelines = Array.isArray(raw.pipelines) ? raw.pipelines.filter((n): n is string => typeof n === 'string') : [];
  const project = typeof raw.project === 'string' && raw.project ? raw.project : undefined;
  return { rule, pipelines, paused: raw.paused === true, ...(project !== undefined ? { project } : {}) };
}

// The bindings the person's config holds, sorted by rule. A missing or malformed subtree
// reads as no bindings, never as an error, and an entry whose key is not a rule name (a
// dot or a slash) is dropped: no event can name it and no pause can reach it.
export function listTriggers(config: Record<string, unknown>): TriggerRow[] {
  const subtree = config.triggers;
  if (!isPlain(subtree)) return [];
  const rows: TriggerRow[] = [];
  for (const [rule, raw] of Object.entries(subtree)) {
    if (!RULE_NAME.test(rule)) continue;
    const row = bindingOf(rule, raw);
    if (row) rows.push(row);
  }
  return rows.sort((a, b) => (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0));
}
