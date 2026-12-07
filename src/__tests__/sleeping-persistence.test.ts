// A sleeping child rides its session's state file (subagent-control, Task 6): just as a
// busy session is never put away, a child whose subtree runs is no saved state — a
// sleeping one is saved whole (`SavedChild`) and the next open rebuilds it under the
// restored conversation, where one `receive` wakes it. Sleeping counts as idle in the
// host's bookkeeping: it blocks no park and no `serve --stop` busy word.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { scheduleChild } from '../assistant/child-schedule.ts';
import type { Conversation } from '../assistant/conversation.ts';
import type { ChildSpec } from '../assistant/conversation-types.ts';
import { keepPersonWork } from '../assistant/conversation-session.ts';
import { busyFacts, workInFlight } from '../server/busy-work.ts';
import { ScriptedModel, type RecordedRequest } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';
import { homeIn } from './helpers/session-files';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); });

const system = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const spec = (label: string, prompt: string, over: Partial<ChildSpec> = {}): ChildSpec => ({ kind: 'subagent', label, prompt, by: 'model', ...over });
// A child, scheduled through the host's slots with no delay, as a slash command does it.
function started(rig: Rig, s: ChildSpec, from: Conversation = rig.conv) {
  const r = scheduleChild(s, 0, {
    startChild: (sp) => from.startChild(sp, from.ensureSessionId()),
    slots: rig.registry.children,
    showMessage: rig.services.showMessage, pushLog: rig.services.pushLog, notify: () => {},
  });
  if ('refused' in r) throw new Error(`refused: ${r.refused}`);
  return r.child;
}
// The daemon's busy words over the tree the wire carries — `serve --stop` reads these.
const busyWords = (rig: Rig) => workInFlight(busyFacts([{ id: 'desk', snap: { busy: null, pendingConfirm: null, pendingQuestion: null }, tree: rig.conv.tree() }]));

// (a) Two sleeping children and one queued message each round-trip `saveSession`/load:
// labels, kinds, `by`, the message history and the queues survive. A `receive` wakes
// exactly one — the one its sender owns — and a second saved session carries none of
// them: two saved conversations never share a child.
test('two sleeping children round-trip the state file, and a receive wakes exactly one', async () => {
  const model = new ScriptedModel();
  const one = model.when((req) => system(req).includes("The person's task: watch one"));
  one.script([{ hold: true }]); // its run is paused before it answers
  const two = model.when((req) => system(req).includes('Task: watch two'));
  two.script([{ hold: true }], [{ text: 'two woke' }], [{ text: 'two keeps this back' }]); // the held run, the wake turn, and its kept queue riding it
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  const session = rig.conv;
  keepPersonWork(session, 'go');
  const keeperA = started(rig, spec('keeper one', 'watch one', { by: 'person' }));
  const keeperB = started(rig, { kind: 'task', label: 'keeper two', prompt: 'watch two', by: 'model' });
  await rig.until(() => one.held && two.held, 5_000);
  // What waits in a working child's queue rides its next wake — and the pause keeps it.
  expect(keeperA.receive('one keeps this')).toEqual({ sent: 'queued' });
  expect(keeperB.receive('two keeps this')).toEqual({ sent: 'queued' });
  keeperA.stopSubtree('/subagent stop');
  keeperB.stopSubtree('/subagent stop');
  await rig.until(() => keeperA.idle && keeperB.idle, 5_000);
  expect(keeperA.queue.map((q) => q.text)).toEqual(['one keeps this']);
  expect(keeperB.queue.map((q) => q.text)).toEqual(['two keeps this']);
  // Only a sleeping child is saved: with both asleep the save is the quiescent one.
  expect(rig.registry.quiescent(session)).toBe(true);
  session.save();
  const saved = rig.sessionFile(session.sessionId!)!.children!;
  expect(saved).toHaveLength(2);
  // The state file's shape, exactly: these eight fields and no more.
  expect(Object.keys(saved[0]!).sort()).toEqual(['by', 'key', 'kind', 'label', 'messages', 'model', 'queue', 'task']);
  expect(saved.map((r) => r.label)).toEqual(['keeper one', 'keeper two']);
  expect(saved.map((r) => r.kind)).toEqual(['subagent', 'task']);
  expect(saved.map((r) => r.by)).toEqual(['person', 'model']);
  expect(saved.map((r) => r.task)).toEqual(['watch one', 'watch two']);
  expect(saved.map((r) => r.queue)).toEqual([['one keeps this'], ['two keeps this']]);
  expect(saved.map((r) => r.key)).toEqual([keeperA.key, keeperB.key]);
  expect(saved[0]!.messages.length).toBeGreaterThan(0);

  const opened = rig.open(session.sessionId!);
  const kids = [...opened.children];
  expect(kids).toHaveLength(2);
  expect(kids.map((c) => c.label)).toEqual(['keeper one', 'keeper two']);
  expect(kids.map((c) => c.kind)).toEqual(['subagent', 'task']);
  expect(kids.map((c) => c.spawnedBy)).toEqual(['person', 'model']);
  expect(kids.map((c) => c.task)).toEqual(['watch one', 'watch two']);
  expect(kids.map((c) => c.queue.map((q) => q.text))).toEqual([['one keeps this'], ['two keeps this']]);
  // The model's history of each child is what its next turn replays.
  expect(kids[0]!.api as unknown[]).toEqual(saved[0]!.messages as unknown[]);
  expect(kids[1]!.api as unknown[]).toEqual(saved[1]!.messages as unknown[]);
  // A rebuilt child is a child of its own — the saved objects are never shared.
  expect(kids[0]).not.toBe(keeperA);
  expect(kids[1]).not.toBe(keeperB);

  // One `tell` wakes exactly one: the child the model owns, and no other.
  const refused = kids[0]!.receive('wake one', 'model');
  expect('refused' in refused && refused.refused).toContain('the person started it');
  const mark = model.requests.length;
  expect(kids[1]!.receive('wake two', 'model')).toEqual({ sent: 'started' });
  // The wake turn and then its kept queue, which rides the same wake (the wake-set rule).
  await rig.until(() => kids[1]!.idle && kids[1]!.queue.length === 0 && kids[1]!.lastAnswer() === 'two keeps this back', 5_000);
  const woke = model.requests.slice(mark);
  expect(woke.filter((r) => system(r).includes('watch two'))).toHaveLength(2);
  expect(woke.filter((r) => system(r).includes('watch one'))).toHaveLength(0);
  expect(kids[0]!.idle).toBe(true);
  expect(kids[0]!.queue.map((q) => q.text)).toEqual(['one keeps this']);

  // A second saved session carries none of these children.
  const other = rig.fresh();
  keepPersonWork(other, 'other chat');
  other.save();
  expect(rig.sessionFile(other.sessionId!)!.children).toBeUndefined();
});

