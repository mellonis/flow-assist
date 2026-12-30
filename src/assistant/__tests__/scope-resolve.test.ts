import { expect, test } from 'bun:test';
import { parseScopeFile, type ScopeSource } from '../scope-file.ts';
import type { FoundScope, FoundScopes } from '../scope-find.ts';
import { ALL_TOOLS, BARE_SCOPE, GLOBAL_SCOPE, allowToolsOf, resolveScope } from '../scope-resolve.ts';

// A scope parsed from its header text and offered under `id` (a name, or plugin/name).
function scope(id: string, text: string): FoundScope {
  const source: ScopeSource = id.includes('/') ? { kind: 'plugin', plugin: id.split('/')[0]! } : { kind: 'person' };
  const parsed = parseScopeFile(`${id.replace(/\//g, '-')}.md`, text, source);
  if (!parsed.ok) throw new Error(`bad fixture ${id}: ${JSON.stringify(parsed.errors)}`);
  return { ...parsed.scope, id };
}
function found(...scopes: FoundScope[]): FoundScopes {
  return { scopes, shadowed: [], failed: [], errors: [], projectRead: true, projectDir: null, personDir: '/nonexistent' };
}
const sorted = (xs: readonly string[]) => [...xs].sort();

test('include: [global] resolves to everything', () => {
  const r = resolveScope('wide', found(scope('wide', '---\ninclude: global\n---\n')));
  expect(r).toEqual({ ok: true, scope: { ...GLOBAL_SCOPE, name: 'wide' } });
});

test('the built-in global resolves to GLOBAL_SCOPE itself', () => {
  const r = resolveScope('global', found());
  expect(r).toEqual({ ok: true, scope: GLOBAL_SCOPE });
});

test('an empty scope resolves to bare', () => {
  const r = resolveScope('empty', found(scope('empty', '---\n---\n')));
  expect(r).toEqual({ ok: true, scope: { ...BARE_SCOPE, name: 'empty' } });
});

test('include: [] is the same as no include — bare plus the file\'s own keys', () => {
  const r = resolveScope('mine', found(scope('mine', '---\ninclude:\ntools: read_file, todo\n---\n')));
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.scope.tools).toEqual(['read_file', 'todo']);
  expect(r.scope.skills).toBe('none');
  expect(sorted(r.scope.drop)).toEqual(sorted(BARE_SCOPE.drop));
});

test('exclude removes a tool a parent brought in', () => {
  const f = found(
    scope('base', '---\ntools: read_file, todo\n---\n'),
    scope('pick', '---\ninclude: base\nexclude: todo\n---\n'),
  );
  const r = resolveScope('pick', f);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.scope.tools).toEqual(['read_file']);
});

test('exclude removes one tool from global\'s every-tool set', () => {
  const f = found(scope('safe', '---\ninclude: global\nexclude: safari:close_tab\n---\n'));
  const r = resolveScope('safe', f);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.scope.tools).toEqual([ALL_TOOLS, '!safari:close_tab']);
  expect(r.scope.skills).toBe('preload');
  expect(r.scope.drop).toEqual([]);
});

test('exclude of a tool the file itself lists removes it, with no error', () => {
  const f = found(scope('mine', '---\ntools: read_file, todo, memory\nexclude: todo\n---\n'));
  const r = resolveScope('mine', f);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.scope.tools).toEqual(['read_file', 'memory']);
});

test('exclude removes a drop part from the resolved set', () => {
  const f = found(
    scope('base', '---\ndrop: all\n---\n'),
    scope('keepmem', '---\ninclude: base\nexclude: memory\n---\n'),
  );
  const r = resolveScope('keepmem', f);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.scope.drop).not.toContain('memory');
  expect(r.scope.drop).toContain('agents-md');
});

test('order of includes changes nothing for tools/drop and everything for skills/model/auto', () => {
  const x = scope('x', '---\ntools: read_file\ndrop: memory\nskills: listed\nmodel: fast\nauto: reads\n---\n');
  const y = scope('y', '---\ntools: todo\ndrop: agents-md\nskills: preload\nmodel: deep\nauto: all\n---\n');
  const xy = scope('xy', '---\ninclude: x, y\n---\n');
  const yx = scope('yx', '---\ninclude: y, x\n---\n');
  const a = resolveScope('xy', found(x, y, xy));
  const b = resolveScope('yx', found(x, y, yx));
  expect(a.ok && b.ok).toBe(true);
  if (!a.ok || !b.ok) return;
  expect(sorted(a.scope.tools)).toEqual(sorted(b.scope.tools));
  expect(sorted(a.scope.tools)).toEqual(['read_file', 'todo']);
  expect(sorted(a.scope.drop)).toEqual(sorted(b.scope.drop));
  expect(sorted(a.scope.drop)).toEqual(['agents-md', 'memory']);
  expect([a.scope.skills, a.scope.model, a.scope.auto]).toEqual(['preload', 'deep', 'all']);
  expect([b.scope.skills, b.scope.model, b.scope.auto]).toEqual(['listed', 'fast', 'reads']);
});

