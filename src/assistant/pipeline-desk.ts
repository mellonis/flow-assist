// The pipeline desk: one picker over the pipelines, the schedule entries and the trigger
// bindings the host has read, in the session picker's shape — a filter field, a scope,
// a cursor, one notice line and keys that refuse with a reason. A pure state machine, as
// ./session-picker.ts is: the view owns the reads and the writes, this file owns only
// what a key does to what is shown and which intent the view must carry out.
//
// The rows are grouped by project, the current project first, and the scope (on / off /
// all, walked by Tab) narrows what the group draws. The desk never scans: the schedules
// and the runs it names are the ones its caller read, and `next run` / `last outcome`
// speak only of those.
import path from 'node:path';
import { keyGlyph } from '../playback/keys.js';
import { AGENT_NAME } from './agent-file.js';
import type { PipelineEntry, PipelineOrigin } from './pipeline-defs.js';
import type { RunRow, ScheduleEntryRow, TriggerRow } from '../server/protocol.js';

export type DeskTab = 'pipelines' | 'schedules' | 'triggers';
export type DeskScope = 'on' | 'off' | 'all';

// What the desk has read: the definitions (project-level ones only for a project the
// desk knows), the person's schedule entries, the person's config bindings, and the runs
// by pipeline name. `project` is the source of truth for the current project (the group
// drawn first); a caller that leaves it undefined gets the fallback — the project the
// project-level definitions came from, when they name one. `disabled` carries the
// person's own lists (`pipelines.disabled`, `schedules.disabled`); a pipeline entry or a
// schedule entry may also carry its own `off` mark, which wins over the lists — the
// daemon that holds the config is the one that fills it, and a client's copy of the list
// can be stale.
export interface DeskData {
  pipelines: PipelineEntry[];
  schedules: ScheduleEntryRow[];
  triggers: TriggerRow[];
  runs: Record<string, RunRow[]>;
  project?: string | null;
  disabled?: { pipelines?: readonly string[]; schedules?: readonly string[] };
}

// One drawn row. A tab row's `runs` are the ledger rows the detail shows (newest first);
// a ledger row is a row whose `runs` holds the one run it stands for, so `r` can re-run
// it with its own `RunRow.params`. `off: 'file'` is the entry's or definition's own say,
// `off: 'you'` the person's list or pause.
export interface DeskRow {
  tab: DeskTab;
  id: string;
  label: string;
  detail: string[];
  off?: 'file' | 'you';
  broken?: string;
  nextAt?: string | null;
  runs?: RunRow[];
}

export interface DeskState {
  tab: DeskTab;
  scope: DeskScope;
  filter: string;
  cursor: number;
  notice: string;
  open?: DeskRow;   // the tab row whose detail is on screen
  armed?: string;   // the row id a first `^X` arms; the second removes it
  // The name the person is typing for a new pipeline (`^N` on the Pipelines tab): the
  // desk's one field of its own, shown in the filter's place while it is open.
  prompt?: { kind: 'new-pipeline'; text: string };
}

export interface DeskGroup { project: string | null; rows: DeskRow[] }

export type DeskKey =
  | 'up' | 'down' | 'tab' | 'enter' | 'escape'
  | 'r' | 'e' | 'p' | 'remove' | 'new' | 'backspace'
  | { char: string };

export type DeskIntent =
  | { kind: 'run'; pipeline: string }
  | { kind: 'runAgain'; row: RunRow }
  | { kind: 'toggle'; tab: DeskTab; id: string; on: boolean }
  | { kind: 'remove'; tab: DeskTab; id: string }
  | { kind: 'new'; tab: 'pipelines' | 'schedules'; name?: string }
  | { kind: 'openSession'; sessionId: string }
  | { kind: 'close' };

const SCOPES: readonly DeskScope[] = ['on', 'off', 'all'];
const nextScope = (scope: DeskScope): DeskScope => SCOPES[(SCOPES.indexOf(scope) + 1) % SCOPES.length]!;

const REMOVE_CAP = keyGlyph({ name: 'x', ctrl: true });
const RUN_PREFIX = 'run:';

