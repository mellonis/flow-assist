// The daemon's dictate door over a real socket (src/server/daemon.ts on the dictate
// broker): a dictation-capable client declares at its `hello`, the daemon relays every
// `dictate` ask to the one holder as a targeted `dictateControl` push, and the holder's
// `dictateResult` reports come back as the asker's reply or a `dictatePartial` on its
// events stream. A real `serve` child on a temp state dir; two real socket clients (the
// fake menubar and the fake TUI) plus a subscribed bystander prove the targeting. What a
// test reads is only what crossed the wire.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WIRE_V } from '@flow-assist/wire';
import { settleUntil } from '../../__tests__/helpers/scripted.ts';

// Bun's process and unix-socket calls — the ones this file needs; their full type
// definitions are not part of the typecheck (the convention of `brain-daemon.rig.test.ts`).
interface Proc { pid: number; exited: Promise<number>; stdout: ReadableStream<Uint8Array> | null; stderr: ReadableStream<Uint8Array> | null; kill(signal?: string): void }
interface Conn { write(chunk: Uint8Array): number; end(): void }
declare const Bun: {
  spawn(cmd: string[], opts: { cwd: string; env: Record<string, string | undefined>; stdout: 'pipe'; stderr: 'pipe' }): Proc;
  connect(opts: { unix: string; socket: { data(socket: unknown, data: Uint8Array): void; open(): void; close(): void; error(socket: unknown, error: Error): void; drain?(): void } }): Promise<Conn>;
};

type Line = Record<string, unknown>;

// ─── the daemon ─────────────────────────────────────────────────────────────
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

interface Daemon { socket: string; dir: string; proc: Proc; err(): string }

