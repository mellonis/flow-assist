// Watching a child (ask-children-spec.md (watching a child)): ⏎ on the work strip's row for a
// subagent shows its conversation where the list is, the session's own values stay the
// session's, and Esc steps back to the field. The real app on the scripted model; a child is
// held with `{ hold: true as const }` until the test lets it go.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askClock } from '../assistant/child-ask-guard.ts';
import { acceptedConfigPath, guardConfigFiles, hostStateDir, loadConfig, resetSessionConfig, unguardConfigFiles } from '../config/load.ts';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil, type Turn } from './helpers/scripted';
import { createFrameMeter, type FrameMeter } from '../runtime/frame-stats.ts';
import { askUp } from './helpers/ask-block';
import { stripText, stripUp } from './helpers/work-panel';
import { isSessionFile } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const realNow = askClock.now;
const clock = { t: 10_000 };
afterEach(() => { globalThis.fetch = realFetch; askClock.now = realNow; });

type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
const rowsOf = (ui: UI) => frameOf(ui).split('\n');
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A person-started subagent says it in the chat: no row stands under the field any more, and
// the work strip is the one door into its watch.
const started = (ui: UI, label: string) => settleUntil(() => frameOf(ui).includes(`subagent «${label}» started`));
// The breadcrumb is in the frame's title only while a child is watched.
const watching = (ui: UI) => frameOf(ui).includes('╭─ ƒ Flow Assist (scripted) · ');
const PAGE_UP = { name: 'pageup' };

// A guest that keeps the runtime's host, to read what the chat publishes to plugins.
const host: { current: any } = { current: null };
const boards = (make: any) => [make('boards', {
  name: 'boards',
  keycaps: () => ['c card'],
  components: {
    keys: (api: any) => function Keys() { host.current = api.host; return null; },
    view: (api: any) => function View() { return api.ui.h(api.ui.Text, null, 'BOARD-SURFACE'); },
  },
})];

const STEP = (mark: string): Turn[] => [[{ hold: true as const }, { text: `${mark} step`, tool: 'datetime', args: {} }], [{ hold: true as const }, { text: `${mark} settled` }]];

async function boot(marks: { mark: string; script?: Turn[] }[], opts: { cols?: number; rows?: number; mode?: 'panel' | 'full'; main?: Turn[]; root?: string; guest?: boolean; frameMeter?: FrameMeter } = {}) {
  clock.t = 10_000;
  askClock.now = () => clock.t;
  const root = opts.root ?? fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-watch-')));
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-watch-s-'));
  const model = new ScriptedModel();
  const children = marks.map(({ mark, script }) => {
    const child = model.when((req) => firstUser(req).includes(mark));
    child.script(...(script ?? STEP(mark)));
    return child;
  });
  if (opts.main) model.script(...opts.main);
  // The chat's shape here is the wide one the frames were written against (a bottom
  // panel across the width); a test that names its own mode lays the panel out itself.
  const extra = { sessions: { dir: sessions }, shell: { roots: [root] }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false }, ...(opts.mode ? {} : { plugins: { assistant: { panel: { side: 'bottom', size: 78 } } } }) };
  const ui = await bootApp(model, opts.cols ?? 140, opts.rows ?? 34, opts.guest === false ? undefined : boards as never, extra, { toastMs: 10_000, ...(opts.mode ? { chatMode: opts.mode } : {}), ...(opts.frameMeter ? { frameMeter: opts.frameMeter } : {}) });
  await ui.press('F');
  return { children, ui, model, root, sessions };
}

// One held child named after `mark`, listed by the work strip.
async function oneHeld(mark = 'WATA', opts: Parameters<typeof boot>[1] = {}, script?: Turn[]) {
  const b = await boot([{ mark, script }], opts);
  await ask(b.ui, `/subagent ${mark} do it`);
  await settleUntil(() => b.children[0]!.held);
  await started(b.ui, `${mark.toLowerCase()}-do-it`);
  return b;
}
// One held background task the model starts (a task ends after its answer; a subagent the
// person starts stays), named after `mark`, listed by the work strip.
async function oneHeldTask(mark: string, opts: Parameters<typeof boot>[1] = {}, script?: Turn[]) {
  const label = `${mark.toLowerCase()}-do-it`;
  const b = await boot([{ mark, script }], { ...opts, main: [[{ tool: 'subagent', args: { task: `${mark} do it`, label } }], [{ text: 'started' }]] });
  await ask(b.ui, 'run it');
  await settleUntil(() => b.children[0]!.held);
  return b;
}
// The strip's first row's watch: `↓` opens it, ⏎ on the row shows the child.
const watchFromStrip = async (ui: UI) => { await ui.press('down'); await settleUntil(() => stripUp(ui)); await ui.press('return'); await settle(4); };

// The saved session that has an answer (the sessions directory holds one per conversation).
function answeredSession(dir: string): { answeredAt?: string; seenAt?: string } | null {
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : isSessionFile(e.name) ? [path.join(d, e.name)] : []);
  for (const f of walk(dir)) {
    const s = JSON.parse(fs.readFileSync(f, 'utf8')) as { answeredAt?: string; seenAt?: string };
    if (s.answeredAt) return s;
  }
  return null;
}

test('⏎ on a row shows the child\'s conversation with the breadcrumb, not the session\'s; its steps appear while watched', async () => {
  const { children: [a], ui } = await oneHeld();
  expect(frameOf(ui)).toContain('/subagent WATA do it');
  await watchFromStrip(ui);
  expect(watching(ui)).toBe(true);
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · wata-do-it');
  expect(frameOf(ui)).toContain('❯ WATA do it');
  // The where note names the session's own title, and the title carries the command's
  // text — those words may stand in the NOTE's row and nowhere else. (The old truth:
  // no row carried them, so `not.toContain` held for the whole frame.) The child's
  // conversation keeps its own rows: its question stands, the session's row does not.
  const carrying = frameOf(ui).split('\n').filter((r) => r.includes('/subagent WATA do it'));
  expect(carrying).toHaveLength(1);
  expect(carrying[0]).toContain('", last ');
  expect(frameOf(ui)).toMatch(/⚙ \S.*x stop · Esc close/);
  // The field is not drawn; the strip stays drawn below the watch.
  expect(frameOf(ui)).not.toContain('↑↓ history');
  expect(frameOf(ui)).not.toContain('Enter send');
  expect(stripUp(ui)).toBe(true);
  a!.release();
  await settleUntil(() => frameOf(ui).includes('+ 1 tool'));
  // The child's work lands as its stretch's one line; opened, its step is there, read.
  expect(frameOf(ui)).toContain('▸ + 1 tool');
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  expect(frameOf(ui)).toContain('WATA step');
  a!.release();
  ui.app.unmount();
});

test('a watch begun outside the strip takes ↓ into the strip, and ↑ on its first row ends the watch with the strip', async () => {
  const { children: [a], ui } = await oneHeld();
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Agents') && frameOf(ui).includes('wata-do-it'));
  await ui.press('return');
  await settle(4);
  expect(watching(ui)).toBe(true);
  expect(stripUp(ui)).toBe(false);
  // ↓ opens the strip over the watch: the watch stays on, the strip drawn below it.
  await ui.press('down');
  await settleUntil(() => stripUp(ui));
  expect(frameOf(ui)).toContain('Flow Assist (scripted) · wata-do-it');
  // ↑ on the strip's first row ends the watch and closes the strip.
  await ui.press('up');
  await settleUntil(() => !stripUp(ui));
  expect(watching(ui)).toBe(false);
  expect(frameOf(ui)).toContain('↑↓ history');
  a!.release();
  ui.app.unmount();
});

