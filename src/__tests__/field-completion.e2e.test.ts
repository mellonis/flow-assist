// Completion in the chat's field and the `:` line beyond a command's NAME: the shell's
// directory on the hint row in `!` mode, a path completed there, a command's argument
// from its declared values. chat.e2e.test.ts covers the `/command` name itself,
// commandline.e2e.test.ts the `:` line's own inline drawing.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const rootDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-field-complete-')));
// A real process finishes on its own clock, not the test backend's (see shell.e2e.test.ts).
const settleUntil = async (cond: () => boolean, ms = 3000) => settleUntilShared(cond, { ms });
type Ui = Awaited<ReturnType<typeof bootApp>>;
const rows = (ui: Ui) => ui.backend.lastFrame.split('\n');
// The field's row: the last row carrying the prompt glyph of the mode.
const fieldRow = (ui: Ui, glyph = '❯ ') => rows(ui).filter((r) => r.includes(glyph)).at(-1) ?? '';
const short = (p: string) => p.replace(os.homedir(), '~');

async function bang(ui: Ui, cmd: string) {
  await ui.type(`!${cmd}`);
  await ui.press('return');
  await settleUntil(() => !ui.backend.lastFrame.includes('Esc stops'));
}
// Out of a shell-mode field with text: one Esc clears it, the next leaves the mode.
const leaveShell = (ui: Ui) => ui.press('escape', 'escape');

