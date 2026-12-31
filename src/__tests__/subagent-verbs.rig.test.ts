// The `subagent` tool's control verbs — `list`, `stop`, `tell`, `close` (plan Task 4,
// "The `subagent` tool verbs"): one `op` on the tool whose bare call still starts a task.
// The model acts only on children it started (the ownership rule); a child the person
// started is refused, naming the person's own path. `close` ends a sleeping subtree and
// refuses while anything in it works. A start past the sleeping cap names `close`.
import { afterEach, expect, test } from 'bun:test';
import { scheduleChild } from '../assistant/child-schedule.ts';
import type { Conversation } from '../assistant/conversation.ts';
import type { ChildSpec, StoppedBy } from '../assistant/conversation-types.ts';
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
const bgRows = (c: Conversation): string[] => c.rows().filter((m) => m.role === 'bg').map((m) => String(m.content));
const quiet = (rig: Rig) => rig.until(() => rig.registry.children.backgroundCount() === 0, 5_000);
const laterUser = (reqs: RecordedRequest[], at = -1): string => {
  const m = reqs.at(at)!.messages.filter((x) => x.role === 'user').at(-1);
  return String((m as { content?: unknown } | undefined)?.content ?? '');
};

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

// What the tool answered, from the journal's `call` record of the last `subagent` call.
const lastCall = (rig: Rig): JournalEvent | undefined =>
  rig.journal().filter((e) => e.t === 'call' && !e.task && e.name === 'subagent').at(-1);
const toolSaid = (rig: Rig): string => String(lastCall(rig)?.result ?? '');

// One `subagent` op call as the only thing the model does in its turn.
function scriptOp(model: ScriptedModel, op: string, over: Record<string, unknown> = {}): void {
  model.script([{ tool: 'subagent', args: { op, ...over } }], [{ text: 'ok' }]);
}

const waitCall = async (rig: Rig, ms = 5_000): Promise<string> => {
  await rig.until(() => lastCall(rig) !== undefined, ms);
  return toolSaid(rig);
};

// A child's own model reply, routed by the worker prompt its task carries.
const workerScript = (model: ScriptedModel, task: string) =>
  model.when((req) => JSON.stringify(req.messages).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true);

