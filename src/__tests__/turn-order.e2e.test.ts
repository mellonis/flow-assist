// A turn drawn in TIME ORDER. A round's text stays where it was drawn, in full and in
// the normal colour; the one that turns out to carry a tool call is a step — in `step`
// its calls fold to one line under it, in `open` they are a trail line — and the final
// round is the answer.
// Nothing a round drew ever moves above a later part of the turn: jumping it into
// a "kept" slot above EVERY diff of the turn would leave the screen with a tall diff.
// Driven through the real chat on the scripted model — one model round per scripted
// turn, so a turn that ends in a tool call is a step and the last one is the answer.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared, type Turn } from './helpers/scripted';
import type { Make } from '../loader/plugin';
import { SESSION_VERSION, newSessionId, type Session } from '../assistant/sessions.ts';
import { hereHome, hereProject, sessionFiles } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

type Ui = Awaited<ReturnType<typeof bootApp>>;

const settleUntil = async (ok: () => boolean, n = 200) => settleUntilShared(ok, n);
// The stream is painted once per live-redraw window (LIVE_REDRAW_MS), so a frame is read
// after the text it asks about has been drawn — or after the turn has ended — never
// after a fixed number of settles.
const shown = (ui: Ui, text: string) => settleUntil(() => ui.backend.lastFrame.includes(text));
const turnOver = (ui: Ui) => settleUntil(() => !ui.backend.lastFrame.includes('Esc stops'));
const rows = (ui: Ui) => ui.backend.lastFrame.split('\n');
// Everything on screen as one line: prose that wraps across rows is one sentence to a
// test (a step's text is prose; a docked chat is narrow).
const screen = (ui: Ui) => rows(ui)
  .map((l) => l.replace(/[╭-╯│]/g, ' ').trim())
  .filter(Boolean).join(' ');
const rowOf = (ui: Ui, needle: string) => rows(ui).findIndex((r) => r.includes(needle));
const times = (frame: string, needle: string) => frame.split(needle).length - 1;
// The answer's mark in the conversation's gutter — `ƒ` right after the window's left
// border. The frame's own title (`╭─ ƒ Flow Assist`) is not a row of the conversation.
const answerMarks = (ui: Ui) => rows(ui).filter((r) => /^\s*│ ƒ /.test(r)).length;
// The style of the cell a piece of text starts on, read from the buffer as it stands
// NOW — `lastBuffer` is a snapshot, so it is taken again after every change.
function cellOn(ui: Ui, needle: string): { dim?: boolean; fg?: string } {
  const all = rows(ui);
  const y = all.findIndex((r) => r.includes(needle));
  if (y < 0) throw new Error(`"${needle}" is not on screen:\n${ui.backend.lastFrame}`);
  const x = Array.from(all[y]!.slice(0, all[y]!.indexOf(needle))).length;
  return (ui.backend as unknown as { lastBuffer: { get(x: number, y: number): { style: { dim?: boolean; fg?: string } } } }).lastBuffer.get(x, y).style;
}
async function click(ui: Ui, y: number) {
  ui.backend.mouse('down', 12, y);
  ui.backend.mouse('up', 12, y);
  await settle(6);
}

// A guest whose one tool edits a file and reports the change — so a turn has a ✎ block
// in it. No `write` flag: these tests are about the turn, not the y/n.
const editor = (make: Make) => [make('clone', {
  tools: [{
    id: 'clone',
    tools: [{ type: 'function', function: { name: 'edit_app', description: 'Edit app.ts.', parameters: { type: 'object', properties: { b: { type: 'number' }, file: { type: 'string' }, content: { type: 'string' } } } } }],
    exec: async (_name: string, args: Record<string, unknown>, ctx: Record<string, unknown>) => {
      (ctx as { reportChange?: (c: unknown) => void }).reportChange?.({ title: `clone/app${args.file ?? ''}.ts`, before: 'const a = 1;\nconst b = 2;\n', after: `const a = 1;\nconst b = ${Number(args.b)};\n` });
      return 'edited';
    },
  }],
} as never)] as never;

// The pickup: a restart's first chat is CLEAN and `/resume 1` is how the saved session
// reaches the screen again. (The old truth these pins stood on: the restart's first
// chat WAS the saved session, its turn in the order it happened, back by itself.)
const pickUp = async (ui: Ui) => {
  await ui.type('/resume 1'); // this fixture holds one session
  await ui.press('return');
  await settle(6);
};

