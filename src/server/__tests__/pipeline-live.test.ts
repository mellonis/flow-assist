// The runs reply names the work at hand: the ledger's finished rows beside the runs the
// daemon drives now, and an ask a run holds carries the instant its window closes.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { readRuns } from '../../assistant/runs-ledger.ts';
import { activeSecrets, refreshSecrets, setActiveSecrets, setSecretsEnv } from '../../assistant/secrets.ts';
import { restoreSecretsEnv } from '../../__tests__/helpers/scripted.ts';
import { hostStateDir } from '../../config/load.ts';
import { runsReply } from '../daemon.ts';
import { LocalBrainClient } from '../local.ts';
import type { BrainEvent, PipelineLaunchSpec } from '../protocol.ts';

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
  // The honest absence: the daemon omits `live` when it drives nothing, so a reader that
  // sees no field reads no run — `[]` would claim a list the wire never carried.
  expect(after.live).toBeUndefined();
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

// The run's late stamps are its own facts: a catch-up launch carries `caughtUp`, a
// resumed run carries `recovered`, and both ride the live row through the redaction door
// (booleans are not text; a secret in the row's words still leaves).
test("a live run's stamps ride its row", async () => {
  const model = new ScriptedModel();
  // The first turn holds before it declares: the run is live while the reads below run.
  model.script(
    [{ hold: true }, { tool: 'set_outcome', args: { status: 'done', summary: 'declared' } }],
    [{ text: 'Done.' }],
  );
  const { rig, brain, client } = brainOn(model);
  agentFile('stamp-row');

  const out = await client.pipelineLaunch({ ...spec('stamp-row', rig.root, 'stamp-row-1'), caughtUp: true });
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.held);

  // A catch-up launch: the conversation carries the flag the ledger row would repeat.
  const conv = brain.registry.bySession(out.sessionId);
  expect(conv?.caughtUp).toBe(true);
  const caughtUp = (await client.pipelineRuns('person')).live?.find((r) => r.sessionId === out.sessionId);
  expect(caughtUp).toMatchObject({ caughtUp: true });
  // A run nothing resumed carries no `recovered`: the absence is the honest answer.
  expect(caughtUp?.recovered).toBeUndefined();

  // The sweep's own stamp, set on the live conversation: the row says it while the run
  // still works, never only at its ledger row.
  conv!.recovered = true;
  const resumed = (await client.pipelineRuns('person')).live?.find((r) => r.sessionId === out.sessionId);
  expect(resumed).toMatchObject({ caughtUp: true, recovered: true });

  // The daemon's redaction door takes a secret out of the row's words and keeps the
  // flags — they are the run's facts, not prose.
  const secret = 'sk-stamp-row-secret-1234';
  const before = activeSecrets();
  try {
    setSecretsEnv(() => ({ LIVE_ROW_TOKEN: secret }));
    refreshSecrets({});
    const crossed = runsReply([], [{
      sessionId: out.sessionId,
      title: `night work on ${secret}`,
      sourceKey: 'person',
      dedupeKey: 'stamp-row-1',
      startedAt: new Date().toISOString(),
      caughtUp: true,
      recovered: true,
    }]);
    expect(crossed.live?.[0]).toMatchObject({
      caughtUp: true,
      recovered: true,
      title: 'night work on ‹secret LIVE_ROW_TOKEN›',
    });
  } finally {
    restoreSecretsEnv();
    setActiveSecrets(before);
  }
});

// One request spoken raw on the wire, answered once — the daemon's exact line, before
// any client shape reads it.
async function rawLine(socket: string, request: unknown): Promise<Record<string, unknown>> {
  let buffer = '';
  let settle!: (v: Record<string, unknown>) => void;
  const got = new Promise<Record<string, unknown>>((resolve) => { settle = resolve; });
  const conn = await Bun.connect({ unix: socket, socket: {
    data: (_s, d) => {
      buffer += new TextDecoder().decode(d);
      const at = buffer.indexOf('\n');
      if (at >= 0) settle(JSON.parse(buffer.slice(0, at)) as Record<string, unknown>);
    },
    open: () => {},
    close: () => {},
    error: () => {},
  } });
  conn.write(Buffer.from(`${JSON.stringify(request)}\n`));
  try { return await got; } finally { conn.end(); }
}

