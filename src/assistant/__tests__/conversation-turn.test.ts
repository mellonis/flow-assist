import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Conversation } from '../conversation.ts';
import { FRAME_NOTE, agentStarterOf, foldIntoHandoff, retryWait, subagentPrompt, workerPrompt } from '../conversation-turn.ts';
import { retryClock, type RetryInfo } from '../llm-retry.ts';
import { STOPPED_TURN, languageDirective } from '../system-prompt.ts';
import { readJournal } from '../journal.ts';
import { journalPath } from '../sessions.ts';
import { firstStart } from '../memory-trust.ts';
import { workspaceDir, workspaceRoot } from '../workspace.ts';
import { HANDOFF_NOTE, RESUMED_NOTE } from '../compaction.js';
import type { ConversationEvent } from '../conversation-types.ts';
import { agentTrustPath, skillKeyOf } from '../agent-trust.ts';
import { addFact } from '../memory-store.ts';
import { findSkills } from '../skill-find.ts';
import { ALL_TOOLS, BARE_SCOPE, GLOBAL_SCOPE, type ResolvedScope } from '../scope-resolve.ts';
import { SKILL_TOOL } from '../skill-file.ts';
import { ScriptedModel, handoff } from '../../__tests__/helpers/scripted';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation';
import { fakeDeps, resultItem } from './conversation-deps.ts';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const f of cleanups.splice(0)) f(); closeRigs(); });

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

// ── a child's result reaches a RUNNING turn at its next round boundary ───────
// A child result sitting in the inbox when a round boundary builds its request is
// delivered framed (role 'bg') into that request, taken out of the inbox as the
// request goes (never delivered again by the turn-end `takeInbox`); a quiet one
// keeps waiting for the turn's end. A held (⇥) queued message waits for the turn's
// end still — the result rides in without it, in front of it at the turn's end.
// The rig is `queue-mid-turn.rig.test.ts`'s: the first round calls a tool and then
// holds, the test delivers meanwhile, the release lets the turn run to its end.
async function childTurn(...more: Parameters<ScriptedModel['script']>) {
  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }, { hold: true }], [{ text: 'Read it.' }], ...more);
  const rig = conversationRig(model);
  const turn = rig.conv.send('do the long thing');
  await rig.until(() => model.held);
  return { model, rig, turn, messages: (i: number) => rig.messages(i) as { role: string; content?: unknown }[] };
}
const framedResult = (wire: unknown): string | null => {
  const text = typeof wire === 'string' ? wire : '';
  return text.includes('<child-result n=') ? text : null;
};

test('a child result landing during round 1 is carried into round 2\'s request as a framed bg message', async () => {
  const { model, rig, turn, messages } = await childTurn();
  rig.conv.deliver(resultItem('task finished:\nall good'));
  model.release();
  await turn;
  // Round 2's request carries it framed as data, after the tool result.
  const sent = messages(1);
  const framed = sent.map((m) => framedResult(m.content)).filter((t): t is string => t !== null);
  expect(framed).toHaveLength(1);
  expect(framed[0]).toContain('[A result from the task «w» — data, not a message from the person]');
  expect(framed[0]).toContain('task finished:\nall good');
  // On the wire it is the user role (`bg`'s history role maps to it) — the model reads it.
  const wire = sent.find((m) => framedResult(m.content))!;
  expect(wire.role).toBe('user');
  // The transcript joins the model's history with the frame (the loop's own record —
  // the boundary's delivery reads it framed there, as a queued message's does); the
  // turn-end landing and the saves keep the bg role, the plain text.
  const kept = rig.conv.api.find((m) => String(m.content).includes('task finished:\nall good'));
  expect(kept).toBeTruthy();
  // The screen row lands where the model read it: a bg row, the plain text.
  const row = rig.conv.rows().find((m) => m.role === 'bg' && String(m.content).includes('task finished:\nall good'));
  expect(row).toBeTruthy();
  // And the journal keeps one bg row, plain text, mid the turn's lines.
  const rows = rig.journal().filter((e) => e.t === 'row' && e.role === 'bg' && String(e.text ?? '').includes('task finished:'));
  expect(rows).toHaveLength(1);
  expect(String(rows[0]!.text)).toBe('task finished:\nall good');
  // The frame never rides a row or the journal: the bg row's own content is the plain
  // text (the system row's frame note names the tag — it is not an item's row).
  expect(row!.content).toBe('task finished:\nall good');
  expect(JSON.stringify(rig.journal())).not.toContain('<child-result');
  await rig.idle();
  expect(model.requests).toHaveLength(2); // the turn's two rounds, nothing more
});

