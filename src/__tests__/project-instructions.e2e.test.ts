// The project's instructions through the real chat: the model's `cd` moves the
// shell's directory into a project, the very next request carries its AGENTS.md in the
// system prompt, the chat says which files were picked up, and run_command afterwards
// runs there. The assertions are on what the MODEL is sent, not only on the frame.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import { sessionFiles } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const rootDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-instr-e2e-')));
type Sent = { role: string; content: unknown }[];
const systemOf = (m: ScriptedModel, i: number) => String((m.requests[i]!.messages as Sent).find((x) => x.role === 'system')?.content ?? '');
const settleUntil = async (cond: () => boolean, ms = 3000, label?: string) => settleUntilShared(cond, { ms }, label);
// Where a saved session's shell was left — what the restore runs its first command in.
const savedCwd = (dir: string): string => {
  const f = sessionFiles(dir)[0];
  return f ? String((JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as { shellCwd?: string | null }).shellCwd ?? '') : '';
};
const shown = (p: string) => (p.startsWith(`${os.homedir()}/`) ? `~${p.slice(os.homedir().length)}` : p);

test('cd into a project: the next request carries its AGENTS.md, the chat says so, and run_command runs there', async () => {
  const root = rootDir();
  const proj = path.join(root, 'proj');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), '# Proj\nPROJECT RULE 42: tests before commits.');
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'cd', args: { path: 'proj' } }],
    [{ tool: 'run_command', args: { command: 'pwd' } }],
    [{ text: 'In the project.' }],
  );
  const ui = await bootApp(model, 160, 32, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  await ui.type('go to the project');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  // The first request went out from the root: no section yet.
  expect(systemOf(model, 0)).not.toContain('## Project instructions');
  // The second — the next round of the same turn — carries it, the file under its path.
  const sys = systemOf(model, 1);
  expect(sys).toContain('## Project instructions');
  // The block names its composition to the model: the shell's working directory and
  // the files it absorbed, in read order — host voice, facts before the words.
  expect(sys).toContain(`The shell's working directory is ${proj}. These files were absorbed, in read order: ${path.join(proj, 'AGENTS.md')}.`);
  expect(sys).toContain(`### ${path.join(proj, 'AGENTS.md')}\n\`\`\`markdown\n# Proj\nPROJECT RULE 42: tests before commits.\n\`\`\``);
  // After the memory's place, before nothing it should follow: the base comes first.
  expect(sys.indexOf('## Project instructions')).toBeGreaterThan(sys.indexOf('Always respond in'));
  // The cd's own answer names the directory and the file.
  const cdResult = (model.requests[1]!.messages as Sent).find((x) => x.role === 'tool');
  expect(String(cdResult?.content)).toContain(`now in ${proj}`);
  expect(String(cdResult?.content)).toContain(path.join(proj, 'AGENTS.md'));
  await ui.press('y');
  await settleUntil(() => model.requests.length === 3);
  await settle(10);
  // run_command ran in the project.
  const ran = (model.requests[2]!.messages as Sent).filter((x) => x.role === 'tool').at(-1);
  expect(String(ran?.content).split('\n')).toContain(proj);
  expect(systemOf(model, 2)).toContain('PROJECT RULE 42');
  // The note is held in the head strip's details, once — not between the turn's
  // rounds and not a transcript row.
  const frame = ui.backend.lastFrame;
  expect(frame).not.toContain('Project instructions:');
  ui.backend.press({ name: 'g', ctrl: true }); await settle();
  await settle(4);
  const open = ui.backend.lastFrame;
  expect(open).toContain(`· Project instructions  ${shown(path.join(proj, 'AGENTS.md'))}`);
  expect(open.indexOf('· Project instructions')).toBeLessThan(open.indexOf('In the project.'));
  expect(open.split('· Project instructions').length - 1).toBe(1);
  ui.backend.press({ name: 'g', ctrl: true }); await settle();

  // The hint row follows the move: in shell mode it starts with the project.
  await ui.type('!');
  expect(ui.backend.lastFrame).toContain(`${shown(proj)} · `);
  await ui.press('backspace');
  // The next message is sent with the section too — it stays until the directory moves.
  model.script([{ text: 'Still here.' }]);
  await ui.type('and now?');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 4);
  expect(systemOf(model, 3)).toContain('PROJECT RULE 42');
  ui.app.unmount();
});

test('!cd moves into a project too; at the root, with no file there, no section and no note', async () => {
  const root = rootDir();
  const proj = path.join(root, 'proj');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), 'BANG RULE');
  const model = new ScriptedModel();
  const ui = await bootApp(model, 160, 32, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  expect(ui.backend.lastFrame).not.toContain('Project instructions');
  await ui.type('!cd proj');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes(`shell ${shown(proj)}`));
  ui.backend.press({ name: 'g', ctrl: true }); await settle();
  await settleUntil(() => ui.backend.lastFrame.includes('· Project instructions'));
  expect(ui.backend.lastFrame).toContain(`· Project instructions  ${shown(path.join(proj, 'AGENTS.md'))}`);
  model.script([{ text: 'ok' }]);
  await ui.type('hi');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  expect(systemOf(model, 0)).toContain('BANG RULE');
  ui.app.unmount();
});

