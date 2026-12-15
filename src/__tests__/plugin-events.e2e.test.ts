// The halves bus's event fanout (`src/server/daemon.ts`'s `pushPluginEvent`,
// `src/server/brain-plugins.ts`): a plugin's brain half fires one event and every attached
// app hears it — the daemon stamps the instant and the sender's own name, redacts like
// every line that leaves this process, and drops the event in silence when nobody is
// listening. The client side (`src/runtime/app.tsx`) routes each event to its plugin's own
// `onPluginEvent` subscribers and lands a `log`-kind line in the app's log. The listener
// count (`listenerCount` / `onListenersChange`) is what a daemon-side engine gates on.
// Everything a test reads here crossed a real unix socket to a real `serve`
// (`helpers/brain-serve-child.ts`), and the two attached fakes are real booted apps.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SocketBrainClient } from '../server/client';
import { HOST_API } from '../version';
import { ScriptedModel, bootApp } from './helpers/scripted';
import { settleUntil as settleUntilShared } from './helpers/settle-until.ts';
import type { PluginEventSpec } from '../runtime/services';

const ROOT = process.cwd();

// Bun's process, spawn and unix-socket calls — the ones this file needs; their full
// type definitions are not part of the typecheck (the convention of
// `src/remote/transport-socket.ts`).
interface Proc { pid: number; exited: Promise<number>; stdout: ReadableStream<Uint8Array> | null; stderr: ReadableStream<Uint8Array> | null; kill(signal?: string): void }
declare const Bun: {
  spawn(cmd: string[], opts: { cwd: string; env: Record<string, string | undefined>; stdout: 'pipe'; stderr: 'pipe' }): Proc;
  connect(opts: { unix: string; socket: { data(socket: unknown, data: Uint8Array): void; open(): void; close(): void; error(socket: unknown, error: Error): void; drain?(): void } }): Promise<{ write(chunk: Uint8Array): number; end(): void }>;
};

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

// A condition that may need a verb answered between reads: polled on a real timer,
// bounded, and failing with its own name.
async function until(ok: () => boolean | Promise<boolean>, what: string, ms = 20_000): Promise<void> {
  await settleUntilShared(ok, { ms }, what);
}

// ─── the fixtures ───────────────────────────────────────────────────────────
// One plugin of the test's own, in its own plugins-available/plugins-enabled pair (the
// loader's real path, `src/loader/build.ts`): a brain half whose `call` hook drives the
// bus — `fire` pushes one event through `host.services.pushPluginEvent` (naming whatever
// plugin the args claim — the host stamps the sender's own name), `count` reads
// `listenerCount()`, and `watch`/`heard`/`forget` record what `onListenersChange` said.
interface FixtureDirs { availableDir: string; enabledDir: string }

function fixtures(): FixtureDirs {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-plugin-events-')));
  fs.mkdirSync(path.join(root, 'plugins-available'), { recursive: true });
  fs.mkdirSync(path.join(root, 'plugins-enabled'), { recursive: true });
  const dir = path.join(root, 'plugins-available', 'sayer');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name: 'sayer', version: '0.1.0', hostApi: HOST_API }));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'sayer', version: '0.1.0', type: 'module', main: './index.mjs' }));
  fs.writeFileSync(path.join(dir, 'index.mjs'), `
export default function build({ make }) {
  const heard = [];
  let off = null;
  return make('sayer', {
    name: 'sayer',
    description: 'the sayer fixture',
    call: (api, call, args) => {
      const bus = api.host.services;
      if (call === 'fire') {
        // The event goes as the call wrote it — a caller may name a plugin or leave the
        // field out entirely; the host stamps who fired it either way.
        bus.pushPluginEvent({
          ...(typeof args?.plugin === 'string' ? { plugin: args.plugin } : {}),
          kind: typeof args?.kind === 'string' ? args.kind : 'log',
          ...(args?.payload !== undefined ? { payload: args.payload } : {}),
        });
        return 'pushed';
      }
      if (call === 'count') return bus.listenerCount();
      if (call === 'watch') {
        if (off) return 'already watching';
        off = bus.onListenersChange((n) => heard.push(n));
        return 'watching';
      }
      if (call === 'heard') return heard;
      if (call === 'forget') { off?.(); off = null; return 'forgotten'; }
      throw new Error('sayer: no call ' + call);
    },
  });
}
`);
  fs.symlinkSync(dir, path.join(root, 'plugins-enabled', 'sayer'));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  return { availableDir: path.join(root, 'plugins-available'), enabledDir: path.join(root, 'plugins-enabled') };
}

// ─── the daemon and its clients ─────────────────────────────────────────────
interface Daemon { dir: string; socket: string; proc: Proc; err(): string }

function startDaemon(dirs: FixtureDirs): Daemon {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-plugin-events-daemon-')));
  const stateDir = path.join(dir, 'state', 'flow-assist');
  fs.mkdirSync(stateDir, { recursive: true });
  const root = path.join(dir, 'root');
  fs.mkdirSync(root, { recursive: true });
  // No turn runs in these tests: the brain is booted with a model address nothing talks
  // to, and every assertion rides the plugin-event bus itself.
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

// The daemon's own word that it is up — its listening line — before anything is sent.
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
    await new Promise((r) => setTimeout(r, 25));
  }
}

