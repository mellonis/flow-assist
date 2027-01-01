// `/new @@<scope>`: a session started under a scope — its own turns see through the lens
// (the exact tool allow-list), the scope is saved with the session's file, an unknown one
// is refused before the session left is touched.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hostStateDir } from '../config/load.ts';
import { HOST_API } from '../version.ts';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil } from './helpers/scripted';
import { listTree } from './helpers/session-files';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  fs.rmSync(path.join(hostStateDir(), 'scopes'), { recursive: true, force: true });
});

const scopeDoc = (description: string, extra = '') => `---\ndescription: ${description}\n${extra}---\n`;
const writeFile = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
const toolNames = (req: { tools?: unknown; [k: string]: unknown }): string[] => ((req.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
const sessionFiles = (dir: string): string[] => listTree(dir).filter((n) => n.endsWith('.json') && !n.includes('.log.'));

async function chat(plugins: Record<string, Record<string, unknown>> = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-scope-new-')));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-scope-new-sessions-'));
  made.push(root, dir);
  fs.mkdirSync(path.join(root, '.git'));
  // One plugin offering a skill, so a scope that preloads it has a body to preload.
  const available = path.join(root, 'plugins-available');
  const enabled = path.join(root, 'plugins-enabled');
  const plug = path.join(available, 'painter');
  writeFile(path.join(plug, 'manifest.json'), JSON.stringify({ name: 'painter', version: '1.0.0', hostApi: HOST_API, skills: ['skills/fix-flap', 'skills/hang-shelf'] }));
  writeFile(path.join(plug, 'index.ts'), "export default ({ make }) => make('painter', {});\n");
  writeFile(path.join(plug, 'skills', 'fix-flap', 'SKILL.md'), '---\ndescription: when the flap must be fixed\n---\nFix the flap.\n');
  writeFile(path.join(plug, 'skills', 'hang-shelf', 'SKILL.md'), '---\ndescription: when the shelf must hang\n---\nHang the shelf.\n');
  fs.mkdirSync(enabled, { recursive: true });
  fs.symlinkSync(plug, path.join(enabled, 'painter'));
  const model = new ScriptedModel();
  const extra = { sessions: { dir }, shell: { roots: [root] }, plugins, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false } };
  const ui = await bootApp(model, 200, 40, undefined, extra, { dirs: { available, enabled }, toastMs: 10_000, startDir: root });
  await ui.press('F');
  return { root, dir, model, ui };
}

test('/new @@<scope> starts a session whose own turns send the scope\'s exact tool list, and saves the scope with the session', async () => {
  const { root, dir, model, ui } = await chat();
  writeFile(path.join(root, '.flow-assist', 'scopes', 'web-only.md'), scopeDoc('Web only', 'tools: web_fetch, cd\n'));
  model.script([{ text: 'scoped answer' }], [{ text: 'plain answer' }]);
  await ask(ui, '/new @@web-only');
  await settle(20);
  expect(frameOf(ui)).toContain('scope web-only');
  await ask(ui, 'inside the scope');
  await settleUntil(() => model.requests.length >= 1 && firstUser(model.requests.at(-1)!).includes('inside the scope'));
  expect(toolNames(model.requests.at(-1)!)).toEqual(['web_fetch', 'cd']);
  // The file the session saved keeps the lens it was started under.
  const savedWithScope = () => sessionFiles(dir).map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) as { scope?: { name: string; tools: string[] } })
    .find((s) => s.scope?.name === 'web-only');
  await settleUntil(() => !!savedWithScope(), 300);
  expect(savedWithScope()?.scope?.tools.join(',')).toBe('web_fetch,cd');
  // `/new` after it is the chat's own shape again: not the scope's two tools.
  await ask(ui, '/new');
  await settle(20);
  expect(frameOf(ui)).not.toContain('scope web-only');
  await ask(ui, 'outside the scope');
  await settleUntil(() => model.requests.length >= 2 && firstUser(model.requests.at(-1)!).includes('outside the scope'));
  expect(toolNames(model.requests.at(-1)!)).not.toEqual(['web_fetch', 'cd']);
  expect(toolNames(model.requests.at(-1)!).length).toBeGreaterThan(2);
  ui.app.unmount();
});

test('an unknown scope is refused and the session on screen is not left', async () => {
  const { model, ui } = await chat();
  model.script([{ text: 'first answer' }]);
  await ask(ui, 'a question before');
  await settle(20);
  const before = model.requests.length;
  await ask(ui, '/new @@no-such-scope');
  await settleUntil(() => frameOf(ui).includes('scope "no-such-scope" is not found'));
  expect(frameOf(ui)).toContain('/new: scope "no-such-scope" is not found');
  expect(model.requests.length).toBe(before);
  expect(frameOf(ui)).toContain('a question before');
  ui.app.unmount();
});

