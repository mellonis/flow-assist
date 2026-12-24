// What bounds one turn of the chat. Two limits, either of which ends a turn — the turn
// then closes with the host's line saying where it stopped, and the chat offers
// ⏎ continue:
// - `ai.maxRounds` — how many requests (rounds) one turn may take: a guard against a
//   loop that never ends, set high enough for long ordinary work (150). 0 is no round
//   cap, and then the token budget is what bounds a turn.
// - `ai.maxTurnTokens` — how many tokens the turn's requests may spend together (2M),
//   from the usage each request reports: its prompt less the part read from the
//   provider's cache (a long loop re-reads its prefix from the cache every round, which
//   is not new work), plus its answer. 0 is no budget; a provider that reports no usage
//   is bounded by the rounds alone.
// - `ai.taskRounds` — the round cap of a background task (12; 0 is no round cap, and then
//   the token budget bounds it). Subagents and sessions keep `ai.maxRounds`.
// All are the person's own settings (under `ai`, which the model may not set). A caller
// with its own reason passes less. A module with no imports, so the
// config's notes (src/loader/tools-core.ts) can name the defaults.
export const MAX_ROUNDS_DEFAULT = 150;
export const MAX_TURN_TOKENS_DEFAULT = 2_000_000;
export const TASK_ROUNDS_DEFAULT = 12;

// Which key a turn's round cap came from: a background task's cap is `ai.taskRounds`,
// every other turn's `ai.maxRounds` (`conversation-turn.ts`'s `taskCap`). The chat, the
// journal, the one-shot and the model's own closing line name the key that stopped the
// turn — a raised `ai.maxRounds` never reads as the cap of a task it does not bound.
export type RoundLimitKey = 'taskRounds' | 'maxRounds';

// The key's name as the words write it. Reads what a stored message or a journal row
// carries: anything but `taskRounds` names `ai.maxRounds`.
export function limitKeyName(key: unknown): 'ai.taskRounds' | 'ai.maxRounds' {
  return key === 'taskRounds' ? 'ai.taskRounds' : 'ai.maxRounds';
}

// A whole number at or above `floor` (0 unless said), else the default: a hand-edited
// value that is not one never becomes NaN or a negative bound.
export const wholeOrDefault = (n: unknown, dflt: number, floor = 0): number => (typeof n === 'number' && Number.isInteger(n) && n >= floor ? n : dflt);

export function maxRoundsOf(ai: unknown): number {
  return wholeOrDefault((ai as { maxRounds?: unknown } | undefined)?.maxRounds, MAX_ROUNDS_DEFAULT);
}

export function taskRoundsOf(ai: unknown): number {
  return wholeOrDefault((ai as { taskRounds?: unknown } | undefined)?.taskRounds, TASK_ROUNDS_DEFAULT);
}

export function maxTurnTokensOf(ai: unknown): number {
  return wholeOrDefault((ai as { maxTurnTokens?: unknown } | undefined)?.maxTurnTokens, MAX_TURN_TOKENS_DEFAULT);
}

// The two parallel keys (issue #181), resolved in `agentChat` like the caps above.
// `parallelToolCallsOf` — undefined unless the person set a boolean: unset sends no
// `parallel_tool_calls` field on the wire and the provider's own default holds.
// `parallelRunsOf` — ON unless the person set false: the host may run a round's
// independent read-only calls concurrently; false returns the sequential walk.
export function parallelToolCallsOf(ai: unknown): boolean | undefined {
  const v = (ai as { parallelToolCalls?: unknown } | undefined)?.parallelToolCalls;
  return typeof v === 'boolean' ? v : undefined;
}

export function parallelRunsOf(ai: unknown): boolean {
  const v = (ai as { parallelRuns?: unknown } | undefined)?.parallelRuns;
  return typeof v === 'boolean' ? v : true;
}
