# Scopes name the skills they preload (`skills-list:`) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a scope file names the skills it wants preloaded (`skills-list: <plugin>/<name>, …`), the resolver unions them along the include chain, the runs preload the agent file's `skills:` first and then the scope's — with an origin label in every refusal and a note when skills were named but the mode did not preload them — and `plainlog` ships its `journal` scope using it.

**Architecture:** three pure pieces first (`scope-file.ts` parse, `scope-resolve.ts` union and derivation, `agent-skills.ts` dedupe and wording), then the three start sites that call `preloadSkills` (`agent-model.ts`, `conversation-turn.ts`, `plugins/assistant.ts`) and the surfaces that print skills (`scope-command.ts` listing, `agent-trust.ts` y/n, docs), then the plainlog plugin in the sibling repo.

**Tech Stack:** TypeScript (Bun test), no new dependency, no protocol/wire change.

**Spec:** issue #194 — "Scopes: a scope names the skills it preloads (`skills-list:`)".

## How this plan is run

Subagent-driven: one fresh subagent per task, one fresh reviewer per task before the next starts. A task's own step runs **only its own test files** plus `bun run typecheck`; the full gate (`bun run typecheck && bun run ui:check && bun run test:gate`) runs ONCE, at the end of Task 6. A test that waits with `await sleep(...)` needs its row in `SLEEP_DEBT` (`src/__tests__/helpers/no-silent-waits.test.ts`); a new heavy test file's figures go in `COST` (`scripts/test-gate.ts`).

## Global Constraints

- English for code, comments, docs and test names; comments in the present tense — what the code does, never history. Commits: `Ruslan Gilmullin <mellonis@yandex.ru>`, no attribution trailers; src imports end `.js`, tests import `.ts`.
- Additive only: `HOST_API` stays 4, `Session.version` stays 1, no wire change (`scope.preload` already crosses the daemon: `src/server/daemon.ts:674-695`). An older host answers `unknown key "skills-list"` and does not offer the scope; `docs/plugins.md` says so.
- Skill names in a scope are `<plugin>/<name>` **with a required slash** (`SCOPE_SKILL_NAME`, a new export of `scope-file.ts`); the agent file's optional-slash `SKILL_NAME` is untouched.
- `skills:` (the mode) stays `none | listed | preload`, last-wins over the chain. `skills-list:` is a **set union** over the chain (includes first, then own, no duplicates), and a duplicate inside one file's list is an error. `exclude:` does not touch skills.
- The mode is derived at `finalize`: `skills = st.skills ?? (preload.length > 0 ? 'preload' : BARE_SCOPE.skills)` — a stated mode (an included `bare`'s included) beats an implied one.
- `ResolvedScope.preload` always holds the unioned names, also under `none`/`listed`; the mode decides whether they are preloaded or noted.
- A scope may be stated with no `skills:` and only `skills-list:`; `skills: none|listed` beside `skills-list:` in **one file** is a parse error (one file contradicting itself); a chain conflict (parent `skills: none`, child `skills-list:`) resolves `none` and notes.
- Dedupe is by **resolved skill id** inside `preloadSkills` (the file's `plainlog` and the scope's `plainlog/plainlog` are one skill); the shared `PRELOAD_MAX_CHARS` cap counts it once.
- The ignored-skills note: one line in the host's `@<id>: … — …` style, when a run has skills named (file or scope) but the resolved mode preloads nothing. It reaches the person on the `/subagent` start (notes string) and the model on the `subagent` tool (plan note); the reviewer seat carries it on `ChildSpec.note?: string`.

## Review Focus

- `skills-list` value keeps the scope's own empty rule: an empty or whitespace-only value is the key omitted (the scope's other list keys — `scope-file.ts:103-106`). A blank `skills-list:` must never flip the mode.
- `include: bare` + `skills-list:` alone resolves `none` (bare states `skills: none` and an included state counts as stated); `include: bare` + `skills: preload` + `skills-list:` resolves `preload`. Task 1 pins both.
- Names survive the mode: a `satisfies`/`toEqual` on `ResolvedScope` must show `preload: ['plainlog/plainlog']` with `skills: 'none'` after a chain conflict — the note depends on it. Task 1.
- Every refusal wording carries the origin when a scope named the skill (file vs `(scope <name>)`), and the not-found message keeps `no skill named x — /skill lists them`. Task 2.
- The three start sites agree on `wantsPreload`, the union order (file first, then scope) and the ignored-note condition. Task 3.
- `/scope` golden lines (scope-command.test.ts, scope-command.e2e.test.ts) change only by the new ` · preload: …` / ` · skills: …` segment, nothing else. Task 4.

