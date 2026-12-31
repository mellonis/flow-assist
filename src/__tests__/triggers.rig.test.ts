// The trigger engine's wiring: a plugin's structured event names a rule, and the person's
// own `triggers` config binds that rule to the pipelines an event starts. One event runs
// each pipeline bound to the rule once, with the captures as its arguments; a repeat
// starts nothing; a refusal before the run leaves no claim; a rehearsal neither reads nor
// writes one. No socket: the brain and its own pipeline door run in this process.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation.ts';
import { ScriptedModel, type Turn } from './helpers/scripted.ts';
import { createBrain, type Brain } from '../assistant/brain.ts';
import { findAgents, resolveAgent } from '../assistant/agent-find.ts';
import { recordAgentStart } from '../assistant/agent-trust.ts';
import { hashArgs } from '../assistant/pipeline-door.ts';
import { personPipelinesDir } from '../assistant/pipeline-defs.ts';
import { pipelineClock } from '../assistant/pipeline-runs.ts';
import { pipelinesDir, readDedupe, readRuns } from '../assistant/runs-ledger.ts';
import { hostStateDir } from '../config/load.ts';
import { LocalBrainClient } from '../server/local.ts';

const realAfter = pipelineClock.after;
const brains: Brain[] = [];
// The agent and pipeline files a test writes live under the process's host state: the
// next test in this process would read them, so each is removed when its test ends.
const agentFiles: string[] = [];
const pipelineFiles: string[] = [];

beforeEach(() => {
  // Every test starts with no claims and no ledger rows.
  fs.rmSync(path.join(pipelinesDir(), 'dedupe.json'), { force: true });
  fs.rmSync(path.join(pipelinesDir(), 'runs'), { recursive: true, force: true });
});

afterEach(() => {
  pipelineClock.after = realAfter;
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
  for (const f of agentFiles.splice(0)) fs.rmSync(f, { force: true });
  for (const f of pipelineFiles.splice(0)) fs.rmSync(f, { force: true });
});

const VERSION_ARG = 'args:\n  version:\n    type: string\n    required: true\n';

function agentFile(name: string, params: string[] = []): void {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  const header = params.length ? `params: ${params.join(', ')}\n` : '';
  const body = params.length ? `Handle the event for ${params.map((p) => `{{${p}}}`).join(' ')} and report.` : 'Handle the event and report.';
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n${header}---\n${body}\n`);
  agentFiles.push(file);
}

function pipelineDef(name: string, agent: string, args = ''): void {
  const dir = personPipelinesDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.yaml`);
  fs.writeFileSync(file, `description: ${name} pipeline\nagent: ${agent}\n${args}`);
  pipelineFiles.push(file);
}

// The event source may only launch an agent file the person's record accepts; a test
// records it the way the person's own start does.
function trust(rig: Rig, id: string, cwd: string = rig.root): void {
  const hit = resolveAgent(id, findAgents({ config: rig.config as Parameters<typeof findAgents>[0]['config'], cwd, plugins: [] }));
  if (!hit.ok) throw new Error(hit.message);
  if (!recordAgentStart(hit.agent)) throw new Error(`could not record trust in @${id}`);
}

// A project inside the rig's shell root: a git repository whose own pipelines and agents
// live under `.flow-assist/`, as a real project's do. The rig removes its root at close.
function projectRepo(rig: Rig, name: string): string {
  const proj = path.join(rig.root, name);
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  return proj;
}

