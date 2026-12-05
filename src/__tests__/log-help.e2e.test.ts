// The log and the help, as a person meets them.
import { afterEach, expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const footer = (ui: { backend: { lastFrame: string } }) => ui.backend.lastFrame.split('\n').filter((r) => r.trim()).at(-1) ?? '';

test('the footer says `L` opens the log — and stops saying it while the log is open', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 26);
  // The key opened the log and nothing on screen said so.
  expect(footer(ui)).toContain('L log');
  await ui.press('L');
  expect(ui.backend.lastFrame).toContain('╭─ Log');
  expect(footer(ui)).not.toContain('L log');
  // The key that opened it closes it too.
  await ui.press('L');
  expect(ui.backend.lastFrame).not.toContain('╭─ Log');
  await ui.press('L');
  await ui.press('escape');
  expect(ui.backend.lastFrame).not.toContain('╭─ Log');
  expect(footer(ui)).toContain('L log');
  ui.app.unmount();
});

test('what happened is in the log, with the time it happened', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'hello' }]);
  const ui = await bootApp(model, 100, 26);
  await ui.press(':');
  await ui.type('ask hi');
  await ui.press('return');
  await settle(16);
  await ui.press('escape', 'escape');
  await ui.press('L');
  expect(ui.backend.lastFrame).toMatch(/\d\d:\d\d:\d\d \[chat\]/);
  ui.app.unmount();
});

test('/log takes its own command out of the field when it shares the log', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'hello' }], [{ text: 'read the log' }]);
  const ui = await bootApp(model, 100, 26);
  await ui.press(':');
  await ui.type('ask hi');
  await ui.press('return');
  await settle(16);
  await ui.type('/log');
  await ui.press('return');
  await settle(4);
  const field = ui.backend.lastFrame.split('\n').filter((r) => r.includes('❯ ')).at(-1) ?? '';
  expect(field).not.toContain('/log');
  ui.app.unmount();
});

test(':help shows keys and commands, inside the screen, each command once', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 22);
  await ui.press(':');
  await ui.type('help');
  await ui.press('return');
  await settle();
  const frame = ui.backend.lastFrame;
  const rows = frame.split('\n');
  // Without a height cap it would be taller than the terminal, with its title cut off the top.
  expect(rows.some((r) => r.includes('╭─ Help'))).toBe(true);
  expect(frame).toContain('Keys — anywhere');
  expect(frame).toMatch(/F\s+talk to the assistant/);
  // The host's commands were listed twice, the second time as "undefined".
  expect(frame).not.toContain('undefined');
  // …and `view` / `back`, which did nothing, are gone from it.
  expect(frame).not.toMatch(/^\s*│\s+(view|back)\b/m);
  // PgDn reaches what is below the frame — however far down the list keeps it: the
  // keys the plugin binds grow the list before the commands.
  expect(frame).not.toContain('keycaps [on|off]');
  for (let pages = 0; pages < 20 && !ui.backend.lastFrame.includes('keycaps [on|off]'); pages++) await ui.press('pagedown');
  expect(ui.backend.lastFrame).toContain('keycaps [on|off]');
  await ui.press('escape');
  expect(ui.backend.lastFrame).not.toContain('╭─ Help');
  ui.app.unmount();
});

// ─── The help's key lists are the live layer ──────────────────────────────────
// The rows under the key headings come from the plugins' `keycaps` answers at the
// moment the help opens — the strings the footer composes. Only keys that act on the
// screen beneath appear; the footnote says the list is scoped.

