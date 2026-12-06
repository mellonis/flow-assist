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
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { THIS_HOST, pluginCompat, readPluginManifest } from '../src/loader/compat.js';
import { isRemoteManifest } from '../src/remote/transport.js';
import { isTrustedNow, pluginTrustOf, type TrustOptions } from '../src/loader/trust.js';
import type { DeclaredCommand } from '../src/loader/manifest-commands.js';

/** The directory the in-tree plugins live in. */
export const PLUGINS_DIR = fileURLToPath(new URL('../plugins-available/', import.meta.url));

/** A plugin the walk may import: its name and the directory its manifest is in. */
export interface PluginDir { name: string; dir: string }

export interface DiscoverOptions {
  // The enabled dir and trust record, where the caller has them: a plugin the person has
  // not trusted is not imported. Absent — a maintainer's build walk over the repository's
  // own plugins, whose files are the repository's.
  enabledDir?: string;
  trust?: TrustOptions;
  // Only a directory the REPOSITORY ships — a path in its git index. The pin under
  // `bun test` walks this way: a plugin dropped into `plugins-available/` by hand is a
  // module this suite must never execute. Not a git checkout (`git` gone, an archive):
  // nothing is a bundled plugin, so the pin passes trivially rather than run stranger code.
  bundledOnly?: boolean;
}

export interface Discovered {
  plugins: PluginDir[];
  // Every directory left alone, with the reason — said where the walk runs (the pin or the
  // script's own output), never silently.
  skipped: Array<{ name: string; why: string }>;
}

// Whether `dir` is a path the repository ships, by its git index. A directory that is not
// tracked (a hand-dropped plugin) or a checkout with no `.git` (an archive) answers false.
function isBundled(dir: string): boolean {
  const root = path.dirname(dir);
  const rel = path.relative(root, dir);
  const r = spawnSync('git', ['-C', root, 'ls-files', '--error-unmatch', '--', `${rel}/manifest.json`], { encoding: 'utf8' });
  return r.status === 0 && !!r.stdout.trim();
}

// The directories a walk may import, by the same gates the loader holds before it imports
// a plugin (src/loader/build.ts): a manifest that parses, not a plugin in another language
// (its commands are hand-written), compatible with this host, trusted where the caller has
// a trust record, and — under `bundledOnly` — a path the repository ships. A directory
// without a manifest is not a plugin and is not listed.
export function discoverPlugins(root: string = PLUGINS_DIR, options: DiscoverOptions = {}): Discovered {
  const out: Discovered = { plugins: [], skipped: [] };
  const names = fs.existsSync(root)
    ? fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name).sort()
    : [];
  for (const name of names) {
    const dir = path.join(root, name);
    if (!fs.existsSync(path.join(dir, 'manifest.json'))) continue;
    const skip = (why: string) => out.skipped.push({ name, why });
    const manifest = readPluginManifest(dir);
    if (manifest === null) { skip('manifest.json is not valid JSON'); continue; }
    if (isRemoteManifest(manifest)) { skip('a plugin in another language — its manifest is hand-written'); continue; }
    const compat = pluginCompat(manifest, THIS_HOST);
    if (!compat.ok) { skip(compat.reason); continue; }
    if (options.bundledOnly && !isBundled(dir)) { skip('not in the repository — its module is not imported'); continue; }
    if (options.enabledDir && !isTrustedNow(pluginTrustOf(options.enabledDir, name, options.trust))) { skip('not trusted — its module is not imported'); continue; }
    out.plugins.push({ name, dir });
  }
  return out;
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
  for (const { dir } of discoverPlugins().plugins) {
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
