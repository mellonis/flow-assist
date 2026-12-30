// The one-time migration out of the old schedules registry: each registry row becomes a
// generated person-level pipeline definition (matching its agent file's parameters) and a
// schedule entry naming it, the row's nextAt seeds the state file, and the once-mark keeps
// a second pass from doing anything.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir } from '../../config/load.ts';
import { findAgents } from '../agent-find.ts';
import { argsMatchParams } from '../pipeline-args.ts';
import { findPipelines } from '../pipeline-defs.ts';
import { readScheduleFiles, readScheduleState, scheduleStatePath, schedulesFilePath } from '../schedule-file.ts';
import { legacyRegistryPath, migrateSchedulesRegistry, migrationMarkPath, registryMigrated } from '../schedule-migrate.ts';

const pipelinesDir = (): string => path.join(hostStateDir(), 'pipelines');
const agentsDir = (): string => path.join(hostStateDir(), 'agents');
const definitionFile = (name: string): string => path.join(pipelinesDir(), `${name}.yaml`);
const agentFile = (name: string): string => path.join(agentsDir(), `${name}.md`);

const writeRegistry = (value: unknown): void => {
  const file = legacyRegistryPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
};

// A person-level agent file: `required` parameters not marked optional, `optional` ones
// with a trailing `?`, each used in the body as the agent file's own rules require.
const writeAgent = (name: string, required: string[] = [], optional: string[] = []): void => {
  fs.mkdirSync(agentsDir(), { recursive: true });
  const decl = [...required, ...optional.map((n) => `${n}?`)];
  const body = [...required, ...optional].map((n) => `Use {{${n}}}.`).join(' ') || 'Tidy the workspace.';
  fs.writeFileSync(agentFile(name), `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n${decl.length ? `params: ${decl.join(', ')}\n` : ''}---\n${body}\n`);
};

const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'morning-digest',
  line: '0 9 * * *',
  tz: 'Europe/Moscow',
  agentFile: 'mig-digest',
  project: '/tmp/work/repo',
  enabled: true,
  nextAt: '2026-12-05T06:00:00.000Z',
  ...over,
});

const clean = (): void => {
  for (const name of ['mig-digest', 'mig-nightly', 'mig-other', 'mig-missing']) {
    fs.rmSync(definitionFile(name), { force: true });
    fs.rmSync(agentFile(name), { force: true });
  }
  fs.rmSync(legacyRegistryPath(), { force: true });
  fs.rmSync(migrationMarkPath(), { force: true });
  fs.rmSync(schedulesFilePath(), { force: true });
  fs.rmSync(scheduleStatePath(), { force: true });
};

afterEach(clean);

const NOW = Date.parse('2026-12-04T20:00:00.000Z');
const defOf = (name: string) => findPipelines({ config: {}, cwd: null }).pipelines.find((p) => p.name === name)?.def;
const agentOf = (name: string) => findAgents({ config: {}, cwd: null }).agents.find((a) => a.id === name)!;

test('a registry row becomes a pipeline definition and an entry that names it', () => {
  writeAgent('mig-digest');
  writeRegistry({ schedules: [row()] });
  const done = migrateSchedulesRegistry(NOW);
  expect(done).toEqual({ ok: true, entries: 1, definitions: 1 });

  // The generated person-level definition: the bare file name is the pipeline's name.
  const found = findPipelines({ config: {}, cwd: null });
  expect(found.errors).toEqual([]);
  const pipe = found.pipelines.find((p) => p.name === 'mig-digest');
  expect(pipe).toBeDefined();
  expect(pipe!.def).toMatchObject({
    name: 'mig-digest',
    agent: 'mig-digest',
    allow: [],
    origin: { kind: 'person', path: definitionFile('mig-digest') },
  });
  expect(pipe!.broken).toBeUndefined();

  const read = readScheduleFiles();
  expect(read.unreadable).toBe(false);
  expect(read.errors).toEqual([]);
  expect(read.entries).toHaveLength(1);
  expect(read.entries[0]).toMatchObject({
    pipeline: 'mig-digest',
    cron: '0 9 * * *',
    origin: { kind: 'person', path: schedulesFilePath() },
  });
  expect(fs.statSync(definitionFile('mig-digest')).mode & 0o777).toBe(0o600);
});

