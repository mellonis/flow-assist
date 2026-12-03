// The arrival latch at the rig level: the transcript's real rows laid out turn by turn,
// so each draw brings the blocks it has never seen. What the room read at that moment is
// what the block keeps — a peek lights what arrives next, closing it darkens what arrives
// after, and what already arrived stays as it is. Frames are not needed for any of it
// (`fold-inherit.e2e.test.ts` shows the same on screen).
import { afterEach, expect, test } from 'bun:test';
import { allFolded, flipFolds, toggleFold, type FoldState } from '../assistant/folds';
import { chatRows, type RowOpts } from '../views/modals';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); });

type Row = { spans?: { text?: unknown }[]; open?: boolean; group?: unknown; fold?: string };
const rowText = (r: Row) => (r.spans ?? []).map((s) => String(s.text ?? '')).join('');

test('a block latches its fold state at arrival and keeps it', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'datetime', args: {} }], [{ text: 'It is Tuesday.' }],
    [{ tool: 'datetime', args: {} }], [{ text: 'Still Tuesday.' }],
    [{ tool: 'datetime', args: {} }], [{ text: 'Always Tuesday.' }],
  );
  const rig = conversationRig(model);
  await rig.conv.send('what day is it?');
  await rig.idle();
  const afterOne = rig.conv.messages.length;
  await rig.conv.send('and now?');
  await rig.idle();
  const afterTwo = rig.conv.messages.length;
  await rig.conv.send('and again?');
  await rig.idle();
  const all = rig.conv.messages;

  // One fold state across the draws; `adopt` latches into it as each block is first
  // drawn, exactly as the chat's own state gains them.
  let folds: FoldState = allFolded();
  const opts: RowOpts = { wrap: 100, folds, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: Date.now(), palette: {} };
  const draw = (n: number): Row[] => {
    opts.folds = folds;
    return chatRows(all.slice(0, n) as never, opts) as Row[];
  };
  const stretches = (rows: Row[]) => rows.filter((r) => r.group);
  const bodies = (rows: Row[]) => rows.filter((r) => rowText(r).includes('→ ok'));

  // Turn 1 arrives into a folded room: its stretch line is one folded line and no body
  // is out.
  const first = draw(afterOne);
  expect(stretches(first)).toHaveLength(1);
  expect(stretches(first)[0]!.open).toBe(false);
  expect(bodies(first)).toHaveLength(0);

  // A peek at that stretch is a block open in the room — the only one. Its own record
  // body latched shut in the dark and keeps that latch; the peek opens the stretch.
  const gid = String(stretches(first)[0]!.fold ?? '');
  expect(gid).not.toBe('');
  folds = toggleFold(folds, gid);

  // Turn 2 arrives while the peek is open: it latches open — stretch AND body — however
  // dark the rest of the screen is.
  const second = draw(afterTwo);
  expect(stretches(second).map((r) => r.open)).toEqual([true, true]);
  expect(bodies(second)).toHaveLength(1);
  // The body out is the new turn's: it stands under the second call line, and the
  // first turn's body — latched shut in the dark — never opened.
  expect(rowsAfter(second, bodies(second)[0]!)).toBe(false);

  // Closing the peek leaves what already arrived open…
  folds = toggleFold(folds, gid);
  const closed = draw(afterTwo);
  expect(stretches(closed).map((r) => r.open)).toEqual([false, true]);
  expect(bodies(closed)).toHaveLength(1);

  // …and darkens what arrives after it: the mode is the global state or a peek, and
  // the peek is gone. The latched-open body keeps its state all the same.
  const third = draw(all.length);
  expect(stretches(third).map((r) => r.open)).toEqual([false, true, false]);
  expect(bodies(third)).toHaveLength(1);

  // The fold-all way back (the master switch's final level) clears the exceptions and
  // the latches with the global state: what arrived open folds too.
  const foldAll: FoldState = { open: false, except: new Set(), settled: new Set() };
  opts.folds = foldAll;
  const rows = chatRows(all as never, opts) as Row[];
  expect(stretches(rows).map((r) => r.open)).toEqual([false, false, false]);
  expect(bodies(rows)).toHaveLength(0);
  // The whole-way key is the clearing itself: no exception and no latch crosses it, so
  // what the folds read after it is the global state alone.
  const cleared = flipFolds({ open: false, except: new Set(['x']), settled: new Set(['x']) });
  expect([...cleared.except]).toHaveLength(0);
  expect([...(cleared.settled ?? [])]).toHaveLength(0);
});

