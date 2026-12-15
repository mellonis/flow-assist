// The empty-answer guard (./conversation-turn.ts): a turn whose last round came back
// with empty content, zero tool calls and non-empty reasoning — the reasoning spent the
// answer budget and the truncation answered nothing — is nudged once and retried with
// thinking off and a raised ceiling, and a second such reply ends the turn as a failure.
// The rounds are the scripted model's (helpers/scripted.ts); what the requests carry is
// read at the wire body.
import { afterEach, expect, test } from 'bun:test';
import { budgetNudge, budgetTurn } from '../system-prompt';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation';
import { ScriptedModel } from '../../__tests__/helpers/scripted';
import { nativeFetch } from '../../__tests__/helpers/test-setup.ts';

const realFetch = nativeFetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  closeRigs();
});

// A round that came back as a truncation: reasoning only, no content, no tool calls,
// cut at the output cap (`finishReason: 'length'`).
const cut = (thought: string): [{ thinking: string; signature: string }, { finish: string }] =>
  [{ thinking: thought, signature: `sig-${thought.length}` }, { finish: 'length' }];

// The one model setup every test here shares: a toggle-shape model (`enable_thinking`)
// whose level resolves to on — the nudge round is expected to force it off.
const rigWith = (model: ScriptedModel) =>
  conversationRig(model, { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default', reasoning: 'toggle', effort: 'on' } } } } } });

test('a reasoning-only cut answers get one nudge and one retry', async () => {
  const model = new ScriptedModel();
  model.script(cut('let me work through the whole answer in my head first and write it down after'), [{ text: 'The answer.' }]);
  const rig = rigWith(model);
  await rig.conv.send('the question');
  await rig.idle();
  // The first request asked for thinking, as the model's shape declares.
  expect(model.requests[0]!.chat_template_kwargs).toEqual({ enable_thinking: true });
  expect(model.requests).toHaveLength(2);
  // The retry's body: thinking FORCED off and the ceiling raised to at least 16 000.
  const body = model.requests[1]!;
  expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
  expect(body.max_tokens as number).toBeGreaterThanOrEqual(16_000);
  // Its messages carry `budgetNudge(1)` as an assistant message after the turn's own
  // history — the model's voice about itself being cut, never the person's.
  const msgs = body.messages as { role: string; content?: unknown }[];
  expect(msgs.at(-1)).toMatchObject({ role: 'assistant', content: budgetNudge(1) });
  const nudgeAt = msgs.findLastIndex((m) => typeof m.content === 'string' && m.content === budgetNudge(1));
  expect(nudgeAt).toBeGreaterThan(msgs.findLastIndex((m) => m.role === 'user'));
  expect(budgetNudge(1).startsWith('(')).toBe(true);
  expect(budgetNudge(1)).toContain('My reply was cut');
  expect(budgetNudge(1).toLowerCase()).not.toContain('you');
  // The retry answered, and that answer is the turn's.
  const answer = rig.conv.rows().findLast((m) => m.role === 'assistant')!;
  expect(answer.content).toBe('The answer.');
  expect(rig.conv.lastEnd).toMatchObject({ kind: 'turn', outcome: 'answer' });
  expect(rig.log).toContain('[budget] nudge');
  // The two runs' rounds land once each, in order — nothing duplicated.
  expect(rig.conv.api.map((m) => m.content)).toEqual(['the question', '', budgetNudge(1), 'The answer.']);
});

test('two empty rounds end as a failed turn', async () => {
  const model = new ScriptedModel();
  // A third turn is scripted so a third request would answer — and fail the test.
  model.script(cut('thinking one'), cut('thinking two'), [{ text: 'never asked for' }]);
  const rig = rigWith(model);
  await rig.conv.send('the question');
  await rig.idle();
  // ONE retry: a second empty reply ends the turn, no third request ever.
  expect(model.requests).toHaveLength(2);
  // The turn's kept message closes the model's history in the failedTurn's place,
  // in the model's own voice: cut at the answer budget, the work unfinished.
  expect(rig.conv.api.at(-1)).toMatchObject({ role: 'assistant', content: budgetTurn(2) });
  expect(budgetTurn(2).startsWith('(')).toBe(true);
  expect(budgetTurn(2)).toContain('work is unfinished');
  // The session is NOT answered: a failed turn is a failed turn.
  expect(rig.conv.answeredAt).toBe('');
  expect(rig.conv.status).not.toBe('done');
  expect(rig.conv.lastEnd).toMatchObject({ kind: 'turn', outcome: 'failed' });
  // The final line is on screen where the answer would have been — the person sees
  // the cut said, never a silent empty turn.
  const shown = rig.conv.rows().findLast((m) => m.role === 'assistant')!;
  expect(shown.content).toBe(budgetTurn(2));
  // BOTH diagnostics are in the log panel beside the round line.
  expect(rig.log).toContain('[budget] nudge');
  expect(rig.log).toContain('[budget] gave up');
  // The two runs' rounds land once each, in order, closed by the kept line — the
  // doubled-append trap: no transcript appears twice.
  expect(rig.conv.api.map((m) => m.content)).toEqual(['the question', '', budgetNudge(1), '', budgetTurn(2)]);
});

test('partial content at the cut is still the answer', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'two words' }, { finish: 'length' }], [{ text: 'never asked for' }]);
  const rig = rigWith(model);
  await rig.conv.send('the question');
  await rig.idle();
  // A round with ANY partial content is not the guard's case: no nudge, no retry.
  expect(model.requests).toHaveLength(1);
  expect(rig.log.filter((l) => l.startsWith('[budget]'))).toHaveLength(0);
  // The partial text stays the answer — once, not doubled.
  const answer = rig.conv.rows().findLast((m) => m.role === 'assistant')!;
  expect(answer.content).toBe('two words');
  expect(rig.conv.api.at(-1)).toMatchObject({ role: 'assistant', content: 'two words' });
  expect(rig.conv.lastEnd).toMatchObject({ kind: 'turn', outcome: 'answer' });
});

