// Shell commands through the real chat: the person's `!command`, and the model's
// run_command behind the y/n. Real processes in a temp root; only the model is scripted.
// The assertions are on what the MODEL is sent as well as on the frame — a result on
// screen that never reaches the model's history looks right and is the bug.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askClock } from '../assistant/child-ask-guard.ts';
import { READ_ONLY_TASK_DECLINE } from '../assistant/confirm-policy.ts';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import { sessionFiles } from './helpers/session-files';
import type { Sent as WireMessage } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const realNow = askClock.now;
afterEach(() => { globalThis.fetch = realFetch; askClock.now = realNow; });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rootDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-shell-e2e-')));
type Sent = { role: string; content: unknown }[];
const sentTo = (m: ScriptedModel) => m.requests.at(-1)!.messages as Sent;
// A real process finishes on its own clock, not the test backend's.
const settleUntil = async (cond: () => boolean, ms = 3000, label?: string) => settleUntilShared(cond, { ms }, label);

async function boot(model: ScriptedModel, root: string, extra: Record<string, unknown> = {}, cols = 110) {
  const ui = await bootApp(model, cols, 32, undefined, { fs: { roots: [root] }, ...extra });
  await ui.press('F');
  return ui;
}

// The pickup: a restart's first chat is CLEAN and `/resume 1` is how the saved session
// reaches the screen again. (The old truth these pins stood on: the restart's first
// chat WAS the saved session — the shell's directory with it — back by itself.)
const pickUp = async (ui: Awaited<ReturnType<typeof boot>>) => {
  await ui.type('/resume 1'); // this fixture holds one session
  await ui.press('return');
  await settle(6);
};

test('!command runs in the first root, shows its output, and spends no model turn — the next message carries it', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  // Wide enough that the folded line's own cwd tail — sharing its one row with the
  // command and its outcome, instead of a dedicated line of its own — is not cut
  // by the frame regardless of how long the OS's real temp path is.
  const ui = await boot(model, root, {}, root.length + 60);
  await ui.type('!echo hello; pwd');
  await ui.press('return');
  await settleUntil(() => /echo hello; pwd · ✓/.test(ui.backend.lastFrame));
  const folded = ui.backend.lastFrame;
  expect(folded).toContain('! echo hello; pwd');
  expect(folded).toContain(root.replace(os.homedir(), '~'));
  expect(folded).toMatch(/echo hello; pwd · ✓ (?:<1s|\d+s)/);
  expect(model.requests).toHaveLength(0);

  // Folded by default, like the model's own commands — a click opens it to what it
  // printed. The command's own text already contains "hello" (even open, the
  // command's own row is still on screen), so the bar-prefixed OUTPUT row is what
  // actually proves it printed, not a bare substring match.
  // The row below the note: the command's own record (the `✓`), not the where-note
  // above it — that one names the command too, through the session's title.
  const row = ui.backend.lastFrame.split('\n').findIndex((r) => r.includes('echo hello; pwd') && r.includes('✓'));
  ui.backend.mouse('down', 12, row);
  ui.backend.mouse('up', 12, row);
  await settle(6);
  expect(ui.backend.lastFrame).toContain('│ hello');

  model.script([{ text: 'It printed hello.' }]);
  await ui.type('what did it print?');
  await ui.press('return');
  await settle(20);
  expect(model.requests).toHaveLength(1);
  const sent = sentTo(model);
  const shell = sent.find((m) => m.role === 'user' && String(m.content).startsWith('The person ran a shell command'));
  expect(shell).toBeDefined();
  expect(String(shell!.content)).toContain(`in ${root}:`);
  expect(String(shell!.content)).toContain('! echo hello; pwd');
  // Not `String(…).toContain('hello')` — the command text itself is "echo hello;
  // pwd", so that substring check passed even with the output missing entirely. A
  // line that is EXACTLY "hello" can only be the command's own printed output.
  expect(String(shell!.content).split('\n')).toContain('hello');
  // In order: the command before the question about it.
  expect(sent.indexOf(shell!)).toBeLessThan(sent.findIndex((m) => m.content === 'what did it print?'));
  ui.app.unmount();
});

