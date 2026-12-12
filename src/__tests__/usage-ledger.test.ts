// src/__tests__/usage-ledger.test.ts
import { describe, expect, it } from 'bun:test';
import { noUsageRow, usageSplitOf, hitRate } from '../assistant/usage-ledger.js';

describe('usage split', () => {
  it('maps the wire numbers to a disjoint split', () => {
    // promptTokens 100 already includes cacheRead 60 and cacheWrite 10
    expect(usageSplitOf({ promptTokens: 100, completionTokens: 7, cachedTokens: 60 }, { at: '2026-12-12T10:00:00Z', model: 'm', source: 'turn', sessionId: 's', rootSessionId: 's', cacheWrite: 10 }))
      .toEqual({ at: '2026-12-12T10:00:00Z', model: 'm', source: 'turn', sessionId: 's', rootSessionId: 's', input: 30, output: 7, cacheRead: 60, cacheWrite: 10 });
    expect(hitRate([usageSplitOf({ promptTokens: 100, completionTokens: 7, cachedTokens: 60 }, { at: 'x', model: 'm', source: 'turn', sessionId: 's', rootSessionId: 's', cacheWrite: 10 })])).toBe(0.6);
    expect(hitRate([])).toBe(null);
  });
  it('keeps not-reported apart from zero', () => {
    const r = noUsageRow({ at: '2026-12-12T10:00:00Z', model: 'm', source: 'turn', sessionId: 's', rootSessionId: 's' });
    expect('noUsage' in r).toBe(true);
    expect('input' in r).toBe(false);
  });
});
