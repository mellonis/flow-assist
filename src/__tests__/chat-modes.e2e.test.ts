// Where the chat is (src/runtime/panel-layout.ts). `panel`, the default, docks it beside
// the plugin's screen, which is laid out in what remains; Ctrl+] moves the keyboard
// between the two, taken by the host before any plugin; the collapse key (Ctrl+\) and
// Esc Esc fold the panel away, its turn's status going to the plugin's bottom row.
// `/mode window` is the window over the screen, `/mode full` the whole terminal, and an
// old `fullscreen: true` reads as full.
import { afterEach, expect, test } from 'bun:test';
import { TestBackend } from '@flowtty/core/testing';
import { ScriptedModel, bootApp, settle, settleUntil } from './helpers/scripted';
import { chatRows, chatWrapWidth, type RowOpts } from '../views/modals';
import { cellWidth } from '../cells';
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir, loadConfig } from '../config/load';
import { chatModeOf } from '../runtime/panel-layout';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

type UI = Awaited<ReturnType<typeof bootApp>>;
const CTRL_RIGHT_BRACKET = { name: ']', ctrl: true }; // Ctrl+], as the decoder names it
const COLLAPSE = { name: '\\', ctrl: true };
const press = async (ui: UI, key: { name: string; ctrl?: boolean }) => { ui.backend.press(key); await settle(); };
const rows = (ui: UI) => ui.backend.lastFrame.split('\n');
// The chat's frame: its top row, its left edge and its width.
const chatFrame = (ui: UI) => {
  const r = rows(ui);
  const top = r.findIndex((l) => l.includes('╭─ ƒ Flow Assist'));
  const bottom = r.findLastIndex((l) => /╰─+╯\s*$/.test(l));
  return { top, bottom, left: top >= 0 ? r[top]!.indexOf('╭─ ƒ') : -1, width: top >= 0 ? r[top]!.trimEnd().length - r[top]!.indexOf('╭─ ƒ') : 0 };
};
const command = async (ui: UI, text: string) => {
  await ui.type(text);
  await ui.press('return');
  await settle();
};
// The chat's rows as one line: a note that wraps across rows is one sentence to a test.
const chatText = (ui: UI) => rows(ui)
  .map((l) => (l.match(/│([^│]*)│\s*$/) ? RegExp.$1! : l).trim())
  .filter(Boolean).join(' ');

// A guest with a screen: it says how big the room it was given is, and its runtime is
// kept for what the test reads through it (the chat's messages, the theme). `take`
// lists the keys it consumes; `all` consumes every key, at the priority given. `on`
// decides whether its context is up — a surface is mounted only while the plugin says
// it is, so a test can bring the screen up and take it away mid-turn.
function guest(opts: { take?: string[]; all?: boolean; priority?: number; list?: boolean; on?: () => boolean } = {}) {
  const seen: string[] = [];
  const size = { width: 0, height: 0 };
  // How many times the surface was drawn.
  const drawn = { count: 0 };
  let host: any = null;
  const make = (mk: any) => [mk('boards', {
    name: 'boards',
    keycaps: () => (opts.on?.() === false ? [] : ['c card']),
    components: {
      keys: (api: any) => function Keys() {
        host = api.host;
        api.host.useInputHandler({ mode: 'consume', priority: () => opts.priority ?? 50, handler: (key: { name: string }) => {
          if (key.name.startsWith('mouse') || key.name.startsWith('wheel')) return false;
          if (opts.all || opts.take?.includes(key.name)) { seen.push(key.name); return true; }
          return false;
        } });
        return null;
      },
      view: (api: any) => function View() {
        const s = api.host.useSurfaceSize();
        size.width = s.width; size.height = s.height;
        drawn.count += 1;
        // `list`: a flowtty picker under the title, which takes a click on its own box.
        if (opts.list) {
          return api.ui.h(api.ui.Box, { flexDirection: 'column' },
            api.ui.h(api.ui.Text, null, 'BOARD-SURFACE'),
            api.ui.h(api.ui.ListSelect, { items: [{ label: 'Alpha', value: 'a' }, { label: 'Bravo', value: 'b' }], onChange: () => {}, isFocused: false }));
        }
        return api.ui.h(api.ui.Text, null, 'BOARD-SURFACE');
      },
    },
  })];
  return { make, seen, size, drawn, host: () => host };
}

test('a fresh config docks the chat on the right of a wide terminal, and the board is given the rest', async () => {
  const g = guest();
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: null });
  expect(g.size).toEqual({ width: 160, height: 34 });
  await ui.press('F');
  const f = chatFrame(ui);
  // The panel: the whole height, 35% of the width, at the right edge.
  expect(f).toEqual({ top: 0, bottom: 39, left: 104, width: 56 });
  // Both are drawn: the board's surface, narrower now, and its title bar and footer.
  expect(g.size).toEqual({ width: 104, height: 34 });
  const r = rows(ui);
  expect(r.findIndex((l) => l.includes('BOARD-SURFACE'))).toBeGreaterThan(0);
  expect(r.find((l) => l.includes('BOARD-SURFACE'))!.indexOf('BOARD-SURFACE')).toBeLessThan(104);
  expect(r[1]).toContain('flow-assist');
  expect(r.find((l) => l.includes(': commands'))!.indexOf(': commands')).toBeLessThan(104);
  ui.app.unmount();
});

test('below 120 columns the panel is at the bottom', async () => {
  const g = guest();
  const ui = await bootApp(new ScriptedModel(), 100, 40, g.make as never, {}, { chatMode: null });
  await ui.press('F');
  expect(chatFrame(ui)).toEqual({ top: 24, bottom: 39, left: 0, width: 100 });
  expect(g.size).toEqual({ width: 100, height: 18 });
  // The board's footer is its own, above the panel.
  expect(rows(ui).findIndex((l) => l.includes(': commands'))).toBeLessThan(24);
  ui.app.unmount();
});

