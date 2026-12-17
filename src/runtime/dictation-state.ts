// The dictation state machine (pure; the chat component wires it).
//
// Everything upstream — the wire, the broker, the daemon, the client — moves
// dictation answers around; this module turns those answers into field-text
// edits. A partial owns a span of the field and refreshes it in place, never
// touching the text around it; the final snaps the span to the answer's text;
// the person's Esc discards the span in the wait, and so does every failure —
// a partial is display only and is never kept once its span is gone, and the
// note says why. In recording, Esc is the stop ask: the run moves to the wait
// and the final pass lands the take — never a discard. A conversation switch
// abandons the run instead: the phase settles to idle and the field is left
// alone, every byte where it lies — the span belonged to the field the run
// spoke into, and by the time the switch lands that field may already be
// another conversation's draft, so no splice here can be trusted. The module
// is not the network: a `key` emits nothing, and the component decides which
// `client.dictate` action to call.

export type DictationPhase = 'idle' | 'recording' | 'final';

export interface DictationState {
  phase: DictationPhase;
  startedAt: number | undefined; // recording only — the status line's 0:07
  span: { start: number; end: number } | undefined; // the field range the partial owns
  note: string | undefined; // the readable failure, shown in the field's place
}

export type DictationEvent =
  | { t: 'key'; now: number } // the dictate key or Enter while recording
  | { t: 'cancelKey'; input: string } // Esc — the field's text rides along for the wait's removal; in recording the stop ask, and the input is not read
  | { t: 'abandon' } // the conversation switched — the run ends, the field is left alone
  | { t: 'started' }
  | { t: 'startRefused'; error: string }
  | { t: 'partial'; text: string; input: string; cursor: number }
  | { t: 'final'; text: string; capped?: boolean; input: string; cursor: number }
  | { t: 'failed'; error: string; input: string }
  | { t: 'down'; input: string }; // the client's connection dropped

export interface DictationStep {
  state: DictationState;
  input?: string; // present, with `cursor`, when the field text must move
  cursor?: number;
}

// The module's own wordings — the only notes whose text no event carries.
const DOWN_NOTE = 'the dictation connection dropped — nothing was kept.';
const CAPPED_NOTE = 'the transcript was cut at the recording cap.';

const clamp = (n: number, lo: number, hi: number): number => Math.min(Math.max(n, lo), hi);

// The run is over whatever the phase held: idle, no clock, no span. The note
// survives only where the caller hands one in. The field moves only where a
// caller splices — `releaseStep` below — never inside `settled` itself.
const settled = (note: string | undefined): DictationStep => ({
  state: { phase: 'idle', startedAt: undefined, span: undefined, note },
});

// A partial refreshes the span in place: it replaces exactly the span's range
// and the span re-points over the new text, the cursor riding the new end.
// With no span yet — the first answer — it inserts at the cursor and the span
// is born around the inserted text. An empty partial owns nothing: the
// previous span text stays on screen and the span never collapses.
const partialStep = (s: DictationState, ev: { text: string; input: string; cursor: number }): DictationStep => {
  if (ev.text === '') return { state: s };
  const input = ev.input;
  if (s.span === undefined) {
    const start = clamp(ev.cursor, 0, input.length);
    const end = start + ev.text.length;
    return {
      state: { ...s, span: { start, end } },
      input: input.slice(0, start) + ev.text + input.slice(start),
      cursor: end,
    };
  }
  const start = clamp(s.span.start, 0, input.length);
  const end = clamp(s.span.end, start, input.length);
  return {
    state: { ...s, span: { start, end: start + ev.text.length } },
    input: input.slice(0, start) + ev.text + input.slice(end),
    cursor: start + ev.text.length,
  };
};

