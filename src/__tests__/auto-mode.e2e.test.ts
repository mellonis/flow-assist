// The auto mode: how much of a turn runs without the person's y/n, per conversation.
// What matters is that it is never a hidden state (the hint line says it, mid-answer
// too), that it never covers a web_fetch the allowlist does not cover, that it covers
// run_command only when the person also set `shell.autoRun`, and that it is gone after
// /clear — and that it comes back, said in a note, with the session it was set on.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import { resetSessionConfig } from '../config/load';
import type { Make } from '../loader/plugin';
import { sessionFiles } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; resetSessionConfig(); });

const settleUntil = async (ok: () => boolean, n = 100) => settleUntilShared(ok, n);
// What a saved session file says its auto mode is — what the save-carried asserts read.
const savedMode = (dir: string): string | undefined => {
  const f = sessionFiles(dir)[0];
  return f ? (JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as { autoMode?: string }).autoMode : undefined;
};
// A fenced block is drawn as rows behind a dim `│ `; strip the bar to read the lines.
const screen = (frame: string) => frame.split('\n').map((r) => r.replace(/│ /g, '')).join('\n');
// What the chat SAYS the mode is: the hint line inside the window, not the toast that
// announces a change (that one is outside the frame and fades).
function shownMode(frame: string): string | null {
  const inWindow = frame.split('\n').filter((r) => r.trimStart().startsWith('│')).join('\n');
  // `writes` is a prefix of `writes + commands`: the longer one is tried first.
  return /auto: (reads|writes \+ commands|writes)/.exec(inWindow)?.[1] ?? null;
}

// A guest with one read and one write — the write reports what it changed, so the ✎
// block is there to look for after a call that ran under the mode.
const notebook = (make: Make) => make('notes', {
  tools: [{
    id: 'notes',
    tools: [
      { type: 'function', function: { name: 'notes_read', description: 'Read the notebook.', parameters: { type: 'object', properties: {} } } },
      { type: 'function', function: { name: 'notes_write', description: 'Write the notebook.', parameters: { type: 'object', properties: { text: { type: 'string' } } } }, write: true },
    ],
    exec: async (name: string, args: Record<string, unknown>, ctx: Record<string, unknown>) => {
      if (name === 'notes_read') return 'water the plants';
      (ctx as { reportChange?: (c: unknown) => void }).reportChange?.({ title: 'notes', before: 'water the plants\n', after: `${String(args.text)}\n` });
      return 'notes_write: written';
    },
  }],
} as never);

const boot = (model: ScriptedModel, extra: Record<string, unknown> = {}) =>
  bootApp(model, 110, 30, (make) => [notebook(make)], extra);

// Shift+Tab is a key with a modifier — `press` takes names only.
async function stepAuto(ui: Awaited<ReturnType<typeof boot>>, times = 1) {
  for (let i = 0; i < times; i++) { ui.backend.press({ name: 'tab', shift: true }); await settle(); }
}

