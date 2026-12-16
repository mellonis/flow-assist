# The model and effort panels over the wire Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bare `/model` and `/effort` in the web open the same pickers the TUI opens — the panel rows ride the conversation's snap.

**Architecture:** One additive wire shape `PanelRow` (`id`, `text`, `detail?`, `tone?`, `kind?`) and two optional fields on the conversation's draw (`modelPanel?`, `effortPanel?`). The daemon fills them from the same pure builders the TUI panel draws (`modelPanelRows`; a new `effortPanelRows` extracted from the inline handler). The web re-vendors, renders a generic panel overlay, and sends the existing `setModel`/`setEffort` verbs on ⏎.

**Tech Stack:** TypeScript, zod-validated JSON wire schema, bun test (both repos), React 19 (web).

**Spec:** `docs/superpowers/specs/2026-12-16-model-panel-wire-design.md`

## Global Constraints

- The wire is additive-only: a new shape + optional fields, no WIRE_V bump.
- The web invents no row, no order, no word — it draws the daemon's rows and ports the host's one sentence for the shapeless case (`NO_THINKING_SHAPE`, thinking.ts:40).
- flow-assist merges only behind the full gate; flow-assist-web behind typecheck + suite.
- Comments English, present tense, citing the host lines they port.
- CHANGELOG line under `## Unreleased` (flow-assist).

## Review Focus

