import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { parseScopeFile, scopeNameOf, DROP_PARTS, SCOPE_KEYS } from '../scope-file.ts';

const P = '/x/scopes/local.md';
const errorsOf = (text: string, file = P) => {
  const r = parseScopeFile(file, text);
  if (r.ok) throw new Error('parsed');
  return r.errors;
};

test('a full valid scope file carries every key', () => {
  const r = parseScopeFile(P, `---
description: a small local scope
include: global, base
exclude: close_tab, agents-md
tools: read_file, search, notes:card
skills: preload
skills-list: plainlog/plainlog, notes/base
drop: agents-md, memory
model: fast
auto: reads
writes: ask
---
`, { kind: 'project' });
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.scope).toMatchObject({
    name: 'local',
    description: 'a small local scope',
    include: ['global', 'base'],
    exclude: ['close_tab', 'agents-md'],
    tools: ['read_file', 'search', 'notes:card'],
    skills: 'preload',
    preload: ['plainlog/plainlog', 'notes/base'],
    drop: ['agents-md', 'memory'],
    model: 'fast',
    auto: 'reads',
    writes: 'ask',
    path: P,
    source: { kind: 'project' },
  });
  expect(r.scope.hash).toMatch(/^[0-9a-f]{64}$/);
});

test('a minimal scope omits every optional key', () => {
  const r = parseScopeFile(P, '---\ninclude: global\n---\n');
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.scope).toMatchObject({ name: 'local', include: ['global'], exclude: [], tools: null, skills: null, preload: [], drop: null });
  expect(r.scope.model).toBeUndefined();
  expect(r.scope.auto).toBeNull();
  expect(r.scope.writes).toBeNull();
});

test('an unknown key names the keys there are', () => {
  const e = errorsOf('---\nrole: x\n---\n');
  expect(e).toHaveLength(1);
  expect(e[0]!.line).toBe(2);
  expect(e[0]!.message).toContain('unknown key "role"');
  expect(e[0]!.message).toContain('the keys are');
  for (const k of SCOPE_KEYS) expect(e[0]!.message).toContain(k);
});

test('a duplicate key names the first line', () => {
  const e = errorsOf('---\ninclude: global\ntools: a\ninclude: bare\n---\n');
  expect(e[0]!.line).toBe(4);
  expect(e[0]!.message).toContain('duplicate key "include"');
  expect(e[0]!.message).toContain('line 2');
});

test('an unclosed or missing header is refused', () => {
  expect(errorsOf('include: global\n---\n')[0]!.message).toContain('does not start with a header');
  expect(errorsOf('---\ninclude: global\n')[0]!.message).toContain('not closed');
});

test('a bad skills mode names the three', () => {
  const e = errorsOf('---\nskills: maybe\n---\n');
  expect(e[0]!.message).toContain('skills is «maybe»');
  expect(e[0]!.message).toContain('none, listed or preload');
});

test('drop takes `all` or a comma list of the parts', () => {
  const all = parseScopeFile(P, '---\ndrop: all\n---\n');
  expect(all.ok && all.scope.drop).toBe('all');
  const list = parseScopeFile(P, '---\ndrop: agents-md, children\n---\n');
  expect(list.ok && list.scope.drop).toEqual(['agents-md', 'children']);
  const bad = errorsOf('---\ndrop: agents-md, nope\n---\n');
  expect(bad[0]!.message).toContain('drop is «nope»');
  expect(bad[0]!.message).toContain('all');
  for (const p of DROP_PARTS) expect(bad[0]!.message).toContain(p);
});

test('a scope file name is letters, digits and - only', () => {
  const e = errorsOf('---\ninclude: global\n---\n', '/x/scopes/bad_name.md');
  expect(e[0]!.message).toContain('is not a scope name');
  expect(scopeNameOf('/x/scopes/a/b.md')).toBe('b');
  expect(scopeNameOf('/x/scopes/local.md')).toBe('local');
  expect(scopeNameOf('/x/scopes/local.txt')).toBeNull();
});

