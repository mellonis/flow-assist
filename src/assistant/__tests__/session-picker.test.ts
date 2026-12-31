import { expect, test } from 'bun:test';
import { PICKER_ARMED_MS, formatBytes, liveRows, pickerGroups, pickerKey, rowStatus, pickerMatches, pickerReload, pickerSelected, pickerStart, scopeChoices, sourceWords, type PickerAction, type PickerKey, type PickerState } from '../session-picker.ts';
import type { RunSource, SessionRow } from '../sessions.ts';

const row = (over: Partial<SessionRow>): SessionRow => ({ id: 'x', title: 't', updatedAt: '2026-09-25T10:00:00.000Z', turns: 1, bytes: 10, lock: 'free', status: 'idle', text: '', dir: '/s', project: null, ...over });
const ROWS = [
  row({ id: 'a', title: 'Current chat', lock: 'ours' }),
  row({ id: 'b', title: 'Held one', lock: 'held', text: 'zebrafish in the pond' }),
  row({ id: 'c', title: 'Idle one', text: 'nothing special' }),
];
// Keys in order; each a terminal name, or a whole key for a chord. The clock is the
// test's own: a press a millisecond after the one before it, from 1000 up.
function press(state: PickerState, ...keys: (string | PickerKey)[]): { state: PickerState; actions: PickerAction[] } {
  let s = state;
  const actions: PickerAction[] = [];
  let now = 1000;
  for (const k of keys) {
    const step = pickerKey(s, typeof k === 'string' ? { name: k } : k, 60, now++);
    s = step.state;
    if (step.action) actions.push(step.action);
  }
  return { state: s, actions };
}
const ctrl = (name: string): PickerKey => ({ name, ctrl: true });

test('typing filters by every word, in the title or the conversation, case-blind', () => {
  const { state } = press(pickerStart(ROWS), 'Z', 'e', 'b', 'r', 'a');
  expect(state.filter).toBe('Zebra');
  expect(pickerMatches(state).map((r) => r.id)).toEqual(['b']);
  expect(pickerMatches({ ...state, filter: 'idle special' }).map((r) => r.id)).toEqual(['c']);
  expect(pickerMatches({ ...state, filter: 'idle zebra' })).toEqual([]);
  expect(press(state, 'backspace').state.filter).toBe('Zebr');
});

test('the cursor stays inside what is shown, and a change of filter puts it back on top', () => {
  const s = press(pickerStart(ROWS), 'down', 'down', 'down').state;
  expect(s.cursor).toBe(2);
  expect(press(s, 'up', 'up', 'up').state.cursor).toBe(0);
  expect(press(s, 'o').state.cursor).toBe(0);
});

test('Esc clears the filter first, then closes', () => {
  const typed = press(pickerStart(ROWS), 'i', 'd').state;
  const once = press(typed, 'escape');
  expect(once.state.filter).toBe('');
  expect(once.actions).toEqual([]);
  expect(press(once.state, 'escape').actions).toEqual([{ kind: 'close' }]);
});

test('⏎ opens the session under the cursor; the one in this chat just closes; a held one is refused', () => {
  expect(press(pickerStart(ROWS), 'down', 'down', 'return').actions).toEqual([{ kind: 'open', id: 'c' }]);
  expect(press(pickerStart(ROWS), 'return').actions).toEqual([{ kind: 'close' }]);
  const held = press(pickerStart(ROWS), 'down', 'return');
  expect(held.actions).toEqual([]);
  expect(held.state.notice).toBe('"Held one" is open in another flow-assist process — it cannot be opened here');
  expect(press(pickerStart([]), 'return').actions).toEqual([]);
});

test('^n asks for a new session', () => {
  expect(press(pickerStart(ROWS), ctrl('n')).actions).toEqual([{ kind: 'new' }]);
});

