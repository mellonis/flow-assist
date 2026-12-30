// Assistant agent loop (LLM client), with its own independently-configured model.
// It knows no plugin's domain: the reply language is the host's fixed English anchor
// (./system-prompt.ts), and a plugin that writes in a language of its own keeps
// that setting in its own config.
//
// One round is `chatRound` (POSTs `{baseUrl}/chat/completions`, streams content
// via onDelta, accumulates tool_calls fragments); `agentChat` is the loop
// "round → run tools → again" until a final text round; `compactConversation`
// is a one-shot non-streaming call for /compact. Tokens/baseUrl/model are read
// ONLY here, from opts (wired by the runtime from config through `llmOpts`,
// ./llm-endpoint.ts). `provider: 'anthropic'` swaps both calls for the native
// Messages API (./anthropic.ts) — `roundFor`, `compactConversation` and
// `btwAnswer` (./btw.ts) are the only places that look at it.

// ─── Types ────────────────────────────────────────────────────────────────────
import crypto from 'node:crypto';
import type { ToolDef, ToolCtx } from '../loader/tools.js';
import { chatTools, execChatTool, chatToolDefs, chatToolGroupOf, chatGroupDescriptions, chatToolLive, toolRegistryRevision } from '../loader/tools.js';
import { isHostShellTool } from '../loader/tools-shell.js';
import type { ToolRunEntry } from '../runtime/services/log.js';
import { changeView, type Change, type ChangeView } from './diff.js';
import { redactDeep, redactSecrets, secretStream } from './secrets.js';
import { acceptData, isConsoleKind, readLegacyView, type ViewRecord } from './views.js';
import { capConsoleData } from './console-view.js';
import { IMAGE_DEFAULTS, contentText, type ContentPart, type ImageLimits, type ImageRef } from './images.js';
import { acceptToolImages, imageMark, imageStoreDir, toolImageResult, type ImageMark } from './tool-images.js';
import { failedRequest, reach, readBody, readChunk, withRetry, type RetryOpts } from './llm-retry.js';
import { ceilingMemory, rememberCeilingRefusal, retryFields, sendWithRefusals, OPENAI_CEILING_STEPS, type WireFields } from './wire-fields.js';
import { thinkingBody, type Thinking } from './thinking.js';
import { ANTHROPIC_CONTENT, REQUEST_TAIL, anthropicChatRound, anthropicCompact, summaryHistory } from './anthropic.js';
import { compactionInstruction, retryNote, summaryProblem } from './compaction.js';
import { claimedToolNames, hasToolMarkup, markupToolNames, stripToolMarkup } from './tool-markup.js';
import { MAX_ROUNDS_DEFAULT, MAX_TURN_TOKENS_DEFAULT, type RoundLimitKey } from './rounds.js';

export { MAX_ROUNDS_DEFAULT, MAX_TURN_TOKENS_DEFAULT, TASK_ROUNDS_DEFAULT, limitKeyName, maxRoundsOf, maxTurnTokensOf, taskRoundsOf, parallelToolCallsOf, parallelRunsOf } from './rounds.js';
export type { RoundLimitKey } from './rounds.js';
import { estimateTokens } from './context-meter.js';
import { CEILING_FALLBACK, THINKING_CAP_DEFAULT, type ThinkingConfig } from './llm-endpoint.js';
import {
  TOOLS_LOAD, TOOLS_LOAD_PARAMETERS, createToolSet, deferredTools, notLoadedError, runToolsLoad, toolsToSend,
  type CatalogEntry, type ToolLoading, type ToolSet,
} from './tool-loading.js';
import { TOOL_RESULT_MAX_CHARS_DEFAULT, capToolResult, resolveToolResultCap, type CutRoute } from './tool-result-cap.js';
import { SKILL_TOOL } from './skill-file.js';
import { toolArgsError } from './tool-args.js';
import { planReminder, type Plan } from './plan.js';
import { createLoopGuard } from './loop-guard.js';
import { feedCalls, newRepeatState, TOOL_REPEAT_LIMIT } from './tool-repeat.js';
import { repeatTurn } from './system-prompt.js';
import { RAW_OMITTED, RAW_RESULT, callIdNote, cutRouteFor, findToolResult, keptRaw, toolReturn, type FoundResult } from './tool-results.js';
import { SHED } from './conversation-types.js';
import type { RecallSource } from './recall.js';
import type { DaemonSkips } from '../server/screen-broker.js';

// How much thinking one round may keep: a runaway that never exactly repeats is still
// stopped, at this many characters by default (`ai.models.<id>.maxThinkingChars` moves
// it per model, resolved by `thinkingCapFor` in ./llm-endpoint.ts). ./loop-guard.ts
// watches the repeats; this bounds the slow salad that crosses every unit without ever
// repeating one.
export const REASONING_MAX_CHARS = THINKING_CAP_DEFAULT;

// A single chat message. `role` is the OpenAI role; `content` may be null when a
// message carries tool_calls. Extra fields (tool_calls, tool_call_id) ride along.
// `content` is content PARTS only on the way to the provider — a message the person
// sent with images (`wireMessages` in ./images.ts builds them). Everywhere the host
// keeps a message, its content is a string and its images ride beside it as saved
// refs (`images`), which never reach the wire.
export interface ChatMessage {
  role: string;
  content: string | ContentPart[] | null;
  images?: ImageRef[];
  [key: string]: unknown;
}

// One (possibly still-assembling) function call returned by a round.
export interface ToolCall {
  id?: string;
  name: string;
  arguments: string;
}

// What the provider says a request cost. `promptTokens` is the size of EVERYTHING sent
// — system prompt, tool definitions, the whole history — which is what "how full is the
// context" means (Anthropic: `input_tokens + cache_creation_input_tokens +
// cache_read_input_tokens`, as `usageOf` in ./anthropic.ts computes it — both cache
// figures are already counted inside it). `cachedTokens` is the share of the prompt the
// provider read from its cache (Anthropic's `cache_read_input_tokens`, an OpenAI-
// compatible server's `usage.prompt_tokens_details.cached_tokens`) and `cacheWriteTokens`
// the share newly written to it (Anthropic's `cache_creation_input_tokens`, an OpenAI-
// compatible server's `usage.prompt_tokens_details.created_cache_tokens`). Both are
// `undefined`, not `0`, when the wire did not report the field at all — a provider that
// never caches is different from one that cached nothing this round.
// The provider's reported usage comes from the wire module beside its wire shape (one
// name, one definition); it is re-exported here for the model's own tree.
import type { TokenUsage } from '@flow-assist/wire';
export type { TokenUsage };

export interface ChatRoundResult {
  content: string;
  reasoning: string;
  finishReason: string;
  toolCalls: ToolCall[];
  // Present when the provider reported it (see `realChatRound`).
  usage?: TokenUsage;
  // The round's content blocks as the provider wrote them, when they must go back
  // unchanged within the turn (the Anthropic round's thinking, ./anthropic.ts). The
  // loop keeps them on the round's assistant message and nothing else reads them.
  blocks?: unknown[];
  // The provider refused the turn's kept thinking and the round went without any: the
  // loop drops the kept blocks and asks for no thinking for the rest of the turn.
  thinkingDropped?: boolean;
}

// A trace of one executed tool call — what actually ran, so the chat UI can show
// a persistent trail and distinguish a real write from a narrator's retelling.
export interface ToolRun {
  // The provider's id for the call — what the model's history pairs the result with.
  id?: string;
  name: string;
  args: Record<string, unknown>;
  write?: boolean;
  outcome: string;
  detail: unknown;
  // What the write changed, as the tool reported it (`ctx.reportChange`) — drawn in
  // the chat, never sent to the model.
  changes?: ChangeView[];
  // The views the call left — in their final phase, never a discarded one; drawn in
  // the chat, never sent to the model.
  views?: ViewRecord[];
  // The data behind the result when the tool framed it for the model (`{ text, raw }`,
  // ./tool-results.ts): the data whole, or `null` for a call with none. Absent — the
  // result is the data.
  raw?: string | null;
  // The images the call handed the model beside its result (returned, or attached
  // through `ctx.attachImage`), as marks — a name and a size, drawn one row each in
  // the chat; the bytes are in the host's store (src/assistant/tool-images.ts).
  images?: ImageMark[];
}

export interface AgentResult {
  content: string;
  process: string;
  toolRuns: ToolRun[];
  // Every message this turn ADDED to the conversation, in API shape: the
  // assistant messages carrying `tool_calls`, each tool result, and the final
  // assistant answer. The caller appends it to its API-side history so the next
  // turn replays what really happened (see `apiHistory`).
  transcript: ChatMessage[];
  // The loop ran out of rounds — `maxRounds` of them, every one carrying tool calls,
  // and no round that was an answer. The number is how many it took, so the chat can
  // say it where the answer would have been: a turn that ends with nothing said is
  // otherwise only visible as a wall of grey tool lines with no answer under it.
  roundLimit?: number;
  // With `roundLimit`: the last step taken — the last round's calls, `name {args}`,
  // cut — so the chat can say where the turn stopped; `limitBy: 'tokens'` when it was
  // the token budget (`maxTurnTokens`) that ended it rather than the rounds, and
  // `turnTokens`, what the turn spent as that budget counts it.
  lastStep?: string;
  limitBy?: 'tokens';
  turnTokens?: number;
  // With `roundLimit` and no `limitBy`: which config key held the round cap that stopped
  // the turn (`maxRoundsKey` of this call), so the words name the key that bounded it.
  limitKey?: RoundLimitKey;
  // The same tool call was sent round after round (./tool-repeat.ts) and the host ended
  // the turn there: the tool's name and how many identical rounds it took. The closing
  // line is the turn's `content`.
  repeated?: { name: string; count: number };
  // A stream degenerated into a repeat (or the thinking ran past its length cap) and the
  // round stopped itself: the text before that is the kept head, and this says what was
  // cut. `channel` is the stream that tripped — `answer` or `reasoning`. `dropped` is
  // how much of the streamed text was dropped (never kept in the answer, the thinking or
  // the model's history) and `tail` is its first 2 000 characters — the text as it was
  // kept, already secret-redacted (./secrets.ts) — for the caller to record, never to
  // re-send. On a thinking run assembled from many deltas both count the run's head
  // units the caller already saw: at most `LOOP_MIN_RUN` − 1 of them go out before the
  // run reaches the trip length, and the cut does not take them back. A length-cap trip
  // is named like a run of its own: `unit` is `'(length cap)'` and `at` is the guard's
  // cap — the model's `maxThinkingChars`, `REASONING_MAX_CHARS` when unset. A record with
  // no `channel` reads as `answer`.
  looped?: { channel: 'answer' | 'reasoning'; dropped: number; tail: string; unit?: string; at?: number };
  // How far the thinking RAN this turn: the stream's chars (secret-redacted as every
  // count here), before the guard's slice. A count, never a kept slice's length
  // (`reasoningChars` on the turn's `end` row reads it).
  reasoningChars?: number;
  // What the provider reported for the LAST round, when it reports usage at all.
  usage?: TokenUsage;
}

// What a turn that THREW had done by then: `agentChat` hangs the transcript so far on
// the error it rethrows — the same error object, so its `name` (`'AbortError'` for Esc)
// still says what happened. A turn stopped or failed after a tool call ran still made
// that call (a write may have landed), and the model must be told; `apiHistory` drops
// the half of a pair a round left unfinished. Empty for an error that carries none.
export function transcriptSoFar(e: unknown): ChatMessage[] {
  const t = (e as { transcript?: unknown } | null)?.transcript;
  return Array.isArray(t) ? (t as ChatMessage[]) : [];
}

// Injectable tool-run logger (see the logToolRun reconciliation comment below).
export type ToolLogger = (entry: ToolRunEntry) => void;

