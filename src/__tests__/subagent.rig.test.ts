// A subagent is a child conversation of its own kind (ask-children-spec.md (a conversation starts a
// child)): read-only, the config's limits, its own summary kept through a compaction, its
// calls in a file of its own, its start and end in the journal of the session that started it.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { scheduleChild } from '../assistant/child-schedule.ts';
import type { Conversation } from '../assistant/conversation.ts';
import type { ChildSpec } from '../assistant/conversation-types.ts';
import { READ_ONLY_TASK_DECLINE } from '../assistant/confirm-policy.ts';
import { exportMarkdown } from '../assistant/journal.ts';
import { addFact } from '../assistant/memory-store.ts';
import { memoryTrustPath } from '../assistant/memory-trust.ts';
import { workspaceFor } from '../assistant/workspace.ts';
import { ScriptedModel, handoff, type RecordedRequest } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const children: Conversation[] = [];
afterEach(() => { globalThis.fetch = realFetch; for (const c of children.splice(0)) c.close('exit'); closeRigs(); });

const system = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
// The requests of a subagent whose task is `task`, apart from the rest.
const subScript = (model: ScriptedModel, task: string) => model.when((req) => JSON.stringify(req.messages).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true);
const spec = (label: string, prompt: string, over: Partial<ChildSpec> = {}): ChildSpec => ({ kind: 'subagent', label, prompt, by: 'person', ...over });
const bgRows = (c: Conversation): string[] => c.rows().filter((m) => m.role === 'bg').map((m) => String(m.content));
// Alternating arguments: identical calls would trip the tool-call repeat guard
// (tool-repeat.ts) at 3, and these tests are about round caps.
const zones = ['UTC', 'Europe/Moscow'];
const rounds = (n: number) => Array.from({ length: n }, (_, i) => [{ tool: 'datetime', args: { zone: zones[i % 2] } }]);

// A subagent of the rig's conversation, started as a slash command does: from the journal
// id of the conversation's own session, made if it has none.
function startFrom(rig: Rig, s: ChildSpec, from: Conversation = rig.conv) {
  const id = from.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const started = from.startChild(s, id);
  if ('refused' in started) throw new Error(`refused: ${started.refused}`);
  children.push(started.child);
  return { ...started, id };
}
// The same child, scheduled through the host's slots with no delay: the toast, the log,
// the slot.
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
const settled = (rig: Rig) => rig.until(() => rig.registry.children.backgroundCount() === 0, 5_000);

test('a subagent runs past twelve rounds: thirteen calls and an answer', async () => {
  const model = new ScriptedModel();
  model.script(...rounds(13), [{ text: 'all thirteen' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('long', 'keep going'));
  expect(await run()).toMatchObject({ outcome: 'answer', text: 'all thirteen' });
  expect(model.requests).toHaveLength(14);
});

test('a subagent stops at the config\'s round limit, not at twelve', async () => {
  const model = new ScriptedModel();
  model.script(...rounds(30));
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false, maxRounds: 15 } });
  const { run } = startFrom(rig, spec('capped', 'loop'));
  const r = await run();
  expect(r).toMatchObject({ outcome: 'limit', limit: { rounds: 15, lastStep: 'datetime {"zone":"UTC"}' } });
  expect(model.requests).toHaveLength(15);
});

test('a subagent\'s request carries the framed task, the memory block and the language directive, and no screen tail', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'noted' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  addFact(workspaceFor(rig.config, null, 'global'), { text: 'SUBAGENT-FACT the person indents with tabs' });
  const { run } = startFrom(rig, spec('mem', 'check the style'));
  await run();
  const sys = system(model.requests[0]!);
  // The system prompt holds the standing rules, never the task: its bytes stay the same
  // from one run of the agent to the next.
  expect(sys).not.toContain('check the style');
  expect(sys).toContain('SUBAGENT-FACT');
  expect(sys).toContain('Always respond in');
  expect(sys).not.toContain('## Screens');
  // The task is the conversation's first message, and it is the only message.
  expect(rig.sent(0)).toEqual([{ role: 'user', content: "The person's task: check the style" }]);
});

