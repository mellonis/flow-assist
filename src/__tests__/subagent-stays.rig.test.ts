// A child sleeps after its answer: idle between turns, holding no slot, ended only by a
// close, a /clear or the exit (ask-children-spec.md (a conversation starts a child)).
// A stop pauses it: every turn of its tree is aborted, its partial reports once, and the
// nodes sleep — addressable, nothing closed.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import { scheduleChild } from '../assistant/child-schedule.ts';
import { keepPersonWork } from '../assistant/conversation-session.ts';
import type { Conversation } from '../assistant/conversation.ts';
import type { ChildSpec } from '../assistant/conversation-types.ts';
import { ScriptedModel, firstUser, type RecordedRequest } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const children: Conversation[] = [];
afterEach(() => { globalThis.fetch = realFetch; for (const c of children.splice(0)) c.close('exit'); closeRigs(); });

const system = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const subScript = (model: ScriptedModel, task: string) => model.when((req) => JSON.stringify(req.messages).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true);
const spec = (label: string, prompt: string, over: Partial<ChildSpec> = {}): ChildSpec => ({ kind: 'subagent', label, prompt, by: 'person', ...over });
const bgRows = (c: Conversation): string[] => c.rows().filter((m) => m.role === 'bg').map((m) => String(m.content));
const system0 = (model: ScriptedModel, at: number): string => system(model.requests[at]!);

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
const lines = (rig: Rig) => rig.journal().filter((e) => e.t === 'subagent');
const noFollowUp = { ai: { backgroundFollowUp: false } };

