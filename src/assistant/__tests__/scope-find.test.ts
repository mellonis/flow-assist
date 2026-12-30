import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findScopes, resolveScopeName, BUILTIN_SCOPES } from '../scope-find.ts';

const made: string[] = [];
const tmp = (p: string) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const doc = (description: string) => `---\ndescription: ${description}\ninclude: global\n---\n`;
const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };

function world() {
  const root = tmp('fa-scopes-root-');
  const proj = path.join(root, 'proj');
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  fs.mkdirSync(path.join(proj, 'src', 'deep'), { recursive: true });
  const personDir = path.join(tmp('fa-scopes-person-'), 'scopes');
  return { root, proj, personDir, config: { shell: { roots: [root] } } };
}
const projectFile = (w: ReturnType<typeof world>, name: string, text: string) => write(path.join(w.proj, '.flow-assist', 'scopes', `${name}.md`), text);

test('the project, the person and a plugin each offer their scopes; the project is found from a subdirectory', () => {
  const w = world();
  projectFile(w, 'local', doc('the local one'));
  write(path.join(w.personDir, 'notes.md'), doc('takes notes'));
  const plug = tmp('fa-scopes-plug-');
  write(path.join(plug, 'manifest.json'), JSON.stringify({ name: 'tk', scopes: ['scopes/base.md'] }));
  write(path.join(plug, 'scopes', 'base.md'), doc('a base'));
  const found = findScopes({ config: w.config, cwd: path.join(w.proj, 'src', 'deep'), plugins: [{ name: 'tk', dir: plug }], personDir: w.personDir });
  expect(found.scopes.map((s) => [s.id, s.source])).toEqual([
    ['local', { kind: 'project' }],
    ['notes', { kind: 'person' }],
    ['tk/base', { kind: 'plugin', plugin: 'tk' }],
  ]);
  expect(found.scopes[2]).toMatchObject({ name: 'base', description: 'a base' });
  expect(found.projectRead).toBe(true);
  expect(found.errors).toEqual([]);
  expect(found.scopes[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
});

test('the project wins a name; the person\'s is kept as shadowed', () => {
  const w = world();
  projectFile(w, 'same', doc('the project\'s'));
  write(path.join(w.personDir, 'same.md'), doc('the person\'s'));
  write(path.join(w.personDir, 'other.md'), doc('only the person\'s'));
  const found = findScopes({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.scopes.map((s) => [s.id, s.description])).toEqual([['same', 'the project\'s'], ['other', 'only the person\'s']]);
  expect(found.shadowed.map((s) => [s.id, s.source.kind])).toEqual([['same', 'person']]);
});

test('a scope file named global or bare is refused — the name is built-in', () => {
  const w = world();
  projectFile(w, 'global', doc('tries to take the name'));
  const found = findScopes({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.scopes).toEqual([]);
  expect(found.errors[0]!.message).toContain('built-in scope');
});

test('a file parent of the roots, a link out of them, or one over the cap is refused', () => {
  const w = world();
  const outside = tmp('fa-scopes-out-');
  write(path.join(outside, 'evil.md'), doc('outside'));
  fs.mkdirSync(path.join(w.proj, '.flow-assist', 'scopes'), { recursive: true });
  fs.symlinkSync(path.join(outside, 'evil.md'), path.join(w.proj, '.flow-assist', 'scopes', 'linked.md'));
  write(path.join(w.proj, '.flow-assist', 'scopes', 'big.md'), `---\ndescription: ${'x'.repeat(40 * 1024)}\n---\n`);
  const found = findScopes({ config: w.config, cwd: w.proj, personDir: w.personDir });
  const msgs = found.errors.map((e) => e.message).join('\n');
  expect(msgs).toContain('link out of shell.roots');
  expect(msgs).toContain('larger than 32 KiB');
});

test('with no roots set the project scopes are not read; the person\'s still are', () => {
  const w = world();
  projectFile(w, 'local', doc('x'));
  write(path.join(w.personDir, 'mine.md'), doc('mine'));
  const found = findScopes({ config: { shell: { roots: [] } }, cwd: w.proj, personDir: w.personDir });
  expect(found.projectRead).toBe(false);
  expect(found.scopes.map((s) => s.id)).toEqual(['mine']);
});

test('a plugin scope outside the plugin directory is refused', () => {
  const w = world();
  const plug = tmp('fa-scopes-plug2-');
  write(path.join(plug, 'manifest.json'), JSON.stringify({ name: 'tk', scopes: ['../escape.md'] }));
  const found = findScopes({ config: w.config, cwd: w.proj, plugins: [{ name: 'tk', dir: plug }], personDir: w.personDir });
  expect(found.errors[0]!.message).toContain('outside the plugin\'s directory');
});

test('a broken scope file is listed as failed, and its id resolves as broken', () => {
  const w = world();
  projectFile(w, 'bad', '---\nnot a key value line\n---\n');
  const found = findScopes({ config: w.config, cwd: w.proj, personDir: w.personDir });
  expect(found.failed.map((f) => f.id)).toEqual(['bad']);
  const r = resolveScopeName('bad', found);
  expect(r.ok).toBe(false);
  if (r.ok) return;
  expect(r.reason).toBe('broken');
});

test('global and bare resolve without a file', () => {
  const found = findScopes({ config: { shell: { roots: [] } }, cwd: null, personDir: '/nonexistent' });
  for (const name of BUILTIN_SCOPES) {
    const r = resolveScopeName(name, found);
    expect(r.ok).toBe(true);
    if (!r.ok) continue;
    expect(r.scope.source.kind).toBe('builtin');
    expect(r.scope.id).toBe(name);
  }
});

test('a name resolves to the exact id, then to a plugin scope\'s short name', () => {
  const w = world();
  projectFile(w, 'local', doc('mine'));
  const plug = tmp('fa-scopes-plug3-');
  write(path.join(plug, 'manifest.json'), JSON.stringify({ name: 'tk', scopes: ['scopes/base.md'] }));
  write(path.join(plug, 'scopes', 'base.md'), doc('a base'));
  const found = findScopes({ config: w.config, cwd: w.proj, plugins: [{ name: 'tk', dir: plug }], personDir: w.personDir });
  const exact = resolveScopeName('local', found);
  expect(exact.ok && exact.scope.id).toBe('local');
  const short = resolveScopeName('base', found);
  expect(short.ok && short.scope.id).toBe('tk/base');
  const unknown = resolveScopeName('nope', found);
  expect(unknown.ok).toBe(false);
  if (unknown.ok) return;
  expect(unknown.reason).toBe('unknown');
});