test('Ctrl+] moves the keyboard between the chat and the plugin, and the side that has it is marked', async () => {
  // The plugin takes EVERY key: only a key the host claims first can get past it.
  const g = guest({ all: true });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  expect(g.seen).toEqual(['F']); // the plugin had it; the chat stayed collapsed
  expect(chatFrame(ui).top).toBe(-1);
  // Ctrl+] brings the collapsed panel with the keyboard.
  await press(ui, CTRL_RIGHT_BRACKET);
  expect(chatFrame(ui).left).toBe(104);
  await ui.type('a');
  expect(ui.backend.lastFrame).toContain('❯ a');
  expect(g.seen).toEqual(['F']);
  const accent = g.host().config.theme.chat.accent;
  const corner = () => ui.backend.lastBuffer!.get(104, 0).style.fg;
  const title = () => ui.backend.lastBuffer!.get(1, 1).style.fg;
  expect(corner()).toBe(accent);
  expect(title()).not.toBe(accent);
  // To the plugin: its key reaches it, the field keeps what it had, the mark moves.
  await press(ui, CTRL_RIGHT_BRACKET);
  await ui.type('b');
  expect(g.seen).toEqual(['F', 'b']);
  expect(ui.backend.lastFrame).toContain('❯ a');
  expect(ui.backend.lastFrame).not.toContain('❯ ab');
  expect(corner()).not.toBe(accent);
  expect(title()).toBe(accent);
  // The footer says how to get back.
  expect(rows(ui).find((l) => l.includes(': commands'))).toContain('^] chat');
  // And back.
  await press(ui, CTRL_RIGHT_BRACKET);
  await ui.type('c');
  expect(ui.backend.lastFrame).toContain('❯ ac');
  expect(g.seen).toEqual(['F', 'b']);
  ui.app.unmount();
});

test('a plugin modal that takes every key cannot keep the chat away either', async () => {
  const g = guest({ all: true, priority: 100 });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await press(ui, CTRL_RIGHT_BRACKET);
  expect(chatFrame(ui).left).toBe(104);
  expect(g.host().store.chat.focus).toBe('chat');
  await press(ui, CTRL_RIGHT_BRACKET);
  expect(g.host().store.chat.focus).toBe('plugin');
  expect(g.seen).toEqual([]);
  ui.app.unmount();
});

test('the chat goes on streaming while the plugin has the keyboard', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Half' }, { hold: true }, { text: ' and the rest.' }]);
  const g = guest({ take: ['z'] });
  const ui = await bootApp(model, 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await press(ui, CTRL_RIGHT_BRACKET);
  await settleUntil(() => ui.backend.lastFrame.includes('Half'));
  const before = ui.backend.lastFrame;
  expect(before).toContain('Half');
  expect(before).not.toContain('and the rest.');
  await ui.press('z');
  expect(g.seen).toEqual(['z']);
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Half and the rest.'));
  const after = rows(ui);
  const at = after.findIndex((l) => l.includes('Half and the rest.'));
  expect(at).toBeGreaterThan(0);
  expect(after[at]!.indexOf('Half')).toBeGreaterThan(104); // in the panel
  expect(g.host().store.chat.focus).toBe('plugin');
  ui.app.unmount();
});

test('collapsed on the right, the turn\'s status is on the plugin\'s bottom row; the same key brings the panel back', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'Done.' }]);
  const g = guest();
  const ui = await bootApp(model, 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  // The row is shared: the plugin's keys on the left, the chat's frame beside them now
  // that its status row hugs the border. The plugin's own segment is what the assertion
  // is about — the turn's status must not ride on the plugin's keys.
  const footer = () => (rows(ui).find((l) => l.includes(': commands')) ?? '').split('│')[0] ?? '';
  expect(footer()).not.toContain('…');
  await press(ui, COLLAPSE);
  expect(chatFrame(ui).top).toBe(-1);
  expect(g.size.width).toBe(160);
  // The spinner, the seconds, the word, and the key that brings it back.
  expect(footer()).toMatch(/^ [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] (?:<1s|\d+s) · \S+… · \^\] chat · : commands/);
  await press(ui, COLLAPSE);
  expect(chatFrame(ui).left).toBe(104);
  expect(footer()).not.toContain('…');
  // The status line is the chat's own again.
  expect(ui.backend.lastFrame).toMatch(/(?:<1s|\d+s) · \S+… · Esc stops/);
  model.release();
  await settle(20);
  ui.app.unmount();
});

test('collapsed at the bottom, the panel is one status row', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'Done.' }]);
  const g = guest();
  const ui = await bootApp(model, 100, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await press(ui, COLLAPSE);
  const r = rows(ui);
  expect(chatFrame(ui).top).toBe(-1);
  expect(r[39]).toMatch(/^ ƒ Flow Assist · [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] (?:<1s|\d+s) · \S+… · \^\] chat/);
  expect(g.size.height).toBe(33);
  model.release();
  await settle(20);
  // Idle, it says how to bring the chat back.
  expect(rows(ui)[39]).toMatch(/^ ƒ Flow Assist · \^\] chat\s*$/);
  await press(ui, COLLAPSE);
  expect(chatFrame(ui).top).toBe(24);
  expect(ui.backend.lastFrame).toContain('Done.');
  ui.app.unmount();
});

test('Esc Esc collapses the panel and gives the plugin the keyboard', async () => {
  const g = guest({ take: ['z'] });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  expect(ui.backend.lastFrame).toContain('Esc Esc collapse');
  await ui.press('escape');
  expect(ui.backend.lastFrame).toContain('Esc again to collapse');
  await ui.press('escape');
  expect(chatFrame(ui).top).toBe(-1);
  await ui.press('z');
  expect(g.seen).toEqual(['z']);
  // F opens it again, with the keyboard.
  await ui.press('F');
  expect(chatFrame(ui).left).toBe(104);
  expect(g.host().store.chat.focus).toBe('chat');
  ui.app.unmount();
});

// Esc's idle ladder is the field's first: in `‼` it steps back to `!`, then to the
// plain prompt, and only then do two more collapse the panel.
test('in a docked chat Esc steps the bang level down first, and only then does Esc Esc collapse', async () => {
  const g = guest({ take: ['z'] });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  await ui.type('!');
  await ui.type('!');
  expect(ui.backend.lastFrame).toContain('‼');
  await ui.press('escape'); // 2 → 1
  expect(ui.backend.lastFrame).not.toContain('‼');
  expect(ui.backend.lastFrame).toContain('! again gets the terminal');
  expect(ui.backend.lastFrame).not.toContain('Esc again to collapse');
  await ui.press('escape'); // 1 → 0
  expect(ui.backend.lastFrame).toContain('Esc Esc collapse');
  expect(ui.backend.lastFrame).not.toContain('Esc again to collapse');
  expect(chatFrame(ui).left).toBe(104);
  await ui.press('escape'); // arms
  expect(ui.backend.lastFrame).toContain('Esc again to collapse');
  await ui.press('escape'); // collapses
  expect(chatFrame(ui).top).toBe(-1);
  await ui.press('z');
  expect(g.seen).toEqual(['z']);
  ui.app.unmount();
});

