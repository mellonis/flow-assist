// A subagent's y/n in the view of the conversation that started it (ask-children-spec.md (subagent
// y/n)): drawn in the field's place or as a notice above the field, answered by `y` / `n`
// alone, on an empty field, after a pause. The real app on the scripted model; the pause
// is read from `askClock`, which the tests move instead of sleeping.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askClock } from '../assistant/child-ask-guard.ts';
import { listTree } from './helpers/session-files';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil, type Turn } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const realNow = askClock.now;
const clock = { t: 10_000 };
afterEach(() => { globalThis.fetch = realFetch; askClock.now = realNow; });

type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
const rowsOf = (ui: UI) => frameOf(ui).split('\n');
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
const BLOCK = 'Confirm write: run_command';
const NOTICE = 'waits for a y/n — clear the line to answer';
// After the pause: an answer counts.
const pause = () => { clock.t += 700; };

function dirs() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-subask-')));
  return { root, sessions: fs.mkdtempSync(path.join(os.tmpdir(), 'fa-subask-s-')) };
}
const touch = (root: string, name: string): Turn => [{ tool: 'run_command', args: { command: `touch ${path.join(root, name)}` } }];

// A booted chat; one scripted child for each mark, each asking for one write and then
// saying what came of it.
async function boot(marks: string[], opts: { cols?: number; rows?: number; mode?: 'window' | 'panel'; guest?: (make: never) => never; hold?: boolean; toastMs?: number; autoRun?: boolean } = {}) {
  clock.t = 10_000;
  askClock.now = () => clock.t;
  const d = dirs();
  const model = new ScriptedModel();
  const children = marks.map((mark) => {
    const child = model.when((req) => firstUser(req).includes(mark));
    const file = `${mark}.txt`;
    child.script(...((opts.hold ? [[{ hold: true }, ...touch(d.root, file)]] : [touch(d.root, file)]) as Turn[]), [{ text: `${mark} settled` }]);
    return { child, file: path.join(d.root, file) };
  });
  const ui = await bootApp(model, opts.cols ?? 140, opts.rows ?? 34, opts.guest as never, { sessions: { dir: d.sessions }, shell: { roots: [d.root], ...(opts.autoRun ? { autoRun: true } : {}) }, ai: { baseUrl: 'http://scripted.model', model: 'scripted', toolLoading: 'all', backgroundFollowUp: false } }, { toastMs: opts.toastMs ?? 10_000, ...(opts.mode ? { chatMode: opts.mode } : {}) });
  await ui.press('F');
  return { ...d, model, children, ui };
}
const fieldRow = (ui: UI) => rowsOf(ui).findLast((r) => r.includes('❯ ')) ?? '';

test('a write in a subagent draws a labelled block in the chat; y runs it and the finish row lands', async () => {
  const { children: [a], ui } = await boot(['LBL-ONE']);
  await ask(ui, '/subagent LBL-ONE do it');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  const title = rowsOf(ui).find((r) => r.includes(BLOCK))!;
  expect(title).toContain('⚠ lbl-one-do · Confirm write: run_command');
  expect(frameOf(ui)).toContain('y yes · n no');
  expect(frameOf(ui)).not.toContain('Press y to confirm');
  expect(fs.existsSync(a!.file)).toBe(false);
  pause();
  await ui.press('y');
  await settleUntil(() => frameOf(ui).includes('◆ lbl-one-do finished:'));
  expect(fs.existsSync(a!.file)).toBe(true);
  expect(frameOf(ui)).toContain('LBL-ONE settled');
  expect(frameOf(ui)).not.toContain(BLOCK);
  ui.app.unmount();
});

test('n declines the write; the subagent goes on and finishes', async () => {
  const { children: [a], ui } = await boot(['NO-ONE']);
  await ask(ui, '/subagent NO-ONE do it');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ui.press('n');
  await settleUntil(() => frameOf(ui).includes('◆ no-one-do finished:'));
  expect(fs.existsSync(a!.file)).toBe(false);
  expect(frameOf(ui)).not.toContain(BLOCK);
  ui.app.unmount();
});

