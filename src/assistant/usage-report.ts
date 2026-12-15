// The usage report: rows in, an indexed view out — by local day, by session,
// by model, and the day × model cross the export block draws — plus the block
// itself. At the seam (UsageView): a row without a detailed split counts in
// `calls` and `coarseCalls` and never enters a token sum; coarse rows add their
// stored figure to `coarseTokens`. A rate divides only where a denominator
// exists. Counts only — never prompt text.

import { hitRate, type UsageRow } from './usage-ledger.js';

// What a bucket sums to. The prompt total is the whole input — cache read and
// cache write inside it (usage-ledger.ts's law); a cache figure adds only what
// the rows reported.
type Sums = { input: number; output: number; cacheRead: number; cacheWrite: number };
type Shared = Sums & { promptTotal: number; calls: number; detailedCalls: number; coarseTokens: number; hitRate: number | null };
export type DayRow = Shared & { day: string };
export type SessionRow = Shared & { sessionId: string };
export type ModelRow = Shared & { model: string | null };
export type DayModelRow = Shared & { day: string; model: string | null };

// `byDayModel` is the cross `exportBlock` draws: the day table is day × model
// rows, and a table of day and model marginals cannot be crossed back together.
export type UsageView = { byDay: DayRow[]; bySession: SessionRow[]; byModel: ModelRow[]; byDayModel: DayModelRow[]; coarseCalls: number };

type Acc = Shared & { rows: UsageRow[] };

const NONE = '\u0000none';

function bump(map: Map<string, Acc>, key: string, r: UsageRow): void {
  const cur = map.get(key) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, promptTotal: 0, calls: 0, detailedCalls: 0, coarseTokens: 0, hitRate: null, rows: [] };
  cur.calls += 1;
  if ('input' in r) {
    cur.detailedCalls += 1;
    cur.input += r.input; cur.output += r.output; cur.cacheRead += r.cacheRead ?? 0; cur.cacheWrite += r.cacheWrite ?? 0;
    cur.promptTotal += r.input + (r.cacheRead ?? 0) + (r.cacheWrite ?? 0);
  }
  if ('coarse' in r) cur.coarseTokens += r.coarse;
  cur.rows.push(r);
  map.set(key, cur);
}

function shared(a: Acc): Shared {
  return {
    input: a.input, output: a.output, cacheRead: a.cacheRead, cacheWrite: a.cacheWrite,
    promptTotal: a.promptTotal, calls: a.calls, detailedCalls: a.detailedCalls, coarseTokens: a.coarseTokens,
    hitRate: hitRate(a.rows),
  };
}

