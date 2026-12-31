# @flow-assist/wire

The flow-assist daemon's socket wire as a versioned contract. One frame is one JSON line;
`src/server/protocol.ts` is the host's own reading of the same frames.

- `WIRE_V` — the wire dialect, and the package's MAJOR: `2.x.y` speaks wire 2. A client
  states it as `v` on its connection's first frame; absent means the daemon's own dialect,
  and another value is refused by name (`the daemon speaks wire 2`) before the connection
  ends.
- `wireSchemas` — the zod schemas (`frame`, `request`, `reply`, `push`) the daemon and its
  clients exchange.
- `schema.json` — the artifact a client in another language generates its stubs from.
  The checked-in file is what `bun run gen` renders from the zod source, byte for byte.
  Its `$id` (`https://flow-assist.dev/wire/v2/schema.json`) is an identifier, not a
  served address: nothing hosts it, and a consumer reads the file it vendored.
- `breakingDiff(before, after)` — the compatibility check over two artifacts: an empty
  list means compatible. Additions are compatible inside a dialect; a breaking change
  belongs to a `WIRE_V` bump.

**Dialect 2** is the pipelines wave's contract. A client whose first frame states `v: 1`
is refused by name (`the daemon speaks wire 2`) and the connection ends. What the dialect
states:

- `PipelineSource` carries a fourth kind — `{ kind: 'plugin', plugin }`, a plugin's own
  call, a ledger lane of its own beside its event lanes.
- `ScheduleSpec` is one entry of the person's schedule file: the `pipeline` it names,
  exactly one of `cron`, `at` or `every`, and the optional `timezone`, `args`, `catchUp`
  (`'once'`), `dryRun` (`true`), `enabled`, `project` and `id`. `ScheduleRow` is that entry
  as `scheduleList` answers it, with its `id`, the instant the daemon next plans it for
  (`nextAt`), `spent`, the reason a broken entry cannot fire (`broken`), the lever that
  turned it off (`off`: `'file'` or `'you'`) and the file it was read from (`origin`).
- `PipelineLaunchSpec` and `RunRow` carry the run's own names: `pipeline`, `sessionId`,
  `dryRun` and `params`.
- The verbs the daemon switches on are in the request union: `pipelineList`,
  `pipelineDetail`, `pipelineRun`, `pipelineCanRun`, `pipelineEnable`, `pipelineDisable`,
  `pipelineNew`, `pipelineRemove`, `schedulePause`, `scheduleResume`, `triggersList`,
  `triggersPause`, `triggersResume`, `triggersRemove`, `archive`, `unarchive` and `busy`,
  with `pipeline` beside `sourceKey` on `pipelineRuns`. Their answers ride the one ok
  reply: the definitions under `rows` beside `shadowed` and `errors`, `entry`, `agent`,
  `schedules` with `scheduleError`, `result`, `can`, `triggers` and `running`.
- The pipeline definitions' own shapes: `PipelineEntry` and `PipelineDef` (with
  `PipelineOrigin` and `ArgSpec`), the agent file a definition names (`FoundAgentRow`), the
  person's bindings (`TriggerRow`), and the door's words (`CanRun`, `PipelineRunResult` with
  `CanRunReason` and `PipelineRunReason`).

The artifact feeds the web's vendored copy (`flow-assist-web/wire`), re-vendored at each
bump: `bun run gen` in that tree's `wire/src/gen.ts` renders it there and the generated
client is regenerated from the new `version`.

Inside a dialect the wire only grows: new ops and new optional properties are additive;
removing or renaming a property, changing a type, tightening `required`, or shrinking an
`enum` is breaking. An enum here widens only at a `WIRE_V` bump or an explicit
clients-track-enum-growth decision.

