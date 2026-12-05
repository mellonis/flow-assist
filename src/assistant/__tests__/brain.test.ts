// The session brain outside React: one registry and one state-file mirror built from
// plain dependencies, with no app, no component and no render (AGENTS.md, "the host
// makes its conversations through one registry").
import { afterEach, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBrain, type Brain, type BrainInit } from '../brain.ts';
import { startStateFiles } from '../state-file.ts';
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

// A session's mirror wherever the brain put it — beside its own `<id>.json`, under the
// project mirror (state-file.ts), never a flat file of this test's own guess.
function mirrorFile(home: string, id: string): string | null {
  const stack = [path.join(home, 'sessions')];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const at = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(at);
      else if (e.name === `${id}.state.json`) return at;
    }
  }
  return null;
}

const mirrorOf = (file: string): Record<string, unknown> & { tree: Array<Record<string, unknown>> } =>
  JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> & { tree: Array<Record<string, unknown>> };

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

// A daemon's loader facts are the host's own diagnostics (`src/server/screen-broker.ts`):
// they reach a conversation's own seam — the `tools_load` refusal reads them there — and
// never as a key on the services, where every key is a host service a plugin may call and
// every tool's ctx grows one more member.
test("a daemon's loader facts ride the brain's own seam, never a key on the services", () => {
  const facts = { startedAt: '2026-12-05T12:00:00.000Z', skipped: new Map([['slothp', 'broken: no build']]) };
  const { brain: b } = brain({ daemonSkips: facts });
  const made = b.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
  expect(made.deps.daemonSkips).toBe(facts);
  expect(Object.hasOwn(b.services(), 'daemonSkips')).toBe(false);
  // A host that is not a daemon hands no facts, and its answers are never decorated.
  const plain = brain().brain.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
  expect(plain.deps.daemonSkips).toBeUndefined();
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
  const started = spyOn(globalThis, 'setInterval');
  const cleared = spyOn(globalThis, 'clearInterval');
  try {
    const { brain: b } = brain();
    // The mirror's tick is the one interval a brain starts.
    expect(started).toHaveBeenCalledTimes(1);
    const made = b.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
    expect(b.registry.live()).toEqual([made]);

    b.closeAll('exit');
    expect(made.closed).toBe(true);
    expect(b.registry.live()).toEqual([]);
    // The mirror's timer went with the conversations: the one started handle is the one
    // cleared, so nothing ticks after the close.
    expect(cleared.mock.calls).toHaveLength(1);
    expect(cleared.mock.calls[0]![0] as unknown).toBe(started.mock.results[0]!.value);
  } finally {
    started.mockRestore();
    cleared.mockRestore();
  }
});

test('a brain kept in memory starts no mirror timer', () => {
  const started = spyOn(globalThis, 'setInterval');
  try {
    const writer = startStateFiles({ dir: null, sources: () => [] });
    expect(started).not.toHaveBeenCalled();
    writer.stop();
    writer.flushNow();
  } finally {
    started.mockRestore();
  }
});

test('while no TUI is attached the mirrors still show working/waiting states (menubar mind-share)', async () => {
  const { brain: b, home } = brain();
  // A session nobody draws: no App, no port, nothing of a TUI — only the brain a daemon
  // holds and the files a menu-bar watcher reads.
  const made = b.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
  made.setRows((rows) => [...rows, { role: 'user', content: 'hold the line' }]);
  made.save();
  const id = made.sessionId;

  // A turn runs (the flag `send` sets): one tick of the writer, and the mirror says
  // `working`, under this process's pid, so a watcher can tell a live session from one a
  // dead host wrote.
  made.busy = true;
  b.stateFiles.flushNow();
  const found = mirrorFile(home, id);
  expect(found).not.toBeNull();
  const file = found!;
  expect(mirrorOf(file)).toMatchObject({ version: 1, id, pid: process.pid, status: 'working' });
  expect(mirrorOf(file).tree[0]).toMatchObject({ key: 'root', kind: 'chat', status: 'working' });

  // A y/n with nobody attached: the mirror says `waiting` and names what it waits on.
  // Nobody in this process is going to answer it, and that is exactly what a watcher must
  // draw — not a blind `working`, and never an answer the host invented.
  made.busy = false;
  made.confirm = { name: 'run_command', args: '{"command":"ls"}', resolve: () => {} };
  b.stateFiles.flushNow();
  const waiting = mirrorOf(file);
  expect(waiting.status).toBe('waiting');
  expect(waiting.tree[0]).toMatchObject({ status: 'waiting', latest: 'run_command — y/n' });
});

test('closeAll composes the registry close and stops the mirror last, exactly once', () => {
  const { brain: b } = brain();
  const made = b.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
  made.setRows((rows) => [...rows, { role: 'user', content: 'one last thing' }]);
  made.save();
  // A y/n nobody answers: the shutdown must neither answer it nor wait on it.
  const answered: boolean[] = [];
  made.confirm = { name: 'run_command', args: '{"command":"ls"}', resolve: (ok) => answered.push(ok) };

  const order: string[] = [];
  const save = made.save.bind(made);
  made.save = (opts) => { order.push('save'); save(opts); };
  const unlock = made.releaseLock.bind(made);
  made.releaseLock = () => { order.push('unlock'); unlock(); };
  const close = made.close.bind(made);
  made.close = (reason, by) => { order.push(`close:${reason}`); close(reason, by); };

  const realClear = globalThis.clearInterval;
  globalThis.clearInterval = ((handle?: Parameters<typeof realClear>[0]) => {
    order.push('mirror-stop');
    realClear(handle);
  }) as unknown as typeof clearInterval;
  try {
    b.closeAll('server');
    // A second signal, or a client detaching while the first shutdown runs, finds the
    // work done: no second save, no second close, no second kill of the mirror.
    b.closeAll('server');
    b.closeAll('exit');
  } finally {
    globalThis.clearInterval = realClear;
  }

  // The registry's own order, kept whole: every session saved and unlocked before
  // anything is closed, and the mirror stopped after the last conversation is closed —
  // never before, so no tick ever sees the empty list a close leaves behind.
  expect(order).toEqual(['save', 'unlock', 'close:exit', 'mirror-stop']);
  expect(made.closed).toBe(true);
  // R7: a y/n pending with no client attached is not answered by the shutdown.
  expect(answered).toEqual([]);
});
