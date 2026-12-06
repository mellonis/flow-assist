// The pin: each bundled plugin's checked-in `manifest.json` says what its own `commandMeta`
// renders (scripts/gen-plugin-manifests.ts), exactly — the idiom `packages/wire`'s schema
// test holds for its generated artifact. A hand edit of the `commands` field, or a changed
// `commandMeta` that was never regenerated, fails here. `commands: []` is not "no
// commands": an absent field is, so an empty list written by hand fails too.
//
// The walk imports only what the loader would: a manifest that parses, not a plugin in
// another language, compatible with this host, and (under `bundledOnly`, this pin) a path
// the repository ships. A plugin dropped into `plugins-available/` by hand is never
// imported here — the host suite must pass with the directory empty.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PLUGINS_DIR, discoverPlugins, renderPluginCommands } from '../../scripts/gen-plugin-manifests.ts';
import { declaredCommands } from '../loader/manifest-commands.ts';
import { HOST_API } from '../version.ts';

const tmpRoot = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'fa-manifest-pin-'));
const fixture = (root: string, name: string, manifest: string, body = "throw new Error('the pin imported a plugin it should not have');\n"): void => {
  fs.mkdirSync(path.join(root, 'plugins-available', name), { recursive: true });
  fs.writeFileSync(path.join(root, 'plugins-available', name, 'manifest.json'), manifest);
  if (body) fs.writeFileSync(path.join(root, 'plugins-available', name, 'index.ts'), body);
};

for (const { name, dir } of discoverPlugins(PLUGINS_DIR, { bundledOnly: true }).plugins) {
  test(`${name}: the manifest's commands are what the generator produces`, async () => {
    const file = path.join(dir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as { commands?: unknown };
    const rendered = await renderPluginCommands(dir);
    // The field whole, not as `declaredCommands` reads it: a stray key is a drift a
    // hand-edited manifest would otherwise hide.
    expect(manifest.commands).toEqual(rendered.length ? rendered : undefined);
    // And it says the same thing the runtime reader makes of it, so a manifest the pin
    // passes cannot read differently to the client.
    expect(declaredCommands(manifest.commands)).toEqual(rendered);
  });
}

// The gates, before any import: each fixture's module would throw if the walk reached it.
test('the walk skips every plugin it may not import, and says why — never runs its module', () => {
  const root = tmpRoot();
  const dir = path.join(root, 'plugins-available');
  fixture(root, 'broken', '{ not json');
  fixture(root, 'remote', JSON.stringify({ name: 'remote', hostApi: HOST_API, run: ['node', 'server.js'] }));
  fixture(root, 'too-new', JSON.stringify({ name: 'too-new', hostApi: HOST_API + 100 }));
  fixture(root, 'dropped-in', JSON.stringify({ name: 'dropped-in', hostApi: HOST_API }));
  const found = discoverPlugins(dir, { bundledOnly: true });
  expect(found.plugins).toEqual([]);
  expect(Object.fromEntries(found.skipped.map((s) => [s.name, s.why]))).toEqual({
    broken: 'manifest.json is not valid JSON',
    'too-new': expect.stringContaining('incompatible'),
    remote: 'a plugin in another language — its manifest is hand-written',
    'dropped-in': 'not in the repository — its module is not imported',
  });
});

test('the walk skips an enabled plugin the person has not trusted', () => {
  const root = tmpRoot();
  fixture(root, 'fresh', JSON.stringify({ name: 'fresh', hostApi: HOST_API }));
  fs.mkdirSync(path.join(root, 'plugins-enabled'), { recursive: true });
  fs.symlinkSync(path.join(root, 'plugins-available', 'fresh'), path.join(root, 'plugins-enabled', 'fresh'));
  const found = discoverPlugins(path.join(root, 'plugins-available'), {
    enabledDir: path.join(root, 'plugins-enabled'),
    trust: { file: path.join(root, 'plugins.trusted.json'), modelShell: false },
  });
  expect(found.plugins).toEqual([]);
  expect(found.skipped).toEqual([{ name: 'fresh', why: 'not trusted — its module is not imported' }]);
});

test('an empty plugins-available/ has nothing to pin', () => {
  expect(discoverPlugins(path.join(tmpRoot(), 'plugins-available')).plugins).toEqual([]);
});
