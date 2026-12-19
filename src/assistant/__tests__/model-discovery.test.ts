// Start-time model autodiscovery — the resolution ladder from the corridor's Tier C:
// (1) a value the person set in config ALWAYS wins; (2) the endpoint's `GET /models`
// entry fills a missing key, its `max_tokens` capped by a configured value (and by the
// built-in ceiling — the endpoint has been seen to overstate the family's real spec);
// (3) a model absent from the list keeps its configured value, else the built-in 32k
// default with a log note. A failed fetch logs once and never throws. Under
// `ai.providers`, every record is asked at its own baseUrl with its own token — the
// marked-default first — and each fills its own catalogue; a failing provider logs once
// and never blocks the others.
import { expect, test } from 'bun:test';
import { ANSWER_CEILING_MAX } from '../llm-endpoint';
import { discoverModelLimits, fillModelLimits, parseModelCatalog, type FetchModel } from '../model-discovery';

const cat = (entries: Record<string, { maxTokens?: number; contextWindow?: number }>) => new Map(Object.entries(entries));

test('a value the person set wins — kept, never filled over', () => {
  const ai = { models: { coder: { maxTokens: 16_000, contextWindow: 512_000 } } };
  const notes = fillModelLimits(ai, cat({ coder: { maxTokens: 64_000, contextWindow: 1_000_000 } }));
  expect(ai.models.coder).toEqual({ maxTokens: 16_000, contextWindow: 512_000 });
  expect(notes).toEqual([]);
});

test("the endpoint fills a missing maxTokens, capped by the built-in 32k (it overstates)", () => {
  const ai = { models: { coder: {} as { maxTokens?: number } } };
  const notes = fillModelLimits(ai, cat({ coder: { maxTokens: 64_000 } }));
  expect(ai.models.coder.maxTokens).toBe(ANSWER_CEILING_MAX);
  expect(notes.join('\n')).toContain("limits from the endpoint's /models");
  expect(notes.join('\n')).toContain('coder maxTokens 32000');
});

test("under the ceiling the endpoint's own value fills", () => {
  const ai = { models: { coder: {} as { maxTokens?: number } } };
  fillModelLimits(ai, cat({ coder: { maxTokens: 16_000 } }));
  expect(ai.models.coder.maxTokens).toBe(16_000);
});

test('a configured value caps the fill: ai.maxTokens is the min over the endpoint', () => {
  const ai = { maxTokens: 8_000, models: { coder: {} as { maxTokens?: number } } };
  fillModelLimits(ai, cat({ coder: { maxTokens: 64_000 } }));
  expect(ai.models.coder.maxTokens).toBe(8_000);
});

test('contextWindow fills from the endpoint, capped by ai.contextWindow when set', () => {
  const open = { models: { coder: {} as { contextWindow?: number } } };
  fillModelLimits(open, cat({ coder: { contextWindow: 512_000 } }));
  expect(open.models.coder.contextWindow).toBe(512_000);
  const capped = { contextWindow: 300_000, models: { coder: {} as { contextWindow?: number } } };
  fillModelLimits(capped, cat({ coder: { contextWindow: 512_000 } }));
  expect(capped.models.coder.contextWindow).toBe(300_000);
});

test('a model absent from the list keeps its configured value, else the 32k default with a note', () => {
  const ai = { models: { pinned: { maxTokens: 16_000 }, ghost: {} as { maxTokens?: number } } };
  const notes = fillModelLimits(ai, cat({ coder: { maxTokens: 64_000 } }));
  expect(ai.models.pinned.maxTokens).toBe(16_000);
  expect(ai.models.ghost.maxTokens).toBeUndefined(); // the built-in default stands, nothing written
  const said = notes.join('\n');
  expect(said).toContain('ghost');
  expect(said).toContain('32k');
  expect(said).not.toContain('pinned');
});

test('a model the endpoint lists but the config does not is never added to the catalogue', () => {
  const ai = { models: { coder: {} } };
  fillModelLimits(ai, cat({ coder: { maxTokens: 32_000 }, 'gateway-everything': { maxTokens: 32_000 } }));
  expect(Object.keys(ai.models)).toEqual(['coder']);
});

