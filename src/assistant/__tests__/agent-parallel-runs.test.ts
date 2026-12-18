// The tool-call loop's batching rule (docs/superpowers/plans/2026-12-18-parallel-tool-calls.md,
// Task 4): maximal consecutive runs of batchable read-only calls execute under Promise.all;
// a write, a refusal branch, a same-round stdinFrom dependency, a `serial: true` tool, a host
// shell tool, `tools_load`/`todo`/`set_outcome`, or `parallelRuns: false` breaks the batch.
// Results are pushed to history and the trail in the round's call order either way.
// Overlap is proven with controlled promises: a read that is still out must be joined by the
// next batchable call before either settles.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'bun:test';
import type { ChatMessage, ChatRoundResult, ToolCall } from '../agent.ts';
import { agentChat } from '../agent.ts';
import { makeFactory } from '../../loader/plugin.ts';
import { assembleToolRegistry, type ToolDef } from '../../loader/tools.ts';
import { createToolSet } from '../../assistant/tool-loading.ts';
import { createShellState } from '../shell.ts';import { createPlan } from '../plan.ts';

type Opts = Record<string, unknown>;

// A plugin like `makeFactory` builds one, seen as the tests need it.
type PluginLike = { aiTools: ToolDef[] } & Record<string, unknown>;

const readDef = (name: string, run?: unknown): ToolDef => ({
  type: 'function',
  function: { name, description: `The ${name} tool.`, parameters: { type: 'object', properties: {} } },
  ...(run !== undefined ? { run } : {}),
}) as ToolDef;

// A turn of `rounds` — each entry one round's tool calls, the last followed by an answer round.
function scriptedRounds(rounds: ToolCall[][]): { chatRound: (m: unknown, o: Opts) => Promise<ChatRoundResult>; seen: ChatMessage[][] } {
  const seen: ChatMessage[][] = [];
  let n = 0;
  return {
    seen,
    chatRound: async (m: unknown, o: Opts) => {
      seen.push(m as ChatMessage[]);
      const calls = rounds[n];
      n++;
      if (calls) return { content: '', reasoning: '', finishReason: 'tool_calls', toolCalls: calls };
      (o as { onDelta?: (d: string) => void }).onDelta?.('done');
      return { content: 'done', reasoning: '', finishReason: 'stop', toolCalls: [] };
    },
  };
}

async function runTurn(rounds: ToolCall[][], opts: Opts = {}) {
  const { chatRound, seen } = scriptedRounds(rounds);
  const res = await agentChat([{ role: 'user', content: 'go' }], {
    baseUrl: 'http://x', model: 'm', token: 't',
    onLive: () => {}, onLiveCommit: () => {},
    chatRound: chatRound as never,
    ...opts,
  } as never);
  return { res, seen };
}

const toolIds = (ms: Array<{ role: string; tool_call_id?: unknown }>) =>
  ms.filter((m) => m.role === 'tool').map((m) => m.tool_call_id);

// The plugin whose aiTools a turn calls; entries are replaced wholesale where a test
// needs a write flag or a resultInput def (the maker takes no such fields).
function readPlugin(defs: ToolDef[]): PluginLike[] {
  return [makeFactory({})('t', { aiTools: defs }) as unknown as PluginLike];
}

// A slow read whose promise the test controls: it records its start and holds until released.
function jointSlow(started: string[], name: string) {
  const releases: ((v: string) => void)[] = [];
  const run = async () => {
    started.push(name);
    if (started.length >= 2) for (const rel of releases.splice(0)) rel(`${name} done`);
    return await new Promise<string>((resolve) => releases.push(resolve));
  };
  return { run, releaseAll: () => { for (const rel of releases.splice(0)) rel('released'); } };
}

// (a) Two slow reads with the default (parallelRuns on) OVERLAP: both run bodies start
// before either resolves, and the transcript holds both results in call order.
test('two slow reads overlap and land in call order', async () => {
  const started: string[] = [];
  const releases: ((v: string) => void)[] = [];
  const slow = (name: string) => async () => {
    started.push(name);
    if (started.length >= 2) {
      const value = `${name} done`;
      for (const rel of releases.splice(0)) rel(value);
      return value;
    }
    return await new Promise<string>((resolve) => releases.push(resolve));
  };
  const plugins = readPlugin([{ ...readDef('t:one'), run: slow('t:one') }, { ...readDef('t:two'), run: slow('t:two') }]);
  assembleToolRegistry({ plugins: plugins as never, config: {}, repo: { list: async () => [] } as never });
  const { res, seen } = await runTurn([[
    { id: 'c1', name: 't__one', arguments: '{}' },
    { id: 'c2', name: 't__two', arguments: '{}' },
  ]]);
  // Both bodies began before either settled — the whole point of the batch.
  expect(started).toEqual(['t:one', 't:two']);
  // The next request carries both results, in the round's call order, exactly once each.
  const wire = seen[1]!.filter((m) => m.role === 'tool');
  expect(toolIds(wire)).toEqual(['c1', 'c2']);
  expect(wire.map((m) => m.content)).toEqual(['OK: t:two done\n[call id: c1]', 'OK: t:two done\n[call id: c2]']);
  // The trail is in call order too, both ok.
  expect(res.toolRuns.map((r) => [r.id, r.outcome])).toEqual([['c1', 'ok'], ['c2', 'ok']]);
});