test('an exclude in one included scope removes the tool another included scope brings, in either order', () => {
  const a = scope('a', '---\ntools: read_file\nexclude: todo\n---\n');
  const b = scope('b', '---\ntools: todo\n---\n');
  const ab = scope('ab', '---\ninclude: a, b\n---\n');
  const ba = scope('ba', '---\ninclude: b, a\n---\n');
  const one = resolveScope('ab', found(a, b, ab));
  const two = resolveScope('ba', found(a, b, ba));
  expect(one.ok && two.ok).toBe(true);
  if (!one.ok || !two.ok) return;
  expect(one.scope.tools).toEqual(['read_file']);
  expect(two.scope.tools).toEqual(['read_file']);
});

test('the include chain is walked depth-first, the file itself last', () => {
  const c = scope('c', '---\nmodel: deep\nskills: listed\n---\n');
  const a = scope('a', '---\ninclude: c\nmodel: fast\n---\n');
  const b = scope('b', '---\ntools: todo\n---\n');
  const top = scope('top', '---\ninclude: a, b\n---\n');
  const r = resolveScope('top', found(a, b, c, top));
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.scope.model).toBe('fast'); // a after c
  expect(r.scope.skills).toBe('listed'); // only c states one
  expect(r.scope.tools).toEqual(['todo']); // b's own, unioned
});

test('include bare: every part dropped, no tool, skills none', () => {
  const f = found(scope('only', '---\ninclude: bare\ntools: todo\nskills: listed\n---\n'));
  const r = resolveScope('only', f);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.scope.tools).toEqual(['todo']);
  expect(r.scope.skills).toBe('listed');
  expect(sorted(r.scope.drop)).toEqual(sorted(BARE_SCOPE.drop));
});

test('a cycle errors naming the chain, never hangs', () => {
  const f = found(
    scope('a', '---\ninclude: b\n---\n'),
    scope('b', '---\ninclude: a\n---\n'),
  );
  const r = resolveScope('a', f);
  expect(r.ok).toBe(false);
  if (r.ok) return;
  expect(r.message).toContain('include cycle: a → b → a');
  expect(r.message).toContain('b.md'); // the file the cycle was found at
});

test('a scope including itself errors', () => {
  const r = resolveScope('loop', found(scope('loop', '---\ninclude: loop\n---\n')));
  expect(r.ok).toBe(false);
  if (r.ok) return;
  expect(r.message).toContain('include cycle: loop → loop');
});

test('an unknown name errors', () => {
  const f = found(scope('a', '---\ninclude: global\n---\n'));
  expect(resolveScope('ghost', f)).toEqual({ ok: false, message: 'scope "ghost" is not found' });
  const r = resolveScope('a', found(scope('a', '---\ninclude: nope\n---\n')));
  expect(r).toEqual({ ok: false, message: 'scope "nope" is not found' });
});

test('a plugin scope is included as <plugin>/<name>', () => {
  const f = found(
    scope('tk/base', '---\ntools: read_file\nskills: listed\ndrop: memory\n---\n'),
    scope('top', '---\ninclude: tk/base\n---\n'),
  );
  const r = resolveScope('top', f);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.scope.tools).toEqual(['read_file']);
  expect(r.scope.skills).toBe('listed');
  expect(r.scope.drop).toEqual(['memory']);
  const direct = resolveScope('tk/base', f);
  expect(direct.ok).toBe(true);
  if (!direct.ok) return;
  expect(direct.scope.name).toBe('tk/base');
  expect(direct.scope.tools).toEqual(['read_file']);
});

test('a shadowed scope is never resolved by its plain name', () => {
  const winner = scope('same', '---\ntools: read_file\n---\n');
  const hidden: FoundScope = { ...scope('same', '---\ntools: todo\n---\n'), source: { kind: 'person' } };
  const f: FoundScopes = { ...found(winner), shadowed: [hidden] };
  const r = resolveScope('same', f);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.scope.tools).toEqual(['read_file']);
});

test('allowToolsOf: * is every name minus the !name removals', () => {
  const all = ['memory', 'todo', 'safari:close_tab', 'read_file'];
  expect(allowToolsOf([ALL_TOOLS], all)).toEqual(all);
  expect(allowToolsOf([ALL_TOOLS, '!safari:close_tab'], all)).toEqual(['memory', 'todo', 'read_file']);
  // A removal for a name the registry does not hold changes nothing.
  expect(allowToolsOf([ALL_TOOLS, '!absent'], all)).toEqual(all);
});

test('allowToolsOf: a plain list is itself, unknown names included', () => {
  expect(allowToolsOf(['read_file', 'todo'], ['memory', 'todo'])).toEqual(['read_file', 'todo']);
  expect(allowToolsOf([], ['memory', 'todo'])).toEqual([]);
});