test('with no roots configured nothing is read, even where the process runs', async () => {
  // The process's own directory — this checkout — has an AGENTS.md; with no roots it is
  // outside them, and so never read.
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const ui = await bootApp(model, 120, 32);
  await ui.press('F');
  await ui.type('hi');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  expect(systemOf(model, 0)).not.toContain('## Project instructions');
  expect(ui.backend.lastFrame).not.toContain('Project instructions');
  ui.app.unmount();
});

test('a restored session is back in its project: the section is sent, and the note is said once across restarts', async () => {
  const root = rootDir();
  const proj = path.join(root, 'proj');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), 'RESTORED RULE');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-instr-sess-'));
  const cfg = { shell: { roots: [root] }, sessions: { dir } };
  const first = new ScriptedModel();
  first.script([{ tool: 'cd', args: { path: 'proj' } }], [{ text: 'In.' }]);
  const a = await bootApp(first, 160, 32, undefined, cfg);
  await a.press('F');
  await a.type('enter the project');
  await a.press('return');
  await settleUntil(() => a.backend.lastFrame.includes(`shell ${shown(proj)}`));
  // The session's save is debounced (250 ms after its last change): the wait is for the
  // file to carry the directory a resume reads, never for milliseconds.
  await settleUntil(() => savedCwd(dir).endsWith('/proj'), 2000, 'the debounced save carries the directory');
  a.app.unmount();

  for (let i = 0; i < 2; i++) {
    const model = new ScriptedModel();
    model.script([{ text: 'Yes.' }]);
    const b = await bootApp(model, 160, 32, undefined, cfg);
    await b.press('F');
    await b.type('/resume 1');
    await b.press('return');
    await settle(6);
    b.backend.press({ name: 'g', ctrl: true }); await settle();
    await settleUntil(() => b.backend.lastFrame.includes('· Project instructions'));
    expect(b.backend.lastFrame.split('· Project instructions').length - 1).toBe(1);
    await b.type(`still there ${i}?`);
    await b.press('return');
    await settleUntil(() => model.requests.length === 1);
    expect(systemOf(model, 0)).toContain('RESTORED RULE');
    // The save is debounced (250 ms after the last change): the wait is for the file to
    // carry what this restart said — what the next resume reads — never for milliseconds.
    await settleUntil(() => { const f = sessionFiles(dir)[0]; return !!f && fs.readFileSync(path.join(dir, f), 'utf8').includes(`still there ${i}?`); }, 2000, 'the debounced save carries the exchange');
    b.app.unmount();
  }
});

test('/clear goes back to the root and says which instructions the fresh conversation starts with', async () => {
  const root = rootDir();
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'ROOT RULE');
  fs.mkdirSync(path.join(root, 'proj'));
  const model = new ScriptedModel();
  const ui = await bootApp(model, 160, 32, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  ui.backend.press({ name: 'g', ctrl: true }); await settle();
  await settleUntil(() => ui.backend.lastFrame.includes('· Project instructions'));
  expect(ui.backend.lastFrame).toContain(`· Project instructions  ${shown(path.join(root, 'AGENTS.md'))}`);
  await ui.type('/clear');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain(`· Project instructions  ${shown(path.join(root, 'AGENTS.md'))}`);
  ui.app.unmount();
});

test('a restored session reads its directory anew: a file written since it was saved is picked up and said', async () => {
  const root = rootDir();
  const proj = path.join(root, 'proj');
  fs.mkdirSync(proj);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-instr-sess-'));
  const cfg = { shell: { roots: [root] }, sessions: { dir } };
  const first = new ScriptedModel();
  first.script([{ tool: 'cd', args: { path: 'proj' } }], [{ text: 'In.' }]);
  const a = await bootApp(first, 160, 32, undefined, cfg);
  await a.press('F');
  await a.type('enter the project');
  await a.press('return');
  await settleUntil(() => a.backend.lastFrame.includes('In.'));
  expect(a.backend.lastFrame).not.toContain('Project instructions');
  // The save is debounced (250 ms after the last change): the wait is for the file to
  // carry the directory a resume reads, never for milliseconds.
  await settleUntil(() => savedCwd(dir).endsWith('/proj'), 2000, 'the debounced save carries the directory');
  a.app.unmount();

  fs.writeFileSync(path.join(proj, 'AGENTS.md'), 'WRITTEN LATER');
  const b = await bootApp(new ScriptedModel(), 160, 32, undefined, cfg);
  await b.press('F');
  await b.type('/resume 1'); // the restored session brings its shell's directory back
  await b.press('return');
  b.backend.press({ name: 'g', ctrl: true }); await settle();
  await settleUntil(() => b.backend.lastFrame.includes('· Project instructions'));
  expect(b.backend.lastFrame).toContain(`· Project instructions  ${shown(path.join(proj, 'AGENTS.md'))}`);
  b.app.unmount();
});