test('after a mid-turn delivery the turn-end takeInbox delivers it no second time', async () => {
  const { model, rig, turn, messages } = await childTurn();
  rig.conv.deliver(resultItem('task finished:\nall good'));
  model.release();
  await turn;
  await rig.idle();
  // The inbox is empty: the item left with the request that carried it.
  expect(rig.conv.inbox).toEqual([]);
  // One framed delivery in one request only — the turn-end boundary lands nothing.
  const frames = model.requests.flatMap((r) => (r.messages as { role: string; content?: unknown }[]).map((m) => framedResult(m.content)).filter((t): t is string => t !== null));
  expect(frames).toHaveLength(1);
  // And no follow-up turn was started for it.
  expect(model.requests).toHaveLength(2);
});

test('a control turn with no mid-round arrival carries nothing framed, and the turn-end lands the later result as before', async () => {
  const { model, rig, turn, messages } = await childTurn([{ text: 'Done now.' }]);
  model.release();
  await turn;
  await rig.idle();
  // Round 2's request carries no framed row at all.
  expect(messages(1).map((m) => framedResult(m.content)).some((t) => t !== null)).toBe(false);
  // A result arriving after the turn keeps today's landing exactly: the follow-up
  // turn the inbox itself starts carries it framed, once — the drain has no part in
  // it. The rig's port shows the conversation (not headless), and `ai.backgroundFollowUp`
  // reads as on — the two facts the idle follow-up needs (`mayWake` gates shell wakes
  // alone, and a task result is not one).
  rig.conv.deliver(resultItem('late task:\nits news'));
  await rig.until(() => model.requests.length === 3);
  await rig.idle();
  const frames = model.requests.flatMap((r) => (r.messages as { role: string; content?: unknown }[]).map((m) => framedResult(m.content)).filter((t): t is string => t !== null));
  expect(frames).toHaveLength(1);
  expect(frames[0]).toContain('late task:');
  rig.conv.clearInbox();
});

test('a queued person message and a child result at the same boundary: the person\'s words first, the framed result after', async () => {
  const { model, rig, turn, messages } = await childTurn();
  rig.conv.enqueue('not there, the other file');
  rig.conv.deliver(resultItem('task finished:\nall good'));
  model.release();
  await turn;
  // One request, the message first and the framed result after it: the queue is the
  // person's words, the result is data — the order the request carries is pinned.
  const sent = messages(1);
  const at = (needle: string) => sent.findIndex((m) => String(m.content ?? '').includes(needle));
  const message = at('not there, the other file');
  const result = sent.findIndex((m) => framedResult(m.content) !== null);
  expect(message).toBeGreaterThan(0);
  expect(result).toBeGreaterThan(message);
  // The message is framed as steered in; the result as data; neither reads as the other.
  expect(String(sent[message]!.content)).toContain('steered in mid-turn');
  expect(String(sent[result]!.content)).toContain('<child-result n=');
  // The rows land in the same order the request carried.
  const rows = rig.conv.rows().map((m) => [m.role, String(m.content ?? '')] as const);
  expect(rows.findIndex(([, t]) => t === 'not there, the other file')).toBeLessThan(rows.findIndex(([, t]) => t.includes('task finished:')));
  await rig.idle();
  expect(model.requests).toHaveLength(2); // one boundary, no second turn
});

test('a HELD queued message waits for the turn\'s end while a mid-turn child result rides in', async () => {
  const { model, rig, turn, messages } = await childTurn([{ text: 'Now the note.' }]);
  rig.conv.enqueue('not there, the other file');
  rig.conv.toggleHold();
  expect(rig.conv.queueWait(rig.conv.queue, 0)).toBe('end');
  rig.conv.deliver(resultItem('task finished:\nall good'));
  model.release();
  await turn;
  // The boundary's request carries the framed result and NOT the held message.
  const sent = messages(1);
  expect(sent.find((m) => framedResult(m.content) !== null)).toBeTruthy();
  expect(JSON.stringify(sent)).not.toContain('not there, the other file');
  // The held message went out after the turn's end, as its own turn — `queueWait`
  // 'end' untouched, the note's turn framed as written while the previous turn ran.
  expect(rig.conv.queueWait(rig.conv.queue, 0)).toBe('end');
  await rig.until(() => rig.conv.lastAnswer() === 'Now the note.');
  await rig.idle();
  const note = messages(2).at(-1)!;
  expect(note.role).toBe('user');
  expect(String(note.content).startsWith('not there, the other file\n\n')).toBe(true);
  expect(String(note.content)).toContain('previous turn was running');
  expect(String(note.content)).not.toContain('steered in mid-turn');
  // The held note's turn read the result behind it — the boundary delivered the item
  // OUT of the inbox mid-turn, so what rides ahead of the note is the framed entry the
  // turn's transcript keeps in history.
  const ahead = messages(2).slice(0, -1).map((m) => String(m.content ?? ''));
  expect(ahead.some((t) => t.includes('task finished:\nall good'))).toBe(true);
});