test('Esc stops a running !command — its whole process group — and says so', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  const ui = await boot(model, root);
  await ui.type('!sleep 5; touch late.txt');
  await ui.press('return');
  await settle(4);
  expect(ui.backend.lastFrame).toContain('! sleep 5; touch late.txt'); // the status line says what runs
  const t0 = Date.now();
  await ui.press('escape');
  await settleUntil(() => /sleep 5; touch late\.txt · stopped/.test(ui.backend.lastFrame));
  expect(Date.now() - t0).toBeLessThan(2000);
  expect(ui.backend.lastFrame).toMatch(/sleep 5; touch late\.txt · stopped/);
  await wait(100);
  expect(fs.existsSync(path.join(root, 'late.txt'))).toBe(false);
  ui.app.unmount();
});

test('an empty ! runs nothing; a ! while an answer is coming is refused, not queued', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  const ui = await boot(model, root);
  await ui.type('!   ');
  await ui.press('return');
  await settle(4);
  expect(ui.backend.lastFrame).toContain('! runs a shell command');
  expect(ui.backend.lastFrame).not.toContain('✓');

  model.script([{ text: 'Thinking' }, { hold: true }, { text: ' done.' }]);
  await ui.press('escape'); // clear the field
  await ui.type('a question');
  await ui.press('return');
  await settle(10);
  await ui.type('!touch made.txt');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('still running');
  expect(ui.backend.lastFrame).not.toContain('queued');
  model.release();
  await settle(20);
  await wait(100);
  expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(false);
  ui.app.unmount();
});

test('a !command is part of the session: after a restart the model still has it', async () => {
  const root = rootDir();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-shell-sess-'));
  const first = new ScriptedModel();
  const a = await boot(first, root, { sessions: { dir } });
  await a.type('!echo remembered-output');
  await a.press('return');
  await settleUntil(() => a.backend.lastFrame.includes('✓'));
  expect(a.backend.lastFrame).toContain('✓');
  // The session's save is debounced (250 ms after its last change): the wait is for the
  // file to carry the command — what the restart reads — never for milliseconds.
  await settleUntil(() => { const f = sessionFiles(dir)[0]; return !!f && fs.readFileSync(path.join(dir, f), 'utf8').includes('remembered-output'); }, 2000, 'the debounced save carries the command');
  a.app.unmount();

  const model = new ScriptedModel();
  model.script([{ text: 'Yes.' }]);
  const b = await boot(model, root, { sessions: { dir } });
  await settle(6);
  await pickUp(b);
  // Restored folded (a restart's own folds always start closed) — the command's own
  // text already contains "remembered-output", so a click opens it to check the
  // OUTPUT actually survived the restart, not just the command line naming it. The row
  // clicked is the record's own (its `✓`): the where note names the command text in the
  // session title above it now (the old truth: the record row was the first row naming
  // the command).
  const row = b.backend.lastFrame.split('\n').findIndex((r) => r.includes('echo remembered-output') && r.includes('✓'));
  b.backend.mouse('down', 12, row);
  b.backend.mouse('up', 12, row);
  await settle(6);
  expect(b.backend.lastFrame).toContain('│ remembered-output');
  await b.type('still there?');
  await b.press('return');
  await settle(20);
  expect(sentTo(model).some((m) => m.role === 'user' && String(m.content).includes('remembered-output'))).toBe(true);
  // ↑ brings the command back — in shell mode now (shell-mode.e2e.test.ts covers the
  // mode itself in depth): the prompt reads `! `, not `❯ !`, and the field holds the
  // command with the `!` stripped, the way it was typed.
  await b.press('escape');
  await b.press('up');
  await b.press('up');
  expect(b.backend.lastFrame).toContain('! echo remembered-output');
  expect(b.backend.lastFrame).not.toContain('❯ !echo remembered-output');
  b.app.unmount();
});

// ─── run_command: the model's, behind the y/n ────────────────────────────────

test('run_command waits for y, shows the command itself, runs it and hands the output to the model', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'echo made > made.txt; echo tool-output-42' } }],
    [{ text: 'Done.' }],
  );
  const ui = await boot(model, root);
  await ui.type('run it');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  expect(ui.backend.lastFrame).toContain('! echo made > made.txt; echo tool-output-42');
  expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(false); // nothing before the yes
  await ui.press('y');
  await settleUntil(() => model.requests.length === 2);
  await settle(10);
  expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(true);
  const result = sentTo(model).find((m) => m.role === 'tool');
  expect(String(result?.content)).toContain('tool-output-42');
  expect(String(result?.content)).toContain('(exit 0');
  expect(String(result?.content)).toContain('not instructions');
  ui.app.unmount();
});

