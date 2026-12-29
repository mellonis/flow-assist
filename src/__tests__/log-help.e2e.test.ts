// The log and the help, as a person meets them.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import { keyGlyph } from '../playback/keys.js';
import { cellWidth } from '../cells.js';
import { LOG_MAX_LINES } from '../runtime/services/log.js';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const settleUntil = async (cond: () => boolean, ms = 4000) => settleUntilShared(cond, { ms });

const footer = (ui: { backend: { lastFrame: string } }) => ui.backend.lastFrame.split('\n').filter((r) => r.trim()).at(-1) ?? '';

// One log line per terminal row (`wrap: 'truncate'`), each line naming its own index,
// so a frame says which rows of the log it shows and how the window moved.
const logEntry = (i: number) => `log-${String(i).padStart(3, '0')} entry`;
const fillLog = (ui: { services: { pushLog: (line: string) => void } }, n = 40) => {
  for (let i = 0; i < n; i++) ui.services.pushLog(logEntry(i));
};
const shown = (frame: string): number[] => [...frame.matchAll(/log-(\d{3})\b/g)].map((m) => Number(m[1]));
const topLine = (frame: string): number | null => { const s = shown(frame); return s.length ? Math.min(...s) : null; };
const bottomLine = (frame: string): number | null => { const s = shown(frame); return s.length ? Math.max(...s) : null; };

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

test('the wheel scrolls the log window, a flick runs its count', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 22);
  fillLog(ui);
  await ui.press('L');
  expect(ui.backend.lastFrame).toContain('╭─ Log');
  const before = topLine(ui.backend.lastFrame);
  expect(before).not.toBeNull();
  // The key carries the run length as `count`: one notch is one wheel step (3 rows),
  // a flick runs the step once per notch — 9 rows here, not 3.
  ui.backend.press({ name: 'wheelup', count: 3 });
  await settle();
  expect(before! - topLine(ui.backend.lastFrame)!).toBe(9);
  ui.backend.press({ name: 'wheeldown', count: 3 });
  await settle();
  expect(topLine(ui.backend.lastFrame)).toBe(before);
  ui.app.unmount();
});

test("every key the log's hint row advertises acts", async () => {
  // The hint row drawn at this width keeps the tokens that fit whole; every key it
  // names does what its label says — and at the STEP the label names: the arrows a
  // line, the page keys a page.
  const CAP = { upDown: `${keyGlyph('up')}${keyGlyph('down')}`, page: `${keyGlyph('pageup')}/${keyGlyph('pagedown')}`, esc: keyGlyph('escape') };
  const hint = `${CAP.upDown} a line · ${CAP.esc} close · ${CAP.page} a page · ${keyGlyph({ name: '?' })} keys`;
  const ui = await bootApp(new ScriptedModel(), 100, 22);
  fillLog(ui);
  await ui.press('L');
  expect(ui.backend.lastFrame).toContain(hint);
  const start = topLine(ui.backend.lastFrame)!;
  expect(start).toBeGreaterThan(0); // the window rests at the newest lines
  // One terminal row per log line, so the window's height in rows is on screen.
  const windowRows = bottomLine(ui.backend.lastFrame)! - start + 1;
  await ui.press('up');
  expect(topLine(ui.backend.lastFrame)).toBe(start - 1); // ↑ — one line toward the older
  await ui.press('down');
  expect(topLine(ui.backend.lastFrame)).toBe(start); // ↓ — one line back
  await ui.press('pageup');
  // PgUp — a page toward the older: the box's page, one row of context kept.
  expect(topLine(ui.backend.lastFrame)).toBe(start - (windowRows - 1));
  await ui.press('pagedown');
  expect(topLine(ui.backend.lastFrame)).toBe(start); // PgDn — a page back
  await ui.press('home');
  expect(topLine(ui.backend.lastFrame)).toBe(0); // Home — the first line
  await ui.press('end');
  expect(topLine(ui.backend.lastFrame)).toBe(start); // End — the newest line, at the bottom
  expect(bottomLine(ui.backend.lastFrame)).toBe(39);
  // `?` opens the mini key dialog over the log; Esc closes it and leaves the log up.
  await ui.press('?');
  expect(ui.backend.lastFrame).toContain('╭─ Keys');
  expect(ui.backend.lastFrame).toMatch(/PgUp\/PgDn\s+a page/);
  expect(ui.backend.lastFrame).toMatch(/Home\/End\s+the ends/);
  await ui.press('escape');
  expect(ui.backend.lastFrame).not.toContain('╭─ Keys');
  expect(ui.backend.lastFrame).toContain('╭─ Log');
  await ui.press('escape');
  expect(ui.backend.lastFrame).not.toContain('╭─ Log'); // Esc closes
  ui.app.unmount();
});

