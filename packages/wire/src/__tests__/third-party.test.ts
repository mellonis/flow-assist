// A client written from the wire artifact alone. Nothing here imports the host's TS code,
// and nothing imports `@flow-assist/wire` either: the only contract read is `schema.json`,
// the file a consumer in another language vendors. The verbs, the required keys, the
// dialect and the fate words are read out of the document at run time, and a shape the
// artifact does not carry fails the client instead of being filled in from the source.
//
// The client drives a real `bun src/cli.ts serve` over a raw unix socket. The model is
// scripted in this process, the daemon is a child of its own, and every byte the client
// reads here crossed the socket.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { settleUntil as settleUntilShared } from '../../../../src/__tests__/helpers/settle-until.ts';

// ─── the artifact, and nothing else ─────────────────────────────────────────

type Json = Record<string, any>;

const ARTIFACT = JSON.parse(fs.readFileSync(new URL('../../schema.json', import.meta.url), 'utf8')) as Json;

// The dialect is the document's `version`: what the first frame states as `v`, and what a
// generator must have produced its stubs for.
const DIALECT = ARTIFACT.version;
if (typeof DIALECT !== 'number') throw new Error('the artifact states no version');

const DEFS = ARTIFACT.$defs as Json | undefined;
if (!DEFS) throw new Error('the artifact has no $defs');

function def(name: string): Json {
  const hit = DEFS![name] as Json | undefined;
  if (!hit) throw new Error(`the artifact has no $defs/${name}`);
  return hit;
}

function deref(node: unknown): Json {
  let at = node as Json;
  let hops = 0;
  while (at && typeof at === 'object' && typeof at.$ref === 'string') {
    const match = /^#\/\$defs\/([^/]+)$/.exec(at.$ref);
    if (!match) throw new Error(`the artifact's ${at.$ref} is not a $defs pointer`);
    at = def(match[1]!);
    if (++hops > 32) throw new Error(`the artifact's ${match[1]} points at itself`);
  }
  return at;
}

/** The members of a union as the artifact spells it. */
function members(node: unknown): Json[] {
  const list = deref(node).oneOf;
  if (!Array.isArray(list)) throw new Error('a shape the client needs is not a union');
  return list.map((member) => deref(member));
}

/** The property a variant tags itself with (an `op`, a `type`, an `ok`). */
function tagOf(variant: Json): { key: string; value: string | boolean } {
  const properties = (variant.properties ?? {}) as Json;
  for (const [key, schema] of Object.entries(properties)) {
    const node = deref(schema);
    if ('const' in node && (typeof node.const === 'string' || typeof node.const === 'boolean')) {
      return { key, value: node.const };
    }
  }
  throw new Error('a variant of the artifact names no tag');
}

// One shape per verb, keyed by the `op` the artifact gives it. A verb the artifact does
// not declare cannot be sent: `frameOf` throws by name.
const REQUESTS = new Map<string, Json>();
for (const variant of members(def('WireRequest'))) {
  const tag = tagOf(variant);
  REQUESTS.set(String(tag.value), variant);
}

// The answer's fate lives on the reply under the artifact's `outcome`, one variant per
// word. A reply carrying a word the artifact does not name fails the client below.
const OK_REPLY = members(def('WireReply')).find((variant) => tagOf(variant).value === true);
if (!OK_REPLY) throw new Error('the artifact declares no ok reply');
const REFUSED_REPLY = members(def('WireReply')).find((variant) => tagOf(variant).value === false);
if (!REFUSED_REPLY) throw new Error('the artifact declares no refused reply');
const REPLY_TAG = tagOf(OK_REPLY);
const REPLY_N = String((OK_REPLY.required as string[]).find((key) => key !== REPLY_TAG.key) ?? 'n');
const FATE_TAG = tagOf(members(deref((OK_REPLY.properties as Json).outcome))[0]!);

