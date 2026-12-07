# The Loaded List Seam Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The client's skill and agent listings (menus, completions, `/skill`, `/subagent @…`) come from the daemon's discovery at the conversation's shell root — one truth, the client a projection.

**Architecture:** A new request op `loadedList(id)` on the client↔daemon wire: the daemon answers with what the conversation's prompt build would list (`skillsFinderOf` / `agentStarterOf().found()`), each row carrying its trust standing. The client keeps a per-conversation cache (completions are synchronous) and re-asks on attach, shell-cwd change, and after trust writes. The client's own `findSkills`/`findAgents` calls are removed.

**Tech Stack:** TypeScript 7 (strict, NodeNext), Bun 1.4.x; unix-socket wire in `src/server/`, React-free plugin code in `src/plugins/assistant.ts`.

**Spec:** `docs/superpowers/specs/2026-12-07-loaded-list-seam-design.md` (approved 2026-12-07).

## Global Constraints

- Specs and code comments in English; comments present tense, no "used to"/"now" contrasts; the UI English throughout (AGENTS.md).
- `bun test` and `bun run typecheck` (tsc, `tsconfig.test.json`) stay green per task.
- Flaky at clean master — treat as green, never "fix" as part of this work: `plugin-chat-command`, `git-write`, order-sensitive `chat-modes` "bottom panel… plan as line".
- No release work: the binary stays at `0.1.0`, no CHANGELOG entry.
- Deploy rule: binary install = backup + `rm` + `cp` of `~/flow-assist/flow-assist`, paired `serve --restart`.
- Single-writer law: the daemon holds truth; the client reads the answer, never scans.

## Review Focus

1. A run (`/skill`, `/subagent @…`) typed before any menu opened must fetch fresh and never read "no skills/agents found" off an empty projection — Task 2 pins "a run right after boot resolves against a fresh answer, not an empty projection".
2. The list follows the conversation's shell root: a `cd` in the session's shell changes what is offered ("the loaded list follows the conversation's shell root, not the client's" — Task 1; the effect trigger is Task 2).
3. Trust standing is the daemon's read at answer time: after a record write the listing flips to trusted with no restart ("the listing flips to trusted after the record write" — Task 2).
4. Two conversations with different roots keep their own lists; no cross-pollution ("two conversations with different roots see their own lists" — Task 2).
5. A skill description could carry a secret; everything leaving the daemon is redacted like `attach`'s rows ("a secret in a skill description leaves the daemon redacted" — Task 1).

---

### Task 1: The loaded-list answer — builder, wire, both clients

**Files:**
- Create: `src/assistant/loaded-list.ts`
- Modify: `src/assistant/registry.ts` (one method beside `markRead`, `:303`)
- Modify: `src/server/protocol.ts` (op variant beside `markRead`; `BrainClient` interface `:801`)
- Modify: `src/server/client.ts` (one method beside `markRead`, `:615`)
- Modify: `src/server/local.ts` (one method beside `markRead`, `:418`)
- Modify: `src/server/daemon.ts` (one `case` beside `markRead`, `:906`)
- Test: `src/__tests__/brain-daemon.rig.test.ts`

