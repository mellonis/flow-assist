// `flow-assist serve` — the brain as a daemon (plan: the brain apart, wagon 1). A real
// `bun src/cli.ts serve` child works turns with a model served by a real socket in this
// process, and a client drives it only through the wire (`src/server/protocol.ts`): the
// read side and the verbs. Everything a test reads here is what crossed the socket; the
// child keeps its own files under a temp state dir of its own (`XDG_CONFIG_HOME`), never
// the person's.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SocketBrainClient } from '../server/client';
import type { BrainEvent } from '../server/protocol';
import { settleUntil as settleUntilShared } from './helpers/scripted';

const settleUntil = (ok: () => boolean, ms = 20_000) => settleUntilShared(ok, { ms });
const ROOT = process.cwd();
const SOCKET_NAME = 'flow-assist.sock';

// Bun's process, server and unix-socket calls — the ones this file needs; their full
// type definitions are not part of the typecheck (the convention of
// `src/remote/transport-socket.ts`).
interface Proc { pid: number; exited: Promise<number>; stderr: ReadableStream<Uint8Array> | null; kill(signal?: string): void }
interface Server { port: number; stop(force?: boolean): void }
interface Conn { write(chunk: Uint8Array): number; end(): void }
declare const Bun: {
  spawn(cmd: string[], opts: { cwd: string; env: Record<string, string | undefined>; stdout: 'pipe'; stderr: 'pipe' }): Proc;
  serve(opts: { port: number; fetch(req: Request): Response | Promise<Response> }): Server;
  connect(opts: { unix: string; socket: { data(socket: unknown, data: Uint8Array): void; open(): void; close(): void; error(socket: unknown, error: Error): void } }): Promise<Conn>;
};

// ─── the model the daemon talks to ──────────────────────────────────────────
// One scripted turn per request, on the OpenAI-compatible streaming wire — the shape
// `helpers/scripted.ts` gives an in-process model, over a real socket so a child
// process can reach it.
type Step = { text: string } | { tool: string; args: unknown } | { text: string; tool: string; args: unknown };

class StubModel {
  private turns: Step[][] = [];
  readonly requests: Array<{ messages: Array<{ role: string; content?: unknown }>; stream?: boolean }> = [];
  private server: Server | null = null;
  url = '';

  start(): this {
    this.server = Bun.serve({ port: 0, fetch: (req) => this.serve(req) });
    this.url = `http://127.0.0.1:${this.server.port}`;
    return this;
  }
  script(...turns: Step[][]): this { this.turns.push(...turns); return this; }
  stop(): void { this.server?.stop(true); this.server = null; }

