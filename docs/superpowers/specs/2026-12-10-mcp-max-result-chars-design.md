# `mcp` result caps — `maxResultChars` per server and per tool

Date: 2026-12-10
Implements: https://github.com/mellonis/flow-assist/issues/168 (the requirements
live there; what follows is the decided how).

## Intent

An MCP tool that returns whole documents needs room its machine-wide default
does not give, and raising `ai.toolResultMaxChars` for its sake makes every
other tool's bulk ride every later request. The cap moves to where it belongs:
per server, and per tool, in the `mcp` plugin's own config.

## Goals

- `plugins.mcp.servers.<name>.maxResultChars` — the default for that server's
  tools; `plugins.mcp.servers.<name>.tools.<tool>.maxResultChars` — one tool's
  own. Precedence: tool → server → the conversation's `ai.toolResultMaxChars`.
- An invalid value (not a positive integer) is refused: one line in the
  plugin's own words naming the key and the server, and the NEXT rule in the
  precedence stands (an invalid tool's falls to the server's, an invalid
  server's to the default). Nothing silently ignores a value.
- The effective cap is visible where a server's tools are listed
  (`/command mcp tools <name>`), on the tools that have one set.
- The plugin's `configSchema` declares both keys. Both are the person's config:
  under `plugins.mcp`, the model sets neither.

## Non-goals

- A "never cut" flag (issue 167 rules one cut-note law for every tool).
- `ai.toolResultMaxChars` defaults or the 200 000 ceiling — `maxResultChars`
  keeps its meaning and the host's `resolveToolResultCap` keeps clamping it.
- Trusting a cap a server claims in its own tool metadata (a later follow-up).
- Paging inside any specific tool (its own repository).
- Live re-declaration of caps: a cap applies where a server's tools declare
  each other — `mcp restart`, `mcp enable`, or the next app start. The keys are
  not marked `appliesOnRestart`; the config docs say when a cap takes effect.

## Approaches

- **Compute the effective cap when a tool def is built and put it on the def**
  (picked): the host already reads `maxResultChars` off a def and clamps it —
  no host change, no `HOST_API` move, and the plugin keeps a single line of
  behavior ("tool over server over nothing").
- **The plugin clamps to the ceiling in its own code** (dropped): two sources
  of truth for one number; the host's `resolveToolResultCap` is the only
  clamp, as it is for every other tool.
- **Caps in a new host-side config surface** (dropped): the plugins-leash rule
  already keeps `plugins.<name>` out of the model's hands; the host gains
  nothing but a second registry.
- **Trust server-claimed caps** (dropped, out of scope per the issue).

## Decided how

- `ServerSpec` (`src/index.ts`, beside `trusted`/`readOnly`) gains
  `maxResultChars?: number` and `tools?: Record<string, { maxResultChars?: number }>`.
- Validation beside the `readOnly` check (`src/index.ts:69`): the value must be
  an integer ≥ 1 (the host's resolution ignores 0 silently, and the issue
  demands nothing be ignored). A bad value is dropped from the spec with one
  line in the
  plugin's existing message voice (English, the same channel the
  `"readOnly" must be a list of tool names` line takes) naming the key
  (`maxResultChars` / `tools.<tool>.maxResultChars`) and the server; the spec's
  remaining rules still stand.
- The def builder (`src/index.ts`, where `write` is computed, ~:142) sets
  `maxResultChars` to the tool's own value, else the server's, else NOTHING —
  `undefined` leaves the host's default alone. The host's clamp to
  `TOOL_RESULT_MAX_CHARS_CEILING` is untouched and not imported here (a plugin
  takes types from the host, never its constants).
- `configSchema(z)` (`src/index.ts:230`): `maxResultChars` as
  `z.number().int().positive().optional()` (the `timeoutMs` style) at the
  server level and inside a `tools` record of `{ maxResultChars? }`, beside
  `trusted`/`readOnly`.
- `command.ts`'s tool rows (`toolsPanel`) append the effective cap to a tool's
  line only where one applies — `· cap 120000` — said once per tool.

## Constraints

- Code, comments, docs English, present tense (this plugin is the host's own —
  its message strings are English as they are today); CHANGELOG line under
  `## Unreleased`.
- No `HOST_API`/`version.ts` change. The `mcp` plugin is bundled: its version
  is the host's and needs no bump.
- Commits `Ruslan Gilmullin <mellonis@yandex.ru>`, no attribution trailers.
- Acceptance (issue): the effective cap reaches the def (precedence trio), a
  bad value is refused naming the key — both covered by
  `cd plugins-available/mcp && bun test`.

## Left to the builder

- The exact wording of the refusal line (one line, the plugin's message voice).
- Where `unknownReadOnly`-style "reported once" plumbing already exists to
  reuse for the refusal line.
