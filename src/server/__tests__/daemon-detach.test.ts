// `flow-assist serve --detach`'s thin raise (`startDetachedDaemon`): the same program is
// re-executed detached, its stdio appended to the serve log, and the parent reports only
// after the socket answers. The argv builder and the spawn flags are pinned here; the
// live daemon is the e2e's.
import { afterEach, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DAEMON_SERVE_LOG,
  DAEMON_SOCKET,
  detachArgv,
  spawnDetached,
  startDetachedDaemon,
  type DetachChild,
  type DetachSpawn,
} from '../daemon';
import { runServeDetach } from '../../main';
import { refreshSecrets, setSecretsEnv } from '../../assistant/secrets';
import { restoreSecretsEnv } from '../../__tests__/helpers/scripted';

const dirs: string[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    // The stand-in leads its own process group: killing the group takes its `sleep` too.
    if (child.pid !== undefined) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
    try { child.kill('SIGKILL'); } catch { /* gone */ }
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-detach-')));
  dirs.push(dir);
  return dir;
}

const lockFile = (dir: string): string => path.join(dir, `${DAEMON_SOCKET}.lock`);
const serveLog = (dir: string): string => path.join(dir, DAEMON_SERVE_LOG);

// A fake child the seams hand back: its `on('exit')` fires the listener at once, so a
// child that died before listening is an outcome the test reads without the deadline.
function fakeChild(pid: number, exit: { code: number | null; signal: NodeJS.Signals | null }): { child: DetachChild; unrefs: () => number } {
  let unrefs = 0;
  const child: DetachChild = {
    pid,
    unref: () => { unrefs++; },
    on: (event: 'exit' | 'error', listener: (...args: any[]) => void) => {
      if (event === 'exit') listener(exit.code, exit.signal);
      return child;
    },
  };
  return { child, unrefs: () => unrefs };
}

// A child that never fires `exit` or `error`: its daemon leaks no ending, so only the
// deadline can stop the wait.
function liveChild(pid: number): { child: DetachChild; unrefs: () => number } {
  let unrefs = 0;
  const child: DetachChild = {
    pid,
    unref: () => { unrefs++; },
    on: () => child,
  };
  return { child, unrefs: () => unrefs };
}

test('detach re-executes the same program and the argv carries serve for both run modes', () => {
  // Compiled: the binary re-runs itself; its modules live in the virtual bunfs.
  expect(detachArgv({ execPath: '/opt/kit/flow-assist', dirname: '/$bunfs/root/src/server' }))
    .toEqual(['/opt/kit/flow-assist', 'serve']);
  // From source: the runtime runs the entry script.
  expect(detachArgv({ execPath: '/usr/local/bin/bun', dirname: '/src/flow-assist/src/server' }))
    .toEqual(['/usr/local/bin/bun', '/src/flow-assist/src/cli.ts', 'serve']);
});

test('a live daemon lock whose socket answers is running — nothing is spawned', async () => {
  const dir = tempDir();
  fs.writeFileSync(lockFile(dir), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'detach-test', at: new Date().toISOString() }));
  let spawned = 0;
  let asked = 0;
  const outcome = await startDetachedDaemon(dir, {
    // The lock's pid names this program, as the stop's guard reads it; the socket answers.
    procName: () => 'bun /x/src/cli.ts serve',
    spawnChild: () => { spawned++; throw new Error('a second daemon must not be spawned'); },
    answers: async () => { asked++; return true; },
  });

  expect(outcome).toEqual({ kind: 'running', pid: process.pid, socket: path.join(dir, DAEMON_SOCKET) });
  expect(spawned).toBe(0);
  // The socket is confirmed, never assumed from the lock.
  expect(asked).toBe(1);
});

test('a lock held by a live pid that is not this program is not running — the spawn refuses it by name', async () => {
  // The state dir is the child's own: its `XDG_CONFIG_HOME` names the home it reads.
  const stateHome = tempDir();
  const dir = path.join(stateHome, 'flow-assist');
  fs.mkdirSync(dir, { recursive: true });
  // A live holder the name guard does not read as a daemon: a recycled pid.
  const stand = spawn('/bin/sh', ['-c', 'sleep 30'], { stdio: 'ignore', detached: true });
  children.push(stand);
  fs.writeFileSync(lockFile(dir), JSON.stringify({ pid: stand.pid!, host: os.hostname(), token: 'detach-test', at: new Date().toISOString() }));
  // A model is configured, so the child's refusal — not a missing model — is what the
  // log says: one provider record, marked, its token in the child's env below.
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://127.0.0.1:1', tokenEnv: 'LLM_TOKEN', models: { m: { role: 'default' } } } } } }));
  const env = { ...process.env, NODE_ENV: 'production', XDG_CONFIG_HOME: stateHome, LLM_TOKEN: 'sk-detach-not-this-program-1234' };

  // The real raise: the classification falls through to the spawn, and `serve`'s own lock
  // refusal — naming the holder — is what the log says.
  const outcome = await startDetachedDaemon(dir, { env, deadlineMs: 15_000 });

  expect(outcome.kind).toBe('failed');
  if (outcome.kind !== 'failed') return;
  expect(outcome.log).toBe(serveLog(dir));
  const said = fs.readFileSync(serveLog(dir), 'utf8');
  expect(said).toContain(`held by another daemon (pid ${stand.pid}`);
  expect(said).toContain('nothing started');
}, 30_000);

