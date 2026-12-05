// Takeover and hand-back on the brain's own door: a person's word into a running pipeline
// takes the wheel, the daemon stands down, a person who leaves hands the wheel back after
// `pipelines.handbackMs`, and a person's outcome or `/park` ends the run for good. The
// clock is the seam the test moves — nothing sleeps.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { closeRigs, conversationRig } from '../__tests__/helpers/conversation.ts';
import { ScriptedModel, settle } from '../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../assistant/brain.ts';
import { askClock } from '../assistant/child-ask-guard.ts';
import { pipelineClock, type PipelineRuns } from '../assistant/pipeline-runs.ts';
import { readRuns } from '../assistant/runs-ledger.ts';
import { hostStateDir } from '../config/load.ts';
import { LocalBrainClient } from '../server/local.ts';
import type { PipelineLaunchSpec } from '../server/protocol.ts';

const brains: Brain[] = [];
const agentFiles: string[] = [];
const realAfter = pipelineClock.after;
const realClear = pipelineClock.clear;
const realNow = askClock.now;
afterEach(() => {
  pipelineClock.after = realAfter;
  pipelineClock.clear = realClear;
  askClock.now = realNow;
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
  // The agents directory is the process's host state and outlives this file: leave no
  // file a later test's agent finder would list.
  for (const file of agentFiles.splice(0)) fs.rmSync(file, { force: true });
});

