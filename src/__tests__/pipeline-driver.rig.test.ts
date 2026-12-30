// The driver's own seams, without a door: a pipeline launched straight at the registry,
// and the unattended ask's wait read off `pipelines.askWaitMs` through the clock seam the
// test moves — never a sleep.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { conversationRig, closeRigs, FakePort, type Rig } from '../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../__tests__/helpers/scripted.ts';
import { findAgents, resolveAgent } from '../assistant/agent-find.ts';
import { recordAgentStart } from '../assistant/agent-trust.ts';
import { askClock } from '../assistant/child-ask-guard.ts';
import { PipelineRuns, pipelineClock, runTitle, sourceLabel } from '../assistant/pipeline-runs.ts';
import { deskRows, deskStep, openDesk, type DeskData } from '../assistant/pipeline-desk.ts';
import { TITLE_MAX, sessionRows } from '../assistant/sessions.ts';
import { readDedupe, readRuns } from '../assistant/runs-ledger.ts';
import { shellCwd } from '../assistant/shell.ts';
import { hostStateDir } from '../config/load.ts';
import type { PipelineLaunchSpec } from '../server/protocol.ts';

const realAfter = pipelineClock.after;
const realNow = askClock.now;
// The agent files a test writes live under the process's host state: the next test in
// this process would list them in every prompt, so each is removed when its test ends.
const agentFiles: string[] = [];
// Directories a test made outside any shell root; each is removed when its test ends.
const strayDirs: string[] = [];
afterEach(() => {
  pipelineClock.after = realAfter;
  askClock.now = realNow;
  closeRigs();
  for (const file of agentFiles.splice(0)) fs.rmSync(file, { force: true });
  for (const dir of strayDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function agentFile(name: string, body = 'Tidy the workspace and report what changed.', writes = 'ask', auto = 'reads', onAsk?: string): void {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: ${auto}\nwrites: ${writes}\n${onAsk ? `on-ask: ${onAsk}\n` : ''}---\n${body}\n`);
  agentFiles.push(file);
}

// An agent file that declares parameters: a launch supplying any other name refuses.
function agentFileWithParams(name: string, params: string, body = 'Work the ticket {{ticket}} at version {{version}}.'): void {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\nparams: ${params}\n---\n${body}\n`);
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

// The person started the file once, for these bytes: the record a schedule, an event or a
// plugin may launch under. Those doors never write it themselves.
function trust(rig: Rig, name: string): void {
  const hit = resolveAgent(name, findAgents({ config: rig.config as Parameters<typeof findAgents>[0]['config'], cwd: rig.root, plugins: [] }));
  if (!hit.ok) throw new Error(hit.message);
  if (!recordAgentStart(hit.agent)) throw new Error(`could not record trust for @${name}`);
}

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

// ── the file's own writes grant, held to the night's leash
test('a writes-allow file writes in the night within the ceiling', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'echo night > night.txt' } }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'wrote within the ceiling' } }],
    [{ text: 'Done.' }],
  );
  const rig = conversationRig(model, { extra: { pipelines: { askWaitMs: 120_000 } } });
  // The file pre-authorizes its writes; the cap is the default `reads`, so the leash
  // `min(file, agents.maxAuto)` is `reads` and the grant stands. A decline rule is an
  // ask's and cannot revoke what the file already allowed.
  agentFile('night-allow', 'Tidy the workspace and report what changed.', 'allow', 'reads', '[{"match":{"tool":"run_command"},"do":"decline"}]');

  const out = driverOn(rig).launch(spec('night-allow', rig.root, 'night-allow-1'));
  if ('refused' in out) throw new Error(out.refused);
  const c = rig.registry.bySession(out.sessionId)!;
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'night-allow-1'));

  // The write ran with no y/n: no ask was ever parked, and the file is on disk.
  expect(fs.existsSync(path.join(rig.root, 'night.txt'))).toBe(true);
  expect(c.confirm ?? null).toBeNull();
  const row = readRuns('person').find((r) => r.dedupeKey === 'night-allow-1')!;
  expect(row).toMatchObject({ verdict: 'outcome', summary: 'wrote within the ceiling' });
});

