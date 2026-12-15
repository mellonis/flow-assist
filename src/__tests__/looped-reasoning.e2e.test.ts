// A round whose THINKING runs away is stopped where the repetition begins — or at the
// hard length cap when it never repeats — and the head before the cut is what the round
// keeps (the same rule the answer has in looped-answer.e2e.test.ts: "a looped answer is
// stopped where the repeat began"). The dropped tail is recorded once as evidence and
// never kept in the thinking the journal stores. The detector and where the trim lands
// are the guard's own (src/assistant/loop-guard.ts); this is the caller's half.
import { afterEach, expect, test } from 'bun:test';
import { createLoopGuard, LOOP_MIN_RUN } from '../assistant/loop-guard.ts';
import { REASONING_MAX_CHARS } from '../assistant/agent.ts';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig } from './helpers/conversation';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; closeRigs(); });
type Ev = { t: string; [k: string]: unknown };

const journal = (rig: ReturnType<typeof conversationRig>): Ev[] => rig.journal();
const endOf = (events: Ev[]) => events.find((e) => e.t === 'end')!;
const answerOf = (events: Ev[]) => events.find((e) => e.t === 'answer')!;

// The raw length the guard kept, out of what a store kept of it: a store keeps 8 000
// chars of the kept head and its note says how much more of it was cut
// (src/assistant/reasoning-cap.ts). A text under the head carries no note and is its own
// length, so this reads right on both sides of the storage cap.
const rawKeptOf = (stored: string): number => {
  const m = /\n… \[(\d+) chars of runaway thinking cut\]$/.exec(stored);
  return m ? 8_000 + Number(m[1]) : stored.length;
};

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
  // The kept head is exactly 24 000 chars — read through what the store holds: the head
  // it keeps whole plus the note's cut count is the guard's cut, to the char.
  const kept = String(answerOf(events).reasoning ?? '');
  expect(rawKeptOf(kept)).toBe(24_000);
  expect(kept).toBe(`${SALAD.slice(0, 8_000)}\n… [16000 chars of runaway thinking cut]`);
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
// budget: `the thinking ran away (N chars) before any answer was written`, N what the
// round had STREAMED when the guard tripped — the kept slice (what `onReasoning`
// forwarded, what the journal stores) plus the record's `dropped`. One `thinking` step
// is one delta here, so the run drops whole and N is the script's whole length. (A run
// built from tiny deltas streams up to `LOOP_MIN_RUN` − 1 of its own units before the
// trip is knowable: the record counts those as dropped while the kept slice saw them
// streamed, so the sum can read at most 399 over the true stream, never under.)
test('a runaway thinking turn fails in its own words, with the streamed char count', async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: THINK, signature: 'sig' }, { text: 'The answer.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const events = journal(rig);
  const end = endOf(events);
  const kept = String(answerOf(events).reasoning ?? '');
  const dropped = Number(end.looped);
  const n = kept.length + dropped;
  // The count reads how far the thinking ran (the incident's person sees 198 861-class
  // numbers, not the sliver above the cut): kept + dropped, past the dropped count alone.
  expect(n).toBe(THINK.length);
  expect(n).toBeGreaterThan(dropped);
  const line = `the thinking ran away (${n} chars) before any answer was written`;
  // The kept failure line (the journal's `end`, the turn's `error`) and the line on
  // screen where the answer would be are the same words.
  expect(String(end.failed ?? '')).toBe(line);
  expect(rig.conv.lastEnd?.error ?? '').toBe(line);
  const shown = rig.conv.rows().filter((m) => m.role === 'assistant').map((m) => String(m.content ?? ''));
  expect(shown.at(-1) ?? '').toBe(line);
  // Never the budget's words.
  expect(JSON.stringify(events) + JSON.stringify(rig.conv.api)).not.toContain('answer budget');
  // The model's history closes in the thinking channel's own voice — byte-identical.
  expect(rig.conv.api.at(-1)).toEqual({
    role: 'assistant',
    content: '(The host stopped this turn because my thinking ran away and was cut before any answer was written. The work is not finished: on "continue" I write it again from the start.)',
  });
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

// (g) The cap trip says the same words with the same count truth: a runaway that never
// repeats streams past `REASONING_MAX_CHARS`, and N reads the whole stream — over the
// cap, never "24 001" beside a 198 861-char runaway. The model's close is the same
// thinking-channel line: "ran away and was cut" never claims a repeat the cap trip does
// not have.
test('a runaway cut at the length cap quotes the whole streamed count', async () => {
  const model = new ScriptedModel();
  model.script([{ thinking: SALAD, signature: 'sig' }, { text: 'The answer.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const events = journal(rig);
  const end = endOf(events);
  const kept = String(answerOf(events).reasoning ?? '');
  const dropped = Number(end.looped);
  const n = rawKeptOf(kept) + dropped;
  expect(n).toBe(SALAD.length);
  expect(n).toBeGreaterThan(REASONING_MAX_CHARS);
  const line = `the thinking ran away (${n} chars) before any answer was written`;
  expect(String(end.failed ?? '')).toBe(line);
  expect(rig.conv.lastEnd?.error ?? '').toBe(line);
  expect(JSON.stringify(events) + JSON.stringify(rig.conv.api)).not.toContain('answer budget');
  expect(rig.conv.api.at(-1)).toEqual({
    role: 'assistant',
    content: '(The host stopped this turn because my thinking ran away and was cut before any answer was written. The work is not finished: on "continue" I write it again from the start.)',
  });
});

// (h) The answer channel's close keeps its old line byte-identical — count, grammar and
// voice as `looped-answer.e2e.test.ts` reads it — untouched by the thinking channel's
// own words.
test('a looped answer still closes the model\'s history with its old line', async () => {
  const model = new ScriptedModel();
  model.script([{ text: `ok. ${LOOP}` }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const dropped = Number(endOf(journal(rig)).looped);
  expect(dropped).toBeGreaterThanOrEqual(400);
  expect(rig.conv.api.at(-1)).toEqual({
    role: 'assistant',
    content: `(The host stopped this turn because my answer fell into a loop: the ${dropped} characters after the repeat began were dropped, and the text above is where it stopped. The work is not finished: on "continue" I pick up from there.)`,
  });
});

// (i) A round that had written an answer before its thinking ran away: the head it
// wrote IS the answer — the turn keeps it (`outcome: 'answer'`) and the history close
// points at it, in the thinking channel's own kept-head voice. (`thinkLoopTurn(kept)`
// keeps its no-answer line byte-identical; (e)/(g) pin it here.)
test('a runaway thinking turn that had written an answer keeps it', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'The answer I kept. ' }, { thinking: THINK, signature: 'sig' }, { text: 'never surfaced' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  expect(rig.conv.lastEnd?.outcome).toBe('answer');
  expect(rig.conv.lastAnswer()).toBe('The answer I kept. ');
  expect(rig.conv.api.at(-1)).toEqual({
    role: 'assistant',
    content: '(The host stopped this turn because my thinking ran away and was cut — what was written above is where it stopped. The work is not finished: on "continue" I pick up from there.)',
  });
});

// (j) The tiny-delta pin. A run assembled from many small deltas over-delivers up to
// `LOOP_MIN_RUN` − 1 of its units before the trip is knowable — the stores keep exactly
// the raw prefix it forwarded (no gap, no duplicate), ending at the run's start plus at
// most those units. The two counts of "how far it ran" drift apart at most that far:
// the failure line's N counts the over-delivered run units it saw streamed,
// `reasoningChars` counts the stream.
test('a runaway streamed as small deltas over-delivers bounded and the counts drift bounded', async () => {
  const unit = 'loop ';
  const model = new ScriptedModel();
  model.script(Array.from({ length: 80 }, () => ({ thinking: unit, signature: 'sig' })));
  const rig = conversationRig(model);
  await rig.conv.send('go on');
  const events = journal(rig);
  const end = endOf(events);
  const kept = String(answerOf(events).reasoning ?? '');
  const raw = unit.repeat(80);
  const at = createLoopGuard().push(raw)?.at ?? -1;
  expect(kept).toBe(raw.slice(0, kept.length));
  expect(kept.length).toBeGreaterThanOrEqual(at);
  expect(kept.length).toBeLessThanOrEqual(at + LOOP_MIN_RUN - 1);
  const n = Number(/\((\d+) chars\)/.exec(String(end.failed ?? ''))![1]);
  const chars = Number(end.reasoningChars);
  expect(chars).toBeLessThanOrEqual(n);
  expect(n).toBeLessThanOrEqual(chars + LOOP_MIN_RUN - 1);
});

// (k) The cap is the model's own (`ai.models.<id>.maxThinkingChars`): the same endless
// thinking, a model configured to 8 000 characters, and the trip lands there — the kept
// head is exactly the configured cap and the failure line names the streamed count near
// it, never the host's 24 000 default.
test("a runaway is cut at the model's own thinking cap", async () => {
  const salad8k = salad(8_005);
  const model = new ScriptedModel();
  model.script([{ thinking: salad8k, signature: 'sig' }, { text: 'The answer.' }]);
  const rig = conversationRig(model, { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default', maxThinkingChars: 8_000 } } } } } });
  await rig.conv.send('go on');
  const events = journal(rig);
  const end = endOf(events);
  // The round aborted at the cap: the answer after the thinking never came.
  expect(Number.isInteger(Number(end.looped))).toBe(true);
  expect(JSON.stringify(events) + JSON.stringify(rig.conv.api)).not.toContain('The answer.');
  // The kept head is exactly 8 000 chars, and the line names the streamed count. This
  // assertion pins the guard's cap (the model's `maxThinkingChars`) only because that cap
  // here equals `REASONING_HEAD_CHARS`; the trip evidence below — `looped` and the
  // failure line's N — is what proves the guard, not the storage cap, did the cut.
  expect(String(answerOf(events).reasoning ?? '')).toBe(salad8k.slice(0, 8_000));
  expect(String(end.failed ?? '')).toMatch(/^the thinking ran away \(8\d{3} chars\) before any answer was written$/);
});
