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
import { main, parseServeArgs, runServeRestart, runServeStop } from '../../main';
import { refreshSecrets, setSecretsEnv } from '../../assistant/secrets';
import { restoreSecretsEnv } from '../../__tests__/helpers/scripted';
import { settleUntil as settleUntilShared } from '../../__tests__/helpers/settle-until.ts';

const dirs: string[] = [];
const children: ChildProcess[] = [];

// A shell this suite runs from may carry the model-run marker; the stop/refuse paths
// under test speak as the person unless a test sets the marker itself.
delete process.env.FLOW_ASSIST_MODEL_SHELL;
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
  await settleUntilShared(ok, { ms }, 'the stand-in never became ready');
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

// The program is the FILE it runs, whatever that file is called: a versioned install behind
// a symlink is re-executed under the real file's name (`detachArgv`), which no
// `flow-assist` spelling matches. The name rule alone would call such a daemon "not this
// program" and `serve --stop` would answer `none` while the daemon holds its lock.
test('a daemon running from this program\'s own file is ours under whatever file name', async () => {
  const dir = tempDir();
  const renamesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-name-'));
  dirs.push(renamesDir);
  const renamed = path.join(renamesDir, 'flow-assist-last');
  fs.symlinkSync(process.execPath, renamed);
  const armed = path.join(dir, 'armed');
  const child = standIn(`trap "rm -f ${quoted(lockFile(dir))}; exit 0" TERM; : > ${quoted(armed)}; sleep 30 & wait`);
  await waitFor(() => fs.existsSync(armed));
  holdLock(dir, child.pid!);

  expect(await stopDaemon(dir, { procName: () => `${renamed} serve`, waitMs: 1_000 })).toEqual({ kind: 'stopped', pid: child.pid! });
});

// The file rule is a whole-file identity, never a name match: a file of its own under any
// name is another program, and a path that no longer resolves proves nothing.
test('a file of its own under our names is not ours and never signals', async () => {
  const dir = tempDir();
  const lookalikeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-name-'));
  dirs.push(lookalikeDir);
  const lookalike = path.join(lookalikeDir, 'flow-assist-last');
  fs.writeFileSync(lookalike, 'not this program');
  const child = standIn('sleep 30');
  holdLock(dir, child.pid!);

  expect(await stopDaemon(dir, { procName: () => `${lookalike} serve`, waitMs: 50 })).toEqual({ kind: 'none' });
  expect(await stopDaemon(dir, { procName: () => '/other/app/flow-assist-last serve', waitMs: 50 })).toEqual({ kind: 'none' });
  expect(child.exitCode).toBeNull();
  expect(sentSignals()).toEqual([]);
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
  expect(parseServeArgs([])).toEqual({ kind: 'serve', force: false });
  expect(parseServeArgs(['--stop'])).toEqual({ kind: 'stop', force: false });
  expect(parseServeArgs(['-d'])).toEqual({ kind: 'detach', force: false });
  expect(parseServeArgs(['--detach'])).toEqual({ kind: 'detach', force: false });
  expect(parseServeArgs(['--reload'])).toEqual({ kind: 'reload', force: false });
  expect(parseServeArgs(['stop'])).toEqual({ kind: 'usage' });
  expect(parseServeArgs(['--detatch'])).toEqual({ kind: 'usage' });
  expect(parseServeArgs(['foo'])).toEqual({ kind: 'usage' });
  expect(parseServeArgs(['--stop', '--detach'])).toEqual({ kind: 'usage' });
});

