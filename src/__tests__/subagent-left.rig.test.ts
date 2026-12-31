// A session the chat leaves is put away with whatever sleeps in it — a resting subagent
// parks, its state rides the file — and anything that LANDS in a session nobody looks at
// (its own answer unread, a later answer of a child whose subtree still runs) is said as
// for a session put away: named once, counted until read (sessions-journal-spec.md (a
// host makes its conversations through one registry)).
import { afterEach, expect, test } from 'bun:test';
import { scheduleChild } from '../assistant/child-schedule.ts';
import type { Conversation } from '../assistant/conversation.ts';
import type { ChildSpec } from '../assistant/conversation-types.ts';
import { ScriptedModel, settleUntil, type RecordedRequest } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const children: Conversation[] = [];
afterEach(() => { globalThis.fetch = realFetch; for (const c of children.splice(0)) c.close('exit'); closeRigs(); });

const system = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const subScript = (model: ScriptedModel, task: string) => model.when((req) => JSON.stringify(req.messages).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true);
const noFollowUp = { ai: { backgroundFollowUp: false } };

function scheduled(rig: Rig, label: string, prompt: string, from: Conversation = rig.conv) {
  const spec: ChildSpec = { kind: 'subagent', label, prompt, by: 'person' };
  const id = rig.conv.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const r = scheduleChild(spec, 0, {
    startChild: (sp) => from.startChild(sp, id), slots: rig.registry.children,
    showMessage: rig.services.showMessage, pushLog: rig.services.pushLog, notify: () => {},
  });
  if ('refused' in r) throw new Error(`refused: ${r.refused}`);
  children.push(r.child);
  return r.child;
}
const quiet = (rig: Rig) => rig.until(() => rig.registry.children.backgroundCount() === 0, 5_000);
const finished = (rig: Rig): string[] => rig.toasts.filter((t) => t.includes('its answer is unread'));
const answered = (rig: Rig): string[] => rig.toasts.filter((t) => t.includes('answered — open the session to read it'));

