// A command the model runs is shown WHILE it runs: one line in the chat that a click
// opens to its last lines, still there — in the state the person left it — once it
// ends. The real app on a test backend, a real /bin/sh.
import { afterEach, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import { SESSION_VERSION, newSessionId } from '../assistant/sessions.ts';
import type { Make } from '../loader/plugin.ts';
import { hereHome, hereProject, sessionFiles } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });
type Ui = Awaited<ReturnType<typeof bootApp>>;
const settleUntil = async (ok: () => boolean, n = 300) => settleUntilShared(ok, n);
const rowOf = (ui: Ui, needle: string) => ui.backend.lastFrame.split('\n').findIndex((r) => r.includes(needle));
const click = async (ui: Ui, y: number, x = 12) => { ui.backend.mouse('down', x, y); ui.backend.mouse('up', x, y); await settle(6); };

// A command's block is drawn inside the stretch's one line: opening the stretch —
// `Running command…` while it runs, `+ N commands` once it ends — draws the block's
// own line, which is what a click opens to its output.
async function openStretch(ui: Ui) {
  const at = ui.backend.lastFrame.split('\n').findIndex((r) => /(Running command…|\+ \d+ commands?)/.test(r));
  if (at >= 0) await click(ui, at);
}

// The pickup: a restart's first chat is CLEAN and `/resume 1` is how the saved session
// reaches the screen again. (The old truth these pins stood on: the restart's first
// chat WAS the saved session, back on screen by itself.)
const pickUp = async (ui: Ui) => {
  await ui.type('/resume 1'); // this fixture holds one session
  await ui.press('return');
  await settle(6);
};

