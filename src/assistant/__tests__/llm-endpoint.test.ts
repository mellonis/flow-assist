// The answer's ceiling, resolved in one place (../llm-endpoint.ts): the person's
// ai.maxTokens over everything, else the model's own catalogue entry, else the room its
// window leaves after what the conversation last sent. Pure: config in, a number out.
import { describe, expect, test } from 'bun:test';
import { ANTHROPIC_BASE_URL, answerCeiling, firstModel, llmConfigNotes, llmOpts, llmOptsFor, markedDefaultId, providerEntry, resolveRef, withModel } from '../llm-endpoint';

test("answerCeiling prefers ai.maxTokens over the model's catalogue entry", () => {
  const ai = { maxTokens: 7000, models: { m: { contextWindow: 262_144, maxTokens: 9000 } } };
  expect(answerCeiling(ai, { model: 'm' })).toBe(7000);
});

test("answerCeiling takes the model's own catalogue entry over the derived default", () => {
  const ai = { providers: { default: { default: true, models: { m: { role: 'default', contextWindow: 262_144, maxTokens: 9000 } } } } };
  expect(answerCeiling(ai, { model: 'm' })).toBe(9000);
  // The model the turn runs is the one asked about; the first model answers when none
  // is named.
  expect(answerCeiling(ai)).toBe(9000);
  // Another model has no entry of its own, so the window's room is derived — 200k here,
  // nothing sent yet, and the cap is what holds.
  expect(answerCeiling(ai, { model: 'other' })).toBe(32_000);
});

test('answerCeiling derives from the window room', () => {
  const ai = { models: { m: { contextWindow: 100_000 } } };
  // floor(100000 * 0.99) − 50000 − 1024 = 47976, over the cap.
  expect(answerCeiling(ai, { model: 'm', inputTokens: 50_000 })).toBe(32_000);
  // floor(100000 * 0.99) − 97000 − 1024 = 976, under the floor.
  expect(answerCeiling(ai, { model: 'm', inputTokens: 97_000 })).toBe(1_024);
  // No ai.models and no ai.contextWindow: modelWindow's own 200000.
  expect(answerCeiling({}, {})).toBe(32_000);
});

test('llmConfigNotes names the ceiling it resolved', () => {
  // ai.maxTokens unset: the ceiling is the derived 32000, and that is the number said.
  const notes = llmConfigNotes({ provider: 'anthropic', thinking: { budgetTokens: 40_000 } });
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatch(/^ai\.thinking\.budgetTokens 40000 does not fit under the answer ceiling of 32000 with room for the answer — sent as 30976; raise ai\.maxTokens/);
  expect(notes[0]).not.toContain('8192');
});

test('llmConfigNotes says once that a language key no longer steers the reply', () => {
  const notes = llmConfigNotes({ language: 'ru' });
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain("ai.language no longer steers the assistant's language");
  expect(notes[0]).not.toContain('assistantLanguage');
  expect(llmConfigNotes({ assistantLanguage: 'de' })[0]).toContain("ai.assistantLanguage no longer steers the assistant's language");
  expect(llmConfigNotes({})).toHaveLength(0);
});

test('answerCeiling reads the first model when the call names none', () => {
  // Rule 3 (the window's room) then measures the model the config marks as the chat's —
  // floor(10000 × 0.99) − 0 − 1024.
  expect(answerCeiling({ providers: { default: { default: true, models: { m: { role: 'default', contextWindow: 10_000 } } } } })).toBe(8_876);
});

test('answerCeiling takes an ai that is not an object as an empty one', () => {
  expect(answerCeiling(null, {})).toBe(32_000);
  expect(answerCeiling('anthropic', { model: 'm' })).toBe(32_000);
  expect(answerCeiling(undefined)).toBe(32_000);
});

test('answerCeiling reads a negative inputTokens as no measurement', () => {
  // A negative figure means "nothing measured", as an omitted one does: the room is the
  // whole window's, never more than the window could hold.
  const ai = { models: { m: { contextWindow: 20_000 } } };
  expect(answerCeiling(ai, { model: 'm' })).toBe(18_776);
  expect(answerCeiling(ai, { model: 'm', inputTokens: -10_000 })).toBe(18_776);
});