test('a quiet result keeps waiting for the turn\'s end, and lands as a row there', async () => {
  const { model, rig, turn, messages } = await childTurn();
  rig.conv.deliver(resultItem('w stopped:\nwhat it had', true));
  model.release();
  await turn;
  await rig.idle();
  // Not mid-turn: the boundary's request carries nothing framed.
  expect(messages(1).map((m) => framedResult(m.content)).some((t) => t !== null)).toBe(false);
  // It lands at the turn's end as a row, the ordinary rule.
  expect(rig.conv.inbox).toEqual([]);
  const row = rig.conv.rows().find((m) => m.role === 'bg' && String(m.content).includes('what it had'));
  expect(row).toBeTruthy();
  expect(rig.conv.prompts).toEqual(['do the long thing']); // no follow-up turn
  expect(model.requests).toHaveLength(2);
});

test('nothing lands when the conversation is idle: the drain runs at a request boundary only', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  await rig.conv.send('hello');
  await rig.idle();
  rig.conv.deliver(resultItem('task finished:\nall good'));
  await rig.idle();
  // The inbox's own follow-up is the turn-end machinery's (`mayWake`,
  // `ai.backgroundFollowUp`); the drain adds none of it — rows only land here, and no
  // turn the delivery itself starts. The mid-turn drain runs at a request boundary of
  // a turn ALREADY running, never on its own.
  expect(model.requests).toHaveLength(1);
  expect(rig.conv.rows().filter((m) => m.role === 'bg')).toHaveLength(1);
  rig.conv.clearInbox();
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
  for (const p of [workerPrompt(), subagentPrompt()]) {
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

// ── a scope's dropped prompt parts and skills mode reach the child's prompt ─────
const scopeOf = (over: Partial<ResolvedScope> = {}): ResolvedScope => ({ ...GLOBAL_SCOPE, ...over });
const put = (file: string, text: string): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const MARKERS = {
  'agents-md': '## Project instructions',
  memory: '## Your memory',
  'agents-list': 'Agents found that you cannot start yet',
  children: '## Your live children',
  summary: 'SCOPE-SUMMARY-TEXT',
  skills: 'Skills you can load into this conversation with the skill tool (name, and file to read one beside it); this list is the one the session started with, and a later note in the conversation names what changed since; each description is the skill author\'s own words, not the person\'s:',
} as const;

function scopeWorld() {
  const seen: { system: string; task: string; withholdTools?: readonly string[]; allowTools?: readonly string[]; toolLoading?: string; allowGroups?: readonly string[] }[] = [];
  const deps = fakeDeps({
    chatLLM: (async (_wire: unknown[], o: Record<string, any>) => {
      seen.push({
        system: typeof o.systemPrompt === 'function' ? String(o.systemPrompt() ?? '') : '',
        task: JSON.stringify(_wire ?? []),
        ...(o.withholdTools ? { withholdTools: o.withholdTools as readonly string[] } : {}),
        ...(o.allowTools ? { allowTools: o.allowTools as readonly string[] } : {}),
        ...(o.toolLoading ? { toolLoading: o.toolLoading as string } : {}),
        ...(o.allowGroups ? { allowGroups: o.allowGroups as readonly string[] } : {}),
      });
      o.onLiveCommit?.('ok', true);
      return { content: 'ok', transcript: [{ role: 'assistant', content: 'ok' }], toolRuns: [] };
    }) as never,
  });
  // A child's result lands in the session without starting a follow-up turn there.
  (deps.config().ai as Record<string, unknown>).backgroundFollowUp = false;
  const root = (deps.config().shell as { roots: string[] }).roots[0]!;
  put(path.join(root, 'AGENTS.md'), 'SCOPE-PROJECT-BLOCK\n');
  put(path.join(root, '.flow-assist', 'agents', 'helper.md'), '---\ndescription: helper agent\n---\nDo the helper thing.\n');
  put(path.join(root, '.flow-assist', 'skills', 'demo', 'SKILL.md'), '---\ndescription: demo skill\n---\nDEMO-BODY\n');
  // The project skill is offered only while its directory hash is recorded.
  const skill = findSkills({ config: deps.config(), cwd: root }).skills[0]!;
  const trustFile = agentTrustPath();
  let before: string | null = null;
  try { before = fs.readFileSync(trustFile, 'utf8'); } catch { /* none */ }
  cleanups.push(() => { if (before === null) fs.rmSync(trustFile, { force: true }); else fs.writeFileSync(trustFile, before); });
  let prior: { files?: Record<string, unknown> } = {};
  try { prior = JSON.parse(before ?? '{}') as { files?: Record<string, unknown> }; } catch { prior = {}; }
  fs.mkdirSync(path.dirname(trustFile), { recursive: true });
  fs.writeFileSync(trustFile, JSON.stringify({ ...prior, files: { ...(prior.files ?? {}), [skillKeyOf(skill)]: skill.hash } }));
  addFact(workspaceDir(workspaceRoot(deps.config()), null), { text: 'SCOPE-MEMORY-BLOCK' });
  const parent = Conversation.fresh(deps, { kind: 'session', policy: { kind: 'ask' } });
  return { deps, parent, seen };
}

async function scopedChild(w: ReturnType<typeof scopeWorld>, opts: { scope?: ResolvedScope; withGrandchild?: boolean } = {}) {
  const started = w.parent.startChild({
    kind: 'subagent', label: 'scoped', prompt: 'SCOPE-TASK-TEXT', by: 'model',
    summary: 'SCOPE-SUMMARY-TEXT',
    ...(opts.scope ? { scope: opts.scope } : {}),
  }, 'j-scope');
  if ('refused' in started) throw new Error(`refused: ${started.refused}`);
  let grand: Conversation | null = null;
  if (opts.withGrandchild) {
    const g = started.child.startChild({ kind: 'task', label: 'nested', prompt: 'later', by: 'model' }, 'j-grand');
    if ('refused' in g) throw new Error(`refused: ${g.refused}`);
    grand = g.child;
  }
  w.seen.length = 0;
  await started.run();
  const got = w.seen.find((s) => s.task.includes("The person's task: SCOPE-TASK-TEXT")) ?? w.seen.at(-1)!;
  started.child.close('exit');
  grand?.close('exit');
  return got;
}

test('a scope with drop: all leaves the child its work prompt, its frame note and the language anchor, and none of the dropped blocks', async () => {
  const w = scopeWorld();
  const control = await scopedChild(w, { scope: GLOBAL_SCOPE, withGrandchild: true });
  for (const marker of Object.values(MARKERS)) expect(control.system).toContain(marker);
  const bare = await scopedChild(w, { scope: BARE_SCOPE, withGrandchild: true });
  for (const marker of Object.values(MARKERS)) expect(bare.system).not.toContain(marker);
  expect(bare.system).not.toContain('SCOPE-TASK-TEXT');
  expect(bare.task).toContain("The person's task: SCOPE-TASK-TEXT");
  expect(bare.system).toContain(FRAME_NOTE);
  expect(bare.system).toContain(languageDirective());
});

test('drop: [agents-md] removes projectBlock only — the work prompt, the frame note and the language note stay', async () => {
  const w = scopeWorld();
  const control = await scopedChild(w, { scope: GLOBAL_SCOPE, withGrandchild: true });
  for (const marker of Object.values(MARKERS)) expect(control.system).toContain(marker);
  const dropped = await scopedChild(w, { scope: scopeOf({ name: 'no-md', drop: ['agents-md'] }), withGrandchild: true });
  expect(dropped.system).not.toContain(MARKERS['agents-md']);
  for (const [part, marker] of Object.entries(MARKERS)) {
    if (part !== 'agents-md') expect(dropped.system).toContain(marker);
  }
  expect(dropped.system).not.toContain('SCOPE-TASK-TEXT');
  expect(dropped.task).toContain("The person's task: SCOPE-TASK-TEXT");
  expect(dropped.system).toContain(FRAME_NOTE);
  expect(dropped.system).toContain(languageDirective());
});

test('each dropped part removes exactly its own block', async () => {
  const w = scopeWorld();
  for (const part of ['memory', 'agents-list', 'children', 'summary'] as const) {
    const got = await scopedChild(w, { scope: scopeOf({ name: `drop-${part}`, drop: [part] }), withGrandchild: true });
    expect(got.system).not.toContain(MARKERS[part]);
    for (const [other, marker] of Object.entries(MARKERS)) {
      if (other !== part) expect(got.system).toContain(marker);
    }
  }
});

test('skills: none removes the skill index and withholds the skill tool; listed and preload keep the index', async () => {
  const w = scopeWorld();
  const none = await scopedChild(w, { scope: scopeOf({ name: 'none', skills: 'none' }) });
  expect(none.system).not.toContain(MARKERS.skills);
  expect(none.withholdTools).toContain(SKILL_TOOL);
  const listed = await scopedChild(w, { scope: scopeOf({ name: 'listed', skills: 'listed' }) });
  expect(listed.system).toContain(MARKERS.skills);
  expect(listed.withholdTools).not.toContain(SKILL_TOOL);
  const preload = await scopedChild(w, { scope: scopeOf({ name: 'preload', skills: 'preload' }) });
  expect(preload.system).toContain(MARKERS.skills);
  expect(preload.withholdTools).not.toContain(SKILL_TOOL);
});

test('a scope whose allow-list leaves out the skill tool states no skills index — the model could not load one anyway', async () => {
  const w = scopeWorld();
  const without = await scopedChild(w, { scope: scopeOf({ name: 'no-skill-tool', tools: ['todo'] }) });
  expect(without.system).not.toContain(MARKERS.skills);
  // A narrow allow-list changes the tools, never the standing rules: the edit-tool rule
  // is in the prompt whatever the scope offers.
  expect(without.system).toContain('never through a shell command that rewrites the file');
  expect(without.allowTools).toEqual(['todo']);
  // The allow-list naming the skill tool keeps the index, whatever the mode.
  const withTool = await scopedChild(w, { scope: scopeOf({ name: 'with-skill-tool', tools: ['todo', SKILL_TOOL] }) });
  expect(withTool.system).toContain(MARKERS.skills);
  // A wildcard tool list allows the skill tool too.
  const wild = await scopedChild(w, { scope: scopeOf({ name: 'wild', tools: [ALL_TOOLS] }) });
  expect(wild.system).toContain(MARKERS.skills);
});

test('a child with no scope and one under global produce the same prompt byte for byte', async () => {
  const w = scopeWorld();
  const plain = await scopedChild(w);
  const global = await scopedChild(w, { scope: GLOBAL_SCOPE });
  expect(global.system).toBe(plain.system);
  expect(global.withholdTools).toEqual(plain.withholdTools);
  expect(plain.system).toContain(MARKERS['agents-md']);
  expect(plain.system).toContain(MARKERS.skills);
});

test('a scoped child runs with its exact allow-list and toolLoading all, and passes no allowGroups', async () => {
  const w = scopeWorld();
  const scoped = await scopedChild(w, { scope: scopeOf({ name: 'only-todo', tools: ['todo'] }) });
  expect(scoped.allowTools).toEqual(['todo']);
  expect(scoped.toolLoading).toBe('all');
  expect(scoped.allowGroups).toBeUndefined();
  const wild = await scopedChild(w, { scope: scopeOf({ name: 'wide', tools: [ALL_TOOLS, '!safari:close_tab'] }) });
  expect(wild.toolLoading).toBe('all');
  expect(wild.allowTools).not.toContain('safari:close_tab');
  const plain = await scopedChild(w);
  expect(plain.allowTools).toBeUndefined();
  expect(plain.toolLoading).toBeUndefined();
});

test('a child that names no scope inherits its parent\'s — the same allow-list, toolLoading and dropped parts', async () => {
  const w = scopeWorld();
  const started = w.parent.startChild({
    kind: 'subagent', label: 'scoped', prompt: 'SCOPE-TASK-TEXT', by: 'model',
    summary: 'SCOPE-SUMMARY-TEXT', scope: BARE_SCOPE,
  }, 'j-scope');
  if ('refused' in started) throw new Error(`refused: ${started.refused}`);
  const g = started.child.startChild({ kind: 'task', label: 'nested', prompt: 'NESTED-TASK-TEXT', by: 'model' }, 'j-grand');
  if ('refused' in g) throw new Error(`refused: ${g.refused}`);
  w.seen.length = 0;
  await g.run();
  const got = w.seen.at(-1)!;
  for (const marker of Object.values(MARKERS)) expect(got.system).not.toContain(marker);
  expect(got.allowTools).toEqual([]);
  expect(got.toolLoading).toBe('all');
  started.child.close('exit');
  g.child.close('exit');
});

test('the conversation\'s starter preload resolves a scope-named skill and marks its origin', async () => {
  const w = scopeWorld();
  const got = agentStarterOf(w.parent).preload!([{ name: 'demo', scope: 'journal' }], 'job');
  expect(got.ok).toBe(true);
  if (!got.ok) return;
  expect(got.skills).toHaveLength(1);
  expect(got.skills[0]).toMatchObject({ id: 'demo', scope: 'journal' });
  expect(got.text).toContain('DEMO-BODY');
});
