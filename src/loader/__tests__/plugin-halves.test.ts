// The plugin half-loading split (docs/plugins.md, "Where the halves run"): a plugin whose
// manifest says `brainOnly` is the daemon's alone — the client skips it BEFORE importing
// its module, so its tools, its MCP connections and its `setup` stay in the brain. A
// plugin with a client half loads in both processes, and the panel that loads one while
// the app runs honours the same declaration.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadPlugins, loadTrustedPlugin } from '../build';
import { createPluginRepo } from '../repo';
import { setupBrainPlugins } from '../../server/brain-plugins';
import { ScriptedModel, bootApp } from '../../__tests__/helpers/scripted';

function writePlugin(root: string, name: string, manifest: Record<string, unknown>, body: string): string {
  const dir = path.join(root, 'plugins-available', name);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name, version: '0.1.0', hostApi: 4, ...manifest }));
  fs.writeFileSync(path.join(dir, 'src', 'index.ts'), body);
  fs.symlinkSync(dir, path.join(root, 'plugins-enabled', name));
  return dir;
}

function machine(): { root: string; enabledDir: string; availableDir: string; trust: { file: string; modelShell: boolean } } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-halves-'));
  const availableDir = path.join(root, 'plugins-available');
  const enabledDir = path.join(root, 'plugins-enabled');
  fs.mkdirSync(availableDir, { recursive: true });
  fs.mkdirSync(enabledDir, { recursive: true });
  return { root, enabledDir, availableDir, trust: { file: path.join(root, 'plugins.trusted.json'), modelShell: false } };
}

test('the client never imports a brain-only plugin; a two-half plugin loads in both processes', async () => {
  const m = machine();
  const slothMark = path.join(m.root, 'sloth.imported');
  const painterMark = path.join(m.root, 'painter.imported');
  writePlugin(m.root, 'sloth', { brainOnly: true }, `
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(slothMark)}, 'imported');
export default function build({ make }: any) { return make('sloth', { name: 'sloth', tools: [] }); }
`);
  writePlugin(m.root, 'painter', {}, `
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(painterMark)}, 'imported');
export default function build({ make }: any) { return make('painter', { name: 'painter', surface: 'main', components: {} }); }
`);
  const repo = createPluginRepo({ availableDir: m.availableDir, enabledDir: m.enabledDir, projectRoot: m.root });
  const load = (role: 'brain' | 'client') => loadPlugins({ config: {}, repo, renders: {}, enabledDir: m.enabledDir, trust: m.trust, role });

  // The client's process: sloth's module is never imported (its marker is absent), the
  // two-half plugin is (its screen is drawn here).
  const client = await load('client');
  const clientNames = client.map((p) => p.name);
  expect(clientNames).toContain('painter');
  expect(clientNames).not.toContain('sloth');
  expect(fs.existsSync(slothMark)).toBe(false);
  expect(fs.existsSync(painterMark)).toBe(true);

  // The brain's process: both, so the daemon's tools are honest.
  const brain = await load('brain');
  const brainNames = brain.map((p) => p.name);
  expect(brainNames).toContain('painter');
  expect(brainNames).toContain('sloth');
  expect(fs.existsSync(slothMark)).toBe(true);
});

test('the declaration is honoured wherever a plugin loads: the panel refuses to import a brain-only one', async () => {
  const m = machine();
  const mark = path.join(m.root, 'sloth.imported');
  writePlugin(m.root, 'sloth', { brainOnly: true }, `
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(mark)}, 'imported');
export default function build({ make }: any) { return make('sloth', { name: 'sloth', tools: [] }); }
`);
  const repo = createPluginRepo({ availableDir: m.availableDir, enabledDir: m.enabledDir, projectRoot: m.root });
  await loadPlugins({ config: {}, repo, renders: {}, enabledDir: m.enabledDir, trust: m.trust, role: 'client' });
  await expect(loadTrustedPlugin('sloth', { config: {}, enabledDir: m.enabledDir, renders: {}, trust: m.trust, role: 'client' }))
    .rejects.toThrow('daemon-only (brain) — the daemon loads it');
  expect(fs.existsSync(mark)).toBe(false);
  // The brain's panel path loads it.
  expect((await loadTrustedPlugin('sloth', { config: {}, enabledDir: m.enabledDir, renders: {}, trust: m.trust })).name).toBe('sloth');
  expect(fs.existsSync(mark)).toBe(true);
});

