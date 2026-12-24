// A session the chat switches to keeps its place: its unfolded blocks, its notes mode,
// the line it was reading and the caret in its draft come back by the session's own id,
// whether the brain took it back live or read it from its file. A session this chat has
// never seen and a cleared one open as any saved session does — folded, on the config's
// notes mode, at its end (chat-spec.md (The chat draws a `Conversation`'s snapshot)).
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { adopt, allFolded, isOpen } from '../assistant/folds.ts';
import { recalledFolds, rememberView } from '../assistant/view-memory.ts';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil } from './helpers/scripted';
import { sessionFiles } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const dirOf = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fa-view-memory-'));
type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
const rowOf = (ui: UI, text: string) => frameOf(ui).split('\n').findIndex((r) => r.includes(text));
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
// A click on the row that draws `text`, on the text's own cell: the chat sits where the
// layout puts it — the whole terminal, or a panel beside a plugin's screen — so the cell's
// column comes from the frame, never a fixed one. One press and one release on that cell
// opens the block under it.
async function click(ui: UI, text: string) {
  const rows = frameOf(ui).split('\n');
  const y = rows.findIndex((r) => r.includes(text));
  if (y < 0) throw new Error(`click: no row with "${text}"`);
  const x = rows[y]!.indexOf(text);
  ui.backend.mouse('down', x, y);
  ui.backend.mouse('up', x, y);
  await settle(6);
}
// Opens the picker, walks the cursor to the row holding `text`, and takes it with ⏎.
async function pick(ui: UI, text: string) {
  ui.backend.press({ name: 's', ctrl: true });
  await settle(3);
  const rows = frameOf(ui).split('\n').filter((r) => / msgs? │/.test(r));
  const at = rows.findIndex((r) => r.includes(text));
  if (at < 0) throw new Error(`pick: no row with ${text}`);
  for (let i = 0; i < at; i++) { await ui.press('down'); await settle(1); }
  await ui.press('return');
  await settle(4);
}
const OPEN = /▾ (?:\+ )?1 tool/;
const FOLDED = /▸ (?:\+ )?1 tool/;
// Docked on the right on a wide terminal: a chat with the whole terminal covers the line a
// toast draws on, and these tests read what `/notes`, a resume and a left session's end say
// on it. The terminal runs wide so the panel keeps the rows these tests read on one line
// each.
const dock = { plugins: { assistant: { mode: 'panel', panel: { side: 'right', size: 60 } } } };

// A: a turn with a tool call, its notes mode moved to `open` and its trail opened by a
// click there, then a second turn held; A is left by `/new` and B, a plain session, is on
// screen. `how` goes back to A.
async function leftWhileHeld(dir: string) {
  const model = new ScriptedModel();
  const aSub = model.when((req) => firstUser(req).includes('session A question'));
  aSub.script(
    [{ tool: 'datetime', args: {} }],
    [{ text: 'A first.' }],
    [{ hold: true }, { text: 'A final answer.' }],
  );
  model.script([{ text: 'B answer.' }]);
  const ui = await bootApp(model, 220, 34, undefined, { sessions: { dir }, ...dock }, { toastMs: 10_000 });
  await ui.press('F');
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A first.'));
  await settle(6);
  // In `open` notes nothing is grouped: the trail's own line is the block, and the click
  // that opens it is the one the session must remember.
  await ask(ui, '/notes open');
  await settle(4);
  expect(frameOf(ui)).toContain('notes: open');
  await click(ui, '1 tool: datetime');
  expect(frameOf(ui)).toMatch(OPEN);
  await ask(ui, 'session A again');
  await settleUntil(() => aSub.held);
  await ask(ui, '/new');
  await settle(4);
  await ask(ui, 'session B question');
  await settleUntil(() => frameOf(ui).includes('B answer.'));
  await settle(4);
  // Nothing of A's view is on B's screen.
  expect(frameOf(ui)).not.toMatch(OPEN);
  await ask(ui, '/notes');
  await settle(4);
  expect(frameOf(ui)).toContain('notes: step');
  return { ui, aSub, model };
}

