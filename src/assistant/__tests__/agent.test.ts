import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_ROUNDS_DEFAULT, MAX_TURN_TOKENS_DEFAULT, agentChat, apiHistory, maxRoundsOf, maxTurnTokensOf, openAiMessages, openaiUsageOf, transcriptSoFar } from '../agent';
import { toAnthropicMessages } from '../anthropic';
import { sha256, type ContentPart, type ImageRef } from '../images';
import { hostStateDir } from '../../config/load';
import { assembleToolRegistry } from '../../loader/tools';
import { makeFactory } from '../../loader/plugin';
import { VIEW_CAPS } from '../views';
import { TOOL_RESULT_MAX_CHARS_CEILING, TOOL_RESULT_MAX_CHARS_DEFAULT } from '../tool-result-cap';
import { png } from '../../__tests__/helpers/image-fixtures';
import { PLAN_REMINDER, createPlan } from '../plan';
import { TASK_WITHHELD } from '../conversation-turn';
import { findToolResult, resultData } from '../tool-results';
import { bulkyItems, hashOf } from '../recall';

test('agentChat runs a tool round and falls back to final content', async () => {
  // Assemble the registry so agentChat's dispatch to the real `memory` tool via
  // execChatTool works (the registry's current singleton is set here).
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });

  // Fake LLM that returns one tool call (memory list) then a final answer.
  const calls: string[] = [];
  const fakeRound = async (messages: any[], opts: any) => {
    calls.push('round');
    if (calls.length === 1) {
      opts.onDelta?.('thinking');
      return { reasoning: '', content: 'thinking', finishReason: 'tool_calls', toolCalls: [{ id: '1', name: 'memory', arguments: '{"action":"list"}' }] };
    }
    opts.onDelta?.('done');
    return { reasoning: '', content: 'done', finishReason: 'stop', toolCalls: [] };
  };

  const res = await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't',
    onLiveCommit: () => {}, onLive: () => {},
    // stub chatRound via opts.chatRound — real impl reads opts.chatRound if present
    chatRound: fakeRound,
  });

  expect(res.content).toBe('done');
  expect(calls.length).toBe(2);
});

test('agentChat confirms a write-flagged tool and skips confirmation for a read-only one', async () => {
  // Two ai-tools: `t:save` (write: true) and `t:read` (no write). Both carry a
  // stub `run` so no real file/system side effect happens.
  const make = makeFactory({});
  const plugins = [
    make('t', {
      aiTools: [
        { type: 'function', function: { name: 't:save', description: 'save', parameters: { type: 'object', properties: {} } }, write: true, run: async () => 'ok' },
        { type: 'function', function: { name: 't:read', description: 'read', parameters: { type: 'object', properties: {} } }, run: async () => 'ok' },
      ],
    }),
  ];
  assembleToolRegistry({ plugins, config: {}, repo: { list: async () => [] } as any });

  const confirmed: { name: string }[] = [];
  let n = 0;
  const fakeRound = async (messages: any[], opts: any) => {
    if (n++ === 0) { opts.onDelta?.('a'); return { reasoning: '', content: 'a', finishReason: 'tool_calls', toolCalls: [{ id: '1', name: 't:save', arguments: '{}' }] }; }
    if (n === 2) { opts.onDelta?.('b'); return { reasoning: '', content: 'b', finishReason: 'tool_calls', toolCalls: [{ id: '2', name: 't:read', arguments: '{}' }] }; }
    opts.onDelta?.('done');
    return { reasoning: '', content: 'done', finishReason: 'stop', toolCalls: [] };
  };

  const res = await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't',
    onLiveCommit: () => {}, onLive: () => {},
    confirmWrite: (name: string) => { confirmed.push({ name }); return true; },
    chatRound: fakeRound,
  });

  // Only the write tool paused for confirmation; the read-only one ran without.
  expect(confirmed.map((c) => c.name)).toEqual(['t:save']);
  expect(res.content).toBe('done');
  const writes = res.toolRuns.filter((r) => r.write).map((r) => r.name);
  expect(writes).toContain('t:save');
  expect(writes).not.toContain('t:read');
});

test('agentChat tags the model-facing tool result with OK / ERROR / DECLINED', async () => {
  const make = makeFactory({});
  const plugins = [
    make('t', {
      aiTools: [
        { type: 'function', function: { name: 't:ok', description: 'ok', parameters: { type: 'object', properties: {} } }, run: async () => 'saved' },
        { type: 'function', function: { name: 't:fail', description: 'fail', parameters: { type: 'object', properties: {} } }, run: async () => { throw new Error('boom'); } },
        { type: 'function', function: { name: 't:write', description: 'write', parameters: { type: 'object', properties: {} } }, write: true, run: async () => 'wrote' },
      ],
    }),
  ];
  assembleToolRegistry({ plugins, config: {}, repo: { list: async () => [] } as any });

  // The model sees a tool result only by reading the messages of the NEXT round, so
  // collect every `role: 'tool'` content as the rounds advance.
  const seen: string[] = [];
  let n = 0;
  const fakeRound = async (messages: any[]) => {
    for (const m of messages) if (m.role === 'tool') seen.push(m.content);
    const calls: Record<number, any> = {
      0: { content: '', finishReason: 'tool_calls', toolCalls: [{ id: '1', name: 't:ok', arguments: '{}' }] },
      1: { content: '', finishReason: 'tool_calls', toolCalls: [{ id: '2', name: 't:fail', arguments: '{}' }] },
      2: { content: '', finishReason: 'tool_calls', toolCalls: [{ id: '3', name: 't:write', arguments: '{}' }] },
      3: { content: 'done', finishReason: 'stop', toolCalls: [] },
    };
    return calls[n++];
  };

  await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't',
    onLiveCommit: () => {}, onLive: () => {},
    confirmWrite: () => false, // declines `t:write` → DECLINED
    chatRound: fakeRound,
  });

  expect(seen).toContain('OK: saved\n[call id: 1]');
  expect(seen).toContain('ERROR: boom\n[call id: 2]');
  expect(seen.some((s) => s.startsWith('DECLINED:'))).toBe(true);
});

test("a result's call id reaches the model, never the session or the trail, and never after a frame's closing tag", async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const extraTools = [
    { type: 'function', function: { name: 'demo:plain', description: 'p', parameters: { type: 'object', properties: {} } }, run: async () => 'saved' },
    { type: 'function', function: { name: 'demo:framed', description: 'f', parameters: { type: 'object', properties: {} } }, run: async () => 'the words\n<parent-answer n=abc12345>\nthe answer\n</parent-answer n=abc12345>' },
  ] as any;
  const rounds: any[][] = [];
  const chatRound = async (m: any[]) => {
    rounds.push(m);
    if (rounds.length === 1) return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'demo__plain', arguments: '{}' }, { id: 'c2', name: 'demo__framed', arguments: '{}' }] };
    return { reasoning: '', content: 'done', finishReason: 'stop', toolCalls: [] };
  };
  const r = await agentChat([{ role: 'user', content: 'go' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, extraTools, chatRound } as any);
  const wire = rounds[1]!.filter((m) => m.role === 'tool');
  expect(wire[0].content).toBe('OK: saved\n[call id: c1]');
  // A framed result ends with its closing tag: the id is not put after it.
  expect(wire[1].content).toBe('OK: the words\n<parent-answer n=abc12345>\nthe answer\n</parent-answer n=abc12345>');
  // What the session keeps is the result as the tool returned it.
  const kept = r.transcript.filter((m) => m.role === 'tool').map((m) => m.content);
  expect(kept).toEqual(['OK: saved', 'OK: the words\n<parent-answer n=abc12345>\nthe answer\n</parent-answer n=abc12345>']);
  expect(r.toolRuns.map((t) => t.detail)).toEqual(['saved', 'the words\n<parent-answer n=abc12345>\nthe answer\n</parent-answer n=abc12345>']);
});

// Runs a two-round turn (one tool call, then a final answer) against a tool
// returning `result`, with `opts` merged into agentChat's own options. Returns the
// content of the `role: 'tool'` message the SECOND round was actually sent — the
// model's next request — and the finished AgentResult (for `toolRuns`). Named
// differently from the OTHER `runOneToolTurn` below (a `(run, extra)` helper the
// view tests share) — same-named top-level function declarations in one module
// silently shadow each other, and the later one wins for every caller.
async function runToolTurnWithResult(toolDef: Record<string, unknown>, result: unknown, opts: Record<string, unknown> = {}) {
  const make = makeFactory({});
  const plugins = [make('t', { aiTools: [{ ...toolDef, run: async () => result }] })];
  assembleToolRegistry({ plugins, config: {}, repo: { list: async () => [] } as any });
  let sent = '';
  let n = 0;
  const fakeRound = async (messages: any[]) => {
    if (n === 1) sent = messages.find((m: any) => m.role === 'tool')?.content ?? '';
    const calls: Record<number, any> = {
      0: { content: '', finishReason: 'tool_calls', toolCalls: [{ id: '1', name: (toolDef as any).function.name, arguments: '{}' }] },
      1: { content: 'done', finishReason: 'stop', toolCalls: [] },
    };
    return calls[n++];
  };
  const res = await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLiveCommit: () => {}, onLive: () => {}, chatRound: fakeRound, ...opts,
  });
  return { sent, res };
}

test('a tool returning 400k characters is cut to at most the cap plus the note before it joins the model\'s history', async () => {
  const big = 'A'.repeat(390_000) + 'Z'.repeat(10_000); // 400,000 characters, as in the issue
  const def = { type: 'function', function: { name: 't:big', description: 'big', parameters: { type: 'object', properties: {} } } };
  const { sent, res } = await runToolTurnWithResult(def, big);

  const rawSent = `OK: ${big}`; // what the tool result becomes before capping
  expect(rawSent.length).toBe(400_004);
  const note = `\n… [cut: ${TOOL_RESULT_MAX_CHARS_DEFAULT} of ${rawSent.length} characters — the whole text is kept: pipe this call's data to a command (stdinFrom) and take the part you need]\n`;
  // At most the DEFAULT cap plus the note.
  expect(sent.length).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS_DEFAULT + note.length + '\n[call id: 1]'.length);
  expect(sent).toContain(note);
  expect(sent.startsWith('OK: ')).toBe(true);

  // The view / trail is UNCHANGED — the tool run keeps the whole, uncapped result.
  const run = res.toolRuns.find((r) => r.name === 't:big')!;
  expect(run.detail).toBe(big);
  expect((run.detail as string).length).toBe(400_000);
});

test('a per-tool maxResultChars overrides the conversation default, clamped to the hard ceiling', async () => {
  // 250,004 chars ("OK: " + 250,000) — over the hard ceiling (200,000), so a tool
  // that asks for more than the ceiling is still capped AT the ceiling, not at what
  // it asked for.
  const huge = 'B'.repeat(250_000);
  const def = { type: 'function', function: { name: 't:wide', description: 'wide', parameters: { type: 'object', properties: {} } }, maxResultChars: 500_000 };
  // The conversation's own default is tiny (100) — proof the per-tool cap wins.
  const { sent } = await runToolTurnWithResult(def, huge, { toolResultMaxChars: 100 });

  const rawLen = `OK: ${huge}`.length;
  expect(rawLen).toBe(250_004);
  const note = `\n… [cut: ${TOOL_RESULT_MAX_CHARS_CEILING} of ${rawLen} characters — the whole text is kept: pipe this call's data to a command (stdinFrom) and take the part you need]\n`;
  expect(sent.length).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS_CEILING + note.length + '\n[call id: 1]'.length);
  expect(sent.length).toBeGreaterThan(100); // NOT capped at the conversation's tiny default
  expect(sent).toContain(note);
});