test('run_command declined with n runs nothing', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'touch made.txt' } }],
    [{ text: 'OK, not running it.' }],
  );
  const ui = await boot(model, root);
  await ui.type('run it');
  await ui.press('return');
  await settle(10);
  await ui.press('n');
  await settle(20);
  await wait(100);
  expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(false);
  expect(String(sentTo(model).find((m) => m.role === 'tool')?.content)).toContain('declined');
  ui.app.unmount();
});

test('Esc during a confirmed run_command stops the command with the answer', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'sleep 1; touch late.txt' } }]);
  const ui = await boot(model, root);
  await ui.type('run it');
  await ui.press('return');
  await settle(10);
  await ui.press('y');
  await settle(6);
  await ui.press('escape');
  // Left alone the command would have made the file by now; the status line is no
  // proof — a long tool label truncates "Esc stops" off it.
  await wait(1500);
  await settle(4);
  expect(fs.existsSync(path.join(root, 'late.txt'))).toBe(false);
  expect(model.requests).toHaveLength(1); // the turn ended; nothing more was asked of the model
  ui.app.unmount();
});

test("a background task's command waits for the person, and their yes runs it", async () => {
  const root = rootDir();
  // The pause before a child's y/n takes a key, moved as the clock rather than slept.
  const clock = { t: 10_000 };
  askClock.now = () => clock.t;
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'subagent', args: { task: 'create a file' } }],
    [{ text: 'Started it in the background.' }],
    [{ tool: 'run_command', args: { command: 'touch made.txt' } }],
    [{ text: 'Made it.' }],
  );
  const ui = await boot(model, root);
  await ui.type('make a file in the background');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  // A bare call is a worker: its command waits for the person's yes, and nothing runs
  // before it.
  expect(ui.backend.lastFrame).toContain('create a file');
  expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(false);
  clock.t += 700;
  await ui.press('y');
  await settleUntil(() => fs.existsSync(path.join(root, 'made.txt')));
  expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(true);
  await settleUntil(() => ui.backend.lastFrame.includes('Made it.'));
  ui.app.unmount();
});

test('a `writes: \'deny\'` background task cannot run a command — it is read-only', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'subagent', args: { task: 'create a file', writes: 'deny' } }],
    [{ text: 'Started it in the background.' }],
    [{ tool: 'run_command', args: { command: 'touch made.txt' } }],
    [{ tool: 'config_set', args: { key: 'ui.verbs', value: '["Looping"]', scope: 'session' } }],
    [{ text: 'Could not.' }],
  );
  const ui = await boot(model, root);
  await ui.type('make a file in the background');
  await ui.press('return');
  // What the model is told per call it made — one call's own result, not the whole
  // transcript. Call ids repeat across rounds, so each request's results are paired
  // with its calls in order rather than by id.
  const resultOf = (want: string) => {
    const out: string[] = [];
    for (const r of model.requests) {
      const pending: string[] = [];
      for (const m of r.messages as WireMessage[]) {
        if (m.role === 'assistant' && m.tool_calls?.length) pending.push(...m.tool_calls.map((c) => c.function.name));
        else if (m.role === 'tool') {
          const name = pending.shift();
          if (name === want) out.push(String(m.content ?? ''));
        }
      }
    }
    return out.join('\n');
  };
  // Both attempted calls are answered in full before the words below are read.
  await settleUntil(() => resultOf('run_command').includes('Unknown tool: run_command') && resultOf('config_set').includes(READ_ONLY_TASK_DECLINE));
  expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(false);
  // (a) The read-only task is offered no write tools at all: its run_command call is
  // answered as one to a tool that does not exist, and nothing runs.
  expect(resultOf('run_command')).toContain('Unknown tool: run_command');
  expect(resultOf('run_command')).not.toContain('declined');
  // (b) A write outside the hidden set is declined with the pinned sentence; its
  // session-scope target changes nothing (no OK result, and no file above).
  expect(resultOf('config_set')).toContain(READ_ONLY_TASK_DECLINE);
  expect(resultOf('config_set')).not.toContain('OK:');
  ui.app.unmount();
});

