// A conversation starts a child of its own (`startChild`, ask-children-spec.md (a conversation starts
// a child)): a `task` conversation whose tool calls are journaled in its parent's turn,
// tagged with its label, in its parent's project, from its parent's directory — and no
// file of its own.
import { resultItem } from '../assistant/__tests__/conversation-deps.ts';
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Conversation } from '../assistant/conversation.ts';
import type { ChildSpec } from '../assistant/conversation-types.ts';
import { READ_ONLY_TASK_DECLINE } from '../assistant/confirm-policy.ts';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';
import { listTree } from './helpers/session-files';

// The children a test made and never ran: `closeRigs` knows only the rig's own.
const children: Conversation[] = [];
afterEach(() => { for (const c of children.splice(0)) c.close('exit'); closeRigs(); });

const spec = (label: string, prompt: string): ChildSpec => ({ kind: 'task', label, prompt, by: 'model' });

// A child of the rig's conversation, started from a question the person asked in it.
function startFrom(rig: Rig, s: ChildSpec) {
  const from = rig.conv.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const started = rig.conv.startChild(s, from);
  if ('refused' in started) throw new Error(`refused: ${started.refused}`);
  children.push(started.child);
  return started;
}

test('a child sends the worker prompt with its task, answers with its text, and sleeps when its run ends', async () => {
  const model = new ScriptedModel();
  model.script([{ text: '  Сейчас полдень.  ' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { child, run } = startFrom(rig, spec('часы', 'узнать время'));
  expect(child.kind).toBe('task');
  expect(child.label).toBe('часы');
  expect(child.parent).toBe(rig.conv);
  expect(child.depth).toBe(1);
  const result = await run();
  expect(result).toMatchObject({ outcome: 'answer', text: 'Сейчас полдень.' });
  const sys = rig.messages(0)[0]!;
  expect(sys.role).toBe('system');
  expect(String(sys.content)).toContain('You are a background worker');
  expect(String(sys.content)).not.toContain('узнать время');
  expect(rig.sent(0)).toEqual([{ role: 'user', content: 'Task: узнать время' }]);
  // The run is over and the child goes on: it sleeps, unclosed, with its answer kept.
  expect(child.closed).toBe(false);
  expect(child.idle).toBe(true);
});

test('a child\'s calls land in the parent\'s journal tagged `task`, and it writes no file of its own', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }], [{ text: 'noon' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('часы', 'узнать время'));
  await new Promise((r) => setTimeout(r, 300)); // the parent's own files settle first
  const journals = rig.journals();
  const states = rig.stateFiles();
  const tree = listTree(rig.sessionsDir!); // a lock included
  expect(journals.length).toBe(1);
  await run();
  await new Promise((r) => setTimeout(r, 300)); // past any 250 ms save
  expect(rig.journals()).toEqual(journals);
  expect(rig.stateFiles()).toEqual(states);
  expect(listTree(rig.sessionsDir!)).toEqual(tree);
  const tagged = rig.journal().filter((e) => e.task);
  expect(tagged.map((e) => [e.t, e.task])).toEqual([['call-start', 'часы'], ['call', 'часы']]);
  expect(tagged.map((e) => e.name)).toEqual(['datetime', 'datetime']);
});

test('a child whose run outlasts a save leaves no file of its own', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'slow answer' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('slow', 'take your time'));
  await new Promise((r) => setTimeout(r, 300)); // the parent's own files settle first
  const tree = listTree(rig.sessionsDir!);
  const running = run();
  await rig.until(() => model.requests.length === 1);
  await new Promise((r) => setTimeout(r, 400)); // past the child's 250 ms save
  model.release();
  expect(await running).toMatchObject({ outcome: 'answer', text: 'slow answer' });
  await new Promise((r) => setTimeout(r, 300));
  expect(listTree(rig.sessionsDir!)).toEqual(tree);
});

