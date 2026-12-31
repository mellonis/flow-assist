// A child that may write parks its y/n like a session's, and the conversations above it
// know what to offer the person (ask-children-spec.md (a conversation starts a child of its own)):
// the oldest request of the subtree, labelled by its path, one at a time; the answer goes to its
// owner; the settings-file guard never runs below a session.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { scheduleChild } from '../assistant/child-schedule.ts';
import { exportMarkdown } from '../assistant/journal.ts';
import type { Conversation } from '../assistant/conversation.ts';
import type { ChildSpec, PendingConfirm } from '../assistant/conversation-types.ts';
import { CANNOT_ASK_DECLINE, READ_ONLY_TASK_DECLINE } from '../assistant/confirm-policy.ts';
import { ScriptedModel, type RecordedRequest, type Turn } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const children: Conversation[] = [];
afterEach(() => { globalThis.fetch = realFetch; for (const c of children.splice(0)) c.close('exit'); closeRigs(); });

const system = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const subScript = (model: ScriptedModel, task: string) => model.when((req) => JSON.stringify(req.messages).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true);
const spec = (label: string, prompt: string, over: Partial<ChildSpec> = {}): ChildSpec => ({ kind: 'subagent', label, prompt, by: 'person', ...over });
const write = (file: string) => [{ tool: 'run_command', args: { command: `echo x > ${file}` } }];
const made = (rig: Rig, file: string) => fs.existsSync(path.join(rig.root, file));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A child of `from` (the rig's conversation unless said), its lines going under the
// journal id of `from`'s session; its run is begun, not awaited.
function begin(rig: Rig, s: ChildSpec, from: Conversation = rig.conv) {
  const id = rig.conv.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const started = from.startChild(s, id);
  if ('refused' in started) throw new Error(`refused: ${started.refused}`);
  children.push(started.child);
  return { child: started.child, done: started.run() };
}
// The y/n lines of the child `label`: a subagent's are in ITS file (the one whose first
// line names the label) and carry no `subagent` tag there, none are in the session's
// journal; a task's are in the journal above it, tagged with its label.
const answers = (rig: Rig, label: string) => {
  const own = rig.subJournal(label);
  if (!own.length) return rig.journal().filter((e) => e.t === 'confirm' && e.task === label);
  expect(rig.journal().filter((e) => e.t === 'confirm' && e.subagent === label)).toEqual([]);
  const lines = own.filter((e) => e.t === 'confirm');
  for (const e of lines) expect(e.subagent).toBeUndefined();
  return lines;
};

test('a subagent the person starts parks a write, the session offers it with the label, and a yes runs it', async () => {
  const model = new ScriptedModel();
  subScript(model, 'make a').script(write('a.txt'), [{ text: 'made it' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { child, done } = begin(rig, spec('maker', 'make a'));
  await rig.until(() => rig.conv.offered() !== null);
  const o = rig.conv.offered()!;
  expect(o.owner).toBe(child);
  expect(o.path).toEqual(['maker']);
  expect((o.request as PendingConfirm).name).toBe('run_command');
  expect(rig.conv.subtreeWaiting).toBe(true);
  expect(made(rig, 'a.txt')).toBe(false);
  o.owner.answerConfirm(true);
  expect(await done).toMatchObject({ outcome: 'answer', text: 'made it' });
  expect(made(rig, 'a.txt')).toBe(true);
  expect(answers(rig, 'maker')).toMatchObject([{ name: 'run_command', answer: 'yes', by: 'person' }]);
  expect(rig.conv.offered()).toBeNull();
  expect(rig.conv.subtreeWaiting).toBe(false);
});

test('a no declines the write and the child\'s turn goes on', async () => {
  const model = new ScriptedModel();
  subScript(model, 'make b').script(write('b.txt'), [{ text: 'was refused' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { child, done } = begin(rig, spec('maker', 'make b'));
  await rig.until(() => rig.conv.offered() !== null);
  rig.conv.offered()!.owner.answerConfirm(false);
  expect(await done).toMatchObject({ outcome: 'answer', text: 'was refused' });
  expect(made(rig, 'b.txt')).toBe(false);
  expect(answers(rig, 'maker')).toMatchObject([{ answer: 'no', by: 'person' }]);
  expect(child.confirm).toBeNull();
});

test('two children waiting: the older is offered, and after its answer the other', async () => {
  const model = new ScriptedModel();
  subScript(model, 'first job').script(write('one.txt'), [{ text: 'one' }]);
  subScript(model, 'second job').script(write('two.txt'), [{ text: 'two' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const a = begin(rig, spec('first', 'first job'));
  await rig.until(() => rig.conv.offered()?.owner === a.child);
  const b = begin(rig, spec('second', 'second job'));
  await rig.until(() => b.child.confirm !== null);
  expect(rig.conv.offered()!.path).toEqual(['first']);
  rig.conv.offered()!.owner.answerConfirm(true);
  await a.done;
  expect(rig.conv.offered()!.path).toEqual(['second']);
  expect(rig.conv.offered()!.owner).toBe(b.child);
  rig.conv.offered()!.owner.answerConfirm(false);
  await b.done;
  expect(made(rig, 'one.txt')).toBe(true);
  expect(made(rig, 'two.txt')).toBe(false);
});

test('a grandchild\'s request carries both labels, and the answer goes to the grandchild', async () => {
  const model = new ScriptedModel();
  subScript(model, 'outer job').script([{ hold: true }], [{ text: 'outer' }]);
  subScript(model, 'inner job').script(write('deep.txt'), [{ text: 'inner' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const outer = begin(rig, spec('outer', 'outer job'));
  const inner = begin(rig, spec('inner', 'inner job'), outer.child);
  await rig.until(() => rig.conv.offered() !== null);
  const o = rig.conv.offered()!;
  expect(o.path).toEqual(['outer', 'inner']);
  expect(o.owner).toBe(inner.child);
  expect(outer.child.offered()!.path).toEqual(['inner']);
  expect(outer.child.confirm).toBeNull();
  o.owner.answerConfirm(true);
  await inner.done;
  expect(made(rig, 'deep.txt')).toBe(true);
});

test('offeredWithin gives the oldest request of a node and the nodes below it, labelled from the session', async () => {
  const model = new ScriptedModel();
  subScript(model, 'side job').script(write('side.txt'), [{ text: 'side' }]);
  subScript(model, 'outer job').script([{ hold: true }], [{ text: 'outer' }]);
  subScript(model, 'inner job').script(write('deep.txt'), [{ text: 'inner' }]);
  subScript(model, 'quiet job').script([{ hold: true }], [{ text: 'quiet' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const side = begin(rig, spec('side', 'side job'));
  await rig.until(() => side.child.confirm !== null);
  const outer = begin(rig, spec('outer', 'outer job'));
  const inner = begin(rig, spec('inner', 'inner job'), outer.child);
  const quiet = begin(rig, spec('quiet', 'quiet job'));
  await rig.until(() => inner.child.confirm !== null);
  // The session offers the older request; a node's own view is the oldest within it.
  expect(rig.conv.offered()!.owner).toBe(side.child);
  const within = rig.conv.offeredWithin(outer.child)!;
  expect(within.owner).toBe(inner.child);
  expect(within.path).toEqual(['outer', 'inner']);
  expect(rig.conv.offeredWithin(inner.child)!.path).toEqual(['outer', 'inner']);
  expect(rig.conv.offeredWithin(side.child)!.owner).toBe(side.child);
  expect(rig.conv.offeredWithin(side.child)!.path).toEqual(['side']);
  expect(rig.conv.offeredWithin(quiet.child)).toBeNull();
  // offered() is unchanged by it.
  expect(rig.conv.offered()!.owner).toBe(side.child);
  side.child.answerConfirm(false);
  // A node stopped with its grandchild's request parked has nothing left within it.
  outer.child.stopSubtree('x');
  expect(rig.conv.offeredWithin(outer.child)).toBeNull();
  await Promise.all([side.done, inner.done]);
  outer.child.close('exit');
  quiet.child.close('exit');
});

test('the session\'s own request wins over a child\'s, which is not offered until the own one is answered', async () => {
  const model = new ScriptedModel();
  subScript(model, 'child job').script(write('c.txt'), [{ text: 'c' }]);
  model.script(write('own.txt'), [{ text: 'own done' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const c = begin(rig, spec('kid', 'child job'));
  await rig.until(() => c.child.confirm !== null);
  const turn = rig.conv.send('write own');
  await rig.until(() => rig.conv.confirm !== null);
  const o = rig.conv.offered()!;
  expect(o.owner).toBe(rig.conv);
  expect(o.path).toEqual([]);
  expect(rig.conv.subtreeWaiting).toBe(true);
  o.owner.answerConfirm(true);
  await turn;
  expect(made(rig, 'own.txt')).toBe(true);
  expect(c.child.confirm).not.toBeNull();
  expect(rig.conv.offered()!.owner).toBe(c.child);
  c.child.answerConfirm(false);
  await c.done;
});

test('a grandchild handed up to the session asks, and the session offers it where it now belongs', async () => {
  const model = new ScriptedModel();
  subScript(model, 'outer job').script([{ text: 'outer is over' }]);
  const innerScript = subScript(model, 'inner job');
  innerScript.script([{ hold: true }, { tool: 'run_command', args: { command: 'echo x > up.txt' } }], [{ text: 'inner' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const heard: string[] = [];
  let notified = 0;
  rig.conv.on('asking', () => { heard.push('asking'); });
  (rig.conv.deps as { notify: () => void }).notify = () => { notified++; };
  const outer = begin(rig, spec('outer', 'outer job', { by: 'model', writes: 'ask' }));
  const inner = begin(rig, spec('inner', 'inner job'), outer.child);
  await rig.until(() => innerScript.held);
  await outer.done;
  // The parent is put away and hands the child up: it is not told, the session is.
  outer.child.close('park');
  const toldOuter: string[] = [];
  const emitOuter = outer.child.emit.bind(outer.child);
  outer.child.emit = (ev) => { toldOuter.push(ev.type); emitOuter(ev); };
  expect(inner.child.parent).toBe(rig.conv);
  const before = notified;
  innerScript.release();
  await rig.until(() => inner.child.confirm !== null);
  expect(heard).toEqual(['asking']);
  expect(toldOuter).toEqual([]);
  expect(notified).toBeGreaterThan(before);
  expect(rig.conv.offered()).toMatchObject({ owner: inner.child, path: ['inner'] });
  rig.conv.offered()!.owner.answerConfirm(true);
  await inner.done;
  expect(heard).toEqual(['asking', 'asking']);
  expect(made(rig, 'up.txt')).toBe(true);
});

test('a clear declines every request in the subtree by `reset`, and a stop declines its child\'s by `stop` and delivers the result once', async () => {
  const model = new ScriptedModel();
  subScript(model, 'job a').script(write('x.txt'), [{ text: 'a' }]);
  subScript(model, 'job b').script(write('y.txt'), [{ text: 'half of b' }]);
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  const sessionRows = () => rig.conv.rows().filter((m) => m.role === 'bg').map((m) => String(m.content));
  const b = begin(rig, spec('bee', 'job b'));
  await rig.until(() => b.child.confirm !== null);
  expect(b.child.stopSubtree('')).toBe(true);
  await b.done;
  expect(answers(rig, 'bee')).toMatchObject([{ answer: 'no', by: 'stop' }]);
  expect(made(rig, 'y.txt')).toBe(false);
  await rig.until(() => sessionRows().length === 1);
  await wait(30);
  expect(sessionRows()).toHaveLength(1);
  expect(rig.conv.offered()).toBeNull();
  const a = begin(rig, spec('ay', 'job a'));
  await rig.until(() => a.child.confirm !== null);
  rig.conv.close('clear');
  await a.done;
  expect(answers(rig, 'ay')).toMatchObject([{ answer: 'no', by: 'reset' }]);
  expect(made(rig, 'x.txt')).toBe(false);
});

test("a parent's stop of a waiting grandchild declines it by `stop`, and the exit leaves a request as it is", async () => {
  const model = new ScriptedModel();
  subScript(model, 'outer job').script([{ hold: true }], [{ text: 'outer' }]);
  subScript(model, 'inner job').script(write('z.txt'), [{ text: 'inner' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const outer = begin(rig, spec('outer', 'outer job'));
  const inner = begin(rig, spec('inner', 'inner job'), outer.child);
  await rig.until(() => inner.child.confirm !== null);
  outer.child.stopSubtree('');
  await inner.done;
  expect(answers(rig, 'inner')).toMatchObject([{ answer: 'no', by: 'stop' }]);
  await outer.done;

  const model2 = new ScriptedModel();
  subScript(model2, 'at exit').script(write('e.txt'), [{ text: 'never' }]);
  const rig2 = conversationRig(model2, { ai: { backgroundFollowUp: false } });
  const e = begin(rig2, spec('exit', 'at exit'));
  await rig2.until(() => e.child.confirm !== null);
  e.child.close('exit');
  expect(e.child.confirm).not.toBeNull();
  expect(answers(rig2, 'exit')).toEqual([]);
});

test('a subagent\'s own auto mode `all` answers by `auto` and parks nothing', async () => {
  const model = new ScriptedModel();
  subScript(model, 'auto job').script(write('auto.txt'), [{ text: 'auto done' }]);
  const rig = conversationRig(model, { shell: { autoRun: true }, ai: { backgroundFollowUp: false } });
  const { child, done } = begin(rig, spec('auto', 'auto job'));
  child.setAutoMode('all');
  expect(await done).toMatchObject({ outcome: 'answer', text: 'auto done' });
  expect(made(rig, 'auto.txt')).toBe(true);
  expect(answers(rig, 'auto')).toMatchObject([{ answer: 'yes', by: 'auto' }]);
  expect(rig.conv.offered()).toBeNull();
});

test('a read-only child parks nothing: a model\'s subagent and a task decline, journaled `background`', async () => {
  const model = new ScriptedModel();
  // Each read-only child attempts a hidden write tool (answered `Unknown tool`, never
  // started) and then a write outside the hidden set, which its always-no policy
  // declines with the pinned sentence.
  const rounds: Turn[] = [
    [{ tool: 'run_command', args: { command: 'echo x' } }],
    [{ tool: 'config_set', args: { key: 'ui.verbs', value: '["Pondering"]', scope: 'session' } }],
    [{ text: 'm' }],
  ];
  subScript(model, 'model job').script(...rounds.map((r): Turn => [...r]));
  model.script(...rounds.map((r): Turn => [...r]));
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const m = begin(rig, spec('model-sub', 'model job', { by: 'model', writes: 'deny' }));
  expect(await m.done).toMatchObject({ outcome: 'answer' });
  expect(answers(rig, 'model-sub')).toMatchObject([{ answer: 'no', by: 'background' }]);
  // The export draws that answer inside the subagent's fold.
  const files = new Map(rig.subJournals().map((j) => [j.id, j.events]));
  const md = exportMarkdown(rig.journal(), { title: 't', id: rig.conv.sessionId, child: (id) => files.get(id) ?? null });
  const fold = md.slice(md.indexOf('<summary>model-sub'));
  expect(fold).toContain('Asked y/n — answered no by');
  const t = begin(rig, { kind: 'task', label: 'plain', prompt: 'write it', by: 'model', writes: 'deny' });
  expect(await t.done).toMatchObject({ outcome: 'answer' });
  expect(answers(rig, 'plain')).toMatchObject([{ answer: 'no', by: 'background', task: 'plain' }]);
  expect(made(rig, 'm.txt')).toBe(false);
  expect(made(rig, 't.txt')).toBe(false);
  expect(rig.conv.offered()).toBeNull();
  for (const [label, rows] of [
    ['model-sub', rig.subJournal('model-sub')],
    ['plain', rig.journal().filter((e) => e.task === 'plain')],
  ] as const) {
    const of = (name: string) => rows.filter((e) => (e as { name?: string }).name === name);
    // The hidden tool never starts: one `call` of outcome error and no confirm for it.
    expect(of('run_command').filter((e) => e.t === 'confirm')).toEqual([]);
    expect(of('run_command').filter((e) => e.t === 'call').map((e) => (e as { outcome?: string }).outcome)).toEqual(['error']);
    // The un-hidden write is declined with the pinned sentence.
    expect(String((of('config_set').find((e) => e.t === 'call') as { result?: string }).result)).toContain(READ_ONLY_TASK_DECLINE);
  }
});

test('a task with `writes: \'ask\'` asks, tagged `task`; where the host cannot ask it declines', async () => {
  const model = new ScriptedModel();
  model.script(write('w.txt'), [{ text: 'w' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const w = begin(rig, { kind: 'task', label: 'wr', prompt: 'write it', by: 'model', writes: 'ask' });
  await rig.until(() => rig.conv.offered() !== null);
  expect(rig.conv.offered()).toMatchObject({ owner: w.child, path: ['wr'] });
  w.child.answerConfirm(true);
  await w.done;
  expect(answers(rig, 'wr')).toMatchObject([{ answer: 'yes', by: 'person', task: 'wr' }]);

  const model2 = new ScriptedModel();
  subScript(model2, 'no host').script(write('n.txt'), [{ text: 'n' }]);
  const rig2 = conversationRig(model2, { canAsk: false, policy: { kind: 'none' }, ai: { backgroundFollowUp: false } });
  const n = begin(rig2, spec('nobody', 'no host'));
  expect(n.child.policy.kind).toBe('always-no');
  expect(await n.done).toMatchObject({ outcome: 'answer' });
  expect(made(rig2, 'n.txt')).toBe(false);
});

test('no settings y/n is ever parked in a child: the guard is not checked there', async () => {
  const model = new ScriptedModel();
  subScript(model, 'noon').script([{ tool: 'datetime', args: {} }], [{ text: 'done' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  let checked = 0;
  (rig.services as unknown as Record<string, unknown>).configChanges = {
    check: () => { checked++; return [{ path: '/x/config.json', file: 'config.json', hash: 'h', lines: ['ai.model'] }]; },
    apply: () => ({ applied: [], restart: [] }), decline: () => null,
  };
  const { child, done } = begin(rig, spec('g', 'noon'));
  let ended = false;
  void done.then(() => { ended = true; });
  await rig.until(() => ended || child.confirm !== null);
  expect(child.confirm).toBeNull();
  expect(child.configAsk).toBeNull();
  expect(checked).toBe(0);
});

test('scheduled through the host\'s slots, a subagent that waits still settles once answered', async () => {
  const model = new ScriptedModel();
  subScript(model, 'slot job').script(write('s.txt'), [{ text: 'slotted' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const id = rig.conv.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const r = scheduleChild(spec('slot', 'slot job'), 0, { startChild: (sp) => rig.conv.startChild(sp, id), slots: rig.registry.children, showMessage: rig.services.showMessage, pushLog: rig.services.pushLog });
  if ('refused' in r) throw new Error(r.refused);
  children.push(r.child);
  await rig.until(() => rig.conv.offered() !== null);
  rig.conv.offered()!.owner.answerConfirm(true);
  await rig.until(() => rig.registry.children.backgroundCount() === 0);
  expect(made(rig, 's.txt')).toBe(true);
});

const worker = (model: ScriptedModel, task: string) => model.when((req) => JSON.stringify(req.messages).includes('You are a background worker') && JSON.stringify(req.messages).includes(`Task: ${task}`));
const landed = (rig: Rig): string[] => rig.conv.rows().filter((m) => m.role === 'bg').map((m) => String(m.content));
const over = (rig: Rig) => rig.until(() => rig.registry.children.backgroundCount() === 0 && landed(rig).length === 1, 5_000);

test('the subagent tool with write: true starts a task that may ask: its request is offered under the label, and it still stops at twelve rounds', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'subagent', args: { task: 'make t', label: 'tk', write: true } }], [{ text: 'Started.' }]);
  const task = worker(model, 'make t');
  const zones = ['UTC', 'Europe/Moscow'];
  task.script(write('t.txt'), ...Array.from({ length: 20 }, (_, i) => [{ tool: 'datetime', args: { zone: zones[i % 2] } }]));
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  await rig.conv.send('make it');
  const call = rig.journal().find((e) => e.t === 'call' && !e.task && e.name === 'subagent');
  expect(String(call?.result)).toContain('Background task started (tk)');
  expect(String(call?.result)).toContain('may ask');
  await rig.until(() => rig.conv.offered() !== null);
  const o = rig.conv.offered()!;
  expect(o.path).toEqual(['tk']);
  expect((o.request as PendingConfirm).name).toBe('run_command');
  expect(made(rig, 't.txt')).toBe(false);
  o.owner.answerConfirm(true);
  await over(rig);
  expect(made(rig, 't.txt')).toBe(true);
  expect(landed(rig)[0]).toMatch(/^tk .*12 rounds/s);
  expect(task.requests).toHaveLength(12);
  expect(answers(rig, 'tk')).toMatchObject([{ answer: 'yes', by: 'person', task: 'tk' }]);
});

test('the subagent tool with a bare call is a worker: its write is offered under the label, and a yes runs it', async () => {
  for (const extra of [{}, { writes: 'ask' }]) {
    const model = new ScriptedModel();
    model.script([{ tool: 'subagent', args: { task: 'make u', label: 'uk', ...extra } }], [{ text: 'Started.' }]);
    worker(model, 'make u').script(write('u.txt'), [{ text: 'made' }]);
    const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
    await rig.conv.send('make it');
    await rig.until(() => rig.conv.offered() !== null, 5_000);
    expect(rig.conv.offered()).toMatchObject({ path: ['uk'] });
    rig.conv.offered()!.owner.answerConfirm(true);
    await over(rig);
    expect(made(rig, 'u.txt')).toBe(true);
    expect(answers(rig, 'uk')).toMatchObject([{ answer: 'yes', by: 'person' }]);
    closeRigs();
  }
});

test('the subagent tool with write: false or writes: \'deny\' declines a write: nothing is offered', async () => {
  for (const extra of [{ write: false }, { writes: 'deny' }]) {
    const model = new ScriptedModel();
    model.script([{ tool: 'subagent', args: { task: 'make u', label: 'uk', ...extra } }], [{ text: 'Started.' }]);
    worker(model, 'make u').script(
      [{ tool: 'run_command', args: { command: 'echo x > u.txt' } }],
      [{ tool: 'config_set', args: { key: 'ui.verbs', value: '["Pondering"]', scope: 'session' } }],
      [{ text: 'could not' }]);
    const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
    await rig.conv.send('make it');
    // Nothing is left to ask, so the answer carries no ask sentence either.
    expect(String(rig.journal().find((e) => e.t === 'call' && !e.task && e.name === 'subagent')?.result ?? '')).not.toContain('It may ask the person to approve each write');
    await over(rig);
    expect(rig.conv.offered()).toBeNull();
    expect(made(rig, 'u.txt')).toBe(false);
    expect(answers(rig, 'uk')).toMatchObject([{ answer: 'no', by: 'background' }]);
    // The hidden write tool never starts (no confirm for it); the un-hidden write is
    // declined with the pinned sentence.
    const rows = rig.journal().filter((e) => e.task === 'uk');
    expect(rows.filter((e) => e.t === 'confirm' && (e as { name?: string }).name === 'run_command')).toEqual([]);
    expect(String((rows.find((e) => e.t === 'call' && (e as { name?: string }).name === 'config_set') as { result?: string } | undefined)?.result)).toContain(READ_ONLY_TASK_DECLINE);
    closeRigs();
  }
});

test('a subagent\'s auto mode `all` still asks run_command while shell.autoRun is off', async () => {
  const model = new ScriptedModel();
  subScript(model, 'auto off').script(write('ao.txt'), [{ text: 'asked' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { child, done } = begin(rig, spec('ao', 'auto off'));
  child.setAutoMode('all');
  await rig.until(() => rig.conv.offered() !== null);
  expect(made(rig, 'ao.txt')).toBe(false);
  rig.conv.offered()!.owner.answerConfirm(false);
  await done;
});

test('the starting conversation\'s auto mode reaches a child that may write: the write answers by `auto`', async () => {
  const model = new ScriptedModel();
  subScript(model, 'inherit').script(write('in.txt'), [{ text: 'made it' }]);
  const rig = conversationRig(model, { shell: { autoRun: true }, ai: { backgroundFollowUp: false } });
  rig.conv.setAutoMode('all');
  const { child, done } = begin(rig, spec('inh', 'inherit'));
  expect(child.autoMode).toBe('all');
  expect(await done).toMatchObject({ outcome: 'answer', text: 'made it' });
  expect(rig.conv.offered()).toBeNull();
  expect(made(rig, 'in.txt')).toBe(true);
  expect(answers(rig, 'inh')).toMatchObject([{ answer: 'yes', by: 'auto' }]);
});

// A task the model started `writes: 'deny'` calls the subagent tool itself and asks for a
// task that writes: session -> task -> task, through the real tool path.
test('a task that cannot ask cannot start one that can: the inner write is declined and nothing is offered', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'subagent', args: { task: 'outer t', label: 'outer', writes: 'deny' } }], [{ text: 'Started.' }]);
  worker(model, 'outer t').script([{ tool: 'subagent', args: { task: 'inner t', label: 'inner', write: true } }], [{ text: 'outer done' }]);
  // The inner child's spec asks for writes (`write: true`), but its starter — a deny
  // task — may not vouch, so the grant never happens and its policy is `always-no`.
  // The deny task's hidden write tools ride to it (`deny` never lifts): its
  // run_command call is answered `Unknown tool` and never starts, and a write outside
  // the hidden set is declined with the cannot-ask sentence.
  const innerScript = worker(model, 'inner t');
  innerScript.script(
    [{ tool: 'run_command', args: { command: 'echo x > inner.txt' } }],
    [{ tool: 'config_set', args: { key: 'ui.verbs', value: '["Pondering"]', scope: 'session' } }],
    [{ hold: true }, { text: 'inner done' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  await rig.conv.send('go');
  // Its last round is held, so the live inner node (or its hand-up to the session when
  // the outer task ends first) can be caught whatever the interleaving.
  const walk = (): Conversation[] => [...rig.conv.children].flatMap((c): Conversation[] => [c, ...[...c.children].flatMap((g) => [g, ...[...g.children]])]);
  await rig.until(() => walk().some((c) => c.label === 'inner'));
  const inner = walk().find((c) => c.label === 'inner')!;
  expect(inner.policy.kind).toBe('always-no');
  // Only then let the held round finish.
  await rig.until(() => innerScript.held);
  innerScript.release();
  await rig.until(() => answers(rig, 'inner').length > 0 && rig.registry.children.backgroundCount() === 0, 5_000);
  expect(answers(rig, 'inner')).toMatchObject([{ answer: 'no', by: 'background' }]);
  expect(rig.conv.offered()).toBeNull();
  expect(made(rig, 'inner.txt')).toBe(false);
  const rows = rig.journal().filter((e) => e.task === 'inner');
  expect(rows.filter((e) => e.t === 'confirm' && (e as { name?: string }).name === 'run_command')).toEqual([]);
  const declined = String((rows.find((e) => e.t === 'call' && (e as { name?: string }).name === 'config_set') as { result?: string } | undefined)?.result);
  expect(declined).toContain(CANNOT_ASK_DECLINE);
  expect(declined).not.toContain('may ask the person');
});

test('a task that writes starts one that writes: the inner request is offered as outer › inner', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'subagent', args: { task: 'outer t', label: 'outer', write: true } }], [{ text: 'Started.' }]);
  // The outer task is held after it starts the inner one, so the inner is still its child.
  const outer = worker(model, 'outer t');
  outer.script([{ tool: 'subagent', args: { task: 'inner t', label: 'inner', write: true } }], [{ hold: true }, { text: 'outer done' }]);
  worker(model, 'inner t').script(write('inner.txt'), [{ text: 'inner done' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  await rig.conv.send('go');
  await rig.until(() => rig.conv.offered() !== null, 5_000);
  expect(rig.conv.offered()!.path).toEqual(['outer', 'inner']);
  expect(made(rig, 'inner.txt')).toBe(false);
  rig.conv.offered()!.owner.answerConfirm(true);
  outer.release();
  await rig.until(() => rig.registry.children.backgroundCount() === 0, 5_000);
  expect(made(rig, 'inner.txt')).toBe(true);
});
