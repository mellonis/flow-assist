// Ctrl+C, Ctrl+D and Ctrl+Z through the real TUI: one press never ends or suspends the
// app; Ctrl+C stops a running turn; Esc stops a turn on its first press and the queue
// goes on in new turns when a run is stopped (a failed run puts it back into the field).
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil as settleUntilShared } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

type UI = Awaited<ReturnType<typeof bootApp>>;
// The field's own row — the bottommost `❯ ` line, where what the person typed stands.
const fieldRow = (ui: UI) => ui.backend.lastFrame.split('\n').filter((r) => r.includes('❯ ')).at(-1) ?? '';
// A ctrl key as a terminal delivers it; the answer is whether the app consumed it —
// what a TTY backend reads to skip its own exit / suspend.
const ctrl = async (ui: UI, name: string) => { const consumed = ui.backend.press({ name, ctrl: true }); await settle(); return consumed; };
const settleUntil = async (cond: () => boolean, ms = 3000, label?: string) => settleUntilShared(cond, { ms }, label);

test('Ctrl+C while an answer is coming stops it, as Esc does — the app lives, nothing is armed', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Looking, ' }, { hold: true }, { text: 'never.' }]);
  const ui = await bootApp(model, 100, 26);
  await ui.press('F');
  await ui.type('how far is my branch');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Looking,'));
  expect(ui.backend.lastFrame).toContain('Looking,');

  expect(await ctrl(ui, 'c')).toBe(true);
  await settleUntil(() => ui.backend.lastFrame.includes('stopped (^c)'));
  // The quiet line names the key that stopped it.
  expect(ui.backend.lastFrame).toContain('stopped (^c)');
  expect(ui.backend.lastFrame).not.toContain('stopped (Esc)');
  expect(ui.backend.lastFrame).not.toContain('never.');
  expect(ui.backend.lastFrame).not.toContain('again to exit');
  expect(ui.exits()).toBe(0);
  ui.app.unmount();
});

test('Ctrl+C while a write waits for its y/n declines it and stops the turn', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-exitkeys-')));
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'echo hi' } }], [{ text: 'never.' }]);
  const ui = await bootApp(model, 110, 30, undefined, { shell: { roots: [root] } });
  await ui.press('F');
  await ui.type('run it');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('echo hi'));

  expect(await ctrl(ui, 'c')).toBe(true);
  await settleUntil(() => ui.backend.lastFrame.includes('stopped (^c)'));
  expect(ui.backend.lastFrame).toContain('stopped (^c)');
  expect(ui.backend.lastFrame).not.toContain('never.');
  expect(ui.exits()).toBe(0);
  ui.app.unmount();
});

test('idle, Ctrl+C arms (`^c again to exit`) and a second exits; another key in between disarms', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 26);
  await ui.press('F');

  expect(await ctrl(ui, 'c')).toBe(true);
  expect(ui.backend.lastFrame).toContain('^c again to exit');
  expect(ui.exits()).toBe(0);
  await ui.type('x'); // any other key disarms
  expect(ui.backend.lastFrame).not.toContain('again to exit');
  expect(await ctrl(ui, 'c')).toBe(true);
  expect(ui.exits()).toBe(0);

  expect(await ctrl(ui, 'c')).toBe(true);
  expect(ui.exits()).toBe(1);
  ui.app.unmount();
});

test('Ctrl+C takes a second press on the start screen too, said on the bottom row', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 26);
  expect(await ctrl(ui, 'c')).toBe(true);
  expect(ui.backend.lastFrame).toContain('^c again to exit');
  expect(ui.exits()).toBe(0);
  expect(await ctrl(ui, 'c')).toBe(true);
  expect(ui.exits()).toBe(1);
  ui.app.unmount();
});

test('the arm fades after about two seconds', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 26);
  await ctrl(ui, 'c');
  expect(ui.backend.lastFrame).toContain('^c again to exit');
  // The arm window is a real two seconds (ARM_MS); the pin waits for the arm to FADE and
  // for no longer — it walls the fade as an UPPER bound (≤ 4 s) and no floor: measuring
  // the two seconds themselves needs `ARM_MS`'s clock behind a seam (the pager.e2e
  // precedent), which is wave 3's route, not this claim's.
  await settleUntil(() => !ui.backend.lastFrame.includes('again to exit'), 4000, 'the arm fades after its window');
  await settle();
  expect(ui.backend.lastFrame).not.toContain('again to exit');
  await ctrl(ui, 'c');
  expect(ui.exits()).toBe(0);
  ui.app.unmount();
});