function agentFile(name: string, body = 'Tidy the workspace and report what changed.', writes = 'ask', auto = 'reads'): void {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: ${auto}\nwrites: ${writes}\n---\n${body}\n`);
  agentFiles.push(file);
}

// A brain on the rig's host and the door the chat drives it through.
function brainOn(model: ScriptedModel, extra: Record<string, unknown> = {}, rigOpts: { shell?: Record<string, unknown> } = {}) {
  const rig = conversationRig(model, { ...rigOpts, extra });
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

const spec = (agent: string, project: string, dedupeKey: string): PipelineLaunchSpec => ({
  agentFile: agent,
  project,
  dedupeKey,
  source: { kind: 'person' },
});

const rowOf = (dedupeKey: string) => readRuns('person').find((r) => r.dedupeKey === dedupeKey);

// The waits the driver arms, by their own duration: the test fires the one it means
// instead of sleeping.
function clockSeam() {
  let now = 1_700_000_000_000;
  askClock.now = () => now;
  const waits: { ms: number; fire: () => void }[] = [];
  pipelineClock.after = (ms, fn) => {
    const hold = { ms, fire: fn };
    waits.push(hold);
    return hold;
  };
  pipelineClock.clear = () => {};
  return {
    waits,
    advance(ms: number): void { now += ms; },
    last(ms: number): { ms: number; fire: () => void } {
      const hit = waits.filter((w) => w.ms === ms).at(-1);
      if (!hit) throw new Error(`no ${ms} ms wait was armed`);
      return hit;
    },
  };
}

test("a declared run is never relabelled as a person's", async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the daemon declared' } }],
    // The turn stays open past the declaration: a person's word can land here.
    [{ hold: true }, { text: 'Done.' }],
    [{ text: 'Done.' }],
  );
  const { rig, brain, client } = brainOn(model);
  agentFile('takeover-declared');

  const out = await client.pipelineLaunch(spec('takeover-declared', rig.root, 'takeover-declared-1'));
  if ('refused' in out) throw new Error(out.refused);
  const c = brain.registry.bySession(out.sessionId)!;
  // The run has declared its outcome and is still in its own turn: the word is history.
  await rig.until(() => !!c.outcome && model.held);
  await client.send(out.sessionId, 'After the declaration.');
  model.release();
  await rig.until(() => !!rowOf('takeover-declared-1'));

  // The verdict already says who drove: a message after the declaration does not make the
  // run a person's, and the row keeps the daemon's own word.
  expect(rowOf('takeover-declared-1')!.driver).toBe('auto');
});

test("a person's word takes the wheel and the daemon stands down", async () => {
  const model = new ScriptedModel();
  model.script(
    // The launch defers, so the run is live and at rest when the person types.
    [{ text: 'defer: waiting for a sign' }],
    [{ hold: true }, { text: 'I steer it from here.' }],
    // The driver's own turn — it must never be taken.
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the daemon drove, not the person' } }],
  );
  const { rig, brain, client } = brainOn(model, { pipelines: { restWaitMs: 60_000 } });
  agentFile('takeover-wheel');

  const out = await client.pipelineLaunch(spec('takeover-wheel', rig.root, 'takeover-wheel-1'));
  if ('refused' in out) throw new Error(out.refused);
  const c = brain.registry.bySession(out.sessionId)!;
  const clock = clockSeam();
  // The deferred run is at rest, its wrap-up bound armed.
  await rig.until(() => clock.waits.some((w) => w.ms === 60_000));

  // The person types into the run: their words are the wheel, and a turn reads them.
  await client.send(out.sessionId, 'Use the other branch.');
  await rig.until(() => model.held);
  expect(c.turn).toBe(2);

  // The rest bound passes while the person's turn is held: the driver must not wrap up.
  clock.advance(60_000);
  clock.last(60_000).fire();
  await settle();
  expect(model.requests.some((r) => JSON.stringify(r).includes('No further trigger came'))).toBe(false);

  model.release();
  await rig.until(() => !c.busy);
  await settle();
  // The person's words reached the model; the daemon started no turn of its own and wrote
  // no verdict while the wheel is theirs.
  expect(model.requests.some((r) => JSON.stringify(r).includes('Use the other branch.'))).toBe(true);
  expect(model.requests).toHaveLength(2);
  expect(rowOf('takeover-wheel-1')).toBeUndefined();
});

test('when the person leaves, the run resumes toward its outcome after handbackMs', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'defer: waiting for a sign' }],
    [{ hold: true }, { text: 'I steer it from here.' }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the person left, the run finished' } }],
    [{ text: 'Done, without the person.' }],
  );
  const { rig, brain, client } = brainOn(model, { pipelines: { restWaitMs: 60_000, handbackMs: 300_000 } });
  agentFile('takeover-handback');

  const out = await client.pipelineLaunch(spec('takeover-handback', rig.root, 'takeover-handback-1'));
  if ('refused' in out) throw new Error(out.refused);
  const c = brain.registry.bySession(out.sessionId)!;
  const clock = clockSeam();
  await rig.until(() => clock.waits.some((w) => w.ms === 60_000));

  // The person takes the wheel and then leaves: the screen retracts its claim.
  await client.send(out.sessionId, 'Take the tidy the other way.');
  await rig.until(() => model.held);
  model.release();
  await rig.until(() => !c.busy);
  await client.retire(out.sessionId);
  expect(c.claimedEnd).toBe(false);

  // `pipelines.handbackMs` with no presence: the daemon resumes the run.
  clock.advance(300_000);
  clock.last(300_000).fire();
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('The person has stepped away')));
  await rig.until(() => !!rowOf('takeover-handback-1'));

  const row = rowOf('takeover-handback-1')!;
  expect(row.verdict).toBe('outcome');
  expect(row.driver).toBe('auto');
  expect(row.handedBack).toBe(true);
  expect(row.summary).toBe('the person left, the run finished');
});

test("a person's outcome ends the pipeline for good", async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'defer: waiting for a sign' }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the person decided' } }],
    [{ text: 'The person declared it.' }],
  );
  const { rig, brain, client } = brainOn(model, { pipelines: { restWaitMs: 60_000, handbackMs: 300_000 } });
  agentFile('takeover-outcome');

  const out = await client.pipelineLaunch(spec('takeover-outcome', rig.root, 'takeover-outcome-1'));
  if ('refused' in out) throw new Error(out.refused);
  const clock = clockSeam();
  await rig.until(() => clock.waits.some((w) => w.ms === 60_000));

  // The person's own turn declares the outcome: the run ends for good, and the daemon
  // never resumes it however long the hand-back clock runs.
  await client.send(out.sessionId, 'Declare this done.');
  await rig.until(() => !!rowOf('takeover-outcome-1'));
  const row = rowOf('takeover-outcome-1')!;
  expect(row.verdict).toBe('outcome');
  expect(row.driver).toBe('person');
  expect(row.summary).toBe('the person decided');
  const requests = model.requests.length;

  clock.advance(300_000);
  for (const w of clock.waits.filter((x) => x.ms === 300_000)) w.fire();
  await settle();
  expect(model.requests).toHaveLength(requests);
  expect(readRuns('person').filter((r) => r.dedupeKey === 'takeover-outcome-1')).toHaveLength(1);

  // A person's `/park` ends a run the same way: the verdict is `cancelled`.
  const parked = new ScriptedModel();
  parked.script(
    [{ text: 'defer: waiting for a sign' }],
    [{ hold: true }, { text: 'Not my call after all.' }],
  );
  const second = brainOn(parked, { pipelines: { restWaitMs: 60_000, handbackMs: 300_000 } });
  agentFile('takeover-park');
  const run = await second.client.pipelineLaunch(spec('takeover-park', second.rig.root, 'takeover-park-1'));
  if ('refused' in run) throw new Error(run.refused);
  const parkedRun = second.brain.registry.bySession(run.sessionId)!;
  // The launch defers first; only then does the person's turn start and hold.
  await second.rig.until(() => parked.requests.length >= 1 && !parkedRun.busy);
  await second.client.send(run.sessionId, 'Never mind.');
  await second.rig.until(() => parked.held);
  parked.release();
  await second.rig.until(() => !parkedRun.busy);
  await second.client.close(run.sessionId, 'park');
  await second.rig.until(() => !!readRuns('person').find((r) => r.dedupeKey === 'takeover-park-1'));
  const cancelled = readRuns('person').find((r) => r.dedupeKey === 'takeover-park-1')!;
  expect(cancelled.verdict).toBe('cancelled');
  expect(cancelled.driver).toBe('person');
});

test('two drivers never hold one loop in one tick', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'defer: waiting for a sign' }],
    [{ hold: true }, { text: 'I steer it from here.' }],
    [{ hold: true }, { text: 'Still here.' }],
  );
  const { rig, brain, client } = brainOn(model, { pipelines: { restWaitMs: 60_000, handbackMs: 300_000 } });
  agentFile('takeover-race');

  const out = await client.pipelineLaunch(spec('takeover-race', rig.root, 'takeover-race-1'));
  if ('refused' in out) throw new Error(out.refused);
  const c = brain.registry.bySession(out.sessionId)!;
  const clock = clockSeam();
  await rig.until(() => clock.waits.some((w) => w.ms === 60_000));

  // The person takes the wheel, then the hand-back bound and another person's word land
  // in ONE synchronous tick: the state flips once, and only the person's turn starts.
  await client.send(out.sessionId, 'First word.');
  await rig.until(() => model.held);
  model.release();
  await rig.until(() => !c.busy);
  await settle();
  const before = c.turn;
  clock.advance(300_000);
  const handback = clock.last(300_000);
  let sending: Promise<boolean> | null = null;
  handback.fire();
  sending = client.send(out.sessionId, 'Still here.');
  expect(sending).not.toBeNull();
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('Still here.')));
  await settle();

  // Exactly one driver held the loop: the person's new turn, never a daemon hand-back.
  expect(c.turn).toBe(before + 1);
  expect(model.requests.some((r) => JSON.stringify(r).includes('The person has stepped away'))).toBe(false);
  expect(rowOf('takeover-race-1')).toBeUndefined();

  // Let the race settle: the person leaves, the hand-back runs, the run ends.
  model.release();
  await rig.until(() => !c.busy);
  await client.retire(out.sessionId);
  clock.advance(300_000);
  clock.last(300_000).fire();
  await rig.until(() => !!rowOf('takeover-race-1'));
  expect(rowOf('takeover-race-1')!.verdict).toBe('stopped');
});

test('the wheel hand-back shrinks the lease back', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'defer: waiting for a sign' }],
    [{ hold: true }, { text: 'I steer it from here.' }],
    // The daemon's hand-back turn: the write it meets asks, because the person lowered
    // the ceiling while they drove — the grant follows the lease down.
    [{ tool: 'run_command', args: { command: 'echo after > after.txt' } }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the wheel came back, the write asked' } }],
    [{ text: 'Done.' }],
  );
  const { rig, brain, client } = brainOn(
    model,
    { agents: { maxAuto: 'all' }, pipelines: { restWaitMs: 60_000, handbackMs: 300_000, askWaitMs: 120_000 } },
    { shell: { autoRun: true } },
  );
  // The file pre-authorizes its writes; the ceiling starts wide enough for the grant.
  agentFile('takeover-shrink', undefined, 'allow', 'all');

  const out = await client.pipelineLaunch(spec('takeover-shrink', rig.root, 'takeover-shrink-1'));
  if ('refused' in out) throw new Error(out.refused);
  const c = brain.registry.bySession(out.sessionId)!;
  const clock = clockSeam();
  await rig.until(() => clock.waits.some((w) => w.ms === 60_000));

  // The person takes the wheel. While they drive, they lower `agents.maxAuto` to the
  // strictest rung: the settings guard applies it live, and the hand-back must read it.
  await client.send(out.sessionId, 'Take the tidy the other way.');
  await rig.until(() => model.held);
  expect(c.policy.kind).toBe('allow-writes');
  rig.config.agents = { maxAuto: 'ask' };
  model.release();
  await rig.until(() => !c.busy);
  // They leave: the claim on the end goes with them, and the hand-back clock starts.
  await client.retire(out.sessionId);
  expect(c.claimedEnd).toBe(false);

  // The hand-back fires: the lease shrinks to `min(the file's all, the lowered ask)` and
  // BOTH legs follow it — the mode, and the write grant the stale launch left behind.
  clock.advance(300_000);
  clock.last(300_000).fire();
  await rig.until(() => !!c.confirm);
  expect(c.autoMode).toBe('ask');
  expect(c.policy.kind).toBe('ask');
  expect(c.confirm!.name).toBe('run_command');
  expect(fs.existsSync(path.join(rig.root, 'after.txt'))).toBe(false);

  // Nobody is there to answer: the unattended wait takes its no-answer path, and the run
  // finishes toward its outcome.
  const askWait = clock.waits.find((w) => w.ms === 120_000);
  if (!askWait) throw new Error('the unattended ask was never armed');
  clock.advance(120_000);
  askWait.fire();
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('DECLINED')));
  await rig.until(() => !!rowOf('takeover-shrink-1'));

  const row = rowOf('takeover-shrink-1')!;
  expect(row).toMatchObject({ verdict: 'outcome', driver: 'auto', handedBack: true, summary: 'the wheel came back, the write asked' });
  expect(fs.existsSync(path.join(rig.root, 'after.txt'))).toBe(false);
});

