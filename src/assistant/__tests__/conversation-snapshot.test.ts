import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Conversation } from '../conversation.ts';
import { SESSION_VERSION, loadSession, newSessionId, projectHome, saveSession, sessionFingerprint, type Session } from '../sessions.ts';
import { settleUntil } from '../../__tests__/helpers/settle-until.ts';
import { fakeDeps } from './conversation-deps.ts';

test('the snapshot is one object until something drawn changes, and a change tells the subscriber at once', () => {
  const c = new Conversation(fakeDeps());
  let heard = 0;
  const off = c.subscribe(() => { heard++; });
  const a = c.getSnapshot();
  expect(c.getSnapshot()).toBe(a);
  c.setToolLabel('⚙ x…');
  expect(heard).toBe(1);                 // synchronously, not in a microtask
  const b = c.getSnapshot();
  expect(b).not.toBe(a);
  expect(b.activity.label).toBe('⚙ x…');
  c.setToolLabel('⚙ x…');                // the same value: nothing to draw
  expect(heard).toBe(1);
  expect(c.getSnapshot()).toBe(b);
  c.setRows((cur) => [...cur, { role: 'note', content: 'n' }]);
  c.setRows((cur) => cur);               // an updater that changes nothing
  expect(heard).toBe(2);
  const list = c.getSnapshot().messages;
  c.setToolLabel('⚙ y…');                // a new snapshot around the SAME list: the rows' memo holds
  expect(heard).toBe(3);
  expect(c.getSnapshot().messages).toBe(list);
  off();
  c.setToolLabel('');
  expect(heard).toBe(3);                 // unsubscribed: not told
});

test('the model reads the list as the chat drew it, or the list itself with no chat', () => {
  const c = new Conversation(fakeDeps());
  c.setRows([{ role: 'user', content: 'a' }]);
  expect(c.rows()).toBe(c.messages);
  const drawn = c.messages;
  c.drawnRows = drawn;
  c.setRows((cur) => [...cur, { role: 'note', content: 'b' }]);
  expect(c.rows()).toBe(drawn);
});

const macrotasks = async (n: number) => { for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r)); };

test('while a turn runs, its changes are told once per macrotask, and a change told at once carries them', async () => {
  const c = new Conversation(fakeDeps());
  let heard = 0;
  c.subscribe(() => { heard++; });
  c.inTurn = true;
  for (let i = 0; i < 5; i++) c.setRows((cur) => [...cur, { role: 'assistant', content: `d${i}` }]);
  c.setPhase('writing');
  expect(heard).toBe(0);
  expect(c.getSnapshot().messages).toHaveLength(5);   // the snapshot itself moved at once
  await macrotasks(3);
  expect(heard).toBe(1);
  // A delta, then the busy mark: the mark is told at once, the delta with it, and the
  // waiting telling finds nothing left.
  c.setRows((cur) => [...cur, { role: 'assistant', content: 'd5' }]);
  c.setBusyDrawn(true);
  expect(heard).toBe(2);
  await macrotasks(3);
  expect(heard).toBe(2);
  // Outside a turn every change is told at once.
  c.inTurn = false;
  c.setPhase('thinking');
  expect(heard).toBe(3);
});

test('a telling at once disarms the deferred one waiting, so a later change is not told early', async () => {
  const c = new Conversation(fakeDeps());
  let heard = 0;
  c.subscribe(() => { heard++; });
  c.inTurn = true;
  c.setRows((cur) => [...cur, { role: 'assistant', content: 'a' }]);
  await macrotasks(1);                   // its telling is one step from firing
  c.setBusyDrawn(true);                  // told at once, 'a' with it
  expect(heard).toBe(1);
  c.setRows((cur) => [...cur, { role: 'assistant', content: 'b' }]);
  await macrotasks(1);                   // the first telling's second step: disarmed
  expect(heard).toBe(1);
  await macrotasks(2);
  expect(heard).toBe(2);
});

// The held text the restored note says, byte for byte (src/assistant/auto.ts `autoRestored`).
const HELD_NOTE = 'auto: writes (held: mcp skill) — restored with this session';

test('the snapshot carries the hold: a loaded MCP-served skill in the history holds it, a /clear drops it, a /resume brings it back and a compaction that drops the skill does too', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-snap-')));
  const compact = (async () => ({ summary: 'the handoff' })) as never;
  const now = new Date().toISOString();
  const session: Session = {
    version: SESSION_VERSION, id: newSessionId(), title: 'kept', createdAt: now, updatedAt: now,
    messages: [{ role: 'user', content: 'use it' }, { role: 'assistant', content: 'ok', duration: 5 }],
    api: [
      { role: 'user', content: 'use it', skill: 'mcp/webstorm/acme/x' },
      { role: 'assistant', content: 'ok' },
    ],
    summary: '', plan: [], usage: null, prompts: [], draft: '', autoMode: 'all',
  };
  const home = projectHome(dir, null);
  saveSession(home, session);
  const deps = (): ReturnType<typeof fakeDeps> => fakeDeps({ sessionsDir: () => dir, compact });
  const c = new Conversation(deps());
  c.applySession(session, sessionFingerprint(home, session.id), home);
  expect(c.autoHeldNow()).toBe(true);
  expect(c.getSnapshot().autoHeld).toBe(true);
  // `/clear` closes the conversation and opens a fresh one: nothing in its history holds it.
  c.close('clear');
  const fresh = new Conversation(deps());
  fresh.startFresh();
  expect(fresh.autoHeldNow()).toBe(false);
  expect(fresh.getSnapshot().autoHeld).toBe(false);
  // `/resume` opens the saved session again: its history holds the skill, and the
  // restored note says the mode is held.
  const loaded = loadSession(home, session.id)!;
  expect(loaded.api).toHaveLength(2);
  const back = Conversation.restore(deps(), loaded, sessionFingerprint(home, session.id), home);
  expect(back.getSnapshot().autoHeld).toBe(true);
  expect(back.rows().map((m) => String(m.content))).toContain(HELD_NOTE);
  // A compaction replaces the model's history: the skill's text is gone, the hold with it.
  back.compact();
  await settleUntil(() => back.api.length === 0 && !back.busy);
  expect(back.autoHeldNow()).toBe(false);
  expect(back.getSnapshot().autoHeld).toBe(false);
});
