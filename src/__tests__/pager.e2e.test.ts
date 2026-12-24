// A block opens where it is — never the pager.
//
// A click on any chat block — a turn's tool calls, a thought, a command's capped
// output, a background shell's end — toggles it INLINE: the body's rows run down under
// the scroll, however tall. The eye rule stands: an opened block's first row lands
// under the pinned question; closing keeps the clicked block's first row where it was.
//
// The pager itself is not gone — a background shell's kept output is read in it, from
// the shell's row in the work strip or `/status` (shell-person.e2e) — but a chat block
// never enters it. The reader/geometry tests below hold that machinery to its one
// remaining entry.
//
// These tests drive the REAL chat on a test backend, as folds.e2e.test.ts does.
import { afterEach, expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared, type WaitBudget } from './helpers/scripted';

import { askClock } from '../assistant/child-ask-guard.ts';
import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const realNow = askClock.now;
afterEach(() => { globalThis.fetch = realFetch; askClock.now = realNow; });

type Ui = Awaited<ReturnType<typeof bootApp>>;
const settleUntil = async (ok: () => boolean, budget: WaitBudget = 200) => settleUntilShared(ok, budget);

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
// The pager's own hint line — what says it is on screen.
const PAGER_HINT = 'the wheel scroll · Esc close';
const pagerUp = (ui: Ui) => ui.backend.lastFrame.includes(PAGER_HINT);
// Where the chat's frame starts: the row and column of its top-left corner.
function corner(frame: string): { row: number; col: number } {
  const lines = frame.split('\n');
  const row = lines.findIndex((l) => l.includes('╭─ ƒ Flow Assist'));
  if (row < 0) throw new Error(`no chat frame on screen:\n${frame}`);
  return { row, col: lines[row]!.indexOf('╭─ ƒ Flow Assist') };
}
// A drag over the pager's rows, from the row naming `needle` — what it copies.
async function dragFrom(ui: Ui, needle: string, rows: number) {
  const from = rowOf(ui, needle);
  const x = ui.backend.lastFrame.split('\n')[from]!.indexOf(needle);
  ui.backend.mouse('down', x, from);
  ui.backend.mouse('drag', x + 26, from + rows);
  ui.backend.mouse('up', x + 26, from + rows);
  await settle(6);
  return ui.backend.clipboard.join('');
}
// A background shell, its end landed in the chat and its toasts waited out — so the
// frames around a comparison hold no timer of their own. The clock is pinned before the
// job starts: the where-note's `last …` stamp is drawn through the clock seam and a
// stamp that follows the wall clock turns a whole-frame comparison into a clock
// comparison. `seq 1 300` prints and ends.
const PINNED_CLOCK = new Date(2026, 11, 15, 20, 25).getTime();
async function startedJob(ui: Ui) {
  askClock.now = () => PINNED_CLOCK;
  await ui.type('!');
  await ui.type('seq 1 300 &');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('◆ sh-1'));
  await settleUntil(() => !ui.backend.lastFrame.includes('sh-1 exited'));
  // The where-note's stamp row has landed (the badge list's read): compared frames must
  // not straddle its arrival. Where the note is drawn too narrow to show the stamp — a
  // docked panel's cut row — no comparison can see it and there is nothing to wait for.
  await settleUntil(() => ui.backend.lastFrame.split('\n').some((r) => r.includes(' in ~') && (r.includes('· last ') || r.includes('…'))), { ms: 3_000 });
}
// The one entry the pager keeps: the shell row in the work strip, `⏎` on it. The job has
// ended by then, and an ended row is folded until `a` shows every row (a live row is
// already there, and `a` acts only while a row is folded).
async function openJobPager(ui: Ui) {
  await ui.press('down');
  await ui.press('a');
  await ui.press('return');
  await settleUntil(() => pagerUp(ui));
}
// The job boot: the shell started, its toasts gone, `{ ui, model, before }` — `before`
// is the conversation as it stands around the pager; `openJobPager` opens the pager
// from the strip on it.
async function jobRig() {
  const model = new ScriptedModel();
  model.script([{ text: 'Done.' }]);
  const ui = await bootApp(model, 100, 24, undefined, { shell: { timeoutMs: 20000 } }, { toastMs: 200 });
  await ui.press('F');
  await startedJob(ui);
  const before = ui.backend.lastFrame;
  return { ui, model, before };
}