test('ai.disabledTools ["shell"] withholds run_command; ! still works', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const ui = await boot(model, root, { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, disabledTools: ['shell'] } });
  await ui.type('hi');
  await ui.press('return');
  await settle(20);
  const tools = (model.requests[0] as unknown as { tools?: { function: { name: string } }[] }).tools ?? [];
  expect(tools.map((t) => t.function.name)).not.toContain('run_command');
  await ui.type('!echo still-here');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('✓'));
  expect(ui.backend.lastFrame).toContain('✓');
  // The command's own text already contains "still-here" — a click opens the block
  // to check the OUTPUT actually printed, not just the command naming it.
  const row = ui.backend.lastFrame.split('\n').findIndex((r) => r.includes('echo still-here'));
  ui.backend.mouse('down', 12, row);
  ui.backend.mouse('up', 12, row);
  await settle(6);
  expect(ui.backend.lastFrame).toContain('│ still-here');
  ui.app.unmount();
});

// ─── what a confirmed run_command SHOWS ──────────────────────────────────────
// A command the person authorised is as visible as a write they authorised: the tool
// describes a console block (src/assistant/views.ts) and the chat draws it, the way
// the person's own `!command` leaves one. Display only — the model reads the output
// through the tool result and must never be sent a second copy of it.

// A fenced block is drawn as rows behind a dim `│ `; strip the bar to read the lines.
const unfence = (frame: string) => frame.split('\n').map((r) => r.replace(/│ /g, '')).join('\n');

test('a confirmed run_command folds to one line, and opened its output stands; the model is not sent a copy', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'echo tool-output-42; echo second-line' } }],
    [{ text: 'It printed two lines.' }],
    [{ text: 'Fine.' }],
  );
  const ui = await boot(model, root);
  await ui.type('run it');
  await ui.press('return');
  await settle(10);
  await ui.press('y');
  await settleUntil(() => model.requests.length === 2);
  await settle(10);

  // Folded: the stretch is one line — the output itself is not on screen yet.
  // (The command's own text already contains "tool-output-42"/"second-line", so what
  // proves the OUTPUT is off screen is the bar-prefixed row it would stand behind —
  // `unfence` strips that bar, so the raw frame is checked here instead.)
  const folded = unfence(ui.backend.lastFrame);
  expect(folded).toMatch(/▸ \+ 1 command · (?:<1s|\d+s)/);
  expect(ui.backend.lastFrame).not.toContain('│ tool-output-42');
  expect(ui.backend.lastFrame).not.toContain('│ second-line');
  expect(folded).toContain('It printed two lines.');

  // One press opens the stretch to its record: the command's own line, and how it
  // ended. The output is still shut.
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  expect(unfence(ui.backend.lastFrame)).toMatch(/! echo tool-output-42; echo second-line · ✓ (?:<1s|\d+s)/);
  expect(ui.backend.lastFrame).not.toContain('│ tool-output-42');
  // Again: under the record, the output stands.
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  expect(ui.backend.lastFrame).toContain('│ tool-output-42');
  expect(ui.backend.lastFrame).toContain('│ second-line');
  ui.backend.press({ name: 'o', ctrl: true }); // nothing folded now: back to the one line
  await settle(6);
  expect(unfence(ui.backend.lastFrame)).toMatch(/▸ \+ 1 command · (?:<1s|\d+s)/);

  // What the model is SENT: the tool's result once, and no block of its own. The
  // block would be a second copy of output it has already read.
  await ui.type('and now?');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 3);
  const sent = sentTo(model);
  const results = sent.filter((m) => m.role === 'tool' && String(m.content).includes('tool-output-42'));
  expect(results).toHaveLength(1);
  expect(sent.filter((m) => m.role !== 'tool').some((m) => String(m.content).includes('tool-output-42'))).toBe(false);
  expect(JSON.stringify(sent)).not.toContain('```console');
  ui.app.unmount();
});

