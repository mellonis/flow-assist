// The session picker, end to end: what it lists, what typing finds, what a switch saves
// and loads — for the model too, not only the screen — and what it refuses.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripUp } from './helpers/work-panel';
import { ScriptedModel, bootApp, settle, settleUntil } from './helpers/scripted';
import { hostStateDir } from '../config/load';
import { findAgents, resolveAgent } from '../assistant/agent-find';
import { agentTrustPath, recordAgentStart } from '../assistant/agent-trust';
import { OUTCOME_AT } from '../assistant/outcome';
import { acquireLock, journalPath, lockPath, newSessionId, projectHome } from '../assistant/sessions';
import { BRAIN_GONE } from '../assistant/brain-lost';
import type { BrainClient } from '../server/protocol';
import { homeIn, listTree, sessionFiles, sessionIdOf } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; fs.rmSync(path.join(hostStateDir(), 'agents', 'picker-outcome.md'), { force: true }); fs.rmSync(path.join(hostStateDir(), 'agents', 'picker-run.md'), { force: true }); fs.rmSync(agentTrustPath(), { force: true }); });

const dirOf = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fa-picker-e2e-'));
const flat = (s: string) => s.replace(/[\s│╭╮╰╯─]+/g, '');
type Sent = { role: string; content: unknown }[];
const sentTo = (m: ScriptedModel) => m.requests.at(-1)!.messages as Sent;
// The session file whose conversation holds `text`.
const fileWith = (dir: string, text: string) => sessionFiles(dir)
  .map((n) => ({ n, s: JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) }))
  .find(({ s }) => s.messages.some((m: { content: unknown }) => m.content === text));
// A client with one member of the brain's surface replaced (a read that fails, a write
// lost with the connection); every other call is the real in-process client, bound.
function overlay(local: BrainClient, over: (prop: string | symbol) => unknown): BrainClient {
  return new Proxy(local, {
    get(target, prop, receiver) {
      const special = over(prop);
      if (special !== undefined) return special;
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  }) as BrainClient;
}
const rowOf = (frame: string, text: string) => frame.split('\n').find((r) => r.includes(text)) ?? '';

async function boot(dir: string, ...answers: string[]) {
  const model = new ScriptedModel();
  model.script(...answers.map((text) => [{ text }]));
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir } });
  const ask = async (q: string) => { await ui.type(q); await ui.press('return'); await settle(20); };
  const command = async (c: string) => { await ui.type(c); await ui.press('return'); await settle(4); };
  const chord = async (name: string) => { ui.backend.press({ name, ctrl: true }); await settle(); };
  return { ui, model, ask, command, chord };
}

test('the picker lists every session with its title, newest first, and marks the one another process holds — which it will neither open nor delete', async () => {
  const dir = dirOf();
  const first = await boot(dir, 'held-otvet');
  await first.ui.press('F');
  await first.ask('held-vopros');
  await first.ui.press('escape', 'escape'); // written and locked; the process stays alive

  const second = await boot(dir, 'own-otvet');
  await settle(6);
  await second.ui.press('F');
  await second.ask('own-vopros');
  await second.chord('s');
  let frame = second.ui.backend.lastFrame!;
  expect(frame).toContain('Sessions · all · 2');
  const rows = frame.split('\n');
  expect(rows.findIndex((r) => r.includes('own-vopros'))).toBeLessThan(rows.findIndex((r) => r.includes('held-vopros')));
  expect(rowOf(frame, 'own-vopros')).toContain('this chat');
  expect(rowOf(frame, 'held-vopros')).toContain('in use elsewhere');

  await second.ui.press('down');
  await second.chord('x');
  frame = second.ui.backend.lastFrame!;
  expect(flat(frame)).toContain(flat('"held-vopros" is open in another flow-assist process — it cannot be deleted'));
  expect(fileWith(dir, 'held-vopros')).toBeDefined();
  await second.ui.press('return');
  frame = second.ui.backend.lastFrame!;
  expect(flat(frame)).toContain(flat('it cannot be opened here'));
  await second.ui.press('escape');
  expect(second.ui.backend.lastFrame).not.toContain('held-otvet');
  second.ui.app.unmount();
  first.ui.app.unmount();
});

