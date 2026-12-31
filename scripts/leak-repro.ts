// The leak-2 measurement driver: a real `bun src/cli.ts` TUI under a pty, a real
// `bun src/cli.ts serve` daemon beside it, and a scripted model over a real socket —
// a heavy turn driven into a live conversation, with a heap snapshot of the TUI client
// before and after. What it produces is the evidence
// `docs/internal/agents/leak-2-measurement.md` reads:
//
//   bun scripts/leak-repro.ts                     # the run (options below)
//   bun scripts/leak-repro.ts analyze A B         # one snapshot diff, offline
//
//   --turns N        heavy turns to drive (default 2)
//   --calls N        run_command calls per turn, each printing --payload bytes (default 20)
//   --payload N      bytes one call prints (default 300000); a result keeps up to RAW_MAX (1 MiB)
//   --tag NAME       name the run directory carries
//   --keep           keep the run directory (it is always kept; this only says so on the console)
//   --no-journal-walk  the measurement's carrier switch: the journal walk reads its file
//                    on every call and keeps no rows (FLOW_ASSIST_LEAK_NO_JOURNAL_WALK),
//                    so a run beside one without it attributes retention to the walk
//   --children N     the typed turn starts N background workers (a scripted `subagent`
//                    call each); 0 — the plain run
//   --child-calls N  commands of `--payload` bytes each worker runs before it rests (2)
//
// LEAK_REPRO_LOG_SNAPSHOTS=1 in the driver's environment logs the size of each snapshot
// push the daemon sends the wire client (every 50 pushes and the largest so far).
//
// Isolation: every child runs with `XDG_CONFIG_HOME` pointed at a fresh directory of the
// run, so the config, the daemon socket, the sessions and the journals are the run's own
// — nothing of a live flow-assist on this machine is read, written or signalled.
// `NODE_ENV` stays `production` in the children on purpose: under `NODE_ENV=test` every
// process resolves its own per-process temp state dir, and a raised daemon could never
// share its socket with the TUI that raised it.
//
// Snapshots: Bun 1.4's inspector serves `Runtime` alone (no `HeapProfiler` domain), so
// the snapshot is written IN the measured process through `node:v8`
// (`globalThis.__leakSnapshot`, src/assistant/leak-counts.ts) and is a real V8
// `.heapsnapshot`. The counted readings ride beside it (`globalThis.__leakCounts`).
//
// The analyzer in this file reads two such snapshots and reports what grew, by group
// (constructor) and by node, with a retainer path per top grower and a scan for the
// suspects' own field names.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { settleUntil } from '../src/__tests__/helpers/settle-until.ts';
import { SocketBrainClient } from '../src/server/client.ts';
import type { BrainEvent, ConversationInfo } from '../src/server/protocol.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

// ─── small tools ─────────────────────────────────────────────────────────────

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(ok: () => boolean | Promise<boolean>, ms: number, what: string): Promise<void> {
  await settleUntil(ok, { ms }, what);
}

// A child's output into a file as it arrives: a full pipe never holds the child, and a
// failure has its own words to quote.
function drainToFile(stream: ReadableStream<Uint8Array> | null, file: string): void {
  if (!stream) return;
  const reader = stream.getReader();
  const out = fs.openSync(file, 'a');
  void (async () => {
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      fs.writeSync(out, decoder.decode(value));
    }
    fs.closeSync(out);
  })();
}

// The pty a headless run needs: `pty-shim.py` runs the child on a real pty of its own
// (a 120x40 window, the child the session leader so the pty is its controlling terminal)
// and relays both ways over its own stdio — which is a pipe, where a pty provider like
// `script` refuses to start (`tcgetattr` on a socket). Keys go in through its stdin,
// the child's whole stream comes out of its stdout.
const PTY_SHIM = String.raw`
import fcntl, os, pty, select, signal, struct, sys, termios

argv = sys.argv[1:]
if not argv:
    sys.stderr.write('pty-shim: a command is required\n')
    sys.exit(2)
master, slave = pty.openpty()
# The window before the child starts: a TUI reads its size once, at boot.
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
pid = os.fork()
if pid == 0:
    os.setsid()
    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    os.dup2(slave, 0)
    os.dup2(slave, 1)
    os.dup2(slave, 2)
    if slave > 2:
        os.close(slave)
    os.close(master)
    os.execvp(argv[0], argv)
os.close(slave)

def stop(signum, _frame):
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        pass
signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
signal.signal(signal.SIGHUP, stop)

stdin_open = True
while True:
    fds = [master] + ([0] if stdin_open else [])
    try:
        ready, _, _ = select.select(fds, [], [], 1.0)
    except InterruptedError:
        continue
    if master in ready:
        try:
            data = os.read(master, 65536)
        except OSError:
            data = b''
        if not data:
            break
        os.write(sys.stdout.fileno(), data)
    if 0 in ready:
        data = os.read(0, 4096)
        if data:
            try:
                os.write(master, data)
            except OSError:
                stdin_open = False
        else:
            stdin_open = False
    done, status = os.waitpid(pid, os.WNOHANG)
    if done == pid:
        # The child ended: drain what the pty still holds and leave with its fate.
        while True:
            try:
                data = os.read(master, 65536)
            except OSError:
                break
            if not data:
                break
            os.write(sys.stdout.fileno(), data)
        os._exit(os.waitstatus_to_exitcode(status) if hasattr(os, 'waitstatus_to_exitcode') else 0)
try:
    os.kill(pid, signal.SIGTERM)
except OSError:
    pass
os._exit(0)
`;

// A child of this run: its pid, its exit, its pipes, and the pty writer on the TUI's
// `stdin` (`Bun.spawn`'s own handle shape).
interface Proc {
  pid: number;
  exited: Promise<number>;
  stdout: ReadableStream<Uint8Array> | null;
  stderr: ReadableStream<Uint8Array> | null;
  stdin?: { write(data: string): unknown; flush?(): unknown };
  kill(signal?: string): void;
}

