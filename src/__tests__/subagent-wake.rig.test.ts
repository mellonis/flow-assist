// Every turn's answer of a child rides up as a result to the owner's inbox, delivered at
// the owner's turn end; a living task takes its own children's results
// (ask-children-spec.md (a conversation starts a child of its own)).
import { afterEach, expect, test } from 'bun:test';
import { scheduleChild } from '../assistant/child-schedule.ts';
import type { Conversation } from '../assistant/conversation.ts';
import type { ChildSpec } from '../assistant/conversation-types.ts';
import { resultItem } from '../assistant/__tests__/conversation-deps.ts';
import { ScriptedModel, type RecordedRequest } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const children: Conversation[] = [];
afterEach(() => { globalThis.fetch = realFetch; for (const c of children.splice(0)) c.close('exit'); closeRigs(); });

const system = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const subScript = (model: ScriptedModel, task: string) => model.when((req) => system(req).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true);
const taskScript = (model: ScriptedModel, task: string) => model.when((req) => system(req).includes(`Task: ${task}`) && (req as { stream?: boolean }).stream === true);
const spec = (label: string, prompt: string, over: Partial<ChildSpec> = {}): ChildSpec => ({ kind: 'subagent', label, prompt, by: 'person', ...over });
const bgRows = (c: Conversation): string[] => c.rows().filter((m) => m.role === 'bg').map((m) => String(m.content));
const noFollowUp = { ai: { backgroundFollowUp: false } };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The child, scheduled through the host's slots with no delay, as a slash command does it.
function scheduled(rig: Rig, s: ChildSpec, from: Conversation = rig.conv) {
  const id = from.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const r = scheduleChild(s, 0, {
    startChild: (sp) => from.startChild(sp, id), slots: rig.registry.children,
    showMessage: rig.services.showMessage, pushLog: rig.services.pushLog, notify: () => {},
  });
  if ('refused' in r) throw new Error(`refused: ${r.refused}`);
  children.push(r.child);
  return r.child;
}
const quiet = (rig: Rig) => rig.until(() => rig.registry.children.backgroundCount() === 0, 3_000);