**Interfaces:**
- Consumes: `skillsFinderOf(c: Conversation): () => FoundSkills` and `agentStarterOf(c).found(): FoundAgents` (`src/assistant/conversation-turn.ts:98,123`), standing helpers `skillTrusted`, `skillChanged` (skills) and `standingNow(): (agent: Recorded) => AgentStanding` (agents) from `src/assistant/agent-trust.ts`; `AgentStanding = 'recorded' | 'changed' | 'unrecorded'`.
- Produces (Task 2 relies on these exact names):
  - in `src/assistant/loaded-list.ts`:
    `type LoadedSkill = FoundSkill & { standing: AgentStanding }`;
    `type LoadedAgent = FoundAgent & { standing: AgentStanding }`;
    `type LoadedSkills = Omit<FoundSkills, 'skills' | 'shadowed'> & { skills: LoadedSkill[]; shadowed: LoadedSkill[] }`;
    `type LoadedAgents = Omit<FoundAgents, 'agents' | 'shadowed'> & { agents: LoadedAgent[]; shadowed: LoadedAgent[] }`;
    `type LoadedList = { skills: LoadedSkills; agents: LoadedAgents }`;
    `type LoadedOutcome = { ok: true; list: LoadedList } | { ok: 'refused'; error: string }`;
    `function loadedListOf(c: Conversation): LoadedList`
  - `Registry.loadedList(id: string): { ok: true; list: LoadedList } | { ok: 'refused'; error: string }` — `markRead`-shaped.
  - `BrainClient.loadedList(id: string): Promise<LoadedOutcome>` (protocol.ts; both transports implement it).

- [ ] **Step 1: Write the failing rig pins** in `src/__tests__/brain-daemon.rig.test.ts` (the rig's `connect()` is a real `SocketBrainClient`, so the pins call the seam's own method end to end; extend the existing `ownPlugin` fixture only if a case needs more than its `painter/fix-flap` skill and `fixer` agent):

```ts
test('a client asks what its conversation may load and gets the plugin\'s skills and agents with standing', ...)
  // client.loadedList(convId) — name the session the way sibling pins do (the id `send`
  // drove, or `client.sessions()`)
  // expect(outcome.ok).toBe(true); rows: skill id 'fix-flap', agent id 'fixer'; every row has `standing`

test('the loaded list follows the conversation\'s shell root, not the client\'s', ...)
  // a project skill dir: <rootA>/.flow-assist/skills/root-skill/SKILL.md (name: root-skill)
  // the conversation cds there (the `setCwd` op, as the shell's cd does), then client.loadedList(convId)
  // expect ids to contain 'root-skill' — while the test process's own cwd has no project skills

test('a loadedList ask for a conversation the daemon does not run is refused', ...)
  // client.loadedList('no-such-conversation')  ->  { ok: 'refused' }, error naming 'loadedList'

test('a secret in a skill description leaves the daemon redacted', ...)
  // a second fixture skill whose SKILL.md description contains 'sk-testsecret123456'
  // expect(JSON.stringify(outcome)).toContain('<redacted>') and not 'sk-testsecret123456'
```

- [ ] **Step 2: Run the pins to verify they fail**

Run: `bun test src/__tests__/brain-daemon.rig.test.ts -t "loaded list|what its conversation may load|secret in a skill description"`
Expected: FAIL — `client.loadedList is not a function` (or equivalent).

- [ ] **Step 3: Implement `src/assistant/loaded-list.ts`**

Types as in the Interfaces block, the builder:

```ts
export function loadedListOf(c: Conversation): LoadedList
```

It reads `skillsFinderOf(c)()` and `agentStarterOf(c).found()` — the identical sources the prompt build reads, no second discovery path — and stamps each row's `standing`: skills `skillTrusted(s) ? 'recorded' : skillChanged(s) ? 'changed' : 'unrecorded'`, agents `standingNow()(a)`. All other fields pass through untouched.

- [ ] **Step 4: Wire the seam: registry, daemon, protocol, both clients**