// The reader scenario under a global `Date` stub shifted by `shift`, capturing the two
// frames its test compares. The clock the stamps draw from is pinned (startedJob), so
// the drawn text must answer the seam whatever the stub says.
async function readerFrames(shift: number): Promise<{ before: string; shown: string }> {
  const RealDate = Date;
  try {
    (globalThis as { Date: DateConstructor }).Date = class extends RealDate {
      constructor(v?: string | number | Date) { if (v === undefined) super(RealDate.now() + shift); else super(v); }
      static now() { return RealDate.now() + shift; }
    } as unknown as DateConstructor;
    const { ui, before } = await jobRig();
    await openJobPager(ui);
    const shown = ui.backend.lastFrame;
    ui.app.unmount();
    return { before, shown };
  } finally {
    (globalThis as { Date: DateConstructor }).Date = RealDate;
  }
}

// What a whole-frame comparison must not include is a clock: the same scenario run twice
// under two different `Date` stubs draws identical frames. A wall-clock stamp anywhere in
// the compared text answers the stub — and the wall clock, minute by minute — so the
// comparison would report a change the person never made.
test('the compared frames are clock-independent: two reader runs under different Date stubs draw identical frames', async () => {
  const plain = await readerFrames(0);
  const shifted = await readerFrames(2 * 3_600_000 + 37 * 60_000);
  expect(shifted.before).toBe(plain.before);
  expect(shifted.shown).toBe(plain.shown);
}, 30_000);