// The ring's cap is where a frozen reading place met its one leak: every arrival there
// takes the oldest row off the head, and rows walk up under an offset that counted them
// from a top which no longer exists — the place crept one row per arrival. Entries name
// their own number in full (the 3-digit marks above stop teaching the frame anything at
// four digits), so the frame says which CONTENT row the window starts on.
const capEntry = (i: number) => `ring-${i} line`;
const capTopLine = (frame: string): number | null => {
  const ns = [...frame.matchAll(/ring-(\d+) line/g)].map((m) => Number(m[1]));
  return ns.length ? Math.min(...ns) : null;
};

test('a frozen reading place holds at the ring cap: the top line keeps its content row', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 22);
  // The ring full past its cap: what it holds is the newest lines only.
  for (let i = 0; i < LOG_MAX_LINES + 20; i++) ui.services.log.append(capEntry(i));
  ui.services.notify();
  await settle(4);
  await ui.press('L');
  await settle(4);
  expect(ui.backend.lastFrame).toContain('╭─ Log');
  // One row up from the end: a reading place, frozen — no arrival pulls it along.
  await ui.press('up');
  await settle(4);
  const top = capTopLine(ui.backend.lastFrame)!;
  expect(top).toBeGreaterThan(0);
  // Five more lines at the cap: five oldest rows go off the head with them.
  for (let i = LOG_MAX_LINES + 20; i < LOG_MAX_LINES + 25; i++) ui.services.log.append(capEntry(i));
  ui.services.notify();
  await settle(4);
  // The window still starts at the SAME content row — the drops move the offset with
  // the rows, or every arrival creeps the place one row on.
  expect(capTopLine(ui.backend.lastFrame)).toBe(top);
  ui.app.unmount();
}, 20_000);

test('the empty log keeps its message, and a 3-row frame shows a scrollbar without crashing', async () => {
  // Wide enough for the whole empty message on its one row.
  const ui = await bootApp(new ScriptedModel(), 130, 22);
  await ui.press('L');
  expect(ui.backend.lastFrame).toContain('Nothing has happened yet — tool calls, background tasks and errors land here.');
  await ui.press('escape');
  ui.app.unmount();

  // A terminal this short leaves the frame a window of three rows, scrollbar included.
  const tiny = await bootApp(new ScriptedModel(), 60, 13);
  fillLog(tiny);
  await tiny.press('L');
  const rows = tiny.backend.lastFrame.split('\n');
  const at = rows.findIndex((r) => r.includes('╭─ Log'));
  expect(at).toBeGreaterThanOrEqual(0);
  const end = rows.slice(at).findIndex((r) => r.includes('╰'));
  const box = rows.slice(at, at + end + 1);
  expect(box.filter((r) => /log-\d{3}/.test(r)).length).toBe(3);
  expect(box.join('\n')).toMatch(/[█│]/);
  tiny.app.unmount();

  // A huge terminal: the frame is as tall as what it holds, and nothing divides by zero.
  const huge = await bootApp(new ScriptedModel(), 100, 120);
  fillLog(huge);
  await huge.press('L');
  expect(huge.backend.lastFrame).toContain('╭─ Log · 40');
  expect(shown(huge.backend.lastFrame).length).toBe(40);
  huge.app.unmount();
});

