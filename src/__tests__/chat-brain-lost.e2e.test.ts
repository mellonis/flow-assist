// The lost-brain contract as the chat draws it: the standing line, the refused message
// whose text stays in the field, and the answer a loss cut off. The client under the
// chat is a scripted one whose connection the test moves; every other call is the real
// in-process client, so the screen is the one the flip will draw through.
import { expect, test } from 'bun:test';
import { ScriptedModel, bootApp, settle, settleUntil } from './helpers/scripted';
import type { BrainClient, BrainEvent, ConnectionState } from '../server/protocol';

// A client with the same surface, whose connection the test moves: the daemon's own `up`
// and the socket's own `down` are what the chat hears in the flip.
function connectionStub(inner: BrainClient) {
  let state: ConnectionState = 'up';
  const listeners = new Set<(ev: BrainEvent) => void>();
  const client = new Proxy(inner, {
    get(target, prop: string | symbol, receiver) {
      if (prop === 'connection') return state;
      if (prop === 'events') {
        return (fn: (ev: BrainEvent) => void) => {
          listeners.add(fn);
          return () => { listeners.delete(fn); };
        };
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  }) as BrainClient;
  return {
    client,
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

test('a client whose socket drops draws the standing line and refuses ⏎ with the text kept in the field', async () => {
  const model = new ScriptedModel();
  let control: ReturnType<typeof connectionStub> | null = null;
  const ui = await bootApp(model, 100, 30, undefined, {}, {
    brainClient: (local) => (control = connectionStub(local)).client,
  });
  await ui.press('F');

  control!.set('down');
  await settle();
  expect(ui.backend.lastFrame).toContain('the brain is gone — flow-assist serve -d');

  const typed = 'a question the brain never hears';
  await ui.type(typed);
  await ui.press('return');
  await settle();

  // ONE line, and the message is still the field's: no local turn began.
  expect(ui.backend.lastFrame).toContain('the brain is gone — flow-assist serve -d');
  expect(ui.backend.lastFrame).toContain(`❯ ${typed}`);
  expect(model.requests).toHaveLength(0);

  // A return says the line goes; the text the person kept is still theirs.
  control!.set('up');
  await settle();
  expect(ui.backend.lastFrame).not.toContain('the brain is gone — flow-assist serve -d');
  expect(ui.backend.lastFrame).toContain(`❯ ${typed}`);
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
  expect(ui.backend.lastFrame).toContain('interrupted — the brain is gone');
  // The brain's truth is unknown, not invented: no outcome is claimed for the turn.
  expect(ui.backend.lastFrame).not.toContain('the rest of it.');
  await ui.close();
});
