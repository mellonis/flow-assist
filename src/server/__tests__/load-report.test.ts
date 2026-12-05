// The daemon's load report (`src/server/load-report.ts`): what its loader kept and what it
// skipped, built from the boot facts the daemon hands over. The names stay the loader's
// own — `loaded` exactly as given, the skips ordered by name so the report reads the same
// whatever order the loader met them in — and every skip reason passes the redaction
// choke at the builder, so a token-shaped string in one never reaches the wire.
import { afterEach, expect, test } from 'bun:test';
import { buildSecretSet, setActiveSecrets } from '../../assistant/secrets.ts';
import { buildLoadReport } from '../load-report.ts';

afterEach(() => { setActiveSecrets(null); });

test('buildLoadReport keeps loaded as given', () => {
  const report = buildLoadReport({
    startedAt: new Date('2026-12-05T09:00:00.000Z'),
    loaded: ['zeta', 'core', 'assistant'],
    skipped: new Map(),
  });
  expect(report.loaded).toEqual(['zeta', 'core', 'assistant']);
  expect(report.skipped).toEqual([]);
});

test('buildLoadReport orders the skips by name', () => {
  const report = buildLoadReport({
    startedAt: new Date('2026-12-05T09:00:00.000Z'),
    loaded: [],
    skipped: new Map([
      ['zeta', 'incompatible: built for host API 3'],
      ['alpha', 'not trusted'],
      ['miette', 'the entry is not a builder function'],
    ]),
  });
  expect(report.skipped).toEqual([
    { name: 'alpha', why: 'not trusted' },
    { name: 'miette', why: 'the entry is not a builder function' },
    { name: 'zeta', why: 'incompatible: built for host API 3' },
  ]);
});

test('buildLoadReport stamps startedAt from the value given, never the time of asking', () => {
  const boot = new Date('2021-01-02T03:04:05.000Z');
  const report = buildLoadReport({ startedAt: boot, loaded: [], skipped: new Map() });
  expect(report.startedAt).toBe('2021-01-02T03:04:05.000Z');
});

test('every skipped why runs through redactSecrets', () => {
  setActiveSecrets(buildSecretSet({}, { SK_TOKEN: 'sk-token-12345' }));
  const report = buildLoadReport({
    startedAt: new Date('2026-12-05T09:00:00.000Z'),
    loaded: [],
    skipped: new Map([['broken', 'load failed: the server refused sk-token-12345']]),
  });
  expect(report.skipped).toEqual([{ name: 'broken', why: 'load failed: the server refused ‹secret SK_TOKEN›' }]);
});
