import { expect, test } from 'bun:test';
import os from 'node:os';
import { Conversation, NO_FILE } from '../conversation.ts';
import { ConversationRegistry, type RegistryInit } from '../registry.ts';
import { settleUntil } from '../../__tests__/helpers/settle-until.ts';
import { childControlOf } from '../conversation-turn.ts';
import { childrenBlock } from '../system-prompt.ts';
import { agentsPanelRows } from '../agent-tree.ts';
import { subagentListing } from '../subagent-command.ts';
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

// ── the turn-end exemption: a child's failure opens the follow-up ────────────
// A child's result delivered while the owner's own turn runs waits in the inbox for
// that turn's end. These tests run the whole boundary: the owner's turn (the request
// whose last message is `go`) hangs until `release()`, then ends as the test says;
// every other request is a child's turn, or the follow-up the boundary opens — and the
// scripted model records every request, so a test reads what the follow-up carried.
const boundaryOwner = (
  end: 'failed' | 'stopped' | 'limit',
  child: (text: string, o: Record<string, any> & { signal: AbortSignal }) => Promise<unknown>,
): { c: Conversation; requests: Wire[]; release: () => void } => {
  const requests: Wire[] = [];
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const abortError = () => new DOMException('stopped', 'AbortError');
  const c = new Conversation(fakeDeps({
    chatLLM: (async (wire: Wire, o: Record<string, any> & { signal: AbortSignal }) => {
      requests.push(wire.map((m) => ({ ...m })));
      const last = Array.isArray(wire) ? wire.at(-1) : undefined;
      const text = typeof last?.content === 'string' ? last.content : '';
      if (text === 'go') {
        // A stopped ending never gets a release: the hang IS the abort wait, so the
        // person's stop reaches the request directly.
        if (end === 'stopped') {
          return await new Promise<never>((_r, reject) => {
            if (o.signal.aborted) return reject(abortError());
            o.signal.addEventListener('abort', () => reject(abortError()), { once: true });
          });
        }
        await held;
        if (end === 'failed') throw new Error('the provider refused');
        return { content: '', transcript: [], roundLimit: 1, lastStep: 'datetime {}' };
      }
      // The follow-up turn the boundary opened reads the framed child result.
      if (text.includes('<child-result')) {
        o.onLiveCommit?.('woke up', true);
        return { content: 'woke up', transcript: [{ role: 'assistant', content: 'woke up' }] };
      }
      return await child(text, o);
    }) as never,
  }));
  return { c, requests, release: () => { release!(); } };
};
const startNamed = (c: Conversation, label: string, prompt: string, id: string) => {
  const started = c.startChild({ kind: 'subagent', label, prompt, by: 'model' }, id);
  if ('refused' in started) throw new Error(started.refused);
  return started;
};
const bgRow = (c: Conversation, text: string): boolean =>
  c.rows().some((m) => m.role === 'bg' && String(m.content).includes(text));

test('a parent turn ending failed still opens the follow-up when a child result failed', async () => {
  const { c, requests, release } = boundaryOwner('failed', async () => { throw new Error('the provider refused'); });
  // The exemption is the SESSION's own (R2): this test's owner is a session by kind.
  expect(c.kind).toBe('session');
  const turn = c.send('go');
  const started = startScout(c);
  const r = await started.run();
  expect(r.outcome).toBe('failed');
  expect(c.inbox).toHaveLength(1); // held: the owner's own turn runs
  expect(requests).toHaveLength(2); // the owner's and the child's
  release();
  await turn;
  expect(c.lastEnd?.outcome).toBe('failed');
  // The exemption: the failed result opens the follow-up — the model's next request
  // carries the framed child result, the resume route with it.
  await settleUntil(() => requests.length >= 3, { ms: 2500 }, 'the follow-up request to go out');
  const followUp = requests[2]!;
  const message = String(followUp.at(-1)?.content ?? '');
  expect(message).toContain('<child-result n=');
  expect(message).toContain('scout failed:\nthe provider refused');
  expect(message).toContain('tell scout continue — the child sleeps with its history; close scout ends it');
  await settleUntil(() => !c.busy, { ms: 2500 }, 'the follow-up turn to end');
  expect(requests).toHaveLength(3); // exactly one follow-up turn
  started.child.close('exit');
  c.close('exit');
});

