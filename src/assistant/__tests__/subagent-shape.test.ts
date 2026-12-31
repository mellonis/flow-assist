// What a `subagent` conversation's turn is handed (the kind's row of `turnShape`) and the
// two rules the kind adds at the conversation: which root a child's result walks to, and
// whose flag a child's memory note spends.
import { expect, test } from 'bun:test';
import { Conversation, workHome } from '../conversation.ts';
import { SUBAGENT_WITHHELD, subagentPrompt, turnShape } from '../conversation-turn.ts';
import { memoryRecordNotes } from '../memory-trust.ts';
import { languageDirective, summaryBlock } from '../system-prompt.ts';
import { asConversationWork } from '../../runtime/background-work.ts';
import { fakeDeps } from './conversation-deps.ts';

function answering(text: string) {
  const seen: Record<string, any>[] = [];
  const chatLLM = (async (wire: unknown[], o: Record<string, any>) => {
    seen.push({ ...o, wire });
    o.onLiveCommit?.(text, true);
    return { content: text, transcript: [{ role: 'assistant', content: text }], toolRuns: [] };
  }) as never;
  return { seen, chatLLM };
}

const subagentOf = (deps: ReturnType<typeof fakeDeps>) => new Conversation(deps, { kind: 'subagent', policy: { kind: 'always-no' } });

test('the subagent row: worker-shaped prompt, a boundary and recall, no screens, no ask_user, no images, no round cap of its own', () => {
  const row = turnShape('subagent');
  expect(row).toEqual({ system: 'subagent', screen: false, boundary: true, recall: true, askUser: false, askParent: true, answerChild: true, images: false, withholdTools: SUBAGENT_WITHHELD });
  expect(row).not.toHaveProperty('maxRounds');
  expect(SUBAGENT_WITHHELD).toEqual(['remind', 'ask_user', 'set_outcome', 'peer']);
  expect(subagentPrompt()).toContain('Where the task leaves something open, make a reasonable assumption, carry on, and name each assumption in your result.');
});

test('a subagent turn: the framed task, the language directive, no tail, the boundary, recall, nothing to ask, `remind` withheld, a y/n that says no', async () => {
  const m = answering('Done.');
  const c = subagentOf(fakeDeps({ chatLLM: m.chatLLM, screen: () => [{ label: 'board', text: 'ON SCREEN' }] as never }));
  c.label = 'probe';
  expect(await c.send('do it')).toBe(true);
  const o = m.seen[0]!;
  const first = o.wire[0] as { role: string; content: string };
  expect(first.role).toBe('system');
  expect(first.content.startsWith(subagentPrompt())).toBe(true);
  // The task is the turn's own message, never the system prompt.
  expect(first.content).not.toContain('do it');
  const said = o.wire[1] as { role: string; content: string };
  expect(said).toMatchObject({ role: 'user', content: 'do it' });
  expect(first.content).toContain(languageDirective());
  expect(o.systemPrompt()).toBe(first.content);
  expect(o).not.toHaveProperty('maxRounds');
  expect(o.requestTail).toBeUndefined();
  expect(typeof o.beforeRequest).toBe('function');
  expect(o.toolCtx.recall).toBeDefined();
  expect(o.toolCtx.askUser).toBeUndefined();
  expect(o.withholdTools).toEqual(['remind', 'ask_user', 'set_outcome', 'peer']);
  expect(await o.confirmWrite('run_command', {}, '')).toBe(false);
});

test('two subagents with different tasks send the same system prompt byte for byte: the task is the message, not the prompt', async () => {
  const m = answering('Done.');
  const deps = fakeDeps({ chatLLM: m.chatLLM });
  const a = subagentOf(deps);
  const b = subagentOf(deps);
  await a.send('first task');
  await b.send('second task');
  const [one, two] = m.seen;
  expect(one!.systemPrompt()).toBe(two!.systemPrompt());
  expect(one!.systemPrompt()).not.toContain('first task');
  expect(two!.systemPrompt()).not.toContain('second task');
  // Each task is the conversation's own message.
  expect((one!.wire.at(-1) as { content: string }).content).toBe('first task');
  expect((two!.wire.at(-1) as { content: string }).content).toBe('second task');
});

test('a subagent\'s own summary rides every round\'s system prompt, the handed one included, and a later one replaces it', async () => {
  const m = answering('Done.');
  const c = subagentOf(fakeDeps({ chatLLM: m.chatLLM }));
  c.summary = 'HANDED-SUMMARY';
  await c.send('go on');
  const o = m.seen[0]!;
  expect(o.systemPrompt()).toContain(summaryBlock('HANDED-SUMMARY'));
  // An automatic compaction between two rounds replaces it; the next round reads it fresh.
  c.summary = 'FOLDED-SUMMARY';
  const next = o.systemPrompt() as string;
  expect(next).toContain(summaryBlock('FOLDED-SUMMARY'));
  expect(next).not.toContain('HANDED-SUMMARY');
});

