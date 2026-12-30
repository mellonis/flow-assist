# Scope layer — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Release:** this is the **0.3.0** candidate. It is a minor because the scope layer is a new feature, not because `HOST_API` moves: `manifest.scopes` is an additive manifest field and AGENTS.md bumps `HOST_API` only for a change a plugin built for the previous number would break on — an older host ignores an unknown manifest field (`readPluginManifest`, `compat.ts:77`), so **`HOST_API` stays 4** (ruling 12). Everything that shipped since 0.2.5 (the archive scope, the second-press keys, the hint rows and `?` keys) rides in the same CHANGELOG section — the release commit collects it, the scope work does not re-describe it.

**Goal:** GitHub issue #185 — a named scope: the exact tool allow-list a run sees, the skills mode (`none | listed | preload`), the prompt parts it drops, its model ref and its leash; `include` composition over scopes, the two built-ins `global` and `bare`, and plugin-shipped scopes.

**Architecture:** Pure modules do the thinking — `scope-file.ts` parses one file, `scope-find.ts` finds the files in the three places, `scope-resolve.ts` resolves an `include` chain to one flat `ResolvedScope`. The run carries that value (`ChildSpec.scope`, `Conversation.scope`); `conversation-turn.ts` reads it when it assembles the prompt, `agent.ts` reads it when it builds the tool list, `model-roles.ts` reads it for the model ref. No parser imports the host.

**Tech Stack:** TypeScript 7 (native tsc), Bun 1.4, React 19 + flowtty, zod 4.

**Spec:** GitHub issue #185 on mellonis/flow-assist (its "Settled here" list is the decision record) plus the Rulings below.

## Rulings (decisions the issue leaves open)

1. **Scope file syntax.** The same header-between-`---` shape as the agent file (`agent-file.ts`), keys: `description` (optional), `include`, `exclude`, `tools`, `skills`, `drop`, `model`, `auto`, `writes`. Unknown or repeated key, malformed value, unclosed header: an error naming file and 1-based line; a file with any error is not a scope. Cap 32 KiB (`AGENT_FILE_CAP`).
2. **`drop:` is the prompt-parts key** — a comma-separated list of `agents-md`, `memory`, `agents-list`, `children`, `summary`, `screens`, or the single word `all`. `all` is what `bare` means.
3. **`skills:` in a scope is the mode** (`none` | `listed` | `preload`); the preloaded names are always the agent file's own `skills:` list, read only when the resolved mode is `preload`. Omitted in a scope that inherits: the last scope in the chain that states one wins; in `global` it is `preload`; a scope that names nothing and inherits nothing is `bare`, so `none`.
4. **`auto` / `writes` in a scope are the leash** — last scope in the chain wins, and the person's `agents.maxAuto` cap still applies (`agentAutoMode`). A scope never raises a run above the cap.
5. **`global` and `bare` are built-in, not files.** A project, person or plugin file named `global` or `bare` is refused with a line saying the name is built-in. `global` = every tool, `skills: preload`, `drop: []`, no model, no leash — today's behaviour exactly. `bare` = no tools, `skills: none`, `drop: all`.
   - `preload` is today's behaviour: the index is shown AND the agent file's own `skills:` names are preloaded into the prompt. `listed` is the index alone, with no preload. `none` drops the index, the `skill` tool and any preload. So `scope: global` on a file that names skills preloads them exactly as it does now.