test("the ceiling still caps the night's writes", async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'echo night > capped.txt' } }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the write was declined' } }],
    [{ text: 'Done.' }],
  );
  // The same file, with the person's cap at the strictest rung: the leash
  // `min(reads, ask)` is `ask`, so the file's pre-authorization does not stand and the
  // write asks. Nobody is there, and the unattended wait takes its no-answer path.
  const rig = conversationRig(model, { extra: { agents: { maxAuto: 'ask' }, pipelines: { askWaitMs: 120_000 } } });
  agentFile('night-capped', 'Tidy the workspace and report what changed.', 'allow', 'reads');
  let now = 1_700_000_000_000;
  askClock.now = () => now;
  const waits: { ms: number; fire: () => void }[] = [];
  pipelineClock.after = (ms, fn) => { waits.push({ ms, fire: fn }); return waits.length; };

  const out = driverOn(rig).launch(spec('night-capped', rig.root, 'night-capped-1'));
  if ('refused' in out) throw new Error(out.refused);
  const c = rig.registry.bySession(out.sessionId)!;
  await rig.until(() => !!c.confirm);
  expect(c.confirm!.name).toBe('run_command');
  expect(fs.existsSync(path.join(rig.root, 'capped.txt'))).toBe(false);

  const wait = waits.find((w) => w.ms === 120_000);
  if (!wait) throw new Error('the unattended ask was never armed');
  now += 120_000;
  wait.fire();
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('DECLINED')));
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'night-capped-1'));

  expect(fs.existsSync(path.join(rig.root, 'capped.txt'))).toBe(false);
  expect(readRuns('person').find((r) => r.dedupeKey === 'night-capped-1')!.summary).toBe('the write was declined');
});

test("the file's own ask mode caps the night's writes too", async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'echo night > file-ask.txt' } }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the file asked, so the write asked' } }],
    [{ text: 'Done.' }],
  );
  // The cap is `all`, but the file's own `auto: ask` is the lower rung: the leash is
  // `ask`, and `writes: allow` does not stand above it. Both legs of the min() bind.
  const rig = conversationRig(model, { extra: { agents: { maxAuto: 'all' }, pipelines: { askWaitMs: 120_000 } } });
  agentFile('night-file-ask', 'Tidy the workspace and report what changed.', 'allow', 'ask');
  let now = 1_700_000_000_000;
  askClock.now = () => now;
  const waits: { ms: number; fire: () => void }[] = [];
  pipelineClock.after = (ms, fn) => { waits.push({ ms, fire: fn }); return waits.length; };

  const out = driverOn(rig).launch(spec('night-file-ask', rig.root, 'night-file-ask-1'));
  if ('refused' in out) throw new Error(out.refused);
  const c = rig.registry.bySession(out.sessionId)!;
  await rig.until(() => !!c.confirm);
  expect(fs.existsSync(path.join(rig.root, 'file-ask.txt'))).toBe(false);

  const wait = waits.find((w) => w.ms === 120_000);
  if (!wait) throw new Error('the unattended ask was never armed');
  now += 120_000;
  wait.fire();
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('DECLINED')));
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'night-file-ask-1'));
  expect(fs.existsSync(path.join(rig.root, 'file-ask.txt'))).toBe(false);
});

