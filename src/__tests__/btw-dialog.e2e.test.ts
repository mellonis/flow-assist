// The `/btw` aside where `ui.btw` is `dialog` (docs/usage.md (A side question:
// `/btw`)): the ask enters no rows in the chat — the answer opens in a dialog of
// its own, one at a time (a newer answer replaces it) — while the journal records the
// exchange exactly as it does in `chat` mode. The dialog's fork branches at its
// question; Esc closes the dialog. Assertions are on settled frames.
import { afterEach, expect, test } from 'bun:test';
import path from 'node:path';
import { resetSessionConfig } from '../config/load';
import { readJournal, type JournalEvent } from '../assistant/journal';
import { keyGlyph } from '../playback/keys';
import { ScriptedModel, bootApp, settle, settleUntil } from './helpers/scripted';
import { listTree } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  // The run's own settings map is shared by every test of the process: what a test set
  // in `--session` scope, it takes back.
  resetSessionConfig();
});

type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
const rowsOf = (ui: UI) => frameOf(ui).split('\n');
// The dialog's hint row, as the actions' bindings and the close key draw it — the caps
// never spelled here beyond what `keyGlyph` makes of the keys themselves.
const dialogHint = [
  `${keyGlyph('c')} copy`,
  `${keyGlyph({ name: 'f', ctrl: true })} fork`,
  `${keyGlyph('escape')} close`,
].join(' · ');

// The `:` line's own command, as a person types one.
async function command(ui: UI, line: string) {
  await ui.press(':');
  await ui.type(line);
  await ui.press('return');
  await settle();
}

const sessionsDir = (ui: UI) => String((ui.config as { sessions: { dir: string } }).sessions.dir);
// This run's journal, as the tests of the inbox read theirs.
const journalIn = (ui: UI): JournalEvent[] => {
  const dir = sessionsDir(ui);
  const name = listTree(dir).find((n) => n.endsWith('.log.jsonl'));
  return name ? readJournal(path.join(dir, name)) ?? [] : [];
};

test('a dialog-mode ask leaves no rows and opens its answer in a dialog', async () => {
  const model = new ScriptedModel();
  // The aside's own request is answered by a sub-script of its own, held until the
  // ask is on screen and the hint strip's `‡ btw` spins.
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why the fixture races'));
  aside.script([{ hold: true }, { text: 'It shares a file in step two.' }]);
  const ui = await bootApp(model, 120, 36);
  await command(ui, 'config set --session ui.btw dialog');
  await ui.press('F');
  await ui.type('/btw why the fixture races?');
  await ui.press('return');

  // The ask runs at once, and the footer spins `‡ btw` for it in dialog mode too.
  await settleUntil(() => frameOf(ui).includes('‡ btw'));
  // No rows enter the chat — the exchange's place is the dialog to come.
  expect(frameOf(ui)).not.toContain('❯ ‡ ');
  expect(frameOf(ui)).not.toContain('ƒ ‡ btw');

  aside.release();
  await settleUntil(() => frameOf(ui).includes('It shares a file in step two.'));
  const frame = frameOf(ui);
  // The dialog: the question as its title, the answer as markdown under it, and the
  // hint row naming the actions beside their keys — one line, as drawn.
  expect(frame).toContain('why the fixture races?');
  expect(frame).toContain('It shares a file in step two.');
  expect(rowsOf(ui).some((r) => r.includes(dialogHint))).toBe(true);
  expect(frame).not.toContain('❯ ‡ ');
  expect(frame).not.toContain('ƒ ‡ btw');

  // Esc closes the dialog; the conversation keeps no trace of the exchange. The
  // keyboard is the field's again the moment the dialog is dismissed — what is typed
  // reaches the field, never the closed dialog's swallow.
  await ui.press('escape');
  await settle();
  expect(frameOf(ui)).not.toContain('It shares a file in step two.');
  expect(frameOf(ui)).not.toContain('❯ ‡ ');
  await ui.type('what reaches the field');
  await settle();
  expect(frameOf(ui)).toContain('what reaches the field');
  ui.app.unmount();
});

test('two quick asks leave one dialog — the newest — and two journal lines', async () => {
  const model = new ScriptedModel();
  const q1 = 'is one true?';
  const q2 = 'is two true?';
  const first = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('is one true'));
  const second = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('is two true'));
  first.script([{ hold: true }, { text: 'One is true.' }]);
  second.script([{ hold: true }, { text: 'Two is true.' }]);
  const ui = await bootApp(model, 120, 36);
  await command(ui, 'config set --session ui.btw dialog');
  await ui.press('F');
  // Both asks go out before either answer lands: no dialog is up to hold the keyboard
  // while the second question is typed.
  await ui.type(`/btw ${q1}`);
  await ui.press('return');
  await ui.type(`/btw ${q2}`);
  await ui.press('return');

  // The answers arrive in order: the newer one takes the dialog the older opened.
  first.release();
  await settleUntil(() => frameOf(ui).includes('One is true.'));
  second.release();
  await settleUntil(() => frameOf(ui).includes('Two is true.'));
  const frame = frameOf(ui);
  expect(frame).toContain(q2);
  expect(frame).toContain('Two is true.');
  expect(frame).not.toContain('One is true.');
  expect(frame).not.toContain('❯ ‡ ');

  // The journal records both exchanges, in `dialog` mode as in `chat`.
  const btw = journalIn(ui).filter((e) => e.t === 'btw');
  expect(btw.map((e) => e.q)).toEqual([q1, q2]);
  for (const e of btw) expect(e.mode).toBe('dialog');
  ui.app.unmount();
});

test("the dialog's fork branches at its question and the branch keeps the exchange", async () => {
  const model = new ScriptedModel();
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why it races'));
  aside.script([{ text: 'Two steps share a file.' }]);
  const ui = await bootApp(model, 120, 36);
  await command(ui, 'config set --session ui.btw dialog');
  await ui.press('F');
  await ui.type('/btw why it races?');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('Two steps share a file.'));

  // The dialog's fork key (`keys.btwFork`, ^F): the tangent becomes a session of its
  // own — what the main line did after the question stays behind, and the exchange
  // rides into the branch as `chat` mode's rows do.
  ui.backend.press({ name: 'f', ctrl: true });
  await settle();
  const frame = frameOf(ui);
  expect(frame).toContain('Forked from');
  expect(frame).toContain('why it races?');
  expect(frame).toContain('❯ ‡ ');
  expect(frame).toContain('ƒ ‡ btw');
  expect(frame).toContain('Two steps share a file.');
  ui.app.unmount();
});
