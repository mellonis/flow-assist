// The screen's handle on a conversation (`src/runtime/chat-target.ts`): an id, the fields
// the push carries, and methods that are BrainClient verbs. A target holds no live object
// of the brain's, which is what lets the screen draw and answer over a socket.
import fs from 'node:fs';
import { expect, test } from 'bun:test';
import { ChatTarget } from '../chat-target';
import type { BrainClient, ChildDraw, ContextData, ConvDraw, StartChildSpec, WriteOutcome } from '../../server/protocol';
import { emptyDraw } from '../../server/protocol';

const child = (label: string): ChildDraw => ({ node: `n-${label}`, label, path: [label], ask: null, rows: [] });

const drawWith = (children: ChildDraw[] = [child('maker')]): ConvDraw => ({
  ...emptyDraw('desk'),
  sessionId: 'sess-1',
  title: 'A named session',
  project: '/p/app',
  model: 'scripted',
  modelSet: 'scripted',
  effort: 'high',
  effortSet: 'high',
  canStop: true,
  summary: 'the handoff',
  usage: { promptTokens: 120, completionTokens: 30 },
  segmentStartedAt: 1_700_000_000_000,
  images: [1, 2],
  children,
});

type Verb = (id: string, ...args: unknown[]) => Promise<unknown>;

// A BrainClient that answers every verb the target uses, recording each call: the target
// is tested against the verbs' contract, never a live brain.
const VERBS = [
  'send', 'enqueue', 'stop', 'answerConfirm', 'answerAsk', 'setQuestion', 'answerQuestion', 'stepParentAsk',
  'setAutoMode', 'askConfirm', 'askUser', 'note', 'usage', 'compact', 'btw', 'markRead', 'attachImage', 'setCwd',
  'setModel', 'setEffort', 'context', 'memory', 'forgetMemory', 'acceptMemory', 'engine',
  'startChild', 'tellChild', 'stopChild', 'shell', 'jobs', 'killJob', 'pushPrompt', 'takeBackLast',
  'restoreQueue', 'holdQueue', 'releaseQueue', 'fork', 'close', 'persist', 'newSession', 'sessions', 'rename',
] as const;

function fakeBrain(over: Partial<Record<string, Verb>> = {}) {
  const calls: Array<{ verb: string; args: unknown[] }> = [];
  let draw = drawWith();
  let listener: (() => void) | null = null;
  let gate: { promise: Promise<void>; release: () => void } | null = null;
  const answers: Record<string, unknown> = {
    send: true, markRead: { ok: true }, attachImage: { ok: true, n: 3 }, startChild: { ok: true, node: 'n-child' },
    usage: 'this session: 120 prompt + 30 completion tokens',
    context: { reading: { used: 1, window: 2, ratio: 0.5, measured: true, parts: [] }, stubbed: 0, recalled: 0 },
    memory: { global: [], project: [], projectLabel: '~/p/app' },
    takeBackLast: { ok: true, text: null }, restoreQueue: { ok: true, texts: [] },
    newSession: { id: 'fresh-1' }, sessions: [], jobs: [], fork: { ok: true, id: 'branch-1' },
    engine: { plan: [], prompts: [], queue: [], autoMode: 'ask', shellCwd: '/p/app' },
    answerConfirm: { ok: 'applied' }, answerAsk: { ok: 'applied' }, setQuestion: { ok: 'applied' },
    answerQuestion: { ok: 'applied' }, stepParentAsk: { ok: 'applied' }, askConfirm: true,
    askUser: { answers: [] },
  };
  const verb = (name: string, fallback: unknown): Verb => async (...args) => {
    calls.push({ verb: name, args });
    if (gate) await gate.promise;
    const overridden = over[name];
    return overridden ? overridden(...args) : (name in answers ? answers[name] : fallback ?? { ok: true });
  };
  const client: Record<string, unknown> = {
    connection: 'up',
    snapshot: () => ({ conversations: [] }),
    subscribe: (fn: () => void) => { listener = fn; return () => { listener = null; }; },
    draw: () => draw,
    attach: async () => ({ conversations: [], rows: [] }),
    events: () => () => {},
  };
  for (const name of VERBS) client[name] = verb(name, { ok: true });
  return {
    client: client as unknown as BrainClient,
    calls,
    // A push: the new screen, then the subscribers' word that it arrived.
    push(next: ConvDraw) { draw = next; listener?.(); },
    hold() {
      let release!: () => void;
      const promise = new Promise<void>((r) => { release = r; });
      gate = { promise, release };
      return () => { gate = null; release(); };
    },
    listening: () => listener !== null,
  };
}

