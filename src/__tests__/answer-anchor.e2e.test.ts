// A long answer is read from its first line: while it fits, the conversation follows
// the bottom; once its first row would leave the top (under the pinned question), the
// list stops there and the rest grows below the fold. chat-spec.md, "Where the eye is
// left" under The chat.

import { expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle, settleUntil } from './helpers/scripted.ts';

// The stream is painted once per live-redraw window (LIVE_REDRAW_MS), so a frame is
// read only after the text it asks about has been drawn or the turn has ended — never
// after a fixed number of settles.
const drawn = (ui: { backend: { lastFrame: string } }, text: string) =>
  settleUntil(() => ui.backend.lastFrame.includes(text), 400, `the frame carries "${text}"`);
const turnOver = (ui: { backend: { lastFrame: string } }) =>
  settleUntil(() => !ui.backend.lastFrame.includes('Esc stops'), 400, 'the turn ended');

// One list item per row, so a line of the answer is exactly one row of the list.
const items = (prefix: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `- ${prefix} ${String(from + i).padStart(2, '0')}`).join('\n');

// 29 terminal rows leave the chat's conversation 19 rows of it readable — the frame's
// borders and padding, the "where it is" note with the blank row under it, and the rows
// around the field take the rest. The
// field's strip draws its own rows (`◆` a waiting inbox item, `⏎` a queued line) above
// the field, one row each out of what the list is given.
const ROWS = 29;

const CONVERSATION_ROWS = 19;

// The conversation's lines, top to bottom: under the frame's top border and its
// padding row, the where note and the blank row under it, above the status or hint
// line, the field and the rows around them.
function conversation(frame: string): string[] {
  const lines = frame.split('\n');
  const top = lines.findIndex((l) => l.includes('╭'));
  const bottom = lines.findIndex((l) => l.includes('╰'));
  // The `↓` / `↓ new` control over the bottom-right corner is not a row: it says the
  // list is away from its end, and whether something arrived since (jump-to-end tests).
  const row = (l: string) => l.replace(/^\s*│/, '').replace(/│\s*$/, '').replace(/\s*↓( new)?\s*$/, '').trimEnd();
  // A strip row drawn above the field takes a row from the list.
  let end = bottom - 5;
  while (end > top + 4 && /^[◆⏎]/.test(row(lines[end] ?? '').trimStart())) end--;
  const rows = lines.slice(top + 4, end).map(row);
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.length).toBeLessThanOrEqual(CONVERSATION_ROWS);
  return rows;
}

// The row the eye starts on: the one under the pinned question when it is pinned.
function topRow(frame: string, question: string): string {
  const rows = conversation(frame);
  return rows[0]!.includes(`❯ ${question}`) ? rows[1]! : rows[0]!;
}

test('a long answer stops at its first line, under the pinned question, and stays there through the stream', async () => {
  const model = new ScriptedModel();
  model.script([{ text: items('answer line', 1, 25) }, { hold: true }, { text: `\n${items('answer line', 26, 40)}` }]);
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('print forty lines');
  await ui.press('return');
  await drawn(ui, 'answer line 01');
  // The first rows came in and passed the bottom: the question is pinned, the answer's
  // first line is the row right under it.
  expect(conversation(ui.backend.lastFrame)[0]).toContain('❯ print forty lines');
  expect(topRow(ui.backend.lastFrame, 'print forty lines')).toContain('answer line 01');
  expect(ui.backend.lastFrame).not.toContain('answer line 25');

  model.release();
  await turnOver(ui);
  expect(topRow(ui.backend.lastFrame, 'print forty lines')).toContain('answer line 01');
  expect(ui.backend.lastFrame).not.toContain('answer line 40');

  // The person reads on with PgDn.
  await ui.press('pagedown');
  expect(topRow(ui.backend.lastFrame, 'print forty lines')).not.toContain('answer line 01');
  expect(ui.backend.lastFrame).toContain('answer line 30');
  await ui.press('pagedown');
  expect(ui.backend.lastFrame).toContain('answer line 40');
  ui.app.unmount();
});

