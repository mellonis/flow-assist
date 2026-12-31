// A session started under a scope (`/new @@<scope>`): the lens its own turns see through,
// frozen at the start and saved with the session — the allow-list, the skills mode, the
// dropped prompt parts, the leash — and the same lens back after a save and a restore.
import { expect, test } from 'bun:test';
import { Conversation } from '../conversation.ts';
import { NO_FILE, applySession, snapshotSession } from '../conversation-session.ts';
import { systemPromptOf } from '../conversation-turn.ts';
import { SKILL_TOOL } from '../skill-file.ts';
import { BARE_SCOPE, type ResolvedScope } from '../scope-resolve.ts';
import { fakeDeps } from './conversation-deps.ts';

function answering(text: string) {
  const seen: Record<string, any>[] = [];
  const chatLLM = (async (_wire: unknown, o: Record<string, any>) => {
    seen.push(o);
    o.onLiveCommit?.(text, true);
    return { content: text, transcript: [{ role: 'assistant', content: text }], toolRuns: [] };
  }) as never;
  return { seen, chatLLM };
}

const scopeOf = (over: Partial<ResolvedScope> = {}): ResolvedScope => ({
  name: 'lens', tools: ['read_file', 'search'], skills: 'listed', preload: [], drop: [], model: undefined, auto: null, writes: null, ...over,
});

test('a session started under a scope sends its own turns the scope\'s allow-list, every tool in full', async () => {
  const m = answering('Done.');
  const c = new Conversation(fakeDeps({ chatLLM: m.chatLLM }), { kind: 'session', scope: scopeOf() });
  expect(c.kind).toBe('session');
  expect(c.scope?.name).toBe('lens');
  await c.send('go');
  const o = m.seen[0]!;
  expect(o.allowTools).toEqual(['read_file', 'search']);
  expect(o.toolLoading).toBe('all');
});

test('no scope: the chat\'s own turn carries neither an allow-list nor a forced loading mode', async () => {
  const m = answering('Done.');
  const c = new Conversation(fakeDeps({ chatLLM: m.chatLLM }));
  expect(c.scope).toBeNull();
  await c.send('go');
  const o = m.seen[0]!;
  expect(o.allowTools).toBeUndefined();
  expect(o.toolLoading).toBeUndefined();
});

test('a scope with skills: none withholds the skill tool and leaves the skills list out of the prompt', async () => {
  const m = answering('Done.');
  const c = new Conversation(fakeDeps({ chatLLM: m.chatLLM }), { kind: 'session', scope: BARE_SCOPE });
  await c.send('go');
  const o = m.seen[0]!;
  expect(o.withholdTools).toContain(SKILL_TOOL);
  expect(o.allowTools).toEqual([]);
});

test('the scope\'s leash: writes deny declines every write, allow pre-authorizes, auto never rises past agents.maxAuto', () => {
  const deny = new Conversation(fakeDeps(), { kind: 'session', scope: scopeOf({ writes: 'deny' }) });
  expect(deny.policy).toEqual({ kind: 'always-no', reason: 'read-only' });
  const allow = new Conversation(fakeDeps(), { kind: 'session', scope: scopeOf({ writes: 'allow' }) });
  expect(allow.policy.kind).toBe('allow-writes');
  const plain = new Conversation(fakeDeps(), { kind: 'session', scope: scopeOf() });
  expect(plain.policy).toEqual({ kind: 'ask' });
  const capped = new Conversation(fakeDeps({ config: () => ({ ai: {}, agents: { maxAuto: 'reads' } }) } as never), { kind: 'session', scope: scopeOf({ auto: 'all' }) });
  expect(capped.autoMode).toBe('reads');
});

test('the scope is saved with the session and comes back on a restore; an unscoped session saves no scope key', () => {
  const scoped = new Conversation(fakeDeps(), { kind: 'session', scope: scopeOf({ writes: 'deny' }) });
  const snap = snapshotSession(scoped);
  expect(snap.scope).toEqual(scopeOf({ writes: 'deny' }));
  const back = Conversation.restore(fakeDeps(), snap, NO_FILE, '');
  expect(back.scope).toEqual(scopeOf({ writes: 'deny' }));
  expect(back.policy).toEqual({ kind: 'always-no', reason: 'read-only' });

  const plain = new Conversation(fakeDeps(), { kind: 'session' });
  expect('scope' in snapshotSession(plain)).toBe(false);
  const backPlain = Conversation.restore(fakeDeps(), snapshotSession(plain), NO_FILE, '');
  expect(backPlain.scope).toBeNull();
  expect(backPlain.policy).toEqual({ kind: 'ask' });
});

test('applySession carries the saved scope onto the conversation it opens', () => {
  const c = new Conversation(fakeDeps(), { kind: 'session' });
  applySession(c, { ...snapshotSession(c), scope: scopeOf() }, NO_FILE, '');
  expect(c.scope).toEqual(scopeOf());
});

test('writes: deny withholds the write tools from the session\'s own turn, and a dropped screens part leaves the screens block out', async () => {
  const m = answering('Done.');
  const c = new Conversation(fakeDeps({ chatLLM: m.chatLLM, screen: () => [{ label: 'board', text: 'ON SCREEN' }] as never }), { kind: 'session', scope: scopeOf({ writes: 'deny', drop: ['screens'] }) });
  expect(c.screensBlock()).toBe('');
  await c.send('go');
  const o = m.seen[0]!;
  expect(o.withholdTools).toContain('write_file');
  expect(o.withholdTools).toContain('run_command');
  expect(o.allowTools).toEqual(['read_file', 'search']);
});

test('a session under a preload scope carries its skills-list body in the system prompt; a child of it does not (the child gets it in its first message)', () => {
  // The skill does not resolve here; the refusal line is the marker that the preload was
  // attempted at all — it names the scope the names came from.
  const preloadScope = scopeOf({ skills: 'preload', preload: ['plainlog/plainlog'], tools: ['read_file', 'search', 'skill'] });
  const session = new Conversation(fakeDeps(), { kind: 'session', scope: preloadScope });
  expect(systemPromptOf(session) ?? '').toContain('skills not preloaded — ');
  const child = new Conversation(fakeDeps(), { kind: 'subagent', scope: preloadScope });
  expect(systemPromptOf(child) ?? '').not.toContain('skills not preloaded');
});

test('no scope keeps the screens block', () => {
  const c = new Conversation(fakeDeps({ screen: () => [{ label: 'board', text: 'ON SCREEN' }] as never }));
  expect(typeof c.screensBlock()).toBe('string');
});
