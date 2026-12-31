// A sleeping child rides its session's state file (subagent-control, Task 6): just as a
// busy session is never put away, a child whose subtree runs is no saved state — a
// sleeping one is saved whole (`SavedChild`) and the next open rebuilds it under the
// restored conversation, where one `receive` wakes it. Sleeping counts as idle in the
// host's bookkeeping: it blocks no park and no `serve --stop` busy word.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scheduleChild } from '../assistant/child-schedule.ts';
import { Conversation } from '../assistant/conversation.ts';
import type { ChildSpec } from '../assistant/conversation-types.ts';
import { keepPersonWork } from '../assistant/conversation-session.ts';
import { SESSION_VERSION, newSessionId, type Session } from '../assistant/sessions.ts';
import { fakeDeps } from '../assistant/__tests__/conversation-deps.ts';
import { busyFacts, workInFlight } from '../server/busy-work.ts';
import { ScriptedModel, type RecordedRequest } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';
import { homeIn } from './helpers/session-files';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); });

// The frame a queued line goes out under, pinned byte for byte (`frameSteered`, the
// previous-turn variant in ../assistant/conversation-types.ts): the sender's own words
// first, then the opening line that says whose they are, then the rules, then `]`.
const STEER_RULES = ` - guidance or correction: fold it into the goal of this turn and keep working;
   no separate answer is needed.
 - a question about plans, reasons or state: answer it here briefly, then keep
   working — unless your answer is what the person is weighing: end the turn and
   wait for them.
 - "stop", or a new task meant instead of this one: end the turn.]`;
// The parent model's queued words: framed as the model's, never the person's.
const MODEL_QUEUED_FRAME = `two keeps this\n\n[From the model of the conversation that started you — its words, not the person's, queued while a turn ran.\n${STEER_RULES}`;
// The person's own queued words: the person's frame, never the model's.
const PERSON_QUEUED_FRAME = `one keeps this\n\n[Written while the previous turn was running — queued, and it goes out now.\n${STEER_RULES}`;