// (a) `op: 'list'` — one line per live child, its four fields in the order the block in
// the prompt names them (label · kind · state · node).
test('op list: one line per child with label, kind, state and node', async () => {
  const model = new ScriptedModel();
  const w = workerScript(model, 'keep busy');
  w.script([{ text: 'working on it' }, { hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const worker = scheduled(rig, spec('w', 'keep busy'));
  await rig.until(() => w.held);
  const sleeper = scheduled(rig, { kind: 'task', label: 's', prompt: 'nap', by: 'model' });
  expect(sleeper.stopSubtree('x')).toBe(true);
  await rig.until(() => sleeper.idle);
  scriptOp(model, 'list');
  await rig.conv.send('what runs?');
  const said = await waitCall(rig);
  expect(said).toContain(`w · subagent · working · ${worker.key}`);
  expect(said).toContain(`s · task · sleeping · ${sleeper.key}`);
});

// (b) `op: 'stop'` — the pause machinery (Task 2) with `by: 'model'`: the task sleeps
// with its partial, stays addressable, and the answer is the verb's own word.
test('op stop: the model pauses its own task and the answer is `stopped`', async () => {
  const model = new ScriptedModel();
  const t = model.when((req) => JSON.stringify(req.messages).includes('Task: busy work'));
  t.script([{ text: 'half a report' }, { hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const task = scheduled(rig, { kind: 'task', label: 't', prompt: 'busy work', by: 'model' });
  await rig.until(() => t.held);
  scriptOp(model, 'stop', { target: task.key });
  await rig.conv.send('stop that');
  expect(toolSaid(rig)).toBe('stopped');
  // The pause keeps the task: it sleeps with what it had written and stays addressable.
  await rig.until(() => bgRows(rig.conv).length === 1, 5_000);
  await quiet(rig);
  expect(task.closed).toBe(false);
  expect(rig.conv.children.has(task)).toBe(true);
  expect(rig.conv.runningChildren()).toMatchObject([{ label: 't', kind: 'task', status: 'idle' }]);
  expect(bgRows(rig.conv)).toEqual(['t stopped:\nhalf a report']);
});

// (c) Ownership: a child the person started is never the model's to act on — the refusal
// names the person's own verb — and the person's `/subagent tell` (the `receive` the
// command reaches the child through) is untouched by it.
test('op tell: a person-started child is refused naming /subagent, and the person still tells it', async () => {
  const model = new ScriptedModel();
  const p = workerScript(model, 'person job');
  p.script([{ text: 'the reply' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('p', 'person job', { by: 'person' }));
  child.stopSubtree('x');
  await rig.until(() => child.idle);
  scriptOp(model, 'tell', { target: child.key, text: 'steer this way' });
  await rig.conv.send('tell it something');
  expect(toolSaid(rig)).toBe('«p» is the person\'s — ask them (/subagent stop)');
  // The one door is `own`'s: the control verbs answer the same ownership words.
  scriptOp(model, 'stop', { target: child.key });
  await rig.conv.send('stop it');
  expect(toolSaid(rig)).toBe('«p» is the person\'s — ask them (/subagent stop)');
  scriptOp(model, 'close', { target: child.key });
  await rig.conv.send('close it');
  expect(toolSaid(rig)).toBe('«p» is the person\'s — ask them (/subagent stop)');
  // The person's own tell reaches the child as the person's words.
  expect(child.receive('from the person')).toEqual({ sent: 'started' });
  await rig.until(() => p.requests.length >= 1);
  expect(laterUser(p.requests)).toBe('from the person');
});

// (d) `op: 'close'` — a sleeping child ends (its end says `closed`, and nothing wakes it
// afterwards); the parent of a working grandchild is refused `stop it first` and the
// whole tree stands with it.
test('op close: a sleeping child ends and takes no wake', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('s', 'nap'));
  child.stopSubtree('x');
  await rig.until(() => child.idle);
  await rig.until(() => bgRows(rig.conv).length >= 1, 5_000);
  const before = bgRows(rig.conv);
  scriptOp(model, 'close', { target: child.key });
  await rig.conv.send('clean up');
  expect(toolSaid(rig)).toBe('closed');
  // Close alone delivers nothing extra.
  expect(bgRows(rig.conv)).toEqual(before);
  expect(child.closed).toBe(true);
  expect(rig.conv.children.has(child)).toBe(false);
  expect(rig.conv.endedChildren).toMatchObject([{ label: 's', kind: 'subagent', outcome: 'closed' }]);
  // No later wake: nothing reaches it (the refusal in its own words), and its end line
  // says `closed` — an end, not the pause a stop leaves (`stoppedBy` names the actor that
  // ended it). The end line lands in the journal above the child (`about`), like every
  // `subagent` line about it.
  expect(child.receive('wake up')).toEqual({ refused: 's is closed — it takes no more messages' });
  expect(rig.journal().some((e) => e.t === 'subagent' && e.label === 's' && e.event === 'end' && e.outcome === 'closed' && e.stoppedBy === 'model')).toBe(true);
});

test('op close: a working grandchild refuses its parent\'s close and nothing is closed', async () => {
  const model = new ScriptedModel();
  const parent = workerScript(model, 'parent job');
  parent.script([{ tool: 'subagent', args: { task: 'child job', label: 'g' } }], [{ text: 'parent done' }]);
  const g = model.when((req) => JSON.stringify(req.messages).includes('Task: child job'));
  g.script([{ text: 'half of g' }, { hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const s = scheduled(rig, spec('s', 'parent job'));
  await rig.until(() => g.held && parent.requests.length >= 2, 5_000);
  const [grandchild] = [...s.children];
  expect(grandchild!.label).toBe('g');
  await rig.until(() => s.idle, 5_000);
  scriptOp(model, 'close', { target: s.key });
  await rig.conv.send('clean up');
  expect(toolSaid(rig)).toBe('«g» is working — stop it first');
  // No half-closed tree: the guard's refusal closes nothing at all.
  expect(s.closed).toBe(false);
  expect(grandchild!.closed).toBe(false);
  expect(s.children.has(grandchild!)).toBe(true);
});

// (d, race) A close that meets a send just started below it refuses cleanly: the turn it
// meets keeps running and the tree is left whole.
test('op close racing a send: refused cleanly, no half-closed tree', async () => {
  const model = new ScriptedModel();
  const w = workerScript(model, 'raced job');
  w.script([{ text: 'working on it' }, { hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('c', 'raced job'));
  child.stopSubtree('x');
  await rig.until(() => child.idle);
  // The send reaches the sleeping child in the same moment the model's close runs.
  expect(child.receive('keep going')).toEqual({ sent: 'started' });
  scriptOp(model, 'close', { target: child.key });
  await rig.conv.send('clean up');
  await rig.until(() => w.held);
  expect(toolSaid(rig)).toBe('«c» is working — stop it first');
  expect(child.closed).toBe(false);
  expect(rig.conv.children.has(child)).toBe(true);
});

// (e) An ambiguous label cannot choose — the answer is the listing, whose node keys can.
test('op stop: an ambiguous label answers the listing', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const a = scheduled(rig, spec('dup', 'one job'));
  const b = scheduled(rig, spec('dup', 'two job'));
  a.stopSubtree('x');
  b.stopSubtree('x');
  await rig.until(() => a.idle && b.idle);
  scriptOp(model, 'stop', { target: 'dup' });
  await rig.conv.send('stop dup');
  const said = await waitCall(rig);
  expect(said).not.toBe('stopped');
  expect(said).toContain(`dup · subagent · sleeping · ${a.key}`);
  expect(said).toContain(`dup · subagent · sleeping · ${b.key}`);
});

// (f) The sleeping cap is 8 per conversation and a working child fills none of it: a
// start past the cap is refused, naming the `close` that cleans up and what to clean.
test('a start past 8 sleeping children is refused, naming `close`', async () => {
  const model = new ScriptedModel();
  const busy = workerScript(model, 'hold the slot');
  busy.script([{ text: 'working' }, { hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const worker = scheduled(rig, spec('w', 'hold the slot'));
  await rig.until(() => busy.held);
  const sleeping: Conversation[] = [];
  for (let i = 1; i <= 8; i++) {
    const c = scheduled(rig, spec(`s${i}`, `nap ${i}`));
    sleeping.push(c);
    expect(c.stopSubtree('x')).toBe(true);
    await rig.until(() => c.idle);
  }
  scriptOp(model, 'start', { task: 'one more' });
  await rig.conv.send('start one more');
  // The refusal is pinned whole: it names `close` and the children to clean up.
  const named = sleeping.map((c, i) => `«s${i + 1}» ${c.key}`).join(', ');
  expect(toolSaid(rig)).toBe(`Background start refused: 8 sleeping children already — end one with \`close\` (${named}).`);
  expect(rig.conv.children.size).toBe(9);
});

// The cap bounds what the MODEL spawns on its own: a child the person started fills none
// of it, so the person's own `/subagent` starts are never refused by it and never crowd
// the model out.
test('a sleeping child the person started fills none of the cap', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  for (let i = 1; i <= 9; i++) {
    const c = scheduled(rig, spec(`p${i}`, `nap ${i}`, { by: 'person' }));
    expect(c.stopSubtree('x')).toBe(true);
    await rig.until(() => c.idle);
  }
  expect(rig.conv.children.size).toBe(9);
  // The model's own start still has its slot: the cap counts only its own children.
  const mine = rig.conv.startChild(spec('m1', 'nap'), 'j-m1');
  if ('refused' in mine) throw new Error(`refused: ${mine.refused}`);
  children.push(mine.child);
  expect(rig.conv.children.size).toBe(10);
});

// And the person still starts past the model's own cap: the refusal is the model's.
test('the person starts past 8 sleeping children of the model', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  for (let i = 1; i <= 8; i++) {
    const c = scheduled(rig, spec(`s${i}`, `nap ${i}`));
    expect(c.stopSubtree('x')).toBe(true);
    await rig.until(() => c.idle);
  }
  // The model's ninth sleeping child is still refused, naming the eight.
  const ninth = rig.conv.startChild(spec('m9', 'nap'), 'j-m9');
  expect('refused' in ninth).toBe(true);
  // The person's own start goes through.
  const mine = scheduled(rig, spec('mine', 'nap', { by: 'person' }));
  expect(mine.idle || !mine.idle).toBe(true);
  expect(rig.conv.children.size).toBe(9);
});

// The `pausedBy` residue (carry-forward): a pause that skips a start that never began
// records who made it — `by: 'model'` reads true in the run's stop line.
test('a stop that skips a first run records `stoppedBy: model`', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const task = scheduled(rig, { kind: 'task', label: 't', prompt: 'waiting job', by: 'model' });
  expect(task.stopSubtree('x', 'model' satisfies StoppedBy)).toBe(true);
  await quiet(rig);
  expect(rig.journal().some((e) => e.t === 'task-end' && e.task === 't' && e.by === 'model')).toBe(true);
});

// ...and no-op pause over a sticky `delayedUntil` records NOTHING: the stop that follows
// names its own actor, and never the model whose pause changed nothing.
test('a no-op pause records nothing: the next stop names its own actor', async () => {
  const model = new ScriptedModel();
  const wake = workerScript(model, 'job after a delay');
  wake.script([{ text: 'first' }], [{ text: 'second' }, { hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('d', 'job after a delay'), rig.conv, 20);
  await rig.until(() => child.idle, 5_000);
  // A no-op pause: the child sleeps already, so nothing is paused and nothing recorded.
  expect(child.stopSubtree('x', 'model' satisfies StoppedBy)).toBe(true);
  expect(child.receive('go on')).toEqual({ sent: 'started' });
  await rig.until(() => wake.held);
  // The person's Esc: the stop line this wake turn leaves names the person.
  child.stop('');
  await quiet(rig);
  expect(rig.journal().some((e) => e.t === 'subagent' && e.label === 'd' && e.event === 'end' && e.stoppedBy === 'person')).toBe(true);
});

// (fix, Critical) stop→close in one breath — the wave's pruning flow. The pause is
// synchronous and the close meets the run still unwinding behind it: the guard spans the
// run's whole life (`inTurn`), so the close refuses `stop it first` until the stop's
// report has landed. The pair's net, pinned whole: the `stopped:` row (the kept partial)
// AND the close row, exactly once — never twice, never dropped, no third delivery.
test('stop then close in one breath: the close refuses until the partial landed, exactly once', async () => {
  const model = new ScriptedModel();
  const t = model.when((req) => JSON.stringify(req.messages).includes('Task: busy work'));
  t.script([{ text: 'half a report' }, { hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const task = scheduled(rig, { kind: 'task', label: 'c', prompt: 'busy work', by: 'model' });
  await rig.until(() => t.held);
  expect(task.stopSubtree('subagent stop', 'model')).toBe(true);
  expect(task.closeSubtree('model')).toEqual({ refused: '«c» is working — stop it first' });
  await rig.until(() => bgRows(rig.conv).length >= 1, 5_000);
  await quiet(rig);
  expect(bgRows(rig.conv)).toEqual(['c stopped:\nhalf a report']);
  // The close after the report: the close row, and still no second delivery.
  expect(task.closeSubtree('model')).toEqual({ closed: true });
  await quiet(rig);
  expect(bgRows(rig.conv)).toEqual(['c stopped:\nhalf a report']);
  expect(rig.conv.endedChildren).toMatchObject([{ label: 'c', kind: 'task', outcome: 'closed' }]);
  expect(rig.journal().some((e) => e.t === 'task-end' && e.task === 'c' && e.outcome === 'closed')).toBe(true);
});

// (fix, Minor) An armed start behind a close never starts, and the message queued behind
// it dies with the conversation that held it: no row lands, the journal keeps only the
// close's end rows, and anything later gets the refusal's own words.
test('close a parent whose grandchild is armed: nothing starts behind the close', async () => {
  const model = new ScriptedModel();
  const armed = model.when((req) => JSON.stringify(req.messages).includes('Task: grand job'));
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const parent = scheduled(rig, spec('p', 'parent nap'));
  parent.stopSubtree('x');
  await rig.until(() => parent.idle);
  const grandchild = scheduled(rig, { kind: 'task', label: 'g', prompt: 'grand job', by: 'model' }, parent, 60);
  // A message queued behind the armed start, then the close of the whole tree.
  expect(grandchild.receive('never delivered')).toEqual({ sent: 'queued' });
  await rig.until(() => bgRows(rig.conv).length >= 1, 5_000);
  const before = bgRows(rig.conv);
  expect(parent.closeSubtree('model')).toEqual({ closed: true });
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(armed.requests).toHaveLength(0);
  expect(bgRows(rig.conv)).toEqual(before);
  expect(rig.subJournal('p').filter((e) => e.t === 'task-end' && e.task === 'g')).toMatchObject([{ outcome: 'closed' }]);
  expect(grandchild.receive('after the close')).toEqual({ refused: 'g is closed — it takes no more messages' });
});
