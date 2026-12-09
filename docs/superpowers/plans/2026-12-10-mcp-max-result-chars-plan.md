# `mcp` Result Caps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An MCP tool's result cap can be set per server and per tool in the
`mcp` plugin's config, without touching the global default.

**Architecture:** The spec parse validates the two new keys beside `readOnly`;
the def builder puts the tool's own value, else the server's, else nothing on
the tool def's `maxResultChars`; the host's existing `resolveToolResultCap`
keeps being the only clamp. The config schema declares the keys; the tools
listing shows the effective cap.

**Tech Stack:** TypeScript (Bun, strict); the `mcp` bundled plugin under
`plugins-available/mcp/`.

**Spec:** `docs/superpowers/specs/2026-12-10-mcp-max-result-chars-design.md`
(the plan argues from it; executors read both). Requirements:
https://github.com/mellonis/flow-assist/issues/168.

## Global Constraints

- Code, comments, docs English, present tense. This plugin's message strings
  are English, in its existing voice (like `"readOnly" must be a list of tool
  names`).
- Commits `Ruslan Gilmullin <mellonis@yandex.ru>`, no attribution trailers.
- No `HOST_API`/`version.ts` change. The plugin is bundled — its version is the
  host's, no bump. The plugin imports NO host constants (`maxResultChars`'s
  clamp stays the host's alone).
- Work happens in the worktree
  `/Users/gilmullin.ruslan4/.local/share/opencode/worktree/d9f5a2/cut-result-recall`
  on branch `mcp-server-caps`. The main flow-assist checkout sits on `master`
  beside 32 foreign unpushed commits — never touched, never pushed.
- Per task, only the tests the task names. Delivery is the controller's (Task 5
  Step 3): push the branch, sync the plugin into the INSTALLED host
  (`~/flow-assist/plugins-available/mcp` — a directory copy, not a symlink),
  restart the daemon.

## Review Focus

1. A bad tool cap with a valid server cap: the server's cap must stand (the
   fallback chain, not silence) — Task 1's spec-validation test.
2. `maxResultChars: 0` (and negatives, and `"120000"`): refused naming the key
   — the host ignores 0 silently, so the plugin must not accept it — Task 1.
3. A tool name containing a dot in `tools.<tool>` must still resolve as one
   name (the record key carries it whole) — Task 1's dotted-name test.
