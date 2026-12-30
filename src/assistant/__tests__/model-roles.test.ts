import { describe, expect, test } from 'bun:test';
import { baseModel, entryField, modelChoice, modelRows, modelWindow, parseModelRef, resolveModelRef, roleModel, roleStart } from '../model-roles.ts';
import { withModel, llmOpts } from '../llm-endpoint.ts';
import { DEFAULT_CONTEXT_WINDOW } from '../context-meter.ts';
import { hostConfigSchema } from '../../config/schema.ts';

// The canonical fixture: RWB is the marked-default provider, carrying the first
// model (Coder, `role: 'default'`), a `fast` holder and a bare catalogue id; RWB2
// holds a `deep`, its OWN `fast` and a bare id.
const PROVIDERS = {
  providers: {
    RWB: {
      default: true, name: 'RWB LLM',
      models: {
        coder: { role: 'default', name: 'Coder', contextWindow: 512_000 },
        mini: { role: 'fast' },
        cheap: {},
      },
    },
    RWB2: {
      name: 'RWB Two',
      models: {
        big: { role: 'deep', contextWindow: 1_048_576 },
        fast2: { role: 'fast' },
        wide: {},
      },
    },
  },
};
// The same map with the role:'default' mark dropped from coder — no first model.
const UNMARKED = {
  providers: {
    RWB: { default: true, name: 'RWB LLM', models: { coder: { contextWindow: 512_000 }, mini: { role: 'fast' } } },
  },
};

describe('the first model', () => {
  test('the carrier on the marked-default provider is a bare id', () => {
    expect(baseModel(PROVIDERS)).toBe('coder');
  });
  test('a carrier on another provider is a ref', () => {
    const split = { providers: { A: { models: { x: { role: 'default' } } }, B: { default: true, models: { y: {} } } } };
    expect(baseModel(split)).toBe('A/x');
  });
  test('no carrier means no first model — there is no fallback', () => {
    expect(baseModel(UNMARKED)).toBeUndefined();
    expect(baseModel({})).toBeUndefined();
  });
});

describe('roles resolve within a provider', () => {
  test('a role word is the holder WITHIN the given provider', () => {
    expect(roleModel(PROVIDERS, 'fast', 'RWB')).toBe('mini');
    expect(roleModel(PROVIDERS, 'fast', 'RWB2')).toBe('fast2');
    expect(roleModel(PROVIDERS, '  fast  ', 'RWB')).toBe('mini');
  });
  test('two providers each holding fast resolve to their OWN holders', () => {
    expect(roleModel(PROVIDERS, 'fast', 'RWB')).not.toBe(roleModel(PROVIDERS, 'fast', 'RWB2'));
  });
  test('an absent provider is the marked-default one', () => {
    expect(roleModel(PROVIDERS, 'fast')).toBe('mini');
    // The marked-default provider holds no `deep` — an absent scope never reaches
    // another provider's catalogue.
    expect(roleModel(PROVIDERS, 'deep')).toBeUndefined();
  });
  test('a provider holding none has none', () => {
    expect(roleModel(PROVIDERS, 'deep', 'RWB')).toBeUndefined();
  });
  test('a role nothing holds has no model', () => {
    expect(roleModel(PROVIDERS, 'nope', 'RWB')).toBeUndefined();
    expect(roleModel(PROVIDERS, '')).toBeUndefined();
    expect(roleModel(PROVIDERS, '   ')).toBeUndefined();
    expect(roleModel(PROVIDERS, 42)).toBeUndefined();
    expect(roleModel(PROVIDERS, undefined)).toBeUndefined();
  });
});

describe('a start that asks for a role', () => {
  test('held: the holder\'s ref within the scope — bare on the marked-default provider', () => {
    expect(roleStart(PROVIDERS, 'fast', 'RWB')).toEqual({ model: 'mini' });
    expect(roleStart(PROVIDERS, 'deep', 'RWB2')).toEqual({ model: 'RWB2/big' });
  });
  test('unheld: the note, and no model', () => {
    expect(roleStart(PROVIDERS, 'deep', 'RWB')).toEqual({ note: 'role "deep" is not held here (RWB) — using the conversation\'s model' });
  });
  test('an empty role asks nothing', () => {
    expect(roleStart(PROVIDERS, '')).toEqual({});
    expect(roleStart(PROVIDERS, '   ')).toEqual({});
  });
  test('no provider at all degrades to the note, never a throw', () => {
    expect(roleStart({}, 'fast')).toEqual({ note: 'role "fast" is not held here — using the conversation\'s model' });
  });
});

