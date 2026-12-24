// The state a click and the key share. They cannot be allowed to disagree: a click
// opens ONE block, and after either the person must be able to say what the screen is
// showing. The chat's key now works one level per press (`nextFoldLevel`,
// `src/views/modals.ts`), so the whole-way `flipFolds` this file still covers is a
// retained helper.
import { expect, test } from 'bun:test';
import { adopt, allFolded, clickFold, flipFolds, foldId, isClicked, isOpen, openInFull, toggleFold } from '../folds';

const a = foldId(0, 'tools');
const b = foldId(1, 'tools');

test('a conversation starts with everything folded', () => {
  const s = allFolded();
  expect(isOpen(s, a)).toBe(false);
  expect(isOpen(s, b)).toBe(false);
});

test('a click opens one block and leaves its neighbour folded', () => {
  const s = toggleFold(allFolded(), a);
  expect(isOpen(s, a)).toBe(true);
  expect(isOpen(s, b)).toBe(false);
  // …and a second click on it closes it again.
  expect(isOpen(toggleFold(s, a), a)).toBe(false);
});

test('the key opens everything — the block clicked shut included — and closes everything again', () => {
  // Everything folded but one: anything folded, so the key opens all of it.
  const clicked = toggleFold(allFolded(), a);
  const open = flipFolds(clicked);
  expect(open.open).toBe(true);
  expect(open.except.size).toBe(0);
  expect(isOpen(open, a)).toBe(true);
  expect(isOpen(open, b)).toBe(true);
  // Everything open but one, which was clicked shut: still anything folded, so the
  // key opens all of it rather than closing what is already mostly open.
  const shut = toggleFold(open, b);
  expect(isOpen(shut, b)).toBe(false);
  const again = flipFolds(shut);
  expect(isOpen(again, b)).toBe(true);
  // Nothing folded now: the key closes everything.
  const closed = flipFolds(again);
  expect(closed.open).toBe(false);
  expect(closed.except.size).toBe(0);
  expect(isOpen(closed, a)).toBe(false);
});

test('a block latches its state at arrival — open while anything is open, folded while everything is', () => {
  const open = flipFolds(allFolded());
  // A turn that arrives while everything is open arrives open.
  expect(isOpen(open, foldId(7, 'view', 2))).toBe(true);
  expect(isOpen(allFolded(), foldId(7, 'view', 2))).toBe(false);
  // The mixed room: everything folded but one peek. What arrives beside the peek
  // latches open…
  const peek = toggleFold(allFolded(), a);
  const arrived = foldId(7, 'view', 2);
  adopt(peek, [arrived]);
  expect(isOpen(peek, arrived)).toBe(true);
  // …and keeps it after the peek closes, while the arrival after that is folded again:
  // the mode is the global state or a peek, and no peek is left.
  const closed = toggleFold(peek, a);
  expect(isOpen(closed, arrived)).toBe(true);
  const later = foldId(8, 'view', 2);
  adopt(closed, [later]);
  expect(isOpen(closed, later)).toBe(false);
  expect(isOpen(closed, arrived)).toBe(true);
  // A master switch clears the exceptions and the latches on the way through: the
  // whole-way key opens everything first (anything was folded), and the press after
  // that folds it all — what arrived open keeps nothing of its latch and folds too.
  const allOpen = flipFolds(closed);
  expect(allOpen.except.size).toBe(0);
  expect((allOpen.settled ?? new Set()).size).toBe(0);
  const foldedAgain = flipFolds(allOpen);
  expect(foldedAgain.open).toBe(false);
  expect(isOpen(foldedAgain, arrived)).toBe(false);
  // And after a fold-all the reading mode is dark again: what arrives next is folded.
  adopt(foldedAgain, [foldId(9, 'view', 0)]);
  expect(isOpen(foldedAgain, foldId(9, 'view', 0))).toBe(false);
});

test('each reasoning block of a message has its own id', () => {
  expect(foldId(3, 'reasoning', 2)).toBe('3:reasoning:2');
});

test('the blocks of one message are told apart, and so are two messages', () => {
  const ids = [foldId(0, 'thinking'), foldId(0, 'reasoning'), foldId(0, 'reasoning', 1), foldId(0, 'tools'), foldId(0, 'calls'), foldId(0, 'view'), foldId(0, 'view', 1), foldId(1, 'tools')];
  // A stretch keeps its number as the turn grows: an id never names another one later.
  expect(foldId(3, 'tools', 2)).toBe('3:tools:2');
  expect(new Set(ids).size).toBe(ids.length);
});

test('the state a click makes is a new object — the chat never mutates what it drew with', () => {
  const s = allFolded();
  const next = toggleFold(s, a);
  expect(next).not.toBe(s);
  expect(isOpen(s, a)).toBe(false);
});

test('read whole, a block is open — and a trail has its earlier calls too — while the state itself is untouched', () => {
  const s = allFolded();
  const tools = foldId(2, 'tools', 1);
  const whole = openInFull(s, tools);
  expect(isOpen(whole, tools)).toBe(true);
  expect(isClicked(whole, foldId(2, 'calls', 1))).toBe(true);
  expect(isOpen(s, tools)).toBe(false);
  // Already open because everything is: left open, not toggled shut.
  const all = flipFolds(s);
  expect(isOpen(openInFull(all, foldId(2, 'view', 0)), foldId(2, 'view', 0))).toBe(true);
});

test('a click on a trail cap opens it whatever the room, and closing it is not an opening', () => {
  const tools = foldId(4, 'tools', 0);
  // A cap's real id, as `foldId` makes it: the kind is `calls`, numbered with its trail.
  const calls = foldId(4, 'calls', 0);
  expect(calls).toBe('4:calls:0');
  // The room open by the key: a stretch is open while its cap on earlier calls stays
  // folded — a cap follows neither the room nor a level, only a click.
  const roomOpen = flipFolds(allFolded());
  expect(isOpen(roomOpen, tools)).toBe(true);
  expect(isClicked(roomOpen, calls)).toBe(false);
  const opened = clickFold(roomOpen, calls);
  expect(opened.opening).toBe(true);
  expect(isClicked(opened.next, calls)).toBe(true);
  // Clicked back: the cap closes, which is not an opening — nothing lands on its line.
  const closed = clickFold(opened.next, calls);
  expect(closed.opening).toBe(false);
  expect(isClicked(closed.next, calls)).toBe(false);
  // The room folded: the cap opens on the first click all the same, and closes on the next.
  const fromShut = clickFold(allFolded(), calls);
  expect(fromShut.opening).toBe(true);
  expect(isClicked(fromShut.next, calls)).toBe(true);
  expect(clickFold(fromShut.next, calls).opening).toBe(false);
  // Any other block reads the room: folded in a folded room, shut in an open one.
  expect(clickFold(allFolded(), tools).opening).toBe(true);
  expect(clickFold(openInFull(allFolded(), tools), tools).opening).toBe(false);
});
