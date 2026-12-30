// The one-time migration out of the old schedules registry: each registry row becomes a
// generated person-level pipeline definition and a schedule entry naming it, the row's
// nextAt seeds the state file, and the once-mark keeps a second pass from doing anything.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir } from '../../config/load.ts';
import { findPipelines } from '../pipeline-defs.ts';
import { readScheduleFiles, readScheduleState, schedulesFilePath } from '../schedule-file.ts';
import { legacyRegistryPath, migrateSchedulesRegistry, migrationMarkPath, registryMigrated } from '../schedule-migrate.ts';

const pipelinesDir = (): string => path.join(hostStateDir(), 'pipelines');
const definitionFile = (name: string): string => path.join(pipelinesDir(), `${name}.yaml`);
const stateFile = (): string => path.join(pipelinesDir(), 'schedules-state.json');

const writeRegistry = (value: unknown): void => {
  const file = legacyRegistryPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
};

const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'morning-digest',
  line: '0 9 * * *',
  tz: 'Europe/Moscow',
  agentFile: 'digest',
  project: '/tmp/work/repo',
  enabled: true,
  nextAt: '2026-12-05T06:00:00.000Z',
  ...over,
});

const clean = (): void => {
  for (const name of ['digest', 'nightly-check', 'other']) fs.rmSync(definitionFile(name), { force: true });
  fs.rmSync(legacyRegistryPath(), { force: true });
  fs.rmSync(migrationMarkPath(), { force: true });
  fs.rmSync(schedulesFilePath(), { force: true });
  fs.rmSync(stateFile(), { force: true });
};

afterEach(clean);

const NOW = Date.parse('2026-12-04T20:00:00.000Z');

test('a registry row becomes a pipeline definition and an entry that names it', () => {
  writeRegistry({ schedules: [row()] });
  const done = migrateSchedulesRegistry(NOW);
  expect(done).toEqual({ ok: true, entries: 1, definitions: 1 });

  // The generated person-level definition: the bare file name is the pipeline's name.
  const found = findPipelines({ config: {}, cwd: null });
  expect(found.errors).toEqual([]);
  const pipe = found.pipelines.find((p) => p.name === 'digest');
  expect(pipe).toBeDefined();
  expect(pipe!.def).toMatchObject({
    name: 'digest',
    agent: 'digest',
    allow: [],
    origin: { kind: 'person', path: definitionFile('digest') },
  });
  expect(pipe!.broken).toBeUndefined();

  const read = readScheduleFiles();
  expect(read.unreadable).toBe(false);
  expect(read.errors).toEqual([]);
  expect(read.entries).toHaveLength(1);
  expect(read.entries[0]).toMatchObject({
    pipeline: 'digest',
    cron: '0 9 * * *',
    origin: { kind: 'person', path: schedulesFilePath() },
  });
  expect(fs.statSync(definitionFile('digest')).mode & 0o777).toBe(0o600);
});

test('the entry keeps its id, project, tz and params; catchUp: once is explicit', () => {
  writeRegistry({ schedules: [row({ params: { channel: 'stable', version: '2.1.0' }, draftSeed: 'start from the backlog', enabled: false })] });
  expect(migrateSchedulesRegistry(NOW)).toEqual({ ok: true, entries: 1, definitions: 1 });

  const entry = readScheduleFiles().entries[0]!;
  expect(entry.id).toBe('morning-digest');
  expect(entry.project).toBe('/tmp/work/repo');
  expect(entry.timezone).toBe('Europe/Moscow');
  expect(entry.args).toEqual({ channel: 'stable', version: '2.1.0' });
  expect(entry.catchUp).toBe('once');
  expect(entry.enabled).toBe(false);

  // catchUp is written in the file's own text, not only implied by a default.
  expect(fs.readFileSync(schedulesFilePath(), 'utf8')).toContain('catchUp: once');

  // The row's params become optional string arguments of the generated definition; the
  // draftSeed becomes its seed key, never description text.
  const def = findPipelines({ config: {}, cwd: null }).pipelines.find((p) => p.name === 'digest')!.def!;
  expect(def.args).toEqual({
    channel: { type: 'string', required: false },
    version: { type: 'string', required: false },
  });
  expect(def.seed).toBe('start from the backlog');
  expect(def.description).toBeUndefined();

  // A row without a project stays without one.
  clean();
  const { project: _dropped, ...noProject } = row({ id: 'no-project', agentFile: 'other' });
  writeRegistry({ schedules: [noProject] });
  expect(migrateSchedulesRegistry(NOW)).toEqual({ ok: true, entries: 1, definitions: 1 });
  expect('project' in readScheduleFiles().entries[0]!).toBe(false);
});