// A provider with no fast and no deep: its default carrier is the only rung below the ask.
const NO_FAST = { providers: { RWB: { default: true, models: { coder: { role: 'default' }, cheap: {} } } } };
// A provider with a default carrier of its own (A) beside one with none (B): the global
// check passes and B still has a catalogue of its own.
const SHARED = {
  providers: {
    A: { default: true, models: { d: { role: 'default' } } },
    B: { models: { b1: {}, b2: {} } },
  },
};
// A local provider beside the marked-default one.
const LOCAL = {
  providers: {
    RWB: { default: true, models: { coder: { role: 'default' } } },
    ollama: { models: { llama3: {}, mistral: {} } },
  },
};

describe('what a scope\'s model: names', () => {
  test('a class word is a class, trimmed', () => {
    expect(parseModelRef('default')).toEqual({ kind: 'class', name: 'default' });
    expect(parseModelRef('fast')).toEqual({ kind: 'class', name: 'fast' });
    expect(parseModelRef('  deep  ')).toEqual({ kind: 'class', name: 'deep' });
  });
  test('<provider>/<id> is a ref, split at the first slash', () => {
    expect(parseModelRef('ollama/llama3')).toEqual({ kind: 'ref', provider: 'ollama', id: 'llama3' });
    expect(parseModelRef('a/b/c')).toEqual({ kind: 'ref', provider: 'a', id: 'b/c' });
  });
  test('any other word is a bare id within the run\'s provider', () => {
    expect(parseModelRef('cheap')).toEqual({ kind: 'ref', id: 'cheap' });
    expect(parseModelRef('  coder  ')).toEqual({ kind: 'ref', id: 'coder' });
  });
});

describe('a class resolves within the run\'s provider', () => {
  test('held in the run\'s provider: the holder, bare on the marked-default one', () => {
    expect(resolveModelRef(PROVIDERS, parseModelRef('fast'), 'RWB')).toEqual({ model: 'mini' });
    expect(resolveModelRef(PROVIDERS, parseModelRef('fast'), 'RWB2')).toEqual({ model: 'RWB2/fast2' });
    expect(resolveModelRef(PROVIDERS, parseModelRef('deep'), 'RWB2')).toEqual({ model: 'RWB2/big' });
  });
  test('an absent provider is the marked-default one', () => {
    expect(resolveModelRef(PROVIDERS, parseModelRef('fast'))).toEqual({ model: 'mini' });
  });
  test('absent here, a default carrier held: it, with a note saying what was asked and what is used', () => {
    expect(resolveModelRef(NO_FAST, parseModelRef('fast'), 'RWB')).toEqual({
      model: 'coder', note: 'model class "fast" is not held here — using "default"',
    });
  });
  test('no default of its own while another provider holds one: the first model it holds, with a note', () => {
    // The map is coherent for the schema — one default carrier, on A.
    expect(hostConfigSchema.safeParse({ ai: SHARED }).success).toBe(true);
    expect(resolveModelRef(SHARED, parseModelRef('deep'), 'B')).toEqual({
      model: 'B/b1', note: 'model class "deep" is not held here — using "b1"',
    });
    expect(resolveModelRef(SHARED, parseModelRef('default'), 'B')).toEqual({
      model: 'B/b1', note: 'model class "default" is not held here — using "b1"',
    });
  });
  test('a provider holding no model at all falls to the first model anywhere', () => {
    const empty = { providers: { A: { default: true, models: { d: { role: 'default' } } }, B: { models: {} } } };
    expect(resolveModelRef(empty, parseModelRef('deep'), 'B')).toEqual({
      model: 'd', note: 'model class "deep" is not held here — using "d"',
    });
  });
  test('deep asked, only fast held: fast, with a note', () => {
    const onlyFast = { providers: { RWB: { default: true, models: { mini: { role: 'fast' }, cheap: {} } } } };
    expect(resolveModelRef(onlyFast, parseModelRef('deep'), 'RWB')).toEqual({
      model: 'mini', note: 'model class "deep" is not held here — using "fast"',
    });
  });
  test('a config holding no model at all is the note and no model, never an error', () => {
    expect(resolveModelRef({}, parseModelRef('fast'))).toEqual({
      note: 'model class "fast" is not held here — using the conversation\'s model',
    });
    expect(resolveModelRef({ providers: { A: { default: true, models: {} } } }, parseModelRef('fast'), 'A')).toEqual({
      note: 'model class "fast" is not held here (A) — using the conversation\'s model',
    });
  });
});