test('the daemon runs the brain half\'s setup, and a two-half plugin runs it twice', async () => {
  const m = machine();
  const log = path.join(m.root, 'setup.log');
  writePlugin(m.root, 'painter', {}, `
import fs from 'node:fs';
export default function build({ make }: any) {
  return make('painter', { name: 'painter', components: {}, setup: (api: any) => {
    fs.appendFileSync(${JSON.stringify(log)}, 'setup\\n');
    api.host.services.pushLog('seeded from setup');
    api.host.services.chatNote('connected');
  } });
}
`);
  // The client process: the App loads the plugin and runs its setup.
  const ui = await bootApp(new ScriptedModel(), 100, 28, undefined, {}, { dirs: { available: m.availableDir, enabled: m.enabledDir } });
  // The brain process: the daemon loads the same plugin and runs its setup there, with
  // the daemon's own surface — the log and the conversation's news (a toast on the wire).
  const repo = createPluginRepo({ availableDir: m.availableDir, enabledDir: m.enabledDir, projectRoot: m.root });
  const brain = await loadPlugins({ config: {}, repo, renders: {}, enabledDir: m.enabledDir, trust: m.trust, role: 'brain' });
  const logs: string[] = [];
  const toasts: string[] = [];
  setupBrainPlugins({ config: {}, services: { pushLog: (line: string) => logs.push(line), showMessage: (text: string) => toasts.push(text) }, plugins: brain });
  expect(fs.readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(2);
  expect(logs).toContain('seeded from setup');
  expect(toasts).toContain('[painter] connected');
  ui.app.unmount();
});

// The screens the model opens are the CLIENT'S: a tool of a brain half (`canvas_open`)
// has one door — the plugin host's `open` (src/runtime/plugin-api.ts). The App binds it
// on its side (`src/runtime/app.tsx`); the brain's half must bind the same door to the
// daemon's screens service (the screen broker asks the client, `src/server/screen-broker.ts`),
// or the tool answers "this host cannot open a screen" while the machinery idles.
test('the brain half opens the person screens through the daemon: its host.open/close are wired like the App\'s', async () => {
  const m = machine();
  writePlugin(m.root, 'opener', {}, `
export default function build({ make }: any) {
  return make('opener', {
    name: 'opener',
    tools: [],
    setup: (api: any) => { (globalThis as any).__openerHost = api.host; },
  });
}
`);
  const repo = createPluginRepo({ availableDir: m.availableDir, enabledDir: m.enabledDir, projectRoot: m.root });
  const brain = await loadPlugins({ config: {}, repo, renders: {}, enabledDir: m.enabledDir, trust: m.trust, role: 'brain' });
  const opened: Array<[string, string, unknown]> = [];
  const closed: Array<[string, string]> = [];
  setupBrainPlugins({
    config: {},
    services: {
      pushLog: () => {},
      screens: {
        open: async (from: string, screen: string, params?: unknown) => {
          opened.push([from, screen, params]);
          return { ok: true, text: `opened ${screen}` };
        },
        close: async (from: string, screen: string) => {
          closed.push([from, screen]);
          return { ok: true, text: `closed ${screen}` };
        },
      },
    },
    plugins: brain,
  });
  const host = (globalThis as Record<string, unknown>).__openerHost as {
    open?: (screen: string, params?: Record<string, unknown>) => Promise<unknown>;
    close?: (screen: string) => Promise<unknown>;
  };
  // The door is there (an older host has neither — the plugin checks), and it carries
  // the plugin's name and the params to the daemon's service, the answer its words.
  expect(await host.open!('board', { q: 1 })).toEqual({ ok: true, text: 'opened board' });
  expect(opened).toEqual([['opener', 'board', { q: 1 }]]);
  expect(await host.close!('board')).toEqual({ ok: true, text: 'closed board' });
  expect(closed).toEqual([['opener', 'board']]);
  delete (globalThis as Record<string, unknown>).__openerHost;
});