test('Ctrl+D on an empty field arms the exit, a second exits; in a field with text it deletes forward', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 26);
  await ui.press('F');
  await ui.type('abc');
  await ui.press('left');
  expect(await ctrl(ui, 'd')).toBe(true);
  expect(ui.backend.lastFrame).toContain('❯ ab');
  expect(ui.backend.lastFrame).not.toContain('❯ abc');
  expect(ui.backend.lastFrame).not.toContain('again to exit');

  await ui.press('escape'); // clear the field
  expect(await ctrl(ui, 'd')).toBe(true);
  expect(ui.backend.lastFrame).toContain('^d again to exit');
  expect(ui.exits()).toBe(0);
  expect(await ctrl(ui, 'd')).toBe(true);
  expect(ui.exits()).toBe(1);
  ui.app.unmount();
});

test('Ctrl+Z once does not suspend (`^z again to suspend`); twice lets the key through to the backend', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Looking, ' }, { hold: true }, { text: 'done.' }]);
  const ui = await bootApp(model, 100, 26);
  await ui.press('F');
  await ui.type('go');
  await ui.press('return');

  // Mid-answer: an accidental press never pauses the request.
  expect(await ctrl(ui, 'z')).toBe(true);
  expect(ui.backend.lastFrame).toContain('^z again to suspend');
  await ui.type('a'); // disarms
  expect(ui.backend.lastFrame).not.toContain('again to suspend');

  expect(await ctrl(ui, 'z')).toBe(true);
  // The second press is NOT consumed: the TTY backend hands the terminal back and
  // stops the process (SIGTSTP); on `fg` it repaints.
  expect(await ctrl(ui, 'z')).toBe(false);
  expect(ui.exits()).toBe(0);
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('done.'));
  expect(ui.backend.lastFrame).toContain('done.');
  ui.app.unmount();
});

test('with a message queued and a tool running, ONE Esc stops the turn; the queued messages run in new turns after the stop', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }], [{ text: 'Checking, ' }, { hold: true }, { text: 'never.' }], [{ text: 'Right.' }, { hold: true }], [{ text: 'Done.' }]);
  const ui = await bootApp(model, 100, 30);
  await ui.press('F');
  await ui.type('first');
  await ui.press('return');
  await settle(10);
  await ui.type('second thoughts');
  await ui.press('return');
  await ui.type('third');
  await ui.press('return');
  // The strip draws one `⏎` row per own queued line — two here, `third` under
  // `second thoughts`.
  expect(ui.backend.lastFrame).toContain('⏎ second thoughts');
  expect(ui.backend.lastFrame).toContain('⏎ third');
  await ui.type('a draft');

  await ui.press('escape');
  // Stopped on the first press: the queue's head went out as a turn of its own — one
  // press, nothing of the person's lost.
  await settleUntil(() => model.requests.length === 3, 3000);
  expect(ui.backend.lastFrame).toContain('stopped (Esc)');
  expect(String(model.requests[2]!.messages.at(-1)!.content)).toContain('second thoughts');
  // The rest stays queued, in order, and the draft in the field is the person's own.
  expect(ui.backend.lastFrame).toContain('⏎ third');
  expect(fieldRow(ui)).toContain('a draft');
  // The rest goes on at the new turn's end, in order: the queue runs.
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Done.'), 3000);
  expect(model.requests).toHaveLength(4);
  expect(String(model.requests[3]!.messages.at(-1)!.content)).toContain('third');
  ui.app.unmount();
});

test('a failed turn does not send the queue either — it comes back into the field', async () => {
  const model = new ScriptedModel();
  const ui = await bootApp(model, 100, 28, undefined, { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', retries: 0 } });
  // The first request hangs until the test lets it fail, as a provider's 500 would.
  const scripted = globalThis.fetch;
  let failNow: () => void = () => {};
  const failed = new Promise<void>((r) => { failNow = r; });
  let calls = 0;
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    calls++;
    if (calls === 1) { await failed; return new Response('upstream is down', { status: 500 }); }
    return scripted(url as string, init);
  }) as typeof fetch;
  await ui.press('F');
  await ui.type('first');
  await ui.press('return');
  await ui.type('queued one');
  await ui.press('return');
  expect(ui.backend.lastFrame).toContain('⏎ queued one');

  failNow();
  await settleUntil(() => ui.backend.lastFrame.includes('upstream is down'));
  expect(ui.backend.lastFrame).toContain('upstream is down');
  expect(ui.backend.lastFrame).toContain('❯ queued one');
  expect(ui.backend.lastFrame).not.toMatch(/queued:/);
  expect(calls).toBe(1);
  ui.app.unmount();
});