test('typing a word from the conversation finds its session; /sessions and the key from the start screen both open the picker', async () => {
  const dir = dirOf();
  const t = await boot(dir, 'the answer mentions zebrafish', 'beta answer');
  await t.ui.press('F');
  await t.ask('alpha question');
  await t.command('/new');
  await t.ask('beta question');
  await t.ui.press('escape', 'escape'); // the chat closed: the start screen has the keys
  await t.chord('s');
  expect(t.ui.backend.lastFrame).toContain('Sessions · all · 2');
  await t.ui.type('Zebra');
  let frame = t.ui.backend.lastFrame!;
  expect(frame).toContain('Sessions · all · 1 of 2');
  expect(frame).toContain('alpha question');
  expect(frame).not.toContain('beta question');
  await t.ui.press('escape'); // clears the filter
  expect(t.ui.backend.lastFrame).toContain('Sessions · all · 2');
  await t.ui.press('escape'); // closes the picker
  frame = t.ui.backend.lastFrame!;
  expect(frame).not.toContain('Sessions ·');
  expect(frame).toContain('beta answer');
  await t.command('/sessions');
  expect(t.ui.backend.lastFrame).toContain('Sessions · all · 2');
  t.ui.app.unmount();
});

test('opening a session from the picker saves the one being left and loads the chosen one — what the model is sent included', async () => {
  const dir = dirOf();
  const t = await boot(dir, 'first answer', 'second answer', 'back again');
  await t.ui.press('F');
  await t.ask('first question');
  await t.command('/new');
  await t.ask('second question');
  // The answer's debounced save has run by now; typing schedules none, so only a save
  // made by the switch itself can put the draft in the file.
  await new Promise((r) => setTimeout(r, 300));
  await t.ui.type('unsent draft');
  await t.chord('s');
  await t.ui.press('down', 'return');
  await settle(4);
  const frame = t.ui.backend.lastFrame!;
  expect(frame).not.toContain('Sessions ·');
  expect(frame).toContain('first answer');
  expect(frame).not.toContain('second answer');

  const left = fileWith(dir, 'second question')!;
  expect(left.s.messages.some((m: { content: unknown }) => m.content === 'second answer')).toBe(true);
  expect(left.s.draft).toBe('unsent draft');
  expect(fs.existsSync(path.join(dir, left.n.replace(/\.json$/, '.lock')))).toBe(false); // its lock went with it

  await t.ask('and more');
  const sent = sentTo(t.model);
  expect(sent.some((m) => m.role === 'user' && m.content === 'first question')).toBe(true);
  expect(sent.some((m) => m.content === 'second question')).toBe(false);
  expect(sent.at(-1)).toMatchObject({ role: 'user', content: 'and more' });
  t.ui.app.unmount();
});

test('delete takes two ^x inside 2 s and removes an idle session and nothing else; this chat’s own is refused', async () => {
  const dir = dirOf();
  const t = await boot(dir, 'doomed answer', 'kept answer');
  await t.ui.press('F');
  await t.ask('doomed question');
  await t.command('/new');
  await t.ask('kept question');
  await t.chord('s');
  await t.chord('x'); // the cursor is on this chat's own session
  expect(flat(t.ui.backend.lastFrame!)).toContain(flat('"kept question" is the session in this chat'));
  await t.ui.press('down');
  await t.chord('x');
  expect(t.ui.backend.lastFrame).toContain('^x again to delete «doomed question»');
  expect(fileWith(dir, 'doomed question')).toBeDefined(); // one press only arms
  await t.ui.press('up', 'down'); // a move takes the arm away
  expect(t.ui.backend.lastFrame).not.toContain('again to delete');
  await t.chord('x');
  expect(t.ui.backend.lastFrame).toContain('^x again to delete «doomed question»');
  // A click that moves the cursor takes the arm away as ↑/↓ do: the line goes with it.
  await clickRow(t.ui, 'kept question');
  expect(t.ui.backend.lastFrame).not.toContain('again to delete');
  expect(t.ui.backend.lastFrame).toMatch(/› kept question/);
  await clickRow(t.ui, 'doomed question');
  expect(t.ui.backend.lastFrame).toMatch(/› doomed question/);
  expect(t.ui.backend.lastFrame).not.toContain('again to delete');
  await t.chord('x');
  expect(t.ui.backend.lastFrame).toContain('^x again to delete «doomed question»');
  await t.chord('x');
  const frame = t.ui.backend.lastFrame!;
  expect(frame).toContain('Deleted «doomed question»');
  expect(frame).toContain('Sessions · all · 1');
  expect(fileWith(dir, 'doomed question')).toBeUndefined();
  expect(listTree(dir).filter((n) => n.endsWith('.lock'))).toHaveLength(1); // this chat's own, only
  expect(fileWith(dir, 'kept question')).toBeDefined();
  t.ui.app.unmount();
});

