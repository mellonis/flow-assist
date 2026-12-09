import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Conversation } from '../conversation.ts';
import { FRAME_NOTE, foldIntoHandoff, retryWait, subagentPrompt, workerPrompt } from '../conversation-turn.ts';
import { retryClock, type RetryInfo } from '../llm-retry.ts';
import { STOPPED_TURN } from '../system-prompt.ts';
import { readJournal } from '../journal.ts';
import { journalPath } from '../sessions.ts';
import { firstStart } from '../memory-trust.ts';
import { workspaceRoot } from '../workspace.ts';
import { HANDOFF_NOTE, RESUMED_NOTE } from '../compaction.js';
import type { ConversationEvent } from '../conversation-types.ts';
import { ScriptedModel, handoff } from '../../__tests__/helpers/scripted';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation';
import { fakeDeps, resultItem } from './conversation-deps.ts';

afterEach(() => closeRigs());

const answering = (text: string) => (async (_wire: unknown, o: Record<string, any>) => {
  o.onLive?.(text);
  o.onLiveCommit?.(text, true);
  return { content: text, transcript: [{ role: 'assistant', content: text }], toolRuns: [] };
}) as never;
const events = (c: Conversation) => {
  const seen: string[] = [];
  for (const t of ['turn-start', 'turn-end', 'confirm', 'notice', 'inbox'] as const) c.on(t, (ev: ConversationEvent) => seen.push(ev.type === 'turn-end' ? `turn-end:${ev.end.outcome}` : ev.type));
  return seen;
};

test('a turn: the question and the answer in the history, the rows stamped, the journal closed', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-ct-')));
  const c = new Conversation(fakeDeps({ sessionsDir: () => dir, chatLLM: answering('Hi.') }));
  // The start's pass over the memory, as the app runs it: without it the turn says the
  // memory record is missing, in a note of its own.
  firstStart(workspaceRoot(c.deps.config()));
  const seen = events(c);
  expect(await c.send('hello')).toBe(true);
  expect(c.api.map((m) => [m.role, m.content])).toEqual([['user', 'hello'], ['assistant', 'Hi.']]);
  const answer = c.rows().findLast((m) => m.role === 'assistant')!;
  expect(answer.content).toBe('Hi.');
  expect(typeof answer.duration).toBe('number');
  expect(Math.abs(Number(answer.endedAt) - Date.now())).toBeLessThan(5000);
  expect(c.busy).toBe(false);
  expect(c.lastEnd).toMatchObject({ kind: 'turn', outcome: 'answer' });
  expect(seen).toEqual(['turn-start', 'turn-end:answer']);
  expect(c.prompts).toEqual(['hello']);
  const lines = readJournal(journalPath(c.homes.get(c.sessionId)!, c.sessionId))!;
  expect(lines.map((l) => l.t)).toEqual(['start', 'row', 'answer', 'end']);
});

test('while busy a send is refused; a queued message goes out after the turn, from a zero-delay timer', async () => {
  let release!: () => void;
  const asked: string[] = [];
  const c = new Conversation(fakeDeps({
    chatLLM: (async (wire: { content: unknown }[], o: Record<string, any>) => {
      asked.push(String(wire.at(-1)!.content));
      if (asked.length === 1) await new Promise<void>((r) => { release = r; });
      o.onLiveCommit?.('ok', true);
      return { content: 'ok', transcript: [{ role: 'assistant', content: 'ok' }] };
    }) as never,
  }));
  const first = c.send('one');
  expect(await c.send('two')).toBe(false);
  c.enqueue('two');
  release();
  await first;
  expect(asked).toEqual(['one']);
  await new Promise((r) => setTimeout(r, 5));
  // The drain turn's message is framed as written while the previous turn ran.
  expect(asked).toHaveLength(2);
  expect(asked[1]!.startsWith('two\n\n')).toBe(true);
  expect(asked[1]).toContain('previous turn was running');
  expect(asked[1]).not.toContain('steered in mid-turn');
});

