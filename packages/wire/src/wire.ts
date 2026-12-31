// The socket wire as a contract, authored once: the request/reply/push frames the daemon
// and its clients exchange (`src/server/protocol.ts` is the host's own reading of them).
// One frame is one JSON line; `n` matches a reply to its request, and a fire-and-forget
// verb may go without one. Every object is loose: the wire only grows inside a version,
// and a field a newer peer adds rides past an older one instead of failing it.
//
// The dialect number is the package's MAJOR (`WIRE_V`), and the artifact's `version`.
import { z } from 'zod';

/** The wire dialect this package describes. The package's MAJOR equals it. */
export const WIRE_V = 2;

// Who wrote a message into a living session: the person's own voice, a plugin's (data,
// framed as such), a process a model's command started — which never writes the person's
// words — or a pipeline's own leg. One vocabulary the host's runtime list pins to.
const WriteOrigin = z.enum(['person', 'plugin', 'model-shell', 'pipeline'])
  .meta({ id: 'WriteOrigin', description: 'Who wrote a message into a living session.' });

// ─── the read side: what a snapshot and an attach carry ─────────────────────

// A background shell as the tree draws it and as `jobs` lists it — ONE definition, so the
// picker's two doors cannot drift. A tree node leaves `owner` out; a `jobs` row always
// carries it — the subagent whose shell it is, or `this chat` for the conversation's own.
const ShellData = z.looseObject({
  id: z.string(),
  command: z.string(),
  state: z.string(),
  running: z.boolean(),
  ms: z.number(),
  lines: z.number(),
  owner: z.string().optional(),
}).meta({ id: 'ShellData', description: 'What a background shell adds to its tree node, and one row of the jobs list.' });

const TreeNodeData = z.looseObject({
  key: z.string(),
  label: z.string(),
  kind: z.enum(['task', 'subagent', 'shell']),
  depth: z.number(),
  status: z.enum(['working', 'waiting', 'asks', 'queued', 'delayed', 'idle']),
  latest: z.string(),
  startedAt: z.number().nullable(),
  until: z.number().nullable(),
  below: z.number(),
  answered: z.boolean().optional(),
  // The idle child whose last run ended with an answer it delivered: the `/subagent`
  // listings fold it behind the resting line (`list all` draws the row again).
  resting: z.boolean().optional(),
  // The idle child whose last turn end was failed: the listings read `failed` as its
  // state word, the child never rests, and a start with its label refuses.
  failed: z.boolean().optional(),
  asks: z.boolean().optional(),
  model: z.string().optional(),
  shell: ShellData.optional(),
}).meta({ id: 'TreeNodeData', description: 'One live descendant of a conversation: a task, a subagent, or a background shell.' });

const QueuedData = z.looseObject({
  text: z.string(),
  // The line names an image the conversation holds: it waits for the turn's end and
  // keeps the lines behind it waiting (`queueWait`), so a screen draws the boundary
  // without the conversation's images map.
  image: z.boolean().optional(),
  // Who wrote the queued line — the model of the conversation that started the child, or
  // a sibling child (whose `{ sibling }` carries its label); absent is the person's own
  // line. A line another agent wrote never draws as the person's typed text.
  by: z.union([z.literal('model'), z.looseObject({ sibling: z.string() })]).optional(),
  // The per-line hold, SENT BY NOBODY: ⇥'s hold is the queue's own flag (`held` on the
  // snapshot), and a client that reads `hold` reads false on every line — the honest "no
  // line is held by itself" of the queue rule.
  hold: z.boolean().optional(),
}).meta({ id: 'QueuedData', description: "A message queued while something ran: who wrote it (absent is the person), and whether it names an image. ⇥'s hold is the queue's own flag (`held` on the snapshot), never a field of a line." });

// One waiting inbox item, as the chat's strip draws it: the writer's label and the first
// line of its text, single-spaced. It draws dim under the person's queued lines — the
// diamond is the one the item wears as a framed data row when it reaches the model.
const InboxDrawn = z.looseObject({
  label: z.string(),
  head: z.string(),
}).meta({ id: 'InboxDrawn', description: 'One waiting inbox item as the chat strip draws it: the writer\u2019s label and the first line of its text.' });

// An ask's identity: the smallest thing a client can present back after losing its turn.
// `at` is when the ask parked, `askId` is opaque and unique across a brain's restarts.
const AskIdentity = z.looseObject({
  askId: z.string(),
  at: z.string(),
}).meta({ id: 'AskIdentity', description: "An ask's identity, presented back by a client that lost its turn." });

const AskOption = z.looseObject({
  label: z.string(),
  description: z.string().optional(),
}).meta({ id: 'AskOption' });

const AskQuestion = z.looseObject({
  question: z.string(),
  header: z.string().optional(),
  options: z.array(AskOption),
  multiSelect: z.boolean().optional(),
}).meta({ id: 'AskQuestion' });

const AskDraft = z.looseObject({
  cursor: z.number(),
  picked: z.array(z.number()),
  typing: z.boolean(),
  text: z.string(),
  caret: z.number(),
}).meta({ id: 'AskDraft', description: 'One page of the question wizard as the person left it.' });

const AskAnswer = z.looseObject({
  question: z.string(),
  labels: z.array(z.string()),
  other: z.string().optional(),
}).meta({ id: 'AskAnswer' });

const AskState = z.looseObject({
  questions: z.array(AskQuestion),
  index: z.number(),
  drafts: z.array(AskDraft),
  answers: z.array(AskAnswer),
  done: z.boolean(),
  cancelled: z.boolean(),
  identity: AskIdentity.optional(),
}).meta({ id: 'AskState', description: "The question wizard's state, stepped key by key, with the ask's identity." });

// A y/n waiting on a write, as its block draws it.
const PendingConfirm = z.looseObject({
  name: z.string(),
  args: z.string(),
  command: z.string().optional(),
  line: z.string().optional(),
  input: z.string().optional(),
  title: z.string().optional(),
  hint: z.string().optional(),
  whole: z.boolean().optional(),
  at: z.number(),
  identity: AskIdentity.optional(),
}).meta({ id: 'PendingConfirm', description: "A y/n waiting on a write, as its block draws it, with the ask's identity." });

// What waits for the person: a y/n, the model's `ask_user`, or a child's question.
const AskData = z.looseObject({
  kind: z.enum(['confirm', 'question', 'user']),
  body: z.string(),
  path: z.array(z.string()),
  owner: z.string(),
  request: PendingConfirm.optional(),
  state: AskState.optional(),
  identity: AskIdentity.optional(),
  // The instant the run's no-answer window takes the ask, for an ask a run's driver
  // holds. Absent for an ask with no deadline (an ordinary chat's).
  replyBy: z.string().optional(),
  // The chat above the ask: up to five drawn rows of the owner conversation just before
  // it, redacted and each cut to 200 code points. Absent when the tail is empty.
  above: z.array(z.string()).optional(),
}).meta({ id: 'AskData', description: "What waits for the person in a conversation, with the ask's identity." });

const Activity = z.looseObject({
  label: z.string(),
  phase: z.enum(['thinking', 'writing']),
  verb: z.string(),
  toolCount: z.number(),
  turnTokens: z.number(),
}).meta({ id: 'Activity', description: 'What runs now, as the status line draws it.' });

// One item of the assistant's task plan, as the `todo` tool keeps it: a stable id (`t1`,
// `t2`, …), its text and the state it is in. The chat draws the plan in this order.
const TodoItem = z.looseObject({
  id: z.string(),
  text: z.string(),
  status: z.enum(['pending', 'in_progress', 'done']),
}).meta({ id: 'TodoItem', description: "One item of the assistant's task plan." });

const TurnPart = z.looseObject({
  kind: z.enum(['text', 'reasoning', 'tools', 'change']),
  text: z.string().optional(),
  runs: z.array(z.unknown()).optional(),
  change: z.unknown().optional(),
}).meta({ id: 'TurnPart', description: "One piece of a turn, in the order it happened." });

const ViewRecord = z.looseObject({
  kind: z.string(),
  data: z.unknown(),
  phase: z.enum(['live', 'done', 'failed', 'discarded']),
  startedAt: z.number(),
  callId: z.string().optional(),
  seq: z.number().optional(),
  turn: z.number().optional(),
  rows: z.number().optional(),
}).meta({ id: 'ViewRecord', description: "A block a tool asked the host to draw." });

const RowData = z.looseObject({
  role: z.string(),
  content: z.string().nullable().optional(),
  // Who wrote the row when the wire's vocabulary names it: a pipeline's legs say
  // `pipeline`, so a screen never draws the run's instructions as the person's words.
  // Absent is the person's own row (or a client from before the field).
  origin: WriteOrigin.optional(),
  live: z.string().optional(),
  liveQuiet: z.boolean().optional(),
  reasoning: z.string().optional(),
  parts: z.array(TurnPart).optional(),
  jobLines: z.number().optional(),
  duration: z.number().optional(),
  stopped: z.boolean().optional(),
  views: z.array(ViewRecord).optional(),
  discardedCallId: z.string().optional(),
  midTurn: z.boolean().optional(),
  answer: z.string().optional(),
  dismissed: z.boolean().optional(),
  interrupted: z.boolean().optional(),
}).meta({ id: 'RowData', description: 'One row of a conversation as the wire carries it.' });

const TurnLimit = z.looseObject({
  rounds: z.number(),
  lastStep: z.string(),
  by: z.literal('tokens').optional(),
  turnTokens: z.number().optional(),
}).meta({ id: 'TurnLimit' });

const EndData = z.looseObject({
  kind: z.enum(['turn', 'shell', 'interactive', 'command']),
  outcome: z.enum(['answer', 'empty', 'limit', 'stopped', 'failed', 'done']),
  stoppedBy: z.string().optional(),
  error: z.string().optional(),
  limit: TurnLimit.optional(),
  looped: z.number().optional(),
  repeated: z.object({ name: z.string(), count: z.number() }).optional(),
  ms: z.number(),
  tokens: z.number().optional(),
  cached: z.number().optional(),
}).meta({ id: 'EndData', description: 'How a piece of work ended: the quiet line under an answer.' });

// What the provider reported for a conversation's last turn: the request's prompt plus the
// answer it produced, which is the size of the next request to a close approximation.
// `cachedTokens`/`cacheWriteTokens` are absent when the provider reports none — never 0.
// The TypeScript name of the same shape lives here too, beside its wire: the host reads it
// from the wire module and nothing on the client's side imports the model's tree.
export interface TokenUsage { promptTokens: number; completionTokens: number; cachedTokens?: number; cacheWriteTokens?: number }
const TokenUsageShape = z.looseObject({
  promptTokens: z.number(),
  completionTokens: z.number(),
  cachedTokens: z.number().optional(),
  cacheWriteTokens: z.number().optional(),
}).meta({ id: 'TokenUsage', description: 'What the provider reported for a turn: its prompt and answer tokens, and the cache figures when it reports them.' });

// One live child's screen, as the watch draws it and as /subagents reads it: the node's
// key, the labels from the first child down to it, its own rows and the ask that reaches
// the person from it or below it, with the end a stopped one carries.
const ChildDraw = z.looseObject({
  node: z.string(),
  label: z.string(),
  path: z.array(z.string()),
  rows: z.array(RowData),
  ask: AskData.nullable(),
  end: EndData.optional(),
  closeReason: z.enum(['clear', 'park', 'exit', 'parent']).optional(),
}).meta({ id: 'ChildDraw', description: "One live child's screen: its node, its path, its rows and the ask that reaches the person from it." });

