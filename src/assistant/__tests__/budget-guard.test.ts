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
  conversationRig(model, { ai: { models: { scripted: { reasoning: 'toggle', effort: 'on' } } } });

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
  // Both diagnostics are in the log panel beside the round line.
  expect(rig.log).toContain('[budget] nudge');
  expect(rig.log).toContain('[budget] gave up');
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
  const rig = conversationRig(model, { ai: { models: { scripted: { reasoning: 'toggle', effort: 'on', contextWindow: 60_000 } } } });
  await rig.conv.send('the question');
  await rig.idle();
  expect(model.requests).toHaveLength(2);
  expect(model.requests[1]!.max_tokens as number).toBe(60_000 - 50_000);
});
