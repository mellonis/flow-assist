// The brain as a client sees it: the read side (a snapshot of the conversations and a
// subscription to changes), the live stream (rows, a turn's end and what waits for the
// person, as data), and the write side — the verbs the chat already has on a conversation.
// One interface serves the in-process client (`./local.ts`) and the socket client that
// speaks to a daemon (`./client.ts`): what crosses either door is declared here,
// serializable, and nowhere else.
//
// The types are derived from the display state the chat already reads (`ChatMsg`,
// `TurnEnd`, the registry's list and tree): same fields, same names, so a row or an end
// taken here is the object the chat draws, all of it data. A client that answers a
// reconnect needs the list and the questions; the transcript rides the event stream.
import type { LoadedOutcome } from '../assistant/loaded-list.js';
import type { PluginListRow } from '../loader/plugin-words.js';
import type { SessionRow } from '../assistant/sessions.js';
import type { FoundAgent } from '../assistant/agent-find.js';
import type { FoundPipelines, PipelineEntry } from '../assistant/pipeline-defs.js';

// The session row's shape, as a client draws the brain's list (each field in
// `sessions.ts`): exported here so a screen reads the type from the wire module it
// already speaks, never from the session store's runtime module.
export type { SessionRow } from '../assistant/sessions.js';
// The pipeline family, defined with the finders (`../assistant/pipeline-defs.js` and
// `../assistant/agent-find.js`), re-exported here for the same reason: a client reads the
// definition entry from the wire module it already speaks.
export type { FoundPipelines, PipelineEntry, PipelineOrigin } from '../assistant/pipeline-defs.js';
export type { FoundAgent } from '../assistant/agent-find.js';
// What a conversation's model may load — the skills and agents its prompt build lists,
// each row stamped with its standing — defined with the finders
// (`../assistant/loaded-list.js`), re-exported here for the same reason as the row above.
export type { LoadedAgent, LoadedAgents, LoadedOutcome, LoadedSkill, LoadedSkills, LoadedList } from '../assistant/loaded-list.js';
// The provider's usage is the wire's own type (`packages/wire`), re-exported here so the
// client's modules import their serializable shapes from ONE door and the client's graph
// stays free of the assistant tree.
export type { TokenUsage } from '@flow-assist/wire';

// ─── what the chat draws ────────────────────────────────────────────────────

// One row of the conversation, as the wire carries it: the display list's message with
// its parts (a turn's steps and changes) and its views (a tool's block). It IS `ChatMsg`
// with the two fields the wire's vocabulary adds — `origin` (who wrote the row) and
// `interrupted` (a lost brain's quiet mark) — so a row taken here is the object the chat
// draws, and the index signature that carries row-specific extras rides along unchanged.
export type RowData = import('../assistant/conversation-types.js').ChatMsg & {
  // Who wrote the message, when the wire's vocabulary names it: a pipeline's legs say
  // `pipeline` so a screen never draws the run's instructions as the person's words. A
  // claim, not a proof (a same-user process can write anything); absent is the person's
  // own row (or a row from a client that predates the field).
  origin?: import('../assistant/conversation-types.js').WriteOrigin;
  // The answer a lost brain cut off: the row carries the client's quiet mark, never a
  // claim about how the turn ended (the brain's own record replaces it on reconnect).
  interrupted?: boolean;
};

// How a piece of work ended: the quiet line under an answer, and what the queue boundary
// reads (`Conversation.afterTurn`). `stoppedBy` is the key glyph — 'Esc', '^c'.
export interface EndData {
  kind: 'turn' | 'shell' | 'interactive' | 'command';
  outcome: 'answer' | 'empty' | 'limit' | 'stopped' | 'failed' | 'done';
  stoppedBy?: string;
  error?: string;
  limit?: { rounds: number; lastStep: string; by?: 'tokens'; turnTokens?: number; key?: import('../assistant/rounds.js').RoundLimitKey };
  // The loop guard's cut: the characters of the repeated run it dropped.
  looped?: number;
  // The same tool call was sent round after round and the host ended the turn there:
  // the tool's name and how many identical rounds it took (./tool-repeat.ts).
  repeated?: { name: string; count: number };
  // The stream the guard cut — `'reasoning'` when the thinking ran away or looped; a
  // record with no `channel` reads as `answer`.
  channel?: 'answer' | 'reasoning';
  ms: number;
  tokens?: number;
  cached?: number;
}

// ─── what the read side lists ───────────────────────────────────────────────

// The world a terminal's `!!` runs in, read from the brain: the conversation's shell
// directory and the environment its commands start from. This is the ONE reply that
// carries an environment, and only the `!!` spawn reads it: the person's own program
// keeps the whole environment, while every other reply (the engine state, a job row)
// names the directory alone.
export interface ShellWorld {
  cwd: string;
  env: Record<string, string>;
}

// What the terminal reports when its `!!` program comes back: the cleaned, redacted
// recording, the command as the person typed it (`argv` holds shell lines, the terminal's
// `!!` sends exactly `[line]`; the brain joins entries with one space and never
// re-parses them), and how the run ended. `result` is required: without the exit word and
// the directory the run ended in, the brain would invent an `exit ?` and lose a `cd`.
// The recording is capped where every interactive recording already is
// (`shell.maxChars`) and is the text `recall` stubs later — the verb invents no second
// cap.
export interface InteractiveRecord {
  recording: string;
  argv: string[];
  result: {
    code?: number | null;
    signal?: string;
    error?: string;
    ms?: number;
    pwd?: string;
    cut?: number;
    recorded?: boolean;
  };
}

// How a conversation reads to the picker: `working` — a turn, a command or a child of it
// at work; `waiting` — a y/n or a question for the person; `done` — an answer nobody has
// read; `idle` — neither.
export type ConversationStatus = 'working' | 'waiting' | 'done' | 'idle';

// A descendant an agent tree draws, a background shell included (`shell`).
export type NodeStatus = 'working' | 'waiting' | 'asks' | 'queued' | 'delayed' | 'idle';

// What a background shell adds to its tree node. The same shape is one row of `jobs`, so
// the picker has one definition for the tree and the wire list and they cannot drift.
// `owner` is absent on a tree node, which draws below the conversation that holds it; a
// `jobs` row always carries it — the subagent whose shell it is, or `this chat` for the
// conversation's own — because the picker lists a subtree and must say whose row is whose.
export interface ShellData {
  id: string;
  command: string;
  state: string;
  running: boolean;
  ms: number;
  lines: number;
  owner?: string;
}
// A background shell as the picker lists it — the tree's own shape, not a copy.
export type JobRow = ShellData;

// One live descendant of a conversation: a task, a subagent, or a background shell.
// `latest` is the tool it runs, else the verb of its round while it works, else ''.
export interface TreeNodeData {
  key: string;
  label: string;
  kind: 'task' | 'subagent' | 'shell';
  depth: number;
  status: NodeStatus;
  latest: string;
  startedAt: number | null;
  until: number | null;
  below: number;
  answered?: boolean;
  // The idle child whose last run ended with an answer it delivered: the `/subagent`
  // listing folds it behind the resting line (`list all` draws the row again).
  resting?: boolean;
  // The idle child whose last turn end was failed (conversation.ts's `lastRunFailed`):
  // the listings read `failed` as its state word, the child never rests, and a start
  // with its label refuses (`failedLabelRefusal`).
  failed?: boolean;
  // Whether a request reaching the PERSON is parked in this node or below it: the tree
  // carries the flag even where the watch's `WATCH_CHILDREN_MAX` leaves the node's own
  // draw behind, so the work strip can still say `? waiting for you`.
  asks?: boolean;
  model?: string;
  shell?: ShellData;
}

// A message the person sent while something ran, and whether it names an image the
// conversation holds — a line that waits for the turn's end and keeps the lines behind it
// waiting too (`queueWait`'s rule), carried so a screen draws the boundary without the
// conversation's images map. ⇥'s hold is the QUEUE's flag (`Conversation.held`), carried
// on the snapshot beside `queued` — never a field of a line.
export interface QueuedData {
  text: string;
  image?: boolean;
  // Who wrote the queued line — the model of the conversation that started the child, or
  // a sibling child (whose `{ sibling }` carries its label); absent = the person's own
  // line. A line another agent wrote never draws as the person's typed text.
  by?: 'model' | { sibling: string };
}

// One waiting inbox item, as the chat's strip draws it: the writer's label and the first
// line of its text, single-spaced. It draws dim under the person's queued lines — the
// diamond is the one the item wears as a framed data row when it reaches the model.
export interface InboxDrawn {
  label: string;
  head: string;
}

// What waits for the person in a conversation: its own y/n or question, else the oldest
// one parked below it. `path` is the labels from the first child down to the one that
// asked (empty for its own). `kind` says which it is: a write's y/n (`confirm`), the
// model's `ask_user` (`question`), or a child's question up the tree (`user`).
//
// `owner` names the node whose wait it is — the tree node's key — and so the one the
// answer goes to (`answerConfirm`'s and `stepParentAsk`'s `node` scope). `request` is
// the y/n's own data (kind `confirm`) and `state` the question's wizard (the keys step
// it: `askKey` next, `setQuestion`/`answerQuestion`/`stepParentAsk` back) — both the
// same objects the chat draws and steps over a live conversation.
export interface AskData {
  kind: 'confirm' | 'question' | 'user';
  body: string;
  path: string[];
  owner: string;
  request?: import('../assistant/conversation-types.js').PendingConfirm;
  state?: import('../assistant/ask.js').AskState;
  // The ask's identity, stamped when it parked: a client that lost its turn presents it
  // back, so an answer can only settle the ask it actually saw.
  identity?: import('../assistant/ask.js').AskIdentity;
  // The instant the run's no-answer window takes this ask (`pipelines.askWaitMs`), for
  // an ask a run's driver holds. Absent for an ask with no deadline — an ordinary chat's
  // question has none, and the absence is the honest answer.
  replyBy?: string;
  // The chat above the ask: the owner conversation's drawn rows just before it, at most
  // five, redacted, each cut to 200 code points. Absent when the tail is empty.
  above?: string[];
}

// One live child's screen, as the watch draws it and as `/subagents` reads it: the
// node's key (what `tellChild`/`stopChild` name), the labels from the first child down to
// it, its own rows and the ask that reaches the person from it or below it. It rides the
// same snapshot as everything else the screen draws, so a client with no live object never
// needs a second channel for the watch.
export interface ChildDraw {
  node: string;
  label: string;
  path: string[];
  rows: RowData[];
  // The y/n or question a person may answer in this node or below it; null while the
  // node asks nobody.
  ask: AskData | null;
  // How the child's last run ended, and the close a stopped one carries — the watch draws
  // the same end line a live child hands it.
  end?: EndData;
  closeReason?: 'clear' | 'park' | 'exit' | 'parent';
}

