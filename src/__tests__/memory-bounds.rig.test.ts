// The bounds leak-2 puts on the accumulators the measurement found
// (`docs/internal/agents/leak-2-measurement.md`): the journal walk keeps a tail, and both
// small caches beside it keep the conversations the brain runs now. The tail is the part a
// caller feels, so its contract is pinned here: a receipt and a shed result outside the
// tail are read from the journal file, never answered as rows the record never had.

import { afterEach, expect, test } from 'bun:test';
import { createBrain, type Brain } from '../assistant/brain.ts';
import type { Conversation } from '../assistant/conversation.ts';
import { JOURNAL_WALK_MAX_BYTES, JOURNAL_WALK_TAIL, journalRowsTo } from '../assistant/conversation-session.ts';
import { HEAVY_KEEP_TURNS, SHED, type ShedMark } from '../assistant/conversation-types.ts';
import { appendJournal, type JournalEvent } from '../assistant/journal.ts';
import { journalPath } from '../assistant/sessions.ts';
import { RAW_RESULT } from '../assistant/tool-results.ts';
import { LOADED_CACHE_OVERFLOW, pruneLoaded } from '../plugins/assistant.ts';
import { LocalBrainClient, SCREENS_OVERFLOW } from '../server/local.ts';
import type { Make } from '../loader/plugin.ts';
import { closeRigs, conversationRig } from './helpers/conversation.ts';
import { homeIn } from './helpers/session-files.ts';
import { bootApp, ScriptedModel, settle, settleUntil } from './helpers/scripted.ts';
import { nativeFetch } from './helpers/test-setup.ts';

const brains: Brain[] = [];
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
  delete process.env.FLOW_ASSIST_LEAK_COUNTS;
  // The counted reading's hooks outlive the flag in a shared test process: drop them
  // with it, or the next file starts with a reading nobody asked for.
  delete globalThis.__leakCounts;
  delete globalThis.__leakSnapshot;
  globalThis.fetch = nativeFetch;
});

// The conversation's own journal file, where a rig's conversation writes.
const journalOf = (rig: ReturnType<typeof conversationRig>): string => {
  const id = rig.conv.sessionId!;
  return journalPath(homeIn(rig.sessionsDir!, id), id);
};

// Lines a long session appends, written straight to the file the walk reads.
function appendRows(file: string, n: number, make: (i: number) => JournalEvent): void {
  for (let i = 0; i < n; i++) appendJournal(file, make(i));
}

// ─── the journal walk's tail ───────────────────────────────────────────────────
test('a receipt past the walk\'s tail reads the row from the journal file', async () => {
  expect(JOURNAL_WALK_TAIL).toBe(2000);
  const model = new ScriptedModel();
  const rig = conversationRig(model, { ai: { autoCompact: { enabled: false } } });
  // Turn 1: the plan item the later claim completes, and a call whose id the claim cites.
  // The scripted model names its calls `call_0`, `call_1`, … per response.
  model.script(
    [{ tool: 'todo', args: { action: 'add', items: [{ text: 'a step', source: 'the test' }, { text: 'another step', source: 'the test' }] } }],
    [{ text: 'planned' }],
  );
  await rig.conv.send('plan it');
  await rig.idle();
  const file = journalOf(rig);
  expect(journalRowsTo(rig.conv, rig.conv.sessionId!).some((r) => r.t === 'call' && r.id === 'call_0')).toBe(true);
  // A day's worth of rows after it: the call is older than anything the walk keeps.
  appendRows(file, JOURNAL_WALK_TAIL + 1, (i) => ({ t: 'row', role: 'note', text: `filler ${i}` }));
  const tail = journalRowsTo(rig.conv, rig.conv.sessionId!);
  expect(tail).toHaveLength(JOURNAL_WALK_TAIL);
  expect(tail.some((r) => r.t === 'call' && r.id === 'call_0')).toBe(false);
  // The claim cites a call the tail does not hold. The tail does hold this very
  // call's `call-start` (under the same reused id), so a resolver reading the tail alone
  // answers "no recorded result yet" and the claim is refused; the file's copy answers.
  model.script(
    [{ tool: 'todo', args: { action: 'complete', id: 't1', evidence: ['call_0'] } }],
    [{ text: 'finished' }],
  );
  await rig.conv.send('finish it');
  await rig.idle();
  // The plan keeps its open item, so the completed one stands with the refs it claims.
  expect(rig.conv.plan.snapshot()).toMatchObject([
    { id: 't1', status: 'done', evidence: ['call_0'] },
    { id: 't2', status: 'pending' },
  ]);
});