// ─── the scripted model, over a real socket ──────────────────────────────────
// One OpenAI-compatible streaming answer per request: the rounds of the heavy turn are
// queued up front — a tool call per round, then the closing text — and a request that
// finds the queue empty ends whatever turn it is in.

type Step = { text: string } | { tool: string; args: unknown };

class StubModel {
  private rounds: Step[][] = [];
  private server: ReturnType<typeof Bun.serve> | null = null;
  // One entry per model request, the count of messages it carried: what the driver reads
  // of a request. The bodies themselves are not kept (a heavy run's sum to gigabytes).
  readonly requests: Array<{ messageCount: number }> = [];
  url = '';
  // A per-request chooser: when set it answers the round for a request instead of the
  // flat queue, which is what lets a parent and its workers take different rounds.
  choose: ((body: { messages: Array<{ role?: string; content?: unknown; tool_calls?: unknown }> }) => Step[]) | null = null;

  constructor(private readonly log: (line: string) => void) {}

  start(): this {
    this.server = Bun.serve({
      port: 0,
      fetch: (req) => this.serve(req),
      error: (e) => this.log(`[model] ${String(e)}`),
    });
    this.url = `http://127.0.0.1:${this.server.port}`;
    return this;
  }

  stop(): void {
    try { this.server?.stop(true); } catch { /* already stopped */ }
    this.server = null;
  }

  // The queue of rounds: one entry is one provider request's whole streamed answer.
  script(rounds: Step[][]): void { this.rounds.push(...rounds); }

  private async serve(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname.endsWith('/models')) {
      return Response.json({ data: [{ id: 'scripted', object: 'model', max_model_len: 200_000 }] });
    }
    const body = (await req.json()) as { messages: unknown[]; stream?: boolean };
    // Only what the harness reads is kept — the driver's own heap must not hold every
    // request's whole history (a heavy run's bodies sum to gigabytes).
    this.requests.push({ messageCount: body.messages.length });
    this.log(`[model] request ${this.requests.length}: ${body.messages.length} messages`);
    const round = (this.choose?.(body) ?? this.rounds.shift()) ?? [{ text: 'The work is done.' }];
    const deltas: Array<Record<string, unknown>> = [];
    let calls = 0;
    for (const step of round) {
      if ('text' in step && 'tool' in step) {
        deltas.push({ content: step.text, tool_calls: [{ index: calls, id: `call_${calls}`, function: { name: step.tool, arguments: JSON.stringify(step.args) } }] });
        calls += 1;
      } else if ('text' in step) {
        for (const piece of step.text.match(/.{1,16}/gs) ?? []) deltas.push({ content: piece });
      } else {
        deltas.push({ tool_calls: [{ index: calls, id: `call_${calls}`, function: { name: step.tool, arguments: JSON.stringify(step.args) } }] });
        calls += 1;
      }
    }
    const finish = calls ? 'tool_calls' : 'stop';
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (const delta of deltas) c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`));
        c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\n`));
        c.enqueue(enc.encode('data: [DONE]\n\n'));
        c.close();
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  }
}

// ─── the CDP side of the measured child ──────────────────────────────────────
// Bun's inspector prints its endpoint on stderr and serves `Runtime` over it. The two
// hooks live on `globalThis` in the child (src/assistant/leak-counts.ts): one reading of
// every counted collection plus the process's heap sizes, and one real `.heapsnapshot`.

class Cdp {
  private ws: WebSocket | null = null;
  private seq = 0;
  private readonly pending = new Map<number, (v: unknown) => void>();

  async connect(wsUrl: string): Promise<void> {
    const ws = new WebSocket(wsUrl);
    this.ws = ws;
    ws.onmessage = (ev: MessageEvent) => {
      const msg = JSON.parse(String(ev.data)) as { id?: number };
      const at = msg.id !== undefined ? this.pending.get(msg.id) : undefined;
      if (at && msg.id !== undefined) { this.pending.delete(msg.id); at(msg); }
    };
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error(`cdp: cannot connect to ${wsUrl}`));
    });
  }

  // One `Runtime.evaluate` — the one method Bun's inspector serves. `returnByValue` is
  // what carries a hook's answer back as data.
  async evaluate(expression: string, timeoutMs = 120_000): Promise<unknown> {
    const ws = this.ws;
    if (!ws) throw new Error('cdp: not connected');
    const id = ++this.seq;
    const answer = new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, (msg) => {
        const m = msg as { result?: { result?: { value?: unknown }; exceptionDetails?: { text: string } }; error?: { message: string } };
        if (m.error) { reject(new Error(`cdp: ${expression.slice(0, 60)} — ${m.error.message}`)); return; }
        if (m.result?.exceptionDetails) { reject(new Error(`cdp: ${expression.slice(0, 60)} — ${m.result.exceptionDetails.text}`)); return; }
        resolve(m.result?.result?.value);
      });
    });
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    // The timer is cleared on every exit: a pending one would hold the program alive long
    // after the run it bounded is over.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const guard = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`cdp: ${expression.slice(0, 60)} — no answer in ${timeoutMs} ms`)), timeoutMs);
    });
    try {
      return await Promise.race([answer, guard]);
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }

  close(): void { try { this.ws?.close(); } catch { /* already gone */ } }
}

// ─── what a reading says ─────────────────────────────────────────────────────
// The shape `__leakCounts()` answers with (`installLeakReading` in the socket client,
// `journalWalkedReading` in the journal walk — src/assistant/leak-counts.ts).

interface Reading {
  label: string;
  at: string;
  pid: number;
  memory: { heapUsed: number; heapTotal: number };
  counts: Record<string, unknown>;
}

