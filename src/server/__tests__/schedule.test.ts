// Schedules on the brain's own door: an entry lives in the person's schedule file and the
// daemon's state names when it next fires. A cron line parses in its own zone, a slept
// window packs into one catch-up run only for an entry that wrote `catchUp: once`, a slot
// that finds the lane full waits where it is, a paused entry never packs its pause into a
// run, an entry whose pipeline is disabled skips its slot, the launch goes through the
// pipeline door with the entry's own project, an unreadable file or state silences the
// tick with one line, and adding an entry records trust only when every judgment held.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { agentKey, agentTrustPath } from '../../assistant/agent-trust.ts';
import { CATCHUP_LINES, catchupFacts } from '../../assistant/catchup.ts';
import {
  CATCHUP_GRACE_MS, MISSED_WINDOW_MAX, ScheduleEngine, listEntries, nextInstant, parseScheduleLine, scheduleAdd,
  scheduleHistoryLines, schedulePause, scheduleRemove, scheduleResume,
} from '../../assistant/schedules.ts';
import {
  appendPersonEntry, readScheduleFiles, readScheduleState, scheduleStatePath, schedulesFilePath,
  writePersonEntries, writeScheduleState,
} from '../../assistant/schedule-file.ts';
import { appendRun, dedupePath, pipelinesDir, readDedupe, readRuns, recordDedupe, recordDedupeMany } from '../../assistant/runs-ledger.ts';
import { pipelineClock } from '../../assistant/pipeline-runs.ts';
import { MODEL_SHELL_ENV, acceptedConfigPath, hostStateDir } from '../../config/load.ts';
import { LocalBrainClient } from '../local.ts';
import type { PipelineFact, PipelineLaunchOutcome, PipelineLaunchSpec, RunRow, ScheduleSpec } from '../protocol.ts';

// The two bounds the engine pins: the most missed instants one tick walks, and how long a
// dedupe key lives. Literal here, so a change to either is a test's decision, not a
// constant's.
const WINDOW_MAX = 2000;
const RETENTION_MS = 30 * 24 * 60 * 60_000;

const brains: Brain[] = [];
// The person's files a test writes under the host settings directory. Under `bun test`
// that directory is one temp directory for the whole process, so an agent file, a pipeline
// definition or a run row left behind is one every other test file in the process reads:
// each written file and made directory is removed when its test ends.
const written: string[] = [];
const madeDirs: string[] = [];
beforeEach(() => {
  // Every test starts with no entry, no state and no trust record: a schedule of the
  // previous one must never fire in this one's tick, and an entry added by hand must be
  // judged on its own.
  delete process.env[MODEL_SHELL_ENV];
  fs.rmSync(schedulesFilePath(), { force: true });
  fs.rmSync(scheduleStatePath(), { force: true });
  fs.rmSync(agentTrustPath(), { force: true });
  // The person's own settings file, where a pause is written: no test starts with one.
  fs.rmSync(path.join(hostStateDir(), 'config.local.json'), { force: true });
  // The person's pipeline definitions a test writes live in the host's state directory:
  // each test lays its own, and none of the previous ones is left to be found.
  const pipelines = path.join(hostStateDir(), 'pipelines');
  if (fs.existsSync(pipelines)) {
    for (const file of fs.readdirSync(pipelines)) {
      if (file.endsWith('.yaml')) fs.rmSync(path.join(pipelines, file), { force: true });
    }
  }
});
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
  for (const file of written.splice(0)) fs.rmSync(file, { force: true });
  for (const dir of madeDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  // The files the host's own verbs write into the shared state directory leave with the
  // test too: the next test file in the process reads the same directory.
  for (const file of [schedulesFilePath(), scheduleStatePath(), agentTrustPath(), path.join(hostStateDir(), 'config.local.json'), acceptedConfigPath(), dedupePath()]) {
    fs.rmSync(file, { force: true });
  }
  fs.rmSync(path.join(pipelinesDir(), 'runs'), { recursive: true, force: true });
});

// A person's agent file under the host's own state directory (a temp directory of this
// test process): the file a pipeline names. It goes into `written`, so `afterEach` takes
// it out of the shared state directory.
function agentFile(name: string, body = 'Tidy the workspace and report what changed.'): string {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n---\n${body}\n`);
  written.push(file);
  return file;
}

// An agent file with parameters, as a person's own files declare them.
function agentFileWithParams(name: string): string {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name}\nauto: reads\nwrites: ask\nparams: ticket, version?\n---\nWork the ticket {{ticket}} at version {{version}}.\n`);
  written.push(file);
  return file;
}

// An agent file with one optional parameter, `version`: the pipeline below declares it as
// its one argument.
function agentFileVersioned(name: string): string {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name}\nauto: reads\nwrites: ask\nparams: version?\n---\nWrite the notes for version {{version}}.\n`);
  written.push(file);
  return file;
}

// A person-level pipeline definition: a name, the agent file it runs under and its extra
// lines (`args`, `seed`, a fault that breaks it). It goes into `written` like the agent
// file beside it.
function personPipeline(name: string, agent: string, extra: string[] = []): string {
  const dir = path.join(hostStateDir(), 'pipelines');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.yaml`);
  fs.writeFileSync(file, [`description: ${name}`, `agent: ${agent}`, ...extra].join('\n') + '\n');
  written.push(file);
  return file;
}

// A plugin of the test's own: its manifest and the files it lists. Its directory goes into
// `madeDirs`, so `afterEach` removes it whole.
function plugin(name: string, manifest: Record<string, unknown>, files: Record<string, string>): { name: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(hostStateDir(), 'plug-'));
  madeDirs.push(dir);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name, ...manifest }));
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return { name, dir };
}

// A brain on the rig's host — its scripted model, its config and services, its own
// sessions directory — and the door the chat would drive it through.
function brainOn(model: ScriptedModel, extra: Record<string, unknown> = {}) {
  const rig = conversationRig(model, { extra });
  const brain = createBrain({
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    notify: () => {},
    sessionsDir: () => rig.sessionsDir,
    canAsk: true,
    exitHook: false,
  });
  brains.push(brain);
  return { rig, brain, client: new LocalBrainClient(brain) };
}

// The schedule clock is the pipeline driver's own seam (`askClock`): a test moves it
// instead of sleeping.
function freeze(at: number): () => void {
  const prev = pipelineClock.now;
  pipelineClock.now = () => at;
  return () => { pipelineClock.now = prev; };
}

// A schedule project of the test's own, held to the config's shell roots: the tick's
// config is this and nothing else. The directory goes into `madeDirs`, so `afterEach`
// removes it whole.
function scheduleProject(prefix: string): { project: string; config: Record<string, unknown> } {
  const project = fs.mkdtempSync(path.join(hostStateDir(), prefix));
  madeDirs.push(project);
  return { project, config: { shell: { roots: [project] } } };
}

// The project as the entry carries it: held to `shell.roots` by real path, the temp
// directory's own real name.
const realProject = (project: string): string => fs.realpathSync(project);

// The engine's own half of the brain — the pipeline door over its settings and the launch
// the test answers — without a model or a session.
function engineOn(
  config: Record<string, unknown>,
  launch: (spec: PipelineLaunchSpec) => PipelineLaunchOutcome | Promise<PipelineLaunchOutcome>,
  opts: { log?: string[]; activeCount?: () => number; plugins?: Array<{ name: string; dir: string }> } = {},
): ScheduleEngine {
  return new ScheduleEngine({
    door: () => ({
      config,
      cwd: null,
      ...(opts.plugins !== undefined ? { plugins: opts.plugins } : {}),
      launch: async (spec) => launch(spec),
      activeCount: opts.activeCount ?? (() => 0),
      recordTrust: () => {},
    }),
    log: (line) => opts.log?.push(line),
  });
}

// An entry added through the person's own path; its id, or the refusal thrown.
function addOn(config: Record<string, unknown>, spec: ScheduleSpec): string {
  const added = scheduleAdd({ config: () => config }, spec);
  if ('refused' in added) throw new Error(added.refused);
  return added.id;
}

const stateOf = (id: string): ReturnType<typeof readScheduleState>['states'][string] | undefined =>
  readScheduleState().states[id];

const UTC_T0 = Date.parse('2026-12-04T20:00:00.000Z');

test('the schedule line parses to instants in its own zone', () => {
  const parsed = parseScheduleLine('0 4 * * *');
  if ('refused' in parsed) throw new Error(parsed.refused);
  // 04:00 on the wall of Europe/Moscow is 01:00 UTC in December.
  expect(new Date(nextInstant(parsed.cron, 'Europe/Moscow', UTC_T0)!).toISOString())
    .toBe('2026-12-05T01:00:00.000Z');
  // Lists and ranges are the pinned grammar: minutes 15 and 45, hours 9–17, weekdays Mon–Fri.
  const working = parseScheduleLine('15,45 9-17 * * 1-5');
  if ('refused' in working) throw new Error(working.refused);
  // Friday 2026-12-04 18:00 in Moscow is 15:00 UTC; the next working slot is Monday 09:15.
  expect(new Date(nextInstant(working.cron, 'Europe/Moscow', Date.parse('2026-12-04T15:00:00.000Z'))!).toISOString())
    .toBe('2026-12-07T06:15:00.000Z');
  // A wildcard with a step, and an occurrence inside the current minute's own hour.
  const stepped = parseScheduleLine('*/15 * * * *');
  if ('refused' in stepped) throw new Error(stepped.refused);
  expect(new Date(nextInstant(stepped.cron, 'UTC', Date.parse('2026-12-04T20:07:00.000Z'))!).toISOString())
    .toBe('2026-12-04T20:15:00.000Z');

  // A line with seconds, an out-of-range field and a malformed list refuse by name.
  const six = parseScheduleLine('0 0 4 * * *');
  if (!('refused' in six)) throw new Error('a six-field line parsed');
  expect(six.refused).toContain('five fields');
  const minute = parseScheduleLine('60 4 * * *');
  if (!('refused' in minute)) throw new Error('a minute of 60 parsed');
  expect(minute.refused).toContain('minute');
  const bad = parseScheduleLine('0 4 * * 1,,5');
  if (!('refused' in bad)) throw new Error('an empty list entry parsed');
  expect(bad.refused).toContain('day of week');
});

test('an entry with no state yet is anchored the first time the daemon sees it', async () => {
  const { project, config } = scheduleProject('fa-anchor-');
  agentFile('anchor-agent');
  personPipeline('anchor', 'anchor-agent');
  const launched: PipelineLaunchSpec[] = [];
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true, sessionId: 'ses_anchor' }; });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    id = addOn(config, { pipeline: 'anchor', every: '1h', project });
    await engine.tick();
  } finally {
    restore();
  }
  // The `every` anchor is the instant the daemon first saw the entry, and that anchor is
  // its first slot; the state keeps both, the file keeps neither.
  expect(launched).toHaveLength(1);
  expect(launched[0]!.dedupeKey).toBe(`schedule:${id}@${new Date(UTC_T0).toISOString()}`);
  expect(launched[0]!.source).toEqual({ kind: 'schedule', id });
  expect(stateOf(id)).toEqual({
    nextAt: new Date(UTC_T0 + 3_600_000).toISOString(),
    anchorAt: new Date(UTC_T0).toISOString(),
  });
  const entry = readScheduleFiles().entries.find((e) => e.id === id)!;
  expect(entry).toMatchObject({ pipeline: 'anchor', every: '1h', project: realProject(project) });
  expect((entry as unknown as Record<string, unknown>).nextAt).toBeUndefined();
});

