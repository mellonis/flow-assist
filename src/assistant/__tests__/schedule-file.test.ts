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

test('state round-trips nextAt, anchorAt, spent and pausedAt', () => {
  expect(readScheduleState()).toEqual({ states: {}, unreadable: false });
  const next = {
    'morning-digest': { nextAt: '2024-06-01T06:00:00.000Z', anchorAt: '2024-05-01T00:00:00.000Z', spent: true },
    'once-only': { nextAt: null },
    'every-hour': { nextAt: '2024-06-01T07:00:00.000Z', anchorAt: '2024-06-01T05:30:00.000Z', pausedAt: '2024-06-01T06:30:00.000Z' },
  };
  writeScheduleState(next);
  expect(readScheduleState()).toEqual({ states: next, unreadable: false });
  expect(fs.statSync(stateFile()).mode & 0o777).toBe(0o600);

  fs.writeFileSync(stateFile(), 'not json');
  expect(readScheduleState()).toEqual({ states: {}, unreadable: true });
  fs.writeFileSync(stateFile(), JSON.stringify({ a: { nextAt: 12 } }));
  expect(readScheduleState()).toEqual({ states: {}, unreadable: true });
  fs.writeFileSync(stateFile(), JSON.stringify({ a: { nextAt: null, pausedAt: 12 } }));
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

test('a flow-mapped entry keeps its hash id and the file is not broken by an insertion', () => {
  const text = '- {pipeline: flow-one, every: 1h}\n- pipeline: plain\n  every: 2h\n';
  write(text);
  const read = readScheduleFiles();
  expect(read.unreadable).toBe(false);
  expect(read.errors).toEqual([]);
  expect(read.entries.map((e) => e.pipeline)).toEqual(['flow-one', 'plain']);
  const flow = read.entries[0]!;
  expect(flow.id).not.toMatch(UUID);
  expect(flow.every).toBe('1h');
  const plainId = read.entries[1]!.id;
  expect(plainId).toMatch(UUID);
  const after = fs.readFileSync(file(), 'utf8');
  expect(parseYaml(after).ok).toBe(true);
  expect(after).toContain(`id: ${plainId}`);
  const again = readScheduleFiles();
  expect(again.unreadable).toBe(false);
  expect(again.entries.map((e) => e.id)).toEqual([flow.id, plainId]);
});

test('a dash-alone entry takes its id on a line of its own and the file still parses', () => {
  write('-\n  pipeline: alone\n  every: 1h\n- pipeline: next\n  every: 2h\n');
  const read = readScheduleFiles();
  expect(read.unreadable).toBe(false);
  expect(read.errors).toEqual([]);
  expect(read.entries.map((e) => e.pipeline)).toEqual(['alone', 'next']);
  const id = read.entries[0]!.id;
  expect(id).toMatch(UUID);
  const text = fs.readFileSync(file(), 'utf8');
  expect(text).toContain(`  id: ${id}`);
  expect(parseYaml(text).ok).toBe(true);
  const again = readScheduleFiles();
  expect(again.errors).toEqual([]);
  expect(again.entries.map((e) => e.id)).toEqual([id, read.entries[1]!.id]);
});

test('a wide gap after the dash keeps the keys in one column when the id is written', () => {
  write('-   pipeline: wide\n    every: 1h\n');
  const read = readScheduleFiles();
  expect(read.unreadable).toBe(false);
  expect(read.errors).toEqual([]);
  expect(read.entries[0]!.id).toMatch(UUID);
  const text = fs.readFileSync(file(), 'utf8');
  expect(parseYaml(text).ok).toBe(true);
  expect(text).toContain(`-   id: ${read.entries[0]!.id}`);
  expect(readScheduleFiles().entries[0]!.id).toBe(read.entries[0]!.id);
});

test('append and remove splice the file, keeping comments, unknown keys and faulty entries', () => {
  write(
    '# my schedules\n'
    + '- id: a\n'
    + '  pipeline: p\n'
    + '  every: 1h\n'
    + '  note: keep me\n'
    + '\n'
    + '# one that is wrong\n'
    + '- pipeline: bad\n'
    + '  cron: "0 9 * * *"\n'
    + '  every: 1h\n'
    + '# the tail\n',
  );
  const before = readScheduleFiles();
  expect(before.entries.map((e) => e.id)).toEqual(['a']);
  expect(before.errors.length).toBe(1);

  appendPersonEntry({ id: 'b', pipeline: 'p', every: '2h', origin: origin() });
  const appended = fs.readFileSync(file(), 'utf8');
  expect(appended).toContain('# my schedules');
  expect(appended).toContain('  note: keep me');
  expect(appended).toContain('# one that is wrong');
  expect(appended).toContain('cron: "0 9 * * *"');
  const afterAppend = readScheduleFiles();
  expect(afterAppend.entries.map((e) => e.id)).toEqual(['a', 'b']);
  expect(afterAppend.errors.length).toBe(1);

  expect(removePersonEntry('a')).toEqual({ ok: true });
  const afterRemove = fs.readFileSync(file(), 'utf8');
  expect(afterRemove).not.toContain('note: keep me');
  expect(afterRemove).toContain('# my schedules');
  expect(afterRemove).toContain('# one that is wrong');
  expect(afterRemove).toContain('every: 1h');
  const end = readScheduleFiles();
  expect(end.entries.map((e) => e.id)).toEqual(['b']);
  expect(end.errors.length).toBe(1);
});

test('append after a file without a trailing newline keeps both entries', () => {
  write('- id: a\n  pipeline: p\n  every: 1h');
  appendPersonEntry({ id: 'b', pipeline: 'p', every: '2h', origin: origin() });
  const read = readScheduleFiles();
  expect(read.errors).toEqual([]);
  expect(read.entries.map((e) => e.id)).toEqual(['a', 'b']);
});

test('a CRLF file reads, and an id written back keeps its line ends', () => {
  write('- pipeline: crlf\r\n  every: 1h\r\n- pipeline: tail\r\n  every: 2h\r\n');
  const read = readScheduleFiles();
  expect(read.unreadable).toBe(false);
  expect(read.errors).toEqual([]);
  expect(read.entries.map((e) => e.pipeline)).toEqual(['crlf', 'tail']);
  expect(read.entries[0]!.id).toMatch(UUID);
  expect(read.entries[1]!.id).toMatch(UUID);
  const text = fs.readFileSync(file(), 'utf8');
  expect(text).toContain('\r\n');
  expect(text.split('\n').filter((l) => l !== '' && !l.endsWith('\r'))).toEqual([]);
  const again = readScheduleFiles();
  expect(again.errors).toEqual([]);
  expect(again.entries.map((e) => e.id)).toEqual(read.entries.map((e) => e.id));
});

test('args values and names that would read back as another value are quoted', () => {
  writePersonEntries([
    {
      id: 'quoted',
      pipeline: 'p',
      every: '1h',
      args: { flag: 'true', count: '1', note: 'a: b', hash: 'x # y', empty: '', pad: ' lead', 'a b': 'v: 1', 'cr': 'a\rb', 'star': '*' },
      origin: origin(),
    },
  ]);
  expect(parseYaml(fs.readFileSync(file(), 'utf8')).ok).toBe(true);
  const read = readScheduleFiles();
  expect(read.errors).toEqual([]);
  expect(read.entries[0]!.args).toEqual({
    flag: 'true', count: '1', note: 'a: b', hash: 'x # y', empty: '', pad: ' lead', 'a b': 'v: 1', cr: 'a\rb', star: '*',
  });
});

test('an entry with a fault is refused on write and on append, and nothing is written', () => {
  const text = '- id: a\n  pipeline: p\n  every: 1h\n';
  write(text);
  expect(() => writePersonEntries([{ id: 'two', pipeline: 'p', cron: '0 9 * * *', every: '1h', origin: origin() }])).toThrow(/kind/);
  expect(() => writePersonEntries([{ id: 'a', pipeline: 'p', every: '1h', origin: origin() }, { id: 'a', pipeline: 'p', every: '2h', origin: origin() }])).toThrow(/twice/);
  expect(() => writePersonEntries([{ id: 'bad id', pipeline: 'p', every: '1h', origin: origin() }])).toThrow(/bad id/);
  expect(() => appendPersonEntry({ id: 'two', pipeline: 'p', cron: '0 9 * * *', every: '1h', origin: origin() })).toThrow(/kind/);
  expect(() => appendPersonEntry({ id: 'bad id', pipeline: 'p', every: '1h', origin: origin() })).toThrow(/bad id/);
  expect(() => appendPersonEntry({ id: 'x', pipeline: 'p', every: '1h', catchUp: 'always' as unknown as 'once', origin: origin() })).toThrow(/catchUp/);
  expect(() => appendPersonEntry({ id: 'x', pipeline: 'p', every: '1h', args: { '': 'v' }, origin: origin() })).toThrow(/argument name/);
  expect(() => appendPersonEntry({ id: 'x', pipeline: 'p', every: '1h', enabled: 'yes' as unknown as boolean, origin: origin() })).toThrow(/enabled/);
  expect(fs.readFileSync(file(), 'utf8')).toBe(text);
});

test('a flow-mapped entry removes by its line beside another entry, and the last entry leaves an empty file', () => {
  write('# head\n- {pipeline: flow-one, every: 1h}\n- id: plain\n  pipeline: p\n  every: 2h\n# tail\n');
  const read = readScheduleFiles();
  expect(read.errors).toEqual([]);
  expect(read.entries.map((e) => e.pipeline)).toEqual(['flow-one', 'p']);
  const flowId = read.entries[0]!.id;
  expect(removePersonEntry(flowId)).toEqual({ ok: true });
  const text = fs.readFileSync(file(), 'utf8');
  expect(text).toContain('# head');
  expect(text).toContain('id: plain');
  expect(text).not.toContain('flow-one');
  expect(text).toContain('# tail');
  expect(readScheduleFiles().entries.map((e) => e.pipeline)).toEqual(['p']);

  expect(removePersonEntry('plain')).toEqual({ ok: true });
  expect(fs.readFileSync(file(), 'utf8')).not.toContain('plain');
  expect(readScheduleFiles()).toEqual({ entries: [], errors: [], unreadable: false });
});

test('removing the sole entry empties the file and keeps its comments', () => {
  write('# only one\n- id: only\n  pipeline: p\n  every: 1h\n');
  expect(removePersonEntry('only')).toEqual({ ok: true });
  expect(fs.readFileSync(file(), 'utf8')).toBe('# only one\n');
  expect(readScheduleFiles()).toEqual({ entries: [], errors: [], unreadable: false });

  write('- id: only\n  pipeline: p\n  every: 1h\n');
  expect(removePersonEntry('only')).toEqual({ ok: true });
  expect(fs.readFileSync(file(), 'utf8')).toBe('');
  expect(readScheduleFiles()).toEqual({ entries: [], errors: [], unreadable: false });
});

test('remove refuses an entry in a JSON list, whose lines carry no block span', () => {
  const text = JSON.stringify([{ id: 'a', pipeline: 'p', every: '1h' }]);
  write(text);
  const read = readScheduleFiles();
  expect(read.unreadable).toBe(false);
  expect(read.errors).toEqual([]);
  expect(read.entries.map((e) => e.id)).toEqual(['a']);
  const removed = removePersonEntry('a');
  expect('refused' in removed ? removed.refused : '').toContain('a');
  expect(fs.readFileSync(file(), 'utf8')).toBe(text);
});

test('append and remove keep the ids the uuid write-back put into the file', () => {
  write('- pipeline: x\n  every: 1h\n');
  appendPersonEntry({ id: 'b', pipeline: 'p', every: '2h', origin: origin() });
  const appended = fs.readFileSync(file(), 'utf8');
  const afterAppend = readScheduleFiles();
  expect(afterAppend.errors).toEqual([]);
  expect(afterAppend.entries.map((e) => e.pipeline)).toEqual(['x', 'p']);
  expect(afterAppend.entries[0]!.id).toMatch(UUID);
  expect(afterAppend.entries[1]!.id).toBe('b');
  expect(appended).toContain(`id: ${afterAppend.entries[0]!.id}`);
  expect(readScheduleFiles().entries.map((e) => e.id)).toEqual(afterAppend.entries.map((e) => e.id));

  fs.rmSync(file(), { force: true });
  write('- pipeline: x\n  every: 1h\n- id: b\n  pipeline: p\n  every: 2h\n');
  expect(removePersonEntry('b')).toEqual({ ok: true });
  const afterRemove = readScheduleFiles();
  expect(afterRemove.errors).toEqual([]);
  expect(afterRemove.entries.map((e) => e.pipeline)).toEqual(['x']);
  expect(afterRemove.entries[0]!.id).toMatch(UUID);
  expect(fs.readFileSync(file(), 'utf8')).toContain(`id: ${afterRemove.entries[0]!.id}`);
  expect(readScheduleFiles().entries.map((e) => e.id)).toEqual(afterRemove.entries.map((e) => e.id));
});

test('a write refuses a non-string arg value with a named fault, not a crash', () => {
  const text = '- id: a\n  pipeline: p\n  every: 1h\n';
  write(text);
  expect(() => appendPersonEntry({ id: 'x', pipeline: 'p', every: '1h', args: { a: 1 as unknown as string }, origin: origin() })).toThrow(/args\.a is literal text/);
  expect(() => writePersonEntries([{ id: 'x', pipeline: 'p', every: '1h', args: { a: null as unknown as string }, origin: origin() }])).toThrow(/args\.a is literal text/);
  expect(fs.readFileSync(file(), 'utf8')).toBe(text);
});

test('append onto a CRLF file keeps the file line ends', () => {
  write('- id: a\r\n  pipeline: p\r\n  every: 1h\r\n');
  appendPersonEntry({ id: 'b', pipeline: 'p', every: '2h', origin: origin() });
  const text = fs.readFileSync(file(), 'utf8');
  expect(text.split('\n').filter((l) => l !== '' && !l.endsWith('\r'))).toEqual([]);
  const read = readScheduleFiles();
  expect(read.errors).toEqual([]);
  expect(read.entries.map((e) => e.id)).toEqual(['a', 'b']);
});

test('a state entry without nextAt reads as nextAt null', () => {
  fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
  fs.writeFileSync(stateFile(), JSON.stringify({ a: { anchorAt: '2024-06-01T00:00:00.000Z', spent: false } }));
  expect(readScheduleState()).toEqual({
    states: { a: { nextAt: null, anchorAt: '2024-06-01T00:00:00.000Z', spent: false } },
    unreadable: false,
  });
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
