// The daemon's load report (`src/server/load-report.ts`): what its loader kept and what it
// skipped, built from the boot facts the daemon hands over, and whether the daemon's own
// binary file was replaced under it. The names stay the loader's own — `loaded` exactly as
// given, the skips ordered by name so the report reads the same whatever order the loader
// met them in — and every skip reason passes the redaction choke at the builder, so a
// token-shaped string in one never reaches the wire. The binary hint is one boolean; no
// path of the daemon's own ever leaves with it.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSecretSet, setActiveSecrets } from '../../assistant/secrets.ts';
import { binaryChangedSince, buildLoadReport } from '../load-report.ts';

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

// The binary hint: `binaryChangedSince` compares the daemon's own executable file with the
// stamp taken at boot — true only when the file at that path is not the one the process
// started with. It answers a fact and never where the file is: no path is returned or
// recorded.

test('binaryChangedSince is false while the binary file stands and true once it is replaced', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-binary-')));
  try {
    const exec = path.join(dir, 'the-binary');
    fs.writeFileSync(exec, 'one');
    const mtimeMsAtStart = fs.statSync(exec).mtimeMs;

    expect(binaryChangedSince(mtimeMsAtStart, exec)).toBe(false);

    // A replacement that lands on the same path: fresh content, a fresh mtime.
    fs.writeFileSync(exec, 'two');
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(exec, later, later);
    expect(binaryChangedSince(mtimeMsAtStart, exec)).toBe(true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('binaryChangedSince is false when the boot stat found nothing', () => {
  expect(binaryChangedSince(null, '/a/binary/that/never/existed')).toBe(false);
});

test('binaryChangedSince is false when the file cannot be stat\'ed now', () => {
  const gone = (): never => { throw new Error('ENOENT'); };
  expect(binaryChangedSince(1_764_000_000_000, '/a/binary/that/is/gone', gone)).toBe(false);
});

test('buildLoadReport carries binaryChanged only while it holds', () => {
  const base = {
    startedAt: new Date('2026-12-05T09:00:00.000Z'),
    loaded: [],
    skipped: new Map<string, string>(),
  };
  expect(buildLoadReport({ ...base, binaryChanged: true }).binaryChanged).toBe(true);
  // An unchanged daemon — and one with no boot stamp to compare against — adds nothing.
  const unchanged = buildLoadReport({ ...base, binaryChanged: false });
  expect(unchanged.binaryChanged).toBeUndefined();
  expect('binaryChanged' in unchanged).toBe(false);
  const unstamped = buildLoadReport(base);
  expect('binaryChanged' in unstamped).toBe(false);
});
