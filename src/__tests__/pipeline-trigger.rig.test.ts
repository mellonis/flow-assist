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
import { PipelineRuns, deferralReason, pipelineClock } from '../assistant/pipeline-runs.ts';
import { readDedupe, readRuns } from '../assistant/runs-ledger.ts';
import { hostStateDir } from '../config/load.ts';
import type { PipelineLaunchSpec, PipelineSource } from '../server/protocol.ts';

const realAfter = pipelineClock.after;
const realClear = pipelineClock.clear;
// The agent files a test writes live under the process's host state: the next test in
// this process would list them in every prompt, so each is removed when its test ends.
const agentFiles: string[] = [];
afterEach(() => {
  pipelineClock.after = realAfter;
  pipelineClock.clear = realClear;
  closeRigs();
  for (const file of agentFiles.splice(0)) fs.rmSync(file, { force: true });
});

function agentFile(name: string, body = 'Watch the feed and report what changed.'): void {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n---\n${body}\n`);
  agentFiles.push(file);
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
    closed: () => false,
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

  // Its drive tail is awaited before the test ends: the turn the model held finishes, the
  // run comes to rest and writes its one row, so nothing lands after the test.
  model.release();
  await rig.until(() => readRuns('event:feed:item-7').some((r) => r.dedupeKey === 'rig-trigger-twin-1'));
  expect(rig.registry.bySession(out.sessionId)?.busy ?? false).toBe(false);
});

test('a trigger refuses once the run has declared its outcome', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the first pass is done' } }],
    [{ hold: true }, { text: 'Done.' }],
  );
  const rig = conversationRig(model);
  agentFile('rig-trigger-outcome');
  trustAgent(rig, 'rig-trigger-outcome');
  const runs = driverOn(rig);

  const out = runs.launch(launchSpec('rig-trigger-outcome', rig.root, 'rig-trigger-outcome-1'));
  if ('refused' in out) throw new Error(out.refused);
  const live = () => rig.registry.bySession(out.sessionId)!;
  // The declaration lands mid-turn while the run still works.
  await rig.until(() => !!live().outcome && model.held);

  const refused = runs.trigger(triggerSpec('rig-trigger-outcome-1', [{ label: 'the item', text: 'changed too late' }]));
  expect('refused' in refused).toBe(true);
  if ('refused' in refused) {
    expect(refused.refused).toContain('has declared its outcome');
    expect(refused.refused).toContain('rig-trigger-outcome-1');
  }

  // The run ends where it was going, with its one verdict row.
  model.release();
  await rig.until(() => readRuns('event:feed:item-7').some((r) => r.dedupeKey === 'rig-trigger-outcome-1'));
  const rows = readRuns('event:feed:item-7').filter((r) => r.dedupeKey === 'rig-trigger-outcome-1');
  expect(rows).toHaveLength(1);
  expect(rows[0]!.verdict).toBe('outcome');
  expect(rows[0]!.summary).toBe('the first pass is done');
});

test('a trigger that races the outcome is seen before the verdict', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }, { tool: 'set_outcome', args: { status: 'done', summary: 'the pass is done' } }],
    [{ text: 'The raced trigger was read.' }],
  );
  // The turn ends at its one-round cap as soon as the declaration lands, so the trigger
  // arrives after the turn's last request and before the declaration.
  const rig = conversationRig(model, { ai: { maxRounds: 1 } });
  agentFile('rig-trigger-race');
  trustAgent(rig, 'rig-trigger-race');
  const runs = driverOn(rig);

  const out = runs.launch(launchSpec('rig-trigger-race', rig.root, 'rig-trigger-race-1'));
  if ('refused' in out) throw new Error(out.refused);
  const run = rig.registry.bySession(out.sessionId)!;
  await rig.until(() => model.held);
  const delivered = runs.trigger(triggerSpec('rig-trigger-race-1', [{ label: 'the item', text: 'changed after the last request' }]));
  expect(delivered).toMatchObject({ ok: true, deliveredTo: 'run' });

  // The declaration ends the turn with the trigger still waiting. The driver drains the
  // queue before the verdict: one more turn reads the trigger, then the run comes to rest
  // on its declaration.
  model.release();
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('changed after the last request')));
  await rig.until(() => readRuns('event:feed:item-7').some((r) => r.dedupeKey === 'rig-trigger-race-1'));
  const rows = readRuns('event:feed:item-7').filter((r) => r.dedupeKey === 'rig-trigger-race-1');
  expect(rows).toHaveLength(1);
  expect(rows[0]!.verdict).toBe('outcome');
  expect(rows[0]!.summary).toBe('the pass is done');
  expect(run.inbox).toHaveLength(0);
});

test('a trigger always wakes a pipeline run', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'defer: the feed waits for the next pass' }],
    [{ text: 'Handled on the trigger.' }, { tool: 'set_outcome', args: { status: 'done', summary: 'read on the trigger' } }],
    [{ text: 'Done.' }],
  );
  // Neither policy flag may drop the trigger: it is the work the run exists for.
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  agentFile('rig-trigger-wake');
  trustAgent(rig, 'rig-trigger-wake');
  const runs = driverOn(rig);

  const out = runs.launch(launchSpec('rig-trigger-wake', rig.root, 'rig-trigger-wake-1'));
  if ('refused' in out) throw new Error(out.refused);
  const live = () => rig.registry.bySession(out.sessionId)!;
  await rig.until(() => model.requests.length >= 1 && !live().busy);
  // A run nobody draws is headless, as a session left between its turns is.
  live().headless = true;

  const delivered = runs.trigger(triggerSpec('rig-trigger-wake-1', [{ label: 'the item', text: 'the feed item woke it' }]));
  expect(delivered).toEqual({ ok: true, deliveredTo: 'queued', deferrals: 1 });

  // The trigger starts the run's follow-up turn itself, and the run comes to rest.
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('the feed item woke it')), 3000);
  await rig.until(() => readRuns('event:feed:item-7').some((r) => r.dedupeKey === 'rig-trigger-wake-1'));
  expect(readRuns('event:feed:item-7').find((r) => r.dedupeKey === 'rig-trigger-wake-1')!.verdict).toBe('outcome');
});

test('a deferred chain rests at most restWaitMs and then wraps up', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'defer: the feed waits for the next pass' }],
    // The wrap-up turn is held so the closing window can be tested while it runs.
    [{ hold: true }, { text: 'Nothing more came; declaring done.' }],
  );
  const rig = conversationRig(model, { extra: { pipelines: { restWaitMs: 60_000 } } });
  agentFile('rig-trigger-rest');
  trustAgent(rig, 'rig-trigger-rest');
  const runs = driverOn(rig);

  // The timer is a seam the test fires: nothing sleeps.
  const waits: { ms: number; fire: () => void }[] = [];
  pipelineClock.after = (ms, fn) => { waits.push({ ms, fire: fn }); return waits.length; };
  pipelineClock.clear = () => {};

  const out = runs.launch(launchSpec('rig-trigger-rest', rig.root, 'rig-trigger-rest-1'));
  if ('refused' in out) throw new Error(out.refused);
  // The chain rests after its deferred answer, bound by `pipelines.restWaitMs`.
  await rig.until(() => waits.some((w) => w.ms === 60_000));
  expect(waits.filter((w) => w.ms === 60_000)).toHaveLength(1);
  waits.find((w) => w.ms === 60_000)!.fire();

  // ONE wrap-up turn asks for the outcome. While it runs, the chain is closing: a trigger
  // refuses instead of landing where no turn will read it.
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('No further trigger came')));
  await rig.until(() => model.held);
  const closing = runs.trigger(triggerSpec('rig-trigger-rest-1', [{ label: 'the item', text: 'changed while wrapping up' }]));
  expect('refused' in closing).toBe(true);
  if ('refused' in closing) {
    expect(closing.refused).toContain('wrapping up');
    expect(closing.refused).toContain('rig-trigger-rest-1');
  }

  // The run comes to rest unread — no new status, and no second wait.
  model.release();
  await rig.until(() => readRuns('event:feed:item-7').some((r) => r.dedupeKey === 'rig-trigger-rest-1'));
  const row = readRuns('event:feed:item-7').find((r) => r.dedupeKey === 'rig-trigger-rest-1')!;
  expect(row.verdict).toBe('stopped');
  expect(waits.filter((w) => w.ms === 60_000)).toHaveLength(1);
});

test('a wrap-up turn may declare an outcome', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'defer: the feed waits for the next pass' }],
    // The wrap-up turn declares: the verdict is the declaration, never `stopped`.
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'wrapped up on the rest' } }],
    [{ text: 'Done.' }],
  );
  const rig = conversationRig(model, { extra: { pipelines: { restWaitMs: 60_000 } } });
  agentFile('rig-trigger-wrap-outcome');
  trustAgent(rig, 'rig-trigger-wrap-outcome');
  const runs = driverOn(rig);

  const waits: { ms: number; fire: () => void }[] = [];
  pipelineClock.after = (ms, fn) => { waits.push({ ms, fire: fn }); return waits.length; };
  pipelineClock.clear = () => {};

  const out = runs.launch(launchSpec('rig-trigger-wrap-outcome', rig.root, 'rig-trigger-wrap-outcome-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => waits.some((w) => w.ms === 60_000));
  waits.find((w) => w.ms === 60_000)!.fire();

  await rig.until(() => readRuns('event:feed:item-7').some((r) => r.dedupeKey === 'rig-trigger-wrap-outcome-1'));
  const row = readRuns('event:feed:item-7').find((r) => r.dedupeKey === 'rig-trigger-wrap-outcome-1')!;
  expect(row.verdict).toBe('outcome');
  expect(row.summary).toBe('wrapped up on the rest');
});

test('a deferral is the pinned words, and a bare defer says no reason', () => {
  expect(deferralReason('defer: the feed waits')).toBe('the feed waits');
  expect(deferralReason('DEFER: the feed waits')).toBe('the feed waits');
  expect(deferralReason('Defer — for the next pass')).toBe('for the next pass');
  expect(deferralReason('defer - later')).toBe('later');
  expect(deferralReason('defer')).toBe('no reason given');
  expect(deferralReason('defer:')).toBe('no reason given');
  // Not the pinned words: the answer stands as written.
  expect(deferralReason('defer.')).toBeNull();
  expect(deferralReason('defer! later')).toBeNull();
  expect(deferralReason('not a deferral')).toBeNull();
});