async function takeReading(cdp: Cdp, label: string): Promise<Reading> {
  const raw = await cdp.evaluate('globalThis.__leakCounts && globalThis.__leakCounts()', 60_000);
  if (!raw) throw new Error(`reading ${label}: the measured process has no __leakCounts hook (FLOW_ASSIST_LEAK_COUNTS=1 missing?)`);
  return { label, at: new Date().toISOString(), ...(raw as Omit<Reading, 'label' | 'at'>) };
}

// One reading's counts as one line: a collection's rows/bytes where it has them, the
// generic entries/bytes otherwise. The console's summary — `readings.json` carries the
// readings whole.
function countsLine(r: Reading): string {
  return Object.entries(r.counts).map(([name, v]) => {
    const c = v as { entries?: number; bytes?: number; rowsTotal?: number; rowsBytes?: number; walkedBytes?: number; files?: number };
    if (c.rowsBytes !== undefined) return `${name}(${c.rowsTotal} rows, ${c.rowsBytes} B)`;
    if (c.walkedBytes !== undefined) return `${name}(${c.files} files, ${c.walkedBytes} B)`;
    if (c.entries !== undefined) return `${name}(${c.entries} entries, ${c.bytes} B)`;
    return `${name}(${JSON.stringify(c).slice(0, 60)})`;
  }).join(' ');
}

async function takeSnapshot(cdp: Cdp, file: string): Promise<string> {
  const written = await cdp.evaluate(`globalThis.__leakSnapshot(${JSON.stringify(file)})`, 300_000) as string | undefined;
  if (!written || !fs.existsSync(written)) throw new Error(`snapshot: ${file} was not written`);
  return written;
}

// ─── the heap-snapshot analyzer ──────────────────────────────────────────────
// V8's snapshot is one JSON object: `nodes` (stride `node_fields.length`; `to_node` of
// an edge is a byte offset into this array), `edges` (stride `edge_fields.length`) and
// `strings`. What the evidence needs: what grew (a group diff of self sizes, where a
// node's group is its constructor name — the type itself for a string node, whose `name`
// is its content), who holds the biggest new things (a parent walk per top grower), and
// whether the suspects appear as property edges by their own field names.

interface Snapshot {
  snapshot: {
    meta: { node_fields: string[]; node_types: unknown[]; edge_fields: string[]; edge_types: string[] };
    node_count: number;
    edge_count: number;
  };
  nodes: number[];
  edges: number[];
  strings: string[];
}

const loadSnapshot = (file: string): Snapshot => JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;

const nodeStrideOf = (s: Snapshot): number => s.snapshot.meta.node_fields.length;
const edgeStrideOf = (s: Snapshot): number => s.snapshot.meta.edge_fields.length;
const typeNamesOf = (s: Snapshot): string[] => (s.snapshot.meta.node_types[0] as string[]) ?? [];
// The edge kind names are `meta.edge_types[0]` — `meta.edge_types` itself carries the
// field descriptions after the kind list.
const edgeKindsOf = (s: Snapshot): string[] => (s.snapshot.meta.edge_types[0] as string[]) ?? [];
const nodeAt = (s: Snapshot, at: number): { type: string; name: string; id: number; bytes: number; edges: number } => ({
  type: typeNamesOf(s)[s.nodes[at]!] ?? '«unknown»',
  name: s.strings[s.nodes[at + 1]!] ?? '',
  id: s.nodes[at + 2]!,
  bytes: s.nodes[at + 3]!,
  edges: s.nodes[at + 4]!,
});
const groupOf = (n: { type: string; name: string }): string =>
  n.type === 'string' || n.type === 'concatenated string' || n.type === 'sliced string' ? '«string»' : n.name || `«${n.type}»`;

// What a collection would keep: the nodes reachable from the snapshot's roots. A
// `.heapsnapshot` holds garbage too — `writeHeapSnapshot` forces no collection — so a
// growth table that ignores reachability counts objects no one references anymore.
// All edge kinds are followed (a WeakMap's entry links are `weak` edges), which makes
// this an upper bound for liveness, said as that.
function reachableNodes(snap: Snapshot): Set<number> {
  const nStride = nodeStrideOf(snap);
  const eStride = edgeStrideOf(snap);
  const block = new Map<number, number>();
  let acc = 0;
  for (let at = 0; at + nStride <= snap.nodes.length; at += nStride) {
    block.set(at, acc);
    acc += snap.nodes[at + 4]! * eStride;
  }
  const typeNames = typeNamesOf(snap);
  const seen = new Set<number>();
  const queue: number[] = [];
  for (let at = 0; at + nStride <= snap.nodes.length; at += nStride) {
    const name = snap.strings[snap.nodes[at + 1]!] ?? '';
    if (typeNames[snap.nodes[at]!] === 'synthetic' || name === '(GC roots)') {
      if (!seen.has(at)) { seen.add(at); queue.push(at); }
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i]!;
    const start = block.get(at)!;
    for (let j = 0; j < snap.nodes[at + 4]!; j++) {
      const to = snap.edges[start + j * eStride + 2]!;
      if (!seen.has(to)) { seen.add(to); queue.push(to); }
    }
  }
  return seen;
}

function nodeGroups(snap: Snapshot, only?: Set<number>): Map<string, { count: number; bytes: number }> {
  const stride = nodeStrideOf(snap);
  const out = new Map<string, { count: number; bytes: number }>();
  for (let at = 0; at + stride <= snap.nodes.length; at += stride) {
    if (only && !only.has(at)) continue;
    const group = groupOf(nodeAt(snap, at));
    const entry = out.get(group) ?? { count: 0, bytes: 0 };
    entry.count += 1;
    entry.bytes += snap.nodes[at + 3]!;
    out.set(group, entry);
  }
  return out;
}

