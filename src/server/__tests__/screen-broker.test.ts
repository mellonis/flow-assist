// The brain-side half of `openScreen` (src/server/screen-broker.ts): a push to the
// client that draws the screens, an answer carrying the CLIENT'S OWN words, and a
// truthful refusal when no client is there. A request id keeps one client's answer from
// settling another request; a stale answer is dropped.
import { afterEach, expect, test } from 'bun:test';
import { refreshSecrets, setSecretsEnv } from '../../assistant/secrets.ts';
import { restoreSecretsEnv } from '../../__tests__/helpers/scripted.ts';
import type { WorkOwner } from '../../runtime/background-work.ts';
import type { ScreenResult } from '../../runtime/screens.ts';
import { createScreenBroker } from '../screen-broker.ts';

type Owner = WorkOwner;
const owner: Owner = { attached: true, kind: 'session', key: 'desk', closed: false };
const idOf = (o: WorkOwner) => (o as Owner).key;

afterEach(() => { restoreSecretsEnv(); refreshSecrets(undefined); });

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

test('a client that never answers gives the brain no verdict — the words name the screen and claim nothing', async () => {
  const broker = createScreenBroker({ clients: () => 1, idOf, push: () => {}, waitMs: 20 });
  const result = await broker.request(owner, 'notes:board', {});
  expect(result.ok).toBe(false);
  // Silence is not a verdict: the words name which screen and whose face owns it, and
  // claim neither "opened" nor "not opened" — the client may have taken the screen and
  // simply not answered (a twin's hook returning nothing gives its loader no verdict).
  expect(result.text).toBe('No verdict on notes:board: the client that draws the screen did not answer in time — its face owns that screen, and the brain claims nothing about whether it opened.');
  expect(result.text.startsWith('Opened')).toBe(false);
  expect(result.text.startsWith('Not opened')).toBe(false);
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

// The daemon's own skip, said under the broker's refusals (the words helper beside them):
// a plugin the daemon's loader skipped at boot is named with the loader's own reason and
// the one fix. A name no skip explains keeps the texts byte for byte.
const skipAt = '2026-12-05T11:43:00.000Z';
const at = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const skips = { startedAt: skipAt, skipped: new Map([['slothp', 'incompatible: built for host API 3']]) };
const slothpCoach = `slothp is not loaded — skipped at ${at(skipAt)}: incompatible: built for host API 3. Ask the person to run \`serve --restart\` — a restart ends the work the daemon holds.`;

test('a refusal for a plugin the daemon skipped names the daemon\'s own reason and the fix', async () => {
  const noClient = createScreenBroker({ clients: () => 0, idOf, push: () => {}, skips });
  const first = await noClient.request(owner, 'slothp:board', {});
  expect(first.ok).toBe(false);
  expect(first.text).toBe(`Not opened: the client is not reachable — no window is attached to the brain.\n${slothpCoach}`);

  const noAnswer = createScreenBroker({ clients: () => 1, idOf, push: () => {}, waitMs: 20, skips });
  const second = await noAnswer.request(owner, 'slothp:board', {});
  expect(second.ok).toBe(false);
  expect(second.text).toBe(`No verdict on slothp:board: the client that draws the screen did not answer in time — its face owns that screen, and the brain claims nothing about whether it opened.\n${slothpCoach}`);
});

test('a refusal for a name no skip explains, and one where the daemon kept no facts, change nothing', async () => {
  const broker = createScreenBroker({ clients: () => 0, idOf, push: () => {}, skips });
  const result = await broker.request(owner, 'notes:board', {});
  expect(result.text).toBe('Not opened: the client is not reachable — no window is attached to the brain.');

  // The no-verdict words, with facts present and no skip for the name: byte-unchanged too.
  const noAnswer = createScreenBroker({ clients: () => 1, idOf, push: () => {}, waitMs: 20, skips });
  const timeout = await noAnswer.request(owner, 'notes:board', {});
  expect(timeout.text).toBe('No verdict on notes:board: the client that draws the screen did not answer in time — its face owns that screen, and the brain claims nothing about whether it opened.');

  const silent = createScreenBroker({ clients: () => 0, idOf, push: () => {} });
  const without = await silent.request(owner, 'slothp:board', {});
  expect(without.text).toBe('Not opened: the client is not reachable — no window is attached to the brain.');
});
