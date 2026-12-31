// Schedules: an entry in the person's own file names a pipeline and one of three kinds —
// a cron line, one moment, a plain interval — and the daemon's state keeps when each entry
// next fires. A schedule slot is named by `schedule:<id>@<plannedAt ISO>`, the same key
// the runs ledger and the dedupe registry use; a missed window packs into ONE catch-up run
// whose facts name every planned instant, and it packs only for an entry that wrote
// `catchUp: once`. The occurrence marks its instants consumed before the run's first turn
// (the dedupe registry's record-first law). An entry with `dryRun: true` is a rehearsal:
// it reads no claim and writes none, so its slot is never suppressed by a real run's
// claim and it reserves no instant for the one run a catch-up window fires. A sleep costs
// one dedupe read and at most `MISSED_WINDOW_MAX` kept instants whatever its length: the
// walk starts at now and counts the older slots it drops.
//
// The entries are `<host state>/schedules.yaml` and the state is
// `<host state>/pipelines/schedules-state.json` (`schedule-file.ts`); both are read at each
// tick. An unreadable file is NOT an empty one — a tick fires nothing and says so once. The
// tick's own state write re-reads first and lays only its own advances on the fresh state,
// so a state another writer laid mid-tick survives.
import crypto from 'node:crypto';
import path from 'node:path';
import { inModelShell, setConfigValue } from '../config/load.js';
import { AGENT_NAME } from './agent-file.js';
import { findAgents, resolveAgent, type PluginAgentSource } from './agent-find.js';
import { findScopes } from './scope-find.js';
import { scopeChainOf } from './scope-resolve.js';
import { recordAgentStart } from './agent-trust.js';
import { catchupFacts, plannedFacts } from './catchup.js';
import { argsMatchParams, bindArgs } from './pipeline-args.js';
import { findPipelines } from './pipeline-defs.js';
import { runPipeline, type PipelineCaller, type PipelineDoorEnv } from './pipeline-door.js';
import { pipelineBounds, pipelineClock } from './pipeline-runs.js';
import {
  appendRun, forgetDedupe, pruneDedupe, readDedupeSnapshot, readRuns, recordDedupeMany, seenIn, stampDedupeSession,
  type DedupeRecord,
} from './runs-ledger.js';
import { redactSecrets } from './secrets.js';
import { dirAllowed, realOf } from './shell.js';
import {
  appendPersonEntry, entryIdFault, readScheduleFiles, readScheduleState, removePersonEntry, scheduleStatePath,
  schedulesFilePath, writeScheduleState,
  type EntryState, type ScheduleEntry, type ScheduleEntryRow,
} from './schedule-file.js';
import type { PipelineRunReason, RunRow, ScheduleSpec } from '../server/protocol.js';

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
// A bare wall time without an offset: the one rule the CLI's zone default shares with the
// entry reader, so the two cannot drift.
export const AT_WALL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/;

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

// ─── the entries and their state ────────────────────────────────────────────

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

// A map of argument names to text values: what an entry's `args` and a launch's `params`
// both carry.
const isParamMap = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v as Record<string, unknown>).every((x) => typeof x === 'string');

// What reading an entry's pipeline and its arguments takes of the host: its settings and
// the plugins' own definitions and agents.
export interface EntryEnv {
  config: Record<string, unknown>;
  plugins?: PluginAgentSource[];
}

// The pipeline names the person's own settings turn off: `pipelines.disabled`.
function disabledPipelines(config: Record<string, unknown>): readonly string[] {
  const raw = (config as { pipelines?: { disabled?: unknown } }).pipelines?.disabled;
  return Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string') : [];
}

// The entry ids the person's own settings turn off: `schedules.disabled`.
function disabledEntries(config: Record<string, unknown>): readonly string[] {
  const raw = (config as { schedules?: { disabled?: unknown } }).schedules?.disabled;
  return Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string') : [];
}

// Which lever turns an entry off: `off: 'file'` when the entry itself says `enabled:
// false` (whatever the list says), `off: 'you'` when the person's `schedules.disabled`
// names its id, and undefined when the entry is on.
function offOf(entry: Pick<ScheduleEntryRow, 'id' | 'enabled'>, config: Record<string, unknown>): 'file' | 'you' | undefined {
  if (entry.enabled === false) return 'file';
  return disabledEntries(config).includes(entry.id) ? 'you' : undefined;
}

// The id a pause or resume names: trimmed and held to the entry-id rule (`entryIdFault` —
// the grammar and the length cap, the rule the add and the file read hold), because it
// lands in the person's config and is typed by the person.
function pauseIdOf(verb: string, raw: unknown): { id: string } | { refused: string } {
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (!id) return { refused: `${verb}: an id is required` };
  const fault = entryIdFault(id);
  if (fault !== null) return { refused: `${verb}: ${fault}` };
  return { id };
}

