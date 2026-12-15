// The twin contract: what a web twin of a plugin IS — the seam between a web loader and
// the twin it draws. Types only, no React and no DOM: the package imports nothing, so a
// loader and a twin speak the same words in any runtime a browser gives. The loader
// builds the twin once, `BuildWebPlugin` against the loader's own `WebPluginApi`; the
// twin answers its whole screen as a `Frame` whenever the loader draws one, and takes
// what the person did back as an action, a field event, a key. `entry` is what the
// screen offers beside the twin — a chip per action — and `dispose` ends what the twin
// holds when the loader is done with it.
import type { DragStartEvent, DropEvent, FieldEvent, Frame, KeyEvent } from './vocabulary.js';

// One chip on the twin's screen: the action a press sends, and the key that sends it.
export interface EntryChip { action: string; key?: string }

// What the loader gives the twin: `call` is the plugin's own verbs — a verb and its
// arguments, answered with the verb's result; `redraw` says the twin's screen changed
// and the loader may draw it again; and `size`, where the loader knows one, is the
// panel's region in CELLS (the terminal columns a pane lays its row out in) — read
// wherever the twin composes its frame, since the region moves as the window does. A
// loader that knows no measure carries no size: a twin's own fallback stands there.
export interface WebPluginApi {
  call<T = unknown>(verb: string, args?: unknown): Promise<T>;
  redraw(): void;
  size?: { width: number; height: number };
}

export interface WebPlugin {
  // The twin's whole screen, as it is now — never a diff.
  frame(): Frame;
  entry?: EntryChip[];
  // A chip's action was pressed.
  onAction(action: string): void | Promise<void>;
  // A stateful node's value moved — typed into, a cursor moved.
  onField(ev: FieldEvent): void | Promise<void>;
  onKey?(ev: KeyEvent): void | Promise<void>;
  // A drag began on this twin's `drag` node: the event carries the node's own ref and
  // no more — the deed's words stay the twin's (the vocabulary has none). The loader
  // calls it at the drag's start; whatever the drag shows is the browser's own.
  onDragStart?(ev: DragStartEvent): void | Promise<void>;
  // A drop of `ev.drag` landed on this twin's `drop` node: the pair of refs — the
  // source's and the target's, both the plugin's own words — is the whole deed.
  onDrop?(ev: DropEvent): void | Promise<void>;
  // A model-opened screen (the host's `openScreen` notice — `plugin`, the screen's name,
  // its params) reached this twin. It mirrors the screens' `open(api, params)` where the
  // plugin declares one: the twin sets its own state to what the screen names. A name the
  // twin draws never changes what stands and says so — no phantom state. The return is
  // the twin's verdict of what took the open, the screens' own offer: `true` — the screen
  // went up; what was opened, in the twin's own words (`board FRONT`) — like `open`
  // returning a label. `false` is SILENCE, the same as returning nothing (a twin of the
  // earlier shape, or a name it did not take) — never a verdict that the screen did not
  // go up: the loader claims nothing on the twin's behalf, the host words the silence,
  // and the model pays the host's wait out. The loader answers the host's `screenOpened`
  // with the verdict that came, so the model reads what the panel actually did; a DECLINE
  // is a throw's own words, never `false`. Optional: a twin without it ignores the notice
  // as the loader's own note.
  openScreen?(name: string, params: unknown): void | boolean | string;
  dispose?(): void;
}

// The shape a loader loads: one function, given the api, answering the twin — at once or
// when it has it.
export type BuildWebPlugin = (api: WebPluginApi) => WebPlugin | Promise<WebPlugin>;
