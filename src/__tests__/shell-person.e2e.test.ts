// The background shells in the real app: `!cmd &`, the work strip and `/status` that list
// them, the pager their output opens in, the kill key, the footer's count, and the question
// when a session with shells running is left.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hostStateDir } from '../config/load.ts';
import { lockPath } from '../assistant/sessions.ts';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import { stripRows } from './helpers/work-panel';
import { isSessionFile } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The gate runs several shards at once on one machine, which is slow enough that a
// five-second wait on a drawn frame can expire before the frame arrives; the budget
// is wall-clock patience only — the condition is what is waited for.
const settleUntil = async (cond: () => boolean, ms = 20_000) => settleUntilShared(cond, { ms });
type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
const rowsOf = (ui: UI) => frameOf(ui).split('\n');
const rowWith = (ui: UI, text: string) => rowsOf(ui).find((r) => r.includes(text)) ?? '';
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
// A job's start is the toast: no row stands under the field. Its state is read in the work
// strip (what it runs, whose it is) and in `/status` (the time, the line count).
const started = (ui: UI, id: string) => settleUntil(() => frameOf(ui).includes(`${id} started in the background`));
const stripUp = (ui: UI) => frameOf(ui).includes('Flow Assist · Work');

// The app is unmounted, not exited, so the jobs it still holds are ended here: the host's state
// file lists the groups this process started.
afterEach(() => {
  try {
    const entries = JSON.parse(fs.readFileSync(path.join(hostStateDir(), 'shell-jobs.json'), 'utf8')) as { jobs?: { owner: number; pgid: number }[] };
    for (const e of entries.jobs ?? []) if (e.owner === process.pid) { try { process.kill(-e.pgid, 'SIGKILL'); } catch { /* gone */ } }
  } catch { /* no state file */ }
});

// Docked on the right: a chat with the whole terminal covers the line a toast draws
// on, and these tests read a job's start and end on it. The size keeps both sides what
// the rows were written against: the region the `/agents` and picker rows are read
// from, and the chat box — whose rows are cut inside a word at exactly this width.
const DOCK = { plugins: { assistant: { mode: 'panel', panel: { side: 'right', size: 49 } } } };
async function boot(extraShell: Record<string, unknown> = {}, opts: { brainClient?: (local: import('../server/protocol').BrainClient) => import('../server/protocol').BrainClient } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-person-sh-')));
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-person-sh-s-'));
  const model = new ScriptedModel();
  model.script([{ text: 'A answer.' }], [{ text: 'B answer.' }]);
  const key = model.when((req) => firstUser(req).includes('ROWKEY'));
  key.script([{ text: 'ready' }]);
  const ui = await bootApp(model, 236, 34, undefined, { sessions: { dir: sessions }, shell: { roots: [root], ...extraShell }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false }, ...DOCK }, { toastMs: 10_000, ...(opts.brainClient ? { brainClient: opts.brainClient } : {}) });
  await ui.press('F');
  return { ui, root, model, sessions };
}