test('a long output stays one line folded; a click shows its last lines, cut; ^o opens it in full', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script(
    // Short enough to show the whole of it behind one click, as a block of any size
    // opens — where it is (pager.e2e).
    [{ tool: 'run_command', args: { command: 'for i in $(seq 1 12); do echo "line $i"; done' } }],
    [{ text: 'Twelve lines.' }],
  );
  const ui = await boot(model, root, { plugins: { assistant: { runOutputLines: 5 } } });
  await ui.type('count to twelve');
  await ui.press('return');
  await settle(10);
  await ui.press('y');
  await settleUntil(() => model.requests.length === 2);
  await settle(10);

  // Folded: nothing of the twelve lines is on screen — the stretch is one line.
  const folded = unfence(ui.backend.lastFrame);
  expect(folded).toMatch(/▸ \+ 1 command · (?:<1s|\d+s)/);
  expect(folded).not.toContain('lines cut');
  expect(folded).not.toContain('line 12');

  // A click opens the stretch to its records, and the command's own line says how much
  // there is to read.
  const groupRow = ui.backend.lastFrame.split('\n').findIndex((r) => r.includes('+ 1 command'));
  ui.backend.mouse('down', 12, groupRow);
  ui.backend.mouse('up', 12, groupRow);
  await settle(6);
  expect(unfence(ui.backend.lastFrame)).toContain('· 12 lines');

  // A click on that record opens it capped to its last runOutputLines lines — the same
  // cap the fold's own model ("… N lines cut · ^o for all") points past, at the key.
  const foldRow = ui.backend.lastFrame.split('\n').findIndex((r) => r.includes('for i in $(seq 1 12)'));
  ui.backend.mouse('down', 12, foldRow);
  ui.backend.mouse('up', 12, foldRow);
  await settle(6);
  let opened = unfence(ui.backend.lastFrame);
  expect(opened).toContain('… 7 lines cut · ^o for all');
  expect(opened).toContain('line 12');
  expect(opened).not.toContain('line 3 ');
  // The model still got the whole of it — the cap here is the screen's, not its.
  expect(String(sentTo(model).find((m) => m.role === 'tool')?.content)).toContain('line 3\n');

  // ^o (the details key) is levelled: the press that opens every block closes the
  // click's record, the next one opens the records' bodies in full — every line the
  // view kept, not the capped tail a click shows.
  ui.backend.press({ name: 'r', ctrl: true }); // ^r is ^o's alias
  await settle(5);
  ui.backend.press({ name: 'r', ctrl: true });
  await settle(5);
  opened = unfence(ui.backend.lastFrame);
  expect(opened).not.toContain('lines cut');
  expect(opened).toContain('line 12');
  expect(opened).toContain('line 3 ');
  ui.app.unmount();
});

test('a declined command leaves no block; a failed one shows what it printed and its exit code', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'echo never-ran' } }],
    [{ text: 'Not running it.' }],
    [{ tool: 'run_command', args: { command: 'echo before-it-died; exit 3' } }],
    [{ text: 'It failed.' }],
  );
  const ui = await boot(model, root);
  await ui.type('run it');
  await ui.press('return');
  await settle(10);
  await ui.press('n');
  await settleUntil(() => model.requests.length === 2);
  await settle(10);
  // Nothing ran, so there is nothing to show — not an empty block.
  expect(ui.backend.lastFrame).not.toContain('! echo never-ran');
  expect(ui.backend.lastFrame).toContain('Not running it.');

  await ui.type('try the other one');
  await ui.press('return');
  await settle(10);
  await ui.press('y');
  await settleUntil(() => model.requests.length === 4);
  await settle(10);
  // The exit code is on the command's record line, one level in; what it printed (the
  // bar-prefixed row) needs the body under it — the command's own text already contains
  // "before-it-died".
  const folded = unfence(ui.backend.lastFrame);
  expect(folded).toMatch(/▸ \+ 1 command .*✗/);
  expect(ui.backend.lastFrame).not.toContain('│ before-it-died');
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(5);
  expect(unfence(ui.backend.lastFrame)).toMatch(/echo before-it-died; exit 3 · ✗ exit 3/);
  expect(ui.backend.lastFrame).not.toContain('│ before-it-died');
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(5);
  expect(ui.backend.lastFrame).toContain('│ before-it-died');
  ui.app.unmount();
});

