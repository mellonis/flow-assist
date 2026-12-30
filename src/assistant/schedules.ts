// Schedules: one cron-subset line and a zone id per entry, the registry the daemon reads
// before every tick, and the occurrence model that turns a line into planned instants. A
// schedule slot is named by `schedule:<id>@<plannedAt ISO>`, the same key the runs ledger
// and the dedupe registry use; a missed window packs into ONE catch-up run whose facts
// name every planned instant, and the occurrence marks its instants consumed before the
// run's first turn (the dedupe registry's record-first law). A sleep costs one registry
// read and at most `MISSED_WINDOW_MAX` kept instants whatever its length: the walk starts
// at now and counts the older slots it drops.
//
// The registry lives in the daemon's own state (`<host state>/pipelines/schedules.json`,
// 0600, resolved on every call): the person's CLI writes it, the daemon reads it each
// tick. A registry that cannot be read is NOT an empty one — a tick fires nothing and an
// add or a remove refuses rather than overwrite what it could not see. The tick's own
// write re-reads first and lays only its `nextAt` advances on the fresh rows, so a
// person's add or remove that lands mid-tick survives.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir, inModelShell } from '../config/load.js';
import { findAgents, resolveAgent, type PluginAgentSource } from './agent-find.js';
import { findScopes } from './scope-find.js';
import { scopeChainOf } from './scope-resolve.js';
import { recordAgentStart } from './agent-trust.js';
import { catchupFacts, plannedFacts } from './catchup.js';
import { pipelineBounds, pipelineClock } from './pipeline-runs.js';
import {
  appendRun, forgetDedupe, pruneDedupe, readDedupeSnapshot, readRuns, recordDedupeMany, seenIn, stampDedupeSession,
  type DedupeRecord,
} from './runs-ledger.js';
import { redactSecrets } from './secrets.js';
import { dirAllowed, realOf } from './shell.js';
import type { EntryState, ScheduleEntry } from './schedule-file.js';
import type { PipelineLaunchOutcome, PipelineLaunchSpec, RunRow, ScheduleRow, ScheduleSpec } from '../server/protocol.js';

// The registry's own file, under the daemon's state directory. Resolved on every call: an
// import-time path would pin the person's own state in a test.
export const schedulesPath = (): string => path.join(hostStateDir(), 'pipelines', 'schedules.json');

// The line's five fields, parsed and expanded: one sorted list per field, and whether the
// day-of-month or day-of-week field was a bare `*` (the POSIX OR rule needs both).
export interface CronSchedule {
  minutes: number[];
  hours: number[];
  days: number[];
  months: number[];
  weekdays: number[];
  domAny: boolean;
  dowAny: boolean;
}
export type ParsedScheduleLine = { ok: true; cron: CronSchedule } | { refused: string };

const FIELD_NAMES: ReadonlyArray<{ name: string; min: number; max: number }> = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day of week', min: 0, max: 6 },
];

const range = (min: number, max: number): number[] => Array.from({ length: max - min + 1 }, (_, i) => min + i);

// One field of the pinned grammar: `*`, `*/n`, a bare value, a range `a-b`, and lists of
// those. Anything else — a sixth field, a step on a range, an empty list entry — refuses by
// name, so a typo never becomes a schedule that silently never fires.
function parseField(text: string, name: string, min: number, max: number): { values: number[]; any: boolean } | { refused: string } {
  const fail = (why: string) => ({ refused: `${name}: ${why} (the line is \`minute hour day-of-month month day-of-week\`)` });
  if (!text) return fail('the field is empty');
  const values = new Set<number>();
  let any = text === '*';
  for (const part of text.split(',')) {
    if (!part) return fail('an empty list entry');
    if (part === '*') {
      for (const v of range(min, max)) values.add(v);
      continue;
    }
    if (part.startsWith('*/')) {
      const step = Number(part.slice(2));
      if (!Number.isInteger(step) || step < 1) return fail(`"${part}" is not a step`);
      for (let v = min; v <= max; v += step) values.add(v);
      continue;
    }
    const dash = part.indexOf('-');
    if (dash > 0) {
      if (part.indexOf('-', dash + 1) !== -1) return fail(`"${part}" is not a range`);
      const a = Number(part.slice(0, dash));
      const b = Number(part.slice(dash + 1));
      if (!Number.isInteger(a) || !Number.isInteger(b)) return fail(`"${part}" is not a range`);
      if (a < min || a > max) return fail(`${a} is out of range ${min}-${max}`);
      if (b < min || b > max) return fail(`${b} is out of range ${min}-${max}`);
      if (a > b) return fail(`"${part}" ends before it starts`);
      for (let v = a; v <= b; v++) values.add(v);
      continue;
    }
    if (!/^\d+$/.test(part)) return fail(`"${part}" is not a value, a range or \`*\``);
    const v = Number(part);
    if (v < min || v > max) return fail(`${v} is out of range ${min}-${max}`);
    values.add(v);
  }
  if (!values.size) return fail('no value in it');
  return { values: [...values].sort((a, b) => a - b), any };
}

