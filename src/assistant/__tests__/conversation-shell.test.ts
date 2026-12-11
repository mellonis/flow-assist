import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Conversation } from '../conversation.ts';
import { abortInteractiveRun, landInteractiveRun, startInteractiveRun } from '../conversation-shell.ts';
import { INTERACTIVE_ASK } from '../interactive.ts';
import { readJournal } from '../journal.ts';
import { hashOf, itemId } from '../recall.ts';
import { journalPath } from '../sessions.ts';
import { fakeDeps } from './conversation-deps.ts';

const rootWithSub = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-sh-')));
  fs.mkdirSync(path.join(root, 'sub'));
  return root;
};
const inRoot = (root: string, sessions?: string) => {
  const deps = fakeDeps(sessions ? { sessionsDir: () => sessions } : {});
  (deps.config() as Record<string, unknown>).shell = { roots: [root] };
  const c = new Conversation(deps);
  c.shell.setCwd(root);
  return c;
};

test('a !command: its block, the model\'s copy, the history line, the journal and a done end', async () => {
  const root = rootWithSub();
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-sh-s-'));
  const c = inRoot(root, sessions);
  await c.runShell('echo marker-7');
  expect(c.rows().at(-1)).toMatchObject({ role: 'shell', command: 'echo marker-7' });
  expect(String(c.api.at(-1)!.content)).toContain('marker-7');
  expect(c.prompts).toEqual(['!echo marker-7']);
  expect(c.lastEnd).toMatchObject({ kind: 'shell', outcome: 'done' });
  expect(c.busy).toBe(false);
  const lines = readJournal(journalPath(c.homes.get(c.sessionId)!, c.sessionId))!;
  expect(lines.map((l) => l.t)).toEqual(['start', 'shell', 'shell-out', 'shell-end']);
  // The end names the output item the run pushed: the id hashes the message's own copy.
  const content = String(c.api.at(-1)!.content);
  const end = lines.find((l) => l.t === 'shell-end')!;
  const outId = itemId('out', hashOf(content));
  expect(end.outId).toBe(outId);
  expect(c.recallItems().find((i) => i.kind === 'out')!.id).toBe(outId);
});

test('cd sticks inside the roots', async () => {
  const root = rootWithSub();
  const c = inRoot(root);
  await c.runShell('cd sub');
  expect(c.shell.cwd()).toBe(path.join(root, 'sub'));
});

test('a terminal !! recording lands as today\'s block, journal, history line and host ask', async () => {
  const root = rootWithSub();
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-sh-s-'));
  const c = inRoot(root, sessions);
  const sent: string[] = [];
  c.send = ((text: string) => { sent.push(text); return Promise.resolve(true); }) as typeof c.send;
  expect(startInteractiveRun(c, './greet.sh')).toEqual({ ok: true });
  const fate = await landInteractiveRun(c, {
    recording: 'Your name? Hello, Ruslan!\n',
    argv: ['./greet.sh'],
    result: { code: 1, ms: 1200, pwd: root, recorded: true },
  });
  expect(fate).toEqual({ ok: true });
  expect(c.rows().at(-1)).toMatchObject({ role: 'shell', command: './greet.sh' });
  expect(String(c.rows().at(-1)!.content)).toContain('‼ ./greet.sh');
  expect(String(c.rows().at(-1)!.content)).toContain('Hello, Ruslan!');
  expect(String(c.rows().at(-1)!.content)).toContain('exit 1');
  expect(c.api.at(-1)).toMatchObject({ role: 'shell' });
  expect(c.prompts).toEqual(['!!./greet.sh']);
  expect(c.lastEnd).toMatchObject({ kind: 'interactive', outcome: 'done' });
  await new Promise((r) => setTimeout(r, 10));
  expect(sent).toEqual([INTERACTIVE_ASK]);
  const lines = readJournal(journalPath(c.homes.get(c.sessionId)!, c.sessionId))!;
  expect(lines.map((l) => l.t)).toEqual(['start', 'shell', 'shell-out', 'shell-end']);
  expect(lines.find((l) => l.t === 'shell')).toMatchObject({ interactive: true, command: './greet.sh' });
});