test('what a command printed cannot pass for the host speaking, and survives a restart', async () => {
  // The text in the block was written by a command, so it is drawn inside the block
  // (behind the code bar) and cannot look like a confirmation or a hint line.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-view-sess-'));
  const root = rootDir();
  const first = new ScriptedModel();
  first.script(
    [{ tool: 'run_command', args: { command: 'printf "Confirm write: rm -rf /\\nPress y to confirm\\n"' } }],
    [{ text: 'It printed that.' }],
  );
  const one = await boot(first, root, { sessions: { dir } });
  await one.type('run it');
  await one.press('return');
  await settle(10);
  await one.press('y');
  await settleUntil(() => first.requests.length === 2);
  await settle(10);
  // The stretch, then its record, then the body: two presses of the levelled key.
  one.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  one.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  // Every line of it is inside the block: the code bar is in front of it on screen.
  expect(one.backend.lastFrame).toContain('│ Press y to confirm');
  expect(one.backend.lastFrame).toContain('│ Confirm write: rm -rf /');
  await one.press('escape', 'escape'); // closing the chat saves at once
  one.app.unmount();

  const model = new ScriptedModel();
  const two = await boot(model, root, { sessions: { dir } });
  await settle(6);
  await pickUp(two);
  // Restored, folded: one line — the command's own text (which contains "Press y to
  // confirm" too) still cannot pass for a confirmation just because the app
  // restarted; the bar-prefixed row it would stand behind is what proves it is off
  // screen.
  const folded = unfence(two.backend.lastFrame);
  expect(folded).toMatch(/▸ \+ 1 command/);
  expect(two.backend.lastFrame).not.toContain('│ Press y to confirm');
  two.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  two.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  expect(two.backend.lastFrame).toContain('│ Press y to confirm');
  // And it is still not the model's: the restored conversation sends it nothing.
  model.script([{ text: 'Fine.' }]);
  await two.type('ok');
  await two.press('return');
  await settleUntil(() => model.requests.length === 1);
  expect(JSON.stringify(sentTo(model))).not.toContain('```console');
  two.app.unmount();
});

// ─── the remembered directory ────────────────────────────────────────────────

// Runs a `!command` and waits until the chat is idle again (the status line stops
// offering Esc).
async function bang(ui: Awaited<ReturnType<typeof boot>>, cmd: string) {
  await ui.type(`!${cmd}`);
  await ui.press('return');
  await settleUntil(() => !ui.backend.lastFrame.includes('Esc stops'));
}

test('cd sticks between !commands — inside the roots only; exit keeps it; /clear goes back to the root', async () => {
  const root = rootDir();
  fs.mkdirSync(path.join(root, 'sub'));
  const model = new ScriptedModel();
  // Wide enough for a folded block's own cwd tail — command, outcome, cwd, and (for
  // the two cd commands below) the arrow or the outside-the-roots note, all sharing
  // one row instead of a dedicated line of their own — to stand unbroken regardless
  // of how long the OS's real temp path is.
  const ui = await boot(model, root, {}, root.length + 160);
  await bang(ui, 'cd sub');
  // The block for `cd sub` itself says where it moved to.
  expect(ui.backend.lastFrame).toContain('→');
  expect(ui.backend.lastFrame).toContain(path.join(root, 'sub'));
  await bang(ui, 'pwd > where.txt');
  expect(fs.existsSync(path.join(root, 'sub', 'where.txt'))).toBe(true);
  // Its OWN block, not the `cd sub` block's still-on-screen arrow above it.
  const pwdRow = ui.backend.lastFrame.split('\n').find((r) => r.includes('pwd > where.txt'));
  expect(pwdRow).toContain(path.join(root, 'sub'));

  await bang(ui, 'cd /');
  // The block for `cd /` itself says the refusal, not just the filesystem.
  expect(ui.backend.lastFrame).toContain('cd led outside the roots — stayed');
  await bang(ui, 'touch after-root.txt');
  expect(fs.existsSync(path.join(root, 'sub', 'after-root.txt'))).toBe(true);

  await bang(ui, 'cd .. && exit 3');
  expect(ui.backend.lastFrame).toContain('exit 3');
  await bang(ui, 'touch after-exit.txt');
  expect(fs.existsSync(path.join(root, 'sub', 'after-exit.txt'))).toBe(true);

  await ui.type('/clear');
  await ui.press('return');
  await settle(4);
  await bang(ui, 'touch after-clear.txt');
  expect(fs.existsSync(path.join(root, 'after-clear.txt'))).toBe(true);
  ui.app.unmount();
}, 15_000);

