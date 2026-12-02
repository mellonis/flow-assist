// The brain client over a daemon's unix socket (`flow-assist serve`, ./daemon.ts): the
// same surface as the in-process client (`./local.ts`), spoken as JSON lines. The read
// side belongs to the daemon: it pushes a snapshot when the list changes and an event
// when a conversation works. A dropped connection is retried with a bounded backoff, and
// every reconnect asks again for what it missed — the read side is stateless, so
// `snapshot()` answers from the last snapshot the daemon sent and `attach()` asks the
// brain for the conversations and the rows a client that was away needs.
//
// The wire itself is `./protocol.ts` (the request/reply/push frames): a verb added later
// is one more `op`, so both ends grow without a version.
import fs from 'node:fs';
import { LineSplitter } from '@flow-assist/remote';
import type { Attached, BrainClient, BrainEvent, BrainSnapshot, ConversationInfo, RowData } from './protocol.js';

// Bun's unix-connect API — the one call this file needs; its full type definitions are
// not part of the typecheck (the same convention as `src/remote/transport-socket.ts`).
declare const Bun: {
  connect(opts: {
    unix: string;
    socket: { data(socket: unknown, data: Uint8Array): void; open(): void; close(): void; error(socket: unknown, error: Error): void; drain(): void };
  }): Promise<{ write(chunk: Uint8Array): number; end(): void; unref?(): void }>;
};

// How long a reconnect waits: the first retry at once, then doubling to the cap. Bounded
// so a daemon that went away is not hammered and one that comes back is noticed quickly.
export const RETRY_MIN_MS = 100;
export const RETRY_MAX_MS = 2_000;

// What a connection gives the client, and the callbacks it is handed. The seam a test
// replaces with a scripted connection (`SocketBrainClient`'s second argument).
export interface ClientSocket { write(chunk: Uint8Array): number; end(): void; unref?(): void }
export interface ClientHandlers {
  data(socket: unknown, data: Uint8Array): void;
  open(): void;
  close(): void;
  error(socket: unknown, error: Error): void;
  drain(): void;
}
export type ConnectFn = (opts: { unix: string; socket: ClientHandlers }) => Promise<ClientSocket>;
const bunConnect: ConnectFn = (opts) => Bun.connect(opts);

const emptySnapshot = (): BrainSnapshot => ({ conversations: [] });

// Whether a daemon answers on `socketPath` right now. A live listener accepts the probe;
// a stale file (or no file at all) refuses it.
export async function daemonAnswers(socketPath: string): Promise<boolean> {
  if (!fs.existsSync(socketPath)) return false;
  try {
    const probe = await Bun.connect({ unix: socketPath, socket: { data() {}, open() {}, close() {}, error() {}, drain() {} } });
    probe.end();
    return true;
  } catch { return false; }
}

// One outbound frame and how much of it the connection took. `n` is the request number a
// reply is matched by (a read's, or the handshake snapshot's).
interface Frame { bytes: Uint8Array; sent: number; handshake: boolean; n?: number }

const frame = (body: Record<string, unknown>, opts: { handshake?: boolean } = {}): Frame => ({
  bytes: Buffer.from(`${JSON.stringify(body)}\n`),
  sent: 0,
  handshake: opts.handshake === true,
  ...(typeof body.n === 'number' ? { n: body.n } : {}),
});