// Events keyed by the type the artifact gives each one.
const EVENTS = new Map<string, Json>();
for (const variant of members(def('BrainEvent'))) {
  const tag = tagOf(variant);
  EVENTS.set(String(tag.value), variant);
}

// The mark a refusal carries when the ask was already settled (first submit wins): the
// refused reply's own property whose `const` is true, beside its `ok` tag.
const STALE_KEY = Object.entries((REFUSED_REPLY.properties ?? {}) as Json)
  .find(([key, schema]) => key !== REPLY_TAG.key && deref(schema).const === true)?.[0];

/** Does a value satisfy a JSON Schema node of the artifact? The subset zod renders. */
function accepts(node: unknown, value: unknown): boolean {
  // A JSON Schema node may be the boolean `true`, which `deref` passes through.
  const schema: any = deref(node);
  if (schema === true) return true;
  if (schema === false) return false;
  if (Array.isArray(schema.oneOf)) return schema.oneOf.some((member: unknown) => accepts(member, value));
  if (Array.isArray(schema.anyOf)) return schema.anyOf.some((member: unknown) => accepts(member, value));
  if ('const' in schema && value !== schema.const) return false;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
  const types: string[] = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.length && !types.some((type) => typeof value === type
    || (type === 'null' && value === null)
    || (type === 'array' && Array.isArray(value))
    || (type === 'integer' && Number.isInteger(value)))) return false;
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const object = value as Json;
    const properties = (schema.properties ?? {}) as Json;
    for (const key of (schema.required as string[] | undefined) ?? []) if (!(key in object)) return false;
    for (const [key, item] of Object.entries(object)) {
      if (key in properties) {
        if (!accepts(properties[key], item)) return false;
        continue;
      }
      const extra = schema.additionalProperties;
      if (extra === false) return false;
      if (extra && typeof extra === 'object' && !accepts(extra, item)) return false;
    }
  }
  if (Array.isArray(value) && schema.items !== undefined) return value.every((item) => accepts(schema.items, item));
  return true;
}

/**
 * A request frame as the artifact states the verb: every `required` key must be present,
 * `n` matches the reply, and the whole frame must satisfy `WireRequest`. A stub generated
 * from a broken document cannot build a frame the document does not accept.
 */
function frameOf(op: string, args: Json, n?: number): Json {
  const variant = REQUESTS.get(op);
  if (!variant) throw new Error(`the artifact declares no ${op} request`);
  const frame: Json = { ...args, op };
  if (n !== undefined) frame.n = n;
  for (const key of (variant.required as string[] | undefined) ?? []) {
    if (!(key in frame)) throw new Error(`${op} requires ${key}, which the artifact names`);
  }
  if (!accepts(def('WireRequest'), frame)) throw new Error(`the artifact does not accept this ${op} frame: ${JSON.stringify(frame)}`);
  return frame;
}

// ─── the client the artifact generates ──────────────────────────────────────

// Written against the document above, never against the host: `request` builds a frame
// from `WireRequest`, checks the daemon's answer against `WireReply`, and reads events off
// `WirePush`/`BrainEvent`.
class SchemaClient {
  private buffer = '';
  private seq = 0;
  private readonly waiting = new Map<number, (reply: Json) => void>();
  private readonly events: Json[] = [];