async function ask(model: ScriptedModel, turns: Turn[], extra: Record<string, unknown> = {}, size: [number, number] = [100, 50]): Promise<Ui> {
  model.script(...turns);
  const ui = await bootApp(model, size[0], size[1], editor, extra);
  await ui.press('F');
  await ui.type('set b to 42');
  await ui.press('return');
  await settle(20);
  return ui;
}

// text → a write → text → a tool → the answer, with a hold in each round of text so a
// frame can be taken while it streams.
const TURN: Turn[] = [
  [{ text: 'I will change b to 42.' }, { hold: true }, { tool: 'edit_app', args: { b: 42 } }],
  [{ text: 'Let me check the rest of the file.' }, { hold: true }, { tool: 'datetime', args: {} }],
  [{ text: 'All clear, nothing else uses b.' }, { tool: 'datetime', args: {} }],
  [{ text: 'Done: b is now ' }, { hold: true }, { text: '42.' }],
];

test('open: every round stays exactly where it was drawn, the text under the diff it followed', async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, TURN, { plugins: { assistant: { notes: 'open' } } });
  await shown(ui, 'I will change b to 42.');
  const at: Record<string, number[]> = {};
  const look = () => { for (const k of ['I will change b', '✎ clone/app.ts', 'Let me check the rest', 'All clear', 'Done: b is now']) (at[k] ??= []).push(rowOf(ui, k)); };
  look(); // round 1 streaming
  model.release();
  await shown(ui, 'Let me check the rest');
  look(); // the write landed; round 2 streaming
  model.release();
  await shown(ui, 'All clear');
  look(); // round 3 done; the answer streaming
  model.release();
  await shown(ui, 'Done: b is now 42.');
  look(); // the turn done

  // Each part, once drawn, sits on the same row in every later frame.
  const settled = (k: string) => at[k]!.filter((y) => y >= 0);
  for (const k of Object.keys(at)) expect(new Set(settled(k)).size).toBe(1);
  expect(settled('I will change b')).toHaveLength(4);
  // And the order is the order it happened in.
  const y = (k: string) => settled(k)[0]!;
  expect(y('I will change b')).toBeLessThan(y('✎ clone/app.ts'));
  expect(y('✎ clone/app.ts')).toBeLessThan(y('Let me check the rest'));
  expect(y('Let me check the rest')).toBeLessThan(y('All clear'));
  expect(y('All clear')).toBeLessThan(y('Done: b is now'));
  // `open` draws the steps in the normal colour; the answer is the only `ƒ`.
  expect(cellOn(ui, 'I will change b').dim).toBeFalsy();
  expect(cellOn(ui, 'All clear').dim).toBeFalsy();
  expect(answerMarks(ui)).toBe(1);
  expect(rows(ui)[y('Done: b is now')]).toMatch(/│ ƒ Done: b is now 42\./);
  ui.app.unmount();
});

test("step: a step's text stays in full where it was drawn, and only its calls fold", async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, TURN);
  await shown(ui, 'I will change b to 42.');
  // Round 1 streams in full, at full ink, with a live mark and no `ƒ`.
  const first = rowOf(ui, 'I will change b to 42.');
  expect(first).toBeGreaterThan(-1);
  expect(cellOn(ui, 'I will change b').dim).toBeFalsy();
  expect(answerMarks(ui)).toBe(0);
  model.release();
  await shown(ui, 'Let me check the rest');
  // It carried a call: the text stays on its row at full ink, and under it, past one
  // blank row, its call folds to one line.
  expect(rowOf(ui, 'I will change b to 42.')).toBe(first);
  expect(cellOn(ui, 'I will change b').dim).toBeFalsy();
  expect(rowOf(ui, '+ 1 tool')).toBe(first + 2);
  expect(rows(ui)[first + 1]).toMatch(/^\s*│\s*│?\s*$/);
  const diff = rowOf(ui, '✎ clone/app.ts');
  expect(diff).toBeGreaterThan(first + 2);
  const second = rowOf(ui, 'Let me check the rest');
  expect(second).toBeGreaterThan(diff);
  model.release();
  await shown(ui, 'Done: b is now');
  // Two steps with nothing between them: both texts in full, each with its own fold.
  const third = rowOf(ui, 'All clear, nothing else uses b.');
  expect(third).toBeGreaterThan(second);
  expect(cellOn(ui, 'Let me check the rest').dim).toBeFalsy();
  const folds = () => rows(ui).map((r, i) => (r.includes('+ 1 tool') ? i : -1)).filter((i) => i >= 0);
  expect(folds()).toEqual([first + 2, second + 2, third + 2]);
  // Nothing above moved.
  expect(rowOf(ui, 'I will change b to 42.')).toBe(first);
  expect(rowOf(ui, '✎ clone/app.ts')).toBe(diff);
  // A click opens the second step's calls alone.
  await click(ui, second + 2);
  expect(rows(ui)[second + 2]).toContain('▾ + 1 tool');
  expect(times(ui.backend.lastFrame, '▸ + 1 tool')).toBe(2);
  model.release();
  await shown(ui, 'Done: b is now 42.');
  // The fold opened a moment ago stays open as the answer arrives under it.
  expect(rows(ui)[second + 2]).toContain('▾ + 1 tool');
  expect(rowOf(ui, 'Done: b is now 42.')).toBeGreaterThan(third);
  expect(cellOn(ui, 'Done: b is now').dim).toBeFalsy();
  ui.app.unmount();
});