// What one `[Image #N]` token stands for: the file's name and pixel size, beside the
// number the transcript names it by. The size rides only when the ref has one.
const ImageBrief = z.looseObject({
  n: z.number(),
  name: z.string(),
  width: z.number().optional(),
  height: z.number().optional(),
}).meta({ id: 'ImageBrief', description: 'What one [Image #N] token stands for: its file name and pixel size.' });

// One row of a command panel — `/model`'s or `/effort`'s — as the TUI's panel draws it:
// the pick's word (`id`), the label, the dim detail (a context window or a thinking
// field's words), the `ok` mark on the running choice, and a group header's kind. The
// daemon builds them where the TUI builds its own (`modelPanelRows`, `effortPanelRows`)
// — the web's picker draws the same rows, one source of truth.
export interface PanelRow { id: string; text: string; detail?: string; tone?: string; kind?: string }
const PanelRowShape = z.looseObject({
  id: z.string(),
  text: z.string(),
  detail: z.string().optional(),
  tone: z.string().optional(),
  kind: z.string().optional(),
}).meta({ id: 'PanelRow', description: 'One row of a command panel — /model\u2019s or /effort\u2019s \u2014 as the TUI\u2019s panel draws it: the pick\u2019s word (id), the label, the dim detail (a context window or a thinking field\u2019s words), the ok mark on the running choice, and a group header\u2019s kind.' });

const SnapData = z.looseObject({
  version: z.number(),
  busy: z.enum(['turn', 'shell', 'interactive', 'command']).nullable(),
  activity: Activity,
  pendingConfirm: PendingConfirm.nullable(),
  pendingQuestion: AskState.nullable(),
  queued: z.array(QueuedData),
  // ⇥'s hold: ONE flag over the person's own queued lines, whatever their number.
  // Optional so a client from before it parses; absent reads as "not held" — and as a
  // snapshot from an older brain, which carried no flag at all.
  held: z.boolean().optional(),
  // The waiting inbox items the strip draws, one dim `◆` row each. Optional the same
  // way; absent is a snapshot from an older brain, never a screen's guess.
  inboxDrawn: z.array(InboxDrawn).optional(),
  autoMode: z.enum(['ask', 'reads', 'all']),
  continueOffer: z.boolean(),
  emptyAnswer: z.boolean(),
  // The engine state a screen draws, pushed with the read side: the plan snapshot, the
  // ↑/↓ history and the shell's working directory. Optional so a client from before this
  // field parses; absent is "the brain has not answered yet", never a guessed value.
  plan: z.array(TodoItem).optional(),
  // The plan's open promises: the design sources no item carries, drawn under the plan.
  // A closed record is the audit trail and never rides here. Absent reads as none.
  promises: z.array(z.looseObject({ source: z.string() })).optional(),
  prompts: z.array(z.string()).optional(),
  shellCwd: z.string().optional(),
  // Where the shell has been this session, newest first — what `/cd` completes against
  // (`ShellState.recents`). Absent in a snapshot an older brain answers with: no
  // recents are offered.
  recentCwd: z.array(z.string()).optional(),
  // The directory the shell captured at creation (the app's own start), beside the one it
  // ended up in (`shellCwd`).
  shellStart: z.string().optional(),
  // The directory holding the session's journal, when the brain knows one: `/export`
  // reads the file there; a session with none exports from its drawn rows.
  journalHome: z.string().optional(),
  // What the frame and the commands read of the session itself: its project, the model
  // and the effort its requests carry — the EFFECTIVE values a turn will run — the
  // handoff summary, what the last turn cost, when the running thing began, the image
  // tokens it holds, and the live children the watch draws. `modelSet`/`effortSet` are
  // the person's own choice over the default (absent = the default). The session's id
  // and title ride the list (`ConversationInfo`), one source per name. Optional: a client
  // from before them parses, and an absent field is a brain that has not answered yet.
  canStop: z.boolean().optional(),
  project: z.string().nullable().optional(),
  model: z.string().optional(),
  modelSet: z.string().optional(),
  // The command panels the conversation's own vocabulary fills: `/model`'s catalogue
  // rows and `/effort`'s levels — absent when the model declares no thinking shape
  // (the client answers the host's own sentence). Optional: a client from before them
  // parses, and an absent panel is an older brain, never one a screen invents.
  modelPanel: z.array(PanelRowShape).optional(),
  effortPanel: z.array(PanelRowShape).optional(),
  effort: z.string().optional(),
  effortSet: z.string().optional(),
  summary: z.string().optional(),
  usage: TokenUsageShape.nullable().optional(),
  segmentStartedAt: z.number().optional(),
  images: z.array(z.number()).optional(),
  // What each `[Image #N]` token stands for — its file's name and pixel size — the same
  // order and window as `images`. Absent is a snapshot from an older brain, never one a
  // screen fills in.
  imageBriefs: z.array(ImageBrief).optional(),
  btwPending: z.number().optional(),
  btwDialog: z.looseObject({
    btwId: z.string(),
    question: z.string(),
    answer: z.string(),
    duration: z.number(),
  }).nullable().optional(),
  lastEnd: EndData.nullable().optional(),
  notice: z.looseObject({ text: z.string(), level: z.literal('error'), seq: z.number() }).nullable().optional(),
  children: z.array(ChildDraw).optional(),
}).meta({ id: 'SnapData', description: 'The drawn state of a conversation beyond its transcript and its list fields, and what its screen reads of the session itself.' });

const ConversationInfo = z.looseObject({
  id: z.string(),
  sessionId: z.string().optional(),
  title: z.string(),
  status: z.enum(['working', 'waiting', 'done', 'idle']),
  tree: z.array(TreeNodeData),
  queue: z.array(QueuedData),
  ask: AskData.nullable(),
  snap: SnapData,
}).meta({ id: 'ConversationInfo', description: 'One conversation as the read side lists it.' });

const BrainSnapshot = z.looseObject({
  conversations: z.array(ConversationInfo),
}).meta({ id: 'BrainSnapshot', description: 'Every conversation the brain runs, as it stands now.' });

const AttachedRows = z.looseObject({
  id: z.string(),
  rows: z.array(RowData),
}).meta({ id: 'AttachedRows', description: 'The transcript one conversation already holds.' });

const Attached = z.looseObject({
  conversations: z.array(ConversationInfo),
  rows: z.array(AttachedRows),
}).meta({ id: 'Attached', description: 'What a client reclaims when it (re)connects.' });

// The state a conversation's engine holds beyond what the read side already lists: the
// plan snapshot, the prompt history ↑/↓ walks, the queued texts, the auto mode and the
// shell's working directory. The environment is never here: it may carry a secret, and
// the terminal's interactive `!!` is the only thing that reads it, through the shell
// task's own verb.
const EngineState = z.looseObject({
  plan: z.array(TodoItem),
  prompts: z.array(z.string()),
  queue: z.array(z.string()),
  autoMode: z.enum(['ask', 'reads', 'all']),
  shellCwd: z.string(),
  // Where the shell has been this session, newest first — the same recents the snapshot
  // carries beside `shellCwd`, what `/cd` completes against.
  recentCwd: z.array(z.string()).optional(),
}).meta({ id: 'EngineState', description: "A conversation's plan, prompt history, queue, auto mode and shell cwd." });

// How full the model's context is, as `/context` draws it: the reading the brain makes
// from its own screens, plan, summary and history, and the two counts the recall line
// shows. A read asked when the panel or the badge needs it, never once per snapshot.
const ContextReading = z.looseObject({
  used: z.number(),
  window: z.number(),
  ratio: z.number(),
  measured: z.boolean(),
  parts: z.array(z.looseObject({ label: z.string(), tokens: z.number() })),
}).meta({ id: 'ContextReading', description: "How full the model's context is, as /context draws it." });

const ContextData = z.looseObject({
  reading: ContextReading,
  stubbed: z.number(),
  recalled: z.number(),
}).meta({ id: 'ContextData', description: 'The context reading /context draws, with the two counts its recall line shows.' });

// The world a terminal's `!!` runs in: the brain's shell directory and the environment
// its commands start from. The ONE reply that carries an environment, read only by the
// `!!` spawn; every other read names the directory alone.
const ShellWorld = z.looseObject({
  cwd: z.string(),
  env: z.record(z.string(), z.string()),
}).meta({ id: 'ShellWorld', description: "The directory and environment a terminal's `!!` runs in." });

// What the terminal reports when its `!!` program comes back: the cleaned, redacted
// recording, the command as the person typed it (`argv` holds shell lines; the terminal's
// `!!` sends one, and the brain joins entries with a space), and how the run ended —
// required, so the brain never invents an `exit ?` or loses a `cd`. The recording is
// capped where every interactive recording already is — `shell.maxChars` — so the verb
// adds no cap of its own.
const InteractiveRecord = z.looseObject({
  recording: z.string(),
  argv: z.array(z.string()),
  result: z.looseObject({
    code: z.number().nullable().optional(),
    signal: z.string().optional(),
    error: z.string().optional(),
    ms: z.number().optional(),
    pwd: z.string().optional(),
    cut: z.number().optional(),
    recorded: z.boolean().optional(),
  }),
}).meta({ id: 'InteractiveRecord', description: "A terminal's `!!` recording and how the run ended." });

// ─── the live stream ────────────────────────────────────────────────────────

const RowsEvent = z.looseObject({ type: z.literal('rows'), id: z.string(), rows: z.array(RowData) }).meta({ id: 'RowsEvent' });
const TurnEndEvent = z.looseObject({ type: z.literal('turn-end'), id: z.string(), end: EndData }).meta({ id: 'TurnEndEvent' });
const AskEvent = z.looseObject({
  type: z.literal('ask'),
  id: z.string(),
  kind: z.enum(['confirm', 'question', 'user']),
  body: z.string(),
  identity: AskIdentity.optional(),
  // The instant the run's no-answer window takes the ask. Absent for an ask with no
  // deadline (an ordinary chat's), never a guessed one.
  replyBy: z.string().optional(),
  // The chat above the ask: up to five drawn rows of the owner conversation just before
  // it, redacted and each cut to 200 code points. Absent when the tail is empty.
  above: z.array(z.string()).optional(),
}).meta({ id: 'AskEvent' });
// An ask that settled, however it settled: `id` is the conversation that held it, `askId`
// names the ask itself — the same id the read side carries and the answers present (one
// name for one ask).
const AskDoneEvent = z.looseObject({ type: z.literal('ask-done'), id: z.string(), askId: z.string().optional(), ok: z.boolean().nullable() }).meta({ id: 'AskDoneEvent' });
const ToastEvent = z.looseObject({ type: z.literal('toast'), text: z.string() }).meta({ id: 'ToastEvent' });
// What landed together in a conversation's inbox (a background result, a plugin's post):
// the count and the key the alert names — the first line of the first item, cut where
// every alert line is. One event per landing, and never the items' text: the rows are the
// transcript's, and this carrier is a count and a key. `kind` and `outcome` are additive:
// absent `kind` means the landing this event always was (a client that knows no
// notification reads it as one), `outcome` says what a declared outcome was.
const InboxOutcome = z.looseObject({
  status: z.enum(['done', 'failed']),
  summary: z.string().optional(),
  // The run's late stamps, additive: a catch-up covers missed slots, a recovered run was
  // resumed after a crash. They lead the event's `key`; a summary never produces them.
  caughtUp: z.boolean().optional(),
  recovered: z.boolean().optional(),
})
  .meta({ id: 'InboxOutcome', description: 'What a conversation declared when its outcome notification arrived.' });