test('Esc steps back to the session with its scroll where it was and the field\'s keys; it does not stop the child', async () => {
  const tall = Array.from({ length: 40 }, (_, i) => `Session line ${i + 1}.`).join('\n\n');
  const { children: [a], ui } = await boot([{ mark: 'WATB' }], { cols: 120, rows: 26, main: [[{ text: tall }]] });
  await ask(ui, 'say lines');
  // The answer is 40 paragraphs: the view lands on its FIRST row (the eye-landing rule),
  // so the drawn evidence is line 1 — line 40 is below the window by design.
  await settleUntil(() => frameOf(ui).includes('Session line 1.'));
  await ask(ui, '/subagent WATB do it');
  await settleUntil(() => a!.held);
  await started(ui, 'watb-do-it');
  for (let i = 0; i < 2; i++) { ui.backend.press(PAGE_UP); await settle(2); }
  const listOf = () => rowsOf(ui).filter((r) => /Session line \d+\./.test(r)).map((r) => r.match(/Session line \d+\./)![0]);
  const before = listOf();
  expect(before.length).toBeGreaterThan(0);
  expect(before).not.toContain('Session line 40.');
  await watchFromStrip(ui);
  expect(frameOf(ui)).not.toContain('Session line');
  await ui.press('escape');
  await settle(4);
  expect(watching(ui)).toBe(false);
  expect(listOf()).toEqual(before);
  // The field has the keys again; the child still runs and still stands in the strip (the
  // badge's count is what fits at this width).
  expect(frameOf(ui)).toContain('↑↓ history');
  expect(frameOf(ui)).toMatch(/↓ 1/);
  expect(a!.held).toBe(true);
  a!.release();
  ui.app.unmount();
});

test('a watch started from /status (⏎ closes the panel); a stopped node\'s row opens its watch still', async () => {
  const { children: [a, b], ui } = await boot([{ mark: 'AAA' }, { mark: 'BBB' }]);
  await ask(ui, '/subagent AAA go');
  await ask(ui, '/subagent BBB go');
  await settleUntil(() => a!.held && b!.held);
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Agents') && frameOf(ui).includes('bbb-go'));
  await ui.press('down');
  await ui.press('return');
  await settle(4);
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · bbb-go');
  expect(frameOf(ui)).not.toContain('Flow Assist · Agents');
  await ui.press('escape');
  await settle(4);
  expect(watching(ui)).toBe(false);
  // The watch came from `/status`, not the strip: Esc comes back to the field, which has
  // the keys.
  expect(frameOf(ui)).toContain('↑↓ history');
  // Let AAA answer and stop it, then ⏎ on its row.
  a!.release();
  await settleUntil(() => a!.held);
  a!.release();
  await settleUntil(() => frameOf(ui).includes('◆ aaa-go finished:'));
  // A subagent between its turns is paused where it stands, with nothing toasted: its
  // `/status` row opens its watch as before. (An ended row's `nothing to watch` comes
  // with the close lifecycle.)
  await ask(ui, '/subagent stop aaa-go');
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Agents'));
  await ui.press('return');
  await settle(4);
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · aaa-go');
  await ui.press('escape');
  b!.release();
  ui.app.unmount();
});

test('a child past the screen’s 20-child draw budget names the budget in its watch — a withheld row list is never silent', async () => {
  // 21 held children: the push carries 20 child draws, and the one left out is the last
  // made. Every mark is its own two characters, so no request matches another's mark.
  const marks = Array.from({ length: 21 }, (_, i) => ({ mark: `C${String(i).padStart(2, '0')}` }));
  const b = await boot(marks);
  for (const { mark } of marks) await ask(b.ui, `/subagent ${mark} do it`);
  await settleUntil(() => frameOf(b.ui).includes('subagent «c20-do-it» started'), 15_000);
  await ask(b.ui, '/status');
  await settleUntil(() => frameOf(b.ui).includes('Flow Assist · Agents') && frameOf(b.ui).includes('c20-do-it'));
  for (let i = 0; i < 21; i++) await b.ui.press('down');
  await b.ui.press('return');
  await settle(4);
  expect(frameOf(b.ui)).toContain('╭─ ƒ Flow Assist (scripted) · c20-do-it');
  // The pushed rows stop at twenty, so this child's own rows are withheld: the watch says
  // the budget left them out instead of drawing a blank list. No request waits in it, so
  // the line carries no words about a request.
  expect(frameOf(b.ui)).toContain("past the screen's 20-child budget — its rows are not carried");
  expect(frameOf(b.ui)).not.toContain('its request still waits');
  b.ui.app.unmount();
});

test('in the watch typing, ⏎ and a /command send nothing, and the field is empty after Esc', async () => {
  const { children: [a], ui, model } = await oneHeld();
  await watchFromStrip(ui);
  const asked = model.requests.length;
  await ui.type('hello there');
  await ui.press('return');
  await ui.type('/clear');
  await ui.press('return');
  await ui.press('tab');
  await settle(4);
  expect(watching(ui)).toBe(true);
  expect(frameOf(ui)).toContain('❯ WATA do it');
  expect(frameOf(ui)).not.toContain('hello there');
  expect(model.requests.length).toBe(asked);
  await ui.press('escape');
  await settle(4);
  expect(frameOf(ui)).toContain('/subagent WATA do it');
  expect(frameOf(ui)).not.toContain('hello there');
  expect(frameOf(ui)).not.toContain('/clear');
  expect(frameOf(ui)).toContain('⏎ send');
  a!.release();
  ui.app.unmount();
});

test('a subagent that answers while watched stays on screen with its last answer and `sleeping`; stopped, the watch sleeps on it; the first answer is the session\'s after Esc', async () => {
  const { children: [a], ui } = await oneHeld();
  await watchFromStrip(ui);
  a!.release();
  await settleUntil(() => a!.held);
  a!.release();
  await settleUntil(() => frameOf(ui).includes('◦ sleeping'));
  expect(frameOf(ui)).toContain('WATA settled');
  expect(frameOf(ui)).toContain('x stop');
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop wata-do-it? y yes · n no');
  await ui.press('y');
  // The stop pauses it where it stands: the watch goes on with the sleeping node, its
  // keys with it.
  await settle(6);
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · wata-do-it');
  expect(frameOf(ui)).toMatch(/◦ sleeping/);
  expect(frameOf(ui)).toContain('x stop');
  expect(frameOf(ui)).toContain('Esc close');
  await ui.press('escape');
  await settle(4);
  expect(watching(ui)).toBe(false);
  expect(frameOf(ui)).toContain('◆ wata-do-it finished:');
  ui.app.unmount();
});

test('a task that answers while watched stays on screen with its last answer and sleeps; the result is the session\'s after Esc; x asks again', async () => {
  const { children: [a], ui } = await oneHeldTask('WATT');
  await watchFromStrip(ui);
  a!.release();
  await settleUntil(() => a!.held);
  a!.release();
  // The task sleeps with its answer and stays watched: its state is drawn, and x asks.
  await settleUntil(() => frameOf(ui).includes('◦ sleeping'));
  expect(frameOf(ui)).toContain('WATT settled');
  expect(frameOf(ui)).toContain('x stop');
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop watt-do-it? y yes · n no');
  await ui.press('y');
  await settle(6);
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · watt-do-it');
  await ui.press('escape');
  await settle(4);
  expect(watching(ui)).toBe(false);
  expect(frameOf(ui)).toContain('◆ watt-do-it finished:');
  ui.app.unmount();
});

test('x asks in the hint row; n drops the question and the watch stays; with the strip up Esc closes both; in a plain watch Esc drops the question and the watch stays; y pauses the node and the watch stays on it', async () => {
  const { children: [a], ui } = await oneHeld();
  await watchFromStrip(ui);
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop wata-do-it? y yes · n no');
  await ui.press('n');
  expect(frameOf(ui)).not.toContain('stop wata-do-it?');
  expect(watching(ui)).toBe(true);
  // With the strip up, Esc is the strip's: it closes the strip and ends the watch.
  await ui.press('x');
  await ui.press('escape');
  await settle(4);
  expect(frameOf(ui)).not.toContain('stop wata-do-it?');
  expect(watching(ui)).toBe(false);
  expect(stripUp(ui)).toBe(false);
  // A plain watch (from /status, no strip): Esc drops the stop question and the watch
  // stays on the node.
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Agents') && frameOf(ui).includes('wata-do-it'));
  await ui.press('down');
  await ui.press('return');
  await settle(4);
  expect(watching(ui)).toBe(true);
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop wata-do-it? y yes · n no');
  await ui.press('escape');
  expect(frameOf(ui)).not.toContain('stop wata-do-it?');
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · wata-do-it');
  // A y with no question stops nothing.
  await ui.press('y');
  await settle(4);
  expect(frameOf(ui)).toMatch(/⚙ \S.*x stop · Esc back/);
  await ui.press('x');
  await ui.press('y');
  // The stop pauses the node where it stands: the watch stays on it and its partial is
  // the session's row.
  await settle(6);
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · wata-do-it');
  expect(frameOf(ui)).toMatch(/◦ sleeping/);
  expect(frameOf(ui)).toContain('Esc back');
  await ui.press('escape');
  await settle(4);
  expect(frameOf(ui)).toContain('◆ wata-do-it stopped:');
  ui.app.unmount();
});