test('^n with scopes to choose opens the chooser: no scope starts the ordinary session, a pick names its scope', () => {
  const choices = [
    { name: null, label: 'no scope', note: 'the chat\'s own tools and prompt' },
    { name: 'global', label: 'global', note: 'built-in' },
    { name: 'plainlog-journal', label: 'plainlog-journal', note: 'Journal · project' },
  ];
  const opened = press(pickerStart(ROWS, null, choices), ctrl('n'));
  expect(opened.actions).toEqual([]);
  expect(opened.state.mode).toBe('scope');
  expect(opened.state.choiceCursor).toBe(0);
  // ⏎ on `no scope` starts an ordinary new session.
  expect(press(opened.state, 'return').actions).toEqual([{ kind: 'new' }]);
  // ↓ then ⏎ starts one under the scope under the cursor.
  expect(press(opened.state, 'down', 'return').actions).toEqual([{ kind: 'new', scope: 'global' }]);
  expect(press(opened.state, 'down', 'down', 'return').actions).toEqual([{ kind: 'new', scope: 'plainlog-journal' }]);
  // Typing filters the choices; the cursor goes back to the top of what is left.
  const typed = press(opened.state, 'p', 'l', 'a', 'i');
  expect(typed.state.choiceFilter).toBe('plai');
  expect(typed.state.choiceCursor).toBe(0);
  expect(press(typed.state, 'return').actions).toEqual([{ kind: 'new', scope: 'plainlog-journal' }]);
  // Esc goes back to the list, with nothing chosen and the filter cleared.
  const back = press(typed.state, 'escape').state;
  expect(back.mode).toBe('list');
  expect(back.choiceFilter).toBe('');
  expect(back.notice).toBe('');
  // The cursor never leaves the choices shown.
  expect(press(opened.state, 'up').state.choiceCursor).toBe(0);
  expect(press(opened.state, 'down', 'down', 'down', 'down').state.choiceCursor).toBe(2);
});

test('scopeChoices: no scope first, then the built-ins, then the scopes found with their source', () => {
  const found = {
    scopes: [{ id: 'journal', name: 'journal', description: 'My journal', path: '/p/j.md', source: { kind: 'project' as const } },
             { id: 'plug/a', name: 'a', description: '', path: '/x', source: { kind: 'plugin' as const, plugin: 'plug' } }],
  } as unknown as Parameters<typeof scopeChoices>[0];
  expect(scopeChoices(found)).toEqual([
    { name: null, label: 'no scope', note: 'the chat\'s own tools and prompt' },
    { name: 'global', label: 'global', note: expect.stringContaining('built-in') },
    { name: 'bare', label: 'bare', note: expect.stringContaining('built-in') },
    { name: 'journal', label: 'journal', note: 'My journal · project' },
    { name: 'plug/a', label: 'plug/a', note: 'plugin plug' },
  ]);
});

test('^r renames through a field that starts with the title; Esc goes back; an empty name is not a name', () => {
  const open = press(pickerStart(ROWS), 'down', 'down', ctrl('r')).state;
  expect(open.mode).toBe('rename');
  expect(open.name).toBe('Idle one');
  expect(open.nameCaret).toBe('Idle one'.length);
  expect(press(open, 'escape').state.mode).toBe('list');
  const emptied = press(open, ctrl('u')).state;
  expect(emptied.name).toBe('');
  expect(press(emptied, 'return').actions).toEqual([]);
  const named = press(emptied, 'N', 'e', 'w', 'return');
  expect(named.actions).toEqual([{ kind: 'rename', id: 'c', title: 'New' }]);
  expect(named.state.mode).toBe('list');
  expect(press(pickerStart(ROWS), ctrl('r')).state.mode).toBe('rename'); // this chat's own may be renamed
  const held = press(pickerStart(ROWS), 'down', ctrl('r')).state;
  expect(held.mode).toBe('list');
  expect(held.notice).toBe('"Held one" is open in another flow-assist process — it cannot be renamed here');
});

test('^x arms the row under the cursor; a second ^x within 2 s deletes it, a later one arms afresh', () => {
  expect(PICKER_ARMED_MS).toBe(2000);
  const start = press(pickerStart(ROWS), 'down', 'down').state;
  const armed = pickerKey(start, ctrl('x'), 60, 1000);
  expect(armed.action).toBeUndefined();
  expect(armed.state.armed).toEqual({ id: 'c', at: 1000 });
  const fired = pickerKey(armed.state, ctrl('x'), 60, 1000 + PICKER_ARMED_MS - 1);
  expect(fired.action).toEqual({ kind: 'delete', id: 'c' });
  expect(fired.state.armed).toBeNull();
  expect(fired.state.notice).toBe('');
  const late = pickerKey(armed.state, ctrl('x'), 60, 1000 + PICKER_ARMED_MS);
  expect(late.action).toBeUndefined();
  expect(late.state.armed).toEqual({ id: 'c', at: 1000 + PICKER_ARMED_MS });
});