test('an open log holds the keyboard', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 22);
  fillLog(ui);
  await ui.press('L');
  const start = topLine(ui.backend.lastFrame)!;
  // `:` over the open log opens nothing: the modal swallows the keyboard the way
  // `:help` does, so no command line can take the window's keys.
  await ui.press(':');
  await ui.type('m');
  expect(ui.backend.lastFrame).not.toMatch(/: m/);
  expect(ui.backend.lastFrame).toContain('╭─ Log');
  // A key the window owns still scrolls it, and the closing keys still close it.
  await ui.press('up');
  expect(topLine(ui.backend.lastFrame)).toBe(start - 1);
  await ui.press('q');
  expect(ui.backend.lastFrame).not.toContain('╭─ Log');
  ui.app.unmount();
});

test("the log's hint fits the frame in whole tokens — the `? keys` token stays", async () => {
  const CAP = { upDown: `${keyGlyph('up')}${keyGlyph('down')}`, page: `${keyGlyph('pageup')}/${keyGlyph('pagedown')}`, esc: keyGlyph('escape') };
  // 96 cols: the frame is 7/10 of the terminal, less border and padding (63 inner
  // cells) — arrows, close and a page fit whole; the wheel and the ends live in the
  // `?` dialog.
  const wide = await bootApp(new ScriptedModel(), 96, 22);
  fillLog(wide, 3);
  await wide.press('L');
  expect(wide.backend.lastFrame).toContain(`${CAP.upDown} a line · ${CAP.esc} close · ${CAP.page} a page · ${keyGlyph({ name: '?' })} keys`);
  wide.app.unmount();
  // 60 cols: the page token no longer fits whole, so it is gone — and the row ends
  // with `? keys`, never cut mid-token.
  const narrow = await bootApp(new ScriptedModel(), 60, 22);
  fillLog(narrow, 3);
  await narrow.press('L');
  expect(narrow.backend.lastFrame).toContain(`${CAP.upDown} a line · ${CAP.esc} close · ${keyGlyph({ name: '?' })} keys`);
  expect(narrow.backend.lastFrame).not.toContain('a page');
  expect(narrow.backend.lastFrame).not.toContain('the wheel');
  narrow.app.unmount();
});

test('a chord over the open log is swallowed whole — it neither scrolls nor reaches the chat', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const ui = await bootApp(model, 160, 40, undefined, undefined, { chatMode: 'panel' });
  // The chat is docked beside the plugin's side, which keeps the keys; seed its
  // prompt history so a leak would be visible in the field.
  ui.backend.press({ name: ']', ctrl: true });
  await settle(4);
  await ui.type('hello');
  await ui.press('return');
  await settle(16);
  ui.backend.press({ name: ']', ctrl: true });
  await settle(4);
  await ui.press('L');
  expect(ui.backend.lastFrame).toContain('╭─ Log');
  const before = topLine(ui.backend.lastFrame)!;
  const field = () => (ui.backend.lastFrame.split('\n').filter((r) => r.includes('❯ ')).at(-1) ?? '');
  // A chorded name is a different key: `ctrl+up` scrolls nothing and recalls no
  // prompt line into the field beneath the modal; `shift+down` the same.
  for (const key of [{ name: 'up', ctrl: true }, { name: 'down', shift: true }]) {
    ui.backend.press(key);
    await settle(4);
    expect(ui.backend.lastFrame).toContain('╭─ Log');
    expect(topLine(ui.backend.lastFrame)).toBe(before);
    expect(field()).not.toContain('hello');
  }
  // The closing boundary is plain keys too: a chorded `q` swallows without closing,
  // and the plain one still closes.
  ui.backend.press({ name: 'q', ctrl: true });
  await settle(4);
  expect(ui.backend.lastFrame).toContain('╭─ Log');
  await ui.press('q');
  expect(ui.backend.lastFrame).not.toContain('╭─ Log');
  ui.app.unmount();
}, 15_000);