// A real `serve` child over the helper that names its own install dirs: the plugin
// directories are the test's own EMPTY ones, so the host suite's rule stands — a host
// test never loads a real plugin. `extra` rides the settings record whole (`dictate`
// among them, read defensively by the daemon until the schema key lands).
function startDaemon(extra: Record<string, unknown> = {}): Daemon {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-dictate-')));
  const stateDir = path.join(dir, 'state', 'flow-assist');
  fs.mkdirSync(stateDir, { recursive: true });
  const root = path.join(dir, 'root');
  fs.mkdirSync(root, { recursive: true });
  const available = path.join(dir, 'plugins-available');
  const enabled = path.join(dir, 'plugins-enabled');
  fs.mkdirSync(available);
  fs.mkdirSync(enabled);
  fs.writeFileSync(path.join(stateDir, 'config.json'), JSON.stringify({
    ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://127.0.0.1:1', tokenEnv: 'LLM_TOKEN' } } },
    sessions: { dir: path.join(dir, 'sessions') },
    shell: { roots: [root] },
    memory: { file: path.join(dir, 'memory.json') },
    workspace: { dir: path.join(dir, 'workspace') },
    ...extra,
  }));
  const proc = Bun.spawn(['bun', 'src/__tests__/helpers/brain-serve-child.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      XDG_CONFIG_HOME: path.join(dir, 'state'),
      LLM_TOKEN: 'sk-dictate-stub-secret-1234',
      BRAIN_SERVE_STATE_DIR: stateDir,
      BRAIN_SERVE_ENABLED_DIR: enabled,
      BRAIN_SERVE_AVAILABLE_DIR: available,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  // The child's stderr is read as it comes: `listening` waits on it, and a full pipe
  // never holds the daemon. The stdout pipe is drained for the same reason.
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
  cleanups.push(async () => {
    proc.kill();
    await proc.exited;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { socket: path.join(stateDir, 'flow-assist.sock'), dir, proc, err: () => err };
}

// The daemon is up when it said so on its own stderr; a child that died instead fails
// with what it wrote, never as a slow wait.
async function listening(daemon: Daemon): Promise<void> {
  const state = await Promise.race([
    settleUntil(() => daemon.err().includes('listening'), { ms: 20_000 }).then(() => 'up' as const, () => 'timeout' as const),
    daemon.proc.exited.then(() => 'exit' as const),
  ]);
  if (state === 'up') return;
  const why = state === 'exit' ? 'ended before it listened' : 'never said it listened';
  throw new Error(`the daemon ${why}: ${daemon.err().trim() || '(nothing on stderr)'}`);
}

// ─── the clients ────────────────────────────────────────────────────────────
// One socket client speaking the line protocol: it records every line the daemon wrote,
// hands the next one over in order, and can wait for a matching one. One wait at a time.
interface Client {
  write(frame: unknown): void;
  // The next line in order; 'closed' when the daemon ended the connection first,
  // 'timeout' when the bound passed first — the caller asserts what it reads.
  line(ms?: number): Promise<Line | 'closed' | 'timeout'>;
  // The next line matching `want`, in order (non-matching lines stay queued); throws
  // naming the wait when the bound passes or the connection ends first.
  expect(want: (line: Line) => boolean, ms?: number): Promise<Line>;
  // A bounded absence probe: true when no line matching `want` arrived within the
  // window. The caller asserts the boolean — it claims nothing beyond what it returns.
  quiet(want: (line: Line) => boolean, ms?: number): Promise<boolean>;
  // The socket ends without a word — the drop a dying client leaves behind.
  drop(): void;
}

async function connect(socket: string, first?: unknown): Promise<Client> {
  const lines: Array<Line | 'closed'> = [];
  let wake: (() => void) | null = null;
  let buffer = '';
  let closedSeen = false;
  const arrived = (): void => { const fire = wake; wake = null; fire?.(); };
  const conn = await Bun.connect({ unix: socket, socket: {
    data: (_s, d) => {
      buffer += new TextDecoder().decode(d);
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        lines.push(JSON.parse(buffer.slice(0, at)) as Line);
        buffer = buffer.slice(at + 1);
      }
      arrived();
    },
    open: () => {},
    close: () => { if (!closedSeen) { closedSeen = true; lines.push('closed'); arrived(); } },
    error: () => { if (!closedSeen) { closedSeen = true; lines.push('closed'); arrived(); } },
  } });
  if (first !== undefined) conn.write(Buffer.from(`${JSON.stringify(first)}\n`));
  const take = (want?: (line: Line) => boolean): Line | 'closed' | undefined => {
    if (!want) return lines.shift();
    const at = lines.findIndex((item) => item !== 'closed' && want(item));
    return at >= 0 ? (lines.splice(at, 1)[0] as Line) : undefined;
  };
  const waitLine = (want: ((line: Line) => boolean) | undefined, ms: number): Promise<Line | 'closed' | 'timeout'> =>
    new Promise((resolve) => {
      const got = take(want);
      if (got !== undefined) { resolve(got); return; }
      if (closedSeen) { resolve('closed'); return; }
      const timer = setTimeout(() => { wake = null; resolve('timeout'); }, ms);
      // A wake answers only with what the arrival brought: the waited-for line, or the
      // connection's end. Anything else re-arms the wake and leaves the timer running —
      // the timer is the sole timeout resolver, so an absence probe (`quiet`) waits its
      // whole window whatever unrelated lines land inside it.
      const onWake = (): void => {
        const item = take(want);
        if (item === undefined && !closedSeen) { wake = onWake; return; }
        clearTimeout(timer);
        wake = null;
        resolve(item !== undefined ? item : 'closed');
      };
      wake = onWake;
    });
  return {
    write: (frame) => { conn.write(Buffer.from(`${JSON.stringify(frame)}\n`)); },
    line: (ms = 5_000) => waitLine(undefined, ms),
    expect: async (want, ms = 5_000) => {
      const got = await waitLine(want, ms);
      if (got === 'timeout') throw new Error(`the daemon never sent the waited-for line within ${ms} ms`);
      if (got === 'closed') throw new Error('the daemon ended the connection before the waited-for line');
      return got;
    },
    quiet: (want, ms = 300) => waitLine(want, ms).then((got) => got === 'timeout'),
    drop: () => { try { conn.end(); } catch { /* already gone */ } },
  };
}

// The greeting each fake client speaks: the menubar marks itself dictation-capable, the
// TUI does not. `v` states the dialect the daemon speaks (WIRE_V) — a first frame
// stating another dialect is refused and the connection ends behind the line.
const menubarHello = (n: number): unknown => ({ n, op: 'hello', v: WIRE_V, dictation: true });
const tuiHello = (n: number): unknown => ({ n, op: 'hello', v: WIRE_V });

const isReply = (n: number) => (line: Line): boolean => line.n === n && line.push === undefined;
const isRefusal = (n: number) => (line: Line): boolean => line.n === n && line.ok === false;
const isDictateEvent = (line: Line): boolean =>
  line.push === 'event' && (line.event as { type?: string } | undefined)?.type === 'dictateControl';
const isPartialEvent = (line: Line): boolean =>
  line.push === 'event' && (line.event as { type?: string } | undefined)?.type === 'dictatePartial';
// The event the menubar hears for a push, unwrapped.
const eventOf = (line: Line): Record<string, unknown> => line.event as Record<string, unknown>;
// The `dictateControl` push's request id, as the holder echoes it back.
const requestOf = (event: Record<string, unknown>): string => event.request as string;

// The menubar takes a start up: it hears the control push and reports the engine's
// acceptance on the request id the push named.
async function acceptStart(menubar: Client, replyN: number): Promise<string> {
  const pushed = await menubar.expect(isDictateEvent);
  const event = eventOf(pushed);
  expect(event.action).toBe('start');
  const request = requestOf(event);
  menubar.write({ n: replyN, op: 'dictateResult', request, kind: 'accepted' });
  return request;
}

// ─── tests ──────────────────────────────────────────────────────────────────

test('hello answers with and without the dictation mark — the mark declares, the reply is unchanged', async () => {
  const daemon = startDaemon();
  await listening(daemon);
  const menubar = await connect(daemon.socket, menubarHello(1));
  const tui = await connect(daemon.socket, tuiHello(2));

  const marked = await menubar.expect(isReply(1));
  expect(marked.ok).toBe(true);
  expect(marked.flip).toBe(1);
  expect(marked.keys).toBeTypeOf('object');
  const plain = await tui.expect(isReply(2));
  expect(plain.ok).toBe(true);
  expect(plain.flip).toBe(1);
}, 30_000);

test('a start reaches exactly the declaring peer, with the configured language — never a broadcast', async () => {
  const daemon = startDaemon({ dictate: { language: 'ru' } });
  await listening(daemon);
  const menubar = await connect(daemon.socket, menubarHello(1));
  await menubar.expect(isReply(1));
  const tui = await connect(daemon.socket, tuiHello(2));
  await tui.expect(isReply(2));
  tui.write({ n: 3, op: 'events' });
  await tui.expect(isReply(3));
  const bystander = await connect(daemon.socket, tuiHello(4));
  await bystander.expect(isReply(4));
  bystander.write({ n: 5, op: 'events' });
  await bystander.expect(isReply(5));

  tui.write({ n: 6, op: 'dictate', action: 'start' });
  const pushed = await menubar.expect(isDictateEvent);
  const event = eventOf(pushed);
  expect(event).toMatchObject({ type: 'dictateControl', action: 'start', language: 'ru' });
  expect(requestOf(event)).toMatch(/^dictate-/);
  // Targeted, not broadcast: the two events-subscribed peers hear nothing of the push.
  expect(await tui.quiet(isDictateEvent)).toBe(true);
  expect(await bystander.quiet(isDictateEvent)).toBe(true);
}, 30_000);

test('an accepted report settles the start as ok, and the report itself is answered {}', async () => {
  const daemon = startDaemon();
  await listening(daemon);
  const menubar = await connect(daemon.socket, menubarHello(1));
  await menubar.expect(isReply(1));
  const tui = await connect(daemon.socket, tuiHello(2));
  await tui.expect(isReply(2));

  tui.write({ n: 3, op: 'dictate', action: 'start' });
  const request = await acceptStart(menubar, 4);
  expect(request).toMatch(/^dictate-/);
  const started = await tui.expect(isReply(3));
  expect(started).toEqual({ n: 3, ok: true });
  // The report's own answer carries no body: the report was taken and forwarded.
  const reported = await menubar.expect(isReply(4));
  expect(reported).toEqual({ n: 4, ok: true });
}, 30_000);

test('a partial fans out to the asking peer alone, on its events stream', async () => {
  const daemon = startDaemon();
  await listening(daemon);
  const menubar = await connect(daemon.socket, menubarHello(1));
  await menubar.expect(isReply(1));
  const tui = await connect(daemon.socket, tuiHello(2));
  await tui.expect(isReply(2));
  tui.write({ n: 3, op: 'events' });
  await tui.expect(isReply(3));
  const bystander = await connect(daemon.socket, tuiHello(4));
  await bystander.expect(isReply(4));
  bystander.write({ n: 5, op: 'events' });
  await bystander.expect(isReply(5));

  tui.write({ n: 6, op: 'dictate', action: 'start' });
  const request = await acceptStart(menubar, 7);
  await tui.expect(isReply(6));

  menubar.write({ n: 8, op: 'dictateResult', request, kind: 'partial', text: 'sk-dictate-stub-secret-1234 said' });
  const partial = await tui.expect(isPartialEvent);
  // The transcript crosses the daemon's door like every event: the machine's own
  // secrets are redacted on the way out, and the stub token rides to the TUI as its
  // mark, never in clear.
  expect(partial.event).toEqual({ type: 'dictatePartial', request, text: '‹secret LLM_TOKEN› said' });
  // The transcript so far belongs to the run's asker: the bystander hears nothing.
  expect(await bystander.quiet(isPartialEvent)).toBe(true);
  expect(await menubar.expect(isReply(8))).toEqual({ n: 8, ok: true });
}, 30_000);

test('a preparing report settles the start reply with the preparing mark, and the seat is free again', async () => {
  const daemon = startDaemon();
  await listening(daemon);
  const menubar = await connect(daemon.socket, menubarHello(1));
  await menubar.expect(isReply(1));
  const tui = await connect(daemon.socket, tuiHello(2));
  await tui.expect(isReply(2));

  tui.write({ n: 3, op: 'dictate', action: 'start' });
  const pushed = await menubar.expect(isDictateEvent);
  const request = requestOf(eventOf(pushed));
  menubar.write({ n: 4, op: 'dictateResult', request, kind: 'preparing' });
  // The cold model's answer rides the reply the client reads — `preparing` beside ok,
  // never a bare ok that reads as an accepted start.
  expect(await tui.expect(isReply(3))).toEqual({ n: 3, ok: true, preparing: true });

  // Nothing was recorded: the next start reaches the holder under a fresh request id.
  tui.write({ n: 5, op: 'dictate', action: 'start' });
  const again = await menubar.expect(isDictateEvent);
  expect(requestOf(eventOf(again))).not.toBe(request);
  menubar.write({ n: 6, op: 'dictateResult', request: requestOf(eventOf(again)), kind: 'accepted' });
  await tui.expect(isReply(5));
}, 30_000);

test('a final settles the waiting stop with its text, capped forwarded and the report answered {}', async () => {
  const daemon = startDaemon();
  await listening(daemon);
  const menubar = await connect(daemon.socket, menubarHello(1));
  await menubar.expect(isReply(1));
  const tui = await connect(daemon.socket, tuiHello(2));
  await tui.expect(isReply(2));

  tui.write({ n: 3, op: 'dictate', action: 'start' });
  const request = await acceptStart(menubar, 4);
  await tui.expect(isReply(3));

  tui.write({ n: 5, op: 'dictate', action: 'stop' });
  const stopped = await menubar.expect(isDictateEvent);
  // Each ask names itself: the stop's push carries its own id (the run's id stays the
  // start's), and the engine's final answers that id.
  expect(eventOf(stopped)).toMatchObject({ type: 'dictateControl', action: 'stop' });
  expect(requestOf(eventOf(stopped))).not.toBe(request);
  menubar.write({ n: 6, op: 'dictateResult', request: requestOf(eventOf(stopped)), kind: 'final', text: 'the settled line', capped: true });

  const answered = await tui.expect(isReply(5));
  expect(answered).toEqual({ n: 5, ok: true, text: 'the settled line', capped: true });
  expect(await menubar.expect(isReply(6))).toEqual({ n: 6, ok: true });
}, 30_000);

test('the engine leaving mid-recording fails the asker’s pending stop with the readable refusal', async () => {
  const daemon = startDaemon();
  await listening(daemon);
  const menubar = await connect(daemon.socket, menubarHello(1));
  await menubar.expect(isReply(1));
  const tui = await connect(daemon.socket, tuiHello(2));
  await tui.expect(isReply(2));

  tui.write({ n: 3, op: 'dictate', action: 'start' });
  await acceptStart(menubar, 4);
  await tui.expect(isReply(3));

  tui.write({ n: 5, op: 'dictate', action: 'stop' });
  await menubar.expect(isDictateEvent);
  // The holder's socket dies without a word: the waiting stop reads the machine's own
  // sentence, never a hang past the bound.
  menubar.drop();
  const stopped = await tui.expect(isRefusal(5));
  expect(stopped.error).toBe('flow-assist-menubar left — the recording ended.');
}, 30_000);

test('the asker leaving mid-recording tells the engine cancel on the run it owned', async () => {
  const daemon = startDaemon();
  await listening(daemon);
  const menubar = await connect(daemon.socket, menubarHello(1));
  await menubar.expect(isReply(1));
  const tui = await connect(daemon.socket, tuiHello(2));
  await tui.expect(isReply(2));

  tui.write({ n: 3, op: 'dictate', action: 'start' });
  const request = await acceptStart(menubar, 4);
  await tui.expect(isReply(3));

  tui.drop();
  const cancelled = await menubar.expect(isDictateEvent);
  expect(eventOf(cancelled)).toEqual({ type: 'dictateControl', request, action: 'cancel' });
}, 30_000);

test('a second declaring client is idle — its start while held is refused naming the holder — and the seat passes to it after the first leaves', async () => {
  const daemon = startDaemon();
  await listening(daemon);
  const first = await connect(daemon.socket, menubarHello(1));
  await first.expect(isReply(1));
  const second = await connect(daemon.socket, menubarHello(2));
  await second.expect(isReply(2));
  const tui = await connect(daemon.socket, tuiHello(3));
  await tui.expect(isReply(3));

  // The recording is live under the first declarer; the second declarer's own start is
  // refused in the machine's words naming the holder.
  tui.write({ n: 4, op: 'dictate', action: 'start' });
  await acceptStart(first, 5);
  await tui.expect(isReply(4));
  second.write({ n: 6, op: 'dictate', action: 'start' });
  const refused = await second.expect(isRefusal(6));
  expect(refused.error).toBe('already recording — started by flow-assist-menubar.');

  // The holder leaves: the seat frees, and the idle declarer claims it by greeting
  // again — the same declare-at-hello door a reconnecting client takes.
  first.drop();
  second.write({ n: 7, op: 'hello', v: WIRE_V, dictation: true });
  await second.expect(isReply(7));

  tui.write({ n: 8, op: 'dictate', action: 'start' });
  const pushed = await second.expect(isDictateEvent);
  expect(eventOf(pushed)).toMatchObject({ type: 'dictateControl', action: 'start' });
  second.write({ n: 9, op: 'dictateResult', request: requestOf(eventOf(pushed)), kind: 'accepted' });
  await tui.expect(isReply(8));
  // The recording works end to end under the new holder; the first declarer's socket is
  // gone — nothing of the run reaches it, and there is no reader left to prove it with.
}, 30_000);

test('a start with no configured language sends no language field', async () => {
  const daemon = startDaemon();
  await listening(daemon);
  const menubar = await connect(daemon.socket, menubarHello(1));
  await menubar.expect(isReply(1));
  const tui = await connect(daemon.socket, tuiHello(2));
  await tui.expect(isReply(2));

  tui.write({ n: 3, op: 'dictate', action: 'start' });
  const pushed = await menubar.expect(isDictateEvent);
  expect(eventOf(pushed)).toEqual({ type: 'dictateControl', action: 'start', request: expect.stringMatching(/^dictate-/) });
  expect('language' in eventOf(pushed)).toBe(false);
}, 30_000);

test('a malformed ask or report is refused by name before the broker sees it', async () => {
  const daemon = startDaemon();
  await listening(daemon);
  const menubar = await connect(daemon.socket, menubarHello(1));
  await menubar.expect(isReply(1));

  menubar.write({ n: 2, op: 'dictate', action: 'rewind' });
  expect((await menubar.expect(isRefusal(2))).error).toBe('dictate: action must be start, stop or cancel');
  menubar.write({ n: 3, op: 'dictateResult', request: '', kind: 'accepted' });
  expect((await menubar.expect(isRefusal(3))).error).toBe('dictateResult: the request id is required');
  menubar.write({ n: 4, op: 'dictateResult', request: 'dictate-1', kind: 'final' });
  expect((await menubar.expect(isRefusal(4))).error).toBe('dictateResult: a partial or final carries its text');
  menubar.write({ n: 5, op: 'dictateResult', request: 'dictate-1', kind: 'sideways' });
  expect((await menubar.expect(isRefusal(5))).error).toBe('dictateResult: kind must be accepted, partial, final, preparing or error');
}, 30_000);
