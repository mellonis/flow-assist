# Authoring skill for agent files and scopes (#193) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** one `ops` skill — `agent-authoring` — teaches the file grammars a person authors today (agent files, scopes), routing into `docs/usage.md` headings the way the plugin skills route into `docs/plugins.md`; the citation test accepts a second source, and `AGENTS.md` says so.

**Architecture:** a `SKILL.md` in `plugins-available/ops/skills/agent-authoring/`, listed in the ops manifest and README; `src/__tests__/plugin-skills.e2e.test.ts` grows a source per skill (a small map from skill path to the doc it cites) instead of one hard-coded page.

**Tech Stack:** Markdown + the existing e2e test (Bun test, `fs`).

**Spec:** GitHub issue #193 (`gh issue view 193`); the heading check is `docs/usage.md` today: `## Agent files` (625), `## Scopes` (864), `## Skills` (1007), sub-headings under each.

## How this plan is run

Subagent-driven, as the pipeline plans: per task only its own test file; the full gate once at the end of the wave (Plan D, Task 7) — or, if this plan lands alone, once here: `bun run typecheck && bun run test:gate`.

## Global Constraints

- English everywhere, present-tense comments; commits `Ruslan Gilmullin <mellonis@yandex.ru>`.
- A skill cites a doc heading exactly as spelled, in the `«§ …»` form the other skills use; no version numbers in a skill body (`hostApi`, `alpha.`).
- Schedules are *not* in this skill — their grammar is #192's skill (`pipeline-authoring`, Plan D Task 6).

## Review Focus

- A fact the skill states as a rule must be one the code holds: the name grammar (`NAME`, basename), `params` filled by name, `{{name}}` on one line, a skill cited by id, `on-ask`, that a start records trust only when the person starts it. Task 1.
- The citation test fails when the skill names a heading the page lacks, and passes for a skill whose page is `docs/usage.md` — not only `docs/plugins.md`. Task 2.

---

### Task 1: the skill, the manifest and the README

**Files:**
- Create: `plugins-available/ops/skills/agent-authoring/SKILL.md`
- Modify: `plugins-available/ops/manifest.json` — `skills` gains `"skills/agent-authoring"`
- Modify: `plugins-available/ops/README.md` — what the plugin ships

**Interfaces:**
- Produces: the skill's front matter `name: agent-authoring`, a `description` that says when to load it (writing or fixing an agent file or a scope); the body cites `«§ Agent files»`, `«§ Scopes»`, `«§ Skills»` of `docs/usage.md` and the sub-headings it leans on (`### The file`, `### Arguments`, `### What it may do`, `### How it answers the night's questions`, `### Which model it runs`, `### Trust`, `### Where the files are`), each checked against the page before commit (`grep -n '^#' docs/usage.md`).

- [ ] **Step 1: Read the page** — `sed -n '625,1010p' docs/usage.md`; list the headings the skill will cite and confirm each exists verbatim.
- [ ] **Step 2: Write `SKILL.md`** — the route (the page is the contract, never restated), the rules the model breaks first: the file lives in `.flow-assist/agents/<name>.md` or the person's dir; the name is the basename; `params` are filled by name; `{{name}}` stays on one line; a skill is cited by its id; `writes` and `on-ask` mean what the page says; starting a file records trust only when the person does it.
- [ ] **Step 3: Update the manifest and README.**
- [ ] **Step 4: Commit** — `"docs(ops): an authoring skill for agent files and scopes"`.

---

### Task 2: the citation test takes a source per skill

**Files:**
- Modify: `src/__tests__/plugin-skills.e2e.test.ts` — `SKILLS` becomes `Array<{ path: string; doc: 'plugins.md' | 'usage.md' }>` (or a map); the citation check reads the named page's `## ` headings; `body()` and the version check stay.
- Modify: `AGENTS.md` — the sentence that says the ops skills are a route into `docs/plugins.md` now says each skill names its page.
- Test: the same file (and `src/__tests__/plugin-skills.e2e.test.ts` is the test).
- Order with Plan D Task 6: both touch `src/__tests__/plugin-skills.e2e.test.ts`; this task runs after Plan D Task 6 (which adds `pipeline-authoring`'s `usage.md` source), or the two source-map changes land in one commit. The shape is the same in both: `Array<{ path: string; doc: 'plugins.md' | 'usage.md' }>`.

**Interfaces:**
- Consumes: the skill of Task 1.
- Produces: a green citation test for all three skills.

- [ ] **Step 1: Write the failing test** — a skill bound to `usage.md` whose cited heading is missing fails with the page named in the message.
- [ ] **Step 2: Run the test to verify it fails** (the existing array has no source yet).
- [ ] **Step 3: Implement** the source map and the heading check; update `AGENTS.md`.
- [ ] **Step 4: Run the tests to verify they pass.** `bun test src/__tests__/plugin-skills.e2e.test.ts`.
- [ ] **Step 5: Commit** — `"test(skills): a skill names the page it routes into; the citation test reads it"`.