test('parse: the fields the endpoint advertises, window fields taken as the min', () => {
  const parsed = parseModelCatalog({
    object: 'list',
    data: [
      { id: 'coder', max_tokens: 64_000, max_model_len: 512_000, context_window: 262_144 },
      { id: 'tiny', max_tokens: 'big', context_window: 4_096 },
      { id: 7 },
    ],
  });
  expect(parsed.get('coder')).toEqual({ maxTokens: 64_000, contextWindow: 262_144 });
  expect(parsed.get('tiny')).toEqual({ contextWindow: 4_096 });
  expect(parsed.size).toBe(2);
  expect(parseModelCatalog([{ id: 'bare', max_model_len: 8_192 }]).get('bare')).toEqual({ contextWindow: 8_192 });
  expect(parseModelCatalog('nope').size).toBe(0);
  expect(parseModelCatalog(null).size).toBe(0);
});

test('parse: max_input_tokens and max_output_tokens name the two limits too, the min kept when both spellings appear', () => {
  const parsed = parseModelCatalog({
    object: 'list',
    data: [
      { id: 'anthropic/claude-opus-5-5', max_input_tokens: 1_000_000, max_output_tokens: 128_000 },
      { id: 'both', max_tokens: 64_000, max_output_tokens: 16_000, max_model_len: 512_000, max_input_tokens: 262_144 },
      { id: 'zero', max_input_tokens: 0, max_output_tokens: -1 },
    ],
  });
  expect(parsed.get('anthropic/claude-opus-5-5')).toEqual({ maxTokens: 128_000, contextWindow: 1_000_000 });
  expect(parsed.get('both')).toEqual({ maxTokens: 16_000, contextWindow: 262_144 });
  expect(parsed.has('zero')).toBe(false);
});

test('discover: an endpoint speaking max_input_tokens / max_output_tokens fills the limits it names', async () => {
  const ai = { providers: { timeweb: { default: true, wire: 'openai', baseUrl: 'https://api.timeweb.ai/v1', tokenEnv: 'TW', models: { 'anthropic/claude-opus-5-5': {} as { maxTokens?: number; contextWindow?: number } } } } };
  const seen: string[] = [];
  await discoverModelLimits(ai, {
    env: { TW: 'secret' },
    log: (l) => seen.push(l),
    fetch: async () => new Response(JSON.stringify({ data: [{ id: 'anthropic/claude-opus-5-5', max_input_tokens: 1_000_000, max_output_tokens: 128_000 }] })),
  });
  // The output limit is capped by the built-in answer ceiling; the window is the endpoint's own.
  expect(ai.providers.timeweb.models['anthropic/claude-opus-5-5']).toEqual({ maxTokens: ANSWER_CEILING_MAX, contextWindow: 1_000_000 });
  expect(seen.join('\n')).toContain("limits from the endpoint's /models");
});

test('discover: a fetch that fails logs once in the failing thing\'s own words and never throws', async () => {
  const seen: string[] = [];
  const log = (line: string) => seen.push(line);
  const ai = { baseUrl: 'https://gw.example/v1', models: { coder: {} } };
  const env = { LLM_TOKEN: 'super-secret-token' };

  const ok = discoverModelLimits(ai, {
    env,
    log,
    fetch: async (url, init) => {
      expect(String(url)).toBe('https://gw.example/v1/models');
      expect((init?.headers as Record<string, string>)?.authorization).toBe('Bearer super-secret-token');
      return new Response(JSON.stringify({ data: [{ id: 'coder', max_tokens: 64_000 }] }));
    },
  });
  await ok;
  expect(seen.some((l) => l.includes("limits from the endpoint's /models"))).toBe(true);
  expect(seen.join('\n')).not.toContain('super-secret-token');

  const cases: Array<[string, FetchModel]> = [
    ['HTTP 503', async () => new Response('busy', { status: 503, statusText: 'Service Unavailable' })],
    ['non-JSON', async () => new Response('<html>gateway</html>')],
    ['no answer', async () => { throw new Error('fetch failed: connection refused'); }],
  ];
  for (const [word, fetch_ ] of cases) {
    seen.length = 0;
    await discoverModelLimits({ baseUrl: 'https://gw.example/v1', models: { coder: {} } }, { env, log, fetch: fetch_ });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(word);
  }
});

