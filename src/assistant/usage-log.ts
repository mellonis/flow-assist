import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { UsageRow } from './usage-ledger.js';

// One shard per writing host, so two hosts on a shared home never share a file
// and two processes on one host share one `O_APPEND` file — a single `write`
// per row keeps that case lossless. Readers ask no locks.
export function usageShardName(host: string = hostname()): string {
  return `usage-${host.replace(/[^A-Za-z0-9._-]/g, '_')}.jsonl`;
}

export function logUsageRow(home: string, row: UsageRow): void {
  mkdirSync(home, { recursive: true });
  const fd = openSync(join(home, usageShardName()), 'a');
  try {
    writeSync(fd, `${JSON.stringify(row)}\n`);
  } finally {
    closeSync(fd);
  }
}

// Every row in every readable shard of the given homes. A home without shards
// reads as no rows. A line that does not parse is skipped whole.
export function usageRows(homes: string[]): UsageRow[] {
  const out: UsageRow[] = [];
  for (const home of homes) {
    let names: string[];
    try {
      names = readdirSync(home).filter((n) => n.startsWith('usage-') && n.endsWith('.jsonl'));
    } catch {
      continue;
    }
    for (const name of names) {
      let text: string;
      try {
        text = readFileSync(join(home, name), 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          out.push(JSON.parse(line) as UsageRow);
        } catch {
          continue;
        }
      }
    }
  }
  return out;
}