const InboxEvent = z.looseObject({
  type: z.literal('inbox'),
  id: z.string(),
  count: z.number(),
  key: z.string(),
  kind: z.enum(['landing', 'outcome', 'recovered']).optional(),
  outcome: InboxOutcome.optional(),
})
  .meta({ id: 'InboxEvent', description: 'What landed together in a conversation\'s inbox, or the outcome it declared: its count and the line an alert names.' });
// One item of what the person's screens show now (`chatContext`): a label and its text,
// cleaned and capped by the brain before a model can read it.
const ScreenItem = z.looseObject({ label: z.string(), text: z.string() })
  .meta({ id: 'ScreenItem', description: "One item of what the person's screens show now." });
// The brain asks the client that draws the screens to open one: `plugin` carries the
// screen's TARGET key as `<plugin>:<screen>` (the plugin part names who declares it);
// `request` is the identity the answer must present, and `params` are the ones the
// screen declares.
const OpenScreenEvent = z.looseObject({
  type: z.literal('openScreen'),
  id: z.string(),
  request: z.string(),
  plugin: z.string(),
  params: z.record(z.string(), z.unknown()),
}).meta({ id: 'OpenScreenEvent', description: 'The brain asks the client to open a plugin screen.' });
// A chat turn applied at least one write: one marker per turn, whatever the write count.
const WriteAppliedEvent = z.looseObject({ type: z.literal('writeApplied'), id: z.string() })
  .meta({ id: 'WriteAppliedEvent', description: 'A chat turn applied at least one write; the client reloads what it shows.' });
// The client's own connection state, on the same stream a view already subscribes to:
// `up` — the daemon answered the handshake; `down` — the socket is gone; `refused` —
// a daemon of another dialect ended the connection, and `dialect` names it.
const UpEvent = z.looseObject({ type: z.literal('up') }).meta({ id: 'UpEvent' });
const DownEvent = z.looseObject({ type: z.literal('down') }).meta({ id: 'DownEvent' });
const RefusedEvent = z.looseObject({ type: z.literal('refused'), dialect: z.string() }).meta({ id: 'RefusedEvent' });
// A plugin's event for its other half: `plugin` names who fired it, `kind` is the plugin's
// own word for what happened (a watcher says `log`/`journal`, a canvas says `changed`/
// `presence`), `payload` its own body and `at` the instant it fired.
const PluginEventPush = z.looseObject({
  type: z.literal('pluginEvent'),
  plugin: z.string(),
  kind: z.string(),
  payload: z.unknown().optional(),
  at: z.number(),
}).meta({ id: 'PluginEventPush', description: 'A plugin\'s event, pushed to its other half.' });

const BrainEvent = z.discriminatedUnion('type', [RowsEvent, TurnEndEvent, AskEvent, AskDoneEvent, ToastEvent, InboxEvent, OpenScreenEvent, WriteAppliedEvent, UpEvent, DownEvent, RefusedEvent, PluginEventPush])
  .meta({ id: 'BrainEvent', description: 'What a client hears as the brain works.' });

// ─── the write side: one request per verb ───────────────────────────────────

const SkillSend = z.looseObject({
  id: z.string(),
  source: z.string(),
  path: z.string(),
  hash: z.string(),
  framed: z.string(),
}).meta({ id: 'SkillSend', description: "A skill's framed body, as `/skill` sends it." });

const SendOpts = z.strictObject({
  steered: z.boolean().optional(),
  fromInbox: z.boolean().optional(),
  skill: SkillSend.optional(),
}).meta({ id: 'SendOpts', description: 'What a `send` may carry besides its text; the daemon refuses any other key.' });

const ConfirmPrompt = z.looseObject({
  title: z.string(),
  line: z.string(),
  hint: z.string(),
}).meta({ id: 'ConfirmPrompt', description: "A y/n the chat's own flows open." });

// How a session's work ended, as `set_outcome` declared it: the same object the session
// file carries. Additive: a reader that knows no outcome ignores the key.
const Outcome = z.looseObject({
  status: z.enum(['done', 'failed']),
  artifact: z.string().optional(),
  summary: z.string().optional(),
  // The run's ledger stamps, additive: the declaration carries them so a reader drawing
  // the session long after the row landed still says the run was late or resumed.
  caughtUp: z.boolean().optional(),
  recovered: z.boolean().optional(),
  at: z.string(),
}).meta({ id: 'Outcome', description: "How a session's work ended, as the model's set_outcome declared it." });

// One session as the brain lists it for the picker: the file's own fields and the brain's
// status. `status` is the five-value vocabulary the picker already draws; `held` is a
// genuinely foreign lock, `done` the brain's seen-mark. `outcome` rides along and changes
// no status.
const SessionRow = z.looseObject({
  id: z.string(),
  title: z.string(),
  project: z.string().nullable(),
  status: z.enum(['working', 'waiting', 'done', 'held', 'idle']),
  outcome: Outcome.optional(),
  // The brain's attention mark: a put-away answer nobody here has read (the registry's
  // `unseen` bookkeeping, reconciled at every read of this list). Absent is "not owed".
  unseen: z.boolean().optional(),
  updatedAt: z.string(),
  // `here` is the CLIENT's word for a session this process runs that is not the one on
  // screen; the brain never sends it (its live sessions read `ours`).
  lock: z.enum(['free', 'ours', 'held', 'here']).optional(),
  bytes: z.number().optional(),
  turns: z.number().optional(),
  text: z.string().optional(),
  dir: z.string().optional(),
}).meta({ id: 'SessionRow', description: 'One session as the brain lists it for the picker.' });

// What an answer verb did: the ask it named was settled, it was already settled (first
// submit wins), or the verb refused in its own words. The daemon carries this object under
// a reply's `outcome`, beside the `ok`/`stale`/`error` words a wagon-1 client reads.
const AnswerOutcome = z.discriminatedUnion('ok', [
  z.looseObject({ ok: z.literal('applied') }),
  z.looseObject({ ok: z.literal('stale') }),
  z.looseObject({ ok: z.literal('refused'), error: z.string() }),
]).meta({ id: 'AnswerOutcome', description: 'What a y/n or question verb did: applied, stale, or refused in its own words.' });

// ─── a pipeline ─────────────────────────────────────────────────────────────

// Where a run came from: the person, a schedule slot, a plugin that saw an event, or a
// plugin's own call. The source's own id names the ledger's lane — a plugin's call is a
// lane of its own beside the event lanes — and a launch's dedupeKey is what stops the
// same work twice.
const PipelineSource = z.discriminatedUnion('kind', [
  z.looseObject({ kind: z.literal('person') }),
  z.looseObject({ kind: z.literal('schedule'), id: z.string() }),
  z.looseObject({ kind: z.literal('event'), plugin: z.string(), key: z.string() }),
  z.looseObject({ kind: z.literal('plugin'), plugin: z.string() }),
]).meta({ id: 'PipelineSource', description: 'Where a pipeline run came from: the person, a schedule slot, a plugin event, or a plugin\u2019s own call.' });

// One fact a source supplies for its launch: a label and its text, capped and cleaned as a
// screen's item is, and framed for the model as DATA.
const PipelineFact = z.looseObject({
  label: z.string(),
  text: z.string(),
}).meta({ id: 'PipelineFact', description: 'One fact a source supplies for its pipeline launch.' });

// What every launch door lands.
const PipelineLaunchSpec = z.looseObject({
  agentFile: z.string(),
  // The project the run starts in; absent — the run has no project.
  project: z.string().optional(),
  dedupeKey: z.string(),
  source: PipelineSource,
  // The agent file's parameters by name: what a door knows and the file declares. A name
  // the file does not declare, or a declared one left out with no value, refuses the
  // launch by name; a parameter the file calls optional may stay away.
  params: z.record(z.string(), z.string()).optional(),
  draft: z.string().optional(),
  facts: z.array(PipelineFact).optional(),
  // A run that covers slots a slept machine missed.
  caughtUp: z.boolean().optional(),
  // The pipeline the door ran, when it names one — the name the run's claim and its
  // ledger row carry.
  pipeline: z.string().optional(),
  // A rehearsal: the launch message frames the rehearsal fact and tells the model to
  // change nothing, and the ledger row is marked `dryRun: true`.
  dryRun: z.boolean().optional(),
}).meta({ id: 'PipelineLaunchSpec', description: 'A pipeline launch: the agent file, its optional project, the work key, the source with its seed, and the parameters the door fills.' });

// A trigger for a chain that is already live: the key and source the launch claimed, with
// the facts the source supplies now. It delivers to the run; it never starts one.
const PipelineTriggerSpec = z.looseObject({
  dedupeKey: z.string(),
  source: PipelineSource,
  facts: z.array(PipelineFact).optional(),
}).meta({ id: 'PipelineTriggerSpec', description: 'A trigger for a live pipeline chain: the same key and source, with the facts it brings now.' });

// Where a definition was read from: the project's file, the person's, or a plugin's — its
// `path` the file, and the plugin that holds it on a plugin's.
const PipelineOrigin = z.looseObject({
  kind: z.enum(['project', 'person', 'plugin']),
  path: z.string(),
  plugin: z.string().optional(),
}).meta({ id: 'PipelineOrigin', description: 'Where a pipeline definition was read from: the project, the person, or a plugin.' });

// One argument a pipeline definition declares: its type, whether a launch must supply it,
// and the checks its value must pass.
const ArgSpec = z.looseObject({
  type: z.enum(['string', 'number', 'boolean']),
  required: z.boolean().optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  pattern: z.string().optional(),
  enum: z.array(z.string()).optional(),
  description: z.string().optional(),
}).meta({ id: 'ArgSpec', description: 'One argument a pipeline definition declares.' });

// A pipeline definition as its file holds it: the agent file its run works under, the
// arguments it declares, which plugins may start it (`*` — any), whether its own file
// turns it off, and the seed its launch passes as the draft.
const PipelineDef = z.looseObject({
  name: z.string(),
  description: z.string().optional(),
  agent: z.string(),
  args: z.record(z.string(), ArgSpec),
  allow: z.union([z.literal('*'), z.array(z.string())]),
  disabled: z.boolean(),
  seed: z.string().optional(),
  origin: PipelineOrigin,
}).meta({ id: 'PipelineDef', description: 'One pipeline definition as its file holds it.' });

// One definition as the daemon reads it: exactly one of `def` and `broken` — a definition
// that cannot be used keeps its name and says why, and `off` is the lever that turns the
// pipeline off (`file` — its own `disabled: true`; `you` — the person's list).
const PipelineEntry = z.looseObject({
  name: z.string(),
  agent: z.string().optional(),
  def: PipelineDef.optional(),
  broken: z.string().optional(),
  origin: PipelineOrigin.optional(),
  off: z.enum(['file', 'you']).optional(),
}).meta({ id: 'PipelineEntry', description: 'One pipeline definition as the daemon reads it, with the lever that turns it off.' });

// One argument value a person's own run gives a pipeline: the names the definition
// declares, each a value of any JSON type (the door binds it to the declared type).
const PipelineRunArgs = z.record(z.string(), z.unknown());

