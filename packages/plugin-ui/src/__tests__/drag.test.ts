// The drag seam's vocabulary: a row's `drag` ref and a cell's `drop` ref declare the
// deed's two words, and a web twin receives the pair — the vocabulary carries the
// refs and invents none of the deed's words. The pins are the growth's own class
// (vocabulary-b2.test.ts): a fixture that compiles is the pin for a shape, and the
// number is pinned WHERE it matters — the growth is additive inside its version.
import { expect, test } from 'bun:test';
import type { DragStartEvent, DropEvent, Frame, Node, WebPlugin } from '../index';
import { PLUGIN_UI_V } from '../index';

test('the vocabulary number is still 1 — the drag props grow within it', () => {
  // An ADDITIVE optional prop breaks no plugin built for the previous number
  // (`./versions.ts`'s own law): no bump, `HOST_API` untouched.
  expect(PLUGIN_UI_V).toBe(1);
});

// ─── Typed fixtures: what a plugin writes and a twin receives ─────────────────
const rows: Node = [
  'GridRow',
  { id: 'letter-L', drag: 'L' },
  ['GridCell', { column: 'col-doing', drop: 'F' }, 'A card'],
  ['GridCell', { column: 'col-done' }],
];
const frame: Frame = { surface: rows, keycaps: [{ action: 'open', label: 'Open' }] };
void frame;

// The twin's side of the deed: the hooks take the plugin's own refs and nothing else.
const twin: WebPlugin = {
  frame: () => ({ surface: rows }),
  onAction: () => {},
  onField: () => {},
  onDragStart: (ev: DragStartEvent) => {
    void ev.drag === 'L';
  },
  onDrop: (ev: DropEvent) => {
    void (ev.drag === 'L' && ev.drop === 'F');
  },
};
void twin;

test('the deed carries the plugin\'s refs and no words of its own', () => {
  // The event shapes' own keys — a ref pair (and an optional node id) and nothing
  // more: the vocabulary has none of the deed's words; whatever is SAID about a moved
  // letter or a filled folder is the plugin's own voice.
  const start: DragStartEvent = { drag: 'L', id: 'letter-L' };
  const drop: DropEvent = { drag: 'L', drop: 'F' };
  expect(Object.keys(start).sort()).toEqual(['drag', 'id']);
  expect(Object.keys(drop).sort()).toEqual(['drag', 'drop']);
});

test('the hooks are optional — a twin built for the previous number compiles whole', () => {
  // The no-declaration twin (the contract's minimal shape) needs neither hook.
  const plain: WebPlugin = { frame: () => ({}), onAction: () => {}, onField: () => {} };
  expect(plain.onDragStart).toBeUndefined();
  expect(plain.onDrop).toBeUndefined();
});
