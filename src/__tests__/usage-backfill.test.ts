// src/__tests__/usage-backfill.test.ts
// The one-time backfill (usage-backfill.ts) unit-tested over a real session file
// read back through the usage log: old `end` rows become one coarse row each,
// never a second time, and an `end` row without `tokens` writes nothing at all.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'bun:test';
import { backfillSession, usageHomes } from '../assistant/usage-backfill.js';
import { usageRows } from '../assistant/usage-log.js';

function rig(): { home: string; sessionDir: string; sessionFile: string } {
  const root = mkdtempSync(join(tmpdir(), 'usage-backfill-'));
  const home = join(root, 'home');
  const sessionDir = join(root, 'sessions');
  mkdirSync(home, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  return { home, sessionDir, sessionFile: 'sess-1.log.jsonl' };
}

function writeSession(sessionDir: string, file: string, lines: object[]): void {
  writeFileSync(join(sessionDir, file), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
}

describe('usage backfill', () => {
  it('test_backfill_reports_coarse_honestly', () => {
    const { home, sessionDir, sessionFile } = rig();
    writeSession(sessionDir, sessionFile, [
      { t: 'end', ms: 300, at: '2026-12-12T10:00:00.000Z', tokens: 100 },
      { t: 'end', ms: 400, at: '2026-12-12T11:00:00.000Z', tokens: 50 },
    ]);
    backfillSession(home, sessionDir, sessionFile);
    const rows = usageRows([home]);
    const coarse = rows.filter((r) => 'coarse' in r);
    expect(coarse.length).toBe(2);
    expect(coarse.reduce((s: number, r) => s + (r as { coarse: number }).coarse, 0)).toBe(150);
    for (const r of coarse) expect(r.model).toBeNull();
  });

  it('test_backfill_runs_once_per_session', () => {
    const { home, sessionDir, sessionFile } = rig();
    writeSession(sessionDir, sessionFile, [{ t: 'end', ms: 300, at: '2026-12-12T10:00:00.000Z', tokens: 100 }, { t: 'row', role: 'note', text: 'mid' }, { t: 'end', ms: 400, at: '2026-12-12T11:00:00.000Z', tokens: 50 }]);
    backfillSession(home, sessionDir, sessionFile);
    const first = usageRows([home]).length;
    backfillSession(home, sessionDir, sessionFile);
    expect(usageRows([home]).length).toBe(first);
  });

  it('an end row without tokens writes nothing — absence, never a zero coarse row', () => {
    const { home, sessionDir, sessionFile } = rig();
    writeSession(sessionDir, sessionFile, [
      { t: 'end', ms: 300, at: '2026-12-12T10:00:00.000Z' },
      { t: 'end', ms: 300, at: '2026-12-12T10:00:00.000Z', tokens: 0 },
    ]);
    backfillSession(home, sessionDir, sessionFile);
    const rows = usageRows([home]);
    // Only the row that reported a number is written — 0 is a number, absence is not.
    expect(rows.length).toBe(1);
    expect(rows[0]).toHaveProperty('coarse', 0);
  });
});

  it('usageHomes walks every project mirror and never a .sub', () => {
    const root = mkdtempSync(join(tmpdir(), 'usage-homes-'));
    mkdirSync(join(root, 'Users', 'me', 'app'), { recursive: true });
    mkdirSync(join(root, 'Users', 'me', 'app', '2026-12-12T10-00-00-0000.sub'), { recursive: true });
    mkdirSync(join(root, 'Users', 'me', 'app', 'deep'), { recursive: true });
    const homes = usageHomes(root);
    expect(homes).toContain(root);
    expect(homes).toContain(join(root, 'Users', 'me', 'app'));
    expect(homes).toContain(join(root, 'Users', 'me', 'app', 'deep'));
    expect(homes.some((h) => h.endsWith('.sub'))).toBe(false);
  });