test('include takes a plain name or plugin/name and refuses a repeat', () => {
  const ok = parseScopeFile(P, '---\ninclude: base, repo/notes\n---\n');
  expect(ok.ok).toBe(true);
  if (!ok.ok) return;
  expect(ok.scope.include).toEqual(['base', 'repo/notes']);
  const twice = errorsOf('---\ninclude: base, base\n---\n');
  expect(twice[0]!.message).toContain('included twice');
  const bad = errorsOf('---\ninclude: a b\n---\n');
  expect(bad[0]!.message).toContain('malformed scope name');
});

test('exclude takes a tool name or a prompt part', () => {
  const ok = parseScopeFile(P, '---\nexclude: close_tab, memory\n---\n');
  expect(ok.ok).toBe(true);
  const bad = errorsOf('---\nexclude: repo/read_file\n---\n');
  expect(bad[0]!.message).toContain('malformed exclude');
});

test('tools take a tool name as the model sees it — bare or plugin:name, never a slash', () => {
  const ok = parseScopeFile(P, '---\ntools: read_file, todo\n---\n');
  expect(ok.ok).toBe(true);
  if (!ok.ok) return;
  expect(ok.scope.tools).toEqual(['read_file', 'todo']);
  const bad = errorsOf('---\ntools: repo/read_file\n---\n');
  expect(bad[0]!.message).toContain('malformed tool name');
});

test('a tools value that is empty or only spaces is an empty list, not an error', () => {
  const empty = parseScopeFile(P, '---\ntools:\n---\n');
  expect(empty.ok).toBe(true);
  if (!empty.ok) return;
  expect(empty.scope.tools).toEqual([]);
  const spaces = parseScopeFile(P, '---\ntools:    \n---\n');
  expect(spaces.ok).toBe(true);
});

test('skills-list takes plugin-qualified names, a slash required', () => {
  const ok = parseScopeFile(P, '---\nskills-list: plainlog/plainlog, notes/base\n---\n');
  expect(ok.ok).toBe(true);
  if (!ok.ok) return;
  expect(ok.scope.preload).toEqual(['plainlog/plainlog', 'notes/base']);
  expect(ok.scope.skills).toBeNull();
  for (const bad of ['plainlog', 'a/b/c', 'a b/c', 'a/b c']) {
    const e = errorsOf(`---\nskills-list: ${bad}\n---\n`);
    expect(e).toHaveLength(1);
    expect(e[0]!.line).toBe(2);
    expect(e[0]!.message).toContain('malformed skill name');
    expect(e[0]!.message).toContain('plugin/name');
  }
  const bare = errorsOf('---\nskills-list: plainlog\n---\n');
  expect(bare[0]!.message).toContain('«plainlog»');
});

test('a skill listed twice in one list is an error', () => {
  const e = errorsOf('---\nskills-list: plainlog/plainlog, plainlog/plainlog\n---\n');
  expect(e).toHaveLength(1);
  expect(e[0]!.line).toBe(2);
  expect(e[0]!.message).toContain('skill "plainlog/plainlog" is listed twice');
});

test('an empty or blank skills-list is an empty list and states no mode', () => {
  const empty = parseScopeFile(P, '---\nskills-list:\n---\n');
  expect(empty.ok).toBe(true);
  if (!empty.ok) return;
  expect(empty.scope.preload).toEqual([]);
  expect(empty.scope.skills).toBeNull();
  const spaces = parseScopeFile(P, '---\nskills-list:    \n---\n');
  expect(spaces.ok).toBe(true);
  if (!spaces.ok) return;
  expect(spaces.scope.preload).toEqual([]);
  expect(spaces.scope.skills).toBeNull();
});

test('skills: none or listed beside skills-list: in one file is a contradiction', () => {
  for (const mode of ['none', 'listed']) {
    const e = errorsOf(`---\nskills: ${mode}\nskills-list: plainlog/plainlog\n---\n`);
    expect(e).toHaveLength(1);
    expect(e[0]!.line).toBe(2);
    expect(e[0]!.message).toContain(`skills: ${mode}`);
    expect(e[0]!.message).toContain('skills-list: contradicts it');
  }
});