// The final is the truth: the span becomes the answer's text whole — an empty
// answer takes the last partial back out — and the run settles to idle. With
// no span yet it inserts at the cursor like a first answer.
const finalStep = (
  s: DictationState,
  ev: { text: string; input: string; cursor: number },
  capped: boolean,
): DictationStep => {
  const done = settled(capped ? CAPPED_NOTE : undefined);
  if (s.span === undefined) {
    if (ev.text === '') return done;
    const start = clamp(ev.cursor, 0, ev.input.length);
    return {
      ...done,
      input: ev.input.slice(0, start) + ev.text + ev.input.slice(start),
      cursor: start + ev.text.length,
    };
  }
  const start = clamp(s.span.start, 0, ev.input.length);
  const end = clamp(s.span.end, start, ev.input.length);
  return {
    ...done,
    input: ev.input.slice(0, start) + ev.text + ev.input.slice(end),
    cursor: start + ev.text.length,
  };
};

// The span's text leaves the field, the text around it closes up, and the
// cursor takes the span's start: the wait's Esc and every failure release the
// span this way. A partial is display only — once the span is gone its text is
// never left behind as editable field text.
const releaseStep = (s: DictationState, input: string, note: string | undefined): DictationStep => {
  const done = settled(note);
  if (s.span === undefined) return done;
  const start = clamp(s.span.start, 0, input.length);
  const end = clamp(s.span.end, start, input.length);
  return { ...done, input: input.slice(0, start) + input.slice(end), cursor: start };
};

export function reduceDictation(s: DictationState, ev: DictationEvent): DictationStep {
  if (s.phase === 'idle') {
    switch (ev.t) {
      case 'key':
        // The component decides to call client.dictate('start'); the module
        // only arms the status line's clock and clears the last note — it
        // renders in the field's place until the next key.
        return { state: { phase: 'idle', startedAt: ev.now, span: undefined, note: undefined } };
      case 'abandon':
        // Identity: there is no run to end, and a note a refusal left standing
        // is not a switch's to clear.
        return { state: s };
      case 'started':
        return { state: { phase: 'recording', startedAt: s.startedAt, span: undefined, note: undefined } };
      case 'startRefused':
        return settled(ev.error);
      case 'failed':
        return releaseStep(s, ev.input, ev.error);
      default:
        // A late partial or final settles nothing: the run the event belonged
        // to is already over, and the state returns as it is.
        return { state: s };
    }
  }
  if (s.phase === 'recording') {
    switch (ev.t) {
      case 'key':
      case 'cancelKey':
        // The stop ask — the dictate key, ⏎, or Esc: the component calls
        // client.dictate('stop') and the final pass waits — the span stays
        // owned until the answer snaps it. Esc here is stop-and-keep, never
        // a discard: the person's reflex keeps the take, and discarding one
        // is the wait's own Esc.
        return { state: { phase: 'final', startedAt: undefined, span: s.span, note: s.note } };
      case 'abandon':
        // The conversation switch: the run ends and the field is not touched —
        // no splice, no cursor move, the span's bytes stay where the field has
        // them.
        return settled(undefined);
      case 'partial':
        return partialStep(s, ev);
      case 'final':
        return finalStep(s, ev, ev.capped === true);
      case 'failed':
        return releaseStep(s, ev.input, ev.error);
      case 'down':
        return releaseStep(s, ev.input, DOWN_NOTE);
      default:
        // A start's answer belongs to a start ask; none is live here.
        return { state: s };
    }
  }
  // The transcribing wait: the final answer and the wait's own Esc (the
  // discard) are the only things that act.
  switch (ev.t) {
    case 'final':
      return finalStep(s, ev, ev.capped === true);
    case 'abandon':
      // The conversation switch: the run ends and the field is not touched —
      // the same field-less settle the recording phase gives it.
      return settled(undefined);
    case 'cancelKey':
      // The wait's Esc is the discard: the span's text leaves the field, no
      // note stands. Recording's Esc never reaches here — it is the stop ask.
      return releaseStep(s, ev.input, undefined);
    case 'failed':
      return releaseStep(s, ev.input, ev.error);
    case 'down':
      return releaseStep(s, ev.input, DOWN_NOTE);
    default:
      // A straggler partial and a second key press settle nothing.
      return { state: s };
  }
}
