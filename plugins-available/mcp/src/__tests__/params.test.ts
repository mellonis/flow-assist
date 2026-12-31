// `x-mcp-header` annotations: which properties they may name, what each refusal says, and
// how an argument value becomes an HTTP header value.
import { describe, expect, test } from 'bun:test';
import { McpError } from '../client.ts';
import { encodeHeaderValue, isHeaderMismatch, paramHeaders, toolParams, type ParamSpec } from '../params.ts';

describe('toolParams', () => {
  test('a top-level and a nested annotation give their paths', () => {
    const schema = {
      type: 'object',
      properties: {
        path: { type: 'string', 'x-mcp-header': 'Path' },
        repo: {
          type: 'object',
          properties: {
            id: { type: 'integer', 'x-mcp-header': 'Repo-Id' },
          },
        },
      },
    };
    expect(toolParams(schema)).toEqual({ ok: true, params: [
      { header: 'Path', path: ['path'] },
      { header: 'Repo-Id', path: ['repo', 'id'] },
    ] });
    expect(toolParams(undefined)).toEqual({ ok: true, params: [] });
    expect(toolParams({ type: 'object', properties: { a: { type: 'string' } } })).toEqual({ ok: true, params: [] });
    expect(toolParams({ type: 'object' })).toEqual({ ok: true, params: [] });
  });

  const reasonOf = (schema: Record<string, unknown>): string | null => {
    const r = toolParams(schema);
    return r.ok ? null : r.reason;
  };
  const prop = (p: Record<string, unknown>) => ({ type: 'object', properties: { p: { type: 'string', ...p } } });

  test('every bad annotation is refused with its own reason', () => {
    expect(reasonOf(prop({ 'x-mcp-header': '' }))).toBe('empty');
    expect(reasonOf(prop({ 'x-mcp-header': 'a b' }))).toBe('not a token');
    expect(reasonOf(prop({ 'x-mcp-header': 'a\u0007b' }))).toBe('a control character');
    expect(reasonOf(prop({ 'x-mcp-header': 'a\nb' }))).toBe('a control character');
    expect(reasonOf(prop({ type: 'number', 'x-mcp-header': 'n' }))).toBe('type number is not mirrored; only string, integer and boolean are');
    expect(reasonOf(prop({ type: 'object', 'x-mcp-header': 'o' }))).toBe('type object is not mirrored; only string, integer and boolean are');
    expect(reasonOf(prop({ type: 'integer', 'x-mcp-header': 'i', maximum: 1e18 }))).toBe('an unsafe integer range');
    expect(reasonOf(prop({ type: 'integer', 'x-mcp-header': 'i', minimum: -1e18 }))).toBe('an unsafe integer range');
    // A string, an integer and a boolean are the types a header value mirrors.
    expect(reasonOf(prop({ type: 'boolean', 'x-mcp-header': 'b' }))).toBeNull();
  });

  test('a name another annotation already uses in any case is a duplicate of the first', () => {
    const both = (first: string, second: string) => ({
      type: 'object',
      properties: {
        a: { type: 'string', 'x-mcp-header': first },
        b: { type: 'string', 'x-mcp-header': second },
      },
    });
    expect(reasonOf(both('X', 'x'))).toBe('duplicate of «X»');
    expect(reasonOf(both('x', 'X'))).toBe('duplicate of «x»');
    expect(reasonOf(both('x', 'X-Id'))).toBeNull();
  });

  // A nullable type array mirrors its one non-'null' member; an array naming no single
  // accepted type, and a property with no `type` at all, are refused.
  test('a nullable type array mirrors its non-null type; a missing type or a multi-type array is refused', () => {
    const withType = (type: unknown) => ({ type: 'object', properties: { p: { type, 'x-mcp-header': 'X' } } });
    expect(reasonOf(withType(['string', 'null']))).toBeNull();
    expect(reasonOf(withType(['integer', 'null']))).toBeNull();
    expect(reasonOf(withType(['boolean', 'null']))).toBeNull();
    expect(reasonOf(withType(['string']))).toBeNull();
    expect(reasonOf(withType(['integer', 'null', 'x']))).toBe('type ["integer","null","x"] is not mirrored; only string, integer and boolean are');
    expect(reasonOf(withType(['string', 'number']))).toBe('type ["string","number"] is not mirrored; only string, integer and boolean are');
    expect(reasonOf(withType(['number', 'null']))).toBe('type ["number","null"] is not mirrored; only string, integer and boolean are');
    expect(reasonOf(withType(['null']))).toBe('type ["null"] is not mirrored; only string, integer and boolean are');
    expect(reasonOf(withType(undefined))).toBe('type none is not mirrored; only string, integer and boolean are');
    expect(reasonOf(withType(null))).toBe('type null is not mirrored; only string, integer and boolean are');
    // The range check follows the mirrored type through the array too.
    expect(reasonOf({ type: 'object', properties: { p: { type: ['integer', 'null'], 'x-mcp-header': 'i', maximum: 1e18 } } })).toBe('an unsafe integer range');
    expect(reasonOf({ type: 'object', properties: { p: { type: ['string', 'null'], 'x-mcp-header': 's', maximum: 1e18 } } })).toBeNull();
  });

  // Only `properties` is walked: a `properties` that is not an object, a property entry
  // that is not an object, and an annotation on the root schema itself name nothing.
  test('a non-object properties, a non-object property entry and a root annotation carry no params and no refusal', () => {
    expect(toolParams({ type: 'object', properties: [] })).toEqual({ ok: true, params: [] });
    expect(toolParams({ type: 'object', properties: 'x' })).toEqual({ ok: true, params: [] });
    expect(toolParams({ type: 'object', properties: { p: 'string', q: null } })).toEqual({ ok: true, params: [] });
    expect(toolParams({ type: 'object', 'x-mcp-header': 'Root', properties: { p: { type: 'string' } } })).toEqual({ ok: true, params: [] });
    // A `$ref` target is not followed: an annotation only reachable through it is not seen.
    expect(toolParams({ type: 'object', properties: { p: { $ref: '#/defs/x' } }, $defs: { x: { type: 'object', properties: { q: { type: 'string', 'x-mcp-header': 'Q' } } } } })).toEqual({ ok: true, params: [] });
  });

  test('an annotation inside an array, a map or a schema combinator is refused', () => {
    const inside = 'inside an array or a schema combinator';
    const annotated = { type: 'string', 'x-mcp-header': 'X' };
    expect(reasonOf({ type: 'object', properties: { list: { type: 'array', items: { type: 'object', properties: { x: annotated } } } } })).toBe(inside);
    expect(reasonOf({ type: 'object', properties: { map: { type: 'object', additionalProperties: { type: 'object', properties: { x: annotated } } } } })).toBe(inside);
    for (const key of ['oneOf', 'anyOf', 'allOf']) {
      expect(reasonOf({ type: 'object', properties: { p: { [key]: [{ type: 'object', properties: { x: annotated } }] } } })).toBe(inside);
    }
  });
});

