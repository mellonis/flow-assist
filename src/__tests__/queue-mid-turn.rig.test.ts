// A message queued during a running turn reaches the model at the next request boundary —
// after the current tool results — as the person's message; taken back, it never goes;
// held (⇥), it waits for the turn's end, and so does one that names an image, with every
// message behind it. A turn being aborted takes none of it: the message waits for the
// run's end boundary, which is where the policy lives — a stop takes the queue up in a
// new turn, a failure or a conversation no view holds hands it back, and an item held
// across the abort lands there once. The queue line and the field are
// queue-mid-turn.e2e.test.ts.
import { afterEach, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { imageToken, loadImageFile } from '../assistant/images';
import { INTERACTIVE_ASK, type InteractiveDeps, type InteractiveSpawn } from '../assistant/interactive';
import { STOPPED_TURN } from '../assistant/system-prompt.ts';
import { ScriptedModel, handoff, longText } from './helpers/scripted';
import { closeRigs, conversationRig } from './helpers/conversation';
import { png } from './helpers/image-fixtures';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); });
type Msg = { role: string; content: unknown };

// The first round calls a tool and then holds: the person queues a message meanwhile.
async function heldTurn(...more: Parameters<ScriptedModel['script']>) {
  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }, { hold: true }], [{ text: 'Adjusted.' }], ...more);
  const rig = conversationRig(model);
  const turn = rig.conv.send('do the long thing');
  await rig.until(() => model.held);
  rig.conv.enqueue('not there, the other file');
  return { model, rig, turn, messages: (i: number) => rig.messages(i) as Msg[] };
}

test('a queued message reaches the model after the current step, as the person\'s message, and the turn goes on with it', async () => {
  const { model, rig, turn, messages } = await heldTurn();
  expect(rig.conv.queueWait(rig.conv.queue, 0)).toBe('step');
  expect(model.requests).toHaveLength(1);
  model.release();
  await turn;
  // Delivered at the boundary: after the call and its result, in the same turn.
  const sent = messages(1);
  const wire = sent.at(-1)!;
  expect(wire.role).toBe('user');
  // The model reads it framed as steered in mid-turn.
  expect(String(wire.content).startsWith('not there, the other file\n\n')).toBe(true);
  expect(String(wire.content)).toContain('steered in mid-turn');
  // One variant, never the other: the drain's wording is not on a delivered message.
  expect(String(wire.content)).not.toContain('previous turn');
  expect(sent.at(-2)!.role).toBe('tool');
  // No second turn was started for it.
  await rig.idle();
  expect(model.requests).toHaveLength(2);
  // And it stays in the model's history for the next turn, framed as it was sent.
  model.script([{ text: 'ok' }]);
  await rig.conv.send('next');
  expect(JSON.stringify(messages(2))).toContain('not there, the other file');
  expect(JSON.stringify(messages(2))).toContain('steered in mid-turn');
});

test('a delivered queued message goes to the model framed as steered in, and the row keeps it as typed', async () => {
  const { model, rig, turn, messages } = await heldTurn();
  model.release();
  await turn;
  const sent = messages(1);
  const wire = sent.at(-1) as Msg;
  expect(wire.role).toBe('user');
  expect(String(wire.content)).toContain('not there, the other file');
  expect(String(wire.content)).toContain('steered in mid-turn');
  expect(String(wire.content)).not.toContain('previous turn');
  // The screen row and the journal keep the text as typed; the row is marked as
  // delivered mid-turn, which is what the answer to it is drawn from.
  const row = rig.conv.messages.find((m) => m.role === 'user' && m.content === 'not there, the other file');
  expect(row).toEqual({ role: 'user', content: 'not there, the other file', midTurn: true });
  const rows = rig.journal().filter((e) => e.t === 'row' && e.role === 'user' && e.text === 'not there, the other file');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ midTurn: true });
  expect(JSON.stringify(rig.conv.messages)).not.toContain('steered in mid-turn');
  expect(JSON.stringify(rig.journal())).not.toContain('steered in mid-turn');
  expect(JSON.stringify(rig.conv.messages)).not.toContain('previous turn');
  expect(JSON.stringify(rig.journal())).not.toContain('previous turn');
});