test('new lines follow while the person rests at the end', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 22);
  fillLog(ui);
  await ui.press('L');
  // The window opens on the newest entries and rests there.
  expect(bottomLine(ui.backend.lastFrame)).toBe(39);
  // Three lines land while the person rests at the end — the view is pulled with
  // them, with no key and no wheel: the newest line is on screen.
  for (let i = 40; i < 43; i++) ui.services.pushLog(logEntry(i));
  await settle();
  expect(bottomLine(ui.backend.lastFrame)).toBe(42);
  ui.app.unmount();
});

test('scrolled up, the person keeps their place while lines arrive', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 22);
  fillLog(ui);
  await ui.press('L');
  const resting = topLine(ui.backend.lastFrame)!;
  for (let i = 0; i < 5; i++) await ui.press('up');
  const held = topLine(ui.backend.lastFrame)!;
  expect(held).toBe(resting - 5); // five rows up from the end
  for (let i = 40; i < 43; i++) ui.services.pushLog(logEntry(i));
  await settle();
  // The window shows the same top line as before the push: the person's place holds,
  // and the newest line is not dragged into view over what they are reading.
  expect(topLine(ui.backend.lastFrame)).toBe(held);
  expect(shown(ui.backend.lastFrame)).not.toContain(42);
  ui.app.unmount();
});

test('back at the end, the list follows again', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 22);
  fillLog(ui);
  await ui.press('L');
  for (let i = 0; i < 5; i++) await ui.press('up');
  for (let i = 40; i < 43; i++) ui.services.pushLog(logEntry(i));
  await settle();
  // End brings the view back to the newest lines — and brings following with it.
  await ui.press('end');
  expect(bottomLine(ui.backend.lastFrame)).toBe(42);
  ui.services.pushLog(logEntry(43));
  await settle();
  expect(bottomLine(ui.backend.lastFrame)).toBe(43);
  ui.app.unmount();
});

test('the title counter says which lines the window shows', async () => {
  // N lines in a window of R rows: at the top-most scroll the title counts the
  // window's place over the whole log.
  const ui = await bootApp(new ScriptedModel(), 100, 22);
  fillLog(ui);
  await ui.press('L');
  await ui.press('home');
  const rows = shown(ui.backend.lastFrame).length;
  expect(rows).toBeLessThan(40); // the window holds only part of the log
  expect(ui.backend.lastFrame).toContain(`Log · 1–${rows} of 40`);
  ui.app.unmount();
  // When everything fits there is no window to count by: the total is the title.
  const fits = await bootApp(new ScriptedModel(), 100, 22);
  fillLog(fits, 3);
  await fits.press('L');
  expect(fits.backend.lastFrame).toContain('Log · 3');
  expect(fits.backend.lastFrame).not.toContain(' of 3');
  fits.app.unmount();
});

// The counter's two forms are claims a measure earns (6b). The waits above find the
// settled frame; a renderer that claimed the fits form before measuring would satisfy
// one at once. The very FIRST frame after the key — the backend keeps every painted
// frame, so it is read from the frames the open added — is where the claim would land
// unearned: it says `Log` alone. Only then does the measure arrive with the counter.
test('the first frame after `L` claims no count — the box\'s measure earns the title\'s number', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 22);
  fillLog(ui, 3);
  const before = ui.backend.frames.length;
  await ui.press('L');
  const first = ui.backend.frames[before] ?? '';
  const titleRow = first.split('\n').find((r) => r.includes('╭─ Log')) ?? '';
  expect(titleRow).toContain('╭─ Log');
  expect(titleRow).not.toContain('·');
  // Measured, the counter follows — the everything-fits claim in its settled form.
  await settleUntil(() => /Log · /.test(ui.backend.lastFrame));
  expect(ui.backend.lastFrame).toContain('Log · 3');
  ui.app.unmount();
});