test('the live rows pass the redaction door', async () => {
  const secret = 'sk-live-row-secret-1234';
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-live-door-')));
  const stateDir = path.join(dir, 'state', 'flow-assist');
  fs.mkdirSync(stateDir, { recursive: true });
  const root = path.join(dir, 'root');
  fs.mkdirSync(root, { recursive: true });
  const pluginsAvailable = path.join(dir, 'plugins-available');
  const pluginsEnabled = path.join(dir, 'plugins-enabled');
  fs.mkdirSync(pluginsAvailable);
  fs.mkdirSync(pluginsEnabled);
  // The model holds its answer: the run stays live (and in `live`) for the read below.
  const model = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
  fs.writeFileSync(path.join(stateDir, 'config.json'), JSON.stringify({
    ai: { baseUrl: `http://127.0.0.1:${model.port}`, model: 'scripted' },
    sessions: { dir: path.join(dir, 'sessions') },
    shell: { roots: [root] },
    memory: { file: path.join(dir, 'memory.json') },
    workspace: { dir: path.join(dir, 'workspace') },
  }));
  // The agent file's own name is the secret: the live row's `agent` line is a run word
  // the door must take out, as its `title` is.
  const agents = path.join(stateDir, 'agents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, `${secret}.md`), '---\ndescription: live door\nauto: reads\nwrites: ask\n---\nTidy the workspace.\n');
  const proc = Bun.spawn(['bun', 'src/__tests__/helpers/brain-serve-child.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      XDG_CONFIG_HOME: path.join(dir, 'state'),
      LLM_TOKEN: 'sk-live-door-model-0000',
      LIVE_ROW_TOKEN: secret,
      BRAIN_SERVE_STATE_DIR: stateDir,
      BRAIN_SERVE_ENABLED_DIR: pluginsEnabled,
      BRAIN_SERVE_AVAILABLE_DIR: pluginsAvailable,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let err = '';
  const reader = proc.stderr?.getReader();
  void (async () => {
    if (!reader) return;
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      err += decoder.decode(value, { stream: true });
    }
  })().catch(() => { /* the stream goes with the process */ });
  const out = proc.stdout?.getReader();
  void (async () => {
    if (!out) return;
    for (;;) { const { done } = await out.read(); if (done) return; }
  })().catch(() => { /* drained so the pipe never fills */ });
  try {
    const deadline = Date.now() + 15_000;
    while (!err.includes('listening') && Date.now() < deadline) {
      if (proc.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    if (!err.includes('listening')) throw new Error(`the daemon never listened: ${err.trim() || '(nothing on stderr)'}`);
    const socket = path.join(stateDir, 'flow-assist.sock');

    const launched = await rawLine(socket, {
      n: 1,
      op: 'pipelineLaunch',
      spec: { agentFile: secret, project: root, dedupeKey: 'live-door-1', source: { kind: 'person' } },
    });
    if (launched.ok !== true) throw new Error(String(launched.error));
    const sessionId = String(launched.sessionId);
    // The run's title is its own text: renamed here so the row carries the secret the
    // daemon's door must take out.
    const renamed = await rawLine(socket, { n: 2, op: 'rename', id: sessionId, title: `night work on ${secret}` });
    if (renamed.ok !== true) throw new Error(String(renamed.error));

    let reply: Record<string, unknown> = {};
    const liveBy = Date.now() + 10_000;
    while (Date.now() < liveBy) {
      reply = await rawLine(socket, { n: 3, op: 'pipelineRuns', sourceKey: 'person' });
      const live = Array.isArray(reply.live) ? reply.live as Array<Record<string, unknown>> : [];
      if (live.some((r) => r.sessionId === sessionId)) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const live = Array.isArray(reply.live) ? reply.live as Array<Record<string, unknown>> : [];
    const row = live.find((r) => r.sessionId === sessionId);
    // The reply is the daemon's own line, not a helper's output: a dispatch that skipped
    // the choke point shows the secret here.
    expect(JSON.stringify(reply)).not.toContain(secret);
    expect(row?.title).toBe(`night work on ‹secret LIVE_ROW_TOKEN›`);
    expect(row?.agent).toBe('‹secret LIVE_ROW_TOKEN›');
  } finally {
    proc.kill();
    await proc.exited;
    model.stop(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
