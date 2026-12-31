// The chat's `/pipeline`, `/schedule` and `/triggers`: what the words after a command
// mean, which client verb they call, and the one note the person reads back. The brain
// holds the files, the config and the ledger and nothing here writes one: every write —
// `/pipeline disable` and `enable` over the person's `pipelines.disabled` list included —
// is a daemon verb, written there through the same writer `config set` uses. Every answer
// is for the person: nothing said here reaches the model, and the chat draws it as a note
// (a refusal as its error line).
import { paramsText, type AgentSource } from './agent-file.js';
import type { FoundAgent } from './agent-find.js';
import type { ArgSpec, PipelineDef, PipelineEntry } from './pipeline-defs.js';
import { scheduleSpecFromArgs } from './schedules.js';
import type {
  BrainClient, PipelineDetailReply, PipelineListReply, PipelineRunOptions, PipelineRunResult, RunRow, ScheduleEntryRow,
  TriggerRow, WriteOutcome,
} from '../server/protocol.js';

// What a command answers the chat: the note the person reads, or the one refusal line.
export type CommandAnswer = { note: string } | { refused: string };

// The verbs the three commands speak, as each command needs them: the brain's client, or
// a test's own.
export type PipelineVerbs = Pick<BrainClient, 'pipelineList' | 'pipelineDetail' | 'pipelineRun' | 'pipelineEnable' | 'pipelineDisable'>;
export type ScheduleVerbs = Pick<BrainClient, 'scheduleList' | 'scheduleAdd' | 'schedulePause' | 'scheduleResume' | 'scheduleRemove'>;
export type TriggerVerbs = Pick<BrainClient, 'triggersList' | 'triggersPause' | 'triggersResume'>;

// Where the chat is when `/pipeline` runs: the project the session lives in — where the
// definitions are read and the run starts; absent, the person's and the plugins'
// definitions are read and the run has no project — and the person's config as the chat
// holds it, read for the state words a listing and a detail draw (the writes go through
// the daemon's own verbs).
export interface PipelineCommandEnv {
  project?: string;
  config: Record<string, unknown>;
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
const cut = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);

// The words of a line as typed: whitespace separates them, and a quoted span (`"a b"`,
// `k="a b"`) stays one word with its quotes taken away — an argument's value may hold a
// space without a second syntax.
export function splitWords(raw: string): string[] {
  const words: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let open = false;
  for (const ch of raw) {
    if (quote !== null) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; open = true; continue; }
    if (/\s/.test(ch)) {
      if (open) { words.push(cur); cur = ''; open = false; }
      continue;
    }
    cur += ch;
    open = true;
  }
  if (open) words.push(cur);
  return words;
}

// ─── the words ───────────────────────────────────────────────────────────────

export type PipelineLine =
  | { kind: 'list' }
  | { kind: 'show'; name: string }
  | { kind: 'run'; name: string; args: Record<string, string>; dryRun: boolean }
  | { kind: 'enable'; name: string }
  | { kind: 'disable'; name: string }
  | { kind: 'bad'; refused: string };

// The words after `/pipeline`: the verb first (`list` when none is given), then what the
// verb takes. `status` and `show` are one read. `run` takes a pipeline name, `k=v`
// arguments (split at the first `=`, a quoted value may hold a space) and `--dry-run`,
// which stands anywhere on the line; a word starting with `-` that is not that flag is
// refused by name.
export function parsePipelineLine(raw: string): PipelineLine {
  const words = splitWords(raw);
  const verb = (words[0] ?? 'list').toLowerCase();
  const rest = words.slice(1);
  const one = (what: string): string | { refused: string } =>
    rest.length === 1 ? rest[0]! : { refused: `/pipeline ${what} takes one pipeline name` };
  if (verb === 'list') return rest.length ? { kind: 'bad', refused: '/pipeline list takes no more words' } : { kind: 'list' };
  if (verb === 'show' || verb === 'status') {
    const name = one(verb);
    return typeof name === 'string' ? { kind: 'show', name } : { kind: 'bad', refused: name.refused };
  }
  if (verb === 'enable' || verb === 'disable') {
    const name = one(verb);
    return typeof name === 'string' ? { kind: verb, name } : { kind: 'bad', refused: name.refused };
  }
  if (verb === 'run') return parseRunLine(rest);
  return { kind: 'bad', refused: `/pipeline takes list, show, status, run, enable or disable — not «${words[0]}»` };
}