test('a model\'s subagent declines a write, journaled `confirm` by background, in its own file', async () => {
  const model = new ScriptedModel();
  // A deny child is offered no write tools: its run_command call is answered `Unknown
  // tool` and never starts. The decline itself is pinned through a write outside the
  // hidden set (`config_set`), which its always-no policy declines.
  model.script(
    [{ tool: 'run_command', args: { command: 'echo x > made.txt' } }],
    [{ tool: 'config_set', args: { key: 'ui.verbs', value: '["Pondering"]', scope: 'session' } }],
    [{ text: 'could not' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('w', 'make a file', { by: 'model', writes: 'deny' }));
  await run();
  expect(fs.existsSync(path.join(rig.root, 'made.txt'))).toBe(false);
  const of = (name: string) => rig.subJournal('w').filter((e) => (['call-start', 'confirm', 'call'] as string[]).includes(e.t) && (e as { name?: string }).name === name);
  // The hidden tool never starts: one `call` of outcome error, no confirm for it.
  expect(of('run_command').map((e) => e.t)).toEqual(['call']);
  expect(of('run_command')[0]).toMatchObject({ outcome: 'error' });
  // The un-hidden write is declined by `always-no`, journaled as before.
  expect(of('config_set').map((e) => e.t)).toEqual(['call-start', 'confirm', 'call']);
  expect(of('config_set')[1]).toMatchObject({ answer: 'no', by: 'background' });
  expect(of('config_set')[1]!.subagent).toBeUndefined(); // in its own file the line carries no tag
  expect(String((of('config_set')[2] as { result?: string }).result)).toContain(READ_ONLY_TASK_DECLINE);
  expect(rig.journal().filter((e) => ['call-start', 'confirm', 'call'].includes(e.t))).toEqual([]);
  expect(rig.journal().filter((e) => e.task)).toEqual([]);
  expect(rig.conv.confirm).toBeNull();
});

test('its result lands in the session that started it, though another is on screen', async () => {
  const model = new ScriptedModel();
  const task = subScript(model, 'find it');
  task.script([{ hold: true }, { text: 'found it' }]);
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  const first = rig.conv;
  rig.registry.show(first);
  const child = scheduled(rig, spec('find', 'find it'));
  await rig.until(() => task.held);
  await rig.until(() => first.sessionId !== '');
  first.title = 'the first';
  const second = rig.fresh();
  rig.registry.show(second);
  task.release();
  await rig.until(() => bgRows(first).length === 1);
  await settled(rig);
  expect(child.idle).toBe(true);
  expect(bgRows(first)).toEqual(['find finished:\nfound it']);
  expect(bgRows(second)).toEqual([]);
  expect(rig.toasts).toContain('⏳ find done — in «the first»');
});

test('a task a subagent starts reports to the subagent, whose answer then reaches the session', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'one');
  sub.script([{ tool: 'subagent', args: { task: 'two', label: 'g' } }], [{ hold: true }, { text: 's done' }]);
  model.when((req) => JSON.stringify(req.messages).includes('Task: two')).script([{ text: 'g done' }]);
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  const first = rig.conv;
  rig.registry.show(first);
  const s = scheduled(rig, spec('s', 'one'));
  // The task's result is in the subagent while it still runs; the session has nothing.
  await rig.until(() => sub.held && s.inbox.length === 1, 5_000);
  expect(bgRows(first)).toEqual([]);
  sub.release();
  await rig.until(() => bgRows(first).length === 1, 5_000);
  await settled(rig);
  expect(bgRows(first)).toEqual(['s finished:\ns done']);
  // The subagent stays, idle, after its answer; the result waits in it as rows.
  expect(bgRows(s)).toEqual(['g finished:\ng done']);
  expect(first.children.size).toBe(1);
  expect(s.idle).toBe(true);
});

