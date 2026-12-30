// The person's schedule entries file and the daemon's per-entry state: the entries read
// back with their ids, the errors a file can carry, and the state round trip.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { configDir, hostStateDir } from '../../config/load.ts';
import { parseYaml } from '../yaml-lite.ts';
import {
  appendPersonEntry,
  entryIdOf,
  readScheduleFiles,
  readScheduleState,
  removePersonEntry,
  schedulesFilePath,
  writePersonEntries,
  writeScheduleState,
} from '../schedule-file.ts';
import type { ScheduleEntry } from '../schedule-file.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const file = (): string => schedulesFilePath();
const stateFile = (): string => path.join(hostStateDir(), 'pipelines', 'schedules-state.json');

const write = (text: string): void => {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), text);
};

const origin = (): { kind: 'person'; path: string } => ({ kind: 'person', path: file() });

afterEach(() => {
  try { fs.chmodSync(file(), 0o600); } catch { /* absent */ }
  try { fs.chmodSync(hostStateDir(), 0o700); } catch { /* absent */ }
  fs.rmSync(file(), { force: true });
  fs.rmSync(stateFile(), { force: true });
});

test('a person entry with a project carries it; one without has none', () => {
  write(
    '- pipeline: release-notes\n'
    + '  project: /tmp/work/repo\n'
    + '  cron: "0 9 * * *"\n'
    + '  enabled: true\n'
    + '- pipeline: nightly-check\n'
    + '  every: 1h\n',
  );
  const read = readScheduleFiles();
  expect(read.unreadable).toBe(false);
  expect(read.errors).toEqual([]);
  expect(read.entries.length).toBe(2);
  const [withProject, withoutProject] = read.entries;
  expect(withProject).toMatchObject({ pipeline: 'release-notes', project: '/tmp/work/repo', cron: '0 9 * * *', enabled: true, origin: origin() });
  expect(withProject!.id).toMatch(UUID);
  expect(withoutProject).toMatchObject({ pipeline: 'nightly-check', every: '1h', origin: origin() });
  expect('project' in withoutProject!).toBe(false);
});

test('an explicit id is kept; a duplicate or a bad one is an error line', () => {
  write(
    '- id: morning-digest\n'
    + '  pipeline: release-notes\n'
    + '  cron: "0 9 * * *"\n'
    + '- id: morning-digest\n'
    + '  pipeline: other\n'
    + '  every: 1h\n'
    + '- id: "bad id!"\n'
    + '  pipeline: third\n'
    + '  every: 2h\n',
  );
  const read = readScheduleFiles();
  expect(read.unreadable).toBe(false);
  expect(read.entries.map((e) => e.id)).toEqual(['morning-digest']);
  expect(read.entries[0]).toMatchObject({ pipeline: 'release-notes', cron: '0 9 * * *' });
  expect(read.errors.length).toBe(2);
  expect(read.errors.every((e) => e.path === file())).toBe(true);
  const [duplicate, bad] = read.errors;
  expect(duplicate!.message).toContain('line 4');
  expect(duplicate!.message).toContain('morning-digest');
  expect(bad!.message).toContain('line 7');
  expect(bad!.message).toContain('bad id!');
});

test('an entry with no id gets a uuid written once into the person file', () => {
  write('# my schedules\n- pipeline: nightly-check\n  every: 1h\n');
  const first = readScheduleFiles();
  expect(first.unreadable).toBe(false);
  expect(first.errors).toEqual([]);
  expect(first.entries.length).toBe(1);
  const id = first.entries[0]!.id;
  expect(id).toMatch(UUID);
  expect(first.entries[0]).toMatchObject({ pipeline: 'nightly-check', every: '1h', origin: origin() });

  const text = fs.readFileSync(file(), 'utf8');
  expect(text).toContain(`id: ${id}`);
  expect(text).toContain('# my schedules');
  expect(fs.statSync(file()).mode & 0o777).toBe(0o600);

  const second = readScheduleFiles();
  expect(second.entries[0]!.id).toBe(id);
  expect(fs.readFileSync(file(), 'utf8')).toBe(text);
});

