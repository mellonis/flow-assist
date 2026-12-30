import { expect, test } from 'bun:test';
import { parseYaml } from '../yaml-lite.ts';

// mapping and scalars

test('a flat mapping reads as an object with typed scalars', () => {
  const r = parseYaml('a: 1\nb: true\nc: null\nd: "x: y"\n');
  expect(r).toEqual({ ok: true, value: { a: 1, b: true, c: null, d: 'x: y' } });
});

test('a nested mapping nests by indentation', () => {
  const r = parseYaml('a:\n  b: 1\n');
  expect(r).toEqual({ ok: true, value: { a: { b: 1 } } });
});

test('a sequence of mappings is a list of objects', () => {
  const r = parseYaml('- p: x\n  n: 1\n- p: y\n  n: 2\n');
  expect(r).toEqual({
    ok: true,
    value: [
      { p: 'x', n: 1 },
      { p: 'y', n: 2 },
    ],
  });
});

test('a sequence of scalars is a list', () => {
  const r = parseYaml('- a\n- b\n');
  expect(r).toEqual({ ok: true, value: ['a', 'b'] });
});

test('a comment is dropped and a # inside quotes is not', () => {
  const r = parseYaml('k: "a # b"  # tail\n');
  expect(r).toEqual({ ok: true, value: { k: 'a # b' } });
});

test('JSON input is accepted', () => {
  const r = parseYaml('{"a": [1, 2]}');
  expect(r).toEqual({ ok: true, value: { a: [1, 2] } });
});

// refusals, each naming the line

test('a tab indent is refused with its line', () => {
  const r = parseYaml('\ta: 1');
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toMatch(/^line 1: /);
});

test('a block scalar is refused', () => {
  const r = parseYaml('a: |\n  x');
  expect(r.ok).toBe(false);
});

test('an anchor is refused', () => {
  const r = parseYaml('a: &x 1');
  expect(r.ok).toBe(false);
});

test('a duplicate key is refused', () => {
  const r = parseYaml('a: 1\na: 2');
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toMatch(/^line 2: /);
});

// the rest of the subset

test('single-quoted, double-quoted, ~, signed and float numbers read as values', () => {
  const r = parseYaml("a: 'it''s'\nb: \"q\\\"q\"\nc: ~\nd: -2.5\ne: 1e3\nf: 'a # b'\n");
  expect(r).toEqual({
    ok: true,
    value: { a: "it's", b: 'q"q', c: null, d: -2.5, e: 1000, f: 'a # b' },
  });
});

test('a plain scalar keeps colons that are not a key separator', () => {
  const r = parseYaml('url: http://example.test/a\ntime: 12:30\n');
  expect(r).toEqual({ ok: true, value: { url: 'http://example.test/a', time: '12:30' } });
});

test('a quoted key is read as a string key', () => {
  const r = parseYaml('"a: b": 1\n');
  expect(r).toEqual({ ok: true, value: { 'a: b': 1 } });
});

test('blank lines and comment-only lines are skipped', () => {
  const r = parseYaml('# head\n\na: 1\n  # mid\n\nb: 2\n');
  expect(r).toEqual({ ok: true, value: { a: 1, b: 2 } });
});

test('an empty document reads as null', () => {
  expect(parseYaml('')).toEqual({ ok: true, value: null });
  expect(parseYaml('# only a comment\n')).toEqual({ ok: true, value: null });
});

test('carriage returns do not disturb the walk', () => {
  expect(parseYaml('a: 1\r\nb: 2\r\n')).toEqual({ ok: true, value: { a: 1, b: 2 } });
});

test('an empty mapping value is null', () => {
  const r = parseYaml('a:\nb: 2\n');
  expect(r).toEqual({ ok: true, value: { a: null, b: 2 } });
});

test('a dash alone holds the block below it', () => {
  const r = parseYaml('-\n  a: 1\n-\n  a: 2\n');
  expect(r).toEqual({ ok: true, value: [{ a: 1 }, { a: 2 }] });
});

test('a nested block inside a sequence item is read', () => {
  const r = parseYaml('- name: a\n  steps:\n    - run: x\n    - run: y\n');
  expect(r).toEqual({
    ok: true,
    value: [{ name: 'a', steps: [{ run: 'x' }, { run: 'y' }] }],
  });
});

test('a dash-only nested item at a deeper indent is not a sibling', () => {
  const r = parseYaml('- - a\n  - b\n- c\n');
  expect(r).toEqual({ ok: true, value: [['a', 'b'], 'c'] });
});

test('a scalar-only nested block reads as that scalar', () => {
  expect(parseYaml('a:\n  hello\n')).toEqual({ ok: true, value: { a: 'hello' } });
  expect(parseYaml('hello\n')).toEqual({ ok: true, value: 'hello' });
});

// the remaining refusals

test('a > block scalar is refused with its line', () => {
  const r = parseYaml('a: >\n  x');
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toMatch(/^line 1: .*(block scalar|>)/);
});

test('an alias is refused', () => {
  const r = parseYaml('a: *x');
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toMatch(/^line 1: /);
});

test('a line indented deeper than its parent allows is refused with its line', () => {
  const r = parseYaml('a: 1\n  b: 2\n');
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toMatch(/^line 2: /);
});

test('a deeper line under a scalar sequence item is refused', () => {
  const r = parseYaml('- a\n  - b\n');
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toMatch(/^line 2: /);
});

test('a duplicate key in a nested mapping is refused', () => {
  const r = parseYaml('a:\n  b: 1\n  b: 2\n');
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toMatch(/^line 3: .*duplicate/);
});

test('a mapping key where a sequence item is expected is refused', () => {
  const r = parseYaml('- a\nb: 1\n');
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toMatch(/^line 2: /);
});

test('an unterminated quoted string is refused with its line', () => {
  const r = parseYaml('a: "oops\n');
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toMatch(/^line 1: /);
});

test('a broken JSON document is refused with a line', () => {
  const r = parseYaml('{"a": }');
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toMatch(/^line 1: /);
});