test('catchUp once packs the missed window into one run that names every planned instant', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'caught up' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFile('catchup-nightly');
  personPipeline('catchup', 'catchup-nightly');

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    const added = await client.scheduleAdd({ pipeline: 'catchup', cron: '0 * * * *', timezone: 'UTC', project: rig.root, catchUp: 'once' });
    if ('refused' in added) throw new Error(added.refused);
    id = added.id;
    // The daemon sees the entry at 20:00 (its next slot is 21:00), sleeps through 21:00,
    // 22:00 and 23:00, and wakes a minute past 23:00.
    await client.tickSchedules();
    pipelineClock.now = () => UTC_T0 + 3 * 3_600_000 + 60_000;
    await client.tickSchedules();
  } finally {
    restore();
  }
  const sourceKey = `schedule:${id}`;
  await rig.until(() => readRuns(sourceKey).length > 0);
  const rows = (await client.pipelineRuns(sourceKey)).rows;
  // ONE run covers all three slots: the newest is the run's dedupe key, the row is caught up.
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ caughtUp: true, verdict: 'outcome', outcomeStatus: 'done' });
  expect(rows[0]!.dedupeKey).toBe(`schedule:${id}@2026-12-04T23:00:00.000Z`);

  await rig.until(() => model.requests.length > 0);
  const asked = String(model.requests[0]!.messages.find((m) => m.role === 'user')?.content ?? '');
  for (const iso of ['2026-12-04T21:00:00.000Z', '2026-12-04T22:00:00.000Z', '2026-12-04T23:00:00.000Z']) {
    expect(asked).toContain(iso);
  }
  expect(asked).toContain('missed');
});

test('without catchUp a slot missed while the host was down fires nothing', async () => {
  const { project, config } = scheduleProject('fa-no-catchup-');
  agentFile('no-catchup-agent');
  personPipeline('no-catchup', 'no-catchup-agent');
  let launches = 0;
  const engine = engineOn(config, () => { launches++; return { ok: true, sessionId: 'ses_nc' }; });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    id = addOn(config, { pipeline: 'no-catchup', cron: '0 * * * *', timezone: 'UTC', project });
    await engine.tick();
    pipelineClock.now = () => UTC_T0 + 3 * 3_600_000 + 60_000;
    await engine.tick();
  } finally {
    restore();
  }
  expect(launches).toBe(0);
  expect(readRuns(`schedule:${id}`)).toHaveLength(0);
  expect(readDedupe().filter((r) => r.sourceKey === `schedule:${id}`)).toHaveLength(0);
  // The window is behind it: the next instant after now is the one it waits for.
  expect(stateOf(id)?.nextAt).toBe('2026-12-05T00:00:00.000Z');
});

test('a catch-up run advances nextAt past the window it covered', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'once' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFile('catchup-once');
  personPipeline('catchup-once', 'catchup-once');

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    const added = await client.scheduleAdd({ pipeline: 'catchup-once', cron: '0 * * * *', timezone: 'UTC', project: rig.root, catchUp: 'once' });
    if ('refused' in added) throw new Error(added.refused);
    id = added.id;
    await client.tickSchedules();
    pipelineClock.now = () => UTC_T0 + 3 * 3_600_000 + 60_000;
    await client.tickSchedules();
  } finally {
    restore();
  }
  const sourceKey = `schedule:${id}`;
  await rig.until(() => readRuns(sourceKey).length > 0);

  // The tick's own state write is the whole of this pin: after a fire the state steps past
  // the window, so the next tick has nothing due to read. A stalled `nextAt` would present
  // the covered slots again.
  expect((await client.scheduleList()).find((s) => s.id === id)?.nextAt).toBe('2026-12-05T00:00:00.000Z');
  const before = readDedupe().filter((r) => r.sourceKey === sourceKey).map((r) => r.dedupeKey).sort();
  const restore2 = freeze(UTC_T0 + 3 * 3_600_000 + 60_000);
  try {
    await client.tickSchedules();
  } finally {
    restore2();
  }
  expect(readDedupe().filter((r) => r.sourceKey === sourceKey).map((r) => r.dedupeKey).sort()).toEqual(before);
  expect((await client.scheduleList()).find((s) => s.id === id)?.nextAt).toBe('2026-12-05T00:00:00.000Z');
});

test('an entry that is off fires nothing and resumes at the next instant after now', async () => {
  const { project, config } = scheduleProject('fa-paused-');
  agentFile('paused-agent');
  personPipeline('paused', 'paused-agent');
  let launches = 0;
  const engine = engineOn(config, () => { launches++; return { ok: true, sessionId: 'ses_paused' }; });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    // A catch-up entry: turned off, its pause must never be packed into a run.
    id = addOn(config, { pipeline: 'paused', cron: '0 * * * *', timezone: 'UTC', project, catchUp: 'once' });
    await engine.tick();
    // The person turns the entry off in the file.
    const turnedOff = (enabled: boolean) => writePersonEntries(
      readScheduleFiles().entries.map((e) => (e.id === id ? { ...e, enabled } : e)),
    );
    turnedOff(false);
    for (const at of [UTC_T0 + 3_600_000 + 30_000, UTC_T0 + 3 * 86_400_000]) {
      pipelineClock.now = () => at;
      await engine.tick();
    }
    // The last off tick left the next instant after now on it.
    expect(stateOf(id)?.nextAt).toBe(new Date(UTC_T0 + 3 * 86_400_000 + 3_600_000).toISOString());
    // Turned back on: nothing fires, and the next instant stands where the pause left it.
    turnedOff(true);
    pipelineClock.now = () => UTC_T0 + 3 * 86_400_000 + 30_000;
    await engine.tick();
  } finally {
    restore();
  }
  expect(launches).toBe(0);
  expect(readRuns(`schedule:${id}`)).toHaveLength(0);
  expect(stateOf(id)?.nextAt).toBe(new Date(UTC_T0 + 3 * 86_400_000 + 3_600_000).toISOString());
});

test('pause writes the id into schedules.disabled and the entry shows off by you', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, client } = brainOn(model);
  agentFile('pause-agent');
  personPipeline('pause-lever', 'pause-agent');
  const added = await client.scheduleAdd({ pipeline: 'pause-lever', cron: '0 * * * *', timezone: 'UTC', project: rig.root, catchUp: 'once' });
  if ('refused' in added) throw new Error(added.refused);

  expect(await client.schedulePause(added.id)).toEqual({ ok: true });
  // The person's own config carries the id, on disk and on the live object.
  expect((rig.config.schedules as { disabled?: string[] } | undefined)?.disabled).toEqual([added.id]);
  const saved = JSON.parse(fs.readFileSync(path.join(hostStateDir(), 'config.local.json'), 'utf8')) as { schedules?: { disabled?: string[] } };
  expect(saved.schedules?.disabled).toEqual([added.id]);
  // The shared entry file is never edited: the entry carries no `enabled: false`.
  const entry = readScheduleFiles().entries.find((e) => e.id === added.id);
  expect(entry?.enabled).toBeUndefined();
  const row = (await client.scheduleList()).find((s) => s.id === added.id);
  expect(row?.off).toBe('you');

  // An id no entry carries is still named: the list is the person's own, and the pause
  // stays until resume.
  expect(await client.schedulePause('no-such-entry')).toEqual({ ok: true });
  expect((rig.config.schedules as { disabled?: string[] } | undefined)?.disabled).toEqual([added.id, 'no-such-entry']);
  expect(readScheduleFiles().entries.map((e) => e.id)).toEqual([added.id]);
  expect(await client.scheduleResume('no-such-entry')).toEqual({ ok: true });
  expect((rig.config.schedules as { disabled?: string[] } | undefined)?.disabled).toEqual([added.id]);
});

// The person's own lever over a pipeline: `pipelines.disabled` written through the daemon's
// verb, the same writer `config set` uses. A second disable names the pipeline once, the
// definition file is never edited, the person's own run still starts while the list names
// it, and a name no definition carries is refused in the verb's own words, writing nothing.
test('the pipeline lever writes pipelines.disabled through the daemon, idempotently, and refuses an unknown name', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, client } = brainOn(model);
  agentFile('lever-agent');
  const file = personPipeline('lever-pipeline', 'lever-agent');
  const offInFile = personPipeline('lever-off-in-file', 'lever-agent', ['disabled: true']);

  expect(await client.pipelineDisable('lever-pipeline')).toEqual({ ok: true });
  // The person's own config carries the name, on disk and on the live object.
  expect(rig.config.pipelines).toEqual({ disabled: ['lever-pipeline'] });
  const saved = JSON.parse(fs.readFileSync(path.join(hostStateDir(), 'config.local.json'), 'utf8')) as { pipelines?: { disabled?: string[] } };
  expect(saved.pipelines?.disabled).toEqual(['lever-pipeline']);
  // The daemon's own reply carries the off mark: the list and the detail both say the
  // person's lever is the one that turned it off, whatever config a client holds.
  expect((await client.pipelineList()).rows.find((p) => p.name === 'lever-pipeline')?.off).toBe('you');
  const offDetail = await client.pipelineDetail('lever-pipeline');
  if ('refused' in offDetail) throw new Error(offDetail.refused);
  expect(offDetail.entry.off).toBe('you');
  // A second disable names it once: the list holds no duplicate.
  expect(await client.pipelineDisable('lever-pipeline')).toEqual({ ok: true });
  expect(rig.config.pipelines).toEqual({ disabled: ['lever-pipeline'] });
  // The definition file is never edited; the person's own run is still allowed while the
  // list names the pipeline, and it starts a run.
  expect(fs.readFileSync(file, 'utf8')).not.toContain('disabled');
  const ran = await client.pipelineRun('lever-pipeline', {});
  expect(ran).toEqual({ ok: true, sessionId: expect.any(String) });

  // Enable takes the name out of the list; a definition that says `disabled: true` stays
  // off in its own file whatever the list says.
  expect(await client.pipelineEnable('lever-pipeline')).toEqual({ ok: true });
  expect(rig.config.pipelines).toEqual({ disabled: [] });
  const onDetail = await client.pipelineDetail('lever-pipeline');
  if ('refused' in onDetail) throw new Error(onDetail.refused);
  expect(onDetail.entry.off).toBeUndefined();
  expect((await client.pipelineList()).rows.find((p) => p.name === 'lever-pipeline')?.off).toBeUndefined();
  expect(await client.pipelineEnable('lever-off-in-file')).toEqual({ ok: true });
  expect(rig.config.pipelines).toEqual({ disabled: [] });
  expect(fs.readFileSync(offInFile, 'utf8')).toContain('disabled: true');
  const detail = await client.pipelineDetail('lever-off-in-file');
  if ('refused' in detail) throw new Error(detail.refused);
  expect(detail.entry.def?.disabled).toBe(true);
  // A definition's own `disabled: true` is the file's lever on both the detail and the
  // list; the person's list says nothing about it.
  expect(detail.entry.off).toBe('file');
  expect((await client.pipelineList()).rows.find((p) => p.name === 'lever-off-in-file')?.off).toBe('file');

  // A name no definition carries is refused in the verb's own words and writes nothing.
  expect(await client.pipelineDisable('no-such-pipeline')).toEqual({ refused: 'pipelineDisable: no pipeline named «no-such-pipeline»' });
  expect(await client.pipelineEnable('no-such-pipeline')).toEqual({ refused: 'pipelineEnable: no pipeline named «no-such-pipeline»' });
  expect(rig.config.pipelines).toEqual({ disabled: [] });
});

