import { expect, test } from 'bun:test';
import { HEAD_DETAIL_VALUE_MAX, headNotesOf, whereNote } from '../session-text.js';

// The notes that say where the session is leave the transcript for the head strip's
// details: the newest value per label, the other notes and every message still drawn.
// The `/clear` note is not one of them — it answers the person's command.
test('headNotesOf splits the host where-notes into details, newest per label, and leaves the rest visible', () => {
  const rows = [
    { role: 'user', content: 'hello' },
    { role: 'note', content: 'model: old-model' },
    { role: 'note', content: 'Project instructions: ~/app/AGENTS.md' },
    { role: 'note', content: 'now in /work/app' },
    { role: 'note', content: 'Conversation cleared. 2 memories are kept — /memory shows and removes.' },
    { role: 'note', content: 'some other note' },
    { role: 'assistant', content: 'hi' },
    { role: 'note', content: 'model: new-model' },
  ];
  const { visible, details } = headNotesOf(rows);
  expect(details).toEqual([
    { label: 'model', value: 'new-model' },
    { label: 'Project instructions', value: '~/app/AGENTS.md' },
    { label: 'shell', value: '/work/app' },
  ]);
  expect(visible.map((r) => r.content)).toEqual([
    'hello',
    'Conversation cleared. 2 memories are kept — /memory shows and removes.',
    'some other note',
    'hi',
  ]);
});

test('headNotesOf cuts a long value on a code-point boundary and keeps whereNote as it is', () => {
  const long = '🙂'.repeat(HEAD_DETAIL_VALUE_MAX + 10);
  const { details } = headNotesOf([{ role: 'note', content: `Project instructions: ${long}` }]);
  expect(Array.from(details[0]!.value).length).toBe(HEAD_DETAIL_VALUE_MAX);
  expect(details[0]!.value.endsWith('…')).toBe(true);
  expect(whereNote('/w/app', '/w/app')).toBe('in /w/app');
});