export interface AgentOpts {
  onTool?: (name: string, args: string) => void;
  toolCtx?: ToolCtx;
  // What bounds the turn (./rounds.ts): at most `maxRounds` requests (0 — no cap) and
  // `maxTurnTokens` tokens spent across them (0 — no budget). `maxRoundsKey` says which
  // config key that count came from (`ai.taskRounds` for a background task, `ai.maxRounds`
  // for every other turn); the result carries it as `limitKey`.
  maxRounds?: number;
  maxRoundsKey?: RoundLimitKey;
  maxTurnTokens?: number;
  // How far one round's thinking may run before the run guard cuts it, in characters
  // (`ai.models.<id>.maxThinkingChars` through `thinkingCapFor`, ./llm-endpoint.ts);
  // absent, `REASONING_MAX_CHARS`.
  maxThinkingChars?: number;
  onProcess?: (chunk: string) => void;
  extraTools?: ToolDef[];
  logTools?: boolean;
  logToolsPath?: string | null;
  logToolRun?: ToolLogger;
  baseUrl?: string;
  model?: string;
  token?: string;
  onLive?: (delta: string) => void;
  // The round's text where it stands: `tripped` names a round the THINKING guard cut
  // (./reasoning-cap.ts) — what a store's cut note may say without a guess.
  onLiveCommit?: (content: string, isFinal: boolean, tripped?: boolean) => void;
  // The claim seat's say on a round that ends the turn without a tool call (the answer
  // round): `null` — the draft stands exactly as written; `{ answer }` — THIS text is
  // the answer; `{ bounce }` — the round is not the answer at all and the bounce goes
  // to the model as the person's voice for another round. Absent: every draft stands as
  // written.
  claimReview?: (draft: string) => Promise<{ answer: string } | { bounce: string } | null>;
  onReasoning?: (chunk: string) => void;
  // `info.input` names the tool whose earlier result the call takes as its input (a
  // def's `resultInput`, run_command's `stdinFrom`), `info.inputId` that call's id — the
  // y/n says where it comes from. `info.hostShell` is true when the call is the host's
  // own shell tool (by the def's identity, `isHostShellTool`), never a plugin's tool of
  // the same name — what the auto mode's `shell.autoRun` may answer. `info.id` is the
  // call's own id, as `onToolStart` and `onToolRun` carry it. A caller that cannot ask
  // the person leaves it out, and then every write is declined unasked.
  confirmWrite?: (name: string, args: string, info?: { input?: string; inputId?: string; hostShell?: boolean; id?: string }) => boolean | Promise<boolean>;
  // What a write the caller declined tells the model, when it is not the person's own no: a
  // run that never asks says so, and why (a background task started read-only).
  declinedText?: string;
  // Fired as a call that will run (or wait on a y/n) begins — after its arguments are
  // checked, before the y/n: `confirm` says whether it waits on one. A call refused
  // before that (arguments that do not parse or do not fit, a write with no
  // `confirmWrite` to ask) has only its `onToolRun`.
  onToolStart?: (call: { id?: string; name: string; args: Record<string, unknown>; confirm: boolean }) => void;
  // What the host's own run_command printed, as it arrives and whole — the result the
  // model gets is its capped tail. Only that tool is handed `ctx.reportOutput`, and a
  // chunk is always this call's: the caller keeps it (the chat's journal).
  onToolOutput?: (call: { id?: string; name: string }, chunk: string) => void;
  // Fired as each tool call ends (declined ones too), so the chat can show what a
  // write changed while the turn goes on.
  onToolRun?: (run: ToolRun) => void;
  chatRound?: (messages: ChatMessage[], opts: Record<string, unknown>) => Promise<ChatRoundResult>;
  // Diagnostic hook, fired once per round with what the model actually emitted in
  // THAT round — finish_reason + the count of tool_calls it streamed. Lets a caller
  // (the chat's log) distinguish "the model narrated a status change without
  // calling the tool" from "the model DID emit tool_calls but our loop dropped
  // them": a round with `finishReason === 'tool_calls'` must have toolCalls > 0; if
  // it is 0, the streaming accumulation failed (a real bug). Optional — background
  // tasks simply omit it.
  // `usage` is what the provider said THIS round cost, when it reports usage at all.
  // A turn is several rounds and is billed for each of them, so a caller that wants to
  // say what the turn costs adds these up; the LAST round's figure is a different
  // number — the size of the next request, which is what the context meter reads.
  onRound?: (info: { index: number; finishReason: string; toolCalls: number; contentLen: number; usage?: TokenUsage }) => void;
  // This round carries tool calls — fired the moment the first fragment of one
  // arrives, so a caller drawing the round's text as it streams learns what that text
  // is while it is still being written rather than after the round has ended.
  onRoundKind?: (kind: 'tools') => void;
  // A line for the person about the turn itself, drawn dim in the conversation — a
  // tool call the model wrote as text, said when it is asked again; `markup` is the
  // round's text as it came, the evidence (for the session's journal, never the screen).
  onNote?: (text: string, detail?: { markup?: string }) => void;
  // Called before EVERY request of the turn — the first, and each after a round's tool
  // results are all in, so a call is never parted from its result. `transcript` is the
  // turn so far (the question is the last of the messages handed in, not in it);
  // `measured` is the size of the coming request when the provider reported the last
  // round's usage (its prompt and answer, plus what joined after it, as an estimate),
  // and undefined before the first round. Returning `messages` replaces everything
  // sent from here on — what the chat's automatic compaction does — and the turn's
  // transcript then starts after them. `append` adds messages after the round's
  // results — the person's words queued while the turn ran — and they join the
  // transcript like the rest of the turn.
  beforeRequest?: (info: { round: number; transcript: ChatMessage[]; measured?: number }) => Promise<{ messages?: ChatMessage[]; append?: ChatMessage[] } | void>;
  // Tools on demand (src/assistant/tool-loading.ts). 'all' — every tool in full on
  // every request, the default here, so a caller that does not say keeps what it had;
  // the chat, a background task and the one-shot CLI pass `ai.toolLoading`.
  // `toolSet` is the conversation's loaded set; without one a turn starts empty.
  toolLoading?: ToolLoading;
  toolSet?: ToolSet;
  // The cap on one tool result before it joins the model's history
  // (src/assistant/tool-result-cap.ts), from `ai.toolResultMaxChars` — the default
  // here so a caller that says nothing still caps. A tool's own `maxResultChars`
  // overrides it per call, clamped to the hard ceiling.
  toolResultMaxChars?: number;
  // Whether the model is steered to emit several tool calls per round (the
  // `parallel_tool_calls` wire field, src/assistant/agent.ts body assembly):
  // undefined sends nothing and the provider's own default holds, from
  // `ai.parallelToolCalls`.
  parallelToolCalls?: boolean;
  // Whether a round's independent read-only calls may run concurrently
  // (src/assistant/agent.ts tool-call loop), from `ai.parallelRuns` — on unless the
  // person set false; writes and the host's own shell tools never join a batch.
  parallelRuns?: boolean;
  // The limits a tool's returned images are held to (src/assistant/tool-images.ts),
  // from `ai.images` — the attachment limits: per image `maxBytes`, per result
  // `maxPerMessage`, and none at all with `enabled` false. A caller that says nothing
  // gets the defaults.
  imageLimits?: ImageLimits;
  // Whether the model this turn runs takes images — the catalogue entry's `input`
  // (`modelTakesImages`, src/assistant/images.ts) at the conversation's effective
  // model, the resolution the wire's own gate uses. `false` holds a tool's returned
  // images to the name line in the result's text; `ai.images.enabled` false stays the
  // first refusal. A caller that says nothing allows images.
  modelImages?: boolean;
  // Every change to a view a call opened (`ctx.liveView`): its first state, each
  // update, and its final phase once the call ends. Display only — the chat draws it.
  onToolLive?: (rec: ViewRecord) => void;
  // The clock a view's start is read from; tests fix it.
  now?: () => number;
  // Text sent AFTER the conversation in EVERY round, read just before the round goes
  // out — what the person's screens show now (src/assistant/screen-context.ts). It is
  // the request's tail, behind everything a provider caches, so a change to it costs
  // itself alone. It goes into the request only: never into the transcript, so never
  // into the caller's history. '' (or a throw) adds nothing.
  requestTail?: () => string;
  // The system prompt as it is NOW, read before every round and laid over the round's
  // copy of the messages — the leading system message replaced, or put first when
  // there is none; '' (or a throw) leaves the messages as they are. The chat passes
  // it so a tool that changes what the system prompt says (the `cd` tool, and with it
  // the project's instructions) is seen by the next round of the same turn. A round
  // whose text did not change sends the message it had, so the cached prefix holds.
  systemPrompt?: () => string | null;
  // Tools this run is not offered: left out of every request, of tools on demand's
  // index and of what `tools_load` can load, and a call the model makes to one anyway is
  // answered as a tool that does not exist — it never runs. A caller that cannot deliver
  // what a tool promises withholds it (the one-shot prompt: no chat for a background
  // result to land in, no screen for a reminder's banner).
  withholdTools?: readonly string[];
  // Tool groups this run may use besides the core group (`core` itself is always kept).
  // Judged each time the registry is read, so a group that joins mid-run is excluded
  // unless named; what it bars is withheld as `withholdTools` withholds.
  allowGroups?: readonly string[];
  // The exact names this run may use, as the model sees them (bare or `plugin:name`).
  // When present, every other tool is withheld — `core` gets no exemption, and
  // `allowGroups` is not applied. A call to a name outside the list answers as an
  // unknown tool.
  allowTools?: readonly string[];
  // Any remaining OpenAI-ish options (tools, signal, …) — spread into the round.
  [key: string]: unknown;
}

// What `ctx.liveView(kind, data)` hands the tool back: `update` replaces the data
// (the chat redraws a few times a second, never faster than the round it runs in);
// `discard` removes the block once the call ends, as if it had never opened one. An
// update after the call has returned, or on a discarded view, is silently ignored —
// the tool's own clock does not stop at the same moment the call does.
export interface LiveView { update(data: unknown): void; discard(): void }

// ─── API-side history ─────────────────────────────────────────────────────────
// What a caller sends back on the next turn. The chat UI's own message list is a
// DISPLAY list — the turn's parts in order, the round being written, the answer —
// and must never be the model's history: replaying only the final text of each turn
// shows the model a transcript in which state changed with no tool call and no
// tool result, and it imitates exactly that (narrates the change, guesses at
// state). No system-prompt directive outweighs examples sitting in the history.
//
// So: keep only API fields, speak a background result to the model as the user,
// drop system messages (the caller prepends a fresh one), and never leave half of
// a call/result pair — providers reject an orphaned `tool` message and a
// `tool_calls` message with a missing result, and one bad pair poisons every
// later request.
export function apiHistory(messages: ChatMessage[]): ChatMessage[] {
  const clean: ChatMessage[] = [];
  for (const m of messages) {
    // 'note' is the host speaking to the person (/memory, what /clear kept), 'view'
    // is a block a tool asked the host to draw (a command's output) and 'ask' is a
    // question the person answered: display only, all three. The model already has the
    // tool's own result — a second copy of it in the conversation would cost the
    // context twice.
    if (m.role === 'system' || m.role === 'note' || m.role === 'view' || m.role === 'ask') continue;
    // A background result and a `!command` the person ran reach the model as the user's.
    const out: ChatMessage = { role: m.role === 'bg' || m.role === 'shell' ? 'user' : m.role, content: m.content ?? null };
    // The images the person attached stay with their message for the rest of the
    // conversation — as refs; `send` turns them into parts on the way out. So do the
    // images a tool returned beside its result, on the tool message (a recalled image
    // among them — its id is stubbed already, so it goes as its stub from the next
    // turn on, src/assistant/recall.ts).
    if ((m.role === 'user' || m.role === 'tool') && Array.isArray(m.images) && m.images.length) out.images = m.images;
    // A call from an older session (or hand-edited) may carry arguments that never
    // parse — the same 400 a malformed call at the wire produces, forever,
    // since this is the history sent on every later request. Repaired here too, so an
    // old session recovers on its next request; never mutates `m` itself.
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
      out.tool_calls = (m.tool_calls as Array<{ function?: { arguments?: unknown } }>).map((c) =>
        parsesAsJson(c?.function?.arguments) ? c : { ...c, function: { ...c.function, arguments: '{}' } },
      );
    }
    if (typeof m.tool_call_id === 'string') out.tool_call_id = m.tool_call_id;
    clean.push(out);
  }
  const answered = new Set(clean.filter((m) => m.role === 'tool').map((m) => m.tool_call_id as string));
  const asked = new Set<string>();
  const kept: ChatMessage[] = [];
  for (const m of clean) {
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      const ids = (m.tool_calls as { id?: string }[]).map((c) => String(c.id));
      if (!ids.every((id) => answered.has(id))) continue; // a call whose result never arrived
      ids.forEach((id) => asked.add(id));
    } else if (m.role === 'tool' && !asked.has(String(m.tool_call_id))) {
      continue; // a result whose call is gone
    }
    kept.push(m);
  }
  return kept;
}

// ─── AI preconditions & headers ───────────────────────────────────────────────
function requireAiOpts({ baseUrl, model, token, tokenEnv }: { baseUrl?: string; model?: string; token?: string; tokenEnv?: string }): void {
  if (!token) throw new Error(`${tokenEnv || 'LLM_TOKEN'} is not set — add it to .env`);
  if (!baseUrl) throw new Error('config ai.baseUrl is not set');
  if (!model) throw new Error('config ai.model is not set');
}

const LLM_HEADERS = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
});

// Clips a long tool result so it does not bloat the context.
function clip(s: unknown, n = 6000): string {
  if (s == null) return '';
  const str = typeof s === 'string' ? s : JSON.stringify(s, null, 1);
  return str.length > n ? `${str.slice(0, n)}\n… (truncated)` : str;
}

// One round `POST {baseUrl}/chat/completions`. SSE chunks: `choices[0].delta.content`
// — incremental text (calls onDelta); the model's "thinking" stream (calls
// onReasoning, not shown in the reply) — under `delta.reasoning_content`, the name
// vLLM and SGLang use, or `delta.reasoning`, the name DeepSeek, OpenRouter and other
// OpenAI-compatible servers use; the two never travel together, so either is read;
// `choices[0].delta.tool_calls[i]` — function fragments (id/name/arguments split
// across chunks, accumulated by index); `finish_reason: 'tool_calls'` returns the
// accumulated list.
// Base URLs that refused `stream_options` — not asked again in this process.
const noUsage = new Set<string>();

// A message as the OpenAI wire takes it: the Anthropic round's kept blocks are not an
// API field, and a strict server refuses a field it does not know.
function openAiShaped(m: ChatMessage): ChatMessage {
  if (!(ANTHROPIC_CONTENT in m)) return m;
  const { [ANTHROPIC_CONTENT]: _kept, ...rest } = m;
  return rest as ChatMessage;
}

