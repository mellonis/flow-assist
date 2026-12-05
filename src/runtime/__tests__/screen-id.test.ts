// The one parser for the screen-id spelling `<plugin>:<screen>` (src/runtime/screen-id.ts),
// the split every reader of that spelling goes through.
import { expect, test } from 'bun:test';
import { parseScreenId } from '../screen-id.ts';

test('a screen id splits at its first colon, and a bare name splits nothing', () => {
  expect(parseScreenId('notes:list')).toEqual({ plugin: 'notes', screen: 'list' });
  // Everything the first colon leaves is the screen — a colon inside it is data.
  expect(parseScreenId('notes:a:b')).toEqual({ plugin: 'notes', screen: 'a:b' });
  // A bare name is one noun: whose plugin it is stays the caller's question.
  expect(parseScreenId('list')).toBeNull();
  // A leading colon is part of the name, not a plugin boundary.
  expect(parseScreenId(':list')).toBeNull();
  // An empty screen half is still a split: the name says which plugin, and says no screen.
  expect(parseScreenId('notes:')).toEqual({ plugin: 'notes', screen: '' });
});