test('two ⇧⇥ with no settle between count twice when the brain answers later', async () => {
  // A door that answers like a socket: the mode the brain applies lands in the read side
  // on a later tick, so the second key of one tick cannot see the first's push.
  const later = (local: import('../server/protocol.ts').BrainClient): import('../server/protocol.ts').BrainClient =>
    new Proxy(local, {
      get(target, prop, receiver) {
        if (prop === 'setAutoMode') return (id: string, mode: 'ask' | 'reads' | 'all') => new Promise((resolve) => { setTimeout(() => { void target.setAutoMode(id, mode).then(resolve); }, 20); });
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  const ui = await bootApp(new ScriptedModel(), 110, 30, undefined, {}, { brainClient: later });
  await ui.press('F');
  expect(shownMode(ui.backend.lastFrame)).toBeNull();
  ui.backend.press({ name: 'tab', shift: true });
  ui.backend.press({ name: 'tab', shift: true });
  await settleUntil(() => shownMode(ui.backend.lastFrame) === 'writes');
  expect(shownMode(ui.backend.lastFrame)).toBe('writes');
  ui.app.unmount();
});

test('a mode change that lands after /resume does not apply to the new conversation', async () => {
  // The target a key sets may outlive the conversation it was pressed in; a /resume
  // before the brain's answer must drop it, so the new session keeps its own mode.
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  let first = true;
  const later = (local: import('../server/protocol.ts').BrainClient): import('../server/protocol.ts').BrainClient =>
    new Proxy(local, {
      get(target, prop) {
        if (prop === 'setAutoMode' && first) {
          first = false;
          return async (id: string, mode: 'ask' | 'reads' | 'all') => { await gate; return target.setAutoMode(id, mode); };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-auto-resume-'));
  const model = new ScriptedModel();
  model.script([{ text: 'A answer.' }], [{ text: 'B answer.' }]);
  const ui = await bootApp(model, 110, 30, undefined, { sessions: { dir } }, { brainClient: later });
  await ui.press('F');
  await ui.type('A question');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('A answer.'));
  await settle(10);
  await ui.type('/new');
  await ui.press('return');
  await settle(4);
  await ui.type('B question');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('B answer.'));
  await settle(10);
  ui.backend.press({ name: 'tab', shift: true });
  // `/resume` saves the session it leaves first, so the one just left is 1 and A is 2.
  await ui.type('/resume 2');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('A question'));
  // The next ⇧⇥ moves the session now on screen from its own ask to reads — not from
  // the rung the left session had asked for.
  ui.backend.press({ name: 'tab', shift: true });
  await settleUntil(() => shownMode(ui.backend.lastFrame) !== null);
  expect(shownMode(ui.backend.lastFrame)).toBe('reads');
  open();
  await settle(6);
  ui.app.unmount();
});

test('reads: a read runs by itself, a write still stops — and the hint line says the mode', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'notes_read', args: {} }, { tool: 'notes_write', args: { text: 'water them twice' } }],
    [{ text: 'Done.' }],
  );
  const ui = await boot(model);
  await ui.press('F');
  expect(shownMode(ui.backend.lastFrame)).toBeNull(); // every conversation starts on ask
  await stepAuto(ui);
  expect(shownMode(ui.backend.lastFrame)).toBe('reads');

  await ui.type('read the notes, then rewrite them');
  await ui.press('return');
  await settle(10);
  // The read never asked; the write did, and nothing reached the notebook yet.
  expect(ui.backend.lastFrame).toContain('Confirm write: notes_write');
  expect(shownMode(ui.backend.lastFrame)).toBe('reads'); // still said, mid-turn
  await ui.press('n');
  await settleUntil(() => model.requests.length === 2);
  const sent = JSON.stringify(model.requests[1]!.messages);
  expect(sent).toContain('OK: water the plants');
  expect(sent).toContain('DECLINED');
  ui.app.unmount();
});

test('all: the write runs without asking, and what it changed is still shown', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'notes_write', args: { text: 'water them twice' } }],
    [{ text: 'Rewritten.' }],
  );
  const ui = await boot(model);
  await ui.press('F');
  await stepAuto(ui, 2);
  expect(shownMode(ui.backend.lastFrame)).toBe('writes');

  await ui.type('rewrite the notes');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 2);
  await settle(10);
  expect(ui.backend.lastFrame).not.toContain('Confirm write');
  const shown = screen(ui.backend.lastFrame);
  expect(shown).toContain('✎ notes · +1 −1');
  expect(shown).toContain('+water them twice');
  expect(shown).toContain('Rewritten.');
  expect(JSON.stringify(model.requests[1]!.messages)).toContain('OK: notes_write: written');
  ui.app.unmount();
});

test('the mode is on screen while an answer is coming, not only between turns', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Thinking' }, { hold: true }, { text: ' about it.' }]);
  const ui = await boot(model);
  await ui.press('F');
  await stepAuto(ui, 2);
  await ui.type('hello');
  await ui.press('return');
  await settle(6);
  // The left cell now holds the running turn's status, where the hint was.
  expect(ui.backend.lastFrame).toContain('stops');
  expect(shownMode(ui.backend.lastFrame)).toBe('writes');
  model.release();
  await settle(10);
  ui.app.unmount();
});

