// The work picker (`/work`, its `work` key and `↓` on an empty field): the session's live
// subagents and background shells as a bottom strip, one tab each (docs/usage.md). Enter
// opens what is under the cursor — a subagent's watch, a shell's output in the pager —
// and ctrl+d twice stops a subagent or kills a shell: the first press arms the row and
// the question stands in its place. The picker is one-shot: Esc closes it back to the
// chat. The real app on the scripted model; the pause before a parked request takes the
// keyboard is read from `askClock`, which the tests move.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askClock } from '../assistant/child-ask-guard.ts';
import { hostStateDir } from '../config/load.ts';
import { keyGlyph } from '../playback/keys.ts';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil, type Turn } from './helpers/scripted';
import { closeStrip, openStrip, stripRows, stripText, stripUp } from './helpers/work-panel';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const realNow = askClock.now;
const clock = { t: 10_000 };
afterEach(() => {
  globalThis.fetch = realFetch;
  askClock.now = realNow;
  // The app is unmounted, not exited, so the shells it still holds are ended here: the
  // host's state file lists the groups this process started.
  try {
    const entries = JSON.parse(fs.readFileSync(path.join(hostStateDir(), 'shell-jobs.json'), 'utf8')) as { jobs?: { owner: number; pgid: number }[] };
    for (const e of entries.jobs ?? []) if (e.owner === process.pid) { try { process.kill(-e.pgid, 'SIGKILL'); } catch { /* gone */ } }
  } catch { /* no state file */ }
});

type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
const rowsOf = (ui: UI) => frameOf(ui).split('\n');
const pause = () => { clock.t += 700; };
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
// The tool results a request carried — what a subagent's answer reached it as.
const results = (req: { messages: { role: string; content?: unknown }[] } | undefined): string[] =>
  (req?.messages ?? []).filter((m) => m.role === 'tool').map((m) => String(m.content).replace(/^OK: /, '').replace(/\n\[call id: [^\]\n]*\]$/, ''));

// A subagent the person starts: held at its first step, then its request of the kind.
// `outer` starts a task of its own (`beta one`) whose first command asks the person y/n —
// a request parked BELOW the subagent; `quiet` starts one that just answers (`gamma one`),
// so it ends by itself while anything is looking at it; `tree` starts a task (`delta`) and
// stays at work, so the subtree it started is still below it when a stop is asked.
const labelOf = (mark: string) => `${mark.toLowerCase()}-go`;
const QUIET_TASK = 'gamma one';
const TREE_TASK = 'delta';
interface Kid { mark: string; kind: 'run' | 'ask' | 'outer' | 'quiet' | 'tree' | 'sleep' }
// `sleep`: a child whose one turn answers and ends, so it rests — the row the strip folds.
const requestOf = (kid: Kid, root: string) => (kid.kind === 'sleep'
  ? { text: `${kid.mark} settled` }
  : kid.kind === 'ask'
  ? { tool: 'ask_parent', args: { question: `Q-${kid.mark}?` } }
  : kid.kind === 'outer'
    ? { tool: 'subagent', args: { task: 'beta one' } }
    : kid.kind === 'quiet'
      ? { tool: 'subagent', args: { task: QUIET_TASK } }
      : kid.kind === 'tree'
        ? { tool: 'subagent', args: { task: TREE_TASK } }
        : { tool: 'run_command', args: { command: `touch ${path.join(root, `${kid.mark}.txt`)}` } });
const scriptOf = (kid: Kid, root: string): Turn[] => kid.kind === 'sleep'
  ? [[{ hold: true as const }, { text: `${kid.mark} settled` }]]
  : [
    [{ hold: true as const }, requestOf(kid, root)],
    kid.kind === 'tree' ? [{ hold: true as const }] : [{ text: `${kid.mark} settled` }],
  ];
// The task `outer`'s subagent tool starts: matched by the task text in its prompt. Its
// first step asks the person to approve a command.
const TASK_TURN = (root: string): Turn[] => [[{ hold: true as const }, { tool: 'run_command', args: { command: `touch ${path.join(root, 'beta.txt')}` } }], [{ text: 'BETA settled' }]];

interface Rig { ui: UI; children: ScriptedModel[]; kids: Kid[]; sessions: string }
async function boot(kids: Kid[] = [], opts: { cols?: number; rows?: number } = {}): Promise<Rig> {
  clock.t = 10_000;
  askClock.now = () => clock.t;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-workpicker-')));
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-workpicker-s-'));
  const model = new ScriptedModel();
  const children = kids.map((kid) => {
    const child = model.when((req) => firstUser(req).includes(kid.mark));
    child.script(...scriptOf(kid, root));
    return child;
  });
  if (kids.some((k) => k.kind === 'outer')) {
    const task = model.when((req) => firstUser(req).includes('beta one'));
    task.script(...TASK_TURN(root));
    children.push(task);
  }
  if (kids.some((k) => k.kind === 'quiet')) {
    const task = model.when((req) => firstUser(req).includes(QUIET_TASK));
    task.script([{ hold: true as const }, { text: 'QUIET settled' }]);
    children.push(task);
  }
  if (kids.some((k) => k.kind === 'tree')) {
    const task = model.when((req) => firstUser(req).includes(TREE_TASK));
    task.script([{ hold: true as const }, { text: 'TREE settled' }]);
    children.push(task);
  }
  // A wide terminal with the chat docked on the right: a chat with the whole terminal
  // covers the line a toast draws on, and `shell` reads the job start's toast on it. The
  // panel takes half the width — room for the strip's hint on one row — and the rest of
  // the terminal is the toast line's.
  const ui = await bootApp(model, opts.cols ?? 200, opts.rows ?? 34, undefined, {
    sessions: { dir: sessions },
    shell: { roots: [root] },
    ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false },
    plugins: { assistant: { mode: 'panel', panel: { side: 'right', size: 50 } } },
  }, { toastMs: 10_000 });
  return { ui, children, kids, sessions };
}
const spawn = async (rig: Rig, i: number) => {
  await ask(rig.ui, `/subagent ${rig.kids[i]!.mark} go`);
  await settleUntil(() => rig.children[i]!.held);
};
const released = async (rig: Rig, i: number) => {
  rig.children[i]!.release();
  await settleUntil(() => rig.children[i]!.requests.length >= 1 && !rig.children[i]!.held);
  await settle(10);
};
// A background job's start is the toast: no row of it stands under the field any more, and
// the strip is where it is read.
const shell = async (ui: UI, line: string, id: string) => {
  await ui.type('!');
  await ui.type(line);
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes(`${id} started in the background`));
};
// The capital opens the picker wherever the chat does not have the keyboard: Esc Esc
// closes the chat, and `J` brings it back with the picker up in it.
const openByKey = async (ui: UI) => {
  await ui.press('escape', 'escape');
  await ui.press('J');
  await settleUntil(() => stripUp(ui));
};
const openByCommand = async (ui: UI) => {
  await ask(ui, '/work');
  await settleUntil(() => stripUp(ui));
};
// The panel is up; `panelUp` reads the frame, never a state the key set.
const panelUp = (ui: UI) => stripUp(ui);
const fieldRow = (ui: UI) => rowsOf(ui).findLastIndex((r) => r.includes('❯ '));
// The strip's hint row: the last row inside the chat frame, over the bottom border.
const hintOf = (ui: UI) => stripText(ui).split('\n').at(-1) ?? '';
// The row the cursor is on is the one with the panel's mark in front — a frame alone says
// it, as a person sees it. Read through `stripText`: the chat above the strip says the
// same names, and its `❯ ` field row would otherwise satisfy the mark.
const marked = (ui: UI, text: string) => stripText(ui).split('\n').some((r) => r.includes(`› ${text}`));
// The style of the cell where `text` starts: the current tab is drawn inverse, so only a
// frame's cells can tell which one it is.
function styleAt(ui: UI, text: string) {
  const rows = rowsOf(ui);
  const y = rows.findIndex((r) => r.includes(text));
  if (y < 0) throw new Error(`"${text}" is not on screen:\n${frameOf(ui)}`);
  const buffer = (ui.backend as unknown as { lastBuffer: { get(x: number, y: number): { style: { inverse?: boolean; dim?: boolean } } } | null }).lastBuffer;
  return buffer!.get(rows[y]!.indexOf(text), y).style;
}
// Every journal under a sessions directory, joined: what a child's stop recorded.
const journalOf = (sessions: string) => {
  const out: string[] = [];
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (f.endsWith('.log.jsonl')) out.push(fs.readFileSync(f, 'utf8')); } };
  walk(sessions);
  return out.join('\n');
};