// A new definition from the desk: a stub the person edits, written into the person's own
// files; a name a file already carries (the person's, a project's) and a name outside the
// pipeline grammar are refused, and an existing file is never overwritten.
test('the pipeline new verb writes a stub in the person files and refuses an existing file or a bad name', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, client } = brainOn(model);
  expect(await client.pipelineNew('fresh-pipe')).toEqual({ ok: true });
  const file = path.join(hostStateDir(), 'pipelines', 'fresh-pipe.yaml');
  const text = fs.readFileSync(file, 'utf8');
  expect(text).toContain('agent: fresh-pipe');
  if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  const detail = await client.pipelineDetail('fresh-pipe');
  if ('refused' in detail) throw new Error(detail.refused);
  expect(detail.entry.def?.agent).toBe('fresh-pipe');
  expect(detail.entry.def?.args).toEqual({});
  expect(detail.entry.def?.allow).toEqual([]);
  expect((await client.pipelineList()).rows.some((p) => p.name === 'fresh-pipe')).toBe(true);

  // A second new of the same name is refused with the file, and the file is untouched.
  expect(await client.pipelineNew('fresh-pipe')).toEqual({ refused: `pipelineNew: ${file} already exists — the desk never overwrites a file` });
  expect(fs.readFileSync(file, 'utf8')).toBe(text);
  // A bad name is refused before any path is made.
  expect(await client.pipelineNew('../escape')).toEqual({ refused: 'pipelineNew: «../escape» is not a pipeline name — letters, digits and - only' });
  expect(await client.pipelineNew('  ')).toEqual({ refused: 'pipelineNew: a name is required' });
  expect(fs.existsSync(path.join(hostStateDir(), 'escape.yaml'))).toBe(false);
  // A name a project's own definition carries is refused naming that file.
  const projectDir = path.join(rig.root, '.flow-assist', 'pipelines');
  fs.mkdirSync(projectDir, { recursive: true });
  const projectFile = path.join(projectDir, 'taken.yaml');
  fs.writeFileSync(projectFile, 'description: taken\nagent: fresh-pipe\n');
  expect(await client.pipelineNew('taken', rig.root)).toEqual({ refused: `pipelineNew: a pipeline named «taken» already exists — ${projectFile}` });
  expect(fs.existsSync(path.join(hostStateDir(), 'pipelines', 'taken.yaml'))).toBe(false);
});

// A run row written before `sessionId` joined the ledger resolves its session through the
// claim the run made, while that claim is still held; once the claim is pruned the row
// names none, and the desk's screen says the session is gone.
test('a ledger row without sessionId resolves its session through the claim, and keeps none once the claim is gone', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { client } = brainOn(model);
  agentFile('legacy-agent');
  personPipeline('legacy-pipe', 'legacy-agent');
  appendRun({
    sourceKey: 'person', dedupeKey: 'legacy-run-1', startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:01:00.000Z',
    verdict: 'outcome', outcomeStatus: 'done', deferrals: [], pipeline: 'legacy-pipe',
  }, 200);
  recordDedupe({ dedupeKey: 'legacy-run-1', sourceKey: 'person', sessionId: 'ses_legacy', at: '2026-01-01T00:00:00.000Z' });
  const row = (await client.pipelineRuns(undefined, 'legacy-pipe')).rows.find((r) => r.dedupeKey === 'legacy-run-1');
  expect(row?.sessionId).toBe('ses_legacy');
  // The detail read crosses the same path: its runs carry the resolved session.
  const detail = await client.pipelineDetail('legacy-pipe');
  if ('refused' in detail) throw new Error(detail.refused);
  expect(detail.runs.find((r) => r.dedupeKey === 'legacy-run-1')?.sessionId).toBe('ses_legacy');

  fs.rmSync(dedupePath(), { force: true });
  expect((await client.pipelineRuns(undefined, 'legacy-pipe')).rows.find((r) => r.dedupeKey === 'legacy-run-1')?.sessionId).toBeUndefined();
});

// The remove verb: a person's own definition file goes, a project's is refused with the
// file to edit (it stays), and a name no definition carries is refused in the verb's words.
test('the pipeline remove verb deletes only a person\'s own file and names the file to edit otherwise', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, client } = brainOn(model);
  agentFile('remove-agent');
  const mine = personPipeline('remove-mine', 'remove-agent');
  const projectDir = path.join(rig.root, '.flow-assist', 'pipelines');
  fs.mkdirSync(projectDir, { recursive: true });
  const projectFile = path.join(projectDir, 'remove-project.yaml');
  fs.writeFileSync(projectFile, 'description: project remove\nagent: remove-agent\n');

  expect(await client.pipelineRemove('remove-mine')).toEqual({ ok: true });
  expect(fs.existsSync(mine)).toBe(false);
  expect((await client.pipelineList()).rows.some((p) => p.name === 'remove-mine')).toBe(false);
  expect(await client.pipelineRemove('remove-mine')).toEqual({ refused: 'pipelineRemove: no pipeline named «remove-mine»' });
  expect(await client.pipelineRemove('no-such')).toEqual({ refused: 'pipelineRemove: no pipeline named «no-such»' });

  // The project's own definition is refused with the file to edit, and stays where it is.
  expect(await client.pipelineRemove('remove-project', rig.root)).toEqual({
    refused: `pipelineRemove: «remove-project» is not in the person files — remove it in ${projectFile}`,
  });
  expect(fs.existsSync(projectFile)).toBe(true);
});

test('resume clears the pause and advances nextAt past now', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, client } = brainOn(model);
  agentFile('resume-agent');
  personPipeline('resume-lever', 'resume-agent');
  const restore = freeze(UTC_T0);
  let id = '';
  try {
    const added = await client.scheduleAdd({ pipeline: 'resume-lever', cron: '0 * * * *', timezone: 'UTC', project: rig.root, catchUp: 'once' });
    if ('refused' in added) throw new Error(added.refused);
    id = added.id;
    await client.tickSchedules();
    expect(stateOf(id)?.nextAt).toBe('2026-12-04T21:00:00.000Z');

    expect(await client.schedulePause(id)).toEqual({ ok: true });
    await client.tickSchedules();

    // Three days later the person resumes: the next instant is the one after now.
    pipelineClock.now = () => UTC_T0 + 3 * 86_400_000 + 1_800_000;
    expect(await client.scheduleResume(id)).toEqual({ ok: true });
    expect((rig.config.schedules as { disabled?: string[] } | undefined)?.disabled ?? []).not.toContain(id);
    await client.tickSchedules();
    expect(stateOf(id)?.nextAt).toBe(new Date(UTC_T0 + 3 * 86_400_000 + 3_600_000).toISOString());
  } finally {
    restore();
  }
  expect(readRuns(`schedule:${id}`)).toHaveLength(0);
});

test('a pause that spans an outage does not replay the paused span under catchUp once', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, client } = brainOn(model);
  agentFile('outage-agent');
  personPipeline('outage-lever', 'outage-agent');
  let launches = 0;
  const launch = () => { launches++; return { ok: true as const, sessionId: 'ses_outage' }; };
  const before = engineOn(rig.config, launch);
  const restore = freeze(UTC_T0);
  let id = '';
  try {
    const added = await client.scheduleAdd({ pipeline: 'outage-lever', cron: '0 * * * *', timezone: 'UTC', project: rig.root, catchUp: 'once' });
    if ('refused' in added) throw new Error(added.refused);
    id = added.id;
    await before.tick();
    await client.schedulePause(id);
    // One tick while paused records the pause in the state; then the daemon is down for
    // three days and the person resumes before it comes back, as a fresh process.
    await before.tick();
    const after = engineOn(rig.config, launch);
    pipelineClock.now = () => UTC_T0 + 3 * 86_400_000 + 1_800_000;
    await client.scheduleResume(id);
    await after.tick();
    expect(launches).toBe(0);
    expect(stateOf(id)?.nextAt).toBe(new Date(UTC_T0 + 3 * 86_400_000 + 3_600_000).toISOString());
    expect(stateOf(id)?.pausedAt).toBeUndefined();
    // The first slot after now fires normally.
    pipelineClock.now = () => UTC_T0 + 3 * 86_400_000 + 3_600_000;
    await after.tick();
  } finally {
    restore();
  }
  expect(launches).toBe(1);
  expect(readRuns(`schedule:${id}`)).toHaveLength(0);
});

test('an entry with enabled: false is off in the file even when the list is empty', async () => {
  const { project, config } = scheduleProject('fa-file-off-');
  agentFile('file-off-agent');
  personPipeline('file-off', 'file-off-agent');
  const origin = { kind: 'person' as const, path: schedulesFilePath() };
  appendPersonEntry({ id: 'file-off', pipeline: 'file-off', cron: '0 * * * *', timezone: 'UTC', enabled: false, project, origin });
  let launches = 0;
  const engine = engineOn(config, () => { launches++; return { ok: true, sessionId: 'ses_file_off' }; });
  const restore = freeze(UTC_T0);
  try {
    await engine.tick();
    pipelineClock.now = () => UTC_T0 + 3_600_000;
    await engine.tick();
  } finally {
    restore();
  }
  expect(launches).toBe(0);
  expect(listEntries({ config }).find((e) => e.id === 'file-off')?.off).toBe('file');
  // Naming the id in the person's list does not change which lever turned it off.
  const named = { ...config, schedules: { disabled: ['file-off'] } };
  expect(listEntries({ config: named }).find((e) => e.id === 'file-off')?.off).toBe('file');
});

