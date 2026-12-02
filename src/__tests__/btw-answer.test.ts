// `btwAnswer`: the `/btw` aside is one completion request over the conversation, no
// tool loop. The injected `round` is the seam — nothing here reaches a provider.
import { expect, test } from 'bun:test';
import type { ChatMessage, ChatRoundResult, TokenUsage } from '../assistant/agent.js';
import type { BtwRound } from '../assistant/btw.js';
import { BTW_INSTRUCTIONS, btwAnswer, btwMode, btwWrap } from '../assistant/btw.js';

// The spec's fixed wrap, written out here so the constant is pinned verbatim.
const SPEC_WRAP =
  'The person is asking a quick side question about the conversation so far.\n' +
  'Answer directly and concisely in markdown from what you already know.\n' +
  'Do not call any tools and do not take any actions.';

// The call shape Task 3 uses — `llmOpts` plus the seam. `thinking` is declared twice in
// the intersection (`LlmOpts`' budget config and the OpenAI round's resolved effort),
// so a plain `LlmOpts` value does not type: the parameter's own type is the agreement.
const llm: Parameters<typeof btwAnswer>[1] = {
  provider: 'openai',
  baseUrl: 'http://localhost:1234/v1',
  model: 'the-model',
  token: 'token',
  tokenEnv: 'LLM_TOKEN',
  maxTokens: 1024,
  retries: 3,
  retryDelay: 1,
};

const reply = (over: Partial<ChatRoundResult> = {}): ChatRoundResult => ({
  content: 'Because the fixture races.',
  reasoning: '',
  finishReason: 'stop',
  toolCalls: [],
  ...over,
});

const history: ChatMessage[] = [
  { role: 'user', content: 'tell me about the fixture' },
  { role: 'assistant', content: 'The fixture races in step two.' },
];
const ask = (question: string): ChatMessage[] => [...history, { role: 'user', content: btwWrap(question) }];

test('the wrap is the spec\'s fixed instructions, then the question', () => {
  expect(BTW_INSTRUCTIONS).toBe(SPEC_WRAP);
  expect(btwWrap('why?')).toBe(`${BTW_INSTRUCTIONS}\n\nwhy?`);
});

test('the round sees one request: no tools key, retries 0, no delta callbacks', async () => {
  let calls = 0;
  let seen: Record<string, unknown> | undefined;
  const round: BtwRound = async (_messages, o) => {
    calls += 1;
    seen = o;
    return reply();
  };
  await btwAnswer(ask('why?'), { ...llm, round });
  expect(calls).toBe(1);
  expect(seen).toBeDefined();
  expect('tools' in (seen as object)).toBe(false);
  expect(seen?.retries).toBe(0);
  expect('onDelta' in (seen as object)).toBe(false);
  expect('onReasoning' in (seen as object)).toBe(false);
  expect('onToolCalls' in (seen as object)).toBe(false);
});

test('the round sees the history with the wrapped question last', async () => {
  let seen: ChatMessage[] | undefined;
  const round: BtwRound = async (messages) => {
    seen = messages;
    return reply();
  };
  await btwAnswer(ask('why?'), { ...llm, round });
  expect(seen?.at(-1)).toEqual({ role: 'user', content: `${BTW_INSTRUCTIONS}\n\nwhy?` });
  expect(seen?.slice(0, -1)).toEqual(history);
});

test('the text is trimmed and the usage passes through untouched', async () => {
  const usage: TokenUsage = { promptTokens: 412, completionTokens: 19 };
  const round: BtwRound = async () => reply({ content: '  Because the fixture races.\n\n', usage });
  const result = await btwAnswer(ask('why?'), { ...llm, round });
  expect(result.text).toBe('Because the fixture races.');
  expect(result.usage).toBe(usage);
  // The provider reported no cache share: the key stays absent, never 0.
  expect('cachedTokens' in usage).toBe(false);
  expect('cacheWriteTokens' in usage).toBe(false);
});

test('a reported cache share rides through as reported', async () => {
  const usage: TokenUsage = { promptTokens: 412, completionTokens: 19, cachedTokens: 300, cacheWriteTokens: 90 };
  const round: BtwRound = async () => reply({ usage });
  const result = await btwAnswer(ask('why?'), { ...llm, round });
  expect(result.usage).toBe(usage);
  expect(result.usage?.cachedTokens).toBe(300);
  expect(result.usage?.cacheWriteTokens).toBe(90);
});

test('a rejecting round rejects with the same error', async () => {
  const boom = new Error('LLM: the model is over capacity (503)');
  const round: BtwRound = async () => {
    throw boom;
  };
  const caught = await btwAnswer(ask('why?'), { ...llm, round }).then(
    () => null,
    (e: unknown) => e,
  );
  expect(caught).toBe(boom);
});

test('the mode reads ui.btw and defaults to chat', () => {
  expect(btwMode({})).toBe('chat');
  expect(btwMode(null)).toBe('chat');
  expect(btwMode({ ui: { btw: 'chat' } })).toBe('chat');
  expect(btwMode({ ui: { btw: 'dialog' } })).toBe('dialog');
  expect(btwMode({ ui: { btw: 'other' } })).toBe('chat');
});