test('^a archives the row under the cursor in one press; the archived scope shows it, ⏎ and ^p say what stands in the way, and ^a unarchives it', async () => {
  const dir = dirOf();
  const t = await boot(dir, 'parked answer', 'live answer');
  await t.ui.press('F');
  await t.ask('parked question');
  await t.command('/new');
  await t.ask('live question');
  await t.chord('s');
  // The cursor rests on this chat's own session: ^a refuses it in the picker's own words.
  await t.chord('a');
  expect(flat(t.ui.backend.lastFrame!)).toContain(flat('"live question" is the session in this chat'));
  // The parked session below it archives on one press — no arm, no y/n.
  await t.ui.press('down');
  await t.chord('a');
  let frame = t.ui.backend.lastFrame!;
  expect(frame).toContain('Archived «parked question»');
  expect(frame).toContain('Sessions · all · 1');
  expect(frame.split('\n').filter((l) => l.includes('parked question'))).toHaveLength(1); // the notice alone: no row
  const put = fileWith(dir, 'parked question')!;
  expect((put.s as { archivedAt?: string }).archivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  const tree = listTree(dir);
  expect(tree.some((n) => n.endsWith('.log.jsonl.gz'))).toBe(true); // its journal, compressed
  expect(tree.some((n) => n.endsWith('.log.jsonl'))).toBe(true); // this chat's own, plain

  // Tab twice reaches the archived scope: the row stands there, marked with its day.
  await t.ui.press('tab', 'tab');
  frame = t.ui.backend.lastFrame!;
  expect(frame).toContain('Sessions · archived · 1');
  expect(rowOf(frame, 'parked question')).toMatch(/archived (\d{2}:\d{2}|20\d\d-\d\d-\d\d \d{2}:\d{2})/);
  expect(frame).toContain('^a unarchive');
  await t.ui.press('return');
  expect(flat(t.ui.backend.lastFrame!)).toContain(flat('"parked question" is archived — ^a unarchives it'));
  await t.chord('p');
  expect(flat(t.ui.backend.lastFrame!)).toContain(flat('"parked question" is archived — unarchive it first'));
  await t.chord('a');
  frame = t.ui.backend.lastFrame!;
  expect(frame).toContain('Unarchived «parked question»');
  expect(frame).toContain('Sessions · archived · 0');
  expect((fileWith(dir, 'parked question')!.s as { archivedAt?: string }).archivedAt).toBeUndefined();
  expect(listTree(dir).some((n) => n.endsWith('.log.jsonl.gz'))).toBe(false);
  t.ui.app.unmount();
});

test('rename from the picker writes the title into the file, this chat’s own included; ^n starts a new session and keeps the old one open', async () => {
  const dir = dirOf();
  const t = await boot(dir, 'naming answer', 'other answer');
  await t.ui.press('F');
  await t.ask('naming question');
  await t.command('/new');
  await t.ask('other question');
  await t.chord('s');
  const before = fileWith(dir, 'naming question')!.s.updatedAt;
  await t.ui.press('down');
  await t.chord('r');
  await t.chord('u'); // the field starts with the title; ^u empties it
  await t.ui.type('Renamed by hand');
  await t.ui.press('return');
  expect(t.ui.backend.lastFrame).toContain('Renamed by hand');
  const renamed = fileWith(dir, 'naming question')!.s;
  expect(renamed.title).toBe('Renamed by hand');
  expect(renamed.updatedAt).toBe(before);

  await t.ui.press('up');
  await t.chord('r');
  await t.chord('u');
  await t.ui.type('Mine now');
  await t.ui.press('return');
  expect(fileWith(dir, 'other question')!.s.title).toBe('Mine now');

  await t.chord('n');
  const frame = t.ui.backend.lastFrame!;
  expect(frame).not.toContain('Sessions ·');
  expect(frame).not.toContain('other answer');
  expect(fileWith(dir, 'other question')!.s.closed).not.toBe(true);
  t.ui.app.unmount();
});

test('a question that arrives while the picker is up is drawn over it and answered first; the picker comes back', async () => {
  const dir = dirOf();
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }, { tool: 'ask_user', args: { questions: [{ question: 'Which one?', options: [{ label: 'A' }, { label: 'B' }] }] } }],
    [{ text: 'fine' }],
  );
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir } });
  await ui.press('F');
  await ui.type('pick one');
  await ui.press('return');
  await settle(4); // the turn is running, held
  ui.backend.press({ name: 's', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).toContain('Sessions ·');
  model.release();
  await settle(20);
  expect(ui.backend.lastFrame).toContain('Which one?');
  expect(ui.backend.lastFrame).not.toContain('Sessions ·');
  await ui.press('escape'); // dismisses the question, not the picker
  await settle(20);
  expect(ui.backend.lastFrame).toContain('Sessions ·');
  ui.app.unmount();
});