// (b) `parallelRuns: false` is strictly sequential: the second read starts only after the
// first resolves (and would hang forever if it did not).
test('parallelRuns false runs the reads strictly sequentially', async () => {
  const events: string[] = [];
  let releaseOne!: (v: string) => void;
  const plugins = readPlugin([
    { ...readDef('t:one'), run: async () => {
      events.push('one start');
      const v = await new Promise<string>((resolve) => { releaseOne = resolve; });
      events.push('one done');
      return v;
    } },
    { ...readDef('t:two'), run: async () => {
      events.push('two start');
      if (!events.includes('one done')) throw new Error('second read started before the first resolved');
      events.push('two done');
      return 'two done';
    } },
  ]);
  assembleToolRegistry({ plugins: plugins as never, config: {}, repo: { list: async () => [] } as never });
  const run = runTurn([[
    { id: 'c1', name: 't__one', arguments: '{}' },
    { id: 'c2', name: 't__two', arguments: '{}' },
  ]], { parallelRuns: false });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Only the first read is out; the second waits for it.
  expect(events).toEqual(['one start']);
  releaseOne('one done');
  const { res } = await run;
  expect(events).toEqual(['one start', 'one done', 'two start', 'two done']);
  expect(toolIds(res.transcript)).toEqual(['c1', 'c2']);
});

// (b2) Two calls of the host's own run_command never batch — the shared cwd must not race —
// even with parallelRuns on. Each command runs after the previous one's write landed.
test('two host shell calls run strictly sequentially even with parallelRuns on', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-par-shell-')));
  const config = { shell: { roots: [dir] } };
  assembleToolRegistry({ plugins: [], config, repo: { list: async () => [] } as never });
  const { res } = await runTurn([[
    { id: 's1', name: 'run_command', arguments: JSON.stringify({ command: 'echo one > seq.txt' }) },
    { id: 's2', name: 'run_command', arguments: JSON.stringify({ command: 'cat seq.txt' }) },
  ]], {
    toolCtx: { config, shell: createShellState(() => config as never, dir) } as never,
    confirmWrite: async () => true,
  });
  const byId = new Map(res.transcript.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, String(m.content)]));
  // The second command saw the first one's write — strictly sequential.
  expect(byId.get('s2')).toContain('one');
  expect(res.toolRuns.map((r) => r.outcome)).toEqual(['applied', 'applied']);
  expect(toolIds(res.transcript)).toEqual(['s1', 's2']);
});