test('a long run that compacts sends its summary with the next round', async () => {
  const model = new ScriptedModel();
  // The compaction request is not a stream: it goes to the main script.
  model.script([{ text: handoff(`FOLDED-GOAL ${'f'.repeat(1500)}`) }]);
  const sub = subScript(model, 'work long');
  sub.usage = { prompt_tokens: 19_000, completion_tokens: 10 };
  sub.script([{ tool: 'datetime', args: {} }], [{ text: 'resumed' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false, contextWindow: 20_000 } });
  const { child, run } = startFrom(rig, spec('long', 'work long', { summary: 'HANDED-OVER-SUMMARY' }));
  expect(await run()).toMatchObject({ outcome: 'answer', text: 'resumed' });
  expect(sub.requests).toHaveLength(2);
  // The summary handed over rides the first round...
  expect(system(sub.requests[0]!)).toContain('HANDED-OVER-SUMMARY');
  // ...and the compaction's own replaces it for the next.
  expect(system(sub.requests[1]!)).toContain('FOLDED-GOAL');
  expect(system(sub.requests[1]!)).not.toContain('HANDED-OVER-SUMMARY');
  expect(child.summary).toContain('FOLDED-GOAL');
});

test('a child with the memory record missing spends the host\'s once-only note nowhere; the session still says it', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'child done' }], [{ text: 'session answer' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  fs.rmSync(memoryTrustPath(), { force: true });
  const { run } = startFrom(rig, spec('quiet', 'say nothing of the record'));
  await run();
  expect(rig.deps.said?.memoryMissing).toBe(false);
  expect(rig.conv.messages.filter((m) => m.role === 'note')).toEqual([]);
  await rig.conv.send('hi');
  expect(rig.conv.messages.some((m) => m.role === 'note' && String(m.content).includes('is missing'))).toBe(true);
});

test('its start and its answers are in the journal of the session that started it, and /export draws them', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'fine' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('j', 'do it', { by: 'model' }));
  await run();
  const lines = rig.journal().filter((e) => e.t === 'subagent');
  expect(lines).toMatchObject([
    { t: 'subagent', label: 'j', by: 'model', event: 'start', subagent: 'j' },
    { t: 'subagent', label: 'j', by: 'model', event: 'answered', outcome: 'answer', subagent: 'j' },
  ]);
  const md = exportMarkdown(rig.journal(), { title: 't', id: rig.conv.sessionId });
  expect(md).toContain('*Subagent «j» started (by the model)');
  expect(md).toContain('*Subagent «j» answered*');
});

test('/export draws a subagent\'s calls under its label, folded where it started, from its own file', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }], [{ text: 'noon' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('clock', 'what time', { by: 'model' }));
  await run();
  // The calls are in the subagent's file; the session's journal holds only its start and answers.
  const files = new Map(rig.subJournals().map((j) => [j.id, j.events]));
  expect(exportMarkdown(rig.journal(), { title: 't', id: rig.conv.sessionId })).not.toContain('datetime');
  const md = exportMarkdown(rig.journal(), { title: 't', id: rig.conv.sessionId, child: (id) => files.get(id) ?? null });
  // A subagent that has not ended says so in its fold, whatever it answered (journal.test).
  const block = md.slice(md.indexOf('<summary>clock · did not finish</summary>'));
  expect(md.indexOf('<summary>clock · did not finish</summary>')).toBeGreaterThan(md.indexOf('*Subagent «clock» started'));
  expect(block).toContain('<summary>datetime · ok</summary>');
  expect(block.indexOf('noon')).toBeGreaterThan(block.indexOf('datetime · ok'));
});

test('an exit close writes the end line of a subagent still running, and no task-end', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'wait');
  sub.script([{ hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('x', 'wait'));
  const running = run();
  await rig.until(() => sub.held);
  rig.registry.closeAll('exit');
  sub.release();
  expect(await running).toMatchObject({ stoppedWithParent: true });
  const ends = rig.journal().filter((e) => e.t === 'subagent' && e.event === 'end');
  expect(ends).toMatchObject([{ label: 'x', outcome: 'stopped', stoppedBy: 'exit' }]);
  expect(rig.journal().filter((e) => e.t === 'task-end')).toEqual([]);
});

