// A plugin command's panel in the chat: `/mcp` lists the servers in the conversation's
// place, as the session picker lists the sessions, with the plugin's own keys for what
// can be done to the row under the cursor (docs/plugins.md, "Commands, keys and the
// footer"). Pure state and what a key does; the chat owns the state and the render
// (`renderCommandPanel`, src/views/modals.ts) draws it.
//
// The rows are the plugin's and read at every draw (`rows()`), so a panel follows what
// changes under it — a server that connects while the list is up. A key's `run` may
// answer a line for the panel's notice, or a panel of its own, which is opened over this
// one: Esc goes back to the one before it, and closes the last.
import { canonicalBinding, isKey } from '../playback/keys.js';

export type PanelRow = {
  // What the key's `run` is handed for the row under the cursor.
  id: string;
  text: string;
  // Said dim after the text; it gives way first when the row is cut.
  detail?: string;
  // How the detail is coloured: `ok` a good state, `warn` one to look at, `error` one
  // that failed; none — dim.
  tone?: 'ok' | 'warn' | 'error';
  // A group header over the rows that follow: drawn dim, and no key runs on it.
  kind?: 'group';
};

export type PanelKeyDef = {
  // The key as the terminal names it (`d`, `r`, `return`) — a key the panel does not
  // take for itself (`up`, `down`, `escape`). A chord is spelled with its modifier
  // (`ctrl+d`) and matches only with that modifier held.
  key: string;
  label: string;
  // Runs on the row under the cursor (null — the panel has no rows). May answer a line
  // for the notice, a panel to open over this one, or a promise of either.
  run: (id: string | null) => unknown;
  // The key changes which rows there are (a tab switch): once its `run` has answered and
  // no panel opened over this one, the cursor lands on the first row a key can run on —
  // the row `panelStart` opens on. Without it the cursor stays where it was.
  reset?: boolean;
};

export type PanelSpec = {
  title: string;
  rows: () => PanelRow[];
  keys?: PanelKeyDef[];
  // What the panel says when it has no rows.
  empty?: string;
  // Where the panel is drawn: a window in the conversation's place (the default), or a
  // sheet inside the chat's own frame, in the field strip's place, that leaves the screen
  // above it alone.
  look?: 'window' | 'bottom';
  // The strip's tabs, read at every draw like `rows`; drawn in the `bottom` look when there
  // are any. What a tab IS and which rows it serves is the plugin's: the machine only draws
  // the labels and marks the current one.
  tabs?: () => Array<{ label: string; current: boolean }>;
  // The cursor stays on the row it was moved to when the rows change under it (a row that
  // ends, one that appears above), by the row's `id`; when that row is gone it stays at
  // the place it was. Without it the cursor is an index into the rows.
  follow?: boolean;
  // ↑ on the first row is the way out, as Esc is — the door `↓` opened closed by the key
  // that led in. Any list has it, one row and none included, and the hint on the first
  // row says so.
  upAtTopCloses?: boolean;
  // A cursor move, observed: the row under it now, and its index. A preview is laid on
  // screen here, never a decision — a key's `run` is the only thing that
  // decides, and it never calls this. A move between rows observes; a panel's cursor
  // reset (Esc back to the panel underneath, the last one closing) is not a move.
  onCursor?: (id: string, index: number) => void;
  // The panel went WITHOUT a decision, observed: Esc closing the last one, the chat
  // closing, a session change, another panel taking its place. What a preview put on
  // screen is put back here. A key's `run` that closes the panel is a
  // decision and never calls it; Esc back to a panel underneath is not a drop either.
  onDrop?: () => void;
  // Whether a question of the panel's own stands now — its rows show it (the work
  // strip's armed stop row, the `/status` panel's stop row). Esc that closes a strip
  // standing over a watch then closes the strip alone, and the watch stays.
  asking?: () => boolean;
};

// `at`: the id of the row the cursor was last moved to, read when the top panel follows.
export type PanelState = { stack: PanelSpec[]; cursor: number; notice: string; at?: string };

// The keys the panel keeps for itself; a plugin's key of the same name is never run.
export const PANEL_OWN_KEYS = ['up', 'down', 'escape'];

// The first row a key can run on: a group header is nobody's row. 0 when there is no
// such row (or the rows are unreadable), which is where the cursor then rests.
const firstRunnable = (rows: readonly PanelRow[]): number => {
  const at = rows.findIndex((r) => r && r.kind !== 'group');
  return at >= 0 ? at : 0;
};

export const panelStart = (spec: PanelSpec): PanelState => {
  // The cursor starts on the first row a key can run on — a group header is nobody's
  // row. A `rows()` that throws is left at the first row and drawn as its error at
  // every draw, as it would be anyway.
  let cursor = 0;
  try {
    cursor = firstRunnable(spec.rows());
  } catch { /* the error is rows()'s own; the cursor starts at the top */ }
  return { stack: [spec], cursor, notice: '' };
};

export const panelTop = (state: PanelState): PanelSpec => state.stack[state.stack.length - 1]!;

// Where the cursor is in `rows` (the top panel's rows as they are now).
export function panelCursor(state: PanelState, rows: readonly PanelRow[]): number {
  if (panelTop(state).follow && state.at !== undefined) {
    const at = rows.findIndex((r) => r.id === state.at);
    if (at >= 0) return at;
  }
  return Math.min(state.cursor, Math.max(0, rows.length - 1));
}