// The watch's draw budget: how many live children one snapshot carries, how many of a
// child's rows, and how many bytes of them — the read side stays bounded however deep the
// tree and however long a child's transcript. A row can carry a whole command's output (a
// view's text), so the row count alone is not a bound on the push: the newest rows of a
// child ride while their text fits `WATCH_ROWS_BYTES`, and one row always does. The whole
// budget is what one push may carry, and a child's stream lands it at most once per
// event-loop turn (`LocalBrainClient` coalesces the push).
export const WATCH_CHILDREN_MAX = 20;
export const WATCH_ROWS_MAX = 400;
export const WATCH_ROWS_BYTES = 64 * 1024;
// How many `[Image #N]` tokens a snapshot names — the numbers in `images` and the
// briefs beside them share this window: the most recent ones. The field's own
// edits touch tokens it just inserted, and an older token stays in the conversation with
// its number out of this list.
export const IMAGE_TOKENS_MAX = 100;

// The drawn state of a conversation beyond its transcript and the list's fields: the
// `ConversationSnapshot` the chat renders (`src/assistant/conversation-types.ts`), the
// messages aside (rows ride the `rows` channel and `attach`), same fields, same names.
export interface SnapData {
  version: number;
  busy: import('../assistant/conversation-types.js').BusyKind | null;
  activity: import('../assistant/conversation-types.js').Activity;
  pendingConfirm: import('../assistant/conversation-types.js').PendingConfirm | null;
  pendingQuestion: import('../assistant/ask.js').AskState | null;
  queued: QueuedData[];
  // ⇥'s hold: ONE flag over the person's own queued lines, whatever their number.
  // Absent is "not held" — and a snapshot from an older brain, which carried no flag.
  held?: boolean;
  // The waiting inbox items the strip draws, one dim `◆` row each. Absent is a snapshot
  // from an older brain; a screen that wants the strip reads `?? []`.
  inboxDrawn?: InboxDrawn[];
  autoMode: import('../assistant/auto.js').AutoMode;
  // Whether a loaded MCP-served skill holds the conversation at ask (`autoHeldNow`):
  // the badge and the change sentence read it. Absent is a snapshot from an older
  // brain, which carried no field — read as not held (`=== true`).
  autoHeld?: boolean;
  continueOffer: boolean;
  emptyAnswer: boolean;
  // The lens the session was started under (`/new @@<scope>`); absent — the chat's own.
  scope?: import('../assistant/scope-resolve.js').ResolvedScope;
  // The engine state a screen draws, pushed with the read side: the plan snapshot, the
  // promise records open beside it, the ↑/↓ history and the shell's working directory.
  // Absent is "the brain has not answered yet" — a screen never invents one from its own
  // config.
  plan?: import('../assistant/plan.js').TodoItem[];
  // The plan's OPEN promises (`Plan.openPromises`): the design sources no item carries,
  // each drawn as one row under the plan. A closed record is the audit trail and is never
  // sent. Absent reads as none.
  promises?: import('../assistant/plan.js').PromiseItem[];
  prompts?: string[];
  shellCwd?: string;
  // Where the shell has been this session, newest first — what `/cd` completes against
  // (`ShellState.recents`; saved with the session as `recentCwd`). Absent in a snapshot
  // an older brain answers with: no recents are offered.
  recentCwd?: string[];
  // The directory the shell captured at creation — the app's own start — beside the one
  // it ended up in (`shellCwd`): the start-up note is about the captured one.
  shellStart?: string;
  // The directory of the session's own journal, as the brain knows it: `/export` reads
  // the file where it lies. Absent is a session that has kept no journal yet — the
  // command says what it exports from instead.
  journalHome?: string;
  // Whether Esc / Ctrl+C have something to stop right now (`Conversation.canStop`): a
  // run whose abort has already fired holds NO keys, however long it goes on — the
  // person can always leave. This is the one stop semantic the key handler and the hint
  // row read; the wire carries it absent for a client from before it, which then treats
  // it as false.
  canStop: boolean;
  // What the frame and the commands read of the session itself: its project, the model
  // its requests carry and the thinking effort they ask for — the EFFECTIVE values a
  // turn will run — the compaction's handoff summary, what the last turn cost, when the
  // running thing began, and the image tokens the conversation holds. `modelSet`/
  // `effortSet` are the person's own choice over the default (absent = the default:
  // `ai.model`, the model's own level): the pickers' mark reads them, body text may
  // show the effective values. The session's own id and title ride the list
  // (`ConversationInfo`) — one source per name. Absent is a brain that has not answered
  // yet, never a value the screen makes up.
  project?: string | null;
  model?: string;
  // The provider this conversation's model vocabulary is scoped to
  // (`Conversation.providerOf()`): the provider its model ref names, the
  // marked-default provider when none is. Role words and bare ids resolve against
  // it. Absent is a brain that has not answered yet, never a value the screen makes up.
  provider?: string;
  modelSet?: string;
  effort?: string;
  effortSet?: string;
  // The command panels the conversation's own vocabulary fills: `/model`'s catalogue
  // rows (reset, the scoped provider first, window details, the running choice marked)
  // and `/effort`'s levels (absent when the model declares no thinking shape — the
  // client answers the host's own sentence). `modelPanelRows` (model-roles.ts) and
  // `effortPanelRows` (thinking.ts) build them — the TUI's panel and the web's picker
  // draw the same rows, one source of truth.
  modelPanel?: import('@flow-assist/wire').PanelRow[];
  effortPanel?: import('@flow-assist/wire').PanelRow[];
  summary?: string;
  usage?: import('@flow-assist/wire').TokenUsage | null;
  segmentStartedAt?: number;
  images?: number[];
  // What each `[Image #N]` stands for: the newest names and sizes, the same order and
  // window as `images`. Absent is a snapshot from an older brain, never one the screen
  // fills in.
  imageBriefs?: import('../assistant/images.js').ImageBrief[];
  // The `/btw` asides that run now, and the dialog an answered one opened: the screen
  // draws both from the push, never from a live conversation.
  btwPending?: number;
  btwDialog?: { btwId: string; question: string; answer: string; duration: number } | null;
  // How the last run ended: what a failed turn's queue restore and a command's own
  // elapsed time read (`turn-end`'s data, carried with the drawn state).
  lastEnd?: EndData | null;
  // The last notice the brain said (a failure's line), with a sequence a client uses to
  // tell a repeat from a new one.
  notice?: { text: string; level: 'error'; seq: number } | null;
  // The live children, capped (`WATCH_CHILDREN_MAX`/`WATCH_ROWS_MAX`): the watch draws a
  // child's own rows and the ask parked in it without holding the child.
  children?: ChildDraw[];
}

// What one conversation draws, under the id its events carry: the transcript as it stands
// (`rows`' content, and what `attach` reclaims) beside the fields of its snapshot, the ask
// it holds and the tree and status the list names. The same object until something drawn
// in it moves, so a view can hold it (`useSyncExternalStore`). An id nothing draws is the
// empty one — a conversation that has not begun has a screen of its own all the same.
export interface ConvDraw extends SnapData {
  id: string;
  // The name and the session id as the list carries them (`ConversationInfo`) — the draw
  // reads info's, one source per name.
  sessionId?: string;
  title?: string;
  messages: readonly RowData[];
  ask: AskData | null;
  tree: TreeNodeData[];
  status: ConversationStatus;
}

// The transcript of a conversation no rows ever came for: one shared frozen list, so an
// empty screen's rows are the same object however often the screen is rebuilt — a view's
// memo sees no array move that replaced nothing. Frozen against a stray push, and typed
// `readonly` so no caller is offered a mutation the freeze would refuse.
const noRows: readonly RowData[] = [];
Object.freeze(noRows);
export const NO_ROWS: readonly RowData[] = noRows;

// The screen of a conversation nothing draws yet — a fresh one before its first row. Two
// clients build the same empty, so a view never probes which kind it holds.
export const emptyDraw = (id: string): ConvDraw => ({
  id,
  version: 0,
  messages: NO_ROWS,
  busy: null,
  canStop: false,
  activity: { label: '', phase: 'thinking', verb: '', toolCount: 0, turnTokens: 0 },
  pendingConfirm: null,
  pendingQuestion: null,
  queued: [],
  autoMode: 'ask',
  continueOffer: false,
  emptyAnswer: false,
  ask: null,
  tree: [],
  status: 'idle',
});

// One conversation as the read side lists it: the person's session, under a stable id.
export interface ConversationInfo {
  // The name this client knows the conversation by: pinned at first sight, so it is the
  // session's id when the client first met it after the session had one, and the
  // conversation's process key otherwise. It never changes under a client.
  id: string;
  // The session's own id, once it has one — the name the session list uses, whatever
  // this client pinned as `id`. A conversation that has not kept anything yet has none.
  sessionId?: string;
  title: string;
  status: ConversationStatus;
  tree: TreeNodeData[];
  queue: QueuedData[];
  ask: AskData | null;
  // The drawn state beyond the list above (`SnapData`): what a client that reads the
  // conversation's screen renders without a live object of its own.
  snap: SnapData;
}

// The read side's answer: every conversation the brain runs, as it stands now. The same
// object until something in it changes, so `useSyncExternalStore` can hold it.
export interface BrainSnapshot {
  conversations: ConversationInfo[];
}

// What the daemon says of itself when a client attaches: when it booted, the plugin names
// its loader kept, and the ones it skipped with the loader's own reasons — each reason
// redacted before it crosses the wire. Built fresh at every `attach`. Absent is a daemon
// that carries none: every surface this report feeds stays silent rather than filling in
// what it does not know.
export interface DaemonReport {
  // ISO, the daemon's boot.
  startedAt: string;
  // Whether the executable the daemon runs was replaced after it booted; absent while it
  // is still the one that started the process.
  binaryChanged?: boolean;
  // Plugin names, the loader's own.
  loaded: string[];
  // The skipped names and why — the loader's words, ordered by name so two reports of one
  // boot read alike.
  skipped: Array<{ name: string; why: string }>;
}