test('`!cmd &` runs in the background: no block, the field is free, the count appears and the strip lists the job', async () => {
  const { ui } = await boot();
  await ui.type('!');
  await ui.type('echo up; sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  // The badge says the door and the count; this width cuts the row inside the word.
  expect(frameOf(ui)).toMatch(/↓ 1 in backg/);
  // Not a waited-for command: no spinner, no console block, and the shell mode is left.
  expect(frameOf(ui)).not.toContain('✓');
  // The strip is where its row is now: the job, what it does and whose it is.
  await ui.press('down');
  await settleUntil(() => stripUp(ui));
  expect(frameOf(ui)).toContain('sh-1 · echo up; sleep 60');
  expect(frameOf(ui)).toContain('running — this chat');
  await ui.press('escape');
  await settleUntil(() => !stripUp(ui));
  // `/status` reads the same job with its time and line count, and the count follows.
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Agents') && rowWith(ui, '○ sh-1 ·').includes('1 line'));
  expect(rowWith(ui, '○ sh-1 ·')).toMatch(/○ sh-1 · echo up; sleep 60/);
  await ui.press('escape');
  await settleUntil(() => !frameOf(ui).includes('Flow Assist · Agents'));
  await ui.type('hello');
  expect(rowsOf(ui).some((r) => r.includes('❯ hello'))).toBe(true);
  ui.app.unmount();
});

test('&&, an escaped & and a quoted & stay a plain !command: it is waited for and leaves no job', async () => {
  const { ui } = await boot();
  await ui.type('!');
  await ui.type('echo a && echo b');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('✓'));
  await ui.type('!');
  await ui.type('echo "x &"');
  await ui.press('return');
  await settleUntil(() => (frameOf(ui).match(/✓/g) ?? []).length >= 2);
  expect(frameOf(ui)).not.toContain('sh-1 ·');
  expect(frameOf(ui)).not.toContain('in backgro');
  ui.app.unmount();
});

test('↓ opens the strip on Shells and ⏎ opens the row\'s output in the pager as a growing console block, Esc closes it', async () => {
  const { ui } = await boot();
  await ui.type('!');
  await ui.type('echo first; sleep 0.6; echo second; sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  await ui.press('down');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('│ first'));
  expect(frameOf(ui)).toContain('│ first');
  expect(frameOf(ui)).toContain('echo first; sleep 0.6; echo second; sleep 60');
  // It grows while the pager stays open.
  await settleUntil(() => frameOf(ui).includes('│ second'));
  expect(frameOf(ui)).toContain('│ second');
  await ui.press('escape');
  expect(frameOf(ui)).not.toContain('│ first');
  ui.app.unmount();
});

test('^d on the strip\'s row asks, y kills it (the end is a toast), n and Esc keep it', async () => {
  const { ui } = await boot();
  await ui.type('!');
  await ui.type('sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  await ui.press('down');
  await settleUntil(() => stripUp(ui));
  // The strip opens on the Shells tab: the job's row, its kill the panel's own chord.
  await ui.backend.press({ name: 'd', ctrl: true });
  expect(frameOf(ui)).toContain('kill sh-1? y yes · n no');
  await ui.press('n');
  expect(frameOf(ui)).not.toContain('kill sh-1?');
  expect(frameOf(ui)).toContain('sh-1 · sleep 60');
  // The chord that asked drops the question again, and the job is alive.
  await ui.backend.press({ name: 'd', ctrl: true });
  await ui.backend.press({ name: 'd', ctrl: true });
  await settleUntil(() => !frameOf(ui).includes('kill sh-1?'));
  expect(frameOf(ui)).not.toContain('kill sh-1?');
  expect(frameOf(ui)).toContain('sh-1 · sleep 60');
  await ui.backend.press({ name: 'd', ctrl: true });
  await ui.press('y');
  await settleUntil(() => frameOf(ui).includes('sh-1 killed (person) after'));
  expect(frameOf(ui)).toContain('sh-1 killed (person) after');
  // The strip stays up and keeps the row with the words it ended in.
  expect(stripUp(ui)).toBe(true);
  expect(frameOf(ui)).toContain('sh-1 · sleep 60');
  await ui.press('escape');
  await settleUntil(() => !stripUp(ui));
  expect(frameOf(ui)).not.toContain('in backgro');
  ui.app.unmount();
});

test('a job that ends on its own tells the person, and the strip keeps its row with its end', async () => {
  const { ui } = await boot();
  await ui.type('!');
  await ui.type('echo bye; sleep 0.3; exit 5 &');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('sh-1 exited 5 after'));
  expect(frameOf(ui)).toContain('sh-1 exited 5 after');
  // The strip lists the ended job with the words it ended in; its output is a keypress away.
  await ui.press('down');
  await settleUntil(() => stripUp(ui));
  expect(frameOf(ui)).toContain('sh-1 · echo bye; sleep 0.3; exit 5');
  expect(frameOf(ui)).toContain('exited 5 — this chat');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('│ bye'));
  expect(frameOf(ui)).toContain('│ bye');
  // The pager closes on its key; the chat holds the job's end as one line, its output folded.
  await ui.press('escape');
  await settleUntil(() => !frameOf(ui).includes('PgUp/PgDn or the wheel scroll'));
  expect(frameOf(ui)).toContain('exited 5 after <1s · 1 line');
  expect(frameOf(ui)).not.toContain('│ bye');
  ui.app.unmount();
});

