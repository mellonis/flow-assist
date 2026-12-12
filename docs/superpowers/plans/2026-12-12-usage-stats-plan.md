# Usage Stats Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every model call flow-assist makes is logged with its token split, and `/usage` reports it live (this session) and historically (by day, session, model) with one copyable hand-over block.

**Architecture:** A pure ledger module (`src/assistant/usage-ledger.ts`) holds the row type, the disjoint-split math and a reader over the per-host shard files gathered from every project home (`*.usage.jsonl` beside their journals). Every place that model usage arrives — one choke point per producer — synthesizes a row on the wire's three-number shape (`promptTokens`/`completionTokens`/`cachedTokens`), mapping it to the disjoint split once, at the border. Old turns are backfilled once, as coarse rows.

**Tech Stack:** TypeScript 7.0.2 (NodeNext, ES2022, strict), Bun 1.4.x (`bun test`).

**Spec:** `docs/superpowers/specs/2026-12-12-usage-stats-design.md` (the plan argues from the spec, so the spec travels with it; executors read both)

## Global Constraints

- `HOST_API` (`src/version.ts`) is unchanged; no `docs/plugins.md` change.
- Ledger numbers are disjoint: `input` excludes `cacheRead` and `cacheWrite`; the billed prompt total is `input + cacheRead + cacheWrite` (it equals `TokenUsage.promptTokens`).
- Cache hit rate is `cacheRead / (input + cacheRead + cacheWrite)`; "no cache reported" where sums are 0. Never store or display a rate where a denominator is 0.
- A provider that reports no usage gets a `noUsage` row — never a zero-valued split. The three states (value / zero / not reported) stay apart everywhere.
- Every token count passes the journal's existing secret redaction, as every count there does.
- One `write(fd)` per row, no locks; shards belong to hosts, readers scan every readable shard with no cross-host synchronization.
- The ledger holds counts only — never prompt text.
- `docs/internal/agents/sessions-journal-spec.md` and its fixture tests change in the same commit as the journal rows do.
- Code comments in English, present tense (AGENTS.md); dead code deleted as the work passes it; `npm ci` needs `--maxsockets=2` in fresh worktrees.
- All tests: TZ fixed (UTC) where date bucketing is involved — `bun test` runs in UTC.

## Review Focus