test('a live daemon lock whose socket does not answer yet is not running — the wait decides', async () => {
  const dir = tempDir();
  fs.writeFileSync(lockFile(dir), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'detach-test', at: new Date().toISOString() }));
  let spawned = 0;
  let asked = 0;
  const { child } = liveChild(4242);
  const outcome = await startDetachedDaemon(dir, {
    deadlineMs: 1_000,
    procName: () => 'bun /x/src/cli.ts serve',
    // A daemon still starting: its lock is taken before the socket is bound.
    answers: async () => { asked++; return asked > 1; },
    spawnChild: () => { spawned++; return child; },
  });

  expect(spawned).toBe(1);
  expect(asked).toBeGreaterThan(1);
  // The name is not enough for "running": the socket that answered is what says it.
  expect(outcome).toEqual({ kind: 'started', pid: process.pid, socket: path.join(dir, DAEMON_SOCKET) });
});

test('a starting daemon that never answers before the deadline is a failed raise, never a bare "already running"', async () => {
  const dir = tempDir();
  fs.writeFileSync(lockFile(dir), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'detach-test', at: new Date().toISOString() }));
  let spawned = 0;
  const { child } = liveChild(4242);
  const outcome = await startDetachedDaemon(dir, {
    deadlineMs: 100,
    procName: () => 'bun /x/src/cli.ts serve',
    answers: async () => false,
    spawnChild: () => { spawned++; return child; },
  });

  expect(spawned).toBe(1);
  expect(outcome.kind).toBe('failed');
  if (outcome.kind !== 'failed') return;
  expect(outcome.error).toContain('within 100 ms');
  expect(outcome.log).toBe(serveLog(dir));
});

test('a child that exits at once reports failed with the log path', async () => {
  const dir = tempDir();
  const secret = 'sk-detach-log-secret-1234';
  // The log can carry anything the child said — a secret included; the outcome names the
  // file and never quotes it.
  fs.writeFileSync(serveLog(dir), `${secret}\n`);
  const { child, unrefs } = fakeChild(4242, { code: 1, signal: null });
  const outcome = await startDetachedDaemon(dir, {
    deadlineMs: 200,
    answers: async () => false,
    spawnChild: () => child,
  });

  expect(outcome.kind).toBe('failed');
  if (outcome.kind !== 'failed') return;
  expect(outcome.error).toContain('exit 1');
  // The error names the file; it never quotes the log's contents (which can hold a secret).
  expect(outcome.error).not.toContain(secret);
  expect(outcome.log).toBe(serveLog(dir));
  expect(unrefs()).toBe(1);
});

test('a child that stays alive but never answers fails at the deadline — the socket is not assumed', async () => {
  const dir = tempDir();
  const { child, unrefs } = liveChild(4242);
  let asked = 0;
  const outcome = await startDetachedDaemon(dir, {
    deadlineMs: 100,
    answers: async () => { asked++; return false; },
    spawnChild: () => child,
  });

  expect(outcome.kind).toBe('failed');
  if (outcome.kind !== 'failed') return;
  expect(outcome.log).toBe(serveLog(dir));
  expect(outcome.error).toContain(DAEMON_SOCKET);
  expect(outcome.error).toContain('within 100 ms');
  expect(asked).toBeGreaterThan(0);
  expect(unrefs()).toBe(1);
});

test('a deadline failure redacts its words and never quotes the log', async () => {
  const secret = 'sk-detach-deadline-secret-1234';
  setSecretsEnv(() => ({ DETACH_TEST_TOKEN: secret }));
  refreshSecrets(undefined);
  const before = process.exitCode;
  try {
    // The socket path carries the secret, so the deadline error is the path it redacts.
    const dir = path.join(tempDir(), secret);
    const { child } = liveChild(4242);
    const outcome = await startDetachedDaemon(dir, {
      deadlineMs: 50,
      answers: async () => false,
      spawnChild: (argv, logPath) => spawnDetached(argv, logPath, { spawn: () => child }),
    });

    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') return;
    expect(outcome.error).not.toContain(secret);
    expect(outcome.error).toContain('‹secret DETACH_TEST_TOKEN›');
    expect(outcome.log).toBe(serveLog(dir));
    expect(process.exitCode).toBe(before);
  } finally {
    restoreSecretsEnv();
    refreshSecrets(undefined);
    process.exitCode = before ?? 0;
  }
});

