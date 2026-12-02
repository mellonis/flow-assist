// The session brain outside React: one registry and one state-file mirror built from
// plain dependencies, with no app, no component and no render (AGENTS.md, "the host
// makes its conversations through one registry").
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBrain, type Brain, type BrainInit } from '../brain.ts';
import { acquireLock, loadSession, releaseLock, sessionFingerprint } from '../sessions.ts';

const dirs: string[] = [];
const brains: Brain[] = [];

afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const tmp = (): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-brain-')));
  dirs.push(d);
  return d;
};

// A brain on plain dependencies, as the chat and the one-shot prompt build theirs: the
// host's config and services, the notifier, and where its sessions live.
const brain = (over: Partial<BrainInit> = {}): { brain: Brain; home: string } => {
  const home = tmp();
  const config: Record<string, unknown> = {
    ai: {},
    memory: { file: path.join(home, 'memory.json') },
    workspace: { dir: path.join(home, 'projects') },
    shell: { roots: [home] },
  };
  const b = createBrain({
    config: () => config,
    services: () => ({}),
    notify: () => {},
    sessionsDir: () => path.join(home, 'sessions'),
    canAsk: true,
    ...over,
  });
  brains.push(b);
  return { brain: b, home };
};

test('a brain is born with an empty registry and no conversation of its own', () => {
  const { brain: b } = brain();
  expect(b.registry.live()).toEqual([]);
  expect(typeof b.registry.lockToken).toBe('string');
  // The mirror exists from birth, even with nothing to write.
  expect(typeof b.stateFiles.stop).toBe('function');
});

test('a conversation the brain makes saves its session and comes back through it', () => {
  const { brain: b } = brain();
  const made = b.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
  // Every conversation of the brain holds the brain's own lock token.
  expect(made.deps.lockToken).toBe(b.registry.lockToken);
  made.setRows((rows) => [...rows, { role: 'user', content: 'hello' }]);
  made.save();
  const id = made.sessionId;
  const home = made.homes.get(id)!;
  expect(fs.existsSync(path.join(home, `${id}.json`))).toBe(true);
  const saved = loadSession(home, id)!;
  const fingerprint = sessionFingerprint(home, id);
  made.close('exit');
  releaseLock(home, id, b.registry.lockToken);

  acquireLock(home, id, b.registry.lockToken);
  const back = b.registry.restore(saved, fingerprint, home, { policy: { kind: 'ask' } });
  expect(back.sessionId).toBe(id);
  expect(b.registry.bySession(id)).toBe(back);
  expect(back.messages).toContainEqual({ role: 'user', content: 'hello' });
});

test('closeAll closes every conversation the brain made and stops its mirror', () => {
  const started: unknown[] = [];
  const cleared: unknown[] = [];
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  globalThis.setInterval = ((fn: () => void, ms?: number) => {
    const handle = realSet(fn, ms);
    started.push(handle);
    return handle;
  }) as unknown as typeof setInterval;
  globalThis.clearInterval = ((handle?: Parameters<typeof realClear>[0]) => {
    cleared.push(handle);
    realClear(handle);
  }) as unknown as typeof clearInterval;
  try {
    const { brain: b } = brain();
    // The mirror's tick is the one interval a brain starts.
    expect(started).toHaveLength(1);
    const made = b.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
    expect(b.registry.live()).toEqual([made]);

    b.closeAll('exit');
    expect(made.closed).toBe(true);
    expect(b.registry.live()).toEqual([]);
    // The mirror's timer went with the conversations: nothing ticks after the close.
    expect(cleared).toEqual(started);
  } finally {
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
  }
});
