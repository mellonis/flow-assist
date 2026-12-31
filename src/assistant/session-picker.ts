// The session picker (`/sessions`, the assistant's `sessions` key): every saved session
// not archived, grouped by project — the current project's group first, newest first
// inside each — as it opens; Tab walks the scopes (`all`, the current project's, the
// archived ones), and every scope filters as the person types. A pure state machine, as
// ./ask.ts is: the
// brain owns the disk and the pause, this file only what a key does to what is shown and
// which action the chat must carry out. The two one-line fields — the filter and a new
// name — are flowtty's `editorReducer`, the chat's own field, so caret motion, the kill
// bindings and paste behave as they do there.
import { editorReducer } from '@flowtty/core';
import { keyGlyph } from '../playback/keys.js';
import { ARM_MS, armStep } from '../runtime/exit-keys.js';
import type { RunSource, SessionRow, SessionStatus } from './sessions.js';
import { BUILTIN_SCOPES, type FoundScopes } from './scope-find.js';

export type PickerKey = { name?: string; ctrl?: boolean; meta?: boolean; shift?: boolean; text?: string };
// `scope` is the chooser `^N` opens: which scope the new session runs under, listed
// before the session is made. The list opens on `no scope`, so `^N` then Enter starts an
// ordinary session.
export type PickerMode = 'list' | 'rename' | 'scope';
// One row of the `^N` scope chooser. `name` null is "no scope" — the chat's own shape.
export interface ScopeChoice { name: string | null; label: string; note?: string }
// `all` — every session not archived, grouped by project (what the picker opens on);
// `project` — the current project's unarchived sessions; `archived` — the archived ones,
// grouped by project as `all` groups them. Tab cycles the three in that order.
export type PickerScope = 'all' | 'project' | 'archived';
const SCOPES: readonly PickerScope[] = ['all', 'project', 'archived'];
// The scope a Tab press leads to: `all` → `project` → `archived` → `all`.
export const nextScope = (scope: PickerScope): PickerScope => SCOPES[(SCOPES.indexOf(scope) + 1) % SCOPES.length]!;
export interface PickerState {
  rows: SessionRow[];    // as the brain lists them, newest first
  project: string | null; // the current project (null — none: the sessions at the top level)
  scope: PickerScope;
  filter: string;
  caret: number;         // in `filter`, a UTF-16 index (flowtty's unit)
  cursor: number;        // an index into `pickerMatches(state)`
  mode: PickerMode;
  name: string;          // the rename field
  nameCaret: number;
  // The row a `^x` armed, and when: the second `^x` inside the window deletes it. The
  // renderer says so; the state holds only which row and when.
  armed: { id: string; at: number } | null;
  notice: string;        // one line: why a key did nothing, or what was just done
  // The `^N` scope chooser: what there is to choose, the cursor on it, and the filter.
  choices: ScopeChoice[];
  choiceCursor: number;
  choiceFilter: string;
  choiceCaret: number;
}
export type PickerAction =
  | { kind: 'close' }
  | { kind: 'open'; id: string }
  | { kind: 'new'; scope?: string }
  | { kind: 'rename'; id: string; title: string }
  | { kind: 'delete'; id: string }
  | { kind: 'move'; id: string }
  | { kind: 'archive'; id: string }
  | { kind: 'unarchive'; id: string };
export interface PickerStep { state: PickerState; action?: PickerAction }

export const pickerStart = (rows: SessionRow[], project: string | null = null, choices: ScopeChoice[] = []): PickerState =>
  ({ rows, project, scope: 'all', filter: '', caret: 0, cursor: 0, mode: 'list', name: '', nameCaret: 0, armed: null, notice: '',
    choices, choiceCursor: 0, choiceFilter: '', choiceCaret: 0 });

// What the `^N` chooser offers: `no scope` first — the chat's own shape, what ⏎ on the
// first row starts — then the two built-ins, then the scopes found (project, person,
// plugin), each with its one-line description and where it comes from.
export function scopeChoices(found: Pick<FoundScopes, 'scopes'>): ScopeChoice[] {
  const builtin: Record<string, string> = { global: 'every tool, skills preloaded, nothing dropped', bare: 'no tools, skills none, every prompt part dropped' };
  const description = (s: { description?: string }): string => String(s.description ?? '').replace(/\s+/g, ' ').trim();
  return [
    { name: null, label: 'no scope', note: 'the chat\'s own tools and prompt' },
    ...BUILTIN_SCOPES.map((name) => ({ name, label: name, note: `built-in — ${builtin[name] ?? ''}` })),
    ...found.scopes.map((s) => ({ name: s.id, label: s.id, note: [description(s), s.source.kind === 'plugin' ? `plugin ${s.source.plugin}` : s.source.kind].filter(Boolean).join(' · ') })),
  ];
}
// The choices the filter leaves: every word of it, case-blind, in the name or the note.
export function scopeChoiceMatches(c: ScopeChoice, filter: string): boolean {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${c.name ?? ''}\n${c.label}\n${c.note ?? ''}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}
export const choiceMatches = (state: PickerState): ScopeChoice[] => state.choices.filter((c) => scopeChoiceMatches(c, state.choiceFilter));