for (const how of ['the picker', '/resume'] as const) {
  test(`a session taken back through ${how} while it is open here keeps its unfolded block and its notes mode`, async () => {
    const { ui, aSub } = await leftWhileHeld(dirOf());
    if (how === 'the picker') await pick(ui, 'session A question');
    else { await ask(ui, '/resume 2'); await settle(6); }
    expect(frameOf(ui)).toContain('Resumed «session A question»');
    expect(frameOf(ui)).toContain('A first.');
    expect(frameOf(ui)).toMatch(OPEN);
    expect(frameOf(ui)).not.toMatch(FOLDED);
    await ask(ui, '/notes');
    await settle(4);
    expect(frameOf(ui)).toContain('notes: open');
    aSub.release();
    await settleUntil(() => frameOf(ui).includes('A final answer.'));
    ui.app.unmount();
  });
}

test('a session put away while it was left comes back with its folds and notes mode, though it is read from its file', async () => {
  const { ui, aSub } = await leftWhileHeld(dirOf());
  // Its turn ends while it is away: nothing of its own is left, so it is put away and
  // the next open reads it from its file — the view comes back by the session's own id.
  aSub.release();
  await settleUntil(() => frameOf(ui).includes('finished — its answer is unread'));
  await pick(ui, 'session A question');
  expect(frameOf(ui)).toContain('A final answer.');
  expect(frameOf(ui)).toMatch(OPEN);
  expect(frameOf(ui)).not.toMatch(FOLDED);
  await ask(ui, '/notes');
  await settle(4);
  expect(frameOf(ui)).toContain('notes: open');
  ui.app.unmount();
});

test('/clear folds everything and never brings back what the session had open', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'datetime', args: {} }], [{ text: 'It is Tuesday.' }],
    [{ tool: 'datetime', args: {} }], [{ text: 'Still Tuesday.' }],
  );
  const ui = await bootApp(model, 100, 34);
  await ui.press('F');
  await ask(ui, 'what day is it?');
  await settleUntil(() => frameOf(ui).includes('It is Tuesday.'));
  await settle(6);
  await click(ui, '+ 1 tool');
  expect(frameOf(ui)).toMatch(OPEN);
  await ask(ui, '/clear');
  await settle(8);
  expect(frameOf(ui)).not.toContain('1 tool');
  await ask(ui, 'and now?');
  await settleUntil(() => frameOf(ui).includes('Still Tuesday.'));
  await settle(6);
  expect(frameOf(ui)).toMatch(FOLDED);
  expect(frameOf(ui)).not.toMatch(OPEN);
  ui.app.unmount();
});

test('an entry shares no exception set with the live folds: a click made after it was written does not reach it', () => {
  const live = { open: false, except: new Set(['1:calls']) };
  const entry = rememberView(live, 'open', null, null);
  live.except.add('3:calls');
  expect([...entry.folds.except]).toEqual(['1:calls']);
  // And the folds it hands back are the chat's to change.
  const back = recalledFolds(entry);
  (back.except as Set<string>).add('5:calls');
  expect([...entry.folds.except]).toEqual(['1:calls']);
  expect(allFolded().except.size).toBe(0);
});

test('a latched state survives a leave-and-return: the entry keeps the latches and nothing pops open', () => {
  // A dark conversation the person left: two blocks latched shut at their arrival, and
  // one that latched open while a peek was showing (the peek is closed by now — its
  // exception is gone).
  const live = { open: false, except: new Set(['3:tools:0']), settled: new Set(['1:tools:0', '2:tools:0', '3:tools:0']) };
  const entry = rememberView(live, 'step', null, null);
  const back = recalledFolds(entry);
  // The remembered state carries the latches themselves…
  expect([...(back.settled ?? [])].sort()).toEqual(['1:tools:0', '2:tools:0', '3:tools:0']);
  // …and the first draw after the return re-admits nothing: the folds read exactly as
  // they were left. Without the latches the one exception reads as a fresh peek, the
  // room reads lit, and every block of the conversation pops open behind the person.
  adopt(back, ['1:tools:0', '2:tools:0', '3:tools:0']);
  expect(isOpen(back, '1:tools:0')).toBe(false);
  expect(isOpen(back, '2:tools:0')).toBe(false);
  expect(isOpen(back, '3:tools:0')).toBe(true);
  // And what arrives after the return reads the room it returned to — dark here.
  adopt(back, ['4:tools:0']);
  expect(isOpen(back, '4:tools:0')).toBe(false);
});