// A live client of the daemon's own socket — and a listener the moment it connects: the
// connection's handshake asks for `events`, which is what `listenerCount()` counts.
function connect(daemon: Daemon): SocketBrainClient {
  const client = new SocketBrainClient(daemon.socket) as SocketBrainClient;
  cleanups.push(() => client.closeConnection());
  return client;
}

// One request spoken raw on the wire, answered once (the `rawLine` of
// `brain-daemon.rig.test.ts`): a peer that never asks for `events` — so a call can reach
// the plugin while NO ONE is listening.
async function rawLine(socket: string, request: unknown): Promise<Record<string, unknown>> {
  let buffer = '';
  let settle!: (v: Record<string, unknown>) => void;
  const got = new Promise<Record<string, unknown>>((resolve) => { settle = resolve; });
  const conn = await Bun.connect({ unix: socket, socket: {
    data: (_s, d) => {
      buffer += new TextDecoder().decode(d);
      const at = buffer.indexOf('\n');
      if (at >= 0) settle(JSON.parse(buffer.slice(0, at)) as Record<string, unknown>);
    },
    open: () => {},
    close: () => {},
    error: () => {},
  } });
  conn.write(Buffer.from(`${JSON.stringify(request)}\n`));
  try { return await got; } finally { conn.end(); }
}

// The fixture's `call` hook over the raw wire — what drives the bus with no listener of
// its own on the connection.
let requestN = 100;
const call = (daemon: Daemon, word: string, args?: unknown): Promise<Record<string, unknown>> =>
  rawLine(daemon.socket, { n: ++requestN, op: 'pluginCall', plugin: 'sayer', call: word, ...(args !== undefined ? { args } : {}) });

// ─── the attached fakes ─────────────────────────────────────────────────────
// A booted app of the test's own whose `sayer` half records what the daemon pushed at it
// (`onPluginEvent`), the way the projections of Tasks 5 and 10 will read the bus.
type Seen = Array<{ type?: string; plugin?: unknown; kind?: unknown; payload?: unknown; at?: unknown }>;

function recorder(seen: Seen) {
  return (make: any) => [make('sayer', {
    name: 'sayer',
    description: 'the sayer half',
    setup: (api: any) => {
      api.host.services.onPluginEvent?.((ev: Seen[number]) => seen.push(ev));
    },
  })];
}

// The same recorder, keeping the unsubscribe `onPluginEvent` handed back: a test can take
// this subscriber off the app's bus while the app keeps listening.
function recorded(seen: Seen, ctl: { off?: () => void }) {
  return (make: any) => [make('sayer', {
    name: 'sayer',
    description: 'the sayer half',
    setup: (api: any) => {
      ctl.off = api.host.services.onPluginEvent?.((ev: Seen[number]) => seen.push(ev));
    },
  })];
}

// ─── the fanout ─────────────────────────────────────────────────────────────
test('two attached fakes both receive one event and their logs read a `log`-kind line', async () => {
  const daemon = startDaemon(fixtures());
  await listening(daemon);
  const model = new ScriptedModel();
  const aSeen: Seen = [];
  const bSeen: Seen = [];
  const aSocket = connect(daemon);
  const bSocket = connect(daemon);
  const a = await bootApp(model, 320, 40, recorder(aSeen), {}, { brainClient: () => aSocket });
  const b = await bootApp(model, 320, 40, recorder(bSeen), {}, { brainClient: () => bSocket });
  await until(async () => (await call(daemon, 'count')).value === 2, 'both apps listening');
  // The token the payload carries comes back as its mark, never as itself (R17: every
  // line that leaves the daemon passes `redactSecrets`).
  const reply = await call(daemon, 'fire', { kind: 'log', payload: { text: 'caught one sk-daemon-stub-secret-1234' } });
  expect(reply).toMatchObject({ ok: true, value: 'pushed' });
  await until(() => aSeen.length === 1 && bSeen.length === 1, 'both fakes received the event');
  // Exactly ONE event each — the push is one event, not one per listener.
  expect(aSeen).toHaveLength(1);
  expect(bSeen).toHaveLength(1);
  for (const seen of [aSeen, bSeen]) {
    expect(seen[0]).toMatchObject({
      type: 'pluginEvent',
      plugin: 'sayer',
      kind: 'log',
      payload: { text: 'caught one ‹secret LLM_TOKEN›' },
    });
    expect(typeof seen[0]!.at).toBe('number');
  }
  // And the `log`-kind line lands in EVERY attached app's log, the plugin's name in
  // front — the design's delivery: the log of each TUI listening.
  for (const ui of [a, b]) {
    expect(ui.services.log.read().join('\n')).toContain('[sayer] caught one ‹secret LLM_TOKEN›');
  }
  await a.close();
  await b.close();
}, 60_000);