test('a write’s y/n that arrives while the picker is up is drawn over it and answered first — `n` declines, it is not typed into the filter', async () => {
  const dir = dirOf();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-picker-yn-')));
  const model = new ScriptedModel();
  model.script([{ hold: true }, { tool: 'run_command', args: { command: 'echo hi' } }], [{ text: 'declined, fine' }]);
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir }, shell: { roots: [root] } });
  await ui.press('F');
  await ui.type('run it');
  await ui.press('return');
  await settle(4); // the turn is running, held
  ui.backend.press({ name: 's', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).toContain('Sessions ·');
  model.release();
  // The old loop hopped two settles at a time; the count keeps that wall time.
  await settleUntil(() => ui.backend.lastFrame!.includes('echo hi'), 200, 'the command\'s block');
  expect(ui.backend.lastFrame).toContain('echo hi');
  expect(ui.backend.lastFrame).not.toContain('Sessions ·');
  await ui.press('n'); // declines the write
  await settle(20);
  const frame = ui.backend.lastFrame!;
  expect(frame).toContain('Sessions ·');
  expect(rowOf(frame, 'filter ❯')).toMatch(/filter ❯\s*│/);
  ui.app.unmount();
});

test('an error the chat showed before the picker opened does not hide the picker’s own notice', async () => {
  const dir = dirOf();
  const t = await boot(dir, 'only answer');
  await t.ui.press('F');
  await t.ask('only question');
  await t.command('/resume 99');
  expect(t.ui.backend.lastFrame).toContain('/resume takes a number');
  await t.chord('s');
  expect(t.ui.backend.lastFrame).not.toContain('/resume takes a number');
  await t.chord('x'); // this chat's own session: refused, and the notice says why
  expect(flat(t.ui.backend.lastFrame!)).toContain(flat('"only question" is the session in this chat'));
  t.ui.app.unmount();
});

// A command the model ran, confirmed, then the answer — a block with a fold line to click.
const upAt = async (ui: Awaited<ReturnType<typeof bootApp>>, text: string) => {
  await settleUntil(() => ui.backend.lastFrame!.includes(text), 200, `"${text}" on screen`);
};
const clickRow = async (ui: Awaited<ReturnType<typeof bootApp>>, text: string) => {
  const y = ui.backend.lastFrame!.split('\n').findIndex((r) => r.includes(text));
  ui.backend.mouse('down', 12, y);
  ui.backend.mouse('up', 12, y);
  await settle(6);
  return y;
};
const PAGER_HINT = 'PgUp/PgDn scroll · Esc close';

test('a click over the picker reaches nothing it hides: no pager opens over it, and none is waiting once it closes', async () => {
  const dir = dirOf();
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'seq 1 300' } }], [{ text: 'Done counting.' }]);
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir }, shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('count');
  await ui.press('return');
  await upAt(ui, 'Confirm write: run_command');
  await ui.press('y');
  await upAt(ui, 'Done counting.');
  await settle(8);
  // The tall block is one record inside the stretch: a click opens that level, and its
  // line is where a click on the block's body would land — under the picker it reaches
  // nothing.
  await clickRow(ui, '+ 1 command');
  const y = ui.backend.lastFrame!.split('\n').findIndex((r) => r.includes('seq 1 300 ·'));
  expect(y).toBeGreaterThan(0);
  ui.backend.press({ name: 's', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).toContain('Sessions ·');
  ui.backend.mouse('down', 12, y); // where the tall block's fold line was
  ui.backend.mouse('up', 12, y);
  await settle(6);
  expect(ui.backend.lastFrame).toContain('Sessions ·');
  expect(ui.backend.lastFrame).not.toContain(PAGER_HINT);
  await ui.press('escape'); // the picker closes: the conversation, not a pager
  expect(ui.backend.lastFrame).not.toContain(PAGER_HINT);
  expect(ui.backend.lastFrame).toContain('Done counting.');
  ui.app.unmount();
});

test('while a y/n is drawn in the picker’s place, a click reaches the conversation it shows', async () => {
  const dir = dirOf();
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'seq 1 5' } }],
    [{ text: 'Done counting.' }],
    [{ hold: true }, { tool: 'run_command', args: { command: 'echo hi' } }],
    [{ text: 'Declined, fine.' }],
  );
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir }, shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('count');
  await ui.press('return');
  await upAt(ui, 'Confirm write: run_command');
  await ui.press('y');
  await upAt(ui, 'Done counting.');
  await settle(8);
  // The command's block is a record inside its stretch: open it while no picker is up,
  // so the click after the y/n lands on the conversation the y/n shows.
  await clickRow(ui, '+ 1 command');
  await ui.type('say hi');
  await ui.press('return');
  await settle(4); // held
  ui.backend.press({ name: 's', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).toContain('Sessions ·');
  model.release();
  await upAt(ui, 'Confirm write: run_command');
  expect(ui.backend.lastFrame).not.toContain('Sessions ·');
  expect(ui.backend.lastFrame).not.toContain('│ 5');
  await clickRow(ui, 'seq 1 5 ·'); // opens the fold, as it does with no picker behind
  expect(ui.backend.lastFrame).toContain('│ 5');
  await ui.press('n');
  await settle(20);
  expect(ui.backend.lastFrame).toContain('Sessions ·');
  ui.app.unmount();
});