const outcomeOf = (run: RunRow): string => {
  if (run.verdict === 'outcome') return run.outcomeStatus === 'failed' ? 'failed' : 'done';
  if (run.verdict === 'stopped') return 'stopped';
  if (run.verdict === 'cancelled') return 'cancelled';
  return 'open';
};

// The trigger a ledger row came from, in the words the run's own title uses.
function triggerOf(sourceKey: string): string {
  if (sourceKey === 'person') return 'you';
  if (sourceKey.startsWith('schedule:')) return `schedule ${sourceKey.slice('schedule:'.length)}`;
  if (sourceKey.startsWith('event:')) {
    const rest = sourceKey.slice('event:'.length);
    const at = rest.indexOf(':');
    return at < 0 ? `event ${rest}` : `event ${rest.slice(0, at)}/${rest.slice(at + 1)}`;
  }
  if (sourceKey.startsWith('plugin:')) return `plugin ${sourceKey.slice('plugin:'.length)}`;
  return sourceKey;
}

const startedMs = (run: RunRow): number => {
  const ms = Date.parse(run.startedAt);
  return Number.isFinite(ms) ? ms : 0;
};

// The runs newest first; the input array is never touched.
function newestFirst(runs: readonly RunRow[] | undefined): RunRow[] {
  if (!runs?.length) return [];
  return runs
    .map((run, index) => ({ run, index }))
    .sort((a, b) => startedMs(b.run) - startedMs(a.run) || a.index - b.index)
    .map((x) => x.run);
}

const paramsText = (params: Record<string, string>): string =>
  Object.entries(params).map(([name, value]) => `${name}=${value}`).join(' ');

// Where a definition was read from: on `def.origin` for a working entry, on `origin` for
// a broken one (a broken entry has no `def`).
const originOf = (entry: PipelineEntry): PipelineOrigin | undefined => entry.def?.origin ?? entry.origin;

// The project a project-level definition belongs to: its file sits at
// `<project>/.flow-assist/pipelines/<name>.yaml`.
function pipelineProject(entry: PipelineEntry): string | null {
  const origin = originOf(entry);
  if (!origin || origin.kind !== 'project') return null;
  const pipelinesDir = path.dirname(origin.path);
  const flowDir = path.dirname(pipelinesDir);
  return path.dirname(flowDir);
}

function currentProject(data: DeskData): string | null {
  if (data.project !== undefined) return data.project;
  for (const entry of data.pipelines) {
    const project = pipelineProject(entry);
    if (project !== null) return project;
  }
  return null;
}

// The entry's own `off` mark wins when the daemon's read carried one; the caller's config
// list and the definition are the fallback for a read that carried none. A definition's
// `disabled: true` is the file's say either way.
function pipelineOff(entry: PipelineEntry, data: DeskData): 'file' | 'you' | undefined {
  if (entry.off !== undefined) return entry.off;
  if (entry.def?.disabled) return 'file';
  if (data.disabled?.pipelines?.includes(entry.name)) return 'you';
  return undefined;
}

function scheduleOff(entry: ScheduleEntryRow, data: DeskData): 'file' | 'you' | undefined {
  if (entry.off !== undefined) return entry.off;
  if (entry.enabled === false) return 'file';
  if (data.disabled?.schedules?.includes(entry.id)) return 'you';
  return undefined;
}

function inScope(row: DeskRow, scope: DeskScope): boolean {
  if (scope === 'all') return true;
  return scope === 'on' ? row.off === undefined : row.off !== undefined;
}

// The earliest planned run among the schedules the desk read that name this pipeline; a
// schedule that is off does not plan to run.
function pipelineNextAt(name: string, data: DeskData): string | null {
  let best: string | null = null;
  let bestMs = Infinity;
  for (const entry of data.schedules) {
    if (entry.pipeline !== name) continue;
    if (scheduleOff(entry, data) !== undefined) continue;
    const at = entry.nextAt;
    if (typeof at !== 'string' || at === '') continue;
    const parsed = Date.parse(at);
    const ms = Number.isFinite(parsed) ? parsed : Infinity;
    if (best === null || ms < bestMs) {
      best = at;
      bestMs = ms;
    }
  }
  return best;
}