test('an exit close stops a subagent\'s turn: it asks the model nothing more', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'wait');
  sub.script([{ hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { child, run } = startFrom(rig, spec('x', 'wait'));
  const running = run();
  await rig.until(() => sub.held);
  child.close('exit');
  sub.release();
  await running;
  expect(child.lastEnd?.outcome).toBe('stopped');
  expect(child.content).toBe('');
});

test('a child keeps the children it started while it sleeps; the park that ends it hands them up', async () => {
  const model = new ScriptedModel();
  subScript(model, 'one').script([{ tool: 'subagent', args: { task: 'two', label: 'g', in: '3 minutes' } }], [{ text: 's done' }]);
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  const first = rig.conv;
  rig.registry.show(first);
  const s = scheduled(rig, spec('s', 'one', { by: 'model' }));
  await rig.until(() => s.idle && s.children.size === 1, 5_000);
  const [g] = [...s.children];
  expect(g!.label).toBe('g');
  expect(g!.parent).toBe(s);
  expect(s.childTimers.has(g!)).toBe(true);
  // The park that truly ends it hands the children still live to its parent.
  s.close('park');
  expect(g!.parent).toBe(first);
  expect(first.children.has(g!)).toBe(true);
  expect(first.childTimers.has(g!)).toBe(true);
});

test('the result carries how long the child ran and what it cost', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'cost');
  sub.usage = { prompt_tokens: 120, completion_tokens: 30 };
  sub.script([{ text: 'done' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('c', 'cost'));
  const r = await run();
  expect(r.tokens).toBe(150);
  expect(typeof r.ms).toBe('number');
});

test('the settings-file guard never runs in a subagent: nothing is parked, nothing checked', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }], [{ text: 'done' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  let checked = 0;
  (rig.services as unknown as Record<string, unknown>).configChanges = {
    check: () => { checked++; return [{ path: '/x/config.json', file: 'config.json', hash: 'h', lines: ['ai.model'] }]; },
    apply: () => ({ applied: [], restart: [] }), decline: () => null,
  };
  const { child, run } = startFrom(rig, spec('g', 'noon'));
  expect(await run()).toMatchObject({ outcome: 'answer' });
  expect(child.confirm).toBeNull();
  expect(child.configAsk).toBeNull();
  expect(checked).toBe(0);
});

// ── stopping one, and remembering the ended
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A session whose follow-up turn is on and which the chat shows: a stopped child's row must
// still start no turn in it.
const attachedRig = (model: ScriptedModel, ai: Record<string, unknown> = {}, extra?: Record<string, unknown>) =>
  conversationRig(model, { inbox: true, ai: { backgroundFollowUp: true, ...ai }, ...(extra ? { extra } : {}) });

test('a subagent stopped mid-turn delivers `stopped:` and the text it had; no follow-up turn starts, and one toast says so', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'write it');
  sub.script([{ text: 'half an answer' }, { hold: true }, { text: 'never' }]);
  const rig = attachedRig(model);
  const first = rig.conv;
  rig.registry.show(first);
  const child = scheduled(rig, spec('w', 'write it'));
  await rig.until(() => sub.held);
  expect(child.stopSubtree('')).toBe(true);
  await rig.until(() => bgRows(first).length === 1);
  await settled(rig);
  await wait(60);
  expect(bgRows(first)).toEqual(['w stopped:\nhalf an answer']);
  expect(rig.toasts).toEqual(['■ w stopped']);
  expect(rig.log).toContain('[bg] w stopped');
  // Only the subagent's own request went out: the row started no turn in the session.
  expect(model.requests).toHaveLength(1);
  expect(first.busy).toBe(false);
  expect(rig.journal().filter((e) => e.t === 'subagent' && e.event === 'end')).toMatchObject([{ label: 'w', outcome: 'stopped' }]);
});