test('the picker goes with the chat when it closes', async () => {
  const dir = dirOf();
  const t = await boot(dir, 'an answer');
  await t.ui.press('F');
  await t.ask('a question');
  await t.chord('s');
  expect(t.ui.backend.lastFrame).toContain('Sessions ·');
  t.ui.backend.press({ name: ']', ctrl: true }); // Ctrl+] closes the chat, whatever holds its keys
  await settle();
  expect(t.ui.backend.lastFrame).not.toContain('Sessions ·');
  t.ui.backend.press({ name: ']', ctrl: true }); // and opens it again
  await settle();
  expect(t.ui.backend.lastFrame).not.toContain('Sessions ·');
  expect(t.ui.backend.lastFrame).toContain('an answer');
  t.ui.app.unmount();
});

// A standing picker mutes the capitals (`ui.modalActive`, which the trigger gates
// read): with the keyboard at the plugin's side — nothing but the triggers stands
// between those letters and the doors they open — `F`, `J` and `L` open nothing over
// the picker, refocus nothing, and the picker keeps the frame it had.
test('a standing picker mutes the capitals: F, J and L open nothing over it and leave it standing', async () => {
  // A guest screen to dock the chat beside: its keys component is furniture (always
  // mounted) and it holds `host` for what the test reads of the keyboard's house.
  let host: any = null;
  const make = (mk: any) => [mk('boards', {
    name: 'boards',
    keycaps: () => ['c card'],
    components: {
      keys: (api: any) => function Keys() {
        host = api.host;
        api.host.useInputHandler({ mode: 'consume', priority: () => 50, handler: () => false });
        return null;
      },
      view: (api: any) => function View() {
        return api.ui.h(api.ui.Text, null, 'BOARD-SURFACE');
      },
    },
  })];
  const ui = await bootApp(new ScriptedModel(), 160, 40, make as never, { sessions: { dir: dirOf() } }, { chatMode: 'panel' });
  const press = async (key: { name: string; ctrl?: boolean }) => { ui.backend.press(key); await settle(); };
  await press({ name: 's', ctrl: true }); // the picker, on the chat's key
  expect(ui.backend.lastFrame).toContain('Sessions ·');
  // The keyboard goes back to the plugin's side: the picker stands on its own.
  await press({ name: ']', ctrl: true });
  expect(host!.store.chat!.focus).toBe('plugin');
  for (const name of ['F', 'J', 'L']) {
    const before = ui.backend.lastFrame;
    await press({ name });
    // Nothing opened, nothing refocused: the picker's frame is untouched, no log and
    // no work picker stands over or beside it, and the keyboard keeps its house.
    expect(ui.backend.lastFrame).toBe(before);
    expect(ui.backend.lastFrame).toContain('Sessions ·');
    expect(ui.backend.lastFrame).not.toMatch(/╭─ Log/);
    expect(stripUp(ui)).toBe(false);
    expect(host!.store.chat!.focus).toBe('plugin');
  }
  // The picker is alive, not frozen: with the keyboard back at the chat its own Esc
  // still closes it.
  await press({ name: ']', ctrl: true });
  expect(host!.store.chat!.focus).toBe('chat');
  await press({ name: 'escape' });
  expect(ui.backend.lastFrame).not.toContain('Sessions ·');
  ui.app.unmount();
});