export class SocketBrainClient implements BrainClient {
  private conn: ClientSocket | null = null;
  // Outbound frames not yet taken by the kernel. `sent` says how much of a frame the
  // connection took: a frame half on the wire cannot be continued by another connection,
  // and no verb can be repeated for it (a verb answers at acceptance, not at an ack) — the
  // hardening for later is an idempotent request id on the wire. A frame that never
  // started waits here and goes out whole on the next connection.
  //
  // A `handshake` frame (the connection's own `subscribe`/`events`/`snapshot`) is not a
  // verb and is not kept across a drop: every connection asks for what the read side
  // needs of its own, ahead of whatever was queued while the client was down.
  private queue: Frame[] = [];
  // The reads whose answers callers wait for, by request number. An `attach` is a READ:
  // its answer belongs to the brain, not to the connection that carried the ask, so every
  // connection asks again for what is still wanted.
  private readonly pending = new Map<number, { body: Record<string, unknown>; resolve: (a: Attached) => void; reject: (e: Error) => void }>();
  private retry: ReturnType<typeof setTimeout> | null = null;
  private delay = RETRY_MIN_MS;
  private seq = 0;
  // Which connection is the live one: a close or an error from a superseded connection
  // says nothing about the one that replaced it.
  private generation = 0;
  private ending = false;
  private snap: BrainSnapshot = emptySnapshot();
  private readonly readListeners = new Set<() => void>();
  private readonly eventListeners = new Set<(ev: BrainEvent) => void>();
  private readonly splitter = new LineSplitter((line) => this.heard(line));
  private readonly decoder = new TextDecoder();

  constructor(private readonly socketPath: string, private readonly connect: ConnectFn = bunConnect) {
    this.open();
  }

  // ── the read side
  // The last snapshot the daemon sent — the same object until something drawn in it
  // moves, as `useSyncExternalStore` needs.
  snapshot(): BrainSnapshot { return this.snap; }

  subscribe(fn: () => void): () => void {
    this.readListeners.add(fn);
    return () => { this.readListeners.delete(fn); };
  }

  events(fn: (ev: BrainEvent) => void): () => void {
    this.eventListeners.add(fn);
    return () => { this.eventListeners.delete(fn); };
  }

  // The daemon's answer, asked again: a read never dropped, so a reconnect carries it to
  // the next connection and the caller gets what the brain holds now, not what was last
  // pushed to this process. The snapshot the client holds moves with it.
  attach(): Promise<Attached> {
    if (this.ending) return Promise.reject(new Error('the daemon client is closed'));
    return new Promise<Attached>((resolve, reject) => {
      const n = ++this.seq;
      const body = { n, op: 'attach' };
      this.pending.set(n, { body, resolve, reject });
      this.push(body);
    });
  }

  // ── the write side
  send(id: string, text: string, opts?: { steered?: boolean; fromInbox?: boolean; skill?: { id: string; source: string; path: string; hash: string; framed: string } }): Promise<void> {
    this.push({ op: 'send', id, text, ...(opts ? { opts } : {}) });
    return Promise.resolve();
  }

  stop(id: string, key: string): void { this.push({ op: 'stop', id, key }); }
  answerConfirm(id: string, ok: boolean): void { this.push({ op: 'answerConfirm', id, ok }); }
  answerAsk(id: string, text: string): void { this.push({ op: 'answerAsk', id, text }); }
  enqueue(id: string, text: string): void { this.push({ op: 'enqueue', id, text }); }

  // Ends the connection for good — a TUI closing, a test finishing. The interface has no
  // such verb (a client disappears the way a process does); this one lets a caller be
  // tidy about it.
  close(): void {
    this.ending = true;
    if (this.retry) { clearTimeout(this.retry); this.retry = null; }
    this.queue.length = 0;
    // A read still waiting has no daemon to answer it: say so instead of leaving the
    // caller's promise waiting on a connection this client will not open again.
    for (const [, waiting] of this.pending) waiting.reject(new Error('the daemon client is closed'));
    this.pending.clear();
    const conn = this.conn;
    this.conn = null;
    conn?.end();
  }