// A record that joins a stretch it did not arrive with is its own arrival: it latches
// on its own draw, to the room as it reads then. A live turn adding calls to the stretch
// it started a moment ago is the case.
test('a record joining a settled stretch latches on its own draw', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'datetime', args: {} }], [{ text: 'It is Tuesday.' }],
    // Turn 2 runs in two rounds; the hold freezes the second round before its call, so
    // the first call's rows are drawn — the stretch arrives with one record — before
    // the second call joins it.
    [{ tool: 'datetime', args: {} }], [{ hold: true }, { tool: 'datetime', args: {} }], [{ text: 'Two calls.' }],
  );
  const rig = conversationRig(model);
  await rig.conv.send('what day is it?');
  await rig.idle();
  const afterOne = rig.conv.messages.length;
  let folds: FoldState = allFolded();
  const opts: RowOpts = { wrap: 100, folds, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: Date.now(), palette: {} };
  const draw = (n: number): Row[] => {
    opts.folds = folds;
    return chatRows(rig.conv.messages.slice(0, n) as never, opts) as Row[];
  };
  const stretches = (rows: Row[]) => rows.filter((r) => r.group);
  const bodies = (rows: Row[]) => rows.filter((r) => rowText(r).includes('→ ok'));

  // Turn 1 arrives in the dark and latches shut; the peek at it is the room's one open
  // block — a dark room the person is reading in.
  const first = draw(afterOne);
  folds = toggleFold(folds, String(stretches(first)[0]!.fold ?? ''));

  // The live turn: its first call forms the stretch while the peek is showing, and
  // latches open with it. The turn's promise resolves at the turn's end — which the
  // hold owes — so it runs beside the waits here.
  const running = rig.conv.send('and now?');
  await rig.until(() => model.held);
  const held = draw(rig.conv.messages.length);
  expect(stretches(held)).toHaveLength(2);
  expect(bodies(held)).toHaveLength(1);

  // The call that joins the stretch is its own arrival — it latches to the lit room too.
  model.release();
  await running;
  await rig.idle();
  const joined = draw(rig.conv.messages.length);
  expect(stretches(joined).map((r) => r.open)).toEqual([true, true]);
  expect(bodies(joined)).toHaveLength(2);

  // And the dark room is the other way: the same arrival with no peek anywhere is
  // folded, stretch and records alike.
  const other = conversationRig(new ScriptedModel());
  other.model.script(
    [{ tool: 'datetime', args: {} }], [{ text: 'It is Tuesday.' }],
    [{ tool: 'datetime', args: {} }], [{ hold: true }, { tool: 'datetime', args: {} }], [{ text: 'Two calls.' }],
  );
  await other.conv.send('what day is it?');
  await other.idle();
  const dark = allFolded();
  const darkOpts: RowOpts = { ...opts, folds: dark };
  const darkRuns = other.conv.send('and now?');
  await other.until(() => other.model.held);
  expect((chatRows(other.conv.messages as never, darkOpts) as Row[]).filter((r) => rowText(r).includes('→ ok'))).toHaveLength(0);
  other.model.release();
  await darkRuns;
  await other.idle();
  const settled = chatRows(other.conv.messages as never, darkOpts) as Row[];
  expect(stretches(settled).map((r) => r.open)).toEqual([false, false]);
  expect(settled.filter((r) => rowText(r).includes('→ ok'))).toHaveLength(0);
});