// The text of the user message that carries a tool's images on the OpenAI wire, after
// the run of tool results: which tool returned how many, and that it is not the person
// speaking — the model reads a user message as the person's unless told.
export const RETURNED_IMAGES_NOTE = (by: ReadonlyArray<{ tool: string; count: number }>): string =>
  `[${by.map(({ tool, count }) => `${count === 1 ? 'image' : `${count} images`} returned by ${tool}`).join('; ')} — from the app, not a message from the person]`;

// A round's messages on the OpenAI wire. A tool result carrying images — its content
// is parts (src/assistant/tool-images.ts) — goes as its text in the `tool` message,
// and the images follow in ONE user message after the run of tool results it belongs
// to (`RETURNED_IMAGES_NOTE`, then the image parts): a tool message cannot hold an
// image on this wire, and a user message between two results would break their run.
// The round's tail (`REQUEST_TAIL`) joins the end of the person's last message as a
// paragraph of its own — or a text part, when that message has parts (images, or the
// tool's images above) — rather than making a second user message in a row; after
// tool results it stands as a user message of its own. Either way it is the END of
// the request, past the prefix the provider's automatic cache matches.
export function openAiMessages(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  // Which tool a result answers, by call id — the assistant message before names it.
  const toolOf = new Map<string, string>();
  let pending: { tool: string; parts: ContentPart[] }[] = [];
  const flush = () => {
    if (!pending.length) return;
    const by: { tool: string; count: number }[] = [];
    for (const p of pending) {
      const last = by.at(-1);
      if (last?.tool === p.tool) last.count += p.parts.length; else by.push({ tool: p.tool, count: p.parts.length });
    }
    out.push({ role: 'user', content: [{ type: 'text', text: RETURNED_IMAGES_NOTE(by) }, ...pending.flatMap((p) => p.parts)] });
    pending = [];
  };
  for (const raw of messages) {
    const m = openAiShaped(raw);
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls as Array<{ id?: unknown; function?: { name?: unknown } }>) if (c?.id != null) toolOf.set(String(c.id), String(c.function?.name ?? 'tool'));
    }
    if (m.role !== 'tool') flush();
    if (m.role === 'tool' && Array.isArray(m.content)) {
      const images = m.content.filter((p) => p.type === 'image_url');
      if (images.length) pending.push({ tool: toolOf.get(String(m.tool_call_id)) ?? 'tool', parts: images });
      out.push({ ...m, content: contentText(m.content.filter((p) => p.type === 'text')) });
      continue;
    }
    out.push(m);
  }
  flush();
  const tail = out.at(-1);
  if (!tail?.[REQUEST_TAIL]) return out;
  const text = typeof tail.content === 'string' ? tail.content : '';
  out.pop();
  if (!text) return out;
  const prev = out.at(-1);
  if (prev?.role === 'user' && typeof prev.content === 'string') out[out.length - 1] = { ...prev, content: prev.content ? `${prev.content}\n\n${text}` : text };
  else if (prev?.role === 'user' && Array.isArray(prev.content)) out[out.length - 1] = { ...prev, content: [...prev.content, { type: 'text', text }] };
  else out.push({ role: 'user', content: text });
  return out;
}

// Which round the provider takes — the one place the chat loop asks. A caller's own
// `chatRound` (a test's stub) wins over both.
function roundFor(opts: Record<string, unknown>): NonNullable<AgentOpts['chatRound']> {
  if (typeof opts.chatRound === 'function') return opts.chatRound as NonNullable<AgentOpts['chatRound']>;
  if (opts.provider === 'anthropic') {
    return (messages, o) => {
      requireAiOpts(o as { baseUrl?: string; model?: string; token?: string; tokenEnv?: string });
      return anthropicChatRound(messages, o as Parameters<typeof anthropicChatRound>[1]);
    };
  }
  return realChatRound as NonNullable<AgentOpts['chatRound']>;
}

// The ceiling one request carries, as `./wire-fields.ts`' states say it: the resolved
// value (`ask`), the smaller named fallback (`fallback`, `min(CEILING_FALLBACK, asked)`
// so a ceiling that shrank below it is kept), or nothing — under the field name the
// provider takes it as.
function ceilingFieldOf(fields: WireFields, asked: number | undefined): Record<string, number> {
  if (fields.ceiling === 'none' || typeof asked !== 'number') return {};
  const value = fields.ceiling === 'fallback' ? Math.min(CEILING_FALLBACK, asked) : asked;
  return { [fields.ceilingField === 'max_completion_tokens' ? 'max_completion_tokens' : 'max_tokens']: value };
}

// The thinking field one request carries, as `./thinking.ts` resolved it: one declared
// field (`reasoning_effort`, or `chat_template_kwargs.enable_thinking`), never both, and
// nothing at all when no shape was declared. The `thinking` options key is shared with
// the Anthropic wire's own budget (`./llm-endpoint.ts` `ThinkingConfig`): a value
// without a declared shape is not this resolution and sends nothing — a field the config
// never declared is never guessed.
function thinkingFieldOf(t: unknown): Record<string, unknown> {
  const shape = (t as { shape?: unknown } | null | undefined)?.shape;
  return shape === 'effort' || shape === 'toggle' ? thinkingBody(t as Thinking) : {};
}

// The OpenAI-compatible round, repeated while it fails for a reason that passes and has
// given nothing to its callbacks (./llm-retry.ts).
type RoundOpts = {
  baseUrl?: string;
  model?: string;
  token?: string;
  tokenEnv?: string;
  maxTokens?: number;
  // The thinking run guard's length cap this round is cut at (`thinkingCapFor`,
  // ./llm-endpoint.ts); absent, the host's default (`REASONING_MAX_CHARS`).
  maxThinkingChars?: number;
  // The thinking effort this request asks for (`./thinking.ts`), with the shape the
  // model declared; `undefined` sends no thinking field at all.
  thinking?: Thinking;
  tools?: ToolDef[];
  // Whether the model is steered to emit several tool calls per round
  // (`parallel_tool_calls`, the body assembly in `openAiRound`): `undefined` sends
  // nothing and the provider's own default holds; the field rides only while the
  // request carries tools. The Anthropic wire takes no part in it.
  parallelToolCalls?: boolean;
  onDelta?: (d: string) => void;
  onReasoning?: (d: string) => void;
  onToolCalls?: () => void;
  // A line for the person about the request itself (AgentOpts.onNote): a field a
  // provider refused is adjusted and remembered, and the adjustment is never silent.
  onNote?: (text: string) => void;
  signal?: AbortSignal;
} & RetryOpts;

export function realChatRound(messages: ChatMessage[], o: RoundOpts): Promise<ChatRoundResult> {
  return withRetry(o, (callbacks) => openAiRound(messages, { ...o, ...callbacks }));
}

export type RawOpenAiUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number; created_cache_tokens?: number } | null;
} | null | undefined;

// The provider's usage as `TokenUsage`. A provider that caches reports the prompt share
// it read from the cache in `prompt_tokens_details.cached_tokens` and the share it wrote
// to it in `prompt_tokens_details.created_cache_tokens`; either is kept only when it was
// really there — never defaulted to 0, since a provider that never caches is different
// from one that cached nothing this round.
export function openaiUsageOf(u: RawOpenAiUsage): TokenUsage | undefined {
  if (!u || typeof u.prompt_tokens !== 'number') return undefined;
  const cached = u.prompt_tokens_details?.cached_tokens;
  const written = u.prompt_tokens_details?.created_cache_tokens;
  return {
    promptTokens: u.prompt_tokens,
    completionTokens: Number(u.completion_tokens ?? 0),
    ...(typeof cached === 'number' ? { cachedTokens: cached } : {}),
    ...(typeof written === 'number' ? { cacheWriteTokens: written } : {}),
  };
}

async function openAiRound(
  messages: ChatMessage[],
  {
    baseUrl,
    model,
    token,
    tools,
    parallelToolCalls,
    maxTokens,
    thinking,
    onDelta = () => {},
    onReasoning = () => {},
    onToolCalls = () => {},
    onNote,
    signal,
    tokenEnv,
    silence,
  }: RoundOpts,
): Promise<ChatRoundResult> {
  requireAiOpts({ baseUrl, model, token, tokenEnv });
  // A streamed response carries token usage only when asked (`stream_options`), and the
  // answer's ceiling goes as `max_tokens` — or as `max_completion_tokens` for a
  // provider that names it as the fix. Most OpenAI-compatible servers know both; one
  // that does not answers 400 NAMING the field, and the refusal is read for what it
  // says (`./wire-fields.ts`): a name to use instead, a value too large, or a plain
  // unknown field. The sequence is bounded (`sendWithRefusals`): a server that refuses
  // past its three requests fails the request. Every refusal is remembered and said on
  // the note line, so the adjustment is never a silent one.
  const post = (fields: WireFields) => {
    const url = `${baseUrl}/chat/completions`;
    const init: RequestInit = {
      method: 'POST',
      signal,
      headers: LLM_HEADERS(token as string),
      body: JSON.stringify({ model, messages: openAiMessages(messages), stream: true, ...thinkingFieldOf(thinking), ...ceilingFieldOf(fields, maxTokens), ...(fields.usage ? { stream_options: { include_usage: true } } : {}), ...(tools?.length ? { tools } : {}), ...(parallelToolCalls !== undefined && tools?.length ? { parallel_tool_calls: parallelToolCalls } : {}) }),
    };
    return reach((s) => fetch(url, { ...init, signal: s }), signal, silence);
  };
  const mem = ceilingMemory('openai', baseUrl, model);
  const start: WireFields = {
    usage: !noUsage.has(String(baseUrl)),
    ceiling: typeof maxTokens !== 'number' || mem.value === 'none' ? 'none' : mem.value === 'fallback' ? 'fallback' : 'ask',
    ...(mem.field ? { ceilingField: mem.field } : {}),
  };
  const { res, body } = await sendWithRefusals(start, post, (fields, failed, text) =>
    retryFields(fields, failed, text, {
      ceiling: OPENAI_CEILING_STEPS,
      remember: (refused, add) => {
        if (refused === 'usage') {
          noUsage.add(String(baseUrl));
          onNote?.(`[llm] ${model ?? baseUrl ?? 'the provider'} refused stream_options — the provider is asked without it from now on`);
        } else rememberCeilingRefusal('openai', baseUrl, model, add, onNote);
      },
    }),
  );
  if (!res.ok) throw failedRequest(res, body, { model });
  const reader = res.body?.getReader();
  if (!reader) throw new Error('LLM: no response body');
  const decoder = new TextDecoder();
  let buf = '';
  let content = '';
  let reasoning = '';
  let finishReason = '';
  const toolCalls = new Map<number, { id: string; name: string; arguments: string }>();
  let usage: TokenUsage | undefined;
  let done = false;
  // What the silence ceiling reads: the first byte of the body has arrived (`firstBytes`
  // before it, `betweenBytes` after).
  let seenBytes = false;
  while (!done) {
    const { value, done: readDone } = await readChunk(reader, signal, { silence, seenBytes });
    if (readDone) break;
    if (value?.byteLength) seenBytes = true;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') {
        done = true;
        break;
      }
      let obj: {
        choices?: Array<{ finish_reason?: string; delta?: Record<string, unknown> }>;
        usage?: RawOpenAiUsage;
      } | undefined;
      try {
        obj = JSON.parse(data);
      } catch {
        continue;
      }
      // Usage arrives in a chunk of its own, usually the last, with no choices.
      const reported = openaiUsageOf(obj?.usage);
      if (reported) usage = reported;
      const ch = obj?.choices?.[0];
      if (ch?.finish_reason) finishReason = ch.finish_reason;
      const delta = ch?.delta as {
        reasoning_content?: string;
        reasoning?: string;
        content?: string;
        tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }>;
      };
      // The thinking stream, under whichever name the server puts it (see the round's
      // comment above). A server that sends both in one chunk would otherwise have
      // its thought said twice, so one is taken.
      const thought = delta?.reasoning_content ?? delta?.reasoning;
      if (thought) {
        reasoning += thought;
        onReasoning(thought);
      }
      if (delta?.content) {
        content += delta.content;
        onDelta(delta.content);
      }
      // A round says it carries tool calls the moment its first fragment arrives —
      // long before the round ends. The chat needs it that early: until it knows,
      // the text streaming beside these
      // fragments is drawn as the answer, and a model that ignores the `Next:` shape
      // would otherwise have its paragraph reclassified after the person read it.
      if ((delta?.tool_calls ?? []).length && !toolCalls.size) onToolCalls();
      for (const tc of delta?.tool_calls ?? []) {
        const slot = toolCalls.get(tc.index) ?? { id: '', name: '', arguments: '' };
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.name = tc.function.name;
        if (tc.function?.arguments) slot.arguments += tc.function.arguments;
        toolCalls.set(tc.index, slot);
      }
    }
  }
  return {
    content,
    reasoning,
    finishReason,
    toolCalls: [...toolCalls.values()].map((c) => ({ id: c.id, name: c.name, arguments: c.arguments })),
    ...(usage ? { usage } : {}),
  };
}