test('/status lists the shell and kills it with x then y', async () => {
  const { ui } = await boot();
  await ui.type('!');
  await ui.type('sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Agents'));
  expect(rowWith(ui, '○ sh-1 · sleep 60')).toContain('running <1m · 0 lines');
  await ui.press('x');
  expect(frameOf(ui)).toContain('kill sh-1? y yes · n no');
  await ui.press('y');
  await settleUntil(() => frameOf(ui).includes('sh-1 killed (person)'));
  expect(frameOf(ui)).toContain('sh-1 killed (person)');
  ui.app.unmount();
});

test('!cmd & at the limit shows the running jobs and starts nothing', async () => {
  const { ui } = await boot({ maxBackground: 1 });
  await ui.type('!');
  await ui.type('sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  await ui.type('!');
  await ui.type('sleep 61 &');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('shell.maxBackground'));
  expect(frameOf(ui)).toContain('shell.maxBackground');
  expect(frameOf(ui)).toContain('sh-1 · sleep 60');
  expect(frameOf(ui)).not.toContain('sh-2');
  ui.app.unmount();
});

async function pickerFrame(ui: UI): Promise<string> {
  ui.backend.press({ name: 's', ctrl: true });
  await settle(3);
  const f = frameOf(ui);
  await ui.press('escape');
  await settle(2);
  return f;
}

