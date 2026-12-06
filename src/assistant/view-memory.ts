// What the chat remembers of a conversation's view while the conversation is left
// loaded and taken back (chat-spec.md (The chat draws a `Conversation`'s snapshot)): the
// folds, the notes mode, the place in the list and the caret. Pure: the chat owns the
// map, keyed by the conversation object, so an entry is never read for another one and
// goes with the object.
import type { FoldState } from './folds.js';
import type { NotesMode } from './step.js';

// How many conversations' views the screen remembers at once: the oldest left behind
// as a newer one is adopted (`KEEP_VIEWS`'s own ceiling).
export const KEEP_VIEWS = 100;

// The `/diff` panel's own place (`src/views/modals.ts`): where the cursor rests, the
// files the person folded and marked reviewed, and the one-file view. It belongs to one
// conversation and reaches no other — stored and restored with the session's view.
export interface DiffViewState {
  // The cursor's row: the file it rests in (`diffFileKey(root, path)`) and its hunk —
  // `-1` on the file's own row; null — the panel's first walk puts it on the first row.
  cursor: { fileKey: string; hunk: number } | null;
  folded: string[];
  reviewed: string[];
  single: boolean;
}
export const emptyDiffView = (): DiffViewState => ({ cursor: null, folded: [], reviewed: [], single: false });

export interface ViewMemory {
  folds: FoldState;
  notes: NotesMode;
  // Where the list was left: null while it rested at its end (and follows it), else the
  // row at its top, said as a message and the offset into it (`rowAnchor`), so it
  // survives rows arriving meanwhile and the folds laid out again.
  place: { at: number; within: number } | null;
  // The caret in the draft, with the draft text it belongs to: the draft may have grown
  // while the conversation was away (a stopped or failed turn puts its queue ahead of
  // it), and then the caret is not where it was.
  caret: { text: string; at: number } | null;
  diff: DiffViewState;
}

// An entry that shares nothing with the live state: the exception set and the latches
// are copied, so a click — or a latch taken — in another conversation never reaches it.
// The latches are what keep the folds on return: without them a restored exception reads
// as a fresh peek, the room reads lit, and the next draw re-admits every block of the
// conversation (`adopt`, folds.ts). The diff panel's sets are copied the same way, and
// its cursor is the entry's own object.
export function rememberView(folds: FoldState, notes: NotesMode, place: ViewMemory['place'], caret: ViewMemory['caret'], diff: DiffViewState = emptyDiffView()): ViewMemory {
  return {
    folds: { open: folds.open, except: new Set(folds.except), settled: new Set(folds.settled ?? []) },
    notes, place, caret,
    diff: { cursor: diff.cursor, folded: [...diff.folded], reviewed: [...diff.reviewed], single: diff.single },
  };
}

// The folds of an entry, as a state the chat may own and change — its latches included,
// so what is drawn back keeps the states it latched with.
export function recalledFolds(m: ViewMemory): FoldState {
  return { open: m.folds.open, except: new Set(m.folds.except), settled: new Set(m.folds.settled ?? []) };
}