test('the answer gets its ƒ only once its round has ended — never a round that turns out to call a tool', async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, TURN);
  await shown(ui, 'I will change b to 42.');
  // Every frame while a round that will call a tool is streaming: no `ƒ` anywhere.
  expect(answerMarks(ui)).toBe(0);
  model.release();
  await shown(ui, 'Let me check the rest');
  expect(answerMarks(ui)).toBe(0);
  model.release();
  await shown(ui, 'Done: b is now');
  // The final round, mid-stream: still not known to be the answer, and already at the
  // normal ink — what it draws now is what stays.
  expect(ui.backend.lastFrame).toContain('Done: b is now');
  expect(answerMarks(ui)).toBe(0);
  expect(cellOn(ui, 'Done: b is now').dim).toBeFalsy();
  const y = rowOf(ui, 'Done: b is now');
  model.release();
  await shown(ui, 'Done: b is now 42.');
  // It ended with no call: the same row, `ƒ` and the normal colour.
  expect(answerMarks(ui)).toBe(1);
  expect(rowOf(ui, 'Done: b is now 42.')).toBe(y);
  expect(cellOn(ui, 'Done: b is now').dim).toBeFalsy();
  ui.app.unmount();
});

test('a round whose text and tool call arrive in ONE chunk keeps its text — and the next round is still the answer', async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, [
    [{ text: 'I will look in the notebook now.', tool: 'datetime', args: {} }],
    [{ text: 'Three entries.' }],
  ]);
  // Which rounds survive must not depend on how the network cuts the stream: read
  // before its own state update has run, a round would be lost, and the NEXT one
  // taken for the step it had been.
  const step = rowOf(ui, 'I will look in the notebook now.');
  expect(step).toBeGreaterThan(-1);
  expect(rowOf(ui, '▸ + 1 tool')).toBeGreaterThan(step);
  expect(rowOf(ui, 'Three entries.')).toBeGreaterThan(rowOf(ui, '▸ + 1 tool'));
  expect(rows(ui)[rowOf(ui, 'Three entries.')]).toMatch(/│ ƒ Three entries\./);
  expect(cellOn(ui, 'Three entries.').dim).toBeFalsy();
  ui.app.unmount();
});

