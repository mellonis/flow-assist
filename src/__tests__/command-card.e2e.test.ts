// A `run_command` in the transcript's card: the command itself is text someone needs
// to read WHOLE — a compound `a; b; c` is exactly what a head…tail elision eats. The
// card's rows wrap the command to the width, cap it at eight rows and say how much more
// there is; the output and the outcome stay under it.
import { afterEach, expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle, settleUntil } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

type Ui = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: Ui) => ui.backend.lastFrame;
const rowsOf = (ui: Ui) => frameOf(ui).split('\n');
// A frame row's inner text (the frame's own border dropped).
const inner = (r: string) => r.replace(/^\s*│/, '').replace(/│\s*$/, '');
const squash = (s: string) => s.replace(/\s+/g, '');

// The model asks for one command, the person says yes, the answer lands; then the card
// opens its stretch and the record under it (`^o` twice, one level a press).
async function runCommand(ui: Ui, command: string) {
  await ui.press('F');
  await ui.type('run it');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('Confirm'), 5000);
  await ui.press('y');
  await settleUntil(() => frameOf(ui).includes('the answer'), 10_000);
  await settle(8);
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(8);
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(8);
}

function modelFor(command: string) {
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command } }], [{ text: 'the answer' }]);
  return model;
}

// The card's command rows: the record's header (`▾ ! …`) then the rows of the command,
// which end where the output's own bar (`│ `) or the outcome row begins.
function cardRows(ui: Ui): { all: string[]; headerAt: number; command: string[]; outputAt: number; outcomeAt: number } {
  const all = rowsOf(ui).map(inner);
  const headerAt = all.findIndex((r) => /[▸▾] ! /.test(r));
  const command: string[] = [];
  let i = headerAt + 1;
  for (; headerAt >= 0 && i < all.length; i++) {
    const row = all[i]!;
    if (!row.trim()) break;
    if (/^\s*│/.test(row) || /^[✓✗]/.test(row.trim())) break;
    command.push(row);
  }
  const outputAt = i;
  const outcomeAt = all.findIndex((r) => /^[✓✗]/.test(r.trim()));
  return { all, headerAt, command, outputAt, outcomeAt };
}

test('a long command is shown whole, wrapped', async () => {
  const command = 'grep -r PART-ONE src/views/modals.ts src/views/home.ts src/cells.ts | tail -6; echo PART-TWO; ls -l PART-THREE src/a-very-long-file-name.ts src/another-long-one.ts; date';
  const ui = await bootApp(modelFor(command), 100, 40);
  await runCommand(ui, command);
  const { all, headerAt, command: cmdRows } = cardRows(ui);
  expect(all[headerAt]).toContain('! ');
  expect(cmdRows.length).toBeGreaterThan(1); // it wrapped, not cut
  // Every `;`-separated part is in the command's own rows, in order, whole.
  const body = cmdRows.join(' ');
  expect(squash(body)).toContain(squash(command));
  expect(cmdRows.join('')).not.toContain('…');
  // The outcome stays under it.
  expect(all.some((r) => /^[✓✗]/.test(r.trim()))).toBe(true);
  ui.app.unmount();
});

test('a very long command caps at eight rows, and says how much more there is', async () => {
  const command = `run ${'x'.repeat(1000)}`;
  const ui = await bootApp(modelFor(command), 100, 40);
  await runCommand(ui, command);
  const all = rowsOf(ui).map(inner);
  // The command's own rows are its runs of x's — the block draws eight of them.
  const xRows = all.filter((r) => /^\s*(run )?x+\s*$/.test(r));
  expect(xRows).toHaveLength(8);
  // The row under them says there is more, with the count.
  const note = all.find((r) => /… \(\+\d+ more rows?\)/.test(r)) ?? '';
  expect(note).toMatch(/… \(\+\d+ more rows?\)/);
  // Nothing spilled: the outcome row is still inside the frame.
  expect(all.some((r) => /^[✓✗]/.test(r.trim()))).toBe(true);
  ui.app.unmount();
});

test('the wrapped command rows stay clear of the output and the outcome row', async () => {
  const command = 'echo PART-ONE and-a-long-tail-after-it; echo PART-TWO and-a-long-tail-after-it; echo PART-THREE and-a-long-tail-after-it; echo PART-FOUR and-a-long-tail-after-it';
  const ui = await bootApp(modelFor(command), 100, 40);
  await runCommand(ui, command);
  const { all, headerAt, command: cmdRows, outputAt, outcomeAt } = cardRows(ui);
  // The command reads as its own block, its rows contiguous — the output begins on the
  // very next row, never inside the command.
  expect(cmdRows.length).toBeGreaterThan(1);
  expect(/^\s*│/.test(all[outputAt]!)).toBe(true);
  expect(outputAt).toBe(headerAt + 1 + cmdRows.length);
  expect(outcomeAt).toBeGreaterThan(outputAt);
  // The outcome is the block's last row, and the status rides on it.
  const lastBody = all.slice(outcomeAt + 1).find((r) => r.trim());
  expect(lastBody === undefined || !/^\s*│/.test(lastBody)).toBe(true);
  ui.app.unmount();
});
