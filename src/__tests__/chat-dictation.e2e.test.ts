// Dictation in the chat: the key that takes the microphone up, the note a refused start
// leaves in the field's place, and the run path — the live partial as a field span, the
// status line's recording clock, the swallowed keyboard, the final snap, the cancel.
// The note path is pinned on the in-process brain, whose dictation door refuses at once
// (`LocalBrainClient.dictate`) — the note the person reads on a machine with no menubar
// app. The run path rides `bootApp`'s `brainClient` seam: a door the test answers, so
// the span's behavior is pinned end to end (the plan's review focus 5) beside the
// module-level pins the wire, the broker, the daemon, the client and the reducer hold
// in their own tests.
import { afterEach, expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle } from './helpers/scripted';
import type { BrainClient, BrainEvent, DictateAnswer } from '../server/protocol';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

type Ui = Awaited<ReturnType<typeof bootApp>>;
const frame = (ui: Ui) => ui.backend.lastFrame;
// The in-process door's refusal, verbatim (src/server/local.ts) — the note's text.
const REFUSAL = 'dictation runs with the daemon — no menubar is reachable from an in-process brain.';

// A dictation door a test answers itself, over the in-process client: the verb's
// answers are scripted — a start takes `startAnswers` in order, the last repeating —
// and `dictatePartial` events are pushed the way the daemon's broker fans them — to
// the peer that asked, whole on every push. Everything else (draws, snapshots, the
// App's toasts) rides the real client untouched.
const dictationDoor = (shove: { push: ((text: string) => void) | null }, startAnswers: DictateAnswer[] = [{ ok: true }]) => (local: BrainClient): BrainClient => {
  const listeners = new Set<(ev: BrainEvent) => void>();
  const fake = Object.create(local) as BrainClient;
  (fake as unknown as Record<string, unknown>).events = (fn: (ev: BrainEvent) => void) => {
    listeners.add(fn);
    const off = local.events(fn);
    return () => { listeners.delete(fn); off(); };
  };
  let nth = 0;
  (fake as unknown as Record<string, unknown>).dictate = async (action: 'start' | 'stop' | 'cancel'): Promise<DictateAnswer> => {
    if (action === 'start') return startAnswers[Math.min(nth++, startAnswers.length - 1)]!;
    return action === 'stop' ? { ok: true, text: 'spoken words' } : { ok: true };
  };
  shove.push = (text: string) => { for (const fn of [...listeners]) fn({ type: 'dictatePartial', request: 'r1', text }); };
  return fake;
};

test('ctrl+l with no menubar says why in the field\'s place and leaves the field its keys', async () => {
  const ui = await bootApp(new ScriptedModel(), 110, 30);
  await ui.press('F');
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  expect(frame(ui)).toContain(REFUSAL);
  // The key inserted nothing, and the field still takes keys: typing works as it did.
  await ui.type('hi');
  expect(frame(ui)).toContain('❯ hi');
  // The note stands through typing — the next key that clears it is the dictate key
  // itself (the reducer's rule: a refusal lives until the run is asked for again).
  expect(frame(ui)).toContain(REFUSAL);
  ui.app.unmount();
});

test('ctrl+l on a draft starts nothing and leaves the draft whole', async () => {
  const ui = await bootApp(new ScriptedModel(), 110, 30);
  await ui.press('F');
  await ui.type('draft text');
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  const f = frame(ui);
  expect(f).toContain('❯ draft text');
  expect(f).toContain(REFUSAL);
  ui.app.unmount();
});

test('a cold model says preparing in the field\'s place, and the key retries', async () => {
  const shove: { push: ((text: string) => void) | null } = { push: null };
  const ui = await bootApp(new ScriptedModel(), 110, 30, undefined, {}, {
    brainClient: dictationDoor(shove, [{ ok: true, preparing: true }, { ok: true }]),
  });
  await ui.press('F');
  await ui.type('draft');
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  // The download says itself where the field's notes stand: nothing is recording —
  // no run, no clock — and the draft stands untouched.
  expect(frame(ui)).toContain('◌ preparing model…');
  expect(frame(ui)).not.toContain('● rec');
  expect(frame(ui)).toContain('❯ draft');
  // The key retries: the second press asks again — the bundle is there this time,
  // the run starts, and the preparing line is gone.
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  expect(frame(ui)).toContain('● rec 0:0');
  expect(frame(ui)).not.toContain('preparing model');
  expect(frame(ui)).toContain('❯ draft');
  ui.app.unmount();
});

