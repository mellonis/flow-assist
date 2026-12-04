// The assistant's screen holds a handle, never a live conversation: its code may not
// name the conversation class or the registry, and every way onto a session goes through
// the brain's own open and the handle's show.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.join(import.meta.dir, '..', 'plugins', 'assistant.ts'), 'utf8');
// Code only: a comment may explain what the door hides.
const code = source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

test('the screen names no conversation or registry and holds no live object', () => {
  expect(code).not.toMatch(/\bConversation\b/);
  expect(code).not.toMatch(/ConversationRegistry|registryRef|stateFilesRef|convRef\.current!/);
  expect(code).not.toMatch(/from '\.\.\/assistant\/conversation\.js'/);
  // What it holds is the handle, made for the brain's id.
  expect(code).toContain('new ChatTarget(client');
});

test('a switch opens the session on the brain and shows the handle it adopts', () => {
  // `/resume`, the picker and the start-up continue all take the brain's open; the one
  // way a conversation reaches the screen is the handle's own show.
  expect(code).toContain('client.openSession(last.id)');
  expect(code).toContain('client.openSession(id)');
  expect(code).toContain('void next.show()');
});