  private constructor(private readonly socket: net.Socket) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => this.feed(String(chunk)));
  }

  static connect(socketPath: string): Promise<SchemaClient> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ path: socketPath });
      const failed = (error: Error): void => { reject(error); };
      socket.once('error', failed);
      socket.once('connect', () => {
        socket.off('error', failed);
        socket.on('error', () => { /* a later error is the test's own timeout */ });
        resolve(new SchemaClient(socket));
      });
    });
  }

  // The connection's first frame states the dialect the artifact carries.
  async hello(): Promise<void> {
    await this.request('subscribe', { v: DIALECT });
  }

  // One request, one reply, matched on the `n` the artifact's reply requires.
  async request(op: string, args: Json): Promise<Json> {
    const n = ++this.seq;
    const frame = frameOf(op, args, n);
    const reply = new Promise<Json>((resolve) => this.waiting.set(n, resolve));
    this.write(frame);
    const got = await within(reply, `the ${op} reply`);
    if (!accepts(def('WireReply'), got)) {
      throw new Error(`the daemon's ${op} reply is not a WireReply of the artifact: ${JSON.stringify(got)}`);
    }
    return got;
  }

  // An event the artifact declares, read off the pushed frames.
  async event(type: string, where: (event: Json) => boolean = () => true): Promise<Json> {
    const variant = EVENTS.get(type);
    if (!variant) throw new Error(`the artifact declares no ${type} event`);
    const tag = tagOf(variant);
    return this.waitFor(
      () => this.events.find((event) => event[tag.key] === type && where(event)),
      `the ${type} event`,
    );
  }

  close(): void {
    this.socket.destroy();
  }

  private write(frame: Json): void {
    this.socket.write(`${JSON.stringify(frame)}\n`);
  }

  private feed(chunk: string): void {
    this.buffer += chunk;
    for (let at = this.buffer.indexOf('\n'); at >= 0; at = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      if (line.trim()) this.heard(line);
    }
  }

  // A reply goes to the request that waits on it; anything else must be a push the
  // artifact describes, and a pushed frame carrying an event is kept for `event`.
  private heard(line: string): void {
    const message = JSON.parse(line) as Json;
    if (typeof message[REPLY_N] === 'number' && REPLY_TAG.key in message) {
      const waiter = this.waiting.get(message[REPLY_N]!);
      if (waiter) {
        this.waiting.delete(message[REPLY_N]!);
        waiter(message);
      }
      return;
    }
    if (!accepts(def('WirePush'), message)) {
      throw new Error(`the daemon pushed a frame the artifact does not describe: ${line}`);
    }
    for (const value of Object.values(message)) {
      if (value !== null && typeof value === 'object' && accepts(def('BrainEvent'), value)) {
        this.events.push(value as Json);
        return;
      }
    }
  }

  private async waitFor<T>(get: () => T | undefined, what: string, ms = 20_000): Promise<T> {
    const deadline = Date.now() + ms;
    for (;;) {
      const hit = get();
      if (hit !== undefined) return hit;
      if (Date.now() > deadline) throw new Error(`waited ${ms} ms for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

// A promise with a deadline, so a daemon that never answers fails with the verb's name
// instead of holding the whole pin to its timeout.
function within<T>(work: Promise<T>, what: string, ms = 20_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`waited ${ms} ms for ${what}`)), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

// ─── the model the daemon talks to ──────────────────────────────────────────
// One scripted turn per request on the OpenAI-compatible streaming wire, over a real
// socket so the daemon child can reach it. Test furniture only: the client above never
// sees it.
type Step = { text: string } | { tool: string; args: unknown } | { text: string; tool: string; args: unknown };

class ScriptedModel {
  private turns: Step[][] = [];
  private server: ReturnType<typeof Bun.serve> | null = null;
  url = '';

  start(): this {
    this.server = Bun.serve({ port: 0, fetch: (request) => this.answer(request) });
    this.url = `http://127.0.0.1:${this.server.port}`;
    return this;
  }

  script(...turns: Step[][]): this {
    this.turns.push(...turns);
    return this;
  }

  stop(): void {
    this.server?.stop(true);
    this.server = null;
  }

  private async answer(request: Request): Promise<Response> {
    // The endpoint's /models discovery (a bodyless GET) is answered with an empty
    // catalogue: the daemon keeps its configured values and the fill has nothing to add.
    if (request.method === 'GET') {
      return new Response(JSON.stringify({ data: [] }), { headers: { 'content-type': 'application/json' } });
    }
    const body = (await request.json()) as { stream?: boolean };
    const turn = this.turns.shift() ?? [{ text: '(the script has no more turns)' }];
    const text = turn.map((step) => ('text' in step ? step.text : '')).join('');
    if (body.stream !== true) {
      return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { headers: { 'content-type': 'application/json' } });
    }
    const encoder = new TextEncoder();
    const chunk = (delta: unknown, finish: string | null = null): Uint8Array =>
      encoder.encode(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`);
    let calls = 0;
    const call = (step: { tool: string; args: unknown }): Uint8Array =>
      chunk({ tool_calls: [{ index: calls, id: `call_${calls++}`, function: { name: step.tool, arguments: JSON.stringify(step.args) } }] });
    const stream = new ReadableStream({
      start(controller) {
        for (const step of turn) {
          if ('text' in step && 'tool' in step) {
            controller.enqueue(chunk({ content: step.text, tool_calls: [{ index: calls, id: `call_${calls++}`, function: { name: step.tool, arguments: JSON.stringify(step.args) } }] }));
          } else if ('text' in step) {
            for (const piece of step.text.match(/.{1,12}/gs) ?? []) controller.enqueue(chunk({ content: piece }));
          } else {
            controller.enqueue(call(step));
          }
        }
        controller.enqueue(chunk({}, calls ? 'tool_calls' : 'stop'));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  }
}

// ─── the daemon and its files ───────────────────────────────────────────────

const ROOT = path.resolve(import.meta.dir, '../../../..');
const SOCKET_NAME = 'flow-assist.sock';

interface Daemon { dir: string; socket: string; proc: ReturnType<typeof Bun.spawn>; err(): string }

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function settleUntil(ok: () => boolean, ms = 20_000): Promise<void> {
  await settleUntilShared(ok, { ms }, "the daemon's reply");
}

// The daemon's own word that it is up — its listening line — before the client knocks. A
// daemon that ended without saying it fails with what it wrote instead of reading as a
// slow turn.
async function listening(daemon: Daemon): Promise<void> {
  const state = await Promise.race([
    settleUntil(() => daemon.err().includes('listening')).then(() => 'up' as const, () => 'timeout' as const),
    daemon.proc.exited.then(() => 'exit' as const),
  ]);
  if (state === 'up') return;
  const why = state === 'exit' ? 'ended before it listened' : 'never said it listened';
  throw new Error(`the daemon ${why}: ${daemon.err().trim() || '(nothing on stderr)'}`);
}

function startDaemon(model: ScriptedModel): Daemon {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-schema-client-')));
  const stateDir = path.join(dir, 'state', 'flow-assist');
  fs.mkdirSync(stateDir, { recursive: true });
  const root = path.join(dir, 'root');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'config.json'), JSON.stringify({
    ai: {
      providers: { default: { default: true, wire: 'openai', baseUrl: model.url, tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } },
      toolLoading: 'all',
    },
    sessions: { dir: path.join(dir, 'sessions') },
    shell: { roots: [root] },
    memory: { file: path.join(dir, 'memory.json') },
    workspace: { dir: path.join(dir, 'workspace') },
  }));
  // `NODE_ENV` production so the child resolves its settings through `XDG_CONFIG_HOME`
  // (under `bun test` the host's state dir is a temp of the test process's own).
  const proc = Bun.spawn(['bun', 'src/cli.ts', 'serve'], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production', XDG_CONFIG_HOME: path.join(dir, 'state'), LLM_TOKEN: 'sk-schema-client-secret-1234' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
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
  const daemon: Daemon = { dir, socket: path.join(stateDir, SOCKET_NAME), proc, err: () => err };
  cleanups.push(async () => {
    proc.kill();
    await proc.exited;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return daemon;
}

// ─── the pin ────────────────────────────────────────────────────────────────

test('a client written from schema.json alone answers a parked y/n over the wire', async () => {
  const model = new ScriptedModel().start();
  cleanups.push(() => model.stop());
  model.script(
    [{ tool: 'run_command', args: { command: 'echo schema-client-ok' } }],
    [{ text: 'the command ran for the schema-only client' }],
  );
  const daemon = startDaemon(model);
  await listening(daemon);

  // Connect; the first frame states the dialect the artifact carries.
  const client = await SchemaClient.connect(daemon.socket);
  cleanups.push(() => client.close());
  await client.hello();
  await client.request('events', {});

  // A message starts the turn; the model's write tool parks a y/n on the daemon.
  const sent = await client.request('send', { id: 'desk', text: 'run it' });
  expect(sent).toMatchObject({ ok: true, accepted: true });
  const ask = await client.event('ask', (event) => event.id === 'desk' && event.kind === 'confirm');
  expect(String(ask.body)).toContain('echo schema-client-ok');

  // The read side names the same wait the event did, in the shape the artifact declares.
  const attached = await client.request('attach', {});
  const desk = (attached.conversations as Json[]).find((conversation) => conversation.id === 'desk');
  expect(desk?.ask).toMatchObject({ kind: 'confirm' });

  // Answer it: the reply says the ask was settled, under the artifact's own fate object.
  const answered = await client.request('answerConfirm', { id: 'desk', ok: true });
  expect(answered).toMatchObject({ ok: true, outcome: { [FATE_TAG.key]: 'applied' } });
  // The applied word is one the artifact names, read back from `AnswerOutcome`.
  expect(members(deref((OK_REPLY.properties as Json).outcome)).some((variant) => accepts(variant, answered.outcome))).toBe(true);

  // The turn goes on after the answer; the client does not have to be told the tool ran,
  // only that the turn ended.
  await client.event('turn-end', (event) => event.id === 'desk');

  // A second answer with nothing waiting is the artifact's `stale`: first submit wins.
  const late = await client.request('answerAsk', { id: 'desk', text: 'too late' });
  expect(late).toMatchObject({ [REPLY_TAG.key]: false, ...(STALE_KEY ? { [STALE_KEY]: true } : {}), outcome: { [FATE_TAG.key]: 'stale' } });

  // The end is read: the session moves to idle and its answer stays.
  const marked = await client.request('markRead', { id: 'desk' });
  expect(marked).toMatchObject({ ok: true });
  const settled = await client.request('attach', {});
  const idle = (settled.conversations as Json[]).find((conversation) => conversation.id === 'desk');
  expect(idle?.status).toBe('idle');

  // The third gap closed: a path word's listing, the verb the `/cd` and shell-mode
  // completers read a directory through. The reply is the completer's own words — a
  // directory keeps its trailing `/` — and the directory they are relative to; a word
  // that walks out of the daemon's `shell.roots` reads no listing out there, and a word
  // the wall refuses goes back as the declaration says: `ok: false`, the refusal in its
  // own words.
  fs.mkdirSync(path.join(daemon.dir, 'root', 'proj', 'src'), { recursive: true });
  fs.writeFileSync(path.join(daemon.dir, 'root', 'proj', 'README.md'), '');
  const listed = await client.request('completePath', { id: 'desk', word: 'p' });
  expect(listed).toMatchObject({ ok: true, candidates: ['proj/'], cwd: path.join(daemon.dir, 'root') });
  const within = await client.request('completePath', { id: 'desk', word: 'proj/' });
  expect(within.candidates).toEqual(['proj/README.md', 'proj/src/']);
  const escaped = await client.request('completePath', { id: 'desk', word: '../../etc/' });
  expect(escaped).toMatchObject({ ok: true, candidates: [] });
  const flagged = await client.request('completePath', { id: 'desk', word: '-rf' });
  expect(flagged).toMatchObject({ ok: false, error: 'completePath: a value is required, not another flag (met "-rf")' });
}, 60_000);