test('a terminal !! is busy from its start; the recording lands the block, the journal and the ask', async () => {
  const root = rootWithSub();
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-sh-s-'));
  const c = inRoot(root, sessions);
  const sent: string[] = [];
  c.send = ((text: string) => { sent.push(text); return Promise.resolve(true); }) as typeof c.send;
  const ends: unknown[] = [];
  c.on('turn-end', (ev) => ends.push(ev.end));

  expect(startInteractiveRun(c, 'echo hi')).toEqual({ ok: true });
  // The brain holds the window the terminal owns: a wake or another client sees busy.
  expect(c.busy).toBe(true);
  expect(c.busyKind).toBe('interactive');
  expect(c.canStop()).toBe(true);
  expect(c.prompts).toEqual(['!!echo hi']);

  expect(await landInteractiveRun(c, {
    recording: 'printed\n',
    argv: ['echo hi'],
    result: { code: 0, ms: 5, pwd: root, recorded: true },
  })).toEqual({ ok: true });
  expect(c.rows().at(-1)).toMatchObject({ role: 'shell', command: 'echo hi' });
  expect(c.lastEnd).toMatchObject({ kind: 'interactive', outcome: 'done' });
  await new Promise((r) => setTimeout(r, 10));
  expect(sent).toEqual([INTERACTIVE_ASK]);
  expect(ends).toHaveLength(1);
  const lines = readJournal(journalPath(c.homes.get(c.sessionId)!, c.sessionId))!;
  expect(lines.map((l) => l.t)).toEqual(['start', 'shell', 'shell-out', 'shell-end']);
});

test('a terminal !! with no result is refused and stays in flight; abort lets it go once, failed', async () => {
  const root = rootWithSub();
  const c = inRoot(root);
  const ends: Array<{ kind: string; outcome: string }> = [];
  c.on('turn-end', (ev) => ends.push(ev.end as { kind: string; outcome: string }));
  expect(startInteractiveRun(c, 'echo hi')).toEqual({ ok: true });
  // The exit word and the ending directory are not optional: an absent result would invent
  // an `exit ?` and lose a `cd`.
  expect(await landInteractiveRun(c, { recording: 'x\n', argv: ['echo hi'] } as never))
    .toEqual({ refused: expect.stringContaining('result') });
  expect(c.busy).toBe(true);
  expect(abortInteractiveRun(c, 'the terminal went away')).toEqual({ ok: true });
  expect(c.busy).toBe(false);
  expect(c.interactiveRun).toBeNull();
  expect(ends).toEqual([expect.objectContaining({ kind: 'interactive', outcome: 'failed' })]);
  // A late abort (a lost reply) is a no-op, not a second end.
  expect(abortInteractiveRun(c, 'again')).toEqual({ ok: true });
  expect(ends).toHaveLength(1);
});

test('a terminal !! cannot start over a running conversation, and a recording for another command is refused', async () => {
  const root = rootWithSub();
  const c = inRoot(root);
  c.busy = true;
  expect(startInteractiveRun(c, 'echo hi')).toEqual({ refused: expect.stringContaining('running') });
  c.busy = false;
  expect(startInteractiveRun(c, 'echo hi')).toEqual({ ok: true });
  expect(await landInteractiveRun(c, {
    recording: 'x\n', argv: ['echo other'], result: { code: 0, ms: 1 },
  })).toEqual({ refused: expect.stringContaining('another command') });
  expect(c.interactiveRun?.line).toBe('echo hi');
  abortInteractiveRun(c, 'test');
});

test('a stopped command ends stopped and leaves the queue to the chat', async () => {
  const c = inRoot(rootWithSub());
  const run = c.runShell('sleep 5');
  c.enqueue('after');
  await new Promise((r) => setTimeout(r, 50));
  expect(c.stop('')).toBe(true);
  await run;
  expect(c.lastEnd).toMatchObject({ outcome: 'stopped', stoppedBy: 'Esc' });
  expect(c.queue).toHaveLength(1);
});
