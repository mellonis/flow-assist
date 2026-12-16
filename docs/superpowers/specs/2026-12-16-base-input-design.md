# `input` in a provider's `base` — the modality ladder completes

Date: 2026-12-16 · Size: small change · Repo: flow-assist (branch `base-input`)

## Intent and why

The providers wave's ladder is "entry → base → global → built-in", and `images.ts`'s
`modelTakesImages` already walks a `base.input` rung — pinned by tests
(`images.test.ts:112-125`: the base carries it, the entry wins). But the schema's
`base: META.partial()` does not name `input`, and zod strips the field: a config that
writes `base.input` loses it before any ladder can read it. The rung is dead by
schema. Real catalogs share modalities per provider (the RWB2 gateway: five of six
models take images, one does not), and the permissive default ("unset reads as both")
makes the failure mode identical with or without inheritance — so this is pure
config ergonomics: `base: { input: [...] }` + per-model overrides instead of a copy
per model.

The earlier ruling "base never carries input" stood on a fact-vs-setting line that
does not hold: `contextWindow` is as much a fact about the model as `input` is, and
it inherits. The line the design actually keeps is structural: `role` and `name`
never inherit (identity, resolved per model). `input` is capability, like limits.

## Goals

- `META` carries `input` (`z.array(z.enum(['text', 'image']))`); `MODEL_ENTRY`
  inherits it instead of redeclaring it — one shape, two places.
- A `base.input` survives the schema parse; the entry's own still wins (already
  pinned — no behavior change in `images.ts`).
- The spec, `docs/config.md` and the CHANGELOG name `input` among the inherited
  fields.

## Non-goals

No change to `role`/`name` inheritance; no change to the permissive default; no
change to `ai.images.enabled` as the master off; no RWB2-config migration in the
host (that is a person's `config set` after deploy).

## Approaches considered

1. **`input` joins `META` (CHOSEN)** — the rung already exists in code and tests; the
   schema stops stripping it. Smallest change that makes the existing code true.
2. Keep per-model only — forces a copy per model, leaves code and schema in
   disagreement (the ladder reads a field the schema strips).
3. A separate `BASE_ENTRY` type without `input` — a third shape for no reader's benefit.

## Constraints

- The gate: `bun run typecheck && bun run test:gate` before merge.
- CHANGELOG under `## Unreleased` (the providers wave sits there unreleased).
- Comments present tense, English.
