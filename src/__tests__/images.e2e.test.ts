// Showing the model an image: attach it (a dropped path, /image, Ctrl+V, an empty
// paste), see its token in the field, send it as content parts — and keep it across a
// restart as a path and a hash, never as its bytes.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import { png } from './helpers/image-fixtures';
import type { ClipboardImage } from '../assistant/images';
import type { BrainClient } from '../server/protocol';
import { sessionFiles } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const settleUntil = async (ok: () => boolean, n = 100) => settleUntilShared(ok, n);
type Msg = { role: string; content: unknown };
const userMessages = (model: ScriptedModel, i: number) => (model.requests[i]!.messages as Msg[]).filter((m) => m.role === 'user');
const b64 = (file: string) => fs.readFileSync(file).toString('base64');
const imageUrls = (content: unknown) => (Array.isArray(content) ? content.filter((p) => p.type === 'image_url').map((p) => p.image_url.url as string) : []);
const textOf = (content: unknown) => (Array.isArray(content) ? content.find((p) => p.type === 'text')?.text : content);

function fixtures() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-img-e2e-')));
  const one = path.join(dir, 'shot.png');
  const two = path.join(dir, 'My Shots', 'second shot.png');
  fs.mkdirSync(path.dirname(two));
  fs.writeFileSync(one, png(1000, 750));
  fs.writeFileSync(two, png(200, 100, 2));
  return { dir, one, two };
}

async function boot(model: ScriptedModel, extra: Record<string, unknown> = {}, opts: { clipboardImage?: () => ClipboardImage; brainClient?: (local: BrainClient) => BrainClient } = {}, cols = 110) {
  const ui = await bootApp(model, cols, 34, undefined, extra, opts);
  await ui.press('F');
  return ui;
}