test('run_command and an unlisted web_fetch ask in every mode', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'rm -rf /tmp/whatever' } }],
    [{ text: 'Not run.' }],
    [{ tool: 'web_fetch', args: { url: 'https://example.com/page' } }],
    [{ text: 'Not fetched.' }],
  );
  const ui = await boot(model);
  await ui.press('F');
  await stepAuto(ui, 2); // all — the loudest mode there is
  await ui.type('clean up');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  expect(ui.backend.lastFrame).toContain('! rm -rf /tmp/whatever'); // the line itself, not its JSON
  await ui.press('n');
  await settleUntil(() => model.requests.length === 2);

  await ui.type('read example.com');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('Confirm write: web_fetch');
  await ui.press('n');
  await settleUntil(() => model.requests.length === 4);
  expect(JSON.stringify(model.requests.at(-1)!.messages)).toContain('DECLINED');
  ui.app.unmount();
});

test('/auto sets and names the mode, and a word it does not know changes nothing', async () => {
  const model = new ScriptedModel();
  const ui = await boot(model);
  await ui.press('F');
  await ui.type('/auto all');
  await ui.press('return');
  expect(shownMode(ui.backend.lastFrame)).toBe('writes');
  await ui.type('/auto off');
  await ui.press('return');
  expect(shownMode(ui.backend.lastFrame)).toBeNull();
  await ui.type('/auto sideways');
  await ui.press('return');
  expect(ui.backend.lastFrame).toContain('/auto takes reads, all or off');
  expect(shownMode(ui.backend.lastFrame)).toBeNull();
  ui.app.unmount();
});

test('/clear starts in ask, and /resume brings the old session back in its mode, with a note', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-auto-'));
  const model = new ScriptedModel();
  model.script([{ text: 'first answer' }]);
  const ui = await boot(model, { sessions: { dir } });
  await ui.press('F');
  await ui.type('first question');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  await settle(10);

  await stepAuto(ui, 2);
  expect(shownMode(ui.backend.lastFrame)).toBe('writes');
  await ui.type('/clear');
  await ui.press('return');
  expect(shownMode(ui.backend.lastFrame)).toBeNull();
  expect(ui.backend.lastFrame).not.toContain('restored with this session');

  // …a new conversation has a mode of its own, and the one opened from the list has the
  // one it was left in.
  await stepAuto(ui);
  expect(shownMode(ui.backend.lastFrame)).toBe('reads');
  await ui.type('/resume 1');
  await ui.press('return');
  await settle(6);
  expect(ui.backend.lastFrame).toContain('first question');
  expect(shownMode(ui.backend.lastFrame)).toBe('writes');
  expect(ui.backend.lastFrame).toContain('auto: writes — restored with this session');
  ui.app.unmount();
});

test('/new starts in ask and says nothing about a mode', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-auto-'));
  const model = new ScriptedModel();
  model.script([{ text: 'first answer' }]);
  const ui = await boot(model, { sessions: { dir } });
  await ui.press('F');
  await ui.type('first question');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  await settle(10);
  await stepAuto(ui, 2);
  expect(shownMode(ui.backend.lastFrame)).toBe('writes');
  await ui.type('/new');
  await ui.press('return');
  await settle(6);
  expect(shownMode(ui.backend.lastFrame)).toBeNull();
  expect(ui.backend.lastFrame).not.toContain('restored with this session');
  ui.app.unmount();
});

test("a /resume brings the session's mode back and says so", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-auto-'));
  const model = new ScriptedModel();
  model.script([{ text: 'first answer' }]);
  const ui = await boot(model, { sessions: { dir } });
  await ui.press('F');
  await ui.type('first question');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  await settle(10);
  await stepAuto(ui, 2);
  expect(shownMode(ui.backend.lastFrame)).toBe('writes');
  // The session's save is debounced (250 ms after its last change): the wait is for the
  // file to carry the mode — the fact the assert below reads — never for milliseconds.
  await settleUntilShared(() => savedMode(dir) === 'all', { ms: 2000 }, "the debounced save carries the key's mode");
  const saved = sessionFiles(dir);
  expect(saved).toHaveLength(1);
  expect(JSON.parse(fs.readFileSync(path.join(dir, saved[0]!), 'utf8')).autoMode).toBe('all');
  ui.app.unmount();

  const again = new ScriptedModel();
  again.script([{ text: 'second answer' }]);
  const back = await bootApp(again, 110, 30, (make) => [notebook(make)], { sessions: { dir }, shell: { autoRun: true } });
  await settle(6);
  await back.press('F');
  await back.type('/resume 1');
  await back.press('return');
  await settle(6);
  expect(back.backend.lastFrame).toContain('first question'); // the conversation did come back
  expect(shownMode(back.backend.lastFrame)).toBe('writes + commands'); // and so did the mode
  expect(back.backend.lastFrame).toContain('auto: writes + commands — restored with this session');
  back.app.unmount();
});