test('a subagent stopped before it spoke delivers `nothing said yet`', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'think');
  sub.script([{ hold: true }, { text: 'never' }]);
  const rig = attachedRig(model);
  const first = rig.conv;
  const child = scheduled(rig, spec('t', 'think'));
  await rig.until(() => sub.held);
  child.stopSubtree('^c');
  await rig.until(() => bgRows(first).length === 1);
  await settled(rig);
  expect(bgRows(first)).toEqual(['t stopped:\nnothing said yet']);
  expect(child.lastEnd).toMatchObject({ outcome: 'stopped', stoppedBy: '^c' });
});

test('a second stop is a no-op on the sleeping child: one row, one toast', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'again');
  sub.script([{ hold: true }, { text: 'never' }]);
  const rig = attachedRig(model);
  const first = rig.conv;
  const child = scheduled(rig, spec('a', 'again'));
  await rig.until(() => sub.held);
  expect(child.stopSubtree('')).toBe(true);
  expect(child.stopSubtree('')).toBe(true);
  await rig.until(() => bgRows(first).length === 1);
  await settled(rig);
  expect(child.stopSubtree('')).toBe(true);
  await wait(30);
  expect(bgRows(first)).toHaveLength(1);
  expect(rig.toasts).toEqual(['■ a stopped']);
  expect(child.closed).toBe(false);
});

test('stopped while delayed: no request is sent, the arm count and the timer are released, the row is delivered', async () => {
  const model = new ScriptedModel();
  const rig = attachedRig(model);
  const first = rig.conv;
  const child = scheduled(rig, spec('d', 'later'), first, 180_000);
  expect(rig.registry.children.backgroundCount()).toBe(1);
  expect(first.childTimers.size).toBe(1);
  expect(child.stopSubtree('')).toBe(true);
  await rig.until(() => bgRows(first).length === 1);
  await settled(rig);
  expect(rig.registry.children.backgroundCount()).toBe(0);
  expect(first.childTimers.size).toBe(0);
  // The run sends nothing and the child sleeps with the count of a started one.
  expect(first.children.size).toBe(1);
  expect(first.runningChildren()).toMatchObject([{ label: 'd', status: 'idle' }]);
  expect(model.requests).toHaveLength(0);
  expect(bgRows(first)).toEqual(['d stopped:\nnothing said yet']);
  expect(rig.toasts).toEqual(['■ d stopped']);
});

test('stopped while queued for a slot: it leaves the queue at once, sends nothing, and the one running goes on', async () => {
  const model = new ScriptedModel();
  const one = subScript(model, 'one');
  one.script([{ hold: true }, { text: 'one done' }]);
  const two = subScript(model, 'two');
  two.script([{ text: 'never sent' }]);
  const rig = attachedRig(model, { backgroundFollowUp: false }, { sessions: { maxRunning: 2 } });
  const first = rig.conv;
  scheduled(rig, spec('a', 'one'));
  const b = scheduled(rig, spec('b', 'two'));
  await rig.until(() => one.held && rig.registry.children.backgroundCount() === 2);
  expect(rig.registry.children.running()).toBe(1);
  expect(b.stopSubtree('')).toBe(true);
  // Its place in the queue is given up now, not when a slot frees.
  expect(rig.registry.children.backgroundCount()).toBe(1);
  await rig.until(() => bgRows(first).length === 1);
  expect(bgRows(first)).toEqual(['b stopped:\nnothing said yet']);
  one.release();
  await rig.until(() => bgRows(first).length === 2);
  await settled(rig);
  expect(two.requests).toHaveLength(0);
  expect(bgRows(first)[1]).toBe('a finished:\none done');
});