test('a stopped parent turn keeps a waiting child failure rows-only', async () => {
  const { c, requests } = boundaryOwner('stopped', async () => { throw new Error('the provider refused'); });
  const turn = c.send('go');
  await settleUntil(() => requests.length >= 1, { ms: 2500 }, 'the owner to reach its held request');
  const started = startScout(c);
  const r = await started.run();
  expect(r.outcome).toBe('failed');
  expect(c.inbox).toHaveLength(1);
  expect(c.stop('esc')).toBe(true);
  await turn;
  expect(c.lastEnd?.outcome).toBe('stopped');
  await settleUntil(() => bgRow(c, 'scout failed:'), { ms: 2500 }, 'the row to land');
  await settleUntil(() => !c.busy, { ms: 2500 }, 'the conversation to settle');
  expect(requests).toHaveLength(2); // rows only: the interrupt adds no follow-up
  started.child.close('exit');
  c.close('exit');
});

test('a turn ending at the limit keeps a waiting child failure rows-only', async () => {
  const { c, requests, release } = boundaryOwner('limit', async () => { throw new Error('the provider refused'); });
  const turn = c.send('go');
  await settleUntil(() => requests.length >= 1, { ms: 2500 }, 'the owner to reach its held request');
  const started = startScout(c);
  const r = await started.run();
  expect(r.outcome).toBe('failed');
  expect(c.inbox).toHaveLength(1);
  release();
  await turn;
  expect(c.lastEnd?.outcome).toBe('limit');
  await settleUntil(() => bgRow(c, 'scout failed:'), { ms: 2500 }, 'the row to land');
  await settleUntil(() => !c.busy, { ms: 2500 }, 'the conversation to settle');
  expect(requests).toHaveLength(2); // the limit's ⏎ continue is the person's route
  started.child.close('exit');
  c.close('exit');
});

test('a quiet stopped row beside a failed one starts nothing by itself', async () => {
  const { c, requests, release } = boundaryOwner('failed', async (text, o) => {
    if (text === "The person's task: watch it") {
      // The watcher commits its report, then hangs; the stop's abort ends its turn.
      o.onLive?.('the report');
      o.onLiveCommit?.('the report', true);
      return await new Promise<never>((_r, reject) => {
        const stopped = () => reject(new DOMException('stopped', 'AbortError'));
        if (o.signal.aborted) return stopped();
        o.signal.addEventListener('abort', stopped, { once: true });
      });
    }
    throw new Error('the provider refused');
  });
  const turn = c.send('go');
  await settleUntil(() => requests.length >= 1, { ms: 2500 }, 'the owner to reach its held request');
  const watcher = startNamed(c, 'watcher', 'watch it', 'j2');
  const done = watcher.run();
  await settleUntil(() => watcher.child.busy && watcher.child.content.includes('the report'), { ms: 2500 }, 'the watcher to reach its held turn');
  expect(watcher.child.stop('esc')).toBe(true);
  expect((await done).outcome).toBe('stopped');
  const scout = startNamed(c, 'scout', 'look around', 'j3');
  expect((await scout.run()).outcome).toBe('failed');
  expect(c.inbox.map((i) => i.childOutcome)).toEqual(['stopped', 'failed']);
  release();
  await turn;
  expect(c.lastEnd?.outcome).toBe('failed');
  await settleUntil(() => requests.length >= 4, { ms: 2500 }, 'the one follow-up request to go out');
  const followUp = requests[3]!;
  const message = String(followUp.at(-1)?.content ?? '');
  expect(message).toContain('scout failed:'); // the FAILED item is the message
  expect(message).not.toContain('watcher stopped:');
  // The quiet row landed as a row just ahead of it, in the same request.
  const ahead = followUp.slice(0, -1).map((m) => String(m.content ?? ''));
  expect(ahead.some((t) => t.includes('watcher stopped:'))).toBe(true);
  await settleUntil(() => !c.busy, { ms: 2500 }, 'the follow-up turn to end');
  expect(requests).toHaveLength(4); // exactly one follow-up turn
  watcher.child.close('exit');
  scout.child.close('exit');
  c.close('exit');
});