async function running(command: string) {
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command } }], [{ text: 'Done.' }]);
  const ui = await bootApp(model, 100, 24, undefined, { shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  await ui.press('y');
  return { ui, model };
}

test('the command is a line in the chat before it ends, and a click shows what it printed so far', async () => {
  const { ui } = await running('echo first; sleep 1.5; echo second');
  // Folded while it runs: the stretch's line says what it waits on, never its counts.
  await settleUntil(() => ui.backend.lastFrame.includes('Running command…'));
  expect(ui.backend.lastFrame).not.toContain('Done.');
  // Opened, the command is a line in the chat before it ends.
  await openStretch(ui);
  await settleUntil(() => rowOf(ui, 'echo first; sleep') >= 0);
  expect(rowOf(ui, 'echo first; sleep')).toBeGreaterThanOrEqual(0);
  expect(ui.backend.lastFrame).toMatch(/echo first; sleep 1\.5; echo second · (?:<1s|\d+s)/);
  await click(ui, rowOf(ui, 'echo first; sleep'));
  await settleUntil(() => ui.backend.lastFrame.includes('│ first'));
  expect(ui.backend.lastFrame).toContain('│ first');
  expect(ui.backend.lastFrame).not.toContain('│ second');
  await settleUntil(() => ui.backend.lastFrame.includes('Done.'));
  expect(ui.backend.lastFrame).toContain('Done.');
  // Opened while it ran, it is still open now that it has ended.
  expect(ui.backend.lastFrame).toContain('│ second');
  expect(ui.backend.lastFrame).toMatch(/✓ (?:<1s|\d+s)/);
  ui.app.unmount();
});

test('left folded, it ends folded — one line with its outcome', async () => {
  const { ui } = await running('echo hi; exit 3');
  await settleUntil(() => ui.backend.lastFrame.includes('Done.'));
  expect(ui.backend.lastFrame).toContain('Done.');
  // Folded, the stretch is one line with the command's outcome.
  expect(ui.backend.lastFrame).toMatch(/\+ 1 command · (?:<1s|\d+s)/);
  expect(ui.backend.lastFrame).toContain('✗');
  expect(ui.backend.lastFrame).not.toContain('│ hi');
  // Opened, the block's own line says how it ended, the exit code included.
  await openStretch(ui);
  expect(ui.backend.lastFrame).toMatch(/echo hi; exit 3 · ✗ exit 3 · (?:<1s|\d+s)/);
  expect(ui.backend.lastFrame).not.toContain('│ hi');
  ui.app.unmount();
});

test('the clock moves while nothing is printed', async () => {
  const { ui } = await running('sleep 2.5');
  // Opened, the command's own clock ticks there.
  await settleUntil(() => ui.backend.lastFrame.includes('Running command…'));
  await openStretch(ui);
  await settleUntil(() => /sleep 2\.5 · <1s/.test(ui.backend.lastFrame));
  expect(ui.backend.lastFrame).toMatch(/sleep 2\.5 · <1s/);
  await settleUntil(() => /sleep 2\.5 · [12]s/.test(ui.backend.lastFrame));
  expect(ui.backend.lastFrame).toMatch(/sleep 2\.5 · [12]s/);
  // The budget is counted in settle rounds, not time: on an idle machine 300 of them
  // pass before a 2.5 s sleep ends. The wait is for the command's own clock.
  await settleUntil(() => ui.backend.lastFrame.includes('Done.'), 1500);
  expect(ui.backend.lastFrame).toContain('Done.');
  ui.app.unmount();
}, 10_000);

test('Esc stops it, and the block stays, saying so', async () => {
  const { ui } = await running('sleep 5');
  await settleUntil(() => ui.backend.lastFrame.includes('Running command…'));
  await openStretch(ui);
  await settleUntil(() => rowOf(ui, 'sleep 5 ·') >= 0);
  expect(rowOf(ui, 'sleep 5 ·')).toBeGreaterThanOrEqual(0);
  await ui.press('escape');
  await settleUntil(() => /sleep 5 · stopped/.test(ui.backend.lastFrame));
  expect(ui.backend.lastFrame).toMatch(/sleep 5 · stopped/);
  ui.app.unmount();
});

test('the person\'s own !command is live too, and says where it ran', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 24, undefined, { shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('!echo one; sleep 1.2; echo two');
  await ui.press('return');
  await settleUntil(() => /echo one; sleep 1\.2; echo two · (?:<1s|\d+s)/.test(ui.backend.lastFrame));
  // Live, not the finished line — while it runs the tail is a bare running clock
  // ("· Ns"), never the "✓ Ns" the block settles on once it ends.
  expect(ui.backend.lastFrame).toMatch(/echo one; sleep 1\.2; echo two · (?:<1s|\d+s)/);
  await settleUntil(() => /✓ (?:<1s|\d+s) · /.test(ui.backend.lastFrame));
  expect(ui.backend.lastFrame).toMatch(/✓ (?:<1s|\d+s) · /);
  ui.app.unmount();
});

test('two run_command calls in one turn never collide, even when the provider\'s own ids repeat', async () => {
  // ScriptedModel restarts its tool-call ids at `call_0` every round (some real
  // servers send '' or reuse ids too) — a view's callId must not depend on that id
  // being unique across the whole turn, only within its own call.
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'echo AAA-first' } }],
    [{ tool: 'run_command', args: { command: 'echo BBB-second' } }],
    [{ text: 'Done.' }],
  );
  const ui = await bootApp(model, 100, 24, undefined, { shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command') && ui.backend.lastFrame.includes('echo AAA-first'));
  expect(ui.backend.lastFrame).toContain('echo AAA-first');
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command') && ui.backend.lastFrame.includes('echo BBB-second'));
  expect(ui.backend.lastFrame).toContain('echo BBB-second');
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Done.'));
  expect(ui.backend.lastFrame).toContain('Done.');
  // Two consecutive commands are the stretch's one line — one level down, both blocks
  // stand: the second round's call never overwrote the first's.
  expect(ui.backend.lastFrame).toMatch(/\+ 2 commands/);
  expect(ui.backend.lastFrame).not.toMatch(/(Ran|Running) \d+ commands/);
  await openStretch(ui);
  await settleUntil(() => /echo AAA-first · ✓/.test(ui.backend.lastFrame));
  expect(ui.backend.lastFrame).toMatch(/echo AAA-first · ✓/);
  expect(ui.backend.lastFrame).toMatch(/echo BBB-second · ✓/);
  ui.app.unmount();
});

test('/clear during a running command: its eventual completion never lands in the fresh conversation', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'echo XYZ; sleep 1.5' } }], [{ text: 'Done.' }]);
  const ui = await bootApp(model, 100, 24, undefined, { shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Running command…'));
  await openStretch(ui);
  await settleUntil(() => rowOf(ui, 'echo XYZ; sleep 1.5') >= 0);
  expect(rowOf(ui, 'echo XYZ; sleep 1.5')).toBeGreaterThanOrEqual(0);
  await ui.type('/clear');
  await ui.press('return');
  await settle(6);
  // Cleared at once.
  expect(ui.backend.lastFrame).not.toContain('echo XYZ');
  // Wait well past the command's own end (1.5s) — whether /clear's abort actually
  // killed it or it ran to completion regardless, its arrival must still not reach
  // the fresh, cleared conversation the person is now looking at.
  await settle(500);
  expect(ui.backend.lastFrame).not.toContain('XYZ');
  ui.app.unmount();
}, 10_000);

