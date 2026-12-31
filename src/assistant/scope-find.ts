// Where scope files are, read at the moment of the call (no cache: the file is read at each
// start). Three places, the agent files' own (./agent-find.ts), with one directory more:
//
// - the project's: `<project>/.flow-assist/scopes/*.md`, `<project>` being the git top
//   level of the shell's directory (else the directory itself). Read only inside
//   `shell.roots`, by real path: a file that is a link out of the roots is refused, a file
//   over the cap is an error, and with no roots set nothing is read at all.
// - the person's: `scopes/*.md` in the directory the host keeps its settings in.
// - a plugin's: the files its `manifest.json` lists under `scopes`, paths inside the
//   plugin's directory. Named `<plugin>/<name>`.
//
// `global` and `bare` are built-in, not files: a project or person file of those names is
// refused, and the names resolve without one. A project scope and a person's of one name:
// the project's is offered, the person's is kept as shadowed. A file with errors is never
// offered; its errors are returned.
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir } from '../config/load.js';
import { readPluginManifest } from '../loader/compat.js';
import { gitRootOf } from './sessions.js';
import { realOf, shellRoots, within } from './shell.js';
import { isLinkOut, type FindAgentsInput } from './agent-find.js';
import { parseScopeFile, scopeNameOf, SCOPE_CAP, type Scope, type ScopeError, type ScopeSource } from './scope-file.js';

export const PROJECT_SCOPES_DIR = path.join('.flow-assist', 'scopes');
export const BUILTIN_SCOPES: readonly ('global' | 'bare')[] = ['global', 'bare'];

export interface FoundScope extends Scope {
  id: string; // the name, or `<plugin>/<name>` for a plugin's
}
export interface FailedScope {
  id: string;
  path: string;
  source: ScopeSource;
  errors: ScopeError[];
}
export interface FoundScopes {
  scopes: FoundScope[]; // offered, project first, then the person's, then plugins'
  shadowed: FoundScope[]; // a person's scope hidden by a project scope of its name
  failed: FailedScope[];
  errors: ScopeError[]; // every failed file's errors, flat
  projectRead: boolean; // false — `shell.roots` is unset, so no project scope is read
  projectDir: string | null; // where the project's scopes are looked for
  personDir: string;
}
export type FindScopesInput = FindAgentsInput;

// A built-in scope as a found one: a marker — the resolver reads `global` and `bare` by
// their names, never by their fields.
export function builtinScope(name: 'global' | 'bare'): FoundScope {
  return { name, id: name, include: [], exclude: [], tools: null, skills: null, preload: [], drop: null, auto: null, writes: null, path: '', source: { kind: 'builtin' }, hash: '' };
}