test('a Next: line is its step without the token — streaming, drawn, opened and in open', async () => {
  const model = new ScriptedModel();
  // Docked on the right (a right panel needs 120 columns): a chat with the whole
  // terminal covers the line a toast draws on, and the `/notes` acknowledgement is a
  // toast — what the last wait here reads.
  const ui = await ask(model, [
    [{ text: 'Next: read app.ts' }, { hold: true }, { tool: 'datetime', args: {} }],
    [{ text: 'Nex' }, { hold: true }, { text: 't: count the entries\nThe notebook has a header.' }, { tool: 'datetime', args: {} }],
    [{ text: 'Three entries.' }],
  ], { plugins: { assistant: { mode: 'panel', panel: { side: 'right' } } } }, [140, 50]);
  await shown(ui, 'read app.ts'); // streaming, the token already gone
  const seen: string[] = [ui.backend.lastFrame];
  model.release();
  await settleUntil(() => model.held);
  seen.push(ui.backend.lastFrame); // `Nex` held back until it says what it is
  model.release();
  await shown(ui, 'Three entries.');
  seen.push(ui.backend.lastFrame);
  // Both steps in full, token-less, each with its call folded under it.
  for (const s of ['read app.ts', 'count the entries', 'The notebook has a header.']) expect(screen(ui)).toContain(s);
  expect(times(ui.backend.lastFrame, '+ 1 tool')).toBe(2);
  ui.backend.press({ name: 'o', ctrl: true });
  await settleUntil(() => times(ui.backend.lastFrame, '▾ + 1 tool') === 2);
  seen.push(ui.backend.lastFrame);
  expect(ui.backend.lastFrame).toContain('read app.ts');
  expect(ui.backend.lastFrame).toContain('count the entries');
  await ui.type('/notes open');
  await ui.press('return');
  await shown(ui, 'notes: open');
  seen.push(ui.backend.lastFrame);
  for (const frame of seen) {
    expect(frame).not.toContain('Next');
    expect(frame).not.toContain('Nex');
  }
  ui.app.unmount();
});

test('a step that is only its Next: line is drawn as that sentence', async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, [[{ text: 'Next: read app.ts' }, { tool: 'datetime', args: {} }], [{ text: 'Read.' }]]);
  const step = rowOf(ui, 'read app.ts');
  expect(step).toBeGreaterThan(-1);
  expect(rowOf(ui, '▸ + 1 tool')).toBeGreaterThan(step);
  expect(ui.backend.lastFrame).not.toContain('Next:');
  ui.app.unmount();
});

test('the answer is drawn as the model wrote it — its own Next: line included', async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, [[{ text: 'The config is fixed.\n\nNext: restart the server.' }]]);
  expect(ui.backend.lastFrame).toContain('Next: restart the server.');
  ui.app.unmount();
});

// ─── Each step's calls fold on their own ──────────────────────────────────────────────────
const TWO_RUNS: Turn[] = [
  [{ text: 'First I read it.' }, { tool: 'datetime', args: {} }],
  [{ text: 'Now I change it.' }, { tool: 'edit_app', args: { b: 42 } }],
  [{ text: 'Now I read it again.' }, { tool: 'datetime', args: {} }],
  [{ text: 'Then the tests.' }, { tool: 'edit_app', args: { b: 43, file: '.test' } }],
  [{ text: 'Done.' }],
];

test("each step's calls fold on their own: a click opens one, ^o opens all, and back", async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, TWO_RUNS);
  const steps = ['First I read it.', 'Now I change it.', 'Now I read it again.', 'Then the tests.'];
  const ys = steps.map((t) => rowOf(ui, t));
  for (const t of steps) expect(cellOn(ui, t).dim).toBeFalsy();
  const folds = () => rows(ui).map((r, i) => (r.includes('+ 1 tool') ? i : -1)).filter((i) => i >= 0);
  // A fold under each step, past one blank row; the diffs where the writes made them.
  expect(folds()).toEqual(ys.map((y) => y + 2));
  const diff = rowOf(ui, '✎ clone/app.ts');
  expect(diff).toBeGreaterThan(ys[1]!);
  expect(diff).toBeLessThan(ys[2]!);
  expect(rowOf(ui, '✎ clone/app.test.ts')).toBeGreaterThan(ys[3]!);

  // A click on the third step's fold opens it alone, in place; another folds it back.
  await click(ui, ys[2]! + 2);
  expect(rows(ui)[ys[2]! + 2]).toContain('▾ + 1 tool');
  expect(times(ui.backend.lastFrame, '▾ + 1 tool')).toBe(1);
  expect(rows(ui)[ys[2]! + 3]).toContain('⌁ datetime · ok');
  await click(ui, ys[2]! + 2);
  expect(times(ui.backend.lastFrame, '▾ + 1 tool')).toBe(0);
  expect(ui.backend.lastFrame).not.toContain('⌁ datetime · ok');

  // ^o: every fold at once, each where it happened; the texts stay where they are.
  ui.backend.press({ name: 'o', ctrl: true });
  await settleUntil(() => times(ui.backend.lastFrame, '▾ + 1 tool') === 4 && times(ui.backend.lastFrame, '⌁ datetime · ok') === 2);
  expect(times(ui.backend.lastFrame, '▾ + 1 tool')).toBe(4);
  expect(times(ui.backend.lastFrame, '⌁ datetime · ok')).toBe(2);
  expect(rowOf(ui, 'First I read it.')).toBe(ys[0]);
  expect(rowOf(ui, 'Now I change it.')).toBeLessThan(rowOf(ui, '✎ clone/app.ts'));
  expect(rowOf(ui, 'Now I read it again.')).toBeGreaterThan(rowOf(ui, '✎ clone/app.ts'));
  // …and on to the records' bodies, then every fold folded again.
  ui.backend.press({ name: 'o', ctrl: true });
  await settleUntil(() => times(ui.backend.lastFrame, '→ ok') >= 2);
  ui.backend.press({ name: 'o', ctrl: true });
  await settleUntil(() => times(ui.backend.lastFrame, '▸ + 1 tool') === 4);
  expect(times(ui.backend.lastFrame, '▸ + 1 tool')).toBe(4);
  expect(folds()).toEqual(ys.map((y) => y + 2));
  ui.app.unmount();
});