// A command the model ran, then an answer, then more conversation under it — so the
// list can be scrolled up to the block and the block is not the last thing on it.
const TAIL = Array.from({ length: 12 }, (_, i) => `Remark number ${i + 1}.`).join('\n\n');
async function commandThenTalk(command: string, cols = 100, rows = 24) {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command } }],
    [{ text: 'Done counting.' }],
    [{ text: TAIL }],
  );
  const ui = await bootApp(model, cols, rows, undefined, { shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('count');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Done counting.'));
  await ui.type('and remark on it');
  await ui.press('return');
  // The answer is 12 paragraphs: the view lands on its FIRST row (the eye-landing rule;
  // the tail is below the window), so the drawn evidence is remark 1.
  await settleUntil(() => ui.backend.lastFrame.includes('Remark number 1.'));
  await settle(8);
  // Up to the stretch: the command's line is one record inside it now, so the group is
  // opened first, and the record's line is where the click lands.
  for (let i = 0; i < 6 && !ui.backend.lastFrame.includes('+ 1 command'); i++) await ui.press('pageup');
  await click(ui, rowOf(ui, '+ 1 command'));
  for (let i = 0; i < 6 && !ui.backend.lastFrame.includes(`${command} ·`); i++) await ui.press('pageup');
  return { ui, model };
}

test('a record body taller than the chat: a click opens the rows inline, no pager, its first row under the pinned question', async () => {
  const { ui } = await commandThenTalk('seq 1 200');
  await click(ui, rowOf(ui, 'seq 1 200 ·'));
  // No pager: the body rows are in the chat, under the record's own line.
  expect(pagerUp(ui)).toBe(false);
  const rows = ui.backend.lastFrame.split('\n');
  const at = rows.findIndex((r) => r.includes('seq 1 200 ·'));
  expect(at).toBeGreaterThan(-1);
  expect(rows.slice(at + 1).some((r) => /│ \d/.test(r))).toBe(true);
  // The eye lands the record's first row under the pinned question — the question the
  // record belongs to, whose rows have all left the top.
  const pin = rows.findIndex((r) => r.includes('❯ count'));
  expect(pin).toBeGreaterThanOrEqual(0);
  expect(rows[pin + 1]).toContain('seq 1 200 ·');
  ui.app.unmount();
}, 15_000);

test('a command of 300 lines: the body runs down under the scroll, and closing keeps the first row where it was', async () => {
  const { ui } = await commandThenTalk('seq 1 300');
  // The fold line says how much there is to read: a view keeps the last 200 lines of
  // what was printed, and says so.
  expect(ui.backend.lastFrame).toMatch(/seq 1 300 · ✓ (?:<1s|\d+s) · last 200 of 300 lines/);
  await click(ui, rowOf(ui, 'seq 1 300 ·'));
  // Open where it is — no pager — the body's rows under the record's line, its end
  // below the window.
  expect(pagerUp(ui)).toBe(false);
  expect(ui.backend.lastFrame.split('\n').some((r) => /│ \d/.test(r))).toBe(true);
  expect(ui.backend.lastFrame).not.toContain('│ 300');
  const opened = rowOf(ui, 'seq 1 300 ·');
  // A click inside the open block closes it, and its first row stays where it was.
  await click(ui, opened);
  expect(pagerUp(ui)).toBe(false);
  expect(ui.backend.lastFrame).not.toMatch(/│ \d/);
  expect(rowOf(ui, 'seq 1 300 ·')).toBe(opened);
  // Still folded, so a click opens it again — and the end runs down under the scroll.
  await click(ui, rowOf(ui, 'seq 1 300 ·'));
  for (let i = 0; i < 20 && !ui.backend.lastFrame.includes('│ 300'); i++) await ui.press('pagedown');
  expect(ui.backend.lastFrame).toContain('│ 300');
  ui.app.unmount();
}, 15_000);

test('the pager is a reader: typing, ⏎, ^o and a click inside it change nothing, and nothing is sent', async () => {
  const { ui, model, before } = await jobRig();
  await openJobPager(ui);
  const sent = model.requests.length;
  const shown = ui.backend.lastFrame;
  await ui.type('hello');
  await ui.press('return');
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  await click(ui, rowOf(ui, '│ 3'));
  await settle(10);
  expect(ui.backend.lastFrame).toBe(shown);
  expect(model.requests.length).toBe(sent);
  // Esc: the conversation exactly as it was, the field empty, nothing sent.
  await ui.press('escape');
  expect(pagerUp(ui)).toBe(false);
  expect(ui.backend.lastFrame).toBe(before);
  ui.app.unmount();
});

test('a drag inside the pager copies its text — the output, not the bar beside it', async () => {
  const { ui } = await jobRig();
  await openJobPager(ui);
  const copied = await dragFrom(ui, '│ 2', 2);
  expect(copied).toContain('2\n3\n4');
  expect(copied).not.toContain('│');
  // A drag is a selection: the pager is still up.
  expect(pagerUp(ui)).toBe(true);
  ui.app.unmount();
});

test('a 5-line block still opens inline, where it was clicked', async () => {
  const { ui } = await commandThenTalk('seq 1 5');
  expect(ui.backend.lastFrame).not.toMatch(/seq 1 5 · .* lines/);
  await click(ui, rowOf(ui, 'seq 1 5 ·'));
  expect(pagerUp(ui)).toBe(false);
  expect(ui.backend.lastFrame).toContain('│ 1');
  expect(ui.backend.lastFrame).toContain('│ 5');
  ui.app.unmount();
});

test('^o opens every block inline, the tall block included', async () => {
  const { ui } = await commandThenTalk('seq 1 300');
  // A level at a time: the stretch, then the record's body — the whole block inline.
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  expect(pagerUp(ui)).toBe(false);
  for (let i = 0; i < 30 && !ui.backend.lastFrame.includes('│ 101'); i++) await ui.press('pageup');
  expect(ui.backend.lastFrame).toContain('│ 101');
  ui.app.unmount();
});

test('a stretch that opens on a step run opens its tall command record where it is', async () => {
  const model = new ScriptedModel();
  // The stretch begins with a step's calls (its head names `tools`), and a 300-line
  // command's console lands inside it — opened inline with the rest of them.
  model.script(
    [{ text: 'Look at the tree first.' }, { tool: 'datetime', args: {} }],
    [{ tool: 'run_command', args: { command: 'seq 1 300' } }],
    [{ text: 'Done counting.' }],
  );
  const ui = await bootApp(model, 100, 24, undefined, { shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('look then count');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Done counting.'));
  await settle(8);
  for (let i = 0; i < 8 && !ui.backend.lastFrame.includes('+ 1 command'); i++) await ui.press('pageup');
  await click(ui, rowOf(ui, '+ 1 command'));
  await click(ui, rowOf(ui, 'seq 1 300 ·'));
  // Not the pager: the record's body rows in the chat, under its own line.
  expect(pagerUp(ui)).toBe(false);
  const rows = ui.backend.lastFrame.split('\n');
  const at = rows.findIndex((r) => r.includes('seq 1 300 ·'));
  expect(rows.slice(at + 1).some((r) => /│ \d/.test(r))).toBe(true);
  ui.app.unmount();
}, 15_000);

// The pager is drawn inside the chat's own frame, in the conversation's place: docked,
// the plugin's screen stays in view beside it — on the right from 120 columns, at the
// bottom below that.
for (const [side, cols, rows] of [['right', 140, 30], ['bottom', 100, 44]] as const) {
  test(`in a ${side} panel the pager opens inside the panel, the plugin's screen beside it, and Esc gives the conversation back`, async () => {
    const model = new ScriptedModel();
    model.script([{ text: 'Done counting.' }]);
    const ui = await bootApp(model, cols, rows, undefined, { shell: { timeoutMs: 20000 } }, { chatMode: 'panel', toastMs: 200 });
    await ui.press('F');
    await startedJob(ui);
    const before = ui.backend.lastFrame;
    const panel = corner(before);
    await openJobPager(ui);
    expect(pagerUp(ui)).toBe(true);
    // The chat's own frame, where the panel was, titled by the shell's command — and
    // the field not drawn while the pager is up: typing reaches nothing.
    const frame = ui.backend.lastFrame;
    expect(corner(frame)).toEqual(panel);
    expect(frame.split('\n')[panel.row]).toContain('Flow Assist (scripted) · seq 1 300');
    expect(frame).toContain('│ 2');
    expect(frame).not.toContain('· 300 lines');
    await ui.type('zzz');
    await settle(4);
    expect(ui.backend.lastFrame).not.toContain('zzz');
    // The plugin's side is still on screen, beside or above the panel.
    expect(frame).toContain('an assistant in your terminal');
    expect(frame).toContain(': commands');
    await ui.press('escape');
    expect(ui.backend.lastFrame).toBe(before);
    // The pager opens again from the shell's row; a press on the plugin's side hands it
    // the keys, and the pager stays, as the picker does: PgDn, Esc and the wheel over
    // it are not the chat's now, and move neither the pager nor the conversation it
    // stands in for.
    await openJobPager(ui);
    const live = ui.backend.lastFrame;
    const plugin = rowOf(ui, 'an assistant in your terminal');
    await click(ui, plugin, ui.backend.lastFrame.split('\n')[plugin]!.indexOf('an assistant') + 2);
    expect(pagerUp(ui)).toBe(true);
    const idle = ui.backend.lastFrame;
    await ui.press('pagedown');
    await ui.press('escape');
    ui.backend.wheel('down', panel.col + 2, rowOf(ui, '│ 5'));
    await settle(4);
    expect(ui.backend.lastFrame).toBe(idle);
    // A press back inside the panel gives the chat its keys and the pager as it was.
    await click(ui, rowOf(ui, '│ 5'), panel.col + 2);
    expect(ui.backend.lastFrame).toBe(live);
    await ui.press('escape');
    expect(ui.backend.lastFrame).toBe(before);
    // A drag inside the pager copies its text and leaves it up.
    await openJobPager(ui);
    expect(await dragFrom(ui, '│ 2', 1)).toContain('2\n3');
    expect(pagerUp(ui)).toBe(true);
    ui.app.unmount();
  });
}

test('with the chat taking the whole terminal, the pager fills it — the chat\'s frame does', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Done counting.' }]);
  const cols = 100;
  const ui = await bootApp(model, cols, 30, undefined, { shell: { timeoutMs: 20000 } }, { chatMode: 'full', toastMs: 200 });
  await ui.press('F');
  await startedJob(ui);
  await openJobPager(ui);
  expect(pagerUp(ui)).toBe(true);
  const lines = ui.backend.lastFrame.split('\n');
  expect(lines[0]!.startsWith('╭─ ƒ Flow Assist (scripted) · seq 1 300')).toBe(true);
  expect(lines[0]!.trimEnd()).toHaveLength(cols);
  ui.app.unmount();
});

test('a turn of dozens of calls opens into one record per call, many at once', async () => {
  const model = new ScriptedModel();
  // One round of 36 calls: twelve of one tool, then twenty-four alternating. The stretch
  // is one line folded; opened, it is one record per call, more than a screenful of them.
  model.script([
    ...Array.from({ length: 12 }, () => ({ tool: 'datetime', args: {} })),
    ...Array.from({ length: 24 }, (_, i) => ({ tool: i % 2 ? 'config_schema' : 'datetime', args: {} })),
  ], [{ text: 'Done at last.' }]);
  // Automatic compaction is another mechanism, with its own tests: this turn's 36 calls
  // would pass the window and be folded into a handoff before its last answer.
  const ui = await bootApp(model, 110, 34, undefined, { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', autoCompact: { enabled: false } } });
  await ui.press('F');
  await ui.type('do a lot');
  await ui.press('return');
  // Thirty-six rounds: a real budget, not a hop count.
  await settleUntil(() => ui.backend.lastFrame.includes('Done at last.'), { ms: 15_000 });
  await settle(8);
  // Folded, one stretch line that says how many calls there are. Opened, every call is a
  // record: the stretch's own line is the cap now, and no tall single block is left for a
  // pager, so the records are read in place.
  expect(ui.backend.lastFrame).toContain('▸ + 36 tools');
  await click(ui, rowOf(ui, '+ 36 tools'));
  expect(pagerUp(ui)).toBe(false);
  const records = () => ui.backend.lastFrame.split('\n').filter((r) => /▸ ⌁ (datetime|config_schema) · ok/.test(r));
  // Several records are on screen at once, a blank row between each; the rest are below the fold.
  expect(records().length).toBeGreaterThan(6);
  expect(ui.backend.lastFrame).not.toContain('earlier calls');
  expect(ui.backend.lastFrame).not.toMatch(/▸ .*×\d/);
  // A single call's line opens inline, one level down: it is a record, not a block.
  await click(ui, rowOf(ui, '⌁ datetime · ok'));
  expect(pagerUp(ui)).toBe(false);
  expect(ui.backend.lastFrame).toContain('→ ok');
  ui.app.unmount();
});

test('a y/n arriving while the pager is up closes it and is answered', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'Done counting.' }],
    [{ hold: true }, { tool: 'run_command', args: { command: 'echo hi' } }],
    [{ text: 'Declined, fine.' }],
  );
  const ui = await bootApp(model, 100, 24, undefined, { shell: { timeoutMs: 20000 } }, { toastMs: 200 });
  await ui.press('F');
  await startedJob(ui);
  await ui.type('count');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Done counting.'));
  await ui.type('say hi');
  await ui.press('return');
  await settle(8);
  await openJobPager(ui);
  expect(pagerUp(ui)).toBe(true);
  // The y/n arrives: the pager goes, and the question is on screen and answerable.
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  expect(pagerUp(ui)).toBe(false);
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  const asked = model.requests.length;
  // The strip is still under the request (hidden by it), so the session's own y/n over
  // a strip is armed for the 600 ms pause before its key counts.
  askClock.now = () => PINNED_CLOCK + 700;
  await ui.press('n');
  await settleUntil(() => model.requests.length === asked + 1);
  expect(model.requests.length).toBe(asked + 1);
  ui.app.unmount();
});

