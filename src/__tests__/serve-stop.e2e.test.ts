// `flow-assist serve --stop`, `serve --detach` and `flow-assist` alone across a process boundary: a
// real `bun src/cli.ts serve` under a temp state dir (`XDG_CONFIG_HOME`) — raised detached
// by `startDetachedDaemon`, then stopped by `stopDaemon`: the lock's pid, the socket's
// answer, the name guard and the bounded wait against a real daemon. The lock, the socket
// and the serve log live under the temp dir, never the person's.
import { afterEach, expect, test } from 'bun:test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DAEMON_SERVE_LOG, DAEMON_SOCKET, startDetachedDaemon, stopDaemon } from '../server/daemon';
import { daemonAnswers } from '../server/client';
import { readLock, defaultPidAlive } from '../assistant/sessions';

const ROOT = process.cwd();
const dirs: string[] = [];
const stateDirs: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  // A detached daemon the test did not reach its own stop for is stopped here; the
  // parent's `stopDaemon` keeps the run from leaving a process behind.
  for (const stateDir of stateDirs.splice(0)) await stopDaemon(stateDir);
  for (const child of children.splice(0)) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function waitFor(ok: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!ok() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  return ok();
}

// The daemon's own files are the temp dir's: nothing of this test reaches the person's
// state or workspace.
function makeState(dir: string): { stateHome: string; stateDir: string } {
  const stateHome = path.join(dir, 'state');
  const stateDir = path.join(stateHome, 'flow-assist');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'root'), { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'config.json'), JSON.stringify({
    ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://127.0.0.1:1', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all' },
    sessions: { dir: path.join(dir, 'sessions') },
    shell: { roots: [path.join(dir, 'root')] },
    memory: { file: path.join(dir, 'memory.json') },
    workspace: { dir: path.join(dir, 'workspace') },
  }));
  return { stateHome, stateDir };
}

test('serve --stop kills a real detached daemon and a second stop says there is none', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-serve-stop-')));
  dirs.push(dir);
  const { stateHome, stateDir } = makeState(dir);

  let err = '';
  const proc = spawn('bun', ['src/cli.ts', 'serve'], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production', XDG_CONFIG_HOME: stateHome, LLM_TOKEN: 'sk-serve-stop-secret-1234' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  children.push(proc);
  const pid = proc.pid;
  if (pid === undefined) throw new Error('the daemon got no pid');
  proc.stderr!.setEncoding('utf8');
  proc.stderr!.on('data', (d: string) => { err += d; });

  // Its own word that it is up — its listening line — before the stop is sent.
  const state = await Promise.race([
    waitFor(() => err.includes('listening'), 20_000).then((up) => (up ? 'up' as const : 'timeout' as const)),
    new Promise<'exit'>((resolve) => proc.once('exit', () => resolve('exit'))),
  ]);
  if (state !== 'up') {
    const why = state === 'exit' ? 'ended before it listened' : 'never said it listened';
    throw new Error(`the daemon ${why}: ${err.trim() || '(nothing on stderr)'}`);
  }

  const lock = path.join(stateDir, `${DAEMON_SOCKET}.lock`);
  expect((JSON.parse(fs.readFileSync(lock, 'utf8')) as { pid: number }).pid).toBe(pid);

  expect(await stopDaemon(stateDir)).toEqual({ kind: 'stopped', pid });

  expect(await waitFor(() => proc.exitCode !== null || proc.signalCode !== null, 10_000)).toBe(true);
  expect(fs.existsSync(lock)).toBe(false);
  expect(fs.existsSync(path.join(stateDir, DAEMON_SOCKET))).toBe(false);
  expect(await stopDaemon(stateDir)).toEqual({ kind: 'none' });
}, 40_000);