test('a subagent turn carries no images', async () => {
  const m = answering('Done.');
  const c = subagentOf(fakeDeps({ chatLLM: m.chatLLM }));
  c.images.set(1, { n: 1, name: 'a.png', path: '/nowhere/a.png', sha256: 'x', mime: 'image/png', bytes: 1 });
  await c.send('look at [Image #1]');
  expect(c.api[0]).not.toHaveProperty('images');
  expect(JSON.stringify(m.seen[0]!.wire)).not.toContain('"images"');
});

test('work in a subagent walks to the session through any depth of children', () => {
  const deps = fakeDeps();
  const session = new Conversation(deps);
  const sub = subagentOf(deps);
  const task = new Conversation(deps, { kind: 'task', policy: { kind: 'always-no' } });
  sub.parent = session;
  task.parent = sub;
  expect(asConversationWork(task, () => workHome())).toBe(session);
  expect(asConversationWork(sub, () => workHome())).toBe(session);
  expect(asConversationWork(session, () => workHome())).toBe(session);
});

test('a child says nothing of a missing memory record and spends nobody\'s once-only flag; the session still says it', () => {
  const said = { memoryMissing: false, configAsking: new Map<string, Conversation>() };
  const deps = fakeDeps({ said });
  const session = new Conversation(deps);
  const child = subagentOf(deps);
  child.parent = session;
  expect(memoryRecordNotes('later').length).toBeGreaterThan(0);
  child.memoryBlock();
  expect(said.memoryMissing).toBe(false);
  expect(child.messages).toEqual([]);
  session.memoryBlock();
  expect(said.memoryMissing).toBe(true);
  expect(session.messages.some((m) => m.role === 'note')).toBe(true);
});

test('a run a child\'s tool starts through ctx.chatLLM is offered what the child was not: no `remind` for a subagent, no `ask_user` for either', async () => {
  const seen: Record<string, any>[] = [];
  const chatLLM = (async (_wire: unknown[], o: Record<string, any> = {}) => {
    seen.push({ ...o });
    return { content: 'x', transcript: [{ role: 'assistant', content: 'x' }], toolRuns: [] };
  }) as never;
  const session = new Conversation(fakeDeps({ chatLLM }));
  for (const kind of ['subagent', 'task'] as const) {
    seen.length = 0;
    const started = session.startChild({ kind, label: kind, prompt: 'do it', by: 'person' }, 'journal-id');
    if ('refused' in started) throw new Error(started.refused);
    await started.child.send('do it');
    await seen[0]!.toolCtx.chatLLM([{ role: 'user', content: 'nested' }], {});
    expect(seen).toHaveLength(2);
    // A nested run is never offered `ask_parent` or `answer_child` either.
    const expected = kind === 'subagent' ? ['remind', 'ask_user', 'set_outcome', 'peer', 'ask_parent', 'answer_child'] : ['ask_user', 'answer_child', 'set_outcome', 'peer', 'ask_parent'];
    expect(seen[1]!.withholdTools).toEqual(expected);
    // The caller's own list is kept, once.
    await seen[0]!.toolCtx.chatLLM([{ role: 'user', content: 'nested' }], { withholdTools: ['x', 'remind'] });
    expect(seen[2]!.withholdTools).toEqual(kind === 'subagent' ? ['remind', 'ask_user', 'set_outcome', 'peer', 'ask_parent', 'answer_child', 'x'] : ['ask_user', 'answer_child', 'set_outcome', 'peer', 'ask_parent', 'x', 'remind']);
  }
});

test('a run a session\'s or a one-shot\'s tool starts is offered neither ask_parent, answer_child nor set_outcome', async () => {
  const seen: Record<string, any>[] = [];
  const chatLLM = (async (_wire: unknown[], o: Record<string, any> = {}) => {
    seen.push({ ...o });
    return { content: 'x', transcript: [{ role: 'assistant', content: 'x' }], toolRuns: [] };
  }) as never;
  for (const kind of ['session', 'oneshot'] as const) {
    seen.length = 0;
    const c = new Conversation(fakeDeps({ chatLLM }), kind === 'oneshot' ? { kind, policy: { kind: 'none' } } : { kind });
    await c.send('go');
    await seen[0]!.toolCtx.chatLLM([{ role: 'user', content: 'nested' }], {});
    // The exact list: the next tool withheld from a nested run has to be deliberate.
    expect(seen[1]!.withholdTools).toEqual(['ask_parent', 'answer_child', 'set_outcome']);
  }
});
