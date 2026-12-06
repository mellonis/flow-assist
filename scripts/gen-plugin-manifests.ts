// The manifest's `commands`, generated from a plugin's own source — the same idiom as
// `packages/wire/scripts/gen.ts`: one renderer, a checked-in artifact, and a pin test
// (`src/__tests__/plugin-manifest-commands.test.ts`) that fails when the two drift.
//
// A plugin declares its command METADATA once (`export const commandMeta: CommandMeta[]`)
// and its builder consumes it, so the manifest and the command the host registers are one
// source. This script reads that export by importing the plugin's ENTRY module and calling
// nothing: no `make`, no manager, no `setup`, no server — the door `readPluginSchemas`
// takes for a settings schema (src/loader/build.ts). It then writes the `commands` field of
// the plugin's manifest.json, leaving every other field as written by hand.
//
// Why a manifest at all: the CLIENT never imports a brain-only plugin (docs/plugins.md,
// "Where the halves run"), so its manifest is the only static place a client-side list can
// learn its commands from.
//
// Run it (`bun scripts/gen-plugin-manifests.ts`) after changing a commandMeta export; a
// hand edit of a manifest's `commands` fails the pin.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { DeclaredCommand } from '../src/loader/manifest-commands.js';

/** The directory the in-tree plugins live in. */
export const PLUGINS_DIR = fileURLToPath(new URL('../plugins-available/', import.meta.url));

/** Plugin names in `plugins-available/`, by the directories that carry a manifest. */
export function pluginDirs(): string[] {
  return fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .filter((d) => fs.existsSync(path.join(PLUGINS_DIR, d.name, 'manifest.json')))
    .map((d) => d.name)
    .sort();
}

// A plugin dir's entry FILE — the same rule the loader uses (package.json's `main`, then
// the conventional paths), so what is generated is what the host imports.
function entryOf(dir: string): string {
  const pkgFile = path.join(dir, 'package.json');
  if (fs.existsSync(pkgFile)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')) as { main?: unknown };
      if (typeof pkg.main === 'string' && pkg.main) {
        const entry = path.join(dir, pkg.main);
        if (fs.existsSync(entry)) return entry;
      }
    } catch { /* a malformed package.json falls through */ }
  }
  for (const candidate of ['./src/index.ts', './index.ts']) {
    const entry = path.join(dir, candidate);
    if (fs.existsSync(entry)) return entry;
  }
  throw new Error(`${dir}: no entry file (package.json main or ./src/index.ts)`);
}

// What a `commandMeta` entry may say — the same shape the manifest carries, and nothing
// else: a typo is a build error here, not a field no one reads.
function checked(raw: unknown): DeclaredCommand[] {
  if (!Array.isArray(raw)) throw new Error('commandMeta is not a list');
  const out: DeclaredCommand[] = [];
  for (const [i, one] of raw.entries()) {
    if (!one || typeof one !== 'object' || Array.isArray(one)) throw new Error(`commandMeta[${i}] is not an object`);
    const { name, usage, description, chat, ...rest } = one as Record<string, unknown>;
    if (Object.keys(rest).length) throw new Error(`commandMeta[${i}] has fields a manifest cannot carry: ${Object.keys(rest).join(', ')}`);
    if (typeof name !== 'string' || !name.trim()) throw new Error(`commandMeta[${i}].name is not a word`);
    if (usage !== undefined && typeof usage !== 'string') throw new Error(`commandMeta[${i}].usage is not a string`);
    if (description !== undefined && typeof description !== 'string') throw new Error(`commandMeta[${i}].description is not a string`);
    if (chat !== undefined && typeof chat !== 'boolean') throw new Error(`commandMeta[${i}].chat is not a boolean`);
    out.push({
      name,
      ...(typeof usage === 'string' ? { usage } : {}),
      ...(typeof description === 'string' ? { description } : {}),
      ...(chat === true ? { chat: true } : {}),
    });
  }
  return out;
}

/** What a plugin's manifest `commands` must hold: its exported `commandMeta`, or none. */
export async function renderPluginCommands(dir: string): Promise<DeclaredCommand[]> {
  const mod = (await import(pathToFileURL(entryOf(dir)).href)) as { commandMeta?: unknown };
  if (mod.commandMeta === undefined) return [];
  return checked(mod.commandMeta);
}

// JSON as the manifests are written by hand: two-space objects, an array of words on one
// line. Deterministic, so a regen is a no-op diff.
function render(value: unknown, indent = 0): string {
  const pad = ' '.repeat(indent);
  const inner = ' '.repeat(indent + 2);
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    if (value.every((v) => v === null || typeof v !== 'object')) return `[${value.map((v) => JSON.stringify(v)).join(', ')}]`;
    return `[\n${value.map((v) => `${inner}${render(v, indent + 2)}`).join(',\n')}\n${pad}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.length) return '{}';
    return `{\n${entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${render(v, indent + 2)}`).join(',\n')}\n${pad}}`;
  }
  return JSON.stringify(value);
}

// The manifest text with `commands` set (or absent, when there are none): the field goes
// beside `tools`, where a reader looks for what the plugin brings, and every other field
// keeps its order and its value.
export function renderManifest(manifest: Record<string, unknown>, commands: readonly DeclaredCommand[]): string {
  const out: Record<string, unknown> = {};
  const put = () => { if (commands.length) out.commands = commands.map((c) => ({ ...c })); };
  const after = new Set(['tools', 'skills']);
  let placed = false;
  for (const [key, value] of Object.entries(manifest)) {
    if (key === 'commands') continue;
    out[key] = value;
    if (!placed && after.has(key)) { put(); placed = true; }
  }
  if (!placed) put();
  return `${render(out)}\n`;
}

/** Writes every plugin's manifest commands; answers the paths whose text changed. */
export async function writePluginManifests(): Promise<string[]> {
  const changed: string[] = [];
  for (const name of pluginDirs()) {
    const dir = path.join(PLUGINS_DIR, name);
    const file = path.join(dir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const text = renderManifest(manifest, await renderPluginCommands(dir));
    if (text !== fs.readFileSync(file, 'utf8')) { fs.writeFileSync(file, text); changed.push(file); }
  }
  return changed;
}

// Run as a script writes them; imported by the pin test it only renders.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const changed = await writePluginManifests();
  if (!changed.length) console.log('plugin manifests: commands are up to date');
  for (const file of changed) console.log(`plugin manifests: wrote ${path.relative(process.cwd(), file)}`);
}