test('a down-arrow on an empty field opens the work panel', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await shell(rig.ui, 'echo up; sleep 60 &', 'sh-1');
  expect(panelUp(rig.ui)).toBe(false);
  // Nothing typed: ↓ is the door.
  await rig.ui.press('down');
  await settleUntil(() => panelUp(rig.ui));
  expect(panelUp(rig.ui)).toBe(true);
  expect(frameOf(rig.ui)).toContain('⏎ open');
  await rig.ui.press('escape');
  await settleUntil(() => !panelUp(rig.ui));
  expect(panelUp(rig.ui)).toBe(false);
  // The accepted edge: a walk through the history and back to the empty line leaves ↓
  // the door's — one more opens the panel.
  await rig.ui.press('up', 'up');
  await settle(2);
  await rig.ui.press('down', 'down');
  await settle(2);
  expect(rowsOf(rig.ui)[fieldRow(rig.ui)]).not.toContain('/subagent');
  expect(panelUp(rig.ui)).toBe(false);
  await rig.ui.press('down');
  await settleUntil(() => panelUp(rig.ui));
  expect(panelUp(rig.ui)).toBe(true);
  rig.ui.app.unmount();
}, 20_000);

test('↑ on the first row closes the strip; a deeper ↑ only moves; Esc closes anywhere', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }, { mark: 'ALK', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await spawn(rig, 1);
  // ↓ opens the strip on its first row of two, and the hint names the way out there: ↑
  // closes, ↓ picks.
  await openStrip(rig.ui);
  expect(marked(rig.ui, 'hyn-go')).toBe(true);
  expect(hintOf(rig.ui)).toContain(`${keyGlyph('up')} close · ${keyGlyph('down')} pick`);
  // ↑ on that row is the way out: the frame is gone and the chat's field has the keys.
  await rig.ui.press('up');
  await settleUntil(() => !stripUp(rig.ui));
  expect(stripUp(rig.ui)).toBe(false);
  expect(frameOf(rig.ui)).toContain(`${keyGlyph('up')}${keyGlyph('down')} history`);
  // One row down, ↑ is a move: the strip stays up and its cursor is on row one again,
  // where the hint says ↑ closes once more.
  await openStrip(rig.ui);
  expect(hintOf(rig.ui)).toContain(`${keyGlyph('up')} close`);
  await rig.ui.press('down');
  await settle();
  expect(marked(rig.ui, 'alk-go')).toBe(true);
  expect(hintOf(rig.ui)).toContain(`${keyGlyph('up')}${keyGlyph('down')} pick`);
  await rig.ui.press('up');
  await settle();
  expect(stripUp(rig.ui)).toBe(true);
  expect(marked(rig.ui, 'hyn-go')).toBe(true);
  // Esc closes wherever the cursor is: down to the last row, then out.
  await rig.ui.press('down');
  await settle();
  expect(marked(rig.ui, 'alk-go')).toBe(true);
  await closeStrip(rig.ui);
  expect(stripUp(rig.ui)).toBe(false);
  expect(stripRows(rig.ui)).toEqual([]);
  rig.ui.app.unmount();
}, 20_000);

test('a one-row strip closes on ↑ as well', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  // ↓ opens the strip on its only row, and the hint names the way out: the close, with
  // no pick beside it — there is no second row to walk to.
  await openStrip(rig.ui);
  expect(marked(rig.ui, 'hyn-go')).toBe(true);
  expect(hintOf(rig.ui)).toContain(`${keyGlyph('up')} close`);
  expect(hintOf(rig.ui)).not.toContain(`${keyGlyph('down')} pick`);
  // ↑ is the way out: the frame is gone and the chat's field has the keys.
  await rig.ui.press('up');
  await settleUntil(() => !stripUp(rig.ui));
  expect(stripUp(rig.ui)).toBe(false);
  expect(frameOf(rig.ui)).toContain(`${keyGlyph('up')}${keyGlyph('down')} history`);
  rig.ui.app.unmount();
}, 20_000);

test('no work — the down-arrow stays silent', async () => {
  const rig = await boot();
  await rig.ui.press('F');
  await rig.ui.press('down');
  await settle(4);
  expect(panelUp(rig.ui)).toBe(false);
  // The field is still empty: the key typed nothing either — the hint is the empty
  // field's own.
  expect(frameOf(rig.ui)).toContain('↑↓ history');
  rig.ui.app.unmount();
}, 20_000);

