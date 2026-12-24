// Which request each key reaches while a subagent the person started is idle or in a later
// turn (ask-children-spec.md (subagent y/n), (agent tree), (watching a child)): the session's own y/n,
// the settings-file y/n and the session's question keep their keys; a later turn's y/n is
// offered like any child's; the work strip and the watch act on an idle node; a `/subagent
// tell` typed while a y/n waits is a command line. The real app on the scripted model; the
// pause before an answer counts is read from `askClock`, which the tests move.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askClock } from '../assistant/child-ask-guard.ts';
import { acceptedConfigPath, guardConfigFiles, hostStateDir, loadConfig, resetSessionConfig, unguardConfigFiles } from '../config/load.ts';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil } from './helpers/scripted';
import { askUp } from './helpers/ask-block';
import { closeStrip, openStrip, stripRow, stripRows, stripText, stripUp } from './helpers/work-panel';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const realNow = askClock.now;
const clock = { t: 10_000 };
const localConfig = () => path.join(hostStateDir(), 'config.local.json');
afterEach(() => {
  globalThis.fetch = realFetch;
  askClock.now = realNow;
  unguardConfigFiles();
  resetSessionConfig();
  fs.rmSync(localConfig(), { force: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  for (const f of fs.readdirSync(hostStateDir())) if (f.includes('.rejected-')) fs.rmSync(path.join(hostStateDir(), f));
});

type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
const pause = () => { clock.t += 700; };
const BLOCK = 'Confirm write: run_command';
const OWN = 'Press y to confirm';

type Turn = Parameters<ScriptedModel['script']>;
// A booted chat. Each mark is one subagent, `turns` its scripted responses in order.
async function boot(marksOf: { mark: string; turns: Turn }[] | ((root: string) => { mark: string; turns: Turn }[]), config: Record<string, unknown> = {}) {
  clock.t = 10_000;
  askClock.now = () => clock.t;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-keys-')));
  const model = new ScriptedModel();
  const marks = typeof marksOf === 'function' ? marksOf(root) : marksOf;
  const children = marks.map(({ mark, turns }) => {
    const child = model.when((req) => firstUser(req).includes(mark));
    child.script(...turns);
    return child;
  });
  const ui = await bootApp(model, 140, 34, undefined, { sessions: { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'fa-keys-s-')) }, shell: { roots: [root] }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false }, ...config }, { toastMs: 10_000 });
  await ui.press('F');
  return { root, model, children, ui };
}
const touch = (root: string, name: string) => [{ tool: 'run_command', args: { command: `touch ${path.join(root, name)}` } }];
// Starts a subagent and waits until it has answered and rests.
async function startIdle(ui: UI, mark: string, label: string) {
  await ask(ui, `/subagent ${mark} go`);
  await settleUntil(() => frameOf(ui).includes(`◆ ${label} finished:`));
}

test('the session\'s own y/n over the work strip on an idle subagent is armed, then answered by y; the subagent is not touched', async () => {
  const { root, model, children: [a], ui } = await boot([{ mark: 'IDLE-OWN', turns: [[{ text: 'first' }]] }]);
  await startIdle(ui, 'IDLE-OWN', 'idle-own-go');
  await openStrip(ui); // the strip lists the idle subagent's row
  model.script([{ hold: true }, ...touch(root, 'own.txt')], [{ text: 'parent done' }]);
  await closeStrip(ui);
  await ask(ui, 'hello');
  await settleUntil(() => model.held);
  // The own y/n lands while the strip is open on the subagent's row.
  await openStrip(ui);
  model.release();
  await settleUntil(() => frameOf(ui).includes(OWN));
  // A key already on its way when the y/n appeared does not answer it.
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(path.join(root, 'own.txt'))).toBe(false);
  expect(frameOf(ui)).toContain(OWN);
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(path.join(root, 'own.txt')));
  await settleUntil(() => frameOf(ui).includes('parent done'));
  // The y went to the own y/n only: the idle subagent is still the strip's row — a
  // sleeping one, folded and counted beside the tab — and was sent nothing.
  expect(stripUp(ui)).toBe(true);
  expect(stripRows(ui).some((r) => r.includes('idle-own-go'))).toBe(false);
  await ui.press('a');
  await settleUntil(() => stripRows(ui).some((r) => r.includes('idle-own-go')));
  // The strip's own lines: the chat says `◆ idle-own-go finished:` above it, whose label
  // alone holds the word `idle` — the row must say the state after the label.
  const ownRow = stripRows(ui).find((r) => r.includes('idle-own-go')) ?? '';
  expect(ownRow).toMatch(/idle-own-go\s+sleeping\b/);
  expect(a!.requests).toHaveLength(1);
  ui.app.unmount();
});