// What a person's own run asks beside the pipeline's name and its arguments: a rehearsal
// that writes nothing, a dedupe key the caller fixes (a run otherwise takes a fresh one
// per call), and the project the run starts in — absent, the run has no project.
const PipelineRunOpts = z.looseObject({
  dryRun: z.boolean().optional(),
  dedupeKey: z.string().optional(),
  project: z.string().optional(),
}).meta({ id: 'PipelineRunOpts', description: 'What a person\u2019s own run of a pipeline asks beside its name and arguments.' });

// The reasons the door refuses a pipeline with: `canRun` answers the first five, and a run
// adds `invalid-args` when the caller's values do not bind to the definition's arguments.
const CanRunReason = z.enum(['not-found', 'not-allowed', 'disabled', 'agent-not-found', 'cap-reached'])
  .meta({ id: 'CanRunReason', description: 'Why a pipeline may not run for this caller.' });
const PipelineRunReason = z.enum(['not-found', 'not-allowed', 'disabled', 'agent-not-found', 'cap-reached', 'invalid-args'])
  .meta({ id: 'PipelineRunReason', description: 'Why a pipeline run did not start.' });

// Whether a pipeline may run for this caller at all.
const CanRun = z.discriminatedUnion('ok', [
  z.looseObject({ ok: z.literal(true) }),
  z.looseObject({ ok: z.literal(false), reason: CanRunReason, message: z.string() }),
]).meta({ id: 'CanRun', description: 'Whether a pipeline may run for this caller: yes, or the reason and the door\u2019s own words.' });

// What a run through the door did: the session it started, or why it did not start.
const PipelineRunResult = z.discriminatedUnion('ok', [
  z.looseObject({ ok: z.literal(true), sessionId: z.string() }),
  z.looseObject({ ok: z.literal(false), reason: PipelineRunReason, message: z.string() }),
]).meta({ id: 'PipelineRunResult', description: 'What a person\u2019s own run of a pipeline did: the session it started, or why it did not.' });

// A trigger binding as the person's config holds it: the rule a plugin's event names, the
// pipelines the event starts, whether the person paused the binding, and the project the
// runs start in (absent — no project).
const TriggerRow = z.looseObject({
  rule: z.string(),
  pipelines: z.array(z.string()),
  paused: z.boolean(),
  project: z.string().optional(),
}).meta({ id: 'TriggerRow', description: 'One trigger binding as the person\u2019s config holds it.' });

// A schedule entry as the person's file holds it: the pipeline it names, exactly one of
// the three kinds, and the optional fields around them — the zone a cron line or a bare
// wall time reads on, the pipeline's arguments, the one catch-up run a missed window
// gets, a rehearsal, whether the entry is on for everyone sharing the file, and the
// project the run starts in. The person's `add` is the trust act.
const scheduleSpecShape = {
  // The entry's id, when the person names one; the person's `add` hands one back.
  id: z.string().optional(),
  pipeline: z.string(),
  // Exactly one of the three kinds names a real schedule: a cron-subset line, a wall
  // clock time, or an interval.
  cron: z.string().optional(),
  at: z.string().optional(),
  every: z.string().optional(),
  // The zone a cron line or a bare wall time reads on.
  timezone: z.string().optional(),
  // The pipeline's arguments by name, filled into every run this entry starts; a value is
  // literal text.
  args: z.record(z.string(), z.string()).optional(),
  // The one catch-up run a missed window gets, and a rehearsal that writes nothing.
  catchUp: z.literal('once').optional(),
  dryRun: z.literal(true).optional(),
  enabled: z.boolean().optional(),
  project: z.string().optional(),
};
const ScheduleSpec = z.looseObject(scheduleSpecShape)
  .meta({ id: 'ScheduleSpec', description: "One schedule entry: the pipeline it names, exactly one of a cron line, a wall time or an interval, and the fields around them." });
// One entry as the daemon lists it: the spec with its id, the instant the daemon's state
// next plans it for (null — a spent one-shot, or nothing planned yet), whether a one-shot
// is spent, the reason a broken entry cannot fire, and which lever turned it off.
const ScheduleRow = z.looseObject({
  ...scheduleSpecShape,
  id: z.string(),
  nextAt: z.string().nullable().optional(),
  spent: z.boolean().optional(),
  broken: z.string().optional(),
  off: z.enum(['file', 'you']).optional(),
  // Where the entry was read from: the file the daemon read, and the plugin that holds it
  // when a plugin's.
  origin: z.looseObject({ kind: z.string(), path: z.string(), plugin: z.string().optional() }).optional(),
}).meta({ id: 'ScheduleRow', description: "One schedule entry as the daemon lists it, with its id, its next planned instant and the lever that turned it off." });

// One finished run, as the runs ledger keeps it.
const RunRow = z.looseObject({
  sourceKey: z.string(),
  dedupeKey: z.string(),
  startedAt: z.string(),
  endedAt: z.string().optional(),
  // Outcome — the session declared; stopped — the run came to rest without a declaration;
  // cancelled — the work was given up. The status union never grows these.
  verdict: z.enum(['outcome', 'stopped', 'cancelled']).optional(),
  outcomeStatus: z.enum(['done', 'failed']).optional(),
  summary: z.string().optional(),
  deferrals: z.array(z.looseObject({ at: z.string(), reason: z.string() })),
  recovered: z.boolean().optional(),
  caughtUp: z.boolean().optional(),
  // Who held the wheel at the end: the daemon, or a person who took over. A run a person
  // left and the daemon resumed says `auto` beside `handedBack`.
  driver: z.enum(['auto', 'person']).optional(),
  handedBack: z.boolean().optional(),
  // The run's own names: the pipeline the door ran (absent when it named none), the
  // session the run lived in, a rehearsal, and the parameter values the launch supplied,
  // so a ledger row re-runs as it ran.
  pipeline: z.string().optional(),
  sessionId: z.string().optional(),
  dryRun: z.literal(true).optional(),
  params: z.record(z.string(), z.string()).optional(),
}).meta({ id: 'RunRow', description: 'One finished pipeline run, as the runs ledger keeps it.' });

// A run the daemon drives now, before its ledger row lands: the claim's identity and the
// run's own words, redacted at the daemon's door.
const PipelineLiveRow = z.looseObject({
  sessionId: z.string(),
  title: z.string().optional(),
  sourceKey: z.string(),
  dedupeKey: z.string(),
  agent: z.string().optional(),
  // Who holds the wheel now: the daemon, or a person who took over. The union is the
  // finished rows' own and does not grow.
  driver: z.enum(['auto', 'person']).optional(),
  startedAt: z.string(),
  deferrals: z.number().optional(),
  // The run's late stamps, the same ones its ledger row repeats at the end: a catch-up
  // covers missed slots, a recovered run was resumed after a crash. Additive and
  // optional — a client that knows neither draws the plain working row.
  caughtUp: z.boolean().optional(),
  recovered: z.boolean().optional(),
}).meta({ id: 'PipelineLiveRow', description: 'A pipeline run the daemon drives now, before its ledger row lands.' });

const envelope = {
  n: z.number().optional(),
  // The dialect a client speaks, on the connection's FIRST frame only; absent means this
  // daemon's own dialect. Another value is refused by name and the connection ends.
  v: z.number().optional().meta({
    description: "The wire dialect, on the connection's first frame only; absent means this daemon's own dialect. Another value is refused by name and the connection ends.",
  }),
};
const request = (shape: z.ZodRawShape) => z.looseObject({ ...envelope, ...shape });

const SnapshotRequest = request({ op: z.literal('snapshot') }).meta({ id: 'SnapshotRequest' });
const AttachRequest = request({ op: z.literal('attach') }).meta({ id: 'AttachRequest' });
const SubscribeRequest = request({ op: z.literal('subscribe') }).meta({ id: 'SubscribeRequest' });
const EventsRequest = request({ op: z.literal('events') }).meta({ id: 'EventsRequest' });
// `send` and `enqueue` are person-voiced: `origin` is optional (absent is a wagon-1 client
// and today's behaviour), and a declared one that is not the person's is refused.
const SendRequest = request({ op: z.literal('send'), id: z.string(), text: z.string(), opts: SendOpts.optional(), origin: WriteOrigin.optional() }).meta({ id: 'SendRequest' });
const StopRequest = request({ op: z.literal('stop'), id: z.string(), key: z.string() }).meta({ id: 'StopRequest' });
// An answer may present the ask's identity back (`askId`): a client that lost its turn
// proves which ask it answers, and an ask that is gone or another one answers `stale`.
const AnswerConfirmRequest = request({
  op: z.literal('answerConfirm'),
  id: z.string(),
  ok: z.boolean(),
  by: z.enum(['person', 'dismiss']).optional(),
  node: z.string().optional(),
  askId: z.string().optional(),
}).meta({ id: 'AnswerConfirmRequest' });
const AnswerAskRequest = request({ op: z.literal('answerAsk'), id: z.string(), text: z.string(), askId: z.string().optional() }).meta({ id: 'AnswerAskRequest' });
const SetQuestionRequest = request({ op: z.literal('setQuestion'), id: z.string(), state: AskState, askId: z.string().optional() }).meta({ id: 'SetQuestionRequest' });
const AnswerQuestionRequest = request({ op: z.literal('answerQuestion'), id: z.string(), state: AskState, askId: z.string().optional() }).meta({ id: 'AnswerQuestionRequest' });
const StepParentAskRequest = request({ op: z.literal('stepParentAsk'), id: z.string(), state: AskState, node: z.string().optional(), askId: z.string().optional() }).meta({ id: 'StepParentAskRequest' });
const MarkReadRequest = request({ op: z.literal('markRead'), id: z.string() }).meta({ id: 'MarkReadRequest' });
// What the named conversation's model may load: the skills and agents its prompt build
// lists, each row carrying its standing. The reply carries the list under `list`.
const LoadedListRequest = request({ op: z.literal('loadedList'), id: z.string() }).meta({ id: 'LoadedListRequest' });
// The `/skill` family's verbs — the person's command parity: the whole host flow runs on
// the daemon (the trust-record write, the read after the person's yes and `frameSkill`
// are its own) and a face is shown the ask and told what happened. `skillLoad` is
// `/skill <name> [text]`; `skillTrust` is `/skill trust <name>` — the record at its own
// word, with nothing sent; `agentTrust` is the trust record for an agent file
// (`recordAgentStart`), what `/subagent @agent`'s first start records through. A name is
// the finder's own — a bare skill name, or `<plugin>/<name>`.
const SkillLoadRequest = request({ op: z.literal('skillLoad'), id: z.string(), name: z.string(), text: z.string().optional() })
  .meta({ id: 'SkillLoadRequest', description: "`/skill <name> [text]`: the skill's framed body and the person's text go to the conversation as one message." });
const SkillTrustRequest = request({ op: z.literal('skillTrust'), id: z.string(), name: z.string() })
  .meta({ id: 'SkillTrustRequest', description: "`/skill trust <name>`: the person records this skill's content, and nothing is sent." });
// The trust record for an agent file (`recordAgentStart`), what `/subagent @agent`'s first
// start records through. `hash` is the content the person was ASKED about (or the bytes
// the start ran) — the object the face's own read made, carried as it is. The daemon
// binds the record to those bytes: a hash that no longer matches what is on disk is
// refused in the family's own words and nothing is recorded, so a file that moved under
// the question is never silently promoted.
const AgentTrustRequest = request({ op: z.literal('agentTrust'), id: z.string(), name: z.string(), hash: z.string().optional() })
  .meta({ id: 'AgentTrustRequest', description: "The trust record for an agent file: the write `/subagent @agent`'s first start records through." });
