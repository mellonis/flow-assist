// The dictation state machine's rules (src/runtime/dictation-state.ts): the span
// that refreshes in place, the final that snaps, the cancel that removes, and
// the late events that settle nothing. Every field move asserts exact strings
// with the span in the middle, so the text around it is pinned byte for byte.
import { expect, test } from 'bun:test';
import { reduceDictation } from '../dictation-state';
import type { DictationState } from '../dictation-state';

const idle: DictationState = { phase: 'idle', startedAt: undefined, span: undefined, note: undefined };

// A recording state that owns the field range `span` (the last partial's text).
const rec = (span?: { start: number; end: number }): DictationState => ({
  phase: 'recording',
  startedAt: 1_000,
  span,
  note: undefined,
});

test('the dictate key in idle emits nothing and arms the clock; a standing note clears', () => {
  // The module is not the network: the component reads this result and decides
  // to call client.dictate('start'). The field does not move.
  const step = reduceDictation(idle, { t: 'key', now: 5_000 });
  expect(step.input).toBeUndefined();
  expect(step.cursor).toBeUndefined();
  expect(step.state.phase).toBe('idle');
  expect(step.state.startedAt).toBe(5_000);
  // The failure note renders in the field's place until the next key.
  const noted: DictationState = {
    ...idle,
    note: 'flow-assist-menubar is not connected — dictation runs on the menu bar app.',
  };
  expect(reduceDictation(noted, { t: 'key', now: 6_000 }).state.note).toBeUndefined();
});

test('started in idle enters recording with the armed clock and an empty span', () => {
  const armed = reduceDictation(idle, { t: 'key', now: 5_000 }).state;
  const step = reduceDictation(armed, { t: 'started' });
  expect(step.state.phase).toBe('recording');
  expect(step.state.startedAt).toBe(5_000);
  expect(step.state.span).toBeUndefined();
  expect(step.state.note).toBeUndefined();
  // A start moves no text.
  expect(step.input).toBeUndefined();
  expect(step.cursor).toBeUndefined();
  // A started that arrives with no armed key still enters recording; the
  // component always arms first, so the status line then has no clock to tick.
  const stray = reduceDictation(idle, { t: 'started' }).state;
  expect(stray.phase).toBe('recording');
  expect(stray.startedAt).toBeUndefined();
});

test('the first partial inserts at the cursor and the span is born around it', () => {
  const step = reduceDictation(rec(), {
    t: 'partial',
    text: 'dictation',
    input: 'before  after',
    cursor: 7,
  });
  expect(step.input).toBe('before dictation after');
  expect(step.cursor).toBe(16);
  expect(step.state.span).toEqual({ start: 7, end: 16 });
  expect(step.state.phase).toBe('recording');
});

test('a partial replaces exactly its span, re-points it, and the text around is byte-identical', () => {
  let step = reduceDictation(rec({ start: 7, end: 12 }), {
    t: 'partial',
    text: 'hi there',
    input: 'before hello after',
    cursor: 12,
  });
  expect(step.input).toBe('before hi there after');
  expect(step.cursor).toBe(15);
  expect(step.state.span).toEqual({ start: 7, end: 15 });
  expect(step.input?.slice(0, 7)).toBe('before ');
  expect(step.input?.slice(15)).toBe(' after');
  // The next partial re-points the same span over the new text.
  step = reduceDictation(step.state, { t: 'partial', text: 'hey', input: 'before hi there after', cursor: 16 });
  expect(step.input).toBe('before hey after');
  expect(step.cursor).toBe(10);
  expect(step.state.span).toEqual({ start: 7, end: 10 });
  expect(step.input?.slice(0, 7)).toBe('before ');
  expect(step.input?.slice(10)).toBe(' after');
});

test('an empty partial keeps the previous span text and never collapses the span', () => {
  const s = rec({ start: 7, end: 12 });
  const step = reduceDictation(s, {
    t: 'partial',
    text: '',
    input: 'before hello after',
    cursor: 12,
  });
  expect(step.state).toBe(s);
  expect(step.state.span).toEqual({ start: 7, end: 12 });
  expect(step.input).toBeUndefined();
  expect(step.cursor).toBeUndefined();
  // An empty first partial owns nothing: no span is born either.
  const first = reduceDictation(rec(), { t: 'partial', text: '', input: 'before after', cursor: 7 });
  expect(first.state.span).toBeUndefined();
  expect(first.input).toBeUndefined();
});

