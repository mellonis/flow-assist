// The thinking length cap is the model's own (`ai.models.<id>.maxThinkingChars`,
// ../llm-endpoint.ts): the model's entry when it is a whole number above zero, the
// host's 24 000 for every other model and for a value that is junk. Pure: config in,
// a number out.
import { expect, test } from 'bun:test';
import { llmOpts, thinkingCapFor } from '../llm-endpoint.ts';

test('thinkingCapFor: the model entry wins, the default covers the rest', () => {
  expect(thinkingCapFor({ models: { coder: { maxThinkingChars: 48_000 } } }, { model: 'coder' })).toBe(48_000);
  expect(thinkingCapFor({ models: { coder: { maxThinkingChars: 48_000 } } }, { model: 'other' })).toBe(24_000);
  expect(thinkingCapFor({}, {})).toBe(24_000);
});

test('thinkingCapFor reads ai.model when the call names no model', () => {
  expect(thinkingCapFor({ model: 'coder', models: { coder: { maxThinkingChars: 48_000 } } })).toBe(48_000);
  // A caller-named model still wins over the one the config says the chat runs.
  expect(thinkingCapFor({ model: 'coder', models: { coder: { maxThinkingChars: 48_000 }, other: { maxThinkingChars: 12_000 } } }, { model: 'other' })).toBe(12_000);
});

test('thinkingCapFor: junk falls back to the default (never 0, NaN or a float)', () => {
  for (const bad of [0, -1, 2.5, '48000', null, Number.NaN]) {
    expect(thinkingCapFor({ models: { m: { maxThinkingChars: bad } } }, { model: 'm' })).toBe(24_000);
  }
});

test('LlmOpts carries the resolved cap for its model', () => {
  const o = llmOpts({ models: { coder: { maxThinkingChars: 48_000 } }, model: 'coder' }, {});
  expect(o.maxThinkingChars).toBe(48_000);
});
