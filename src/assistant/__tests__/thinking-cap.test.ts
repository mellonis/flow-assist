// The thinking length cap is the model's own (`ai.models.<id>.maxThinkingChars`,
// ../llm-endpoint.ts): the model's entry when it is a whole number above zero, the
// host's 24 000 for every other model and for a value that is junk. A ref climbs the
// catalogue ladder — the entry, then the provider's `base`, then the default. Pure:
// config in, a number out.
import { expect, test } from 'bun:test';
import { llmOpts, thinkingCapFor } from '../llm-endpoint.ts';
import { effortChoices, effortLevel, thinkingOf } from '../thinking.ts';

test('thinkingCapFor: the model entry wins, the default covers the rest', () => {
  expect(thinkingCapFor({ models: { coder: { maxThinkingChars: 48_000 } } }, { model: 'coder' })).toBe(48_000);
  expect(thinkingCapFor({ models: { coder: { maxThinkingChars: 48_000 } } }, { model: 'other' })).toBe(24_000);
  expect(thinkingCapFor({}, {})).toBe(24_000);
});

test('thinkingCapFor reads the first model when the call names none', () => {
  expect(thinkingCapFor({ providers: { default: { default: true, models: { coder: { role: 'default', maxThinkingChars: 48_000 } } } } })).toBe(48_000);
  // A caller-named model still wins over the one the config marks as the chat's.
  expect(thinkingCapFor({ providers: { default: { default: true, models: { coder: { role: 'default', maxThinkingChars: 48_000 }, other: { maxThinkingChars: 12_000 } } } } }, { model: 'other' })).toBe(12_000);
});

test('thinkingCapFor: junk falls back to the default (never 0, NaN or a float)', () => {
  for (const bad of [0, -1, 2.5, '48000', null, Number.NaN]) {
    expect(thinkingCapFor({ models: { m: { maxThinkingChars: bad } } }, { model: 'm' })).toBe(24_000);
  }
});

test('LlmOpts carries the resolved cap for its model', () => {
  const o = llmOpts({ providers: { default: { default: true, models: { coder: { role: 'default', maxThinkingChars: 48_000 } } } } }, {});
  expect(o.maxThinkingChars).toBe(48_000);
});

test('thinkingCapFor climbs the ladder: the entry, then the provider\'s base, then the default', () => {
  const ai = { providers: {
    P: { default: true, base: { maxThinkingChars: 32_000 }, models: { big: { maxThinkingChars: 48_000 } } },
    Q: { models: { q: {} } },
  } };
  expect(thinkingCapFor(ai, { model: 'P/big' })).toBe(48_000);
  expect(thinkingCapFor(ai, { model: 'P/any' })).toBe(32_000);
  expect(thinkingCapFor(ai, { model: 'Q/q' })).toBe(24_000);
  // A bare id rides the marked-default provider.
  expect(thinkingCapFor(ai, { model: 'big' })).toBe(48_000);
});

test('the thinking shape and level climb the same ladder: the entry, then the base', () => {
  const ai = { providers: {
    P: { default: true, base: { reasoning: 'toggle', effort: 'medium' }, models: { big: { reasoning: 'effort', effort: 'high' } } },
  } };
  expect(effortChoices(ai, 'P/big')).toEqual(['low', 'medium', 'high']);
  expect(effortChoices(ai, 'P/any')).toEqual(['off', 'on']);
  expect(effortLevel(ai, 'P/big', undefined)).toBe('high');
  expect(effortLevel(ai, 'P/any', undefined)).toBe('medium');
  // The session's own override over both rungs.
  expect(effortLevel(ai, 'P/big', 'low')).toBe('low');
  expect(thinkingOf(ai, 'P/big', undefined)).toEqual({ shape: 'effort', level: 'high' });
  expect(thinkingOf(ai, 'P/any', undefined)).toEqual({ shape: 'toggle', on: true });
});