test('a pause lays its mark once and an off tick that changes nothing writes no state', async () => {
  const { project, config } = scheduleProject('fa-mark-once-');
  agentFile('mark-once-agent');
  personPipeline('mark-once', 'mark-once-agent');
  let launches = 0;
  const restore = freeze(UTC_T0);
  let id = '';
  try {
    id = addOn(config, { pipeline: 'mark-once', cron: '0 * * * *', timezone: 'UTC', project, catchUp: 'once' });
    // A config whose own list names the entry: the engine reads it at the door.
    const paused = { ...config, schedules: { disabled: [id] } };
    const on = engineOn(paused, () => { launches++; return { ok: true, sessionId: 'ses_mark_once' }; });
    await on.tick();
    expect(stateOf(id)?.pausedAt).toBe(new Date(UTC_T0).toISOString());
    expect(stateOf(id)?.nextAt).toBe('2026-12-04T21:00:00.000Z');

    // A later off tick with the planned instant still ahead changes nothing: the state
    // file keeps its bytes and its timestamp.
    const stateFile = scheduleStatePath();
    fs.utimesSync(stateFile, new Date(1000), new Date(1000));
    const before = fs.readFileSync(stateFile, 'utf8');
    pipelineClock.now = () => UTC_T0 + 30_000;
    await on.tick();
    expect(fs.statSync(stateFile).mtimeMs).toBe(1000);
    expect(fs.readFileSync(stateFile, 'utf8')).toBe(before);
    expect(stateOf(id)?.pausedAt).toBe(new Date(UTC_T0).toISOString());
  } finally {
    restore();
  }
  expect(launches).toBe(0);
});

test('a paused at whose moment passes while off is spent on resume, and one resumed before the moment fires', async () => {
  const { project, config } = scheduleProject('fa-paused-at-');
  agentFile('paused-at-agent');
  personPipeline('paused-at', 'paused-at-agent');
  let launches = 0;
  const launch = () => { launches++; return { ok: true as const, sessionId: 'ses_paused_at' }; };
  const restore = freeze(UTC_T0);
  let spentId = '';
  try {
    // Paused across its one moment: on resume it is spent and fires nothing, catchUp or not.
    spentId = addOn(config, { pipeline: 'paused-at', at: '2026-12-04T21:00:00Z', project, catchUp: 'once' });
    await engineOn(config, launch).tick();
    const offConfig = { ...config, schedules: { disabled: [spentId] } };
    await engineOn(offConfig, launch).tick();
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 30_000;
    await engineOn(offConfig, launch).tick();
    expect(stateOf(spentId)).toMatchObject({ nextAt: null, spent: true });
    await engineOn(config, launch).tick();
    expect(stateOf(spentId)).toMatchObject({ nextAt: null, spent: true });
    expect(stateOf(spentId)?.pausedAt).toBeUndefined();
    expect(launches).toBe(0);

    // Paused and resumed before its moment: it still fires at that moment.
    const liveId = addOn(config, { pipeline: 'paused-at', at: '2026-12-05T21:00:00Z', project });
    await engineOn(config, launch).tick();
    const offLive = { ...config, schedules: { disabled: [liveId] } };
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 600_000;
    await engineOn(offLive, launch).tick();
    expect(stateOf(liveId)?.pausedAt).toBeDefined();
    await engineOn(config, launch).tick();
    expect(stateOf(liveId)?.pausedAt).toBeUndefined();
    expect(stateOf(liveId)?.nextAt).toBe('2026-12-05T21:00:00.000Z');
    pipelineClock.now = () => Date.parse('2026-12-05T21:00:00.000Z');
    await engineOn(config, launch).tick();
    expect(launches).toBe(1);
  } finally {
    restore();
  }
  expect(stateOf(spentId)?.pausedAt).toBeUndefined();
  expect(readRuns(`schedule:${spentId}`)).toHaveLength(0);
});

test('pause and resume hold the id to the entry-id grammar on the local path', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, client } = brainOn(model);
  for (const [bad, why] of [['', 'an id is required'], ['   ', 'an id is required'], ['morning digest', 'not an id'], ['a/b', 'not an id'], ['x\ny', 'not an id'], ['x'.repeat(5000), 'too long']] as const) {
    const paused = await client.schedulePause(bad);
    if (!('refused' in paused)) throw new Error(`pause accepted the id «${bad.slice(0, 20)}»`);
    expect(paused.refused).toContain(why);
    const resumed = await client.scheduleResume(bad);
    if (!('refused' in resumed)) throw new Error(`resume accepted the id «${bad.slice(0, 20)}»`);
    expect(resumed.refused).toContain(why);
  }
  expect(rig.config.schedules).toBeUndefined();
  expect(fs.existsSync(path.join(hostStateDir(), 'config.local.json'))).toBe(false);
  // A padded valid id is trimmed, and the list carries the id alone.
  expect(await client.schedulePause(' morning-digest ')).toEqual({ ok: true });
  expect(rig.config.schedules).toEqual({ disabled: ['morning-digest'] });
  expect(await client.scheduleResume(' morning-digest ')).toEqual({ ok: true });
  expect(rig.config.schedules).toEqual({ disabled: [] });
});

test('one id rule — grammar and length — holds for add, the file read and pause', async () => {
  const { project, config } = scheduleProject('fa-id-rule-');
  agentFile('id-rule-agent');
  personPipeline('id-rule', 'id-rule-agent');
  const long = 'a'.repeat(65);
  const longest = 'a'.repeat(64);

  // scheduleAdd refuses a 65-character id with the length named, and accepts 64.
  const added = scheduleAdd({ config: () => config }, { id: long, pipeline: 'id-rule', cron: '0 * * * *', timezone: 'UTC', project });
  if (!('refused' in added)) throw new Error('a 65-character id was added');
  expect(added.refused).toContain('too long');
  expect(added.refused).toContain('65 characters');
  const okId = addOn(config, { id: longest, pipeline: 'id-rule', cron: '0 * * * *', timezone: 'UTC', project });
  expect(okId).toBe(longest);
  expect(listEntries({ config }).map((e) => e.id)).toContain(longest);

  // A hand-written 65-character id is an error line naming the length, never a working entry.
  appendPersonEntry({ id: 'beside-it', pipeline: 'id-rule', cron: '0 4 * * *', timezone: 'UTC', origin: { kind: 'person', path: schedulesFilePath() } });
  fs.appendFileSync(schedulesFilePath(), `- id: ${long}\n  pipeline: id-rule\n  cron: "0 5 * * *"\n  timezone: UTC\n`);
  const read = readScheduleFiles();
  expect(read.entries.map((e) => e.id)).not.toContain(long);
  expect(read.errors.some((e) => e.message.includes('too long') && e.message.includes('65 characters'))).toBe(true);
  // A write refuses the same id, by the same rule.
  expect(() => appendPersonEntry({ id: long, pipeline: 'id-rule', cron: '0 6 * * *', timezone: 'UTC', origin: { kind: 'person', path: schedulesFilePath() } }))
    .toThrow(/too long/);

  // pause and resume refuse it with the same wording and accept the 64-character id.
  const refusedPause = schedulePause({ ...config }, long);
  if (!('refused' in refusedPause)) throw new Error('pause accepted a 65-character id');
  expect(refusedPause.refused).toBe(`schedulePause: the id «${long.slice(0, 40)}…» is too long — 65 characters, at most 64`);
  const refusedResume = scheduleResume({ ...config }, long);
  if (!('refused' in refusedResume)) throw new Error('resume accepted a 65-character id');
  expect(refusedResume.refused).toContain('too long');
  const live = { ...config };
  expect(schedulePause(live, longest)).toEqual({ ok: true });
  expect(scheduleResume(live, longest)).toEqual({ ok: true });
});

test('a slot that finds the lane full leaves nextAt unmoved and the backlog packs into one run', async () => {
  const { project, config } = scheduleProject('fa-lane-');
  agentFile('lane-agent');
  personPipeline('lane', 'lane-agent');
  let launches = 0;
  // The default lane holds two runs: at two active, a slot finds it full.
  let active = 2;
  const engine = engineOn(config, () => { launches++; return { ok: true, sessionId: 'ses_lane' }; }, { activeCount: () => active });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    id = addOn(config, { pipeline: 'lane', cron: '0 * * * *', timezone: 'UTC', project, catchUp: 'once' });
    await engine.tick();
    // Three slots come due while the lane is full: every tick leaves nextAt where it was
    // and records nothing.
    for (const at of [UTC_T0 + 3_600_000 + 30_000, UTC_T0 + 2 * 3_600_000 + 30_000, UTC_T0 + 3 * 3_600_000 + 30_000]) {
      pipelineClock.now = () => at;
      await engine.tick();
      expect(stateOf(id)?.nextAt).toBe('2026-12-04T21:00:00.000Z');
    }
    expect(launches).toBe(0);
    expect(readRuns(`schedule:${id}`)).toHaveLength(0);
    // The lane frees: one run covers the whole backlog.
    active = 0;
    pipelineClock.now = () => UTC_T0 + 3 * 3_600_000 + 40_000;
    await engine.tick();
  } finally {
    restore();
  }
  // The one run covers every instant the backlog held, and the state steps past them.
  expect(launches).toBe(1);
  expect(stateOf(id)?.nextAt).toBe('2026-12-05T00:00:00.000Z');
});

test('a busy lane keeps a slot older than the grace while the daemon ticks', async () => {
  const { project, config } = scheduleProject('fa-busy-');
  agentFile('busy-agent');
  personPipeline('busy', 'busy-agent');
  const launched: PipelineLaunchSpec[] = [];
  // The default lane holds two runs: at two active, a slot finds it full.
  let active = 2;
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true as const, sessionId: 'ses_busy' }; }, { activeCount: () => active });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    // No catch-up: the lane is busy, not the machine asleep.
    id = addOn(config, { pipeline: 'busy', cron: '0 * * * *', timezone: 'UTC', project });
    await engine.tick();
    // The daemon ticks throughout: just before the slot, then every three minutes past it,
    // and every one of those ticks finds the lane full. Only the tick that finds the lane
    // full is a wait — a slot late because of the lane is never dropped as a missed one.
    const slot = UTC_T0 + 3_600_000;
    for (const at of [slot - 60_000, slot + 30_000, slot + 3 * 60_000 + 30_000, slot + 6 * 60_000 + 30_000, slot + 9 * 60_000 + 30_000]) {
      pipelineClock.now = () => at;
      await engine.tick();
      expect(stateOf(id)?.nextAt).toBe('2026-12-04T21:00:00.000Z');
    }
    expect(launched).toHaveLength(0);
    expect(readRuns(`schedule:${id}`)).toHaveLength(0);
    // Ten minutes past the slot the lane frees: ONE run covers it, at the slot's own key.
    active = 0;
    pipelineClock.now = () => slot + 10 * 60_000;
    await engine.tick();
  } finally {
    restore();
  }
  expect(launched).toHaveLength(1);
  expect(launched[0]!.dedupeKey).toBe(`schedule:${id}@2026-12-04T21:00:00.000Z`);
  expect(stateOf(id)?.nextAt).toBe('2026-12-04T22:00:00.000Z');
});

test('a slot skipped because its pipeline is disabled advances nextAt past it', async () => {
  const { project, config: base } = scheduleProject('fa-disabled-');
  agentFile('disabled-agent');
  personPipeline('disabled-one', 'disabled-agent');
  const config = { ...base, pipelines: { disabled: ['disabled-one'] } };
  let launches = 0;
  const engine = engineOn(config, () => { launches++; return { ok: true, sessionId: 'ses_disabled' }; });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    id = addOn(config, { pipeline: 'disabled-one', cron: '0 * * * *', timezone: 'UTC', project });
    await engine.tick();
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 30_000;
    await engine.tick();
  } finally {
    restore();
  }
  expect(launches).toBe(0);
  // The pipeline is off, not busy: no ledger row, no waiting, the slot is behind it.
  expect(readRuns(`schedule:${id}`)).toHaveLength(0);
  expect(stateOf(id)?.nextAt).toBe('2026-12-04T22:00:00.000Z');
});

