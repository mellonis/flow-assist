// A message queued during a running turn reaches the model at the next request
// boundary — after the current tool results — as the person's message; ↑ takes it back
// until then, and ⇥ on the empty field holds it for the turn's end instead.
// What reaches the model, and when, is queue-mid-turn.rig.test.ts; this file is what the
// queue line, the field and the list show.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import { png } from './helpers/image-fixtures';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });
const settleUntil = async (ok: () => boolean, n = 300) => settleUntilShared(ok, n);
const fieldRow = (frame: string) => frame.split('\n').filter((r) => r.includes('❯ ')).at(-1) ?? '';

type Door = import('../server/protocol.ts').BrainClient;
// A door whose answer to ONE named verb waits for the test: the request is made, and a
// /resume can land before the reply does. Only the first call is held — a key pressed
// after the switch must reach the brain at once.
function gatedVerb(verb: string, gate: Promise<void>): (local: Door) => Door {
  let first = true;
  return (local) => new Proxy(local, {
    get(target, prop) {
      if (prop === verb && first) {
        first = false;
        return async (...args: unknown[]) => {
          await gate;
          const call = target[prop as keyof Door] as unknown as (...a: unknown[]) => Promise<unknown>;
          return Reflect.apply(call, target, args);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

async function heldTurn() {
  const model = new ScriptedModel();
  // The first round calls a tool and then holds: the person types meanwhile.
  model.script([{ tool: 'datetime', args: {} }, { hold: true }], [{ text: 'Adjusted.' }]);
  const ui = await bootApp(model, 120, 30);
  await ui.press('F');
  await ui.type('do the long thing');
  await ui.press('return');
  await settle(6);
  await ui.type('not there, the other file');
  await ui.press('return');
  return { model, ui };
}

test('a queued message stands on screen where it reached the model: after the current step, before the answer it led to', async () => {
  const { model, ui } = await heldTurn();
  expect(ui.backend.lastFrame).toContain('reaches the model after this step');
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Adjusted.'));
  await settle(10);
  const frame = ui.backend.lastFrame;
  expect(frame).not.toMatch(/queued/);
  // On screen it stands where it reached the model: before the answer it led to.
  expect(frame.indexOf('not there, the other file')).toBeLessThan(frame.indexOf('Adjusted.'));
});

test('↑ puts a queued message back into the field before it is delivered', async () => {
  const { model, ui } = await heldTurn();
  await ui.press('up');
  expect(fieldRow(ui.backend.lastFrame)).toContain('not there, the other file');
  expect(ui.backend.lastFrame).not.toContain('reaches the model after this step');
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Adjusted.'));
});

// (e) ↑ with two own lines queued takes BOTH back: the field holds them joined by a
// blank line, in queue order, and the strip is empty behind it.
test('↑ takes every queued line back, joined by a blank line in queue order', async () => {
  const { model, ui } = await heldTurn();
  await ui.type('and a second line');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('and a second line'));
  await ui.press('up');
  await settle(10);
  const frame = ui.backend.lastFrame;
  const field = frame.split('\n').filter((r) => r.includes('❯ ') || (r.startsWith('│ ') && !r.includes('⏎'))).map((r) => r.trim());
  // The joined draft: the first line in the prompt row, the second under it — the blank
  // line between them is the field's own row the frame draws.
  expect(field.join('\n')).toContain('not there, the other file');
  expect(field.join('\n')).toContain('and a second line');
  // Queue order: the first line's row stands above the second's.
  const first = field.findIndex((r) => r.includes('not there, the other file'));
  const second = field.findIndex((r) => r.includes('and a second line'));
  expect(first).toBeGreaterThan(0);
  expect(second).toBeGreaterThan(first);
  expect(frame).not.toContain("held to the turn's end");
  model.release();
  await settleUntil(() => frame.includes('Adjusted.') || ui.backend.lastFrame.includes('Adjusted.'));
});

test('⇥ on the empty field says the queued message is held to the turn\'s end', async () => {
  const { model, ui } = await heldTurn();
  expect(ui.backend.lastFrame).toContain('⇥ hold to end');
  await ui.press('tab');
  expect(ui.backend.lastFrame).toContain('held to the turn\'s end');
  model.script([{ text: 'Now the other file.' }]);
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Now the other file.'));
});

test('two ⇥ in one tick hold the last line and then let it go again when the brain answers later', async () => {
  // A door that answers like a socket: the hold the brain applies lands in the read side
  // on a later tick, so the second key of one tick cannot see the first's push.
  const later = (local: import('../server/protocol.ts').BrainClient): import('../server/protocol.ts').BrainClient =>
    new Proxy(local, {
      get(target, prop, receiver) {
        if (prop === 'holdQueue') return (id: string) => new Promise((resolve) => { setTimeout(() => { void target.holdQueue(id).then(resolve); }, 20); });
        if (prop === 'releaseQueue') return (id: string) => new Promise((resolve) => { setTimeout(() => { void target.releaseQueue(id).then(resolve); }, 20); });
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }, { hold: true }], [{ text: 'Adjusted.' }]);
  const ui = await bootApp(model, 120, 30, undefined, {}, { brainClient: later });
  await ui.press('F');
  await ui.type('do the long thing');
  await ui.press('return');
  await settle(6);
  await ui.type('not there, the other file');
  await ui.press('return');
  expect(ui.backend.lastFrame).toContain('⇥ hold to end');
  ui.backend.press({ name: 'tab' });
  ui.backend.press({ name: 'tab' });
  // Both answers land before the line is read: the net effect of two ⇥ is a let-go.
  await settle(20);
  expect(ui.backend.lastFrame).toContain('reaches the model after this step');
  expect(ui.backend.lastFrame).not.toContain('held to the turn\'s end');
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Adjusted.'));
});

test('a held queue holds a correction typed after it: both lines read held, ⇥ releases', async () => {
  const { model, ui } = await heldTurn();
  await ui.press('tab'); // the queue is held: this note and any correction go at the turn's end
  await ui.type('and a correction');
  await ui.press('return');
  // The hold is one flag over the person's own messages: both lines carry `· held`, and
  // the tail (the last line's, the one ↑ takes back whole) names ⇥ release.
  expect(ui.backend.lastFrame).toMatch(/⏎ not there, the other file · held/);
  expect(ui.backend.lastFrame).toMatch(/⏎ and a correction · held · held to the turn's end · ↑ back · ⇥ release/);
  model.script([{ text: 'Now the note.' }]);
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Now the note.'));
});

test('the queue line says a message naming an image, and the ones behind it, wait for the turn\'s end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-queue-img-'));
  const shot = path.join(dir, 'shot.png');
  fs.writeFileSync(shot, png(40, 30));
  const model = new ScriptedModel();
  model.script([{ tool: 'datetime', args: {} }, { hold: true }], [{ text: 'Adjusted.' }], [{ text: 'Saw the image.' }], [{ text: 'And the rest.' }]);
  const ui = await bootApp(model, 140, 30, undefined, {}, { clipboardImage: () => ({ ok: true, path: shot }) });
  await ui.press('F');
  await ui.type('do the long thing');
  await ui.press('return');
  await settle(6);
  ui.backend.press({ name: 'v', ctrl: true });
  await settle();
  await ui.type(' look at this');
  await ui.press('return');
  expect(ui.backend.lastFrame).toContain('at the end of the turn (it names an image)');
  await ui.type('and then this');
  await ui.press('return');
  expect(ui.backend.lastFrame).toContain('at the end of the turn (behind an image)');
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('And the rest.'));
});

// A queue exit answers the conversation that ASKED for it. A /resume between ↑ and the
// reply moves the screen to another session; that session's field must not take the line
// the first one queued.
test('a take-back reply that lands after /resume does not write into the new field', async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const model = new ScriptedModel();
  model.script([{ text: 'X answer.' }], [{ hold: true }]);
  const ui = await bootApp(model, 120, 30, undefined, {}, { brainClient: gatedVerb('takeBackAllOwn', gate) });
  await ui.press('F');
  await ui.type('X question');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('X answer.'));
  await ui.type('/new');
  await ui.press('return');
  await settle(4);
  await ui.type('Y question');
  await ui.press('return');
  await settle(6);
  await ui.type('Y queued line');
  await ui.press('return');
  // The queued strip no longer carries the word `queued` — the lines draw bare under
  // their glyph. The line is up when its text is.
  await settleUntil(() => ui.backend.lastFrame.includes('Y queued line'));
  ui.backend.press({ name: 'up' });
  await ui.type('/resume 2');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('X answer.'));
  open();
  await settle(6);
  expect(ui.backend.lastFrame).toContain('X answer.');
  expect(fieldRow(ui.backend.lastFrame)).not.toContain('Y queued line');
  ui.app.unmount();
});