test('a fresh state dir is made, so the serve log exists before the daemon answers', async () => {
  const stateDir = path.join(tempDir(), 'state', 'flow-assist');
  const { child } = liveChild(4242);
  expect(fs.existsSync(stateDir)).toBe(false);

  const outcome = await startDetachedDaemon(stateDir, {
    deadlineMs: 100,
    answers: async () => false,
    spawnChild: (argv, logPath) => spawnDetached(argv, logPath, { spawn: () => child }),
  });

  expect(outcome.kind).toBe('failed');
  expect(fs.existsSync(serveLog(stateDir))).toBe(true);
  expect(fs.statSync(stateDir).mode & 0o777).toBe(0o700);
});

test('the spawn is detached and unreffed — the flags are pinned, not assumed', async () => {
  const dir = tempDir();
  const log = serveLog(dir);
  // Created 0644 so a 0600 result proves the spawn's chmod, not the fixture.
  fs.writeFileSync(log, 'earlier run\n', { mode: 0o644 });
  let seen: Parameters<DetachSpawn>[2] | null = null;
  const { child, unrefs } = fakeChild(4242, { code: 0, signal: null });
  const spawn: DetachSpawn = (command, args, options) => {
    seen = options;
    fs.writeSync(options.stdio[2] as number, `child ${command} ${args.join(' ')}\n`);
    return child;
  };

  const outcome = await startDetachedDaemon(dir, {
    answers: async () => true,
    spawnChild: (argv, logPath) => spawnDetached(argv, logPath, { spawn }),
  });

  expect(outcome).toEqual({ kind: 'started', pid: 4242, socket: path.join(dir, DAEMON_SOCKET) });
  expect(seen!.detached).toBe(true);
  expect(seen!.stdio).toEqual(['ignore', 'ignore', expect.any(Number)]);
  const text = fs.readFileSync(log, 'utf8');
  // The file is appended to, never truncated by the parent.
  expect(text.startsWith('earlier run\n')).toBe(true);
  expect(text).toContain(process.execPath);
  expect(text.trimEnd().endsWith('serve')).toBe(true);
  expect(fs.statSync(log).mode & 0o777).toBe(0o600);
  expect(unrefs()).toBe(1);
});

// The dispatch's own lines and exit codes, through the io seam the serve --stop family
// already uses: a goal state on stdout with no failure, a failure on stderr with exit 1.
type Sink = { out: string[]; err: string[]; io: { out: (line: string) => void; err: (line: string) => void } };

function sink(): Sink {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (line) => out.push(line), err: (line) => err.push(line) } };
}

test('serve --detach says its outcome on the right stream and exit code', async () => {
  const before = process.exitCode;
  try {
    const started = sink();
    await runServeDetach('/none', started.io, async () => ({ kind: 'started', pid: 42, socket: '/state/flow-assist.sock' }));
    expect(started.out).toEqual(['flow-assist serve: listening on /state/flow-assist.sock (pid 42)']);
    expect(started.err).toEqual([]);
    expect(process.exitCode).toBe(before);

    const running = sink();
    await runServeDetach('/none', running.io, async () => ({ kind: 'running', pid: 42, socket: '/state/flow-assist.sock' }));
    expect(running.out).toEqual(['a daemon is already running (pid 42)']);
    expect(running.err).toEqual([]);
    expect(process.exitCode).toBe(before);

    const failed = sink();
    // The outcome's own words are never printed: the log it names can carry a secret.
    await runServeDetach('/none', failed.io, async () => ({ kind: 'failed', error: 'sk-detach-dispatch-secret', log: '/state/flow-assist.serve.log' }));
    expect(failed.out).toEqual([]);
    expect(failed.err).toEqual(['the daemon did not come up — see /state/flow-assist.serve.log']);
    expect(process.exitCode).toBe(1);

    // A state dir whose path carries a secret: both lines are redacted like the stop's.
    const secret = 'sk-detach-dispatch-token-77bd';
    setSecretsEnv(() => ({ DETACH_DISPATCH_TOKEN: secret }));
    refreshSecrets(undefined);
    try {
      const leaked = sink();
      await runServeDetach(`/state/${secret}`, leaked.io, async () => ({ kind: 'failed', error: secret, log: `/state/${secret}/flow-assist.serve.log` }));
      expect(leaked.out).toEqual([]);
      expect(leaked.err).toEqual(['the daemon did not come up — see /state/‹secret DETACH_DISPATCH_TOKEN›/flow-assist.serve.log']);

      const announced = sink();
      await runServeDetach(`/state/${secret}`, announced.io, async () => ({ kind: 'started', pid: 42, socket: `/state/${secret}/flow-assist.sock` }));
      expect(announced.out).toEqual(['flow-assist serve: listening on /state/‹secret DETACH_DISPATCH_TOKEN›/flow-assist.sock (pid 42)']);
      expect(announced.err).toEqual([]);
    } finally {
      restoreSecretsEnv();
      refreshSecrets(undefined);
    }
  } finally {
    process.exitCode = before ?? 0;
  }
});