test('a subagent the person started is idle after its answer: counted, not closed, its first answer the session\'s', async () => {
  const model = new ScriptedModel();
  subScript(model, 'stay').script([{ text: 'first answer' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('stayer', 'stay'));
  await rig.until(() => bgRows(rig.conv).length === 1);
  await quiet(rig);
  expect(bgRows(rig.conv)).toEqual(['stayer finished:\nfirst answer']);
  expect(child.closed).toBe(false);
  expect(child.idle).toBe(true);
  expect(rig.conv.children.size).toBe(1);
  expect(rig.conv.runningChildren()).toMatchObject([{ label: 'stayer', kind: 'subagent', status: 'idle' }]);
  expect(rig.conv.tree()).toMatchObject([{ label: 'stayer', status: 'idle', depth: 1 }]);
  // Nothing of it is in the ended list yet, and the parent's journal has no end line.
  expect(rig.conv.endedChildren).toEqual([]);
  expect(lines(rig).map((e) => e.event)).toEqual(['start', 'answered']);
  expect(lines(rig)[1]).toMatchObject({ label: 'stayer', outcome: 'answer', id: child.subJournalId });
});

test('a task, and a subagent the model started, sleep after their answer: counted, not closed, nothing ended', async () => {
  const model = new ScriptedModel();
  model.when((req) => JSON.stringify(req.messages).includes('Task: a task')).script([{ text: 'task answer' }]);
  subScript(model, 'by model').script([{ text: 'model answer' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const task = scheduled(rig, { kind: 'task', label: 't', prompt: 'a task', by: 'model' });
  const byModel = scheduled(rig, spec('m', 'by model', { by: 'model' }));
  await rig.until(() => bgRows(rig.conv).length === 2);
  await quiet(rig);
  expect(task.closed).toBe(false);
  expect(byModel.closed).toBe(false);
  expect(task.idle).toBe(true);
  expect(byModel.idle).toBe(true);
  expect(rig.conv.runningChildren().map((c) => [c.label, c.status])).toEqual(expect.arrayContaining([['t', 'idle'], ['m', 'idle']]));
  expect(rig.conv.endedChildren).toEqual([]);
  // A task's answer writes no line; the subagent's says `answered`.
  expect(lines(rig).map((e) => e.event)).toEqual(['start', 'answered']);
});

test('an idle subagent holds no slot: the only free slot goes to another child at once', async () => {
  const model = new ScriptedModel();
  subScript(model, 'idler').script([{ text: 'idle now' }]);
  const blocker = subScript(model, 'blocker');
  blocker.script([{ hold: true }, { text: 'blocked' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp, extra: { sessions: { maxRunning: 2 } } });
  const idler = scheduled(rig, spec('idler', 'idler'));
  await rig.until(() => idler.idle);
  await quiet(rig);
  expect(rig.registry.children.running()).toBe(0);
  scheduled(rig, spec('blocker', 'blocker', { by: 'model' }));
  await rig.until(() => blocker.held);
  expect(rig.registry.children.running()).toBe(1);
  expect(rig.conv.runningChildren().map((c) => [c.label, c.status])).toEqual([['idler', 'idle'], ['blocker', 'working']]);
  blocker.release();
  await quiet(rig);
});

test('a message to an idle subagent starts a turn that takes a slot like any child: queued while none is free', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'idler');
  sub.script([{ text: 'one' }], [{ text: 'two' }]);
  const blocker = subScript(model, 'blocker');
  blocker.script([{ hold: true }, { text: 'blocked' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp, extra: { sessions: { maxRunning: 2 } } });
  const idler = scheduled(rig, spec('idler', 'idler'));
  await rig.until(() => idler.idle);
  await quiet(rig);
  scheduled(rig, spec('blocker', 'blocker', { by: 'model' }));
  await rig.until(() => blocker.held);
  expect(idler.receive('and now?')).toEqual({ sent: 'started' });
  // It waits for the slot: not idle, not working.
  expect(idler.idle).toBe(false);
  expect(rig.conv.runningChildren().find((c) => c.label === 'idler')).toMatchObject({ status: 'queued' });
  expect(sub.requests).toHaveLength(1);
  blocker.release();
  await rig.until(() => sub.requests.length === 2);
  await rig.until(() => idler.idle);
  await quiet(rig);
  expect(idler.lastAnswer()).toBe('two');
});

test('a later answer rides up to the session: the row says answered until it is read, and the parent\'s journal says each answer', async () => {
  const model = new ScriptedModel();
  subScript(model, 'talker').script([{ text: 'first' }], [{ text: 'second' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('talker', 'talker'));
  await rig.until(() => child.idle);
  await quiet(rig);
  // The first answer is delivered and is not marked: it is in the session already.
  expect(rig.conv.tree()[0]!.answered).toBeUndefined();
  // Its run is the child's last run and it ended with an answer: the child rests, and the
  // listing folds it — the first-turn case, with no `answered` badge at all.
  expect(rig.conv.runningChildren()[0]).toMatchObject({ status: 'idle', resting: true });
  expect(rig.conv.tree()[0]!.resting).toBe(true);
  expect(child.receive('again please')).toEqual({ sent: 'started' });
  await rig.until(() => child.idle && child.lastAnswer() === 'second');
  await quiet(rig);
  // Every later answer rides up as the child's result, and the row still says answered
  // until the person reads it.
  expect(bgRows(rig.conv)).toEqual(['talker finished:\nfirst', 'talker finished:\nsecond']);
  expect(rig.conv.inbox).toEqual([]);
  expect(rig.conv.tree()).toMatchObject([{ label: 'talker', status: 'idle', answered: true }]);
  expect(rig.conv.runningChildren()[0]).toMatchObject({ status: 'idle', answered: true, resting: true });
  child.seeAnswer();
  expect(rig.conv.tree()[0]!.answered).toBeUndefined();
  // The read clears the badge only: the last run still ended with an answer, so the
  // child rests on.
  expect(rig.conv.runningChildren()[0]).toMatchObject({ resting: true });
  expect(lines(rig).map((e) => e.event)).toEqual(['start', 'answered', 'answered']);
  expect(child.closed).toBe(false);
});

test('an answer that lands while nobody has read the previous one keeps the row answered; a read clears it for good', async () => {
  const model = new ScriptedModel();
  subScript(model, 'twice').script([{ text: 'a' }], [{ text: 'b' }], [{ text: 'c' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('twice', 'twice'));
  await rig.until(() => child.idle);
  await quiet(rig);
  child.receive('b?');
  await rig.until(() => child.idle && child.lastAnswer() === 'b');
  await quiet(rig);
  child.seeAnswer();
  child.receive('c?');
  await rig.until(() => child.idle && child.lastAnswer() === 'c');
  await quiet(rig);
  expect(rig.conv.tree()[0]!.answered).toBe(true);
});

test('the task is the child\'s first message on every turn: the system prompt carries neither it nor a later message', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'ORIGINAL TASK');
  sub.script([{ text: 'one' }], [{ text: 'two' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('keeper', 'ORIGINAL TASK'));
  await rig.until(() => child.idle);
  await quiet(rig);
  child.receive('something quite different');
  await rig.until(() => sub.requests.length === 2);
  await rig.until(() => child.idle);
  expect(system0(model, 1)).not.toContain('ORIGINAL TASK');
  expect(system0(model, 1)).not.toContain('something quite different');
  // The task is still the first message of the conversation the second turn replays.
  expect(firstUser(sub.requests[1]!)).toBe("The person's task: ORIGINAL TASK");
  // The message itself is an ordinary turn of the person in its history.
  expect(rig.sent(-1).at(-1)).toEqual({ role: 'user', content: 'something quite different' });
});

test('a message sent to a resting subagent is the person\'s own words, unframed', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'plain');
  sub.script([{ text: 'resting' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('plain', 'plain'));
  await rig.until(() => child.idle);
  await quiet(rig);
  child.receive('something quite different');
  await rig.until(() => sub.requests.length === 2);
  await rig.until(() => child.idle);
  // A later turn of a subagent is not a queued message: the wire carries the person's text
  // and nothing around it — neither steering nor previous-turn wording.
  const wire = sub.requests[1]!.messages.filter((m) => m.role === 'user').at(-1)!;
  expect(wire).toEqual({ role: 'user', content: 'something quite different' });
  expect(String(wire.content)).not.toContain('Written while');
});

test('an idle subagent blocks no park and reads as the session does, not as work; one with a task running below it reads working', async () => {
  const model = new ScriptedModel();
  subScript(model, 'rest').script([{ text: 'resting' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('rester', 'rest'));
  await rig.until(() => child.idle);
  await quiet(rig);
  // Sleeping counts as idle: an idle subagent holds no lock.
  expect(rig.registry.quiescent(rig.conv)).toBe(true);
  expect(rig.registry.statusOf(rig.conv.sessionId)).not.toBe('working');
  // A task it started is at work below the idle subagent.
  const below = scheduled(rig, { kind: 'task', label: 'below', prompt: 'wait here', by: 'model' }, child);
  expect(rig.registry.statusOf(rig.conv.sessionId)).toBe('working');
  below.stopSubtree('');
  await quiet(rig);
  // A pause ends nothing: the sleeping subagent sleeps on, and sleeping blocks no park —
  // the session is quiescent with it and is put away carrying it in its file.
  expect(child.stopSubtree('x')).toBe(true);
  expect(rig.registry.quiescent(rig.conv)).toBe(true);
});

test('a session with no children still parks when it is left', async () => {
  const rig = conversationRig(new ScriptedModel(), { inbox: true, ...noFollowUp });
  const first = rig.conv;
  expect(rig.switchTo().outcome).toBe('parked');
  expect(first.closed).toBe(true);
});

test('a session left with an idle subagent is put away with it: the subagent is saved, and a tell reaches it when the person comes back', async () => {
  const model = new ScriptedModel();
  subScript(model, 'leave').script([{ text: 'left alone' }], [{ text: 'welcome back' }]);
  const helper = model.when((req) => JSON.stringify(req.messages).includes('Task: help'));
  helper.script([{ tool: 'datetime', args: {} }], [{ text: 'helped' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const first = rig.conv;
  keepPersonWork(first, 'go');
  const child = scheduled(rig, spec('leaver', 'leave'));
  const task = scheduled(rig, { kind: 'task', label: 'helperer', prompt: 'help', by: 'model' });
  await rig.until(() => child.idle && task.idle);
  await quiet(rig);
  expect(child.idle).toBe(true);
  expect(rig.switchTo().outcome).toBe('parked');
  expect(first.closed).toBe(true);
  // The picker reads it by its own status, not as work.
  expect(rig.registry.statusOf(first.sessionId)).not.toBe('working');
  // What the journal held before the reload: rows of both kinds (the subagent's own, and
  // the task's call rows tagged `task:`), and the subagent's own file, byte for byte.
  const id = first.sessionId!;
  const journalBefore = rig.journal(id);
  expect(journalBefore.some((e) => e.t === 'subagent')).toBe(true);
  expect(journalBefore.some((e) => (e as { task?: string }).task === 'helperer')).toBe(true);
  const subFilesBefore = rig.subJournals(id).map((j) => j.file);
  expect(subFilesBefore).toHaveLength(1);
  const subFile = subFilesBefore[0]!;
  const subBefore = fs.readFileSync(subFile, 'utf8');
  const reqBefore = model.requests.length;
  // Coming back: the file brings the sleeping subagent with it, rebuilt under the
  // conversation the person opened — and a tell reaches it there.
  const back = rig.open(first.sessionId!);
  const again = [...back.children].find((c) => c.label === 'leaver')!;
  // Loading journals no act of its own: the journal's rows and the sub-agent's file are
  // exactly what they were, the file sits under the id the row saved, and nothing reached
  // the model before the person's message.
  expect(rig.journal(id)).toEqual(journalBefore);
  expect(fs.readFileSync(subFile, 'utf8')).toBe(subBefore);
  expect(rig.subJournals(id).map((j) => j.file)).toEqual(subFilesBefore);
  expect(again.subJournalId).toBe(child.subJournalId);
  expect(model.requests.length).toBe(reqBefore);
  expect(again.label).toBe('leaver');
  expect(again.idle).toBe(true);
  expect(again.receive('are you there?')).toEqual({ sent: 'started' });
  // One receive is one wake turn, and the wake follows the file's record where it left
  // off: the same sub-journal grows.
  await rig.until(() => again.idle && again.lastAnswer() === 'welcome back');
  expect(model.requests.length).toBe(reqBefore + 1);
  expect(fs.readFileSync(subFile, 'utf8')).not.toBe(subBefore);
  expect(fs.readFileSync(subFile, 'utf8').startsWith(subBefore)).toBe(true);
  expect(bgRows(back)).toContain('leaver finished:\nwelcome back');
});

test('the exit writes no end line for an idle subagent put away with its session: the state file is its life', async () => {
  const model = new ScriptedModel();
  subScript(model, 'leave').script([{ text: 'left alone' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const first = rig.conv;
  keepPersonWork(first, 'go');
  const child = scheduled(rig, spec('leaver', 'leave'));
  await rig.until(() => child.idle);
  await quiet(rig);
  const id = first.sessionId;
  expect(rig.switchTo().outcome).toBe('parked');
  rig.registry.closeAll('exit');
  // Nothing claims an end: the child is not ended — its session's file holds it.
  expect(rig.journal(id).filter((e) => e.t === 'subagent' && e.event === 'end')).toEqual([]);
  expect(rig.subJournal('leaver', id).filter((e) => e.t === 'end' && e.stopped)).toEqual([]);
});

test('a stop of the last idle subagent pauses it: it closes nothing, and the session is put away with it', async () => {
  const model = new ScriptedModel();
  subScript(model, 'leave').script([{ text: 'left alone' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const first = rig.conv;
  keepPersonWork(first, 'go');
  const child = scheduled(rig, spec('leaver', 'leave'));
  await rig.until(() => child.idle);
  await quiet(rig);
  const id = first.sessionId;
  child.stopSubtree('x');
  await quiet(rig);
  // The pause closes nothing: the child sleeps — and a paused child parks and saves like
  // any sleeping one.
  expect(child.idle).toBe(true);
  expect(rig.switchTo().outcome).toBe('parked');
  expect(first.closed).toBe(true);
  expect(rig.sessionFile(id)!.children![0]!.label).toBe('leaver');
});

test('a stop of a sleeping child is a no-op: it sleeps on, its file stays open, nothing is told', async () => {
  const model = new ScriptedModel();
  subScript(model, 'halt').script([{ text: 'halted?' }], [{ text: 'here' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('halter', 'halt'));
  await rig.until(() => child.idle);
  await quiet(rig);
  expect(child.stopSubtree('x')).toBe(true);
  expect(child.closed).toBe(false);
  expect(child.idle).toBe(true);
  expect(rig.conv.children.size).toBe(1);
  expect(rig.conv.tree()).toMatchObject([{ label: 'halter', status: 'idle' }]);
  expect(rig.conv.endedChildren).toEqual([]);
  // The pause of a sleeping child writes nothing: its journal keeps no end line at all.
  expect(lines(rig).map((e) => e.event)).toEqual(['start', 'answered']);
  // Its file stays open: no closing `end` names a stop.
  const file = rig.subJournal('halter');
  expect(file.filter((e) => e.t === 'end' && e.stopped === 'person')).toHaveLength(0);
  // A second stop is the same no-op, and the child still takes messages.
  expect(child.stopSubtree('x')).toBe(true);
  expect(child.receive('hello?')).toEqual({ sent: 'started' });
  await rig.until(() => child.idle && child.lastAnswer() === 'here');
  await quiet(rig);
});

test('a /clear ends an idle subagent with the clear named in its end line', async () => {
  const model = new ScriptedModel();
  subScript(model, 'wipe').script([{ text: 'done' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const first = rig.conv;
  const child = scheduled(rig, spec('wiper', 'wipe'));
  await rig.until(() => child.idle);
  await quiet(rig);
  const id = first.sessionId;
  first.close('clear');
  expect(child.closed).toBe(true);
  expect(rig.journal(id).filter((e) => e.t === 'subagent' && e.event === 'end')).toMatchObject([{ label: 'wiper', outcome: 'stopped', stoppedBy: 'clear' }]);
  // Its own file closes once, naming the clear, as its last line.
  const file = rig.subJournal('wiper', id);
  expect(file.filter((e) => e.t === 'end' && e.stopped)).toMatchObject([{ stopped: 'clear' }]);
  expect(file.at(-1)).toMatchObject({ t: 'end', stopped: 'clear' });
});

test('an exit ends an idle subagent synchronously, like a running one', async () => {
  const model = new ScriptedModel();
  subScript(model, 'bye').script([{ text: 'bye' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('goer', 'bye'));
  await rig.until(() => child.idle);
  await quiet(rig);
  rig.registry.closeAll('exit');
  expect(child.closed).toBe(true);
  expect(rig.journal().filter((e) => e.t === 'subagent' && e.event === 'end')).toMatchObject([{ label: 'goer', outcome: 'stopped', stoppedBy: 'exit' }]);
  // Its own file closes once, naming the exit, as its last line.
  const file = rig.subJournal('goer');
  expect(file.filter((e) => e.t === 'end' && e.stopped)).toMatchObject([{ stopped: 'exit' }]);
  expect(file.at(-1)).toMatchObject({ t: 'end', stopped: 'exit' });
});

test("a stop of a working later turn pauses it: its partial is delivered once and it sleeps, its end line naming the person", async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'cut');
  sub.script([{ text: 'first' }], [{ text: 'half' }, { hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('cutter', 'cut'));
  await rig.until(() => child.idle);
  await quiet(rig);
  child.receive('go on');
  await rig.until(() => sub.held);
  expect(child.stopSubtree('x')).toBe(true);
  await rig.until(() => bgRows(rig.conv).length === 2);
  await quiet(rig);
  expect(bgRows(rig.conv)).toEqual(['cutter finished:\nfirst', 'cutter stopped:\nhalf']);
  expect(child.closed).toBe(false);
  expect(child.idle).toBe(true);
  expect(rig.conv.children.size).toBe(1);
  expect(lines(rig).map((e) => e.event)).toEqual(['start', 'answered', 'end']);
  // The pause's end row marks the sleeper (`asleep`): its export fold words it `sleeping`.
  expect(lines(rig).at(-1)).toMatchObject({ outcome: 'stopped', stoppedBy: 'person', asleep: true });
});

test('a stop of a queued later turn lets it sleep without sending it: its pause reports once', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'queued');
  sub.script([{ text: 'one' }], [{ text: 'never sent' }]);
  const blocker = subScript(model, 'blocker');
  blocker.script([{ hold: true }, { text: 'blocked' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp, extra: { sessions: { maxRunning: 2 } } });
  const child = scheduled(rig, spec('queued', 'queued'));
  await rig.until(() => child.idle);
  await quiet(rig);
  scheduled(rig, spec('blocker', 'blocker', { by: 'model' }));
  await rig.until(() => blocker.held);
  child.receive('more');
  expect(child.stopSubtree('x')).toBe(true);
  await rig.until(() => bgRows(rig.conv).length === 2);
  expect(sub.requests).toHaveLength(1);
  // The turn sends nothing, its pause reports the stop, and the child sleeps.
  expect(bgRows(rig.conv)).toEqual(['queued finished:\none', 'queued stopped:\nnothing said yet']);
  expect(child.idle).toBe(true);
  expect(lines(rig).filter((e) => e.label === 'queued').map((e) => e.event)).toEqual(['start', 'answered', 'end']);
  blocker.release();
  await quiet(rig);
});

test('a turn of a closed conversation is refused: nothing is sent', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'should not be asked' }]);
  const rig = conversationRig(model, noFollowUp);
  const conv = rig.conv;
  conv.close('exit');
  expect(await conv.send('hello')).toBe(false);
  expect(model.requests).toHaveLength(0);
});

test('a message reaches a task and a subagent the model started as it reaches any child; an empty one is refused', async () => {
  const model = new ScriptedModel();
  subScript(model, 'm').script([{ text: 'm' }], [{ text: 'm again' }]);
  model.when((req) => JSON.stringify(req.messages).includes('Task: tk')).script([{ text: 'tk' }], [{ text: 'tk again' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const task = scheduled(rig, { kind: 'task', label: 'tk', prompt: 'tk', by: 'model' });
  const byModel = scheduled(rig, spec('m', 'm', { by: 'model' }));
  const own = scheduled(rig, spec('own', 'x'));
  await quiet(rig);
  expect(task.receive('hi')).toEqual({ sent: 'started' });
  expect(byModel.receive('hi')).toEqual({ sent: 'started' });
  expect(own.receive('   ')).toEqual({ refused: 'nothing to send' });
  // The model tells only the children it owns; the person's own is the person's.
  expect(own.receive('hi', 'model')).toMatchObject({ refused: expect.stringContaining('the person started it') });
  await rig.until(() => task.idle && byModel.idle);
  await quiet(rig);
});

test('a message to a working subagent is queued and reaches it at its next step', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'steps');
  sub.script([{ hold: true }, { tool: 'datetime', args: {} }], [{ text: 'saw it' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('steps', 'steps'));
  await rig.until(() => sub.held);
  expect(child.receive('also mind this')).toEqual({ sent: 'queued' });
  expect(child.queue.map((m) => m.text)).toEqual(['also mind this']);
  sub.release();
  await rig.until(() => child.idle);
  await quiet(rig);
  expect(child.queue).toEqual([]);
  expect(sub.requests).toHaveLength(2);
  expect(JSON.stringify(sub.requests[1]!.messages)).toContain('also mind this');
  // Mid-turn: framed as steered in, never with the drain's wording.
  const mid = sub.requests[1]!.messages.filter((m) => m.role === 'user').at(-1)!;
  expect(String(mid.content)).toContain('steered in mid-turn');
  expect(String(mid.content)).not.toContain('previous turn');
  // It reached the running turn: no turn of its own followed.
  expect(lines(rig).map((e) => e.event)).toEqual(['start', 'answered']);
});

test('a message that waits past the turn\'s last step starts the next turn through the schedule, one turn at a time', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'late');
  sub.script([{ hold: true }, { text: 'only' }], [{ hold: true }, { text: 'then this' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const child = scheduled(rig, spec('late', 'late'));
  await rig.until(() => sub.held);
  child.receive('afterwards');
  sub.release();
  // The next turn holds a slot of its own while it runs, and the subagent is not idle.
  await rig.until(() => sub.requests.length === 2 && sub.held);
  expect(rig.registry.children.running()).toBe(1);
  expect(child.idle).toBe(false);
  expect(rig.conv.runningChildren()[0]).toMatchObject({ status: 'working' });
  sub.release();
  await rig.until(() => child.idle);
  await quiet(rig);
  expect(child.lastAnswer()).toBe('then this');
  expect(lines(rig).map((e) => e.event)).toEqual(['start', 'answered', 'answered']);
  // Every turn's answer rides up: the queued one's too.
  expect(bgRows(rig.conv)).toEqual(['late finished:\nonly', 'late finished:\nthen this']);
  // The message that sat in its queue went out as a turn of its own, framed as written
  // while the previous turn ran; its row and its journal keep it as typed.
  const wire = sub.requests[1]!.messages.filter((m) => m.role === 'user').at(-1)!;
  expect(String(wire.content).startsWith('afterwards\n\n')).toBe(true);
  expect(String(wire.content)).toContain('previous turn was running');
  expect(String(wire.content)).not.toContain('steered in mid-turn');
  expect(child.rows().filter((m) => m.role === 'user').map((m) => m.content)).toContain('afterwards');
  expect(rig.subJournal('late').filter((e) => e.t === 'row' && e.role === 'user' && e.text === 'afterwards')).toHaveLength(1);
  expect(JSON.stringify(rig.subJournal('late'))).not.toContain('previous turn');
});

test('a message that waits past the turn\'s last step is admitted only after that turn has settled: its answer is logged and its phase is back to idle first', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'order');
  sub.script([{ hold: true }, { text: 'only' }], [{ text: 'then this' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const events: string[] = [];
  const slots = Object.create(rig.registry.children) as typeof rig.registry.children;
  slots.admit = (run) => { events.push('admit'); return rig.registry.children.admit(run); };
  const from = rig.conv;
  const id = from.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const r = scheduleChild(spec('order', 'order'), 0, {
    startChild: (sp) => from.startChild(sp, id), slots,
    showMessage: rig.services.showMessage, pushLog: (line) => { events.push(`log ${line}`); }, notify: () => {},
  });
  if ('refused' in r) throw new Error(r.refused);
  children.push(r.child);
  await rig.until(() => sub.held);
  r.child.receive('afterwards');
  sub.release();
  await rig.until(() => r.child.idle && r.child.lastAnswer() === 'then this');
  await quiet(rig);
  expect(events.filter((e) => e === 'admit' || e.startsWith('log [bg] order:'))).toEqual(['admit', 'log [bg] order: only', 'admit', 'log [bg] order: then this']);
});

// A later turn at work when the session is cleared or the process exits: the life ends with
// the one `end` line of that close, the turn's answer is not logged after it, and nothing
// says the person stopped it.
async function workingLaterTurn(label: string) {
  const model = new ScriptedModel();
  const sub = subScript(model, label);
  sub.script([{ text: 'first' }], [{ text: 'half' }, { hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ...noFollowUp });
  const id = rig.conv.sessionId;
  const child = scheduled(rig, spec(label, label));
  await rig.until(() => child.idle);
  await quiet(rig);
  child.receive('go on');
  await rig.until(() => sub.held);
  return { rig, sub, child, id: rig.conv.sessionId || id };
}

test('a /clear while a later turn works: one end line, no answer logged after it, no stopped toast', async () => {
  const { rig, sub, child, id } = await workingLaterTurn('clearing');
  rig.conv.close('clear');
  sub.release();
  await rig.until(() => child.closed);
  await new Promise((r) => setTimeout(r, 50));
  const subagent = rig.journal(id).filter((e) => e.t === 'subagent' && e.label === 'clearing');
  expect(subagent.map((e) => e.event)).toEqual(['start', 'answered', 'end']);
  expect(subagent.at(-1)).toMatchObject({ outcome: 'stopped', stoppedBy: 'clear' });
  expect(rig.toasts.filter((t) => t.includes('stopped'))).toEqual([]);
  expect(rig.subJournal('clearing', id).filter((e) => e.t === 'end' && e.stopped)).toHaveLength(1);
});

test('the exit while a later turn works: one end line, no answer logged after it, no stopped toast', async () => {
  const { rig, sub, child, id } = await workingLaterTurn('exiting');
  rig.registry.closeAll('exit');
  sub.release();
  await rig.until(() => child.closed);
  await new Promise((r) => setTimeout(r, 50));
  const subagent = rig.journal(id).filter((e) => e.t === 'subagent' && e.label === 'exiting');
  expect(subagent.map((e) => e.event)).toEqual(['start', 'answered', 'end']);
  expect(subagent.at(-1)).toMatchObject({ outcome: 'stopped', stoppedBy: 'exit' });
  expect(rig.toasts.filter((t) => t.includes('stopped'))).toEqual([]);
  expect(rig.subJournal('exiting', id).filter((e) => e.t === 'end' && e.stopped)).toHaveLength(1);
});
