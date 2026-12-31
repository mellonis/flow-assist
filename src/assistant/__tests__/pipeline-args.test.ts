import { expect, test } from 'bun:test';
import { argsMatchParams, bindArgs, checkArgSpecs } from '../pipeline-args.ts';
import type { ArgSpec } from '../pipeline-defs.ts';

// The message of a refused binding; the binding itself must have refused.
const refused = (r: ReturnType<typeof bindArgs>): string => {
  expect(r.ok).toBe(false);
  return r.ok ? '' : r.message;
};
const values = (r: ReturnType<typeof bindArgs>): Record<string, string> => {
  expect(r.ok).toBe(true);
  return r.ok ? r.values : {};
};

test('defaults fill and a required missing value refuses', () => {
  const args: Record<string, ArgSpec> = {
    version: { type: 'string', required: true },
    channel: { type: 'string', required: false, default: 'stable' },
  };
  expect(refused(bindArgs(args, {}))).toContain('version');
  expect(values(bindArgs(args, { version: '1.2.3' }))).toEqual({ version: '1.2.3', channel: 'stable' });
  // The required argument's default fills too, and an optional one left out is absent.
  expect(values(bindArgs({ version: { type: 'string', default: '0.0.1' }, note: { type: 'string', required: false } }, {}))).toEqual({ version: '0.0.1' });
});

test('a name the spec never declared refuses', () => {
  const args: Record<string, ArgSpec> = { version: { type: 'string', required: true } };
  expect(refused(bindArgs(args, { version: '1.2.3', extra: '1' }))).toContain('extra');
});

test('type, pattern and enum are the filter', () => {
  const number: Record<string, ArgSpec> = { count: { type: 'number' } };
  expect(refused(bindArgs(number, { count: 'x' }))).toContain('count');
  expect(values(bindArgs(number, { count: '3' }))).toEqual({ count: '3' });
  const pattern: Record<string, ArgSpec> = { version: { type: 'string', pattern: '^\\d+\\.\\d+$' } };
  expect(refused(bindArgs(pattern, { version: 'x' }))).toContain('version');
  expect(values(bindArgs(pattern, { version: '1.2' }))).toEqual({ version: '1.2' });
  const enumerated: Record<string, ArgSpec> = { channel: { type: 'string', enum: ['stable'] } };
  expect(refused(bindArgs(enumerated, { channel: 'beta' }))).toContain('channel');
  expect(values(bindArgs(enumerated, { channel: 'stable' }))).toEqual({ channel: 'stable' });
});

test('a non-string value renders to text', () => {
  expect(values(bindArgs({ number: { type: 'number' } }, { number: 3 }))).toEqual({ number: '3' });
  expect(values(bindArgs({ flag: { type: 'boolean' } }, { flag: true }))).toEqual({ flag: 'true' });
  expect(values(bindArgs({ flag: { type: 'boolean' } }, { flag: 'false' }))).toEqual({ flag: 'false' });
});

test('a boolean argument takes only true and false', () => {
  expect(refused(bindArgs({ flag: { type: 'boolean' } }, { flag: 'yes' }))).toContain('flag');
  expect(refused(bindArgs({ flag: { type: 'boolean' } }, { flag: 1 }))).toContain('flag');
});

test('a required argument given only spaces refuses', () => {
  expect(refused(bindArgs({ version: { type: 'string', required: true } }, { version: '  ' }))).toContain('version');
});

test("args and the file's params are one set of names", () => {
  expect(argsMatchParams({ v: { type: 'string' } }, [{ name: 'v', optional: false }])).toBeNull();
  expect(argsMatchParams({ v: { type: 'string' } }, [])).toContain('v');
});

test('a required param of the file that args leaves undeclared is an error', () => {
  expect(argsMatchParams({}, [{ name: 'v', optional: false }])).toContain('v');
});

test('a required param declared optional and defaulted nowhere is an error', () => {
  expect(argsMatchParams({ v: { type: 'string', required: false } }, [{ name: 'v', optional: false }])).toContain('v');
  expect(argsMatchParams({ v: { type: 'string', required: false, default: 'x' } }, [{ name: 'v', optional: false }])).toBeNull();
});

test('a stricter pipeline — required on an optional param — is fine', () => {
  expect(argsMatchParams({ v: { type: 'string' } }, [{ name: 'v', optional: true }])).toBeNull();
  expect(argsMatchParams({ v: { type: 'string', required: true } }, [{ name: 'v', optional: true }])).toBeNull();
  // An optional param of the file that args does not declare at all is fine too.
  expect(argsMatchParams({}, [{ name: 'v', optional: true }])).toBeNull();
});

test('a blank default on a required file param is an error', () => {
  expect(argsMatchParams({ v: { type: 'string', required: false, default: '  ' } }, [{ name: 'v', optional: false }])).toContain('v');
  expect(argsMatchParams({ v: { type: 'string', required: false, default: '' } }, [{ name: 'v', optional: false }])).toContain('v');
});

test('an off-type or off-pattern default counts as no default for a required file param', () => {
  expect(argsMatchParams({ v: { type: 'number', required: false, default: 'x' } }, [{ name: 'v', optional: false }])).toContain('v');
  expect(argsMatchParams({ v: { type: 'string', required: false, default: 'x', pattern: '^\\d+$' } }, [{ name: 'v', optional: false }])).toContain('v');
  expect(argsMatchParams({ v: { type: 'number', required: false, default: 3 } }, [{ name: 'v', optional: false }])).toBeNull();
});

test('a blank default is refused on any argument', () => {
  expect(checkArgSpecs({ v: { type: 'string', required: false, default: '  ' } })).toContain('v');
  expect(checkArgSpecs({ v: { type: 'string', default: '' } })).toContain('v');
  expect(checkArgSpecs({ v: { type: 'string', required: true, default: '  ' } })).toContain('v');
  expect(checkArgSpecs({ v: { type: 'string', required: false, default: ' x ' } })).toBeNull();
});

test('a bad pattern in the spec is named', () => {
  expect(checkArgSpecs({ version: { type: 'string', pattern: '(' } })).toContain('version');
  expect(checkArgSpecs({ version: { type: 'string', pattern: '^\\d+\\.\\d+$' } })).toBeNull();
});

test('an enum or a pattern belongs to a string argument', () => {
  expect(checkArgSpecs({ count: { type: 'number', enum: ['1'] } })).toContain('count');
  expect(checkArgSpecs({ count: { type: 'number', pattern: '^\\d+$' } })).toContain('count');
  expect(checkArgSpecs({ count: { type: 'number' } })).toBeNull();
});

test('a default off the type, the pattern or the enum is named', () => {
  expect(checkArgSpecs({ count: { type: 'number', default: 'x' } })).toContain('count');
  expect(checkArgSpecs({ count: { type: 'number', default: 3 } })).toBeNull();
  expect(checkArgSpecs({ version: { type: 'string', pattern: '^\\d+$', default: 'x' } })).toContain('version');
  expect(checkArgSpecs({ channel: { type: 'string', enum: ['stable'], default: 'beta' } })).toContain('channel');
  expect(checkArgSpecs({ version: { type: 'string', required: true, default: '  ' } })).toContain('version');
});