test('a bang step or a recall keeps the down-arrow away from the panel', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  // A bang level up: the field is a command's, not the door's.
  await rig.ui.press('!');
  await rig.ui.press('down');
  await settle(4);
  expect(panelUp(rig.ui)).toBe(false);
  // Stepped back down, the door works.
  await rig.ui.press('backspace');
  await rig.ui.press('down');
  await settleUntil(() => panelUp(rig.ui));
  expect(panelUp(rig.ui)).toBe(true);
  await rig.ui.press('escape');
  await settleUntil(() => !panelUp(rig.ui));
  // A recalled line keeps ↓ for the walk: ↑ shows it, ↓ walks off it, and the panel
  // stays away.
  await rig.ui.press('up');
  await settle(2);
  expect(rowsOf(rig.ui)[fieldRow(rig.ui)]).toContain('/subagent HYN go');
  await rig.ui.press('down');
  await settle(2);
  expect(rowsOf(rig.ui)[fieldRow(rig.ui)]).not.toContain('/subagent');
  expect(panelUp(rig.ui)).toBe(false);
  rig.ui.app.unmount();
}, 20_000);

test('a history entry cleared by Esc, and a draft, keep the down-arrow for the field', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  // An entry shown by ↑ and cleared by Esc: the history is still where it was, so ↓ is its.
  await rig.ui.press('up');
  expect(rowsOf(rig.ui)[fieldRow(rig.ui)]).toContain('/subagent HYN go');
  await rig.ui.press('escape');
  expect(rowsOf(rig.ui)[fieldRow(rig.ui)]).not.toContain('/subagent');
  await rig.ui.press('down');
  expect(panelUp(rig.ui)).toBe(false);
  await rig.ui.press('down');
  await settleUntil(() => panelUp(rig.ui));
  expect(panelUp(rig.ui)).toBe(true);
  await rig.ui.press('escape');
  await settleUntil(() => !panelUp(rig.ui));
  // A draft keeps ↓ for the caret: it walks the field's rows, and its text stays whole.
  await rig.ui.type('draft');
  await rig.ui.press('down');
  expect(panelUp(rig.ui)).toBe(false);
  await rig.ui.type('Z');
  expect(rowsOf(rig.ui)[fieldRow(rig.ui)]).toContain('draftZ');
  rig.ui.app.unmount();
}, 20_000);

test('the picker opens on its key with both tabs and their rows', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await shell(rig.ui, 'echo up; sleep 60 &', 'sh-1');
  await openByKey(rig.ui);
  const frame = frameOf(rig.ui);
  // The two tabs and their counts, the subagent's row on the one that is open.
  expect(frame).toContain('Subagents (1)');
  expect(frame).toContain('Shells (1)');
  expect(stripText(rig.ui)).toContain('hyn-go');
  expect(stripText(rig.ui)).not.toContain('sh-1 · echo up');
  // The key-caps hint at the bottom names the keys as glyphs.
  expect(frame).toContain(`${keyGlyph('return')} open`);
  expect(frame).toContain(`${keyGlyph('ctrl+d')} stop/kill`);
  // → is the Shells tab: the shell's row, its owner the chat's.
  await rig.ui.press('right');
  await settle();
  expect(stripText(rig.ui)).toContain('sh-1 · echo up; sleep 60');
  expect(stripText(rig.ui)).toContain('running — this chat');
  // Esc closes it; /work opens the same panel again, on Subagents.
  await rig.ui.press('escape');
  await settleUntil(() => !stripUp(rig.ui));
  expect(frameOf(rig.ui)).not.toContain('Subagents');
  await openByCommand(rig.ui);
  expect(stripText(rig.ui)).toContain('Subagents (1)');
  expect(stripText(rig.ui)).toContain('hyn-go');
  rig.ui.app.unmount();
}, 20_000);

test('the tabs split the work; ←→ switch and the counts follow', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }, { mark: 'ALK', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await spawn(rig, 1);
  await shell(rig.ui, 'echo up; sleep 60 &', 'sh-1');
  await rig.ui.press('down');
  await settleUntil(() => panelUp(rig.ui));
  // Each tab counts its own rows, and the list is the open tab's alone: no group header
  // stands over these rows.
  let frame = frameOf(rig.ui);
  expect(frame).toContain('Subagents (2)');
  expect(frame).toContain('Shells (1)');
  expect(stripText(rig.ui)).toContain('hyn-go');
  expect(stripText(rig.ui)).toContain('alk-go');
  expect(stripText(rig.ui)).not.toContain('sh-1 · echo up');
  expect(marked(rig.ui, 'hyn-go')).toBe(true);
  // → : the Shells tab is the inverse one, the list is the shell's, its cursor on its
  // first row.
  await rig.ui.press('right');
  await settle();
  expect(styleAt(rig.ui, 'Shells (1)').inverse).toBe(true);
  expect(styleAt(rig.ui, 'Subagents (2)').inverse).toBeFalsy();
  expect(stripText(rig.ui)).toContain('sh-1 · echo up');
  expect(stripText(rig.ui)).not.toContain('hyn-go');
  expect(marked(rig.ui, 'sh-1 ·')).toBe(true);
  // ← back: the Subagents tab again, and its cursor on the tab's FIRST row whatever row
  // it was left on — the same for the shell tab on the way back.
  await rig.ui.press('left');
  await settle();
  await rig.ui.press('down');
  await settle();
  expect(marked(rig.ui, 'alk-go')).toBe(true);
  await rig.ui.press('right');
  await settle();
  await rig.ui.press('left');
  await settle();
  expect(marked(rig.ui, 'hyn-go')).toBe(true);
  expect(marked(rig.ui, 'alk-go')).toBe(false);
  expect(styleAt(rig.ui, 'Subagents (2)').inverse).toBe(true);
  rig.ui.app.unmount();
  // A tab with nothing in it draws the strip's dim `none` message — no row at all — and
  // both arrows still switch AWAY from it: the way out of an empty tab is the same key
  // that led in.
  const only = await boot([{ mark: 'HYN', kind: 'run' }]);
  await only.ui.press('F');
  await spawn(only, 0);
  await only.ui.press('down');
  await settleUntil(() => panelUp(only.ui));
  await only.ui.press('right');
  await settle();
  expect(stripText(only.ui)).toContain('Shells (0)');
  expect(stripText(only.ui)).toContain('none');
  expect(styleAt(only.ui, 'none').dim).toBe(true);
  expect(styleAt(only.ui, 'Shells (0)').inverse).toBe(true);
  expect(stripText(only.ui)).not.toContain('hyn-go');
  // ← out of the empty tab: the Subagents tab again, its row drawn and its cursor on it.
  await only.ui.press('left');
  await settle();
  expect(stripText(only.ui)).toContain('Subagents (1)');
  expect(stripText(only.ui)).not.toContain('none');
  expect(marked(only.ui, 'hyn-go')).toBe(true);
  // → leads into it once more, from a tab that has rows.
  await only.ui.press('right');
  await settle();
  expect(stripText(only.ui)).toContain('Shells (0)');
  expect(marked(only.ui, 'hyn-go')).toBe(false);
  only.ui.app.unmount();
}, 30_000);

