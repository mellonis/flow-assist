// The `datetime` tool's calendar. A model does not reliably know "now" and
// mis-counts the calendar — it names 3 January a Saturday when 3 January is a
// Sunday — so it asks here instead: the clock in a zone, and the date a name
// stands for (a weekday, a relative phrase, a week, a month, a clock time, the
// days between two dates). Every date in an answer carries its weekday, and a
// named request is echoed beside the date it resolved to. Nothing here is a
// side effect: the tool is read-only.
//
// The arithmetic is Temporal's (`Temporal.PlainDate` for a calendar day,
// `Temporal.Instant` / `Temporal.ZonedDateTime` for a clock): ISO weeks, month
// lengths, DST and the zone's own day come from it, never from this file. Bun
// carries Temporal as a runtime global; tsconfig's `ESNext.Temporal` lib types it.

export interface DatetimeQuery {
  zone?: string;
  date?: string;
  relative?: string;
  weekday?: string;
  onOrAfter?: string;
  week?: string;
  month?: string;
  time?: string;
  diff?: unknown;
  until?: string;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// A weekday's name as a person writes it: the full name, a three-letter name,
// and the Russian words a model may answer in.
const WEEKDAY_NAMES: Record<string, number> = {
  sunday: 0, sun: 0, su: 0, воскресенье: 0,
  monday: 1, mon: 1, mo: 1, понедельник: 1,
  tuesday: 2, tue: 2, tues: 2, tu: 2, вторник: 2,
  wednesday: 3, wed: 3, we: 3, среда: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4, th: 4, четверг: 4,
  friday: 5, fri: 5, fr: 5, пятница: 5,
  saturday: 6, sat: 6, sa: 6, суббота: 6,
};

const UNIT_WORDS: Record<string, 'day' | 'week' | 'month' | 'year' | 'hour' | 'minute'> = {
  d: 'day', day: 'day', days: 'day', день: 'day', дня: 'day', дней: 'day',
  w: 'week', week: 'week', weeks: 'week', неделя: 'week', недели: 'week', недель: 'week',
  mo: 'month', month: 'month', months: 'month', месяц: 'month', месяца: 'month', месяцев: 'month',
  y: 'year', yr: 'year', year: 'year', years: 'year', год: 'year', года: 'year', лет: 'year',
  h: 'hour', hr: 'hour', hour: 'hour', hours: 'hour', час: 'hour', часа: 'hour', часов: 'hour',
  min: 'minute', mins: 'minute', minute: 'minute', minutes: 'minute', минута: 'minute', минуты: 'minute', минут: 'minute',
};

/** The weekday's name of a Temporal dayOfWeek (1 Monday … 7 Sunday). */
function weekdayName(dayOfWeek: number): string {
  return WEEKDAYS[dayOfWeek % 7]!;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** How far a date is from today, in words: `today`, `tomorrow`, `3 days ago`. */
function relativeNote(today: Temporal.PlainDate, day: Temporal.PlainDate): string {
  const n = day.since(today, { largestUnit: 'day' }).days;
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  return n > 0 ? `in ${plural(n, 'day')}` : `${plural(-n, 'day')} ago`;
}

/** The date and weekday of a calendar day, with its distance from today. */
function dateLine(day: Temporal.PlainDate, today: Temporal.PlainDate): string {
  return `${day.toString()} ${weekdayName(day.dayOfWeek)} (${relativeNote(today, day)})`;
}

/** The ISO week label (`2026-W53`) of a day, from Temporal's own week fields. */
function isoWeekLabel(day: Temporal.PlainDate): string {
  return `${day.yearOfWeek}-W${String(day.weekOfYear).padStart(2, '0')}`;
}

/** The Monday of the week a day falls in. */
function mondayOf(day: Temporal.PlainDate): Temporal.PlainDate {
  return day.subtract({ days: day.dayOfWeek - 1 });
}

/** An epoch of a wall clock in a zone, or null when the zone is not an IANA name. */
function zonedAt(zone: string, ms: number): Temporal.ZonedDateTime | null {
  try {
    return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone);
  } catch {
    return null;
  }
}

/** `YYYY-MM-DD` of a day. */
function isoDay(day: Temporal.PlainDate): string {
  return day.toString();
}

/** The `GMT+03:00` (or `GMT`) offset name of a zoned clock. */
function offsetName(offset: string): string {
  return offset === '+00:00' ? 'GMT' : `GMT${offset}`;
}

/** The clock now as the tool prints it: zone, epoch, UTC ISO and the local time. */
function describeNow(zone: string, at: Temporal.ZonedDateTime): string {
  return [
    `timezone: ${zone} (${offsetName(at.offset)})`,
    `epoch: ${Math.floor(at.epochMilliseconds / 1000)}`,
    `iso-utc: ${new Date(at.epochMilliseconds).toISOString()}`,
    `local: ${at.year}-${String(at.month).padStart(2, '0')}-${String(at.day).padStart(2, '0')} ${String(at.hour).padStart(2, '0')}:${String(at.minute).padStart(2, '0')}:${String(at.second).padStart(2, '0')} (${weekdayName(at.dayOfWeek)})`,
  ].join('\n');
}

/** What a date argument should be, or the readable refusal naming what was sent. */
function badDate(text: string, name: string): string {
  return `${name} '${text}' is not a date — use YYYY-MM-DD.`;
}

/** A strict `YYYY-MM-DD` as a calendar day, or null when it is not one the calendar holds. */
function parseDate(text: string): Temporal.PlainDate | null {
  const s = text.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  try {
    const d = Temporal.PlainDate.from(s);
    return d.toString() === s ? d : null;
  } catch {
    return null;
  }
}

type Relative =
  | { kind: 'day'; day: Temporal.PlainDate }
  | { kind: 'instant'; at: Temporal.Instant };

/** The day (or instant) a relative phrase names, or null when it is not one. */
function resolveRelative(phrase: string, today: Temporal.PlainDate, instant: Temporal.Instant): Relative | null {
  const s = phrase.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return null;
  if (s === 'today' || s === 'now' || s === 'сегодня') return { kind: 'day', day: today };
  if (s === 'tomorrow' || s === 'завтра') return { kind: 'day', day: today.add({ days: 1 }) };
  if (s === 'yesterday' || s === 'вчера') return { kind: 'day', day: today.subtract({ days: 1 }) };

  // "in 3 days", "3 days ago", "+3d", "-1w", "in 2 hours"
  let m = /^in (\d+) ?([a-zа-яё]+)$/.exec(s);
  let sign = 1;
  if (!m) {
    m = /^(\d+) ?([a-zа-яё]+) ago$/.exec(s) ?? /^(\d+) ?([a-zа-яё]+) (назад|тому назад)$/.exec(s);
    sign = -1;
  }
  if (!m) {
    const signed = /^([+-]?)(\d+) ?([a-zа-яё]+)$/.exec(s);
    if (signed) {
      m = [signed[0], signed[2]!, signed[3]!] as unknown as RegExpExecArray;
      sign = signed[1] === '-' ? -1 : 1;
    }
  }
  if (!m) return null;
  const n = Number(m[1]) * sign;
  const unit = UNIT_WORDS[m[2]!];
  if (!unit) return null;
  if (unit === 'hour') return { kind: 'instant', at: instant.add({ hours: n }) };
  if (unit === 'minute') return { kind: 'instant', at: instant.add({ minutes: n }) };
  if (unit === 'day') return { kind: 'day', day: today.add({ days: n }) };
  if (unit === 'week') return { kind: 'day', day: today.add({ weeks: n }) };
  if (unit === 'month') return { kind: 'day', day: today.add({ months: n }) };
  return { kind: 'day', day: today.add({ years: n }) };
}

/**
 * Answers a `datetime` call. With no date-ish argument it answers the clock in
 * the zone; otherwise it resolves each request and echoes the phrase beside the
 * date it stands for. Never throws: a bad argument is one readable line.
 */
export function answerDatetime(q: DatetimeQuery, now: Date = new Date(), defaultZone?: string): string {
  const zone = (q.zone ?? '').trim() || defaultZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const at = zonedAt(zone, now.getTime());
  if (!at) return `Invalid timezone '${zone}' — use an IANA name like 'Europe/Moscow' or 'UTC'.`;

  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const date = text(q.date);
  const relative = text(q.relative);
  const weekday = text(q.weekday);
  const onOrAfter = text(q.onOrAfter);
  const week = text(q.week);
  const month = text(q.month);
  const time = text(q.time);
  const until = text(q.until);
  const diff = Array.isArray(q.diff) ? q.diff.map((v) => String(v).trim()) : null;

  const asked = [date, relative, weekday, onOrAfter, week, month, time, until].some(Boolean) || diff !== null;
  if (!asked) return describeNow(zone, at);

  const instant = at.toInstant();
  const today = at.toPlainDate();
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const lines: string[] = [`now: ${today.toString()} ${pad2(at.hour)}:${pad2(at.minute)}:${pad2(at.second)} (${weekdayName(at.dayOfWeek)}) ${zone}`];
  // The day a `time` answer is placed on: from `date` or a relative day.
  let knownDay: Temporal.PlainDate | null = null;

  if (date) {
    const d = parseDate(date);
    if (d === null) lines.push(badDate(date, 'date'));
    else {
      knownDay = d;
      lines.push(`date ${date} → ${dateLine(d, today)}`);
    }
  }

  if (relative) {
    const r = resolveRelative(relative, today, instant);
    if (!r) lines.push(`relative '${relative}' is not a phrase — use today, tomorrow, yesterday, "in 3 days", "2 weeks ago", "+3d", "-1w" or "in 2 hours".`);
    else if (r.kind === 'day') {
      if (knownDay === null) knownDay = r.day;
      lines.push(`relative '${relative}' → ${dateLine(r.day, today)}`);
    } else {
      const z = r.at.toZonedDateTimeISO(zone);
      lines.push(`relative '${relative}' → ${z.year}-${pad2(z.month)}-${pad2(z.day)} ${pad2(z.hour)}:${pad2(z.minute)} (${weekdayName(z.dayOfWeek)}) ${zone}`);
    }
  }

  if (weekday) {
    const idx = WEEKDAY_NAMES[weekday.toLowerCase()];
    if (idx === undefined) lines.push(`weekday '${weekday}' is not a day — use a name like "saturday" or "mon".`);
    else {
      let from = today.add({ days: 1 });
      let fromNote = ', from tomorrow';
      if (onOrAfter) {
        const d = parseDate(onOrAfter);
        if (d === null) lines.push(badDate(onOrAfter, 'onOrAfter'));
        else {
          from = d;
          fromNote = `, from ${onOrAfter}`;
        }
      }
      // Temporal counts Monday 1 … Sunday 7; the table is Sunday 0 … Saturday 6.
      const target = from.add({ days: ((idx - (from.dayOfWeek % 7)) + 7) % 7 });
      lines.push(`weekday '${weekday}'${fromNote} → ${dateLine(target, today)}`);
    }
  }

  if (week) {
    let monday: Temporal.PlainDate | null = null;
    const w = week.toLowerCase();
    if (w === 'this' || w === 'current') monday = mondayOf(today);
    else if (w === 'next') monday = mondayOf(today).add({ days: 7 });
    else if (w === 'last' || w === 'previous') monday = mondayOf(today).subtract({ days: 7 });
    else {
      const m = /^(\d{4})-?w(\d{1,2})$/i.exec(week);
      if (m) {
        const y = Number(m[1]), n = Number(m[2]);
        // 4 January is always in week 1; the Monday of that week starts the year's weeks.
        const weekOne = mondayOf(Temporal.PlainDate.from({ year: y, month: 1, day: 4 }));
        const candidate = weekOne.add({ days: (n - 1) * 7 });
        if (Number.isInteger(n) && n >= 1 && n <= 53 && isoWeekLabel(candidate.add({ days: 3 })) === `${y}-W${String(n).padStart(2, '0')}`) monday = candidate;
      }
    }
    if (monday === null) lines.push(`week '${week}' is not one — use this, next, last or YYYY-Www.`);
    else {
      const days: string[] = [];
      for (let i = 0; i < 7; i++) {
        const d = monday.add({ days: i });
        days.push(`${WEEKDAYS_SHORT[d.dayOfWeek % 7]} ${isoDay(d)}`);
      }
      const label = isoWeekLabel(monday.add({ days: 3 }));
      const name = label.toLowerCase() === w ? label : `'${week}' (${label})`;
      lines.push(`week ${name}, ${isoDay(monday)} → ${isoDay(monday.add({ days: 6 }))} → ${days.join(', ')}`);
    }
  }

  if (month) {
    const m = /^(\d{4})-(\d{2})$/.exec(month);
    const y = m ? Number(m[1]) : 0, mo = m ? Number(m[2]) : 0;
    if (!m || mo < 1 || mo > 12) lines.push(`month '${month}' is not a month — use YYYY-MM.`);
    else {
      const first = Temporal.PlainDate.from({ year: y, month: mo, day: 1 });
      const last = first.add({ days: first.daysInMonth - 1 });
      lines.push(`month ${month} (${plural(first.daysInMonth, 'day')}): first ${weekdayName(first.dayOfWeek)} (${isoDay(first)}), last ${weekdayName(last.dayOfWeek)} (${isoDay(last)})`);
    }
  }

  if (time) {
    const tm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time);
    if (knownDay === null) lines.push(`time '${time}' needs a day — pass date (YYYY-MM-DD) or relative (e.g. "tomorrow").`);
    else if (!tm || Number(tm[1]) > 23 || Number(tm[2]) > 59) lines.push(`time '${time}' is not a clock time — use HH:MM (24h).`);
    else {
      const hh = Number(tm[1]);
      let zoned: Temporal.ZonedDateTime;
      try {
        zoned = Temporal.ZonedDateTime.from({ year: knownDay.year, month: knownDay.month, day: knownDay.day, hour: hh, minute: Number(tm[2]), timeZone: zone });
      } catch {
        lines.push(`Invalid timezone '${zone}' — use an IANA name like 'Europe/Moscow' or 'UTC'.`);
        return lines.join('\n');
      }
      lines.push(`time ${isoDay(knownDay)} ${pad2(hh)}:${tm[2]} → ${zoned.year}-${pad2(zoned.month)}-${pad2(zoned.day)} ${pad2(zoned.hour)}:${pad2(zoned.minute)} (${weekdayName(zoned.dayOfWeek)}) ${zone} = ${new Date(zoned.epochMilliseconds).toISOString()}`);
    }
  }

