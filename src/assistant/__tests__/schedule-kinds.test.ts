// Schedule kinds: one moment (`at`), a plain interval (`every`), and the next slot each
// kind plans from an entry's state and a pinned clock.
import { expect, test } from 'bun:test';
import { nextAfter, nextInstantOf, parseAt, parseEntryKind, parseEvery } from '../schedules.ts';
import type { EntryKind } from '../schedules.ts';

const T0 = Date.parse('2026-06-01T09:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();

test('at: an ISO instant with its offset is one moment', () => {
  expect(parseAt('2026-06-01T09:00:00+03:00')).toEqual({ ok: true, ms: Date.parse('2026-06-01T06:00:00.000Z') });
  expect(parseAt('2026-06-01T09:00:00Z')).toEqual({ ok: true, ms: T0 });
  const bad = parseAt('tomorrow at nine');
  if (!('refused' in bad)) throw new Error('bogus text parsed');
  expect(bad.refused).toContain('at:');
  const feb = parseAt('2026-02-30T09:00:00Z');
  if (!('refused' in feb)) throw new Error('30 February parsed');
});

test('at: a wall time without an offset reads on the entry timezone', () => {
  const moscow = 'Europe/Moscow';
  expect(parseAt('2026-06-01 09:00', moscow)).toEqual({ ok: true, ms: Date.parse('2026-06-01T06:00:00.000Z') });
  expect(parseAt('2026-06-01T09:00', moscow)).toEqual({ ok: true, ms: Date.parse('2026-06-01T06:00:00.000Z') });
  expect(parseAt('2026-06-01 09:00', 'UTC')).toEqual({ ok: true, ms: T0 });
  const badZone = parseAt('2026-06-01 09:00', 'Mars/Olympus');
  if (!('refused' in badZone)) throw new Error('an unknown zone parsed');
  expect(badZone.refused).toContain('Mars/Olympus');
  // An absent zone reads the wall on the host's default zone: the same moment a local
  // Date for that wall names.
  const local = parseAt('2026-06-01 09:00');
  expect(local).toEqual({ ok: true, ms: new Date(2026, 5, 1, 9, 0, 0).getTime() });
});

test('every: 30m, 1h, 2d parse; 30s is refused (floor one minute); x is refused', () => {
  expect(parseEvery('30m')).toEqual({ ok: true, ms: 30 * 60_000 });
  expect(parseEvery('1h')).toEqual({ ok: true, ms: 60 * 60_000 });
  expect(parseEvery('2d')).toEqual({ ok: true, ms: 2 * 86_400_000 });
  for (const text of ['30s', 'x', '0m', '1.5h', '-1h', '']) {
    const got = parseEvery(text);
    if (!('refused' in got)) throw new Error(`every "${text}" parsed`);
    expect(got.refused).toContain('every');
  }
  // A count whose product overflows the clock's range refuses rather than throwing later.
  const huge = parseEvery('144000000001m');
  if (!('refused' in huge)) throw new Error('an overflowing interval parsed');
  expect(huge.refused).toContain('range');
});

test('two kinds on an entry is a named refusal', () => {
  const both = parseEntryKind({ cron: '0 9 * * *', every: '1h' });
  if (!('refused' in both)) throw new Error('two kinds parsed');
  expect(both.refused).toContain('cron');
  expect(both.refused).toContain('every');
  const none = parseEntryKind({});
  if (!('refused' in none)) throw new Error('no kind parsed');
  expect(none.refused).toContain('no kind');
  expect(parseEntryKind({ every: '1h' })).toEqual({ ok: true, kind: { kind: 'every', ms: 3_600_000 } });
  expect(parseEntryKind({ at: '2026-06-01 09:00', timezone: 'Europe/Moscow' }))
    .toEqual({ ok: true, kind: { kind: 'at', ms: Date.parse('2026-06-01T06:00:00.000Z') } });
  const cron = parseEntryKind({ cron: '0 9 * * *', timezone: 'UTC' });
  if ('refused' in cron) throw new Error(cron.refused);
  expect(cron.kind.kind).toBe('cron');
  // An empty kind is refused naming its own key.
  const empty = parseEntryKind({ cron: '  ', every: '1h' });
  if (!('refused' in empty)) throw new Error('an empty kind parsed');
  expect(empty.refused).toContain('cron');
  // A bad zone is refused with the key named.
  const badZone = parseEntryKind({ every: '1h', timezone: 'Mars/Olympus' });
  if (!('refused' in badZone)) throw new Error('an unknown zone parsed');
  expect(badZone.refused).toContain('timezone:');
});

test('at: a wall time on a shared entry needs the entry timezone', () => {
  const refused = parseEntryKind({ at: '2026-06-01 09:00' });
  if (!('refused' in refused)) throw new Error('a bare wall time with no zone parsed');
  expect(refused.refused).toContain('at:');
  expect(refused.refused).toContain('timezone');
  // An ISO instant with its offset needs no zone.
  expect(parseEntryKind({ at: '2026-06-01T09:00:00+03:00' }))
    .toEqual({ ok: true, kind: { kind: 'at', ms: Date.parse('2026-06-01T06:00:00.000Z') } });
});

test('the first slot of every is the anchor itself; then anchor + k × every', () => {
  const every: EntryKind = { kind: 'every', ms: 60 * 60_000 };
  const state = { nextAt: null, anchorAt: iso(T0) };
  expect(nextAfter(every, state, T0)).toBe(T0);
  expect(nextAfter(every, state, T0 + 1)).toBe(T0 + 60 * 60_000);
  expect(nextAfter(every, state, T0 + 60 * 60_000)).toBe(T0 + 60 * 60_000);
  expect(nextAfter(every, state, T0 + 2 * 60 * 60_000 + 1)).toBe(T0 + 3 * 60 * 60_000);
  // No anchor yet: the anchor is now, and its first slot is now itself.
  expect(nextAfter(every, { nextAt: null }, T0)).toBe(T0);
});

test('an at in the past answers null', () => {
  expect(nextAfter({ kind: 'at', ms: T0 - 1 }, { nextAt: null }, T0)).toBeNull();
  const future: EntryKind = { kind: 'at', ms: T0 + 1000 };
  expect(nextAfter(future, { nextAt: null }, T0)).toBe(T0 + 1000);
  // A spent one-shot answers null even before its moment.
  expect(nextAfter(future, { nextAt: null, spent: true }, T0)).toBeNull();
});

test('a cron kind plans on the entry timezone through nextInstantOf', () => {
  const parsed = parseEntryKind({ cron: '0 4 * * *' });
  if ('refused' in parsed) throw new Error(parsed.refused);
  const next = nextInstantOf(parsed.kind, { timezone: 'Europe/Moscow' }, T0, { nextAt: null });
  expect(new Date(next!).toISOString()).toBe('2026-06-02T01:00:00.000Z');
});

test('a cron kind with an absent or invalid zone answers null instead of throwing', () => {
  const parsed = parseEntryKind({ cron: '0 4 * * *' });
  if ('refused' in parsed) throw new Error(parsed.refused);
  expect(nextAfter(parsed.kind, { nextAt: null }, T0)).toBeNull();
  expect(nextAfter(parsed.kind, { nextAt: null }, T0, 'Mars/Olympus')).toBeNull();
  expect(nextAfter(parsed.kind, { nextAt: null }, T0, '')).toBeNull();
});