test("a drag copies what the model said, never a fold's line", async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, TWO_RUNS);
  // The drag starts on the last step's text and runs over its fold's line to the answer.
  const from = rowOf(ui, 'Then the tests.');
  expect(from).toBeGreaterThan(-1);
  const to = rowOf(ui, 'Done.');
  ui.backend.mouse('down', 2, from);
  for (let y = from; y <= to; y++) ui.backend.mouse('drag', 90, y);
  ui.backend.mouse('up', 90, to);
  await settle(4);
  const [text] = ui.backend.clipboard;
  expect(text).toContain('Then the tests.');
  expect(text).toContain('Done.');
  expect(text).not.toContain('+ 1 tool');
  ui.app.unmount();
});

// ─── Calls, where they were made ─────────────────────────────────────────────
// A step's own calls fold under it; calls no step made (a round that wrote nothing) are
// a trail of their own, where they happened — in the fold of the work before them.
const WITH_READS: Turn[] = [
  [{ text: 'First I look.' }, { tool: 'datetime', args: {} }],
  [{ text: 'Then I look again.' }, { tool: 'datetime', args: {} }],
  [{ tool: 'config_schema', args: {} }, { tool: 'config_schema', args: {} }],
  [{ text: 'Now I change it.' }, { tool: 'edit_app', args: { b: 42 } }],
  [{ text: 'Done.' }],
];

test('calls no step made stand where they were made; a click opens one, ^o all', async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, WITH_READS);
  // The calls of the second step and the calls no step made after it are one stretch,
  // between the second step's text and the third's.
  const stretch = rowOf(ui, '+ 3 tools');
  expect(stretch).toBeGreaterThan(rowOf(ui, 'Then I look again.'));
  expect(stretch).toBeLessThan(rowOf(ui, 'Now I change it.'));
  expect(times(ui.backend.lastFrame, '+ 1 tool')).toBe(2);
  await click(ui, stretch);
  const reads = rows(ui).findIndex((r) => r.includes('⌁ config_schema · ok'));
  expect(reads).toBeGreaterThan(rows(ui).findIndex((r) => r.includes('⌁ datetime · ok')));
  expect(reads).toBeLessThan(rowOf(ui, 'Now I change it.'));
  expect(rowOf(ui, '✎ clone/app.ts')).toBeGreaterThan(rowOf(ui, 'Now I change it.'));
  expect(rowOf(ui, 'Done.')).toBeGreaterThan(rowOf(ui, '✎ clone/app.ts'));
  // The trail sits where the call was made, never under the answer.
  expect(times(ui.backend.lastFrame, '⌁ config_schema · ok')).toBe(2);

  // A click on a call opens that record alone: what it answered, under it, and no
  // other body out.
  await click(ui, reads);
  expect(times(ui.backend.lastFrame, '→ ok')).toBe(1);
  await click(ui, rowOf(ui, '⌁ config_schema · ok'));
  expect(ui.backend.lastFrame).not.toMatch(/→ ok/);

  // ^o: every record's line, then every record's body — the steps' own calls included.
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  const all = ui.backend.lastFrame;
  expect(times(all, '⌁ datetime · ok')).toBe(2);
  expect(rowOf(ui, 'First I look.')).toBeLessThan(rowOf(ui, '⌁ config_schema · ok'));
  expect(rowOf(ui, '⌁ edit_app · ok')).toBeLessThan(rowOf(ui, '✎ clone/app.ts'));
  ui.backend.press({ name: 'o', ctrl: true });
  await settle(6);
  // Each body now carries its result lines, so the oldest one has scrolled off.
  expect(times(ui.backend.lastFrame, '→ ok')).toBe(4);
  expect(ui.backend.lastFrame).toContain('edited');
  ui.app.unmount();
});