test('with a draft, y types a letter and the notice stands above the field; after clearing the line y answers', async () => {
  const { children: [a], ui } = await boot(['DRAFT-ONE']);
  await ask(ui, '/subagent DRAFT-ONE do it');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ui.press('h'); // not an answer: it types, and the block gives the place back
  await settleUntil(() => frameOf(ui).includes(NOTICE));
  expect(frameOf(ui)).not.toContain(BLOCK);
  pause();
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(a!.file)).toBe(false);
  let r = rowsOf(ui);
  const at = r.findIndex((l) => l.includes(NOTICE));
  expect(r[at]).toContain('⏸ draft-one-do waits for a y/n');
  expect(r[at + 1]).toContain('❯ hy'); // the notice is the row right above the field
  await ui.press('backspace');
  await ui.press('backspace');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  expect(frameOf(ui)).not.toContain(NOTICE);
  pause();
  await ui.press('y');
  await settleUntil(() => frameOf(ui).includes('◆ draft-one-do finished:'));
  expect(fs.existsSync(a!.file)).toBe(true);
  ui.app.unmount();
});

test('a y at the moment the block appears, or right after another key, does not answer', async () => {
  const { children: [a], ui } = await boot(['ARM-ONE']);
  await ask(ui, '/subagent ARM-ONE do it');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  // No pause since the block came on screen.
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(a!.file)).toBe(false);
  expect(frameOf(ui)).toContain(NOTICE); // it was typed
  await ui.press('backspace');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  // The block has been there long enough, but the person's key was just now.
  pause();
  await ui.press('h');
  await ui.press('backspace');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  clock.t += 300;
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(a!.file)).toBe(false);
  await ui.press('backspace');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ui.press('y');
  await settleUntil(() => frameOf(ui).includes('◆ arm-one-do finished:'));
  expect(fs.existsSync(a!.file)).toBe(true);
  ui.app.unmount();
});

test('a request that arrives long after the last key is still not answered by a y at once', async () => {
  const { children: [a], ui } = await boot(['LATE-ONE'], { hold: true });
  await ask(ui, '/subagent LATE-ONE do it');
  await settleUntil(() => a!.child.held);
  clock.t += 5000; // the person has not touched a key for a while
  a!.child.release();
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(a!.file)).toBe(false);
  expect(frameOf(ui)).toContain(NOTICE); // it was typed
  ui.app.unmount();
});

test('Enter on an empty field does not answer a subagent\'s request; neither does Esc', async () => {
  const { children: [a], ui } = await boot(['KEYS-ONE']);
  await ask(ui, '/subagent KEYS-ONE do it');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ui.press('return');
  await settle(6);
  expect(frameOf(ui)).toContain(BLOCK);
  expect(fs.existsSync(a!.file)).toBe(false);
  pause();
  await ui.press('escape');
  await settle(6);
  expect(frameOf(ui)).toContain(BLOCK);
  expect(fs.existsSync(a!.file)).toBe(false);
  pause();
  await ui.press('y');
  await settleUntil(() => frameOf(ui).includes('◆ keys-one-do finished:'));
  expect(fs.existsSync(a!.file)).toBe(true);
  ui.app.unmount();
});

test('two subagents ask: one block at a time, the older first, and the next arms afresh', async () => {
  const { children: [a, b], ui } = await boot(['OLD-ONE', 'NEW-ONE']);
  await ask(ui, '/subagent OLD-ONE first');
  await settleUntil(() => frameOf(ui).includes('⚠ old-one-first ·'));
  pause();
  await ask(ui, '/subagent NEW-ONE second'); // typed beside the block: its keys are the field's
  await settleUntil(() => frameOf(ui).includes('NEW-ONE second') === false && a!.child.requests.length === 1 && b!.child.requests.length === 1);
  await settleUntil(() => frameOf(ui).includes('⚠ old-one-first ·'));
  expect(frameOf(ui)).not.toContain('new-one-second ·');
  pause();
  await ui.press('y');
  await settleUntil(() => frameOf(ui).includes('⚠ new-one-second ·'));
  await settleUntil(() => fs.existsSync(a!.file));
  expect(fs.existsSync(a!.file)).toBe(true);
  expect(fs.existsSync(b!.file)).toBe(false);
  // Right after an answer the next block is not answerable: this y is a letter.
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(b!.file)).toBe(false);
  await ui.press('backspace');
  await settleUntil(() => frameOf(ui).includes('⚠ new-one-second ·'));
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(b!.file));
  ui.app.unmount();
});

