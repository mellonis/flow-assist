// The lost-brain contract as the chat draws it: the standing line, the refused message
// whose text stays in the field, and the answer a loss cut off. The client under the
// chat is a scripted one whose connection the test moves; every other call is the real
// in-process client, so the screen is the one the flip will draw through.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { agentTrustPath } from '../assistant/agent-trust';
import { BRAIN_GONE, BRAIN_REFUSED, INTERRUPTED, interruptedRows } from '../assistant/brain-lost';
import { hostStateDir } from '../config/load';
import { ScriptedModel, bootApp, settle, settleUntil } from './helpers/scripted';
import type { BrainClient, BrainEvent, ConnectionState } from '../server/protocol';

afterEach(() => {
  fs.rmSync(path.join(hostStateDir(), 'skills'), { recursive: true, force: true });
  fs.rmSync(agentTrustPath(), { force: true });
});

// A client with the same surface, whose connection the test moves: the daemon's own `up`
// and the socket's own `down` are what the chat hears in the flip.
function connectionStub(inner: BrainClient) {
  let state: ConnectionState = 'up';
  const listeners = new Set<(ev: BrainEvent) => void>();
  // Every screen the chat re-asserts after a connection comes back: a flapped socket must
  // claim its presence again, not keep drawing a conversation the daemon no longer sees.
  const shows: Array<{ id: string; end?: boolean }> = [];
  const client = new Proxy(inner, {
    get(target, prop: string | symbol, receiver) {
      if (prop === 'connection') return state;
      if (prop === 'events') {
        return (fn: (ev: BrainEvent) => void) => {
          listeners.add(fn);
          return () => { listeners.delete(fn); };
        };
      }
      if (prop === 'show') {
        return (id: string, opts?: { end?: boolean }) => {
          shows.push({ id, ...(opts?.end !== undefined ? { end: opts.end } : {}) });
          return inner.show(id, opts);
        };
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  }) as BrainClient;
  return {
    client,
    shows,
    set(next: ConnectionState) {
      state = next;
      const ev: BrainEvent = next === 'up'
        ? { type: 'up' }
        : next === 'down'
          ? { type: 'down' }
          : { type: 'refused', dialect: next.slice('refused('.length, -1) };
      for (const fn of [...listeners]) fn(ev);
    },
  };
}

const counted = (frame: string, line: string): number => frame.split(line).length - 1;

test('a client whose socket drops draws the standing line and refuses ⏎ with the text kept in the field', async () => {
  const model = new ScriptedModel();
  let control: ReturnType<typeof connectionStub> | null = null;
  const ui = await bootApp(model, 100, 30, undefined, {}, {
    brainClient: (local) => (control = connectionStub(local)).client,
  });
  await ui.press('F');

  control!.set('down');
  await settle();
  expect(ui.backend.lastFrame).toContain(BRAIN_GONE);

  const typed = 'a question the brain never hears';
  await ui.type(typed);
  await ui.press('return');
  await settle();

  // ONE line — the standing line is the refusal, not a second copy in the field's place.
  expect(counted(ui.backend.lastFrame, BRAIN_GONE)).toBe(1);
  // The text is still the FIELD's: a character typed now lands on the same line. A sent
  // user row would have emptied the field and the next key would start a new one.
  await ui.type('!');
  await settle();
  expect(ui.backend.lastFrame).toContain(`❯ ${typed}!`);
  // And no local turn began: the separate claim the field text cannot carry.
  expect(model.requests).toHaveLength(0);

  // A return says the line goes; the text the person kept is still theirs.
  control!.set('up');
  await settle();
  expect(ui.backend.lastFrame).not.toContain(BRAIN_GONE);
  expect(ui.backend.lastFrame).toContain(`❯ ${typed}!`);
  await ui.close();
});

test('an answer interrupted by a lost brain is marked interrupted — the brain is gone', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Looking, ' }, { hold: true }, { text: 'the rest of it.' }]);
  let control: ReturnType<typeof connectionStub> | null = null;
  const ui = await bootApp(model, 100, 30, undefined, {}, {
    brainClient: (local) => (control = connectionStub(local)).client,
  });
  await ui.press('F');
  await ui.type('begin');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Looking'));

  control!.set('down');
  await settle();
  expect(counted(ui.backend.lastFrame, INTERRUPTED)).toBe(1);
  // What IS there: the answer's streamed head stays where it was drawn.
  expect(ui.backend.lastFrame).toContain('Looking,');
  await ui.close();
});

test('a refused wire is drawn and refuses ⏎, never used', async () => {
  const model = new ScriptedModel();
  let control: ReturnType<typeof connectionStub> | null = null;
  const ui = await bootApp(model, 100, 30, undefined, {}, {
    brainClient: (local) => (control = connectionStub(local)).client,
  });
  await ui.press('F');

  control!.set('refused(2)');
  await settle();
  expect(ui.backend.lastFrame).toContain(BRAIN_REFUSED);

  const typed = 'never into another wire';
  await ui.type(typed);
  await ui.press('return');
  await settle();
  expect(ui.backend.lastFrame).toContain(BRAIN_REFUSED);
  expect(counted(ui.backend.lastFrame, BRAIN_REFUSED)).toBe(1);
  expect(ui.backend.lastFrame).toContain(`❯ ${typed}`);
  expect(model.requests).toHaveLength(0);
  await ui.close();
});

test('a message typed while the brain is gone and a turn is running is refused, not queued', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Looking, ' }, { hold: true }, { text: 'the rest.' }], [{ text: 'a second turn' }]);
  let control: ReturnType<typeof connectionStub> | null = null;
  const ui = await bootApp(model, 100, 30, undefined, {}, {
    brainClient: (local) => (control = connectionStub(local)).client,
  });
  await ui.press('F');
  await ui.type('first');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Looking'));

  control!.set('down');
  await settle();
  const typed = 'refused, not queued';
  await ui.type(typed);
  await ui.press('return');
  await settle();
  expect(ui.backend.lastFrame).toContain(`❯ ${typed}`);

  // The run continues on the brain (the fake only moved the client's connection); a
  // queued message would reach the model as a second turn. Nothing was queued.
  model.release();
  await settle(20);
  expect(model.requests).toHaveLength(1);
  expect(ui.backend.lastFrame).toContain(`❯ ${typed}`);
  await ui.close();
});