test('↑ takes a queued message back before it is delivered', async () => {
  const { model, rig, turn, messages } = await heldTurn();
  expect(rig.conv.takeBackLast()).toBe('not there, the other file');
  expect(rig.conv.queue).toEqual([]);
  model.release();
  await turn;
  expect(JSON.stringify(messages(1))).not.toContain('not there');
});

test('⇥ on the empty field holds the queued message for the turn\'s end', async () => {
  const { model, rig, turn, messages } = await heldTurn([{ text: 'Now the other file.' }]);
  expect(rig.conv.toggleHold()).toBe(true);
  expect(rig.conv.queueWait(rig.conv.queue, 0)).toBe('end');
  model.release();
  await turn;
  await rig.until(() => rig.conv.lastAnswer() === 'Now the other file.');
  await rig.idle();
  // Not delivered mid-turn: the turn ended, then it went out as a turn of its own.
  expect(JSON.stringify(messages(1))).not.toContain('not there');
  expect(model.requests).toHaveLength(3);
  // The drain turn's wire message is framed as written while the previous turn ran; the
  // row and the journal keep the line as typed.
  const wire = messages(2).at(-1)! as Msg;
  expect(wire.role).toBe('user');
  expect(String(wire.content)).toContain('not there, the other file');
  expect(String(wire.content)).toContain('previous turn was running');
  expect(String(wire.content)).not.toContain('steered in mid-turn');
  const row = rig.conv.messages.find((m) => m.role === 'user' && m.content === 'not there, the other file');
  expect(row).toEqual({ role: 'user', content: 'not there, the other file' });
  expect(rig.journal().filter((e) => e.t === 'row' && e.text === 'not there, the other file')).toHaveLength(1);
  expect(JSON.stringify(rig.conv.messages)).not.toContain('previous turn');
  expect(JSON.stringify(rig.journal())).not.toContain('previous turn');
  // And it stays in the model's history for the next turn, framed as it was sent.
  model.script([{ text: 'ok' }]);
  await rig.conv.send('next');
  expect(JSON.stringify(messages(3))).toContain('not there, the other file');
  expect(JSON.stringify(messages(3))).toContain('previous turn was running');
});

test('a message typed while idle goes out unframed', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const rig = conversationRig(model);
  await rig.conv.send('do the long thing');
  const wire = (rig.messages(0) as Msg[]).at(-1)!;
  expect(wire.role).toBe('user');
  expect(wire.content).toBe('do the long thing');
});

test('a held queue holds a correction typed after it: both wait for the turn\'s end, the take-back is the surgical path', async () => {
  const { model, rig, turn, messages } = await heldTurn([{ text: 'Now the note.' }]);
  rig.conv.toggleHold(); // the queue is held: this note and any correction go at the turn's end
  rig.conv.enqueue('and a correction');
  expect(rig.conv.queueWait(rig.conv.queue, 0)).toBe('end');
  expect(rig.conv.queueWait(rig.conv.queue, 1)).toBe('end');
  // The surgical path: ↑ takes both lines back, the queue empties, the hold dies — a
  // re-queue starts unheld and reaches the model mid-turn again.
  expect(rig.conv.takeBackAllOwn()).toEqual(['not there, the other file', 'and a correction']);
  expect(rig.conv.held).toBe(false);
  rig.conv.enqueue('and a correction');
  expect(rig.conv.queueWait(rig.conv.queue, 0)).toBe('step');
  model.release();
  await turn;
  // The correction went in at the boundary; the note never went out (it is in the field).
  const wire = messages(1).at(-1)!;
  expect(wire.role).toBe('user');
  expect(String(wire.content).startsWith('and a correction\n\n')).toBe(true);
  expect(String(wire.content)).toContain('steered in mid-turn');
  expect(String(wire.content)).not.toContain('previous turn');
  expect(JSON.stringify(messages(1))).not.toContain('not there');
  await rig.idle();
  expect(model.requests).toHaveLength(2);
});