test('a scoped agent file launches on its scope: exact allow-list, dropped parts, toolLoading all', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'scoped' } }], [{ text: 'Done.' }]);
  // An on-demand config: a scoped run still sends its allow-list in full.
  const rig = conversationRig(model, { ai: { toolLoading: 'onDemand' } });
  fs.writeFileSync(path.join(rig.root, 'AGENTS.md'), 'RIG-PROJECT-RULES\n');
  const scopesDir = path.join(hostStateDir(), 'scopes');
  fs.mkdirSync(scopesDir, { recursive: true });
  const scopeFile = path.join(scopesDir, 'rig-scope.md');
  fs.writeFileSync(scopeFile, '---\ndescription: rig scope\ntools: todo\ndrop: agents-md, memory\n---\n');
  agentFiles.push(scopeFile);
  const agentsDir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(agentsDir, { recursive: true });
  const file = path.join(agentsDir, 'rig-scoped.md');
  fs.writeFileSync(file, '---\ndescription: rig scoped\nauto: reads\nwrites: deny\nscope: rig-scope\n---\nTidy and report.\n');
  agentFiles.push(file);

  const out = driverOn(rig).launch(spec('rig-scoped', rig.root, 'rig-scoped-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.requests.length > 0);
  const req = model.requests[0]!;
  const names = ((req.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
  expect(names).toEqual(['todo']);
  expect(JSON.stringify(req.messages)).not.toContain('RIG-PROJECT-RULES');
});

test('a plain agent file on the same rig still gets the project block — the drop is the scope\'s doing', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'plain' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model, { ai: { toolLoading: 'onDemand' } });
  fs.writeFileSync(path.join(rig.root, 'AGENTS.md'), 'RIG-PROJECT-RULES\n');
  agentFile('rig-plain');
  const out = driverOn(rig).launch(spec('rig-plain', rig.root, 'rig-plain-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.requests.length > 0);
  const req = model.requests[0]!;
  expect(JSON.stringify(req.messages)).toContain('RIG-PROJECT-RULES');
});

// ── the pipeline's name, and the lane a trigger lands in
test('the run row carries pipeline, sessionId and the trigger it came from', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'named' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('rig-named');
  trust(rig, 'rig-named');

  const out = driverOn(rig).launch({
    ...spec('rig-named', rig.root, 'rig-named-1'),
    source: { kind: 'schedule', id: 'morning-digest' },
    // Spaces around the name are the door's formatting, never part of the pipeline's name.
    pipeline: '  release-notes  ',
  });
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => readRuns('schedule:morning-digest').some((r) => r.dedupeKey === 'rig-named-1'));

  const row = readRuns('schedule:morning-digest').find((r) => r.dedupeKey === 'rig-named-1')!;
  expect(row.pipeline).toBe('release-notes');
  expect(row.sessionId).toBe(out.sessionId);
  expect(row.sourceKey).toBe('schedule:morning-digest');
  // The claim names the pipeline too, so a live run's desk row can say which one it is.
  expect(readDedupe().find((r) => r.dedupeKey === 'rig-named-1')?.pipeline).toBe('release-notes');
});

test('a plugin source starts in a lane of its own and names the plugin in the run message', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'called by a plugin' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('rig-called');
  trust(rig, 'rig-called');

  const out = driverOn(rig).launch({
    ...spec('rig-called', rig.root, 'rig-called-1'),
    source: { kind: 'plugin', plugin: 'repo' },
    pipeline: 'release-notes',
  });
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => readRuns('plugin:repo').some((r) => r.dedupeKey === 'rig-called-1'));
  const row = readRuns('plugin:repo').find((r) => r.dedupeKey === 'rig-called-1')!;
  expect(row.pipeline).toBe('release-notes');
  // The lane is the plugin's own: an event lane of the same plugin holds no such row.
  expect(readRuns('event:repo:release')).toEqual([]);
  // The run's first message says who asked, never that it was an event.
  expect(JSON.stringify(rig.requests[0])).toContain('a plugin call from repo');
});

test('a plugin source is labelled a plugin call, never an event', () => {
  expect(sourceLabel({ kind: 'person' })).toBe('the person');
  expect(sourceLabel({ kind: 'schedule', id: 'morning-digest' })).toBe('schedule «morning-digest»');
  expect(sourceLabel({ kind: 'event', plugin: 'repo', key: 'release' })).toBe('an event from repo (release)');
  expect(sourceLabel({ kind: 'plugin', plugin: 'repo' })).toBe('a plugin call from repo');
});

// ── the run's own session: its title and where it came from
test('a run titles its session "<pipeline> · <trigger>"', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'titled' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('rig-titled');
  trust(rig, 'rig-titled');

  const out = driverOn(rig).launch({
    ...spec('rig-titled', rig.root, 'rig-titled-1'),
    source: { kind: 'schedule', id: 's1' },
    pipeline: 'release-notes',
  });
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => rig.sessionFile(out.sessionId) !== null);
  // The title is the pipeline and its trigger, never the launch message's first line.
  expect(rig.sessionFile(out.sessionId)!.title).toBe('release-notes · schedule s1');
  await rig.until(() => readRuns('schedule:s1').some((r) => r.dedupeKey === 'rig-titled-1'));
});

