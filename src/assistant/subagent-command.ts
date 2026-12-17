// `/subagent`: what the person's line means, how a job is named, how the listing reads
// (ask-children-spec.md (subagent command)). Pure text in, text out; the chat starts, lists and
// stops through the conversation.
import { formatDuration } from './duration.js';
import type { EndedChild, RunningChild } from './conversation-types.js';
import { paramsText, type AgentSource } from './agent-file.js';
import type { FoundAgents } from './agent-find.js';
import { standingNow, type AgentStanding } from './agent-trust.js';

export type SubagentLine =
  | { kind: 'list'; all?: boolean }
  | { kind: 'agents' }
  | { kind: 'agent'; name: string; args: string; withContext: boolean; auto: boolean }
  | { kind: 'stop'; target: string }
  | { kind: 'close'; target: string }
  | { kind: 'tell'; target: string; text: string }
  | { kind: 'start'; prompt: string; withContext: boolean; auto: boolean }
  | { kind: 'error'; text: string };

const FLAGS = ['--with-context', '--auto'] as const;

// The flags at the start of `rest`, and what follows them.
function takeFlags(text: string): { withContext: boolean; auto: boolean; rest: string } {
  let rest = text;
  let withContext = false;
  let auto = false;
  for (;;) {
    const flag = FLAGS.find((f) => rest === f || rest.startsWith(`${f} `) || rest.startsWith(`${f}\n`) || rest.startsWith(`${f}\t`));
    if (!flag) break;
    if (flag === '--auto') auto = true; else withContext = true;
    rest = rest.slice(flag.length).trimStart();
  }
  return { withContext, auto, rest };
}

// The rest of the line after `/subagent` as the person typed it: spacing and line breaks
// inside the prompt are kept, since the prompt is the work. `--with-context` and `--auto`
// count only as the first words; `stop`, `close` and `tell` as the very first word are
// those commands (a prompt that starts with one of the words is written another way);
// `list` alone and `list all` are the listing — a prompt that starts with `list` any other
// way stays a prompt. A first word that starts with `@` names an agent file: `@` alone
// lists them, `@name …` starts one with the rest of the line as its arguments.
export function parseSubagentLine(raw: string): SubagentLine {
  let rest = raw.trim();
  if (!rest) return { kind: 'list' };
  const at = /^@(\S*)(?:\s+([\s\S]*))?$/.exec(rest);
  if (at) {
    if (!at[1]) return { kind: 'agents' };
    const flags = takeFlags((at[2] ?? '').trim());
    return { kind: 'agent', name: at[1], args: flags.rest, withContext: flags.withContext, auto: flags.auto };
  }
  const stop = /^stop(?:\s+([\s\S]*))?$/i.exec(rest);
  if (stop) {
    const target = (stop[1] ?? '').trim();
    return target ? { kind: 'stop', target } : { kind: 'error', text: '/subagent stop takes a number from the list or a name — /subagent lists them' };
  }
  const close = /^close(?:\s+([\s\S]*))?$/i.exec(rest);
  if (close) {
    const target = (close[1] ?? '').trim();
    return target ? { kind: 'close', target } : { kind: 'error', text: '/subagent close takes a number from the list or a name — /subagent lists them' };
  }
  const tell = /^tell(?:\s+([\s\S]*))?$/i.exec(rest);
  if (tell) {
    const body = (tell[1] ?? '').trim();
    const at = body.search(/\s/);
    const target = at < 0 ? body : body.slice(0, at);
    const text = at < 0 ? '' : body.slice(at).trim();
    return target && text ? { kind: 'tell', target, text } : { kind: 'error', text: '/subagent tell takes a number from the list or a name, then the message — /subagent lists them' };
  }
  const list = /^list(?:\s+(all))?$/i.exec(rest);
  if (list) return list[1] ? { kind: 'list', all: true } : { kind: 'list' };
  const { withContext, auto, rest: prompt } = takeFlags(rest);
  rest = prompt;
  if (!rest) return { kind: 'error', text: '/subagent needs a prompt after its flags — what should it do?' };
  return { kind: 'start', prompt: rest, withContext, auto };
}

const LABEL_WORDS = 3;
const LABEL_MAX = 24;

// The label a start line would take, before `uniqueLabel` suffixes it: the cut the
// start refusal checks a live failed child's label against.
export function baseSubagentLabel(prompt: string): string {
  const words = prompt.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.slice(0, LABEL_WORDS).join('-').slice(0, LABEL_MAX).replace(/-+$/, '') || 'subagent';
}

// A short one-line name cut from the prompt's first words, unique among `taken` (the
// conversation's live children): `-2`, `-3` after it.
export function subagentLabel(prompt: string, taken: readonly string[]): string {
  return uniqueLabel(baseSubagentLabel(prompt), taken);
}

