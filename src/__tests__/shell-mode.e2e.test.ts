// Shell MODE — `!` on an empty field switching the prompt, not being typed (Claude
// Code's bash mode). shell.e2e.test.ts covers the shell command itself (timeout,
// directory, session persistence, run_command's own y/n path); this file covers only
// the mode: entering, leaving, and that it changes nothing about what already ran.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
import { hostColour } from './helpers/palette';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rootDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-shell-mode-')));
// A real process finishes on its own clock, not the test backend's (see shell.e2e.test.ts).
const settleUntil = async (cond: () => boolean, ms = 3000) => settleUntilShared(cond, { ms });

// The style of the cell where `text` starts (plus `offset` cells) — see chat.e2e.test.ts.
function styleAt(backend: { lastBuffer: any; lastFrame: string }, text: string, offset = 0) {
  const rows = backend.lastFrame.split('\n');
  const y = rows.findIndex((r) => r.includes(text));
  if (y < 0) throw new Error(`"${text}" is not on screen:\n${backend.lastFrame}`);
  return backend.lastBuffer.get(rows[y]!.indexOf(text) + offset, y).style as { fg?: string; bg?: string; bold?: boolean; dim?: boolean };
}

async function boot(model: ScriptedModel, root: string) {
  const ui = await bootApp(model, 110, 32, undefined, { fs: { roots: [root] } });
  await ui.press('F');
  return ui;
}

test('`!` on an empty field enters shell mode — `! ` in the shell colour, no `!` inside the text — running it spends no model turn, then the prompt is `❯ ` again', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  const ui = await boot(model, root);

  await ui.type('!');
  // The glyph switched and the `!` itself never landed in the field's text.
  expect(ui.backend.lastFrame).toContain('! ');
  expect(ui.backend.lastFrame).not.toMatch(/❯\s*!/);
  expect(styleAt(ui.backend, '! ').fg).toBe(hostColour('dark', 'chat', 'shell'));

  await ui.type('echo hi');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('✓'));
  const frame = ui.backend.lastFrame;
  expect(frame).toContain('! echo hi');
  expect(frame).toContain('✓');
  // The command's own text already contains "hi" — a click opens the block to
  // check the OUTPUT actually printed, not just the command naming it. The row
  // clicked is the record's own (`! echo hi ·`): the where note names the command text
  // in the session title above it now (the old truth: the record row was the first row
  // naming the command, and `findIndex` on "echo hi" reached it).
  const row = ui.backend.lastFrame.split('\n').findIndex((r) => r.includes('! echo hi ·'));
  ui.backend.mouse('down', 12, row);
  ui.backend.mouse('up', 12, row);
  await settle(6);
  expect(ui.backend.lastFrame).toContain('│ hi');
  expect(model.requests).toHaveLength(0); // no turn spent — same as the legacy `!command`
  // The result's `! ` gutter marker shares the shell-mode prompt's colour only while
  // it runs; once it exits 0 it turns the `ok` colour. The cell is read on the record's
  // row — `│ ! echo hi`, the bar of the block it is in — since the where note carries
  // the title's `! echo hi` above it now (the old truth: `! echo hi` first matched the
  // record row, the only row naming the command).
  expect(styleAt(ui.backend, '│ ! echo hi', 2).fg).toBe(hostColour('dark', 'chat', 'ok'));

  // Back to the normal prompt: one command per `!`. The command's own block keeps
  // its `! ` mark for good — the only one left is that one, not a stray second copy
  // of the mode's own prompt.
  expect(ui.backend.lastFrame).toContain('❯ ');
  // The where note names the session's title — its `! echo hi` sits in the title's
  // quotes and is not a row of the conversation (the old truth: no other row carried
  // `! ` at all). The conversation's own rows: the mark there is the record's one.
  const bangRows = ui.backend.lastFrame.split('\n').filter((r) => r.includes('! ') && !r.includes('", last '));
  expect(bangRows).toHaveLength(1);
  expect(bangRows[0]).toContain('! echo hi');
  ui.app.unmount();
});

test('Backspace on an empty shell-mode field leaves the mode; with text typed, Backspace deletes a character and stays in the mode', async () => {
  const root = rootDir();
  const ui = await boot(new ScriptedModel(), root);

  await ui.type('!');
  expect(ui.backend.lastFrame).toContain('! ');
  await ui.press('backspace'); // nothing to delete — leaves the mode instead
  expect(ui.backend.lastFrame).toContain('❯ ');
  expect(ui.backend.lastFrame).not.toContain('! ');

  await ui.type('!ec');
  expect(ui.backend.lastFrame).toContain('! ec');
  await ui.press('backspace'); // now there IS something to delete
  expect(ui.backend.lastFrame).toContain('! e');
  expect(ui.backend.lastFrame).not.toContain('! ec');
  expect(ui.backend.lastFrame).not.toContain('❯ '); // still in shell mode
  ui.app.unmount();
});

test('Esc on an empty shell-mode field leaves the mode before the usual double-Esc exit arms', async () => {
  const root = rootDir();
  const ui = await boot(new ScriptedModel(), root);

  await ui.type('!');
  expect(ui.backend.lastFrame).toContain('! ');
  await ui.press('escape');
  // Left the mode, not armed for exit — the chat is still open and unarmed.
  expect(ui.backend.lastFrame).toContain('❯ ');
  expect(ui.backend.lastFrame).not.toContain('Esc again to exit');
  ui.app.unmount();
});