test('the model is sent a !command\'s output as plain text, and never a view', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Seen.' }]);
  const ui = await bootApp(model, 100, 24, undefined, { shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('!echo marker-42');
  await ui.press('return');
  await settleUntil(() => /✓ (?:<1s|\d+s)/.test(ui.backend.lastFrame));
  expect(ui.backend.lastFrame).toMatch(/✓ (?:<1s|\d+s)/);
  await ui.type('what did it print');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Seen.'));
  expect(ui.backend.lastFrame).toContain('Seen.');
  const sent = JSON.stringify(model.requests.at(-1)!.messages);
  expect(sent).toContain('marker-42');
  expect(sent).not.toContain('"views"');
  ui.app.unmount();
});

test('three commands in a row fold into one line, and open into their own records', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'Next: one.\n' }, { tool: 'run_command', args: { command: 'echo one' } }],
    [{ text: 'Next: two.\n' }, { tool: 'run_command', args: { command: 'echo two' } }],
    [{ text: 'Next: three.\n' }, { tool: 'run_command', args: { command: 'echo three' } }],
    // Not "All three." (nor "Done.", which embeds "one.") — the answer must not
    // itself contain any of the step-text substrings the assertions below check
    // have folded away, or the collision is with the test's own wording rather
    // than with the code under test.
    [{ text: 'All set.' }],
  );
  const ui = await bootApp(model, 100, 30, undefined, { shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  for (let i = 0; i < 3; i++) {
    await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
    expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
    await ui.press('y');
  }
  await settleUntil(() => ui.backend.lastFrame.includes('All set.'));
  expect(ui.backend.lastFrame).toContain('All set.');
  expect(ui.backend.lastFrame).toMatch(/\+ 3 commands/);
  expect(ui.backend.lastFrame).not.toMatch(/(Ran|Running) \d+ commands/);
  expect(ui.backend.lastFrame).not.toContain('echo two ·');
  // The stretch's line takes the place of every step line, the first one included.
  for (const step of ['one.', 'two.', 'three.']) expect(ui.backend.lastFrame).not.toContain(step);
  await openStretch(ui);
  for (const c of ['echo one ·', 'echo two ·', 'echo three ·']) expect(ui.backend.lastFrame).toContain(c);
  expect(ui.backend.lastFrame).not.toContain('one.');
  ui.app.unmount();
});

test('another tool between two commands keeps them apart', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'echo a' } }],
    [{ tool: 'datetime', args: {} }],
    [{ tool: 'run_command', args: { command: 'echo b' } }],
    [{ text: 'Both.' }],
  );
  const ui = await bootApp(model, 100, 30, undefined, { shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  for (let i = 0; i < 2; i++) {
    await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
    expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
    await ui.press('y');
  }
  await settleUntil(() => ui.backend.lastFrame.includes('Both.'));
  expect(ui.backend.lastFrame).toContain('Both.');
  // Not `.not.toContain('commands ·')` — the footer's own `/ commands ·` hint
  // contains that substring on every frame, group or no group.
  expect(ui.backend.lastFrame).not.toMatch(/(Ran|Running) \d+ commands/);
  // One stretch holds both blocks and the tool between them; opened, each block stands
  // on its own line, apart.
  await click(ui, rowOf(ui, '+ 2 commands, 1 tool'));
  expect(ui.backend.lastFrame).toContain('echo a ·');
  expect(ui.backend.lastFrame).toContain('echo b ·');
  ui.app.unmount();
});

test('a command opened before a second one starts stays open inside the group', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'echo first-out' } }],
    [{ hold: true }, { tool: 'run_command', args: { command: 'echo second-out' } }],
    [{ text: 'Both ran.' }],
  );
  const ui = await bootApp(model, 100, 30, undefined, { shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  await ui.press('y');
  // `echo` finishes before a frame can show it running: the stretch's closed line is the
  // drawn fact that the command is there, and a click opens the record inside it.
  await settleUntil(() => /\+ \d+ commands?/.test(ui.backend.lastFrame));
  await openStretch(ui);
  await settleUntil(() => /echo first-out · ✓/.test(ui.backend.lastFrame));
  expect(ui.backend.lastFrame).toMatch(/echo first-out · ✓/);
  await click(ui, rowOf(ui, 'echo first-out ·'));
  await settleUntil(() => ui.backend.lastFrame.includes('│ first-out'));
  expect(ui.backend.lastFrame).toContain('│ first-out');
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Both ran.'));
  expect(ui.backend.lastFrame).toContain('Both ran.');
  expect(ui.backend.lastFrame).toContain('│ first-out');
  ui.app.unmount();
});