// ─── The place in the list ────────────────────────────────────────────────────
// A: a turn with a tool call (its block opened by a click, so the rows above the place
// are laid out with the restored folds) and, in a later turn, thirty remarks, then a second turn held on
// its first step. `scrolled` pages up first. A is left by `/new`; while it is away its
// held step goes on and lands a tool call in it.
const REMARKS = Array.from({ length: 30 }, (_, i) => `Remark number ${i + 1}.`).join('\n\n');
const topRemark = (ui: UI) => Number(/Remark number (\d+)\./.exec(frameOf(ui))?.[1] ?? NaN);
async function leftInPlace(scrolled: boolean) {
  const model = new ScriptedModel();
  const aSub = model.when((req) => firstUser(req).includes('session A question'));
  aSub.script(
    [{ tool: 'datetime', args: {} }],
    [{ text: 'A first.' }],
    [{ text: REMARKS }],
    [{ hold: true }, { tool: 'datetime', args: {} }],
    [{ hold: true }, { text: 'Closing words.' }],
  );
  model.script([{ text: 'B answer.' }]);
  const ui = await bootApp(model, 220, 24, undefined, { sessions: { dir: dirOf() }, ...dock }, { toastMs: 10_000 });
  await ui.press('F');
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A first.'));
  await settle(6);
  await ask(ui, 'session A remarks');
  // The answer is 30 lines: the view lands on its FIRST row (the eye-landing rule — the
  // last line is below the window), so the drawn evidence is remark 1, not remark 30.
  await settleUntil(() => frameOf(ui).includes('Remark number 1.'));
  await settle(6);
  await ask(ui, 'session A again');
  await settleUntil(() => aSub.held);
  if (scrolled) {
    for (let i = 0; i < 40 && rowOf(ui, '+ 1 tool') < 0; i++) await ui.press('pageup');
    await click(ui, '+ 1 tool');
    expect(frameOf(ui)).toMatch(OPEN);
    for (let i = 0; i < 2; i++) await ui.press('pagedown');
    await settle(6);
  }
  const before = topRemark(ui);
  const line = rowOf(ui, `Remark number ${before}.`);
  await ask(ui, '/new');
  await settle(4);
  await ask(ui, 'session B question');
  await settleUntil(() => frameOf(ui).includes('B answer.'));
  await settle(4);
  // Rows reach A while it is away.
  aSub.release();
  await settleUntil(() => aSub.held);
  await settle(10);
  return { ui, aSub, before, line };
}

test('a session left scrolled up comes back at the same line, though rows arrived while it was away', async () => {
  const { ui, aSub, before, line } = await leftInPlace(true);
  expect(before).toBeLessThan(30);
  await pick(ui, 'session A question');
  expect(frameOf(ui)).toContain('Resumed «session A question»');
  // The very row, not only the remark: the opened block above it is a row or two.
  expect(topRemark(ui)).toBe(before);
  expect(rowOf(ui, `Remark number ${before}.`)).toBe(line);
  expect(frameOf(ui)).not.toContain('Remark number 30.');
  aSub.release();
  await settle(6);
  ui.app.unmount();
});

test('a session left at its end comes back at its end, and follows what arrives next', async () => {
  const { ui, aSub } = await leftInPlace(false);
  await pick(ui, 'session A question');
  expect(frameOf(ui)).toContain('Resumed «session A question»');
  expect(frameOf(ui)).toMatch(/1 tool/);
  aSub.release();
  await settleUntil(() => frameOf(ui).includes('Closing words.'));
  expect(frameOf(ui)).toContain('Closing words.');
  ui.app.unmount();
});

// A: the same conversation as `leftInPlace`, with a last step that ends its turn: released
// while A is away it leaves nothing of A's own running, so A is written and put away —
// the open that follows reads it from its file.
async function leftInPlacePutAway() {
  const model = new ScriptedModel();
  const aSub = model.when((req) => firstUser(req).includes('session A question'));
  aSub.script(
    [{ tool: 'datetime', args: {} }],
    [{ text: 'A first.' }],
    [{ text: REMARKS }],
    [{ hold: true }, { text: 'Closing words.' }],
  );
  model.script([{ text: 'B answer.' }]);
  const ui = await bootApp(model, 220, 24, undefined, { sessions: { dir: dirOf() }, ...dock }, { toastMs: 10_000 });
  await ui.press('F');
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A first.'));
  await settle(6);
  await ask(ui, 'session A remarks');
  await settleUntil(() => frameOf(ui).includes('Remark number 1.'));
  await settle(6);
  await ask(ui, 'session A again');
  await settleUntil(() => aSub.held);
  // The opened block sits above the place: it has to be on screen to be clicked.
  for (let i = 0; i < 40 && rowOf(ui, '+ 1 tool') < 0; i++) await ui.press('pageup');
  await click(ui, '+ 1 tool');
  expect(frameOf(ui)).toMatch(OPEN);
  for (let i = 0; i < 2; i++) await ui.press('pagedown');
  await settle(6);
  const before = topRemark(ui);
  const line = rowOf(ui, `Remark number ${before}.`);
  await ask(ui, '/new');
  await settle(4);
  await ask(ui, 'session B question');
  await settleUntil(() => frameOf(ui).includes('B answer.'));
  await settle(4);
  // A's held step ends its turn while it is away: it is written and put away (parked).
  aSub.release();
  await settleUntil(() => frameOf(ui).includes('finished — its answer is unread'));
  await settle(6);
  return { ui, before, line };
}