test('the entry keeps its id, project, tz and params; catchUp: once is explicit', () => {
  writeAgent('mig-digest', [], ['channel', 'version']);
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

  // The generated definition's args match the agent file's optional parameters; the
  // draftSeed becomes its seed key, never description text.
  const def = defOf('mig-digest')!;
  expect(def.args).toEqual({
    channel: { type: 'string', required: false },
    version: { type: 'string', required: false },
  });
  expect(def.seed).toBe('start from the backlog');
  expect(def.description).toBeUndefined();
  expect(argsMatchParams(def.args, agentOf('mig-digest').params)).toBeNull();

  // A row without a project stays without one.
  clean();
  writeAgent('mig-other');
  const { project: _dropped, ...noProject } = row({ id: 'no-project', agentFile: 'mig-other' });
  writeRegistry({ schedules: [noProject] });
  expect(migrateSchedulesRegistry(NOW)).toEqual({ ok: true, entries: 1, definitions: 1 });
  expect('project' in readScheduleFiles().entries[0]!).toBe(false);
});

test('a definition carries the agent file\'s required params as required and its optional ones as optional', () => {
  writeAgent('mig-digest', ['ticket'], ['branch']);
  writeRegistry({ schedules: [row({ params: { ticket: 'ABC-9', branch: 'main' } })] });
  expect(migrateSchedulesRegistry(NOW)).toEqual({ ok: true, entries: 1, definitions: 1 });

  const def = defOf('mig-digest')!;
  expect(def.args).toEqual({
    ticket: { type: 'string', required: true },
    branch: { type: 'string', required: false },
  });
  // The door's own check accepts the generated definition against the real agent file.
  expect(argsMatchParams(def.args, agentOf('mig-digest').params)).toBeNull();
});

test('one definition per agent file, however many rows name it', () => {
  writeAgent('mig-digest', ['ticket'], ['channel', 'owner']);
  writeRegistry({
    schedules: [
      row({ id: 'first', params: { ticket: 'A-1', channel: 'stable' }, draftSeed: 'the seed' }),
      row({ id: 'second', line: '0 * * * *', params: { ticket: 'A-2', owner: 'ops' }, nextAt: '2026-12-04T21:00:00.000Z' }),
    ],
  });
  expect(migrateSchedulesRegistry(NOW)).toEqual({ ok: true, entries: 2, definitions: 1 });
  expect(fs.readdirSync(pipelinesDir()).filter((n) => n.endsWith('.yaml'))).toEqual(['mig-digest.yaml']);

  const def = defOf('mig-digest')!;
  expect(def.args).toEqual({
    ticket: { type: 'string', required: true },
    channel: { type: 'string', required: false },
    owner: { type: 'string', required: false },
  });
  expect(def.seed).toBe('the seed');
  expect(argsMatchParams(def.args, agentOf('mig-digest').params)).toBeNull();

  const entries = readScheduleFiles().entries;
  expect(entries.map((e) => [e.id, e.pipeline]).sort()).toEqual([['first', 'mig-digest'], ['second', 'mig-digest']]);
});