test('the stretch of commands closes whole from its own line, and a second click reopens it', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'run_command', args: { command: 'echo left-out' } }],
    [{ hold: true }, { tool: 'run_command', args: { command: 'echo right-out' } }],
    [{ text: 'Both ran.' }],
  );
  const ui = await bootApp(model, 100, 30, undefined, { shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  await ui.press('y');
  // As above: the command ends before a frame can show it running.
  await settleUntil(() => /\+ \d+ commands?/.test(ui.backend.lastFrame));
  // Open the stretch, then the lone command's record: its body is on the screen before
  // the second command arrives. The stretch's id is derived from its first member's fold,
  // so it does not move when the stretch grows: the line the person opened is the line
  // that stands.
  await openStretch(ui);
  await settleUntil(() => /echo left-out · ✓/.test(ui.backend.lastFrame));
  expect(ui.backend.lastFrame).toMatch(/echo left-out · ✓/);
  await click(ui, rowOf(ui, 'echo left-out ·'));
  await settleUntil(() => ui.backend.lastFrame.includes('│ left-out'));
  expect(ui.backend.lastFrame).toContain('│ left-out');
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Both ran.'));
  expect(ui.backend.lastFrame).toContain('Both ran.');
  expect(ui.backend.lastFrame).toMatch(/\+ 2 commands/);
  expect(ui.backend.lastFrame).not.toMatch(/(Ran|Running) \d+ commands/);
  expect(ui.backend.lastFrame).toContain('│ left-out');
  // The line closes the WHOLE stretch — every record under it, the body that was open
  // included — and a second click brings them all back.
  await click(ui, rowOf(ui, '+ 2 commands'));
  await settleUntil(() => !ui.backend.lastFrame.includes('│ left-out'));
  expect(ui.backend.lastFrame).not.toContain('│ left-out');
  expect(ui.backend.lastFrame).not.toContain('echo left-out ·');
  expect(ui.backend.lastFrame).not.toContain('echo right-out ·');
  expect(ui.backend.lastFrame).toMatch(/\+ 2 commands/);
  await click(ui, rowOf(ui, '+ 2 commands'));
  await settleUntil(() => ui.backend.lastFrame.includes('echo left-out ·'));
  expect(ui.backend.lastFrame).toContain('echo left-out ·');
  expect(ui.backend.lastFrame).toContain('echo right-out ·');
  ui.app.unmount();
});

test('a session keeps what a view IS, not how it was drawn, and a restart draws it again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-live-sess-'));
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'echo saved' } }], [{ text: 'Saved.' }]);
  const ui = await bootApp(model, 100, 24, undefined, { sessions: { dir }, shell: { timeoutMs: 20000 } });
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  expect(ui.backend.lastFrame).toContain('Confirm write: run_command');
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Saved.'));
  expect(ui.backend.lastFrame).toContain('Saved.');
  // The session's save is debounced (250 ms after its last change): the wait is for the
  // file that carries the view's record — what the asserts below read — on a real clock,
  // never for a number of milliseconds.
  await settleUntilShared(() => { const f = sessionFiles(dir)[0]; return !!f && fs.readFileSync(path.join(dir, f), 'utf8').includes('"kind":"console"'); }, { ms: 2000 }, 'the debounced save carries the live views');
  ui.app.unmount();

  const file = sessionFiles(dir)[0];
  expect(file).toBeDefined();
  const saved = fs.readFileSync(path.join(dir, file!), 'utf8');
  expect(saved).toContain('"kind":"console"');
  expect(saved).toContain('"command":"echo saved"');
  expect(saved).not.toContain('│ '); // no drawn rows
  expect(saved).not.toContain('✓');

  const again = await bootApp(new ScriptedModel(), 100, 24, undefined, { sessions: { dir } });
  await settle(6);
  await again.press('F');
  await pickUp(again);
  await settleUntil(() => again.backend.lastFrame.includes('+ 1 command'));
  await openStretch(again);
  await settleUntil(() => /echo saved · ✓ (?:<1s|\d+s)/.test(again.backend.lastFrame));
  expect(again.backend.lastFrame).toMatch(/echo saved · ✓ (?:<1s|\d+s)/);
  again.app.unmount();
});