// A stand-in for an older brain on the wire: the draw carries the token numbers
// (`images`) and no `imageBriefs` — the screen's reader falls back to no briefs
// (`?? []`), the backwards-compat path the design exists to protect. One stable
// stand-in per real draw, so the screen's memo sees one object per state.
// `carryBriefs` lets the briefs through and ticks the subscribers the way a push does,
// so the screen re-reads what a pressed key left behind.
function olderBrain() {
  const listeners = new Set<() => void>();
  let briefless = true;
  const cut = new WeakMap<ReturnType<BrainClient['draw']>, ReturnType<BrainClient['draw']>>();
  const brainClient = (local: BrainClient): BrainClient => new Proxy(local, {
    get(target, key, receiver) {
      if (key === 'draw') return (id: string) => {
        const base = target.draw(id);
        if (!briefless) return base;
        const held = cut.get(base);
        if (held) return held;
        const stripped = { ...base };
        delete stripped.imageBriefs;
        cut.set(base, stripped);
        return stripped;
      };
      if (key === 'subscribe') return (fn: () => void) => {
        listeners.add(fn);
        const off = target.subscribe(fn);
        return () => { listeners.delete(fn); off(); };
      };
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as BrainClient;
  return { brainClient, carryBriefs: () => { briefless = false; for (const fn of [...listeners]) fn(); } };
}

test('a dropped path becomes [Image #1] in the field, and goes to the model as a content part', async () => {
  const { one } = fixtures();
  const model = new ScriptedModel();
  model.script([{ text: 'A screenshot.' }]);
  const ui = await boot(model);
  ui.backend.paste(`${one}`);
  await settle();
  expect(ui.backend.lastFrame).toContain('❯ [Image #1]');
  expect(ui.backend.lastFrame).not.toContain(one); // the path was not typed in
  // The token is drawn in a colour of its own — not the person's plain ink.
  const rows = ui.backend.lastFrame.split('\n');
  const y = rows.findIndex((r) => r.includes('❯ [Image #1]'));
  const x = rows[y]!.indexOf('[Image #1]');
  const buf = (ui.backend as unknown as { lastBuffer: { get(x: number, y: number): { style: { fg?: string } } } }).lastBuffer;
  await ui.type('what is this?');
  const typedX = ui.backend.lastFrame.split('\n')[y]!.indexOf('what');
  expect(buf.get(x, y).style.fg).toBeDefined();
  expect((ui.backend as unknown as { lastBuffer: typeof buf }).lastBuffer.get(x, y).style.fg).not.toBe((ui.backend as unknown as { lastBuffer: typeof buf }).lastBuffer.get(typedX, y).style.fg);
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  const [asked] = userMessages(model, 0);
  expect(asked!.content).toEqual([
    { type: 'text', text: '[Image #1] what is this?' },
    { type: 'image_url', image_url: { url: `data:image/png;base64,${b64(one)}` } },
  ]);
  await settle(5);
  // On screen, the message as typed — the token among it, in the token's colour.
  expect(ui.backend.lastFrame).toContain('❯ [Image #1] what is this?');
  const sentRows = ui.backend.lastFrame.split('\n');
  const sy = sentRows.findIndex((r) => r.includes('❯ [Image #1] what is this?'));
  const sx = sentRows[sy]!.indexOf('[Image #1]');
  const sent = (ui.backend as unknown as { lastBuffer: typeof buf }).lastBuffer;
  expect(sent.get(sx, sy).style.fg).toBe(buf.get(x, y).style.fg);
  expect(sent.get(sx, sy).style.fg).not.toBe(sent.get(sentRows[sy]!.indexOf('what'), sy).style.fg);
  ui.app.unmount();
});

test('typing while an image attaches is kept: the token lands in the field as it is then', async () => {
  const { one } = fixtures();
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const ui = await boot(model);
  ui.backend.paste(one);
  // Typed before the attachment's answer lands: the round trip is the person's field in
  // between, and the token joins the field as it is when it arrives — a typed line is
  // never clobbered by a reply.
  ui.backend.press({ name: 'x' });
  await settle();
  expect(ui.backend.lastFrame).toContain('x[Image #1]');
  ui.app.unmount();
});

test('Backspace right after the token takes it whole, and the image is not sent', async () => {
  const { one } = fixtures();
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const ui = await boot(model);
  ui.backend.paste(one);
  await settle();
  await ui.press('backspace'); // the space after the token
  await ui.press('backspace'); // the token, whole
  expect(ui.backend.lastFrame).not.toContain('[Image');
  expect(ui.backend.lastFrame).not.toContain('[Image #');
  await ui.type('just text');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  expect(userMessages(model, 0)[0]!.content).toBe('just text');
  ui.app.unmount();
});

test('the panel under the field names the files the tokens stand for — a token taken out takes its row with it', async () => {
  const { one, two } = fixtures();
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const ui = await boot(model);
  ui.backend.paste(`${one.replace(/ /g, '\\ ')} ${two.replace(/ /g, '\\ ')}`);
  await settle();
  // One line naming both files under the field, with the tokens' numbers.
  expect(ui.backend.lastFrame).toContain('▣ 2 — #1');
  expect(ui.backend.lastFrame).toContain('shot.png');
  expect(ui.backend.lastFrame).toContain('second shot.png');
  // The caret to the first token's edge (Home + the token's cells): one backspace there
  // takes the token whole, and its row leaves the panel with it.
  await ui.press('home');
  for (let i = 0; i < '[Image #1]'.length; i++) await ui.press('right');
  await ui.press('backspace');
  expect(ui.backend.lastFrame).toContain('▣ 1 — #2');
  expect(ui.backend.lastFrame).toContain('second shot.png');
  expect(ui.backend.lastFrame).not.toContain('▣ 2 —');
  ui.app.unmount();
});

test("ctrl+t opens the files' names and folds them again", async () => {
  const { one, two } = fixtures();
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const ui = await boot(model);
  ui.backend.paste(`${one.replace(/ /g, '\\ ')} ${two.replace(/ /g, '\\ ')}`);
  await settle();
  // The folded line under the field: one summary naming both files, its hint drawn
  // from the key's binding (`host.keyCap`).
  expect(ui.backend.lastFrame).toContain('▣ 2 — #1');
  expect(ui.backend.lastFrame).toContain('^t more');
  // The key opens one row per image, each wearing its `[Image #N]`; the summary leaves.
  ui.backend.press({ name: 't', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).toContain('▣ [Image #1]');
  expect(ui.backend.lastFrame).toContain('▣ [Image #2]');
  expect(ui.backend.lastFrame).not.toContain('▣ 2 —');
  // Pressed again, the rows fold into the summary line.
  ui.backend.press({ name: 't', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).toContain('▣ 2 — #1');
  expect(ui.backend.lastFrame).not.toContain('▣ [Image #1]');
  ui.app.unmount();
});

test('the key claims nothing without rows', async () => {
  const { one } = fixtures();
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const ui = await boot(model);
  // The conversation holds an image, but the field's token-free: the panel has no rows
  // and the chord is the person's.
  ui.backend.paste(one);
  await settle();
  await ui.press('backspace'); // the space after the token
  await ui.press('backspace'); // the token, whole
  await ui.type('just text');
  const before = ui.backend.lastFrame;
  ui.backend.press({ name: 't', ctrl: true });
  await settle();
  // The chord inserts nothing, deletes nothing, and draws no panel.
  expect(ui.backend.lastFrame).toBe(before);
  expect(ui.backend.lastFrame).toContain('just text');
  expect(ui.backend.lastFrame).not.toContain('▣');
  ui.app.unmount();

  // Shape two: the field names `[Image #1]` and the conversation holds it, but the
  // snapshot carries no `imageBriefs` — an older brain on the wire. The panel then
  // draws no rows, so the chord is the person's here too: it claims nothing.
  const old = olderBrain();
  const model2 = new ScriptedModel();
  model2.script([{ text: 'ok' }]);
  const ui2 = await boot(model2, {}, { brainClient: old.brainClient });
  ui2.backend.paste(one);
  await settle();
  expect(ui2.backend.lastFrame).toContain('❯ [Image #1]');
  expect(ui2.backend.lastFrame).not.toContain('▣');
  const before2 = ui2.backend.lastFrame;
  ui2.backend.press({ name: 't', ctrl: true });
  await settle();
  // The chord inserts nothing, deletes nothing, and draws no panel.
  expect(ui2.backend.lastFrame).toBe(before2);
  expect(ui2.backend.lastFrame).toContain('[Image #1]');
  expect(ui2.backend.lastFrame).not.toContain('▣');
  // And it latched nothing behind the person's back: when the briefs later reach the
  // screen the panel arrives folded — a summary line, not rows an invisible press had
  // opened.
  old.carryBriefs();
  await settle();
  expect(ui2.backend.lastFrame).toContain('▣ 1 — #1 shot.png');
  expect(ui2.backend.lastFrame).not.toContain('▣ [Image #1]');
  ui2.app.unmount();
});

test('two dropped files keep their order and numbers; numbering goes on across messages and restarts after /clear', async () => {
  const { one, two } = fixtures();
  const model = new ScriptedModel();
  model.script([{ text: 'first' }], [{ text: 'second' }], [{ text: 'third' }]);
  const ui = await boot(model);
  // A Finder drop of two files: each path escaped, separated by a space.
  ui.backend.paste(`${one.replace(/ /g, '\\ ')} ${two.replace(/ /g, '\\ ')}`);
  await settle();
  expect(ui.backend.lastFrame).toContain('❯ [Image #1] [Image #2]');
  await ui.type('compare');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  const first = userMessages(model, 0)[0]!.content;
  expect(textOf(first)).toBe('[Image #1] [Image #2] compare');
  expect(imageUrls(first)).toEqual([`data:image/png;base64,${b64(one)}`, `data:image/png;base64,${b64(two)}`]);
  await settle(5);

  // A quoted path (Finder, some terminals) — the next number, not 1 again.
  ui.backend.paste(`'${two}'`);
  await settle();
  expect(ui.backend.lastFrame).toContain('❯ [Image #3]');
  // The order sent is the order written, whatever order they were attached in.
  ui.backend.press({ name: 'home' });
  await settle();
  await ui.type('and [Image #1] vs ');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 2);
  const second = userMessages(model, 1);
  // The history still carries the first message's images.
  expect(imageUrls(second[0]!.content)).toHaveLength(2);
  expect(textOf(second[1]!.content)).toBe('and [Image #1] vs [Image #3]');
  expect(imageUrls(second[1]!.content)).toEqual([`data:image/png;base64,${b64(one)}`, `data:image/png;base64,${b64(two)}`]);
  await settle(5);

  await ui.type('/clear');
  await ui.press('return');
  ui.backend.paste(one);
  await settle();
  expect(ui.backend.lastFrame).toContain('❯ [Image #1]');
  ui.app.unmount();
});

test('↑ brings a sent message back with its image, and a hand-typed token is only text', async () => {
  const { one } = fixtures();
  const model = new ScriptedModel();
  model.script([{ text: 'one' }], [{ text: 'two' }], [{ text: 'three' }]);
  const ui = await boot(model);
  ui.backend.paste(one);
  await settle();
  await ui.type('look');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  await settle(5);
  await ui.press('up');
  expect(ui.backend.lastFrame).toContain('❯ [Image #1] look');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 2);
  const again = userMessages(model, 1).at(-1)!;
  expect(imageUrls(again.content)).toEqual([`data:image/png;base64,${b64(one)}`]);
  await settle(5);
  // Nothing stands behind #9: it is the person's text, sent as a string.
  await ui.type('see [Image #9]');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 3);
  expect(userMessages(model, 2).at(-1)!.content).toBe('see [Image #9]');
  ui.app.unmount();
});

test('the session keeps a path and a hash, never the bytes; a restart sends the image again; a file gone is said', async () => {
  const { one } = fixtures();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-img-sess-'));
  const first = new ScriptedModel();
  first.script([{ text: 'Seen.' }]);
  const a = await boot(first, { sessions: { dir } });
  a.backend.paste(one);
  await settle();
  await a.type('remember this');
  await a.press('return');
  await settleUntil(() => first.requests.length === 1);
  await settle(5);
  await a.press('escape', 'escape'); // closing the chat saves at once
  a.app.unmount();

  const [file] = sessionFiles(dir);
  const saved = fs.readFileSync(path.join(dir, file!), 'utf8');
  expect(saved).not.toContain('base64');
  expect(saved).not.toContain(b64(one));
  const s = JSON.parse(saved);
  expect(s.images).toHaveLength(1);
  expect(s.images[0]).toMatchObject({ n: 1, path: one, mime: 'image/png', bytes: fs.statSync(one).size });
  expect(s.images[0].sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(s.imageSeq).toBe(1);
  expect(JSON.stringify(s.api)).toContain('"sha256"');

  // After a restart the history still carries the image, read again from its path.
  const second = new ScriptedModel();
  second.script([{ text: 'Still seen.' }]);
  const b = await boot(second, { sessions: { dir } });
  // The old truth: the restart's first chat WAS the saved session, back by itself. Now
  // `/resume 1` picks it up — the image it kept is sent again from there.
  await b.type('/resume 1');
  await b.press('return');
  await settle(6);
  await b.type('and now?');
  await b.press('return');
  await settleUntil(() => second.requests.length === 1);
  const restored = userMessages(second, 0);
  expect(textOf(restored[0]!.content)).toBe('[Image #1] remember this');
  expect(imageUrls(restored[0]!.content)).toEqual([`data:image/png;base64,${b64(one)}`]);
  await settle(5);
  // Numbering goes on from the saved number.
  b.backend.paste(one);
  await settle();
  expect(b.backend.lastFrame).toContain('❯ [Image #2]');
  await b.press('escape', 'escape', 'escape'); // clear the field, then close
  b.app.unmount();

  // The file is gone: said in the chat, and the message goes as its text.
  fs.unlinkSync(one);
  const third = new ScriptedModel();
  third.script([{ text: 'Gone.' }]);
  const c = await boot(third, { sessions: { dir } });
  await c.type('/resume 1');
  await c.press('return');
  await settle(6);
  await c.type('still there?');
  await c.press('return');
  await settleUntil(() => third.requests.length === 1);
  await settle(5);
  expect(c.backend.lastFrame).toContain('Image #1 (shot.png) is no longer at');
  const gone = userMessages(third, 0)[0]!;
  expect(gone.content).toBe('[Image #1] remember this\n[image unavailable: shot.png]');
  expect(JSON.stringify(third.requests[0])).not.toContain('image_url');
  c.app.unmount();
});

test('with ai.images.enabled false a dropped path stays text, the reason is said, and nothing image-shaped is sent', async () => {
  const { one } = fixtures();
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const ui = await boot(model, { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', images: { enabled: false } } });
  await ui.type('see ');
  ui.backend.paste(one);
  await settle();
  expect(ui.backend.lastFrame).toContain('images are off');
  expect(ui.backend.lastFrame).not.toContain('[Image #');
  expect(ui.backend.lastFrame).toContain('shot.png'); // the pasted path, as text
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  expect(userMessages(model, 0)[0]!.content).toBe(`see ${one}`);
  expect(JSON.stringify(model.requests[0])).not.toContain('image_url');
  // /image and Ctrl+V say the same.
  await ui.type('/image ');
  ui.backend.paste(one);
  await settle();
  await ui.press('return');
  expect(ui.backend.lastFrame).toContain('images are off');
  expect(ui.backend.lastFrame).not.toContain('[Image #');
  await ui.press('escape');
  ui.backend.press({ name: 'v', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).toContain('images are off');
  expect(ui.backend.lastFrame).not.toContain('[Image #');
  ui.app.unmount();
});

test('a file over the limit, or one image too many, is refused with the reason — never shrunk', async () => {
  const { one, two } = fixtures();
  const model = new ScriptedModel();
  const ui = await boot(model, { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', images: { maxBytes: 40, maxPerMessage: 1 } } });
  ui.backend.paste(one);
  await settle();
  expect(ui.backend.lastFrame).toMatch(/shot\.png is \d+ B — over the 40 B limit/);
  expect(ui.backend.lastFrame).not.toContain('[Image #');
  await ui.press('escape'); // the path went in as text; clear it
  const small = path.join(path.dirname(one), 'tiny.gif');
  fs.writeFileSync(small, new Uint8Array([...'GIF89a'].map((c) => c.charCodeAt(0)).concat([1, 0, 1, 0, 0, 0, 0, 0x3b])));
  ui.backend.paste(small);
  await settle();
  expect(ui.backend.lastFrame).toContain('❯ [Image #1]');
  ui.backend.paste(small);
  await settle();
  expect(ui.backend.lastFrame).toContain('a message carries at most 1 image');
  expect(ui.backend.lastFrame).not.toContain('[Image #2]');
  void two;
  ui.app.unmount();
});

test('/image <path> attaches a file; a path that is not an image is said', async () => {
  const { one, dir } = fixtures();
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello');
  const model = new ScriptedModel();
  const ui = await boot(model);
  await ui.type(`/image ${path.join(dir, 'notes.txt')}`);
  await ui.press('return');
  expect(ui.backend.lastFrame).toContain('notes.txt is not an image');
  await ui.press('escape');
  await ui.type(`/image ${path.join(dir, 'nope.png')}`);
  await ui.press('return');
  expect(ui.backend.lastFrame).toContain('no such file');
  await ui.press('escape');
  await ui.type('/image ');
  ui.backend.paste(`'${one}'`); // a path pasted after /image is the command's argument
  await settle();
  expect(ui.backend.lastFrame).toContain("❯ /image '/"); // the path went in as text
  await ui.press('return');
  expect(ui.backend.lastFrame).toContain('❯ [Image #1]');
  ui.app.unmount();
});

test('Ctrl+V and an empty paste take the clipboard image; a text paste stays text; an empty clipboard is a hint', async () => {
  const { one, two } = fixtures();
  let clip: ClipboardImage = { ok: true, path: one };
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  // Docked on the right (a right panel needs 120 columns): a chat with the whole
  // terminal covers the line a toast draws on, and the empty-clipboard hint is a toast.
  const ui = await boot(model, { plugins: { assistant: { mode: 'panel', panel: { side: 'right' } } } }, { clipboardImage: () => clip }, 140);
  ui.backend.press({ name: 'v', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).toContain('❯ [Image #1]');
  // What Cmd+V gives when the clipboard holds only an image: an empty paste.
  clip = { ok: true, path: two };
  ui.backend.paste('');
  await settle();
  expect(ui.backend.lastFrame).toContain('❯ [Image #1] [Image #2]');
  // Text on the clipboard is pasted as text, as always.
  ui.backend.paste('some words');
  await settle();
  expect(ui.backend.lastFrame).toContain('❯ [Image #1] [Image #2] some words');
  // Nothing on the clipboard: a short hint, the field as it was.
  clip = { ok: false, none: true, error: 'no image on the clipboard' };
  ui.backend.press({ name: 'v', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).toContain('no image on the clipboard');
  expect(ui.backend.lastFrame).toContain('❯ [Image #1] [Image #2] some words');
  expect(ui.backend.lastFrame).not.toContain('[Image #3]');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  expect(imageUrls(userMessages(model, 0)[0]!.content)).toEqual([`data:image/png;base64,${b64(one)}`, `data:image/png;base64,${b64(two)}`]);
  ui.app.unmount();
});

test('/compact sends the text only, and the image leaves the model\'s view with the history', async () => {
  const { one } = fixtures();
  const model = new ScriptedModel();
  model.script([{ text: 'A chart.' }], [{ text: 'SUMMARY: a chart was shown.' }], [{ text: 'Fine.' }]);
  const ui = await boot(model);
  ui.backend.paste(one);
  await settle();
  await ui.type('what is it?');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  await settle(5);
  await ui.type('/compact');
  await ui.press('return');
  // The count is not the signal: the compaction's own model call may go out more than
  // once (a summary read as incomplete is asked for again), so a `=== 2` never holds
  // once the second summary request lands. The drawn line is what the wait names, and
  // the summary request is found by what it asks, not by its index.
  await settleUntil(() => ui.backend.lastFrame.includes('── compacted'));
  await settle(10);
  const asked = (r: { messages: { role: string; content?: unknown }[] }) => String(textOf(r.messages.find((m) => m.role === 'user')?.content) ?? '');
  const summary = model.requests.filter((r) => asked(r).startsWith('The conversation:')).at(-1);
  expect(summary, 'a compaction request went out').toBeDefined();
  const compact = JSON.stringify(summary);
  expect(compact).not.toContain('image_url');
  expect(compact).not.toContain('base64');
  expect(compact).toContain('[image: shot.png]');
  // The turn's own request, not a summary the compaction may ask for again: a summary is
  // image-free by design and would pass for the wrong reason.
  const turns = () => model.requests.filter((r) => !asked(r).startsWith('The conversation:'));
  const before = turns().length;
  await ui.type('next');
  await ui.press('return');
  await settleUntil(() => turns().length > before);
  expect(JSON.stringify(turns().at(-1))).not.toContain('image_url');
  ui.app.unmount();
});

test('a provider that refuses the image is quoted once, with the switch that stops it', async () => {
  const { one } = fixtures();
  const model = new ScriptedModel();
  const ui = await boot(model);
  globalThis.fetch = (async () => new Response('{"error":{"message":"image_url is not supported by this model"}}', { status: 400 })) as unknown as typeof fetch;
  ui.backend.paste(one);
  await settle();
  await ui.type('see?');
  await ui.press('return');
  await settle(20);
  const frame = ui.backend.lastFrame;
  expect(frame).toContain('The provider refused the image');
  expect(frame).toContain('image_url is not supported by this model');
  expect(frame).toContain('config set ai.images.enabled false');
  await ui.type('again');
  await ui.press('return');
  await settle(20);
  expect(ui.backend.lastFrame.split('The provider refused the image').length - 1).toBe(1);
  ui.app.unmount();
});

test('the context meter counts an attached image by its pixels', async () => {
  const { one } = fixtures();
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const ui = await boot(model, { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', contextWindow: 100_000 } });
  ui.backend.paste(one);
  await settle();
  await ui.type('x');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  await settle(5);
  await ui.type('/context');
  await ui.press('return');
  // A 1000×750 image: 1000 tokens, on a line of its own.
  expect(ui.backend.lastFrame).toMatch(/images\s+1\.0k\s+1%/);
  ui.app.unmount();
});