  // ── the connection
  private open(): void {
    if (this.ending) return;
    const gen = ++this.generation;
    this.connect({ unix: this.socketPath, socket: {
      open: () => {},
      data: (_s, d) => this.splitter.feed(this.decoder.decode(d, { stream: true })),
      drain: () => this.flush(),
      close: () => this.dropped(gen),
      error: () => this.dropped(gen),
    } }).then((conn) => {
      if (this.ending || gen !== this.generation) { conn.end(); return; }
      conn.unref?.();
      this.conn = conn;
      this.delay = RETRY_MIN_MS;
      // The subscription is the connection's own: the daemon pushes snapshots and events
      // to it, and re-asks the snapshot first, so a reconnect has what it missed — ahead
      // of whatever was queued while the connection was down.
      this.queue.unshift(
        frame({ op: 'subscribe' }, { handshake: true }),
        frame({ op: 'events' }, { handshake: true }),
        frame({ n: ++this.seq, op: 'snapshot' }, { handshake: true }),
      );
      // A read whose answer is still wanted goes out on this connection too, whatever the
      // last one took of it: the answer is the brain's, asked again. One already waiting in
      // the queue is not asked twice.
      const queued = new Set(this.queue.map((f) => f.n));
      for (const [n, waiting] of this.pending) if (!queued.has(n)) this.queue.push(frame(waiting.body));
      this.flush();
    }, () => this.dropped(gen));
  }

  // A connection's own word: one a newer connection superseded says nothing.
  private dropped(gen: number): void {
    if (gen !== this.generation) return;
    this.conn = null;
    // A half-written verb is not a verb: the next connection carries whole lines only, so
    // the rest of it dies here rather than reaching a daemon as a fragment it would
    // refuse. Frames never begun are kept; a handshake frame goes with its connection. A
    // read still waiting for its answer is asked again by `open` — never kept here as
    // well, which would ask twice.
    this.queue = this.queue.filter((f) => !f.handshake && f.sent === 0 && (f.n === undefined || !this.pending.has(f.n)));
    for (const f of this.queue) f.sent = 0;
    if (this.ending) return;
    if (this.retry) return;
    const retry = setTimeout(() => { this.retry = null; this.open(); }, this.delay);
    (retry as unknown as { unref?(): void }).unref?.();
    this.retry = retry;
    this.delay = Math.min(this.delay * 2, RETRY_MAX_MS);
  }

  private push(body: Record<string, unknown>, opts: { handshake?: boolean } = {}): void {
    if (this.ending) return;
    this.queue.push(frame(body, opts));
    this.flush();
  }

  private flush(): void {
    while (!this.ending && this.conn && this.queue.length) {
      const head = this.queue[0]!;
      const n = this.conn.write(head.sent > 0 ? head.bytes.subarray(head.sent) : head.bytes);
      head.sent += n;
      if (head.sent >= head.bytes.length) { this.queue.shift(); continue; }
      return;
    }
  }

  // ── what the daemon says
  private heard(line: string): void {
    let got: {
      push?: string; snapshot?: BrainSnapshot; event?: BrainEvent;
      n?: number; ok?: boolean; error?: string; conversations?: ConversationInfo[]; rows?: Array<{ id: string; rows: RowData[] }>;
    };
    try { got = JSON.parse(line) as typeof got; } catch { return; }
    if (got.push === 'snapshot' && got.snapshot) { this.snap = got.snapshot; this.tell(); return; }
    if (got.push === 'event' && got.event) {
      for (const fn of [...this.eventListeners]) {
        try { fn(got.event); } catch { /* a listener is never fatal */ }
      }
      return;
    }
    // The answer to a request a caller waits for: the daemon answers each `n` once.
    const waiting = got.n !== undefined ? this.pending.get(got.n) : undefined;
    if (waiting) {
      this.pending.delete(got.n!);
      if (got.ok === true) {
        const attached: Attached = { conversations: got.conversations ?? [], rows: got.rows ?? [] };
        this.snap = { conversations: attached.conversations };
        this.tell();
        waiting.resolve(attached);
      } else {
        waiting.reject(new Error(got.error ?? 'the daemon refused the request'));
      }
      return;
    }
    // The answer to the snapshot request: the read side's first state.
    if (got.ok === true && got.snapshot) { this.snap = got.snapshot; this.tell(); }
  }

  private tell(): void {
    for (const fn of [...this.readListeners]) {
      try { fn(); } catch { /* a listener is never fatal */ }
    }
  }
}