test('a long reasoning opens where it is: its first row under the pinned question, its end under the scroll', async () => {
  const model = new ScriptedModel();
  const thought = Array.from({ length: 60 }, (_, i) => `thought ${i + 1}`).join('\n\n');
  model.script([{ thinking: thought, signature: 'sig' }, { text: 'Thought it through.' }]);
  const ui = await bootApp(model, 100, 24);
  await ui.press('F');
  await ui.type('think');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Thought it through.'));
  await settle(8);
  // The stretch first: the thought is one record inside it, and the record's body is
  // read in the conversation — inline, however tall.
  await click(ui, rowOf(ui, '+ 1 thought'));
  await click(ui, rowOf(ui, '▸ thought'));
  expect(pagerUp(ui)).toBe(false);
  const rows = ui.backend.lastFrame.split('\n');
  const pin = rows.findIndex((r) => r.includes('❯ think'));
  expect(pin).toBeGreaterThanOrEqual(0);
  // The record's first row under the pinned question, its body down under the scroll.
  expect(rows[pin + 1]).toContain('thought');
  expect(rows.slice(pin + 2).some((r) => r.includes('thought 1'))).toBe(true);
  expect(ui.backend.lastFrame).not.toContain('thought 60');
  for (let i = 0; i < 20 && !ui.backend.lastFrame.includes('thought 60'); i++) await ui.press('pagedown');
  expect(ui.backend.lastFrame).toContain('thought 60');
  ui.app.unmount();
});