describe('a ref resolves against the provider it names', () => {
  test('<provider>/<id> resolves against that provider, whatever the run\'s provider is', () => {
    expect(resolveModelRef(LOCAL, parseModelRef('ollama/llama3'), 'RWB')).toEqual({ model: 'ollama/llama3' });
    expect(resolveModelRef(LOCAL, parseModelRef('ollama/mistral'))).toEqual({ model: 'ollama/mistral' });
    expect(resolveModelRef(LOCAL, parseModelRef('ollama/llama3'), 'ollama')).toEqual({ model: 'ollama/llama3' });
  });
  test('a ref to the marked-default provider is its bare id', () => {
    expect(resolveModelRef(PROVIDERS, parseModelRef('RWB/coder'), 'RWB2')).toEqual({ model: 'coder' });
  });
  test('an unknown ref is a note and no model', () => {
    expect(resolveModelRef(LOCAL, parseModelRef('ollama/nope'), 'RWB')).toEqual({
      note: 'model "ollama/nope" is not held here — using the conversation\'s model',
    });
    expect(resolveModelRef(LOCAL, parseModelRef('GONE/x'), 'RWB')).toEqual({
      note: 'model "GONE/x" is not held here — using the conversation\'s model',
    });
  });
  test('a bare id resolves within the run\'s provider alone', () => {
    expect(resolveModelRef(LOCAL, parseModelRef('coder'), 'RWB')).toEqual({ model: 'coder' });
    expect(resolveModelRef(LOCAL, parseModelRef('llama3'), 'ollama')).toEqual({ model: 'ollama/llama3' });
    // llama3 lives in ollama, and RWB is the run's provider: it is not found there.
    expect(resolveModelRef(LOCAL, parseModelRef('llama3'), 'RWB')).toEqual({
      note: 'model "llama3" is not held here (RWB) — using the conversation\'s model',
    });
  });
});

