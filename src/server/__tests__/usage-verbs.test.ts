// The `/usage` verb on the daemon — the person's report body, composed where the session's
// usage home is. Every line the reply carries is the host's own
// (`src/assistant/usage-command.ts`, the home the chat's own `/usage` speaks from): the
// live line over the report's three tables, or the day × model block alone under `export`,
// the rows cut at a wall clock and widened to every home by the words after `/usage`. What
// is pinned here is that body byte for byte — the sentences and the table shapes are
// literal — and that the reply's `lines` are the body cut at its newlines, so a face draws
// rows identical to the chat's note. Read-only: a call runs no turn, and what it writes is
// the report's own lazy backfill at most. The day's OWN cell is the wall clock's and is
// pinned where the bucket lives (`usage-report.test.ts`); here it is a date or nothing.
import { afterEach, expect, test } from 'bun:test';
import path from 'node:path';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import type { Conversation } from '../../assistant/conversation.ts';
import { usageLiveLine, usageNoHome, usageReply } from '../../assistant/usage-command.ts';
import { recordUsage } from '../../assistant/usage-recorder.ts';
import type { UsageRadius } from '../../assistant/usage-recorder.ts';
import { LocalBrainClient } from '../local.ts';

const brains: Brain[] = [];
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
});

// A brain on the rig's host — its scripted model, its config and services, its own
// sessions directory — and the client a face would drive it through, over one fresh
// conversation. The session gets its id (and its usage home) at its first save, as every
// session does.
async function clientOn() {
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const rig = conversationRig(model);
  const brain = createBrain({
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    notify: () => {},
    sessionsDir: () => rig.sessionsDir,
    canAsk: true,
    exitHook: false,
  });
  brains.push(brain);
  const client = new LocalBrainClient(brain);
  const conv = brain.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
  const [info] = client.snapshot().conversations;
  // The session gets its id — and its usage home — when it first has something to keep
  // (its first save's own step), never before.
  conv.ensureSessionId();
  return { rig, brain, client, conv, id: info!.id };
}

// The table's row shapes, cell for cell — the day's own cell is a date here, the one
// field the wall clock owns.
const HEADER = ['|  | prompt | output | cache read | cache write | hit rate |', '|---|---|---|---|---|---|'];
const DAY_ROW = /^\| \d{4}-\d{2}-\d{2} \| 100 \| 20 \| 60 \| 10 \| 60% \|$/;
const DAY_MODEL_ROW = /^\| \d{4}-\d{2}-\d{2} \| model-a \| 100 \| 20 \| 60 \| 10 \| 60% \|$/;

test("the body's words are the host's own: the live line and the no-home sentence, exactly", () => {
  expect(usageNoHome).toBe('no usage home known yet');
  expect(usageLiveLine({ promptTokens: 120, completionTokens: 30 }, 0.6, 1200)).toBe(
    'this session: 120 prompt + 30 completion tokens; cache hit rate 60%; context 1200 used');
  expect(usageLiveLine(null, null, 0)).toBe(
    'this session: no tokens reported yet; cache hit rate no cache reported; context 0 used');
  expect(usageLiveLine({ promptTokens: 40, completionTokens: 10 }, null, 999)).toBe(
    'this session: 40 prompt + 10 completion tokens; cache hit rate no cache reported; context 999 used');
  // The rate rounds at the sentence, never imprecise digits.
  expect(usageLiveLine({ promptTokens: 3, completionTokens: 1 }, 2 / 3, 7)).toBe(
    'this session: 3 prompt + 1 completion tokens; cache hit rate 67%; context 7 used');
  // A session the recorder holds only as coarse turn totals says so — never split
  // into buckets it never reported.
  expect(usageLiveLine({ coarse: 3412 }, 0.5, 3)).toBe(
    'this session: 3412 tokens (coarse); cache hit rate 50%; context 3 used');
});

