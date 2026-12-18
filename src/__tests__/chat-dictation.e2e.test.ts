// Dictation in the chat: the key that takes the microphone up, the note a refused start
// leaves in the field's place, and the run path — the live partial as a field span, the
// status line's recording clock, the swallowed keyboard, the final snap, the cancel,
// and the conversation switch that abandons a run without touching the new draft.
// The note path is pinned on the in-process brain, whose dictation door refuses at once
// (`LocalBrainClient.dictate`) — the note the person reads on a machine with no menubar
// app. The run path rides `bootApp`'s `brainClient` seam: a door the test answers, so
// the span's behavior is pinned end to end (the plan's review focus 5) beside the
// module-level pins the wire, the broker, the daemon, the client and the reducer hold
// in their own tests.
import { afterEach, expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle, settleUntil } from './helpers/scripted';
import type { BrainClient, BrainEvent, DictateAnswer } from '../server/protocol';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

type Ui = Awaited<ReturnType<typeof bootApp>>;
const frame = (ui: Ui) => ui.backend.lastFrame;
// The field's own row: the last `❯ ` row the frame draws (queue-mid-turn's helper) —
// the transcript's person rows stand above it.
const fieldRow = (f: string) => f.split('\n').filter((r) => r.includes('❯ ')).at(-1) ?? '';
// The in-process door's refusal, verbatim (src/server/local.ts) — the note's text.
const REFUSAL = 'dictation runs with the daemon — no menubar is reachable from an in-process brain.';

// A dictation door a test answers itself, over the in-process client: the verb's
// answers are scripted — a start takes `startAnswers` in order, the last repeating —
// and `dictatePartial` events are pushed the way the daemon's broker fans them — to
// the peer that asked, whole on every push. Everything else (draws, snapshots, the
// App's toasts) rides the real client untouched.
const dictationDoor = (shove: { push: ((text: string) => void) | null }, startAnswers: DictateAnswer[] = [{ ok: true }], ops?: string[]) => (local: BrainClient): BrainClient => {
  const listeners = new Set<(ev: BrainEvent) => void>();
  const fake = Object.create(local) as BrainClient;
  (fake as unknown as Record<string, unknown>).events = (fn: (ev: BrainEvent) => void) => {
    listeners.add(fn);
    const off = local.events(fn);
    return () => { listeners.delete(fn); off(); };
  };
  let nth = 0;
  (fake as unknown as Record<string, unknown>).dictate = async (action: 'start' | 'stop' | 'cancel'): Promise<DictateAnswer> => {
    ops?.push(action);
    if (action === 'start') return startAnswers[Math.min(nth++, startAnswers.length - 1)]!;
    return action === 'stop' ? { ok: true, text: 'spoken words' } : { ok: true };
  };
  shove.push = (text: string) => { for (const fn of [...listeners]) fn({ type: 'dictatePartial', request: 'r1', text }); };
  return fake;
};

