// A click opens the block under it, and the key opens one level per press.
//
// A single global key would make everything foldable answer to it: to read the output
// of ONE command a person would have to unfold the whole conversation and fold it
// back. The mouse was already
// reported — the wheel scrolls, a drag selects and copies — and the buttons were
// dropped before every handler, so a click was available and unused.
//
// These tests drive the REAL chat on a test backend: `backend.mouse('down'|'up', x, y)`
// is what a terminal reports, and the frame is what a person would see.
import { afterEach, expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

type Ui = Awaited<ReturnType<typeof bootApp>>;
const settleUntil = async (ok: () => boolean, n = 200) => settleUntilShared(ok, n);

// The row a piece of text is drawn on, and a cell inside the conversation on it.
function rowOf(ui: Ui, needle: string): number {
  const at = ui.backend.lastFrame.split('\n').findIndex((r) => r.includes(needle));
  if (at < 0) throw new Error(`"${needle}" is not on screen:\n${ui.backend.lastFrame}`);
  return at;
}
const click = async (ui: Ui, y: number, x = 12) => {
  ui.backend.mouse('down', x, y);
  ui.backend.mouse('up', x, y);
  await settle(6);
};
// A press, a drag across the row and a release — what a selection looks like.
const dragAcross = async (ui: Ui, y: number, from = 12, to = 40) => {
  ui.backend.mouse('down', from, y);
  ui.backend.mouse('drag', to, y);
  ui.backend.mouse('up', to, y);
  await settle(6);
};

// Two turns, each with tool calls behind a stretch's one line (`▸ + N tools`).
async function twoTurns(cols = 100, rows = 34) {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'datetime', args: {} }],
    [{ text: 'It is Tuesday.' }],
    [{ tool: 'datetime', args: {} }],
    [{ text: 'Still Tuesday.' }],
  );
  const ui = await bootApp(model, cols, rows);
  await ui.press('F');
  await ui.type('what day is it?');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('It is Tuesday.'));
  await ui.type('and now?');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Still Tuesday.'));
  await settle(6);
  return { ui, model };
}

test('a click on a turn\'s tool line opens THAT turn\'s calls and leaves the other folded', async () => {
  const { ui } = await twoTurns();
  const frame = ui.backend.lastFrame.split('\n');
  const stretches = frame.map((r, i) => (r.includes('+ 1 tool') ? i : -1)).filter((i) => i >= 0);
  expect(stretches).toHaveLength(2);
  // The stretch first, then the call's own record line inside it.
  await click(ui, stretches[0]!);
  await click(ui, rowOf(ui, '⌁ datetime'));
  const opened = ui.backend.lastFrame;
  // The call's body is out — what it was given and what it answered — and the second
  // turn is still one line.
  expect(opened).toMatch(/→ ok/);
  expect(opened.split('\n').filter((r) => /▾ \+ 1 tool/.test(r))).toHaveLength(1);
  expect(opened.split('\n').filter((r) => /▸ \+ 1 tool/.test(r))).toHaveLength(1);
  ui.app.unmount();
});

test('a click inside an open block closes it; a drag over it copies and folds nothing', async () => {
  const { ui } = await twoTurns();
  await click(ui, rowOf(ui, '▸ + 1 tool'));
  await click(ui, rowOf(ui, '⌁ datetime'));
  const call = rowOf(ui, '→ ok');
  // A drag is a selection, never a fold — the block is still open afterwards.
  await dragAcross(ui, call, 4, 30);
  expect(ui.backend.lastFrame).toMatch(/→ ok/);
  expect(ui.backend.clipboard.join('')).toContain('→ ok');
  // A click on a row of the open block closes it.
  await click(ui, rowOf(ui, '→ ok'));
  expect(ui.backend.lastFrame).not.toMatch(/→ ok/);
  ui.app.unmount();
});

test('a click on a plain answer row changes nothing', async () => {
  const { ui } = await twoTurns();
  const before = ui.backend.lastFrame;
  await click(ui, rowOf(ui, 'It is Tuesday.'));
  await click(ui, rowOf(ui, 'what day is it?'));
  expect(ui.backend.lastFrame).toBe(before);
  ui.app.unmount();
});

test('the key opens one level at a time — the stretches, then their records — and closes everything', async () => {
  const { ui } = await twoTurns();
  // From everything folded the key opens the stretches: their calls are one line each,
  // and no body is out yet.
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  expect(ui.backend.lastFrame.split('\n').filter((r) => /▾ \+ 1 tool/.test(r))).toHaveLength(2);
  expect(ui.backend.lastFrame.split('\n').filter((r) => /⌁ datetime · ok/.test(r))).toHaveLength(2);
  expect(ui.backend.lastFrame).not.toMatch(/→ ok/);
  // Again: every record's body.
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  expect(ui.backend.lastFrame.split('\n').filter((r) => /→ ok/.test(r))).toHaveLength(2);
  // Again: nothing folded now — so the key closes all of it: the stretches' lines return.
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  expect(ui.backend.lastFrame.split('\n').filter((r) => /▸ \+ 1 tool/.test(r))).toHaveLength(2);
  ui.app.unmount();
});