test('the nudge round\'s ceiling never exceeds the window room left', async () => {
  const model = new ScriptedModel();
  model.usage = { prompt_tokens: 50_000, completion_tokens: 5 };
  model.script(cut('thinking hard'), [{ text: 'The answer.' }]);
  // A 60k window with 50k already measured input: 10k of room — less than the 16 000
  // the guard raises to, so the clamp to the window room is what the request carries.
  // Auto-compaction is off here: a reading that makes the clamp fire is by definition
  // past the fold's threshold, and a fold at the retry's round 0 is machinery of its
  // own — this fixture is about the ceiling.
  const rig = conversationRig(model, { ai: { autoCompact: { enabled: false }, providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default', reasoning: 'toggle', effort: 'on', contextWindow: 60_000 } } } } } });
  await rig.conv.send('the question');
  await rig.idle();
  expect(model.requests).toHaveLength(2);
  expect(model.requests[1]!.max_tokens as number).toBe(60_000 - 50_000);
});

// If the guard's retry throws, the cut call's trail is already in the model's history:
// the calls that ran (an applied write among them) and their results stay whole, the
// nudge stays in place, and the turn closes in `failedTurn`'s place after them. And the
// write that landed before the failure still makes the plugins reload — the same
// structure the compaction face of the fix rides on (the nudge and the rounds are in
// `c.api` before the retry is issued, so a fold at the retry's round 0 folds them too).
test("a retry that throws keeps the cut call's pairs and the nudge — failedTurn closes, nothing duplicated", async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'Next: mark it', tool: 'mark_write', args: {} }],
    cut('thinking hard about what mark to leave behind'),
    [{ text: 'never asked for' }],
  );
  const rig = conversationRig(model, {
    policy: { kind: 'allow-writes', say: () => {} },
    guests: (make) => [make('guest', { aiTools: [{ type: 'function', function: { name: 'mark_write', description: 'Mark.', parameters: { type: 'object', properties: {} } }, write: true, run: async () => 'made' }] }) as never],
    ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default', reasoning: 'toggle', effort: 'on' } } } } },
  });
  let reloaded = 0;
  rig.services.afterWrite = async () => { reloaded++; };
  // The provider refuses the RETRY request (the third POST) with a 400 — a failure
  // `withRetry` never repeats — and the body it refused is kept for the pins below.
  const refused: Record<string, unknown>[] = [];
  const served = globalThis.fetch;
  let n = 0;
  globalThis.fetch = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (n++ === 2) {
      refused.push(body);
      return new Response(JSON.stringify({ error: { message: 'the provider refused the retry', type: 'invalid_request_error' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    return served(url, init);
  }) as typeof fetch;
  await rig.conv.send('the question');
  await rig.idle();
  // The retry was asked exactly once, refused, and never asked again.
  expect(model.requests).toHaveLength(2);
  expect(refused).toHaveLength(1);
  // The model's history: the question, the cut call's pair whole (never half of one),
  // the cut round, the nudge, and the failed-turn line closing it — each exactly once.
  const api = rig.conv.api;
  expect(api.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'assistant', 'assistant']);
  const call = ((api[1] as { tool_calls?: { id: string; function: { name: string } }[] }).tool_calls ?? [])[0]!;
  expect(call.function.name).toBe('mark_write');
  expect(api[2]!.tool_call_id).toBe(call.id);
  expect(String(api[2]!.content)).toContain('made'); // the write landed
  expect(api[3]).toMatchObject({ role: 'assistant', content: '' }); // the cut round
  expect(api[4]).toMatchObject({ role: 'assistant', content: budgetNudge(1) });
  expect(String(api[5]!.content)).toStartWith('(This turn failed before I could finish');
  // The failed turn is not an answer.
  expect(rig.conv.lastEnd).toMatchObject({ kind: 'turn', outcome: 'failed' });
  expect(rig.conv.answeredAt).toBe('');
  // The retry's own request carried the pair and the nudge after it: both were in the
  // model's history before the retry was issued.
  const msgs = refused[0]!.messages as { role: string; content?: unknown; tool_call_id?: string }[];
  expect(msgs.at(-1)).toMatchObject({ role: 'assistant', content: budgetNudge(1) });
  expect(msgs.filter((m) => m.role === 'tool' && m.tool_call_id === call.id)).toHaveLength(1);
  expect(msgs.filter((m) => typeof m.content === 'string' && m.content === budgetNudge(1))).toHaveLength(1);
  // The first call's write landed before the failed retry: the plugins still reload.
  expect(reloaded).toBe(1);
});