test('any other key takes the arm away; ↑/↓ to another row and ^x arms that row', () => {
  const rows = [...ROWS, row({ id: 'd', title: 'Another one' })];
  const start = press(pickerStart(rows), 'down', 'down').state; // cursor on 'c'
  const armed = pickerKey(start, ctrl('x'), 60, 1000).state;
  expect(pickerKey(armed, { name: 'down' }, 60, 1100).state.armed).toBeNull();
  expect(pickerKey(armed, { name: 'x' }, 60, 1100).state.armed).toBeNull();
  expect(pickerKey(armed, { name: 'tab' }, 60, 1100).state.armed).toBeNull();
  expect(pickerKey(armed, { name: 'escape' }, 60, 1100).state.armed).toBeNull();
  const other = pickerKey(pickerKey(armed, { name: 'down' }, 60, 1100).state, ctrl('x'), 60, 1200);
  expect(other.action).toBeUndefined();
  expect(other.state.armed).toEqual({ id: 'd', at: 1200 });
  // The arm is 'c''s: the same ^x with the cursor on 'd' arms 'd' and deletes nothing.
  const moved = pickerKey({ ...armed, cursor: 3 }, ctrl('x'), 60, 1200);
  expect(moved.action).toBeUndefined();
  expect(moved.state.armed).toEqual({ id: 'd', at: 1200 });
  // An arm on a row that refuses comes off with the refusal.
  const held = pickerKey({ ...armed, cursor: 1 }, ctrl('x'), 60, 1100);
  expect(held.action).toBeUndefined();
  expect(held.state.armed).toBeNull();
  expect(held.state.notice).toBe('"Held one" is open in another flow-assist process — it cannot be deleted');
});

test('the held one and this chat’s own are refused — nothing is armed', () => {
  const held = press(pickerStart(ROWS), 'down', ctrl('x'));
  expect(held.actions).toEqual([]);
  expect(held.state.armed).toBeNull();
  expect(held.state.notice).toBe('"Held one" is open in another flow-assist process — it cannot be deleted');
  const own = press(pickerStart(ROWS), ctrl('x'));
  expect(own.actions).toEqual([]);
  expect(own.state.armed).toBeNull();
  expect(own.state.notice).toBe('"Current chat" is the session in this chat — open another one or start a new one (^n) first');
});

test('^p moves the row under the cursor to the current project — refused for a held row, this chat\'s own, or one already here', () => {
  const rows = [
    row({ id: 'a', title: 'Current chat', lock: 'ours', project: '/repo/here' }),
    row({ id: 'b', title: 'Held one', lock: 'held', project: '/repo/there' }),
    row({ id: 'c', title: 'Elsewhere', project: '/repo/there' }),
    row({ id: 'd', title: 'Already here', project: '/repo/here' }),
  ];
  // Another project's row is not shown in the picker's own project scope at all —
  // Tab to `all` to reach it, the current project's group listed first.
  const start = { ...pickerStart(rows, '/repo/here'), scope: 'all' as const };
  expect(pickerMatches(start).map((r) => r.id)).toEqual(['a', 'd', 'b', 'c']);
  expect(press(start, 'down', 'down', 'down', ctrl('p')).actions).toEqual([{ kind: 'move', id: 'c' }]);
  const held = press(start, 'down', 'down', ctrl('p')).state;
  expect(held.notice).toBe('"Held one" is open in another flow-assist process — it cannot be moved');
  const own = press(start, ctrl('p')).state;
  expect(own.notice).toBe('"Current chat" is the session in this chat — switch away first');
  const here = press(start, 'down', ctrl('p')).state;
  expect(here.notice).toBe('"Already here" is already in this project');
});

