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
