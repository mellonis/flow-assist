// src/__tests__/usage-recorder.rig.test.ts
// The round-end writer (`usage-recorder.ts`) unit-tested against a temporary
// home read back through the usage log: one row per call, "not reported" kept
// apart from zero, and the call's source carried on the row the producer
// writes (the `/btw` one here).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import type { TokenUsage } from '../assistant/agent.js';
import { usageRows } from '../assistant/usage-log.js';
import { recordUsage, type UsageRadius } from '../assistant/usage-recorder.js';

function radiusOf(source: UsageRadius['source']): UsageRadius {
  const home = mkdtempSync(join(tmpdir(), 'usage-recorder-'));
  return { home, sessionId: 'root', rootSessionId: 'root', source };
}

describe('usage recorder', () => {
  it('a call that reported no usage keeps not-reported apart from zero', () => {
    const radius = radiusOf('btw');
    recordUsage(radius, '2026-12-12T10:00:00Z', 'm', undefined);
    const rows = usageRows([radius.home]);
    expect(rows.length).toBe(1);
    const row = rows[0];
    if (!row) throw new Error('no row recorded');
    expect('noUsage' in row).toBe(true);
    expect('input' in row).toBe(false);
  });

  it('a counted row keeps the source the producer names and the buckets disjoint', () => {
    const radius = radiusOf('btw');
    const u: TokenUsage = { promptTokens: 100, completionTokens: 7, cachedTokens: 60, cacheWriteTokens: 10 };
    recordUsage(radius, '2026-12-12T10:00:00Z', 'm', u);
    // promptTokens already includes cacheRead and cacheWrite; the buckets stay disjoint.
    expect(usageRows([radius.home])).toEqual([
      { at: '2026-12-12T10:00:00Z', model: 'm', source: 'btw', sessionId: 'root', rootSessionId: 'root', input: 30, output: 7, cacheRead: 60, cacheWrite: 10 },
    ]);
  });

  it('a cache figure the wire never sent is kept unreported, never a zero', () => {
    const radius = radiusOf('turn');
    recordUsage(radius, '2026-12-12T10:00:00Z', 'm', { promptTokens: 100, completionTokens: 7, cachedTokens: 60 });
    expect(usageRows([radius.home])).toEqual([
      { at: '2026-12-12T10:00:00Z', model: 'm', source: 'turn', sessionId: 'root', rootSessionId: 'root', input: 40, output: 7, cacheRead: 60 },
    ]);
  });

  it('test_esc_stopped_turn_logs_every_round', () => {
  // A turn stopped before its `t: 'end'` write: every round already recorded lands
  // regardless of the turn's tail — the receipts arrive per round, not per turn.
  const radius = radiusOf('turn');
  const u: TokenUsage = { promptTokens: 100, completionTokens: 7, cachedTokens: 60, cacheWriteTokens: 10 };
  recordUsage(radius, '2026-12-12T10:00:01Z', 'm', u);
  recordUsage(radius, '2026-12-12T10:00:02Z', 'm', u);
  const rows = usageRows([radius.home]);
  expect(rows.length).toBe(2);
  expect(rows.map((r) => r.at)).toEqual(['2026-12-12T10:00:01Z', '2026-12-12T10:00:02Z']);
  for (const r of rows) expect('noUsage' in r).toBe(false);
  });
});