test('a short answer leaves the list at the bottom, as it always did', async () => {
  const model = new ScriptedModel();
  model.script([{ text: items('filler', 1, 15) }], [{ text: items('short', 1, 5) }]);
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('fill the screen');
  await ui.press('return');
  await drawn(ui, 'filler 15');
  await ui.type('five lines');
  await ui.press('return');
  await drawn(ui, 'short 05');
  await turnOver(ui);
  const rows = conversation(ui.backend.lastFrame);
  // Followed to the end: the last line of the answer is on screen, the start of the
  // conversation is not.
  expect(ui.backend.lastFrame).toContain('short 05');
  expect(ui.backend.lastFrame).toContain('❯ five lines');
  expect(ui.backend.lastFrame).not.toContain('filler 01');
  expect(rows.findLastIndex((r) => r.trim() !== '')).toBeGreaterThan(rows.length - 4);
  ui.app.unmount();
});

test('a person who scrolled up during the answer keeps their place', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: items('filler', 1, 15) }],
    [{ text: items('answer line', 1, 8) }, { hold: true }, { text: `\n${items('answer line', 9, 40)}` }],
  );
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('fill the screen');
  await ui.press('return');
  await settle(20);
  await ui.type('print forty lines');
  await ui.press('return');
  await drawn(ui, 'answer line 01');
  await ui.press('pageup');
  const before = conversation(ui.backend.lastFrame);
  expect(before.join('\n')).toContain('filler');

  model.release();
  await turnOver(ui);
  expect(conversation(ui.backend.lastFrame)).toEqual(before);
  ui.app.unmount();
});

test('back at the end mid-answer, the list follows again — the answer does not pull it back to its start', async () => {
  const model = new ScriptedModel();
  model.script([{ text: items('answer line', 1, 25) }, { hold: true }, { text: `\n${items('answer line', 26, 40)}` }]);
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('print forty lines');
  await ui.press('return');
  await drawn(ui, 'answer line 01');
  expect(topRow(ui.backend.lastFrame, 'print forty lines')).toContain('answer line 01');
  // To the end of what has come so far: from here the list follows.
  await ui.press('pagedown');
  await ui.press('pagedown');
  expect(ui.backend.lastFrame).toContain('answer line 25');

  model.release();
  await drawn(ui, 'answer line 40');
  expect(ui.backend.lastFrame).toContain('answer line 40');
  expect(ui.backend.lastFrame).not.toContain('answer line 01');
  ui.app.unmount();
});

test('the chat opened again mid-answer follows the end it opens at', async () => {
  const model = new ScriptedModel();
  model.script([{ text: items('answer line', 1, 25) }, { hold: true }, { text: `\n${items('answer line', 26, 40)}` }]);
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('print forty lines');
  await ui.press('return');
  await drawn(ui, 'answer line 01');
  await ui.press('pagedown');
  await ui.press('pagedown');
  expect(ui.backend.lastFrame).toContain('answer line 25');
  // Ctrl+] closes the chat and opens it again: the conversation is mounted anew, at
  // its end, with the answer's first line long above it.
  ui.backend.press({ name: ']', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).not.toContain('answer line');
  ui.backend.press({ name: ']', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).toContain('answer line 25');

  model.release();
  await drawn(ui, 'answer line 40');
  expect(ui.backend.lastFrame).toContain('answer line 40');
  ui.app.unmount();
});

test('a background result landing under an anchored answer does not move the reader', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'subagent', args: { task: 'count the TODO comments' } }],
    // The turn is held open, so the result — shown only once no turn is being
    // written — can only land after the answer has stopped at its first line.
    [{ text: items('answer line', 1, 40) }, { hold: true }],
    [{ text: 'There are 14 TODO comments.' }],
  );
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('count the TODOs in the background');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 3, 400, 'the background follow-up');
  await drawn(ui, 'answer line 01');
  expect(model.requests).toHaveLength(3);
  expect(topRow(ui.backend.lastFrame, 'count the TODOs in the background')).toContain('answer line 01');
  const before = conversation(ui.backend.lastFrame);
  model.release();
  await turnOver(ui);
  // The turn ended and the result landed; the reader was not moved.
  expect(ui.backend.lastFrame).not.toContain('Esc stops');
  // (The gutter is left out: the live mark became the answer's `ƒ`.)
  const text = (rows: string[]) => rows.map((r) => r.slice(3));
  // The `◆` row the strip drew for the waiting result is gone with it, so the list has two
  // rows more — the rows the reader saw before are the same rows in the same place.
  const after = conversation(ui.backend.lastFrame);
  expect(after.length).toBeGreaterThan(before.length);
  expect(text(after).slice(0, before.length)).toEqual(text(before));
  // It did land — below the fold, where the conversation ends.
  for (let i = 0; i < 4; i++) await ui.press('pagedown');
  expect(ui.backend.lastFrame).toContain('There are 14 TODO comments.');
  ui.app.unmount();
});