test('skills: preload beside skills-list: is the valid pair', () => {
  const ok = parseScopeFile(P, '---\nskills: preload\nskills-list: plainlog/plainlog\n---\n');
  expect(ok.ok).toBe(true);
  if (!ok.ok) return;
  expect(ok.scope.skills).toBe('preload');
  expect(ok.scope.preload).toEqual(['plainlog/plainlog']);
});

test('a blank skills-list beside skills: none contradicts nothing', () => {
  const ok = parseScopeFile(P, '---\nskills: none\nskills-list:\n---\n');
  expect(ok.ok).toBe(true);
  if (!ok.ok) return;
  expect(ok.scope.skills).toBe('none');
  expect(ok.scope.preload).toEqual([]);
});

test('model takes a class or a provider ref; an empty one is an error', () => {
  const cls = parseScopeFile(P, '---\nmodel: fast\n---\n');
  expect(cls.ok && cls.scope.model).toBe('fast');
  const ref = parseScopeFile(P, '---\nmodel: ollama/llama3\n---\n');
  expect(ref.ok && ref.scope.model).toBe('ollama/llama3');
  const empty = errorsOf('---\nmodel:\n---\n');
  expect(empty[0]!.message).toContain('model is empty');
});

test('auto and writes take their three values and nothing else', () => {
  const ok = parseScopeFile(P, '---\nauto: all\nwrites: deny\n---\n');
  expect(ok.ok && ok.scope.auto).toBe('all');
  expect(ok.ok && ok.scope.writes).toBe('deny');
  expect(errorsOf('---\nauto: maybe\n---\n')[0]!.message).toContain('auto is «maybe»');
  expect(errorsOf('---\nwrites: maybe\n---\n')[0]!.message).toContain('writes is «maybe»');
});

test('a malformed line names its line', () => {
  const e = errorsOf('---\nnot a key value line\n---\n');
  expect(e[0]!.line).toBe(2);
  expect(e[0]!.message).toContain('expected "key: value"');
});

const docsDir = path.resolve(import.meta.dirname, '..', '..', '..', 'docs');
const docs = (name: string): string => fs.readFileSync(path.join(docsDir, name), 'utf8');

// The doc text outside any code fence, or inside a Markdown one — where a scope header
// can stand. A fence of another language holds JS, never a scope header.
const scopeTextOf = (markdown: string): string => {
  let inside: string | null = null;
  const kept: string[] = [];
  for (const line of markdown.split('\n')) {
    const fence = /^\s*```(\w*)/.exec(line);
    if (fence) {
      if (inside === null) inside = fence[1]!;
      else if (!fence[1]) inside = null;
      continue;
    }
    if (inside === null || inside === 'markdown') kept.push(line);
  }
  return kept.join('\n');
};

test('the docs write scope-header lists as comma lists, never bracketed', () => {
  for (const name of ['usage.md', 'plugins.md']) {
    const hits = scopeTextOf(docs(name)).match(/\b(include|exclude|tools|drop|skills-list):\s*\[/g);
    expect(hits, `docs/${name}`).toBeNull();
  }
});

test('every scope-file example in docs/usage.md parses as the parser reads it', () => {
  // The fenced Markdown blocks that are a header and nothing after it — the page's
  // scope-file examples; a block with a prompt body is an agent file.
  const headers = [...docs('usage.md').matchAll(/^```markdown\n([\s\S]*?)^```$/gm)]
    .map((m) => m[1]!)
    .filter((text) => /^---\n[\s\S]*\n---\n?$/.test(text));
  expect(headers).toHaveLength(2);
  const scopes = headers.map((text) => {
    const r = parseScopeFile(P, text, { kind: 'project' });
    expect(r.ok, text).toBe(true);
    return r.ok ? r.scope : null;
  });
  expect(scopes.map((s) => s?.include)).toEqual([['global'], []]);
  expect(scopes.map((s) => s?.exclude)).toEqual([['close_tab'], []]);
  expect(scopes.map((s) => s?.tools)).toEqual([null, ['read_file', 'search']]);
});