test('shell mode shows the directory on the hint row and follows !cd', async () => {
  const root = rootDir();
  fs.mkdirSync(path.join(root, 'sub'));
  const ui = await bootApp(new ScriptedModel(), root.length + 80, 32, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  // The normal field says nothing about the shell.
  expect(ui.backend.lastFrame).not.toContain(`${short(root)} · `);
  await ui.type('!');
  expect(ui.backend.lastFrame).toContain(`${short(root)} · ⇥ path`);
  // It stays while a command is typed — that is the point.
  await ui.type('ls -la');
  expect(ui.backend.lastFrame).toContain(`${short(root)} · ⇥ path`);
  await ui.press('escape'); // clears the field, keeps the mode
  await ui.press('escape'); // leaves the mode
  expect(ui.backend.lastFrame).not.toContain(`${short(root)} · `);
  // `!cd` moves it, and `!!` mode reads the same directory.
  await bang(ui, 'cd sub');
  await ui.type('!!');
  expect(ui.backend.lastFrame).toContain(`${short(path.join(root, 'sub'))} · ⇥ path`);
  ui.app.unmount();
}, 15_000);

test('a long directory is cut from the left, keeping its tail', async () => {
  const root = rootDir();
  const deep = path.join(root, 'a-rather-long-directory-name', 'and-another-one-under-it', 'leaf');
  fs.mkdirSync(deep, { recursive: true });
  const ui = await bootApp(new ScriptedModel(), 60, 24, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  await bang(ui, 'cd a-rather-long-directory-name/and-another-one-under-it/leaf');
  await ui.type('!');
  const row = rows(ui).find((r) => r.includes('⇥ path'))!;
  expect(row).toMatch(/…[^ ]*\/leaf · ⇥ path/);
  ui.app.unmount();
}, 15_000);

test('Tab completes a path in shell mode: a unique match whole, a directory with a slash, several in turn — never one outside the roots', async () => {
  const root = rootDir();
  const elsewhere = rootDir();
  for (const d of ['sub', 'alpha', 'apple', '.hidden']) fs.mkdirSync(path.join(root, d));
  fs.writeFileSync(path.join(root, 'a.txt'), '');
  fs.symlinkSync(elsewhere, path.join(root, 'out')); // a link that leads out of the root
  const ui = await bootApp(new ScriptedModel(), root.length + 80, 32, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  const field = () => fieldRow(ui, '! ');

  // A unique match: the rest is offered inline, Tab fills it in, a directory ends in `/`.
  await ui.type('!cd su');
  expect(field()).toContain('! cd sub/');
  await ui.press('tab');
  expect(field()).toContain('! cd sub/');
  expect(field()).not.toContain('⇥');
  await leaveShell(ui);

  // Several: a list opens with the first selected and offered inline; ↓ moves the
  // selection, Tab takes it.
  await ui.type('!ls a');
  expect(field()).toContain('! ls a.txt');
  expect(ui.backend.lastFrame).toContain('alpha/');
  expect(ui.backend.lastFrame).toContain('apple/');
  await ui.press('down');
  expect(field()).toContain('! ls alpha/');
  await ui.press('down', 'down');
  expect(field()).toContain('! ls a.txt');
  await ui.press('up');
  expect(field()).toContain('! ls apple/');
  await ui.press('tab');
  expect(field()).toContain('! ls apple/');
  expect(ui.backend.lastFrame).not.toContain('alpha/');
  await leaveShell(ui);

  // Hidden entries only when the word starts with a dot.
  await ui.type('!ls ');
  expect(field()).not.toContain('.hidden');
  await ui.type('.');
  expect(field()).toContain('! ls .hidden/');
  // The one offered row opens the list, so its Esc closes the list first.
  await ui.press('escape');
  await leaveShell(ui);

  // A link out of the roots is not offered, nor is the parent directory.
  await ui.type('!ls o');
  expect(field()).toContain('! ls o');
  expect(field()).not.toContain('out');
  await ui.press('tab');
  expect(field()).toContain('! ls o');
  expect(field()).not.toContain('out');
  await leaveShell(ui);
  await ui.type('!ls ../');
  await ui.press('tab');
  expect(field()).toContain('! ls ../');
  expect(field()).not.toContain('⇥');
  await leaveShell(ui);

  // The completed `cd` runs as any command does, and the directory follows.
  await ui.type('!cd su');
  await ui.press('tab');
  await ui.press('return');
  await settleUntil(() => !ui.backend.lastFrame.includes('Esc stops'));
  await ui.type('!');
  expect(ui.backend.lastFrame).toContain(`${short(path.join(root, 'sub'))} · ⇥ path`);
  ui.app.unmount();
  fs.rmSync(elsewhere, { recursive: true, force: true });
}, 20_000);

test('a path\'s rows name the segment being chosen; Tab still inserts the full path', async () => {
  const root = rootDir();
  for (const d of ['ports/dpa', 'ports/frontend-packages']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const ui = await bootApp(new ScriptedModel(), root.length + 80, 32, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  await ui.type('/cd ports/');
  // The panel names each row by the segment being chosen — no row repeats the typed
  // stem, and the line keeps it. Rows as the chat's box carries them: inside its frame.
  const inside = rows(ui).map((r) => r.split('│')[1] ?? r).map((r) => r.trim());
  expect(fieldRow(ui)).toContain('/cd ports/');
  expect(inside).toContain('dpa/');
  expect(inside).toContain('frontend-packages/');
  expect(inside).not.toContain('ports/dpa/');
  // Tab inserts the candidate whole: the line reads the full path afterwards.
  await ui.press('tab');
  expect(fieldRow(ui)).toContain('/cd ports/dpa/');
  ui.app.unmount();
}, 20_000);

test('/cd completes to directories only, moves the shell like !cd, and /cd - goes back', async () => {
  const root = rootDir();
  fs.mkdirSync(path.join(root, 'sub'));
  fs.mkdirSync(path.join(root, 'subdir2'));
  fs.writeFileSync(path.join(root, 'sub.txt'), '');
  const ui = await bootApp(new ScriptedModel(), root.length + 80, 32, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  const field = () => fieldRow(ui);

  // Only the two directories are offered — never the file of a similar name.
  await ui.type('/cd su');
  expect(field()).toContain('❯ /cd sub');
  expect(ui.backend.lastFrame).toContain('subdir2/');
  expect(ui.backend.lastFrame).not.toContain('sub.txt');
  await ui.press('tab');
  expect(field()).toContain('❯ /cd sub/');
  await ui.press('return');
  await settle(4);
  expect(ui.backend.lastFrame).toContain(`now in ${path.join(root, 'sub')}`);
  await ui.type('!');
  expect(ui.backend.lastFrame).toContain(`${short(path.join(root, 'sub'))} · ⇥ path`);
  await leaveShell(ui);

  // `/cd -` returns to where it was before.
  await ui.type('/cd -');
  await ui.press('return');
  await settle(4);
  expect(ui.backend.lastFrame).toContain(`now in ${root}`);
  await ui.type('!');
  expect(ui.backend.lastFrame).toContain(`${short(root)} · ⇥ path`);
  await leaveShell(ui);

  // Refused outside the roots, the roots named; the directory does not move.
  await ui.type('/cd /');
  await ui.press('return');
  await settle(4);
  expect(ui.backend.lastFrame).toContain('outside the configured roots');
  expect(ui.backend.lastFrame).toContain(root);
  await ui.type('!');
  expect(ui.backend.lastFrame).toContain(`${short(root)} · ⇥ path`);
  ui.app.unmount();
});

test('/cd offers the directories the session has walked, newest first, and takes the one picked whole', async () => {
  const root = rootDir();
  fs.mkdirSync(path.join(root, 'sub'));
  fs.mkdirSync(path.join(root, 'other'));
  const ui = await bootApp(new ScriptedModel(), root.length + 80, 32, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  for (const to of ['sub', 'other']) {
    await ui.type(`/cd ${path.join(root, to)}`); // absolute: the shell is not at root by now
    await ui.press('return');
    await settle(4);
  }
  await ui.type('/cd ');
  const frame = ui.backend.lastFrame;
  const at = (t: string) => frame.split('\n').findIndex((r) => r.includes(t));
  expect(at('other/')).toBeGreaterThan(-1);
  expect(at('other/')).toBeLessThan(at('sub/')); // the walk's order, newest first
  // A Tab takes the newest walk — the WHOLE path under the drawn name.
  await ui.press('tab');
  expect(fieldRow(ui)).toContain(`❯ /cd ${path.join(root, 'other')}`);
  ui.app.unmount();
});

test('/cd completes and accepts a directory name with a space', async () => {
  const root = rootDir();
  fs.mkdirSync(path.join(root, 'a b'));
  const ui = await bootApp(new ScriptedModel(), root.length + 80, 32, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  const field = () => fieldRow(ui);

  await ui.type('/cd a');
  expect(field()).toContain('❯ /cd a\\ b');
  await ui.press('tab');
  expect(field()).toContain('❯ /cd a\\ b/');
  await ui.press('return');
  await settle(4);
  // Tab-completed and accepted — not refused as "not a directory" because the
  // backslash it offered was never unescaped.
  expect(ui.backend.lastFrame).toContain(`now in ${path.join(root, 'a b')}`);
  expect(ui.backend.lastFrame).not.toContain('is not a directory');
  ui.app.unmount();
});

test('/notes and /mode complete their argument: `/notes ` offers step, `/notes o` open, `/mode ` walks the two', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 24);
  await ui.press('F');
  const field = () => fieldRow(ui);

  await ui.type('/notes ');
  expect(field()).toContain('❯ /notes step');
  expect(ui.backend.lastFrame).toContain('open');
  await ui.press('tab');
  expect(field()).toContain('❯ /notes step');
  // The line holds the taken word whole — its only candidate, so no list — and ⏎
  // runs the line.
  await ui.press('return');
  // The command ran with the completed word: no error, the mode said.
  expect(ui.backend.lastFrame).not.toContain('⚠');
  expect(field()).not.toContain('/notes');

  await ui.type('/notes o');
  expect(field()).toContain('❯ /notes open');
  await ui.press('tab');
  expect(field()).toContain('❯ /notes open');
  expect(field()).not.toContain('⇥');
  // The held word takes the list away; the one Esc clears the field.
  await ui.press('escape');

  await ui.type('/mode ');
  expect(field()).toContain('❯ /mode panel');
  const seen: string[] = [];
  for (let i = 0; i < 3; i++) { seen.push(field().match(/❯ \/mode (\S+)/)![1]!); await ui.press('down'); }
  expect(seen).toEqual(['panel', 'full', 'panel']);
  // A typed prefix narrows the list. The first Esc closes the list, the second clears.
  await ui.press('escape', 'escape');
  await ui.type('/mode f');
  expect(field()).toContain('❯ /mode full');
  ui.app.unmount();
});

test('/model completes within the conversation\'s provider: the other provider\'s ids are offered as refs, never as bare ids', async () => {
  // Two records: the marked-default one and `second`. The session is switched to
  // `second/big`, so its scope is `second` — the setter refuses a bare id of another
  // provider's catalogue, and the list must not offer one.
  const ai = {
    providers: {
      default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' }, coder: {} } },
      second: { wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { big: {} } },
    },
    toolLoading: 'all',
  };
  const ui = await bootApp(new ScriptedModel(), 100, 24, undefined, { ai });
  await ui.press('F');
  const field = () => fieldRow(ui);
  await ui.type('/model second/big');
  await ui.press('return');
  await settle(4);
  // The scope's own row completes as the bare id.
  await ui.type('/model b');
  expect(field()).toContain('❯ /model big');
  // The first Esc closes the held offer, the second clears the field.
  await ui.press('escape', 'escape');
  // A bare id of the other provider's catalogue is no candidate: the row is the ref.
  await ui.type('/model c');
  expect(field()).toContain('❯ /model c');
  ui.app.unmount();
}, 15_000);

test('/resume completes to the saved sessions, their titles said beside the number', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'hi back' }], [{ text: 'sure' }]);
  const ui = await bootApp(model, 100, 24);
  await ui.press('F');
  await ui.type('hello there');
  await ui.press('return');
  await settle(20);
  await ui.type('/clear');
  await ui.press('return');
  await settle(4);
  await ui.type('tell me more');
  await ui.press('return');
  await settle(20);
  await ui.type('/clear');
  await ui.press('return');
  await settle(4);

  const field = () => fieldRow(ui);
  await ui.type('/resume ');
  // Newest first: the number is the word, the title is said beside it.
  expect(field()).toContain('❯ /resume 1 tell me more');
  expect(ui.backend.lastFrame).toMatch(/2 +hello there/);
  await ui.press('down');
  // The selected row is the one offered inline, its title following the caret cell.
  expect(field()).toMatch(/❯ \/resume 2 {1,2}hello there/);
  await ui.press('tab');
  // Taken: the field holds the whole word — its only candidate, so it is listless.
  expect(field()).toMatch(/❯ \/resume 2/);
  await ui.press('return');
  await settle(4);
  expect(ui.backend.lastFrame).toContain('hello there');
  expect(ui.backend.lastFrame).toContain('hi back');
  ui.app.unmount();
});

test('a plugin command declares the values of its argument and the `:` line completes them', async () => {
  const got: string[] = [];
  const guests = (make: any) => [make('boards', {
    name: 'boards',
    commands: [{ name: 'open', usage: 'open <what>', minArgs: 1, maxArgs: 1, description: 'Open a thing', values: ['board', 'card'], run: (_ctx: unknown, arg: string) => { got.push(arg); } }],
  })];
  const ui = await bootApp(new ScriptedModel(), 100, 24, guests);
  const line = () => rows(ui).findLast((r) => /^\s*:(\s|$)/.test(r)) ?? '';
  await ui.press(':');
  await ui.type('open ');
  expect(line()).toContain(': open board');
  expect(rows(ui).some((r) => /^\s*card\b/.test(r.trim()) || r.includes(' card'))).toBe(true);
  await ui.type('c');
  expect(line()).toContain(': open card');
  await ui.press('tab');
  expect(line()).toContain(': open card');
  await ui.press('return');
  await settle();
  expect(got).toEqual(['card']);
  ui.app.unmount();
});