test('the next message sent from an anchored answer scrolls to the end', async () => {
  const model = new ScriptedModel();
  model.script([{ text: items('answer line', 1, 40) }], [{ text: 'the newest answer' }]);
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('print forty lines');
  await ui.press('return');
  await drawn(ui, 'answer line 01');
  await turnOver(ui);
  expect(topRow(ui.backend.lastFrame, 'print forty lines')).toContain('answer line 01');
  await ui.type('again');
  await ui.press('return');
  await drawn(ui, 'the newest answer');
  await turnOver(ui);
  expect(ui.backend.lastFrame).toContain('the newest answer');
  expect(ui.backend.lastFrame).toContain('answer line 40');
  ui.app.unmount();
});

test('a background result landing under a short answer is followed, as it always was', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'subagent', args: { task: 'count the TODO comments' } }],
    // Just short enough: its first line is the row under the pinned question.
    [{ text: items('answer line', 1, 19) }],
    [{ text: 'There are 14 TODO comments.' }],
  );
  // Rows only: the row landing is what is followed here, not a follow-up turn's answer.
  // No tree rows: a live task's row takes two rows from the list while the answer is
  // drawn, and gives them back when the result lands, so no answer is both short enough
  // to be followed and long enough to be pushed up by the result.
  const ui = await bootApp(model, 100, ROWS, undefined, { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false } });
  await ui.press('F');
  await ui.type('count the TODOs in the background');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('There are 14 TODO comments.'), 400, 'the background result');
  expect(model.requests).toHaveLength(3);
  // The result is on screen, and the answer's first line has gone above it: it is not
  // the answer that grew.
  expect(ui.backend.lastFrame).toContain('There are 14 TODO comments.');
  expect(ui.backend.lastFrame).not.toContain('answer line 01');
  ui.app.unmount();
});

test('back at the end by the wheel mid-answer, the list follows again', async () => {
  const model = new ScriptedModel();
  model.script([{ text: items('answer line', 1, 25) }, { hold: true }, { text: `\n${items('answer line', 26, 40)}` }]);
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('print forty lines');
  await ui.press('return');
  await drawn(ui, 'answer line 01');
  expect(topRow(ui.backend.lastFrame, 'print forty lines')).toContain('answer line 01');
  for (let i = 0; i < 10; i++) ui.backend.wheel('down', 20, 8);
  await settle();
  expect(ui.backend.lastFrame).toContain('answer line 25');

  model.release();
  await drawn(ui, 'answer line 40');
  expect(ui.backend.lastFrame).toContain('answer line 40');
  ui.app.unmount();
});