test('the conversation\'s own y/n comes first, answered by ⏎ at once; the subagent\'s is offered after it', async () => {
  const { model, children: [a], ui } = await boot(['BOTH-ONE'], { hold: true });
  await ask(ui, '/subagent BOTH-ONE do it');
  await settleUntil(() => a!.child.held);
  model.script([{ tool: 'run_command', args: { command: 'echo mine' } }], [{ text: 'parent done' }]);
  await ask(ui, 'hello');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  a!.child.release();
  await settleUntil(() => a!.child.requests.length >= 1);
  await settle(10);
  // The own block, with its own title and hint.
  expect(frameOf(ui)).toContain('Press y to confirm · n to decline');
  expect(frameOf(ui)).not.toContain('both-one-do ·');
  // At once: ⏎ answers, no pause.
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('⚠ both-one-do ·') && frameOf(ui).includes('parent done'));
  expect(frameOf(ui)).toContain('parent done');
  expect(fs.existsSync(a!.file)).toBe(false);
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(a!.file));
  ui.app.unmount();
});

test('a picker open when the request arrives stays open; the request is there after it closes', async () => {
  const { children: [a], ui } = await boot(['PICK-ONE'], { hold: true });
  await ask(ui, '/subagent PICK-ONE do it');
  await settleUntil(() => a!.child.held);
  await ask(ui, '/sessions');
  await settleUntil(() => frameOf(ui).includes('Sessions ·'));
  a!.child.release();
  await settleUntil(() => a!.child.requests.length >= 1);
  await settle(10);
  expect(frameOf(ui)).toContain('Sessions ·');
  expect(frameOf(ui)).not.toContain(BLOCK);
  pause();
  await ui.press('y'); // goes to the picker's filter, not to the request
  await settle(4);
  expect(fs.existsSync(a!.file)).toBe(false);
  await ui.press('escape'); // clears the filter
  await settle(4);
  expect(frameOf(ui)).toContain('Sessions ·');
  await ui.press('escape');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  expect(frameOf(ui)).not.toContain('Sessions ·');
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(a!.file));
  ui.app.unmount();
});

// A guest with a screen, so the chat can dock.
const boards = (make: any) => [make('boards', { name: 'boards', keycaps: () => ['c card'], components: { view: (api: any) => function View() { return api.ui.h(api.ui.Text, null, 'BOARD-SURFACE'); } } })];
const COLLAPSE = { name: '\\', ctrl: true };

test('the chat collapsed: the footer says it waits; opened again, the block is there', async () => {
  const { children: [a], ui } = await boot(['FOOT-ONE'], { hold: true, toastMs: 200, cols: 160, rows: 40, mode: 'panel', guest: boards as never });
  await ask(ui, '/subagent FOOT-ONE do it');
  await settleUntil(() => a!.child.held);
  ui.backend.press(COLLAPSE);
  await settle();
  a!.child.release();
  await settleUntil(() => a!.child.requests.length >= 1);
  await settleUntil(() => rowsOf(ui).some((r) => /\? waiting for you/.test(r)));
  expect(rowsOf(ui).some((r) => /\? waiting for you/.test(r))).toBe(true);
  expect(fs.existsSync(a!.file)).toBe(false);
  ui.backend.press(COLLAPSE);
  await settle();
  expect(frameOf(ui)).toContain(BLOCK);
  ui.app.unmount();
});

const chatTop = (ui: UI) => rowsOf(ui).findIndex((l) => l.includes('╭─ ƒ Flow Assist'));

test('a bottom panel grows for the subagent\'s block, and is its own size again once it is answered', async () => {
  const { children: [a], ui } = await boot(['GROW-ONE'], { hold: true, cols: 100, rows: 30, mode: 'panel', guest: boards as never });
  const before = chatTop(ui);
  await ask(ui, '/subagent GROW-ONE do it');
  await settleUntil(() => a!.child.held);
  a!.child.release();
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  expect(chatTop(ui)).toBeLessThan(before);
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(a!.file));
  await settleUntil(() => chatTop(ui) === before);
  expect(chatTop(ui)).toBe(before);
  ui.app.unmount();
});