Three shapes the daemon already speaks are now declared — the `closeChild` request (the
close beside `stopChild`: one child's subtree ends, its `node` always a child's key),
`OkReply.list` (the `loadedList` answer's rows, as the finders send them), and
`SnapData.recentCwd` (the shell's recent directories, what `/cd` completes against).
Declaring the snapshot's truth also declares three keys its producer already sends and the
contract did not name: `SnapData.imageBriefs` (what each `[Image #N]` stands for),
`QueuedData.by` (who wrote the line, when not the person) and `EngineState.recentCwd` (the
same recents beside the engine reply's `shellCwd`). They all crossed the socket before the
contract named them; a consumer built from the artifact now sees them, and no frame
changed. The artifact feeds the web's vendored copy
(`flow-assist-web/wire`): a re-vendor runs `bun run gen` in that tree's `wire/src/gen.ts` —
there exactly as here, schema-generated and never hand-edited.

The conversation tree's rows carry two optional marks the artifact does not name —
`resting` (an idle child whose last run answered; the listings fold it behind their
resting line) and `failed` (an idle child whose last turn end failed; it never rests) —
and a `closeChild` answer may carry `said` beside `ok`: the failed child's last words, one
line for the face's toast. Each is additive-optional inside this dialect — the daemon
sends them when they are true, a client that does not read them loses nothing, and no
frame changed.

The answer verbs (`answerConfirm`, `answerAsk`, `setQuestion`, `answerQuestion`,
`stepParentAsk`) carry the ask's fate under a reply's `outcome`: `applied`, `stale` (first
submit wins) or `refused` in its own words. `markRead` moves a session's `done` to `idle`,
changing nothing else.

`loadedList(id)` answers what the named conversation's model may load: the skills and
agents its prompt build lists, at that conversation's own shell root, each row carrying
its standing against the person's trust record. The reply carries the list under `list`;
a conversation the daemon does not run is refused in the verb's own words.

The `/skill` family's verbs (`skillLoad`, `skillTrust`, `agentTrust`) run the person's
`/skill` command WHOLE on the daemon: the trust-record write (`agents.accepted.json`), the
read after the person's yes and `frameSkill` all answer there, and a face is shown the ask
and told what the verb did. `skillLoad(id, name, text?)` resolves the name at that
conversation's shell root and sends the framed body beside the person's text (the host's
own default when there is none) as one message; `skillTrust(id, name)` records without
sending. A project skill the person's record does not cover asks first, on the same y/n
channel an `askConfirm` opens (`name: 'skill'`), and a reply of `asked` says the person's
answer completes the flow — what it then says lands as rows, and the reply carries no
second word. `agentTrust(id, name)` is the same trust record for an agent file — what
`/subagent @agent`'s first start records through — and starts nothing. Each reply carries
one of three fate words (`sent`, `asked`, `note`) or a plain `ok:false` refusal; every note
and refusal is the host's own sentence, the words the chat's own `/skill` speaks.

The `/plugins` family's verbs (`pluginList`, `pluginTrust`, `pluginRemove`) are the
person's own CLI over the plugin registry (`plugins ls|trust|remove`), whole on the
daemon: the registry is the BRAIN's state and every word of the answer is the CLI's own
(`src/loader/plugin-words.ts`, `src/loader/trust.ts`). `pluginList` is read-only and
carries the listing the CLI draws under `lines` (the notes in their place) with the
plugin rows beside it under `plugins` — each row the CLI's own `line` (state words and
provenance as the loader knows them) beside the `name` and `version` a face acts on.
`pluginTrust(name, yes?)` writes the person's trust record (`plugins.trusted.json`,
never from a process the model's command started — the refusal is the family's
record-refused sentence); a link that leads elsewhere than when it was trusted is
refused with both places under `confirm` (`was`, `now`), the face asks the person, and
its yes comes back as `yes` — the CLI's `--yes`. `pluginRemove(name)` is the CLI's
removal: the link goes from `plugins-enabled/`, the source stays, the trust and its
tombstone are forgotten (kept when the process is the model's own, so a link put back
elsewhere never loads on the old word). Each success carries the CLI's own line under
`note`; a refusal keeps the plain `ok:false` + `error` of every other verb.

The `/export` verb (`exportSession(id, path?)`) is the person's `/export [path]`, whole
on the daemon: the session's journal is read and the markdown document is written THERE,
on the machine the files are — `exportMarkdown`, each subagent's journal folded where it
began (`src/assistant/export-command.ts`, the home the chat's own `/export` speaks from).
`path` is what the person typed (`~` the home) and is resolved in the session's shell
directory; with none the document is `session-<id>.md` there. The id is the daemon's own
session universe — a live conversation, else a session on disk — and its journal paths are
resolved at each call, so a session the picker moved is found where it is. The file is
written 0600 and never over one that is already there; there is no y/n, the person typed
it. The reply carries the host's own note under `note` (`Exported this session to …`), or
the host's own words on a plain `ok:false` + `error` — the existing file's sentence, or
the failing thing's own.

The `/usage` verb (`usage(id, arg?)`) answers the person's `/usage [export|all|days:N|
since:DATE]` — the same report body the chat's own `/usage` draws, from one home with it
(`src/assistant/usage-command.ts`): the live line over the day / session / model tables
over the session's usage rows, or the day × model block alone under `export`. `arg` is
what the person typed after `/usage`; with none it is the plain body. The reply carries
the body as the LINES the chat draws under `lines` (the `pluginList` key) and whole under
`value` — one text, two shapings, so a face's rows are the chat's note line for line.
Read-only: it runs no turn and writes nothing, and every line of the answer is redacted
at the door like every other reply.

The `hello` reply carries the daemon's effective bindings beside its flip mark, under
`keys`: every action the host and its plugins bind, to the binding ids the person's config
resolves it to — the map the RUNNING host acts on. `keys` is `appliesOnRestart`, so the
settings files may hold a map this daemon will only ever use at its next start. The field
is optional: a daemon from before it carries none, and a client falls back to its own
reading of the settings files then, preferring this map whenever it is there.

The `inbox` event carries two things: a landing (what arrived in a conversation's inbox)
and a notification (a declared outcome, or a recovered run). `kind` is optional — absent
means the landing this event always was, so a client generated before this addition keeps
reading and drawing it. `kind: 'outcome'` carries `outcome: { status, summary? }`, and
`kind: 'recovered'` says the daemon resumed a run whose work was still owed; `key` is the
one line a banner shows in either case. The line is redacted by the daemon before it is
sent, and no notification adds a required key or renames one.

`send`, `enqueue` and `resume` are PERSON-VOICED: they write what the person writes —
except `send` with `opts.fromInbox`, which lands the text as a `bg` DATA row for the inbox
(the follow-up turn), not as the person's words. `send` and `enqueue` carry an OPTIONAL
`origin`; absent means a client that states none. `resume` writes the
person's own words into a living session (idle → a turn, working → the person's queue; a
closed one is refused) and requires `origin`. On every
person-voiced verb a declared `origin` must be `person`: `plugin` is refused (post the data
with `post`), and `model-shell` is refused. `post` is outside data only: `origin` is
required and must be `plugin`; `person` is refused (use `resume`), and `model-shell` is
refused.

A `resume` queued onto a running turn follows that turn's queue policy: when the turn
fails, the queued text is parked exactly as the person's own queued message is, and starts
no turn of its own.

The `origin` is a CLAIM, not a proof. A same-user process can forge it — it could write the
session files themselves. The socket is `0600` in the host state dir, so the boundary is the
machine's user by construction. What the marking stops is the accident:
`FLOW_ASSIST_MODEL_SHELL=1` marks a process spawned from a model-run command, its client
declares `model-shell`, and the person-voiced verbs refuse it. A client that cannot
establish the person's voice writes `post`, never `resume`, `send` or `enqueue`.

## Writing a client from the artifact

Vendor `schema.json` into your repository and generate the client from it — never from
this package's TypeScript, which is the authoring side of the same document. A client
that reads the document at run time (or generates stubs from it once) stays honest
without importing anything from the host.

1. Read the document's `version`: it is the dialect to state as `v` on the connection's
   first frame, and the version the client was generated for.
2. One request type per `$defs/WireRequest` variant, from its `op` tag and its
   `required` keys; one reply and one push type per `$defs/WireReply` and
   `$defs/WirePush` variant. An event is the `$defs/BrainEvent` variant its `type` tag
   names.
3. Validate what the daemon writes against the reply and push unions. Inside a dialect
   the wire only grows, so an unrecognised field is data, not an error; an unrecognised
   verb or event tag is a contract the client was not generated for.
4. Read an answer verb's fate off the reply's `outcome` (`applied`, `stale`, or
   `refused` with its `error`), never from the bare `ok` word alone.

One op the document offers is not carried by the daemon yet: `askUser` answers
`askUser is unavailable over the daemon`, by name, so the stub can say so before the
first call.

**Pin the vendored file.** Record its SHA-256 beside the generated client, or run
`breakingDiff(old, new)` in CI. A re-vendor whose `version` changed needs a regenerated
client; one inside the same dialect is compatible, while a hash change still says the
contract moved, even when the diff is easy to miss.

`src/__tests__/third-party.test.ts` in this package is the reference consumer: it imports
nothing from this package, reads the artifact from disk, derives the verbs, the dialect,
the event tags and the fate words from it, and drives a real daemon over a raw socket.