test('pickerReload keeps the filter and pulls the cursor back into a shorter list', () => {
  const s = press(pickerStart(ROWS), 'down', 'down').state;
  const next = pickerReload(s, ROWS.slice(0, 2), 'Deleted «Idle one»');
  expect(next.cursor).toBe(1);
  expect(next.mode).toBe('list');
  expect(next.notice).toBe('Deleted «Idle one»');
  expect(pickerSelected(next)?.id).toBe('b');
});

test('formatBytes says a size the way a person reads it', () => {
  expect(formatBytes(812)).toBe('812 B');
  expect(formatBytes(12 * 1024 + 100)).toBe('12 KB');
  expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
});

// ─── the current project, and all of them ─────────────────────────────────────

const MIXED = [
  row({ id: 'o1', title: 'Other newest', project: '/p/other', updatedAt: '2026-09-25T12:00:00.000Z' }),
  row({ id: 'a1', title: 'App newer', project: '/p/app', updatedAt: '2026-09-25T11:00:00.000Z', text: 'zebra' }),
  row({ id: 'n1', title: 'Loose one', project: null, updatedAt: '2026-09-25T10:30:00.000Z', text: 'zebra' }),
  row({ id: 'a2', title: 'App older', project: '/p/app', updatedAt: '2026-09-25T10:00:00.000Z' }),
  row({ id: 'o2', title: 'Other older', project: '/p/other', updatedAt: '2026-09-25T09:00:00.000Z', text: 'zebra' }),
];

test('the picker opens on every session grouped by project, the current project first; Tab walks all → project → archived → all', () => {
  const start = pickerStart(MIXED, '/p/app');
  expect(start.scope).toBe('all');
  expect(pickerMatches(start).map((r) => r.id)).toEqual(['a1', 'a2', 'o1', 'o2', 'n1']);
  expect(pickerGroups(start).map((g) => [g.project, g.rows.map((r) => r.id)])).toEqual([['/p/app', ['a1', 'a2']], ['/p/other', ['o1', 'o2']], [null, ['n1']]]);
  const project = press(start, 'down', 'tab').state;
  expect(project.scope).toBe('project');
  expect(project.cursor).toBe(0);
  expect(pickerMatches(project).map((r) => r.id)).toEqual(['a1', 'a2']);
  expect(pickerSelected(press(project, 'down').state)!.id).toBe('a2');
  const archived = press(project, 'down', 'tab').state;
  expect(archived.scope).toBe('archived');
  expect(archived.cursor).toBe(0);
  expect(press(archived, 'tab').state.scope).toBe('all');
});

// ─── the archived scope ────────────────────────────────────────────────────────

const MIXED_ARCHIVED = [
  row({ id: 'a1', title: 'App archived', project: '/p/app', updatedAt: '2026-09-25T11:00:00.000Z', archived: '2026-09-26T08:00:00.000Z', text: 'zebra' }),
  row({ id: 'a2', title: 'App live', project: '/p/app', updatedAt: '2026-09-25T10:00:00.000Z', text: 'zebra' }),
  row({ id: 'o1', title: 'Other archived', project: '/p/other', updatedAt: '2026-09-25T09:00:00.000Z', archived: '2026-09-26T09:00:00.000Z' }),
  row({ id: 'n1', title: 'Loose archived', project: null, updatedAt: '2026-09-25T08:00:00.000Z', archived: '2026-09-26T10:00:00.000Z' }),
];

test('the archived scope holds the archived sessions alone, grouped by project as `all` groups them; no other scope shows them', () => {
  const start = pickerStart(MIXED_ARCHIVED, '/p/app');
  expect(pickerMatches(start).map((r) => r.id)).toEqual(['a2']);
  const project = press(start, 'tab').state;
  expect(project.scope).toBe('project');
  expect(pickerMatches(project).map((r) => r.id)).toEqual(['a2']);
  const archived = press(project, 'tab').state;
  expect(pickerMatches(archived).map((r) => r.id)).toEqual(['a1', 'o1', 'n1']);
  expect(pickerGroups(archived).map((g) => [g.project, g.rows.map((r) => r.id)])).toEqual([['/p/app', ['a1']], ['/p/other', ['o1']], [null, ['n1']]]);
  // The filter runs over the scope's own rows: an archived session's words never match in `all`.
  expect(pickerMatches({ ...start, filter: 'loose' })).toEqual([]);
  expect(pickerMatches({ ...archived, filter: 'loose' }).map((r) => r.id)).toEqual(['n1']);
  expect(pickerMatches({ ...archived, filter: 'zebra' }).map((r) => r.id)).toEqual(['a1']);
});

