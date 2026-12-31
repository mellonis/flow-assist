// Scripted conversations for looking at the chat UI.
//
//   bun scripts/ui-frames.ts                 # every scenario
//   bun scripts/ui-frames.ts streaming bg    # only these
//   bun scripts/ui-frames.ts --size 120x36 streaming
//   bun scripts/ui-frames.ts --color input   # real ANSI colours, for your terminal
//   bun scripts/ui-frames.ts --styles input  # colours spelled out per row, for a log or a diff
//   bun scripts/ui-frames.ts --expect        # check the declarations (bun run ui:check)
//
// Each scenario boots the REAL app on a test backend, plays a scripted model
// (no network, no key, no cost) and prints the frame at named checkpoints. It is
// how a display change gets looked at before and after: the same script, the same
// moments, two outputs to compare.
//
// Two modes. By default the script is for eyes: a checkpoint's declared expectations
// print as verdict lines beside the frame and stop nothing. With `--expect` the same
// run is a check: every declared string is verified against the frame at its
// checkpoint, a scenario that declared nothing prints `no checks`, and the run ends
// with its totals — exit 1 if any string missed, 0 if all held, 2 for an unknown
// scenario or an explicit `--size` (the set is checked at its canonical size only).
//
// A model turn is a list of steps: text (streamed in chunks), a tool call, or a
// `hold` that freezes the stream until the scenario releases it — which is how a
// frame is taken "while the answer is still coming".

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil } from '../src/__tests__/helpers/scripted.ts';
import { checkCount, checkFrameExpect, heldLine, missedLines, noChecks, totalsLine, type FrameExpect } from '../src/__tests__/helpers/ui-expect.ts';
import type { Make } from '../src/loader/plugin.ts';

const argv = process.argv.slice(2);
const sizeAt = argv.indexOf('--size');
const [W, H] = (sizeAt >= 0 ? argv[sizeAt + 1]! : '100x28').split('x').map(Number) as [number, number];
const COLOR = argv.includes('--color');
const STYLES = argv.includes('--styles');
// `--expect` checks every declaration against the frame at the one canonical size, so
// the regression set has a single frame shape to hold; the eyes modes may take any.
const EXPECT = argv.includes('--expect');
const wanted = argv.filter((a, i) => !a.startsWith('--') && !(sizeAt >= 0 && i === sizeAt + 1));
if (EXPECT && sizeAt >= 0) { console.error('--expect checks the canonical size — drop --size'); process.exit(2); }

// ─── styled output ────────────────────────────────────────────────────────────
type CellStyle = { fg?: string; bg?: string; bold?: boolean; dim?: boolean; underline?: boolean; inverse?: boolean };
type CellBuffer = { width: number; height: number; get(x: number, y: number): { char: string; style: CellStyle } };
const NAMED: Record<string, number> = { black: 0, red: 1, green: 2, yellow: 3, blue: 4, magenta: 5, cyan: 6, white: 7, gray: 8, grey: 8 };
const sgrColor = (c: string, bg: boolean): string => {
  const hex = /^#([0-9a-f]{6})$/i.exec(c);
  if (hex) { const n = parseInt(hex[1]!, 16); return `${bg ? 48 : 38};2;${n >> 16};${(n >> 8) & 255};${n & 255}`; }
  const n = NAMED[c.toLowerCase()];
  if (n === undefined) return '';
  return n === 8 ? String(bg ? 100 : 90) : String((bg ? 40 : 30) + n);
};
const sgr = (st: CellStyle) => [st.bold && '1', st.dim && '2', st.underline && '4', st.inverse && '7', st.fg && sgrColor(st.fg, false), st.bg && sgrColor(st.bg, true)].filter(Boolean).join(';');
const label = (st: CellStyle) => [st.fg && `fg=${st.fg}`, st.bg && `bg=${st.bg}`, st.bold && 'bold', st.dim && 'dim', st.underline && 'underline', st.inverse && 'inverse'].filter(Boolean).join(' ');

