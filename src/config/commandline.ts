// The command line's completion, as the chat's field does it. The part of the
// suggestion not typed yet is INLINE: drawn right after the caret, and Tab takes it.
// A LIST opens beside the line (`openList`) while the completion has a candidate the
// line does not hold in full — a lone one is a row that says what matched and what it
// is: ↑/↓ move the selection, Tab and Enter take it, Esc closes it until the text
// changes, and the inline rest shows the selected candidate. The list is as tall as
// the candidates in view, so it grows and shrinks with them. While the list is closed (Esc)
// Tab still takes the offer and walks the other candidates, one per press. A line
// recalled from ↑/↓ history is not one being typed: it opens no list and shows no rest
// until a content edit — a typed character or a paste — clears the mark beside its
// state (`ListState.fromHistory`). The hint the field draws beside it — the candidate's
// label and the others Tab walks — stays on a recalled line, so a Tab that rewrites the
// line is never silent.
//
// Pure: what to draw and what a key does are computed from the text and the list's
// state, so both are tested without a terminal. The chat's field goes through the same
// functions with a completer of its own (src/config/fieldcomplete.ts), so a
// `/command`'s argument and a path in shell mode are drawn and taken exactly as a `:`
// command is.
import type { CompleteResult } from './commands.js';

// A Tab walk in progress: `stem` is the text before the word being completed, `head`
// what the person had typed of that word, `shown` the line as Tab left it. The walk
// is over as soon as the line is anything else.
export interface TabWalk { stem: string; head: string; idx: number; shown: string }

export interface LineView {
  // Where the caret sits in the input, as the editor's own index into it.
  caret: number;
  // The untyped rest of the suggestion, drawn at the end of the line where the caret
  // sits. '' when there is nothing to offer, while walking (the line already holds a
  // whole candidate), and anywhere but the end of the line: the rest belongs after
  // the text, not mid-line.
  ghost: string;
  // What the offered candidate's label says (a session's title beside its number);
  // '' when it has none.
  label: string;
  // The other candidates, named as their rows are (a path's by its segment) — each
  // with its label after it, when it has one.
  others: string[];
}

type Complete = (text: string) => CompleteResult;

// `head` is the prefix of the word being completed and `best` its replacement, so the
// text before that word is the input minus `head`.
const stemOf = (input: string, head: string) => input.slice(0, input.length - head.length);

const walking = (input: string, walk: TabWalk | null): walk is TabWalk => !!walk && walk.shown === input;

const named = (c: string, labels: Record<string, string> | undefined, names: Record<string, string> | undefined) =>
  (labels?.[c] ? `${names?.[c] ?? c} ${labels[c]}` : names?.[c] ?? c);

// A caret past either end of the line is the line's own end: the views are total
// whatever the line's text did to the caret.
const caretAt = (input: string, caret: number): number => Math.max(0, Math.min(input.length, caret));

export function lineView(input: string, caret: number, walk: TabWalk | null, complete: Complete): LineView {
  const at = caretAt(input, caret);
  if (!input.trim()) return { caret: at, ghost: '', label: '', others: [] };
  if (walking(input, walk)) {
    // The candidates of the walk, taken from where it STARTED — from the line as it
    // stands they would narrow to the one Tab just picked.
    const comp = complete(walk.stem + walk.head);
    const all = comp.candidates;
    if (all.length > 1) {
      const pick = walk.idx % all.length;
      return { caret: at, ghost: '', label: comp.labels?.[all[pick]!] ?? '', others: all.filter((_, i) => i !== pick).map((c) => named(c, comp.labels, comp.names)) };
    }
  }
  const comp = complete(input);
  const fits = comp.best && comp.best.toLowerCase().startsWith(comp.head.toLowerCase()) && input.endsWith(comp.head);
  const ghost = fits && at === input.length ? comp.best.slice(comp.head.length) : '';
  return { caret: at, ghost, label: fits ? comp.labels?.[comp.best] ?? '' : '', others: comp.candidates.filter((c) => c !== comp.best).map((c) => named(c, comp.labels, comp.names)) };
}

