// The halves bus's door (`src/server/client.ts`'s `pluginCall`, `src/server/daemon.ts`'s
// `case 'pluginCall'`): one half of a plugin asks the other — the client says the
// plugin's name, its call and the arguments, and the daemon routes them into that
// plugin's own `call` hook. Everything a test reads here crossed a real unix socket to a
// real `serve` (`helpers/brain-serve-child.ts`), so the round trip, the four honest
// refusals and the timeout are the wire's own words and shapes.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SocketBrainClient } from '../server/client';
import { HOST_API } from '../version';

const ROOT = process.cwd();

// Bun's process, spawn and unix-socket calls — the ones this file needs; their full
// type definitions are not part of the typecheck (the convention of
// `src/remote/transport-socket.ts`).
interface Proc { pid: number; exited: Promise<number>; stdout: ReadableStream<Uint8Array> | null; stderr: ReadableStream<Uint8Array> | null; kill(signal?: string): void }
declare const Bun: {
  spawn(cmd: string[], opts: { cwd: string; env: Record<string, string | undefined>; stdout: 'pipe'; stderr: 'pipe' }): Proc;
};

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

// ─── the fixtures ───────────────────────────────────────────────────────────
// Two plugins of the test's own, in their own plugins-available/plugins-enabled pair
// (the loader's real path, `src/loader/build.ts`). `quest` carries the hook — `ping`
// answers its value, `echo` hands the arguments back, `boom` throws a line carrying the
// daemon's own token (so the refusal's redaction is on the pin) and `sleep` never
// settles (the timeout's). `quiet` is the same shape without one.
interface FixtureDirs { availableDir: string; enabledDir: string }

function writeFixture(root: string, name: string, source: string): void {
  const dir = path.join(root, 'plugins-available', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name, version: '0.1.0', hostApi: HOST_API }));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '0.1.0', type: 'module', main: './index.mjs' }));
  fs.writeFileSync(path.join(dir, 'index.mjs'), source);
  fs.symlinkSync(dir, path.join(root, 'plugins-enabled', name));
}

function fixtures(): FixtureDirs {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-plugin-call-')));
  fs.mkdirSync(path.join(root, 'plugins-available'), { recursive: true });
  fs.mkdirSync(path.join(root, 'plugins-enabled'), { recursive: true });
  writeFixture(root, 'quest', `
export default function build({ make }) {
  return make('quest', {
    name: 'quest',
    description: 'the quest fixture',
    call: (api, call, args) => {
      if (call === 'ping') return 'pong';
      if (call === 'echo') return args ?? null;
      if (call === 'boom') throw new Error('the token is sk-daemon-stub-secret-1234');
      if (call === 'sleep') return new Promise(() => {});
      throw new Error('quest: no call ' + call);
    },
  });
}
`);
  writeFixture(root, 'quiet', `
export default function build({ make }) {
  return make('quiet', {
    name: 'quiet',
    description: 'the quiet fixture',
  });
}
`);
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  return { availableDir: path.join(root, 'plugins-available'), enabledDir: path.join(root, 'plugins-enabled') };
}

// ─── the daemon and its client ──────────────────────────────────────────────
interface Daemon { dir: string; socket: string; proc: Proc; err(): string }