---

### Task 1: `scope-file.ts` and `scope-resolve.ts` — `skills-list:` parsed and unioned, the mode derived

**Files:**
- Modify: `src/assistant/scope-file.ts`
- Modify: `src/assistant/scope-resolve.ts`
- Test: `src/assistant/__tests__/scope-file.test.ts`, `src/assistant/__tests__/scope-resolve.test.ts`

**Interfaces:**
- Produces (later tasks rely on these names):
  - `export const SCOPE_SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/` — a plugin-qualified skill name, slash required (the agent file's `SKILL_NAME` without its optional tail). It is a new regex, not a re-export of `SCOPE_REF`: a skill name allows `.`, `_`, `-` in both segments; `SCOPE_REF` (the scope reference, `<plugin>/<name>` for a scope) is unchanged and stricter.
  - `Scope.preload: string[]` — the names the file's `skills-list:` states, in order; `[]` when omitted.
  - `SCOPE_KEYS` gains `'skills-list'` (after `'skills'`).
  - `ResolvedScope.preload: string[]` is now the chain union (includes first, then own, deduplicated by exact name); `ResolvedScope.skills` is derived as above.
  - `finalize` carries the names into the result under every mode.
- Errors (each names the line): `malformed skill name «x» — plugin/name (letters, digits, - _ .)`; `skill "x" is listed twice`; and the two in-file contradictions: `skills: listed — the scope preloads nothing, so skills-list: contradicts it` and `skills: none — the scope preloads nothing, so skills-list: contradicts it`. Wording of the messages may be refined in review if the tests pin the meaning; the parse never throws.
- `exclude:` untouched: a skill name has a slash and `exclude` refuses it (`scope-file.ts:131-132`).

Steps:
- [ ] Write the failing tests: `scope-file.test.ts` — the "every key" fixture gains `skills-list: plainlog/plainlog, notes/base` and asserts `preload`; malformed (bare `plainlog`, `a/b/c`, spaces), duplicate in one list, empty and whitespace-only value → `preload: []` with no error and mode not flipped; `skills: none` + `skills-list:` and `skills: listed` + `skills-list:` → one error each; `skills: preload` + `skills-list:` → ok; unknown key message lists `skills-list` (the existing loop over `SCOPE_KEYS` covers it). `scope-resolve.test.ts` — `skills-list:` alone resolves `skills: 'preload'` with the names; `include: bare` + `skills-list:` alone → `skills: 'none'` with the names kept on `preload`; `include: bare` + `skills: preload` + `skills-list: x/y` → `preload` with `x/y`; chain: parent lists, child lists → union in order (includes first, then own), a name repeated across the chain appears once; parent lists, child `skills: none` → `none` with the names still on `preload`; parent `skills: none`, child `skills-list:` → `none` with names kept; `skills: listed` + a chain list → `listed` with names kept; existing `toEqual` pins (`GLOBAL_SCOPE`, `BARE_SCOPE`) still hold.
- [ ] Run the two files to verify they fail — `bun test src/assistant/__tests__/scope-file.test.ts src/assistant/__tests__/scope-resolve.test.ts`.
- [ ] Implement the parse and the resolver change; update the header comment blocks of both files (`scope-resolve.ts`'s "preload is always empty" comment is now false).
- [ ] Run the two files, then `bun run typecheck` (the `Scope` shape is used by fixtures elsewhere — `scope-command.test.ts` and `scope-resolve.test.ts` build `FoundScope` literals; fix those literals to carry `preload: []`).
- [ ] Commit — `feat(scopes): skills-list: names the skills a scope preloads, unioned along the include chain`.

### Task 2: `agent-skills.ts` — origin labels, resolved-id dedupe, the not-found wording

**Files:**
- Modify: `src/assistant/agent-skills.ts`
- Test: `src/assistant/__tests__/agent-skills.test.ts` (create if absent; check `src/assistant/__tests__` first) and/or the existing `skills-agents.rig.test.ts` cases

**Interfaces:**
- Produces:
  - `export interface PreloadName { name: string; scope?: string }` — `scope` is the scope's name when a scope named the skill; absent: the agent file did.
  - `export function preloadNames(file: readonly string[], scope: Pick<ResolvedScope, 'name' | 'preload'> | null): PreloadName[]` — the file's names first (`scope` absent on each), then the scope's (`scope: scope.name`). No dedupe here (string dedupe cannot know two strings are one skill). When the file and a scope name the same skill (`plainlog` in the file, `plainlog/plainlog` in the scope), the file's name comes first and wins in `preloadSkills`' resolved-id dedupe — the preloaded note carries no `(scope <name>)` suffix, because the skill was framed by the file.
  - `preloadSkills(names: readonly PreloadName[], agentId: string, finder: () => FoundSkills): Preload` — the existing return type `Preload`; skips a name whose resolved `skill.id` is already in `skills` (the first one wins); the signature takes `readonly (string | PreloadName)[]` so existing call sites compile unchanged until Task 3 — Task 3 updates the three call sites to pass `PreloadName[]`, and the union stays in the signature for any other caller (none today); it may be narrowed to `PreloadName[]` once Task 3 lands.
  - `PreloadedSkill` gains optional `scope?: string` (the scope name that named it) so `preloadNote` can say `@job: skills preloaded — plainlog/plainlog (scope journal)` (a file-named skill keeps the bare id, as today).
- Wording (pin in tests): origin suffix after the skill name — `(scope <name>)`:
  - not found: `@<id> names the skill «x» (scope journal): no skill named x — /skill lists them` (file: unchanged, no suffix);
  - untrusted: `@<id>: the skill «x» (scope journal) is not trusted (new or changed) — ask the person to run /skill x once`;
  - cap: `@<id>: the skill «x» (scope journal) takes the preload past 64 KiB — name fewer or smaller skills`;
  - note: `@<id>: skills preloaded — plainlog/plainlog (scope journal)`.

Steps:
- [ ] Write the failing tests (a skill named both by the file as `plainlog` and by a scope as `plainlog/plainlog` frames once; a missing skill with a scope origin names the scope and keeps `no skill named x — /skill lists them`; the untrusted and cap messages carry the suffix; the note carries `(scope journal)` for scope-named skills and not for file-named ones; plain-string names still work).
- [ ] Run them to verify they fail.
- [ ] Implement; keep the existing messages byte-identical for names with no origin.
- [ ] Run the file's tests, then `bun run typecheck`.
- [ ] Commit — `feat(skills): a preloaded skill names its origin, and one skill is framed once`.

### Task 3: the three start sites — the union, the guards, the ignored note, `ChildSpec.note`

**Files:**
- Modify: `src/assistant/agent-model.ts` (`AgentStarter.preload` type; `planAgentStart` around :104-130)
- Modify: `src/assistant/conversation-turn.ts` (the starter's `preload` at :229; `routeReviewer` at :316-351)
- Modify: `src/assistant/conversation-types.ts` (`ChildSpec` at :351 gains `note?: string`; the doc comment above it)
- Modify: `src/assistant/conversation.ts` (`startChild` surfaces the note — the journal note row / the tool-result note the reviewer seat can show; read how `ChildSpec` fields reach the journal and the model first)
- Modify: `src/plugins/assistant.ts` (`/subagent @name` start at :4410-4440: `wantsPreload`, `readPreload`, the notes string at :4435)
- Test: `src/assistant/__tests__/agent-model.test.ts`, `src/assistant/__tests__/conversation-turn.test.ts`, `src/__tests__/skills-agents.rig.test.ts` (or the existing reviewer-seat rig test `src/__tests__/reviewer-seat.rig.test.ts`), `src/__tests__/skills-agents.e2e.test.ts`, a new `/subagent` case in `src/__tests__/subagent-agent-start.e2e.test.ts`

**Interfaces:**
- Consumes Task 1-2: `ResolvedScope.preload`, `preloadNames`, the new `preloadSkills` signature, `PreloadName`.
- Produces: one shared rule applied at all three sites:
  - names = `preloadNames(agent.skills, scope)`;
  - `wantsPreload = !scope || scope.skills === 'preload'`;
  - load when `wantsPreload && names.length` (the `agent-model.ts` and `conversation-turn.ts` guards become `names.length`, the `/subagent` one keeps `wantsPreload` and lets `preloadSkills` return empty for `[]`);
  - preload note: `preloadNote(id, loaded.skills)` (now `(scope <name>)`-aware);
  - ignored note: when `!wantsPreload && names.length` — `@<id>: the scope's skills list was ignored — the scope's mode is none|listed` when the scope named skills (and, when only the file's `skills:` was ignored, `@<id>: skills ignored — the scope's mode is none|listed`); joined into the tool/subagent note (`agent-model.ts:128`, `plugins/assistant.ts:4435` `preloadNote` tail) and into `ChildSpec.note` for the reviewer seat (`routeReviewer` sets it; `startChild` surfaces it in the journal).

Steps:
- [ ] Read `startChild` and the journal path a child's note takes before choosing how the reviewer seat shows `ChildSpec.note`; record the choice in the report. The reviewer seat carries the note on `ChildSpec.note`; the journal row shows it (the same `@id: … — …` line), or the tool result — the choice is recorded in the task report after reading `startChild`.
- [ ] Write the failing tests: the subagent tool under `scope: journal` (mode preload) frames the file's skill then the scope's, deduped by resolved id, and the plan's note names both; under a scope with `skills: none` the start runs with no preload and the note says the skills were ignored; the reviewer seat under a scope with `skills-list:` preloads and carries the note; `/subagent @name` under the same scope preloads (the path that was missed by the two-site assumption); a scope's `include: bare` + `skills: preload` chain preloads.
- [ ] Run them to verify they fail.
- [ ] Implement the three sites and `ChildSpec.note`.
- [ ] Run the touched test files, then `bun run typecheck`.
- [ ] Commit — `feat(agents): a run preloads the scope's skills beside the file's, or says it ignored them`.

### Task 4: the surfaces — `/scope` listing, the trust y/n, the docs

**Files:**
- Modify: `src/assistant/scope-command.ts` (`scopeListing`'s `item` template and the lines it builds)
- Modify: `src/assistant/agent-trust.ts` (`agentTrustRequest` around :147-175 — the `skills:` line lists the scope's names with `(scope <name>)`, the file's first)
- Modify: `src/plugins/assistant.ts` (the `agentTrustRequest` call at :4423 passes the resolved scope)
- Modify: `docs/usage.md` (Scopes: the `skills-list` bullet in "The keys a scope states"; "The file" key list at :934-943; "Include, exclude and the two built-ins" at :948-953 — skills-list unions while `skills` stays last-wins; "Skills mode" at :966-971 — "the agent file's own `skills:` names first, then the scope's `skills-list:` names"; "Agent files and skills" at :1107-1111)
- Modify: `docs/plugins.md` ("### Scopes" at :83-103 — a plugin's scope may name `skills-list:`; an older host refuses it as an unknown key and the scope is not offered)
- Modify: `plugins-available/ops/skills/agent-authoring/SKILL.md` (the scope-file key list at :35-45 gains `skills-list`, and the sentence that `skills` reads differently in the two files now names `skills-list` too)
- Modify: `CHANGELOG.md` under `## Unreleased`
- Test: `src/assistant/__tests__/scope-command.test.ts` (golden lines), `src/__tests__/scope-command.e2e.test.ts` if it pins the listing, `src/assistant/__tests__/agent-trust.test.ts`, `src/__tests__/plugin-skills.e2e.test.ts` (citations still resolve — don't rename headings)

Steps:
- [ ] Write the failing tests: listing — a scope whose resolution preloads skills shows ` · preload: a/b, c/d`, a scope with mode `none`/`listed` and names shows ` · skills: none` / ` · skills: listed`, a scope with mode `preload` and no names shows no new segment (nothing to preload), a scope with nothing named shows no new segment; trust y/n — a scoped agent shows `skills: plainlog/plainlog (scope journal), …` after the file's own and no line when nothing is named; the scope's names are listed even when the mode is `none`/`listed` (the person sees what the scope names, and the ignored note at start says it was ignored).
- [ ] Run them to verify they fail.
- [ ] Implement the listing, the trust line and the call site; update the docs and CHANGELOG.
- [ ] Run the touched files, then `bun run typecheck`.
- [ ] Commit — `docs(scopes): the listing, the trust ask and the docs know a scope's skills-list:`.

### Task 5: the plainlog `journal` scope, and the candidate survey

**Files (sibling repo `flow-assist-plugins`):**
- Create: `plainlog/scopes/journal.md` — header only:
  ```markdown
  ---
  description: The journal and the clock — nothing else
  tools: [plainlog_day, plainlog_days, plainlog_month, plainlog_search, plainlog_note, plainlog_collection, plainlog_add, plainlog_set_kind, plainlog_edit, plainlog_remove, plainlog_move, plainlog_habit, plainlog_close, datetime]
  skills-list: plainlog/plainlog
  ---
  ```
- Modify: `plainlog/manifest.json` — `"scopes": ["scopes/journal.md"]`; bump the plugin version by one minor (a new scope is a feature) — the exact number follows the repo's current version (e.g. `0.1.14`).
- Modify: `plainlog/README.md` — say the plugin ships the `journal` scope.
- Test: a test in `flow-assist-plugins/plainlog` (or the repo's `publish.test.ts` pattern) pinning that the scope's `tools:` equals the 13 registered plainlog tool names + `datetime`, and that it parses as a scope file when the host checkout is beside the repo (skip cleanly without the host).
- Candidate survey (no code): check the other plugins that ship a skill and tools — `repo`, `openspec`, `canvas`, `ops`, and the skills-only `superpowers`/`pocock`/`modern-web-guidance` — and record, as a comment on issue #194, one line each: the scope worth shipping, its `tools:` and `skills-list:`, or why none. Do not build them here.

Steps:
- [ ] Create the scope file and manifest change in `flow-assist-plugins`; run its tests (`bun test publish.test.ts` and the new one) and publish dry check if cheap (`bun publish.ts --out` to a temp dir is in `publish.test.ts`).
- [ ] Commit in `flow-assist-plugins` — `plainlog 0.1.14: the journal scope — the plainlog tools, the clock and the plugin's skill`.
- [ ] Write the candidate survey as a comment on #194 (`gh issue comment 194`) — check each plugin's `manifest.json` for `tools`/`skills`; for each, one line: either a scope worth shipping (`tools:` and `skills-list:`), or why none.
- [ ] Report the survey lines in the task report.

### Task 6: the full gate

- [ ] `cd flow-assist && bun run typecheck && bun run ui:check && bun run test:gate` — all green (the gate is ~16 minutes; run it in the background and tail it). `ui:check` is expected unchanged (no new chat command, no key).
- [ ] If a shard fails, fix the cause in a commit of its own and re-run the gate.
- [ ] Update the ledger and hand the branch over (branch `next`; push only when the person says so).