// (b3) A `tools_load` call never joins a batch: it runs alone, in walk order — while a read
// is still out, the load has not happened; it lands after the read settles.
test('a tools_load call never joins a batch', async () => {
  const ext = (name: string): ToolDef => readDef(name, async () => `${name} ran`);
  const set = createToolSet();
  set.load(['t:blocked', 'ext_read']); // loaded up front, so round two's calls may run
  const plugins = readPlugin([{ ...readDef('t:blocked'), run: async () => {
    blockedStarted = true;
    await new Promise<string>((resolve) => { releaseBlocked = resolve; });
    return 'blocked done';
  } }]);
  let blockedStarted = false;
  let releaseBlocked!: (v: string) => void;
  assembleToolRegistry({ plugins: plugins as never, config: {}, repo: { list: async () => [] } as never });
  const run = runTurn([[
    { id: 'c1', name: 't__blocked', arguments: '{}' },
    { id: 'c2', name: 'tools_load', arguments: '{"names":["ext_fresh"]}' },
  ]], { toolLoading: 'onDemand', toolSet: set, extraTools: [ext('ext_read'), ext('ext_fresh')] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // The read is out and the load has NOT happened: tools_load never joined that batch.
  expect(blockedStarted).toBe(true);
  expect(set.has('ext_fresh')).toBe(false);
  releaseBlocked('blocked done');
  const { res } = await run;
  expect(res.toolRuns.map((r) => [r.name, r.outcome])).toEqual([['t:blocked', 'ok'], ['tools_load', 'ok']]);
  expect(String(res.toolRuns[1]!.detail)).toContain('Loaded: ext_fresh');
  expect(set.has('ext_fresh')).toBe(true);
});

// (c) A write between two reads never joins a batch; its y/n fires exactly once, before it
// runs — and the read after it waits for the write to be DONE, not merely asked.
test('a write between two reads runs alone with its y/n before it', async () => {
  const events: string[] = [];
  let releaseConfirm!: (v: boolean) => void;
  const plugins = readPlugin([
    { ...readDef('t:before'), run: async () => { events.push('before start'); return 'before'; } },
    { ...readDef('t:save'), write: true, run: async () => { events.push('save ran'); return 'saved'; } },
    { ...readDef('t:after'), run: async () => {
      if (!events.includes('save ran')) throw new Error('the read after a write ran before the write completed');
      events.push('after start');
      return 'after';
    } },
  ]);
  assembleToolRegistry({ plugins: plugins as never, config: {}, repo: { list: async () => [] } as never });
  const run = runTurn([[
    { id: 'c1', name: 't__before', arguments: '{}' },
    { id: 'c2', name: 't__save', arguments: '{}' },
    { id: 'c3', name: 't__after', arguments: '{}' },
  ]], {
    confirmWrite: async (name: string) => {
      events.push(`y/n ${name}`);
      return await new Promise<boolean>((resolve) => { releaseConfirm = resolve; });
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Walk order: the first read ran; the y/n is pending; the write has not run and the
  // read after it has not started — the write broke the batch.
  expect(events).toEqual(['before start', 'y/n t:save']);
  releaseConfirm(true);
  const { res } = await run;
  expect(events).toEqual(['before start', 'y/n t:save', 'save ran', 'after start']);
  expect(res.toolRuns.map((r) => r.outcome)).toEqual(['ok', 'applied', 'ok']);
  expect(toolIds(res.transcript)).toEqual(['c1', 'c2', 'c3']);
});

// (d) A declined write between reads leaves the round identical to the sequential transcript:
// the decline is settled in place, the reads around it run, order preserved.
test('a declined write between reads settles in place and reads run around it', async () => {
  const ran: string[] = [];
  const plugins = readPlugin([
    { ...readDef('t:one'), run: async () => { ran.push('one'); return 'one'; } },
    { ...readDef('t:save'), write: true, run: async () => { ran.push('save'); return 'saved'; } },
    { ...readDef('t:two'), run: async () => { ran.push('two'); return 'two'; } },
  ]);
  assembleToolRegistry({ plugins: plugins as never, config: {}, repo: { list: async () => [] } as never });
  const { res, seen } = await runTurn([[
    { id: 'c1', name: 't__one', arguments: '{}' },
    { id: 'c2', name: 't__save', arguments: '{}' },
    { id: 'c3', name: 't__two', arguments: '{}' },
  ]], { confirmWrite: () => false });
  expect(ran).toEqual(['one', 'two']);
  const wire = seen[1]!.filter((m) => m.role === 'tool');
  expect(toolIds(wire)).toEqual(['c1', 'c2', 'c3']);
  expect(wire.map((m) => String(m.content).split('\n')[0])).toEqual(['OK: one', expect.stringMatching(/^DECLINED/), 'OK: two']);
  expect(res.toolRuns.map((r) => r.outcome)).toEqual(['ok', 'declined', 'ok']);
});

// (e) A read whose `stdinFrom` names a same-round call does not join that call's batch: it
// runs after it settles and reads the full kept result.
test('a same-round stdinFrom read waits for its source and pipes the full kept result', async () => {
  const seenInput: unknown[] = [];
  const big = 'P'.repeat(50_000); // over the 40 000 cap: the kept data is what a pipe reads
  const plugins = readPlugin([
    { ...readDef('t:source'), run: async () => big },
    { ...readDef('t:piper'), resultInput: 'stdinFrom', function: { name: 't:piper', description: 'The t:piper tool.', parameters: { type: 'object', properties: { stdinFrom: { type: 'string', description: 'The id of the call to pipe.' } } } }, run: async (_a: unknown, ctx: unknown) => {
      const input = (ctx as { resultInput?: { text?: string } }).resultInput?.text;
      seenInput.push(input);
      return `piped ${input?.length} chars`;
    } },
  ]);
  assembleToolRegistry({ plugins: plugins as never, config: {}, repo: { list: async () => [] } as never });
  const { res } = await runTurn([[
    { id: 'src', name: 't__source', arguments: '{}' },
    { id: 'pipe', name: 't__piper', arguments: '{"stdinFrom":"src"}' },
  ]]);
  // The pipe read the FULL data — what the host kept beside the cut result.
  expect(seenInput).toEqual([big]);
  expect(res.toolRuns.map((r) => r.outcome)).toEqual(['ok', 'ok']);
  expect(toolIds(res.transcript)).toEqual(['src', 'pipe']);
});

// (f) Esc mid-batch: the turn throws AbortError and the transcript holds exactly one settled
// result per call of the round — no half-pushed state.
test('an abort fired mid-batch throws AbortError with one settled result per call', async () => {
  const turn = new AbortController();
  const plugins = readPlugin([
    { ...readDef('t:one'), run: async (_a: unknown, ctx: unknown) => {
      const signal = (ctx as { signal?: AbortSignal }).signal;
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve();
        else signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      throw new DOMException('The operation was aborted.', 'AbortError');
    } },
    { ...readDef('t:two'), run: async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 60));
      return 'two';
    } },
  ]);
  assembleToolRegistry({ plugins: plugins as never, config: {}, repo: { list: async () => [] } as never });
  const run = runTurn([[
    { id: 'c1', name: 't__one', arguments: '{}' },
    { id: 'c2', name: 't__two', arguments: '{}' },
  ]], { signal: turn.signal });
  setTimeout(() => turn.abort(), 20);
  const thrown = await run.then(() => null, (e: unknown) => e);
  expect((thrown as { name?: string } | null)?.name).toBe('AbortError');
  const transcript = (thrown as { transcript?: Array<{ role: string; tool_call_id?: unknown }> }).transcript ?? [];
  // One settled result per call of the round, in call order — never two, never none.
  expect(toolIds(transcript)).toEqual(['c1', 'c2']);
});

// (g) A tool def declaring `serial: true` never joins a batch, even when it is read-only.
test('a serial:true read never joins a batch', async () => {
  const started: string[] = [];
  let releaseSerial!: (v: string) => void;
  const plugins = readPlugin([
    { ...readDef('t:serial'), serial: true, run: async () => {
      started.push('serial');
      await new Promise<string>((resolve) => { releaseSerial = resolve; });
      return 'serial done';
    } },
    { ...readDef('t:plain'), run: async () => { started.push('plain'); return 'plain done'; } },
  ]);
  assembleToolRegistry({ plugins: plugins as never, config: {}, repo: { list: async () => [] } as never });
  const run = runTurn([[
    { id: 'c1', name: 't__serial', arguments: '{}' },
    { id: 'c2', name: 't__plain', arguments: '{}' },
  ]]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  // The plain read did not start inside the serial call's batch.
  expect(started).toEqual(['serial']);
  releaseSerial('serial done');
  const { res } = await run;
  expect(started).toEqual(['serial', 'plain']);
  expect(res.toolRuns.map((r) => r.outcome)).toEqual(['ok', 'ok']);
  expect(toolIds(res.transcript)).toEqual(['c1', 'c2']);
});

// (g2) `todo` and `set_outcome` never batch either — the never-batch bookkeeping tools.
// While the read is still out, neither has run; both land after it, in walk order.
test('todo and set_outcome never join a batch', async () => {
  const outcomes: unknown[] = [];
  const plan = createPlan();
  plan.exec({ action: 'add', items: [{ text: 'a', source: '<no source>' }] });
  let releaseRead!: (v: string) => void;
  const plugins = readPlugin([{ ...readDef('t:slow'), run: async () => {
    readStarted = true;
    await new Promise<string>((resolve) => { releaseRead = resolve; });
    return 'read done';
  } }]);
  let readStarted = false;
  assembleToolRegistry({ plugins: plugins as never, config: {}, repo: { list: async () => [] } as never });
  const run = runTurn([[
    { id: 'c1', name: 't__slow', arguments: '{}' },
    { id: 'c2', name: 'todo', arguments: '{"action":"list"}' },
    { id: 'c3', name: 'set_outcome', arguments: '{"status":"done"}' },
  ]], { toolCtx: { plan, setOutcome: (o: unknown) => { outcomes.push(o); } } as never });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Neither bookkeeping tool ran while the read was still out.
  expect(readStarted).toBe(true);
  expect(outcomes).toEqual([]);
  releaseRead('read done');
  const { res } = await run;
  expect(res.toolRuns.map((r) => [r.name, r.outcome])).toEqual([
    ['t:slow', 'ok'], ['todo', 'ok'], ['set_outcome', 'ok'],
  ]);
  expect(toolIds(res.transcript)).toEqual(['c1', 'c2', 'c3']);
});
