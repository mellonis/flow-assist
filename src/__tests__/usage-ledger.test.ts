// src/__tests__/usage-ledger.test.ts
import { describe, expect, it } from 'bun:test';
import { noUsageRow, splitNumbersOf, sumSplits, usageSplitOf, hitRate } from '../assistant/usage-ledger.js';

const BASE = { at: '2026-12-12T10:00:00Z', model: 'm', source: 'turn', sessionId: 's', rootSessionId: 's' } as const;

describe('usage split', () => {
  it('maps the wire numbers to a disjoint split', () => {
    // promptTokens 100 already includes cacheRead 60 and cacheWrite 10
    expect(usageSplitOf({ promptTokens: 100, completionTokens: 7, cachedTokens: 60, cacheWriteTokens: 10 }, BASE))
      .toEqual({ ...BASE, input: 30, output: 7, cacheRead: 60, cacheWrite: 10 });
    expect(hitRate([usageSplitOf({ promptTokens: 100, completionTokens: 7, cachedTokens: 60, cacheWriteTokens: 10 }, BASE)])).toBe(0.6);
    expect(hitRate([])).toBe(null);
  });
  it('keeps not-reported apart from zero', () => {
    const r = noUsageRow(BASE);
    expect('noUsage' in r).toBe(true);
    expect('input' in r).toBe(false);
    // A cache figure the wire never sent rides nowhere — never as a zero.
    const s = splitNumbersOf({ promptTokens: 100, completionTokens: 7, cachedTokens: 60 });
    expect(s).toEqual({ input: 40, output: 7, cacheRead: 60 });
    expect('cacheWrite' in s).toBe(false);
  });
  it('a row without cache figures has no say in the rate; a reported zero does', () => {
    const withCaches = usageSplitOf({ promptTokens: 100, completionTokens: 7, cachedTokens: 60, cacheWriteTokens: 10 }, BASE);
    const silent = usageSplitOf({ promptTokens: 300, completionTokens: 7 }, BASE);
    const reportedZero = usageSplitOf({ promptTokens: 100, completionTokens: 7, cachedTokens: 0, cacheWriteTokens: 0 }, BASE);
    // The silent row stays out of both sides: 60 / (100), not 60 / (100 + 300).
    expect(hitRate([withCaches, silent])).toBe(0.6);
    expect(hitRate([reportedZero])).toBe(0);
    expect(hitRate([silent])).toBe(null);
  });
  it('sums a family of splits without inventing a cache figure', () => {
    expect(sumSplits([])).toBe(null);
    expect(sumSplits([splitNumbersOf({ promptTokens: 10, completionTokens: 1 })])).toEqual({ input: 10, output: 1 });
    expect(sumSplits([
      splitNumbersOf({ promptTokens: 10, completionTokens: 1 }),
      splitNumbersOf({ promptTokens: 20, completionTokens: 2, cachedTokens: 15 }),
    ])).toEqual({ input: 15, output: 3, cacheRead: 15 });
  });
});
