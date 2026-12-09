// The `:` command line, as a person uses it.
import { afterEach, expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle } from './helpers/scripted';
import { getDeep, loadConfig, resetSessionConfig } from '../config/load';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; resetSessionConfig(); });

const lastRow = (ui: { backend: { lastFrame: string } }) => ui.backend.lastFrame.split('\n').filter((r) => r.trim()).at(-1) ?? '';

test(':ask <text> opens the chat and sends the text', async () => {
  // A command is its FIRST WORD. Looking up the whole line instead would fail to
  // find any plugin command given an argument, and nothing would happen.
  const model = new ScriptedModel();
  model.script([{ text: 'hello there' }]);
  const ui = await bootApp(model, 100, 24);
  await ui.press(':');
  await ui.type('ask hi');
  await ui.press('return');
  await settle(20);
  expect(model.requests).toHaveLength(1);
  expect(model.requests[0]!.messages.at(-1)).toMatchObject({ role: 'user', content: 'hi' });
  expect(ui.backend.lastFrame).toContain('❯ hi');
  expect(ui.backend.lastFrame).toContain('hello there');
  ui.app.unmount();
});

test('a plugin command gets its argument, whatever the plugin', async () => {
  const got: string[] = [];
  const guests = (make: any) => [make('boards', {
    name: 'boards',
    commands: [{ name: 'open', run: (_ctx: unknown, arg: string) => { got.push(arg); }, usage: 'open <key>', minArgs: 1, maxArgs: -1, description: 'Open a card' }],
  })];
  const ui = await bootApp(new ScriptedModel(), 100, 24, guests);
  await ui.press(':');
  await ui.type('open ATLAS-12 now');
  await ui.press('return');
  expect(got).toEqual(['ATLAS-12 now']);
  ui.app.unmount();
});

test('an unknown command is answered, not swallowed', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 24);
  await ui.press(':');
  await ui.type('hepl');
  await ui.press('return');
  expect(lastRow(ui)).toContain('Unknown command: hepl');
  ui.app.unmount();
});

// A `:` command answers: a returned line is the person's answer (the register
// `Unknown command:` speaks in), a throw is answered `command failed: <name> — <why>`,
// and a command that acted is silent still. Silence after Enter reads as a hang.
const plainRow = (ui: { backend: { lastFrame: string } }) =>
  lastRow(ui).replace(/\u001b\[[0-9;]*m/g, '').trim();

// A guest plugin mapping command names to `run` bodies (its names become
// `test:<name>` in the registry — the name the failure string carries).
const runs = (bodies: Record<string, (ctx: unknown, arg: string) => unknown>) => (make: any) => [make('test', {
  name: 'test',
  commands: Object.entries(bodies).map(([name, run]) => ({ name, run, usage: name, minArgs: 0, maxArgs: 0, description: `Run ${name}` })),
})];

test('a : command that answers with a line is heard — the line, exactly as returned', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 24, runs({ note: () => 'an answer line' }));
  await ui.press(':');
  await ui.type('note');
  await ui.press('return');
  expect(plainRow(ui)).toBe('an answer line');
  ui.app.unmount();
});

test('a : command that throws is answered: command failed: <name> — <why>', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 24, runs({ nope: () => { throw new Error('no issue open'); } }));
  await ui.press(':');
  await ui.type('nope');
  await ui.press('return');
  expect(plainRow(ui)).toBe('command failed: test:nope — no issue open');
  ui.app.unmount();
});

test('a : command that acted is silent — the silence of success stays', async () => {
  let acted = 0;
  const ui = await bootApp(new ScriptedModel(), 100, 24, runs({ boom: () => { acted += 1; } }));
  await ui.press(':');
  await ui.type('boom');
  await ui.press('return');
  expect(acted).toBe(1);
  // No answer line: the bottom row is the footer's, not a toast.
  expect(lastRow(ui)).toContain(': commands');
  ui.app.unmount();
});

test('a promised answer is awaited — its line arrives when it settles', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 24, runs({ later: () => Promise.resolve('a later answer') }));
  await ui.press(':');
  await ui.type('later');
  await ui.press('return');
  await settle();
  expect(plainRow(ui)).toBe('a later answer');
  ui.app.unmount();
});

test('a promised answer that rejects is answered like a throw', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 24, runs({
    // The test holds its own handler on the promise (an unhandled rejection would
    // speak over the assertion); the dispatcher must still answer the rejection.
    later: () => { const p = Promise.reject(new Error('no issue open')); p.catch(() => {}); return p; },
  }));
  await ui.press(':');
  await ui.type('later');
  await ui.press('return');
  await settle(10);
  expect(plainRow(ui)).toBe('command failed: test:later — no issue open');
  ui.app.unmount();
});