// The line as the pinned grammar reads it: `m h dom mon dow`, no seconds.
export function parseScheduleLine(line: string): ParsedScheduleLine {
  const fields = (line ?? '').trim().split(/\s+/).filter(Boolean);
  if (fields.length !== 5) {
    return { refused: `a schedule line is five fields \`m h dom mon dow\` (no seconds) — got ${fields.length}` };
  }
  const parsed: Array<{ values: number[]; any: boolean }> = [];
  for (let i = 0; i < 5; i++) {
    const got = parseField(fields[i]!, FIELD_NAMES[i]!.name, FIELD_NAMES[i]!.min, FIELD_NAMES[i]!.max);
    if ('refused' in got) return { refused: `bad schedule line "${line}" — ${got.refused}` };
    parsed.push(got);
  }
  return {
    ok: true,
    cron: {
      minutes: parsed[0]!.values,
      hours: parsed[1]!.values,
      days: parsed[2]!.values,
      months: parsed[3]!.values,
      weekdays: parsed[4]!.values,
      domAny: parsed[2]!.any,
      dowAny: parsed[4]!.any,
    },
  };
}

// A time zone the host can do arithmetic in: an Intl zone id such as `Europe/Moscow`.
export function validateZone(tz: string): string | null {
  if (typeof tz !== 'string' || !tz.trim()) return 'a time zone is required';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() });
    return null;
  } catch {
    return `unknown time zone "${tz}" — use a zone id like Europe/Moscow`;
  }
}

// The zone's wall clock at one instant, to the minute.
interface Wall { y: number; m: number; d: number; hour: number; minute: number }
const formatters = new Map<string, Intl.DateTimeFormat>();
function wallOf(tz: string, at: number): Wall {
  let format = formatters.get(tz);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    formatters.set(tz, format);
  }
  const parts = format.formatToParts(new Date(at));
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  return { y: get('year'), m: get('month'), d: get('day'), hour: get('hour'), minute: get('minute') };
}

const sameWall = (a: Wall, b: Wall): boolean =>
  a.y === b.y && a.m === b.m && a.d === b.d && a.hour === b.hour && a.minute === b.minute;

// The zone's offset at an instant, to the minute: the wall clock read as if it were UTC,
// less the instant itself.
function offsetAt(tz: string, at: number): number {
  const wall = wallOf(tz, at);
  return Date.UTC(wall.y, wall.m - 1, wall.d, wall.hour, wall.minute) - Math.floor(at / 60_000) * 60_000;
}

// The instant a wall clock names in the zone: the offset is guessed from the naive stamp
// and refined once. A wall time a spring-forward skipped has no instant — null, so the
// occurrence is simply absent that day; an autumn overlap keeps the earlier instant.
function instantOfWall(tz: string, wall: Wall): number | null {
  const naive = Date.UTC(wall.y, wall.m - 1, wall.d, wall.hour, wall.minute);
  const first = naive - offsetAt(tz, naive);
  const second = naive - offsetAt(tz, first);
  const found: number[] = [];
  for (const guess of [first, second]) {
    if (sameWall(wallOf(tz, guess), wall)) found.push(guess);
  }
  return found.length ? Math.min(...found) : null;
}

const minuteOfDay = (hour: number, minute: number): number => hour * 60 + minute;

function dayMatches(cron: CronSchedule, y: number, m: number, d: number): boolean {
  if (!cron.months.includes(m)) return false;
  const dom = cron.days.includes(d);
  const dow = cron.weekdays.includes(new Date(Date.UTC(y, m - 1, d)).getUTCDay());
  if (cron.domAny && cron.dowAny) return true;
  if (cron.domAny) return dow;
  if (cron.dowAny) return dom;
  // POSIX: with both restricted, a day matching either field is a match.
  return dom || dow;
}

// The candidate wall-clock minutes of one day, the line's own order.
function candidateMinutes(cron: CronSchedule): Array<{ hour: number; minute: number }> {
  const out: Array<{ hour: number; minute: number }> = [];
  for (const hour of cron.hours) for (const minute of cron.minutes) out.push({ hour, minute });
  return out.sort((a, b) => minuteOfDay(a.hour, a.minute) - minuteOfDay(b.hour, b.minute));
}

// How far ahead an occurrence is looked for. A line with no real date (31 February) never
// matches; five years is a bound no honest line reaches, and the add refuses a null next.
const HORIZON_DAYS = 366 * 5;

// The first planned instant strictly after `afterMs`, on the zone's wall.
export function nextInstant(cron: CronSchedule, tz: string, afterMs: number): number | null {
  const start = wallOf(tz, afterMs);
  const minutes = candidateMinutes(cron);
  for (let offset = 0; offset < HORIZON_DAYS; offset++) {
    const day = new Date(Date.UTC(start.y, start.m - 1, start.d + offset));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    if (!dayMatches(cron, y, m, d)) continue;
    for (const { hour, minute } of minutes) {
      const at = instantOfWall(tz, { y, m, d, hour, minute });
      if (at !== null && at > afterMs) return at;
    }
  }
  return null;
}

// ─── the three kinds ────────────────────────────────────────────────────────

// One entry's kind, parsed: a cron line, one moment, or a plain interval.
export type EntryKind =
  | { kind: 'cron'; cron: CronSchedule }
  | { kind: 'at'; ms: number }
  | { kind: 'every'; ms: number };

// The host's own zone, used where an entry names none.
const defaultZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const isLeap = (y: number): boolean => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const daysInMonth = (y: number, m: number): number => (m === 2 && isLeap(y) ? 29 : DAYS_IN_MONTH[m - 1]!);

// A wall-clock stamp that names a real date and time.
const realWall = (y: number, m: number, d: number, hour: number, minute: number, second = 0): boolean =>
  m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m)
  && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;

// A UTC instant from parts, without the two-digit-year quirk of `Date.UTC`.
function utcMs(y: number, m: number, d: number, hour: number, minute: number, second: number, ms: number): number {
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d);
  date.setUTCHours(hour, minute, second, ms);
  return date.getTime();
}