test('a session left scrolled up and then put away comes back at its line through /resume, though it was read from its file', async () => {
  const { ui, before, line } = await leftInPlacePutAway();
  expect(before).toBeLessThan(30);
  await ask(ui, '/resume 2');
  await settleUntil(() => frameOf(ui).includes('Resumed «session A question»'));
  await settle(8);
  // The very row, not only the remark: the place was counted over this session's own
  // rows once they were drawn.
  expect(topRemark(ui)).toBe(before);
  expect(rowOf(ui, `Remark number ${before}.`)).toBe(line);
  expect(frameOf(ui)).not.toContain('Remark number 30.');
  // The block the person opened above the place is open still: paged up to, it draws its
  // body's rows under the fold line.
  for (let i = 0; i < 40 && rowOf(ui, '1 tool') < 0; i++) await ui.press('pageup');
  expect(frameOf(ui)).toMatch(OPEN);
  ui.app.unmount();
});

// A: three asks, the second answered with the remarks; left at its end by `/new`. B: three
// asks as well, the third answered with the remarks, then paged up — the list is the same
// one for both, and the count of asks does not tell the switch apart. `away` lets A's held
// turn finish while it is away, so it is put away and read from its file; otherwise a task
// keeps it loaded.
async function leftAtItsEnd(away: boolean) {
  const model = new ScriptedModel();
  const task = model.when((req) => String(req.messages.find((m) => m.role === 'system')?.content ?? '').includes('Task: slow job'));
  task.script([{ hold: true }, { text: 'job result' }]);
  const aSub = model.when((req) => firstUser(req).includes('session A one'));
  aSub.script(
    [{ text: 'A first.' }],
    [{ text: REMARKS }],
    away ? [{ hold: true }, { text: 'A final answer.' }] : [{ tool: 'subagent', args: { task: 'slow job', label: 'job' } }],
    [{ text: 'Started it.' }],
  );
  model.script([{ text: 'B first.' }], [{ text: 'B second.' }], [{ text: REMARKS }]);
  const ui = await bootApp(model, 220, 24, undefined, { sessions: { dir: dirOf() }, ...dock }, { toastMs: 10_000 });
  await ui.press('F');
  await ask(ui, 'session A one');
  await settleUntil(() => frameOf(ui).includes('A first.'));
  await ask(ui, 'session A two');
  await settleUntil(() => frameOf(ui).includes('Remark number 1.'));
  await ask(ui, 'session A three');
  // Away: the turn is held and ends while the session is left, so it is put away. Not away:
  // its answer starts a task, which keeps the session loaded and quiet.
  await settleUntil(() => (away ? aSub.held : task.held && frameOf(ui).includes('Started it.')));
  await ask(ui, '/new');
  await settle(4);
  if (away) {
    aSub.release();
    await settleUntil(() => frameOf(ui).includes('finished — its answer is unread'));
  }
  await ask(ui, 'session B one');
  await settleUntil(() => frameOf(ui).includes('B first.'));
  await ask(ui, 'session B two');
  await settleUntil(() => frameOf(ui).includes('B second.'));
  await ask(ui, 'session B three');
  await settleUntil(() => frameOf(ui).includes('Remark number 1.'));
  await settle(6);
  // One page up reaches the top of the long answer; two down leave it paged up.
  await ui.press('pageup');
  await ui.press('pagedown');
  await ui.press('pagedown');
  await settle(4);
  expect(frameOf(ui)).not.toContain('Remark number 30.');
  return { ui, release: () => task.release() };
}
// The row number `/resume` takes for the session whose first message reads `text`.
async function numberOf(ui: UI, text: string) {
  ui.backend.press({ name: 's', ctrl: true });
  await settle(3);
  const rows = frameOf(ui).split('\n').filter((r) => / msgs? │/.test(r));
  await ui.press('escape');
  await settle(2);
  const at = rows.findIndex((r) => r.includes(text));
  if (at < 0) throw new Error(`numberOf: no row with ${text}`);
  return at + 1;
}