test('^r still does what ^o does — the key it answered to before is an alias', async () => {
  const { ui } = await twoTurns();
  ui.backend.press({ name: 'r', ctrl: true });
  await settle(6);
  expect(ui.backend.lastFrame.split('\n').filter((r) => /▾ \+ 1 tool/.test(r))).toHaveLength(2);
  expect(ui.backend.lastFrame).toMatch(/⌁ datetime · ok/);
  ui.app.unmount();
});

test('with everything open a new turn arrives open, and /clear goes back to folded', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'datetime', args: {} }],
    [{ text: 'It is Tuesday.' }],
    [{ tool: 'datetime', args: {} }],
    [{ text: 'Still Tuesday.' }],
  );
  const ui = await bootApp(model, 100, 34);
  await ui.press('F');
  await ui.type('what day is it?');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('It is Tuesday.'));
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  expect(ui.backend.lastFrame).toMatch(/▾ \+ 1 tool/);
  // The next turn's trail arrives into the room as it is reading — the stretch line
  // open and its call's body with it (the level's hold is on the records drawn before
  // the press, not on what arrives after).
  await ui.type('and now?');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Still Tuesday.'));
  await settle(6);
  expect(ui.backend.lastFrame.split('\n').filter((r) => /▾ \+ 1 tool/.test(r))).toHaveLength(2);
  // /clear starts again: everything folded, and no exception left over.
  await ui.type('/clear');
  await ui.press('return');
  await settle(8);
  expect(ui.backend.lastFrame).not.toContain('1 tool');
  ui.app.unmount();
});

// ─── Where the eye is left ────────────────────────────────────────────────────
// A block opened into a bottom-anchored conversation lands on its FIRST line, never
// its last: landing on the last line would show a report opened to be read from its
// end instead.

// The conversation's own top row: the frame's title, then its padding.
// The conversation's top row: the row under the "where it is" note, which draws at the
// top of the column and steels the row the frame used to give the conversation. (The
// old truth: `rowOf(ui, 'ƒ Flow Assist') + 2` — the first row under the frame's top
// border and padding was the conversation's; the note draws there now.)
const contentTop = (ui: Ui) => rowOf(ui, '│ in ') + 1;
// A block scrolled to its top lands its own first row here — one below the
// conversation's top row, which the pinned question covers whenever the block is
// taller than the window — so what a reader sees first is the block's own first row,
// not one hidden behind the pin.
const underPin = (ui: Ui) => contentTop(ui) + 1;