test('a tool result under the per-tool cap (even over the ceiling) is not cut at all', async () => {
  const small = 'C'.repeat(1000);
  const def = { type: 'function', function: { name: 't:tiny', description: 'tiny', parameters: { type: 'object', properties: {} } }, maxResultChars: 500_000 };
  const { sent } = await runToolTurnWithResult(def, small);
  expect(sent).toBe(`OK: ${small}\n[call id: 1]`);
});

test('the conversation\'s toolResultMaxChars (from ai.toolResultMaxChars) caps a small result too', async () => {
  const text = 'D'.repeat(500);
  const def = { type: 'function', function: { name: 't:small', description: 'small', parameters: { type: 'object', properties: {} } } };
  const { sent } = await runToolTurnWithResult(def, text, { toolResultMaxChars: 100 });
  const rawLen = `OK: ${text}`.length;
  expect(sent).toContain(`cut: 100 of ${rawLen} characters`);
  expect(sent.length).toBeLessThan(rawLen);
});

test('a cut result\'s note names the recall id the res item has', async () => {
  const big = 'A'.repeat(60_000);
  const def = { type: 'function', function: { name: 't:report', description: 'r', parameters: { type: 'object', properties: {} } } };
  const { sent, res } = await runToolTurnWithResult(def, big, { toolResultMaxChars: 1000 });
  const tool = res.transcript.find((m) => m.role === 'tool')!;
  const [item] = bulkyItems([...res.transcript], 4096, resultData);
  expect(item!.id).toBe(`res:${hashOf(big).slice(0, 8)}`);
  expect(sent).toContain(`recall("${item!.id}")`);
  // The item holds the tool's own result, never the cut copy.
  expect(resultData(tool)).toBe(big);
});

test('a cut result of the recall tool itself says pipe, not recall', async () => {
  const big = 'A'.repeat(60_000);
  const def = { type: 'function', function: { name: 'recall', description: 'r', parameters: { type: 'object', properties: {} } } };
  // The extra def wins the bare name over the registry's own `recall`, so the cut
  // site sees the call as `recall` — what the pipe route keys on.
  const extraTools = [{ ...def, run: async () => big }];
  const { sent } = await runToolTurnWithResult(def, big, { toolResultMaxChars: 1000, extraTools });
  expect(sent).toContain("the whole text is kept: pipe this call's data to a command (stdinFrom)");
  expect(sent).not.toContain('recall(');
});

test('a cut result the tool kept no data for says so and names no recall', async () => {
  const big = 'A'.repeat(60_000);
  const def = { type: 'function', function: { name: 't:nodata', description: 'n', parameters: { type: 'object', properties: {} } } };
  const { sent, res } = await runToolTurnWithResult(def, { text: big, raw: null }, { toolResultMaxChars: 1000 });
  expect(sent).toContain('the tool kept no data beside its text');
  expect(sent).not.toContain('recall(');
  // The result carries the "no data" marker, not a copy of the text.
  const tool = res.transcript.find((m) => m.role === 'tool')!;
  expect(tool.raw).toBeNull();
});

test('a cut failed result says no data is kept, not recall', async () => {
  const big = 'E'.repeat(60_000);
  const def = { type: 'function', function: { name: 't:fail', description: 'f', parameters: { type: 'object', properties: {} } } };
  // The extra def wins the name and throws: the catch path leaves `whole` undefined,
  // and `keptRaw` keeps nothing for an error outcome.
  const extraTools = [{ ...def, run: async () => { throw new Error(big); } }];
  const { sent } = await runToolTurnWithResult(def, 'unused', { toolResultMaxChars: 1000, extraTools });
  expect(sent).toContain('the tool kept no data beside its text');
  expect(sent).not.toContain('recall(');
});

test('a turn hands back its full transcript, so the next turn replays the tool calls and their results', async () => {
  // Keeping only the final TEXT of each assistant turn would show the model a
  // conversation where, by the third turn, it has two in-context examples of
  // "the user asked for a change → I said done" with no tool call and no tool
  // result in sight — so it imitates them: narrating the change and guessing at
  // state instead of calling the tool. No prompt overrides examples in history.
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  let n = 0;
  const turnOne = async (_m: any[], opts: any) => {
    n++;
    if (n === 1) return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'call_1', name: 'memory', arguments: '{"action":"list"}' }] };
    opts.onDelta?.('listed');
    return { reasoning: '', content: 'listed', finishReason: 'stop', toolCalls: [] };
  };
  const first = await agentChat([{ role: 'user', content: 'list memory' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound: turnOne });

  expect(first.transcript.map((m) => m.role)).toEqual(['assistant', 'tool', 'assistant']);
  expect((first.transcript[0] as any).tool_calls[0]).toEqual({ id: 'call_1', type: 'function', function: { name: 'memory', arguments: '{"action":"list"}' } });
  expect(first.transcript[1]).toMatchObject({ role: 'tool', tool_call_id: 'call_1' });
  expect(first.transcript[2]).toEqual({ role: 'assistant', content: 'listed' });

  // The caller's API-side history is: what it sent + the transcript. Display-only
  // fields never travel, and a background result speaks to the model as the user.
  const history = apiHistory([
    { role: 'system', content: 'old system' },
    { role: 'user', content: 'list memory' },
    ...first.transcript,
    { role: 'assistant', content: 'shown', process: 'narration', toolRuns: [{}], live: 'x', reasoning: 'y' } as any,
    { role: 'bg', content: 'job finished' },
  ]);
  expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'assistant', 'user']);
  expect(Object.keys(history[4]!).sort()).toEqual(['content', 'role']);
  expect((history[1] as any).tool_calls).toHaveLength(1);

  // Turn two sees turn one's call and result verbatim.
  let seen: any[] = [];
  const turnTwo = async (messages: any[], opts: any) => { seen = messages; opts.onDelta?.('ok'); return { reasoning: '', content: 'ok', finishReason: 'stop', toolCalls: [] }; };
  await agentChat([...history, { role: 'user', content: 'again' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound: turnTwo });
  expect(seen.some((m) => m.role === 'tool' && m.tool_call_id === 'call_1')).toBe(true);
  expect(seen.some((m) => m.role === 'assistant' && m.tool_calls?.[0]?.id === 'call_1')).toBe(true);
});

test('apiHistory never leaves a tool result without the call that asked for it', () => {
  // Providers reject an orphaned `tool` message (and a tool_calls message with a
  // missing result). A history cut mid-pair — by compaction or a cancelled turn —
  // must drop the broken pair rather than poison every later request.
  const cut = apiHistory([
    { role: 'tool', tool_call_id: 'gone', content: 'orphan' },
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'x', arguments: '{}' } }] } as any,
    { role: 'user', content: 'interrupted before the result' },
  ]);
  expect(cut.map((m) => m.role)).toEqual(['user', 'user']);
});

test('a qualified tool name travels to the provider in a form it accepts, and comes back as itself', async () => {
  // Providers validate tool names against ^[a-zA-Z0-9_-]{1,128}$ — a plugin's
  // `name:tool` is rejected with a 400 before the model ever runs. The colon is
  // the host's own convention, so it is translated at the wire and nowhere else.
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const ran: unknown[] = [];
  const extraTools = [{ type: 'function', function: { name: 'demo:get_thing', description: 'd', parameters: { type: 'object', properties: {} } }, run: async (args: unknown) => { ran.push(args); return 'thing'; } }] as any;
  let sent: any[] = [];
  let round = 0;
  const chatRound = async (_m: any[], opts: any) => {
    round++;
    sent = opts.tools;
    if (round === 1) return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'demo__get_thing', arguments: '{"id":7}' }] };
    opts.onDelta?.('ok');
    return { reasoning: '', content: 'ok', finishReason: 'stop', toolCalls: [] };
  };
  const res = await agentChat([{ role: 'user', content: 'go' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, extraTools, chatRound });

  const names = sent.map((t) => t.function.name);
  expect(names).toContain('demo__get_thing');
  expect(names.every((n: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(n))).toBe(true);
  expect(ran).toEqual([{ id: 7 }]);
  // Inside the host the tool keeps its real name — in the trail the person sees…
  expect(res.toolRuns.map((r) => r.name)).toEqual(['demo:get_thing']);
  // …while the transcript replays what the provider saw, so the next turn is consistent.
  expect((res.transcript[0] as any).tool_calls[0].function.name).toBe('demo__get_thing');
});

test('a plugin ai-tool is sent to the provider ONCE, though it reaches agentChat twice', async () => {
  // Exactly what the app does: the registry holds the plugin's aiTools as a group
  // (so they are among the base tools), and the chat passes the same tools again as
  // `extraTools`, for their `run`. The provider rejects a duplicate name with 400
  // before the model runs — with a real plugin enabled, every message failed.
  const make = makeFactory({});
  const plugin = make('acme-tracker', {
    aiTools: [{
      type: 'function',
      function: { name: 'open_issue', description: 'open', parameters: { type: 'object', properties: {} } },
      run: () => 'opened',
    }],
  });
  const reg = assembleToolRegistry({ plugins: [plugin], config: {}, repo: { list: async () => [] } as any });
  const pluginAiTools = reg.groups.filter((g) => g.id.endsWith(':aiTools')).flatMap((g) => g.tools);
  expect(pluginAiTools).toHaveLength(1);

  let sent: Array<{ function: { name: string } }> = [];
  await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't',
    extraTools: pluginAiTools as never,
    chatRound: async (_messages, o) => {
      sent = (o as { tools: typeof sent }).tools;
      return { content: 'hello', reasoning: '', finishReason: 'stop', toolCalls: [] };
    },
  });
  const names = sent.map((t) => t.function.name);
  // …under the name the plugin gave it: the model sees `open_issue`, not
  // `acme-tracker__open_issue`.
  expect(names.filter((n) => n.endsWith('open_issue'))).toEqual(['open_issue']);
  // …and no name at all is declared twice.
  expect(new Set(names).size).toBe(names.length);
});