for (const away of [false, true]) {
  test(`a session ${away ? 'put away at its end, read from its file,' : 'left at its end'} comes back at its end through /resume, though the one left is paged up and has as many asks`, async () => {
    const { ui, release } = await leftAtItsEnd(away);
    // Not through the picker: closing it mounts the list anew. B is newer, so A is the second.
    await ask(ui, '/resume 2');
    await settleUntil(() => frameOf(ui).includes('Resumed «session A one»'));
    await settle(6);
    expect(frameOf(ui)).toContain('session A three');
    
    expect(frameOf(ui)).not.toContain('↓ new');
    release();
    await settle(4);
    ui.app.unmount();
  }, 20_000);
}

test('a switch after a long session left scrolled up opens the next session at its end, not at the old offset', async () => {
  const dir = dirOf();
  // The session the switch reaches was saved in an earlier run: this chat has never seen
  // it, so it holds no view of its own and opens at its start — its end.
  const first = new ScriptedModel();
  first.script([{ text: REMARKS }]);
  const one = await bootApp(first, 220, 24, undefined, { sessions: { dir }, ...dock }, { toastMs: 10_000 });
  await one.press('F');
  await ask(one, 'session S question');
  await settleUntil(() => frameOf(one).includes('Remark number 1.'));
  await settleUntil(() => sessionFiles(dir).length === 1, { ms: 2000 }, 'the session file lands');
  one.app.unmount();

  const model = new ScriptedModel();
  model.script([{ text: REMARKS }]);
  const ui = await bootApp(model, 220, 24, undefined, { sessions: { dir }, ...dock }, { toastMs: 10_000 });
  await settle(6);
  await ui.press('F');
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('Remark number 1.'));
  await settle(6);
  // The long session left is paged up, far from its end.
  for (let i = 0; i < 2; i++) await ui.press('pageup');
  await settle(4);
  expect(frameOf(ui)).not.toContain('Remark number 30.');
  // Not through the picker: closing it mounts the list anew. A is newer, so S is second.
  await ask(ui, '/resume 2');
  await settleUntil(() => frameOf(ui).includes('Resumed «session S question»'));
  await settle(8);
  expect(frameOf(ui)).toContain('Remark number 30.');
  expect(frameOf(ui)).not.toContain('Remark number 1.');
  ui.app.unmount();
});

test('a switch after a session left at its end, with a fold ask behind it, opens the next session at its end', async () => {
  const dir = dirOf();
  // The session the switch reaches was saved in an earlier run: this chat has never seen
  // it, so it holds no view of its own and opens at its start — its end.
  const first = new ScriptedModel();
  first.script([{ text: REMARKS }]);
  const one = await bootApp(first, 220, 24, undefined, { sessions: { dir }, ...dock }, { toastMs: 10_000 });
  await one.press('F');
  await ask(one, 'session S question');
  await settleUntil(() => frameOf(one).includes('Remark number 1.'));
  await settleUntil(() => sessionFiles(dir).length === 1, { ms: 2000 }, 'the session file lands');
  one.app.unmount();

  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }], [{ text: 'A first.' }], [{ text: REMARKS }]);
  const ui = await bootApp(model, 220, 24, undefined, { sessions: { dir }, ...dock }, { toastMs: 10_000 });
  await settle(6);
  await ui.press('F');
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A first.'));
  await settle(6);
  await ask(ui, 'session A remarks');
  await settleUntil(() => frameOf(ui).includes('Remark number 1.'));
  await settle(6);
  // A block is opened by a click above the remarks — an ask to scroll to that row — and
  // the list returns to the end, so nothing of A's place is remembered to come back to.
  for (let i = 0; i < 40 && rowOf(ui, '+ 1 tool') < 0; i++) await ui.press('pageup');
  await click(ui, '+ 1 tool');
  expect(frameOf(ui)).toMatch(OPEN);
  await ui.press('end');
  await settle(6);
  expect(frameOf(ui)).toContain('Remark number 30.');
  // Not through the picker: closing it mounts the list anew. A is newer, so S is second.
  await ask(ui, '/resume 2');
  await settleUntil(() => frameOf(ui).includes('Resumed «session S question»'));
  await settle(8);
  expect(frameOf(ui)).toContain('Remark number 30.');
  expect(frameOf(ui)).not.toContain('Remark number 1.');
  ui.app.unmount();
});