// A call's arguments must parse to a JSON object to run. A stream that ends mid-
// argument (`{"path": "…", "ref": "f`) or a model that emits something that isn't an
// object at all (an array, a bare string, null) must not run silently as `{}` — the
// tool never asked for that, and `{}` hides the failure from the model instead of
// telling it what happened. Empty string keeps its old meaning, "no
// arguments": some providers send '' for a tool with no parameters.
function parseCallArgs(raw: string): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  if (raw === '' || raw == null) return { ok: true, args: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(raw));
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const kind = Array.isArray(parsed) ? 'an array' : parsed === null ? 'null' : typeof parsed;
    return { ok: false, error: `expected a JSON object, got ${kind}` };
  }
  return { ok: true, args: parsed as Record<string, unknown> };
}

// Whether a stored `function.arguments` string is one apiHistory can leave as it is:
// a string that itself parses as JSON, of whatever shape (unlike parseCallArgs above,
// this does not require an object — apiHistory only has to keep the provider from
// answering "arguments must be valid JSON", not decide whether a tool could run).
function parsesAsJson(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  try {
    JSON.parse(v);
    return true;
  } catch {
    return false;
  }
}

// The model-facing tool result. The raw detail (success output, or an error message
// the catch block already prefixed "Error: ") is tagged with an unambiguous status so
// the model decides from a clear OK / ERROR / DECLINED, not by sniffing the prose —
// it can't read a failure as a success. The UI/log keep the raw `detail` + `outcome`
// separately, so this only shapes what the MODEL sees.
function modelToolResult(outcome: string, detail: unknown): string {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  if (outcome === 'declined') return `DECLINED: ${d}`;
  if (outcome === 'error') return `ERROR: ${d.replace(/^Error:\s*/i, '')}`;
  return `OK: ${d}`;
}

// The tools that never join a round's concurrent batch (`ai.parallelRuns`): `tools_load`
// (the loop's own — it changes what the next round sends) and the bookkeeping pair
// `todo`/`set_outcome` (the plan reminder reads what ran around them). The host's own
// shell tools are kept out by identity (`isHostShellTool` — one shared cwd), a plugin's
// opt-out by its def's `serial: true`.
const NEVER_BATCH = new Set(['tools_load', 'todo', 'set_outcome']);

// ─── The tools a request may carry ────────────────────────────────────────────
// One entry per name, with the group it comes from. A plugin's aiTools reach
// `agentChat` TWICE: they are in the registry (the synthetic `<plugin>:aiTools` group)
// and the chat passes them again as `extraTools` for their `run`. Concatenating both
// for the provider would send it a duplicate name, and a provider answers that with
// 400 before the model runs — so with a real plugin enabled, every message would
// fail. The extra wins, as in `agentChat`'s `toolByName`. `write`/`run`/`maxResultChars` never
// go on the wire.
export function toolCatalog(extraTools: ToolDef[] = []): CatalogEntry[] {
  const sent = new Map<string, ToolDef>();
  for (const t of chatTools()) sent.set(t.function.name, t);
  for (const { write: _w, run: _r, maxResultChars: _m, returnsImages: _i, resultInput: _in, serial: _s, ...rest } of extraTools) sent.set(rest.function.name, rest);
  const groupOf = chatToolGroupOf();
  return [...sent.values()].map((def) => ({ name: def.function.name, group: groupOf.get(def.function.name) ?? 'other', def }));
}

// What the NEXT request will carry — for the context meter, which must measure what
// is sent, not everything that could be.
export function requestTools(extraTools: ToolDef[], mode: ToolLoading = 'all', set: ToolSet = createToolSet()): ToolDef[] {
  return toolsToSend(toolCatalog(extraTools), mode, set, chatGroupDescriptions());
}

// ─── Agent loop ───────────────────────────────────────────────────────────────
// Agentoid loop: content streams, tool_calls run through execChatTool, the result
// is pushed back as `role: tool`, and the loop runs until a final text round (or
// `maxRounds`, to guard against an infinite loop). `onTool(name, args)` reports the
// call to the host (for a status line). `toolCtx` is the runtime context the
// plugin/tool consumer hands through (the plan, the memory file, host services).
//
// Note on chat content: a "chatty" model's narration of its moves ("Let's try…")
// arrives in a round's `content` that ALSO carries tool_calls — before, that landed
// in the reply (full += r.content). Now it is folded into `process` (onProcess),
// and only the final no-tool_calls round is the answer (content → onDelta/onLive).
// Returns { content, process, toolRuns }.
// The messages a round sends: the history as it is, with `tail` read NOW and added
// after it as a user message flagged `REQUEST_TAIL` — which each wire places behind its
// cache (`openAiMessages`, `anthropicRequest`). A copy — the history never holds it.
function withRequestTail(messages: ChatMessage[], tail: (() => string) | undefined): ChatMessage[] {
  if (!tail) return messages;
  let text = '';
  try { text = String(tail() ?? ''); } catch { text = ''; }
  if (!text) return messages;
  return [...messages, { role: 'user', content: text, [REQUEST_TAIL]: true }];
}

// The round's messages with the system prompt as it is now (`AgentOpts.systemPrompt`).
// A copy — the history never holds it.
// The system prompt goes out without a known secret (./secrets.ts): project
// instructions and the memory index are text anyone may have written a token into. A
// prompt with none is sent as the same message, so the cached prefix holds.
function withSystemPrompt(messages: ChatMessage[], system: (() => string | null) | undefined): ChatMessage[] {
  let text = '';
  if (system) { try { text = String(system() ?? ''); } catch { text = ''; } }
  const first = messages[0];
  if (!text) {
    if (first?.role !== 'system' || typeof first.content !== 'string') return messages;
    const clean = redactSecrets(first.content);
    return clean === first.content ? messages : [{ ...first, content: clean }, ...messages.slice(1)];
  }
  text = redactSecrets(text);
  if (first?.role === 'system') return first.content === text ? messages : [{ ...first, content: text }, ...messages.slice(1)];
  return [{ role: 'system', content: text }, ...messages];
}

// An image a tool of THIS turn handed the model beside its result — returned as
// `{ text, images }`, or attached through `ctx.attachImage` (the `recall` tool
// bringing an image back). The result keeps the ref (`images`, as a person's message
// does — never the bytes), and the round's copy of it carries the image as content
// PARTS on the tool message itself — the same carrier `wireMessages` (./images.ts)
// gives a message from an earlier turn — which each wire then places its own way:
// image blocks inside the `tool_result` on the Anthropic wire (`toolResultBlock`), a
// user message after the run of tool results on the OpenAI wire (`openAiMessages`).
// `urls` are the turn's own (`data:` URLs resolved when the image was accepted),
// never kept. A ref with no URL of this turn goes as its text alone, and `images`
// never reaches a round.
// A result's data kept beside its content (`RAW_RESULT`, `RAW_OMITTED`,
// ./tool-results.ts) is the host's alone: it is taken off the round's copy here, as
// `apiHistory` leaves it out of a later turn's.
// Whether a result's text ends with the closing tag of a frame the host itself drew:
// `</skill n=…>`, `</parent-answer n=…>`, `</result n=…>` — anything after it would read
// as part of the person's or the host's words.
const FRAME_END = /<\/(?:skill|parent-answer|result) n=[^>\n]*>$/;
const endsWithFrame = (content: unknown): boolean => FRAME_END.test(contentText(content).trimEnd());

function withAttachedImages(messages: ChatMessage[], urls: ReadonlyMap<string, string>): ChatMessage[] {
  // A result whose text is FRAMED ends with its own closing tag, and nothing may follow
  // it: the text inside the tags is content, the tag is the frame (a loaded skill, a
  // parent's answer, a fenced block). A loaded skill's call is known by its assistant
  // message, its name being the host's.
  const framed = new Set<string>();
  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls as Array<{ id?: unknown; function?: { name?: unknown } }>) {
        if (c?.function?.name === SKILL_TOOL && c.id != null) framed.add(String(c.id));
      }
    }
    if (m.role === 'tool' && endsWithFrame(m.content)) framed.add(String(m.tool_call_id));
  }
  return messages.map((whole) => {
    if (whole.role !== 'tool') return whole;
    const { [RAW_RESULT]: _raw, [RAW_OMITTED]: _omitted, [SHED]: _shed, ...m } = whole;
    // The call's id closes what the model reads (`withCallId`, ./tool-results.ts): a
    // tool-call id is what a plan item's `evidence` names, and the id on the message
    // never reaches its text. Added on the way out only — the stored history and the
    // trail hold the result as the tool returned it. A result of an earlier turn comes
    // here already as parts (its images are on the wire), so the note goes on its text
    // part; the note is the same every turn, so a request stays a prefix of the next.
    const note = framed.has(String(m.tool_call_id)) ? '' : callIdNote(m.tool_call_id);
    const content = note
      ? Array.isArray(m.content)
        ? (m.content.some((p) => p?.type === 'text')
          ? m.content.map((p) => (p?.type === 'text' ? { ...p, text: `${p.text}\n${note}` } : p))
          : [...m.content, { type: 'text' as const, text: note }])
        : `${contentText(m.content)}\n${note}`
      : m.content;
    if (!Array.isArray(m.images) || !m.images.length) return (RAW_RESULT in whole || RAW_OMITTED in whole || SHED in whole || content !== m.content ? { ...m, content } : whole) as ChatMessage;
    const { images, ...rest } = m;
    const parts: ContentPart[] = [];
    for (const ref of images) { const url = urls.get(ref.sha256); if (url) parts.push({ type: 'image_url', image_url: { url } }); }
    if (!parts.length) return { ...rest, content };
    return { ...rest, content: [{ type: 'text', text: contentText(content) }, ...parts] };
  });
}

