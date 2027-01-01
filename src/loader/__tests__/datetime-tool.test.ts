// The `datetime` tool's calendar: the date a name stands for, each answered
// with its weekday — the model asks instead of counting the calendar (it named
// Sunday 3 January 2027 a Saturday twice in a real session).
import { expect, test } from 'bun:test';
import { answerDatetime } from '../datetime-tool.ts';

// Friday 1 January 2027, 11:13 in Moscow (08:13 UTC).
const NOW = new Date('2027-01-01T08:13:42Z');
const MSK = 'Europe/Moscow';
const ask = (q: Record<string, unknown>, zone = MSK) => answerDatetime(q, NOW, zone);

test('no argument answers the clock in the zone, as before', () => {
  const out = ask({});
  expect(out).toContain('timezone: Europe/Moscow (GMT+03:00)');
  expect(out).toMatch(/epoch: \d+/);
  expect(out).toContain('iso-utc: 2027-01-01T08:13:42.000Z');
  expect(out).toContain('local: 2027-01-01 11:13:42 (Friday)');
  // A bad zone is a readable line, never a throw.
  expect(ask({ zone: 'bogus/zone' })).toBe("Invalid timezone 'bogus/zone' — use an IANA name like 'Europe/Moscow' or 'UTC'.");
});

test('a date answers its weekday and how far it is from today', () => {
  const out = ask({ date: '2027-01-03' });
  expect(out).toContain('now: 2027-01-01 11:13:42 (Friday) Europe/Moscow');
  expect(out).toContain('date 2027-01-03 → 2027-01-03 Sunday (in 2 days)');
  expect(ask({ date: '2027-01-01' })).toContain('date 2027-01-01 → 2027-01-01 Friday (today)');
  expect(ask({ date: '2026-12-30' })).toContain('date 2026-12-30 → 2026-12-30 Wednesday (2 days ago)');
  // A date the calendar does not hold is refused, not rolled over.
  expect(ask({ date: '2027-02-30' })).toContain("date '2027-02-30' is not a date — use YYYY-MM-DD.");
  expect(ask({ date: 'next week' })).toContain("date 'next week' is not a date — use YYYY-MM-DD.");
});

test('a relative phrase resolves to its date with the weekday', () => {
  expect(ask({ relative: 'tomorrow' })).toContain("relative 'tomorrow' → 2027-01-02 Saturday (tomorrow)");
  expect(ask({ relative: 'yesterday' })).toContain("relative 'yesterday' → 2026-12-31 Thursday (yesterday)");
  expect(ask({ relative: 'in 3 days' })).toContain("relative 'in 3 days' → 2027-01-04 Monday (in 3 days)");
  expect(ask({ relative: '2 weeks ago' })).toContain("relative '2 weeks ago' → 2026-12-18 Friday (14 days ago)");
  expect(ask({ relative: '+3d' })).toContain("relative '+3d' → 2027-01-04 Monday (in 3 days)");
  expect(ask({ relative: '-1w' })).toContain("relative '-1w' → 2026-12-25 Friday (7 days ago)");
  expect(ask({ relative: 'in 2 months' })).toContain("relative 'in 2 months' → 2027-03-01 Monday (in 59 days)");
  // Hours are an instant: the local clock in the zone, with its weekday.
  expect(ask({ relative: '+2h' })).toContain("relative '+2h' → 2027-01-01 13:13 (Friday) Europe/Moscow");
  expect(ask({ relative: 'tomorrow' }, 'UTC')).toContain("relative 'tomorrow' → 2027-01-02 Saturday (tomorrow)");
  expect(ask({ relative: 'мусор' })).toContain("relative 'мусор' is not a phrase");
});

test('a weekday name answers the next such day — or the first on/after a date', () => {
  expect(ask({ weekday: 'saturday' })).toContain("weekday 'saturday', from tomorrow → 2027-01-02 Saturday (tomorrow)");
  // The same weekday family the person writes in Russian.
  expect(ask({ weekday: 'суббота' })).toContain("weekday 'суббота', from tomorrow → 2027-01-02 Saturday (tomorrow)");
  expect(ask({ weekday: 'Sunday' })).toContain("weekday 'Sunday', from tomorrow → 2027-01-03 Sunday (in 2 days)");
  // Monday from Friday is 3 January + 1 day, not today.
  expect(ask({ weekday: 'mon' })).toContain("weekday 'mon', from tomorrow → 2027-01-04 Monday (in 3 days)");
  // From a given date the day itself counts: 3 January is a Sunday.
  expect(ask({ weekday: 'sunday', onOrAfter: '2027-01-03' })).toContain("weekday 'sunday', from 2027-01-03 → 2027-01-03 Sunday (in 2 days)");
  expect(ask({ weekday: 'saturday', onOrAfter: '2027-01-03' })).toContain("weekday 'saturday', from 2027-01-03 → 2027-01-09 Saturday (in 8 days)");
  // On a Saturday, "saturday" is the next one, not today.
  const sat = new Date('2027-01-02T08:00:00Z');
  expect(answerDatetime({ weekday: 'saturday' }, sat, MSK)).toContain('→ 2027-01-09 Saturday (in 7 days)');
  expect(ask({ weekday: 'funday' })).toContain("weekday 'funday' is not a day");
  expect(ask({ weekday: 'saturday', onOrAfter: 'soon' })).toContain("onOrAfter 'soon' is not a date");
});

