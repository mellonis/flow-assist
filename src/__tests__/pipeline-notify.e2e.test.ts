// Notifications: a declared outcome says itself aloud — one alert and one wire kind, the
// same line the menubar renders — and a recovered run says so once. Nothing is announced
// twice, and the line passes the redaction choke point the whole brain's lines do.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settleUntil as settleUntilShared } from './helpers/scripted';
import { hostStateDir } from '../config/load';
import { setActiveSecrets } from '../assistant/secrets';
import { readRuns } from '../assistant/runs-ledger';
import type { BrainClient, BrainEvent } from '../server/protocol';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.WIKI_TOKEN;
  setActiveSecrets(null);
  for (const name of ['notify-one', 'notify-secret', 'notify-recover']) fs.rmSync(agentPath(name), { force: true });
});

const settleUntil = async (ok: () => boolean, n = 300) => settleUntilShared(ok, n);
const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.notify-token-body.signature-part';
const agentPath = (name: string) => path.join(hostStateDir(), 'agents', `${name}.md`);
const projectDir = (tag: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `fa-notify-${tag}-`)));

function agentFile(name: string): void {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(agentPath(name), `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n---\nTidy the workspace and report what changed.\n`);
}

type InboxEvent = Extract<BrainEvent, { type: 'inbox' }>;
const inboxes = (events: BrainEvent[]): InboxEvent[] => events.filter((e): e is InboxEvent => e.type === 'inbox');
const ofKind = (events: BrainEvent[], kind: 'outcome' | 'recovered'): InboxEvent[] => inboxes(events).filter((e) => e.kind === kind);
const alerts = (ui: Awaited<ReturnType<typeof bootApp>>) => ui.backend.notifications.filter((n) => String(n.body ?? '').length > 0);

// A booted app whose in-process door the test holds: the pipeline is launched exactly as
// the daemon's own client would launch it.
async function booted(model: ScriptedModel, project: string, sessions?: string) {
  let door: BrainClient | undefined;
  const extra: Record<string, unknown> = { shell: { roots: [project] }, pipelines: { askWaitMs: 120_000 } };
  if (sessions) extra.sessions = { dir: sessions };
  const ui = await bootApp(model, 110, 34, undefined, extra, { startDir: project, brainClient: (local) => (door = local) });
  await ui.press('F');
  const events: BrainEvent[] = [];
  door!.events((ev) => { if (ev.type === 'inbox') events.push(ev); });
  return { ui, door: door!, events };
}

const launch = async (door: BrainClient, agent: string, project: string, dedupeKey: string): Promise<string> => {
  const out = await door.pipelineLaunch({ agentFile: agent, project, dedupeKey, source: { kind: 'person' } });
  if ('refused' in out) throw new Error(out.refused);
  return out.sessionId;
};

test('a declared outcome raises one alert and one wire kind', async () => {
  const project = projectDir('one');
  agentFile('notify-one');
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the tidy finished' } }],
    [{ text: 'Done.' }],
  );
  const { ui, door, events } = await booted(model, project);

  await launch(door, 'notify-one', project, 'notify-one-1');
  await settleUntil(() => ofKind(events, 'outcome').length > 0);

  // Exactly one declaration, one wire event and one alert — the turn's own end and the
  // verdict write add nothing.
  const declared = ofKind(events, 'outcome');
  expect(declared).toHaveLength(1);
  expect(declared[0]).toMatchObject({
    count: 1,
    kind: 'outcome',
    key: 'the tidy finished — @notify-one',
    outcome: { status: 'done', summary: 'the tidy finished' },
  });
  await settleUntil(() => alerts(ui).length > 0);
  expect(alerts(ui)).toEqual([{ title: 'flow-assist', body: 'the tidy finished — @notify-one' }]);
  await ui.close();
});

test("an outcome's banner secret arrives redacted", async () => {
  process.env.WIKI_TOKEN = TOKEN;
  const project = projectDir('secret');
  agentFile('notify-secret');
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'set_outcome', args: { status: 'done', summary: `shipped with ${TOKEN}` } }],
    [{ text: 'Done.' }],
  );
  const { ui, door, events } = await booted(model, project);

  await launch(door, 'notify-secret', project, 'notify-secret-1');
  await settleUntil(() => ofKind(events, 'outcome').length > 0);

  // The wire's key AND its payload summary are the redacted forms; the alert says the
  // same line, and no path carries the value.
  const declared = ofKind(events, 'outcome')[0]!;
  expect(JSON.stringify(declared)).not.toContain(TOKEN);
  expect(declared.key).toBe('shipped with ‹secret WIKI_TOKEN› — @notify-secret');
  expect(declared.outcome).toEqual({ status: 'done', summary: 'shipped with ‹secret WIKI_TOKEN›' });
  await settleUntil(() => alerts(ui).length > 0);
  expect(alerts(ui)).toEqual([{ title: 'flow-assist', body: 'shipped with ‹secret WIKI_TOKEN› — @notify-secret' }]);
  expect(JSON.stringify(alerts(ui))).not.toContain(TOKEN);
  await ui.close();
});

test('a recovered run says so once, and its outcome is a second notification', async () => {
  const project = projectDir('recover');
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-notify-recover-sessions-'));
  agentFile('notify-recover');

  // A run that dies mid-turn: its verdict row stays open, so the sweep owns it.
  const first = new ScriptedModel();
  first.script([{ hold: true }]);
  const one = await booted(first, project, sessions);
  const sessionId = await launch(one.door, 'notify-recover', project, 'notify-recover-1');
  await settleUntil(() => first.held);
  await one.ui.close();
  // The exit path writes the run's open row before the daemon is gone; the sweep reads
  // that row as the run still owed.
  await settleUntil(() => readRuns('person').some((r) => r.dedupeKey === 'notify-recover-1' && r.verdict === undefined));

  // The re-opened brain: the same sessions and state, a fresh door in ANOTHER project —
  // the chat must not continue the run's session and so count it live. The resumed run
  // declares after the recovery message.
  const second = new ScriptedModel();
  second.script(
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'recovered and finished' } }],
    [{ text: 'Done.' }],
  );
  const two = await booted(second, projectDir('recover-other'), sessions);
  const swept = await two.door.pipelineRecover();
  expect(swept).toEqual({ ok: true, recovered: [sessionId] });

  // ONE recovery line, at the door — the alert says the same words.
  const recovered = ofKind(two.events, 'recovered');
  expect(recovered).toHaveLength(1);
  expect(recovered[0]).toMatchObject({ id: sessionId, count: 1, key: 'recovered — @notify-recover' });
  await settleUntil(() => alerts(two.ui).some((n) => n.body === 'recovered — @notify-recover'));
  // The resumed run's own declaration is its own announcement, and no other.
  await settleUntil(() => ofKind(two.events, 'outcome').length > 0);
  expect(ofKind(two.events, 'outcome')).toHaveLength(1);
  expect(ofKind(two.events, 'outcome')[0]!.key).toBe('recovered and finished — @notify-recover');
  expect(alerts(two.ui).filter((n) => n.body === 'recovered — @notify-recover')).toHaveLength(1);
  await two.ui.close();
});
