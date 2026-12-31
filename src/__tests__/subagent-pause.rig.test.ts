// A stop pauses the tree: every running turn is aborted, each run keeps what it had
// written and delivers it once as `stopped:`, and every node sleeps — nothing closes,
// and the sleeping nodes stay addressable (ask-children-spec.md (a conversation starts a
// child)). A model's message to a child it owns is framed as its own words.
import { afterEach, expect, test } from 'bun:test';
import { scheduleChild } from '../assistant/child-schedule.ts';
import type { Conversation } from '../assistant/conversation.ts';
import type { ChildSpec } from '../assistant/conversation-types.ts';
import { frameSteered } from '../assistant/conversation-types.ts';
import { ScriptedModel, type RecordedRequest } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const children: Conversation[] = [];
afterEach(() => { globalThis.fetch = realFetch; for (const c of children.splice(0)) c.close('exit'); closeRigs(); });

const system = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const subScript = (model: ScriptedModel, task: string) => model.when((req) => JSON.stringify(req.messages).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true);
const spec = (label: string, prompt: string, over: Partial<ChildSpec> = {}): ChildSpec => ({ kind: 'subagent', label, prompt, by: 'person', ...over });
const bgRows = (c: Conversation): string[] => c.rows().filter((m) => m.role === 'bg').map((m) => String(m.content));
const noFollowUp = { ai: { backgroundFollowUp: false } };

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
const quiet = (rig: Rig) => rig.until(() => rig.registry.children.backgroundCount() === 0, 5_000);
const laterUser = (reqs: RecordedRequest[], at = -1): string => {
  const m = reqs.at(at)!.messages.filter((x) => x.role === 'user').at(-1);
  return String((m as { content?: unknown } | undefined)?.content ?? '');
};