test('at fires once, stays in the file and is spent in the state', async () => {
  const { project, config } = scheduleProject('fa-at-');
  agentFile('at-agent');
  personPipeline('at-one', 'at-agent');
  const launched: PipelineLaunchSpec[] = [];
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true, sessionId: 'ses_at' }; });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    id = addOn(config, { pipeline: 'at-one', at: '2026-12-04T21:00:00Z', project });
    await engine.tick();
    expect(launched).toHaveLength(0);
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 30_000;
    await engine.tick();
    expect(launched).toHaveLength(1);
    expect(launched[0]!.dedupeKey).toBe(`schedule:${id}@2026-12-04T21:00:00.000Z`);
    // A second tick at the same instant fires nothing: the one-shot is spent.
    await engine.tick();
    expect(launched).toHaveLength(1);
  } finally {
    restore();
  }
  expect(stateOf(id)).toEqual({ nextAt: null, spent: true });
  // The entry stays in the file, and the list shows it spent.
  expect(readScheduleFiles().entries.map((e) => e.id)).toContain(id);
  expect(listEntries().find((e) => e.id === id)?.nextAt).toBeNull();
});

test('an at passed while the host was down fires once with catchUp once, never without it', async () => {
  const { project, config } = scheduleProject('fa-at-catchup-');
  agentFile('at-catchup-agent');
  personPipeline('at-catchup', 'at-catchup-agent');
  personPipeline('at-plain', 'at-catchup-agent');
  const launched: PipelineLaunchSpec[] = [];
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true, sessionId: 'ses_atc' }; });

  const restore = freeze(UTC_T0);
  let withCatchUp = '';
  let without = '';
  try {
    withCatchUp = addOn(config, { pipeline: 'at-catchup', at: '2026-12-04T21:00:00Z', project, catchUp: 'once' });
    without = addOn(config, { pipeline: 'at-plain', at: '2026-12-04T21:00:00Z', project });
    await engine.tick();
    pipelineClock.now = () => UTC_T0 + 3 * 86_400_000;
    await engine.tick();
  } finally {
    restore();
  }
  expect(launched.map((s) => s.source)).toEqual([{ kind: 'schedule', id: withCatchUp }]);
  expect(launched[0]!.caughtUp).toBe(true);
  expect(launched[0]!.dedupeKey).toBe(`schedule:${withCatchUp}@2026-12-04T21:00:00.000Z`);
  // The one that opted into no catch-up is spent without firing a run.
  expect(stateOf(without)).toEqual({ nextAt: null, spent: true });
  expect(stateOf(withCatchUp)).toEqual({ nextAt: null, spent: true });
});

test('an at edited to a later moment waits for the new moment', async () => {
  const { project, config } = scheduleProject('fa-at-moved-');
  agentFile('at-moved-agent');
  personPipeline('at-moved', 'at-moved-agent');
  const launched: PipelineLaunchSpec[] = [];
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true as const, sessionId: 'ses_atm' }; });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    id = addOn(config, { pipeline: 'at-moved', at: '2026-12-04T21:00:00Z', project });
    await engine.tick();
    // The person moves the moment to 23:00 in the file: the state still plans the old
    // 21:00, which is now behind the clock.
    writePersonEntries(readScheduleFiles().entries.map((e) => (e.id === id ? { ...e, at: '2026-12-04T23:00:00Z' } : e)));
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 30_000;
    await engine.tick();
    // Nothing fires early — not even under the new moment's claim: the state follows the
    // file to the moment the entry now names.
    expect(launched).toHaveLength(0);
    expect(stateOf(id)?.nextAt).toBe('2026-12-04T23:00:00.000Z');
    expect(readDedupe().filter((r) => r.sourceKey === `schedule:${id}`)).toHaveLength(0);
    pipelineClock.now = () => UTC_T0 + 3 * 3_600_000 + 30_000;
    await engine.tick();
  } finally {
    restore();
  }
  expect(launched).toHaveLength(1);
  expect(launched[0]!.dedupeKey).toBe(`schedule:${id}@2026-12-04T23:00:00.000Z`);
  expect(stateOf(id)).toEqual({ nextAt: null, spent: true });
});

test('a spent at edited to a later moment is live again', async () => {
  const { project, config } = scheduleProject('fa-at-again-');
  agentFile('at-again-agent');
  personPipeline('at-again', 'at-again-agent');
  const launched: PipelineLaunchSpec[] = [];
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true as const, sessionId: 'ses_ata' }; });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    id = addOn(config, { pipeline: 'at-again', at: '2026-12-04T21:00:00Z', project });
    await engine.tick();
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 30_000;
    await engine.tick();
    expect(launched).toHaveLength(1);
    expect(stateOf(id)).toEqual({ nextAt: null, spent: true });
    // The person moves the one-shot to 23:00: the spent mark was about the old moment.
    writePersonEntries(readScheduleFiles().entries.map((e) => (e.id === id ? { ...e, at: '2026-12-04T23:00:00Z' } : e)));
    pipelineClock.now = () => UTC_T0 + 2 * 3_600_000;
    await engine.tick();
    expect(stateOf(id)).toEqual({ nextAt: '2026-12-04T23:00:00.000Z' });
    expect(launched).toHaveLength(1);
    pipelineClock.now = () => UTC_T0 + 3 * 3_600_000 + 30_000;
    await engine.tick();
  } finally {
    restore();
  }
  expect(launched).toHaveLength(2);
  expect(launched[1]!.dedupeKey).toBe(`schedule:${id}@2026-12-04T23:00:00.000Z`);
  expect(stateOf(id)).toEqual({ nextAt: null, spent: true });
});

test('the launch goes through the door with the entry\'s own project on the caller', async () => {
  const { project, config } = scheduleProject('fa-door-');
  agentFileVersioned('door-agent');
  personPipeline('door-one', 'door-agent', [
    'seed: Tidy the cache.',
    'args:',
    '  version:',
    '    type: string',
    '    required: true',
  ]);
  const launched: PipelineLaunchSpec[] = [];
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true, sessionId: 'ses_door' }; });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    id = addOn(config, { pipeline: 'door-one', cron: '0 * * * *', timezone: 'UTC', project, args: { version: '1.2.3' }, dryRun: true });
    await engine.tick();
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 30_000;
    await engine.tick();
  } finally {
    restore();
  }
  expect(launched).toHaveLength(1);
  expect(launched[0]).toMatchObject({
    pipeline: 'door-one',
    project: realProject(project),
    params: { version: '1.2.3' },
    dryRun: true,
    dedupeKey: `schedule:${id}@2026-12-04T21:00:00.000Z`,
    source: { kind: 'schedule', id },
    draft: 'Tidy the cache.',
  });
  expect(launched[0]!.facts?.map((f) => f.label)).toEqual(['planned']);
});

test('the door reads the entry\'s project as its own cwd', async () => {
  const { project, config } = scheduleProject('fa-cwd-');
  // The definition and the agent file live in the project's own `.flow-assist`: read only
  // when the door's cwd is the entry's project.
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  const agents = path.join(project, '.flow-assist', 'agents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, 'cwd-agent.md'), '---\ndescription: cwd\nauto: reads\nwrites: ask\n---\nTidy.\n');
  const definitions = path.join(project, '.flow-assist', 'pipelines');
  fs.mkdirSync(definitions, { recursive: true });
  fs.writeFileSync(path.join(definitions, 'cwd-pipeline.yaml'), 'description: cwd\nagent: cwd-agent\n');
  const launched: PipelineLaunchSpec[] = [];
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true as const, sessionId: 'ses_cwd' }; });

  const restore = freeze(UTC_T0);
  try {
    addOn(config, { pipeline: 'cwd-pipeline', cron: '0 * * * *', timezone: 'UTC', project });
    await engine.tick();
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 30_000;
    await engine.tick();
  } finally {
    restore();
  }
  expect(launched).toHaveLength(1);
  expect(launched[0]).toMatchObject({ pipeline: 'cwd-pipeline', project: realProject(project) });
});

test('an entry with no project runs without one and plans its facts the same way', async () => {
  const { config } = scheduleProject('fa-noproj-');
  agentFile('noproj-agent');
  personPipeline('noproj', 'noproj-agent');
  const launched: PipelineLaunchSpec[] = [];
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true, sessionId: 'ses_noproj' }; });

  const restore = freeze(UTC_T0);
  try {
    addOn(config, { pipeline: 'noproj', cron: '0 * * * *', timezone: 'UTC' });
    await engine.tick();
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 30_000;
    await engine.tick();
  } finally {
    restore();
  }
  expect(launched).toHaveLength(1);
  // No project on the entry, none on the launch: the run starts in the shell's default
  // directory, and the spec says so by carrying no `project`.
  expect(launched[0]!.project).toBeUndefined();
});

test('a person\'s state written while the tick runs survives the tick\'s own write', async () => {
  const { project, config } = scheduleProject('fa-state-race-');
  agentFile('race-agent');
  personPipeline('race-first', 'race-agent');
  personPipeline('race-second', 'race-agent');
  let other = '';
  const engine = engineOn(config, () => {
    // Another writer lays a state on the entry this tick did not touch: it must survive
    // the tick's own state write.
    writeScheduleState({ ...readScheduleState().states, [other]: { nextAt: '2027-01-01T00:00:00.000Z' } });
    return { ok: true as const, sessionId: 'ses_race' };
  });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    id = addOn(config, { pipeline: 'race-first', cron: '0 * * * *', timezone: 'UTC', project });
    other = addOn(config, { pipeline: 'race-second', cron: '0 4 * * *', timezone: 'UTC', project });
    await engine.tick();
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 30_000;
    await engine.tick();
  } finally {
    restore();
  }
  expect(stateOf(other)?.nextAt).toBe('2027-01-01T00:00:00.000Z');
  expect(stateOf(id)?.nextAt).toBe('2026-12-04T22:00:00.000Z');
  // Both entries are still in the person's file.
  expect(readScheduleFiles().entries.map((e) => e.id).sort()).toEqual([id, other].sort());
});

test('an unreadable schedule file silences the tick and says so once', async () => {
  const { config } = scheduleProject('fa-unreadable-');
  const log: string[] = [];
  let launches = 0;
  const engine = engineOn(config, () => { launches++; return { ok: true, sessionId: 'ses_unreadable' }; }, { log });
  fs.writeFileSync(schedulesFilePath(), 'cron: [\n', { mode: 0o600 });
  await engine.tick();
  await engine.tick();
  await engine.tick();
  expect(launches).toBe(0);
  // One line while the file is unread — never one per tick, and never an empty file.
  const said = log.filter((line) => line.includes('cannot be read'));
  expect(said).toHaveLength(1);
  expect(said[0]).toContain(schedulesFilePath());
  // The list refuses too: an unreadable file is never shown as no entries.
  expect(() => listEntries()).toThrow(/cannot be read/);
});