const AT_INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:([zZ])|([+-])(\d{2}):?(\d{2}))$/;
const AT_WALL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/;

// One moment: an ISO instant with an offset is exactly that instant (the offset wins, so
// `timezone` is not read); a bare wall time is read in the given zone, or the host's own
// zone when none is given (the parser itself is callable with one argument; `parseEntryKind`
// requires the entry's own zone for a shared file).
export function parseAt(text: string, timezone?: string): { ok: true; ms: number } | { refused: string } {
  const raw = (text ?? '').trim();
  const instant = AT_INSTANT.exec(raw);
  if (instant) {
    const y = Number(instant[1]);
    const m = Number(instant[2]);
    const d = Number(instant[3]);
    const hour = Number(instant[4]);
    const minute = Number(instant[5]);
    const second = instant[6] === undefined ? 0 : Number(instant[6]);
    const ms = instant[7] === undefined ? 0 : Number(instant[7].padEnd(3, '0'));
    if (!realWall(y, m, d, hour, minute, second)) {
      return { refused: `at: "${raw}" is not a real date and time` };
    }
    let offsetMinutes = 0;
    if (instant[8] === undefined) {
      const offsetHour = Number(instant[10]);
      const offsetMinute = Number(instant[11]);
      if (offsetHour > 23 || offsetMinute > 59) {
        return { refused: `at: "${raw}" has an out-of-range offset` };
      }
      offsetMinutes = (instant[9] === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute);
    }
    return { ok: true, ms: utcMs(y, m, d, hour, minute, second, ms) - offsetMinutes * 60_000 };
  }
  const wall = AT_WALL.exec(raw);
  if (wall) {
    const y = Number(wall[1]);
    const m = Number(wall[2]);
    const d = Number(wall[3]);
    const hour = Number(wall[4]);
    const minute = Number(wall[5]);
    if (!realWall(y, m, d, hour, minute)) {
      return { refused: `at: "${raw}" is not a real date and time` };
    }
    let zone: string;
    if (timezone !== undefined) {
      const bad = validateZone(timezone);
      if (bad) return { refused: `at: ${bad}` };
      zone = timezone.trim();
    } else {
      zone = defaultZone();
    }
    const at = instantOfWall(zone, { y, m, d, hour, minute });
    if (at === null) {
      return { refused: `at: "${raw}" is a wall time ${zone} skips — no instant` };
    }
    return { ok: true, ms: at };
  }
  return {
    refused: `at: "${raw}" is not an ISO instant with an offset or a wall time YYYY-MM-DD HH:MM`,
  };
}

const EVERY_LINE = /^(\d+)([mhd])$/;
const EVERY_SECONDS = /^(\d+)(?:ms|s)$/i;
const MINUTE_MS = 60_000;
// The largest instant a JavaScript Date holds; an interval past it could never plan a slot.
const MAX_DATE_MS = 8_640_000_000_000_000;
const EVERY_UNIT_MS: Record<string, number> = {
  m: MINUTE_MS,
  h: 60 * MINUTE_MS,
  d: 24 * 60 * MINUTE_MS,
};

// A plain interval `<n><unit>` with unit m, h or d; under one minute refuses by name.
export function parseEvery(text: string): { ok: true; ms: number } | { refused: string } {
  const raw = (text ?? '').trim();
  if (EVERY_SECONDS.test(raw)) {
    return { refused: `every: "${raw}" is under the one-minute floor — the tick is 30 s` };
  }
  const match = EVERY_LINE.exec(raw);
  if (!match) {
    return { refused: `every: "${raw}" is not an interval — write <n>m, <n>h or <n>d (e.g. 30m, 1h, 2d)` };
  }
  const count = Number(match[1]);
  if (!Number.isSafeInteger(count) || count <= 0) {
    return { refused: `every: "${raw}" must be a positive count` };
  }
  const ms = count * EVERY_UNIT_MS[match[2]!]!;
  if (!Number.isSafeInteger(ms) || ms > MAX_DATE_MS) {
    return { refused: `every: "${raw}" is past the host clock's range` };
  }
  if (ms < MINUTE_MS) {
    return { refused: `every: "${raw}" is under the one-minute floor — the tick is 30 s` };
  }
  return { ok: true, ms };
}

// An entry's kind: exactly one of cron, at or every; the zone validates when given.
export function parseEntryKind(
  entry: Pick<ScheduleEntry, 'cron' | 'at' | 'every' | 'timezone'>,
): { ok: true; kind: EntryKind } | { refused: string } {
  const kinds: Array<{ key: 'cron' | 'at' | 'every'; text: string }> = [];
  for (const key of ['cron', 'at', 'every'] as const) {
    const value = entry[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.trim() === '') {
      return { refused: `${key} must be non-empty text — an entry names one of cron, at or every` };
    }
    kinds.push({ key, text: value });
  }
  if (kinds.length === 0) {
    return { refused: 'an entry names no kind — write one of cron, at or every' };
  }
  if (kinds.length > 1) {
    const names = kinds.map((k) => k.key).join(' and ');
    return { refused: `an entry names more than one kind — ${names}; an entry is exactly one of cron, at or every` };
  }
  if (entry.timezone !== undefined) {
    const bad = validateZone(entry.timezone);
    if (bad) return { refused: `timezone: ${bad}` };
  }
  const one = kinds[0]!;
  if (one.key === 'cron') {
    const parsed = parseScheduleLine(one.text);
    if ('refused' in parsed) return { refused: parsed.refused };
    return { ok: true, kind: { kind: 'cron', cron: parsed.cron } };
  }
  if (one.key === 'at') {
    // A shared file's bare wall time is read on the entry's own zone; the host's zone
    // would move the moment from machine to machine.
    if (AT_WALL.test(one.text.trim()) && entry.timezone === undefined) {
      return { refused: 'at: a wall time needs the entry\'s timezone — write timezone: <zone id> or an ISO instant with an offset' };
    }
    const parsed = parseAt(one.text, entry.timezone);
    if ('refused' in parsed) return { refused: parsed.refused };
    return { ok: true, kind: { kind: 'at', ms: parsed.ms } };
  }
  const parsed = parseEvery(one.text);
  if ('refused' in parsed) return { refused: parsed.refused };
  return { ok: true, kind: { kind: 'every', ms: parsed.ms } };
}

