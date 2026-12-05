// The shared-server mode of a remote plugin transport: one process, several hosts.
// Each connection is a client of its own — its own `hello`, own protocol state, and
// its own line stream — handled by `onConnection`, which resolves once that client
// is done (its `shutdown` answered, or the connection gone — the `PeerIo`'s
// `onClose`; the handler's business); what the injected
// handler holds outside a single connection is what every client shares. The server
// listens on the unix socket path the host passes and exits on its own `idleMs` after
// its last client leaves: the value the FIRST hello carried, kept for the process's
// life (a later host's number is not a change of mind, and the server is not one
// host's to reconfigure). The idle timer is armed from the moment the server starts
// listening, at `defaultIdleMs` — a host that starts this process and never manages
// to connect leaves no orphan behind. A path already served by a live process is
// refused outright rather than stolen: only a stale file (nothing answers it) is
// replaced — probed and unlinked here with nothing holding the path in between, so
// two `serveConnections` racing the same fresh path can both pass the probe; closing
// that window is the host's job (a start lock, taken before either ever calls in).
// A server started by hand runs the same code and lives the same way; the socket is
// never the host's to kill — this process ends itself, on its own idle timer or on
// SIGTERM/SIGINT. Listening for a signal takes away its default of ending the process,
// so after its cleanup the server removes its own listeners and raises the signal
// again when no other listener is left — the process ends by it even while something
// else of the author's (a timer, a connection) holds the event loop. On idle it only
// resolves: ending the process then is the caller's (`runPlugin` exits). `opts.signal`
// stops it the same way without any signal at all (a test's own stop).
import fs from 'node:fs';
import { LineSplitter } from './codec.js';
import type { PeerIo } from './peer.js';

export interface ServeOpts { defaultIdleMs?: number; onListening?: () => void; signal?: AbortSignal }

// How long a finished connection waits for its queued bytes to be read before it is
// ended anyway.
const END_DRAIN_MS = 5_000;

interface Client { feed: (chunk: Uint8Array) => void; flush: () => void; leave: () => void }

// Bun's unix socket API — the two calls this file needs; its full type definitions
// are not part of the typecheck (the same convention as `src/loader/compat.ts`'s
// `Bun.semver` declaration).
declare const Bun: {
  listen(opts: {
    unix: string;
    socket: {
      open(socket: BunSocket): void;
      data(socket: BunSocket, data: Uint8Array): void;
      close(socket: BunSocket): void;
      error(socket: BunSocket, error: Error): void;
      drain(socket: BunSocket): void;
    };
  }): { stop(force?: boolean): void };
  connect(opts: {
    unix: string;
    socket: { open(): void; data(): void; close(): void; error(): void };
  }): Promise<{ end(): void }>;
};
interface BunSocket { data: Client | undefined; write(chunk: Uint8Array): number; end(): void }

// Whether some other process already answers `socketPath` — a live server accepts
// the probe connection, a stale file (or no file at all) refuses it.
async function isServed(socketPath: string): Promise<boolean> {
  try {
    const probe = await Bun.connect({ unix: socketPath, socket: { open() {}, data() {}, close() {}, error() {} } });
    probe.end();
    return true;
  } catch {
    return false;
  }
}

