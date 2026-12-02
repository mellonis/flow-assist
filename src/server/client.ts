// The brain client over a daemon's unix socket (`flow-assist serve`, ./daemon.ts): the
// same surface as the in-process client (`./local.ts`), spoken as JSON lines. The read
// side belongs to the daemon: it pushes a snapshot when the list changes and an event
// when a conversation works. A dropped connection is retried with a bounded backoff, and
// every reconnect asks again for what it missed — the read side is stateless, so
// `snapshot()` answers from the last snapshot the daemon sent.
//
// The wire itself is `./protocol.ts` (the request/reply/push frames): a verb added later
// is one more `op`, so both ends grow without a version.
import fs from 'node:fs';
import { LineSplitter } from '@flow-assist/remote';
import type { BrainClient, BrainEvent, BrainSnapshot } from './protocol.js';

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

export class SocketBrainClient implements BrainClient {
  private conn: ClientSocket | null = null;
  // Outbound frames not yet taken by the kernel. `partial` is set by a short write: that
  // frame is half on the wire and half here, and no connection can continue what another
  // one began — `dropped` discards it. At-most-once per connection: a frame handed to
  // `write` goes out of here as it is sent, so a frame written into a connection that
  // then dies is LOST for good (a verb answers at acceptance, not at an ack) — the
  // hardening for later is an idempotent request id on the wire. A frame that never
  // started waits here and goes out whole on the next connection.
  //
  // A `handshake` frame (the connection's own `subscribe`/`events`/`snapshot`) is not a
  // verb and is not kept across a drop: every connection asks for what the read side
  // needs of its own, ahead of whatever was queued while the client was down.
  private queue: Array<{ bytes: Uint8Array; partial: boolean; handshake: boolean }> = [];
  private retry: ReturnType<typeof setTimeout> | null = null;
  private delay = RETRY_MIN_MS;
  private seq = 0;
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

  // ── the write side
  send(id: string, text: string, opts?: { steered?: boolean; fromInbox?: boolean; skill?: { id: string; source: string; path: string; hash: string; framed: string } }): Promise<void> {
    this.write({ op: 'send', id, text, ...(opts ? { opts } : {}) });
    return Promise.resolve();
  }

  stop(id: string, key: string): void { this.write({ op: 'stop', id, key }); }
  answerConfirm(id: string, ok: boolean): void { this.write({ op: 'answerConfirm', id, ok }); }
  answerAsk(id: string, text: string): void { this.write({ op: 'answerAsk', id, text }); }
  enqueue(id: string, text: string): void { this.write({ op: 'enqueue', id, text }); }

  // Ends the connection for good — a TUI closing, a test finishing. The interface has no
  // such verb (a client disappears the way a process does); this one lets a caller be
  // tidy about it.
  close(): void {
    this.ending = true;
    if (this.retry) { clearTimeout(this.retry); this.retry = null; }
    this.queue.length = 0;
    const conn = this.conn;
    this.conn = null;
    conn?.end();
  }

  // ── the connection
  private open(): void {
    if (this.ending) return;
    this.connect({ unix: this.socketPath, socket: {
      open: () => {},
      data: (_s, d) => this.splitter.feed(this.decoder.decode(d, { stream: true })),
      drain: () => this.flush(),
      close: () => this.dropped(),
      error: () => this.dropped(),
    } }).then((conn) => {
      if (this.ending) { conn.end(); return; }
      conn.unref?.();
      this.conn = conn;
      this.delay = RETRY_MIN_MS;
      // The subscription is the connection's own: the daemon pushes snapshots and events
      // to it, and re-asks the snapshot first, so a reconnect has what it missed — ahead
      // of whatever was queued while the connection was down.
      this.queue.unshift(
        { bytes: Buffer.from(`${JSON.stringify({ op: 'subscribe' })}\n`), partial: false, handshake: true },
        { bytes: Buffer.from(`${JSON.stringify({ op: 'events' })}\n`), partial: false, handshake: true },
        { bytes: Buffer.from(`${JSON.stringify({ n: ++this.seq, op: 'snapshot' })}\n`), partial: false, handshake: true },
      );
      this.flush();
    }, () => this.dropped());
  }

  private dropped(): void {
    this.conn = null;
    // A half-written frame is not a frame: the next connection carries whole lines only,
    // so the rest of it dies here rather than reaching a daemon as a fragment it would
    // refuse. Frames never begun are kept; a handshake frame goes with its connection.
    this.queue = this.queue.filter((frame) => !frame.partial && !frame.handshake);
    if (this.ending) return;
    if (this.retry) return;
    const retry = setTimeout(() => { this.retry = null; this.open(); }, this.delay);
    (retry as unknown as { unref?(): void }).unref?.();
    this.retry = retry;
    this.delay = Math.min(this.delay * 2, RETRY_MAX_MS);
  }

  private write(frame: Record<string, unknown>): void {
    if (this.ending) return;
    this.queue.push({ bytes: Buffer.from(`${JSON.stringify(frame)}\n`), partial: false, handshake: false });
    this.flush();
  }

  private flush(): void {
    while (!this.ending && this.conn && this.queue.length) {
      const head = this.queue[0]!;
      const n = this.conn.write(head.bytes);
      if (n >= head.bytes.length) { this.queue.shift(); continue; }
      if (n > 0) { head.bytes = head.bytes.subarray(n); head.partial = true; }
      return;
    }
  }

  // ── what the daemon says
  private heard(line: string): void {
    let frame: { push?: string; snapshot?: BrainSnapshot; event?: BrainEvent; n?: number; ok?: boolean };
    try { frame = JSON.parse(line) as typeof frame; } catch { return; }
    if (frame.push === 'snapshot' && frame.snapshot) { this.snap = frame.snapshot; this.tell(); return; }
    if (frame.push === 'event' && frame.event) {
      for (const fn of [...this.eventListeners]) {
        try { fn(frame.event); } catch { /* a listener is never fatal */ }
      }
      return;
    }
    // The answer to the snapshot request: the read side's first state.
    if (frame.ok === true && frame.snapshot) { this.snap = frame.snapshot; this.tell(); }
  }

  private tell(): void {
    for (const fn of [...this.readListeners]) {
      try { fn(); } catch { /* a listener is never fatal */ }
    }
  }
}
