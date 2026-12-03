// What is open in the chat, and what is folded.
//
// A single global flag would open the reasoning, the
// narration, every tool call of every turn and every capped command block at once, so
// reading the output of ONE command would mean unfolding the whole conversation and
// folding it back. A click opens the block under it instead — so the state has to say more than
// "open" or "closed", and it has to say it in a way a key and a click cannot disagree
// about.
//
// One GLOBAL state — everything folded (where a conversation starts) or everything open
// — plus the blocks a click has made an exception of:
//
//   - a click toggles THAT block and nothing else, so opening one command's output
//     never turns into a sticky "expand mode" that brings the verbosity back;
//   - the key is the master switch, and it works ONE level at a time (`nextFoldLevel`,
//     `src/views/modals.ts`): with anything folded it opens the next level — every
//     stretch, then its records, then their bodies — and with nothing folded it closes
//     everything. Opening the stretches clears the exceptions; opening the records adds
//     theirs, so there is always a way back to a known state;
//   - a block whose state nobody has decided latches at ARRIVAL to the chat's reading
//     mode (`adopt`, below): open while anything is open — the global state, or a peek
//     the person opened and has not closed — and folded while everything is folded. The
//     latch is the block's own afterwards: a click touches the block it clicks and
//     nothing else, and later arrivals change nothing that is drawn. Closing the block
//     a person peeked at leaves what already arrived open and darkens only what arrives
//     after it, once no peek remains. A master switch clears the exceptions AND the
//     latches, so what arrives after a fold-all is folded.
//
// No React, no clock. The chat owns the state and resets it with `/clear`, as it
// resets the auto mode and the narration mode.

export interface FoldState {
  // Everything is open unless a click said otherwise (and the other way round).
  open: boolean;
  // The blocks a click or a latch has turned away from the global state, by their ids.
  except: ReadonlySet<string>;
  // The blocks whose state is decided — a latch taken at arrival, or a click after one.
  // Optional so a state a caller built by hand reads as "nothing latched yet"; the sets
  // this module hands out always carry one.
  settled?: Set<string>;
}

// Where a conversation starts, and where `/clear` puts it back.
export function allFolded(): FoldState {
  return { open: false, except: new Set(), settled: new Set() };
}

// Is this block open? A block with no entry decides nothing here: it reads the global
// state. An entry — a click's exception, or a latch that arrived open while the room was
// dark — reads the flip of it. Arrival is where a first state is latched (`adopt`), so
// this is the whole question once the drawn order has stamped what it knows.
export function isOpen(state: FoldState, id: string): boolean {
  return state.except.has(id) ? !state.open : state.open;
}

// A click on one block: it alone changes, whatever the rest of the screen is doing —
// and it DECIDES that block. An open-in-the-dark click is a peek: the reading mode
// counts it and it stops being a latch. Anything else keeps the decision down for
// good, so no later draw adopts the block again.
export function toggleFold(state: FoldState, id: string): FoldState {
  const except = new Set(state.except);
  if (!except.delete(id)) except.add(id);
  const settled = new Set(state.settled ?? []);
  if (except.has(id) && !state.open) settled.delete(id);
  else settled.add(id);
  return { open: state.open, except, settled };
}

// The whole-way key: anything folded → open everything; nothing folded → close
// everything. The exceptions and the latches go either way, which is what makes the
// result a state a person can see the whole of — and what darkens what arrives after a
// fold-all. The chat's `^o` works one level per press instead (`nextFoldLevel`);
// `folds.test.ts` reads this one.
export function flipFolds(state: FoldState): FoldState {
  return { open: !state.open || state.except.size > 0, except: new Set(), settled: new Set() };
}

// The blocks a draw meets for the first time latch here, once — `settled` stamps the
// decision: while anything is open they arrive open, while everything is folded they
// arrive folded. A block already settled, and one carrying an entry of its own (a
// click's), is left exactly as it is: its state is its own for good. A latch that
// arrives open in a dark room is recorded as an exception — it is the flip of the
// global state, which is what `isOpen` already reads. The mode is read BEFORE the new
// ids are stamped, so a block never opens on its own presence. Mutating is deliberate:
// the row builders draw with the chat's own state object, and what a draw stamps is
// what the next draw sees.
export function adopt(state: FoldState, ids: Iterable<string>): void {
  const roomOpen = state.open || [...state.except].some((id) => !(state.settled ?? new Set()).has(id));
  const settled = state.settled ?? (state.settled = new Set<string>());
  for (const id of ids) {
    if (settled.has(id) || state.except.has(id)) continue;
    settled.add(id);
    if (roomOpen && !state.open) (state.except as Set<string>).add(id);
  }
}