test('a message naming an image waits for the turn\'s end, and keeps the ones behind it waiting — the line says so for each', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-queue-img-'));
  const shot = path.join(dir, 'shot.png');
  fs.writeFileSync(shot, png(40, 30));
  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }, { hold: true }], [{ text: 'Adjusted.' }], [{ text: 'Saw the image.' }], [{ text: 'And the rest.' }]);
  const rig = conversationRig(model);
  const messages = (i: number) => rig.messages(i) as Msg[];
  const turn = rig.conv.send('do the long thing');
  await rig.until(() => model.held);
  const loaded = loadImageFile(shot, rig.root, 10 * 1024 * 1024);
  if (!loaded.ok) throw new Error(loaded.error);
  const n = rig.conv.attachImage(loaded);
  rig.conv.enqueue(`${imageToken(n)} look at this`);
  rig.conv.enqueue('and then this');
  expect(rig.conv.queueWait(rig.conv.queue, 0)).toBe('image');
  expect(rig.conv.queueWait(rig.conv.queue, 1)).toBe('behind');
  model.release();
  await turn;
  await rig.until(() => rig.conv.lastAnswer() === 'And the rest.');
  // Nothing was delivered mid-turn: the image and the text after it went in order after.
  expect(JSON.stringify(messages(1))).not.toContain('look at this');
  expect(JSON.stringify(messages(1))).not.toContain('and then this');
  // Each went out as its own turn, framed as written while the previous turn ran.
  const first = messages(2).at(-1)!;
  expect(first.role).toBe('user');
  // The text part is the frame; the image rides beside it as a part of its own.
  const firstParts = first.content as { type: string; text?: string }[];
  expect(firstParts[0]!.type).toBe('text');
  expect(firstParts[0]!.text!.startsWith(`${imageToken(n)} look at this\n\n`)).toBe(true);
  expect(firstParts[0]!.text).toContain('previous turn was running');
  expect(firstParts[0]!.text).not.toContain('steered in mid-turn');
  expect(firstParts.some((p) => p.type === 'image_url')).toBe(true);
  const second = messages(3).at(-1)!;
  expect(second.role).toBe('user');
  expect(String(second.content)).toContain('previous turn was running');
  expect(String(second.content)).not.toContain('steered in mid-turn');
});

test('a stopped turn with one queued message takes it up in a new turn under the stopped line', async () => {
  const { model, rig, turn, messages } = await heldTurn();
  expect(rig.conv.stop('^c')).toBe(true);
  await turn;
  expect(rig.conv.lastEnd).toMatchObject({ outcome: 'stopped' });
  // The run's end takes the queue up: its head goes out in a turn of its own.
  await rig.until(() => model.requests.length === 2);
  await rig.idle();
  const wire = messages(1).at(-1)!;
  expect(wire.role).toBe('user');
  expect(String(wire.content)).toContain('not there, the other file');
  // It draws as a turn does, under the stopped line of the one it followed: the
  // message is the person's own row, and the turn's steps follow it.
  const rows = rig.conv.messages;
  const at = rows.findIndex((m) => m.role === 'user' && m.content === 'not there, the other file');
  expect(at).toBeGreaterThan(rows.findIndex((m) => m.stopped));
  expect(rows.findIndex((m) => m.role === 'assistant' && String(m.content).includes('Adjusted.'))).toBeGreaterThan(at);
});