// ── The run path, through a door the test answers itself — the plan's review focus
// pinned here: the span refreshes in place and never touches the text around it, the
// field keeps every key while the microphone holds it, and the final snaps the span.

test('a live run writes the partial into the field, the span refreshes in place, the final snaps', async () => {
  const shove: { push: ((text: string) => void) | null } = { push: null };
  const ui = await bootApp(new ScriptedModel(), 110, 30, undefined, {}, { brainClient: dictationDoor(shove) });
  await ui.press('F');
  // The person's own words stand before the cursor; the span must never eat them.
  await ui.type('say: ');
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  // Recording: the status line says so, with the recording's own clock.
  expect(frame(ui)).toContain('● rec 0:0');
  shove.push!('spoken');
  await settle();
  // The first answer is born at the cursor, after the draft; the caret rides its end.
  expect(frame(ui)).toContain('❯ say: spoken');
  shove.push!('spoken words');
  await settle();
  // The refresh replaces the span's own range: the draft is still there, nothing doubled.
  expect(frame(ui)).toContain('❯ say: spoken words');
  expect(frame(ui)).not.toContain('say: spoken spoken');
  // ⏎ hands the run back: the final snaps the span to the answer's text, and the run
  // is over — no clock, no transcribing line.
  await ui.press('return');
  await settle();
  expect(frame(ui)).toContain('❯ say: spoken words');
  expect(frame(ui)).not.toContain('● rec');
  expect(frame(ui)).not.toContain('transcribing');
  ui.app.unmount();
});

test('a multi-line partial is field text, never keys', async () => {
  const shove: { push: ((text: string) => void) | null } = { push: null };
  const ui = await bootApp(new ScriptedModel(), 110, 30, undefined, {}, { brainClient: dictationDoor(shove) });
  await ui.press('F');
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  shove.push!('line one\nline two');
  await settle();
  // Both lines are IN the field, the break kept — a transcript rides the paste path's
  // setters, so no line sent and no character fired a binding.
  expect(frame(ui)).toContain('line one');
  expect(frame(ui)).toContain('line two');
  expect(frame(ui)).toContain('❯ line one');
  // ⏎ on the multi-line field stops the run rather than sending it: the final snaps
  // the span to the answer's text — the transcript's lines were never sent anywhere.
  await ui.press('return');
  await settle();
  expect(frame(ui)).toContain('❯ spoken words');
  expect(frame(ui)).not.toContain('line one');
  expect(frame(ui)).not.toContain('● rec');
  ui.app.unmount();
});

test('while the microphone holds the keyboard every other key is swallowed, and esc takes the span back out', async () => {
  const shove: { push: ((text: string) => void) | null } = { push: null };
  const ui = await bootApp(new ScriptedModel(), 110, 30, undefined, {}, { brainClient: dictationDoor(shove) });
  await ui.press('F');
  await ui.type('say: ');
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  shove.push!('spoken');
  await settle();
  // Typing lands nowhere: the run holds the keys, the field and its span stand.
  await ui.type('x');
  expect(frame(ui)).toContain('❯ say: spoken');
  expect(frame(ui)).not.toContain('spokenx');
  // Esc cancels: the span's text leaves the field, the text around it closes up, and
  // the run is over.
  await ui.press('escape');
  await settle();
  expect(frame(ui)).toContain('❯ say: ');
  expect(frame(ui)).not.toContain('say: spoken');
  expect(frame(ui)).not.toContain('● rec');
  // The field keeps its keys after the cancel.
  await ui.type('done');
  expect(frame(ui)).toContain('❯ say: done');
  ui.app.unmount();
});