1. **A provider reporting no usage at all** — expected: a `noUsage` row, and every table reads "not reported", never 0 tokens and never a 0% hit rate. (Pinned in Task 4's `test_row_keeps_not_reported_apart_from_zero`.)
2. **A session that dies mid-turn (ESC-stopped, crashed)** — expected: every round that spent tokens is already logged, because rows append at round end, not turn end. (Pinned in Task 5's `test_esc_stopped_turn_logs_every_round`.)
3. **Two sessions ending the same second on one host** — expected: no lost rows in one shard (single `write`, `O_APPEND`). (Pinned in Task 2's `test_two_concurrent_writers_lose_nothing`.)
4. **A mid-session `/model` change** — expected: rows group by the model each row names, never by the session's current model. (Pinned in Task 6's `test_by_model_follows_rows_not_session_model`.)
5. **Old turns with only a coarse total** — expected: they total into "model not recorded"; splits say "of N detailed calls" and the grand total counts coarse in. (Pinned in Task 7's `test_backfill_reports_coarse_honestly`.)

---

### Task 1: The ledger row and the disjoint split

**Files:**
- Create: `src/assistant/usage-ledger.ts`
- Test: `src/__tests__/usage-ledger.test.ts`

**Interfaces:**
- Consumes: nothing (pure).
- Produces: `UsageRow`, `noUsageRow()`, `usageSplitOf()`, `hitRate()` as below — used by every later task.

- [ ] **Step 1: Write the failing test**

```ts
// src/__tests__/usage-ledger.test.ts
import { describe, expect, it } from 'bun:test';
import { noUsageRow, usageSplitOf, hitRate } from '../assistant/usage-ledger.js';

describe('usage split', () => {
  it('maps the wire numbers to a disjoint split', () => {
    // promptTokens 100 already includes cacheRead 60 and cacheWrite 10
    expect(usageSplitOf({ promptTokens: 100, completionTokens: 7, cachedTokens: 60 }, { at: '2026-12-12T10:00:00Z', model: 'm', source: 'turn', sessionId: 's', rootSessionId: 's', cacheWrite: 10 }))
      .toEqual({ at: '2026-12-12T10:00:00Z', model: 'm', source: 'turn', sessionId: 's', rootSessionId: 's', input: 30, output: 7, cacheRead: 60, cacheWrite: 10 });
    expect(hitRate([usageSplitOf({ promptTokens: 100, completionTokens: 7, cachedTokens: 60 }, { at: 'x', model: 'm', source: 'turn', sessionId: 's', rootSessionId: 's', cacheWrite: 10 })])).toBe(0.6);
    expect(hitRate([])).toBe(null);
  });
  it('keeps not-reported apart from zero', () => {
    const r = noUsageRow({ at: '2026-12-12T10:00:00Z', model: 'm', source: 'turn', sessionId: 's', rootSessionId: 's' });
    expect('noUsage' in r).toBe(true);
    expect('input' in r).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test src/__tests__/usage-ledger.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement in `src/assistant/usage-ledger.ts`**

Export exactly:

```ts
export type UsageRowBase = { at: string; model: string | null; source: 'turn' | 'btw' | 'compact' | 'plugin' | 'task' | 'subagent'; sessionId: string; rootSessionId: string };
export type UsageRow = UsageRowBase & ({ input: number; output: number; cacheRead: number; cacheWrite: number } | { noUsage: true } | { coarse: number });
export function usageSplitOf(u: { promptTokens: number; completionTokens: number; cachedTokens?: number }, o: UsageRowBase & { cacheWrite: number }): UsageRow;
export function noUsageRow(o: UsageRowBase): UsageRow;
export function hitRate(rows: UsageRow[]): number | null;
```

`usageSplitOf` sets `input = u.promptTokens - cacheRead - cacheWrite` (clamped at 0), `cacheRead = u.cachedTokens ?? 0`. `hitRate` returns `null` when no row carries cache data, else `ΣcacheRead / Σ(input+cacheRead+cacheWrite)` over rows with numbers. `model` is the row's model id string or `null` (the drawer prints «model not recorded»). The `coarse` branch is used only by the backfill (Task 7); nothing writes it until then, and it never carries `noUsage` or split numbers — absence included.

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test src/__tests__/usage-ledger.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/usage-ledger.ts src/__tests__/usage-ledger.test.ts
git commit -m "feat(usage): disjoint token split and cache hit rate"
```

### Task 2: The usage log and its one-place writer

**Files:**
- Create: `src/assistant/usage-log.ts`
- Test: `src/__tests__/usage-log.test.ts`

**Interfaces:**
- Consumes: `UsageRow` (Task 1).
- Produces: `logUsageRow(home: string, row: UsageRow): void` (appends one line to `<home>/usage-<safe hostname>.jsonl`, `O_APPEND|O_CREAT`, one `write`); `usageRows(homes: string[]): UsageRow[]` (scans every `usage-*.jsonl` in each home, tolerates none-existing, asks no locks).

- [ ] **Step 1: Write the failing test**

```ts
it('two concurrent writers lose nothing', async () => {
  const home = mkdtemp('usage-log');
  await Promise.all(Array.from({ length: 20 }, (_, i) =>
    Bun.$`bun -e "import {logUsageRow} from './src/assistant/usage-log.js'; logUsageRow('${home}', {at:'${i}',model:'m',source:'turn',sessionId:'s',rootSessionId:'s',input:1,output:1,cacheRead:0,cacheWrite:0})"`));
  expect(usageRows([home]).length).toBe(20);
});
it('reads several homes', /* two tmp homes, one row each → two rows */);
it('a half line at the shard tail is ignored', /* truncate the shard mid-line; reader skips it */);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test src/__tests__/usage-log.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement in `src/assistant/usage-log.ts`**

The shard name is one file per written host: `usage-<safe hostname>.jsonl` (`os.hostname()` with everything not `[A-Za-z0-9._-]` replaced by `_`), so two hosts on a shared home write different files and two processes on one host share one file — `O_APPEND` + one `write(fd)` per row keeps that case lossless. Reader: `readdirSync` each home for `usage-*.jsonl`, split lines, `JSON.parse` in try/catch — a line that does not parse is skipped. No locks anywhere.

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test src/__tests__/usage-log.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/usage-log.ts src/__tests__/usage-log.test.ts
git commit -m "feat(usage): append-only per-host usage log"
```

### Task 3: Journal rows gain the split (spec + fixtures + row)

**Files:**
- Modify: `docs/internal/agents/sessions-journal-spec.md` (`end` row)
- Modify: `src/assistant/conversation-turn.ts` (`t: 'end'` at ~1312)
- Test: fixture tests the spec names (`src/__tests__/journal.e2e.test.ts`, `src/assistant/__tests__/journal.test.ts`).

**Interfaces:**
- Consumes: nothing new.
- Produces: `end` rows carry `model` (the effective model id) and `usage` (the four disjoint numbers `input`/`output`/`cacheRead`/`cacheWrite`) when the turn measured any; absent otherwise — a turn that reported nothing keeps absence, never zeros.

- [ ] **Step 1: Update the spec line for `end` and write the failing fixture expectations**

In `docs/internal/agents/sessions-journal-spec.md`'s `end` description add: the row carries the model it ran and its token split (`input`, `output`, `cacheRead`, `cacheWrite`) when a provider reported usage — sum over the turn's rounds. Then write the failing tests: a journal `end` row written after a turn whose rounds reported usage holds those four numbers and the model id; one with no usage reports holds neither.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test src/assistant/__tests__/journal.test.ts src/__tests__/journal.e2e.test.ts`
Expected: FAIL on the new expectations.

- [ ] **Step 3: Implement in `src/assistant/conversation-turn.ts`**

At the `t: 'end'` write (~1312): attach `model: <the effective model id>` — resolve it through the same helper the session's `model` field uses (`/model`'s resolution in `conversation.ts`; reuse it, do not write a second one) — and the split summed over the turn's rounds (keep the four sums on `c` beside `turnTokens`, where `onRound` already adds; the four numbers are as the wire reported them — `promptTokens` split locally by `usageSplitOf`'s rule from Task 1 or recomputed from `u.cachedTokens`, whichever the touched code already carries).

- [ ] **Step 4: Run tests + spec test**

Run: `bun test src/assistant/` and `bun test src/__tests__` (or the two named files).
Expected: PASS, spec fixtures included.

- [ ] **Step 5: Commit (spec and rows together)**

```bash
git add docs/internal/agents/sessions-journal-spec.md src/assistant/conversation-turn.ts
git commit -m "feat(journal): end rows carry model and token split"
```

### Task 4: Round-end writer — every producer, one row per model call

**Files:**
- Create: `src/assistant/usage-recorder.ts`
- Modify: `src/assistant/conversation.ts` (store wiring), `src/assistant/conversation-turn.ts` (turn rounds), `src/assistant/btw.ts`, the compaction request's home (the `t: 'compact'` journal write sits in `conversation-turn.ts` ~1481), and the wrapped model call a plugin tool goes through (`journaledChatLLM`, `src/assistant/conversation-session.ts`).
- Test: `src/__tests__/usage-recorder.rig.test.ts`

**Interfaces:**
- Consumes: `usageSplitOf` / `noUsageRow` (Task 1), `logUsageRow` (Task 2).
- Produces: `recordUsage(radius: { rootSessionId: string; sessionId: string; source: UsageRowBase['source'] }, at: string, model: string | null, u: TokenUsage | undefined, cacheWrite: number): void` — synthesizes one row (the split when `u` is present, `noUsageRow` otherwise) and appends it. Producers call it at the receipt of one model call's usage — every one of them.

- [ ] **Step 1: Write the failing tests**

```ts
it('test_row_keeps_not_reported_apart_from_zero', /* recordUsage(..., undefined) → shard holds one row with noUsage:true */);
it('the /btw producer records a btw row', /* numbers + source === 'btw' */);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test src/__tests__/usage-recorder.rig.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `recordUsage` in `src/assistant/usage-recorder.ts` and wire producers**

`recordUsage` maps `u` through `usageSplitOf` (its `cacheWrite` parameter is the chunk's `cacheCreation_input_tokens`/`cacheWriteTokens`, which `conversation-turn.ts` already separates) when `u` is defined, else `noUsageRow(radius)`, then `logUsageRow(home, row)` with the project home the conversation already knows. Call sites and their `source`: the `onRound` receipt in `conversation-turn.ts` (`'turn'` — it fires when the round ends even if the turn then dies), the `/btw` answer receipt in `btw.ts` (`'btw'`), the compaction request's receipt (`'compact'`), and the wrapped model call in `journaledChatLLM` (`'plugin'`). A background task or subagent turn runs through one of those same four; at that call `sessionId` is the child's id and `rootSessionId` the owner's — take both from the journal's existing `ownerId(c)` / `root` fields, never a new resolution. Wire the one-time home lookup where `conversation.ts` already builds per-`Conversation` services; the recorder is a plain function, so no new service object.

- [ ] **Step 4: Run tests to verify it passes**

Run: `bun test src/__tests__/usage-recorder.rig.test.ts`
Expected: PASS; then the full `bun test` for regressions around the touched producers.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/usage-recorder.ts src/assistant/conversation.ts src/assistant/conversation-turn.ts src/assistant/btw.ts src/assistant/conversation-session.ts src/__tests__/usage-recorder.rig.test.ts
git commit -m "feat(usage): record one row per model call"
```

### Task 5: Failure coverage — a killed turn is fully counted

**Files:**
- Test: `src/__tests__/usage-recorder.rig.test.ts` (extend).

**Interfaces:** Consumes: `recordUsage` (Task 4). Produces: nothing new.

- [ ] **Step 1: Write the failing test `test_esc_stopped_turn_logs_every_round`**

A turn with two rounds recording usage, then a stop before the `t: 'end'` write: the shard holds two rows regardless of the turn's tail.

- [ ] **Step 2: Run to verify it fails**

Run: `bun test src/__tests__/usage-recorder.rig.test.ts::test_esc_stopped_turn_logs_every_round`
Expected: FAIL if Task 4's wiring lags; PASS once round-end recording is in — the test then stands as the guard.

- [ ] **Step 3: Commit**

```bash
git add src/__tests__/usage-recorder.rig.test.ts
git commit -m "test(usage): a stopped turn logs every round"
```

### Task 6: The report and the `/usage` view

**Files:**
- Create: `src/assistant/usage-report.ts`
- Test: `src/__tests__/usage-report.test.ts`

**Interfaces:**
- Consumes: `usageRows(homes)` (Task 2), `hitRate` (Task 1), `c.contextReading()` (`src/assistant/conversation.ts:2663`) and `c.usage` for the live block.
- Produces: `usageReport(rows: UsageRow[], timeZone?: string): UsageView` where `UsageView = { byDay: DayRow[]; bySession: SessionRow[]; byModel: ModelRow[]; byDayModel: DayModelRow[]; coarseCalls: number }`, and `exportBlock(view: UsageView): string` — the day × model Markdown block. `DayRow`/`ModelRow`/`SessionRow`/`DayModelRow` each carry the split's four sums, `promptTotal` (`input+cacheRead+cacheWrite` of its rows), `calls`, `detailedCalls`, `coarseTokens`, and `hitRate`. Rows with `noUsage` or `coarse` count in `calls` and `coarseCalls`, never in token sums. `byDayModel` is the day × model cross the export table draws (Task 6 review ruling: a table of day and model marginals cannot be crossed back for a day × model block — the 5th field is the minimal honest compromise); `timeZone` names the zone the days bucket in (default the process's — `process.env.TZ` does not rebind the zone mid-run, so a test names the zone instead). The live block is composed by the command (Task 8) from `c.usage`, `hitRate` of the session's rows so far and `c.contextReading()`.

- [ ] **Step 1: Write failing tests**

`test_day_buckets_use_local_date` (rows at 2026-12-12T23:30Z belong to the local day, not the UTC one), `test_by_model_follows_rows_not_session_model` (rows naming `m1` and `m2` bucket apart although both came from one session), `test_export_names_coarse_calls` (export block says «of N detailed calls» and the grand total counts coarse).

- [ ] **Step 2: Run to verify they fail**

Run: `bun test src/__tests__/usage-report.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `usageReport`/`exportBlock` (pure)**

Day key: the row's ISO `at` bucketed to the LOCAL day in the view's `timeZone` (ISO store, local bucketing; the plan's test-prescription of `TZ=` pinning is superseded by the `timeZone` argument — `process.env.TZ` does not rebind the zone mid-run). Export block:

```
| day | model | prompt | output | cache read | cache write | hit rate |
...
peak day: <prompt total>; median day: <prompt total>
<model>: hit rate <x>% — of N detailed calls
«model not recorded»: <coarse total> (of N detailed calls)
```

- [ ] **Step 4: Run to verify they pass**

Run: `bun test src/__tests__/usage-report.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/usage-report.ts src/__tests__/usage-report.test.ts
git commit -m "feat(usage): day/session/model report and export block"
```

### Task 7: Backfill, once per session

**Files:**
- Create: `src/assistant/usage-backfill.ts`
- Test: `src/__tests__/usage-backfill.test.ts`

**Interfaces:**
- Consumes: `logUsageRow` (Task 2), the session file's `end` rows (the file format `sessions.ts` reads).
- Produces: `backfillSession(home: string, sessionDir: string, sessionFile: string): void` — reads the session's `end` rows and writes one `{ at, model: null, source: 'turn', sessionId, rootSessionId, coarse: <tokens> }` row each (`UsageRow`'s `coarse` branch from Task 1); marks the session done in `<home>/.usage-backfilled` (one line per processed session id) and never processes it twice. Runs lazy, before the first `/usage` report over a home, for sessions the home knows and the log has no rows for.

- [ ] **Step 1: Write failing tests**

`test_backfill_reports_coarse_honestly` (two `end` rows of 100 and 50 → two `coarse` rows summing 150, `model: null`; the report's «model not recorded» bucket holds them — that assertion lives in Task 6's test shape, here the rows are checked), `test_backfill_runs_once_per_session` (second call writes nothing).

- [ ] **Step 2: Run to verify it fails**

Run: `bun test src/__tests__/usage-backfill.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `backfillSession`**

Marker file is append-only like the log (one `<session id>` line per done session); the check reads it into a Set. An `end` row with no `tokens` field is skipped — absence, never a zero coarse row. The sweep is the lazy one above; no background timer, no sweeper.

- [ ] **Step 4: Run to verify it passes**

Run: `bun test src/__tests__/usage-backfill.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/usage-backfill.ts src/__tests__/usage-backfill.test.ts
git commit -m "feat(usage): one-time backfill of coarse turn totals"
```

### Task 8: The chat command `/usage`

**Files:**
- Modify: `src/assistant/chat-commands.ts` (`CHAT_COMMAND_DEFS`; `values: ['export']`), the command handler switch (the neighbourhood `context`/`status` run in), and `src/assistant/conversation.ts` where commands reach the project home.
- Test: `src/__tests__/usage-command.rig.test.ts` (follow how `context`'s command runs in a rig; name the new file as its neighbours do).

**Interfaces:**
- Consumes: `usageReport` / `exportBlock` (Task 6), `backfillSession` (Task 7), `c.contextReading()` and `c.usage`.

- [ ] **Step 1: Write the failing test**

`/usage` in the chat prints: a live line (this session's tokens by type, hit rate or «no cache reported», and the context window the `context` command already draws) and the three tables; `/usage export` prints the block and the chat says it copied it (`services.copy` receipt).

- [ ] **Step 2: Run to verify it fails**

Run: `bun test src/__tests__/usage-command.rig.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the command**

Add `{ name: 'usage', description: 'tokens spent — this session and by day/model', values: ['export'] }`. The handler: run the lazy backfill for the home (Task 7), build the report rows from `usageRows`, compose the live block from `c.usage` + the session's rows' `hitRate` + `c.contextReading()` (the same reading `context` uses) and render through the message surface `context` uses. `export` prints `exportBlock(view)` and reports the `services.copy` call's outcome.

- [ ] **Step 4: Run to verify it passes, plus the full suite**

Run: `bun test src/__tests__/usage-command.rig.test.ts`, then `bun test`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/assistant/chat-commands.ts src/assistant/conversation.ts src/__tests__/usage-command.rig.test.ts
git commit -m "feat(chat): /usage view and export"
```