const system = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
// The last user message of a request — the wake's own line, or the queued message whose
// turn it is (restored children replay their history ahead of it).
const lastUser = (req: RecordedRequest): string => String(req.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');
const spec = (label: string, prompt: string, over: Partial<ChildSpec> = {}): ChildSpec => ({ kind: 'subagent', label, prompt, by: 'model', ...over });
// A child, scheduled through the host's slots with no delay, as a slash command does it.
// Its journal lines go to the session at the root of its tree.
function started(rig: Rig, s: ChildSpec, from: Conversation = rig.conv) {
  let root: Conversation = from;
  while (root.parent) root = root.parent;
  const r = scheduleChild(s, 0, {
    startChild: (sp) => from.startChild(sp, root.ensureSessionId()),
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
  const one = model.when((req) => JSON.stringify(req.messages).includes("The person's task: watch one"));
  one.script([{ hold: true }], [{ text: 'one woke' }], [{ text: 'one keeps this back' }]); // the held run, its wake turn, and its kept queue riding it
  const two = model.when((req) => JSON.stringify(req.messages).includes('Task: watch two'));
  two.script([{ hold: true }], [{ text: 'two woke' }], [{ text: 'two keeps this back' }]); // the held run, the wake turn, and its kept queue riding it
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  const session = rig.conv;
  keepPersonWork(session, 'go');
  const keeperA = started(rig, spec('keeper one', 'watch one', { by: 'person' }));
  const keeperB = started(rig, { kind: 'task', label: 'keeper two', prompt: 'watch two', by: 'model' });
  await rig.until(() => one.held && two.held, 5_000);
  // What waits in a working child's queue rides its next wake — and the pause keeps it.
  // One of each sender: the person's own, and their model's (`by` rides the save).
  expect(keeperA.receive('one keeps this')).toEqual({ sent: 'queued' });
  expect(keeperB.receive('two keeps this', 'model')).toEqual({ sent: 'queued' });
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
  // The state file's shape, exactly: a subagent's row carries its journal id, a task's
  // does not (its lines go to the journal above) — the same eight keys, extended only by
  // `subJournalId` here and by `children` where a row holds a sleeping subtree.
  expect(Object.keys(saved[0]!).sort()).toEqual(['by', 'key', 'kind', 'label', 'messages', 'model', 'queue', 'subJournalId', 'task']);
  expect(Object.keys(saved[1]!).sort()).toEqual(['by', 'key', 'kind', 'label', 'messages', 'model', 'queue', 'task']);
  expect(saved.map((r) => r.label)).toEqual(['keeper one', 'keeper two']);
  expect(saved.map((r) => r.kind)).toEqual(['subagent', 'task']);
  expect(saved.map((r) => r.by)).toEqual(['person', 'model']);
  expect(saved.map((r) => r.task)).toEqual(['watch one', 'watch two']);
  // The queue keeps WHO wrote each waiting line — the frame the wake reads it under.
  expect(saved.map((r) => r.queue as unknown)).toEqual([[{ text: 'one keeps this', by: 'person' }], [{ text: 'two keeps this', by: 'model' }]]);
  expect(saved.map((r) => r.key)).toEqual([keeperA.key, keeperB.key]);
  expect((saved[0] as unknown as Record<string, unknown>).subJournalId).toBe(keeperA.subJournalId);
  expect(saved[0]!.messages.length).toBeGreaterThan(0);

  const reqBeforeOpen = model.requests.length;
  const opened = rig.open(session.sessionId!);
  const kids = [...opened.children];
  expect(kids).toHaveLength(2);
  // Rebuilding runs no turn of its own.
  expect(model.requests.length).toBe(reqBeforeOpen);
  expect(kids.map((c) => c.label)).toEqual(['keeper one', 'keeper two']);
  expect(kids.map((c) => c.kind)).toEqual(['subagent', 'task']);
  expect(kids.map((c) => c.spawnedBy)).toEqual(['person', 'model']);
  expect(kids.map((c) => c.task)).toEqual(['watch one', 'watch two']);
  expect(kids.map((c) => [...c.queue] as unknown)).toEqual([[{ text: 'one keeps this', by: 'person' }], [{ text: 'two keeps this', by: 'model' }]]);
  // The model's history of each child is what its next turn replays — the ORIGINAL
  // history, head and tail of it, never a re-told stand-in.
  for (const [kid, was] of [[kids[0]!, keeperA], [kids[1]!, keeperB]] as const) {
    expect(kid.api).toHaveLength(was.api.length);
    expect(kid.api.at(0)).toEqual(was.api.at(0));
    expect(kid.api.at(-1)).toEqual(was.api.at(-1));
    expect(kid.api as unknown[]).toEqual(saved[kid === kids[0] ? 0 : 1]!.messages as unknown[]);
  }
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
  expect(woke.filter((r) => JSON.stringify(r.messages).includes('watch two'))).toHaveLength(2);
  expect(woke.filter((r) => JSON.stringify(r.messages).includes('watch one'))).toHaveLength(0);
  expect(kids[0]!.idle).toBe(true);
  expect(kids[0]!.queue.map((q) => q.text)).toEqual(['one keeps this']);
  // The queued line the model wrote rides its wake framed as the model's words, never
  // with the person's frame.
  const modelQueued = woke.find((r) => lastUser(r).startsWith('two keeps this'));
  expect(modelQueued).toBeDefined();
  expect(lastUser(modelQueued!)).toBe(MODEL_QUEUED_FRAME);

  // The mirror: the person's own queued line keeps the person's frame and never the
  // model's — its own wake, second only to the one above.
  const mark2 = model.requests.length;
  expect(kids[0]!.receive('wake one now')).toEqual({ sent: 'started' });
  await rig.until(() => kids[0]!.idle && kids[0]!.queue.length === 0 && kids[0]!.lastAnswer() === 'one keeps this back', 5_000);
  const personQueued = model.requests.slice(mark2).find((r) => lastUser(r).startsWith('one keeps this'));
  expect(personQueued).toBeDefined();
  expect(lastUser(personQueued!)).toBe(PERSON_QUEUED_FRAME);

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
  const one = model.when((req) => JSON.stringify(req.messages).includes("The person's task: nap"));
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
  const one = model.when((req) => JSON.stringify(req.messages).includes("The person's task: hostile"));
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

// (d) Sleeping is idle — running work never is. A real background shell (`!cmd &`) beside
// sleeping children makes the conversation unquiescent and the park refuses: the
// registry-park mock's shell claim stands on this real job.
test('a running background shell blocks the park even beside sleeping children', async () => {
  const model = new ScriptedModel();
  const one = model.when((req) => JSON.stringify(req.messages).includes("The person's task: nap"));
  one.script([{ text: 'done' }]);
  const rig = conversationRig(model, {});
  const session = rig.conv;
  keepPersonWork(session, 'go');
  const child = started(rig, spec('napper', 'nap'));
  await rig.until(() => child.idle, 5_000);
  expect(rig.registry.quiescent(session)).toBe(true);
  expect(session.runBackground('sleep 5', 'sleep 5 &')).toBe(true);
  await rig.until(() => session.hasWorkingChildren, 2_000);
  expect(rig.registry.quiescent(session)).toBe(false);
  expect(() => rig.registry.park(session)).toThrow('registry.park: the conversation still has work of its own');
});

// ── the saved tree (ruling 1) ── the file's rows read as data: the shape is pinned key by
// key, never inferred from the reader's own type.
const rowList = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
const rowsOf = (row: Record<string, unknown>): Record<string, unknown>[] => rowList(row.children);
const names = (rows: Record<string, unknown>[]) => rows.map((r) => String(r.label));

// (e) A sleeping TREE rides the session: child → grandchild → great-grandchild, each with
// its own history and its own kept queue, saved and rebuilt whole — `quiescent` true at
// both ends of the round trip.
test('a three-deep sleeping tree round-trips whole: every level keeps its label, owner, task, history and queue', async () => {
  const model = new ScriptedModel();
  const one = model.when((req) => JSON.stringify(req.messages).includes("The person's task: deep one"));
  one.script([{ hold: true }], [{ text: 'one back' }]);
  const two = model.when((req) => JSON.stringify(req.messages).includes('Task: deep two'));
  two.script([{ hold: true }], [{ text: 'two back' }]);
  const three = model.when((req) => JSON.stringify(req.messages).includes("The person's task: deep three"));
  three.script([{ hold: true }], [{ text: 'three back' }]);
  const rig = conversationRig(model, { inbox: true, ai: { subagentDepth: 3, backgroundFollowUp: false } });
  const session = rig.conv;
  keepPersonWork(session, 'go');
  const top = started(rig, spec('deep one', 'deep one'));
  await rig.until(() => one.held, 5_000);
  const mid = started(rig, { kind: 'task', label: 'deep two', prompt: 'deep two', by: 'model' }, top);
  await rig.until(() => two.held, 5_000);
  const low = started(rig, spec('deep three', 'deep three', { by: 'person' }), mid);
  await rig.until(() => three.held, 5_000);
  expect(low.receive('three keeps this')).toEqual({ sent: 'queued' });
  expect(mid.receive('two keeps this')).toEqual({ sent: 'queued' });
  expect(top.receive('one keeps this')).toEqual({ sent: 'queued' });
  low.stopSubtree('/subagent stop');
  mid.stopSubtree('/subagent stop');
  top.stopSubtree('/subagent stop');
  await rig.until(() => top.idle && mid.idle && low.idle, 5_000);
  expect(rig.registry.quiescent(session)).toBe(true);
  session.save();
  const topRow = rowList(rig.sessionFile(session.sessionId!)!.children)[0]!;
  // The keys pin, extended additively: `children` where a row holds a subtree,
  // `subJournalId` where the node keeps a journal file of its own.
  expect(Object.keys(topRow).sort()).toEqual(['by', 'children', 'key', 'kind', 'label', 'messages', 'model', 'queue', 'subJournalId', 'task']);
  const midRow = rowsOf(topRow)[0]!;
  expect(Object.keys(midRow).sort()).toEqual(['by', 'children', 'key', 'kind', 'label', 'messages', 'model', 'queue', 'task']);
  const lowRow = rowsOf(midRow)[0]!;
  expect(Object.keys(lowRow).sort()).toEqual(['by', 'key', 'kind', 'label', 'messages', 'model', 'queue', 'subJournalId', 'task']);
  expect([topRow.label, midRow.label, lowRow.label]).toEqual(['deep one', 'deep two', 'deep three']);
  expect([topRow.kind, midRow.kind, lowRow.kind]).toEqual(['subagent', 'task', 'subagent']);
  expect([topRow.by, midRow.by, lowRow.by]).toEqual(['model', 'model', 'person']);
  expect([topRow.task, midRow.task, lowRow.task]).toEqual(['deep one', 'deep two', 'deep three']);
  expect([topRow.queue, midRow.queue, lowRow.queue]).toEqual([
    [{ text: 'one keeps this', by: 'person' }], [{ text: 'two keeps this', by: 'person' }], [{ text: 'three keeps this', by: 'person' }],
  ]);
  for (const row of [topRow, midRow, lowRow]) expect(rowList(row.messages).length).toBeGreaterThan(0);

  const opened = rig.open(session.sessionId!);
  expect(rig.registry.quiescent(opened)).toBe(true);
  const a = [...opened.children][0]!;
  const b = [...a.children][0]!;
  const c3 = [...b.children][0]!;
  expect([a.label, b.label, c3.label]).toEqual(['deep one', 'deep two', 'deep three']);
  expect([a.kind, b.kind, c3.kind]).toEqual(['subagent', 'task', 'subagent']);
  expect([a.spawnedBy, b.spawnedBy, c3.spawnedBy]).toEqual(['model', 'model', 'person']);
  expect([a.task, b.task, c3.task]).toEqual(['deep one', 'deep two', 'deep three']);
  expect([a.queue.map((q) => q.text), b.queue.map((q) => q.text), c3.queue.map((q) => q.text)])
    .toEqual([['one keeps this'], ['two keeps this'], ['three keeps this']]);
  expect(a.api.at(-1)).toEqual(top.api.at(-1));
  expect(b.api.at(-1)).toEqual(mid.api.at(-1));
  expect(c3.api.at(-1)).toEqual(low.api.at(-1));
  expect(c3.receive('wake the deep one')).toEqual({ sent: 'started' });
  await rig.until(() => c3.idle, 5_000);
  expect(c3.queue.map((q) => q.text)).toEqual([]);
  expect(a.idle).toBe(true);
  expect(a.queue.map((q) => q.text)).toEqual(['one keeps this']);
});

// (f) A running member ANYWHERE below leaves its whole top row out of the file: a tree
// mid-work is no saved state at any depth.
test('a working great-grandchild keeps its whole top row out of the file and blocks the park', async () => {
  const model = new ScriptedModel();
  const one = model.when((req) => JSON.stringify(req.messages).includes("The person's task: quiet top"));
  one.script([{ text: 'top said' }]);
  const two = model.when((req) => JSON.stringify(req.messages).includes('Task: quiet mid'));
  two.script([{ text: 'mid said' }]);
  const three = model.when((req) => JSON.stringify(req.messages).includes("The person's task: loud low"));
  three.script([{ hold: true }], [{ text: 'low said' }]);
  const rig = conversationRig(model, { inbox: true, ai: { subagentDepth: 3, backgroundFollowUp: false } });
  const session = rig.conv;
  keepPersonWork(session, 'go');
  const top = started(rig, spec('quiet top', 'quiet top'));
  await rig.until(() => top.idle, 5_000);
  const mid = started(rig, { kind: 'task', label: 'quiet mid', prompt: 'quiet mid', by: 'model' }, top);
  await rig.until(() => mid.idle, 5_000);
  const low = started(rig, spec('loud low', 'loud low'), mid);
  await rig.until(() => three.held, 5_000);
  expect([top.idle, mid.idle, low.idle]).toEqual([true, true, false]);
  expect(rig.registry.quiescent(session)).toBe(false);
  session.save();
  expect(names(rowList(rig.sessionFile(session.sessionId!)!.children))).toEqual([]);
  low.stopSubtree('/subagent stop');
  await rig.until(() => low.idle, 5_000);
});

// (g) A saved subtree that does not fit — past the sleeping cap at ANY level — is never
// built half: the row's whole subtree is dropped and the log names it, once.
test('a nested cap refusal drops the whole row\'s subtree and logs it', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-sleep-cap-')));
  const log: string[] = [];
  const c = new Conversation(fakeDeps({ sessionsDir: () => dir, pushLog: (l) => { log.push(l); } }));
  const now = new Date().toISOString();
  const leaf = (i: number) => ({ key: `k${i}`, label: `l${i}`, kind: 'subagent', by: 'model', task: 't', queue: [], messages: [] });
  const lit = {
    version: SESSION_VERSION, id: newSessionId(), title: 'kept', createdAt: now, updatedAt: now,
    messages: [{ role: 'user', content: 'go' }], api: [], summary: '', plan: [], usage: null, prompts: [], draft: '',
    children: [
      { key: 'k0', label: 'wide', kind: 'subagent', by: 'model', task: 'wide', queue: [], messages: [], children: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(leaf) },
      { key: 'kz', label: 'kept one', kind: 'subagent', by: 'model', task: 'kept', queue: [], messages: [] },
    ],
  } as unknown as Session;
  c.applySession(lit, { rev: 0, mtimeMs: 0, size: 0 }, dir);
  // The sibling fits and is built; the wide row and its whole subtree are dropped.
  expect([...c.children].map((ch) => ch.label)).toEqual(['kept one']);
  expect(log.filter((l) => l.includes('wide'))).toHaveLength(1);
  expect(log.filter((l) => l.includes('wide'))[0]).toContain('«wide»');
});