test('a week is its seven dates, and a month its length and its first and last day', () => {
  const thisWeek = ask({ week: 'this' });
  expect(thisWeek).toContain("week 'this' (2026-W53), 2026-12-28 → 2027-01-03 → ");
  expect(thisWeek).toContain('Mon 2026-12-28, Tue 2026-12-29, Wed 2026-12-30, Thu 2026-12-31, Fri 2027-01-01, Sat 2027-01-02, Sun 2027-01-03');
  expect(ask({ week: 'next' })).toContain("week 'next' (2027-W01), 2027-01-04 → 2027-01-10 → ");
  expect(ask({ week: 'last' })).toContain("week 'last' (2026-W52), 2026-12-21 → 2026-12-27 → ");
  expect(ask({ week: '2027-W02' })).toContain('week 2027-W02, 2027-01-11 → 2027-01-17 → Mon 2027-01-11');
  expect(ask({ week: '2020-W53' })).toContain('week 2020-W53, 2020-12-28 → 2021-01-03 → ');
  expect(ask({ week: 'sometime' })).toContain("week 'sometime' is not one");

  expect(ask({ month: '2027-01' })).toContain('month 2027-01 (31 days): first Friday (2027-01-01), last Sunday (2027-01-31)');
  expect(ask({ month: '2028-02' })).toContain('month 2028-02 (29 days): first Tuesday (2028-02-01), last Tuesday (2028-02-29)');
  expect(ask({ month: '2027-13' })).toContain("month '2027-13' is not a month — use YYYY-MM.");
});

test('a clock time becomes the local time and the UTC instant', () => {
  expect(ask({ date: '2027-01-02', time: '15:30' }))
    .toContain('time 2027-01-02 15:30 → 2027-01-02 15:30 (Saturday) Europe/Moscow = 2027-01-02T12:30:00.000Z');
  expect(ask({ relative: 'tomorrow', time: '09:00' }))
    .toContain('time 2027-01-02 09:00 → 2027-01-02 09:00 (Saturday) Europe/Moscow = 2027-01-02T06:00:00.000Z');
  // A summer zone keeps its own offset (CEST = UTC+2).
  expect(ask({ date: '2027-07-01', time: '15:30' }, 'Europe/Berlin'))
    .toContain('time 2027-07-01 15:30 → 2027-07-01 15:30 (Thursday) Europe/Berlin = 2027-07-01T13:30:00.000Z');
  // A negative offset (EST = UTC-5).
  expect(ask({ date: '2027-01-01', time: '15:30' }, 'America/New_York'))
    .toContain('= 2027-01-01T20:30:00.000Z');
  expect(ask({ time: '15:00' })).toContain("time '15:00' needs a day");
  expect(ask({ date: '2027-01-02', time: '25:00' })).toContain("time '25:00' is not a clock time");
});

test('diff and until answer the days between two dates', () => {
  expect(ask({ diff: ['2027-01-01', '2027-01-03'] })).toContain('diff 2027-01-01 Friday → 2027-01-03 Sunday → 2 days');
  expect(ask({ diff: ['2027-01-03', '2027-01-01'] })).toContain('→ 2 days');
  expect(ask({ diff: ['2027-01-01', '2027-01-02'] })).toContain('→ 1 day');
  expect(ask({ diff: ['2027-01-01'] })).toContain('diff takes two dates');
  expect(ask({ until: '2027-01-03' })).toContain('until 2027-01-03 (Sunday) → 2 days from today');
  expect(ask({ until: '2026-12-30' })).toContain('until 2026-12-30 (Wednesday) → 2 days ago');
  expect(ask({ until: 'nope' })).toContain("until 'nope' is not a date");
});

test('"today" is the zone\'s own day, not the UTC day', () => {
  // 2027-01-01 23:30 in UTC is already 2 January in Moscow (+3).
  const late = new Date('2027-01-01T23:30:00Z');
  const msk = answerDatetime({ relative: 'today' }, late, MSK);
  expect(msk).toContain('now: 2027-01-02 02:30:00 (Saturday) Europe/Moscow');
  expect(msk).toContain("relative 'today' → 2027-01-02 Saturday (today)");
  expect(answerDatetime({ relative: 'today' }, late, 'UTC')).toContain('relative \'today\' → 2027-01-01 Friday (today)');
});