// The conversation is held, not drawn, under the pager: what arrives while it is up is
// there when the pager closes, and the list is where it would have been had it been on
// screen — a long answer anchored at its first line if it was following, on the same
// rows if it was scrolled up. Twelve paragraphs outgrow the reading pane of a chat that
// fills the whole terminal, so the answer always has rows below the window wherever its
// first line is anchored.
const LATE = Array.from({ length: 12 }, (_, i) => `Late line ${i + 1}.`).join('\n\n');
test('a long answer arriving while the pager is up: Esc shows it anchored at its first line', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: LATE }]);
  const ui = await bootApp(model, 100, 24, undefined, { shell: { timeoutMs: 20000 } }, { toastMs: 200 });
  await ui.press('F');
  await startedJob(ui);
  await ui.type('go on');
  await ui.press('return');
  await settle(8);
  await openJobPager(ui);
  expect(pagerUp(ui)).toBe(true);
  model.release();
  await settle(20);
  expect(pagerUp(ui)).toBe(true);
  expect(ui.backend.lastFrame).not.toContain('Late line');
  await ui.press('escape');
  expect(pagerUp(ui)).toBe(false);
  // The answer's first line is the row under the pinned question; the rest is below.
  const lines = ui.backend.lastFrame.split('\n');
  const pin = lines.findIndex((l) => l.includes('❯ go on'));
  expect(pin).toBeGreaterThanOrEqual(0);
  expect(lines[pin + 1]).toContain('Late line 1.');
  expect(ui.backend.lastFrame).not.toContain('Late line 12.');
  await ui.press('pagedown');
  expect(ui.backend.lastFrame).toContain('Late line 12.');
  ui.app.unmount();
});