test('an empty tab offers no open or stop, and its hint names only the keys that act', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await rig.ui.press('down');
  await settleUntil(() => panelUp(rig.ui));
  // The tab the picker opens on has a row: the row keys are named.
  expect(hintOf(rig.ui)).toContain(`${keyGlyph('return')} open`);
  expect(hintOf(rig.ui)).toContain(`${keyGlyph('ctrl+d')} stop/kill`);
  await rig.ui.press('right');
  await settle();
  expect(stripText(rig.ui)).toContain('Shells (0)');
  // No row to open and none to stop: the two tokens go, and the hint says the way out
  // and the way across, which both act.
  const empty = hintOf(rig.ui);
  expect(empty).toContain(`${keyGlyph('escape')} close`);
  expect(empty).toContain(`${keyGlyph('left')}${keyGlyph('right')} tabs`);
  expect(empty).not.toContain(`${keyGlyph('return')} open`);
  expect(empty).not.toContain(`${keyGlyph('ctrl+d')} stop/kill`);
  // Back on the tab with a row, both are named again.
  await rig.ui.press('left');
  await settle();
  expect(hintOf(rig.ui)).toContain(`${keyGlyph('return')} open`);
  expect(hintOf(rig.ui)).toContain(`${keyGlyph('ctrl+d')} stop/kill`);
  rig.ui.app.unmount();
}, 20_000);

test('the panel is a sheet inside the chat frame: tabs, a dim rule, the list and the hint', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }, { mark: 'ALK', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await spawn(rig, 1);
  await shell(rig.ui, 'sleep 60 &', 'sh-1');
  await rig.ui.press('down');
  await settleUntil(() => panelUp(rig.ui));
  const rows = rowsOf(rig.ui);
  // ONE tab row inside the chat's own frame, with a dim rule under it.
  const tab = rows.findIndex((r) => r.includes('Subagents (2)'));
  expect(tab).toBeGreaterThan(0);
  expect(rows[tab]).toContain('Shells (1)');
  expect(rows[tab + 1]).toContain('─');
  const buffer = (rig.ui.backend as unknown as { lastBuffer: { get(x: number, y: number): { style: { dim?: boolean } } } | null }).lastBuffer;
  expect(buffer!.get(rows[tab + 1]!.indexOf('─'), tab + 1).style.dim).toBe(true);
  // The hint is the sheet's last row inside the chat frame, the way out first. The
  // cursor is on the first row of two, so ↑ closes there: the token names that close.
  const hint = rows.findIndex((r) => r.includes(`${keyGlyph('up')} close · ${keyGlyph('down')} pick`));
  expect(hint).toBeGreaterThan(tab + 1);
  expect(rows[hint]).toContain([
    `${keyGlyph('escape')} close`,
    `${keyGlyph('left')}${keyGlyph('right')} tabs`,
    `${keyGlyph('up')} close · ${keyGlyph('down')} pick`,
    `${keyGlyph('return')} open`,
    `${keyGlyph('ctrl+d')} stop/kill`,
  ].join(' · '));
  // The hint sits just over the chat frame's bottom border: nothing of the sheet is under it.
  expect(rows[hint + 1]).toContain('╰');
  expect(rows[hint + 1]).toContain('╯');
  rig.ui.app.unmount();
}, 20_000);

test('the strip keeps a long row on one terminal line at a narrow width', async () => {
  const long = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz';
  const rig = await boot([{ mark: 'NARROW', kind: 'run' }], { cols: 40, rows: 34 });
  await rig.ui.press('F');
  await ask(rig.ui, `/subagent NARROW ${long} ${long}`);
  await settleUntil(() => rig.children[0]!.held);
  await rig.ui.press('down');
  await settleUntil(() => panelUp(rig.ui));
  const strip = stripText(rig.ui).split('\n');
  const at = strip.findIndex((r) => r.includes('narrow-'));
  expect(at).toBeGreaterThan(0);
  // Its label is cut with an ellipsis, once, and no line of the frame runs past the width.
  expect(strip[at]).toContain('…');
  expect(strip.filter((r) => r.includes('narrow-'))).toHaveLength(1);
  for (const line of rowsOf(rig.ui)) expect(line.length).toBeLessThanOrEqual(40);
  rig.ui.app.unmount();
}, 20_000);

test('enter opens what is under the cursor', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await shell(rig.ui, 'echo up; sleep 60 &', 'sh-1');
  await openByKey(rig.ui);
  // The subagent row (the cursor starts on the first row a key runs): the watch is on
  // and the strip stays drawn below it; Esc ends the watch and closes the strip, and
  // the field has the keys again, where a command is typed.
  await rig.ui.press('return');
  await settleUntil(() => frameOf(rig.ui).includes('Flow Assist (scripted) · hyn-go'));
  expect(stripUp(rig.ui)).toBe(true);
  await rig.ui.press('escape');
  await settleUntil(() => !stripUp(rig.ui));
  expect(frameOf(rig.ui)).toContain('↑↓ history');
  // The shell row: the strip's other tab, and its output pager is up over the kept tail,
  // the strip still drawn below; Esc closes both.
  await openByCommand(rig.ui);
  await rig.ui.press('right');
  await rig.ui.press('return');
  await settleUntil(() => frameOf(rig.ui).includes('│ up'));
  expect(frameOf(rig.ui)).toContain('│ up');
  expect(stripUp(rig.ui)).toBe(true);
  await rig.ui.press('escape');
  await settleUntil(() => !frameOf(rig.ui).includes('│ up'));
  expect(stripUp(rig.ui)).toBe(false);
  rig.ui.app.unmount();
}, 20_000);