describe('the rows', () => {
  test('the reset, then the scope provider\'s catalogue as bare rows, then the others as refs in key order', () => {
    expect(modelRows(PROVIDERS, 'RWB').map((r) => r.name)).toEqual(['default', 'coder', 'mini', 'cheap', 'RWB2/big', 'RWB2/fast2', 'RWB2/wide']);
    expect(modelRows(PROVIDERS).map((r) => r.name)).toEqual(['default', 'coder', 'mini', 'cheap', 'RWB2/big', 'RWB2/fast2', 'RWB2/wide']);
  });
  test('the reset names the first model and its provider', () => {
    expect(modelRows(PROVIDERS, 'RWB')[0]).toEqual({ name: 'default', model: null, label: 'default (Coder · RWB LLM)', window: 512_000 });
  });
  test('the scope\'s rows are bare and carry their provider, its name and the mark', () => {
    const rows = modelRows(PROVIDERS, 'RWB');
    expect(rows.find((r) => r.name === 'mini')).toMatchObject({ model: 'mini', label: 'mini · fast', provider: 'RWB', providerName: 'RWB LLM', role: 'fast', window: DEFAULT_CONTEXT_WINDOW });
    expect(rows.find((r) => r.name === 'cheap')).toMatchObject({ model: 'cheap', label: 'cheap', provider: 'RWB', providerName: 'RWB LLM' });
    expect(rows.find((r) => r.name === 'cheap')?.role).toBeUndefined();
  });
  test('the other providers\' rows are refs, attributed the same way', () => {
    const rows = modelRows(PROVIDERS, 'RWB');
    expect(rows.find((r) => r.name === 'RWB2/big')).toEqual({ name: 'RWB2/big', model: 'RWB2/big', label: 'big · deep', window: 1_048_576, provider: 'RWB2', providerName: 'RWB Two', role: 'deep' });
    expect(rows.find((r) => r.name === 'RWB2/wide')).toMatchObject({ model: 'RWB2/wide', label: 'wide', provider: 'RWB2', providerName: 'RWB Two' });
  });
  test('scoped to a provider that is not the marked default, its rows are refs and the others follow', () => {
    const rows = modelRows(PROVIDERS, 'RWB2');
    expect(rows.map((r) => r.name)).toEqual(['default', 'big', 'fast2', 'wide', 'RWB/coder', 'RWB/mini', 'RWB/cheap']);
    expect(rows.find((r) => r.name === 'fast2')).toMatchObject({ model: 'RWB2/fast2', label: 'fast2 · fast', provider: 'RWB2' });
    expect(rows.find((r) => r.name === 'RWB/coder')).toMatchObject({ model: 'RWB/coder', label: 'Coder · default', provider: 'RWB', providerName: 'RWB LLM', role: 'default' });
  });
  test('with no first model the reset names no model', () => {
    expect(modelRows(UNMARKED)[0]).toEqual({ name: 'default', model: null, label: 'default', window: DEFAULT_CONTEXT_WINDOW });
  });
  test('with no providers there is the reset alone', () => {
    expect(modelRows({})).toEqual([{ name: 'default', model: null, label: 'default', window: DEFAULT_CONTEXT_WINDOW }]);
  });
});

describe('the chooser', () => {
  test('default is the reset: no model of the session\'s own', () => {
    expect(modelChoice(PROVIDERS, 'default')).toEqual({ model: null });
    expect(modelChoice(PROVIDERS, 'default', 'RWB2')).toEqual({ model: null });
  });
  test('a role word resolves within the scope', () => {
    expect(modelChoice(PROVIDERS, 'fast', 'RWB')).toEqual({ model: 'mini' });
    expect(modelChoice(PROVIDERS, '  fast  ', 'RWB2')).toEqual({ model: 'RWB2/fast2' });
    // An absent scope is the marked-default provider, which holds no `deep`.
    expect(modelChoice(PROVIDERS, 'deep')).toEqual({ error: 'no model or role "deep" here (/model lists them)' });
    expect(modelChoice(PROVIDERS, 'deep', 'RWB2')).toEqual({ model: 'RWB2/big' });
  });
  test('a bare id of the scope catalogue is the scope\'s own', () => {
    expect(modelChoice(PROVIDERS, 'cheap', 'RWB')).toEqual({ model: 'cheap' });
    expect(modelChoice(PROVIDERS, 'wide', 'RWB2')).toEqual({ model: 'RWB2/wide' });
  });
  test('a ref names the model it names, whatever the scope', () => {
    expect(modelChoice(PROVIDERS, 'RWB2/big')).toEqual({ model: 'RWB2/big' });
    expect(modelChoice(PROVIDERS, 'RWB/coder', 'RWB2')).toEqual({ model: 'RWB/coder' });
  });
  test('an id another provider\'s catalogue carries is not offered in this scope', () => {
    expect(modelChoice(PROVIDERS, 'coder', 'RWB2')).toEqual({ error: 'no model or role "coder" here (/model lists them)' });
  });
  test('unknown words are refused, and the list named', () => {
    expect(modelChoice(PROVIDERS, 'nope')).toEqual({ error: 'no model or role "nope" here (/model lists them)' });
    expect(modelChoice(PROVIDERS, 'RWB2/ergo', 'RWB')).toEqual({ error: 'no model or role "RWB2/ergo" here (/model lists them)' });
    expect(modelChoice(PROVIDERS, 'GONE/x')).toEqual({ error: 'no model or role "GONE/x" here (/model lists them)' });
  });
  test('every row is a name, and its name chooses the row\'s own model', () => {
    for (const r of modelRows(PROVIDERS, 'RWB')) expect(modelChoice(PROVIDERS, r.name, 'RWB')).toEqual({ model: r.model });
    for (const r of modelRows(PROVIDERS, 'RWB2')) expect(modelChoice(PROVIDERS, r.name, 'RWB2')).toEqual({ model: r.model });
  });
});

