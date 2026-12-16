# The model panel over the wire — `/model` picks in the web

Date: 2026-12-16 · Repos: flow-assist (daemon/wire) + flow-assist-web · Size: small, two halves

## Intent and why

The TUI's bare `/model` opens the grouped panel (`modelPanelRows`, assistant.ts:148-174:
reset row, provider groups with the default first, window detail, the running choice
marked ok). The web's bare `/model` refuses — not by omission but by necessity: the
catalogue lives in the daemon's config, and the wire carries only the conversation's
current `model`/`modelSet` (protocol.ts:263-276). The person choosing models from the
browser has no list to choose from. This wave puts the panel's rows on the wire and
gives the web the picker.

## Goals

- The daemon pushes `modelPanel?: ModelPanelRow[]` on the conversation's draw —
  `modelPanelRows(ai, scope, modelSet)` mapped 1:1 (`id`, `text`, `detail?`, `tone?`,
  `kind?`); the TUI's panel and the web's draw the SAME rows, one source of truth.
- The wire schema gains `ModelPanelRow` additively (the wire's own rule); the web
  re-vendors.
- The web: bare `/model` opens a picker overlay (the `SessionPicker` pattern — dim
  scrim, framed list, the hold takes every key, ↑↓/⏎/Esc, click), ⏎ sends the existing
  `setModel` (the reset row → `null`), Esc closes. A snap without `modelPanel` (an
  older daemon) keeps today's refusal note.
- Scope: `/model` only. Bare `/effort` keeps its refusal — its panel is a later wave.

## Non-goals

No wire verb changes (`setModel` is the set path today and stays); no config access
for the web; no `/effort` panel; no change to the TUI's own panel.

## Approaches considered

1. **Rows ride the snap (CHOSEN)** — the conversation's draw gains `modelPanel`;
   rebuilt with every draw like `plan`/`children` already are. The panel opens
   instantly (no round trip), the payload is a dozen small rows, and the house
   pattern is "snap → data". The catalogue changes only with the config
   (restart-marked), so a per-draw rebuild costs nothing measurable.
2. A request/response (`modelPanel` ask → rows) — a new request type and an open
   latency for data that only the config changes; more wire surface for no gain.
3. The web keeps the name-only refusal — the status quo the person rejected.

## Constraints

- The wire is additive-only; no WIRE_V bump (a new optional field + shape).
- The daemon imports the panel builder from where it lives today
  (`plugins/assistant.ts`'s `modelPanelRows`, pure) — or the function moves to
  `model-roles.ts` if the import direction is wrong; the implementer checks which
  import already exists in `src/server/local.ts`.
- flow-assist: full gate before merge. flow-assist-web: typecheck + suite.
- CHANGELOG under `## Unreleased` (the wire's additive field is a person-visible
  feature: the web's picker).

## Decided

- The rows are the TUI panel's rows verbatim — the web invents no row, no glyph, no
  order; `id` is the pick's word (`setModel`'s argument), the reset row's id is the
  host's RESET word.
- The picker is page-local: opening it sends nothing; only ⏎ sends `setModel`.
- A draw without `modelPanel` (an old daemon) degrades to today's refusal, worded as
  now.