test('a child whose run sends nothing fails with a reason', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { child, run } = startFrom(rig, spec('e', '   '));
  expect(await run()).toMatchObject({ outcome: 'failed', text: '', error: 'nothing to send' });
  expect(model.requests.length).toBe(0);
  // A failed run is a run's end like any other: the child sleeps with the failure.
  expect(child.closed).toBe(false);
  expect(child.idle).toBe(true);
});

test('a grandchild\'s line keeps its own label when it passes through its parent\'s route', () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model);
  const { child } = startFrom(rig, spec('outer', 'x'));
  child.journalRoute!({ t: 'call', task: 'inner', name: 'datetime', result: 'r' });
  const call = rig.journal().find((e) => e.t === 'call');
  expect(call).toMatchObject({ task: 'inner', name: 'datetime' });
});

test('a write tool is withheld from a read-only child: its call is answered `Unknown tool` and runs nothing', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'echo x > made.txt' } }], [{ text: 'could not' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, { ...spec('w', 'make a file'), writes: 'deny' });
  await run();
  expect(fs.existsSync(path.join(rig.root, 'made.txt'))).toBe(false);
  const told = model.requests[1]!.messages.filter((m) => m.role === 'tool').map((m) => String(m.content)).join('\n');
  expect(told).toContain('Unknown tool: run_command');
  const tagged = rig.journal().filter((e) => e.task === 'w');
  expect(tagged.map((e) => e.t)).toEqual(['call']);
  expect(tagged[0]).toMatchObject({ name: 'run_command', outcome: 'error', task: 'w' });
  expect(rig.conv.confirm).toBeNull();
});

test('a write behind a name no write tool hides is still declined, journaled `confirm` by background with its task', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'config_set', args: { key: 'ui.verbs', value: '["Pondering"]', scope: 'session' } }], [{ text: 'could not' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, { ...spec('w', 'set a flag'), writes: 'deny' });
  await run();
  const tagged = rig.journal().filter((e) => e.task === 'w');
  expect(tagged.map((e) => e.t)).toEqual(['call-start', 'confirm', 'call']);
  expect(tagged[1]).toMatchObject({ answer: 'no', by: 'background', task: 'w' });
  expect(rig.conv.confirm).toBeNull();
});

test('a child\'s shell starts at its parent\'s directory, and its `cd` does not move the parent\'s', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'cd', args: { path: '../b' } }], [{ text: 'moved' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const a = path.join(rig.root, 'a');
  const b = path.join(rig.root, 'b');
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  rig.conv.shell.setCwd(a);
  const { child, run } = startFrom(rig, spec('d', 'go to b'));
  expect(child.shell.cwd()).toBe(a);
  await run();
  expect(child.shell.cwd()).toBe(b);
  expect(rig.conv.shell.cwd()).toBe(a);
});

const OTHER = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-other-')));
test('a child writes memory in its parent\'s project, whatever root its shell moves to', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'cd', args: { path: OTHER } }],
    [{ tool: 'memory', args: { action: 'add', text: 'Found by the background task.' } }],
    [{ text: 'saved' }],
  );
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  (rig.config.shell as { roots: string[] }).roots.push(OTHER);
  const { run } = startFrom(rig, spec('m', 'remember'));
  await run();
  const project = rig.conv.currentProject();
  expect(project).not.toBeNull();
  expect(project).not.toBe(OTHER);
  expect(rig.conv.memoryLists().project.map((f) => f.text)).toContain('Found by the background task.');
  const cdCall = rig.journal().find((e) => e.t === 'call' && e.task === 'm' && e.name === 'cd');
  expect(String(cdCall?.result)).toContain(OTHER);
});