function styledFrame(buf: CellBuffer): string {
  const rows: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    let ansi = '';
    let plain = '';
    const runs: string[] = [];
    let open = '';
    let from = 0;
    for (let x = 0; x <= buf.width; x++) {
      const cell = x < buf.width ? buf.get(x, y) : null;
      const now = cell ? label(cell.style) : '\u0000';
      if (now !== open) {
        if (open && plain.slice(from).trim()) runs.push(`${from}–${x - 1} ${open}`);
        open = now; from = x;
      }
      if (cell) { const code = sgr(cell.style); ansi += code ? `\x1b[${code}m${cell.char || ' '}\x1b[0m` : (cell.char || ' '); plain += cell.char || ' '; }
    }
    rows.push(COLOR ? ansi.replace(/(\s|\x1b\[0m)+$/, '\x1b[0m') : `${plain.replace(/\s+$/, '')}${runs.length ? `\n      ⟨${runs.join(' ⟩⟨')} ⟩` : ''}`);
  }
  while (rows.length && !rows.at(-1)!.replace(/\x1b\[[0-9;]*m/g, '').trim()) rows.pop();
  return rows.join('\n');
}

// ─── the declarations ─────────────────────────────────────────────────────────
// A checkpoint's declaration is checked against the text its frame prints, at the
// moment it prints. `declared` counts one scenario's checks; `tally` is the run's,
// for the line the gate exits on.
const tally = { scenario: '', checkpoints: 0, checks: 0, missed: 0 };
let declared = 0;

function report(title: string, expect: FrameExpect, text: string) {
  const checks = checkCount(expect);
  if (!checks) return;
  declared += checks;
  tally.checkpoints += 1;
  tally.checks += checks;
  const verdict = checkFrameExpect(expect, text);
  if (verdict.ok) { console.log(heldLine(tally.scenario, title, checks)); return; }
  for (const line of missedLines(tally.scenario, title, verdict)) console.log(line);
  tally.missed += verdict.missing.length + verdict.unexpected.length;
}

// ─── the rig ──────────────────────────────────────────────────────────────────
// The chat's mode is `full` here unless a scenario says `panel` (bootApp's default); a
// guest's screen up docks it beside the screen either way, and the `panel` scenarios
// pin sizes of their own.
async function boot(model: ScriptedModel, guests?: (make: Make) => never[], extra: Record<string, unknown> = {}, size?: { w: number; h: number; chatMode?: 'panel' | 'full'; startDir?: string }) {
  const ui = await bootApp(model, size?.w ?? W, size?.h ?? H, guests, extra, { chatMode: size?.chatMode, startDir: size?.startDir });
  const frame = (title: string, expect?: FrameExpect) => {
    const buf = ui.backend.lastBuffer;
    if ((COLOR || STYLES) && buf) console.log(`\n┏━━ ${title}\n${styledFrame(buf)}`);
    else {
      const lines = ui.backend.lastFrame.split('\n').map((l) => l.replace(/\s+$/, ''));
      while (lines.length && !lines.at(-1)) lines.pop();
      console.log(`\n┏━━ ${title}\n${lines.join('\n')}`);
    }
    if (expect) report(title, expect, ui.backend.lastFrame);
  };
  return { ...ui, frame };
}

// A guest whose one tool edits a file that exists only here and reports the change, so
// a turn has a ✎ block in it. No `write` flag: the frames are about the turn, not the y/n.
const editor = (make: Make) => [make('clone', {
  tools: [{
    id: 'clone',
    tools: [{ type: 'function', function: { name: 'edit_app', description: 'Edit app.ts.', parameters: { type: 'object', properties: { b: { type: 'number' } } } } }],
    exec: async (_name: string, args: Record<string, unknown>, ctx: Record<string, unknown>) => {
      (ctx as { reportChange?: (c: unknown) => void }).reportChange?.({ title: `clone/app${String(args.file ?? '')}.ts`, before: 'const a = 1;\nconst b = 2;\nconst c = 3;\n', after: `const a = 1;\nconst b = ${Number(args.b)};\nconst c = 3;\n` });
      return 'edited';
    },
  }],
} as never)] as never[];

// A guest with a screen of its own: a board in a frame that takes the room it is given.
const board = (make: Make) => [make('boards', {
  name: 'boards',
  keycaps: () => ['c card'],
  components: {
    view: ({ ui, host }: any) => function View() {
      const { width, height } = host.useSurfaceSize();
      return ui.h(ui.Box, { width, height, border: 'round', borderTitle: `Board ${width}×${height}`, flexDirection: 'column', paddingX: 1 },
        ui.h(ui.Text, null, 'TODO  · ABC-1 Fix the login'), ui.h(ui.Text, null, 'DOING · ABC-2 Dock the chat'));
    },
  },
} as never)] as never[];

// A scratch repository with seven changed files — the kind the panel's own tests build,
// never a repository of the person's: a fresh directory under the temp directory, one
// commit, then one line added at each file's top (one hunk per file, seven walk stops).
const scratchSeven = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-frames-diff-')));
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
    return r.stdout;
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Frames');
  git('config', 'user.email', 'frames@example.com');
  // A scratch repository never reaches a key, and these frames need no signing.
  git('config', 'commit.gpgsign', 'false');
  for (let i = 1; i <= 7; i++) fs.writeFileSync(path.join(root, `a${i}.txt`), 'one\ntwo\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  for (let i = 1; i <= 7; i++) fs.writeFileSync(path.join(root, `a${i}.txt`), `new-${i}\none\ntwo\n`);
  return root;
};

// ─── scenarios ────────────────────────────────────────────────────────────────
const scenarios: Record<string, () => Promise<void>> = {
  // The input field in every state a person meets it in.
  async input() {
    const model = new ScriptedModel();
    const ui = await boot(model);
    ui.frame('app started, chat closed', { has: ['talk to the assistant', 'commands — try :help', 'quit'] });
    await ui.press('F');
    ui.frame('chat opened, field empty', { has: ['Ask anything.', '⏎ send · ⇧⏎/⌥⏎ new line', '↑↓ history'] });
    await ui.type('a question being typed');
    ui.frame('text in the field', { has: ['a question being typed', '❯'] });
    ui.app.unmount();
  },

  // Slash-command completion inside the field, and the caret moved back into text.
  async completion() {
    const ui = await boot(new ScriptedModel());
    await ui.press('F');
    await ui.type('/');
    ui.frame('"/" typed: the first command is offered, the others are named', { has: ['compact', 'context', 'btw', 'diff', '1/36', '❯ /compact'] });
    await ui.type('co');
    ui.frame('"/co" typed: the list narrowed to three candidates', { has: ['compact', 'context', 'copy'], not: ['btw', '1/36'] });
    await ui.press('tab');
    ui.frame('Tab pressed: the command is taken', { has: ['❯ /compact'], not: ['1/36'] });
    await ui.press('escape');
    await ui.type('move the caret back');
    await ui.press('left', 'left', 'left', 'left');
    ui.frame('caret inside the text: both sides are drawn alike', { has: ['❯ move the caret back'] });
    ui.app.unmount();
  },

  // A multi-line draft: two thoughts separated by a blank line.
  async multiline() {
    const ui = await boot(new ScriptedModel());
    await ui.press('F');
    await ui.type('first thought');
    ui.backend.press({ name: 'return', shift: true });
    ui.backend.press({ name: 'return', shift: true });
    await ui.type('second thought');
    ui.frame('two thoughts with a blank line between them', { has: ['❯ first thought', 'second thought'] });
    ui.app.unmount();
  },

  // What happens to a message sent WHILE an answer is still streaming.
  async streaming() {
    const model = new ScriptedModel();
    model.script([{ text: 'Looking at the branch now, ' }, { hold: true }, { text: 'and it is three commits ahead of master.' }], [{ text: 'Second answer.' }]);
    const ui = await boot(model);
    await ui.press('F');
    await ui.type('how far is my branch from master');
    await ui.press('return');
    ui.frame('answer streaming, field idle', { has: ['how far is my branch from master', 'an answer is coming — ⏎ queues your next message'] });
    await ui.type('and is CI green');
    ui.frame('typed while the answer streams', { has: ['and is CI green', 'Esc stops'] });
    await ui.press('return');
    ui.frame('pressed Enter while the answer streams', { has: ['⏎ and is CI green', 'reaches the model after this step'] });
    model.release();
    await settle(16);
    ui.frame('first answer finished', { has: ['Looking at the branch now, and it is three commits ahead of master.', 'Second answer.'] });
    console.log(`   requests sent to the model so far: ${model.requests.length}`);
    ui.app.unmount();
  },

  // `/usage` over a chat with nothing recorded yet: the live line names what the
  // provider never reported (never a zero), and the three tables are drawn, empty.
  async usage() {
    const model = new ScriptedModel();
    model.script([{ text: 'Counted.' }]);
    const ui = await boot(model);
    await ui.press('F');
    // One turn first: it parks the session, and only then a home knows its rows.
    await ui.type('hello');
    await ui.press('return');
    await settle(16);
    await ui.type('/usage');
    await ui.press('return');
    await settle(24);
    ui.frame('/usage run: the report over what this session spent', {
      has: ['by session', 'by model', 'hit rate'],
    });
    ui.app.unmount();
  },

  // A tool-using turn: the trail of calls under the answer.
  async tools() {
    const model = new ScriptedModel();
    model.script(
      [{ text: 'Let me put that in the plan.' }, { tool: 'todo', args: { action: 'add', items: [{ text: 'read the diff', source: '<no source>' }, { text: 'run the tests', source: '<no source>' }, { text: 'write the summary', source: '<no source>' }] } }],
      [{ tool: 'todo', args: { action: 'start', text: 'read the diff' } }],
      [{ text: 'Plan is set and the first item is in progress.' }],
    );
    const ui = await boot(model);
    await ui.press('F');
    await ui.type('plan the review of this branch');
    await ui.press('return');
    await settle(20);
    ui.frame('answer with a tool trail and a live plan', { has: ['Let me put that in the plan.', '+ 2 tools', 'Plan is set and the first item is in progress.', '▾ plan', '⊟ read the diff', '☐ run the tests'] });
    ui.app.unmount();
  },

  // One turn in time order: a step and its write, two more steps, two calls with no
  // step of their own, a step and its write, the answer. In `step` each run of steps
  // (with the calls each made) folds to one row where it began; the calls no step made
  // are a trail line of their own; `^o` opens everything in place; `open` draws the
  // steps in the normal colour.
  async turn() {
    const model = new ScriptedModel();
    const script = () => model.script(
      [{ text: 'I will change b to 42.' }, { tool: 'edit_app', args: { b: 42 } }],
      [{ text: 'Let me check the rest of the file.' }, { hold: true }, { tool: 'datetime', args: {} }],
      [{ text: 'All clear, nothing else uses b.' }, { tool: 'datetime', args: {} }],
      [{ tool: 'datetime', args: {} }, { tool: 'datetime', args: {} }],
      [{ text: 'Now the test.' }, { tool: 'edit_app', args: { b: 42, file: '.test' } }],
      [{ text: 'Done: b is now ' }, { hold: true }, { text: '42.' }],
    );
    script();
    const ui = await boot(model, editor);
    await ui.press('F');
    await ui.type('set b to 42');
    await ui.press('return');
    await settle(20);
    ui.frame('step: a round streaming after the write — dim, a live mark, no ƒ', { has: ['I will change b to 42.', '+ 1 tool', '✎ clone/app.ts', '-const b = 2;', '+const b = 42;'] });
    model.release();
    await settle(20);
    ui.frame('step: the answer streaming under the folded run', { has: ['Let me check the rest of the file.', 'All clear, nothing else uses b.', '+ 3 tools', 'Now the test.'] });
    model.release();
    await settle(20);
    ui.frame('step: the turn done — one row for the run of two steps', { has: ['ƒ Done: b is now 42.', '+ 1 tool', '+ 3 tools'], not: ['an answer is coming'] });
    ui.backend.press({ name: 'o', ctrl: true });
    await settle(6);
    ui.frame('^o: every step in full, dim, where it happened', { has: ['▾ + 3 tools', '⌁ datetime · ok', '▾ + 1 tool ✗', '⌁ edit_app · error ✗'] });
    ui.backend.press({ name: 'o', ctrl: true });
    await settle(6);
    await ui.type('/notes open');
    await ui.press('return');
    await settle(6);
    ui.frame('/notes open: the same turn, every step in the normal colour', { has: ['▾ 1 tool: datetime', '▾ 2 tools: datetime ×2', '▾ 1 tool: edit_app', '→ error', 'ƒ Done: b is now 42.'] });
    ui.app.unmount();
  },

  // A background task: how its result lands in the conversation.
  async bg() {
    const model = new ScriptedModel();
    model.script(
      [{ tool: 'subagent', args: { task: 'count the TODO comments in the repo' } }],
      [{ text: 'Started it in the background.' }],
      // The nested run is frozen mid-work (a hold) while the person types: the frame is
      // taken while the task verifiably runs, and released before the result frame.
      [{ hold: true }, { text: 'There are 14 TODO comments.' }], // the nested run
      [{ text: 'The background task finished: 14 TODO comments.' }], // the reply to its result
    );
    const ui = await boot(model);
    await ui.press('F');
    await ui.type('count the TODOs in the background');
    await ui.press('return');
    // The start is waited for, not hoped for: the frame is taken when the tool trail
    // shows the task went out.
    await settleUntil(() => ui.backend.lastFrame.includes('Started it in the background.'), { ms: 4000 }, 'the background task started');
    ui.frame('task handed to the background', { has: ['count the TODOs in the background', 'Started it in the background.', '+ 1 tool'] });
    await ui.type('meanwhile, a new question');
    ui.frame('typing while the background task runs', { has: ['meanwhile, a new question'], not: ['The background task finished'] });
    model.release();
    await settleUntil(() => ui.backend.lastFrame.includes('The background task finished: 14 TODO comments.'), { ms: 4000 }, 'the background result arrived');
    ui.frame('background result arrived', { has: ['◆ count the TODO comments in the repo finished:', 'The background task finished: 14 TODO comments.'] });
    ui.app.unmount();
  },

  // The two pauses: a structured question, and a write confirmation.
  async pauses() {
    const model = new ScriptedModel();
    model.script(
      [{ tool: 'ask_user', args: { questions: [{ question: 'Rebase or merge?', header: 'Strategy', options: [{ label: 'rebase (Recommended)', description: 'Linear history' }, { label: 'merge', description: 'Keeps the branch shape' }] }] } }],
      [{ tool: 'memory', args: { action: 'add', text: 'This repo prefers rebase over merge.' } }],
      [{ text: 'Noted.' }],
    );
    const ui = await boot(model);
    await ui.press('F');
    await ui.type('how should I integrate this');
    await ui.press('return');
    await settle(12);
    ui.frame('ask_user open', { has: ['? Strategy — Rebase or merge?', '1. rebase (Recommended)', '3. Other…', 'type your own words · Esc dismiss'] });
    await ui.press('return');
    await settle(12);
    ui.frame('after the answer (a write may be asking for confirmation)', { has: ['? Strategy — Rebase or merge?', '→ rebase (Recommended)', 'ƒ Noted.'] });
    ui.app.unmount();
  },

  // Answering a question in one's own words: typing opens the field, wherever the
  // cursor was on the list.
  async answer() {
    const model = new ScriptedModel();
    model.script(
      [{ tool: 'ask_user', args: { questions: [{ question: 'Which branch?', options: [{ label: 'master' }, { label: 'develop' }] }] } }],
      [{ text: 'Using it.' }],
    );
    const ui = await boot(model);
    await ui.press('F');
    await ui.type('which branch should I use');
    await ui.press('return');
    await settle(12);
    ui.frame('the list, with the rule on its hint line', { has: ['? Which branch?', '1. master', '2. develop', '3. Other…', 'type your own words · Esc dismiss'] });
    await ui.type('feature/ABC-1');
    ui.frame('typed: the field opened on the first character, caret at the end', { has: ['? Which branch?', '❯ feature/ABC-1', '⏎ submit · ⇧⏎/⌥⏎ new line · Esc back to the list'] });
    await ui.press('left', 'left', 'left');
    ui.frame('the caret moves inside the text', { has: ['? Which branch?', 'feature/ABC-1', 'Esc back to the list'] });
    ui.app.unmount();
  },

  // What a confirmed run_command leaves in the chat.
  async runOutput() {
    const model = new ScriptedModel();
    model.script(
      [{ tool: 'run_command', args: { command: 'for i in $(seq 1 30); do echo "line $i of the output"; done' } }],
      [{ text: 'Thirty lines, the last of them `line 30 of the output`.' }],
    );
    const ui = await boot(model);
    await ui.press('F');
    await ui.type('print thirty lines');
    await ui.press('return');
    await settle(12);
    ui.frame('the y/n, with the command itself on it', { has: ['⚠ Confirm write: run_command', 'for i in $(seq 1 30)', 'Press y to confirm · n to decline · Esc to cancel'] });
    await ui.press('y');
    await settle(40);
    ui.frame('confirmed: the stretch folded to one line', { has: ['+ 1 command', 'Thirty lines, the last of them line 30 of the output.'] });
    // Two levels now stand over the output — the stretch, then the block's record line —
    // so `^r` is pressed once per level to open the whole of it.
    ui.backend.press({ name: 'r', ctrl: true });
    await settle(6);
    ui.backend.press({ name: 'r', ctrl: true });
    await settle(6);
    ui.frame('^r: the stretch and the block opened, the whole of it', { has: ['line 20 of the output', 'line 30 of the output'] });
    ui.app.unmount();
  },

  // A command the model runs, while it runs and after: the stretch's one line, its
  // record and the output under a click each, still open when it ends.
  async 'live-command'() {
    const model = new ScriptedModel();
    model.script([{ tool: 'run_command', args: { command: 'echo one; sleep 1; echo two' } }], [{ text: 'Both printed.' }]);
    const ui = await boot(model);
    const until = async (ok: () => boolean) => settleUntil(ok);
    await ui.press('F');
    await ui.type('run it');
    await ui.press('return');
    await until(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
    await ui.press('y');
    await until(() => ui.backend.lastFrame.includes('Running command…'));
    ui.frame('running, folded: one line saying what it does', { has: ['Running command…'] });
    await settle(8);
    const y = ui.backend.lastFrame.split('\n').findIndex((r) => r.includes('Running command…'));
    ui.backend.mouse('down', 12, y);
    ui.backend.mouse('up', 12, y);
    await settle(8);
    const rec = ui.backend.lastFrame.split('\n').findIndex((r) => r.includes('echo one; sleep 1'));
    ui.backend.mouse('down', 12, rec);
    ui.backend.mouse('up', 12, rec);
    // Not `settle(6)` — the click opens the block at once, but its first printed
    // line only lands once the live view's own 200ms coalesce flush runs.
    await until(() => ui.backend.lastFrame.includes('│ one'));
    ui.frame('running, opened: what it printed so far', { has: ['! echo one; sleep 1; echo two', '│ one'] });
    await until(() => ui.backend.lastFrame.includes('Both printed.'));
    ui.frame('finished: still open, and how it ended', { has: ['+ 1 command', '! echo one; sleep 1; echo two', '│ two', 'Both printed.'] });
    ui.app.unmount();
  },
};

// A guest whose chatContext reports two screens with focus handles, for the head strip.
const headScreensGuest = (make: Make) => [make('boards', {
  chatContext: () => [
    { label: 'Board: Frontend', text: '3 cards', focus: { screen: 'boards:show', params: { board: 'front' } } },
    { label: 'Board: Backend', text: '5 cards', focus: { screen: 'boards:show', params: { board: 'back' } } },
  ],
} as never)] as never[];

// The chat's head strip: closed — the where line, the info marker and the screen
// count — and unfolded with `i` into the on-screen rows and the session details.
async function headStripScenario() {
  const ui = await boot(new ScriptedModel(), headScreensGuest);
  await ui.press('F');
  await settle(4);
  ui.frame('the head strip closed: where the session is, info and the screen count', {
    has: ['▸ info', '▸ 2 screens'],
    not: ['· on screen', 'Board: Frontend'],
  });
  ui.backend.press({ name: 'g', ctrl: true });
  await settle(4);
  ui.frame('Ctrl+G — the head strip open: the two screens and the details', {
    has: ['▾ info', '· on screen', 'Board: Frontend', 'Board: Backend', '⏎', '· model'],
  });
  ui.app.unmount();
}
Object.assign(scenarios, { headStrip: headStripScenario });

// The docked chat, beside a guest's board: on the right on a wide terminal, at the
// bottom on a narrow one; which side has the keyboard; collapsed with a turn running.
async function panelScenario(w: number, h: number) {
  const model = new ScriptedModel();
  model.script([{ text: 'Looking at the board' }, { hold: true }, { text: ' — ABC-2 is in progress.' }]);
  const ui = await boot(model, board, {}, { w, h, chatMode: 'panel' });
  await ui.press('F');
  ui.frame(`${w}×${h}: F — the chat docked, with the keyboard`, { has: ['TODO  · ABC-1 Fix the login', 'DOING · ABC-2 Dock the chat', 'Ask anything.'] });
  await ui.type('what is in progress?');
  await ui.press('return');
  ui.frame('a turn running', { has: ['❯ what is in progress?', 'an answer is coming — ⏎ queues your next message'] });
  ui.backend.press({ name: ']', ctrl: true });
  await settle();
  ui.frame('Ctrl+] — the keyboard goes to the board (its title in the accent), the turn goes on', { has: ['^] chat', 'an answer is coming'] });
  ui.backend.press({ name: '\\', ctrl: true });
  await settle();
  ui.frame('the collapse key — the panel folds away, the turn says what it does', { has: ['TODO  · ABC-1 Fix the login', '^] chat'], not: ['ƒ Flow Assist (scripted)'] });
  ui.backend.press({ name: '\\', ctrl: true });
  await settle();
  model.release();
  await settle(20);
  ui.frame('restored — the answer arrived while it was collapsed', { has: ['ƒ Looking at the board — ABC-2 is in progress.', 'Esc Esc collapse'] });
  ui.app.unmount();
}
Object.assign(scenarios, {
  panelRight: () => panelScenario(160, 40),
  panelBottom: () => panelScenario(100, 40),
});

// The `/diff` viewer at its own size: the panel beside the conversation with one file
// marked reviewed and the cursor on a hunk, the one-file view's count, the source
// dialog, and the viewer grown over the terminal. Every state is reached with the real
// keys over the real walk of a scratch tree.
async function diffViewer() {
  const root = scratchSeven();
  const ui = await boot(new ScriptedModel(), undefined, { shell: { roots: [root] } }, { w: 160, h: 40, startDir: root });
  await ui.press('F');
  await ui.type('/diff');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('diff · 7 files'), { ms: 4000 }, 'the panel open on seven files');
  // `]` lights the first file's first hunk row; `m` marks that file reviewed — a ✓ on
  // its row, its hunks folded — and steps the cursor on to the next file, where `]`
  // lands on its hunk's first row.
  await ui.press(']');
  await ui.press('m');
  await ui.press(']');
  ui.frame('160×40: /diff beside the chat — one file marked reviewed, the cursor on a hunk', { has: ['diff · 7 files +7 −0 · vs main', '▸ ✓ M a1.txt · +1 −0', '▾ M a2.txt · +1 −0', 'm reviewed · s one file · d source'] });
  // The same on the third file, then ⏎ reopens it (mark kept) and `s` shows that file
  // alone under its count over the seven.
  await ui.press(']');
  await ui.press('m');
  await ui.press('up');
  await ui.press('return');
  await ui.press('s');
  await settle(4);
  ui.frame('s — one file at a time: 3 of 7, its mark kept', { has: ['diff · 3 of 7 · vs main', '▾ ✓ M a3.txt · +1 −0', '+new-3'] });
  // `d`: what the walk reads — the four sources and the base row under them.
  await ui.press('d');
  await settle(4);
  ui.frame('d — the source dialog over the panel', { has: ['ƒ Flow Assist · Diff source', 'branch + local', 'working tree only', 'Esc close · ↑↓ pick · ⏎ use'] });
  await ui.press('escape');
  await settle(4);
  // The whole list back and `f`: the same body and hint row grown over the terminal.
  await ui.press('s');
  await ui.press('f');
  await settle(4);
  ui.frame('f — the viewer over the terminal, its frame titled Diff', { has: ['Diff', 'diff · 7 files +7 −0 · vs main', '▾ ✓ M a3.txt · +1 −0', 'f full'] });
  ui.app.unmount();
}
Object.assign(scenarios, { diff: diffViewer });

// The pipeline desk: `P` over the chat draws the three tab labels and the project's
// pipelines, Enter opens the detail panel over the row, Tab steps the scope ring and
// `^N` asks a new pipeline's name in a field of the desk's own. The definitions live in
// a scratch project under the frames run's temp root, never in the person's files.
async function deskScenario() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-frames-desk-')));
  const dir = path.join(root, '.flow-assist');
  fs.mkdirSync(path.join(dir, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'pipelines'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents', 'ui-frame-agent.md'), '---\ndescription: ui-frame agent\nauto: reads\nwrites: ask\n---\nTidy the workspace and report what changed.\n');
  fs.writeFileSync(path.join(dir, 'pipelines', 'ui-frame-demo.yaml'), 'description: the desk frame\nagent: ui-frame-agent\n');
  try {
    const ui = await boot(new ScriptedModel(), undefined, { shell: { roots: [root] } }, { startDir: root });
    await ui.press('P');
    await settleUntil(() => ui.backend.lastFrame.includes('ui-frame-demo'), 400, 'the desk rows');
    ui.frame('P: the desk on its Pipelines tab', { has: ['Flow Assist · Desk · on · 1', 'Pipelines (1)', 'Schedules (0)', 'Triggers (0)', '› ui-frame-demo', 'agent: ui-frame-agent'] });
    await ui.press('return');
    await settleUntil(() => ui.backend.lastFrame.includes('allow:'), 400, 'the detail panel');
    ui.frame('Enter: the detail panel over the pipeline', { has: ['Flow Assist · Desk · Pipelines · detail', 'description: the desk frame', 'allow: no plugin', 'state: on', 'schedules: none', 'bindings: none', 'no runs yet'] });
    await ui.press('escape');
    await ui.press('tab');
    await settle(4);
    ui.frame('Tab: the off scope, empty', { has: ['Flow Assist · Desk · off · 0 of 1', '1 on — Tab shows all'] });
    // Back to the on scope and `^N`: the desk asks the new pipeline's name in its field.
    await ui.press('tab');
    await ui.press('tab');
    ui.backend.press({ name: 'n', ctrl: true });
    await settle(4);
    await ui.type('ui-frame-new');
    await settle(4);
    ui.frame('^N: the name field, before Enter writes anything', { has: ['Flow Assist · Desk · Pipelines · new pipeline', 'name ❯ ui-frame-new', '⏎ make · Esc cancel'] });
    await ui.press('escape');
    await settle(4);
    ui.frame('Esc: the prompt cancelled, the desk kept', { has: ['Flow Assist · Desk · on · 1', 'filter ❯'] });
    ui.app.unmount();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
Object.assign(scenarios, { desk: deskScenario });

// A session started under a scope (`/new @@<scope>`): the picker's `^n` scope chooser
// (with `plugins.assistant.pickerScope` on), the session's own turns under the lens, and
// the hint row drawing `scope <name>`. The scope file lives in a scratch project.
async function sessionScopeScenario() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-frames-scope-')));
  const dir = path.join(root, '.flow-assist', 'scopes');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(dir, 'web-only.md'), '---\ndescription: Web reads only\ntools: web_fetch, cd\n---\n');
  try {
    const model = new ScriptedModel();
    const ui = await boot(model, undefined, { shell: { roots: [root] }, plugins: { assistant: { pickerScope: true } }, sessions: { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'fa-frames-scope-sessions-')) } }, { w: W, h: H, startDir: root });
    await ui.press('F');
    await settle(20);
    ui.backend.press({ name: 's', ctrl: true });
    await settle(4);
    ui.backend.press({ name: 'n', ctrl: true });
    await settle(4);
    ui.frame('^n with pickerScope on: the scope chooser, `no scope` on top', { has: ['New session · scope', '› no scope', 'web-only', 'Web reads only · project', 'filter ❯'] });
    await ui.type('web-only');
    await settle(4);
    ui.frame('typed: the filter leaves the one scope', { has: ['› web-only', '↑↓ pick · ⏎ start the session · Esc back'] });
    await ui.press('return');
    await settle(20);
    ui.frame('started: the lens drawn on the hint row', { has: ['scope web-only'] });
    await ui.press('escape', 'escape');
    await ui.app.unmount();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
Object.assign(scenarios, { 'session-scope': sessionScopeScenario });

// Scenarios that boot at a size of their own say it in their frames; the rest draw at
// the size `--size` names (100×28 by default).
const ownSize = (name: string) => name.startsWith('panel') || name.startsWith('diff');

const names = wanted.length ? wanted : Object.keys(scenarios);
for (const name of names) {
  const run = scenarios[name];
  if (!run) { console.error(`unknown scenario "${name}" — have: ${Object.keys(scenarios).join(', ')}`); process.exit(2); }
  tally.scenario = name;
  declared = 0;
  console.log(`\n\n════════ ${name}${ownSize(name) ? '' : ` (${W}×${H})`} ════════`);
  await run();
  if (EXPECT) for (const line of noChecks(declared)) console.log(line);
}
if (!EXPECT) process.exit(0);
console.log(`\n${totalsLine(names.length, tally.checkpoints, tally.checks, tally.missed)}`);
process.exit(tally.missed ? 1 : 0);
