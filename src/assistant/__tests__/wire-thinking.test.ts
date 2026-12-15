// The OpenAI-compatible request carries the model's declared thinking field
// (./thinking.ts) and nothing else: `reasoning_effort` or
// `chat_template_kwargs.enable_thinking`, never both, and no thinking key at all for a
// model that declares no shape. The harness is the wire tests' own scripted fetch
// (llm-retry.test.ts): the POST body is captured as it goes out.
//
// The `thinking` options key is SHARED: `llmOpts` carries the Anthropic wire's own
// budget (`ai.thinking`) under it, and the request's effort resolution replaces it there
// only on the OpenAI wire (the provider gate in conversation-turn.ts's `runTurn`). The
// gate tests at the bottom run the real gate — `runTurn`'s own options construction,
// through the rig's real services and the real rounds — and pin both directions at the
// wire body.
import { afterEach, expect, test } from 'bun:test';
import { agentChat, type ChatMessage } from '../agent';
import { thinkingOf } from '../thinking';
import type { ToolDef } from '../../loader/tools';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation';
import { ScriptedModel } from '../../__tests__/helpers/scripted';

import { nativeFetch } from '../../__tests__/helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  closeRigs();
});

// A fetch that answers with the given SSE response and records the request bodies.
function serve(answer: Response) {
  const bodies: Record<string, any>[] = [];
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return answer.clone();
  }) as typeof fetch;
  return bodies;
}
const sse = (...events: unknown[]) => new Response(events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
const openAiAnswer = (text: string) => sse({ choices: [{ delta: { content: text }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]');

const Q: ChatMessage[] = [{ role: 'user', content: 'hi' }];
const tool: ToolDef = { type: 'function', function: { name: 'wire_probe', description: 'probe', parameters: { type: 'object', properties: {} } } };
// Its own base URL: the wire's per-endpoint memories (a refused stream_options, the
// ceiling field) live for the whole test process.
const chat = (opts: Record<string, unknown> = {}) => agentChat(Q, { baseUrl: 'http://wire-thinking.test', model: 'm', token: 't', ...opts });

test('a toggle model asked off sends enable_thinking false and nothing else', async () => {
  const bodies = serve(openAiAnswer('done'));
  await chat({ maxTokens: 1234, thinking: thinkingOf({ models: { m: { reasoning: 'toggle' } } }, 'm', 'off') });
  const body = bodies[0];
  expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
  expect(body.reasoning_effort).toBeUndefined();
});

test('no thinking sends no thinking field', async () => {
  const bodies = serve(openAiAnswer('done'));
  // A model that declares no shape resolves to no thinking at all (./thinking.ts).
  await chat({ maxTokens: 1234, thinking: thinkingOf({ models: { m: { effort: 'high' } } }, 'm', undefined) });
  await chat({ maxTokens: 1234, thinking: thinkingOf({ models: { m: { effort: 'high' } } }, 'm', undefined), extraTools: [tool] });
  // The regression pin: each request carries exactly the keys a request carries today —
  // model, messages, stream, the ceiling field, stream_options when usage is on, tools
  // when tools exist — and none besides. A thinking field (or any other new one) leaks
  // into neither; the tool-clad request is pinned exactly.
  const today = ['max_tokens', 'messages', 'model', 'stream', 'stream_options'];
  expect(Object.keys(bodies[0]).sort()).toEqual([...today, ...(bodies[0].tools ? ['tools'] : [])].sort());
  expect(bodies[1].tools).toBeInstanceOf(Array);
  expect(Object.keys(bodies[1]).sort()).toEqual([...today, 'tools'].sort());
});

// ─── the provider gate for the shared `thinking` key ──────────────────────────

test('anthropic keeps its ai.thinking budget — the effort resolution never reaches its round', async () => {
  const model = new ScriptedModel();
  model.wire = 'anthropic';
  model.script([{ text: 'ok' }]);
  // The config declares BOTH sides at once: the Anthropic budget and a model whose
  // effort resolves to a field of its own. The budget is what the request carries.
  const rig = conversationRig(model, { ai: { providers: { default: { default: true, wire: 'anthropic', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default', reasoning: 'toggle', effort: 'on' } } } }, thinking: { budgetTokens: 2048 } } });
  await rig.conv.send('hi');
  await rig.idle();
  const body = model.requests[0] as Record<string, any>;
  expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 2048 });
  expect(body).not.toHaveProperty('reasoning_effort');
  expect(body).not.toHaveProperty('chat_template_kwargs');
});

test('openai with ai.thinking configured sends the effort resolution, not the budget', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const rig = conversationRig(model, { ai: { thinking: { budgetTokens: 2048 }, providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default', reasoning: 'effort', effort: 'high' } } } } } });
  await rig.conv.send('hi');
  await rig.idle();
  const body = model.requests[0] as Record<string, any>;
  expect(body.reasoning_effort).toBe('high');
  expect(body).not.toHaveProperty('chat_template_kwargs');
  expect(body).not.toHaveProperty('thinking');
});