test('two failed results land as ONE follow-up turn, not two', async () => {
  const { c, requests, release } = boundaryOwner('failed', async () => { throw new Error('the provider refused'); });
  const turn = c.send('go');
  const scout = startScout(c);
  const mapper = startNamed(c, 'mapper', 'map it', 'j2');
  expect((await scout.run()).outcome).toBe('failed');
  expect((await mapper.run()).outcome).toBe('failed');
  expect(c.inbox).toHaveLength(2);
  release();
  await turn;
  await settleUntil(() => requests.length >= 4, { ms: 2500 }, 'the one follow-up request to go out');
  const followUp = requests[3]!;
  const frames = followUp.map((m) => String(m.content ?? '')).filter((t) => t.includes('<child-result n='));
  expect(frames).toHaveLength(2); // both results ride the one request
  expect(String(followUp.at(-1)?.content)).toContain('mapper failed:'); // the last item is the message
  await settleUntil(() => !c.busy, { ms: 2500 }, 'the follow-up turn to end');
  expect(requests).toHaveLength(4); // one follow-up turn, never two
  scout.child.close('exit');
  mapper.child.close('exit');
  c.close('exit');
});

test('backgroundFollowUp: false keeps failures as rows', async () => {
  const { c, requests, release } = boundaryOwner('failed', async () => { throw new Error('the provider refused'); });
  (c.deps.config().ai as Record<string, unknown>).backgroundFollowUp = false;
  const turn = c.send('go');
  const started = startScout(c);
  expect((await started.run()).outcome).toBe('failed');
  release();
  await turn;
  await settleUntil(() => bgRow(c, 'scout failed:'), { ms: 2500 }, 'the row to land');
  await settleUntil(() => !c.busy, { ms: 2500 }, 'the conversation to settle');
  expect(requests).toHaveLength(2); // the knob holds the rows-only landing
  started.child.close('exit');
  c.close('exit');
});

test('a parked session lands a failed result rows-only', () => {
  const registry = new ConversationRegistry({ canAsk: false, notify: () => {} } as unknown as RegistryInit);
  const requests: Wire[] = [];
  const c = new Conversation(fakeDeps({
    chatLLM: (async (wire: Wire) => {
      requests.push(wire.map((m) => ({ ...m })));
      throw new Error('no model in this test');
    }) as never,
  }));
  // A failed result delivered while the conversation's own work runs waits in the inbox.
  // With `ai.backgroundFollowUp` off the landing starts no turn, so the session is
  // quiescent and the park lands the result as rows.
  (c.deps.config().ai as Record<string, unknown>).backgroundFollowUp = false;
  c.busy = true;
  c.deliver({ kind: 'result', from: { key: 'k1', label: 'scout', what: 'subagent' }, text: 'scout failed:\nthe provider refused', quiet: false, childOutcome: 'failed' });
  c.busy = false;
  expect(c.inbox).toHaveLength(1);
  registry.park(c);
  expect(c.inbox).toEqual([]); // landed
  expect(bgRow(c, 'scout failed:')).toBe(true);
  expect(c.api.some((m) => m.role === 'bg' && String(m.content).includes('<child-result n='))).toBe(true);
  expect(requests).toEqual([]); // no turn, no crash
  expect(c.closed).toBe(true);
  c.close('exit');
});