test('in a 12-row bottom panel with a draft, the notice line does not squeeze the list out', async () => {
  const { children: [a], ui } = await boot(['TINY-ONE'], { hold: true, cols: 100, rows: 24, mode: 'panel', guest: boards as never });
  await ask(ui, '/subagent TINY-ONE do it');
  await settleUntil(() => a!.child.held);
  await ui.type('draft');
  a!.child.release();
  await settleUntil(() => frameOf(ui).includes(NOTICE));
  await settle(6);
  const r = rowsOf(ui);
  const top = chatTop(ui);
  const noticeAt = r.findIndex((l) => l.includes(NOTICE));
  // The conversation keeps its rows above the strip: the notice, the field and the hint
  // row under it are what takes the place below.
  expect(top).toBeGreaterThanOrEqual(0);
  expect(noticeAt - top - 1).toBeGreaterThanOrEqual(4);
  expect(r.findIndex((l) => l.includes('❯ draft'))).toBe(noticeAt + 1);
  expect(r.findIndex((l) => l.includes('history · wheel'))).toBeGreaterThan(noticeAt + 1);
  expect(r.some((l) => l.includes('/subagent TINY-ONE do it'))).toBe(true);
  ui.app.unmount();
});

test('/subagent lists a subagent that waits for the answer as waiting', async () => {
  const { children: [a], ui } = await boot(['LIST-ONE']);
  await ask(ui, '/subagent LIST-ONE do it');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ask(ui, '/subagent');
  await settleUntil(() => /1 · list-one-do · waiting/.test(frameOf(ui)));
  expect(frameOf(ui)).toMatch(/1 · list-one-do · waiting/);
  expect(fs.existsSync(a!.file)).toBe(false);
  ui.app.unmount();
});

test('the notice line is a row of the field\'s place: a plan that fit whole gives way to one line when it stands', async () => {
  // 18 rows: the whole plan fits, and the notice row is what tips it to one line. (The
  // world previously stood at 17 rows; the "where it is" note at the top of the
  // transcript takes one of them, and the same world — plan whole in the field's place,
  // the answer's last row drawn — stands one row taller.)
  const { model, children: [a], ui } = await boot(['PLAN-ONE'], { hold: true, rows: 18, cols: 100 });
  model.script([{ tool: 'todo', args: { action: 'add', items: [{ text: 'read the diff', source: '<no source>' }, { text: 'run the tests', source: '<no source>' }, { text: 'write the summary', source: '<no source>' }] } }], [{ text: 'Planned.' }]);
  await ask(ui, '/subagent PLAN-ONE do it');
  await settleUntil(() => a!.child.held);
  await ask(ui, 'plan it');
  await settleUntil(() => frameOf(ui).includes('Planned.'));
  await ui.type('draft');
  const boxes = () => rowsOf(ui).filter((r) => /[☐⊟☑] /.test(r)).length;
  await settleUntil(() => boxes() === 3);
  expect(boxes()).toBe(3);
  expect(frameOf(ui)).toContain('▾ plan');
  a!.child.release();
  await settleUntil(() => frameOf(ui).includes(NOTICE));
  await settle(6);
  expect(frameOf(ui)).not.toContain('▾ plan');
  expect(boxes()).toBe(1);
  expect(frameOf(ui)).toContain('plan · ');
  ui.app.unmount();
});

test('a bottom panel grows by the notice line when a multi-line draft is in the field', async () => {
  const { children: [a], ui } = await boot(['MULTI-ONE'], { hold: true, cols: 100, rows: 24, mode: 'panel', guest: boards as never });
  await ask(ui, '/subagent MULTI-ONE do it');
  await settleUntil(() => a!.child.held);
  await ui.type('one');
  // Five rows of draft: with the notice line the state is then too tall for the panel's
  // own rows, so the growth the test pins is real (at four it fits exactly and never
  // grows).
  for (const w of ['two', 'three', 'four', 'five']) { ui.backend.press({ name: 'return', shift: true }); await ui.type(w); }
  await settle(6);
  const without = chatTop(ui);
  a!.child.release();
  await settleUntil(() => frameOf(ui).includes(NOTICE));
  await settle(6);
  expect(chatTop(ui)).toBe(without - 1);
  ui.app.unmount();
});