test('two entries without ids get two different uuids', () => {
  write('- pipeline: first\n  every: 1h\n- pipeline: second\n  every: 2h\n');
  const read = readScheduleFiles();
  expect(read.errors).toEqual([]);
  expect(read.entries.length).toBe(2);
  const [a, b] = read.entries.map((e) => e.id);
  expect(a).toMatch(UUID);
  expect(b).toMatch(UUID);
  expect(a).not.toBe(b);
  expect(readScheduleFiles().entries.map((e) => e.id)).toEqual([a, b]);
});

test('an entry with no id keeps a hash id across reads when the file cannot be written, and loses it when the line changes', () => {
  const dir = hostStateDir();
  const mode = fs.statSync(dir).mode & 0o777;
  const text = '- pipeline: nightly-check\n  every: 1h\n';
  write(text);
  fs.chmodSync(dir, 0o500);
  try {
    const first = readScheduleFiles();
    expect(first.unreadable).toBe(false);
    expect(first.entries.length).toBe(1);
    const id = first.entries[0]!.id;
    expect(id).not.toMatch(UUID);
    expect(id.length).toBeGreaterThan(4);
    const again = readScheduleFiles();
    expect(again.entries[0]!.id).toBe(id);
    expect(fs.readFileSync(file(), 'utf8')).toBe(text);

    fs.chmodSync(dir, mode);
    write('- pipeline: nightly-check\n  every: 2h\n');
    fs.chmodSync(dir, 0o500);
    const changed = readScheduleFiles();
    expect(changed.entries[0]!.id).not.toBe(id);
  } finally {
    fs.chmodSync(dir, mode);
  }
});

test('two kinds on one entry are a refusal', () => {
  write(
    '- pipeline: release-notes\n'
    + '  cron: "0 9 * * *"\n'
    + '  every: 1h\n'
    + '- pipeline: quiet\n'
    + '  every: 1h\n',
  );
  const read = readScheduleFiles();
  expect(read.unreadable).toBe(false);
  expect(read.entries.map((e) => e.pipeline)).toEqual(['quiet']);
  expect(read.errors.length).toBe(1);
  expect(read.errors[0]!.message).toContain('line 3');
  expect(read.errors[0]!.message).toContain('release-notes');
  expect(read.errors[0]!.message).toContain('cron');
  expect(read.errors[0]!.message).toContain('every');
});

test('an entry with no kind is an error line naming the entry', () => {
  write('- pipeline: quiet\n  timezone: UTC\n');
  const read = readScheduleFiles();
  expect(read.entries).toEqual([]);
  expect(read.errors.length).toBe(1);
  expect(read.errors[0]!.message).toContain('line 1');
  expect(read.errors[0]!.message).toContain('quiet');
});

test('an unreadable file is not an empty one', () => {
  // Nothing written yet: an empty list, not a failure.
  expect(readScheduleFiles()).toEqual({ entries: [], errors: [], unreadable: false });

  write('- pipeline: [unterminated\n');
  const broken = readScheduleFiles();
  expect(broken.unreadable).toBe(true);
  expect(broken.entries).toEqual([]);
  expect(broken.errors.length).toBe(1);
  expect(broken.errors[0]!.path).toBe(file());
  expect(broken.errors[0]!.message).toContain('line 1');

  write('- pipeline: nightly-check\n  every: 1h\n');
  fs.chmodSync(file(), 0o000);
  try {
    const denied = readScheduleFiles();
    expect(denied.unreadable).toBe(true);
    expect(denied.entries).toEqual([]);
  } finally {
    fs.chmodSync(file(), 0o600);
  }
});

