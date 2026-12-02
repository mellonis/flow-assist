// The `/btw` aside: a one-shot side question about the conversation, answered from it
// without entering its history. `btwWrap` frames the question under the fixed
// instructions below; `btwAnswer` sends ONE completion request over the messages it is
// handed — no tools offered, no tool loop, no silent retry (`retries: 0`). Which wire
// answers is the provider's own, and a caller may hand its own `round` (the seam a test
// injects, the same shape as `AgentOpts.chatRound`). `btwMode` reads `ui.btw` — where
// the answer is presented.

import type { ToolDef } from '../loader/tools.js';
import type { ChatMessage, ChatRoundResult, TokenUsage } from './agent.js';
import { realChatRound } from './agent.js';
import { anthropicChatRound } from './anthropic.js';
import type { LlmOpts } from './llm-endpoint.js';
import type { Thinking } from './thinking.js';

// The fixed wrap every aside question goes out under (the spec's wording). It tells the
// model where the question comes from and forbids the tool loop they request has none of.
export const BTW_INSTRUCTIONS =
  'The person is asking a quick side question about the conversation so far.\n' +
  'Answer directly and concisely in markdown from what you already know.\n' +
  'Do not call any tools and do not take any actions.';

// What an aside comes back as: the answer's text, and what the request cost — the
// round's own figure, untouched (`cachedTokens`/`cacheWriteTokens` stay absent, never
// 0, when the provider reports none).
export type BtwAnswer = { text: string; usage?: TokenUsage };

// One completion request, as the round functions take it (`realChatRound`,
// `anthropicChatRound`). An aside passes no `tools` and `retries: 0`.
export type BtwRound = (messages: ChatMessage[], o: { tools?: ToolDef[]; retries?: number } & Record<string, unknown>) => Promise<ChatRoundResult>;

// The question as it goes out: the fixed wrap, a blank line, the question.
export function btwWrap(question: string): string {
  return `${BTW_INSTRUCTIONS}\n\n${question}`;
}

// Where the answer is presented: `config.ui.btw`, default 'chat'. A value that is not
// 'dialog' is the chat at this read.
export function btwMode(config: unknown): 'chat' | 'dialog' {
  const ui = (config as { ui?: { btw?: unknown } } | null | undefined)?.ui;
  return ui?.btw === 'dialog' ? 'dialog' : 'chat';
}

// The aside's one request: `messages` is the history the next turn would replay with
// `user(btwWrap(question))` last (the caller wraps). The request goes out with no tools
// and `retries: 0` — an aside never retries on its own; asking again is the person's.
// The text comes back trimmed and the round's `usage` is handed on untouched. A round
// that throws fails the aside in the failing thing's own words.
export async function btwAnswer(
  messages: ChatMessage[],
  llm: LlmOpts & { thinking?: Thinking; signal?: AbortSignal; round?: BtwRound },
): Promise<BtwAnswer> {
  const round: BtwRound = llm.round ?? (llm.provider === 'anthropic'
    ? (m, o) => anthropicChatRound(m, o as Parameters<typeof anthropicChatRound>[1])
    : (m, o) => realChatRound(m, o as Parameters<typeof realChatRound>[1]));
  const result = await round(messages, {
    baseUrl: llm.baseUrl,
    model: llm.model,
    token: llm.token,
    tokenEnv: llm.tokenEnv,
    maxTokens: llm.maxTokens,
    thinking: llm.thinking,
    signal: llm.signal,
    retries: 0,
  });
  return { text: result.content.trim(), usage: result.usage };
}
