# Pipelines B — schedules in a shareable file — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a schedule entry lives in the person's own YAML file, names a pipeline and its `args`, has the three kinds (`cron`, `at`, `every`), an id and pause state of its own, its `nextAt` in a state file — and the registry, the CLI and the tick all work off that file.

**Architecture:** a new `schedule-file.ts` owns the file model (entries, ids, the state file) and `schedules.ts` keeps the arithmetic (`parseScheduleLine`, `nextInstant`, `instantsBetween`) and the `ScheduleEngine`; the engine reads entries + state instead of `<host state>/pipelines/schedules.json`; one migration writes the old registry into the new files.

**Tech Stack:** TypeScript (Bun test), `parseYaml` from Plan A (`src/assistant/yaml-lite.ts`), `bindArgs` from Plan A.

**Spec:** `docs/internal/plans/2026-12-30-pipelines.md` (issue #192) — "Schedule", "Enable and pause: where the flags live", "What the ledger says".

## How this plan is run

Subagent-driven, as Plan A: per task run only its own test file (`bun test src/server/__tests__/schedule.test.ts` is the schedule test); the full gate once at the end of Plan D. `bun run typecheck` alone when the task touches `src/server/protocol.ts` or `src/config/schema.ts`.

## Global Constraints

- English everywhere, present-tense comments; commits `Ruslan Gilmullin <mellonis@yandex.ru>`.
- `hostStateDir()` for every path the host writes or reads — only it is a temp dir under `bun test`; `configDir()` is the real `~/.config/flow-assist` whatever `NODE_ENV` says (`config/load.ts:17,34`), so code never calls it for these files (`<configDir()>` in the spec is the human-facing spelling of `hostStateDir()` in production). A path never appears as a literal in code or in a test.
- An unreadable schedule file is never an empty one: the read answers `{ unreadable: true }` and a tick fires nothing while it is unread.
- Dedupe keys stay `schedule:<id>@<plannedAt ISO>`; the lane stays `schedule:<id>`.
- Paused time is not missed time; a full lane waits (`nextAt` unmoved, backlog packed into one run); a disabled pipeline's slot advances past it.
- A test with `await sleep(...)` needs its `SLEEP_DEBT` row.

## Review Focus

- A paused entry resumed after three days fires nothing for the pause — `nextAt` advances to the next instant after now. Task 3.
- An entry whose `every` anchor has not been set is anchored the first time the daemon sees it, and the anchor is kept in the state file, not the file. Task 1 and 3.
- A spent `at:` stays in the file and shows as spent (`nextAt: null`); a missed `at:` without `catchUp: once` is marked spent the same way. Task 2 and 3.
- `enabled: false` in a shared file is never written by `/schedule pause` — the person's `schedules.disabled` holds that. Task 4.
- An unreadable file or state silences the tick and says so once. Task 1 and 3.

---

### Task 1: `src/assistant/schedule-file.ts` — the entries file, ids and the state file

**Files:**
- Create: `src/assistant/schedule-file.ts`
- Test: `src/assistant/__tests__/schedule-file.test.ts`
- The file's path: `path.join(hostStateDir(), 'schedules.yaml')`, resolved on every call (`hostStateDir()` is a temp dir under `bun test`)

**Interfaces:**
- Consumes: `parseYaml` (`yaml-lite.ts`), `NAME` grammar (`agent-file.ts` — the same grammar the agent file's name and an entry's `id:` use).
- Produces:
  - `export interface ScheduleEntry { id: string; pipeline: string; cron?: string; at?: string; every?: string; timezone?: string; args?: Record<string, string>; catchUp?: 'once'; dryRun?: true; enabled?: boolean; project?: string; origin: { kind: 'person'; path: string } }` — `project` optional; absent, the run starts with no project
  - `export interface ScheduleEntryRow extends ScheduleEntry { nextAt?: string | null; broken?: string; off?: 'file' | 'you' }`
  - `export interface ScheduleFile { path: string; entries: ScheduleEntry[]; errors: Array<{ line: number; message: string }> }`
  - `export function schedulesFilePath(): string` — `path.join(hostStateDir(), 'schedules.yaml')` (not `configDir()` — see the constraint above); there is no project-level schedule file (see #192 "Schedule")
  - `export function readScheduleFiles(): { entries: ScheduleEntryRow[]; errors: Array<{ path: string; message: string }>; unreadable: boolean }` — the one person file; each entry carries its own optional `project`
  - `export function entryIdOf(entry, path): string` — the explicit `id:` when written (the `NAME` grammar, unique in the file; a duplicate or bad one is an error line naming it); else a `uuid` **written once** into the file on first read, and the hash fallback (`hashIdentity({ pipeline, kind, line, tz, project })`) only for a file the host could not write
  - `export function writePersonEntries(entries: readonly ScheduleEntry[]): void` — atomic private write (the `writePrivate` shape `runs-ledger.ts` uses)
  - `export function appendPersonEntry(entry: ScheduleEntry): void` / `export function removePersonEntry(id: string): { ok: true } | { refused: string }`
  - The state file: `export interface EntryState { nextAt: string | null; anchorAt?: string; spent?: boolean }`; `export function readScheduleState(): { states: Record<string, EntryState>; unreadable: boolean }`; `export function writeScheduleState(next: Record<string, EntryState>): void` — `<host state>/pipelines/schedules-state.json`, resolved on every call.

- [ ] **Step 1: Write the failing tests**

```ts
test('a person entry with a project carries it; one without has none', ...)
test('an explicit id is kept; a duplicate or a bad one is an error line', ...)
test('an entry with no id gets a uuid written once into the person file', ...)
test('an entry with no id keeps a hash id across reads when the file cannot be written, and loses it when the line changes', ...)
test('two kinds on one entry are a refusal', ...)          // cron + every → an error line naming it
test('an unreadable file is not an empty one', ...)        // unreadable: true
test('state round-trips nextAt, anchorAt and spent', ...)
test('the state file is under the host state dir, not the project', ...)   // <host state>/pipelines/schedules-state.json
```

- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the two files and the helpers; every write is `writePrivate`-shaped (0600, atomic rename).
- [ ] **Step 4: Run the tests to verify they pass.**
- [ ] **Step 5: Commit** — `"feat(schedules): the schedule entry file, entry ids and the state file"`.

---

### Task 2: the kinds — `at` and `every`

**Files:**
- Modify: `src/assistant/schedules.ts` — beside `parseScheduleLine`: `parseAt(text): { ok: true; ms: number } | { refused: string }` (an ISO instant with an offset, or a wall time `YYYY-MM-DD[ T]HH:MM` read on the entry's `timezone`), `parseEvery(text): { ok: true; ms: number } | { refused: string }` (`<n><unit>` with `m|h|d`, floor one minute — `SCHEDULE_TICK_MS` is 30 s), `nextInstantOf(kind, entry, afterMs, state): number | null` for the three kinds.
- Test: `src/server/__tests__/schedule.test.ts` (extend), `src/assistant/__tests__/schedule-kinds.test.ts` (new, if the existing file is heavy).

**Interfaces:**
- Produces: `export type EntryKind = { kind: 'cron'; cron: CronSchedule } | { kind: 'at'; ms: number } | { kind: 'every'; ms: number }`; `export function parseEntryKind(entry: Pick<ScheduleEntry, 'cron' | 'at' | 'every' | 'timezone'>): { ok: true; kind: EntryKind } | { refused: string }` — exactly one of the three, two is a named refusal; `export function nextAfter(kind: EntryKind, state: EntryState, nowMs: number): number | null` — a `cron` uses `nextInstant`, an `at` is `ms > nowMs ? ms : null`, an `every` is `(state.anchorAt ?? now) + k × ms` for the smallest `k` past `nowMs`.

- [ ] **Step 1: Write the failing tests**

```ts
test('at: an ISO instant with its offset is one moment', ...)
test('at: a wall time without an offset reads on the entry timezone', ...)
test('every: 30m, 1h, 2d parse; 30s is refused (floor one minute); x is refused', ...)
test('two kinds on an entry is a named refusal', ...)
test('the first slot of every is the anchor itself; then anchor + k × every', ...)
test('an at in the past answers null', ...)
```

- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the parsers and `nextAfter` (pure; `nowMs` passed in — the test's pinned clock).
- [ ] **Step 4: Run the tests to verify they pass.**
- [ ] **Step 5: Commit** — `"feat(schedules): a schedule entry is a cron line, one moment, or a plain interval"`.

---

### Task 3: the engine reads entries and the state file

**Also in this task: the old verbs and the registry go.** `ScheduleSpec` (`src/server/protocol.ts`) becomes the entry shape (`{ pipeline; cron | at | every; timezone?; args?; catchUp?; dryRun?; enabled?; project?; id? }`) — `scheduleAdd(spec)` appends the entry to the person's file, `scheduleRemove(id)` removes it, `scheduleList()` lists entries; `addSchedule`, `removeSchedule`, `listSchedules`, `readRegistry`, `writeRegistry` (`schedules.ts`) are deleted; `ScheduleSpec`/`ScheduleRow` in the protocol are replaced — the **shape** stays compatible (`id`, `pipeline`, `nextAt`, `broken`, `off`), the **export is renamed** `ScheduleRow` → `ScheduleEntryRow` (Plan D's desk and Plan A's `PipelineDetailReply` follow). The CLI and `/schedule add` then speak the same entry shape (Task 6 and Plan D Task 1).

**`scheduleAdd(spec)` keeps every judgment `addSchedule` makes today (`schedules.ts:393-470`) — the entry carries a pipeline's name now, so the agent file is resolved through it.** In order, all before any write:
1. `inModelShell()` refuses — "a command the assistant runs cannot add a schedule — the person adds it at their own terminal";
2. the kind parses and the next instant exists (`parseEntryKind` + `nextAfter` — a line that never matches refuses by name), the zone validates when given;
3. the pipeline resolves (`findPipelines` for the entry's `project` or none + the person's and the plugins' definitions) and is not broken, its `agent` resolves to a file (`resolveAgent` over `findAgents` at that project);
4. `args` are checked against the pipeline's spec (`bindArgs`: unknown name, missing required) — the same judgment, moved from the file's `params` to the pipeline's `args`;
5. `project`, when given, is a real path inside `shell.roots` (`projectOf`); absent is allowed;
6. **`recordAgentStart(agent, chain)` records trust** (skipped for a plugin's file; skipped when the pipeline is disabled — a disabled entry is not a start), last, so a refusal above leaves no record — the trust a schedule needs to fire its first tick was recorded when the person added it, and this is why `scheduleAdd` is the person's act and refused in the model's shell;
7. the entry writes with `redactSecrets` on its `args`.

**Files:**
- Modify: `src/assistant/schedules.ts` — `ScheduleEngine` takes entries from `readScheduleFiles` + `readScheduleState` instead of `readRegistry`; `listSchedules` becomes `listEntries()` returning `ScheduleEntryRow[]`.
- Modify: `src/server/local.ts` — the brain's `scheduleList` answers the entries; `tickSchedules` unchanged in shape.
- Modify: `src/server/protocol.ts` — `ScheduleRow` becomes `ScheduleEntryRow` (keep the export name and the shape union-compatible: `id`, `pipeline`, `nextAt`, `broken`, `off`).
- Test: `src/server/__tests__/schedule.test.ts` (extend).

**Interfaces:**
- Consumes: Task 1's reads, Task 2's `parseEntryKind`/`nextAfter`, `pipeline-door`'s `runPipeline` (Plan A Task 8) for launching by name.
- Produces: the engine's rules, each its own test:
  - an entry that is off (`enabled: false`, or its id in `schedules.disabled` — Task 4) fires nothing and on resume advances `nextAt` to the next instant after now (never a catch-up over the pause);
  - a slot that finds the lane full leaves `nextAt` unmoved (the next tick retries; a backlog packs into one run);
  - a slot skipped because its pipeline is disabled advances `nextAt` past it;
  - `catchUp: 'once'` packs the missed window at the next start; absent it fires nothing for the window;
  - the launch goes through the door with the entry's own project on the caller — `runPipeline({ ...env, cwd: entry.project ?? null }, { kind: 'schedule', id: entry.id, project: entry.project }, entry.pipeline, entry.args, { dedupeKey: schedule:<id>@<plannedAt ISO>, facts, caughtUp, draft })` — `facts`/`caughtUp`/`draft` are what the engine builds today (`plannedFacts`/`catchupFacts`, `schedules.ts:629`; `draft` from the definition's `seed` or the entry's `draftSeed`), and the door passes them straight into `launch(...)` — `cwd` is `string | null` (`FindPipelinesInput.cwd` takes `null`, never `undefined`: an absent project is `null`, and the project-level definitions are not read); the launch spec carries `pipeline` and `params` from the entry's `args`, `dryRun` from the entry, `source: { kind: 'schedule', id }` (the caller's own), `project: entry.project` (optional; absent, no project, and the run starts in the shell's default directory), and the claim stays record-first, as today;
  - the claim key stays `schedule:<id>@<plannedAt ISO>`.

- [ ] **Step 1: Write the failing tests** — one per rule above, over a temp host dir and an injected clock, mirroring the existing engine tests in the same file; plus, for the verbs: `scheduleAdd` from the model's shell refuses, an entry naming a broken pipeline or a missing required arg refuses and writes nothing (no trust record either), and an accepted one records trust in the pipeline's agent file (a plugin's file gets none).
- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the engine over entries + state; keep `mergeAdvances`'s re-read shape (the state file re-read on write, the same race the registry had).
- [ ] **Step 4: Run the tests to verify they pass.** `bun run typecheck`.
- [ ] **Step 5: Commit** — `"feat(schedules): the tick reads the entry file and its state; pause, skip and catch-up have their rules"`.

---

### Task 4: `schedules.disabled`, `schedules` on the daemon roots, and pause/resume verbs

**Files:**
- Modify: `src/config/schema.ts` — add `schedules: z.object({ disabled: z.array(z.string()) }).partial().optional()`; `DAEMON_ROOTS` already names `schedules` (Plan A Task 7); `isLeashKey` covers it (its `LEASH_ROOTS` addition).
- Modify: `src/server/protocol.ts` — `BrainClient` gains `schedulePause(id: string): Promise<WriteOutcome>`, `scheduleResume(id: string): Promise<WriteOutcome>`.
- Modify: `src/server/client.ts`, `src/server/local.ts` — the two verbs write the person's config (`config set schedules.disabled …` semantics: read, add/remove the id, write) — the same writer `config set` uses (`setConfigValue` / the config file writer in `config/load.ts`), never the shared file.
- Test: `src/server/__tests__/schedule.test.ts` (extend) + the schema test from Plan A Task 7.

**Interfaces:**
- Produces: `schedulePause('morning-digest')` writes the id into `config.schedules.disabled`; `scheduleResume` removes it; `schedulePause` on an id no entry carries is a no-op — the list is the person's own, it may name an id a shared file no longer carries, and the pause stays until resume; an entry with `enabled: false` in its file stays off whatever the list says (`off: 'file'`), an entry named by the list is `off: 'you'`.

- [ ] **Step 1: Write the failing tests**

```ts
test('pause writes the id into schedules.disabled and the entry shows off by you', ...)
test('resume clears it and advances nextAt past now', ...)
test('an entry with enabled: false is off in the file even when the list is empty', ...)
```

- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the verbs and the list check in the engine's off rule.
- [ ] **Step 4: Run the tests to verify they pass.** `bun run typecheck`.
- [ ] **Step 5: Commit** — `"feat(schedules): pausing is the person's own lever, not an edit of a shared file"`.

---

### Task 5: the migration out of the registry

**Files:**
- Create: `src/assistant/schedule-migrate.ts`
- Test: `src/assistant/__tests__/schedule-migrate.test.ts`

**Interfaces:**
- Consumes: `schedulesPath()` and the old `ScheduleRow` shape (`line, tz, agentFile, project, params?, draftSeed?, enabled, id`), `writePersonEntries`, a pipeline definition writer — `writePersonPipeline(name, def)` is a **new export added to `pipeline-defs.ts` in this task** (not in Plan A Task 2's Interfaces: that module only reads; this task adds the write — the same YAML shape, 0600 atomic; the row's `draftSeed` becomes the definition's `seed` key (Plan A Task 2), never text in `description`).
- Produces:
  - `export function migrateSchedulesRegistry(now: number): { ok: true; entries: number; definitions: number } | { ok: false; message: string }` — read once: for each distinct `agentFile` write `<hostStateDir()>/pipelines/<agent name>.yaml` (`agent: <name>`, `args` from the file's params as optional strings, `allow: []`, `seed` from the row's `draftSeed` when there was one), and an entry per registry row naming that pipeline, keeping `project` (optional — a row without one stays without), `tz`, `args: row.params`, and writing `catchUp: once` explicitly; the entries keep the registry ids; the state file gets each row's `nextAt`.
  - `export function registryMigrated(): boolean` / the once-mark: `<host state>/pipelines/schedules-migrated.json` (`{ at, entries }`) written after the pass; a daemon start calls the migration only when no mark exists and the registry file exists.

- [ ] **Step 1: Write the failing tests**

```ts
test('a registry row becomes a pipeline definition and an entry that names it', ...)
test('the entry keeps its id, project, tz and params; catchUp: once is explicit', ...)
test('one definition per agent file, however many rows name it', ...)
test('the nextAt values seed the state file', ...)
test('a second call after the mark does nothing', ...)
test('a registry that cannot be read leaves the mark unwritten', ...)
```

- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the migration and the mark; call it at the daemon's start beside the schedule tick (`src/server/daemon.ts`).
- [ ] **Step 4: Run the tests to verify they pass.**
- [ ] **Step 5: Commit** — `"feat(schedules): the old registry migrates into entries and generated pipeline definitions"`.

---

### Task 6: the CLI and its completion

**Files:**
- Modify: `src/main.ts` — `runSchedule` and `scheduleFlags`: `add <line> <pipeline>` (the line positional, no `--cron`), `--at` / `--every` for the two kinds, `--arg n=v` (renamed from `--param`), `--id <slug>`, `--project`, `--tz`, `--dry-run`, `--no-catch-up`; new `pause <id>` / `resume <id>`; `list` prints `id  kind  pipeline  next  off-by`; `history <id>` reads the same lane as before.
- Modify: `src/cli/completion.ts` — `scheduleIds` as today; complete `--at`, `--every`, `pause`, `resume`.
- Test: `src/cli/__tests__/cli.test.ts` (extend).

**Interfaces:**
- Produces: `flow-assist schedule add "0 9 * * *" release-notes --arg version=1.2.3`, `… add --at 2026-06-01T09:00:00+03:00 release-notes`, `… add --every 1h nightly-check`, `… pause morning-digest`, `… resume morning-digest`.

- [ ] **Step 1: Write the failing tests** — the four command lines above against a temp config dir, asserting the written entry (via `readScheduleFiles`) and the printed line.
- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the flags and the two new subcommands; the usage text names every flag.
- [ ] **Step 4: Run the tests to verify they pass.**
- [ ] **Step 5: Commit** — `"feat(cli): schedule takes a pipeline, the three kinds, args and pause/resume"`.
