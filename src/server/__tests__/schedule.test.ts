// Schedules on the brain's own door: a cron line parses in its own zone, a slept window
// packs into one catch-up run whose facts name every missed instant, a covered slot is
// marked before its run drives and never fires again, adding a schedule records trust in
// its agent file only when the add can stand, and a refused or failed fire is said aloud
// in the schedule's runs ledger.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { agentKey, agentTrustPath } from '../../assistant/agent-trust.ts';
import { CATCHUP_LINES, catchupFacts } from '../../assistant/catchup.ts';
import {
  ScheduleEngine, addSchedule, nextInstant, parseScheduleLine, scheduleHistoryLines, schedulesPath,
} from '../../assistant/schedules.ts';
import { appendRun, dedupePath, readDedupe, readRuns, recordDedupeMany } from '../../assistant/runs-ledger.ts';

// The two bounds the fix pins: the most missed instants one tick walks, and how long a
// dedupe key lives. Literal here, so a change to either is a test's decision, not a
// constant's.
const WINDOW_MAX = 2000;
const RETENTION_MS = 30 * 24 * 60 * 60_000;
import { pipelineClock } from '../../assistant/pipeline-runs.ts';
import { hostStateDir } from '../../config/load.ts';
import { LocalBrainClient } from '../local.ts';
import type { PipelineFact, PipelineLaunchOutcome, PipelineLaunchSpec, RunRow, ScheduleRow } from '../protocol.ts';

const brains: Brain[] = [];
beforeEach(() => {
  // Every test starts with no schedule: a schedule of the previous one must never fire in
  // this one's tick.
  fs.rmSync(schedulesPath(), { force: true });
});
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
});