test('a node\'s confirm inside the pause is never the strip\'s armed stop row: y inside the pause answers nothing and the strip\'s row is not stopped', async () => {
  const { ui, file, release } = await watchedAsker('WRN', 'wrn-do');
  // The strip is up under the watch: its own stop question names the watched row.
  expect(stripUp(ui)).toBe(true);
  await ui.backend.press({ name: 'd', ctrl: true });
  await settle(4);
  expect(stripText(ui)).toContain('stop wrn-do-it? ^d again');
  // The node's confirm arrives while the strip's question is up.
  await release();
  expect(frameOf(ui)).toContain(BLOCK);
  clock.t += 50;
  await ui.press('y');
  await settle(6);
  // Inside the pause nothing is answered: neither the node's confirm nor the strip's row.
  expect(fs.existsSync(file)).toBe(false);
  expect(frameOf(ui)).not.toContain('ended: stopped');
  expect(frameOf(ui)).not.toContain('wrn-do-it stopped');
  // After the pause the same y answers the NODE's request — never the strip's stop row.
  clock.t += 700;
  await ui.press('y');
  await settleUntil(() => fs.existsSync(file));
  expect(fs.existsSync(file)).toBe(true);
  expect(frameOf(ui)).not.toContain('ended: stopped');
  expect(frameOf(ui)).not.toContain('wrn-do-it stopped');
  ui.app.unmount();
});

test('a session\'s answer that arrives while watching is not marked seen until Esc', async () => {
  const { children: [a], ui, model, sessions } = await boot([{ mark: 'WATC' }], { main: [[{ hold: true as const }, { text: 'MAIN-ANSWER' }]] });
  await ask(ui, '/subagent WATC do it');
  await settleUntil(() => a!.held);
  await ask(ui, 'main go');
  await settleUntil(() => model.held);
  await started(ui, 'watc-do-it');
  await watchFromStrip(ui);
  expect(watching(ui)).toBe(true);
  model.release();
  await settle(12);
  await sleep(400);
  const unseen = answeredSession(sessions);
  expect(unseen?.answeredAt).toBeTruthy();
  expect((unseen?.seenAt ?? '') >= unseen!.answeredAt!).toBe(false);
  expect(frameOf(ui)).not.toContain('MAIN-ANSWER');
  await ui.press('escape');
  await settle(4);
  await sleep(500);
  expect(frameOf(ui)).toContain('MAIN-ANSWER');
  const seen = answeredSession(sessions);
  expect((seen?.seenAt ?? '') >= seen!.answeredAt!).toBe(true);
  a!.release();
  ui.app.unmount();
});

for (const pause of [50, 700]) {
  test(`the session's own y/n ends the watch and is armed: a y ${pause} ms after it ${pause < 600 ? 'approves nothing' : 'approves it'}`, async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-watch-own-')));
    const own = path.join(dir, 'OWN.txt');
    const { children: [a], ui, model } = await boot([{ mark: 'WATD' }], { main: [[{ hold: true as const }, { tool: 'run_command', args: { command: `touch ${own}` } }], [{ text: 'main done' }]] });
    await ask(ui, '/subagent WATD do it');
    await settleUntil(() => a!.held);
    await ask(ui, 'main go');
    await settleUntil(() => model.held);
    await started(ui, 'watd-do-it');
    await watchFromStrip(ui);
    expect(watching(ui)).toBe(true);
    model.release();
    await settleUntil(() => frameOf(ui).includes('Confirm write: run_command'));
    expect(watching(ui)).toBe(false);
    clock.t += pause;
    await ui.press('y');
    if (pause < 600) {
      await settle(6);
      expect(fs.existsSync(own)).toBe(false);
    } else {
      await settleUntil(() => fs.existsSync(own));
      expect(fs.existsSync(own)).toBe(true);
    }
    a!.release();
    ui.app.unmount();
  });
}

test('while watching, the chat publishes the session\'s messages and state, not the child\'s', async () => {
  const { children: [a], ui } = await oneHeld();
  a!.release();
  await settleUntil(() => a!.held);
  await watchFromStrip(ui);
  expect(frameOf(ui)).toContain('+ 1 tool');
  const chat = host.current.store.chat;
  const text = JSON.stringify(chat.messages);
  expect(text).toContain('/subagent WATA do it');
  expect(text).not.toContain('WATA step');
  expect(chat.streaming).toBe(false);
  a!.release();
  ui.app.unmount();
});

test('the details key opens the watched rows and leaves the session\'s folds as they were', async () => {
  const { children: [a], ui } = await boot([{ mark: 'WATE' }], { main: [[{ tool: 'datetime', args: {} }], [{ text: 'Session answer.' }]] });
  await ask(ui, 'what day');
  await settleUntil(() => frameOf(ui).includes('Session answer.'));
  await ask(ui, '/subagent WATE do it');
  await settleUntil(() => a!.held);
  await started(ui, 'wate-do-it');
  a!.release();
  await settleUntil(() => a!.held);
  await watchFromStrip(ui);
  expect(frameOf(ui)).not.toMatch(/→ ok/);
  // The key is a level at a time: the stretch first — the call one line — then the body.
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(4);
  expect(frameOf(ui)).toContain('⌁ datetime · ok');
  expect(frameOf(ui)).not.toMatch(/→ ok/);
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(4);
  expect(frameOf(ui)).toMatch(/→ ok/);
  expect(watching(ui)).toBe(true);
  await ui.press('escape');
  await settle(4);
  expect(frameOf(ui)).toContain('+ 1 tool');
  expect(frameOf(ui)).not.toMatch(/⌁ datetime|→ ok/);
  a!.release();
  ui.app.unmount();
});

test('a grandchild\'s breadcrumb has two labels', async () => {
  const { children: [outer, inner], ui } = await boot([
    { mark: 'OUTER', script: [[{ hold: true as const }, { tool: 'subagent', args: { task: 'INNER work', label: 'inner' } }], [{ hold: true as const }, { text: 'outer settled' }]] },
    { mark: 'INNER' },
  ]);
  await ask(ui, '/subagent OUTER go');
  await settleUntil(() => outer!.held);
  outer!.release();
  await settleUntil(() => inner!.held);
  // The row is drawn by the work panel, which the first ↓ opens: the strip is what
  // says the children are there while the panel is closed.
  await settleUntil(() => frameOf(ui).includes('in background'));
  await ui.press('down');
  // The work panel draws the path, not the /status panel's `(task)` suffix.
  await settleUntil(() => frameOf(ui).includes('outer-go › inner'));
  await ui.press('down');
  await ui.press('return');
  await settle(4);
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · outer-go › inner');
  expect(frameOf(ui)).toContain('❯ INNER work');
  inner!.release();
  await settleUntil(() => inner!.held);
  inner!.release();
  await settleUntil(() => outer!.held);
  outer!.release();
  ui.app.unmount();
});

// A child with a long prompt overflows the list at once; its last answer arrives later.
// Typing the 90-word prompt alone takes seconds, so these two tests get a timeout of their
// own.
const LONG = Array.from({ length: 90 }, (_, i) => `word${i}`).join(' ');
async function overflowing() {
  const b = await boot([{ mark: 'WATF', script: [[{ hold: true as const }, { text: 'WATF step', tool: 'datetime', args: {} }], [{ hold: true as const }, { text: 'ARRIVED-LATER' }]] }], { cols: 70, rows: 22 });
  await ask(b.ui, `/subagent WATF ${LONG}`);
  await settleUntil(() => b.children[0]!.held);
  // A plain watch (from `/status`) so the small screen's strip does not shrink the rows
  // this test reads.
  await ask(b.ui, '/status');
  await settleUntil(() => frameOf(b.ui).includes('Flow Assist · Agents') && frameOf(b.ui).includes('watf-word0-word1'));
  await b.ui.press('return');
  await settle(4);
  b.children[0]!.release();
  await settleUntil(() => b.children[0]!.held);
  await settleUntil(() => frameOf(b.ui).includes('+ 1 tool'));
  return b;
}