test('↑ on an empty field takes every queued message of theirs back; with the queue empty it walks history', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one.' }], [{ text: 'Looking, ' }, { hold: true }, { text: 'done.' }], [{ text: 'ack.' }]);
  const ui = await bootApp(model, 100, 28);
  await ui.press('F');
  await ui.type('earlier prompt');
  await ui.press('return');
  await settle(14);
  await ui.type('now');
  await ui.press('return');
  await ui.type('queued a');
  await ui.press('return');
  await ui.type('queued b');
  await ui.press('return');
  // The strip draws one `⏎` row per own queued line — two here.
  expect(ui.backend.lastFrame).toContain('⏎ queued a');
  expect(ui.backend.lastFrame).toContain('⏎ queued b');
  expect(ui.backend.lastFrame).toContain('↑ back'); // in a turn, beside when it reaches the model

  await ui.press('up');
  // ↑ with own lines queued took ALL of them: the field holds both, joined by a blank
  // line, in queue order — the first in the prompt row, the second under it — and the
  // strip is empty.
  expect(ui.backend.lastFrame).toContain('❯ queued a');
  expect(ui.backend.lastFrame).toContain('queued b');
  expect(ui.backend.lastFrame).not.toContain('⏎ queued');
  expect(ui.backend.lastFrame).not.toContain('↑ back'); // not from a draft
  await ui.press('escape'); // the turn is still running: Esc stops it, the field stays
  // The queue is empty (↑ took both lines): the stop starts no turn — the model's second
  // request is the last. What ↑ took back stays in the field — nothing lost.
  await settleUntil(() => ui.backend.lastFrame.includes('stopped (Esc)'), 3000);
  expect(fieldRow(ui)).toContain('queued a');
  expect(ui.backend.lastFrame).toContain('queued b'); // the second row of the joined draft

  await ui.press('escape'); // idle now: clears the field
  // ↑/↓ walk the prompt history (what was SENT), newest first.
  await ui.press('up');
  expect(fieldRow(ui)).toContain('now');
  await ui.press('up');
  expect(fieldRow(ui)).toContain('earlier prompt');
  ui.app.unmount();
});

for (const stop of ['escape', 'ctrl+c'] as const) {
  test(`a message queued behind a running !command runs in a new turn when ${stop === 'escape' ? 'Esc' : 'Ctrl+C'} stops it`, async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-exitkeys-sh-')));
    const model = new ScriptedModel();
    const ui = await bootApp(model, 110, 30, undefined, { shell: { roots: [root] } });
    await ui.press('F');
    const t0 = Date.now();
    await ui.type('!sleep 5');
    await ui.press('return');
    await settleUntil(() => ui.backend.lastFrame.includes('sleep 5'));
    await ui.type('after the command');
    await ui.press('return');
    expect(ui.backend.lastFrame).toContain('⏎ after the command');

    if (stop === 'escape') await ui.press('escape'); else expect(await ctrl(ui, 'c')).toBe(true);
    // The stop ended the command; the queued message went out next as a turn of its own.
    await settleUntil(() => model.requests.length === 1, 3000);
    expect(ui.backend.lastFrame).toContain('stopped');
    expect(ui.backend.lastFrame).toContain('❯ after the command');
    expect(ui.backend.lastFrame).not.toMatch(/queued:/);
    expect(ui.exits()).toBe(0);
    // What the model is told with the next message names the key too.
    model.script([{ text: 'ok.' }]);
    await ui.type('next');
    await ui.press('return');
    await settle(14);
    const told = JSON.stringify(model.requests.at(-1)!.messages);
    expect(told).toContain(stop === 'escape' ? 'stopped (Esc)' : 'stopped (^c)');
    expect(Date.now() - t0).toBeLessThan(4500); // the process was killed, not waited for
    ui.app.unmount();
  });
}

test('Esc Esc armed, then ↓ opens the work panel: the door disarms, and one Esc closes the panel', async () => {
  const model = new ScriptedModel();
  const child = model.when((req) => firstUser(req).includes('DISARM'));
  child.script([{ hold: true as const }, { text: 'working.' }]);
  // Docked on the right (a right panel needs 120 columns): a chat with the whole
  // terminal covers the line a toast draws on, and the subagent's start notice is a
  // toast — the label this waits for.
  const ui = await bootApp(model, 140, 30, undefined, { plugins: { assistant: { mode: 'panel', panel: { side: 'right' } } } });
  await ui.press('F');
  await ui.type('/subagent DISARM do it');
  await ui.press('return');
  await settleUntil(() => /disarm-do/i.test(ui.backend.lastFrame));

  await ui.press('escape');
  await settle(2);
  // Docked, the door the arm holds is the chat's own collapse door (`escWord`).
  expect(ui.backend.lastFrame).toContain('again to collapse');

  // ↓ hands the keys to the work panel (the field empty, nothing shown in history): the
  // key was the person's, so the Esc-Esc arm goes with it — and the hint is the panel's
  // own keys, where one Esc closes the panel rather than firing the armed door.
  await ui.press('down');
  await settleUntil(() => ui.backend.lastFrame.includes('Flow Assist · Work'));
  expect(ui.backend.lastFrame).not.toContain('again to collapse');
  expect(ui.backend.lastFrame).toContain('Esc close');
  await ui.press('escape');
  await settleUntil(() => !ui.backend.lastFrame.includes('Flow Assist · Work'));
  expect(ui.backend.lastFrame).not.toContain('Flow Assist · Work');
  expect(ui.exits()).toBe(0);
  ui.app.unmount();
});