// The confirm lines of the session saved in `dir`: its journal's and its subagents'. A
// line in a subagent's file (the one whose first line names `label`) carries no `subagent`
// tag; with `label` the lines of that file only.
async function confirms(dir: string, label?: string): Promise<Record<string, unknown>[]> {
  await settleUntil(() => listTree(dir).some((n) => n.endsWith('.log.jsonl')), 200);
  const files = listTree(dir).filter((n) => n.endsWith('.log.jsonl')).map((file) => fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>));
  const mine = label === undefined ? files : files.filter((f) => f[0]?.t === 'start' && f[0].label === label);
  const lines = mine.flatMap((f) => f).filter((e) => e.t === 'confirm');
  if (label !== undefined) for (const e of lines) expect(e.subagent).toBeUndefined();
  return lines;
}

test('--auto answers a write by itself, with no block: the subagent\'s journal says by auto', async () => {
  const { sessions, children: [a], ui } = await boot(['AUTOY-ONE'], { autoRun: true });
  await ask(ui, '/subagent --auto AUTOY-ONE do it');
  await settleUntil(() => frameOf(ui).includes('◆ autoy-one-do finished:'));
  expect(frameOf(ui)).not.toContain(BLOCK);
  expect(fs.existsSync(a!.file)).toBe(true);
  expect(await confirms(sessions, 'autoy-one-do')).toMatchObject([{ name: 'run_command', answer: 'yes', by: 'auto' }]);
  ui.app.unmount();
});

test('--auto does not answer run_command while shell.autoRun is off: the block asks', async () => {
  const { children: [a], ui } = await boot(['AUTON-ONE']);
  await ask(ui, '/subagent --auto AUTON-ONE do it');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  expect(fs.existsSync(a!.file)).toBe(false);
  pause();
  await ui.press('n');
  await settleUntil(() => frameOf(ui).includes('◆ auton-one-do finished:'));
  expect(fs.existsSync(a!.file)).toBe(false);
  ui.app.unmount();
});

test('the conversation\'s own /auto all reaches a subagent started without the flag; with shell.autoRun its write is auto-answered', async () => {
  const { sessions, children: [a], ui } = await boot(['PARENT-ONE'], { autoRun: true });
  await ask(ui, '/auto all');
  await settle(4);
  await ask(ui, '/subagent PARENT-ONE do it');
  await settleUntil(() => frameOf(ui).includes('◆ parent-one-do finished:'));
  expect(frameOf(ui)).not.toContain(BLOCK);
  expect(fs.existsSync(a!.file)).toBe(true);
  expect(await confirms(sessions, 'parent-one-do')).toMatchObject([{ name: 'run_command', answer: 'yes', by: 'auto' }]);
  ui.app.unmount();
});

// ---- the keyboard and the pause --------------------------------------------------------

const FOCUS = { name: ']', ctrl: true };
// A docked chat with one subagent whose block is on screen and has been for a while.
async function dockedBlock(mark: string, opts: { rows?: number } = {}) {
  const r = await boot([mark], { hold: true, cols: 160, rows: opts.rows ?? 40, mode: 'panel', guest: boards as never });
  await ask(r.ui, `/subagent ${mark} do it`);
  await settleUntil(() => r.children[0]!.child.held);
  r.children[0]!.child.release();
  await settleUntil(() => frameOf(r.ui).includes(BLOCK));
  pause();
  return r;
}

test('the chat key back to the chat, then y at once, does not answer; after the pause it does', async () => {
  const { children: [a], ui } = await dockedBlock('KBD-ONE');
  ui.backend.press(FOCUS); // the plugin has the keys; the block stays drawn
  await settle();
  expect(frameOf(ui)).toContain(BLOCK);
  clock.t += 5000;
  ui.backend.press(FOCUS); // the chat has them again
  await settle();
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(a!.file)).toBe(false);
  expect(frameOf(ui)).toContain('waits for a y/n'); // it was typed
  await ui.press('backspace');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(a!.file));
  ui.app.unmount();
});