test('an answer arriving while the pager is up over a list scrolled up: Esc gives back the same rows', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'seq 1 300' } }],
    [{ text: 'Done counting.' }],
    [{ text: TAIL }],
    [{ hold: true }, { text: LATE }],
  );
  const ui = await bootApp(model, 100, 24, undefined, { shell: { timeoutMs: 20000 } }, { toastMs: 200 });
  await ui.press('F');
  await startedJob(ui);
  await ui.type('count');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Done counting.'));
  await ui.type('and remark on it');
  await ui.press('return');
  // As above: the long answer is drawn from its first row.
  await settleUntil(() => ui.backend.lastFrame.includes('Remark number 1.'));
  await ui.type('go on');
  await ui.press('return');
  await settle(8);
  for (let i = 0; i < 8 && !ui.backend.lastFrame.includes('+ 1 command'); i++) await ui.press('pageup');
  await click(ui, rowOf(ui, '+ 1 command'));
  for (let i = 0; i < 8 && !ui.backend.lastFrame.includes('seq 1 300 ·'); i++) await ui.press('pageup');
  const y = rowOf(ui, 'seq 1 300 ·');
  const lines = ui.backend.lastFrame.split('\n');
  const top = corner(ui.backend.lastFrame).row + 2;
  const shown = lines.slice(top, y + 1);
  await openJobPager(ui);
  expect(pagerUp(ui)).toBe(true);
  model.release();
  await settle(20);
  await ui.press('escape');
  expect(pagerUp(ui)).toBe(false);
  // The same rows, from the list's top down to the block's fold line.
  expect(rowOf(ui, 'seq 1 300 ·')).toBe(y);
  expect(ui.backend.lastFrame.split('\n').slice(top, y + 1)).toEqual(shown);
  expect(ui.backend.lastFrame).not.toContain('Late line 8.');
  // What arrived under the pager is new to the reader: the control says so.
  expect(ui.backend.lastFrame).toContain('↓ new');
  // The answer is there, under the rows in view.
  for (let i = 0; i < 20 && !ui.backend.lastFrame.includes('Late line 8.'); i++) await ui.press('pagedown');
  expect(ui.backend.lastFrame).toContain('Late line 8.');
  ui.app.unmount();
});