test('a session whose inbox would wake it is not quiescent: park refuses it and the result waits', () => {
  const registry = new ConversationRegistry({ canAsk: false, notify: () => {} } as unknown as RegistryInit);
  const requests: Wire[] = [];
  const c = new Conversation(fakeDeps({
    chatLLM: (async (wire: Wire) => {
      requests.push(wire.map((m) => ({ ...m })));
      throw new Error('no model in this test');
    }) as never,
  }));
  // The same inbox with `ai.backgroundFollowUp` on: the landing would start a turn of
  // its own, so the session is not quiescent — the park throws instead of closing a
  // session whose turn is about to run.
  c.busy = true;
  c.deliver({ kind: 'result', from: { key: 'k1', label: 'scout', what: 'subagent' }, text: 'scout failed:\nthe provider refused', quiet: false, childOutcome: 'failed' });
  c.busy = false;
  expect(c.inbox).toHaveLength(1);
  expect(c.inboxWantsTurn()).toBe(true);
  expect(() => registry.park(c)).toThrow('registry.park: the conversation still has work of its own');
  expect(c.inbox).toHaveLength(1); // still waiting, nothing landed
  expect(c.closed).toBe(false);
  expect(requests).toEqual([]);
  c.close('exit');
});

test('a child conversation ending failed keeps a waiting grandchild failure rows-only', () => {
  // R2, in code: the failure wake at a turn's failed end is the SESSION's own. A child
  // conversation whose own turn ends while a grandchild's failed result waits in its
  // inbox lands the result as rows and opens no turn — the grandchild's failure surfaces
  // when the child is next woken (a message addressed to it, a result of its own).
  const requests: Wire[] = [];
  const c = new Conversation(fakeDeps({
    chatLLM: (async (wire: Wire) => {
      requests.push(wire.map((m) => ({ ...m })));
      throw new Error('no model in this test');
    }) as never,
  }), { kind: 'subagent', policy: { kind: 'none' } });
  c.busy = true;
  c.deliver({ kind: 'result', from: { key: 'g1', label: 'inner', what: 'subagent' }, text: 'inner failed:\nthe provider refused', quiet: false, childOutcome: 'failed' });
  c.busy = false;
  expect(c.inbox).toHaveLength(1);
  // The child's own turn ends failed — the end the exemption used to answer.
  c.lastEnd = { kind: 'turn', outcome: 'failed', ms: 1, error: 'the provider refused' };
  c.afterTurn(false);
  expect(bgRow(c, 'inner failed:')).toBe(true); // landed, as rows
  expect(c.api.some((m) => m.role === 'bg' && String(m.content).includes('<child-result n='))).toBe(true);
  expect(requests).toEqual([]); // no turn for the grandchild's failure
  expect(c.busy).toBe(false);
  c.close('exit');
});

// ── the failed mark: the label a failed child holds ──────────────────────────
// R6's ruling (the design, §4): `failed` is the fact of the child's LAST turn end —
// set when a run ends `failed` and the child stays, cleared when a later turn answers
// (the label frees), set again by a later failure. A pause is neither: it touches
// neither the mark nor the label. The child routes its turns by their last user
// message; the owner's `go` hangs until `release()`, and the rows-only setting keeps
// every landing a row, so no follow-up turn reads the child's results here.
const markOwner = (child: (text: string, o: Record<string, any> & { signal: AbortSignal }) => Promise<unknown>): { c: Conversation; release: () => void } => {
  let release!: () => void;
  const c = new Conversation(fakeDeps({
    chatLLM: (async (wire: Wire, o: Record<string, any> & { signal: AbortSignal }) => {
      const last = Array.isArray(wire) ? wire.at(-1) : undefined;
      const text = typeof last?.content === 'string' ? last.content : '';
      if (text === 'go') {
        await new Promise<void>((r) => { release = r; });
        o.onLiveCommit?.('parent done', true);
        return { content: 'parent done', transcript: [{ role: 'assistant', content: 'parent done' }] };
      }
      return await child(text, o);
    }) as never,
  }));
  (c.deps.config().ai as Record<string, unknown>).backgroundFollowUp = false;
  return { c, release: () => { release!(); } };
};