// The grammar grows `--restart` and `--force`: a verb and AT MOST the flag that belongs
// to it. `--force` names the price of a kill, so it is refused beside anything that never
// kills (`--reload`, `-d`, a bare `stop`), and a third word is a usage refusal — as today.
test('serve --restart and --force parse together; --force without a killer or a third word is a usage refusal', () => {
  expect(parseServeArgs(['--restart'])).toEqual({ kind: 'restart', force: false });
  expect(parseServeArgs(['--restart', '--force'])).toEqual({ kind: 'restart', force: true });
  expect(parseServeArgs(['--stop', '--force'])).toEqual({ kind: 'stop', force: true });
  expect(parseServeArgs(['--force', '--stop'])).toEqual({ kind: 'stop', force: true });
  expect(parseServeArgs(['--force'])).toEqual({ kind: 'usage' });
  expect(parseServeArgs(['--reload', '--force'])).toEqual({ kind: 'usage' });
  expect(parseServeArgs(['--force', '--reload'])).toEqual({ kind: 'usage' });
  expect(parseServeArgs(['-d', '--force'])).toEqual({ kind: 'usage' });
  expect(parseServeArgs(['--force', '-d'])).toEqual({ kind: 'usage' });
  expect(parseServeArgs(['--restart', '--force', 'x'])).toEqual({ kind: 'usage' });
  expect(parseServeArgs(['--stop', '--restart'])).toEqual({ kind: 'usage' });
  expect(parseServeArgs(['--restart', '--stop'])).toEqual({ kind: 'usage' });
  expect(parseServeArgs(['restart'])).toEqual({ kind: 'usage' });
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
    restoreSecretsEnv();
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
    // The help names `serve` once, its grammar in the one entry — never a flag as its
    // own entry.
    expect(usage.err.join('\n')).toContain('flow-assist serve [--stop|--restart|--reload|-d] [--force]');
    expect(usage.err.join('\n')).toContain('--stop');
    expect(usage.err.join('\n')).not.toContain('flow-assist serve --stop');
    expect(process.exitCode).toBe(2);
  } finally {
    process.exitCode = before ?? 0;
  }
});

// The busy guard: while anything a kill would end runs, the daemon is NOT ended. The
// refusal is the words of what a kill would end, the exit is 1 (a script hears «not
// stopped: it is working», never silence), and nothing is signalled behind it. The offer
// names the verb the person typed, so a stop's override is a stop.
test('serve --stop refuses while work runs: the words name what a kill would end, exit 1, no signal', async () => {
  const before = process.exitCode;
  try {
    const refused = sink();
    await runServeStop('/none', refused.io, async () => { throw new Error('nothing is stopped behind a refusal'); }, {
      ask: async () => ['a turn is running in «desk»', 'a job is running — «sleep 30»'],
    });
    expect(refused.out).toEqual([]);
    expect(refused.err).toEqual(['an answer is on its way — a turn is running in «desk»; a job is running — «sleep 30»; Esc it first, or run `serve --stop --force`']);
    expect(process.exitCode).toBe(1);

    // The restart's refusal offers the restart's own override.
    const refusedAgain = sink();
    await runServeRestart('/none', refusedAgain.io, async () => { throw new Error('nothing is stopped behind a refusal'); }, {
      ask: async () => ['a turn is running in «desk»'],
    });
    expect(refusedAgain.err).toEqual(['an answer is on its way — a turn is running in «desk»; Esc it first, or run `serve --restart --force`']);
    expect(process.exitCode).toBe(1);
  } finally {
    process.exitCode = before ?? 0;
  }
});

// `--force` is the person's override: it skips the GATE (the refusal) and never the
// report. The busy ask still runs — best effort — and after the stop its words say what
// ended beside the `stopped (pid …)` line. No words, or a daemon that cannot say (none
// answering, or one from before the `busy` verb — the old-daemon grace), is the pid line
// alone.
test('force says what ended beside the stop line; a daemon that cannot say gets the pid line alone', async () => {
  const before = process.exitCode;
  try {
    let asked = 0;
    const forced = sink();
    await runServeStop('/none', forced.io, async () => ({ kind: 'stopped', pid: 42 }), { force: true, ask: async () => { asked++; return ['a turn is running in «desk»', 'a job is running — «sleep 30»']; } });
    // The gate is off — the stop went through busy work — but the ask is not.
    expect(asked).toBe(1);
    expect(forced.out).toEqual(['stopped (pid 42)', 'a turn is running in «desk»; a job is running — «sleep 30»']);
    expect(forced.err).toEqual([]);
    expect(process.exitCode).toBe(before);

    for (const say of [async () => null, async () => []]) {
      const quiet = sink();
      await runServeStop('/none', quiet.io, async () => ({ kind: 'stopped', pid: 42 }), { force: true, ask: say });
      expect(quiet.out).toEqual(['stopped (pid 42)']);
      expect(quiet.err).toEqual([]);
      expect(process.exitCode).toBe(before);

      // Without --force the same silence is a plain stop, unchanged.
      const plain = sink();
      await runServeStop('/none', plain.io, async () => ({ kind: 'none' }), { ask: say });
      expect(plain.out).toEqual(['no daemon is running']);
      expect(plain.err).toEqual([]);
      expect(process.exitCode).toBe(before);
    }

    // A kill that did not happen ended nothing: the words stay unsaid.
    const failed = sink();
    await runServeStop('/none', failed.io, async () => ({ kind: 'timeout', pid: 42 }), { force: true, ask: async () => ['a turn is running in «desk»'] });
    expect(failed.out).toEqual([]);
    expect(failed.err).toEqual(['the daemon did not stop']);
    expect(process.exitCode).toBe(1);
  } finally {
    process.exitCode = before ?? 0;
  }
});