test('the watched rows follow their end while the list rests there', async () => {
  const { children: [a], ui } = await overflowing();
  expect(frameOf(ui)).not.toContain('word0 ');
  expect(frameOf(ui)).toContain('▸ + 1 tool');
  a!.release();
  // A subagent the person started STAYS after its answer, so the watch shows it sleeping
  // (`◦ sleeping`) rather than an ended node — the answer below is the row that arrived.
  await settleUntil(() => frameOf(ui).includes('◦ sleeping'));
  expect(frameOf(ui)).toContain('ARRIVED-LATER');
  ui.app.unmount();
}, 20_000);

test('scrolled up the watched rows stay where they are as rows arrive, and End brings the end back', async () => {
  const { children: [a], ui } = await overflowing();
  for (let i = 0; i < 6 && !frameOf(ui).includes('word0 '); i++) { ui.backend.press(PAGE_UP); await settle(2); }
  expect(frameOf(ui)).toContain('word0 ');
  a!.release();
  // A staying subagent ends its turn sleeping, not as an ended node (see above).
  await settleUntil(() => frameOf(ui).includes('◦ sleeping'));
  expect(frameOf(ui)).toContain('word0 ');
  expect(frameOf(ui)).not.toContain('ARRIVED-LATER');
  await ui.press('end');
  await settle(4);
  expect(frameOf(ui)).toContain('ARRIVED-LATER');
  ui.app.unmount();
}, 20_000);

test('the sessions key ends the watch and opens the picker', async () => {
  const { children: [a], ui } = await oneHeld();
  await watchFromStrip(ui);
  ui.backend.press({ name: 's', ctrl: true });
  await settle(4);
  expect(frameOf(ui)).toContain('Sessions ·');
  await ui.press('escape');
  await settle(4);
  expect(watching(ui)).toBe(false);
  expect(frameOf(ui)).toContain('/subagent WATA do it');
  a!.release();
  ui.app.unmount();
});

test('a question of the session ends the watch', async () => {
  const { children: [a], ui, model } = await boot([{ mark: 'WATH' }], { main: [[{ hold: true as const }, { tool: 'ask_user', args: { questions: [{ question: 'Which branch?', options: [{ label: 'master' }, { label: 'develop' }] }] } }], [{ text: 'Using it.' }]] });
  await ask(ui, '/subagent WATH do it');
  await settleUntil(() => a!.held);
  await ask(ui, 'main go');
  await settleUntil(() => model.held);
  await started(ui, 'wath-do-it');
  await watchFromStrip(ui);
  expect(watching(ui)).toBe(true);
  model.release();
  await settleUntil(() => askUp(frameOf(ui)));
  expect(watching(ui)).toBe(false);
  a!.release();
  ui.app.unmount();
});

test('a click on a watched fold line folds the watch\'s rows; a drag and a click on the session\'s rows fold nothing', async () => {
  const { children: [a], ui } = await boot([{ mark: 'WATI' }], { main: [[{ tool: 'datetime', args: {} }], [{ text: 'Session answer.' }]] });
  await ask(ui, 'what day');
  await settleUntil(() => frameOf(ui).includes('Session answer.'));
  await ask(ui, '/subagent WATI do it');
  await settleUntil(() => a!.held);
  await started(ui, 'wati-do-it');
  // The row the session's tool line is on, while the session is drawn.
  const toolAt = rowsOf(ui).findIndex((r) => r.includes('+ 1 tool'));
  const toolX = rowsOf(ui)[toolAt]!.indexOf('+ 1 tool');
  a!.release();
  await settleUntil(() => a!.held);
  await watchFromStrip(ui);
  await settleUntil(() => frameOf(ui).includes('▸ + 1 tool'));
  const stepAt = rowsOf(ui).findIndex((r) => r.includes('▸ + 1 tool'));
  expect(stepAt).toBeGreaterThan(0);
  const stepX = rowsOf(ui)[stepAt]!.indexOf('▸ + 1 tool') + 2;
  // A drag over the fold line is flowtty's selection and folds nothing.
  ui.backend.mouse('down', stepX, stepAt);
  ui.backend.mouse('drag', stepX + 12, stepAt);
  ui.backend.mouse('up', stepX + 12, stepAt);
  await settle(8);
  expect(frameOf(ui)).toContain('▸ + 1 tool');
  // A click where the session's tool line is folds nothing: the watch is what is drawn.
  ui.backend.mouse('down', toolX, toolAt);
  ui.backend.mouse('up', toolX, toolAt);
  await settle(8);
  expect(watching(ui)).toBe(true);
  // A click on the watched fold line opens the block in the watch's own rows: the wait is
  // on the opened marker, so a click whose redraw lands late is still waited for.
  ui.backend.mouse('down', stepX, stepAt);
  ui.backend.mouse('up', stepX, stepAt);
  await settleUntil(() => frameOf(ui).includes('▾ + 1 tool'));
  expect(frameOf(ui)).toContain('WATI step');
  expect(watching(ui)).toBe(true);
  await ui.press('escape');
  await settle(4);
  expect(watching(ui)).toBe(false);
  expect(frameOf(ui)).toContain('+ 1 tool');
  expect(frameOf(ui)).not.toMatch(/⌁ datetime|→ ok/);
  a!.release();
  ui.app.unmount();
});

test('a click on the watched trail\'s cap opens it while the room is open', async () => {
  // Fourteen calls of two tools, drawn in `/notes open`: the trail keeps its last twelve
  // and caps the earliest behind its own line (`TRAIL_ROWS`).
  const many = Array.from({ length: 14 }, (_, i) => ({ tool: i % 2 ? 'todo' : 'datetime', args: {} }));
  const { children: [a], ui } = await boot([{ mark: 'WATJ', script: [[{ hold: true as const }, ...many], [{ hold: true as const }, { text: 'WATJ done' }]] }], { cols: 110, rows: 60 });
  await ask(ui, '/notes open');
  await settle(6);
  await ask(ui, '/subagent WATJ do it');
  await settleUntil(() => a!.held);
  await started(ui, 'watj-do-it');
  a!.release();
  await settleUntil(() => a!.held, { ms: 15_000 });
  await watchFromStrip(ui);
  await settleUntil(() => frameOf(ui).includes('14 tools:'));
  expect(watching(ui)).toBe(true);
  // The key opens the room: the trail is open, its cap on the earlier calls stays
  // folded — a cap follows neither the room nor a level, only a click.
  ui.backend.press({ name: 'o', ctrl: true });
  await settleUntil(() => frameOf(ui).includes('… 2 earlier calls'));
  expect(frameOf(ui)).toContain('… 2 earlier calls');
  const capAt = rowsOf(ui).findIndex((r) => r.includes('earlier calls'));
  expect(capAt).toBeGreaterThan(0);
  // The click lifts the cap: the wait is on the cap line leaving the frame, so a redraw
  // that lands late is still waited for.
  ui.backend.mouse('down', 12, capAt);
  ui.backend.mouse('up', 12, capAt);
  await settleUntil(() => !frameOf(ui).includes('earlier calls'));
  expect(frameOf(ui)).not.toContain('earlier calls');
  expect(frameOf(ui)).toContain('▸ datetime → ok');
  expect(watching(ui)).toBe(true);
  a!.release();
  ui.app.unmount();
}, 30_000);

