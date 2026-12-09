// Where the chat's shell starts, through the real app: the app's own start directory
// (`shell.ts`, `shellCwd`/`startNote`) when it lies inside a configured root — a
// project of its own, `!pwd` running there, its AGENTS.md read, its session filed
// under its mirror — else the first root, with the chat saying so once. The test rig
// injects the start directory (`bootApp`'s `startDir`, `setStartDirForTests`); nothing
// in the app itself ever calls `process.chdir`.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { journalPath, projectHome } from '../assistant/sessions';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import { isSessionFile, listTree, sessionFiles } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const settleUntil = async (cond: () => boolean, ms = 3000) => settleUntilShared(cond, { ms });
// Everything on screen as one line: the start-up note is a toast on the host's bottom
// row, and on a host too narrow for it it wraps over its rows — one sentence to a test.
const screenText = (frame: string) => frame.split('\n')
  .map((l) => l.replace(/[╭-╯│]/g, ' ').trim())
  .filter(Boolean).join(' ');

test('started inside a root\'s repo: !pwd runs there, its AGENTS.md is picked up, and the session files under its mirror', async () => {
  const root = tmp('fa-start-root-');
  const sessDir = tmp('fa-start-sessions-');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# Repo\nSTART-CWD RULE: say hi.');
  const model = new ScriptedModel();
  const ui = await bootApp(model, 140, 32, undefined, { shell: { roots: [root] }, sessions: { dir: sessDir } }, { startDir: repo });
  await ui.press('F');
  // No note about the roots — the start directory was inside one.
  await settle(4);
  expect(ui.backend.lastFrame).not.toContain('outside shell.roots');
  await ui.type('!pwd');
  await ui.press('return');
  await settleUntil(() => /pwd · (?:✓|✗)/.test(ui.backend.lastFrame));
  // The command actually ran in the repo — not the root, not the default.
  const cmdLine = ui.backend.lastFrame!.split('\n').find((l) => l.includes('! pwd'))!;
  expect(cmdLine).toContain(repo);
  // The project's own instructions are in the system prompt of the next request.
  await ui.type('go');
  await ui.press('return');
  await settleUntil(() => model.requests.length > 0);
  type Sent = { role: string; content: unknown }[];
  const sys = String((model.requests[0]!.messages as Sent).find((m) => m.role === 'system')?.content ?? '');
  expect(sys).toContain('START-CWD RULE');
  // The session lands under the repo's own mirror, not the root's.
  await ui.press('escape', 'escape'); // closed — written at once
  const home = projectHome(sessDir, repo);
  const files = listTree(sessDir);
  const state = files.find(isSessionFile);
  expect(state).toBeDefined();
  expect(path.dirname(path.join(sessDir, state!))).toBe(home);
  const id = path.basename(state!).replace(/\.json$/, '');
  expect(fs.existsSync(journalPath(home, id))).toBe(true);
  ui.app.unmount();
});

test('started outside every root: the first one takes over, and the chat says so once', async () => {
  const root = tmp('fa-start-root-');
  const outside = tmp('fa-start-outside-');
  const model = new ScriptedModel();
  // Docked on the right: a chat with the whole terminal covers the line a toast draws
  // on, and the start-up note is a toast. The panel takes 45% of the width — 108
  // columns, so the `! pwd` row (command, outcome and its whole directory) is one row
  // of the chat — and the host keeps 132, where the note wraps and is read joined.
  const ui = await bootApp(model, 240, 32, undefined, { shell: { roots: [root] }, plugins: { assistant: { mode: 'panel', panel: { side: 'right', size: 45 } } } }, { startDir: outside, toastMs: 10_000 });
  await ui.press('F');
  await settleUntil(() => screenText(ui.backend.lastFrame).includes('outside shell.roots'));
  expect(screenText(ui.backend.lastFrame)).toContain('outside shell.roots');
  await ui.type('!pwd');
  await ui.press('return');
  await settleUntil(() => /pwd · (?:✓|✗)/.test(ui.backend.lastFrame));
  // The command itself ran in the first root, not the start directory — the note
  // above is the only place `outside` legitimately appears.
  const cmdLine = ui.backend.lastFrame!.split('\n').find((l) => l.includes('! pwd'))!;
  expect(cmdLine).toContain(root);
  expect(cmdLine).not.toContain(outside);
  ui.app.unmount();
});

