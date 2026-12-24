// A session left while it has an idle subagent is put away with it: the picker reads its
// file status (a sleeper parks — its state rides the state file), and the person who
// comes back gets the subagent rebuilt and answerable (sessions-journal-spec.md (a host
// makes its conversations through one registry)). The real app on the scripted model.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil } from './helpers/scripted';
import { closeStrip, openStrip, stripRows } from './helpers/work-panel';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const frameOf = (ui: { backend: { lastFrame?: string } }) => ui.backend.lastFrame ?? '';
type UI = Awaited<ReturnType<typeof bootApp>>;
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
async function pick(ui: UI, text: string) {
  ui.backend.press({ name: 's', ctrl: true });
  await settle(3);
  const rows = frameOf(ui).split('\n').filter((r) => / msgs? │/.test(r));
  const at = rows.findIndex((r) => r.includes(text));
  if (at < 0) throw new Error(`pick: no row with ${text}`);
  for (let i = 0; i < at; i++) { await ui.press('down'); await settle(1); }
  await ui.press('return');
  await settle(4);
}
async function pickerFrame(ui: UI): Promise<string> {
  ui.backend.press({ name: 's', ctrl: true });
  await settle(3);
  const f = frameOf(ui);
  await ui.press('escape');
  await settle(2);
  return f;
}

test('a session left with an idle subagent is put away with it: the picker reads its file status and the subagent answers a tell after the return', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-leave-idle-'));
  const model = new ScriptedModel();
  const child = model.when((req) => firstUser(req).includes('KEEP-ONE'));
  child.script([{ text: 'first reply' }], [{ text: 'reply after the return' }]);
  model.script([{ text: 'A answer.' }], [{ text: 'B answer.' }]);
  const ui = await bootApp(model, 120, 30, undefined, { sessions: { dir }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false } }, { toastMs: 10_000 });
  await ui.press('F');
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  await ask(ui, '/subagent KEEP-ONE go');
  await settleUntil(() => frameOf(ui).includes('◆ keep-one-go finished:'));
  await ask(ui, '/new');
  await settle(4);
  await ask(ui, 'session B question');
  await settleUntil(() => frameOf(ui).includes('B answer.'));
  // A is put away with its subagent (a sleeper parks): the row is the file's own — its
  // meta and status, no `here` marker, and not `working`.
  const list = await pickerFrame(ui);
  const rowA = list.split('\n').find((r) => r.includes('session A question')) ?? '';
  expect(rowA).toMatch(/· \d+ KB · \d+ msg/);
  expect(rowA).not.toContain('here');
  expect(rowA).not.toContain('working');
  await pick(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  await ask(ui, '/subagent tell keep-one-go anything new?');
  await settleUntil(() => child.requests.length === 2);
  // The answer rides up like every wake turn's: a row of the session on screen.
  await settleUntil(() => frameOf(ui).includes('keep-one-go finished: reply after the return'));
  expect(frameOf(ui)).toContain('keep-one-go finished: reply after the return');
  // Its later answer waits unread in the subagent: the strip's row says answered (`●`
  // counts OTHER sessions, and this one is on screen) — an answered row is folded until
  // `a` shows every row.
  await openStrip(ui);
  await settleUntil(() => stripRows(ui).some((r) => r.includes('keep-one-go')) === false);
  await ui.press('a');
  await settleUntil(() => stripRows(ui).some((r) => r.includes('keep-one-go') && r.includes('answered')));
  await closeStrip(ui);
  ui.app.unmount();
});
