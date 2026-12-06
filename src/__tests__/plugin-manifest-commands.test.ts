// The pin: each plugin's checked-in `manifest.json` says what its own `commandMeta` renders
// (scripts/gen-plugin-manifests.ts), exactly — the idiom `packages/wire`'s schema test
// holds for its generated artifact. A hand edit of the `commands` field, or a changed
// `commandMeta` that was never regenerated, fails here. `commands: []` is not "no
// commands": an absent field is, so an empty list written by hand fails too.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { PLUGINS_DIR, pluginDirs, renderPluginCommands } from '../../scripts/gen-plugin-manifests.ts';
import { declaredCommands } from '../loader/manifest-commands.ts';

for (const name of pluginDirs()) {
  test(`${name}: the manifest's commands are what the generator produces`, async () => {
    const file = path.join(PLUGINS_DIR, name, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as { commands?: unknown };
    const rendered = await renderPluginCommands(path.join(PLUGINS_DIR, name));
    // The field whole, not as `declaredCommands` reads it: a stray key is a drift a
    // hand-edited manifest would otherwise hide.
    expect(manifest.commands).toEqual(rendered.length ? rendered : undefined);
    // And it says the same thing the runtime reader makes of it, so a manifest the pin
    // passes cannot read differently to the client.
    expect(declaredCommands(manifest.commands)).toEqual(rendered);
  });
}

test('a plugin that registers commands declares them — mcp is in its manifest', async () => {
  const dir = path.join(PLUGINS_DIR, 'mcp');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { commands?: Array<{ name: string; chat?: boolean }> };
  expect(manifest.commands?.map((c) => c.name)).toEqual(['mcp']);
  expect(manifest.commands?.[0]?.chat).toBe(true);
});