test('the dictate key while recording enters the transcribing wait with the span carried', () => {
  const step = reduceDictation(rec({ start: 7, end: 12 }), { t: 'key', now: 2_000 });
  expect(step.state.phase).toBe('final');
  // The clock counts recording only; the wait draws `… transcribing`.
  expect(step.state.startedAt).toBeUndefined();
  expect(step.state.span).toEqual({ start: 7, end: 12 });
  expect(step.input).toBeUndefined();
  expect(step.cursor).toBeUndefined();
});

test('the final snaps: the span becomes the answer and the phase settles to idle', () => {
  const step = reduceDictation(rec({ start: 7, end: 12 }), {
    t: 'final',
    text: 'hello world, recorded',
    input: 'before hello after',
    cursor: 12,
  });
  expect(step.input).toBe('before hello world, recorded after');
  expect(step.cursor).toBe(28);
  expect(step.state.phase).toBe('idle');
  expect(step.state.span).toBeUndefined();
  expect(step.state.startedAt).toBeUndefined();
  expect(step.input?.slice(0, 7)).toBe('before ');
  expect(step.input?.slice(28)).toBe(' after');
});

test('the final with no span inserts at the cursor like a first answer', () => {
  const step = reduceDictation(rec(), { t: 'final', text: 'the text', input: 'before  after', cursor: 7 });
  expect(step.input).toBe('before the text after');
  expect(step.cursor).toBe(15);
  expect(step.state.phase).toBe('idle');
  expect(step.state.span).toBeUndefined();
});

test('a capped final snaps all the same and notes the cut', () => {
  const step = reduceDictation(rec({ start: 7, end: 12 }), {
    t: 'final',
    text: 'cut here',
    capped: true,
    input: 'before hello after',
    cursor: 12,
  });
  expect(step.input).toBe('before cut here after');
  expect(step.state.phase).toBe('idle');
  expect(step.state.note).toBeTruthy();
});

test('cancelKey in recording is stop-and-keep — the wait it enters snaps the final all the same', () => {
  // Esc in recording is the stop ask, never a discard: the run moves to the
  // transcribing wait with the span carried and the field untouched — the
  // input rides along for the wait's own Esc and is not read here.
  const step = reduceDictation(rec({ start: 7, end: 12 }), {
    t: 'cancelKey',
    input: 'before hello after',
  });
  expect(step.state.phase).toBe('final');
  expect(step.state.startedAt).toBeUndefined();
  expect(step.state.span).toEqual({ start: 7, end: 12 });
  expect(step.input).toBeUndefined();
  expect(step.cursor).toBeUndefined();
  // The take is kept: the final the wait answers snaps the carried span the
  // way any stop's final does.
  const snapped = reduceDictation(step.state, {
    t: 'final',
    text: 'hello world, recorded',
    input: 'before hello after',
    cursor: 12,
  });
  expect(snapped.input).toBe('before hello world, recorded after');
  expect(snapped.cursor).toBe(28);
  expect(snapped.state.phase).toBe('idle');
});

test('cancelKey during the transcribing wait is the discard — recording\'s Esc never takes one', () => {
  // The wait is the only phase whose Esc discards: the span's text leaves the
  // field, the text around it closes up, and no note stands.
  const waiting = reduceDictation(rec({ start: 7, end: 12 }), { t: 'key', now: 2_000 }).state;
  const step = reduceDictation(waiting, { t: 'cancelKey', input: 'before hello after' });
  expect(step.input).toBe('before  after');
  expect(step.cursor).toBe(7);
  expect(step.state.phase).toBe('idle');
  expect(step.state.span).toBeUndefined();
});

test('cancelKey with no span moves nothing — recording waits, the wait settles', () => {
  // Recording's Esc is the stop ask: with no span yet the run still moves to
  // the wait, and no text moves.
  const step = reduceDictation(rec(), { t: 'cancelKey', input: 'before after' });
  expect(step.input).toBeUndefined();
  expect(step.cursor).toBeUndefined();
  expect(step.state.phase).toBe('final');
  expect(step.state.span).toBeUndefined();
  // The wait's Esc with no span still settles the run — nothing to remove.
  const waiting = reduceDictation(rec(), { t: 'key', now: 2_000 }).state;
  const discard = reduceDictation(waiting, { t: 'cancelKey', input: 'before after' });
  expect(discard.input).toBeUndefined();
  expect(discard.cursor).toBeUndefined();
  expect(discard.state.phase).toBe('idle');
  expect(discard.state.span).toBeUndefined();
});