// The node offset whose edge block a given edge index falls in: the node list carries
// each node's edge count, so one cumulative table answers every edge by binary search.
function ownerTable(snap: Snapshot): (edgeAt: number) => number {
  const nStride = nodeStrideOf(snap);
  const eStride = edgeStrideOf(snap);
  const starts: number[] = [];
  const nodes: number[] = [];
  let acc = 0;
  for (let at = 0; at + nStride <= snap.nodes.length; at += nStride) {
    starts.push(acc);
    nodes.push(at);
    acc += snap.nodes[at + 4]! * eStride;
  }
  return (edgeAt: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= edgeAt) lo = mid;
      else hi = mid - 1;
    }
    return nodes[lo]!;
  };
}

// The parents of the offsets asked for, read in ONE pass over the edges (a full reverse
// graph of a rich heap runs to millions of arrays; only the few nodes the evidence cites
// need theirs). One call per walking level covers every grower at that level.
function parentsOf(snap: Snapshot, wanted: ReadonlySet<number>): Map<number, Array<{ from: number; name: string }>> {
  const eStride = edgeStrideOf(snap);
  const owners = ownerTable(snap);
  const edgeTypes = edgeKindsOf(snap);
  const out = new Map<number, Array<{ from: number; name: string }>>();
  for (const at of wanted) out.set(at, []);
  for (let at = 0; at + eStride <= snap.edges.length; at += eStride) {
    const hits = out.get(snap.edges[at + 2]!);
    if (!hits) continue;
    const kind = edgeTypes[snap.edges[at]!] ?? '?';
    const nameOrIndex = snap.edges[at + 1]!;
    // An element edge names its index; hidden edges carry no name either; everything
    // else's `name_or_index` is a `strings` index.
    const name = kind === 'element' ? `[${nameOrIndex}]` : kind === 'hidden' ? '«hidden»' : snap.strings[nameOrIndex] ?? `«${kind}»`;
    hits.push({ from: owners(at), name });
  }
  return out;
}

// The grower paths up to their roots, level by level (one edge pass per level): at every
// level the most informative parent edge — one named like the transcript's holders
// first, then any named one, then anything that is not an unnamed slot — capped at 10
// levels. A path is evidence as it reads, not a dominator tree.
const HOLDER_NAMES = /rowsById|rowsSeq|draws|screens|messages|rows|parts|views|content|raw|api|journal|loaded|snap|frames|line|text|cache/i;

function pathsToRoots(snap: Snapshot, starts: number[]): string[][] {
  const describe = (offset: number): string => {
    const n = nodeAt(snap, offset);
    return n.type === 'string' ? `"${n.name.slice(0, 48).replace(/\n/g, '\\n')}"` : n.name || `«${n.type}»`;
  };
  const chains = starts.map((offset) => ({ here: offset, seen: new Set<number>([offset]), path: [describe(offset)] }));
  for (let level = 0; level < 10; level++) {
    const wanted = new Set<number>(chains.map((c) => c.here));
    const parents = parentsOf(snap, wanted);
    let moved = false;
    for (const chain of chains) {
      const found = (parents.get(chain.here) ?? []).filter((p) => !chain.seen.has(p.from));
      if (!found.length) continue;
      found.sort((a, b) => {
        const rank = (name: string): number => (HOLDER_NAMES.test(name) ? 0 : name.startsWith('«') ? 2 : 1);
        return rank(a.name) - rank(b.name);
      });
      const next = found[0]!;
      chain.seen.add(next.from);
      chain.path.push(`${next.name} ▸ ${describe(next.from)}`);
      chain.here = next.from;
      moved = true;
    }
    if (!moved) break;
  }
  return chains.map((c) => c.path);
}

// One property name's mentions across the edges of the snapshot: how many edges, and
// which constructors' objects hold them. This ties the heap to the suspects by the
// field name itself (`rowsById`, `draws`, …) — the maps' own sizes live in the counted
// readings.
function propertyScan(snap: Snapshot, wanted: RegExp): Array<{ property: string; count: number; holders: string[] }> {
  const eStride = edgeStrideOf(snap);
  const owners = ownerTable(snap);
  const edgeTypes = edgeKindsOf(snap);
  const found = new Map<string, { count: number; holders: Set<string> }>();
  for (let at = 0; at + eStride <= snap.edges.length; at += eStride) {
    const kind = edgeTypes[snap.edges[at]!] ?? '?';
    if (kind === 'element' || kind === 'hidden' || kind === 'weak') continue;
    const name = snap.strings[snap.edges[at + 1]!] ?? '';
    if (!wanted.test(name)) continue;
    const holder = nodeAt(snap, owners(at));
    const entry = found.get(name) ?? { count: 0, holders: new Set<string>() };
    entry.count += 1;
    entry.holders.add(groupOf(holder));
    found.set(name, entry);
  }
  return [...found.entries()].map(([property, e]) => ({ property, count: e.count, holders: [...e.holders].slice(0, 8) }));
}

