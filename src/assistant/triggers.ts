// The person's trigger bindings: a structured event a plugin raises names a rule, and the
// `triggers` subtree of the person's own config binds that rule to the pipelines an event
// starts. This module is pure: it reads the subtree the config object holds and turns an
// event's payload into captures and a dedupe key, never touching the disk or the daemon.
import type { TriggerRow } from '../server/protocol.js';
import { hashArgs } from './pipeline-door.js';
import type { PipelineDef } from './pipeline-defs.js';

// A rule name is a plain word — a config path segment, so `config set
// triggers.<rule>.pipelines '[…]'` reaches it (the same grammar as a provider id).
export const RULE_NAME = /^[^./]+$/;

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => !!v && typeof v === 'object' && !Array.isArray(v);

// A rule name shown in a refusal: control characters flattened to spaces and the text
// clipped, so a long or hostile name is never echoed whole.
const shownRule = (rule: string): string => {
  const flat = rule.replace(/[\u0000-\u001f\u007f]/g, ' ');
  return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat;
};

// What a malformed value is, in words a plugin author reads.
const kindOf = (value: unknown): string => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return `a ${typeof value}`;
};

// Why a rule name cannot name an event binding, or null when it can. A rule is a config
// path segment — a plain word with no `.` or `/` — and no control character belongs in
// one. The length cap on the person's verbs lives with the verbs, not here.
export function ruleRefusal(rule: string): string | null {
  if (typeof rule !== 'string' || rule === '') return 'the rule name is empty — a rule is a plain word';
  const shown = shownRule(rule);
  if (rule.includes('.')) return `the rule «${shown}» carries "." — a rule is a plain word, no "." or "/" in it`;
  if (rule.includes('/')) return `the rule «${shown}» carries "/" — a rule is a plain word, no "." or "/" in it`;
  if (/[\u0000-\u001f\u007f]/.test(rule)) return `the rule «${shown}» carries a control character — a rule is a plain word`;
  if (!RULE_NAME.test(rule)) return `the rule «${shown}» is not a rule name — a plain word, no "." or "/" in it`;
  return null;
}

// One event payload as the bus carries it: an object whose `captures` are the argument
// values a pipeline may take, whose `dryRun === true` marks a rehearsal and whose optional
// `eventId` names the event itself for the dedupe. Only those keys are read — the note text
// the bus may carry alongside stays display-only, and any other key is ignored. An
// `eventId` that is not a non-empty string of at most 200 characters is dropped
// (`eventIdDropped`) and never fails the payload. A malformed payload is a message, never a
// throw.
export function parseEventPayload(payload: unknown):
  | { ok: true; captures: Record<string, unknown>; dryRun: boolean; eventId?: string; eventIdDropped?: true }
  | { ok: false; message: string } {
  if (!isPlain(payload)) {
    return { ok: false, message: `the event payload must be an object — got ${kindOf(payload)}` };
  }
  let captures: Record<string, unknown> = {};
  const rawCaptures = payload.captures;
  if (rawCaptures !== undefined) {
    if (!isPlain(rawCaptures)) {
      return { ok: false, message: `the event payload captures must be an object of strings, numbers and booleans — got ${kindOf(rawCaptures)}` };
    }
    const entries: Array<[string, unknown]> = [];
    for (const [name, value] of Object.entries(rawCaptures)) {
      const scalar = typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
      if (!scalar) {
        return { ok: false, message: `the capture «${name}» must be a string, a number or a boolean — got ${kindOf(value)}` };
      }
      entries.push([name, value]);
    }
    // `fromEntries` defines own properties, so a capture named `__proto__` stays data.
    captures = Object.fromEntries(entries);
  }
  const rawDryRun = payload.dryRun;
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    return { ok: false, message: `the event payload dryRun must be true or false — got ${kindOf(rawDryRun)}` };
  }
  const rawEventId = payload.eventId;
  const eventId = typeof rawEventId === 'string' && rawEventId !== '' && rawEventId.length <= 200 ? rawEventId : undefined;
  const eventIdDropped = rawEventId !== undefined && eventId === undefined;
  return {
    ok: true,
    captures,
    dryRun: rawDryRun === true,
    ...(eventId !== undefined ? { eventId } : {}),
    ...(eventIdDropped ? { eventIdDropped: true as const } : {}),
  };
}

// The claim one fired event holds: the plugin that raised it, the rule, the pipeline bound
// to it and a hash of the bound capture values. The pipeline is in the key because one
// rule may name several pipelines, each firing its own run. The hash sorts the capture
// names, so the order a plugin lists them in never changes the key. An `eventId`, when the
// event carries one, is a trailing segment: two events with the same captures and different
// ids hold a claim each, and the same id twice is one claim.
export function eventDedupeKey(plugin: string, rule: string, pipeline: string, values: Record<string, string>, eventId?: string): string {
  const base = `event:${plugin}:${rule}:${pipeline}:${hashArgs(values)}`;
  return eventId === undefined ? base : `${base}:${eventId}`;
}

// The captures a pipeline's argument spec declares, and only those: a capture no argument
// declares is dropped with a log line naming the pipeline and the dropped capture, so
// nothing beyond the declared arguments is passed on. Defaults and type checks belong to
// the binding.
export function capturesFor(def: PipelineDef, captures: Record<string, unknown>, log: (line: string) => void): Record<string, unknown> {
  const kept: Array<[string, unknown]> = [];
  for (const [name, value] of Object.entries(captures)) {
    if (Object.hasOwn(def.args, name)) kept.push([name, value]);
    else log(`pipeline «${def.name}»: the capture «${name}» is dropped — the pipeline declares no argument of that name`);
  }
  return Object.fromEntries(kept);
}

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