// The help's own rows: the frame sits centered over the dimmed screen beneath, so
// every line is cut to the frame's columns first — outside them is the screen behind.
const helpRows = (frame: string, width: number): string[] => {
  const lines = frame.split('\n');
  const title = lines.find((l) => l.includes('╭─ Help')) ?? '';
  const left = title.indexOf('╭─ Help');
  const boxW = Math.min(84, width - 8);
  return lines
    .map((l) => l.slice(left, left + boxW).replace(/[│║┃]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((r) => r);
};
const between = (rows: string[], from: string, stops: string[]): string[] => {
  const at = rows.findIndex((r) => r.includes(from));
  const out: string[] = [];
  if (at < 0) return out;
  for (let i = at + 1; i < rows.length && !stops.some((s) => rows[i]!.includes(s)); i++) out.push(rows[i]!);
  return out;
};
const pluginRows = (rows: string[]): string[] => between(rows, "on a plugin's own screen", ['more keys appear', 'Commands —']);

// A guest with its own screen and the shared vocabulary: `B` opens its screen, and
// its `keycaps` answers whatever the screen says acts there.
const boardsGuest = (state: { open: boolean }, hints: string[]) => (make: any) => [make('boards', {
  name: 'boards',
  keys: { boardPicker: 'B', tags: 't', open: 'enter', prev: 'up', next: 'down', openBrowser: 'b' },
  entry: ['boardPicker'],
  keycaps: () => (state.open ? hints : []),
  components: {
    furniture: (api: any) => function Furniture() {
      api.host.useInputHandler({
        mode: 'consume',
        priority: () => 10,
        handler: (key: { name: string }) => { if (key.name === 'B') { state.open = !state.open; api.host.notify(); return true; } return false; },
      });
      return null;
    },
    view: (api: any) => function View() { return api.ui.h(api.ui.Text, null, 'BOARD'); },
  },
})];

const openHelp = async (ui: { press: (k: string) => Promise<void>; type: (t: string) => Promise<void> }) => {
  await ui.press(':');
  await ui.type('help');
  await ui.press('return');
  await settle();
};

test("the help lists the keys that act on the screen beneath — the plugins' answers", async () => {
  const width = 120;
  const ui = await bootApp(new ScriptedModel(), width, 50, boardsGuest({ open: false }, ['B board', 't tags']));
  // On the start screen the plugin answers nothing: neither of its keys is listed
  // (the host doors stay), and the footnote says the list is scoped.
  await openHelp(ui);
  let rows = helpRows(ui.backend.lastFrame, width);
  // Not just the plugin's list — nothing in the key rows mentions them.
  const homeKeys = between(rows, 'Keys — anywhere', ['Commands —']).join('\n');
  expect(homeKeys).not.toMatch(/\bB\s+board/);
  expect(homeKeys).not.toMatch(/\bt\s+tags/);
  expect(homeKeys).toMatch(/F\s+talk to the assistant/);
  expect(rows.join('\n')).toContain('more keys appear on their own screens · these are the screen beneath');
  await ui.press('escape');

  // On its own screen its answers are the rows — exactly them.
  await ui.press('B');
  await openHelp(ui);
  rows = helpRows(ui.backend.lastFrame, width);
  expect(pluginRows(rows)).toEqual(['B board', 't tags']);
  expect(rows.join('\n')).toContain('more keys appear on their own screens · these are the screen beneath');
  await ui.press('escape');
  ui.app.unmount();
});

test('stub keys leave the pile — a screen names its own, or they are not advertised', async () => {
  const width = 120;
  const ui = await bootApp(new ScriptedModel(), width, 50, boardsGuest({ open: false }, ['⏎ open']));
  // The guest binds prev/next/open/openBrowser, yet on the start screen none of them
  // acts: bound is not advertised.
  await openHelp(ui);
  let rows = helpRows(ui.backend.lastFrame, width);
  const listed = between(rows, 'Keys — anywhere', ['Commands —']).join('\n');
  expect(listed).not.toContain('previous');
  expect(listed).not.toContain('open in the browser');
  expect(listed).not.toMatch(/⏎\s+open/);
  await ui.press('escape');

  // A screen that names `open` — like a board's `⏎ open` — brings it in through its
  // own answer.
  await ui.press('B');
  await openHelp(ui);
  rows = helpRows(ui.backend.lastFrame, width);
  expect(pluginRows(rows)).toEqual(['⏎ open']);
  await ui.press('escape');
  ui.app.unmount();
});

test('a plugin that answers nothing contributes no rows and no empty header', async () => {
  const width = 120;
  const ui = await bootApp(new ScriptedModel(), width, 50, boardsGuest({ open: false }, []));
  await openHelp(ui);
  const rows = helpRows(ui.backend.lastFrame, width);
  expect(rows.join('\n')).not.toContain("Keys — on a plugin's own screen");
  expect(pluginRows(rows)).toEqual([]);
  await ui.press('escape');
  ui.app.unmount();
});
