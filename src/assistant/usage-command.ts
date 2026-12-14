// The `/usage` body's words, one home for every caller of them: the chat's own command
// (src/plugins/assistant.ts `case 'usage'`, through `Conversation.usageBlock`) and the
// daemon's `usage` verb — the face's door, where the usage home lies because that is the
// machine the records are on. The report's tables are the report module's own shapes
// (src/assistant/usage-report.ts); the sentences below are the body's own, and the body is
// assembled HERE in one piece — the live line over the three tables, or the day × model
// block alone — so a face draws exactly what the chat draws. Counts only, never prompt
// text (usage-ledger.ts's law).
import { hitRate, type UsageRow } from './usage-ledger.js';
import { exportBlock, tablesBlock, type UsageView } from './usage-report.js';

// What the words after `/usage` ask for: `export` is the day × model block alone (`all`
// widens the rows to every home under the sessions root) and `days:N` / `since:DATE` cut
// the rows at a wall clock — `days` back from now, `since` from the date's own midnight
// (UTC). A word that asks for nothing known changes nothing.
export interface UsageArgs {
  export: boolean;
  all: boolean;
  cutoff: string | null;
}

export function usageArgs(arg: string): UsageArgs {
  const words = arg.trim().split(/\s+/).filter(Boolean);
  let cutoff: string | null = null;
  for (const w of words) {
    const d = w.match(/^days:(\d+)$/);
    const s = w.match(/^since:(\d{4}-\d{2}-\d{2})$/);
    if (d) cutoff = new Date(Date.now() - Number(d[1]) * 86400_000).toISOString();
    else if (s) cutoff = new Date(`${s[1]}T00:00:00Z`).toISOString();
  }
  return { export: words.includes('export'), all: words.includes('all'), cutoff };
}

// No usage home is known for this session yet: the body has nowhere to read its rows from.
export const usageNoHome = 'no usage home known yet';

// What this session has spent beside the cache's and the context's readings: the line
// over the tables. A session the provider reported nothing for says so, and a rate with
// no denominator says `no cache reported` — never a zero. `mine` is this session's own
// rows: the rate divides over the rows that carry numbers.
export function usageLiveLine(
  spent: { promptTokens: number; completionTokens: number } | null | undefined,
  rate: number | null,
  used: number,
): string {
  const live = spent
    ? `this session: ${spent.promptTokens} prompt + ${spent.completionTokens} completion tokens`
    : 'this session: no tokens reported yet';
  return `${live}; cache hit rate ${rate === null ? 'no cache reported' : `${Math.round(rate * 100)}%`}; context ${used} used`;
}

// The body in the one text both doors carry: `export` is the day × model block alone (the
// chat copies it), else the live line over the report's three tables — the note the chat
// draws.
export function usageBody(o: {
  view: UsageView;
  args: UsageArgs;
  spent: { promptTokens: number; completionTokens: number } | null | undefined;
  mine: UsageRow[];
  used: number;
}): string {
  return o.args.export
    ? exportBlock(o.view)
    : [usageLiveLine(o.spent, hitRate(o.mine), o.used), tablesBlock(o.view)].join('\n\n');
}

// The `usage` reply's content: the body as the LINES the chat's `/usage` draws (`lines`)
// and whole (`value`, the local client's own read) — one assembly, two shapings, so a
// face's rows are the chat's note line for line.
export function usageReply(text: string): { lines: string[]; value: string } {
  return { lines: text.split('\n'), value: text };
}
