// The driver's own seams, without a door: a pipeline launched straight at the registry,
// and the unattended ask's wait read off `pipelines.askWaitMs` through the clock seam the
// test moves — never a sleep.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { conversationRig, closeRigs, FakePort, type Rig } from '../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../__tests__/helpers/scripted.ts';
import { askClock } from '../assistant/child-ask-guard.ts';
import { PipelineRuns, pipelineClock } from '../assistant/pipeline-runs.ts';
import { readDedupe, readRuns } from '../assistant/runs-ledger.ts';
import { hostStateDir } from '../config/load.ts';
import type { PipelineLaunchSpec } from '../server/protocol.ts';

const realAfter = pipelineClock.after;
const realNow = askClock.now;
// The agent files a test writes live under the process's host state: the next test in
// this process would list them in every prompt, so each is removed when its test ends.
const agentFiles: string[] = [];
afterEach(() => {
  pipelineClock.after = realAfter;
  askClock.now = realNow;
  closeRigs();
  for (const file of agentFiles.splice(0)) fs.rmSync(file, { force: true });
});

function agentFile(name: string, body = 'Tidy the workspace and report what changed.'): void {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n---\n${body}\n`);
  agentFiles.push(file);
}

function driverOn(rig: Rig): PipelineRuns {
  return new PipelineRuns({
    registry: rig.registry,
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    closed: () => false,
  });
}

const spec = (agent: string, project: string, dedupeKey: string): PipelineLaunchSpec => ({
  agentFile: agent,
  project,
  dedupeKey,
  source: { kind: 'person' },
});

test('a record is written before the first turn runs', async () => {
  const model = new ScriptedModel();
  let seenAtFirstRequest: unknown = null;
  model.when(() => {
    seenAtFirstRequest ??= readDedupe().find((r) => r.dedupeKey === 'rig-record-1') ?? 'none';
    return false;
  });
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'recorded first' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('rig-record');

  const out = driverOn(rig).launch(spec('rig-record', rig.root, 'rig-record-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-record-1'));

  expect(seenAtFirstRequest).toMatchObject({ dedupeKey: 'rig-record-1', sourceKey: 'person', sessionId: out.sessionId });
});

test('an unattended ask waits, then takes the no-answer path', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'ask_user', args: { questions: [{ question: 'Which branch should the tidy use?', options: [{ label: 'main' }, { label: 'the tip' }] }] } }],
    [{ text: 'I proceeded on my best assumption.' }],
  );
  const rig = conversationRig(model, { extra: { pipelines: { askWaitMs: 120_000 } } });
  agentFile('rig-ask');

  // The ask clock is the test's: the wait is read from the config and the timer is a seam
  // the test fires after moving the clock, so nothing sleeps.
  let now = 1_700_000_000_000;
  askClock.now = () => now;
  const waits: { ms: number; fire: () => void }[] = [];
  pipelineClock.after = (ms, fn) => { waits.push({ ms, fire: fn }); return waits.length; };

  const out = driverOn(rig).launch(spec('rig-ask', rig.root, 'rig-ask-1'));
  if ('refused' in out) throw new Error(out.refused);

  // The question parks in the run, and the wait is `pipelines.askWaitMs`.
  await rig.until(() => !!rig.registry.bySession(out.sessionId)?.question);
  expect(waits).toHaveLength(1);
  expect(waits[0]!.ms).toBe(120_000);

  // Nobody is attached: when the wait is over, the question is dismissed — the model is
  // told nobody answered rather than left to fill in the answer it wanted.
  now += 120_000;
  waits[0]!.fire();
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('dismissed the question without answering')));
  expect(rig.registry.bySession(out.sessionId)?.question ?? null).toBeNull();

  // The run comes to rest with a verdict row (no declared outcome: the driver stopped it).
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-ask-1'));
  expect(readRuns('person').find((r) => r.dedupeKey === 'rig-ask-1')!.verdict).toBe('stopped');
});

test("a watching person never freezes the ask's no-answer path", async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'ask_user', args: { questions: [{ question: 'Which branch should the tidy use?', options: [{ label: 'main' }, { label: 'the tip' }] }] } }],
    [{ text: 'I proceeded on my best assumption.' }],
  );
  const rig = conversationRig(model, { extra: { pipelines: { askWaitMs: 120_000 } } });
  agentFile('rig-watch');

  let now = 1_700_000_000_000;
  askClock.now = () => now;
  const waits: { ms: number; fire: () => void }[] = [];
  pipelineClock.after = (ms, fn) => { waits.push({ ms, fire: fn }); return waits.length; };

  const out = driverOn(rig).launch(spec('rig-watch', rig.root, 'rig-watch-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => !!rig.registry.bySession(out.sessionId)?.question);

  // A person opens the session and watches: a screen draws the ask, and nothing else.
  const watched = rig.registry.bySession(out.sessionId)!;
  watched.attach(new FakePort());
  expect(waits).toHaveLength(1);
  expect(waits[0]!.ms).toBe(120_000);

  // The wait is a bounded window whether or not a screen draws it: at its end the
  // no-answer path runs and the run goes on. Presence never holds the lane.
  now += 120_000;
  waits[0]!.fire();
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('dismissed the question without answering')));
  expect(watched.question ?? null).toBeNull();
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-watch-1'));
});

test("a person's park before the first turn says the person's words", async () => {
  // The first send never starts: the person parked the run at the door. The row names the
  // park, not a failure of the driver's own.
  const model = new ScriptedModel();
  const rig = conversationRig(model);
  agentFile('rig-park-first');
  const original = rig.registry.create.bind(rig.registry);
  (rig.registry as unknown as { create: typeof original }).create = ((carry) => {
    const c = original(carry);
    c.send = async () => { c.close('park'); return false; };
    return c;
  }) as typeof original;
  const out = driverOn(rig).launch(spec('rig-park-first', rig.root, 'rig-park-first-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-park-first-1'));
  const parked = readRuns('person').find((r) => r.dedupeKey === 'rig-park-first-1')!;
  expect(parked.verdict).toBe('cancelled');
  expect(parked.summary).toBe('cancelled: parked before the first turn');

  // A send that genuinely could not start keeps the error's own words.
  const failing = new ScriptedModel();
  const second = conversationRig(failing);
  agentFile('rig-fail-first');
  const plain = second.registry.create.bind(second.registry);
  (second.registry as unknown as { create: typeof plain }).create = ((carry) => {
    const c = plain(carry);
    c.send = async () => false;
    return c;
  }) as typeof plain;
  const failed = driverOn(second).launch(spec('rig-fail-first', second.root, 'rig-fail-first-1'));
  if ('refused' in failed) throw new Error(failed.refused);
  await second.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-fail-first-1'));
  const broke = readRuns('person').find((r) => r.dedupeKey === 'rig-fail-first-1')!;
  expect(broke.verdict).toBe('cancelled');
  expect(broke.summary).toBe('error: the run could not start a turn');
});

test('an interrupted run keeps no verdict for recovery to find', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { tool: 'set_outcome', args: { status: 'done', summary: 'too late' } }]);
  const rig = conversationRig(model);
  agentFile('rig-interrupted');

  const out = driverOn(rig).launch(spec('rig-interrupted', rig.root, 'rig-interrupted-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);

  // The daemon goes: the registry's exit abort closes the run mid-turn. The row it
  // leaves carries no verdict, so recovery can find it and the work is not lost.
  rig.registry.closeAll('exit');
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-interrupted-1'));
  const open = readRuns('person').find((r) => r.dedupeKey === 'rig-interrupted-1')!;
  expect(open.verdict).toBeUndefined();

  // A run that declared its outcome still writes exactly one verdict row.
  const declared = new ScriptedModel();
  declared.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'finished' } }], [{ text: 'Done.' }]);
  const second = conversationRig(declared);
  agentFile('rig-declared');
  const ok = driverOn(second).launch(spec('rig-declared', second.root, 'rig-declared-1'));
  if ('refused' in ok) throw new Error(ok.refused);
  await second.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-declared-1'));
  const rows = readRuns('person').filter((r) => r.dedupeKey === 'rig-declared-1');
  expect(rows).toHaveLength(1);
  expect(rows[0]!.verdict).toBe('outcome');
});