test('a child that failed and stayed is marked failed in the tree and listings', async () => {
  const { c } = markOwner(async () => { throw new Error('the provider refused'); });
  const started = startScout(c);
  expect((await started.run()).outcome).toBe('failed');
  // The mark rides the running children and the tree; the child never rests.
  const row = c.runningChildren()[0]!;
  expect(row).toMatchObject({ label: 'scout', status: 'idle', failed: true });
  expect(row.resting).toBeUndefined();
  expect(c.tree()).toMatchObject([{ label: 'scout', failed: true }]);
  // Both listings read `failed` — never `sleeping` — and no resting line folds it.
  expect(subagentListing(c.runningChildren(), [], 5_000)).toBe('1 · scout · failed');
  const rows = agentsPanelRows(c.tree(), [], 5_000);
  expect(rows).toHaveLength(1); // drawn, never folded behind a resting line
  expect(rows[0]!.detail).toBe('failed');
  // The model's own views read the word too: the prompt's children block and the
  // `subagent` tool's `list` op, both of which an idle row would spell `sleeping`.
  expect(childrenBlock(c).split('\n')).toEqual([`## Your live children (label · kind · state · node)`, `scout · subagent · failed · ${started.child.key}`]);
  expect(childControlOf(c).list().split('\n')).toEqual([`scout · subagent · failed · ${started.child.key}`]);
  started.child.close('exit');
  c.close('exit');
});

test('a resume that answers frees the label; a later failure marks it again', async () => {
  const { c } = markOwner(async (text, o) => {
    if (text === 'try again') {
      o.onLiveCommit?.('resumed', true);
      return { content: 'resumed', transcript: [{ role: 'assistant', content: 'resumed' }] };
    }
    throw new Error('the provider refused');
  });
  const started = startScout(c);
  expect((await started.run()).outcome).toBe('failed');
  expect(c.runningChildren()[0]!.failed).toBe(true);
  // The resume answers: the mark clears — the label frees — and the child rests.
  expect(started.child.receive('try again')).toEqual({ sent: 'started' });
  await settleUntil(() => started.child.idle && started.child.lastAnswer() === 'resumed', { ms: 2500 }, 'the resume to answer');
  const freed = c.runningChildren()[0]!;
  expect(freed.failed).toBeUndefined();
  expect(freed.resting).toBe(true);
  // A later failure marks the label again.
  expect(started.child.receive('once more')).toEqual({ sent: 'started' });
  await settleUntil(() => started.child.idle, { ms: 2500 }, 'the later turn to end');
  expect(c.runningChildren()[0]!.failed).toBe(true);
  started.child.close('exit');
  c.close('exit');
});

test('a limit or empty end never marks the label — the mark is a failed end only', async () => {
  // Pinned choice: the refusal's route (`tell <target> continue to resume`) is the
  // route a FAILED result's delivery names (`childResultText`); a limit end reads
  // `finished:` there and keeps the person's `⏎ continue` route, so it is not the
  // mark — and an empty end is a finished turn that said nothing. `outcomeOf` can
  // hand both to the postlude (`goesOn && !paused`), and neither marks the child.
  const { c } = markOwner(async (text) => {
    if (text === "The person's task: map it") return { content: '', transcript: [] };
    return { content: '', transcript: [], roundLimit: 1, lastStep: 'datetime {}' };
  });
  const scout = startScout(c);
  expect((await scout.run()).outcome).toBe('limit');
  const mapper = startNamed(c, 'mapper', 'map it', 'j2');
  expect((await mapper.run()).outcome).toBe('empty');
  expect(c.runningChildren().map((r) => r.failed)).toEqual([undefined, undefined]);
  mapper.child.close('exit');
  scout.child.close('exit');
  c.close('exit');
});

test('a pause neither sets nor clears the failed mark', async () => {
  const { c } = markOwner(async (text, o) => {
    if (text === 'try again') {
      // The resume commits its partial, then hangs; the stop's abort ends its turn.
      o.onLive?.('halfway');
      o.onLiveCommit?.('halfway', true);
      return new Promise((_r, reject) => {
        const stopped = () => reject(new DOMException('stopped', 'AbortError'));
        if (o.signal.aborted) return stopped();
        o.signal.addEventListener('abort', stopped, { once: true });
      });
    }
    throw new Error('the provider refused');
  });
  const started = startScout(c);
  expect((await started.run()).outcome).toBe('failed');
  expect(started.child.receive('try again')).toEqual({ sent: 'started' });
  await settleUntil(() => started.child.busy && started.child.content.includes('halfway'), { ms: 2500 }, 'the resume to reach its held turn');
  expect(started.child.stop('esc')).toBe(true);
  await settleUntil(() => started.child.idle, { ms: 2500 }, 'the paused resume to settle');
  // The pause is not a turn end that answers or fails: the mark stands, never resting.
  const row = c.runningChildren()[0]!;
  expect(row).toMatchObject({ status: 'idle', failed: true });
  expect(row.resting).toBeUndefined();
  started.child.close('exit');
  c.close('exit');
});