test('the chat frame is in the accent both as the whole terminal and as a window over the screen', async () => {
  const g = guest();
  const ui = await bootApp(new ScriptedModel(), 80, 24, g.make as never, {}, { chatMode: 'full' });
  await ui.press('F');
  const theme = g.host().config.theme.chat;
  const corner = (x: number, y: number) => ui.backend.lastBuffer!.get(x, y).style.fg;
  const full = chatFrame(ui);
  expect(full).toEqual({ top: 0, bottom: 23, left: 0, width: 80 });
  expect(corner(full.left, full.top)).toBe(theme.accent);
  await command(ui, '/mode window');
  const window = chatFrame(ui);
  expect(window.top).toBeGreaterThan(0);
  expect(corner(window.left, window.top)).toBe(theme.accent);
  ui.app.unmount();
});

test('/mode window gives the window, /mode full the whole terminal — and a turn in flight goes on through both', async () => {
  const W = 80;
  const H = 24;
  const model = new ScriptedModel();
  model.script([{ text: 'Started' }, { hold: true }, { text: ' and finished.' }]);
  const ui = await bootApp(model, W, H, undefined, {}, { chatMode: null });
  await ui.press('F');
  // 80 columns: the panel is at the bottom.
  expect(chatFrame(ui)).toEqual({ top: 12, bottom: 23, left: 0, width: W });
  await ui.type('go');
  await ui.press('return');
  await command(ui, '/mode window');
  const windowed = chatFrame(ui);
  expect(windowed.top).toBeGreaterThan(0);
  expect(windowed.left).toBeGreaterThan(0);
  await settleUntil(() => ui.backend.lastFrame.includes('Started'));
  expect(ui.backend.lastFrame).toContain('Started');
  await command(ui, '/mode full');
  expect(chatFrame(ui)).toEqual({ top: 0, bottom: H - 1, left: 0, width: W });
  expect(ui.backend.lastFrame).not.toContain(': commands');
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Started and finished.'));
  // The turn was never cut: the chat was not mounted anew with the move.
  expect(ui.backend.lastFrame).toContain('Started and finished.');
  await command(ui, '/mode panel');
  expect(chatFrame(ui)).toEqual({ top: 12, bottom: 23, left: 0, width: W });
  await command(ui, '/mode sideways');
  expect(ui.backend.lastFrame).toContain('/mode takes panel, window, full');
  ui.app.unmount();
});

test('a full chat gives way to a plugin\'s screen and takes the terminal back when the screen goes', async () => {
  let up = true;
  const g = guest({ on: () => up });
  const model = new ScriptedModel();
  model.script([{ text: 'Started' }, { hold: true }, { text: ' and finished.' }]);
  const ui = await bootApp(model, 160, 40, g.make as never, {}, { chatMode: 'full' });
  await ui.press('F');
  // The chat never covers what is on screen: while the board is up the terminal divides
  // — the board keeps its side, the chat its panel — whatever the mode says.
  expect(chatFrame(ui)).toEqual({ top: 0, bottom: 39, left: 104, width: 56 });
  expect(ui.backend.lastFrame).toContain('BOARD-SURFACE');
  await ui.type('go');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Started'));
  // The screen is gone — the chat takes the terminal back, and the turn goes on through
  // the move: the App's slots never change with the layout.
  up = false;
  g.host().notify();
  await settle();
  expect(chatFrame(ui)).toEqual({ top: 0, bottom: 39, left: 0, width: 160 });
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Started and finished.'));
  expect(ui.backend.lastFrame).toContain('Started and finished.');
  ui.app.unmount();
});

test('a question that does not fit the panel takes the terminal until it is answered', async () => {
  const model = new ScriptedModel();
  model.script([
    { tool: 'todo', args: { action: 'set', todos: [{ text: 'one', source: '<no source>' }, { text: 'two', source: '<no source>' }, { text: 'three', source: '<no source>' }] } },
    { tool: 'ask_user', args: { questions: [{ question: 'Which port?', header: 'Port', options: [{ label: '8080' }, { label: '9090' }] }] } },
  ]);
  const ui = await bootApp(model, 100, 20, undefined, {}, { chatMode: 'panel' });
  await ui.press('F');
  // Docked at the bottom, the chat keeps its 12 rows and the plugin its 8.
  expect(chatFrame(ui)).toEqual({ top: 8, bottom: 19, left: 0, width: 100 });
  await ui.type('go');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Port — Which port?'));
  // The block is drawn whole — hint row and all — and grown to it the panel would leave
  // the plugin 6 rows, one short of its least: the chat has the terminal until the
  // question is answered.
  expect(chatFrame(ui)).toEqual({ top: 0, bottom: 19, left: 0, width: 100 });
  expect(ui.backend.lastFrame).toContain('Esc dismiss');
  await ui.press('down');
  await ui.press('return');
  await settleUntil(() => model.requests.length >= 2, 50, 'the next request');
  await settle(10);
  const answered = (model.requests[1]?.messages ?? []).filter((m: { role: string }) => m.role === 'tool').map((m: { content?: string }) => String(m.content ?? '')).join('\n');
  expect(answered).toContain('Which port? → 9090');
  // Answered, the panel is the panel again — at its own 12 rows.
  expect(chatFrame(ui)).toEqual({ top: 8, bottom: 19, left: 0, width: 100 });
  ui.app.unmount();
});

// How many `Help` modals a frame carries: the title a modal draws is one `╭─ Help`,
// wherever on screen it is centered.
const helpModals = (ui: UI) => (ui.backend.lastFrame.match(/╭─ Help/g) ?? []).length;

// `:help` is ONE modal in every chat mode (the help is a single window, whatever the
// chat does with it). Docked (`panel`) the chat holds only its panel and the host's own
// modal is fully visible beside it — the chat's copy of the render over its panel must
// not be drawn there. In `window` and `full` the chat covers the screen and the one
// modal a person sees is that copy over the chat, the host's underneath it still.
test('`:help` with a docked chat is one Help modal, in panel and — moved over the screen — in window and full', async () => {
  const g = guest({ take: ['z'] });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  // The plugin's side takes the keys: `:` opens the host's command line from there.
  await press(ui, CTRL_RIGHT_BRACKET);
  await ui.press(':');
  await ui.type('help');
  await ui.press('return');
  await settle();
  // Panel: ONE. Two today — the host's modal beside the chat, and a second, narrower
  // copy of it over the chat's panel.
  expect(helpModals(ui)).toBe(1);
  // The modal carries into the other modes over the chat: Ctrl+] gives the chat the
  // keys (its handler outranks the modal's catch-all) and `/mode` moves it, the help
  // staying up. In both the ONE modal is the chat's copy over the chat — were it not
  // drawn, the host's would sit hidden under the chat and the count would be 0.
  await press(ui, CTRL_RIGHT_BRACKET);
  await command(ui, '/mode window');
  expect(helpModals(ui)).toBe(1);
  await command(ui, '/mode full');
  expect(helpModals(ui)).toBe(1);
  ui.app.unmount();
});

