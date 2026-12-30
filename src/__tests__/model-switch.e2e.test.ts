// `/model <name>`: the model THIS conversation runs, chosen from what the config knows —
// the reset, the roles and the catalogue's ids — never written back to the config. It is
// fixed for a turn in flight (the model reaches a request once per turn), saved with the
// session, and said in the chat as one note row. `/model` alone opens a panel over the
// conversation's place, with the row the session runs marked; on a model that declares a
// thinking shape the picker asks for the effort after the model pick, while a name typed
// in one line takes the model's own silently. The frame's title names the model after
// the chat's own name.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import { sessionFiles } from './helpers/session-files';
import { resetSessionConfig } from '../config/load';

import { nativeFetch } from './helpers/test-setup.ts';
import { hostColour } from './helpers/palette';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; resetSessionConfig(); });

// A config the chooser has something to name: a provider with a catalogue whose entries
// carry the role marks — the first model, a `fast` holder, a `deep` holder and the ids
// no role names. The catalogue's key order is the panel's row order, so the roles come
// first in it. `think-model` declares a thinking shape, so the picker has a second step
// for it.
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
        'small-model': { role: 'fast', contextWindow: 256_000 },
        'big-model': { role: 'deep', contextWindow: 512_000 },
        'default-model': { role: 'default', contextWindow: 262_000 },
        'other-model': { contextWindow: 128_000 },
        'think-model': { reasoning: 'effort', effort: 'medium', contextWindow: 200_000 },
      },
    },
  },
};

type UI = Awaited<ReturnType<typeof bootApp>>;
const CTRL_RIGHT_BRACKET = { name: ']', ctrl: true };
const press = async (ui: UI, key: { name: string; ctrl?: boolean }) => { ui.backend.press(key); await settle(); };
// How many rows of the frame say this — a note is said once.
const said = (ui: UI, text: string) => ui.backend.lastFrame.split('\n').filter((l) => l.includes(text)).length;
// Wait for a state the app reaches, rather than for a number of ticks: a loaded machine
// makes a ticking wait a flake. `settle(1)` is a few milliseconds of work, so the bound
// is deliberately generous.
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
// A note is one row: wait for the render that draws it, and hold it to exactly one.
// The model note lives in the head strip's details (opened with `i`), not the transcript.
const noteOnce = async (ui: UI, text: string) => {
  if (text.startsWith('model: ')) {
    const detail = `· model  ${text.slice('model: '.length)}`;
    if (!ui.backend.lastFrame.includes('· on screen')) ui.backend.press({ name: 'g', ctrl: true }); await settle();
    await settleUntil(() => said(ui, detail) === 1);
    expect(said(ui, detail)).toBe(1);
    return;
  }
  await settleUntil(() => said(ui, text) === 1);
  expect(said(ui, text)).toBe(1);
};
// The one session's file in a directory of the test's own. The first save is debounced
// (the 250 ms of src/assistant/conversation-session.ts's `persist`), so the count waits
// for the disk to carry the file before it says how many there are.
const stateFile = async (dir: string) => {
  await settleUntil(() => sessionFiles(dir).length > 0);
  const names = sessionFiles(dir);
  expect(names).toHaveLength(1);
  const file = path.join(dir, names[0]!);
  return { file, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> };
};
const boot = async (model: ScriptedModel, sessions?: string) => {
  // A fresh copy per boot: a `:config set` of this test's own must not leak one test's
  // config into the next through the shared fixture object.
  const ai = { ...AI, providers: { default: { ...AI.providers.default, models: { ...AI.providers.default.models } } } };
  const ui = await bootApp(model, 110, 30, undefined, { ai, ...(sessions ? { sessions: { dir: sessions } } : {}) });
  await ui.press('F');
  return ui;
};
// The panel the bare command opens, waited for rather than counted in ticks.
const openModelPanel = async (ui: UI) => {
  await command(ui, '/model');
  await settleUntil(() => ui.backend.lastFrame.includes('Flow Assist · Model'));
};
const panelRows = (ui: UI) => ui.backend.lastFrame.split('\n');
const rowAt = (ui: UI, text: string) => panelRows(ui).findIndex((l) => l.includes(text));
// The colour of a row's detail — the window — where the panel draws its `tone`: `ok`
// marks the choice the session runs.
const detailFg = (ui: UI, row: string, detail: string) => {
  const y = rowAt(ui, row);
  return (ui.backend.lastBuffer!.get(panelRows(ui)[y]!.indexOf(detail), y).style as { fg?: string }).fg;
};
// The panel's rows as the frame draws them, one per row: the text and its detail split
// on the column's gap. Each list row carries a two-cell mark (`› ` under the cursor)
// just inside its `│` border; the hint below the list does not, and is not a row. The
// rows are read between the panel window's own borders.
const panelPairs = (ui: UI): Array<[string, string | null]> => {
  const lines = panelRows(ui);
  const top = lines.findIndex((l) => l.includes('╭'));
  const end = lines.findIndex((l, i) => i > top && l.includes('╰'));
  return lines
    .slice(top + 1, end < 0 ? undefined : end)
    .map((l) => (l.split('│').length >= 3 ? l.slice(l.indexOf('│') + 1, l.lastIndexOf('│')) : ''))
    .filter((inner) => (inner.slice(1).startsWith('› ') || inner.slice(1).startsWith('  ')) && inner.slice(3).trim() !== '')
    .map((inner) => {
      const parts = inner.slice(3).trim().split(/\s{2,}/);
      return [parts[0]!, parts.length > 1 ? parts.slice(1).join('  ') : null] as [string, string | null];
    });
};