test('a session taken by another process after the list was read: ⏎ is refused and the picker stays; a rename of one whose file is gone says so', async () => {
  const dir = dirOf();
  const t = await boot(dir, 'taken answer', 'mine answer');
  await t.ui.press('F');
  await t.ask('taken question');
  await t.command('/new');
  await t.ask('mine question');
  await t.chord('s');
  const taken = sessionIdOf(fileWith(dir, 'taken question')!.n);
  const home = homeIn(dir, taken);
  expect(acquireLock(home, taken, 'another-process').status).toBe('acquired'); // this pid, alive: held
  await t.ui.press('down', 'return');
  let frame = t.ui.backend.lastFrame!;
  expect(frame).toContain('Sessions · all · 2');
  expect(flat(frame)).toContain(flat('"taken question" is open in another flow-assist process — it cannot be opened here'));
  expect(rowOf(frame, 'taken question')).toContain('in use elsewhere');
  expect(frame).not.toContain('taken answer');

  fs.rmSync(lockPath(home, taken)); // let go; the picker opened again reads it free
  await t.ui.press('escape');
  await t.chord('s');
  await t.ui.press('down');
  fs.rmSync(path.join(home, `${taken}.json`)); // and then its file goes
  await t.chord('r');
  await t.chord('u');
  await t.ui.type('Too late');
  await t.ui.press('return');
  frame = t.ui.backend.lastFrame!;
  expect(flat(frame)).toContain(flat('"taken question" is gone — its file was removed'));
  expect(frame).not.toContain('Renamed to');
  t.ui.app.unmount();
});

test('^p moves a session from another project into the current one, journal included — a held one and this chat\'s own are refused', async () => {
  const dir = dirOf();
  const appA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-picker-projA-')));
  const appB = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-picker-projB-')));

  // A session in project A, left with no live lock (the process closed).
  const modelA = new ScriptedModel();
  modelA.script([{ text: 'answer from a' }], [{ text: 'answer from a2' }]);
  const uiA = await bootApp(modelA, 100, 28, undefined, { sessions: { dir }, shell: { roots: [appA] } });
  await uiA.press('F');
  await uiA.type('question in a');
  await uiA.press('return');
  await settle(20);
  await uiA.type('/new'); // a second session in the same project, to hold and refuse a move on
  await uiA.press('return');
  await settle(4);
  await uiA.type('held question in a');
  await uiA.press('return');
  await settle(20);
  await uiA.press('escape', 'escape');
  uiA.app.unmount();

  const homeA = homeIn(dir, sessionIdOf(fileWith(dir, 'question in a')!.n));
  const heldId = sessionIdOf(fileWith(dir, 'held question in a')!.n);
  expect(acquireLock(homeA, heldId, 'another-process').status).toBe('acquired'); // simulates a live process holding it

  // The current chat, in project B, with its own open session.
  const modelB = new ScriptedModel();
  modelB.script([{ text: 'answer from b' }]);
  const uiB = await bootApp(modelB, 100, 28, undefined, { sessions: { dir }, shell: { roots: [appB] } });
  await uiB.press('F');
  await uiB.type('question in b');
  await uiB.press('return');
  await settle(20);
  const chord = async (name: string) => { uiB.backend.press({ name, ctrl: true }); await settle(); };

  await chord('s'); // opens the picker on every project, this one's group first
  let frame = uiB.backend.lastFrame!;
  expect(frame).toContain('Sessions · all · 3');

  // Row 0: this chat's own (B) — refused.
  await chord('p');
  frame = uiB.backend.lastFrame!;
  expect(flat(frame)).toContain(flat('"question in b" is the session in this chat — switch away first'));
  expect(fs.existsSync(path.join(homeIn(dir, sessionIdOf(fileWith(dir, 'question in b')!.n)), `${sessionIdOf(fileWith(dir, 'question in b')!.n)}.json`))).toBe(true);

  // Row 1: project A's newest session — held elsewhere — refused.
  await uiB.press('down');
  expect(uiB.backend.lastFrame).toContain('held question in a');
  await chord('p');
  frame = uiB.backend.lastFrame!;
  expect(flat(frame)).toContain(flat('"held question in a" is open in another flow-assist process — it cannot be moved'));
  expect(fs.existsSync(path.join(homeA, `${heldId}.json`))).toBe(true);

  // Row 2: project A's free session — moves. (The active row, marked '›', is now the
  // one below "held question in a" — the plain "question in a".)
  await uiB.press('down');
  await chord('p');
  frame = uiB.backend.lastFrame!;
  expect(flat(frame)).toContain(flat('Moved «question in a» to'));
  expect(flat(frame)).toContain(flat(appB));
  const movedId = sessionIdOf(fileWith(dir, 'question in a')!.n);
  const homeB = projectHome(dir, appB);
  expect(fs.existsSync(path.join(homeB, `${movedId}.json`))).toBe(true);
  expect(JSON.parse(fs.readFileSync(path.join(homeB, `${movedId}.json`), 'utf8')).project).toBe(appB);
  expect(fs.existsSync(journalPath(homeB, movedId))).toBe(true);
  expect(fs.existsSync(path.join(homeA, `${movedId}.json`))).toBe(false); // gone from where it was

  // Tab lands on this project only — and the moved row belongs here now.
  await uiB.press('tab');
  frame = uiB.backend.lastFrame!;
  expect(frame).toContain('Sessions · 2');
  expect(frame).toContain('question in a');

  uiB.app.unmount();
});


