import { expect, test } from 'bun:test';
import { scopeClearNote, scopeCompletions, scopeListing, scopeSetNote } from '../scope-command.ts';
import type { FoundScope, FoundScopes } from '../scope-find.ts';

const scope = (id: string, source: FoundScope['source'], description?: string, fields: Partial<FoundScope> = {}): FoundScope => ({
  id, name: id, ...(description ? { description } : {}), include: [], exclude: [], tools: null, skills: null, preload: [], drop: null, auto: null, writes: null, path: `/p/${id}.md`, source, hash: 'h', ...fields,
});
const found = (over: Partial<FoundScopes> = {}): FoundScopes => ({
  scopes: [], shadowed: [], failed: [], errors: [], projectRead: true, projectDir: null, personDir: '/person', ...over,
});

test('the listing names the built-ins, the found scopes with description and source, and the pending one', () => {
  const f = found({ scopes: [scope('local', { kind: 'project' }, 'My local'), scope('mine', { kind: 'person' }), scope('plug/a', { kind: 'plugin', plugin: 'plug' }, 'Ship it')] });
  expect(scopeListing(f, 'local').split('\n')).toEqual([
    '- /scope global — every tool, skills preloaded, nothing dropped · built-in',
    '- /scope bare — no tools, skills none, every prompt part dropped · built-in',
    '- /scope local — My local · project · pending',
    '- /scope mine · person',
    '- /scope plug/a — Ship it · plugin plug',
  ]);
});

test('the listing marks a shadowed scope, names file errors, and says when the project is not read', () => {
  const f = found({
    scopes: [scope('local', { kind: 'project' }, 'Project one')],
    shadowed: [scope('local', { kind: 'person' }, 'Person one')],
    errors: [{ path: '/p/bad.md', line: 3, message: 'unknown key "x"' }],
    projectRead: false,
  });
  const text = scopeListing(f);
  expect(text).toContain('- /scope local — Person one · person (shadowed by the project\'s scope of this name)');
  expect(text).toContain('- /p/bad.md:3: unknown key "x"');
  expect(text).toContain('the project\'s scopes are not read — shell.roots is not set');
});

test('completion offers the built-ins, each found scope with its description and source, and none', () => {
  const f = found({ scopes: [scope('local', { kind: 'project' }, 'My local'), scope('plug/a', { kind: 'plugin', plugin: 'plug' }, 'Ship it')] });
  expect(scopeCompletions(f, 'local')).toEqual([
    { value: 'global', label: 'every tool, skills preloaded, nothing dropped · built-in' },
    { value: 'bare', label: 'no tools, skills none, every prompt part dropped · built-in' },
    { value: 'local', label: 'My local · project · pending' },
    { value: 'plug/a', label: 'Ship it · plugin plug' },
    { value: 'none', label: 'clear the pending scope' },
  ]);
});

test('the setting and clearing notes say what the next start uses', () => {
  expect(scopeSetNote('global')).toContain('scope: global');
  expect(scopeSetNote('global')).toContain('next /subagent start');
  expect(scopeClearNote()).toContain('agent file\'s own scope');
});

test('a pending scope that no longer resolves is still shown, marked pending and not found', () => {
  const listing = scopeListing(found({ scopes: [scope('local', { kind: 'project' })] }), 'gone');
  expect(listing).toContain('- /scope gone — not found now · pending');
  // A pending one that resolves is marked on its own row, never twice.
  expect(scopeListing(found({ scopes: [scope('local', { kind: 'project' })] }), 'local')).not.toContain('not found now');
});

test('the listing says what a scope preloads: its names under preload, the mode when it names skills and preloads none', () => {
  const f = found({
    scopes: [
      scope('journal', { kind: 'project' }, 'Preloads', { preload: ['a/b', 'c/d'] }),
      scope('quiet', { kind: 'project' }, 'None', { skills: 'none', preload: ['a/b'] }),
      scope('listy', { kind: 'project' }, 'Listed', { skills: 'listed', preload: ['a/b'] }),
    ],
  });
  expect(scopeListing(f, 'journal').split('\n')).toEqual([
    '- /scope global — every tool, skills preloaded, nothing dropped · built-in',
    '- /scope bare — no tools, skills none, every prompt part dropped · built-in',
    '- /scope journal — Preloads · project · preload: a/b, c/d · pending',
    '- /scope quiet — None · project · skills: none',
    '- /scope listy — Listed · project · skills: listed',
  ]);
});

test('a scope with nothing named, or in preload with no names, adds no skills segment', () => {
  const f = found({
    scopes: [
      scope('plain', { kind: 'project' }, 'Plain'),
      scope('empty-preload', { kind: 'project' }, 'Preloads nothing', { skills: 'preload' }),
    ],
  });
  expect(scopeListing(f).split('\n')).toEqual([
    '- /scope global — every tool, skills preloaded, nothing dropped · built-in',
    '- /scope bare — no tools, skills none, every prompt part dropped · built-in',
    '- /scope plain — Plain · project',
    '- /scope empty-preload — Preloads nothing · project',
  ]);
});

test('a scope that includes names preloads the chain union; one that includes bare states none', () => {
  const f = found({
    scopes: [
      scope('base', { kind: 'project' }, 'Base', { preload: ['a/b'] }),
      scope('journal', { kind: 'project' }, 'Inherits', { include: ['base'], preload: ['c/d'] }),
      scope('off', { kind: 'project' }, 'Includes bare', { include: ['bare'], preload: ['a/b'] }),
    ],
  });
  const lines = scopeListing(f).split('\n');
  expect(lines).toContain('- /scope journal — Inherits · project · preload: a/b, c/d');
  expect(lines).toContain('- /scope off — Includes bare · project · skills: none');
});