test('/new with a shell running asks stop / keep running: Esc stays, k leaves it running (the picker reads the session working), s kills it', async () => {
  const { ui } = await boot();
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  await ui.type('!');
  await ui.type('sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  // Esc cancels the leave: the same session, the job running.
  await ask(ui, '/new');
  await settleUntil(() => frameOf(ui).includes('Background shells are running'));
  expect(frameOf(ui)).toContain('sh-1 · sleep 60 running');
  expect(frameOf(ui)).toContain('s stop');
  expect(frameOf(ui)).toContain('k keep running');
  // The question is a strip over the chat's bottom, not a takeover of the screen: what
  // the session said stays on screen above it, so being asked never reads as an emptied
  // chat.
  expect(frameOf(ui)).toContain('A answer.');
  await ui.press('escape');
  await settle(3);
  expect(frameOf(ui)).not.toContain('Background shells are running');
  expect(frameOf(ui)).toContain('A answer.');
  // The job survived the cancel: the strip still lists it, running, in this chat.
  await ui.press('down');
  await settleUntil(() => stripUp(ui));
  const work = stripRows(ui).join('\n');
  expect(work).toContain('sh-1 · sleep 60');
  expect(work).toContain('running — this chat');
  await ui.press('escape');
  await settleUntil(() => !stripUp(ui));
  // Keep running: a new session; the first stays headless, working in the picker.
  await ask(ui, '/new');
  await settleUntil(() => frameOf(ui).includes('Background shells are running'));
  await ui.press('k');
  await settleUntil(() => !frameOf(ui).includes('A answer.'));
  expect(frameOf(ui)).not.toContain('A answer.');
  expect(frameOf(ui)).toContain('1 in backgro');
  const list = await pickerFrame(ui);
  const rowA = list.split('\n').find((r) => r.includes('session A question')) ?? '';
  expect(rowA).toContain('working');
  // Back in A, leave again and stop: the job is killed and A is put away as usual.
  ui.backend.press({ name: 's', ctrl: true });
  await settle(3);
  const rows = frameOf(ui).split('\n').filter((r) => / msgs? │/.test(r));
  const at = rows.findIndex((r) => r.includes('session A question'));
  for (let i = 0; i < at; i++) { await ui.press('down'); await settle(1); }
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  await ask(ui, '/new');
  await settleUntil(() => frameOf(ui).includes('Background shells are running'));
  await ui.press('s');
  await settleUntil(() => !frameOf(ui).includes('A answer.'));
  await settleUntil(() => !frameOf(ui).includes('in backgro'));
  expect(frameOf(ui)).not.toContain('in backgro');
  expect(frameOf(ui)).toContain('sh-1 killed (person) after');
  ui.app.unmount();
});

test('switching to another session from the picker asks the same question; Esc stays, k switches and leaves the shell running', async () => {
  const { ui } = await boot();
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  await ask(ui, '/new');
  await settle(4);
  await ask(ui, 'session B question');
  await settleUntil(() => frameOf(ui).includes('B answer.'));
  await ui.type('!');
  await ui.type('sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  const pickA = async () => {
    ui.backend.press({ name: 's', ctrl: true });
    await settle(3);
    const rows = frameOf(ui).split('\n').filter((r) => / msgs? │/.test(r));
    const at = rows.findIndex((r) => r.includes('session A question'));
    for (let i = 0; i < at; i++) { await ui.press('down'); await settle(1); }
    await ui.press('return');
    await settle(3);
  };
  await pickA();
  await settleUntil(() => frameOf(ui).includes('Background shells are running'));
  expect(frameOf(ui)).toContain('sh-1 · sleep 60 running');
  await ui.press('escape');
  await settle(3);
  expect(frameOf(ui)).toContain('B answer.');
  await pickA();
  await settleUntil(() => frameOf(ui).includes('Background shells are running'));
  await ui.press('k');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  expect(frameOf(ui)).toContain('A answer.');
  expect(frameOf(ui)).toContain('in backgro');
  ui.app.unmount();
}, 20_000);

test('x on an ended shell asks nothing: there is nothing to kill', async () => {
  const { ui } = await boot();
  await ui.type('!');
  await ui.type('echo hi &');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('sh-1 exited 0 after'));
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Agents') && frameOf(ui).includes('exited 0'));
  await ui.press('x');
  await settleUntil(() => frameOf(ui).includes('nothing to stop'));
  expect(frameOf(ui)).toContain('nothing to stop');
  expect(frameOf(ui)).not.toContain('kill sh-1?');
  ui.app.unmount();
});

test('the pager shows the whole output of a long job: all 400 lines are reachable by paging', async () => {
  const { ui } = await boot();
  await ui.type('!');
  await ui.type('seq -f "row%g" 1 400; sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  // `/status` is where the line count is read now: the strip's row is the door to the
  // output, not the place its state and count are read.
  await ask(ui, '/status');
  await settleUntil(() => rowWith(ui, '○ sh-1 ·').includes('400 lines'));
  expect(rowWith(ui, '○ sh-1 ·')).toContain('400 lines');
  await ui.press('escape');
  await settleUntil(() => !frameOf(ui).includes('Flow Assist · Agents'));
  await ui.press('down');
  await settleUntil(() => stripUp(ui));
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('│ row1'));
  expect(frameOf(ui)).not.toContain('lines cut');
  let seen = false;
  for (let i = 0; i < 80 && !seen; i++) { await ui.press('pagedown'); await settle(1); seen = /│ row400\b/.test(frameOf(ui)); }
  expect(seen).toBe(true);
  expect(frameOf(ui)).not.toContain('lines cut');
  ui.app.unmount();
}, 30_000);

