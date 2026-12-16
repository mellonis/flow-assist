# `input` in `base` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a provider's `base` carry `input` — the schema stops stripping the field the ladder already reads.

**Architecture:** One field joins `META` (the shape `base` and every catalogue entry share); `MODEL_ENTRY` drops its now-duplicate declaration. The images ladder (`images.ts`) needs nothing — its base rung and its pins already exist.

**Tech Stack:** TypeScript, zod 4, bun test.

**Spec:** `docs/superpowers/specs/2026-12-16-base-input-design.md`

## Global Constraints

- The full gate before merge: `bun run typecheck && bun run test:gate`.
- CHANGELOG under `## Unreleased`; docs/config.md's provider example shows the field.
- English comments, present tense.

## Review Focus

- The invariants untouched: one `default: true`, one `role: 'default'` carrier, one holder per other role — `input` adds no invariant and must not disturb theirs (the schema's own tests hold).
- The permissive default unchanged: a model with neither entry nor base `input` still reads "takes images" (pinned in images.test.ts).
- `MODEL_ENTRY` and `base` must agree on the field's shape — one declaration, not two diverging copies.

---

### Task 1: the schema carries `base.input`

**Files:**
- Modify: `src/config/schema.ts` (`META` at :74-80 gains `input`; `MODEL_ENTRY`'s own `input` line at :84 is removed — `META.extend` provides it)
- Test: `src/config/__tests__/providers-schema.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `base.input?: Array<'text' | 'image'>` surviving the parse; `MODEL_ENTRY.input` unchanged in shape.

- [ ] **Step 1: Write the failing test** in `src/config/__tests__/providers-schema.test.ts`, beside the base tests:

```ts
test('a base may carry `input` — the modality its models inherit (entry wins)', () => {
  // The base rung for images (images.ts's `modelTakesImages`) was dead by schema: zod
  // stripped the field before any ladder could read it. Now it survives the parse.
  const res = providers({ P: { default: true, base: { input: ['text', 'image'] }, models: { m: {} } } });
  expect(res.success).toBe(true);
  if (res.success) expect(res.data.providers.P.base?.input).toEqual(['text', 'image']);
});
```

- [ ] **Step 2: Run it to verify it fails** — `bun test src/config/__tests__/providers-schema.test.ts` → FAIL (the field stripped: `undefined` ≠ `['text', 'image']`).
- [ ] **Step 3: Implement** — add `input: z.array(z.enum(['text', 'image'])),` to `META`; remove `input` from `MODEL_ENTRY`'s extend (META now provides it).
- [ ] **Step 4: Run the file's tests, then typecheck** — PASS both.
- [ ] **Step 5: Commit** — `git commit -m "config: a provider's base carries input — the images ladder's base rung is live"`.

### Task 2: the docs and the changelog

**Files:**
- Modify: `docs/superpowers/specs/2026-12-15-ai-providers-design.md` (:242-250 the ladder readers gain `images.ts`'s `modelTakesImages`; :251+ the `input` section names the base rung, entry wins)
- Modify: `docs/config.md` (:92 the provider example's `base` shows `input`)
- Modify: `CHANGELOG.md` (a line under `## Unreleased`)

- [ ] **Step 1: Edit the three documents** — the spec's ladder sentence names `modelTakesImages` among the readers and the `input` section says the provider's `base` may name the modalities for its models, the entry's own winning; the config.md example's base gains `"input": ["text", "image"]`; the CHANGELOG gains one line under `## Unreleased`.
- [ ] **Step 2: Commit** — `git commit -m "docs: input joins the fields a provider's base carries"`.

### Task 3: the gate

- [ ] **Step 1: Run the full gate** — `bun run typecheck && bun run test:gate` (~17 min). PASS with only the ledger's known reds.
- [ ] **Step 2: Merge and push** — from the main checkout: merge `--ff-only`, re-verify, push.