test('^a archives the row under the cursor in all and project, and unarchives it in the archived scope — with no arm', () => {
  const start = pickerStart(MIXED_ARCHIVED, '/p/app');
  expect(press(start, ctrl('a')).actions).toEqual([{ kind: 'archive', id: 'a2' }]);
  expect(press(start, ctrl('a')).state.armed).toBeNull();
  const project = press(start, 'tab').state;
  expect(press(project, ctrl('a')).actions).toEqual([{ kind: 'archive', id: 'a2' }]);
  const archived = press(project, 'tab').state;
  expect(press(archived, ctrl('a')).actions).toEqual([{ kind: 'unarchive', id: 'a1' }]);
  expect(press(archived, ctrl('a')).state.armed).toBeNull();
  // A row under no cursor does nothing.
  expect(press({ ...start, filter: 'nothing' }, ctrl('a')).actions).toEqual([]);
});

test('^a refuses a held row, this chat’s own and one still open here, in the verb\'s own words', () => {
  const rows = [
    row({ id: 'a', title: 'Current chat', lock: 'ours' }),
    row({ id: 'b', title: 'Held one', lock: 'held' }),
    row({ id: 'c', title: 'Here one', lock: 'here' }),
  ];
  const own = press(pickerStart(rows), ctrl('a'));
  expect(own.actions).toEqual([]);
  expect(own.state.notice).toBe('"Current chat" is the session in this chat — open another one or start a new one (^n) first');
  const held = press(pickerStart(rows), 'down', ctrl('a'));
  expect(held.actions).toEqual([]);
  expect(held.state.notice).toBe('"Held one" is open in another flow-assist process — it cannot be archived');
  const here = press(pickerStart(rows), 'down', 'down', ctrl('a'));
  expect(here.actions).toEqual([]);
  expect(here.state.notice).toBe('"Here one" is still open here — it cannot be archived until its work has ended');
  // The archived scope refuses to unarchive it in the unarchive verb's words.
  const put = rows.map((r) => ({ ...r, archived: '2026-09-26T08:00:00.000Z' }));
  const unheld = press({ ...pickerStart(put), scope: 'archived' as const }, 'down', ctrl('a'));
  expect(unheld.actions).toEqual([]);
  expect(unheld.state.notice).toBe('"Held one" is open in another flow-assist process — it cannot be unarchived');
  const unhere = press({ ...pickerStart(put), scope: 'archived' as const }, 'down', 'down', ctrl('a'));
  expect(unhere.state.notice).toBe('"Here one" is still open here — it cannot be unarchived until its work has ended');
});

test('an archived row is neither opened nor moved: ⏎ and ^p say what stands in the way, while rename and ^x twice delete it', () => {
  const put = row({ id: 'x', title: 'Put away', archived: '2026-09-26T08:00:00.000Z' });
  const s = { ...pickerStart([put]), scope: 'archived' as const };
  const opened = press(s, 'return');
  expect(opened.actions).toEqual([]);
  expect(opened.state.notice).toBe('"Put away" is archived — ^a unarchives it');
  // The archived notice stands before the project one: an archived row stays where it is.
  const moved = press(s, ctrl('p'));
  expect(moved.actions).toEqual([]);
  expect(moved.state.notice).toBe('"Put away" is archived — unarchive it first');
  expect(press(s, ctrl('r')).state.mode).toBe('rename');
  const deleted = press(s, ctrl('x'), ctrl('x'));
  expect(deleted.actions).toEqual([{ kind: 'delete', id: 'x' }]);
});

