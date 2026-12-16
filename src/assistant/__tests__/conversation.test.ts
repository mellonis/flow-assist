import { expect, test } from 'bun:test';
import os from 'node:os';
import { Conversation, NO_FILE } from '../conversation.ts';
import { settleUntil } from '../../__tests__/helpers/settle-until.ts';
import { fakeDeps } from './conversation-deps.ts';

test('a fresh conversation holds nothing and asks', () => {
  const c = new Conversation(fakeDeps());
  expect(c.key).toMatch(/^c\d+$/);
  expect(new Conversation(fakeDeps()).key).not.toBe(c.key);
  expect([c.api, c.queue, c.inbox, c.prompts, c.laterNotes]).toEqual([[], [], [], [], []]);
  expect([c.configAsk, c.memoryMissingSaid]).toEqual([null, false]);
  expect([c.sessionId, c.title, c.summary, c.autoMode]).toEqual(['', '', '', 'ask']);
  expect(c.fingerprint).toBe(NO_FILE);
  expect(c.plan.snapshot()).toEqual([]);
});

test('setting the shell\'s directory calls the conversation\'s hook', () => {
  const c = new Conversation(fakeDeps());
  let heard = 0;
  c.onShellSet = () => { heard++; };
  c.shell.setCwd(os.tmpdir());
  expect(heard).toBe(1);
});

// ── a delivered child's result carries the child's outcome ───────────────────
// A child's result reaches the owner's inbox through the delivery `handTo` runs; the
// owner's own running turn is what holds the inbox, so every test here starts one and
// reads the item before that turn's end lands it. The request whose last message says
// `go` is the owner's turn — it hangs until `release()`; every other request is the
// child's turn, and the test's callback says how it ends.
type Wire = { role: string; content?: unknown }[];
const heldOwner = (child: (o: Record<string, any> & { signal: AbortSignal }) => Promise<unknown>): { c: Conversation; release: () => void } => {
  let release!: () => void;
  const c = new Conversation(fakeDeps({
    chatLLM: (async (wire: Wire, o: Record<string, any> & { signal: AbortSignal }) => {
      const last = Array.isArray(wire) ? wire.at(-1) : undefined;
      if (typeof last?.content === 'string' && last.content.includes('go')) {
        await new Promise<void>((r) => { release = r; });
        o.onLiveCommit?.('parent done', true);
        return { content: 'parent done', transcript: [{ role: 'assistant', content: 'parent done' }] };
      }
      return await child(o);
    }) as never,
  }));
  // Rows on landing: the owner's turn takes the inbox at its end with no follow-up turn.
  (c.deps.config().ai as Record<string, unknown>).backgroundFollowUp = false;
  return { c, release: () => { release!(); } };
};
const startScout = (c: Conversation) => {
  const started = c.startChild({ kind: 'subagent', label: 'scout', prompt: 'look around', by: 'model' }, 'j1');
  if ('refused' in started) throw new Error(started.refused);
  return started;
};

test('a delivered failed result carries childOutcome and the resume line', async () => {
  const { c, release } = heldOwner(async () => { throw new Error('the provider refused'); });
  const turn = c.send('go');
  const started = startScout(c);
  const r = await started.run();
  expect(r.outcome).toBe('failed');
  expect(c.inbox).toHaveLength(1); // held: the owner's own turn runs
  const item = c.inbox[0]!;
  expect(item.kind).toBe('result');
  expect(item.from).toMatchObject({ label: 'scout', what: 'subagent' });
  expect(item.childOutcome).toBe('failed');
  expect(item.quiet).toBe(false);
  // The failure's own words, then the one line that names the way back to the child.
  expect(item.text).toBe('scout failed:\nthe provider refused\ntell scout continue — the child sleeps with its history; close scout ends it');
  release();
  await turn;
  started.child.close('exit');
  c.close('exit');
});

test('an answered result carries childOutcome "answer" and no resume line', async () => {
  const { c, release } = heldOwner(async (o) => {
    o.onLiveCommit?.('done', true);
    return { content: 'done', transcript: [{ role: 'assistant', content: 'done' }] };
  });
  const turn = c.send('go');
  const started = startScout(c);
  const r = await started.run();
  expect(r.outcome).toBe('answer');
  expect(c.inbox).toHaveLength(1); // held: the owner's own turn runs
  const item = c.inbox[0]!;
  expect(item.childOutcome).toBe('answer');
  expect(item.quiet).toBe(false);
  expect(item.text).toBe('scout finished:\ndone');
  release();
  await turn;
  started.child.close('exit');
  c.close('exit');
});

test('a stopped (person) result stays quiet, no resume line', async () => {
  const { c, release } = heldOwner(async (o: Record<string, any> & { signal: AbortSignal }) => {
    // The child commits its report, then hangs; the stop's abort ends its turn.
    o.onLive?.('the report');
    o.onLiveCommit?.('the report', true);
    return new Promise((_r, reject) => {
      if (o.signal.aborted) return reject(new DOMException('stopped', 'AbortError'));
      o.signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')));
    });
  });
  const turn = c.send('go');
  const started = startScout(c);
  const done = started.run();
  await settleUntil(() => started.child.busy && started.child.content.includes('the report'), { ms: 5000 }, 'the child to reach its held turn');
  expect(started.child.stop('esc')).toBe(true);
  const r = await done;
  expect(r.outcome).toBe('stopped');
  expect(c.inbox).toHaveLength(1); // held: the owner's own turn runs
  const item = c.inbox[0]!;
  expect(item.quiet).toBe(true); // a stop lands as a row: the person asked for no more
  expect(item.childOutcome).toBe('stopped');
  expect(item.text).toBe('scout stopped:\nthe report');
  release();
  await turn;
  started.child.close('exit');
  c.close('exit');
});
