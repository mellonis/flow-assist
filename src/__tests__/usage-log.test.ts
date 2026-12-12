import { appendFileSync, mkdtempSync, readdirSync, statSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import type { UsageRow } from '../assistant/usage-ledger.js';
import { logUsageRow, usageRows } from '../assistant/usage-log.js';

function home(): string {
  return mkdtempSync(join(tmpdir(), 'usage-log-'));
}

function numbered(at: string): UsageRow {
  return { at, model: 'm', source: 'turn', sessionId: 's', rootSessionId: 's', input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
}

function shardOf(dir: string): string {
  const shard = readdirSync(dir).find((n) => n.startsWith('usage-'));
  if (!shard) throw new Error(`no shard in ${dir}`);
  return join(dir, shard);
}

describe('usage log', () => {
  it('two concurrent writers lose nothing', async () => {
    const dir = home();
    await Promise.all(Array.from({ length: 20 }, (_, i) => {
      const script = `const { logUsageRow } = await import('./src/assistant/usage-log.js'); logUsageRow(process.argv[1], ${JSON.stringify(numbered(`row-${i}`))});`;
      return Bun.$`bun -e ${script} ${dir}`.quiet();
    }));
    expect(usageRows([dir]).length).toBe(20);
  });

  it('reads several homes', () => {
    const a = home();
    const b = home();
    logUsageRow(a, numbered('a'));
    logUsageRow(b, numbered('b'));
    expect(usageRows([a, b]).length).toBe(2);
  });

  it('a half line at the shard tail is ignored', () => {
    const dir = home();
    logUsageRow(dir, numbered('a'));
    appendFileSync(shardOf(dir), `${JSON.stringify(numbered('b'))}\n`);
    const shard = shardOf(dir);
    truncateSync(shard, statSync(shard).size - 5);
    expect(usageRows([dir]).length).toBe(1);
  });
});
