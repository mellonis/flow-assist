// The runs reply names the work at hand: the ledger's finished rows beside the runs the
// daemon drives now, and an ask a run holds carries the instant its window closes.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { readRuns } from '../../assistant/runs-ledger.ts';
import { activeSecrets, buildSecretSet, setActiveSecrets } from '../../assistant/secrets.ts';
import { hostStateDir } from '../../config/load.ts';
import { LocalBrainClient } from '../local.ts';
import type { BrainEvent, PipelineLaunchSpec } from '../protocol.ts';
import * as daemon from '../daemon.ts';

const brains: Brain[] = [];
// The agent files a test writes live under the process's host state: the next test in
// this process would list them in every prompt, so each is removed when its test ends.
const agentFiles: string[] = [];
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
  for (const file of agentFiles.splice(0)) fs.rmSync(file, { force: true });
});

// A person's agent file under the host's own state directory (a temp directory of this
// test process): the file the launch is given by name.
function agentFile(name: string): string {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n---\nTidy the workspace and report what changed.\n`);
  agentFiles.push(file);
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

const spec = (agent: string, project: string, dedupeKey: string): PipelineLaunchSpec => ({
  agentFile: agent,
  project,
  dedupeKey,
  source: { kind: 'person' },
});

test('the live runs ride the runs reply beside the ledger rows', async () => {
  const model = new ScriptedModel();
  // The first turn holds before it declares: the run is live, and its ledger row has not
  // landed. Releasing it lets the declaration through and the row follows.
  model.script(
    [{ hold: true }, { tool: 'set_outcome', args: { status: 'done', summary: 'declared' } }],
    [{ text: 'Done.' }],
  );
  const { rig, client } = brainOn(model);
  agentFile('live-row');

  const out = await client.pipelineLaunch(spec('live-row', rig.root, 'live-row-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);

  const during = await client.pipelineRuns('person');
  expect(during.ok).toBe(true);
  expect(during.rows.some((r) => r.dedupeKey === 'live-row-1')).toBe(false);
  const live = during.live?.find((r) => r.sessionId === out.sessionId);
  expect(live).toMatchObject({
    sessionId: out.sessionId,
    sourceKey: 'person',
    dedupeKey: 'live-row-1',
    agent: 'live-row',
    driver: 'auto',
  });
  expect(Number.isNaN(Date.parse(live!.startedAt))).toBe(false);

  model.release();
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'live-row-1'));

  const after = await client.pipelineRuns('person');
  expect(after.live ?? []).toEqual([]);
  expect(after.rows.find((r) => r.dedupeKey === 'live-row-1')).toMatchObject({ verdict: 'outcome', outcomeStatus: 'done', driver: 'auto' });
});

test("an ask carries its reply-by when a run's clock is set", async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'ask_user', args: { questions: [{ question: 'Which way?', options: [{ label: 'One' }, { label: 'Two' }] }] } }]);
  const { rig, client } = brainOn(model, { pipelines: { askWaitMs: 60_000 } });
  const events: BrainEvent[] = [];
  client.events((ev) => { events.push(ev); });
  agentFile('ask-clock');

  const out = await client.pipelineLaunch(spec('ask-clock', rig.root, 'ask-clock-1'));
  if ('refused' in out) throw new Error(out.refused);
  const isRunAsk = (e: BrainEvent): e is Extract<BrainEvent, { type: 'ask' }> =>
    e.type === 'ask' && e.kind === 'question' && e.id === out.sessionId;
  await rig.until(() => events.some(isRunAsk));
  const asked = events.find(isRunAsk)!;
  const byMs = Date.parse(asked.replyBy!);
  const atMs = Date.parse(asked.identity!.at);
  expect(asked.identity).toMatchObject({ askId: expect.any(String), at: expect.any(String) });
  // The deadline is the ask's own stamp plus the run's configured window, to the
  // millisecond: the field is composed from `at`, never guessed from a read clock.
  expect(asked.replyBy).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  expect(byMs - atMs).toBe(60_000);

  // An ordinary chat's ask has no window: absence is the honest answer.
  const { id: chatId } = await client.newSession();
  void client.askConfirm(chatId, { title: 'Trust this file', line: 'Trust it?', hint: 'y/n' });
  const isChatAsk = (e: BrainEvent): e is Extract<BrainEvent, { type: 'ask' }> =>
    e.type === 'ask' && e.kind === 'confirm' && e.id === chatId;
  await rig.until(() => events.some(isChatAsk));
  expect(events.find(isChatAsk)!.replyBy).toBeUndefined();
});

test('the live rows pass the redaction door', async () => {
  const secret = 'sk-live-row-secret-1234';
  const before = activeSecrets();
  setActiveSecrets(buildSecretSet({}, { LIVE_ROW_TOKEN: secret }));
  try {
    const model = new ScriptedModel();
    model.script([{ hold: true }]);
    const { rig, brain, client } = brainOn(model);
    agentFile('live-secret');

    const out = await client.pipelineLaunch(spec('live-secret', rig.root, 'live-secret-1'));
    if ('refused' in out) throw new Error(out.refused);
    await rig.until(() => model.held);
    // A run's title is its own text: the brain holds it as it was written, and the
    // daemon's line is where it is taken out before it leaves the process.
    const c = brain.registry.bySession(out.sessionId)!;
    c.title = `night work on ${secret}`;

    const reply = await client.pipelineRuns('person');
    const live = reply.live?.find((r) => r.sessionId === out.sessionId);
    expect(live?.title).toContain(secret);
    const line = JSON.stringify(daemon.runsReply(reply.rows, reply.live));
    expect(line).not.toContain(secret);
    expect(line).toContain('‹secret LIVE_ROW_TOKEN›');
  } finally {
    setActiveSecrets(before);
  }
});