// `base`, or `base-2`, `base-3` … when a live label has it.
export function uniqueLabel(base: string, taken: readonly string[]): string {
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

// The refusal a start gets when a live failed child holds the label it would take: the
// same brief re-run as a duplicate is what `tell` resumes instead. null when none does —
// every other collision keeps `uniqueLabel`'s suffixing. The target is one `tell`
// resolves: the label when exactly one LIVE child carries it (a hidden resting twin
// counts — `tell` reads a label against the live children), else the number the current
// listing prints, when a number read the way `tell` reads one names this child and no
// other, else the node key — the one target that is never ambiguous.
export function failedLabelRefusal(running: readonly RunningChild[], base: string): string | null {
  const child = running.find((c) => !!c.failed && labelOverBase(c.label, base));
  if (!child) return null;
  const refusal = (target: string): string =>
    `«${base}» holds a failed child — tell ${target} continue to resume, or close it first`;
  const lower = child.label.toLowerCase();
  const same = (c: RunningChild): boolean => c.label.toLowerCase() === lower;
  if (running.filter(same).length === 1) return refusal(child.label);
  // The failed child is always a listed row (a failed one never rests), and its row's
  // number names it only when the k-th live child of the label — k the same-labelled
  // rows the listing prints ahead of it — is this one: how `tellTargetIndex` reads a
  // number.
  const listed = listedChildren(running);
  const at = listed.indexOf(child);
  if (at >= 0) {
    const k = listed.slice(0, at).filter(same).length;
    const hits = running.flatMap((c, i) => (same(c) ? [i] : []));
    if (hits[k] === running.indexOf(child)) return refusal(String(at + 1));
  }
  return refusal(child.key);
}

// Whether a failed child's label is one a start's base cut covers: the base itself, or
// the base with `uniqueLabel`'s `-N` suffix — the label an earlier collision left, whose
// base a fresh brief still cuts to.
const labelOverBase = (label: string, base: string): boolean =>
  label === base || (label.startsWith(`${base}-`) && /^-\d+$/.test(label.slice(base.length)));

// The running children that carry a label, in listing order, and which of them a listed
// number means: the k-th one, where k counts how many rows before it in `listed` carry the
// same label. Labels can repeat (a task the model started may share a subagent's), and a
// number must name the one row it was printed on.
function nthWithLabel(running: readonly RunningChild[], listed: readonly string[], number: number, fold: boolean): { label: string; at: number } | null {
  const label = listed[number - 1];
  if (label === undefined) return null;
  const same = (l: string): boolean => (fold ? l.toLowerCase() === label.toLowerCase() : l === label);
  const k = listed.slice(0, number - 1).filter(same).length;
  const hits = running.flatMap((c, i) => (same(c.label) ? [i] : []));
  return { label, at: hits[k] ?? -1 };
}

// The running child a `stop` names, as an index into `running`: a number is read against
// `listed`, the labels of the listing the person last saw (null when none was printed),
// so a job that ended since leaves its number unanswered instead of shifting the others;
// a name is read against the live children. -1 for none.
export function stopTargetIndex(running: readonly RunningChild[], target: string, listed: readonly string[] | null): number {
  if (/^\d+$/.test(target)) return listed ? (nthWithLabel(running, listed, Number(target), false)?.at ?? -1) : -1;
  const wanted = target.toLowerCase();
  return running.findIndex((c) => c.label.toLowerCase() === wanted);
}

// The live child a `close` names, as an index into `running`: it reads its target the way
// `stopTargetIndex` does — a number against the listing the person last saw (a close names
// the row it was printed on, sleeping or working), a name against the live children. -1 for
// none.
export function closeTargetIndex(running: readonly RunningChild[], target: string, listed: readonly string[] | null): number {
  return stopTargetIndex(running, target, listed);
}

// The child a `tell` names, as an index into `running`: a number is read against `listed`
// as `stopTargetIndex` reads it (it names exactly the row it was printed on), a name
// against the live children. `many` holds the numbers (as the listing counts them) of
// every child that answers to a name; a number never gets it. null for none.
export function tellTargetIndex(running: readonly RunningChild[], target: string, listed: readonly string[] | null): { at: number } | { many: number[] } | null {
  if (/^\d+$/.test(target)) {
    const hit = listed ? nthWithLabel(running, listed, Number(target), true) : null;
    return hit && hit.at >= 0 ? { at: hit.at } : null;
  }
  const lower = target.toLowerCase();
  const hits = running.flatMap((c, i) => (c.label.toLowerCase() === lower ? [i] : []));
  if (hits.length > 1) return { many: hits.map((i) => i + 1) };
  return hits.length ? { at: hits[0]! } : null;
}

const tokenText = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

// The live children whose rows the listing draws: a resting one (idle, its last run ended
// with an answer) is folded behind the summary line unless `all` asks for every row, and a
// failed one is never resting. The callers read their number targets against these rows
// alone — a hidden child is reached by label, never by number, until the listing shows it.
export function listedChildren(running: readonly RunningChild[], all = false): readonly RunningChild[] {
  if (all) return running;
  return running.filter((c) => !(c.status === 'idle' && !!c.resting && !c.failed));
}

// The line the resting rows fold behind: the person's names the way back (`list all`), the
// model's (`forModel`) names the reach that survives the fold — tell and close take a label.
export function restingLine(n: number, forModel = false): string {
  return forModel
    ? `◦ ${n} children resting (tell and close still reach them by label)`
    : `◦ ${n} children resting — list all to show them`;
}

// The listing: the live ones numbered (what `stop`, `close` and `tell` take — the numbers
// count the LISTED rows, so a hidden child has none), the resting ones folded behind one
// line unless `all` asks for every row, then the ended ones with the end they had. The
// folded line's route hint follows the audience: the person's names `list all`, the
// model's (`forModel`) names the label reach. A conversation with neither says so.
export function subagentListing(running: readonly RunningChild[], ended: readonly EndedChild[], now = Date.now(), opts?: { all?: boolean; forModel?: boolean }): string {
  if (!running.length && !ended.length) return 'no subagents here';
  const shown = listedChildren(running, opts?.all === true);
  const resting = running.length - shown.length;
  const lines: string[] = [];
  shown.forEach((c, i) => {
    const state = c.failed ? 'failed' : c.status === 'delayed' ? `in ${formatDuration(Math.max(0, (c.until ?? now) - now))}` : c.status === 'idle' && c.answered ? 'answered' : c.status === 'idle' ? 'sleeping' : c.status;
    const spent = c.status === 'working' && c.startedAt !== null ? ` · ${formatDuration(now - c.startedAt)}` : '';
    lines.push(`${i + 1} · ${c.label}${c.kind === 'task' ? ' (task)' : ''} · ${state}${spent}`);
  });
  if (resting > 0) lines.push(restingLine(resting, !!opts?.forModel));
  for (const e of ended) {
    const verdict = e.outcome === 'answer' ? 'done' : e.outcome === 'failed' ? 'failed' : e.outcome === 'stopped' ? 'stopped' : e.outcome;
    // What its end reported is printed; where it reported nothing (a child stopped
    // before it cost anything measurable), the line says only how it ended.
    const spent = e.ms !== undefined ? ` · ${formatDuration(e.ms)}` : '';
    lines.push(`${e.label}${e.kind === 'task' ? ' (task)' : ''} · ${verdict}${spent}${e.tokens ? ` · ${tokenText(e.tokens)} tokens` : ''}`);
  }
  return lines.join('\n');
}

const sourceText = (s: AgentSource): string => (s.kind === 'plugin' ? `plugin ${s.plugin}` : s.kind);

// The mark of a file the model cannot start, and what the listing adds to it.
export const standingTag = (s: AgentStanding): string => s === 'unrecorded' ? 'unrecorded' : s === 'changed' ? 'changed since recorded' : '';
export const standingNote = (s: AgentStanding): string => s === 'recorded' ? ' · recorded' : ` · ${standingTag(s)} — the model cannot start it until you start it once`;

// What `/subagent @` offers: each agent with its description, and the mark of one the
// model cannot start.
export function agentCompletions(found: Pick<FoundAgents, 'agents'>, standing: (a: FoundAgents['agents'][number]) => AgentStanding = standingNow()): { value: string; label: string }[] {
  return found.agents.map((a) => ({ value: `@${a.id}`, label: [a.description, standingTag(standing(a))].filter(Boolean).join(' · ') }));
}

// The agent files found, as a note. A note is drawn as markdown, where single line
// breaks join, so each agent and each error is a list item: the agent with its
// description, its parameters and where it comes from, a person's agent hidden by the
// project's marked; every file with errors as `path:line: message`. With `shell.roots`
// unset it says the project's agents are not read.
export function agentListing(found: FoundAgents, standing: (a: FoundAgents['agents'][number]) => AgentStanding = standingNow()): string {
  const item = (a: FoundAgents['agents'][number], extra = ''): string => `- @${a.id} — ${a.description} · ${a.params.length ? `${paramsText(a.params)} · ` : ''}${sourceText(a.source)}${extra}`;
  const blocks: string[] = [];
  const agents = [...found.agents.map((a) => item(a, standingNote(standing(a)))), ...found.shadowed.map((a) => item(a, ' (shadowed by the project\'s agent of this name)'))];
  blocks.push(agents.length ? agents.join('\n') : 'no agents found');
  if (found.errors.length) blocks.push(found.errors.map((e) => `- ${e.path}:${e.line}: ${e.message}`).join('\n'));
  if (!found.projectRead) blocks.push('the project\'s agents are not read — shell.roots is not set');
  return blocks.join('\n\n');
}
