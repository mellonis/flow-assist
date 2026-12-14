// The vocabulary grows within its number: the board and the state words, and the two
// seams a client resolves. A fixture that compiles is the pin for what a plugin writes —
// the node tuple's shape — and the value rows are pinned at runtime.
import { expect, test } from 'bun:test';
import type { Frame, Node, NodeType } from '../index';
import { PLUGIN_UI_V, valuePropFor } from '../index';

test('the vocabulary number is still 1 — growth is free within it', () => {
  expect(PLUGIN_UI_V).toBe(1);
});

test('a Grid and a Tabs carry their value in `value`', () => {
  expect(valuePropFor('Grid')).toBe('value');
  expect(valuePropFor('Tabs')).toBe('value');
});

test('the board, the wait and the state word join the type names', () => {
  const names: NodeType[] = ['Grid', 'GridRow', 'GridCell', 'Spinner', 'Progress', 'Badge', 'Tabs'];
  expect(names).toHaveLength(7);
});

// ─── Typed fixtures: one per node ─────────────────────────────────────────────
// What a plugin writes and a client reads. A node's props are a JSON object wherever
// they cross, so the sample is the pin — a shape that compiles into `Node`.
const cell: Node = ['GridCell', { column: 'col-doing' }, ['Badge', { label: 'blocked', tone: 'warn' }], 'Card title'];
const row: Node = ['GridRow', { id: 'row-1', lane: 'lane-backlog' }, cell, ['GridCell', { column: 'col-done' }]];
const grid: Node = [
  'Grid',
  {
    id: 'board',
    columns: [{ id: 'col-doing', title: 'Doing' }, { id: 'col-done', title: 'Done' }],
    lanes: [{ id: 'lane-backlog', title: 'Backlog', collapsed: false }],
    value: { column: 'col-doing', row: 'row-1' },
  },
  row,
];
const spinner: Node = ['Spinner', { label: 'Loading the board' }];
const progress: Node = ['Progress', { value: 42, label: 'Copying' }];
const badge: Node = ['Badge', { label: 'ready', tone: 'success' }];
const tabs: Node = [
  'Tabs',
  { id: 'panes', tabs: [{ id: 'tab-board', label: 'Board' }, { id: 'tab-log', label: 'Log' }], value: 'tab-board' },
  'the pane below',
];
// A plugin whose "nothing" serializes as `null` may send one as a value.
const cursorless: Node = ['Grid', { columns: [{ id: 'col-doing', title: 'Doing' }], value: null }];

const board: Frame = {
  surface: ['Box', {}, grid, spinner, progress, badge, tabs],
  keycaps: [{ action: 'move', label: 'Move card' }],
};

test('the board frame holds its cells and its cursor', () => {
  expect(board.surface?.[0]).toBe('Box');
  const [, props] = grid;
  expect((props as { value: unknown }).value).toEqual({ column: 'col-doing', row: 'row-1' });
  const [, bare] = cursorless;
  expect((bare as { value: unknown }).value).toBeNull();
});