test('a click that opens a watched block puts its first row at the top of the watch\'s list', async () => {
  // Fourteen calls drawn in `/notes open` on a short screen: opened, the trail is taller
  // than the list, so the row it opens on is seen to be carried to the top.
  const many = Array.from({ length: 14 }, (_, i) => ({ tool: i % 2 ? 'todo' : 'datetime', args: {} }));
  const { children: [a], ui } = await boot([{ mark: 'WATK', script: [[{ hold: true as const }, ...many], [{ hold: true as const }, { text: 'WATK done' }]] }], { cols: 110, rows: 20 });
  await ask(ui, '/notes open');
  await settle(6);
  await ask(ui, '/subagent WATK do it');
  await settleUntil(() => a!.held);
  await started(ui, 'watk-do-it');
  a!.release();
  await settleUntil(() => a!.held, { ms: 15_000 });
  // A plain watch (from `/status`): the short screen's strip would leave too few rows
  // for the block this test needs to see clipped.
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Agents') && frameOf(ui).includes('watk-do-it'));
  await ui.press('return');
  await settle(4);
  await settleUntil(() => frameOf(ui).includes('14 tools:'));
  expect(frameOf(ui)).toContain('❯ WATK do it');
  const lineAt = rowsOf(ui).findIndex((r) => r.includes('▸ 14 tools:'));
  expect(lineAt).toBeGreaterThan(0);
  ui.backend.mouse('down', 12, lineAt);
  ui.backend.mouse('up', 12, lineAt);
  // The wait is on the opened block's marker: the click has opened the trail and its
  // list has come to rest on the block's first row.
  await settleUntil(() => frameOf(ui).includes('▾ 14 tools:'));
  // The opened block's first row is the list's own top row: the question above it has
  // scrolled out of the list.
  const rows = rowsOf(ui);
  const noteAt = rows.findIndex((r) => /│ in [~/]/.test(r));
  expect(noteAt).toBeGreaterThan(0);
  // The blank row under the note keeps the strip off the conversation; the block opens
  // one row below it.
  expect(rows[noteAt + 2]).toContain('▾ 14 tools:');
  expect(frameOf(ui)).not.toContain('❯ WATK do it');
  expect(watching(ui)).toBe(true);
  a!.release();
  ui.app.unmount();
}, 30_000);

const COLLAPSE = { name: '\\', ctrl: true };
test('a collapsed chat keeps the watch; one whose task answers meanwhile keeps its watch too', async () => {
  const { children: [a], ui } = await oneHeldTask('WATG', { cols: 160, rows: 40, mode: 'panel' });
  // A docked chat draws the sheet inside its own frame: its tab row and the chat frame's
  // bottom border are the pane's rows, not the terminal's corner.
  await ui.press('down');
  await settleUntil(() => stripUp(ui));
  const paneRows = frameOf(ui).split('\n');
  const tab = paneRows.findIndex((r) => /(?:Subagents|Shells) \(\d+\)/.test(r));
  const bottom = paneRows.findIndex((r, i) => i > tab && r.includes('╰'));
  expect(tab).toBeGreaterThan(0);
  expect(paneRows[bottom]).toContain('╰');
  expect(bottom).toBe(paneRows.length - 1);
  expect(paneRows.slice(tab + 1, bottom).join('\n')).toContain('watg-do-it');
  await ui.press('escape');
  await settleUntil(() => !stripUp(ui));
  await watchFromStrip(ui);
  ui.backend.press(COLLAPSE);
  await settle();
  ui.backend.press(COLLAPSE);
  await settle();
  expect(watching(ui)).toBe(true);
  expect(frameOf(ui)).toContain('Flow Assist (scripted) · watg-do-it');
  ui.backend.press(COLLAPSE);
  await settle();
  a!.release();
  await settleUntil(() => a!.held);
  a!.release();
  await settle(10);
  ui.backend.press(COLLAPSE);
  await settle();
  // The task slept with its answer while the chat was away: the watch is still its own,
  // and its result is the session's row behind it.
  expect(watching(ui)).toBe(true);
  expect(frameOf(ui)).toContain('Flow Assist (scripted) · watg-do-it');
  await ui.press('escape');
  await settle(4);
  expect(watching(ui)).toBe(false);
  expect(frameOf(ui)).toContain('◆ watg-do-it finished:');
  ui.app.unmount();
});

// ---- a y/n in the watch (ask-children-spec.md (watching a child)) ----

const BLOCK = 'Confirm write: run_command';
const tmpRoot = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-watch-ask-')));
// A child that waits to be released, asks to write `file`, and then says it is settled.
const asks = (mark: string, file: string) => [[{ hold: true as const }, { tool: 'run_command', args: { command: `touch ${file}` } }], [{ text: `${mark} settled` }]];

// One child that will ask, watched; the request lands on `release`.
async function watchedAsker(mark: string, label: string, opts: Parameters<typeof boot>[1] & { via?: 'status' } = {}) {
  const root = tmpRoot();
  const file = path.join(root, `${mark}.txt`);
  const b = await boot([{ mark, script: asks(mark, file) }], { root, ...opts });
  await ask(b.ui, `/subagent ${mark} do it`);
  await settleUntil(() => b.children[0]!.held);
  if (opts.via === 'status') {
    await ask(b.ui, '/status');
    await settleUntil(() => frameOf(b.ui).includes('Flow Assist · Agents') && frameOf(b.ui).includes(label));
    await b.ui.press('return');
    await settle(4);
  } else {
    await started(b.ui, `${mark.toLowerCase()}-do-it`);
    await watchFromStrip(b.ui);
  }
  expect(watching(b.ui)).toBe(true);
  return { ...b, file, release: async () => { b.children[0]!.release(); await settleUntil(() => frameOf(b.ui).includes(BLOCK)); } };
}

test('a watched child\'s write is a y/n block at the bottom of the watch; a y inside the pause does nothing, after it approves', async () => {
  const { ui, file, release } = await watchedAsker('WRA', 'wra-do');
  await release();
  expect(watching(ui)).toBe(true);
  expect(rowsOf(ui).find((r) => r.includes(BLOCK))).toContain('⚠ wra-do-it · Confirm write: run_command');
  expect(frameOf(ui)).toContain('y yes · n no');
  expect(frameOf(ui)).not.toContain('Press y to confirm');
  expect(frameOf(ui)).not.toContain('x stop');
  expect(frameOf(ui)).toContain('Esc close');
  expect(frameOf(ui)).not.toContain('Esc back');
  clock.t += 50;
  await ui.press('y');
  await settle(6);
  expect(fs.existsSync(file)).toBe(false);
  expect(frameOf(ui)).toContain(BLOCK);
  clock.t += 700;
  await ui.press('y');
  await settleUntil(() => fs.existsSync(file));
  expect(fs.existsSync(file)).toBe(true);
  // Its turn ends with the write: a staying subagent rests (`◦ sleeping`), it does not end.
  await settleUntil(() => frameOf(ui).includes('◦ sleeping'));
  expect(frameOf(ui)).not.toContain(BLOCK);
  ui.app.unmount();
});

test('n declines the watched child\'s write after the pause, and a y or n with ctrl does not answer', async () => {
  const { ui, file, release } = await watchedAsker('WRB', 'wrb-do');
  await release();
  clock.t += 700;
  ui.backend.press({ name: 'y', ctrl: true });
  ui.backend.press({ name: 'n', meta: true });
  await settle(6);
  expect(frameOf(ui)).toContain(BLOCK);
  clock.t += 700;
  await ui.press('n');
  await settleUntil(() => frameOf(ui).includes('◦ sleeping'));
  expect(fs.existsSync(file)).toBe(false);
  expect(frameOf(ui)).not.toContain(BLOCK);
  ui.app.unmount();
});

test('⏎ and Esc never answer the watched child\'s request; Esc steps back and the request waits in the session\'s view', async () => {
  const { ui, file, release } = await watchedAsker('WRC', 'wrc-do', { via: 'status' });
  await release();
  clock.t += 700;
  await ui.press('return');
  await settle(6);
  expect(fs.existsSync(file)).toBe(false);
  expect(frameOf(ui)).toContain(BLOCK);
  expect(watching(ui)).toBe(true);
  clock.t += 700;
  await ui.press('escape');
  await settle(6);
  expect(watching(ui)).toBe(false);
  expect(fs.existsSync(file)).toBe(false);
  expect(frameOf(ui)).toContain(BLOCK);
  expect(frameOf(ui)).toContain('y yes · n no');
  ui.app.unmount();
});

test('stepping back with a request waiting: a y inside the pause answers nothing in the session\'s view, after it the request is approved', async () => {
  const { ui, file, release } = await watchedAsker('WRD', 'wrd-do', { via: 'status' });
  await release();
  clock.t += 700;
  await ui.press('escape');
  await settle(6);
  expect(watching(ui)).toBe(false);
  clock.t += 50;
  await ui.press('y');
  await settle(6);
  expect(fs.existsSync(file)).toBe(false);
  // The y that did not count typed its letter, as in the session's view anywhere else.
  await ui.press('backspace');
  clock.t += 700;
  await ui.press('y');
  await settleUntil(() => fs.existsSync(file));
  expect(fs.existsSync(file)).toBe(true);
  ui.app.unmount();
});

