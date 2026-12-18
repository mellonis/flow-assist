import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Conversation, LIVE_REDRAW_MS } from '../conversation.ts';
import { runCommand } from '../conversation-turn.ts';
import { buildSecretSet, setActiveSecrets } from '../secrets.ts';
import { fakeDeps, resultItem } from './conversation-deps.ts';

test('the queue: ⇥ holds the queue, an image holds everything behind it, ↑ takes the last back', () => {
  const c = new Conversation(fakeDeps());
  c.images.set(1, { n: 1, path: '/x.png', name: 'x.png', mime: 'image/png', sha256: 'h', bytes: 1 });
  c.enqueue('a'); c.enqueue('b');
  expect([c.queueWait(c.queue, 0), c.queueWait(c.queue, 1)]).toEqual(['step', 'step']);
  expect(c.toggleHold()).toBe(true);
  expect(c.queueWait(c.queue, 1)).toBe('end');
  c.enqueue('see [Image #1]'); c.enqueue('after');
  expect([c.queueWait(c.queue, 2), c.queueWait(c.queue, 3)]).toEqual(['image', 'behind']);
  expect(c.takeBackLast()).toBe('after');
  expect(c.restoreQueue()).toEqual(['a', 'b', 'see [Image #1]']);
  expect(c.restoreQueue()).toBeNull();
  expect(c.toggleHold()).toBe(false);
});

// (e) ↑ on an empty field takes EVERY own queued message back, joined by a blank line in
// queue order — the way a held or image-behind line returns to the next step — and the
// hold dies with the queue it described.
test('↑ takes all own queued lines back, joined by a blank line; the hold dies with them', () => {
  const c = new Conversation(fakeDeps());
  c.enqueue('first');
  c.toggleHold();
  c.enqueue('second');
  // Held as a queue: every own message waits for the turn's end.
  expect(c.queueWait(c.queue, 1)).toBe('end');
  expect(c.takeBackAllOwn()).toEqual(['first', 'second']);
  expect(c.queue).toEqual([]);
  expect(c.held).toBe(false);
  expect(c.takeBackAllOwn()).toBeNull();
});

// (f) Authored items are not the person's words: ↑ never takes them, ⇥ never holds them.
// (g) With no own item queued, ↑'s takeBackLast behavior stands whole — an authored last
// item comes back for editing.
test('authored queued items stay out of ↑ and ⇥; with none own, ↑ takes the last back', () => {
  const c = new Conversation(fakeDeps());
  c.enqueue('person words');
  c.enqueue('model words', 'model');
  expect(c.takeBackAllOwn()).toEqual(['person words']);
  // The authored one stayed queued, and the flag died with the last own item.
  expect(c.queue.map((m) => m.text)).toEqual(['model words']);
  expect(c.held).toBe(false);
  expect(c.toggleHold()).toBe(false); // authored alone: ⇥ does nothing
  expect(c.queueWait(c.queue, 0)).toBe('step'); // an authored item never waits for the flag
  expect(c.takeBackAllOwn()).toBeNull();
  // ↑ with no own items: today's takeBackLast — the authored last line comes back.
  expect(c.takeBackLast()).toBe('model words');
  expect(c.queue).toEqual([]);
});

// (h) The hold is ONE flag over the person's own messages: ⇥ flips it; a message typed
// while held waits for the turn's end with the rest; every exit that leaves no own item
// queued resets it.
test('the hold is a queue flag over the person\'s own messages', () => {
  const c = new Conversation(fakeDeps());
  c.enqueue('a');
  expect(c.toggleHold()).toBe(true);
  c.enqueue('b');
  expect(c.queueWait(c.queue, 1)).toBe('end');
  // ↑ of one message empties the queue of own items: the flag dies.
  expect(c.takeBackAllOwn()).toEqual(['a', 'b']);
  expect(c.held).toBe(false);
  // A message entered into the now-empty queue is non-held.
  c.enqueue('c');
  expect(c.queueWait(c.queue, 0)).toBe('step');
  // ⇥ holds it, and takeBackLast — the queue left with no own item — resets the flag.
  expect(c.toggleHold()).toBe(true);
  expect(c.takeBackLast()).toBe('c');
  expect(c.held).toBe(false);
  // restoreQueue hands them all back and dies the same way.
  c.enqueue('e');
  expect(c.toggleHold()).toBe(true);
  expect(c.restoreQueue()).toEqual(['e']);
  expect(c.held).toBe(false);
});

