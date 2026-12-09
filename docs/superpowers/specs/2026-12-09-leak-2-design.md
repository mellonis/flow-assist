# leak-2 — the TUI client's memory, measured and bounded

Date: 2026-12-09. Issue: #166.

## Intent

The TUI client reaches ~16 GB (peak 24.3 GB) in about four hours of a working
day while the brain daemon holds the same conversations at ~190 MB. The
leak-158 caches are bounded and their bounds hold. This wave finds the actual
retainer with a heap snapshot and bounds what keeps growing, so a session left
open all day stays flat.

## Goals

- Name the retainer with measured evidence (a heap snapshot of a reproduced
  grow, not a plausible guess).
- Fix that retainer and pin the fix's shape in a test.
- Bound the accumulators the audit found: the live transcript's heavy fields,
  `journalWalked`, the assistant plugin's `loadedCache`, and the brain
  client's `screens` map.

## Non-goals

- No change to what the saved session file holds (`trimScreen` stays the
  saved copy's rule) and no change to the model wire.
- The brain daemon's memory is not the subject; if the measurement shows it
  grows with the same shape, that is said in the report and is its own wave.
- No flowtty release is presumed: if the retainer turns out to live in
  `@flowtty/*`, the wave reports it and works around it host-side where it can.

## Anti-goals

- A fix that trims data the person asked to see: the conversation's scrollback
  keeps its whole text for the life of the session.
- A "fix" whose only proof is that the number looked smaller afterwards.

## Constraints

- The wave runs in its own worktree; the main checkout hosts the two product
  agents. The host suite must pass with `plugins-available/` content out of
  the way, and the known reds (`plugin-chat-command.e2e` = #156, the named
  load flakes) are not this wave's.
- Every collection this wave bounds gets a bound expressed in code (a
  constant with a name, as `ROW_CACHE_KEYS`) and a test that the bound holds.

## Approaches

- **(a) Measure first, then fix exactly — chosen.** Reproduce the grow in a
  driven TUI (the pty driver this conversation already has), snapshot the
  heap, name the retainer, fix it; then bound the known accumulators in the
  same wave. Costs half a day over guessing; buys a fix that is proven and a
  pin that fails on the real bug.
- (b) Bound the known accumulators blind. Fast, but the 16 GB may be held by
  none of them and the wave would close red in fact while green on paper.
- (c) An interim hard trim plus parallel measurement. Two edits to the same
  code at once, muddier reviews; dropped.

Measurement mechanics (the builder settles the exact tool): run `bun --inspect`
on `src/cli.ts`, drive a heavy turn with the pty driver, take a heap snapshot
through the DevTools protocol. If Bun 1.4's inspector does not serve
`HeapProfiler.takeHeapSnapshot`, fall back to counted instrumentation around
the candidate maps (a debug counter behind an env flag) plus divide-and-conquer
by disabling one carrier at a time; the evidence standard does not change.

## Decisions

- **What a live conversation keeps (builder's call, the person sees it at
  approval):** the whole TEXT of the session's scrollback stays for the life
  of the session; the heavy fields ride a window — a tool run's `raw` payload
  (up to `RAW_MAX`) and a view record's data (up to 65 KiB) are kept for the
  current turn and a bounded tail of recent turns, and shed after that. The
  model never reads them from display rows (the model's own history is its
  `api` list, already bounded by compaction and recall); a shed field reads
  as its framed stub on the screen, as a recalled item does. A shed `raw` is
  not lost: `stdinFrom` on a shed call reads the bytes back from the journal,
  which keeps `raw` whole (`journal.ts:32`), and only bytes the journal lacks
  are answered in words. The window's size
  is a named constant; a test asserts rows older than the window carry no
  heavy fields.
- **`journalWalked`** keeps a bounded tail per conversation (a named
  constant), oldest dropped first; a receipt check that misses an old row
  re-reads that file's slice from disk instead of trusting the map.
- **`loadedCache`** drops an entry when its conversation is closed (the
  registry's close is the event); **the brain client's `screens`** keeps at
  most one entry per name in the current snapshot plus a small overflow cap
  for names that left it (the story the client fix already tells).
- Failure honesty: a memory fix claims nothing the measurement did not show.
  The report names the retainer by data, the numbers before and after, and
  what remains unexplained.

## What is left to the builder

The exact snapshot tool, the window's number, where the shedding runs (turn
boundary is the house's moment), and the tests' shape. Everything else above
binds.