test('a chat target reads the fields the push carries', () => {
  const brain = fakeBrain();
  const target = new ChatTarget(brain.client, 'desk');
  expect({
    sessionId: target.sessionId,
    title: target.title,
    project: target.project,
    model: target.model,
    modelSet: target.modelSet,
    effort: target.effort,
    effortSet: target.effortSet,
    summary: target.summary,
    usage: target.usage,
    segmentStartedAt: target.segmentStartedAt,
    images: target.images,
    canStop: target.canStop,
  }).toEqual({
    sessionId: 'sess-1',
    title: 'A named session',
    project: '/p/app',
    model: 'scripted',
    modelSet: 'scripted',
    effort: 'high',
    effortSet: 'high',
    summary: 'the handoff',
    usage: { promptTokens: 120, completionTokens: 30 },
    segmentStartedAt: 1_700_000_000_000,
    images: [1, 2],
    canStop: true,
  });
  target.dispose();
});

test('a field the brain has not answered has no value: the target never invents one', () => {
  const brain = fakeBrain();
  brain.push({ ...emptyDraw('desk') });
  const target = new ChatTarget(brain.client, 'desk');
  expect({
    sessionId: target.sessionId,
    title: target.title,
    project: target.project,
    model: target.model,
    modelSet: target.modelSet,
    effort: target.effort,
    effortSet: target.effortSet,
    summary: target.summary,
    usage: target.usage,
    segmentStartedAt: target.segmentStartedAt,
    images: target.images,
    canStop: target.canStop,
  }).toEqual({
    sessionId: undefined,
    title: undefined,
    project: undefined,
    model: undefined,
    modelSet: undefined,
    effort: undefined,
    effortSet: undefined,
    summary: undefined,
    usage: undefined,
    segmentStartedAt: undefined,
    images: undefined,
    canStop: false,
  });
  target.dispose();
});

test('a chat target hydrates its children from the push, never from a call', () => {
  const brain = fakeBrain();
  const target = new ChatTarget(brain.client, 'desk');
  expect(target.child('n-maker')?.label).toBe('maker');
  expect(target.children.map((c) => c.label)).toEqual(['maker']);

  const grown = child('maker');
  brain.push(drawWith([{ ...grown, rows: [{ role: 'assistant', content: 'the answer' }] }, child('tester')]));
  expect(target.children.map((c) => c.label)).toEqual(['maker', 'tester']);
  expect(target.child('n-maker')?.rows).toHaveLength(1);
  target.dispose();
});

test('a chat target’s methods are the brain’s verbs, and their answers are the brain’s', async () => {
  const brain = fakeBrain();
  const target = new ChatTarget(brain.client, 'desk');
  const spec: StartChildSpec = { kind: 'subagent', label: 'helper', prompt: 'do it', journalLine: '/subagent do it', writes: 'ask', autoMode: 'reads' };

  expect(await target.note('now in /p/app')).toEqual({ ok: true });
  // Its answer is always a string — the busy table resolves every terminal case into one
  // — and it names this target's id like every verb does.
  expect(await target.usageBlock('')).toBe('this session: 120 prompt + 30 completion tokens');
  expect(await target.compact()).toEqual({ ok: true });
  expect(await target.btw('what changed?')).toEqual({ ok: true });
  expect(await target.markSeen()).toEqual({ ok: true });
  expect(await target.attachImage('/p/app/shot.png')).toEqual({ ok: true, n: 3 });
  expect(await target.startChild(spec)).toEqual({ ok: true, node: 'n-child' });
  expect(await target.tellChild('n-child', 'one more thing')).toEqual({ ok: true });
  expect(await target.stopChild('n-child')).toEqual({ ok: true });
  expect(await target.setModel('other-model')).toEqual({ ok: true });
  expect(await target.setEffort('low')).toEqual({ ok: true });
  expect((await target.context()) as ContextData).toMatchObject({ stubbed: 0, recalled: 0 });
  expect(await target.send('a question')).toBe(true);
  expect(await target.rename('a better name')).toEqual({ ok: true });
  expect(await target.close('park')).toEqual({ ok: true });
  expect(await target.persist()).toEqual({ ok: true });
  expect(await target.fork('fork')).toEqual({ ok: true, id: 'branch-1' });
  expect(await target.sessions()).toEqual([]);
  expect(await target.newSession({ prompts: ['a question'] })).toEqual({ id: 'fresh-1' });
  expect(await target.setAutoMode('reads')).toEqual({ ok: true });
  expect(await target.answerConfirm(true)).toEqual({ ok: 'applied' });
  expect(await target.answerQuestion({ questions: [], index: 0, drafts: [], answers: [], done: true, cancelled: false })).toEqual({ ok: 'applied' });

  // Every verb that names a conversation names this target's id; `newSession` and
  // `sessions` are the one-off reads that name none (they speak of the brain's list).
  const named = brain.calls.filter((c) => c.verb !== 'newSession' && c.verb !== 'sessions');
  expect(new Set(named.map((c) => c.args[0]))).toEqual(new Set(['desk']));
  // …and the child's start carries the WHOLE spec and no bookkeeping beside it — the
  // slot, the schedule and the journal line are the brain's.
  expect(brain.calls.find((c) => c.verb === 'startChild')?.args).toEqual(['desk', spec]);
  target.dispose();
});