test('on demand, a write tool that is not loaded is refused before any y/n, and runs once loaded', async () => {
  const make = makeFactory({});
  let ran = 0;
  const plugins = [
    make('t', {
      aiTools: [
        { type: 'function', function: { name: 'save_it', description: 'Save it.', parameters: { type: 'object', properties: {} } }, write: true, run: async () => { ran++; return 'saved'; } },
      ],
    }),
  ];
  assembleToolRegistry({ plugins, config: {}, repo: { list: async () => [] } as any });
  const asked: string[] = [];
  const sentTools: string[][] = [];
  const script = [
    { id: '1', name: 'save_it', arguments: '{}' },
    { id: '2', name: 'tools_load', arguments: '{"names":["save_it"]}' },
    { id: '3', name: 'save_it', arguments: '{}' },
  ];
  const fakeRound = async (_messages: any[], opts: any) => {
    sentTools.push(opts.tools.map((t: any) => t.function.name));
    const call = script.shift();
    return call ? { content: '', reasoning: '', finishReason: 'tool_calls', toolCalls: [call] } : { content: 'done', reasoning: '', finishReason: 'stop', toolCalls: [] };
  };
  const res = await agentChat([{ role: 'user', content: 'save' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLiveCommit: () => {}, onLive: () => {},
    chatRound: fakeRound, toolLoading: 'onDemand', confirmWrite: (name) => { asked.push(name); return true; },
  });
  expect(res.toolRuns.map((r) => r.outcome)).toEqual(['error', 'ok', 'applied']);
  expect(asked).toEqual(['save_it']); // once — for the call that ran
  expect(ran).toBe(1);
  expect(sentTools[0]).not.toContain('save_it');
  expect(sentTools[2]).toContain('save_it');
});

// A turn that throws — Esc, a provider error — has still done what it did before. The
// error that comes out is the one thrown (an AbortError stays an AbortError), carrying
// the transcript so far for the caller's history.
test('agentChat rethrows the same error with the turn so far on it', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const stop = new DOMException('The operation was aborted.', 'AbortError');
  let n = 0;
  const fakeRound = async () => {
    if (n++ === 0) return { content: '', reasoning: '', finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'memory', arguments: '{"action":"list"}' }] };
    throw stop;
  };
  const thrown = await agentChat([{ role: 'user', content: 'hi' }], { onLiveCommit: () => {}, chatRound: fakeRound }).catch((e) => e);
  expect(thrown).toBe(stop);
  expect(thrown.name).toBe('AbortError');
  expect(transcriptSoFar(thrown).map((m) => m.role)).toEqual(['assistant', 'tool']);
  expect(transcriptSoFar(thrown)[1]!.tool_call_id).toBe('c1');
  // The question the caller passed in is its own, not part of the turn.
  expect(transcriptSoFar(thrown).some((m) => m.role === 'user')).toBe(false);
  expect(transcriptSoFar(new Error('no turn'))).toEqual([]);
});

// One round that calls the tool `demo:show` (whose `run` is given), then an answer.
async function runOneToolTurn(run: (args: unknown, ctx: any) => unknown, extra: Record<string, unknown> = {}) {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const extraTools = [{ type: 'function', function: { name: 'demo:show', description: 'd', parameters: { type: 'object', properties: {} } }, run }] as any;
  let round = 0;
  const chatRound = async (_m: any[], opts: any) => {
    round++;
    if (round === 1) return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'demo__show', arguments: '{}' }] };
    opts.onDelta?.('ok');
    return { reasoning: '', content: 'ok', finishReason: 'stop', toolCalls: [] };
  };
  return agentChat([{ role: 'user', content: 'go' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, extraTools, chatRound, ...extra } as any);
}

test('a live view reports every change, then its final phase, and nothing after', async () => {
  const seen: { phase: string; data: unknown; callId?: string; seq?: number }[] = [];
  let later: (() => void) | undefined;
  const r = await runOneToolTurn(async (_a, ctx) => {
    const v = ctx.liveView('console', { command: 'x', cwd: '~', text: '' });
    v.update({ command: 'x', cwd: '~', text: 'a' });
    later = () => v.update({ command: 'x', cwd: '~', text: 'late' });
    return 'ok';
  }, { onToolLive: (rec: any) => seen.push({ phase: rec.phase, data: rec.data, callId: rec.callId, seq: rec.seq }) });
  later!();
  expect(seen.map((s) => s.phase)).toEqual(['live', 'live', 'done']);
  expect(seen.at(-1)!.data).toEqual({ command: 'x', cwd: '~', text: 'a' });
  // The shape, not the provider's own tool-call id verbatim: `callId` is
  // `${turnKey}.${callSeq}#${n}`, random per turn, so two turns never share one —
  // this call is the turn's first (`callSeq` 0) and this view is its first (`n` 0).
  expect(seen.every((s) => /\.0#0$/.test(s.callId ?? '') && s.seq === 0)).toBe(true);
  expect(r.toolRuns[0]!.views).toEqual([expect.objectContaining({ kind: 'console', phase: 'done' })]);
});

test('two calls in one turn never collide, even when the provider\'s own ids do', async () => {
  // A test double (ScriptedModel) restarts its tool-call ids at `call_0` every
  // round, and some real servers send '' or reuse ids too — `callId` must not
  // depend on that id being unique across the turn.
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const extraTools = [{ type: 'function', function: { name: 'demo:show', description: 'd', parameters: { type: 'object', properties: {} } }, run: async (_a: unknown, ctx: any) => { ctx.liveView('console', { command: 'x' }); return 'ok'; } }] as any;
  let round = 0;
  const chatRound = async () => {
    round++;
    if (round <= 2) return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'call_0', name: 'demo__show', arguments: '{}' }] };
    return { reasoning: '', content: 'ok', finishReason: 'stop', toolCalls: [] };
  };
  const ids: string[] = [];
  await agentChat([{ role: 'user', content: 'go' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, extraTools, chatRound, onToolLive: (rec: any) => ids.push(rec.callId) } as any);
  // Each call reports live then done — same id both times, the two calls' own ids differ.
  expect(ids).toHaveLength(4);
  expect(ids[0]).toBe(ids[1]);
  expect(ids[2]).toBe(ids[3]);
  expect(ids[0]).not.toBe(ids[2]);
  expect(ids[0]).toMatch(/\.0#0$/);
  expect(ids[2]).toMatch(/\.1#0$/);
  // Same turn key on both — only the call's own sequence tells them apart.
  expect(ids[0]!.split('.')[0]).toBe(ids[2]!.split('.')[0]);
});

test('a tool that throws keeps its view, marked failed', async () => {
  const phases: string[] = [];
  const r = await runOneToolTurn(async (_a, ctx) => { ctx.liveView('console', { command: 'x' }); throw new Error('boom'); }, { onToolLive: (rec: any) => phases.push(rec.phase) });
  expect(phases).toEqual(['live', 'failed']);
  expect(r.toolRuns[0]!.views?.[0]?.phase).toBe('failed');
});

test('a discarded view goes, and a one-off reportView — old form included — lands as done', async () => {
  const seen: string[] = [];
  const r = await runOneToolTurn(async (_a, ctx) => {
    ctx.liveView('console', { command: 'gone' }).discard();
    ctx.reportView({ kind: 'console', command: 'old', text: 't', exitCode: 0, ms: 1, cwd: '~' });
    return 'ok';
  }, { onToolLive: (rec: any) => seen.push(`${rec.data.command}:${rec.phase}`) });
  expect(seen).toEqual(['gone:live', 'old:live', 'gone:discarded', 'old:done']);
  expect(r.toolRuns[0]!.views?.map((v) => (v.data as { command: string }).command)).toEqual(['old']);
});

test('data that is not JSON or too big is dropped and the previous state stays', async () => {
  const datas: unknown[] = [];
  await runOneToolTurn(async (_a, ctx) => {
    const v = ctx.liveView('card', { n: 1 });
    v.update({ big: 'x'.repeat(70_000) });
    return 'ok';
  }, { onToolLive: (rec: any) => datas.push(rec.data) });
  expect(datas).toEqual([{ n: 1 }, { n: 1 }]);
});

// A console view's data is capped where it is collected, so a session file stays
// bounded whichever path handed the data over — including the legacy one-argument form.
test('a legacy console reportView is capped like any other console view', async () => {
  let captured: { command: string } | undefined;
  const r = await runOneToolTurn(async (_a, ctx) => {
    ctx.reportView({ kind: 'console', command: 'c'.repeat(VIEW_CAPS.command + 50), text: 'x', exitCode: 0, ms: 1, cwd: '~' });
    return 'ok';
  }, { onToolLive: (rec: any) => { captured = rec.data; } });
  expect(captured!.command).toHaveLength(VIEW_CAPS.command + 1);
  expect((r.toolRuns[0]!.views?.[0]!.data as { command: string }).command).toHaveLength(VIEW_CAPS.command + 1);
});

// A model can send a tool call whose function.arguments is not valid JSON (seen in
// practice: a stream that ended mid-arguments). Stored as it arrived, that poisons
// every later request with a 400 from the provider — forever. So a call that does not
// parse to a JSON object must not run, and must leave the history syntactically valid.
test('a tool call with truncated (invalid) JSON arguments is refused, not run, and the history stays valid', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  let ran = 0;
  const extraTools = [{ type: 'function', function: { name: 'demo:show', description: 'd', parameters: { type: 'object', properties: {} } }, run: async () => { ran++; return 'shown'; } }] as any;
  let round = 0;
  let nextRoundMessages: any[] = [];
  const chatRound = async (messages: any[], opts: any) => {
    round++;
    if (round === 1) return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'demo__show', arguments: '{"a": "x' }] };
    nextRoundMessages = messages;
    opts.onDelta?.('ok');
    return { reasoning: '', content: 'ok', finishReason: 'stop', toolCalls: [] };
  };
  const res = await agentChat([{ role: 'user', content: 'go' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, extraTools, chatRound });

  expect(ran).toBe(0);
  const toolMsg = nextRoundMessages.find((m) => m.role === 'tool');
  expect(toolMsg.content).toContain('not valid JSON');
  const asstMsg = nextRoundMessages.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length);
  expect(asstMsg.tool_calls[0].function.arguments).toBe('{}');
  expect(res.toolRuns[0]!.outcome).toBe('error');
});

// Valid JSON that is not an object (an array here) is just as unusable to a tool as
// invalid JSON — same refusal.
test('a tool call whose arguments parse to a JSON array (not an object) is refused the same way', async () => {
  let ran = 0;
  const r = await runOneToolTurnWithArgs('[1,2]', async () => { ran++; return 'shown'; });
  expect(ran).toBe(0);
  expect(r.toolRuns[0]!.outcome).toBe('error');
  expect(String(r.toolRuns[0]!.detail)).toContain('not valid JSON');
});

// Empty arguments keep today's meaning: {} and the tool runs — some providers send ''
// for a tool with no parameters. But '' itself is not valid JSON (apiHistory would
// rewrite it on the NEXT turn) — so the call stored in history must already carry
// "{}", or a strict provider could reject THIS turn's own history on a later round.
test('empty arguments still mean {} and the tool still runs, and history gets "{}" too', async () => {
  let receivedArgs: unknown;
  const r = await runOneToolTurnWithArgs('', async (args) => { receivedArgs = args; return 'shown'; });
  expect(receivedArgs).toEqual({});
  expect(r.toolRuns[0]!.outcome).toBe('ok');
  const asstMsg = r.transcript.find((m) => m.role === 'assistant' && Array.isArray((m as any).tool_calls) && (m as any).tool_calls.length) as any;
  expect(asstMsg.tool_calls[0].function.arguments).toBe('{}');
});

