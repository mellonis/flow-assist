// The client's finders read a brain-only plugin's `agents`, `scopes` and `skills` from disk:
// the App's own `agentPlugins` service lists the plugin, though this process never loads it.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TestBackend, flush } from '@flowtty/core/testing';
import { renderApp } from '../runtime/app';
import { makeFactory } from '../loader/plugin';
import { trustPlugin } from '../loader/trust';
import { HOST_API } from '../version';
import { localBrainRig } from './helpers/local-rig.ts';
import { trackApp } from './helpers/scripted';

test('the App offers a trusted brain-only plugin to the client finders, and drops it once untrusted', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-brain-only-'));
  const enabledDir = path.join(root, 'plugins-enabled');
  const pluginDir = path.join(root, 'plugins-available', 'journal');
  fs.mkdirSync(enabledDir, { recursive: true });
  fs.mkdirSync(path.join(pluginDir, 'scopes'), { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify({ name: 'journal', version: '0.1.0', hostApi: HOST_API, brainOnly: true, scopes: ['scopes/base.md'] }));
  fs.writeFileSync(path.join(pluginDir, 'scopes', 'base.md'), '---\ndescription: the journal\ntools: plainlog_day\n---\n');
  // No `index.mjs`: the client never imports it.
  fs.symlinkSync(pluginDir, path.join(enabledDir, 'journal'));
  const trustFile = path.join(root, 'plugins.trusted.json');
  fs.writeFileSync(trustFile, JSON.stringify({ firstStartDone: true, dirs: {}, forgotten: {} }));
  const trust = { file: trustFile, modelShell: false };
  expect(trustPlugin(enabledDir, 'journal', { ...trust, yes: true }).ok).toBe(true);

  let captured: { agentPlugins?: () => unknown } | undefined;
  const make = makeFactory();
  const capture = make('capture', {
    setup: (api: unknown) => { captured = (api as { host: { services: { agentPlugins?: () => unknown } } }).host.services; },
  });
  const mount = async () => {
    const config: Record<string, unknown> = {};
    const backend = new TestBackend(80, 24);
    const handle = trackApp(await renderApp(backend, {
      plugins: [capture], config, onExit: () => {},
      brainClient: localBrainRig(config).factory,
      site: { skipped: new Map(), untrusted: [], enabledDir, trust },
    }));
    await flush();
    return handle;
  };

  try {
    const first = await mount();
    const listed = (captured?.agentPlugins?.() ?? []) as Array<{ name: string; dir: string }>;
    expect(listed.map((p) => p.name)).toContain('journal');
    expect(listed.find((p) => p.name === 'journal')?.dir).toBe(fs.realpathSync(pluginDir));
    first.unmount();

    // Forgot the trust: the same directory offers nothing.
    fs.writeFileSync(trustFile, JSON.stringify({ firstStartDone: true, dirs: {}, forgotten: {} }));
    const second = await mount();
    const after = (captured?.agentPlugins?.() ?? []) as Array<{ name: string }>;
    expect(after.map((p) => p.name)).not.toContain('journal');
    second.unmount();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