// A command with plenty of conversation under it — so the list can be scrolled to the
// block and the block is not the last thing on it. PgUp is the scroll box's own key;
// it takes the view to the top. `lines` — how much it prints: 8 (10 rows) opens
// inline behind a click — as every block does, however tall, running down under
// the scroll (pager.e2e). `runOutputLines` — how many lines an OPENED block
// shows: 3 caps it well under its whole, 40 shows all of it.
const TAIL = Array.from({ length: 20 }, (_, i) => `Remark number ${i + 1}.`).join('\n\n');
async function longOutput(runOutputLines = 3, lines = 8) {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: `seq 1 ${lines}` } }],
    [{ text: 'Sixty lines.' }],
    [{ text: TAIL }],
  );
  const ui = await bootApp(model, 100, 24, undefined, { plugins: { assistant: { runOutputLines } }, shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('count to sixty');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Sixty lines.'));
  await ui.type('and remark on it');
  await ui.press('return');
  // The answer is 20 paragraphs: the view lands on its FIRST row (the eye-landing rule —
  // the last line is below the window), so the drawn evidence is remark 1, not remark 20.
  await settleUntil(() => ui.backend.lastFrame.includes('Remark number 1.'));
  await settle(8);
  for (let i = 0; i < 6; i++) await ui.press('pageup');
  return { ui, model };
}

test('a finished command, folded, is one line saying how it ended', async () => {
  // longOutput() already ends scrolled to the very top, where the stretch's line stands.
  const { ui } = await longOutput(3, 60);
  // Folded, the whole stretch is one line; the block's own line is one click below it.
  expect(ui.backend.lastFrame).toMatch(/▸ \+ 1 command · (?:<1s|\d+s)/);
  expect(ui.backend.lastFrame).not.toContain('seq 1 60 ·');
  await click(ui, rowOf(ui, '+ 1 command'));
  expect(ui.backend.lastFrame).toMatch(/! seq 1 60 · ✓ (?:<1s|\d+s) · 60 lines/);
  expect(ui.backend.lastFrame).not.toContain('│ 60');
  ui.app.unmount();
});

test('opening a block starts at its FIRST row, not its last', async () => {
  // runOutputLines: 40 — a click opens the whole block, 10 rows (command, 8 lines,
  // tail): as tall as fits the conversation whole, so it opens inline and
  // the list has to scroll for it.
  const { ui } = await longOutput(40);
  // The block is inside the stretch's line: open that first — its record is the block's
  // own folded line.
  await click(ui, rowOf(ui, '+ 1 command'));
  // Nudge the record line away from the top before clicking — longOutput() itself ends
  // scrolled there, and a pass that never leaves the top proves nothing about the
  // click's own scroll-to-first-row behaviour (a prior version of this test did
  // exactly that, and passed whether or not the click scrolled anything).
  // (Only when it IS at the top: a wheel step is several rows, and a fold line already
  // a row or two down would be scrolled out of the window altogether.)
  if (rowOf(ui, 'seq 1 8 ·') === contentTop(ui)) {
    ui.backend.wheel('down', 20, 8);
    await settle(4);
  }
  const foldRow = rowOf(ui, 'seq 1 8 ·');
  expect(foldRow).not.toBe(contentTop(ui));
  await click(ui, foldRow);
  // Inline: it fits, so no pager.
  expect(ui.backend.lastFrame).not.toContain('the wheel scroll · Esc close');
  // Reading starts at the beginning of the block, and the wheel takes it from there.
  // Landing on the block's LAST line instead would show the end of the very thing the
  // person opened it to read. The last question is out of view, so it is pinned over
  // the top row — the record's own line (the block's folded summary, which is the
  // command line too) lands one row under the pin, and the output's first row right
  // below it, so the command and what it printed are what a reader sees first.
  expect(rowOf(ui, 'seq 1 8 ·')).toBe(underPin(ui));
  expect(rowOf(ui, '│ 1')).toBe(underPin(ui) + 1);
  ui.app.unmount();
});

test('closing a block leaves its first row where it was on screen', async () => {
  const { ui } = await longOutput();
  await click(ui, rowOf(ui, '+ 1 command'));
  await click(ui, rowOf(ui, 'seq 1 8 ·'));
  const first = rowOf(ui, 'seq 1 8 ·');
  // A click inside the open record folds it back — and the record starts on the same
  // row as before, so the conversation does not leap under the person reading it.
  await click(ui, first + 3);
  expect(ui.backend.lastFrame).toContain('seq 1 8 ·');
  expect(rowOf(ui, 'seq 1 8 ·')).toBe(first);
  ui.app.unmount();
});

test('a click opens a command capped to its last lines; the key opens it in full', async () => {
  const { ui } = await longOutput();
  await click(ui, rowOf(ui, '+ 1 command'));
  await click(ui, rowOf(ui, 'seq 1 8 ·'));
  // A click shows the capped tail — the same 6 rows every open-by-click test sees.
  expect(ui.backend.lastFrame).toContain('… 5 lines cut · ^o for all');
  expect(ui.backend.lastFrame).toContain('│ 6');
  expect(ui.backend.lastFrame).toContain('│ 8');
  expect(ui.backend.lastFrame).not.toContain('│ 1');
  // The key is a level at a time: the first press folds the record's body away with the
  // rest (the stretch's line stands open, its block one click below), the second opens
  // every record's body — every line the block kept, not the capped tail a click shows.
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  expect(ui.backend.lastFrame).not.toContain('│ 8');
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  expect(ui.backend.lastFrame).not.toContain('lines cut');
  for (let i = 0; i < 6; i++) await ui.press('pageup');
  expect(ui.backend.lastFrame).toContain('│ 1');
  ui.backend.wheel('down', 20, 8);
  await settle(4);
  expect(ui.backend.lastFrame).toContain('│ 8');
  ui.app.unmount();
});

test('a message sent after a block was opened still sticks to the bottom', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'datetime', args: {} }],
    [{ text: 'It is Tuesday.' }],
    [{ text: 'A brand new answer.' }],
  );
  const ui = await bootApp(model, 100, 22);
  await ui.press('F');
  await ui.type('what day is it?');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('It is Tuesday.'));
  await settle(6);
  await click(ui, rowOf(ui, '▸ + 1 tool'));
  await click(ui, rowOf(ui, '⌁ datetime'));
  await ui.type('anything else?');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('A brand new answer.'));
  await settle(6);
  expect(ui.backend.lastFrame).toContain('A brand new answer.');
  ui.app.unmount();
});