function parseRunLine(words: readonly string[]): PipelineLine {
  let name: string | undefined;
  let dryRun = false;
  const args: Record<string, string> = {};
  for (const word of words) {
    if (word === '--dry-run') { dryRun = true; continue; }
    if (word.startsWith('-')) return { kind: 'bad', refused: `/pipeline run: unknown flag "${word}" — it takes k=v arguments and --dry-run` };
    if (name === undefined) { name = word; continue; }
    const eq = word.indexOf('=');
    if (eq < 0) return { kind: 'bad', refused: `/pipeline run: an argument is written k=v (met «${word}»)` };
    const key = word.slice(0, eq);
    if (!key) return { kind: 'bad', refused: `/pipeline run: an argument needs a name — «${word}»` };
    args[key] = word.slice(eq + 1);
  }
  if (name === undefined) return { kind: 'bad', refused: '/pipeline run takes a pipeline name — /pipeline run <name> [k=v …] [--dry-run]' };
  return { kind: 'run', name, args, dryRun };
}

export type ScheduleLine =
  | { kind: 'list' }
  | { kind: 'add'; words: string[] }
  | { kind: 'pause'; id: string }
  | { kind: 'resume'; id: string }
  | { kind: 'remove'; id: string }
  | { kind: 'bad'; refused: string };

// The words after `/schedule`: the verb first (`list` when none is given). `add` keeps
// the rest of the line as the CLI's own words (`scheduleSpecFromArgs`), with a cron line
// typed as its five fields joined back into one word (`addWords`).
export function parseScheduleWords(raw: string): ScheduleLine {
  const words = splitWords(raw);
  const verb = (words[0] ?? 'list').toLowerCase();
  const rest = words.slice(1);
  if (verb === 'list') return rest.length ? { kind: 'bad', refused: '/schedule list takes no more words' } : { kind: 'list' };
  if (verb === 'add') return rest.length ? { kind: 'add', words: addWords(rest) } : { kind: 'bad', refused: '/schedule add takes a line and a pipeline — /schedule add <line> <pipeline>' };
  if (verb === 'pause' || verb === 'resume' || verb === 'remove') {
    return rest.length === 1 ? { kind: verb, id: rest[0]! } : { kind: 'bad', refused: `/schedule ${verb} takes one entry id` };
  }
  return { kind: 'bad', refused: `/schedule takes list, add, pause, resume or remove — not «${words[0]}»` };
}

// The words of a `/schedule add`: the flags stay their own words, and the positional
// words become the CLI's — the cron line as one word (the person types its five fields
// apart), the pipeline after it. `--at` and `--every` name their own kind, so their words
// pass through as typed. A flag the builder does not know starts with `-` and passes
// through, to be refused by name there.
const VALUE_FLAGS = new Set(['-p', '--project', '--tz', '--arg', '--id', '--at', '--every']);
const BARE_FLAGS = new Set(['--dry-run', '--no-catch-up']);

function addWords(words: readonly string[]): string[] {
  if (words.includes('--at') || words.includes('--every')) return [...words];
  const positionals: string[] = [];
  const flags: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (VALUE_FLAGS.has(w)) { flags.push(w, ...(i + 1 < words.length ? [words[i + 1]!] : [])); i += 1; continue; }
    if (BARE_FLAGS.has(w) || w.startsWith('-')) { flags.push(w); continue; }
    positionals.push(w);
  }
  const line = positionals.length > 2 ? [positionals.slice(0, -1).join(' '), positionals.at(-1)!] : positionals;
  return [...line, ...flags];
}

export type TriggersLine = { kind: 'list' } | { kind: 'pause'; rule: string } | { kind: 'resume'; rule: string } | { kind: 'bad'; refused: string };

// The words after `/triggers`: the verb first (`list` when none is given), then the rule.
export function parseTriggersLine(raw: string): TriggersLine {
  const words = splitWords(raw);
  const verb = (words[0] ?? 'list').toLowerCase();
  const rest = words.slice(1);
  if (verb === 'list') return rest.length ? { kind: 'bad', refused: '/triggers list takes no more words' } : { kind: 'list' };
  if (verb === 'pause' || verb === 'resume') {
    return rest.length === 1 ? { kind: verb, rule: rest[0]! } : { kind: 'bad', refused: `/triggers ${verb} takes one rule name` };
  }
  return { kind: 'bad', refused: `/triggers takes list, pause or resume — not «${words[0]}»` };
}

