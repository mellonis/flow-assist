// The usage ledger: one row per model call, the wire's token numbers split
// into disjoint buckets, plus the cache hit rate over a set of rows.
//
// The one counting standard, everywhere the numbers are shown:
//   prompt   — everything a call sent, the cache figures INSIDE it (Anthropic:
//              input_tokens + cache_creation_input_tokens + cache_read_input_tokens,
//              as `usageOf` computes it; an OpenAI-compatible server's prompt_tokens,
//              which counts the cached share on its own wire). So per row and per
//              bucket: prompt = input + cacheRead + cacheWrite, and
//              prompt − cacheRead − cacheWrite is the uncached input — never negative.
//   hit rate — cacheRead ÷ prompt as a ratio of SUMS, over the calls whose provider
//              reported cache figures.

export type UsageRowBase = { at: string; model: string | null; source: 'turn' | 'btw' | 'compact' | 'plugin' | 'task' | 'subagent'; sessionId: string; rootSessionId: string };
export type UsageRow = UsageRowBase & (UsageSplit | { noUsage: true } | { coarse: number });

// What a call spent in disjoint buckets. `cacheRead`/`cacheWrite` ride only when the
// wire reported them — a figure the provider never gave is absent here too and is
// never counted as a zero; `input` is the prompt less the cache figures that WERE
// reported. The billed prompt total is input + cacheRead + cacheWrite.
export type UsageSplit = { input: number; output: number; cacheRead?: number; cacheWrite?: number };

// Splits the wire numbers into disjoint buckets: promptTokens is everything sent —
// both cache figures are already counted inside it — so they are subtracted out and
// the remainder clamps at 0 (a provider whose own fields overlap inconsistently
// leaves the buckets disjoint and the identity above intact). The caller passes
// nothing beside the wire's own report.
export function splitNumbersOf(u: { promptTokens: number; completionTokens: number; cachedTokens?: number; cacheWriteTokens?: number }): UsageSplit {
  const cacheRead = u.cachedTokens;
  const cacheWrite = u.cacheWriteTokens;
  const input = Math.max(0, u.promptTokens - (cacheRead ?? 0) - (cacheWrite ?? 0));
  return {
    input,
    output: u.completionTokens,
    ...(typeof cacheRead === 'number' ? { cacheRead } : {}),
    ...(typeof cacheWrite === 'number' ? { cacheWrite } : {}),
  };
}

export function usageSplitOf(u: { promptTokens: number; completionTokens: number; cachedTokens?: number; cacheWriteTokens?: number }, o: UsageRowBase): UsageRow {
  return { ...o, ...splitNumbersOf(u) };
}

// The sum of a family of splits (a turn's rounds): a cache figure rides the sum only
// where some part reported it — a sum of silence is silence, never a zero.
export function sumSplits(splits: UsageSplit[]): UsageSplit | null {
  let sum: UsageSplit | null = null;
  for (const s of splits) {
    const prev: UsageSplit = sum ?? { input: 0, output: 0 };
    sum = {
      input: prev.input + s.input,
      output: prev.output + s.output,
      ...(prev.cacheRead !== undefined || s.cacheRead !== undefined ? { cacheRead: (prev.cacheRead ?? 0) + (s.cacheRead ?? 0) } : {}),
      ...(prev.cacheWrite !== undefined || s.cacheWrite !== undefined ? { cacheWrite: (prev.cacheWrite ?? 0) + (s.cacheWrite ?? 0) } : {}),
    };
  }
  return sum;
}

// A row for a call that reported no usage at all: kept apart from a
// zero-usage row so "not reported" and "zero" never mix.
export function noUsageRow(o: UsageRowBase): UsageRow {
  return { ...o, noUsage: true };
}

// The share of the prompt that came from the cache: ΣcacheRead / Σ(input +
// cacheRead + cacheWrite) over the rows that carry cache figures — a ratio of
// sums over what was SENT, so a big call weighs what it weighed. A provider that
// reported no cache figures has no say in the rate on either side. Null when no
// row carries them (`no cache reported`), never a zero.
export function hitRate(rows: UsageRow[]): number | null {
  let cacheRead = 0;
  let total = 0;
  for (const r of rows) {
    if ('input' in r && (typeof r.cacheRead === 'number' || typeof r.cacheWrite === 'number')) {
      cacheRead += r.cacheRead ?? 0;
      total += r.input + (r.cacheRead ?? 0) + (r.cacheWrite ?? 0);
    }
  }
  if (total === 0) return null;
  return cacheRead / total;
}