// (a) a running child with a partial answer is stopped: the parent gets exactly one
// `stopped:` result carrying the partial, and the message queued with the child is still
// its own afterwards (it rides the next wake, never wakes on its own).
test('a stop of a working child delivers its partial once as `stopped:`, and the queued message waits in the sleeping child', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'write it');
  sub.script([{ text: 'half an answer' }, { hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const first = rig.conv;
  const child = scheduled(rig, spec('w', 'write it'));
  await rig.until(() => sub.held);
  expect(child.receive('keep this for later')).toEqual({ sent: 'queued' });
  expect(child.stopSubtree('x')).toBe(true);
  await rig.until(() => bgRows(first).length === 1);
  await quiet(rig);
  // Exactly one result, carrying the partial the half-written turn had kept.
  expect(bgRows(first)).toEqual(['w stopped:\nhalf an answer']);
  expect(first.endedChildren).toEqual([]);
  // The child sleeps, nothing of it closes, and the queued message is still its own.
  expect(child.closed).toBe(false);
  expect(child.idle).toBe(true);
  expect(first.children.has(child)).toBe(true);
  expect(first.runningChildren()).toMatchObject([{ label: 'w', kind: 'subagent', status: 'idle' }]);
  expect(child.takeQueued()).toMatchObject({ text: 'keep this for later' });
  // It stays addressable: a message is accepted afterwards.
  expect(child.receive('still there?')).not.toHaveProperty('refused');
});

// (b) a child with a working grandchild is stopped: the grandchild's run aborts too and
// both sleep, and neither is closed.
test('a stop pauses the subtree: a working grandchild is aborted with it and both nodes sleep', async () => {
  const model = new ScriptedModel();
  const parent = subScript(model, 'parent job');
  parent.script([{ tool: 'subagent', args: { task: 'child job', label: 'g' } }], [{ text: 'half of s' }, { hold: true }, { text: 'never' }]);
  const g = model.when((req) => JSON.stringify(req.messages).includes('Task: child job'));
  g.script([{ text: 'half of g' }, { hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const first = rig.conv;
  const s = scheduled(rig, spec('s', 'parent job'));
  await rig.until(() => g.held && parent.held, 5_000);
  const [grandchild] = [...s.children];
  expect(grandchild!.label).toBe('g');
  expect(s.stopSubtree('x')).toBe(true);
  await quiet(rig);
  // Both runs are aborted: neither asks the model anything more after the stop.
  expect(g.requests).toHaveLength(1);
  expect(parent.requests).toHaveLength(2);
  // Both sleep — the tree reads `idle` for each — and neither is closed.
  expect(grandchild!.closed).toBe(false);
  expect(s.closed).toBe(false);
  expect(s.runningChildren()).toMatchObject([{ label: 'g', status: 'idle' }]);
  expect(first.runningChildren()).toMatchObject([{ label: 's', status: 'idle' }]);
  expect(s.children.has(grandchild!)).toBe(true);
  // The grandchild's partial is delivered once, up to the node that holds it.
  await rig.until(() => bgRows(s).length === 1);
  expect(bgRows(s)).toEqual(['g stopped:\nhalf of g']);
});

// (c) stopping an already-sleeping child is a no-op: true back, nothing delivered.
test('a stop of an already-sleeping child answers true and delivers nothing', async () => {
  const model = new ScriptedModel();
  subScript(model, 'rest').script([{ text: 'resting' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const first = rig.conv;
  const child = scheduled(rig, spec('rest', 'rest'));
  await rig.until(() => child.idle);
  await quiet(rig);
  const rows = bgRows(first).length;
  expect(child.stopSubtree('x')).toBe(true);
  await quiet(rig);
  expect(bgRows(first)).toHaveLength(rows);
  expect(child.closed).toBe(false);
  expect(child.idle).toBe(true);
});

// (d) a model-origin receive reaches the child framed as its parent model's words; the
// person's receive stays their plain words.
test("a model's message to its child is framed as the model's words, never the person's", async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'by model');
  sub.script([{ text: 'first answer' }], [{ text: 'as you say' }], [{ text: 'noted' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('m', 'by model', { by: 'model' }));
  await rig.until(() => child.idle);
  await quiet(rig);
  expect(child.receive('steer the work this way', 'model')).toEqual({ sent: 'started' });
  await rig.until(() => sub.requests.length === 2 && child.idle);
  await quiet(rig);
  // The line as the child's model reads it is exactly the model-origin frame — whose
  // words these are is said in it, never a regex's impression of it.
  const steered = laterUser(sub.requests, 1);
  expect(steered).toBe(frameSteered('steer the work this way', true, 'model'));
  // The person's own message stays their plain words, with no frame around it.
  expect(child.receive('one plain line')).toEqual({ sent: 'started' });
  await rig.until(() => sub.requests.length === 3 && child.idle);
  await quiet(rig);
  expect(laterUser(sub.requests, 2)).toBe('one plain line');
});

// (e) a stop racing the end of a turn: the answer is written and the stream is closing
// when the stop lands. The kept text is delivered exactly once — never twice (once by
// the completing run and once by the stop), never dropped.
test('a stop racing the end of a turn delivers the kept text exactly once', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'ending');
  sub.script([{ text: 'the whole answer' }, { hold: true }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const first = rig.conv;
  const child = scheduled(rig, spec('e', 'ending'));
  await rig.until(() => sub.held);
  // The turn is at its close: its last step goes and the stop lands in the same tick.
  sub.release();
  child.stopSubtree('x');
  await rig.until(() => bgRows(first).length === 1);
  await quiet(rig);
  // Exactly one result, and the kept text stands in it exactly once.
  const rows = bgRows(first);
  expect(rows).toEqual(['e stopped:\nthe whole answer']);
  expect(rows[0]!.match(/the whole answer/g)).toHaveLength(1);
  // The run reports its end once, in the parent's journal.
  expect(rig.journal().filter((e) => e.t === 'subagent' && e.event === 'end')).toHaveLength(1);
  // And the node sleeps with the delivery made, unclosed.
  expect(child.idle).toBe(true);
  expect(child.closed).toBe(false);
  expect(first.children.has(child)).toBe(true);
});