test('abandon settles a live run to idle and moves no text — recording and the wait alike', () => {
  // The conversation switch's event: the run is over and the field is left
  // alone — no splice, no cursor. The span's bytes stay wherever the field has
  // them, whoever's draft that now is.
  const waiting = reduceDictation(rec({ start: 7, end: 12 }), { t: 'key', now: 2_000 }).state;
  for (const s of [rec({ start: 7, end: 12 }), waiting]) {
    const step = reduceDictation(s, { t: 'abandon' });
    expect(step.state.phase).toBe('idle');
    expect(step.state.span).toBeUndefined();
    expect(step.state.startedAt).toBeUndefined();
    expect(step.state.note).toBeUndefined();
    expect(step.input).toBeUndefined();
    expect(step.cursor).toBeUndefined();
  }
});

test('abandon in idle is identity — a standing note is not a switch\'s to clear', () => {
  const noted: DictationState = {
    ...idle,
    note: 'flow-assist-menubar is not connected — dictation runs on the menu bar app.',
  };
  const step = reduceDictation(noted, { t: 'abandon' });
  expect(step.state).toBe(noted);
  expect(step.input).toBeUndefined();
  expect(step.cursor).toBeUndefined();
});

test('failed tears the run down, discards the transcribed span, and says why', () => {
  const step = reduceDictation(rec({ start: 7, end: 12 }), {
    t: 'failed',
    error: 'the menubar lost the microphone.',
    input: 'before hello after',
  });
  // A partial is display only: the span's text leaves the field and the text
  // around it closes up — the same splice the person's cancel uses.
  expect(step.input).toBe('before  after');
  expect(step.cursor).toBe(7);
  expect(step.state.phase).toBe('idle');
  expect(step.state.span).toBeUndefined();
  expect(step.state.note).toBe('the menubar lost the microphone.');
});

test('startRefused in idle notes the refusal and clears the armed clock', () => {
  const armed = reduceDictation(idle, { t: 'key', now: 5_000 }).state;
  const step = reduceDictation(armed, {
    t: 'startRefused',
    error: 'flow-assist-menubar is not connected — dictation runs on the menu bar app.',
  });
  expect(step.state.phase).toBe('idle');
  expect(step.state.startedAt).toBeUndefined();
  expect(step.state.note).toBe('flow-assist-menubar is not connected — dictation runs on the menu bar app.');
  expect(step.input).toBeUndefined();
  expect(step.cursor).toBeUndefined();
});

test('a dropped connection tears the run down, discards the span, and notes itself', () => {
  const step = reduceDictation(rec({ start: 7, end: 12 }), { t: 'down', input: 'before hello after' });
  expect(step.input).toBe('before  after');
  expect(step.cursor).toBe(7);
  expect(step.state.phase).toBe('idle');
  expect(step.state.span).toBeUndefined();
  expect(step.state.note).toBeTruthy();
});

test('a late partial or final settles nothing — idle events but the four act none', () => {
  // The review-focus rule: an event for a run that is already over leaves the
  // state object as it is and moves no text.
  for (const ev of [
    { t: 'partial', text: 'late', input: 'before after', cursor: 7 },
    { t: 'final', text: 'late', input: 'before after', cursor: 7 },
    { t: 'cancelKey', input: 'before after' },
    { t: 'down', input: 'before after' },
  ] as const) {
    const step = reduceDictation(idle, ev);
    expect(step.state).toBe(idle);
    expect(step.input).toBeUndefined();
    expect(step.cursor).toBeUndefined();
  }
});

test('in the transcribing wait a straggler partial and a second key settle nothing', () => {
  const waiting = reduceDictation(rec({ start: 7, end: 12 }), { t: 'key', now: 2_000 }).state;
  // The stop ask ended the span's ownership; a straggler partial owns nothing
  // and the final will snap over the span it carried.
  const stray = reduceDictation(waiting, { t: 'partial', text: 'late', input: 'before hello after', cursor: 12 });
  expect(stray.state).toBe(waiting);
  expect(stray.input).toBeUndefined();
  // The key is already settled: another press does not tear the wait down.
  expect(reduceDictation(waiting, { t: 'key', now: 3_000 }).state).toBe(waiting);
});

test('a cursor past the field clamps to its length', () => {
  const step = reduceDictation(rec(), { t: 'partial', text: 'C', input: 'ab', cursor: 100 });
  expect(step.input).toBe('abC');
  expect(step.cursor).toBe(3);
  expect(step.state.span).toEqual({ start: 2, end: 3 });
});