// The `/plugins` family's verbs — the person's own CLI over the plugin registry
// (`plugins ls|trust|remove`), one logic on the daemon: the registry is the BRAIN's
// state and every word the reply carries is the CLI's own
// (src/loader/plugin-words.ts, src/loader/trust.ts). `pluginList` is read-only and
// answers the listing the CLI draws — its lines as the CLI prints them (its notes
// included) and the plugin rows beside, each row the CLI's own line with the name and
// version a face acts on. `pluginTrust` is `plugins trust <name>`: a link that leads
// elsewhere than when it was trusted is refused with both places under `confirm`, the
// face asks the person, and its yes comes back here as `yes` — the CLI's `--yes`.
// `pluginRemove` is `plugins remove <name>`. Each success carries the CLI's own line
// under `note`; a refusal keeps the plain `ok:false` + `error` of every other verb.
const PluginListRow = z.looseObject({
  name: z.string(),
  version: z.string(),
  line: z.string(),
}).meta({ id: 'PluginListRow', description: "One plugin row of the `plugins ls` listing: what a face acts on (name, version) beside the CLI's own row." });
const PluginListRequest = request({ op: z.literal('pluginList') })
  .meta({ id: 'PluginListRequest', description: '`plugins ls`: the plugin registry as the CLI lists it.' });
const PluginTrustRequest = request({ op: z.literal('pluginTrust'), name: z.string(), yes: z.boolean().optional() })
  .meta({ id: 'PluginTrustRequest', description: "`plugins trust <name>`: the person's record that this plugin may load; `yes` is the CLI's `--yes`." });
const PluginRemoveRequest = request({ op: z.literal('pluginRemove'), name: z.string() })
  .meta({ id: 'PluginRemoveRequest', description: "`plugins remove <name>`: the plugin is unlinked from plugins-enabled and its trust forgotten." });
// The picker's session list and its writes: the brain reads the list and holds the
// sessions' locks; `moveToProject` names the project's mirror or null for the top level.
const SessionsRequest = request({ op: z.literal('sessions') }).meta({ id: 'SessionsRequest' });
// The brain's own housekeeping on the sessions it owns: prune past `sessions.keep`,
// sweep journals past `sessions.journalDays`. The screen asks; the brain deletes.
const MaintainRequest = request({ op: z.literal('maintain') }).meta({ id: 'MaintainRequest', description: "The brain's session housekeeping: prune old sessions and sweep journals where the brain keeps them." });
// What a kill of the daemon would end, as the `serve --stop` and `serve --restart` guards
// ask before they signal: the running turns, the children below them and the background
// jobs, each named in one line under `running` — `[]` is nothing in flight.
const BusyRequest = request({ op: z.literal('busy') }).meta({ id: 'BusyRequest', description: 'What a kill of the daemon would end, one line per thing running.' });
// The `/export` verb — the person's command, whole, on the daemon: the session's journal
// is read and the document is written HERE (the machine the files are on), `exportMarkdown`
// with each subagent's journal folded where it began. `path` is what the person typed —
// the daemon resolves it in the session's shell directory, `~` the home — and with none
// the document is `session-<id>.md` there. It takes no y/n (the person typed it), writes
// 0600, and never writes over a file that is already there. The reply carries the host's
// own note under `note` — the words the chat's own `/export` speaks
// (`src/assistant/export-command.ts`); a refusal stays the plain `ok:false` + `error`.
const ExportSessionRequest = request({ op: z.literal('exportSession'), id: z.string(), path: z.string().optional() })
  .meta({ id: 'ExportSessionRequest', description: '`/export [path]`: the session as a markdown document, written where the person typed — never over an existing file.' });
// The `/usage` verb — the person's report body, one home with the chat's own `/usage`
// (src/assistant/usage-command.ts, the sentences and the tables it draws): the live line
// over the day / session / model tables over one session's usage rows, or the day × model
// block alone when `arg` says `export`. `arg` is the words after `/usage` — `export`,
// `all` (every usage home under the sessions root), `days:N` / `since:DATE` (a
// wall-clock cut) — and with none it is the plain body. Read-only: it runs no turn and
// writes nothing (the report's own lazy backfill aside). The reply carries the body as
// the LINES the chat's `/usage` draws (`lines`) and whole (`value`); the two are one text.
const UsageRequest = request({ op: z.literal('usage'), id: z.string(), arg: z.string().optional() })
  .meta({ id: 'UsageRequest', description: '`/usage [export|all|days:N|since:DATE]`: the session\'s token usage report, as the chat\'s own `/usage` draws it.' });
// A pipeline's launch (the agent file, its project, the work key and the source) and the
// runs ledger read. The launch is the person's, a schedule's or a plugin's one door.
const PipelineLaunchRequest = request({ op: z.literal('pipelineLaunch'), spec: PipelineLaunchSpec })
  .meta({ id: 'PipelineLaunchRequest', description: 'A pipeline launch: a headless session the brain drives to its declared outcome.' });
const PipelineTriggerRequest = request({ op: z.literal('pipelineTrigger'), spec: PipelineTriggerSpec })
  .meta({ id: 'PipelineTriggerRequest', description: 'A trigger for a live pipeline chain: a message into its run, never a second run.' });
const PipelineRunsRequest = request({ op: z.literal('pipelineRuns'), sourceKey: z.string().optional(), pipeline: z.string().optional() })
  .meta({ id: 'PipelineRunsRequest', description: "The runs ledger: one source's finished runs, or every source's; `pipeline` narrows the rows to those carrying a pipeline's name, across every lane its doors use." });
// The pickup sweep: the daemon resumes the pipeline runs its record says are still open
// and names the sessions, or the runs it held out in its own words.
const PipelineRecoverRequest = request({ op: z.literal('pipelineRecover') })
  .meta({ id: 'PipelineRecoverRequest', description: 'Resume the pipeline runs a crash left open; the answer names the sessions or the hold-outs.' });
// The pipeline definitions the daemon reads: every entry, the person's entries a project
// file shadows and the files that could not be read — for `project` when one is named,
// else the person's and the plugins' own. `project` is where the definitions are read
// from, never where a run starts.
const PipelineListRequest = request({ op: z.literal('pipelineList'), project: z.string().optional() })
  .meta({ id: 'PipelineListRequest', description: 'The pipeline definitions the daemon reads, with the shadowed entries and the files that could not be read.' });
// One pipeline by name: its definition, the agent file it names, the schedule entries
// that start it and its ledger rows. A name no definition carries is refused.
const PipelineDetailRequest = request({ op: z.literal('pipelineDetail'), name: z.string(), project: z.string().optional() })
  .meta({ id: 'PipelineDetailRequest', description: "One pipeline: its definition, the agent file it names, its schedule entries and its runs." });
// The person's own run of a pipeline by name: the arguments bound to the definition's own,
// the door's checks, the launch. `opts.project` is where the run starts in; absent, the
// run has no project.
const PipelineRunRequest = request({ op: z.literal('pipelineRun'), name: z.string(), args: PipelineRunArgs, opts: PipelineRunOpts.optional() })
  .meta({ id: 'PipelineRunRequest', description: "The person's own run of a pipeline by name, with its arguments and the run's options." });
// Whether the person may run the pipeline now, in `project` when one is named.
const PipelineCanRunRequest = request({ op: z.literal('pipelineCanRun'), name: z.string(), project: z.string().optional() })
  .meta({ id: 'PipelineCanRunRequest', description: 'Whether the person may run a pipeline now, and the door\u2019s reason when not.' });
// The person's levers over a pipeline: its name in their `pipelines.disabled` list
// (`enable` takes it out), a stub definition written in their own files, and a definition
// removed from their own files. The definition file is never edited by a lever.
const PipelineEnableRequest = request({ op: z.literal('pipelineEnable'), name: z.string(), project: z.string().optional() })
  .meta({ id: 'PipelineEnableRequest', description: 'Take a pipeline out of the person\u2019s disabled list.' });
const PipelineDisableRequest = request({ op: z.literal('pipelineDisable'), name: z.string(), project: z.string().optional() })
  .meta({ id: 'PipelineDisableRequest', description: 'Name a pipeline in the person\u2019s disabled list.' });
const PipelineNewRequest = request({ op: z.literal('pipelineNew'), name: z.string(), project: z.string().optional() })
  .meta({ id: 'PipelineNewRequest', description: 'Write a stub pipeline definition in the person\u2019s own files.' });
const PipelineRemoveRequest = request({ op: z.literal('pipelineRemove'), name: z.string(), project: z.string().optional() })
  .meta({ id: 'PipelineRemoveRequest', description: 'Remove a pipeline definition from the person\u2019s own files.' });
// A schedule's management: the person's add (which records trust in the agent file), a
// remove by id, and the registry read. The daemon's tick fires the due slots.
const ScheduleAddRequest = request({ op: z.literal('scheduleAdd'), spec: ScheduleSpec })
  .meta({ id: 'ScheduleAddRequest', description: 'Add a schedule and record trust in its agent file.' });
const ScheduleRemoveRequest = request({ op: z.literal('scheduleRemove'), id: z.string() })
  .meta({ id: 'ScheduleRemoveRequest', description: 'Remove one schedule by its id.' });
const ScheduleListRequest = request({ op: z.literal('scheduleList') })
  .meta({ id: 'ScheduleListRequest', description: "The person's schedule entries, oldest first, with each next planned instant." });
// The person's own pause lever over a schedule entry: its id in their `schedules.disabled`
// list (`resume` takes it out); the shared entry file is never edited.
const SchedulePauseRequest = request({ op: z.literal('schedulePause'), id: z.string() })
  .meta({ id: 'SchedulePauseRequest', description: "Name a schedule entry in the person's disabled list." });
const ScheduleResumeRequest = request({ op: z.literal('scheduleResume'), id: z.string() })
  .meta({ id: 'ScheduleResumeRequest', description: "Take a schedule entry out of the person's disabled list." });
// The person's trigger bindings: the `triggers` subtree of their own config, one row per
// rule; pause and resume write `triggers.<rule>.paused`, and remove unsets the rule.
const TriggersListRequest = request({ op: z.literal('triggersList') })
  .meta({ id: 'TriggersListRequest', description: "The person's trigger bindings, one row per rule, sorted by rule." });
const TriggersPauseRequest = request({ op: z.literal('triggersPause'), rule: z.string() })
  .meta({ id: 'TriggersPauseRequest', description: "Pause one trigger binding by its rule's name." });
const TriggersResumeRequest = request({ op: z.literal('triggersResume'), rule: z.string() })
  .meta({ id: 'TriggersResumeRequest', description: "Resume one trigger binding by its rule's name." });
const TriggersRemoveRequest = request({ op: z.literal('triggersRemove'), rule: z.string() })
  .meta({ id: 'TriggersRemoveRequest', description: "Take one trigger binding out of the person's config." });