// The next planned slot after `nowMs`, with one boundary rule per kind:
// - `cron` is STRICTLY after `nowMs` (`nextInstant`) and needs a valid zone; an absent or
//   unknown zone answers null rather than throwing, so a bad file never crashes a tick.
// - `at` is strictly after `nowMs` and null once spent.
// - `every` is AT OR AFTER `nowMs`: the smallest `k >= 0` with `anchor + k × ms >= nowMs`,
//   so the first slot is the anchor itself (a missing anchor is `nowMs`). After a slot has
//   fired, a caller asking for the next one must pass a fresh `nowMs` past that slot (or
//   the slot + 1), or it gets the same slot back.
export function nextAfter(
  kind: EntryKind, state: EntryState, nowMs: number, timezone?: string,
): number | null {
  if (kind.kind === 'cron') {
    if (timezone === undefined || validateZone(timezone) !== null) return null;
    return nextInstant(kind.cron, timezone.trim(), nowMs);
  }
  if (kind.kind === 'at') return state.spent ? null : (kind.ms > nowMs ? kind.ms : null);
  const anchor = state.anchorAt === undefined ? nowMs : Date.parse(state.anchorAt);
  const base = Number.isFinite(anchor) ? anchor : nowMs;
  if (kind.ms <= 0) return null;
  const k = Math.max(0, Math.ceil((nowMs - base) / kind.ms));
  return base + k * kind.ms;
}

// The next slot of one entry with its own timezone passed through — the shape a caller
// holding an entry (the add check and the tick) calls instead of reading `entry.timezone`
// itself.
export function nextInstantOf(
  kind: EntryKind,
  entry: Pick<ScheduleEntry, 'timezone'>,
  afterMs: number,
  state: EntryState,
): number | null {
  return nextAfter(kind, state, afterMs, entry.timezone);
}

// The most missed instants one tick walks. A sleep longer than this costs the same work:
// the newest slots are kept and the older ones are counted beside them, so a catch-up
// window is never silently short. It is a named constant (not a config key) because it is
// the walk's shape, not a preference.
export const MISSED_WINDOW_MAX = 2000;

// One tick's due window: the newest instants the walk kept, how many older ones it
// counted (within the occurrence horizon), and whether the window reaches back further
// than the horizon — where the count could not be made.
export interface OccurrenceWindow {
  instants: number[];
  dropped: number;
  beyondHorizon: boolean;
}

// A day's candidate instants in the zone, ascending; a wall time the zone skipped is no
// instant.
function dayInstants(tz: string, y: number, m: number, d: number, minutes: ReadonlyArray<{ hour: number; minute: number }>): number[] {
  const out: number[] = [];
  for (const { hour, minute } of minutes) {
    const at = instantOfWall(tz, { y, m, d, hour, minute });
    if (at !== null) out.push(at);
  }
  return out;
}

// How many of a day's candidate instants fall inside the window. A whole day without a
// DST transition costs its count of candidate minutes; a transition day and the window's
// own edge days are checked one by one.
function countDay(
  tz: string, y: number, m: number, d: number,
  minutes: ReadonlyArray<{ hour: number; minute: number }>, fromMs: number, toMs: number,
): number {
  const start = Date.UTC(y, m - 1, d);
  const end = start + 86_400_000;
  if (fromMs <= start && toMs >= end && offsetAt(tz, start) === offsetAt(tz, end)) return minutes.length;
  return dayInstants(tz, y, m, d, minutes).filter((at) => at >= fromMs && at <= toMs).length;
}

// The newest planned instants in `[fromMs, toMs]`, on the zone's wall — the window a tick
// catches up on. The walk runs from the window's END backwards, so a long sleep loses its
// OLDEST part, never the part nearest now; it keeps at most `max` instants and counts the
// older ones it did not keep. The result is sorted ascending, and a wall time the zone
// repeated is one occurrence (`instantOfWall` keeps the earlier one).
export function instantsBetween(
  cron: CronSchedule, tz: string, fromMs: number, toMs: number, max = MISSED_WINDOW_MAX,
): OccurrenceWindow {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs || max <= 0) {
    return { instants: [], dropped: 0, beyondHorizon: false };
  }
  const start = wallOf(tz, fromMs);
  const end = wallOf(tz, toMs);
  const minutes = candidateMinutes(cron);
  const newest: number[] = [];
  let dropped = 0;
  let reachedStart = false;
  for (let back = 0; back < HORIZON_DAYS; back++) {
    const day = new Date(Date.UTC(end.y, end.m - 1, end.d - back));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    // Before the local day the window starts on, no instant can still be inside it.
    if (y < start.y || (y === start.y && (m < start.m || (m === start.m && d < start.d)))) {
      reachedStart = true;
      break;
    }
    if (!dayMatches(cron, y, m, d)) continue;
    if (newest.length >= max) {
      dropped += countDay(tz, y, m, d, minutes, fromMs, toMs);
      continue;
    }
    const instants = dayInstants(tz, y, m, d, minutes);
    for (let i = instants.length - 1; i >= 0; i--) {
      const at = instants[i]!;
      if (at < fromMs || at > toMs) continue;
      if (newest.length < max) newest.push(at);
      else dropped++;
    }
  }
  return { instants: newest.sort((a, b) => a - b), dropped, beyondHorizon: !reachedStart };
}