// The local YYYY-MM-DD of an ISO timestamp in the named zone: the row keeps UTC
// on the wire, the bucket is the day the person lived it in.
function localDay(iso: string, timeZone: string): string {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// One view over the given rows. A session is `sessionId`; a model is the name on
// the row and a row without one reads as `null` — «model not recorded» wherever
// the view is shown, never inferred elsewhere. `timeZone` is the zone the days
// bucket in (the process's own when omitted): `process.env.TZ` does not rebind
// the zone mid-run, so a test names the zone instead of moving the process's.
export function usageReport(rows: UsageRow[], timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone): UsageView {
  const days = new Map<string, Acc>();
  const sessions = new Map<string, Acc>();
  const models = new Map<string, Acc>();
  const dayModels = new Map<string, Acc>();
  let coarseCalls = 0;
  for (const r of rows) {
    if (!('input' in r)) coarseCalls += 1;
    const day = localDay(r.at, timeZone);
    const modelKey = r.model ?? NONE;
    bump(days, day, r);
    bump(sessions, r.sessionId, r);
    bump(models, modelKey, r);
    bump(dayModels, `${day}\u0000${modelKey}`, r);
  }
  const modelOf = (key: string): string | null => (key === NONE ? null : key);
  return {
    byDay: [...days.entries()].map(([day, a]) => ({ day, ...shared(a) })),
    bySession: [...sessions.entries()].map(([sessionId, a]) => ({ sessionId, ...shared(a) })),
    byModel: [...models.entries()].map(([key, a]) => ({ model: modelOf(key), ...shared(a) })),
    byDayModel: [...dayModels.entries()].map(([key, a]) => {
      const [day, modelKey] = key.split('\u0000');
      return { day: day!, model: modelOf(modelKey!), ...shared(a) };
    }),
    coarseCalls,
  };
}

const name = (m: string | null): string => (m ?? '«model not recorded»');
const rate = (r: number | null): string => (r === null ? '—' : `${Math.round(r * 100)}%`);

// The one line that says what the columns mean — the same words under the tables
// and the exported block, so the copied block explains itself.
const COLUMNS_NOTE = 'prompt is everything a call sent — cache read and cache write are parts of it (prompt less cache read and cache write is the uncached input, never negative); hit rate is cache read ÷ prompt, over the calls that reported cache figures (— where none did, never a zero)';

// The day × model Markdown block the export (Task 8) shows: the table first,
// then what has no model to bucket under named in words — never folded into a
// model's figures. A bucket without detailed calls says 0 of them out loud.
export function exportBlock(view: UsageView): string {
  const lines: string[] = ['| day | model | prompt | output | cache read | cache write | hit rate |', '|---|---|---|---|---|---|---|'];
  const cells = [...view.byDayModel].sort((a, b) => a.day.localeCompare(b.day) || name(a.model).localeCompare(name(b.model)));
  for (const c of cells) {
    lines.push(`| ${c.day} | ${name(c.model)} | ${c.promptTotal} | ${c.output} | ${c.cacheRead} | ${c.cacheWrite} | ${rate(c.hitRate)} |`);
  }
  const sorted = [...view.byDay].sort((a, b) => a.promptTotal - b.promptTotal);
  const peak = view.byDay.reduce<number>((best, d) => Math.max(best, d.promptTotal), 0);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)]!.promptTotal : 0;
  lines.push(`peak day: ${peak}; median day: ${median}`);
  const models = [...view.byModel].sort((a, b) => name(a.model).localeCompare(name(b.model)));
  for (const m of models) {
    if (m.model === null) continue;
    lines.push(`${m.model}: hit rate ${rate(m.hitRate)} — of ${m.detailedCalls} detailed calls`);
  }
  const unnamed = models.find((m) => m.model === null);
  if (unnamed) lines.push(`«model not recorded»: ${unnamed.coarseTokens} (of ${unnamed.detailedCalls} detailed calls)`);
  lines.push('', COLUMNS_NOTE);
  return lines.join('\n');
}

function linesOf(rows: Array<{ promptTotal: number; output: number; cacheRead: number; cacheWrite: number; hitRate: number | null }>, label: (r: never) => string): string {
  const out: string[] = ['|  | prompt | output | cache read | cache write | hit rate |', '|---|---|---|---|---|---|'];
  for (const r of rows) out.push(`| ${label(r as never)} | ${r.promptTotal} | ${r.output} | ${r.cacheRead} | ${r.cacheWrite} | ${rate(r.hitRate)} |`);
  return out.join('\n');
}

// The three tables the report draws over one view: by local day, by session, by
// model. A bucket with no detailed calls prints its zeros and 'no cache reported'
// never folds in (rate() says '—' at no denominator). The columns' meaning is the
// note under the tables — one standard, stated where the columns live.
export function tablesBlock(view: UsageView): string {
  return [
    'by day', linesOf(view.byDay, (r) => (r as unknown as DayRow).day),
    '', 'by session', linesOf(view.bySession, (r) => (r as unknown as SessionRow).sessionId),
    '', 'by model', linesOf(view.byModel, (r) => name((r as unknown as ModelRow).model)),
    '', COLUMNS_NOTE,
  ].join('\n');
}