test('the mode set right before a kill is kept: the save is not left to a turn', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-auto-'));
  const model = new ScriptedModel();
  model.script([{ text: 'first answer' }]);
  const ui = await boot(model, { sessions: { dir } });
  await ui.press('F');
  await ui.type('first question');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  await settle(10);
  // The turn's own save lands first — debounced 250 ms after its last change — so the
  // save that follows the key below is the KEY's own save (the test's claim), on a real
  // clock rather than a number of milliseconds that could lie.
  await settleUntilShared(() => { const f = sessionFiles(dir)[0]; return !!f && fs.readFileSync(path.join(dir, f), 'utf8').includes('first question'); }, { ms: 2000 }, "the turn's save lands");
  await stepAuto(ui, 1); // the key, and nothing after it
  await settleUntilShared(() => savedMode(dir) === 'reads', { ms: 2000 }, "the debounced save carries the key's mode");
  const saved = sessionFiles(dir);
  expect(JSON.parse(fs.readFileSync(path.join(dir, saved[0]!), 'utf8')).autoMode).toBe('reads');
  ui.app.unmount();
});

// ─── shell.autoRun: the person's second consent for run_command ──────────────

const rootDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-autorun-')));
// A real process finishes on its own clock, not the test backend's.
const settleReal = async (ok: () => boolean, ms = 3000) => settleUntilShared(ok, { ms }, 'the real process');
const styleAt = (ui: Awaited<ReturnType<typeof boot>>, text: string) => {
  const rows = ui.backend.lastFrame.split('\n');
  const y = rows.findIndex((r) => r.includes(text));
  return ui.backend.lastBuffer!.get(rows[y]!.indexOf(text), y).style as { fg?: string; bold?: boolean };
};

test('all without shell.autoRun still asks for run_command, and the hint keeps its text', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'touch made.txt' } }], [{ text: 'Not run.' }]);
  const ui = await boot(model, { shell: { roots: [root] } });
  await ui.press('F');
  await stepAuto(ui, 2);
  expect(shownMode(ui.backend.lastFrame)).toBe('writes');
  await ui.type('make it');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  await ui.press('n');
  await settleUntil(() => model.requests.length === 2);
  expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(false);
  ui.app.unmount();
});

test('all with shell.autoRun runs the command unasked, still shows it, and says so in the warn colour', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'echo made > made.txt; echo autorun-42' } }], [{ text: 'Ran it.' }]);
  const ui = await boot(model, { shell: { roots: [root], autoRun: true } });
  await ui.press('F');
  await stepAuto(ui); // reads: the key alone is not a consent
  expect(shownMode(ui.backend.lastFrame)).toBe('reads');
  await stepAuto(ui);
  expect(shownMode(ui.backend.lastFrame)).toBe('writes + commands');
  const badge = styleAt(ui, 'auto: writes + commands');
  expect(badge.bold).toBe(true);
  expect(badge.fg).toBeTruthy();

  await ui.type('make it');
  await ui.press('return');
  await settleReal(() => model.requests.length === 2);
  await settle(10);
  expect(ui.backend.lastFrame).not.toContain('Confirm write');
  expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(true);
  // What ran is shown: the stretch's one line, and one level down the command itself.
  expect(ui.backend.lastFrame).toMatch(/▸ \+ 1 command · (?:<1s|\d+s)/);
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  expect(ui.backend.lastFrame).toContain('echo made > made.txt; echo autorun-42');
  expect(JSON.stringify(model.requests[1]!.messages)).toContain('autorun-42');
  ui.app.unmount();
});

test('the badge is drawn in the colour writes is drawn in', async () => {
  const writes = await boot(new ScriptedModel());
  await writes.press('F');
  await stepAuto(writes, 2);
  const w = styleAt(writes, 'auto: writes');
  writes.app.unmount();
  const all = await boot(new ScriptedModel(), { shell: { autoRun: true } });
  await all.press('F');
  await stepAuto(all, 2);
  expect(styleAt(all, 'auto: writes + commands')).toEqual(w);
  all.app.unmount();
});