// The person's own pause lever over a shared entry file: `schedules.disabled` in their
// config, written through the same writer `config set` uses. Pausing names the id in the
// list, resuming takes it out; the shared file is never edited. An id no entry carries
// stays named — the list is the person's own — until resume.
export function schedulePause(config: Record<string, unknown>, rawId: string): { ok: true } | { refused: string } {
  const checked = pauseIdOf('schedulePause', rawId);
  if ('refused' in checked) return checked;
  const id = checked.id;
  const cur = disabledEntries(config);
  if (cur.includes(id)) return { ok: true };
  const set = setConfigValue(config, 'schedules.disabled', [...cur, id], { scope: 'saved' });
  return set.ok ? { ok: true } : { refused: `schedulePause: ${set.error}` };
}

export function scheduleResume(config: Record<string, unknown>, rawId: string): { ok: true } | { refused: string } {
  const checked = pauseIdOf('scheduleResume', rawId);
  if ('refused' in checked) return checked;
  const id = checked.id;
  const cur = disabledEntries(config);
  const next = cur.filter((x) => x !== id);
  if (next.length === cur.length) return { ok: true };
  const set = setConfigValue(config, 'schedules.disabled', next, { scope: 'saved' });
  return set.ok ? { ok: true } : { refused: `scheduleResume: ${set.error}` };
}

// Why an entry cannot fire, or undefined when nothing about it is broken: its kind reads,
// its next instant exists, and — when the host's settings are at hand — the pipeline it
// names resolves and its `args` bind to that pipeline's own arguments.
function brokenOf(entry: ScheduleEntryRow, env?: EntryEnv): string | undefined {
  const parsed = parseEntryKind(entry);
  if ('refused' in parsed) return parsed.refused;
  if (parsed.kind.kind === 'cron') {
    if (entry.timezone === undefined) return "a cron line needs the entry's timezone — write timezone: <zone id>";
    if (nextAfter(parsed.kind, { nextAt: null }, 0, entry.timezone) === null) {
      return `the line "${entry.cron}" never matches a real date in ${entry.timezone}`;
    }
  }
  if (!env) return undefined;
  const found = findPipelines({ config: env.config, cwd: entry.project ?? null, plugins: env.plugins ?? [] });
  const pipeline = found.pipelines.find((p) => p.name === entry.pipeline);
  if (!pipeline) return `no pipeline named «${entry.pipeline}»`;
  if (pipeline.broken !== undefined) return pipeline.broken;
  const def = pipeline.def;
  if (!def) return `the pipeline «${entry.pipeline}» has no definition`;
  const bound = bindArgs(def.args, entry.args ?? {});
  if (!bound.ok) return bound.message;
  return undefined;
}

// Every entry as the person's file holds it, with the next instant the daemon's state
// planned, the reason a broken one cannot fire and the mark on one that is off. An
// unreadable file is a failure, never an empty list: a screen that showed none would hide
// the entries it could not read.
export function listEntries(env?: EntryEnv): ScheduleEntryRow[] {
  const read = readScheduleFiles();
  if (read.unreadable) throw new Error(`the schedule file ${schedulesFilePath()} cannot be read`);
  const stateRead = readScheduleState();
  const states = stateRead.unreadable ? {} : stateRead.states;
  return read.entries.map((entry) => {
    const state = states[entry.id];
    const broken = brokenOf(entry, env);
    const off = offOf(entry, env?.config ?? {});
    return {
      ...entry,
      nextAt: state === undefined ? null : state.nextAt,
      ...(state?.spent === true ? { spent: true } : {}),
      ...(broken !== undefined ? { broken } : {}),
      ...(off !== undefined ? { off } : {}),
    };
  });
}

// What an add reads of its host: the live config (for `shell.roots` and the pipelines) and
// the plugin agent files it may offer (a brain has them; the person's CLI loads no plugin
// code).
export interface ScheduleEnv {
  config: () => Record<string, unknown>;
  agentPlugins?: () => PluginAgentSource[];
}

// ─── the words of an `add` line ──────────────────────────────────────────────
// The flags `schedule add` and `pipeline run` take: `-p/--project`, `--tz`, `--arg`,
// `--id`, `--dry-run`, `--no-catch-up`, the two kind flags `--at` / `--every`, and, on
// `pipeline run`, `--param`. Any other flag is a refusal, never a quietly ignored word.
// The names a file declares are checked by the launch and the schedule's own add — the
// command line only carries what it was told.
export type ScheduleFlagResult = {
  positional: string[];
  project?: string;
  tz?: string;
  args?: Record<string, string>;
  params?: Record<string, string>;
  at?: string;
  every?: string;
  id?: string;
  dryRun?: true;
  noCatchUp?: true;
} | { refused: string };

// The value a flag took, or the refusal naming the flag and the word it met: a value that
// starts with `-` is another flag, never a path or a value.
function flagValue(flag: string, value: string | undefined): string | { refused: string } {
  if (value === undefined) return { refused: `${flag}: a value is required` };
  if (value.startsWith('-')) return { refused: `${flag}: a value is required, not another flag (met "${value}")` };
  return value;
}

