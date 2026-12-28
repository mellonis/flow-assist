// A model that keeps sending the same tool call — the same name with the same arguments —
// round after round, with nothing else in between, is not revising it. The text loop guard
// (`./loop-guard.ts`) watches the streamed answer; nothing watched the sequence of calls,
// so a repeated refusal was paid for round by round until `maxRounds` (150 by default).
//
// Pure: no imports, no config, no clock. One `RepeatState` per turn; `feedCalls` takes
// one round's calls and answers how many rounds in a row carried the same signature.

// How many identical rounds in a row end the turn: a model that repeated a call twice may
// still change it; three times in a row is a loop.
export const TOOL_REPEAT_LIMIT = 3;

// What a round's calls are compared by: the wire name and the arguments exactly as sent
// (a re-formatted JSON object is a different call only if the model re-serialised it —
// the arguments are the text the model chose). Sorted, so the order of several calls in
// one round does not make a repeat look new.
export function callSignature(calls: readonly { name: string; arguments: string }[]): string {
  return calls
    .map((c) => `${c.name}\u0000${c.arguments}`)
    .sort()
    .join('\u0001');
}

export interface RepeatState {
  sig: string;
  count: number;
}

export function newRepeatState(): RepeatState {
  return { sig: '', count: 0 };
}

// Feeds one round's calls; returns the number of consecutive rounds with the same
// signature (1 for a round that differs from the one before it).
export function feedCalls(state: RepeatState, calls: readonly { name: string; arguments: string }[]): number {
  const sig = callSignature(calls);
  if (state.count > 0 && state.sig === sig) state.count += 1;
  else {
    state.sig = sig;
    state.count = 1;
  }
  return state.count;
}