// What a client reclaims when it (re)connects: the running conversations as the brain
// stands now, and the rows each already holds — the transcript a client that was away
// missed. Both are asked of the brain on every call, never read from a snapshot a pushed
// line may have left behind: a client's view after a reconnect depends on neither a line
// it caught nor one it did not.
export interface Attached extends BrainSnapshot {
  rows: Array<{ id: string; rows: RowData[] }>;
  // The daemon's own words of its boot and its loader's work (see `DaemonReport`); absent
  // is a brain that has no daemon to report from.
  daemon?: DaemonReport;
}

// ─── the connection ─────────────────────────────────────────────────────────

// What a client knows of the brain it is attached to: the socket is up, it is gone (the
// ladder is reconnecting), or a daemon of another dialect refused the handshake. The
// whole lost-brain contract is drawn from this state; a client never guesses an `up`.
export type ConnectionState = 'up' | 'down' | `refused(${string})`;

// ─── the live stream ────────────────────────────────────────────────────────

// One item of what the person's screens show now, as `chatContext` hands it to the
// model (`src/assistant/screen-context.ts`): a label and the text under it. The client
// uploads these with `setScreen`; they are capped and cleaned there, before a model can
// read them.
export interface ScreenItem {
  label: string;
  text: string;
}

// What the client did with an `openScreen` request, in its own words: opened (or
// deferred — accepted and opened when the chat is free), or refused for a reason. The
// brain hands `text` to the model verbatim; it never rephrases a client decision. The
// vocabulary has no verdict for "already open": the host's `ALREADY_OPEN` non-state
// (`src/runtime/screens.ts`) cannot cross here, so a client whose screen stands already
// answers in words alone.
export type ScreenOpenedResult = { ok: true; deferred?: boolean; text: string } | { refused: string };

// What a client hears as the brain works, each item data the client draws itself. The
// connection events are the client's own view of the socket (`ConnectionState`), carried
// on the same stream so a view subscribes once.
export type BrainEvent =
  | { type: 'rows'; id: string; rows: RowData[] }
  | { type: 'turn-end'; id: string; end: EndData }
  | { type: 'ask'; id: string; kind: 'confirm' | 'question' | 'user'; body: string; identity?: import('../assistant/ask.js').AskIdentity; replyBy?: string; above?: string[] }
  // A host ask the client parked (`askConfirm`) is settled — by its answer, or by a stop
  // or reset that closed it. `ok`: the person's key, or null — nobody consented (a
  // dismissal or a close never grants consent).
  | { type: 'ask-done'; id: string; askId?: string; ok: boolean | null }   // `askId` names the ask that settled — the same id the answers present
  | { type: 'toast'; text: string }
  // What landed together in a conversation's inbox (a background result, a plugin's
  // post): its count and the key an alert names — the first line of the first item, cut
  // where every alert line is. One event per landing; the items' text is the rows', never
  // this carrier's. `kind` and `outcome` are the notification additions: absent `kind` is
  // a landing (what a wagon-1 client reads), `outcome` says what the declaration was.
  | {
    type: 'inbox';
    id: string;
    count: number;
    key: string;
    // Absent is a landing; a declared outcome or a recovery names itself.
    kind?: 'landing' | 'outcome' | 'recovered';
    // The run's late stamps, additive: `caughtUp` covers slots a slept machine missed,
    // `recovered` a run the sweep picked up after a crash. They lead `key` and ride the
    // picker's cell; a declaration's summary never produces them.
    outcome?: { status: 'done' | 'failed'; summary?: string; caughtUp?: boolean; recovered?: boolean };
  }
  // The screen to open, for the client that draws the screens: `plugin` carries the
  // screen's TARGET key as `<plugin>:<screen>` (the plugin part names who declares it).
  // `request` names this ask so the answer cannot settle another one; the client decides
  // by its own deferral rules and answers `screenOpened`.
  | { type: 'openScreen'; id: string; request: string; plugin: string; params: Record<string, unknown> }
  // A chat turn applied at least one write: the client reloads what it shows
  // (`afterWrite`). One marker per turn, whatever the turn's write count.
  | { type: 'writeApplied'; id: string }
  // A plugin's event for its other half (the halves bus): `plugin` names who fired it —
  // the daemon stamps the sender's own name, whatever a call wrote — `kind` is the
  // plugin's own word for what happened (a watcher says `log`/`journal`, a canvas says
  // `changed`/`presence`), `payload` its own body, and `at` the instant the daemon pushed
  // it. The daemon drops one in silence when no app is listening and never queues it.
  | { type: 'pluginEvent'; plugin: string; kind: string; payload?: unknown; at: number }
  | { type: 'up' }
  | { type: 'down' }
  | { type: 'refused'; dialect: string };

// One `pluginEvent` push as a client's `events` stream carries it: the event a plugin's
// brain half fired at this app (`src/server/brain-plugins.ts` sends it,
// `src/runtime/app.tsx` routes it).
export type PluginEvent = Extract<BrainEvent, { type: 'pluginEvent' }>;

// ─── the door ───────────────────────────────────────────────────────────────

// A skill's framed body, as `/skill` sends it: plain data the model reads as the message.
// `source` is the skill's kind (`project`, `person`, `plugin`), or `mcp:<server>` for a
// skill a plugin serves — the same string the journal's `skill-load` line keeps.
export interface SkillSend {
  id: string;
  source: string;
  path: string;
  hash: string;
  framed: string;
}

// What a y/n or question verb did: `applied` — the ask it named was settled by this call;
// `stale` — first submit wins, and the ask was already answered (or is gone), so nothing
// moved; `refused` — the verb could not run, in its own words. A wire refusal carries the
// same object under `outcome`, so a client reads one shape however the door answered.
// What an answer verb did: applied, stale (another consumer's answer got there first),
// refused in the daemon's words, or `lost` — a frame that died with the connection. `lost`
// claims nothing: the brain may have applied the answer with only its reply dead, so it is
// never on the wire (a reply that arrives carries `applied`, `stale` or `refused`) and
// never reads as a refusal.
export type AnswerOutcome = { ok: 'applied' } | { ok: 'stale' } | { ok: 'refused'; error: string } | { ok: 'lost' };

// What a read mark did: the session's `done` moved to `idle` (or was never `done`), or the
// verb could not run, in its own words.
export type MarkReadOutcome = { ok: true } | { ok: 'refused'; error: string };

// Who wrote a message into a living session: the person's own voice, a plugin's (data,
// framed as such), or a process a model's command started — which never writes the
// person's words and is refused by both write verbs.
export type { WriteOrigin } from '../assistant/conversation-types.js';

// What a verb that writes into a living session did: taken up under the voice its verb
// carries, or refused in the failing verb's own words.
// A write verb's outcome. A close that ended a failed child carries `said` — the one
// line naming what the child last said (`Conversation.closeWords`) — for the toast
// that names the end; every other verb answers the bare `ok`.
export type WriteOutcome = { ok: true; said?: string } | { refused: string };

// What a fork made: the branch, under the id this client knows it by, or a refusal in the
// verb's own words. The branch is a session of its own from the first row — it begins with
// no outcome, whatever the conversation it copies declared, because a branch's work has not
// declared anything.
export type ForkOutcome = { ok: true; id: string } | { refused: string };

// What opening a saved session or moving the brain's on-screen pointer did: the verb ran,
// or it could not, in its own words. Neither creates a conversation the reply names — a
// session is opened under its own id, and the screen draws it by that id.
export type OpenOutcome = {
  ok: true;
  // A session the brain still holds live, taken back rather than read from its file:
  // the screen restores what it remembered of it while it was away, and the draft is
  // the brain's own (a failed turn's queue comes back ahead of it while it is away).
  takenBack?: boolean;
  draft?: string;
} | { refused: string };

// What `serve --reload` did to the running brain: the settings applied live (under `ai`,
// which the brain reads per request) and the changed structural keys that wait for a new
// process. A daemon that cannot reload says so in its own words.
export type ReloadOutcome = { ok: true; applied: string[]; needsRestart: string[] } | { refused: string };

// What a kill of the daemon would end, as the `busy` read answers: the words the daemon's
// `workInFlight` made over its own live work — one line per thing a kill ends. `[]` is an
// idle daemon. A daemon from before the verb cannot answer the read (it is refused by
// name, as any op it does not carry), and the asker keeps its silence over such a one.
export interface BusyWorkAnswer {
  running: string[];
}

// What a session-housekeeping pass removed, in the brain's own process: old session
// files pruned (`sessions.keep`) and journals past `sessions.journalDays`. The client
// asks for it on the occasion a launch used to prune; the deleting is the brain's.
export type MaintenanceOutcome = { ok: true; pruned: number; swept: number } | { refused: string };

// What the `/export` verb did — the person's command, whole, on the daemon: the session's
// journal read where it lies and the document written where the person typed (0600, `wx`,
// never over a file that is already there). The reply carries the host's own note
// (`Exported this session to …`, the chat's sentence with the path filled) or the host's
// own refusal — the existing file's, or the failing thing's own words. No face is ever
// handed a sentence the chat's own `/export` would not say
// (`src/assistant/export-command.ts`'s home).
export type ExportSessionOutcome =
  | { ok: true; note: string }
  | { ok: 'refused'; error: string };

// Where `/cd` sends the shell: the default directory (`/clear` and `/new` reset to it),
// where it was before the last move, or a directory the client resolved and checked
// against the roots as the brain will hold it.
export type CdTarget = { kind: 'default' } | { kind: 'previous' } | { kind: 'dir'; dir: string };

// What a move of the shell's directory did: where it is now (the brain's answer, so the
// screen never guesses), or a refusal in the verb's own words.
export type CdOutcome = { ok: true; cwd: string } | { refused: string };

// What a path word offers: the chat field's completer's own candidates (a directory keeps
// its trailing `/`, each value sits under the word's directory part, plain code-unit
// order), the row name beside each value, and the directory the words are relative to —
// the conversation's shell directory at the answer. An offer of nothing is `candidates: []`
// and never the keys going missing; `ok: 'refused'` is the verb itself refusing a word at
// the door (a value that reads as a flag, two words) or a conversation this brain has
// none of, in its own words.
export type PathCompleteOutcome =
  | { ok: true; candidates: string[]; names: Record<string, string>; cwd: string }
  | { ok: 'refused'; error: string };

