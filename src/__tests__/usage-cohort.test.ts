// The usage standard pinned over a MIXED cohort: a day where an Anthropic-style
// usage block and an OpenAI-style one are recorded side by side, plus calls whose
// provider reports no cache figures at all. What is pinned is the one counting
// standard the report declares (`usage-ledger.ts`'s law):
//
//   prompt   — everything a call sent, cache reads and cache writes INCLUDED —
//              the provider's own total (Anthropic: input_tokens +
//              cache_creation_input_tokens + cache_read_input_tokens; an OpenAI-
//              compatible server: prompt_tokens, which counts cached tokens)
//              — so per row and per day: prompt = input + cacheRead + cacheWrite,
//              and prompt − cacheRead − cacheWrite ≥ 0, always.
//   hit rate — cacheRead ∕ prompt as a RATIO OF SUMS over the calls whose
//              provider reported cache figures; a provider that reports none has
//              no say in the rate — it says `no cache reported` (—), never a zero.
//
// The cohort shape is the regression the person's day table must never show
// again: a row whose `prompt − cache read − cache write` is negative can only
// come from a cohort whose two definitions were mixed into one column, so the
// identity is asserted on the RENDERED table rows too.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openaiUsageOf, type RawOpenAiUsage } from '../assistant/agent.js';
import { usageOf } from '../assistant/anthropic.js';
import { hitRate, type UsageRow } from '../assistant/usage-ledger.js';
import { usageRows } from '../assistant/usage-log.js';
import { recordUsage, type UsageRadius } from '../assistant/usage-recorder.js';
import { exportBlock, tablesBlock, usageReport } from '../assistant/usage-report.js';

const homes: string[] = [];
const homeOf = (): string => {
  const h = mkdtempSync(join(tmpdir(), 'usage-cohort-'));
  homes.push(h);
  return h;
};
afterAll(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

const radiusOf = (home: string, sessionId: string): UsageRadius => ({ home, sessionId, rootSessionId: sessionId, source: 'turn' });

// One day, one home, mixed wires. The blocks are as the WIRE gives them — the two
// mappers are the two definitions and the pin runs them first.
function recordDay(home: string, dayIso: string): UsageRow[] {
  const radius = radiusOf(home, `s-${dayIso}`);
  const at = (n: number) => `${dayIso}T0${n}:00:00.000Z`;
  // Anthropic-style: `input_tokens` excludes both cache figures; the mapper
  // normalizes to everything-sent.
  const a = usageOf({ input_tokens: 120, output_tokens: 30, cache_creation_input_tokens: 2048, cache_read_input_tokens: 16384 })!;
  recordUsage(radius, at(1), 'm-anthropic', a);
  // Anthropic-style, no cache fields at all — the provider says nothing of caching.
  const b = usageOf({ input_tokens: 500, output_tokens: 40 })!;
  recordUsage(radius, at(2), 'm-anthropic', b);
  // OpenAI-style: `prompt_tokens` counts the cached share; writes ride beside in
  // `prompt_tokens_details`.
  const c = openaiUsageOf({ prompt_tokens: 50000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 45000, created_cache_tokens: 3000 } } as RawOpenAiUsage)!;
  recordUsage(radius, at(3), 'm-openai', c);
  // OpenAI-style with no details block at all.
  const d = openaiUsageOf({ prompt_tokens: 3000, completion_tokens: 15 } as RawOpenAiUsage)!;
  recordUsage(radius, at(4), 'm-openai', d);
  return usageRows([home]);
}

// A rendered row's numeric cells, the by-day row (`| day | prompt | …`) and the
// day × model row (`| day | model | prompt | …`) alike.
function cellsOf(line: string): { prompt: number; output: number; cacheRead: number; cacheWrite: number; rate: string } | null {
  const m = line.match(/^\| [^|]+ \| (?:[^|]+ \| )?(\d+) \| (\d+) \| (\d+) \| (\d+) \| ([^|]+) \|$/);
  return m
    ? { prompt: Number(m[1]), output: Number(m[2]), cacheRead: Number(m[3]), cacheWrite: Number(m[4]), rate: m[5]!.trim() }
    : null;
}

const dayRowOf = (text: string, day: string): string => {
  const line = text.split('\n').find((l) => l.startsWith(`| ${day} |`));
  if (!line) throw new Error(`no row for ${day}`);
  return line;
};

const DAY1 = '2026-12-15';
const DAY2 = '2026-12-16';