describe('encodeHeaderValue', () => {
  test('integers in decimal, booleans, a plain string as it is', () => {
    expect(encodeHeaderValue(7)).toBe('7');
    expect(encodeHeaderValue(-7)).toBe('-7');
    expect(encodeHeaderValue(true)).toBe('true');
    expect(encodeHeaderValue(false)).toBe('false');
    expect(encodeHeaderValue('hello')).toBe('hello');
    expect(encodeHeaderValue('repo/id-1')).toBe('repo/id-1');
  });

  test('a string non-ASCII, with a control character, padded or sentinel-led is base64', () => {
    expect(encodeHeaderValue('héllo')).toBe('=?base64?aMOpbGxv?=');
    expect(encodeHeaderValue(' pad')).toBe('=?base64?IHBhZA==?=');
    expect(encodeHeaderValue('pad ')).toBe('=?base64?cGFkIA==?=');
    expect(encodeHeaderValue('\tpad')).toBe('=?base64?CXBhZA==?=');
    expect(encodeHeaderValue('=?base64?x?=')).toBe('=?base64?PT9iYXNlNjQ/eD89?=');
    expect(encodeHeaderValue('a\nb')).toBe('=?base64?YQpi?=');
    expect(encodeHeaderValue('a\u007fb')).toBe('=?base64?YX9i?=');
  });
});

describe('paramHeaders', () => {
  test('a present scalar argument becomes its header; an absent or non-scalar one none', () => {
    const params: ParamSpec[] = [
      { header: 'Path', path: ['path'] },
      { header: 'Repo-Id', path: ['repo', 'id'] },
      { header: 'Deep', path: ['repo', 'missing', 'x'] },
      { header: 'Flag', path: ['flag'] },
    ];
    expect(paramHeaders(params, { path: 'a b', repo: { id: 7 }, flag: true })).toEqual({
      'Mcp-Param-Path': 'a b',
      'Mcp-Param-Repo-Id': '7',
      'Mcp-Param-Flag': 'true',
    });
    expect(paramHeaders(params, { path: 'x', repo: {} })).toEqual({ 'Mcp-Param-Path': 'x' });
    expect(paramHeaders(params, { path: { nested: 1 } })).toEqual({});
    expect(paramHeaders(params, { repo: 'not a record' })).toEqual({});
    expect(paramHeaders([], { any: 1 })).toEqual({});
  });
});

describe('isHeaderMismatch', () => {
  test('the two codes off an McpError hold; anything else does not', () => {
    expect(isHeaderMismatch(new McpError('mismatch', { rpc: true, code: -32020 }))).toBe(true);
    expect(isHeaderMismatch(new McpError('mismatch', { rpc: true, code: -32001 }))).toBe(true);
    expect(isHeaderMismatch(new McpError('other', { rpc: true, code: -32602 }))).toBe(false);
    expect(isHeaderMismatch(new Error('x'))).toBe(false);
    expect(isHeaderMismatch(undefined)).toBe(false);
    expect(isHeaderMismatch({ code: -32020 })).toBe(false);
  });
});