// (a) A person's message into a sleeping subagent wakes it; its answer rides up as a
// result in the session's inbox — the `◆` delivery data, not only the `answered` mark.
test('a person\'s receive into a sleeping subagent wakes it and its answer rides up to the session as a result row', async () => {
  const model = new ScriptedModel();
  subScript(model, 'wake').script([{ text: 'first' }], [{ text: 'woke up' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const session = rig.conv;
  const child = scheduled(rig, spec('waker', 'wake'));
  await rig.until(() => child.idle && bgRows(session).length === 1);
  await quiet(rig);
  expect(child.receive('are you awake?')).toEqual({ sent: 'started' });
  await rig.until(() => child.idle && child.lastAnswer() === 'woke up');
  await quiet(rig);
  expect(bgRows(session)).toEqual(['waker finished:\nfirst', 'waker finished:\nwoke up']);
  expect(session.inbox).toEqual([]);
  const api = session.api.filter((m) => m.role === 'bg').map((m) => String(m.content));
  expect(api.at(-1)).toContain('<child-result');
  expect(api.at(-1)).toContain('waker finished:\nwoke up');
});

// (b) A living task takes its child's result the way a subagent does; a later tell turn
// reads it and its answer rides up to the session.
test('a task takes its child\'s result, and a later tell turn reports it upward', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'subagent', args: { task: 'one', label: 'a' } }], [{ text: 'Started.' }]);
  const one = taskScript(model, 'one');
  one.script(
    [{ tool: 'subagent', args: { task: 'two', label: 'b' } }], [{ text: 'a done' }],
    [{ text: 'b reported: b done' }],
  );
  const two = taskScript(model, 'two');
  two.script([{ hold: true }, { text: 'b done' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const session = rig.conv;
  rig.registry.show(session);
  await session.send('go');
  await rig.until(() => session.children.size === 1 && bgRows(session).length === 1, 3_000);
  const taskA = [...session.children][0]!;
  expect(taskA.label).toBe('a');
  await rig.until(() => taskA.children.size === 1, 3_000);
  const b = [...taskA.children][0]!;
  expect(b.label).toBe('b');
  await rig.until(() => two.held, 3_000);
  two.release();
  await rig.until(() => bgRows(taskA).length === 1, 3_000);
  await quiet(rig);
  // The child's result lands in the task that owns it — nothing of it past the task.
  expect(bgRows(taskA)).toEqual(['b finished:\nb done']);
  expect(bgRows(session)).toEqual(['a finished:\na done']);
  // A later tell turn of the task reports it upward.
  expect(taskA.receive('report what your child did')).toEqual({ sent: 'started' });
  await rig.until(() => bgRows(session).length === 2, 3_000);
  await quiet(rig);
  expect(bgRows(session)).toEqual(['a finished:\na done', 'a finished:\nb reported: b done']);
  expect(taskA.lastAnswer()).toBe('b reported: b done');
});

// (c) A wake answer for an owner that works goes through the owner's inbox and lands at
// the owner's turn end — never a send inside another turn; one for an owner that sleeps
// with kept work waits there until that work's wake turn ends.
test('a wake answer waits in the owner\'s inbox and lands at its turn end — there is no send while the owner works', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'subagent', args: { task: 'one', label: 'a' } }], [{ text: 'Started.' }]);
  const one = taskScript(model, 'one');
  one.script(
    [{ tool: 'subagent', args: { task: 'two', label: 'b' } }], [{ text: 'a done' }],
    [{ hold: true }, { text: 'a work done' }],
    [{ hold: true }, { text: 'twice' }],
    [{ text: 'a back' }],
    [{ text: 'kept note read' }],
  );
  const two = taskScript(model, 'two');
  two.script([{ text: 'b first' }], [{ text: 'b woke' }], [{ text: 'b again' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const session = rig.conv;
  rig.registry.show(session);
  await session.send('go');
  await rig.until(() => session.children.size === 1 && bgRows(session).length === 1, 3_000);
  const taskA = [...session.children][0]!;
  await rig.until(() => taskA.children.size === 1 && taskA.idle, 3_000);
  const b = [...taskA.children][0]!;
  await rig.until(() => bgRows(taskA).length === 1, 3_000);
  await quiet(rig);
  // The owner works: a wake turn of its own, held mid-answer.
  expect(taskA.receive('start working')).toEqual({ sent: 'started' });
  await rig.until(() => taskA.busy, 3_000);
  // The child wakes and its answer is addressed to the working owner.
  expect(b.receive('b?')).toEqual({ sent: 'started' });
  await rig.until(() => taskA.inbox.length === 1, 3_000);
  await wait(20);
  // It waits in the owner's inbox; nothing sends while the owner works.
  expect(bgRows(taskA)).toEqual(['b finished:\nb first']);
  const sent = model.requests.length;
  await wait(80);
  expect(model.requests.length).toBe(sent);
  expect(taskA.busy).toBe(true);
  // The turn ends and the waiting answer lands at that turn end, exactly once.
  one.release();
  await rig.until(() => taskA.idle && bgRows(taskA).length === 2, 3_000);
  await quiet(rig);
  expect(bgRows(taskA)).toEqual(['b finished:\nb first', 'b finished:\nb woke']);
  expect(taskA.inbox).toEqual([]);

  // The owner sleeps with kept work of its own: a wake answer for it waits in its inbox
  // and lands when that work's wake turn ends — never a turn of its own.
  expect(taskA.receive('hold on')).toEqual({ sent: 'started' });
  await rig.until(() => taskA.busy, 3_000);
  expect(taskA.receive('kept note')).toEqual({ sent: 'queued' });
  expect(taskA.queue.map((m) => m.text)).toEqual(['kept note']);
  expect(taskA.stopSubtree('x')).toBe(true);
  await rig.until(() => !taskA.busy, 3_000);
  expect(taskA.queue.map((m) => m.text)).toEqual(['kept note']);
  expect(b.receive('b?')).toEqual({ sent: 'started' });
  await rig.until(() => taskA.inbox.length === 1, 3_000);
  await quiet(rig);
  // The sleeping owner sends nothing and lands nothing yet.
  expect(bgRows(taskA)).toEqual(['b finished:\nb first', 'b finished:\nb woke']);
  const sentSleeping = model.requests.length;
  await wait(80);
  expect(model.requests.length).toBe(sentSleeping);
  // Its next wake (a message) ends into the kept work's turn, and the answer lands there.
  expect(taskA.receive('back')).toEqual({ sent: 'started' });
  await rig.until(() => taskA.idle && taskA.queue.length === 0, 3_000);
  await quiet(rig);
  expect(bgRows(taskA)).toEqual(['b finished:\nb first', 'b finished:\nb woke', 'b finished:\nb again']);
});

// The carry-forward pin: the `spawnedBy`-keyed hold in `takeInbox` keeps an un-started
// child's inbox items until its work begins; they land exactly once.
test('items held for an un-started child land once when its work ends', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'later');
  sub.script([{ hold: true }, { text: 'ran' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('later', 'later'));
  // The child has no turn yet: the hold keeps its inbox items.
  child.deliver(resultItem('held item'));
  expect(child.inbox).toHaveLength(1);
  expect(bgRows(child)).toEqual([]);
  await rig.until(() => sub.held, 3_000);
  // While it works they still wait.
  expect(child.inbox).toHaveLength(1);
  expect(bgRows(child)).toEqual([]);
  sub.release();
  await rig.until(() => child.idle, 3_000);
  await quiet(rig);
  // They land at its turn end, exactly once.
  expect(bgRows(child)).toEqual(['held item']);
  expect(child.inbox).toEqual([]);
});