function analyze(before: Snapshot, after: Snapshot): string {
  const lines: string[] = [];
  const push = (line = ''): void => { lines.push(line); };
  const mb = (n: number): string => `${(n / (1024 * 1024)).toFixed(2)} MiB`;
  const selfSize = (s: Snapshot, only?: Set<number>): number => {
    const stride = nodeStrideOf(s);
    let sum = 0;
    for (let at = 0; at + stride <= s.nodes.length; at += stride) {
      if (only && !only.has(at)) continue;
      sum += s.nodes[at + 3]!;
    }
    return sum;
  };
  const beforeLive = reachableNodes(before);
  const afterLive = reachableNodes(after);

  push('=== heap totals (sum of node self sizes) ===');
  push(`before: ${before.snapshot.node_count} nodes, ${mb(selfSize(before))}; reachable ${beforeLive.size} nodes, ${mb(selfSize(before, beforeLive))}`);
  push(`after:  ${after.snapshot.node_count} nodes, ${mb(selfSize(after))}; reachable ${afterLive.size} nodes, ${mb(selfSize(after, afterLive))}`);
  push(`diff:   ${after.snapshot.node_count - before.snapshot.node_count} nodes, ${mb(selfSize(after) - selfSize(before))}; reachable ${afterLive.size - beforeLive.size} nodes, ${mb(selfSize(after, afterLive) - selfSize(before, beforeLive))}`);
  push('(a snapshot holds uncaptured garbage as well — `writeHeapSnapshot` forces no collection; the reachable figure is what a collection keeps — an upper bound for liveness as it follows weak edges too, and an undercount for data held only by a WeakMap, whose value links are not in the snapshot\'s edge graph)');

  push();
  push('=== self size by group (constructor), top 20 by growth — all nodes; reachable in the second bytes column ===');
  const gBeforeAll = nodeGroups(before);
  const gBeforeLive = nodeGroups(before, beforeLive);
  const gAfterAll = nodeGroups(after);
  const gAfterLive = nodeGroups(after, afterLive);
  const groups = new Set([...gAfterAll.keys()]);
  const rows = [...groups].map((group) => {
    const aAll = gAfterAll.get(group) ?? { count: 0, bytes: 0 };
    const aLive = gAfterLive.get(group) ?? { count: 0, bytes: 0 };
    const bAll = gBeforeAll.get(group) ?? { count: 0, bytes: 0 };
    const bLive = gBeforeLive.get(group) ?? { count: 0, bytes: 0 };
    return { group, dCount: aAll.count - bAll.count, dBytes: aAll.bytes - bAll.bytes, dLive: aLive.bytes - bLive.bytes };
  }).filter((r) => r.dBytes !== 0 || r.dLive !== 0);
  rows.sort((x, y) => y.dBytes - x.dBytes);
  push(`${'group'.padEnd(26)} ${'nodes +'.padStart(10)} ${'bytes +'.padStart(14)} ${'reachable +'.padStart(14)}`);
  for (const r of rows.slice(0, 20)) push(`${r.group.slice(0, 26).padEnd(26)} ${String(r.dCount).padStart(10)} ${String(r.dBytes).padStart(14)} ${String(r.dLive).padStart(14)}`);

  push();
  push('=== new nodes, top 10 by self size, with their retainer paths (reachable: what a collection keeps) ===');
  // Matched by V8's heap object id (stable for one isolate across its snapshots): the
  // nodes the after-snapshot holds that the before-snapshot did not. A path proves the
  // holder that referenced the node at capture; a WeakMap's VALUE links are not in the
  // snapshot's edge graph (verified at the node: one edge, to its Structure), so a chain
  // held only by one ends at the map's value object.
  const beforeIds = new Set<number>();
  {
    const stride = nodeStrideOf(before);
    for (let at = 2; at < before.nodes.length; at += stride) beforeIds.add(before.nodes[at]!);
  }
  const fresh: Array<{ offset: number; type: string; name: string; bytes: number; id: number }> = [];
  {
    const stride = nodeStrideOf(after);
    for (let at = 0; at + stride <= after.nodes.length; at += stride) {
      const n = nodeAt(after, at);
      if (!beforeIds.has(n.id)) fresh.push({ offset: at, type: n.type, name: n.name, bytes: n.bytes, id: n.id });
    }
  }
  fresh.sort((x, y) => y.bytes - x.bytes);
  const top = fresh.slice(0, 10);
  const paths = pathsToRoots(after, top.map((n) => n.offset));
  top.forEach((n, i) => {
    push(`— ${n.type} ${n.name.slice(0, 60).replace(/\n/g, '\\n')} (${n.bytes} bytes, id ${n.id}, reachable: ${afterLive.has(n.offset) ? 'yes' : 'no'})`);
    for (const step of paths[i] ?? []) push(`    ${step}`);
  });

  push();
  push('=== new strings, top 5 at 64 KiB and over, with their retainer paths ===');
  const bigStrings = fresh.filter((n) => n.type === 'string' && n.bytes >= 64 * 1024).slice(0, 5);
  const stringPaths = pathsToRoots(after, bigStrings.map((n) => n.offset));
  bigStrings.forEach((n, i) => {
    push(`— ${n.bytes} bytes, reachable: ${afterLive.has(n.offset) ? 'yes' : 'no'}: ${n.name.slice(0, 60).replace(/\n/g, '\\n')}…`);
    for (const step of stringPaths[i] ?? []) push(`    ${step}`);
  });

  push();
  push('=== property edges naming the suspects (after-snapshot) ===');
  const scan = propertyScan(after, /^(rowsById|rowsSeq|draws|screens|messages|loadedCache|journalWalked|api|parts|views|raw|content|liveBuf|refs)$/);
  push(`${'property'.padEnd(16)} ${'edges'.padStart(8)}  held by (constructors)`);
  for (const s of scan.sort((a, b) => b.count - a.count)) push(`${s.property.padEnd(16)} ${String(s.count).padStart(8)}  ${s.holders.join(', ')}`);
  return lines.join('\n');
}

// ─── the run ─────────────────────────────────────────────────────────────────

interface Options { turns: number; calls: number; payload: number; tag: string; keep: boolean; noJournalWalk: boolean; children: number; childCalls: number }