test('Esc closes the one Help modal and gives the keyboard back to where it was', async () => {
  const g = guest({ take: ['z'] });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  await press(ui, CTRL_RIGHT_BRACKET);
  await ui.press(':');
  await ui.type('help');
  await ui.press('return');
  await settle();
  expect(helpModals(ui)).toBe(1);
  await ui.press('escape');
  await settle();
  expect(helpModals(ui)).toBe(0);
  // Where the keys were before the modal: the plugin's side still hears them.
  await ui.press('z');
  expect(g.seen).toEqual(['z']);
  ui.app.unmount();
});

// The same promise with the CHAT as the key holder: the chat's focus never eats a host
// modal's keys. The modal's own keys — its closing keys and the ones its hint row
// advertises — reach it first whatever the chat focus, and what is none of them goes on
// into the field, so the typing and the reading survive together.
test('a host modal keeps its own keys while the chat holds the keyboard: Esc closes the help, typing goes on', async () => {
  const g = guest({ take: ['z'] });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  await press(ui, CTRL_RIGHT_BRACKET);
  await ui.press(':');
  await ui.type('help');
  await ui.press('return');
  await settle();
  expect(helpModals(ui)).toBe(1);
  // The chat takes the keys with the help still up (Ctrl+]) — the state the flake
  // family lives in. Esc is the help's, wherever the keyboard is.
  await press(ui, CTRL_RIGHT_BRACKET);
  await ui.press('escape');
  await settle();
  expect(helpModals(ui)).toBe(0);
  // The keyboard is with its holder after the close: the next character types into the
  // field, and the plugin hears none of it.
  await ui.type('z');
  await settle();
  expect(ui.backend.lastFrame).toContain('❯ z');
  expect(g.seen).toEqual([]);
  ui.app.unmount();
});

test('a click outside a window closes it and gives the keyboard to the plugin; a press inside keeps the chat', async () => {
  const g = guest({ take: ['z'] });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'window' });
  await ui.press('F');
  const f = chatFrame(ui);
  expect(f.top).toBeGreaterThanOrEqual(0);
  expect(g.host().store.chat.focus).toBe('chat');
  // A press outside the window's frame: the plugin's screen is drawn behind it.
  ui.backend.mouse('down', 1, 39);
  ui.backend.mouse('up', 1, 39);
  await settle();
  expect(chatFrame(ui).top).toBe(-1);
  expect(g.host().store.chat.focus).toBe('plugin');
  await ui.press('z');
  expect(g.seen).toEqual(['z']);
  // Brought back, a press inside is the chat's; the next key is the field's.
  await ui.press('F');
  const back = chatFrame(ui);
  expect(back.top).toBeGreaterThanOrEqual(0);
  ui.backend.mouse('down', back.left + 2, back.top + 2);
  ui.backend.mouse('up', back.left + 2, back.top + 2);
  await settle();
  expect(g.host().store.chat.focus).toBe('chat');
  await ui.press('z');
  expect(g.seen).toEqual(['z']);
  expect(ui.backend.lastFrame).toContain('❯ z');
  ui.app.unmount();
});

// The keyboard follows the pointer's last press over everything on screen: with the
// log open over the plugin's side, a press in the chat is the chat's — the next key
// types into the field, and the log reads on.
test('the log open takes nothing from a chat the pointer chose: the key types', async () => {
  const g = guest({ take: ['z'] });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  // The keys to the plugin — `L` opens the log where the chat has no keyboard.
  await press(ui, CTRL_RIGHT_BRACKET);
  await ui.press('L');
  expect(ui.backend.lastFrame).toMatch(/╭─ Log/);
  // A press in the chat: the keyboard follows it, the log stays where it is.
  const f = chatFrame(ui);
  ui.backend.mouse('down', f.left + 2, f.top + 2);
  ui.backend.mouse('up', f.left + 2, f.top + 2);
  await settle();
  expect(g.host().store.chat.focus).toBe('chat');
  await ui.press('z');
  expect(ui.backend.lastFrame).toContain('❯ z');
  expect(ui.backend.lastFrame).toMatch(/╭─ Log/);
  ui.app.unmount();
});

// A LETTER is the typing's over a host modal: `L` and `q` are the log's close keys at
// ITS door, and plain text at a focused field — the designed coexistence ("`L` types
// into the field while the log reads on beside it") written as a pin. Esc is the one
// key the modal keeps over the typing: it closes the log and leaves the sentence be.
test('letters type into a focused chat while the log reads on — `L` and `q` never close it over the typing', async () => {
  const g = guest({ take: ['z'] });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  // The log's own door: the keys to the plugin, where `L` opens (and would close) it.
  await press(ui, CTRL_RIGHT_BRACKET);
  await ui.press('L');
  expect(ui.backend.lastFrame).toMatch(/╭─ Log/);
  // The chat takes the keys and the log reads on beside it.
  await press(ui, CTRL_RIGHT_BRACKET);
  await ui.type('Lq');
  await settle();
  expect(ui.backend.lastFrame).toContain('❯ Lq');
  expect(ui.backend.lastFrame).toMatch(/╭─ Log/);
  // Esc closes the log over the typing and the keyboard stays with its holder: the
  // sentence the letters joined is still there, untouched.
  await ui.press('escape');
  await settle();
  expect(ui.backend.lastFrame).not.toMatch(/╭─ Log/);
  expect(ui.backend.lastFrame).toContain('❯ Lq');
  ui.app.unmount();
});

