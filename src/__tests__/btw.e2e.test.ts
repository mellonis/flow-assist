// The `/btw` aside on screen (chat-spec.md (the marker paragraph)): the exchange's
// rows carry the `‡ `, the answer opens with its quiet line, and the pair breaks a
// folded stretch of the work around it. The ask runs at once, mid-turn — the queued
// message machinery is untouched beside it. Assertions are on settled frames: the
// frame while anything streams is the streaming expectations' business, not this.
import { afterEach, expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle, settleUntil, type Turn } from './helpers/scripted';
import { nativeFetch } from './helpers/test-setup.ts';

const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
const rowsOf = (ui: UI) => frameOf(ui).split('\n');

// The main turn: one command's block lands, then the round is held mid-flight; while
// it is held the person asks the aside; on release one more command's block lands, and
// the turn ends with nothing written. Both blocks are groupable rows — the aside lands
// between them, so the folded stretch around it splits in two.
const firstRound: Turn = [{ tool: 'run_command', args: { command: 'echo one' } }];
const heldRound: Turn = [{ hold: true }, { tool: 'run_command', args: { command: 'echo two' } }];
const lastRound: Turn = [{ text: '' }];
const asideAnswer = 'Fixture is late in step 2.';

test('a /btw aside draws ‡ rows mid-turn and splits the folded stretch', async () => {
  const model = new ScriptedModel();
  // The aside's own request is answered by a sub-script of its own — the main script's
  // turns are the turn's, and the aside must not consume one.
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('fixture late in step 2'));
  aside.script([{ text: asideAnswer }]);
  model.script(firstRound, heldRound, lastRound);
  const ui = await bootApp(model, 120, 36);
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  // Round one's command block, confirmed; the next round holds mid-flight.
  await settleUntil(() => frameOf(ui).includes('Confirm write: run_command'));
  await ui.press('y');
  await settleUntil(() => model.held);

  // The ask runs at once — no end of the turn is waited on.
  await ui.type('/btw why is the fixture late in step 2?');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('ƒ ‡ btw'));
  // The frame carries the two rows: the question under `❯ ‡ `, the answer under `ƒ ‡ btw`.
  expect(frameOf(ui)).toContain('❯ ‡ ');
  expect(frameOf(ui)).toContain('ƒ ‡ btw');
  const asked: string[] = rowsOf(ui).filter((r) => r.includes('‡ '));
  expect(asked.some((r) => r.includes('❯ ‡ why is the fixture late'))).toBe(true);
  // The quiet line opens the answer row: `btw · ` and the answer after it.
  expect(asked.some((r) => r.includes('‡ btw ·') && r.includes(asideAnswer))).toBe(true);

  // The queued message machinery is untouched: a line typed while the turn runs is
  // queued, said so, and reaches the model at the next request boundary.
  await ui.type('and how do I fix it');
  await ui.press('return');
  await settle();
  expect(frameOf(ui)).toContain('⏎ and how do I fix it');

  // On release the turn's second block lands — after the aside, so the work folds in
  // two stretches with the aside between them (settle first: the frame is read whole).
  model.release();
  await settleUntil(() => frameOf(ui).includes('Confirm write: run_command'));
  await ui.press('y');
  // The turn's end is what lands the queued line as a row — settled frames from there.
  await settleUntil(() => rowsOf(ui).some((r) => r.includes('❯ and how do I fix it')));
  await settle(10);
  const rows = rowsOf(ui);
  const asideAt = rows.findIndex((r) => r.includes('‡ '));
  const groupAt = (from: number, to: number) => rows.slice(from, to).filter((r) => /▸ \+ /.test(r)).length;
  expect(asideAt).toBeGreaterThan(-1);
  expect(groupAt(0, asideAt)).toBe(1);
  expect(groupAt(asideAt + 1, rows.length)).toBe(1);
  ui.app.unmount();
});