// A door whose answer to `openSession` waits for the test: the request is made the
// moment it is asked (the switch is in flight) and the brain's real reply lands only
// when the gate resolves — the window a dictation run can go live in. Everything else
// passes through untouched (queue-mid-turn.e2e's gatedVerb, shaped for this file's
// wrapped door).
const gatedOpenSession = (gate: Promise<void>) => (local: BrainClient): BrainClient =>
  new Proxy(local, {
    get(target, prop) {
      if (prop === 'openSession') {
        return async (...args: unknown[]) => {
          await gate;
          const call = target[prop as keyof BrainClient] as unknown as (...a: unknown[]) => Promise<unknown>;
          return Reflect.apply(call, target, args);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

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

// ── The daemon client's own door. The in-process brain's refusal above rides a client
// whose `dictate` answers in its own words; the daemon's client (`SocketBrainClient`)
// is another shape: `dictate` is a method — never an arrow — whose first statement is
// the wire's `++this.seq` (src/server/client.ts). A call detached from its client
// throws on exactly that line, and a throw inside a promise executor is a rejected
// answer, not a synchronous throw — the component's `thrown` reads it as the door's
// own failure, and the person reads a generic note where the broker's words belong.
// The fixture below is that shape: an unbound method touching `this` first, `seq`
// riding the client as the real class's instance field does, so the component's
// extraction (`const door = client.dictate`) must carry the receiver for the method
// to work at all.

// The broker's refusal for a start with no menubar app connected, verbatim — the
// words the field must show.
const DAEMON_REFUSAL = 'flow-assist-menubar is not connected — dictation runs on the menu bar app.';

// The daemon's door over the seam: the verb's answers are scripted — a start takes
// `startAnswers` in order, the last repeating — the op trail records what went out
// with the wire's own sequence number, and `dictatePartial` events are pushed the
// way the daemon's broker fans them. Everything else rides the real client untouched.
const daemonDoor = (ops: string[], startAnswers: DictateAnswer[] = [{ ok: false, error: DAEMON_REFUSAL }], shove: { push: ((text: string) => void) | null } = { push: null }) => (local: BrainClient): BrainClient => {
  const listeners = new Set<(ev: BrainEvent) => void>();
  const fake = Object.create(local) as BrainClient;
  (fake as unknown as Record<string, unknown>).events = (fn: (ev: BrainEvent) => void) => {
    listeners.add(fn);
    const off = local.events(fn);
    return () => { listeners.delete(fn); off(); };
  };
  let nth = 0;
  const self = fake as unknown as { seq: number };
  self.seq = 0;
  (fake as unknown as Record<string, unknown>).dictate = function dictate(this: { seq: number }, action: 'start' | 'stop' | 'cancel'): Promise<DictateAnswer> {
    const n = ++this.seq; // the wire's own bookkeeping — the line a detached call throws on
    ops.push(`${action}#${n}`);
    if (action === 'start') return Promise.resolve(startAnswers[Math.min(nth++, startAnswers.length - 1)]!);
    return Promise.resolve(action === 'stop' ? { ok: true, text: 'spoken words' } : { ok: true });
  };
  shove.push = (text: string) => { for (const fn of [...listeners]) fn({ type: 'dictatePartial', request: 'r1', text }); };
  return fake;
};

test('ctrl+l on the daemon\'s client says the broker\'s refusal, not the door\'s own failure', async () => {
  const ops: string[] = [];
  const ui = await bootApp(new ScriptedModel(), 110, 30, undefined, {}, { brainClient: daemonDoor(ops) });
  await ui.press('F');
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  // The broker's own words stand in the field's place — never the door's generic
  // `the dictation door failed.`, which a call detached from its client produces.
  expect(frame(ui)).toContain(DAEMON_REFUSAL);
  expect(frame(ui)).not.toContain('the dictation door failed.');
  // The key inserted nothing, and the field still takes keys: typing works as it did.
  await ui.type('hi');
  expect(frame(ui)).toContain('❯ hi');
  expect(frame(ui)).toContain(DAEMON_REFUSAL);
  // One start went out, and the wire's sequence moved through the client: the call
  // carried its receiver.
  expect(ops).toEqual(['start#1']);
  ui.app.unmount();
});

test('a stop on the daemon\'s client rides the client too — the final snaps, the door never says its own failure', async () => {
  const ops: string[] = [];
  const shove: { push: ((text: string) => void) | null } = { push: null };
  const ui = await bootApp(new ScriptedModel(), 110, 30, undefined, {}, { brainClient: daemonDoor(ops, [{ ok: true }], shove) });
  await ui.press('F');
  await ui.type('say: ');
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  expect(frame(ui)).toContain('● rec 0:0');
  shove.push!('spoken');
  await settle();
  expect(frame(ui)).toContain('❯ say: spoken');
  // The dictate key again, recording: the stop ask. The final snaps the span, the
  // run is over, and the door's own failure line never appears.
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  expect(frame(ui)).toContain('❯ say: spoken words');
  expect(frame(ui)).not.toContain('● rec');
  expect(frame(ui)).not.toContain('the dictation door failed.');
  expect(ops).toEqual(['start#1', 'stop#2']);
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

test('while the microphone holds the keyboard every other key is swallowed, and esc stops and keeps', async () => {
  const shove: { push: ((text: string) => void) | null } = { push: null };
  const ops: string[] = [];
  const ui = await bootApp(new ScriptedModel(), 110, 30, undefined, {}, { brainClient: dictationDoor(shove, [{ ok: true }], ops) });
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
  // Esc stops the run and KEEPS the take — the person's stop reflex: the stop
  // flow runs, the final pass answers, and its transcript lands editable. Never
  // a discard.
  await ui.press('escape');
  await settle();
  expect(frame(ui)).toContain('❯ say: spoken words');
  expect(frame(ui)).not.toContain('● rec');
  expect(ops).toEqual(['start', 'stop']);
  // The field keeps its keys after the landing: the transcript is editable text.
  await ui.type(' done');
  expect(frame(ui)).toContain('❯ say: spoken words done');
  ui.app.unmount();
});

test('the recording strip names both keys as the stop, and never reads Esc as a cancel', async () => {
  const shove: { push: ((text: string) => void) | null } = { push: null };
  const ui = await bootApp(new ScriptedModel(), 110, 30, undefined, {}, { brainClient: dictationDoor(shove) });
  await ui.press('F');
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  // The recording strip's keys: ⏎ and Esc do the same thing (stop and keep the
  // take), so the hint says one stop for the pair and Esc is never drawn as a
  // cancel — the wait's Esc is the only discard, and the strip may not lie
  // about it.
  expect(frame(ui)).toContain('● rec 0:0');
  expect(frame(ui)).toContain('⏎/Esc stop');
  expect(frame(ui)).not.toContain('Esc cancel');
  ui.app.unmount();
});

// A door whose stop answer waits for the test: the run starts, the partials
// land, and the stop's final is held — the transcribing wait the wait-Esc pin
// needs. The cancel answers at once.
const heldStopDoor = (shove: { push: ((text: string) => void) | null }, ops: string[], held: { release: () => void }) => (local: BrainClient): BrainClient => {
  const listeners = new Set<(ev: BrainEvent) => void>();
  const fake = Object.create(local) as BrainClient;
  (fake as unknown as Record<string, unknown>).events = (fn: (ev: BrainEvent) => void) => {
    listeners.add(fn);
    const off = local.events(fn);
    return () => { listeners.delete(fn); off(); };
  };
  (fake as unknown as Record<string, unknown>).dictate = async (action: 'start' | 'stop' | 'cancel'): Promise<DictateAnswer> => {
    ops.push(action);
    if (action === 'start') return { ok: true };
    if (action === 'stop') {
      await new Promise<void>((r) => { held.release = r; });
      return { ok: true, text: 'spoken words' };
    }
    return { ok: true };
  };
  shove.push = (text: string) => { for (const fn of [...listeners]) fn({ type: 'dictatePartial', request: 'r1', text }); };
  return fake;
};

test('esc during the transcribing wait discards: the span leaves, the cancel goes out, the late final lands nowhere', async () => {
  const shove: { push: ((text: string) => void) | null } = { push: null };
  const ops: string[] = [];
  const held: { release: () => void } = { release: () => {} };
  const ui = await bootApp(new ScriptedModel(), 110, 30, undefined, {}, { brainClient: heldStopDoor(shove, ops, held) });
  await ui.press('F');
  await ui.type('say: ');
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  shove.push!('spoken');
  await settle();
  expect(frame(ui)).toContain('❯ say: spoken');
  // The stop ask: the transcribing wait, the span still owned.
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  expect(frame(ui)).toContain('transcribing');
  // Esc in the wait is the discard: the span's text leaves the field, the
  // cancel op goes out, and nothing else moves — no note stands.
  await ui.press('escape');
  await settle();
  expect(frame(ui)).toContain('❯ say: ');
  expect(frame(ui)).not.toContain('say: spoken');
  expect(frame(ui)).not.toContain('● rec');
  expect(frame(ui)).not.toContain('transcribing');
  expect(ops).toEqual(['start', 'stop', 'cancel']);
  // The held stop answer lands after the cancel: a late final settles nothing,
  // and the field it would have spoken into keeps the person's text.
  held.release();
  await settle();
  expect(frame(ui)).toContain('❯ say: ');
  expect(frame(ui)).not.toContain('spoken words');
  // The field keeps its keys after the discard.
  await ui.type('done');
  expect(frame(ui)).toContain('❯ say: done');
  ui.app.unmount();
});

// ── The conversation switch under a live run. The chat holds every key while the
// microphone has it, but a switch can already be in flight when the run starts (the
// ask rides to the brain while the field is back on screen) — and the switch then
// lands under a live run. The run ends there: the phase settles to idle, the cancel
// op goes out, and the new conversation's field is byte-identical to what the person
// had — the span belonged to the field the run spoke into, never to the new draft.

test('a switch landing under a live run abandons it: the cancel goes out, the other draft stands byte-identical', async () => {
  const shove: { push: ((text: string) => void) | null } = { push: null };
  const ops: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  // The picker lists written sessions: one turn gives the first session its id and
  // its file, so the switch below has a row to ⏎.
  const model = new ScriptedModel();
  model.script([{ text: 'first answer.' }]);
  const ui = await bootApp(model, 110, 30, undefined, {}, {
    brainClient: (local) => gatedOpenSession(gate)(dictationDoor(shove, [{ ok: true }], ops)(local)),
  });
  await ui.press('F');
  await ui.type('first question');
  await ui.press('return');
  await settleUntil(() => frame(ui).includes('first answer.'));
  await settle(10);
  // The draft is long on purpose: the live span below is born at the fresh
  // conversation's cursor 0, inside this draft's range, so a release splice against
  // it would cut bytes out of its head.
  await ui.type('the other conversation draft');
  // The picker's Ctrl+N starts a fresh conversation and parks this one with its
  // draft — no typing into a field that holds it.
  await ui.backend.press({ name: 's', ctrl: true });
  await settle();
  await ui.backend.press({ name: 'n', ctrl: true });
  await settle(6);
  expect(frame(ui)).not.toContain('the other conversation draft');
  // Then the picker ⏎s the parked session: the door holds that answer — the switch
  // is in flight while the fresh conversation's empty field is back on screen.
  await ui.backend.press({ name: 's', ctrl: true });
  await settle();
  await ui.press('return');
  await settle(4);
  // The run starts inside the switch's window, on the empty field.
  await ui.backend.press({ name: 'l', ctrl: true });
  await settle();
  expect(frame(ui)).toContain('● rec 0:0');
  shove.push!('spoken');
  await settle();
  expect(frame(ui)).toContain('❯ spoken');
  // The switch lands: the run ends, the mic is told to drop, and the parked
  // session's own draft fills the field untouched.
  release();
  await settle();
  expect(ops).toContain('cancel');
  expect(ops).not.toContain('stop');
  const f = frame(ui);
  // The hole a field-carrying cancel would cut: the span [0, 6) of the new draft —
  // its head gone, the field row reading `❯ her conversation draft`. The field's own
  // row carries the draft whole, byte for byte.
  expect(fieldRow(f)).toContain('❯ the other conversation draft');
  expect(fieldRow(f)).not.toContain('spoken');
  // No partial text rode the switch, and the run's clock is gone.
  expect(f).not.toContain('spoken');
  expect(f).not.toContain('● rec');
  // A straggling partial settles nothing: the draft stands as it stood.
  shove.push!('more words');
  await settle();
  expect(fieldRow(frame(ui))).toContain('❯ the other conversation draft');
  expect(frame(ui)).not.toContain('more words');
  ui.app.unmount();
});