const offDetail = (off: 'file' | 'you' | undefined): string[] =>
  off === undefined ? [] : [`off: ${off === 'file' ? 'in the file' : 'by you'}`];

function pipelineRows(data: DeskData): DeskRow[] {
  return data.pipelines.map((entry) => {
    const off = pipelineOff(entry, data);
    const nextAt = pipelineNextAt(entry.name, data);
    const runs = newestFirst(data.runs[entry.name]);
    const last = runs[0];
    const detail = [
      `agent: ${entry.agent ?? '—'}`,
      `args: ${entry.def ? Object.keys(entry.def.args).length : 0}`,
      `next run: ${nextAt ?? '—'}`,
      `last outcome: ${last ? `${outcomeOf(last)} — ${triggerOf(last.sourceKey)}` : '—'}`,
      ...(entry.broken !== undefined ? [`⚠ ${entry.broken}`] : []),
      ...offDetail(off),
    ];
    return {
      tab: 'pipelines' as const,
      id: entry.name,
      label: entry.name,
      detail,
      ...(off !== undefined ? { off } : {}),
      ...(entry.broken !== undefined ? { broken: entry.broken } : {}),
      nextAt,
      runs,
    };
  });
}

function scheduleLine(entry: ScheduleEntryRow): string {
  if (entry.cron !== undefined) return entry.cron;
  if (entry.every !== undefined) return `every ${entry.every}`;
  if (entry.at !== undefined) return `at: ${entry.at}`;
  return entry.id;
}

function scheduleRows(data: DeskData): DeskRow[] {
  return data.schedules.map((entry) => {
    const off = scheduleOff(entry, data);
    const nextAt = entry.nextAt ?? null;
    const runs = newestFirst(
      (data.runs[entry.pipeline] ?? []).filter((run) => run.sourceKey === `schedule:${entry.id}`),
    );
    const last = runs[0];
    const detail = [
      `pipeline: ${entry.pipeline}`,
      `zone: ${entry.timezone ?? '—'}`,
      `next run: ${entry.spent === true ? 'spent' : nextAt ?? '—'}`,
      `last outcome: ${last ? `${outcomeOf(last)} — ${triggerOf(last.sourceKey)}` : '—'}`,
      ...(off === 'you' ? ['paused'] : []),
      ...offDetail(off),
      ...(entry.broken !== undefined ? [`⚠ ${entry.broken}`] : []),
    ];
    return {
      tab: 'schedules' as const,
      id: entry.id,
      label: scheduleLine(entry),
      detail,
      ...(off !== undefined ? { off } : {}),
      ...(entry.broken !== undefined ? { broken: entry.broken } : {}),
      nextAt,
      runs,
    };
  });
}

// An event source key cut the way the claim makes it: `event:<plugin>:<key>`, where the
// plugin is everything before the first colon and the key is everything after — a rule
// name may itself hold a colon, a plugin name may not.
function eventSourceOf(sourceKey: string): { plugin: string; key: string } | null {
  if (!sourceKey.startsWith('event:')) return null;
  const rest = sourceKey.slice('event:'.length);
  const at = rest.indexOf(':');
  return { plugin: at < 0 ? rest : rest.slice(0, at), key: at < 0 ? '' : rest.slice(at + 1) };
}

// The runs an event rule raised: the event's own key equals the rule's name.
function triggerEventRuns(trigger: TriggerRow, data: DeskData): RunRow[] {
  const all: RunRow[] = [];
  for (const name of trigger.pipelines) all.push(...(data.runs[name] ?? []));
  const matched = all.filter((run) => eventSourceOf(run.sourceKey)?.key === trigger.rule);
  return newestFirst(matched);
}

// The plugin that raised a rule, named by the newest matching run's source key; no run
// leaves it unknown.
function triggerPlugin(runs: readonly RunRow[]): string | null {
  for (const run of runs) {
    const source = eventSourceOf(run.sourceKey);
    if (source !== null && source.plugin !== '') return source.plugin;
  }
  return null;
}

