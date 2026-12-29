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
