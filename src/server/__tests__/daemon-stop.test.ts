// `flow-assist serve --stop`'s thin stop (`stopDaemon`): the lock's pid is the only
// identity, a name guard stands before the signal, and the wait for the lock's release is
// bounded. The live pids here are this harness's own children — one releases its lock on
// SIGTERM as the daemon's ordered shutdown does, one ignores the signal, one is not this
// program at all.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DAEMON_SOCKET, processName, stopDaemon } from '../daemon';
import { main, parseServeArgs, runServeStop } from '../../main';
import { refreshSecrets, setSecretsEnv } from '../../assistant/secrets';

const dirs: string[] = [];
const children: ChildProcess[] = [];
const realKill = process.kill;
let signals: Array<{ pid: number; sig?: string | number }> = [];

beforeEach(() => {
  signals = [];
  process.kill = ((pid: number, sig?: string | number) => {
    // A bare `kill(pid)` sends SIGTERM: record what the process receives, so a second
    // signal cannot hide behind a default argument.
    signals.push({ pid, sig: sig ?? 'SIGTERM' });
    return realKill(pid, sig);
  }) as typeof process.kill;
});

afterEach(() => {
  process.kill = realKill;
  for (const child of children.splice(0)) {
    // Each stand-in leads its own process group: killing the group takes the background
    // `sleep` with the shell, so a run leaves no stray process behind.
    if (child.pid !== undefined) { try { realKill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
    try { child.kill('SIGKILL'); } catch { /* gone */ }
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// Every signal the stop sent, minus the `kill(pid, 0)` liveness probes.
const sentSignals = () => signals.filter((s) => s.sig !== 0);

function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-stop-')));
  dirs.push(dir);
  return dir;
}

const lockFile = (dir: string): string => path.join(dir, `${DAEMON_SOCKET}.lock`);

function holdLock(dir: string, pid: number): void {
  fs.writeFileSync(lockFile(dir), JSON.stringify({ pid, host: os.hostname(), token: 'stop-test', at: new Date().toISOString() }), { mode: 0o600 });
}

const quoted = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

// A stand-in for the daemon: it installs its trap, marks itself ready (so a signal never
// races the trap it means to exercise), and then waits. It leads its own process group so
// its background child is cleaned up with it.
function standIn(script: string): ChildProcess {
  const child = spawn('/bin/sh', ['-c', script], { stdio: 'ignore', detached: true });
  children.push(child);
  return child;
}

async function waitFor(ok: () => boolean, ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!ok() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  if (!ok()) throw new Error('the stand-in never became ready');
}

test('a lock holding a live process we may stop is stopped and the lock clears', async () => {
  const dir = tempDir();
  const armed = path.join(dir, 'armed');
  // The stand-in releases its lock on SIGTERM and exits, as the daemon's shutdown does.
  const child = standIn(`trap "rm -f ${quoted(lockFile(dir))}; exit 0" TERM; : > ${quoted(armed)}; sleep 30 & wait`);
  await waitFor(() => fs.existsSync(armed));
  holdLock(dir, child.pid!);

  const outcome = await stopDaemon(dir, { procName: () => '/opt/flow-assist/flow-assist serve', waitMs: 1_000 });

  expect(outcome).toEqual({ kind: 'stopped', pid: child.pid! });
  expect(fs.existsSync(lockFile(dir))).toBe(false);
});

test('no lock, a dead pid, or a pid that is not flow-assist reads as none and never signals', async () => {
  // No lock at all.
  expect(await stopDaemon(tempDir(), { procName: () => '/opt/flow-assist/flow-assist serve', waitMs: 50 })).toEqual({ kind: 'none' });

  // A pid that is gone.
  const deadDir = tempDir();
  const dead = spawnSync('true');
  holdLock(deadDir, dead.pid!);
  expect(await stopDaemon(deadDir, { procName: () => '/opt/flow-assist/flow-assist serve', waitMs: 50 })).toEqual({ kind: 'none' });

  // A live pid the lock names, which is not this program: a reused pid is never signalled.
  const liveDir = tempDir();
  const child = standIn('sleep 30');
  holdLock(liveDir, child.pid!);
  expect(await stopDaemon(liveDir, { procName: () => 'sleep 30', waitMs: 50 })).toEqual({ kind: 'none' });

  // A name the guard cannot read is no name at all.
  const unreadableDir = tempDir();
  holdLock(unreadableDir, child.pid!);
  expect(await stopDaemon(unreadableDir, { procName: () => null, waitMs: 50 })).toEqual({ kind: 'none' });

  expect(child.exitCode).toBeNull();
  expect(sentSignals()).toEqual([]);
});

test('a malformed lock file reads as none', async () => {
  const dir = tempDir();
  fs.writeFileSync(lockFile(dir), '{"pid": 12');
  expect(await stopDaemon(dir, { procName: () => '/opt/flow-assist/flow-assist serve', waitMs: 50 })).toEqual({ kind: 'none' });
  expect(sentSignals()).toEqual([]);
});

test('a daemon that ignores the signal times out honestly', async () => {
  const dir = tempDir();
  const armed = path.join(dir, 'armed');
  const child = standIn(`trap '' TERM; : > ${quoted(armed)}; sleep 30 & wait`);
  await waitFor(() => fs.existsSync(armed));
  const pid = child.pid!;
  holdLock(dir, pid);

  const outcome = await stopDaemon(dir, { procName: () => '/opt/flow-assist/flow-assist serve', waitMs: 200 });

  expect(outcome).toEqual({ kind: 'timeout', pid });
  expect(sentSignals().filter((s) => s.pid === pid)).toEqual([{ pid, sig: 'SIGTERM' }]);
  expect(child.exitCode).toBeNull();
});

// The guard reads the args line `ps` reports, in the shapes this host's daemons really
// carry. The compiled shape is the observed one on macOS, whose `comm=` is cut to 16
// characters and would name `/Users/gilmullin` instead of the binary.
test('the name guard reads the args line: the full exec path, or a runtime and the entry script', async () => {
  const dir = tempDir();
  const armed = path.join(dir, 'armed');
  const child = standIn(`trap '' TERM; : > ${quoted(armed)}; sleep 30 & wait`);
  await waitFor(() => fs.existsSync(armed));
  holdLock(dir, child.pid!);

  // An argument that merely spells the entry script, or a path named flow-assist, is not
  // the daemon: a recycled pid running one of these is never signalled.
  for (const fixture of ['vim src/cli.ts serve', 'tail -f /x/src/cli.ts serve', 'git diff src/cli.ts', 'tool --prefix=/x/flow-assist serve']) {
    expect(await stopDaemon(dir, { procName: () => fixture, waitMs: 100 })).toEqual({ kind: 'none' });
  }
  // The binary's own path without `serve` is an interactive run on a stale lock, never a
  // daemon: a stop must not signal the person's TUI or `config get`.
  expect(await stopDaemon(dir, { procName: () => '/x/flow-assist', waitMs: 100 })).toEqual({ kind: 'none' });
  expect(child.exitCode).toBeNull();
  expect(sentSignals()).toEqual([]);

  // A daemon by its first word: the signal is sent, and this stand-in ignores it. A source
  // run names its runtime first and may carry runtime flags before the entry script.
  for (const fixture of [
    '/Users/gilmullin.ruslan4/flow-assist/flow-assist serve',
    './flow-assist serve',
    '/x/flow-assist serve',
    'bun /x/src/cli.ts serve',
    'bun run /x/src/cli.ts serve',
    'bun --watch /x/src/cli.ts serve',
  ]) {
    expect(await stopDaemon(dir, { procName: () => fixture, waitMs: 100 })).toEqual({ kind: 'timeout', pid: child.pid! });
  }
  expect(sentSignals().filter((s) => s.pid === child.pid)).toHaveLength(6);
});

// The read itself: `args=` names the pid's whole command line, `comm=` is cut to
// MAXCOMLEN on macOS. A stand-in at a long path proves which column the rule saw.
test('the name read takes the args column of a long path, never a truncated comm', async () => {
  const dir = tempDir();
  const binary = path.join(dir, 'a-long-flow-assist-stand-in');
  fs.symlinkSync('/bin/sh', binary);
  // `& wait` keeps the shell as the process: a lone `sleep` would exec and take its name.
  const child = spawn(binary, ['-c', 'sleep 30 & wait'], { stdio: 'ignore', detached: true });
  children.push(child);
  await waitFor(() => processName(child.pid!) !== null);

  const name = processName(child.pid!);

  expect(name?.split(/\s+/)[0]).toBe(binary);
});

test('the name read asks ps for args= only, never comm=', () => {
  const asked: string[][] = [];
  const name = processName(process.pid, (_command, args) => {
    asked.push(args);
    return { status: 0, stdout: '/x/flow-assist serve\n' };
  });

  expect(asked).toEqual([['-p', String(process.pid), '-o', 'args=']]);
  expect(asked[0]).not.toContain('comm=');
  expect(name).toBe('/x/flow-assist serve');
});

test('a source run is named by its entry script and the serve word', async () => {
  const dir = tempDir();
  const armed = path.join(dir, 'armed');
  const child = standIn(`trap "rm -f ${quoted(lockFile(dir))}; exit 0" TERM; : > ${quoted(armed)}; sleep 30 & wait`);
  await waitFor(() => fs.existsSync(armed));
  holdLock(dir, child.pid!);

  expect(await stopDaemon(dir, { procName: () => 'bun /x/src/cli.ts serve', waitMs: 1_000 })).toEqual({ kind: 'stopped', pid: child.pid! });
});

test('a lock that names this very process reads as none', async () => {
  const dir = tempDir();
  holdLock(dir, process.pid);
  // The guard is never asked: reading the name could only end in signalling ourselves.
  const outcome = await stopDaemon(dir, { procName: () => { throw new Error('the name is not read'); } });
  expect(outcome).toEqual({ kind: 'none' });
  expect(sentSignals()).toEqual([]);
});

test('serve --stop parses; -d/--detach parse; any bare word or unknown flag after serve is a usage refusal', () => {
  expect(parseServeArgs([])).toBe('serve');
  expect(parseServeArgs(['--stop'])).toBe('stop');
  expect(parseServeArgs(['-d'])).toBe('detach');
  expect(parseServeArgs(['--detach'])).toBe('detach');
  expect(parseServeArgs(['--reload'])).toBe('reload');
  expect(parseServeArgs(['stop'])).toBe('usage');
  expect(parseServeArgs(['--detatch'])).toBe('usage');
  expect(parseServeArgs(['foo'])).toBe('usage');
  expect(parseServeArgs(['--stop', '--detach'])).toBe('usage');
});

// The dispatch's own lines and exit codes, through the io seam the config subcommands
// already use: a goal state on stdout with no failure, a failure on stderr with exit 1.
type Sink = { out: string[]; err: string[]; io: { out: (line: string) => void; err: (line: string) => void } };

function sink(): Sink {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (line) => out.push(line), err: (line) => err.push(line) } };
}

test('serve --stop says its outcome on the right stream and exit code', async () => {
  const before = process.exitCode;
  try {
    const stopped = sink();
    await runServeStop('/none', stopped.io, async () => ({ kind: 'stopped', pid: 42 }));
    expect(stopped.out).toEqual(['stopped (pid 42)']);
    expect(stopped.err).toEqual([]);
    expect(process.exitCode).toBe(before);

    const none = sink();
    await runServeStop('/none', none.io, async () => ({ kind: 'none' }));
    expect(none.out).toEqual(['no daemon is running']);
    expect(none.err).toEqual([]);
    expect(process.exitCode).toBe(before);

    const timeout = sink();
    await runServeStop('/none', timeout.io, async () => ({ kind: 'timeout', pid: 42 }));
    expect(timeout.out).toEqual([]);
    expect(timeout.err).toEqual(['the daemon did not stop']);
    expect(process.exitCode).toBe(1);
  } finally {
    process.exitCode = before ?? 0;
  }
});

test('a failed stop says its words on stderr, redacted', async () => {
  const secret = 'sk-stop-test-secret-1234';
  const before = process.exitCode;
  setSecretsEnv(() => ({ STOP_TEST_TOKEN: secret }));
  refreshSecrets(undefined);
  try {
    const failed = sink();
    await runServeStop('/none', failed.io, async () => ({ kind: 'failed', error: `the stop failed: ${secret}` }));
    expect(failed.out).toEqual([]);
    expect(failed.err).toEqual(['the stop failed: ‹secret STOP_TEST_TOKEN›']);
    expect(process.exitCode).toBe(1);
  } finally {
    setSecretsEnv(null);
    refreshSecrets(undefined);
    process.exitCode = before ?? 0;
  }
});

test('a bare word after serve prints the usage text on stderr and exits 2', async () => {
  const before = process.exitCode;
  try {
    const usage = sink();
    await main(['serve', 'foo'], usage.io);
    expect(usage.out).toEqual([]);
    expect(usage.err.join('\n')).toContain('Usage:');
    // The help names `serve` once, with its flags under it — never a flag as its own entry.
    expect(usage.err.join('\n')).toContain('flow-assist serve');
    expect(usage.err.join('\n')).toContain('--stop');
    expect(usage.err.join('\n')).not.toContain('flow-assist serve --stop');
    expect(process.exitCode).toBe(2);
  } finally {
    process.exitCode = before ?? 0;
  }
});