test('a stopped turn closes in the model\'s voice and tells the chat to take the queue back', async () => {
  const c = new Conversation(fakeDeps({
    chatLLM: ((_: unknown, o: { signal: AbortSignal }) => new Promise((_r, reject) => o.signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))))) as never,
  }));
  const seen = events(c);
  const turn = c.send('long job');
  c.enqueue('later');
  expect(c.stop('^c')).toBe(true);
  await turn;
  expect(c.api.at(-1)!.content).toBe(STOPPED_TURN);
  expect(c.lastEnd).toMatchObject({ outcome: 'stopped', stoppedBy: '^c' });
  expect(seen.at(-1)).toBe('turn-end:stopped');
  expect(c.queue).toHaveLength(1); // the chat's handler restores it; no chat here
  expect(c.canStop()).toBe(false);
});

test('a write asks: the y/n parks, the answer is journaled, and the auto mode answers first', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-ct-')));
  const answers: boolean[] = [];
  const c = new Conversation(fakeDeps({
    sessionsDir: () => dir,
    chatLLM: (async (_: unknown, o: Record<string, any>) => {
      answers.push(await o.confirmWrite('write_file', '{"path":"a"}', { id: 'k1' }));
      o.onLiveCommit?.('done', true);
      return { content: 'done', transcript: [{ role: 'assistant', content: 'done' }] };
    }) as never,
  }));
  const seen = events(c);
  const turn = c.send('write it');
  await new Promise((r) => setTimeout(r, 0));
  expect(c.confirm?.name).toBe('write_file');
  expect(seen).toContain('confirm');
  c.answerConfirm(true);
  await turn;
  expect(answers).toEqual([true]);
  const confirmLine = readJournal(journalPath(c.homes.get(c.sessionId)!, c.sessionId))!.find((l) => l.t === 'confirm');
  expect(confirmLine).toMatchObject({ answer: 'yes', by: 'person', id: 'k1' });
});

// What the model was asked, without the frame an inbox item arrives in (`frameItem`).
const unframed = (asked: string[]) => asked.map((t) => t.replace(/^\[[^\n]*\]\n<[a-z-]+ n=[0-9a-f]+>\n/, '').replace(/\n<\/[a-z-]+ n=[0-9a-f]+>$/, ''));
const asking = (asked: string[]) => (async (wire: { content: unknown }[], o: Record<string, any>) => {
  asked.push(String(wire.at(-1)!.content));
  o.onLiveCommit?.('ok', true);
  return { content: 'ok', transcript: [{ role: 'assistant', content: 'ok' }] };
}) as never;

test('a background result never enters a running turn; after it, ONE follow-up turn answers it', async () => {
  const asked: string[] = [];
  const c = new Conversation(fakeDeps({ chatLLM: asking(asked) }));
  const landed: Array<{ n: number; shown: boolean }> = [];
  c.on('inbox', (ev) => landed.push({ n: ev.items.length, shown: ev.shown }));
  const turn = c.send('go');
  c.deliver(resultItem('task finished:\nall good'));
  expect(c.inbox).toHaveLength(1); // held: a turn runs
  await turn;
  await new Promise((r) => setTimeout(r, 20));
  expect(unframed(asked)).toEqual(['go', 'task finished:\nall good']);
  expect(c.api.find((m) => String(m.content).includes('task finished:\nall good'))).toMatchObject({ role: 'bg' });
  expect(c.prompts).toEqual(['go']); // the follow-up is not the person's
  expect(landed).toEqual([{ n: 1, shown: false }]); // no chat: counted unread by the chat's handler
  c.clearInbox();
});

test('a queued message carries the inbox: its rows land just ahead of it, and no follow-up turn runs', async () => {
  let release!: () => void;
  const asked: string[] = [];
  const held = asking(asked) as unknown as (w: unknown, o: unknown) => Promise<unknown>;
  const c = new Conversation(fakeDeps({
    chatLLM: (async (w: unknown, o: unknown) => {
      if (!asked.length) await new Promise<void>((r) => { release = r; });
      return held(w, o);
    }) as never,
  }));
  const turn = c.send('go');
  c.deliver(resultItem('task finished:\nall good'));
  c.enqueue('next');
  release();
  await turn;
  await new Promise((r) => setTimeout(r, 20));
  expect(asked).toHaveLength(2);
  expect(asked[0]).toBe('go');
  expect(asked[1]!.startsWith('next\n\n')).toBe(true);
  expect(asked[1]).toContain('previous turn was running');
  const roles = c.rows().map((m) => m.role);
  expect(roles.indexOf('bg')).toBe(roles.lastIndexOf('user') - 1);
  c.clearInbox();
});