function triggerRows(data: DeskData): DeskRow[] {
  return data.triggers.map((trigger) => {
    const runs = triggerEventRuns(trigger, data);
    const plugin = triggerPlugin(runs);
    const last = runs[0];
    const off = trigger.paused ? ('you' as const) : undefined;
    const detail = [
      `plugin: ${plugin ?? '—'}`,
      `pipelines: ${trigger.pipelines.length ? trigger.pipelines.join(', ') : '—'}`,
      ...(trigger.paused ? ['paused'] : []),
      `last fire: ${last ? `${outcomeOf(last)} — ${last.startedAt}` : 'never'}`,
    ];
    return {
      tab: 'triggers' as const,
      id: trigger.rule,
      label: trigger.rule,
      detail,
      ...(off !== undefined ? { off } : {}),
      runs,
    };
  });
}

function tabRows(tab: DeskTab, data: DeskData): DeskRow[] {
  if (tab === 'pipelines') return pipelineRows(data);
  if (tab === 'schedules') return scheduleRows(data);
  return triggerRows(data);
}

const runRowId = (run: RunRow): string => `${RUN_PREFIX}${run.dedupeKey || `${run.sourceKey}:${run.startedAt}`}`;

function runRowOf(open: DeskRow, run: RunRow): DeskRow {
  const when = run.startedAt;
  return {
    tab: open.tab,
    id: runRowId(run),
    label: `${outcomeOf(run)} — ${triggerOf(run.sourceKey)}`,
    detail: [
      `when: ${when}`,
      `trigger: ${triggerOf(run.sourceKey)}`,
      `verdict: ${outcomeOf(run)}`,
      ...(run.summary ? [`summary: ${run.summary}`] : []),
      ...(run.dryRun ? ['rehearsal'] : []),
      ...(run.params ? [`args: ${paramsText(run.params)}`] : []),
    ],
    runs: [run],
  };
}

const isRunRow = (row: DeskRow): boolean => row.id.startsWith(RUN_PREFIX) && row.runs?.length === 1 && row.id === runRowId(row.runs[0]!);

function runRows(open: DeskRow): DeskRow[] {
  return (open.runs ?? []).map((run) => runRowOf(open, run));
}