test('a stopped turn\'s queue runs as a new turn: the message appears as the person\'s own row under the stopped line, no frame invented in it', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }, { hold: true }], [{ text: 'Right file.' }, { hold: true }], [{ text: 'Then this.' }]);
  const rig = conversationRig(model);
  const turn = rig.conv.send('do the long thing');
  await rig.until(() => model.held);
  rig.conv.enqueue('not there, the other file');
  rig.conv.enqueue('and then this');
  expect(rig.conv.stop('^c')).toBe(true);
  await turn;
  expect(rig.conv.lastEnd).toMatchObject({ outcome: 'stopped' });
  // The run's end takes the head up in a new turn; the rest stays queued, in order.
  await rig.until(() => model.requests.length === 2 && model.held);
  expect(rig.conv.queue.map((m) => m.text)).toEqual(['and then this']);
  const wire = rig.messages(1).at(-1)!;
  expect(wire.role).toBe('user');
  expect(String(wire.content)).toContain('not there, the other file');
  // The model reads it framed as written while the previous turn ran — the frame is
  // the model's. The row is the message as typed, under the stopped line.
  expect(String(wire.content)).toContain('previous turn was running');
  const row = rig.conv.messages.find((m) => m.role === 'user' && m.content === 'not there, the other file');
  expect(row).toEqual({ role: 'user', content: 'not there, the other file' });
  expect(JSON.stringify(rig.conv.messages)).not.toContain('previous turn was running');
  expect(rig.conv.messages.findIndex((m) => m === row)).toBeGreaterThan(rig.conv.messages.findIndex((m) => m.stopped));
  // The rest goes on at the new turn's end, in order: the queue runs.
  model.release();
  await rig.idle();
  expect(rig.conv.queue).toEqual([]);
  expect(model.requests).toHaveLength(3);
});

test('a stopped !command with one queued message runs it in a new turn', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Adjusted.' }]);
  const rig = conversationRig(model);
  const run = rig.conv.runShell('sleep 30');
  rig.conv.enqueue('not there, the other file');
  await new Promise((r) => setTimeout(r, 50));
  expect(rig.conv.stop('^c')).toBe(true); // the key's cap names the stop
  await run;
  expect(rig.conv.lastEnd).toMatchObject({ kind: 'shell', outcome: 'stopped' });
  // The run's end boundary takes the queue up: its head goes out as a turn of its own.
  await rig.until(() => model.requests.length === 1);
  await rig.idle();
  const wire = rig.messages(0).at(-1)!;
  expect(wire.role).toBe('user');
  expect(String(wire.content)).toContain('not there, the other file');
  // The model reads it framed as written while the previous turn ran — the frame the
  // boundary puts on a queued message it takes up in a new turn.
  expect(String(wire.content)).toContain('previous turn was running');
});

test('a failed run\'s queue comes back into the field, it does not run', async () => {
  const model = new ScriptedModel();
  model.wire = 'anthropic'; // the wire an `error` step fails as the provider's error event
  model.script([{ text: 'Looking, ' }, { hold: true }, { error: { type: 'overloaded_error', message: 'Overloaded' } }]);
  const rig = conversationRig(model, { ai: { providers: { default: { default: true, wire: 'anthropic', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } } } });
  const turn = rig.conv.send('do the long thing');
  await rig.until(() => model.held);
  rig.conv.enqueue('not there, the other file');
  model.release();
  await turn;
  expect(rig.conv.lastEnd).toMatchObject({ outcome: 'failed' });
  await rig.idle();
  // Nothing runs behind a failure: the queue is the person's, whole and in order.
  expect(model.requests).toHaveLength(1);
  expect(rig.conv.queue.map((m) => m.text)).toEqual(['not there, the other file']);
  // What the chat's failed restore takes back into the field.
  expect(rig.conv.restoreQueue()).toEqual(['not there, the other file']);
});

test('a stopped headless session keeps its queue as the kept draft for the next attach', async () => {
  const { model, rig, turn } = await heldTurn();
  // The chat moves on mid-turn: the session works on with no view to take its queue.
  const { left } = rig.switchTo();
  expect(left.stop('^c')).toBe(true);
  await turn;
  expect(left.lastEnd).toMatchObject({ outcome: 'stopped' });
  await rig.idle();
  // Nothing runs behind the stop: the texts wait as the kept draft, come back on attach.
  expect(model.requests).toHaveLength(1);
  expect(left.queue.map((m) => m.text)).toEqual([]);
  expect(left.keptDraft).toBe('not there, the other file');
});

