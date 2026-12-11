// What the host kept of a bulky item answers `recall` after /compact emptied the model's
// history: the journal's record (src/assistant/recall-kept.ts) carries the id a stub named,
// and the tool's exec reads it beside the live items. The ids these tests pass come from
// `recallItems()` — the live record — never recomputed here.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { JournalEvent } from '../assistant/journal';
import { loadImageFile } from '../assistant/images';
import { itemId } from '../assistant/recall';
import { imageStoreDir } from '../assistant/tool-images';
import { ScriptedModel, handoff } from './helpers/scripted';
import { closeRigs, conversationRig } from './helpers/conversation';
import { png } from './helpers/image-fixtures';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); });

// The result the model's single `recall` call brought back, from the journal's record of
// the call (`call.result` is the text the tool returned, before any cap).
function recalled(rows: JournalEvent[]): string {
  const calls = rows.filter((e) => e.t === 'call' && e.name === 'recall');
  expect(calls).toHaveLength(1);
  return String(calls[0]!.result);
}

test('recall brings a tool result back after /compact', async () => {
  const model = new ScriptedModel();
  // Round 1 calls a core tool whose result is deterministic and bulky; the middle turn is
  // /compact's own summary request; the last two are the recall round's.
  model.script([{ tool: 'config_schema', args: {} }], [{ text: 'Схема на месте.' }], [{ text: handoff('Итог: схема посмотрена.') }]);
  const rig = conversationRig(model, { ai: { recall: { minChars: 200 } } });
  await rig.conv.send('покажи схему');
  const item = rig.conv.recallItems().find((i) => i.kind === 'res')!;
  expect(item).toBeDefined();
  rig.conv.compact();
  await rig.idle();
  // The history held the result whole; the compaction took it out of the model's view.
  expect(rig.conv.recallItems()).toHaveLength(0);
  model.script([{ tool: 'recall', args: { id: item.id } }], [{ text: 'Вернул схему.' }]);
  await rig.conv.send(`напомни ${item.id}`);
  await rig.idle();
  const back = recalled(rig.journal());
  expect(back).toContain(`[recalled ${item.id}`);
  expect(back).toContain(String(item.content));
});

test('recall brings a !command output back after /compact', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Считаю.' }], [{ text: handoff('Итог: цифры посмотрены.') }]);
  const rig = conversationRig(model);
  await rig.conv.send('посчитай');
  await rig.conv.runShell('seq 1 3000');
  const item = rig.conv.recallItems().find((i) => i.kind === 'out')!;
  expect(item).toBeDefined();
  rig.conv.compact();
  await rig.idle();
  model.script([{ tool: 'recall', args: { id: item.id } }], [{ text: 'Вернул цифры.' }]);
  await rig.conv.send(`напомни ${item.id}`);
  await rig.idle();
  const back = recalled(rig.journal());
  expect(back).toContain(`[recalled ${item.id}`);
  // What the kept record holds of a run is the output it stitched — every line of it.
  expect(back.split('\n')).toContain('1');
  expect(back.split('\n')).toContain('3000');
});

test('stdinFrom pipes the kept data after /compact — the call id the cut note names still resolves', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'config_schema', args: {} }], [{ text: 'Схема на месте.' }], [{ text: handoff('Итог: схема посмотрена.') }]);
  const rig = conversationRig(model, { ai: { recall: { minChars: 200 } }, policy: { kind: 'allow-writes', say: () => {} } });
  await rig.conv.send('покажи схему');
  const item = rig.conv.recallItems().find((i) => i.kind === 'res')!;
  expect(item.callId).toBeDefined();
  rig.conv.compact();
  await rig.idle();
  // The message the call left is gone with the compaction; only the kept record names it.
  expect(rig.conv.recallItems()).toHaveLength(0);
  model.script([{ tool: 'run_command', args: { command: 'cat', stdinFrom: item.callId } }], [{ text: 'Вернул схему.' }]);
  await rig.conv.send(`пайпни ${item.callId}`);
  await rig.idle();
  const calls = rig.journal().filter((e) => e.t === 'call' && e.name === 'run_command');
  expect(calls).toHaveLength(1);
  expect(String(calls[0]!.result)).toContain('Ran in'); // the call ran, not a "no tool call" refusal
  // Its stdin was the kept bytes — the command printed them back (the tool keeps the
  // end of a long output, so what it kept of them is their tail).
  expect(String(calls[0]!.result)).toContain(String(item.content).slice(-80));
});

// The cache watches every input the build reads, never the journal alone: what the
// session's images, the image store and `ai.recall.minChars` say joins the journal's
// stamp in its key (`keptRecallItems`).
test('the kept cache hears the inputs beside the journal — an image after a build shows up', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Ответ.' }], [{ text: handoff('Итог.') }]);
  const rig = conversationRig(model);
  await rig.conv.send('вопрос');
  await rig.idle();
  const first = rig.conv.keptRecallItems();
  expect(rig.conv.keptRecallItems()).toBe(first);
  // A person attaches an image: the session's own ref arrives after the build.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-kept-img-'));
  const shot = path.join(dir, 'shot.png');
  fs.writeFileSync(shot, png(40, 30));
  const loaded = loadImageFile(shot, rig.root, 10 * 1024 * 1024);
  if (!loaded.ok) throw new Error(loaded.error);
  rig.conv.attachImage(loaded);
  const second = rig.conv.keptRecallItems();
  expect(second).not.toBe(first);
  expect(second.some((i) => i.kind === 'img')).toBe(true);
  // A tool's image arriving at the store after it: the store's own file.
  const sha = 'b'.repeat(64);
  const store = imageStoreDir();
  fs.mkdirSync(store, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(store, `${sha}.png`), png(2, 2, 9), { mode: 0o600 });
  try {
    const third = rig.conv.keptRecallItems();
    expect(third).not.toBe(second);
    expect(third.some((i) => i.id === itemId('img', sha))).toBe(true);
  } finally {
    fs.rmSync(path.join(store, `${sha}.png`), { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the kept items are built once per journal', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Ответ.' }], [{ text: handoff('Итог.') }]);
  const rig = conversationRig(model);
  await rig.conv.send('вопрос');
  rig.conv.compact();
  await rig.idle();
  const first = rig.conv.keptRecallItems();
  expect(rig.conv.keptRecallItems()).toBe(first);
  // The journal grew: the next call rebuilds, and then the cache holds again.
  await rig.conv.runShell('echo выросло');
  const second = rig.conv.keptRecallItems();
  expect(second).not.toBe(first);
  expect(rig.conv.keptRecallItems()).toBe(second);
});