test('state round-trips nextAt, anchorAt and spent', () => {
  expect(readScheduleState()).toEqual({ states: {}, unreadable: false });
  const next = {
    'morning-digest': { nextAt: '2024-06-01T06:00:00.000Z', anchorAt: '2024-05-01T00:00:00.000Z', spent: true },
    'once-only': { nextAt: null },
    'every-hour': { nextAt: '2024-06-01T07:00:00.000Z', anchorAt: '2024-06-01T05:30:00.000Z' },
  };
  writeScheduleState(next);
  expect(readScheduleState()).toEqual({ states: next, unreadable: false });
  expect(fs.statSync(stateFile()).mode & 0o777).toBe(0o600);

  fs.writeFileSync(stateFile(), 'not json');
  expect(readScheduleState()).toEqual({ states: {}, unreadable: true });
  fs.writeFileSync(stateFile(), JSON.stringify({ a: { nextAt: 12 } }));
  expect(readScheduleState()).toEqual({ states: {}, unreadable: true });
});

test('the state file is under the host state dir, not the project', () => {
  writeScheduleState({ a: { nextAt: null } });
  expect(fs.existsSync(stateFile())).toBe(true);
  expect(path.relative(process.cwd(), stateFile()).startsWith('..')).toBe(true);
  expect(stateFile().startsWith(process.cwd() + path.sep)).toBe(false);
  expect(schedulesFilePath()).toBe(path.join(hostStateDir(), 'schedules.yaml'));
  expect(schedulesFilePath().startsWith(configDir() + path.sep)).toBe(false);
  expect(hostStateDir().startsWith(process.cwd() + path.sep)).toBe(false);
});

test('writePersonEntries round-trips every field of an entry', () => {
  const entries: ScheduleEntry[] = [
    {
      id: 'morning-digest',
      pipeline: 'release-notes',
      project: '/tmp/work/repo',
      timezone: 'Europe/Moscow',
      cron: '*/5 * * * *',
      args: { version: '$latest', channel: 'beta', 'n': '1' },
      catchUp: 'once',
      enabled: true,
      origin: origin(),
    },
    { id: 'nightly', pipeline: 'nightly-check', every: '1h', origin: origin() },
    { id: 'once', pipeline: 'release-notes', at: '2024-06-01T09:03:00+03:00', dryRun: true, enabled: false, origin: origin() },
  ];
  writePersonEntries(entries);
  expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
  expect(parseYaml(fs.readFileSync(file(), 'utf8')).ok).toBe(true);
  const read = readScheduleFiles();
  expect(read.unreadable).toBe(false);
  expect(read.errors).toEqual([]);
  expect(read.entries).toEqual(entries.map((e) => (e.enabled === false ? { ...e, off: 'file' as const } : e)));
});

test('append adds an entry and remove takes one away, refusing an unknown id', () => {
  writePersonEntries([{ id: 'a', pipeline: 'p', every: '1h', origin: origin() }]);
  appendPersonEntry({ id: 'b', pipeline: 'p', every: '2h', origin: origin() });
  expect(readScheduleFiles().entries.map((e) => [e.id, e.every])).toEqual([['a', '1h'], ['b', '2h']]);
  expect(() => appendPersonEntry({ id: 'b', pipeline: 'p', every: '3h', origin: origin() })).toThrow(/b/);
  expect(removePersonEntry('a')).toEqual({ ok: true });
  expect(readScheduleFiles().entries.map((e) => e.id)).toEqual(['b']);
  const refused = removePersonEntry('nope');
  expect('refused' in refused ? refused.refused : '').toContain('nope');
});

test('entryIdOf answers the explicit id, the uuid in the file, and a hash for an entry the file does not hold', () => {
  write('- pipeline: release-notes\n  cron: "0 9 * * *"\n');
  const inFile = entryIdOf({ pipeline: 'release-notes', cron: '0 9 * * *' }, file());
  expect(inFile).toMatch(UUID);
  expect(entryIdOf({ pipeline: 'release-notes', cron: '0 9 * * *' }, file())).toBe(inFile);

  const away = entryIdOf({ pipeline: 'other', every: '1h' }, file());
  expect(away).not.toMatch(UUID);
  expect(entryIdOf({ pipeline: 'other', every: '1h' }, file())).toBe(away);
  expect(entryIdOf({ pipeline: 'other', every: '2h' }, file())).not.toBe(away);

  expect(entryIdOf({ id: 'chosen', pipeline: 'other', every: '1h' }, file())).toBe('chosen');
});
