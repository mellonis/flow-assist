# @flow-assist/wire

The flow-assist daemon's socket wire as a versioned contract. One frame is one JSON line;
`src/server/protocol.ts` is the host's own reading of the same frames.

- `WIRE_V` — the wire dialect, and the package's MAJOR: `1.x.y` speaks wire 1. A client
  states it as `v` on its connection's first frame; absent means 1 (a wagon-1 client), and
  another value is refused by name (`the daemon speaks wire 1`) before the connection ends.
- `wireSchemas` — the zod schemas (`frame`, `request`, `reply`, `push`) the daemon and its
  clients exchange.
- `schema.json` — the artifact a client in another language generates its stubs from.
  The checked-in file is what `bun run gen` renders from the zod source, byte for byte.
  Its `$id` (`https://flow-assist.dev/wire/v1/schema.json`) is an identifier, not a
  served address: nothing hosts it, and a consumer reads the file it vendored.
- `breakingDiff(before, after)` — the compatibility check over two artifacts: an empty
  list means compatible. Additions are compatible inside a dialect; a breaking change
  belongs to a `WIRE_V` bump.

Inside a dialect the wire only grows: new ops and new optional properties are additive;
removing or renaming a property, changing a type, tightening `required`, or shrinking an
`enum` is breaking.

The answer verbs (`answerConfirm`, `answerAsk`, `setQuestion`, `answerQuestion`,
`stepParentAsk`) carry the ask's fate under a reply's `outcome`: `applied`, `stale` (first
submit wins) or `refused` in its own words. `markRead` moves a session's `done` to `idle`,
changing nothing else.