function startDaemon(dirs: FixtureDirs): Daemon {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-plugin-call-daemon-')));
  const stateDir = path.join(dir, 'state', 'flow-assist');
  fs.mkdirSync(stateDir, { recursive: true });
  const root = path.join(dir, 'root');
  fs.mkdirSync(root, { recursive: true });
  // No turn runs in these tests: the brain is booted with a model address nothing talks
  // to, and every assertion rides the plugin-call verb itself.
  fs.writeFileSync(path.join(stateDir, 'config.json'), JSON.stringify({
    ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://127.0.0.1:9', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all' },
    sessions: { dir: path.join(dir, 'sessions') },
    shell: { roots: [root] },
    memory: { file: path.join(dir, 'memory.json') },
    workspace: { dir: path.join(dir, 'workspace') },
  }));
  // `NODE_ENV` production so the child resolves its settings through `XDG_CONFIG_HOME`
  // (under `bun test` the host's state dir is a temp of the TEST process's own).
  const proc = Bun.spawn(['bun', 'src/__tests__/helpers/brain-serve-child.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      XDG_CONFIG_HOME: path.join(dir, 'state'),
      LLM_TOKEN: 'sk-daemon-stub-secret-1234',
      BRAIN_SERVE_STATE_DIR: stateDir,
      BRAIN_SERVE_ENABLED_DIR: dirs.enabledDir,
      BRAIN_SERVE_AVAILABLE_DIR: dirs.availableDir,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  // Both pipes are drained as they come: an unread pipe fills and holds the daemon's
  // writes, and a pin that waits on the daemon reads why it is not there from stderr.
  let err = '';
  const reader = proc.stderr?.getReader();
  void (async () => {
    if (!reader) return;
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      err += decoder.decode(value, { stream: true });
    }
  })().catch(() => { /* the stream goes with the process */ });
  const out = proc.stdout?.getReader();
  void (async () => {
    if (!out) return;
    for (;;) {
      const { done } = await out.read();
      if (done) return;
    }
  })().catch(() => { /* the stream goes with the process */ });
  const daemon: Daemon = { dir, socket: path.join(stateDir, 'flow-assist.sock'), proc, err: () => err };
  cleanups.push(async () => {
    proc.kill();
    await proc.exited;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return daemon;
}

// The daemon's own word that it is up — its listening line — before a call is sent. A
// daemon that ended without saying it fails with what it wrote instead of reading as a
// slow call.
async function listening(daemon: Daemon): Promise<void> {
  const end = Date.now() + 20_000;
  for (;;) {
    if (daemon.err().includes('listening')) return;
    const state = await Promise.race([
      daemon.proc.exited.then(() => 'exit' as const),
      new Promise<'wait'>((r) => setTimeout(() => r('wait'), 25)),
    ]);
    if (state === 'exit') throw new Error(`the daemon ended before it listened: ${daemon.err().trim() || '(nothing on stderr)'}`);
    if (Date.now() >= end) throw new Error(`the daemon never said it listened: ${daemon.err().trim() || '(nothing on stderr)'}`);
  }
}

// A live client of the daemon's own socket; `waitMs` is the call's shorter bound (the
// `waitMs` seam `src/server/screen-broker.ts` names the same way).
function connect(daemon: Daemon, waitMs?: number): SocketBrainClient {
  const client = new SocketBrainClient(daemon.socket, undefined, waitMs) as SocketBrainClient;
  cleanups.push(() => client.closeConnection());
  return client;
}

async function booted(waitMs?: number): Promise<SocketBrainClient> {
  const daemon = startDaemon(fixtures());
  await listening(daemon);
  return connect(daemon, waitMs);
}

// ─── the round trip ─────────────────────────────────────────────────────────
test("a fixture's call('ping') rides the socket end to end and its value comes back", async () => {
  const client = await booted();
  expect(await client.pluginCall('quest', 'ping')).toEqual({ ok: true, value: 'pong' });
  // The arguments ride beside the call and come back in the value the hook returns.
  expect(await client.pluginCall('quest', 'echo', { kind: 'log', lines: 20 })).toEqual({ ok: true, value: { kind: 'log', lines: 20 } });
}, 30_000);

test('a plugin nothing carries here is refused by name', async () => {
  const client = await booted();
  expect(await client.pluginCall('ghost', 'ping')).toEqual({ ok: false, error: 'no plugin «ghost» is loaded here' });
}, 30_000);

test('a call that throws is refused with its message, redacted — and the socket stays alive', async () => {
  const client = await booted();
  // The token the hook echoes comes back as its mark, never as itself (R17: every line
  // that leaves the daemon passes `redactSecrets`).
  expect(await client.pluginCall('quest', 'boom')).toEqual({ ok: false, error: '«quest» call failed: the token is ‹secret LLM_TOKEN›' });
  expect(await client.pluginCall('quest', 'ping')).toEqual({ ok: true, value: 'pong' });
}, 30_000);

test('a plugin without the hook takes no such calls', async () => {
  const client = await booted();
  expect(await client.pluginCall('quiet', 'ping')).toEqual({ ok: false, error: '«quiet» takes no such calls' });
}, 30_000);

test('a call that hangs settles as a timeout — and the socket stays alive', async () => {
  const client = await booted(300);
  expect(await client.pluginCall('quest', 'sleep')).toEqual({ ok: false, error: 'pluginCall: no answer in time' });
  expect(await client.pluginCall('quest', 'ping')).toEqual({ ok: true, value: 'pong' });
}, 30_000);
