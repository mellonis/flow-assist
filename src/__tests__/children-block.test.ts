// The children block in the prompt: one line per live child — `label · kind · state ·
// node`, an idle child read as `sleeping` — a label that carries a newline flattened to
// one line, and no block at all with no live child.
import { afterEach, expect, test } from 'bun:test';
import { childrenBlock } from '../assistant/system-prompt.ts';
import { systemPromptOf } from '../assistant/conversation-turn.ts';
import type { Conversation } from '../assistant/conversation.ts';
import type { ChildSpec } from '../assistant/conversation-types.ts';
import { ScriptedModel, type RecordedRequest } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const children: Conversation[] = [];
afterEach(() => { globalThis.fetch = realFetch; for (const c of children.splice(0)) c.close('exit'); closeRigs(); });

const system = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const subScript = (model: ScriptedModel, task: string) => model.when((req) => JSON.stringify(req.messages).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true);
const taskScript = (model: ScriptedModel, task: string) => model.when((req) => JSON.stringify(req.messages).includes(`Task: ${task}`) && (req as { stream?: boolean }).stream === true);
const rigOf = (model: ScriptedModel) => conversationRig(model, { ai: { backgroundFollowUp: false } });

// A child of `rig.conv` whose run is begun, not awaited — as a tool call starts one.
function begin(rig: Rig, s: ChildSpec) {
  const id = rig.conv.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const started = rig.conv.startChild(s, id);
  if ('refused' in started) throw new Error(`refused: ${started.refused}`);
  children.push(started.child);
  return { child: started.child, done: started.run() };
}

const HEAD = '## Your live children (label · kind · state · node)';

test('one line per live child — label · kind · state · node, an idle child read as sleeping', async () => {
  const model = new ScriptedModel();
  taskScript(model, 'review the diff').script([{ hold: true }], [{ text: 'reviewed' }]);
  subScript(model, 'run the tests').script([{ text: 'tests pass' }]);
  const rig = rigOf(model);
  const review = begin(rig, { kind: 'task', label: 'review', prompt: 'review the diff', by: 'model' });
  const tests = begin(rig, { kind: 'subagent', label: 'tests', prompt: 'run the tests', by: 'person' });
  await rig.until(() => review.child.busy && tests.child.idle);
  expect(childrenBlock(rig.conv).split('\n')).toEqual([
    HEAD,
    `review · task · working · ${review.child.key}`,
    `tests · subagent · sleeping · ${tests.child.key}`,
  ]);
  review.child.stopSubtree('');
  await review.done;
  await tests.done;
});

test('a label with a newline renders one line — a hostile label never plants a second line', async () => {
  const model = new ScriptedModel();
  subScript(model, 'hostile').script([{ text: 'ok' }]);
  subScript(model, 'nely').script([{ text: 'ok' }]);
  const rig = rigOf(model);
  const kid = begin(rig, { kind: 'subagent', label: 'a\nb · c', prompt: 'hostile', by: 'person' });
  const nel = begin(rig, { kind: 'subagent', label: 'a\u0085b', prompt: 'nely', by: 'person' });
  await rig.until(() => kid.child.idle && nel.child.idle);
  expect(childrenBlock(rig.conv).split('\n')).toEqual([
    HEAD,
    `a b · c · subagent · sleeping · ${kid.child.key}`,
    // NEL (U+0085) draws as a line break on some terminals: it flattens too.
    `a b · subagent · sleeping · ${nel.child.key}`,
  ]);
  await kid.done;
  await nel.done;
});

test('no live child renders no block at all', () => {
  const model = new ScriptedModel();
  const rig = rigOf(model);
  expect(childrenBlock(rig.conv)).toBe('');
  expect(systemPromptOf(rig.conv) ?? '').not.toContain('Live children');
});

test('the block is in the prompt the model reads', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  taskScript(model, 'review the diff').script([{ hold: true }], [{ text: 'reviewed' }]);
  const rig = rigOf(model);
  const review = begin(rig, { kind: 'task', label: 'review', prompt: 'review the diff', by: 'model' });
  await rig.until(() => review.child.busy);
  const line = `review · task · working · ${review.child.key}`;
  expect(systemPromptOf(rig.conv) ?? '').toContain(line);
  await rig.conv.send('hello');
  const req = model.requests.find((r) => r.messages.some((m) => m.role === 'user' && String(m.content) === 'hello'));
  expect(system(req!)).toContain(line);
  review.child.stopSubtree('');
  await review.done;
});