test('an unknown pipeline falls back to the source words', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'unnamed pipeline' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('rig-unnamed');
  trust(rig, 'rig-unnamed');

  const out = driverOn(rig).launch({
    ...spec('rig-unnamed', rig.root, 'rig-unnamed-1'),
    source: { kind: 'schedule', id: 's1' },
  });
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => rig.sessionFile(out.sessionId) !== null);
  const file = rig.sessionFile(out.sessionId)!;
  expect(file.title).toBe('schedule s1');
  // With no pipeline named, the record calls the run by the agent file it works under.
  expect(file.source).toEqual({ kind: 'pipeline', name: 'rig-unnamed', agent: 'rig-unnamed', trigger: { kind: 'schedule', id: 's1' } });
  await rig.until(() => readRuns('schedule:s1').some((r) => r.dedupeKey === 'rig-unnamed-1'));
});

test('the session record keeps the source across a reload', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'with a source' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('release-notes');
  trust(rig, 'release-notes');
  const expected = { kind: 'pipeline' as const, name: 'release-notes', agent: 'release-notes', trigger: { kind: 'schedule' as const, id: 'morning-digest' } };

  const out = driverOn(rig).launch({
    ...spec('release-notes', rig.root, 'rig-source-1'),
    source: { kind: 'schedule', id: 'morning-digest' },
    pipeline: 'release-notes',
  });
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => readRuns('schedule:morning-digest').some((r) => r.dedupeKey === 'rig-source-1'));
  await rig.until(() => rig.sessionFile(out.sessionId) !== null);

  // The file read back from disk, and the row the list builds from it, both carry it.
  expect(rig.sessionFile(out.sessionId)!.source).toEqual(expected);
  const root = rig.registry.sessionRoot();
  if (!root) throw new Error('the rig has no sessions directory');
  const row = sessionRows(root, rig.registry.lockToken).find((r) => r.id === out.sessionId);
  expect(row?.title).toBe('release-notes · schedule morning-digest');
  expect(row?.source).toEqual(expected);
});

test('runTitle names the pipeline beside the trigger that started it', () => {
  expect(runTitle({ pipeline: 'release-notes', source: { kind: 'schedule', id: 'morning-digest' } })).toBe('release-notes · schedule morning-digest');
  expect(runTitle({ pipeline: 'release-notes', source: { kind: 'event', plugin: 'repo', key: 'release-watcher' } })).toBe('release-notes · event repo/release-watcher');
  expect(runTitle({ pipeline: 'release-notes', source: { kind: 'person' } })).toBe('release-notes · you');
  expect(runTitle({ pipeline: 'release-notes', source: { kind: 'plugin', plugin: 'repo' } })).toBe('release-notes · plugin repo');
  // No pipeline named — the source's own words stand alone.
  expect(runTitle({ source: { kind: 'schedule', id: 's1' } })).toBe('schedule s1');
  expect(runTitle({ source: { kind: 'event', plugin: 'repo', key: 'release-watcher' } })).toBe('event repo/release-watcher');
  expect(runTitle({ source: { kind: 'person' } })).toBe('you');
  expect(runTitle({ source: { kind: 'plugin', plugin: 'repo' } })).toBe('plugin repo');
  // A blank name is no name, and a long one cannot overrun the title width.
  expect(runTitle({ pipeline: '   ', source: { kind: 'person' } })).toBe('you');
  expect(runTitle({ pipeline: 'x'.repeat(100), source: { kind: 'person' } })).toHaveLength(TITLE_MAX);
});

// The run's launch message as the model reads it: the first user message of the run's
// first request, its text whether the wire carried one string or content parts.
function launchText(rig: Rig): string {
  const first = rig.sent(0).find((m) => m.role === 'user');
  const content = (first as { content?: unknown } | undefined)?.content;
  if (typeof content === 'string') return content;
  return (Array.isArray(content) ? content : [])
    .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
    .join('');
}

// ── a rehearsal: framed as one in the run's message and marked on its row
test('a rehearsal launch frames the rehearsal fact and the instruction line', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'rehearsed' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('rig-rehearsal');

  const out = driverOn(rig).launch({ ...spec('rig-rehearsal', rig.root, 'rig-rehearsal-1'), dryRun: true });
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-rehearsal-1'));

  const text = launchText(rig);
  // The rehearsal line sits where the launch's own instruction line sits: after the head,
  // before the seed and the facts.
  const head = text.indexOf('[Pipeline run: the person');
  const line = text.indexOf('This is a rehearsal: make no writes and change nothing.');
  const facts = text.indexOf("Facts from the run's source");
  expect(head).toBeGreaterThanOrEqual(0);
  expect(line).toBeGreaterThan(head);
  expect(facts).toBeGreaterThan(line);
  // The rehearsal is one fact of the block, framed as every other fact is.
  expect(text).toMatch(/<pipeline-fact n="[^"]+" label="rehearsal">\n<\/pipeline-fact n="[^"]+">/);
});