test('an unreadable state silences the tick and says so once', async () => {
  const { project, config } = scheduleProject('fa-unreadable-state-');
  agentFile('unreadable-state-agent');
  personPipeline('unreadable-state', 'unreadable-state-agent');
  const log: string[] = [];
  let launches = 0;
  const engine = engineOn(config, () => { launches++; return { ok: true, sessionId: 'ses_us' }; }, { log });

  const restore = freeze(UTC_T0);
  try {
    addOn(config, { pipeline: 'unreadable-state', cron: '0 * * * *', timezone: 'UTC', project });
    fs.writeFileSync(scheduleStatePath(), '{ not the state\n', { mode: 0o600 });
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 30_000;
    await engine.tick();
    await engine.tick();
  } finally {
    restore();
  }
  expect(launches).toBe(0);
  const said = log.filter((line) => line.includes('cannot be read'));
  expect(said).toHaveLength(1);
  expect(said[0]).toContain(scheduleStatePath());
});

test('an unreadable dedupe registry silences the tick and says so once', async () => {
  const { project, config } = scheduleProject('fa-unreadable-dedupe-');
  agentFile('unreadable-dedupe-agent');
  personPipeline('unreadable-dedupe', 'unreadable-dedupe-agent');
  const log: string[] = [];
  let launches = 0;
  const engine = engineOn(config, () => { launches++; return { ok: true, sessionId: 'ses_ud' }; }, { log });

  // The dedupe file is shared by the tests of this process: it goes back as it was.
  let kept: string | null = null;
  try { kept = fs.readFileSync(dedupePath(), 'utf8'); } catch { /* none yet */ }
  const restore = freeze(UTC_T0);
  try {
    addOn(config, { pipeline: 'unreadable-dedupe', cron: '0 * * * *', timezone: 'UTC', project });
    fs.mkdirSync(path.dirname(dedupePath()), { recursive: true });
    fs.writeFileSync(dedupePath(), '{ not the registry\n', { mode: 0o600 });
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 30_000;
    await engine.tick();
    await engine.tick();
  } finally {
    if (kept === null) fs.rmSync(dedupePath(), { force: true });
    else fs.writeFileSync(dedupePath(), kept, { mode: 0o600 });
    restore();
  }
  expect(launches).toBe(0);
  const said = log.filter((line) => line.includes('dedupe registry') && line.includes('cannot be read'));
  expect(said).toHaveLength(1);
});

test('a schedule add from the model\'s shell refuses and writes nothing', () => {
  const { project, config } = scheduleProject('fa-modelshell-');
  const file = agentFile('shell-agent');
  personPipeline('shell-one', 'shell-agent');
  process.env[MODEL_SHELL_ENV] = '1';
  try {
    const refused = scheduleAdd({ config: () => config }, { pipeline: 'shell-one', cron: '0 4 * * *', timezone: 'UTC', project });
    if (!('refused' in refused)) throw new Error('a model-run shell added a schedule');
    expect(refused.refused).toContain('cannot add a schedule');
  } finally {
    delete process.env[MODEL_SHELL_ENV];
  }
  expect(readScheduleFiles().entries).toHaveLength(0);
  expect(trustFiles()[agentKey({ path: file, source: { kind: 'person' } })]).toBeUndefined();
});

// The trust record the person's add writes, as the file holds it; none when the file is not
// there.
function trustFiles(): Record<string, unknown> {
  try {
    return (JSON.parse(fs.readFileSync(agentTrustPath(), 'utf8')) as { files?: Record<string, unknown> }).files ?? {};
  } catch {
    return {};
  }
}

test('a refused add writes nothing and records no trust', () => {
  const { project, config } = scheduleProject('fa-add-refused-');
  const file = agentFileWithParams('add-refused-agent');
  personPipeline('add-broken-doc', 'add-refused-agent', ['name: nope']);
  personPipeline('add-names-nothing', 'no-such-agent');
  personPipeline('add-wants-ticket', 'add-refused-agent', [
    'args:',
    '  ticket:',
    '    type: string',
    '    required: true',
  ]);
  const trustKey = agentKey({ path: file, source: { kind: 'person' } });

  // A line that never matches a real date refuses by name.
  const never = scheduleAdd({ config: () => config }, { pipeline: 'add-wants-ticket', cron: '0 0 30 2 *', timezone: 'UTC', project, args: { ticket: 'A' } });
  if (!('refused' in never)) throw new Error('a line that never matches was added');
  expect(never.refused).toContain('never matches');

  // A pipeline that is not there, one whose document is broken and one naming no agent.
  for (const [pipeline, expected] of [['nowhere', 'no pipeline named «nowhere»'], ['add-broken-doc', 'is broken'], ['add-names-nothing', 'names agent file']] as const) {
    const refused = scheduleAdd({ config: () => config }, { pipeline, cron: '0 4 * * *', timezone: 'UTC', project, args: { ticket: 'A' } });
    if (!('refused' in refused)) throw new Error(`a schedule naming ${pipeline} was added`);
    expect(refused.refused).toContain(expected);
  }

  // A missing required argument and an argument the pipeline never declares.
  const missing = scheduleAdd({ config: () => config }, { pipeline: 'add-wants-ticket', cron: '0 4 * * *', timezone: 'UTC', project });
  if (!('refused' in missing)) throw new Error('a schedule with a required argument left empty was added');
  expect(missing.refused).toContain('ticket');
  const unknown = scheduleAdd({ config: () => config }, { pipeline: 'add-wants-ticket', cron: '0 4 * * *', timezone: 'UTC', project, args: { ticket: 'A', owner: 'nobody' } });
  if (!('refused' in unknown)) throw new Error('a schedule took an argument its pipeline never declared');
  expect(unknown.refused).toContain('no argument «owner»');

  // A project outside the shell's roots refuses too.
  const outside = scheduleAdd({ config: () => config }, { pipeline: 'add-wants-ticket', cron: '0 4 * * *', timezone: 'UTC', project: path.dirname(project), args: { ticket: 'A' } });
  if (!('refused' in outside)) throw new Error('a project outside shell.roots was taken');
  expect(outside.refused).toContain('bad project');

  expect(readScheduleFiles().entries).toHaveLength(0);
  expect(trustFiles()[trustKey]).toBeUndefined();
});

test('an accepted add records trust in the pipeline\'s agent file and writes the entry', () => {
  const { project, config } = scheduleProject('fa-add-ok-');
  const file = agentFileWithParams('add-ok-agent');
  personPipeline('add-ok', 'add-ok-agent', [
    'args:',
    '  ticket:',
    '    type: string',
    '    required: true',
    '  version:',
    '    type: string',
    '    required: false',
  ]);
  const added = scheduleAdd({ config: () => config }, {
    pipeline: 'add-ok', cron: '0 4 * * *', timezone: 'Europe/Moscow', project, args: { ticket: 'ABC-9' },
  });
  if ('refused' in added) throw new Error(added.refused);
  expect(trustFiles()[agentKey({ path: file, source: { kind: 'person' } })])
    .toEqual({ agentHash: expect.stringMatching(/^[a-f0-9]{64}$/), scopes: [] });
  const entry = readScheduleFiles().entries.find((e) => e.id === added.id)!;
  expect(entry).toMatchObject({
    pipeline: 'add-ok', cron: '0 4 * * *', timezone: 'Europe/Moscow', project: realProject(project), args: { ticket: 'ABC-9' },
  });

  // A disabled pipeline is not a start: the entry is written and no trust is recorded.
  fs.rmSync(agentTrustPath(), { force: true });
  const offConfig = { ...config, pipelines: { disabled: ['add-ok'] } };
  const off = scheduleAdd({ config: () => offConfig }, { pipeline: 'add-ok', cron: '0 5 * * *', timezone: 'UTC', project, args: { ticket: 'ABC-10' } });
  if ('refused' in off) throw new Error(off.refused);
  expect(trustFiles()).toEqual({});
  expect(readScheduleFiles().entries.map((e) => e.id)).toContain(off.id);
});

test('a plugin\'s agent file gets no trust record', () => {
  const { project, config } = scheduleProject('fa-add-plugin-');
  const plug = plugin('tk', { agents: ['agents/ticket.md'] }, {
    'agents/ticket.md': '---\ndescription: ticket\nauto: reads\nwrites: ask\n---\nWork the ticket.\n',
  });
  personPipeline('add-plugin', 'tk/ticket');
  const added = scheduleAdd({
    config: () => config,
    agentPlugins: () => [plug],
  }, { pipeline: 'add-plugin', cron: '0 4 * * *', timezone: 'UTC', project });
  if ('refused' in added) throw new Error(added.refused);
  expect(readScheduleFiles().entries.map((e) => e.id)).toContain(added.id);
  expect(trustFiles()).toEqual({});
});

test('scheduleRemove takes the entry out of the person\'s file and its state with it', () => {
  const { project, config } = scheduleProject('fa-remove-');
  agentFile('remove-agent');
  personPipeline('remove-one', 'remove-agent');
  const added = scheduleAdd({ config: () => config }, { pipeline: 'remove-one', cron: '0 4 * * *', timezone: 'UTC', project });
  if ('refused' in added) throw new Error(added.refused);
  writeScheduleState({ [added.id]: { nextAt: '2026-12-05T04:00:00.000Z' } });
  expect(scheduleRemove(added.id)).toEqual({ ok: true });
  expect(readScheduleFiles().entries).toHaveLength(0);
  expect(stateOf(added.id)).toBeUndefined();
  const again = scheduleRemove(added.id);
  if (!('refused' in again)) throw new Error('removing an entry that is not there succeeded');
  expect(again.refused).toContain('no schedule entry');
});

test('listEntries reads nextAt from the state, names a broken entry and marks the off ones', () => {
  const { project, config } = scheduleProject('fa-list-');
  agentFile('list-agent');
  agentFileWithParams('list-params-agent');
  personPipeline('list-ok', 'list-agent');
  personPipeline('list-needs', 'list-params-agent', ['args:', '  ticket:', '    type: string', '    required: true']);
  const okId = addOn(config, { pipeline: 'list-ok', cron: '0 * * * *', timezone: 'UTC', project });
  const origin = { kind: 'person' as const, path: schedulesFilePath() };
  appendPersonEntry({ id: 'missing-pipeline', pipeline: 'nowhere', cron: '0 4 * * *', timezone: 'UTC', enabled: true, origin });
  appendPersonEntry({ id: 'missing-arg', pipeline: 'list-needs', cron: '0 4 * * *', timezone: 'UTC', enabled: true, origin });
  appendPersonEntry({ id: 'no-zone', pipeline: 'list-ok', cron: '0 4 * * *', enabled: true, origin });
  appendPersonEntry({ id: 'off-in-file', pipeline: 'list-ok', cron: '0 4 * * *', timezone: 'UTC', enabled: false, origin });
  appendPersonEntry({ id: 'done-one-shot', pipeline: 'list-ok', at: '2026-06-01T09:00:00+03:00', enabled: true, origin });
  writeScheduleState({
    [okId]: { nextAt: '2026-12-05T04:00:00.000Z' },
    'done-one-shot': { nextAt: null, spent: true },
  });

  const rows = listEntries({ config });
  const byId = new Map(rows.map((r) => [r.id, r]));
  expect(byId.get(okId)?.nextAt).toBe('2026-12-05T04:00:00.000Z');
  expect(byId.get(okId)?.broken).toBeUndefined();
  expect(byId.get('missing-pipeline')?.broken).toContain('no pipeline named «nowhere»');
  expect(byId.get('missing-arg')?.broken).toContain('ticket');
  expect(byId.get('no-zone')?.broken).toContain('timezone');
  expect(byId.get('off-in-file')?.off).toBe('file');
  // No state yet is no next instant, never a made-up one.
  expect(byId.get('missing-pipeline')?.nextAt).toBeNull();
  // A spent one-shot carries `spent`, so a null nextAt reads as done, not as unplanned.
  expect(byId.get('done-one-shot')?.nextAt).toBeNull();
  expect(byId.get('done-one-shot')?.spent).toBe(true);
  expect(byId.get('missing-pipeline')?.spent).toBeUndefined();
});