test("the body is the chat's own note over the three tables — and the reply's lines are that body cut at its newlines", async () => {
  const { client, conv, id } = await clientOn();
  // One model call's row as `recordUsage` writes it: prompt 100 = 30 input + 60 cache
  // read + 10 cache write, of which the cache's share is 60%.
  const radius = conv.usageRadius('turn')!;
  const at = new Date().toISOString();
  recordUsage(radius, at, 'model-a', { promptTokens: 100, completionTokens: 20, cachedTokens: 60, cacheWriteTokens: 10 });
  const body = await client.usage(id, '');
  // One assembly, two shapings: what a face draws as rows is what the note holds.
  const reply = usageReply(body);
  expect(reply.value).toBe(body);
  expect(reply.lines.join('\n')).toBe(body);
  const lines = reply.lines;
  // The live line first — the session's own rows summed (the by-session row below
  // agrees, cell for cell) — then the three tables in their order: by day, by session,
  // by model — each its own header.
  expect(lines[0]).toStartWith('this session: 100 prompt + 20 completion tokens; cache hit rate 60%; context ');
  expect(lines[0]).toEndWith(' used');
  expect(lines.slice(1, 3)).toEqual(['', 'by day']);
  expect(lines.slice(3, 5)).toEqual(HEADER);
  expect(lines[5]).toMatch(DAY_ROW);
  expect(lines.slice(6, 8)).toEqual(['', 'by session']);
  expect(lines.slice(8, 10)).toEqual(HEADER);
  expect(lines[10]!).toBe(`| ${conv.sessionId} | 100 | 20 | 60 | 10 | 60% |`);
  expect(lines.slice(11, 13)).toEqual(['', 'by model']);
  expect(lines.slice(13, 15)).toEqual(HEADER);
  expect(lines[15]!).toBe('| model-a | 100 | 20 | 60 | 10 | 60% |');
  // The words that pin what the columns mean sit under the tables, a paragraph of
  // their own.
  expect(lines.slice(16)).toEqual([
    '',
    'prompt is everything a call sent — cache read and cache write are parts of it (prompt less cache read and cache write is the uncached input, never negative); hit rate is cache read ÷ prompt, over the calls that reported cache figures (— where none did, never a zero)',
  ]);
});

test("`export` answers the day × model block alone — the report's own table shape, no live line", async () => {
  const { client, conv, id } = await clientOn();
  const radius = conv.usageRadius('turn')!;
  recordUsage(radius, new Date().toISOString(), 'model-a', { promptTokens: 100, completionTokens: 20, cachedTokens: 60, cacheWriteTokens: 10 });
  const body = await client.usage(id, 'export');
  const lines = usageReply(body).lines;
  expect(lines.slice(0, 2)).toEqual(['| day | model | prompt | output | cache read | cache write | hit rate |', '|---|---|---|---|---|---|---|']);
  expect(lines[2]).toMatch(DAY_MODEL_ROW);
  expect(body).toContain('peak day: 100; median day: 100');
  expect(body).toContain('model-a: hit rate 60% — of 1 detailed calls');
  // The export block is the block alone: the chat copies it, and no live line rides it.
  expect(body).not.toContain('this session:');
});

test('the words after /usage cut the rows at a wall clock and widen them to every home', async () => {
  const { rig, client, conv, id } = await clientOn();
  const radius = conv.usageRadius('turn')!;
  recordUsage(radius, new Date(Date.now() - 3_600_000).toISOString(), 'model-a', { promptTokens: 100, completionTokens: 20, cachedTokens: 60, cacheWriteTokens: 10 });
  // A provider that reports no cache figures at all: its rows hold none, and its
  // rate says `—` — never a zero.
  recordUsage(radius, '2026-01-01T12:00:00.000Z', 'model-b', { promptTokens: 7, completionTokens: 3 });
  // A row in ANOTHER home: visible only where `all` widens the report.
  const other: UsageRadius = { home: path.join(rig.sessionsDir!, 'other-project'), sessionId: 'elsewhere', rootSessionId: 'elsewhere', source: 'turn' };
  recordUsage(other, new Date().toISOString(), 'model-c', { promptTokens: 5, completionTokens: 5 });
  expect(await client.usage(id, '')).toContain('| model-b | 7 | 3 | 0 | 0 | — |');
  expect(await client.usage(id, '')).not.toContain('model-c');
  // `days:N` / `since:` keep the rows at the wall clock's word and drop the rest whole.
  const recent = await client.usage(id, 'days:2');
  expect(recent).toContain('| model-a |');
  expect(recent).not.toContain('model-b');
  const since = await client.usage(id, 'since:2026-06-01');
  expect(since).toContain('| model-a |');
  expect(since).not.toContain('model-b');
  // `all` walks every home under the sessions root.
  const all = await client.usage(id, 'all');
  expect(all).toContain('| model-c | 5 | 5 | 0 | 0 | — |');
});

test('a refusal is the family’s own voice: an id that names no live conversation', async () => {
  const { client } = await clientOn();
  await expect(client.usage('nope', '')).rejects.toThrow('usage: no live conversation nope');
  await expect(client.usage('', '')).rejects.toThrow('usage: an id is required');
});
