// The log and the help, as a person meets them.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const settleUntil = async (cond: () => boolean, ms = 4000) => settleUntilShared(cond, { ms });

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
// its `keycaps` answers whatever the screen says acts there. The handler ACTS on
// every key the answers advertise (`t tags`, `⏎ open`) — the rows' honesty is proven
// by pressing them, not by the cross-check agreeing with itself. A fixture without a
// cache (`usesCache: false`) keeps the cache door out of the rows it pins; the door
// has a pin of its own.
const boardsGuest = (state: { open: boolean; tags?: boolean; opened?: boolean }, hints: string[], usesCache = false) => (make: any) => [make('boards', {
  name: 'boards',
  keys: { boardPicker: 'B', tags: 't', open: 'enter', prev: 'up', next: 'down', openBrowser: 'b' },
  entry: ['boardPicker'],
  usesCache,
  keycaps: () => (state.open ? hints : []),
  components: {
    furniture: (api: any) => function Furniture() {
      api.host.useInputHandler({
        mode: 'consume',
        priority: (ui: { cmdOpen?: boolean }) => (ui.cmdOpen ? 0 : 10),
        handler: (key: { name: string }, ui: { cmdOpen?: boolean }) => {
          // Silent over the `:` line — there its letters and ⏎ are the line's (the
          // trigger rule) — and a screen that says `⏎ open` claims ⏎ nowhere else.
          if (ui.cmdOpen) return false;
          if (key.name === 'B') { state.open = !state.open; api.host.notify(); return true; }
          if (state.open && key.name === 't') { state.tags = true; api.host.notify(); return true; }
          if (state.open && key.name === 'return') { state.opened = true; api.host.notify(); return true; }
          return false;
        },
      });
      return null;
    },
    view: (api: any) => function View() {
      return api.ui.h(api.ui.Text, null, `BOARD${state.tags ? ' tags-on' : ''}${state.opened ? ' open-on' : ''}`);
    },
  },
})];

// A plugin whose keycaps THROWS, and one that answers garbage: neither may take the
// help down with it, and the garbage adds no row.
const badHintGuests = (make: any) => [
  make('throws', {
    name: 'throws',
    keys: { boom: 'z' },
    entry: ['boom'],
    usesCache: false,
    keycaps: () => { throw new Error('kaboom'); },
  }),
  make('garbage', {
    name: 'garbage',
    keys: { junk: 'Z' },
    entry: ['junk'],
    usesCache: false,
    keycaps: () => [42, { cap: 'B' }, 'notacapstring', ''] as unknown as string[],
  }),
];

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
  // The rows are instructions the screen obeys: `t` (its `t tags`) and ⏎ (its
  // `⏎ open`) act — pressed here, they change the screen the rows named them from.
  expect(ui.backend.lastFrame).toContain('BOARD');
  await ui.press('t');
  expect(ui.backend.lastFrame).toContain('tags-on');
  await ui.press('return');
  expect(ui.backend.lastFrame).toContain('open-on');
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

test('a keycaps that throws takes neither the help nor the other rows down', async () => {
  const width = 120;
  const ui = await bootApp(new ScriptedModel(), width, 50,
    (make: any) => [...boardsGuest({ open: false }, ['B board', 't tags'])(make), ...badHintGuests(make)]);
  await ui.press('B');
  await openHelp(ui);
  const rows = helpRows(ui.backend.lastFrame, width);
  expect(rows.join('\n')).toContain('╭─ Help');
  // The other plugin's rows are intact; the thrower contributes nothing.
  expect(pluginRows(rows)).toEqual(['B board', 't tags']);
  await ui.press('escape');
  ui.app.unmount();
});

test('a keycaps that answers garbage draws the help and adds no row', async () => {
  const width = 120;
  const ui = await bootApp(new ScriptedModel(), width, 50,
    (make: any) => [...boardsGuest({ open: false }, ['B board', 't tags'])(make), ...badHintGuests(make)]);
  await ui.press('B');
  await openHelp(ui);
  const rows = helpRows(ui.backend.lastFrame, width);
  expect(rows.join('\n')).toContain('╭─ Help');
  expect(pluginRows(rows)).toEqual(['B board', 't tags']);
  // The garbage names no key and gets no row in the lists (the footer line under the
  // frame is the footer's own slice of the same answers).
  const listText = rows.slice(0, rows.findIndex((r) => r.startsWith('╰'))).join('\n');
  for (const junk of ['42', 'notacapstring', '[object']) expect(listText).not.toContain(junk);
  await ui.press('escape');
  ui.app.unmount();
});

test('the cache door is listed where it plays — over a screen that fills the cache', async () => {
  const width = 120;
  const ui = await bootApp(new ScriptedModel(), width, 50, boardsGuest({ open: false }, ['B board'], true));
  await ui.press('B');
  await openHelp(ui);
  const rows = helpRows(ui.backend.lastFrame, width);
  // `x flush cache` acts here (and nowhere its hint is absent) — so here it is listed,
  // among the keys of the screen beneath; on the start screen it is not.
  expect(pluginRows(rows)).toEqual(['x flush cache', 'B board']);
  await ui.press('escape');
  await ui.press('B');
  await openHelp(ui);
  expect(pluginRows(helpRows(ui.backend.lastFrame, width))).toEqual([]);
  await ui.press('escape');
  ui.app.unmount();
});

// ─── The help over the /diff viewer ──────────────────────────────────────────
// The footnote claims the rows are the screen beneath's: over the viewer its keys
// act, so they are named there — through the plugin's own `keycaps` answer, in the
// state where the viewer takes the keyboard.

// A tree with one commit and one file changed since it: a tree with one file to show.
const scratchTree = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-help-diff-')));
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
    return r.stdout;
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  // The person's own git config may sign commits; a scratch repository never reaches
  // a key, and a test needs no signing.
  git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\ntwo\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\nchanged\n');
  return root;
};

test('over the diff, the help names the keys that act there', async () => {
  const root = scratchTree();
  const width = 160;
  const ui = await bootApp(new ScriptedModel(), width, 46, undefined, { shell: { roots: [root] } }, { startDir: root });
  await ui.press('F');
  await ui.type('/diff');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('diff · 1 file'));
  // `?` is the viewer's own door to the help ("see all") — the help of the keys that
  // act here. Not doors alone: the viewer's vocabulary, each key named beside the act
  // that wins it (`End` walks to the last change while the viewer holds it). The chat
  // draws its own copy of the frame over itself — the rows are the same in both, and
  // the assertions read the whole frame either way.
  await ui.press('?');
  await settle();
  const frame = ui.backend.lastFrame;
  expect(frame).toMatch(/\]\s+next change/);
  expect(frame).toMatch(/\[\s+previous change/);
  expect(frame).toMatch(/Home\s+to the first change/);
  expect(frame).toMatch(/End\s+to the last change/);
  expect(frame).toMatch(/m\s+mark reviewed/);
  expect(frame).toMatch(/s\s+one file \/ all files/);
  expect(frame).toMatch(/q\s+close the diff panel/);
  expect(frame).toContain('more keys appear on their own screens · these are the screen beneath');
  await ui.press('escape');
  ui.app.unmount();
});