test('a covered slot is marked before its run drives and never re-fires', async () => {
  const { project, config } = scheduleProject('fa-mark-first-');
  agentFile('mark-first');
  personPipeline('mark-first', 'mark-first');
  let id = '';
  let launches = 0;
  // What the launch seam could see as it was called, before it answered: the older slots'
  // claims, and whether their own run had started.
  const claimsAtLaunch: Array<{ dedupeKey: string; sessionId: string }> = [];
  const runsAtLaunch: RunRow[] = [];
  const engine = engineOn(config, (spec) => {
    launches++;
    const sourceKey = `schedule:${id}`;
    for (const iso of ['2026-12-04T21:00:00.000Z', '2026-12-04T22:00:00.000Z']) {
      const key = `schedule:${id}@${iso}`;
      const rec = readDedupe().find((r) => r.sourceKey === sourceKey && r.dedupeKey === key);
      claimsAtLaunch.push({ dedupeKey: key, sessionId: rec?.sessionId ?? 'missing' });
    }
    runsAtLaunch.push(...readRuns(sourceKey));
    // The run's own claim, written by the driver's launch before its first turn.
    recordDedupeMany([{
      dedupeKey: spec.dedupeKey, sourceKey, sessionId: 'ses_recorded',
      at: new Date(UTC_T0 + 3 * 3_600_000 + 60_000).toISOString(),
    }]);
    return { ok: true as const, sessionId: 'ses_recorded' };
  });

  const restore = freeze(UTC_T0);
  try {
    id = addOn(config, { pipeline: 'mark-first', cron: '0 * * * *', timezone: 'UTC', project, catchUp: 'once' });
    await engine.tick();
    pipelineClock.now = () => UTC_T0 + 3 * 3_600_000 + 60_000;
    await engine.tick();

    const sourceKey = `schedule:${id}`;
    // BEFORE the launch answered: both older instants were claimed under the covering
    // run's own key, and neither had a run row of its own.
    expect(claimsAtLaunch).toEqual([
      { dedupeKey: `schedule:${id}@2026-12-04T21:00:00.000Z`, sessionId: `schedule:${id}@2026-12-04T23:00:00.000Z` },
      { dedupeKey: `schedule:${id}@2026-12-04T22:00:00.000Z`, sessionId: `schedule:${id}@2026-12-04T23:00:00.000Z` },
    ]);
    expect(runsAtLaunch).toHaveLength(0);
    // AFTER it answered, the claims name the real session (the crash-recovery stamp), and
    // the run's own instant belongs to that session too.
    const covered = readDedupe().filter((r) => r.sourceKey === sourceKey);
    expect(covered).toHaveLength(3);
    expect(covered.every((r) => r.sessionId === 'ses_recorded')).toBe(true);

    // A crash between the fire and the state's write presents the same window again;
    // every slot is covered, so nothing fires a second time.
    writeScheduleState({ ...readScheduleState().states, [id]: { nextAt: '2026-12-04T21:00:00.000Z' } });
    await engine.tick();
    expect(launches).toBe(1);
    expect(readRuns(sourceKey)).toHaveLength(0);
    expect(stateOf(id)?.nextAt).toBe('2026-12-05T00:00:00.000Z');
  } finally {
    restore();
  }
});

test('a rehearsal slot covered by a real claim still fires and leaves the claim as it was', async () => {
  const { project, config } = scheduleProject('fa-rehearse-claim-');
  agentFile('rehearse-claim-agent');
  personPipeline('rehearse-claim', 'rehearse-claim-agent');
  const launched: PipelineLaunchSpec[] = [];
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true as const, sessionId: 'ses_rehearse_claim' }; });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    id = addOn(config, { pipeline: 'rehearse-claim', cron: '0 * * * *', timezone: 'UTC', project, dryRun: true });
    await engine.tick();
    const sourceKey = `schedule:${id}`;
    const slotKey = `${sourceKey}@2026-12-04T21:00:00.000Z`;
    // A real run already holds the 21:00 slot: a rehearsal reads no claim, so it is not
    // blocked by it, and it spends none.
    recordDedupe({ dedupeKey: slotKey, sourceKey, sessionId: 'ses_real', at: new Date(UTC_T0 + 3_600_000).toISOString() });
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 30_000;
    await engine.tick();
    // The real claim is untouched: the same session, and no claim of the rehearsal's own.
    const claims = readDedupe().filter((r) => r.sourceKey === sourceKey);
    expect(claims).toHaveLength(1);
    expect(claims[0]!.dedupeKey).toBe(slotKey);
    expect(claims[0]!.sessionId).toBe('ses_real');
    expect(stateOf(id)?.nextAt).toBe('2026-12-04T22:00:00.000Z');
  } finally {
    restore();
  }
  expect(launched).toHaveLength(1);
  expect(launched[0]).toMatchObject({ pipeline: 'rehearse-claim', dryRun: true, dedupeKey: `schedule:${id}@2026-12-04T21:00:00.000Z` });
});

test('a rehearsal catch-up fires its one run and writes no reservation for the packed instants', async () => {
  const { project, config } = scheduleProject('fa-rehearse-catchup-');
  agentFile('rehearse-catchup-agent');
  personPipeline('rehearse-catchup', 'rehearse-catchup-agent');
  const launched: PipelineLaunchSpec[] = [];
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true as const, sessionId: 'ses_rehearse_catchup' }; });

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    id = addOn(config, { pipeline: 'rehearse-catchup', cron: '0 * * * *', timezone: 'UTC', project, catchUp: 'once', dryRun: true });
    await engine.tick();
    // Three hours later: the 21:00, 22:00 and 23:00 slots pack into one catch-up run.
    pipelineClock.now = () => UTC_T0 + 3 * 3_600_000 + 30_000;
    await engine.tick();
    expect(readDedupe().filter((r) => r.sourceKey === `schedule:${id}`)).toHaveLength(0);
    expect(stateOf(id)?.nextAt).toBe('2026-12-05T00:00:00.000Z');
  } finally {
    restore();
  }
  expect(launched).toHaveLength(1);
  expect(launched[0]).toMatchObject({ pipeline: 'rehearse-catchup', dryRun: true, caughtUp: true });
  expect(launched[0]!.facts?.filter((f) => f.label === 'planned')).toHaveLength(3);
});

test('a hundred missed slots cost one dedupe read', async () => {
  const { project, config } = scheduleProject('fa-reads-');
  agentFile('reads-many');
  personPipeline('reads-many', 'reads-many');
  let reads = 0;
  let readsAtLaunch = -1;
  const engine = engineOn(config, () => {
    readsAtLaunch = reads;
    return { ok: true as const, sessionId: 'ses_reads' };
  });
  // The dedupe registry's own reads, counted at the syscall: the walk asks it once,
  // however many slots a sleep brought due.
  const originalRead = fs.readFileSync;
  const counting = ((file: unknown, ...rest: unknown[]) => {
    if (String(file) === dedupePath()) reads++;
    return (originalRead as unknown as (f: unknown, ...r: unknown[]) => unknown)(file, ...rest);
  }) as unknown as typeof fs.readFileSync;
  (fs as unknown as { readFileSync: typeof fs.readFileSync }).readFileSync = counting;

  const restore = freeze(UTC_T0);
  try {
    addOn(config, { pipeline: 'reads-many', cron: '*/1 * * * *', timezone: 'UTC', project, catchUp: 'once' });
    await engine.tick();
    // The anchoring tick is not what this counts: only the tick that walks the window.
    reads = 0;
    // A hundred one-minute slots missed: the old walk read the whole file for each.
    pipelineClock.now = () => UTC_T0 + 100 * 60_000;
    await engine.tick();
  } finally {
    (fs as unknown as { readFileSync: typeof fs.readFileSync }).readFileSync = originalRead;
    restore();
  }
  // At the launch seam: the walk's one snapshot read, and the one read inside the
  // reservations' write. Never one read per slot.
  expect(readsAtLaunch).toBeGreaterThanOrEqual(1);
  expect(readsAtLaunch).toBeLessThanOrEqual(2);
});

test('a pruned key may not twin a live run', async () => {
  const { config } = scheduleProject('fa-prune-');
  const sourceKey = 'schedule:prune-live';
  const now = Date.parse('2026-12-04T20:00:00.000Z');
  const old = new Date(now - RETENTION_MS - 60_000).toISOString();
  const openKey = `${sourceKey}@2026-11-01T00:00:00.000Z`;
  const doneKey = `${sourceKey}@2026-11-02T00:00:00.000Z`;
  const reservedKey = `${sourceKey}@2026-10-31T00:00:00.000Z`;
  recordDedupeMany([
    { dedupeKey: openKey, sourceKey, sessionId: 'ses_open', at: old },
    { dedupeKey: doneKey, sourceKey, sessionId: 'ses_done', at: old },
    // An older slot the open run covers: it names the run through `runKey`.
    { dedupeKey: reservedKey, sourceKey, sessionId: 'ses_open', runKey: openKey, at: old },
  ]);
  // The open run left a row with no verdict: its guard must survive the retention pass.
  appendRun({ sourceKey, dedupeKey: openKey, startedAt: old, deferrals: [] }, 200);
  appendRun({ sourceKey, dedupeKey: doneKey, startedAt: old, endedAt: old, verdict: 'outcome', outcomeStatus: 'done', deferrals: [] }, 200);

  const engine = engineOn(config, () => ({ ok: true as const, sessionId: 'ses_none' }));
  const restore = freeze(now);
  try {
    await engine.tick();
  } finally {
    restore();
  }
  const keys = readDedupe().filter((r) => r.sourceKey === sourceKey).map((r) => r.dedupeKey).sort();
  expect(keys).toEqual([openKey, reservedKey].sort());
});

