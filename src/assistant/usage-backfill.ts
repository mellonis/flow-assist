// The one-time session backfill: a session journal's `end` rows hold the turn's
// coarse total (`tokens`); the ledger records per-round splits only where its
// recorder runs. For a session the log has no rows for, every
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

// A session's id is the journal file's name without its extension: `<id>.log.jsonl`
// in the sessions directory (the convention `sessions.ts` writes).
const sessionIdOf = (sessionFile: string): string => sessionFile.replace(/\.log\.jsonl$/, '');

// Reads the session's `end` rows and writes one coarse row each, then marks the
// session done. Runs at most once per session: a marked one, and a session the
// log already holds rows for, each stop it whole. An `end` row with no `tokens`
// is skipped — the absence of a number is never a zero row.
export function backfillSession(home: string, sessionDir: string, sessionFile: string): void {
  const sessionId = sessionIdOf(sessionFile);
  if (doneSet(home).has(sessionId)) return;
  if (usageRows([home]).some((r) => r.sessionId === sessionId)) return;
  const journal = readJournal(join(sessionDir, sessionFile));
  if (!journal) return;
  const rows: UsageRow[] = [];
  for (const ev of journal) {
    if (ev.t !== 'end' || typeof ev.tokens !== 'number' || typeof ev.at !== 'string') continue;
    rows.push({ at: ev.at, model: null, source: 'turn', sessionId, rootSessionId: sessionId, coarse: ev.tokens });
  }
  for (const r of rows) logUsageRow(home, r);
  markDone(home, sessionId);
}

// The lazy sweep, run once before the first `/usage` report over a home: every
// session journal `sessionDir` holds and the log has no rows for, backfilled.
// No background timer, no sweeper outside this call.
export function backfillHome(home: string, sessionDir: string): void {
  let names: string[];
  try {
    names = readdirSync(sessionDir).filter((n) => n.endsWith('.log.jsonl'));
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

// Every home under the sessions root, MAX_DEPTH down. A `.sub` belongs to one
// session and is never a tree to walk into.
const MAX_DEPTH = 64;
const SUB_DIR = /^([0-9T-]{19}-[0-9a-f]{4})\.sub$/;

export function usageHomes(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: import('node:fs').Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    out.push(dir);
    if (depth >= MAX_DEPTH) return;
    for (const e of entries) if (e.isDirectory() && !SUB_DIR.test(e.name)) walk(join(dir, e.name), depth + 1);
  };
  walk(root, 0);
  return out;
}

// The lazy sweep, once per home (the marker says so). No timer, no sweeper.
export function backfillAll(root: string): void {
  for (const home of usageHomes(root)) backfillHome(home, root);
}
