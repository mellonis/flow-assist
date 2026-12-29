// The hint-row arithmetic and the key dialog's table: pure, so the fit is judged
// without a terminal.
import { expect, test } from 'bun:test';
import { cellWidth } from '../../cells.js';
import { keyGlyph } from '../../playback/keys.js';
import { HELP_KEY, KEY_HELP_HINT, fitHints, hintText, keyHelpRows, type Hint } from '../hints.js';

const PICKER_TABLE: Hint[] = [
  { cap: `${keyGlyph('up')}${keyGlyph('down')}`, label: 'pick' },
  { cap: keyGlyph('return'), label: 'open' },
  { cap: keyGlyph('escape'), label: 'close' },
  { cap: keyGlyph('tab'), label: 'project' },
  { cap: keyGlyph({ name: 'n', ctrl: true }), label: 'new' },
  { cap: keyGlyph({ name: 'r', ctrl: true }), label: 'rename' },
  { cap: keyGlyph({ name: 'p', ctrl: true }), label: 'move' },
  { cap: keyGlyph({ name: 'a', ctrl: true }), label: 'archive' },
  { cap: keyGlyph({ name: 'x', ctrl: true }), label: 'delete' },
];
const tokens = (row: string) => row.split(' · ');
const whole = new Set([...PICKER_TABLE.map(hintText), hintText(KEY_HELP_HINT)]);

test('hintText and the help hint name the `?` key', () => {
  expect(HELP_KEY).toBe(keyGlyph({ name: '?' }));
  expect(hintText(KEY_HELP_HINT)).toBe(`${HELP_KEY} keys`);
  expect(hintText({ cap: '^x', label: 'delete' })).toBe('^x delete');
});

test('fitHints never cuts a token and always ends with `? keys`', () => {
  for (const width of [1, 9, 12, 20, 30, 42, 60, 80, 200]) {
    const { row, shown } = fitHints(PICKER_TABLE, width);
    const parts = tokens(row);
    expect(parts.at(-1)).toBe(`${HELP_KEY} keys`);
    for (const part of parts) expect(whole.has(part)).toBe(true);
    expect(shown.at(-1)).toEqual(KEY_HELP_HINT);
    // The joined row fits the width whenever the help token alone does.
    if (width >= cellWidth(`${HELP_KEY} keys`)) expect(cellWidth(row)).toBeLessThanOrEqual(width);
  }
  // A width too narrow for any body token still shows the help token alone.
  expect(fitHints(PICKER_TABLE, 5).row).toBe(`${HELP_KEY} keys`);
});

test('width 42 keeps pick, open and close on the picker table', () => {
  const { row, shown } = fitHints(PICKER_TABLE, 42);
  expect(row).toContain(`${keyGlyph('up')}${keyGlyph('down')} pick`);
  expect(row).toContain(`${keyGlyph('return')} open`);
  expect(row).toContain(`${keyGlyph('escape')} close`);
  expect(row.endsWith(`${HELP_KEY} keys`)).toBe(true);
  expect(shown.length).toBeLessThan(PICKER_TABLE.length + 1);
  expect(cellWidth(row)).toBeLessThanOrEqual(42);
});

test('fitHints puts the help hint last even when the table names it', () => {
  const { row, shown } = fitHints([PICKER_TABLE[0]!, KEY_HELP_HINT, PICKER_TABLE[1]!], 200);
  expect(tokens(row).at(-1)).toBe(`${HELP_KEY} keys`);
  expect(tokens(row).filter((t) => t === `${HELP_KEY} keys`)).toHaveLength(1);
  expect(shown.map(hintText)).toEqual([hintText(PICKER_TABLE[0]!), hintText(PICKER_TABLE[1]!), hintText(KEY_HELP_HINT)]);
});

test('keyHelpRows returns the whole table in order', () => {
  const rows = keyHelpRows(PICKER_TABLE);
  expect(rows).toHaveLength(PICKER_TABLE.length);
  expect(rows.map((r) => `${r.cap} ${r.label}`)).toEqual(PICKER_TABLE.map(hintText));
  // Copies: the dialog never mutates the screen's table.
  expect(rows[0]).not.toBe(PICKER_TABLE[0]!);
});

test('fitHints draws a bound help key its own cap and drops an absent one', () => {
  const bound: Hint = { cap: 'h', label: 'keys' };
  const { row, shown } = fitHints(PICKER_TABLE, 200, bound);
  expect(tokens(row).at(-1)).toBe('h keys');
  expect(row).not.toContain(`${HELP_KEY} keys`);
  expect(shown.at(-1)).toEqual(bound);
  // No help token at all when nothing opens the dialog there.
  const bare = fitHints(PICKER_TABLE.slice(0, 2), 200, null);
  expect(bare.row).toBe(`${hintText(PICKER_TABLE[0]!)} · ${hintText(PICKER_TABLE[1]!)}`);
  expect(bare.shown).toEqual(PICKER_TABLE.slice(0, 2));
});
