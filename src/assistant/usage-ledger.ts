// The usage ledger: one row per model call, the wire's token numbers split
// into disjoint buckets, plus the cache hit rate over a set of rows.

export type UsageRowBase = { at: string; model: string | null; source: 'turn' | 'btw' | 'compact' | 'plugin' | 'task' | 'subagent'; sessionId: string; rootSessionId: string };
export type UsageRow = UsageRowBase & ({ input: number; output: number; cacheRead: number; cacheWrite: number } | { noUsage: true } | { coarse: number });

// What a call spent in four disjoint buckets; the billed prompt total is
// input + cacheRead + cacheWrite.
export type UsageSplit = { input: number; output: number; cacheRead: number; cacheWrite: number };

// Splits the wire numbers into disjoint buckets: promptTokens already
// includes the cached and cache-write tokens, so they are subtracted out
// and the remainder clamps at 0. The caller passes the write count — the
// wire carries it beside the three totals.
export function splitNumbersOf(u: { promptTokens: number; completionTokens: number; cachedTokens?: number }, cacheWrite: number): UsageSplit {
  const cacheRead = u.cachedTokens ?? 0;
  const input = Math.max(0, u.promptTokens - cacheRead - cacheWrite);
  return { input, output: u.completionTokens, cacheRead, cacheWrite };
}

export function usageSplitOf(u: { promptTokens: number; completionTokens: number; cachedTokens?: number }, o: UsageRowBase & { cacheWrite: number }): UsageRow {
  return { ...o, ...splitNumbersOf(u, o.cacheWrite) };
}

// A row for a call that reported no usage at all: kept apart from a
// zero-usage row so "not reported" and "zero" never mix.
export function noUsageRow(o: UsageRowBase): UsageRow {
  return { ...o, noUsage: true };
}

// The share of input tokens that came from the cache over the given rows:
// ΣcacheRead / Σ(input+cacheRead+cacheWrite) across the rows with numbers.
// Null when no row carries cache data.
export function hitRate(rows: UsageRow[]): number | null {
  let cacheRead = 0;
  let total = 0;
  for (const r of rows) {
    if ('input' in r) {
      cacheRead += r.cacheRead;
      total += r.input + r.cacheRead + r.cacheWrite;
    }
  }
  if (total === 0) return null;
  return cacheRead / total;
}
