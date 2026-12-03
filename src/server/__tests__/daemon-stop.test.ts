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
import { DAEMON_SOCKET, stopDaemon } from '../daemon';
import { parseServeArgs } from '../../main';

const dirs: string[] = [];
const children: ChildProcess[] = [];
const realKill = process.kill;
let signals: Array<{ pid: number; sig?: string | number }> = [];

beforeEach(() => {
  signals = [];
  process.kill = ((pid: number, sig?: string | number) => {
    signals.push({ pid, sig });
    return realKill(pid, sig);
  }) as typeof process.kill;
});

afterEach(() => {
  process.kill = realKill;
  for (const child of children.splice(0)) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// Every signal the stop sent, minus the `kill(pid, 0)` liveness probes.
const sentSignals = () => signals.filter((s) => s.sig !== 0 && s.sig !== undefined);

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
// races the trap it means to exercise), and then waits.
function standIn(script: string): ChildProcess {
  const child = spawn('/bin/sh', ['-c', script], { stdio: 'ignore' });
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

  const outcome = await stopDaemon(dir, { procName: () => 'flow-assist', waitMs: 1_000 });

  expect(outcome).toEqual({ kind: 'stopped', pid: child.pid! });
  expect(fs.existsSync(lockFile(dir))).toBe(false);
});

test('no lock, a dead pid, or a pid that is not flow-assist reads as none and never signals', async () => {
  // No lock at all.
  expect(await stopDaemon(tempDir(), { procName: () => 'flow-assist', waitMs: 50 })).toEqual({ kind: 'none' });

  // A pid that is gone.
  const deadDir = tempDir();
  const dead = spawnSync('true');
  holdLock(deadDir, dead.pid!);
  expect(await stopDaemon(deadDir, { procName: () => 'flow-assist', waitMs: 50 })).toEqual({ kind: 'none' });

  // A live pid the lock names, which is not this program: a reused pid is never signalled.
  const liveDir = tempDir();
  const child = standIn('sleep 30');
  holdLock(liveDir, child.pid!);
  expect(await stopDaemon(liveDir, { procName: () => 'sleep', waitMs: 50 })).toEqual({ kind: 'none' });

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
  expect(await stopDaemon(dir, { procName: () => 'flow-assist', waitMs: 50 })).toEqual({ kind: 'none' });
  expect(sentSignals()).toEqual([]);
});

test('a daemon that ignores the signal times out honestly', async () => {
  const dir = tempDir();
  const armed = path.join(dir, 'armed');
  const child = standIn(`trap '' TERM; : > ${quoted(armed)}; sleep 30 & wait`);
  await waitFor(() => fs.existsSync(armed));
  holdLock(dir, child.pid!);

  const outcome = await stopDaemon(dir, { procName: () => 'flow-assist', waitMs: 200 });

  expect(outcome).toEqual({ kind: 'timeout', pid: child.pid! });
  expect(sentSignals().filter((s) => s.pid === child.pid && s.sig === 'SIGTERM')).toHaveLength(1);
  expect(child.exitCode).toBeNull();
});

test('serve --stop parses; -d/--detach parse; any bare word or unknown flag after serve is a usage refusal', () => {
  expect(parseServeArgs([])).toBe('serve');
  expect(parseServeArgs(['--stop'])).toBe('stop');
  expect(parseServeArgs(['-d'])).toBe('detach');
  expect(parseServeArgs(['--detach'])).toBe('detach');
  expect(parseServeArgs(['stop'])).toBe('usage');
  expect(parseServeArgs(['--detatch'])).toBe('usage');
  expect(parseServeArgs(['foo'])).toBe('usage');
  expect(parseServeArgs(['--stop', '--detach'])).toBe('usage');
});
