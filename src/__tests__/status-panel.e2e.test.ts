// `/status`: the conversation's whole tree — live subagents and tasks in tree order, then the
// ones that ended — in the conversation's place (ask-children-spec.md (agent tree)). Its
// cursor, the stop question and the keys are the panel's own. The real app on the scripted
// model; a child is held with `{ hold: true as const }` until the test lets it go.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askClock } from '../assistant/child-ask-guard.ts';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil, type Turn } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const realNow = askClock.now;
const clock = { t: 10_000 };
afterEach(() => { globalThis.fetch = realFetch; askClock.now = realNow; });

type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
const rowsOf = (ui: UI) => frameOf(ui).split('\n');
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
const rowAt = (ui: UI, text: string) => rowsOf(ui).findIndex((r) => r.includes(text));
const BLOCK = 'Confirm write: run_command';
const boards = (make: any) => [make('boards', { name: 'boards', keycaps: () => ['c card'], components: { view: (api: any) => function View() { return api.ui.h(api.ui.Text, null, 'BOARD-SURFACE'); } } })];

// A booted chat with one scripted child per mark. `hold`: the child waits before it acts;
// `writes`: it then asks for a write, else it just answers. The chat docks on the right of
// a terminal 60 columns wider: the `/agents` panel draws in the chat's place, and its
// rows need the width for a stop question to stand whole (a narrow row's text column is
// half the row and cuts it). The 60 columns on the left are the guest board's and the
// line a toast draws on — a chat with the whole terminal covers that line, and these
// tests read the notices there.
async function boot(marks: { mark: string; writes?: boolean; script?: Turn[]; usage?: { prompt_tokens: number; completion_tokens: number } }[], opts: { main?: Turn[] } = {}) {
  clock.t = 10_000;
  askClock.now = () => clock.t;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-agents-')));
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-agents-s-'));
  const model = new ScriptedModel();
  const children = marks.map(({ mark, writes, script, usage }) => {
    const child = model.when((req) => firstUser(req).includes(mark));
    if (usage) child.usage = usage;
    if (script) child.script(...script);
    else child.script([{ hold: true as const }, ...(writes ? [{ tool: 'run_command', args: { command: `touch ${path.join(root, `${mark}.txt`)}` } }] : [])] as Turn, [{ text: `${mark} settled` }]);
    return child;
  });
  if (opts.main) model.script(...opts.main);
  const ui = await bootApp(model, 200, 34, boards as never, { sessions: { dir: sessions }, shell: { roots: [root] }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false }, plugins: { assistant: { mode: 'panel', panel: { side: 'right', size: 80 } } } }, { toastMs: 10_000 });
  await ui.press('F');
  return { children, ui, model, root, sessions };
}

const journalOf = (sessions: string) => {
  const out: string[] = [];
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (f.endsWith('.log.jsonl')) out.push(fs.readFileSync(f, 'utf8')); } };
  walk(sessions);
  return out.join('\n');
};
async function twoHeld() {
  const b = await boot([{ mark: 'AAA' }, { mark: 'BBB' }]);
  await ask(b.ui, '/subagent AAA go');
  await ask(b.ui, '/subagent BBB go');
  await settleUntil(() => b.children[0]!.held && b.children[1]!.held);
  return b;
}

// ── /status (ask-children-spec.md (agent tree))
const panelOpen = (ui: UI) => frameOf(ui).includes('Flow Assist · Agents');

test('/status with nothing to show says so, and Esc closes it', async () => {
  const { ui } = await boot([{ mark: 'AAA' }]);
  await ask(ui, '/status');
  await settleUntil(() => panelOpen(ui));
  expect(frameOf(ui)).toContain('no subagents here');
  await ui.press('escape');
  expect(panelOpen(ui)).toBe(false);
  ui.app.unmount();
});