test('the strip stays while a watch is up: ↑↓ move its cursor, ⏎ switches the watch, Esc closes both', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }, { mark: 'ALK', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await spawn(rig, 1);
  await openByKey(rig.ui);
  expect(marked(rig.ui, 'hyn-go')).toBe(true);
  // ⏎ opens the watch and the strip stays drawn below it.
  await rig.ui.press('return');
  await settleUntil(() => frameOf(rig.ui).includes('Flow Assist (scripted) · hyn-go'));
  expect(stripUp(rig.ui)).toBe(true);
  expect(stripText(rig.ui)).toContain('alk-go');
  // ←→ switch the strip's tab while the watch stays as it was.
  await rig.ui.press('right');
  await settle();
  expect(stripText(rig.ui)).toContain('Shells (0)');
  expect(frameOf(rig.ui)).toContain('Flow Assist (scripted) · hyn-go');
  await rig.ui.press('left');
  await settle();
  expect(stripText(rig.ui)).toContain('hyn-go');
  // ctrl+d is the strip's: it arms the row under the cursor and keeps both up.
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settleUntil(() => frameOf(rig.ui).includes('stop hyn-go? ^d again'));
  expect(stripUp(rig.ui)).toBe(true);
  expect(frameOf(rig.ui)).toContain('Flow Assist (scripted) · hyn-go');
  // ↓ moves the strip's cursor without switching the watch, and takes the arm away: the
  // question names the row it was asked for.
  await rig.ui.press('down');
  await settle();
  expect(marked(rig.ui, 'alk-go')).toBe(true);
  expect(stripText(rig.ui)).toContain('hyn-go');
  expect(stripText(rig.ui)).not.toContain('stop hyn-go?');
  expect(frameOf(rig.ui)).toContain('Flow Assist (scripted) · hyn-go');
  // ⏎ on the row already watched does nothing: no fresh watch, the watch stays.
  await rig.ui.press('up');
  await settle();
  expect(marked(rig.ui, 'hyn-go')).toBe(true);
  await rig.ui.press('return');
  await settle(4);
  expect(frameOf(rig.ui)).toContain('Flow Assist (scripted) · hyn-go');
  expect(stripUp(rig.ui)).toBe(true);
  // Esc in the watch ends it and closes the strip: the field has the keys again.
  await rig.ui.press('escape');
  await settleUntil(() => !stripUp(rig.ui));
  expect(stripUp(rig.ui)).toBe(false);
  expect(frameOf(rig.ui)).toContain('↑↓ history');
  rig.ui.app.unmount();
}, 20_000);

test('⏎ on another row switches the watch while the strip stays; x still asks to stop the watched node', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }, { mark: 'ALK', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await spawn(rig, 1);
  await openByKey(rig.ui);
  await rig.ui.press('return');
  await settleUntil(() => frameOf(rig.ui).includes('Flow Assist (scripted) · hyn-go'));
  // ↓ to alk-go and ⏎ switches the watch; the strip stays up.
  await rig.ui.press('down');
  await rig.ui.press('return');
  await settleUntil(() => frameOf(rig.ui).includes('Flow Assist (scripted) · alk-go'));
  expect(frameOf(rig.ui)).toContain('Flow Assist (scripted) · alk-go');
  expect(stripUp(rig.ui)).toBe(true);
  // x still asks the watch's own stop question; y answers it and both stay.
  await rig.ui.press('x');
  await settleUntil(() => frameOf(rig.ui).includes('stop alk-go? y yes · n no'));
  await rig.ui.press('y');
  await settle(6);
  expect(frameOf(rig.ui)).not.toContain('stop alk-go?');
  expect(frameOf(rig.ui)).toContain('Flow Assist (scripted) · alk-go');
  expect(stripUp(rig.ui)).toBe(true);
  // Esc, then the field's keys: watching and the strip both gone.
  await rig.ui.press('escape');
  await settleUntil(() => !stripUp(rig.ui));
  expect(frameOf(rig.ui)).toContain('↑↓ history');
  rig.ui.app.unmount();
}, 20_000);

test('the strip\'s armed row and the watch\'s stop question stand together; ↑↓ take the arm away and drop the watch\'s question', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }, { mark: 'ALK', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await spawn(rig, 1);
  await openByKey(rig.ui);
  // Watch hyn-go; walk the strip's cursor to alk-go and arm its stop question, then `x`
  // asks the watch's own stop question for hyn-go: both stand.
  await rig.ui.press('return');
  await settleUntil(() => frameOf(rig.ui).includes('Flow Assist (scripted) · hyn-go'));
  await rig.ui.press('down');
  await settle();
  expect(marked(rig.ui, 'alk-go')).toBe(true);
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settleUntil(() => stripText(rig.ui).includes('stop alk-go? ^d again'));
  await rig.ui.press('x');
  await settleUntil(() => frameOf(rig.ui).includes('stop hyn-go? y yes · n no'));
  expect(frameOf(rig.ui)).toContain('stop hyn-go? y yes · n no');
  expect(stripText(rig.ui)).toContain('stop alk-go? ^d again');
  // ↑ moves the strip's cursor: the arm names its row, so it goes with the move, and the
  // watch's stop question is dropped by the strip's own key.
  await rig.ui.press('up');
  await settle();
  expect(marked(rig.ui, 'hyn-go')).toBe(true);
  expect(stripText(rig.ui)).not.toContain('stop alk-go?');
  expect(frameOf(rig.ui)).not.toContain('stop hyn-go?');
  await rig.ui.press('down');
  await settle();
  // The row the arm names is the one under the cursor: ^d twice pauses alk-go alone —
  // the watched hyn-go is not stopped.
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settleUntil(() => stripText(rig.ui).split('\n').some((r) => r.includes('› stop alk-go?')));
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settle(10);
  expect(frameOf(rig.ui)).not.toContain('stop alk-go?');
  expect(frameOf(rig.ui)).not.toContain('◆ hyn-go stopped');
  expect(rig.children[0]!.held).toBe(true);
  // The row it named is paused where it stands — alk-go sleeps, hyn-go works on. A
  // sleeping row is folded and counted beside the tab; `a` shows it with its state word.
  await settleUntil(() => stripText(rig.ui).includes('Subagents (1 +1)'));
  expect(stripText(rig.ui)).not.toContain('alk-go');
  expect(stripText(rig.ui)).toContain('hyn-go');
  await rig.ui.press('a');
  await settleUntil(() => stripText(rig.ui).includes('alk-go') && stripText(rig.ui).includes('sleeping'));
  expect(stripText(rig.ui)).toContain('alk-go');
  expect(stripText(rig.ui)).toContain('hyn-go');
  expect(journalOf(rig.sessions)).toMatch(/"subagent":"alk-go"[^\n]*"event":"end"[^\n]*"outcome":"stopped"[^\n]*"stoppedBy":"person"/);
  expect(journalOf(rig.sessions)).not.toMatch(/"subagent":"hyn-go"[^\n]*"event":"end"/);
  // Esc then closes the strip and ends the watch.
  await rig.ui.press('escape');
  await settleUntil(() => !stripUp(rig.ui));
  expect(frameOf(rig.ui)).toContain('↑↓ history');
  rig.children[0]!.release();
  rig.children[1]!.release();
  rig.ui.app.unmount();
}, 20_000);