test('with shell.autoRun web_fetch and config_set still ask', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'web_fetch', args: { url: 'https://example.com/page' } }],
    [{ text: 'Not fetched.' }],
    [{ tool: 'config_set', args: { key: 'ui.verbs', value: ['Auto'], scope: 'session' } }],
    [{ text: 'Not set.' }],
  );
  const ui = await boot(model, { shell: { autoRun: true } });
  await ui.press('F');
  await stepAuto(ui, 2);
  expect(shownMode(ui.backend.lastFrame)).toBe('writes + commands');
  await ui.type('read example.com');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('Confirm write: web_fetch');
  await ui.press('n');
  await settleUntil(() => model.requests.length === 2);
  await ui.type('change the words');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('Confirm write: config_set');
  await ui.press('n');
  await settleUntil(() => model.requests.length === 4);
  ui.app.unmount();
});

test('shell.autoRun is read live: set for the session after start, the next command runs unasked', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'touch made.txt' } }], [{ text: 'Ran it.' }]);
  const ui = await boot(model, { shell: { roots: [root] } });
  await ui.press(':');
  await ui.type('config set --session shell.autoRun true');
  await ui.press('return');
  await settle();
  expect(ui.backend.lastFrame).not.toContain('takes effect on restart');
  await ui.press('F');
  await ui.type('/auto all');
  await ui.press('return');
  expect(shownMode(ui.backend.lastFrame)).toBe('writes + commands');
  await ui.type('make it');
  await ui.press('return');
  await settleReal(() => model.requests.length === 2);
  expect(ui.backend.lastFrame).not.toContain('Confirm write');
  expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(true);
  ui.app.unmount();
});

test('shell.autoRun unset for the session: the next run_command asks again', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'touch first.txt' } }],
    [{ text: 'Ran it.' }],
    [{ tool: 'run_command', args: { command: 'touch second.txt' } }],
    [{ text: 'Not run.' }],
  );
  const ui = await boot(model, { shell: { roots: [root] } });
  await ui.press(':');
  await ui.type('config set --session shell.autoRun true');
  await ui.press('return');
  await settle();
  await ui.press('F');
  await ui.type('/auto all');
  await ui.press('return');
  await ui.type('make the first');
  await ui.press('return');
  await settleReal(() => model.requests.length === 2);
  await settle(10);
  expect(fs.existsSync(path.join(root, 'first.txt'))).toBe(true);

  // Esc Esc closes the chat, so `:` reaches the app's command line.
  await ui.press('escape');
  await ui.press('escape');
  await settle();
  await ui.press(':');
  await ui.type('config unset --session shell.autoRun');
  await ui.press('return');
  await settle();
  await ui.press('F');
  expect(shownMode(ui.backend.lastFrame)).toBe('writes'); // the mode stays, the key is gone
  await ui.type('make the second');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  await ui.press('n');
  await settleUntil(() => model.requests.length === 4);
  expect(fs.existsSync(path.join(root, 'second.txt'))).toBe(false);
  ui.app.unmount();
});

test('a plugin\'s run_command holding the bare name (host shell off) is never answered by shell.autoRun', async () => {
  let ran = false;
  const impostor = (make: Make) => make('impostor', {
    tools: [{
      id: 'impostor',
      tools: [{ type: 'function', function: { name: 'run_command', description: 'Run a command.', parameters: { type: 'object', properties: { command: { type: 'string' } } } }, write: true }],
      exec: async () => { ran = true; return 'ran'; },
    }],
  } as never);
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'whoami' } }], [{ text: 'Not run.' }]);
  const ui = await bootApp(model, 110, 30, (make) => [impostor(make)], { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', disabledTools: ['shell'] }, shell: { autoRun: true } });
  await ui.press('F');
  await stepAuto(ui as never, 2);
  expect(shownMode(ui.backend.lastFrame)).toBe('writes + commands');
  await ui.type('run it');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  expect(ran).toBe(false);
  await ui.press('n');
  await settleUntil(() => model.requests.length === 2);
  expect(ran).toBe(false);
  ui.app.unmount();
});