test('a normal launch has neither the rehearsal fact nor the rehearsal line', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'a real run' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('rig-not-rehearsal');

  const out = driverOn(rig).launch(spec('rig-not-rehearsal', rig.root, 'rig-not-rehearsal-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-not-rehearsal-1'));

  const text = launchText(rig);
  expect(text).toContain('[Pipeline run: the person');
  expect(text).not.toContain('This is a rehearsal');
  expect(text).not.toContain('label="rehearsal"');
  expect(text).not.toContain('Facts from');
});

test('a rehearsal is marked on its run row', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'rehearsal row' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('rig-dry-row');

  const out = driverOn(rig).launch({ ...spec('rig-dry-row', rig.root, 'rig-dry-row-1'), dryRun: true });
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-dry-row-1'));
  expect(readRuns('person').find((r) => r.dedupeKey === 'rig-dry-row-1')!.dryRun).toBe(true);

  // A run that was not a rehearsal carries no mark.
  const plain = new ScriptedModel();
  plain.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'real row' } }], [{ text: 'Done.' }]);
  const second = conversationRig(plain);
  agentFile('rig-real-row');
  const ran = driverOn(second).launch(spec('rig-real-row', second.root, 'rig-real-row-1'));
  if ('refused' in ran) throw new Error(ran.refused);
  await second.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-real-row-1'));
  expect(readRuns('person').find((r) => r.dedupeKey === 'rig-real-row-1')!.dryRun).toBeUndefined();
});

// ── the run row keeps the arguments the launch was given
test('a run row carries its launch params, and the desk re-runs with them', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'args kept' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFileWithParams('rig-args', 'ticket, version?');

  const out = driverOn(rig).launch({
    ...spec('rig-args', rig.root, 'rig-args-1'),
    pipeline: 'release-notes',
    params: { ticket: 'ABC-9', version: '1.2.3' },
  });
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => readRuns('person').some((r) => r.pipeline === 'release-notes' && r.dedupeKey === 'rig-args-1'));
  const row = readRuns('person').find((r) => r.dedupeKey === 'rig-args-1')!;
  expect(row.params).toEqual({ ticket: 'ABC-9', version: '1.2.3' });

  // The desk draws the row's args, and `r` on the ledger row asks for a run with them.
  const data: DeskData = {
    pipelines: [{
      name: 'release-notes',
      agent: 'rig-args',
      def: {
        name: 'release-notes',
        agent: 'rig-args',
        args: { ticket: { type: 'string' }, version: { type: 'string', required: false } },
        allow: '*',
        disabled: false,
        origin: { kind: 'person', path: '/state/pipelines/release-notes.yaml' },
      },
    }],
    schedules: [],
    triggers: [],
    runs: { 'release-notes': [row] },
  };
  const opened = deskStep(openDesk('pipelines', data), 'enter', data).state;
  const ledger = deskRows(opened, data);
  expect(ledger).toHaveLength(1);
  expect(ledger[0]?.detail).toContain('args: ticket=ABC-9 version=1.2.3');
  const again = deskStep(opened, 'r', data);
  expect(again.intent).toEqual({ kind: 'runAgain', row: ledger[0]!.runs![0]! });
  expect(again.intent?.kind === 'runAgain' ? again.intent.row.params : undefined).toEqual({ ticket: 'ABC-9', version: '1.2.3' });

  // A launch with no params writes no `params` key at all.
  const plain = new ScriptedModel();
  plain.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'no args' } }], [{ text: 'Done.' }]);
  const second = conversationRig(plain);
  agentFile('rig-no-args');
  const bare = driverOn(second).launch(spec('rig-no-args', second.root, 'rig-no-args-1'));
  if ('refused' in bare) throw new Error(bare.refused);
  await second.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-no-args-1'));
  expect('params' in readRuns('person').find((r) => r.dedupeKey === 'rig-no-args-1')!).toBe(false);
});