function parseOptions(argv: string[]): Options {
  const opts: Options = { turns: 2, calls: 20, payload: 300_000, tag: 'run', keep: false, noJournalWalk: false, children: 0, childCalls: 2 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = (): string => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${arg} needs a value`);
      return v;
    };
    if (arg === '--turns') opts.turns = Number(value());
    else if (arg === '--calls') opts.calls = Number(value());
    else if (arg === '--payload') opts.payload = Number(value());
    else if (arg === '--tag') opts.tag = value();
    else if (arg === '--keep') opts.keep = true;
    // The one-carrier switch: the journal walk keeps no rows (FLOW_ASSIST_LEAK_NO_JOURNAL_WALK).
    else if (arg === '--no-journal-walk') opts.noJournalWalk = true;
    // The child burst: the typed turn starts this many background workers, each one
    // running `--child-calls` commands of `--payload` bytes before it rests.
    else if (arg === '--children') opts.children = Number(value());
    else if (arg === '--child-calls') opts.childCalls = Number(value());
    else throw new Error(`unknown option: ${arg}`);
  }
  if (!(opts.turns >= 1) || !(opts.calls >= 1) || !(opts.payload >= 1)) throw new Error('turns, calls and payload must be positive');
  return opts;
}

async function run(opts: Options): Promise<void> {
  const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), `leak-repro-${opts.tag}-`));
  const stateDir = path.join(runRoot, 'state', 'flow-assist');
  const sessionsDir = path.join(runRoot, 'sessions');
  const rootDir = path.join(runRoot, 'root');
  const snapDir = path.join(runRoot, 'snapshots');
  for (const dir of [stateDir, sessionsDir, rootDir, snapDir]) fs.mkdirSync(dir, { recursive: true });
  const logFile = path.join(runRoot, 'driver.log');
  const log = (line: string): void => { fs.appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`); };
  console.log(`[run] artifacts: ${runRoot}`);

  // The settings the two children share: the scripted model's endpoint (filled below),
  // the run's own sessions, shell roots, memory and workspace. `shell.autoRun` is the
  // person's consent that the model's commands may run without a y/n per command — the
  // driver answers any confirm that still parks, as the person would.
  const configPath = path.join(stateDir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({
    ai: {
      providers: { stub: { default: true, wire: 'openai', baseUrl: '', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default', contextWindow: 200000 } } } },
      toolLoading: 'all',
    },
    sessions: { dir: sessionsDir },
    shell: { roots: [rootDir], autoRun: true },
    memory: { file: path.join(runRoot, 'memory.json') },
    workspace: { dir: path.join(runRoot, 'workspace') },
    agents: { maxAuto: 'all' },
  }, null, 2));

  const model = new StubModel(log).start();
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { ai: { providers: { stub: { baseUrl: string } } } };
  config.ai.providers.stub.baseUrl = model.url;
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));

  // A run started from a model's shell carries the model-shell marker; a measured child
  // that kept it would speak as a model and be refused the person's own `send`.
  delete (process.env as Record<string, string | undefined>).FLOW_ASSIST_MODEL_SHELL;
  const childEnv: Record<string, string> = {
    ...(process.env as Record<string, string>),
    NODE_ENV: 'production',
    XDG_CONFIG_HOME: path.join(runRoot, 'state'),
    LLM_TOKEN: 'sk-leak-repro-stub-token-1234',
    FLOW_ASSIST_LEAK_COUNTS: '1',
    ...(opts.noJournalWalk ? { FLOW_ASSIST_LEAK_NO_JOURNAL_WALK: '1' } : {}),
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
  };
  if (opts.noJournalWalk) console.log('[run] the journal walk keeps no rows (FLOW_ASSIST_LEAK_NO_JOURNAL_WALK=1)');

  const cdpPort = 9300 + (process.pid % 500);
  const daemonErr = path.join(runRoot, 'daemon.err');
  const daemon: Proc = Bun.spawn(['bun', `--inspect=127.0.0.1:${cdpPort + 1}`, 'src/cli.ts', 'serve'], { cwd: ROOT, env: childEnv, stdout: 'pipe', stderr: 'pipe' }) as unknown as Proc;
  drainToFile(daemon.stdout, path.join(runRoot, 'daemon.out'));
  drainToFile(daemon.stderr, daemonErr);
  log(`daemon pid ${daemon.pid}`);

  let ui: Proc | null = null;
  let uiCdp: Cdp | null = null;
  let daemonCdp: Cdp | null = null;
  let client: SocketBrainClient | null = null;
  try {
    await until(() => fs.existsSync(daemonErr) && fs.readFileSync(daemonErr, 'utf8').includes('listening'), 20_000, 'the daemon to say it is listening');

    // The daemon's own inspector: the issue compares what the client grows to against
    // the brain that holds the same conversations — the same readings and snapshots on
    // both sides is what makes the comparison measured. Its endpoint is the same banner,
    // on its stderr.
    const wsPattern = /ws:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]+/;
    await until(() => wsPattern.test(fs.readFileSync(daemonErr, 'utf8')), 20_000, 'the daemon\'s inspector endpoint');
    daemonCdp = new Cdp();
    await daemonCdp.connect(fs.readFileSync(daemonErr, 'utf8').match(wsPattern)![0]!);
    await until(async () => (await daemonCdp!.evaluate('typeof globalThis.__leakCounts', 10_000)) === 'function', 30_000, 'the daemon\'s counted hooks (FLOW_ASSIST_LEAK_COUNTS=1)');

    // The measured child: a real TUI on a real pty (a 120x40 window, the shim's), its
    // inspector on this run's own loopback port. The whole stream comes out of the
    // shim's stdout (drained into `tui.out`), where the inspector endpoint (the child's
    // stderr) lands with it.
    const shimPath = path.join(runRoot, 'pty-shim.py');
    fs.writeFileSync(shimPath, PTY_SHIM);
    const tuiOut = path.join(runRoot, 'tui.out');
    ui = Bun.spawn([
      'python3', shimPath, 'bun', `--inspect=127.0.0.1:${cdpPort}`, 'src/cli.ts',
    ], { cwd: ROOT, env: childEnv, stdout: 'pipe', stderr: 'pipe', stdin: 'pipe' }) as unknown as Proc;
    drainToFile(ui.stdout, tuiOut);
    drainToFile(ui.stderr, path.join(runRoot, 'tui.err'));
    log(`tui pid ${ui.pid}`);

    // The inspector endpoint carries ANSI around it on a pty — the strict pattern above
    // matches the URL alone.
    await until(() => fs.existsSync(tuiOut) && wsPattern.test(fs.readFileSync(tuiOut, 'utf8')), 20_000, 'the TUI\'s inspector endpoint on the pty stream');
    const wsUrl = fs.readFileSync(tuiOut, 'utf8').match(wsPattern)![0]!;
    log(`tui inspector ${wsUrl}`);
    uiCdp = new Cdp();
    await uiCdp.connect(wsUrl);

    // The hooks install when the client is constructed (module import): a TUI that is
    // still starting has none of them yet.
    await until(async () => (await uiCdp!.evaluate('typeof globalThis.__leakCounts', 10_000)) === 'function', 30_000, 'the TUI\'s counted hooks (FLOW_ASSIST_LEAK_COUNTS=1)');

    // The driver's own wire client: it sends as the chat does, answers the y/ns as the
    // person does, and hears the turn's end through the daemon's events.
    client = new SocketBrainClient(path.join(stateDir, 'flow-assist.sock'));
    if (process.env.LEAK_REPRO_LOG_SNAPSHOTS === '1') {
      // The snapshot push carries every child's rows: its size is the allocation the
      // client is handed on every change, so the run says how big one is.
      const proto = Object.getPrototypeOf(client) as { heard: (line: string) => void };
      const orig = proto.heard;
      let n = 0; let max = 0;
      proto.heard = function (line: string) {
        if (line.includes('"push":"snapshot"')) { n++; if (line.length > max) max = line.length; if (n % 50 === 0) log(`[snapshot] ${n} pushes, max ${(max / 1048576).toFixed(1)} MB`); }
        return orig.call(this, line);
      };
    }
    const ends: string[] = [];
    client.events((ev: BrainEvent) => { if (ev.type === 'turn-end') ends.push(new Date().toISOString()); });

    // The heavy turn is scripted up front: every round of every turn is one command
    // answered with `payload` bytes of output (the tool's result keeps up to RAW_MAX as
    // `raw` beside the capped text), then a `todo` add/start/complete for the turn's own
    // item — a completion that carries evidence is what walks the journal
    // (`journalWalked`) — and the closing text. The queue is flat and served in order, so
    // each item's `text` is its own label and needs no predicted id.
    const job = `yes 0123456789abcdef | head -c ${opts.payload}`;
    const rounds: Step[][] = [];
    for (let turn = 0; turn < opts.turns + 1; turn++) {
      const label = `repro-read-${turn + 1}`;
      for (let call = 0; call < opts.calls; call++) rounds.push([{ tool: 'run_command', args: { command: job } }]);
      rounds.push([{ tool: 'todo', args: { action: 'add', items: [{ text: label, source: 'repro measurement turn' }] } }]);
      rounds.push([{ tool: 'todo', args: { action: 'start', text: label } }]);
      rounds.push([{ tool: 'todo', args: { action: 'complete', text: label, evidence: 'call_0' } }]);
      rounds.push([{ text: `Read ${opts.calls} passes of the log and recorded ${label}. Done.` }]);
    }
    model.script(rounds);
    if (opts.children > 0) {
      // A worker's system prompt says it is a background worker; the parent's does not.
      const isWorker = (body: { messages: Array<{ role?: string; content?: unknown }> }): boolean =>
        String(body.messages?.[0]?.content ?? '').startsWith('You are a background worker');
      const countCalls = (body: { messages: Array<{ role?: string; content?: unknown; tool_calls?: unknown }> }, name: string): number =>
        body.messages.reduce((n, m) => n + (Array.isArray(m.tool_calls) ? (m.tool_calls as Array<{ function?: { name?: string } }>).filter((t) => t.function?.name === name).length : 0), 0);
      model.choose = (body) => {
        if (isWorker(body)) {
          const done = body.messages.filter((m) => m.role === 'tool').length;
          return done < opts.childCalls ? [{ tool: 'run_command', args: { command: job } }] : [{ text: 'Worker done.' }];
        }
        const started = countCalls(body, 'subagent');
        if (started < opts.children) return [{ tool: 'subagent', args: { task: `burst child ${started + 1}`, label: `burst-${started + 1}` } }];
        const ran = countCalls(body, 'run_command');
        if (ran < opts.calls) return [{ tool: 'run_command', args: { command: job } }];
        return [{ text: `Started ${opts.children} workers and read ${opts.calls} passes. Done.` }];
      };
    }

    // ── before ──
    // 2 s for the boot to settle (the chat attaches, the first screen is drawn), then the
    // reading waits for the client to be there at all.
    await sleep(2_000);
    await until(async () => Object.keys((await takeReading(uiCdp!, 'probe')).counts).some((k) => k.includes('transcript')), 30_000, 'the TUI\'s transcript reading');
    const before = await takeReading(uiCdp, 'before-turn');
    const daemonBefore = await takeReading(daemonCdp, 'before-turn');
    const snapBefore = await takeSnapshot(uiCdp, path.join(snapDir, 'client-before.heapsnapshot'));
    const daemonSnapBefore = await takeSnapshot(daemonCdp, path.join(snapDir, 'daemon-before.heapsnapshot'));
    console.log(`[run] before: client heapUsed ${(before.memory.heapUsed / 1048576).toFixed(1)} MiB, daemon ${(daemonBefore.memory.heapUsed / 1048576).toFixed(1)} MiB → ${snapBefore}`);

    // ── the turn ──
    // First through the TUI's own field, where a person types it. The start screen takes
    // `F` (the chat) before the field hears anything; then one prompt and Enter — the
    // same keys a person types. The typed turn is REQUIRED: a run whose keys do not reach
    // the chat measures a client that never opened a conversation, and that is not what
    // this run is about — it fails rather than quietly drive everything over the wire.
    let typed = true;
    try {
      ui.stdin?.write('F');
      ui.stdin?.flush?.();
      await sleep(800);
      ui.stdin?.write('Read the log, one pass at a time.\r');
      ui.stdin?.flush?.();
      await until(() => model.requests.length > 0, 10_000, 'the typed prompt to reach the model');
    } catch (e) {
      typed = false;
      log(`typed prompt failed: ${(e as Error).message}`);
      throw new Error(`the typed turn did not start (${(e as Error).message}) — the run's turn must go through the TUI's field, so this run fails instead of measuring something else`);
    }
    // The wire's turns go to one conversation of their own, made whole here — the typed
    // prompt's turn is whatever chat the TUI's field opened. A turn is sent only after
    // everything before it ended (a send into a working conversation is refused), and
    // every y/n the model's commands park is answered here as the person answers it.
    // Every turn ends once, whichever channel it started on.
    const settleTurns = async (target: number): Promise<void> => {
      const deadline = Date.now() + 20 * 60_000;
      while (ends.length < target) {
        if (Date.now() > deadline) throw new Error(`the turns did not end in time (${ends.length}/${target} ends seen)`);
        for (const c of client!.snapshot().conversations as ConversationInfo[]) {
          if (c.ask?.kind === 'confirm') {
            log(`answering confirm in ${c.id}: ${c.ask.body.slice(0, 80)}`);
            await client!.answerConfirm(c.id, true).catch(() => undefined);
          }
          // A worker's y/n rides the watch's children, scoped to its node.
          for (const child of (c.snap?.children ?? []) as Array<{ node: string; ask?: { kind: string; body: string; identity?: { askId?: string }; request?: { identity?: { askId?: string } } } }>) {
            if (child.ask?.kind !== 'confirm') continue;
            const askId = child.ask.identity?.askId ?? child.ask.request?.identity?.askId;
            log(`answering child confirm in ${c.id}/${child.node}: ${child.ask.body.slice(0, 60)}`);
            await client!.answerConfirm(c.id, true, { node: child.node, ...(askId ? { askId } : {}) }).catch(() => undefined);
          }
        }
        await sleep(250);
      }
    };
    const wireTurns = opts.turns;
    const { id: wireId } = await client.newSession();
    for (let turn = 0; turn < wireTurns; turn++) {
      const text = `Read the log again, one pass at a time — turn ${turn + 1}.`;
      if (!(await client.send(wireId, text))) throw new Error(`send: the daemon did not take "${text}"`);
      await settleTurns((typed ? 1 : 0) + turn + 1);
    }
    await settleTurns(opts.turns + 1);
    await sleep(3_000); // the turn's end coalesces its save; the mirror settles

    // ── after ──
    const after = await takeReading(uiCdp, 'after-turn');
    const daemonAfter = await takeReading(daemonCdp, 'after-turn');
    const snapAfter = await takeSnapshot(uiCdp, path.join(snapDir, 'client-after.heapsnapshot'));
    const daemonSnapAfter = await takeSnapshot(daemonCdp, path.join(snapDir, 'daemon-after.heapsnapshot'));
    console.log(`[run] after:  client heapUsed ${(after.memory.heapUsed / 1048576).toFixed(1)} MiB, daemon ${(daemonAfter.memory.heapUsed / 1048576).toFixed(1)} MiB → ${snapAfter}`);
    console.log(`[run] model requests: ${model.requests.length}, turn ends: ${ends.length}, typed prompt: ${typed}`);

    fs.writeFileSync(path.join(runRoot, 'readings.json'), JSON.stringify({
      runRoot,
      options: opts,
      typed,
      modelRequests: model.requests.length,
      turnEnds: ends,
      readings: { client: { before, after }, daemon: { before: daemonBefore, after: daemonAfter } },
      snapshots: {
        client: { before: snapBefore, after: snapAfter },
        daemon: { before: daemonSnapBefore, after: daemonSnapAfter },
      },
    }, null, 2));

    for (const [who, pair] of [['client', [snapBefore, snapAfter] as const], ['daemon', [daemonSnapBefore, daemonSnapAfter] as const]] as const) {
      const analysis = analyze(loadSnapshot(pair[0]), loadSnapshot(pair[1]));
      fs.writeFileSync(path.join(runRoot, `analysis-${who}.txt`), analysis);
      console.log(`[run] analysis (${who}):\n${analysis}`);
    }
    console.log(`[run] readings: ${path.join(runRoot, 'readings.json')}`);
    console.log(`[run] counted, after the turn: ` + countsLine(after) + ' | daemon: ' + countsLine(daemonAfter));

    if (opts.keep) console.log(`[run] artifacts kept under ${runRoot}`);
  } finally {
    try { client?.closeConnection(); } catch { /* already closed */ }
    uiCdp?.close();
    daemonCdp?.close();
    // Everything below is a process THIS run started. The pty child leaves by its own
    // exit keys first (Ctrl+C twice is the chat's quit), then the daemon's one ordered
    // shutdown, then the stub server.
    if (ui) {
      try { ui.stdin?.write('\x03\x03'); ui.stdin?.flush?.(); } catch { /* a pipe that is gone */ }
      await sleep(500);
      try { ui.kill('SIGTERM'); } catch { /* already gone */ }
      try { await Promise.race([ui.exited, sleep(2_000)]); } catch { /* already gone */ }
      try { ui.kill('SIGKILL'); } catch { /* already gone */ }
    }
    try { daemon.kill('SIGTERM'); } catch { /* already gone */ }
    try { await Promise.race([daemon.exited, sleep(3_000)]); } catch { /* already gone */ }
    try { daemon.kill('SIGKILL'); } catch { /* already gone */ }
    model.stop();
  }
}

// ─── entry ───────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
if (argv[0] === 'analyze') {
  const [before, after] = argv.slice(1);
  if (!before || !after) {
    console.error('usage: bun scripts/leak-repro.ts analyze <before.heapsnapshot> <after.heapsnapshot>');
    process.exit(2);
  }
  console.log(analyze(loadSnapshot(before), loadSnapshot(after)));
} else {
  run(parseOptions(argv)).catch((e) => {
    console.error(`leak-repro: ${(e as Error).message}`);
    process.exitCode = 1;
  });
}