test('the nextAt values seed the state file', () => {
  writeAgent('mig-digest');
  writeAgent('mig-nightly');
  writeAgent('mig-other');
  writeRegistry({
    schedules: [
      row(),
      row({ id: 'second', agentFile: 'mig-nightly', nextAt: '2026-12-06T03:00:00.000Z' }),
      row({ id: 'spent', agentFile: 'mig-other', nextAt: null }),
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
  writeAgent('mig-digest');
  writeAgent('mig-other');
  writeRegistry({ schedules: [row()] });
  expect(migrateSchedulesRegistry(NOW)).toEqual({ ok: true, entries: 1, definitions: 1 });
  expect(registryMigrated()).toBe(true);
  const mark = JSON.parse(fs.readFileSync(migrationMarkPath(), 'utf8'));
  expect(mark).toEqual({ at: new Date(NOW).toISOString(), entries: 1 });
  const entriesText = fs.readFileSync(schedulesFilePath(), 'utf8');

  // A row added to the registry after the pass is not picked up: the mark is the once.
  writeRegistry({ schedules: [row(), row({ id: 'late', agentFile: 'mig-other' })] });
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

  // An object that is not a list of schedules is unreadable.
  clean();
  writeRegistry({ other: [] });
  const notAList = migrateSchedulesRegistry(NOW);
  expect(notAList.ok).toBe(false);
  expect(fs.existsSync(migrationMarkPath())).toBe(false);

  // The registry file is absent, so there is nothing to migrate.
  clean();
  expect(migrateSchedulesRegistry(NOW)).toEqual({ ok: true, entries: 0, definitions: 0 });
  expect(registryMigrated()).toBe(false);
});

test('the bare-array registry shape the old host wrote reads the same', () => {
  writeAgent('mig-digest');
  writeRegistry([row()]);
  expect(migrateSchedulesRegistry(NOW)).toEqual({ ok: true, entries: 1, definitions: 1 });
  expect(readScheduleFiles().entries[0]).toMatchObject({ id: 'morning-digest', pipeline: 'mig-digest', cron: '0 9 * * *' });
});

test('a row whose id fails the entry id rule refuses the whole pass and writes nothing', () => {
  writeAgent('mig-digest');
  writeAgent('mig-other');
  writeRegistry({ schedules: [row(), row({ id: 'x'.repeat(80), agentFile: 'mig-other' })] });
  const done = migrateSchedulesRegistry(NOW);
  expect(done.ok).toBe(false);
  expect('message' in done && done.message).toContain('x'.repeat(40));
  expect(registryMigrated()).toBe(false);
  expect(fs.existsSync(definitionFile('mig-digest'))).toBe(false);
  expect(fs.existsSync(schedulesFilePath())).toBe(false);
  expect(readScheduleState().states).toEqual({});
});

test('a row whose params name a key the agent file does not declare refuses the pass', () => {
  writeAgent('mig-digest', ['ticket']);
  writeRegistry({ schedules: [row({ params: { owner: 'ops' } })] });
  const done = migrateSchedulesRegistry(NOW);
  expect(done.ok).toBe(false);
  expect('message' in done && done.message).toContain('params.owner');
  expect('message' in done && done.message).toContain('morning-digest');
  expect(fs.existsSync(definitionFile('mig-digest'))).toBe(false);
  expect(fs.existsSync(schedulesFilePath())).toBe(false);
  expect(fs.existsSync(migrationMarkPath())).toBe(false);
});

test('a row whose agent file cannot be resolved refuses the pass', () => {
  writeRegistry({ schedules: [row({ agentFile: 'mig-missing' })] });
  const done = migrateSchedulesRegistry(NOW);
  expect(done.ok).toBe(false);
  expect('message' in done && done.message).toContain('mig-missing');
  expect('message' in done && done.message).toContain('morning-digest');
  expect(fs.existsSync(definitionFile('mig-missing'))).toBe(false);
  expect(fs.existsSync(schedulesFilePath())).toBe(false);
  expect(fs.existsSync(migrationMarkPath())).toBe(false);
});

test('an existing entries file with an error line refuses the pass and is left untouched', () => {
  writeAgent('mig-digest');
  const text = '- pipeline: mig-digest\n  cron: "0 9 * * *"\n  id: dup\n- pipeline: mig-digest\n  cron: "0 8 * * *"\n  id: dup\n';
  fs.mkdirSync(path.dirname(schedulesFilePath()), { recursive: true });
  fs.writeFileSync(schedulesFilePath(), text);
  writeRegistry({ schedules: [row()] });

  const done = migrateSchedulesRegistry(NOW);
  expect(done.ok).toBe(false);
  expect('message' in done && done.message).toContain('already used');
  expect(fs.readFileSync(schedulesFilePath(), 'utf8')).toBe(text);
  expect(fs.existsSync(definitionFile('mig-digest'))).toBe(false);
  expect(fs.existsSync(migrationMarkPath())).toBe(false);
});
