// The pieces a stop of a child rests on: how a result reads, and how a queued run is given
// up again. A subtree pause journals every descendant it stops (they stay live-asleep).
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scheduleChild } from '../child-schedule.ts';
import type { Conversation } from '../conversation.ts';
import { STOPPED_EMPTY, childResultBody, childResultText, type ChildSpec } from '../conversation-types.ts';
import { ConversationRegistry } from '../registry.ts';
import { closeRigs, conversationRig, type Rig } from '../../__tests__/helpers/conversation';
import { ScriptedModel, type RecordedRequest } from '../../__tests__/helpers/scripted';

const realFetch = globalThis.fetch;
const made: ConversationRegistry[] = [];
afterEach(() => {
  globalThis.fetch = realFetch;
  closeRigs();
  for (const r of made.splice(0)) { r.flushAll(); for (const c of r.live()) c.close('exit'); }
});

test('a stopped result reads `<label> stopped:` and the text it had, or that it said nothing; finished and failed keep their heads', () => {
  expect(childResultText('w', { outcome: 'stopped', text: 'half an answer' })).toBe('w stopped:\nhalf an answer');
  expect(childResultText('w', { outcome: 'stopped', text: '' })).toBe(`w stopped:\n${STOPPED_EMPTY}`);
  expect(childResultBody({ outcome: 'stopped', text: '' })).toBe('nothing said yet');
  expect(childResultText('w', { outcome: 'answer', text: 'ok' })).toBe('w finished:\nok');
  expect(childResultText('w', { outcome: 'failed', text: '', error: 'boom' })).toBe('w failed:\nboom\ntell w continue — the child sleeps with its history; close w ends it');
});

test('a delivered result names the loop as it names a limit — one clause, only when the turn looped', () => {
  expect(childResultText('w', { outcome: 'answer', text: 'ok', looped: 405 })).toBe(
    'w finished:\nok\nthe answer was looping (405 chars dropped) — the loop is not kept in the model\'s history',
  );
  // Nothing said of a turn that did not loop, and the clause never hides the limit's.
  expect(childResultText('w', { outcome: 'answer', text: 'ok' })).toBe('w finished:\nok');
  expect(childResultBody({ outcome: 'limit', text: 'ok', looped: 405, limit: { rounds: 3, lastStep: 'datetime {}' } })).toBe(
    'ok\nstopped after 3 rounds — last: datetime {}\nthe answer was looping (405 chars dropped) — the loop is not kept in the model\'s history',
  );
});

test('`admit` hands back what gives the place up: true while queued, false once it started', async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-dequeue-')));
  const config: Record<string, unknown> = { ai: {}, memory: { file: path.join(home, 'm.json') }, workspace: { dir: path.join(home, 'p') }, shell: { roots: [home] }, sessions: { maxRunning: 2 } };
  const r = new ConversationRegistry({ config: () => config, services: () => ({}), notify: () => {}, sessionsDir: () => path.join(home, 's'), canAsk: true });
  made.push(r);
  let release!: () => void;
  const ran: string[] = [];
  const first = r.children.admit(async () => { ran.push('first'); await new Promise<void>((res) => { release = res; }); });
  const second = r.children.admit(async () => { ran.push('second'); });
  expect(r.children.backgroundCount()).toBe(2);
  expect(second()).toBe(true);
  expect(second()).toBe(false);
  expect(first()).toBe(false);
  expect(r.children.backgroundCount()).toBe(1);
  release();
  await new Promise((res) => setTimeout(res, 10));
  expect(ran).toEqual(['first']);
  expect(r.children.backgroundCount()).toBe(0);
});

test('a stop before the delay ends takes the child out of the schedule and settles it once; after it began there is nothing to take out', async () => {
  const trace: string[] = [];
  const slots = {
    arm: () => { trace.push('arm'); }, disarm: () => { trace.push('disarm'); }, cancelArmed: () => {},
    admit: (run: () => Promise<void>) => { trace.push('admit'); void run(); return () => false; },
    backgroundCount: () => 0, running: () => 0,
  };
  const child = { on: () => () => {} } as { on: () => () => void; leaveSchedule?: () => boolean; delayedUntil?: number | null };
  const toasts: string[] = [];
  scheduleChild({ kind: 'subagent', label: 'z', prompt: 'p', by: 'person' }, 60_000, {
    startChild: () => ({
      child: child as never,
      run: async () => { trace.push('run'); return { outcome: 'stopped', text: '' }; },
      armed: () => { trace.push('armed'); }, fired: () => { trace.push('fired'); },
    }),
    slots: slots as never, showMessage: (m) => toasts.push(m),
  });
  expect(child.delayedUntil).toBeGreaterThan(Date.now() + 50_000);
  expect(child.leaveSchedule!()).toBe(true);
  await new Promise((res) => setTimeout(res, 10));
  expect(trace).toEqual(['armed', 'arm', 'disarm', 'fired', 'run']);
  expect(toasts).toEqual(['■ z stopped']);
  expect(child.leaveSchedule!()).toBe(false);
});