test('/model deep names a role, says it once, and the next request carries its model', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  const ui = await boot(model);
  await command(ui, '/model deep');
  // The note names the row the word landed on — the role word names no row, rows are
  // catalogue ids — the same label the panel draws for that row.
  await noteOnce(ui, 'model: big-model · deep');
  expect(ui.backend.lastFrame).not.toContain('small-model');
  await ask(model, ui, 'which model is this?');
  expect(model.requests.at(-1)?.model).toBe('big-model');
  ui.app.unmount();
});

// `/models` is `/model` under the other comparator hosts' spelling (Claude Code says
// `/model`, OpenCode `/models`): one command, two spellings — a person's fingers
// remember both. Both run the same parser: the same set path and the same panel.
test('/models rides with /model: the same set path and the same panel', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }]);
  const ui = await boot(model);
  await command(ui, '/models deep');
  await noteOnce(ui, 'model: big-model · deep');
  // The bare `/models` opens the panel the bare `/model` does.
  await command(ui, '/models');
  await settleUntil(() => ui.backend.lastFrame.includes('Flow Assist · Model'));
  ui.app.unmount();
});

// The id a role maps to is an id the person may name: `modelChoice` takes any id of the
// catalogue, and the note names it as the catalogue does.
test('an id a role maps to is a name too, and the session file keeps it', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-model-e2e-'));
  const ui = await boot(model, dir);
  await ask(model, ui, 'first');
  expect(model.requests.at(-1)?.model).toBe('default-model');
  await command(ui, '/model big-model'); // a role's target, not a row's name
  await noteOnce(ui, 'model: big-model');
  const state = await stateFile(dir);
  expect(state.read().model).toBe('big-model');
  await ask(model, ui, 'second');
  expect(model.requests.at(-1)?.model).toBe('big-model');
  ui.app.unmount();
});

test('a catalogue id no role maps to is a name of its own, and the session file keeps it', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-model-e2e-'));
  const ui = await boot(model, dir);
  await ask(model, ui, 'first');
  expect(model.requests.at(-1)?.model).toBe('default-model');
  await command(ui, '/model other-model');
  await noteOnce(ui, 'model: other-model');
  const state = await stateFile(dir);
  expect(state.read().model).toBe('other-model');
  await ask(model, ui, 'second');
  expect(model.requests.at(-1)?.model).toBe('other-model');
  ui.app.unmount();
});