export async function agentChat(
  messages: ChatMessage[],
  {
    onTool = () => {},
    toolCtx = {},
    maxRounds = MAX_ROUNDS_DEFAULT,
    maxRoundsKey = 'maxRounds',
    maxTurnTokens = MAX_TURN_TOKENS_DEFAULT,
    onProcess = () => {},
    extraTools = [],
    logTools = false,
    logToolsPath = null,
    logToolRun: logRun = () => {},
    toolLoading = 'all',
    toolSet = createToolSet(),
    toolResultMaxChars = TOOL_RESULT_MAX_CHARS_DEFAULT,
    parallelToolCalls,
    parallelRuns = true,
    imageLimits: limits = { ...IMAGE_DEFAULTS },
    modelImages = true,
    requestTail,
    systemPrompt,
    withholdTools = [],
    allowGroups,
    allowTools,
    ...opts
  }: AgentOpts = {},
): Promise<AgentResult> {
  // logToolRun reconciliation: the source called a free `logToolRun(file, entry)`
  // with a host-computed file path. The host exposes `createLogService(config)` whose
  // `.logToolRun(entry)` takes no file arg. The host agent therefore accepts an
  // INJECTABLE `logToolRun(entry)` (default no-op) wired by the runtime to the log
  // service; `logTools`/`logToolsPath` are kept for source compatibility but are
  // NOT used for the actual write (no toolsLogFile computed here).
  let current: ChatMessage[] = messages.slice();
  // Where this turn's own messages begin — moved when `beforeRequest` replaces what
  // came before.
  let turnStart = current.length;
  // Writing tools (write flag: true or a predicate (args) => boolean) ask for
  // confirmation via opts.confirmWrite (a y/n pause in chat) before running, and are
  // declined when there is none. In the
  // API we send tools WITHOUT the service fields write/run (a strict server may
  // reject them), but keep the full defs in toolByName for the confirmation check.
  // Plugin ai-tools (aiTools) sit on top of group tools: override by name and carry
  // their own `run(args, ctx)` instead of execChatTool.
  // `toolByName` is built from the UNSTRIPPED defs (`chatToolDefs()`) so a
  // `write`-flagged tool is present and `needsConfirm` fires — the stripped
  // `chatTools()` have no `write`, so confirmation would otherwise never trigger.
  const toolByName = new Map<string, ToolDef>();
  // Wire names. Providers validate a tool name against ^[a-zA-Z0-9_-]{1,128}$ and
  // answer 400 before the model runs, while the host qualifies plugin tools as
  // `plugin:tool`. The translation lives here and nowhere else: what is sent and
  // what the model calls use the wire name, everything inside the host — lookup,
  // confirmation, the trail the person sees — uses the real one.
  const realName = new Map<string, string>();
  // What this run withholds (`AgentOpts.withholdTools`): never in `toolByName`, the
  // catalog or the wire names, so no request, index, `tools_load` or markup check sees it.
  const withheld = new Set(withholdTools);
  const allowed = allowGroups ? new Set(['core', ...allowGroups]) : null;
  const exactTools = allowTools !== undefined ? new Set(allowTools) : null;
  const onWire = (t: ToolDef): ToolDef => {
    const wire = t.function.name.replace(/[^a-zA-Z0-9_-]/g, '__').slice(0, 128);
    realName.set(wire, t.function.name);
    return wire === t.function.name ? t : { ...t, function: { ...t.function, name: wire } };
  };
  // Tools on demand: what is sent is worked out again for EVERY round — a `tools_load`
  // in one round puts the full definitions into the next. The wire names are mapped
  // for every known tool, not only the ones sent: the model may call a tool it saw
  // only in the index, and that call must still resolve to its real name to be told
  // it is not loaded.
  // The registry itself is read again before every round too, when it changed since the
  // last one (`toolRegistryRevision`): a plugin or an MCP server that joins while a turn
  // runs is in the turn's next round, and a round with nothing new sends the list it
  // sent before. A tool that left keeps its def here — its y/n still holds for a call
  // the model makes from an earlier list, which the registry answers with why it is gone.
  let catalog: CatalogEntry[] = [];
  let deferred: ReturnType<typeof deferredTools> = new Map();
  let onDemand = false;
  let groupDescriptions = new Map<string, string>();
  let toolsAt = -1;
  const readTools = () => {
    const at = toolRegistryRevision();
    if (at === toolsAt) return;
    toolsAt = at;
    if (exactTools) {
      const names = [...chatToolDefs().map((t) => t.function.name), ...extraTools.map((t) => t.function.name)];
      for (const n of names) if (!exactTools.has(n)) withheld.add(n);
    } else if (allowed) {
      const groupOf = chatToolGroupOf();
      const names = [...chatToolDefs().map((t) => t.function.name), ...extraTools.map((t) => t.function.name)];
      for (const n of names) if (!allowed.has(groupOf.get(n) ?? 'other')) withheld.add(n);
    }
    for (const t of chatToolDefs()) if (!withheld.has(t.function.name)) toolByName.set(t.function.name, t);
    for (const et of extraTools) if (!withheld.has(et.function.name)) toolByName.set(et.function.name, et);
    catalog = toolCatalog(extraTools).filter((e) => !withheld.has(e.name));
    deferred = deferredTools(catalog);
    onDemand = toolLoading === 'onDemand' && deferred.size > 0;
    groupDescriptions = chatGroupDescriptions();
    for (const e of catalog) onWire(e.def);
  };
  readTools();
  const roundTools = (): ToolDef[] => toolsToSend(catalog, toolLoading, toolSet, groupDescriptions).map(onWire);
  let content = ''; // final answer (last round without tool_calls)
  let process = ''; // narration of moves from rounds WITH tool_calls — folded
  const toolRuns: ToolRun[] = []; // trace of executed tools
  const now = opts.now ?? Date.now;
  // Counts every call of the turn, declined ones included: another call between two
  // commands is what separates them — a view's `callId` says which call it belongs to.
  let seq = 0;
  // The plan reminder goes out at most once per turn (below, after a round's calls).
  let planReminded = false;
  // A view's `callId` is never the provider's own tool-call id, `${tc.id}#${n}`,
  // alone: that id is NOT guaranteed unique across rounds of one turn (a test double
  // restarts at `call_0` every round; some real servers send '' or reuse ids), so two
  // commands whose ids collided would overwrite one another's block. `turnKey` is random
  // per `agentChat` CALL (one per model turn), so `${turnKey}.${callSeq}#${n}` is
  // unique across the whole turn whatever the provider's ids do; `callSeq` alone
  // (this turn's own call counter, unique within it) would already be enough, but
  // keeping the provider's id absent from the key means it can never matter again.
  const turnKey = crypto.randomUUID();
  // The streaming text is watched for a loop (./loop-guard.ts): one guard per call,
  // fed each round's accumulated text, firing once. Its hit ends the turn (below).
  const loopGuard = createLoopGuard();

  const chatRoundFn = roundFor(opts);

  // The LAST round's usage is the one that counts: its prompt is the whole turn so far.
  let usage: TokenUsage | undefined;
  // Did a round come back as an ANSWER? Without one the loop ran out of rounds, and
  // the caller has nothing to show for the turn but the trail.
  let answered = false;
  // What one firing of a guard dropped (the answer's or the thinking's; the first trip
  // of the round stands), for the result's `looped`.
  let looped: { channel: 'answer' | 'reasoning'; dropped: number; tail: string; unit?: string; at?: number } | null = null;
  // The tool-call repeat guard (./tool-repeat.ts): the last round's calls and how many
  // rounds in a row carried that same signature.
  const callRepeat = newRepeatState();
  let repeated: { name: string; count: number } | null = null;
  // Whether the trip this turn records is the THINKING guard's — what a store's cut
  // note may say without a guess (set where the thinking's own record is made, beside
  // its guard).
  let thinkingTripped = false;
  // How far the thinking ran this turn: the raw stream's chars, counted at every delta
  // beside the guard — before any slice, never a kept slice's length.
  let thinkingStreamed = 0;
  let rounds = 0;
  // Where the history stood when the last reported usage was taken: what joined after
  // it (the round's tool results) is not in that figure.
  let usageAt = 0;
  // The last round was an answer holding a tool call written as TEXT
  // (./tool-markup.ts), and the model was asked again: a second one in a row ends the
  // turn rather than asking forever.
  let askedAgain = false;
  // The last round's calls, for a turn that runs out of rounds to say where it stopped.
  let lastStep = '';
  // What the turn has spent as `maxTurnTokens` counts it (./rounds.ts): each reported
  // request's prompt less its cached part, plus its answer.
  let spent = 0;
  // The last reported prompt of this turn: for a provider that reports no cache figure,
  // a request's new tokens are its prompt's growth over this one.
  let lastPrompt = 0;
  let limitBy: 'tokens' | undefined;
  // Set once a round came back `thinkingDropped`: the rest of the turn asks for none.
  let noThinking = false;
  // The images tools of this turn returned or attached to their results, by hash →
  // the `data:` URL the next rounds send them as (`withAttachedImages`). The turn's
  // own: the transcript keeps the refs, never these.
  const attachedUrls = new Map<string, string>();
  // A line for the host's log (`L`) — the chat's ctx carries `pushLog`; a caller
  // without one (a bare ctx) is told nothing.
  // Where an earlier call's result is looked up (src/assistant/tool-results.ts): the
  // turns before this one as the caller keeps them (`toolCtx.toolResultHistory`, the chat's own
  // history — never the stubbed copy `messages` may be), else the messages it was given;
  // then this turn so far. The recall items give the `res:` alias.
  const resultHistory = (): ChatMessage[] => {
    const h = (toolCtx as { toolResultHistory?: unknown }).toolResultHistory;
    let before: ChatMessage[] = current.slice(0, turnStart);
    if (typeof h === 'function') { try { const got = h(); if (Array.isArray(got)) before = got as ChatMessage[]; } catch { /* the caller's trouble: fall back */ } }
    return [...before, ...current.slice(turnStart)];
  };
  // Where a result the heavy window shed is read back from: the conversation's journal,
  // whose `call` line keeps the data whole (src/assistant/tool-results.ts). A caller with
  // no journal answers none.
  const journalRaw = (id: string, name: string): string | null => {
    const f = (toolCtx as { journalRaw?: unknown }).journalRaw;
    if (typeof f !== 'function') return null;
    try { const got = (f as (id: string, name: string) => unknown)(id, name); return typeof got === 'string' ? got : null; } catch { return null; }
  };
  // What a tool's ctx carries: the caller's, less the history handed in for the
  // lookup above (and the journal it reads a shed result back from) and the daemon's
  // loader facts read below — the host's own, not a tool's to read.
  const { toolResultHistory: _history, journalRaw: _journalRaw, daemonSkips: daemonSkipsIn, ...toolCtxForTools } = toolCtx as Record<string, unknown>;
  const recallItems = () => { try { return (toolCtx as { recall?: RecallSource }).recall?.items() ?? []; } catch { return []; } };
  // What the host kept of what the history had and lost (./recall-kept.ts): the kept
  // `res:` record a `stdinFrom` resolves against when a compaction emptied the message.
  const keptItems = () => { try { return (toolCtx as { recall?: RecallSource }).recall?.kept?.() ?? []; } catch { return []; } };
  const say = (line: string) => { const f = (toolCtx as { pushLog?: unknown }).pushLog; if (typeof f === 'function') { try { (f as (l: string) => void)(line); } catch { /* the log's trouble */ } } };
  // The daemon's own loader facts (src/server/screen-broker.ts), carried on the host's
  // own seam (./conversation-turn.ts): the `tools_load` refusal names a skip only where
  // the host is a daemon. An in-process host hands no such facts — its world is the one it
  // booted — and its answers are never decorated.
  const daemonSkips = daemonSkipsIn as DaemonSkips | undefined;
  // The turn's own signal: the round setup below forwards it to each round's own
  // stop, and the round loop reads it before every round after the first.
  const turnSignal = typeof (opts.signal as { addEventListener?: unknown } | null | undefined)?.addEventListener === 'function' ? (opts.signal as AbortSignal) : null;
  try {
    for (let i = 0; maxRounds <= 0 || i < maxRounds; i++) {
      // A turn stopped while an earlier round ran never runs another round: the
      // loop is left here — BEFORE `beforeRequest`, whose boundary work takes up
      // nothing for a request that would be aborted the moment it started — and the
      // abort goes up as the AbortError the aborted request throws, so the turn ends
      // `stopped` with its closing word in the model's history, never at a round
      // limit. The first round runs regardless: its request is itself what hears a
      // stop that came before it.
      if (i > 0 && turnSignal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      if (i > 0 && maxTurnTokens > 0 && spent >= maxTurnTokens) { limitBy = 'tokens'; break; }
      rounds = i + 1;
      readTools();
      if (opts.beforeRequest) {
        const measured = usage ? usage.promptTokens + usage.completionTokens + estimateTokens(JSON.stringify(current.slice(usageAt))) : undefined;
        const replaced = await opts.beforeRequest({ round: i, transcript: current.slice(turnStart), ...(measured !== undefined ? { measured } : {}) });
        if (replaced?.messages) {
          current = replaced.messages.slice();
          turnStart = current.length;
          // The figure was of the history just replaced.
          usage = undefined;
        }
        if (replaced?.append?.length) current.push(...replaced.append);
      }
      let roundContent = '';
      // The thinking this round keeps: the head before whatever stopped it (the same
      // dance as the answer's, on its own channel).
      let roundThink = '';
      const thinkGuard = createLoopGuard();
      // How much of `roundThink` has been forwarded to the caller: each redacted chunk's
      // surviving part goes out in order, bounded as the dance below states.
      let thinkDelivered = 0;
      // Where the thinking is cut once it is known — the run's start or the length cap;
      // a later append (the redacting stream's held tail, flushed in the `finally`) is
      // cut at the same place again, so the kept text never moves.
      let thinkCut: number | null = null;
      // The round runs on a stop of its own (./loop-guard.ts): the loop guard aborts
      // THIS stream without ending the turn, while the person's Esc — the turn's own
      // signal — still stops it, forwarded in through one listener that is taken off
      // when the round ends.
      const roundStop = new AbortController();
      const stopWithTurn = () => roundStop.abort();
      if (turnSignal) {
        if (turnSignal.aborted) roundStop.abort();
        else turnSignal.addEventListener('abort', stopWithTurn, { once: true });
      }
      // What the model writes is shown, kept and saved without a known secret in it
      // (./secrets.ts): its text and its reasoning each pass a redacting stream, which
      // holds back a tail a chunk boundary may have split; the tails go out when the
      // round ends, however it ends.
      const answerStream = secretStream();
      const thinkStream = secretStream();
      const onLive = (d: string) => {
        if (!d) return;
        roundContent += d;
        // The guard reads the accumulated round text — already redacted, as it is kept.
        // On its one hit the kept text is the head before the repeat run, the tail is
        // recorded once for the result, and the stopped round is aborted; a later
        // append (the redacting stream's held tail, flushed in the `finally`) is cut
        // again by the same hit, so the kept text never moves.
        const hit = loopGuard.push(roundContent);
        if (hit) {
          if (!looped) {
            looped = { channel: 'answer', dropped: hit.dropped, tail: roundContent.slice(hit.at, hit.at + 2000) };
            roundStop.abort();
          }
          roundContent = roundContent.slice(0, hit.at);
        }
        (opts.onLive as AgentOpts['onLive'])?.(d);
      };
      // The thinking's own dance (`./loop-guard.ts`): the guard reads the accumulated
      // redacted thinking — as it is kept. On its one hit, or at the length cap, the
      // kept head is everything before the cut, the record stands for the round, and the
      // stopped round is aborted. What the caller is given is what is kept: the part of
      // each chunk that survives the cut, in order. The forwarded thinking ends at the
      // run's start (or the cap) — except at most `LOOP_MIN_RUN` − 1 code units of a run
      // assembled from many deltas, which are already out before the run reaches the trip
      // length.
      const cap = opts.maxThinkingChars ?? REASONING_MAX_CHARS;
      const onThink = (d: string) => {
        if (!d) return;
        thinkingStreamed += d.length;
        roundThink += d;
        if (thinkCut === null) {
          const hit = thinkGuard.push(roundThink);
          // The loop's run start is the more specific finding; the cap bounds the kept
          // head whatever the run says, so a run that began before the cap cuts earlier
          // and a run after it is cut at the cap.
          const capTrips = roundThink.length >= cap && !(hit && hit.at < cap);
          const at = capTrips ? cap : hit?.at;
          if (at !== undefined) {
            thinkCut = at;
            if (!looped) {
              thinkingTripped = true;
              looped = {
                channel: 'reasoning',
                ...(capTrips ? { unit: '(length cap)', at: cap } : {}),
                dropped: roundThink.length - at,
                tail: roundThink.slice(at, at + 2000),
              };
              roundStop.abort();
            }
          }
        }
        if (thinkCut !== null) roundThink = roundThink.slice(0, thinkCut);
        const kept = roundThink.slice(thinkDelivered);
        if (kept) { thinkDelivered += kept.length; opts.onReasoning?.(kept); }
      };
      let r: ChatRoundResult;
      try {
        r = await chatRoundFn(withRequestTail(withSystemPrompt(withAttachedImages(current, attachedUrls), systemPrompt), requestTail), {
          ...opts,
          // The round's own signal: what the loop guard stops, and what the turn's
          // signal reaches through the listener above.
          signal: roundStop.signal,
          tools: roundTools(),
          parallelToolCalls,
          ...(noThinking ? { thinking: undefined } : {}),
          onToolCalls: () => opts.onRoundKind?.('tools'),
          // Round content streams LIVE via onLive while accumulating into roundContent.
          // Which shelf it belongs to (answer vs. narration fold) is decided at the end
          // of the round, when tool_calls arrive (or not).
          onDelta: (d: string) => onLive(answerStream.push(d)),
          onReasoning: (d: string) => onThink(thinkStream.push(d)),
        } as Record<string, unknown>);
      } catch (e) {
        // The stop the loop guard raised ends the round as its answer, with the text
        // that was kept; every other throw goes up as it is — the person's Esc, a
        // provider failure.
        if (!looped || (e as { name?: string } | null)?.name !== 'AbortError') throw e;
        r = { content: '', reasoning: '', toolCalls: [], finishReason: 'stop' };
      } finally {
        if (turnSignal) turnSignal.removeEventListener('abort', stopWithTurn);
        // Whatever the round ends in — its end, a stop, an error — the held tails go
        // out, a begun secret as its mark.
        onThink(thinkStream.flush());
        onLive(answerStream.flush());
      }
      // A round the loop guard stopped is the answer round with what was kept, whatever
      // it was carrying: tool calls it had begun to stream are dropped before anything
      // can run them, and no result is invented for them.
      if (looped) r = { content: '', reasoning: '', toolCalls: [], finishReason: 'stop' };
      if (r.usage) {
        usage = r.usage;
        // New tokens: the prompt less its cached part — or, with no cache figure reported,
        // what the prompt grew by since the turn's previous request (never below 0: a
        // compaction shrinks it) — plus the answer. Counted in full without a cache
        // figure, a long prompt would spend the budget in a dozen rounds.
        const fresh = typeof r.usage.cachedTokens === 'number' ? r.usage.promptTokens - r.usage.cachedTokens : r.usage.promptTokens - lastPrompt;
        spent += Math.max(0, fresh) + r.usage.completionTokens;
        lastPrompt = r.usage.promptTokens;
      }
      if (r.thinkingDropped) {
        noThinking = true;
        current = current.map((m) => {
          if (!(ANTHROPIC_CONTENT in m)) return m;
          const { [ANTHROPIC_CONTENT]: _kept, ...rest } = m;
          return rest as ChatMessage;
        });
      }
      // Diagnostic: what did THIS round actually emit? `finish_reason === 'tool_calls'`
      // promises tool_calls; if toolCalls is 0 the SSE accumulation silently dropped
      // them (a bug we'd want to catch). Distinguishes "the model narrated a status
      // change without calling the tool" from "the model DID call, we lost it".
      opts.onRound?.({
        index: i,
        finishReason: r.finishReason || (r.toolCalls.length ? 'tool_calls' : 'stop'),
        toolCalls: r.toolCalls.length,
        contentLen: r.content.length,
        ...(r.usage ? { usage: r.usage } : {}),
      });
      // A looped round is the answer round already: its kept text ends the turn, and
      // nothing asks the model again (below, `continue`).
      if (!looped && !r.toolCalls.length && hasToolMarkup(roundContent)) {
        // A tool call written as text: nothing ran, and the markup is neither the answer
        // nor kept anywhere — what the model wrote around it stays, as a step. Once in a
        // row the model is told in one line and asked again (an unknown name answered
        // with the tools it has); a second time the turn ends on what text there was.
        const kept = stripToolMarkup(roundContent);
        if (!askedAgain) {
          askedAgain = true;
          process += kept;
          if (opts.onLiveCommit) opts.onLiveCommit(kept, false, thinkingTripped);
          else if (kept) onProcess?.(kept);
          opts.onNote?.('tool call written as text — asked again', { markup: roundContent });
          if (kept) current.push({ role: 'assistant', content: kept });
          // The round's reported size covers what it wrote; the line below joins after it.
          if (r.usage) usageAt = current.length;
          const known = new Set([...toolByName.keys(), ...realName.keys()]);
          const claimed = new Set(claimedToolNames(roundContent));
          const unknown = markupToolNames(roundContent).filter((n) => !known.has(n));
          // A name the model wrote that exists nowhere is its mistake; a name the host
          // CLAIMED from a shape that this run does not offer (a task bars `ask_user`)
          // is not wrong, only not here — the two are told apart.
          const wrong = unknown.filter((n) => !claimed.has(n));
          const notHere = unknown.filter((n) => claimed.has(n));
          const have = wrong.length ? ` There is no tool named ${wrong.join(', ')}; the tools you have: ${roundTools().map((t) => t.function.name).join(', ')}.` : '';
          const absent = notHere.map((n) => ` ${n} is not available here.`).join('');
          current.push({ role: 'user', content: `Your tool call was written as text in your answer, so nothing ran. Make it as a real tool call.${have}${absent}` });
          continue;
        }
        opts.onNote?.('tool call written as text again — the turn ends', { markup: roundContent });
        roundContent = kept;
      }
      if (r.toolCalls.length) {
        askedAgain = false;
        // Redacted BEFORE the cut: a known secret the cut went through would leave a
        // part of itself that no redaction afterwards can recognise.
        const step = redactSecrets(r.toolCalls.map((tc) => `${realName.get(tc.name) ?? tc.name} ${tc.arguments || '{}'}`).join(', '));
        lastStep = step.length > 80 ? `${step.slice(0, 79)}…` : step;
      }
      if (!r.toolCalls.length) {
        // The claim seat's say on this round (`opts.claimReview`): the draft stands
        // exactly as written (`null`), THIS text is the answer (`{ answer }`), or the
        // round is not the answer at all — the bounce goes to the model as the
        // person's voice and the turn continues (`{ bounce }`).
        const review = opts.claimReview ? await opts.claimReview(roundContent) : null;
        if (review && 'bounce' in review) {
          // The round is not the answer: what it wrote is a step of the turn (the
          // rows and the journal keep it), and the model is asked again with the
          // bounce in the person's voice after it — the pattern the tool call written
          // as text above walks.
          const kept = roundContent;
          process += kept;
          if (opts.onLiveCommit) opts.onLiveCommit(kept, false, thinkingTripped);
          else if (kept) onProcess?.(kept);
          if (kept) current.push({ role: 'assistant', content: kept });
          // The round's reported size covers what it wrote; the line below joins after it.
          if (r.usage) usageAt = current.length;
          current.push({ role: 'user', content: review.bounce });
          continue;
        }
        // Final round — the answer: already shown live via onLive, fix it as the
        // content. If the caller does not use onLiveCommit, fall back to chunked
        // onDelta (old behavior) so the agentic API stays compatible. The fixed text
        // is what commits and what the rows settle on — once.
        content = review ? review.answer : roundContent;
        answered = true;
        current.push({ role: 'assistant', content });
        if (opts.onLiveCommit) opts.onLiveCommit(content, true, thinkingTripped);
        else if (typeof opts.onDelta === 'function') {
          for (const p of content.match(/.{1,8}/gs) ?? []) {
            (opts.onDelta as (d: string) => void)(p);
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
        break;
      }
      // Round with tool_calls: its content is the narration of moves. Already shown
      // live (onLive), now pin it in `process` (the folded plaque), not the answer.
      // Markup written beside a real call is not the step either: stripped from what is
      // shown and from what is kept (./tool-markup.ts).
      if (hasToolMarkup(roundContent)) roundContent = stripToolMarkup(roundContent);
      process += roundContent;
      if (opts.onLiveCommit) opts.onLiveCommit(roundContent, false, thinkingTripped);
      else if (roundContent) onProcess?.(roundContent);
      // Parsed once per call, up front: the assistant message pushed into history
      // needs to know NOW whether each call's arguments will run, because a call
      // that won't run still has to leave the history syntactically valid — the
      // history plays back `"{}"` in place of `tc.arguments` for anything that did
      // not itself arrive as JSON: a malformed call (parseCallArgs above), and an
      // empty string too, since `''` is what the model actually sent but is not
      // itself valid JSON — only `parseCallArgs`'s READING of it as "no arguments"
      // is.
      const callParses = r.toolCalls.map((tc) => parseCallArgs(tc.arguments));
      current.push({
        role: 'assistant',
        content: (hasToolMarkup(r.content) ? stripToolMarkup(r.content) : r.content) || null,
        tool_calls: r.toolCalls.map((tc, idx) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: callParses[idx]!.ok && tc.arguments !== '' ? tc.arguments : '{}' },
        })),
        // The round's own blocks, thinking and signatures included, to go back as they
        // came in the next round of this turn (./anthropic.ts, `ANTHROPIC_CONTENT`).
        // Not once the turn has gone without thinking: none is sent back from then on.
        ...(r.blocks?.length && !noThinking ? { [ANTHROPIC_CONTENT]: r.blocks } : {}),
      });
      if (r.usage) usageAt = current.length;
      // A model that sends the same calls again and again, round after round, is not
      // revising them: the third identical round in a row is NOT RUN — the turn ends
      // here, each of its calls answered with the host's refusal so the history keeps
      // every call paired with a result (a write in it never runs, never asks y/n).
      // The closing line is the answer the history and the screen get; `repeated` names
      // the tool and the count for the caller (`lastEnd`).
      if (feedCalls(callRepeat, r.toolCalls) >= TOOL_REPEAT_LIMIT) {
        const count = callRepeat.count;
        const name = realName.get(r.toolCalls[0]!.name) ?? r.toolCalls[0]!.name;
        // What the previous (identical) round answered, for the closing line.
        const prevRun = toolRuns.length ? toolRuns[toolRuns.length - 1] : undefined;
        for (const tc of r.toolCalls) {
          const real = realName.get(tc.name) ?? tc.name;
          const detail = `not run — the host ended the turn: ${real} was sent ${count} times in a row with the same arguments.`;
          const message: ChatMessage = { role: 'tool', tool_call_id: tc.id, content: modelToolResult('error', detail) };
          current.push(message);
          let args: Record<string, unknown> = {};
          try { const parsed = JSON.parse(tc.arguments || '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>; } catch { /* not JSON: reported as {} */ }
          const run: ToolRun = { id: tc.id, name: real, args, write: false, outcome: 'error', detail };
          onTool(real, tc.arguments);
          logRun({ name: real, write: false, outcome: 'error', detail, args });
          toolRuns.push(run);
          opts.onToolRun?.(run);
        }
        repeated = { name, count };
        content = repeatTurn(name, count, typeof prevRun?.detail === 'string' ? prevRun.detail : '');
        answered = true;
        current.push({ role: 'assistant', content });
        if (opts.onLiveCommit) opts.onLiveCommit(content, true, thinkingTripped);
        else if (typeof opts.onDelta === 'function') {
          for (const p of content.match(/.{1,8}/gs) ?? []) {
            (opts.onDelta as (d: string) => void)(p);
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
        opts.onNote?.(`[repeat] ${name} called ${count} times in a row with the same arguments — the turn ends`);
        break;
      }
      // The round's last result of work that ran (ok or applied, any tool but `todo`):
      // where the plan reminder goes, if it is due.
      let workAt = -1;
      // The per-call checks, from the walk's own constants through the pre-execution
      // refusals, in the order the sequential loop ran them. Shared by the batching
      // decision and `runOne`, so the batch rule and the run never disagree.
      const checkCall = (idx: number) => {
        const called = r.toolCalls[idx]!;
        const callParse = callParses[idx]!;
        const tc = { ...called, name: realName.get(called.name) ?? called.name };
        const def = toolByName.get(tc.name);
        // Known from the index, not loaded: refused before anything else — a write is
        // not put to the person for a call that will not run.
        const notLoaded = onDemand && deferred.has(tc.name) && !toolSet.has(tc.name);
        // Checked against the tool's own declared schema next — `def` is undefined for
        // `tools_load` (the loop's own tool, never in the registry), so its schema is
        // read from `TOOLS_LOAD_PARAMETERS` directly. Skipped when `notLoaded`: "load it
        // first" is the error that matters for a call that will not run either way.
        const schemaToCheck = onDemand && tc.name === TOOLS_LOAD ? TOOLS_LOAD_PARAMETERS : def?.function.parameters;
        let argsError = notLoaded ? null : toolArgsError(tc.name, schemaToCheck, callParse.ok ? callParse.args : {});
        // A call that takes an earlier call's result as its input (`def.resultInput`,
        // run_command's `stdinFrom`) has it resolved here, before the y/n: an id that
        // names nothing usable is refused like a bad argument, and nothing runs.
        const inputArg = !notLoaded && callParse.ok && !argsError && def?.resultInput && callParse.args[def.resultInput] != null ? def.resultInput : null;
        let input: Extract<FoundResult, { ok: true }> | null = null;
        if (inputArg && callParse.ok) {
          const found = findToolResult(resultHistory(), callParse.args[inputArg], { items: recallItems(), kept: keptItems(), nameOf: (w) => realName.get(w) ?? w, journalRaw });
          if (found.ok) input = found;
          else argsError = `${tc.name}: ${inputArg} — ${found.error}`;
        }
        return {
          callParse, tc, def, notLoaded, argsError, input,
          // `write` is a flag/predicate on the tool def. A `true` write stays true; a
          // predicate write is evaluated against the actual parsed args (so a READ
          // action on a write-capable tool like `memory action:"list"` is NOT labeled
          // a write); a tool with no write is false.
          write: def?.write === true
            ? true
            : typeof def?.write === 'function'
              ? !!(callParse.ok && def?.write?.(callParse.args))
              : false,
        };
      };
      // One call of the round, from the y/n through the trail's `onToolRun`: the
      // executing path only — the walk has checked the call and settled every refusal
      // branch before this runs, so the caller learns the call RAN. Takes the walk's
      // own `check` (the walk stays the single decider); returns the pieces the walk
      // pushes in the round's own order, so the history is the sequential one whatever
      // ran together.
      const runOne = async (check: ReturnType<typeof checkCall>): Promise<{ message: ChatMessage; run: ToolRun; work: boolean }> => {
        const { callParse, tc, def, input, write } = check;
        // The walk settles every refusal before this runs: the call parses.
        const parsed = callParse.ok ? callParse.args : {};
        // Another call between two commands is what separates them — counted here,
        // before the declined/refused branches, so either still takes its place.
        const callSeq = seq++;
        onTool(tc.name, tc.arguments);
        // outcome: applied — write really happened; declined — the user rejected it
        // (y/n); error — the tool threw (incl. Unknown tool if the name is not in the
        // registry); ok — a non-writing tool ran. detail — the result string to the model.
        let outcome = 'ok';
        let detail: unknown = '';
        // The data behind the result, when the tool's return says (./tool-results.ts,
        // `toolReturn`): a string, `null` for none, `undefined` — the result is the data.
        let whole: string | null | undefined;
        let confirmedByPerson = false;
        try { opts.onToolStart?.({ id: tc.id, name: tc.name, args: parsed, confirm: write }); } catch { /* the caller's trouble, not the call's */ }
        const confirm = typeof opts.confirmWrite === 'function' ? opts.confirmWrite : null;
        if (write && confirm) {
          const ok = await confirm(tc.name, tc.arguments, { ...(input ? { input: input.tool, inputId: input.id } : {}), ...(isHostShellTool(def) ? { hostShell: true } : {}), id: tc.id });
          if (!ok) {
            outcome = 'declined';
            detail = opts.declinedText ?? 'This write operation was declined — the user must explicitly confirm before it runs.';
            const message: ChatMessage = { role: 'tool', tool_call_id: tc.id, content: modelToolResult('declined', detail) };
            const run: ToolRun = { id: tc.id, name: tc.name, args: parsed, write, outcome, detail };
            logRun({ name: tc.name, write, outcome, detail: detail as string, args: parsed });
            return { message, run, work: false };
          }
          confirmedByPerson = true;
        }
        const changes: ChangeView[] = [];
        // The images this call attaches to its result (`ctx.attachImage`): the refs go
        // on the result, the URLs into the turn's map for the rounds that follow.
        const attached: ImageRef[] = [];
        // The views this call opens: each a record the chat hears about on every change.
        // `ended` closes them — an update after the call returned is ignored.
        const opened: { rec: ViewRecord; discarded: boolean }[] = [];
        let ended = false;
        const emit = (rec: ViewRecord) => { try { opts.onToolLive?.(rec); } catch { /* the chat's trouble, not the tool's */ } };
        // A console view's data is capped where it is COLLECTED (as a confirmed
        // run_command's already was, src/assistant/console-view.ts), so a session file
        // stays bounded whichever path handed the data over — a live view's first
        // state, an update, or the legacy one-argument reportView below.
        // Every string in a view's data is redacted first (./secrets.ts): the view is
        // drawn, saved with the session and journaled from this record.
        const capIfConsole = (kind: string, data: unknown): unknown => {
          const clean = redactDeep(data);
          return isConsoleKind(kind) ? capConsoleData(clean) : clean;
        };
        const open = (kind: string, data: unknown): LiveView => {
          const capped = capIfConsole(kind, data);
          const slot = { rec: { kind: String(kind), data: acceptData(capped) ? capped : null, phase: 'live', startedAt: now(), callId: `${turnKey}.${callSeq}#${opened.length}`, seq: callSeq } as ViewRecord, discarded: false };
          opened.push(slot);
          emit(slot.rec);
          return {
            update: (next: unknown) => {
              if (ended || slot.discarded) return;
              const cappedNext = capIfConsole(slot.rec.kind, next);
              if (!acceptData(cappedNext)) return;
              slot.rec = { ...slot.rec, data: cappedNext };
              emit(slot.rec);
            },
            discard: () => { slot.discarded = true; },
          };
        };
        try {
          // The turn's signal rides in the ctx, so a tool that waits on something long
          // (run_command) stops with the answer when the person presses Esc.
          // `reportChange` collects what this call changed; a tool that throws after
          // reporting changed nothing the person should be shown as done.
          const callCtx: ToolCtx = {
            ...toolCtxForTools,
            ...(opts.signal ? { signal: opts.signal } : {}),
            // Whether THIS call was put to the y/n and answered yes (`confirmWrite` — which
            // the auto mode answers only for a tool it may). Set after the caller's
            // fields, so a `toolCtx` that carries one of its own never passes for it. A
            // tool that must never run on the model's word alone (`config_set`) reads it.
            confirmedByPerson,
            reportChange: (c: Change) => {
              try {
                const v = changeView({ ...c, before: redactSecrets(c.before), after: redactSecrets(c.after) });
                if (v) changes.push(v);
              } catch { /* a bad report never fails the write */ }
            },
            // An image to send beside this result in the rounds that follow — the
            // `recall` tool's way of showing an attached image again. The ref is what
            // is kept; the URL lives for this turn.
            attachImage: (image: { ref: ImageRef; url: string }) => {
              if (!image?.ref?.sha256 || typeof image.url !== 'string' || !image.url) return;
              attached.push(image.ref);
              attachedUrls.set(image.ref.sha256, image.url);
            },
            // A view the tool keeps open and updates while it runs.
            liveView: (kind: string, data: unknown) => open(kind, data),
            // The host's own run_command (the bare name — a plugin's tool of that name is
            // registered qualified) reports what it prints, to its caller alone.
            ...(tc.name === 'run_command' && opts.onToolOutput ? { reportOutput: (chunk: string) => { try { opts.onToolOutput?.({ id: tc.id, name: tc.name }, chunk); } catch { /* the caller's trouble */ } } } : {}),
            // The earlier result this call takes as its input, resolved above.
            ...(input ? { resultInput: { id: input.id, tool: input.tool, text: input.text } } : {}),
            // A one-off view: opened and left; it becomes final with the call. The
            // one-argument form is how a console block was reported before renderers.
            reportView: (kind: unknown, data?: unknown) => {
              if (typeof kind === 'string') { open(kind, data); return; }
              const old = readLegacyView(kind);
              if (old) open('console', old.data);
            },
          };
          // Plugin ai-tool → its own `run(args, toolCtx)`; group tool → execChatTool
          // (lookup by name in the registry). `def.run` exists only on extraTools and on a
          // plugin's aiTools. A def this turn kept after a refresh took its tool away
          // (its plugin disabled or dropping it) is not run: the registry answers why
          // the tool is gone. `tools_load` is the loop's own: it changes what the next
          // round sends.
          const runsItself = !!def?.run && chatToolLive(def);
          detail = onDemand && tc.name === TOOLS_LOAD
            ? runToolsLoad(parsed, catalog, toolSet, daemonSkips)
            : runsItself
              ? await (def!.run as (args: Record<string, unknown>, ctx: ToolCtx) => unknown)(parsed, callCtx)
              : await execChatTool(tc.name, parsed, callCtx);
          // A result with images beside its text (src/assistant/tool-images.ts): the
          // text is the result, each accepted image is stored and joins the result as a
          // ref, and every refusal — undeclared, off, too big, too many, not an image —
          // is a line at the end of the text. Undeclared is said in the log too: the
          // model reads the note, the plugin's author reads the log.
          ({ detail, whole } = toolReturn(detail));
          const withImages = toolImageResult(detail);
          if (withImages) {
            const declared = def?.returnsImages === true;
            if (!declared && withImages.images.length) say(`[tools] ${tc.name}: ${withImages.images.length} image${withImages.images.length === 1 ? '' : 's'} dropped — returnsImages not declared`);
            const accepted = acceptToolImages(withImages.images, { declared, limits, modelImages, dir: imageStoreDir(), tool: tc.name });
            for (const ref of accepted.refs) { attached.push(ref); attachedUrls.set(ref.sha256, accepted.urls.get(ref.sha256)!); }
            detail = [withImages.text, ...accepted.notes].filter(Boolean).join('\n');
          }
          outcome = write ? 'applied' : 'ok';
        } catch (e) {
          detail = `Error: ${e instanceof Error ? e.message : String(e)}`;
          outcome = 'error';
        }
        ended = true;
        const final = outcome === 'error' ? 'failed' : 'done';
        for (const s of opened) {
          s.rec = { ...s.rec, phase: s.discarded ? 'discarded' : final };
          emit(s.rec);
        }
        // A tool that threw keeps what it showed, marked failed: the person was reading it.
        const views = opened.filter((s) => !s.discarded).map((s) => s.rec);
        // The one place a tool's result is taken out of known secrets (./secrets.ts):
        // everything below — what the model is sent, the kept data a later call pipes,
        // the trail, the log, the session and the journal — reads these two.
        const detailStr = redactSecrets(typeof detail === 'string' ? detail : JSON.stringify(detail));
        if (typeof whole === 'string') whole = redactSecrets(whole);
        // Only what joins the model's history is capped — the trail line, the log and
        // the session below all keep `detailStr` whole; `def?.maxResultChars` (the
        // plugin tool type) overrides the conversation's cap for this one tool.
        const resultCap = resolveToolResultCap(toolResultMaxChars, def?.maxResultChars);
        // A tool that threw attaches nothing: the image went with the result it was for.
        // A result whose content is not its data plus the tag (cut, or framed by the
        // tool) keeps the data beside it, never sent — what a later call's
        // `resultInput` reads (src/assistant/tool-results.ts, `keptRaw`).
        // A loaded skill is whole: its body is capped when read (32 KiB), a file beside it
        // by the tool itself, so the model never gets half the instructions.
        // The data the cut note names: what `keptRaw` keeps beside the content — the
        // tool's own data when it gave one, `null` when it said there is none (the note
        // then says no data is kept), else the result's own text. A failed or declined
        // result keeps nothing, so its note says the same.
        const data = whole === undefined ? detailStr : whole;
        const keptOk = outcome === 'ok' || outcome === 'applied';
        const route: CutRoute = keptOk ? cutRouteFor(tc.name, data) : { kind: 'no-data' };
        const sent = tc.name === SKILL_TOOL ? modelToolResult(outcome, detailStr) : capToolResult(modelToolResult(outcome, detailStr), resultCap, route);
        const kept = keptOk ? keptRaw(sent, whole === undefined ? detailStr : whole) : {};
        const message: ChatMessage = { role: 'tool', tool_call_id: tc.id, content: sent, ...(outcome !== 'error' && attached.length ? { images: attached } : {}), ...kept };
        const work = keptOk && tc.name !== 'todo' && tc.name !== 'set_outcome';
        logRun({ name: tc.name, write, outcome, detail: detailStr, args: parsed });
        const run: ToolRun = { id: tc.id, name: tc.name, args: parsed, write, outcome, detail: detailStr };
        if (outcome !== 'error' && changes.length) run.changes = changes;
        if (views.length) run.views = views;
        if (outcome !== 'error' && attached.length) run.images = attached.map(imageMark);
        if (outcome !== 'error' && whole !== undefined) run.raw = whole;
        return { message, run, work };
      };
      // A refusal branch settles its call HERE, in the walk, exactly where the
      // sequential loop did: the result joins the history and the trail hears it, in
      // walk order. Each wraps the one ToolRun shape the trail and the log share, and
      // takes the call's place in the counter (`onTool`, `callSeq`) the views key on.
      const refuse = (check: ReturnType<typeof checkCall>, run: ToolRun, content: string, logArgs: Record<string, unknown>, write: boolean): void => {
        seq++;
        onTool(check.tc.name, check.tc.arguments);
        current.push({ role: 'tool', tool_call_id: check.tc.id, content });
        logRun({ name: check.tc.name, write, outcome: run.outcome, detail: run.detail, args: logArgs });
        toolRuns.push(run);
        opts.onToolRun?.(run);
      };
      const withheldRefusal = (check: ReturnType<typeof checkCall>): void => {
        const { tc, callParse } = check;
        const args = callParse.ok ? callParse.args : {};
        const detail = `Error: Unknown tool: ${tc.name}`;
        refuse(check, { id: tc.id, name: tc.name, args, write: false, outcome: 'error', detail }, modelToolResult('error', detail), args, false);
      };
      const malformedRefusal = (check: ReturnType<typeof checkCall>): void => {
        const { tc, callParse } = check;
        // Arguments that don't parse to a JSON object: not run, no y/n — the tool
        // never asked for what arrived and opens no view. The model is told plainly
        // rather than handed a silent {} that hides the failure.
        const detail = `Error: the arguments were not valid JSON (${callParse.ok ? '' : callParse.error.slice(0, 120)}) — nothing was run; call ${tc.name} again with a JSON object.`;
        refuse(check, { id: tc.id, name: tc.name, args: {}, write: false, outcome: 'error', detail }, modelToolResult('error', detail), {}, false);
      };
      const argsErrorRefusal = (check: ReturnType<typeof checkCall>): void => {
        const { tc, callParse } = check;
        // A call whose arguments already miss the mark never reaches the tool — no
        // y/n either, since a call this malformed will not run regardless of the
        // answer.
        const detail = `Error: ${check.argsError}`;
        const args = callParse.ok ? callParse.args : {};
        refuse(check, { id: tc.id, name: tc.name, args, write: false, outcome: 'error', detail }, modelToolResult('error', detail), args, false);
      };
      const noConfirmDecline = (check: ReturnType<typeof checkCall>): void => {
        const { tc, callParse, write } = check;
        // A write is seen by the person before it runs, and only a caller that can ask
        // them passes `confirmWrite`. Without one — a run apart from the chat: the
        // one-shot prompt, a plugin's `chatLLM`, a remote plugin's — the write is
        // declined here, before it begins, and the model is told why.
        const detail = `This run cannot ask the person to confirm a write, so ${tc.name} did not run and nothing was changed. Tell them what you would do; they can do it in the chat.`;
        const args = callParse.ok ? callParse.args : {};
        refuse(check, { id: tc.id, name: tc.name, args, write, outcome: 'declined', detail }, modelToolResult('declined', detail), args, write);
      };
      // The batching walk (`ai.parallelRuns`, on unless the person set false): maximal
      // consecutive runs of batchable read-only calls execute together under Promise.all,
      // and their results are pushed in the round's call order once the batch settles —
      // the history is the sequential one whatever ran together. Anything else — a write,
      // a refusal branch, a call that takes an earlier call's result, a `serial: true`
      // tool, a host shell tool, a bookkeeping tool — FLUSHES what is pending and
      // settles alone, in walk order, exactly where the sequential loop did.
      const batchable = (check: ReturnType<typeof checkCall>): boolean => {
        if (!check.callParse.ok) return false; // malformed args: settled in place
        const { tc, def, notLoaded, argsError, write } = check;
        if (withheld.has(tc.name)) return false; // unknown tool: settled in place
        if (argsError) return false; // schema / stdinFrom refusal: settled in place
        if (notLoaded) return false; // "load it first": settled in place
        if (write) return false; // a write runs alone, its y/n exactly where it was
        if (NEVER_BATCH.has(tc.name)) return false; // tools_load / todo / set_outcome
        if (isHostShellTool(def)) return false; // one shared shell cwd, never raced
        if (def?.serial) return false; // the plugin's own opt-out
        if (def?.resultInput != null) return false; // any call of such a def takes an earlier call's result
        return true;
      };
      const pending: { check: ReturnType<typeof checkCall> }[] = [];
      const flush = async () => {
        if (!pending.length) return;
        const picks = pending.splice(0);
        const done = await Promise.all(picks.map(({ check }) => runOne(check)));
        for (const out of done) {
          current.push(out.message);
          if (out.work) workAt = current.length - 1;
          toolRuns.push(out.run);
          opts.onToolRun?.(out.run);
        }
      };
      for (let idx = 0; idx < r.toolCalls.length; idx++) {
        const check = checkCall(idx);
        // A call that takes an earlier call's result as its input (`def.resultInput`)
        // never joins a batch: the flush comes first, so the source it names is in the
        // history by the time the walk re-resolves the input below. A source named by
        // a call of THIS round lands there only through that flush — the dependency
        // break; a bogus id keeps the refusal the check produced, as the sequential
        // loop refused it.
        const inputRef = check.callParse.ok && check.def?.resultInput ? check.callParse.args[check.def.resultInput] : null;
        const takesInput = check.callParse.ok && check.def?.resultInput != null && inputRef != null;
        if (parallelRuns && !takesInput && batchable(check)) {
          pending.push({ check });
          continue;
        }
        await flush();
        // The check ran before the flush, so an input it examined then was looked for
        // in a history without the batch's results: resolve it again — it names a call
        // of this round, whose result the flush has just pushed. An id that names
        // nothing at all keeps the refusal the check produced. The walk stays the
        // single decider: `runOne` reads the check, it never re-runs it.
        if (takesInput && check.argsError != null && inputRef != null) {
          const found = findToolResult(resultHistory(), inputRef, { items: recallItems(), kept: keptItems(), nameOf: (w) => realName.get(w) ?? w, journalRaw });
          if (found.ok) { check.input = found; check.argsError = null; }
        }
        // The refusal branches, in the order the sequential loop took them.
        if (withheld.has(check.tc.name)) { withheldRefusal(check); continue; }
        if (!check.callParse.ok) { malformedRefusal(check); continue; }
        if (check.argsError != null) { argsErrorRefusal(check); continue; }
        if (check.notLoaded) {
          // "Load it first": not run, no y/n. The check skipped the schema (the load
          // refusal is the one that matters), so the walk settles it with the
          // executing path's throw, here in place rather than inside it.
          const detail = notLoadedError(check.tc.name);
          const args = check.callParse.args;
          refuse(check, { id: check.tc.id, name: check.tc.name, args, write: false, outcome: 'error', detail }, modelToolResult('error', detail), args, false);
          continue;
        }
        if (check.write && typeof opts.confirmWrite !== 'function') { noConfirmDecline(check); continue; }
        // The executing path: the y/n (if any), the tool, the result.
        const out = await runOne(check);
        current.push(out.message);
        if (out.work) workAt = current.length - 1;
        toolRuns.push(out.run);
        opts.onToolRun?.(out.run);
      }
      await flush();
      // The plan says what the turn works on only when the model marks it. A round in
      // which work ran (a call that came back ok or applied, any tool but the
      // bookkeeping ones — `todo` and `set_outcome`) while
      // the plan has items pending and none in progress gets ONE reminder, once per
      // turn: appended to the last such result — never to a declined or failed one —
      // after the cap so it cannot be cut, and never shown to the person (`run.detail`
      // is untouched). That result's data is kept beside it first, so a later call
      // piping it (`resultInput`) reads the data without the reminder.
      const plan = toolCtx.plan as Plan | undefined;
      const reminder = !planReminded && workAt >= 0 && plan ? planReminder(plan) : null;
      if (reminder) {
        const last = current[workAt];
        if (last?.role === 'tool' && typeof last.content === 'string') {
          if (!(RAW_RESULT in last) && !(RAW_OMITTED in last) && last.content.startsWith('OK: ')) last[RAW_RESULT] = last.content.slice(4);
          last.content = `${last.content}\n\n${reminder}`;
          planReminded = true;
        }
      }
    }
  } catch (e) {
    // Stopped (Esc) or failed mid-turn: what ran so far goes with the error, for the
    // caller's history (`transcriptSoFar`). A frozen error cannot carry it and is
    // rethrown as it is.
    if (e && typeof e === 'object' && Object.isExtensible(e)) Object.assign(e, { transcript: current.slice(turnStart) });
    throw e;
  }
  return {
    content, process, toolRuns, transcript: current.slice(turnStart),
    ...(answered ? {} : { roundLimit: rounds, ...(lastStep ? { lastStep } : {}), ...(limitBy ? { limitBy, turnTokens: spent } : { limitKey: maxRoundsKey }) }),
    ...(looped ? { looped } : {}),
    ...(repeated ? { repeated } : {}),
    ...(thinkingStreamed ? { reasoningChars: thinkingStreamed } : {}),
    ...(usage ? { usage } : {}),
  };
}

// What /compact sends of a message: its text, an image named in it and not sent — the
// summary is text, and the images end with the history it replaces.
function compactable(m: ChatMessage): ChatMessage {
  const { images, ...rest } = m;
  const named = (images ?? []).map((r) => `[image: ${r.name}]`).join(' ');
  const text = contentText(m.content);
  return { ...rest, content: named ? `${text}${text ? ' ' : ''}${named}` : Array.isArray(m.content) ? text : m.content };
}

// What a compaction gives back: the summary to store — it REPLACES the previous one —
// and, when no attempt came back as a usable handoff, why (`incomplete`): the summary
// is then the previous one with the new text after it, so nothing held before is lost.
export interface CompactResult {
  summary: string;
  incomplete?: string;
  // What the provider reported for the requests, when it reports usage at all:
  // the LAST ask's numbers — a run that asked twice (retry after a problem) is
  // one call to the caller, which records one usage row from this.
  usage?: TokenUsage;
}

// One-shot non-streaming call for /compact and the automatic compaction: the whole
// history the model saw becomes a HANDOFF (./compaction.ts) — fixed sections, written
// for the model that continues. The previous summary is shown to it to carry forward.
// An answer that is not a handoff (a section missing, or too short for what it
// replaces) is asked for once more, told why; tool-call markup is stripped before
// anything is kept. No tools.
export async function compactConversation(
  messages: ChatMessage[],
  { baseUrl, model, token, tokenEnv, provider, maxTokens, thinking, signal, previous = '', retries, retryDelay, silence, onRetry, onNote }: { baseUrl?: string; model?: string; token?: string; tokenEnv?: string; provider?: string; maxTokens?: number; thinking?: ThinkingConfig; signal?: AbortSignal; previous?: string; onNote?: (text: string) => void } & Pick<RetryOpts, 'retries' | 'retryDelay' | 'silence' | 'onRetry'>,
): Promise<CompactResult> {
  requireAiOpts({ baseUrl, model, token, tokenEnv });
  const history = messages.filter((m) => m.role !== 'system').map(compactable);
  const before = stripToolMarkup(previous);
  const compacted = estimateTokens(history.map((m) => contentText(m.content) + JSON.stringify(m.tool_calls ?? '')).join('\n'));
  const instruction: ChatMessage = { role: 'system', content: compactionInstruction(compacted) };
  const ask = (note?: string): Promise<{ text: string; usage?: TokenUsage }> => withRetry({ retries, retryDelay, silence, signal, onRetry }, async () => {
    const sent = summaryHistory([instruction, ...history], { ...(before ? { previous: before } : {}), ...(note ? { note } : {}) });
    if (provider === 'anthropic') return anthropicCompact(sent, { baseUrl, model, token, maxTokens, thinking, signal, silence });
    const url = `${baseUrl}/chat/completions`;
    // The handoff carries the ceiling the chat's own requests carry, and a provider that
    // refuses the field gets the same bounded sequence, with the same memory of what it
    // refused (`./wire-fields.ts`).
    const post = (fields: WireFields) => {
      const init: RequestInit = {
        method: 'POST',
        signal,
        headers: LLM_HEADERS(token as string),
        body: JSON.stringify({ model, messages: sent, ...ceilingFieldOf(fields, maxTokens) }),
      };
      return reach((s) => fetch(url, { ...init, signal: s }), signal, silence);
    };
    const mem = ceilingMemory('openai', baseUrl, model);
    const start: WireFields = {
      usage: false,
      ceiling: typeof maxTokens !== 'number' || mem.value === 'none' ? 'none' : mem.value === 'fallback' ? 'fallback' : 'ask',
      ...(mem.field ? { ceilingField: mem.field } : {}),
    };
    const { res, body } = await sendWithRefusals(start, post, (fields, failed, text) =>
      retryFields(fields, failed, text, { ceiling: OPENAI_CEILING_STEPS, remember: (_refused, add) => rememberCeilingRefusal('openai', baseUrl, model, add, onNote) }),
    );
    if (!res.ok) throw failedRequest(res, body, { model });
    const data = (await readBody(res.json(), { silence, signal, cancel: () => { void res.body?.cancel().catch(() => {}); } })) as { choices?: Array<{ message?: { content?: string } }>; usage?: RawOpenAiUsage };
    const usage = openaiUsageOf(data?.usage);
    return { text: data?.choices?.[0]?.message?.content ?? '', ...(usage ? { usage } : {}) };
  });
  const firstReply = await ask();
  const first = stripToolMarkup(firstReply.text);
  let usage = firstReply.usage;
  const problem = summaryProblem(first, compacted);
  if (!problem) return { summary: first, ...(usage ? { usage } : {}) };
  const secondReply = await ask(retryNote(problem));
  const second = stripToolMarkup(secondReply.text);
  // The run is costed as its LAST call says: a second call that reported no usage
  // leaves the run "not reported" — the first call's numbers never leak in.
  usage = secondReply.usage;
  const still = summaryProblem(second, compacted);
  if (!still) return { summary: second, ...(usage ? { usage } : {}) };
  const text = second || first;
  return { summary: [before, text].filter(Boolean).join('\n\n'), incomplete: still, ...(usage ? { usage } : {}) };
}