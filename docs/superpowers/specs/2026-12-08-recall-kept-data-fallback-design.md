# Recall of kept data — design

2026-12-08 · issue #171 · small change, short design

## Intent and why

Every stub and every cut note promises a route back — `recall("res:1a2b3c4d") returns it
for one turn` — but `recall` resolves ids only against `Conversation.api`, which
`/compact` (and, more slowly, history shedding and session trimming) empties. The
promise dies while the data the host kept is still on disk. The fix makes the promise
true for as long as the data is kept: `recall` falls back to what the host already
stores when the conversation's own history no longer holds the item.

## Goals

- `recall("<id>")` resolves an item whose data the host kept, after `/compact`, the
  automatic compaction, `shedHistory` and session history trimming — anywhere within
  the session's own life.
- A refusal says exactly why (never-kept bytes, an evicted image) — never a bare miss.

## Non-goals

- Recall across sessions.
- A second copy of any data, or a new lifetime policy (nothing is kept longer or
  shorter than the host keeps it today).
- Data over `RAW_MAX` / past the journal bounds / past the image-store prune: those
  were never kept and their results already say so.
- A journal-search tool for the model.

## Constraints

- `src/assistant/recall.ts` stays pure (no I/O): journal and store access live behind
  the conversation seam (`RecallSource`), as `resolveImage` does today.
- Item ids stay content hashes — `out:` included (tests pin "an old `out:` id remains
  recallable").
- No tool writes the journal; the fallback only reads it.
- Journal bytes hash to the same ids as message bytes: both sides are redacted before
  the id is computed and before the write.
- Journal rows carry ownership tags (untagged for the session, `task`/`subagent` for
  children); a lookup reads only the rows the caller owns, as `journalCallRaw` does.

## Approaches

1. **Fallback to what the host kept (chosen).** On a miss in the live items, build the
   same `BulkyItem`s from the session journal (`call.raw`/`call.result`, stitched
   `shell-out`), the image store (`images/<sha256>.<ext>`) and the session's image
   refs. No new storage; coverage is exactly "what the host kept", which is what the
   promise already says. Costs: one additive journal field (below), and a small cache
   so a miss does not re-hash the journal on every call.
2. **A separate recall store.** Rejected: it duplicates the same bytes or becomes an
   index over the same files — i.e. approach 1 with a second layer and a lifetime
   policy nobody asked for.
3. **Sanitise the ids out of the handoff.** Rejected as the fix: it masks a dead
   promise instead of keeping it. (Cheap to add later as belt-and-braces.)

## Decisions per item kind

- **`res:` — hash verification, free.** Scan the `call` rows the caller owns and hash
  the candidates the id may name: `raw` (framed / cut-with-kept-raw results) and
  `result` (an unframed result's whole text; its sent copy is that text under the
  `OK: ` tag, which `resultData` strips). Skip rows with `omitted.raw`/`omitted.result`
  (journal line bound) and anything over `RAW_MAX` — never kept, already refused
  honestly. Returned content is the kept data itself, as today.
- **`out:` — the id is recorded at write time.** The hashed bytes (`formatShell`'s
  `forModel` copy: raw cwd, fence choice, cut remainder) are not journaled, so the id
  cannot be re-derived. The `shell` event gains one additive field holding the item id
  (`out:<8hex>`) as the message is pushed (`conversation-shell.ts`) — the same bytes the
  imported-`rowOf` path already keeps as `output`. Fallback keys by the recorded id and
  returns the stitched `shell-out` plus the `shell-end` status line as its content —
  the output, under its own recollection mark; a capped recording says so (`capped:
  total`). Byte reconstruction from `formatShell` was considered and dropped: raw cwd,
  the cut remainder and fence details are not journaled, and a brittle reconstruction
  breaks silently.
- **`img:` — the sha, not the journal.** The journal keeps only `ImageMark` (no sha).
  Resolve the 8-hex against the store filenames `images/<sha256>.<ext>` (prune keeps
  the 200 newest) and the image refs the session saves (`Conversation.images`): a ref
  found gives today's behaviour (a stub's honest `is no longer at …` / `has changed …`
  errors); a store file alone rebuilds a ref with the name from the filename and no
  dimensions; both gone is an honest miss.

## The seam

`RecallSource` gains one lazy member, `found(): BulkyItem[]` (journal/store-derived,
cached per conversation and re-read only when the journal has grown). `findItem` runs
over live + derived items at once: one matching path, one ambiguity rule, prefix
matching for free; live items win on the same id. `tools-core.ts`'s `recall` exec
changes only in what it passes in. The miss text (`recall.ts:318`) is reworded: what
the host kept is found from the kept record even after compaction; what is named and
really gone says so.

## Lifetime (written down, per the issue)

The fallback follows the session and its journal: the same life, the same deletion
(`close` takes state + journal + images). After `/clear` the journal stays — ids stay
resolvable — but `/clear` empties the model's context, and an id is 8 hex of a hash:
nobody learns one they were not shown. No new rule overrides the person's.

## To the builder

- Ownership/children: reuse `journalRows`/`journalRowsWhole` and the `task`/
  `subagent` tagging `journalCallRaw` honours; nothing new.
- Adjacent one-liner folded in: `findCallRaw` (`tool-results.ts:186`) considers
  `ev.result` as well as `ev.raw` — the shared lookup the fallback needs, and it closes
  the shed-pipe gap for unframed results.
- Tests: the rig recalls each kind after `/compact` (`res:` framed/unframed, `out:`
  live and imported, `img:` store and session ref); an `omitted` row and a pruned
  image refuse honestly; live + derived ambiguity resolves by the existing rule; the
  pure parts stay in `recall.test.ts`.