test('discover: no base URL is no question to ask, and nothing is logged', async () => {
  const seen: string[] = [];
  await discoverModelLimits({ models: { coder: {} } }, { env: {}, log: (l) => seen.push(l), fetch: async () => { throw new Error('must not be called'); } });
  expect(seen).toEqual([]);
});

// ─── Per-provider discovery (`ai.providers`) ─────────────────────────────────

test('discover: every provider is asked at its own baseUrl with its own token — the marked default first', async () => {
  const asked: Array<{ url: string; auth: string | undefined }> = [];
  const ai = {
    providers: {
      secondary: { wire: 'openai', baseUrl: 'https://two.example/v1', tokenEnv: 'TWO_TOKEN', models: { fast: {} } },
      primary: { default: true, wire: 'openai', baseUrl: 'https://one.example/v1', tokenEnv: 'ONE_TOKEN', models: { coder: {} } },
    },
  };
  // Both endpoints answer the same catalogue: each entry fills only the id it carries.
  const body = JSON.stringify({ data: [{ id: 'coder', max_tokens: 16_000 }, { id: 'fast', max_tokens: 8_000 }] });
  const seen: string[] = [];
  await discoverModelLimits(ai, {
    env: { ONE_TOKEN: 'one-secret', TWO_TOKEN: 'two-secret' },
    log: (l) => seen.push(l),
    fetch: async (url, init) => {
      asked.push({ url: String(url), auth: (init?.headers as Record<string, string> | undefined)?.authorization });
      return new Response(body);
    },
  });
  expect(asked.map((a) => a.url)).toEqual(['https://one.example/v1/models', 'https://two.example/v1/models']);
  expect(asked.map((a) => a.auth)).toEqual(['Bearer one-secret', 'Bearer two-secret']);
  const primary = ai.providers.primary.models as Record<string, { maxTokens?: number }>;
  const secondary = ai.providers.secondary.models as Record<string, { maxTokens?: number }>;
  expect(primary.coder).toEqual({ maxTokens: 16_000 });
  expect(secondary.fast).toEqual({ maxTokens: 8_000 });
  // An id one endpoint lists but this entry does not carry is never added.
  expect(Object.keys(primary)).toEqual(['coder']);
  expect(Object.keys(secondary)).toEqual(['fast']);
  const said = seen.join('\n');
  expect(said).toContain('ai.providers.primary.models');
  expect(said).toContain('ai.providers.secondary.models');
  expect(said).not.toContain('one-secret');
  expect(said).not.toContain('two-secret');
});

test('discover: a person-set field is never filled over — in the entry or its base', async () => {
  const ai = {
    providers: {
      one: {
        default: true,
        baseUrl: 'https://one.example/v1',
        base: { contextWindow: 128_000 },
        models: {
          pinned: { contextWindow: 64_000 },
          open: {},
        },
      },
    },
  };
  const body = JSON.stringify({
    data: [
      { id: 'pinned', context_window: 999_999, max_tokens: 16_000 },
      { id: 'open', context_window: 512_000, max_tokens: 16_000 },
    ],
  });
  await discoverModelLimits(ai, { env: {}, log: () => {}, fetch: async () => new Response(body) });
  const models = ai.providers.one.models as Record<string, { contextWindow?: number; maxTokens?: number }>;
  // The entry's own contextWindow stands; its missing maxTokens fills.
  expect(models.pinned).toEqual({ contextWindow: 64_000, maxTokens: 16_000 });
  // The provider's base carries contextWindow — the entry's missing one is NOT filled
  // over it; only the field neither carries fills.
  expect(models.open).toEqual({ maxTokens: 16_000 });
});