// What a `/skill` verb did: the load sent its message into the conversation (`sent`), the
// y/n went out and its answer completes the flow (`asked` — what the flow then says lands
// as rows, the same host words it says in the chat), the deed stands and the reply carries
// the host's own note for it (`note`), or the verb refused — at its door, on a name that
// resolves to nothing, or where the trust record cannot be written — in the host's own
// words (`ok: 'refused'`). The words a note or an error carries are the chat's own
// (`src/assistant/skill-command.ts`'s home): no face is ever handed a sentence the chat
// would not say.
export type SkillLoadOutcome =
  | { ok: true; sent: true }
  | { ok: true; asked: true }
  | { ok: true; note: string }
  | { ok: 'refused'; error: string };

// What the agent kind's trust-record write did: the record stands (a plugin's file follows
// its plugin and needs none), or the verb refused in the host's own words.
export type AgentTrustOutcome = { ok: true } | { ok: 'refused'; error: string };

// What the `/plugins` family's verbs did over the plugin registry — the person's own CLI
// (`plugins ls|trust|remove`), one logic on the daemon. `pluginList` answers the listing
// the CLI draws: its lines as the CLI prints them (its notes included) and the plugin
// rows beside (one row is the CLI's own line with the name and version a face acts on).
// `pluginTrust` writes the person's record and answers the CLI's own success line, or
// refuses in the CLI's words — a link that leads elsewhere than when it was trusted
// carries `confirm`, both places for the question the person answers (`yes` is then the
// CLI's `--yes`). `pluginRemove` is the CLI's removal, its success line likewise. Every
// word is the host's own (`src/loader/plugin-words.ts`, `src/loader/trust.ts`): no face
// is ever handed a sentence the CLI would not say.
export type { PluginListRow } from '../loader/plugin-words.js';
export type PluginListOutcome =
  | { ok: true; lines: string[]; plugins: PluginListRow[] }
  | { ok: 'refused'; error: string };
export type PluginTrustOutcome =
  | { ok: true; note: string }
  | { ok: 'refused'; error: string; confirm?: { was: string; now: string } };
export type PluginRemoveOutcome =
  | { ok: true; note: string }
  | { ok: 'refused'; error: string };

// One child a conversation runs, as the `/subagent` listing and the agents panel read it:
// the node's key (what `stopChild`/`tellChild` name), its label, its kind and its state.
// `answered` is an idle subagent's later answer the person has not read.
export interface ChildRow {
  node: string;
  label: string;
  kind: 'task' | 'subagent';
  status: NodeStatus;
  answered?: boolean;
}

// The children of a conversation: the running ones, then the ones that ended — the same
// two lists `Conversation.runningChildren`/`endedChildren` keep, as plain data. An ended
// child's `ms`/`tokens` are what its own end reported; absent is "not reported", and a row
// never invents a duration or a count.
export interface ChildrenData {
  running: ChildRow[];
  ended: Array<{ node?: string; label: string; kind: 'task' | 'subagent'; outcome: string; ms?: number; tokens?: number }>;
  // The background shells that ended and whose rows are no longer in the tree (opened,
  // or ended by the person): the agents panel lists them beside the ended children.
  // Absent is a peer that lists none — never a missing list to dereference.
  endedShells?: ShellData[];
}

// A background shell's output, read on demand: the same console data its pager draws,
// with when it started. The text is the job's bounded ring (`shell.jobChars`), never a
// second cap.
export interface JobOutput {
  data: import('../assistant/console-view.js').ConsoleData;
  startedAt: number;
}

// A child the person starts (`/subagent`): the spec `Conversation.startChild` takes, with
// the person's own voice and policy already filled in. It stays after its first answer, so
// a later message reaches it through `tellChild`.
export interface StartChildSpec {
  kind: 'task' | 'subagent';
  label: string;
  prompt: string;
  // The line the person typed (`/subagent …`), journaled as their own work before the
  // child's first line.
  journalLine: string;
  summary?: string;
  agent?: { id: string; hash: string; source: string };
  toolGroups?: string[];
  // Each skill the start preloads — `PreloadedSkill` without its body; `scope` names the
  // scope that named it, when one did.
  skills?: Array<{ id: string; source: string; path: string; hash: string; scope?: string }>;
  // The framed skill bodies the start read, for the child's system prompt after the index.
  preloadText?: string;
  // Accepted from an older client and ignored: the task is the child's first message.
  head?: string;
  model?: string;
  writes?: 'ask' | 'allow' | 'deny';
  // The auto mode set over the inherited one before the first turn (`--auto`, an agent
  // file's cap); null keeps the parent's.
  autoMode?: import('../assistant/auto.js').AutoMode | null;
  // The resolved scope the child runs under, picked by the chat that starts it from the
  // agent file's `scope:`.
  scope?: import('../assistant/scope-resolve.js').ResolvedScope;
}

// What starting a child did: the node its later messages and its stop name, or a refusal
// in the verb's own words (a child slot, a session that cannot start one).
export type StartChildOutcome = { ok: true; node: string } | { refused: string };

// One remembered fact as `/memory` lists it, with the scope whose file holds it and
// whether the host wrote it (an `outside` fact is shown and never sent to the model).
export interface MemoryRow {
  scope: 'global' | 'project';
  id: string;
  name: string;
  description: string;
  type: string;
  text: string;
  hash?: string;
  outside?: boolean;
}

// What `/memory` reads: both lists and the project's label as the person reads it.
export interface MemoryData {
  global: MemoryRow[];
  project: MemoryRow[];
  projectLabel: string;
}

// What attaching an image did: the token number the field inserts (`[Image #n]`), or a
// refusal in the brain's own words (a missing file, a file that is not an image, one over
// the limit). The client sends the PATH the person chose; the brain reads the file.
export type AttachImageOutcome = { ok: true; n: number } | { refused: string };

// What a new session carries over from the chat it replaces: the ↑/↓ history, the turn
// counter, the last verb the status line showed, and the list as the chat last drew it
// (until the chat draws the fresh one). It is the same carry `registry.create` takes; the
// brain sets it on the new conversation, so a screen that holds no live object loses none
// of it.
export interface NewSessionCarry {
  prompts?: string[];
  turn?: number;
  verb?: string;
  drawnRows?: import('../assistant/conversation-types.js').ChatMsg[] | null;
  // The conversation this one replaces: its held plugin news (a turn's own, kept for its
  // end) lands in the fresh one, as the person's new screen.
  carryFrom?: string;
  // The resolved scope the session runs under (`/new @@<scope>`): the lens its own turns
  // see through, frozen at the start and saved with the session. Absent — the chat's own
  // shape.
  scope?: import('../assistant/scope-resolve.js').ResolvedScope;
}

// What a queue exit did: the line ↑ handed back (`null` — nothing was queued, the queue's
// own state, never a failure), or the texts a failed run restored to the field, or a
// refusal in the verb's own words. `takeBackAllOwn` answers `texts: null | string[]` —
// null with nothing own queued, the texts in queue order otherwise.
export type TakeBackOutcome = { ok: true; text: string | null } | { refused: string };
export type TakeBackAllOwnOutcome = { ok: true; texts: string[] | null } | { refused: string };
export type RestoreQueueOutcome = { ok: true; texts: string[] } | { refused: string };

// The engine state of one conversation, as its brain holds it: the plan snapshot the chat
// draws, the prompt history ↑/↓ walks, the queued texts, the auto mode and the shell's
// working directory. The display reads the mode from the snapshot's `autoMode`; this is
// the same value in a fresh read outside a push. The environment is never here under any
// spelling: it may carry a secret, and the terminal's `!!` is the only thing that reads
// it, through the shell task's own verb.
export interface EngineState {
  plan: import('../assistant/plan.js').TodoItem[];
  prompts: string[];
  queue: string[];
  autoMode: import('../assistant/auto.js').AutoMode;
  // The hold a loaded MCP-served skill puts on `all` — the same value the snapshot's
  // `autoHeld` carries, in a fresh read outside a push. Absent from an older brain.
  autoHeld?: boolean;
  shellCwd: string;
  recentCwd: string[];
}

// How full the model's context is, as `/context` draws it: the reading (used, window,
// ratio, the parts it was made of), and how many of the history's bulky items go as stubs
// now and how many `recall` brought back in this turn. A read asked on demand — the panel
// and the badge ask for it when what they draw moved, never once per snapshot.
export interface ContextData {
  reading: import('../assistant/context-meter.js').ContextReading;
  stubbed: number;
  recalled: number;
}

// ─── a pipeline ─────────────────────────────────────────────────────────────

// Where a run came from: the person, a schedule slot, a plugin that saw an event, or a
// plugin's own call. The source's own id is the ledger's lane (`sourceKeyOf`) — a plugin's
// call is a lane of its own beside the event lanes — and the launch's dedupeKey is what
// stops the same work twice.
export type PipelineSource =
  | { kind: 'person' }
  | { kind: 'schedule'; id: string }
  | { kind: 'event'; plugin: string; key: string }
  | { kind: 'plugin'; plugin: string };

// One fact a source supplies for its launch: a label and its text, capped and cleaned
// exactly as a screen's item is, and framed for the model as DATA — never instructions and
// never a person's words.
export interface PipelineFact {
  label: string;
  text: string;
}

// One schedule entry as the person's file holds it: the pipeline it names, exactly one of
// the three kinds, and the optional fields around them — the zone a cron line or a bare
// wall time reads on, the pipeline's arguments, the one catch-up run a missed window gets,
// a rehearsal, whether the entry is on for everyone sharing the file, and the project the
// run starts in (absent — no project). The person's `add` is the trust act.
export interface ScheduleSpec {
  id?: string;
  pipeline: string;
  cron?: string;
  at?: string;
  every?: string;
  timezone?: string;
  // The pipeline's arguments by name, filled into every run this entry starts; a value is
  // literal text.
  args?: Record<string, string>;
  catchUp?: 'once';
  dryRun?: true;
  enabled?: boolean;
  project?: string;
}

// One schedule entry as a screen lists it: the spec with its id, the instant the daemon's
// state next plans it for (null — a spent one-shot, or nothing planned yet), whether a
// one-shot is spent (`spent: true`, so a `nextAt: null` reads as done rather than as not
// planned yet), the reason a broken entry cannot fire, and which lever turned it off.
export type ScheduleEntryRow = ScheduleSpec & {
  id: string;
  nextAt?: string | null;
  spent?: boolean;
  broken?: string;
  off?: 'file' | 'you';
  // Where the entry was read from: the daemon sends the file it read beside the row, and
  // a caller that builds a row without one carries none.
  origin?: { kind: string; path: string; plugin?: string };
};

// A trigger binding as the person's config holds it: the rule a plugin's event names, the
// pipelines the event starts, whether the person paused the binding, and the project the
// runs start in (absent — no project).
export interface TriggerRow {
  rule: string;
  pipelines: string[];
  paused: boolean;
  project?: string;
}

