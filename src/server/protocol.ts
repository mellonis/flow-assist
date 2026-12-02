// The brain as a client sees it: the read side (a snapshot of the conversations and a
// subscription to changes), the live stream (rows, a turn's end and what waits for the
// person, as data), and the write side — the verbs the chat already has on a conversation.
// One interface serves the in-process client (`./local.ts`) and the socket one a daemon
// speaks (a later task): what crosses either door is declared here, serializable, and
// nowhere else.
//
// The types are derived from the display state the chat already reads (`ChatMsg`,
// `TurnEnd`, the registry's list and tree): same fields, same names, so a row or an end
// taken here is the object the chat draws, all of it data. A client that answers a
// reconnect needs the list and the questions; the transcript rides the event stream.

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

// How a conversation reads to the picker: `working` — a turn, a command or a child of it
// at work; `waiting` — a y/n or a question for the person; `done` — an answer nobody has
// read; `idle` — neither.
export type ConversationStatus = 'working' | 'waiting' | 'done' | 'idle';

// A descendant an agent tree draws, a background shell included (`shell`).
export type NodeStatus = 'working' | 'waiting' | 'asks' | 'queued' | 'delayed' | 'idle';

// What a background shell adds to its tree node.
export interface ShellData {
  id: string;
  command: string;
  state: string;
  running: boolean;
  ms: number;
  lines: number;
}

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

// A message the person sent while something ran, and whether ⇥ held it to the turn's end.
export interface QueuedData {
  text: string;
  hold?: boolean;
}

// What waits for the person in a conversation: its own y/n or question, else the oldest
// one parked below it. `path` is the labels from the first child down to the one that
// asked (empty for its own). `kind` says which it is: a write's y/n (`confirm`), the
// model's `ask_user` (`question`), or a child's question up the tree (`user`).
export interface AskData {
  kind: 'confirm' | 'question' | 'user';
  body: string;
  path: string[];
}

// One conversation as the read side lists it: the person's session, under a stable id.
export interface ConversationInfo {
  // The session's id, or — before the session has one — the conversation's process key.
  id: string;
  title: string;
  status: ConversationStatus;
  tree: TreeNodeData[];
  queue: QueuedData[];
  ask: AskData | null;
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

// ─── the live stream ────────────────────────────────────────────────────────

// What a client hears as the brain works, each item data the client draws itself.
export type BrainEvent =
  | { type: 'rows'; id: string; rows: RowData[] }
  | { type: 'turn-end'; id: string; end: EndData }
  | { type: 'ask'; id: string; kind: 'confirm' | 'question' | 'user'; body: string }
  | { type: 'toast'; text: string };

// ─── the door ───────────────────────────────────────────────────────────────

// A skill's framed body, as `/skill` sends it: plain data the model reads as the message.
export interface SkillSend {
  id: string;
  source: string;
  path: string;
  hash: string;
  framed: string;
}

export interface BrainClient {
  // The read side: the conversation list, and a subscription to its changes. The snapshot
  // is the same object until something drawn in it moves.
  snapshot(): BrainSnapshot;
  subscribe(fn: () => void): () => void;
  // What a client that (re)connects asks for: the running conversations and the rows
  // each holds, re-asked of the brain. A client reclaims a session by its id and shows
  // what it missed as of now; what follows arrives on the event stream.
  attach(): Promise<Attached>;
  // The live stream: rows as they are drawn, a turn's end, what waits for the person, a
  // toast the host raised. A subscription hears the rows a conversation holds when it
  // arrives, then each change.
  events(fn: (ev: BrainEvent) => void): () => void;
  // The write side: the verbs of a conversation. `send` answers when the turn is
  // ACCEPTED, never when it ends — the turn's end arrives as an event.
  send(id: string, text: string, opts?: { steered?: boolean; fromInbox?: boolean; skill?: SkillSend }): Promise<void>;
  stop(id: string, key: string): void;
  answerConfirm(id: string, ok: boolean): void;
  answerAsk(id: string, text: string): void;
  enqueue(id: string, text: string): void;
}

// ─── the wire ───────────────────────────────────────────────────────────────
// One JSON line each way, for the daemon that speaks this door over a socket
// (`./daemon.ts`, `./client.ts`). A request names a verb and its arguments; the daemon
// answers its `n` once — with what the verb returns, or with a readable `error` naming
// the verb the wire cannot carry — and pushes what the read side reports. A verb added
// later (`attach`) is one more `op`, so both ends grow without a version.
export interface WireRequest {
  n: number;
  op: string;
  [k: string]: unknown;
}

export interface WireReply {
  n: number;
  ok: boolean;
  error?: string;
  [k: string]: unknown;
}

export type WirePush =
  | { push: 'snapshot'; snapshot: BrainSnapshot }
  | { push: 'event'; event: BrainEvent };