test('`!cmd &` while a turn runs starts the job and leaves the turn alone', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-person-sh-')));
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'slow answer.' }]);
  const ui = await bootApp(model, 236, 34, undefined, { shell: { roots: [root] }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false }, ...DOCK }, { toastMs: 10_000 });
  await ui.press('F');
  await ask(ui, 'a slow question');
  await settleUntil(() => model.held);
  await ui.type('!');
  await ui.type('sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  expect(frameOf(ui)).not.toContain('still running');
  model.release();
  await settleUntil(() => frameOf(ui).includes('slow answer.'));
  expect(frameOf(ui)).toContain('slow answer.');
  expect(frameOf(ui)).toMatch(/↓ 1 in backg/);
  ui.app.unmount();
}, 20_000);

test('/resume n with a shell running asks the same question, and k switches', async () => {
  const { ui } = await boot();
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  await ask(ui, '/new');
  await settle(4);
  await ask(ui, 'session B question');
  await settleUntil(() => frameOf(ui).includes('B answer.'));
  await ui.type('!');
  await ui.type('sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  await ask(ui, '/resume 2');
  await settleUntil(() => frameOf(ui).includes('Background shells are running'));
  expect(frameOf(ui)).toContain('sh-1 · sleep 60 running');
  await ui.press('k');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  expect(frameOf(ui)).toContain('A answer.');
  ui.app.unmount();
}, 20_000);

test('the leave panel survives its jobs ending while it is open: k and s still leave', async () => {
  const { ui } = await boot();
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  await ui.type('!');
  await ui.type('sleep 1 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  await ask(ui, '/new');
  await settleUntil(() => frameOf(ui).includes('Background shells are running'));
  await settleUntil(() => frameOf(ui).includes('sh-1 exited 0 after'), 4000);
  expect(frameOf(ui)).toContain('Background shells are running');
  await ui.press('s');
  await settleUntil(() => !frameOf(ui).includes('A answer.'));
  expect(frameOf(ui)).not.toContain('Background shells are running');
  expect(frameOf(ui)).not.toContain('A answer.');
  ui.app.unmount();
}, 20_000);

test('a switch refused after the question (the session is open in another process) brings the picker back with its notice', async () => {
  const { ui, sessions } = await boot();
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  await ask(ui, '/new');
  await settle(4);
  await ask(ui, 'session B question');
  await settleUntil(() => frameOf(ui).includes('B answer.'));
  await ui.type('!');
  await ui.type('sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  ui.backend.press({ name: 's', ctrl: true });
  await settle(3);
  const rows = frameOf(ui).split('\n').filter((r) => / msgs? │/.test(r));
  const at = rows.findIndex((r) => r.includes('session A question'));
  for (let i = 0; i < at; i++) { await ui.press('down'); await settle(1); }
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('Background shells are running'));
  // Meanwhile another process takes session A.
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const aFile = walk(sessions).find((f) => { if (!isSessionFile(f)) return false; const t = fs.readFileSync(f, 'utf8'); return t.includes('session A question') && !t.includes('session B question'); })!;
  fs.writeFileSync(lockPath(path.dirname(aFile), path.basename(aFile, '.json')), JSON.stringify({ pid: process.ppid, host: os.hostname(), token: 'another-process', at: new Date().toISOString() }));
  await ui.press('k');
  await settleUntil(() => frameOf(ui).includes('is open in another flow-assist process'));
  expect(frameOf(ui)).toContain('is open in another flow-assist process');
  expect(frameOf(ui)).toContain('Sessions');
  ui.app.unmount();
}, 20_000);

test('/resume n refused after the question leaves the chat as it was: no picker opens', async () => {
  const { ui, sessions } = await boot();
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  await ask(ui, '/new');
  await settle(4);
  await ask(ui, 'session B question');
  await settleUntil(() => frameOf(ui).includes('B answer.'));
  await ui.type('!');
  await ui.type('sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  await ask(ui, '/resume 2');
  await settleUntil(() => frameOf(ui).includes('Background shells are running'));
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const aFile = walk(sessions).find((f) => { if (!isSessionFile(f)) return false; const t = fs.readFileSync(f, 'utf8'); return t.includes('session A question') && !t.includes('session B question'); })!;
  fs.writeFileSync(lockPath(path.dirname(aFile), path.basename(aFile, '.json')), JSON.stringify({ pid: process.ppid, host: os.hostname(), token: 'another-process', at: new Date().toISOString() }));
  await ui.press('k');
  await settleUntil(() => frameOf(ui).includes('is open in another flow-assist process'));
  expect(frameOf(ui)).toContain('is open in another flow-assist process');
  expect(frameOf(ui)).toContain('B answer.');
  expect(frameOf(ui)).not.toContain('Sessions ·');
  ui.app.unmount();
}, 20_000);

test('/status keeps the shells that ended: one the person killed and one already opened stay listed, and ⏎ opens their output in the pager', async () => {
  const { ui } = await boot();
  await ui.type('!');
  await ui.type('echo killed-out; sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  await ui.type('!');
  await ui.type('echo opened-out &');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('sh-2 exited 0 after'));
  // The person kills sh-1 in the panel (never unread), and opens sh-2 once (read).
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Agents') && rowWith(ui, '○ sh-2 · echo opened-out').includes('exited 0'));
  await ui.press('x');
  expect(frameOf(ui)).toContain('kill sh-1? y yes · n no');
  await ui.press('y');
  await settleUntil(() => rowWith(ui, '○ sh-1 · echo killed-out').includes('killed'));
  expect(rowWith(ui, '○ sh-1 · echo killed-out')).toContain('killed');
  const openedAt = rowWith(ui, '○ sh-2 · echo opened-out');
  const openedY = rowsOf(ui).indexOf(openedAt);
  // On the row's own text — a click outside the panel's pane would move the keyboard
  // to the side it landed in, and ⏎ would never reach the panel.
  const openedX = Array.from(openedAt.slice(0, openedAt.indexOf('echo opened-out'))).length + 2;
  ui.backend.mouse('down', openedX, openedY);
  ui.backend.mouse('up', openedX, openedY);
  await settle(6);
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('│ opened-out'));
  expect(frameOf(ui)).toContain('│ opened-out');
  await ui.press('escape');
  // Both ended shells stay listed, each with the words it ended in.
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Agents'));
  expect(rowWith(ui, '○ sh-1 · echo killed-out')).toContain('killed');
  expect(rowWith(ui, '○ sh-2 · echo opened-out')).toContain('exited 0');
  // The ended shells follow the live rows; sh-1 is among them, and ⏎ opens its output.
  await ui.press('down', 'down');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('│ killed-out'));
  expect(frameOf(ui)).toContain('│ killed-out');
  ui.app.unmount();
}, 30_000);

test('leaving a session whose only running shell belongs to a subagent asks, and listing it names the shell', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-person-sh-')));
  const model = new ScriptedModel();
  const child = model.when((req) => /SUBSH/.test(String(req.messages.findLast((m: { role: string }) => m.role === 'user')?.content ?? '')));
  child.script([{ tool: 'run_command', args: { command: 'sleep 60', background: true } }], [{ text: 'sub done' }]);
  model.script([{ text: 'A answer.' }]);
  const ui = await bootApp(model, 236, 34, undefined, { shell: { roots: [root] }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false } }, { toastMs: 10_000 });
  await ui.press('F');
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  await ask(ui, '/subagent SUBSH go');
  await settleUntil(() => frameOf(ui).includes('Confirm write: run_command'));
  await wait(800);
  await ui.press('y');
  // The child's background shell is kept as the session's when its tool's own settle
  // ends — and that is when the child can finish its turn, so its answer is the drawn
  // proof the job is there to be left behind (its start toast belongs to the child's view).
  await settleUntil(() => frameOf(ui).includes('subsh-go finished'));
  await ask(ui, '/new');
  await settleUntil(() => frameOf(ui).includes('Background shells are running'));
  expect(frameOf(ui)).toContain('sh-1 · sleep 60 running');
  await ui.press('escape');
  ui.app.unmount();
}, 30_000);