// Same one-tool-call-then-answer shape as runOneToolTurn, but with the call's raw
// arguments string under the test's control.
async function runOneToolTurnWithArgs(rawArguments: string, run: (args: unknown, ctx: any) => unknown) {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const extraTools = [{ type: 'function', function: { name: 'demo:show', description: 'd', parameters: { type: 'object', properties: {} } }, run }] as any;
  let round = 0;
  const chatRound = async (_m: any[], opts: any) => {
    round++;
    if (round === 1) return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'demo__show', arguments: rawArguments }] };
    opts.onDelta?.('ok');
    return { reasoning: '', content: 'ok', finishReason: 'stop', toolCalls: [] };
  };
  return agentChat([{ role: 'user', content: 'go' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, extraTools, chatRound } as any);
}

// apiHistory repairs a session saved by an older host (or hand-edited): any
// stored tool_calls[].function.arguments that is not a string parsing to JSON becomes
// "{}", a good call is untouched, and the input array/messages are never mutated.
test('apiHistory repairs a stored tool call whose arguments are not valid JSON', () => {
  const badCall = { id: 'bad', type: 'function', function: { name: 'x', arguments: '{"path": "a", "ref": "f' } };
  const goodCall = { id: 'good', type: 'function', function: { name: 'y', arguments: '{"ok":true}' } };
  const input = [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: null, tool_calls: [badCall, goodCall] } as any,
    { role: 'tool', tool_call_id: 'bad', content: 'ERROR: …' } as any,
    { role: 'tool', tool_call_id: 'good', content: 'OK: …' } as any,
  ];
  const before = JSON.parse(JSON.stringify(input));

  const history = apiHistory(input);

  const asst = history.find((m) => m.role === 'assistant' && Array.isArray((m as any).tool_calls)) as any;
  expect(asst.tool_calls.find((c: any) => c.id === 'bad').function.arguments).toBe('{}');
  expect(asst.tool_calls.find((c: any) => c.id === 'good').function.arguments).toBe('{"ok":true}');
  expect(input).toEqual(before); // never mutated
});

// An image a tool hands back (`ctx.attachImage` — the `recall` tool bringing an
// attached image back) goes into the NEXT round as content parts on its own tool
// result: the transcript keeps the ref, the round's copy carries the `data:` URL, and
// each wire places the parts its own way — the OpenAI one as a user message after
// the run of tool results (a tool message cannot hold an image there), the Anthropic
// one as image blocks inside the `tool_result`.
test('an image attached by a tool reaches the next round as parts on its result, placed by each wire, and the transcript keeps the ref alone', async () => {
  const ref = { n: 1, name: 'shot.png', path: '/tmp/shot.png', sha256: 'f'.repeat(64), mime: 'image/png', bytes: 3 };
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const extraTools = [
    { type: 'function', function: { name: 'demo:show', description: 'd', parameters: { type: 'object', properties: {} } }, run: async (_a: unknown, ctx: any) => { ctx.attachImage({ ref, url: 'data:image/png;base64,AAAA' }); return 'here it is'; } },
    { type: 'function', function: { name: 'demo:other', description: 'd', parameters: { type: 'object', properties: {} } }, run: async () => 'noon' },
  ] as any;
  const rounds: any[][] = [];
  const chatRound = async (m: any[]) => {
    rounds.push(m);
    if (rounds.length === 1) return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'demo__show', arguments: '{}' }, { id: 'c2', name: 'demo__other', arguments: '{}' }] };
    return { reasoning: '', content: 'ok', finishReason: 'stop', toolCalls: [] };
  };
  const r = await agentChat([{ role: 'user', content: 'go' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, extraTools, chatRound, requestTail: () => 'SCREEN' } as any);
  const second = rounds[1]!;
  expect(second.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'user']);
  const parts: ContentPart[] = [{ type: 'text', text: 'OK: here it is\n[call id: c1]' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }];
  expect(second[2]).toEqual({ role: 'tool', tool_call_id: 'c1', content: parts });
  expect(second[3]).toEqual({ role: 'tool', tool_call_id: 'c2', content: 'OK: noon\n[call id: c2]' });
  // The screen tail stays the request's last message.
  expect(second[4].content).toBe('SCREEN');
  // The OpenAI wire: both results first as text, then the image in a user message
  // that says which tool it came from — never a user message between two results —
  // and the tail joins that message as its last part.
  const openai = openAiMessages(second);
  expect(openai.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'user']);
  expect(openai[2]).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'OK: here it is\n[call id: c1]' });
  expect(openai[4]).toEqual({ role: 'user', content: [{ type: 'text', text: '[image returned by demo__show — from the app, not a message from the person]' }, parts[1], { type: 'text', text: 'SCREEN' }] });
  // The Anthropic wire: the image block inside the result's own tool_result.
  const { messages: blocks } = toAnthropicMessages(second.slice(0, -1));
  expect(blocks.at(-1)!.content).toEqual([
    { type: 'tool_result', tool_use_id: 'c1', content: [{ type: 'text', text: 'OK: here it is\n[call id: c1]' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] },
    { type: 'tool_result', tool_use_id: 'c2', content: 'OK: noon\n[call id: c2]' },
  ]);
  // What is kept: the ref on the tool result, no bytes anywhere; the trail carries the mark.
  const kept = r.transcript.find((m) => m.role === 'tool' && m.tool_call_id === 'c1')!;
  expect(kept).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'OK: here it is', images: [ref] });
  expect(JSON.stringify(r.transcript)).not.toContain('AAAA');
  expect(r.toolRuns[0]!.images).toEqual([{ name: 'shot.png' }]);
  // The next turn's history keeps the ref, as it keeps a person's: the chat resolves
  // it again on the way out, and a stubbed one goes as its stub (src/assistant/recall.ts).
  expect(apiHistory(r.transcript).find((m) => m.role === 'tool' && m.tool_call_id === 'c1')).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'OK: here it is', images: [ref] });
});

// The return-value form: `{ text, images }` from a tool whose def says `returnsImages`.
// The bytes are told by their magic, stored under the host's state dir, and the
// result carries the ref; an undeclared tool's images are dropped with a note.
test('a tool returning { text, images } gets its images stored and sent as parts, and an undeclared tool gets a note instead', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const data = png(400, 300);
  const result = { text: 'two things', images: [{ bytes: data, name: 'shot.png' }] };
  const extraTools = [
    { type: 'function', function: { name: 'demo:show', description: 'd', parameters: { type: 'object', properties: {} } }, returnsImages: true, run: async () => result },
    { type: 'function', function: { name: 'demo:sneaky', description: 'd', parameters: { type: 'object', properties: {} } }, run: async () => result },
  ] as any;
  const rounds: any[][] = [];
  const logged: string[] = [];
  const chatRound = async (m: any[], opts: any) => {
    rounds.push(m);
    // The def reaches the provider without the host's own fields.
    for (const t of opts.tools) expect(Object.keys(t).sort()).toEqual(['function', 'type']);
    if (rounds.length === 1) return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'demo__show', arguments: '{}' }, { id: 'c2', name: 'demo__sneaky', arguments: '{}' }] };
    return { reasoning: '', content: 'ok', finishReason: 'stop', toolCalls: [] };
  };
  const r = await agentChat([{ role: 'user', content: 'go' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, extraTools, chatRound, toolCtx: { pushLog: (l: string) => logged.push(l) } } as any);
  const second = rounds[1]!;
  const hash = sha256(data);
  const url = `data:image/png;base64,${Buffer.from(data).toString('base64')}`;
  expect(second[2]).toEqual({ role: 'tool', tool_call_id: 'c1', content: [{ type: 'text', text: 'OK: two things\n[call id: c1]' }, { type: 'image_url', image_url: { url } }] });
  expect(second[3]).toEqual({ role: 'tool', tool_call_id: 'c2', content: 'OK: two things\n[1 image not sent: demo:sneaky does not declare returnsImages]\n[call id: c2]' });
  expect(logged).toEqual(['[tools] demo:sneaky: 1 image dropped — returnsImages not declared']);
  const kept = r.transcript.find((m) => m.role === 'tool' && m.tool_call_id === 'c1')!;
  expect(kept.images).toEqual([{ n: 0, name: 'shot.png', path: path.join(hostStateDir(), 'images', `${hash}.png`), sha256: hash, mime: 'image/png', bytes: data.length, width: 400, height: 300 }]);
  expect(fs.readFileSync((kept.images as ImageRef[])[0]!.path)).toEqual(Buffer.from(data));
  expect(JSON.stringify(r.transcript)).not.toContain('base64');
  expect(r.toolRuns.map((t) => t.images)).toEqual([[{ name: 'shot.png', width: 400, height: 300 }], undefined]);
  // The trail's detail is the text, never the object with the bytes in it.
  expect(r.toolRuns[0]!.detail).toBe('two things');
});

// The system prompt a caller can change mid-turn (the project's instructions after a
// `cd`): read before EVERY round and laid over the round's copy — never the history,
// never the transcript — and a round whose text is unchanged is sent as it was.
test('systemPrompt is read before every round and replaces the leading system message in the round\'s copy only', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  let sys = 'SYS one';
  const extraTools = [{ type: 'function', function: { name: 'demo:move', description: 'd', parameters: { type: 'object', properties: {} } }, run: async () => { sys = 'SYS two'; return 'moved'; } }] as any;
  const rounds: any[][] = [];
  const chatRound = async (m: any[], o: Record<string, unknown>) => {
    rounds.push(m);
    expect(o.systemPrompt).toBeUndefined(); // never spread into the round's options
    if (rounds.length === 1) return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'demo__move', arguments: '{}' }] };
    return { reasoning: '', content: 'ok', finishReason: 'stop', toolCalls: [] };
  };
  const input = [{ role: 'system', content: 'SYS one' }, { role: 'user', content: 'go' }];
  const r = await agentChat(input as any, { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, extraTools, chatRound, systemPrompt: () => sys } as any);
  expect(rounds[0]![0]).toBe(input[0]); // unchanged: the very message, not a copy
  expect(rounds[1]![0]).toEqual({ role: 'system', content: 'SYS two' });
  expect(input[0]!.content).toBe('SYS one');
  expect(r.transcript.some((m) => m.role === 'system')).toBe(false);
  // No system message yet: one is put first; an empty answer adds none.
  rounds.length = 0; sys = 'SYS three';
  await agentChat([{ role: 'user', content: 'go' }] as any, { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound: async (m: any[]) => { rounds.push(m); return { reasoning: '', content: 'ok', finishReason: 'stop', toolCalls: [] }; }, systemPrompt: () => sys } as any);
  expect(rounds[0]![0]).toEqual({ role: 'system', content: 'SYS three' });
  rounds.length = 0;
  await agentChat([{ role: 'user', content: 'go' }] as any, { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound: async (m: any[]) => { rounds.push(m); return { reasoning: '', content: 'ok', finishReason: 'stop', toolCalls: [] }; }, systemPrompt: () => '' } as any);
  expect(rounds[0]!.map((m) => m.role)).toEqual(['user']);
});

