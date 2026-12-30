# Pipelines C — an event starts a pipeline — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a plugin's structured event `{ rule, captures, dryRun? }` starts the pipelines the person bound to that rule — once per (rule, pipeline, captures), with the captures as the pipeline's arguments and nothing else from the note.

**Architecture:** the `triggers` subtree in the person's config, a pure `src/assistant/triggers.ts` (rule validation, payload reading, dedupe key, the capture→argument path), and one wiring point — the daemon's `pushPluginEvent` (`src/server/daemon.ts`), which today only fans the event to listening apps.

**Tech Stack:** TypeScript (Bun test), Plan A's `pipeline-door` (`runPipeline`, `canRunPipeline`) and `pipeline-args` (`bindArgs`), the existing dedupe registry (`src/assistant/runs-ledger.ts`).

**Spec:** `docs/internal/plans/2026-12-30-pipelines.md` (issue #192) — "Event binding", "Enable and pause: where the flags live".

## How this plan is run

Subagent-driven, as Plan A: per task only its own test file; the full gate once at the end of Plan D. `bun run typecheck` alone when the task touches `src/server/protocol.ts` or `src/config/schema.ts`.

## Global Constraints

- English everywhere, present-tense comments; commits `Ruslan Gilmullin <mellonis@yandex.ru>`.
- `triggers` is the person's alone: unmarkable, in `isLeashKey` (Plan A Task 7 already put it there), read-only in `config_schema`.
- The payload `{ captures, dryRun? }` is all the host reads; the note text is display-only and never reaches a prompt.
- After `when` (the argument spec: `type`, `pattern`, `enum`): a required argument with no capture means that pipeline does not start; a capture no argument declares is dropped with a log line.
- A refused launch (`cap-reached`, `disabled`, `agent-not-found`, `invalid-args`) releases the claim, so the next observation of the same event may start it. A rehearsal neither reads nor writes a claim.
- A rule with `.` or `/` is refused, and the plugin that pushed it is told (`pushPluginEvent` returns the refusal in its own channel — the log line, the fanout still carries the event to apps).

## Review Focus

- Two pipelines bound to one rule each start their own run: the dedupe key carries the pipeline (`event:<plugin>:<rule>:<pipeline>:<capturesHash>`). Task 2.
- A capture the pipeline's spec does not declare never reaches the model — dropped with a log line. Task 2.
- An event whose captures miss a required argument starts nothing and is not an error the plugin hears about. Task 2.
- `dryRun: true` on the event starts the run with `dryRun` and writes no claim — a rehearsal never blocks and never spends the real event's claim. Task 2.
- The post's text (the note the bus also carries) never enters the prompt or the dedupe key. Task 1.

---

### Task 1: the `triggers` subtree and its two verbs

**Files:**
- Modify: `src/config/schema.ts` — `triggers: z.record(z.string().regex(/^[^./]+$/), z.object({ pipelines: z.array(z.string()), paused: z.boolean().optional(), project: z.string().optional() })).optional()` — `project` optional; absent, the run starts with no project — the record's value type is what makes `config set triggers.<rule>.pipelines '[…]'` and `…paused true` reach their keys (`getSchemaAtPath` descends a `record` into its value type).
- Modify: `src/server/protocol.ts` — `BrainClient` gains `triggersList(): Promise<TriggerRow[]>`, `triggersPause(rule: string): Promise<WriteOutcome>`, `triggersResume(rule: string): Promise<WriteOutcome>`; `export interface TriggerRow { rule: string; pipelines: string[]; paused: boolean; project?: string }`.
- Modify: `src/server/client.ts`, `src/server/local.ts` — the three verbs; pause/resume write `triggers.<rule>.paused` through the same config writer Plan B Task 4 uses.
- Test: the schema test (Plan A Task 7's file), `src/server/__tests__/triggers.test.ts` (new).

**Interfaces:**
- Produces: `export function listTriggers(config: Record<string, unknown>): TriggerRow[]` in `src/assistant/triggers.ts` (the file Task 2 also builds — this task creates it with just this, sorted by rule).

- [ ] **Step 1: Write the failing tests**

```ts
test('a triggers entry round-trips through the schema and is read-only to the model', ...)   // isLeashKey, config_schema mark
test('config set triggers.release-watcher.pipelines reaches the rule key', ...)             // getSchemaAtPath
test('pause writes triggers.<rule>.paused true and resume clears it', ...)
test('a rule with a dot is refused by the schema', ...)
```

- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the subtree and the three verbs.
- [ ] **Step 4: Run the tests to verify they pass.** `bun run typecheck`.
- [ ] **Step 5: Commit** — `"feat(triggers): the person's trigger bindings, listed and pausable"`.

---

### Task 2: `src/assistant/triggers.ts` — rule, captures, dedupe key

**Files:**
- Modify: `src/assistant/triggers.ts` (created in Task 1)
- Test: `src/assistant/__tests__/triggers.test.ts`

**Interfaces:**
- Consumes: `bindArgs`, `ArgSpec` (Plan A Task 3), `PipelineDef` (Plan A Task 2), `findPipelines`, `hashArgs` (Plan A Task 8).
- Produces:
  - `export const RULE_NAME = /^[^./]+$/`
  - `export function ruleRefusal(rule: string): string | null`
  - `export function parseEventPayload(payload: unknown): { ok: true; captures: Record<string, unknown>; dryRun: boolean } | { ok: false; message: string }` — `payload` must be an object; `payload.captures` an object of scalars when present; `payload.dryRun === true` is a rehearsal; anything else is a message (and the call still raises a log line, never a throw).
  - `export function eventDedupeKey(plugin: string, rule: string, pipeline: string, values: Record<string, string>): string` — `event:${plugin}:${rule}:${pipeline}:${hashArgs(values)}`
  - `export function capturesFor(def: PipelineDef, captures: Record<string, unknown>, log: (line: string) => void): Record<string, unknown>` — drops the names the spec does not declare (with a log line) and keeps the rest; nothing else is passed on.

- [ ] **Step 1: Write the failing tests**

```ts
test('a rule with a dot or a slash is refused by name', ...)
test('the payload is captures plus an optional dryRun; the note text is never read', ...)
test('a capture no argument declares is dropped and logged', ...)
test('the dedupe key names plugin, rule, pipeline and the captures — and no note text', ...)
test('the key is stable across the order of the captures', ...)
```

- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the four functions (pure).
- [ ] **Step 4: Run the tests to verify they pass.**
- [ ] **Step 5: Commit** — `"feat(triggers): the rule, the captures and the key an event is fired under"`.

---

### Task 3: the wiring — an event starts what its rule is bound to

**Files:**
- Modify: `src/server/daemon.ts` — inside `pushPluginEvent` (`daemon.ts:294`), after the broadcast: call the trigger engine with the stamped event (`plugin`, `kind` = the rule, `payload`); a refusal of the rule is logged once per plugin/rule.
- Modify: `src/assistant/pipeline-runs.ts` — the rehearsal claim rule: `claimAndStart` gates both `seenDedupe` and `recordDedupe` on `spec.dryRun` — a rehearsal reads no claim and writes none ("A rehearsal neither reads nor writes a claim", the spec's Once per event paragraph); until this lands, `dryRun` is framing only.
- Modify: `src/server/local.ts` — `LocalBrain` exposes `fireTrigger(plugin, rule, payload)` (or the daemon calls a small engine object built with the same `runPipeline` seam `pipeline-door.ts` takes), so a test can drive it without a socket.
- Create: `src/assistant/trigger-engine.ts` — the loop over bound pipelines: for each pipeline of the rule (not paused), `bindArgs` → `runPipeline(env, { kind: 'event', plugin, rule, project: binding.project }, name, args, { dryRun, dedupeKey: eventDedupeKey(plugin, rule, name, values) })` — the caller is `{ kind: 'event'; plugin; rule; project? }`, not `{ kind: 'plugin'; name }`: the binding is the person's, the plugin is the event's raiser, the rule is the source's key, and `project` is the binding's own (optional; absent, no project); a `{ ok: false, reason }` that means "refused before it started" releases the claim (`forgetDedupe`, as the schedule seam retires its reservation); a rehearsal passes `dryRun` and the door writes no claim.
- Test: `src/__tests__/triggers.rig.test.ts` (new; keep it under ~400 MB — no socket, drive `LocalBrain` directly, the way `pipeline-driver.rig.test.ts` does).

**Interfaces:**
- Produces: `export interface TriggerRunHost { config: Record<string, unknown>; cwd?: string | null; plugins?: PluginAgentSource[]; launch: …; activeCount: () => number; recordTrust: …; log: (line: string) => void }` — the `PipelineDoorEnv` of Plan A Task 8 with `cwd?: string | null` (a trigger has no project of its own; the binding's project is on the caller, never the env) and `export async function fireTrigger(env: TriggerRunHost, event: { plugin: string; rule: string; payload: unknown }): Promise<TriggerOutcome>` with `export interface TriggerOutcome { started: string[]; skipped: Array<{ pipeline: string; reason: string }> }`.

- [ ] **Step 1: Write the failing tests**

```ts
test('a bound rule starts each pipeline bound to it, once per (rule, captures)', ...)
test('the same event again starts nothing (claim)', ...)
test('a second pipeline of the same rule still starts its own run', ...)
test('a missing required capture starts nothing, and nothing is claimed', ...)
test('a full lane releases the claim, and the same event starts it when the lane is free', ...)
test('a paused rule starts nothing', ...)
test('a rehearsal starts with dryRun and leaves no claim behind', ...)   // PipelineRuns.claimAndStart: seenDedupe and recordDedupe are skipped for spec.dryRun
test('a rehearsal is not blocked by a real event claim', ...)
test('a rule with a dot is refused and logged', ...)
```

- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the engine and the daemon wiring.
- [ ] **Step 4: Run the tests to verify they pass.** `bun run typecheck`.
- [ ] **Step 5: Commit** — `"feat(triggers): a plugin's event starts the pipelines its person bound to the rule"`.