test('a reply for a target the screen has left is dropped, never applied', async () => {
  const brain = fakeBrain();
  const target = new ChatTarget(brain.client, 'desk');
  const release = brain.hold();
  const pending = target.note('said into a session the screen is leaving');
  // The screen switches: the target it leaves is disposed, and nothing of its reply lands.
  target.dispose();
  release();
  expect(await pending).toBeNull();

  // A REFUSAL is a reply too: a brain's rejection arriving after the screen left is
  // dropped with the answer …
  const broken = fakeBrain({ note: () => Promise.reject(new Error('the brain is gone')) });
  const leaving = new ChatTarget(broken.client, 'desk');
  const release2 = broken.hold();
  const late = leaving.note('said into another leaving screen');
  leaving.dispose();
  release2();
  expect(await late).toBeNull();
  // …while one that lands while the screen holds the target is the brain's own error,
  // for the screen to say.
  const held = new ChatTarget(broken.client, 'desk');
  await expect(held.note('said to a screen that stays')).rejects.toThrow('the brain is gone');
  held.dispose();

  // A method called after the switch sends nothing at all.
  const before = brain.calls.length;
  expect(await target.setModel('other-model')).toBeNull();
  expect(brain.calls.length).toBe(before);
});

test('the drop rule covers EVERY verb the class offers, not one case at a time', async () => {
  const brain = fakeBrain();
  const target = new ChatTarget(brain.client, 'desk');
  target.dispose();
  const before = brain.calls.length;
  // Every METHOD on the prototype is a verb or the drop rule's own helper (the fields are
  // getters): after dispose each verb is dropped — it resolves null (the fire-and-forget
  // pair does nothing) and sends nothing. A method added without the drop rule fails
  // this, whatever else pins it.
  const helpers = new Set(['constructor', 'dispose', 'verb', 'adopt']);
  const methods = Object.getOwnPropertyNames(ChatTarget.prototype)
    .filter((name) => !helpers.has(name)
      && typeof Object.getOwnPropertyDescriptor(ChatTarget.prototype, name)?.value === 'function');
  for (const name of methods) {
    const run = (ChatTarget.prototype as unknown as Record<string, () => unknown>)[name]!;
    const got = run.call(target);
    if (got && typeof (got as Promise<unknown>).then === 'function') expect(await got as unknown).toBeNull();
  }
  expect(brain.calls.length).toBe(before);
});

test('the handle is display + every write: its verbs are the screen’s, and the client keeps the transport', () => {
  const source = fs.readFileSync(new URL('../chat-target.ts', import.meta.url), 'utf8');
  const code = source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  // The REAL guarantee is at the top of the file: every import is `import type`, so no
  // runtime edge into the brain's tree exists at all. This regex is a spelling check on
  // top of that guarantee — the file names no live object and no child bookkeeping.
  expect(code).not.toMatch(/\bConversation\b/);
  // A child's slot, its schedule and its journal line stay behind `startChild`.
  expect(code).not.toMatch(/scheduleChild|keepPersonWork|ChildSlots|journalLine/);
});