// ─── the person's own lever over a pipeline ──────────────────────────────────

// The pipeline names the person's settings turn off: `pipelines.disabled`.
function disabledNames(config: Record<string, unknown>): readonly string[] {
  const raw = (config as { pipelines?: { disabled?: unknown } }).pipelines?.disabled;
  return Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string') : [];
}

// Which lever turns a pipeline off: the entry's own `off` mark from the daemon's read
// wins when present; else the person's own list when it names the pipeline, then the
// definition's `disabled: true`; undefined when it is on.
function offOf(entry: PipelineEntry, config: Record<string, unknown>): 'you' | 'file' | undefined {
  if (entry.off !== undefined) return entry.off;
  if (disabledNames(config).includes(entry.name)) return 'you';
  if (entry.def?.disabled) return 'file';
  return undefined;
}

const STATE_WORD: Record<'you' | 'file', string> = { you: 'state: off by you', file: 'state: off in the file' };

// ─── the notes ───────────────────────────────────────────────────────────────

export function pipelineListNote(reply: PipelineListReply, config: Record<string, unknown>, project?: string): string {
  const blocks: string[] = [];
  const rows = reply.rows.map((e) => pipelineListRow(e, config));
  const shadowed = reply.shadowed.map((s) => `- /pipeline ${s.name} — not offered (shadowed by the project's pipeline of this name)`);
  if (rows.length || shadowed.length) {
    blocks.push(['Pipelines — /pipeline show <name> reads one, /pipeline run <name> starts one:', ...rows, ...shadowed].join('\n'));
  } else {
    blocks.push(`no pipelines${project ? ` for ${project}` : ''} yet — a definition is pipelines/<name>.yaml in the person's files or .flow-assist/pipelines/<name>.yaml in the project`);
  }
  if (reply.errors.length) blocks.push(reply.errors.map((e) => `- ${e.path}: ${e.message}`).join('\n'));
  return blocks.join('\n\n');
}

function pipelineListRow(entry: PipelineEntry, config: Record<string, unknown>): string {
  if (entry.broken !== undefined) return `- /pipeline ${entry.name} — broken: ${entry.broken}`;
  const def = entry.def;
  if (!def) return `- /pipeline ${entry.name} — no definition`;
  const parts: string[] = [];
  if (def.description) parts.push(oneLine(def.description));
  parts.push(`agent ${def.agent}`);
  const args = Object.keys(def.args);
  if (args.length) parts.push(`args ${args.join(', ')}`);
  const off = offOf(entry, config);
  parts.push(off === 'you' ? 'off by you' : off === 'file' ? 'off in the file' : 'on');
  return `- /pipeline ${entry.name} — ${parts.join(' · ')}`;
}

const sourceText = (s: AgentSource): string => (s.kind === 'plugin' ? `plugin ${s.plugin}` : s.kind);

// The three lines the detail draws of the agent file, its arguments and who may run it —
// `/pipeline show` and the desk's detail panel read the same words.
export const agentLine = (a: FoundAgent): string => {
  const parts = [a.id, sourceText(a.source)];
  if (a.params.length) parts.push(paramsText(a.params));
  if (a.scope) parts.push(`scope ${a.scope}`);
  if (a.skills.length) parts.push(`skills ${a.skills.join(', ')}`);
  if (a.model) parts.push(`model ${a.model}`);
  return parts.join(' · ');
};

export const argsLine = (args: Record<string, ArgSpec>): string =>
  Object.entries(args)
    .map(([name, spec]) => {
      const notes: string[] = [spec.type];
      if (spec.required === false) notes.push('optional');
      if (spec.default !== undefined) notes.push(`default ${String(spec.default)}`);
      return `${name} (${notes.join(', ')})`;
    })
    .join(', ');

export const allowLine = (def: PipelineDef): string => {
  if (def.allow === '*') return 'any plugin';
  return def.allow.length ? def.allow.join(', ') : 'no plugin';
};

