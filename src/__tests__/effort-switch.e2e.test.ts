// `/effort`: the thinking effort THIS session names over the model's own `effort`
// default (src/assistant/thinking.ts) — saved with the session, said in the chat as one
// note row, and sent as the one field the model's declared shape speaks. The vocabulary
// is the shape's own (`EFFORT_LEVELS`): a level the shape cannot say is refused, the
// line left as typed. `/effort` alone opens a panel over the conversation's place; a
// model that declares no shape carries no thinking field and gets one note instead. A
// `/model` switch drops the session's own level to the model's own — a level named on
// the old model's shape may be one the new one cannot say — and the frame's title names
// the level beside the model while one is named.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import { sessionFiles } from './helpers/session-files';
import { resetSessionConfig } from '../config/load';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; resetSessionConfig(); });

// A config in the providers shape: one provider whose catalogue holds a first model with
// the toggle shape — the one that speaks `chat_template_kwargs.enable_thinking` — and one
// catalogue model that declares no shape at all.
const AI = {
  toolLoading: 'all',
  contextWindow: 300_000,
  providers: {
    default: {
      default: true,
      wire: 'openai',
      baseUrl: 'http://scripted.model',
      tokenEnv: 'LLM_TOKEN',
      models: {
        'toggle-model': { role: 'default', reasoning: 'toggle', effort: 'high', contextWindow: 300_000 },
        'plain-model': { contextWindow: 128_000 },
      },
    },
  },
};

type UI = Awaited<ReturnType<typeof bootApp>>;
const press = async (ui: UI, key: { name: string; ctrl?: boolean }) => { ui.backend.press(key); await settle(); };
const settleUntil = async (ok: () => boolean, n = 2000) => settleUntilShared(ok, n);
const command = async (ui: UI, text: string) => { await ui.type(text); await ui.press('return'); await settle(); };
// A question: wait for the request it sends, so nothing below races the stream's end.
const ask = async (model: ScriptedModel, ui: UI, text: string) => {
  const before = model.requests.length;
  await ui.type(text);
  await ui.press('return');
  await settleUntil(() => model.requests.length > before);
  await settle();
};
// How many rows of the frame say this — a note is said once.
const said = (ui: UI, text: string) => ui.backend.lastFrame.split('\n').filter((l) => l.includes(text)).length;
const noteOnce = async (ui: UI, text: string) => {
  await settleUntil(() => said(ui, text) === 1);
  expect(said(ui, text)).toBe(1);
};
// The one session's file in a directory of the test's own, read as it stands: an
// explicit save (`conv.save()`) writes at once, so the read is the set path's own.
const stateFile = async (dir: string) => {
  await settleUntil(() => sessionFiles(dir).length > 0);
  const names = sessionFiles(dir);
  expect(names).toHaveLength(1);
  return { read: () => JSON.parse(fs.readFileSync(path.join(dir, names[0]!), 'utf8')) as Record<string, unknown> };
};
const boot = async (model: ScriptedModel, opts: { sessions?: string; ai?: Record<string, unknown> } = {}) => {
  // A fresh copy per boot: a shared object would leak one test's values into the next.
  const ai = opts.ai ?? { ...AI, providers: { default: { ...AI.providers.default, models: { ...AI.providers.default.models } } } };
  const ui = await bootApp(model, 110, 30, undefined, { ai, ...(opts.sessions ? { sessions: { dir: opts.sessions } } : {}) });
  await ui.press('F');
  return ui;
};
const panelRows = (ui: UI) => ui.backend.lastFrame.split('\n');
// A panel row as the frame draws it: the strip between the row's own `│` borders is
// `› <text>` under the cursor, `  <text>` beside it — the row's own line, never a word
// inside another line.
const rowLine = (ui: UI, text: string) =>
  panelRows(ui).find((l) => l.split('│').length >= 3 && l.slice(l.indexOf('│') + 1, l.lastIndexOf('│')).trim().replace(/^›\s*/, '').trim() === text);

test("`/effort off` then a message: the captured request body has `enable_thinking: false`; the chat carries a `effort: off` note row", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }]);
  const ui = await boot(model);
  await command(ui, '/effort off');
  await noteOnce(ui, 'effort: off');
  await ask(model, ui, 'do you think?');
  const req = model.requests.at(-1)!;
  expect(req.chat_template_kwargs).toEqual({ enable_thinking: false });
  expect('reasoning_effort' in req).toBe(false);
  ui.app.unmount();
});

test("`/effort sideways` leaves the input line as typed and shows the shape's levels (the `/auto` behaviour)", async () => {
  const model = new ScriptedModel();
  const ui = await boot(model);
  await command(ui, '/effort sideways');
  expect(ui.backend.lastFrame).toContain('/effort takes off, on or default');
  // A typo leaves the line as typed, as /auto, /notes and /mode do.
  expect(ui.backend.lastFrame).toContain('❯ /effort sideways');
  expect(said(ui, 'effort: ')).toBe(0);
  expect(model.requests).toHaveLength(0);
  ui.app.unmount();
});