  private async serve(req: Request): Promise<Response> {
    const body = (await req.json()) as { messages: Array<{ role: string; content?: unknown }>; stream?: boolean };
    this.requests.push(body);
    const turn = this.turns.shift() ?? [{ text: '(the script has no more turns)' }];
    const text = turn.map((st) => ('text' in st ? st.text : '')).join('');
    if (body.stream !== true) {
      return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { headers: { 'content-type': 'application/json' } });
    }
    const enc = new TextEncoder();
    const chunk = (delta: unknown, finish: string | null = null) => enc.encode(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`);
    let calls = 0;
    const call = (step: { tool: string; args: unknown }) => chunk({ tool_calls: [{ index: calls, id: `call_${calls++}`, function: { name: step.tool, arguments: JSON.stringify(step.args) } }] });
    const stream = new ReadableStream({
      start(c) {
        for (const step of turn) {
          if ('text' in step && 'tool' in step) {
            c.enqueue(chunk({ content: step.text, tool_calls: [{ index: calls, id: `call_${calls++}`, function: { name: step.tool, arguments: JSON.stringify(step.args) } }] }));
          } else if ('text' in step) {
            for (const piece of step.text.match(/.{1,12}/gs) ?? []) c.enqueue(chunk({ content: piece }));
          } else {
            c.enqueue(call(step));
          }
        }
        c.enqueue(chunk({}, calls ? 'tool_calls' : 'stop'));
        c.enqueue(enc.encode('data: [DONE]\n\n'));
        c.close();
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  }
}

// ─── the daemon and its client ──────────────────────────────────────────────
interface Daemon { dir: string; stateDir: string; socket: string; sessions: string; proc: Proc }

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function startDaemon(model: StubModel, reuse?: Daemon): Daemon {
  const dir = reuse ? reuse.dir : fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-daemon-')));
  const stateDir = path.join(dir, 'state', 'flow-assist');
  fs.mkdirSync(stateDir, { recursive: true });
  const root = path.join(dir, 'root');
  fs.mkdirSync(root, { recursive: true });
  const sessions = path.join(dir, 'sessions');
  fs.writeFileSync(path.join(stateDir, 'config.json'), JSON.stringify({
    ai: { baseUrl: model.url, model: 'scripted', toolLoading: 'all' },
    sessions: { dir: sessions },
    shell: { roots: [root] },
    memory: { file: path.join(dir, 'memory.json') },
    workspace: { dir: path.join(dir, 'workspace') },
  }));
  // `NODE_ENV` production so the child resolves its settings through `XDG_CONFIG_HOME`
  // (under `bun test` the host's state dir is a temp of the TEST process's own).
  const proc = Bun.spawn(['bun', 'src/cli.ts', 'serve'], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production', XDG_CONFIG_HOME: path.join(dir, 'state'), LLM_TOKEN: 'sk-daemon-stub-secret-1234' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const daemon: Daemon = { dir, stateDir, socket: path.join(stateDir, SOCKET_NAME), sessions, proc };
  cleanups.push(async () => {
    proc.kill();
    await proc.exited;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return daemon;
}
// A client of the test's own: `close()` ends its connection so nothing of the test is
// left holding the process open.
function connect(daemon: Daemon): SocketBrainClient & { close(): void } {
  const client = new SocketBrainClient(daemon.socket) as SocketBrainClient & { close(): void };
  cleanups.push(() => client.close());
  return client;
}

// One request spoken raw on the wire, answered once — the shape the daemon reads and
// writes (JSON lines), for what the client's own surface does not carry.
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

const rowsText = (ev: BrainEvent): string => (ev.type === 'rows'
  ? ev.rows.map((r) => `${r.content ?? ''} ${r.live ?? ''} ${JSON.stringify(r.parts ?? '')}`).join('\n')
  : '');
const lastUser = (body: { messages: Array<{ role: string; content?: unknown }> }): string => {
  const m = [...body.messages].reverse().find((x) => x.role === 'user');
  return typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '');
};

// ─── tests ──────────────────────────────────────────────────────────────────

test('serve: a client sends a message and sees rows stream back over the socket', async () => {
  const model = new StubModel().start();
  cleanups.push(() => model.stop());
  model.script([{ text: 'the daemon answers over the wire' }]);
  const daemon = startDaemon(model);
  const client = connect(daemon);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));

  await client.send('desk', 'what is up');
  await settleUntil(() => events.some((ev) => ev.type === 'rows' && rowsText(ev).includes('the daemon answers over the wire')));
  await settleUntil(() => events.some((ev) => ev.type === 'turn-end' && ev.id === 'desk'));

  expect(model.requests.length).toBe(1);
  expect(lastUser(model.requests[0]!)).toBe('what is up');
  await settleUntil(() => client.snapshot().conversations.some((c) => c.id === 'desk'));
  expect(client.snapshot().conversations.map((c) => c.id)).toEqual(['desk']);
});

test('a send to an unknown id starts a conversation, and a send to the same id continues it', async () => {
  const model = new StubModel().start();
  cleanups.push(() => model.stop());
  model.script([{ text: 'first answer' }], [{ text: 'second answer' }]);
  const daemon = startDaemon(model);
  const client = connect(daemon);
  const ends: string[] = [];
  client.events((ev) => { if (ev.type === 'turn-end') ends.push(ev.id); });

  await client.send('one', 'begin');
  await settleUntil(() => model.requests.length === 1);
  await settleUntil(() => ends.length === 1);

  await client.send('one', 'carry on');
  await settleUntil(() => model.requests.length === 2);
  // The second turn is the same conversation: the first exchange is in its history.
  const history = JSON.stringify(model.requests[1]!.messages);
  expect(history).toContain('begin');
  expect(history).toContain('first answer');
  expect(lastUser(model.requests[1]!)).toBe('carry on');
  await settleUntil(() => ends.length === 2);
  expect(ends).toEqual(['one', 'one']);
  // And still one conversation on the read side, under the client's own name.
  expect(client.snapshot().conversations.map((c) => c.id)).toEqual(['one']);
});

test('a run_command confirm round-trips: the ask event reaches the client, the answer returns', async () => {
  const model = new StubModel().start();
  cleanups.push(() => model.stop());
  model.script([{ tool: 'run_command', args: { command: 'echo hello-over-the-wire' } }], [{ text: 'the command ran' }]);
  const daemon = startDaemon(model);
  const client = connect(daemon);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));

  await client.send('work', 'run it');
  await settleUntil(() => events.some((ev) => ev.type === 'ask' && ev.kind === 'confirm'));
  const ask = events.find((ev): ev is Extract<BrainEvent, { type: 'ask' }> => ev.type === 'ask' && ev.kind === 'confirm')!;
  expect(ask.id).toBe('work');
  expect(ask.body).toContain('echo hello-over-the-wire');
  // R7: nothing may answer it for the person — the turn waits for the answer.
  expect(model.requests.length).toBe(1);
  expect(events.some((ev) => ev.type === 'turn-end')).toBe(false);

  client.answerConfirm('work', true);
  await settleUntil(() => model.requests.length === 2);
  // The answer returned: the tool ran and its output is the model's next round.
  expect(JSON.stringify(model.requests[1]!.messages)).toContain('hello-over-the-wire');
  await settleUntil(() => events.some((ev) => ev.type === 'turn-end' && ev.id === 'work'));
  expect(events.some((ev) => ev.type === 'rows' && rowsText(ev).includes('the command ran'))).toBe(true);
});

test('the daemon holds the session lock; a second serve on the same state dir refuses to start', async () => {
  const model = new StubModel().start();
  cleanups.push(() => model.stop());
  model.script([{ text: 'kept' }]);
  const daemon = startDaemon(model);
  const client = connect(daemon);
  const ends: string[] = [];
  client.events((ev) => { if (ev.type === 'turn-end') ends.push(ev.id); });

  await client.send('held', 'go');
  await settleUntil(() => ends.length === 1);
  const locks: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, e.name);
      if (e.isDirectory()) walk(at);
      else if (e.name.endsWith('.lock')) locks.push(at);
    }
  };
  await settleUntil(() => { locks.length = 0; walk(daemon.sessions); return locks.length > 0; });
  const holder = JSON.parse(fs.readFileSync(locks[0]!, 'utf8')) as { pid: number };
  expect(holder.pid).toBe(daemon.proc.pid);

  // A second daemon on the same state dir: refused, with a line naming the socket.
  const second = Bun.spawn(['bun', 'src/cli.ts', 'serve'], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production', XDG_CONFIG_HOME: path.join(daemon.dir, 'state'), LLM_TOKEN: 'sk-daemon-stub-secret-1234' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const code = await second.exited;
  const err = second.stderr ? await new Response(second.stderr).text() : '';
  expect(code).toBe(1);
  expect(err).toContain(SOCKET_NAME);
});

test('the wire carries no secret: a row and an end are redacted before they are sent', async () => {
  const model = new StubModel().start();
  cleanups.push(() => model.stop());
  const secret = 'sk-daemon-stub-secret-1234';
  model.script([{ text: `the token reads ${secret}` }]);
  const daemon = startDaemon(model);
  const client = connect(daemon);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));

  await client.send('quiet', 'what is the token');
  await settleUntil(() => events.some((ev) => ev.type === 'rows' && rowsText(ev).includes('the token reads')));
  await settleUntil(() => events.some((ev) => ev.type === 'turn-end' && ev.id === 'quiet'));
  const wire = JSON.stringify(events);
  expect(wire).not.toContain(secret);
  expect(wire).toContain('‹secret');
});

test('a /skill send crosses the wire, and a verb the wire cannot carry is answered readably', async () => {
  const model = new StubModel().start();
  cleanups.push(() => model.stop());
  model.script([{ text: 'read it' }]);
  const daemon = startDaemon(model);
  const client = connect(daemon);

  await client.send('skillful', '/skill demo', { skill: { id: 'demo', source: 'person', path: '/tmp/demo', hash: 'h', framed: 'SKILL BODY\n/skill demo' } });
  await settleUntil(() => model.requests.length === 1);
  expect(lastUser(model.requests[0]!)).toBe('SKILL BODY\n/skill demo');

  // A verb the daemon cannot carry says so, naming itself — never a silent no-op.
  const asked = await rawLine(daemon.socket, { n: 7, op: 'askUser', questions: [{ question: 'value?', options: [] }] });
  expect(asked).toEqual({ n: 7, ok: false, error: 'askUser is unavailable over the daemon' });
  const dismissed = await rawLine(daemon.socket, { n: 8, op: 'answerConfirm', id: 'skillful', ok: false, by: 'dismiss' });
  expect(dismissed.n).toBe(8);
  expect(dismissed.ok).toBe(false);
  expect(String(dismissed.error)).toContain('answerConfirm');
  expect(String(dismissed.error)).toContain('unavailable over the daemon');
});

test('a dropped connection reconnects and re-subscribes; the daemon that answers again takes over the stale lock', async () => {
  const model = new StubModel().start();
  cleanups.push(() => model.stop());
  model.script([{ text: 'before the restart' }], [{ text: 'after the restart' }]);
  const first = startDaemon(model);
  const client = connect(first);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));
  await client.send('one', 'begin');
  await settleUntil(() => events.some((ev) => ev.type === 'turn-end' && ev.id === 'one'));

  // The daemon dies without a word (SIGKILL): its lock is stale by a dead pid, so the
  // next daemon on the same state dir takes it over and binds the socket afresh.
  first.proc.kill('SIGKILL');
  await first.proc.exited;
  const second = startDaemon(model, first);
  // The client's own retries carry the message: it is not asked to reconnect by hand.
  await client.send('two', 'carry on');
  await settleUntil(() => events.some((ev) => ev.type === 'turn-end' && ev.id === 'two'));
  expect(model.requests.length).toBe(2);
  // Re-subscribed: the new daemon's read side reached the same client.
  await settleUntil(() => client.snapshot().conversations.some((c) => c.id === 'two'));
  expect(second.proc.pid).not.toBe(first.proc.pid);
});