test('with follow-ups off, results land as rows, together, when nothing holds them', () => {
  const c = new Conversation(fakeDeps({ chatLLM: answering('ok') }));
  (c.deps.config().ai as Record<string, unknown>).backgroundFollowUp = false;
  c.deliver(resultItem('one'));
  c.deliver(resultItem('two'));
  expect(c.rows().map((m) => [m.role, m.content])).toEqual([['bg', 'one'], ['bg', 'two']]);
  expect(c.api.map((m) => m.role)).toEqual(['bg', 'bg']);
  c.clearInbox();
});

// ── quiet items: rows that start no follow-up turn
function heldFirst(asked: string[]) {
  let release!: () => void;
  const inner = asking(asked) as unknown as (w: unknown, o: unknown) => Promise<unknown>;
  const chatLLM = (async (w: unknown, o: unknown) => {
    if (!asked.length) await new Promise<void>((r) => { release = r; });
    return inner(w, o);
  }) as never;
  return { chatLLM, release: () => release() };
}
const settleMs = () => new Promise((r) => setTimeout(r, 20));

test('quiet items land first, so the follow-up turn answers the item that is not quiet', async () => {
  const asked: string[] = [];
  const h = heldFirst(asked);
  const c = new Conversation(fakeDeps({ chatLLM: h.chatLLM }));
  const turn = c.send('go');
  c.deliver(resultItem('a finished:\nthe news'));
  c.deliver(resultItem('b stopped:\nwhat it had', true));
  h.release();
  await turn;
  await settleMs();
  expect(unframed(asked)).toEqual(['go', 'a finished:\nthe news']);
  const bg = c.rows().filter((m) => m.role === 'bg').map((m) => m.content);
  // The quiet row is a row before the message the turn answered.
  expect(bg).toEqual(['b stopped:\nwhat it had', 'a finished:\nthe news']);
  c.clearInbox();
});

test('a normal item with the same text as a quiet one, waiting together, still starts its follow-up turn', async () => {
  const asked: string[] = [];
  const h = heldFirst(asked);
  const c = new Conversation(fakeDeps({ chatLLM: h.chatLLM }));
  const turn = c.send('go');
  c.deliver(resultItem('x stopped:\nsame', true));
  c.deliver(resultItem('x stopped:\nsame'));
  h.release();
  await turn;
  await settleMs();
  expect(unframed(asked)).toEqual(['go', 'x stopped:\nsame']);
  c.clearInbox();
});

test('nothing quiet is left behind after a land: a later normal item with the same text starts its turn', async () => {
  const asked: string[] = [];
  const c = new Conversation(fakeDeps({ chatLLM: asking(asked) }));
  c.deliver(resultItem('x stopped:\nsame', true));
  await settleMs();
  expect(asked).toEqual([]);
  expect(c.rows().filter((m) => m.role === 'bg')).toHaveLength(1);
  c.deliver(resultItem('x stopped:\nsame'));
  await settleMs();
  expect(unframed(asked)).toEqual(['x stopped:\nsame']);
  c.clearInbox();
});

// ── a repeat of a failed model request waits ──────────────────────────────────

const WAIT: RetryInfo = { attempt: 2, of: 10, status: 429, waitMs: 3000, message: 'LLM 429 · m: slow down' };
const WAIT_LINE = '[chat] LLM 429 · m: slow down — retry 2/10 in 3 s';

test('a wait is one log line, the same one told to the host that asked for it', () => {
  const told: string[] = [];
  const deps = fakeDeps({ retryNotice: (line) => told.push(line) });
  const c = new Conversation(deps);
  const realEvery = retryClock.every;
  retryClock.every = () => () => {};
  try { retryWait(c, WAIT)?.(); } finally { retryClock.every = realEvery; }
  expect(deps.log).toEqual([WAIT_LINE]);
  expect(told).toEqual([WAIT_LINE]);
});

