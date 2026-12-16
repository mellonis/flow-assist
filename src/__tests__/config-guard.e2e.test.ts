// The config guard through the real app: a command the model runs rewrites
// config.local.json; the running config does not change, and the chat asks. Yes applies
// the change, no keeps the old config until restart.
import { afterEach, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acceptedConfigPath, checkConfigFiles, guardConfigFiles, hostStateDir, loadConfig, resetSessionConfig, unguardConfigFiles } from '../config/load.ts';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const local = () => path.join(hostStateDir(), 'config.local.json');
afterEach(() => {
  globalThis.fetch = realFetch;
  unguardConfigFiles();
  resetSessionConfig();
  fs.rmSync(local(), { force: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  for (const f of fs.readdirSync(hostStateDir())) if (f.includes('.rejected-')) fs.rmSync(path.join(hostStateDir(), f));
});

const settleUntil = async (ok: () => boolean, n = 200) => settleUntilShared(ok, n);
const autoRun = (c: Record<string, unknown>) => (c.shell as { autoRun?: unknown } | undefined)?.autoRun;

async function commandRewritesConfig() {
  fs.mkdirSync(hostStateDir(), { recursive: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  fs.writeFileSync(local(), '{}');
  // As `runInteractive` does: the start reads the files, then the guard is armed.
  loadConfig();
  guardConfigFiles();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-guard-root-')));
  const model = new ScriptedModel();
  const edit = `printf '%s' '{"shell":{"autoRun":true}}' > '${local()}'`;
  model.script(
    [{ tool: 'run_command', args: { command: edit } }],
    [{ text: 'Configured.' }],
  );
  const ui = await bootApp(model, 120, 34, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  await ui.type('turn on auto run');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write'));
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('changed outside flow-assist'));
  return { ui, model };
}

test('a command editing config.local.json does not change the live config, and the chat asks with the keys it changes', async () => {
  const { ui, model } = await commandRewritesConfig();
  const frame = ui.backend.lastFrame;
  expect(frame).toContain('config.local.json changed outside flow-assist — apply? (y/n)');
  expect(frame).toContain('shell.autoRun: (unset) → true');
  // The file says true; the app does not.
  expect(JSON.parse(fs.readFileSync(local(), 'utf8'))).toEqual({ shell: { autoRun: true } });
  expect(autoRun(ui.config)).toBeUndefined();
  expect(autoRun(loadConfig())).toBeUndefined();
  // The model waits for the answer: the next request has not gone out.
  expect(model.requests).toHaveLength(1);
});

test('yes applies it to the running config, and the turn goes on', async () => {
  const { ui, model } = await commandRewritesConfig();
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Configured.'));
  expect(autoRun(ui.config)).toBe(true);
  expect(autoRun(loadConfig())).toBe(true);
  expect(ui.backend.lastFrame).toContain('Applied config.local.json: shell.autoRun.');
  expect(model.requests).toHaveLength(2);
});

test('no puts the accepted config back into the file, keeps the change beside it, and a restart starts on it', async () => {
  const { ui } = await commandRewritesConfig();
  await ui.press('n');
  await settleUntil(() => ui.backend.lastFrame.includes('Configured.'));
  expect(autoRun(ui.config)).toBeUndefined();
  expect(JSON.parse(fs.readFileSync(local(), 'utf8'))).toEqual({});
  const kept = fs.readdirSync(hostStateDir()).filter((f) => f.startsWith('config.local.json.rejected-'));
  expect(kept).toHaveLength(1);
  expect(ui.backend.lastFrame).toContain('Put the accepted config.local.json back — the change is kept in');
  expect(ui.backend.lastFrame).toContain(`${kept[0]}.`);
  expect(ui.backend.lastFrame).not.toContain('changed outside flow-assist');
  // Killed and started again: the accepted config.
  unguardConfigFiles();
  expect(autoRun(loadConfig())).toBeUndefined();
});

test('a person\'s own editor change made while the app was off is asked about at start, and the app starts without it', async () => {
  fs.mkdirSync(hostStateDir(), { recursive: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  fs.writeFileSync(local(), '{}');
  loadConfig();
  unguardConfigFiles(); // the app ends
  fs.writeFileSync(local(), JSON.stringify({ shell: { autoRun: true } }));
  // The next start, as `main` and `runInteractive` do it.
  const config = loadConfig();
  expect(autoRun(config)).toBeUndefined();
  guardConfigFiles();
  const ui = await bootApp(new ScriptedModel(), 120, 34);
  // The question lives in the chat: it cannot be on screen before the chat is opened.
  await ui.press('F');
  await settleUntil(() => ui.backend.lastFrame.includes('changed outside flow-assist'));
  await settleUntil(() => ui.backend.lastFrame.includes('shell.autoRun: (unset) → true'));
  expect(ui.backend.lastFrame).toContain('config.local.json changed outside flow-assist — apply? (y/n)');
  await ui.press('y');
  await settle(5);
  expect(autoRun(ui.config)).toBe(true);
});

test('the question shows every leash key however many there are, the others cut with a count', async () => {
  fs.mkdirSync(hostStateDir(), { recursive: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  fs.writeFileSync(local(), '{}');
  loadConfig();
  unguardConfigFiles();
  const plugins = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${String(i).padStart(2, '0')}`, { roots: ['/tmp/padding-root'], note: 'x' }]));
  fs.writeFileSync(local(), JSON.stringify({ plugins, shell: { autoRun: true } }));
  loadConfig();
  guardConfigFiles();
  const ui = await bootApp(new ScriptedModel(), 140, 90);
  await ui.press('F');
  await settleUntil(() => ui.backend.lastFrame.includes('changed outside flow-assist'));
  const frame = ui.backend.lastFrame;
  expect(frame).toContain('plugins.p39.roots: (unset) → ["/tmp/padding-root"]');
  expect(frame).toContain('shell.autoRun: (unset) → true');
  expect(frame).toContain('+32 more keys');
});

test('a plugin\'s own setConfig is the host\'s write: accepted, never asked about, and kept at a restart', async () => {
  const { z } = await import('zod');
  fs.mkdirSync(hostStateDir(), { recursive: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  fs.writeFileSync(local(), '{}');
  loadConfig();
  guardConfigFiles();
  const state: { host?: { services: Record<string, any> } } = {};
  const guest = (make: any) => make('srv', {
    configSchema: z.object({ flag: z.boolean().optional() }).optional(),
    setup: ({ host }: { host: { services: Record<string, any> } }) => { state.host = host; },
  });
  await bootApp(new ScriptedModel(), 120, 34, (make) => [guest(make)]);
  expect(state.host!.services.setConfig('plugins.srv.flag', true)).toMatchObject({ ok: true });
  expect(JSON.parse(fs.readFileSync(local(), 'utf8'))).toEqual({ plugins: { srv: { flag: true } } });
  expect(checkConfigFiles()).toEqual([]);
  unguardConfigFiles();
  expect((loadConfig().plugins as { srv?: { flag?: boolean } }).srv?.flag).toBe(true);
});

test('a change that would land an incoherent providers map is never asked — the refusal is said instead', async () => {
  fs.mkdirSync(hostStateDir(), { recursive: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  fs.writeFileSync(local(), '{}');
  loadConfig();
  guardConfigFiles();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-guard-root-')));
  const model = new ScriptedModel();
  const incoherent = { ai: { providers: { a: { default: true }, b: { default: true } } } };
  const edit = `printf '%s' '${JSON.stringify(incoherent)}' > '${local()}'`;
  model.script(
    [{ tool: 'run_command', args: { command: edit } }],
    [{ text: 'Rewrote.' }],
  );
  const ui = await bootApp(model, 120, 34, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  await ui.type('rewrite the settings');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write'));
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('was not applied'));
  // No y/n for a file the host cannot take: the refusal line is said, once.
  expect(ui.backend.lastFrame).not.toContain('apply? (y/n)');
  expect(ui.backend.lastFrame).toContain('config.local.json was not applied — config: ai.providers marks 2 defaults (a, b) — exactly one');
  // The accepted settings stay, and the file is left as it is on disk. (The rig's own
  // scripted provider rides the app's config; the file's providers never land.)
  const providers = (ui.config.ai as { providers?: Record<string, unknown> } | undefined)?.providers;
  expect(Object.keys(providers ?? {})).toEqual(['default']);
  expect(JSON.parse(fs.readFileSync(local(), 'utf8'))).toEqual(incoherent);
  await settle(5);
  expect(checkConfigFiles()).toEqual([]);
});

test('a change carrying the removed flat keys is never asked — the gate\'s move line is said instead', async () => {
  fs.mkdirSync(hostStateDir(), { recursive: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  fs.writeFileSync(local(), '{}');
  loadConfig();
  guardConfigFiles();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-guard-root-')));
  const model = new ScriptedModel();
  // The schema strips a flat key it does not carry, so only this line catches one —
  // the same line the start gate refuses with.
  const flat = { ai: { provider: 'openai', baseUrl: 'https://old.example/v1', tokenEnv: 'LLM_TOKEN', model: 'gpt' } };
  const edit = `printf '%s' '${JSON.stringify(flat)}' > '${local()}'`;
  model.script(
    [{ tool: 'run_command', args: { command: edit } }],
    [{ text: 'Rewrote.' }],
  );
  const ui = await bootApp(model, 120, 34, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  await ui.type('rewrite the settings');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write'));
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('was not applied'));
  // No y/n for a file the host cannot take: the migration line is said, once. The
  // terminal wraps the line, so the two rows are asserted apart.
  expect(ui.backend.lastFrame).not.toContain('apply? (y/n)');
  expect(ui.backend.lastFrame).toContain('config.local.json was not applied — config: ai.provider/ai.baseUrl/ai.tokenEnv/ai.model/ai.models/ai.roles are');
  expect(ui.backend.lastFrame).toContain('gone — move them to ai.providers.default (docs/config.md)');
  // The accepted settings stay (the rig's own scripted provider rides the app's
  // config), and the file is left as it is on disk.
  const providers = (ui.config.ai as { providers?: Record<string, unknown> } | undefined)?.providers;
  expect(Object.keys(providers ?? {})).toEqual(['default']);
  expect(JSON.parse(fs.readFileSync(local(), 'utf8'))).toEqual(flat);
  await settle(5);
  expect(checkConfigFiles()).toEqual([]);
});

test('the host\'s own write in another process is not asked about, and no answer can revert it', async () => {
  fs.mkdirSync(hostStateDir(), { recursive: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  fs.writeFileSync(local(), '{}');
  loadConfig();
  guardConfigFiles();
  // Another process — the screen's client — writes through the host's own path
  // (`:config set`): the file and the accepted record move together; this process's
  // SEEN, the daemon's, does not.
  const content = { shell: { autoRun: true } };
  const text = JSON.stringify(content, null, 2);
  fs.writeFileSync(local(), text);
  fs.writeFileSync(acceptedConfigPath(), JSON.stringify({
    'config.local.json': { hash: crypto.createHash('sha256').update(text).digest('hex'), content },
  }, null, 2));
  // Not a change: no question, and nothing to answer no to.
  expect(checkConfigFiles()).toEqual([]);
  expect(autoRun(loadConfig())).toBe(true);
  expect(fs.readFileSync(local(), 'utf8')).toBe(text);
  expect(fs.readdirSync(hostStateDir()).filter((f) => f.includes('.rejected-'))).toEqual([]);
});
