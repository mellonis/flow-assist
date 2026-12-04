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

test('the screen names no conversation or registry, reads no live state, and holds no live object', () => {
  expect(code).not.toMatch(/\bConversation\b/);
  expect(code).not.toMatch(/ConversationRegistry|registryRef|stateFilesRef|convRef\.current!/);
  expect(code).not.toMatch(/from '\.\.\/assistant\/conversation\.js'/);
  // The module graph as well: the in-process door pulls the live-conversation tree in
  // behind it, so the screen's imports keep it out — a door swap has nothing to evict.
  expect(code).not.toMatch(/from '\.\.\/server\/local\.js'/);
  // A READING of live state is forbidden however it is reached: not through the host's
  // `services.brain`/`stateFiles`, and not a cast that reads past an owner record's own
  // declared fields onto the live object behind it.
  expect(code).not.toMatch(/services\.brain\b|stateFiles/);
  expect(code).not.toMatch(/workOwner\(\)\s+as\b/);
  // The child path maps the wire's row to the screen's row; an `as never` on any of its
  // calls would silence the type door that keeps the two shapes honest.
  expect(code).not.toMatch(/agentsPanelRows\([^)]*\bas never|subagentListing\([^)]*\bas never|stopTargetIndex\([^)]*\bas never|tellTargetIndex\([^)]*\bas never|watchState\([^)]*\bas never/);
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

test('the session list and its records are the brain\'s: the screen never lists or deletes them', () => {
  // The list comes over the wire (`client.sessions`), the housekeeping is the brain's
  // (`client.maintain`), and the session store is not imported for runtime: the screen
  // cannot touch the files the daemon owns.
  expect(code).not.toMatch(/from '\.\.\/assistant\/sessions\.js'/);
  expect(code).not.toMatch(/listSessions|pruneSessions|sweepJournals/);
  expect(code).not.toMatch(/fs\.(?:unlinkSync|rmSync|rm)\b/);
  expect(code).toContain('client.sessions()');
  expect(code).toContain('client.maintain()');
});

test('the App builds no brain: the one door is the client it is handed', () => {
  // The flip's eviction: the runtime's screen is a client of the machine's brain. A
  // local brain would put a second one behind the screen; the in-process door lives in
  // `serve` and in a test rig only.
  const app = fs.readFileSync(path.join(import.meta.dir, '..', 'runtime', 'app.tsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  expect(app).not.toMatch(/createBrain|LocalBrainClient|servicesForBrain/);
  expect(app).not.toMatch(/from '\.\.\/server\/local\.js'/);
  expect(app).toContain('brainClient(services)');
});