// ─── The mode ─────────────────────────────────────────────────────────────────
test('/notes open and step both draw every step in the normal colour', async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, TWO_RUNS);
  await ui.type('/notes open');
  await ui.press('return');
  await settle(6);
  expect(ui.backend.lastFrame).not.toContain('+ 1 tool');
  expect(cellOn(ui, 'First I read it.').dim).toBeFalsy();
  // A step's text is not a fold: a click on it folds nothing.
  await click(ui, rowOf(ui, 'First I read it.'));
  expect(ui.backend.lastFrame).toContain('First I read it.');
  await ui.type('/notes step');
  await ui.press('return');
  await settle(6);
  expect(ui.backend.lastFrame).toContain('+ 1 tool');
  expect(cellOn(ui, 'First I read it.').dim).toBeFalsy();
  await click(ui, rowOf(ui, 'First I read it.'));
  expect(ui.backend.lastFrame).toContain('First I read it.');
  await ui.type('/notes fold');
  await ui.press('return');
  await settle(6);
  expect(ui.backend.lastFrame).toContain('/notes takes step or open');
  ui.app.unmount();
});

test('a config that still says fold or hidden reads as step; /clear comes back to the config', async () => {
  for (const old of ['fold', 'hidden']) {
    const model = new ScriptedModel();
    const ui = await ask(model, TWO_RUNS, { plugins: { assistant: { notes: old } } });
    expect(ui.backend.lastFrame).toContain('▸ + 1 tool');
    ui.app.unmount();
  }
  const model = new ScriptedModel();
  const ui = await ask(model, TWO_RUNS, { plugins: { assistant: { notes: 'open' } } });
  expect(ui.backend.lastFrame).not.toContain('+ 1 tool');
  await ui.type('/notes step');
  await ui.press('return');
  await settle(6);
  expect(ui.backend.lastFrame).toContain('+ 1 tool');
  await ui.type('/clear');
  await ui.press('return');
  await settle(10);
  model.script(...TWO_RUNS);
  await ui.type('and again');
  await ui.press('return');
  await shown(ui, 'Then the tests.');
  // Back to what the config asks for — the mode was this conversation's.
  expect(ui.backend.lastFrame).toContain('Then the tests.');
  expect(ui.backend.lastFrame).not.toContain('+ 1 tool');
  // /resume opens another conversation, and it brings the config's answer with it.
  await ui.type('/notes step');
  await ui.press('return');
  await settle(6);
  expect(ui.backend.lastFrame).toContain('+ 1 tool');
  await ui.type('/resume 2');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('Then the tests.');
  expect(ui.backend.lastFrame).not.toContain('+ 1 tool');
  ui.app.unmount();
});

test('Esc mid-round keeps what was written where it was — the answer so far, under stopped (Esc)', async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, [[{ text: 'There are three entries, ' }, { hold: true }, { text: 'all short.' }]]);
  await shown(ui, 'There are three entries,');
  const y = rowOf(ui, 'There are three entries,');
  expect(y).toBeGreaterThan(-1);
  expect(answerMarks(ui)).toBe(0);
  await ui.press('escape');
  await settleUntil(() => ui.backend.lastFrame.includes('stopped (Esc)'));
  // The turn is over, so what it had come to is its answer: the same row, the `ƒ`,
  // the normal colour — and the line under it says it was cut short.
  expect(rowOf(ui, 'There are three entries,')).toBe(y);
  expect(rows(ui)[y]).toMatch(/│ ƒ There are three entries,/);
  expect(cellOn(ui, 'There are three entries,').dim).toBeFalsy();
  expect(ui.backend.lastFrame).toContain('stopped (Esc)');
  ui.app.unmount();
});

