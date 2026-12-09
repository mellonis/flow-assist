# Minors cleanup — one wave across both repos

Date: 2026-12-09
Covers: flow-assist (`cut-result-recall` leftovers) and the `eas` plugin
(`eas-screens` leftovers). The members are the deferred minors the task and
whole-branch reviews listed and left; the ones the reviews ruled "fine as is"
stay out.

## Intent

The two finished runs left a ledger of small wrongnesses: prose that
overstates, two honesty gaps on rare paths, and one fail-safe identity
collapse. This wave closes exactly those, one commit per repo, nothing else.

## Goals

**A. The prose says what the code does** (no behavior change):

- `docs/usage.md`: the res-recall sentence gains the ceiling qualifier —
  `recall` reads an item back whole while it fits the recall ceiling
  (200 000); past it the note names the pipe.
- `docs/usage.md`: the "sent in full in the turn they arrive in" line carries
  the capped-result exception of the paragraph below it.
- "over `minChars`" → "at or over `minChars`" wherever the boundary is named
  (`AGENTS.md`, `docs/usage.md`, the `ai.recall` config text) —
  `bulkyItems` measures `data.length >= minChars`, and the early-stub
  sentences already say "at or over".
- one comment where the cut route is chosen by the bare name `recall`
  (`src/assistant/tool-results.ts`): the name is the core tool's identity; a
  tool that claims the bare word would get the route without the ceiling's
  promise — a registry edge, named here so the next reader knows it is known.
- `eas`: `mail_show`'s description stops claiming "ни сервер, ни состояние не
  меняет" (the open runs store work and a fetch, and defers under a busy
  person); the README gains one line that the two entry paths fall back on
  different folders (`mail_show` cache→inbox, the screen's `open` the list's
  current folder).

**B. Honesty on rare paths** (`eas`, small behavior):

- `openScreen('letter')` with no `id` throws (`не назван id письма`) instead of
  answering `открыто письмо ` with an empty id: a successful-sounding answer
  is exactly what a missing id is not.
- The seam's shapeless-host branch (`host.open` resolving `undefined` or an
  object without `text`) stops inventing success. Its answers, in the plugin's
  own voice:
  - host answered `{ok: false}` without text → `ok: false`,
    `не открыто: хост не назвал причину`;
  - anything else without usable text → `ok: false`,
    `неизвестно, открылось ли: хост не ответил`.
  The store does no work in this branch on either line — the host's deferral
  rules make a store change here unsafe.
- `eas/src/__tests__/screens.test.ts` imports the host's `ScreenDecl` /
  `ScreenResult` types (type-only, the route `palette.test.ts` already uses)
  and asserts the shape and the stub stay assignable — the guard that catches
  host-side contract drift.

**C. The one real identity fix** (flow-assist, behavior):

- `bulkyItems` keeps one item per `(id, contentHash)`: two tool messages with
  the same kept data but different message content (one cut, one whole) are
  now two items — one per message shape — instead of one, whose `contentHash`
  matches only the first message. Each message keeps getting its own stub.
  Item identity stays what it was: `id` is the hash of the data, so
  `recall("<id>")` reads back the same content either way.
- `recall`'s lookup dedupes hits by `id` first, so a full id that stands
  behind two items answers with one item, not a "matches more than one" —
  ambiguity counts distinct ids, never item rows.
- `capToolResult`'s default route becomes `{ kind: 'no-data' }`: a caller that
  forgets a route gets the note that promises nothing, not one that names a
  pipe the cut site may not have. The one production caller passes a route.
- `recall` of an item whose content carries a cut note gets a clause in its
  header (`— a cut copy; its note says what is missing`), so the plain
  `[recalled …]` header never implies whole-ness over a kept cut copy.

## Non-goals

- The minors the reviews ruled "fine as is" (commit hygiene, test-philosophy
  notes, "the cut copy" loose phrasing, the wait-line simplification,
  `THost.open`'s optional stub fields, `screenWords`' raw id interpolation).
- Issue #168 (per-server `maxResultChars` for `mcp`) — its own plan later.
- Any doc beyond the five touched lines and the `eas` README sentence.

## Approaches

- **C1 identity** — three ways: (1) key items by `(id, contentHash)` and
  dedupe the recall lookup by id (picked: it fixes the silent whole-ride
  without moving id identity); (2) hash the content into the item id (dropped:
  the same data would get one id per message shape, and "same data, same id"
  — a property `/compact`, restarts and dedupe lean on — stops holding);
  (3) leave the fail-safe collapse (dropped: it silently loses stubbing for
  one of the two messages).
- **B2 shapeless reply** — honest "unknown" (picked: it claims nothing),
  invented success (the current line, dropped: it is the lie the reviewer
  named), or running the fallback store work in this branch (dropped: a
  deferring host would get state work it explicitly postponed).
- **C3 recall header** — a clause in the header when the content carries a
  cut note (picked: one line, no new item kind), or accept the plain header
  (dropped: the user asked for the whole list).
- **Where the design lives** — one doc for both repos, in flow-assist (this
  repo's `docs/superpowers/specs/`), since the wave is one: the plugin side is
  a section here, not a second document.

## Constraints

- English, present tense in code, comments and docs; the `eas` model-facing
  strings stay Russian and in the plugin's own voice.
- Commits `Ruslan Gilmullin <mellonis@yandex.ru>`, no attribution trailers.
- No `HOST_API` change; no cut-note wording change (the four notes stay byte
  as they are — only which data a `res` item holds and the recall header move).
- Gates: per item, the tests that name it; the wave ends with one full gate
  per repo (`bun run typecheck && bun test ./src ./scripts ./packages` —
  acceptance no new failures vs the known pre-existing
  `plugin-chat-command.e2e.test.ts` red; `cd eas && bun test` all green).
  Version: `eas` patch bump 0.2.1 → 0.2.2 in `manifest.json` + `package.json`.
- Delivery by the finish flow: commit on each `master`, push, reinstall the
  host binary, restart the daemon (the plugin rides its symlink).

## Left to the builder

- The exact RED tests for C1 (two `res` items, one cut one whole: two items
  out, both messages stubbed, `recall` by the shared id answers once) and for
  B (missing id throws; each shapeless-reply line asserts its `ok` and text).
- Fixture quoting of any config text the A-lines touch (`tools.test.ts`).
