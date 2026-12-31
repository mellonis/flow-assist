// A subagent's journal: its own file in the root session's `<id>.sub` directory, flat
// whatever the depth, holding everything the conversation holds; the session's journal
// keeps only the `subagent` start and end lines, each with the file's id. A task writes
// its tagged lines into the file of the nearest subagent above it, else the session's.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { scheduleChild } from '../assistant/child-schedule.ts';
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
const spec = (label: string, prompt: string, over: Partial<ChildSpec> = {}): ChildSpec => ({ kind: 'subagent', label, prompt, by: 'person', ...over });

// A subagent of the rig's session, started as a slash command does: from the journal id
// of a row of the person's, which gives the session its id and its home.
function startFrom(rig: Rig, s: ChildSpec, from: Conversation = rig.conv) {
  const id = from.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const started = from.startChild(s, id);
  if ('refused' in started) throw new Error(`refused: ${started.refused}`);
  children.push(started.child);
  return { ...started, id };
}
const scheduled = (rig: Rig, s: ChildSpec) => {
  const id = rig.conv.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const r = scheduleChild(s, 0, {
    startChild: (sp) => rig.conv.startChild(sp, id), slots: rig.registry.children,
    showMessage: rig.services.showMessage, pushLog: rig.services.pushLog, notify: () => {},
  });
  if ('refused' in r) throw new Error(`refused: ${r.refused}`);
  children.push(r.child);
  return r.child;
};
const settled = (rig: Rig) => rig.until(() => rig.registry.children.backgroundCount() === 0, 5_000);
const mode = (p: string) => fs.statSync(p).mode & 0o777;
const kinds = (events: { t: string }[]) => events.map((e) => e.t);

test('a subagent leaves a file under the session\'s .sub: start first, end last, 0600 in a 0700 directory, with its rows, steps and answer', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'looking', tool: 'datetime', args: {} }], [{ text: 'noon' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run, child } = startFrom(rig, spec('clock', 'what time'));
  await run();
  const [j] = rig.subJournals();
  expect(rig.subJournals()).toHaveLength(1);
  expect(j!.id).toBe(child.subJournalId!);
  expect(j!.events[0]).toMatchObject({ t: 'start', id: j!.id, parent: rig.conv.sessionId, root: rig.conv.sessionId, label: 'clock', by: 'person' });
  expect(j!.events.at(-1)!.t).toBe('end');
  expect(j!.events.find((e) => e.t === 'row')).toMatchObject({ role: 'user', text: 'what time' });
  expect(j!.events.find((e) => e.t === 'step')).toMatchObject({ text: 'looking' });
  expect(j!.events.find((e) => e.t === 'answer')).toMatchObject({ text: 'noon' });
  expect(kinds(j!.events)).toContain('call-start');
  expect(kinds(j!.events)).toContain('call');
  expect(mode(j!.file)).toBe(0o600);
  expect(mode(path.dirname(j!.file))).toBe(0o700);
});

test('the session\'s journal keeps exactly the subagent\'s start and answered lines, each with the file\'s id, and none of its calls', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }], [{ text: 'noon' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('clock', 'what time'));
  await run();
  const id = rig.subJournals()[0]!.id;
  const own = rig.journal().filter((e) => e.t !== 'row' && e.t !== 'start');
  expect(own).toMatchObject([
    { t: 'subagent', event: 'start', label: 'clock', id },
    { t: 'subagent', event: 'answered', label: 'clock', outcome: 'answer', id },
  ]);
  expect(own).toHaveLength(2);
});

test('two subagents with one label have two files', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  await startFrom(rig, spec('same', 'first')).run();
  await startFrom(rig, spec('same', 'second')).run();
  const files = rig.subJournals();
  expect(files).toHaveLength(2);
  expect(new Set(files.map((f) => f.id)).size).toBe(2);
  const ids = rig.journal().filter((e) => e.t === 'subagent' && e.event === 'start').map((e) => e.id);
  expect(new Set(ids)).toEqual(new Set(files.map((f) => f.id)));
});