test('/status lists live nodes in tree order with their time (a subagent that answered among them, sleeping), and a stopped one stays among them', async () => {
  const { children: [outer, inner, other], ui } = await boot([
    { mark: 'OUTER', script: [[{ hold: true as const }, { tool: 'subagent', args: { task: 'INNER work', label: 'inner' } }], [{ hold: true as const }, { text: 'outer settled' }]] },
    { mark: 'INNER' },
    { mark: 'OTHER' },
  ]);
  await ask(ui, '/subagent OUTER go');
  await settleUntil(() => outer!.held);
  outer!.release();
  await settleUntil(() => inner!.held);
  await ask(ui, '/subagent OTHER go');
  await settleUntil(() => other!.held);
  await ask(ui, '/status');
  await settleUntil(() => panelOpen(ui) && frameOf(ui).includes('inner (task)'));
  const rows = rowsOf(ui);
  const at = (t: string) => rows.findIndex((r) => r.includes(t));
  expect(at('outer-go')).toBeLessThan(at('inner (task)'));
  expect(at('inner (task)')).toBeLessThan(at('other-go'));
  expect(rows[at('inner (task)')]!.indexOf('inner')).toBe(rows[at('outer-go')]!.indexOf('outer-go') + 2);
  expect(rows[at('other-go')]).toMatch(/(<1s|\d+s)/);
  // A subagent that answered stays among the live ones, sleeping; stopped, it sleeps there —
  // its row stays where the tree has it.
  other!.release();
  await settleUntil(() => rowsOf(ui).some((r) => /other-go.*sleeping/.test(r)));
  await ui.press('down'); await ui.press('down'); await ui.press('down');
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop other-go? y yes · n no');
  await ui.press('y');
  await settle(6);
  const after = rowsOf(ui);
  expect(after.some((r) => /other-go.*sleeping/.test(r))).toBe(true);
  expect(after.some((r) => /other-go.*stopped/.test(r))).toBe(false);
  expect(after.findIndex((r) => r.includes('other-go'))).toBe(at('other-go'));
  // A stopped node is still a live row: x asks again and n keeps it. (X's refusal on a
  // row of a node that ENDED comes with the close lifecycle's ended rows.)
  await ui.press('down'); await ui.press('down'); await ui.press('down');
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop other-go? y yes · n no');
  await ui.press('n');
  expect(frameOf(ui)).not.toContain('y yes · n no');
  inner!.release();
  await ui.press('escape');
  outer!.release();
  ui.app.unmount();
});

test('in /status x asks in place of the row and y stops the node as the person; n and Esc keep it', async () => {
  const { children: [a, b], ui, sessions } = await boot([{ mark: 'AAA' }, { mark: 'BBB' }]);
  await ask(ui, '/subagent AAA go');
  await ask(ui, '/subagent BBB go');
  await settleUntil(() => a!.held && b!.held);
  await ask(ui, '/status');
  await settleUntil(() => panelOpen(ui) && frameOf(ui).includes('bbb-go'));
  await ui.press('down');
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop bbb-go? y yes · n no');
  expect(frameOf(ui)).not.toContain('⚙ bbb-go');
  await ui.press('n');
  expect(frameOf(ui)).not.toContain('y yes · n no');
  expect(frameOf(ui)).toContain('⚙ bbb-go');
  // A y with no question stops nothing.
  await ui.press('y');
  await settle(4);
  expect(frameOf(ui)).toContain('⚙ bbb-go');
  await ui.press('x');
  await ui.press('y');
  await settleUntil(() => rowsOf(ui).some((r) => /bbb-go.*stopped/.test(r)));
  expect(rowsOf(ui).some((r) => /bbb-go.*stopped/.test(r))).toBe(true);
  expect(frameOf(ui)).toContain('⚙ aaa-go');
  expect(journalOf(sessions)).toContain('"stoppedBy":"person"');
  a!.release();
  ui.app.unmount();
});

test('the /status cursor stays on its node when an earlier node ends', async () => {
  const { children: [a, b, c], ui } = await boot([{ mark: 'AAA' }, { mark: 'BBB' }, { mark: 'CCC' }]);
  await ask(ui, '/subagent AAA go');
  await ask(ui, '/subagent BBB go');
  await ask(ui, '/subagent CCC go');
  await settleUntil(() => a!.held && b!.held && c!.held);
  await ask(ui, '/status');
  await settleUntil(() => panelOpen(ui) && frameOf(ui).includes('ccc-go'));
  await ui.press('down'); await ui.press('down');
  a!.release();
  await settleUntil(() => rowsOf(ui).some((r) => /aaa-go.*done/.test(r)));
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop ccc-go? y yes · n no');
  await ui.press('n');
  b!.release(); c!.release();
  ui.app.unmount();
});

test('with a child waiting for a y/n and /status open, y answers nothing and the block is not drawn', async () => {
  const { children: [stay, w], ui, root } = await boot([{ mark: 'STAY' }, { mark: 'ASKW', writes: true }]);
  await ask(ui, '/subagent STAY go');
  await ask(ui, '/subagent ASKW go');
  await settleUntil(() => stay!.held && w!.held);
  await ask(ui, '/status');
  await settleUntil(() => panelOpen(ui));
  w!.release();
  await settleUntil(() => frameOf(ui).includes('waiting for a y/n'));
  expect(frameOf(ui)).not.toContain(BLOCK);
  clock.t += 700;
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(path.join(root, 'ASKW.txt'))).toBe(false);
  expect(frameOf(ui)).not.toContain(BLOCK);
  // Closed, the block comes back, armed afresh.
  await ui.press('escape');
  await settleUntil(() => frameOf(ui).includes(BLOCK));
  expect(frameOf(ui)).toContain(BLOCK);
  clock.t += 100;
  await ui.press('backspace');
  clock.t += 700;
  await ui.press('y');
  await settleUntil(() => fs.existsSync(path.join(root, 'ASKW.txt')));
  expect(fs.existsSync(path.join(root, 'ASKW.txt'))).toBe(true);
  stay!.release();
  ui.app.unmount();
});