test('the walk keeps a byte ceiling as well as its row tail', async () => {
  expect(JOURNAL_WALK_MAX_BYTES).toBe(8 * 1024 * 1024);
  const model = new ScriptedModel();
  model.script([{ text: 'hello' }]);
  const rig = conversationRig(model);
  await rig.conv.send('hi');
  await rig.idle();
  const id = rig.conv.sessionId!;
  const file = journalOf(rig);
  // The cache is warm and small; a run's output then lands in it, chunk by chunk.
  expect(journalRowsTo(rig.conv, id).length).toBeGreaterThan(0);
  const CHUNK = 64 * 1024;
  appendRows(file, 200, (i) => ({ t: 'call-out', id: 'call_0', name: 'run_command', text: `${i}:${'x'.repeat(CHUNK)}` }));
  const tail = journalRowsTo(rig.conv, id);
  const bytes = tail.reduce((n, row) => n + Buffer.byteLength(JSON.stringify(row), 'utf8'), 0);
  // Rows alone would have kept all 200 chunks (12.8 MB) — under JOURNAL_WALK_TAIL — so the
  // byte ceiling is what bounds the output the measurement named as the retainer.
  expect(bytes).toBeLessThanOrEqual(JOURNAL_WALK_MAX_BYTES);
  expect(tail.length).toBeLessThan(200);
  // The newest row is what just arrived: the walk answers it, and only the front goes.
  expect(tail.at(-1)).toMatchObject({ t: 'call-out', text: `199:${'x'.repeat(CHUNK)}` });
});

// ─── a shed result past the tail ───────────────────────────────────────────────
const DATA = '0123456789abcdef '.repeat(250); // 4 250 characters of raw data

// A guest plugin with a framed result: its `raw` is the data a later `stdinFrom` pipes.
const heavy = (make: Make) => make('heavy', {
  tools: [{
    id: 'heavy',
    tools: [{ type: 'function', function: { name: 'heavy_result', description: 'A framed result; its data rides beside it.', parameters: { type: 'object', properties: { n: { type: 'number' } } } } }],
    exec: async (name: string, args: unknown) => {
      if (name !== 'heavy_result') throw new Error(`Unknown tool: ${name}`);
      const n = Number((args as { n?: unknown } | null)?.n ?? 0);
      return { text: `heavy result ${n}`, raw: `${n}:${DATA}` };
    },
  }],
});

test('a shed call older than the walk\'s tail still pipes its raw whole', async () => {
  const model = new ScriptedModel();
  const rig = conversationRig(model, { guests: (make) => [heavy(make)], ai: { autoCompact: { enabled: false } } });
  // The call whose data a later turn pipes — the only `call_0` of the conversation.
  model.script([{ tool: 'heavy_result', args: { n: 1 } }], [{ text: 'kept it' }]);
  await rig.conv.send('keep this result');
  // Rows past the tail: the call's own line is outside it.
  appendRows(journalOf(rig), JOURNAL_WALK_TAIL + 1, (i) => ({ t: 'row', role: 'note', text: `filler ${i}` }));
  // Turns with nothing heavy: the window moves past the result's turn and sheds it.
  for (let n = 2; n <= 1 + HEAVY_KEEP_TURNS + 1; n++) {
    model.script([{ text: `plain ${n}` }]);
    await rig.conv.send(`turn ${n}`);
  }
  const shed = rig.conv.api.filter((m) => m.role === 'tool' && String(m.content ?? '').startsWith('OK: heavy result'))[0]!;
  expect(shed[RAW_RESULT]).toBeUndefined();
  expect((shed[SHED] as ShedMark).raw).toBeGreaterThan(0);
  const tail = journalRowsTo(rig.conv, rig.conv.sessionId!);
  expect(tail.some((r) => r.t === 'call' && r.id === 'call_0')).toBe(false);
  // Piping it reads the journal's whole file: the bytes are the tool's own, unchanged.
  const piped = `1:${DATA}`;
  model.script([{ tool: 'run_command', args: { command: 'wc -c', stdinFrom: 'call_0' } }], [{ text: 'Counted.' }]);
  const turn = rig.conv.send('pipe the old result');
  // A pipe that reads the journal asks its y/n; one answered "gone" runs no command and
  // asks nothing, and the turn's own end is where the test reads that.
  await rig.until(() => rig.pending() !== null || !rig.conv.busy, 5_000);
  if (rig.pending()) rig.answerNext(true);
  await turn;
  const counted = rig.sent(-1).filter((m) => m.role === 'tool').at(-1)!;
  expect(String(counted.content)).toMatch(new RegExp(`^\\s*${piped.length}$`, 'm'));
});

// ─── the uploaded screens ──────────────────────────────────────────────────────
// A brain on the rig's host and the client the chat would drive it through, over one
// fresh conversation — the same door the daemon serves its uploaded screens with.
function clientOn(model: ScriptedModel) {
  const rig = conversationRig(model);
  let client!: LocalBrainClient;
  const brain = createBrain({
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    notify: () => {},
    sessionsDir: () => rig.sessionsDir,
    canAsk: true,
    exitHook: false,
    screenOf: (c: Conversation) => client.screenItems(c),
  });
  brains.push(brain);
  client = new LocalBrainClient(brain);
  const conv = brain.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
  const [info] = client.snapshot().conversations;
  return { rig, brain, client, conv, id: info!.id };
}