test('stopping a subagent pauses the task it started: each reports once and both sleep', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'parent job');
  sub.script([{ tool: 'subagent', args: { task: 'child job', label: 'g' } }], [{ hold: true }, { text: 'never' }]);
  const g = model.when((req) => JSON.stringify(req.messages).includes('Task: child job'));
  g.script([{ hold: true }, { text: 'g done' }]);
  const rig = attachedRig(model);
  const first = rig.conv;
  const s = scheduled(rig, spec('s', 'parent job'));
  await rig.until(() => g.held && sub.held);
  const [grandchild] = [...s.children];
  expect(grandchild!.label).toBe('g');
  expect(s.stopSubtree('')).toBe(true);
  expect(grandchild!.closeReason).toBeNull();
  expect(s.children.size).toBe(1);
  await rig.until(() => bgRows(first).length === 1);
  await rig.until(() => bgRows(s).length === 1);
  await settled(rig);
  g.release();
  await wait(60);
  // Each paused run reports once: the grandchild's `stopped:` settles in the parent that
  // holds it, the subagent's in the session.
  expect(bgRows(s)).toEqual(['g stopped:\nnothing said yet']);
  expect(bgRows(first)).toEqual(['s stopped:\nnothing said yet']);
  expect([...rig.toasts].sort()).toEqual(['■ g stopped', '■ s stopped']);
  expect(rig.log).toContain('[bg] g stopped');
  expect(g.requests).toHaveLength(1);
});

// ── what the journal says about a stop
const endsOf = (rig: Rig, t: 'subagent' | 'task-end') => rig.journal().filter((e) => e.t === t && (t === 'task-end' || e.event === 'end'));

test('a subagent the person stops says so in its end line, and /export reads "by you"', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'by hand');
  sub.script([{ hold: true }, { text: 'never' }]);
  const rig = attachedRig(model, { backgroundFollowUp: false });
  const child = scheduled(rig, spec('h', 'by hand'));
  await rig.until(() => sub.held);
  child.stopSubtree('');
  await settled(rig);
  expect(endsOf(rig, 'subagent')).toMatchObject([{ label: 'h', outcome: 'stopped', stoppedBy: 'person' }]);
  expect(exportMarkdown(rig.journal(), { title: 't', id: rig.conv.sessionId })).toContain('*Subagent «h» paused (by you)*');
});

test('a task the person stops writes its task-end line by the person; the one that finishes writes none', async () => {
  const model = new ScriptedModel();
  const t = model.when((req) => JSON.stringify(req.messages).includes('Task: slow job'));
  t.script([{ hold: true }, { text: 'never' }]);
  const rig = attachedRig(model, { backgroundFollowUp: false });
  const task = scheduled(rig, { kind: 'task', label: 'tk', prompt: 'slow job', by: 'model' });
  await rig.until(() => t.held);
  task.stopSubtree('');
  await settled(rig);
  expect(endsOf(rig, 'task-end')).toMatchObject([{ task: 'tk', outcome: 'stopped', by: 'person' }]);
  expect(exportMarkdown(rig.journal(), { title: 't', id: rig.conv.sessionId })).toContain('*tk paused (by you)*');
});

test('the children closed because their parent was stopped write the person too, not a clear', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'parent job');
  sub.script([{ tool: 'subagent', args: { task: 'child job', label: 'g' } }], [{ hold: true }, { text: 'never' }]);
  const g = model.when((req) => JSON.stringify(req.messages).includes('Task: child job'));
  g.script([{ hold: true }, { text: 'g done' }]);
  const rig = attachedRig(model, { backgroundFollowUp: false });
  const s = scheduled(rig, spec('s', 'parent job'));
  await rig.until(() => g.held && sub.held);
  s.stopSubtree('');
  await settled(rig);
  g.release();
  // The grandchild task's line is in the file of the subagent that started it.
  expect(endsOf(rig, 'task-end')).toEqual([]);
  expect(rig.subJournal('s').filter((e) => e.t === 'task-end')).toMatchObject([{ task: 'g', outcome: 'stopped', by: 'person' }]);
  expect(endsOf(rig, 'subagent')).toMatchObject([{ label: 's', outcome: 'stopped', stoppedBy: 'person' }]);
});