// Review Focus 4: the model's shell hears the VOICE refusal first — before the busy ask,
// before `--force` — even when its own turn is what made the daemon busy. The offer is
// the person's to complete; the model is told to tell them.
test('both killers refuse in the model\'s shell before the busy ask — the offer is the person\'s', async () => {
  const before = process.exitCode;
  const saved = process.env.FLOW_ASSIST_MODEL_SHELL;
  process.env.FLOW_ASSIST_MODEL_SHELL = '1';
  let asked = 0;
  const ask = async () => { asked++; return ['a turn is running in «desk»']; };
  try {
    const stop = sink();
    await runServeStop('/none', stop.io, async () => { throw new Error('nothing is stopped in the model\'s shell'); }, { ask, force: true });
    expect(stop.out).toEqual([]);
    expect(stop.err).toEqual(["serve --stop: a model-run process cannot stop the person's daemon"]);
    expect(process.exitCode).toBe(1);

    const restart = sink();
    await runServeRestart('/none', restart.io, async () => { throw new Error('nothing is stopped in the model\'s shell'); }, {
      ask,
      force: true,
      raise: async () => { throw new Error('nothing is raised in the model\'s shell'); },
    });
    expect(restart.err).toEqual(["serve --restart: a model-run process cannot restart the person's daemon"]);
    expect(process.exitCode).toBe(1);

    expect(asked).toBe(0);
  } finally {
    if (saved === undefined) delete process.env.FLOW_ASSIST_MODEL_SHELL; else process.env.FLOW_ASSIST_MODEL_SHELL = saved;
    process.exitCode = before ?? 0;
  }
});

// `serve --restart` is the same two steps the person types today, as one command: the
// kill, then the raise — each step's own line. A stop that did not come to an end raises
// nothing (the old daemon still holds the name).
test('serve --restart stops and re-raises: each step its own line, and a failed stop raises nothing', async () => {
  const before = process.exitCode;
  try {
    const done = sink();
    let raised = 0;
    await runServeRestart('/none', done.io, async () => ({ kind: 'stopped', pid: 42 }), {
      ask: async () => [],
      raise: async () => { raised++; return { kind: 'started', pid: 43, socket: '/none/flow-assist.sock' }; },
    });
    expect(raised).toBe(1);
    expect(done.out).toEqual([
      'stopped (pid 42)',
      'flow-assist serve: listening on /none/flow-assist.sock (pid 43)',
    ]);
    expect(done.err).toEqual([]);

    // A forced restart reports what ended between the two steps' lines.
    const forced = sink();
    await runServeRestart('/none', forced.io, async () => ({ kind: 'stopped', pid: 42 }), {
      force: true,
      ask: async () => ['a turn is running in «desk»'],
      raise: async () => { raised++; return { kind: 'started', pid: 43, socket: '/none/flow-assist.sock' }; },
    });
    expect(forced.out).toEqual([
      'stopped (pid 42)',
      'a turn is running in «desk»',
      'flow-assist serve: listening on /none/flow-assist.sock (pid 43)',
    ]);

    const failed = sink();
    await runServeRestart('/none', failed.io, async () => ({ kind: 'timeout', pid: 42 }), {
      ask: async () => [],
      raise: async () => { raised++; return { kind: 'started', pid: 43, socket: '/none/flow-assist.sock' }; },
    });
    expect(raised).toBe(2); // the failed stop raised nothing
    expect(failed.out).toEqual([]);
    expect(failed.err).toEqual(['the daemon did not stop']);
    expect(process.exitCode).toBe(1);
  } finally {
    process.exitCode = before ?? 0;
  }
});