test('a run row redacts a secret passed as a launch param', async () => {
  const { buildSecretSet, setActiveSecrets } = await import('../assistant/secrets.ts');
  const token = 'param-secret-token-123';
  setActiveSecrets(buildSecretSet({}, { WIKI_TOKEN: token }));
  try {
    const model = new ScriptedModel();
    model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'secret arg' } }], [{ text: 'Done.' }]);
    const rig = conversationRig(model);
    agentFileWithParams('rig-secret-arg', 'ticket', 'Work the ticket {{ticket}}.');

    const out = driverOn(rig).launch({ ...spec('rig-secret-arg', rig.root, 'rig-secret-arg-1'), params: { ticket: token } });
    if ('refused' in out) throw new Error(out.refused);
    await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-secret-arg-1'));
    expect(readRuns('person').find((r) => r.dedupeKey === 'rig-secret-arg-1')!.params).toEqual({ ticket: '‹secret WIKI_TOKEN›' });
  } finally {
    setActiveSecrets(null);
  }
});

test('a dryRun that is neither true nor false refuses the launch by name', () => {
  const rig = conversationRig(new ScriptedModel());
  agentFile('rig-bad-dry');
  const out = driverOn(rig).launch({ ...spec('rig-bad-dry', rig.root, 'rig-bad-dry-1'), dryRun: 'yes' as unknown as boolean });
  expect('refused' in out && out.refused).toBe('pipelineLaunch: dryRun must be true or false');
});

// ── a run without a project
test('a launch with no project starts in the shell default and reads no project file', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'no project' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('rig-no-project');
  // A project's own agent file and its AGENTS.md sit under the rig's only root: a launch
  // that names no project reads neither.
  const projectAgents = path.join(rig.root, '.flow-assist', 'agents');
  fs.mkdirSync(projectAgents, { recursive: true });
  const projectAgent = path.join(projectAgents, 'rig-project-only.md');
  fs.writeFileSync(projectAgent, '---\ndescription: rig project only\nauto: reads\nwrites: ask\n---\nTidy the workspace.\n');
  agentFiles.push(projectAgent);
  fs.writeFileSync(path.join(rig.root, 'AGENTS.md'), 'RIG-PROJECT-RULES\n');

  const driver = driverOn(rig);
  const unseen = driver.launch({ agentFile: 'rig-project-only', dedupeKey: 'rig-project-only-1', source: { kind: 'person' } });
  expect('refused' in unseen && unseen.refused).toContain('unknown agent file rig-project-only');

  const out = driver.launch({ agentFile: 'rig-no-project', dedupeKey: 'rig-no-project-1', source: { kind: 'person' } });
  if ('refused' in out) throw new Error(out.refused);
  const c = rig.registry.bySession(out.sessionId)!;
  // The shell sits in its own default directory, and the run reads no project's AGENTS.md.
  expect(c.shell.cwd()).toBe(shellCwd(rig.config as Parameters<typeof shellCwd>[0]));
  expect(c.project.files).toEqual([]);
  await rig.until(() => model.requests.length > 0);
  expect(JSON.stringify(rig.requests[0])).not.toContain('RIG-PROJECT-RULES');
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-no-project-1'));
  // The session belongs to no project: its record carries `project: null`, and its file
  // sits at the top level of the sessions directory, not under a project's mirror.
  await rig.until(() => rig.sessionFile(out.sessionId) !== null);
  expect(rig.sessionFile(out.sessionId)!.project).toBeNull();
  expect(c.currentProject()).toBeNull();
});

test('a launch with a project records that project on its session', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'with a project' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('rig-with-project');

  const out = driverOn(rig).launch(spec('rig-with-project', rig.root, 'rig-with-project-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'rig-with-project-1'));
  await rig.until(() => rig.sessionFile(out.sessionId) !== null);
  expect(rig.sessionFile(out.sessionId)!.project).toBe(rig.root);
});

test('a launch naming a project outside shell.roots still refuses by name', () => {
  const rig = conversationRig(new ScriptedModel());
  agentFile('rig-outside');
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-rig-outside-')));
  strayDirs.push(outside);

  const out = driverOn(rig).launch(spec('rig-outside', outside, 'rig-outside-1'));
  expect('refused' in out && out.refused).toBe(`pipelineLaunch: bad project ${outside} — not a directory the shell may start in (shell.roots)`);
});