test('a child\'s system prompt follows its own `cd` into a directory with its own AGENTS.md', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'cd', args: { path: 'proj' } }], [{ text: 'seen' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  fs.mkdirSync(path.join(rig.root, 'proj'));
  fs.writeFileSync(path.join(rig.root, 'proj', 'AGENTS.md'), 'BG RULE');
  fs.writeFileSync(path.join(rig.root, 'AGENTS.md'), 'CHAT RULE');
  rig.conv.shell.setCwd(rig.root); // the parent reads its root's instructions
  const { run } = startFrom(rig, spec('p', 'look at proj'));
  await run();
  const first = String(rig.messages(0)[0]!.content);
  const second = String(rig.messages(1)[0]!.content);
  expect(first).toContain('CHAT RULE'); // started where the parent's shell is
  expect(first).not.toContain('BG RULE');
  expect(second).toContain('BG RULE');
  expect(rig.conv.shell.cwd()).toBe(rig.root);
});

test('at the configured depth a child is refused at once, naming the number', () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { ai: { subagentDepth: 1 } });
  const { child } = startFrom(rig, spec('a', 'one'));
  const started = child.startChild(spec('b', 'two'), '');
  expect(started).toEqual({ refused: 'Background chaining depth exceeded (max 1) — finish this task; do not spawn further background tasks.' });
});

test('a child stopped at its twelve rounds returns `limit` with its last step', async () => {
  const model = new ScriptedModel();
  const zones = ['UTC', 'Europe/Moscow'];
  model.script(...Array.from({ length: 20 }, (_, i) => [{ tool: 'datetime', args: { zone: zones[i % 2] } }]));
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { child, run } = startFrom(rig, spec('L', 'loop'));
  const result = await run();
  expect(model.requests.length).toBe(12);
  expect(result.outcome).toBe('limit');
  expect(result.text).toBe('');
  expect(result.limit?.rounds).toBe(12);
  expect(result.limit?.lastStep).toContain('datetime');
  // The cap is the task's own key, and the model's history names that key.
  expect(result.limit?.key).toBe('taskRounds');
  expect(String(child.api.at(-1)?.content)).toContain('after 12 rounds, its limit for one turn (ai.taskRounds)');
  // A run stopped at its round limit sleeps like every other ended run.
  expect(child.closed).toBe(false);
  expect(child.idle).toBe(true);
});

const loop = (rounds: number) => Array.from({ length: rounds }, (_, i) => [{ tool: 'datetime', args: { zone: i % 2 ? 'Europe/Moscow' : 'UTC' } }]);

test('ai.taskRounds sets the round cap of a task', async () => {
  const model = new ScriptedModel();
  model.script(...loop(20));
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false, taskRounds: 3 } });
  const { run } = startFrom(rig, spec('L', 'loop'));
  const result = await run();
  expect(model.requests.length).toBe(3);
  expect(result.limit?.rounds).toBe(3);
  expect(result.limit?.key).toBe('taskRounds');
});

test('ai.taskRounds 0 is no round cap for a task: it does not fall back to ai.maxRounds', async () => {
  const model = new ScriptedModel();
  model.script(...loop(20), [{ text: 'done' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false, taskRounds: 0, maxRounds: 5 } });
  const { run } = startFrom(rig, spec('L', 'loop'));
  const result = await run();
  expect(model.requests.length).toBe(21);
  expect(result.outcome).not.toBe('limit');
});

test('a task whose ai.taskRounds is not a whole number runs the default twelve', async () => {
  for (const bad of [-1, 2.5, '3']) {
    const model = new ScriptedModel();
    model.script(...loop(20));
    const rig = conversationRig(model, { ai: { backgroundFollowUp: false, taskRounds: bad } });
    const { run } = startFrom(rig, spec('L', 'loop'));
    await run();
    expect(model.requests.length).toBe(12);
    closeRigs();
  }
});

test('a subagent keeps ai.maxRounds and ignores ai.taskRounds', async () => {
  const model = new ScriptedModel();
  model.script(...loop(20));
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false, taskRounds: 3, maxRounds: 5 } });
  const { run } = startFrom(rig, { kind: 'subagent', label: 'S', prompt: 'loop', by: 'person' });
  const result = await run();
  expect(model.requests.length).toBe(5);
  expect(result.limit?.key).toBe('maxRounds');
});