// Steps are the conversation's own flow — read beside what came before and after them —
// so a step is drawn in full where it is, however tall; no click ever moves one out of
// the conversation.
test('a step taller than the conversation is drawn in full where it is, and a click on it opens nothing', async () => {
  const STEP = ['Next: look at the whole tree first.', ...Array.from({ length: 30 }, (_, i) => `Step detail ${i + 1}.`)].join('\n\n');
  const model = new ScriptedModel();
  model.script([{ text: STEP }, { tool: 'datetime', args: {} }], [{ text: 'All looked at.' }]);
  const ui = await bootApp(model, 100, 24);
  await ui.press('F');
  await ui.type('look around');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('All looked at.'));
  await settle(8);
  // The step's last lines stand above the fold of its call, in the conversation.
  expect(ui.backend.lastFrame).toContain('Step detail 30.');
  expect(rowOf(ui, 'Step detail 30.')).toBeLessThan(rowOf(ui, '+ 1 tool'));
  // A click on it opens nothing: it is not a fold.
  await click(ui, rowOf(ui, 'Step detail 29.'));
  expect(pagerUp(ui)).toBe(false);
  expect(ui.backend.lastFrame).toContain('Step detail 29.');
  // Scrolled up, its first line is there too, token-less.
  for (let i = 0; i < 30 && !ui.backend.lastFrame.includes('look at the whole tree first.'); i++) await ui.press('pageup');
  expect(ui.backend.lastFrame).toContain('look at the whole tree first.');
  expect(ui.backend.lastFrame).not.toContain('Next:');
  ui.app.unmount();
});