test('a stop of a sleeping child ends its rest: the row is drawn again', async () => {
  const { c, release } = heldOwner(async (o) => {
    o.onLiveCommit?.('done', true);
    return { content: 'done', transcript: [{ role: 'assistant', content: 'done' }] };
  });
  const turn = c.send('go');
  const started = startScout(c);
  expect((await started.run()).outcome).toBe('answer');
  // The delivered child rests: the listing and the panel fold it behind the count.
  expect(c.runningChildren()[0]).toMatchObject({ status: 'idle', resting: true });
  // The person stops it where it sleeps — no run to abort, so no run postlude speaks for
  // the pause. The pause is still the last turn end and it did not answer: the child does
  // not rest as delivered, and its row shows again (a stopped node's watch opens from it).
  started.child.stopSubtree('stop');
  expect(c.runningChildren()[0]).toMatchObject({ status: 'idle' });
  expect(c.runningChildren()[0]!.resting).toBeUndefined();
  release();
  await turn;
  started.child.close('exit');
  c.close('exit');
});

// ── a failed child's close hands over its last words ─────────────────────────
test('a failed child\'s close hands over its last words, one line', async () => {
  const { c } = markOwner(async (text, o) => {
    if (text === "The person's task: look around") {
      o.onLiveCommit?.('the report', true);
      return { content: 'the report', transcript: [{ role: 'assistant', content: 'the report' }] };
    }
    throw new Error('the provider refused');
  });
  const started = startScout(c);
  expect((await started.run()).outcome).toBe('answer');
  expect(started.child.receive('go on')).toEqual({ sent: 'started' });
  await settleUntil(() => started.child.idle, { ms: 2500 }, 'the failed resume to end');
  expect(c.runningChildren()[0]!.failed).toBe(true);
  // The op's return to the model: the close names what the child ended with.
  expect(childControlOf(c).close('scout')).toBe('«scout» closed — last said: the report');
  c.close('exit');
});

test('a failed child that never said anything closes with today\'s one word', async () => {
  const { c } = markOwner(async () => { throw new Error('the provider refused'); });
  const started = startScout(c);
  expect((await started.run()).outcome).toBe('failed');
  expect(childControlOf(c).close('scout')).toBe('closed');
  c.close('exit');
});

test('an answered child\'s close carries no last words — failed children only', async () => {
  const { c } = markOwner(async (_text, o) => {
    o.onLiveCommit?.('the report', true);
    return { content: 'the report', transcript: [{ role: 'assistant', content: 'the report' }] };
  });
  const started = startScout(c);
  expect((await started.run()).outcome).toBe('answer');
  expect(childControlOf(c).close('scout')).toBe('closed');
  c.close('exit');
});

test('the last words are one line: flattened, and cut when long', async () => {
  const answer = `first line\n${'word '.repeat(60)}`; // multi-line, 300+ characters
  const { c } = markOwner(async (text, o) => {
    if (text === "The person's task: look around") {
      o.onLiveCommit?.(answer, true);
      return { content: answer, transcript: [{ role: 'assistant', content: answer }] };
    }
    throw new Error('the provider refused');
  });
  const started = startScout(c);
  expect((await started.run()).outcome).toBe('answer');
  expect(started.child.receive('go on')).toEqual({ sent: 'started' });
  await settleUntil(() => started.child.idle, { ms: 2500 }, 'the failed resume to end');
  const said = childControlOf(c).close('scout')!;
  expect(said.startsWith('«scout» closed — last said: first line word')).toBe(true);
  expect(said).not.toContain('\n');
  expect(said.endsWith('…')).toBe(true);
  expect(said.length).toBeLessThanOrEqual('«scout» closed — last said: '.length + 200);
  c.close('exit');
});