test('/skill keeps the dictated lost-brain line instead of its own send refusal', async () => {
  fs.mkdirSync(path.join(hostStateDir(), 'skills', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(hostStateDir(), 'skills', 'demo', 'SKILL.md'), '---\ndescription: demonstration\n---\nbody\n');
  const model = new ScriptedModel();
  let control: ReturnType<typeof connectionStub> | null = null;
  const ui = await bootApp(model, 100, 30, undefined, {}, {
    brainClient: (local) => (control = connectionStub(local)).client,
  });
  await ui.press('F');
  control!.set('down');
  await settle();

  await ui.type('/skill demo');
  await ui.press('return');
  await settle();
  expect(ui.backend.lastFrame).toContain(BRAIN_GONE);
  expect(ui.backend.lastFrame).not.toContain('the send did not take');
  expect(model.requests).toHaveLength(0);
  await ui.close();
});

test('a client whose socket flaps re-asserts the screen it draws', async () => {
  const model = new ScriptedModel();
  let control: ReturnType<typeof connectionStub> | null = null;
  const ui = await bootApp(model, 100, 30, undefined, {}, {
    brainClient: (local) => (control = connectionStub(local)).client,
  });
  await ui.press('F');
  await settle();
  // The chat claimed its screen on the way up.
  const claimed = control!.shows.length;
  expect(claimed).toBeGreaterThan(0);

  control!.set('down');
  await settle();
  control!.set('up');
  await settle();

  // A reconnected client re-claims its presence: the daemon cleared it when the socket
  // flapped, so a present-but-idle person would otherwise lose the wheel.
  expect(control!.shows.length).toBeGreaterThan(claimed);
  await ui.close();
});

test('a turn before its first token leaves the finished answer unmarked', () => {
  const rows = [
    { role: 'user', content: 'first' },
    { role: 'assistant', content: 'finished' },
    { role: 'user', content: 'second' },
  ];
  expect(interruptedRows('down', 'turn', rows)).toBe(rows);
});

test('a shell run does not mark the answer above it', () => {
  const rows = [
    { role: 'user', content: 'run it' },
    { role: 'assistant', content: 'the answer' },
  ];
  expect(interruptedRows('down', 'shell', rows)).toBe(rows);
});

test('an answer under a lost turn is the one marked', () => {
  const rows = [
    { role: 'user', content: 'go' },
    { role: 'assistant', content: 'cut off' },
  ];
  expect(interruptedRows('down', 'turn', rows)).toMatchObject([
    { role: 'user' },
    { role: 'assistant', interrupted: true },
  ]);
});