describe('named providers (ai.providers)', () => {
  const PROVIDERS = { providers: {
    RWB:  { default: true, wire: 'openai', baseUrl: 'https://rwb/v1', tokenEnv: 'T1',
            models: { coder: { role: 'default', contextWindow: 512_000 }, mini: { role: 'fast' } } },
    RWB2: { wire: 'openai', baseUrl: 'https://rwb2/v1', tokenEnv: 'T2',
            models: { big: { role: 'deep', contextWindow: 1_048_576 } } },
  } };
  // The same map with the role:'default' mark dropped from coder.
  const UNMARKED = { providers: {
    RWB:  { default: true, wire: 'openai', baseUrl: 'https://rwb/v1', tokenEnv: 'T1',
            models: { coder: { contextWindow: 512_000 }, mini: { role: 'fast' } } },
    RWB2: { wire: 'openai', baseUrl: 'https://rwb2/v1', tokenEnv: 'T2',
            models: { big: { role: 'deep', contextWindow: 1_048_576 } } },
  } };

  test('markedDefaultId names the provider carrying default: true', () => {
    expect(markedDefaultId(PROVIDERS)).toBe('RWB');
    expect(markedDefaultId({})).toBeUndefined();
    // Several marked: the first in key order.
    const two = { providers: { B: { default: true }, A: { default: true } } };
    expect(markedDefaultId(two)).toBe('B');
  });

  test('firstModel names the entry carrying role: default', () => {
    expect(firstModel(PROVIDERS)).toEqual({ provider: 'RWB', id: 'coder' });
    expect(firstModel({})).toBeUndefined();
  });

  test('firstModel has no fallback: nothing carrying role: default means no first model', () => {
    // The design floor: no marked first model, no model id sent — a provider's first
    // catalogue model is never picked in its stead.
    expect(firstModel(UNMARKED)).toBeUndefined();
  });

  test('firstModel takes the role: default carrier even from a provider that is not marked', () => {
    const ai = { providers: {
      A: { wire: 'openai', models: { x: { role: 'default' } } },
      B: { default: true, wire: 'openai', models: { y: {} } },
    } };
    expect(firstModel(ai)).toEqual({ provider: 'A', id: 'x' });
  });

  test('resolveRef splits <provider>/<id> and keeps a bare id bare', () => {
    expect(resolveRef(PROVIDERS, 'RWB2/big')).toEqual({ provider: 'RWB2', id: 'big' });
    expect(resolveRef(PROVIDERS, 'mini')).toEqual({ id: 'mini' });
    expect(resolveRef(PROVIDERS, 'RWB/coder')).toEqual({ provider: 'RWB', id: 'coder' });
    // No providers at all: the whole string is a bare id.
    expect(resolveRef({}, 'x/y')).toEqual({ id: 'x/y' });
    // Trimmed, and a name that does not name a provider stays a bare id.
    expect(resolveRef(PROVIDERS, ' GONE/x ')).toEqual({ id: 'GONE/x' });
  });

  test('providerEntry reads ai.providers.<id> and nothing else', () => {
    expect(providerEntry(PROVIDERS, 'RWB2')).toEqual(PROVIDERS.providers.RWB2);
    expect(providerEntry(PROVIDERS, 'NOPE')).toBeUndefined();
    expect(providerEntry(PROVIDERS, undefined)).toBeUndefined();
    expect(providerEntry({}, 'RWB')).toBeUndefined();
    // Object keys no own property carries are never entries.
    expect(providerEntry(PROVIDERS, '__proto__')).toBeUndefined();
    expect(providerEntry(PROVIDERS, 'constructor')).toBeUndefined();
  });

  test('llmOptsFor resolves a provider ref to that entry', () => {
    expect(llmOptsFor(PROVIDERS, { T2: 'tok2' }, 'RWB2/big')).toEqual({
      provider: 'openai',
      baseUrl: 'https://rwb2/v1',
      model: 'big',
      token: 'tok2',
      tokenEnv: 'T2',
      maxTokens: 32_000,
      maxThinkingChars: 24_000,
      retries: 10,
      retryDelay: 3,
      silence: { first: 300, between: 60 },
    });
  });

  test('llmOptsFor puts a bare id on the marked-default provider', () => {
    const o = llmOptsFor(PROVIDERS, { T1: 't1' }, 'mini');
    expect(o.provider).toBe('openai');
    expect(o.baseUrl).toBe('https://rwb/v1');
    expect(o.model).toBe('mini');
    expect(o.token).toBe('t1');
    expect(o.tokenEnv).toBe('T1');
  });

  test('llmOptsFor with no ref runs the first model', () => {
    const o = llmOptsFor(PROVIDERS, {}, undefined);
    expect(o.model).toBe('coder');
    expect(o.baseUrl).toBe('https://rwb/v1');
    expect(o.tokenEnv).toBe('T1');
    expect(o.token).toBeUndefined();
  });

  test('llmOptsFor with no ref and no role: default carrier sends no model id', () => {
    const o = llmOptsFor(UNMARKED, { T1: 't1' }, undefined);
    expect(o.model).toBeUndefined();
    // The marked-default entry still supplies the endpoint.
    expect(o.baseUrl).toBe('https://rwb/v1');
    expect(o.tokenEnv).toBe('T1');
    expect(o.token).toBe('t1');
  });

  test('llmOptsFor with no provider to resolve falls to the no-provider floor', () => {
    expect(llmOptsFor({ providers: { A: { wire: 'anthropic' } } }, {}, undefined)).toEqual({
      provider: 'openai',
      tokenEnv: 'LLM_TOKEN',
      maxTokens: 32_000,
      maxThinkingChars: 24_000,
      retries: 10,
      retryDelay: 3,
      silence: { first: 300, between: 60 },
    });
  });

  test('llmOptsFor keeps an unknown provider name as the model id', () => {
    const o = llmOptsFor(PROVIDERS, {}, 'GONE/x');
    expect(o.provider).toBe('openai');
    expect(o.baseUrl).toBe('https://rwb/v1');
    expect(o.tokenEnv).toBe('T1');
    expect(o.model).toBe('GONE/x');
  });

  test('llmOptsFor gives an anthropic wire its own defaults', () => {
    const ai = { providers: { A: { default: true, wire: 'anthropic', models: { m: {} } } } };
    const o = llmOptsFor(ai, {}, 'm');
    expect(o.provider).toBe('anthropic');
    expect(o.tokenEnv).toBe('ANTHROPIC_API_KEY');
    expect(o.baseUrl).toBe(ANTHROPIC_BASE_URL);
    expect(o.model).toBe('m');
  });

  test('llmOptsFor keeps retries, retryDelay and silence global to ai', () => {
    const ai = { ...PROVIDERS, retries: 2, retryDelay: 1, silence: { firstBytes: 30, betweenBytes: 5 } };
    const o = llmOptsFor(ai, {}, 'mini');
    expect(o.retries).toBe(2);
    expect(o.retryDelay).toBe(1);
    expect(o.silence).toEqual({ first: 30, between: 5 });
  });

  test('answerCeiling climbs the ladder under ai.maxTokens: entry over base over the room', () => {
    const ai = { providers: {
      P: { default: true, base: { contextWindow: 20_000, maxTokens: 4_000 }, models: { big: { contextWindow: 200_000, maxTokens: 9_000 } } },
      Q: { base: { contextWindow: 20_000 }, models: { plain: {} } },
    } };
    expect(answerCeiling(ai, { model: 'P/big' })).toBe(9_000);
    expect(answerCeiling(ai, { model: 'P/any' })).toBe(4_000);
    // Nothing to read: the room the window leaves — Q's base window, floor(20000 · 0.99) − 1024.
    expect(answerCeiling(ai, { model: 'Q/plain' })).toBe(18_776);
    // The person's ai.maxTokens over everything, entry or not.
    expect(answerCeiling({ ...ai, maxTokens: 7_000 }, { model: 'P/big' })).toBe(7_000);
  });

  test('withModel switches the endpoint, the token and the model to the ref', () => {
    const o = withModel(PROVIDERS, llmOpts({}), 'RWB2/big', { T2: 'tok2' });
    expect(o.provider).toBe('openai');
    expect(o.baseUrl).toBe('https://rwb2/v1');
    expect(o.tokenEnv).toBe('T2');
    expect(o.token).toBe('tok2');
    expect(o.model).toBe('big');
  });

  test('withModel recomputes the ceilings from the ref\'s catalogue', () => {
    const ai = { providers: { P: { default: true, models: { big: { maxTokens: 12_000, maxThinkingChars: 48_000 } } } } };
    const o = withModel(ai, llmOpts({}), 'P/big', {});
    expect(o.maxTokens).toBe(12_000);
    expect(o.maxThinkingChars).toBe(48_000);
  });

  test('withModel with no ref returns the options unchanged', () => {
    const opts = llmOpts(PROVIDERS);
    expect(withModel(PROVIDERS, opts, undefined)).toBe(opts);
    expect(withModel(PROVIDERS, opts, '  ')).toBe(opts);
  });

  test('withModel with no entry to resolve keeps the options and sets the model id', () => {
    const opts = llmOpts({});
    expect(withModel({}, opts, 'GONE/x', { T9: 't9' })).toEqual({ ...opts, model: 'GONE/x' });
  });
});