test('the wheel hand-back lifts the grant with the lease', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'defer: waiting for a sign' }],
    [{ hold: true }, { text: 'I steer it from here.' }],
    // The hand-back turn's write is pre-authorized: the person raised the ceiling while
    // they drove, so the grant follows the lease up rather than staying at the launch's.
    [{ tool: 'run_command', args: { command: 'echo after > after.txt' } }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the wheel came back, the write ran' } }],
    [{ text: 'Done.' }],
  );
  const { rig, brain, client } = brainOn(
    model,
    { agents: { maxAuto: 'ask' }, pipelines: { restWaitMs: 60_000, handbackMs: 300_000, askWaitMs: 120_000 } },
    { shell: { autoRun: true } },
  );
  // The file asks for `all`; the launch's ceiling caps it at `ask`, so the grant asks.
  agentFile('takeover-lift', undefined, 'allow', 'all');

  const out = await client.pipelineLaunch(spec('takeover-lift', rig.root, 'takeover-lift-1'));
  if ('refused' in out) throw new Error(out.refused);
  const c = brain.registry.bySession(out.sessionId)!;
  const clock = clockSeam();
  await rig.until(() => clock.waits.some((w) => w.ms === 60_000));
  expect(c.autoMode).toBe('ask');
  expect(c.policy.kind).toBe('ask');

  // The person takes the wheel and raises `agents.maxAuto` while they drive.
  await client.send(out.sessionId, 'Take the tidy the other way.');
  await rig.until(() => model.held);
  rig.config.agents = { maxAuto: 'all' };
  model.release();
  await rig.until(() => !c.busy);
  await client.retire(out.sessionId);

  // The hand-back fires: the lease is `min(all, all)` and the grant is lifted with it, so
  // the write runs with no y/n (and each one is said).
  clock.advance(300_000);
  clock.last(300_000).fire();
  await rig.until(() => !!c.confirm || fs.existsSync(path.join(rig.root, 'after.txt')));
  expect(c.autoMode).toBe('all');
  expect(c.policy.kind).toBe('allow-writes');
  expect(c.confirm ?? null).toBeNull();
  expect(fs.existsSync(path.join(rig.root, 'after.txt'))).toBe(true);
  await rig.until(() => !!rowOf('takeover-lift-1'));
  expect(rowOf('takeover-lift-1')).toMatchObject({ verdict: 'outcome', driver: 'auto', handedBack: true });
});