// Whatever the run's end: a session the chat left has no view to take its queue up into a
// turn, so the texts wait as the kept draft — a well-ended run behaves like a stopped one.
test('a session the chat left keeps its queued texts however its run ends', async () => {
  const { model, rig, turn } = await heldTurn();
  rig.conv.toggleHold(); // ⇥-held: waits for the turn's end whatever a boundary does
  const { left } = rig.switchTo();
  model.release();
  await turn;
  await rig.idle();
  expect(left.lastEnd).toMatchObject({ outcome: 'answer' });
  // Nothing runs behind the leave: the two rounds are the turn's own.
  expect(model.requests).toHaveLength(2);
  expect(left.queue.map((m) => m.text)).toEqual([]);
  expect(left.keptDraft).toBe('not there, the other file');
});

// A `run_command` running when the person stops the turn: the command is killed and its
// call answers as stopped, and whatever the boundary does next must feed only a turn that
// is still alive.
async function dyingCommandTurn() {
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: "printf 'started\\n'; sleep 30" } }], [{ text: 'Ran.' }]);
  const rig = conversationRig(model);
  const turn = rig.conv.send('run the long command');
  await rig.until(() => rig.pending() !== null);
  rig.answerNext(true);
  // The command is running — its first print is in the journal — so the stop kills it.
  await rig.until(() => rig.journal().some((e) => e.t === 'call-out' && typeof e.text === 'string' && e.text.includes('started')));
  return { model, rig, turn };
}

test('a steer into a turn being aborted does not consume the message: it waits for the boundary', async () => {
  // a run_command tool is killed by Esc; a message queued in the dying second
  // survives: the queue still holds it when the run's end boundary is reached
  const { model, rig, turn } = await dyingCommandTurn();
  // The stop begins the kill; the message arrives while the tool is being killed.
  expect(rig.conv.stop('')).toBe(true); // Esc
  rig.conv.enqueue('not there, the other file');
  await turn;
  expect(rig.conv.lastEnd).toMatchObject({ outcome: 'stopped' });
  // Still the person's at the boundary, before its zero-delay take-up runs: the
  // dying request carried nothing of it.
  expect(rig.conv.queue.map((m) => m.text)).toEqual(['not there, the other file']);
  // The boundary then takes it up: the text goes out as the person's own message
  // of a new turn.
  await rig.until(() => model.requests.length === 2);
  await rig.idle();
  expect(String(rig.messages(1).at(-1)!.content)).toContain('not there, the other file');
});

test('a stop whose queue head was taken back lands the inbox as rows and starts no turn', async () => {
  const { model, rig, turn } = await heldTurn();
  // A job of the model's ends during the turn: its end waits in the inbox.
  const r = rig.conv.startJob({ command: 'echo during', cwd: rig.conv.shell.cwd(), by: 'model' });
  if (!('job' in r)) throw new Error(r.refused);
  await r.job.wait(5000);
  await rig.until(() => rig.conv.inbox.length === 1);
  expect(rig.conv.stop('^c')).toBe(true);
  await turn;
  // ↑ takes the queue's head back in the same tick, before the boundary's zero-delay
  // take-up runs. Nothing is left to run, so the inbox lands as rows: the interrupt
  // adds no follow-up.
  expect(rig.conv.takeBackLast()).toBe('not there, the other file');
  await rig.idle();
  expect(model.requests).toHaveLength(1);
  expect(rig.conv.inbox).toEqual([]);
  expect(rig.conv.rows().filter((m) => m.role === 'bg')).toHaveLength(1);
  expect(rig.journal().filter((e) => e.t === 'row' && e.role === 'bg')).toHaveLength(1);
});

