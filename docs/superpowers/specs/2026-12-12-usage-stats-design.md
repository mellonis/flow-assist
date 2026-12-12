# Design: token usage stats and the /usage view — 2026-12-12

Status: APPROVED by the person, 2026-12-12. Builder check done; the seven questions
it raised are settled below under "What was decided".

## Intent and why

The person burns tokens through flow-assist across many sessions at once and cannot
see where they went. Two readers need the numbers: the person, watching a running
turn (is my cache warm, how much does this session burn), and a colleague deciding
what quota to grant, who asks for tokens per day, session and model, and cache
behaviour. Claude Code's `/usage` is the reference (session summary + activity
stats). flow-assist already measures usage per round — the data exists and nothing
accumulates it.

## Goals

- **G1 · Live, on demand.** `/usage` shows the current session: tokens by type
  (input / output / cache read / cache write), cache hit rate, and the context
  window the way `context-meter` already reads it (measured vs estimated, said).
- **G2 · History.** Every past model call's token spend, by day, by session and
  by model, with cache hit rate per period.
- **G3 · Hand-over.** The same numbers as one copyable Markdown block — day × model
  rows a colleague can size a quota from.
- **G4 · Correct under concurrency.** Many sessions work at a time; none of their
  spends may be lost when they end together, and a reader opened mid-flight never
  crashes and never sees today's total go down.

## Non-goals

- **Cost in USD.** No price table exists, and a quota is granted in tokens. An
  invented dollar figure would be worse than none. A price table can be added later
  as its own decision.
- **Quota enforcement.** Nothing here limits anything; it only reports.
- **Predictive "cache heat".** v1 reports measured hit rates; hints about what the
  next turn will re-cache are v2.
- **An always-on strip.** The live numbers a strip would show are the same ones the
  view reads (`c.usage`, `turnTokens`/`turnCached`, `context-meter`) — a later
  request adds the strip around them.

## Anti-goals

- Numbers that drift from the journals — where they disagree, the journals win.
- A report only on screen or only on disk: G3 is copied in one action.
- Re-reading every journal file on every `/usage` render.

## Constraints

- **HOST_API stays as it is.** This is the host's own command and an internal store:
  no plugin contract change, no docs/plugins.md turn, no bump. If that changes
  during implementation, stop and say so.
- Token counts on rows pass the journal's existing secret redaction, like every
  count there (`sessions-journal-spec.md`).
- The journal spec and its fixtures update in the same commit as the row change.
- Comments in English, present tense; dead code deleted as the work passes it.

## Approaches

- **A — a stats cache recomputed from the journals** (Claude Code's own
  `stats-cache.json` shape). Cheap to open. Two costs: turn-level cache counts
  can't come out of rows that count only a token total, and a recompute scans every
  session file, child journals included.
- **B — extend the journal rows and report straight from the journals.** Nothing
  stored twice. Its cost is every open pays the scan, and the reader's correctness
  then rides on walking child journals right.
- **C — extend the rows AND append one usage row per model call to a log of its
  own, with a one-time backfill of old turns as coarse totals** *(chosen)*. The
  log is O(one file) at open; appends-only means two sessions ending the same
  second take turns at the file, not at a lock around objects in memory. Old turns
  report as "not recorded in detail" with their coarse totals, never as zero —
  absence included.

## What was decided

1. **v1 is on demand** — `/usage`, opened while the chat runs (the person's pick).
   An always-on strip is a later round and reads the same live data, never
   persisted twice.
2. **Ledger semantics — the builder check's sharpest catch.** `TokenUsage`'s
   `promptTokens` already INCLUDES cache read and cache write
   (`agent.ts`'s `usageOf`, `openaiUsageOf`). The log stores four DISJOINT numbers
   per call — `input` (uncached prompt), `output`, `cacheRead`, `cacheWrite` — and
   the prompt total the provider bills is `input + cacheRead + cacheWrite`. Every
   screen shows both families: the type split and that prompt total. Cache hit
   rate is `cacheRead / (input + cacheRead + cacheWrite)`; where a provider
   reports no cache at all the rate says "no cache reported", never a zero.
3. **One row per MODEL CALL, appended at round end** (not turn end): an
   Esc-stopped or crashed turn still logs every round that actually spent. A
   provider that reports no usage at all gets a `noUsage` row, never a zero — the
   three states (value / zero / not reported) stay apart.
4. **Every producer counts**, each row with a `source` label: turn rounds, `/btw`
   asks, `/compact`'s summarisation request, a plugin tool's model call
   (`journaledChatLLM`), background task turns, subagent turns. Dropping them is
   exactly how a quota gets undersized.
5. **Attribution:** each row carries the session that made the call and its root
   session. The by-session table lists both views; day totals count every row
   exactly once.
6. **Lifecycle:** one usage log per project home, in per-HOST shard files (one
   `write` per row, no locks — sessions ending together lose nothing; shards of a
   shared home aggregate at read time, no cross-host locking). It holds counts
   only, never prompt text. Session delete, journal sweep and the picker's move
   between project homes never touch it — history outlives its sessions.
7. **Backfill honesty:** old `end` rows become coarse rows — `coarse: <total>`, no
   split, no model — and land in a «model not recorded» bucket of the export.
   Grand totals include them; splits state "of N detailed calls" so the missing
   detail stays visible. Runs at most once per session file (in the backfill
   manager or first open after upgrade — the builder picks the path).
8. **The journal's `end` rows gain detail going forward** — the full split and the
   model they ran — which also feeds `/export`, untouched by the summaries here.

**Report:** three tables (by day, by session, by model), each with the type split,
prompt total and cache hit rate. `/usage export` shows the same as one Markdown
block (day × model, peak/median day, hit rate per model) and copies it with
`services.copy` — no file drop.

## What is left to the builder

- The command's home among the chat's built-in commands, and the export's exact
  block layout.
- The store's file location, shard naming, and the one-place writer behind the
  `source` labels.
- The journal rows' new fields' schema-fence grade (the version ring, same as
  every row past now) and the log file's own shape versioning.
- Tests, in the same commit as the spec's change: two writers' rows landing in the
  log without loss; the backfill's at-most-once; a `noUsage` row keeping "not
  reported" apart from zero; coarse rows landing in «model not recorded»; the hit
  rate computed from the disjoint numbers.