describe('the window', () => {
  const ai = { models: { 'small-model': { contextWindow: 256_000 }, 'big-model': { contextWindow: 512_000 } }, contextWindow: 300_000 };
  test('a model in the catalogue has its own', () => {
    expect(modelWindow(ai, 'big-model')).toBe(512_000);
    expect(modelWindow(ai, 'small-model')).toBe(256_000);
  });
  test('a model the catalogue does not name falls back to ai.contextWindow', () => {
    expect(modelWindow(ai, 'unlisted-model')).toBe(300_000);
    expect(modelWindow(ai, undefined)).toBe(300_000);
  });
  test('with neither, 200k — and a nonsense value is no value', () => {
    expect(modelWindow({}, undefined)).toBe(DEFAULT_CONTEXT_WINDOW);
    expect(modelWindow({ models: { x: { contextWindow: 0 } }, contextWindow: -1 }, 'x')).toBe(DEFAULT_CONTEXT_WINDOW);
    expect(modelWindow({ models: { x: { contextWindow: 0.5 } }, contextWindow: -1 }, 'x')).toBe(DEFAULT_CONTEXT_WINDOW);
    expect(modelWindow({ models: { x: { contextWindow: 1.5 } }, contextWindow: -1 }, 'x')).toBe(DEFAULT_CONTEXT_WINDOW);
    expect(modelWindow({ contextWindow: 0.5 }, undefined)).toBe(DEFAULT_CONTEXT_WINDOW);
    expect(modelWindow({ contextWindow: true }, undefined)).toBe(DEFAULT_CONTEXT_WINDOW);
    expect(modelWindow({ contextWindow: '250000' }, undefined)).toBe(DEFAULT_CONTEXT_WINDOW);
  });
});

// The ladder fixture: a marked-default provider carrying a `base` and a catalogue, a
// second provider carrying neither, and the global keys beneath them all.
const LADDER = {
  contextWindow: 300_000,
  providers: {
    RWB: {
      default: true,
      base: { contextWindow: 100_000, maxThinkingChars: 32_000, reasoning: 'toggle', effort: 'medium' },
      models: {
        coder: { role: 'default', contextWindow: 512_000, maxTokens: 9_000, maxThinkingChars: 48_000, reasoning: 'effort', effort: 'high' },
        mini: { role: 'fast' },
      },
    },
    PLAIN: { wire: 'openai', models: { plain: {} } },
  },
};