export function findScopes({ config, cwd, plugins = [], personDir = path.join(hostStateDir(), 'scopes') }: FindScopesInput): FoundScopes {
  const out: FoundScopes = { scopes: [], shadowed: [], failed: [], errors: [], projectRead: true, projectDir: null, personDir };
  const fail = (id: string, file: string, source: ScopeSource, errors: ScopeError[]) => {
    out.failed.push({ id, path: file, source, errors });
    out.errors.push(...errors);
  };
  const refuse = (id: string, file: string, source: ScopeSource, message: string) => fail(id, file, source, [{ path: file, line: 1, message }]);
  const idTaken = (id: string) => out.scopes.some((s) => s.id === id);

  const load = (file: string, source: ScopeSource, idOf: (name: string) => string, allow: (real: string) => string | null): FoundScope | null => {
    const name = scopeNameOf(file) ?? path.basename(file);
    const id = idOf(name);
    if ((BUILTIN_SCOPES as readonly string[]).includes(name) && id === name) {
      refuse(id, file, source, `"${name}" is a built-in scope — a file cannot take its name`);
      return null;
    }
    const real = realOf(file);
    const why = allow(real);
    if (why) { refuse(id, file, source, why); return null; }
    let bytes: Buffer;
    try {
      const st = fs.statSync(real);
      if (!st.isFile()) return null; // a directory, a FIFO — never read
      if (st.size > SCOPE_CAP) { refuse(id, file, source, `the file is larger than ${SCOPE_CAP / 1024} KiB`); return null; }
      bytes = fs.readFileSync(real);
    } catch (e) {
      refuse(id, file, source, `the file cannot be read: ${(e as Error).message}`);
      return null;
    }
    const parsed = parseScopeFile(file, bytes, source);
    if (!parsed.ok) { fail(id, file, source, parsed.errors); return null; }
    return { ...parsed.scope, id };
  };
  const mdFiles = (dir: string): string[] => {
    try { return fs.readdirSync(dir).filter((n) => n.endsWith('.md')).sort().map((n) => path.join(dir, n)); } catch { return []; }
  };

  // The project's — read only when the shell's directory is known.
  const roots = shellRoots(config).map(realOf);
  if (cwd === null) out.projectRead = false;
  else {
    const realCwd = realOf(path.resolve(cwd));
    const base = gitRootOf(realCwd) ?? realCwd;
    const projectDir = path.join(base, PROJECT_SCOPES_DIR);
    out.projectDir = projectDir;
    const project: ScopeSource = { kind: 'project' };
    if (!roots.length) out.projectRead = false;
    else if (isLinkOut(projectDir, roots)) refuse('.flow-assist/scopes', projectDir, project, 'the scopes directory is a link out of shell.roots — not read');
    else if (roots.some((r) => within(realOf(projectDir), r))) {
      for (const file of mdFiles(projectDir)) {
        const s = load(file, project, (n) => n, (real) => (roots.some((r) => within(real, r)) ? null : 'the file is a link out of shell.roots — not read'));
        if (s) out.scopes.push(s);
      }
    }
  }

  // The person's.
  const person: ScopeSource = { kind: 'person' };
  for (const file of mdFiles(personDir)) {
    const s = load(file, person, (n) => n, () => null);
    if (!s) continue;
    if (idTaken(s.id)) out.shadowed.push(s); else out.scopes.push(s);
  }

  // The plugins'.
  for (const plugin of plugins) {
    const manifest = readPluginManifest(plugin.dir);
    const listed = manifest?.scopes;
    if (listed === undefined) continue;
    const source: ScopeSource = { kind: 'plugin', plugin: plugin.name };
    const manifestFile = path.join(plugin.dir, 'manifest.json');
    if (!Array.isArray(listed) || !listed.every((p) => typeof p === 'string' && p)) {
      refuse(`${plugin.name}/`, manifestFile, source, '"scopes" is not a list of paths inside the plugin');
      continue;
    }
    const realDir = realOf(plugin.dir);
    for (const p of listed as string[]) {
      const file = path.resolve(plugin.dir, p);
      const s = load(file, source, (n) => `${plugin.name}/${n}`, (real) => (within(real, realDir) && real !== realDir ? null : `"${p}" is outside the plugin's directory`));
      if (!s) continue;
      if (idTaken(s.id)) refuse(s.id, file, source, `another file of the plugin already has the scope name «${s.name}»`);
      else out.scopes.push(s);
    }
  }
  return out;
}

export type ResolvedScopeName =
  | { ok: true; scope: FoundScope }
  | { ok: false; reason: 'unknown' | 'ambiguous' | 'broken'; message: string; candidates?: string[] };

// The scope a name means: a built-in, the exact name (a project's, a person's, or a
// plugin's `<plugin>/<name>`), else a plugin scope's short name when exactly one carries
// it. A shadowed scope is never resolved by its plain name — only the winner is offered.
export function resolveScopeName(raw: string, found: Pick<FoundScopes, 'scopes' | 'failed'>): ResolvedScopeName {
  const name = raw.trim();
  if ((BUILTIN_SCOPES as readonly string[]).includes(name)) return { ok: true, scope: builtinScope(name as 'global' | 'bare') };
  const exact = found.scopes.find((s) => s.id === name);
  if (exact) return { ok: true, scope: exact };
  const broken = (id: string): ResolvedScopeName => ({ ok: false, reason: 'broken', message: `scope "${id}" has errors in its file — see the scope listing` });
  if (found.failed.some((f) => f.id === name)) return broken(name);
  const shorts = found.scopes.filter((s) => s.source.kind === 'plugin' && s.name === name);
  if (shorts.length === 1) return { ok: true, scope: shorts[0]! };
  if (shorts.length > 1) {
    const ids = shorts.map((s) => s.id);
    return { ok: false, reason: 'ambiguous', message: `"${name}" names more than one scope — use ${ids.join(' or ')}`, candidates: ids };
  }
  const brokenShort = found.failed.find((f) => f.source.kind === 'plugin' && f.id.endsWith(`/${name}`));
  if (brokenShort) return broken(brokenShort.id);
  return { ok: false, reason: 'unknown', message: `no scope named "${name}"` };
}
