// Hint rows: a screen's keys as `cap label` tokens that fit whole, and the table the
// `?` key dialog lists. Pure: no React and no state — the renderers and the owners
// read the same entries, so the row and the dialog can never say different things.
import { cellWidth } from '../cells.js';

export interface Hint {
  cap: string;
  label: string;
}

// The key that opens the mini key dialog. A character key, not a chord: `^h` is not
// used because legacy terminals decode Ctrl+H (0x08) as Backspace.
export const HELP_KEY = '?';
export const KEY_HELP_HINT: Hint = { cap: HELP_KEY, label: 'keys' };

// One hint token as the row and the dialog write it.
export function hintText(h: Hint): string {
  return `${h.cap} ${h.label}`;
}

// The tokens a row of `width` cells shows: whole tokens in table order joined ` · `,
// never cut inside a token, with `KEY_HELP_HINT` always last (its width and the
// separator before it are reserved first). A token that does not fit ends the walk:
// the table is ordered primary actions first and the rest live in the dialog.
export function fitHints(hints: readonly Hint[], width: number): { shown: Hint[]; row: string } {
  const body = hints.filter((h) => !(h.cap === KEY_HELP_HINT.cap && h.label === KEY_HELP_HINT.label));
  const sep = ' · ';
  const helpW = cellWidth(hintText(KEY_HELP_HINT));
  const shown: Hint[] = [];
  let used = 0;
  for (const h of body) {
    const tokenW = cellWidth(hintText(h));
    const next = shown.length === 0 ? tokenW : used + cellWidth(sep) + tokenW;
    // The help token is always drawn: reserve the separator before it too.
    if (next + cellWidth(sep) + helpW > width) break;
    shown.push(h);
    used = next;
  }
  shown.push(KEY_HELP_HINT);
  return { shown, row: shown.map(hintText).join(sep) };
}

// The whole table the `?` key dialog lists, one row each. The renderer pads the cap
// column to its widest cap, so the labels line up.
export function keyHelpRows(hints: readonly Hint[]): Array<{ cap: string; label: string }> {
  return hints.map((h) => ({ cap: h.cap, label: h.label }));
}