test('serve --detach raises a real daemon that then stops through --stop', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-serve-detach-')));
  dirs.push(dir);
  const { stateHome, stateDir } = makeState(dir);
  stateDirs.push(stateDir);
  const log = path.join(stateDir, DAEMON_SERVE_LOG);
  const logBefore = fs.existsSync(log) ? fs.statSync(log).size : 0;

  const outcome = await startDetachedDaemon(stateDir, {
    deadlineMs: 20_000,
    env: { ...process.env, NODE_ENV: 'production', XDG_CONFIG_HOME: stateHome, LLM_TOKEN: 'sk-serve-detach-secret-1234' },
  });
  if (outcome.kind !== 'started') {
    const why = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim() : '(no serve log)';
    throw new Error(`the daemon did not start: ${JSON.stringify(outcome)} — ${why}`);
  }
  const pid = outcome.pid;

  // The parent reports a listening daemon only once the socket answers, and the lock names
  // the holder it reported.
  expect(outcome.socket).toBe(path.join(stateDir, DAEMON_SOCKET));
  expect(await daemonAnswers(outcome.socket)).toBe(true);
  expect(readLock(path.join(stateDir, `${DAEMON_SOCKET}.lock`))?.pid).toBe(pid);
  // The child's own words went into the serve log, appended behind whatever was there.
  // The socket answers the instant the listener is up, a tick before the child writes its
  // own line, so the log is waited for rather than read at that same instant.
  expect(await waitFor(() => fs.existsSync(log) && fs.statSync(log).size > logBefore, 5_000)).toBe(true);
  expect(await waitFor(() => fs.readFileSync(log, 'utf8').includes('listening'), 5_000)).toBe(true);

  expect(await stopDaemon(stateDir)).toEqual({ kind: 'stopped', pid });

  // The child is gone, not merely unlocked: the pid the parent reported no longer exists.
  expect(await waitFor(() => !defaultPidAlive(pid), 10_000)).toBe(true);
  expect(fs.existsSync(path.join(stateDir, `${DAEMON_SOCKET}.lock`))).toBe(false);
  expect(fs.existsSync(path.join(stateDir, DAEMON_SOCKET))).toBe(false);
  expect(await stopDaemon(stateDir)).toEqual({ kind: 'none' });
}, 60_000);

// The raise-and-attach `flow-assist` alone runs: the real detach-raise under the temp
// state dir, then the interactive entry, which returns at once here — the screen
// quitting. The daemon must answer after the screen is gone; the CLI's own bare
// `flow-assist` against it then attaches (its screenless refusal is the sentence) and
// never the one-shot prompt, and the daemon outlives that too. `stopDaemon` tears the
// real process down.
test('flow-assist alone leaves a daemon up behind a TUI that then quits', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-serve-daemon-')));
  dirs.push(dir);
  const { stateHome, stateDir } = makeState(dir);
  stateDirs.push(stateDir);
  const socket = path.join(stateDir, DAEMON_SOCKET);
  const env = { ...process.env, NODE_ENV: 'production', XDG_CONFIG_HOME: stateHome, LLM_TOKEN: 'sk-serve-daemon-secret-1234' };
  const { runDaemonTui } = await import('../main');

  let quit = false;
  const out: string[] = [];
  const err: string[] = [];
  await runDaemonTui(
    stateDir,
    { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
    async () => { quit = true; },
    (d) => startDetachedDaemon(d, { deadlineMs: 20_000, env }),
  );

  // The screen ran, on a daemon that answered the socket, and the CLI said nothing of its
  // own on the way in.
  expect(quit).toBe(true);
  expect(out).toEqual([]);
  expect(err).toEqual([]);
  expect(await daemonAnswers(socket)).toBe(true);
  const holder = readLock(path.join(stateDir, `${DAEMON_SOCKET}.lock`));
  expect(holder?.pid).toBeGreaterThan(0);

  // The real CLI with the daemon already up: bare `flow-assist` attaches and refuses the
  // start for want of a terminal — a prompt path would never say this — and the daemon the
  // screen left behind is still the same one.
  const cli = spawnSync('bun', ['src/cli.ts'], { cwd: ROOT, env, encoding: 'utf8', timeout: 30_000 });
  expect(cli.status).toBe(1);
  expect(cli.stderr).toContain('the interactive screen needs a terminal');
  expect(await daemonAnswers(socket)).toBe(true);
  expect(readLock(path.join(stateDir, `${DAEMON_SOCKET}.lock`))?.pid).toBe(holder!.pid);

  expect(await stopDaemon(stateDir)).toEqual({ kind: 'stopped', pid: holder!.pid });
  expect(await waitFor(() => !defaultPidAlive(holder!.pid), 10_000)).toBe(true);
  expect(fs.existsSync(path.join(stateDir, `${DAEMON_SOCKET}.lock`))).toBe(false);
}, 90_000);