test('^n in the picker with pickerScope on opens the scope chooser: no scope starts the ordinary session, a pick starts one under its scope', async () => {
  const { root, dir, model, ui } = await chat({ assistant: { pickerScope: true } });
  writeFile(path.join(root, '.flow-assist', 'scopes', 'web-only.md'), scopeDoc('Web only', 'tools: web_fetch, cd\n'));
  model.script([{ text: 'scoped answer' }], [{ text: 'plain answer' }]);
  await ask(ui, 'before');
  await settle(20);
  ui.backend.press({ name: 's', ctrl: true });
  await settle();
  expect(frameOf(ui)).toContain('Sessions ·');
  ui.backend.press({ name: 'n', ctrl: true });
  await settle();
  const chooser = frameOf(ui);
  expect(chooser).toContain('New session · scope');
  expect(chooser).toContain('no scope');
  expect(chooser).toContain('web-only');
  // Filter to the scope and start the session under it.
  await ui.type('web-only');
  await settle();
  await ui.press('return');
  await settle(20);
  await ask(ui, 'inside the picked scope');
  await settleUntil(() => model.requests.length >= 1 && firstUser(model.requests.at(-1)!).includes('inside the picked scope'));
  expect(toolNames(model.requests.at(-1)!)).toEqual(['web_fetch', 'cd']);
  const savedWithScope = () => sessionFiles(dir).map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) as { scope?: { name: string } })
    .find((s) => s.scope?.name === 'web-only');
  await settleUntil(() => !!savedWithScope(), 300);
  expect(savedWithScope()?.scope?.name).toBe('web-only');
  ui.app.unmount();
});

test('^n in the picker without pickerScope starts the new session at once', async () => {
  const { model, ui } = await chat();
  model.script([{ text: 'plain answer' }]);
  await ask(ui, 'before');
  await settle(20);
  ui.backend.press({ name: 's', ctrl: true });
  await settle();
  ui.backend.press({ name: 'n', ctrl: true });
  await settle();
  expect(frameOf(ui)).not.toContain('New session · scope');
  expect(frameOf(ui)).not.toContain('Sessions ·');
  await ask(ui, 'after the key');
  await settleUntil(() => model.requests.length >= 2 && firstUser(model.requests.at(-1)!).includes('after the key'));
  expect(toolNames(model.requests.at(-1)!).length).toBeGreaterThan(2);
  ui.app.unmount();
});

test('/clear in a scoped session keeps the same lens; /new starts an ordinary session', async () => {
  const { root, model, ui } = await chat();
  writeFile(path.join(root, '.flow-assist', 'scopes', 'web-only.md'), scopeDoc('Web only', 'tools: web_fetch, cd\n'));
  model.script([{ text: 'one' }], [{ text: 'two' }], [{ text: 'three' }]);
  await ask(ui, '/new @@web-only');
  await settle(20);
  await ask(ui, 'first in the lens');
  await settleUntil(() => model.requests.length >= 1 && firstUser(model.requests.at(-1)!).includes('first in the lens'));
  expect(toolNames(model.requests.at(-1)!)).toEqual(['web_fetch', 'cd']);
  await ask(ui, '/clear');
  await settle(20);
  await ask(ui, 'second, after the clear');
  await settleUntil(() => model.requests.length >= 2 && firstUser(model.requests.at(-1)!).includes('second, after the clear'));
  expect(toolNames(model.requests.at(-1)!)).toEqual(['web_fetch', 'cd']);
  await ask(ui, '/new');
  await settle(20);
  await ask(ui, 'third, after a new session');
  await settleUntil(() => model.requests.length >= 3 && firstUser(model.requests.at(-1)!).includes('third, after a new session'));
  expect(toolNames(model.requests.at(-1)!).length).toBeGreaterThan(2);
  ui.app.unmount();
});

test('/new @@ completes the scope names, and an argument that is not @@<scope> is refused', async () => {
  const { root, ui } = await chat();
  writeFile(path.join(root, '.flow-assist', 'scopes', 'web-only.md'), scopeDoc('Web only', 'tools: web_fetch, cd\n'));
  await ui.type('/new @@we');
  await ui.press('tab');
  await settle(4);
  expect(frameOf(ui)).toContain('❯ /new @@web-only');
  await ui.press('escape');
  await ask(ui, '/new something');
  await settleUntil(() => frameOf(ui).includes('/new takes nothing, or @@<scope>'));
  expect(frameOf(ui)).toContain('/new takes nothing, or @@<scope>');
  ui.app.unmount();
});