test('a model\'s shell end held back on an aborted turn lands at the run\'s end exactly once — not vanishing, not double-presented', async () => {
  const { model, rig, turn } = await dyingCommandTurn();
  // A job of the model's ends while the tool runs: its end waits in the inbox, held
  // by the running turn and skipped by the abort guard of a request that will die.
  const r = rig.conv.startJob({ command: 'echo during', cwd: rig.conv.shell.cwd(), by: 'model' });
  if (!('job' in r)) throw new Error(r.refused);
  await r.job.wait(5000);
  await rig.until(() => rig.conv.inbox.length === 1);
  expect(rig.conv.stop('')).toBe(true); // Esc
  await turn;
  await rig.idle();
  // The request that died carried none of it, and the run's end landed it once: one
  // row, one history entry, one journal line, the inbox empty — and no wake turn.
  expect(JSON.stringify(rig.messages(1))).not.toContain('shell-end');
  expect(rig.conv.inbox).toEqual([]);
  expect(rig.conv.rows().filter((m) => m.role === 'bg')).toHaveLength(1);
  expect(rig.conv.api.filter((m) => m.role === 'bg')).toHaveLength(1);
  expect(rig.journal().filter((e) => e.t === 'row' && e.role === 'bg')).toHaveLength(1);
  expect(rig.conv.rows().filter((m) => m.role === 'bg')[0]!.content).toContain('sh-1 · echo during');
});

test('STOPPED_TURN is recorded for the stopped turn only; the next turn\'s message is a normal user message', async () => {
  // apiHistory after take-up: one STOPPED_TURN assistant entry (the dead turn),
  // the queued text as `role: 'user'` — never sent through the dead request
  const { model, rig, turn } = await dyingCommandTurn();
  expect(rig.conv.stop('')).toBe(true); // Esc
  rig.conv.enqueue('use the other file');
  await turn;
  expect(rig.conv.queue.map((m) => m.text)).toEqual(['use the other file']);
  // The run's end boundary takes it up: the text goes out as the person's own
  // message of a new turn.
  await rig.until(() => model.requests.length === 2);
  await rig.idle();
  const sent = rig.sent();
  // The dead turn is closed in the model's own voice, once, and the queued text is the
  // person's user message right after it — never content the dead request carried.
  expect(sent.filter((m) => m.role === 'assistant' && m.content === STOPPED_TURN)).toHaveLength(1);
  expect(sent.at(-2)).toMatchObject({ role: 'assistant', content: STOPPED_TURN });
  expect(sent.at(-1)!.role).toBe('user');
  expect(String(sent.at(-1)!.content)).toContain('use the other file');
  expect(JSON.stringify(sent.slice(0, -1))).not.toContain('use the other file');
});

// ── The compaction window ───────────────────────────────────────────────────
// The mid-turn drain is committed with the request it drained for. The automatic
// compaction between its two halves is a window the person may abort in — and an
// abort there takes nothing: the message goes back into the queue and meets the
// run's end boundary like every message typed into a turn that dies.