test('Esc on a round that began with its Next: plan keeps it as a step — the text does not change', async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, [[{ text: 'Next: read the file.' }, { hold: true }, { tool: 'datetime', args: {} }]]);
  await shown(ui, 'read the file.');
  const y = rowOf(ui, 'read the file.');
  expect(y).toBeGreaterThan(-1);
  await ui.press('escape');
  await settleUntil(() => ui.backend.lastFrame.includes('stopped (Esc)'));
  // The same row, the same text — a step's, not the answer's `ƒ`.
  expect(rows(ui)[y]).toContain('read the file.');
  expect(ui.backend.lastFrame).not.toContain('Next');
  expect(answerMarks(ui)).toBe(0);
  ui.app.unmount();
});

test('a folded run says a call in it failed', async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, [[{ text: 'I try the tool.' }, { tool: 'no_such_tool', args: {} }], [{ text: 'It is not there.' }]]);
  const row = rows(ui)[rowOf(ui, '+ 1 tool')] ?? '';
  expect(row).toContain('✗');
  ui.app.unmount();
});

test('a call keeps what its trail line draws — never a 200 KB argument in the session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-turn-args-'));
  const model = new ScriptedModel();
  const big = 'x'.repeat(200_000);
  const ui = await ask(model, [[{ text: 'I write it.' }, { tool: 'edit_app', args: { b: 42, content: big } }], [{ text: 'Written.' }]], { sessions: { dir } });
  await ui.press('escape', 'escape'); // closing the chat saves at once
  ui.app.unmount();
  const file = sessionFiles(dir)[0]!;
  // The screen's list — the model's own history (`api`) keeps the call as it was
  // made, which it must: the model is sent it next turn.
  const screen = JSON.stringify((JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Session).messages);
  expect(screen.length).toBeLessThan(5_000);
  expect(screen).not.toContain('x'.repeat(200));
  expect(screen).toContain('edit_app');
});

test('Esc on a round known to carry a call keeps it as a step', async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, [[{ tool: 'datetime', args: {} }, { text: 'Now I count them.' }, { hold: true }]]);
  await shown(ui, 'Now I count them.');
  const y = rowOf(ui, 'Now I count them.');
  expect(y).toBeGreaterThan(-1);
  await ui.press('escape');
  await settleUntil(() => ui.backend.lastFrame.includes('stopped (Esc)'));
  // The same row, the same text — a step's, not the answer's `ƒ`.
  expect(rows(ui)[y]).toContain('Now I count them.');
  expect(answerMarks(ui)).toBe(0);
  ui.app.unmount();
});

// ─── Sessions ─────────────────────────────────────────────────────────────────
test('a restart keeps the turn in the order it happened', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-turn-sess-'));
  const first = new ScriptedModel();
  const one = await ask(first, TWO_RUNS, { sessions: { dir } });
  const before = ['First I read it.', '✎ clone/app.ts', 'Then the tests.', '✎ clone/app.test.ts', 'Done.'];
  expect(rowOf(one, 'Done.')).toBeGreaterThan(-1);
  await one.press('escape', 'escape'); // closing the chat saves at once
  one.app.unmount();

  const model = new ScriptedModel();
  const two = await bootApp(model, 100, 50, editor, { sessions: { dir }, plugins: { assistant: { notes: 'open' } } });
  await two.press('F');
  await settle(6);
  await pickUp(two);
  const ys = before.map((s) => rowOf(two, s));
  for (const y of ys) expect(y).toBeGreaterThan(-1);
  expect([...ys].sort((a, b) => a - b)).toEqual(ys);
  // What is saved is the parts, in order — never the category slots.
  const file = sessionFiles(dir)[0]!;
  const saved = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Session;
  const turn = saved.messages.find((m) => Array.isArray(m.parts)) as { parts: { kind: string }[] } & Record<string, unknown>;
  expect(turn.parts.map((p) => p.kind)).toEqual(['text', 'tools', 'text', 'tools', 'change', 'text', 'tools', 'text', 'tools', 'change']);
  for (const old of ['shown', 'process', 'changes', 'toolRuns', 'step', 'live', 'liveQuiet']) expect(old in turn).toBe(false);
  two.app.unmount();
});