- An OLD web against a NEW daemon (and vice versa): every new field is optional; the absence path is pinned (the web's refusal note stands).
- A model with no thinking shape: `effortPanel` is ABSENT, and bare `/effort` answers the host's own `NO_THINKING_SHAPE` sentence — never an empty panel.
- The rows are the TUI's verbatim: reset row first, the conversation's provider first, `ok` on `modelSet`/`effortSet` — a test draws both panels against a two-provider config and compares the cell words.
- The pick's id is `setModel`/`setEffort`'s argument VERBATIM (the reset row's id is the host's RESET word → `null`); a ref row goes out as the ref.
- The schema's strip discipline: `PanelRow`'s unknown keys — the shape declares exactly what the TUI draws, nothing invented.

---

### Task 1: the wire carries `PanelRow` and the draw carries both panels

**Files:**
- Modify: `packages/wire/schema.json` (additive: a `PanelRow` shape; `modelPanel?`/`effortPanel?` on the shape carrying `modelSet` — mirror the `effortSet` precedent's placement exactly)
- Modify: `src/server/protocol.ts` (the draw interface beside `modelSet` at :276: `modelPanel?: PanelRow[]`, `effortPanel?: PanelRow[]`; define `export interface PanelRow { id: string; text: string; detail?: string; tone?: 'ok'; kind?: 'group' }` above it)
- Test: `packages/wire`'s own suite (runs green as-is; the schema must stay valid) + a protocol-level pin if the wire suite's pattern has one

**Interfaces:**
- Produces: `PanelRow` (daemon TS + wire schema); the draw fields' names exactly `modelPanel`/`effortPanel`.

- [ ] **Step 1: Add the shape + fields to `schema.json`** following the `effortSet` precedent (find it with `grep -n effortSet packages/wire/schema.json` — the shape id, the field placement, the description idiom).
- [ ] **Step 2: Mirror in `protocol.ts`** — the interface + the `PanelRow` type.
- [ ] **Step 3: Verify** — `cd packages/wire && bun test` (schema validity), `bun run typecheck` from the root.
- [ ] **Step 4: Commit** — `git commit -m "wire: the model and effort panels ride the conversation's draw"`.

### Task 2: the daemon fills the rows

**Files:**
- Modify: `src/assistant/thinking.ts` (extract `export function effortPanelRows(ai: unknown, model: string | undefined, effortSet: string | undefined): PanelRow[] | null` from the inline builder at `src/plugins/assistant.ts:3412-3418` — null when `effortChoices` is null; the reset row's detail falls back to `'no thinking field'` exactly as the handler does; import `PanelRow` from `../server/protocol.js` — check the import direction first and place the type where neither file imports the other wrongly, per the spec's constraint)
- Modify: `src/plugins/assistant.ts` (the handler's inline rows → the extracted call)
- Modify: the draw assembly at `src/server/local.ts` (the site that sets `modelSet` at :2215-2220 — add `modelPanel: modelPanelRows(ai, <the conversation's provider scope>, modelSet)` and `effortPanel: effortPanelRows(ai, snap.model, effortSet) ?? undefined`; grep the handler's own scope call `target().providerOf()` for the exact accessor the server side has)
- Test: the local/draw test that pins `modelSet` (find it: `grep -rn "modelSet" src/server/__tests__ src/__tests__ | head`) gains the rows pins

**Interfaces:**
- Consumes: Task 1's draw fields; `modelPanelRows` (model-roles.ts:118 unchanged), `effortChoices` (thinking.ts:46).
- Produces: the draw's `modelPanel`/`effortPanel` content — the TUI's cells verbatim.

- [ ] **Step 1: Write the failing test** — a draw against a two-provider config (one marked default, models with windows, one model with a thinking shape + `effortSet: 'on'`, one shapeless): assert the draw's `modelPanel` = reset row + the scope provider's rows + the other provider's refs (groups included, `ok` on `modelSet`), and `effortPanel` present for the shaped model (reset + levels, `ok` on `effortSet`), ABSENT for the shapeless one.
- [ ] **Step 2: Run it to verify it fails** — the fields are `undefined`.
- [ ] **Step 3: Implement** — the extraction + the assembly, per the interfaces above.
- [ ] **Step 4: Run the file's tests, then typecheck** — PASS.
- [ ] **Step 5: Commit** — `git commit -m "serve: the draw carries the model and effort panels the TUI draws"`.

### Task 3: the changelog and the flow-assist gate

- [ ] **Step 1: CHANGELOG** — one line under `## Unreleased`: the panels ride the draw; the web's `/model`/`/effort` pick.
- [ ] **Step 2: Full gate** — `bun run typecheck && bun run test:gate` (~17 min), PASS with the known reds only.
- [ ] **Step 3: Merge `--ff-only`, push, build the binary, install by RENAME** (never an in-place overwrite of the running daemon's executable), stop the old daemon, hand the restart to the person.

### Task 4: the web — re-vendor, the panel overlay, the commands

**Files (flow-assist-web, branch `model-picker`):**
- Modify: `wire/schema.json` (re-vendor from the flow-assist checkout's `packages/wire/schema.json`) + `bun src/gen.ts` in `wire/`
- Create: `web/src/ui/PanelPicker.tsx` — the generic overlay: dim scrim, framed list, the hold takes every key (the `SessionPicker` window-capture pattern, `picker-overlay.ts`'s `overlayTake` reduced to ↑↓/⏎/Esc), click picks
- Modify: `web/src/commands.ts` — bare `/model` → `{ kind: 'slash', verb: { op: 'openModelPanel' } }`; bare `/effort` → `{ op: 'openEffortPanel' }` (the `openSessions` page-local precedent at :278-283); an argument keeps today's direct `setModel`/`setEffort`
- Modify: `web/src/ui/App.tsx` — consume the two ops; render `PanelPicker` from `snap.modelPanel`/`snap.effortPanel`; a pick sends the existing `setModel`/`setEffort` client path (the reset row → `null`); `effortPanel` absent → the ported `NO_THINKING_SHAPE` sentence on the banner
- Test: `web/test/commands.test.ts` (bare verbs), `web/test/panel-picker.test.tsx` (rows verbatim from a fixture, `ok` tone, ⏎ → the client call, Esc closes, the shapeless note)

**Interfaces:**
- Consumes: Task 1's wire shapes via the re-vendored types; the App's existing `setModel`/`setEffort` fate paths.
- Produces: the web's pickers.

- [ ] **Step 1: Re-vendor + regenerate; the wire types test stays green**
- [ ] **Step 2: RED tests first** (the bare verbs; the absent-`modelPanel` degradation — an old daemon's snap answers today's refusal note; the panel's rows/pick/close/note), watched failing
- [ ] **Step 3: Implement** the overlay + wiring
- [ ] **Step 4: Gate** — `bun run typecheck && bun test`, PASS
- [ ] **Step 5: Commit** — `git commit -m "web: bare /model and /effort open the daemon's panels"`; merge `--ff-only`, push, `bun run build`

### Task 5: the deploy chain

- [ ] **Step 1:** flow-assist binary install (rename), `serve --stop` on the old daemon, the person reopens the TUI
- [ ] **Step 2:** web rebuild; the person refreshes the tab
- [ ] **Step 3:** verify — bare `/model` and `/effort` in the browser draw the panels; a pick switches the conversation (the badge updates)
