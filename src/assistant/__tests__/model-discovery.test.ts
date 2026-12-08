// Start-time model autodiscovery — the resolution ladder from the corridor's Tier C:
// (1) a value the person set in config ALWAYS wins; (2) the endpoint's `GET /models`
// entry fills a missing key, its `max_tokens` capped by a configured value (and by the
// built-in ceiling — the endpoint has been seen to overstate the family's real spec);
// (3) a model absent from the list keeps its configured value, else the built-in 32k
// default with a log note. A failed fetch logs once and never throws.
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