test('a session saved before the time order still renders — and a malformed message does not break it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-turn-old-'));
  const id = newSessionId();
  const now = new Date().toISOString();
  const change = { title: 'clone/old.ts', diff: '@@ -1 +1 @@\n-const b = 2;\n+const b = 42;', added: 1, removed: 1, hidden: 0 };
  const s: Session = {
    version: SESSION_VERSION, id, title: 'old', createdAt: now, updatedAt: now,
    messages: [
      { role: 'user', content: 'old question' },
      // A session written by an older host: the narration of the tool rounds, the part
      // of it that was on screen, the one-line step, every change of the turn, the answer.
      { role: 'assistant', content: 'Old answer.', process: 'I looked at the old file.', shown: 'I looked at the old file.', step: 'look', changes: [change, { title: 7 }],
        toolRuns: [{ name: 'read_file', args: { path: 'old.ts' }, outcome: 'ok', detail: 'const b = 2;' }, { name: 'edit_file', args: {}, write: true, outcome: 'applied', detail: 'ok', changes: [change] }, 'junk'], duration: 1200 },
      { role: 'user', content: 'second question' },
      { role: 'assistant', content: 'Second answer.', parts: 'garbage' },
      { role: 'user', content: 'third question' },
      // A trail after a step with no diff between: its own row, not the step's calls. A
      // call that left a view is drawn by the view — never a second time here.
      { role: 'assistant', content: 'Third answer.', process: 'Third step.', toolRuns: [{ name: 'list_dir', outcome: 'ok' }, { name: 'run_command', outcome: 'ok', views: [{ kind: 'console' }] }] },
      null as never,
      'stray' as never,
    ],
    api: [{ role: 'user', content: 'old question' }, { role: 'assistant', content: 'Old answer.' }],
    summary: '', plan: [], usage: null, prompts: [], draft: '', project: hereProject(),
  };
  // Written as a file on disk, not through saveSession: this is what a hand edit or an
  // older host may have left, and saving is not what is being tested.
  fs.mkdirSync(hereHome(dir), { recursive: true });
  fs.writeFileSync(path.join(hereHome(dir), `${id}.json`), JSON.stringify(s), { mode: 0o600 });
  const model = new ScriptedModel();
  const ui = await bootApp(model, 100, 40, undefined, { sessions: { dir } });
  await ui.press('F');
  await settle(6);
  await pickUp(ui);
  // Converted to parts in the old order: the text, then the changes; the step line,
  // the `Next:` and the change that was not one are gone.
  const text = rowOf(ui, 'I looked at the old file.');
  expect(text).toBeGreaterThan(-1);
  expect(rowOf(ui, '✎ clone/old.ts')).toBeGreaterThan(text);
  // The trail that was drawn under the answer is one stretch's line just before it —
  // once; its calls are the members opened under it.
  const trail = rowOf(ui, '+ 1 edit, 1 read');
  expect(trail).toBeGreaterThan(rowOf(ui, '✎ clone/old.ts'));
  expect(rowOf(ui, 'Old answer.')).toBeGreaterThan(trail);
  await click(ui, trail);
  expect(times(ui.backend.lastFrame, 'read_file')).toBe(1);
  expect(ui.backend.lastFrame).not.toContain('Next:');
  expect(ui.backend.lastFrame).toContain('Second answer.');
  const third = rowOf(ui, 'third question');
  const run3 = rowOf(ui, 'Third step.');
  expect(run3).toBeGreaterThan(third);
  const step3 = rows(ui).findIndex((r, i) => i > run3 && r.includes('+ 1 read'));
  expect(step3).toBeGreaterThan(run3);
  await click(ui, step3);
  // Opening a block may scroll it into view: the rows are read again.
  const trail3 = rowOf(ui, '⌁ list_dir · ok');
  expect(trail3).toBeGreaterThan(rowOf(ui, '▾ + 1 read'));
  expect(rowOf(ui, '▾ + 1 read')).toBeGreaterThan(rowOf(ui, 'Third step.'));
  expect(rowOf(ui, 'Third answer.')).toBeGreaterThan(trail3);
  expect(ui.backend.lastFrame).not.toContain('run_command');
  ui.app.unmount();
});

test('the model is asked for one Next: line before a call, and never told to say nothing', async () => {
  const model = new ScriptedModel();
  const ui = await ask(model, TWO_RUNS);
  const sent = (model.requests[0]!.messages as { role: string; content?: string }[]).map((m) => String(m.content ?? '')).join('\n');
  expect(sent).toContain('Before you call a tool, write ONE short line that starts with "Next:" and says what you are about to do');
  expect(sent).toContain('Do not begin the final answer with "Next:"');
  expect(sent).not.toContain('think silently');
  ui.app.unmount();
});