  if (diff !== null) {
    if (diff.length !== 2) lines.push('diff takes two dates [a, b].');
    else {
      const a = parseDate(diff[0]!), b = parseDate(diff[1]!);
      if (a === null) lines.push(badDate(diff[0]!, 'diff[0]'));
      else if (b === null) lines.push(badDate(diff[1]!, 'diff[1]'));
      else {
        const n = Math.abs(b.since(a, { largestUnit: 'day' }).days);
        lines.push(`diff ${isoDay(a)} ${weekdayName(a.dayOfWeek)} → ${isoDay(b)} ${weekdayName(b.dayOfWeek)} → ${plural(n, 'day')}`);
      }
    }
  }

  if (until) {
    const d = parseDate(until);
    if (d === null) lines.push(badDate(until, 'until'));
    else {
      const n = d.since(today, { largestUnit: 'day' }).days;
      lines.push(`until ${until} (${weekdayName(d.dayOfWeek)}) → ${n >= 0 ? `${plural(n, 'day')} from today` : `${plural(-n, 'day')} ago`}`);
    }
  }

  return lines.join('\n');
}

/** The tool's parameter list: the JSON Schema every argument is checked against. */
export const DATETIME_PARAMETERS = {
  type: 'object',
  properties: {
    zone: { type: 'string', description: 'IANA zone, e.g. "Europe/Moscow"; default the host local one.' },
    date: { type: 'string', description: 'YYYY-MM-DD → its weekday and distance from today.' },
    relative: { type: 'string', description: '"today", "tomorrow", "yesterday", "in 3 days", "2 weeks ago", "+3d", "-1w", "in 2 hours".' },
    weekday: { type: 'string', description: 'A name ("saturday", "mon") → the next one after today.' },
    onOrAfter: { type: 'string', description: 'With weekday: start from this YYYY-MM-DD (default tomorrow).' },
    week: { type: 'string', description: '"this", "next", "last" or "YYYY-Www" → its seven dates.' },
    month: { type: 'string', description: 'YYYY-MM → its length, first and last day.' },
    time: { type: 'string', description: 'HH:MM with a date or relative day → local time and UTC instant.' },
    diff: { type: 'array', items: { type: 'string' }, description: 'Two dates [a, b] → the days between.' },
    until: { type: 'string', description: 'YYYY-MM-DD → days from today.' },
  },
  required: [],
} as const;

/** The tool's description — what the model reads instead of counting the calendar. */
export const DATETIME_DESCRIPTION =
  'The CURRENT date and time, and the weekday of any date: ask this instead of computing a date in your head. Read-only. With no argument it answers the clock now (timezone, epoch, UTC ISO, local date-time with its weekday). Otherwise it resolves what you name — every answer echoes the request beside the date and its weekday, so never count a weekday yourself.';