test('with both questions pending, Esc closes the strip with its question and keeps the watch; the watch\'s stop question is dropped too', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await openByKey(rig.ui);
  await rig.ui.press('return');
  await settleUntil(() => frameOf(rig.ui).includes('Flow Assist (scripted) · hyn-go'));
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settleUntil(() => stripText(rig.ui).includes('stop hyn-go? ^d again'));
  await rig.ui.press('x');
  await settleUntil(() => frameOf(rig.ui).includes('stop hyn-go? y yes · n no'));
  expect(stripText(rig.ui)).toContain('stop hyn-go? ^d again');
  expect(frameOf(rig.ui)).toContain('stop hyn-go? y yes · n no');
  // The window passes while the strip is up: the question still stands, and Esc is the
  // strip's still — the strip closes and the watch stays.
  clock.t += 2000;
  await settle(2);
  expect(stripText(rig.ui)).toContain('stop hyn-go? ^d again');
  await rig.ui.press('escape');
  await settle();
  // The panel's own Esc closed the strip; the watch stays and both questions are gone.
  expect(frameOf(rig.ui)).not.toContain('stop hyn-go?');
  expect(frameOf(rig.ui)).toContain('Flow Assist (scripted) · hyn-go');
  expect(stripUp(rig.ui)).toBe(false);
  // The watch's own stop question was dropped with the strip's: a y stops nothing.
  await rig.ui.press('y');
  await settle(4);
  expect(rig.children[0]!.held).toBe(true);
  await rig.ui.press('escape');
  await settle(4);
  expect(frameOf(rig.ui)).toContain('↑↓ history');
  rig.children[0]!.release();
  rig.ui.app.unmount();
}, 20_000);

test('ctrl+d twice kills a shell, and the arm is the row it names', async () => {
  const rig = await boot();
  await rig.ui.press('F');
  await shell(rig.ui, 'sleep 60 &', 'sh-1');
  await shell(rig.ui, 'sleep 60 &', 'sh-2');
  await openByKey(rig.ui);
  // The cursor starts on the first row a key runs — sh-1; the first ctrl+d arms its row
  // and the question says what the second one does. The job runs on meanwhile.
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settle();
  expect(frameOf(rig.ui)).toMatch(/kill sh-1\? \^d again/);
  expect(stripText(rig.ui)).toContain('Shells (2)');
  // ↓ moves the cursor to sh-2 and takes the arm away: sh-1's row is its own state again
  // and the job is alive.
  await rig.ui.press('down');
  await settleUntil(() => !frameOf(rig.ui).includes('kill sh-1'));
  expect(marked(rig.ui, 'sh-2')).toBe(true);
  expect(stripText(rig.ui)).toContain('sh-1 · sleep 60');
  // ctrl+d on another row arms THAT row: the question names the job it would kill, and
  // sh-1 is still running.
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settleUntil(() => frameOf(rig.ui).includes('kill sh-2? ^d again'));
  expect(stripText(rig.ui)).toContain('Shells (2)');
  // ↑ back to sh-1 takes sh-2's arm away with the cursor, and ctrl+d, ctrl+d kills sh-1:
  // a cursor moved elsewhere never kills the wrong job.
  await rig.ui.press('up');
  await settleUntil(() => !frameOf(rig.ui).includes('kill sh-2?'));
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settleUntil(() => frameOf(rig.ui).includes('kill sh-1? ^d again'));
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  // The kill ends sh-1, and the person's own kill is read at once: the row leaves the
  // tree and the strip, the tab counts what is left and sh-2 works on.
  await settleUntil(() => stripText(rig.ui).includes('Shells (1)') && !stripText(rig.ui).includes('sh-1'));
  expect(stripText(rig.ui)).toContain('sh-2 · sleep 60');
  expect(stripText(rig.ui)).toContain('running — this chat');
  // Ctrl+D was the panel's, not the exit arm's: nothing armed, nothing exited.
  expect(frameOf(rig.ui)).not.toContain('^d again');
  expect(rig.ui.exits()).toBe(0);
  rig.ui.app.unmount();
}, 20_000);

test('a shell that ended under the question is not killed twice', async () => {
  const rig = await boot();
  await rig.ui.press('F');
  await shell(rig.ui, 'sleep 2 &', 'sh-1');
  await openByKey(rig.ui);
  // ctrl+d arms the running job's row, in its place.
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settleUntil(() => frameOf(rig.ui).includes('kill sh-1? ^d again'));
  // The job ends by itself while its question is up; the end is told (the toast), and the
  // question still stands for the row it names.
  await settleUntil(() => frameOf(rig.ui).includes('sh-1 exited 0'), 900);
  expect(stripText(rig.ui)).toContain('kill sh-1? ^d again');
  // The second ctrl+d answers the question, finds the job ended, and says so: nothing is
  // killed and the row keeps the state it ended in.
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settle();
  expect(frameOf(rig.ui)).toContain('it has ended — nothing to kill');
  expect(frameOf(rig.ui)).not.toContain('kill sh-1?');
  // The ended row is folded and counted beside the tab; `a` shows the state it ended in.
  expect(stripText(rig.ui)).toContain('Shells (0 +1)');
  await rig.ui.press('a');
  await settleUntil(() => stripText(rig.ui).includes('sh-1 · sleep 2'));
  expect(stripText(rig.ui)).toContain('exited 0');
  expect(rig.ui.exits()).toBe(0);
  rig.ui.app.unmount();
}, 20_000);