export function lineTab(input: string, walk: TabWalk | null, complete: Complete): { input: string; walk: TabWalk | null } {
  if (!input.trim()) return { input, walk: null };
  if (walking(input, walk)) {
    const all = complete(walk.stem + walk.head).candidates;
    // A walk over more than one candidate steps to the next. Over exactly one there
    // is nowhere to step, and the line is completed anew from what it holds — which
    // is how a second Tab after a unique `dir/` walks into the directory.
    if (all.length > 1) {
      const idx = (walk.idx + 1) % all.length;
      const shown = walk.stem + all[idx]!;
      return { input: shown, walk: { ...walk, idx, shown } };
    }
  }
  const comp = complete(input);
  if (!comp.best || !input.endsWith(comp.head)) return { input, walk: null };
  // Replace the WORD being completed — not everything before the first space, which
  // is what turned `config ge` + Tab into `get ge`.
  const stem = stemOf(input, comp.head);
  const shown = stem + comp.best;
  return { input: shown, walk: { stem, head: comp.head, idx: Math.max(0, comp.candidates.indexOf(comp.best)), shown } };
}

// ─── The list ────────────────────────────────────────────────────────────────
// The most candidate rows the list shows; more are scrolled around the selection.
export const LIST_ROWS = 8;

// A line's list in progress. `text` is the line the state was last read against: when
// the line is anything else the selection and the Esc are void. `sel` indexes the
// candidates (-1: the completer's best), `moved` whether an arrow moved it since the
// list opened or the text changed, `closed` is Esc, and `fromHistory` is a line the
// person recalled with ↑/↓ — not one being typed — which opens no list and shows no
// rest until a content edit clears the mark.
export interface ListState { text: string; sel: number; moved: boolean; closed: boolean; fromHistory: boolean }
export const newListState = (): ListState => ({ text: '', sel: -1, moved: false, closed: false, fromHistory: false });

// `value` is the full candidate — what a take inserts; `name` is what the row SHOWS: a
// path row names its last segment (the segment being chosen), every other row its value.
export interface ListRow { value: string; name: string; detail: string }
export interface CompletionList {
  // The rows in view, at most `LIST_ROWS`, scrolled around the selection.
  rows: ListRow[];
  // The selected row's place among `rows`.
  at: number;
  // Every candidate, and the selected one's number among them (from 1).
  total: number;
  number: number;
  // The selected candidate, and the rest of it after what is typed ('' when it does not
  // continue the typed word).
  selected: string;
  ghost: string;
  // What the selected candidate's label says, drawn beside the inline rest ('' when none).
  label: string;
  // The lines the list takes — the rows in view and the count line when there are more
  // candidates than rows.
  height: number;
  // `3/41` when more candidates exist than rows are shown.
  count: string;
}