// `/mode <word>` moves the chat now and saves the word as `config set` would — to
// config.local.json — so the next start opens in it. A typo and the bare command save nothing.
const savedMode = (): unknown => {
  const file = path.join(hostStateDir(), 'config.local.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).plugins?.assistant?.mode : undefined;
};

test('/mode window saves plugins.assistant.mode, and a new start reads it back', async () => {
  const ui = await bootApp(new ScriptedModel(), 80, 24, undefined, {}, { chatMode: null });
  await ui.press('F');
  await command(ui, '/mode panel');
  expect(savedMode()).toBe('panel');
  await command(ui, '/mode window');
  expect(savedMode()).toBe('window');
  // The round trip: a host that starts after it loads the saved layer.
  expect(chatModeOf((loadConfig().plugins as { assistant?: Record<string, unknown> } | undefined)?.assistant)).toBe('window');
  await command(ui, '/mode full');
  expect(savedMode()).toBe('full');
  ui.app.unmount();
});

test('a /mode typo and a bare /mode save nothing', async () => {
  const ui = await bootApp(new ScriptedModel(), 80, 24, undefined, {}, { chatMode: null });
  await ui.press('F');
  await command(ui, '/mode panel');
  expect(savedMode()).toBe('panel');
  await command(ui, '/mode windw');
  expect(ui.backend.lastFrame).toContain('/mode takes panel, full');
  await command(ui, '/mode');
  expect(savedMode()).toBe('panel');
  ui.app.unmount();
});

test('an old fullscreen: true reads as the whole terminal — over a guest\'s screen too', async () => {
  const g = guest();
  const ui = await bootApp(new ScriptedModel(), 80, 24, g.make as never, { plugins: { assistant: { fullscreen: true } } });
  expect(ui.backend.lastFrame).toContain('BOARD-SURFACE');
  await ui.press('F');
  expect(chatFrame(ui)).toEqual({ top: 0, bottom: 23, left: 0, width: 80 });
  ui.app.unmount();
});

test('/fullscreen is gone: /mode says where the chat is', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 28);
  await ui.press('F');
  await command(ui, '/fullscreen');
  expect(ui.backend.lastFrame).toContain('unknown command /fullscreen');
  ui.app.unmount();
});

test('a click on a fold in the right panel opens it, whichever side has the keyboard', async () => {
  const g = guest();
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  await ui.type('!');
  await ui.type('echo panel-click');
  await ui.press('return');
  await settleUntil(() => /echo panel-click · ✓/.test(ui.backend.lastFrame), 200, 'the command\'s record');
  const r = rows(ui);
  const y = r.findIndex((l) => /echo panel-click · ✓/.test(l));
  expect(y).toBeGreaterThan(0);
  expect(ui.backend.lastFrame).not.toContain('│ panel-click');
  // The keyboard to the plugin first: a click in the panel still reaches the chat.
  await press(ui, CTRL_RIGHT_BRACKET);
  expect(g.host().store.chat.focus).toBe('plugin');
  const x = r[y]!.indexOf('echo panel-click');
  ui.backend.mouse('down', x, y);
  ui.backend.mouse('up', x, y);
  await settle();
  expect(ui.backend.lastFrame).toContain('panel-click');
  expect(rows(ui).filter((l) => l.includes('panel-click')).length).toBeGreaterThan(1);
  // The press put the keyboard where it landed.
  expect(g.host().store.chat.focus).toBe('chat');
  // A press on the board's side gives it back.
  ui.backend.mouse('down', 10, 10);
  ui.backend.mouse('up', 10, 10);
  await settle();
  expect(g.host().store.chat.focus).toBe('plugin');
  ui.app.unmount();
});

test('with the plugin focused, a wheel key with a count scrolls the docked conversation as far as that many single notches', async () => {
  const script = () => Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n\n');
  const setup = async () => {
    const g = guest();
    const model = new ScriptedModel();
    model.script([{ text: script() }]);
    const ui = await bootApp(model, 160, 40, g.make as never, {}, { chatMode: 'panel' });
    await ui.press('F');
    await ui.type('print forty lines');
    await ui.press('return');
    await settle(20);
    expect(ui.backend.lastFrame).toContain('line 1 ');
    // Ctrl+] gives the plugin the keyboard; the panel stays open and visible, unfocused.
    await press(ui, CTRL_RIGHT_BRACKET);
    expect(g.host().store.chat.focus).toBe('plugin');
    return ui;
  };
  const bySingleNotches = await setup();
  const f = chatFrame(bySingleNotches);
  const x = f.left + 10;
  const y = f.top + 10;
  for (let i = 0; i < 30; i++) bySingleNotches.backend.wheel('down', x, y);
  await settle();

  const byOneKey = await setup();
  byOneKey.backend.wheel('down', x, y, 30);
  await settle();

  expect(byOneKey.backend.lastFrame).toBe(bySingleNotches.backend.lastFrame);
  expect(byOneKey.backend.lastFrame).toContain('line 40');
  bySingleNotches.app.unmount();
  byOneKey.app.unmount();
});

test('a press on a plugin\'s picker, which takes the click itself, still moves the keyboard to the plugin', async () => {
  // flowtty's lists take a click through `onClick` on their own box, and such a press
  // never reaches an input handler — the host's chords included. Where it landed is
  // still the chat's to know.
  const g = guest({ list: true });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  expect(g.host().store.chat.focus).toBe('chat');
  const r = rows(ui);
  const y = r.findIndex((l) => l.includes('Bravo'));
  expect(y).toBeGreaterThan(0);
  const x = r[y]!.indexOf('Bravo');
  expect(x).toBeLessThan(104);
  ui.backend.mouse('down', x, y);
  ui.backend.mouse('up', x, y);
  await settle();
  expect(g.host().store.chat.focus).toBe('plugin');
  ui.app.unmount();
});