// `confirmedByPerson` is the loop's fact about ONE call: true only after its own y/n
// answered yes. A caller's toolCtx cannot forge it, and a run with no confirmation
// never sets it — it declines the write outright.
test('agentChat tells a tool whether the person said yes to this very call', async () => {
  const seen: unknown[] = [];
  const make = makeFactory({});
  const plugins = [make('t', { aiTools: [
    { type: 'function', function: { name: 't:save', description: 'save', parameters: { type: 'object', properties: {} } }, write: true, run: async (_a: unknown, ctx: Record<string, unknown>) => { seen.push(ctx.confirmedByPerson); return 'ok'; } },
    { type: 'function', function: { name: 't:read', description: 'read', parameters: { type: 'object', properties: {} } }, run: async (_a: unknown, ctx: Record<string, unknown>) => { seen.push(ctx.confirmedByPerson); return 'ok'; } },
  ] })];
  assembleToolRegistry({ plugins, config: {}, repo: { list: async () => [] } as any });
  const run = async (confirmWrite?: () => boolean) => {
    let n = 0;
    const fakeRound = async (_m: any[], opts: any) => {
      if (n++ === 0) { opts.onDelta?.('a'); return { reasoning: '', content: 'a', finishReason: 'tool_calls', toolCalls: [{ id: '1', name: 't:save', arguments: '{}' }, { id: '2', name: 't:read', arguments: '{}' }] }; }
      opts.onDelta?.('done');
      return { reasoning: '', content: 'done', finishReason: 'stop', toolCalls: [] };
    };
    await agentChat([{ role: 'user', content: 'hi' }], {
      baseUrl: 'http://x', model: 'm', token: 't', onLiveCommit: () => {}, onLive: () => {},
      toolCtx: { confirmedByPerson: true } as never,
      ...(confirmWrite ? { confirmWrite } : {}), chatRound: fakeRound,
    });
  };
  await run(() => true);
  expect(seen).toEqual([true, false]);
  seen.length = 0;
  // No confirmation at all: the write is declined and never runs; the read runs, and
  // the forged `true` in the caller's toolCtx is overwritten.
  await run();
  expect(seen).toEqual([false]);
});

// A caller that cannot ask the person passes no `confirmWrite`, and the loop declines
// every write for it: the tool never runs, the model is told why, and the decline is
// logged and reported like the person's own no. A read runs as ever.
test('agentChat with no confirmWrite declines every write and runs the reads', async () => {
  const ran: string[] = [];
  const make = makeFactory({});
  const plugins = [make('t', { aiTools: [
    { type: 'function', function: { name: 't:save', description: 'save', parameters: { type: 'object', properties: {} } }, write: true, run: async () => { ran.push('save'); return 'saved'; } },
    { type: 'function', function: { name: 't:pick', description: 'pick', parameters: { type: 'object', properties: { mode: { type: 'string' } } } }, write: (a: Record<string, unknown>) => a.mode === 'set', run: async (a: Record<string, unknown>) => { ran.push(`pick ${a.mode}`); return 'picked'; } },
    { type: 'function', function: { name: 't:read', description: 'read', parameters: { type: 'object', properties: {} } }, run: async () => { ran.push('read'); return 'read it'; } },
  ] })];
  assembleToolRegistry({ plugins, config: {}, repo: { list: async () => [] } as any });
  const sent: string[] = [];
  let n = 0;
  const chatRound = async (messages: any[], opts: any) => {
    for (const m of messages) if (m.role === 'tool') sent.push(m.content);
    if (n++ === 0) {
      opts.onDelta?.('a');
      return { reasoning: '', content: 'a', finishReason: 'tool_calls', toolCalls: [
        { id: '1', name: 't:save', arguments: '{}' },
        { id: '2', name: 't:pick', arguments: '{"mode":"set"}' },
        { id: '3', name: 't:pick', arguments: '{"mode":"get"}' },
        { id: '4', name: 't:read', arguments: '{}' },
      ] };
    }
    opts.onDelta?.('done');
    return { reasoning: '', content: 'done', finishReason: 'stop', toolCalls: [] };
  };
  const started: string[] = [];
  const ended: { name: string; outcome: string }[] = [];
  const logged: { name: string; outcome: string }[] = [];
  const res = await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLiveCommit: () => {}, onLive: () => {}, chatRound,
    onToolStart: (c) => started.push(c.name),
    onToolRun: (r) => ended.push({ name: r.name, outcome: r.outcome }),
    logToolRun: (e: any) => logged.push({ name: e.name, outcome: e.outcome }),
  });
  expect(ran).toEqual(['pick get', 'read']);
  const declined = sent.filter((c) => c.startsWith('DECLINED:'));
  expect(declined).toHaveLength(2);
  for (const d of declined) {
    expect(d).toContain('cannot ask the person');
    expect(d).toContain('in the chat');
  }
  expect(ended).toEqual([
    { name: 't:save', outcome: 'declined' }, { name: 't:pick', outcome: 'declined' },
    { name: 't:pick', outcome: 'ok' }, { name: 't:read', outcome: 'ok' },
  ]);
  expect(logged.filter((l) => l.outcome === 'declined').map((l) => l.name)).toEqual(['t:save', 't:pick']);
  // A declined call never began: only the calls that ran are started.
  expect(started).toEqual(['t:pick', 't:read']);
  expect(res.toolRuns.map((r) => r.outcome)).toEqual(['declined', 'declined', 'ok', 'ok']);
});

test('beforeRequest runs at every request boundary, after a round\'s results, and may replace what is sent', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const sent: any[][] = [];
  const chatRound = async (messages: any[], opts: any) => {
    sent.push(messages);
    if (sent.length === 1) {
      opts.onDelta?.('looking');
      return { reasoning: '', content: 'looking', finishReason: 'tool_calls', toolCalls: [{ id: '1', name: 'memory', arguments: '{"action":"list"}' }], usage: { promptTokens: 100, completionTokens: 10 } };
    }
    opts.onDelta?.('done');
    return { reasoning: '', content: 'done', finishReason: 'stop', toolCalls: [] };
  };
  const seen: { round: number; roles: string[]; measured?: number }[] = [];
  const res = await agentChat([{ role: 'system', content: 'S' }, { role: 'user', content: 'Q' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound,
    beforeRequest: async ({ round, transcript, measured }) => {
      seen.push({ round, roles: transcript.map((m) => m.role), measured });
      if (round === 1) return { messages: [{ role: 'system', content: 'S2' }, { role: 'user', content: 'Q2' }] };
    },
  });
  // Round 0 has nothing measured yet; at round 1 the call and its result are both in.
  expect(seen[0]).toEqual({ round: 0, roles: [], measured: undefined });
  expect(seen[1]!.round).toBe(1);
  expect(seen[1]!.roles).toEqual(['assistant', 'tool']);
  expect(seen[1]!.measured).toBeGreaterThan(110); // the round's figure and the result after it
  // What the hook gave is what the next round is sent — no call left without its result.
  expect(sent[1]!.map((m: any) => m.content)).toEqual(['S2', 'Q2']);
  // And the turn's transcript starts after it.
  expect(res.transcript.map((m) => [m.role, m.content])).toEqual([['assistant', 'done']]);
});

const DSML = (name: string) => `Let me look.\n<｜DSML｜function_calls>\n<｜DSML｜invoke name="${name}">\n<｜DSML｜parameter name="action" string="true">list</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜function_calls>`;

test('an answer holding a tool call written as text gets one corrective round, and the markup is never kept', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const sent: any[][] = [];
  const replies = [
    { content: DSML('search_in_files'), reasoning: '', toolCalls: [] },
    { content: '', reasoning: '', toolCalls: [{ id: '1', name: 'memory', arguments: '{"action":"list"}' }] },
    { content: 'Nothing remembered.', reasoning: '', toolCalls: [] },
  ];
  const chatRound = async (messages: any[], opts: any) => {
    sent.push(messages);
    const r = replies[sent.length - 1]!;
    if (r.content) opts.onDelta?.(r.content);
    return { ...r, finishReason: r.toolCalls.length ? 'tool_calls' : 'stop' };
  };
  const notes: string[] = [];
  const commits: [string, boolean][] = [];
  const res = await agentChat([{ role: 'user', content: 'what do you remember?' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, chatRound,
    onLiveCommit: (t, final) => { commits.push([t, final]); },
    onNote: (n: string) => { notes.push(n); },
  });
  expect(sent).toHaveLength(3);
  // The corrective round: told in one line, the unknown name answered with the tools that exist.
  const told = String(sent[1]!.at(-1).content);
  expect(sent[1]!.at(-1).role).toBe('user');
  expect(told).toMatch(/written as text/);
  expect(told).toMatch(/search_in_files/);
  expect(told).toMatch(/memory/);
  expect(notes).toEqual(['tool call written as text — asked again']);
  // What stays is the text around the markup, as a step — never the markup, never the answer.
  expect(commits[0]).toEqual(['Let me look.', false]);
  expect(res.content).toBe('Nothing remembered.');
  expect(JSON.stringify(res.transcript)).not.toContain('DSML');
});

test('a second call written as text in a row ends the turn with the note', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  let n = 0;
  const chatRound = async (_m: any[], opts: any) => { n++; opts.onDelta?.(DSML('memory')); return { reasoning: '', content: DSML('memory'), toolCalls: [], finishReason: 'stop' }; };
  const notes: string[] = [];
  const res = await agentChat([{ role: 'user', content: 'q' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound,
    onNote: (x: string) => { notes.push(x); },
  });
  expect(n).toBe(2);
  expect(notes).toEqual(['tool call written as text — asked again', 'tool call written as text again — the turn ends']);
  expect(res.content).toBe('Let me look.');
  expect(JSON.stringify(res.transcript)).not.toContain('DSML');
  // The known name is not called unknown.
  expect(JSON.stringify(res.transcript)).not.toMatch(/no tool named/);
});

const NAMELESS = `({questions:[{"header":"Build","question":"Ship it now?","options":[{"label":"Ship","description":"One commit."},{"label":"Wait","description":"Hold for review."}]}]})`;

test('a nameless call in the answer text is asked again — once — and the blob is never kept', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const sent: any[][] = [];
  const replies = [
    { content: NAMELESS, reasoning: '', toolCalls: [] },
    { content: 'Asked.', reasoning: '', toolCalls: [] },
  ];
  const chatRound = async (messages: any[], opts: any) => {
    sent.push(messages);
    const r = replies[sent.length - 1]!;
    if (r.content) opts.onDelta?.(r.content);
    return { ...r, finishReason: 'stop' };
  };
  const notes: string[] = [];
  const marks: { note: string; markup?: string }[] = [];
  const res = await agentChat([{ role: 'user', content: 'decide for me' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound,
    onNote: (n: string, d?: { markup?: string }) => { notes.push(n); marks.push({ note: n, ...(d?.markup !== undefined ? { markup: d.markup } : {}) }); },
  });
  // Exactly one re-ask: one corrective round, the turn's next round the model's own.
  expect(sent).toHaveLength(2);
  expect(sent[1]!.at(-1).role).toBe('user');
  const told = String(sent[1]!.at(-1).content);
  expect(told).toMatch(/written as text/);
  // `ask_user` is a tool the model has: nothing is named as missing.
  expect(told).not.toMatch(/no tool named/);
  expect(notes).toEqual(['tool call written as text — asked again']);
  // The note carries the blob as it was written — the evidence the journal keeps.
  expect(marks).toEqual([{ note: 'tool call written as text — asked again', markup: NAMELESS }]);
  expect(res.content).toBe('Asked.');
  expect(JSON.stringify(res.transcript)).not.toContain('questions');
});