test('the filter works in both scopes', () => {
  const s = press(pickerStart(MIXED, '/p/app'), 'z', 'e', 'b', 'r', 'a').state;
  expect(pickerMatches(s).map((r) => r.id)).toEqual(['a1', 'n1', 'o2']); // the groups follow their newest match
  const project = press(s, 'tab').state;
  expect(project.filter).toBe('zebra');
  expect(pickerMatches(project).map((r) => r.id)).toEqual(['a1']);
});

test('no project is a project of its own: the sessions at the top level', () => {
  expect(pickerMatches(press(pickerStart(MIXED, null), 'tab').state).map((r) => r.id)).toEqual(['n1']);
});

// ─── a status per row ─────────────────────────────────────────────────────────

test("a row's status is the brain's: its live work, a foreign lock, or the seen-mark", () => {
  expect(rowStatus(row({ lock: 'ours', status: 'working' }))).toBe('working');
  expect(rowStatus(row({ lock: 'ours', status: 'waiting' }))).toBe('waiting');
  expect(rowStatus(row({ lock: 'ours', status: 'idle' }))).toBe('idle');
  expect(rowStatus(row({ lock: 'held', status: 'held' }))).toBe('held');
  expect(rowStatus(row({ status: 'done' }))).toBe('done');
  expect(rowStatus(row({}))).toBe('idle');
});

// A conversation first snapshotted under the client's key id gains its session id later;
// the row stands for the session, so the live side must find it by that name — the spec's
// identity with `registry.statusOf`, never the file's older word.
test('a row named by its session id takes the status of the conversation the client pinned by key', () => {
  const rows = [row({ id: 's-1', lock: 'ours', status: 'idle' })];
  const held = liveRows(rows, [{ id: 'desk', sessionId: 's-1', status: 'working' }]);
  expect(held).not.toBe(rows);
  expect(held[0]!.status).toBe('working');
  // A row the live side does not name keeps the list's own status, and a read that moves
  // nothing hands back the same array (a view's memo is not told a list moved).
  const idle = [row({ id: 'parked', status: 'done' })];
  expect(liveRows(idle, [{ id: 'desk', status: 'working' }])).toBe(idle);
  expect(liveRows(rows, [{ id: 'desk', sessionId: 's-1', status: 'idle' }])).toBe(rows);
});


// ─── a session held here for its background tasks ─────────────────────────────
test("a row held here for its background tasks opens on ⏎, keeps its own status, and refuses delete and move until they end", () => {
  const rows = [row({ id: 'a', title: 'Current chat', lock: 'ours' }), row({ id: 'h', title: 'Left one', lock: 'here', status: 'working' })];
  const start = pickerStart(rows);
  expect(press(start, 'down', 'return').actions).toEqual([{ kind: 'open', id: 'h' }]);
  expect(rowStatus(rows[1]!)).toBe('working');
  const del = press(start, 'down', ctrl('x')).state;
  expect(del.armed).toBeNull();
  expect(del.notice).toBe('"Left one" is still open here — it cannot be deleted until its work has ended');
  const moved = press(start, 'down', ctrl('p'));
  expect(moved.actions).toEqual([]);
  expect(moved.state.notice).toBe('"Left one" is still open here — it cannot be moved until its work has ended');
  // A rename goes through: the chat routes it to the conversation that holds the session.
  expect(press(start, 'down', ctrl('r')).state.mode).toBe('rename');
});

// ─── where a pipeline run came from ────────────────────────────────────────────
const runSource = (trigger: RunSource['trigger']): RunSource =>
  ({ kind: 'pipeline', name: 'release-notes', agent: 'release-notes', trigger });

test("sourceWords names a pipeline run's trigger in the title's own words; an ordinary session has none", () => {
  expect(sourceWords(runSource({ kind: 'schedule', id: '09:00' }))).toBe('pipeline · schedule 09:00');
  expect(sourceWords(runSource({ kind: 'event', plugin: 'repo', key: 'release-watcher' }))).toBe('pipeline · event repo/release-watcher');
  expect(sourceWords(runSource({ kind: 'person' }))).toBe('pipeline · you');
  expect(sourceWords(runSource({ kind: 'plugin', plugin: 'repo' }))).toBe('pipeline · plugin repo');
  expect(sourceWords(undefined)).toBeNull();
});