test('every chat row is one terminal line at the panel\'s width — steps, calls, a diff, a command', async () => {
  // A narrow panel: 32% of 160 columns.
  const model = new ScriptedModel();
  model.script(
    [{ text: 'Next: change the value in a file whose name is long enough to need cutting' }, { tool: 'edit_app', args: { b: 42 } }],
    [{ text: 'Next: check the clock twice' }, { tool: 'datetime', args: {} }, { tool: 'datetime', args: {} }],
    [{ text: `Done — the value is 42 now, and here is a line of code:\n\n\`\`\`ts\nconst value = ${'x'.repeat(90)};\n\`\`\`\n` }],
  );
  const g = guest();
  const editor = (mk: any) => [...(g.make(mk) as unknown[]), mk('clone', {
    tools: [{
      id: 'clone',
      tools: [{ type: 'function', function: { name: 'edit_app', description: 'Edit app.ts.', parameters: { type: 'object', properties: { b: { type: 'number' } } } } }],
      exec: async (_n: string, args: Record<string, unknown>, ctx: any) => {
        ctx?.reportChange?.({ title: 'clone/some/deeply/nested/directory/with/a/long/path/app.ts', before: 'const a = 1;\nconst b = 2;\n', after: `const a = 1;\nconst b = ${Number(args.b)}; // ${'y'.repeat(80)}\n` });
        return 'edited';
      },
    }],
  })];
  const ui = await bootApp(model, 160, 40, editor as never, { plugins: { assistant: { mode: 'panel', panel: { size: 32 } } } });
  await ui.press('F');
  await ui.type('change it');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Done'), 200, 'the answer');
  await ui.type('!');
  await ui.type(`echo ${'z'.repeat(70)}`);
  await ui.press('return');
  await settleUntil(() => /· ✓/.test(ui.backend.lastFrame), 200, 'the command\'s record');
  const panelW = Math.round(160 * 0.32);
  expect(chatFrame(ui)).toEqual({ top: 0, bottom: 39, left: 160 - panelW, width: panelW });
  const wrap = chatWrapWidth(panelW, true);
  const host = g.host();
  const messages = host.store.chat.messages;
  // Folded, and then everything open (what ^o shows).
  for (const open of [false, true]) {
    const opts: RowOpts = { wrap, folds: { open, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: host.services.viewRenderers, now: Date.now(), palette: {} };
    const laid = chatRows(messages, opts);
    expect(laid.length).toBeGreaterThan(5);
    for (const row of laid) {
      const text = (row.spans ?? []).map((s) => String(s.text ?? '')).join('');
      expect(cellWidth(text)).toBeLessThanOrEqual(wrap);
    }
  }
  // And on screen: nothing ran over the panel's right edge.
  for (const line of rows(ui).slice(1, 39)) expect(line.trimEnd().endsWith('│')).toBe(true);
  ui.app.unmount();
});

// A terminal that can be resized, as a real one is.
class ResizableBackend extends TestBackend {
  private w: number;
  private h: number;
  private subs = new Set<() => void>();
  constructor(w: number, h: number) { super(w, h); this.w = w; this.h = h; }
  override size() { return { width: this.w, height: this.h }; }
  onResize(fn: () => void) { this.subs.add(fn); return () => { this.subs.delete(fn); }; }
  resize(w: number, h: number) { this.w = w; this.h = h; for (const fn of this.subs) fn(); }
}

// Too small for the panel's least and the plugin's (its title bar, its footer and one
// row of its own), a docked chat is drawn as a window — for that size only: the config
// still says panel, and a terminal grown back docks it again.
test.each([16, 12])('a panel on a %i-row terminal is drawn as a window; the plugin keeps its whole screen', async (height) => {
  const g = guest({ take: ['z'] });
  const ui = await bootApp(new ScriptedModel(), 100, height, g.make as never, {}, { chatMode: 'panel' });
  expect(g.size).toEqual({ width: 100, height: height - 6 });
  await ui.press('F');
  const f = chatFrame(ui);
  expect(f.top).toBeGreaterThanOrEqual(0);
  expect(f.left).toBeGreaterThan(0); // a window, not a panel across the whole width
  expect(g.size).toEqual({ width: 100, height: height - 6 });
  expect(ui.backend.lastFrame).toContain('Esc Esc close');
  expect(g.host().store.chat.focus).toBe('chat');
  // The collapse key closes it, as Ctrl+] does, and the keyboard is the plugin's.
  await press(ui, COLLAPSE);
  expect(chatFrame(ui).top).toBe(-1);
  await ui.press('z');
  expect(g.seen).toEqual(['z']);
  await press(ui, CTRL_RIGHT_BRACKET);
  expect(chatFrame(ui).left).toBeGreaterThan(0);
  ui.app.unmount();
});

test('grown back, the terminal docks the chat again — with what it held', async () => {
  const g = guest();
  const backend = new ResizableBackend(100, 16);
  const ui = await bootApp(new ScriptedModel(), 100, 16, g.make as never, {}, { chatMode: 'panel', backend });
  await ui.press('F');
  await ui.type('draft');
  expect(chatFrame(ui).left).toBeGreaterThan(0);
  backend.resize(100, 40);
  await settle();
  expect(chatFrame(ui)).toEqual({ top: 24, bottom: 39, left: 0, width: 100 });
  expect(g.size).toEqual({ width: 100, height: 18 });
  expect(ui.backend.lastFrame).toContain('❯ draft');
  backend.resize(100, 16);
  await settle();
  expect(chatFrame(ui).left).toBeGreaterThan(0);
  expect(g.size).toEqual({ width: 100, height: 10 });
  ui.app.unmount();
});

// A write that waits for a y/n. Its guest has no surface of its own.
const notebook = (make: any) => make('notes', {
  tools: [{
    id: 'notes',
    tools: [{ type: 'function', function: { name: 'notes_write', description: 'Write the notebook.', parameters: { type: 'object', properties: { text: { type: 'string' } } } }, write: true }],
    exec: async () => 'notes_write: written',
  }],
});
const toolResult = (model: ScriptedModel, n: number) =>
  String(((model.requests[n]?.messages ?? []) as { role: string; content?: string }[]).find((m) => m.role === 'tool')?.content ?? '');
const ASK = { questions: [{ question: 'Rebase or merge?', header: 'Strategy', options: [{ label: 'rebase', description: 'Linear history' }, { label: 'merge', description: 'Keeps the branch shape' }] }] };
// A question taller than the panel's own rows — four options with descriptions — so the
// growth the next test pins is real (the plain ASK fits exactly and would show none).
const ASK_TALL = { questions: [{ question: 'Rebase or merge?', header: 'Strategy', options: [{ label: 'rebase', description: 'Linear history' }, { label: 'merge', description: 'Keeps the branch shape' }, { label: 'squash', description: 'One commit on top' }, { label: 'rebase-onto', description: 'Replays onto the target' }] }] };

// A question the bottom panel cannot hold: the panel grows to it while the plugin keeps
// more than its least, and is its own size again once it is answered.
test('a bottom panel grows to show a pending question whole, and shrinks back once it is answered', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'ask_user', args: ASK_TALL }], [{ text: 'Merging then.' }]);
  const g = guest();
  const ui = await bootApp(model, 100, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  expect(chatFrame(ui)).toEqual({ top: 24, bottom: 39, left: 0, width: 100 });
  await ui.type('how?');
  await ui.press('return');
  await settle(10);
  // 20 rows: the frame's border and its top padding, a row of conversation, the status
  // row, the thirteen of the question, and the gaps.
  expect(chatFrame(ui)).toEqual({ top: 20, bottom: 39, left: 0, width: 100 });
  expect(g.size).toEqual({ width: 100, height: 14 });
  const r = rows(ui);
  const hintAt = r.findIndex((l) => l.includes('Esc dismiss'));
  expect(r[hintAt - 9]).toContain('1. rebase');
  expect(r[hintAt + 1]).toMatch(/╰─+╯/);
  await ui.press('down');
  await ui.press('return');
  await settleUntil(() => model.requests.length >= 2, 50, 'the next request');
  await settle(10);
  expect(chatFrame(ui)).toEqual({ top: 24, bottom: 39, left: 0, width: 100 });
  expect(ui.backend.lastFrame).toContain('Merging then.');
  ui.app.unmount();
});