test('in /status the question about a node that goes idle stays: y pauses it, and the hint and x come back', async () => {
  const { children: [a, b], ui } = await boot([{ mark: 'AAA' }, { mark: 'BBB' }]);
  await ask(ui, '/subagent AAA go');
  await ask(ui, '/subagent BBB go');
  await settleUntil(() => a!.held && b!.held);
  await ask(ui, '/status');
  await settleUntil(() => panelOpen(ui) && frameOf(ui).includes('bbb-go'));
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop aaa-go? y yes · n no');
  a!.release();
  await settleUntil(() => rowsOf(ui).some((r) => /aaa-go.*sleeping/.test(r)) || frameOf(ui).includes('stop aaa-go? y yes'));
  await settle(6);
  expect(frameOf(ui)).toContain('stop aaa-go? y yes · n no');
  await ui.press('y');
  // The stop pauses the node where it stands: its row stays a live one, and the question
  // is answered and gone.
  await settle(6);
  expect(rowsOf(ui).some((r) => /aaa-go.*sleeping/.test(r))).toBe(true);
  expect(rowsOf(ui).some((r) => /aaa-go.*stopped/.test(r))).toBe(false);
  expect(frameOf(ui)).not.toContain('y yes · n no');
  expect(frameOf(ui)).toContain('x stop');
  // The cursor's row is its own again after the pause: down names the node below it.
  await ui.press('down');
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop bbb-go? y yes · n no');
  await ui.press('n');
  b!.release();
  ui.app.unmount();
});

test('in /status the question about a task that goes idle stands: y pauses it, and the hint and x come back', async () => {
  const { children: [t, b], ui } = await boot([{ mark: 'TSKA' }, { mark: 'BBB' }], { main: [[{ tool: 'subagent', args: { task: 'TSKA go', label: 'tska-go' } }], [{ text: 'started' }]] });
  await ask(ui, 'run it');
  await ask(ui, '/subagent BBB go');
  await settleUntil(() => t!.held && b!.held);
  await ask(ui, '/status');
  await settleUntil(() => panelOpen(ui) && frameOf(ui).includes('bbb-go'));
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop tska-go');
  t!.release();
  // The task sleeps after its answer and stays a live row: the question drawn over its
  // row stands while nobody ends the node.
  await settle(6);
  expect(frameOf(ui)).toContain('stop tska-go');
  expect(frameOf(ui)).toContain('y yes · n no');
  await ui.press('y');
  await settleUntil(() => rowsOf(ui).some((r) => /tska-go.*(sleeping|answered)/.test(r)));
  expect(frameOf(ui)).not.toContain('y yes · n no');
  expect(frameOf(ui)).toContain('x stop');
  b!.release();
  ui.app.unmount();
});

test("a child that sleeps after its run rests: the listings fold it, a and list all reach it, a stop draws it again", async () => {
  const { children: [t], ui } = await boot(
    [{ mark: 'TSKB', usage: { prompt_tokens: 40, completion_tokens: 2 }, script: [[{ hold: true as const }, { text: 'tskb settled' }]] }],
    { main: [[{ tool: 'subagent', args: { task: 'TSKB go', label: 'tskb-go' } }], [{ text: 'started' }]] },
  );
  await ask(ui, 'run it');
  await settleUntil(() => t!.held);
  // The turn runs while the child is held: its run has time and tokens on the clock.
  await new Promise((r) => setTimeout(r, 1_200));
  t!.release();
  await settleUntil(() => !t!.held);
  // The delivered child rests: the /status panel folds it behind the summary line.
  await ask(ui, '/status');
  await settleUntil(() => panelOpen(ui) && frameOf(ui).includes('◦ 1 children resting — a shows them'));
  expect(rowsOf(ui).some((r) => /tskb-go \(task\)/.test(r))).toBe(false);
  // `a` shows them: the row's detail is its state and nothing invented — the duration and
  // the tokens an END reports draw on an ended row, and the ended ones come with the close
  // lifecycle.
  await ui.press('a');
  await settleUntil(() => rowsOf(ui).some((r) => /tskb-go \(task\)/.test(r)));
  const row = rowsOf(ui).find((r) => /tskb-go \(task\)/.test(r))!;
  expect(row).toMatch(/(sleeping|answered)/);
  expect(row).not.toContain('done ·');
  expect(row).not.toContain('<1s');
  expect(row).not.toContain('tokens');
  // A stop question armed on the row keeps it visible: folding again draws the question,
  // never the summary line over it.
  await ui.press('x');
  await settleUntil(() => frameOf(ui).includes('stop tskb-go? y yes · n no'));
  await ui.press('a');
  await settle(4);
  expect(frameOf(ui)).toContain('stop tskb-go? y yes · n no');
  expect(frameOf(ui)).not.toContain('children resting');
  await ui.press('n');
  await ui.press('escape');
  await settle(4);
  // The listing folds the same way: bare /subagent says the resting line, `list all`
  // draws the row with its state.
  await ask(ui, '/subagent');
  await settleUntil(() => frameOf(ui).includes('◦ 1 children resting — list all to show them'));
  expect(frameOf(ui)).not.toContain('tskb-go (task) ·');
  await ask(ui, '/subagent list all');
  await settleUntil(() => !!frameOf(ui).split('\n').join(' ').match(/tskb-go \(task\) · (sleeping|answered)/));
  // The person's stop ends the rest — a pause is the last turn end and it did not answer —
  // so the row shows again behind no key and no flag.
  await ask(ui, '/subagent stop tskb-go');
  await settle(4);
  await ask(ui, '/status');
  await settleUntil(() => panelOpen(ui) && rowsOf(ui).some((r) => /tskb-go \(task\)/.test(r)));
  expect(rowsOf(ui).find((r) => /tskb-go \(task\)/.test(r))).toMatch(/sleeping/);
  ui.app.unmount();
});