test('a sibling\'s request is one notice line in the watch and no key answers it; Esc then shows the block', async () => {
  const root = tmpRoot();
  const file = path.join(root, 'SIDE.txt');
  const { children: [a, b], ui } = await boot([{ mark: 'SIDE', script: asks('SIDE', file) }, { mark: 'QUIET' }], { root });
  await ask(ui, '/subagent SIDE go');
  await ask(ui, '/subagent QUIET go');
  await settleUntil(() => a!.held && b!.held);
  await settleUntil(() => frameOf(ui).includes('quiet-go'));
  await ui.press('down');
  await ui.press('down');
  await ui.press('return');
  await settle(4);
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · quiet-go');
  a!.release();
  await settleUntil(() => frameOf(ui).includes('waits for a y/n'));
  expect(frameOf(ui)).toContain('⏸ side-go waits for a y/n — Esc to answer');
  expect(frameOf(ui)).not.toContain(BLOCK);
  expect(frameOf(ui)).toContain('x stop · Esc close');
  clock.t += 700;
  await ui.press('y');
  await ui.press('return');
  await settle(6);
  expect(fs.existsSync(file)).toBe(false);
  expect(frameOf(ui)).toContain('⏸ side-go waits for a y/n');
  await ui.press('escape');
  await settle(6);
  expect(watching(ui)).toBe(false);
  // A request waits: the field has the keys and the block is drawn at once.
  expect(frameOf(ui)).toContain(BLOCK);
  expect(frameOf(ui)).not.toContain('waits for a y/n');
  clock.t += 50;
  await ui.press('y');
  await settle(6);
  expect(fs.existsSync(file)).toBe(false);
  await ui.press('backspace');
  clock.t += 700;
  await ui.press('y');
  await settleUntil(() => fs.existsSync(file));
  expect(fs.existsSync(file)).toBe(true);
  b!.release();
  ui.app.unmount();
});

test('stepping back from a watch begun in the strip, with the node\'s own request waiting: the block is drawn at once and armed afresh', async () => {
  const { ui, file, release } = await watchedAsker('WRG', 'wrg-do');
  await release();
  clock.t += 5000;
  await ui.press('escape');
  await settle(6);
  expect(watching(ui)).toBe(false);
  expect(frameOf(ui)).toContain(BLOCK);
  expect(frameOf(ui)).not.toContain('waits for a y/n');
  // Nothing holds the keys but the field: the watch and the strip are both gone.
  expect(frameOf(ui)).toContain('↑↓ history');
  clock.t += 50;
  await ui.press('y');
  await settle(6);
  expect(fs.existsSync(file)).toBe(false);
  await ui.press('backspace');
  clock.t += 700;
  await ui.press('y');
  await settleUntil(() => fs.existsSync(file));
  expect(fs.existsSync(file)).toBe(true);
  ui.app.unmount();
});

test('a grandchild\'s request is drawn while its parent is watched, labelled with both names, and the answer reaches the grandchild', async () => {
  const root = tmpRoot();
  const file = path.join(root, 'DEEP.txt');
  const { children: [outer, inner], ui } = await boot([
    { mark: 'OUTR', script: [[{ hold: true as const }, { tool: 'subagent', args: { task: 'INNR work', label: 'inner', write: true } }], [{ hold: true as const }, { text: 'outer settled' }]] },
    { mark: 'INNR', script: asks('INNR', file) },
  ], { root });
  await ask(ui, '/subagent OUTR go');
  await settleUntil(() => outer!.held);
  await settleUntil(() => frameOf(ui).includes('outr-go'));
  await watchFromStrip(ui);
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · outr-go');
  outer!.release();
  await settleUntil(() => inner!.held);
  inner!.release();
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  expect(rowsOf(ui).find((r) => r.includes(BLOCK))).toContain('⚠ outr-go › inner · Confirm write: run_command');
  // The same request is the block, not also a notice line.
  expect(frameOf(ui)).not.toContain('waits for a y/n');
  clock.t += 700;
  await ui.press('y');
  await settleUntil(() => fs.existsSync(file));
  expect(fs.existsSync(file)).toBe(true);
  outer!.release();
  ui.app.unmount();
});

test('a stop question up when the child\'s request lands is dropped: a y inside the pause stops and approves nothing, after it approves and stops nothing', async () => {
  const { ui, file, release } = await watchedAsker('WRE', 'wre-do');
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop wre-do-it? y yes · n no');
  await release();
  expect(frameOf(ui)).not.toContain('stop wre-do-it?');
  clock.t += 50;
  await ui.press('y');
  await settle(6);
  expect(frameOf(ui)).not.toContain('ended: stopped');
  expect(frameOf(ui)).toContain(BLOCK);
  expect(fs.existsSync(file)).toBe(false);
  clock.t += 700;
  await ui.press('y');
  await settleUntil(() => fs.existsSync(file));
  // A subagent the person started stays after its answer: its row in the tree says how it
  // ended (`done` for an answer), while the watch pane keeps showing it sleeping.
  await settleUntil(() => frameOf(ui).includes('wre-do-it done'));
  expect(frameOf(ui)).not.toContain('wre-do-it stopped');
  ui.app.unmount();
});

test('with a request standing, x asks nothing and a later y stops nothing', async () => {
  const { ui, file, release } = await watchedAsker('WRF', 'wrf-do');
  await release();
  clock.t += 700;
  await ui.press('x');
  await settle(4);
  expect(frameOf(ui)).not.toContain('stop wrf-do-it?');
  expect(frameOf(ui)).not.toContain('x stop');
  ui.app.unmount();
  expect(fs.existsSync(file)).toBe(false);
});

const chatTop = (ui: UI) => rowsOf(ui).findIndex((l) => l.includes('╭─ ƒ Flow Assist'));

test('a docked chat grows for the watch\'s block as for the session\'s, and is its own size again once it is answered', async () => {
  const { ui, file, release } = await watchedAsker('WRH', 'wrh-do', { cols: 100, rows: 30, mode: 'panel', via: 'status' });
  const before = chatTop(ui);
  await release();
  expect(chatTop(ui)).toBeLessThan(before);
  clock.t += 700;
  await ui.press('y');
  await settleUntil(() => fs.existsSync(file));
  await settleUntil(() => chatTop(ui) === before);
  expect(chatTop(ui)).toBe(before);
  ui.app.unmount();
});

test('where the block would undock the chat, the watch says so in one line and no key answers', async () => {
  const root = tmpRoot();
  const file = path.join(root, 'WRI.txt');
  const { children: [a], ui } = await boot([{ mark: 'WRI', script: asks('WRI', file) }], { root, cols: 100, rows: 20, mode: 'panel', guest: true });
  await ask(ui, '/subagent WRI do it');
  await settleUntil(() => a!.held);
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Agents') && frameOf(ui).includes('wri-do'));
  await ui.press('return');
  await settle(4);
  expect(watching(ui)).toBe(true);
  a!.release();
  await settleUntil(() => frameOf(ui).includes('no room to show it'));
  expect(rowsOf(ui).find((r) => r.includes('no room to show it'))).toContain('/subagent stop wri-do-it declines it');
  // The chat stays docked — one line says the block has no room — and the board keeps
  // its rows above it.
  expect(frameOf(ui)).toContain('BOARD-SURFACE');
  expect(frameOf(ui)).not.toContain(BLOCK);
  expect(frameOf(ui)).not.toContain('x stop');
  clock.t += 700;
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(file)).toBe(false);
  expect(watching(ui)).toBe(true);
  ui.app.unmount();
});

// ---- the session's own question over a watch or the work strip ----

const QUESTION = [[{ hold: true as const }, { tool: 'ask_user', args: { questions: [{ question: 'Which branch?', options: [{ label: 'master' }, { label: 'develop' }] }] } }], [{ text: 'Using it.' }]];