test('a session resumed with a long last answer opens at its end — no answer is arriving', async () => {
  const model = new ScriptedModel();
  model.script([{ text: items('answer line', 1, 40) }]);
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('print forty lines');
  await ui.press('return');
  await drawn(ui, 'answer line 01');
  expect(topRow(ui.backend.lastFrame, 'print forty lines')).toContain('answer line 01');
  await ui.type('/clear');
  await ui.press('return');
  await settle(20);
  await ui.type('/resume 1');
  await ui.press('return');
  await drawn(ui, 'answer line 40');
  expect(ui.backend.lastFrame).toContain('answer line 40');
  expect(topRow(ui.backend.lastFrame, 'print forty lines')).not.toContain('answer line 01');
  ui.app.unmount();
});

// Two turns of one conversation — the pin's world. The rows run: the older question,
// a gap, its forty answer lines, a gap, the newer question, a gap, its seventy-five
// answer lines. From the resting end, the pages land on named rows: five pageups put
// the viewport inside the older answer's rows, four put it where one pagedown carries
// the newer question's own row to the screen's top, six reach the very start.
const pinWorld = async (model: ScriptedModel) => {
  model.script([{ text: items('first', 1, 40) }], [{ text: items('second', 1, 75) }]);
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('what is the first thing');
  await ui.press('return');
  await drawn(ui, 'first 01');
  await ui.type('and the second');
  await ui.press('return');
  await drawn(ui, 'second 75');
  await turnOver(ui);
  return ui;
};

// The question the pin names is the one the visible rows answer: the NEWEST question
// whose own rows are already above the top — never the newest question as such. The
// pin is one folded row over the top one.
test('the pin names the question whose answer the visible rows are', async () => {
  const model = new ScriptedModel();
  const ui = await pinWorld(model);
  await ui.press('pageup');
  await ui.press('pageup');
  await ui.press('pageup');
  await ui.press('pageup');
  await ui.press('pageup');
  const rows = conversation(ui.backend.lastFrame);
  expect(rows[0]).toContain('❯ what is the first thing');
  // The newer question is neither pinned nor on screen — the rows are the older answer's.
  expect(rows.join('\n')).not.toContain('and the second');
  expect(rows[1]).toContain('first 05');
  // One row of pin, over the top row only: the row under it reads on.
  expect(rows[1]).not.toContain('❯');
  expect(rows.filter((r) => r.includes('❯'))).toHaveLength(1);
  ui.app.unmount();
});

// The pin flips where a question's own rows reach the top: there the question captions
// itself and the pin is gone; one page into the answer under it, the pin is that
// question again.
test("the pin flips at a question's boundary and goes where the question itself is on screen", async () => {
  const model = new ScriptedModel();
  const ui = await pinWorld(model);
  await ui.press('pageup');
  await ui.press('pageup');
  await ui.press('pageup');
  await ui.press('pageup');
  // Inside the older answer, the pin names the older question.
  let rows = conversation(ui.backend.lastFrame);
  expect(rows[0]).toContain('❯ what is the first thing');
  expect(rows.join('\n')).not.toContain('and the second');
  // One page down: the newer question's own row is the screen's top row. No pin is
  // painted over it — the question captions itself and its answer follows at once.
  await ui.press('pagedown');
  rows = conversation(ui.backend.lastFrame);
  expect(rows[0]).toContain('❯ and the second');
  expect(rows[0]).not.toContain('what is the first thing');
  expect(rows[1]).not.toContain('❯');
  expect(rows[2]).toContain('second 01');
  // One page further into the answer: the pin is the newer question again.
  await ui.press('pagedown');
  rows = conversation(ui.backend.lastFrame);
  expect(rows[0]).toContain('❯ and the second');
  expect(rows[0]).not.toContain('what is the first thing');
  expect(rows[1]).toContain('second 19');
  expect(rows.filter((r) => r.includes('❯'))).toHaveLength(1);
  ui.app.unmount();
});