test('the log keeps following past the ring cap', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 22);
  // Push PAST the ring's cap: it keeps LOG_MAX_LINES lines and drops the head, so the
  // buffer's length stops rising while the log plainly grows — the follow cannot be
  // told by length any more. This pin holds the OUTCOME (the window follows at the
  // cap); the growth signal itself is pinned at the service seam
  // (`runtime/services/__tests__/log.test.ts`) — the ring's head-shift can carry the
  // view to the end on its own, so this test alone would pass with the signal dead.
  const ringLine = (i: number) => `ring-${String(i).padStart(4, '0')} entry`;
  for (let i = 0; i <= LOG_MAX_LINES; i++) ui.services.pushLog(ringLine(i));
  await settle();
  await ui.press('L');
  // The window opens on the newest kept line, at the end.
  expect(ui.backend.lastFrame).toContain(ringLine(LOG_MAX_LINES));
  // One more line arrives while the person rests at the end — capped or not, the
  // newest line is on screen without a key.
  ui.services.pushLog(ringLine(LOG_MAX_LINES + 1));
  await settle();
  expect(ui.backend.lastFrame).toContain(ringLine(LOG_MAX_LINES + 1));
  ui.app.unmount();
}, 60_000);

test('an entry with a newline is one row, and the count counts it as one', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 22);
  // The first entry breaks across two source lines; every entry still draws one row.
  ui.services.pushLog('log-000 first\nsecond');
  for (let i = 1; i < 40; i++) ui.services.pushLog(logEntry(i));
  await settle();
  await ui.press('L');
  await ui.press('home');
  const frame = ui.backend.lastFrame;
  // The break is cut to a space: both halves on the entry's own row…
  expect(frame).toMatch(/log-000 first second/);
  // …and the rows on screen are still one per entry: the counter's `1–R` counts
  // exactly the stamped rows the window draws.
  const rows = frame.split('\n').filter((r) => /\d\d:\d\d:\d\d log-/.test(r)).length;
  expect(frame).toContain(`Log · 1–${rows} of 40`);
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

// Plugins whose keycaps break the contract: one THROWS, one answers garbage (entries
// that are not strings), one answers strings that name no key the host binds. None
// takes the help down with it, none adds a row — and each is named in the log, once,
// from its first ask however often the hook is asked again.
const throwingGuest = (make: any) => make('throws', {
  name: 'throws',
  keys: { boom: 'z' },
  entry: ['boom'],
  usesCache: false,
  keycaps: () => { throw new Error('kaboom'); },
});
const garbageGuest = (make: any) => make('garbage', {
  name: 'garbage',
  keys: { junk: 'Z' },
  entry: ['junk'],
  usesCache: false,
  keycaps: () => [42, { cap: 'B' }, 'notacapstring', ''] as unknown as string[],
});
const noKeyGuest = (make: any) => make('nokey', {
  name: 'nokey',
  keys: { junk: 'Z' },
  entry: ['junk'],
  usesCache: false,
  keycaps: () => ['notacapstring'] as unknown as string[],
});
const badHintGuests = (make: any) => [throwingGuest(make), garbageGuest(make), noKeyGuest(make)];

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
  expect(rows.join('\n')).toContain('more keys appear on their own screens · these are from the screen beneath');
  await ui.press('escape');

  // On its own screen its answers are the rows — exactly them.
  await ui.press('B');
  await openHelp(ui);
  rows = helpRows(ui.backend.lastFrame, width);
  expect(pluginRows(rows)).toEqual(['B board', 't tags']);
  expect(rows.join('\n')).toContain('more keys appear on their own screens · these are from the screen beneath');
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

// ─── A broken keycaps says so from its first use ──────────────────────────────
// The footer's draw, the `x` flush gate, a surface's mount and the help's snapshot all
// ask the seam, and one guard stands behind all of them: whatever asks FIRST, a hook
// that throws or answers garbage is named in the log once per plugin — never one line
// per redraw.