test('a second nameless call in a row ends the turn — one ask in a row, until a real call re-arms it', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  let n = 0;
  const chatRound = async (_m: any[], opts: any) => { n++; opts.onDelta?.(NAMELESS); return { reasoning: '', content: NAMELESS, toolCalls: [], finishReason: 'stop' }; };
  const notes: string[] = [];
  await agentChat([{ role: 'user', content: 'q' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound,
    onNote: (x: string) => { notes.push(x); },
  });
  expect(n).toBe(2);
  expect(notes).toEqual(['tool call written as text — asked again', 'tool call written as text again — the turn ends']);
});

test('a real call between two nameless calls re-arms the ask: nameless, called, nameless — two asks, no turn end', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const replies = [
    { content: NAMELESS, toolCalls: [] as { id: string; name: string; arguments: string }[] },
    { content: '', toolCalls: [{ id: '1', name: 'memory', arguments: '{"action":"list"}' }] },
    { content: NAMELESS, toolCalls: [] },
    { content: 'Asked both times.', toolCalls: [] },
  ];
  let n = 0;
  const chatRound = async (_m: any[], opts: any) => {
    const r = replies[n++]!;
    if (r.content) opts.onDelta?.(r.content);
    return { reasoning: '', content: r.content, toolCalls: r.toolCalls, finishReason: r.toolCalls.length ? 'tool_calls' : 'stop' };
  };
  const notes: string[] = [];
  const res = await agentChat([{ role: 'user', content: 'q' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound,
    onNote: (x: string) => { notes.push(x); },
  });
  expect(n).toBe(4);
  expect(notes).toEqual(['tool call written as text — asked again', 'tool call written as text — asked again']);
  expect(res.content).toBe('Asked both times.');
});

test('a nameless call in a task: a claimed name reads as not available here, never as one the model wrote', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  // A task withholds `ask_user` (the task's own list, ./conversation-turn.ts): the blob
  // reads as that tool's shape, and that tool is not this run's to offer.
  const replies = [{ content: NAMELESS, toolCalls: [] }, { content: 'Carried on.', toolCalls: [] }];
  let n = 0;
  const chatRound = async (_m: any[], opts: any) => {
    const r = replies[n++]!;
    if (r.content) opts.onDelta?.(r.content);
    return { reasoning: '', content: r.content, toolCalls: [], finishReason: 'stop' };
  };
  const sent: any[][] = [];
  const chatRoundSeen = async (messages: any[], o: any) => { sent.push(messages); return chatRound(messages, o); };
  await agentChat([{ role: 'user', content: 'ask the person' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound: chatRoundSeen,
    withholdTools: TASK_WITHHELD,
  });
  const told = String(sent[1]!.at(-1).content);
  expect(told).toMatch(/ask_user is not available here/);
  // The name came from the shape's claim, not from the model's spelling: a tool the
  // host named is never reported as a name the model got wrong.
  expect(told).not.toMatch(/no tool named/);
});

test('a nameless blob beside a real call is stripped: never the step, never the history', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  let n = 0;
  const chatRound = async (_m: any[], opts: any) => {
    n++;
    if (n === 1) {
      const c = `Asking elsewhere first.\n${NAMELESS}`;
      opts.onDelta?.(c);
      return { reasoning: '', content: c, finishReason: 'tool_calls', toolCalls: [{ id: '1', name: 'memory', arguments: '{"action":"list"}' }] };
    }
    opts.onDelta?.('ok'); return { reasoning: '', content: 'ok', toolCalls: [], finishReason: 'stop' };
  };
  const commits: string[] = [];
  const res = await agentChat([{ role: 'user', content: 'q' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: (t) => { commits.push(t); }, chatRound,
  });
  expect(commits[0]).toBe('Asking elsewhere first.');
  expect(JSON.stringify(res.transcript)).not.toContain('questions');
  expect(res.transcript[0]!.content).toBe('Asking elsewhere first.');
});

test('the round cap is 150 by default, and a capped turn says its last step', async () => {
  let n = 0;
  // A different argument every round: the repeat guard (./tool-repeat.ts) ends a turn
  // whose calls are identical, and this test is about the round cap.
  const chatRound = async () => { n++; return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: `c${n}`, name: 'no_such_tool', arguments: `{"n":${n}}` }] }; };
  const res = await agentChat([{ role: 'user', content: 'loop' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound });
  expect(n).toBe(MAX_ROUNDS_DEFAULT);
  expect(MAX_ROUNDS_DEFAULT).toBe(150);
  expect(res.roundLimit).toBe(150);
  expect(res.limitKey).toBe('maxRounds');
  expect(res.lastStep).toBe('no_such_tool {"n":150}');
});

test('a turn whose caller named its cap says which key held it', async () => {
  let n = 0;
  const chatRound = async () => { n++; return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: `c${n}`, name: 'no_such_tool', arguments: '{}' }] }; };
  const res = await agentChat([{ role: 'user', content: 'loop' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound, maxRounds: 2, maxRoundsKey: 'taskRounds' });
  expect(res.roundLimit).toBe(2);
  expect(res.limitKey).toBe('taskRounds');
});

test('ai.maxRounds and ai.maxTurnTokens: whole numbers, 0 for none, else the default', () => {
  expect(maxRoundsOf(undefined)).toBe(150);
  expect(maxRoundsOf({ maxRounds: 40 })).toBe(40);
  expect(maxRoundsOf({ maxRounds: 0 })).toBe(0);
  expect(maxRoundsOf({ maxRounds: -1 })).toBe(150);
  expect(maxRoundsOf({ maxRounds: 2.5 })).toBe(150);
  expect(MAX_TURN_TOKENS_DEFAULT).toBe(2_000_000);
  expect(maxTurnTokensOf(undefined)).toBe(2_000_000);
  expect(maxTurnTokensOf({ maxTurnTokens: 0 })).toBe(0);
  expect(maxTurnTokensOf({ maxTurnTokens: 5000 })).toBe(5000);
  expect(maxTurnTokensOf({ maxTurnTokens: 'x' })).toBe(2_000_000);
});

test('maxRounds 0 is no round cap: a turn runs past 150 rounds', async () => {
  let n = 0;
  const chatRound = async (_m: any[], opts: any) => {
    n++;
    if (n > 160) opts.onDelta?.('finally');
    return n <= 160
      ? { content: '', reasoning: '', finishReason: 'tool_calls', toolCalls: [{ id: `c${n}`, name: 'no_such_tool', arguments: `{"n":${n}}` }] }
      : { content: 'finally', reasoning: '', finishReason: 'stop', toolCalls: [] };
  };
  const res = await agentChat([{ role: 'user', content: 'loop' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound, maxRounds: 0, maxTurnTokens: 0 });
  expect(n).toBe(161);
  expect(res.content).toBe('finally');
  expect(res.roundLimit).toBeUndefined();
});

test('maxTurnTokens ends the turn once reached — the request that crosses it is the last; cached prompt tokens do not count', async () => {
  let n = 0;
  const chatRound = async () => {
    n++;
    // 400 fresh + 100 answer = 500 a round; the cached 300 are not counted.
    return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: `c${n}`, name: 'no_such_tool', arguments: `{"n":${n}}` }], usage: { promptTokens: 700, cachedTokens: 300, completionTokens: 100 } };
  };
  const res = await agentChat([{ role: 'user', content: 'loop' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound, maxTurnTokens: 1200 });
  expect(n).toBe(3); // 500, 1000, 1500 — past 1200 after the third
  expect(res.roundLimit).toBe(3);
  expect(res.limitBy).toBe('tokens');
  expect(res.turnTokens).toBe(1500);
});

test('openaiUsageOf: created_cache_tokens is cacheWriteTokens — and absent means undefined, never 0', () => {
  expect(openaiUsageOf({ prompt_tokens: 100, completion_tokens: 5,
    prompt_tokens_details: { cached_tokens: 30, created_cache_tokens: 64 } })).toEqual(
    { promptTokens: 100, completionTokens: 5, cachedTokens: 30, cacheWriteTokens: 64 });
  const noWrite = openaiUsageOf({ prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 30 } });
  expect(noWrite?.cacheWriteTokens).toBeUndefined();
  expect(openaiUsageOf(null)).toBeUndefined();
});

test('beforeRequest may append messages after a round\'s results; they join the transcript', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const sent: any[][] = [];
  const chatRound = async (messages: any[]) => {
    sent.push(messages);
    return sent.length === 1
      ? { content: '', reasoning: '', finishReason: 'tool_calls', toolCalls: [{ id: '1', name: 'memory', arguments: '{"action":"list"}' }] }
      : { content: 'ok', reasoning: '', finishReason: 'stop', toolCalls: [] };
  };
  const res = await agentChat([{ role: 'user', content: 'Q' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound,
    beforeRequest: async ({ round }) => (round === 1 ? { append: [{ role: 'user', content: 'also this' }] } : undefined),
  });
  expect(sent[1]!.map((m: any) => m.role)).toEqual(['user', 'assistant', 'tool', 'user']);
  expect(sent[1]!.at(-1).content).toBe('also this');
  expect(res.transcript.map((m) => m.role)).toEqual(['assistant', 'tool', 'user', 'assistant']);
});

test('an answer that shows the tags as code is an answer, with no corrective round', async () => {
  let n = 0;
  const text = 'Use `<tool_call>` for that, e.g.\n```\n<invoke name="x">\n```';
  const chatRound = async (_m: any[], opts: any) => { n++; opts.onDelta?.(text); return { reasoning: '', content: text, toolCalls: [], finishReason: 'stop' }; };
  const res = await agentChat([{ role: 'user', content: 'q' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound });
  expect(n).toBe(1);
  expect(res.content).toBe(text);
});

test('after a corrective round the next boundary measures from that round\'s usage, not the whole history again', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  let n = 0;
  const big = 'S'.repeat(40_000); // ~10k tokens of system prompt, inside the reported prompt
  const chatRound = async (_m: any[], opts: any) => {
    n++;
    const content = n === 1 ? DSML('memory') : 'done';
    opts.onDelta?.(content);
    return { content, reasoning: '', toolCalls: [], finishReason: 'stop', usage: { promptTokens: 10_050, completionTokens: 50 } };
  };
  const seen: (number | undefined)[] = [];
  await agentChat([{ role: 'system', content: big }, { role: 'user', content: 'q' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound,
    beforeRequest: async ({ measured }) => { seen.push(measured); },
  });
  expect(seen[1]).toBeGreaterThan(10_100);
  expect(seen[1]).toBeLessThan(10_300); // the reported figure and the corrective line — not the system prompt again
});

test('a provider that reports no cache figure is counted by the growth of its prompt, so the budget does not end a long turn early', async () => {
  let n = 0;
  const chatRound = async (_m: any[], opts: any) => {
    n++;
    if (n > 30) { opts.onDelta?.('done'); return { reasoning: '', content: 'done', toolCalls: [], finishReason: 'stop', usage: { promptTokens: 101_000, completionTokens: 10 } }; }
    // A 100k prompt that grows by 30 tokens a round, and no cachedTokens at all.
    return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: `c${n}`, name: 'no_such_tool', arguments: `{"n":${n}}` }], usage: { promptTokens: 100_000 + n * 30, completionTokens: 10 } };
  };
  const res = await agentChat([{ role: 'user', content: 'loop' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound, maxTurnTokens: 200_000 });
  // Counted in full, 30 rounds of 100k would pass 200k at the second; by growth they do not.
  expect(n).toBe(31);
  expect(res.content).toBe('done');
  expect(res.roundLimit).toBeUndefined();
});

