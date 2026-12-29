// The `?` mini key dialog, end to end: the sessions picker opens it on an empty
// filter, Esc returns to the picker, and `?` typed into a non-empty filter filters
// instead of opening the dialog.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle } from './helpers/scripted';
import { nativeFetch } from './helpers/test-setup.ts';

const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });
const dirOf = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fa-keyhelp-e2e-'));

async function boot(dir: string, ...answers: string[]) {
  const model = new ScriptedModel();
  model.script(...answers.map((text) => [{ text }]));
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir } });
  const ask = async (q: string) => { await ui.type(q); await ui.press('return'); await settle(20); };
  const chord = async (name: string) => { ui.backend.press({ name, ctrl: true }); await settle(); };
  return { ui, model, ask, chord };
}

test('? on the sessions picker opens the mini key dialog; Esc returns to the picker; `?` types into a non-empty filter', async () => {
  const dir = dirOf();
  const t = await boot(dir, 'first answer');
  await t.ui.press('F');
  await t.ask('question');
  await t.chord('s');
  let frame = t.ui.backend.lastFrame!;
  expect(frame).toContain('Sessions · all');

  // `?` on the empty filter opens the dialog, listing the picker's whole table.
  await t.ui.press('?');
  frame = t.ui.backend.lastFrame!;
  expect(frame).toContain('Keys');
  expect(frame).toMatch(/\^x\s+delete/);
  expect(frame).toMatch(/\^a\s+archive/);
  expect(frame).toContain('Esc close');

  // Esc closes the dialog and leaves the picker on screen.
  await t.ui.press('escape');
  frame = t.ui.backend.lastFrame!;
  expect(frame).not.toContain('╭─ Keys');
  expect(frame).toContain('Sessions · all');

  // With text in the filter, `?` is a character of the filter, not the dialog.
  await t.ui.type('q');
  frame = t.ui.backend.lastFrame!;
  expect(frame).toContain('filter ❯ q');
  expect(frame).not.toContain('╭─ Keys');
  await t.ui.press('?');
  frame = t.ui.backend.lastFrame!;
  expect(frame).toContain('filter ❯ q?');
  expect(frame).not.toContain('╭─ Keys');
  t.ui.app.unmount();
});

test('? on the chat composer opens the key dialog only while the field is empty', async () => {
  const model = new ScriptedModel();
  const ui = await bootApp(model, 100, 28);
  await ui.press('F');
  await ui.type('draft');
  await ui.press('?');
  // With a draft the character is the field's: no dialog.
  expect(ui.backend.lastFrame).toContain('❯ draft?');
  expect(ui.backend.lastFrame).not.toContain('╭─ Keys');
  // An empty field opens the chat's own table; Esc closes it and leaves the chat.
  for (let i = 0; i < 6; i++) await ui.press('backspace');
  await ui.press('?');
  let frame = ui.backend.lastFrame!;
  expect(frame).toContain('╭─ Keys');
  expect(frame).toMatch(/↑↓\s+history/);
  expect(frame).toMatch(/\/\s+commands/);
  await ui.press('escape');
  frame = ui.backend.lastFrame!;
  expect(frame).not.toContain('╭─ Keys');
  expect(frame).toContain('Ask anything.');
  ui.app.unmount();
});

test('? over the help modal opens the mini key dialog and Esc steps back', async () => {
  const model = new ScriptedModel();
  const ui = await bootApp(model, 100, 28);
  await ui.type(':help');
  await ui.press('return');
  await settle();
  expect(ui.backend.lastFrame).toContain('╭─ Help');
  await ui.press('?');
  await settle();
  expect(ui.backend.lastFrame).toContain('╭─ Keys');
  expect(ui.backend.lastFrame).toMatch(/PgUp\/PgDn\s+or the wheel scroll/);
  // Esc closes the dialog, the help stays; a second Esc closes help.
  await ui.press('escape');
  await settle();
  expect(ui.backend.lastFrame).not.toContain('╭─ Keys');
  expect(ui.backend.lastFrame).toContain('╭─ Help');
  await ui.press('escape');
  await settle();
  expect(ui.backend.lastFrame).not.toContain('╭─ Help');
  ui.app.unmount();
});

// A guest screen: its keycaps stay non-empty while `on()` says so, which keeps the
// terminal divided beside the chat, and its own keys component is a no-op for every
// key. Used to open `:help` off the plugin side while the chat is open.
function guestSurface(opts: { on: () => boolean }) {
  let host: { notify: () => void } | null = null;
  const make = (mk: (name: string, shape: Record<string, unknown>) => unknown) => [mk('boards', {
    name: 'boards',
    keycaps: () => (opts.on() ? ['c card'] : []),
    components: {
      keys: (api: { host: { notify: () => void; useInputHandler: (o: unknown) => void } }) => function Keys() {
        host = api.host;
        api.host.useInputHandler({ mode: 'consume', priority: () => 50, handler: (key: { name?: string }) => key.name === 'z' });
        return null;
      },
      view: (api: { ui: { h: (...a: unknown[]) => unknown; Box: unknown; Text: unknown } }) => function View() {
        return api.ui.h(api.ui.Box, { width: 10, height: 1 }, api.ui.h(api.ui.Text, null, 'BOARD-SURFACE'));
      },
    },
  })];
  return { make, host: () => host };
}

test('? with the chat open and holding keys over the help modal opens no hidden dialog', async () => {
  let up = true;
  const g = guestSurface({ on: () => up });
  const ui = await bootApp(new ScriptedModel(), 160, 40, g.make as never, {}, { chatMode: 'full' });
  await ui.press('F');
  // The board divides the terminal: hand the keys to the plugin side, open `:help`
  // there, then give them back to the chat.
  const ctrlRight = async () => { ui.backend.press({ name: ']', ctrl: true }); await settle(); };
  await ctrlRight();
  await ui.press(':');
  await ui.type('help');
  await ui.press('return');
  await settle();
  await ctrlRight();
  // The board goes down, the chat takes the terminal, the help stays up and the chat
  // holds the keys.
  up = false;
  g.host()?.notify();
  await settle();
  expect(ui.backend.lastFrame).toContain('╭─ Help');

  // `?` is a character of the field while the help reads on: no key dialog opens
  // behind the help's copy of the frame.
  await ui.press('?');
  await settle();
  expect(ui.backend.lastFrame).toContain('╭─ Help');
  expect(ui.backend.lastFrame).not.toContain('╭─ Keys');
  // The next character reaches the field too — no swallow branch ate it.
  await ui.type('x');
  await settle();
  expect(ui.backend.lastFrame).not.toContain('╭─ Keys');
  // Esc closes the help; what was typed stays in the field, and no dialog appears.
  await ui.press('escape');
  await settle();
  expect(ui.backend.lastFrame).not.toContain('╭─ Help');
  expect(ui.backend.lastFrame).not.toContain('╭─ Keys');
  expect(ui.backend.lastFrame).toContain('❯ ?x');
  ui.app.unmount();
});
