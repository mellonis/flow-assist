# A cut tool result stays readable whole

## Intent and why

A tool result over `ai.toolResultMaxChars` is cut before it joins the model's
history, and the cut text is what `recall` brings back — so a result whose tool
cannot page its output is unreadable past the cap, and the note advises a tool
change the tool may not have. The whole data is already kept beside the message
(`RAW_RESULT`); make the model's read-back path read it. (Issue 167.)

## Goals

- `recall("res:…")` returns the kept data — the tool's own return, without the
  `OK:` tag and without the cut note — for every result whose data was kept.
- Nothing is cut silently anywhere on this path: a `recall` result is not re-cut
  at the default cap, and above the ceiling the result names the route to the
  rest.
- The cut note says the scale (kept of how much) and the routes back: the
  `recall` id, or piping this call's data (`stdinFrom`). "Ask the tool for less"
  becomes one route, not the only one.
- The stub lifecycle is unchanged in shape: whole in the turn the item is
  worked with, one line after — and "whole" now means the data's real size.

## Non-goals

- No per-tool "never cut" flag: one rule for every tool.
- No change to `ai.toolResultMaxChars` defaults or the ceiling.
- No `maxResultChars` plumbing for dynamically discovered tool defs (MCP side);
  the field on the tool def already exists and keeps its meaning.
- No paging in the tool that revealed this (its own repository).
- No change to what is SENT at call time: a result still joins the history cut.

## Anti-goals

- A recall that re-cuts and does not say so.
- A second copy of a result anywhere: the data lives once, in `raw`.
- Anything the tool did not return: the recalled text is the tool's data
  verbatim, never a reconstruction from head and tail.

## Constraints (house rules this sits under)

- Specs and comments in English, present tense; the note wording is contract —
  `wasCut`'s regex and the tests quoted against it move together.
- No `HOST_API` change; `maxResultChars` (src/loader/tools.ts) already covers
  the per-tool cap and keeps its meaning.
- The host suite runs with `plugins-available/` empty; paths are resolved per
  call; a test never reaches the person's files.

## Approaches

1. **Raise the cap** (global, or per tool via `maxResultChars`). Trades context
   for reach: a raised result rides every later request, and the cut case stays
   unreadable for tools without a raised cap. A knob, not the fix.
2. **Exempt some tools from the cut.** Turns one rule into policy per tool, and
   the model cannot know which policy holds where. Rejected.
3. **Recall the kept data** (picked). `keptRaw` already keeps the whole result
   beside the message and `findToolResult` already reads it for `stdinFrom`; the
   change is the source `recall` reads, plus a bound on `recall`'s own result.
   The cost of reading stays what recall already made it: one turn, then a stub.
4. **Paging in the tool** (offset, section by heading). The right shape where a
   tool can do it and the real context-saver for huge sources — complementary,
   in the tool's own repository, out of scope here.

## Decided how

- `resultData(m)` (src/assistant/tool-results.ts) is the one definition of a
  tool message's data: `m[RAW_RESULT]` when it is a string, else the content
  under its `OK: ` tag. `bulkyItems`, `applyRecall`'s match and `findToolResult`
  all read through it.
- A `res` item holds the data as its `content`; its `hash`/id is the hash of
  that data, and `chars`/`lines` describe it. Same data, same id — as ids
  already work. The cut note's `recall("<id>")` names this id (the caller that
  cuts has the data and passes the id in).
- `applyRecall` matches a `res` item by the hash of the message's CONTENT — the
  copy that survives the way out, since a request's history carries no `raw`
  (`apiHistory`) — and by that content's length for the prefilter. The item's
  id stays the hash of the recalled DATA and its `content`/`chars`/`lines`
  describe that data. `out` items are unchanged. Stubs stay a pure function of
  the item — the prefix stays byte-stable between batches.
- `recall`'s tool def declares `maxResultChars: TOOL_RESULT_MAX_CHARS_CEILING`;
  above it the result is cut by the same path and its data rides as `raw`, so
  `stdinFrom` takes it — the note says so. Nothing is ever re-cut in silence.
- Data over `RAW_MAX` is not kept (`RAW_OMITTED`) and there is no whole to
  recall: the note and a recall of such an item say the data was not kept and
  how large it was. "Call the tool again" stays for these alone.
- The note's route follows what the host KEEPS, never what the tool returned: a
  run that failed or was declined keeps nothing — its note is the no-data one.
  Past the recall ceiling (200k) the pipe route stands instead of the recall one:
  `recall` would bring an item's head and tail there, the pipe reaches all of it.
- Early stub (`isStubbed`, 2× cap) fires on the data's size, and "whole in the
  turn its call works in" is pinned by the existing tests.

## Tests to pin

- A cut result recalled comes back whole, no tag, no note (recall.test.ts,
  tool-results.test.ts).
- A `recall` result past the ceiling is cut with the note naming `stdinFrom`;
  at the default cap it is not cut (agent.test.ts, recall.test.ts).
- The note names kept-of-total and the routes; `wasCut` matches the tool-result
  note and not the skill file's own cut note (tool-result-cap.test.ts).
- A cut result still stubs (message content ≠ data), and a recall's own result
  stubs back to the recalled item's line (`RECALLED_HEAD`).
- The `res:` alias in `findToolResult` resolves by the data hash; the
  "was kept cut" refusal is gone where `raw` is kept and stays where
  `RAW_OMITTED`.

## Docs to update

- `docs/usage.md` — what a cut result says and how to read it whole.
- `AGENTS.md` — the note's wording and "a hash of its content" where it counts
  `res:` ids.
- `src/loader/tools-core.ts` — the `config_schema` text for `ai.toolResultMaxChars`
  and `ai.recall` where it quotes the current behavior.

## What is left to the builder

- The exact note wording (kept of total, two routes, the omitted-data variant).
- The `capToolResult` signature that takes the data's recall id.
- `findToolResult`'s refusal wording where it names recall instead of "call
  again".