describe('the catalogue ladder', () => {
  test('entryField climbs the entry over the base over the global, and says the rung', () => {
    expect(entryField(LADDER, 'RWB/coder', 'contextWindow')).toEqual({ value: 512_000, rung: 'model' });
    expect(entryField(LADDER, 'RWB/mini', 'contextWindow')).toEqual({ value: 100_000, rung: 'base' });
    expect(entryField(LADDER, 'PLAIN/plain', 'contextWindow')).toEqual({ value: 300_000, rung: 'ai' });
    expect(entryField(LADDER, 'PLAIN/plain', 'maxThinkingChars')).toEqual({ value: undefined, rung: 'built-in' });
  });
  test('the reasoning shape and the effort level climb the same ladder', () => {
    expect(entryField(LADDER, 'RWB/coder', 'reasoning')).toEqual({ value: 'effort', rung: 'model' });
    expect(entryField(LADDER, 'RWB/mini', 'reasoning')).toEqual({ value: 'toggle', rung: 'base' });
    expect(entryField(LADDER, 'RWB/coder', 'effort')).toEqual({ value: 'high', rung: 'model' });
    expect(entryField(LADDER, 'RWB/mini', 'effort')).toEqual({ value: 'medium', rung: 'base' });
  });
  test('a ref resolves as resolveRef resolves it: a bare id rides the marked-default provider', () => {
    expect(entryField(LADDER, 'mini', 'contextWindow')).toEqual({ value: 100_000, rung: 'base' });
    // A name that names no provider stays a bare id.
    expect(entryField(LADDER, 'GONE/x', 'contextWindow')).toEqual({ value: 100_000, rung: 'base' });
  });
  test('role, name and input are identity: the entry\'s own, never the base\'s', () => {
    const junk = { providers: { P: { default: true, base: { role: 'deep', name: 'Bogus', input: ['image'] }, models: { m: {} } } } };
    expect(entryField(junk, 'P/m', 'role')).toEqual({ value: undefined, rung: 'built-in' });
    expect(entryField(junk, 'P/m', 'name')).toEqual({ value: undefined, rung: 'built-in' });
    expect(entryField(junk, 'P/m', 'input')).toEqual({ value: undefined, rung: 'built-in' });
    // The entry's own identity is readable.
    expect(entryField(LADDER, 'RWB/coder', 'role')).toEqual({ value: 'default', rung: 'model' });
  });
  test('a value the host does not read is no value: the climb goes on', () => {
    const junk = { contextWindow: 300_000, providers: { P: { default: true, models: { m: { contextWindow: 0 } } } } };
    expect(entryField(junk, 'P/m', 'contextWindow')).toEqual({ value: 300_000, rung: 'ai' });
    const shape = { providers: { P: { default: true, base: { reasoning: 'thimk' }, models: { m: {} } } } };
    expect(entryField(shape, 'P/m', 'reasoning')).toEqual({ value: undefined, rung: 'built-in' });
  });
  test('with no provider to resolve to, the flat catalogue is the model rung', () => {
    const flat = { contextWindow: 300_000, models: { m: { contextWindow: 512_000 } } };
    expect(entryField(flat, 'm', 'contextWindow')).toEqual({ value: 512_000, rung: 'model' });
    expect(entryField(flat, 'other', 'contextWindow')).toEqual({ value: 300_000, rung: 'ai' });
  });
});

describe('the window of a ref', () => {
  test('the entry, then the provider\'s base, then ai.contextWindow', () => {
    expect(modelWindow(LADDER, 'RWB/coder')).toBe(512_000);
    expect(modelWindow(LADDER, 'RWB/mini')).toBe(100_000);
    expect(modelWindow(LADDER, 'PLAIN/plain')).toBe(300_000);
  });
  test('a ref no catalogue carries climbs to the base of the provider it resolves to', () => {
    expect(modelWindow(LADDER, 'RWB/ghost')).toBe(100_000);
    expect(modelWindow(LADDER, 'RWB2/ghost')).toBe(100_000);
  });
});

describe('withModel', () => {
  test('a ref with no entry to resolve to keeps the options and sets the model id', () => {
    const cfg = { model: 'default-model', maxTokens: 4096 };
    const base = llmOpts(cfg);
    expect(withModel(cfg, base, 'small-model')).toMatchObject({ model: 'small-model', maxTokens: 4096 });
    expect(withModel(cfg, base, 'small-model').provider).toBe(base.provider);
  });
  test('no ref leaves the options as they are', () => {
    const base = llmOpts({ model: 'default-model' });
    expect(withModel({}, base, undefined)).toBe(base);
    expect(withModel({}, base, '   ')).toBe(base);
  });
});

describe('the schema', () => {
  test('takes the providers catalogue with its role marks', () => {
    const providers = {
      RWB: { default: true, models: { big: { role: 'default', contextWindow: 512_000 }, small: { role: 'fast' } } },
    } as const;
    const parsed = hostConfigSchema.parse({ ai: { providers } });
    expect(parsed.ai?.providers).toEqual(providers);
  });
  test('refuses a window that is not a positive integer', () => {
    expect(hostConfigSchema.safeParse({ ai: { providers: { RWB: { default: true, models: { big: { contextWindow: 0 } } } } } }).success).toBe(false);
    expect(hostConfigSchema.safeParse({ ai: { providers: { RWB: { default: true, models: { big: { contextWindow: 1.5 } } } } } }).success).toBe(false);
  });
});
