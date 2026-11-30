// The thinking effort of one request (../thinking.ts): the shape a model's ai.models
// entry declares — 'effort' or 'toggle' — the level the session's override or the
// model's own default names, and the one field that shape puts on the wire. Pure:
// config in, fragment out; a model that declares no shape gets nothing sent.
import { expect, test } from 'bun:test';
import { llmConfigNotes } from '../llm-endpoint';
import { EFFORT_LEVELS, thinkingBody, thinkingOf } from '../thinking';

test('a toggle model maps every level but off to on', () => {
  expect(thinkingOf({ models: { m: { reasoning: 'toggle', effort: 'high' } } }, 'm', undefined)).toEqual({ shape: 'toggle', on: true });
  expect(thinkingOf({ models: { m: { reasoning: 'toggle', effort: 'high' } } }, 'm', 'off')).toEqual({ shape: 'toggle', on: false });
});

test('an effort model passes the level verbatim', () => {
  expect(thinkingOf({ models: { m: { reasoning: 'effort', effort: 'high' } } }, 'm', 'low')).toEqual({ shape: 'effort', level: 'low' });
});

test('the session override beats the model default', () => {
  expect(thinkingOf({ models: { m: { reasoning: 'toggle', effort: 'on' } } }, 'm', 'off')).toEqual({ shape: 'toggle', on: false });
});

test('no shape sends nothing', () => {
  expect(thinkingOf({ models: { m: { effort: 'high' } } }, 'm', undefined)).toBeUndefined();
  expect(thinkingBody(undefined)).toEqual({});
});

test('an unnamed level sends nothing', () => {
  expect(thinkingOf({ models: { m: { reasoning: 'effort' } } }, 'm', undefined)).toBeUndefined();
  expect(thinkingOf({ models: { m: { reasoning: 'toggle' } } }, 'm', undefined)).toBeUndefined();
});

test('an effort level outside its vocabulary sends nothing', () => {
  // `off` is the toggle's word: a level kept from another shape must never become
  // `reasoning_effort`, and a word no vocabulary names is not a guess either.
  expect(thinkingOf({ models: { m: { reasoning: 'effort', effort: 'off' } } }, 'm', undefined)).toBeUndefined();
  expect(thinkingOf({ models: { m: { reasoning: 'effort' } } }, 'm', 'slow')).toBeUndefined();
});

test('the wire body names exactly one field per shape', () => {
  expect(thinkingBody({ shape: 'toggle', on: false })).toEqual({ chat_template_kwargs: { enable_thinking: false } });
  expect(thinkingBody({ shape: 'effort', level: 'high' })).toEqual({ reasoning_effort: 'high' });
});

test('the levels a picker may offer', () => {
  expect([...EFFORT_LEVELS.toggle]).toEqual(['off', 'on']);
  expect([...EFFORT_LEVELS.effort]).toEqual(['low', 'medium', 'high']);
});

test('a reasoning value this host does not know is a note, not a guess', () => {
  const notes = llmConfigNotes({ models: { m: { reasoning: 'thimk' } } });
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain('ai.models.m.reasoning "thimk"');
  // The request goes out with no thinking field at all — never a guessed one.
  expect(thinkingOf({ models: { m: { reasoning: 'thimk' } } }, 'm', 'low')).toBeUndefined();
  expect(llmConfigNotes({ models: { m: { reasoning: 'effort', effort: 'low' } } })).toEqual([]);
});
