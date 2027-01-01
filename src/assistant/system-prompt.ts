// What the model is told besides the conversation: the system prompt built for each
// message and for each round, and the lines that close, in the model's history, a turn
// that did not finish. Pure: the memory's facts are read by the conversation
// (src/assistant/conversation.ts, `memoryLists`) and handed in.
import { chatUser } from '../loader/registry.js';
import { HANDOFF_NOTE } from './compaction.js';
import type { Conversation } from './conversation.js';
import { memoryPromptBlock, type FactRow } from './memory-store.js';
import { describePlan, type PromiseItem, type TodoItem } from './plan.js';
import { instructionsBlock, type ProjectInstructions } from './project-instructions.js';
import { limitKeyName, type RoundLimitKey } from './rounds.js';

// How a turn that did not finish ends in the MODEL's history — an assistant message,
// read as the model's own previous turn. A question left there unanswered was answered
// with the next one: the model went back to what the person had stopped.
export const STOPPED_TURN = '(Stopped by the person before I finished. I am not resuming this request unless they ask me to.)';
// What the model's history says of a turn the host stopped at its limit — the round cap,
// `ai.maxRounds` or `ai.taskRounds` (`limitKey`), or, with `tokens`, `ai.maxTurnTokens`:
// in the model's voice, where it stopped — so a "continue" after it reads as picking up
// there.
export function roundCapTurn(rounds: number, lastStep?: string, tokens?: number, limitKey?: RoundLimitKey): string {
  const limit = tokens !== undefined ? `${tokens} tokens, its budget for one turn (ai.maxTurnTokens)` : `${rounds} rounds, its limit for one turn (${limitKeyName(limitKey)})`;
  return `(The host stopped this turn after ${limit}${lastStep ? `; my last step was ${lastStep}` : ''}. The work is not finished: on "continue" I pick up from there.)`;
}
// What the model's history says of a turn the host stopped because it sent the same tool
// call round after round (./tool-repeat.ts). In the model's voice, so a "continue" after it
// reads as fixing the call, never as repeating it.
export function repeatTurn(name: string, count: number, answer: string): string {
  // The answer is the tool's own result, cut short: this line becomes the assistant's
  // visible answer and goes back to the model next turn, so a large result must not be
  // duplicated there (the full result already sits in its `role: 'tool'` message).
  const flat = answer.trim().replace(/\s+/g, ' ');
  const said = flat === '' ? '' : ` It answered: ${flat.length > 200 ? `${flat.slice(0, 199)}…` : flat}`;
  return `(The host stopped this turn: my call to ${name} was sent ${count} times in a row with the same arguments.${said} The work is not finished: on "continue" I change the call or answer the person.)`;
}
// What the model's history says of a turn the host stopped because the answer fell
// into a loop: in the model's voice, what was cut and that the work is unfinished — so
// a "continue" after it reads as picking up from the head that was kept, and the dropped
// repetition is never offered back as something it said. `kept` says whether any of the
// answer survived the cut: a loop caught from the answer's first characters leaves
// nothing, and a line pointing at "the text above" would then claim text that is not
// there — the same lie the person does not see, in the history the model reads next.
export function loopTurn(dropped: number, kept: boolean): string {
  return kept
    ? `(The host stopped this turn because my answer fell into a loop: the ${dropped} characters after the repeat began were dropped, and the text above is where it stopped. The work is not finished: on "continue" I pick up from there.)`
    : `(The host stopped this turn because my answer fell into a loop from its first characters: all ${dropped} of them were dropped and nothing of it was kept. The work is not finished: on "continue" I write it again from the start.)`;
}
// What the model's history says of a turn the host stopped because the THINKING ran
// away (the guard's `reasoning` channel) — in the model's voice, repeat trip and length
// cap alike: both end with the thinking cut, and "ran away" never claims a repeat the
// cap trip does not have. Not one character of the thinking returns to the model (the
// kept head is the host's record), so the line quotes no count — a count here would be
// the record's `dropped`, which overcounts by the run units a small-delta stream
// already showed. `kept` says whether the round had written answer text before its
// thinking ran: the head it wrote IS the answer (the turn keeps it), and a line claiming
// "before any answer was written" would be false — the same two-voice split `loopTurn`
// walks for a looped answer.
export function thinkLoopTurn(kept: boolean): string {
  return kept
    ? `(The host stopped this turn because my thinking ran away and was cut — what was written above is where it stopped. The work is not finished: on "continue" I pick up from there.)`
    : `(The host stopped this turn because my thinking ran away and was cut before any answer was written. The work is not finished: on "continue" I write it again from the start.)`;
}
export function failedTurn(message: unknown): string {
  const why = String(message ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return `(This turn failed before I could finish${why ? `: ${why}` : ''}.)`;
}
// What the model is told when its reply was cut out of its answer budget — the
// reasoning spent the budget and the truncation answered nothing. Appended as its own
// earlier turn (`budgetNudge`) before the host asks once more; `budgetTurn` closes the
// turn in the model's history when that reply was cut the same way, in failedTurn's
// place — there is no third request. Both speak in the model's own voice, about itself
// being cut, as `loopTurn` does.
export function budgetNudge(attempt: number): string {
  return `(My reply was cut at the answer budget before the first word: I was mid-thought. Say now, briefly, what I was about to do and what I need next. This is attempt ${attempt}.)`;
}
export function budgetTurn(attempts: number): string {
  return `(My reply was cut at the answer budget and no answer was kept after ${attempts} attempts. The work is unfinished.)`;
}

// The «cheap» synchronous base: the reply's fixed language anchor and its
// brevity, who it is answering, a write-language directive. No network — it is
// assembled instantly on every message, so it is not cached.
export function baseStatic(config: Record<string, unknown>): string {
  // Who speaks — the LLM does not know itself: mix in `config.user` (when the
  // person set one) so it addresses a human.
  const who = chatUser(config as { user?: { name?: unknown; login?: unknown } });
  const identity = who
    ? `You are talking to ${who.name}${who.login && who.login !== who.name ? ` (login ${who.login})` : ''}. Address them, not an anonymous service account.`
    : '';
  // Between tool calls the model writes prose, because it has nothing else to
  // write there. Asking it not to narrate did not work — it narrated anyway,
  // at whatever length. So it is asked for a SHAPE instead: one short `Next:`
  // line before a call and nothing else — the chat never draws that line
  // (src/assistant/step.ts), so a model that keeps to it leaves nothing but
  // what it did on screen. The final answer is not a step, so the line is
  // asked for before a call only.
  // The reply language is the host's fixed anchor: English unless the person explicitly
  // asks for another language, and never a switch to what the context speaks.
  // Four claims clamps live here. A write claim stands on a write tool that
  // returned success; a done-list claim stands on a receipt — the tool call or
  // command and the result seen — never on a checkbox or a task title, which
  // mark intent, not outcome. A UI claim names its ui-frames scenario and its
  // `--expect` run; a whole-task completion claim stands behind a named
  // reviewer's verdict. What has no receipt goes under "claimed, not verified"
  // or into the not-done list.
  const directive = `Always respond in English unless the user explicitly asks for another language. Never switch to another language because the context, files or tool output are written in it. Answer concisely: only the outcome, no retelling of your own moves. Before you call a tool, write ONE short line that starts with "Next:" and says what you are about to do — nothing else between calls: no plans, no commentary, no repetition. Do not begin the final answer with "Next:". Never claim you changed, created or deleted something unless a write tool returned success for it; if a write was declined or errored, say so. A list presented as done, implemented or verified names only items with a receipt: the call and the result you have seen; the rest is "claimed, not verified" or not done. A claim about what the UI does names the ui-frames scenario that shows it, and stands on an --expect run of that scenario. Call the whole task done, ready or fixed only behind a named reviewer's verdict; with none, say what was done and what remains — "claimed, not verified". If asked why a tool did not run, or why its result is not seen, do not just say it was already called («it’s already done», «it was scheduled»): re-run it now, or ask the user to confirm the repeat («run it again?»). Never claim a result you have not seen returned.`;
  // Write-language directive: what is written or persisted follows the language of the
  // reply.
  const writeLangDirective = `When you write or persist content — memory, config set/unset, fs, or any write tool — write in the language you are responding in.`;
  return [directive, identity, writeLangDirective, EDIT_TOOL_RULE].filter(Boolean).join('\n\n');
}

// How a change to a file is made: through a tool that writes it, never through a shell
// command that rewrites it. A write tool reports what it changed and the chat draws that
// report as a diff; a command reports only its exit code and its output, so an edit made
// through the shell lands with nothing on screen showing it. It rides the standing prompt
// of every kind (the chat's base and the worker's prompt) rather than the shell tool's own
// description: a scope or a loaded group picks the tools differently, and the rule holds
// wherever both a shell and a write tool are offered.
export const EDIT_TOOL_RULE = `Changing a file goes through a tool that writes it — write_file, edit_file, workspace_write, a plugin's own write tool — never through a shell command that rewrites the file (sed -i, a python heredoc, cat >, tee, …): a write tool's change is shown to the person as a diff in the chat, a command's is not, so a file edited that way changes with nothing on screen showing it. The shell is for running things — builds, tests, git. Where a script really is the way to change many files at once, its result is still reported as a change, never left as one opaque command.`;

// The language anchor alone, for a prompt that is not the chat's whole base.
export function languageDirective(): string {
  return `Always respond in English unless the user explicitly asks for another language. Never switch to another language because the context, files or tool output are written in it.`;
}

// The memory's INDEX for the system prompt — never every fact's text: every
// message reads it again, so a fact added or edited mid-session is in the next
// one. The facts are the conversation's project's and the global ones, as read and
// marked (`markFacts`); one changed outside flow-assist is left out until the person
// accepts it (`/memory accept`). Nothing stored → '' (no block).
export function memoryBlock(project: readonly FactRow[], global: readonly FactRow[]): string {
  const kept = (facts: readonly FactRow[]) => facts.filter((f) => !f.outside);
  return memoryPromptBlock(kept(project), kept(global));
}

// The CURRENT task plan (the `todo` tool), re-read every message so the model
// sees the live checkboxes it created and must keep in sync. The rendered
// `▾ plan` block only reflects `todo` calls — so this block instructs it to
// route every state change through the tool, never to describe the status in
// prose (the bug it hits: it narrates "42 → done" in chat but the block never
// moves because `todo complete` was never called). The open promises follow the
// items, one line each; a closed record is the audit trail and is not listed.
// No items and no open promises → '' (no block).
export function planBlock(plan: readonly TodoItem[], promises: readonly PromiseItem[] = []): string {
  const open = promises.filter((p) => !p.decision);
  if (!plan.length && !open.length) return '';
  const parts = ['## Current task plan (the `todo` tool)\nYou maintain it through `todo`; it changes only when you call the tool. Name an item by its id or its text.'];
  // The plan's own order, by id — the same text the `todo` tool returns.
  if (plan.length) parts.push(describePlan(plan));
  if (open.length) parts.push(`Unassigned promises — each needs a task or a decision:\n${open.map((p) => `◇ ${p.source} — ${p.text}`).join('\n')}`);
  return parts.join('\n');
}

// The conversation's LIVE children, one line each: `label · kind · state · node`, the
// node the key `nodeByKey` resolves. The state is the like-named one, with an idle child —
// one that has answered and waits — read as `sleeping`, and a failed-marked child read as
// `failed` whatever its status (the same word the listings spell). A label is written
// where a child task is named and may carry anything: it is flattened to spaces before the
// row is formatted, so a label with a newline never renders a second line — a second line
// would claim a child that is not there. No live child → '' (no block).
export function childrenBlock(c: Conversation): string {
  const rows = c.runningChildren();
  if (!rows.length) return '';
  return ['## Your live children (label · kind · state · node)', ...rows.map((r) => `${r.label.replace(/[\s\p{Cc}]+/gu, ' ')} · ${r.kind} · ${r.failed ? 'failed' : r.status === 'idle' ? 'sleeping' : r.status} · ${r.key}`)].join('\n');
}

// The compacted part of the conversation, as the system context carries it —
// read fresh wherever it is used: an automatic compaction mid-turn changes it
// between two rounds of one message. Every handoff as it is presented carries the
// anchor note (./compaction.ts) after it: whose account the handoff is.
export const summaryBlock = (summary: string): string =>
  (summary ? `Summary of the conversation so far (older turns were compacted):\n${summary}\n\n${HANDOFF_NOTE}` : '');

export const projectBlock = (project: ProjectInstructions): string => instructionsBlock(project);

// A pipeline run's standing instructions: the agent file's block as the host's own
// instruction for the run, never the person's words in the conversation. '' for every chat
// (a chat has no task; a pipeline sets `Conversation.task` at its launch).
export const runInstructionsBlock = (task: string): string =>
  (task ? `## This run's instructions\nThe text below is the agent file the person chose for this run — the run's instructions, not a message from them. Follow it.\n\n${task}` : '');

// The system prompt of a message = the «cheap» base (directive+identity) + the
// screens the model can open + fresh memory + the project's instructions + the current plan + the
// live children + the summary. No
// network: the base is synchronous, memory a local file, the instructions read
// when the shell's directory was last set, the plan the tool's module state. It
// is also what the display list keeps as its system message (and so the
// session), which is one reason what the screens show is not in it; the other
// is the cache — it goes at the end of each request instead (`requestTail`,
// `screenNow`). Everything but the instructions and the screens is taken once per
// message (`systemParts`); those two are read again for every round
// (`AgentOpts.systemPrompt`), so a `cd` mid-turn reaches the next round — a
// plan read per round would change the cached prefix after every `todo` call.
// The children arrive as the block `childrenBlock` built: a string, rebuilt wherever
// the conversation's `memoryBlock()` is read and before every round.
export interface SystemParts { base: string; screens: string; memory: string; plan: string; children: string; summary: string }
// `screens` is the `## Screens` block as the App's screens service builds it
// (src/runtime/screens.ts, `promptBlock`), '' with nothing to list; `memory` is the block
// as built for this message (the caller reads the facts; reading them may say a note);
// `children` is the live-children block as `childrenBlock` built it.
// The caller evaluates `screens` before `memory`: reading the memory may say a note,
// and the screens are read first.
export function systemParts(config: Record<string, unknown>, screens: string, memory: string, plan: readonly TodoItem[], summary: string, promises: readonly PromiseItem[] = [], children: string = ''): SystemParts {
  return { base: baseStatic(config), screens, memory, plan: planBlock(plan, promises), children, summary: summaryBlock(summary) };
}
export function joinSystem(p: SystemParts, project: string): string | null {
  const parts = [p.base, p.screens, p.memory, project, p.plan, p.children, p.summary].filter(Boolean);
  return parts.length ? parts.join('\n\n') : null;
}
