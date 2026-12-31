// `/scope`: the listing, the pending choice a `/subagent @name` start consumes, clearing
// it, an unknown name and Tab completion. The real app on the scripted model.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentHash } from '../assistant/agent-file.ts';
import { agentTrustPath, recordAgentStart } from '../assistant/agent-trust.ts';
import { readJournal } from '../assistant/journal.ts';
import { hostStateDir } from '../config/load.ts';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil } from './helpers/scripted';
import { listTree } from './helpers/session-files';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  fs.rmSync(path.join(hostStateDir(), 'scopes'), { recursive: true, force: true });
  fs.rmSync(agentTrustPath(), { force: true });
});

const doc = (header: string, body: string) => `---\ndescription: A test agent\n${header}---\n${body}\n`;
const scopeDoc = (description: string, extra = '') => `---\ndescription: ${description}\n${extra}---\n`;
const writeFile = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
const writeAgent = (file: string, text: string) => {
  writeFile(file, text);
  recordAgentStart({ path: file, source: { kind: 'project' }, hash: agentHash(text) });
};
type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
const toolNames = (req: { tools?: unknown; [k: string]: unknown }): string[] => ((req.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);

async function chat(mark = 'SCOPE-CMD', opts: { guests?: (make: any) => unknown[] } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-scope-cmd-')));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-scope-sessions-'));
  made.push(root, dir);
  fs.mkdirSync(path.join(root, '.git'));
  const model = new ScriptedModel();
  const child = model.when((req) => firstUser(req).includes(mark));
  const extra = { sessions: { dir }, shell: { roots: [root] }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false } };
  const ui = await bootApp(model, 200, 40, opts.guests as never, extra, { toastMs: 10_000, startDir: root });
  await ui.press('F');
  return { root, dir, model, child, ui, agents: path.join(root, '.flow-assist', 'agents') };
}

const noteLines = (dir: string): string[] => listTree(dir)
  .filter((n) => n.endsWith('.log.jsonl'))
  .flatMap((n) => (readJournal(path.join(dir, n)) ?? []))
  .filter((e) => e.t === 'row' && e.role === 'note')
  .flatMap((e) => String(e.text ?? '').split('\n').map((l) => l.trim()));

test('/scope lists the built-ins and the project, person and plugin scopes, and marks the pending one', async () => {
  const plug = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-scope-plug-')));
  made.push(plug);
  writeFile(path.join(plug, 'manifest.json'), JSON.stringify({ scopes: ['a.md'] }));
  writeFile(path.join(plug, 'a.md'), scopeDoc('From plugin'));
  const { root, ui } = await chat('SCOPE-LIST', {
    guests: (make) => [Object.assign(make('scopeplug', { name: 'scopeplug' }), { dir: plug })],
  });
  writeFile(path.join(root, '.flow-assist', 'scopes', 'project-one.md'), scopeDoc('Project scope'));
  writeFile(path.join(root, '.flow-assist', 'scopes', 'skills-one.md'), scopeDoc('Preloads a skill', 'skills-list: plainlog/plainlog\n'));
  writeFile(path.join(hostStateDir(), 'scopes', 'person-one.md'), scopeDoc('Person scope'));
  await ask(ui, '/scope');
  await settleUntil(() => frameOf(ui).includes('/scope project-one'));
  const f = frameOf(ui);
  expect(f).toContain('/scope global — every tool');
  expect(f).toContain('/scope bare — no tools');
  expect(f).toContain('· built-in');
  expect(f).toContain('/scope project-one — Project scope · project');
  expect(f).toContain('/scope skills-one — Preloads a skill · project · preload: plainlog/plainlog');
  expect(f).toContain('/scope person-one — Person scope · person');
  expect(f).toContain('/scope scopeplug/a — From plugin · plugin scopeplug');
  expect(f).not.toContain('· pending');
  await ask(ui, '/scope project-one');
  await settleUntil(() => frameOf(ui).includes('scope: project-one — the next /subagent start uses it'));
  await ask(ui, '/scope');
  await settleUntil(() => frameOf(ui).includes('/scope project-one — Project scope · project · pending'));
  expect(frameOf(ui)).toContain('/scope project-one — Project scope · project · pending');
  ui.app.unmount();
});

