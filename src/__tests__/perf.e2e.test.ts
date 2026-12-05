// `:perf` and the frame meter in the running app: each key is counted once, whichever
// pass of the host's key path handles it, the frames are tagged by the input that led
// to them, and the report lands in the log.
import { afterEach, expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle, settleUntil } from './helpers/scripted';
import { createFrameMeter } from '../runtime/frame-stats';
import { Conversation } from '../assistant/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const lastRow = (ui: { backend: { lastFrame: string } }) => ui.backend.lastFrame.split('\n').filter((r) => r.trim()).at(-1) ?? '';

test('typing on the `:` line is typing frames, one input each, timed from the key', async () => {
  const meter = createFrameMeter();
  const ui = await bootApp(new ScriptedModel(), 100, 24, undefined, {}, { frameMeter: meter });
  // `:` types a character too; Esc is another key.
  await ui.press(':');
  await ui.press('escape');
  expect(meter.frames('other').at(-1)).toMatchObject({ kind: 'other', inputs: 1 });
  await ui.press(':');
  // One key at a time: each is its own frame. The `:` line hears a key in the host's
  // second pass — the meter still counts it once.
  for (const ch of 'pe') await ui.type(ch);
  const typed = meter.frames('typing');
  expect(typed).toHaveLength(4);
  for (const f of typed) {
    expect(f.inputs).toBe(1);
    expect(f.commits).toBeGreaterThanOrEqual(1);
    expect(f.latencyMs).toBeGreaterThanOrEqual(f.workMs);
  }
  // Keys in one read share the frame after them.
  await ui.type('rf');
  expect(meter.frames('typing').at(-1)).toMatchObject({ inputs: 2 });
  ui.app.unmount();
});

test(':perf writes the report to the log and says its gist', async () => {
  const ui = await bootApp(new ScriptedModel(), 120, 30);
  await ui.press(':');
  await ui.type('perf');
  await ui.press('return');
  expect(lastRow(ui)).toContain('perf: ');
  expect(lastRow(ui)).toContain('typing p95');
  expect(lastRow(ui)).toContain('the report is in the log');
  await ui.press('L');
  const frame = ui.backend.lastFrame;
  expect(frame).toContain('[perf] the last 200 frames of each kind');
  expect(frame).toContain('[perf] typing: ');
  expect(frame).toContain('[perf] wheel: no frames');
  ui.app.unmount();
});

// The chat's list keeps its rows, its renderer and its callbacks the same objects while
// the conversation does not change, so a key typed into the field below it re-renders
// none of the rows in view: a keystroke costs the same with one row on the screen as
// with a screenful.
test('typing in the chat field draws no conversation row again', async () => {
  const meter = createFrameMeter();
  const model = new ScriptedModel();
  const ui = await bootApp(model, 100, 30, undefined, {}, { frameMeter: meter });
  await ui.press('F');
  const keystroke = async () => {
    await ui.type('x');
    const f = meter.frames('typing').at(-1)!;
    await ui.press('backspace');
    return f;
  };
  model.script([{ text: 'short' }]);
  await ui.type('first');
  await ui.press('return');
  await settle(20);
  const few = await keystroke();
  for (let t = 0; t < 3; t++) {
    model.script([{ text: Array.from({ length: 30 }, (_x, i) => `- line ${i} of answer ${t}`).join('\n') }]);
    await ui.type(`question ${t}`);
    await ui.press('return');
    await settle(20);
  }
  expect(ui.backend.lastFrame).toContain('line 14 of answer 2');
  const many = await keystroke();
  expect(many.commits).toBe(1);
  expect(many.applied).toBeLessThanOrEqual(1);
  expect(many.skipped).toBe(few.skipped);
  ui.app.unmount();
});