test("the picker's delete refusal of a session kept open for a running shell says what it waits for", async () => {
  const { ui } = await boot();
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  await ui.type('!');
  await ui.type('sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  await ask(ui, '/new');
  await settleUntil(() => frameOf(ui).includes('Background shells are running'));
  await ui.press('k');
  await settleUntil(() => !frameOf(ui).includes('A answer.'));
  ui.backend.press({ name: 's', ctrl: true });
  await settle(3);
  const rows = frameOf(ui).split('\n').filter((r) => / msgs? │/.test(r));
  const at = rows.findIndex((r) => r.includes('session A question'));
  for (let i = 0; i < at; i++) { await ui.press('down'); await settle(1); }
  ui.backend.press({ name: 'x', ctrl: true });
  await settleUntil(() => frameOf(ui).includes('cannot be deleted'));
  // The refusal is the ruled sentence: the session's WORK is what has to end — its turn
  // and its background shells — never a resting child of it (a sleeper parks).
  expect(frameOf(ui).replace(/[│\s]+/g, ' ')).toContain('until its work has ended');
  ui.app.unmount();
}, 30_000);

test('the end of a shell the model started while its turn runs is read at its next step: one `◆` row above the answer, no turn after', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-person-sh-')));
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'sleep 3; echo built', background: true } }],
    [{ tool: 'datetime', args: {} }, { hold: true }],
    [{ text: 'Built, I read it.' }],
    [{ text: 'should not be asked' }],
  );
  const ui = await bootApp(model, 236, 34, undefined, { shell: { roots: [root] }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all' }, ...DOCK }, { toastMs: 10_000 });
  await ui.press('F');
  await ask(ui, 'build it');
  await settleUntil(() => frameOf(ui).includes('Confirm write: run_command'));
  await ui.press('y');
  await settleUntil(() => model.held, 10_000);
  await settleUntil(() => frameOf(ui).includes('sh-1 exited 0'), 10_000);
  model.release();
  await settleUntil(() => frameOf(ui).includes('Built, I read it.'), 10_000);
  await wait(800);
  await settle(3);
  expect(model.requests).toHaveLength(3);
  const rows = rowsOf(ui);
  const end = rows.findIndex((r) => r.includes('◆ sh-1 · sleep 3; echo built — exited 0'));
  expect(end).toBeGreaterThanOrEqual(0);
  expect(rows.filter((r) => r.includes('◆ sh-1 ·'))).toHaveLength(1);
  expect(rows.findIndex((r) => r.includes('Built, I read it.'))).toBeGreaterThan(end);
  expect(frameOf(ui)).not.toContain('should not be asked');
  ui.app.unmount();
}, 30_000);