// `/model` alone opens the panel the config fills: the reset first, then the scope
// catalogue in its key order — the role holders among them, each with its window — and
// the row the session runs marked. It sends nothing and changes nothing.
test('/model opens the panel: default, the roles and the ids, each with its window', async () => {
  const model = new ScriptedModel();
  const ui = await boot(model);
  await openModelPanel(ui);
  const at = (t: string) => rowAt(ui, t);
  expect(at('default (default-model · default)')).toBeGreaterThan(-1);
  expect(at('default (default-model · default)')).toBeLessThan(at('small-model · fast'));
  expect(at('small-model · fast')).toBeLessThan(at('big-model · deep'));
  expect(at('big-model · deep')).toBeLessThan(at('other-model')); // an id no role names
  // The panel groups by provider: the marked-default one's header sits between the
  // reset and its first model, a row of its own.
  expect(panelRows(ui)[at('default (default-model · default)') + 1]).toContain('default · default');
  expect(panelRows(ui)[at('default (default-model · default)')]).toContain('262k');
  expect(panelRows(ui)[at('small-model · fast')]).toContain('256k');
  expect(panelRows(ui)[at('big-model · deep')]).toContain('512k');
  expect(panelRows(ui)[at('other-model')]).toContain('128k');
  // The mark: the session names no model of its own, so the reset's row is the choice it
  // is on — its window in the panel's `ok` tone, the others dim.
  expect(detailFg(ui, 'default (default-model · default)', '262k')).toBe(hostColour('dark', 'chat', 'ok'));
  expect(detailFg(ui, 'other-model', '128k')).not.toBe('green');
  await ui.press('escape');
  await settle();
  expect(ui.backend.lastFrame).not.toContain('Flow Assist · Model');
  expect(model.requests).toHaveLength(0);
  ui.app.unmount();
});

// `return` takes the row under the cursor through the set path `/model <name>` takes: the
// same field, the same save, the same note — one local function, no second copy.
test('return on a row sets it as /model <name> does, and closes the panel', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-model-e2e-'));
  const ui = await boot(model, dir);
  await ask(model, ui, 'first');
  await openModelPanel(ui);
  await press(ui, { name: 'down' }); // the group header — a row no key runs on
  await press(ui, { name: 'down' }); // small-model · fast
  await press(ui, { name: 'down' }); // big-model · deep
  await ui.press('return');
  // The panel's return takes the row's own name — the catalogue id — and the note names
  // the row the choice landed on, label and role mark and all.
  await noteOnce(ui, 'model: big-model · deep');
  expect(ui.backend.lastFrame).not.toContain('Flow Assist · Model');
  expect((await stateFile(dir)).read().model).toBe('big-model');
  await ask(model, ui, 'second');
  expect(model.requests.at(-1)?.model).toBe('big-model');
  ui.app.unmount();
});

// Esc closes the panel and changes nothing: no note, no save, no request.
test('esc closes the panel, and nothing of the session moves', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-model-e2e-'));
  const ui = await boot(model, dir);
  await ask(model, ui, 'first');
  await openModelPanel(ui);
  await press(ui, { name: 'down' });
  await ui.press('escape');
  await settle();
  expect(ui.backend.lastFrame).not.toContain('Flow Assist · Model');
  expect(said(ui, 'model: ')).toBe(0);
  expect(Object.hasOwn((await stateFile(dir)).read(), 'model')).toBe(false);
  expect(model.requests).toHaveLength(1);
  await ask(model, ui, 'second');
  expect(model.requests.at(-1)?.model).toBe('default-model');
  ui.app.unmount();
});

// A name a role maps to marks the ROLE's row: the mark is the choice the session names,
// not what it resolves to.
test('a mapped id marks the role\'s row in the panel', async () => {
  const model = new ScriptedModel();
  const ui = await boot(model);
  await command(ui, '/model big-model');
  await noteOnce(ui, 'model: big-model');
  await openModelPanel(ui);
  expect(detailFg(ui, 'big-model · deep', '512k')).toBe(hostColour('dark', 'chat', 'ok'));
  expect(detailFg(ui, 'default (default-model · default)', '262k')).not.toBe('green');
  await ui.press('escape');
  await settle();
  ui.app.unmount();
});