test('ctrl+d twice stops a subagent inside the window, and a press past it arms again', async () => {
  const rig = await boot([{ mark: 'HYN', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await openByKey(rig.ui);
  // The cursor starts on the tab's first row; the first ctrl+d arms it in its place and
  // the node is still at work.
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settle();
  expect(frameOf(rig.ui)).toContain('stop hyn-go? ^d again');
  expect(stripText(rig.ui)).not.toContain('running —');
  expect(rig.children[0]!.held).toBe(true);
  // The window passes while nothing is pressed: the question still stands — the arm is
  // the draw's, the window the key's — and the press after it arms afresh instead of
  // firing (the chord stays the panel's through the whole exchange and nothing arms the
  // exit).
  clock.t += 2000;
  await settle(2);
  expect(frameOf(rig.ui)).toContain('stop hyn-go? ^d again');
  expect(rig.children[0]!.held).toBe(true);
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settle();
  expect(frameOf(rig.ui)).toContain('stop hyn-go? ^d again');
  expect(rig.children[0]!.held).toBe(true);
  // The second press inside the window: the node is paused with what it started; its
  // row goes on being a live one — asleep, which the strip folds and counts beside the
  // tab while the panel stays up and follows the work.
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settle(6);
  expect(frameOf(rig.ui)).toContain('◆ hyn-go stopped:');
  await settleUntil(() => stripText(rig.ui).includes('Subagents (0 +1)'));
  expect(stripText(rig.ui)).toContain('Shells (0)');
  expect(stripText(rig.ui)).not.toContain('hyn-go');
  // `a` shows the row the pause left: `sleeping` — the pause is sleep, never an ended word.
  await rig.ui.press('a');
  await settleUntil(() => stripText(rig.ui).includes('hyn-go'));
  expect(stripText(rig.ui)).toContain('Subagents (1)');
  expect(stripText(rig.ui)).toContain('sleeping');
  expect(stripText(rig.ui)).not.toContain('stopped');
  expect(rig.ui.exits()).toBe(0);
  rig.ui.app.unmount();
}, 20_000);

test('the strip\'s stop names what the node started, and ^d twice pauses the whole subtree as the person', async () => {
  const rig = await boot([{ mark: 'TREE', kind: 'tree' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  // The subagent starts a task of its own and stays at work: one row below it, still live.
  rig.children[0]!.release();
  const task = rig.children[1]!;
  await settleUntil(() => task.held);
  await rig.ui.press('down');
  await settleUntil(() => panelUp(rig.ui));
  expect(stripText(rig.ui)).toContain('tree-go › delta');
  // ctrl+d on the subagent's row asks for it AND the work it started.
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settle();
  expect(stripText(rig.ui)).toContain('stop tree-go and 1 below it? ^d again');
  expect(stripText(rig.ui)).not.toContain('tree-go · ');
  // The second ctrl+d pauses the subtree as the person: both rows sleep where they stood,
  // and the child's journal says so — a stopped child's chat row is read with the
  // person's next message, so the transcript has the parent's row only.
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settleUntil(() => frameOf(rig.ui).includes('◆ tree-go stopped:'));
  expect(frameOf(rig.ui)).toContain('◆ tree-go stopped:');
  await settleUntil(() => stripText(rig.ui).includes('Subagents (0 +2)'));
  expect(stripText(rig.ui)).not.toContain('tree-go');
  // Both rows sleep where they stood: `a` shows them, the task under its parent's path.
  await rig.ui.press('a');
  await settleUntil(() => stripText(rig.ui).includes('tree-go › delta'));
  expect(stripText(rig.ui)).toContain('Subagents (2)');
  expect(stripText(rig.ui)).toContain('tree-go');
  expect(stripText(rig.ui)).toContain('sleeping');
  expect(journalOf(rig.sessions)).toMatch(/"task":"delta"[^\n]*"outcome":"stopped"[^\n]*"by":"person"/);
  rig.ui.app.unmount();
}, 20_000);

test('a task that sleeps under its armed row keeps its question, and a cursor move takes the arm away', async () => {
  const rig = await boot([{ mark: 'QUIET', kind: 'quiet' }, { mark: 'HYN', kind: 'run' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await spawn(rig, 1);
  await rig.ui.press('down');
  await settleUntil(() => panelUp(rig.ui));
  // `quiet-go` starts a task of its own; its row sits under its parent's, and the task
  // is held at its first step.
  await released(rig, 0);
  const task = rig.children[2]!;
  await settleUntil(() => task.held);
  await settleUntil(() => frameOf(rig.ui).includes('gamma one'));
  // Its answer ends the parent's turn and `quiet-go` sleeps: the strip folds that row and
  // counts it beside the tab, and its task is the tab's first row, where the cursor stands.
  await settleUntil(() => stripText(rig.ui).includes('Subagents (2 +1)'));
  expect(marked(rig.ui, 'quiet-go › gamma one')).toBe(true);
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settle();
  expect(frameOf(rig.ui)).toContain('stop gamma one? ^d again');
  // The task answers and sleeps while its question is up: the tab counts the rows it
  // shows and the two it folds, and the question stands for the row it names.
  task.release();
  await settle(6);
  await settleUntil(() => stripText(rig.ui).includes('Subagents (1 +2)'));
  expect(stripText(rig.ui)).toContain('stop gamma one? ^d again');
  expect(stripText(rig.ui)).not.toContain('gamma one ·');
  // The question's row stands where the row it names was folded from — the tab's second
  // row — and the cursor followed its row there.
  expect(marked(rig.ui, 'stop gamma one?')).toBe(true);
  // The counts are live work and the question stands beside what is left; the strip's
  // keys act on the row under the cursor as they always do.
  expect(stripText(rig.ui)).toContain(`${keyGlyph('up')}${keyGlyph('down')} pick`);
  expect(stripText(rig.ui)).toContain(`${keyGlyph('ctrl+d')} stop/kill`);
  expect(stripText(rig.ui)).toContain(`${keyGlyph('left')}${keyGlyph('right')} tabs`);
  // ↑ moves the cursor to the live subagent: the arm names its row, so it goes with the
  // move — the sleeping task is left as it is.
  await rig.ui.press('up');
  await settle();
  expect(marked(rig.ui, 'hyn-go')).toBe(true);
  expect(frameOf(rig.ui)).not.toContain('stop gamma one');
  // `a` shows the quiet rows again and ↑ walks to the sleeping task: ^d twice pauses it
  // where it is, and the live subagent beside it is not the one touched.
  await rig.ui.press('a');
  await settleUntil(() => stripText(rig.ui).includes('gamma one'));
  expect(marked(rig.ui, 'hyn-go')).toBe(true);
  await rig.ui.press('up');
  await settle();
  expect(marked(rig.ui, 'quiet-go › gamma one')).toBe(true);
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settleUntil(() => stripText(rig.ui).includes('stop gamma one? ^d again'));
  await rig.ui.backend.press({ name: 'd', ctrl: true });
  await settle(6);
  expect(frameOf(rig.ui)).not.toContain('stop gamma one');
  expect(frameOf(rig.ui)).toContain('hyn-go');
  expect(rig.children[1]!.held).toBe(true);
  expect(rig.ui.exits()).toBe(0);
  rig.ui.app.unmount();
}, 20_000);

test('enter on a waiting subagent lands on its request', async () => {
  const rig = await boot([{ mark: 'ASK', kind: 'ask' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await ask(rig.ui, '/work');
  await settleUntil(() => stripUp(rig.ui));
  // Its question parks while the picker is up: the row says so, nothing is answered.
  await released(rig, 0);
  await settleUntil(() => frameOf(rig.ui).includes('Subagents') && frameOf(rig.ui).includes('? waiting for you'));
  expect(frameOf(rig.ui)).not.toContain('? from «ask-go»');
  pause();
  // Enter closes the picker and the request block takes the keyboard.
  await rig.ui.press('return');
  await settleUntil(() => frameOf(rig.ui).includes('? from «ask-go»'));
  expect(stripUp(rig.ui)).toBe(false);
  // The keyboard is the block's: the answer reaches the subagent.
  pause();
  await rig.ui.type('fine');
  await rig.ui.press('return');
  await settleUntil(() => rig.children[0]!.requests.length >= 2);
  expect(results(rig.children[0]!.requests[1])).toEqual(['The person answered: fine']);
  rig.ui.app.unmount();
}, 20_000);

test('a sub whose grandchild waits on you is marked too, and Enter lands on that request', async () => {
  const rig = await boot([{ mark: 'ALPHA', kind: 'outer' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await ask(rig.ui, '/work');
  await settleUntil(() => stripUp(rig.ui));
  // The task the subagent started parks its y/n while the picker is up: the request
  // waits BELOW `alpha-go`, and the marker names who waits on you — both rows.
  await released(rig, 0);
  await settleUntil(() => rig.children[1]!.held);
  await released(rig, 1);
  await settleUntil(() => stripText(rig.ui).includes('beta one') && stripText(rig.ui).includes('waiting for you'));
  const strip = stripText(rig.ui).split('\n');
  const taskRow = strip.find((r) => r.includes('beta one')) ?? '';
  const subRow = strip.find((r) => r.includes('alpha-go') && !r.includes('beta one')) ?? '';
  expect(taskRow).toContain('? waiting for you');
  expect(subRow).toContain('? waiting for you');
  // Enter lands on that request: the picker closes with no watch, and the request block —
  // the grandchild's y/n — takes the keyboard.
  await rig.ui.press('return');
  await settleUntil(() => frameOf(rig.ui).includes('Confirm write: run_command'));
  expect(stripUp(rig.ui)).toBe(false);
  rig.ui.app.unmount();
}, 20_000);

// ── the strip shows work, not the quiet rows
test('the strip hides the sleeping child and the ended shell, counts them aside, and `a` shows every row', async () => {
  const rig = await boot([{ mark: 'SLP', kind: 'sleep' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await released(rig, 0);
  await settle(10);
  // A shell that has ended is a quiet row as well: the strip holds two rows and shows none.
  await shell(rig.ui, 'sleep 1 &', 'sh-1');
  await settleUntil(() => frameOf(rig.ui).includes('sh-1 exited 0'), 900);
  // ↓ is still the door on a session of quiet rows: the tab counts say what is hidden.
  await rig.ui.press('down');
  await settleUntil(() => panelUp(rig.ui));
  expect(stripText(rig.ui)).toContain('Subagents (0 +1)');
  expect(stripText(rig.ui)).toContain('Shells (0 +1)');
  expect(stripText(rig.ui)).not.toContain('slp-go');
  expect(stripText(rig.ui)).toContain('none');
  // The hint names the key that shows them.
  expect(hintOf(rig.ui)).toContain('a all');
  // `a` shows every row: the sleeping child, its state word, and no `+N` left on the tabs.
  await rig.ui.press('a');
  await settleUntil(() => stripText(rig.ui).includes('slp-go'));
  expect(stripText(rig.ui)).toContain('Subagents (1)');
  expect(stripText(rig.ui)).toContain('Shells (1)');
  expect(stripText(rig.ui)).toMatch(/slp-go\s+(sleeping|answered)/);
  expect(hintOf(rig.ui)).toContain('a work');
  // → the Shells tab: the shell that ended is the row the strip had folded.
  await rig.ui.press('right');
  await settle();
  expect(stripText(rig.ui)).toContain('sh-1 · sleep 1');
  expect(stripText(rig.ui)).toContain('exited 0');
  // `a` again folds them back: the tabs count the shown rows again and say the hidden.
  await rig.ui.press('a');
  await settle();
  expect(stripText(rig.ui)).toContain('Subagents (0 +1)');
  expect(stripText(rig.ui)).toContain('Shells (0 +1)');
  expect(stripText(rig.ui)).toContain('none');
  expect(stripText(rig.ui)).not.toContain('sh-1 · sleep 1');
  expect(hintOf(rig.ui)).toContain('a all');
  rig.ui.app.unmount();
}, 30_000);

test('a row that waits on the person is shown while the quiet rows are hidden', async () => {
  const rig = await boot([{ mark: 'ASK', kind: 'ask' }, { mark: 'SLP', kind: 'sleep' }]);
  await rig.ui.press('F');
  await spawn(rig, 0);
  await spawn(rig, 1);
  // The sleeping child is a row the strip folds; the other one works on.
  await released(rig, 1);
  await settle(10);
  await ask(rig.ui, '/work');
  await settleUntil(() => panelUp(rig.ui));
  await settleUntil(() => stripText(rig.ui).includes('Subagents (1 +1)'));
  expect(stripText(rig.ui)).toContain('ask-go');
  expect(stripText(rig.ui)).not.toContain('slp-go');
  // Its question parks while the strip is up: the row that waits on the person stays on
  // screen, beside the count of the row that does not.
  await released(rig, 0);
  await settleUntil(() => stripText(rig.ui).includes('? waiting for you'));
  expect(stripText(rig.ui)).toContain('ask-go');
  expect(stripText(rig.ui)).toContain('? waiting for you');
  expect(stripText(rig.ui)).not.toContain('slp-go');
  expect(stripText(rig.ui)).toContain('Subagents (1 +1)');
  rig.ui.app.unmount();
}, 30_000);