// A record joining a stretch the person has PEEKED open adopts to the room the peek
// lit — the peek is the read mode exactly as the global state is ("the global state or
// a peek"). The stretch was unsettled by the click (a peek is not a latch), and a
// record that reads only where its own id is decided would arrive folded in a room the
// person is reading in — and, unsettled, flip on a later draw.
test("a record joining a peeked stretch arrives in the peek's light and keeps it", async () => {
  const model = new ScriptedModel();
  // One turn in two rounds: the first call's rows are drawn while the second round is
  // held, so the person can peek the stretch before the second call joins it.
  model.script(
    [{ tool: 'datetime', args: {} }], [{ hold: true }, { tool: 'datetime', args: {} }], [{ text: 'Two calls.' }],
  );
  const rig = conversationRig(model);
  let folds: FoldState = allFolded();
  const opts: RowOpts = { wrap: 100, folds, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: Date.now(), palette: {} };
  const draw = (): Row[] => {
    opts.folds = folds;
    return chatRows(rig.conv.messages as never, opts) as Row[];
  };
  const stretches = (rows: Row[]) => rows.filter((r) => r.group);
  const bodies = (rows: Row[]) => rows.filter((r) => rowText(r).includes('→ ok'));

  const running = rig.conv.send('what day is it?');
  await rig.until(() => model.held);
  // The stretch arrives with one record in a dark room and latches shut.
  const first = draw();
  expect(stretches(first)).toHaveLength(1);
  expect(bodies(first)).toHaveLength(0);

  // The peek: that stretch is the one block open in the room. Its first record body
  // latched shut in the dark and keeps that latch.
  const gid = String(stretches(first)[0]!.fold ?? '');
  folds = toggleFold(folds, gid);
  const peeked = draw();
  expect(stretches(peeked)[0]!.open).toBe(true);
  expect(bodies(peeked)).toHaveLength(0);

  // The call that joins the peeked stretch is its own arrival — and the room is lit by
  // that very peek: its body arrives OPEN.
  model.release();
  await running;
  await rig.idle();
  const joined = draw();
  expect(stretches(joined)[0]!.open).toBe(true);
  expect(bodies(joined)).toHaveLength(1);
  // A later draw does not flip it.
  expect(bodies(draw())).toHaveLength(1);

  // And the latch is the record's own: shut the peek and open it again, and the body is
  // still out — where it arrived.
  folds = toggleFold(folds, gid);
  expect(bodies(draw())).toHaveLength(0);
  folds = toggleFold(folds, gid);
  expect(bodies(draw())).toHaveLength(1);
});

// A peek takes only the ids it presses (`toggleFold`): a family whose every mark met a
// peek — the summary's, then its record's body — has arrived all the same, and a record
// landing after that reads the room those peeks lit. The family's LATCHES are gone from
// `settled` at that moment, which is the one thing the state shares with a caller's own
// `except`: what separates them is the family's arrival anchor, a mark stamped with the
// summary that no peek takes and a hand-built state never gains.
test("a record landing after every family mark was peeked joins in the peek's light", async () => {
  const model = new ScriptedModel();
  // One turn in two rounds: the first call's rows are drawn while the second round is
  // held, so the person can open the stretch and its first record before the second
  // call lands with it.
  model.script(
    [{ tool: 'datetime', args: {} }], [{ hold: true }, { tool: 'datetime', args: {} }], [{ text: 'Two calls.' }],
  );
  const rig = conversationRig(model);
  let folds: FoldState = allFolded();
  const opts: RowOpts = { wrap: 100, folds, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: Date.now(), palette: {} };
  const draw = (): Row[] => {
    opts.folds = folds;
    return chatRows(rig.conv.messages as never, opts) as Row[];
  };
  const stretches = (rows: Row[]) => rows.filter((r) => r.group);
  const bodies = (rows: Row[]) => rows.filter((r) => rowText(r).includes('→ ok'));

  const running = rig.conv.send('what day is it?');
  await rig.until(() => model.held);
  // The stretch arrives with one record in a dark room and latches shut.
  const first = draw();
  expect(stretches(first)).toHaveLength(1);
  expect(bodies(first)).toHaveLength(0);

  // The person opens the stretch and then its first record's body — one peek per id.
  // Every mark the family held is what those peeks took; the room they lit is the read
  // mode the family's records arrive to.
  const gid = String(stretches(first)[0]!.fold ?? '');
  folds = toggleFold(folds, gid);
  const recordId = String(draw().find((r) => String(r.fold ?? '').startsWith(`${gid}:`))?.fold ?? '');
  expect(recordId).not.toBe('');
  folds = toggleFold(folds, recordId);
  const opened = draw();
  expect(stretches(opened)[0]!.open).toBe(true);
  expect(bodies(opened)).toHaveLength(1);

  // The call that lands after all of that is its own arrival, into the peek-lit room:
  // its body arrives OPEN and keeps it.
  model.release();
  await running;
  await rig.idle();
  const joined = draw();
  expect(stretches(joined)[0]!.open).toBe(true);
  expect(bodies(joined)).toHaveLength(2);
  // A later draw does not flip it.
  expect(bodies(draw())).toHaveLength(2);
});

// Whether any call line is drawn after this row — the body the assertions pick is the
// LAST turn's, standing under its own call line and no earlier one's.
function rowsAfter(rows: Row[], target: Row): boolean {
  return rows.slice(rows.indexOf(target) + 1).some((r) => rowText(r).includes('⌁ datetime'));
}
