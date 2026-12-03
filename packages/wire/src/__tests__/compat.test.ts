import { expect, test } from 'bun:test';
import { breakingDiff } from '../compat';

// A schema node the way `z.toJSONSchema` writes it: loose objects keep
// `additionalProperties: {}`.
const object = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> =>
  ({ type: 'object', properties, required, additionalProperties: {} });

const op = (name: string, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  object({ op: { type: 'string', const: name }, ...extra }, ['op']);

test('an added optional field is not breaking; a renamed or removed one is', () => {
  const properties = { op: { type: 'string', const: 'send' }, id: { type: 'string' }, text: { type: 'string' } };
  const base = object(properties, ['op', 'id', 'text']);

  // Additive: a new optional property, a new op, a wider enum, a loosened requirement.
  expect(breakingDiff(base, object({ ...properties, steered: { type: 'boolean' } }, ['op', 'id', 'text']))).toEqual([]);
  expect(breakingDiff(op('send'), op('send', { opts: { type: 'object' } }))).toEqual([]);
  expect(breakingDiff({ type: 'string', enum: ['a', 'b'] }, { type: 'string', enum: ['a', 'b', 'c'] })).toEqual([]);
  expect(breakingDiff(object({}, ['a', 'b']), object({}, ['a']))).toEqual([]);
  expect(breakingDiff({ oneOf: [op('send'), op('stop')] }, { oneOf: [op('attach'), op('send'), op('stop')] })).toEqual([]);

  // Breaking: a removed property, a renamed one (a removal plus an addition), a nested
  // removal, a narrowed enum, a newly required property, a changed type, a removed op.
  expect(breakingDiff(base, object({ op: properties.op, text: properties.text }, ['op', 'text'])).length).toBeGreaterThan(0);
  expect(breakingDiff(base, object({ op: properties.op, conversation: { type: 'string' }, text: properties.text }, ['op', 'conversation', 'text'])).length).toBeGreaterThan(0);
  const nestedBefore = object({ opts: object({ steered: { type: 'boolean' }, skill: { type: 'string' } }) });
  const nestedAfter = object({ opts: object({ steered: { type: 'boolean' } }) });
  expect(breakingDiff(nestedBefore, nestedAfter).some((line) => line.includes('skill'))).toBe(true);
  expect(breakingDiff({ type: 'string', enum: ['a', 'b'] }, { type: 'string', enum: ['a'] }).length).toBeGreaterThan(0);
  expect(breakingDiff(object({ a: { type: 'string' } }), object({ a: { type: 'string' } }, ['a'])).length).toBeGreaterThan(0);
  expect(breakingDiff({ type: 'string' }, { type: 'number' }).length).toBeGreaterThan(0);
  expect(breakingDiff({ oneOf: [op('send'), op('stop')] }, { oneOf: [op('send')] }).length).toBeGreaterThan(0);
});

test('a breaking artifact change is refused unless the version bumps', () => {
  // The guard a release runs: a breaking diff inside one wire version is refused; the
  // bump is the deliberate migration that lets the same change through.
  const refuseUnlessBumped = (before: Artifact, after: Artifact): string[] => {
    const diff = breakingDiff(before, after);
    if (diff.length > 0 && before.version === after.version) {
      throw new Error(`breaking wire change inside v${before.version}: ${diff.join('; ')}`);
    }
    return diff;
  };

  const request = op('send', { id: { type: 'string' } });
  const before: Artifact = { version: 1, $defs: { WireRequest: request } };
  const removed: Artifact = { version: 1, $defs: { WireRequest: op('send') } };

  expect(() => refuseUnlessBumped(before, removed)).toThrow(/breaking wire change inside v1/);
  expect(refuseUnlessBumped(before, { ...removed, version: 2 })).not.toEqual([]);
  expect(refuseUnlessBumped(before, { version: 1, $defs: { WireRequest: request, WirePush: op('snapshot') } })).toEqual([]);
});

interface Artifact { version: number; $defs: Record<string, unknown> }
