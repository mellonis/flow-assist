// The work strip, the one place for the session's background work: `↓` on an empty field
// opens it, `⏎` opens (watches) the row under the cursor and keeps the strip below the
// watch, and Esc closes it (with a watch up, the watch too). The tests share these helpers
// so each reaches the strip the way the app does.
import { bootApp, settleUntil } from './scripted';

type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
const rowsOf = (ui: UI) => frameOf(ui).split('\n');

// The sheet's tab row (`Subagents (n)  Shells (m)`, each `(n +N)` while quiet rows are
// folded) is what tells it is up: the strip is drawn inside the chat's own frame and
// carries no title of its own.
const TAB = /(?:Subagents|Shells) \(\d+(?: \+\d+)?\)/;
export const stripUp = (ui: UI) => TAB.test(frameOf(ui));

// The chat frame's columns on its title row: a docked chat beside a plugin's side shares
// terminal rows with what the plugin draws, so the sheet is read in the chat's own slice.
function chatBounds(rows: string[]) {
  const top = rows.findIndex((r) => r.includes('╭') && r.includes('Flow Assist'));
  if (top < 0) return null;
  const at = rows[top]!.indexOf('Flow Assist');
  const left = Math.max(0, rows[top]!.lastIndexOf('╭', at));
  const right = rows[top]!.indexOf('╮', at);
  const end = rows.findIndex((r, i) => i > top && r.slice(left, right > left ? right + 1 : undefined).trim().startsWith('╰'));
  return { top, left, right, end: end > top ? end : rows.length };
}

// The strip's own lines — from its tab row down to the row over the chat frame's bottom
// border — without opening or closing it, cut to the chat's columns. The chat above says
// the same labels (`subagent «hyn-go» started`), so a frame-wide read would pass on a
// chat line instead.
export function stripText(ui: UI): string {
  const rows = rowsOf(ui);
  const box = chatBounds(rows);
  if (!box) return '';
  const slice = (r: string) => r.slice(box.left, box.right > box.left ? box.right + 1 : undefined);
  const tab = rows.findIndex((r, i) => i > box.top && i < box.end && TAB.test(slice(r)));
  if (tab < 0) return '';
  return rows.slice(tab, box.end).map(slice).join('\n');
}

export function stripRows(ui: UI): string[] {
  const text = stripText(ui);
  return text ? text.split('\n') : [];
}

// `↓` on an empty field opens the strip on its first row.
export async function openStrip(ui: UI): Promise<void> {
  await ui.press('down');
  await settleUntil(() => stripUp(ui));
}

// Esc closes the strip; the field has the keys again.
export async function closeStrip(ui: UI): Promise<void> {
  await ui.press('escape');
  await settleUntil(() => !stripUp(ui));
}

// A live node's row as the strip words it now — its label and its state — or '' when the
// door opened nothing (an ended node is `/status`' to show). The field has the keys again
// on the way out.
export async function stripRow(ui: UI, label: string): Promise<string> {
  await openStrip(ui);
  const row = stripRows(ui).find((r) => r.includes(label)) ?? '';
  await closeStrip(ui);
  return row;
}
