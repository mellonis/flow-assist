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
import type { SessionRow } from '../assistant/sessions.js';

// ─── what the chat draws ────────────────────────────────────────────────────

// One row of the conversation, as the wire carries it: the display list's message with
// its parts (a turn's steps and changes) and its views (a tool's block). Every field the
// chat reads is here; the index signature keeps tool- and row-specific extras riding
// along, as `ChatMsg` does.
export interface RowData {
  role: string;
  content?: string | null;
  // The round being written now, and whether it is known to carry a tool call.
  live?: string;
  liveQuiet?: boolean;
  reasoning?: string;
  // The turn so far in the order it happened: steps and the changes its writes reported.
  parts?: import('../assistant/step.js').TurnPart[];
  // A background job's end: all the lines it printed (the text holds the last twenty).
  jobLines?: number;
  duration?: number;
  stopped?: boolean;
  // A block a tool asked the host to draw (role 'view') — a command's output so far.
  views?: import('../assistant/views.js').ViewRecord[];
  discardedCallId?: string;
  // A queued message delivered mid-turn: the person's row stands where it reached the
  // model, and the answer to it is marked from there.
  midTurn?: boolean;
  // A question the person answered, as the chat keeps it (role 'ask').
  answer?: string;
  dismissed?: boolean;
  // The answer a lost brain cut off: the row carries the client's quiet mark, never a
  // claim about how the turn ended (the brain's own record replaces it on reconnect).
  interrupted?: boolean;
  [k: string]: unknown;
}

// How a piece of work ended: the quiet line under an answer, and what the queue boundary
// reads (`Conversation.afterTurn`). `stoppedBy` is the key glyph — 'Esc', '^c'.
export interface EndData {
  kind: 'turn' | 'shell' | 'interactive' | 'command';
  outcome: 'answer' | 'empty' | 'limit' | 'stopped' | 'failed' | 'done';
  stoppedBy?: string;
  error?: string;
  limit?: { rounds: number; lastStep: string; by?: 'tokens'; turnTokens?: number };
  // The loop guard's cut: the characters of the repeated run it dropped.
  looped?: number;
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
  model?: string;
  shell?: ShellData;
}

// A message the person sent while something ran, whether ⇥ held it to the turn's end, and
// whether it names an image the conversation holds — a line that waits for the turn's end
// and keeps the lines behind it waiting too (`queueWait`'s rule), carried so a screen
// draws the boundary without the conversation's images map.
export interface QueuedData {
  text: string;
  hold?: boolean;
  image?: boolean;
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
}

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
  autoMode: import('../assistant/auto.js').AutoMode;
  continueOffer: boolean;
  emptyAnswer: boolean;
  // The engine state a screen draws, pushed with the read side: the plan snapshot, the
  // ↑/↓ history and the shell's working directory. Absent is "the brain has not answered
  // yet" — a screen never invents one from its own config.
  plan?: import('../assistant/plan.js').TodoItem[];
  prompts?: string[];
  shellCwd?: string;
}

// What one conversation draws, under the id its events carry: the transcript as it stands
// (`rows`' content, and what `attach` reclaims) beside the fields of its snapshot, the ask
// it holds and the tree and status the list names. The same object until something drawn
// in it moves, so a view can hold it (`useSyncExternalStore`). An id nothing draws is the
// empty one — a conversation that has not begun has a screen of its own all the same.
export interface ConvDraw extends SnapData {
  id: string;
  messages: RowData[];
  ask: AskData | null;
  tree: TreeNodeData[];
  status: ConversationStatus;
}

// The transcript of a conversation no rows ever came for: one shared frozen list, so an
// empty screen's rows are the same object however often the screen is rebuilt — a view's
// memo sees no array move that replaced nothing. Frozen only against a stray push.
const noRows: RowData[] = [];
Object.freeze(noRows);
export const NO_ROWS: RowData[] = noRows;