export async function serveConnections(onConnection: (io: PeerIo) => Promise<void>, socketPath: string, opts: ServeOpts = {}): Promise<void> {
  if (!socketPath) throw new Error('serveConnections needs the socket path');
  if (await isServed(socketPath)) throw new Error(`${socketPath} is already served`);
  try { fs.unlinkSync(socketPath); } catch { /* nothing stale to remove */ }
  let idleMs: number | null = null;
  let clients = 0;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let finished = false;

  return new Promise<void>((done) => {
    // The listening socket is the server's face: once the file exists a host may start
    // stopping it, so the signal listeners go in BEFORE `Bun.listen` creates it. A
    // signal in that window must unlink the socket and end the process by it, never
    // fall to the default and leave the file behind.
    let server: ReturnType<typeof Bun.listen> | null = null;
    const finish = (sig?: 'SIGTERM' | 'SIGINT') => {
      if (finished) return;
      finished = true;
      if (idle) clearTimeout(idle);
      process.removeListener('SIGTERM', onSigterm);
      process.removeListener('SIGINT', onSigint);
      opts.signal?.removeEventListener('abort', onAbort);
      try { server?.stop(true); } catch { /* already gone */ }
      try { fs.unlinkSync(socketPath); } catch { /* already gone */ }
      done();
      if (sig && process.listenerCount(sig) === 0) process.kill(process.pid, sig);
    };
    const onSigterm = () => finish('SIGTERM');
    const onSigint = () => finish('SIGINT');
    const onAbort = () => finish();
    process.on('SIGTERM', onSigterm);
    process.on('SIGINT', onSigint);
    opts.signal?.addEventListener('abort', onAbort);
    const armIdle = () => {
      // `finish` already ran (a signal, or an earlier idle firing) — closing the
      // remaining sockets it owns must not schedule a fresh timer behind it.
      if (finished) return;
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => finish(), idleMs ?? opts.defaultIdleMs ?? 60_000);
    };
    try { server = Bun.listen({
        unix: socketPath,
        socket: {
          open(conn) {
            clients++;
            if (idle) { clearTimeout(idle); idle = null; }
            const lines: Array<(l: string) => void> = [];
            // One streaming decoder per connection: a character split across two chunks
            // is completed by the next one rather than read as two broken halves.
            const decoder = new TextDecoder();
            // Bun's socket `write` takes only what fits in the kernel's buffer and returns
            // how many bytes that was — the rest is not kept anywhere. So lines go out
            // through a queue of bytes: whatever does not fit waits for `drain`, a line
            // sent while anything waits joins the back, and nothing is sent after close.
            const queue: Uint8Array[] = [];
            let gone = false;
            // Set once the handler is done: the connection ends when the queue is empty —
            // its last answer (`shutdown`'s) may sit behind a large frame — or after
            // `END_DRAIN_MS`, so a host that stops reading cannot hold it open forever.
            let ending: ReturnType<typeof setTimeout> | null = null;
            const end = () => { if (ending) clearTimeout(ending); ending = null; conn.end(); };
            const flush = () => {
              while (!gone && queue.length) {
                const head = queue[0]!;
                const n = conn.write(head);
                if (n >= head.length) { queue.shift(); continue; }
                if (n > 0) queue[0] = head.subarray(n);
                return;
              }
              if (ending && !gone) end();
            };
            const splitter = new LineSplitter((raw) => {
              // The first hello's idleMs is the server's, kept for the process's life.
              if (idleMs === null) {
                try {
                  const m = JSON.parse(raw) as { method?: string; params?: { idleMs?: unknown } };
                  if (m.method === 'hello' && typeof m.params?.idleMs === 'number') idleMs = m.params.idleMs;
                } catch { /* not a hello line */ }
              }
              lines.forEach((f) => f(raw));
            });
            // `onClose` reports the client gone — with or without its `shutdown` — so the
            // handler (`servePlugin`) finishes and that client's state is dropped.
            const closes: Array<() => void> = [];
            const io: PeerIo = { send: (l) => { if (gone) return; queue.push(Buffer.from(`${l}\n`)); flush(); }, onLine: (f) => { lines.push(f); }, onClose: (f) => { closes.push(f); } };
            conn.data = {
              feed: (d) => splitter.feed(decoder.decode(d, { stream: true })),
              flush,
              leave: () => { gone = true; queue.length = 0; if (ending) { clearTimeout(ending); ending = null; } clients--; closes.forEach((f) => f()); if (clients === 0) armIdle(); },
            };
            const done = () => {
              if (gone) return;
              if (!queue.length) { conn.end(); return; }
              ending = setTimeout(end, END_DRAIN_MS);
            };
            onConnection(io).then(done, done);
          },
          data(conn, d) { conn.data?.feed(d); },
          drain(conn) { conn.data?.flush(); },
          close(conn) { conn.data?.leave(); },
          error() {},
        },
      });
    } catch (e) {
      process.removeListener('SIGTERM', onSigterm);
      process.removeListener('SIGINT', onSigint);
      opts.signal?.removeEventListener('abort', onAbort);
      throw e;
    }
    // `chmod` and the idle arming are not part of the server's face: the listeners are
    // already in, and the file now exists only for a server that can be stopped.
    try { fs.chmodSync(socketPath, 0o600); } catch { /* platform without chmod semantics */ }
    armIdle(); // a host that never manages to connect leaves no orphan behind.
    opts.onListening?.();
  });
}