// The same for a failed run's restore: the queue it hands back belongs to the session
// that failed, not to whatever session is on screen when the answer arrives.
test("a failed run's queue that lands after /resume stays out of the new field", async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const model = new ScriptedModel();
  model.script([{ text: 'X answer.' }]);
  const ui = await bootApp(model, 120, 30, undefined, { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', retries: 0 } }, { brainClient: gatedVerb('restoreQueue', gate) });
  // The first request answers; the second hangs until the test lets it fail, as a
  // provider's 500 would.
  const scripted = globalThis.fetch;
  let failNow: () => void = () => {};
  const failed = new Promise<void>((r) => { failNow = r; });
  let calls = 0;
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    calls++;
    if (calls === 2) { await failed; return new Response('upstream is down', { status: 500 }); }
    return scripted(url as string, init);
  }) as typeof fetch;
  await ui.press('F');
  await ui.type('X question');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('X answer.'));
  await ui.type('/new');
  await ui.press('return');
  await settle(4);
  await ui.type('Y question');
  await ui.press('return');
  await ui.type('Y queued line');
  await ui.press('return');
  expect(ui.backend.lastFrame).toContain('Y queued line');

  failNow();
  await settleUntil(() => ui.backend.lastFrame.includes('upstream is down'));
  await ui.type('/resume 2');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('X answer.'));
  open();
  await settle(6);
  expect(fieldRow(ui.backend.lastFrame)).not.toContain('Y queued line');
  ui.app.unmount();
});