test('the start-up note repeats on every restart from outside the roots, but is never saved into a continued session\'s history', async () => {
  const root = tmp('fa-start-root-');
  const outside = tmp('fa-start-outside-');
  const sessDir = tmp('fa-start-sessions-');
  // Docked on the right: a chat with the whole terminal covers the line a toast draws
  // on, and the start-up note is a toast.
  const config = { shell: { roots: [root] }, sessions: { dir: sessDir }, plugins: { assistant: { mode: 'panel', panel: { side: 'right' } } } };
  const noteText = (m: { role: string; content: unknown }) => m.role === 'note' && String(m.content).includes('outside shell.roots');

  const model1 = new ScriptedModel();
  model1.script([{ text: 'answer one' }]);
  const ui1 = await bootApp(model1, 140, 32, undefined, config, { startDir: outside });
  await ui1.press('F');
  await settle(6);
  expect(screenText(ui1.backend.lastFrame)).toContain('outside shell.roots'); // a toast — seen, not a chat row
  await ui1.type('question one');
  await ui1.press('return');
  await settle(20);
  await ui1.press('escape', 'escape'); // written; not /clear — the session stays open
  ui1.app.unmount();

  const home = projectHome(sessDir, root);
  const files = sessionFiles(sessDir);
  expect(files.length).toBe(1);
  const id = path.basename(files[0]!).replace(/\.json$/, '');
  const firstSaved = JSON.parse(fs.readFileSync(path.join(sessDir, files[0]!), 'utf8'));
  expect((firstSaved.messages as { role: string; content: unknown }[]).some(noteText)).toBe(false);

  // Restart from outside the roots again. The old truth: the SAME session continued by
  // itself. Now the first chat is clean and `/resume 1` picks it up — the same
  // conversation comes back after the deliberate pickup.
  const model2 = new ScriptedModel();
  const ui2 = await bootApp(model2, 140, 32, undefined, config, { startDir: outside });
  await ui2.press('F');
  await settle(10);
  expect(screenText(ui2.backend.lastFrame)).toContain('outside shell.roots'); // said again — every launch
  await ui2.type('/resume 1');
  await ui2.press('return');
  await settle(6);
  expect(ui2.backend.lastFrame).toContain('question one'); // the continued conversation
  await ui2.press('escape', 'escape');
  ui2.app.unmount();

  // Two restarts from outside the roots, and still not one note in the saved history
  // or the journal — a busy session restarted daily must not accumulate one per day.
  const secondSaved = JSON.parse(fs.readFileSync(path.join(home, `${id}.json`), 'utf8'));
  expect((secondSaved.messages as { role: string; content: unknown }[]).some(noteText)).toBe(false);
  const journalLines = fs.readFileSync(journalPath(home, id), 'utf8').split('\n').filter(Boolean);
  expect(journalLines.some((l) => l.includes('outside shell.roots'))).toBe(false);
});

test('a background task starts where its parent conversation\'s shell currently is, not at the default', async () => {
  const root = tmp('fa-start-root-');
  const sub = path.join(root, 'sub');
  fs.mkdirSync(sub);
  const outside = tmp('fa-start-outside-');
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'cd', args: { path: 'sub' } }],
    [{ tool: 'subagent', args: { task: 'where am I' } }],
    [{ text: 'Started it in the background.' }],
    // The nested run: asks its own shell where it is (read-only — no y/n).
    [{ tool: 'cd', args: { path: '.' } }],
    [{ text: 'Done.' }],
  );
  // Started outside the root — the chat's own default would be the first root, `root`
  // itself; the background task must start at `sub` (where the `cd` above left it),
  // never at that default.
  const ui = await bootApp(model, 140, 32, undefined, { shell: { roots: [root] } }, { startDir: outside });
  await ui.press('F');
  await ui.type('go to sub');
  await ui.press('return');
  await settleUntil(() => JSON.stringify(model.requests).includes('now in'));
  await ui.type('find out where in the background');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Started it in the background.'));
  await settle(30);
  // Every request carries the WHOLE conversation so far, so the same tool result
  // reappears in each later request of the same conversation — count distinct texts.
  type Sent = { role: string; content: unknown }[];
  const cdResults = new Set(model.requests.flatMap((r) => r.messages as Sent).filter((m) => m.role === 'tool').map((m) => String(m.content)).filter((c) => c.includes('now in')));
  // The parent's own `cd sub` result, and the nested background run's own `cd .` —
  // both land in the same directory, since the background task started AT the
  // parent's current directory, `sub`, not at the app's default (the first root).
  expect([...cdResults].map((c) => c.replace(/\n\[call id: [^\]\n]*\]$/, ''))).toEqual([`OK: now in ${sub}\nno AGENTS.md between here and ${root}`]);
  ui.app.unmount();
});