test('the same when the chat key also closes the :plugins panel', async () => {
  const { children: [a], ui } = await dockedBlock('KBD-TWO');
  ui.backend.press(FOCUS);
  await settle();
  await ui.press(':');
  await ui.type('plugins');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Plugins'));
  clock.t += 5000;
  ui.backend.press(FOCUS); // closes the panel and gives the chat the keys
  await settle();
  expect(frameOf(ui)).not.toContain('Flow Assist · Plugins');
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(a!.file)).toBe(false);
  await ui.press('backspace');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(a!.file));
  ui.app.unmount();
});

test('a click into the chat, then y at once, does not answer', async () => {
  const { children: [a], ui } = await dockedBlock('KBD-THREE');
  ui.backend.press(FOCUS);
  await settle();
  clock.t += 5000;
  ui.backend.mouse('down', 120, chatTop(ui) + 2);
  ui.backend.mouse('up', 120, chatTop(ui) + 2);
  await settle();
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(a!.file)).toBe(false);
  expect(frameOf(ui)).toContain('waits for a y/n');
  await ui.press('backspace');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(a!.file));
  ui.app.unmount();
});

test('a key the App takes first (the exit key) counts as the last keystroke', async () => {
  const { children: [a], ui } = await dockedBlock('KBD-FOUR');
  ui.backend.press({ name: 'c', ctrl: true }); // arms the exit; the chat is not asked
  await settle();
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(a!.file)).toBe(false);
  ui.app.unmount();
});

test('ctrl+y and meta+y do not answer; ctrl+n does not decline', async () => {
  const { children: [a], ui } = await boot(['MOD-ONE']);
  await ask(ui, '/subagent MOD-ONE do it');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  for (const k of [{ name: 'y', ctrl: true }, { name: 'y', meta: true }, { name: 'n', ctrl: true }, { name: 'n', meta: true }]) {
    ui.backend.press(k);
    await settle(3);
    pause();
  }
  expect(fs.existsSync(a!.file)).toBe(false);
  expect(frameOf(ui)).not.toContain('◆ mod-one-do finished:');
  await ui.press('y');
  await settleUntil(() => fs.existsSync(a!.file));
  ui.app.unmount();
});

test('in shell mode the notice says to leave it, and y types as part of the command', async () => {
  const { children: [a], ui } = await boot(['BANG-ONE']);
  await ask(ui, '/subagent BANG-ONE do it');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ui.press('!');
  await settleUntil(() => frameOf(ui).includes('leave shell mode to answer'));
  expect(frameOf(ui)).not.toContain('clear the line');
  expect(frameOf(ui)).not.toContain(BLOCK);
  pause();
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(a!.file)).toBe(false);
  expect(frameOf(ui)).toContain('leave shell mode to answer');
  ui.app.unmount();
});

test('the conversation\'s own y/n that takes the block\'s place is not answered by keys already on their way', async () => {
  const { model, root, children: [a], ui } = await boot(['TAKE-ONE'], { hold: true });
  await ask(ui, '/subagent TAKE-ONE do it');
  await settleUntil(() => a!.child.held);
  model.script([{ hold: true }, ...touch(root, 'own.txt')], [{ text: 'parent done' }]);
  await ask(ui, 'hello');
  await settleUntil(() => model.held);
  a!.child.release();
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause(); // the block is armed and the person is about to answer it
  model.release();
  await settleUntil(() => frameOf(ui).includes('Press y to confirm'));
  expect(frameOf(ui)).not.toContain('take-one-do ·');
  await ui.press('y');
  await ui.press('return');
  await settle(4);
  expect(fs.existsSync(path.join(root, 'own.txt'))).toBe(false);
  expect(frameOf(ui)).toContain('Press y to confirm');
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(path.join(root, 'own.txt')));
  ui.app.unmount();
});

test('an own y/n with no subagent\'s block on screen is answered at once', async () => {
  const { model, root, ui } = await boot([]);
  model.script([{ tool: 'run_command', args: { command: `touch ${path.join(root, 'own.txt')}` } }], [{ text: 'done' }]);
  await ask(ui, 'hello');
  await settleUntil(() => frameOf(ui).includes('Press y to confirm'));
  await ui.press('y');
  await settleUntil(() => fs.existsSync(path.join(root, 'own.txt')));
  ui.app.unmount();
});

