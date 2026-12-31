# Pipelines A — definitions, arguments and the seam that carries a name — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a named pipeline exists as a file (or a plugin's `manifest.pipelines`), its typed arguments are checked against the agent file it names, and the launch seam, ledger and session carry the pipeline's name — the backend the other three plans build on.

**Architecture:** two pure modules — `yaml-lite.ts` (the YAML subset the two files use) and `pipeline-defs.ts` + `pipeline-args.ts` (the definition model, resolution and argument binding) — then additive fields on the existing seam: `PipelineLaunchSpec.pipeline`, `PipelineSource` kind `plugin`, `DedupeRecord.pipeline`, `RunRow.pipeline/sessionId/dryRun`, an additive `Session.source`, the run's own title, and `pipelines.disabled` in the config schema.

**Tech Stack:** TypeScript (Bun test, zod config schema), no new dependency (the YAML subset reader is ours; JSON input is accepted through `JSON.parse`).

**Spec:** `docs/internal/plans/2026-12-30-pipelines.md` (issue #192) — "Pipeline definition", "Types", "What the ledger says", "The screen" (the `source` shape and the run's title).

## How this plan is run

Subagent-driven: one fresh subagent per task, one fresh reviewer per task before the next starts. A task's own step runs **only its own test file**; the full gate (`bun run typecheck && bun run test:gate`) runs ONCE at the end of the last task of Plan D, never per task. `bun run typecheck` alone is run between tasks only when the task touches `src/server/protocol.ts`, `src/config/schema.ts` or `src/assistant/chat-commands.ts`.

## Global Constraints

- English for code, comments, docs and test names; the CHANGELOG entry lands in Plan D (one entry for the whole wave). Comments in the present tense — what the code does, never history.
- Commits: `Ruslan Gilmullin <mellonis@yandex.ru>`, no attribution trailers; src imports end `.js`, tests import `.ts`.
- Additive only: `HOST_API` stays 4 (`src/version.ts`), `Session.version` stays 1, a new record key is optional and an older reader ignores it.
- A test that waits with `await sleep(...)` needs its row in `SLEEP_DEBT` (`src/__tests__/helpers/no-silent-waits.test.ts`); a test file whose peak is over ~1 GB gets its figures in `COST` (`scripts/test-gate.ts`).
- A pipeline's name is the file's basename without `.yaml`, held to `NAME` (`src/assistant/agent-file.ts`) — the same grammar an agent file's name has.
- A broken definition is listed with its reason and never started; it becomes working when the file is fixed.

## Review Focus

- A pipeline whose `args` names an argument the agent file never declares, or that leaves a required `param` of the file undeclared, is a named error when the definitions are read — never a refusal at launch. Task 3.
- A definition whose `agent:` names nothing is `broken` with `agent-not-found`; `findPipelines` must not throw on a bad file — it collects the error and keeps the other files. Task 2.
- A `name:` written inside the YAML is refused as an unknown key, not silently used. Task 2.
- `sourceKeyOf` and `sourceLabel` are exhaustive over `PipelineSource`: a plugin's `run()` must never be labelled "an event from …" nor share an event's lane. Task 4.
- A plugin's `run()` never records trust in the agent file (only the person's own start does). Task 8.
- An event binding bypasses `allow`: the person chose the pipeline in `triggers.<rule>.pipelines`, and the plugin that raised the event is not asked to be in the definition's `allow`. Task 8 and Plan C Task 3.

---

### Task 1: `src/assistant/yaml-lite.ts` — the YAML subset reader

**Files:**
- Create: `src/assistant/yaml-lite.ts`
- Test: `src/assistant/__tests__/yaml-lite.test.ts`

**Interfaces:**
- Consumes: nothing (pure).
- Produces (later tasks rely on these exact names):
  - `export type YamlParsed = { ok: true; value: unknown } | { ok: false; error: string }`
  - `export function parseYaml(text: string): YamlParsed` — the error always starts `line N: ` (never a stack, never a file path).

The subset: block mappings (`key: value`, nested by indentation), block sequences (`- item`, `- key: value` items), scalars — plain (trimmed), single- and double-quoted, `true`/`false`, `null`/`~`, numbers; `#` comments to end of line outside quotes; a blank or comment-only line is skipped; the whole document may instead be JSON (its first non-space character `{` or `[` goes to `JSON.parse`). Refusals by name: a tab in the indentation, `|` or `>` block scalars, anchors/aliases (`&`, `*`), a duplicate key, a line indented deeper than its parent allows.