test("bare `/effort` opens a panel whose rows are `off`, `on` — and on a model with no shape, no panel, one note instead", async () => {
  const model = new ScriptedModel();
  const ui = await boot(model);
  await command(ui, '/effort');
  await settleUntil(() => ui.backend.lastFrame.includes('Flow Assist · Effort'));
  const off = rowLine(ui, 'off');
  const on = rowLine(ui, 'on');
  expect(off).toBeDefined();
  expect(on).toBeDefined();
  const lines = panelRows(ui);
  expect(lines.indexOf(off!)).toBeLessThan(lines.indexOf(on!));
  await press(ui, { name: 'escape' });
  expect(ui.backend.lastFrame).not.toContain('Flow Assist · Effort');
  expect(model.requests).toHaveLength(0);
  ui.app.unmount();
  // A model that declares no shape carries no thinking field — nothing to pick: one
  // note instead of a panel. The conversation boots on plain-model: the first model's
  // mark is on it, as the flat `ai.model` key once named it.
  const plainFirst = { ...AI, providers: { default: { ...AI.providers.default, models: { 'toggle-model': { reasoning: 'toggle', effort: 'high', contextWindow: 300_000 }, 'plain-model': { role: 'default', contextWindow: 128_000 } } } } };
  const plain = await boot(new ScriptedModel(), { ai: plainFirst });
  await command(plain, '/effort');
  await settle();
  expect(plain.backend.lastFrame).not.toContain('Flow Assist · Effort');
  await noteOnce(plain, 'declares no thinking shape');
  plain.app.unmount();
});

// The reset is a CLEAR, not a pin: `default` leaves the session with no effort of its
// own, so the model's own `effort` default runs — and the session file keeps the field
// only while there is one to keep.
test("the session file keeps `effort`, and `default` clears it to the model's own", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-effort-e2e-'));
  const ui = await boot(model, { sessions: dir });
  await ask(model, ui, 'first');
  await command(ui, '/effort off');
  await noteOnce(ui, 'effort: off');
  expect((await stateFile(dir)).read().effort).toBe('off');
  await command(ui, '/effort default');
  await noteOnce(ui, 'effort: default');
  expect(Object.hasOwn((await stateFile(dir)).read(), 'effort')).toBe(false);
  await ask(model, ui, 'second');
  expect(model.requests.at(-1)!.chat_template_kwargs).toEqual({ enable_thinking: true });
  ui.app.unmount();
});

// The vocabulary guard goes through `EFFORT_LEVELS` of the CURRENT model's shape: a
// level the shape cannot say is refused whatever `thinkingOf` would make of it, and the
// shape's own levels are the ones named and sent.
test('an effort-shape model names low/medium/high, and a level of them goes out as reasoning_effort', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }]);
  // The conversation boots on effort-model: the first model's mark is on it, and the
  // toggle model keeps its shape beside it.
  const ai = { ...AI, providers: { default: { ...AI.providers.default, models: { 'effort-model': { role: 'default', reasoning: 'effort', effort: 'high', contextWindow: 300_000 }, 'toggle-model': { reasoning: 'toggle', effort: 'high', contextWindow: 300_000 }, 'plain-model': { contextWindow: 128_000 } } } } };
  const ui = await boot(model, { ai });
  await command(ui, '/effort sideways');
  expect(ui.backend.lastFrame).toContain('/effort takes low, medium, high or default');
  expect(ui.backend.lastFrame).toContain('❯ /effort sideways');
  await press(ui, { name: 'escape' }); // the field is cleared, so the next command is its own
  await command(ui, '/effort low');
  await noteOnce(ui, 'effort: low');
  await ask(model, ui, 'do you think?');
  const req = model.requests.at(-1)!;
  expect(req.reasoning_effort).toBe('low');
  expect('chat_template_kwargs' in req).toBe(false);
  ui.app.unmount();
});

// The frame's title names the level beside the model the conversation runs — the word
// `thinkingOf` resolves (`on` here: the model's own `high` maps to on for the toggle
// shape) — while the model declares a shape. A shapeless model names none: the name
// alone, with no `·` in it at all.
test("the title names the level beside the model, and a shapeless model names none", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }]);
  const ui = await boot(model);
  expect(ui.backend.lastFrame).toContain('ƒ Flow Assist (toggle-model · on)');
  await command(ui, '/effort off');
  await noteOnce(ui, 'effort: off');
  expect(ui.backend.lastFrame).toContain('ƒ Flow Assist (toggle-model · off)');
  await command(ui, '/effort default');
  await noteOnce(ui, 'effort: default');
  expect(ui.backend.lastFrame).toContain('ƒ Flow Assist (toggle-model · on)');
  ui.app.unmount();
  const plainFirst = { ...AI, providers: { default: { ...AI.providers.default, models: { 'toggle-model': { reasoning: 'toggle', effort: 'high', contextWindow: 300_000 }, 'plain-model': { role: 'default', contextWindow: 128_000 } } } } };
  const plain = await boot(new ScriptedModel(), { ai: plainFirst });
  const titled = plain.backend.lastFrame.split('\n').filter((l) => l.includes('ƒ Flow Assist'));
  expect(titled).toHaveLength(1);
  expect(titled[0]).toContain('ƒ Flow Assist (plain-model)');
  expect(titled[0]).not.toContain('·');
  plain.app.unmount();
});

