# Pipelines D — the screen: commands, the desk, the picker, the docs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the person sees and drives it all: three chat commands that open a pipeline desk (Pipelines · Schedules · Triggers) shaped like the session picker, runs readable in the session picker by their own title and source, the usage page, the CHANGELOG entry, the `ops` skill — and the gate green once at the end of the wave.

**Architecture:** a pure desk state machine (`src/assistant/pipeline-desk.ts`, as `session-picker.ts` is for sessions), a view that draws it and maps keys to intents (`src/views/pipeline-desk.ts`), a handful of cases in the assistant plugin's command switch, and the `P` key beside `J`.

**Tech Stack:** TypeScript + React/flowtty through `ui` (the assistant plugin's existing chat surface), `scripts/ui-frames.ts --expect` for the drawn frames.

**Spec:** `docs/internal/plans/2026-12-30-pipelines.md` (issue #192) — "The screen: the pipeline desk, and runs in the session picker".

## How this plan is run

Subagent-driven, as Plans A–C. Per task only its own test file (plus `bun run ui:check` in Task 1 and Task 3, since those change what is drawn). **The full gate runs ONCE, in Task 7: `bun run typecheck && bun run test:gate && bun run ui:check`.**

## Global Constraints

- English everywhere, present-tense comments; commits `Ruslan Gilmullin <mellonis@yandex.ru>`; the CHANGELOG entry in the same commit as the behaviour it names.
- A key's symbol is never written by hand: `bindingGlyph(keys[action])` / `host.keyCap(action)` for a bound key, `keyGlyph(...)` for a fixed one.
- A modal/picker draws in the host's own frame; the desk is a picker in the session picker's shape — a pure state, one `notice` line, keys that refuse with a reason.
- Every command joins `CHAT_COMMAND_DEFS` (`src/assistant/chat-commands.ts`) so Tab completes it and a plugin command cannot take the name; `scripts/ui-frames.ts`'s literal `1/33` moves to `1/36` in the same commit as the three commands.
- Nothing the model may write: `triggers`, `pipelines.disabled`, `schedules.disabled` stay out of reach (Plans A and B).

## Review Focus

- An empty desk tab says what is missing and what makes one; a tab whose rows are all filtered out says so. Task 2.
- `e`/`p` on a pipeline whose definition says `disabled: true` turns nothing on — the desk says `off in the file`. Task 2 and 3.
- `^X ^X` refuses to remove anything that is not in the person's own files, naming the file to edit. Task 2 and 3.
- `next run` on the Pipelines tab counts only the schedules the desk read — no scan. Task 2.
- A test that drives the desk uses the pure state machine, not the rendered frame — the frames check only the key glyphs and the drawn rows. Task 2 and 3.

---

### Task 1: the three chat commands

**Files:**
- Modify: `src/assistant/chat-commands.ts` — `CHAT_COMMAND_DEFS` gains `{ name: 'pipeline', description: '…', values: ['list', 'show', 'run', 'status', 'enable', 'disable'] }`, `{ name: 'schedule', description: '…', values: ['list', 'add', 'pause', 'resume', 'remove'] }`, `{ name: 'triggers', description: '…', values: ['list', 'pause', 'resume'] }`.
- Modify: `src/plugins/assistant.ts` — the command switch (`case 'sessions'` lives at `assistant.ts:3743`): each `list` opens the desk on its tab (Task 3 — until then it prints a `note` line of the same rows); `/pipeline run <name> [k=v …] [--dry-run]` calls `client.pipelineRun` with the session's project (`c.shell.cwd()` / `SessionRow.project`) when it has one, and with no project when it does not; `/pipeline enable|disable <name>` and `/schedule pause|resume <id>` and `/triggers pause|resume <rule>` call their verbs; `/pipeline show|status <name>` print `client.pipelineDetail`.
- Modify: `scripts/ui-frames.ts` — `1/33` → `1/36` in its three frames (`ui-frames.ts:187-191`).
- Test: `src/assistant/__tests__/chat-commands.test.ts` (extend, or the file that already asserts the command list), `src/__tests__/ui-frames-expect.test.ts` covers the frames.

**Interfaces:**
- Produces: `/pipeline list|show <name>|status <name>|run <name> …|enable <name>|disable <name>`; `/schedule list|add <line> <pipeline>|pause <id>|resume <id>|remove <id>`; `/triggers list|pause <rule>|resume <rule>`. `/schedule add <line> <pipeline>` builds the entry shape (`{ pipeline, cron: line }`, or `--at` / `--every` instead of the line) and calls `client.scheduleAdd(spec)` — the same shape the CLI's `add` builds (Plan B Task 6), never a second form.

- [ ] **Step 1: Write the failing tests**

```ts
test('the three commands are in the chat command list and cannot be taken by a plugin', ...)
test('/pipeline show prints the detail the daemon read', ...)
test('/pipeline run passes the args and the dry-run flag through', ...)
test('/schedule pause writes the id into the person list', ...)
```

- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the definitions, the switch cases and the count.
- [ ] **Step 4: Run the tests to verify they pass**, and `bun run ui:check`.
- [ ] **Step 5: Commit** — `"feat(chat): /pipeline, /schedule and /triggers are the contract"`.

---

### Task 2: `src/assistant/pipeline-desk.ts` — the desk's state machine

**Files:**
- Create: `src/assistant/pipeline-desk.ts`
- Test: `src/assistant/__tests__/pipeline-desk.test.ts`

**Interfaces:**
- Consumes: nothing but types — `PipelineEntry` (Plan A Task 2), `ScheduleEntryRow` (Plan B Task 1), `TriggerRow` (Plan C Task 1), `RunRow` (`protocol.ts`).
- Produces:
  - `export type DeskTab = 'pipelines' | 'schedules' | 'triggers'`
  - `export type DeskScope = 'on' | 'off' | 'all'`
  - `export interface DeskData { pipelines: PipelineEntry[]; schedules: ScheduleEntryRow[]; triggers: TriggerRow[]; runs: Record<string, RunRow[]> }` (runs by pipeline name — what `pipelineDetail` / `pipelineRuns(name)` gave the desk) — `schedules` are the person-level entries (there is no project-level schedule file), `triggers` are the person's config bindings, `pipelines` are the definitions the desk has read (project-level ones only for a project the desk knows). `pipelineDetail(name)` returns the runs; the desk reads them once when it opens and re-reads only after an intent that changes them (a run, a toggle) — never per keystroke, never a `pipelineRuns` call per row.
  - `export interface DeskRow { tab: DeskTab; id: string; label: string; detail: string[]; off?: 'file' | 'you'; broken?: string; nextAt?: string | null; runs?: RunRow[] }` — a run row's args for `r` come from `RunRow.params` (a new optional field, written at the run's end beside `sessionId`; the claim's `params` is the same data and is pruned) — a row with no params offers no `r`
  - `export interface DeskState { tab: DeskTab; scope: DeskScope; filter: string; cursor: number; notice: string; open?: DeskRow }`
  - `export function openDesk(tab: DeskTab, data: DeskData): DeskState`
  - `export function deskRows(state: DeskState, data: DeskData): DeskRow[]` — the scoped, filtered rows, in the order the spec's table names (name, agent, argument count, next run, last outcome — the last outcome of the newest run of any door)
  - `export type DeskKey = 'up' | 'down' | 'tab' | 'enter' | 'escape' | 'r' | 'e' | 'p' | 'remove' | 'new' | { char: string }`
  - `r` on a ledger row re-runs with `RunRow.params` (declared in Plan A Task 4, not here); a row without them refuses `no args recorded`
  - `export function deskStep(state: DeskState, key: DeskKey, data: DeskData): { state: DeskState; intent?: DeskIntent }` — `DeskIntent` is `{ kind: 'run'; pipeline: string } | { kind: 'runAgain'; row: RunRow } | { kind: 'toggle'; tab: DeskTab; id: string; on: boolean } | { kind: 'remove'; tab: DeskTab; id: string } | { kind: 'new'; tab: 'pipelines' | 'schedules' } | { kind: 'openSession'; sessionId: string }` — no I/O in the module: the view performs the intent and re-reads.
  - Empty-tab and empty-scope notices come from `deskRows`/`deskStep` (`no pipelines yet — ^N makes one`, `no schedule entries`, `no bindings — a rule is bound in your config under triggers`, `N off — Tab shows all`).

- [ ] **Step 1: Write the failing tests**

```ts
test('Tab scopes on/off/all and groups by project with the current first', ...)
test('the filter narrows rows on every keystroke and Esc clears it before closing', ...)
test('an empty tab says what makes one; an empty scope says N off', ...)
test('e/p on a pipeline disabled in its file refuses and says off in the file', ...)
test('^X ^X on an entry outside the person files refuses with the file to edit', ...)
test('r on a ledger row re-runs with the same args; on a schedule row runs its pipeline', ...)
test('the last outcome of a pipeline is its newest run across every door', ...)
```

- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the pure state machine — no React, no client calls.
- [ ] **Step 4: Run the tests to verify they pass.**
- [ ] **Step 5: Commit** — `"feat(desk): the pipeline desk's state machine — three tabs, scopes, keys and refusals"`.

---

### Task 3: the desk drawn, the `P` key, and the list commands opening it

**Files:**
- Create: `src/views/pipeline-desk.ts` (a view module beside `src/views/modals.ts`, drawing in the host's frame)
- Modify: `src/plugins/assistant.ts` — the `keys` table gains `pipelineDesk: 'P'`; the key handler opens the desk on the Pipelines tab wherever the chat has the keyboard (beside `sessions`/`work`, `assistant.ts:4927`, `5202`, `5636`); the three `list` commands of Task 1 open it on their tab; the desk's intents call the client verbs and re-read.
- Test: `src/__tests__/pipeline-desk.e2e.test.ts` (new: a driven frame — `openDesk`, `deskStep`, the drawn frame has the tab labels and the notice), `scripts/ui-frames.ts` frames for the desk if the desk is drawn there.

**Interfaces:**
- Consumes: `DeskState`, `deskStep`, `deskRows` (Task 2); the client verbs of Plans A–C.
- Produces: `P` opens the desk; `Enter` on a pipeline opens the detail panel (description, agent with its scope/skills/model, args, `allow`, schedules and bindings that start it, last runs); `Enter` on a run opens its session (`{ kind: 'openSession' }`) — a row with no `sessionId` resolves by claim, else shows `session gone` and `Enter` is not offered.

- [ ] **Step 1: Write the failing tests** — the frame carries the three tab labels and the first row; `P` opens it; `Enter` on a ledger row with a session id opens that session.
- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the view, the key binding and the intent loop.
- [ ] **Step 4: Run the tests to verify they pass**, and `bun run ui:check`.
- [ ] **Step 5: Commit** — `"feat(desk): P opens the pipeline desk; /pipeline, /schedule and /triggers list land on their tab"`.

---

### Task 4: the session picker tells a run apart

**Files:**
- Modify: `src/assistant/session-picker.ts` — the row's drawing gains the source line drawn from `SessionRow.source` (`pipeline · schedule`, `pipeline · event repo/release-watcher`, `pipeline · you`), when the row is a run's.
- Modify: `src/plugins/assistant.ts` — `mapPickerRows` passes `source` through; `Enter` on a live run opens it as any live session of this brain (check it is not refused: the brain reports its own live conversation as `ours`, mapped to `here`).
- Test: `src/__tests__/session-picker.e2e.test.ts` (extend).

**Interfaces:**
- Consumes: `SessionRow.source` / `RunSource` (Plan A Task 5).
- Produces: a run's row in the picker says where it came from and keeps its own title (`release-notes · schedule 09:00`).

- [ ] **Step 1: Write the failing tests** — a row with `source` draws its words; a row without draws none; `Enter` on a `here` row offers open.
- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests to verify they pass.**
- [ ] **Step 5: Commit** — `"feat(sessions): a pipeline run's row says where it came from"`.

---

### Task 5: `docs/usage.md` and `CHANGELOG.md`

**Files:**
- Modify: `docs/usage.md` — the section "Pipelines that run themselves" (line ~2030) gains: the pipeline definition (the YAML, `args`, `allow`, `disabled`), the schedule files (three kinds, `args`, `catchUp: once`, `dryRun`), the `triggers` binding, the commands and the desk (the keys table), pause and enable levers (`pipelines.disabled`, `schedules.disabled`, `triggers.<rule>.paused`), the CLI's new flags.
- Modify: `CHANGELOG.md` — under `## Unreleased`, one entry for the wave (the named pipeline, the schedules file, the triggers, the desk), each line naming what a person now does; version `0.3.1` in `package.json` + `src/version.ts` (`hostVersion()`), or a separate release commit per the repo's habit — the plan takes the release commit as its own step only if the person asks.
- Test: `src/__tests__/docs*.test.ts` if the repo has a docs test (check `grep -rln "docs/usage.md" src --include=*.test.ts`); otherwise none.

**Interfaces:** the documented contract.

- [ ] **Step 1: Write the docs** — every fact from the spec, in the person's words.
- [ ] **Step 2: Check the section numbering and any doc test** — `grep -rln "usage.md" src/__tests__ | head`.
- [ ] **Step 3: Commit** — `"docs(usage): the pipelines page — the file, the schedule, the trigger, the desk"`.

---

### Task 6: the `ops` skill for the three files

**Files:**
- Create: `plugins-available/ops/skills/pipeline-authoring/SKILL.md` (`--- name, description ---` front matter, body routing into `docs/usage.md` headings with the `«§ …»` citation the other skills use).
- Modify: `plugins-available/ops/manifest.json` — `skills` gains `skills/pipeline-authoring`; `plugins-available/ops/README.md` says what it ships.
- Modify: `src/__tests__/plugin-skills.e2e.test.ts` — the citation test gains a source per skill: `docs/plugins.md` for the two plugin skills, `docs/usage.md` for the new one (`«§ …»` checked against that page's `## ` headings). #193 Task 2 also touches this file (adds the agent-authoring skill's `usage.md` source): run the two sequentially — this task first (the pipeline-authoring entry), then #193 Task 2 (the agent-authoring entry) — or merge the source-map change into one commit. The file's `SKILLS` shape is the same in both: `Array<{ path: string; doc: 'plugins.md' | 'usage.md' }>`.
- Test: the same file.

**Interfaces:**
- Produces: a skill that cites «§ Pipelines that run themselves» of `docs/usage.md` and the sub-headings it leans on — the definition, the schedule entry, the trigger binding, the commands and the desk — each checked against the page before commit (`grep -n '^#' docs/usage.md`); it says where a definition, a schedule entry and a trigger binding live, the name-from-basename rule, `args`/`allow`/`disabled`, the three kinds, `catchUp: once`, `dryRun`, that `triggers` is the person's alone (the model cannot and must not bind), and the dedupe rules.

- [ ] **Step 1: Write the failing test** — the skill cites only headings that exist in the page it names; no version numbers (`hostApi`, `alpha.`). 
- [ ] **Step 2: Run the test to verify it fails.**
- [ ] **Step 3: Write the skill and the manifest changes.**
- [ ] **Step 4: Run the test to verify it passes.**
- [ ] **Step 5: Commit** — `"docs(ops): an authoring skill for pipelines, schedules and trigger bindings"`.

---

### Task 7: the gate, once

**Files:** none (unless the gate names one).

- [ ] **Step 1: Run the whole gate**

```bash
bun run typecheck
bun run test:gate
bun run ui:check
```

Expected: `typecheck` clean; every shard passes (fresh-process shards — a single `bun test` over the whole suite dies, exit 137); `ui:check` green. A new heavy test file gets its figures in `scripts/test-gate.ts` `COST`; a test with `await sleep(...)` its row in `SLEEP_DEBT`.

- [ ] **Step 2: Fix what the gate names, re-run the single failing shard** (`bun run test:gate -- <shard>` — check `scripts/test-gate.ts` for the flag) — the whole gate again only when a fix touches another shard.

- [ ] **Step 3: Commit** if anything changed — `"test: the wave's gate"`.