// (d) The waiting-inbox rows the strip draws: a child's result and a peer's message wait
// with a label and a one-line head; a quiet item (a stopped child) draws nothing; the
// items the queued block already speaks for (a pipeline trigger, a shell end) are left
// to their own toast paths.
test('the snapshot carries the waiting inbox rows: labeled, quiet items out, pipeline and shell ends out', () => {
  const c = new Conversation(fakeDeps());
  expect(c.inboxDrawnRows()).toEqual([]);
  // Delivered while something holds the inbox: the items wait there instead of landing.
  c.busy = true;
  c.deliver({ kind: 'result', from: { key: 'c1', label: 'scout', what: 'subagent' }, text: 'task finished:\nall good\n\nthe details', quiet: false });
  c.deliver({ kind: 'message', from: { key: 'peer', label: 'the other chat', what: 'peer' }, text: 'a word from a peer', quiet: false });
  c.deliver({ kind: 'result', from: { key: 'c2', label: 'stopped one', what: 'task' }, text: 'w stopped', quiet: true });
  c.deliver({ kind: 'message', from: { key: 'pipeline', label: 'a pipeline trigger', what: 'pipeline' }, text: 'the trigger fired', quiet: false });
  c.deliver({ kind: 'result', from: { key: 'j1', label: 'sh-1', what: 'shell' }, text: 'the job ended', quiet: false });
  const rows = c.inboxDrawnRows();
  expect(rows.map((r) => [r.label, r.head])).toEqual([['scout', 'task finished: all good the details'], ['the other chat', 'a word from a peer']]);
  expect(rows[0]!.head.length).toBeLessThanOrEqual(120);
  expect(c.getSnapshot().inboxDrawn).toEqual(rows);
  // A label is flattened through `headLabel`, as every header line flattens one.
  c.deliver({ kind: 'message', from: { key: 'p2', label: 'a «brackety» label', what: 'plugin' }, text: 'x', quiet: false });
  expect(c.inboxDrawnRows().at(-1)!.label).toBe('a brackety label');
  c.clearInbox();
});

test('a failed run\'s queue is never taken up at the run\'s end boundary, whatever the caller\'s ok says', async () => {
  const c = new Conversation(fakeDeps());
  const sent: string[] = [];
  c.send = ((text: string) => { sent.push(text); return Promise.resolve(true); }) as typeof c.send;
  c.enqueue('a');
  // A command's end words its ok as "not stopped"; the outcome is what the failed row
  // of the policy reads — and the queue comes back to the person, never runs.
  c.lastEnd = { kind: 'command', outcome: 'failed', ms: 1 };
  c.afterTurn(true);
  await new Promise((r) => setTimeout(r, 10));
  expect(sent).toEqual([]);
  expect(c.queue.map((m) => m.text)).toEqual(['a']);
  c.close('park');
});

test('a failed command\'s first still draw carries its own end, so the screen gives its queue back', async () => {
  const c = new Conversation(fakeDeps());
  const seen: Array<{ busy: boolean; end: string | null }> = [];
  c.subscribe(() => { seen.push({ busy: c.busy, end: c.lastEnd?.outcome ?? null }); });
  runCommand(c, 'boom', async () => { throw new Error('nope'); });
  await new Promise((r) => setTimeout(r, 10));
  // The draw that first says "nothing runs" is the one busy edge the screen reads: it
  // must already carry the command's failure, never the previous end.
  expect(seen.find((s) => !s.busy)?.end).toBe('failed');
  c.close('park');
});

test('a deferred screen opens after a run that ended well only: the run\'s end decides, not the caller\'s ok', () => {
  const seen: boolean[] = [];
  const c = new Conversation(fakeDeps({
    screens: () => ({ promptBlock: () => '', afterTurn: (ok) => { seen.push(ok); }, dropFor: () => {} }),
  }));
  // A `!command` words its ok as "not stopped", which reads a FAILED run as ok: the
  // screens seam reads the run's end instead, so a deferred screen opens after a run
  // that ended well only — never after one the person stopped or that failed
  // (src/runtime/screens.ts).
  c.lastEnd = { kind: 'shell', outcome: 'failed', ms: 1 };
  c.afterTurn(true);
  c.lastEnd = { kind: 'shell', outcome: 'stopped', ms: 1, stoppedBy: 'Esc' };
  c.afterTurn(true);
  c.lastEnd = { kind: 'shell', outcome: 'done', ms: 1 };
  c.afterTurn(true);
  expect(seen).toEqual([false, false, true]);
  c.close('park');
});

test('a failed !command with an inbox item lands it as rows and starts no turn', async () => {
  const c = new Conversation(fakeDeps());
  const sent: string[] = [];
  c.send = ((text: string) => { sent.push(text); return Promise.resolve(true); }) as typeof c.send;
  // A job's end arriving while the command runs waits in the inbox for the boundary.
  c.busy = true;
  c.deliver(resultItem('the job is done'));
  c.busy = false;
  // A `!command` that could not run ends so — and the run's end reads that outcome,
  // whatever its caller's ok says: the item lands as a row and starts no turn.
  c.lastEnd = { kind: 'shell', outcome: 'failed', ms: 1 };
  c.afterTurn(true);
  await new Promise((r) => setTimeout(r, 10));
  expect(sent).toEqual([]);
  expect(c.inbox).toEqual([]);
  expect(c.rows().filter((m) => m.role === 'bg')).toHaveLength(1);
  c.close('park');
});