// One schedule entry as `pipelineDetail` and `/schedule list` draw it: its id, its kind,
// the pipeline it starts, when it next fires (or that it is spent), which lever turned it
// off and why it cannot fire.
export function scheduleRow(row: ScheduleEntryRow): string {
  const kind = row.cron !== undefined ? row.cron : row.at !== undefined ? `at ${row.at}` : row.every !== undefined ? `every ${row.every}` : 'no kind';
  const next = row.spent ? 'spent' : row.nextAt ? `next ${row.nextAt}` : 'not planned';
  const parts = [kind, row.pipeline, next];
  if (row.off === 'you') parts.push('off by you');
  else if (row.off === 'file') parts.push('off in the file');
  if (row.broken !== undefined) parts.push(`broken: ${row.broken}`);
  return `- ${row.id} — ${parts.join(' · ')}`;
}

// One run as the ledger keeps it: a rehearsal where it was one, how it ended and what it
// declared, when it began, and the session it lived in.
export function runRow(r: RunRow): string {
  const parts: string[] = [];
  if (r.dryRun) parts.push('rehearsal');
  if (r.verdict === 'outcome') {
    const summary = r.summary ? ` «${cut(oneLine(r.summary), 80)}»` : '';
    parts.push(`${r.outcomeStatus ? `outcome ${r.outcomeStatus}` : 'outcome'}${summary}`);
  } else if (r.verdict === 'stopped') parts.push('stopped');
  else if (r.verdict === 'cancelled') parts.push('cancelled');
  else parts.push('open');
  parts.push(r.startedAt);
  if (r.sessionId) parts.push(`session ${r.sessionId}`);
  return `- ${parts.join(' · ')}`;
}

// One pipeline as `/pipeline show` and `/pipeline status` draw it: its description, the
// agent file it names with its source and parameters, its arguments and who may run it,
// the person's own lever, the schedules that start it and the runs that carry its name.
export function pipelineDetailNote(reply: Extract<PipelineDetailReply, { ok: true }>, config: Record<string, unknown>): string {
  const entry = reply.entry;
  const def = entry.def;
  const lines: string[] = [def?.description ? `${entry.name} — ${oneLine(def.description)}` : entry.name];
  if (entry.broken !== undefined) lines.push(`broken: ${entry.broken}`);
  if (def) {
    lines.push(`agent: ${reply.agent ? agentLine(reply.agent) : `${def.agent} — not found`}`);
    lines.push(`args: ${Object.keys(def.args).length ? argsLine(def.args) : 'none'}`);
    lines.push(`allow: ${allowLine(def)}`);
    const off = offOf(entry, config);
    lines.push(off ? STATE_WORD[off] : 'state: on');
  }
  if (reply.scheduleError !== undefined) lines.push(`schedules: none read — ${reply.scheduleError}`);
  else if (reply.schedules.length) lines.push([`schedules (${reply.schedules.length}):`, ...reply.schedules.map(scheduleRow)].join('\n'));
  else lines.push('schedules: none');
  if (reply.runs.length) {
    const shown = reply.runs.slice(0, 5);
    const more = reply.runs.length > shown.length ? [`… ${reply.runs.length - shown.length} more`] : [];
    lines.push([`runs (${reply.runs.length}, newest first):`, ...shown.map(runRow), ...more].join('\n'));
  } else lines.push('runs: none');
  return lines.join('\n');
}

export function scheduleListNote(rows: readonly ScheduleEntryRow[]): string {
  if (!rows.length) return 'no schedule entries yet — /schedule add <line> <pipeline> adds one';
  return ['Schedules — /schedule pause <id> turns one off, /schedule resume <id> turns it back on:', ...rows.map(scheduleRow)].join('\n');
}

export function triggersListNote(rows: readonly TriggerRow[]): string {
  if (!rows.length) return 'no bindings — a rule is bound in your config under triggers';
  const item = (r: TriggerRow): string => {
    const parts = [r.pipelines.length ? r.pipelines.join(', ') : 'no pipelines'];
    if (r.project !== undefined) parts.push(`project ${r.project}`);
    if (r.paused) parts.push('paused');
    return `- ${r.rule} — ${parts.join(' · ')}`;
  };
  return ['Triggers — /triggers pause <rule> pauses a binding, /triggers resume <rule> resumes it:', ...rows.map(item)].join('\n');
}

// ─── the commands ────────────────────────────────────────────────────────────