test('a child closed because its parent closes still delivers nothing', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'cleared');
  sub.script([{ hold: true }, { text: 'never' }]);
  const rig = attachedRig(model);
  const first = rig.conv;
  scheduled(rig, spec('c', 'cleared'));
  await rig.until(() => sub.held);
  first.close('clear');
  await settled(rig);
  expect(bgRows(first)).toEqual([]);
  expect(rig.toasts).toEqual([]);
  expect(first.endedChildren).toEqual([]);
  // A subagent cleared with its session still writes its end line, by the clear.
  expect(endsOf(rig, 'subagent')).toMatchObject([{ label: 'c', outcome: 'stopped', stoppedBy: 'clear' }]);
});

test('the ended children are remembered as plain data, newest last, twenty at most, until /clear', async () => {
  const model = new ScriptedModel();
  const sub = model.when((req) => JSON.stringify(req.messages).includes("The person's task:") && (req as { stream?: boolean }).stream === true);
  sub.usage = { prompt_tokens: 40, completion_tokens: 2 };
  sub.script(...Array.from({ length: 22 }, (_, i) => [{ text: `r${i}` }]));
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const first = rig.conv;
  for (let i = 0; i < 22; i++) {
    const started = startFrom(rig, spec(`c${i}`, `job ${i}`, { by: 'model' }));
    const running = started.run();
    // A park is a true end: the child's answer is remembered when its run settles.
    started.child.close('park');
    await running;
  }
  const ended = first.endedChildren;
  expect(ended).toHaveLength(20);
  expect(ended.map((e) => e.label)).toEqual(Array.from({ length: 20 }, (_, i) => `c${i + 2}`));
  expect(Object.keys(ended[0]!).sort()).toEqual(['kind', 'label', 'ms', 'node', 'outcome', 'tokens']);
  expect(ended[0]).toMatchObject({ kind: 'subagent', outcome: 'answer', tokens: 42 });
  expect(typeof ended[0]!.node).toBe('string');
  expect(typeof ended[0]!.ms).toBe('number');
  expect(() => JSON.stringify(ended)).not.toThrow();
  first.close('clear');
  expect(first.endedChildren).toEqual([]);
});

test('a pause remembers nothing yet: the child sleeps, and its report settles in the parent holding it', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'one');
  sub.script([{ tool: 'subagent', args: { task: 'two', label: 'g', in: '3 minutes' } }], [{ text: 's done' }]);
  const rig = attachedRig(model, { backgroundFollowUp: false });
  const first = rig.conv;
  const s = scheduled(rig, spec('s', 'one', { by: 'model' }));
  await rig.until(() => s.idle && s.children.size === 1, 5_000);
  const [g] = [...s.children];
  expect(g!.parent).toBe(s);
  g!.stopSubtree('');
  await rig.until(() => bgRows(s).length === 1, 5_000);
  expect(bgRows(s)).toEqual(['g stopped:\nnothing said yet']);
  // The paused child sleeps with its parent; it is remembered only when it truly ends.
  expect(first.endedChildren).toEqual([]);
  expect(s.endedChildren).toEqual([]);
  expect(s.children.has(g!)).toBe(true);
});

test('the running children are listed with their status: working, queued for a slot, delayed', async () => {
  const model = new ScriptedModel();
  const one = subScript(model, 'one');
  one.script([{ hold: true }, { text: 'x' }]);
  const rig = attachedRig(model, { backgroundFollowUp: false }, { sessions: { maxRunning: 2 } });
  const first = rig.conv;
  scheduled(rig, spec('a', 'one'));
  scheduled(rig, spec('b', 'two'));
  const before = Date.now();
  scheduled(rig, spec('c', 'three'), first, 120_000);
  await rig.until(() => one.held);
  const list = first.runningChildren();
  expect(list.map((c) => [c.label, c.kind, c.status])).toEqual([['a', 'subagent', 'working'], ['b', 'subagent', 'queued'], ['c', 'subagent', 'delayed']]);
  expect(list[0]!.startedAt).toBeGreaterThanOrEqual(before - 1_000);
  expect(list[1]!.startedAt).toBeNull();
  expect(list[2]!.until).toBeGreaterThanOrEqual(before + 119_000);
  expect(list[0]!.until).toBeNull();
});