test('returning from rename reads the brain again, so a session added behind the picker appears', async () => {
  const dir = dirOf();
  const t = await boot(dir, 'behind the picker');
  await t.ui.press('F');
  await t.ask('behind the picker question');
  await t.chord('s');
  expect(t.ui.backend.lastFrame).toContain('Sessions · all · 1');
  await t.chord('r'); // a rename is being typed: a registry change is not read now

  // The brain comes to hold a session while the rename is typed — here a file appears
  // and the registry moves, as a headless session parking or a job ending would.
  const source = fileWith(dir, 'behind the picker question')!;
  const sid = sessionIdOf(source.n);
  const copy = newSessionId();
  fs.writeFileSync(path.join(homeIn(dir, sid), `${copy}.json`), JSON.stringify({ ...source.s, id: copy, title: 'appeared meanwhile' }), { mode: 0o600 });
  (t.ui.brain as unknown as { registry: { create(): unknown } }).registry.create();
  await settle();

  await t.ui.press('escape'); // back to the list
  await settle();
  expect(t.ui.backend.lastFrame).toContain('appeared meanwhile');
  t.ui.app.unmount();
});

test('a brain that cannot list the sessions says so instead of an empty picker', async () => {
  const model = new ScriptedModel();
  const ui = await bootApp(model, 100, 28, undefined, {}, {
    brainClient: (local) => overlay(local, (prop) => (prop === 'sessions' ? () => Promise.reject(new Error('sessions: the brain is gone')) : undefined)),
  });
  await ui.press('F');
  ui.backend.press({ name: 's', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).toContain('sessions: the brain is gone');
  await ui.close();
});

test('a rename that lands still says why the list could not be read again', async () => {
  const dir = dirOf();
  const model = new ScriptedModel();
  model.script([{ text: 'a renamed answer' }]);
  let fail = false;
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir } }, {
    brainClient: (local) => overlay(local, (prop) => (prop === 'sessions'
      ? () => (fail ? Promise.reject(new Error('sessions: the brain is gone')) : local.sessions())
      : undefined)),
  });
  await ui.press('F');
  await ui.type('rename me');
  await ui.press('return');
  await settle(20);
  ui.backend.press({ name: 's', ctrl: true });
  await settle();
  ui.backend.press({ name: 'r', ctrl: true });
  await settle();
  fail = true; // the write lands; the list that follows cannot be read
  await ui.type('a new name');
  await ui.press('return');
  await settle();
  expect(ui.backend.lastFrame).toContain('sessions: the brain is gone');
  await ui.close();
});

test('a picker write lost with the brain draws the standing line, not the wire’s words', async () => {
  const dir = dirOf();
  const model = new ScriptedModel();
  model.script([{ text: 'an answer before the loss' }]);
  let down = false;
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir } }, {
    brainClient: (local) => overlay(local, (prop) => {
      if (prop === 'connection') return down ? 'down' : 'up';
      if (prop === 'rename') return () => Promise.resolve({ refused: 'rename: the request was lost with the connection' });
      return undefined;
    }),
  });
  await ui.press('F');
  await ui.type('a question');
  await ui.press('return');
  await settle(20);
  ui.backend.press({ name: 's', ctrl: true });
  await settle();
  ui.backend.press({ name: 'r', ctrl: true });
  await settle();
  down = true;
  await ui.type('a name');
  await ui.press('return');
  await settle();
  expect(ui.backend.lastFrame).toContain(BRAIN_GONE);
  expect(ui.backend.lastFrame).not.toContain('lost with the connection');
  await ui.close();
});