test('the countdown of a wait does not draw on a conversation that has closed', () => {
  const deps = fakeDeps();
  const c = new Conversation(deps);
  const realNow = retryClock.now;
  const realEvery = retryClock.every;
  let tick!: () => void;
  retryClock.now = () => 1_000_000;
  retryClock.every = (fn) => { tick = fn; return () => {}; };
  try {
    const end = retryWait(c, WAIT)!;
    expect(c.toolLabel).toBe('LLM 429 · retry 2/10 in 3 s');
    c.close('clear');
    const drawn = deps.notified();
    retryClock.now = () => 1_002_000;
    tick();
    expect(c.toolLabel).toBe('LLM 429 · retry 2/10 in 3 s');
    expect(deps.notified()).toBe(drawn);
    end();
    expect(deps.notified()).toBe(drawn);
  } finally {
    retryClock.now = realNow;
    retryClock.every = realEvery;
  }
});

test('a compaction reports its waits as log lines, with no countdown', async () => {
  const deps = fakeDeps({
    compact: (async (_h: unknown, o: { onRetry: (i: RetryInfo) => unknown }) => {
      expect(o.onRetry(WAIT)).toBeUndefined();
      return { summary: 'handoff' };
    }) as never,
  });
  const c = new Conversation(deps);
  expect((await foldIntoHandoff(c, [], new AbortController().signal)).summary).toBe('handoff');
  expect(deps.log).toEqual([WAIT_LINE]);
  expect(c.toolLabel).toBe('');
});

test('the worker prompt lets a child ask once with ask_parent instead of forbidding questions', () => {
  for (const p of [workerPrompt('x'), subagentPrompt('x')]) {
    expect(p).toContain('ask_parent');
    expect(p).not.toContain('Do not ask questions');
    expect(p).toContain('Do not wait for the user');
  }
});

test('the frame note says an answer to a child\'s question is given in the turn that reads it', () => {
  expect(FRAME_NOTE).toContain('in the turn that reads it');
  expect(FRAME_NOTE).toContain('ask_user');
});

// The stream is held to one redraw per window (src/assistant/coalesce.ts). What is
// pinned: a burst of deltas costs one redraw, and NO character is lost — the round's
// commit flushes what the window still held before it says what the round was.
test('a burst of streamed deltas is one redraw, and the round keeps every character', async () => {
  const parts = ['Hel', 'lo, ', 'wor', 'ld.'];
  const c = new Conversation(fakeDeps({
    chatLLM: (async (_: unknown, o: Record<string, any>) => {
      for (const part of parts) o.onLive?.(part);
      o.onLiveCommit?.('Hello, world.', true);
      return { content: 'Hello, world.', transcript: [{ role: 'assistant', content: 'Hello, world.' }] };
    }) as never,
  }));
  // How many live texts the chat was told to draw, counted where they are drawn: four
  // deltas inside one window must cost fewer than four.
  const setRows = c.setRows.bind(c);
  const drawn: string[] = [];
  c.setRows = (next: Parameters<typeof setRows>[0]) => {
    setRows(next);
    const last = c.rows().findLast((m) => m.role === 'assistant');
    if (last?.live && last.live !== drawn.at(-1)) drawn.push(last.live);
  };
  await c.send('hi');
  const answer = c.rows().findLast((m) => m.role === 'assistant')!;
  expect(answer.content).toBe('Hello, world.');   // no character left in the buffer
  expect(answer.live ?? '').toBe('');             // and the row is no longer provisional
  expect(drawn.length).toBeLessThan(parts.length);
});

// ─── Every presented handoff carries the anchor note (./compaction.ts) ─────────