// (b) Sleeping is idle in the host's bookkeeping: with only sleeping children the
// conversation is quiescent, the daemon's busy words are empty, and leaving it parks it
// (put away) instead of holding its lock under routines sleep.
test('a session with only sleeping children parks — quiescent is true and nothing is running', async () => {
  const model = new ScriptedModel();
  const one = model.when((req) => system(req).includes("The person's task: nap"));
  one.script([{ text: 'done' }]);
  const rig = conversationRig(model, {});
  const session = rig.conv;
  keepPersonWork(session, 'go');
  const child = started(rig, spec('napper', 'nap'));
  await rig.until(() => child.idle, 5_000);
  expect(rig.registry.quiescent(session)).toBe(true);
  expect(busyWords(rig)).toEqual([]);
  expect(rig.switchTo().outcome).toBe('parked');
  // The park's save carries the sleeping child.
  expect(rig.sessionFile(session.sessionId!)!.children).toHaveLength(1);
});

// (c) A hostile label is one field of the state file: `"line1\nline2"` round-trips as the
// string it is — no newline smuggles a second row into the file or into a rebuilt child.
test('a hostile label round-trips as one field — no injection into the state file', async () => {
  const model = new ScriptedModel();
  const one = model.when((req) => system(req).includes("The person's task: hostile"));
  one.script([{ text: 'hi' }]);
  const rig = conversationRig(model, {});
  const session = rig.conv;
  keepPersonWork(session, 'go');
  const child = started(rig, spec('line1\nline2 · look', 'hostile'));
  await rig.until(() => child.idle, 5_000);
  session.save();
  const id = session.sessionId!;
  const raw = fs.readFileSync(path.join(homeIn(rig.sessionsDir!, id), `${id}.json`), 'utf8');
  expect(raw.includes('line1\nline2')).toBe(false); // the newline is escaped — the file gains no line
  expect(rig.sessionFile(id)!.children![0]!.label).toBe('line1\nline2 · look');
  const opened = rig.open(id);
  expect([...opened.children][0]!.label).toBe('line1\nline2 · look');
});