// `/pipeline list|show|status|run|enable|disable`. `list` reads the definitions the
// daemon reads for the session's project; a refusal is the daemon's own words or the
// config writer's.
export async function pipelineCommand(client: PipelineVerbs, arg: string, env: PipelineCommandEnv): Promise<CommandAnswer> {
  const line = parsePipelineLine(arg);
  if (line.kind === 'bad') return { refused: line.refused };
  if (line.kind === 'list') {
    const reply = await client.pipelineList(env.project);
    return { note: pipelineListNote(reply, env.config, env.project) };
  }
  if (line.kind === 'show') {
    const reply = await client.pipelineDetail(line.name, env.project);
    if ('refused' in reply) return { refused: reply.refused };
    return { note: pipelineDetailNote(reply, env.config) };
  }
  if (line.kind === 'run') {
    const opts: PipelineRunOptions = {
      ...(line.dryRun ? { dryRun: true } : {}),
      ...(env.project !== undefined ? { project: env.project } : {}),
    };
    const result: PipelineRunResult = await client.pipelineRun(line.name, line.args, opts);
    if (!result.ok) return { refused: result.message };
    return { note: `pipeline ${line.name} started${line.dryRun ? ' as a rehearsal' : ''} — session ${result.sessionId}` };
  }
  // The person's lever over a pipeline: the definition is read first — the list names
  // pipelines that exist — then the daemon writes the list. The answer is worded from the
  // definition the read gave: `enable` takes the name out of the list, and a definition
  // that says `disabled: true` stays off in its own file.
  const off = line.kind === 'disable';
  const reply = await client.pipelineDetail(line.name, env.project);
  if ('refused' in reply) return { refused: reply.refused };
  const fate = off ? await client.pipelineDisable(line.name, env.project) : await client.pipelineEnable(line.name, env.project);
  if ('refused' in fate) return { refused: fate.refused };
  if (off) return { note: `pipeline ${line.name} is off: pipelines.disabled names it` };
  return {
    note: reply.entry.def?.disabled
      ? `pipeline ${line.name} is off in the file: pipelines.disabled does not name it, and its definition says disabled: true`
      : `pipeline ${line.name} is on: pipelines.disabled does not name it`,
  };
}

// Where `/schedule add` runs: the session's project, the default an `add` carries when the
// line names none (`-p/--project`). Absent, the entry has no project.
export interface ScheduleCommandEnv {
  project?: string;
}

// `/schedule list|add|pause|resume|remove`. `add` speaks the CLI's own words
// (`scheduleSpecFromArgs`) and hands the entry to the daemon's `scheduleAdd`, defaulting
// the project to the session's when the line names none; pause and resume write the
// person's own `schedules.disabled` list through the daemon, never the shared entry file.
export async function scheduleCommand(client: ScheduleVerbs, arg: string, env: ScheduleCommandEnv = {}): Promise<CommandAnswer> {
  const line = parseScheduleWords(arg);
  if (line.kind === 'bad') return { refused: line.refused };
  if (line.kind === 'list') return { note: scheduleListNote(await client.scheduleList()) };
  if (line.kind === 'add') {
    const parsed = scheduleSpecFromArgs(line.words);
    if (!parsed.ok) return { refused: `/schedule add: ${parsed.refused}` };
    const spec = parsed.spec.project === undefined && env.project !== undefined ? { ...parsed.spec, project: env.project } : parsed.spec;
    const added = await client.scheduleAdd(spec);
    return 'refused' in added ? { refused: added.refused } : { note: `schedule ${added.id} added` };
  }
  const fate: WriteOutcome = line.kind === 'pause' ? await client.schedulePause(line.id)
    : line.kind === 'resume' ? await client.scheduleResume(line.id)
    : await client.scheduleRemove(line.id);
  if ('refused' in fate) return { refused: fate.refused };
  return { note: `schedule ${line.id} ${line.kind === 'pause' ? 'paused' : line.kind === 'resume' ? 'resumed' : 'removed'}` };
}

// `/triggers list|pause|resume`: the person's bindings and their own pause flag, written
// by the daemon's verbs.
export async function triggersCommand(client: TriggerVerbs, arg: string): Promise<CommandAnswer> {
  const line = parseTriggersLine(arg);
  if (line.kind === 'bad') return { refused: line.refused };
  if (line.kind === 'list') return { note: triggersListNote(await client.triggersList()) };
  const fate: WriteOutcome = line.kind === 'pause' ? await client.triggersPause(line.rule) : await client.triggersResume(line.rule);
  if ('refused' in fate) return { refused: fate.refused };
  return { note: `trigger ${line.rule} ${line.kind === 'pause' ? 'paused' : 'resumed'}` };
}