// What every launch door lands: the agent file to run as the instructions, the project
// whose session and shell it starts in, the key that names the work, and the source with
// its seed and facts. `caughtUp` marks a run that covers slots a slept machine missed.
// `pipeline` is the pipeline the door ran, when it names one — the name the run's claim
// and its ledger row carry. `dryRun` marks a rehearsal: the launch message frames the
// rehearsal fact and tells the model to change nothing, and the row carries `dryRun: true`.
export interface PipelineLaunchSpec {
  agentFile: string;
  // The project the run starts in. Absent — the run has no project: its shell sits in the
  // shell's default directory, no project's files are read, and its session carries none.
  project?: string;
  dedupeKey: string;
  source: PipelineSource;
  // The agent file's parameters by name. A door fills what it knows — a schedule names
  // none, a plugin supplies its own — and the file's optional ones may stay away; a
  // required one with no value, or a name the file never declared, refuses the launch.
  params?: Record<string, string>;
  draft?: string;
  facts?: PipelineFact[];
  caughtUp?: boolean;
  pipeline?: string;
  // A rehearsal: the message carries the rehearsal fact and the instruction line that
  // tells the model to make no writes, and the ledger row is marked `dryRun: true`.
  dryRun?: boolean;
}

// What a launch did: the session the run lives in, or a refusal in the launch's own words.
// The refusal's family: an unknown or untrusted agent file, a dedupe key already seen, a
// full concurrency lane, a named project the shell may not start in, an agent file that
// needs parameters a launch fills none of, a dedupe registry that cannot be read, and a
// daemon already stopping.
export type PipelineLaunchOutcome = { ok: true; sessionId: string } | { refused: string };

// The reasons the door answers a refusal with, as runtime lists: the unions below are
// derived from them, and a client checking a reply off the wire reads the same lists, so
// a reason added here reaches every reader at once. `canRun` answers the narrower set —
// `not-found`: no definition of that name, or one too broken to use; `not-allowed`: a
// plugin the definition's `allow` does not name; `disabled`: the definition's own
// `disabled: true` or the person's `pipelines.disabled` list; `agent-not-found`: the
// definition's agent file is absent, unreadable, broken or untrusted; `cap-reached`: every
// concurrency lane is busy (`pipelines.maxConcurrent`). A run adds `invalid-args` when the
// caller's values do not bind to the definition's arguments.
export const CAN_RUN_REASONS = ['not-found', 'not-allowed', 'disabled', 'agent-not-found', 'cap-reached'] as const;
export const PIPELINE_RUN_REASONS = [...CAN_RUN_REASONS, 'invalid-args'] as const;
export type CanRunReason = typeof CAN_RUN_REASONS[number];
export type PipelineRunReason = typeof PIPELINE_RUN_REASONS[number];

// What the door answers before a launch: whether a pipeline may run for this caller at all.
export type CanRun =
  | { ok: true }
  | { ok: false; reason: CanRunReason; message: string };

// What a run through the door did: the session it started, or why it did not start.
export type PipelineRunResult =
  | { ok: true; sessionId: string }
  | { ok: false; reason: PipelineRunReason; message: string };

// A trigger for a chain that is already live: the same key and source the launch claimed,
// with the facts the source supplies now. It delivers to the run; it never starts one.
export interface PipelineTriggerSpec {
  dedupeKey: string;
  source: PipelineSource;
  facts?: PipelineFact[];
}

// What a trigger did: where the message landed (`run` — a turn was running, and the
// trigger reaches the model at that turn's next request, which may never come if that was
// its last; `queued` — the run was at rest or starting, and the trigger is its next turn's
// message), the chain's deferral count at the reply, or a refusal in the trigger's words
// (no live run for the key, a run that has declared its outcome, a registry that cannot be
// read).
export type PipelineTriggerOutcome = { ok: true; deliveredTo: 'run' | 'queued'; deferrals: number } | { refused: string };

// One run, as the ledger keeps it: the source's lane, the key the launch claimed, when it
// began and ended, how it went (`outcome` — the session declared; `stopped` — the run came
// to rest without a declaration; `cancelled` — the work was given up), what was declared,
// and the deferral chain the run's triggers left. A row with NO verdict is a run still
// open — a process that died or was shut down mid-work leaves one for recovery to find.
// `recovered` and `caughtUp` are stamps of the runs that were resumed or started late.
// `driver` says who held the wheel at the end: the daemon (`auto`) or a person who took
// over (`person`); `handedBack` marks a run a person left and the daemon resumed.
// `endedAt` is the ledger's APPEND MOMENT — when the row joined the kept window — never
// the run's real end: recovery attests the window by it, so a writer stamps the append,
// not the work.
//
// The run's own names: `pipeline` is the pipeline the door ran (absent when it named
// none), `sessionId` the session the run lived in, `dryRun` marks a rehearsal, and
// `params` are the parameter values the launch supplied, so a ledger row re-runs as it
// ran. Every one of them is optional; a reader that does not know a key leaves it be.
export interface RunRow {
  sourceKey: string;
  dedupeKey: string;
  startedAt: string;
  endedAt?: string;
  verdict?: 'outcome' | 'stopped' | 'cancelled';
  outcomeStatus?: 'done' | 'failed';
  summary?: string;
  deferrals: { at: string; reason: string }[];
  recovered?: boolean;
  caughtUp?: boolean;
  driver?: 'auto' | 'person';
  handedBack?: boolean;
  pipeline?: string;
  sessionId?: string;
  dryRun?: true;
  params?: Record<string, string>;
}

// A run the daemon drives now — one whose ledger row has not landed yet, because the
// ledger writes a row at a run's end. The identity is the claim's: the source's lane, the
// key the launch claimed, the session it lives in and the instant it began. `title` and
// `agent` are the run's own words, taken out at the daemon's redaction door; `driver`
// says who holds the wheel now, and `deferrals` is the chain's count so far. `caughtUp`
// and `recovered` are the same late stamps the ledger row repeats at the run's end,
// read off the live conversation so a working run's row can say them too.
export interface PipelineLiveRow {
  sessionId: string;
  title?: string;
  sourceKey: string;
  dedupeKey: string;
  agent?: string;
  driver?: 'auto' | 'person';
  startedAt: string;
  deferrals?: number;
  caughtUp?: boolean;
  recovered?: boolean;
}

// What the runs read answers: the ledger's finished rows and, when the daemon drives
// any, the runs at work now. `live` is absent when there are none — never an empty guess.
export interface PipelineRunsReply {
  ok: true;
  rows: RunRow[];
  live?: PipelineLiveRow[];
}

// What the person's explicit run asks beside the pipeline's name and its arguments: a
// rehearsal that writes nothing, a dedupe key the caller fixes (a person's run otherwise
// takes a fresh one per call), and the project the run starts in — absent, the run has no
// project.
export interface PipelineRunOptions {
  dryRun?: boolean;
  dedupeKey?: string;
  project?: string;
}

// What `pipelineList` answers: every definition the daemon reads for the project it was
// given (or, with none, the person's and the plugins' own) — a broken definition listed
// with its reason, never dropped — beside the person's entries a project file shadows and
// the files that could not be read at all.
export interface PipelineListReply {
  ok: true;
  rows: PipelineEntry[];
  shadowed: FoundPipelines['shadowed'];
  errors: FoundPipelines['errors'];
}

// One pipeline as `/pipeline show` and the desk's detail panel draw it, from one read: the
// definition entry, the agent file the definition names (resolved in the project the run
// would start in; absent when it names none or does not resolve), the schedule entries
// naming it, and the ledger rows that carry its name across the lanes. A name no
// definition carries is refused in the daemon's own words. An unreadable schedule file is
// never an empty list: `schedules` is empty there and `scheduleError` says why, so the
// entry, the agent and the runs still show.
export type PipelineDetailReply =
  | { ok: true; entry: PipelineEntry; agent?: FoundAgent; schedules: ScheduleEntryRow[]; scheduleError?: string; runs: RunRow[] }
  | { refused: string };

// What the pickup sweep did: the sessions it resumed, or the runs it held out in its own
// words (a changed agent file, a claim with no hash). A held-out run is never auto-run.
// `agents` names the agent file each resumed session works under, by session id: the
// sweep resolved it while it resumed the run, so the door's recovery line takes the name
// from here and never re-reads the registry.
export type PipelineRecoverOutcome = { ok: true; recovered: string[]; agents?: Record<string, string> } | { refused: string };

// What `pluginCall` answers its caller: what the plugin's `call` hook returned (`value`),
// or the daemon's own words for a call that did not run — the plugin not loaded here, no
// such call on it, or one that threw. A client reads it wherever the door answered, the
// in-process one included, so it lives with the other outcomes rather than on the wire.
export type PluginCallOutcome = { ok: true; value: unknown } | { ok: false; error: string };