test('a busy session\'s outcome cell says working first', async () => {
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-picker-outcome-')));
  const dir = dirOf();
  const agent = path.join(hostStateDir(), 'agents', 'picker-outcome.md');
  fs.mkdirSync(path.dirname(agent), { recursive: true });
  fs.writeFileSync(agent, '---\ndescription: picker outcome pipeline\nauto: reads\nwrites: ask\n---\nTidy the workspace.\n');
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'the tidy finished' } }],
    // The declaration lands, and the run still works: the row's status is a fact.
    [{ hold: true }, { text: 'Done.' }],
  );
  let door: BrainClient | undefined;
  const ui = await bootApp(model, 220, 40, undefined, { sessions: { dir }, shell: { roots: [project] } }, {
    startDir: project,
    brainClient: (local) => (door = local),
  });
  await ui.press('F');
  const out = await door!.pipelineLaunch({ agentFile: 'picker-outcome', project, dedupeKey: 'picker-outcome-1', source: { kind: 'person' }, caughtUp: true });
  if ('refused' in out) throw new Error(out.refused);
  const run = ui.brain!.registry.bySession(out.sessionId)!;
  await settleUntil(() => !!run.outcome && model.held);

  ui.backend.press({ name: 's', ctrl: true });
  await settle(10);
  let frame = ui.backend.lastFrame!;
  // A declaration is not a terminal state: the working status comes FIRST, then the run's
  // catch-up stamp, and `done` never reads as "finished now" while the mirror says the run
  // works.
  expect(rowOf(frame, 'the tidy finished')).toContain('working — caught up — done — the tidy finished');

  // Let the run rest and read the list from disk again: the exact stamp survives the
  // session reader, so the declaration still stands without a live row to carry it.
  await ui.press('escape');
  model.release();
  await settleUntil(() => run.closed);
  const rows = await door!.sessions();
  const row = rows.find((r) => r.id === out.sessionId)!;
  expect(row.outcome?.at).toMatch(OUTCOME_AT);
  expect(row.outcome?.summary).toBe('the tidy finished');
  expect(row.outcome?.caughtUp).toBe(true);

  ui.backend.press({ name: 's', ctrl: true });
  await settle(10);
  frame = ui.backend.lastFrame!;
  // Exact: the cell is the stamp and the declaration alone. `working —` belongs ONLY to a
  // row whose status is working; any other prefix (`idle —`, a stray `done —`) fails.
  expect(rowOf(frame, 'the tidy finished')).toContain('caught up — done — the tidy finished');
  expect(frame).not.toContain('working —');
  expect(frame).not.toContain('idle —');
  await ui.close();
});

test("a pipeline run's row says where it came from, keeps its own title, and ⏎ opens it as a live session held here", async () => {
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-picker-run-')));
  const dir = dirOf();
  const agent = path.join(hostStateDir(), 'agents', 'picker-run.md');
  fs.mkdirSync(path.dirname(agent), { recursive: true });
  fs.writeFileSync(agent, '---\ndescription: picker run pipeline\nauto: reads\nwrites: ask\n---\nRelease the notes.\n');
  const model = new ScriptedModel();
  model.script([{ text: 'plain answer' }], [{ hold: true }]);
  let door: BrainClient | undefined;
  const ui = await bootApp(model, 220, 40, undefined, { sessions: { dir }, shell: { roots: [project] } }, {
    startDir: project,
    brainClient: (local) => (door = local),
  });
  await ui.press('F');
  await ui.type('plain question');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame!.includes('plain answer'), 200, 'the ordinary answer');
  // A schedule's run starts only an agent file the person has started before.
  const hit = resolveAgent('picker-run', findAgents({ config: ui.config as never, cwd: project, plugins: [] }));
  if (!hit.ok) throw new Error(hit.message);
  if (!recordAgentStart(hit.agent)) throw new Error('could not record trust for @picker-run');
  const out = await door!.pipelineLaunch({
    agentFile: 'picker-run', project, pipeline: 'release-notes',
    dedupeKey: 'picker-run-1', source: { kind: 'schedule', id: '09:00' },
  });
  if ('refused' in out) throw new Error(out.refused);
  await settleUntil(() => model.held, 200, "the run's held turn");

  ui.backend.press({ name: 's', ctrl: true });
  await settle(10);
  let frame = ui.backend.lastFrame!;
  // The run's row keeps its own title (`<pipeline> · <trigger>`) and draws the source
  // line; an ordinary session's row draws no source words.
  const runRow = rowOf(frame, 'release-notes');
  expect(runRow).toContain('release-notes · schedule 09:00');
  expect(runRow).toContain('pipeline · schedule 09:00');
  expect(runRow).toContain('here');
  expect(rowOf(frame, 'plain question')).toContain('this chat');
  expect(rowOf(frame, 'plain question')).not.toContain('pipeline ·');

  // Filter to the run alone: the row keeps its words and the hint offers open.
  await ui.type('release');
  await settle();
  frame = ui.backend.lastFrame!;
  expect(frame).toContain('Sessions · all · 1 of 2');
  expect(rowOf(frame, 'release-notes')).toContain('pipeline · schedule 09:00');
  expect(frame).toContain('⏎ open');
  // ⏎ on a run the brain drives (shown as `here`) opens it as any live session of this brain.
  await ui.press('return');
  await settleUntil(() => (ui.backend.lastFrame ?? '').includes('[Pipeline run: schedule «09:00»'), 200, 'the run opened');
  expect(ui.backend.lastFrame).not.toContain('Sessions ·');
  expect(ui.backend.lastFrame).toContain('"release-notes · schedule 09:00"');
  await ui.close();
});