const RenameRequest = request({ op: z.literal('rename'), id: z.string(), title: z.string() }).meta({ id: 'RenameRequest' });
const MoveToProjectRequest = request({ op: z.literal('moveToProject'), id: z.string(), project: z.string().nullable() }).meta({ id: 'MoveToProjectRequest' });
const RemoveRequest = request({ op: z.literal('remove'), id: z.string() }).meta({ id: 'RemoveRequest' });
// A parked session's journals compressed and its state file stamped archived, and the
// reverse: the journals put back and the stamp dropped. Each answers the write family's
// fate, never an empty answer.
const ArchiveRequest = request({ op: z.literal('archive'), id: z.string() }).meta({ id: 'ArchiveRequest', description: "Compress a parked session's journals and stamp its state file archived." });
const UnarchiveRequest = request({ op: z.literal('unarchive'), id: z.string() }).meta({ id: 'UnarchiveRequest', description: "Put an archived session's journals back and drop the archive stamp." });
// What a fresh session carries over from the chat it replaces: the history the field walks,
// the turn counter, the last verb, and the list as the chat last drew it. The brain sets it
// on the new conversation; the client keeps no copy.
const NewSessionCarry = z.looseObject({
  prompts: z.array(z.string()).optional(),
  turn: z.number().optional(),
  verb: z.string().optional(),
  drawnRows: z.array(RowData).nullable().optional(),
  carryFrom: z.string().optional(),
}).meta({ id: 'NewSessionCarry', description: 'What a new session carries over from the chat it replaces.' });

// The lifecycle verbs: a fresh session (answered with the id this client names it by), the
// session's end (`park` puts it away and is refused while it has work; `clear` writes it
// closed — a session has no parent), a fork at the conversation or at one of its asides
// (`text` names the aside), and the write of the session as it stands now. The fork's copy
// is the brain's and never crosses the socket; a new session's carry is the chat's own.
const NewSessionRequest = request({ op: z.literal('newSession'), carry: NewSessionCarry.optional() }).meta({ id: 'NewSessionRequest' });
const CloseRequest = request({ op: z.literal('close'), id: z.string(), kind: z.enum(['park', 'clear']) }).meta({ id: 'CloseRequest' });
const ForkRequest = request({ op: z.literal('fork'), id: z.string(), kind: z.enum(['fork', 'btw']), text: z.string().optional() }).meta({ id: 'ForkRequest' });
const PersistRequest = request({ op: z.literal('persist'), id: z.string() }).meta({ id: 'PersistRequest' });
const AskConfirmRequest = request({ op: z.literal('askConfirm'), id: z.string(), request: ConfirmPrompt, name: z.enum(['agent', 'skill']).optional() }).meta({ id: 'AskConfirmRequest' });
const AskUserRequest = request({ op: z.literal('askUser'), id: z.string(), questions: z.array(AskQuestion) }).meta({ id: 'AskUserRequest' });
const EnqueueRequest = request({ op: z.literal('enqueue'), id: z.string(), text: z.string(), origin: WriteOrigin.optional() }).meta({ id: 'EnqueueRequest' });
// What the person sees now, uploaded by the client that draws it: last write wins on the
// brain, never a message and never the journal's. `screenOpened` is that client's answer
// to an `openScreen` push, in its own words.
const SetScreenRequest = request({ op: z.literal('setScreen'), id: z.string(), items: z.array(ScreenItem) }).meta({ id: 'SetScreenRequest' });
const ScreenOpenedResult = z.union([
  z.looseObject({ ok: z.literal(true), deferred: z.boolean().optional(), text: z.string() }),
  z.looseObject({ refused: z.string() }),
]).meta({ id: 'ScreenOpenedResult', description: "What the client did with an openScreen request, in its own words." });
const ScreenOpenedRequest = request({ op: z.literal('screenOpened'), id: z.string(), request: z.string(), result: ScreenOpenedResult }).meta({ id: 'ScreenOpenedRequest' });
// The person's own words into a living session; the daemon reads `origin` and refuses a
// voice that is not the person's.
const ResumeRequest = request({ op: z.literal('resume'), id: z.string(), text: z.string(), origin: WriteOrigin }).meta({ id: 'ResumeRequest' });
// Outside data into a living session, framed as a plugin's message and never the person's
// words; also refused when `origin` is a model-run process.
const PostRequest = request({ op: z.literal('post'), id: z.string(), text: z.string(), origin: WriteOrigin }).meta({ id: 'PostRequest' });
// The engine state: a read of what the conversation's plan, history, queue, auto mode and
// shell directory hold, and the verbs that move them. `setAutoMode` takes only the three
// rungs the picker cycles; `holdQueue`/`releaseQueue` hold the person's own queued
// messages to the turn's end and let them go again; `pushPrompt` appends one submitted
// line to the ↑/↓ history the session saves.
const EngineRequest = request({ op: z.literal('engine'), id: z.string() }).meta({ id: 'EngineRequest' });
const ContextRequest = request({ op: z.literal('context'), id: z.string() }).meta({ id: 'ContextRequest', description: '/context: the brain reads how full its next request would be.' });
const SetModelRequest = request({ op: z.literal('setModel'), id: z.string(), model: z.string().nullable() }).meta({ id: 'SetModelRequest', description: "/model: the session's model, or null for the config's own." });
const SetEffortRequest = request({ op: z.literal('setEffort'), id: z.string(), effort: z.string().nullable() }).meta({ id: 'SetEffortRequest', description: "/effort: one of the model's own levels, or null for its default." });
const SetAutoModeRequest = request({ op: z.literal('setAutoMode'), id: z.string(), mode: z.enum(['ask', 'reads', 'all']) }).meta({ id: 'SetAutoModeRequest' });
const HoldQueueRequest = request({ op: z.literal('holdQueue'), id: z.string() }).meta({ id: 'HoldQueueRequest' });
const ReleaseQueueRequest = request({ op: z.literal('releaseQueue'), id: z.string() }).meta({ id: 'ReleaseQueueRequest' });
const PushPromptRequest = request({ op: z.literal('pushPrompt'), id: z.string(), line: z.string() }).meta({ id: 'PushPromptRequest' });
// The queue's exits: ↑ takes the last queued line back for editing (or, with
// `takeBackAllOwn`, EVERY own line at once, authored ones staying) and a failed run hands
// the whole queue back to the field. The answer carries the line(s), redacted at the
// boundary like every line that leaves the daemon.
const TakeBackLastRequest = request({ op: z.literal('takeBackLast'), id: z.string() }).meta({ id: 'TakeBackLastRequest' });
const TakeBackAllOwnRequest = request({ op: z.literal('takeBackAllOwn'), id: z.string() }).meta({ id: 'TakeBackAllOwnRequest' });
const RestoreQueueRequest = request({ op: z.literal('restoreQueue'), id: z.string() }).meta({ id: 'RestoreQueueRequest' });
// The shell: the person's `!command` runs on the brain (its directory, roots and
// process); `!cmd &` is the same verb with `background`, `cmd` the line as typed. `jobs`
// and `killJob` list and end the background shells; `shellEnv` is the one read of the
// world `!!` runs in; `recordInteractive` lands a terminal `!!` recording as data.
const ShellRequest = request({ op: z.literal('shell'), id: z.string(), cmd: z.string(), background: z.boolean().optional() }).meta({ id: 'ShellRequest' });
const JobsRequest = request({ op: z.literal('jobs'), id: z.string() }).meta({ id: 'JobsRequest' });
const JobOutputRequest = request({ op: z.literal('jobOutput'), id: z.string(), name: z.string() }).meta({ id: 'JobOutputRequest' });
const KillJobRequest = request({ op: z.literal('killJob'), id: z.string(), name: z.string() }).meta({ id: 'KillJobRequest' });
const ShellEnvRequest = request({ op: z.literal('shellEnv'), id: z.string() }).meta({ id: 'ShellEnvRequest' });
const InteractiveStartRequest = request({ op: z.literal('interactiveStart'), id: z.string(), line: z.string() }).meta({ id: 'InteractiveStartRequest' });
const RecordInteractiveRequest = request({ op: z.literal('recordInteractive'), id: z.string(), record: InteractiveRecord }).meta({ id: 'RecordInteractiveRequest' });
const InteractiveAbortRequest = request({ op: z.literal('interactiveAbort'), id: z.string(), reason: z.string() }).meta({ id: 'InteractiveAbortRequest' });

// The children a conversation runs and the ones that ended, as the `/subagent` listing and
// the agents panel read them: a node key, a label, a kind and a state.
const ChildRow = z.looseObject({
  node: z.string(),
  label: z.string(),
  kind: z.enum(['task', 'subagent']),
  status: z.enum(['working', 'waiting', 'asks', 'queued', 'delayed', 'idle']),
  answered: z.boolean().optional(),
}).meta({ id: 'ChildRow', description: 'One child a conversation runs, as the listing and the panel read it.' });
const ChildrenData = z.looseObject({
  running: z.array(ChildRow),
  // `ms`/`tokens` are what the child's own end reported; absent is "not reported" — a row
  // never invents a duration or a count of 0.
  ended: z.array(z.looseObject({ node: z.string().optional(), label: z.string(), kind: z.enum(['task', 'subagent']), outcome: z.string(), ms: z.number().optional(), tokens: z.number().optional() })),
  // Optional: a peer that lists no ended shells answers none (or omits the key).
  endedShells: z.array(ShellData).optional(),
}).meta({ id: 'ChildrenData', description: 'The children a conversation runs and the ones that ended, with the ended shells the panel lists.' });

// A background shell's output as its pager draws it: the console data the view already
// knows, and when the job started.
const JobOutputData = z.looseObject({
  data: z.looseObject({
    command: z.string(),
    cwd: z.string(),
    text: z.string(),
  }),
  startedAt: z.number(),
}).meta({ id: 'JobOutputData', description: "A background shell's output, as its pager draws it." });

// The person's memory as `/memory` reads it: each fact with the scope whose file holds it.
const MemoryData = z.looseObject({
  global: z.array(z.looseObject({ scope: z.enum(['global', 'project']), id: z.string(), name: z.string().optional(), description: z.string().optional(), type: z.string().optional(), text: z.string(), hash: z.string().optional(), outside: z.boolean().optional() })),
  project: z.array(z.looseObject({ scope: z.enum(['global', 'project']), id: z.string(), name: z.string().optional(), description: z.string().optional(), type: z.string().optional(), text: z.string(), hash: z.string().optional(), outside: z.boolean().optional() })),
  projectLabel: z.string(),
}).meta({ id: 'MemoryData', description: "The person's memory as /memory reads it." });

// What the named conversation's model may load, as the `loadedList` answer carries it
// under `list`: the skills and agents its own prompt build lists — the finders' reading,
// whole — each row with its standing against the person's trust record. One row per
// place a file is found: `skills`/`agents` are the offered rows, their `shadowed` twins
// the rows a same-named project entry covers, `failed` the files that were never offered
// and the errors that kept them out.
// Where a loaded row's file was found: the project's tree, the person's own directory,
// or a plugin's (`plugin` names which).
const FileSource = z.discriminatedUnion('kind', [
  z.looseObject({ kind: z.literal('project') }),
  z.looseObject({ kind: z.literal('person') }),
  z.looseObject({ kind: z.literal('plugin'), plugin: z.string() }),
]).meta({ id: 'FileSource', description: 'Where a loaded skill or agent file was found: the project, the person, or a plugin.' });

// One file a `loadedList` answer never offered: its id and path, where it was looked for,
// and the errors — each naming the file and the 1-based line it stands on.
const FailedFileRow = z.looseObject({
  id: z.string(),
  path: z.string(),
  source: FileSource,
  errors: z.array(z.looseObject({ path: z.string(), line: z.number(), message: z.string() })),
}).meta({ id: 'FailedFileRow', description: 'One file a loadedList answer never offered, and the errors that kept it out.' });

