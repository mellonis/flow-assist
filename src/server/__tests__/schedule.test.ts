// Schedules on the brain's own door: a cron line parses in its own zone, a slept window
// packs into one catch-up run whose facts name every missed instant, a slot a run already
// covered never fires again, adding a schedule records trust in its agent file, and a
// refused fire is said aloud in the schedule's runs ledger.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { agentTrustPath } from '../../assistant/agent-trust.ts';
import { CATCHUP_LINES, catchupFacts } from '../../assistant/catchup.ts';
import { nextInstant, parseScheduleLine, scheduleHistoryLines, schedulesPath } from '../../assistant/schedules.ts';
import { appendRun, readRuns } from '../../assistant/runs-ledger.ts';
import { pipelineClock } from '../../assistant/pipeline-runs.ts';
import { hostStateDir } from '../../config/load.ts';
import { LocalBrainClient } from '../local.ts';
import type { RunRow } from '../protocol.ts';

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
  const rows = await client.pipelineRuns(sourceKey);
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

test('a catch-up pack never re-fires a slot its own run already covered', async () => {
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
  const asks = model.requests.length;
  const rows = readRuns(sourceKey).length;

  // The same tick window again, on the run's own slot: nothing fires and the next planned
  // instant is the one after the covered window.
  const restore2 = freeze(UTC_T0 + 3 * 3_600_000 + 60_000);
  try {
    await client.tickSchedules();
  } finally {
    restore2();
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(model.requests.length).toBe(asks);
  expect(readRuns(sourceKey)).toHaveLength(rows);
  const row = (await client.scheduleList()).find((s) => s.id === id);
  expect(row?.nextAt).toBe('2026-12-05T00:00:00.000Z');
});

test('a schedule add records trust in its agent file', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'nothing to do' }]);
  const { rig, client } = brainOn(model);
  const file = agentFile('schedule-trust');

  const added = await client.scheduleAdd({ line: '0 4 * * *', tz: 'Europe/Moscow', agentFile: 'schedule-trust', project: rig.root, enabled: true });
  if ('refused' in added) throw new Error(added.refused);
  const record = JSON.parse(fs.readFileSync(agentTrustPath(), 'utf8')) as { files: Record<string, string> };
  expect(record.files[`person:${fs.realpathSync(file)}`]).toMatch(/^[a-f0-9]{64}$/);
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
  const rows = await client.pipelineRuns(`schedule:${id}`);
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