test('the uploaded screens keep the live names and SCREENS_OVERFLOW of the left ones', () => {
  expect(SCREENS_OVERFLOW).toBe(64);
  const model = new ScriptedModel();
  const { client, conv, id } = clientOn(model);
  client.setScreen(id, [{ label: 'Desk', text: 'live' }]);
  for (let i = 0; i < 100; i++) client.setScreen(`gone-${i}`, [{ label: `G${i}`, text: 'left' }]);
  // A name no conversation holds keeps the screen the last renders of it left, until it
  // is pushed out: the newest SCREENS_OVERFLOW stay, the oldest go.
  const screenOf = (name: string): number => {
    client.start(name);
    return client.screenItems(client.conversation(name)!).length;
  };
  expect(screenOf('gone-99')).toBe(1);
  expect(screenOf('gone-36')).toBe(1);
  expect(screenOf('gone-35')).toBe(0);
  expect(client.screenItems(conv)).toHaveLength(1);
});

test('a closed conversation keeps its screen within the overflow, and a reopen uploads again', async () => {
  const model = new ScriptedModel();
  const { rig, client, id } = clientOn(model);
  for (let i = 0; i < SCREENS_OVERFLOW; i++) client.setScreen(`gone-${i}`, [{ label: `G${i}`, text: 'left' }]);
  client.setScreen(id, [{ label: 'Desk', text: 'cursor on ABC-12' }]);
  // The conversation closes: its name leaves the brain's list, its screen becomes one of
  // the overflow names, and the oldest one goes.
  expect(await client.close(id, 'park')).toEqual({ ok: true });
  // A session opened under the same name finds the screen still there — the view state
  // the person left — and its own next upload replaces it.
  client.start(id);
  const again = client.conversation(id)!;
  expect(client.screenItems(again)[0]?.text).toContain('cursor on ABC-12');
  client.setScreen(id, [{ label: 'Reopened', text: 'cursor on XYZ-9' }]);
  model.script([{ text: 'Seen.' }]);
  await client.send(id, 'what is on screen?');
  await rig.until(() => model.requests.length === 1, 5_000);
  const last = String(model.requests[0]!.messages.at(-1)?.content ?? '');
  expect(last).toContain('label="Reopened"');
  expect(last).toContain('cursor on XYZ-9');
  await rig.until(() => !again.busy, 5_000);
});

test('the screens of the sessions that left last outlive the ones that left first', async () => {
  const model = new ScriptedModel();
  const { client } = clientOn(model);
  // Three screens uploaded in one order (x, y, z) and left in the other (y, z, x): the
  // overflow answers for WHEN a session left, not when its screen was first uploaded.
  for (const name of ['x', 'y', 'z']) {
    client.start(name);
    client.setScreen(name, [{ label: name.toUpperCase(), text: `screen of ${name}` }]);
  }
  for (let i = 0; i < 62; i++) client.setScreen(`gone-${i}`, [{ label: `G${i}`, text: 'left' }]);
  for (const name of ['y', 'z', 'x']) expect(await client.close(name, 'park')).toEqual({ ok: true });
  // x left last, so it is the one a reopen is most likely to read; the name that left
  // longest ago (`gone-0`) went instead.
  const screenOf = (name: string): number => {
    client.start(name);
    return client.screenItems(client.conversation(name)!).length;
  };
  expect(screenOf('x')).toBe(1);
  expect(screenOf('gone-0')).toBe(0);
});

// ─── the loaded-list projection ───────────────────────────────────────────────
test('the loaded-list projection keeps an entry per conversation the brain lists', () => {
  expect(LOADED_CACHE_OVERFLOW).toBe(0);
  const cache = new Map([['a', 1], ['b', 2]]);
  pruneLoaded(cache, ['a']);
  expect([...cache.keys()]).toEqual(['a']);
});

test('a closed conversation leaves the loaded-list projection', async () => {
  // The counted reading is the map's one observable: one entry per conversation the brain
  // lists now. Without the drop, two conversations' entries outlive the one on screen.
  process.env.FLOW_ASSIST_LEAK_COUNTS = '1';
  const entries = (): number | undefined => {
    const counts = (globalThis.__leakCounts?.() as { counts?: Record<string, { entries?: number }> } | undefined)?.counts;
    return counts?.['assistantPlugin.loadedCache']?.entries;
  };
  const model = new ScriptedModel();
  const ui = await bootApp(model, 100, 30);
  await ui.press('F');
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  await ui.type('hello');
  await ui.press('return');
  await settleUntil(() => entries() === 1, 400, 'the first conversation warms the projection');
  // `/new` leaves the first conversation (parked) and opens a fresh one: its entry goes
  // with the list's move, and the fresh conversation warms its own.
  await ui.type('/new');
  await ui.press('return');
  await settle(8);
  await settleUntil(() => entries() === 1, 400, 'the left conversation\'s entry is gone');
  await ui.type('/new');
  await ui.press('return');
  await settle(8);
  await settleUntil(() => entries() === 1, 400, 'the second left conversation\'s entry is gone');
  ui.close();
});