// A question's own row is its own caption: scrolled so one is the screen's top row, the
// pin leaves it alone — no `❯ ` over it, and nothing it says is covered.
test("the top row of a question leaves no pin over it", async () => {
  const model = new ScriptedModel();
  const ui = await pinWorld(model);
  await ui.press('pageup');
  await ui.press('pageup');
  await ui.press('pageup');
  await ui.press('pageup');
  await ui.press('pageup');
  await ui.press('pageup');
  const rows = conversation(ui.backend.lastFrame);
  // The older question's own row is the top row and says it itself — the newer question,
  // off screen below, never pins over it.
  expect(rows[0]).toContain('❯ what is the first thing');
  expect(rows[0]).not.toContain('and the second');
  expect(rows[2]).toContain('first 01');
  expect(rows[1]).not.toContain('❯');
  expect(rows.filter((r) => r.includes('❯'))).toHaveLength(1);
  ui.app.unmount();
});

// The pin is painted over the top row and takes the click there: what the chat is told
// about the pin must be the pin as it is painted, or a click on the caption folds the
// row under it. The question the pin names flips at every question boundary — a flip
// and a click on its row follow each other with no scroll between them.
test('a click on the pin lands on the pin, and the row under it is left alone', async () => {
  const model = new ScriptedModel();
  // The turn opens with a thought: its stretch is one fold line — a row a click can
  // fold, telling what the click reads. (`pinWorld`'s answers are plain text rows: a
  // click on them folds nothing either way, and the pin's claim would go untested.)
  model.script([{ thinking: 'deeply hidden thought', signature: 'sig' }, { text: items('first', 1, 30) }]);
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('first line of the question');
  ui.backend.press({ name: 'return', shift: true });
  await ui.type('second line of it');
  await ui.press('return');
  await drawn(ui, 'first 01');
  await turnOver(ui);
  // The very top: the question's own rows caption themselves, no pin over them, and
  // the thought's fold line is the fourth row of the conversation.
  for (let i = 0; i < 6; i++) await ui.press('pageup');
  await settle();
  const atTop = conversation(ui.backend.lastFrame);
  expect(atTop[0]).toContain('❯ first line of the question');
  expect(atTop[1]).toContain('second line of it');
  expect(atTop[3]).toContain('▸ + 1 thought');
  // One wheel notch: the question's own rows leave the top and the pin flips up over
  // the top row — the thought's fold line, which the caption now covers.
  ui.backend.wheel('down', 20, 8);
  await settle();
  const flipped = conversation(ui.backend.lastFrame);
  expect(flipped[0]).toContain('first line of the question second line of it');
  expect(flipped.join('\n')).not.toContain('thought');
  const before = ui.backend.lastFrame;
  // A click on the caption lands on the pin and reads no row: the fold under it is
  // left folded, and the screen does not change at all.
  const lines = before.split('\n');
  const y = lines.findIndex((l) => l.includes('╭')) + 4;
  const x = lines[y]!.indexOf('❯');
  ui.backend.mouse('down', x, y);
  ui.backend.mouse('up', x, y);
  await settle();
  expect(ui.backend.lastFrame).not.toContain('thought');
  expect(ui.backend.lastFrame).toEqual(before);
  ui.app.unmount();
});

