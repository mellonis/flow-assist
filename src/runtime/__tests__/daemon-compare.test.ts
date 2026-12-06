// The client's compare (`../daemon-compare.ts`): the daemon's load report against what
// the disk offers — the words the `:plugins` rows, the attach note and the binary hint
// say. Pure: a report in, the verdicts out. The rules it pins:
//   - a plugin the daemon loaded is silence (the panel keeps its own row);
//   - a plugin it skipped names the loader's own reason, one neither list names says the
//     daemon predates it (with the daemon's start, in the person's local time);
//   - a daemon on the wire that reports nothing — an old one — is silence everywhere;
//   - the expected set is the working entries: the incompatible, broken and untrusted
//     names keep their own rows and are never counted as the daemon's to load.
import { expect, test } from 'bun:test';
import { binaryNote, daemonNote, daemonRow, expectedPlugins, staleNames, type ExpectedPlugin } from '../daemon-compare';

// A report of one boot: `startedAt` fixed, the lists as the test names them.
const report = (over: Partial<{ startedAt: string; binaryChanged: boolean; loaded: string[]; skipped: Array<{ name: string; why: string }> }> = {}) => ({
  startedAt: '2026-12-05T11:43:00.000Z',
  loaded: [] as string[],
  skipped: [] as Array<{ name: string; why: string }>,
  ...over,
});
// The row's `<HH:MM>`: the daemon's start in the person's own time, as the texts show it.
const started = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const expected: ExpectedPlugin[] = [{ name: 'slothp', brainOnly: true }, { name: 'good', brainOnly: false }];

test('a skipped brain-only plugin names the reason in the loader\'s own words', () => {
  const r = report({ skipped: [{ name: 'slothp', why: 'incompatible: built for host API 3' }] });
  expect(daemonRow('slothp', expected[0], r)).toEqual({
    text: 'daemon-only (brain) — the daemon has NOT loaded it (skipped: incompatible: built for host API 3)',
    tone: 'error',
  });
  // A two-half plugin's row names the same absence, the subject spelled out.
  expect(daemonRow('good', expected[1], report({ skipped: [{ name: 'good', why: 'needs BROKEN_TOKEN first' }] }))).toEqual({
    text: 'the daemon: NOT loaded (skipped: needs BROKEN_TOKEN first)',
    tone: 'error',
  });
});

test('a predating plugin names the time the daemon started, in the person\'s own time', () => {
  const r = report();
  expect(daemonRow('slothp', expected[0], r)).toEqual({
    text: `daemon-only (brain) — the daemon predates it (started ${started(r.startedAt)})`,
    tone: 'warn',
  });
  expect(daemonRow('good', expected[1], r)).toEqual({
    text: `the daemon: predates it (started ${started(r.startedAt)})`,
    tone: 'warn',
  });
});

test('a plugin the daemon has loaded is silence — the panel keeps its own row', () => {
  const r = report({ loaded: ['slothp', 'good'] });
  expect(daemonRow('slothp', expected[0], r)).toBeNull();
  expect(daemonRow('good', expected[1], r)).toBeNull();
});

test('an old daemon — no report — says nothing, wherever it is asked (Review Focus 1)', () => {
  for (const e of expected) expect(daemonRow(e.name, e, undefined)).toBeNull();
  expect(daemonNote(expected, undefined)).toBeNull();
  expect(binaryNote(undefined)).toBeNull();
});

test('a name the rows keep their own state for is silence (no expected plugin)', () => {
  expect(daemonRow('slothp', undefined, report({ skipped: [{ name: 'slothp', why: 'incompatible: built for host API 3' }] }))).toBeNull();
});

test('expectedPlugins leaves out the incompatible, the broken and the untrusted names', () => {
  expect(expectedPlugins(
    [
      { name: 'good', brainOnly: false },
      { name: 'oldapi', incompatible: 'incompatible: built for host API 3' },
      { name: 'gone', broken: true },
      { name: 'stranger' },
      { name: 'slothp', brainOnly: true },
    ],
    ['stranger'],
  )).toEqual([{ name: 'good', brainOnly: false }, { name: 'slothp', brainOnly: true }]);
});

test('staleNames names a plugin the daemon holds which the disk no longer offers', () => {
  const r = report({ loaded: ['good', 'takenaway'] });
  expect(staleNames(expected, r)).toEqual(['takenaway']);
  // What the daemon refused is not "held" — a running conversation has no tools of it.
  expect(staleNames(expected, report({ skipped: [{ name: 'takenaway', why: 'needs BROKEN_TOKEN first' }] }))).toEqual([]);
});

test('daemonNote is silent when all matches, and names what the daemon has not loaded', () => {
  expect(daemonNote(expected, report({ loaded: ['slothp', 'good'] }))).toBeNull();
  const r = report({ loaded: ['good'], skipped: [{ name: 'slothp', why: 'incompatible: built for host API 3' }] });
  expect(daemonNote(expected, r)).toBe(
    `the daemon started ${started(r.startedAt)} — it has not loaded 1 plugin: slothp — to pick them up ask the person to run \`serve --restart\` — a restart ends the work the daemon holds`,
  );
  // Skipped or simply absent — both are "not loaded"; the names are said by name.
  const two = report({ loaded: [] as string[] });
  expect(daemonNote(expected, two)).toBe(
    `the daemon started ${started(two.startedAt)} — it has not loaded 2 plugins: good, slothp — to pick them up ask the person to run \`serve --restart\` — a restart ends the work the daemon holds`,
  );
});

test('binaryNote stays silent until the daemon\'s own file has changed', () => {
  expect(binaryNote(report())).toBeNull();
  expect(binaryNote(report({ binaryChanged: true }))).toBe(
    "the daemon's own file has changed since it started — to pick up what is on disk now, ask the person to run `serve --restart` — a restart ends the work the daemon holds",
  );
});