// Folding the chat away is not an answer: a y/n or a question waits for the person,
// the collapsed chat says so, and bringing it back shows it again.
test('collapsing during a y/n keeps it pending; the footer says it waits; expanded, y confirms', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'notes_write', args: { text: 'x' } }], [{ text: 'Written.' }]);
  const g = guest();
  const ui = await bootApp(model, 160, 40, (make) => [...g.make(make), notebook(make)] as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  await ui.type('write it');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('Confirm write: notes_write');
  await press(ui, COLLAPSE);
  await settle(10);
  expect(chatFrame(ui).top).toBe(-1);
  expect(model.requests).toHaveLength(1); // not declined behind the person's back
  const r = rows(ui);
  const y = r.findIndex((l) => l.includes(': commands'));
  expect(r[y]).toMatch(/^ \? waiting for you · \^\] chat · : commands/);
  expect(r[y]!.match(/chat/g)).toHaveLength(1);
  // In the warn colour.
  expect(ui.backend.lastBuffer!.get(1, y).style.fg).toBe(g.host().config.theme.chat.warn);
  await press(ui, COLLAPSE);
  expect(ui.backend.lastFrame).toContain('Confirm write: notes_write');
  await ui.press('y');
  await settleUntil(() => model.requests.length >= 2, 50, 'the next request');
  await settle(10);
  expect(toolResult(model, 1)).toContain('written');
  expect(ui.backend.lastFrame).toContain('Written.');
  ui.app.unmount();
});

test('collapsed at the bottom during a question, the strip says it waits; expanded, it is answered', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'ask_user', args: ASK }], [{ text: 'Merging then.' }]);
  const g = guest();
  const ui = await bootApp(model, 100, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  await ui.type('how?');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('Rebase or merge?');
  await press(ui, COLLAPSE);
  await settle(10);
  expect(rows(ui)[39]).toMatch(/^ ƒ Flow Assist · \? waiting for you · \^\] chat\s*$/);
  expect(model.requests).toHaveLength(1);
  await press(ui, CTRL_RIGHT_BRACKET);
  expect(ui.backend.lastFrame).toContain('Rebase or merge?');
  await ui.press('down');
  await ui.press('return');
  await settleUntil(() => model.requests.length >= 2, 50, 'the next request');
  expect(toolResult(model, 1)).toContain('Rebase or merge? → merge');
  ui.app.unmount();
});

// In a window (or the whole terminal) Ctrl+] closes the chat the same way: the question
// waits, the footer says so, and F brings it back. Esc still dismisses it.
test.each(['window', 'full'] as const)('Ctrl+] closing the %s during a question keeps it; Esc still dismisses', async (mode) => {
  const model = new ScriptedModel();
  model.script([{ tool: 'ask_user', args: ASK }], [{ text: 'Fine.' }]);
  const g = guest();
  const ui = await bootApp(model, 100, 40, g.make as never, {}, { chatMode: mode });
  await ui.press('F');
  await ui.type('how?');
  await ui.press('return');
  await settle(10);
  await press(ui, CTRL_RIGHT_BRACKET);
  await settle(10);
  expect(chatFrame(ui).top).toBe(-1);
  expect(model.requests).toHaveLength(1);
  expect(rows(ui).find((l) => l.includes(': commands'))).toMatch(/^ \? waiting for you · \^\] chat · : commands/);
  await ui.press('F');
  expect(ui.backend.lastFrame).toContain('Rebase or merge?');
  await ui.press('escape');
  await settleUntil(() => model.requests.length >= 2, 50, 'the next request');
  expect(toolResult(model, 1)).toMatch(/dismiss/i);
  ui.app.unmount();
});

// The collapsed status ticks by itself: the seconds move on the footer row while the
// plugin's surface is not drawn again for them, rather than the whole App redrawing
// every 120 ms while a collapsed turn runs.
test('a collapsed turn\'s seconds tick without redrawing the plugin\'s screen', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'Done.' }]);
  const g = guest();
  const ui = await bootApp(model, 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await press(ui, COLLAPSE);
  await settle(10);
  const footer = () => rows(ui).find((l) => l.includes(': commands')) ?? '';
  const seconds = () => /(<1|\d+)s · /.exec(footer())?.[1];
  const before = seconds();
  const drawnBefore = g.drawn.count;
  await new Promise((r) => setTimeout(r, 1100));
  await settle(2);
  expect(seconds()).not.toBe(before);
  expect(g.drawn.count - drawnBefore).toBeLessThanOrEqual(1);
  model.release();
  await settle(20);
  expect(footer()).not.toContain('…');
  ui.app.unmount();
});

// The status on the footer row names the key that brings the chat back; the footer's
// own `F chat` beside it said "chat" twice. Idle, the status is gone and it is back.
test('collapsed on the right with a turn running, the footer says "chat" once', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'Done.' }]);
  const g = guest();
  const ui = await bootApp(model, 160, 40, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await press(ui, COLLAPSE);
  const footer = () => rows(ui).find((l) => l.includes(': commands')) ?? '';
  expect(footer()).toContain('^] chat');
  expect(footer().match(/chat/g)).toHaveLength(1);
  model.release();
  await settle(20);
  expect(footer()).not.toContain('^] chat');
  expect(footer()).toContain('F chat');
  ui.app.unmount();
});

// With Ctrl+]'s action unbound the status names no key: the footer keeps its own.
test('with chatFocus unbound, a collapsed turn\'s footer still says F chat', async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'Done.' }]);
  const g = guest();
  const ui = await bootApp(model, 160, 40, g.make as never, { keys: { chatFocus: [] } }, { chatMode: 'panel' });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await press(ui, COLLAPSE);
  const footer = rows(ui).find((l) => l.includes(': commands')) ?? '';
  expect(footer).toContain('…');
  expect(footer).not.toContain('^] chat');
  expect(footer).toContain('F chat');
  model.release();
  await settle(20);
  ui.app.unmount();
});

