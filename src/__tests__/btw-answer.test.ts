// `btwAnswer`: the `/btw` aside is one completion request over the conversation, no
// tool loop. The injected `round` is the seam — nothing here reaches a provider.
import { expect, test } from 'bun:test';
import type { ChatMessage, ChatRoundResult, TokenUsage } from '../assistant/agent.js';
import type { BtwRound } from '../assistant/btw.js';
import { BTW_INSTRUCTIONS, btwAnswer, btwCutMark, btwCutHolds, btwMode, btwWrap, cleanCutApi, closeOpenTurn, type BtwCut } from '../assistant/btw.js';
import { STOPPED_TURN } from '../assistant/system-prompt.js';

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
  maxThinkingChars: 24_000,
  retries: 3,
  retryDelay: 1,
  silence: { first: 300, between: 60 },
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
  // The wire's own controls ride along: the silence ceiling of the conversation it asks
  // over, despite the no-repeat rule (`retries: 0`).
  expect(seen?.silence).toEqual({ first: 300, between: 60 });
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

// ── the cut record ─────────────────────────────────────────────────────────────
// What a fork branches at: the length of `api` when the question was asked and a
// fingerprint of the message just before it. `cleanCutApi` and `closeOpenTurn` shape
// what a branch copies.

const user = (content: string): ChatMessage => ({ role: 'user', content });
const answer = (content: string): ChatMessage => ({ role: 'assistant', content });
const call = (id: string, name = 'datetime'): ChatMessage =>
  ({ role: 'assistant', content: null, tool_calls: [{ id, function: { name, arguments: '{}' } }] });
const calls = (...ids: string[]): ChatMessage =>
  ({ role: 'assistant', content: null, tool_calls: ids.map((id) => ({ id, function: { name: 'datetime', arguments: '{}' } })) });
const result = (id: string): ChatMessage => ({ role: 'tool', tool_call_id: id, content: 'OK' });

test('btwCutMark fingerprints the message just before the cut, and none at the empty cut', () => {
  const api = [user('q'), answer('a')];
  expect(btwCutMark(api, 0)).toBe('');
  expect(btwCutMark(api, 3)).toBe(''); // past the end: nothing to fingerprint
  expect(btwCutMark(api, 2)).not.toBe('');
  expect(btwCutMark(api, 2)).toBe(btwCutMark(api.slice(), 2)); // the same message answers the same
  expect(btwCutMark(api, 1)).not.toBe(btwCutMark(api, 2));
});

test('btwCutHolds until a front trim moves the cut', () => {
  const api = [user('q'), answer('a'), user('q2')];
  const cut: BtwCut = { api: 2, mark: btwCutMark(api, 2) };
  expect(btwCutHolds(api, cut)).toBe(true);
  expect(btwCutHolds([...api, user('q3')], cut)).toBe(true); // later turns append after the point
  expect(btwCutHolds([user('other'), ...api], cut)).toBe(false); // a front trim shifted it
  expect(btwCutHolds(api.slice(0, 1), cut)).toBe(false); // the message under it is gone
  expect(btwCutHolds([answer('replaced')], { api: 1, mark: cut.mark })).toBe(false); // the message changed
  expect(btwCutHolds([], { api: 0, mark: '' })).toBe(true); // the empty cut holds
});

test('cleanCutApi cuts the tail back to whole call/result pairs', () => {
  const done = [user('q'), call('c1'), result('c1')];
  expect(cleanCutApi(done)).toEqual(done);
  // A call whose result never arrived goes — and so does a result that came before it did.
  expect(cleanCutApi([...done, call('c2')])).toEqual(done);
  expect(cleanCutApi([...done, calls('c2', 'c3'), result('c2')])).toEqual(done);
  expect(cleanCutApi([...done, result('c4')])).toEqual(done);
  // A tail that is not a call is left as it is.
  expect(cleanCutApi([...done, user('more')])).toEqual([...done, user('more')]);
  expect(cleanCutApi([user('q')])).toEqual([user('q')]);
});

test('closeOpenTurn closes an open turn the way a stop does', () => {
  // A question still waiting, the results of a tool loop left mid-run, and a background
  // result the model still owes an answer: closed in the model's own voice.
  expect(closeOpenTurn([user('q')])).toEqual([user('q'), answer(STOPPED_TURN)]);
  expect(closeOpenTurn([user('q'), call('c1'), result('c1')])).toEqual([user('q'), call('c1'), result('c1'), answer(STOPPED_TURN)]);
  expect(closeOpenTurn([{ role: 'bg', content: 'job finished:\ndone' }])).toEqual([{ role: 'bg', content: 'job finished:\ndone' }, answer(STOPPED_TURN)]);
  // An answer (or a close already) stands as it is, and so does a `!command`'s output:
  // the next question reads after it without a close.
  expect(closeOpenTurn([user('q'), answer('a')])).toEqual([user('q'), answer('a')]);
  expect(closeOpenTurn([user('q'), answer(STOPPED_TURN)])).toEqual([user('q'), answer(STOPPED_TURN)]);
  expect(closeOpenTurn([{ role: 'shell', content: 'out' }])).toEqual([{ role: 'shell', content: 'out' }]);
  expect(closeOpenTurn([])).toEqual([]);
});