test('markup written beside a real tool call is stripped: never the step, never the history', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  let n = 0;
  const chatRound = async (_m: any[], opts: any) => {
    n++;
    if (n === 1) { const c = DSML('memory'); opts.onDelta?.(c); return { reasoning: '', content: c, finishReason: 'tool_calls', toolCalls: [{ id: '1', name: 'memory', arguments: '{"action":"list"}' }] }; }
    opts.onDelta?.('ok'); return { reasoning: '', content: 'ok', toolCalls: [], finishReason: 'stop' };
  };
  const commits: string[] = [];
  const res = await agentChat([{ role: 'user', content: 'q' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: (t) => { commits.push(t); }, chatRound });
  expect(commits[0]).toBe('Let me look.');
  expect(res.process).toBe('Let me look.');
  expect(JSON.stringify(res.transcript)).not.toContain('DSML');
  expect(res.transcript[0]!.content).toBe('Let me look.');
});

test('the plan reminder rides on the round\'s last result, and piping that result reads the data without it', async () => {
  const make = makeFactory({});
  const plugins = [make('t', { aiTools: [
    { type: 'function', function: { name: 't:read', description: 'read', parameters: { type: 'object', properties: {} } }, run: async () => 'the data' },
  ] })];
  assembleToolRegistry({ plugins, config: {}, repo: { list: async () => [] } as any });
  const plan = createPlan();
  plan.exec({ action: 'add', items: [{ text: 'a', source: '<no source>' }, { text: 'b', source: '<no source>' }] });
  let n = 0;
  const fakeRound = async () => (++n === 1
    ? { content: '', toolCalls: [{ id: 'c1', name: 't:read', arguments: '{}' }] }
    : { content: 'done', toolCalls: [] });
  const res = await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLiveCommit: () => {}, onLive: () => {},
    extraTools: plugins[0]!.aiTools as any, toolCtx: { plan }, chatRound: fakeRound as any,
  });
  const result = res.transcript.find((m) => m.role === 'tool')!;
  expect(result.content).toBe(`OK: the data\n\n${PLAN_REMINDER}`);
  // The person's trail never shows it.
  expect(res.toolRuns[0]!.detail).toBe('the data');
  expect(findToolResult(res.transcript, 'c1')).toMatchObject({ ok: true, text: 'the data' });
});

test('the plan reminder goes only to a result of work that ran, never to a failed or declined one', async () => {
  const make = makeFactory({});
  const plugins = [make('t', { aiTools: [
    { type: 'function', function: { name: 't:read', description: 'read', parameters: { type: 'object', properties: {} } }, run: async () => 'the data' },
    { type: 'function', function: { name: 't:fail', description: 'fail', parameters: { type: 'object', properties: {} } }, run: async () => { throw new Error('boom'); } },
    { type: 'function', function: { name: 't:save', description: 'save', parameters: { type: 'object', properties: {} } }, write: true, run: async () => 'saved' },
  ] })];
  assembleToolRegistry({ plugins, config: {}, repo: { list: async () => [] } as any });
  const plan = createPlan();
  plan.exec({ action: 'add', items: [{ text: 'a', source: '<no source>' }, { text: 'b', source: '<no source>' }] });
  let n = 0;
  const fakeRound = async () => {
    n++;
    // Round 1: nothing runs (a failure, a declined write) — no reminder yet.
    if (n === 1) return { reasoning: '', content: '', toolCalls: [{ id: 'c1', name: 't:fail', arguments: '{}' }, { id: 'c2', name: 't:save', arguments: '{}' }] };
    // Round 2: a read runs, then a failure — the reminder rides on the read.
    if (n === 2) return { reasoning: '', content: '', toolCalls: [{ id: 'c3', name: 't:read', arguments: '{}' }, { id: 'c4', name: 't:fail', arguments: '{}' }] };
    return { reasoning: '', content: 'done', toolCalls: [] };
  };
  const res = await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLiveCommit: () => {}, onLive: () => {},
    extraTools: plugins[0]!.aiTools as any, toolCtx: { plan }, chatRound: fakeRound as any,
    confirmWrite: () => false,
  });
  const byId = (id: string) => String(res.transcript.find((m) => m.role === 'tool' && m.tool_call_id === id)!.content);
  expect(byId('c1')).not.toContain(PLAN_REMINDER);
  expect(byId('c2')).toMatch(/^DECLINED/);
  expect(byId('c2')).not.toContain(PLAN_REMINDER);
  expect(byId('c3')).toContain(PLAN_REMINDER);
  expect(byId('c4')).not.toContain(PLAN_REMINDER);
});

test('the plan reminder never rides a set_outcome result: bookkeeping is not work', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const plan = createPlan();
  plan.exec({ action: 'add', items: [{ text: 'a', source: '<no source>' }, { text: 'b', source: '<no source>' }] });
  let n = 0;
  const fakeRound = async () => (++n === 1
    ? { content: '', toolCalls: [{ id: 'c1', name: 'set_outcome', arguments: '{"status":"done"}' }] }
    : { content: 'done', toolCalls: [] });
  const recorded: unknown[] = [];
  const res = await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLiveCommit: () => {}, onLive: () => {},
    toolCtx: { plan, setOutcome: (o: unknown) => { recorded.push(o); } }, chatRound: fakeRound as any,
  });
  const result = res.transcript.find((m) => m.role === 'tool')!;
  expect(String(result.content)).toContain('Outcome recorded');
  expect(String(result.content)).not.toContain(PLAN_REMINDER);
  expect(recorded).toHaveLength(1);
});

test('a known secret leaves a turn nowhere: not the result sent, the run, its raw data, a view, a change, the streamed answer or its reasoning', async () => {
  const { buildSecretSet, setActiveSecrets } = await import('../secrets');
  const token = 'agent-secret-value-1234567890';
  setActiveSecrets(buildSecretSet({}, { WIKI_TOKEN: token }));
  try {
    const seen: unknown[] = [];
    const run = async (_a: unknown, ctx: any) => {
      const v = ctx.liveView('console', { command: 'env', cwd: '~', text: '' });
      v.update({ command: 'env', cwd: '~', text: `WIKI_TOKEN=${token}` });
      ctx.reportChange({ title: '.env', before: '', after: `WIKI_TOKEN=${token}\n` });
      return { text: `framed: ${token}`, raw: token };
    };
    assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
    const extraTools = [{ type: 'function', function: { name: 'demo:show', description: 'd', parameters: { type: 'object', properties: {} } }, run }] as any;
    let round = 0;
    const chatRound = async (messages: any[], opts: any) => {
      round++;
      if (round === 1) return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'demo__show', arguments: '{}' }] };
      seen.push(messages);
      const answer = `The token is ${token}.`;
      opts.onReasoning?.(answer.slice(0, 20));
      opts.onReasoning?.(answer.slice(20));
      for (let i = 0; i < answer.length; i += 5) opts.onDelta?.(answer.slice(i, i + 5));
      return { reasoning: '', content: answer, finishReason: 'stop', toolCalls: [] };
    };
    let live = '';
    let reasoning = '';
    const res = await agentChat([{ role: 'user', content: 'go' }], {
      baseUrl: 'http://x', model: 'm', token: 't', extraTools, chatRound,
      onLive: (d: string) => { live += d; },
      onLiveCommit: (c: string) => seen.push(c),
      onReasoning: (d: string) => { reasoning += d; },
      onToolLive: (rec: unknown) => seen.push(rec),
      onToolRun: (r: unknown) => seen.push(r),
    } as any);
    seen.push(res, live, reasoning);
    const all = JSON.stringify(seen);
    expect(all).not.toContain(token);
    expect(live).toBe('The token is ‹secret WIKI_TOKEN›.');
    expect(reasoning).toBe('The token is ‹secret WIKI_TOKEN›.');
    expect(res.toolRuns[0]!.raw).toBe('‹secret WIKI_TOKEN›');
  } finally {
    setActiveSecrets(null);
  }
});

test('a held tail is flushed at a round\'s end, a stop and an error — whole, and a begun secret as its mark', async () => {
  const { buildSecretSet, setActiveSecrets } = await import('../secrets');
  const token = 'agent-secret-value-1234567890';
  setActiveSecrets(buildSecretSet({}, { WIKI_TOKEN: token }));
  try {
    assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
    // An answer that ends in all but the last character of the token.
    let live = '';
    const cut = await agentChat([{ role: 'user', content: 'go' }], {
      baseUrl: 'http://x', model: 'm', token: 't', onLive: (d: string) => { live += d; }, onLiveCommit: () => {},
      chatRound: async (_m: any[], opts: any) => { opts.onDelta?.(`It is ${token.slice(0, -1)}`); return { reasoning: '', content: '', finishReason: 'stop', toolCalls: [] }; },
    } as any);
    expect(live).toBe('It is ‹secret WIKI_TOKEN›');
    expect(cut.content).toBe('It is ‹secret WIKI_TOKEN›');
    // Stopped mid-round: what was held (an `a` that could begin the token) is not lost.
    let stopped = '';
    await expect(agentChat([{ role: 'user', content: 'go' }], {
      baseUrl: 'http://x', model: 'm', token: 't', onLive: (d: string) => { stopped += d; }, onLiveCommit: () => {},
      chatRound: async (_m: any[], opts: any) => { opts.onDelta?.('Stopped here a'); const e = new Error('aborted'); e.name = 'AbortError'; throw e; },
    } as any)).rejects.toThrow();
    expect(stopped).toBe('Stopped here a');
  } finally {
    setActiveSecrets(null);
  }
});

