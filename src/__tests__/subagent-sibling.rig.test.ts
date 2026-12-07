// The sibling channel (plan Task 8, design G6): `tell(target, text, from?)` — `from` names
// one of the model's OWN children and the message travels to a sibling, arriving as the
// SENDER child's words (`«<label>» says: …`) and never as the person's. Delivery and wake
// are the message verb's own rules, and the spin cap refuses a send past
// `SIBLING_SEND_MAX` in one turn. Messaging is not control: the ownership refusals of the
// other verbs are unchanged.
import { afterEach, expect, test } from 'bun:test';
import { scheduleChild } from '../assistant/child-schedule.ts';
import type { Conversation } from '../assistant/conversation.ts';
import type { ChildSpec } from '../assistant/conversation-types.ts';
import type { JournalEvent } from '../assistant/journal.ts';
import { ScriptedModel, type RecordedRequest } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const children: Conversation[] = [];
afterEach(() => { globalThis.fetch = realFetch; for (const c of children.splice(0)) c.close('exit'); closeRigs(); });

const system = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const noFollowUp = { ai: { backgroundFollowUp: false } };
const spec = (label: string, prompt: string, over: Partial<ChildSpec> = {}): ChildSpec => ({ kind: 'subagent', label, prompt, by: 'model', ...over });

// The child's own model replies, routed by the worker prompt its task carries.
const workerScript = (model: ScriptedModel, task: string) =>
  model.when((req) => system(req).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true);

// The child, scheduled through the host's slots with no delay, as a slash command does it.
function scheduled(rig: Rig, s: ChildSpec, from: Conversation = rig.conv, delayMs = 0) {
  const id = from.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const r = scheduleChild(s, delayMs, {
    startChild: (sp) => from.startChild(sp, id), slots: rig.registry.children,
    showMessage: rig.services.showMessage, pushLog: rig.services.pushLog, notify: () => {},
  });
  if ('refused' in r) throw new Error(`refused: ${r.refused}`);
  children.push(r.child);
  return r.child;
}

// What the tool answered, from the journal's `call` records of the `subagent` calls.
const calls = (rig: Rig): JournalEvent[] => rig.journal().filter((e) => e.t === 'call' && !e.task && e.name === 'subagent');
const toolSaid = (rig: Rig): string => String(calls(rig).at(-1)?.result ?? '');

// One `subagent` op call as the only thing the model does in its turn.
function scriptOp(model: ScriptedModel, op: string, over: Record<string, unknown> = {}): void {
  model.script([{ tool: 'subagent', args: { op, ...over } }], [{ text: 'ok' }]);
}

const waitCall = async (rig: Rig, ms = 5_000): Promise<string> => {
  await rig.until(() => calls(rig).length > 0, ms);
  return toolSaid(rig);
};
const lastUser = (req: RecordedRequest): string => String(req.messages.filter((x) => x.role === 'user').at(-1)?.content ?? '');