test('the session\'s own question that arrives while watching takes no key for the pause, then ⏎ answers it', async () => {
  const { children: [a], ui, model } = await boot([{ mark: 'WQA' }], { main: QUESTION });
  await ask(ui, '/subagent WQA do it');
  await settleUntil(() => a!.held);
  await ask(ui, 'main go');
  await settleUntil(() => model.held);
  await started(ui, 'wqa-do-it');
  await watchFromStrip(ui);
  expect(watching(ui)).toBe(true);
  model.release();
  await settleUntil(() => askUp(frameOf(ui)));
  expect(watching(ui)).toBe(false);
  clock.t += 50;
  await ui.press('return');
  await settle(6);
  // The key came before the pause: the question is still up.
  expect(askUp(frameOf(ui))).toBe(true);
  clock.t += 700;
  await ui.press('return');
  await settleUntil(() => !askUp(frameOf(ui)));
  await settleUntil(() => frameOf(ui).includes('Using it.'));
  a!.release();
  ui.app.unmount();
});

test('a question that arrives over the work strip is answered first, and the strip is back once it is', async () => {
  const { children: [a], ui, model } = await boot([{ mark: 'WQC' }], { main: QUESTION });
  await ask(ui, '/subagent WQC do it');
  await settleUntil(() => a!.held);
  await ask(ui, 'main go');
  await settleUntil(() => model.held);
  await started(ui, 'wqc-do-it');
  await ui.press('down');
  await settleUntil(() => stripUp(ui));
  model.release();
  await settleUntil(() => askUp(frameOf(ui)));
  // The question takes the field's place, so the strip is not drawn over it.
  expect(stripUp(ui)).toBe(false);
  clock.t += 50;
  await ui.press('return');
  await settle(6);
  // The key came before the pause: the question is still up.
  expect(askUp(frameOf(ui))).toBe(true);
  clock.t += 700;
  await ui.press('return');
  await settleUntil(() => !askUp(frameOf(ui)));
  await settleUntil(() => frameOf(ui).includes('Using it.'));
  // The strip was never closed: it is up again, its row intact.
  expect(stripUp(ui)).toBe(true);
  expect(frameOf(ui)).toContain('wqc-do-it');
  a!.release();
  ui.app.unmount();
});

test('a question with no watch and no strip takes a key at once', async () => {
  const { ui, model } = await boot([{ mark: 'WQB' }], { main: QUESTION });
  await ask(ui, 'main go');
  await settleUntil(() => model.held);
  model.release();
  await settleUntil(() => askUp(frameOf(ui)));
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('Using it.'));
  expect(askUp(frameOf(ui))).toBe(false);
  ui.app.unmount();
});

// ---- the settings file's y/n (the session's own, asked by the host) ----