test('the system prompt is sent without a known secret — the chat\'s per-round one and a leading system message alike', async () => {
  const { buildSecretSet, setActiveSecrets } = await import('../secrets');
  const token = 'system-secret-value-0001';
  setActiveSecrets(buildSecretSet({}, { WIKI_TOKEN: token }));
  try {
    assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
    const sent: string[] = [];
    const chatRound = async (messages: any[]) => { sent.push(JSON.stringify(messages)); return { reasoning: '', content: 'ok', finishReason: 'stop', toolCalls: [] }; };
    await agentChat([{ role: 'system', content: `AGENTS.md says the token is ${token}` }, { role: 'user', content: 'go' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound } as any);
    await agentChat([{ role: 'user', content: 'go' }], { baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound, systemPrompt: () => `memory: ${token}` } as any);
    for (const s of sent) { expect(s).not.toContain(token); expect(s).toContain('‹secret WIKI_TOKEN›'); }
  } finally {
    setActiveSecrets(null);
  }
});

// ─── A looping answer is stopped and reported ─────────────────────────────────
// A round that degenerates into a repeat is cut where the repeats began, the stream
// is aborted (its own controller, the turn's abort forwarded into it), and the kept
// head becomes the answer. The dropped text goes up as `looped` — never back into
// the model's history.

const LOOP_UNIT = 'loop '.repeat(200); // 1 000 code units of exact repeats, ends on a unit boundary

test('a looping answer is trimmed and the turn ends', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  let requests = 0;
  let roundSignal: AbortSignal | undefined;
  const chatRound = async (_m: any[], opts: any) => {
    requests++;
    roundSignal = opts.signal;
    // The guard fires inside this delta and aborts the round: a real stream ends in
    // its abort. A round that was NOT aborted falls through and resolves — recording
    // `aborted` pins that the mechanism aborts at all.
    opts.onDelta?.('ok ' + LOOP_UNIT);
    if (opts.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    return { reasoning: '', content: 'ok ' + LOOP_UNIT, finishReason: 'stop', toolCalls: [] };
  };
  const res = await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound,
  });
  expect(res.content).toBe('ok ');
  expect(res.looped?.dropped).toBe(LOOP_UNIT.length);
  expect(res.looped?.tail.startsWith('loop ')).toBe(true);
  expect(requests).toBe(1); // the turn ends — no round two
  expect(roundSignal?.aborted).toBe(true); // the round was aborted when the guard fired
});

test('the trimmed text is what the model\'s history would carry', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const chatRound = async (_m: any[], opts: any) => {
    opts.onDelta?.('ok ' + LOOP_UNIT);
    if (opts.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    return { reasoning: '', content: 'ok ' + LOOP_UNIT, finishReason: 'stop', toolCalls: [] };
  };
  const res = await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound,
  });
  // The transcript is the caller's history: the assistant message the turn added holds
  // the kept head and nothing of the debris.
  expect(res.transcript.map((m) => m.role)).toEqual(['assistant']);
  expect(res.transcript[0]!.content).toBe('ok ');
});

test('a clean long answer is untouched', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  // Repetitive-looking — 395 code units of repeats — but under the detector's minRun.
  const text = 'ok ' + 'loop '.repeat(79);
  let requests = 0;
  const chatRound = async (_m: any[], opts: any) => {
    requests++;
    opts.onDelta?.(text);
    return { reasoning: '', content: text, finishReason: 'stop', toolCalls: [] };
  };
  const res = await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, chatRound,
  });
  expect(res.looped).toBeUndefined();
  expect(res.content).toBe(text);
  expect(requests).toBe(1);
});

test('a loop on a turn that already called a tool ends the turn without inventing anything', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const extraTools = [{ type: 'function', function: { name: 'demo:show', description: 'd', parameters: { type: 'object', properties: {} } }, run: async () => 'ran' }] as any;
  let round = 0;
  const chatRound = async (_m: any[], opts: any) => {
    round++;
    if (round === 1) return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'demo__show', arguments: '{}' }] };
    opts.onDelta?.('ok ' + LOOP_UNIT);
    if (opts.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    return { reasoning: '', content: 'ok ' + LOOP_UNIT, finishReason: 'stop', toolCalls: [] };
  };
  const res = await agentChat([{ role: 'user', content: 'go' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, extraTools, chatRound,
  } as any);
  expect(res.looped).toBeDefined();
  expect(res.toolRuns.map((r) => r.name)).toEqual(['demo:show']); // the call ran
  expect(res.transcript.map((m) => m.role)).toEqual(['assistant', 'tool', 'assistant']);
  // The call/result pair is intact — the history keeps the wire name (what the
  // provider is sent), the trail the real one …
  expect((res.transcript[0] as any).tool_calls[0].function.name).toBe('demo__show');
  expect(res.transcript[1]!.tool_call_id).toBe('c1');
  expect(String(res.transcript[1]!.content)).toContain('ran');
  // … and nothing is fabricated after it: the turn ends on the kept head alone.
  expect(res.transcript[2]!.content).toBe('ok ');
});

test('a guard that fires on a round that already carried tool calls ends the turn the same way', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const ran: string[] = [];
  const extraTools = [{ type: 'function', function: { name: 'demo:show', description: 'd', parameters: { type: 'object', properties: {} } }, run: async () => { ran.push('demo:show'); return 'ran'; } }] as any;
  // This round IGNORES the abort and resolves carrying tool calls — the harsher case:
  // the calls it was going to carry must still be dropped, none may run.
  const chatRound = async (_m: any[], opts: any) => {
    opts.onDelta?.('ok ' + LOOP_UNIT);
    opts.onToolCalls?.();
    return { reasoning: '', content: 'ok ' + LOOP_UNIT, finishReason: 'tool_calls', toolCalls: [{ id: 'c9', name: 'demo__show', arguments: '{}' }] };
  };
  const res = await agentChat([{ role: 'user', content: 'go' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, extraTools, chatRound,
  } as any);
  expect(res.looped).toBeDefined();
  expect(res.content).toBe('ok ');
  expect(ran).toEqual([]); // nothing ran
  expect(res.toolRuns).toEqual([]);
  expect(res.transcript.map((m) => m.role)).toEqual(['assistant']); // no call, no invented result
  expect(res.transcript[0]!.content).toBe('ok ');
});

test("the turn's abort still stops the round, and each round gets its own controller", async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  const turn = new AbortController();
  const signals: AbortSignal[] = [];
  let round = 0;
  const chatRound = async (_m: any[], opts: any) => {
    signals.push(opts.signal);
    round++;
    if (round === 1) {
      // Round one answers with a tool call; its own listener must be gone once it ends.
      return { reasoning: '', content: '', finishReason: 'tool_calls', toolCalls: [{ id: 'c1', name: 'demo__show', arguments: '{}' }] };
    }
    // Esc presses during round two: the turn's signal aborts the ROUND's.
    turn.abort();
    if (opts.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    return { reasoning: '', content: 'no', finishReason: 'stop', toolCalls: [] };
  };
  const extraTools = [{ type: 'function', function: { name: 'demo:show', description: 'd', parameters: { type: 'object', properties: {} } }, run: async () => 'ran' }] as any;
  const thrown = await agentChat([{ role: 'user', content: 'go' }], {
    baseUrl: 'http://x', model: 'm', token: 't', onLive: () => {}, onLiveCommit: () => {}, extraTools, chatRound,
    signal: turn.signal,
  } as any).catch((e) => e);
  expect(thrown.name).toBe('AbortError'); // Esc stays the person's stop, not an answer
  expect(signals.length).toBe(2);
  expect(signals[0]).not.toBe(signals[1]); // one controller per round
  expect(signals[1]!.aborted).toBe(true);
});

// ─── tool-call repeat guard (src/assistant/tool-repeat.ts) ────────────────────
test('callSignature: same calls in any order are one signature; a changed argument is not', async () => {
  const { callSignature, newRepeatState, feedCalls, TOOL_REPEAT_LIMIT } = await import('../tool-repeat');
  const a = { name: 'memory', arguments: '{"action":"list"}' };
  const b = { name: 'datetime', arguments: '{}' };
  expect(callSignature([a, b])).toBe(callSignature([b, a]));
  expect(callSignature([a])).not.toBe(callSignature([{ name: 'memory', arguments: '{"action":"add"}' }]));
  const st = newRepeatState();
  expect(feedCalls(st, [a])).toBe(1);
  expect(feedCalls(st, [a])).toBe(2);
  expect(feedCalls(st, [a])).toBe(3);
  expect(TOOL_REPEAT_LIMIT).toBe(3);
  expect(feedCalls(st, [b])).toBe(1);
});

test('the same tool call round after round ends the turn at the repeat limit, not at maxRounds', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  let rounds = 0;
  const fakeRound = async () => {
    rounds++;
    return {
      reasoning: '',
      content: '',
      finishReason: 'tool_calls',
      toolCalls: [{ id: `c${rounds}`, name: 'datetime', arguments: '{"zone":"UTC"}' }],
    };
  };
  const res = await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't',
    onLiveCommit: () => {}, onLive: () => {},
    chatRound: fakeRound as never,
  });
  const { TOOL_REPEAT_LIMIT } = await import('../tool-repeat');
  expect(rounds).toBe(TOOL_REPEAT_LIMIT);
  expect(res.repeated).toEqual({ name: 'datetime', count: TOOL_REPEAT_LIMIT });
  expect(res.content).toContain('same arguments');
  expect(res.roundLimit).toBeUndefined();
  // The transcript keeps every call paired with its result, and the host's line closes it.
  const toolCalls = res.transcript.filter((m) => m.role === 'assistant' && (m as { tool_calls?: unknown }).tool_calls);
  const toolResults = res.transcript.filter((m) => m.role === 'tool');
  expect(toolCalls.length).toBe(TOOL_REPEAT_LIMIT);
  expect(toolResults.length).toBe(TOOL_REPEAT_LIMIT);
  // The third identical round is NOT run: its calls are answered with the host's refusal
  // (a write in it never runs, never asks the person), the first two ran as usual.
  expect(res.toolRuns.filter((r) => r.outcome === 'ok').length).toBe(TOOL_REPEAT_LIMIT - 1);
  expect(res.toolRuns.at(-1)?.outcome).toBe('error');
  expect(res.toolRuns.at(-1)?.detail).toContain('not run — the host ended the turn');
});

test('the closing line cuts the tool result it quotes, and never carries the whole payload', async () => {
  const { repeatTurn } = await import('../system-prompt');
  const line = repeatTurn('workspace_read', 3, 'x'.repeat(5000));
  expect(line).toContain('same arguments');
  expect(line.length).toBeLessThan(500);
  expect(line).toContain('x'.repeat(199) + '…');
  // Whitespace is flattened so the result cannot break the one-line frame.
  expect(repeatTurn('t', 3, 'a\n\nb')).toContain('It answered: a b');
  expect(repeatTurn('t', 3, '   ')).not.toContain('It answered:');
});

test('a changed argument each round does not trip the repeat guard', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as any });
  let rounds = 0;
  const fakeRound = async (_m: unknown[], opts: { onDelta?: (d: string) => void }) => {
    rounds++;
    if (rounds <= 3) {
      return {
        reasoning: '',
        content: '',
        finishReason: 'tool_calls',
        toolCalls: [{ id: `c${rounds}`, name: 'datetime', arguments: JSON.stringify({ zone: rounds % 2 ? 'UTC' : 'Europe/Moscow' }) }],
      };
    }
    opts.onDelta?.('done');
    return { reasoning: '', content: 'done', finishReason: 'stop', toolCalls: [] };
  };
  const res = await agentChat([{ role: 'user', content: 'hi' }], {
    baseUrl: 'http://x', model: 'm', token: 't',
    onLiveCommit: () => {}, onLive: () => {},
    chatRound: fakeRound as never,
  });
  // Alternating UTC / Europe/Moscow is two signatures, never three in a row of one.
  expect(res.repeated).toBeUndefined();
  expect(res.content).toBe('done');
  expect(rounds).toBe(4);
});