// Away from the end the `↓` control sits over the list, and the pin with it; both reach
// the list as one memoized child, so a keystroke still leaves every row in view alone.
test('typing with the conversation scrolled away from its end draws no conversation row again', async () => {
  const meter = createFrameMeter();
  const model = new ScriptedModel();
  const ui = await bootApp(model, 100, 30, undefined, {}, { frameMeter: meter });
  await ui.press('F');
  const keystroke = async () => {
    await ui.type('x');
    const f = meter.frames('typing').at(-1)!;
    await ui.press('backspace');
    return f;
  };
  model.script([{ text: 'short' }]);
  await ui.type('first');
  await ui.press('return');
  await settle(20);
  const few = await keystroke();
  for (let t = 0; t < 3; t++) {
    model.script([{ text: Array.from({ length: 30 }, (_x, i) => `- line ${i} of answer ${t}`).join('\n') }]);
    await ui.type(`question ${t}`);
    await ui.press('return');
    await settle(20);
  }
  for (let i = 0; i < 6; i++) ui.backend.wheel('up', 20, 8);
  await settle(6);
  expect(ui.backend.lastFrame).toMatch(/↓ +│/);
  const away = await keystroke();
  expect(ui.backend.lastFrame).toMatch(/↓ +│/);
  expect(away.commits).toBe(1);
  expect(away.applied).toBeLessThanOrEqual(1);
  expect(away.skipped).toBe(few.skipped);
  ui.app.unmount();
});

// While a turn runs the chat redraws on every tick of its spinner, and the clock it
// draws by moves on every render. Only the live marks read it (`ChatClock`), so a
// keystroke during a turn still leaves the rows in view alone: it touches what an idle
// keystroke touches, plus the turn's own status line under the list — a few boxes,
// where the screenful of rows above would be hundreds.
test('typing while a turn runs draws no conversation row again either', async () => {
  const meter = createFrameMeter();
  const model = new ScriptedModel();
  const ui = await bootApp(model, 100, 30, undefined, {}, { frameMeter: meter });
  await ui.press('F');
  for (let t = 0; t < 2; t++) {
    model.script([{ text: Array.from({ length: 30 }, (_x, i) => `- line ${i} of answer ${t}`).join('\n') }]);
    await ui.type(`question ${t}`);
    await ui.press('return');
    await settle(20);
  }
  await ui.type('x');
  const idle = meter.frames('typing').at(-1)!;
  await ui.press('backspace');
  model.script([{ text: 'working on it' }, { hold: true }, { text: ' done' }]);
  await ui.type('q');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('working on it'));
  expect(ui.backend.lastFrame).toContain('working on it');
  expect(ui.backend.lastFrame).toContain('line 29 of answer 1');
  await ui.type('y');
  const busy = meter.frames('typing').at(-1)!;
  expect(busy.commits).toBe(1);
  expect(busy.applied).toBeLessThanOrEqual(idle.applied + 2);
  expect(busy.skipped).toBeLessThanOrEqual(idle.skipped + 8);
  // The round's own mark still turns: the clock reaches it.
  const mark = () => ui.backend.lastFrame.split('\n').find((r) => r.includes('working on it'))!.trim().slice(2, 3);
  const seen = new Set<string>();
  for (let i = 0; i < 8; i++) { seen.add(mark()); await new Promise((r) => setTimeout(r, 70)); }
  expect(seen.size).toBeGreaterThan(1);
  model.release();
  await settle(20);
  ui.app.unmount();
});

// The `ctx N%` badge measures the whole request the next turn would make — the system
// prompt, its tools and the history — and is KEPT across draws: a keystroke in the field
// moves none of it, so a draw of the chat builds it again when the conversation moves,
// never on every key. (Before the cache a keystroke rebuilt it, and typing cost the
// size of the conversation: the longer the chat, the slower typing.)
test('typing in the chat field rebuilds nothing of the context reading', async () => {
  const model = new ScriptedModel();
  const original = Conversation.prototype.contextReading;
  let calls = 0;
  Conversation.prototype.contextReading = function (this: Conversation, ...args: Parameters<typeof original>) {
    calls += 1;
    return original.apply(this, args);
  };
  try {
    const ui = await bootApp(model, 100, 30, undefined, {}, { chatMode: 'panel' });
    await ui.press('F');
    model.script([{ text: 'short' }]);
    await ui.type('first');
    await ui.press('return');
    await settle(20);
    const drawn = calls;
    await ui.type('x');
    await settle(2);
    expect(calls).toBe(drawn);
    await ui.press('backspace');
    // An answer arriving moves the conversation, and the reading is built again.
    model.script([{ text: 'short too' }]);
    await ui.type('again');
    await ui.press('return');
    await settle(20);
    expect(calls).toBeGreaterThan(drawn);
    ui.app.unmount();
  } finally {
    Conversation.prototype.contextReading = original;
  }
});
