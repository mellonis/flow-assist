// The runs ledger's lanes and the claims it keeps: a plugin's call is a lane of its own
// beside the person's, a schedule's and an event's, and a claim names the pipeline that
// was launched. Both records are additive — a key an older reader does not know is
// simply left where it stands.
import { expect, test } from 'bun:test';
import { appendRun, readDedupe, readRuns, recordDedupe, sourceKeyOf } from '../runs-ledger.ts';
import type { RunRow } from '../../server/protocol.ts';

test('a plugin source is its own lane, not an event lane', () => {
  expect(sourceKeyOf({ kind: 'plugin', plugin: 'repo' })).toBe('plugin:repo');
  // The event lane of the same plugin is another id, and the two ledgers never meet.
  expect(sourceKeyOf({ kind: 'event', plugin: 'repo', key: 'release' })).toBe('event:repo:release');

  const row: RunRow = { sourceKey: 'plugin:repo', dedupeKey: 'lane-claim-1', startedAt: new Date().toISOString(), deferrals: [] };
  appendRun(row, 10);
  expect(readRuns('plugin:repo').some((r) => r.dedupeKey === 'lane-claim-1')).toBe(true);
  expect(readRuns('event:repo:release')).toEqual([]);
});

test('a claim carries the pipeline name when the launch names one', () => {
  const at = new Date().toISOString();
  recordDedupe({ dedupeKey: 'claim-with-pipeline', sourceKey: 'plugin:repo', sessionId: 'sess-named', at, pipeline: 'release-notes' });
  recordDedupe({ dedupeKey: 'claim-without-pipeline', sourceKey: 'person', sessionId: 'sess-plain', at });

  const claims = readDedupe();
  expect(claims.find((r) => r.dedupeKey === 'claim-with-pipeline')?.pipeline).toBe('release-notes');
  // A claim whose launch named no pipeline carries no such key at all, and the record
  // reads as every other claim does.
  const plain = claims.find((r) => r.dedupeKey === 'claim-without-pipeline')!;
  expect(plain.sessionId).toBe('sess-plain');
  expect(Object.keys(plain)).not.toContain('pipeline');
});