test('a write declined in a task started read-only tells the model so', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'config_set', args: { key: 'ui.verbs', value: '["Pondering"]', scope: 'session' } }], [{ text: 'could not' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, { ...spec('w', 'set a flag'), writes: 'deny' });
  await run();
  const told = model.requests[1]!.messages.filter((m) => m.role === 'tool').map((m) => String(m.content)).join('\n');
  expect(told).toContain(READ_ONLY_TASK_DECLINE);
  expect(told).toContain('this task is read-only');
  expect(told).toContain('writes: ask');
  expect(told).not.toContain('write: true');
  expect(told).not.toContain('must explicitly confirm');
});

const toolTexts = (model: ScriptedModel) => model.requests[1]!.messages.filter((m) => m.role === 'tool').map((m) => String(m.content)).join('\n');

test('the person\'s own no in a task started with `writes: \'ask\'` keeps the plain decline, not the read-only text', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'echo x > made.txt' } }], [{ text: 'declined' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, { ...spec('w', 'make a file'), writes: 'ask' });
  const done = run();
  await rig.until(() => rig.conv.offered() !== null);
  rig.conv.offered()!.owner.answerConfirm(false);
  await done;
  const told = toolTexts(model);
  expect(told).toContain('the user must explicitly confirm');
  expect(told).not.toContain('read-only');
  expect(told).not.toContain('nobody can confirm');
});

test('a `writes: \'ask\'` task in a host that cannot ask says nobody can confirm, not that it was started read-only', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'echo x > made.txt' } }], [{ text: 'could not' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false }, canAsk: false, policy: { kind: 'none' } });
  const { run } = startFrom(rig, { ...spec('w', 'make a file'), writes: 'ask' });
  await run();
  const told = toolTexts(model);
  expect(told).toContain('nobody can confirm a write here');
  expect(told).not.toContain('started read-only');
  expect(told).not.toContain('write: true');
});

test('`deliver` on a closed conversation lands nothing', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  rig.conv.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const rows = rig.conv.messages.length;
  const lines = rig.journal().length;
  rig.conv.close('park');
  rig.conv.deliver(resultItem('late finished:\nanswer'));
  await new Promise((r) => setTimeout(r, 450));
  expect(rig.conv.messages.length).toBe(rows);
  expect(rig.journal().length).toBe(lines);
});

test('a non-numeric ai.subagentDepth refuses at the default depth', () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { ai: { subagentDepth: 'deep' } });
  const { child } = startFrom(rig, spec('a', 'one'));
  const second = child.startChild(spec('b', 'two'), '');
  if ('refused' in second) throw new Error('a second level starts at the default depth');
  children.push(second.child);
  const third = second.child.startChild(spec('c', 'three'), '');
  expect(third).toEqual({ refused: 'Background chaining depth exceeded (max 2) — finish this task; do not spawn further background tasks.' });
});

test('a second run sends nothing and fails with a reason', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'done' }], [{ text: 'again' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('o', 'once'));
  expect((await run()).text).toBe('done');
  expect(await run()).toEqual({ outcome: 'failed', text: '', error: 'already run' });
  expect(model.requests.length).toBe(1);
});

test('a child stopped by the token budget carries `by: tokens`', async () => {
  const model = new ScriptedModel();
  model.usage = { prompt_tokens: 600, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 0 } };
  model.script(...Array.from({ length: 4 }, () => [{ tool: 'datetime', args: {} }]), [{ text: 'never' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false, maxTurnTokens: 1000 } });
  const { run } = startFrom(rig, spec('T', 'spend'));
  const result = await run();
  expect(model.requests).toHaveLength(2);
  expect(result.outcome).toBe('limit');
  expect(result.limit?.by).toBe('tokens');
});
