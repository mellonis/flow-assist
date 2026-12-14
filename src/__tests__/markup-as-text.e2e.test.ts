// A tool call the model wrote as TEXT (src/assistant/tool-markup.ts): asked again once
// as a real call, never shown as the answer, never kept.
import { afterEach, expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const DSML = 'Let me check the time.\n<｜DSML｜function_calls>\n<｜DSML｜invoke name="clock">\n</｜DSML｜invoke>\n</｜DSML｜function_calls>';
const settleUntil = async (ok: () => boolean, n = 200) => settleUntilShared(ok, n);

test('a nameless call written as text is asked again too: the note instead of the blob', async () => {
  const model = new ScriptedModel();
  const blob = '({questions:[{"header":"Build","question":"Ship it now?","options":[{"label":"Ship","description":"One commit."},{"label":"Wait","description":"Hold for review."}]}]})';
  model.script([{ text: blob }], [{ text: 'Asked.' }], [{ text: 'ok' }]);
  const ui = await bootApp(model, 110, 30);
  await ui.press('F');
  await ui.type('decide for me');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Asked.'));
  // The blob is asked for again exactly once — and never named as a missing tool.
  expect(model.requests).toHaveLength(2);
  expect(JSON.stringify(model.requests[1])).not.toContain('no tool named');
  const frame = ui.backend.lastFrame;
  expect(frame).toContain('tool call written as text — asked again');
  expect(frame).not.toContain('questions');
  expect(frame).toContain('Asked.');
});

test('an answer holding a call written as text is asked again, and the screen shows a note instead of the markup', async () => {
  const model = new ScriptedModel();
  model.script([{ text: DSML }], [{ tool: 'datetime', args: {} }], [{ text: 'It is noon.' }], [{ text: 'ok' }]);
  const ui = await bootApp(model, 110, 30);
  await ui.press('F');
  await ui.type('what time is it?');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('It is noon.'));
  expect(model.requests).toHaveLength(3);
  const corrective = JSON.stringify(model.requests[1]);
  expect(corrective).toContain('written as text in your answer');
  expect(corrective).toContain('no tool named clock');
  expect(corrective).not.toContain('DSML');
  const frame = ui.backend.lastFrame;
  expect(frame).toContain('tool call written as text — asked again');
  expect(frame).not.toContain('DSML');
  expect(frame).toContain('It is noon.');
  await ui.type('thanks');
  await ui.press('return');
  await settle(20);
  expect(JSON.stringify(model.requests.at(-1))).not.toContain('DSML');
});
