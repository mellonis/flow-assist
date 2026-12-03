// `flow-assist serve --stop` across a process boundary: a real `bun src/cli.ts serve`
// child under a temp state dir of its own (`XDG_CONFIG_HOME`), stopped by `stopDaemon` —
// the lock's pid, the name guard and the bounded wait against a real daemon. The lock and
// the socket live under the temp dir, never the person's.
import { afterEach, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DAEMON_SOCKET, stopDaemon } from '../server/daemon';

const ROOT = process.cwd();
const dirs: string[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function waitFor(ok: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!ok() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  return ok();
}

test('serve --stop kills a real detached daemon and a second stop says there is none', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-serve-stop-')));
  dirs.push(dir);
  const stateHome = path.join(dir, 'state');
  const stateDir = path.join(stateHome, 'flow-assist');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'root'), { recursive: true });
  // The daemon's own files are the temp dir's: nothing of this test reaches the person's
  // state or workspace.
  fs.writeFileSync(path.join(stateDir, 'config.json'), JSON.stringify({
    ai: { baseUrl: 'http://127.0.0.1:1', model: 'scripted', toolLoading: 'all' },
    sessions: { dir: path.join(dir, 'sessions') },
    shell: { roots: [path.join(dir, 'root')] },
    memory: { file: path.join(dir, 'memory.json') },
    workspace: { dir: path.join(dir, 'workspace') },
  }));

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