- [ ] **Step 1: Write the failing tests**

```ts
// mapping and scalars
test('a flat mapping reads as an object with typed scalars', ...)     // "a: 1\nb: true\nc: null\nd: \"x: y\"\n" → { a: 1, b: true, c: null, d: 'x: y' }
test('a nested mapping nests by indentation', ...)                    // "a:\n  b: 1\n" → { a: { b: 1 } }
test('a sequence of mappings is a list of objects', ...)               // "- p: x\n  n: 1\n- p: y\n  n: 2\n"
test('a sequence of scalars is a list', ...)                           // "- a\n- b\n"
test('a comment is dropped and a # inside quotes is not', ...)        // "k: \"a # b\"  # tail\n" → { k: 'a # b' }
test('JSON input is accepted', ...)                                    // '{"a": [1, 2]}' → { a: [1, 2] }
// refusals, each naming the line
test('a tab indent is refused with its line', ...)                    // "\ta: 1" → ok:false, /^line 1: /
test('a block scalar is refused', ...)                                // "a: |\n  x" → ok:false
test('an anchor is refused', ...)                                     // "a: &x 1" → ok:false
test('a duplicate key is refused', ...)                               // "a: 1\na: 2" → ok:false, line 2
```

- [ ] **Step 2: Run the tests to verify they fail.** `bun test src/assistant/__tests__/yaml-lite.test.ts` → FAIL, module missing.

- [ ] **Step 3: Implement `parseYaml`** — a line walk with an indent stack; the error is `line ${n}: ${what}` built by one helper `bad(line, what)`. Quoted strings are read before `#` stripping.

- [ ] **Step 4: Run the tests to verify they pass.** `bun test src/assistant/__tests__/yaml-lite.test.ts` → PASS.

- [ ] **Step 5: Commit** — `"feat(pipelines): a YAML subset reader for the pipeline and schedule files"`.

---

### Task 2: `src/assistant/pipeline-defs.ts` — the definition and its three sources

**Files:**
- Create: `src/assistant/pipeline-defs.ts`
- Test: `src/assistant/__tests__/pipeline-defs.test.ts`
- The person's directory: `path.join(hostStateDir(), 'pipelines')` (the function, not a constant — `hostStateDir()` is a temp dir under `bun test` and `config/load.ts:34` says so)

**Interfaces:**
- Consumes: `parseYaml` (Task 1); `PluginAgentSource`, `isLinkOut` (`src/assistant/agent-find.ts`); `readPluginManifest` (the loader's manifest reader — the same one `agent-find.ts` calls); `NAME` grammar from `agent-file.ts` (export it if it is not exported: `export const AGENT_NAME = /^[A-Za-z0-9-]+$/` and keep `NAME` as its old alias).
- Produces:
  - `export interface ArgSpec { type: 'string' | 'number' | 'boolean'; required?: boolean; default?: string | number | boolean; pattern?: string; enum?: readonly string[]; description?: string }`
  - `export interface PipelineOrigin { kind: 'project' | 'person' | 'plugin'; path: string; plugin?: string }`
  - `export interface PipelineDef { name: string; description?: string; agent: string; args: Record<string, ArgSpec>; allow: '*' | string[]; disabled: boolean; seed?: string; origin: PipelineOrigin }`
  - `export interface PipelineEntry { name: string; def?: PipelineDef; broken?: string }` — `broken` is a short reason (`bad file: …`, `unknown key "name"`, `agent not found: …`); exactly one of `def`/`broken` is set.
  - `export interface FoundPipelines { pipelines: PipelineEntry[]; shadowed: Array<{ name: string; origin: PipelineOrigin }>; errors: Array<{ path: string; message: string }> }`
  - `export interface FindPipelinesInput { config: Record<string, unknown>; cwd: string | null; plugins?: PluginAgentSource[]; personDir?: string }` — `cwd` null means no project: the project's directory is not read, the person's and the plugins' still are
  - `export function findPipelines(input: FindPipelinesInput): FoundPipelines` — the project's `.flow-assist/pipelines/*.yaml` from the **same base and gates `findAgents` uses** (`agent-find.ts:96-112`): `cwd === null` means no project; else `base = gitRootOf(realOf(path.resolve(cwd))) ?? realOf(path.resolve(cwd))`, the `.flow-assist/pipelines` dir read only when `shell.roots` is non-empty, it is `within` the roots and not `isLinkOut` (a link out is refused as an entry, as agent files are); then the person's `personDir ?? path.join(hostStateDir(), 'pipelines')` (**`hostStateDir()`, never plain `configDir()`: only `hostStateDir()` is a temp dir under `bun test`**, as `findAgents` uses for `agents`), then each plugin's `manifest.pipelines` (paths relative to the plugin directory, `within(real, realDir)`); precedence project > person > plugin, a loser listed in `shadowed`; sorted by name.
  - The document's own keys: `description`, `agent`, `args`, `allow`, `disabled`, `seed` — any other key (including `name`) is a `broken` entry naming the key. `seed` is an optional text the launch passes as `draft` (the field the schedule registry's `draftSeed` became); it is not an argument and never reaches `params`.