test('an abort during the automatic compaction keeps the drained message in the queue for the run\'s end', async () => {
  const WINDOW = 20_000;
  const model = new ScriptedModel();
  // A first answer weights the window; the second turn's first round writes a lot and
  // calls a tool, so the request after it passes the threshold and is compacted
  // first — with the queued message counted into that check. The fill is the story's own
  // budget: it shares the window with the prompt and tool surface that every request
  // carries.
  model.script([{ text: longText(Math.ceil(WINDOW * 0.28 * 4)) }]);
  const rig = conversationRig(model, { ai: { contextWindow: WINDOW, autoCompact: { enabled: true, threshold: 0.8 } } });
  // The compaction's one-shot request — the window this test aborts in — hangs on its
  // signal like a summarizer that takes its time and hears Esc. The first one only:
  // the turn the boundary later starts may compact on its own.
  const scripted = globalThis.fetch as (url: string, init: RequestInit) => Promise<Response>;
  let held = 0;
  let compacting!: () => void;
  const compactStarted = new Promise<void>((r) => { compacting = r; });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if ((JSON.parse(String(init.body)) as { stream?: boolean }).stream === true || held++) return scripted(url, init);
    compacting();
    await new Promise<never>((_r, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')), { once: true });
    });
  }) as typeof fetch;
  await rig.conv.send('fill the window');
  await rig.idle();
  // What the window already holds (the first turn and the prompt around it): the next
  // round's answer is sized to pass the threshold with it and the queued message in —
  // and never before the round has run.
  const base = rig.conv.contextReading().used;
  // The window must start the round UNDER the threshold — the crossing is the round's
  // answer and the queued message's work — and the band pins the real weight on that
  // start: the prompt + tool surface (its weight at this write is what the fill above is
  // cut against). A tool description that grows breaks the pin first, and the sizes are
  // re-cut against its floor before this premise can fail for a reason no line names.
  expect(base).toBeGreaterThanOrEqual(WINDOW * 0.63);
  expect(base).toBeLessThan(WINDOW * 0.75);
  expect(base).toBeLessThan(WINDOW * 0.8);
  model.script(
    [{ text: longText(Math.ceil((WINDOW * 0.9 - base) * 4)), tool: 'datetime', args: {} }, { hold: true }],
    // The window stays over the threshold with its compaction aborted: the turn the
    // boundary starts compacts before its own first request, then asks its question.
    [{ text: handoff(`TAKEUP ${'f'.repeat(1500)}`) }],
    [{ text: 'Adjusted.' }],
  );
  const turn = rig.conv.send('do the long thing');
  await rig.until(() => model.held);
  // The message is queued while the round runs; the next request boundary drains it
  // and — its size check with the message in — starts the compaction.
  rig.conv.enqueue('not there, the other file');
  model.release();
  await compactStarted;
  // The person aborts inside the compaction window.
  expect(rig.conv.stop('^c')).toBe(true);
  await turn;
  expect(rig.conv.lastEnd).toMatchObject({ outcome: 'stopped' });
  // Nothing swallows the message: at the run's end the queue still holds it.
  expect(rig.conv.queue.map((m) => m.text)).toEqual(['not there, the other file']);
  // The boundary takes it up in a new turn, so a later request carries it.
  await rig.until(() => model.requests.length === 4);
  await rig.idle();
  const wire = rig.messages(3).at(-1)!;
  expect(wire.role).toBe('user');
  expect(String(wire.content)).toContain('not there, the other file');
  expect(String(wire.content)).toContain('previous turn was running');
  // Once on screen and once in the journal, both from the turn that carried it: the
  // drain whose request died never claimed the message.
  expect(rig.conv.rows().filter((m) => m.role === 'user' && m.content === 'not there, the other file')).toHaveLength(1);
  const journaled = rig.journal().filter((e) => e.t === 'row' && e.text === 'not there, the other file');
  expect(journaled).toHaveLength(1);
  expect(journaled[0]).not.toMatchObject({ midTurn: true });
});

// ── The judged boundary race ─────────────────────────────────────────────────
// The message typed in the dying second of the work being stopped — a step, a
// `!command`, a `!!command` — is never consumed by the dying run and never dropped: the
// run's end boundary takes it up in a new turn. A stop with an empty queue takes nothing
// up and starts no turn, and the interrupt leaves no note behind it.

test('a message queued in the dying second of a stopped step runs in a new turn', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Looking, ' }, { hold: true }], [{ text: 'Adjusted.' }]);
  const rig = conversationRig(model);
  const turn = rig.conv.send('do the long thing');
  await rig.until(() => model.held);
  // The stop is in flight and the step is dying when the person types.
  expect(rig.conv.stop('^c')).toBe(true);
  rig.conv.enqueue('not there, the other file');
  await turn;
  expect(rig.conv.lastEnd).toMatchObject({ outcome: 'stopped' });
  // The run's end takes the queue up: the text goes out as the person's own message
  // of a new turn, under the step's `stopped` line.
  await rig.until(() => model.requests.length === 2);
  await rig.idle();
  const wire = rig.messages(1).at(-1)!;
  expect(wire.role).toBe('user');
  expect(String(wire.content)).toContain('not there, the other file');
  const rows = rig.conv.messages;
  const at = rows.findIndex((m) => m.role === 'user' && m.content === 'not there, the other file');
  const stoppedAt = rows.findIndex((m) => m.stopped);
  expect(stoppedAt).toBeGreaterThanOrEqual(0);
  expect(at).toBeGreaterThan(stoppedAt);
});

