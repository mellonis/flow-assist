// The driver's own seams, without a door: a pipeline launched straight at the registry,
// and the unattended ask's wait read off `pipelines.askWaitMs` through the clock seam the
// test moves — never a sleep.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { conversationRig, closeRigs, type Rig } from '../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../__tests__/helpers/scripted.ts';
import { askClock } from '../assistant/child-ask-guard.ts';
import { PipelineRuns, pipelineClock } from '../assistant/pipeline-runs.ts';
import { readDedupe, readRuns } from '../assistant/runs-ledger.ts';
import { hostStateDir } from '../config/load.ts';
import type { PipelineLaunchSpec } from '../server/protocol.ts';

const realAfter = pipelineClock.after;
const realNow = askClock.now;
afterEach(() => {
  pipelineClock.after = realAfter;
  askClock.now = realNow;
  closeRigs();
});

function agentFile(name: string, body = 'Tidy the workspace and report what changed.'): void {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.md`), `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n---\n${body}\n`);
}

function driverOn(rig: Rig): PipelineRuns {
  return new PipelineRuns({
    registry: rig.registry,
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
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
