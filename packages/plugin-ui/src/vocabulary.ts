// The screen vocabulary: what a plugin's screen is made of and what moves it. Both
// ends speak these words — the plugin builds its frame from them, the client draws one —
// so they are defined here, in a package that imports nothing.

// ─── The tree ─────────────────────────────────────────────────────────────────
// A node is `[type, props, ...children]`: `type` a component name from the host's
// `ui`, `props` a JSON object (reserved: `key` for lists, `id` for a stateful node and
// the source of its events, and `children` and `ref`, which the host drops), children
// nodes or strings. A function prop never crosses the boundary: `onChange` and its kin
// become events by name. `drag` and `drop` are a node's own
// drag/drop refs (below) — likewise carried as data, delivered by name to a web twin.
export type NodeType = 'Box' | 'Text' | 'Markdown' | 'Table' | 'Link' | 'ScrollBox' | 'Select' | 'ListSelect' | 'ListMultiSelect' | 'Checkbox' | 'TextInput' | 'Grid' | 'GridRow' | 'GridCell' | 'Spinner' | 'Progress' | 'Badge' | 'Tabs';
export type Props = Record<string, unknown>;
export type Node = [type: string, props?: Props | Node | string, ...children: (Node | string | null | undefined | false)[]];
export type Tree = Node;

// What the board and the state words ARE — the shape each tuple writes, then its meaning:
//   ['Grid', { id?: string, columns: Array<{ id: string; title: string }>,
//       lanes?: Array<{ id: string; title: string; collapsed?: boolean }>,
//       value?: { column: string; row: string } | null }, ...GridRow] — a two-dimensional
// board of cells; `columns` name what each column stands for, `lanes` (and a row's
// `lane`) group rows under a title that may start collapsed. The cursor is the grid's
// VALUE (`valuePropFor`) — a `{ column, row }` naming the cell it rests on.
//   ['GridRow', { id: string; lane?: string }, ...GridCell]
//   ['GridCell', { column: string }, ...Node | string] — a row's cells; a cell's children
// are ordinary nodes — a card is just content.
//   ['Spinner', { label?: string }] — work in progress, no fraction known.
//   ['Progress', { value: number, label?: string }] — a fraction of a known whole;
// `value` is 0..100.
//   ['Badge', { label: string, tone?: 'neutral' | 'info' | 'success' | 'warn' | 'danger' }]
// — a short state word; `tone` is meaning, and each client resolves its own hues for it.
//   ['Tabs', { id?: string, tabs: Array<{ id: string; label: string }>, value?: string },
//       ...Node | string] — a tab strip with the pane below it; the active tab is its
// VALUE.

// ─── Field values ─────────────────────────────────────────────────────────────
// The state of a remote plugin's stateful nodes — a field's text, a list's cursor, a
// checkbox, a ScrollBox offset, a grid's cursor, a tab strip's active tab — lives with
// the host, keyed by the node's `id`, so typing and the cursor never wait on the plugin.
// Each stateful type names the one prop that carries that state (`valuePropFor`):
// `value` for TextInput, Select, ListSelect, ListMultiSelect, Grid and Tabs, `checked`
// for Checkbox, `offset` for ScrollBox. A
// `value` (`checked`, `offset`) prop in a frame is a WRITE — the plugin clearing a
// field, moving the cursor, replacing `hello` with `goodbye` — applied without asking.
// But a plugin that echoes the value from its own model sends frames that lag the
// typing (`h`, `he`, `hel` while the host holds `hello`), and applying those would
// clobber the input. So per id the host keeps a QUEUE of the last values it itself
// sent, oldest first, and a frame's value is checked against it in this order: found
// in the queue, it is an echo of that moment — the OLDEST matching entry and every
// entry before it drain, and the held value is left exactly as it is; not found there
// but equal to the HELD value, it is a no-op and the queue is left untouched; equal to
// neither, it is a write, applied at once, with the queue emptied. The queue is
// checked before the held value because equaling the held value is not proof the
// plugin caught up — it can just as well be the echo of an OLDER, still-outstanding
// moment: typing `h`, `he`, then backspacing back to `h` sends three frames, and the
// `h` that follows the backspace must not empty the queue, or the still-lagging `he`
// frame would land afterward as a write over the backspace. Draining on a match is
// what keeps a value the person revisits from poisoning the field forever; stopping
// the drain exactly at the oldest match leaves any newer, still-outstanding moment in
// the queue matchable in its own turn, as `he` stays matchable above. A deliberate
// write lands after at most as many frames as there are copies of its value already in
// the queue — bounded by the queue's length, not by one, since each copy is read as
// its own echo in turn. So a plugin that ever sets a field's value sends `value` from
// its model in every frame, updated on each `changed`: its echoes drain the queue, and
// its later write lands. One that sends `value` only to write would find a value typed
// within the queue's reach taken for an echo and dropped. A ScrollBox offset is only
// HELD: nothing is sent for the plugin to echo, so a frame's offset that differs is a
// write. An id absent from a whole frame loses its state. A frame's value prop may
// arrive as JSON `null` — a plugin in a language whose "nothing" serializes that way —
// and is read the same as the prop being absent: no value in the frame.

export interface Keycap { action: string; label: string }
export type ConsumeSpec = string[] | '*';

// The plugin's whole visible state, sent whole and whenever the plugin wants.
export interface Frame {
  surface?: Tree | null;
  modals?: Record<string, Tree | null>;
  keycaps?: Array<Keycap | string>;
  context?: Array<{ label: string; text: string }>;
  keys?: { consume?: ConsumeSpec };
}

// ─── Events the host sends ────────────────────────────────────────────────────
export interface KeyEvent { name: string; id: string; ctrl?: boolean; meta?: boolean; shift?: boolean; action?: string }
export interface FieldEvent { id: string; value?: unknown }

// ─── Drag and drop: a web twin's deed ─────────────────────────────────────────
// Any node may declare itself a drag SOURCE or a drop TARGET — `drag` and `drop` are
// the plugin's own refs ("this row drags as `L`", "this cell drops as `F`"), words the
// vocabulary carries and never invents: the deed is a ref pair and nothing else. The
// two event shapes below are what a WEB TWIN receives (`./web-plugin.js`
// `onDragStart`/`onDrop`) — the wire carries no drag event, so a plugin in another
// language draws the refs with no deed to hear them. Both props are ADDITIVE and
// optional: a plugin built for the vocabulary's previous number draws exactly as it
// did (the number is unchanged, ./versions.ts).
export interface DragStartEvent {
  /** The source node's `drag` ref — the plugin's own word. */
  drag: string;
  /** The node's `id`, where it carries one. */
  id?: string;
}
export interface DropEvent {
  /** The ref the drag carried (`DragStartEvent.drag`). */
  drag: string;
  /** The target node's `drop` ref — the plugin's own word. */
  drop: string;
  /** The node's `id`, where it carries one. */
  id?: string;
}