// A person's agent file under the host's own state directory (a temp directory of this
// test process): the file a schedule names.
function agentFile(name: string, body = 'Tidy the workspace and report what changed.'): string {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n---\n${body}\n`);
  return file;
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
// config is this and nothing else.
function scheduleProject(prefix: string): { project: string; config: Record<string, unknown> } {
  const project = fs.mkdtempSync(path.join(hostStateDir(), prefix));
  return { project, config: { shell: { roots: [project] } } };
}

// The engine's own half of the brain — its config, its launch seam, its log — without a
// model or a session: a tick whose launches the test answers.
function engineOn(
  config: Record<string, unknown>,
  launch: (spec: PipelineLaunchSpec) => PipelineLaunchOutcome | Promise<PipelineLaunchOutcome>,
  log: string[] = [],
): ScheduleEngine {
  return new ScheduleEngine({ config: () => config, launch, log: (line) => log.push(line) });
}

// A schedule added through the person's own path; the id, or the refusal thrown.
function addOn(config: Record<string, unknown>, spec: { line: string; tz: string; agentFile: string; project: string; enabled: boolean }): string {
  const added = addSchedule({ config: () => config }, spec);
  if ('refused' in added) throw new Error(added.refused);
  return added.id;
}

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

test('a missed slot packs into one catch-up run that names every planned instant', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'caught up' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFile('catchup-nightly');

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    const added = await client.scheduleAdd({ line: '0 * * * *', tz: 'UTC', agentFile: 'catchup-nightly', project: rig.root, enabled: true });
    if ('refused' in added) throw new Error(added.refused);
    id = added.id;
    // The machine slept through 21:00, 22:00 and 23:00 and wakes a minute past 23:00.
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

test('a catch-up run advances nextAt past the window it covered', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'once' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFile('catchup-once');

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    const added = await client.scheduleAdd({ line: '0 * * * *', tz: 'UTC', agentFile: 'catchup-once', project: rig.root, enabled: true });
    if ('refused' in added) throw new Error(added.refused);
    id = added.id;
    pipelineClock.now = () => UTC_T0 + 3 * 3_600_000 + 60_000;
    await client.tickSchedules();
  } finally {
    restore();
  }
  const sourceKey = `schedule:${id}`;
  await rig.until(() => readRuns(sourceKey).length > 0);

  // The tick's own write is the whole of this pin: after a fire the registry steps past
  // the window, so the next tick has nothing due to read. A stalled `nextAt` would present
  // the covered slots again.
  const row = (await client.scheduleList()).find((s) => s.id === id);
  expect(row?.nextAt).toBe('2026-12-05T00:00:00.000Z');
  // And the covered window is behind that step: nothing new is due at the same instant.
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

test('a covered slot is marked before its run drives and never re-fires', async () => {
  const { project, config } = scheduleProject('fa-mark-first-');
  agentFile('mark-first');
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
    id = addOn(config, { line: '0 * * * *', tz: 'UTC', agentFile: 'mark-first', project, enabled: true });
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

    // A crash between the fire and the registry's write presents the same window again;
    // every slot is covered, so nothing fires a second time.
    const rows = JSON.parse(fs.readFileSync(schedulesPath(), 'utf8')) as ScheduleRow[];
    for (const row of rows) if (row.id === id) row.nextAt = '2026-12-04T21:00:00.000Z';
    fs.writeFileSync(schedulesPath(), JSON.stringify(rows));
    await engine.tick();
    expect(launches).toBe(1);
    expect(readRuns(sourceKey)).toHaveLength(0);
    const after = JSON.parse(fs.readFileSync(schedulesPath(), 'utf8')) as ScheduleRow[];
    expect(after.find((r) => r.id === id)?.nextAt).toBe('2026-12-05T00:00:00.000Z');
  } finally {
    restore();
  }
});

test("a person's add survives a tick that started before it", async () => {
  const { project, config } = scheduleProject('fa-race-add-');
  agentFile('race-first');
  agentFile('race-later');
  let lateId = '';
  let id = '';
  const engine = engineOn(config, () => {
    // The person's CLI writes the same registry while the tick holds its rows across the
    // launch's await: this add must survive the tick's own write.
    lateId = addOn(config, { line: '30 4 * * *', tz: 'UTC', agentFile: 'race-later', project, enabled: true });
    return { ok: true as const, sessionId: 'ses_race' };
  });

  const restore = freeze(UTC_T0);
  try {
    id = addOn(config, { line: '0 * * * *', tz: 'UTC', agentFile: 'race-first', project, enabled: true });
    pipelineClock.now = () => UTC_T0 + 3_600_000 + 1_000;
    await engine.tick();
  } finally {
    restore();
  }

  const rows = JSON.parse(fs.readFileSync(schedulesPath(), 'utf8')) as ScheduleRow[];
  expect(rows.some((r) => r.id === lateId)).toBe(true);
  expect(rows.find((r) => r.id === id)?.nextAt).toBe('2026-12-04T22:00:00.000Z');
});

test('a hundred missed slots cost one registry read', async () => {
  const { project, config } = scheduleProject('fa-reads-');
  agentFile('reads-many');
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
    addOn(config, { line: '*/1 * * * *', tz: 'UTC', agentFile: 'reads-many', project, enabled: true });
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
  let id = '';
  let facts: PipelineFact[] = [];
  const engine = engineOn(config, (spec) => {
    facts = spec.facts ?? [];
    return { ok: true as const, sessionId: 'ses_window' };
  });

  const restore = freeze(UTC_T0);
  try {
    id = addOn(config, { line: '*/1 * * * *', tz: 'UTC', agentFile: 'window-cap', project, enabled: true });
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
  const log: string[] = [];
  let id = '';
  const engine = engineOn(config, () => { throw new Error('the brain is gone'); }, log);

  const restore = freeze(UTC_T0);
  try {
    id = addOn(config, { line: '0 * * * *', tz: 'UTC', agentFile: 'throw-launch', project, enabled: true });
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

  // The line names a date that never exists: the add refuses after the point where the
  // old order had already written the trust record.
  const added = await client.scheduleAdd({ line: '0 0 30 2 *', tz: 'UTC', agentFile: 'add-never-matches', project: rig.root, enabled: true });
  if (!('refused' in added)) throw new Error('an impossible line was added');
  expect(added.refused).toContain('never matches');

  let files: Record<string, string> = {};
  try {
    files = (JSON.parse(fs.readFileSync(agentTrustPath(), 'utf8')) as { files?: Record<string, string> }).files ?? {};
  } catch { files = {}; }
  expect(files[agentKey({ path: file, source: { kind: 'person' } })]).toBeUndefined();
  expect((await client.scheduleList()).some((s) => s.agentFile === 'add-never-matches')).toBe(false);
});

test('a schedule add records trust in its agent file', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'nothing to do' }]);
  const { rig, client } = brainOn(model);
  const file = agentFile('schedule-trust');

  const added = await client.scheduleAdd({ line: '0 4 * * *', tz: 'Europe/Moscow', agentFile: 'schedule-trust', project: rig.root, enabled: true });
  if ('refused' in added) throw new Error(added.refused);
  const record = JSON.parse(fs.readFileSync(agentTrustPath(), 'utf8')) as { files: Record<string, unknown> };
  expect(record.files[`person:${fs.realpathSync(file)}`]).toEqual({ agentHash: expect.stringMatching(/^[a-f0-9]{64}$/), scopes: [] });
  expect((await client.scheduleList()).some((s) => s.id === added.id)).toBe(true);

  // A trust record the state directory refuses refuses the add by name, and writes no
  // schedule: the person's act was not recorded, so there is nothing to schedule.
  agentFile('schedule-trust-refused');
  const blocked = `${agentTrustPath()}.${process.pid}.tmp`;
  fs.mkdirSync(blocked, { recursive: true });
  try {
    const refused = await client.scheduleAdd({ line: '0 5 * * *', tz: 'Europe/Moscow', agentFile: 'schedule-trust-refused', project: rig.root, enabled: true });
    if (!('refused' in refused)) throw new Error('a schedule was added without its trust record');
    expect(refused.refused).toContain('record');
    expect((await client.scheduleList()).some((s) => s.agentFile === 'schedule-trust-refused')).toBe(false);
  } finally {
    fs.rmSync(blocked, { recursive: true, force: true });
  }
});

test('a refused schedule fire is said aloud, never swallowed', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, client } = brainOn(model);
  const file = agentFile('schedule-refused');

  const restore = freeze(UTC_T0);
  let id = '';
  try {
    const added = await client.scheduleAdd({ line: '0 * * * *', tz: 'UTC', agentFile: 'schedule-refused', project: rig.root, enabled: true });
    if ('refused' in added) throw new Error(added.refused);
    id = added.id;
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
  expect(rows[0]!.summary).toContain('untrusted');
  expect(rows[0]!.dedupeKey).toBe(`schedule:${id}@2026-12-04T21:00:00.000Z`);
  expect(rig.log.some((line) => line.includes('refused') && line.includes('untrusted'))).toBe(true);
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

// An agent file with parameters, as the person's own files declare them.
function agentFileWithParams(name: string): string {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name}\nauto: reads\nwrites: ask\nparams: ticket, version?\n---\nWork the ticket {{ticket}} at version {{version}}.\n`);
  return file;
}

