// A round whose THINKING runs away is stopped where the repetition begins — or at the
// hard length cap when it never repeats — and the head before the cut is what the round
// keeps (the same rule the answer has in looped-answer.e2e.test.ts: "a looped answer is
// stopped where the repeat began"). The dropped tail is recorded once as evidence and
// never kept in the thinking the journal stores. The detector and where the trim lands
// are the guard's own (src/assistant/loop-guard.ts); this is the caller's half.
import { afterEach, expect, test } from 'bun:test';
import { createLoopGuard } from '../assistant/loop-guard.ts';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); });
type Ev = { t: string; [k: string]: unknown };

const journal = (rig: ReturnType<typeof conversationRig>): Ev[] => rig.journal();
const endOf = (events: Ev[]) => events.find((e) => e.t === 'end')!;
const answerOf = (events: Ev[]) => events.find((e) => e.t === 'answer')!;

// (a) A healthy head, then 1 000 code units of exact repeats (`loop-guard.ts`'s own
// shape). One `thinking` step is one delta, so the cut lands exactly at the run's
// start whatever the unit geometry: the kept reasoning is the head, byte-exact.
const HEALTHY = 'let me weigh the options. ';
const LOOP = 'loop '.repeat(200);
const THINK = HEALTHY + LOOP;

test('a thinking loop stops the round where the repeat began', async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: THINK, signature: 'sig' }, { text: 'The answer.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const events = journal(rig);
  const end = endOf(events);
  // The guard tripped and the round was aborted — the answer after the thinking never came.
  expect(Number.isInteger(Number(end.looped))).toBe(true);
  expect(Number(end.looped)).toBeGreaterThanOrEqual(400);
  const everything = JSON.stringify(events) + JSON.stringify(rig.conv.api);
  expect(everything).not.toContain('The answer.');
  // The kept reasoning ends at the loop hit's `at`: the tail is not inside a repeat and
  // the stored text contains the healthy head (src/assistant/loop-guard.ts).
  // The guard's own cut where the run begins (the detector is pinned in its own suite).
  const at = createLoopGuard().push(THINK)?.at ?? -1;
  const kept = String(answerOf(events).reasoning ?? '');
  expect(kept.length).toBe(at);
  expect(kept).toBe(THINK.slice(0, at));
  expect(kept.endsWith('loop ')).toBe(false);
  expect(kept).toContain(HEALTHY.trim());
});

// (b) The non-repeating runaway: 24 005 chars of unique counter chunks never periodic at
// any unit — only the hard cap catches it, and the cut is at exactly 24 000 whatever the
// chunk boundaries.
function salad(len: number): string {
  let s = '';
  for (let i = 0; s.length < len; i++) s += `${i.toString(36)},`;
  return s.slice(0, len);
}
const SALAD = salad(24_005);

test('runaway thinking that never repeats is cut at the 24 000 char cap', async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: SALAD, signature: 'sig' }, { text: 'The answer.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const events = journal(rig);
  const end = endOf(events);
  // The round aborted at the cap: the answer never came, and the drop is recorded.
  expect(Number.isInteger(Number(end.looped))).toBe(true);
  expect(JSON.stringify(events) + JSON.stringify(rig.conv.api)).not.toContain('The answer.');
  // The kept head is exactly 24 000 chars.
  const kept = String(answerOf(events).reasoning ?? '');
  expect(kept.length).toBe(24_000);
  expect(kept).toBe(SALAD.slice(0, 24_000));
});

// (c) The regression pin: a healthy round comes out byte-identical — exact strings on
// both channels.
const SHORT_THINK = 'Hmm. One and one.';
const REAL_ANSWER = 'The answer is 2.';

test('a healthy round keeps its text byte-identical', async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: SHORT_THINK, signature: 'sig' }, { text: REAL_ANSWER }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const events = journal(rig);
  const answer = answerOf(events);
  expect(String(answer.text)).toBe(REAL_ANSWER);
  expect(String(answer.reasoning ?? '')).toBe(SHORT_THINK);
  expect(endOf(events)).not.toHaveProperty('looped');
});

// (d) The boundary below the trip: 399 code units of run is not a loop and the round runs
// to its natural end (`loop-guard.ts`'s `LOOP_MIN_RUN` is 400).
const NEAR_LOOP = 'y'.repeat(399);

test('a run of 399 units is not a loop', async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: NEAR_LOOP, signature: 'sig' }, { text: 'done here.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const events = journal(rig);
  const answer = answerOf(events);
  expect(String(answer.text)).toBe('done here.');
  expect(String(answer.reasoning ?? '')).toBe(NEAR_LOOP);
  expect(endOf(events)).not.toHaveProperty('looped');
  expect(model.requests).toHaveLength(1);
});

// (e) The runaway's own words. The turn's failure line names the thinking and never the
// budget: `the thinking ran away (N chars) before any answer was written`, N the round's
// STREAMED thinking chars — what `onReasoning` forwarded (the kept slice the journal
// stores). The repeat run's own chars sit in the record's `dropped` (`end.looped`) and
// never count again here: a run built from tiny deltas streams up to
// 399 of them, and one number counting both sides would claim more than streamed. One
// `thinking` step is one delta, so the whole run is dropped and N is the healthy head.
test('a runaway thinking turn fails in its own words, with the streamed char count', async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: THINK, signature: 'sig' }, { text: 'The answer.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const line = `the thinking ran away (${HEALTHY.length} chars) before any answer was written`;
  // The kept failure line (the journal's `end`, the turn's `error`) and the line on
  // screen where the answer would be are the same words.
  const end = endOf(journal(rig));
  expect(String(end.failed ?? '')).toBe(line);
  expect(rig.conv.lastEnd?.error ?? '').toBe(line);
  const shown = rig.conv.rows().filter((m) => m.role === 'assistant').map((m) => String(m.content ?? ''));
  expect(shown.at(-1) ?? '').toBe(line);
  // Never the budget's words, and never the dropped count dressed as streamed.
  expect(JSON.stringify(journal(rig)) + JSON.stringify(rig.conv.api)).not.toContain('answer budget');
  expect(line).not.toContain('1000');
});

// (f) The true budget cut — short reasoning, `finish_reason: 'length'`, twice — keeps
// the budget's words byte-identical: the model's closing line is `budgetTurn(2)`, its
// first nudge is `budgetNudge(1)`, and the kept failure line is the budget's.
test('a turn cut at the answer budget keeps the budget wording byte-identical', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ thinking: 'short thought', signature: 'sig' }, { finish: 'length' }],
    [{ thinking: 'short thought again', signature: 'sig' }, { finish: 'length' }],
  );
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const end = endOf(journal(rig));
  expect(String(end.failed ?? '')).toBe('the reply was cut at the answer budget');
  expect(rig.conv.lastEnd?.error ?? '').toBe('the reply was cut at the answer budget');
  const shown = rig.conv.rows().filter((m) => m.role === 'assistant').map((m) => String(m.content ?? ''));
  expect(shown.at(-1) ?? '').toBe('(My reply was cut at the answer budget and no answer was kept after 2 attempts. The work is unfinished.)');
  const api = JSON.stringify(rig.conv.api);
  expect(api).toContain('(My reply was cut at the answer budget before the first word: I was mid-thought. Say now, briefly, what I was about to do and what I need next. This is attempt 1.)');
});