test('the settings-file y/n answers by y with an idle subagent listed; the subagent stays idle', async () => {
  fs.mkdirSync(hostStateDir(), { recursive: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  fs.writeFileSync(localConfig(), '{}');
  loadConfig();
  guardConfigFiles();
  const { model, children: [a], ui } = await boot([{ mark: 'IDLE-CFG', turns: [[{ text: 'first' }]] }]);
  await startIdle(ui, 'IDLE-CFG', 'idle-cfg-go');
  const edit = `printf '%s' '{"shell":{"autoRun":true}}' > '${localConfig()}'`;
  model.script([{ tool: 'run_command', args: { command: edit } }], [{ text: 'Configured.' }]);
  await ask(ui, 'turn on auto run');
  await settleUntil(() => frameOf(ui).includes('Confirm write'));
  await ui.press('y');
  await settleUntil(() => frameOf(ui).includes('changed outside flow-assist'));
  await ui.press('y');
  await settleUntil(() => frameOf(ui).includes('Configured.'));
  expect(frameOf(ui)).toContain('Applied config.local.json');
  // The sleeping row is the strip's, folded until `a` shows every row.
  expect(await stripRow(ui, 'idle-cfg-go')).toBe('');
  await openStrip(ui);
  await ui.press('a');
  await settleUntil(() => stripRows(ui).some((r) => r.includes('idle-cfg-go')));
  expect(stripRows(ui).find((r) => r.includes('idle-cfg-go')) ?? '').toMatch(/idle-cfg-go\s+sleeping\b/);
  await closeStrip(ui);
  expect(a!.requests).toHaveLength(1);
  ui.app.unmount();
});

test('the session\'s own question over the work strip on an idle subagent is armed; x and y do not stop the node, Esc dismisses it', async () => {
  const { model, children: [a], ui } = await boot([{ mark: 'IDLE-QST', turns: [[{ text: 'first' }]] }]);
  await startIdle(ui, 'IDLE-QST', 'idle-qst-go');
  model.script([{ hold: true }, { tool: 'ask_user', args: { questions: [{ question: 'Which branch?', options: [{ label: 'master' }, { label: 'develop' }] }] } }], [{ text: 'Using it.' }]);
  await ask(ui, 'which?');
  await settleUntil(() => model.held);
  await openStrip(ui);
  model.release();
  await settleUntil(() => askUp(frameOf(ui)));
  await ui.press('x');
  await ui.press('y');
  await settle(4);
  // Swallowed by the arming: the question is still up and its field took no letter.
  expect(askUp(frameOf(ui))).toBe(true);
  expect(frameOf(ui)).toContain('Which branch?');
  expect(frameOf(ui)).not.toContain('❯ xy');
  pause();
  await ui.press('escape');
  await settleUntil(() => !askUp(frameOf(ui)));
  // The strip was never closed: it is back, its row still idle — folded asleep until `a`
  // shows every row.
  expect(stripUp(ui)).toBe(true);
  expect(stripRows(ui).some((r) => r.includes('idle-qst-go'))).toBe(false);
  await ui.press('a');
  await settleUntil(() => stripRows(ui).some((r) => r.includes('idle-qst-go')));
  const qstRow = stripRows(ui).find((r) => r.includes('idle-qst-go')) ?? '';
  expect(qstRow).toMatch(/idle-qst-go\s+sleeping\b/);
  expect(a!.requests).toHaveLength(1);
  ui.app.unmount();
});

test('a y/n of a later turn is offered like a first turn\'s: labelled, armed by the pause, answered by y alone, and the row says answered', async () => {
  const { root, children: [a], ui } = await boot((r) => [{ mark: 'LATER-ONE', turns: [[{ text: 'first' }], touch(r, 'later.txt'), [{ text: 'second' }]] }]);
  await startIdle(ui, 'LATER-ONE', 'later-one-go');
  await ask(ui, '/subagent tell later-one-go write it');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  expect(frameOf(ui)).toContain('⚠ later-one-go · Confirm write: run_command');
  // The first key after the block appeared does not answer; the pause arms it.
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(path.join(root, 'later.txt'))).toBe(false);
  expect(frameOf(ui)).toContain('waits for a y/n — clear the line to answer'); // it was typed
  await ui.press('backspace');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(path.join(root, 'later.txt')));
  // The told turn's answer is unread: the strip's row says answered, folded until `a`
  // shows every row. The hint's `●` counts OTHER sessions, and this session is on screen
  // — it never counts itself.
  await openStrip(ui);
  await settleUntil(() => stripText(ui).includes('Subagents (0 +1)'));
  await ui.press('a');
  await settleUntil(() => stripRows(ui).some((r) => r.includes('later-one-go') && r.includes('answered')));
  await closeStrip(ui);
  expect(a!.requests).toHaveLength(3);
  ui.app.unmount();
});