// The top panel's rows as the plugin gives them now; a throw is no rows and says why.
export function panelRows(state: PanelState): { rows: PanelRow[]; error?: string } {
  try {
    const rows = panelTop(state).rows();
    return { rows: Array.isArray(rows) ? rows.filter((r) => r && typeof r.id === 'string') : [] };
  } catch (e) {
    return { rows: [], error: (e as Error).message };
  }
}

// The keys the top panel offers, the panel's own left out.
export const panelKeys = (state: PanelState): PanelKeyDef[] =>
  (panelTop(state).keys ?? []).filter((k) => k && typeof k.key === 'string' && !PANEL_OWN_KEYS.includes(k.key) && typeof k.run === 'function');

export type PanelStep = { state: PanelState | null; run?: { def: PanelKeyDef; id: string | null } };

type Key = { name?: string; ctrl?: boolean; meta?: boolean };

// A key while the panel is up. `state: null` — the panel closed. The cursor is kept in
// the rows there are now: they may have changed since it moved.
export function panelKey(state: PanelState, key: Key): PanelStep {
  const { rows } = panelRows(state);
  const last = Math.max(0, rows.length - 1);
  const cursor = panelCursor(state, rows);
  // The cursor's row is remembered by id only for a panel that follows its rows.
  const atOf = (to: number): { at?: string } => (panelTop(state).follow && rows[to] ? { at: rows[to]!.id } : {});
  if (key.name === 'escape') {
    if (state.stack.length > 1) return { state: { stack: state.stack.slice(0, -1), cursor: 0, notice: '' } };
    // The last panel closes. The preview a spec laid on screen is put back by whoever
    // drops it (`panelDrop`) — the chat's one drop path, never a key's decision.
    return { state: null };
  }
  // ↑ on the first row is the way out of a panel that says so (`PanelSpec.upAtTopCloses`),
  // the same close Esc is: a panel over another goes back to it, the last one closes.
  // Any row count closes, one row and none included; deeper, ↑ is only a move.
  if (key.name === 'up' && panelTop(state).upAtTopCloses && cursor === 0) {
    if (state.stack.length > 1) return { state: { stack: state.stack.slice(0, -1), cursor: 0, notice: '' } };
    return { state: null };
  }
  if (key.name === 'up' || key.name === 'down') {
    const to = key.name === 'up' ? Math.max(0, cursor - 1) : Math.min(last, cursor + 1);
    // A move is observed before the state is handed back; a key that is no move says
    // nothing. A throw is no move's business — the cursor still goes where it goes.
    const id = to !== cursor ? rows[to]?.id : undefined;
    if (id !== undefined) {
      try { panelTop(state).onCursor?.(id, to); } catch { /* observation only */ }
    }
    return { state: { ...state, cursor: to, ...atOf(to) } };
  }
  if (key.ctrl || key.meta) {
    // Every modifier key is the panel's own silence but the chords its keys spell
    // (`ctrl+d`): a bare name never fires with a modifier held.
    const chord = panelKeys(state).find((k) => k.key.includes('+') && isKey(canonicalBinding(k.key), key));
    if (!chord) return { state };
    // A group header is nobody's row: a key over it runs nothing at all, which is what
    // the row's `kind` promises. The state is the panel's, unchanged.
    if (rows[cursor]?.kind === 'group') return { state };
    return { state: { ...state, cursor, notice: '', ...atOf(cursor) }, run: { def: chord, id: rows[cursor]?.id ?? null } };
  }
  const def = panelKeys(state).find((k) => k.key === key.name);
  if (!def) return { state };
  if (rows[cursor]?.kind === 'group') return { state };
  return { state: { ...state, cursor, notice: '', ...atOf(cursor) }, run: { def, id: rows[cursor]?.id ?? null } };
}

// Whether a key would act on the panel as it is now: a cursor move, Esc / ↑ at the top, or
// a key its own keys name (a chord only with its modifier held). A key the panel does not
// take is none of its business — whatever stands under the panel reads it.
export function panelTakesKey(state: PanelState, key: Key): boolean {
  if (key.name === 'up' || key.name === 'down' || key.name === 'escape') return true;
  const keys = panelKeys(state);
  if (key.ctrl || key.meta) return keys.some((k) => k.key.includes('+') && isKey(canonicalBinding(k.key), key));
  return keys.some((k) => k.key === key.name);
}

// The panel went WITHOUT a decision: Esc on the last one, the chat closing, a session
// change, another panel taking its place. It is `null` after, and the spec's `onDrop`
// has put back whatever it previewed. A key's `run` that closes the panel is a decision
// and closes it without passing here; Esc back to a panel underneath is not a drop.
export function panelDrop(state: PanelState | null): null {
  if (state) {
    try { panelTop(state).onDrop?.(); } catch { /* observation only */ }
  }
  return null;
}

const isSpec = (v: unknown): v is PanelSpec => !!v && typeof v === 'object' && typeof (v as PanelSpec).rows === 'function' && typeof (v as PanelSpec).title === 'string';

// What a key's `run` answered, laid on the panel it ran in: a panel opens over it, a line
// is its notice, anything else leaves it as it is. `reset` is the key's own flag
// (`PanelKeyDef.reset`): its run has answered and no panel opened, so the cursor goes
// back to the first row a key can run on — the row `panelStart` opens on.
export function panelAnswer(state: PanelState, answer: unknown, reset = false): PanelState {
  if (isSpec(answer)) return { stack: [...state.stack, answer], cursor: 0, notice: '' };
  const answered = typeof answer === 'string' && answer ? { ...state, notice: answer } : state;
  if (!reset) return answered;
  return { ...answered, cursor: firstRunnable(panelRows(answered).rows), at: undefined };
}

export { isSpec as isPanelSpec };