- `assistant/registry.ts`: `loadedList(id)` beside `markRead` — same resolution of the id, same `{ ok: true } | { ok: 'refused', error }` verdict shape; refused error names `loadedList`.
- `server/daemon.ts`, the `switch (req.op)` beside `case 'markRead'`: `case 'loadedList'` — `if (!id) { refuse(peer, n, 'loadedList: an id is required'); return; }`, then `const got = hub!.loadedList(id)`, refused → `refuse(peer, n, got.error)`, else `answer(peer, n, { list: redactDeep(got.list) })` (redaction as `attach`'s rows receive).
- `server/protocol.ts`: the request variant `{ op: 'loadedList'; id: string }` beside `markRead`'s; `BrainClient` gains `loadedList(id: string): Promise<LoadedOutcome>`.
- `server/client.ts`: `loadedList(id)` mirroring `markRead` (`:615`) exactly — same `pending` entry shape; answer → `{ ok: true, list }`, refused/fail/lost → `{ ok: 'refused', error }` (lost reads "the request was lost with the connection").
- `server/local.ts`: `async loadedList(id)` mirroring `markRead` (`:418`) — same lookup, `notLive('loadedList', id)` when absent, else `{ ok: true, list: loadedListOf(c) }`.

- [ ] **Step 5: Run the pins to verify they pass**

Run: `bun test src/__tests__/brain-daemon.rig.test.ts -t "loaded list|may load|secret in a skill description"`
Expected: PASS (4 pins).

- [ ] **Step 6: Widen: the rig file whole, plus typecheck**

Run: `bun test src/__tests__/brain-daemon.rig.test.ts 2>&1 | tail -3` then `bun run typecheck`
Expected: 0 fail; typecheck clean.

- [ ] **Step 7: Commit**

```bash
git add src/assistant/loaded-list.ts src/assistant/registry.ts src/server/protocol.ts src/server/client.ts src/server/local.ts src/server/daemon.ts src/__tests__/brain-daemon.rig.test.ts
git commit -m "feat: a client asks the daemon what its conversation may load"
```

---

### Task 2: The client projection — menus, runs, and no scanning left

**Files:**
- Modify: `src/plugins/assistant.ts` (finder defs `:1398-1404`, completions `:1414-1417`, run sites `:3715`, `:3790`, `:3858-3885`)
- Modify: `src/runtime/services.ts:104-106` (comment truth: the App's binding is one view; the model's own list rides the brain's `loadedList`)
- Test: `src/__tests__/loaded-list.e2e.test.ts` (new)

**Interfaces:**
- Consumes: everything from Task 1 (`BrainClient.loadedList`, `LoadedOutcome`, `LoadedList`, row `standing`).
- Produces: nothing new on the wire; the plugin's screen keeps two synchronous readers replacing skillsFound/agentsFound and one async fetcher:
  `skillsFound(): LoadedSkills` and `agentsFound(): LoadedAgents` — cache reads keyed by `convId()`;
  `loadedFresh(id = convId()): Promise<LoadedList>` — asks the daemon, stores, returns; on `refused`/lost returns the last cache and, with none, the consumers say the daemon did not answer.

- [ ] **Step 1: Write the failing e2e pins** in `src/__tests__/loaded-list.e2e.test.ts` (bootApp + ScriptedModel — the in-process world whose brain client is `LocalBrainClient`, so these pins are also the two-transport parity check; mirror the `/skill` flow handling of `src/__tests__/skills-agents.e2e.test.ts`):

```ts
test('the /skill list reads the daemon\'s answer, and flips to trusted after the record write', ...)
  // a project skill + a plugin skill in the world; send '/skill list'
  // the note names both; the project one marked 'new'
  // run the project skill with the consent flow answered yes; send '/skill list' again
  // the note now marks it 'trusted' (no restart, no menu re-open)

test('a run right after boot resolves against a fresh answer, not an empty projection', ...)
  // WITHOUT any prior /skill list or completion, send '/skill <plugin-skill>' (or '/subagent @fixer')
  // the run proceeds (the skill's body reaches the model / the child starts) — it never says 'no skills found'

test('two conversations with different roots see their own lists', ...)
  // two sessions, each shell cd (`setCwd`) to its own project dir with its own .flow-assist/skills
  // '/skill list' in each names only its own root's skill
```

- [ ] **Step 2: Run the pins to verify they fail**

Run: `bun test src/__tests__/loaded-list.e2e.test.ts`
Expected: FAIL — the plugin still scans locally, the answer's `standing` unused, the pins assert names the old scan cannot agree to.

- [ ] **Step 3: Implement the projection in `src/plugins/assistant.ts`**

- A per-conversation cache (`Map<string, LoadedList>` in a `ui.useRef`) behind the two synchronous readers (an empty-shape `LoadedSkills`/`LoadedAgents` when nothing cached).
- `loadedFresh` calls `client.loadedList(id)` (the plugin already holds this `BrainClient`, `:456-467`); on `refused` it serves the cache and a cached-less consumer is told "the daemon did not answer what is loaded".
- Warm/refresh: an effect on `[convId(), snap.shellCwd]` fetches and replaces the entry (this is the shell-root-follow trigger of Review Focus 2); the cache entry is also dropped and re-fetched after a trust write (`recordSkillLoad`, `recordAgentStart`) and after a run acts.
- The five consumer sites read `skillsFound()`/`agentsFound()` (completions `:1414-1417`) or await `loadedFresh()` first (run sites `:3715`, `:3790`, `:3858-3885`; the `/subagent @…` start path moves inside an async IIFE as the `/skill` one already is).
- Standing display: the skill mapper becomes `s.source.kind === 'plugin' ? 'plugin' : s.standing === 'recorded' ? 'trusted' : s.standing === 'changed' ? 'changed' : 'new'`; `agentCompletions`(agentListing) receive `(a) => a.standing`. The consent-flow checks `skillTrusted(skill)` / `skillChanged(skill)` become `standing === 'recorded'` / `=== 'changed'` on the row. `loadSkillFresh` (the byte read) and the record writes stay as they are.
- No `findSkills`/`findAgents` call remains in this file (their imports go).

- [ ] **Step 4: Run the pins to verify they pass**

Run: `bun test src/__tests__/loaded-list.e2e.test.ts`
Expected: PASS (3 pins).

- [ ] **Step 5: Widen: the skills/agents suites and typecheck**

Run: `bun test src/__tests__/loaded-list.e2e.test.ts src/__tests__/skills-agents.e2e.test.ts src/__tests__/plugin-skills.e2e.test.ts src/__tests__/skills-model.rig.test.ts 2>&1 | tail -3` then `bun run typecheck`
Expected: 0 fail (flaky trio excluded per Global Constraints); typecheck clean.

- [ ] **Step 6: Comment truth** in `src/runtime/services.ts:104-106`: rewrite the `agentPlugins` comment in present tense so it names both bindings and points the model's own listing at `loadedList` (one line of history-free prose, AGENTS.md wording rules).

- [ ] **Step 7: Commit**

```bash
git add src/plugins/assistant.ts src/runtime/services.ts src/__tests__/loaded-list.e2e.test.ts
git commit -m "feat: the chat's lists are the daemon's answer, shown"
```

---

### Task 3: The gate and the deploy

**Files:** none created; the tree ships.

**Interfaces:**
- Consumes: Tasks 1–2 on one branch.
- Produces: the installed binary + restarted daemon.

- [ ] **Step 1: The full suite and typecheck on the branch**

Run: `bun test 2>&1 | tail -4` then `bun run typecheck`
Expected: 0 fail except the Global-Constraints flaky trio if it fires (name it if it does); typecheck clean.

- [ ] **Step 2: Build and install the binary (standing deploy rule)**

```bash
bun run build:binary
TS=$(date +%Y%m%d-%H%M%S)
cp ~/flow-assist/flow-assist ~/flow-assist/flow-assist.backup-$TS
rm ~/flow-assist/flow-assist
cp dist/flow-assist ~/flow-assist/flow-assist
chmod +x ~/flow-assist/flow-assist
~/flow-assist/flow-assist serve --restart
```
Expected: `installed-<TS>` and the daemon's listening line (or its named refusal — a child working is reported to the person, never forced).

- [ ] **Step 3: Tell the person the TUI needs a restart** (the plugin half runs in the App's process) and that the menus now show the daemon's world.
