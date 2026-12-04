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
  effort: 'high',
  summary: 'the handoff',
  usage: { promptTokens: 120, completionTokens: 30 },
  segmentStartedAt: 1_700_000_000_000,
  images: [1, 2],
  children,
});

type Verb = (id: string, ...args: unknown[]) => Promise<unknown>;

// A BrainClient that answers every verb the target uses, recording each call: the target
// is tested against the verbs' contract, never a live brain.
function fakeBrain(over: Partial<Record<'note' | 'compact' | 'btw' | 'markRead' | 'attachImage' | 'startChild' | 'tellChild' | 'stopChild' | 'setModel' | 'setEffort' | 'context', Verb>> = {}) {
  const calls: Array<{ verb: string; args: unknown[] }> = [];
  let draw = drawWith();
  let listener: (() => void) | null = null;
  let gate: { promise: Promise<void>; release: () => void } | null = null;
  const verb = (name: string, answer: unknown): Verb => async (id, ...args) => {
    calls.push({ verb: name, args: [id, ...args] });
    if (gate) await gate.promise;
    const overridden = over[name as keyof typeof over];
    return overridden ? overridden(id, ...args) : answer;
  };
  const client = {
    connection: 'up',
    snapshot: () => ({ conversations: [] }),
    subscribe: (fn: () => void) => { listener = fn; return () => { listener = null; }; },
    draw: () => draw,
    attach: async () => ({ conversations: [], rows: [] }),
    events: () => () => {},
    note: verb('note', { ok: true }),
    compact: verb('compact', { ok: true }),
    btw: verb('btw', { ok: true }),
    markRead: verb('markRead', { ok: true }),
    attachImage: verb('attachImage', { ok: true, n: 3 }),
    startChild: verb('startChild', { ok: true, node: 'n-child' }),
    tellChild: verb('tellChild', { ok: true }),
    stopChild: verb('stopChild', { ok: true }),
    setModel: verb('setModel', { ok: true }),
    setEffort: verb('setEffort', { ok: true }),
    context: verb('context', { reading: { used: 1, window: 2, ratio: 0.5, measured: true, parts: [] }, stubbed: 0, recalled: 0 }),
  } as unknown as BrainClient;
  return {
    client,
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
    effort: target.effort,
    summary: target.summary,
    usage: target.usage,
    segmentStartedAt: target.segmentStartedAt,
    images: [...target.images],
  }).toEqual({
    sessionId: 'sess-1',
    title: 'A named session',
    project: '/p/app',
    model: 'scripted',
    effort: 'high',
    summary: 'the handoff',
    usage: { promptTokens: 120, completionTokens: 30 },
    segmentStartedAt: 1_700_000_000_000,
    images: [1, 2],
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

  // Every verb names this target's id; the child's start carries the WHOLE spec and no
  // bookkeeping beside it — the slot, the schedule and the journal line are the brain's.
  expect(brain.calls).toEqual([
    { verb: 'note', args: ['desk', 'now in /p/app'] },
    { verb: 'compact', args: ['desk'] },
    { verb: 'btw', args: ['desk', 'what changed?'] },
    { verb: 'markRead', args: ['desk'] },
    { verb: 'attachImage', args: ['desk', '/p/app/shot.png'] },
    { verb: 'startChild', args: ['desk', spec] },
    { verb: 'tellChild', args: ['desk', 'n-child', 'one more thing'] },
    { verb: 'stopChild', args: ['desk', 'n-child'] },
    { verb: 'setModel', args: ['desk', 'other-model'] },
    { verb: 'setEffort', args: ['desk', 'low'] },
    { verb: 'context', args: ['desk'] },
  ]);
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

  // A method called after the switch sends nothing at all.
  const before = brain.calls.length;
  expect(await target.setModel('other-model')).toBeNull();
  expect(brain.calls.length).toBe(before);
});

test('a chat target names no live object and no child bookkeeping: it is a client of verbs', () => {
  const source = fs.readFileSync(new URL('../chat-target.ts', import.meta.url), 'utf8');
  const code = source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  // The compile-time pin: the handle speaks the wire's types and never the brain's object.
  expect(code).not.toMatch(/\bConversation\b/);
  // A child's slot, its schedule and its journal line stay behind `startChild`.
  expect(code).not.toMatch(/scheduleChild|keepPersonWork|ChildSlots|journalLine/);
});