test('`!` typed after other text is just a character — the message still goes to the model as plain text', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Sure.' }]);
  const ui = await boot(model, rootDir());

  await ui.type('hi! there');
  expect(ui.backend.lastFrame).toContain('❯ hi! there'); // normal prompt the whole time
  await ui.press('return');
  await settle(14);
  expect(model.requests).toHaveLength(1);
  const sent = model.requests[0]!.messages as { role: string; content: unknown }[];
  expect(sent.find((m) => m.role === 'user' && m.content === 'hi! there')).toBeDefined();
  expect(ui.backend.lastFrame).toContain('Sure.');
  ui.app.unmount();
});

test('↑ recalling a previous `!` command shows it in shell mode', async () => {
  const root = rootDir();
  const ui = await boot(new ScriptedModel(), root);

  await ui.type('!echo hi');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('✓'));
  expect(ui.backend.lastFrame).toContain('✓');
  await ui.press('up');
  // Shown the way it was typed: shell mode on, `!` stripped from the text.
  expect(ui.backend.lastFrame).toContain('! echo hi');
  expect(ui.backend.lastFrame).not.toContain('!!echo hi');
  expect(ui.backend.lastFrame).not.toContain('❯ !echo hi');
  ui.app.unmount();
});

test('a shell-mode command refused while an answer is running stays refused, not queued — the mode holds so a retry hits the same refusal', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script([{ text: 'Thinking' }, { hold: true }, { text: ' done.' }]);
  const ui = await boot(model, root);

  await ui.type('a question');
  await ui.press('return');
  await settle(10); // the model is mid-answer, held

  await ui.type('!touch made.txt');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('still running');
  expect(ui.backend.lastFrame).not.toContain('queued');
  // Refused, not submitted — shell mode holds, exactly as the old `!command` in the
  // field held its `!` through a refusal.
  expect(ui.backend.lastFrame).toContain('! touch made.txt');

  // A retry hits the same refusal — the command was never handed to the model as a
  // plain queued message.
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('still running');
  expect(ui.backend.lastFrame).not.toContain('queued');

  model.release();
  await settle(20);
  await wait(100);
  expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(false);
  expect(model.requests).toHaveLength(1); // the question only — the command never reached the model
  ui.app.unmount();
});

test('`!` again on an empty shell-mode field steps to interactive mode — the prompt reads `‼`, and Backspace steps back down one level at a time', async () => {
  const root = rootDir();
  const ui = await boot(new ScriptedModel(), root);

  await ui.type('!');
  expect(ui.backend.lastFrame).toContain('! ');
  await ui.type('!'); // field still empty — the second bang steps up, not typed
  expect(ui.backend.lastFrame).toContain('‼');
  expect(styleAt(ui.backend, '‼').fg).toBe(hostColour('dark', 'chat', 'shell'));

  await ui.press('backspace'); // level 2 → 1, nothing to delete
  expect(ui.backend.lastFrame).toContain('! ');
  expect(ui.backend.lastFrame).not.toContain('‼');
  await ui.press('backspace'); // level 1 → 0
  expect(ui.backend.lastFrame).toContain('❯ ');
  ui.app.unmount();
});

test('Esc on an empty field steps the bang level back down one at a time, the same as Backspace, before the double-Esc exit arms', async () => {
  const root = rootDir();
  const ui = await boot(new ScriptedModel(), root);

  await ui.type('!');
  await ui.type('!'); // level 2
  expect(ui.backend.lastFrame).toContain('‼');

  await ui.press('escape'); // level 2 → 1, not armed
  expect(ui.backend.lastFrame).toContain('! ');
  expect(ui.backend.lastFrame).not.toContain('‼');
  expect(ui.backend.lastFrame).not.toContain('Esc again to exit');

  await ui.press('escape'); // level 1 → 0, still not armed
  expect(ui.backend.lastFrame).toContain('❯ ');
  expect(ui.backend.lastFrame).not.toContain('Esc again to exit');

  await ui.press('escape'); // level already 0 — this Esc arms the chat-wide exit
  expect(ui.backend.lastFrame).toContain('Esc again to exit');
  ui.app.unmount();
});

test('a shell negation pasted into shell mode runs plain, not interactively, and round-trips through ↑', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  const ui = await boot(model, root);

  await ui.type('!'); // shell mode
  ui.backend.paste('! true'); // a paste is never decoded into a level step
  await settle();
  expect(ui.backend.lastFrame).toContain('! ! true');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('✗'));
  // `! true` ran literally — negation flips `true`'s exit to 1 — not `true` handed to
  // an interactive program (inspecting the field's text for a leading `!` would force that instead).
  expect(ui.backend.lastFrame).toContain('✗ exit 1');
  expect(ui.backend.suspensions).toBe(0);
  expect(model.requests).toHaveLength(0);

  // ↑ recalls it the way it was typed: shell mode, the field showing `! true` whole —
  // the disambiguating space `encodeBangLine` adds is stripped back off.
  await ui.press('up');
  expect(ui.backend.lastFrame).toContain('! ! true');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.split('✗ exit 1').length > 2);
  expect(ui.backend.suspensions).toBe(0);
  ui.app.unmount();
});