// `/mode` alone answers in the chat, as a note: a toast is drawn under a chat that
// covers the whole terminal, and was never seen there.
test.each([
  ['panel', 'the chat is in panel mode · /mode panel|full'],
  ['full', 'the chat is in full mode (sharing the terminal with the plugin\'s screen) · /mode panel|full'],
] as const)('/mode alone says where the chat is, in the chat (%s)', async (mode, said) => {
  const g = guest();
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: mode });
  await ui.press('F');
  await command(ui, '/mode');
  expect(chatText(ui)).toContain(said);
  const notes = (g.host().store.chat.messages as { role: string; content: string }[]).filter((m) => m.role === 'note');
  expect(notes.map((m) => m.content)).toEqual([said]);
  ui.app.unmount();
});

test('/mode alone on a terminal with no room for a panel says the chat has the terminal', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 16, undefined, {}, { chatMode: 'panel' });
  await ui.press('F');
  await command(ui, '/mode');
  expect(chatText(ui)).toContain('the chat is in panel mode (no room for a panel — the chat has the terminal) · /mode panel|full');
  ui.app.unmount();
});

test('/mode window says the window is gone and saves nothing', async () => {
  const ui = await bootApp(new ScriptedModel(), 80, 24, undefined, {}, { chatMode: null });
  await ui.press('F');
  await command(ui, '/mode panel');
  await command(ui, '/mode window');
  expect(chatText(ui)).toContain('window is gone — the chat never covers a plugin\'s screen · /mode panel|full');
  expect(savedMode()).toBe('panel');
  ui.app.unmount();
});

// A letter bound to Ctrl+]'s action would be taken before every field — the chat's,
// the plugin's, the `:` line's — and could not be undone from inside the app. It falls
// back to the default.
test('chatFocus bound to a letter keeps Ctrl+]: the letter still types', async () => {
  const g = guest({ take: ['x'] });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, { keys: { chatFocus: 'x' } }, { chatMode: 'panel' });
  await ui.press('x');
  expect(g.seen).toEqual(['x']);
  expect(chatFrame(ui).top).toBe(-1);
  await press(ui, CTRL_RIGHT_BRACKET);
  await ui.type('x');
  expect(ui.backend.lastFrame).toContain('❯ x');
  expect(g.host().store.chat.focus).toBe('chat');
  ui.app.unmount();
});

// The `:` line owns the keyboard while it is open: Ctrl+] and the collapse key are
// not taken from it — in a window, the chat would open over the line and what was
// typed would go into a line nobody sees.
test.each(['window', 'panel'] as const)('with the : line open, Ctrl+] and Ctrl+\\ leave it alone (%s)', async (mode) => {
  const g = guest();
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: mode });
  await ui.press(':');
  for (const key of [CTRL_RIGHT_BRACKET, COLLAPSE]) {
    await press(ui, key);
    expect(chatFrame(ui).top).toBe(-1);
    expect(g.host().store.chat.open).toBe(false);
  }
  await ui.type('ab');
  expect(rows(ui).some((l) => l.includes(': ab'))).toBe(true);
  // Closed, the line gives them back.
  await ui.press('escape');
  await press(ui, CTRL_RIGHT_BRACKET);
  expect(chatFrame(ui).top).toBeGreaterThanOrEqual(0);
  ui.app.unmount();
});

// A small docked chat with a plan: the field never shrinks, the conversation keeps a
// row, and the plan is what gives way — ONE row, whole again in a panel with room.
test.each([[30, 'line'], [60, 'full']] as const)('a bottom panel on a %i-row terminal with a three-item plan: the field whole, the plan as %s', async (height, shape) => {
  const model = new ScriptedModel();
  model.script(
    // The set's claim of done cites a call the journal recorded, so the plan arrives in
    // the round after this one (each scripted response numbers its calls from `call_0`).
    [{ tool: 'datetime', args: {} }],
    [{ tool: 'todo', args: { action: 'set', todos: [{ text: 'read the code', source: '<no source>', status: 'done', evidence: ['call_0'] }, { text: 'write the fix', source: '<no source>', status: 'in_progress' }, { text: 'run the tests', source: '<no source>' }] } }],
    [{ text: 'Planned.' }],
  );
  const g = guest();
  const ui = await bootApp(model, 100, height, g.make as never, {}, { chatMode: 'panel' });
  await ui.press('F');
  await ui.type('plan it');
  await ui.press('return');
  await settleUntil(() => model.requests.length >= 3, 50, 'the next request');
  // The title bar's chip (the session's name, the answer's elapsed) lands in a draw of
  // its own after the answer's rows: a frame read before that draw is not the layout the
  // assertions below describe.
  await settleUntil(() => rows(ui).some((l) => l.includes('"plan it"')), 400, 'the title chip settles');
  const f = chatFrame(ui);
  expect(f.left).toBe(0); // docked at the bottom
  if (shape === 'line') expect(f.bottom - f.top + 1).toBe(12);
  // Inside the frame's border and its top padding: the content goes to the frame's bottom
  // edge now, the hint row its last.
  const inside = rows(ui).slice(f.top + 2, f.bottom);
  // The field whole, the hint row under it on the last row of the frame's content.
  const fieldRow = inside.find((l) => l.includes('⏎ send ·'))!;
  expect(fieldRow).toContain('❯ ');
  expect(fieldRow).toContain('new line · Esc Esc collapse');
  expect(inside.at(-1)).toContain('history · wheel');
  // At least one row of conversation — the answer is on screen.
  expect(ui.backend.lastFrame).toContain('Planned.');
  if (shape === 'line') {
    // The plan's own rows only: the title bar beside them names the question ("plan it")
    // and is never the plan.
    const plan = inside.filter((l) => /▸ plan|write the fix|read the code|run the tests/.test(l));
    expect(plan).toHaveLength(1);
    expect(plan[0]).toContain('▸ plan · ⊟ write the fix');
    expect(ui.backend.lastFrame).not.toContain('☐');
  } else {
    expect(ui.backend.lastFrame).toContain('▾ plan');
    expect(ui.backend.lastFrame).toContain('☑ read the code');
    expect(ui.backend.lastFrame).toContain('⊟ write the fix');
    expect(ui.backend.lastFrame).toContain('☐ run the tests');
    expect(ui.backend.lastFrame).not.toContain('▸ plan');
  }
  ui.app.unmount();
});