// A block that does NOT follow the room: the cap on an open tool trail — the earlier
// calls — which stays folded until a click lifts it, and the key that clears the
// exceptions puts it back. The trail is capped because sixty dim lines are a sheet of
// grey with the end of the turn lost in the middle of it, and a key meaning "open
// everything" is asking for the trail, not for all sixty rows of it. Whoever wants them
// clicks the line that stands for them.
export function isClicked(state: FoldState, id: string): boolean {
  return state.except.has(id);
}

// A block the person OPENED with a click — not merely one that is open because
// everything is, and not one that arrived open (`adopt` latched it): the reading mode
// counts a peek, and a latch is not one. `view-groups.ts` reads it so a group that
// formed around a member the person had opened folds nothing of theirs away; no drawn
// row carries that group's id any more, so the rule stands with the retired head.
export function clickedOpen(state: FoldState, id: string): boolean {
  return state.except.has(id) && !(state.settled ?? new Set()).has(id) && isOpen(state, id);
}

// The blocks a click may open in the chat's pager rather than into the conversation,
// when the block is taller than the rows the conversation has for it. A stretch's
// summary opens into records, one line each, and the earlier calls of a trail belong
// to a trail that already fitted, so both always open where they are too.
const PAGEABLE: ReadonlySet<string> = new Set([
  'view', 'tools', 'thinking', 'reasoning', 'summary', 'job',
]);
// A record's own kind decides whether it may page — the id names the STRETCH's first
// member, which says nothing about the record under it (a step's calls can open a
// stretch with a tall console block inside it). Height still decides in the end: a
// one-line record's body is measured and opens inline.
const PAGEABLE_RECORD: ReadonlySet<string> = new Set(['thought', 'tool', 'console']);
export function pageable(id: string, recordKind?: string): boolean {
  if (isRecordId(id)) return PAGEABLE_RECORD.has(recordKind ?? '');
  return PAGEABLE.has(id.split(':')[1] ?? '');
}

// Whether an id names a record a stretch's summary opens into (`<group id>:<n>`), a fold
// one level down inside the stretch's own fold. A record body reads the same fold state
// as any other block (`isOpen`, and a latch of its own at arrival); what sets a record
// apart is its place in the nesting and how the pager finds it.
export function isRecordId(id: string): boolean {
  return id.startsWith('group:') && id.split(':').length >= 5;
}

// The fold state a block is laid out with to be read WHOLE — how the pager draws it and
// how tall it is measured to be: the block open, and for a trail its cap on earlier
// calls lifted too. The answer is always a state of its own (never the caller's
// untouched), so nothing a measurement stamps in passing reaches the chat's own latches.
// A view's own cap is the caller's (`RowOpts.viewLines`).
export function openInFull(state: FoldState, id: string): FoldState {
  const open = isOpen(state, id);
  let next = open ? { open: state.open, except: new Set(state.except), settled: new Set(state.settled ?? []) } : toggleFold(state, id);
  const m = /^(\d+):tools:(\d+)$/.exec(id);
  if (m) {
    const calls = foldId(Number(m[1]), 'calls', Number(m[2]));
    if (!isClicked(next, calls)) next = toggleFold(next, calls);
  }
  return next;
}

// The blocks a message can have. `thinking` is its reasoning, `reasoning` one thought
// of it where the model thought it (a message can hold several, `n` says which),
// `tools` one stretch of the calls it made — a step's own calls included
// (src/assistant/step.ts) — behind its one-line summary (numbered the same way),
// `calls` the earlier calls that stretch's open trail caps away (numbered with it),
// `view` a command's output capped to its last lines, `group` the withdrawn
// `ƒ Ran N commands` head's own fold id (src/assistant/view-groups.ts), which no drawn
// row carries any more, `summary` what /compact's note holds under its one separator
// row, `job` the output a background shell's end carries under its one line.
export type FoldKind =
  'thinking' | 'reasoning' | 'tools' | 'calls' | 'view' | 'group' | 'summary' | 'job';

// A block's id. It names the message by its place in the conversation rather than by
// its object: the chat REPLACES a message whenever it changes (that is what makes the
// row cache correct), so an id tied to the object would be lost with every token that
// arrives. The place is counted over the messages that are DRAWN — the system prompt is
// not one of them, and it is unshifted onto the list again with every question, which
// would otherwise move every id by one. A kind a message can hold several of (`view`,
// `reasoning`, `tools`, `calls`) adds which one; the count only grows as a turn goes on,
// so it never moves.
const NUMBERED: ReadonlySet<FoldKind> = new Set(['view', 'reasoning', 'tools', 'calls']);
export function foldId(index: number, kind: FoldKind, n = 0): string {
  return NUMBERED.has(kind) ? `${index}:${kind}:${n}` : `${index}:${kind}`;
}