test('completion is inline and the screen does not jump while typing', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 24);
  const rowsOf = () => ui.backend.lastFrame.split('\n');
  await ui.press(':');
  // The command line is the bottom row; the start screen has a `:  commands` row too.
  // (An empty line is just `:` — the frame's rows carry no trailing spaces.)
  const lineY = () => rowsOf().findLastIndex((r) => /^\s*:(\s|$)/.test(r));
  const y0 = lineY();
  const logoY0 = rowsOf().findIndex((r) => r.includes('╭──╮'));
  await ui.type('he');
  // With one candidate the panel opens its one row over the line — `help`, and what it
  // does — and the rest of `help` is ON the line, the caret on the `lp` under it.
  expect(rowsOf()[lineY()]).toContain(': help');
  expect(ui.backend.lastFrame).toMatch(/help +List the commands/);
  // The panel floats OVER the rows above the line — they keep their rows while it is
  // up, and the typed line keeps its own: the panel moves nothing.
  expect(lineY()).toBe(y0);
  expect(rowsOf().findIndex((r) => r.includes('╭──╮'))).toBe(logoY0);
  // Tab takes it: the line holds its only candidate now, and the panel goes.
  await ui.press('tab');
  expect(rowsOf()[lineY()]).toContain(': help');
  expect(ui.backend.lastFrame).not.toContain('List the commands');
  await ui.press('return');
  await settle();
  expect(ui.backend.lastFrame).toMatch(/help|commands/i);
  ui.app.unmount();
});

test('a multi-row panel moves nothing above the line either', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 24);
  const rowsOf = () => ui.backend.lastFrame.split('\n');
  await ui.press(':');
  const lineY = () => rowsOf().findLastIndex((r) => /^\s*:(\s|$)/.test(r));
  const y0 = lineY();
  const logoY0 = rowsOf().findIndex((r) => r.includes('╭──╮'));
  // `c` has four candidates: the rows over the line take the rows of nothing above it.
  await ui.type('c');
  expect(ui.backend.lastFrame).toMatch(/cache +Turn the cache/);
  expect(lineY()).toBe(y0);
  expect(rowsOf().findIndex((r) => r.includes('╭──╮'))).toBe(logoY0);
  // Narrowing and growing the panel moves nothing either — and when it goes, the
  // rows behind it are exactly where they were.
  await ui.type('ac');
  expect(ui.backend.lastFrame).toMatch(/cache +Turn the cache/);
  expect(rowsOf().findIndex((r) => r.includes('╭──╮'))).toBe(logoY0);
  await ui.press('backspace', 'backspace', 'backspace');
  expect(ui.backend.lastFrame).not.toContain('Turn the cache');
  expect(rowsOf().findIndex((r) => r.includes('╭──╮'))).toBe(logoY0);
  ui.app.unmount();
});

test('a caret mid-line edits mid-line', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 24);
  const line = () => lastRow(ui);
  await ui.press(':');
  await ui.type('config et');
  // Home, then seven steps right: `config et` is nine characters, so the caret rests
  // at index 7 — just before the `e` — and the `s` goes in there, opening `set`.
  await ui.press('home', 'right', 'right', 'right', 'right', 'right', 'right', 'right');
  await ui.type('s');
  expect(line()).toMatch(/^\s*: config set$/);
  // Backspace takes the `s` just inserted from the middle.
  await ui.press('backspace');
  expect(line()).toMatch(/^\s*: config et$/);
  // The start of the line is editable too.
  await ui.press('home', 'delete');
  expect(line()).toMatch(/^\s*: onfig et$/);
  ui.app.unmount();
});

test('a caret mid-line takes the completion list away', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 24);
  await ui.press(':');
  await ui.type('c');
  // `c` has four candidates: the list is over the line, each row with its detail.
  expect(ui.backend.lastFrame).toContain('Turn the cache on or off');
  await ui.press('home');
  // Mid-line the list is gone — its rows and its ⏎/Tab take belong to the line's last
  // word — and the typed `c` stays on the row, under the caret, with no rest after it.
  expect(ui.backend.lastFrame).not.toContain('Turn the cache on or off');
  expect(lastRow(ui)).toMatch(/^\s*: c(?: |$)/);
  ui.app.unmount();
});

// A value with a colon in it — a URL, a time, `host:port`, `repo:git_status` — reaches
// the command whole, typed or pasted; only the key that opens the line is special, and
// only while it is closed or empty.
const echoCommand = (got: string[]) => (make: any) => [make('boards', {
  name: 'boards',
  commands: [{ name: 'open', run: (_ctx: unknown, arg: string) => { got.push(arg); }, usage: 'open <key>', minArgs: 1, maxArgs: -1, description: 'Open a card' }],
})];