// One skill row of a `loadedList` answer: what `SKILL.md` holds (`name` and `description`
// from its header, the body as the model reads it, `notes` the header keys that were read
// and ignored) beside the finding (its path and directory), the directory's hash and
// size, and the row's standing — `recorded` (started by the person with this content; a
// plugin's always), `changed` (a record under other content), `unrecorded` (never
// started by the person).
const LoadedSkillRow = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  body: z.string(),
  path: z.string(),
  dir: z.string(),
  source: FileSource,
  notes: z.array(z.string()),
  hash: z.string(),
  files: z.number(),
  bytes: z.number(),
  plugin: z.string().nullable(),
  shadowed: z.boolean(),
  standing: z.enum(['recorded', 'unrecorded', 'changed']),
}).meta({ id: 'LoadedSkillRow', description: "One skill a conversation's model may load, with its standing against the person's trust record." });

// One agent row of a `loadedList` answer: the file's header read (its parameters, tool
// groups, preloaded skills, the run's model and writes, its reaction rules) beside its
// body and its standing. `tools`/`writes` are null when the header omits the key; `model`
// is absent then. A rule's `kind` names what it may answer — never `settings` (the reader
// refuses such a file before it can be a row).
const LoadedAgentRow = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  params: z.array(z.looseObject({ name: z.string(), optional: z.boolean() })),
  tools: z.array(z.string()).nullable(),
  skills: z.array(z.string()),
  auto: z.enum(['ask', 'reads', 'all']),
  model: z.string().optional(),
  writes: z.enum(['allow', 'ask', 'deny']).nullable(),
  onAsk: z.array(z.looseObject({
    match: z.looseObject({
      tool: z.string().optional(),
      kind: z.enum(['y/n', 'question']).optional(),
      pattern: z.string().optional(),
    }),
    do: z.union([z.literal('decline'), z.literal('accept'), z.looseObject({ answer: z.string() })]),
  })),
  body: z.string(),
  path: z.string(),
  source: FileSource,
  hash: z.string(),
  standing: z.enum(['recorded', 'unrecorded', 'changed']),
}).meta({ id: 'LoadedAgentRow', description: "One agent file a conversation's model may start, with its standing against the person's trust record." });

// One agent file a pipeline definition names, resolved where the run would start in: the
// agent file's own fields (`id` is what `@` takes) with no standing of its own.
const FoundAgentRow = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  params: z.array(z.looseObject({ name: z.string(), optional: z.boolean() })),
  tools: z.array(z.string()).nullable(),
  scope: z.string().optional(),
  skills: z.array(z.string()),
  auto: z.enum(['ask', 'reads', 'all']),
  model: z.string().optional(),
  writes: z.enum(['allow', 'ask', 'deny']).nullable(),
  onAsk: z.array(z.looseObject({
    match: z.looseObject({
      tool: z.string().optional(),
      kind: z.enum(['y/n', 'question']).optional(),
      pattern: z.string().optional(),
    }),
    do: z.union([z.literal('decline'), z.literal('accept'), z.looseObject({ answer: z.string() })]),
  })),
  body: z.string(),
  path: z.string(),
  source: FileSource,
  hash: z.string(),
}).meta({ id: 'FoundAgentRow', description: 'One agent file a pipeline definition names, with the fields the agent file holds.' });

const LoadedListData = z.looseObject({
  skills: z.looseObject({
    skills: z.array(LoadedSkillRow),
    shadowed: z.array(LoadedSkillRow),
    failed: z.array(FailedFileRow),
    errors: z.array(z.looseObject({ path: z.string(), line: z.number(), message: z.string() })),
    projectRead: z.boolean(),
    projectDir: z.string().nullable(),
    personDir: z.string(),
  }),
  agents: z.looseObject({
    agents: z.array(LoadedAgentRow),
    shadowed: z.array(LoadedAgentRow),
    failed: z.array(FailedFileRow),
    errors: z.array(z.looseObject({ path: z.string(), line: z.number(), message: z.string() })),
    projectRead: z.boolean(),
    projectDir: z.string().nullable(),
    personDir: z.string(),
  }),
}).meta({ id: 'LoadedListData', description: "What the named conversation's model may load: its skills and agents, each row's standing read at the moment of the ask." });

// Where `/cd` sends the brain's shell: the default, the previous directory, or one the
// client resolved and checked. The answer names the directory the brain holds then.
const CdTarget = z.union([
  z.looseObject({ kind: z.literal('default') }),
  z.looseObject({ kind: z.literal('previous') }),
  z.looseObject({ kind: z.literal('dir'), dir: z.string() }),
]).meta({ id: 'CdTarget', description: 'Where /cd sends the shell.' });

// A child the person starts: the spec `Conversation.startChild` takes, with the person's
// own voice already filled in. A later message and a stop name the node the reply carries.
const StartChildSpec = z.looseObject({
  kind: z.enum(['task', 'subagent']),
  label: z.string(),
  prompt: z.string(),
  journalLine: z.string(),
  summary: z.string().optional(),
  agent: z.looseObject({ id: z.string(), hash: z.string(), source: z.string() }).optional(),
  toolGroups: z.array(z.string()).optional(),
  skills: z.array(z.looseObject({ id: z.string(), source: z.string(), path: z.string(), hash: z.string() })).optional(),
  // The framed skill bodies the start read, for the child's system prompt after the index.
  preloadText: z.string().optional(),
  head: z.string().optional(),
  model: z.string().optional(),
  writes: z.enum(['ask', 'allow', 'deny']).optional(),
  autoMode: z.enum(['ask', 'reads', 'all']).nullable().optional(),
}).meta({ id: 'StartChildSpec', description: 'A child the person starts over the wire.' });

// A saved session opened by its id, the screen's on-screen pointer moved, `/compact` and
// `/btw` run in the brain, the shell's directory moved (`setCwd`), a child the person starts
// and its later messages and stop, and the memory's read and its two writes.
const OpenSessionRequest = request({ op: z.literal('openSession'), id: z.string() }).meta({ id: 'OpenSessionRequest' });
// The on-screen pointer: the client draws this conversation now. `end` says whether it
// also shows its END — absent means yes, `false` is a cover over it (a picker, a pager, a
// panel) or a chat closed: what lands then stays unread until the shows again.
const ShowRequest = request({ op: z.literal('show'), id: z.string(), end: z.boolean().optional() }).meta({ id: 'ShowRequest' });
const CompactRequest = request({ op: z.literal('compact'), id: z.string() }).meta({ id: 'CompactRequest' });
const BtwRequest = request({ op: z.literal('btw'), id: z.string(), text: z.string() }).meta({ id: 'BtwRequest' });
const SetCwdRequest = request({ op: z.literal('setCwd'), id: z.string(), target: CdTarget }).meta({ id: 'SetCwdRequest' });
// A path word's completion: the listing seam the `/cd` and shell-mode completers read a
// directory through. The word is the one being typed (a name's space escaped as the field
// spells it, `~` at its start the home directory), resolved against the conversation's
// CURRENT shell directory — the one `setCwd` moves. `dirsOnly` is `/cd`'s own offer: a
// file is never where it goes. Read-only, and walled like `cd`/`run_command`: a word that
// escapes `shell.roots`, or a link whose real path leaves them, offers nothing out there.
// What this session's shell has been (`recentCwd`) is the CLIENT's own to add — it holds
// the list.
const CompletePathRequest = request({ op: z.literal('completePath'), id: z.string(), word: z.string(), dirsOnly: z.boolean().optional() })
  .meta({ id: 'CompletePathRequest', description: "A path word's completion: the candidates the chat field's own completer offers for the word, against the conversation's shell directory." });
const StartChildRequest = request({ op: z.literal('startChild'), id: z.string(), spec: StartChildSpec }).meta({ id: 'StartChildRequest' });
const ChildrenRequest = request({ op: z.literal('children'), id: z.string() }).meta({ id: 'ChildrenRequest' });
const TellChildRequest = request({ op: z.literal('tellChild'), id: z.string(), node: z.string(), text: z.string() }).meta({ id: 'TellChildRequest' });
const StopChildRequest = request({ op: z.literal('stopChild'), id: z.string(), node: z.string().nullable() }).meta({ id: 'StopChildRequest' });
// The close beside a stop: one child's subtree ENDS. `node` names the child — there is no
// "every child" the way a stop's null is — and a subtree that still works is refused in
// the close's own words. Its verdict is the plain `[ok|refused]` the stop's is.
const CloseChildRequest = request({ op: z.literal('closeChild'), id: z.string(), node: z.string() }).meta({ id: 'CloseChildRequest' });
const MemoryRequest = request({ op: z.literal('memory'), id: z.string() }).meta({ id: 'MemoryRequest' });
const ForgetMemoryRequest = request({ op: z.literal('forgetMemory'), id: z.string(), facts: z.array(z.looseObject({ scope: z.enum(['global', 'project']), id: z.string() })) }).meta({ id: 'ForgetMemoryRequest' });
const AcceptMemoryRequest = request({ op: z.literal('acceptMemory'), id: z.string(), facts: z.array(z.looseObject({ scope: z.enum(['global', 'project']), id: z.string(), hash: z.string() })) }).meta({ id: 'AcceptMemoryRequest' });
const NoteRequest = request({ op: z.literal('note'), id: z.string(), text: z.string() }).meta({ id: 'NoteRequest' });
const PluginNoteRequest = request({ op: z.literal('pluginNote'), id: z.string(), text: z.string() }).meta({ id: 'PluginNoteRequest', description: "A plugin's news into a conversation; a running turn holds it to its end." });
const RetireRequest = request({ op: z.literal('retire'), id: z.string() }).meta({ id: 'RetireRequest', description: 'The screen leaves a conversation; the brain parks it now or once its work is done.' });
const AnswerSeenRequest = request({ op: z.literal('answerSeen'), id: z.string(), node: z.string() }).meta({ id: 'AnswerSeenRequest', description: "A child's later answer was read on screen: its row stops saying answered." });
const SetDraftRequest = request({ op: z.literal('setDraft'), id: z.string(), text: z.string() }).meta({ id: 'SetDraftRequest', description: "The chat's field as the session keeps it." });
const AttachImageRequest = request({ op: z.literal('attachImage'), id: z.string(), path: z.string() }).meta({ id: 'AttachImageRequest', description: 'An image the person attached, by the path they chose; the brain reads the file.' });
// The flip's greeting: asked once when a client attaches, before a screen is built. A
// daemon from before the flip answers an unknown verb by name; a daemon of the flip says
// `flip: 1`. The dialect number stays 1 — this is an additive verb.
const HelloRequest = request({ op: z.literal('hello') }).meta({ id: 'HelloRequest', description: 'Is this daemon the flip\'s brain — one that carries the client\'s verbs?' });
// `serve --reload`: the daemon re-reads its settings and answers what took effect now and
// what waits for a new process. The reload is the person's command; `origin` is optional
// (absent is a wagon-1 client), and a declared model-shell voice is refused.
const ReloadRequest = request({ op: z.literal('reload'), origin: WriteOrigin.optional() }).meta({ id: 'ReloadRequest', description: 'Re-read config*.json; ai.* applies live, structural keys need a restart.' });
// A plugin's call from one half to the other: `plugin` names who is called, `call` the
// verb it offers and `args` its arguments — each plugin spells its own. The answer is
// what the call returned, in the reply's `value`.
const PluginCallRequest = request({ op: z.literal('pluginCall'), plugin: z.string(), call: z.string(), args: z.unknown().optional() }).meta({ id: 'PluginCallRequest', description: "One half of a plugin calls the other: its plugin, its verb and the arguments." });