- [ ] **Step 1: Write the failing tests** (`pipeline-defs.test.ts`, a temp tree per test)

```ts
test('a file names the pipeline by its basename and reads its keys', ...)          // pipelines/release-notes.yaml → name 'release-notes', agent, args, allow
test('a name that is not the grammar is refused when the file is read', ...)       // pipelines/Bad Name.yaml → an error entry, not a throw
test('name: inside the document is an unknown key', ...)                          // "name: x\nagent: a" → broken mentions name
test('project beats person beats plugin', ...)                                     // same name in three places → the project's def, other two in shadowed
test('manifest.pipelines lists paths inside the plugin; a path outside is refused', ...)
test('allow is "*", a list, or absent — absent reads as []', ...)
test('a link-out .flow-assist/pipelines directory is not read', ...)               // isLinkOut, the agent-find rule
test('a project is read from its git root, like agents: a subdirectory sees the same file', ...) // cwd = <repo>/src → <repo>/.flow-assist/pipelines
test('cwd null reads no project pipelines; the person and plugin ones still come', ...)
test('the person dir is hostStateDir()-based, so a test sees a temp dir', ...)
test('a bad file does not stop the others', ...)                                   // one broken yaml, one good file → both listed
```

- [ ] **Step 2: Run the tests to verify they fail.**

- [ ] **Step 3: Implement `findPipelines`** — one `loadFile(path, origin, name)` returning `PipelineEntry`, collecting errors instead of throwing. The `args` shapes are read as `ArgSpec` in Task 3's `checkArgSpecs` (call it here; until Task 3 lands, a `args` that is not an object is `broken`).

- [ ] **Step 4: Run the tests to verify they pass.**

- [ ] **Step 5: Commit** — `"feat(pipelines): read pipeline definitions from the project, the person and plugin manifests"`.

---

### Task 3: `src/assistant/pipeline-args.ts` — the arguments and the agent file's params

**Files:**
- Create: `src/assistant/pipeline-args.ts`
- Test: `src/assistant/__tests__/pipeline-args.test.ts`

