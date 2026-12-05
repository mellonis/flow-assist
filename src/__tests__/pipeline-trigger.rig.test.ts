// A trigger's walk into a live run: the message the model reads (framed as data, with the
// source's facts), the deferral the model may answer with, and the chain-scoped twin rule
// — a trigger never starts a run of its own.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { conversationRig, closeRigs, type Rig } from '../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../__tests__/helpers/scripted.ts';
import { findAgents, resolveAgent } from '../assistant/agent-find.ts';
import { recordAgentStart } from '../assistant/agent-trust.ts';
import { PipelineRuns } from '../assistant/pipeline-runs.ts';
import { readDedupe, readRuns } from '../assistant/runs-ledger.ts';
import { hostStateDir } from '../config/load.ts';
import type { PipelineLaunchSpec, PipelineSource } from '../server/protocol.ts';

afterEach(closeRigs);

function agentFile(name: string, body = 'Watch the feed and report what changed.'): void {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.md`), `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n---\n${body}\n`);
}

// An event source may only launch a file the person's record accepts; a test records it
// the way the person's own start does.
function trustAgent(rig: Rig, id: string): void {
  const found = findAgents({ config: rig.config as Parameters<typeof findAgents>[0]['config'], cwd: rig.root, plugins: [] });
  const hit = resolveAgent(id, found);
  if (!hit.ok) throw new Error(hit.message);
  if (!recordAgentStart(hit.agent)) throw new Error(`could not record trust in ${id}`);
}

function driverOn(rig: Rig): PipelineRuns {
  return new PipelineRuns({
    registry: rig.registry,
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
  });
}

const event: PipelineSource = { kind: 'event', plugin: 'feed', key: 'item-7' };
const launchSpec = (agent: string, project: string, dedupeKey: string, source: PipelineSource = event): PipelineLaunchSpec => ({
  agentFile: agent,
  project,
  dedupeKey,
  source,
});
const triggerSpec = (dedupeKey: string, facts?: { label: string; text: string }[], source: PipelineSource = event) => ({
  dedupeKey,
  source,
  ...(facts ? { facts } : {}),
});

test('a trigger lands into its running run as a message the model can act on', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }, { tool: 'datetime', args: {} }],
    [{ text: 'The trigger was read and handled.' }],
  );
  const rig = conversationRig(model);
  agentFile('rig-trigger-land');
  trustAgent(rig, 'rig-trigger-land');
  const runs = driverOn(rig);

  const out = runs.launch(launchSpec('rig-trigger-land', rig.root, 'rig-trigger-land-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);

  // The run is working: the trigger lands in it, never as a second launch.
  const delivered = runs.trigger(triggerSpec('rig-trigger-land-1', [{ label: 'the item', text: 'the feed item changed' }]));
  expect(delivered).toEqual({ ok: true, deliveredTo: 'run', deferrals: 0 });

  model.release();
  // The next request of the SAME run carries the trigger, framed as data with its facts.
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('the feed item changed')));
  const request = JSON.stringify(model.requests.at(-1));
  expect(request).toContain('needed again — the trigger');
  expect(request).toContain('<pipeline-trigger');
  expect(request).toContain('the feed item changed');
  expect(request).toContain('defer');
});

test('a deferred trigger is recorded with its reason and count', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }, { tool: 'datetime', args: {} }],
    [{ text: 'defer: the feed item waits for the next pass' }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'handled on the second trigger' } }],
    [{ text: 'Done.' }],
  );
  const rig = conversationRig(model);
  agentFile('rig-trigger-defer');
  trustAgent(rig, 'rig-trigger-defer');
  const runs = driverOn(rig);

  const out = runs.launch(launchSpec('rig-trigger-defer', rig.root, 'rig-trigger-defer-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);
  expect(runs.trigger(triggerSpec('rig-trigger-defer-1', [{ label: 'the item', text: 'changed once' }]))).toMatchObject({ ok: true, deliveredTo: 'run' });

  // The run answers the trigger by deferring, and stays live at rest for the next one.
  model.release();
  const live = () => rig.registry.bySession(out.sessionId)!;
  await rig.until(() => model.requests.length >= 2 && !live().busy);

  // The second trigger reaches the same live run, and its reply counts the deferral the
  // first one earned.
  const second = runs.trigger(triggerSpec('rig-trigger-defer-1', [{ label: 'the item', text: 'changed twice' }]));
  expect(second).toEqual({ ok: true, deliveredTo: 'queued', deferrals: 1 });

  await rig.until(() => readRuns('event:feed:item-7').some((r) => r.dedupeKey === 'rig-trigger-defer-1'));
  const row = readRuns('event:feed:item-7').find((r) => r.dedupeKey === 'rig-trigger-defer-1')!;
  expect(row.deferrals).toHaveLength(1);
  expect(row.deferrals[0]!.reason).toContain('waits for the next pass');
  expect(Number.isFinite(Date.parse(row.deferrals[0]!.at))).toBe(true);
});

test('past maxDeferrals the message forbids another deferral', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }, { tool: 'datetime', args: {} }],
    [{ text: 'defer: not yet' }],
    [{ text: 'defer: still not now' }],
  );
  const rig = conversationRig(model, { extra: { pipelines: { maxDeferrals: 1 } } });
  agentFile('rig-trigger-max');
  trustAgent(rig, 'rig-trigger-max');
  const runs = driverOn(rig);

  const out = runs.launch(launchSpec('rig-trigger-max', rig.root, 'rig-trigger-max-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);
  expect(runs.trigger(triggerSpec('rig-trigger-max-1'))).toMatchObject({ ok: true, deliveredTo: 'run' });

  model.release();
  const live = () => rig.registry.bySession(out.sessionId)!;
  await rig.until(() => model.requests.length >= 2 && !live().busy);

  // The chain already deferred once (the cap): the delivered message says so, in its own
  // words, and a further leading `defer` answer is a normal answer — it ends the run.
  const second = runs.trigger(triggerSpec('rig-trigger-max-1', [{ label: 'the item', text: 'changed again' }]));
  expect(second).toEqual({ ok: true, deliveredTo: 'queued', deferrals: 1 });
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('no more deferrals — handle now or declare `done`/`skipped`')));
  await rig.until(() => readRuns('event:feed:item-7').some((r) => r.dedupeKey === 'rig-trigger-max-1'));

  const row = readRuns('event:feed:item-7').find((r) => r.dedupeKey === 'rig-trigger-max-1')!;
  // The second deferral was not accepted: the chain keeps the one it earned.
  expect(row.deferrals).toHaveLength(1);
  expect(row.deferrals[0]!.reason).toBe('not yet');
});

test('a trigger for a live chain never starts a second run', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { tool: 'datetime', args: {} }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('rig-trigger-twin');
  trustAgent(rig, 'rig-trigger-twin');
  const runs = driverOn(rig);

  const out = runs.launch(launchSpec('rig-trigger-twin', rig.root, 'rig-trigger-twin-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);
  const before = rig.registry.live().length;

  // The trigger walks into the live chain; nothing is launched behind it.
  expect(runs.trigger(triggerSpec('rig-trigger-twin-1', [{ label: 'the item', text: 'changed' }]))).toMatchObject({ ok: true });
  expect(rig.registry.live().length).toBe(before);
  expect(readDedupe().filter((r) => r.dedupeKey === 'rig-trigger-twin-1')).toHaveLength(1);

  // The launcher is the only starter, and the claim it holds refuses a twin by name.
  const twin = runs.launch(launchSpec('rig-trigger-twin', rig.root, 'rig-trigger-twin-1'));
  expect('refused' in twin).toBe(true);
  if ('refused' in twin) expect(twin.refused).toContain('dedupeKey rig-trigger-twin-1 seen');

  // A chain with no live run at all refuses by name: nothing is started.
  const none = runs.trigger(triggerSpec('rig-trigger-twin-missing'));
  expect('refused' in none).toBe(true);
  if ('refused' in none) {
    expect(none.refused).toContain('no live run');
    expect(none.refused).toContain('rig-trigger-twin-missing');
  }
  expect(readDedupe().some((r) => r.dedupeKey === 'rig-trigger-twin-missing')).toBe(false);
});