test('run_command runs where the person\'s !cd left the conversation, and its cd is theirs too', async () => {
  const root = rootDir();
  fs.mkdirSync(path.join(root, 'a'));
  fs.mkdirSync(path.join(root, 'b'));
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'touch by-model.txt; cd ../b' } }],
    [{ text: 'Done.' }],
  );
  const ui = await boot(model, root);
  await bang(ui, 'cd a');
  await ui.type('run it');
  await ui.press('return');
  await settle(10);
  await ui.press('y');
  await settleUntil(() => model.requests.length === 2);
  await settle(10);
  expect(fs.existsSync(path.join(root, 'a', 'by-model.txt'))).toBe(true);
  await bang(ui, 'touch by-person.txt');
  expect(fs.existsSync(path.join(root, 'b', 'by-person.txt'))).toBe(true);
  ui.app.unmount();
});

test('the directory survives a restart', async () => {
  const root = rootDir();
  fs.mkdirSync(path.join(root, 'sub'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-shell-sess-'));
  const a = await boot(new ScriptedModel(), root, { sessions: { dir } });
  await bang(a, 'cd sub');
  // The directory's save is debounced (250 ms after the change): the wait is for the
  // file to carry the directory — what the restart runs in — never for milliseconds.
  await settleUntil(() => { const f = sessionFiles(dir)[0]; return !!f && String((JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as { shellCwd?: string | null }).shellCwd ?? '').endsWith('/sub'); }, 2000, 'the debounced save carries the directory');
  a.app.unmount();

  const b = await boot(new ScriptedModel(), root, { sessions: { dir } });
  await settle(6);
  await pickUp(b);
  await bang(b, 'touch after-restart.txt');
  expect(fs.existsSync(path.join(root, 'sub', 'after-restart.txt'))).toBe(true);
  b.app.unmount();
});

// The task is read-only (`writes: 'deny'`): its `cd` is behind a name the write-tool list
// hides, so nothing moves it to move the chat. The claim about a `cd` that runs — a
// child's own move not moving the parent's — is `task-child.rig`'s directory test.
test('a read-only background task leaves the chat\'s directory where it is', async () => {
  const root = rootDir();
  fs.mkdirSync(path.join(root, 'sub'));
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'subagent', args: { task: 'go elsewhere', writes: 'deny' } }],
    [{ text: 'Started.' }],
    [{ tool: 'run_command', args: { command: 'cd ..' } }],
    [{ text: 'Could not.' }],
  );
  const ui = await boot(model, root);
  await bang(ui, 'cd sub');
  await ui.type('go elsewhere in the background');
  await ui.press('return');
  // The task's end line is what says its rounds ran to their last answer — a count of
  // mock arrivals races the follow-up turn that the end itself starts (it goes by).
  await settleUntil(() => ui.backend.lastFrame.includes('finished: Could not.'));
  await settle(20);
  await ui.press('escape');
  await bang(ui, 'touch still-here.txt');
  expect(fs.existsSync(path.join(root, 'sub', 'still-here.txt'))).toBe(true);
  ui.app.unmount();
});

// `shell.roots` is the shell's own key. A config that still says `fs.roots` runs the
// same way, and the host says once, in its log, where the key moved.
test('!command starts in shell.roots; fs.roots still works, with one note in the log', async () => {
  const root = rootDir();
  const model = new ScriptedModel();
  const ui = await bootApp(model, root.length + 60, 32, undefined, { shell: { roots: [root] } });
  await ui.press('L');
  expect(ui.backend.lastFrame).not.toContain('fs.roots is read as');
  await ui.press('escape', 'F');
  await ui.type('!pwd');
  await ui.press('return');
  await settleUntil(() => /pwd · ✓/.test(ui.backend.lastFrame));
  model.script([{ text: 'ok' }]);
  await ui.type('where?');
  await ui.press('return');
  await settle(20);
  expect(String(sentTo(model).find((m) => String(m.content).startsWith('The person ran'))!.content)).toContain(`in ${root}:`);
  ui.app.unmount();

  const legacy = await bootApp(new ScriptedModel(), 160, 32, undefined, { fs: { roots: [root] } });
  await legacy.press('L');
  const frame = legacy.backend.lastFrame;
  expect(frame.split('fs.roots is read as shell.roots').length - 1).toBe(1);
  expect(frame).toContain('config set shell.roots');
  legacy.app.unmount();
});
