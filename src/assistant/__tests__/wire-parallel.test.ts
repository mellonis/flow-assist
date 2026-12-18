// The OpenAI-compatible request carries `parallel_tool_calls` — the steering field
// for a model that may emit several tool calls per round — only when it is CONFIGURED
// (`ai.parallelToolCalls`: true or false, undefined sends nothing and the provider's
// own default holds) and only when the request carries ACTIVE tools (`tools?.length`):
// a plain answer round never sends the field, whoever configured it. The Anthropic
// wire round takes no part in this: its body is built from named fields only
// (anthropic.ts `anthropicRequest`), no agent option spreads into it, and the
// parallel-runs behaviour on that wire is the loop's own (`parallelRuns`).
// The harness is the wire tests' own scripted fetch (llm-retry.test.ts): the POST body
// is captured as it goes out.
import { afterEach, expect, test } from 'bun:test';
import { agentChat, type ChatMessage } from '../agent';
import type { ToolDef } from '../../loader/tools';

import { nativeFetch } from '../../__tests__/helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => {
  globalThis.fetch = realFetch;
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
const chat = (opts: Record<string, unknown> = {}) => agentChat(Q, { baseUrl: 'http://wire-parallel.test', model: 'm', token: 't', ...opts });

test('unset sends no parallel_tool_calls key', async () => {
  const bodies = serve(openAiAnswer('done'));
  await chat({ extraTools: [tool] });
  expect('parallel_tool_calls' in bodies[0]).toBe(false);
});

test('false with tools sends parallel_tool_calls false', async () => {
  const bodies = serve(openAiAnswer('done'));
  await chat({ parallelToolCalls: false, extraTools: [tool] });
  expect(bodies[0].parallel_tool_calls).toBe(false);
});

test('true with tools sends parallel_tool_calls true', async () => {
  const bodies = serve(openAiAnswer('done'));
  await chat({ parallelToolCalls: true, extraTools: [tool] });
  expect(bodies[0].parallel_tool_calls).toBe(true);
});

test('true without tools (a plain answer round) sends no parallel_tool_calls key', async () => {
  const bodies = serve(openAiAnswer('done'));
  await chat({ parallelToolCalls: true });
  expect('parallel_tool_calls' in bodies[0]).toBe(false);
});