test('a cold jobs cache does not let a session with running shells leave unasked', async () => {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  let reads = 0;
  const gated = (local: import('../server/protocol').BrainClient): import('../server/protocol').BrainClient => new Proxy(local, {
    get(target, prop) {
      if (prop === 'jobs') return async (id: string) => { reads += 1; await gate; return target.jobs(id); };
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const { ui } = await boot({}, { brainClient: gated });
  await ask(ui, 'session A question');
  await settleUntil(() => frameOf(ui).includes('A answer.'));
  await ui.type('!');
  await ui.type('sleep 60 &');
  await ui.press('return');
  await started(ui, 'sh-1');
  // Every jobs read is still behind the gate: the cache the leave used to decide from is
  // cold. `/new` must wait for the answer, not read "no shells" and leave.
  await ask(ui, '/new');
  await settle(20);
  expect(reads).toBeGreaterThan(0);
  expect(frameOf(ui)).not.toContain('Background shells are running');
  expect(frameOf(ui)).toContain('A answer.');
  open();
  await settleUntil(() => frameOf(ui).includes('Background shells are running'));
  expect(frameOf(ui)).toContain('sh-1 · sleep 60 running');
  // Keeping them leaves; the session's shells stay.
  await ui.press('k');
  await settleUntil(() => !frameOf(ui).includes('A answer.'));
  ui.app.unmount();
});