// How long `^x` waits for its second press — the exit keys' own window.
export const PICKER_ARMED_MS = ARM_MS;
// The name an armed delete goes by (`armStep`'s key).
const DELETE_KEY = 'ctrl+x';

// Every word of the filter, case-blind, in the title or the conversation's text.
export function sessionMatches(row: SessionRow, filter: string): boolean {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${row.title.toLowerCase()}\n${row.text}`;
  return words.every((w) => hay.includes(w));
}
// What is shown, in the order it is drawn: in the project scope the current project's
// sessions, newest first; in `all` and in `archived` the scope's sessions in groups by
// project — the current project first, then each other by its newest session — newest
// first inside each. An archived session is shown by the archived scope alone.
export interface PickerGroup { project: string | null; rows: SessionRow[] }
export function pickerGroups(state: PickerState): PickerGroup[] {
  const archived = state.scope === 'archived';
  const hits = state.rows.filter((r) => !!r.archived === archived && sessionMatches(r, state.filter));
  const own = (r: SessionRow) => (r.project ?? null) === state.project;
  if (state.scope === 'project') return [{ project: state.project, rows: hits.filter(own) }];
  const groups = new Map<string | null, SessionRow[]>([[state.project, []]]);
  for (const r of hits) groups.set(r.project ?? null, [...(groups.get(r.project ?? null) ?? []), r]);
  return [...groups].map(([project, rows]) => ({ project, rows })).filter((g) => g.rows.length);
}
export const pickerMatches = (state: PickerState): SessionRow[] => pickerGroups(state).flatMap((g) => g.rows);
export const pickerSelected = (state: PickerState): SessionRow | undefined => pickerMatches(state)[state.cursor];

// A list read again (after a rename or a delete, or when a session moves) keeps the
// filter, and the cursor on the session it was on — a session put away sorts anew, and
// the highlight goes with it. A session gone leaves the cursor where it still can be.
export function pickerReload(state: PickerState, rows: SessionRow[], notice = ''): PickerState {
  const next: PickerState = { ...state, rows, mode: 'list', notice };
  const matches = pickerMatches(next);
  const id = pickerSelected(state)?.id;
  const at = id === undefined ? -1 : matches.findIndex((r) => r.id === id);
  return { ...next, cursor: at >= 0 ? at : Math.min(state.cursor, Math.max(0, matches.length - 1)) };
}

// Where a pipeline run came from, in the picker's own line: `pipeline` beside the trigger
// the run's title names — a schedule entry by its id, an event by its plugin and rule, a
// plugin by its name, a person as `you`. An ordinary session has no source and so no line.
export function sourceWords(source: RunSource | undefined): string | null {
  if (!source) return null;
  const trigger = source.trigger;
  const words = trigger.kind === 'person' ? 'you'
    : trigger.kind === 'schedule' ? `schedule ${trigger.id}`
    : trigger.kind === 'event' ? `event ${trigger.plugin}/${trigger.key}`
    : `plugin ${trigger.plugin}`;
  return `pipeline · ${words}`;
}

// A row's status as drawn is the brain's own: its live conversations' work, a genuine
// foreign lock (`held`), its seen-mark (`done`), else `idle` (sessions.ts, `SessionStatus`).
// This chat's own session and one it holds for its background tasks are not special here —
// the brain already says what they are doing; only their lock word is the client's (`here`).
export const rowStatus = (row: SessionRow): SessionStatus => row.status ?? 'idle';

// The rows with the brain's live read side over them: a conversation's status reaches the
// row that names it by its session id, and by the client's pinned id for a conversation
// first snapshotted under a key id — after it gains a session, a fresh snapshot carries
// both names, so a row is never left with the file's older word for no reason. A row no
// conversation names keeps the list's own status; the same array comes back when nothing
// moved, so a view's memo sees no list replaced that changed nothing.
export function liveRows(
  rows: readonly SessionRow[],
  conversations: readonly { id: string; sessionId?: string; status?: SessionStatus }[],
): readonly SessionRow[] {
  const live = new Map<string, SessionStatus>();
  for (const c of conversations) {
    if (!c.status) continue;
    if (c.sessionId) live.set(c.sessionId, c.status);
    live.set(c.id, c.status);
  }
  if (!live.size) return rows;
  let moved = false;
  const next = rows.map((r) => {
    const status = live.get(r.id);
    if (!status || status === r.status) return r;
    moved = true;
    return { ...r, status };
  });
  return moved ? next : rows;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

const label = (r: SessionRow) => r.title || r.id;
const held = (r: SessionRow, what: string) => `"${label(r)}" is open in another flow-assist process — it cannot be ${what}`;
const NEW_CAP = keyGlyph({ name: 'n', ctrl: true });
const ARCHIVE_CAP = keyGlyph({ name: 'a', ctrl: true });
// The verbs that put a row away — delete, archive, unarchive — refuse it the same three
// ways, off the row the list read: another process holds it, it is this chat's own
// session, or this process still runs it. The brain re-checks all three with the lock,
// since a row can be stale by the time a key lands.
const putAwayRefusal = (r: SessionRow, verb: 'deleted' | 'archived' | 'unarchived'): string | null =>
  r.lock === 'held' ? held(r, verb)
  : r.lock === 'ours' ? `"${label(r)}" is the session in this chat — open another one or start a new one (${NEW_CAP}) first`
  : r.lock === 'here' ? `"${label(r)}" is still open here — it cannot be ${verb} until its work has ended`
  : null;
type EditorKey = Parameters<typeof editorReducer>[1];
// A paste into a one-line field goes in on one line.
const oneLine = (key: PickerKey): PickerKey => (key.name === 'paste' ? { ...key, text: (key.text ?? '').replace(/\s+/g, ' ') } : key);

export function pickerKey(state: PickerState, key: PickerKey, width = 60, now = Date.now()): PickerStep {
  const step = pickerStep(state, key, width, now);
  // The arm stands for `^x` alone: a key that neither arms a row nor fires on it hands
  // back the very arm it was given, and that arm comes off here. ↑/↓, a letter, Tab,
  // Esc and a refusal all disarm.
  if (step.state.armed && step.state.armed === state.armed) return { ...step, state: { ...step.state, armed: null } };
  return step;
}

function pickerStep(state: PickerState, key: PickerKey, width: number, now: number): PickerStep {
  const name = key.name ?? '';
  const row = pickerSelected(state);

  if (state.mode === 'scope') {
    // The `^N` chooser: ↑/↓ moves over the choices the filter leaves, ⏎ starts a session
    // under the chosen one (`no scope` makes the ordinary new session), Esc goes back to
    // the list, and every other key is the filter field's.
    const shownChoices = choiceMatches(state);
    if (name === 'escape') return { state: { ...state, mode: 'list', choiceFilter: '', choiceCaret: 0, choiceCursor: 0, notice: '' } };
    if (name === 'up') return { state: { ...state, choiceCursor: Math.max(0, state.choiceCursor - 1) } };
    if (name === 'down') return { state: { ...state, choiceCursor: Math.min(Math.max(0, shownChoices.length - 1), state.choiceCursor + 1) } };
    if (name === 'return') {
      const pick = shownChoices[state.choiceCursor];
      if (!pick) return { state };
      return { state: { ...state, mode: 'list', notice: '' }, action: pick.name === null ? { kind: 'new' } : { kind: 'new', scope: pick.name } };
    }
    const act = editorReducer({ value: state.choiceFilter, cursor: state.choiceCaret }, oneLine(key) as EditorKey, { multiline: false, width });
    if (act.kind === 'edit') return { state: { ...state, choiceFilter: act.state.value, choiceCaret: act.state.cursor, choiceCursor: 0 } };
    return { state };
  }

  if (state.mode === 'rename') {
    if (name === 'escape' || !row) return { state: { ...state, mode: 'list' } };
    const act = editorReducer({ value: state.name, cursor: state.nameCaret }, oneLine(key) as EditorKey, { multiline: false, width });
    if (act.kind === 'submit') {
      const title = state.name.trim();
      if (!title) return { state };
      return { state: { ...state, mode: 'list', notice: '' }, action: { kind: 'rename', id: row.id, title } };
    }
    if (act.kind === 'edit') return { state: { ...state, name: act.state.value, nameCaret: act.state.cursor } };
    return { state };
  }

  const shown = pickerMatches(state).length;
  if (name === 'up') return { state: { ...state, cursor: Math.max(0, state.cursor - 1), notice: '' } };
  if (name === 'down') return { state: { ...state, cursor: Math.min(Math.max(0, shown - 1), state.cursor + 1), notice: '' } };
  if (name === 'escape') {
    return state.filter ? { state: { ...state, filter: '', caret: 0, cursor: 0, notice: '' } } : { state, action: { kind: 'close' } };
  }
  if (name === 'return') {
    if (!row) return { state };
    // An archived session is not opened: its journals are compressed, so unarchiving it
    // is what stands between the row and the chat.
    if (row.archived) return { state: { ...state, notice: `"${label(row)}" is archived — ${ARCHIVE_CAP} unarchives it` } };
    if (row.lock === 'held') return { state: { ...state, notice: held(row, 'opened here') } };
    if (row.lock === 'ours') return { state, action: { kind: 'close' } }; // already this chat's
    // A free row, and one held here for its background tasks (`here`): the chat takes that
    // one back as it is.
    return { state, action: { kind: 'open', id: row.id } };
  }
  if (name === 'tab' && !key.ctrl && !key.meta && !key.shift) {
    return { state: { ...state, scope: nextScope(state.scope), cursor: 0, notice: '' } };
  }
  if (key.ctrl && name === 'n') {
    // `^N` asks which scope the new session runs under; with no choices to offer it starts
    // one at once.
    if (!state.choices.length) return { state, action: { kind: 'new' } };
    return { state: { ...state, mode: 'scope', choiceCursor: 0, choiceFilter: '', choiceCaret: 0, notice: '' } };
  }
  if (key.ctrl && name === 'r') {
    if (!row) return { state };
    if (row.lock === 'held') return { state: { ...state, notice: held(row, 'renamed here') } };
    return { state: { ...state, mode: 'rename', name: row.title, nameCaret: row.title.length, notice: '' } };
  }
  if (key.ctrl && name === 'a') {
    // Archive is reversible, so it takes one press: `all`/`project` archives the row and
    // the archived scope unarchives it. The brain re-checks the locks with the disk.
    if (!row) return { state };
    const verb = state.scope === 'archived' ? 'unarchived' : 'archived';
    const no = putAwayRefusal(row, verb);
    if (no) return { state: { ...state, notice: no } };
    return { state, action: { kind: state.scope === 'archived' ? 'unarchive' : 'archive', id: row.id } };
  }
  if (key.ctrl && name === 'x') {
    if (!row) return { state };
    const no = putAwayRefusal(row, 'deleted');
    if (no) return { state: { ...state, notice: no } };
    // Two presses on the same row inside PICKER_ARMED_MS delete it; the first only
    // arms, and the renderer says so (`^x again to delete «title»`). An arm on another
    // row is not this row's, so its `^x` arms afresh.
    const before = state.armed && state.armed.id === row.id ? { key: DELETE_KEY, at: state.armed.at } : null;
    const step = armStep(before, DELETE_KEY, now, PICKER_ARMED_MS);
    if (step.fire) return { state: { ...state, armed: null, notice: '' }, action: { kind: 'delete', id: row.id } };
    return { state: { ...state, armed: { id: row.id, at: now }, notice: '' } };
  }
  // Move it to the CURRENT project (`state.project`, fixed for the picker's life). The
  // chat's own open session, one held here for its background tasks, and one another
  // process holds are refused here, purely, the same way delete refuses them — the
  // actual move (sessions.ts, `moveSessionToProject`) re-checks them with the lock,
  // since a picker row can be stale by the time a key is pressed.
  if (key.ctrl && name === 'p') {
    if (!row) return { state };
    // An archived session stays in the project it was archived under until it is
    // unarchived, which puts its journals back on disk.
    if (row.archived) return { state: { ...state, notice: `"${label(row)}" is archived — unarchive it first` } };
    if (row.lock === 'held') return { state: { ...state, notice: held(row, 'moved') } };
    if (row.lock === 'ours') return { state: { ...state, notice: `"${label(row)}" is the session in this chat — switch away first` } };
    if (row.lock === 'here') return { state: { ...state, notice: `"${label(row)}" is still open here — it cannot be moved until its work has ended` } };
    if ((row.project ?? null) === state.project) return { state: { ...state, notice: `"${label(row)}" is already in this project` } };
    return { state, action: { kind: 'move', id: row.id } };
  }
  const act = editorReducer({ value: state.filter, cursor: state.caret }, oneLine(key) as EditorKey, { multiline: false, width });
  if (act.kind === 'edit') return { state: { ...state, filter: act.state.value, caret: act.state.cursor, cursor: 0, notice: '' } };
  return { state };
}