// The screen of a conversation nothing draws yet — a fresh one before its first row. Two
// clients build the same empty, so a view never probes which kind it holds.
export const emptyDraw = (id: string): ConvDraw => ({
  id,
  version: 0,
  messages: NO_ROWS,
  busy: null,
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

// What a client reclaims when it (re)connects: the running conversations as the brain
// stands now, and the rows each already holds — the transcript a client that was away
// missed. Both are asked of the brain on every call, never read from a snapshot a pushed
// line may have left behind: a client's view after a reconnect depends on neither a line
// it caught nor one it did not.
export interface Attached extends BrainSnapshot {
  rows: Array<{ id: string; rows: RowData[] }>;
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
// brain hands `text` to the model verbatim; it never rephrases a client decision.
export type ScreenOpenedResult = { ok: true; deferred?: boolean; text: string } | { refused: string };

// What a client hears as the brain works, each item data the client draws itself. The
// connection events are the client's own view of the socket (`ConnectionState`), carried
// on the same stream so a view subscribes once.
export type BrainEvent =
  | { type: 'rows'; id: string; rows: RowData[] }
  | { type: 'turn-end'; id: string; end: EndData }
  | { type: 'ask'; id: string; kind: 'confirm' | 'question' | 'user'; body: string; identity?: import('../assistant/ask.js').AskIdentity }
  // A host ask the client parked (`askConfirm`) is settled — by its answer, or by a stop
  // or reset that closed it. `ok`: the person's key, or null — nobody consented (a
  // dismissal or a close never grants consent).
  | { type: 'ask-done'; id: string; askId?: string; ok: boolean | null }   // `askId` names the ask that settled — the same id the answers present
  | { type: 'toast'; text: string }
  // The screen to open, for the client that draws the screens: `plugin` carries the
  // screen's TARGET key as `<plugin>:<screen>` (the plugin part names who declares it).
  // `request` names this ask so the answer cannot settle another one; the client decides
  // by its own deferral rules and answers `screenOpened`.
  | { type: 'openScreen'; id: string; request: string; plugin: string; params: Record<string, unknown> }
  // A chat turn applied at least one write: the client reloads what it shows
  // (`afterWrite`). One marker per turn, whatever the turn's write count.
  | { type: 'writeApplied'; id: string }
  | { type: 'up' }
  | { type: 'down' }
  | { type: 'refused'; dialect: string };

// ─── the door ───────────────────────────────────────────────────────────────

// A skill's framed body, as `/skill` sends it: plain data the model reads as the message.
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
export type WriteOutcome = { ok: true } | { refused: string };

// What a fork made: the branch, under the id this client knows it by, or a refusal in the
// verb's own words. The branch is a session of its own from the first row — it begins with
// no outcome, whatever the conversation it copies declared, because a branch's work has not
// declared anything.
export type ForkOutcome = { ok: true; id: string } | { refused: string };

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
}

// What a queue exit did: the line ↑ handed back (`null` — nothing was queued, the queue's
// own state, never a failure), or the texts a failed run restored to the field, or a
// refusal in the verb's own words.
export type TakeBackOutcome = { ok: true; text: string | null } | { refused: string };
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
  shellCwd: string;
}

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
  // The live stream: rows as they are drawn, a turn's end, what waits for the person, a
  // toast the host raised. A subscription hears the rows a conversation holds when it
  // arrives, then each change.
  events(fn: (ev: BrainEvent) => void): () => void;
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
  // The brain's session list: every session it can find, newest first, with the picker's
  // statuses as the BRAIN reads them — its live conversations' own work (`working`,
  // `waiting`), a genuine foreign lock (`held`), the brain's seen-mark (`done`), else
  // `idle` — and the outcome a session declared (`outcome`), which changes no status.
  sessions(): Promise<SessionRow[]>;
  // The picker's writes, carried out by the brain that holds the sessions' locks. A
  // session a live process holds is refused in the brain's own words, and a session this
  // brain still runs (or one of its own locks) is never renamed away from under it.
  // `rename` sets a live conversation's title through the conversation, so its own saves
  // keep it; `moveToProject` moves a parked session into `project`'s mirror (`null` — the
  // top level); `remove` deletes a parked session and its journal. Each answers the write
  // family's fate — `{ ok: true }` or `{ refused }` in the brain's own words — so a lost
  // brain reads differently from a held session.
  rename(id: string, title: string): Promise<WriteOutcome>;
  moveToProject(id: string, project: string | null): Promise<WriteOutcome>;
  remove(id: string): Promise<WriteOutcome>;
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
  // The person's own `!command` and `!cmd &`, run where the brain runs: its directory,
  // its roots and its process. The block and its output cross the stream as today's
  // `shell`/`shell-out`/`shell-end` rows; the answer says only whether the verb took the
  // command up. `background` starts the job (`cmd` is the line as typed, its trailing `&`
  // included) and leaves the field free.
  shell(id: string, cmd: string, opts?: { background?: boolean }): Promise<WriteOutcome>;
  // The background shells of the conversation and the conversations below it — the SAME
  // set the tree draws: the kept jobs that run and the ends nobody has opened yet, each
  // under the name the tree draws. A model probe that never settled into a job is not in
  // it, and a read end leaves it (its record stays for `/agents`).
  jobs(id: string): Promise<JobRow[]>;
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
  // texts, the auto mode and the shell's working directory, in one answer. A read of a
  // conversation, never of the environment; a non-session is refused in the verb's name.
  engine(id: string): Promise<EngineState>;
  // The auto mode, the person's lever (`/auto`, ⇧⇥): one of the three rungs the picker
  // cycles. A value outside the vocabulary is refused, never coerced.
  setAutoMode(id: string, mode: import('../assistant/auto.js').AutoMode): Promise<WriteOutcome>;
  // ⇥ on the empty field in a turn: the LAST queued message waits for the turn's end
  // instead of its next step, and `releaseQueue` lets it go again at the next step. A
  // queue with nothing queued is refused in the verb's own words.
  holdQueue(id: string): Promise<WriteOutcome>;
  releaseQueue(id: string): Promise<WriteOutcome>;
  // ↑ on an empty field: the last queued line back for editing, removed from the brain's
  // queue. `text: null` is a queue with nothing queued — the queue's own state, never a
  // failure. The line leaves the brain like every line that crosses a socket: redacted.
  takeBackLast(id: string): Promise<TakeBackOutcome>;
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
  [k: string]: unknown;
}

export type WirePush =
  | { push: 'snapshot'; snapshot: BrainSnapshot }
  | { push: 'event'; event: BrainEvent };
