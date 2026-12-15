// The `/btw` aside: a one-shot side question about the conversation, answered from it
// without entering its history. `btwWrap` frames the question under the fixed
// instructions below; `btwAnswer` sends ONE completion request over the messages it is
// handed — no tools offered, no tool loop, no silent retry (`retries: 0`). The
// provider's own wire sends it; a caller may hand its own `round` (the seam a test
// injects, the same shape as `AgentOpts.chatRound`). An ask's limit and the words a
// failed ask lands as stand here too (`BTW_TIMEOUT_MS`, `btwTimeoutError`,
// `BTW_CLOSED_ERROR`). `btwMode` reads `ui.btw` — where the answer is presented. The
// question row keeps the cut the ask saw (`BtwCut`), and `cleanCutApi`/`closeOpenTurn`
// shape the history a branch of this conversation copies.

import type { ToolDef } from '../loader/tools.js';
import type { ChatMessage, ChatRoundResult, TokenUsage } from './agent.js';
import { realChatRound } from './agent.js';
import { anthropicChatRound } from './anthropic.js';
import { formatDuration } from './duration.js';
import type { LlmOpts } from './llm-endpoint.js';
import { STOPPED_TURN } from './system-prompt.js';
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

// How long an aside ask waits for its answer before it gives up: a slow model gets its
// two minutes, and a hung one never pins `‡ btw` for good. A test hands a shorter one
// per ask (`askBtw`'s `timeoutMs`) — never a config key: the config is the person's.
export const BTW_TIMEOUT_MS = 120_000;
// What a failed ask is called where it lands — its row and its `btw` journal line: the
// time limit it gave up at, in the duration the person reads (./duration.ts) …
export const btwTimeoutError = (ms: number): string => `the aside timed out — no answer in ${formatDuration(ms)}`;
// … and a conversation closing under a live ask. `close` interrupts the ask with these
// words, and the pair never stays `live` behind it.
export const BTW_CLOSED_ERROR = 'the conversation ended before the answer came';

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
    // The silence ceiling rides as the person set it (./llm-retry.ts) — an aside's
    // one request is held to the same wire rules.
    silence: llm.silence,
  });
  return { text: result.content.trim(), usage: result.usage };
}

// ── the cut record ─────────────────────────────────────────────────────────────
// Where an aside's question was asked in the model's history: the length of `api` at
// the ask, and a fingerprint of the message the cut sits after. The question row keeps
// it; a branch at the question comes back to this point (`api.slice(0, cut.api)`).

export type BtwCut = { api: number; mark: string };

// A short fingerprint of one history message (FNV-1a over its JSON form, base 36): a
// cut's mark says the message under its recorded index is still the message it was.
// Reading one list twice — never a security hash.
function fingerprint(m: ChatMessage): string {
  const s = JSON.stringify(m) ?? '';
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

// The fingerprint of `api[at - 1]`, the message the cut sits after. '' where there is no
// message there: the empty cut (`at` 0) and one past the end.
export function btwCutMark(api: ChatMessage[], at: number): string {
  return at > 0 && at <= api.length ? fingerprint(api[at - 1]!) : '';
}

// Whether the cut still points where it was recorded — the same message still sits just
// before its index. Later turns append after the point and shift nothing; a front trim
// (./sessions.ts, `trimHistory`) does. The empty cut holds: there is no message to lose.
export function btwCutHolds(api: ChatMessage[], cut: BtwCut): boolean {
  return cut.api === 0 || (cut.api <= api.length && btwCutMark(api, cut.api) === cut.mark);
}

// The call ids an assistant message declares; [] when it carries none.
const callIdsOf = (m: ChatMessage): string[] =>
  (Array.isArray(m.tool_calls) ? (m.tool_calls as { id?: unknown }[]).map((c) => String(c.id)) : []);

// The exchange a fork action branches at: the LAST aside on the list whose answer
// finished — its text is there, never `live` (still coming) or `error` (a failed ask).
// Its answer row is the one whose quiet line names the fork key, and the key branches
// there. null with no finished exchange.
export function forkableBtwId(rows: readonly { role?: string; content?: unknown; live?: unknown; error?: unknown; btwId?: unknown }[]): string | null {
  const done = rows.findLast((m) => m.role === 'btw-answer' && String(m.content ?? '').trim() !== '' && !m.live && !m.error);
  return done ? String(done.btwId ?? '') : null;
}

// The history a branch copies (`/fork`, a `/btw` fork), safe to replay as it stands: the
// trailing region of call/result pairs is kept whole — a call whose result never arrived
// goes, and a result that came before its call went goes with it (`apiHistory` drops
// both from every request all the same). A half-pair buried before the tail stays as the
// session kept it: only the tail is cut.
export function cleanCutApi(api: ChatMessage[]): ChatMessage[] {
  const out = api.slice();
  for (;;) {
    // The trailing region: back over calls and results to the first message of another kind.
    let start = out.length;
    while (start > 0 && (out[start - 1]!.role === 'tool' || callIdsOf(out[start - 1]!).length)) start -= 1;
    if (start === out.length) break; // the tail is not a call or a result: nothing to cut
    const region = out.slice(start);
    const whole = region.every((m, k) => {
      if (m.role === 'tool') return region.some((r, j) => j < k && callIdsOf(r).includes(String(m.tool_call_id)));
      return callIdsOf(m).every((id) => region.some((r, j) => j > k && r.role === 'tool' && String(r.tool_call_id) === id));
    });
    if (whole) break;
    out.pop();
  }
  return out;
}

// What a branch copies with its last turn closed the way a stopped turn is closed
// (`STOPPED_TURN`, ./system-prompt.ts): a tail the next request reads as the person's
// with nothing answering it yet — a question of a turn that never finished, a background
// result the model still owes an answer, the results of a tool loop whose next round
// never came. A tail that is an answer (or a close already) stands as it is, and so does
// a `!command`'s output: the next question already reads after it.
export function closeOpenTurn(api: ChatMessage[]): ChatMessage[] {
  const last = api.at(-1);
  const open = !!last && (last.role === 'user' || last.role === 'bg' || last.role === 'tool');
  return open ? [...api, { role: 'assistant', content: STOPPED_TURN }] : api;
}