test('a schedule carries the file\'s parameters, and refuses the ones its file never declared', async () => {
  const { project, config } = scheduleProject('fa-schedule-params-');
  agentFileWithParams('schedule-params');

  // A name the file never wrote is refused when the line is added, never at its first fire.
  const unknown = addSchedule({ config: () => config }, { line: '0 4 * * *', tz: 'UTC', agentFile: 'schedule-params', project, params: { owner: 'nobody' }, enabled: true });
  if (!('refused' in unknown)) throw new Error('a schedule took a parameter its file never declared');
  expect(unknown.refused).toContain('no parameter «owner»');

  // A required one left empty: same refusal, naming it and how to fill it.
  const missing = addSchedule({ config: () => config }, { line: '0 4 * * *', tz: 'UTC', agentFile: 'schedule-params', project, enabled: true });
  if (!('refused' in missing)) throw new Error('a schedule with a required parameter left empty was added');
  expect(missing.refused).toContain('needs parameters (ticket)');
  expect(missing.refused).toContain('--param');

  const launched: PipelineLaunchSpec[] = [];
  const engine = engineOn(config, (spec) => { launched.push(spec); return { ok: true as const, sessionId: 'ses_params' }; });
  // The entry is added on the frozen clock: its next instant is planned from the wall the
  // tick then reads.
  const restore = freeze(UTC_T0);
  try {
    addSchedule({ config: () => config }, { line: '0 * * * *', tz: 'UTC', agentFile: 'schedule-params', project, params: { ticket: 'ABC-9' }, enabled: true });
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
