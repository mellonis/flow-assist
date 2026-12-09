// Counted instrumentation for the leak-2 measurement, live only while the
// `FLOW_ASSIST_LEAK_COUNTS=1` environment flag is set. A debugging aid, never a
// bound: the collections it reads are the candidates an unbounded day grows
// (`docs/internal/agents/leak-2-measurement.md` names what actually did), and a
// run without the flag registers nothing and pays nothing.
//
// Two ways to expose a collection:
//   - `leakTrack(name, collection)` — the generic one, for a map the holder
//     already keeps alive (a client's caches). The reading reports its entry
//     count and the JSON bytes of its entries.
//   - `leakRegister(name, read)` — a provider that answers with the shape that
//     collection's own story needs (per-conversation rows, per-file journal).
//
// `installLeakHooks()` publishes `globalThis.__leakCounts()` (every reading plus
// the process's heap sizes) and `globalThis.__leakSnapshot(file)` (a real V8
// `.heapsnapshot`, written through `node:v8` — Bun's inspector carries no
// `HeapProfiler` domain). A measurement run reaches them through the inspector's
// `Runtime.evaluate`, which is the one CDP method Bun serves.

import v8 from 'node:v8';

// The flag is read on EVERY call: a `bun test` run shares one module registry
// across its files, so an import-time constant would fix the answer before the
// environment that names it.
export function leakCountsOn(): boolean {
  return process.env.FLOW_ASSIST_LEAK_COUNTS === '1';
}

// The measurement's one carrier switch: with `FLOW_ASSIST_LEAK_NO_JOURNAL_WALK=1` the
// journal walk reads its file on every call and keeps no rows (`journalRowsTo`,
// src/assistant/conversation-session.ts) — a run beside one without it is what attributes
// retention to the walk cache rather than to everything else that grows.
export function leakNoJournalWalk(): boolean {
  return process.env.FLOW_ASSIST_LEAK_NO_JOURNAL_WALK === '1';
}

// The JSON bytes a value keeps — the measurement's one size unit. An object
// whose shape cannot be serialised is a zero, never a throw on the debug path.
export function leakBytes(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

type Provider = () => unknown;
const providers = new Map<string, Provider>();
const tracked: Array<{ name: string; ref: WeakRef<object> }> = [];
// The collections already tracked. A component's render body calls `leakTrack` on every
// render; the guard is what makes that one entry per collection instead of one per render.
const trackedSeen = new WeakSet<object>();

// A detailed reading: `read` answers with whatever shape the collection's story
// needs; it is taken when `__leakCounts()` runs, never at registration.
export function leakRegister(name: string, read: Provider): void {
  if (!leakCountsOn()) return;
  providers.set(name, read);
  installLeakHooks();
}

// The generic reading: the holder keeps the collection alive, so this holds only
// a weak reference to it — measuring must never extend a collection's life. One
// collection is one entry however often this is called.
export function leakTrack(name: string, collection: object): void {
  if (!leakCountsOn() || trackedSeen.has(collection)) return;
  trackedSeen.add(collection);
  tracked.push({ name, ref: new WeakRef(collection) });
  installLeakHooks();
}

function trackedReading({ name, ref }: { name: string; ref: WeakRef<object> }): { name: string; entries: number; bytes: number } | null {
  const collection = ref.deref();
  if (!collection) return null;
  const entries = collection instanceof Map ? collection.size : Array.isArray(collection) ? collection.length : -1;
  return { name, entries, bytes: leakBytes(collection instanceof Map ? [...collection.values()] : collection) };
}

// The swept bookkeeping of the tracked collections: a registration whose
// collection is gone drops out at the next reading.
function pruneTracked(): void {
  for (let i = tracked.length - 1; i >= 0; i--) if (!tracked[i]!.ref.deref()) tracked.splice(i, 1);
}

// Publishes the two hooks the measurement reaches through the inspector. Idempotent;
// a measurement run may also call it directly, before any collection registers.
export function installLeakHooks(): void {
  if (!leakCountsOn()) return;
  if (globalThis.__leakCounts && globalThis.__leakSnapshot) return;
  globalThis.__leakCounts = () => {
    pruneTracked();
    const counts: Record<string, unknown> = {};
    for (const [name, read] of providers) {
      try {
        counts[name] = read();
      } catch (e) {
        counts[name] = `reading failed: ${(e as Error).message}`;
      }
    }
    for (const item of tracked) {
      const reading = trackedReading(item);
      if (reading) counts[reading.name] = reading;
    }
    // `process.memoryUsage()` only — the reading must stay cheap on a big heap; a
    // V8-wide statistic would cost a collection on the process it measures.
    // `trackedCollections` is the generic registrations' count: the dedupe is what a
    // test reads through it.
    return { pid: process.pid, memory: process.memoryUsage(), counts, trackedCollections: tracked.length };
  };
  globalThis.__leakSnapshot = (file: string) => v8.writeHeapSnapshot(file);
}

declare global {
  // What a measurement run calls through the inspector's `Runtime.evaluate`.
  var __leakCounts: (() => unknown) | undefined;
  var __leakSnapshot: ((file: string) => string) | undefined;
}