// A `/model` switch drops the session's own level to the model's own: a level kept
// across shapes would reach the wire as a word the new shape cannot say (`off` as
// `reasoning_effort`, a provider-400). The switch says nothing about the level — no
// `effort:` row — and the request carries the new model's own default.
test("a /model switch drops the session's own effort to the new model's own", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-effort-e2e-'));
  // The session boots on the first model (toggle-model) and names effort-model — a
  // catalogue id of the same provider — by hand.
  const ai = { ...AI, providers: { default: { ...AI.providers.default, models: { ...AI.providers.default.models, 'effort-model': { reasoning: 'effort', effort: 'high', contextWindow: 300_000 } } } } };
  const ui = await boot(model, { sessions: dir, ai });
  await ask(model, ui, 'first'); // a session is saved once somebody has spoken
  await command(ui, '/effort off');
  await noteOnce(ui, 'effort: off');
  expect((await stateFile(dir)).read().effort).toBe('off');
  await command(ui, '/model effort-model');
  // The model note lives in the head strip's details, not the transcript.
  ui.backend.press({ name: 'g', ctrl: true }); await settle();
  await settleUntil(() => said(ui, '· model  effort-model') === 1);
  expect(said(ui, '· model  effort-model')).toBe(1);
  expect(said(ui, 'effort: ')).toBe(1); // the one note from before — the switch adds none
  expect(Object.hasOwn((await stateFile(dir)).read(), 'effort')).toBe(false);
  expect(ui.backend.lastFrame).toContain('ƒ Flow Assist (effort-model · high)');
  await ask(model, ui, 'second');
  const req = model.requests.at(-1)!;
  expect(req.reasoning_effort).toBe('high'); // the new model's own, never the stale 'off'
  expect('chat_template_kwargs' in req).toBe(false);
  ui.app.unmount();
});

// The headline promise — the effort lives with the session — is the ROUND TRIP: the
// saver writes the level, and the reader (`applySession`) feeds it back to the wire when
// the session is reopened. The second half pins the reader for a file an older host
// wrote: no `effort` key at all loads, and a level named nowhere — no session key and no
// model default — sends no thinking field.
test('an effort saved with the session feeds the wire when the session is reopened', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-effort-e2e-'));
  const model = new ScriptedModel();
  model.script([{ text: 'first' }], [{ text: 'second' }]);
  const ui = await boot(model, { sessions: dir });
  await ask(model, ui, 'first');
  await command(ui, '/effort off');
  await noteOnce(ui, 'effort: off');
  expect((await stateFile(dir)).read().effort).toBe('off');
  await command(ui, '/clear');
  await command(ui, '/resume 1');
  await settle(10);
  await ask(model, ui, 'second');
  const req = model.requests.at(-1)!;
  expect(req.chat_template_kwargs).toEqual({ enable_thinking: false });
  expect('reasoning_effort' in req).toBe(false);
  ui.app.unmount();
});

test("an old session file without the `effort` key loads and sends no thinking field", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-effort-e2e-'));
  const model = new ScriptedModel();
  model.script([{ text: 'first' }], [{ text: 'second' }]);
  // A toggle model that names NO level of its own: the session's key is the only one
  // that could ever name one. It is the catalogue's only model, and the first model.
  const ai = { ...AI, providers: { default: { ...AI.providers.default, models: { 'toggle-model': { role: 'default', reasoning: 'toggle', contextWindow: 300_000 } } } } };
  const ui = await boot(model, { sessions: dir, ai });
  await ask(model, ui, 'first');
  await command(ui, '/effort off');
  await noteOnce(ui, 'effort: off');
  expect((await stateFile(dir)).read().effort).toBe('off');
  await command(ui, '/clear'); // the conversation retires — nothing re-saves the file
  await settle(10);
  // The file as an older host left it: the feature's key is not in it at all.
  const names = sessionFiles(dir);
  expect(names).toHaveLength(1); // no fork of the save above — the file is what it is
  const file = path.join(dir, names[0]!);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  delete saved.effort;
  fs.writeFileSync(file, JSON.stringify(saved));
  await command(ui, '/resume 1');
  await settle(10);
  await ask(model, ui, 'second');
  const req = model.requests.at(-1)!;
  expect('chat_template_kwargs' in req).toBe(false);
  expect('reasoning_effort' in req).toBe(false);
  ui.app.unmount();
});