test('a colon typed into the open line is a character', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 24);
  await ui.press(':');
  await ui.type(`config set --session ui.verbs '["a:b"]'`);
  await ui.press('return');
  await settle();
  expect(getDeep(loadConfig(), 'ui.verbs')).toEqual(['a:b']);
  ui.app.unmount();
});

test('a pasted value keeps its colons, and a pasted line break does not run the line', async () => {
  const got: string[] = [];
  const ui = await bootApp(new ScriptedModel(), 100, 24, echoCommand(got));
  await ui.press(':');
  await ui.type('open ');
  ui.backend.paste('https://api.example.com/v1\n10:30');
  await settle();
  expect(got).toEqual([]);
  expect(lastRow(ui)).toContain('open https://api.example.com/v1 10:30');
  await ui.press('return');
  expect(got).toEqual(['https://api.example.com/v1 10:30']);
  ui.app.unmount();
});

test('`:` opens a closed line, and does nothing on an empty open one', async () => {
  const got: string[] = [];
  const ui = await bootApp(new ScriptedModel(), 100, 24, echoCommand(got));
  await ui.press(':');
  expect(lastRow(ui)).toMatch(/^\s*:$/);
  await ui.press(':');
  expect(lastRow(ui)).toMatch(/^\s*:$/);
  await ui.type('open repo:git_status');
  await ui.press('return');
  expect(got).toEqual(['repo:git_status']);
  ui.app.unmount();
});

// A plugin's screen fills its side with rows of its own and the panel lands on them: it
// must COVER them — the panel's rows read as what they read over a blank region, whole
// row for whole row, no glyph of the surface in them — and move nothing: the rows above
// keep their rows, and closing the panel brings the surface's rows back exactly. The
// panel's own rows are captured over a blank region first, where nothing is behind them.
test('the panel over a plugin screen covers its rows and moves nothing', async () => {
  const surface = (make: any) => [make('boards', {
    name: 'boards',
    keycaps: () => ['b board'],
    components: {
      view: ({ ui }: any) => function View() {
        return ui.h(ui.Box, { flexDirection: 'column', width: '100%' },
          // Eighteen rows: the surface fills its side to its bottom row, so the rows
          // the panel lands on are its own.
          ...Array.from({ length: 18 }, (_, i) => ui.h(ui.Text, { key: i }, `SURFACE row ${String(i).padStart(2, '0')}`)));
      },
    },
  })];
  const rowsOf = (ui: { backend: { lastFrame: string } }) => ui.backend.lastFrame.split('\n');
  const lineY = (rs: string[]) => rs.findLastIndex((r) => /^\s*:(\s|$)/.test(r));

  for (const typed of ['he', 'c']) {
    // The panel's rows over a blank region: the run of rows standing on the line's row.
    // 25 terminal rows leave the plugin's side 24 — the title bar's three, the surface's
    // eighteen, the command line's three — with the chat's collapsed strip taking the
    // twenty-fifth: the surface fills its side whole.
    const blank = await bootApp(new ScriptedModel(), 100, 25);
    await blank.press(':');
    await blank.type(typed);
    const empty = rowsOf(blank);
    let h = 0;
    while (h < 9 && empty[lineY(empty) - 1 - h]?.trim()) h++;
    const clean = empty.slice(lineY(empty) - h, lineY(empty));
    blank.app.unmount();

    const ui = await bootApp(new ScriptedModel(), 100, 25, surface);
    await ui.press(':');
    const before = rowsOf(ui);
    const line = lineY(before);
    const under = before.slice(line - h, line);
    const above = before.slice(0, line - h);
    // The covered rows are the surface's own — down to the bottom box's pad row just
    // above the line, where nothing draws. The rows above it carry the surface's glyphs.
    if (h > 1) expect(under.slice(0, -1).join('\n')).toContain('SURFACE');
    await ui.type(typed);
    const up = rowsOf(ui);
    // (1) the covered rows read as the panel's own rows — the surface's glyphs are gone
    // from them, whole row for whole row.
    expect(up.slice(lineY(up) - h, lineY(up))).toEqual(clean);
    expect(up.slice(lineY(up) - h, lineY(up)).join('\n')).not.toContain('SURFACE');
    // (2) every row above keeps its row.
    expect(up.slice(0, lineY(up) - h)).toEqual(above);
    // (3) closing the panel brings the surface's rows back exactly.
    await ui.press('escape');
    const back = rowsOf(ui);
    expect(back.slice(lineY(back) - h, lineY(back))).toEqual(under);
    expect(back.slice(0, lineY(back) - h)).toEqual(above);
    ui.app.unmount();
  }
});
