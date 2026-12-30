// The `ai.providers` schema: exactly one provider marked `default: true` and one
// `role: 'default'` carrier across the whole map (none is refused, two are refused) —
// the invariants the schema itself refuses, while several models may carry the same
// other role; the restart mark that reaches every leaf of the node; and the ladder
// provenance `config get` names for an unset catalogue leaf.
import { describe, expect, test } from 'bun:test';
import { hostConfigSchema } from '../schema';
import { configMarks, configSource } from '../load';

const aiNode = hostConfigSchema.shape.ai;
const parseAi = (ai: unknown) => aiNode.safeParse(ai);
const providers = (p: Record<string, unknown>) => parseAi({ providers: p });
const issues = (p: Record<string, unknown>): string[] => {
  const res = providers(p);
  return res.success ? [] : res.error.issues.map((i) => i.message);
};

// A coherent provider record: marked, one wire, one role carrier.
const marked = (id: string) => ({
  default: true,
  wire: 'openai',
  baseUrl: `http://${id}.example`,
  tokenEnv: 'LLM_TOKEN',
  models: { a: { role: 'default' } },
});

describe('the exactly-one default mark', () => {
  test('zero marked providers is an issue naming the rule', () => {
    expect(issues({ one: { wire: 'openai', models: {} } })).toContain(
      'ai.providers marks none — exactly one provider must carry default: true',
    );
  });
  test('two marked providers are an issue naming the ids', () => {
    expect(issues({ one: marked('one'), two: marked('two') })).toContain(
      'ai.providers marks 2 defaults (one, two) — exactly one',
    );
  });
  test('one marked provider is valid', () => {
    expect(providers({ one: marked('one') }).success).toBe(true);
  });
  test('an explicit default: false is refused — absence is not the default', () => {
    const res = providers({ one: { ...marked('one'), default: false } });
    expect(res.success).toBe(false);
    expect(res.success ? [] : res.error.issues.map((i) => i.path.map(String).join('.'))).
      toContain('providers.one.default');
  });
  test('a provider id with a slash is refused', () => {
    expect(providers({ 'a/b': marked('a/b') }).success).toBe(false);
  });
  test('a provider id with a dot is refused — a dotted id is unaddressable through the dot-key config CLI', () => {
    const res = providers({ 'a.b': marked('a.b') });
    expect(res.success).toBe(false);
    expect(res.success ? [] : res.error.issues.map((i) => i.message)).toContain('a provider id is a plain word — no "." or "/" in it');
  });
});

describe('the role marks', () => {
  test('two role-default carriers across the map are refused, naming the refs', () => {
    expect(issues({
      RWB: { default: true, models: { coder: { role: 'default' } } },
      RWB2: { models: { big: { role: 'default' } } },
    })).toContain('ai.providers marks 2 first models (RWB/coder, RWB2/big) — at most one');
  });
  test('two models with the same role in ONE provider are accepted — a role is a request, not a key', () => {
    const res = providers({
      RWB: { default: true, models: { d: { role: 'default' }, a: { role: 'fast' }, b: { role: 'fast' } } },
    });
    expect(res.success).toBe(true);
  });
  test('the same role in each of two providers is valid', () => {
    expect(providers({
      RWB: { default: true, models: { a: { role: 'fast' }, d: { role: 'default' } } },
      RWB2: { models: { b: { role: 'fast' } } },
    }).success).toBe(true);
  });
  test('a map with no role: default anywhere is refused at load, naming the rule', () => {
    expect(issues({
      RWB: { default: true, models: { a: { role: 'fast' }, b: { role: 'deep' } } },
      RWB2: { models: { c: {} } },
    })).toContain('ai.providers marks no first model — one model must carry role: default');
  });
  test('a map with no models at all is refused for the missing first model too', () => {
    expect(issues({ one: { default: true, wire: 'openai' } })).toContain('ai.providers marks no first model — one model must carry role: default');
  });
  test('no providers key is valid — the node is optional', () => {
    expect(parseAi({}).success).toBe(true);
    expect(parseAi(undefined).success).toBe(true);
  });
  test('a provider with no models and an empty models record stand beside the mark', () => {
    expect(providers({ one: marked('one'), bare: { wire: 'openai' }, empty: { models: {} } }).success).toBe(true);
  });
});

describe('the restart mark on the whole node', () => {
  test('every key under ai.providers waits for a restart — the mark reaches the leaves', () => {
    expect(configMarks(hostConfigSchema, 'ai.providers').restart).toBe(true);
    expect(configMarks(hostConfigSchema, 'ai.providers.RWB2.baseUrl').restart).toBe(true);
    expect(configMarks(hostConfigSchema, 'ai.providers.RWB2.models.scripted.contextWindow').restart).toBe(true);
    // A key beside the node does not.
    expect(configMarks(hostConfigSchema, 'ai.maxTokens').restart).toBe(false);
  });
});

describe('the ladder provenance of an unset catalogue leaf', () => {
  // A config built by hand (no files behind it): the rungs are read from what it holds.
  // `maxThinkingChars` has no global key — the value at `ai.maxThinkingChars` is one the
  // schema never carried, and the ladder reads none of it.
  const cfg: Record<string, unknown> = {
    ai: {
      contextWindow: 300_000,
      maxThinkingChars: 9_999,
      providers: {
        RWB: {
          default: true,
          base: { maxTokens: 8_000, maxThinkingChars: 32_000 },
          models: { coder: { role: 'default', contextWindow: 512_000 }, mini: { role: 'fast' } },
        },
        PLAIN: { wire: 'openai', models: { plain: {} } },
      },
    },
  };
  test('an unset model leaf resolves from the provider base', () => {
    expect(configSource(cfg, 'ai.providers.RWB.models.coder.maxTokens')).toBe('via ai.providers.RWB.base');
  });
  test('an unset model leaf resolves from the global key', () => {
    expect(configSource(cfg, 'ai.providers.PLAIN.models.plain.contextWindow')).toBe('via ai.contextWindow');
  });
  test('an unset leaf above nothing reads built-in', () => {
    expect(configSource(cfg, 'ai.providers.RWB.models.coder.reasoning')).toBe('built-in');
  });
  test('a field with no global key never reads one', () => {
    expect(configSource(cfg, 'ai.providers.PLAIN.models.plain.maxThinkingChars')).toBe('built-in');
  });
  test('a base leaf above an unset base reads the global or the built-in', () => {
    expect(configSource(cfg, 'ai.providers.PLAIN.base.contextWindow')).toBe('via ai.contextWindow');
    expect(configSource(cfg, 'ai.providers.PLAIN.base.reasoning')).toBe('built-in');
  });
  test('a set value keeps the layer words', () => {
    expect(configSource(cfg, 'ai.providers.RWB.models.coder.contextWindow')).toBe('config');
    expect(configSource(cfg, 'zz.nothing')).toBe('default');
  });
});

test('a base may carry `input` — the modality its models inherit (entry wins)', () => {
  // The base rung for images (images.ts's `modelTakesImages`) was dead by schema: zod
  // stripped the field before any ladder could read it. Now it survives the parse.
  const res = providers({ P: { default: true, base: { input: ['text', 'image'] }, models: { m: { role: 'default' } } } });
  expect(res.success).toBe(true);
  expect(res.success ? res.data?.providers?.P?.base?.input : undefined).toEqual(['text', 'image']);
});