test('an n declines a later turn\'s write', async () => {
  const { root, children: [a], ui } = await boot((r) => [{ mark: 'LATER-NO', turns: [[{ text: 'first' }], touch(r, 'no.txt'), [{ text: 'second' }]] }]);
  await startIdle(ui, 'LATER-NO', 'later-no-go');
  await ask(ui, '/subagent tell later-no-go write it');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ui.press('n');
  // As above: the row says answered once the declined turn has ended — the strip's,
  // folded until `a`.
  await openStrip(ui);
  await settleUntil(() => stripText(ui).includes('Subagents (0 +1)'));
  await ui.press('a');
  await settleUntil(() => stripRows(ui).some((r) => r.includes('later-no-go') && r.includes('answered')));
  await closeStrip(ui);
  expect(fs.existsSync(path.join(root, 'no.txt'))).toBe(false);
  ui.app.unmount();
});

test('a tell to a stopped node reaches it: the stop paused it, and the message wakes it', async () => {
  const { children: [a], ui } = await boot([{ mark: 'ROWS-ONE', turns: [[{ text: 'first' }], [{ text: 'told back' }]] }]);
  await startIdle(ui, 'ROWS-ONE', 'rows-one-go');
  // The strip's own stop, after its question.
  await ui.press('down');
  await settleUntil(() => stripUp(ui));
  await ui.backend.press({ name: 'd', ctrl: true });
  await ui.press('y');
  // The stop pauses the subagent where it stands: its row stays the strip's — asleep,
  // folded and counted beside the tab — and `a` shows it.
  await settle(6);
  await settleUntil(() => stripText(ui).includes('Subagents (0 +1)'));
  expect(stripRows(ui).some((r) => r.includes('rows-one-go'))).toBe(false);
  await ui.press('a');
  await settleUntil(() => stripRows(ui).some((r) => r.includes('rows-one-go')));
  expect(stripRows(ui).find((r) => r.includes('rows-one-go')) ?? '').toMatch(/rows-one-go\s+sleeping\b/);
  // It is asleep, not ended: a tell reaches it and wakes it.
  await ui.press('escape');
  await settleUntil(() => !stripUp(ui));
  await ask(ui, '/subagent tell rows-one-go anyone?');
  // Nothing refuses it: the sleeping node wakes on the message, and its answer rides up
  // as a row of the session.
  expect(frameOf(ui)).not.toContain('has ended');
  await settleUntil(() => a!.requests.length === 2);
  await settleUntil(() => frameOf(ui).includes('rows-one-go finished: told back'));
  expect(frameOf(ui)).toContain('rows-one-go finished: told back');
  ui.app.unmount();
});

test('the watch on an idle node is read-only: typing goes nowhere, nothing is sent, Esc steps back to the field', async () => {
  const { model, children: [a], ui } = await boot([{ mark: 'WATCH-ONE', turns: [[{ text: 'first words' }]] }]);
  await startIdle(ui, 'WATCH-ONE', 'watch-one-go');
  const before = model.requests.length;
  await ui.press('down');
  await settleUntil(() => stripUp(ui));
  // The resting child is folded: `a` shows its row, which ⏎ then watches.
  await ui.press('a');
  await settleUntil(() => stripRows(ui).some((r) => r.includes('watch-one-go')));
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('Flow Assist (scripted) · watch-one-go'));
  await ui.type('hello there');
  await ui.press('return');
  await settle(6);
  expect(frameOf(ui)).not.toContain('hello there');
  expect(model.requests).toHaveLength(before);
  expect(a!.requests).toHaveLength(1);
  await ui.press('escape');
  await settle(4);
  // Back in the conversation: the field is empty and has the keys, and the badge still
  // counts the child behind the strip's door.
  expect(frameOf(ui)).toContain('↑↓ history');
  expect(frameOf(ui)).toMatch(/↓ 1/);
  expect(frameOf(ui)).not.toContain('hello there');
  ui.app.unmount();
});

test('a /subagent tell typed while another subagent\'s y/n waits is a command line: it is sent, the y/n still waits, y after the pause answers', async () => {
  const { root, children: [a, b], ui } = await boot((r) => [
    { mark: 'TELL-A', turns: [[{ text: 'first' }], [{ text: 'told' }]] },
    { mark: 'TELL-B', turns: [touch(r, 'b.txt'), [{ text: 'b done' }]] },
  ]);
  await startIdle(ui, 'TELL-A', 'tell-a-go');
  await ask(ui, '/subagent TELL-B go');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  // The line has a y and an n in it; none of them answers.
  await ui.type('/subagent tell tell-a-go anything new, you?');
  await settleUntil(() => frameOf(ui).includes('waits for a y/n'));
  await ui.press('return');
  await settleUntil(() => a!.requests.length === 2);
  expect(fs.existsSync(path.join(root, 'b.txt'))).toBe(false);
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  pause();
  await ui.press('y');
  await settleUntil(() => fs.existsSync(path.join(root, 'b.txt')));
  expect(b!.requests.length).toBeGreaterThanOrEqual(1);
  ui.app.unmount();
});