export const WireRequest = z.discriminatedUnion('op', [
  SnapshotRequest, AttachRequest, SubscribeRequest, EventsRequest,
  SendRequest, StopRequest, AnswerConfirmRequest, AnswerAskRequest,
  SetQuestionRequest, AnswerQuestionRequest, StepParentAskRequest, MarkReadRequest, LoadedListRequest,
  SkillLoadRequest, SkillTrustRequest, AgentTrustRequest,
  PluginListRequest, PluginTrustRequest, PluginRemoveRequest,
  SessionsRequest, MaintainRequest, BusyRequest, ExportSessionRequest, UsageRequest, RenameRequest, MoveToProjectRequest, RemoveRequest, ArchiveRequest, UnarchiveRequest,
  PipelineLaunchRequest, PipelineTriggerRequest, PipelineRunsRequest, PipelineRecoverRequest,
  PipelineListRequest, PipelineDetailRequest, PipelineRunRequest, PipelineCanRunRequest,
  PipelineEnableRequest, PipelineDisableRequest, PipelineNewRequest, PipelineRemoveRequest,
  ScheduleAddRequest, ScheduleRemoveRequest, ScheduleListRequest, SchedulePauseRequest, ScheduleResumeRequest,
  TriggersListRequest, TriggersPauseRequest, TriggersResumeRequest, TriggersRemoveRequest,
  NewSessionRequest, CloseRequest, ForkRequest, PersistRequest,
  AskConfirmRequest, AskUserRequest, EnqueueRequest, SetScreenRequest, ScreenOpenedRequest, ResumeRequest, PostRequest,
  EngineRequest, ContextRequest, SetModelRequest, SetEffortRequest, SetAutoModeRequest, HoldQueueRequest, ReleaseQueueRequest, PushPromptRequest,
  TakeBackLastRequest, TakeBackAllOwnRequest, RestoreQueueRequest,
  ShellRequest, JobsRequest, JobOutputRequest, KillJobRequest, ShellEnvRequest, InteractiveStartRequest, RecordInteractiveRequest, InteractiveAbortRequest,
  OpenSessionRequest, ShowRequest, CompactRequest, BtwRequest, SetCwdRequest, CompletePathRequest, StartChildRequest, ChildrenRequest, TellChildRequest, StopChildRequest, CloseChildRequest,
  MemoryRequest, ForgetMemoryRequest, AcceptMemoryRequest, NoteRequest, PluginNoteRequest, RetireRequest, AnswerSeenRequest, SetDraftRequest, AttachImageRequest,
  HelloRequest, ReloadRequest, PluginCallRequest,
]).meta({ id: 'WireRequest', description: 'One request: a verb and its arguments, matched to its reply by `n`.' });

// ─── the answer ─────────────────────────────────────────────────────────────

const OkReply = z.looseObject({
  n: z.number(),
  ok: z.literal(true),
  id: z.string().optional(),
  accepted: z.boolean().optional(),
  snapshot: BrainSnapshot.optional(),
  conversations: z.array(ConversationInfo).optional(),
  // The transcript an `attach` reclaims — and, on `pipelineList`'s answer, the pipeline
  // definitions the daemon read. The two share the key and never a frame.
  rows: z.array(z.union([AttachedRows, PipelineEntry])).optional(),
  sessions: z.array(SessionRow).optional(),
  // `maintain`'s answer: how many session files and journals the brain's pass removed.
  pruned: z.number().optional(),
  swept: z.number().optional(),
  // A pipeline launch's answer — the session the run lives in — the trigger's landing and
  // chain count, and the runs answer: the ledger's finished rows beside the runs at work.
  sessionId: z.string().optional(),
  deliveredTo: z.enum(['run', 'queued']).optional(),
  deferrals: z.number().optional(),
  runs: z.array(RunRow).optional(),
  live: z.array(PipelineLiveRow).optional(),
  // A pickup sweep's answer: the sessions it resumed. A held-out run is a refusal, never
  // a made-up empty list.
  recovered: z.array(z.string()).optional(),
  // The person's schedule entries, oldest first — `pipelineDetail`'s answer carries the
  // entries that start its pipeline under the same key.
  schedules: z.array(ScheduleRow).optional(),
  // `pipelineList`'s answer: the definitions the daemon read, the person's entries a
  // project file shadows, and the files that could not be read at all.
  shadowed: z.array(z.looseObject({ name: z.string(), origin: PipelineOrigin })).optional(),
  errors: z.array(z.looseObject({ path: z.string(), message: z.string() })).optional(),
  // `pipelineDetail`'s answer: the definition, the agent file it names (absent when it
  // names none or does not resolve) and why the schedule entries could not be read.
  entry: PipelineEntry.optional(),
  agent: FoundAgentRow.optional(),
  scheduleError: z.string().optional(),
  // `pipelineRun`'s answer: what the door did, its refusal and reason included.
  result: PipelineRunResult.optional(),
  // `pipelineCanRun`'s answer: whether the person may run it now, under a key of its own
  // so its `ok` never stands in for the reply's.
  can: CanRun.optional(),
  // `triggersList`'s answer: the person's trigger bindings, one row per rule.
  triggers: z.array(TriggerRow).optional(),
  // `busy`'s answer: one line per thing a kill of the daemon would end, `[]` when nothing
  // is running.
  running: z.array(z.string()).optional(),
  state: AskState.optional(),
  engine: EngineState.optional(),
  context: ContextData.optional(),
  jobs: z.array(ShellData).optional(),
  jobOutput: JobOutputData.optional(),
  shellEnv: ShellWorld.optional(),
  // A queue exit's answer: the line ↑ took back (null — nothing was queued) or the texts a
  // failed run handed to the field.
  text: z.string().nullable().optional(),
  texts: z.array(z.string()).optional(),
  // `takeBackAllOwn`'s answer: the texts it took, null with nothing own queued. Named
  // beside `texts` so the failed-run restore's shape (a list, `[]` when empty) never
  // changes under an older client.
  ownTexts: z.array(z.string()).nullable().optional(),
  // A child the person started: the node its later messages and stop name.
  node: z.string().optional(),
  // Where `/cd` left the shell — and the directory a `completePath` word is resolved in.
  cwd: z.string().optional(),
  // `completePath`'s answer: the candidates as the chat field's completer returns them —
  // a directory keeps its trailing `/`, each value sits under the word's own directory
  // part, in plain code-unit order (what `ls` keeps in the C locale) — and, beside each
  // value, the row NAME that names only the segment being chosen. An empty offer is `[]`
  // and never the keys going missing.
  candidates: z.array(z.string()).optional(),
  names: z.record(z.string(), z.string()).optional(),
  // The children a conversation runs, and the person's memory as `/memory` reads it.
  children: ChildrenData.optional(),
  memory: MemoryData.optional(),
  // `loadedList`'s answer: the skills and agents the named conversation's model may load,
  // as the finders read them at the moment of the ask.
  list: LoadedListData.optional(),
  // The `/skill` family's fates, one per reply: `sent` — the load sent its message into
  // the conversation; `asked` — the y/n went out and the person's answer completes the
  // flow (what it then says lands as rows, and the reply carries no second word); `note` —
  // the deed is done and this is the host's OWN note saying so. A refusal keeps the plain
  // `ok:false` + `error` of every other verb, carrying the host's own words.
  sent: z.boolean().optional(),
  asked: z.boolean().optional(),
  note: z.string().optional(),
  // The `/plugins` family's `pluginList` answer: the listing `plugins ls` draws — its
  // lines as the CLI prints them (the notes in their place) and the plugin rows beside,
  // each row the CLI's own line with the name and version a face acts on. The `/usage`
  // answer carries the same key: the report body as the LINES the chat's `/usage` draws.
  plugins: z.array(PluginListRow).optional(),
  lines: z.array(z.string()).optional(),
  // The token an attachment got.
  image: z.number().optional(),
  // The flip's greeting: 1 from a daemon that carries the client's verbs.
  flip: z.number().optional(),
  // The daemon's effective bindings, on the hello reply beside the flip mark: every
  // action the host and its plugins bind, to the binding ids the person's config resolves
  // it to — the `buildKeys` truth the RUNNING host acts on (`keys` is `appliesOnRestart`,
  // so the settings files may hold a map this daemon will only ever use at its next
  // start). Absent on a daemon from before the field: a client falls back to its own
  // reading of the settings then.
  keys: z.record(z.string(), z.array(z.string())).optional(),
  // `serve --reload`'s answer: the settings that applied live, and the structural ones
  // that wait for a new process.
  applied: z.array(z.string()).optional(),
  needsRestart: z.array(z.string()).optional(),
  // `pluginCall`'s answer: what the call returned — and `/usage`'s body whole beside its
  // `lines`, the same text the chat's note holds.
  value: z.unknown().optional(),
  // `closeChild`'s answer for a failed child: the close's last-words line
  // (`closeWords`) — what the child last said, one line, for the toast. A close of a
  // child that is not failed-marked, or that never said anything, carries none.
  said: z.string().optional(),
  outcome: AnswerOutcome.optional(),
}).meta({ id: 'OkReply' });

const RefusedReply = z.looseObject({
  n: z.number(),
  ok: z.literal(false),
  error: z.string(),
  stale: z.literal(true).optional(),
  // `pluginTrust`'s retarget ask: where the link led when it was trusted and where it
  // leads now — the two places the person is asked about before the face comes back with
  // `yes` (the CLI's `--yes`).
  confirm: z.looseObject({ was: z.string(), now: z.string() }).optional(),
  outcome: AnswerOutcome.optional(),
}).meta({ id: 'RefusedReply', description: 'A refusal, in the failing verb\'s own words; `stale` marks an ask already settled or gone.' });

export const WireReply = z.discriminatedUnion('ok', [OkReply, RefusedReply])
  .meta({ id: 'WireReply', description: 'The answer to one request: what the verb returned, or a readable refusal.' });

// ─── what the read side pushes ──────────────────────────────────────────────

const SnapshotPush = z.looseObject({ push: z.literal('snapshot'), snapshot: BrainSnapshot }).meta({ id: 'SnapshotPush' });
const EventPush = z.looseObject({ push: z.literal('event'), event: BrainEvent }).meta({ id: 'EventPush' });

export const WirePush = z.discriminatedUnion('push', [SnapshotPush, EventPush])
  .meta({ id: 'WirePush', description: 'A frame the daemon pushes without a request.' });

/** Any frame of the wire: a request, a reply, or a push. */
export const WireFrame = z.union([WireRequest, WireReply, WirePush]).meta({ id: 'WireFrame', description: 'Any frame of the flow-assist socket wire.' });

/** The frame schemas, under the names a consumer asks for them. */
export const wireSchemas = { frame: WireFrame, request: WireRequest, reply: WireReply, push: WirePush } as const;

export { Attached, BrainEvent, BrainSnapshot, CanRun, ConversationInfo, EndData, FoundAgentRow, Outcome, PipelineDef, PipelineEntry, PipelineFact, PipelineLaunchSpec, PipelineLiveRow, PipelineOrigin, PipelineRunOpts, PipelineRunResult, PipelineSource, PipelineTriggerSpec, RowData, RunRow, ScheduleRow, ScheduleSpec, SessionRow, TodoItem, TriggerRow };