test('a dead terminal hands the wheel back', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'defer: waiting for a sign' }],
    [{ hold: true }, { text: 'I steer it from here.' }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the dead screen left, the run finished' } }],
    [{ text: 'Done, without the screen.' }],
  );
  const { rig, brain, client } = brainOn(model, { pipelines: { restWaitMs: 60_000, handbackMs: 300_000 } });
  agentFile('takeover-dead');

  const out = await client.pipelineLaunch(spec('takeover-dead', rig.root, 'takeover-dead-1'));
  if ('refused' in out) throw new Error(out.refused);
  const c = brain.registry.bySession(out.sessionId)!;
  const clock = clockSeam();
  await rig.until(() => clock.waits.some((w) => w.ms === 60_000));

  // The person takes the wheel, then their terminal dies without a `retire`: the door a
  // dead peer leaves by clears the screen's claim on the end, as a leave does.
  await client.send(out.sessionId, 'Take the tidy the other way.');
  await rig.until(() => model.held);
  model.release();
  await rig.until(() => !c.busy);
  expect(client.screenLeft(out.sessionId)).toEqual({ ok: true });
  expect(c.claimedEnd).toBe(false);

  // The hand-back clock is what bounds a takeover when the screen is gone: the daemon
  // resumes the run after `pipelines.handbackMs` and the run finishes its outcome.
  clock.advance(300_000);
  clock.last(300_000).fire();
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('The person has stepped away')));
  await rig.until(() => !!rowOf('takeover-dead-1'));

  const row = rowOf('takeover-dead-1')!;
  expect(row).toMatchObject({ verdict: 'outcome', driver: 'auto', handedBack: true, summary: 'the dead screen left, the run finished' });
  expect(model.requests.some((r) => JSON.stringify(r).includes('Take the tidy the other way.'))).toBe(true);
});

test("a dead screen clears a run's presence through the door", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'defer: waiting for a sign' }]);
  const { rig, brain, client } = brainOn(model, { pipelines: { restWaitMs: 60_000, handbackMs: 300_000 } });
  agentFile('takeover-presence');

  const out = await client.pipelineLaunch(spec('takeover-presence', rig.root, 'takeover-presence-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => !!brain.registry.bySession(out.sessionId));

  // The dead-peer door must hand the run's presence loss to the driver. The takeover
  // pins read `claimedEnd`, which a `retire` also clears; this pin watches the call the
  // door itself makes, so the `personLeft` leg is not carried by another path.
  const pipelines = (client as unknown as { pipelines: PipelineRuns }).pipelines;
  const left: string[] = [];
  const real = pipelines.personLeft.bind(pipelines);
  pipelines.personLeft = (id: string) => { left.push(id); return real(id); };

  expect(client.screenLeft(out.sessionId)).toEqual({ ok: true });
  expect(left).toEqual([out.sessionId]);
});