test('a message queued in the dying second of a stopped !command runs in a new turn', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Adjusted.' }]);
  const rig = conversationRig(model);
  // The command prints once and sleeps on. Its first print in the journal is the
  // spawn's `started`: the stop gates on the command having spawned, never on a
  // delay — the host's own `/bin/sh` takes no spawn callback, unlike `!!command`'s
  // `interactive.spawn`.
  const run = rig.conv.runShell("printf 'started\\n'; sleep 30");
  await rig.until(() => rig.journal().some((e) => e.t === 'shell-out' && typeof e.text === 'string' && e.text.includes('started')));
  // The stop is killing the command when the person types.
  expect(rig.conv.stop('^c')).toBe(true);
  rig.conv.enqueue('not there, the other file');
  await run;
  expect(rig.conv.lastEnd).toMatchObject({ kind: 'shell', outcome: 'stopped' });
  // The run's end boundary takes the queue up: its head goes out as a turn of its own.
  await rig.until(() => model.requests.length === 1);
  await rig.idle();
  const wire = rig.messages(0).at(-1)!;
  expect(wire.role).toBe('user');
  expect(String(wire.content)).toContain('not there, the other file');
  // Framed as written while the previous run went on — the frame the boundary puts on a
  // queued message it takes up in a new turn.
  expect(String(wire.content)).toContain('previous turn was running');
});

test('a message queued in the dying second of a stopped !!command runs in a new turn', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let started!: () => void;
  const running = new Promise<void>((r) => { started = r; });
  // The program holds the terminal past the person's stop and returns after it — with a
  // recording in hand, the only thing an ask turn would have read.
  const spawn: InteractiveSpawn = async (_file, args) => {
    started();
    await gate;
    fs.writeFileSync(args[1]!, 'printed\r\n');
    return { code: 0, signal: null };
  };
  const model = new ScriptedModel();
  model.script([{ text: 'Right file.' }]);
  const rig = conversationRig(model);
  (rig.services as unknown as { interactive?: InteractiveDeps }).interactive = { detect: () => 'bsd', spawn, signals: new EventEmitter() };
  const run = rig.conv.runShell('top', true);
  await running;
  // The program is still returning when the person stops and types.
  expect(rig.conv.stop('^c')).toBe(true);
  rig.conv.enqueue('not there, the other file');
  release();
  await run;
  expect(rig.conv.lastEnd).toMatchObject({ kind: 'interactive', outcome: 'stopped', stoppedBy: '^c' });
  // The run's end boundary takes the queue up: its head goes out as the person's own
  // message of a new turn — and no ask turn starts behind a stopped run.
  await rig.until(() => model.requests.length === 1);
  await rig.idle();
  const wire = rig.messages(0).at(-1)!;
  expect(wire.role).toBe('user');
  expect(String(wire.content)).toContain('not there, the other file');
  expect(String(wire.content)).toContain('previous turn was running');
  expect(JSON.stringify(rig.messages(0))).not.toContain(INTERACTIVE_ASK);
});

test('a stop with an empty queue: no new turn, no note', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }, { hold: true }], [{ text: 'Adjusted.' }]);
  const rig = conversationRig(model);
  const turn = rig.conv.send('do the long thing');
  await rig.until(() => model.held);
  // A job of the model's ends during the turn: its end waits in the inbox. Nothing is
  // queued behind the stop.
  const r = rig.conv.startJob({ command: 'echo during', cwd: rig.conv.shell.cwd(), by: 'model' });
  if (!('job' in r)) throw new Error(r.refused);
  await r.job.wait(5000);
  await rig.until(() => rig.conv.inbox.length === 1);
  expect(rig.conv.stop('^c')).toBe(true);
  await turn;
  expect(rig.conv.lastEnd).toMatchObject({ outcome: 'stopped' });
  await rig.idle();
  // The queue is empty: the stop takes nothing up and the interrupt adds no follow-up
  // turn and no note. What waited in the inbox lands as rows.
  expect(model.requests).toHaveLength(1);
  expect(rig.conv.queue).toEqual([]);
  expect(rig.conv.rows().filter((m) => m.role === 'bg')).toHaveLength(1);
  expect(rig.conv.rows().filter((m) => m.role === 'note')).toEqual([]);
  expect(rig.journal().filter((e) => e.t === 'row' && e.role === 'note')).toEqual([]);
});
