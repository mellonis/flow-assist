// Recovery and the pickup sweep: a daemon that dies mid-pipeline is re-opened, and the
// runs whose ledger row has no verdict are resumed under the daemon's own voice. The
// crash is the registry's own exit close (the same one a process exit runs); the restart
// is a second brain over the same sessions directory and the same temp state. Nothing
// sleeps: the beacon clocks are seams a test moves.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { closeRigs, conversationRig, type Rig } from '../__tests__/helpers/conversation.ts';
import { ScriptedModel, settle, firstUser } from '../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../assistant/brain.ts';
import { askClock } from '../assistant/child-ask-guard.ts';
import { closeInterruptedAsk } from '../assistant/pipeline-recovery.ts';
import { pipelineClock } from '../assistant/pipeline-runs.ts';
import { appendRun, forgetDedupe, pipelinesDir, readDedupe, readRuns, recordDedupe } from '../assistant/runs-ledger.ts';
import { acquireLock, archiveSession, listSessions, releaseLock } from '../assistant/sessions.ts';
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
  for (const b of brains.splice(0)) {
    try { b.closeAll('exit'); } catch { /* a closed brain is nothing to close */ }
  }
  closeRigs();
  // Every claim a test leaves is dropped, so a later test in this file never sees it as a
  // candidate — a hold-out leaves its claim in place on purpose, and the runs ledger is
  // shared across the file.
  try {
    forgetDedupe('person', [
      'recover-basic-1', 'recover-ask-1', 'recover-park-1', 'recover-twin-1', 'recover-stale-1',
      'recover-claim-1', 'recover-two-a-1', 'recover-two-b-1', 'recover-handback-1', 'recover-ghost-1',
      'recover-rolled-1', 'recover-cover-1', 'recover-lock-1', 'recover-chain-1', 'recover-mixed-a-1',
      'recover-mixed-b-1', 'recover-role-1', 'recover-rolled-later', 'recover-cover-older',
      'recover-covered-1', 'recover-covered-long', 'recover-bad-a-1', 'recover-bad-b-1',
      'recover-undated-1', 'recover-undated-older', 'recover-archived-1',
    ]);
  } catch { /* no registry */ }
  // The agents directory is the process's host state and outlives this file: leave no
  // file a later test's agent finder would list.
  for (const file of agentFiles.splice(0)) fs.rmSync(file, { force: true });
});