function matches(row: DeskRow, filter: string): boolean {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${row.label.toLowerCase()}\n${row.detail.join('\n').toLowerCase()}`;
  return words.every((word) => hay.includes(word));
}

function projectOfRow(row: DeskRow, data: DeskData): string | null {
  if (row.tab === 'pipelines') {
    const entry = data.pipelines.find((p) => p.name === row.id);
    return entry ? pipelineProject(entry) : null;
  }
  if (row.tab === 'schedules') {
    return data.schedules.find((s) => s.id === row.id)?.project ?? null;
  }
  return data.triggers.find((t) => t.rule === row.id)?.project ?? null;
}

// The scoped, filtered rows in groups: the current project first, the other projects
// alphabetically, the person/plugin rows last. While a detail is open the rows are its
// ledger rows, in the one group of the row that opened it.
export function deskGroups(state: DeskState, data: DeskData): DeskGroup[] {
  if (state.open) {
    const hits = runRows(state.open).filter((row) => matches(row, state.filter));
    return hits.length ? [{ project: projectOfRow(state.open, data), rows: hits }] : [];
  }
  const hits = tabRows(state.tab, data)
    .filter((row) => inScope(row, state.scope))
    .filter((row) => matches(row, state.filter));
  if (hits.length === 0) return [];
  const current = currentProject(data);
  const by = new Map<string | null, DeskRow[]>();
  for (const row of hits) {
    const key = projectOfRow(row, data);
    const list = by.get(key);
    if (list) list.push(row);
    else by.set(key, [row]);
  }
  // The current project first (never the no-project group: that one always sorts last),
  // then the other projects by name, then the person/plugin rows.
  const order: Array<string | null> = [];
  if (current !== null && by.has(current)) order.push(current);
  for (const project of [...by.keys()].filter((k): k is string => k !== null && k !== current).sort()) {
    order.push(project);
  }
  if (by.has(null)) order.push(null);
  return order.map((project) => ({ project, rows: by.get(project)! }));
}

export function deskRows(state: DeskState, data: DeskData): DeskRow[] {
  return deskGroups(state, data).flatMap((group) => group.rows);
}

// The one-line notice a state with no explicit action notice shows: what an empty tab or
// an empty scope needs to say.
function statusNote(state: DeskState, data: DeskData): string {
  if (state.open) {
    const open = state.open;
    const runs = open.runs ?? [];
    if (runs.length === 0) return 'no runs yet';
    const shown = runRows(open).filter((row) => matches(row, state.filter));
    if (shown.length === 0 && state.filter.trim() !== '') return `no rows match "${state.filter.trim()}"`;
    return '';
  }
  const rows = tabRows(state.tab, data);
  if (rows.length === 0) {
    if (state.tab === 'pipelines') return 'no pipelines yet — ^N makes one';
    if (state.tab === 'schedules') return 'no schedule entries';
    return 'no bindings — a rule is bound in your config under triggers';
  }
  const scoped = rows.filter((row) => inScope(row, state.scope));
  if (scoped.length === 0) {
    const off = rows.filter((row) => row.off !== undefined).length;
    const on = rows.length - off;
    return state.scope === 'on' ? `${off} off — Tab shows all` : `${on} on — Tab shows all`;
  }
  const shown = scoped.filter((row) => matches(row, state.filter));
  if (shown.length === 0 && state.filter.trim() !== '') return `no rows match "${state.filter.trim()}"`;
  return '';
}

export function openDesk(tab: DeskTab, data: DeskData): DeskState {
  const state: DeskState = { tab, scope: 'on', filter: '', cursor: 0, notice: '' };
  return { ...state, notice: statusNote(state, data) };
}

const clampCursor = (cursor: number, count: number): number =>
  Math.max(0, Math.min(Math.max(0, count - 1), cursor));

// The reason a row cannot be removed from the desk, or null when the person's own files
// hold it. A definition in a project file or a plugin is named by the file to edit.
function removeRefusal(row: DeskRow, data: DeskData): string | null {
  if (row.tab === 'pipelines') {
    const entry = data.pipelines.find((p) => p.name === row.id);
    if (!entry) return null;
    const origin = originOf(entry);
    if (!origin) {
      return `the pipeline «${entry.name}» is not in the person files — fix it or remove it in its own file`;
    }
    if (origin.kind !== 'person') {
      return `the pipeline «${entry.name}» is not in the person files — fix it or remove it in ${origin.path}`;
    }
    return null;
  }
  if (row.tab === 'schedules') {
    const entry = data.schedules.find((s) => s.id === row.id);
    if (!entry) return null;
    const origin = entry.origin as { kind?: string; path?: string } | undefined;
    if (origin?.kind !== undefined && origin.kind !== 'person') {
      return `the schedule entry «${entry.id}» is not in the person files — edit ${origin.path ?? 'its file'} to remove it`;
    }
    return null;
  }
  // Bindings live in the person's own config.
  return null;
}

// What `r` on a tab row means: a pipeline row runs the pipeline — an off one too, since
// the person may still run a disabled pipeline explicitly; a schedule entry runs the
// pipeline it starts; a binding runs the first pipeline it names.
function runIntentFor(row: DeskRow, data: DeskData): { intent?: DeskIntent; notice?: string } {
  if (row.tab === 'pipelines') {
    const entry = data.pipelines.find((p) => p.name === row.id);
    if (!entry) return {};
    if (entry.broken !== undefined) return { notice: `the pipeline «${entry.name}» is broken — ${entry.broken}` };
    return { intent: { kind: 'run', pipeline: entry.name } };
  }
  if (row.tab === 'schedules') {
    const entry = data.schedules.find((s) => s.id === row.id);
    if (!entry || !entry.pipeline) return { notice: `the schedule entry «${row.id}» names no pipeline` };
    return { intent: { kind: 'run', pipeline: entry.pipeline } };
  }
  const trigger = data.triggers.find((t) => t.rule === row.id);
  if (!trigger || trigger.pipelines.length === 0) return { notice: `the binding «${row.id}» starts no pipeline` };
  return { intent: { kind: 'run', pipeline: trigger.pipelines[0]! } };
}

export function deskStep(state: DeskState, key: DeskKey, data: DeskData): { state: DeskState; intent?: DeskIntent } {
  const rows = deskRows(state, data);
  const cursor = clampCursor(state.cursor, rows.length);
  const base: DeskState = cursor === state.cursor ? state : { ...state, cursor };
  const cleared: DeskState = base.armed === undefined ? base : { ...base, armed: undefined };
  const row = rows[cursor];

  const settle = (patch: Partial<DeskState>, extra: { notice?: string; intent?: DeskIntent } = {}): { state: DeskState; intent?: DeskIntent } => {
    const merged: DeskState = { ...cleared, ...patch };
    const next: DeskState = { ...merged, notice: extra.notice ?? statusNote(merged, data) };
    return extra.intent ? { state: next, intent: extra.intent } : { state: next };
  };

  // The `^N` prompt: characters go into the pipeline's name, backspace takes one away,
  // Enter hands the name to the view (which writes the stub) and Esc cancels. Every
  // other key does nothing — a letter typed here is never `e` or `p` on a row.
  if (state.prompt) {
    const prompt = state.prompt;
    if (key === 'escape') return settle({ prompt: undefined });
    if (key === 'enter') {
      const name = prompt.text.trim();
      if (!name) return settle({}, { notice: 'a pipeline needs a name — Esc cancels' });
      if (!AGENT_NAME.test(name)) return settle({}, { notice: `«${name}» is not a pipeline name — letters, digits and - only` });
      return settle({ prompt: undefined, cursor: 0 }, { intent: { kind: 'new', tab: 'pipelines', name } });
    }
    if (key === 'backspace') {
      if (!prompt.text) return settle({});
      return settle({ prompt: { kind: prompt.kind, text: prompt.text.slice(0, -1) } });
    }
    // A letter that is a row's key on the list (`r`, `e`, `p`) is a letter of the name
    // here: the prompt takes every character the terminal reports.
    const ch = typeof key === 'string' ? (key === 'r' || key === 'e' || key === 'p' ? key : '') : key.char;
    if (ch === '\b' || ch === '\u007f') {
      if (!prompt.text) return settle({});
      return settle({ prompt: { kind: prompt.kind, text: prompt.text.slice(0, -1) } });
    }
    const clean = ch.replace(/[\x00-\x1f\x7f]/g, '');
    if (clean) return settle({ prompt: { kind: prompt.kind, text: prompt.text + clean } });
    return settle({});
  }

  if (key === 'up') return settle({ cursor: Math.max(0, cursor - 1) });
  if (key === 'down') return settle({ cursor: Math.min(Math.max(0, rows.length - 1), cursor + 1) });
  if (key === 'tab') return settle({ scope: nextScope(state.scope), cursor: 0, open: undefined });

  if (key === 'escape') {
    if (state.filter !== '') return settle({ filter: '', cursor: 0 });
    if (state.open) return settle({ open: undefined, cursor: 0 });
    return settle({}, { intent: { kind: 'close' } });
  }

  if (key === 'enter') {
    if (!row) return settle({});
    if (isRunRow(row)) {
      const run = row.runs?.[0];
      if (!run) return settle({});
      if (run.sessionId) return settle({}, { intent: { kind: 'openSession', sessionId: run.sessionId } });
      return settle({}, { notice: 'session gone' });
    }
    return settle({ open: row, cursor: 0 });
  }

  if (key === 'r') {
    if (row && isRunRow(row)) {
      const run = row.runs?.[0];
      if (!run) return settle({});
      if (run.params === undefined) return settle({}, { notice: 'no args recorded' });
      return settle({}, { intent: { kind: 'runAgain', row: run } });
    }
    const pick = row ?? (state.open && !isRunRow(state.open) ? state.open : undefined);
    if (!pick) return settle({});
    const outcome = runIntentFor(pick, data);
    if (outcome.notice !== undefined) return settle({}, { notice: outcome.notice });
    return settle({}, { intent: outcome.intent });
  }

  if (key === 'e' || key === 'p') {
    if (!row || isRunRow(row)) return settle({});
    const wantOn = key === 'e';
    if (row.tab === 'pipelines') {
      const entry = data.pipelines.find((p) => p.name === row.id);
      if (!entry) return settle({});
      if (entry.broken !== undefined) return settle({}, { notice: `the pipeline «${entry.name}» is broken — ${entry.broken}` });
      if (row.off === 'file') {
        return settle({}, { notice: `«${entry.name}» is off in the file — edit its definition to turn it on` });
      }
      if (wantOn) {
        if (row.off === 'you') return settle({}, { intent: { kind: 'toggle', tab: 'pipelines', id: entry.name, on: true } });
        return settle({}, { notice: `«${entry.name}» is already on` });
      }
      if (row.off === 'you') return settle({}, { notice: `«${entry.name}» is already off by you — press e to turn it on` });
      return settle({}, { intent: { kind: 'toggle', tab: 'pipelines', id: entry.name, on: false } });
    }
    if (row.tab === 'schedules') {
      const entry = data.schedules.find((s) => s.id === row.id);
      if (!entry) return settle({});
      if (row.off === 'file') {
        return settle({}, { notice: `schedule «${entry.id}» is off in the file — edit the entry to turn it on` });
      }
      if (wantOn) {
        if (row.off === 'you') return settle({}, { intent: { kind: 'toggle', tab: 'schedules', id: entry.id, on: true } });
        return settle({}, { notice: `schedule «${entry.id}» is already on` });
      }
      if (row.off === 'you') return settle({}, { notice: `schedule «${entry.id}» is already paused — press e to resume it` });
      return settle({}, { intent: { kind: 'toggle', tab: 'schedules', id: entry.id, on: false } });
    }
    const trigger = data.triggers.find((t) => t.rule === row.id);
    if (!trigger) return settle({});
    if (wantOn) {
      if (trigger.paused) return settle({}, { intent: { kind: 'toggle', tab: 'triggers', id: trigger.rule, on: true } });
      return settle({}, { notice: `the binding «${trigger.rule}» is already on` });
    }
    if (trigger.paused) return settle({}, { notice: `the binding «${trigger.rule}» is already paused — press e to resume it` });
    return settle({}, { intent: { kind: 'toggle', tab: 'triggers', id: trigger.rule, on: false } });
  }

  if (key === 'remove') {
    if (!row || isRunRow(row)) return settle({});
    if (state.armed !== row.id) {
      return settle({ armed: row.id }, { notice: `${REMOVE_CAP} again to remove ${row.label}` });
    }
    const refusal = removeRefusal(row, data);
    if (refusal !== null) return settle({}, { notice: refusal });
    return settle({}, { intent: { kind: 'remove', tab: row.tab, id: row.id } });
  }

  if (key === 'new') {
    if (state.tab === 'triggers') {
      return settle({}, { notice: 'a binding is written by hand — edit your config under triggers' });
    }
    if (state.tab === 'schedules') return settle({}, { intent: { kind: 'new', tab: 'schedules' } });
    // A pipeline is a file the desk writes itself: its name is typed into a field of
    // the desk's own, and the filter it replaced starts empty so the new row shows.
    return settle({ prompt: { kind: 'new-pipeline', text: '' }, filter: '', cursor: 0 });
  }

  if (key === 'backspace') {
    if (!state.filter) return settle({});
    return settle({ filter: state.filter.slice(0, -1), cursor: 0 });
  }

  if (typeof key === 'object' && 'char' in key) {
    const ch = key.char;
    if (ch === '\b' || ch === '\u007f') {
      if (!state.filter) return settle({});
      return settle({ filter: state.filter.slice(0, -1), cursor: 0 });
    }
    const clean = ch.replace(/[\x00-\x1f\x7f]/g, '');
    if (!clean) return settle({});
    return settle({ filter: state.filter + clean, cursor: 0 });
  }

  return settle({});
}