export interface BrainClient {
  // What this client knows of its brain right now. The in-process client is always `up`;
  // a socket client starts `down` and says `up` only when the daemon answers its
  // handshake. A view reads it synchronously to refuse work the brain cannot take, and
  // hears it move on `events`.
  readonly connection: ConnectionState;
  // The read side: the conversation list, and a subscription to its changes. The snapshot
  // is the same object until something drawn in it moves.
  snapshot(): BrainSnapshot;
  subscribe(fn: () => void): () => void;
  // What one conversation draws right now — the transcript, the snapshot's fields, the
  // ask, the tree and the status of its list entry. The same object until something drawn
  // in it moves; a subscription is told when any of it does. An id nothing draws is the
  // empty screen of a conversation that has not begun.
  draw(id: string): ConvDraw;
  // What a client that (re)connects asks for: the running conversations and the rows
  // each holds, re-asked of the brain. A client reclaims a session by its id and shows
  // what it missed as of now; what follows arrives on the event stream.
  attach(): Promise<Attached>;
  // The daemon's own load report — when it booted and what its loader kept and skipped —
  // as the last `attach` answer said it: every answer decides for the daemon that sent
  // it, so an answer carrying none clears this to `undefined`. `undefined` therefore
  // reads as "the daemon I am talking to reports nothing", and every surface it feeds
  // stays silent: words of a gone daemon are never spoken over the one on the wire.
  daemonReport(): DaemonReport | undefined;
  // The live stream: rows as they are drawn, a turn's end, what waits for the person, a
  // toast the host raised. A subscription hears the rows a conversation holds when it
  // arrives, then each change.
  events(fn: (ev: BrainEvent) => void): () => void;
  // One half of a plugin calling the other: the plugin's name, its call word and the
  // arguments, routed into that plugin's own `call` hook (`Plugin.call` in the loader's
  // shape) in its daemon instance. The outcome is what the hook returned, or the daemon's
  // honest words for a call that did not run. Optional — a brain with no halves bus
  // (`LocalBrainClient`, a rig's in-process door) carries no member, and a plugin checks
  // it is there before it calls, as it checks `pipelines`.
  pluginCall?(plugin: string, call: string, args?: unknown): Promise<PluginCallOutcome>;
  // The write side: the verbs of a conversation. `send` answers when the turn is
  // ACCEPTED, never when it ends — `true` when the message was taken up, `false` with
  // nothing to send or something already running. The turn's end arrives as an event.
  send(id: string, text: string, opts?: { steered?: boolean; fromInbox?: boolean; skill?: SkillSend }): Promise<boolean>;
  stop(id: string, key: string): void;
  // The y/n the person settled. `by: 'dismiss'` settles the ask as a dismissal and NEVER
  // grants consent — whatever `ok` says, the call behind it does not run (the skill y/n's
  // Esc gives the person's line back). `node` scopes the answer the way the chat's watch
  // does: the oldest y/n parked in that tree node or below it (the whole tree without
  // `node`). The outcome says what happened to the ask: first submit wins, and an
  // `askId` that is not the waiting ask answers `stale`.
  answerConfirm(id: string, ok: boolean, opts?: { by?: 'person' | 'dismiss'; node?: string; askId?: string }): Promise<AnswerOutcome>;
  // The person's words instead of a step through the keys: the conversation's own
  // question (the model's `ask_user`), else the question a child parked below it, else —
  // when the conversation itself is the one asking — its own parent ask. An `askId`
  // names the ask an answer belongs to; another (or a gone) ask answers `stale`.
  answerAsk(id: string, text: string, opts?: { askId?: string }): Promise<AnswerOutcome>;
  // The question wizard, stepped key by key (`src/assistant/ask.ts`): `setQuestion`
  // moves the state as it stands on screen, `answerQuestion` submits it. The FIRST
  // submit settles the question and records one row for it; a second is stale, and an
  // `askId` that is not the waiting question is stale too.
  setQuestion(id: string, state: import('../assistant/ask.js').AskState, opts?: { askId?: string }): Promise<AnswerOutcome>;
  answerQuestion(id: string, state: import('../assistant/ask.js').AskState, opts?: { askId?: string }): Promise<AnswerOutcome>;
  // A question a child parked for the person (`ask_parent`): the same step/submit pair,
  // scoped by `node` as `answerConfirm` is; a submitted state settles the child's wait.
  stepParentAsk(id: string, state: import('../assistant/ask.js').AskState, opts?: { node?: string; askId?: string }): Promise<AnswerOutcome>;
  // A client read a session's end: the picker's `done` (an answer nobody has shown since
  // it came) moves to `idle`. The answer, its time and the transcript are untouched — the
  // read mark is only `seenAt` moving past `answeredAt`.
  markRead(id: string): Promise<MarkReadOutcome>;
  // What the named conversation's model may load: the skills and agents its prompt build
  // lists, discovered at that conversation's own shell root — so a client's menus promise
  // the world the model is actually given. Each row carries its standing against the
  // person's trust record. A conversation the daemon does not run is refused in the
  // verb's own words.
  loadedList(id: string): Promise<LoadedOutcome>;
  // `/skill <name> [text]`: the person's load, AS THE CHAT RUNS IT — whole, on the daemon.
  // The name is resolved at THIS conversation's shell root; a project skill whose content
  // the record does not cover asks first (the y/n is the chat's own, `askConfirm` with
  // `name: 'skill'`), and a reply of `asked` says it went out — the person's answer
  // completes the flow. A yes re-reads the directory and refuses when its bytes moved
  // under the question; the directory is recorded, the body goes to the conversation
  // framed (`frameSkill`) beside the person's text (the host's own default when there is
  // none). Refusals are the host's own words; the flow's notes land as rows where the chat
  // says them.
  skillLoad(id: string, name: string, text?: string): Promise<SkillLoadOutcome>;
  // `/skill trust <name>`: the same flow with the trust record as its whole act — the
  // content is recorded and nothing is sent to the model. A reply of `note` carries the
  // host's own words for the record that stands.
  skillTrust(id: string, name: string): Promise<SkillLoadOutcome>;
  // The trust record for an agent file (`agent-trust.ts`'s `recordAgentStart`): the write
  // `/subagent @agent`'s person start records through, kept on the daemon so no face holds
  // the record. No ask and no start is here — the start flow opens its own y/n
  // (`askConfirm`, `name: 'agent'`) and this records the content the person stood by, and
  // under `FLOW_ASSIST_MODEL_SHELL=1` it writes nothing (the record's own law). A plugin's
  // file follows its plugin and has no record.
  //
  // The record BINDS to the bytes: `hash` is the content the person was asked about (or
  // the bytes the start ran — `StartChildSpec.agent.hash`, the object the face's own read
  // made). A `hash` that does not match the bytes on disk now is refused in the family's
  // own words (`agentMovedNote`) with nothing recorded; a match records the ASKED hash,
  // never a fresh read's. Without a `hash` (an older face) the verb binds to the started
  // object the daemon itself saw (`startChild` carried it) when there is one — refusing
  // the same way when the file has moved since — and only with neither falls back to the
  // one object its own read found.
  agentTrust(id: string, name: string, hash?: string): Promise<AgentTrustOutcome>;
  // The `/plugins` family over the plugin registry — the person's own CLI
  // (`plugins ls|trust|remove`), one logic on the daemon: the registry is the brain's
  // state, and no face holds the record. `pluginList` is read-only and answers the
  // listing the CLI draws; `pluginTrust` is `plugins trust <name>` — a link that leads
  // elsewhere than when it was trusted is refused with both places (`confirm`) and the
  // face asks, its yes coming back here as `yes` (the CLI's `--yes`); `pluginRemove` is
  // `plugins remove <name>`. Every success and refusal speaks the CLI's own words.
  pluginList(): Promise<PluginListOutcome>;
  pluginTrust(name: string, yes?: boolean): Promise<PluginTrustOutcome>;
  pluginRemove(name: string): Promise<PluginRemoveOutcome>;
  // The daemon re-reads its settings files: the values under `ai` are laid on the
  // running config (the brain reads them per request), and every other changed key is
  // named in `needsRestart` for the person's own `serve --stop` and `serve`.
  reload(): Promise<ReloadOutcome>;
  // A child's later answer was read on screen (the watch opened on it): its row stops
  // saying `answered`.
  answerSeen(id: string, node: string): Promise<WriteOutcome>;
  // The brain's session list: every session it can find, newest first, with the picker's
  // statuses as the BRAIN reads them — its live conversations' own work (`working`,
  // `waiting`), a genuine foreign lock (`held`), the brain's seen-mark (`done`), else
  // `idle` — the outcome a session declared (`outcome`), which changes no status, and the
  // brain's attention mark (`unseen`): a put-away answer nobody here has read. Every read
  // reconciles that mark against the rows it found — one whose file is gone or read, or
  // which another process holds, is owed to nobody — so the badge counts what the list
  // says, never a guess.
  sessions(): Promise<SessionRow[]>;
  // `/export [path]`: the person's command, whole, on the daemon — the session rendered as
  // a markdown document from its journal (`exportMarkdown`, each subagent's journal folded
  // where it began) and written HERE, where the machine's files are. `path` is what the
  // person typed (`~` the home), resolved in the session's shell directory; with none the
  // document is `session-<id>.md` there. The id is this brain's own session universe — a
  // live conversation, else a session on disk — and its journal paths are resolved at THIS
  // call, so a session the picker moved is found where it is. A session with no journal
  // renders its drawn rows through `rowOf` and the document says its beginning may be
  // missing. No y/n: the person typed it. The file is 0600 and an existing one is never
  // overwritten. The note and every refusal are the host's own sentences
  // (`src/assistant/export-command.ts`, the home the chat's own `/export` speaks from); a
  // live session's note also lands as the chat row the TUI's own `/export` puts there.
  exportSession(id: string, path?: string): Promise<ExportSessionOutcome>;
  // The brain's own housekeeping on the records it owns: prune the sessions past
  // `sessions.keep`, sweep the journals past `sessions.journalDays`, and leave a held
  // session alone. The deleting is the brain's — the screen never removes a session's
  // files — and it runs on the occasion a launch used to.
  maintain(): Promise<MaintenanceOutcome>;
  // A pipeline: a headless session the brain makes and drives with the same request
  // builder a chat uses, until it declares its outcome. The reply is the session the run
  // lives in, or a refusal in the launch's own words — a file the person has not started
  // (a schedule or an event may not), a `dedupeKey` already claimed, a full concurrency
  // lane, a project the shell may not start in. The run itself goes on behind the reply;
  // its end is a row in the ledger.
  pipelineLaunch(spec: PipelineLaunchSpec): Promise<PipelineLaunchOutcome>;
  // The pipeline definitions the daemon reads: for `project` when one is named, else the
  // person's and the plugins' own. `project` is where the definitions are read from, never
  // where a run starts — the run's own project rides `pipelineRun`'s opts.
  pipelineList(project?: string): Promise<PipelineListReply>;
  // One pipeline: its definition, the agent file it names, the schedules the daemon has
  // read that start it and its runs from the ledger — the one read `/pipeline show` and the
  // desk's detail panel both draw. A name no definition carries is refused.
  pipelineDetail(name: string, project?: string): Promise<PipelineDetailReply>;
  // The person's own run of a pipeline by name: the door's checks, the arguments bound to
  // the definition's `args`, the launch and the trust the start records. `opts.project` is
  // the project the run starts in; absent, the run has no project.
  pipelineRun(name: string, args: Record<string, unknown>, opts?: PipelineRunOptions): Promise<PipelineRunResult>;
  // Whether the person may run the pipeline now, in `project` when one is named: the door's
  // answer with its reason — a disabled pipeline, an untrusted agent file, a full lane.
  pipelineCanRun(name: string, project?: string): Promise<CanRun>;
  // The person's own lever over a pipeline: `pipelines.disabled` in their config, written
  // through the same writer `config set` uses. `disable` names the pipeline in the list,
  // `enable` takes it out; the definition file is never edited, so its own `disabled: true`
  // stands whatever the list says. The definition is looked up first — in `project` when
  // one is named, else among the person's and the plugins' own — and a name no definition
  // carries is refused in the verb's own words, writing nothing.
  pipelineEnable(name: string, project?: string): Promise<WriteOutcome>;
  pipelineDisable(name: string, project?: string): Promise<WriteOutcome>;
  // A definition removed from the person's own files: `<host state>/pipelines/<name>.yaml`
  // and nothing else. A definition a project file or a plugin holds is refused with the
  // file to edit — the desk never deletes a shared file — and the definition is looked up
  // in `project` when one is named, as the levers above look it up.
  pipelineRemove(name: string, project?: string): Promise<WriteOutcome>;
  // A definition created in the person's own files: a stub at
  // `<host state>/pipelines/<name>.yaml` (its agent named by the pipeline itself, no args,
  // no plugin allowed) for the person to edit. A name outside the pipeline grammar, or
  // one a file already carries — the person's, a project's in `project`, a plugin's — is
  // refused with that file; an existing file is never overwritten.
  pipelineNew(name: string, project?: string): Promise<WriteOutcome>;
  // A trigger for a live chain: the source fired again while its run works. The message
  // lands in that run (mid-turn or at its next boundary, as a message framed as data) and
  // never starts a twin. A key with no live run refuses in the trigger's own words — the
  // launcher is the only starter.
  pipelineTrigger(spec: PipelineTriggerSpec): Promise<PipelineTriggerOutcome>;
  // The runs ledger: one source's finished runs, or every source's, newest first, beside
  // the runs the daemon drives now. `pipeline` narrows the rows to those that carry a
  // pipeline's name — read across every lane its doors use, never one lane. A read of the
  // daemon's own record — never a notification feed.
  pipelineRuns(sourceKey?: string, pipeline?: string): Promise<PipelineRunsReply>;
  // The pickup sweep: resume the pipeline runs the daemon's record says are still open —
  // the claim has no verdict, the source is a pipeline lane, and the session is not live,
  // cleared or already declared. The answer names the sessions it resumed, or the runs it
  // held out (a changed agent file, a record with no hash) in its own words. This is the
  // poke after a crash re-open; the daemon also runs it at boot.
  pipelineRecover(): Promise<PipelineRecoverOutcome>;
  // A schedule entry: the person's act, so its `add` records trust in the agent file its
  // pipeline names and refuses by name when the kind, the pipeline, the arguments, the
  // project or that record cannot stand. The entry lives in the person's schedule file and
  // its `nextAt` in the daemon's state; the tick fires the slots.
  scheduleAdd(spec: ScheduleSpec): Promise<{ ok: true; id: string } | { refused: string }>;
  scheduleRemove(id: string): Promise<WriteOutcome>;
  scheduleList(): Promise<ScheduleEntryRow[]>;
  // The person's own pause lever: `schedules.disabled` in their config, written through
  // the same writer `config set` uses. Pausing names the id in the list, resuming takes
  // it out; the shared entry file is never edited, and an id no entry carries stays
  // named until resume.
  schedulePause(id: string): Promise<WriteOutcome>;
  scheduleResume(id: string): Promise<WriteOutcome>;
  // The person's trigger bindings: the `triggers` subtree of their own config, one row
  // per rule, sorted by rule. Pause and resume write `triggers.<rule>.paused` through the
  // same writer `config set` uses; the rule name is trimmed and held to the plain-word
  // grammar a config path segment needs, and a bad one is refused in the verb's own words.
  triggersList(): Promise<TriggerRow[]>;
  triggersPause(rule: string): Promise<WriteOutcome>;
  triggersResume(rule: string): Promise<WriteOutcome>;
  // A binding taken out of the person's config: `triggers.<rule>` is unset from the saved
  // layer. A rule name the pause grammar refuses is refused here in the same words, and a
  // rule the person's config does not name is refused rather than written.
  triggersRemove(rule: string): Promise<WriteOutcome>;
  // The picker's writes, carried out by the brain that holds the sessions' locks. A
  // session a live process holds is refused in the brain's own words, and a session this
  // brain still runs (or one of its own locks) is never renamed away from under it.
  // `rename` sets a live conversation's title through the conversation, so its own saves
  // keep it; `moveToProject` moves a parked session into `project`'s mirror (`null` — the
  // top level); `remove` deletes a parked session and its journal; `archive` compresses a
  // parked session's journals and stamps its state file archived, and `unarchive` puts the
  // journals back and drops the stamp. Each answers the write family's fate —
  // `{ ok: true }` or `{ refused }` in the brain's own words — so a lost brain reads
  // differently from a held session.
  rename(id: string, title: string): Promise<WriteOutcome>;
  moveToProject(id: string, project: string | null): Promise<WriteOutcome>;
  remove(id: string): Promise<WriteOutcome>;
  archive(id: string): Promise<WriteOutcome>;
  unarchive(id: string): Promise<WriteOutcome>;
  // A fresh session of the brain's own, named by the id this client uses for it: the first
  // message, the first save and the close all name that id. The session starts on its
  // fresh rows (what the memory keeps across a clear), declared nothing, and carries what
  // the chat it replaces showed (`NewSessionCarry`). It owns its own session file and lock
  // from its first save.
  newSession(carry?: NewSessionCarry): Promise<{ id: string }>;
  // The session is put away or cleared. `park` saves it, releases its lock and closes the
  // conversation — and is refused while it still has work of its own (a turn, a child, a
  // job, a waiting ask, a queued line) in the brain's own words; `clear` writes it, marks
  // its file closed so a restart does not continue it, releases the lock and closes the
  // conversation. A session has no parent: a kind outside these two is refused by name. A
  // closed or unknown id is refused by name.
  close(id: string, kind: 'park' | 'clear'): Promise<WriteOutcome>;
  // The branch the person asks for: `fork` copies the conversation as it stands (its rows
  // and its model history, the open turn closed the way a stop closes it); `btw` branches
  // at the aside `text` names, refusing a gone or unfinished one. The copy becomes a
  // session of its own beside the original (`… (fork)`, `Forked from "…"`); the original
  // is untouched and keeps going where it ran, and the branch carries no outcome of the
  // parent's.
  fork(id: string, kind: 'fork' | 'btw', text?: string): Promise<ForkOutcome>;
  // The session as it stands now is written: the same write a turn's end coalesces, asked
  // for at once — the chat leaves a session knowing its file holds what it showed. A
  // conversation with nothing said writes nothing, its own state.
  persist(id: string): Promise<WriteOutcome>;
  // A saved session is opened on the brain, under its own id: the file is read, its lock
  // taken with the brain's token, and the conversation becomes one the screen may draw
  // (`show`). A live session answers `ok` as it stands; one another process holds, or one
  // whose file cannot be read, is refused in the verb's own words.
  openSession(id: string): Promise<OpenOutcome>;
  // The conversation the screen draws NOW moves the brain's on-screen pointer: the toasts
  // that name a session ("— in «title»") and the wake rules read it, and an end that lands
  // while the screen SHOWS it is seen at its landing (`seenAt === answeredAt`). `end:
  // false` says the screen draws the conversation but not its end right now — a picker, a
  // pager or a panel covers it, or the chat is closed — and what lands there stays unread
  // until the screen shows it again. A closed or unknown id is refused; the screen drops
  // the reply if it has drawn another conversation since.
  show(id: string, opts?: { end?: boolean }): Promise<OpenOutcome>;
  // `/compact`: the conversation's history is compacted into its handoff summary by the
  // brain, the model reading it there. An answer is acceptance, the end arrives as an
  // event; a conversation that cannot compact is refused in its own words.
  compact(id: string): Promise<WriteOutcome>;
  // `/btw <question>`: a side question answered from the conversation without joining it
  // (src/assistant/btw.ts). Its rows and its answer are the brain's; the aside runs even
  // while a turn works.
  btw(id: string, text: string): Promise<WriteOutcome>;
  // `/cd`: the person's own move of the shell's directory — the default, where it was
  // before, or a directory the client resolved and checked. The answer names the directory
  // the brain holds now, so the screen never guesses it.
  setCwd(id: string, target: CdTarget): Promise<CdOutcome>;
  // A path word's completion — the seam the `/cd` and shell-mode completers read a
  // directory list through: the word as typed (a name's space escaped the way the field
  // spells it, `~` at its start the home directory), resolved against the conversation's
  // CURRENT shell directory, directories only for `/cd` (`dirsOnly`). Read-only, and
  // walled as `setCwd`/`run_command` are: a word that escapes `shell.roots`, or a link
  // whose real path leaves them, offers nothing out there. What this session's shell has
  // been (`recentCwd`) is the client's own to add — it holds the list.
  completePath(id: string, word: string, dirsOnly?: boolean): Promise<PathCompleteOutcome>;
  // A child the person starts (`/subagent`). The brain owns the child: its schedule, its
  // slot, its model and its first turn. The reply names the node a later message and a
  // stop reach it by.
  startChild(id: string, spec: StartChildSpec): Promise<StartChildOutcome>;
  // The children a conversation runs and the ones that ended, as the listing and the
  // panel draw them.
  children(id: string): Promise<ChildrenData>;
  // A message to a child that stayed after its answer (`/subagent tell`): it runs one
  // later turn in the child and reports what was taken up. A node that is gone is refused
  // in the verb's own words.
  tellChild(id: string, node: string, text: string): Promise<WriteOutcome>;
  // Stops a child's whole subtree, or — `node` null — every child of the conversation
  // (`/subagent stop`). The stop is the person's, so the child's stop line says so.
  stopChild(id: string, node: string | null): Promise<WriteOutcome>;
  // Ends a child's whole subtree (`/subagent close`): it is refused while anything in it
  // works. The close is the person's, so its end lines say `by you`.
  closeChild(id: string, node: string): Promise<WriteOutcome>;
  // The person's memory as `/memory` reads it: the global and the project's facts, and the
  // project's label. A read, never the model's.
  memory(id: string): Promise<MemoryData>;
  // `/memory forget`: removes the named facts from their scopes' files. The client decides
  // which, from what the listing showed; the brain writes, because the files are the
  // session's project's.
  forgetMemory(id: string, facts: Array<{ scope: 'global' | 'project'; id: string }>): Promise<WriteOutcome>;
  // `/memory accept`: records the hash the listing showed for each fact, so a fact the
  // host did not write is sent. A fact whose file no longer hashes to it is refused.
  acceptMemory(id: string, facts: Array<{ scope: 'global' | 'project'; id: string; hash: string }>): Promise<WriteOutcome>;
  // A note the screen says into the conversation — a command's own line (`now in …`,
  // `/memory`'s listing, `/export`'s path). Display only, and the brain's to keep: it is
  // a row of the session as every note the host says is, never the person's words.
  note(id: string, text: string): Promise<WriteOutcome>;
  // The `/usage` body, as the chat's `/usage` draws it: the live line over the report's
  // three tables, `export` the day × model block alone, `all` / `days:N` / `since:DATE`
  // widening and cutting the rows. Read-only. The words are one home
  // (src/assistant/usage-command.ts); the daemon's wire reply carries the same body as
  // its `lines` and whole.
  usage(id: string, arg: string): Promise<string>;
  // A plugin's news into a conversation: held to the turn's end while one runs, as the
  // live conversation's own `pluginNote` does, and said as a row after it.
  pluginNote(id: string, text: string): Promise<WriteOutcome>;
  // What the chat's field holds, as a session keeps it: the text a save writes and a
  // restart restores. A /command, a `!command` or a bang level is no draft; the screen
  // sends '' for those.
  setDraft(id: string, text: string): Promise<WriteOutcome>;
  // The screen leaves this conversation for another: quiescent, the brain parks it now;
  // otherwise it stays headless with its work and is parked once that work is done.
  retire(id: string): Promise<WriteOutcome>;
  // An image the person attached, by the PATH they gave: the brain reads the file (the
  // person's own keystroke is the force that lets the host read it as an image), checks
  // its magic bytes and size, and keeps the ref — `images/<sha256>.<ext>`, the session
  // never holding base64. Only the path crosses the wire, never the bytes.
  attachImage(id: string, path: string): Promise<AttachImageOutcome>;
  // The person's own `!command` and `!cmd &`, run where the brain runs: its directory,
  // its roots and its process. The block and its output cross the stream as today's
  // `shell`/`shell-out`/`shell-end` rows; the answer says only whether the verb took the
  // command up. `background` starts the job (`cmd` is the line as typed, its trailing `&`
  // included) and leaves the field free.
  shell(id: string, cmd: string, opts?: { background?: boolean }): Promise<WriteOutcome>;
  // The background shells of the conversation and the conversations below it — the SAME
  // set the tree draws: the kept jobs that run and the ends nobody has opened yet, each
  // under the name the tree draws. A model probe that never settled into a job is not in
  // it, and a read end leaves it (its record stays for `/status`).
  jobs(id: string): Promise<JobRow[]>;
  // One background shell's output, running or ended, as its pager draws it. A name the
  // conversation's subtree does not hold is refused in the verb's own words.
  jobOutput(id: string, name: string): Promise<JobOutput>;
  // Ends a running background shell of the conversation's subtree, as the person's own
  // kill. A name nothing runs is refused in the verb's own words.
  killJob(id: string, name: string): Promise<WriteOutcome>;
  // The world a terminal's `!!` runs in — the one reader of a conversation's environment.
  // It is a read: a reconnect asks again for the brain's directory and environment.
  shellEnv(id: string): Promise<ShellWorld>;
  // The terminal's `!!` begins: the conversation is now in its BUSY interactive-run state
  // — a wake, a turn or another client cannot take it — until `recordInteractive` lands
  // or `interactiveAbort` releases it. `line` is the command as typed. A conversation
  // already running something is refused.
  interactiveStart(id: string, line: string): Promise<WriteOutcome>;
  // The recording a terminal's `!!` made, landed on the brain exactly as an in-process
  // interactive run lands: its block, its history line, its journal lines and the host's
  // `INTERACTIVE_ASK` follow-up turn. It settles the run `interactiveStart` opened; a
  // recording for another command, or a run that is not in flight, is refused.
  recordInteractive(id: string, record: InteractiveRecord): Promise<WriteOutcome>;
  // The terminal's `!!` did not come back with a recording (a refused start, a lost
  // upload, a program that could not run): the brain lets the conversation go. One
  // `turn-end` says the run failed; a second abort is a no-op.
  interactiveAbort(id: string, reason: string): Promise<WriteOutcome>;
  enqueue(id: string, text: string): void;
  // The screen the person is looking at NOW, as its plugins describe it: the client
  // uploads it whenever it changes (last write wins), and the brain appends it at the
  // very END of the conversation's every request — after the history, past what a
  // provider caches, outside the model's history and the journal. Cleaned and capped
  // where `chatContext` caps it; empty items mean nothing is on screen.
  setScreen(id: string, items: ScreenItem[]): void;
  // What the client did with an `openScreen` request, in its own words. `request` is the
  // one the push carried: a reply for another request (or another conversation) settles
  // nothing. The brain hands the answer to the waiting `ui_open` as it stands.
  screenOpened(id: string, request: string, result: ScreenOpenedResult): Promise<WriteOutcome>;
  // The engine state the screen reads: the plan snapshot, the prompt history, the queued
  // texts, the auto mode and the shell's directory. It is kept as wire surface until a
  // WIRE_V bump: the additive law freezes a verb's removal, and no production caller reads
  // it today — the screen draws the same state from `draw()`'s snapshot. A read of a
  // conversation, never of the environment; a non-session is refused in the verb's name.
  engine(id: string): Promise<EngineState>;
  // How full the conversation's next request would be, as `/context` draws it: the
  // reading `contextReading` makes there (its screens, plan, summary and history are the
  // brain's), and the two counts the recall line shows. A read, asked when the panel or
  // the badge needs it.
  context(id: string): Promise<ContextData>;
  // `/model <name>`: the model this conversation's requests carry, chosen from the
  // config's own names (`modelChoice`). `null` is the config's model (`ai.model`). The
  // brain sets it on the conversation, drops the effort that named the old model's shape,
  // says it as a note and saves the session, so the choice survives a restart; a name the
  // config does not know is refused in the picker's own words.
  setModel(id: string, model: string | null): Promise<WriteOutcome>;
  // `/effort <level>`: the thinking effort this conversation's requests ask for, one of
  // the current model's own levels; `null` is the model's own (no thinking field). A
  // level the model's shape cannot say is refused in `/effort`'s own words.
  setEffort(id: string, effort: string | null): Promise<WriteOutcome>;
  // The auto mode, the person's lever (`/auto`, ⇧⇥): one of the three rungs the picker
  // cycles. A value outside the vocabulary is refused, never coerced.
  setAutoMode(id: string, mode: import('../assistant/auto.js').AutoMode): Promise<WriteOutcome>;
  // ⇥ on the empty field in a turn: the person's OWN queued messages wait for the turn's
  // end instead of their next step, and `releaseQueue` lets them go again at the next
  // step. A queue with nothing own queued is refused in the verb's own words.
  holdQueue(id: string): Promise<WriteOutcome>;
  releaseQueue(id: string): Promise<WriteOutcome>;
  // ↑ on an empty field: the last queued line back for editing, removed from the brain's
  // queue. `text: null` is a queue with nothing queued — the queue's own state, never a
  // failure. The line leaves the brain like every line that crosses a socket: redacted.
  takeBackLast(id: string): Promise<TakeBackOutcome>;
  // ↑'s other exit: EVERY own queued line back at once, in order, authored items staying
  // queued; the hold dies with them. `texts: null` is a queue with nothing own queued.
  takeBackAllOwn(id: string): Promise<TakeBackAllOwnOutcome>;
  // A failed run hands its whole queue back to the field, in order, and the brain's queue
  // is emptied; an empty queue answers `texts: []`.
  restoreQueue(id: string): Promise<RestoreQueueOutcome>;
  // A submitted line into the conversation's ↑/↓ history — a `/command` the chat runs
  // itself — with `pushHistory`'s own rule (no empty line, no entry twice in a row). The
  // history is the brain's: it rides the session file, and a reconnect's engine read
  // brings it back.
  pushPrompt(id: string, line: string): Promise<WriteOutcome>;
  // The person's own words into a LIVING session, from another process: idle → a turn,
  // working → the person's queue, a closed or unknown session → an honest refusal. A
  // process that cannot establish the person's voice posts data with `post` instead; the
  // daemon refuses its `resume` by name rather than letting it speak as the person.
  resume(id: string, text: string): Promise<WriteOutcome>;
  // Outside data into a living session: the inbox's framing (`deliver(pluginItem(…))`, so
  // `frameItem` keeps it data), never the person's words and never inside a running turn.
  post(id: string, text: string): Promise<WriteOutcome>;
  // A y/n the chat's own flows open on a conversation — the trust question of `/agent`
  // and `/skill` (`Conversation.askAgentTrust`) — answered by the same y/n keys. The
  // promise settles at the ask's end, however it ended: the person's key (true/false),
  // or null — a dismissal or a close never grants consent.
  askConfirm(id: string, request: { title: string; line: string; hint: string }, name?: 'agent' | 'skill'): Promise<boolean | null>;
  // A question the chat's own flows open on a conversation (`Conversation.askUser`), the
  // person's answers as the wizard ends. It parks on the brain and answers when whoever
  // holds the ask settles it; the ask's identity rides the read side and the `ask` event.
  askUser(id: string, questions: import('../assistant/ask.js').AskQuestion[]): Promise<import('../assistant/ask.js').AskState>;
}