// One question with a long answer, then a typed `!`-command (its text one line) with
// long output under its own `! ` row — the block opened to its head row, the row that
// counts what the tail left out, and the output's kept tail. The eye rests at the end
// of the block's rows (`│ 55` at the screen's bottom) — pages clamp there. From there,
// as the claims walk it: one pageup lands where the command's rows enter at the
// screen's bottom, one pagedown from there carries the eye past the command's own first
// row, and one wheel notch up from the rest lands that first row at the top.
const commandWorld = async (model: ScriptedModel) => {
  model.script([{ text: items('answer line', 1, 40) }]);
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('what is the first thing');
  await ui.press('return');
  await drawn(ui, 'answer line 01');
  await turnOver(ui);
  await ui.type('!seq 1 55');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('seq 1 55 ·'), 400, 'the command ran');
  // A click on the block's own fold line opens it where it is (a block taller than the
  // conversation), leaving the eye in its rows.
  const lines = ui.backend.lastFrame.split('\n');
  const fold = lines.findIndex((l) => l.includes('seq 1 55 ·'));
  const x = lines[fold]!.indexOf('seq');
  ui.backend.mouse('down', x, fold);
  ui.backend.mouse('up', x, fold);
  await settle();
  // Where the open click leaves the eye is the box's arithmetic, not the world's: pages
  // clamp at the block's rows' end wherever it is, and the claims land by row content
  // from there.
  for (let i = 0; i < 3; i++) await ui.press('pagedown');
  await settle();
  return ui;
};

// A command's output is its own topic's rows: an older question's words never caption
// them, and none is painted where the output speaks for itself.
test('the pin is silent over a command’s output', async () => {
  const model = new ScriptedModel();
  const ui = await commandWorld(model);
  await ui.press('pagedown');
  await settle();
  const rows = conversation(ui.backend.lastFrame);
  // The landing: the eye at the block's rows' end.
  expect(rows[18]).toContain('│ 55');
  // Scrolled into the command's output: the rows on screen are the kept tail's.
  expect(rows[0]).toContain('│');
  expect(rows[0]).not.toContain('❯');
  expect(rows.join('\n')).not.toContain('what is the first thing');
  ui.app.unmount();
});

// The question's caption runs to its topic's end: while the command's rows only enter
// at the screen's bottom the question still captions the answer rows on screen — and
// one page past the boundary the pin is silent.
test('the pin keeps its question while the command’s rows are below the eye', async () => {
  const model = new ScriptedModel();
  const ui = await commandWorld(model);
  await ui.press('pageup');
  await settle();
  let rows = conversation(ui.backend.lastFrame);
  // The landing: the command's rows enter at the screen's bottom, under the caption.
  expect(rows[16]).toContain('! seq 1 55');
  expect(rows[18]).toContain('│');
  expect(rows[0]).toContain('❯ what is the first thing');
  expect(rows[1]).toContain('answer line');
  await ui.press('pagedown');
  await settle();
  rows = conversation(ui.backend.lastFrame);
  // The landing: the kept tail's rows own the screen again.
  expect(rows[18]).toContain('│ 55');
  // Past the boundary — the command's rows own the top — the pin says nothing.
  expect(rows[0]).toContain('│');
  expect(rows[0]).not.toContain('❯');
  expect(rows[0]).not.toContain('what is the first thing');
  ui.app.unmount();
});

// A topic's own first row captions itself: scrolled so the command's `! ` row is the
// screen's top row, the pin leaves it alone.
test('a command’s own first row is never covered by the pin', async () => {
  const model = new ScriptedModel();
  const ui = await commandWorld(model);
  const rows = conversation(ui.backend.lastFrame);
  // The landing: the eye resting in the block's rows.
  expect(rows[18]).toContain('│ 55');
  ui.backend.wheel('up', 20, 8);
  await settle();
  const top = conversation(ui.backend.lastFrame);
  expect(top[0]).toContain('! seq 1 55');
  expect(top[0]).not.toContain('❯');
  expect(top[0]).not.toContain('what is the first thing');
  ui.app.unmount();
});