function agentFile(name: string, body = 'Tidy the workspace and report what changed.', header = ''): string {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n${header}---\n${body}\n`);
  agentFiles.push(file);
  return file;
}

// A brain and the door the chat drives it through: the daemon's half of the host.
function brainOn(rig: Rig): { brain: Brain; client: LocalBrainClient } {
  const brain = createBrain({
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    notify: () => {},
    sessionsDir: () => rig.sessionsDir,
    canAsk: true,
    exitHook: false,
  });
  brains.push(brain);
  return { brain, client: new LocalBrainClient(brain) };
}

const spec = (agent: string, project: string, dedupeKey: string): PipelineLaunchSpec => ({
  agentFile: agent,
  project,
  dedupeKey,
  source: { kind: 'person' },
});

const openRow = (key: string) => readRuns('person').find((r) => r.dedupeKey === key && r.verdict === undefined);
// The newest verdict row for a key: a run can leave both a crash row and the verdict
// row that closes it, and the verdict is what the test reads.
const rowOf = (key: string) => readRuns('person').find((r) => r.dedupeKey === key && r.verdict !== undefined);
const claimOf = (key: string) => readDedupe().find((r) => r.sourceKey === 'person' && r.dedupeKey === key);

// The daemon dies the way a process exit takes it: the registry's ordered exit close.
async function crash(rig: Rig, brain: Brain, key: string): Promise<void> {
  brain.closeAll('exit');
  await rig.until(() => !!openRow(key));
}

test('a daemon restart resumes a run that died without a verdict', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the recovered run finished' } }],
    [{ text: 'Done.' }],
  );
  const rig = conversationRig(model);
  agentFile('recover-basic');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-basic', rig.root, 'recover-basic-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);
  await crash(rig, first.brain, 'recover-basic-1');

  // The re-opened daemon: a fresh registry and driver over the same sessions directory.
  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect(swept).toMatchObject({ ok: true, recovered: [out.sessionId] });

  // The run was resumed under the daemon's own voice, re-read its agent file and declared.
  await rig.until(() => !!rowOf('recover-basic-1')?.verdict);
  const row = rowOf('recover-basic-1')!;
  expect(row.verdict).toBe('outcome');
  expect(row.summary).toBe('the recovered run finished');
  expect(row.recovered).toBe(true);
  expect(model.requests.some((r) => JSON.stringify(r).includes('resuming it'))).toBe(true);
  expect(model.requests.some((r) => JSON.stringify(r).includes('[Pipeline run:'))).toBe(true);
});

test('a run that died mid-ask takes the no-answer path and keeps going', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'ask_user', args: { questions: [{ question: 'Which branch should the tidy use?', options: [{ label: 'main' }, { label: 'the tip' }] }] } }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'proceeded on the no-answer' } }],
    [{ text: 'Done.' }],
  );
  const rig = conversationRig(model);
  agentFile('recover-ask');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-ask', rig.root, 'recover-ask-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => !!first.brain.registry.bySession(out.sessionId)?.question);
  await crash(rig, first.brain, 'recover-ask-1');

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect(swept).toMatchObject({ ok: true, recovered: [out.sessionId] });

  // The recovered turn read the no-answer result BEFORE the resuming message: the ask
  // was settled by the no-answer path, never left waiting to be asked again.
  await rig.until(() => !!rowOf('recover-ask-1')?.verdict);
  expect(rowOf('recover-ask-1')!.verdict).toBe('outcome');
  const resumed = model.requests.find((r) => JSON.stringify(r).includes('resuming it'));
  expect(resumed).toBeTruthy();
  const text = JSON.stringify(resumed);
  expect(text).toContain('dismissed the question without answering');
  expect(text.indexOf('dismissed the question without answering')).toBeLessThan(text.indexOf('resuming it'));
});

test('a parked session is never resumed', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'defer: waiting for a sign' }]);
  const rig = conversationRig(model, { extra: { pipelines: { restWaitMs: 60_000 } } });
  agentFile('recover-park');
  const first = brainOn(rig);

  // The run defers and comes to rest, then the person parks it: their word wins for good.
  const waits: { ms: number; fire: () => void }[] = [];
  pipelineClock.after = (ms, fn) => { waits.push({ ms, fire: fn }); return waits.length; };
  pipelineClock.clear = () => {};
  const out = await first.client.pipelineLaunch(spec('recover-park', rig.root, 'recover-park-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => waits.some((w) => w.ms === 60_000));
  const parked = await first.client.close(out.sessionId, 'park');
  if ('refused' in parked) throw new Error(parked.refused);
  await rig.until(() => rowOf('recover-park-1')?.verdict === 'cancelled');
  const requests = model.requests.length;
  first.brain.closeAll('exit');

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect(swept).toMatchObject({ ok: true, recovered: [] });
  await settle();
  // No turn was started behind the person's park.
  expect(model.requests).toHaveLength(requests);
  expect(rowOf('recover-park-1')!.verdict).toBe('cancelled');
  expect(readRuns('person').filter((r) => r.dedupeKey === 'recover-park-1')).toHaveLength(1);
});

test('an archived session is never resumed', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'should never run' } }],
    [{ text: 'Done.' }],
  );
  const rig = conversationRig(model);
  agentFile('recover-archived');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-archived', rig.root, 'recover-archived-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);
  await crash(rig, first.brain, 'recover-archived-1');
  const requests = model.requests.length;

  // The person archives the session before the next sweep: the archive is their word.
  const info = listSessions(rig.sessionsDir!).find((s) => s.id === out.sessionId);
  if (!info) throw new Error('the session is listed');
  expect(archiveSession(info.dir, out.sessionId, 'tok-test')).toBe('archived');

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect(swept).toMatchObject({ ok: true, recovered: [] });
  await settle();
  // No turn was started and no plain journal was written beside the archive.
  expect(model.requests).toHaveLength(requests);
  expect(rowOf('recover-archived-1')?.verdict).toBe('cancelled');
  expect(fs.existsSync(path.join(info.dir, `${out.sessionId}.log.jsonl.gz`))).toBe(true);
  expect(fs.existsSync(path.join(info.dir, `${out.sessionId}.log.jsonl`))).toBe(false);
});

test('recovery never twins a run that is alive', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }, { tool: 'set_outcome', args: { status: 'done', summary: 'the live run finished' } }],
    [{ text: 'Done.' }],
  );
  const rig = conversationRig(model);
  agentFile('recover-twin');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-twin', rig.root, 'recover-twin-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);

  // The claim has no verdict row yet, but its session is a live run in this daemon: the
  // sweep must leave it alone.
  const swept = await first.client.pipelineRecover();
  expect(swept).toMatchObject({ ok: true, recovered: [] });
  expect(first.brain.registry.bySession(out.sessionId)?.busy).toBe(true);
  expect(model.requests).toHaveLength(1);

  // The live run finishes on its own, exactly once.
  model.release();
  await rig.until(() => !!rowOf('recover-twin-1')?.verdict);
  expect(readRuns('person').filter((r) => r.dedupeKey === 'recover-twin-1')).toHaveLength(1);
  expect(rowOf('recover-twin-1')!.recovered).toBeUndefined();
});

test('a record whose agent file hash no longer matches refuses recovery by name', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }], [{ tool: 'set_outcome', args: { status: 'done', summary: 'never runs' } }]);
  const rig = conversationRig(model);
  const file = agentFile('recover-stale', 'The instructions the run started with.');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-stale', rig.root, 'recover-stale-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);
  await crash(rig, first.brain, 'recover-stale-1');

  // The file changed after the run started; the person has not started it again, so the
  // accepted record still names the old bytes. Recovery never auto-runs a changed file.
  fs.writeFileSync(file, '---\ndescription: recover-stale pipeline\nauto: reads\nwrites: ask\n---\nA different body.\n');
  const requests = model.requests.length;
  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect('refused' in swept).toBe(true);
  if ('refused' in swept) {
    expect(swept.refused).toContain('@recover-stale');
    expect(swept.refused).toContain('hash');
  }
  await settle();
  // Nothing ran, and the open row is left for the person's attention, never auto-declared.
  expect(model.requests).toHaveLength(requests);
  expect(openRow('recover-stale-1')).toBeTruthy();
});

test('a claim the ledger cannot cover is held out, never resurrected from the claim alone', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'never auto-runs' } }],
    [{ text: 'Done.' }],
  );
  const rig = conversationRig(model);
  agentFile('recover-claim');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-claim', rig.root, 'recover-claim-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);
  await crash(rig, first.brain, 'recover-claim-1');

  // With the ledger gone the claim cannot be attested either: no row of its own and no
  // window that reaches back past it, so the sweep holds it out by name instead of
  // resurrecting work it cannot prove is still open.
  fs.rmSync(path.join(pipelinesDir(), 'runs'), { recursive: true, force: true });
  expect(readRuns('person').filter((r) => r.dedupeKey === 'recover-claim-1')).toHaveLength(0);
  const requests = model.requests.length;

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect('refused' in swept).toBe(true);
  if ('refused' in swept) {
    expect(swept.refused).toContain('recover-claim-1');
    expect(swept.refused).toContain('ledger');
  }
  await settle();
  expect(model.requests).toHaveLength(requests);
  expect(claimOf('recover-claim-1')).toBeTruthy();
});

test("a claim newer than the ledger's oldest row is recovered from the claim", async () => {
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'recovered over an older ledger' } }],
    [{ text: 'Done.' }],
  );
  const rig = conversationRig(model);
  agentFile('recover-cover');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-cover', rig.root, 'recover-cover-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);
  await crash(rig, first.brain, 'recover-cover-1');
  const claim = claimOf('recover-cover-1')!;

  // A hard exit before the run's own row landed, while the source already has an older
  // row: the ledger's window reaches back past the claim, so its silence about the key
  // is attested open — a crash before the first row.
  fs.rmSync(path.join(pipelinesDir(), 'runs'), { recursive: true, force: true });
  const retiredAt = new Date(Date.parse(claim.at) - 60_000).toISOString();
  appendRun({
    sourceKey: 'person',
    dedupeKey: 'recover-cover-older',
    startedAt: retiredAt,
    endedAt: retiredAt,
    verdict: 'stopped',
    deferrals: [],
  }, 100);

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect(swept).toMatchObject({ ok: true, recovered: [out.sessionId] });
  await rig.until(() => !!rowOf('recover-cover-1')?.verdict);
  expect(rowOf('recover-cover-1')!.verdict).toBe('outcome');
  expect(rowOf('recover-cover-1')!.recovered).toBe(true);
});

test('a finished run whose verdict row is gone is not resurrected', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'The tidy is done for now.' }]);
  const rig = conversationRig(model, { extra: { pipelines: { keepRuns: 1 } } });
  agentFile('recover-rolled');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-rolled', rig.root, 'recover-rolled-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => rowOf('recover-rolled-1')?.verdict === 'stopped');
  first.brain.closeAll('exit');
  // A busy source rolls the finished run's row out of the ledger's window; its claim lives
  // on, so the sweep must not read the missing row as an open run.
  appendRun({
    sourceKey: 'person',
    dedupeKey: 'recover-rolled-later',
    startedAt: new Date(Date.now() + 60_000).toISOString(),
    endedAt: new Date().toISOString(),
    verdict: 'stopped',
    deferrals: [],
  }, 1);
  expect(readRuns('person').some((r) => r.dedupeKey === 'recover-rolled-1')).toBe(false);
  const requests = model.requests.length;

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect('refused' in swept).toBe(true);
  if ('refused' in swept) {
    expect(swept.refused).toContain('recover-rolled-1');
    expect(swept.refused).toContain('ledger');
  }
  await settle();
  expect(model.requests).toHaveLength(requests);
});

test('a window-padded ledger is not attestation', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'The tidy is done for now.' }]);
  const rig = conversationRig(model, { extra: { pipelines: { keepRuns: 1 } } });
  agentFile('recover-covered');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-covered', rig.root, 'recover-covered-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => rowOf('recover-covered-1')?.verdict === 'stopped');
  first.brain.closeAll('exit');
  const claim = claimOf('recover-covered-1')!;

  // A long run started before the claim but appended its row near the end: its LAUNCH stamp
  // pads the kept window even though the finished claim's own rows have rolled out. The
  // window trims by append order, so the kept row's real finish — not its start — is what
  // can say how far back the window reaches. Reading the old stamp as the append moment is
  // how a finished run is resurrected.
  fs.rmSync(path.join(pipelinesDir(), 'runs'), { recursive: true, force: true });
  appendRun({
    sourceKey: 'person',
    dedupeKey: 'recover-covered-long',
    startedAt: new Date(Date.parse(claim.at) - 600_000).toISOString(),
    endedAt: new Date(Date.parse(claim.at) + 600_000).toISOString(),
    verdict: 'stopped',
    deferrals: [],
  }, 1);
  expect(readRuns('person').some((r) => r.dedupeKey === 'recover-covered-1')).toBe(false);
  const requests = model.requests.length;

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect('refused' in swept).toBe(true);
  if ('refused' in swept) {
    expect(swept.refused).toContain('recover-covered-1');
    expect(swept.refused).toContain('ledger');
  }
  await settle();
  expect(model.requests).toHaveLength(requests);
});

test('a kept row whose append moment cannot be read is doubt, never attestation', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }]);
  const rig = conversationRig(model, { extra: { pipelines: { keepRuns: 1 } } });
  agentFile('recover-undated');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-undated', rig.root, 'recover-undated-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);
  await crash(rig, first.brain, 'recover-undated-1');
  const claim = claimOf('recover-undated-1')!;

  // A row with no `endedAt` has no append moment. Its old `startedAt` would pass the claim
  // if read as one, but the start says nothing about where the window begins: the sweep
  // treats the unreadable stamp as doubt and holds the claim out.
  fs.rmSync(path.join(pipelinesDir(), 'runs'), { recursive: true, force: true });
  appendRun({
    sourceKey: 'person',
    dedupeKey: 'recover-undated-older',
    startedAt: new Date(Date.parse(claim.at) - 60_000).toISOString(),
    verdict: 'stopped',
    deferrals: [],
  }, 100);

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect('refused' in swept).toBe(true);
  if ('refused' in swept) {
    expect(swept.refused).toContain('recover-undated-1');
    expect(swept.refused).toContain('ledger');
  }
});

test("a restore failure releases the session's lock", async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }]);
  const rig = conversationRig(model);
  agentFile('recover-lock');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-lock', rig.root, 'recover-lock-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);
  await crash(rig, first.brain, 'recover-lock-1');

  const restarted = brainOn(rig);
  // The session cannot be opened after the sweep has taken its lock.
  (restarted.brain.registry as unknown as { restore: () => never }).restore = () => { throw new Error('cannot restore'); };
  const swept = await restarted.client.pipelineRecover();
  expect('refused' in swept).toBe(true);
  if ('refused' in swept) expect(swept.refused).toContain('could not be opened');
  const info = listSessions(rig.sessionsDir!).find((s) => s.id === out.sessionId)!;
  expect(acquireLock(info.dir, out.sessionId, 'another-process').status).toBe('acquired');
  releaseLock(info.dir, out.sessionId, 'another-process');
});

test("a recovered key's stale crash row is not a live chain", async () => {
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }],
    [{ text: 'The run rests without a declaration.' }],
  );
  const rig = conversationRig(model);
  agentFile('recover-chain');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-chain', rig.root, 'recover-chain-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);
  await crash(rig, first.brain, 'recover-chain-1');

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect(swept).toMatchObject({ ok: true, recovered: [out.sessionId] });
  await rig.until(() => rowOf('recover-chain-1')?.verdict === 'stopped');
  // The crash row is still open beside the verdict row the recovery wrote.
  expect(readRuns('person').filter((r) => r.dedupeKey === 'recover-chain-1' && r.verdict === undefined)).toHaveLength(1);
  expect(rowOf('recover-chain-1')!.recovered).toBe(true);

  // A person reopens the finished session: a live conversation, not a live run.
  const opened = await restarted.client.openSession(out.sessionId);
  if ('refused' in opened) throw new Error(opened.refused);
  const triggered = await restarted.client.pipelineTrigger({ source: { kind: 'person' }, dedupeKey: 'recover-chain-1', facts: [] });
  expect('refused' in triggered).toBe(true);
  if ('refused' in triggered) expect(triggered.refused).toContain('no live run');
});

test('a mixed sweep names the runs it recovered and the one it held out', async () => {
  const model = new ScriptedModel();
  const runA = model.when((req) => firstUser(req).includes('@recover-mixed-a'));
  runA.script([{ hold: true }], [{ tool: 'set_outcome', args: { status: 'done', summary: 'the recoverable run finished' } }], [{ text: 'Done.' }]);
  const runB = model.when((req) => firstUser(req).includes('@recover-mixed-b'));
  runB.script([{ hold: true }]);
  const rig = conversationRig(model);
  agentFile('recover-mixed-a');
  const fileB = agentFile('recover-mixed-b', 'The instructions run B started with.');
  const first = brainOn(rig);

  const a = await first.client.pipelineLaunch(spec('recover-mixed-a', rig.root, 'recover-mixed-a-1'));
  if ('refused' in a) throw new Error(a.refused);
  await rig.until(() => runA.held);
  const b = await first.client.pipelineLaunch(spec('recover-mixed-b', rig.root, 'recover-mixed-b-1'));
  if ('refused' in b) throw new Error(b.refused);
  await rig.until(() => runB.held);
  await crash(rig, first.brain, 'recover-mixed-a-1');
  await rig.until(() => !!openRow('recover-mixed-b-1'));
  // Run B's file changed: it is held out by name while A is resumed.
  fs.writeFileSync(fileB, '---\ndescription: recover-mixed-b pipeline\nauto: reads\nwrites: ask\n---\nA different body.\n');

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect('refused' in swept).toBe(true);
  if ('refused' in swept) {
    expect(swept.refused).toContain(`recovered 1: ${a.sessionId}`);
    expect(swept.refused).toContain('@recover-mixed-b');
  }
});

test('a recovered run re-derives the model role', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'ran on the new role' } }],
    [{ text: 'Done.' }],
  );
  const rig = conversationRig(model, { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' }, 'role-model-one': { role: 'fast' }, 'role-model-two': {} } } } } });
  agentFile('recover-role', 'Tidy on the fast role.', 'model: fast\n');
  const first = brainOn(rig);

  const out = await first.client.pipelineLaunch(spec('recover-role', rig.root, 'recover-role-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);
  await crash(rig, first.brain, 'recover-role-1');
  // The person moved the role while the daemon was down: the recovered run reads it now.
  const models = (rig.config.ai as { providers?: { default?: { models?: Record<string, Record<string, unknown>> } } }).providers!.default!.models!;
  delete models['role-model-one'].role;
  models['role-model-two'].role = 'fast';

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect(swept).toMatchObject({ ok: true, recovered: [out.sessionId] });
  await rig.until(() => !!rowOf('recover-role-1')?.verdict);
  expect(model.requests.some((r) => (r as { model?: unknown }).model === 'role-model-two')).toBe(true);
});

test('an interrupted call that was not a question is closed with the honest error', () => {
  const rig = conversationRig(new ScriptedModel());
  const api = rig.conv.api as Record<string, unknown>[];
  api.push({
    role: 'assistant',
    content: '',
    tool_calls: [{ id: 'call-read-1', type: 'function', function: { name: 'workspace_read', arguments: '{"path":"notes.md"}' } }],
  });
  closeInterruptedAsk(rig.conv, null);
  const last = api.at(-1)!;
  expect(last.role).toBe('tool');
  expect(last.tool_call_id).toBe('call-read-1');
  expect(String(last.content)).toStartWith('ERROR:');
  expect(String(last.content)).not.toContain('consented');
});

test('two dead runs are resumed in one sweep, each once', async () => {
  const model = new ScriptedModel();
  // Each run gets its own script, told apart by the agent file its launch message names:
  // two runs at work at the crash, and each resumes into its own turns.
  const runA = model.when((req) => firstUser(req).includes('@recover-two-a'));
  runA.script([{ hold: true }], [{ tool: 'set_outcome', args: { status: 'done', summary: 'the first run finished' } }], [{ text: 'Done.' }]);
  const runB = model.when((req) => firstUser(req).includes('@recover-two-b'));
  runB.script([{ hold: true }], [{ tool: 'set_outcome', args: { status: 'done', summary: 'the second run finished' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('recover-two-a');
  agentFile('recover-two-b');
  const first = brainOn(rig);

  const a = await first.client.pipelineLaunch(spec('recover-two-a', rig.root, 'recover-two-a-1'));
  if ('refused' in a) throw new Error(a.refused);
  await rig.until(() => runA.held);
  const b = await first.client.pipelineLaunch(spec('recover-two-b', rig.root, 'recover-two-b-1'));
  if ('refused' in b) throw new Error(b.refused);
  await rig.until(() => runB.held);
  await crash(rig, first.brain, 'recover-two-a-1');
  await rig.until(() => !!openRow('recover-two-b-1'));

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect(swept).toMatchObject({ ok: true, recovered: [a.sessionId, b.sessionId] });
  await rig.until(() => !!rowOf('recover-two-a-1')?.verdict && !!rowOf('recover-two-b-1')?.verdict);
  for (const key of ['recover-two-a-1', 'recover-two-b-1']) {
    const rows = readRuns('person').filter((r) => r.dedupeKey === key);
    // The crash left its open row; the pick-up appended the run's own verdict exactly
    // once. No third row, and no twin recovered behind it.
    expect(rows.filter((r) => r.recovered === true)).toHaveLength(1);
    expect(rows.filter((r) => r.verdict === undefined)).toHaveLength(1);
    const done = rows.find((r) => r.recovered === true)!;
    expect(done.verdict).toBe('outcome');
  }
});

test('one bad candidate does not stop the sweep', async () => {
  const model = new ScriptedModel();
  const runA = model.when((req) => firstUser(req).includes('@recover-bad-a'));
  runA.script([{ hold: true }]);
  const runB = model.when((req) => firstUser(req).includes('@recover-bad-b'));
  runB.script([{ hold: true }], [{ tool: 'set_outcome', args: { status: 'done', summary: 'the second run finished' } }], [{ text: 'Done.' }]);
  const rig = conversationRig(model);
  agentFile('recover-bad-a');
  agentFile('recover-bad-b');
  const first = brainOn(rig);

  const a = await first.client.pipelineLaunch(spec('recover-bad-a', rig.root, 'recover-bad-a-1'));
  if ('refused' in a) throw new Error(a.refused);
  await rig.until(() => runA.held);
  const b = await first.client.pipelineLaunch(spec('recover-bad-b', rig.root, 'recover-bad-b-1'));
  if ('refused' in b) throw new Error(b.refused);
  await rig.until(() => runB.held);
  await crash(rig, first.brain, 'recover-bad-a-1');
  await rig.until(() => !!openRow('recover-bad-b-1'));

  // The first restored candidate cannot be prepared: its prep seam throws after the sweep
  // has taken its lock. The sweep names it and sets it down, then resumes the second.
  const restarted = brainOn(rig);
  const original = restarted.brain.registry.restore.bind(restarted.brain.registry);
  let stubbed = false;
  (restarted.brain.registry as unknown as { restore: typeof original }).restore = ((...args: Parameters<typeof original>) => {
    const c = original(...args);
    if (!stubbed) {
      stubbed = true;
      c.setAutoMode = () => { throw new Error('a bad prep seam'); };
    }
    return c;
  }) as typeof original;

  const swept = await restarted.client.pipelineRecover();
  expect('refused' in swept).toBe(true);
  if ('refused' in swept) {
    expect(swept.refused).toContain('recover-bad-a-1');
    expect(swept.refused).toContain('could not be prepared');
    expect(swept.refused).toContain(`recovered 1: ${b.sessionId}`);
  }
  await rig.until(() => !!rowOf('recover-bad-b-1')?.verdict);
  expect(rowOf('recover-bad-b-1')!.verdict).toBe('outcome');
  expect(rowOf('recover-bad-b-1')!.recovered).toBe(true);
  // The held-out candidate left its claim open for a person and its lock free for another
  // process: one bad run never strands the session.
  expect(claimOf('recover-bad-a-1')?.recovered).toBeUndefined();
  const info = listSessions(rig.sessionsDir!).find((s) => s.id === a.sessionId)!;
  expect(acquireLock(info.dir, a.sessionId, 'another-process').status).toBe('acquired');
  releaseLock(info.dir, a.sessionId, 'another-process');
});

test('a run whose person left keeps handedBack when recovery finishes it', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'defer: waiting for a sign' }],
    [{ hold: true }, { text: 'I steer it from here.' }],
    // The hand-back turn, held when the daemon dies: the person had left before it began.
    [{ hold: true }, { text: 'The person left.' }],
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'finished after the person left' } }],
    [{ text: 'Done.' }],
  );
  const rig = conversationRig(model, { extra: { pipelines: { restWaitMs: 60_000, handbackMs: 300_000 } } });
  agentFile('recover-handback');
  const first = brainOn(rig);
  let now = 1_700_000_000_000;
  askClock.now = () => now;
  const waits: { ms: number; fire: () => void }[] = [];
  pipelineClock.after = (ms, fn) => { const hold = { ms, fire: fn }; waits.push(hold); return hold; };
  pipelineClock.clear = () => {};
  const last = (ms: number) => waits.filter((w) => w.ms === ms).at(-1);

  const out = await first.client.pipelineLaunch(spec('recover-handback', rig.root, 'recover-handback-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => !!last(60_000));

  // The person takes the wheel and leaves; the hand-back clock puts it back in the
  // daemon's hand, and its turn is the one that was running when the process died.
  await first.client.send(out.sessionId, 'Take it the other way.');
  await rig.until(() => model.held);
  model.release();
  await rig.until(() => !first.brain.registry.bySession(out.sessionId)?.busy);
  await first.client.retire(out.sessionId);
  now += 300_000;
  last(300_000)!.fire();
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('The person has stepped away')));
  await rig.until(() => model.held);
  await crash(rig, first.brain, 'recover-handback-1');

  const restarted = brainOn(rig);
  const swept = await restarted.client.pipelineRecover();
  expect(swept).toMatchObject({ ok: true, recovered: [out.sessionId] });
  await rig.until(() => !!rowOf('recover-handback-1')?.verdict);
  const row = rowOf('recover-handback-1')!;
  expect(row.verdict).toBe('outcome');
  expect(row.recovered).toBe(true);
  expect(row.handedBack).toBe(true);
  expect(row.driver).toBe('auto');
});

test('a claim whose session never saved is named, never left open', async () => {
  const rig = conversationRig(new ScriptedModel());
  const restarted = brainOn(rig);
  // A crash between the claim and the session's first save: the claim names a session
  // that has no file, so nothing can be resumed.
  recordDedupe({ dedupeKey: 'recover-ghost-1', sourceKey: 'person', sessionId: 'ses_20260101_000000_0000', at: new Date().toISOString(), agentFile: 'recover-ghost', agentHash: 'unknown' });

  const swept = await restarted.client.pipelineRecover();
  expect(swept).toMatchObject({ ok: true, recovered: [] });
  // The open claim is closed with a named failure, not left in silent limbo.
  const row = rowOf('recover-ghost-1')!;
  expect(row.verdict).toBe('cancelled');
  expect(row.summary?.startsWith('error:')).toBe(true);
  expect(row.summary).toContain('ses_20260101_000000_0000');
});