const settingsFile = () => path.join(hostStateDir(), 'config.local.json');
const SETTINGS = 'changed outside flow-assist';
function guardSettings() {
  fs.mkdirSync(hostStateDir(), { recursive: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  fs.writeFileSync(settingsFile(), '{}');
  loadConfig();
  guardConfigFiles();
}
function unguardSettings() {
  unguardConfigFiles();
  resetSessionConfig();
  fs.rmSync(settingsFile(), { force: true });
  fs.rmSync(acceptedConfigPath(), { force: true });
  for (const f of fs.readdirSync(hostStateDir())) if (f.includes('.rejected-')) fs.rmSync(path.join(hostStateDir(), f));
}
const HELD_MAIN = [[{ hold: true as const }, { tool: 'datetime', args: {} }], [{ text: 'main done' }]];

test('the settings file\'s y/n ends a watch: a y inside the pause creates the child\'s file in no case, and after it only the setting is applied', async () => {
  guardSettings();
  try {
    const root = tmpRoot();
    const file = path.join(root, 'PONE.txt');
    const { children: [a], ui, model } = await boot([{ mark: 'PONE', script: asks('PONE', file) }], { root, main: HELD_MAIN });
    await ask(ui, '/subagent PONE do it');
    await settleUntil(() => a!.held);
    await ask(ui, 'main go');
    await settleUntil(() => model.held);
    await started(ui, 'pone-do-it');
    await watchFromStrip(ui);
    expect(watching(ui)).toBe(true);
    a!.release();
    await settleUntil(() => frameOf(ui).includes(BLOCK));
    clock.t += 5000;
    fs.writeFileSync(settingsFile(), '{"shell":{"autoRun":true}}');
    model.release();
    await settleUntil(() => frameOf(ui).includes(SETTINGS));
    expect(watching(ui)).toBe(false);
    expect(frameOf(ui)).toContain('apply? (y/n)');
    expect(frameOf(ui)).not.toContain(BLOCK);
    clock.t += 50;
    await ui.press('y');
    await settle(6);
    expect(fs.existsSync(file)).toBe(false);
    expect(frameOf(ui)).toContain(SETTINGS);
    clock.t += 700;
    await ui.press('y');
    await settleUntil(() => frameOf(ui).includes('Applied config.local.json'));
    expect(fs.existsSync(file)).toBe(false);
    ui.app.unmount();
  } finally { unguardSettings(); }
});

test('with the settings file\'s y/n up after a watch, x and y inside the pause stop nothing', async () => {
  guardSettings();
  try {
    const { children: [a], ui, model } = await boot([{ mark: 'PTWO' }], { main: HELD_MAIN });
    await ask(ui, '/subagent PTWO do it');
    await settleUntil(() => a!.held);
    await ask(ui, 'main go');
    await settleUntil(() => model.held);
    await started(ui, 'ptwo-do-it');
    await watchFromStrip(ui);
    expect(watching(ui)).toBe(true);
    clock.t += 5000;
    fs.writeFileSync(settingsFile(), '{"shell":{"autoRun":true}}');
    model.release();
    await settleUntil(() => frameOf(ui).includes(SETTINGS));
    expect(watching(ui)).toBe(false);
    clock.t += 50;
    await ui.press('x');
    await ui.press('y');
    await settle(6);
    expect(frameOf(ui)).not.toContain('stopped');
    expect(frameOf(ui)).toContain(SETTINGS);
    expect(a!.held).toBe(true);
    a!.release();
    ui.app.unmount();
  } finally { unguardSettings(); }
});

// ---- the corners ----

test('x, y on a watched node that has not begun pauses it where it is, and the watch stays', async () => {
  const { children, ui } = await boot([{ mark: 'QAA' }, { mark: 'QBB' }, { mark: 'QCC' }, { mark: 'QDD' }]);
  for (const m of ['QAA', 'QBB', 'QCC', 'QDD']) await ask(ui, `/subagent ${m} go`);
  await settleUntil(() => children.slice(0, 3).every((c) => c.held));
  await settleUntil(() => frameOf(ui).includes('qdd-go'));
  // The strip lists all four in the tree's order, the queued one too: its row is the
  // fourth, and ⏎ on it watches the node.
  for (let i = 0; i < 4; i++) await ui.press('down');
  await settleUntil(() => stripUp(ui));
  expect(frameOf(ui)).toContain('qdd-go');
  expect(frameOf(ui)).toContain('queued');
  await ui.press('return');
  await settle(4);
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · qdd-go');
  expect(frameOf(ui)).toContain('○ queued');
  await ui.press('x');
  await ui.press('y');
  // A node whose turn never began sleeps from the stop; the watch goes on with it.
  await settleUntil(() => frameOf(ui).includes('◦ sleeping'));
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · qdd-go');
  expect(frameOf(ui)).toContain('x stop · Esc close');
  // A sleeping node is still a live one: x asks again.
  await ui.press('x');
  await settle(4);
  expect(frameOf(ui)).toContain('stop qdd-go');
  for (const c of children) c.release();
  ui.app.unmount();
});

test('the breadcrumb follows a task that keeps its child: it names both while the task sleeps, and stays', async () => {
  const { children: [outer, inner], ui } = await boot([
    { mark: 'OUTQ', script: [[{ hold: true as const }, { tool: 'subagent', args: { task: 'INNQ work', label: 'innq' } }], [{ hold: true as const }, { text: 'outer settled' }]] },
    { mark: 'INNQ', script: [[{ hold: true as const }, { text: 'inner step', tool: 'datetime', args: {} }], [{ hold: true as const }, { text: 'inner settled' }]] },
  ], { main: [[{ tool: 'subagent', args: { task: 'OUTQ go', label: 'outq-go' } }], [{ text: 'started' }]] });
  await ask(ui, 'run it');
  await settleUntil(() => outer!.held);
  outer!.release();
  await settleUntil(() => inner!.held);
  // The row is drawn by the work panel, which the first ↓ opens: the strip is what
  // says the children are there while the panel is closed.
  await settleUntil(() => frameOf(ui).includes('in background'));
  await ui.press('down');
  // The work panel draws the path, not the /status panel's `(task)` suffix.
  await settleUntil(() => frameOf(ui).includes('outq-go › innq'));
  await ui.press('down');
  await ui.press('return');
  await settle(4);
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · outq-go › innq');
  outer!.release();
  // The task sleeps with its answer and keeps its child: the breadcrumb goes on naming
  // both. (The hand-up of a task's live children is the close lifecycle's.)
  await settle(6);
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · outq-go › innq');
  inner!.release();
  await settleUntil(() => inner!.held);
  inner!.release();
  await settleUntil(() => frameOf(ui).includes('◦ sleeping'));
  expect(frameOf(ui)).toContain('╭─ ƒ Flow Assist (scripted) · outq-go › innq');
  ui.app.unmount();
});

test('a session\'s answer that arrives while watching counts as seen when its own y/n ends the watch', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-watch-seen-')));
  const own = path.join(dir, 'SEEN.txt');
  const { children: [a], ui, model, sessions } = await boot([{ mark: 'WATS' }], { main: [[{ hold: true as const }, { text: 'FIRST-ANSWER' }], [{ tool: 'run_command', args: { command: `touch ${own}` } }], [{ text: 'second done' }]] });
  await ask(ui, '/subagent WATS do it');
  await settleUntil(() => a!.held);
  await ask(ui, 'main go');
  await settleUntil(() => model.held);
  // Typed while the turn runs: it is queued, and its turn starts when the first one has answered.
  await ask(ui, 'second');
  await started(ui, 'wats-do-it');
  await watchFromStrip(ui);
  expect(watching(ui)).toBe(true);
  model.release();
  await settleUntil(() => frameOf(ui).includes('Confirm write: run_command'));
  expect(watching(ui)).toBe(false);
  await sleep(500);
  const s = answeredSession(sessions);
  expect(s?.answeredAt).toBeTruthy();
  expect((s?.seenAt ?? '') >= s!.answeredAt!).toBe(true);
  a!.release();
  ui.app.unmount();
});

test('a docked chat whose keys are the plugin\'s keeps its watch, and a key the plugin leaves untaken is not swallowed by the watch', async () => {
  const { children: [a], ui } = await boot([{ mark: 'WDK' }], { cols: 160, rows: 40, mode: 'panel' });
  await ask(ui, '/subagent WDK do it');
  await settleUntil(() => a!.held);
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Agents') && frameOf(ui).includes('wdk-do'));
  await ui.press('return');
  await settle(4);
  expect(watching(ui)).toBe(true);
  // The keyboard goes to the plugin; the chat stays open beside it with its watch.
  ui.backend.press({ name: ']', ctrl: true });
  await settle(4);
  expect(host.current.store.chat.focus).toBe('plugin');
  expect(watching(ui)).toBe(true);
  // The host's command line opens on a key nobody above it took.
  await ui.press(':');
  await settle(4);
  expect(frameOf(ui)).toMatch(/^\s*:/m);
  expect(watching(ui)).toBe(true);
  a!.release();
  ui.app.unmount();
});

test('with the stop question up, y or n with ctrl or meta answers nothing; the question stays and the node runs on', async () => {
  const { children: [a], ui } = await oneHeld('WCM');
  await watchFromStrip(ui);
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop wcm-do-it? y yes · n no');
  ui.backend.press({ name: 'y', ctrl: true });
  ui.backend.press({ name: 'y', meta: true });
  await settle(6);
  expect(frameOf(ui)).toContain('stop wcm-do-it? y yes · n no');
  expect(frameOf(ui)).not.toContain('ended:');
  expect(a!.held).toBe(true);
  a!.release();
  ui.app.unmount();
});

test('a stop question up when the task goes idle stands: y pauses it and the hint row returns', async () => {
  const { children: [a], ui } = await oneHeldTask('WQE');
  await watchFromStrip(ui);
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop wqe-do-it? y yes · n no');
  a!.release();
  await settleUntil(() => a!.held);
  a!.release();
  // The task sleeps with its answer and stays watched: the stop question stands over it.
  await settle(6);
  expect(frameOf(ui)).toContain('stop wqe-do-it? y yes · n no');
  await ui.press('y');
  await settle(6);
  expect(frameOf(ui)).not.toContain('stop wqe-do-it?');
  expect(frameOf(ui)).toContain('x stop · Esc close');
  ui.app.unmount();
});

test('in /status ⏎ under a stop question starts no watch', async () => {
  const { children: [a, b], ui } = await boot([{ mark: 'PQA' }, { mark: 'PQB' }]);
  await ask(ui, '/subagent PQA go');
  await ask(ui, '/subagent PQB go');
  await settleUntil(() => a!.held && b!.held);
  await ask(ui, '/status');
  await settleUntil(() => frameOf(ui).includes('Flow Assist · Agents') && frameOf(ui).includes('pqb-go'));
  await ui.press('down');
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop pqb-go? y yes · n no');
  await ui.press('return');
  await settle(4);
  // The panel's own title also opens `╭─ ƒ Flow Assist`: the watch's hint row is what tells.
  expect(frameOf(ui)).not.toContain('Esc back');
  expect(frameOf(ui)).toContain('Flow Assist · Agents');
  expect(frameOf(ui)).toContain('stop pqb-go? y yes · n no');
  a!.release();
  b!.release();
  ui.app.unmount();
});

test('a watched working child ticks its state line with no key pressed, and holds still once the watch ends', async () => {
  // Every React commit the app makes, from the frame meter: a tick is a commit with no key
  // pressed, so the count tells the timer is running and then that it stopped.
  const meter = createFrameMeter();
  let commits = 0;
  const f = meter.frame;
  meter.frame = (st) => { commits += st.commits; f(st); };
  const { ui } = await oneHeld('WATW', { frameMeter: meter });
  await watchFromStrip(ui);
  expect(watching(ui)).toBe(true);
  const stateLine = () => rowsOf(ui).find((l) => /⚙ \S.*· \S+…/.test(l)) ?? '';
  expect(stateLine()).not.toBe('');
  // While the watch lives and the child works, the 600 ms tick redraws on its own: commits
  // land and the state line's seconds move across waits with no key pressed.
  const before = commits;
  let moved = false;
  let prev = stateLine();
  for (let i = 0; i < 4 && !moved; i++) {
    await sleep(700);
    const next = stateLine();
    moved = next !== prev;
    prev = next;
  }
  expect(moved).toBe(true);
  expect(commits).toBeGreaterThan(before);
  expect(frameOf(ui)).toMatch(/⚙ \S.*x stop · Esc close/);
  // Esc ends the watch: the tick stops, so no commit lands and the frame holds still across
  // a wait with no key pressed. The Esc's own redraw lands first; the wait after it is
  // longer than two ticks, so a timer left running would be seen.
  await ui.press('escape');
  await settle(4);
  await sleep(400);
  const afterEsc = commits;
  const first = frameOf(ui);
  await sleep(1500);
  expect(commits).toBe(afterEsc);
  expect(frameOf(ui)).toBe(first);
  ui.app.unmount();
});

test('Ctrl+C in a watch does not stop the session\'s turn: it arms the exit, and a second one exits', async () => {
  const { children: [a], ui, model } = await boot([{ mark: 'WCC' }], { main: [[{ hold: true as const }, { text: 'main answer' }]] });
  await ask(ui, '/subagent WCC do it');
  await settleUntil(() => a!.held);
  await ask(ui, 'main go');
  await settleUntil(() => model.held);
  await started(ui, 'wcc-do-it');
  await watchFromStrip(ui);
  expect(watching(ui)).toBe(true);
  const consumed = ui.backend.press({ name: 'c', ctrl: true });
  await settle(6);
  expect(consumed).toBe(true);
  expect(ui.exits()).toBe(0);
  ui.backend.press({ name: 'c', ctrl: true });
  await settle(6);
  expect(ui.exits()).toBe(1);
  // The turn was never stopped: it goes on to its answer.
  model.release();
  await settleUntil(() => !model.held);
  await settle(10);
  await ui.press('escape');
  await settle(4);
  expect(frameOf(ui)).toContain('main answer');
  expect(frameOf(ui)).not.toContain('stopped (^c)');
  a!.release();
  ui.app.unmount();
});