// ─── the registry ───────────────────────────────────────────────────────────

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

// A map of parameter names to text values: what a schedule and a launch both carry.
const isParamMap = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v as Record<string, unknown>).every((x) => typeof x === 'string');

function isStored(v: unknown): v is ScheduleRow {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  if (!isText(r.id) || !isText(r.line) || !isText(r.tz) || !isText(r.agentFile) || !isText(r.project)) return false;
  if (typeof r.enabled !== 'boolean') return false;
  if (r.draftSeed !== undefined && typeof r.draftSeed !== 'string') return false;
  if (r.params !== undefined && !isParamMap(r.params)) return false;
  if (r.nextAt !== undefined && r.nextAt !== null && (typeof r.nextAt !== 'string' || Number.isNaN(Date.parse(r.nextAt)))) return false;
  return true;
}

interface Registry { unreadable: boolean; rows: ScheduleRow[] }

// The registry as one read found it. A missing file is an empty registry; a file that does
// not parse or holds a row the shape cannot read is UNREADABLE — never quietly empty.
function readRegistry(): Registry {
  let raw: string;
  try { raw = fs.readFileSync(schedulesPath(), 'utf8'); }
  catch (e) { return { unreadable: (e as NodeJS.ErrnoException).code !== 'ENOENT', rows: [] }; }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(isStored)) return { unreadable: true, rows: [] };
    return {
      unreadable: false,
      rows: parsed.map((r) => ({
        id: r.id, line: r.line, tz: r.tz, agentFile: r.agentFile, project: r.project,
        ...(r.params !== undefined ? { params: r.params } : {}),
        ...(r.draftSeed !== undefined ? { draftSeed: r.draftSeed } : {}),
        enabled: r.enabled,
        nextAt: r.nextAt ?? null,
      })),
    };
  } catch {
    return { unreadable: true, rows: [] };
  }
}