test('a dropped tail is counted, never silent', async () => {
  const { project, config } = scheduleProject('fa-window-');
  agentFile('window-cap');
  personPipeline('window-cap', 'window-cap');
  let id = '';
  let facts: PipelineFact[] = [];
  const engine = engineOn(config, (spec) => {
    facts = spec.facts ?? [];
    return { ok: true as const, sessionId: 'ses_window' };
  });

  const restore = freeze(UTC_T0);
  try {
    id = addOn(config, { pipeline: 'window-cap', cron: '*/1 * * * *', timezone: 'UTC', project, catchUp: 'once' });
    await engine.tick();
    // Three days of a one-minute schedule: 4 320 missed slots, beyond the walk's window.
    pipelineClock.now = () => UTC_T0 + 3 * 86_400_000;
    await engine.tick();
  } finally {
    restore();
  }

  const planned = facts.filter((f) => f.label === 'planned');
  expect(planned).toHaveLength(CATCHUP_LINES);
  expect(planned[0]!.text).toContain(new Date(UTC_T0 + 3 * 86_400_000).toISOString());
  const more = facts.filter((f) => f.label === 'more');
  expect(more).toHaveLength(1);
  const total = 3 * 24 * 60;
  // Every missed slot is counted: the page's 20 and the tail, named as dropped.
  expect(more[0]!.text).toBe(`${total - CATCHUP_LINES} more missed slots (the oldest dropped)`);
  // The walk kept the newest window and claimed only those older slots: bounded work, not
  // one permanent record per missed minute.
  const records = readDedupe().filter((r) => r.sourceKey === `schedule:${id}`);
  expect(records).toHaveLength(WINDOW_MAX - 1);
});

test('a throwing launch is recorded as a failure, not a refusal', async () => {
  const { project, config } = scheduleProject('fa-throw-');
  agentFile('throw-launch');
  personPipeline('throw-launch', 'throw-launch');
  const log: string[] = [];
  let id = '';
  const engine = engineOn(config, () => { throw new Error('the brain is gone'); }, { log });

  const restore = freeze(UTC_T0);
  try {
    id = addOn(config, { pipeline: 'throw-launch', cron: '0 * * * *', timezone: 'UTC', project });
    await engine.tick();
    // A tick inside the grace before the slot: the daemon is ticking, not asleep.
    pipelineClock.now = () => UTC_T0 + 3_600_000 - 1_000;
    await engine.tick();
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 1_000;
    await engine.tick();
  } finally {
    restore();
  }

  const rows = readRuns(`schedule:${id}`);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.summary?.startsWith('error:')).toBe(true);
  expect(rows[0]!.summary).toContain('the brain is gone');
  expect(log.some((line) => line.includes('failed') && line.includes('the brain is gone'))).toBe(true);
  expect(log.some((line) => line.includes('refused'))).toBe(false);
});

test('a refused add records no trust in its agent file', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'nothing to do' }]);
  const { rig, client } = brainOn(model);
  const file = agentFile('add-never-matches');
  personPipeline('never-matches', 'add-never-matches');

  // The line names a date that never exists: the add refuses after the point where the
  // old order had already written the trust record.
  const added = await client.scheduleAdd({ pipeline: 'never-matches', cron: '0 0 30 2 *', timezone: 'UTC', project: rig.root });
  if (!('refused' in added)) throw new Error('an impossible line was added');
  expect(added.refused).toContain('never matches');

  expect(trustFiles()[agentKey({ path: file, source: { kind: 'person' } })]).toBeUndefined();
  expect((await client.scheduleList()).some((s) => s.pipeline === 'never-matches')).toBe(false);
});

test('a schedule add records trust in its agent file', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'nothing to do' }]);
  const { rig, client } = brainOn(model);
  const file = agentFile('schedule-trust');
  personPipeline('schedule-trust', 'schedule-trust');

  const added = await client.scheduleAdd({ pipeline: 'schedule-trust', cron: '0 4 * * *', timezone: 'Europe/Moscow', project: rig.root });
  if ('refused' in added) throw new Error(added.refused);
  const record = JSON.parse(fs.readFileSync(agentTrustPath(), 'utf8')) as { files: Record<string, unknown> };
  expect(record.files[`person:${fs.realpathSync(file)}`]).toEqual({ agentHash: expect.stringMatching(/^[a-f0-9]{64}$/), scopes: [] });
  expect((await client.scheduleList()).some((s) => s.id === added.id)).toBe(true);

  // A trust record the state directory refuses refuses the add by name, and writes no
  // entry: the person's act was not recorded, so there is nothing to schedule.
  agentFile('schedule-trust-refused');
  personPipeline('schedule-trust-refused', 'schedule-trust-refused');
  const blocked = `${agentTrustPath()}.${process.pid}.tmp`;
  fs.mkdirSync(blocked, { recursive: true });
  try {
    const refused = await client.scheduleAdd({ pipeline: 'schedule-trust-refused', cron: '0 5 * * *', timezone: 'Europe/Moscow', project: rig.root });
    if (!('refused' in refused)) throw new Error('a schedule was added without its trust record');
    expect(refused.refused).toContain('record');
    expect((await client.scheduleList()).some((s) => s.pipeline === 'schedule-trust-refused')).toBe(false);
  } finally {
    fs.rmSync(blocked, { recursive: true, force: true });
  }
});

test('a refused schedule fire is said aloud, never swallowed', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, client } = brainOn(model);
  const file = agentFile('schedule-refused');
  personPipeline('schedule-refused', 'schedule-refused');

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    const added = await client.scheduleAdd({ pipeline: 'schedule-refused', cron: '0 * * * *', timezone: 'UTC', project: rig.root });
    if ('refused' in added) throw new Error(added.refused);
    id = added.id;
    await client.tickSchedules();
    // A tick inside the grace before the slot: the daemon is ticking, not asleep.
    pipelineClock.now = () => UTC_T0 + 3_600_000 - 1_000;
    await client.tickSchedules();
    // The file changed after the person's act: the recorded hash no longer matches, so a
    // schedule may not run it. The refusal is a row in the schedule's ledger and a log line.
    fs.writeFileSync(file, '---\ndescription: schedule-refused pipeline\nauto: reads\nwrites: ask\n---\nSomething else entirely.\n');
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 1_000;
    await client.tickSchedules();
  } finally {
    restore();
  }
  const rows = (await client.pipelineRuns(`schedule:${id}`)).rows;
  expect(rows).toHaveLength(1);
  expect(rows[0]!.verdict).toBe('cancelled');
  expect(rows[0]!.summary).toContain('refused');
  expect(rows[0]!.summary).toContain('not trusted');
  expect(rows[0]!.dedupeKey).toBe(`schedule:${id}@2026-12-04T21:00:00.000Z`);
  expect(rig.log.some((line) => line.includes('refused') && line.includes('not trusted'))).toBe(true);
  // The model was never asked: a refused fire starts nothing.
  expect(model.requests).toHaveLength(0);
});

test('a catch-up pack keeps its page and counts the rest', () => {
  // 25 hourly slots: the newest 20 are facts, one line counts the other 5.
  const instants = Array.from({ length: 25 }, (_, i) => new Date(UTC_T0 + i * 3_600_000).toISOString());
  const facts = catchupFacts(instants, 'UTC');
  expect(CATCHUP_LINES).toBe(20);
  expect(facts.filter((f) => f.label === 'planned')).toHaveLength(CATCHUP_LINES);
  expect(facts.at(-1)).toEqual({ label: 'more', text: '5 more missed slots' });
  // Newest first: the last planned fact is the newest instant, the first is 20 slots back.
  const planned = facts.filter((f) => f.label === 'planned');
  expect(planned[0]!.text).toContain(instants.at(-1)!);
  expect(planned.at(-1)!.text).toContain(instants.at(-CATCHUP_LINES)!);
});

test('a two-line schedule history lists launches and their verdicts', () => {
  const id = 'history-nightly';
  const rows: RunRow[] = [
    { sourceKey: `schedule:${id}`, dedupeKey: `schedule:${id}@2026-12-04T01:00:00.000Z`, startedAt: '2026-12-03T01:00:01.000Z', endedAt: '2026-12-03T01:02:00.000Z', verdict: 'stopped', deferrals: [] },
    { sourceKey: `schedule:${id}`, dedupeKey: `schedule:${id}@2026-12-04T01:00:00.000Z`, startedAt: '2026-12-04T01:00:01.000Z', endedAt: '2026-12-04T01:02:00.000Z', verdict: 'outcome', outcomeStatus: 'done', summary: 'tidied 3 files', caughtUp: true, deferrals: [] },
  ];
  for (const row of rows) appendRun(row, 200);

  const lines = scheduleHistoryLines(id);
  expect(lines).toHaveLength(2);
  // Newest first, and each line names how its run ended.
  expect(lines[0]).toContain('outcome');
  expect(lines[0]).toContain('done');
  expect(lines[0]).toContain('tidied 3 files');
  expect(lines[0]).toContain('caught up');
  expect(lines[1]).toContain('stopped');
});

test('history treats a key with a recovered verdict as closed, never open', () => {
  const id = 'history-recovered';
  const key = `schedule:${id}@2026-12-05T01:00:00.000Z`;
  appendRun({ sourceKey: `schedule:${id}`, dedupeKey: key, startedAt: '2026-12-05T01:00:01.000Z', deferrals: [] }, 200);
  appendRun({ sourceKey: `schedule:${id}`, dedupeKey: key, startedAt: '2026-12-05T02:00:00.000Z', endedAt: '2026-12-05T02:01:00.000Z', verdict: 'stopped', recovered: true, deferrals: [] }, 200);

  const lines = scheduleHistoryLines(id);
  // The crash row is still in the ledger, but the verdict row is the key's latest word:
  // history draws one closed run, never a phantom `open`.
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('stopped');
  expect(lines[0]).toContain('recovered');
  expect(lines[0]).not.toContain('open');
});

test('a schedule carries the pipeline\'s arguments into every run it starts', async () => {
  const { project, config } = scheduleProject('fa-schedule-args-');
  agentFileWithParams('schedule-args');
  personPipeline('schedule-args', 'schedule-args', [
    'args:',
    '  ticket:',
    '    type: string',
    '    required: true',
  ]);
  const launched: PipelineLaunchSpec[] = [];
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true as const, sessionId: 'ses_args' }; });

  const restore = freeze(UTC_T0);
  try {
    addOn(config, { pipeline: 'schedule-args', cron: '0 * * * *', timezone: 'UTC', project, args: { ticket: 'ABC-9' } });
    await engine.tick();
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 60_000;
    await engine.tick();
    // Every run the entry starts carries the values it was added with.
    expect(launched).toHaveLength(1);
    expect(launched[0]!.params).toEqual({ ticket: 'ABC-9' });
    expect(launched[0]!.source.kind).toBe('schedule');
  } finally {
    restore();
  }
});

test('the grace is the line between a tick that is late and a slot that was missed', () => {
  // Literal here so a change to the grace is a test's decision.
  expect(CATCHUP_GRACE_MS).toBe(5 * 60_000);
  expect(MISSED_WINDOW_MAX).toBe(WINDOW_MAX);
});