// An automatic compaction mid-turn folds the work so far into a handoff; the message
// continues from it, and the notes appended to it say how the handoff is read.
test('a resumed message carries the handoff note', async () => {
  const WINDOW = 20_000;
  const model = new ScriptedModel();
  const rig = conversationRig(model, { ai: { contextWindow: WINDOW } });
  // The provider reports what a request weighs: its body in tokens. The round after the
  // heavy one asks for a request past `ai.autoCompact.threshold` — and folds first.
  const scripted = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    const i = model.requests.length;
    model.usage = { prompt_tokens: Math.ceil(String(init.body).length / 4), completion_tokens: i === 0 ? Math.ceil(WINDOW * 0.85) : 5 };
    return scripted(url as string, init);
  }) as typeof fetch;
  try {
    model.script(
      [{ text: 'Let me look that up.', tool: 'datetime', args: {} }],
      [{ text: handoff(`AUTO-HANDOFF ${'f'.repeat(1500)}`) }],
      [{ text: 'Done.' }],
    );
    await rig.conv.send('fix the thing');
    await rig.until(() => model.requests.length === 3);
    await rig.idle();
    const continued = String(rig.sent(2).at(-1)!.content);
    expect(continued).toContain('fix the thing');
    expect(continued).toContain(RESUMED_NOTE);
    expect(continued).toContain(HANDOFF_NOTE);
    // The window's places are the fresh history's own: the handoff's turn begins at 0, the
    // same seed a read-in gives — an empty ring would shed a turn early.
    expect(rig.conv.apiStarts).toEqual([0]);
  } finally { globalThis.fetch = scripted; }
});

// A `todo` claim right after a mid-turn compaction: the fold resets the live
// tool-result history, and the claim's evidence resolves anyway — against the journal
// (./receipts.ts), where the pre-fold calls were recorded as they ran.
test('after a fold a claim on a pre-fold call resolves from the journal', async () => {
  const WINDOW = 20_000;
  const model = new ScriptedModel();
  const rig = conversationRig(model, { ai: { contextWindow: WINDOW } });
  const scripted = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    const i = model.requests.length;
    model.usage = { prompt_tokens: Math.ceil(String(init.body).length / 4), completion_tokens: i === 0 ? Math.ceil(WINDOW * 0.85) : 5 };
    return scripted(url as string, init);
  }) as typeof fetch;
  try {
    // The first round numbers its calls `call_0`, `call_1`; both are pre-fold, and only
    // `call_1` names one — the calls after the fold all take `call_0` of their own round.
    model.script(
      [{ tool: 'datetime', args: {} }, { tool: 'todo', args: { action: 'add', items: [{ text: 'check the time', source: '<no source>' }, { text: 'chase a ghost', source: '<no source>' }] } }],
      [{ text: handoff(`AUTO-HANDOFF ${'f'.repeat(1500)}`) }],
      [{ tool: 'todo', args: { action: 'complete', id: 't1', evidence: ['call_1'] } }],
      [{ tool: 'todo', args: { action: 'complete', id: 't2', evidence: ['call_ghost'] } }],
      [{ text: 'Done.' }],
    );
    await rig.conv.send('do the work');
    await rig.until(() => model.requests.length === 5);
    await rig.idle();
    // The pre-fold ref resolves and completes the item, its refs kept on the claim.
    expect(rig.conv.plan.snapshot()).toEqual([
      { id: 't1', text: 'check the time', status: 'done', evidence: ['call_1'] },
      { id: 't2', text: 'chase a ghost', status: 'pending' },
    ]);
    // A ref no call answers is refused in the words the model reads back.
    const toolTexts = (model.requests.at(-1)!.messages as { role: string; content?: unknown }[]).filter((m) => m.role === 'tool').map((m) => String(m.content)).join('\n');
    expect(toolTexts).toContain('no recorded tool call "call_ghost"');
  } finally { globalThis.fetch = scripted; }
});

test('an explicit compact leaves the note behind', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'The first answer.' }], [{ text: handoff('HANDED-OFF') }], [{ text: 'The second answer.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('the first question');
  await rig.idle();
  rig.conv.compact();
  await rig.until(() => model.requests.length === 2);
  await rig.idle();
  await rig.conv.send('the second question');
  await rig.idle();
  // The summary the compact left behind reaches the next message with the note.
  const system = String(rig.messages(2).find((m) => m.role === 'system')?.content ?? '');
  expect(system).toContain('HANDED-OFF');
  expect(system).toContain(HANDOFF_NOTE);
});
