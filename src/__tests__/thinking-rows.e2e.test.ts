// A thought streaming its first line never draws rows it gives back: the title it opens
// with — "**Checking the clock**\n\n<body>" — is the header's from its first character, so
// the bold run closing names the header and takes no row with it. The transcript is
// anchored at its end: a row that goes back pushes every row above it down, which is the
// jump a person sees while the first thinking of a turn streams.
import { afterEach, expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle, settleUntil } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

// A long first answer: the transcript is taller than the chat, so the rows hang at its
// end and a row gained or lost moves what is above it. `FIRST-END` is the landmark the
// landmark's own row counts the rows under it.
const FIRST = Array.from({ length: 14 }, (_, i) => `line ${i + 1} of the first answer`).join('\n\n') + '\n\nFIRST-END';
const TITLE = '**Checking the clock and comparing it with the log of every file that mentions it';
type Ui = Awaited<ReturnType<typeof bootApp>>;
const landmark = (ui: Ui) => ui.backend.lastFrame.split('\n').findIndex((l) => l.includes('FIRST-END'));

test('a thought streaming its title never takes a row back when the title closes', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: FIRST }],
    [
      // The title streams up to its closing `**`: a run that wraps past one row, which a
      // body drawing it would have to take back when the header names it.
      { thinking: TITLE, signature: 'sig' },
      { hold: true },
      { thinking: '**', signature: 'sig' },
      { hold: true },
      { thinking: '\n\nThe date first.', signature: 'sig' },
      { text: 'SECOND-END' },
    ],
  );
  const ui = await bootApp(model, 72, 24, undefined, { plugins: { assistant: { notes: 'open' } } });
  await ui.press('F');
  await ui.type('first');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('line 1 of the first answer') && ui.backend.lastFrame.includes('⏎ send'), 800, 'the first answer to draw');
  // At the end of the conversation, where the rows hang: what comes next grows below.
  await ui.press('end');
  await settle(20);
  expect(ui.backend.lastFrame).toContain('FIRST-END');
  await ui.type('second');
  await ui.press('return');
  // The title is half written: the frame holds the thought's first rows.
  await settleUntil(() => model.held, 800, 'the streaming title to pause');
  await settle(70); // the live window paints (LIVE_REDRAW_MS)
  const before = landmark(ui);
  expect(before).toBeGreaterThan(0);
  expect(ui.backend.lastFrame).toContain('Checking the clock');
  // The closing `**` names the header. Nothing above the thought moves down a row: the
  // rows the title streamed in stay where they are.
  model.release();
  await settleUntil(() => model.held, 800, 'the closed title to pause');
  await settle(70);
  const closed = landmark(ui);
  expect(closed).toBeGreaterThan(0);
  expect(closed).toBeLessThanOrEqual(before);
  // The body and then the answer are only added to: the landmark moves up, never down.
  model.release();
  await settleUntil(() => ui.backend.lastFrame.includes('SECOND-END'), 800, 'the answer to draw');
  expect(landmark(ui)).toBeLessThanOrEqual(closed);
  ui.app.unmount();
});