// The list for `input`, or null when none is open: no candidate to list or the line
// already holds its own only one, a line the completion does not end, one closed by
// Esc, or one recalled from history. Reading
// it syncs `state` to the line — a changed line forgets the selection and the Esc — so it
// is safe to call from both the drawing and the keys. Each row names its candidate as
// the completer names it: a path row names its last segment, and its value stays the
// full path a take inserts.
export function openList(input: string, state: ListState, complete: Complete): CompletionList | null {
  if (state.text !== input) { state.text = input; state.sel = -1; state.moved = false; state.closed = false; }
  const shut = () => { state.moved = false; return null; };
  if (state.closed || state.fromHistory || !input.trim()) return shut();
  const comp = complete(input);
  const all = comp.candidates;
  if (!all.length || !input.endsWith(comp.head)) return shut();
  // A line that already holds its only candidate has nothing to choose and nothing to
  // complete — the list would only show the line itself. Several candidates leave
  // something to walk, the line's own word among them.
  if (all.length === 1 && all[0]!.toLowerCase() === comp.head.toLowerCase()) return shut();
  if (state.sel < 0 || state.sel >= all.length) state.sel = Math.max(0, all.indexOf(comp.best));
  const start = Math.max(0, Math.min(all.length - LIST_ROWS, state.sel - Math.floor(LIST_ROWS / 2)));
  const shown = all.slice(start, start + LIST_ROWS);
  const selected = all[state.sel]!;
  const fits = selected.toLowerCase().startsWith(comp.head.toLowerCase());
  const more = all.length > LIST_ROWS;
  return {
    rows: shown.map((value) => ({ value, name: comp.names?.[value] ?? value, detail: comp.details?.[value] ?? comp.labels?.[value] ?? '' })),
    at: state.sel - start,
    total: all.length,
    number: state.sel + 1,
    selected,
    ghost: fits ? selected.slice(comp.head.length) : '',
    label: comp.labels?.[selected] ?? '',
    height: shown.length + (more ? 1 : 0),
    count: more ? `${state.sel + 1}/${all.length}` : '',
  };
}

// A completer that answers the text it was last asked about from memory: one draw or
// key reads the same line more than once, and a completer may list a directory.
function lastOnly(complete: Complete): Complete {
  let text: string | null = null;
  let result: CompleteResult;
  return (t) => {
    if (t !== text) { result = complete(t); text = t; }
    return result;
  };
}

// What the list does with a key. `handled: false`: no list is open, the key is the
// line's own. `input`: the line after the key, when it changed — Tab, and Enter once an
// arrow has moved the selection, replace the word being completed with the selected
// candidate, as the inline Tab does. Enter with the selection untouched is the line's
// own: the list is only a hint then. Taking a candidate the line already holds closes
// the list instead, so the next Enter is the line's own.
export type ListKey = { handled: false } | { handled: true; input?: string };
export function listKey(input: string, state: ListState, key: { name: string; shift?: boolean }, completer: Complete): ListKey {
  const complete = lastOnly(completer);
  const list = openList(input, state, complete);
  if (!list) return { handled: false };
  const step = (by: number): ListKey => { state.sel = (state.sel + by + list.total) % list.total; state.moved = true; return { handled: true }; };
  switch (key.name) {
    case 'down': return step(1);
    case 'up': return step(-1);
    case 'tab': return key.shift ? step(-1) : take(input, state, list, complete);
    // While the selection is untouched the list is only a hint: ⏎ is the line's own.
    case 'return': return state.moved ? take(input, state, list, complete) : { handled: false };
    case 'escape': state.closed = true; return { handled: true };
    default: return { handled: false };
  }
}

function take(input: string, state: ListState, list: CompletionList, complete: Complete): ListKey {
  const comp = complete(input);
  const next = stemOf(input, comp.head) + list.selected;
  if (next === input) state.closed = true;
  return { handled: true, ...(next !== input ? { input: next } : {}) };
}

// The line as drawn: the list's selection as the inline rest, or the inline view alone
// while no list is open. Both belong to the line's LAST word, so they hold only while
// the caret is at the end: mid-line the rows, the ⏎/Tab take and the rest would all
// target the wrong word, and the rest would be spliced in at the caret. A line recalled
// from history offers neither the rows nor the rest; the hint beside it stays, so Tab's
// rewriting is never silent.
export function lineViewWithList(input: string, caret: number, walk: TabWalk | null, state: ListState, complete: Complete): { view: LineView; list: CompletionList | null } {
  const once = lastOnly(complete);
  const at = caretAt(input, caret);
  const list = at === input.length ? openList(input, state, once) : null;
  if (list) return { view: { caret: at, ghost: list.ghost, label: list.label, others: [] }, list };
  const view = lineView(input, caret, walk, once);
  return { view: state.fromHistory && view.ghost ? { ...view, ghost: '' } : view, list: null };
}