test('a subagent of a subagent lies flat in the root\'s .sub, its parent field naming the middle one', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'inner done' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { child: middle } = startFrom(rig, spec('middle', 'unused'));
  const nested = middle.startChild(spec('inner', 'deep'), '');
  if ('refused' in nested) throw new Error(nested.refused);
  children.push(nested.child);
  await nested.run();
  const files = rig.subJournals();
  expect(files).toHaveLength(2);
  expect(files.every((f) => path.dirname(f.file) === path.dirname(files[0]!.file))).toBe(true);
  const inner = files.find((f) => f.events[0]!.label === 'inner')!;
  expect(inner.events[0]).toMatchObject({ t: 'start', parent: middle.subJournalId, root: rig.conv.sessionId });
  // The inner one's start and answered lines are in the middle one's file, not the session's.
  expect(rig.subJournal('middle').filter((e) => e.t === 'subagent')).toMatchObject([{ event: 'start', label: 'inner', id: inner.id }, { event: 'answered', label: 'inner', id: inner.id }]);
  expect(rig.journal().filter((e) => e.t === 'subagent' && e.label === 'inner')).toEqual([]);
});

test('a task a subagent starts writes its tagged lines into that subagent\'s file, and the session\'s journal hears nothing of it', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'parent job');
  sub.script([{ tool: 'subagent', args: { task: 'child job', label: 'g' } }], [{ text: 'started' }]);
  model.when((req) => JSON.stringify(req.messages).includes('Task: child job')).script([{ tool: 'datetime', args: {} }], [{ text: 'g done' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('s', 'parent job'));
  await run();
  await settled(rig);
  const own = rig.subJournal('s');
  expect(own.filter((e) => e.task === 'g').map((e) => e.t)).toEqual(['call-start', 'call']);
  expect(rig.journal().filter((e) => e.task)).toEqual([]);
  expect(rig.subJournals()).toHaveLength(1);
});