function projectAgent(proj: string, name: string, params: string[] = []): void {
  const dir = path.join(proj, '.flow-assist', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const header = params.length ? `params: ${params.join(', ')}\n` : '';
  const body = params.length ? `Handle the event for ${params.map((p) => `{{${p}}}`).join(' ')} and report.` : 'Handle the event and report.';
  fs.writeFileSync(path.join(dir, `${name}.md`), `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n${header}---\n${body}\n`);
}

function projectPipeline(proj: string, name: string, agent: string, args = ''): void {
  const dir = path.join(proj, '.flow-assist', 'pipelines');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.yaml`), `description: ${name} pipeline\nagent: ${agent}\n${args}`);
}

// A brain on the rig's host — its scripted model, its config and services, its own
// sessions directory — and the door the daemon drives.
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

// Each run of the agent named finishes its turn by declaring its outcome. The script is
// routed by the agent file the launch message names, so two runs never take each other's
// turns.
function finishes(model: ScriptedModel, agent: string, runs = 1): void {
  const sub = model.when((req) => JSON.stringify(req).includes(`«@${agent}»`));
  const turns: Turn[] = [];
  for (let i = 0; i < runs; i++) {
    turns.push([{ tool: 'set_outcome', args: { status: 'done', summary: `${agent} handled the event` } }]);
    turns.push([{ text: 'Done.' }]);
  }
  sub.script(...turns);
}

const eventKey = (plugin: string, rule: string, pipeline: string, values: Record<string, string>): string =>
  `event:${plugin}:${rule}:${pipeline}:${hashArgs(values)}`;

test('a bound rule starts each pipeline bound to it, once per (rule, captures)', async () => {
  const model = new ScriptedModel();
  finishes(model, 'trg-bound-a');
  finishes(model, 'trg-bound-b');
  agentFile('trg-bound-a', ['version']);
  agentFile('trg-bound-b', ['version']);
  pipelineDef('bound-a', 'trg-bound-a', VERSION_ARG);
  pipelineDef('bound-b', 'trg-bound-b', VERSION_ARG);
  const { rig, client } = brainOn(model, { triggers: { 'release-watcher': { pipelines: ['bound-a', 'bound-b'] } } });
  trust(rig, 'trg-bound-a');
  trust(rig, 'trg-bound-b');

  const out = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '2.2.4' } });
  expect(out).toEqual({ started: ['bound-a', 'bound-b'], skipped: [] });

  const claims = readDedupe().filter((r) => r.sourceKey === 'event:notes:release-watcher');
  expect(claims.map((c) => c.dedupeKey).sort()).toEqual([
    eventKey('notes', 'release-watcher', 'bound-a', { version: '2.2.4' }),
    eventKey('notes', 'release-watcher', 'bound-b', { version: '2.2.4' }),
  ]);
  // The captures ride the run as its arguments, and each pipeline has a run of its own.
  expect(claims.every((c) => c.params?.version === '2.2.4')).toBe(true);
  expect(new Set(claims.map((c) => c.sessionId)).size).toBe(2);
  await rig.until(() => readRuns('event:notes:release-watcher').filter((r) => r.verdict !== undefined).length === 2);
});

test('the same event again starts nothing (claim)', async () => {
  const model = new ScriptedModel();
  finishes(model, 'trg-claim');
  agentFile('trg-claim', ['version']);
  pipelineDef('claim-a', 'trg-claim', VERSION_ARG);
  const { rig, client } = brainOn(model, { triggers: { 'release-watcher': { pipelines: ['claim-a'] } } });
  trust(rig, 'trg-claim');
  const key = eventKey('notes', 'release-watcher', 'claim-a', { version: '1.0.0' });

  const first = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' } });
  expect(first).toEqual({ started: ['claim-a'], skipped: [] });
  await rig.until(() => readRuns('event:notes:release-watcher').some((r) => r.dedupeKey === key && r.verdict !== undefined));

  const again = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' } });
  expect(again.started).toEqual([]);
  expect(again.skipped).toEqual([{ pipeline: 'claim-a', reason: expect.stringContaining('already started') }]);
  // The claim still stands and no second run landed.
  expect(readDedupe().filter((r) => r.dedupeKey === key)).toHaveLength(1);
  expect(readRuns('event:notes:release-watcher').filter((r) => r.dedupeKey === key)).toHaveLength(1);
});

test('a second pipeline of the same rule still starts its own run', async () => {
  const model = new ScriptedModel();
  finishes(model, 'trg-pair-a');
  finishes(model, 'trg-pair-b');
  agentFile('trg-pair-a', ['version']);
  agentFile('trg-pair-b', ['version']);
  pipelineDef('pair-a', 'trg-pair-a', VERSION_ARG);
  pipelineDef('pair-b', 'trg-pair-b', VERSION_ARG);
  const { rig, client } = brainOn(model, { triggers: { 'release-watcher': { pipelines: ['pair-a', 'pair-b'] } } });
  trust(rig, 'trg-pair-a');
  trust(rig, 'trg-pair-b');

  const out = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '3.0.0' } });
  expect(out).toEqual({ started: ['pair-a', 'pair-b'], skipped: [] });
  const claims = readDedupe().filter((r) => r.sourceKey === 'event:notes:release-watcher');
  // The pipeline is in the key, so both runs hold a claim of their own.
  expect(claims.map((c) => c.dedupeKey).sort()).toEqual([
    eventKey('notes', 'release-watcher', 'pair-a', { version: '3.0.0' }),
    eventKey('notes', 'release-watcher', 'pair-b', { version: '3.0.0' }),
  ]);
  expect(new Set(claims.map((c) => c.sessionId)).size).toBe(2);
  await rig.until(() => readRuns('event:notes:release-watcher').filter((r) => r.verdict !== undefined).length === 2);
});

test('a missing required capture starts nothing, and nothing is claimed', async () => {
  const model = new ScriptedModel();
  finishes(model, 'trg-missing');
  agentFile('trg-missing', ['version']);
  pipelineDef('missing-a', 'trg-missing', VERSION_ARG);
  const { rig, client } = brainOn(model, { triggers: { 'release-watcher': { pipelines: ['missing-a'] } } });
  trust(rig, 'trg-missing');

  // An event with no payload at all carries no captures: the required argument is absent.
  const out = await client.fireTrigger('notes', 'release-watcher', undefined);
  expect(out.started).toEqual([]);
  expect(out.skipped).toHaveLength(1);
  expect(out.skipped[0]!.pipeline).toBe('missing-a');
  expect(out.skipped[0]!.reason).toContain('version');
  expect(out.skipped[0]!.reason).toContain('required');
  expect(readDedupe()).toEqual([]);
  expect(readRuns('event:notes:release-watcher')).toEqual([]);
  await rig.until(() => model.requests.length === 0);
});

test('an event meeting a disabled pipeline starts nothing, logs a note and leaves no claim', async () => {
  const model = new ScriptedModel();
  agentFile('trg-off-a', ['version']);
  agentFile('trg-off-b', ['version']);
  pipelineDef('off-a', 'trg-off-a', VERSION_ARG);
  pipelineDef('off-b', 'trg-off-b', `disabled: true\n${VERSION_ARG}`);
  const { rig, client } = brainOn(model, {
    pipelines: { disabled: ['off-a'] },
    triggers: { 'release-watcher': { pipelines: ['off-a', 'off-b'] } },
  });
  trust(rig, 'trg-off-a');
  trust(rig, 'trg-off-b');

  const out = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' } });
  expect(out.started).toEqual([]);
  expect(out.skipped.map((s) => s.pipeline).sort()).toEqual(['off-a', 'off-b']);
  for (const s of out.skipped) expect(s.reason).toContain('disabled:');
  // Each disabled pipeline raises a note naming it and the rule, and no claim is left.
  expect(rig.log.some((line) => line.includes('disabled') && line.includes('off-a') && line.includes('release-watcher'))).toBe(true);
  expect(rig.log.some((line) => line.includes('disabled') && line.includes('off-b') && line.includes('release-watcher'))).toBe(true);
  expect(readDedupe()).toEqual([]);
  expect(readRuns('event:notes:release-watcher')).toEqual([]);
});

test('a full lane releases the claim, and the same event starts it when the lane is free', async () => {
  const model = new ScriptedModel();
  // The holder holds its turn until the test lets it go; it is the person's own start,
  // so it records its agent's trust and takes the only lane.
  const held = model.when((req) => JSON.stringify(req).includes('«@trg-lane-holder»'));
  held.script([{ hold: true }, { tool: 'set_outcome', args: { status: 'done', summary: 'holder finished' } }], [{ text: 'Done.' }]);
  finishes(model, 'trg-lane-target');
  agentFile('trg-lane-holder');
  agentFile('trg-lane-target', ['version']);
  pipelineDef('lane-holder', 'trg-lane-holder');
  pipelineDef('lane-a', 'trg-lane-target', VERSION_ARG);
  const { rig, client } = brainOn(model, {
    pipelines: { maxConcurrent: 1 },
    triggers: { 'release-watcher': { pipelines: ['lane-a'] } },
  });
  trust(rig, 'trg-lane-target');

  const launched = await client.pipelineRun('lane-holder', {});
  if (!launched.ok) throw new Error(launched.message);
  await rig.until(() => held.held);

  const key = eventKey('notes', 'release-watcher', 'lane-a', { version: '1.0.0' });
  const full = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' } });
  expect(full.started).toEqual([]);
  expect(full.skipped).toEqual([{ pipeline: 'lane-a', reason: expect.stringContaining('cap-reached') }]);
  // The lane was full before the run started: no claim was left behind.
  expect(readDedupe().some((r) => r.dedupeKey === key)).toBe(false);

  held.release();
  await rig.until(() => client.pipelineDoor().activeCount() === 0);

  const freed = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' } });
  expect(freed).toEqual({ started: ['lane-a'], skipped: [] });
  expect(readDedupe().filter((r) => r.dedupeKey === key)).toHaveLength(1);
});

test('a paused rule starts nothing', async () => {
  const model = new ScriptedModel();
  const { client } = brainOn(model, { triggers: { 'release-watcher': { pipelines: ['paused-a'], paused: true } } });

  const out = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' } });
  expect(out).toEqual({ started: [], skipped: [] });
  expect(readDedupe()).toEqual([]);
  expect(readRuns('event:notes:release-watcher')).toEqual([]);
});

test('a rehearsal starts with dryRun and leaves no claim behind', async () => {
  const model = new ScriptedModel();
  finishes(model, 'trg-rehearse');
  agentFile('trg-rehearse', ['version']);
  pipelineDef('rehearse-a', 'trg-rehearse', VERSION_ARG);
  const { rig, client } = brainOn(model, { triggers: { 'release-watcher': { pipelines: ['rehearse-a'] } } });
  trust(rig, 'trg-rehearse');
  const key = eventKey('notes', 'release-watcher', 'rehearse-a', { version: '1.0.0' });

  const out = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' }, dryRun: true });
  expect(out).toEqual({ started: ['rehearse-a'], skipped: [] });
  await rig.until(() => readRuns('event:notes:release-watcher').some((r) => r.dedupeKey === key));
  const row = readRuns('event:notes:release-watcher').find((r) => r.dedupeKey === key)!;
  expect(row.dryRun).toBe(true);
  expect(model.requests.some((r) => JSON.stringify(r).includes('This is a rehearsal'))).toBe(true);
  // A rehearsal neither reads nor writes a claim.
  expect(readDedupe().filter((r) => r.dedupeKey === key)).toEqual([]);
});

test('a rehearsal is not blocked by a real event claim', async () => {
  const model = new ScriptedModel();
  finishes(model, 'trg-rehearse-blocked', 2);
  agentFile('trg-rehearse-blocked', ['version']);
  pipelineDef('rehearse-blocked', 'trg-rehearse-blocked', VERSION_ARG);
  const { rig, client } = brainOn(model, { triggers: { 'release-watcher': { pipelines: ['rehearse-blocked'] } } });
  trust(rig, 'trg-rehearse-blocked');
  const key = eventKey('notes', 'release-watcher', 'rehearse-blocked', { version: '1.0.0' });

  const real = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' } });
  expect(real).toEqual({ started: ['rehearse-blocked'], skipped: [] });
  await rig.until(() => readRuns('event:notes:release-watcher').some((r) => r.dedupeKey === key && r.verdict !== undefined));
  const claimed = readDedupe().filter((r) => r.dedupeKey === key);
  expect(claimed).toHaveLength(1);

  const rehearsal = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' }, dryRun: true });
  expect(rehearsal).toEqual({ started: ['rehearse-blocked'], skipped: [] });
  await rig.until(() => readRuns('event:notes:release-watcher').filter((r) => r.dedupeKey === key).length === 2);
  // The real claim stands untouched: the rehearsal spent nothing.
  expect(readDedupe().filter((r) => r.dedupeKey === key)).toEqual(claimed);
  const again = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' } });
  expect(again.started).toEqual([]);
});

test('a rule with a dot is refused and logged', async () => {
  const model = new ScriptedModel();
  const { rig, client } = brainOn(model);

  const out = await client.fireTrigger('notes', 'bad.rule', {});
  expect(out.started).toEqual([]);
  expect(out.skipped).toHaveLength(1);
  expect(out.skipped[0]!.reason).toContain('.');
  expect(rig.log.some((line) => line.includes('bad.rule') && line.includes('notes'))).toBe(true);
  expect(readDedupe()).toEqual([]);
});

test("a binding's project reads that project's pipeline definitions", async () => {
  const model = new ScriptedModel();
  finishes(model, 'trg-proj-pipe');
  const { rig, client } = (() => {
    const built = brainOn(model);
    return built;
  })();
  // The project's own agent and pipeline: read only for a binding that names the project.
  const proj = projectRepo(rig, 'proj-repo');
  projectAgent(proj, 'trg-proj-pipe', ['version']);
  projectPipeline(proj, 'proj-pipe', 'trg-proj-pipe', VERSION_ARG);
  trust(rig, 'trg-proj-pipe', proj);
  // The binding is written after the brain exists, as the person's config would hold it.
  (rig.config as Record<string, unknown>).triggers = { 'release-watcher': { pipelines: ['proj-pipe'], project: proj } };

  const out = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '2.2.4' } });
  expect(out).toEqual({ started: ['proj-pipe'], skipped: [] });
  const claim = readDedupe().find((r) => r.dedupeKey === eventKey('notes', 'release-watcher', 'proj-pipe', { version: '2.2.4' }));
  expect(claim?.params).toEqual({ version: '2.2.4' });
});

test("a binding with no project reads only the person's and the plugins' definitions", async () => {
  const model = new ScriptedModel();
  const { rig, client } = brainOn(model);
  const proj = projectRepo(rig, 'proj-repo-2');
  projectAgent(proj, 'trg-proj-only', ['version']);
  projectPipeline(proj, 'proj-only', 'trg-proj-only', VERSION_ARG);
  trust(rig, 'trg-proj-only', proj);
  // The same pipeline name, bound with no project: the project's file is not read for it.
  (rig.config as Record<string, unknown>).triggers = { 'release-watcher': { pipelines: ['proj-only'] } };

  const out = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' } });
  expect(out.started).toEqual([]);
  expect(out.skipped).toHaveLength(1);
  expect(out.skipped[0]!.pipeline).toBe('proj-only');
  expect(out.skipped[0]!.reason).toContain('not-found');
  expect(out.skipped[0]!.reason).toContain('proj-only');
  expect(readDedupe()).toEqual([]);
});

test('two events with the same captures and different ids start two runs', async () => {
  const model = new ScriptedModel();
  finishes(model, 'trg-event-id', 2);
  agentFile('trg-event-id', ['version']);
  pipelineDef('event-id-a', 'trg-event-id', VERSION_ARG);
  const { rig, client } = brainOn(model, { triggers: { 'release-watcher': { pipelines: ['event-id-a'] } } });
  trust(rig, 'trg-event-id');

  const first = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' }, eventId: 'e-1' });
  expect(first).toEqual({ started: ['event-id-a'], skipped: [] });
  const second = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' }, eventId: 'e-2' });
  expect(second).toEqual({ started: ['event-id-a'], skipped: [] });

  const claims = readDedupe().filter((r) => r.sourceKey === 'event:notes:release-watcher');
  expect(claims.map((c) => c.dedupeKey).sort()).toEqual([
    `${eventKey('notes', 'release-watcher', 'event-id-a', { version: '1.0.0' })}:e-1`,
    `${eventKey('notes', 'release-watcher', 'event-id-a', { version: '1.0.0' })}:e-2`,
  ]);
  expect(new Set(claims.map((c) => c.sessionId)).size).toBe(2);
  await rig.until(() => readRuns('event:notes:release-watcher').filter((r) => r.verdict !== undefined).length === 2);
});

test('the same eventId twice starts one run', async () => {
  const model = new ScriptedModel();
  finishes(model, 'trg-event-same');
  agentFile('trg-event-same', ['version']);
  pipelineDef('event-same-a', 'trg-event-same', VERSION_ARG);
  const { rig, client } = brainOn(model, { triggers: { 'release-watcher': { pipelines: ['event-same-a'] } } });
  trust(rig, 'trg-event-same');
  const key = `${eventKey('notes', 'release-watcher', 'event-same-a', { version: '1.0.0' })}:e-1`;

  const first = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' }, eventId: 'e-1' });
  expect(first).toEqual({ started: ['event-same-a'], skipped: [] });
  await rig.until(() => readRuns('event:notes:release-watcher').some((r) => r.dedupeKey === key && r.verdict !== undefined));

  const again = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' }, eventId: 'e-1' });
  expect(again.started).toEqual([]);
  expect(again.skipped).toEqual([{ pipeline: 'event-same-a', reason: expect.stringContaining('already started') }]);
  expect(readDedupe().filter((r) => r.dedupeKey === key)).toHaveLength(1);
  expect(readRuns('event:notes:release-watcher').filter((r) => r.dedupeKey === key)).toHaveLength(1);
});

test('an eventId that is not a string is dropped with one log line and the run still starts', async () => {
  const model = new ScriptedModel();
  finishes(model, 'trg-event-bad');
  agentFile('trg-event-bad', ['version']);
  pipelineDef('event-bad-a', 'trg-event-bad', VERSION_ARG);
  const { rig, client } = brainOn(model, { triggers: { 'release-watcher': { pipelines: ['event-bad-a'] } } });
  trust(rig, 'trg-event-bad');

  const out = await client.fireTrigger('notes', 'release-watcher', { captures: { version: '1.0.0' }, eventId: 7 });
  expect(out).toEqual({ started: ['event-bad-a'], skipped: [] });
  expect(rig.log.filter((line) => line.includes('eventId'))).toEqual([
    'plugin «notes» raised the event «release-watcher» with an eventId that is not a string of at most 200 characters — the event runs without it',
  ]);
  // The claim is the captures' key without an id.
  expect(readDedupe().filter((r) => r.dedupeKey === eventKey('notes', 'release-watcher', 'event-bad-a', { version: '1.0.0' }))).toHaveLength(1);
  await rig.until(() => readRuns('event:notes:release-watcher').some((r) => r.verdict !== undefined));
});
