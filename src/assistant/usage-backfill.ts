// The one-time session backfill: a session journal's `end` rows hold the turn's
// coarse total (`tokens`) but the ledger learned per-round splits only from the
// moment its recorder shipped. For a session the log has no rows for, every
// `end` row becomes one coarse `{ at, model: null, source: 'turn', … }` row —
// never a detailed split, never a `noUsage` row. A processed session is marked
// in `<home>/.usage-backfilled` (one line per session id) and never read twice.

import { appendFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJournal } from './journal.js';
import { logUsageRow, usageRows } from './usage-log.js';
import type { UsageRow } from './usage-ledger.js';

const MARKER = '.usage-backfilled';

function doneSet(home: string): Set<string> {
  try {
    return new Set(readFileSync(join(home, MARKER), 'utf8').split('\n').filter(Boolean));
  } catch {
    return new Set();
  }
}

function markDone(home: string, sessionId: string): void {
  mkdirSync(home, { recursive: true });
  appendFileSync(join(home, MARKER), `${sessionId}\n`, 'utf8');
}

// A session's id is the journal file's name without its extension(s):
// `<id>.log.jsonl` in the sessions directory.
const sessionIdOf = (sessionFile: string): string => sessionFile.replace(/\.log\.jsonl$|\.jsonl$/, '');

// Reads the session's `end` rows and writes one coarse row each, then marks the
// session done. Runs at most once per session: the marker set, and a session the
// log already holds rows for, each stop it whole. An `end` row with no `tokens`
// is skipped — the absence of a number is never a zero row.
export function backfillSession(home: string, sessionDir: string, sessionFile: string): void {
  const sessionId = sessionIdOf(sessionFile);
  if (doneSet(home).has(sessionId)) return;
  const journal = readJournal(join(sessionDir, sessionFile));
  if (!journal) return;
  const rows: UsageRow[] = [];
  for (const ev of journal) {
    if (ev.t !== 'end' || typeof ev.tokens !== 'number') continue;
    rows.push({
      at: typeof ev.at === 'string' ? ev.at : new Date().toISOString(),
      model: null,
      source: 'turn',
      sessionId,
      rootSessionId: sessionId,
      coarse: ev.tokens,
    });
  }
  if (rows.length) for (const r of rows) logUsageRow(home, r);
  markDone(home, sessionId);
}

// The lazy sweep, run once before the first `/usage` report over a home: every
// session journal `sessionDir` holds and the log has no rows for, backfilled.
// No background timer, no sweeper outside this call.
export function backfillHome(home: string, sessionDir: string): void {
  let names: string[];
  try {
    names = readdirSync(sessionDir).filter((n) => n.endsWith('.log.jsonl') || n.endsWith('.jsonl'));
  } catch {
    return;
  }
  const done = doneSet(home);
  const logged = new Set(usageRows([home]).map((r) => r.sessionId));
  for (const name of names) {
    const sessionId = sessionIdOf(name);
    if (done.has(sessionId) || logged.has(sessionId)) continue;
    backfillSession(home, sessionDir, name);
  }
}