test('with zero listeners a push is dropped in silence — nothing thrown, nothing queued', async () => {
  const daemon = startDaemon(fixtures());
  await listening(daemon);
  // The fire arrives over a bare connection that never asked for `events`: no listener.
  expect(await call(daemon, 'count')).toMatchObject({ ok: true, value: 0 });
  expect(await call(daemon, 'fire', { kind: 'log', payload: { text: 'quiet one' } })).toMatchObject({ ok: true, value: 'pushed' });
  // Nothing queued: a client that arrives now hears only what comes AFTER it. Its first
  // push is bounded by the second event — when that one arrives, the dropped one would
  // have arrived before it, were it kept anywhere.
  const client = connect(daemon);
  const got: Seen = [];
  client.events((ev) => got.push(ev as Seen[number]));
  expect(await call(daemon, 'fire', { kind: 'log', payload: { text: 'second one' } })).toMatchObject({ ok: true, value: 'pushed' });
  await until(() => got.some((ev) => ev.kind === 'log' && (ev.payload as { text?: string })?.text === 'second one'), 'the later push arrived');
  expect(got.filter((ev) => ev.type === 'pluginEvent')).toHaveLength(1);
  expect(got.some((ev) => JSON.stringify(ev).includes('quiet one'))).toBe(false);
}, 60_000);

test('onListenersChange fires 1→0 with the exact sequence as one app comes and goes', async () => {
  const daemon = startDaemon(fixtures());
  await listening(daemon);
  expect(await call(daemon, 'watch')).toMatchObject({ ok: true, value: 'watching' });
  expect(await call(daemon, 'count')).toMatchObject({ ok: true, value: 0 });
  const client = connect(daemon);
  await until(async () => (await call(daemon, 'count')).value === 1, 'the app attached');
  client.closeConnection();
  await until(async () => (await call(daemon, 'count')).value === 0, 'the app left');
  // Exactly [1, 0]: the counter told the rise and the fall, once each — a listener that
  // moves twice is never told the same count again.
  expect(await call(daemon, 'heard')).toMatchObject({ ok: true, value: [1, 0] });
  // The returned unsubscribe holds: from `forget` on, movements say nothing more.
  expect(await call(daemon, 'forget')).toMatchObject({ ok: true, value: 'forgotten' });
  const late = connect(daemon);
  await until(async () => (await call(daemon, 'count')).value === 1, 'the later app attached');
  late.closeConnection();
  await until(async () => (await call(daemon, 'count')).value === 0, 'the later app left');
  expect(await call(daemon, 'heard')).toMatchObject({ ok: true, value: [1, 0] });
}, 60_000);

test("a pushed event names its sender — the plugin whose services fired it — whatever the call wrote, or left out", async () => {
  const daemon = startDaemon(fixtures());
  await listening(daemon);
  const model = new ScriptedModel();
  const seen: Seen = [];
  const socket = connect(daemon);
  const ui = await bootApp(model, 320, 40, recorder(seen), {}, { brainClient: () => socket });
  await until(async () => (await call(daemon, 'count')).value === 1, 'the app listening');
  // The type is the compile pin: `plugin` is the host's to stamp, so a typed caller
  // compiles with the field left out (`PluginEventSpec`). This literal reaches the
  // fixture's call as it is — no `plugin` inside — and the received event still names
  // its sender (the runtime pin).
  const omitted: PluginEventSpec = { kind: 'journal', payload: 2 };
  expect(await call(daemon, 'fire', omitted)).toMatchObject({ ok: true, value: 'pushed' });
  // And a call that claims another plugin's name is stamped back to its sender.
  expect(await call(daemon, 'fire', { plugin: 'pretender', kind: 'changed', payload: 1 })).toMatchObject({ ok: true, value: 'pushed' });
  await until(() => seen.length === 2, 'both events arrived');
  expect(seen[0]).toMatchObject({ type: 'pluginEvent', plugin: 'sayer', kind: 'journal', payload: 2 });
  expect(seen[1]).toMatchObject({ type: 'pluginEvent', plugin: 'sayer', kind: 'changed', payload: 1 });
  await ui.close();
}, 60_000);

test('the unsubscribe onPluginEvent handed back takes that subscriber off the bus — the app still hears the event', async () => {
  const daemon = startDaemon(fixtures());
  await listening(daemon);
  const model = new ScriptedModel();
  const seen: Seen = [];
  const ctl: { off?: () => void } = {};
  const socket = connect(daemon);
  const ui = await bootApp(model, 320, 40, recorded(seen, ctl), {}, { brainClient: () => socket });
  await until(async () => (await call(daemon, 'count')).value === 1, 'the app listening');
  await call(daemon, 'fire', { kind: 'log', payload: { text: 'first' } });
  await until(() => seen.length === 1, 'the first event reached the subscriber');
  expect(typeof ctl.off).toBe('function');
  ctl.off!();
  await call(daemon, 'fire', { kind: 'log', payload: { text: 'second' } });
  // The second event crossed the socket — the app's own log says it arrived — but the
  // subscriber that took itself off the bus heard nothing more.
  await until(() => ui.services.log.read().join('\n').includes('[sayer] second'), 'the second event reached the app');
  expect(seen).toHaveLength(1);
  await ui.close();
}, 60_000);