test('paused by the person, the subagent\'s file keeps no closing end: its lines stand where its next close will write', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'by hand');
  sub.script([{ hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const child = scheduled(rig, spec('h', 'by hand'));
  await rig.until(() => sub.held);
  child.stopSubtree('');
  await settled(rig);
  const ends = rig.subJournal('h').filter((e) => e.t === 'end');
  // The turn's own end line stands; no closing end (no `ms`, `stopped: by`) is written
  // while the pause keeps the file open.
  expect(ends.filter((e) => 'ms' in e)).toHaveLength(1);
  expect(ends.filter((e) => !('ms' in e))).toEqual([]);
  expect(rig.journal().find((e) => e.event === 'end')).toMatchObject({ stoppedBy: 'person', id: child.subJournalId });
});

test('stopped by /clear, the file ends `stopped` clear, and the aborted turn adds no end after it', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'cleared');
  sub.script([{ hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const first = rig.conv;
  startFrom(rig, spec('c', 'cleared')).run().catch(() => {});
  await rig.until(() => sub.held);
  first.close('clear');
  sub.release();
  await new Promise((r) => setTimeout(r, 40));
  const own = rig.subJournal('c', first.sessionId);
  expect(own.at(-1)).toMatchObject({ t: 'end', stopped: 'clear' });
  expect(own.filter((e) => e.t === 'end')).toHaveLength(1);
  expect(rig.journal(first.sessionId).find((e) => e.event === 'end')).toMatchObject({ stoppedBy: 'clear' });
});

test('at exit the file ends `stopped` exit, and so does the session\'s line', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'wait');
  sub.script([{ hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('x', 'wait'));
  const running = run();
  await rig.until(() => sub.held);
  rig.registry.closeAll('exit');
  sub.release();
  await running;
  const own = rig.subJournal('x');
  expect(own.at(-1)).toMatchObject({ t: 'end', stopped: 'exit' });
  expect(own.filter((e) => e.t === 'end')).toHaveLength(1);
  expect(rig.journal().find((e) => e.event === 'end')).toMatchObject({ stoppedBy: 'exit' });
});

// A subagent stopped in the middle of an answer keeps the text so far: it is written to
// the closing line when the file closes (`clear`, `exit`), and stands without one while
// the pause keeps it open.
for (const mode of ['person', 'clear', 'exit'] as const) {
  test(`stopped by ${mode} mid-answer, the closing line of the file carries the text so far as \`cut\``, async () => {
    const model = new ScriptedModel();
    const sub = subScript(model, 'halfway');
    sub.script([{ text: 'half an answer' }, { hold: true }, { text: 'never' }]);
    const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
    const first = rig.conv;
    rig.registry.show(first);
    const { child, run } = startFrom(rig, spec('w', 'halfway'));
    const running = run().catch(() => {});
    await rig.until(() => sub.held);
    if (mode === 'person') child.stopSubtree('');
    else if (mode === 'clear') first.close('clear');
    else rig.registry.closeAll('exit');
    sub.release();
    await running;
    await new Promise((r) => setTimeout(r, 40));
    const own = rig.subJournal('w', first.sessionId);
    const ends = own.filter((e) => e.t === 'end');
    if (mode === 'person') {
      // A pause: the turn's own end line carries the text so far, and no closing end is
      // written while the file stands open.
      expect(ends.filter((e) => 'ms' in e)).toHaveLength(1);
      expect(ends.filter((e) => !('ms' in e))).toEqual([]);
    } else {
      expect(ends.filter((e) => !('ms' in e))).toHaveLength(1);
      expect(own.at(-1)).toMatchObject({ t: 'end', stopped: mode, cut: 'half an answer' });
    }
  });
}

// The lines of a stopped subagent's children and its pending y/n come before the closing
// `end` of each file — the line a close writes. A pause (person) closes nothing: the same
// lines stand with no `end` after them.
for (const mode of ['person', 'clear'] as const) {
  test(`stopped by ${mode} with a live child that waits on a y/n, the child's lines precede the closing end in both files`, async () => {
    const model = new ScriptedModel();
    subScript(model, 'outer job').script([{ hold: true }], [{ text: 'outer' }]);
    subScript(model, 'inner job').script([{ tool: 'run_command', args: { command: 'echo x > z.txt' } }], [{ text: 'inner' }]);
    const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
    const first = rig.conv;
    const { child: outer, run } = startFrom(rig, spec('outer', 'outer job'));
    const outerRun = run().catch(() => {});
    const nested = outer.startChild(spec('inner', 'inner job'), '');
    if ('refused' in nested) throw new Error(nested.refused);
    children.push(nested.child);
    const innerRun = nested.run().catch(() => {});
    await rig.until(() => nested.child.confirm !== null);
    if (mode === 'person') outer.stopSubtree(''); else first.close('clear');
    await Promise.all([outerRun, innerRun]);
    await new Promise((r) => setTimeout(r, 40));
    const outerFile = rig.subJournal('outer', first.sessionId);
    const innerFile = rig.subJournal('inner', first.sessionId);
    if (mode === 'person') {
      for (const file of [outerFile, innerFile]) {
        // A pause writes the turn's own end line but never the closing one.
        expect(file.filter((e) => e.t === 'end' && !('ms' in e))).toEqual([]);
      }
      expect(outerFile.filter((e) => e.t === 'subagent' && e.event === 'end' && e.label === 'inner')).toHaveLength(1);
      expect(innerFile.filter((e) => e.t === 'confirm')).toHaveLength(1);
    } else {
      for (const file of [outerFile, innerFile]) {
        expect(file.filter((e) => e.t === 'end')).toHaveLength(1);
      }
      const endAt = (file: typeof outerFile) => file.findIndex((e) => e.t === 'end');
      expect(outerFile.findIndex((e) => e.t === 'subagent' && e.event === 'end' && e.label === 'inner')).toBeGreaterThan(-1);
      expect(outerFile.findIndex((e) => e.t === 'subagent' && e.event === 'end' && e.label === 'inner')).toBeLessThan(endAt(outerFile));
      expect(innerFile.findIndex((e) => e.t === 'confirm')).toBeGreaterThan(-1);
      expect(innerFile.findIndex((e) => e.t === 'confirm')).toBeLessThan(endAt(innerFile));
      expect(innerFile[endAt(innerFile)]).toMatchObject({ stopped: 'clear' });
      expect(outerFile[endAt(outerFile)]).toMatchObject({ stopped: mode });
    }
  });
}

test('paused by the person while it waits on its own y/n, the declined answer stands in the file with no closing end after it', async () => {
  const model = new ScriptedModel();
  subScript(model, 'asking').script([{ tool: 'run_command', args: { command: 'echo x > q.txt' } }], [{ text: 'never' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { child, run } = startFrom(rig, spec('q', 'asking'));
  const running = run().catch(() => {});
  await rig.until(() => child.confirm !== null);
  child.stopSubtree('');
  await running;
  await new Promise((r) => setTimeout(r, 40));
  const own = rig.subJournal('q');
  expect(own.filter((e) => e.t === 'end' && !('ms' in e))).toEqual([]);
  const at = own.findIndex((e) => e.t === 'confirm');
  expect(own[at]).toMatchObject({ answer: 'no', by: 'stop' });
});

test('a paused subagent, then cleared with its session, holds the clear\'s end in its file: one end, by the clear', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'twice');
  sub.script([{ hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const first = rig.conv;
  const { child, run } = startFrom(rig, spec('t', 'twice'));
  const running = run().catch(() => {});
  await rig.until(() => sub.held);
  child.stopSubtree('');
  first.close('clear');
  sub.release();
  await running;
  await new Promise((r) => setTimeout(r, 40));
  expect(rig.subJournal('t', first.sessionId).filter((e) => e.t === 'end')).toMatchObject([{ stopped: 'clear' }]);
});

test('a session with nowhere to keep a journal gives its subagent no file, whether sessions are off or nothing was said yet', async () => {
  const off = new ScriptedModel();
  off.script([{ text: 'done' }]);
  const rigOff = conversationRig(off, { sessions: false, ai: { backgroundFollowUp: false } });
  const a = rigOff.conv.startChild(spec('a', 'go'), '');
  if ('refused' in a) throw new Error(a.refused);
  children.push(a.child);
  expect(a.child.subJournalId).toBeNull();
  await a.run();
  expect(rigOff.journals()).toEqual([]);

  const unsaid = new ScriptedModel();
  unsaid.script([{ text: 'done' }]);
  const rig = conversationRig(unsaid, { ai: { backgroundFollowUp: false } });
  const b = rig.conv.startChild(spec('b', 'go'), '');
  if ('refused' in b) throw new Error(b.refused);
  children.push(b.child);
  expect(b.child.subJournalId).toBeNull();
  await b.run();
  expect(rig.journals()).toEqual([]);
});

test('a session moved to another directory mid-run: the next line lands in the new place, in the same file', async () => {
  const model = new ScriptedModel();
  const sub = subScript(model, 'moving');
  sub.script([{ tool: 'datetime', args: {} }, { hold: true }], [{ text: 'arrived' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  const { run } = startFrom(rig, spec('m', 'moving'));
  const running = run();
  await rig.until(() => sub.held);
  const id = rig.conv.sessionId;
  const home = rig.conv.homes.get(id)!;
  const from = rig.subJournals()[0]!.file;
  // What the picker's move does to the files, and to where the session's id is kept.
  const dest = path.join(rig.sessionsDir!, 'moved-to');
  fs.mkdirSync(dest, { recursive: true });
  fs.renameSync(path.join(home, `${id}.log.jsonl`), path.join(dest, `${id}.log.jsonl`));
  fs.renameSync(path.join(home, `${id}.sub`), path.join(dest, `${id}.sub`));
  rig.conv.homes.set(id, dest);
  sub.release();
  await running;
  expect(fs.existsSync(from)).toBe(false);
  const moved = path.join(dest, `${id}.sub`, path.basename(from));
  const events = rig.subJournal('m');
  expect(fs.existsSync(moved)).toBe(true);
  expect(events[0]).toMatchObject({ t: 'start' });
  expect(events.at(-1)!.t).toBe('end');
  expect(kinds(events)).toContain('answer');
});