4. The def must carry the raw configured value, NOT a clamped one (the clamp is
   the host's `resolveToolResultCap`; a plugin-clamp would be a second truth) —
   Task 2 pins the raw number.
5. A tool with no cap anywhere keeps `maxResultChars` off its def entirely
   (`undefined`), so the host default stays in force — Task 2.

---

### Task 1: the two keys parse and validate

**Files:**
- Modify: `plugins-available/mcp/src/index.ts` (`ServerSpec` ~:47, the spec
  validation ~:69, `configSchema` :230)
- Test: `plugins-available/mcp/src/__tests__/mcp.test.ts`

**Interfaces:**
- Produces: `ServerSpec` gains `maxResultChars?: number` and
  `tools?: Record<string, { maxResultChars?: number }>`; a parsed spec keeps
  only positive integers; a refusal is one line in the plugin's message voice
  naming the key and the server (e.g. `wiki: "tools.wiki_get.maxResultChars"
  is not a positive integer — the server's own cap applies`).
- Consumes: the existing `readOnly` validation path and its error channel.

- [ ] **Step 1: Write the failing tests** in `mcp.test.ts` (spec-parse level):

```ts
test('an invalid cap is refused naming the key and the rule that stands', () => {
  // tool cap 'x' with a server cap of 120000 -> warns naming
  // 'tools.<tool>.maxResultChars'; the server's 120000 survives on the spec.
  // server cap 0 and -5 and '1000' -> warn naming 'maxResultChars'; spec has none.
});
test('a tool name with a dot stays one name', () => {
  // tools: { 'wiki.get_article': { maxResultChars: 150000 } } -> the tool's cap
  // resolves for the tool literally named wiki.get_article
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd plugins-available/mcp && bun test src/__tests__/mcp.test.ts`
Expected: FAIL — the spec keeps the bogus values (or drops all without a word).

- [ ] **Step 3: Implement** in `index.ts`: the two `ServerSpec` fields beside
  `trusted`/`readOnly`; validation beside the existing `readOnly` check
  (`:69`) — `Number.isInteger(v) && v >= 1` — dropping the bad value and
  reporting one line per bad key through the channel the `readOnly` message
  uses; `configSchema(z)` gains `maxResultChars: z.number().int().positive().optional()`
  at the server level and `tools: z.record(z.string(),
  z.object({ maxResultChars: z.number().int().positive().optional() })).optional()`.

- [ ] **Step 4: Run to verify it passes**

Run: `cd plugins-available/mcp && bun test src/__tests__/mcp.test.ts`
Expected: PASS, the file whole.

- [ ] **Step 5: Commit**

```bash
git add plugins-available/mcp/src/index.ts plugins-available/mcp/src/__tests__/mcp.test.ts
git commit -m "mcp: a server names its caps — maxResultChars per server and per tool"
```

---

### Task 2: the tool def carries the effective cap

**Files:**
- Modify: `plugins-available/mcp/src/index.ts` (the def builder where `write`
  is computed, ~:142)
- Test: `plugins-available/mcp/src/__tests__/mcp.test.ts`

**Interfaces:**
- Produces: a built tool def's `maxResultChars` is the tool's own, else the
  server's, else `undefined` (the key absent — the host default stands).

- [ ] **Step 1: Write the failing tests**

```ts
test('the def carries the tool cap over the server cap over nothing', () => {
  // three tools on one server (server 120000): one with its own 150000,
  // one without -> 120000, one on a second server with no caps -> the key is absent
});
test('the def carries the raw number — the host clamps', () => {
  // a cap of 500000 goes on the def as 500000 (TOOL_RESULT_MAX_CHARS_CEILING is
  // the host's resolveToolResultCap's business, not this plugin's)
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd plugins-available/mcp && bun test src/__tests__/mcp.test.ts`
Expected: FAIL — no `maxResultChars` on any def.

- [ ] **Step 3: Implement** — one expression at the def:
`maxResultChars: spec.tools?.[t.name]?.maxResultChars ?? spec.maxResultChars`
placed so `undefined` leaves the key off the def (spread or conditional — say
which in the report).

- [ ] **Step 4: Run to verify it passes** — same command, PASS, file whole.

- [ ] **Step 5: Commit**

```bash
git add plugins-available/mcp/src/index.ts plugins-available/mcp/src/__tests__/mcp.test.ts
git commit -m "mcp: the tool def carries its effective cap"
```

---

### Task 3: `/command mcp tools` says each tool's cap

**Files:**
- Modify: `plugins-available/mcp/src/command.ts` (`toolsPanel` ~:96)
- Test: `plugins-available/mcp/src/__tests__/command.test.ts`

**Interfaces:**
- Produces: a tool row whose tool or server has a cap appends ` · cap <n>`
  (the effective one: the tool's, else the server's); a row without one is
  unchanged.

- [ ] **Step 1: Write the failing test** — in `command.test.ts`, a panel for a
server with `maxResultChars: 120000` and one tool at `150000`: the rows read
`… · cap 150000` and `… · cap 120000`; a server without caps reads as today.

- [ ] **Step 2: Run to verify it fails**

Run: `cd plugins-available/mcp && bun test src/__tests__/command.test.ts`
Expected: FAIL — no cap marks.

- [ ] **Step 3: Implement** — append the mark in the row builder (the same
place the read-only mark is drawn).

- [ ] **Step 4: Run to verify it passes** — PASS, file whole.

- [ ] **Step 5: Commit**

```bash
git add plugins-available/mcp/src/command.ts plugins-available/mcp/src/__tests__/command.test.ts
git commit -m "mcp: \"/command mcp tools\" says each tool's cap"
```

---

### Task 4: docs + the wave's gates

**Files:**
- Modify: the doc page that documents `plugins.mcp.servers.<name>.readOnly`
  today (grep `docs/` for `readOnly` — likely `docs/config.md`), `CHANGELOG.md`
- Test: none new (prose + gates)

- [ ] **Step 1: Prose.** The two keys beside the ones the page already
documents (server default; `tools.<tool>` beats it; a bad value is refused
naming the key; a cap applies as the server's tools declare each other —
`mcp restart`, `mcp enable`, or the next start). CHANGELOG under
`## Unreleased`. Present tense, English.

- [ ] **Step 2: The gates.** Plugin acceptance gate:
`cd plugins-available/mcp && bun test` → all green. Host gate once:
`bun run typecheck && bun test ./src ./scripts ./packages` → typecheck PASS;
the only failures are the two known pre-existing reds
(`plugin-chat-command.e2e.test.ts:259`, `pager.e2e.test.ts:169` — the second a
clock flake); anything else is a regression.

- [ ] **Step 3: Commit**

```bash
git add <the doc page> CHANGELOG.md docs/superpowers/specs/2026-12-10-mcp-max-result-chars-design.md docs/superpowers/plans/2026-12-10-mcp-max-result-chars-plan.md
git commit -m "docs+spec: the mcp cap keys — what they do and when they apply"
```

---

### Task 5: report (the controller delivers)

- [ ] **Step 1: The wave report** — per finding before → after, RED/GREEN
evidence, both gate outputs verbatim — to
`.superpowers/sdd/2026-12-10-mcp-max-result-chars-plan/wave-report.md`.
- [ ] **Step 2 (controller): delivery** — push `mcp-server-caps`; sync
`plugins-available/mcp/` into `~/flow-assist/plugins-available/mcp/` (a
directory copy — back the old one up first), restart the daemon, `plugins ls`
and one smoke line.