test('the conversation\'s own question is drawn, not a subagent\'s block; the block comes after it', async () => {
  const { model, children: [a], ui } = await boot(['QST-ONE'], { hold: true, cols: 100, rows: 32, mode: 'panel', guest: boards as never });
  await ask(ui, '/subagent QST-ONE do it');
  await settleUntil(() => a!.child.held);
  model.script([{ tool: 'ask_user', args: { questions: [{ question: 'Which branch?', options: [{ label: 'master' }, { label: 'develop' }] }] } }], [{ text: 'Using it.' }]);
  await ask(ui, 'which?');
  await settleUntil(() => frameOf(ui).includes('Which branch?'));
  await settle(6);
  const top = chatTop(ui);
  a!.child.release();
  await settleUntil(() => a!.child.requests.length >= 1);
  await settle(10);
  expect(frameOf(ui)).toContain('Which branch?');
  expect(frameOf(ui)).not.toContain(BLOCK);
  // The panel is the question's size: the block asks for no rows beside it.
  expect(chatTop(ui)).toBe(top);
  await ui.press('escape'); // dismisses the question
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  ui.app.unmount();
});

test('on a terminal where the block would undock the chat, the chat stays docked and a line says so', async () => {
  const { children: [a], ui } = await boot(['SMALL-ONE'], { hold: true, cols: 100, rows: 20, mode: 'panel', guest: boards as never });
  expect(frameOf(ui)).toContain('BOARD-SURFACE');
  await ask(ui, '/subagent SMALL-ONE do it');
  await settleUntil(() => a!.child.held);
  a!.child.release();
  await settleUntil(() => frameOf(ui).includes('no room to show it'));
  expect(rowsOf(ui).find((r) => r.includes('no room to show it'))).toContain('/subagent stop small-one-do declines it');
  expect(frameOf(ui)).toContain('BOARD-SURFACE');
  expect(frameOf(ui)).not.toContain(BLOCK);
  pause();
  await ui.press('y'); // no block is drawn: nothing to answer, the letter types
  await settle(4);
  expect(fs.existsSync(a!.file)).toBe(false);
  expect(frameOf(ui)).toContain('BOARD-SURFACE');
  ui.app.unmount();
});

test('a click into the chat while the : line is up, and Esc closing the line, then y at once, does not answer', async () => {
  const { children: [a], ui } = await dockedBlock('LINE-ONE');
  ui.backend.press(FOCUS); // the plugin has the keys
  await settle();
  await ui.press(':'); // the line has them
  await settle();
  ui.backend.mouse('down', 120, chatTop(ui) + 2);
  ui.backend.mouse('up', 120, chatTop(ui) + 2);
  await settle();
  clock.t += 5000;
  await ui.press('escape'); // closes the line; the keyboard is the chat's
  await settle();
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(a!.file)).toBe(false);
  expect(frameOf(ui)).toContain('waits for a y/n');
  await ui.press('backspace');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(a!.file));
  ui.app.unmount();
});

test('with a plan up on a 24-row bottom dock the plan gives way to the block, and y after the pause answers', async () => {
  const { model, children: [a], ui } = await boot(['PLAN-TWO'], { hold: true, cols: 100, rows: 24, mode: 'panel', guest: boards as never });
  model.script([{ tool: 'todo', args: { action: 'add', items: [{ text: 'read the diff', source: '<no source>' }, { text: 'run the tests', source: '<no source>' }, { text: 'write the summary', source: '<no source>' }] } }], [{ text: 'Planned.' }]);
  await ask(ui, '/subagent PLAN-TWO do it');
  await settleUntil(() => a!.child.held);
  await ask(ui, 'plan it');
  await settleUntil(() => frameOf(ui).includes('Planned.'));
  a!.child.release();
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  await settle(6);
  expect(frameOf(ui)).not.toContain('no room to show it');
  expect(frameOf(ui)).toContain('BOARD-SURFACE');
  expect(frameOf(ui)).toContain('y yes · n no');
  expect(frameOf(ui)).not.toContain('▾ plan');
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(a!.file));
  ui.app.unmount();
});