// The pin is silent over a bg topic, and a bg job's own job line (`◆ … · 2 lines`)
// folds its output: scroll past the boundary that silences the pin, land that fold
// line at the viewport top, click it — the fold opens. A click eaten as a pin click
// leaves it closed. Scroll and click in the same gap: nothing in between.
test('a click where the pin just was lands on the row under it', async () => {
  const model = new ScriptedModel();
  model.script([{ text: items('answer line', 1, 40) }], [{ text: items('tail line', 1, 20) }]);
  const ui = await bootApp(model, 100, ROWS, undefined, { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false } });
  await ui.press('F');
  await ui.type('what is the first thing');
  await ui.press('return');
  await drawn(ui, 'answer line 01');
  await turnOver(ui);
  // The person's own background job: its end lands as one `◆` job line of its own topic
  // (`jobEndParts`), and the output it printed stays folded under it.
  await ui.type('!echo alpha; echo beta &');
  await ui.press('return');
  // The job's end lands at once while the conversation is idle — one `◆` job line,
  // the fold's summary row standing for the output folded under it — and every stage
  // below reads the rows in their order.
  await settle(30);
  // Rows under the job line, so the line can meet the viewport top while the list is
  // away from its end.
  await ui.type('and then');
  await ui.press('return');
  await drawn(ui, 'tail line 20');
  await turnOver(ui);
  // To the very start of the conversation (every page clamps there), so every step
  // after this one is counted from a known row.
  for (let i = 0; i < 7; i++) await ui.press('pageup');
  await settle();
  let rows = conversation(ui.backend.lastFrame);
  expect(rows[0]).toContain('❯ what is the first thing');
  expect(rows[1]).toBe('');
  expect(rows[2]).toContain('answer line 01');
  // One page down, then wheel-notch by wheel-notch (three rows a notch) into the older
  // answer's rows: the pin names the older question over the top row.
  await ui.press('pagedown');
  await settle();
  for (let i = 0; i < 7; i++) { ui.backend.wheel('down', 20, 8); await settle(); }
  rows = conversation(ui.backend.lastFrame);
  expect(rows[0]).toContain('❯ what is the first thing');
  expect(rows[1]).toContain('answer line 40');
  // The job's rows are below the eye: the caption still holds the top.
  expect(rows[3]).toContain('sh-1 ·');
  expect(ui.backend.lastFrame).not.toContain('│ alpha');
  // One notch past the boundary: the job line is the screen's top row and the pin is
  // silent — the caption that covered that row is gone.
  ui.backend.wheel('down', 20, 8);
  await settle();
  rows = conversation(ui.backend.lastFrame);
  expect(rows[0]).toContain('sh-1 ·');
  expect(rows[0]).toContain('· 2 lines');
  expect(rows[0]).not.toContain('❯');
  expect(ui.backend.lastFrame).not.toContain('│ alpha');
  // The click lands on the row under where the pin stood: the fold opens and the job's
  // output shows.
  const lines = ui.backend.lastFrame.split('\n');
  const y = lines.findIndex((l) => l.includes('╭')) + 4;
  const x = lines[y]!.indexOf('sh-1');
  ui.backend.mouse('down', x, y);
  ui.backend.mouse('up', x, y);
  await settle();
  expect(ui.backend.lastFrame).toContain('│ alpha');
  expect(ui.backend.lastFrame).toContain('│ beta');
  ui.app.unmount();
});

// The list holds a row by keeping the box's own scroll position once it is off the
// end; a round that turned out to carry a call keeps its rows where they were drawn, so
// the reader's row stays where the turn began while the next round arrives below.
test('an anchored round that turns into a step leaves the reader where the turn began', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: items('round one', 1, 25) }, { hold: true }, { tool: 'datetime', args: {} }],
    [{ text: items('round two', 1, 10) }, { hold: true }, { text: `\n${items('round two', 11, 40)}` }],
  );
  const ui = await bootApp(model, 100, ROWS);
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await drawn(ui, 'round one 01');
  expect(topRow(ui.backend.lastFrame, 'go')).toContain('round one 01');
  model.release();
  await settleUntil(() => model.held, 400, 'the second round');
  model.release();
  await turnOver(ui);
  // The round is a step now, its rows where they were: the reader's row is its first.
  const top = topRow(ui.backend.lastFrame, 'go');
  expect(top).toContain('round one 01');
  expect(ui.backend.lastFrame).not.toContain('round two 40');
  ui.app.unmount();
});
