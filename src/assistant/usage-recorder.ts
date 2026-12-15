// One row per model call, wherever the call's usage arrives: a turn round, an
// aside, a compaction or a plugin's nested run. Producers call `recordUsage` at
// the receipt of one call's usage — the numbers as the wire sent them — and the
// row lands in the usage log of the project home the conversation already knows.
// A call whose provider reported no usage gets a `noUsage` row: never zeros.

import type { TokenUsage } from './agent.js';
import { noUsageRow, usageSplitOf, type UsageRowBase } from './usage-ledger.js';
import { logUsageRow } from './usage-log.js';

export type UsageRadius = { home: string; sessionId: string; rootSessionId: string; source: UsageRowBase['source'] };

// Takes the wire's numbers as sent, cache figures and all, and splits them into the
// ledger's disjoint buckets (usage-ledger.ts) — a figure the wire omitted stays
// unreported in the row. `u` undefined — the provider reported nothing — records
// that fact instead.
export function recordUsage(radius: UsageRadius, at: string, model: string | null, u: TokenUsage | undefined): void {
  const base = { at, model, source: radius.source, sessionId: radius.sessionId, rootSessionId: radius.rootSessionId };
  const row = u ? usageSplitOf(u, base) : noUsageRow(base);
  logUsageRow(radius.home, row);
}