test('discover: one provider answering 500 is logged once in its own words and never blocks the other', async () => {
  const ai = {
    providers: {
      broken: { baseUrl: 'https://broken.example/v1', models: { a: {} } },
      working: { default: true, baseUrl: 'https://ok.example/v1', models: { b: {} } },
    },
  };
  const seen: string[] = [];
  await discoverModelLimits(ai, {
    env: {},
    log: (l) => seen.push(l),
    fetch: async (url) =>
      String(url).includes('broken.example')
        ? new Response('boom', { status: 500, statusText: 'Internal Server Error' })
        : new Response(JSON.stringify({ data: [{ id: 'b', max_tokens: 16_000 }] })),
  });
  const failures = seen.filter((l) => l.includes('ai.providers.broken'));
  expect(failures).toHaveLength(1);
  expect(failures[0]).toContain('HTTP 500');
  expect(failures[0]).toContain('Internal Server Error');
  expect((ai.providers.working.models.b as { maxTokens?: number }).maxTokens).toBe(16_000);
});

test('discover: an entry whose fetch aborts is logged once and the others still fill', async () => {
  const ai = {
    providers: {
      dead: { baseUrl: 'https://dead.example/v1', models: { a: {} } },
      alive: { default: true, baseUrl: 'https://alive.example/v1', models: { b: {} } },
    },
  };
  const seen: string[] = [];
  await discoverModelLimits(ai, {
    env: {},
    log: (l) => seen.push(l),
    fetch: async (url) => {
      if (String(url).includes('dead.example')) throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
      return new Response(JSON.stringify({ data: [{ id: 'b', max_tokens: 16_000 }] }));
    },
  });
  const failures = seen.filter((l) => l.includes('ai.providers.dead'));
  expect(failures).toHaveLength(1);
  expect(failures[0]).toContain('no answer from the endpoint');
  expect((ai.providers.alive.models.b as { maxTokens?: number }).maxTokens).toBe(16_000);
});

test('discover: no providers key — the flat single-endpoint path is unchanged', async () => {
  const seen: string[] = [];
  const ai = { baseUrl: 'https://gw.example/v1', models: { coder: {} } };
  await discoverModelLimits(ai, {
    env: { LLM_TOKEN: 'tok' },
    log: (l) => seen.push(l),
    fetch: async (url, init) => {
      expect(String(url)).toBe('https://gw.example/v1/models');
      expect((init?.headers as Record<string, string>)?.authorization).toBe('Bearer tok');
      return new Response(JSON.stringify({ data: [{ id: 'coder', max_tokens: 16_000 }] }));
    },
  });
  expect((ai.models.coder as { maxTokens?: number }).maxTokens).toBe(16_000);
  expect(seen).toEqual([
    expect.stringMatching(/^ai\.models: coder maxTokens 16000 — limits from the endpoint's \/models/),
  ]);
});

test('fill: a provider entry fills only what is missing — a base field stands, and its notes name the provider', () => {
  const ai = {
    providers: {
      one: {
        base: { maxTokens: 4_096 },
        models: { a: {}, b: { contextWindow: 8_000 }, d: {} },
      },
    },
  };
  const notes = fillModelLimits(
    ai,
    cat({ a: { maxTokens: 64_000, contextWindow: 512_000 }, b: { contextWindow: 256_000 } }),
    'one',
  );
  const models = ai.providers.one.models as Record<string, { contextWindow?: number; maxTokens?: number }>;
  // a: the base carries maxTokens — the entry's missing one is not filled over it; the
  // window neither carries fills.
  expect(models.a).toEqual({ contextWindow: 512_000 });
  // b: the entry's own contextWindow stands against the endpoint's; the base's
  // maxTokens stands against the entry's missing one.
  expect(models.b).toEqual({ contextWindow: 8_000 });
  // d: absent from the list but configured through the base — the built-in default does
  // not stand here, so nothing is said.
  expect(models.d).toEqual({});
  const said = notes.join('\n');
  expect(said).toContain('ai.providers.one.models');
  expect(said).toContain("limits from the endpoint's /models");
  expect(said).not.toContain('d is not in');
});

test('fill: a provider model the list does not carry is said with the provider named', () => {
  const ai = { providers: { one: { models: { c: {} } } } };
  const notes = fillModelLimits(ai, cat({ other: { maxTokens: 1 } }), 'one');
  const said = notes.join('\n');
  expect(said).toContain('ai.providers.one.models: c is not in');
  expect(said).toContain('32k');
  expect(said).toContain('ai.providers.one.models.c.maxTokens');
  expect(Object.keys(ai.providers.one.models)).toEqual(['c']);
});