// ⇥'s target belongs to the line it was pressed on: a /resume between the press and the
// push does not carry it over, so the next ⇥ holds the new session's line instead of
// asking to release one that was never held.
test('a hold that lands after /resume does not apply to the new conversation', async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const model = new ScriptedModel();
  model.script([{ text: 'A answer.' }], [{ hold: true }], [{ text: 'B done.' }]);
  const ui = await bootApp(model, 120, 30, undefined, {}, { brainClient: gatedVerb('holdQueue', gate) });
  await ui.press('F');
  await ui.type('A question');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('A answer.'));
  await ui.type('/new');
  await ui.press('return');
  await settle(4);
  await ui.type('B question');
  await ui.press('return');
  await settle(6);
  await ui.type('B queued line');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('B queued line'));
  ui.backend.press({ name: 'tab' });
  await ui.type('/resume 2');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('A answer.'));
  await ui.type('/resume 2');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('B question'));
  ui.backend.press({ name: 'tab' });
  await settleUntil(() => /held to the turn's end/.test(ui.backend.lastFrame));
  expect(ui.backend.lastFrame).toContain("held to the turn's end");
  expect(ui.backend.lastFrame).not.toContain('releaseQueue:');
  open();
  model.release();
  await settle(10);
  ui.app.unmount();
});