test('the two wires map into ONE prompt definition: everything sent, cache figures inside it', () => {
  // Anthropic's input_tokens excludes both cache figures — the mapper counts them in.
  expect(usageOf({ input_tokens: 120, output_tokens: 30, cache_creation_input_tokens: 2048, cache_read_input_tokens: 16384 }))
    .toEqual({ promptTokens: 18552, completionTokens: 30, cachedTokens: 16384, cacheWriteTokens: 2048 });
  // An OpenAI-compatible server's prompt_tokens already counts the cached share.
  expect(openaiUsageOf({ prompt_tokens: 50000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 45000, created_cache_tokens: 3000 } } as RawOpenAiUsage))
    .toEqual({ promptTokens: 50000, completionTokens: 200, cachedTokens: 45000, cacheWriteTokens: 3000 });
  // undefined, never 0: a provider that reports no cache fields keeps them absent.
  expect(usageOf({ input_tokens: 500, output_tokens: 40 })).toEqual({ promptTokens: 500, completionTokens: 40 });
  expect(openaiUsageOf({ prompt_tokens: 3000, completion_tokens: 15 } as RawOpenAiUsage)).toEqual({ promptTokens: 3000, completionTokens: 15 });
});

test('a row keeps an unreported cache figure unreported — never a zero', () => {
  const rows = recordDay(homeOf(), DAY1);
  const plain = rows.filter((r) => 'input' in r && r.model!.startsWith('m-anthropic') && r.input === 500);
  expect(plain).toHaveLength(1);
  expect('cacheRead' in plain[0]!).toBe(false);
  expect('cacheWrite' in plain[0]!).toBe(false);
  const openai = rows.filter((r) => 'input' in r && r.input === 3000);
  expect(openai).toHaveLength(1);
  expect('cacheRead' in openai[0]!).toBe(false);
  expect('cacheWrite' in openai[0]!).toBe(false);
});

test('prompt = input + cache read + cache write per row and per day — the residue never negative', () => {
  const rows = recordDay(homeOf(), DAY1);
  for (const r of rows) {
    if (!('input' in r)) continue;
    const prompt = r.input + (r.cacheRead ?? 0) + (r.cacheWrite ?? 0);
    expect(prompt - (r.cacheRead ?? 0) - (r.cacheWrite ?? 0)).toBeGreaterThanOrEqual(0);
    expect(r.input).toBeGreaterThanOrEqual(0);
  }
  const view = usageReport(rows, 'UTC');
  expect(view.byDay).toHaveLength(1);
  const day = view.byDay[0]!;
  // 18552 + 500 + 50000 + 3000 — counted as the providers count it.
  expect(day.promptTotal).toBe(72052);
  expect(day.input + day.cacheRead + day.cacheWrite).toBe(day.promptTotal);
  // The rendered row obeys the same identity — the person's check, run on the
  // table itself. This is the regression their day row suggested: it must hold
  // for EVERY day the table prints.
  for (const text of [tablesBlock(view), exportBlock(view)]) {
    for (const line of text.split('\n')) {
      const cell = cellsOf(line);
      if (!cell) continue;
      const residue = cell.prompt - cell.cacheRead - cell.cacheWrite;
      expect(residue).toBeGreaterThanOrEqual(0);
    }
  }
});

test('hit rate is cache read ÷ prompt as a ratio of sums, over the calls that reported cache figures', () => {
  const rows = recordDay(homeOf(), DAY1);
  // The cache-reporting calls are the two whose blocks carry them: 18552 and
  // 50000 sent, 16384 + 45000 of it read from the cache. The two calls without
  // cache figures hold no say in the rate — neither numerator nor denominator.
  expect(hitRate(rows)).toBe(61384 / 68552);
  // Not the unweighted mean of per-call rates (0.883… and 0.9): the sums win.
  const mean = ((16384 / 18552) + (45000 / 50000)) / 2;
  expect(Math.abs((hitRate(rows) ?? 0) - mean)).toBeGreaterThan(0.001);
  // And the denominator is the identity's total: cache read ÷ prompt where
  // prompt = input + cache read + cache write — the two decomposable meanings of
  // the formula coincide.
  const view = usageReport(rows, 'UTC');
  const day = view.byDay[0]!;
  expect(day.hitRate).toBe(61384 / 68552);
});

test('a cohort that reports no cache figures says no cache reported — never a zero', () => {
  const home = homeOf();
  const radius = radiusOf(home, 's-nocache');
  recordUsage(radius, `${DAY2}T05:00:00.000Z`, 'm-anthropic', usageOf({ input_tokens: 1000, output_tokens: 10 })!);
  recordUsage(radius, `${DAY2}T05:01:00.000Z`, 'm-openai', openaiUsageOf({ prompt_tokens: 500, completion_tokens: 5 } as RawOpenAiUsage)!);
  const none = usageRows([home]);
  expect(hitRate(none)).toBeNull();
  const view = usageReport(none, 'UTC');
  // The day's rate cell prints `—` — no denominator, never `0%`.
  expect(cellsOf(dayRowOf(tablesBlock(view), DAY2))!.rate).toBe('—');
  expect(cellsOf(dayRowOf(exportBlock(view), DAY2))!.rate).toBe('—');
});

test('a provider that REPORTS zero cache figures is in the rate — zero is a number', () => {
  const home = homeOf();
  const radius = radiusOf(home, 's-zeros');
  recordUsage(radius, `${DAY2}T06:00:00.000Z`, 'm-anthropic', usageOf({ input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 })!);
  const rows = usageRows([home]);
  expect(hitRate(rows)).toBe(0);
});