// (a) A message `from` one child to a sleeping sibling wakes it, and the delivered text is
// the sender child's words — an exact frame pin, and the person's voice nowhere in it.
test('a message from a child wakes a sleeping sibling, in the sender child\'s own words', async () => {
  const model = new ScriptedModel();
  const a = workerScript(model, 'watch alpha');
  a.script([{ text: 'watching' }, { hold: true }, { text: 'never' }]);
  const b = workerScript(model, 'watch beta');
  b.script([{ text: 'watching' }, { hold: true }, { text: 'never' }], [{ text: 'beta answers' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const alpha = scheduled(rig, spec('alpha', 'watch alpha'));
  const beta = scheduled(rig, spec('beta', 'watch beta'));
  await rig.until(() => a.held && b.held, 5_000);
  alpha.stopSubtree('x');
  beta.stopSubtree('x');
  await rig.until(() => alpha.idle && beta.idle, 5_000);
  scriptOp(model, 'tell', { target: beta.key, text: 'patch the docs now', from: alpha.key });
  await rig.conv.send('carry this between them');
  expect(await waitCall(rig)).toBe('told «beta» — the message wakes it; a message is answered at the child\'s turn end');
  await rig.until(() => b.requests.length >= 1, 5_000);
  const delivered = lastUser(b.requests.at(-1)!);
  expect(delivered).toBe('«alpha» says: patch the docs now');
  expect(delivered).not.toMatch(/person/i);
});

// (b) To a WORKING sibling the message lands at its next request boundary — the round
// already in flight never sees it mid-turn — under the same sender frame.
test('a message to a working sibling lands at its next boundary, never mid-turn', async () => {
  const model = new ScriptedModel();
  const a = workerScript(model, 'watch alpha');
  a.script([{ text: 'watching' }, { hold: true }, { text: 'never' }]);
  const b = workerScript(model, 'work beta');
  b.script([{ text: 'starting' }, { hold: true }, { tool: 'datetime', args: {} }, { text: 'done' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const alpha = scheduled(rig, spec('alpha', 'watch alpha'));
  const beta = scheduled(rig, spec('beta', 'work beta'));
  await rig.until(() => a.held && b.held, 5_000);
  scriptOp(model, 'tell', { target: beta.key, text: 'patch the docs now', from: alpha.key });
  await rig.conv.send('pass it on');
  expect(await waitCall(rig)).toBe('told «beta» — queued while it works, reached at its turn end');
  // Nothing of it in the round already in flight.
  expect(JSON.stringify(b.requests.at(-1)!.messages)).not.toContain('«alpha» says:');
  b.release();
  await rig.until(() => b.requests.length >= 2, 5_000);
  const delivered = lastUser(b.requests.at(-1)!);
  expect(delivered).toBe('«alpha» says: patch the docs now');
  expect(delivered).not.toMatch(/person/i);
});

// (b2) A message that waits out the whole turn goes out as the turn after it — still in
// the sender child's words, never the person's.
test('a message that waits out a turn goes out as its own turn in the sender\'s words', async () => {
  const model = new ScriptedModel();
  const a = workerScript(model, 'watch alpha');
  a.script([{ text: 'watching' }, { hold: true }, { text: 'never' }]);
  const b = workerScript(model, 'work beta');
  b.script([{ text: 'working' }, { hold: true }, { text: 'done' }], [{ text: 'beta answers' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const alpha = scheduled(rig, spec('alpha', 'watch alpha'));
  const beta = scheduled(rig, spec('beta', 'work beta'));
  await rig.until(() => a.held && b.held, 5_000);
  alpha.stopSubtree('x');
  await rig.until(() => alpha.idle, 5_000);
  scriptOp(model, 'tell', { target: beta.key, text: 'patch the docs now', from: alpha.key });
  await rig.conv.send('pass it on');
  expect(await waitCall(rig)).toBe('told «beta» — queued while it works, reached at its turn end');
  b.release();
  await rig.until(() => b.requests.length >= 2, 5_000);
  const delivered = lastUser(b.requests.at(-1)!);
  expect(delivered).toBe('«alpha» says: patch the docs now');
  expect(delivered).not.toMatch(/person/i);
});

// (c) `from` names one of the model's own children: an unknown name and an ambiguous one
// are refused naming why, and a child the person started is never the model's to speak as.
test('a bad sender is refused naming why, and a person-started child never sends', async () => {
  const model = new ScriptedModel();
  const naps: ScriptedModel[] = [];
  for (const task of ['nap one', 'nap two', 'nap theirs']) {
    const s = model.when((req) => system(req).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true);
    s.script([{ hold: true }, { text: 'never' }]);
    naps.push(s);
  }
  const b = workerScript(model, 'work beta');
  b.script([{ hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const one = scheduled(rig, spec('twin', 'nap one'));
  const two = scheduled(rig, spec('twin', 'nap two'));
  const theirs = scheduled(rig, spec('p', 'nap theirs', { by: 'person' }));
  await rig.until(() => naps.every((s) => s.held), 5_000);
  // They sleep, so a fourth child may run: the target of the refusals below.
  for (const c of [one, two, theirs]) c.stopSubtree('x');
  await rig.until(() => one.idle && two.idle && theirs.idle, 5_000);
  const beta = scheduled(rig, spec('beta', 'work beta'));
  await rig.until(() => b.held, 5_000);
  scriptOp(model, 'tell', { target: beta.key, text: 'news', from: 'nobody' });
  await rig.conv.send('one');
  expect(await waitCall(rig)).toBe('no child of yours is named «nobody»');
  scriptOp(model, 'tell', { target: beta.key, text: 'news', from: 'twin' });
  await rig.conv.send('two');
  expect(await waitCall(rig)).toBe('two children of yours are named «twin» — name the sender by its node key');
  scriptOp(model, 'tell', { target: beta.key, text: 'news', from: theirs.key });
  await rig.conv.send('three');
  expect(await waitCall(rig)).toBe('«p» is the person\'s — its words are not yours to send');
  // The refusals reach nobody: no child saw a message of any sender.
  expect(JSON.stringify(b.requests)).not.toContain('news');
});

// (d) The spin cap: `SIBLING_SEND_MAX` sends per sending child per turn — the next one is
// refused with the cap words, and the next turn's count starts clean.
test('a ninth message from one child in a turn is refused with the cap words, and later turns are clean', async () => {
  const model = new ScriptedModel();
  const a = workerScript(model, 'nap alpha');
  a.script([{ text: 'watching' }, { hold: true }, { text: 'never' }]);
  const b = workerScript(model, 'nap beta');
  b.script([{ text: 'watching' }, { hold: true }, { text: 'never' }], [{ text: 'beta answers' }], [{ text: 'beta again' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const alpha = scheduled(rig, spec('alpha', 'nap alpha'));
  const beta = scheduled(rig, spec('beta', 'nap beta'));
  await rig.until(() => a.held && b.held, 5_000);
  alpha.stopSubtree('x');
  beta.stopSubtree('x');
  await rig.until(() => alpha.idle && beta.idle, 5_000);
  const send = { tool: 'subagent', args: { op: 'tell', target: beta.key, text: 'news', from: alpha.label } };
  model.script([{ ...send }, { ...send }, { ...send }, { ...send }, { ...send }, { ...send }, { ...send }, { ...send }, { ...send }, { text: 'ok' }]);
  await rig.conv.send('relay');
  await rig.until(() => calls(rig).length >= 9, 5_000);
  const said = calls(rig).slice(-9).map((e) => String(e.result ?? ''));
  expect(said.slice(0, 8).every((s) => s.startsWith('told «beta»'))).toBe(true);
  expect(said[8]).toBe('«alpha» already sent 8 messages this turn');
  // The next turn of the conversation counts from clean: the sender goes out again.
  scriptOp(model, 'tell', { target: beta.key, text: 'more', from: alpha.label });
  await rig.conv.send('one more');
  await rig.until(() => calls(rig).length >= 10, 5_000);
  expect(toolSaid(rig)).toMatch(/^told «beta»/);
});

// (e) One sibling message changes nothing else: the owner listing keeps its four fields
// and the ownership refusals of the targeted verbs are untouched.
test('a sibling message leaves the listing and the ownership refusals unchanged', async () => {
  const model = new ScriptedModel();
  const a = workerScript(model, 'nap alpha');
  a.script([{ text: 'watching' }, { hold: true }, { text: 'never' }]);
  const p = workerScript(model, 'person job');
  p.script([{ hold: true }, { text: 'never' }]);
  const b = workerScript(model, 'work beta');
  b.script([{ hold: true }, { text: 'never' }], [{ text: 'beta answers' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const alpha = scheduled(rig, spec('alpha', 'nap alpha'));
  const theirs = scheduled(rig, spec('p', 'person job', { by: 'person' }));
  const beta = scheduled(rig, spec('beta', 'work beta'));
  await rig.until(() => a.held && p.held && b.held, 5_000);
  alpha.stopSubtree('x');
  await rig.until(() => alpha.idle, 5_000);
  scriptOp(model, 'tell', { target: beta.key, text: 'news', from: alpha.label });
  await rig.conv.send('carry it');
  expect(await waitCall(rig)).toBe('told «beta» — queued while it works, reached at its turn end');
  scriptOp(model, 'list');
  await rig.conv.send('what runs?');
  const listed = toolSaid(rig);
  expect(listed).toContain(`alpha · subagent · sleeping · ${alpha.key}`);
  expect(listed).toContain(`beta · subagent · working · ${beta.key}`);
  scriptOp(model, 'tell', { target: theirs.key, text: 'no' });
  await rig.conv.send('steer it');
  expect(await waitCall(rig)).toBe('«p» is the person\'s — ask them (/subagent stop)');
  scriptOp(model, 'stop', { target: theirs.key });
  await rig.conv.send('stop it');
  expect(await waitCall(rig)).toBe('«p» is the person\'s — ask them (/subagent stop)');
});
