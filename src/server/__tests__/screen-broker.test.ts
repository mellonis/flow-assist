// The brain-side half of `openScreen` (src/server/screen-broker.ts): a push to the
// client that draws the screens, an answer carrying the CLIENT'S OWN words, and a
// truthful refusal when no client is there. A request id keeps one client's answer from
// settling another request; a stale answer is dropped.
import { afterEach, expect, test } from 'bun:test';
import { refreshSecrets, setSecretsEnv } from '../../assistant/secrets.ts';
import type { WorkOwner } from '../../runtime/background-work.ts';
import type { ScreenResult } from '../../runtime/screens.ts';
import { createScreenBroker } from '../screen-broker.ts';

type Owner = WorkOwner & { key: string };
const owner: Owner = { attached: true, kind: 'session', key: 'desk' };
const idOf = (o: WorkOwner) => (o as Owner).key;

afterEach(() => { setSecretsEnv(null); refreshSecrets(undefined); });

test('no client attached: the model gets a refusal, never an invented opened', async () => {
  const broker = createScreenBroker({ clients: () => 0, idOf, push: () => {} });
  const result = await broker.request(owner, 'notes:board', {});
  expect(result.ok).toBe(false);
  expect(result.text).toContain('not reachable');
});

test('a client answer settles the request with its own words', async () => {
  const pushed: Array<{ type: string; id: string; request: string; plugin: string; params: Record<string, unknown> }> = [];
  const broker = createScreenBroker({ clients: () => 1, idOf, push: (ev) => pushed.push(ev) });
  const waiting = broker.request(owner, 'notes:board', { filter: 'mine' });

  expect(pushed).toHaveLength(1);
  const ev = pushed[0]!;
  expect(ev).toMatchObject({ type: 'openScreen', id: 'desk', plugin: 'notes:board', params: { filter: 'mine' } });
  expect(typeof ev.request).toBe('string');

  const clientSays = 'notes:board is not open yet: the person is typing in the chat. It opens once the chat is free.';
  expect(broker.answer('desk', ev.request, { ok: true, deferred: true, screen: 'notes:board', text: clientSays })).toBe(true);
  expect(await waiting).toEqual({ ok: true, deferred: true, screen: 'notes:board', text: clientSays });
});

test('an answer for another request or another conversation settles nothing', async () => {
  const pushed: Array<{ request: string }> = [];
  const broker = createScreenBroker({ clients: () => 1, idOf, push: (ev) => pushed.push(ev) });
  const waiting = broker.request(owner, 'notes:board', {});
  const ev = pushed[0]!;
  const result: ScreenResult = { ok: true, screen: 'notes:board', text: 'Opened notes:board.' };

  // A stale request id, and a live id answered for another conversation: both dropped.
  expect(broker.answer('desk', 'no-such-request', result)).toBe(false);
  expect(broker.answer('another-chat', ev.request, result)).toBe(false);
  // The request still waits for its own answer.
  expect(broker.answer('desk', ev.request, result)).toBe(true);
  expect(await waiting).toEqual(result);
});

test('a client that never answers is a refusal in its own words, not a wait forever', async () => {
  const broker = createScreenBroker({ clients: () => 1, idOf, push: () => {}, waitMs: 20 });
  const result = await broker.request(owner, 'notes:board', {});
  expect(result.ok).toBe(false);
  expect(result.text).toContain('did not answer');
});

test("a secret in the client's words never reaches the model", async () => {
  setSecretsEnv(() => ({ FLOW_ASSIST_TEST_TOKEN: 'sk-test-secret-1234' }));
  refreshSecrets(undefined);
  const pushed: Array<{ request: string }> = [];
  const broker = createScreenBroker({ clients: () => 1, idOf, push: (ev) => pushed.push(ev) });
  const waiting = broker.request(owner, 'notes:board', {});
  broker.answer('desk', pushed[0]!.request, { ok: true, screen: 'notes:board', text: 'Opened for sk-test-secret-1234.' });
  const result = await waiting;
  expect(result.text).not.toContain('sk-test-secret-1234');
  expect(result.text).toContain('‹secret');
});
