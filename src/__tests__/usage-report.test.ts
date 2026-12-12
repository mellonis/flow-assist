// src/__tests__/usage-report.test.ts
// The report (usage-report.ts) unit-tested pure: rows in, view and export block
// out. Day buckets are LOCAL days over ISO rows; the three states (value / zero
// / not reported) stay apart — a row without a detailed split counts in `calls`
// and `coarseCalls`, never in the token sums.
import { describe, expect, it } from 'bun:test';
import { exportBlock, usageReport } from '../assistant/usage-report.js';
import type { UsageRow, UsageSplit } from '../assistant/usage-ledger.js';

const base = { source: 'turn', sessionId: 's', rootSessionId: 's' } as const;

function detailed(at: string, over: Partial<UsageSplit> = {}, model: string | null = 'm'): UsageRow {
  return { at, model, ...base, input: 10, output: 5, cacheRead: 4, cacheWrite: 1, ...over } as UsageRow;
}

function silent(at: string, model: string | null = 'm'): UsageRow {
  return { at, model, ...base, noUsage: true } as UsageRow;
}

function coarse(at: string, tokens: number, model: string | null = null): UsageRow {
  return { at, model, ...base, coarse: tokens } as UsageRow;
}

describe('usage report', () => {
  it('test_day_buckets_use_local_date', () => {
    // A row written just before midnight UTC is a NEXT-day row for a zone east
    // of it: the bucket is the LOCAL day, not the ISO date.
    const view = usageReport([detailed('2026-12-12T23:30:00.000Z')], 'Europe/Moscow');
    expect(view.byDay.map((d) => d.day)).toEqual(['2026-12-13']);
  });

  it('test_by_model_follows_rows_not_session_model', () => {
    const view = usageReport([
      detailed('2026-12-12T10:00:00.000Z', {}, 'm1'),
      detailed('2026-12-12T11:00:00.000Z', {}, 'm2'),
    ]);
    expect(view.byModel.map((m) => m.model)).toEqual(['m1', 'm2']);
    expect(view.bySession.map((s) => s.sessionId)).toEqual(['s']);
  });

  it('test_export_names_coarse_calls', () => {
    const view = usageReport([
      detailed('2026-12-12T10:00:00.000Z'),
      silent('2026-12-12T11:00:00.000Z'),
      coarse('2026-12-12T12:00:00.000Z', 500),
    ]);
    const block = exportBlock(view);
    // The detailed row's own model line counts the one call it split.
    expect(block).toContain('of 1 detailed calls');
    // A row with no model is named in words, its coarse total beside it.
    expect(block).toContain('«model not recorded»: 500');
    // Both split-less rows — one `noUsage`, one `coarse` — count in coarseCalls.
    expect(view.coarseCalls).toBe(2);
  });

  it('buckets never divide where the denominator is zero', () => {
    const view = usageReport([detailed('2026-12-12T10:00:00.000Z', { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })]);
    expect(view.byDay[0]!.hitRate).toBeNull();
    expect(view.byModel[0]!.hitRate).toBeNull();
    expect(view.byDayModel[0]!.hitRate).toBeNull();
  });
});