// The frame names the model after the chat's own name, whatever the session runs.
test('the frame\'s title names the model the conversation runs, cut to one row', async () => {
  const model = new ScriptedModel();
  const ui = await boot(model);
  expect(ui.backend.lastFrame).toContain('ƒ Flow Assist (default-model)');
  await command(ui, '/model deep');
  await noteOnce(ui, 'model: big-model · deep');
  expect(ui.backend.lastFrame).toContain('ƒ Flow Assist (big-model)');
  ui.app.unmount();
  // A name too long for the frame is cut on the border, never wrapped onto a row of its own.
  const long = 'model-with-a-name-far-too-long-to-fit-any-frame-this-host-ever-draws-for-a-person-to-read';
  const ai = { ...AI, providers: { default: { ...AI.providers.default, models: { ...AI.providers.default.models, [long]: { contextWindow: 1000 } } } } };
  const narrow = await bootApp(new ScriptedModel(), 100, 30, undefined, { ai });
  await narrow.press('F');
  await command(narrow, `/model ${long}`);
  await settleUntil(() => narrow.backend.lastFrame.includes('ƒ Flow Assist (model-with'));
  const titled = narrow.backend.lastFrame.split('\n').filter((l) => l.includes('Flow Assist'));
  expect(titled).toHaveLength(1);
  expect(titled[0]).toContain('…');
  // The name is cut on the border and never wrapped onto a row of its own: what carries
  // it in full is the chat's `· model:` note beneath the title, not the title's row.
  expect(titled[0]).not.toContain(long);
  narrow.app.unmount();
});

// The reset is a CLEAR, not a pin: `default` leaves the session with no model of its own,
// so the conversation runs what the config resolves — the first model.
test('/model default clears the session\'s own model, and the next request follows the config\'s first model', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }], [{ text: 'two' }], [{ text: 'three' }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-model-e2e-'));
  const ui = await boot(model, dir);
  await ask(model, ui, 'first');
  await command(ui, '/model deep');
  expect(model.requests).toHaveLength(1); // a switch sends nothing
  await command(ui, '/model default');
  await noteOnce(ui, 'model: default (default-model · default)');
  const state = await stateFile(dir);
  expect(Object.hasOwn(state.read(), 'model')).toBe(false);
  await ask(model, ui, 'second');
  expect(model.requests.at(-1)?.model).toBe('default-model');
  // Nothing is pinned, and the config's first model sits on the restart-gated node: a
  // providers set says so, and the request this session sends next still carries the
  // first model this start resolved.
  await press(ui, CTRL_RIGHT_BRACKET);
  await ui.press(':');
  await ui.type('config set --session ai.providers.default.models.other-model.contextWindow 4096');
  await ui.press('return');
  await settle();
  expect(ui.backend.lastFrame).toContain('takes effect on restart');
  await ui.press('F');
  await ask(model, ui, 'third');
  expect(model.requests.at(-1)?.model).toBe('default-model');
  ui.app.unmount();
});

test('an unknown name is refused with the list, the line stays, and nothing changes', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-model-e2e-'));
  const ui = await boot(model, dir);
  await ask(model, ui, 'first');
  await command(ui, '/model nope');
  expect(ui.backend.lastFrame).toContain('no model or role "nope" here (/model lists them)');
  // A typo leaves the line as typed, as /auto, /notes and /mode do.
  expect(ui.backend.lastFrame).toContain('❯ /model nope');
  expect(said(ui, 'model: ')).toBe(0);
  expect(Object.hasOwn((await stateFile(dir)).read(), 'model')).toBe(false);
  await ui.press('escape'); // the field is cleared, so the next question is its own
  await settle();
  await ask(model, ui, 'second');
  expect(model.requests.at(-1)?.model).toBe('default-model');
  ui.app.unmount();
});

// The model reaches a request once per turn: a switch made while an answer streams lands
// on the next turn, never on the request already sent.
test('a switch while an answer streams leaves the running turn on its model, the next turn on the new one', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Started' }, { hold: true }, { text: ' and finished.' }], [{ text: 'Second.' }]);
  const ui = await boot(model);
  await ui.type('go');
  await ui.press('return');
  await settleUntil(() => model.held && ui.backend.lastFrame.includes('Started'));
  expect(model.requests).toHaveLength(1);
  await command(ui, '/model deep');
  await noteOnce(ui, 'model: big-model · deep');
  expect(model.requests[0]?.model).toBe('default-model');
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('Started and finished.'));
  await ask(model, ui, 'again');
  expect(model.requests.at(-1)?.model).toBe('big-model');
  ui.app.unmount();
});