**Interfaces:**
- Consumes: `ArgSpec`, `PipelineDef` (Task 2); `Agent`, `AgentParam` from `agent-file.ts` (`{ name, optional }`).
- Produces:
  - `export function checkArgSpecs(args: Record<string, ArgSpec>): string | null` — the spec itself: a `pattern` that does not compile, an `enum` on a non-string, a `default` failing the spec's own rules — a sentence naming the key, or null.
  - `export function argsMatchParams(args: Record<string, ArgSpec>, params: readonly AgentParam[]): string | null` — the one-set-of-names rule: an `args` name the file never declares; a required `param` of the file (`optional === false`) that `args` leaves undeclared, or declares with `required: false` and no `default` (the run would pass `bindArgs` and then be refused by the launch's `needs parameters`); and an `args` name the file has but its own `default` is absent while the file's param is required and `args` says `required: false`. A **stricter** pipeline — `required: true` on a param the file marks optional — is fine: a pipeline may demand more than the file does, never less. → a sentence, or null.
  - `export function bindArgs(args: Record<string, ArgSpec>, given: Record<string, unknown>): { ok: true; values: Record<string, string> } | { ok: false; reason: 'invalid-args'; message: string }` — fills `default`, refuses a missing required one, a name never declared, a value of the wrong `type` (`number` accepts a numeric string), a `pattern` or `enum` mismatch; a non-string renders to text (`String(value)`); `values` is what `PipelineLaunchSpec.params` takes.
- A definition is **broken** (`argsMatchParams` returning a sentence) when it fails the agreement; `checkArgSpecs` failing is a broken file too.

- [ ] **Step 1: Write the failing tests**

```ts
test('defaults fill and a required missing value refuses', ...)                 // { type:'string', required:true } with {} → { ok:false, reason:'invalid-args' }
test('a name the spec never declared refuses', ...)                            // { extra: '1' } → invalid-args naming "extra"
test('type, pattern and enum are the filter', ...)                             // number 'x' → invalid-args; pattern ^\d+\.\d+$ on 'x' → invalid-args; enum ['stable'] on 'beta' → invalid-args
test('a non-string value renders to text', ...)                                 // { number: 3 } → { number: '3' }
test("args and the file's params are one set of names", ...)                    // args {v} vs params [{v, optional:false}] → null; args {v} vs params [] → sentence
test('a required param of the file that args leaves undeclared is an error', ...) // params [{v, optional:false}], args {} → sentence
test('a required param declared optional and defaulted nowhere is an error', ...) // params [{v, optional:false}], args {v:{type:'string',required:false}} → sentence
test('a stricter pipeline — required on an optional param — is fine', ...) // params [{v, optional:true}], args {v:{type:'string'}} → null
test('a bad pattern in the spec is named', ...)                                 // pattern '(' → sentence naming the key
```

- [ ] **Step 2: Run the tests to verify they fail.**

- [ ] **Step 3: Implement the three functions.** `bindArgs` is pure; it never touches the filesystem.

- [ ] **Step 4: Run the tests to verify they pass.**

- [ ] **Step 5: Commit** — `"feat(pipelines): typed arguments, and the args/params agreement check"`.

---

### Task 4: the seam carries the pipeline's name

**Files:**
- Modify: `src/server/protocol.ts` — `PipelineSource` gains `| { kind: 'plugin'; plugin: string }`; `PipelineLaunchSpec` gains `pipeline?: string`; `RunRow` gains `pipeline?: string; sessionId?: string; dryRun?: true; params?: Record<string, string>` (the params the run was launched with, so a ledger row re-runs with them — the claim's copy is pruned); `DedupeRecord` (in `src/assistant/runs-ledger.ts`) gains `pipeline?: string`.
- Modify: `src/assistant/runs-ledger.ts` — `sourceKeyOf`: `case 'plugin': return \`plugin:${source.plugin}\``; `recordDedupe`'s record takes `pipeline`.
- Modify: `src/assistant/pipeline-runs.ts` — `sourceLabel` gains the `plugin` case (`a plugin call from ${source.plugin}`); the claim gets `pipeline: spec.pipeline` when given; the row gets `pipeline`, `sessionId` and `dryRun` (the last from Task 6's flag; this task writes `sessionId` and `pipeline` only).
- Modify: `src/assistant/pipeline-runs.ts` and `src/server/protocol.ts` — **the project becomes optional on the seam**: `PipelineLaunchSpec.project?: string`; `PipelineRuns.problem` (`pipeline-runs.ts:628`) stops refusing a missing project (it stays a `string` check when the field is present); `projectOf` (`pipeline-runs.ts:99`) answers `{ path: string | null }` — an absent or blank project is `null`, not a refusal; `findAgents`/`findScopes` get `cwd: project ?? null` (their input already takes `null`: the person's and the plugins' files are still read, the project's is not); `c.shell.setCwd(project)` (`setCwd` takes `null` — the shell's default directory); `c.project` stays `null`, so `projectBlock` (AGENTS.md) reads nothing and the session record carries `project: null`. `shell.roots` is the person's config and stays as it is — a run without a project is not a sandbox.
- Test: `src/assistant/__tests__/runs-ledger.test.ts` (extend), `src/__tests__/pipeline-driver.rig.test.ts` (extend).

**Interfaces:**
- Consumes: existing `sourceKeyOf`, `sourceLabel`, `appendRun`.
- Produces: `sourceKeyOf({ kind: 'plugin', plugin: 'x' }) === 'plugin:x'`; a run launched with `spec.pipeline = 'release-notes'` writes `pipeline: 'release-notes'` on its claim and its row, and `sessionId` on the row; a launch with no `project` starts (no refusal `bad project — a project directory is required`), its row carries `project: null`, and a launch with a bad project still refuses by name.

- [ ] **Step 1: Write the failing tests**

```ts
// runs-ledger.test.ts
test('a plugin source is its own lane, not an event lane', ...)   // sourceKeyOf({kind:'plugin',plugin:'repo'}) === 'plugin:repo'
test('a claim carries the pipeline name when the launch names one', ...)
// pipeline-driver.rig.test.ts
test('the run row carries pipeline, sessionId and the trigger it came from', ...) // launch with pipeline: 'x' and source schedule → row.pipeline === 'x', row.sessionId === session id
test('a launch with no project starts in the shell default and reads no project file', ...) // no project → no refusal, cwd is the shell default, a project-level agent file under the old cwd is not found
test('a launch naming a project outside shell.roots still refuses by name', ...)
```

- [ ] **Step 2: Run the tests to verify they fail.**

- [ ] **Step 3: Implement** the three additive fields and the two switch cases. `fileOf` (the lane-to-file name) already sanitises and hashes, so `plugin:x` needs no change — check it.

- [ ] **Step 4: Run the tests to verify they pass.** `bun run typecheck` too (protocol changed).

- [ ] **Step 5: Commit** — `"feat(pipelines): the ledger and the row carry the pipeline's name; a plugin call has its own lane"`.

---

### Task 5: a run's own session source and title

**Files:**
- Modify: `src/assistant/sessions.ts` — `Session` gains `source?: RunSource` (an additive key, `version` stays 1); `SessionRow` gains `source?: RunSource`; `sessionRows` copies it.
- Modify: `src/assistant/pipeline-runs.ts` — at launch, `c.title = runTitle(spec)` and `c.source = …` (the record's own save carries it); the launch message's first line stays the host's voice but is no longer what the title is taken from.
- Test: `src/__tests__/pipeline-driver.rig.test.ts` (extend), `src/assistant/__tests__/sessions.test.ts` (extend).

**Interfaces:**
- Produces:
  - `export interface RunSource { kind: 'pipeline'; name: string; agent: string; trigger: PipelineSource }` (in `sessions.ts`; `PipelineSource` from `protocol.ts` — import the type only).
  - `export function runTitle(spec: { pipeline?: string; source: PipelineSource }): string` in `pipeline-runs.ts` — `release-notes · schedule morning-digest` (`schedule` + the entry's id), `release-notes · event repo/release-watcher` (`event` + `plugin/key`), `release-notes · you` (`person`), `release-notes · plugin repo` (`plugin`); no pipeline name → the source's own words.

- [ ] **Step 1: Write the failing tests**

```ts
test('a run titles its session "<pipeline> · <trigger>"', ...)      // schedule id s1 → 'release-notes · schedule s1'
test('an unknown pipeline falls back to the source words', ...)     // no pipeline → 'schedule s1'
test('the session record keeps the source across a reload', ...)    // save, load → row.source.trigger.kind === 'schedule'
```

- [ ] **Step 2: Run the tests to verify they fail.**

- [ ] **Step 3: Implement** `RunSource`, the additive save/read, and `runTitle`; set both at launch where the conversation is created (`pipeline-runs.ts` — the same place `caughtUp` is set).

- [ ] **Step 4: Run the tests to verify they pass.**

- [ ] **Step 5: Commit** — `"feat(pipelines): a run names its session and records where it came from"`.

---

### Task 6: `dryRun` — the rehearsal fact and the instruction line

**Files:**
- Modify: `src/server/protocol.ts` — `PipelineLaunchSpec` gains `dryRun?: boolean`.
- Modify: `src/assistant/pipeline-runs.ts` — `launchMessage` gains one fact `{ label: 'rehearsal', text: '' }` and one instruction line when `spec.dryRun`; the row gets `dryRun: true` (the field Task 4 declared).
- Test: `src/assistant/__tests__/pipeline-runs.test.ts` or `src/__tests__/pipeline-driver.rig.test.ts` (wherever `launchMessage` is tested today).

**Interfaces:**
- Consumes: `launchMessage(spec, agent, facts)`, `RunRow.dryRun`.
- Produces: with `dryRun: true` the message carries the fact `rehearsal` and the line `This is a rehearsal: make no writes and change nothing.` — the same shapes the other facts use.

- [ ] **Step 1: Write the failing tests**

```ts
test('a rehearsal launch frames the rehearsal fact and the instruction line', ...)
test('a normal launch has neither', ...)
test('a rehearsal is marked on its run row', ...)   // rig: row.dryRun === true
```

- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the flag in `launchMessage` (it takes `spec` already) and in the row.
- [ ] **Step 4: Run the tests to verify they pass.**
- [ ] **Step 5: Commit** — `"feat(pipelines): a rehearsal run is framed and marked as one"`.

---

### Task 7: `pipelines.disabled` — the person's lever in the config

**Files:**
- Modify: `src/config/schema.ts` — in the `pipelines` object add `disabled: z.array(z.string())`; add `'pipelines'` and `'triggers'` to `LEASH_ROOTS` (`schema.ts:29` — today `['ai','shell','web','fs','agents']`) and to `DAEMON_ROOTS` (which already names `pipelines`), and `'schedules'` to both (its `schedules.disabled` field lands in Plan B Task 4 — the root entries land here, so the leash and the daemon's read are never half-done).
- Test: `src/config/__tests__/marks.test.ts` (the marks/leash tests) and `src/config/__tests__/config.test.ts` — extend, no new file.

**Interfaces:**
- Produces: `config.pipelines.disabled: string[]`; `isLeashKey('pipelines.disabled') === true`; `isLeashKey('triggers.x') === true`; `isDaemonKey('pipelines.disabled') === true`.

- [ ] **Step 1: Write the failing tests** — the three assertions above.
- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** — the field and the two root lists.
- [ ] **Step 4: Run the tests to verify they pass.** `bun run typecheck`.
- [ ] **Step 5: Commit** — `"feat(pipelines): the person's disabled list and the leash roots for pipelines and triggers"`.

---

### Task 8: `src/assistant/pipeline-door.ts` — `canRun` and `run` for a caller

**Files:**
- Create: `src/assistant/pipeline-door.ts`
- Test: `src/assistant/__tests__/pipeline-door.test.ts`

**Interfaces:**
- Consumes: `findPipelines` (Task 2), `bindArgs`/`argsMatchParams` (Task 3), `config.pipelines.disabled` (Task 7), `resolveAgent` (`agent-find.ts`), the `PipelineRuns.launch` seam (`pipeline-runs.ts`).
- Produces:
  - `export type PipelineCaller = { kind: 'person'; project?: string } | { kind: 'plugin'; name: string; project?: string } | { kind: 'schedule'; id: string; project?: string } | { kind: 'event'; plugin: string; rule: string; project?: string }` — `project` is optional on every caller; absent, the run starts with no project (`A run without a project` in the spec). The caller is also the run's source: `export function sourceOf(caller: PipelineCaller): PipelineSource` maps `{ kind: 'person' }` → `{ kind: 'person' }`, `{ kind: 'plugin'; name }` → `{ kind: 'plugin', plugin: name }`, `{ kind: 'schedule'; id }` → `{ kind: 'schedule', id }`, `{ kind: 'event'; plugin; rule }` → `{ kind: 'event', plugin, key: rule }` (the source's `key` is the rule the ticket calls a rule).
  - `export type CanRun = { ok: true } | { ok: false; reason: 'not-found' | 'not-allowed' | 'disabled' | 'agent-not-found' | 'cap-reached'; message: string }`
  - `export type PipelineRunResult = { ok: true; sessionId: string } | { ok: false; reason: 'not-found' | 'not-allowed' | 'disabled' | 'invalid-args' | 'cap-reached' | 'agent-not-found'; message: string }` (add both to `src/server/protocol.ts` beside the other pipeline types and import them here — one declaration, the wire uses it too).
  - `export function canRunPipeline(env: PipelineDoorEnv, caller: PipelineCaller, name: string): Promise<CanRun>` — resolves the definition (missing → `not-found`; broken → `agent-not-found` when the agent is missing, else its reason as `not-found` with the message), `allow` (a person, a schedule entry and an event binding — all the person's own files — bypass `allow`; a plugin not named there → `not-allowed`), `pipelines.disabled`/`disabled: true` → `disabled`, the agent file trusted (`agents.accepted.json`) → `agent-not-found` when absent — **except for `{ kind: 'person' }`, who is not gated by trust at all: `canRun` passes, and the launch records the trust (`pipeline-runs.ts:562`), which is how a person's first run of a new file works**; a schedule, an event and a plugin may start only a file the record already accepts, the lane full → `cap-reached`.
  - `export function runPipeline(env: PipelineDoorEnv, caller: PipelineCaller, name: string, args?: Record<string, unknown>, opts?: { dryRun?: boolean; dedupeKey?: string; facts?: PipelineFact[]; caughtUp?: boolean; draft?: string }): Promise<PipelineRunResult>` — `facts`, `caughtUp` and `draft` are the launch's own fields the schedule seam already supplies (`plannedFacts`/`catchupFacts`, `schedules.ts:629`), passed straight through to `launch(...)`; — `canRun` first (its reason mapped into the result's reasons, `disabled` included), then `bindArgs` (`invalid-args`), then `launch({ agentFile, project: caller.project, source: sourceOf(caller), pipeline: name, params: values, dedupeKey, ...(opts?.facts ? { facts: opts.facts } : {}), ...(opts?.caughtUp ? { caughtUp: true } : {}), ...(opts?.draft !== undefined ? { draft: opts.draft } : {}) })` — the project is the caller's own (`caller.project`, optional; absent, the run starts with no project); `env.cwd` is only where the definitions are read from; the key is `opts.dedupeKey` when given (a schedule passes its `schedule:<id>@<instant>`, an event passes its `event:<plugin>:<rule>:<pipeline>:<capturesHash>`), else for a plugin `plugin:${caller.name}:${name}:${hashArgs(values)}`, else (a person's explicit run) a fresh key per call (`person:${name}:${crypto.randomUUID()}` — the person may run the same args twice); only `{ kind: 'person' }` calls `recordAgentStart`.
  - `export function hashArgs(values: Record<string, string>): string` — a stable short hash (sha-256 hex, first 16) over the sorted `k=v` pairs.
  - `export interface PipelineDoorEnv { config: Record<string, unknown>; cwd?: string | null; plugins?: PluginAgentSource[]; launch: (spec: PipelineLaunchSpec) => Promise<PipelineLaunchOutcome>; activeCount: () => number; recordTrust: (agent: FoundAgent) => void }` — `cwd` is the project the definitions are read for: a path, or `null`/absent for no project — either way the door reads the person's and the plugins' definitions only (no project-level ones). It is passed straight to `findPipelines`' `cwd: string | null`. A caller with a project of its own passes it on the caller, not the env.

- [ ] **Step 1: Write the failing tests**

```ts
test('an unknown pipeline is not-found', ...)
test('a plugin not in allow is not-allowed; a person, a schedule entry and an event binding are never', ...)
test('each caller is its own source; an event source carries the rule as key', ...)   // sourceOf: schedule → {kind:'schedule',id}, event → {kind:'event',plugin,key:rule}
test('a disabled pipeline is disabled for every caller', ...)
test('a missing or untrusted agent file is agent-not-found, and a plugin never records trust', ...)
test('the person may run an untrusted file: canRun passes and the launch records the trust', ...)
test('required args come from the caller, defaults fill, a bad one is invalid-args', ...)
test('a full lane is cap-reached', ...)
test("a plugin's call uses its own source and a default dedupeKey over (pipeline, args)", ...)   // source {kind:'plugin',plugin}, dedupeKey stable across calls with the same args
test('a fresh opts.dedupeKey overrides the default', ...)
test('facts, caughtUp and draft ride the door into the launch spec', ...)
test('a person runs the same args twice; a plugin does not', ...)   // two person calls → two sessions; two plugin calls with the same args → the second is dedupe-refused
```

- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the two functions over the `PipelineDoorEnv` seam — no filesystem reads other than through `findPipelines`.
- [ ] **Step 4: Run the tests to verify they pass.**
- [ ] **Step 5: Commit** — `"feat(pipelines): the door — canRun and run for a person, a plugin and a schedule"`.

---

### Task 9: the daemon's reads and the door on the wire

**Files:**
- Modify: `src/server/protocol.ts` — `BrainClient` gains `pipelineList(project?: string): Promise<PipelineListReply>`, `pipelineDetail(name: string, project?: string): Promise<PipelineDetailReply>`, `pipelineRun(name: string, args: Record<string, unknown>, opts?: { dryRun?: boolean; dedupeKey?: string; project?: string }): Promise<PipelineRunResult>`, `pipelineCanRun(name: string, project?: string): Promise<CanRun>` — `project` is optional on every verb: the chat client sends the session's project when it has one and nothing when it does not; `scheduleAdd`/`scheduleRemove`/`scheduleList` stay as they are in this plan — Plan B changes their spec to the entry shape — `PipelineRunsReply`/`pipelineRuns(sourceKey?, pipeline?)` gains the pipeline filter — `pipelineRuns(name)` reads every lane and filters rows by `row.pipeline === name`, not one lane: a pipeline's runs are the rows that carry its name, across the lanes its doors use (`schedule:<id>`, `event:<plugin>:<key>`, `plugin:<plugin>`, `person`); the reply types: `PipelineListReply = { ok: true; rows: PipelineEntry[]; shadowed: … ; errors: … }`, `PipelineDetailReply = { ok: true; entry: PipelineEntry; agent?: …; schedules: ScheduleRow[]; runs: RunRow[] } | { refused: string }` — `ScheduleRow` is the current name; Plan B Task 3 renames it `ScheduleEntryRow` and this reply follows in that task (Plan A lands first, so write `ScheduleRow` here and let B rename it — do not invent a second name) — `schedules` are the ones the desk has read (the current project and the projects it lists), never a daemon-wide scan; `runs` are the rows `pipelineRuns(name)` answered.
- Modify: `src/server/client.ts` — the four methods beside `pipelineLaunch` (`{ n, op: 'pipelineList' }` …).
- Modify: `src/server/local.ts` — the four handlers; `pipelineRun` goes through `runPipeline` with `{ kind: 'person' }` for the person's explicit run (the chat command), and `pipelineCanRun` through `canRunPipeline`; `pipelineRuns` filters rows by `row.pipeline`.
- Test: `src/__tests__/pipeline-driver.rig.test.ts` (extend: a `scheduleAdd`-style round trip through a real brain) or the repo's brain-local test (`src/server/__tests__/local*.test.ts` — pick the one that already calls `pipelineLaunch`).

**Interfaces:**
- Produces: the four client methods; `pipelineDetail` returns one read that both `/pipeline show` and the desk's `Enter` draw.

- [ ] **Step 1: Write the failing tests** — `pipelineList` lists a definition placed in the temp project; `pipelineDetail('x')` gives its agent and runs; `pipelineRun('x', { version: '1.2.3' })` answers `{ ok: true, sessionId }`; a bad arg answers `{ ok: false, reason: 'invalid-args' }`; `pipelineCanRun` answers `{ ok: true }`.
- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the four verbs on both ends.
- [ ] **Step 4: Run the tests to verify they pass.** `bun run typecheck`.
- [ ] **Step 5: Commit** — `"feat(pipelines): the daemon lists, shows and runs a pipeline by name"`.

---

### Task 10: the plugin's door on `host.services.pipelines`, and `docs/plugins.md`

**Files:**
- Modify: `src/runtime/services.ts` — `PipelinesService` gains `run?: (pipeline: string, args?: Record<string, unknown>, opts?: { dryRun?: boolean; dedupeKey?: string; project?: string }) => Promise<PipelineRunResult>` and `canRun?: (pipeline: string, opts?: { project?: string }) => Promise<CanRun>` — `opts.project` optional; absent, the run starts with no project; re-export the two types from `protocol.ts`.
- Modify: `src/server/brain-plugins.ts` — `BrainPluginInput` gains `runPipeline?` and `canRunPipeline?`; the two members are attached only when the daemon passes them (an older host has none — the additive rule).
- Modify: `src/server/daemon.ts` — pass the two functions through where `launchPipeline`/`triggerPipeline` are passed.
- Modify: `docs/plugins.md` — a section under the pipeline capability: `manifest.pipelines`, `run(pipeline, args, opts)` (`opts.dryRun`, `opts.dedupeKey`), `canRun(pipeline)`, each member checked for presence before use; `HOST_API` stays 4.
- Test: `src/__tests__/plugin-pipelines.test.ts` (extend).

**Interfaces:**
- Consumes: `runPipeline`/`canRunPipeline` (Task 8), `PluginPipelineSpec` and `pipelineLaunchSpec` (`brain-plugins.ts`).
- Produces: `host.services.pipelines.run(name, args, opts)` and `.canRun(name)` present in a brain plugin; absent in a client half and on an older host.

- [ ] **Step 1: Write the failing tests**

```ts
test('a brain plugin sees run and canRun and they reach the door', ...)
test('a host without the door leaves the members absent, not throwing', ...)   // build brainPluginApi without the two inputs
test('a plugin not in allow is told not-allowed, in the seam's own words', ...)
```

- [ ] **Step 2: Run the tests to verify they fail.**
- [ ] **Step 3: Implement** the members and the docs section; no version bump.
- [ ] **Step 4: Run the tests to verify they pass.** `bun run typecheck`.
- [ ] **Step 5: Commit** — `"feat(pipelines): a plugin runs a pipeline by name, and docs/plugins.md names the members"`.