test('a stopped !command with an inbox item lands it as rows and starts no turn', async () => {
  const c = new Conversation(fakeDeps());
  const sent: string[] = [];
  c.send = ((text: string) => { sent.push(text); return Promise.resolve(true); }) as typeof c.send;
  // A job's end arriving while the command runs waits in the inbox for the boundary.
  c.busy = true;
  c.deliver(resultItem('the job is done'));
  c.busy = false;
  // A `!command` the person stopped ends so — and the run's end reads that outcome,
  // whatever its caller's ok says: the interrupt adds no follow-up turn, the item lands
  // as a row.
  c.lastEnd = { kind: 'shell', outcome: 'stopped', ms: 1, stoppedBy: 'Esc' };
  c.afterTurn(true);
  await new Promise((r) => setTimeout(r, 10));
  expect(sent).toEqual([]);
  expect(c.inbox).toEqual([]);
  expect(c.rows().filter((m) => m.role === 'bg')).toHaveLength(1);
  c.close('park');
});

test('a live view is placed at once, then coalesced, and its end is never held', async () => {
  const c = new Conversation(fakeDeps());
  const rec = (phase: 'live' | 'done', text: string) => ({ kind: 'console', data: { text }, phase, startedAt: 1, callId: 'k#1' }) as never;
  c.offerLive(rec('live', 'one'));
  expect(c.rows()).toHaveLength(1);
  c.offerLive(rec('live', 'two'));
  expect((c.rows()[0]!.views as { data: { text: string } }[])[0]!.data.text).toBe('one');
  await new Promise((r) => setTimeout(r, LIVE_REDRAW_MS + 50));
  expect((c.rows()[0]!.views as { data: { text: string } }[])[0]!.data.text).toBe('two');
  c.offerLive(rec('done', 'three'));
  expect((c.rows()[0]!.views as { phase: string }[])[0]!.phase).toBe('done');
  c.close('park');
  c.offerLive(rec('live', 'stale')); // the chat has left it since: dropped
  expect((c.rows()[0]!.views as { data: { text: string } }[])[0]!.data.text).toBe('three');
});

test('images are numbered on from the last one and restart after a reset', () => {
  const c = new Conversation(fakeDeps());
  const img = { ok: true as const, data: new Uint8Array([1]), ref: { path: '/a.png', name: 'a.png', mime: 'image/png', sha256: 'h1', bytes: 1 } };
  expect([c.attachImage(img), c.attachImage(img)]).toEqual([1, 2]);
  expect(c.imagesInText('[Image #2] and [Image #9]').map((r) => r.n)).toEqual([2]);
  c.resetImages();
  expect(c.attachImage(img)).toBe(1);
});

test('a plugin\'s note waits out a running turn, and a token in it is never shown', () => {
  const c = new Conversation(fakeDeps());
  c.inTurn = true;
  c.pluginNote('[mcp] server back');
  expect(c.laterNotes).toEqual(['[mcp] server back']);
  expect(c.rows()).toHaveLength(0);
  c.inTurn = false;
  c.pluginNote('[mcp] now');
  expect(c.rows().at(-1)).toMatchObject({ role: 'note', content: '[mcp] now' });
  c.pluginNote('');
  expect(c.rows()).toHaveLength(1);
  const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.payload-of-the-token.signature';
  setActiveSecrets(buildSecretSet({}, { WIKI_TOKEN: TOKEN }));
  try {
    c.pluginNote(`[mcp] token=${TOKEN}`);
    expect(c.rows().at(-1)).toMatchObject({ role: 'note', content: '[mcp] token=‹secret WIKI_TOKEN›' });
    c.inTurn = true;
    c.pluginNote(`[mcp] again ${TOKEN}`);
    expect(c.laterNotes.at(-1)).toBe('[mcp] again ‹secret WIKI_TOKEN›');
  } finally {
    setActiveSecrets(null);
  }
});

test('the project\'s instructions are said once when the directory brings them', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-proj-')));
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# rules\nbe brief\n');
  const deps = fakeDeps();
  (deps.config() as Record<string, unknown>).shell = { roots: [root] };
  const c = new Conversation(deps);
  c.shell.setCwd(root);
  c.shell.setCwd(root);
  const notes = c.rows().filter((m) => String(m.content ?? '').startsWith('Project instructions:'));
  expect(notes).toHaveLength(1);
  expect(c.contextReading([]).used).toBeGreaterThan(0);
});