// The flags after the positional words, read in the order they were typed.
export function scheduleFlags(args: readonly string[], opts: { mode?: 'schedule' | 'pipeline' } = {}): ScheduleFlagResult {
  const pipelineMode = opts.mode === 'pipeline';
  const positional: string[] = [];
  let project: string | undefined;
  let tz: string | undefined;
  let at: string | undefined;
  let every: string | undefined;
  let id: string | undefined;
  let argsValues: Record<string, string> | undefined;
  let params: Record<string, string> | undefined;
  let dryRun = false;
  let noCatchUp = false;
  const pair = (flag: string, value: string): { name: string; text: string } | { refused: string } => {
    const what = flag === '--arg' ? 'an argument' : 'a parameter';
    const eq = value.indexOf('=');
    if (eq <= 0) return { refused: `${flag}: write ${what} as <name>=<value> (met "${value}")` };
    const name = value.slice(0, eq).trim();
    if (!name) return { refused: `${flag}: ${what} needs a name (met "${value}")` };
    return { name, text: value.slice(eq + 1) };
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '-p' || arg === '--project') {
      const value = flagValue('-p/--project', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      project = value;
    } else if (arg === '--tz' && !pipelineMode) {
      const value = flagValue('--tz', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      tz = value;
    } else if (arg === '--arg' && !pipelineMode) {
      const value = flagValue('--arg', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      const parsed = pair('--arg', value);
      if ('refused' in parsed) return parsed;
      argsValues = { ...(argsValues ?? {}), [parsed.name]: parsed.text };
    } else if (arg === '--param' && pipelineMode) {
      const value = flagValue('--param', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      const parsed = pair('--param', value);
      if ('refused' in parsed) return parsed;
      params = { ...(params ?? {}), [parsed.name]: parsed.text };
    } else if (arg === '--at' && !pipelineMode) {
      const value = flagValue('--at', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      at = value;
    } else if (arg === '--every' && !pipelineMode) {
      const value = flagValue('--every', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      every = value;
    } else if (arg === '--id' && !pipelineMode) {
      const value = flagValue('--id', args[i + 1]);
      if (typeof value !== 'string') return value;
      i += 1;
      id = value;
    } else if (arg === '--dry-run' && !pipelineMode) {
      dryRun = true;
    } else if (arg === '--no-catch-up' && !pipelineMode) {
      noCatchUp = true;
    } else if (arg.startsWith('-')) {
      return { refused: `unknown flag "${arg}"` };
    } else {
      positional.push(arg);
    }
  }
  return {
    positional,
    ...(project !== undefined ? { project } : {}),
    ...(tz !== undefined ? { tz } : {}),
    ...(argsValues !== undefined ? { args: argsValues } : {}),
    ...(params !== undefined ? { params } : {}),
    ...(at !== undefined ? { at } : {}),
    ...(every !== undefined ? { every } : {}),
    ...(id !== undefined ? { id } : {}),
    ...(dryRun ? { dryRun: true as const } : {}),
    ...(noCatchUp ? { noCatchUp: true as const } : {}),
  };
}

// One `schedule add` line — the words after `add`: a cron line and a pipeline, or
// `--at` / `--every` and a pipeline, with the flags above — read into the entry the
// person's file takes. The CLI's `add` and the chat's `/schedule add` both read their
// words here, so the two never build two shapes. The machine's own zone is the default
// for a cron line and for a bare wall time: the wall the person lives on, not UTC.
export function scheduleSpecFromArgs(args: readonly string[]): { ok: true; spec: ScheduleSpec } | { ok: false; refused: string } {
  const parsed = scheduleFlags(args);
  if ('refused' in parsed) return { ok: false, refused: parsed.refused };
  const byKind = parsed.at !== undefined || parsed.every !== undefined;
  if (parsed.positional.length !== (byKind ? 1 : 2)) {
    return {
      ok: false,
      refused: byKind
        ? 'a pipeline is needed after --at/--every — schedule add --at <instant> <pipeline>'
        : 'a cron line and a pipeline are needed — schedule add <line> <pipeline>',
    };
  }
  const pipeline = byKind ? parsed.positional[0]! : parsed.positional[1]!;
  const cron = byKind ? undefined : parsed.positional[0]!;
  let timezone = parsed.tz;
  if (timezone === undefined && (cron !== undefined || (parsed.at !== undefined && AT_WALL.test(parsed.at.trim())))) {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  }
  const spec: ScheduleSpec = {
    ...(parsed.id !== undefined ? { id: parsed.id } : {}),
    pipeline,
    ...(cron !== undefined ? { cron } : {}),
    ...(parsed.at !== undefined ? { at: parsed.at } : {}),
    ...(parsed.every !== undefined ? { every: parsed.every } : {}),
    ...(timezone !== undefined ? { timezone } : {}),
    ...(parsed.project !== undefined ? { project: parsed.project } : {}),
    ...(parsed.args !== undefined ? { args: parsed.args } : {}),
    ...(parsed.noCatchUp ? {} : { catchUp: 'once' as const }),
    ...(parsed.dryRun ? { dryRun: true as const } : {}),
    enabled: true,
  };
  return { ok: true, spec };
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

// Adding an entry is the person's act. It checks the shell it was called from, the kind and
// its next instant, the pipeline and its agent file, the arguments, the project and finally
// the trust record — every refusal is named and writes nothing, trust included — then
// appends the entry to the person's file with its arguments redacted. A file write that
// then fails leaves the trust record: the pipeline was read and accepted, so a second
// attempt asks nothing more.
export function scheduleAdd(env: ScheduleEnv, spec: ScheduleSpec): { ok: true; id: string } | { refused: string } {
  if (!spec || typeof spec !== 'object') return { refused: 'scheduleAdd: a schedule spec is required' };
  // A command the model runs is not the person, and adding an entry records trust in an
  // agent file — the model may not write that record (`agent-trust.ts`).
  if (inModelShell()) {
    return { refused: 'scheduleAdd: a command the assistant runs cannot add a schedule — the person adds it at their own terminal' };
  }
  const pipeline = typeof spec.pipeline === 'string' ? spec.pipeline.trim() : '';
  if (!pipeline) return { refused: 'scheduleAdd: a pipeline name is required' };
  if (spec.id !== undefined) {
    const idFault = entryIdFault(spec.id);
    if (idFault !== null) return { refused: `scheduleAdd: ${idFault}` };
  }
  if (spec.timezone !== undefined && typeof spec.timezone !== 'string') return { refused: 'scheduleAdd: the timezone must be text' };
  if (spec.project !== undefined && typeof spec.project !== 'string') return { refused: 'scheduleAdd: the project must be a directory path' };
  if (spec.args !== undefined && !isParamMap(spec.args)) return { refused: 'scheduleAdd: args must be an object of argument names and text values' };
  if (spec.catchUp !== undefined && spec.catchUp !== 'once') return { refused: 'scheduleAdd: catchUp is once or absent' };
  if (spec.dryRun !== undefined && spec.dryRun !== true) return { refused: 'scheduleAdd: dryRun is true or absent' };
  if (spec.enabled !== undefined && typeof spec.enabled !== 'boolean') return { refused: 'scheduleAdd: enabled must be true or false' };

  const parsed = parseEntryKind(spec);
  if ('refused' in parsed) return { refused: `scheduleAdd: ${parsed.refused}` };
  const kind = parsed.kind;
  if (kind.kind === 'cron' && spec.timezone === undefined) {
    return { refused: "scheduleAdd: a cron line needs the entry's timezone — write timezone: <zone id>" };
  }
  if (nextAfter(kind, { nextAt: null }, pipelineClock.now(), spec.timezone) === null) {
    return {
      refused: kind.kind === 'at'
        ? `scheduleAdd: the moment "${spec.at}" has already passed — nothing would fire`
        : `scheduleAdd: the line "${spec.cron ?? spec.every}" never matches a real date${spec.timezone !== undefined ? ` in ${spec.timezone}` : ''}`,
    };
  }

  const config = env.config();
  const plugins = env.agentPlugins?.() ?? [];
  const projectPath = spec.project !== undefined ? realOf(path.resolve(spec.project)) : null;
  const found = findPipelines({ config, cwd: projectPath, plugins });
  const foundPipeline = found.pipelines.find((p) => p.name === pipeline);
  if (!foundPipeline) return { refused: `scheduleAdd: no pipeline named «${pipeline}»` };
  if (foundPipeline.broken !== undefined) {
    return { refused: `scheduleAdd: the pipeline «${pipeline}» is broken — ${foundPipeline.broken}` };
  }
  const def = foundPipeline.def;
  if (!def) return { refused: `scheduleAdd: the pipeline «${pipeline}» has no definition` };
  const hit = resolveAgent(def.agent, findAgents({ config: config as Parameters<typeof findAgents>[0]['config'], cwd: projectPath, plugins }));
  if (!hit.ok) return { refused: `scheduleAdd: the pipeline «${pipeline}» names agent file ${def.agent} — ${hit.message}` };
  const agent = hit.agent;
  const fault = argsMatchParams(def.args, agent.params);
  if (fault !== null) return { refused: `scheduleAdd: the pipeline «${pipeline}» is broken — ${fault}` };
  const bound = bindArgs(def.args, spec.args ?? {});
  if (!bound.ok) return { refused: `scheduleAdd: ${bound.message}` };

  let project: string | undefined;
  if (spec.project !== undefined) {
    const checked = projectOf(config, spec.project);
    if ('refused' in checked) return checked;
    project = checked.path;
  }

  // Trust is the last thing recorded: a refusal above leaves no record behind it. A
  // plugin's file follows the plugin (it is found only while the plugin is trusted), so it
  // has no record; a pipeline that is off is not a start.
  const off = def.disabled || disabledPipelines(config).includes(pipeline) || spec.enabled === false;
  if (agent.source.kind !== 'plugin' && !off) {
    const chain = scopeChainOf(agent, findScopes({
      config: config as Parameters<typeof findAgents>[0]['config'],
      cwd: project ?? null,
      plugins,
    }));
    if (!recordAgentStart(agent, chain)) {
      return { refused: `scheduleAdd: the trust record for @${agent.id} could not be written — the schedule is not added` };
    }
  }

  const id = spec.id ?? crypto.randomUUID();
  const args = spec.args !== undefined && Object.keys(spec.args).length > 0
    ? Object.fromEntries(Object.entries(spec.args).map(([name, value]) => [name, redactSecrets(value)]))
    : undefined;
  const entry: ScheduleEntry = {
    id,
    pipeline,
    origin: { kind: 'person', path: schedulesFilePath() },
    ...(spec.cron !== undefined ? { cron: spec.cron.trim() } : {}),
    ...(spec.at !== undefined ? { at: spec.at.trim() } : {}),
    ...(spec.every !== undefined ? { every: spec.every.trim() } : {}),
    ...(spec.timezone !== undefined ? { timezone: spec.timezone.trim() } : {}),
    ...(args !== undefined ? { args } : {}),
    ...(spec.catchUp !== undefined ? { catchUp: spec.catchUp } : {}),
    ...(spec.dryRun === true ? { dryRun: true } : {}),
    ...(spec.enabled !== undefined ? { enabled: spec.enabled } : {}),
    ...(project !== undefined ? { project } : {}),
  };
  try { appendPersonEntry(entry); }
  catch (e) { return { refused: `scheduleAdd: the schedule file could not be written: ${messageOf(e)}` }; }
  return { ok: true, id };
}

// Removing one entry is a cut of its lines from the person's file; an id the file does not
// hold is refused by name, never a quiet success. The entry's state goes with it, so an
// entry later added under the same id starts from the clock.
export function scheduleRemove(id: string): { ok: true } | { refused: string } {
  if (!isText(id)) return { refused: 'scheduleRemove: an id is required' };
  const removed = removePersonEntry(id);
  if ('refused' in removed) return { refused: `scheduleRemove: ${removed.refused}` };
  const state = readScheduleState();
  if (!state.unreadable && Object.hasOwn(state.states, id)) {
    const next = { ...state.states };
    delete next[id];
    try { writeScheduleState(next); } catch { /* a stale state for an id no entry carries harms nothing */ }
  }
  return { ok: true };
}

// ─── the tick ───────────────────────────────────────────────────────────────

// How long without a tick makes the daemon "away": a window whose oldest instant is older
// than this AND whose tick follows one older than this is a missed window — replayed only
// by an entry that wrote `catchUp: once`. A window while the daemon keeps ticking is a
// backlog however old it is: the lane was full, the launch refused, the file was unreadable
// — the wait is not a sleep, and the slot is never dropped.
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

// What the tick needs of its brain: the door every launch goes through, and a line's way
// out. The door is asked at each tick — its settings and the plugins' definitions are read
// at the moment of the call — and each entry's own project is laid on it.
export interface ScheduleHost {
  door: () => PipelineDoorEnv;
  log: (line: string) => void;
  now?: () => number;
}

// What firing one entry answers: the door's result, with a launch seam that threw kept
// apart from a refusal so its row says `error:`.
type TickRun =
  | { ok: true; sessionId: string }
  | { ok: false; reason: PipelineRunReason | 'threw'; message: string };

// The state a fresh entry starts from: the next instant of its kind, the `every` anchor
// laid at the instant the daemon first saw it, and an `at` planned at its own moment —
// past or future, so the tick's own rules decide what a passed moment means.
function initialStateOf(kind: EntryKind, entry: Pick<ScheduleEntry, 'timezone'>, now: number): EntryState {
  if (kind.kind === 'at') return { nextAt: new Date(kind.ms).toISOString() };
  if (kind.kind === 'every') {
    const anchor = new Date(now).toISOString();
    return { nextAt: anchor, anchorAt: anchor };
  }
  const next = nextAfter(kind, { nextAt: null }, now, entry.timezone);
  return { nextAt: next === null ? null : new Date(next).toISOString() };
}

// The state after a fire, a skip or a consumed slot: the next instant after `nextMs`, and
// an `at` with none left marked spent.
function stateAfter(kind: EntryKind, nextMs: number | null, prev: EntryState): EntryState {
  const nextAt = nextMs === null ? null : new Date(nextMs).toISOString();
  if (kind.kind === 'at') return nextMs === null ? { ...prev, nextAt: null, spent: true } : { ...prev, nextAt };
  return { ...prev, nextAt };
}

interface DueWindow {
  instants: number[];
  dropped: number;
  beyondHorizon: boolean;
}

// The instants one entry owes at `now`: from its planned `nextAt` through now, a cron line
// walked on its zone's wall, an `at` its one moment, and an `every` stepped from the anchor
// its state carries. At most `MISSED_WINDOW_MAX` are kept, the newest ones, and the older
// slots are counted beside them.
function dueWindow(kind: EntryKind, entry: Pick<ScheduleEntry, 'timezone'>, state: EntryState, from: number, now: number): DueWindow {
  if (kind.kind === 'cron') {
    if (entry.timezone === undefined) return { instants: [], dropped: 0, beyondHorizon: false };
    return instantsBetween(kind.cron, entry.timezone.trim(), from, now);
  }
  // An `at` owes its one moment once now has reached it; edited to a moment still ahead,
  // it owes nothing yet.
  if (kind.kind === 'at') {
    return kind.ms <= now ? { instants: [kind.ms], dropped: 0, beyondHorizon: false } : { instants: [], dropped: 0, beyondHorizon: false };
  }
  const raw = state.anchorAt === undefined ? from : Date.parse(state.anchorAt);
  const anchor = Number.isFinite(raw) ? raw : from;
  const last = Math.floor((now - anchor) / kind.ms);
  const first = Math.max(0, Math.round((from - anchor) / kind.ms));
  const total = last - first + 1;
  if (total <= 0) return { instants: [], dropped: 0, beyondHorizon: false };
  const keep = Math.min(total, MISSED_WINDOW_MAX);
  const instants: number[] = [];
  for (let k = last - keep + 1; k <= last; k++) instants.push(anchor + k * kind.ms);
  return { instants, dropped: total - keep, beyondHorizon: false };
}

// One tick for the daemon: read the person's entries and the state this machine keeps,
// find every instant each entry owes from its planned `nextAt` through now, and fire ONE
// run per entry through the pipeline door. The entry file, the state file and the dedupe
// claims are the schedule's state, so a daemon restart continues the same window; the
// engine holds only when its last tick ran — the line between a sleep and a wait.
export class ScheduleEngine {
  private ticking = false;
  // The clock of the last tick that read the files and could plan anything. A fresh
  // process has none — it counts as having been away.
  private lastTickAt: number | undefined;
  // The lines already said about a condition that still holds, so an unreadable file
  // silences every tick after the one that named it.
  private readonly said = new Set<string>();

  constructor(private readonly host: ScheduleHost) {}

  async tick(): Promise<void> {
    // A tick that is still launching must not overlap the next interval's.
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = (this.host.now ?? pipelineClock.now)();
      const read = readScheduleFiles();
      if (read.unreadable) {
        this.sayOnce('file', `schedules: the entry file ${schedulesFilePath()} cannot be read — no schedule fires`);
        return;
      }
      this.said.delete('file');
      const stateRead = readScheduleState();
      if (stateRead.unreadable) {
        this.sayOnce('state', `schedules: the state file ${scheduleStatePath()} cannot be read — no schedule fires`);
        return;
      }
      this.said.delete('state');
      // ONE read of the dedupe registry for the whole tick: every due instant and every
      // reservation is answered from this list, never a read per slot. The same read
      // prunes the claims past their retention.
      const snapshot = readDedupeSnapshot();
      if (snapshot.unreadable) {
        this.sayOnce('dedupe', 'schedules: the dedupe registry cannot be read — no schedule fires');
        return;
      }
      this.said.delete('dedupe');
      // Whether the daemon was away before this tick: no tick that could plan ran within
      // the grace before it (a fresh process counts as away). Only a window that found the
      // daemon away is a missed window; a window that found it ticking is a backlog, left
      // to the lane and the door.
      const prevTickAt = this.lastTickAt;
      const away = prevTickAt === undefined || now - prevTickAt > CATCHUP_GRACE_MS;
      this.lastTickAt = now;
      let claims: DedupeRecord[];
      try {
        claims = pruneDedupe(snapshot.records, now);
      } catch (e) {
        this.say(`schedules: the dedupe registry could not be written: ${messageOf(e)}`);
        claims = snapshot.records;
      }
      const door = this.host.door();
      const bounds = pipelineBounds(door.config);
      // This tick's own state changes, by entry id. The states are held across the
      // launch's await, so the write at the end lays these on a FRESH read — a state
      // another writer laid meanwhile survives.
      const advances = new Map<string, EntryState>();

      for (const entry of read.entries) {
        const id = entry.id;
        const parsed = parseEntryKind(entry);
        if ('refused' in parsed) {
          this.sayOnce(`kind:${id}:${parsed.refused}`, `schedule ${id}: ${parsed.refused} — not fired`);
          continue;
        }
        const kind = parsed.kind;
        if (kind.kind === 'cron' && entry.timezone === undefined) {
          this.sayOnce(`zone:${id}`, `schedule ${id}: a cron line needs the entry's timezone — not fired`);
          continue;
        }

        // An entry the daemon has not seen before is anchored now: the `every` anchor's
        // add time, and the first planned instant of the other kinds.
        let state = stateRead.states[id];
        if (state === undefined) {
          state = initialStateOf(kind, entry, now);
          if (state.nextAt === null) {
            this.sayOnce(`never:${id}`, `schedule ${id}: the line never matches a real date — not fired`);
            continue;
          }
          advances.set(id, state);
        }
        const off = offOf(entry, door.config) !== undefined;
        // A spent `at` still names a moment at or before now; one edited to a moment ahead
        // is live again, and its state follows the file. A pause mark laid while the entry
        // was off stands until the entry fires or is seen on.
        if (state.spent === true && kind.kind === 'at' && kind.ms > now) {
          state = { nextAt: new Date(kind.ms).toISOString(), ...(state.pausedAt !== undefined ? { pausedAt: state.pausedAt } : {}) };
          advances.set(id, state);
        }
        if (state.spent === true || state.nextAt === null) {
          // A spent one-shot is done: the pause mark, if one was laid while it was off,
          // goes once the entry is seen on again.
          if (!off && state.pausedAt !== undefined) {
            const { pausedAt: _pausedAt, ...resumed } = state;
            advances.set(id, resumed);
          }
          continue;
        }
        const from = Date.parse(state.nextAt);
        if (!Number.isFinite(from)) {
          this.sayOnce(`next:${id}`, `schedule ${id}: its state carries no readable next instant — not fired`);
          continue;
        }
        // An entry that is off fires nothing and its due slots are consumed: paused time
        // is not missed time, so turning it back on starts at the next instant after now.
        // `pausedAt` carries the instant the tick first saw the entry off, so a pause that
        // spans a restart never replays the paused span as a missed window; the file is
        // written only when the mark is laid or the planned instant moves.
        if (off) {
          if (from <= now) {
            const pausedAt = state.pausedAt ?? new Date(now).toISOString();
            advances.set(id, { ...stateAfter(kind, nextAfter(kind, state, now + 1, entry.timezone), state), pausedAt });
          } else if (state.pausedAt === undefined) {
            advances.set(id, { ...state, pausedAt: new Date(now).toISOString() });
          }
          continue;
        }
        // Back on after a pause: the paused span is not missed time — the next instant
        // stands past now, and no catch-up covers the pause.
        if (state.pausedAt !== undefined) {
          const { pausedAt: _pausedAt, ...resumed } = state;
          advances.set(id, from <= now
            ? stateAfter(kind, nextAfter(kind, state, now + 1, entry.timezone), resumed)
            : resumed);
          continue;
        }
        if (from > now) continue;

        const due = dueWindow(kind, entry, state, from, now);
        if (!due.instants.length) {
          // Nothing is owed yet: the stored instant fell in a zone's spring-forward gap, or
          // the entry's `at:` was edited to a moment still ahead. The state follows the
          // file to the next real instant without firing anything.
          advances.set(id, kind.kind === 'at'
            ? { ...state, nextAt: new Date(kind.ms).toISOString() }
            : stateAfter(kind, nextAfter(kind, state, now + 1, entry.timezone), state));
          continue;
        }
        const oldest = due.instants[0]!;
        // A missed window: the oldest due instant is older than the grace AND the daemon
        // was away. A slot late because the lane was full is a backlog, never missed.
        const missed = away && now - oldest > CATCHUP_GRACE_MS;
        // Slots missed while the host was down are not replayed: an entry opts into one
        // catch-up run with `catchUp: once`.
        if (missed && entry.catchUp !== 'once') {
          advances.set(id, stateAfter(kind, nextAfter(kind, state, now + 1, entry.timezone), state));
          continue;
        }

        const sourceKey = `schedule:${id}`;
        const keyPrefix = `schedule:${id}@`;
        const keyOf = (iso: string): string => `${keyPrefix}${iso}`;
        const dueIsos = due.instants.map((at) => new Date(at).toISOString());
        // A rehearsal reads no claim and writes none: its slot is never suppressed by a
        // real run's claim, and it lays no reservation, stamp or release of its own. The
        // tick's one snapshot answers the other entries only.
        const rehearsal = entry.dryRun === true;
        const pending: string[] = [];
        if (rehearsal) {
          pending.push(...dueIsos);
        } else {
          // Every due instant's claim, answered from the tick's one snapshot: the same
          // window decides which slots a run already covered and which reservations never
          // found their run (a crash between a catch-up's claim and its launch).
          const seenBy = new Map<string, string | null>();
          for (const iso of dueIsos) seenBy.set(iso, seenIn(claims, sourceKey, keyOf(iso))?.sessionId ?? null);
          const release: string[] = [];
          const stamp: string[] = [];
          let stampedSession: string | null = null;
          for (const iso of dueIsos) {
            const sessionId = seenBy.get(iso) ?? null;
            // No claim is fresh work; a real session id is a run that already covers it.
            if (sessionId === null) { pending.push(iso); continue; }
            if (!sessionId.startsWith(keyPrefix)) continue;
            // A reservation names the run that will cover this instant. That run's own claim
            // holding a real session means this instant IS its coverage; without one the run
            // never started, and the reservation is released so this tick may retry it.
            const cover = seenIn(claims, sourceKey, sessionId);
            const real = cover && !cover.sessionId.startsWith(keyPrefix) ? cover.sessionId : null;
            if (real) { stamp.push(keyOf(iso)); stampedSession = real; }
            else { release.push(keyOf(iso)); pending.push(iso); }
          }
          if (release.length) {
            try { forgetDedupe(sourceKey, release); }
            catch (e) { this.say(`schedule ${id}: the dedupe registry could not be written — not fired: ${messageOf(e)}`); break; }
          }
          if (stamp.length && stampedSession) {
            try { stampDedupeSession(sourceKey, stamp, stampedSession); }
            catch (e) { this.say(`schedule ${id}: the run's claims could not be stamped: ${messageOf(e)}`); }
          }
          if (!pending.length) {
            // Every instant was already covered by a run: advance without firing.
            advances.set(id, stateAfter(kind, nextAfter(kind, state, now + 1, entry.timezone), state));
            continue;
          }
        }

        const anchorIso = pending[pending.length - 1]!;
        const older = pending.slice(0, -1);
        const caughtUp = pending.length > 1 || missed;
        const tz = entry.timezone ?? defaultZone();
        const dedupeKey = keyOf(anchorIso);
        const facts = caughtUp
          ? catchupFacts(pending, tz, { dropped: due.dropped, beyondHorizon: due.beyondHorizon })
          : plannedFacts(pending, tz);
        const caller: PipelineCaller = { kind: 'schedule', id, ...(entry.project !== undefined ? { project: entry.project } : {}) };

        // The instants this ONE run covers are consumed before its first turn, so a crash
        // between the fire and the ledger's write cannot fire them a second time. Each
        // reservation names the run's own dedupe key; the launch claims that key itself.
        // A rehearsal covers nothing: it claims no instant and reserves none.
        if (older.length && !rehearsal) {
          try {
            recordDedupeMany(older.map((iso) => ({
              dedupeKey: keyOf(iso), sourceKey, sessionId: dedupeKey, runKey: dedupeKey,
              at: new Date(now).toISOString(),
            })));
          } catch (e) {
            this.say(`schedule ${id}: the dedupe registry could not be written — not fired: ${messageOf(e)}`);
            break;
          }
        }

        let run: TickRun;
        try {
          run = await runPipeline(
            { ...door, cwd: entry.project ?? null },
            caller,
            entry.pipeline,
            entry.args ?? {},
            {
              dedupeKey,
              facts,
              ...(caughtUp ? { caughtUp: true } : {}),
              ...(rehearsal ? { dryRun: true } : {}),
            },
          );
        } catch (e) {
          run = { ok: false, reason: 'threw', message: messageOf(e) };
        }

        if (!run.ok) {
          // The claims on the older instants belong to no run now: let the next tick retry
          // them. A rehearsal wrote none, so it releases none.
          if (older.length && !rehearsal) {
            try { forgetDedupe(sourceKey, older.map(keyOf)); } catch { /* the claims are re-read next tick */ }
          }
          // The lane is full: the slot waits, `nextAt` stays where it is, and the next tick
          // tries again — a backlog packs into one run.
          if (run.reason === 'cap-reached') continue;
          // The pipeline is off, not busy: the slot is skipped, and the last outcome stands.
          if (run.reason === 'disabled') {
            advances.set(id, stateAfter(kind, nextAfter(kind, state, now + 1, entry.timezone), state));
            continue;
          }
          // The failure itself is said once, and it is a row in this schedule's ledger —
          // `error:` when the launch threw, `refused:` when it answered so.
          const threw = run.reason === 'threw';
          if (!saidWhy(sourceKey, dedupeKey)) {
            try { appendRun(refusalRow(sourceKey, dedupeKey, run.message, threw ? 'error' : 'refused'), bounds.keepRuns); }
            catch (e) { this.say(`schedule ${id}: the failure could not be recorded: ${messageOf(e)}`); }
            this.say(threw
              ? `schedule ${id}: the fire failed — ${run.message}`
              : `schedule ${id}: the fire was refused — ${run.message}`);
          }
          // `nextAt` stays: a later tick retries the window, and the catch-up grows if the
          // failure lasts. A failed slot is late, never silently lost.
          continue;
        }

        // The launch answered its session: the reserved claims now name the run that
        // covers them. A stamp that fails is not fatal — the claims still stop a twin.
        if (older.length && !rehearsal) {
          try { stampDedupeSession(sourceKey, older.map(keyOf), run.sessionId); }
          catch (e) { this.say(`schedule ${id}: the run's claims could not be stamped: ${messageOf(e)}`); }
        }
        advances.set(id, stateAfter(kind, nextAfter(kind, state, now + 1, entry.timezone), state));
      }
      if (advances.size) this.mergeAdvances(advances);
    } finally {
      this.ticking = false;
    }
  }

  // The state write after the walk: re-read the file and lay ONLY this tick's advances on
  // the fresh state. The states read before the launch's await would otherwise undo a
  // state another writer laid meanwhile — the same race the registry had.
  private mergeAdvances(advances: ReadonlyMap<string, EntryState>): void {
    const fresh = readScheduleState();
    if (fresh.unreadable) {
      this.say(`schedules: the state file ${scheduleStatePath()} cannot be read — this tick's next instants are not written`);
      return;
    }
    const next: Record<string, EntryState> = { ...fresh.states };
    for (const [id, state] of advances) next[id] = state;
    try { writeScheduleState(next); }
    catch (e) { this.say(`schedules: the state file could not be written: ${messageOf(e)}`); }
  }

  private say(line: string): void {
    try { this.host.log(redactSecrets(line)); } catch { /* a log line is never fatal */ }
  }

  // A line said once while its condition holds: an unreadable file silences every tick
  // after the one that named it, until a read succeeds again.
  private sayOnce(key: string, line: string): void {
    if (this.said.has(key)) return;
    this.said.add(key);
    this.say(line);
  }
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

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