test('a y in /status with no question stops nothing, and Ctrl+Y with a question up stops nothing', async () => {
  const { children: [a, b], ui } = await twoHeld();
  await ask(ui, '/status');
  await settleUntil(() => panelOpen(ui) && frameOf(ui).includes('bbb-go'));
  await ui.press('y');
  await settle(4);
  expect(frameOf(ui)).not.toMatch(/(aaa|bbb)-go stopped/);
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop aaa-go? y yes · n no');
  ui.backend.press({ name: 'y', ctrl: true });
  await settle(4);
  expect(frameOf(ui)).not.toMatch(/(aaa|bbb)-go stopped/);
  expect(frameOf(ui)).toContain('stop aaa-go? y yes · n no');
  await ui.press('n');
  a!.release(); b!.release();
  ui.app.unmount();
});

test('in /status x, ↓, y stops nothing: the question is for the row it was asked on', async () => {
  const { children: [a, b], ui } = await twoHeld();
  await ask(ui, '/status');
  await settleUntil(() => panelOpen(ui) && frameOf(ui).includes('bbb-go'));
  await ui.press('x');
  await ui.press('down');
  await ui.press('y');
  await settle(4);
  expect(frameOf(ui)).not.toMatch(/(aaa|bbb)-go.*stopped/);
  expect(frameOf(ui)).toContain('⚙ aaa-go');
  expect(frameOf(ui)).toContain('⚙ bbb-go');
  a!.release(); b!.release();
  ui.app.unmount();
});

test('a click in /status after ↑/↓ puts the cursor on the clicked row', async () => {
  const { children: [a, b], ui } = await twoHeld();
  await ask(ui, '/status');
  await settleUntil(() => panelOpen(ui) && frameOf(ui).includes('bbb-go'));
  await ui.press('down');
  const y = rowAt(ui, 'aaa-go');
  // The click lands on the row itself: the name cell of `aaa-go`, where the panel
  // draws it in its docked place on the right.
  const x = rowsOf(ui)[y]!.indexOf('aaa-go');
  ui.backend.mouse('down', x, y);
  ui.backend.mouse('up', x, y);
  await settle(6);
  await ui.press('x');
  expect(frameOf(ui)).toContain('stop aaa-go? y yes · n no');
  await ui.press('n');
  a!.release(); b!.release();
  ui.app.unmount();
});

test('a list at its end stays at its end when a row appears and when it leaves', async () => {
  const lines = Array.from({ length: 14 }, (_, i) => `- answer line ${String(i + 1).padStart(2, '0')}`).join('\n');
  const { children: [a], ui } = await boot([{ mark: 'AAA' }], { main: [[{ text: lines }]] });
  await ask(ui, 'print them');
  await settleUntil(() => frameOf(ui).includes('answer line 14'));
  const last = () => rowAt(ui, 'answer line 14');
  expect(last()).toBeGreaterThan(0);
  // The row the subagent's start appends leaves the list at its end.
  await ask(ui, '/subagent AAA go');
  await settleUntil(() => a!.held && frameOf(ui).includes('subagent «aaa-go» started'), 400, 'the subagent row to appear');
  expect(frameOf(ui)).toContain('answer line 14');
  // So does the row its end appends, under the last of the answer.
  a!.release();
  await settleUntil(() => frameOf(ui).includes('◆ aaa-go finished:'));
  expect(frameOf(ui)).toContain('answer line 14');
  expect(rowAt(ui, '◆ aaa-go finished:')).toBeGreaterThan(last());
  ui.app.unmount();
});
