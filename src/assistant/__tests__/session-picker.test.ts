import { expect, test } from 'bun:test';
import { formatBytes, liveRows, pickerGroups, pickerKey, rowStatus, pickerMatches, pickerReload, pickerSelected, pickerStart, type PickerAction, type PickerKey, type PickerState } from '../session-picker.ts';
import type { SessionRow } from '../sessions.ts';

const row = (over: Partial<SessionRow>): SessionRow => ({ id: 'x', title: 't', updatedAt: '2026-09-25T10:00:00.000Z', turns: 1, bytes: 10, lock: 'free', status: 'idle', text: '', dir: '/s', project: null, ...over });
const ROWS = [
  row({ id: 'a', title: 'Current chat', lock: 'ours' }),
  row({ id: 'b', title: 'Held one', lock: 'held', text: 'zebrafish in the pond' }),
  row({ id: 'c', title: 'Idle one', text: 'nothing special' }),
];
// Keys in order; each a terminal name, or a whole key for a chord.
function press(state: PickerState, ...keys: (string | PickerKey)[]): { state: PickerState; actions: PickerAction[] } {
  let s = state;
  const actions: PickerAction[] = [];
  for (const k of keys) {
    const step = pickerKey(s, typeof k === 'string' ? { name: k } : k);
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

test('^x asks y/n before a delete — n or Esc keeps it; the held one and this chat’s own are refused', () => {
  const asked = press(pickerStart(ROWS), 'down', 'down', ctrl('x')).state;
  expect(asked.mode).toBe('delete');
  expect(press(asked, 'return').state.mode).toBe('delete'); // ⏎ is not an answer
  expect(press(asked, 'n').state.mode).toBe('list');
  expect(press(asked, 'escape').actions).toEqual([]);
  expect(press(asked, 'y').actions).toEqual([{ kind: 'delete', id: 'c' }]);
  expect(press(asked, ctrl('y')).actions).toEqual([]); // a bare letter answers, not a chord
  expect(press(asked, { name: 'y', meta: true }).actions).toEqual([]);
  expect(press(asked, ctrl('n')).state.mode).toBe('delete');
  const held = press(pickerStart(ROWS), 'down', ctrl('x')).state;
  expect(held.mode).toBe('list');
  expect(held.notice).toBe('"Held one" is open in another flow-assist process — it cannot be deleted');
  const own = press(pickerStart(ROWS), ctrl('x')).state;
  expect(own.mode).toBe('list');
  expect(own.notice).toBe('"Current chat" is the session in this chat — open another one or start a new one (^n) first');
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

test('the picker opens on the current project; Tab shows every session grouped by project, the current one first; Tab again goes back', () => {
  const start = pickerStart(MIXED, '/p/app');
  expect(start.scope).toBe('project');
  expect(pickerMatches(start).map((r) => r.id)).toEqual(['a1', 'a2']);
  const all = press(start, 'down', 'tab').state;
  expect(all.scope).toBe('all');
  expect(all.cursor).toBe(0);
  expect(pickerMatches(all).map((r) => r.id)).toEqual(['a1', 'a2', 'o1', 'o2', 'n1']);
  expect(pickerGroups(all).map((g) => [g.project, g.rows.map((r) => r.id)])).toEqual([['/p/app', ['a1', 'a2']], ['/p/other', ['o1', 'o2']], [null, ['n1']]]);
  expect(pickerSelected(press(all, 'down', 'down').state)!.id).toBe('o1');
  expect(press(all, 'tab').state.scope).toBe('project');
});

test('the filter works in both scopes', () => {
  const s = press(pickerStart(MIXED, '/p/app'), 'z', 'e', 'b', 'r', 'a').state;
  expect(pickerMatches(s).map((r) => r.id)).toEqual(['a1']);
  const all = press(s, 'tab').state;
  expect(all.filter).toBe('zebra');
  expect(pickerMatches(all).map((r) => r.id)).toEqual(['a1', 'n1', 'o2']); // the groups follow their newest match
});

test('no project is a project of its own: the sessions at the top level', () => {
  expect(pickerMatches(pickerStart(MIXED, null)).map((r) => r.id)).toEqual(['n1']);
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
  expect(del.mode).toBe('list');
  expect(del.notice).toBe('"Left one" is still open here — it cannot be deleted until it is put away (when its turn, its children and its background shells have ended, and any subagent you started is stopped)');
  const moved = press(start, 'down', ctrl('p'));
  expect(moved.actions).toEqual([]);
  expect(moved.state.notice).toBe('"Left one" is still open here — it cannot be moved until it is put away (when its turn, its children and its background shells have ended, and any subagent you started is stopped)');
  // A rename goes through: the chat routes it to the conversation that holds the session.
  expect(press(start, 'down', ctrl('r')).state.mode).toBe('rename');
});
