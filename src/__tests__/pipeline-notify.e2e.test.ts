// Notifications: a declared outcome says itself aloud — one alert and one wire kind, the
// same line the menubar renders — and a recovered run says so once. Nothing is announced
// twice, and the line passes the redaction choke point the whole brain's lines do.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';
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
  for (const name of ['notify-one', 'notify-secret', 'notify-recover', 'notify-caughtup', 'notify-recover-stamp']) fs.rmSync(agentPath(name), { force: true });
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
// the daemon's own client would launch it. `attach` false leaves the wire unheard, so a
// sweep can run the way the daemon's boot runs it — with no client on the other end.
async function booted(model: ScriptedModel, project: string, sessions?: string, attach = true) {
  let door: BrainClient | undefined;
  const extra: Record<string, unknown> = { shell: { roots: [project] }, pipelines: { askWaitMs: 120_000 } };
  if (sessions) extra.sessions = { dir: sessions };
  const ui = await bootApp(model, 110, 34, undefined, extra, { startDir: project, brainClient: (local) => (door = local) });
  await ui.press('F');
  const events: BrainEvent[] = [];
  if (attach) door!.events((ev) => { if (ev.type === 'inbox') events.push(ev); });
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

test('a banner secret arrives redacted', async () => {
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

test("a caught-up run's declaration carries its stamp", async () => {
  const project = projectDir('caughtup');
  agentFile('notify-caughtup');
  const model = new ScriptedModel();
  // The summary is the most deceptive words possible: `done`, the status itself. Only
  // the ledger flag can put `caught up —` in front of it.
  model.script(
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'done' } }],
    [{ text: 'Done.' }],
  );
  const { ui, door, events } = await booted(model, project);

  const out = await door.pipelineLaunch({ agentFile: 'notify-caughtup', project, dedupeKey: 'notify-caughtup-1', source: { kind: 'person' }, caughtUp: true });
  if ('refused' in out) throw new Error(out.refused);
  await settleUntil(() => ofKind(events, 'outcome').length > 0);

  const declared = ofKind(events, 'outcome')[0]!;
  expect(declared.key).toBe('caught up — done — @notify-caughtup');
  expect(declared.outcome).toEqual({ status: 'done', summary: 'done', caughtUp: true });
  await settleUntil(() => alerts(ui).length > 0);
  expect(alerts(ui)).toEqual([{ title: 'flow-assist', body: 'caught up — done — @notify-caughtup' }]);
  await ui.close();
});

test("a recovered run's outcome line carries its recovery", async () => {
  const project = projectDir('recover-stamp');
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-notify-recover-stamp-sessions-'));
  agentFile('notify-recover-stamp');

  // A run that dies mid-turn: its verdict row stays open, so the sweep owns it.
  const first = new ScriptedModel();
  first.script([{ hold: true }]);
  const one = await booted(first, project, sessions);
  const sessionId = await launch(one.door, 'notify-recover-stamp', project, 'notify-recover-stamp-1');
  await settleUntil(() => first.held);
  await one.ui.close();
  await settleUntil(() => readRuns('person').some((r) => r.dedupeKey === 'notify-recover-stamp-1' && r.verdict === undefined));

  // The re-opened daemon sweeps with NOBODY attached — the crash the feature exists for
  // — so its live `recovered` kind lands nowhere. The run declares only after a listener
  // attaches; the declaration must still carry the stamp, or a late client never hears
  // that the work was resumed.
  const second = new ScriptedModel();
  second.script(
    [{ hold: true }, { tool: 'set_outcome', args: { status: 'done', summary: 'picked up again' } }],
    [{ text: 'Done.' }],
  );
  const two = await booted(second, projectDir('recover-stamp-other'), sessions, false);
  const client = two.door as unknown as { eventListeners: Set<(ev: BrainEvent) => void> };
  const attached = [...client.eventListeners];
  client.eventListeners.clear();
  const swept = await two.door.pipelineRecover();
  expect(swept).toMatchObject({ ok: true, recovered: [sessionId] });
  expect(two.events).toHaveLength(0);
  // Nobody heard the live kind: the alert it would have raised never happened.
  expect(alerts(two.ui).some((n) => n.body === 'recovered — @notify-recover-stamp')).toBe(false);
  for (const fn of attached) client.eventListeners.add(fn);
  two.door.events((ev) => { if (ev.type === 'inbox') two.events.push(ev); });

  await settleUntil(() => second.held);
  second.release();
  await settleUntil(() => ofKind(two.events, 'outcome').length > 0);
  const declared = ofKind(two.events, 'outcome')[0]!;
  expect(declared.key).toBe('recovered — picked up again — @notify-recover-stamp');
  expect(declared.outcome).toEqual({ status: 'done', summary: 'picked up again', recovered: true });
  await settleUntil(() => alerts(two.ui).some((n) => n.body === 'recovered — picked up again — @notify-recover-stamp'));
  await two.ui.close();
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
  expect(swept).toMatchObject({ ok: true, recovered: [sessionId] });

  // ONE recovery line, at the door — the alert says the same words.
  const recovered = ofKind(two.events, 'recovered');
  expect(recovered).toHaveLength(1);
  expect(recovered[0]).toMatchObject({ id: sessionId, count: 1, key: 'recovered — @notify-recover' });
  await settleUntil(() => alerts(two.ui).some((n) => n.body === 'recovered — @notify-recover'));
  // The resumed run's own declaration is its own announcement, and no other. Its line
  // leads with the recovery stamp the ledger flags carry.
  await settleUntil(() => ofKind(two.events, 'outcome').length > 0);
  await settle(40); // a bounded drain: a delayed duplicate would slip past an instant read
  expect(ofKind(two.events, 'outcome')).toHaveLength(1);
  expect(ofKind(two.events, 'outcome')[0]!.key).toBe('recovered — recovered and finished — @notify-recover');
  expect(alerts(two.ui).filter((n) => n.body === 'recovered — @notify-recover')).toHaveLength(1);
  await two.ui.close();
});
