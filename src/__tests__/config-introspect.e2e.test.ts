// Reading a plugin's settings schema is the host's work: `config set plugins.<name>.<key>`
// must know the plugin's schema without starting the plugin — no factory, no setup, no
// network, no retry timer left behind.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RETRY } from '../../plugins-available/mcp/src/servers.ts';
import { pluginTrustPath } from '../loader/trust';
import { saveConfigUnset } from '../config/load';
import { runConfig } from '../main';
import { HOST_API } from '../version';

afterEach(() => {
  saveConfigUnset('plugins.mcp.servers.sentry.connectTimeoutMs');
  saveConfigUnset('plugins.marker.flag');
  delete (globalThis as Record<string, unknown>).__introspectBuild;
  delete (globalThis as Record<string, unknown>).__introspectSetup;
});

// A plugin whose builder and setup record that they ran; its schema is exported as pure
// metadata, which is all a `config set` needs.
function markerPlugin(root: string): string {
  const dir = join(root, 'plugins-available', 'marker');
  const enabled = join(root, 'plugins-enabled');
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(enabled, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'marker', main: './src/index.ts' }));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ name: 'marker', version: '1.0.0', hostApi: HOST_API }));
  writeFileSync(join(dir, 'src', 'index.ts'), `
    export const configSchema = (z) => z.object({ flag: z.boolean().optional() });
    export default function build({ make, z }) {
      globalThis.__introspectBuild = (globalThis.__introspectBuild ?? 0) + 1;
      return make('marker', {
        configSchema: configSchema(z),
        setup: () => { globalThis.__introspectSetup = (globalThis.__introspectSetup ?? 0) + 1; },
      });
    }`);
  symlinkSync(dir, join(enabled, 'marker'));
  return enabled;
}

test('config set of a plugin key reaches its schema without starting the plugin', async () => {
  const enabled = markerPlugin(mkdtempSync(join(tmpdir(), 'fa-introspect-')));
  const repo = { enabledPlugins: async () => ['marker'], list: async () => [] } as never;
  const out: string[] = [];
  const err: string[] = [];
  await runConfig(['set', 'plugins.marker.flag', 'true'], {}, repo, { out: (l) => out.push(l), err: (l) => err.push(l) }, { enabledDir: enabled });
  expect(out).toEqual(['true']);
  expect((globalThis as Record<string, unknown>).__introspectBuild ?? 0).toBe(0);
  expect((globalThis as Record<string, unknown>).__introspectSetup ?? 0).toBe(0);
  // Reading a schema is not the first start: it records no trust.
  expect(existsSync(pluginTrustPath())).toBe(false);
});

// The MCP plugin schedules its first retry when it is BUILT; a `config set` of one of its
// keys must never reach that point. Port 1 on loopback refuses the connection, so the
// first attempt fails at once and a retry (5 s or more) is what a started plugin leaves
// behind.
test('a config set of a plugin key exits without a live retry timer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fa-introspect-timer-'));
  const enabled = join(root, 'plugins-enabled');
  mkdirSync(enabled, { recursive: true });
  symlinkSync(join(import.meta.dirname, '..', '..', 'plugins-available', 'mcp'), join(enabled, 'mcp'));
  const repo = { enabledPlugins: async () => ['mcp'], list: async () => [] } as never;
  const config = { plugins: { mcp: { servers: { sentry: { url: 'http://127.0.0.1:1', connectTimeoutMs: 40 } } } } };
  const out: string[] = [];
  const err: string[] = [];
  const retries = new Set<unknown>();
  const realSet = globalThis.setTimeout;
  // Only the plugin's own retry waits: the client's per-request abort timer is short and
  // cleared by the request that armed it. The threshold is the schedule's own first
  // delay, so a changed schedule cannot make this pin green on red.
  globalThis.setTimeout = ((fn: Parameters<typeof setTimeout>[0], ms?: number, ...args: unknown[]) => {
    const timer = realSet(fn, ms, ...args);
    if ((ms ?? 0) >= RETRY.delays[0]!) retries.add(timer);
    return timer;
  }) as typeof setTimeout;
  try {
    await runConfig(['set', 'plugins.mcp.servers.sentry.connectTimeoutMs', '8000'], config, repo, { out: (l) => out.push(l), err: (l) => err.push(l) }, { enabledDir: enabled });
  } finally {
    globalThis.setTimeout = realSet;
    for (const timer of retries) clearTimeout(timer as ReturnType<typeof setTimeout>);
  }
  expect(retries.size).toBe(0);
  expect(out).toEqual(['8000']);
});
