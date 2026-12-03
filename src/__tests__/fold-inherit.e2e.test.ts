// A block latches its fold state at arrival to the chat's reading mode — open while
// anything is open (the global state or a peek), folded while everything is folded —
// and keeps it. These tests drive the REAL chat on a test backend; the rig-level
// sibling (`fold-inherit.rig.test.ts`) pins the same rule on laid-out rows.
//
// OBSERVATION, recorded before the rule changed (the two phases of its test): with the
// whole chat opened (`^o` to level 2) and a turn run, the new output's record bodies
// arrived FOLDED — `⌁ datetime · ok` with no `→ ok` under it, one click away — because a
// record body was click-only (`isClicked`, `recordRows`) whatever the room said. The
// frame then held exactly one `→ ok` (the bodies the key had opened); the test below
// ends on its flip: the frame holds one per turn.
import { afterEach, expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

type Ui = Awaited<ReturnType<typeof bootApp>>;
const settleUntil = async (ok: () => boolean, n = 300) => settleUntilShared(ok, n);

function rowOf(ui: Ui, needle: string): number {
  const at = ui.backend.lastFrame.split('\n').findIndex((r) => r.includes(needle));
  if (at < 0) throw new Error(`"${needle}" is not on screen:\n${ui.backend.lastFrame}`);
  return at;
}
const click = async (ui: Ui, y: number, x = 12) => {
  ui.backend.mouse('down', x, y);
  ui.backend.mouse('up', x, y);
  await settle(6);
};
const count = (ui: Ui, needle: string) => ui.backend.lastFrame.split('\n').filter((r) => r.includes(needle)).length;

// Three turns, each one tool call and an answer — `folds.e2e.test.ts`'s shape with room
// for an arrival between the master switches.
async function threeTurns() {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'datetime', args: {} }],
    [{ text: 'It is Tuesday.' }],
    [{ tool: 'datetime', args: {} }],
    [{ text: 'Still Tuesday.' }],
    [{ tool: 'datetime', args: {} }],
    [{ text: 'Always Tuesday.' }],
  );
  // 52 rows: the flip draws record bodies open, and every assertion here counts rows
  // across the WHOLE transcript — nothing may fall out of the window.
  const ui = await bootApp(model, 100, 52);
  await ui.press('F');
  await ui.type('what day is it?');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('It is Tuesday.'));
  await settle(6);
  return ui;
}
const ask = async (ui: Ui, question: string, answer: string) => {
  await ui.type(question);
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes(answer));
  await settle(8);
};
const details = async (ui: Ui) => {
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
};

test('the whole chat opened: what a new turn\'s output arrives as', async () => {
  const ui = await threeTurns();
  // The whole chat: the stretches, then every record's body (level 2) — the key opens
  // one level per press.
  await details(ui);
  await details(ui);
  expect(count(ui, '→ ok')).toBe(1);
  await ask(ui, 'and now?', 'Still Tuesday.');
  // The flip of the observed behaviour: the new output's record body arrives OPEN — the
  // room was reading, so the block latched open (was: one `→ ok`, the new body folded).
  expect(count(ui, '→ ok')).toBe(2);
  expect(count(ui, '▾ + 1 tool')).toBe(2);
  ui.app.unmount();
});

test('fold inheritance: an open chat keeps new output open; a folded chat keeps it folded', async () => {
  const ui = await threeTurns();
  await details(ui);
  await details(ui);
  await ask(ui, 'and now?', 'Still Tuesday.');
  // Open room: the new block's rows are drawn open.
  expect(count(ui, '→ ok')).toBe(2);
  // Fold everything (the key's fold-all level): what arrived open folds with it.
  await details(ui);
  expect(count(ui, '▸ + 1 tool')).toBe(2);
  expect(count(ui, '→ ok')).toBe(0);
  // Folded room: the next block arrives folded — the conversation's blocks all read
  // the room's mode at arrival and keep it.
  await ask(ui, 'and again?', 'Always Tuesday.');
  expect(count(ui, '▸ + 1 tool')).toBe(3);
  expect(count(ui, '→ ok')).toBe(0);
  ui.app.unmount();
});

test('a peek lights what arrives next; closing it darkens what arrives after', async () => {
  const ui = await threeTurns();
  // Everything is folded (a conversation starts dark). A peek at one stretch is the
  // only thing open in the room.
  expect(count(ui, '▸ + 1 tool')).toBe(1);
  await click(ui, rowOf(ui, '▸ + 1 tool'));
  // What arrives while the peek is open latches open — its stretch line AND its record
  // body — however dark the rest of the screen is.
  await ask(ui, 'and now?', 'Still Tuesday.');
  expect(count(ui, '▾ + 1 tool')).toBe(2);
  expect(count(ui, '→ ok')).toBe(1);
  // Closing the peek leaves what already arrived open…
  await click(ui, rowOf(ui, '▾ + 1 tool'));
  expect(count(ui, '→ ok')).toBe(1);
  // …and darkens what arrives after it: the mode is the global state or a peek, and
  // no peek is left.
  await ask(ui, 'and again?', 'Always Tuesday.');
  expect(count(ui, '▸ + 1 tool')).toBe(2);
  expect(count(ui, '→ ok')).toBe(1);
  ui.app.unmount();
});

test('a call that joins a stretch mid-turn arrives in the room\'s mode', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'datetime', args: {} }],
    [{ text: 'It is Tuesday.' }],
    // Turn 2 runs in two rounds; the hold freezes the second round before its call, so
    // the first call's rows are drawn before the second call joins the stretch.
    [{ tool: 'datetime', args: {} }],
    [{ hold: true }, { tool: 'datetime', args: {} }],
    [{ text: 'Two calls.' }],
  );
  const ui = await bootApp(model, 100, 52);
  await ui.press('F');
  await ui.type('what day is it?');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('It is Tuesday.'));
  await settle(6);
  // The peek: the one block open in a dark room — a room the person is reading in.
  await click(ui, rowOf(ui, '▸ + 1 tool'));
  await ui.type('and now?');
  await ui.press('return');
  await settleUntil(() => model.held);
  await settle(6);
  // The live turn's first call forms the stretch beside the peek and latches open.
  expect(count(ui, '→ ok')).toBe(1);
  // The call that joins the stretch is its own arrival, and it lands in the lit room —
  // open. (The rig suite pins the other end: an arrival in an unlit dark room folds.)
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Two calls.'));
  await settle(8);
  expect(count(ui, '→ ok')).toBe(2);
  ui.app.unmount();
});

test('one click opens one block and leaves its neighbour as it was', async () => {
  const ui = await threeTurns();
  // Two turns on screen, both folded — a dark room latches both shut.
  await ask(ui, 'and now?', 'Still Tuesday.');
  expect(count(ui, '▸ + 1 tool')).toBe(2);
  await click(ui, rowOf(ui, '▸ + 1 tool'));
  // The click stretched turn 1's line open and touched nothing else: turn 2 stayed as
  // the latch left it (this is the pin `folds.e2e.test.ts` keeps too).
  expect(count(ui, '▾ + 1 tool')).toBe(1);
  expect(count(ui, '▸ + 1 tool')).toBe(1);
  // The single tool line under it opens; that is the block the click touched.
  await click(ui, rowOf(ui, '⌁ datetime'));
  expect(count(ui, '→ ok')).toBe(1);
  ui.app.unmount();
});