// The picker asks the second question on a shape model: after the model pick opens THE
// LEVEL PANEL — the shape's own levels plus the reset — with the row the session runs
// marked (the pick just reset the level to the model's own, so the default is it). Each
// pick goes through `/effort`'s one set path, and the title carries the level the
// session ends on.
test('the model picker follows the model pick with the effort panel, and both notes land', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'one' }]);
  const ui = await boot(model);
  await openModelPanel(ui);
  await press(ui, { name: 'down' }); // the group header
  await press(ui, { name: 'down' }); // small-model · fast
  await press(ui, { name: 'down' }); // big-model · deep
  await press(ui, { name: 'down' }); // default-model (the first model)
  await press(ui, { name: 'down' }); // other-model
  await press(ui, { name: 'down' }); // think-model
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Flow Assist · Effort'));
  // The rows, pinned one by one — a row the panel adds is a failure here.
  expect(panelPairs(ui)).toEqual([
    ['default (the model\'s own)', 'reasoning_effort: medium'],
    ['low', 'reasoning_effort: low'],
    ['medium', 'reasoning_effort: medium'],
    ['high', 'reasoning_effort: high'],
  ]);
  // The mark is the choice the session runs — `default`, as the model pick reset it.
  expect(detailFg(ui, 'default (the model\'s own)', 'reasoning_effort: medium')).toBe(hostColour('dark', 'chat', 'ok'));
  expect(detailFg(ui, 'low', 'reasoning_effort: low')).not.toBe(hostColour('dark', 'chat', 'ok'));
  await press(ui, { name: 'down' }); // low
  await ui.press('return');
  await noteOnce(ui, 'model: think-model');
  await noteOnce(ui, 'effort: low');
  expect(said(ui, '· model  think-model')).toBe(1);
  expect(said(ui, 'effort: low')).toBe(1);
  expect(ui.backend.lastFrame).not.toContain('Flow Assist · Effort');
  expect(ui.backend.lastFrame).toContain('ƒ Flow Assist (think-model · low)');
  expect(model.requests).toHaveLength(0); // a pick sends nothing
  ui.app.unmount();
});

// `/model <name>` in one line skips the picker and takes the model's own effort
// silently — one note, no `effort:` row — and the title still names what is sent.
test('/model <name> typed takes the effort default silently, one note', async () => {
  const model = new ScriptedModel();
  const ui = await boot(model);
  await command(ui, '/model think-model');
  await noteOnce(ui, 'model: think-model');
  expect(said(ui, 'effort: ')).toBe(0);
  expect(ui.backend.lastFrame).not.toContain('Flow Assist · Effort');
  expect(ui.backend.lastFrame).toContain('ƒ Flow Assist (think-model · medium)');
  expect(model.requests).toHaveLength(0);
  ui.app.unmount();
});

// The second step follows the model's declared SHAPE, not a default level: a shape
// model that names no level is exactly when the question matters. The reset's row says
// what picking it sends — no level is named anywhere, so no thinking field — and is the
// one marked (the model pick reset the session to the model's own).
test('a shape model with no default level is asked for its effort too', async () => {
  const model = new ScriptedModel();
  const ai = { ...AI, providers: { default: { ...AI.providers.default, models: { ...AI.providers.default.models, 'shape-model': { reasoning: 'toggle', contextWindow: 150_000 } } } } };
  const ui = await bootApp(model, 110, 30, undefined, { ai });
  await ui.press('F');
  await settle();
  await command(ui, '/model');
  await settleUntil(() => ui.backend.lastFrame.includes('Flow Assist · Model'));
  for (let i = 0; i < 7; i++) await press(ui, { name: 'down' }); // past the group header, …down to shape-model
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Flow Assist · Effort'));
  expect(panelPairs(ui)).toEqual([
    ['default (the model\'s own)', 'no thinking field'],
    ['off', 'enable_thinking: false'],
    ['on', 'enable_thinking: true'],
  ]);
  expect(detailFg(ui, 'default (the model\'s own)', 'no thinking field')).toBe(hostColour('dark', 'chat', 'ok'));
  await ui.press('return'); // the reset row — the model's own
  await noteOnce(ui, 'effort: default');
  ui.backend.press({ name: 'g', ctrl: true }); await settle();
  await settleUntil(() => said(ui, '· model  shape-model') === 1);
  expect(said(ui, '· model  shape-model')).toBe(1);
  // No level is named anywhere, so the mark names the model alone — no `·`.
  const title = ui.backend.lastFrame.split('\n').find((l) => l.includes('ƒ Flow Assist'));
  expect(title).toContain('ƒ Flow Assist (shape-model)');
  expect(title).not.toContain('·');
  ui.app.unmount();
});