test('/resume of the session already on screen folds what was opened, though the session was left and taken back before', async () => {
  const { ui, aSub } = await leftWhileHeld(dirOf());
  await pick(ui, 'session A question');
  expect(frameOf(ui)).toMatch(OPEN);
  const n = await numberOf(ui, 'session A question');
  await ask(ui, `/resume ${n}`);
  await settleUntil(() => frameOf(ui).includes('Resumed «session A question»'));
  await settle(6);
  expect(frameOf(ui)).toMatch(FOLDED);
  expect(frameOf(ui)).not.toMatch(OPEN);
  aSub.release();
  await settle(4);
  ui.app.unmount();
});

// ─── The caret in the draft ───────────────────────────────────────────────────
// A: its answer starts a background task, which keeps the session loaded; a second turn
// is held on its first step. A draft `abcdef` is left with the caret after `abc`, and A
// is left through the picker (B is a saved session), so the field still holds the draft.
const fieldRow = (ui: UI) => frameOf(ui).split('\n').filter((r) => r.includes('❯ ')).at(-1) ?? '';
async function leftWithDraft(failTurn: boolean) {
  const model = new ScriptedModel();
  const task = model.when((req) => String(req.messages.find((m) => m.role === 'system')?.content ?? '').includes('Task: slow job'));
  task.script([{ hold: true }, { text: 'job result' }]);
  model.script(
    [{ text: 'B answer.' }],
    [{ tool: 'subagent', args: { task: 'slow job', label: 'job' } }],
    [{ text: 'Started it.' }],
    [{ hold: true }, { text: 'Second.' }],
  );
  const ui = await bootApp(model, 220, 28, undefined, { sessions: { dir: dirOf() }, ...dock }, { toastMs: 10_000 });
  // The second turn's request is refused (a 400, which is not retried) once `release()` lets
  // it go: the turn fails while its session is away.
  let reached = false;
  let gate: (() => void) | null = null;
  const scripted = globalThis.fetch;
  if (failTurn) {
    globalThis.fetch = (async (url: unknown, init: RequestInit) => {
      if (String(init?.body).includes('session A second')) {
        reached = true;
        await new Promise<void>((r) => { gate = r; });
        return new Response(JSON.stringify({ error: { message: 'refused' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      return scripted(url as string, init);
    }) as typeof fetch;
  }
  const release = () => { if (failTurn) gate?.(); else model.release(); };
  const held = () => (failTurn ? reached : model.held);
  await ui.press('F');
  await ask(ui, 'session B question');
  await settleUntil(() => frameOf(ui).includes('B answer.'));
  await ask(ui, '/new');
  await settle(4);
  await ask(ui, 'session A question');
  await settleUntil(() => task.held && frameOf(ui).includes('Started it.'));
  await ask(ui, 'session A second');
  await settleUntil(held);
  if (failTurn) { await ask(ui, 'queued text'); await settle(4); }
  await ui.type('abcdef');
  for (let i = 0; i < 3; i++) await ui.press('left');
  await settle(2);
  await pick(ui, 'session B question');
  expect(frameOf(ui)).toContain('B answer.');
  return { ui, release, task };
}

test('a draft left with the caret in the middle comes back with the caret there', async () => {
  const { ui, release, task } = await leftWithDraft(false);
  await pick(ui, 'session A question');
  expect(frameOf(ui)).toContain('Resumed «session A question»');
  expect(fieldRow(ui)).toContain('abcdef');
  await ui.type('X');
  await settle(2);
  expect(fieldRow(ui)).toContain('abcXdef');
  release();
  task.release();
  ui.app.unmount();
});

test('a draft that grew while the session was away comes back with the caret at its end', async () => {
  const { ui, release, task } = await leftWithDraft(true);
  // The turn fails while A is away: its queued message goes ahead of the draft.
  // The count of what runs in the background is B's to show: A's turn and its task are two,
  // and it is one once the turn has failed.
  await settleUntil(() => frameOf(ui).includes('2 in background'));
  release();
  await settleUntil(() => frameOf(ui).includes('1 in background'));
  await pick(ui, 'session A question');
  expect(frameOf(ui)).toContain('Resumed «session A question»');
  expect(fieldRow(ui)).toContain('queued text');
  await ui.type('X');
  await settle(2);
  expect(frameOf(ui)).toContain('abcdefX');
  task.release();
  ui.app.unmount();
});