test('a view with an unknown kind is drawn as a fallback line, never a "Cannot update a component" warning', async () => {
  // A saved view whose kind no renderer answers to — a plugin disabled since it was
  // drawn, or (as here) a kind that never had one — reaches `frameView` on the very
  // first render of a restored session, straight from `ChatMessages`' own render
  // pass. `onViewFail` never calls `pushLog` synchronously there: that would end in the
  // App's `notify()` (a setState) — updating a different component while this one is
  // still rendering, which React refuses loudly.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-live-sess-'));
  const id = newSessionId();
  const raw = {
    version: SESSION_VERSION, id, title: '', createdAt: '2026-09-23T10:00:00.000Z', updatedAt: '2026-09-23T10:00:00.000Z',
    messages: [
      { role: 'user', content: 'what happened here' },
      { role: 'view', content: '', views: [{ kind: 'gone:card', data: {}, phase: 'done', startedAt: 0 }] },
    ],
    api: [], summary: '', plan: [], usage: null, prompts: [], draft: '', project: hereProject(),
  };
  fs.mkdirSync(hereHome(dir), { recursive: true });
  fs.writeFileSync(path.join(hereHome(dir), `${id}.json`), JSON.stringify(raw));

  const errors: unknown[][] = [];
  const errSpy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args); });
  try {
    const ui = await bootApp(new ScriptedModel(), 100, 24, undefined, { sessions: { dir } });
    await settle(6);
    await ui.press('F');
    await pickUp(ui);
    await settleUntil(() => ui.backend.lastFrame.includes('▸ gone:card'));
    expect(ui.backend.lastFrame).toContain('▸ gone:card');
    // The line is written to the log, off the render path.
    await ui.press('escape', 'escape');
    await ui.press('L');
    await settleUntil(() => ui.backend.lastFrame.includes('[view] gone:card'));
    const logged = ui.backend.lastFrame.split('\n').filter((r) => r.includes('[view] gone:card'));
    expect(logged.length).toBe(1);
    expect(logged[0]).toContain('[view] gone:card: no renderer — drawn as one line');
    ui.app.unmount();
  } finally {
    errSpy.mockRestore();
  }
  const bad = errors.filter((args) => args.some((a) => String(a).includes('Cannot update a component')));
  expect(bad).toEqual([]);
});

test('a tool that opens a live view, updates it and discards it: on screen while live, gone once the call ends', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'show_card', args: {} }], [{ text: 'Card done.' }]);
  const guests = (make: Make) => [make('cardtool', {
    name: 'cardtool',
    tools: [{
      id: 'cardtool',
      tools: [{
        type: 'function',
        function: { name: 'show_card', description: 'Show a card while it works.', parameters: { type: 'object', properties: {}, required: [] } },
      }],
      async exec(name: string, _args: Record<string, unknown>, ctx: { liveView?: (kind: string, data: unknown) => { update(d: unknown): void; discard(): void } }) {
        const v = ctx.liveView?.('card', { title: 'one' });
        await new Promise((r) => setTimeout(r, 30));
        v?.update({ title: 'two' });
        // Past the 200ms live-redraw coalesce (src/plugins/assistant.ts, LIVE_REDRAW_MS),
        // so the update is actually on screen — still live — before it is discarded.
        await new Promise((r) => setTimeout(r, 260));
        v?.discard();
        return 'card shown and discarded';
      },
    }],
    viewRenderers: { card: (data: unknown) => [[{ text: `card: ${String((data as { title?: string } | null)?.title ?? '')}` }]] },
  })];
  const ui = await bootApp(model, 100, 24, guests, {});
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('card: one'));
  expect(ui.backend.lastFrame).toContain('card: one');
  await settleUntil(() => ui.backend.lastFrame.includes('card: two'));
  expect(ui.backend.lastFrame).toContain('card: two');
  await settleUntil(() => ui.backend.lastFrame.includes('Card done.'));
  expect(ui.backend.lastFrame).toContain('Card done.');
  // Discarded before the call returned: gone from the screen once it ends.
  expect(ui.backend.lastFrame).not.toContain('card:');
  ui.app.unmount();
});