6. **A scope with no `include` key is `bare`** (the ticket's rule), plus its own keys: `include` absent and `tools:` given → those tools only. `include: []` is the same as absent.
7. **A scope's `tools:` replaces the agent file's `tools:`** (group ids) when the scope is resolved; an agent file with no `scope:` keeps today's behaviour (`core` plus the named groups, `agentToolGroups`).
8. **Exact-name allow-list needs a new filter beside `allowGroups`.** `AgentOpts.allowTools?: readonly string[]` — the names are the names the MODEL sees: bare (`read_file`, `todo`, `tools_load`) or clash-qualified with a COLON (`notes:card`) — never a slash (`repo/read_file` is not a tool name; the group is `repo`, the tool is `read_file`). When present, only the named tools survive `withheld`, and `core` gets no exemption (`agent.ts:978-979`). A call to a name the scope does not list answers the existing `Error: Unknown tool: <name>` (`agent.ts:1684`), never a tool that is silent.
   - **A scoped run sends its allow-list in full, every round** — `toolLoading` is `'all'` for that run. Under the default `onDemand` every non-`core` tool is only INDEXED (`deferredTools`, `tool-loading.ts:96`) and reached through `tools_load`, which a scope is not obliged to allow, so an allow-listed tool would be sent as an index line the model cannot call. `tools_load` therefore needs no opt-in: it is simply a name in the list, and a scoped run never uses the on-demand path.
9. **The model ref resolves against today's vocabulary.** `role` is the model-quality mark until the rename task lands; a scope's `model:` is a class name (`default` | `fast` | `deep`) or `<provider>/<id>`. A class resolves within the run's provider — the `provider` argument of `resolveModelRef`, which the caller passes as the run's provider (the chat's `providerOf()`; a child never leaves its parent's), and when the argument is absent the marked-default provider is used. A ref that names a provider ignores the argument. The ladder is `default` → first available → nearest class; an unresolved ref is a note and the run keeps the conversation's model, never an error.
10. **Scopes are for agent starts in this arc.** A schedule/trigger (#110, #112, both open) gains its `scope:` field when it gains its `provider:`; the resolver takes a provider argument today so nothing needs rewriting then.
11. **`/scope <name>`** sets the scope on the next `/subagent` start in this chat; `/scope` alone lists the scopes found (project, person, plugin, built-ins) and `scope: none` clears it. Not config JSON, not a session key.
12. **`HOST_API` stays 4.** `manifest.scopes` is additive: an older host parses the manifest and ignores the unknown field, a plugin that declares no `scopes` is unaffected, and the changelog's precedent is to keep the number for additive changes (a plugin checks the member is there). No manifest's `hostApi` is edited, no plugin is broken by the release, and the CHANGELOG says the field is additive.
13. **Trust covers the resolved scope, not only the agent file.** `agentTrusted` compares the sha-256 of the agent file's own bytes (`agent-file.ts:41`, `agent-trust.ts`) — and the model can write project files. A trusted agent file naming `scope: local` would let the model rewrite `.flow-assist/scopes/local.md` and change the tool list, the leash and the model without touching the agent file's hash. A person's start therefore records the agent file's hash **and** the hash of every scope in the resolved `include` chain (scope id → hash); a scope that changed since the record makes the agent untrusted (`changed`) until the person starts it once. A plugin's scope follows the plugin's trust, like its agent files, and has no record.
14. **Scope names resolve across `FoundScopes`** — every source shares one namespace, so a project scope may `include` a person's or a plugin's scope and vice versa; only the precedence of a name (project > person > plugin) differs. `resolveScope` takes the whole `FoundScopes`, and a shadowed scope is listed as shadowed but never resolved by its plain name.

## Global Constraints

- Comments in English, present tense, no history ("used to", "now", "no longer") — AGENTS.md.
- Pure modules stay pure: `scope-file.ts`, `scope-find.ts`, `scope-resolve.ts` take their inputs (config, cwd, plugins, now) as parameters; no `Date.now()` inside.
- A file read through `realOf` inside `shell.roots` (`isLinkOut`), the agent-file cap 32 KiB, shadowing kept not lost — the same rules `findAgents` holds.
- Every refusal names the file and the 1-based line, like `parseAgentFile`; a run-level refusal is worded for the model, never a trust command.
- A must-not ("does not offer", "does not send") gets its own test at the consumer — change-discipline §5.
- **Gate policy.** Every task: `bun run typecheck` plus `bun test <its own files>` — fast, and enough to commit on. The full gate (`bun run typecheck && bun run test:gate`, fresh processes, sharded) runs at four boundaries and nowhere else: after **Task 3** (resolution semantics other tasks lean on), after **Task 5** (prompt assembly is shared by every conversation kind), after **Task 6** (`agent.ts` tool filtering is shared by every consumer), after **Task 9** (the plugin contract and its manifest validation), and a final time at Task 10. Not after Tasks 1, 2, 4, 7, 8, 11 unless a task there touches shared code.
- One commit per task; conventional commit messages.
- The release commit is its own commit, `chore(release): 0.3.0`, touching every `package.json` and plugin `manifest.json` that carries the host version plus `src/version.ts` (`hostVersion()`), exactly as `chore(release): 0.2.5` (6922cf71) did. `HOST_API` stays 4 (ruling 12) — no manifest's `hostApi` changes in this arc.

## Review Focus

- A cycle in `include` (`a` includes `b`, `b` includes `a`) terminates with a readable error, not a hang or a stack overflow.
- `exclude` after the union removes a tool a parent brought in, and removes one the scope itself lists (not an error).
- Order of `include` changes nothing for `tools` / `drop`, and everything for `skills` / `model` / leash.
- A scope with `tools: [repo/read_file]` sends no `core` tool and no `tools_load`; an agent file with no `scope:` still sends core.
- The prompt loses exactly the dropped parts and nothing else (`workerSystem` and `subagentHead` lines in `conversation-turn.ts:463-466`).
- `drop: [agents-md]` removes `projectBlock` only; the frame note, the language note and the work prompt stay.
- The whole arc is one minor: `hostVersion()` 0.3.0, `package.json` 0.3.0, every plugin manifest's `version` 0.3.0, and `@flow-assist/remote` / `plugin-ui` versions all agree; `HOST_API` is still 4 and no manifest's `hostApi` changed.
- A tool name in a scope is the model's name (bare or `plugin:name`), never a slash form; a scoped run sends its allow-list in full with no `tools_load` unless the list names it.
- A scope file changed after the agent's start record makes the agent untrusted (`changed`), and a plugin's scope follows the plugin's trust.

---

### Task 1: Scope file — parse (`scope-file.ts`)

**Files:**
- Create: `src/assistant/scope-file.ts`
- Test: `src/assistant/__tests__/scope-file.test.ts`

**Interfaces:**
- `export type ScopeSource = { kind: 'project' } | { kind: 'person' } | { kind: 'plugin'; plugin: string };`
- `export type SkillsMode = 'none' | 'listed' | 'preload';`
- `export type DropPart = 'agents-md' | 'memory' | 'agents-list' | 'children' | 'summary' | 'screens';`
- `export interface Scope { name: string; description?: string; include: string[]; exclude: string[]; tools: string[] | null; skills: SkillsMode | null; drop: DropPart[] | 'all' | null; model?: string; auto: AgentAuto | null; writes: TaskWrites | null; path: string; source: ScopeSource; hash: string; }`
- `export interface ScopeError { path: string; line: number; message: string }`
- `export type ParsedScope = { ok: true; scope: Scope } | { ok: false; errors: ScopeError[] };`
- `export const SCOPE_KEYS = ['description', 'include', 'exclude', 'tools', 'skills', 'drop', 'model', 'auto', 'writes'] as const;`
- `export const SCOPE_CAP = 32 * 1024;`
- `export function parseScopeFile(file: string, content: string | Uint8Array, source?: ScopeSource): ParsedScope`
- `export function scopeNameOf(file: string): string | null` (same `NAME` grammar as `agentNameOf`).

- Keys are the ticket's "What we want" list: `include`, `exclude`, `tools`, `skills`, `drop`, `model`, `auto`, `writes` (plus `description`). `drop:` is the name this plan gives the ticket's unnamed bullet "which context parts to drop"; the ticket names the parts (AGENTS.md, memory, agents list, children, summary, screens) but not the key. An unknown key is an error, as in `parseAgentFile`.

- [ ] **Step 1:** Tests: minimal file (`include: [global]`) parses; every key round-trips; unknown key names the allowed keys; duplicate key names the first line; unclosed header refused; a bad `skills:` mode refused naming the three; `drop: all` vs `drop: a, b`; a name with `/` refused (`<plugin>/<name>` is a reference, not a file name); `tools:` empty or whitespace-only → `[]`; `tools:` with no value refused as a line-numbered error; `model:` empty refused; cap applied by the finder, not the parser.
- [ ] **Step 2:** Implement; run `bun test src/assistant/__tests__/scope-file.test.ts`; commit.

### Task 2: Scope finder (`scope-find.ts`) — three places, precedence, built-ins

**Files:**
- Create: `src/assistant/scope-find.ts`
- Test: `src/assistant/__tests__/scope-find.test.ts`

**Interfaces:**
- `export const PROJECT_SCOPES_DIR = path.join('.flow-assist', 'scopes');`
- `export interface FoundScope extends Scope { id: string; }` — `id` is `name` or `<plugin>/<name>`.
- `export interface FoundScopes { scopes: FoundScope[]; shadowed: FoundScope[]; failed: FailedScope[]; errors: ScopeError[]; projectRead: boolean; projectDir: string | null; personDir: string; }`
- `export interface FindScopesInput extends FindAgentsInput {}`
- `export function findScopes(input: FindScopesInput): FoundScopes`
- Precedence: project > person > plugin, as `findAgents`; a plugin's from `manifest.scopes` (a list of paths inside the plugin, refused when not); a file named `global` or `bare` is refused as built-in.
- `export const BUILTIN_SCOPES: readonly ('global' | 'bare')[] = ['global', 'bare'];`
- `export function resolveScopeName(raw: string, found: Pick<FoundScopes, 'scopes' | 'failed'>): { ok: true; scope: FoundScope } | { ok: false; reason: 'unknown' | 'ambiguous' | 'broken'; message: string; candidates?: string[] }` — the `resolveAgent` shape, built-ins included.

- [ ] **Step 1:** Tests: project/person/plugin loading, project beats person, person beats plugin, shadowed kept, a link out of the roots refused, > 32 KiB refused, a file named `global` refused, `resolveScopeName('global')` and `('bare')` succeed without a file; each `FoundScope` carries its `hash` (sha-256 of the file's bytes, `agentHash`) for ruling 13's trust record.
- [ ] **Step 2:** Implement; run the test; commit.

### Task 3: Scope resolution — `include`, `exclude`, the last-wins fields (`scope-resolve.ts`)

**Files:**
- Create: `src/assistant/scope-resolve.ts`
- Test: `src/assistant/__tests__/scope-resolve.test.ts`

**Interfaces:**
- `export interface ResolvedScope { name: string; tools: string[]; skills: SkillsMode; preload: string[]; drop: DropPart[]; model?: string; auto: AgentAuto | null; writes: TaskWrites | null; }`
- `export function resolveScope(id: string, found: FoundScopes, opts?: { seen?: readonly string[] }): { ok: true; scope: ResolvedScope } | { ok: false; message: string }`
- Resolution: depth-first over `include` in order; `tools` and `drop` are a set (union across the chain, then the file's own, then `exclude` removes from the resolved set — including tools the file itself listed); `skills`, `model`, `auto`, `writes` are last-wins along the chain (later `include` entry after earlier, the file itself last); `global`/`bare` from `BUILTIN_SCOPES`; a cycle answered `include cycle: a → b → a`; an unknown name `scope "x" is not found`.
- `export const GLOBAL_SCOPE: ResolvedScope` and `export const BARE_SCOPE: ResolvedScope` for tests.
- A cycle is an error naming the chain it walked — `include cycle: a → b → a` — never a hang, a stack overflow or a silent stop; the message names the file the cycle was found at.

- [ ] **Step 1:** Tests: `include: [global]` resolves to everything; an empty file resolves to `bare`; `include: [global]` + `exclude: [safari/close_tab]` removes a parent tool; `exclude` of a tool the file lists removes it; order of two includes does not change `tools`/`drop` but changes `skills`/`model`/`auto`; a cycle errors; unknown name errors; a plugin scope included as `<plugin>/<name>`.
- [ ] **Step 2:** Implement; run the test; commit.

### Task 4: `scope:` in the agent file + `planAgentStart` carries the resolved scope

**Files:**
- Modify: `src/assistant/agent-file.ts` (`AGENT_KEYS`, `Agent.scope?`), `src/assistant/agent-model.ts` (`AgentStartPlan`, `planAgentStart`), `src/assistant/agent-start.ts`
- Test: `src/assistant/__tests__/agent-file.test.ts`, `src/assistant/__tests__/agent-model.test.ts`

**Interfaces:**
- `Agent.scope?: string` — the key `scope:` in the header; a name or `<plugin>/<name>`.
- `AgentStarter` gains `scopes?: () => FoundScopes`; absent → a file that names a scope fails the start with `@id names scope "x", which is not found here`.
- `AgentStartPlan` gains `scope?: ResolvedScope` and `scopeNote: string` (the notes a resolved scope produces: shadowed, an unresolved model ref).
- `planAgentStart`: resolve the scope, put it on the plan; when a scope is present, `toolGroups` is not used (the scope's `tools` replace the file's groups — ruling 7).
- Trust (ruling 13): the record gains a `scopes` list beside the agent file's hash — one entry per scope in the resolved `include` chain, each `{ id: string; hash: string }`, the hash being the sha-256 of that scope file's bytes (the same `agentHash` the finder already computes, Task 2). `agentTrusted` compares the recorded list with the chain the current files resolve to: any missing entry, any changed hash, any new scope in the chain makes the agent `changed` (untrusted) until the person starts it once. The record shape is `{ agentHash: string; scopes: { id: string; hash: string }[] }`. A plugin's scope has no record, like a plugin's agent file.

- [ ] **Step 1:** Tests: `scope:` parses and round-trips; an unknown scope name refuses the start with a readable line; an agent file with no `scope:` keeps `toolGroups` exactly as today; a scope with `tools:` makes the plan carry the scope and `toolGroups` unset; editing a scope file after a recorded start makes the agent `changed` (untrusted) until the person starts it again; editing a scope a chain includes does the same.
- [ ] **Step 2:** Implement; run `bun test src/assistant/__tests__/agent-file.test.ts src/assistant/__tests__/agent-model.test.ts`; commit.

### Task 5: Prompt assembly drops the named parts and honours the skills mode

**Files:**
- Modify: `src/assistant/conversation-types.ts` (`ChildSpec.scope?: ResolvedScope`), `src/assistant/conversation.ts` (store it on the child), `src/assistant/conversation-turn.ts` (`agentsNowOf`, `skillsNowOf`, `workerSystem`, `subagentHead` around 247-273 and 447-466), `src/plugins/assistant.ts` (pass the scope into `begin`)
- Test: `src/assistant/__tests__/conversation-turn.test.ts` (or the nearest existing prompt-assembly test), a new `src/__tests__/scope-prompt.e2e.test.ts` if the unit path cannot show it

**Interfaces:**
- `Conversation.scope: ResolvedScope | null = null`; copied from `ChildSpec.scope` at child create.
- `agentsNowOf` / `skillsNowOf` return `''` when the scope's `drop` holds `agents-list` and when `skills` is `none` respectively.
- `workerSystem` / `subagentHead`: each part is conditional on `c.scope?.drop` — `projectBlock` (absent when `agents-md`), `memoryBlock` (absent when `memory`), `childrenBlock` (absent when `children`), `summaryBlock` (absent when `summary`). `screens` exists only on the chat shape (`chatSystem`, `conversation-turn.ts:457`), so `drop: [screens]` is accepted by the parser and is a no-op in this arc — scopes apply to agent starts only (ruling 10), and a child has no screens block to drop. Say so in the parser's doc comment rather than refusing the value: the key stays valid for a future chat scope, where it will drop the screens block.
- `skills: none` drops the `skill` tool as well, through the same `withheld` set `allowTools` uses in Task 6 — one filtering path, not two. `listed` keeps the index alone (no preload); `preload` is today's behaviour (index plus the agent file's own `skills:` names).

- [ ] **Step 1:** Tests: a scope with `drop: all` produces a prompt with none of those blocks; `drop: [agents-md]` removes only `projectBlock`; `skills: none` removes the index and withholds `skill`; `global` produces today's prompt byte for byte.
- [ ] **Step 2:** Implement; run the touched tests; commit. Then run the **full gate**: every conversation kind (chat, subagent, agent start) goes through this same prompt assembly, so the gate shows no kind regressed.

### Task 6: Exact tool allow-list — `allowTools` beside `allowGroups`

**Files:**
- Modify: `src/assistant/agent.ts` (`AgentOpts.allowTools`, the `allowed`/`withheld` sets at 978-979, `readTools`), `src/assistant/conversation.ts` (~1636 pass `allowTools` from the child's scope), `src/assistant/agent-model.ts` (scope → `allowTools`)
- Test: `src/assistant/__tests__/agent.test.ts` (or the tool-loading test file), `src/assistant/__tests__/tool-loading.test.ts`

**Interfaces:**
- `AgentOpts.allowTools?: readonly string[]` — the resolved scope's exact-name allow-list. `allowGroups` stays the agent file's group ids and is used **only when no scope is named**: the two are never active together (a scope replaces the file's `tools:`, ruling 7).
- One filtering path, not two: `allowTools` compiles into the same `withheld` set `readTools` already builds (`agent.ts:978` — today `allowGroups` fills it from the complement of the allowed groups). With `allowTools` present, every tool whose real name is not in the list joins `withheld`; `core` gets no exemption; `tools_load` is offered only when its name is listed. `toolsToSend` needs no new parameter.
- `skills: none` (Task 5) withholds `SKILL_TOOL` through that same set, never through a second mechanism.
- No new parameter on `toolsToSend` (`tool-loading.ts:200`): a scoped run passes `toolLoading: 'all'`, so every tool left in `catalog` after `withheld` is sent in full on every round. `tools_load` is a name in the list or it is not there. A call to a name the scope does not list answers the existing model-facing `Error: Unknown tool: <name>` (`agent.ts:1684`) — no new wording, because a withheld tool is never in `toolByName`. The message stays worded for the model, not for the person (Global Constraints).

- [ ] **Step 1:** Tests: `allowTools: ['read_file']` sends exactly that tool, in full, and no `tools_load`; `allowTools: ['todo']` sends `todo` and not `memory`; `allowTools: []` sends no tools; a call to `memory` when only `todo` is allowed answers `Unknown tool: memory`; with `allowTools` absent the behaviour is byte-identical to today (the `core` always-on test stays green). Use real registry names — `read_file` from `plugins-available/repo/src/tools.ts:366`, `todo` from `src/loader/tools-core.ts:548` — never a slash form.
- [ ] **Step 2:** Implement; run the tests; commit.

### Task 7: Model ref — class or `<provider>/<id>`

**Files:**
- Modify: `src/assistant/model-roles.ts` (a resolver for a scope's `model:`), `src/assistant/agent-model.ts` (call it, put the result in the plan's `model`), `src/config/schema.ts` only if a load-time check is needed
- Test: `src/assistant/__tests__/model-roles.test.ts`

**Interfaces:**
- `export type ModelRef = { kind: 'class'; name: string } | { kind: 'ref'; provider?: string; id: string };`
- `export function parseModelRef(raw: string): ModelRef` — `default | fast | deep` is a class; `<provider>/<id>` is a ref; anything else is `{ kind: 'ref', id }` (a bare model id within the run's provider).
- `export function resolveModelRef(ai: unknown, ref: ModelRef, provider?: string): { model?: string; note?: string }` — a class resolves within the run's provider by the ladder `asked class → default → the first model that provider holds`; a class neither the provider nor any other holds is answered by `default`. The "nearest class" step is per requested class, not one global order: asking for `deep` walks `deep → fast → default`, asking for `fast` walks `fast → default`. A ref with a provider resolves against that provider; never an error, always a note when the exact ask was not met.
- A config load check (`config/schema.ts` or `config/load.ts`): **across all providers, at least one model carries `role: 'default'`** — the one error flow-assist makes itself, and the check is global, not per provider: a provider with no default of its own is fine while another holds one (that is what `firstModel`/`baseModel` already read, `model-roles.ts:19-25`). It runs **once at load**, never at resolve: a run that asks for a class with no model never errors, it falls back (ladder above).

- [ ] **Step 1:** Tests: `fast` held → it; `fast` absent, `default` held → default plus a note; a provider with no `default` of its own while another provider holds one → the first model that provider holds plus a note (the global check passes); a config with no `default` anywhere → refused at load; `ollama/llama3` resolves against `ollama` regardless of the chat's provider; `deep` asked, only `fast` held → `fast` plus a note.
- [ ] **Step 2:** Implement; run the tests; commit.

### Task 8: `/scope` command and picker

**Files:**
- Modify: `src/assistant/chat-commands.ts` (the `scope` def), the chat's completion hook (`chatComplete` in the chat — `/resume` is special-cased there because its values are read at completion time and `ChatCommandDef.values` is static, `chat-commands.ts:10`), the chat's command runner (`runChatCommand`), `src/assistant/command-panel.ts` (the picker rows), `src/plugins/assistant.ts`
- Test: the command test file, `src/__tests__/scope-command.e2e.test.ts`

**Interfaces:**
- `/scope` — lists the scopes found (`project`, `person`, `plugin`, built-ins) with a one-line description, the current pending choice marked; `/scope <name>` sets it for the next `/subagent` start; `/scope none` clears it.
- The chat's pending scope is a field on the conversation (`pendingScope: string | null`). It is **consumed by the next `/subagent @name` start and cleared by that start** — it never persists past one start. A regular chat turn (a message, a tool round) neither consumes nor clears it: the person may set it, talk, then start the subagent. Only a `/subagent` start, `/scope none`, or `/scope <other>` changes it. `/scope` alone lists and marks the pending name; `/scope none` clears it before any start; the start's own answer names the scope it used so the person sees it was taken.

- [ ] **Step 1:** Tests: `/scope` lists built-ins and files; `/scope global` then `/subagent @x` starts the child with `global` and the pending scope is cleared; a second `/subagent` without `/scope` runs the chat's own (proves the one-shot consumption); `/scope none` clears before any start; the picker rows complete from the found names.
- [ ] **Step 2:** Implement; run the tests; commit.

### Task 9: Plugin `manifest.scopes` — contract and docs

**Files:**
- Modify: `src/loader/compat.ts` (manifest validation for `scopes`), `docs/plugins.md`, `plugins-available/ops/skills/plugin-{create,migrate}/SKILL.md` (re-read, citation test), `examples/notes/` if the contract change reaches it. **`src/version.ts` is not touched: `HOST_API` stays 4 (ruling 12).**
- Test: `src/__tests__/plugin-skills.e2e.test.ts`, `src/__tests__/example-notes.e2e.test.ts`, a manifest test

**Interfaces:**
- `manifest.json` gains `"scopes": ["scopes/base.md", …]` — paths inside the plugin directory, the same rule as `agents`, addressed as `<plugin>/<name>`.
- `manifest.scopes` is additive: `HOST_API` stays 4, no manifest's `hostApi` is edited, and a plugin that declares no `scopes` is unaffected. A plugin that declares `scopes` runs on an older host too (the field is ignored there); `docs/plugins.md` says so, and says a plugin may check the member is there. `docs/plugins.md` documents the field and its trust rule; the CHANGELOG line says what a plugin author adds.

- [ ] **Step 1:** Tests: a plugin manifest with `scopes` loads its scopes; a path outside the plugin is refused; a plugin's scope follows the plugin's trust (untrusted plugin → its scope is not offered); a host at `HOST_API` 4 still loads a plugin that declares `scopes` (the field is additive).
- [ ] **Step 2:** Implement; run the plugin contract tests; commit.

### Task 10: Docs, CHANGELOG, full gate

- [ ] **Step 1:** `docs/usage.md` — scope files, `include`/`exclude`, `global`/`bare`, `/scope`, the exact tool allow-list (names as the model sees them: bare or `plugin:name`), the trust rule (a changed scope makes the agent trust-again); `docs/config.md` — the class ladder and the `default` requirement; a `CHANGELOG.md` **Unreleased** entry for the scope layer (the existing Unreleased entries stay as they are — they ride the same release); `docs/plugins.md` already done in Task 9.
- [ ] **Step 2:** Run `bun run typecheck && bun run test:gate`; fix failures; commit.
- [ ] **Step 3:** Final whole-branch review against #185 by a fresh reviewer (change-discipline §7): reads the ticket's "Settled here" and the diff, not this plan's reasoning.

### Task 11: Release 0.3.0

**Files:**
- Modify: `CHANGELOG.md` (`## Unreleased` → `## 0.3.0`), `package.json`, `packages/remote/package.json`, `packages/plugin-ui/package.json`, `plugins-available/*/manifest.json` (`version` only), `plugins-available/*/package.json`, `src/version.ts` (`hostVersion()` only — `HOST_API` stays 4)
- Test: the `hostVersion()`-vs-`package.json` test, `src/__tests__/plugin-skills.e2e.test.ts` (the version numbers it pins), `pluginCompat` tests

**Interfaces:**
- `hostVersion()` returns `'0.3.0'`; `HOST_API` stays 4.
- Every plugin manifest's `version` is `0.3.0` and its `hostApi` stays 4.
- The CHANGELOG section is the release note: one heading, the entries already in Unreleased followed by the scope layer's own.

- [ ] **Step 1:** Bump the versions only (no API number), rename the CHANGELOG heading; update the tests that pin the numbers.
- [ ] **Step 2:** Run `bun run typecheck && bun run test:gate` and `bun run test:binary` — `FLOW_ASSIST_BINARY_TEST=1 bun test src/__tests__/binary.test.ts`: the entry is a Bun-runnable `src/cli.ts`, it loads `main.js` through `withProductionDefault` and never assigns `NODE_ENV` itself, and `bun src/cli.ts --version` prints the version `package.json` holds (so the bump is visible). AGENTS.md asks for it before a release because a compiled binary skips a plugin run from source with an `exports` field; fix failures; commit `chore(release): 0.3.0`.
- [ ] **Step 3:** Push and tag `v0.3.0` once the person says so.