test('/scope global applies to the next /subagent start, is named there, and is consumed by it', async () => {
  const { dir, agents, child, ui } = await chat('SCOPE-ONCE');
  writeAgent(path.join(agents, 'job.md'), doc('scope: bare\n', 'SCOPE-ONCE go'));
  child.script([{ text: 'ok' }], [{ text: 'ok' }]);
  await ask(ui, '/scope global');
  await settleUntil(() => frameOf(ui).includes('scope: global — the next /subagent start uses it'));
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 1);
  await settleUntil(() => noteLines(dir).includes('scope: global'));
  expect(toolNames(child.requests[0]!)).toContain('skill');
  expect(noteLines(dir)).toContain('scope: global');
  // The pending choice was consumed: a second start runs the file's own `scope: bare`.
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 2);
  await settleUntil(() => noteLines(dir).includes('scope: bare'));
  expect(toolNames(child.requests[1]!)).toEqual([]);
  expect(noteLines(dir)).toContain('scope: bare');
  ui.app.unmount();
});

test('/scope none clears the pending choice before any start', async () => {
  const { agents, child, ui } = await chat('SCOPE-NONE');
  writeAgent(path.join(agents, 'job.md'), doc('scope: bare\n', 'SCOPE-NONE go'));
  child.script([{ text: 'ok' }]);
  await ask(ui, '/scope global');
  await settleUntil(() => frameOf(ui).includes('scope: global — the next /subagent start uses it'));
  await ask(ui, '/scope none');
  await settleUntil(() => frameOf(ui).includes('scope cleared — the next /subagent start uses the agent file\'s own scope'));
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 1);
  expect(toolNames(child.requests[0]!)).toEqual([]);
  ui.app.unmount();
});

test('/scope nope is an error, keeps the field, and leaves an earlier pending scope', async () => {
  const { agents, child, ui } = await chat('SCOPE-NOPE');
  writeAgent(path.join(agents, 'job.md'), doc('scope: bare\n', 'SCOPE-NOPE go'));
  child.script([{ text: 'ok' }]);
  await ask(ui, '/scope global');
  await settleUntil(() => frameOf(ui).includes('scope: global — the next /subagent start uses it'));
  await ask(ui, '/scope nope');
  await settleUntil(() => frameOf(ui).includes('/scope: no scope named "nope" — /scope lists them'));
  expect(frameOf(ui)).toContain('/scope nope');
  for (let i = 0; i < '/scope nope'.length; i++) ui.backend.press({ name: 'backspace' });
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 1);
  expect(toolNames(child.requests[0]!)).toContain('skill');
  ui.app.unmount();
});

test('a pending scope that is not found refuses the start and stays pending', async () => {
  const { root, agents, child, ui } = await chat('SCOPE-GONE');
  writeAgent(path.join(agents, 'job.md'), doc('scope: bare\n', 'SCOPE-GONE go'));
  const file = writeFile(path.join(root, '.flow-assist', 'scopes', 'temp.md'), scopeDoc('Temp scope'));
  await ask(ui, '/scope temp');
  await settleUntil(() => frameOf(ui).includes('scope: temp — the next /subagent start uses it'));
  fs.rmSync(file);
  await ask(ui, '/subagent @job');
  await settleUntil(() => frameOf(ui).includes('/subagent: pending scope'));
  expect(frameOf(ui)).toContain('/subagent: pending scope — names scope "temp", which is not found here');
  await settle(10);
  expect(child.requests).toHaveLength(0);
  for (let i = 0; i < '/subagent @job'.length; i++) ui.backend.press({ name: 'backspace' });
  writeFile(file, scopeDoc('Temp scope'));
  await ask(ui, '/scope');
  await settleUntil(() => frameOf(ui).includes('/scope temp — Temp scope · project · pending'));
  expect(frameOf(ui)).toContain('/scope temp — Temp scope · project · pending');
  ui.app.unmount();
});

test('Tab completes /scope from the scopes found now', async () => {
  const { root, ui } = await chat('SCOPE-TAB');
  writeFile(path.join(root, '.flow-assist', 'scopes', 'local-scope.md'), scopeDoc('Local scope'));
  await ui.type('/scope loc');
  await ui.press('tab');
  await settle(4);
  expect(frameOf(ui)).toContain('/scope local-scope');
  ui.app.unmount();
});