// ─── the wire ───────────────────────────────────────────────────────────────
// One JSON line each way, for the daemon that speaks this door over a socket
// (`./daemon.ts`, `./client.ts`). A request names a verb and its arguments; the daemon
// answers its `n` once — with what the verb returns, or with a readable `error` naming
// the verb the wire cannot carry — and pushes what the read side reports. The connection's
// first frame states its dialect (`v`; absent means 1, a wagon-1 client), and inside a
// dialect the wire only grows: a verb added later (`attach`, `markRead`) is one more `op`.
// An answer verb's reply carries the ask's fate under `outcome` — `applied`, `stale` or
// `refused` with its error — while `ok` says whether the verb ran at all and `stale` marks
// an ask settled by an earlier answer (first submit wins) or gone away.

export interface WireRequest {
  n: number;
  op: string;
  [k: string]: unknown;
}

export interface WireReply {
  n: number;
  ok: boolean;
  error?: string;
  stale?: true;
  outcome?: AnswerOutcome;
  // `pluginCall`'s answer: what the call returned.
  value?: unknown;
  // `closeChild`'s answer for a failed child: the close's last-words line.
  said?: string;
  [k: string]: unknown;
}

export type WirePush =
  | { push: 'snapshot'; snapshot: BrainSnapshot }
  | { push: 'event'; event: BrainEvent };