test('a scope with skills: preload preloads its skills-list into the session prompt and says so', async () => {
  const { root, model, ui } = await chat();
  writeFile(path.join(root, '.flow-assist', 'scopes', 'with-list.md'), scopeDoc('With a list', 'skills: preload\nskills-list: painter/fix-flap\n'));
  model.script([{ text: 'answer' }]);
  await ask(ui, '/new @@with-list');
  await settleUntil(() => frameOf(ui).includes('preloaded'), 300);
  expect(frameOf(ui)).toContain('scope with-list: skills painter/fix-flap preloaded');
  await ask(ui, 'what does the skill say');
  await settleUntil(() => model.requests.length >= 1 && firstUser(model.requests.at(-1)!).includes('what does the skill say'));
  const prompt = JSON.stringify(model.requests.at(-1)!.messages);
  expect(prompt).toContain('[The skill «painter/fix-flap»');
  expect(prompt).toContain('Fix the flap.');
  ui.app.unmount();
});

test('a scope that excludes the skill tool carries none and says the allow-list left it out', async () => {
  const { root, model, ui } = await chat();
  // `skills: listed` beside a `skills-list:` in one file is a contradiction — the mode
  // comes from a scope that includes the file naming the skill.
  writeFile(path.join(root, '.flow-assist', 'scopes', 'with-list.md'), scopeDoc('With a list', 'skills-list: painter/fix-flap\n'));
  writeFile(path.join(root, '.flow-assist', 'scopes', 'listed.md'), scopeDoc('Listed', 'include: with-list\nskills: listed\ntools: web_fetch\nexclude: skill\n'));
  model.script([{ text: 'answer' }]);
  await ask(ui, '/new @@listed');
  await settleUntil(() => frameOf(ui).includes('leave out the skill tool'), 300);
  expect(frameOf(ui)).toContain('scope listed: skills painter/fix-flap are not preloaded — its tools leave out the skill tool');
  await ask(ui, 'what does the skill say');
  await settleUntil(() => model.requests.length >= 1 && firstUser(model.requests.at(-1)!).includes('what does the skill say'));
  // No skill tool, no index — the model is never told of a list it cannot reach.
  expect(toolNames(model.requests.at(-1)!)).toEqual(['web_fetch']);
  expect(JSON.stringify(model.requests.at(-1)!.messages)).not.toContain('painter/fix-flap');
  ui.app.unmount();
});

test('a scope that names a skill carries the skill tool without listing it, and its index names only that skill', async () => {
  const { root, model, ui } = await chat();
  // No `skill` in `tools:` — a scope that names a skill reaches the tool by naming it.
  writeFile(path.join(root, '.flow-assist', 'scopes', 'journal.md'), scopeDoc('The journal', 'tools: web_fetch\nskills-list: painter/fix-flap\n'));
  model.script([{ text: 'answer' }]);
  await ask(ui, '/new @@journal');
  await settleUntil(() => frameOf(ui).includes('preloaded'), 300);
  expect(frameOf(ui)).toContain('scope journal: skills painter/fix-flap preloaded');
  await ask(ui, 'what does the skill say');
  await settleUntil(() => model.requests.length >= 1 && firstUser(model.requests.at(-1)!).includes('what does the skill say'));
  const req = model.requests.at(-1)!;
  expect(toolNames(req).sort()).toEqual(['skill', 'web_fetch']);
  const prompt = JSON.stringify(req.messages);
  // The index lists the skill the scope named — not the other skill the host holds.
  expect(prompt).toContain('painter/fix-flap — when the flap must be fixed');
  expect(prompt).not.toContain('painter/hang-shelf');
  expect(prompt).toContain('Fix the flap.');
  ui.app.unmount();
});

test('a scope with skills: listed and the skill tool keeps the index only — not the body', async () => {
  const { root, model, ui } = await chat();
  writeFile(path.join(root, '.flow-assist', 'scopes', 'with-list.md'), scopeDoc('With a list', 'skills-list: painter/fix-flap\n'));
  writeFile(path.join(root, '.flow-assist', 'scopes', 'listed.md'), scopeDoc('Listed', 'include: global, with-list\nskills: listed\n'));
  model.script([{ text: 'answer' }]);
  await ask(ui, '/new @@listed');
  await settleUntil(() => frameOf(ui).includes('the index lists them'), 300);
  expect(frameOf(ui)).toContain('scope listed: skills painter/fix-flap are not preloaded — the index lists them');
  await ask(ui, 'what does the skill say');
  await settleUntil(() => model.requests.length >= 1 && firstUser(model.requests.at(-1)!).includes('what does the skill say'));
  const prompt = JSON.stringify(model.requests.at(-1)!.messages);
  expect(prompt).toContain('painter/fix-flap — when the flap must be fixed');
  expect(prompt).not.toContain('Fix the flap.');
  // The scope names one skill, so the index names that one — not every skill the host holds.
  expect(prompt).not.toContain('painter/hang-shelf');
  ui.app.unmount();
});