// A private file written whole: a temp beside it, renamed over it (the trust records' rule).
function writeRegistry(rows: readonly ScheduleRow[]): void {
  const file = schedulesPath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(rows, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}

const registryUnreadable = (verb: string): string =>
  `${verb}: the schedules registry ${schedulesPath()} cannot be read — nothing is written`;

// Every schedule as the registry holds it, oldest first. An unreadable registry is a
// failure, never an empty list: a screen that showed none would hide the schedules it
// could not read.
export function listSchedules(): ScheduleRow[] {
  const { unreadable, rows } = readRegistry();
  if (unreadable) throw new Error(`the schedules registry ${schedulesPath()} cannot be read`);
  return rows;
}

// What an add reads of its host: the live config (for `shell.roots`) and the plugin agent
// files it may offer (a brain has them; the person's CLI loads no plugin code).
export interface ScheduleEnv {
  config: () => Record<string, unknown>;
  agentPlugins?: () => readonly PluginAgentSource[];
}

// The project a schedule starts in, held to the shell's roots by real path — the same rule
// a launch takes, asked before the person's act is recorded so a typo is refused at once.
function projectOf(config: Record<string, unknown>, raw: string): { path: string } | { refused: string } {
  if (!raw.trim()) return { refused: 'scheduleAdd: bad project — a project directory is required' };
  const abs = realOf(path.resolve(raw));
  if (!dirAllowed(config as Parameters<typeof dirAllowed>[0], abs)) {
    return { refused: `scheduleAdd: bad project ${raw} — not a directory the shell may start in (shell.roots)` };
  }
  return { path: abs };
}

// Adding a schedule is the person's act. It checks the line, the zone, the project, the
// agent file and the registry first — every refusal is named and writes nothing, trust
// included — then records trust in the file (the `plugins trust` precedent) and writes the
// entry with its next planned instant. A registry write that then fails leaves the trust
// record: the file was read and accepted, so a second attempt asks nothing more.
export function addSchedule(env: ScheduleEnv, spec: ScheduleSpec): { ok: true; id: string } | { refused: string } {
  if (!spec || typeof spec !== 'object') return { refused: 'scheduleAdd: a schedule spec is required' };
  if (!isText(spec.line)) return { refused: 'scheduleAdd: a schedule line is required' };
  if (!isText(spec.tz)) return { refused: 'scheduleAdd: a time zone is required' };
  if (!isText(spec.agentFile)) return { refused: 'scheduleAdd: an agent file is required' };
  if (!isText(spec.project)) return { refused: 'scheduleAdd: bad project — a project directory is required' };
  if (typeof spec.enabled !== 'boolean') return { refused: 'scheduleAdd: enabled must be true or false' };
  if (spec.draftSeed !== undefined && typeof spec.draftSeed !== 'string') return { refused: 'scheduleAdd: the draft seed must be text' };
  if (spec.params !== undefined && !isParamMap(spec.params)) return { refused: 'scheduleAdd: params must be an object of parameter names and text values' };

  // A command the model runs is not the person, and adding a schedule records trust in an
  // agent file — the model may not write that record (`agent-trust.ts`).
  if (inModelShell()) {
    return { refused: 'scheduleAdd: a command the assistant runs cannot add a schedule — the person adds it at their own terminal' };
  }
  const zone = validateZone(spec.tz);
  if (zone) return { refused: `scheduleAdd: ${zone}` };
  const parsed = parseScheduleLine(spec.line);
  if ('refused' in parsed) return { refused: `scheduleAdd: ${parsed.refused}` };
  const config = env.config();
  const project = projectOf(config, spec.project);
  if ('refused' in project) return project;

  const found = findAgents({
    config: config as Parameters<typeof findAgents>[0]['config'],
    cwd: project.path,
    plugins: env.agentPlugins?.() ?? [],
  });
  const hit = resolveAgent(spec.agentFile, found);
  if (!hit.ok) return { refused: `scheduleAdd: unknown agent file ${spec.agentFile} — ${hit.message}` };
  const agent = hit.agent;
  // The scope files the file's `scope:` resolves through now: the record the person's
  // schedule writes covers them beside the agent file (#185).
  const chain = scopeChainOf(agent, findScopes({
    config: config as Parameters<typeof findAgents>[0]['config'],
    cwd: project.path,
    plugins: env.agentPlugins?.() ?? [],
  }));
  // The names the file declares, checked against what the entry supplies — the same
  // judgment a launch makes, said at the moment the person adds the line.
  const declared = agent.params.map((p) => p.name);
  const unknown = Object.keys(spec.params ?? {}).filter((k) => !declared.includes(k));
  if (unknown.length) {
    return { refused: `scheduleAdd: agent file @${agent.id} has no parameter ${unknown.map((k) => `«${k}»`).join(', ')}${declared.length ? ` — it takes ${declared.join(', ')}` : ' — it takes none'}` };
  }
  const missing = agent.params.filter((p) => !p.optional && !String((spec.params ?? {})[p.name] ?? '').trim()).map((p) => p.name);
  if (missing.length) {
    return { refused: `scheduleAdd: agent file @${agent.id} needs parameters (${missing.join(', ')}) — add them with --param <name>=<value>` };
  }
  const { unreadable, rows } = readRegistry();
  if (unreadable) return { refused: registryUnreadable('scheduleAdd') };
  const next = nextInstant(parsed.cron, spec.tz, pipelineClock.now());
  if (next === null) return { refused: `scheduleAdd: the line "${spec.line}" never matches a real date in ${spec.tz}` };

  // Trust is the last thing recorded: a refusal above leaves no record behind it. A
  // plugin's file follows the plugin (it is found only while the plugin is trusted), so
  // it has no record; a project's or a person's records the content the person schedules.
  if (agent.source.kind !== 'plugin' && !recordAgentStart(agent, chain)) {
    return { refused: `scheduleAdd: the trust record for @${agent.id} could not be written — the schedule is not added` };
  }

  const id = crypto.randomUUID();
  rows.push({
    id,
    line: spec.line.trim(),
    tz: spec.tz.trim(),
    agentFile: spec.agentFile,
    project: project.path,
    ...(spec.params !== undefined ? { params: Object.fromEntries(Object.entries(spec.params).map(([k, v]) => [k, redactSecrets(v)])) } : {}),
    ...(spec.draftSeed !== undefined ? { draftSeed: redactSecrets(spec.draftSeed) } : {}),
    enabled: spec.enabled,
    nextAt: new Date(next).toISOString(),
  });
  try { writeRegistry(rows); } catch (e) {
    return { refused: `scheduleAdd: the schedules registry could not be written: ${e instanceof Error ? e.message : String(e)}` };
  }
  return { ok: true, id };
}

// Removing one schedule is a write of the whole registry; an id the file does not hold is
// refused by name, never a quiet success.
export function removeSchedule(id: string): { ok: true } | { refused: string } {
  if (!isText(id)) return { refused: 'scheduleRemove: an id is required' };
  const { unreadable, rows } = readRegistry();
  if (unreadable) return { refused: registryUnreadable('scheduleRemove') };
  const kept = rows.filter((r) => r.id !== id);
  if (kept.length === rows.length) return { refused: `scheduleRemove: no schedule ${id}` };
  try { writeRegistry(kept); } catch (e) {
    return { refused: `scheduleRemove: the schedules registry could not be written: ${e instanceof Error ? e.message : String(e)}` };
  }
  return { ok: true };
}

// ─── the tick ───────────────────────────────────────────────────────────────

// A run that comes due within this grace of its planned instant was not missed by a
// sleeping machine; one older than it was, and its row says `caughtUp`. The daemon's tick
// is far inside it, so an ordinary fire is never stamped as a catch-up.
export const CATCHUP_GRACE_MS = 5 * 60_000;

// The claim a catch-up writes for the slots its run covers before the run exists: each
// reservation carries the run's own dedupe key in `runKey` and as its session until the
// launch answers, then the run's session id is stamped over the session. The dedupe
// registry's record-first law is what stops a crash between the fire and the registry's
// own write from re-firing a slot the run already covered; a reservation whose run never
// started is released by the next tick.

// A fire that produced no run is a ledger row with no run behind it: the verdict union
// stays closed, and the leading word — `refused:` for the launch's own policy answer,
// `error:` for a launch that threw — is what the history and a reader see.
type FireFailure = 'refused' | 'error';

function refusalRow(sourceKey: string, dedupeKey: string, reason: string, kind: FireFailure): RunRow {
  const at = new Date().toISOString();
  return { sourceKey, dedupeKey, startedAt: at, endedAt: at, verdict: 'cancelled', summary: `${kind}: ${reason}`, deferrals: [] };
}

// A slot that did not start is said once per key, whether the launch refused it or threw:
// the row already names why this slot has no run.
const saidWhy = (sourceKey: string, dedupeKey: string): boolean =>
  readRuns(sourceKey).some((r) => r.dedupeKey === dedupeKey && /^(?:refused|error):/.test(r.summary ?? ''));

// What the tick needs of its brain: the live config, the launch seam, and a line's way out.
export interface ScheduleHost {
  config: () => Record<string, unknown>;
  launch: (spec: PipelineLaunchSpec) => PipelineLaunchOutcome | Promise<PipelineLaunchOutcome>;
  log: (line: string) => void;
  now?: () => number;
}

// One schedule's tick for the daemon: read the registry, find every planned instant from
// each entry's `nextAt` through now, and fire ONE run per entry. The engine holds no
// schedule state of its own — the registry and the dedupe claims are the state, so a
// daemon restart continues the same window.
export class ScheduleEngine {
  private ticking = false;

  constructor(private readonly host: ScheduleHost) {}

  async tick(): Promise<void> {
    // A tick that is still launching must not overlap the next interval's.
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = (this.host.now ?? pipelineClock.now)();
      const { unreadable, rows } = readRegistry();
      if (unreadable) {
        this.say(`schedules: the registry ${schedulesPath()} cannot be read — no schedule fires`);
        return;
      }
      // ONE read of the dedupe registry for the whole tick: every due instant and every
      // reservation is answered from this list, never a read per slot. The same read
      // prunes the claims past their retention.
      const snapshot = readDedupeSnapshot();
      if (snapshot.unreadable) {
        this.say(`schedules: the dedupe registry cannot be read — no schedule fires`);
        return;
      }
      let claims: DedupeRecord[];
      try {
        claims = pruneDedupe(snapshot.records, now);
      } catch (e) {
        this.say(`schedules: the dedupe registry could not be written: ${messageOf(e)}`);
        claims = snapshot.records;
      }
      const bounds = pipelineBounds(this.host.config());
      // This tick's own registry changes, by id. The rows are held across the launch's
      // await, so the write at the end lays these on a FRESH read — a person's `schedule
      // add` or `remove` landing meanwhile survives.
      const advances = new Map<string, string | null>();
      for (const row of rows) {
        if (!row.enabled) continue;
        const from = row.nextAt ? Date.parse(row.nextAt) : NaN;
        if (!Number.isFinite(from) || from > now) continue;
        const parsed = parseScheduleLine(row.line);
        if ('refused' in parsed) { this.say(`schedule ${row.id}: ${parsed.refused} — not fired`); continue; }
        const zone = validateZone(row.tz);
        if (zone) { this.say(`schedule ${row.id}: ${zone} — not fired`); continue; }

        const due = instantsBetween(parsed.cron, row.tz, from, now);
        if (!due.instants.length) {
          // The stored instant fell in a zone's spring-forward gap: advance to the next
          // real one without firing anything.
          advances.set(row.id, isoOrNull(nextInstant(parsed.cron, row.tz, now)));
          continue;
        }
        const sourceKey = `schedule:${row.id}`;
        const keyPrefix = `schedule:${row.id}@`;
        const keyOf = (iso: string): string => `${keyPrefix}${iso}`;
        const dueIsos = due.instants.map((at) => new Date(at).toISOString());
        // Every due instant's claim, answered from the tick's one snapshot: the same window
        // decides which slots a run already covered and which reservations never found
        // their run (a crash between a catch-up's claim and its launch).
        const seenBy = new Map<string, string | null>();
        for (const iso of dueIsos) seenBy.set(iso, seenIn(claims, sourceKey, keyOf(iso))?.sessionId ?? null);

        const fresh: string[] = [];
        const release: string[] = [];
        const stamp: string[] = [];
        let stampedSession: string | null = null;
        for (const iso of dueIsos) {
          const sessionId = seenBy.get(iso) ?? null;
          // No claim is fresh work; a real session id is a run that already covers it.
          if (sessionId === null) { fresh.push(iso); continue; }
          if (!sessionId.startsWith(keyPrefix)) continue;
          // A reservation names the run that will cover this instant. That run's own claim
          // holding a real session means this instant IS its coverage; without one the run
          // never started, and the reservation is released so this tick may retry it.
          const cover = seenIn(claims, sourceKey, sessionId);
          const real = cover && !cover.sessionId.startsWith(keyPrefix) ? cover.sessionId : null;
          if (real) { stamp.push(keyOf(iso)); stampedSession = real; }
          else { release.push(keyOf(iso)); fresh.push(iso); }
        }
        if (release.length) {
          try { forgetDedupe(sourceKey, release); }
          catch (e) { this.say(`schedule ${row.id}: the dedupe registry could not be written — not fired: ${messageOf(e)}`); return; }
        }
        if (stamp.length && stampedSession) {
          try { stampDedupeSession(sourceKey, stamp, stampedSession); }
          catch (e) { this.say(`schedule ${row.id}: the run's claims could not be stamped: ${messageOf(e)}`); }
        }
        if (!fresh.length) {
          // Every instant was already covered by a run: advance without firing.
          advances.set(row.id, isoOrNull(nextInstant(parsed.cron, row.tz, now)));
          continue;
        }

        const anchor = fresh[fresh.length - 1]!;
        const older = fresh.slice(0, -1);
        const oldest = Date.parse(fresh[0]!);
        const caughtUp = fresh.length > 1 || now - oldest > CATCHUP_GRACE_MS;
        const spec: PipelineLaunchSpec = {
          agentFile: row.agentFile,
          project: row.project,
          dedupeKey: keyOf(anchor),
          source: { kind: 'schedule', id: row.id },
          ...(row.params !== undefined ? { params: row.params } : {}),
          ...(row.draftSeed !== undefined ? { draft: row.draftSeed } : {}),
          facts: caughtUp
            ? catchupFacts(fresh, row.tz, { dropped: due.dropped, beyondHorizon: due.beyondHorizon })
            : plannedFacts(fresh, row.tz),
          ...(caughtUp ? { caughtUp: true } : {}),
        };

        // The instants this ONE run covers are consumed before its first turn, so a crash
        // between the fire and the registry's write cannot fire them a second time. Each
        // reservation names the run's own dedupe key; the launch claims that key itself.
        if (older.length) {
          try {
            recordDedupeMany(older.map((iso) => ({
              dedupeKey: keyOf(iso), sourceKey, sessionId: keyOf(anchor), runKey: keyOf(anchor),
              at: new Date(now).toISOString(),
            })));
          } catch (e) {
            this.say(`schedule ${row.id}: the dedupe registry could not be written — not fired: ${messageOf(e)}`);
            return;
          }
        }

        let outcome: PipelineLaunchOutcome;
        let threw = false;
        try {
          outcome = await this.host.launch(spec);
        } catch (e) {
          outcome = { refused: messageOf(e) };
          threw = true;
        }
        if ('refused' in outcome) {
          // The claim on the older instants belongs to no run now: let the next tick retry
          // them. The failure itself is said once, and it is a row in this schedule's
          // ledger — `error:` when the launch threw, `refused:` when it answered so.
          if (older.length) {
            try { forgetDedupe(sourceKey, older.map(keyOf)); } catch { /* the claims are re-read next tick */ }
          }
          const key = keyOf(anchor);
          if (!saidWhy(sourceKey, key)) {
            try { appendRun(refusalRow(sourceKey, key, outcome.refused, threw ? 'error' : 'refused'), bounds.keepRuns); }
            catch (e) { this.say(`schedule ${row.id}: the failure could not be recorded: ${messageOf(e)}`); }
            this.say(threw
              ? `schedule ${row.id}: the fire failed — ${outcome.refused}`
              : `schedule ${row.id}: the fire was refused — ${outcome.refused}`);
          }
          // `nextAt` stays: a later tick retries the window, and the catch-up grows if the
          // failure lasts. A failed slot is late, never silently lost.
          continue;
        }

        // The launch answered its session: the reserved claims now name the run that covers
        // them. A stamp that fails is not fatal — the claims still stop a twin.
        if (older.length) {
          try { stampDedupeSession(sourceKey, older.map(keyOf), outcome.sessionId); }
          catch (e) { this.say(`schedule ${row.id}: the run's claims could not be stamped: ${messageOf(e)}`); }
        }
        advances.set(row.id, isoOrNull(nextInstant(parsed.cron, row.tz, now)));
      }
      if (advances.size) this.mergeAdvances(advances);
    } finally {
      this.ticking = false;
    }
  }

  // The registry write after the walk: re-read the file and lay ONLY this tick's `nextAt`
  // advances on the fresh rows. The rows read before the launch's await would otherwise
  // undo a person's `schedule add` or resurrect a `schedule remove` that landed meanwhile.
  private mergeAdvances(advances: ReadonlyMap<string, string | null>): void {
    const fresh = readRegistry();
    if (fresh.unreadable) {
      this.say(`schedules: the registry ${schedulesPath()} cannot be read — this tick's next instants are not written`);
      return;
    }
    for (const row of fresh.rows) {
      if (advances.has(row.id)) row.nextAt = advances.get(row.id) ?? null;
    }
    try { writeRegistry(fresh.rows); }
    catch (e) { this.say(`schedules: the registry could not be written: ${messageOf(e)}`); }
  }

  private say(line: string): void {
    try { this.host.log(redactSecrets(line)); } catch { /* a log line is never fatal */ }
  }
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isoOrNull = (at: number | null): string | null => (at === null ? null : new Date(at).toISOString());

// One schedule's runs as `flow-assist schedule history` prints them: newest first, the
// verdict (or `open`), what it declared, and the stamps a late run carries. A key whose
// latest row is a verdict is CLOSED: its earlier crash row is the ledger's record of the
// interruption, not a run still open, and history never draws it as one. The summary is
// redacted here as every line leaving the host is.
export function scheduleHistoryLines(id: string): string[] {
  const rows = readRuns(`schedule:${id}`);
  const closed = new Set(rows.filter((row) => row.verdict !== undefined).map((row) => row.dedupeKey));
  return rows.filter((row) => row.verdict !== undefined || !closed.has(row.dedupeKey)).map((row) => {
    const head = `${row.startedAt}  ${row.verdict ?? 'open'}${row.outcomeStatus ? ` ${row.outcomeStatus}` : ''}`;
    const summary = row.summary ? `  ${redactSecrets(row.summary)}` : '';
    const stamps = [row.caughtUp ? 'caught up' : '', row.recovered ? 'recovered' : ''].filter(Boolean);
    return `${head}${summary}${stamps.length ? `  (${stamps.join(', ')})` : ''}`;
  });
}