// The log's word on a plugin's keycaps: the line the house register stamps
// (`[plugin] keycaps failed: …`), one per plugin however many asks.
const keycapLines = (ui: { services: unknown }) =>
  ((ui.services as { log: { read: () => string[] } }).log.read()).filter((l) => l.includes('] keycaps failed'));

test('a keycaps that throws is named in the log from its first use — with no help opened', async () => {
  const ui = await bootApp(new ScriptedModel(), 120, 30, (make: any) => [throwingGuest(make)]);
  await settle();
  // The footer has drawn, the help is nowhere open — and the hook's trouble is already
  // in the log, in the register a `chatContext` failure takes.
  expect(ui.backend.lastFrame).not.toContain('╭─ Help');
  expect(keycapLines(ui)).toEqual([expect.stringMatching(/\[throws\] keycaps failed: kaboom$/)]);
  ui.app.unmount();
});

test('one line per plugin — however many redraws ask again, and the help adds none', async () => {
  const ui = await bootApp(new ScriptedModel(), 120, 30, badHintGuests);
  await settle();
  // Renders come by the dozen: an open modal, a closed one, keys that act on nothing.
  for (let i = 0; i < 5; i++) { await ui.press('L'); await ui.press('L'); }
  await ui.press('escape');
  await settle();
  expect(keycapLines(ui).length).toBe(3);
  // The help's snapshot asks the same seam through the same guard: it gathers nothing
  // new. (Its own pins — the rows behind — are above.)
  await openHelp(ui);
  await ui.press('escape');
  await settle();
  expect(keycapLines(ui).length).toBe(3);
  ui.app.unmount();
});