// A child scheduled through the host's slots, its delay the caller's: the run begins at
// once with no delay, and an armed one waits for it (`leaveSchedule` takes it out).
function scheduled(rig: Rig, s: ChildSpec, from: Conversation, delayMs = 0): Conversation {
  let root: Conversation = from;
  while (root.parent) root = root.parent;
  const r = scheduleChild(s, delayMs, {
    startChild: (sp) => from.startChild(sp, root.ensureSessionId()),
    slots: rig.registry.children,
    showMessage: rig.services.showMessage, pushLog: rig.services.pushLog, notify: () => {},
  });
  if ('refused' in r) throw new Error(`refused: ${r.refused}`);
  return r.child;
}

const systemOf = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const sub = (label: string, prompt: string): ChildSpec => ({ kind: 'subagent', label, prompt, by: 'model' });

test('stopping a parent journals each descendant; they stay addressable', async () => {
  // rig.conv (the tree's owner) -> parent (working) -> a (working) -> a-1 (working), a-2 (delayed).
  const PARENT_PARTIAL = 'own work, kept';
  const A_PARTIAL = 'review notes so far';
  const A1_PARTIAL = 'deep dig so far';
  const model = new ScriptedModel();
  const leg = (task: string, partial: string) =>
    model.when((req) => JSON.stringify(req.messages).includes(`The person's task: ${task}`) && (req as { stream?: boolean }).stream === true)
      .script([{ text: partial }, { hold: true }]);
  leg('watch the tree', PARENT_PARTIAL);
  leg('work the tree', A_PARTIAL);
  leg('help the tree', A1_PARTIAL);
  const rig = conversationRig(model, { ai: { subagentDepth: 4, backgroundFollowUp: false } });
  rig.conv.keepPersonWork('go');
  const parent = scheduled(rig, sub('parent', 'watch the tree'), rig.conv);
  const a = scheduled(rig, sub('a', 'work the tree'), parent);
  const a1 = scheduled(rig, sub('a-1', 'help the tree'), a);
  const a2 = scheduled(rig, sub('a-2', 'later help'), a, 60_000);
  await rig.until(() => parent.busy && a.busy && a1.busy);
  await rig.until(() => parent.roundText.includes(PARENT_PARTIAL) && a.roundText.includes(A_PARTIAL) && a1.roundText.includes(A1_PARTIAL));

  parent.stopSubtree('/subagent stop', 'model');
  await rig.until(() => parent.idle && a.idle && a1.idle && a2.idle);

  // The owner journal carries one line per descendant, naming it, the parent it stopped
  // with and the partial its aborted turn kept — the delayed one with no partial clause.
  // The lines land as each aborted run unwinds (the delayed one at once), so order is
  // read sorted.
  const stopped = rig.journal().filter((e) => e.t === 'row' && e.role === 'note').map((e) => String(e.text ?? '')).filter((t) => t.includes(' stopped with ')).sort();
  expect(stopped).toEqual([
    `a stopped with parent — partial kept: ${A_PARTIAL.length} chars`,
    `a-1 stopped with a — partial kept: ${A1_PARTIAL.length} chars`,
    'a-2 stopped with a',
  ]);
  // The parent's own pause row — the tree-wide line — is still here, as today.
  expect(rig.journal().some((e) => e.t === 'subagent' && e.label === 'parent' && e.event === 'end' && e.outcome === 'stopped' && e.asleep === true)).toBe(true);

  // Nothing was released: no paused descendant landed in any endedChildren.
  const ended = [...rig.conv.endedChildren, ...parent.endedChildren, ...a.endedChildren].map((e) => e.label);
  expect(ended).toEqual([]);

  // They are still live children of their own parents, addressable by key, asleep.
  expect(rig.conv.nodeByKey(a.key)).toBe(a);
  expect(rig.conv.nodeByKey(a1.key)).toBe(a1);
  expect(rig.conv.nodeByKey(a2.key)).toBe(a2);
  expect(a.runningChildren().map((r) => [r.label, r.status] as const)).toEqual([['a-1', 'idle'], ['a-2', 'idle']]);

  // The saved session keeps the whole sleeping subtree.
  expect(rig.registry.quiescent(rig.conv)).toBe(true);
  rig.conv.save();
  const saved = rig.sessionFile(rig.conv.sessionId!)!.children!;
  expect(saved.map((c) => c.label)).toEqual(['parent']);
  const savedA = (saved[0] as unknown as { children?: Array<{ label: string; children?: Array<{ label: string }> }> }).children!;
  expect(savedA.map((c) => c.label)).toEqual(['a']);
  expect(savedA[0]!.children!.map((c) => c.label)).toEqual(['a-1', 'a-2']);

  // Their own sub-journals carry their end rows, as today: a's file tells a-1 and a-2's
  // pause rows, and the aborted turns of a and a-1 end with their stop in their own files.
  const aFile = rig.subJournal('a');
  expect(aFile.some((e) => e.t === 'subagent' && e.label === 'a-1' && e.event === 'end' && e.outcome === 'stopped')).toBe(true);
  expect(aFile.some((e) => e.t === 'subagent' && e.label === 'a-2' && e.event === 'end' && e.outcome === 'stopped')).toBe(true);
  expect(aFile.some((e) => e.t === 'end' && typeof e.stopped === 'string')).toBe(true);
  expect(rig.subJournal('a-1').some((e) => e.t === 'end' && typeof e.stopped === 'string')).toBe(true);
});