test('one definition per agent file, however many rows name it', () => {
  writeRegistry({
    schedules: [
      row({ id: 'first', params: { channel: 'stable' }, draftSeed: 'the seed' }),
      row({ id: 'second', line: '0 * * * *', params: { owner: 'ops' }, nextAt: '2026-12-04T21:00:00.000Z' }),
    ],
  });
  expect(migrateSchedulesRegistry(NOW)).toEqual({ ok: true, entries: 2, definitions: 1 });
  expect(fs.readdirSync(pipelinesDir()).filter((n) => n.endsWith('.yaml'))).toEqual(['digest.yaml']);

  const def = findPipelines({ config: {}, cwd: null }).pipelines.find((p) => p.name === 'digest')!.def!;
  expect(def.args).toEqual({
    channel: { type: 'string', required: false },
    owner: { type: 'string', required: false },
  });
  expect(def.seed).toBe('the seed');

  const entries = readScheduleFiles().entries;
  expect(entries.map((e) => [e.id, e.pipeline]).sort()).toEqual([['first', 'digest'], ['second', 'digest']]);
});

test('the nextAt values seed the state file', () => {
  writeRegistry({
    schedules: [
      row(),
      row({ id: 'second', agentFile: 'nightly-check', nextAt: '2026-12-06T03:00:00.000Z' }),
      row({ id: 'spent', agentFile: 'other', nextAt: null }),
    ],
  });
  expect(migrateSchedulesRegistry(NOW)).toEqual({ ok: true, entries: 3, definitions: 3 });
  const state = readScheduleState();
  expect(state.unreadable).toBe(false);
  expect(state.states['morning-digest']).toEqual({ nextAt: '2026-12-05T06:00:00.000Z' });
  expect(state.states['second']).toEqual({ nextAt: '2026-12-06T03:00:00.000Z' });
  expect(state.states['spent']).toEqual({ nextAt: null });
});

test('a second call after the mark does nothing', () => {
  writeRegistry({ schedules: [row()] });
  expect(migrateSchedulesRegistry(NOW)).toEqual({ ok: true, entries: 1, definitions: 1 });
  expect(registryMigrated()).toBe(true);
  const mark = JSON.parse(fs.readFileSync(migrationMarkPath(), 'utf8'));
  expect(mark).toEqual({ at: new Date(NOW).toISOString(), entries: 1 });
  const entriesText = fs.readFileSync(schedulesFilePath(), 'utf8');

  // A row added to the registry after the pass is not picked up: the mark is the once.
  writeRegistry({ schedules: [row(), row({ id: 'late', agentFile: 'other' })] });
  expect(migrateSchedulesRegistry(NOW + 60_000)).toEqual({ ok: true, entries: 0, definitions: 0 });
  expect(fs.readFileSync(schedulesFilePath(), 'utf8')).toBe(entriesText);
  expect(readScheduleFiles().entries.map((e) => e.id)).toEqual(['morning-digest']);
  expect(JSON.parse(fs.readFileSync(migrationMarkPath(), 'utf8')).at).toBe(new Date(NOW).toISOString());
});

test('a registry that cannot be read leaves the mark unwritten', () => {
  writeRegistry('{ not json');
  const bad = migrateSchedulesRegistry(NOW);
  expect(bad.ok).toBe(false);
  expect('message' in bad && bad.message).toBeTruthy();
  expect(registryMigrated()).toBe(false);
  expect(fs.existsSync(migrationMarkPath())).toBe(false);
  expect(readScheduleFiles().entries).toEqual([]);

  // A row whose shape does not read is the same refusal, never an empty registry.
  clean();
  writeRegistry({ schedules: [{ id: 'x' }] });
  const malformed = migrateSchedulesRegistry(NOW);
  expect(malformed.ok).toBe(false);
  expect(fs.existsSync(migrationMarkPath())).toBe(false);

  // An entry-turned-nothing: the registry file is absent, so there is nothing to migrate.
  clean();
  expect(migrateSchedulesRegistry(NOW)).toEqual({ ok: true, entries: 0, definitions: 0 });
  expect(registryMigrated()).toBe(false);
});

test('a row whose id fails the entry id rule refuses the whole pass and writes nothing', () => {
  writeRegistry({ schedules: [row(), row({ id: 'x'.repeat(80), agentFile: 'other' })] });
  const done = migrateSchedulesRegistry(NOW);
  expect(done.ok).toBe(false);
  expect('message' in done && done.message).toContain('x'.repeat(40));
  expect(registryMigrated()).toBe(false);
  expect(fs.existsSync(definitionFile('digest'))).toBe(false);
  expect(fs.existsSync(schedulesFilePath())).toBe(false);
  expect(readScheduleState().states).toEqual({});
});