// A session with a subagent resting in it, and its own turn held at the first request.
async function restingWithTurn() {
  const model = new ScriptedModel();
  subScript(model, 'rest').script([{ text: 'resting' }]);
  const own = model.when((req) => !JSON.stringify(req.messages).includes("The person's task:") && JSON.stringify(req.messages).includes('question A'));
  own.script([{ hold: true }, { text: 'Answer A.' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  rig.registry.show(rig.conv);
  const child = scheduled(rig, 'rester', 'rest');
  await rig.until(() => child.idle);
  await quiet(rig);
  const session = rig.conv;
  void session.send('question A');
  await rig.until(() => own.held);
  return { rig, own, child, session };
}

test('a session left for its subagent is put away once its turn ends: its answer unread says so once and counts as done, and the sleeper rides the file; opened, it counts no more', async () => {
  const { rig, own, session } = await restingWithTurn();
  expect(rig.switchTo().outcome).toBe('kept'); // its own turn runs — a sleeper parks, a turn holds
  expect(rig.registry.attention()).toEqual({ waiting: 0, done: 0 });
  own.release();
  await rig.until(() => finished(rig).length === 1);
  // Put away with its subagent: nothing is kept outside the file for a rest.
  expect(session.closed).toBe(true);
  expect(rig.sessionFile(session.sessionId!)!.children!.map((ch) => ch.label)).toEqual(['rester']);
  expect(rig.registry.attention()).toEqual({ waiting: 0, done: 1 });
  // Coming back: the open reads the session, so nothing is counted unread.
  rig.open(session.sessionId!);
  expect(rig.registry.attention()).toEqual({ waiting: 0, done: 0 });
  expect(finished(rig)).toHaveLength(1);
});

test('a session whose answer is seen says nothing and counts nothing, subagent or not', async () => {
  const { rig, own } = await restingWithTurn();
  own.release();
  await rig.idle();
  await new Promise((r) => setTimeout(r, 30));
  expect(finished(rig)).toEqual([]);
  expect(rig.registry.attention()).toEqual({ waiting: 0, done: 0 });
});

test('the session put away with its subagent does not say its answer twice', async () => {
  const { rig, own, child, session } = await restingWithTurn();
  rig.switchTo();
  own.release();
  await rig.until(() => finished(rig).length === 1);
  child.stopSubtree('x');
  await rig.until(() => child.idle, 2_000);
  // Put away at the turn's end; the pause after it changes nothing the person is told.
  expect(session.closed).toBe(true);
  expect(finished(rig)).toHaveLength(1);
  expect(rig.registry.attention()).toEqual({ waiting: 0, done: 1 });
});

test('a session with no subagent is put away as before: one toast, one count', async () => {
  const model = new ScriptedModel();
  const own = model.when((req) => !JSON.stringify(req.messages).includes("The person's task:") && JSON.stringify(req.messages).includes('question A'));
  own.script([{ hold: true }, { text: 'Answer A.' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  rig.registry.show(rig.conv);
  const a = rig.conv;
  void a.send('question A');
  await rig.until(() => own.held);
  rig.switchTo();
  own.release();
  await rig.until(() => a.closed);
  expect(finished(rig)).toHaveLength(1);
  expect(rig.registry.attention()).toEqual({ waiting: 0, done: 1 });
});

async function restingSubagent() {
  const model = new ScriptedModel();
  subScript(model, 'talk').script([{ text: 'first' }], [{ text: 'second' }], [{ text: 'third' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  rig.registry.show(rig.conv);
  const child = scheduled(rig, 'talker', 'talk');
  await rig.until(() => child.idle);
  await quiet(rig);
  return { rig, child };
}

// A sleeping talker with a WORKING grandchild below it: its subtree runs, so the session
// stays loaded when the person leaves — the one left session still kept (a sleeper alone
// is put away, its state riding the file).
async function restingWithWork() {
  const model = new ScriptedModel();
  subScript(model, 'talk').script([{ text: 'first' }], [{ text: 'second' }], [{ text: 'third' }]);
  const busy = subScript(model, 'busy');
  busy.script([{ hold: true }, { text: 'busied' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  rig.registry.show(rig.conv);
  const child = scheduled(rig, 'talker', 'talk');
  await rig.until(() => child.idle);
  await quiet(rig);
  scheduled(rig, 'busywork', 'busy', child);
  await rig.until(() => busy.held);
  return { rig, child, busy };
}

test('an answer to a tell that lands in a left session is named once, and the session counts as done until it is read', async () => {
  const { rig, child, busy } = await restingWithWork();
  const session = rig.conv;
  // The subtree runs below the sleeper: the session is left loaded (`kept`), while a
  // sleeper alone is put away with its file.
  expect(rig.switchTo().outcome).toBe('kept');
  expect(child.receive('more?')).toEqual({ sent: 'started' });
  await rig.until(() => answered(rig).length === 1);
  expect(answered(rig)[0]).toContain('«talker»');
  expect(rig.registry.attention()).toEqual({ waiting: 0, done: 1 });
  // Read in the watch: the child's mark clears, but the answer that landed in the session
  // keeps it `done` until the session is opened.
  child.seeAnswer();
  expect(rig.registry.attention()).toEqual({ waiting: 0, done: 1 });
  // The next answer is said again.
  child.receive('and again?');
  await rig.until(() => answered(rig).length === 2);
  expect(rig.registry.attention()).toEqual({ waiting: 0, done: 1 });
  // Opened here, the session is never counted.
  rig.switchTo(session);
  expect(rig.registry.attention()).toEqual({ waiting: 0, done: 0 });
  busy.release();
  await quiet(rig);
});

test('an answer that lands while the session is shown says nothing: the row says answered', async () => {
  const { rig, child } = await restingSubagent();
  child.receive('more?');
  await rig.until(() => child.idle && child.lastAnswer() === 'second');
  await new Promise((r) => setTimeout(r, 30));
  expect(answered(rig)).toEqual([]);
  expect(rig.registry.attention()).toEqual({ waiting: 0, done: 0 });
  expect(rig.conv.tree()[0]!.answered).toBe(true);
});

test('an answer is said when it lands even when another message already waits, so the next turn begins at once', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'talk');
  sub.script([{ text: 'first' }], [{ hold: true }, { text: 'second' }], [{ hold: true }, { text: 'third' }]);
  const busy = subScript(model, 'busy');
  busy.script([{ hold: true }, { text: 'busied' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  rig.registry.show(rig.conv);
  const child = scheduled(rig, 'talker', 'talk');
  await rig.until(() => child.idle);
  await quiet(rig);
  // The working grandchild keeps the session loaded where the sleeper alone would park it.
  scheduled(rig, 'busywork', 'busy', child);
  await rig.until(() => busy.held);
  rig.switchTo();
  child.receive('one');
  await rig.until(() => sub.held);
  child.receive('two');
  sub.release();
  // The next turn is held; the answer before it has been said. The say itself is a
  // check the registry defers a macrotask (a park never runs inside an emit) — wait for
  // what is asserted, not for the tick that carries it.
  await rig.until(() => sub.requests.length === 3 && sub.held);
  await settleUntil(() => answered(rig).length >= 1, { ms: 2_000 }, 'the answer said');
  expect(answered(rig)).toHaveLength(1);
  expect(rig.registry.attention()).toEqual({ waiting: 0, done: 1 });
  sub.release();
  await rig.until(() => child.idle);
  busy.release();
  await quiet(rig);
});