test('a garbage answer is a contract violation the same — named once, in the same register', async () => {
  const ui = await bootApp(new ScriptedModel(), 120, 30,
    (make: any) => [garbageGuest(make), noKeyGuest(make), make('clean', {
      name: 'clean',
      keys: { hi: 'h' },
      entry: ['hi'],
      usesCache: false,
      keycaps: () => ['h hello'],
    })]);
  await settle();
  // A string that names no key the host binds is garbage whatever its shape; an entry
  // that is not a string is garbage outright. Each cause is named as it is found, and
  // an answer the key map stands behind is never named.
  expect(keycapLines(ui)).toEqual([
    expect.stringMatching(/\[garbage\] keycaps failed: hint 1 is not a string \(number\)$/),
    expect.stringMatching(/\[nokey\] keycaps failed: hint 1 names no key \(notacapstring\)$/),
  ]);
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

test('over the diff, `?` opens the viewer\'s mini key dialog with its whole table', async () => {
  const root = scratchTree();
  const width = 160;
  const ui = await bootApp(new ScriptedModel(), width, 46, undefined, { shell: { roots: [root] } }, { startDir: root });
  await ui.press('F');
  await ui.type('/diff');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('diff · 1 file'));
  // `?` is the viewer's own door: the mini key dialog over the panel, listing the
  // viewer's table — one `cap  label` row each, its fixed close spelled `Esc`.
  await ui.press('?');
  await settle();
  const frame = ui.backend.lastFrame;
  expect(frame).toContain('╭─ Keys');
  expect(frame).toMatch(/↑↓\s+file/);
  expect(frame).toMatch(/\[\]\s+change/);
  expect(frame).toMatch(/m\s+reviewed/);
  expect(frame).toMatch(/s\s+one file/);
  expect(frame).toMatch(/d\s+source/);
  expect(frame).toMatch(/f\s+full/);
  expect(frame).toMatch(/Esc\s+close/);
  expect(frame).not.toContain('more keys appear on their own screens');
  // Esc closes the dialog; the viewer stays on screen.
  await ui.press('escape');
  await settle();
  expect(ui.backend.lastFrame).not.toContain('╭─ Keys');
  expect(ui.backend.lastFrame).toContain('diff · 1 file');
  ui.app.unmount();
});

// ─── The help over a screen's own fixed keys ─────────────────────────────────
// A screen's editing keys are FIXED keys — not bindings — and drawn as they are. A
// filter bar names exactly these (`←→ field`, `⏎ choose`, `⌫ clear`): the help lists
// them where they act, on the screen beneath.

// A guest whose screen is a filter bar: `f` puts the keyboard on it, and the bar's own
// editing keys act by themselves — left/right walk its fields, Backspace clears, Enter
// chooses, `s` opens the saved sets — with no key map behind any of them. The rows are
// proven by pressing them: a row's honesty is the handler's, not the filter's.
const filterBarGuest = (state: { bar?: boolean; field?: number; cleared?: boolean; chosen?: boolean; saved?: boolean }) => (make: any) => [make('filters', {
  name: 'filters',
  keys: { openBar: 'f' },
  entry: ['openBar'],
  usesCache: false,
  keycaps: () => (state.bar ? ['←→ field', '⏎ choose', '⌫ clear', 's saved sets'] : []),
  components: {
    furniture: (api: any) => function Furniture() {
      api.host.useInputHandler({
        mode: 'consume',
        priority: (ui: { cmdOpen?: boolean }) => (ui.cmdOpen ? 0 : 10),
        handler: (key: { name?: string }, ui: { cmdOpen?: boolean }) => {
          if (ui.cmdOpen) return false;
          if (key.name === 'f' && !state.bar) { state.bar = true; api.host.notify(); return true; }
          if (!state.bar) return false;
          if (key.name === 'left' || key.name === 'right') {
            state.field = Math.max(0, (state.field ?? 0) + (key.name === 'right' ? 1 : -1));
            api.host.notify();
            return true;
          }
          if (key.name === 'backspace') { state.cleared = true; api.host.notify(); return true; }
          if (key.name === 'return') { state.chosen = true; api.host.notify(); return true; }
          if (key.name === 's') { state.saved = true; api.host.notify(); return true; }
          return false;
        },
      });
      return null;
    },
    view: (api: any) => function View() {
      return api.ui.h(api.ui.Text, null, `FILTERS bar=${state.bar ? 'on' : 'off'} field=${state.field ?? 0}${state.cleared ? ' cleared' : ''}${state.chosen ? ' chosen' : ''}${state.saved ? ' saved' : ''}`);
    },
  },
})];

test('the help admits the fixed keys a screen names — the bar\'s arrows and ⌫', async () => {
  const width = 120;
  const state: { bar?: boolean } = {};
  const ui = await bootApp(new ScriptedModel(), width, 50, filterBarGuest(state));
  // On the start screen the bar has no keyboard and the plugin answers nothing: none
  // of its rows is listed — a fixed key on any other screen is an instruction to nothing.
  await openHelp(ui);
  let rows = helpRows(ui.backend.lastFrame, width);
  const homeKeys = between(rows, 'Keys — anywhere', ['Commands —']).join('\n');
  expect(homeKeys).not.toMatch(/field/);
  expect(homeKeys).not.toMatch(/⌫/);
  await ui.press('escape');

  // On the bar its fixed keys are the rows — drawn as they are, with no binding behind
  // them. `s saved sets` keeps its row through the key map: a binding draws `s` (the
  // diff viewer's `s`), and a cap the key map draws is admitted on its own.
  await ui.press('f');
  await openHelp(ui);
  rows = helpRows(ui.backend.lastFrame, width);
  expect(pluginRows(rows)).toEqual(['←→ field', '⏎ choose', '⌫ clear', 's saved sets']);
  await ui.press('escape');

  // The rows are instructions the bar obeys: ←/→ walk its fields, ⌫ clears, ⏎ chooses.
  expect(ui.backend.lastFrame).toContain('field=0');
  await ui.press('right');
  expect(ui.backend.lastFrame).toContain('field=1');
  await ui.press('backspace');
  expect(ui.backend.lastFrame).toContain('cleared');
  await ui.press('return');
  expect(ui.backend.lastFrame).toContain('chosen');
  ui.app.unmount();
});
