// A conversation: the model's history and the list the person reads, what runs and what
// waits, the session it is saved as. The chat draws one and drives it (AGENTS.md, "The chat — the contracts").
import crypto from 'node:crypto';
import { apiHistory, requestTools, type ChatMessage, type TokenUsage } from './agent.js';
import { ReactionPolicy } from './agent-rules.js';
import { askShown, askStart, askTime, newAskIdentity, newAskStamp, type AskIdentity, type AskQuestion, type AskState } from './ask.js';
import type { AutoMode } from './auto.js';
import { btwAnswer, btwCutHolds, btwCutMark, btwMode, btwTimeoutError, btwWrap, cleanCutApi, closeOpenTurn, BTW_CLOSED_ERROR, BTW_TIMEOUT_MS, type BtwCut } from './btw.js';
import { sleepingCapRefusal } from './child-schedule.js';
import { childPolicy, scopePolicyOf, type ConfirmPolicy } from './confirm-policy.js';
import { readContext, type ContextReading } from './context-meter.js';
import { dataUrl, imageLimits, imagesInText, modelTakesImages, readImageData, type ImageRef, type LoadedOk, type ResolvedImage } from './images.js';
import { queueWait } from './queue-wait.js';
import { outputJournal, type JournalEvent } from './journal.js';
import { historyTurnStarts, shedHistory, shedViews } from './heavy-window.js';
import { llmOpts, withModel } from './llm-endpoint.js';
import { keptAfterClear, type MemoryLists } from './memory-command.js';
import { readFacts } from './memory-store.js';
import { markFacts, memoryRecordNotes } from './memory-trust.js';
import { baseModel, markedDefaultId, modelWindow, parseModelRef, resolveModelRef, resolveRef } from './model-roles.js';
import { agentLeash } from './agent-start.js';
import { LIVE_REDRAW_MS } from './coalesce.js';
import { createPlan, type Plan } from './plan.js';
import { emptyProject, findInstructions, instructionsNote, type ProjectInstructions } from './project-instructions.js';
import { applyRecall, bulkyItems, createRecallState, recallLimits, type BulkyItem, type RecallState } from './recall.js';
import { keptImageItems, keptOutputItems, keptResultItems, rowBytes, type RowLocator } from './recall-kept.js';
import { screenBlock, type ContextItem } from './screen-context.js';
import { wholeOrDefault } from './rounds.js';
import { redactSecrets } from './secrets.js';
import { cutTitle, unseenAnswer, type RunSource, type Session, type SessionFingerprint, type SessionRow } from './sessions.js';
import { createShellState, tildePath, type ShellState } from './shell.js';
import { MAX_ENDED_JOBS, type JobKilledBy, type JobSpec, type ShellJob } from './shell-job.js';
import { jobEndText, jobHow } from './job-text.js';
import { formatDuration } from './duration.js';

// How many turns in a row a session the chat has left may start from its inbox
// without a message from the person (`ai.leftMaxWakes` overrides it).
export const LEFT_MAX_WAKES = 25;
import { baseStatic, memoryBlock, planBlock, projectBlock, summaryBlock } from './system-prompt.js';
import { SKILL_TOOL } from './skill-file.js';
import { holdsMcpSkill, loadedSkillIds, type FrozenSkills } from './skill-model.js';
import { allowToolsOf, type ResolvedScope } from './scope-resolve.js';
import { thinkingOf } from './thinking.js';
import { createToolSet, toolLoadingMode, type ToolSet } from './tool-loading.js';
import { resultData, type JournalOwn } from './tool-results.js';
import { imageStoreStamp, storedImageRefs } from './tool-images.js';
import { pickVerb, verbList } from './verbs.js';
import type { ViewRecord } from './views.js';
import { chatToolDefs, type ToolDef } from '../loader/tools.js';
import { workspaceFor } from './workspace.js';
import { asBackgroundWork, asConversationWork, asForegroundWork, outsideWork, workOwner } from '../runtime/background-work.js';
import { inboxDrawnRows } from './conversation-types.js';
import { callOf, childResultText, frameAnswer, frameItem, lastAnswerOf, peerCapRefused, peerClosedRefused, peerHeldRefused, PEER_SELF_REFUSED, PEER_SEND_MAX, pluginItem, sendToPeer, HEAVY_KEEP_TURNS, type InboxDrawn, type PeerControl, type PeerSeat, type BusyKind, type AgentRef, type ChatMsg, type ChildQuestion, type ChildResult, type EndedChild, type RunningChild, type ChildSpec, type ChildStart, type CloseReason, type Outcome, type OutcomeInput, type StoppedBy, type JournalRoute, type ConversationDeps, type ConversationEvent, type ConversationKind, type ConversationSnapshot, type ConversationStatus, type InboxItem, type InteractiveRun, type JobPort, type LaterTurn, type Offered, type ParentAskInfo, type PendingConfirm, type Queued, type QueueWait, type ReceiveFrom, type SendOptions, type TurnEnd, type TreeNode, type ViewPort, type WriteOrigin } from './conversation-types.js';
import { outcomeInput } from './outcome.js';
import { rowStatus } from './session-picker.js';
import { verdictOf, type RecordedVerdict } from './reviews.js';
import {
  applySession, closeOwnFile, currentProject, ensureSessionId, journal, journaledChatLLM, journalRowsTo, journalRowsWholeTo, journalStampTo, journalTo, journalToOwnFile, keepPersonWork, markRead, markSeen, newSubJournalId, persist, pushNote,
  releaseLockOf, writeSession, NO_FILE,
} from './conversation-session.js';
import { agentsNowOf, askConfigChanges, compact, noteSkillsChange, runTurn, skillsNowOf, systemPromptOf, turnShape, WRITE_TOOLS_WITHHELD } from './conversation-turn.js';
import type { UsageSplit } from './usage-ledger.js';
import type { UsageRadius } from './usage-recorder.js';
import { recordUsage } from './usage-recorder.js';
import { backfillHome, usageHomes } from './usage-backfill.js';
import { usageArgs, usageBody, usageNoHome } from './usage-command.js';
import { usageRows } from './usage-log.js';
import { usageReport } from './usage-report.js';
import { runBackgroundShell, runShell } from './conversation-shell.js';

// A count with its word: `1 time`, `25 times`.
const times = (n: number): string => `${n} ${n === 1 ? 'time' : 'times'}`;

export { NO_FILE };
// Live views, coalesced: the latest record per view waits at most
// LIVE_REDRAW_MS, so a command printing thousands of lines a second costs a few
// redraws, not thousands. A view's first state and its final phase are placed at
// once — the block must appear when the call starts, and its end must not wait.
// The window itself lives beside the other coalescers (./coalesce.ts), which a
// command's output and the model's stream are held to as well.
export { LIVE_REDRAW_MS };
// How many ended children a conversation remembers.
export const MAX_ENDED = 20;
// How long a change of a child's latest step is held before the tree is told again.
const TREE_HOLD_MS = 200;
// How many characters of a failed child's last words a close's line carries (`closeWords`):
// one line for the toast and the model's result, an ellipsis where it was cut.
const LAST_SAID_MAX = 200;
// What a child is told when the conversation it asked does not take its question.
export const NO_ANSWER = 'no answer — proceed on your best assumption and name it in your result';
// Distinguishes the questions of one process.

// Distinguishes the `/btw` asides of one process (their `btwId` pairs the rows).
let btwAsks = 0;
// The questions routed to a conversation's model that are not settled, by id: who asked and
// who was asked.
const openAsks = new Map<string, { child: Conversation; recipient: Conversation }>();

// What an image stands for, as its data is cached: its path and its hash.
export const imageKey = (r: ImageRef) => `${r.path}\0${r.sha256}`;

// The fields a chat draws, each written through `draw`.
type Drawn = 'busyDrawn' | 'toolLabel' | 'phase' | 'verb' | 'toolCount' | 'turnTokens' | 'emptyAnswer'
  | 'continueOffer' | 'queuedDrawn' | 'inboxDrawn' | 'autoMode' | 'confirmDrawn' | 'questionDrawn';

// A `/btw` ask while it runs: the controller its one request goes out under, its
// question and mode, when it started and its limit's timer (`BTW_TIMEOUT_MS`, or the
// shorter `timeoutMs` a caller hands `askBtw`). An ask settles once — `endBtw` takes
// the record — and `close` interrupts what is left, aborting with the words the pair
// then lands as (the signal's own `reason`).
type BtwAsk = { abort: AbortController; question: string; mode: 'chat' | 'dialog'; startedAt: number; timer: ReturnType<typeof setTimeout> };

let keys = 0;

export class Conversation {
  readonly key = `c${++keys}`;
  readonly kind: ConversationKind;
  // A child's label, which tags its journal lines in the conversation that started it.
  label = '';
  // Who started a child: the model through its tool, or the person.
  spawnedBy: 'model' | 'person' | null = null;
  // The tree: the conversation that started this one (null for a session) and how deep
  // it is (a session 0, its task 1, …).
  parent: Conversation | null = null;
  depth = 0;
  // A child's journal lines go through this: to its own file (a subagent with one), else
  // to its parent's journal (a task keeps none of its own); null for a conversation that
  // journals itself.
  journalRoute: JournalRoute | null = null;
  // A subagent's journal file: its id (null for a session, a task, and a subagent with
  // no session home to keep one in), the path last written and whether its stop is
  // written (src/assistant/conversation-session.ts).
  subJournalId: string | null = null;
  subJournalFile: string | null = null;
  subJournalStopped = false;
  // A child's project is its parent's, whatever directory its shell moves to; undefined:
  // decided as a session decides it.
  inheritedProject: string | null | undefined = undefined;
  // The children started from this conversation whose result is not in yet (armed,
  // queued or running) — and those a task that ended handed up to it — and the delay
  // timer of each one still armed.
  readonly children = new Set<Conversation>();
  readonly childTimers = new Map<Conversation, ReturnType<typeof setTimeout>>();
  // The background shells started from this conversation that still run, by id, in the
  // order they started — a sibling of `children`, not a kind of child: a job has no turn,
  // no inbox and no conversation of its own. And the last twenty that ended, record and
  // buffer kept; emptied by /clear.
  readonly jobs = new Map<string, ShellJob>();
  private endedJobs: ShellJob[] = [];
  // The jobs that have shown in the tree (kept ones; a probe has not), and the ended ones
  // nobody has read yet, by id: their rows stay until someone looks. The person's opening
  // reads one; so does the model's request that carries the end of a job it started.
  private readonly shownJobSet = new WeakSet<ShellJob>();
  private readonly unreadJobs = new Set<string>();
  // The ends of the model's jobs that have landed in the history and no request has carried
  // yet, by job id (`endsSent`).
  private readonly landedEnds = new Set<string>();
  // The last twenty children whose result came in here, as plain data; emptied by /clear.
  private ended: EndedChild[] = [];
  // A child's place in the host's schedule, set by `scheduleChild`: when its delay ends,
  // and what takes it out of the schedule before its run began (true when it did).
  delayedUntil: number | null = null;
  leaveSchedule: (() => boolean) | null = null;
  // Who paused this conversation's tree last, as `stopSubtree` was told: the actor a run
  // the pause aborted names in its stop line (`stoppedBy`). A run reads it only where a
  // stop ended the run; a plain `stop` of one turn leaves it as it was and the stop line
  // reads `person`.
  private pausedBy: StoppedBy | null = null;
  // A started child stays after its answer: it sleeps between turns, holds no slot, and
  // ends only when its subtree is closed or the process exits (set by `startChild`). A
  // pause puts it to sleep the same way, with what it had said delivered. `task`
  // is the task it was given: it rides the system prompt of every turn, whatever the person
  // says later. `resume` starts a later turn on a message through the schedule.
  staying = false;
  task = '';
  resume: ((text: string, turn?: LaterTurn) => void) | null = null;
  private idleNow = false;
  // A later answer of a staying subagent that nobody has read: its row says `answered`.
  private answerPending = false;
  // Whether the child's last run ended with an answer: `afterAnswer(ok)` records the turn
  // end's fact, a mid-turn pause clears it — the last turn end wins. An idle child whose
  // last run answered rests, and the listing folds it behind the resting line.
  private lastRunAnswered = false;
  // Whether the child's last run ENDED failed (the failed mark): `afterAnswer` records it
  // beside `lastRunAnswered` — set by a failed end, cleared when a later turn answers
  // (the label frees), set again by a later failure. A pause is neither: it touches
  // neither the mark nor the label. An idle child carrying it reads `failed` in the
  // listings, never rests, and its label refuses a duplicate start (`failedLabelRefusal`).
  private lastRunFailed = false;
  // How many later answers it has given: one more each time `answerPending` is set, so a
  // watcher can tell a new answer from one it has said already.
  answerCount = 0;
  // Left by the chat while it has work of its own (the registry's `retire`): kept loaded
  // and locked, drawn by nobody, until nothing of its own is left. A result lands in it
  // as a row and starts no turn (`takeInbox`).
  headless = false;
  readonly deps: ConversationDeps;
  // Who answers a write's y/n in this conversation (src/assistant/confirm-policy.ts):
  // `ask` for the chat's; a pipeline run re-derives it at the hand-back with the lease.
  policy: ConfirmPolicy;

  // ── the model's side
  // The plan is this conversation's: handed to the `todo` tool through the tool context,
  // emptied by /clear — never module state, which would outlive the conversation it
  // describes.
  plan: Plan = createPlan();
  // How this conversation's work ended, declared by the model's `set_outcome`: a field
  // of the session, saved with it and read by a mirror. The last declaration wins;
  // `setOutcome` stamps `at`. A fresh conversation (/clear) carries none.
  outcome: Outcome | undefined = undefined;
  // The agent file a pipeline run works under, when one launched it: the announcement of
  // its outcome names the file beside the declaration. Unset for an ordinary chat.
  agentName: string | undefined = undefined;
  // Where a pipeline run came from, when one launched this conversation: the pipeline's
  // name, the agent file it works under and the trigger that started it. Saved with the
  // session as `source` and listed on its row; unset for an ordinary chat.
  runSource: RunSource | undefined = undefined;
  // The run's ledger flags, when a pipeline launched or resumed it: a catch-up run covers
  // slots a slept machine missed, a recovered one was picked up after a crash. Set at the
  // launch or the sweep, before the ledger row that repeats them lands; the declaration
  // carries them so its line says the stamp however late a client attaches. Unset for an
  // ordinary chat.
  caughtUp: boolean | undefined = undefined;
  recovered: boolean | undefined = undefined;
  // The reviewer verdicts delivered to this session's record (./reviews.ts): parsed from
  // a child's report where it landed, each with the child's label and the delivery's
  // stamp. The conversation's, like `outcome`: saved with the session, additive on its
  // file, carried by no fresh conversation (/clear).
  verdicts: RecordedVerdict[] = [];
  // Setting the shell's directory reads the project's instructions again.
  onShellSet: () => void = () => this.refreshProject();
  // Where this conversation's shell commands run — `!command` and the model's
  // run_command share it; `cd` moves it. The conversation's, like the plan: a background
  // run gets its own, /clear resets it.
  shell: ShellState;
  // The AGENTS.md files for the shell's directory (src/assistant/project-
  // instructions.ts): read when the directory is set, put in the system prompt of every
  // request as "## Project instructions". `projectNote`: a note waiting for the turn to
  // end, when the directory moved in the middle of one (the `cd` tool): a note between a
  // turn's rounds would split its message in two.
  project: ProjectInstructions = emptyProject();
  projectNote: string | null = null;
  // The tools the model has loaded (tools on demand, src/assistant/tool-loading.ts).
  // The conversation's, like the plan: its history calls them, so it is saved with the
  // session, kept through /compact, emptied by /clear.
  toolSet: ToolSet = createToolSet();
  // What the provider reported for the last turn: its prompt plus the answer it
  // produced is, to a close approximation, the size of the NEXT request.
  usage: TokenUsage | null = null;
  // Which bulky items go to the model as stubs (src/assistant/recall.ts) — the
  // conversation's, like the plan: decided in batches at the end of a turn, saved with
  // the session, reset by /clear. `recalled` is this turn's, for /context.
  recall: RecallState = createRecallState();
  itemsCache = new WeakMap<ChatMessage[], BulkyItem[]>();
  // What `autoHeldNow` read off each `api` list it has seen: the hold asks the history on
  // every snapshot rebuild, and the list is walked once.
  private holdCache = new WeakMap<ChatMessage[], boolean>();
  // What the host kept of the bulky items of turns past (./recall-kept.ts), derived from
  // the journal and the image store: built once per change of what it is built from —
  // the key `keptRecallItems` composes — never per call.
  keptCache: { key: string; items: BulkyItem[] } | null = null;
  // The MODEL's history, kept apart from the display list the chat draws. That list
  // holds what the person reads (final text + parts/live); this holds what was actually
  // exchanged — tool calls and tool results included — and is what every turn replays.
  // See `apiHistory` for why the display list must never stand in for it.
  api: ChatMessage[] = [];
  // `/compact`'s summary. It rides in the system context of every later turn; a
  // display-only `system` message would be dropped by `send` and lost.
  summary = '';
  prompts: string[] = [];
  autoMode: AutoMode = 'ask';
  // Whether a parent's hold reaches this conversation: set by `startChild` when the parent
  // held a loaded MCP-served skill (or its spec said `hold`), never lifted — the hold can
  // only fall when a conversation's own history drops the skill (`autoHeldNow`).
  heldByParent = false;
  // The skills list the system prompt carries, frozen at the first request (./skill-model.ts,
  // `FrozenSkills`): a later change is one quiet note, never a rewritten prompt. A child
  // keeps it in memory only — a child keeps no state file.
  skillsList: FrozenSkills | null = null;
  // The framed skill bodies a child's start resolved to preload (its agent file's `skills:`
  // and the scope's `skills-list:`, checked and recorded at the start): they ride the
  // child's system prompt after the skills index (`skillsNowOf`). '' — none.
  preloadText = '';
  // The model this conversation's requests carry: its own (a child's role, resolved at
  // the start) or `ai.model`; undefined is the provider's own default.
  model: string | undefined = undefined;
  // The thinking effort this conversation's requests ask for, over the model's own
  // `effort` default (./thinking.ts): `thinkingOverride`'s answer. `/effort` sets it and
  // its `default` clears it back to the model's own; undefined is the model's own. Saved
  // with the session beside `model`, and a fresh conversation (/clear, /new) carries
  // neither.
  effort: string | undefined = undefined;
  // The agent file a child was started from (its journal start lines carry it), and the
  // tool groups it may use besides the core group (null: every group).
  agent: AgentRef | null = null;
  toolGroups: readonly string[] | null = null;
  // The resolved scope a child runs under (its dropped prompt parts and skills mode), copied
  // from its ChildSpec at the start; null — the conversation's own shape, with no scope.
  scope: ResolvedScope | null = null;
  // Images (src/assistant/images.ts): what each `[Image #N]` of this conversation stands
  // for, and the last N given out. The conversation's, like the plan: saved with the
  // session, emptied by /clear. The TEXT decides what a message sends — the tokens in it
  // this map knows — so the field, a queued message, ↑/↓ and the draft need nothing
  // beside their text.
  images = new Map<number, ImageRef>();
  imageSeq = 0;
  // The `data:` URL of an image, once read and found unchanged — built on the way to
  // the provider, never kept in a message or written to disk. Keyed by path + hash.
  imageData = new Map<string, string>();
  // Images already said to be gone, so the note is not repeated with every message;
  // and whether the provider's refusal of an image has been explained.
  imageNoted = new Set<string>();
  imageRefusalSaid = false;
  // The model refs whose unknown provider has been said (`provider "X" is not
  // defined`, the turn's request assembly): one note per ref, never per turn.
  unknownProviderNoted = new Set<string>();

  // ── the running thing
  private busyNow = false;
  // A child's flip is a change of the tree it belongs to (`ask-children-spec.md (agent tree)`).
  get busy(): boolean { return this.busyNow; }
  set busy(on: boolean) {
    if (this.busyNow === on) return;
    this.busyNow = on;
    if (this.parent) this.treeChanged(this.parent);
  }
  // What runs while `busy`: a turn, a `!command`, a `!!command`, a slash command.
  busyKind: BusyKind = 'turn';
  // How the last piece of work ended; null before the first.
  lastEnd: TurnEnd | null = null;
  // The last notice the host said (a failure's line): the screen draws it in the field's
  // place until a later notice replaces it. `seq` lets a client tell a repeat from a new
  // one when the same words are said twice.
  lastNotice: { text: string; level: 'error'; seq: number } | null = null;
  private noticeSeq = 0;
  inTurn = false;
  // Which turn a view belongs to — groups never span two. Never reset: it belongs to
  // the chat's whole history, and a conversation that replaces another in the chat
  // counts on from it.
  turn = 0;
  // Where each of the last HEAVY_KEEP_TURNS + 1 turns began in `api` — the heavy window's
  // cut (`shedHeavy`). The conversation's own, like the turn counter; a history read from
  // a file is cut by the save's own turn rule instead (./heavy-window.ts).
  apiStarts: number[] = [];
  abort: AbortController | null = null;
  // A terminal's `!!` the brain is holding busy while its program runs: its command, the
  // world it was handed, and the abort `stop` reaches. One at a time.
  interactiveRun: InteractiveRun | null = null;
  // Which key stopped the running turn or `!command`: '' for Esc (and for a reset that
  // aborts it), the cap otherwise (`^c`) — the quiet line under the answer and a
  // command's outcome say `stopped (^c)`. Cleared when one starts.
  stopKey = '';
  toolLabel = '';
  // What the model is doing when no tool runs: 'writing' only while its text
  // arrives; before the first token, while it reasons, and between tools (it is
  // working out the next call) it is 'thinking'.
  phase: 'thinking' | 'writing' = 'thinking';
  verb = '';
  // Tool calls in this turn (for the status line).
  toolCount = 0;
  turnStartedAt = 0;
  segmentStartedAt = 0;
  turnTokens = 0;
  // The turn's sum of `cachedTokens` alone, across every round — kept on the answer's
  // message as `cached` (never drawn on the status line: it is the session's record of
  // the turn's cache hits, not a live figure). A round that reported nothing adds nothing.
  turnCached = 0;
  // The same sum in the ledger's four disjoint buckets (usage-ledger.ts),
  // accumulated per round and reset with the turn — what the journal's `end`
  // row carries as `usage`.
  turnUsageSplits: UsageSplit[] = [];
  content = '';
  // The last turn ended with reasoning and no final text.
  emptyAnswer = false;
  continueOffer = false;
  // Whether the round being streamed carries a tool call — heard the moment its first
  // fragment arrives (`onRoundKind`), and from then on its text is a step, not the answer.
  // Never read inside a `setRows` updater: every updater is a pure function of the list;
  // what it needs to know is read when the callback fires, and handed to it.
  roundTools = false;
  // The text and the reasoning of the round being streamed, for a turn cut off before
  // the round ends and for the closing line of a subagent stopped mid-round.
  roundText = '';
  roundReasoning = '';
  liveBuf = new Map<string, ViewRecord>();
  liveSeen = new Set<string>();
  liveTimer: ReturnType<typeof setTimeout> | null = null;
  confirm: { name: string; args: string; input?: string; resolve: (ok: boolean, by?: 'person' | 'stop' | 'reset' | 'dismiss') => void } | null = null;   // a write's y/n, or the settings guard's (`name: 'config'`)
  question: { state: AskState; identity: AskIdentity; resolve: (done: AskState) => void } | null = null;
  // The agent file's reaction policy: the rules it states for the run's y/n and question
  // pauses. Empty — no rule answers, and every ask is the mode's and the person's.
  reaction = new ReactionPolicy();
  // The question this task or subagent put to the conversation that started it, until it
  // is answered (`ask_parent`): one at a time. It counts as a wait, as a y/n does.
  parentAsk: (ChildQuestion & { resolve: (answer: string) => void }) | null = null;
  // The questions of children that landed in this conversation's history and have not been
  // answered: the turn that read them ends them with no answer.
  readAsks: string[] = [];
  // The `/btw` aside (src/assistant/btw.ts): how many asks run now — the footer's `‡`
  // spin reads it — and the exchange its dialog shows (one at a time), null with no
  // dialog up.
  btwPending = 0;
  btwDialog: { btwId: string; question: string; answer: string; duration: number } | null = null;
  // The two rows of each `dialog`-mode aside and the row count its ask saw, by its id:
  // the pair `chat` mode enters in `messages` (the cut on its question row climbs the
  // model's history), kept out of them here and read only by `btwFork` while the dialog
  // showing that id is up. An exchange goes from here when its dialog is replaced or
  // closed — a dialog already gone cannot be forked from, its state is gone.
  btwDialogRows = new Map<string, { question: ChatMsg; answer: ChatMsg; rowsAt: number }>();
  // The `/btw` asks that run now, by id (`BtwAsk`): what `close` interrupts and what an
  // ask's settle takes away.
  private readonly btwAsks = new Map<string, BtwAsk>();

  // ── what waits
  queue: Queued[] = [];
  // Whether ⇥ holds the person's own queued messages to the turn's end. ONE flag over
  // the queue, never a field of a line: every own message waits while it stands — one
  // typed while held with the rest. It is set only by ⇥ (`toggleHold`), and every change
  // that leaves no own item queued resets it; `enqueue` never touches it, so a message
  // typed into an empty queue is always non-held. An authored item (`by`) is outside the
  // flag: it never waits because of it.
  held = false;
  // What waits to land: each item's text, and whether it is quiet — it starts no
  // follow-up turn (a stopped child's row).
  // `nonce`: made once when the item lands in the inbox, so its frame never changes.
  inbox: Array<InboxItem & { nonce: string }> = [];
  inboxTimer: ReturnType<typeof setInterval> | null = null;
  // A plugin's news said while a turn runs waits for the turn's end (`note` on the
  // store, bound to `services.chatNote` by the App).
  laterNotes: string[] = [];
  // The settings-file guard's run in progress: one at a time.
  configAsk: Promise<void> | null = null;
  // The missing memory record was said (once while it is missing) — once for every
  // conversation of the host that made it, through `deps.said`.
  private ownSaid = { memoryMissing: false, configAsking: new Map<string, Conversation>() };
  get memoryMissingSaid(): boolean { return (this.deps.said ?? this.ownSaid).memoryMissing; }
  set memoryMissingSaid(v: boolean) { (this.deps.said ?? this.ownSaid).memoryMissing = v; }
  // The missing-record note is already in this conversation's own rows.
  private memoryNoteHere = false;
  // Which conversation asks about which settings file: shared by a host's conversations.
  get configAskers(): Map<string, Conversation> { return (this.deps.said ?? this.ownSaid).configAsking; }

  // ── the session
  sessionId = '';
  createdAt = '';
  // The session's title: fixed at its first save from the first line the person wrote
  // (`sessionTitle`), so it never drifts as the oldest messages are trimmed; `/title`
  // sets it. '' — not decided yet.
  title = '';
  sessionProject: string | null = null;
  homes = new Map<string, string>();
  // When the session's last answer or background result came, and when the chat last
  // showed the session's end — the picker's `done` is one after that (sessions.ts,
  // `unseenAnswer`). '' — never.
  answeredAt = '';
  seenAt = '';
  saveTimer: ReturnType<typeof setTimeout> | null = null;
  // The fingerprint (rev + mtimeMs + size) last read or written for the session this
  // conversation holds — what a save compares the disk against before overwriting it
  // (sessions.ts, "sessionFingerprint").
  fingerprint: SessionFingerprint = NO_FILE;
  journalBuf: JournalEvent[] = [];
  journalImport: Record<string, unknown>[] | null = null;
  // A fork continues the conversation under a new id: whatever was still writing to the
  // session left — a turn in flight, a `!command`, a background task — goes on in the
  // fork's journal, never in the parent's, which someone else is writing now. `/fork`,
  // the fork the person asks for, needs no such map: the branch is the copy under the
  // new id and the work goes on where it ran. `/clear` and `/new` are not forks: what
  // ran before them stays in the session it ran in.
  forkedTo = new Map<string, string>();

  // The chat has left this conversation for good (`close`): a turn or a `!command` still
  // running from it writes into it alone, and it draws nothing more.
  private isClosed = false;
  get closed(): boolean { return this.isClosed; }
  // Why it was closed; null while open.
  closeReason: CloseReason | null = null;

  // `carry` — what a conversation that replaces another in the chat takes over from it:
  // the ↑/↓ history (the same array), the turn counter, the last verb, the list as the
  // chat last drew it (until the chat draws this one). `policy` — who answers a write's
  // y/n, `ask` unless said. `kind` — `session` unless said.
  constructor(deps: ConversationDeps, carry: { prompts?: string[]; turn?: number; verb?: string; drawnRows?: ChatMsg[] | null; policy?: ConfirmPolicy; kind?: ConversationKind; scope?: ResolvedScope } = {}) {
    this.deps = deps;
    // A session started under a scope wears that scope's leash (`scopePolicyOf`): `deny`
    // declines every write, `allow` runs the writes the auto mode with shell.autoRun
    // answers (each said on the log), anything else asks the person. The scope's `auto`
    // is set below, never past `agents.maxAuto`.
    const scope = carry.scope ?? null;
    this.policy = carry.policy ?? scopePolicyOf(scope, (line) => deps.pushLog(line));
    this.kind = carry.kind ?? 'session';
    if (scope) {
      this.scope = scope;
      // The scope's `model:` is a model ref: a class resolves within the conversation's
      // provider, a `<provider>/<id>` ref against the provider it names. A ref that
      // resolves to nothing leaves the model the chat's own, as an unresolved ref does
      // anywhere else.
      if (scope.model) {
        const resolved = resolveModelRef(deps.config().ai, parseModelRef(scope.model), this.providerOf());
        if (resolved.model) this.model = resolved.model;
      }
      // The scope's own `auto:` as the session opens — never above `agents.maxAuto`.
      if (scope.auto) this.autoMode = agentLeash(scope.auto, deps.config());
    }
    // Cannot ask ⇒ declines, by construction: a run with nobody to answer is never handed
    // a y/n that nobody will ever settle.
    if (this.policy.kind === 'ask' && deps.canAsk === false) {
      throw new Error('a conversation with nobody to ask cannot have the policy "ask" — give it "none"');
    }
    this.shell = createShellState(() => deps.config(), null, () => this.onShellSet());
    if (carry.prompts) this.prompts = carry.prompts;
    if (carry.turn) this.turn = carry.turn;
    if (carry.verb) this.verb = carry.verb;
    if (carry.drawnRows !== undefined) this.drawnRows = carry.drawnRows;
  }

  // A new conversation as a driver starts one: its kind and policy said, and — as the
  // chat does when it mounts — the project's instructions read for the shell's start
  // directory, since making a shell does not read them.
  static fresh(deps: ConversationDeps, init: { kind: ConversationKind; policy: ConfirmPolicy }): Conversation {
    const c = new Conversation(deps, init);
    c.refreshProject();
    return c;
  }

  // A saved session opened into a conversation of its own. The caller took `fingerprint`
  // before it read `session`, and holds the session's lock (`applySession`'s order); the
  // shell's saved directory reads the project's instructions again.
  static restore(deps: ConversationDeps, session: Session, fingerprint: SessionFingerprint, dir: string, init: { policy: ConfirmPolicy } = { policy: { kind: 'ask' } }): Conversation {
    const c = new Conversation(deps, { kind: 'session', policy: init.policy });
    c.applySession(session, fingerprint, dir);
    return c;
  }

  // ── what the chat draws (`getSnapshot`)
  messages: ChatMsg[] = [];
  // The list as the chat last drew it; null: no chat reports one.
  drawnRows: ChatMsg[] | null = null;
  busyDrawn = false;
  confirmDrawn: PendingConfirm | null = null;
  questionDrawn: AskState | null = null;
  queuedDrawn: Queued[] = [];
  // The waiting inbox items as the chat last drew them (`inboxDrawnRows`), mirrored the
  // way `queuedDrawn` mirrors the queue: the strip reads the drawn copy, never the live
  // inbox an item leaves the moment the model reads it.
  inboxDrawn: InboxDrawn[] = [];
  private version = 0;
  private snap: ConversationSnapshot | null = null;
  private listeners = new Set<() => void>();
  private tellSoon = false;
  // Which deferred telling is the armed one: a telling at once disarms the one waiting.
  private tellGen = 0;

  // For `useSyncExternalStore`. Fields, not methods: the chat hands React the same two
  // functions on every render, so React does not subscribe again.
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getSnapshot = (): ConversationSnapshot => {
    if (this.snap?.version !== this.version) {
      this.snap = {
        version: this.version, key: this.key, kind: this.kind,
        messages: this.messages,
        // The kind is read live, not drawn: a chat that draws it must write it through `draw`.
        busy: this.busyDrawn ? this.busyKind : null,
        activity: { label: this.toolLabel, phase: this.phase, verb: this.verb, toolCount: this.toolCount, turnTokens: this.turnTokens },
        pendingConfirm: this.confirmDrawn, pendingQuestion: this.questionDrawn,
        queued: this.queuedDrawn, inboxDrawn: this.inboxDrawnReadonly(), autoMode: this.autoMode,
        autoHeld: this.autoHeldNow(),
        continueOffer: this.continueOffer, emptyAnswer: this.emptyAnswer,
        ...(this.scope ? { scope: this.scope } : {}),
      };
    }
    return this.snap;
  };
  // A change the chat draws. The snapshot moves at once; when the subscribers hear of it
  // depends on when it happens. The chat's React root is concurrent, and React renders a
  // store's change as urgent work, before the next await resumes — where a state change
  // made outside a key handler waits for the scheduler's next task, run from
  // `setImmediate`, together with every other change made meanwhile. So:
  // - Outside a turn, and for what the person must see as it happens (the busy mark, the
  //   y/n, the question, the queue, the auto mode), the subscribers are told at once;
  //   whatever still waits to be told goes with it.
  // - While a turn runs, they are told once per macrotask: a stream's deltas draw once
  //   per network read, not once per delta. The telling waits two `setImmediate` steps,
  //   behind any task React's scheduler queued in the same turn of the event loop (the
  //   chat's ticker, the App's notify): that task's render reads this snapshot, and the
  //   telling then finds nothing new to draw — told first, the two would draw twice.
  // A write that changes nothing tells nobody, as React skips a state set to the value
  // it holds.
  private changed(now = false): void {
    this.version += 1;
    if (now || !this.inTurn) { this.tell(); return; }
    if (this.tellSoon) return;
    this.tellSoon = true;
    const g = ++this.tellGen;
    setImmediate(() => setImmediate(() => { if (this.tellSoon && g === this.tellGen) this.tell(); }));
  }
  private tell(): void {
    this.tellSoon = false;
    // The listeners are the host's (the chat's store subscription): what they draw is
    // nobody's work (src/runtime/background-work.ts).
    outsideWork(() => { for (const listener of [...this.listeners]) listener(); });
  }
  private draw<K extends Drawn>(key: K, value: Conversation[K], now = false): void {
    if (Object.is(this[key], value)) return;
    (this as Conversation)[key] = value;
    this.changed(now);
  }
  setRows(next: ChatMsg[] | ((cur: ChatMsg[]) => ChatMsg[])): void {
    const list = typeof next === 'function' ? next(this.messages) : next;
    if (list === this.messages) return;
    this.messages = list;
    this.changed();
  }
  setBusyDrawn(on: boolean): void { this.draw('busyDrawn', on, true); }
  // An ask parks with its identity: the client presents it back so a late answer cannot
  // settle another ask — or one that is gone. A request that arrives without one is
  // stamped here, its `at` read off that same identity — one name and one clock.
  drawConfirm(p: PendingConfirm | null): void {
    const stamp = p ? (p.identity ? { identity: p.identity, at: askTime(p.identity) } : newAskStamp()) : null;
    this.draw('confirmDrawn', p && stamp ? { ...p, ...stamp } : p, true);
  }
  drawQuestion(q: AskState | null): void {
    this.draw('questionDrawn', q && !q.identity ? { ...q, identity: newAskIdentity() } : q, true);
  }
  get status(): ConversationStatus {
    if (this.confirm || this.question || this.parentAsk) return 'waiting';
    if (this.busy) return 'working';
    return unseenAnswer(this.messages, this.answeredAt, this.seenAt) ? 'done' : 'idle';
  }

  // ── the chat that draws it
  // The chat's own view of this conversation (a host that draws it directly), else the
  // screen's claim through the `show` verb's `end` word: whether the end is on screen now
  // (`shows`). A screen that leaves or covers the conversation retracts the claim.
  port: ViewPort | null = null;
  claimedEnd = false;
  // The draft as the port last had it, for a save made while no port is attached
  // (`snapshotSession`).
  keptDraft = '';
  private handlers = new Map<string, Set<(ev: ConversationEvent) => void>>();

  on<T extends ConversationEvent['type']>(type: T, fn: (ev: Extract<ConversationEvent, { type: T }>) => void): () => void {
    let set = this.handlers.get(type);
    if (!set) this.handlers.set(type, (set = new Set()));
    const f = fn as (ev: ConversationEvent) => void;
    set.add(f);
    return () => { set!.delete(f); };
  }
  // The handlers are the host's (the chat's view, the registry): they run as nobody's
  // work, like the listeners `tell` calls.
  emit(ev: ConversationEvent): void {
    if (ev.type === 'notice') this.lastNotice = { text: ev.text, level: ev.level, seq: ++this.noticeSeq };
    outsideWork(() => { for (const fn of [...(this.handlers.get(ev.type) ?? [])]) fn(ev); });
    if ((ev.type === 'confirm' || ev.type === 'ask-parent') && this.parent) this.askedUp();
  }
  // The `tree` events held back: one window per root, 200 ms long, in which the conversations
  // whose latest step changed are remembered, each once, and told at its end (`treeChanged`).
  private treeHold: { timer: ReturnType<typeof setTimeout>; held: Set<Conversation> } | null = null;
  // Something below `from` (a conversation and the ones above it) changed what the live
  // children show: every one of them hears `tree`, and the host redraws through the root's
  // `notify`. The ancestors are read from `parent` when they are told, as `askedUp` reads
  // them. A change of the latest step is `held`: the first goes at once, the rest of a
  // 200 ms window are remembered by conversation and told at its end, each of them and its
  // ancestors once, the root's `notify` once. A closed root hears nothing and holds no timer.
  private treeChanged(from: Conversation | null, held = false): void {
    if (!from) return;
    let root: Conversation = from;
    while (root.parent) root = root.parent;
    if (root.closed) return;
    if (held) {
      if (root.treeHold) { root.treeHold.held.add(from); return; }
      root.armTreeHold();
    }
    root.tellTree([from]);
  }
  // Opens a window on this root; its end tells what was held and opens the next one.
  private armTreeHold(): void {
    const hold = { timer: setTimeout(() => {
      this.treeHold = null;
      const held = [...hold.held];
      if (held.length && !this.closed) { this.armTreeHold(); this.tellTree(held); }
    }, TREE_HOLD_MS), held: new Set<Conversation>() };
    this.treeHold = hold;
  }
  // Each of `from` and every conversation above it hears `tree` once; the root redraws once.
  private tellTree(from: readonly Conversation[]): void {
    const told = new Set<Conversation>();
    for (const f of from) for (let a: Conversation | null = f; a; a = a.parent) if (!told.has(a)) { told.add(a); a.emit({ type: 'tree' }); }
    this.deps.notify();
  }
  // A child's y/n or question to its parent was parked or answered: every conversation above it hears `asking`, and
  // the host redraws through the root's `notify` (a child's own is silent). The ancestors
  // are read now, from `parent`, so a child handed up to the session reports to it.
  private askedUp(): void {
    let root: Conversation = this;
    for (let a = this.parent; a; a = a.parent) { a.emit({ type: 'asking' }); a.emit({ type: 'tree' }); root = a; }
    root.deps.notify();
  }
  // The y/n this conversation shows the person: its own first (`path` empty), else the
  // oldest parked anywhere below it, with the labels from the first child down to the
  // conversation that owns it. null with none.
  offered(): Offered | null {
    if (this.confirmDrawn) return { kind: 'confirm', request: this.confirmDrawn, owner: this, path: [] };
    return this.oldestBelow(this, null);
  }
  // The oldest y/n or person-routed question below `from`, restricted to `node` and what is
  // below it when given. The two are ordered by when they were parked.
  private oldestBelow(from: Conversation, node: Conversation | null): Offered | null {
    let best: Offered | null = null;
    const take = (o: Offered): void => { if (!best || o.request.at < best.request.at) best = o; };
    const walk = (c: Conversation, path: string[], inside: boolean): void => {
      for (const child of c.children) {
        const at = [...path, child.label];
        const within = inside || node === null || child === node;
        if (within) {
          if (child.confirmDrawn) take({ kind: 'confirm', request: child.confirmDrawn, owner: child, path: at });
          else if (child.parentAsk && parentAskDestination(child) === 'person') take({ kind: 'ask', request: child.parentAsk, owner: child, path: at });
        }
        walk(child, at, within);
      }
    };
    walk(from, [], false);
    return best;
  }
  // The oldest y/n or question parked in `node` or in a conversation below it, `path`
  // counted from this conversation (so the labels are whole, as `offered` gives them). null
  // with none, and for a node that is not below this conversation. The conversation's own
  // y/n is not within a child.
  offeredWithin(node: Conversation): Offered | null {
    if (node === this) return this.offered();
    return this.oldestBelow(this, node);
  }
  // The oldest question to its parent that waits for the PERSON in a conversation below this
  // one (a question routed to a model does not), with the label of the child that asked.
  // null with none.
  askedBelow(): { label: string; ask: ParentAskInfo } | null {
    let best: { label: string; ask: ParentAskInfo } | null = null;
    const walk = (c: Conversation): void => {
      for (const child of c.children) {
        const a = child.parentAsk;
        if (a && parentAskDestination(child) === 'person' && (!best || a.at < best.ask.at)) best = { label: child.label, ask: { id: a.id, text: a.text, at: a.at, identity: a.identity } };
        walk(child);
      }
    };
    walk(this);
    return best;
  }
  // Something below this conversation waits for the person: for a y/n, or for the answer to
  // a question to its parent (one routed to a model waits for that model).
  get subtreeWaiting(): boolean {
    for (const c of this.children) if (c.confirm || (c.parentAsk && parentAskDestination(c) === 'person') || c.subtreeWaiting) return true;
    return false;
  }
  // Records the port; the end is seen when the port shows it.
  attach(port: ViewPort): void { this.port = port; this.keptDraft = ''; this.markSeen(); }
  detach(port: ViewPort): void {
    if (this.port !== port) return;
    this.keptDraft = port.draft();
    this.port = null;
  }
  // A screen draws it: the view's port, or the screen pointer a client moved to it (the
  // App reads a handle, so a session on screen may have no port here at all).
  get attached(): boolean { return this.port !== null || this.deps.current?.() === this; }
  // The attached port's `showsEnd()`, else what the screen claimed through `show`; false
  // with neither — what lands then stays unread.
  shows(): boolean { return this.port?.showsEnd() ?? this.claimedEnd; }
  // The list as the chat last drew it, or `messages` when none was drawn. A save and the
  // notes read `currentRows`, which asks this only while a port draws the conversation.
  rows(): ChatMsg[] { return this.drawnRows ?? this.messages; }

  // One model call's row lands in the root session's usage home (usage-recorder.ts):
  // the home the root's journal lives in, the child's own id as `sessionId` (the
  // subagent's when this is one), the root's as `rootSessionId`. Null without a home.
  usageRadius(source: 'turn' | 'btw' | 'compact' | 'plugin' | 'task' | 'subagent'): UsageRadius | null {
    let root: Conversation = this;
    while (root.parent) root = root.parent;
    const home = this.homes.get(root.sessionId);
    return home ? { home, sessionId: this.subJournalId ?? this.sessionId, rootSessionId: root.sessionId, source } : null;
  }

  // `/usage` body: `export` copies-day-model, `all` widens to every home,
  // `days:N` / `since:` cut the rows at a wall clock. No timer, no sweeper. The words are
  // the command's own home (src/assistant/usage-command.ts) — the same body the daemon's
  // `usage` verb carries to a face, its sentences and tables one assembly.
  usageBlock(arg: string): string {
    const args = usageArgs(arg);
    let root: Conversation = this;
    while (root.parent) root = root.parent;
    const dir = this.deps.sessionsDir();
    if (!dir) return usageNoHome;
    const home = this.homes.get(root.sessionId);
    if (!home && !args.all) return usageNoHome;
    const homes = args.all ? usageHomes(dir) : [home!];
    for (const h of homes) backfillHome(h, dir);
    let rows = usageRows(homes);
    if (args.cutoff) rows = rows.filter((r) => r.at >= args.cutoff!);
    const view = usageReport(rows);
    const mine = rows.filter((r) => r.sessionId === (this.subJournalId ?? this.sessionId));
    return usageBody({
      view,
      args,
      mine,
      used: this.contextReading().used,
    });
  }
  // The list as it stands for a save and for the notes' "said once" check: as the chat
  // last drew it while a port draws it; with none (a conversation kept loaded without a
  // view), its own `messages`, since the drawn list stopped when its port left and lacks
  // what landed since.
  currentRows(): ChatMsg[] { return this.port ? this.rows() : this.messages; }

  // The last answer in the list (`lastAnswerOf`). '' when no answer has text.
  lastAnswer(): string { return lastAnswerOf(this.messages); }

  // The conversation ends: /clear closes it, a session the chat left is put away
  // (`'park'`, by the registry's `park` — at once, or when its last task ends), a task
  // that ends is parked too, a parent's stop closes a task (`'parent'`), an exit closes
  // everything. What runs is stopped for /clear, a stop by the parent, and a task's exit
  // (its turn must not go on calling tools after its journal says it stopped; a
  // session's own turn ends with the process): a pending y/n is declined `by: 'reset'`,
  // a question dismissed; a session left while it works is kept by the registry and
  // closed only once it is quiescent. The tasks it started are stopped only by /clear
  // and by a stop from its own parent (`stopChildren`); a task that ends hands the ones
  // still live to its parent (`handChildrenUp`); a park of a session leaves its sleeping
  // children with it — saved under its state file and rebuilt at the next open
  // (./conversation-session.ts) — and an exit leaves the rest running. Work still in flight afterwards writes its journal
  // lines where it happened and nothing else: the object draws nothing more (no
  // listeners), saves nothing (`persist`, `save`) and holds no timer. The save and the
  // lock's release come first, from whoever closes it: the chat for /clear, the
  // registry's `park` for a session left.
  close(reason: CloseReason, by: StoppedBy = 'clear', ended: 'stopped' | 'closed' = 'stopped'): void {
    if (this.isClosed) return;
    this.closeReason = reason;
    // A `/btw` ask still running is interrupted with the conversation: its request is
    // aborted and the pair lands at once (`endBtw`) — the error row in `chat` mode, the
    // exchange gone in `dialog` mode — its `btw` journal line carrying the error. No
    // pair anywhere stays `live` behind a close.
    for (const [id, ask] of [...this.btwAsks]) {
      ask.abort.abort(new Error(BTW_CLOSED_ERROR));
      this.endBtw(id, { text: '', error: BTW_CLOSED_ERROR });
    }
    // The questions asked of it get no answer; a clear or a stop of its parent stops the
    // children that asked, which says so itself, and an exit leaves them as a pending y/n is left.
    if (reason !== 'clear' && reason !== 'parent' && reason !== 'exit') this.settleAsksTo(this);
    if (reason === 'clear') { this.ended = []; this.endedJobs = []; this.unreadJobs.clear(); this.landedEnds.clear(); }
    // The children it started are stopped and a pending y/n declined first, so their
    // closing lines precede this conversation's own closing `end`. `ended` says how the
    // subtree's end lines read: `stopped` (the force paths), `closed` (the `close` verb —
    // an end, never read as the pause a stop leaves).
    if (reason === 'clear' || reason === 'parent') this.stopChildren(by, ended);
    else if (reason === 'park' && this.parent) this.handChildrenUp();
    // Its background shells end with it: SIGTERM then SIGKILL for a clear or a stop, SIGKILL
    // at once for an exit (nothing waits for a grace period there). A subagent that ends on
    // its own kills the ones still running too (`parent`): a job outlives no conversation.
    if (reason === 'clear' || reason === 'parent') this.killJobs(by);
    else if (reason === 'exit') for (const j of [...this.jobs.values()]) j.killNow('exit');
    else if (reason === 'park' && this.parent) this.killJobs('parent');
    if (reason === 'clear' || reason === 'parent' || (reason === 'exit' && this.parent)) {
      this.abort?.abort();
      this.abort = null;
      // At the exit a pending y/n is left as it is, as a session's is.
      if (this.confirm && reason !== 'exit') this.answerConfirm(false, 'reset');
      if (this.parentAsk && reason !== 'exit') this.answerParentAsk('', 'reset');
    }
    // A child stopped with its conversation says so in its session's journal, which its
    // own filtered route would not carry.
    if (reason === 'parent') this.journalStopped(by, ended);
    this.dismissQuestion();
    this.isClosed = true;
    if (this.liveTimer) { clearTimeout(this.liveTimer); this.liveTimer = null; }
    this.liveBuf.clear();
    this.liveSeen.clear();
    if (this.treeHold) { clearTimeout(this.treeHold.timer); this.treeHold = null; }
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    this.clearInbox();
    this.inbox = [];
    this.queue = [];
    this.projectNote = null; // a note held for a turn's end described the conversation left
    this.emit({ type: 'closed', reason });
    this.handlers.clear();
    this.listeners.clear();
    this.port = null;
  }

  // The line a child that ends without finishing leaves in its parent's journal, through
  // its route's `raw`: a task's `task-end`, a subagent's `subagent` end. `by` is what
  // ended it: `clear` (its session was cleared), `exit`, `person` (the person stopped it,
  // or the child it was closed with), or `model`. `word` is how it ended: `stopped` (a
  // forced end — the subtree that stopped with it) or `closed` (the `close` verb: an
  // end, nothing reaches it afterwards). A pause writes its own row where its run
  // settles (`run`/`again`), carrying `asleep` so the export words the sleeper right.
  journalStopped(by: StoppedBy, word: 'stopped' | 'closed' = 'stopped'): void {
    if (this.kind === 'subagent') {
      this.journalRoute?.about({ t: 'subagent', label: this.label, by: this.spawnedBy ?? 'model', event: 'end', outcome: word, ...(this.subJournalId ? { id: this.subJournalId } : {}), stoppedBy: by });
      if (this.subJournalId) closeOwnFile(this, by);
    } else this.journalRoute?.about({ t: 'task-end', task: this.label, outcome: word, by });
  }

  // The children whose result came in here, oldest first (at most twenty).
  get endedChildren(): readonly EndedChild[] { return this.ended; }
  // The children still counted, as a listing reads them: working, waiting for the person's
  // answer, queued for a slot, or delayed until a time.
  runningChildren(): RunningChild[] {
    return [...this.children].map((c): RunningChild => {
      const s = this.childState(c);
      return { key: c.key, label: c.label, kind: c.kind as RunningChild['kind'], ...s };
    });
  }
  // What a child of this conversation is doing: the one rule the listing and the tree share.
  private childState(c: Conversation): Pick<RunningChild, 'status' | 'startedAt' | 'until' | 'answered' | 'resting' | 'failed'> {
    const delayed = this.childTimers.has(c);
    return {
      status: delayed ? 'delayed' : c.confirm ? 'waiting' : c.parentAsk ? 'asks' : c.busy ? 'working' : c.idle ? 'idle' : 'queued',
      startedAt: c.busy ? c.turnStartedAt : null,
      until: delayed ? c.delayedUntil : null,
      ...(c.idle && c.answerPending ? { answered: true } : {}),
      ...(c.idle && c.lastRunAnswered ? { resting: true } : {}),
      ...(c.idle && c.lastRunFailed ? { failed: true } : {}),
    };
  }
  // The live descendants, depth first, the children of each in the order they started.
  tree(): TreeNode[] {
    const out: TreeNode[] = [];
    const walk = (c: Conversation, depth: number): number => {
      let count = 0;
      for (const child of c.children) {
        const s = c.childState(child);
        const node: TreeNode = {
          key: child.key, label: child.label, kind: child.kind as TreeNode['kind'], depth, status: s.status,
          latest: s.status === 'working' ? child.toolLabel || child.verb : '', startedAt: s.startedAt, until: s.until, below: 0,
          ...(s.answered ? { answered: true } : {}),
          ...(s.resting ? { resting: true } : {}),
          ...(s.failed ? { failed: true } : {}),
          // The flag the work strip reads: a request the PERSON can answer, in this node
          // or below it, even when the watch's draw budget leaves the node out.
          ...(this.offeredWithin(child) ? { asks: true } : {}),
          ...(child.model ? { model: child.model } : {}),
        };
        out.push(node);
        node.below = walk(child, depth + 1);
        count += 1 + node.below;
      }
      for (const job of c.shellRows()) {
        out.push(c.jobNode(job, depth));
        count += 1;
      }
      return count;
    };
    walk(this, 1);
    return out;
  }
  // The jobs this conversation draws in the tree, in the order they started: the ones that
  // run (and have been kept), then the ended ones nobody has opened.
  private shellRows(): ShellJob[] {
    const out = [...this.jobs.values()].filter((j) => this.shownJobSet.has(j));
    for (const j of this.endedJobs) if (this.unreadJobs.has(j.id)) out.push(j);
    return out.sort((a, b) => a.startedAt - b.startedAt);
  }
  private jobNode(job: ShellJob, depth: number): TreeNode {
    const running = job.running;
    return {
      key: `job:${job.id}`, label: job.id, kind: 'shell', depth, status: running ? 'working' : 'idle', latest: '',
      startedAt: job.startedAt, until: null, below: 0, ...(running ? {} : { answered: true }),
      shell: { id: job.id, command: job.command, state: job.statusText, running, ms: job.ms, lines: job.lines },
    };
  }
  // The job a tree key names, with the conversation that holds it, else null.
  jobByKey(key: string): { job: ShellJob; owner: Conversation } | null {
    for (const j of this.shellRows()) if (`job:${j.id}` === key) return { job: j, owner: this };
    for (const child of this.children) {
      const found = child.jobByKey(key);
      if (found) return found;
    }
    return null;
  }
  // The background shells the work picker lists — the SAME set the tree draws, so
  // `BrainClient.jobs` and the picker cannot drift: the kept jobs that run and the ends
  // nobody has opened yet, across this conversation's subtree. A model `run_command`
  // probe that never settled into a job is not in it, and an end that has been read
  // leaves (its record stays for `/status`, which lists read ends separately).
  workJobs(): Array<{ job: ShellJob; owner: Conversation }> {
    const out: Array<{ job: ShellJob; owner: Conversation }> = [];
    const walk = (c: Conversation): void => {
      for (const job of c.shellRows()) out.push({ job, owner: c });
      for (const child of c.children) walk(child);
    };
    walk(this);
    return out;
  }
  // The running, shown jobs of this conversation and of every one below it.
  shownJobs(): ShellJob[] {
    const out = [...this.jobs.values()].filter((j) => this.shownJobSet.has(j));
    for (const child of this.children) out.push(...child.shownJobs());
    return out;
  }
  // The person opened an ended job's output: its row leaves the tree.
  readJob(job: ShellJob): void {
    if (this.unreadJobs.delete(job.id)) this.treeChanged(this);
  }
  // A request to the model goes out with the history as it stands: the ends of the model's
  // own jobs that landed in it are read, and their rows leave the tree. An end that has not
  // landed, or landed after the last request, keeps its row.
  endsSent(): void {
    if (!this.landedEnds.size) return;
    let changed = false;
    for (const id of this.landedEnds) if (this.unreadJobs.delete(id)) changed = true;
    this.landedEnds.clear();
    if (changed) this.treeChanged(this);
  }
  // The person ends a job of this conversation (the work strip's `ctrl+d` twice, or
  // `/status`'s `x` answered `y`).
  killJob(job: ShellJob, by: JobKilledBy = 'person'): boolean {
    if (this.jobs.get(job.id) !== job || !job.kill(by)) return false;
    this.endWriters.get(job)?.(by);
    this.treeChanged(this);
    return true;
  }
  // The live descendant with this key, else null.
  nodeByKey(key: string): Conversation | null {
    for (const child of this.children) {
      if (child.key === key) return child;
      const found = child.nodeByKey(key);
      if (found) return found;
    }
    return null;
  }
  private remember(e: EndedChild): void {
    this.ended = [...this.ended, e].slice(-MAX_ENDED);
  }

  // This child and everything it started pause where they stand: every running turn of the
  // subtree is aborted and its run reports once — its partial, as `<label> stopped: …` —
  // and every node sleeps with what it had said; nothing closes. Every descendant whose
  // parent is itself someone's child also leaves, on the journal at the root of the tree,
  // one accounting line — `<label> stopped with <parent> — partial kept: N chars` — so
  // the tree's journal tells each paused node, not one line for the whole subtree. A node
  // already asleep is left as it is, and what waits in its queue rides its next wake.
  // `glyph` names the key (`stop`), `by` who made the stop: the actor the pause's stop
  // lines name. false only for a conversation that has closed.
  stopSubtree(glyph: string, by: StoppedBy = 'person'): boolean {
    if (this.closed) return false;
    // Only a node that actually has a turn to abort or a schedule to leave records who
    // stopped it; a no-op pause leaves `pausedBy` as it was, so a later `run`/`again`
    // report does not attribute an unrelated stop to the wrong actor. `delayedUntil` is
    // no test for this — a delay that has elapsed leaves it set — the leave is: it runs
    // the skip's report at once, so the actor is stamped before it and taken back when
    // there was no schedule to leave at all.
    if (this.canStop()) this.pausedBy = by;
    for (const child of [...this.children]) child.stopSubtree(glyph, by);
    this.killJobs(by);
    if (this.canStop() && this.confirm) this.answerConfirm(false, 'stop');
    if (this.canStop() && this.parentAsk) this.answerParentAsk('', 'stop');
    // A node with no turn to abort sleeps here and its schedule settles at once; one
    // mid-turn sleeps when its aborted run reaches its end (`run`/`again`).
    if (!this.stop(glyph)) {
      // The pause is the last turn end and it did not answer: the node does not rest as
      // delivered — the same ruling the aborted run's postlude applies — so its row shows
      // again and its watch opens from it.
      this.lastRunAnswered = false;
      this.rest();
      const before = this.pausedBy;
      this.pausedBy = by;
      if (!this.leaveSchedule?.()) this.pausedBy = before;
    }
    return true;
  }

  // This conversation and everything it started END together — the `close` verb: the
  // subtree closes, its end lines say `closed`, and nothing reaches it afterwards (a
  // message is refused, a wake never starts). Refused while a turn runs anywhere in the
  // subtree, naming the node that works (`«label» is working — stop it first`) — and the
  // guard reads the whole subtree before the first close, so a grandchild that starts
  // working in the same moment can never leave a half-closed tree. "Runs" spans the
  // run's whole life (`canStop() || inTurn`): a run still unwinding after its abort
  // still owes its kept partial, and a close there refuses until that report has landed.
  // A run too stuck to unwind keeps refusing the close — the person's force paths end
  // it. The one window the guard cannot see is the microtask between a turn's end and
  // its run's report; a pause's report is owed there too (`run`/`again` deliver it) and
  // is never dropped. A child still armed or queued in the schedule never starts behind
  // the close: its timer and its slot go with its `stopChildren`, and a queued message
  // dies with the conversation it waited in — no row, no journal line.
  closeSubtree(by: StoppedBy = 'model'): { closed: true } | { refused: string } {
    const at = (label: string) => label.replace(/[\s\p{Cc}]+/gu, ' ');
    const working = [this, ...this.descendants()].find((n) => n.canStop() || n.inTurn);
    if (working) return { refused: `«${at(working.label)}» is working — stop it first` };
    // One close closes the tree: `stopChildren` closes every descendant with this one.
    this.close('parent', by, 'closed');
    this.release({ node: this.key, label: this.label, kind: this.kind as ChildSpec['kind'], outcome: 'closed' });
    return { closed: true };
  }

  // What a close of this child says beyond the bare end: a FAILED child hands over its
  // last words — the last answer it gave, one line — so the person's toast and the
  // model's close result alike carry what ended with it. '' when this child is not
  // failed-marked or never said anything: the close's own one word stands alone.
  closeWords(): string {
    if (!this.lastRunFailed) return '';
    const said = lastAnswerOf(this.messages).replace(/[\s\p{Cc}]+/gu, ' ').trim();
    if (!said) return '';
    const cut = said.length > LAST_SAID_MAX ? `${said.slice(0, LAST_SAID_MAX - 1).trimEnd()}…` : said;
    return `«${this.label.replace(/[\s\p{Cc}]+/gu, ' ')}» closed — last said: ${redactSecrets(cut)}`;
  }
  // The live descendants of this conversation, depth first, the children of each in the
  // order they started.
  private descendants(): Conversation[] {
    const out: Conversation[] = [];
    for (const child of this.children) { out.push(child); out.push(...child.descendants()); }
    return out;
  }

  // ── a subagent the person started, between its turns
  // Between turns: it has answered and nothing is asked of it. It holds no slot and no
  // timer; it keeps its session loaded.
  get idle(): boolean { return this.staying && this.idleNow && !this.isClosed; }
  // Something this conversation started is at work: a child that is not idle, or an idle
  // one with work of its own below it (a task it started delivers to it).
  get hasWorkingChildren(): boolean {
    if (this.jobs.size) return true;
    for (const c of this.children) if (!c.idle || c.hasWorkingChildren) return true;
    return false;
  }
  // The turn has ended and nothing waits for it: the subagent rests. The registry's park
  // watch hears the change through `children`.
  rest(): void {
    if (this.isClosed || !this.staying) return;
    this.idleNow = true;
    this.parent?.treeChanged(this.parent);
    this.parent?.childrenChanged();
  }
  // A later turn answered: the row says so until the person has read it. The conversations
  // above hear `children`, so a session the chat has left can say it.
  markAnswered(): void {
    if (this.isClosed) return;
    this.answerPending = true;
    this.answerCount++;
    this.changed(true);
    this.parent?.childrenChanged();
  }
  // The live descendants whose later answer nobody has read, nearest first.
  unreadAnswers(): Conversation[] {
    const out: Conversation[] = [];
    for (const c of this.children) {
      if (c.answerPending) out.push(c);
      out.push(...c.unreadAnswers());
    }
    return out;
  }
  // The person reads it (the watch opens on it, or is open when the answer lands).
  seeAnswer(): void {
    if (!this.answerPending) return;
    this.answerPending = false;
    this.parent?.treeChanged(this.parent);
  }
  // The next message that waits for this subagent's turn to end, else null; the queue is
  // filled by `receive` while it works (the person's words, or a parent model's), and a
  // pause leaves it be — what waited rides the next wake and never starts one.
  takeQueued(): Queued | null {
    const next = this.queue.shift();
    if (!next) return null;
    this.syncQueue();
    return next;
  }
  // A message written into this conversation from outside this process. A SESSION takes the
  // person's words: idle → a turn, working → the person's queue (the chat's own ⏎ boundary
  // policy). A voice that is not the person's is refused here — outside data has `post`,
  // whose frame says whose words they are not — and a closed session takes nothing.
  // `started`: it was idle, and a turn begins; `queued`: it works, and the text reaches it
  // at its next boundary; otherwise why it takes nothing. A child takes the person's words
  // as theirs and its parent model's as the model's (`'model'`, delivered `steered` with
  // the frame naming the model as the author — never the person's); a `{ sibling }` writer
  // is another child of that model, whose words arrive under its own frame
  // (`«<label>» says: …`, `frameSteered`) and never read as the person's. Every other
  // voice is outside data and is refused here (`WriteOrigin` keeps its refusals).
  receive(text: string, from: ReceiveFrom | WriteOrigin = 'person'): { sent: 'started' | 'queued' } | { refused: string } {
    const q = text.trim();
    if (!q) return { refused: 'nothing to send' };
    if (this.kind === 'session') {
      if (this.isClosed) return { refused: 'the session has stopped' };
      if (from === 'model-shell') return { refused: 'a model-run process cannot write as the person — post the data instead' };
      if (from !== 'person') return { refused: 'only the person resumes a session — post outside data instead' };
      // The record says which origin wrote, and what happened to the write: a queued one
      // says so, and nothing is written before the queue or the turn has taken it.
      if (this.busy) {
        this.enqueue(q);
        this.noteRow(`asked to resume from outside (origin: ${from}) — queued`);
        return { sent: 'queued' };
      }
      void this.send(q);
      this.noteRow(`asked to resume from outside (origin: ${from})`);
      return { sent: 'started' };
    }
    if (!this.staying) return { refused: `${this.label} takes no messages — only a started child does` };
    if (this.isClosed) return { refused: `${this.label} is closed — it takes no more messages` };
    const sender = typeof from === 'object' && from !== null ? from : null;
    if (!sender && from !== 'person' && from !== 'model') return { refused: 'outside data is posted to a session — a child takes the person\'s words or its parent model\'s' };
    if (from === 'model' && this.spawnedBy !== 'model') return { refused: `the model does not tell ${this.label} — the person started it` };
    // The words go out in their writer's voice: the model's `steered` with the frame naming
    // the model as the author, a sibling's `steered` under its own `«<label>» says: …` —
    // the person's words alone go as their own, with nothing around them.
    const opts = from === 'model' ? { steered: true, origin: 'model' as const } : sender ? { steered: true, from: sender } : undefined;
    if (!this.idleNow) { this.enqueue(q, sender ?? (from === 'model' ? 'model' : 'person')); return { sent: 'queued' }; }
    if (!this.resume) return { refused: `${this.label} cannot start a turn` };
    this.idleNow = false;
    this.parent?.treeChanged(this.parent);
    this.resume(q, opts ? { options: opts } : undefined);
    return { sent: 'started' };
  }

  // Outside data written into a living session from another process: a plugin's post,
  // framed as such (`deliver(pluginItem(…))`, so `frameItem` holds the framing) and never
  // the person's words. One note row in the journal says which origin wrote; a closed
  // session takes nothing.
  post(text: string, origin: WriteOrigin = 'plugin'): { ok: true } | { refused: string } {
    const q = text.trim();
    if (!q) return { refused: 'nothing to post' };
    if (this.isClosed) return { refused: 'the session has stopped' };
    if (origin === 'model-shell') return { refused: 'a model-run process cannot write into a session' };
    if (origin !== 'plugin') return { refused: "outside data is posted by a plugin — resume writes the person's words" };
    this.deliver(pluginItem(q));
    // Only once the inbox has taken it: a refusal leaves no claim of a write.
    this.noteRow(`posted from outside (origin: ${origin})`);
    return { ok: true };
  }
  // The conversation that started this one stops counting it; `ended` is what it remembers.
  private release(ended: EndedChild | null): void {
    const to = this.parent;
    if (!to) return;
    if (ended) to.remember(ended);
    to.children.delete(this);
    to.childTimers.delete(this);
    to.childrenChanged();
    to.treeChanged(to);
  }
  // This conversation's count of children moved: it and every one above it hears `children`
  // (the registry's park watch is on the session).
  private childrenChanged(): void {
    for (let a: Conversation | null = this; a; a = a.parent) a.emit({ type: 'children', count: a.children.size });
  }

  // Every child still counted is stopped (`'parent'`); one still waiting on its delay has
  // its timer cleared and its count disarmed here — a timer that fired was disarmed when
  // it fired, and the run of a task already started frees its own slot. `ended` is the
  // word their end lines say (a close is `closed`, never the pause's `stopped`).
  private stopChildren(by: StoppedBy, ended: 'stopped' | 'closed' = 'stopped'): void {
    if (!this.children.size) return;
    for (const child of [...this.children]) {
      const timer = this.childTimers.get(child);
      if (timer !== undefined) { clearTimeout(timer); this.deps.children?.disarm(timer); }
      child.close('parent', by, ended);
    }
    this.children.clear();
    this.childTimers.clear();
    this.emit({ type: 'children', count: 0 });
    this.treeChanged(this);
  }

  // ── background shells
  // Starts a background shell owned by this conversation, or says why not (the host's
  // limit, or no host support). Its journal lines — `job-start`, `job-out` as it prints,
  // `job-end` — go where this conversation's own go; the end line is written before the
  // group dies at an exit. The job is returned running: the caller adds its own listeners
  // (`onOutput` for a view). Its end goes to the inbox of the conversation that takes
  // results (`deliverJobEnd`).
  // `probe`: the model's `run_command` waits a moment to see whether the command ends by
  // itself. Until `keepJob` the job writes no journal line, shows nowhere and tells no
  // inbox; one that ended meanwhile leaves nothing behind (it was a foreground command).
  startJob(spec: JobSpec, opts: { probe?: boolean } = {}): { job: ShellJob } | { refused: string } {
    const jobs = this.deps.jobs;
    if (!jobs) return { refused: 'background shells are not available here' };
    if (this.isClosed) return { refused: 'this conversation has ended' };
    const started = jobs.start(spec);
    if ('refused' in started) return started;
    const job = started.job;
    job.owner = this;
    this.jobs.set(job.id, job);
    let wired = false;
    let ended = false;
    let journalId = '';
    let out: ReturnType<typeof outputJournal> | null = null;
    // The end line is written once: when the job ends, or — for a kill this conversation
    // asks for (`killJobs`) — at once, so it precedes the closing line of a file the
    // conversation is about to close.
    const writeEnd = (killedBy?: JobKilledBy): void => {
      if (!wired || ended) return;
      ended = true;
      out!.end();
      const s = job.status;
      this.journalTo(journalId, {
        t: 'job-end', id: job.id, ms: job.ms,
        ...(killedBy ? { killed: true, by: killedBy } : s.state === 'killed' ? { killed: true, by: s.by } : { code: s.state === 'exited' ? s.code : null, by: 'self' }),
        ...(job.error ? { error: job.error } : {}),
        ...(job.leftover ? { leftover: true } : {}),
      });
    };
    this.endWriters.set(job, writeEnd);
    const wire = (): void => {
      if (wired) return;
      wired = true;
      // Stamped with the spawn time: a job kept after the settle started then, not now.
      journalId = this.journal({ t: 'job-start', id: job.id, command: spec.command, cwd: tildePath(spec.cwd), by: spec.by, at: new Date(job.startedAt).toISOString() }, { person: spec.by === 'person' });
      const sink = outputJournal((ev) => this.journalTo(journalId, { ...ev, t: 'job-out', id: job.id }));
      out = sink;
      const sofar = job.read(0).text;
      if (sofar) sink.push(sofar);
      job.onOutput((chunk) => { if (!ended) sink.push(chunk); this.treeChanged(this, true); });
      this.shownJobSet.add(job);
      this.childrenChanged();
      this.treeChanged(this);
    };
    this.jobWires.set(job, wire);
    job.onEnd(() => {
      writeEnd();
      (job.owner as Conversation).jobEnded(job, wired);
    });
    if (!opts.probe) wire();
    return { job };
  }
  private readonly jobWires = new WeakMap<ShellJob, () => void>();
  // The model's `run_command` found the job still running after the settle: from here it is
  // a job like any other. false when it ended meanwhile.
  keepJob(job: ShellJob): boolean {
    if (this.isClosed || !job.running || job.killing || this.jobs.get(job.id) !== job) return false;
    this.jobWires.get(job)?.();
    return true;
  }
  // What a tool may do with the background shells of this conversation (`ctx.jobs`).
  jobPort(): JobPort {
    return {
      start: (spec) => this.startJob(spec, { probe: true }),
      keep: (job) => this.keepJob(job),
      find: (id) => this.jobById(id),
      running: () => [...this.jobs.values()],
      ended: () => this.endedJobs,
      kill: (job, by) => {
        if (this.jobs.get(job.id) !== job || !job.kill(by)) return false;
        this.endWriters.get(job)?.(by);
        return true;
      },
    };
  }
  // A job of this conversation ended: its record and buffer move to the ended ones, unless
  // the conversation is closed (a /clear keeps nothing) or the job was never kept (a
  // command that ended within the settle is a foreground result, not a job).
  private jobEnded(job: ShellJob, kept: boolean): void {
    this.jobs.delete(job.id);
    if (!kept) return;
    const by = job.status.state === 'killed' ? job.status.by : null;
    if (!this.isClosed) {
      this.endedJobs = [...this.endedJobs, job].slice(-MAX_ENDED_JOBS);
      // Its row stays until it is read — unless the person ended it themselves. The person
      // reads it by opening it; the model, for a job it started, with the request that
      // carries its end (`endsSent`).
      if (by !== 'person') this.unreadJobs.add(job.id);
      for (const id of [...this.unreadJobs]) if (!this.endedJobs.some((j) => j.id === id)) this.unreadJobs.delete(id);
    }
    this.deliverJobEnd(job);
    this.tellJobEnd(job, by);
    this.childrenChanged();
    this.treeChanged(this);
  }
  // The job ends are told to the person with a toast, whoever started the job and whichever
  // conversation holds it (a left session's too): how it ended and after how long. The ones a
  // closing conversation or the exit causes say nothing. A wake already told it, with the
  // end, in the same toast (`takeInbox`).
  private tellJobEnd(job: ShellJob, by: JobKilledBy | null): void {
    if (by === 'exit' || by === 'clear' || by === 'parent') return;
    if (this.toldWake.delete(job.id)) return;
    try {
      this.deps.showMessage(`${job.id} ${jobHow(job)} after ${formatDuration(job.ms)}`);
      // A wake that comes later (held by a turn) need not say the end again.
      if (job.by === 'model') this.toastedEnd.add(job.id);
    } catch { /* a toast is never fatal */ }
  }
  // The jobs whose wake toast has said their end already (the wake came first), and the
  // model's jobs whose end was toasted before their wake: each is dropped when the other
  // toast would have been the second.
  private readonly toldWake = new Set<string>();
  private readonly toastedEnd = new Set<string>();
  // The end of a job goes to the inbox of the conversation that takes results, framed as
  // data (`frameItem`): the exit code or the kill, how long, the last lines. A kill the
  // person or the model asked for is quiet (a row, no turn), and the ends a closing
  // conversation causes say nothing. Only a job the model started, that ended on its own or
  // by a signal nobody here sent, may wake the model (`takeInbox`).
  private deliverJobEnd(job: ShellJob): void {
    const s = job.status;
    const killedBy = s.state === 'killed' ? s.by : null;
    if (killedBy === 'exit' || killedBy === 'clear' || killedBy === 'parent') return;
    // To the owner itself, never re-routed: the conversation that holds the job is the one
    // that can read and end it. A subagent the person started reads it in its next turn
    // (its wake rule above); one the model started never wakes itself with it — the end
    // lands as rows. The person's toast tells (`tellJobEnd`).
    const to = this;
    const quiet = killedBy !== null && killedBy !== 'signal';
    to.deliver({
      kind: 'result', from: { key: job.id, label: job.id, what: 'shell' }, text: jobEndText(job), quiet,
      wake: job.by === 'model' && (to.kind === 'session' || (to.spawnedBy ?? 'model') === 'person'), job: { id: job.id, command: job.command, lines: job.lines },
    });
  }
  // The last twenty jobs that ended here, oldest first.
  get endedShellJobs(): readonly ShellJob[] { return this.endedJobs; }
  // The shells that ended below this conversation (its own and its children's), the last
  // twenty of each, whose rows are not in the tree (the unread ones are): what `/status`
  // lists as ended.
  endedShellsListed(): ShellJob[] {
    const out = this.endedJobs.filter((j) => !this.unreadJobs.has(j.id));
    for (const child of this.children) out.push(...child.endedShellsListed());
    return out;
  }
  // The ended shell with this id, here or below.
  endedShellById(id: string): { job: ShellJob; owner: Conversation } | null {
    const own = this.endedJobs.find((j) => j.id === id);
    if (own) return { job: own, owner: this };
    for (const child of this.children) { const f = child.endedShellById(id); if (f) return f; }
    return null;
  }
  // A job of this conversation, running or among the ended ones.
  jobById(id: string): ShellJob | undefined {
    return this.jobs.get(id) ?? this.endedJobs.find((j) => j.id === id);
  }
  // Ends every running job: SIGTERM, SIGKILL two seconds later. Each one's end comes when
  // its pipes close.
  killJobs(by: JobKilledBy): void {
    for (const j of [...this.jobs.values()]) {
      if (j.kill(by)) this.endWriters.get(j)?.(by);
    }
  }
  // Writes a job's end line ahead of its end (a kill asked for); set by `startJob`.
  private readonly endWriters = new WeakMap<ShellJob, (killedBy?: JobKilledBy) => void>();
  // A task that ends hands the children still live to its parent: their results go to the
  // nearest session or subagent above, and the parent counts them, so it knows they still run.
  private handChildrenUp(): void {
    const up = this.parent;
    if (!up || !this.children.size) return;
    for (const child of this.children) {
      child.parent = up;
      up.children.add(child);
      const timer = this.childTimers.get(child);
      if (timer !== undefined) up.childTimers.set(child, timer);
    }
    this.children.clear();
    this.childTimers.clear();
    this.emit({ type: 'children', count: 0 });
    up.emit({ type: 'children', count: up.children.size });
    this.treeChanged(up);
  }

  // A fresh conversation's first rows: what the memory keeps across a /clear (said, or
  // the assistant "still knowing" an earlier prompt reads as the reset failing), then —
  // after the list is set, so the note lands in it — the first root's instructions.
  startFresh(): void {
    const l = this.memoryLists();
    const kept = keptAfterClear([...l.project, ...l.global].filter((f) => !f.outside).length);
    if (kept) this.journal({ t: 'row', role: 'note', text: kept });
    this.setRows(kept ? [{ role: 'note', content: kept }] : []);
    // The default directory (the start directory, or the first root when that lies outside
    // every one); the new shell's `told` is empty already.
    this.shell.setCwd(null);
  }

  // ── the session (src/assistant/conversation-session.ts)
  ensureSessionId(): string { return ensureSessionId(this); }
  keepPersonWork(line: string): string { return keepPersonWork(this, line); }
  journal(ev: JournalEvent, opts?: { person?: boolean }): string { return journal(this, ev, opts); }
  journalTo(from: string, ev: JournalEvent): void { journalTo(this, from, ev); }
  journalRows(from: string): JournalEvent[] { return journalRowsTo(this, from); }
  journalRowsWhole(from: string): JournalEvent[] { return journalRowsWholeTo(this, from); }
  journalStamp(from: string): { size: number; mtimeMs: number } | null { return journalStampTo(this, from); }
  journaledChatLLM(from: string) { return journaledChatLLM(this, from); }
  pushNote(content: string): void { pushNote(this, content); }
  save(opts?: { silent?: boolean }): void { writeSession(this, opts); }
  persist(): void { persist(this); }
  markSeen(): void { markSeen(this); }
  markRead(): void { markRead(this); }
  releaseLock(): void { releaseLockOf(this); }
  currentProject(): string | null { return currentProject(this); }
  applySession(s: Session, fingerprint: SessionFingerprint, dir: string): void { applySession(this, s, fingerprint, dir); }

  // A tool's own change to state the READ SIDE carries and no row draws (the plan): the
  // local screen redraws through the services' notify, and every client of this brain
  // hears the conversation move — a daemon's client is pushed a new snapshot with the new
  // plan. The change coalesces as any other does (`changed`), so a turn tells once per
  // macrotask: the plan reaches the clients while the round still runs, not at its commit.
  noticeStateChange(): void { this.changed(); }

  // A change marks the session to be written like any other edit, so a kill right after
  // the key keeps it; `save` false for the opening of a saved session, which has just
  // read the mode from its file.
  setAutoMode(mode: AutoMode, save = true): void {
    if (this.autoMode === mode) return;
    this.draw('autoMode', mode, true);
    if (save) this.persist();
  }

  // Whether a loaded MCP-served skill holds this conversation at ask: a skill its own
  // history holds, or a hold its parent handed it. Read from the history, never from the
  // live finder — a server dropped does not lift it while the skill's text is still in
  // context. Keyed by the `api` array's identity, as `itemsCache` is: a snapshot rebuild
  // asks on every drawn change and walks the history once per list.
  autoHeldNow(): boolean {
    if (this.heldByParent) return true;
    let held = this.holdCache.get(this.api);
    if (held === undefined) {
      held = holdsMcpSkill(loadedSkillIds(this.api));
      this.holdCache.set(this.api, held);
    }
    return held;
  }

  // How this conversation's work ended: `set_outcome`'s declaration, recorded on the
  // session itself. One note row tells the person and the journal; the field rides the
  // session file. The stamp is the conversation's own — a model cannot send a time —
  // and the shape is the conversation's to hold (src/assistant/outcome.ts): one clean
  // line within the cap, or a refusal and nothing recorded. The row is a display choke
  // point like every other: the model's words are redacted before they are drawn.
  setOutcome(o: OutcomeInput): void {
    const made = outcomeInput(o);
    if (typeof made === 'string') throw new Error(made);
    const outcome: Outcome = {
      status: made.status,
      ...(made.artifact ? { artifact: made.artifact } : {}),
      ...(made.summary ? { summary: made.summary } : {}),
      ...(this.caughtUp ? { caughtUp: true } : {}),
      ...(this.recovered ? { recovered: true } : {}),
      at: new Date().toISOString(),
    };
    this.outcome = outcome;
    this.noteRow(redactSecrets(outcomeLine(outcome)));
    this.persist();
    // The declaration announces itself once: the brain's clients hear it as the outcome
    // notification, and the person's alert says the same line. A later declaration is a
    // new announcement — the last one wins on the session, every one is reported.
    this.emit({ type: 'outcome', outcome });
  }

  // ── what runs, as the status line draws it
  setToolLabel(v: string): void {
    const changed = this.toolLabel !== v;
    this.draw('toolLabel', v);
    if (changed && this.parent) this.treeChanged(this.parent, true);
  }
  setPhase(p: 'thinking' | 'writing'): void { this.draw('phase', p); }
  // The word the line says for either phase (src/assistant/verbs.ts): one per
  // model request, picked when the request goes out — never in the render, so it
  // cannot change under the person within a round. `verb` is what the next pick
  // avoids repeating.
  nextVerb(): void { this.draw('verb', pickVerb(verbList(this.deps.config() as { ui?: { verbs?: unknown } }), this.verb)); }
  setToolCount(n: number): void { this.draw('toolCount', n); }
  setTurnTokens(n: number): void { this.draw('turnTokens', n); }
  setEmptyAnswer(on: boolean): void { this.draw('emptyAnswer', on); }
  setContinueOffer(on: boolean): void { this.draw('continueOffer', on); }
  // What is on the status line now starts its own clock; the chat's seconds start from 0.
  beginSegment(): void { this.segmentStartedAt = Date.now(); this.emit({ type: 'activity' }); }
  // A tool has ended: its label goes, and the clock on the line is the model's
  // round from here. Only when one was actually running — the callbacks of a turn
  // all report the end of a tool, and the first of them to fire owns it.
  endToolSegment(): void { if (this.toolLabel) { this.setToolLabel(''); this.beginSegment(); } }

  // ── stopping what runs
  // Whether Esc / Ctrl+C have something to stop: a run whose controller has not
  // been aborted yet. A run that goes on after its abort (a tool that ignores its
  // signal) does not hold the keys: Esc goes back to its idle steps and Ctrl+C
  // arms the exit, so the person can always leave.
  canStop(): boolean { return !!this.abort && !this.abort.signal.aborted; }
  // Stops what runs: a pending y/n is declined and a question dismissed first (the turn
  // would wait on them), then the running work is aborted. `glyph` names the key: ''
  // for Esc, the cap for another.
  stop(glyph: string): boolean {
    if (!this.canStop()) return false;
    if (this.confirm) this.answerConfirm(false, 'stop');
    if (this.parentAsk) this.answerParentAsk('', 'stop');
    this.dismissQuestion();
    this.stopKey = glyph;
    this.abort?.abort();
    // The stop is a state change like any other: what it changed — `canStop` going false
    // while the run may go on un-noticed — is pushed at once, so the keys and the hint
    // agree on the frame the person is looking at.
    this.noticeStateChange();
    return true;
  }

  // ── the peer door
  // The `peer` tool's verbs over the sessions of this conversation's project
  // (`PeerControl`, ./conversation-types.ts). The rows come through the registry as the
  // picker lists them; this conversation's own row is left out of the LIST only — its
  // name still resolves, to the self refusal. A `tell` names a target by its title:
  // exact first, then one unambiguous partial — name and title beginning each other (so
  // `X (` fits both `X` and `X (fork)` and answers the listing, never a silent pick).
  // A message that reached the seam counts whatever the seam answered: the cap bounds
  // sends, not arrivals.
  peerControl(): PeerControl {
    // A title reads as its row draws it (`session-picker.ts`'s label): whitespace
    // flattened, so a title holding a newline cannot speak as a second line anywhere.
    const at = (s: string): string => s.replace(/[\s\p{Cc}]+/gu, ' ');
    const label = (r: SessionRow): string => at(r.title || r.id);
    const seats = (): PeerSeat[] => this.deps.peers?.(this) ?? [];
    const rows = (): string => {
      const lines = seats().filter((s) => s.row.id !== this.sessionId).map((s) => `${label(s.row)} · ${s.row.closed ? 'closed' : rowStatus(s.row)}`);
      return lines.length ? lines.join('\n') : 'no other sessions here';
    };
    const resolve = (name: string): PeerSeat | 'many' | 'unknown' => {
      const t = at(name.trim());
      if (!t) return 'unknown';
      const all = seats();
      const exact = all.filter((s) => label(s.row) === t);
      if (exact.length) return exact.length === 1 ? exact[0]! : 'many';
      const low = t.toLowerCase();
      const partial = all.filter((s) => { const l = label(s.row).toLowerCase(); return l.includes(low) || low.includes(l); });
      return partial.length === 1 ? partial[0]! : partial.length ? 'many' : 'unknown';
    };
    return {
      list: () => rows(),
      tell: (target, text) => {
        if (!text.trim()) return 'text is required — the message to send.';
        const found = resolve(target);
        if (found === 'many' || found === 'unknown') return rows();
        const title = label(found.row);
        if (found.row.id === this.sessionId) return PEER_SELF_REFUSED;
        // The picker's own held word (`row.lock`): another process holds this session's
        // lock and no message is written to it.
        if (found.row.lock === 'held') return peerHeldRefused(title);
        if (this.peerSendCount(title) >= PEER_SEND_MAX) return peerCapRefused(title);
        // `open()` restores nothing for an ended row (`readIn` refuses one), so it answers
        // the live conversation that holds the row — the person reopened the session — or
        // nothing: the ended target refuses in words (`receive` family), pre-seam and
        // counted as no send, like the held one. A refusal is never a `told` for a drop.
        const to = found.open();
        if (!to) return found.row.closed ? peerClosedRefused(title) : `«${title}» is gone — the message did not go`;
        this.countPeerSend(title);
        try { sendToPeer(to, at(this.title || this.sessionId), text); }
        catch (e) { return e instanceof Error ? e.message : String(e); }
        return `told «${title}»`;
      },
    };
  }

  // ── children
  // A child started from the turn journaled as `journalId`: a `task` (a background
  // task) or a `subagent` conversation with its own plan, shell (starting where this
  // one's is), tool set and abort; no screens, no log lines, nobody to ask unless its
  // writes capability is not `deny` (`spec.writes`, absent reads as `'ask'`: then its
  // y/n is parked in it and offered upward, `offered`), and no state file. A subagent
  // keeps a journal file of its own where
  // the session at the root has a home (`subJournalId`); the `subagent` start and end lines
  // about it, tagged `subagent: <label>`, go into the journal above it. A task, and a
  // subagent with no home to keep a file in, write their `call-start`, `confirm` and `call`
  // lines into the journal above, tagged `task: <label>` (`subagent: <label>`; a
  // grandchild's own label kept). Refused past
  // `ai.subagentDepth`. It is one of this conversation's `children` from here until its
  // result is in (or, when this is a task that ends first, its parent's). Nothing runs
  // until `run()`, which closes the child when it ends and delivers its result to the
  // nearest conversation from this one upward that takes it (`resultRecipient`: a session
  // or a child that stays — a living task takes its own children's results) — nothing
  // when /clear stopped it with its conversation. A subagent the person started is not closed by its answer: it
  // stays idle, `again` runs its later turns, and it ends when it is stopped, cleared or the
  // process exits. The caller admits and schedules it, hands its delay timer
  // to `armed`, and calls `fired` when that timer fires. `restored` is the HOST'S own
  // (./conversation-session.ts rebuilds a sleeping child from its session's file): it
  // carries the journal id the child's record already lives under and asks for the
  // silence of a rebuild — never part of `ChildSpec`, which a tool call builds (a
  // model-supplied id would point another child's lines at a file).
  startChild(spec: ChildSpec, journalId: string, restored?: { subJournalId?: string }): ChildStart {
    const max = wholeOrDefault((this.deps.config().ai as { subagentDepth?: unknown } | undefined)?.subagentDepth, 2, 1);
    if (this.depth >= max) return { refused: `Background chaining depth exceeded (max ${max}) — finish this task; do not spawn further background tasks.` };
    // The sleeping cap, refused beside `ai.subagentDepth`'s above: at most 8 sleeping
    // children the MODEL started per conversation (`sleepingCapRefusal`) — a working
    // child fills none of it, and a child the person started fills none of it either:
    // the cap bounds what the model spawns on its own, not what the person asked for.
    // The refusal names what `close` should end.
    const cap = spec.by === 'person' ? null : sleepingCapRefusal([...this.children]
      .filter((child) => child.spawnedBy !== 'person' && this.childState(child).status === 'idle')
      .map((child) => ({ label: child.label, key: child.key })));
    if (cap) return { refused: cap };
    // The child's writes capability decides what it may change (`childPolicy`); the
    // starter vouches for the person's yes only where it could ask itself — a session,
    // or a child that asks or runs `allow`. `canAsk` is the host's, read at the root: a
    // child's own deps say false unless its policy asks. A child that may not vouch
    // cannot start one that may; `deny` never lifts.
    let host: Conversation = this;
    while (host.parent) host = host.parent;
    const writes = spec.writes ?? 'ask';
    const mayVouch = (!this.parent || this.policy.kind === 'ask' || this.policy.kind === 'allow-writes') && host.deps.canAsk !== false;
    // The hold reaches every child, whatever its writes: a child is not the way around
    // it, and a child's own loaded served skill holds it the same way. Read before the
    // policy, since a held `allow` child's policy is `ask` — no write runs unasked while
    // the hold stands.
    const held = spec.hold === true || this.autoHeldNow();
    // `allow`'s writes are said in the log of the conversation at the ROOT, not the
    // starter's: a starter that is itself a child carries a silent `pushLog`, and the
    // line must land somewhere the person can read it.
    const policy = childPolicy(held && writes === 'allow' ? 'ask' : writes, mayVouch, (line) => host.deps.pushLog(`[bg] ${line}`));
    // The scope this child runs under: its own, else the one its parent carries.
    const scope = spec.scope ?? this.scope ?? null;
    const deps: ConversationDeps = {
      ...this.deps,
      sessionsDir: () => null, screens: () => undefined, screen: () => [], canAsk: policy.kind === 'ask',
      notify: () => {}, pushLog: () => {}, current: undefined,
      // What a child's own turn is not offered, a run a tool starts for it is not
      // offered either: the names are added where nested runs inherit them. A child
      // whose writes are `deny` is offered no write tools as well (`WRITE_TOOLS_WITHHELD`),
      // whatever its groups hold.
      // The tool groups a child may use bind its own turns and the runs its tools start.
      // A scoped child's exact allow-list replaces the groups, and its run sends every
      // allowed tool in full: under on-demand an allow-listed tool would only be indexed
      // and reached through `tools_load`, which the scope need not allow. The scope is the
      // lens for everything the child starts too: a child that names no scope of its own
      // inherits its parent's (tools, skills mode and dropped prompt parts alike).
      chatLLM: (m, o) => this.deps.chatLLM(m, {
        ...o,
        ...(scope ? { allowTools: allowToolsOf(scope.tools, chatToolDefs().map((t) => t.function.name)), toolLoading: 'all' as const } : {}),
        withholdTools: [...new Set([...turnShape(spec.kind).withholdTools, ...(writes === 'deny' ? WRITE_TOOLS_WITHHELD : []), ...(scope?.skills === 'none' ? [SKILL_TOOL] : []), ...(o?.withholdTools ?? [])])],
        ...(!scope && child.toolGroups ? { allowGroups: o?.allowGroups ? o.allowGroups.filter((g) => child.toolGroups!.includes(g)) : child.toolGroups } : {}),
      }),
    };
    const child = new Conversation(deps, { kind: spec.kind, policy });
    child.parent = this;
    child.depth = this.depth + 1;
    child.label = spec.label;
    child.spawnedBy = spec.by;
    child.agent = spec.agent ?? null;
    // A child without a role of its own runs its parent's model, materialised here so a
    // task started by a subagent runs what that subagent runs.
    child.model = spec.model ?? this.effectiveModel();
    // It asks for the thinking level its parent runs (./thinking.ts), read from the
    // parent on every request under the child's own model.
    child.thinkingOverride = () => this.thinkingOverride();
    // A child that may write starts in the auto mode of the conversation that started
    // it (never saved — a child keeps no state file). A `deny` child starts at `ask`.
    if (writes !== 'deny') child.setAutoMode(this.autoMode, false);
    child.heldByParent = held;
    // The allow-list is inherited: a child of a conversation that has one gets it, and the
    // intersection when it names its own.
    child.toolGroups = this.toolGroups && spec.toolGroups ? spec.toolGroups.filter((g) => this.toolGroups!.includes(g)) : (spec.toolGroups ?? this.toolGroups);
    child.scope = scope;
    // The summary handed over is the start of the subagent's own: it rides every round's
    // system prompt, and a compaction of a long run folds it into the next one.
    if (spec.kind === 'subagent' && spec.summary) child.summary = spec.summary;
    child.inheritedProject = this.currentProject();
    const kept = new Set(['call-start', 'confirm', 'call', 'ask-parent', 'ask-answer', 'job-start', 'job-out', 'job-end']);
    const keeps = (ev: JournalEvent): boolean => kept.has(ev.t);
    // A task's lines carry `task: <label>`, a subagent's `subagent: <label>`.
    const tag = (ev: JournalEvent): JournalEvent => (spec.kind === 'subagent' ? { subagent: spec.label, ...ev } : { task: spec.label, ...ev });
    // A line about the child, tagged, goes where this conversation's own lines go: its
    // file, the file above it, or the session's journal.
    const about = (ev: JournalEvent): void => {
      const tagged = tag(ev);
      if (this.journalRoute) this.journalRoute.raw(tagged);
      else this.journalTo(journalId, tagged);
    };
    // A subagent keeps a file of its own where the session at the root has a home for it;
    // everything else is written into the journal above, a task's three kinds among them.
    const fileId = spec.kind === 'subagent' ? (restored?.subJournalId ?? newSubJournalId(this)) : null;
    if (fileId) {
      child.subJournalId = fileId;
      const own = (ev: JournalEvent): void => journalToOwnFile(child, ev);
      child.journalRoute = Object.assign(own, { raw: own, about });
      journalToOwnFile(child, null);
    } else {
      child.journalRoute = Object.assign((ev: JournalEvent) => { if (keeps(ev)) this.journalTo(journalId, tag(ev)); }, { raw: about, about });
    }
    // The tree's accounting line, owed with a pause row: a descendant whose parent is
    // itself someone's child leaves, on the journal at the root of the tree, one line
    // naming it, the parent it stopped with and the partial its aborted turn kept. Its
    // pause row lands in its parent's own file — without this line the tree's journal
    // tells one line for the whole subtree and no per-child accounting. A direct child's
    // pause row is already its owner's record; it leaves none.
    const subtreeStopLine = (partial: string): void => {
      if (!this.parent) return;
      let root: Conversation = child;
      while (root.parent) root = root.parent;
      const flat = (s: string): string => s.replace(/[\s\p{Cc}]+/gu, ' ');
      root.journal({ t: 'row', role: 'note', text: `${flat(child.label)} stopped with ${flat(this.label)}${partial ? ` — partial kept: ${partial.length} chars` : ''}` });
    };
    child.shell.setCwd(this.shell.cwd());
    this.children.add(child);
    this.emit({ type: 'children', count: this.children.size });
    this.treeChanged(this);
    // A start line records an act — the person's or the model's start of this child. A
    // REBUILD (`restored`) is no act: the journal records nothing of it, for a subagent
    // and for a task alike (a task writes no start line at all, except one started from an
    // agent file: it names the file) — the session file's row is the whole claim.
    if (!restored) {
      if (spec.kind === 'subagent') about({ t: 'subagent', label: spec.label, by: spec.by, event: 'start', ...(fileId ? { id: fileId } : {}), ...(spec.agent ? { agent: spec.agent.id, source: spec.agent.source, path: spec.agent.path, hash: spec.agent.hash } : {}), ...(child.model ? { model: child.model } : {}) });
      if (spec.kind === 'task' && spec.agent) about({ t: 'task-start', label: spec.label, by: spec.by, agent: spec.agent.id, source: spec.agent.source, path: spec.agent.path, hash: spec.agent.hash, ...(child.model ? { model: child.model } : {}) });
      // What the start says of the skills it preloaded or ignored rides the journal beside
      // the start line, in the host's `@id: … — …` style (`spec.note`).
      if (spec.note) about({ t: 'row', role: 'note', text: spec.note });
    }
    // Every started child sleeps after its answer (see `staying`).
    for (const s of spec.skills ?? []) about({ t: 'skill-load', name: s.id, source: s.source, path: s.path, hash: s.hash, by: 'agent', ...(spec.agent ? { agent: spec.agent.id } : {}) });
    // Its task is the one it was given: the child's first message, worded for its kind —
    // never the system prompt, whose bytes stay the same from one run of the same agent to
    // the next so a provider can reuse its cached prefix. The record and the saved child
    // carry the task's words (`child.task`); the model reads it under the heading.
    child.task = spec.prompt;
    child.preloadText = spec.preloadText ?? '';
    child.staying = true;
    let ran = false;
    // The end of one turn on `prompt`, as the tool reports it; never throws.
    const outcomeOf = async (prompt: string, options?: SendOptions): Promise<ChildResult> => {
      try {
        // An empty task starts no turn: a failure, said as one.
        if (!(await asBackgroundWork(() => child.send(prompt, options)))) return { outcome: 'failed', text: '', error: 'nothing to send' };
        const end = child.lastEnd;
        const outcome = (end?.outcome ?? 'failed') as ChildResult['outcome'];
        return {
          outcome,
          // A turn stopped mid-answer keeps what it had written.
          text: (outcome === 'stopped' ? child.content.trim() || lastAnswerOf(child.messages).trim() : child.content.trim()),
          ...(end ? { ms: end.ms } : {}),
          ...(end?.tokens ? { tokens: end.tokens } : {}),
          ...(end?.error ? { error: end.error } : {}),
          ...(end?.looped ? { looped: end.looped } : {}),
          ...(end?.channel ? { channel: end.channel } : {}),
          ...(outcome === 'limit' && end?.limit ? { limit: { rounds: end.limit.rounds, lastStep: end.limit.lastStep, ...(end.limit.by ? { by: end.limit.by } : {}), ...(end.limit.key ? { key: end.limit.key } : {}) } } : {}),
        };
      } catch (e) {
        return { outcome: 'failed', text: '', error: e instanceof Error ? e.message : String(e) };
      }
    };
    // What a child that stays does when a turn ends alive: the next message that waited
    // for it starts a turn through the schedule, else it rests.
    // The inbox is part of that: the person's message starts the turn with the items that
    // waited landed as rows just ahead of it; with no message, a follow-up on the inbox.
    const afterAnswer = (outcome: ChildResult['outcome']): void => {
      // The turn end's own fact, whatever came before: the last run wins. An answering
      // end clears the failed mark (the label frees); a failed one sets it.
      child.lastRunAnswered = outcome === 'answer';
      child.lastRunFailed = outcome === 'failed';
      const next = child.takeQueued();
      // A message that sat in its queue reaches it framed as written while the turn that just
      // ended ran (`frameSteered`, previous-turn variant) — in its author's words; rows and
      // journal keep the text. What waits in its inbox lands as rows just ahead of that turn.
      if (next !== null) {
        child.landInboxAhead();
        // The frame is the author's: the model's words are named as the model's, a
        // sibling's as that child's (`«<label>» says: …`), and the person's own stay bare.
        const who = typeof next.by === 'object' && next.by !== null ? { from: next.by } : next.by === 'model' ? { origin: 'model' as const } : {};
        child.resume?.(next.text, { options: { steered: true, ...who } });
      }
      else if (!child.takeInbox(outcome === 'answer' ? 'turn' : 'rows', true)) child.rest();
    };
    // The answer of a turn goes to `home` as this child's result: the first answer, and a
    // later one that read a child's result.
    const handTo = (home: Conversation, r: ChildResult): { delivered: string; landedIn: NonNullable<ChildResult['landedIn']> } => {
      const delivered = childResultText(spec.label, r);
      // A report's trailing `Verdict:` line is a fact of the session's record, read only
      // from the delivered text — never from an answer. A failed or stopped child ends
      // on no verdict, whatever its text ends with.
      if (r.outcome === 'answer') {
        const verdict = verdictOf(r.text);
        if (verdict) {
          // A child keeps no state file: a verdict delivered to a staying subagent still
          // lands in the session at the root of the tree.
          let session: Conversation = home;
          while (session.parent) session = session.parent;
          session.verdicts.push({ ...verdict, from: spec.label, at: new Date().toISOString() });
          session.persist();
        }
      }
      // A stopped child's row is read with the person's next message: they have just
      // stopped the work and asked for no more.
      home.deliver({ kind: 'result', from: { key: child.key, label: spec.label, what: spec.kind }, text: delivered, quiet: r.outcome === 'stopped', childOutcome: r.outcome });
      const shown = home.deps.current?.();
      // A subagent is never on screen: its watch is opened by the person.
      return { delivered, landedIn: { title: home.parent ? home.label : home.title, onScreen: !home.parent && (!shown || shown === home) } };
    };
    // The child's task, as its first message: the person's own for a subagent, the
    // model's for a task. The heading (`The person's task: ` / `Task: `) is the model's
    // only (`SendOptions.task`): the screen row and the journal keep the words alone.
    const taskKind = spec.kind === 'subagent' ? ('person' as const) : ('model' as const);
    const taskHeading = taskKind === 'person' ? "The person's task: " : 'Task: ';
    // An empty prompt is no task: a turn that sends nothing fails, `nothing to send`.
    const task = spec.prompt.trim() ? spec.prompt : '';
    const taskOptions = (): SendOptions => ({ task: taskKind, ...(spec.skills?.length ? { preloaded: spec.skills.map((s) => s.id) } : {}) });
    let taskSent = false;
    // A child paused before its first run ever sent (a child stopped at once, a delayed one
    // stopped before its delay ran out) has never read its task. The first turn it does get
    // — a wake, a tell, a resume — carries the task as its first message, seeded into the
    // history ahead of that turn's text, so the child still knows what it was started for.
    const seedTask = (): void => {
      if (taskSent || !task) return;
      taskSent = true;
      if (child.api.length) return;
      child.api = [...child.api, { role: 'user', content: `${taskHeading}${task}` }];
      child.journal({ t: 'row', role: 'user', text: task }, { person: true });
      child.setRows((cur) => [...cur, { role: 'user', content: task } as ChatMsg]);
    };
    const run = async (skipped = false): Promise<ChildResult> => {
      // A child runs once: a second `run` sends nothing on the closed child.
      if (ran) return { outcome: 'failed', text: '', error: 'already run' };
      ran = true;
      if (!skipped) child.idleNow = false;
      // `skipped`: a pause settled it while it waited for its delay or a slot — the run
      // sends nothing and reports the stop below.
      // Its task is the child's first message; a paused run sends nothing, and the first
      // turn the child gets later seeds the task itself (`seedTask`).
      if (!skipped && task) taskSent = true;
      const r: ChildResult = child.closed || skipped ? { outcome: 'stopped', text: '' } : await outcomeOf(task, taskOptions());
      // Stopped with the conversation that holds it, or at exit: its result goes nowhere.
      const stopped = child.closeReason === 'parent' || child.closeReason === 'exit';
      // A pause ended this run: the journal says so, naming who paused it (`stoppedBy`).
      // Its report is OWED the moment the pause recorded it — and travels, the stop line
      // and the kept partial, even when `closeReason` is set while the run unwinds behind
      // the guard's blind tail: exactly once, never twice and never dropped.
      const owed = r.outcome === 'stopped' && child.pausedBy !== null;
      const paused = r.outcome === 'stopped' && (!stopped || owed);
      const stoppedBy: StoppedBy = child.pausedBy ?? 'person';
      child.pausedBy = null;
      // Every started child goes on after its answer, and its run either way reports how
      // it ended; a run its conversation ended first says nothing (its close did).
      const goesOn = !stopped && !child.closed;
      if (paused) {
        // `asleep` on the pause's row is the child still standing: nothing ended here,
        // the tree was only paused and sleeps on (a force end carries no `asleep`).
        const asleep = goesOn ? { asleep: true } : {};
        if (spec.kind === 'subagent') about({ t: 'subagent', label: spec.label, by: spec.by, event: 'end', outcome: 'stopped', ...(fileId ? { id: fileId } : {}), stoppedBy, ...asleep });
        else about({ t: 'task-end', task: spec.label, outcome: 'stopped', by: stoppedBy, ...asleep });
        // The tree's accounting: the pause was recorded, so this child's line rides the
        // pause row whenever its parent is itself someone's child.
        if (owed) subtreeStopLine(r.text);
      } else if (goesOn && spec.kind === 'subagent') about({ t: 'subagent', label: spec.label, by: spec.by, event: 'answered', outcome: r.outcome, ...(fileId ? { id: fileId } : {}) });
      else if (!goesOn && !stopped && spec.kind === 'subagent') about({ t: 'subagent', label: spec.label, by: spec.by, event: 'end', outcome: r.outcome, ...(fileId ? { id: fileId } : {}) });
      // Its save and inbox timers go with it; its own live children move to its parent.
      // What waits in its inbox lands as rows first, so its journal and export keep it.
      if (!goesOn) { child.landInbox(); child.close('park'); }
      // The result goes to the nearest conversation above that takes it (`resultRecipient`):
      // a session, or a child that stays — never whatever the chat draws. A closed
      // conversation takes nothing.
      const home = resultRecipient(child.parent);
      let delivered = '';
      let landedIn: ChildResult['landedIn'];
      try {
        if ((!stopped || owed) && home) ({ delivered, landedIn } = handTo(home, r));
      } finally {
        // Untracked by the conversation that started it only AFTER the delivery: whoever
        // watches the count reach 0 finds the result already in. Untracked even when the
        // delivery throws, so a child is never counted forever. A child that goes on
        // stays counted until it ends.
        if (!goesOn) child.release(stopped ? null : { node: child.key, label: spec.label, kind: spec.kind, outcome: r.outcome, ...(r.ms !== undefined ? { ms: r.ms } : {}), ...(r.tokens !== undefined ? { tokens: r.tokens } : {}) });
      }
      // A pause stops here: the run has reported once and the child sleeps, with what
      // waited in its queue kept for its next wake — it never wakes one of its own.
      if (goesOn) { if (paused) { child.lastRunAnswered = false; child.rest(); } else afterAnswer(r.outcome); }
      return { ...r, delivered, ...(landedIn ? { landedIn } : {}), ...(stopped && !owed ? { stoppedWithParent: true as const } : {}) };
    };
    // A later turn of a child that stays, on a message from the person or its parent
    // model, or on its inbox. Every turn's answer rides up as this child's result
    // (`handTo`), delivered at the owner's turn end; the row still says `answered` until
    // the person has read it (`markAnswered`). A pause ends the turn where it stands: its
    // partial reports once and the child sleeps again.
    const again = async (text: string, turn?: LaterTurn, skipped = false): Promise<ChildResult> => {
      if (!skipped) child.idleNow = false;
      // `skipped`: a pause settled it before the turn began — the turn sends nothing.
      if (!child.closed && !skipped) seedTask();
      const r: ChildResult = child.closed || skipped ? { outcome: 'stopped', text: '' } : await outcomeOf(text, turn?.options);
      const stopped = child.closeReason === 'parent' || child.closeReason === 'exit';
      // The pause's report is owed the moment the pause recorded it (see `run` above): it
      // travels — the stop line and the kept partial — even when `closeReason` is set
      // while this turn unwinds.
      const owed = r.outcome === 'stopped' && child.pausedBy !== null;
      const stoppedBy: StoppedBy = child.pausedBy ?? 'person';
      child.pausedBy = null;
      if ((stopped || child.closed) && !owed) return { ...r, delivered: '', ...(stopped ? { stoppedWithParent: true as const } : {}) };
      const paused = r.outcome === 'stopped';
      const home = resultRecipient(child.parent);
      if (paused) {
        // `asleep` as in `run`: the pause left the child sleeping on (a force end carried
        // in while this turn unwound writes its row without one).
        const asleep = !stopped && !child.closed ? { asleep: true } : {};
        if (spec.kind === 'subagent') about({ t: 'subagent', label: spec.label, by: spec.by, event: 'end', outcome: 'stopped', ...(fileId ? { id: fileId } : {}), stoppedBy, ...asleep });
        else about({ t: 'task-end', task: spec.label, outcome: 'stopped', by: stoppedBy, ...asleep });
        // The tree's accounting, as in `run`: the pause was recorded, so the line rides.
        if (owed) subtreeStopLine(r.text);
        let delivered = '';
        let landedIn: ChildResult['landedIn'];
        if (home) ({ delivered, landedIn } = handTo(home, r));
        // The pause is the last turn end, and it did not answer: the child does not rest
        // as delivered.
        child.lastRunAnswered = false;
        child.rest();
        return { ...r, delivered, ...(landedIn ? { landedIn } : {}) };
      }
      if (spec.kind === 'subagent') about({ t: 'subagent', label: spec.label, by: spec.by, event: 'answered', outcome: r.outcome, ...(fileId ? { id: fileId } : {}) });
      let delivered = '';
      let landedIn: ChildResult['landedIn'];
      if (home) ({ delivered, landedIn } = handTo(home, r));
      child.markAnswered();
      afterAnswer(r.outcome);
      return { ...r, delivered, ...(landedIn ? { landedIn } : {}) };
    };
    child.resume = (text, turn) => { void again(text, turn); };
    const armed = (timer: ReturnType<typeof setTimeout>): void => { this.childTimers.set(child, timer); };
    // Whoever counts the child now: the one that started it, or one a task handed it to.
    const fired = (): void => { const up = child.parent; up?.childTimers.delete(child); up?.treeChanged(up); };
    return { child, run, again, armed, fired };
  }

  // ── the work (src/assistant/conversation-turn.ts)
  // A turn with the model; false with nothing to send, or with something running. It
  // runs as this conversation's work (src/runtime/background-work.ts), whatever started
  // it: a queued task is started by the run that freed its slot, a follow-up turn by the
  // task whose result it reads. A session's turn is never background work; a task's
  // stays under the mark `startChild` sends it with.
  send(text: string, opts?: SendOptions): Promise<boolean> {
    // A message from the person ends a run of left-session turns (`leftWakes`). The
    // invariant: only `fromInbox`, `hostAsk` and `origin` are not the person's, and the
    // count belongs to the home session — only a message into that session resets it; a
    // child's own turn-start (`startChild`'s `child.send(prompt)`) is the model at work,
    // not the person.
    if (!opts?.fromInbox && !opts?.hostAsk && !opts?.origin && this === this.homeSession()) this.leftWakes = 0;
    // The turn boundary: a skills list that changed since the frozen one is one quiet
    // note, landing before the turn's request is built so that request reads it.
    noteSkillsChange(this);
    const turn = () => asConversationWork(this, () => runTurn(this, text, opts));
    return this.kind === 'session' ? asForegroundWork(turn) : turn();
  }
  // `/compact`.
  compact(): void { compact(this); }
  // The person's `!command`, or `!!command` with `interactive` (src/assistant/conversation-shell.ts);
  // the caller has refused a busy conversation and an empty command.
  runShell(cmd: string, interactive = false): Promise<void> { return runShell(this, cmd, interactive); }
  // The person's `!command &`: `command` is the line without its trailing `&`.
  runBackground(command: string, line: string): boolean { return runBackgroundShell(this, command, line); }

  // ── the /btw aside (src/assistant/btw.ts)
  // A quick side question over the conversation, answered from the same system block and
  // history the next request replays and never into them: `api` and `sentHistory()` are
  // untouched (btw.rig.test.ts). The row pair lands at once and the request runs beside
  // whatever the conversation is doing. It answers with the exchange's id at once; the
  // answer row, the journal line and `btwPending` follow when the request comes back.
  askBtw(question: string, opts: { timeoutMs?: number } = {}): { btwId: string } {
    const btwId = `btw-${++btwAsks}`;
    // Where the answer is presented (./btw.ts), read at the ask — the journal entry's
    // `mode` records which it was. The two modes differ only in presentation: `chat`
    // enters the pair below in `messages`, `dialog` keeps the same pair out of them
    // (`btwDialogRows`) and opens the answer in a dialog of its own.
    const mode = btwMode(this.deps.config());
    // Where the question was asked in the model's history — the cut a branch at the
    // question climbs back to (./btw.ts) — recorded before the rows are pushed.
    const api = this.api;
    const cut: BtwCut = { api: api.length, mark: btwCutMark(api, api.length) };
    const pair = {
      question: { role: 'btw', content: question, btwId, cut, askedAt: Date.now() } as ChatMsg,
      // The answer block while the request runs: the live mark a streaming row shows.
      answer: { role: 'btw-answer', content: '', btwId, live: '…' } as ChatMsg,
    };
    // Where the exchange was asked in the display list — the rows `chat` mode puts the
    // pair among, an empty place in `dialog` mode (`btwFork` slices at it).
    const rowsAt = this.messages.length;
    if (mode === 'dialog') this.btwDialogRows.set(btwId, { ...pair, rowsAt });
    else this.setRows((cur) => [...cur, pair.question, pair.answer]);
    // The ask's own controller and limit (`BTW_TIMEOUT_MS` unless the caller hands a
    // shorter `timeoutMs` — the seam a test moves, never a config key): the one request
    // goes out under this signal, and the timer fails the ask at the limit — aborting
    // the request and landing the pair at once, whether or not the round honors its
    // signal. `close` interrupts it the same way; both abort with the words the pair
    // lands as.
    const abort = new AbortController();
    const timeoutMs = opts.timeoutMs ?? BTW_TIMEOUT_MS;
    const timedOut = btwTimeoutError(timeoutMs);
    const ask: BtwAsk = {
      abort, question, mode, startedAt: Date.now(),
      timer: setTimeout(() => {
        abort.abort(new Error(timedOut));
        this.endBtw(btwId, { text: '', error: timedOut });
      }, timeoutMs),
    };
    this.btwAsks.set(btwId, ask);
    this.btwPending += 1;
    this.changed(true);
    this.persist();
    this.deps.notify();
    void this.btwExchange(btwId, ask);
    return { btwId };
  }

  // One aside's request, and everything it leaves behind in `endBtw`. The request goes
  // out under the ask's own `signal` — the limit's timer and `close` both abort it, in
  // the words the pair then lands as (the signal's `reason`). The usage the request
  // reported is the block's own (`tokens`) — never the turn's cost and never the
  // session's totals.
  private async btwExchange(btwId: string, ask: BtwAsk): Promise<void> {
    let text = '';
    let error: string | undefined;
    let tokens: number | undefined;
    try {
      const ai = (this.deps.config().ai ?? {}) as Record<string, any>;
      const sys = systemPromptOf(this);
      const messages: ChatMessage[] = [
        ...(sys ? [{ role: 'system', content: sys } as ChatMessage] : []),
        ...this.sentHistory(),
        { role: 'user', content: btwWrap(ask.question) },
      ];
      // The request's options as a turn's round resolves them: the model this
      // conversation runs and its thinking level over what `llmOpts` reads from
      // `config.ai` (./thinking.ts). `llmOpts`' `thinking` — the Anthropic wire's
      // budget — and the OpenAI round's resolved effort share one name; `btwAnswer`'s
      // parameter types that pair as one intersection and refuses a plain `LlmOpts`, so
      // the fields go across under the parameter's own type.
      const { thinking: budget, ...fields } = withModel(ai, llmOpts(ai), this.model);
      const options: Parameters<typeof btwAnswer>[1] = {
        ...fields,
        thinking: fields.provider === 'openai'
          ? thinkingOf(ai, this.effectiveModel(), this.thinkingOverride())
          : (budget as Parameters<typeof btwAnswer>[1]['thinking']),
        signal: ask.abort.signal,
      };
      const result = await btwAnswer(messages, options);
      const usage = result.usage;
      if (usage) tokens = usage.promptTokens + usage.completionTokens;
      const radius = this.usageRadius('btw');
      if (radius) recordUsage(radius, new Date().toISOString(), this.effectiveModel() ?? null, usage);
      // Secret-redacted before it is stored anywhere shown (./secrets.ts).
      text = redactSecrets(result.text);
      // A reply that kept no text — a tool call, or reasoning alone — answers nothing.
      if (!text) error = 'the model sent no answer';
    } catch (e) {
      // What the ask's own abort failed it as — the time limit's words, or `close`'s —
      // in the failing thing's own words otherwise.
      const own = ask.abort.signal.reason;
      error = own instanceof Error ? own.message : redactSecrets(String((e as Error)?.message ?? e));
    }
    this.endBtw(btwId, { text, ...(tokens !== undefined ? { tokens } : {}), ...(error ? { error } : {}) });
  }

  // One place an aside's ask lands, whoever ends it: the answer row (or the failing
  // thing's own words where there is no answer) and one `btw` journal line, the spin
  // down beside them. Idempotent — the ask leaves `btwAsks` here, so a settle that
  // follows `close`'s own does nothing. `BTW_CLOSED_ERROR` is a conversation closing
  // under a live ask: the pair lands as that close reads it — the error row in `chat`
  // mode, the exchange gone in `dialog` mode (a closed dialog takes its exchange with
  // it) — with nothing saved and nothing drawn past the close. Every other outcome
  // lands while its conversation is open: the error row (`chat`) or the dialog opened
  // on the failing words (`dialog`).
  private endBtw(btwId: string, out: { text: string; error?: string; tokens?: number }): void {
    const ask = this.btwAsks.get(btwId);
    if (!ask) return;
    this.btwAsks.delete(btwId);
    clearTimeout(ask.timer);
    const ms = Date.now() - ask.startedAt;
    // The answer block: the answer, its quiet line's figure beside it — or the failing
    // thing's own words where there is no answer.
    const row: ChatMsg = {
      role: 'btw-answer', content: out.text, btwId, duration: ms,
      ...(out.tokens !== undefined ? { tokens: out.tokens } : {}),
      ...(out.error ? { error: out.error } : {}),
    };
    this.journal({
      t: 'btw', id: btwId, q: ask.question, a: out.text, ms,
      ...(out.tokens !== undefined ? { tokens: out.tokens } : {}),
      ...(out.error ? { error: out.error } : {}),
      mode: ask.mode,
    }, { person: true });
    this.btwPending = Math.max(0, this.btwPending - 1);
    this.changed(true);
    if (out.error === BTW_CLOSED_ERROR) {
      if (ask.mode === 'dialog') this.btwDialogRows.delete(btwId);
      else this.setRows((cur) => cur.map((m) => (m.role === 'btw-answer' && m.btwId === btwId ? row : m)));
      return;
    }
    // A closed conversation keeps nothing but its journal line.
    if (this.closed) return;
    if (ask.mode === 'dialog') {
      // Nothing joins the rows: the answer opens the dialog (`btwDialog`) — one at a
      // time, the next answer replaces it and takes the replaced exchange's state with
      // it — and the pair stays for a fork while its dialog is up. A failed ask opens
      // the dialog on the failing thing's own words.
      const kept = this.btwDialogRows.get(btwId);
      if (kept) this.btwDialogRows.set(btwId, { ...kept, answer: row });
      this.closeBtwDialog();
      this.btwDialog = { btwId, question: ask.question, answer: out.text || out.error || '', duration: ms };
      this.changed(true);
      this.persist();
      this.deps.notify();
      return;
    }
    this.setRows((cur) => cur.map((m) => (m.role === 'btw-answer' && m.btwId === btwId ? row : m)));
    this.persist();
    this.deps.notify();
  }

  // Put the `/btw` dialog away. Its exchange's state — the pair a fork reads — goes
  // with it: what a replaced or closed dialog showed cannot be forked from.
  closeBtwDialog(): void {
    if (!this.btwDialog) return;
    this.btwDialogRows.delete(this.btwDialog.btwId);
    this.btwDialog = null;
    this.changed(true);
  }

  // Branch the conversation at the question a `/btw` aside asked: the tangent becomes a
  // session of its own and what the main line did after the question stays behind
  // (src/assistant/btw.ts). The branch's parts: the display rows up to the question and
  // the aside's two rows exactly as the chat draws them, and the model's history at the
  // point the question was asked — the open turn closed the way a stop closes it
  // (`closeOpenTurn` of a `cleanCutApi` tail) — with the exchange as its newest pair,
  // the question without its `/btw` syntax. Its title is the question (`cutTitle`). The
  // branch is made by the host (`deps.forkOf` — the registry's `forkOf`, with its note
  // and its toast) and returned to the caller, which switches to it; the copy is built
  // here and the source is touched by none of it. Refused, and no branch built: 'gone'
  // — the cut no longer points where it was recorded (a front trim moved it,
  // ./sessions.ts) or the question is not in the rows any more (and in `dialog` mode
  // its dialog is no longer the one up, below); 'unfinished' — the
  // answer is still coming (`live`), failed (`error`) or has no text, and a branch
  // seeded with it would end on an empty assistant half.
  btwFork(btwId: string): { ok: true; branch: Conversation } | { ok: false; reason: 'gone' | 'unfinished' } {
    const rows = this.messages;
    const qi = rows.findIndex((m) => m.role === 'btw' && m.btwId === btwId);
    // A `dialog`-mode aside enters no rows: its pair is the one the dialog shows now
    // (`btwDialogRows`, gated by `btwDialog`) — a dialog already replaced or closed
    // cannot be forked from, its state is gone.
    const dialog = this.btwDialog?.btwId === btwId ? this.btwDialogRows.get(btwId) : undefined;
    const question = qi >= 0 ? rows[qi] : dialog?.question;
    // The answer row follows the question at its ask and is later replaced in its place;
    // looked up by the pair's id all the same, whenever it landed.
    const answer = qi >= 0 ? rows.find((m) => m.role === 'btw-answer' && m.btwId === btwId) : dialog?.answer;
    const cut = question?.cut as BtwCut | undefined;
    if (!question || !cut || !btwCutHolds(this.api, cut)) return { ok: false, reason: 'gone' };
    if (!answer
      || (typeof answer.live === 'string' && answer.live !== '')
      || (typeof answer.error === 'string' && answer.error !== '')
      || String(answer.content ?? '').trim() === '') return { ok: false, reason: 'unfinished' };
    const text = (m: ChatMsg) => String(m.content ?? '');
    if (!this.deps.forkOf) throw new Error('this conversation cannot fork — no registry behind it');
    // Where the exchange was asked in the display list: its question row's place in
    // `chat` mode, the row count the ask recorded in `dialog` mode (`btwDialogRows`).
    // What the main line drew AFTER that place is left out with the question — in
    // either mode — so the pair stands where it was asked and the branch follows the
    // model's history, whose cut recorded the same point. The two rows of the exchange
    // are the drawn pair in `chat` mode and the dialog's own in `dialog` mode, carried
    // as `chat` draws them: the two modes make one branch. With the rows holding no
    // such question, the gate above proves the dialog is the one up — its row
    // count is the only answer left.
    const at = qi >= 0 ? qi : dialog!.rowsAt;
    const branch = this.deps.forkOf(this, {
      title: cutTitle(text(question)),
      messages: [...rows.slice(0, at), question, answer],
      api: [
        ...closeOpenTurn(cleanCutApi(this.api.slice(0, cut.api))),
        { role: 'user', content: text(question) },
        { role: 'assistant', content: text(answer) },
      ],
    });
    return { ok: true, branch };
  }

  // ── the y/n and the question
  // Resolves the y/n pause: ok=true confirms the writing op (tool runs),
  // ok=false declines it (agentChat returns «declined» as the tool result).
  // `by` — who settled it: the person's key, or a stop or reset that closed it.
  answerConfirm(ok: boolean, by: 'person' | 'stop' | 'reset' | 'dismiss' = 'person'): void {
    const p = this.confirm;
    if (!p) return;
    this.confirm = null;
    this.drawConfirm(null);
    p.resolve(ok, by);
    this.emit({ type: 'confirm', request: null });
    this.deps.notify();
    // The inbox the y/n held lands now (a turn still running holds it on).
    setTimeout(() => this.takeInbox(), 0);
  }
  // `ask_parent`: a task or a subagent puts one question to the conversation that started
  // it and waits, its slot given up as for a y/n. A second call while one waits is refused
  // at once. The route (`routeParentAsk`) answers at once or leaves the question parked for
  // whoever settles it with `answerParentAsk`.
  askParent(text: string): Promise<string> {
    if (this.parentAsk) return Promise.resolve('ask_parent: a question is already waiting for its answer');
    // The identity is the ask's one name and one clock: `id` and `at` read off it, and the
    // events, the journal and the answer verbs all name that id.
    const { identity, at } = newAskStamp();
    const info: ParentAskInfo = { id: identity.askId, text, at, identity };
    this.journal({ t: 'ask-parent', id: info.id, question: text });
    // Parked before the route runs: a route that delivers can settle it before it returns.
    const state = { ...askStart([{ question: text, header: `from «${this.label}»`, options: [] }]), identity };
    const waiting = new Promise<string>((resolve) => { this.parentAsk = { ...info, state, resolve }; });
    const now = this.routeParentAsk(info);
    if (now) {
      this.parentAsk = null;
      this.journal({ t: 'ask-answer', id: info.id, by: now.by });
      return Promise.resolve(now.answer);
    }
    if (this.parkedAsk(info.id)) {
      this.emit({ type: 'ask-parent', ask: info });
      this.deps.notify();
    }
    return waiting;
  }
  private parkedAsk(id: string): boolean { return this.parentAsk?.id === id; }
  // Where a question goes (`parentAskDestination`) and whether it is answered on the spot:
  // the answer and who gave it, or null to leave it parked. A question to the person stays
  // parked for the chat to draw (`stepParentAsk`) and is never delivered to an inbox; one to
  // a conversation is delivered to its inbox as framed data and waits for `answer_child` —
  // also when that conversation is left. With `ai.backgroundFollowUp` off, or no conversation
  // above, the question is answered at once with the no-answer text.
  routeParentAsk(ask: ParentAskInfo): { answer: string; by: 'model' | 'person' | 'none' } | null {
    const to = parentAskDestination(this);
    if (to === 'person') return null;
    if (!to) return { answer: NO_ANSWER, by: 'none' };
    const followUp = (to.deps.config().ai as { backgroundFollowUp?: unknown } | undefined)?.backgroundFollowUp !== false;
    if (!followUp) return { answer: NO_ANSWER, by: 'none' };
    openAsks.set(ask.id, { child: this, recipient: to });
    to.deliver({ kind: 'question', askId: ask.id, from: { key: this.key, label: this.label, what: this.kind as 'task' | 'subagent' }, text: `${this.label} asks:\n${ask.text}`, quiet: false });
    return null;
  }
  // Settles the parked question: `answer` reaches the asking tool. `stop` and `reset` end
  // the wait with `ask_parent: stopped` instead. A question still waiting in its
  // recipient's inbox leaves it: no turn starts for a question nobody waits on.
  answerParentAsk(answer: string, by: 'model' | 'person' | 'none' | 'stop' | 'reset' = 'none'): void {
    const a = this.parentAsk;
    if (!a) return;
    this.parentAsk = null;
    const open = openAsks.get(a.id);
    if (open) {
      openAsks.delete(a.id);
      open.recipient.inbox = open.recipient.inbox.filter((i) => i.askId !== a.id);
    }
    const ended = by === 'stop' || by === 'reset';
    this.journal({ t: 'ask-answer', id: a.id, by: by === 'reset' ? 'stop' : by });
    a.resolve(ended ? 'ask_parent: stopped' : answer);
    this.emit({ type: 'ask-parent', ask: null });
    this.deps.notify();
    // The inbox the question held lands now (a turn still running holds it on).
    setTimeout(() => this.takeInbox(), 0);
  }
  // The person's key stepped the question this conversation asked them: the block redraws,
  // and a finished one settles the wait. A dismissal or an empty answer is the no-answer text.
  // With no question parked this does NOTHING and says nothing: a stale submit is dropped
  // here, invisibly to the caller (the answer vocabulary that reports a fate is Basket B).
  stepParentAsk(next: AskState): void {
    const a = this.parentAsk;
    if (!a) return;
    if (!next.done) {
      a.state = next;
      this.askedUp();
      return;
    }
    const text = next.cancelled ? '' : (next.answers[0]?.other ?? '').trim();
    if (text) this.answerParentAsk(`The person answered: ${text}`, 'person');
    else this.answerParentAsk(NO_ANSWER, 'none');
  }
  // `answer_child`: the model of this conversation answers a question a child put to it.
  // What the child reads names who answered. An id that is unknown, settled or another
  // conversation's is reported to the model, not thrown.
  answerChild(id: string, text: string): string {
    const open = openAsks.get(id);
    if (!open || open.recipient !== this) return `answer_child: no open question with id ${id}`;
    const child = open.child;
    this.journal({ t: 'child-answer', id, child: child.label, text });
    child.answerParentAsk(frameAnswer(this, text, crypto.randomBytes(4).toString('hex')), 'model');
    return `answer_child: sent to «${child.label}»`;
  }
  // The questions routed to `to` end with no answer.
  private settleAsksTo(to: Conversation): void {
    for (const open of [...openAsks.values()]) if (open.recipient === to) open.child.answerParentAsk(NO_ANSWER, 'none');
  }
  // The turn that read the questions in its history has ended: those still open get no answer.
  settleReadAsks(): void {
    const ids = this.readAsks.splice(0);
    for (const id of ids) {
      const open = openAsks.get(id);
      if (open?.recipient === this) open.child.answerParentAsk(NO_ANSWER, 'none');
    }
  }
  // The settings-file guard's y/n (src/assistant/conversation-turn.ts), one run at a time.
  askConfigChanges(): Promise<void> { return askConfigChanges(this); }
  // The y/n before the first start of a project agent file, in the confirmation's place
  // like the settings guard's: the person's answer only (the auto mode never answers it).
  // true/false is the person's key; null a stop or a reset that closed it. The caller has
  // checked that no y/n or question is open.
  // `name: 'skill'` is the skill's y/n, where Esc dismisses it (null, like a stop) rather
  // than answering no, so the caller can give the typed line back.
  askAgentTrust(r: { title: string; line: string; hint: string }, name: 'agent' | 'skill' = 'agent'): Promise<boolean | null> {
    return new Promise<boolean | null>((resolve) => {
      this.confirm = { name, args: '', resolve: (ok, by = 'person') => resolve(by === 'person' ? ok : null) };
      // The ask's identity is minted where the request is made: the drawn block, the
      // `confirm` event and the answer's `askId` all name one ask, on one clock.
      const request: PendingConfirm = { name, args: '', title: r.title, line: r.line, whole: true, hint: r.hint, ...newAskStamp() };
      this.drawConfirm(request);
      this.emit({ type: 'confirm', request, host: true });
      this.deps.notify();
    });
  }
  // `ask_user`: the same kind of pause as the y/n, but the person picks among options.
  // The chat steps the state key by key (src/assistant/ask.ts) and hands it back.
  // `by` says whose question it is: the person's — the TUI's `/subagent` missing-parameter
  // prompt asks through the server door, and an unstated caller is the person's too, so a
  // rule can never fill in what the person was asked for — or the model's own tool call
  // (`ask_user` on the run's turn, stated explicitly). A rule speaks only where the model
  // speaks: the person's question waits for them.
  askUser(questions: AskQuestion[], by: 'model' | 'person' = 'person'): Promise<AskState> {
    // The ask slot holds ONE question: a second `ask_user` while one waits is refused with
    // `askParent`'s own words, in the verb's own name — never parked over the first, whose
    // asker's promise would be dropped on the floor.
    if (this.question) return Promise.reject(new Error('askUser: a question is already waiting for its answer'));
    // The agent file's rules answer or dismiss a question in the run's own voice before it
    // ever parks. The answer is redacted where it is formed; a settings ask never gets here.
    if (by === 'model') {
      const rule = this.reaction.ruleFor({ tool: 'ask_user', kind: 'question', text: questions.map((q) => q.question).join('\n') });
      if (rule?.do === 'decline') return Promise.resolve({ ...askStart(questions), done: true, cancelled: true, rule: true });
      if (rule && typeof rule.do === 'object') {
        const answer = redactSecrets(rule.do.answer);
        return Promise.resolve({
          ...askStart(questions),
          answers: questions.map((q) => ({ question: q.question, labels: [], other: answer })),
          done: true,
          rule: true,
        });
      }
    }
    return new Promise<AskState>((resolve) => {
      const identity = newAskIdentity();
      const state = { ...askStart(questions), identity };
      this.question = { state, identity, resolve };
      this.drawQuestion(state);
      // The chat: a question is answered in the conversation — a pager over it closes.
      this.emit({ type: 'question', state, parked: true });
      this.deps.notify();
    });
  }
  setQuestion(state: AskState): void {
    if (!this.question) return;
    const next = state.identity ? state : { ...state, identity: this.question.identity };
    this.question.state = next;
    this.drawQuestion(next);
    this.deps.notify();
  }
  answerQuestion(done: AskState, opts: { record?: boolean } = {}): void {
    // A conversation with no question parked answers nothing and says nothing: a stale
    // submit (or one whose reply died) is dropped here, invisibly to the caller — the
    // fate-reporting vocabulary is Basket B.
    const a = this.question;
    if (!a) return;
    this.question = null;
    this.drawQuestion(null);
    // The question the person answered stays where it was asked: one block per
    // question, the title it was shown under and the answer. The model already has the
    // answer as the tool's result, so this is display only — saved with the session and
    // drawn by `/export`, never sent (`apiHistory` drops it). A dismissal the HOST made
    // (a stop, a close) records nothing: nobody answered it.
    if (opts.record !== false) {
      const rows = askShown(done).map((s): ChatMsg => ({ role: 'ask', content: s.title, answer: s.answer, ...(s.dismissed ? { dismissed: true } : {}) }));
      if (rows.length) this.setRows((cur) => [...cur, ...rows]);
      for (const r of rows) this.journal({ t: 'row', role: 'ask', text: String(r.content ?? ''), answer: r.answer, ...(r.dismissed ? { dismissed: true } : {}) });
    }
    a.resolve(done);
    this.emit({ type: 'question', state: null });
    this.deps.notify();
    // The inbox the question held lands now (a turn still running holds it on).
    setTimeout(() => this.takeInbox(), 0);
  }
  // Leaving the chat or resetting it must not leave the tool hanging: an unanswered
  // question is reported to the model as dismissed.
  dismissQuestion(): void { if (this.question) this.answerQuestion({ ...this.question.state, done: true, cancelled: true }, { record: false }); }
  // No live view tracked and no coalesce timer pending — the state a session is opened
  // into (`applySession`).
  resetLiveViews(): void {
    this.liveSeen.clear();
    this.liveBuf.clear();
    if (this.liveTimer) { clearTimeout(this.liveTimer); this.liveTimer = null; }
  }
  resetImages(refs: ImageRef[] = [], seq = 0): void {
    this.images = new Map(refs.map((r) => [r.n, r]));
    this.imageSeq = Math.max(seq, 0, ...refs.map((r) => r.n));
    this.imageData = new Map();
    this.imageNoted = new Set();
    this.imageRefusalSaid = false;
  }

  // ── what waits: the inbox
  // The inbox: what reaches the chat from outside the conversation — a background
  // task's result — and is not the person's. It is a queue of its own, apart from
  // the person's (`queue`): it never enters a running turn — but for the end of a
  // shell the model started, which the turn's next request takes (`takeShellEnds`) —
  // and is taken when one ends (`takeInbox`). A short interval retries while something
  // holds it (a y/n, a question) and clears itself once the inbox is empty.
  // A channel to put a message into this conversation from OUTSIDE: a child's result
  // (`startChild`'s `run()`), and a plugin's through `services.postToChat`, which the
  // chat binds to the session whose work posts it (`workHome`), else the one it shows. An
  // item is never dropped while the conversation is open: it waits in the inbox until it
  // can land. A closed conversation takes nothing.
  // `quiet`: the item lands as a row and starts no follow-up turn (`takeInbox`).
  deliver(item: InboxItem): void {
    if (this.closed) return;
    const q = String(item.text ?? '').trim();
    if (!q) return;
    this.inbox.push({ ...item, text: q, quiet: item.quiet === true, nonce: crypto.randomBytes(4).toString('hex') });
    this.syncInbox();
    if (!this.inboxTimer) this.inboxTimer = setInterval(() => this.takeInbox(), 400);
    this.takeInbox();
  }
  clearInbox(): void { if (this.inboxTimer) { clearInterval(this.inboxTimer); this.inboxTimer = null; } }
  // The inbox items the chat's strip draws (`InboxDrawn`): the ones the queued block does
  // not speak for. Read once per sync; the drawn copy is what the screen holds.
  inboxDrawnRows(): InboxDrawn[] { return inboxDrawnRows(this.inbox); }
  // ── Two queues meet at a turn's end: the person's (`queue`, delivered at
  // the next round boundary) and the inbox (`inbox`, never inside a turn but for the
  // ends of the model's own shells, `takeShellEnds`).
  // Every item waiting in the inbox lands at once, each as its own row — on
  // screen, in the model's history (role 'bg', its `<label> finished:` line
  // saying what it is), in the journal — and, with the chat closed, in the
  // unread count and one alert. `keepLast` leaves the last item to `send`, which
  // draws it as the follow-up turn's message. Returns what it took.
  // The screen and the journal keep an item's plain text; the model's history keeps it
  // framed (`frameItem`) — but a peer message, whose row is its own honest block (the
  // head and the fence the model reads: `framePeer`).
  landInbox(keepLast = false): Array<{ text: string; framed: string; jobLines?: number; from?: { peer: string } }> {
    const taken = this.inbox.map((i) => {
      const framed = frameItem(i, i.nonce);
      return {
        text: i.from.what === 'peer' ? framed : i.text,
        framed,
        ...(i.job?.lines != null ? { jobLines: i.job.lines } : {}),
        ...(i.from.what === 'peer' ? { from: { peer: i.from.label } } : {}),
      };
    });
    const items = taken.map((i) => i.text);
    if (!items.length) return [];
    for (const i of this.inbox) if (i.kind === 'question' && i.askId && openAsks.has(i.askId)) this.readAsks.push(i.askId);
    for (const i of this.inbox) {
      const id = i.from.what === 'shell' ? i.job?.id : undefined;
      if (id && this.jobById(id)?.by === 'model') this.landedEnds.add(id);
    }
    this.inbox = [];
    this.clearInbox();
    this.syncInbox();
    const rows = keepLast ? taken.slice(0, -1) : taken;
    if (rows.length) {
      // The author rides the row event (`by`, absent = the person's own line): a peer
      // message names the sending session, exactly as its listing shows it.
      for (const q of rows) this.journal({ t: 'row', role: 'bg', text: q.text, ...(q.from ? { by: q.from } : {}) });
      this.setRows((cur) => [...cur, ...rows.map((q): ChatMsg => ({ role: 'bg', content: q.text, ...(q.from ? { from: q.from } : {}), ...(q.jobLines != null ? { jobLines: q.jobLines } : {}) }))]);
      this.api = [...this.api, ...rows.map((q): ChatMessage => ({ role: 'bg', content: q.framed }))];
      // A result is read like an answer: `done` in the picker until a chat shows it.
      const at = new Date().toISOString();
      this.answeredAt = at;
      if (this.shows()) this.seenAt = at;
      this.persist();
    }
    // The chat: with the chat closed, the unread count grows by every item and one alert
    // names the first (`(+N more)`).
    this.emit({ type: 'inbox', items, shown: this.port?.open() ?? false });
    this.deps.notify();
    // A child's own `notify` is empty: the host hears of its new rows through the tree.
    if (this.parent) this.treeChanged(this.parent);
    return taken;
  }
  // The one part of the inbox a running turn takes: the ends of the background shells the
  // model started (`wake`), for its next request, in the order they ended. `readyShellEnds`
  // is what waits; `takeShellEnds` takes the list the request carries and nothing else —
  // an end that arrived after the request was built waits for the next one. What is taken
  // leaves the tree now, read by the request that carries it; what is left waits for
  // the turn's end — a quiet end too (a kill the person or the model asked for), which
  // tells the model nothing it is waiting for. The caller draws and journals them where
  // the model reads them.
  readyShellEnds(): Array<InboxItem & { nonce: string }> {
    return this.inbox.filter((i) => i.kind === 'result' && i.from.what === 'shell' && i.wake === true && !i.quiet);
  }
  takeShellEnds(ready = this.readyShellEnds()): Array<InboxItem & { nonce: string }> {
    if (!ready.length) return [];
    this.inbox = this.inbox.filter((i) => !ready.includes(i));
    this.syncInbox();
    if (!this.inbox.length) this.clearInbox();
    let read = false;
    for (const i of ready) {
      const id = i.job?.id ?? i.from.key;
      // The end was toasted already; no wake toast follows it.
      this.toastedEnd.delete(id);
      if (this.unreadJobs.delete(id)) read = true;
    }
    if (read) this.treeChanged(this);
    return ready;
  }
  // Another part of the inbox a running turn takes: a child's result (a task's, or a
  // subagent's — `what: 'task' | 'subagent'`), for the run's next request, in the order
  // they landed. `readyChildResults` is what waits; `takeChildResults` takes exactly the
  // list the request carried — a result that arrived after it was built waits for the
  // next one. A quiet result (a stopped child) stays out: the person asked for no more,
  // and it lands as a row at the turn's end, the ordinary rule. What is taken leaves the
  // inbox when the request goes out, so the turn-end `takeInbox` delivers it no second
  // time; no separate flag is kept — removal IS the delivery. Idle wakening is untouched:
  // this only meets a result with a turn that is ALREADY running.
  readyChildResults(): Array<InboxItem & { nonce: string }> {
    return this.inbox.filter((i) => i.kind === 'result' && (i.from.what === 'task' || i.from.what === 'subagent') && !i.quiet);
  }
  takeChildResults(ready = this.readyChildResults()): Array<InboxItem & { nonce: string }> {
    if (!ready.length) return [];
    this.inbox = this.inbox.filter((i) => !ready.includes(i));
    this.syncInbox();
    if (!this.inbox.length) this.clearInbox();
    return ready;
  }
  // Another part of the inbox a running turn takes: a pipeline trigger, for the run's
  // next request. A trigger is outside data like a shell's end, so it never becomes the
  // person's queue and never a turn of its own while one runs; `takePipelineTriggers`
  // takes exactly the list the request carried.
  readyPipelineTriggers(): Array<InboxItem & { nonce: string }> {
    return this.inbox.filter((i) => i.kind === 'message' && i.from.what === 'pipeline' && !i.quiet);
  }
  takePipelineTriggers(ready = this.readyPipelineTriggers()): Array<InboxItem & { nonce: string }> {
    if (!ready.length) return [];
    this.inbox = this.inbox.filter((i) => !ready.includes(i));
    this.syncInbox();
    if (!this.inbox.length) this.clearInbox();
    return ready;
  }
  // A y/n or a question waiting for the person holds the inbox (it lands once
  // answered); so does a running turn, a `!command` or a slash command, and a
  // queued message about to go out, which carries the inbox itself — except on a
  // sleeping child, where a kept queue holds nothing: what one of its own children
  // answers settles by the ordinary landing rules there and then — one wake turn
  // whose text is the result with `ai.backgroundFollowUp` on, rows at once with it
  // off — and the queued message rides that wake along (`afterAnswer`). A draft in
  // the field and a closed chat hold nothing.
  inboxHeld(): boolean { return this.busy || !!this.confirm || !!this.question || (this.queue.length > 0 && !this.idle); }
  // The turns the home session has started from its inbox while left, since the person
  // last wrote there or took it back on screen.
  private leftWakes = 0;
  private leftMax(): number {
    const v = (this.deps.config().ai as { leftMaxWakes?: unknown } | undefined)?.leftMaxWakes;
    return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : LEFT_MAX_WAKES;
  }
  // The session a conversation belongs to: itself, or the one above a subagent.
  private homeSession(): Conversation {
    let c: Conversation = this;
    while (c.parent) c = c.parent;
    return c;
  }
  // May this conversation start a turn from its inbox now? A session on screen
  // always may; a left one (`headless`) spends one budget for its whole tree.
  private mayStartInboxTurn(): boolean {
    const home = this.homeSession();
    return !home.headless || home.leftWakes < home.leftMax();
  }
  resetLeftWakes(): void { this.homeSession().leftWakes = 0; }
  // May the end of a shell the model started start a turn of the model by itself? A
  // session, or a subagent the person started under one; idle and with no question
  // drawn (`inboxHeld`, checked by the caller). Whether a left session has budget
  // left is `mayStartInboxTurn`'s question, not this one.
  private mayWake(): boolean {
    if (this.kind !== 'session' && (this.spawnedBy ?? 'model') !== 'person') return false;
    const home = this.homeSession();
    // A question or y/n drawn in the session above holds a subagent's wake too.
    return !(this !== home && (home.question || home.confirm));
  }
  // A line in the list and the journal that is neither the person's nor the model's.
  private noteRow(text: string): void {
    this.journal({ t: 'row', role: 'note', text });
    this.setRows((cur) => [...cur, { role: 'note', content: text }]);
  }
  // What the inbox's landing stands on, read in one place (`takeInbox` decides with it,
  // and `inboxWantsTurn` asks it): which items start a turn, which are held back, and
  // whether a left session's budget (`ai.leftMaxWakes`) caps the landing.
  // Quiet items start nothing: the item the follow-up turn answers is never one of them.
  // An item that cannot start a turn lands as a row: a quiet one, and the end of a
  // background shell that may not wake the model now (`mayWake`).
  private inboxGate(mode: 'turn' | 'rows'): {
    trigger: boolean;
    starts: (i: InboxItem) => boolean; idle: Array<InboxItem & { nonce: string }>; shellEnds: Array<InboxItem & { nonce: string }>;
    capped: boolean; turn: boolean;
  } {
    const ai = this.deps.config().ai as { backgroundFollowUp?: unknown; peerFollowUp?: unknown } | undefined;
    const followUp = ai?.backgroundFollowUp !== false;
    // A peer message reads its own knob beside `ai.backgroundFollowUp`, the same `!== false`
    // default semantics; unset it follows `ai.backgroundFollowUp`'s value. One waist read:
    // only where peer landings decide (`starts` and `mayFollow`).
    const peerFollowUp = ai?.peerFollowUp !== undefined ? ai.peerFollowUp !== false : followUp;
    // A pipeline trigger always wakes a pipeline run — the trigger is the work, and a run
    // that took it as a row would wait forever for a turn that never comes. It starts its
    // turn whatever `ai.backgroundFollowUp` says, spends no budget of a left session and is
    // never capped by one; every other item keeps that policy and the cap below.
    const trigger = this.inbox.some((i) => !i.quiet && i.from.what === 'pipeline');
    const may = this.mayWake();
    // A peer message starts a turn by its own knob (`ai.peerFollowUp`); a quiet one
    // never starts, and a shell's end only its own `wake` may.
    const starts = (i: InboxItem): boolean =>
      !i.quiet && (i.from.what === 'peer' ? peerFollowUp : i.from.what !== 'shell' || (i.wake === true && may));
    const idle = this.inbox.filter((i) => !starts(i));
    const shellEnds = this.inbox.filter((i) => i.from.what === 'shell' && i.wake === true && !i.quiet);
    // The batch may spend a turn when at least one item it would send is on its kind's own
    // knob: a pipeline trigger always (it is the work the run exists for), a peer message
    // `ai.peerFollowUp`, the rest `ai.backgroundFollowUp`. A task's or a subagent's result
    // follows `ai.backgroundFollowUp`, not the shell-wake rule: `mayWake` gates the ends of
    // the model's own shells alone.
    const mayFollow = (i: InboxItem): boolean => i.from.what === 'pipeline' || (i.from.what === 'peer' ? peerFollowUp : followUp);
    const wantsTurn = idle.length < this.inbox.length && this.inbox.some((i) => starts(i) && mayFollow(i));
    // A left session's budget (`ai.leftMaxWakes`) bounds the turns it starts from its
    // inbox on its own. The cap holds a landing in every mode: a park lands what it holds
    // (`takeInbox('rows')`), and that landing says the cap was hit.
    const capped = wantsTurn && !trigger && !this.mayStartInboxTurn();
    return { trigger, starts, idle, shellEnds, capped, turn: mode === 'turn' && wantsTurn && !capped };
  }
  // Would the inbox start a turn now? Nothing holds it, an item in it would start a turn,
  // and the session has the budget for it. The registry's quiescence reads it, so a left
  // session whose landing is about to wake it is not parked first.
  inboxWantsTurn(): boolean {
    if (!this.inbox.length || this.inboxHeld()) return false;
    if (this.kind === 'subagent' && (this.spawnedBy ?? 'model') === 'person' && !this.idleNow) return false;
    return this.inboxGate('turn').turn;
  }
  // Takes the inbox when nothing holds it: the items land, and ONE follow-up turn
  // runs for all of them (`ai.backgroundFollowUp`, true unless set false; false
  // keeps the rows, read with the person's next message). A pipeline trigger always
  // starts that turn: it is the work the run exists for. `rows` lands what waits
  // and starts no turn for it.
  // A subagent the person started starts that follow-up through its schedule (`resume`), like
  // any later turn of it, and only from rest: what reaches it before then waits for a turn's
  // end (`atEnd`: its turn has just ended, the one moment it is not at rest yet). One the
  // model started waits for no turn of its own: what reaches it lands as rows at once, and
  // only a message addressed to it starts its turn. true when a turn was started.
  takeInbox(mode: 'turn' | 'rows' = 'turn', atEnd = false): boolean {
    if (!this.inbox.length) { this.clearInbox(); return false; }
    if (this.inboxHeld()) return false;
    if (this.kind === 'subagent' && (this.spawnedBy ?? 'model') === 'person' && !this.idleNow && !atEnd) return false;
    const { starts, idle, shellEnds, trigger, capped, turn } = this.inboxGate(mode);
    const home = this.homeSession();
    // Quiet items go first, so the item the follow-up turn answers is never one of them.
    if (idle.length && idle.length < this.inbox.length) this.inbox = [...idle, ...this.inbox.filter(starts)];
    // A turn driven by the ends of the model's own shells alone is a woken turn: it counts
    // until the person writes, and the person is told. At the cap the landing only lands,
    // and the person is told that instead.
    const woken = turn && this.inbox.filter(starts).every((i) => i.from.what === 'shell');
    if (turn && !trigger && home.headless) home.leftWakes++;
    // The budget the cap's words name: what the home session has actually spent, so a
    // lowered `ai.leftMaxWakes` mid-run cannot make the sentence state a count that is not
    // the one spent.
    const spent = home.leftWakes;
    if (woken || (capped && shellEnds.length > 0)) {
      const names = shellEnds.map((i) => i.from.label).join(', ');
      for (const i of shellEnds) {
        this.emit({ type: 'shell-wake', job: i.job?.id ?? i.from.key, command: i.job?.command ?? '', woke: woken });
        // The person is told: how it ended, and whether the model was woken by it.
        const ended = this.jobById(i.job?.id ?? i.from.key);
        const end = ended ? `${ended.id} ${jobHow(ended)} after ${formatDuration(ended.ms)}` : `${i.from.label} ended`;
        try {
          const id = i.job?.id ?? i.from.key;
          const endTold = this.toastedEnd.delete(id);
          const how = woken ? 'waking the model' : `left — the model was woken ${times(spent)} in a row without a message from you`;
          this.deps.showMessage(endTold ? `${id} — ${how}` : `${end} — ${how}`);
          if (!endTold) this.toldWake.add(id);
        } catch { /* a toast is never fatal */ }
      }
      this.noteRow(woken
        ? `${names} ended — waking the model`
        : `${names} ended — left — the model was woken ${times(spent)} in a row without a message from you, so it reads this with your next message`);
    }
    // A left session past its budget lands what reached it as rows, and the person is told
    // that the model reads them with the next message.
    if (capped && shellEnds.length === 0) {
      const line = `left — the model was woken ${times(spent)} in a row without a message from you, so it reads this with your next message`;
      try { this.deps.showMessage(line); } catch { /* a toast is never fatal */ }
      this.noteRow(line);
    }
    if (!turn) { this.landInbox(); this.settleReadAsks(); return false; }
    const last = this.landInbox(true).at(-1)!;
    const options: SendOptions = { fromInbox: true, framed: last.framed, ...(last.from ? { from: last.from } : {}), ...(last.jobLines != null ? { jobLines: last.jobLines } : {}) };
    if (this.staying && this.resume) {
      this.idleNow = false;
      this.parent?.treeChanged(this.parent);
      this.resume(last.text, { options });
    } else void this.send(last.text, options);
    return true;
  }
  // The person's message starts a turn of a subagent: what waits in the inbox lands as
  // rows just ahead of it, and the turn reads them with it.
  landInboxAhead(): void {
    this.landInbox();
  }
  // A turn, a `!command` or a slash command has ended. The person's queued
  // messages go first, in order, and the first carries the inbox: its rows land
  // just ahead of it, so the model reads them together and no turn is spent on
  // them alone. With nothing queued the inbox is taken as it is. A stopped run
  // takes the queue up the same way: the stop ends the work, not what the person
  // typed behind it, so its head starts a new turn (`steered`) and the rest
  // stays queued. A failed run sends nothing: the queue goes back into the field
  // (the chat's `restoreQueue`, on the `turn-end` event every caller emits just
  // before this), or into the kept draft of a conversation no view holds (below),
  // and the inbox lands as rows only. A turn that ended at a limit (`atLimit`)
  // sends the queue as usual, but with nothing queued lands the inbox as rows
  // only too: a follow-up turn would take the place of its `⏎ continue`, and the
  // continued turn reads the rows.
  afterTurn(ok: boolean, atLimit = false): void {
    // The questions this turn read and did not answer get no answer.
    this.settleReadAsks();
    // The run's end is `lastEnd`, set by every caller before `turn-end` and this call:
    // what its outcome says of the end outweighs whatever a caller words `ok` as (a
    // command's "not stopped" reads a FAILED run as ok).
    const failed = this.lastEnd?.outcome === 'failed';
    const stopped = this.lastEnd?.outcome === 'stopped';
    // A screen that waited for this turn opens now — or, the turn stopped or
    // failed, never (src/runtime/screens.ts). Not for a conversation the chat left: the
    // screen is another session's, and what this one deferred went at the leave. The
    // rule reads `headless`, not the port: `/clear` closes a conversation, port and all,
    // before its stopped turn gets here, and that turn still drops what it deferred.
    if (!this.headless) this.deps.screens()?.afterTurn(ok && !failed && !stopped);
    // A session the chat left, its record gone missing while the run went on: the note
    // is said in its own rows once, so the person finds it on returning.
    if (this.headless) this.sayMissingMemory();
    // A conversation the chat left has no view to put its queue back into the field (the
    // chat's `restoreQueue` is unbound with the view) and nobody to show a take-up turn
    // to: however the run ended, the texts go ahead of the kept draft, the order the view
    // uses, so they are saved with the session and come back on attach. A queue left here
    // would hold the session, and its lock, for as long as the person stays away.
    if (this.headless && this.queue.length) {
      const texts = this.restoreQueue()!;
      this.keptDraft = [...texts, this.keptDraft].filter((t) => t.trim()).join('\n\n');
    }
    // The take-up lives here, once, for a conversation's own queue (the person's): a
    // stopped run's queue goes out exactly as one that ended well's does (its `lastEnd`
    // says the run's end) — the stop ends the work, not what was typed behind it. A
    // child's queue is its scheduler's (`afterAnswer`), and a pause keeps what waited in
    // it for the next wake. A failed run never takes the queue up, whatever its caller's
    // `ok` says: the texts come back to the person — the field (the chat's failed restore)
    // or the kept draft (the branch above).
    // The inbox's mode is read from that same end below: a failed or stopped run lands
    // it rows-only, whatever `ok` says — an interrupt adds no follow-up.
    if ((ok || stopped) && !failed && this.queue.length && !this.staying) {
      setTimeout(() => {
        const next = this.queue.shift();
        // ↑ took it back meanwhile. What lands then is the inbox: for a stopped run as
        // rows only — the interrupt adds no follow-up.
        if (!next) { this.takeInbox(stopped ? 'rows' : 'turn'); return; }
        if (!this.hasOwn()) this.held = false;
        this.syncQueue();
        if (!this.confirm && !this.question) this.landInbox();
        // The model reads it framed as written while the turn that just ended ran
        // (`frameSteered`, previous-turn variant); the row and the journal keep the text.
        void this.send(next.text, { steered: true });
      }, 0);
    } else if (ok && !stopped && !failed && !atLimit) setTimeout(() => this.takeInbox(), 0);
    else {
      // A pipeline trigger is the work the run exists for: it wakes the run even after a
      // turn that ended at a limit or failed. A child's failure wakes a FAILED turn's
      // end too — the SESSION's own: the child sleeps with its history, its result
      // carries the route back to it, and as a row alone the work would wait for a
      // message that never comes. A child conversation does not answer for its own
      // grandchildren here — it reads what waits when it is next woken. A limit's ⏎
      // continue and a stopped turn's silence stay the person's own. A waking take is
      // deferred a macrotask, so the run that just ended unwinds before the next one
      // starts.
      if (this.inbox.some((i) => !i.quiet && i.from.what === 'pipeline')) setTimeout(() => this.takeInbox(), 0);
      else if (failed && this.kind === 'session' && this.inbox.some((i) => !i.quiet && i.childOutcome === 'failed')) setTimeout(() => this.takeInbox('turn'), 0);
      else this.takeInbox('rows');
    }
  }

  // ── what waits: the person's queue
  // When a queued message reaches the model in a running turn — the one rule the
  // delivery and the queue line share. The rule is pure (`./queue-wait.ts`), so a client
  // reading the queue off the read side draws the same boundary the brain delivers by.
  queueWait(list: readonly Queued[], at: number): QueueWait {
    return queueWait(list, at, (m) => imagesInText(m.text, this.images).length > 0, this.held);
  }
  syncQueue(): void {
    this.queuedDrawn = this.queue.slice();
    this.changed(true);
    this.deps.notify();
  }
  // The inbox's drawn copy, beside the queue's: what the strip reads. Every change of the
  // inbox moves it — an item landing in it draws its row; one the model reads (a take)
  // loses it the moment it leaves. Nothing to move tells nobody.
  syncInbox(): void {
    const next = this.inboxDrawnRows();
    if (JSON.stringify(next) === JSON.stringify(this.inboxDrawn)) return;
    this.inboxDrawn = next;
    this.changed(true);
    this.deps.notify();
  }
  // The waiting inbox items as the strip draws them, as the snapshot carries them
  // (a readonly list; the mutable mirror is `inboxDrawn`).
  inboxDrawnReadonly(): readonly InboxDrawn[] { return this.inboxDrawn; }
  // ⏎ while an answer is coming: queued instead of dropped. A parent model's words to its
  // child are queued the same way, with their author kept (`by`) so the frame at the
  // delivery never reads them as the person's. The queue's hold flag is never set here: a
  // message typed into an empty queue is always non-held.
  enqueue(text: string, by?: ReceiveFrom): void { this.queue.push({ text, ...(by ? { by } : {}) }); this.syncQueue(); }

  // ── the sibling channel's spin cap (`SIBLING_SEND_MAX`)
  // How many `tell(from)` sends one child made in the turn now running: the count is this
  // conversation's own (never module state) and a turn of it starts it clean. The sender
  // is counted by its node key — labels repeat.
  private siblingSends: { turn: number; counts: Map<string, number> } = { turn: -1, counts: new Map() };
  siblingSendCount(key: string): number {
    if (this.siblingSends.turn !== this.turn) this.siblingSends = { turn: this.turn, counts: new Map() };
    return this.siblingSends.counts.get(key) ?? 0;
  }
  // One accepted message more from the sender `key`.
  countSiblingSend(key: string): void {
    if (this.siblingSends.turn !== this.turn) this.siblingSends = { turn: this.turn, counts: new Map() };
    this.siblingSends.counts.set(key, (this.siblingSends.counts.get(key) ?? 0) + 1);
  }

  // ── the peer channel's spin cap (`PEER_SEND_MAX`)
  // How many messages this conversation sent to one named session in the turn now
  // running: the count is this conversation's own (never module state) and a turn of it
  // starts it clean. The target is counted by its title — the name the listing shows.
  private peerSends: { turn: number; counts: Map<string, number> } = { turn: -1, counts: new Map() };
  peerSendCount(title: string): number {
    if (this.peerSends.turn !== this.turn) this.peerSends = { turn: this.turn, counts: new Map() };
    return this.peerSends.counts.get(title) ?? 0;
  }
  // One accepted message more to the session named `title`.
  countPeerSend(title: string): void {
    if (this.peerSends.turn !== this.turn) this.peerSends = { turn: this.turn, counts: new Map() };
    this.peerSends.counts.set(title, (this.peerSends.counts.get(title) ?? 0) + 1);
  }
  // ↑ on an empty field: the last queued message back for editing; null with none.
  takeBackLast(): string | null {
    const last = this.queue.pop();
    if (!last) return null;
    this.takeBackOwnReset();
    this.syncQueue();
    return last.text;
  }
  // Whether any OWN item (no `by`) is queued: ⇥'s reach and ↑'s take-back both stop here.
  private hasOwn(): boolean { return this.queue.some((m) => !m.by); }
  // The hold's reset rule: a queue left with no own item holds nobody.
  private takeBackOwnReset(): void { if (!this.hasOwn()) this.held = false; }
  // ⇥ on the empty field in a turn: the person's own queued messages wait for the turn's
  // end, or go at the next step again. false with nothing own queued — an authored item
  // is outside the flag's reach.
  toggleHold(): boolean {
    if (!this.hasOwn()) return false;
    this.held = !this.held;
    this.syncQueue();
    return true;
  }
  // ↑ on an empty field: EVERY own queued text back, in queue order, removed from the
  // queue; authored items stay queued. null with none own. The hold dies with the queue
  // it described — a re-queued line starts unheld.
  takeBackAllOwn(): string[] | null {
    if (!this.hasOwn()) return null;
    const texts: string[] = [];
    const rest: Queued[] = [];
    for (const m of this.queue) {
      if (m.by) rest.push(m);
      else texts.push(m.text);
    }
    this.queue = rest;
    this.held = false;
    this.syncQueue();
    return texts;
  }
  // The queue's texts in order, the queue emptied; null when nothing was queued. It is
  // what a run that sends nothing hands back: the field (the chat's failed restore) or
  // the kept draft of a conversation no view holds. An empty queue holds nobody: the
  // flag dies here.
  restoreQueue(): string[] | null {
    if (!this.queue.length) return null;
    const texts = this.queue.map((m) => m.text);
    this.queue = [];
    this.held = false;
    this.syncQueue();
    return texts;
  }

  // ── recall and the meter
  // The items the history holds, computed once per history (`api` is
  // replaced, never mutated) — hashing every result on every render would not do.
  recallItems(): BulkyItem[] {
    const api = this.api;
    let items = this.itemsCache.get(api);
    if (!items) { items = bulkyItems(api, recallLimits(this.deps.config().ai).minChars, resultData); this.itemsCache.set(api, items); }
    return items;
  }
  // What the host kept of the conversation's bulky items — the journal's record of the
  // data /compact takes out of the model's history (./recall-kept.ts), and the files the
  // image store still holds. Built once per change of everything it reads: the journal
  // file's stamp (its size and its last write), the count of the session's images, the
  // image store's own stamp and `ai.recall.minChars` — each read at every call, any of
  // them moving rebuilds, and with sessions off (no journal file) the rest of the key
  // still says when. `own` is how the conversation's journal lines are tagged where they
  // ride another file — the same rule `journalRaw`'s wiring reads (./conversation-turn.ts).
  keptRecallItems(): BulkyItem[] {
    const stamp = this.journalStamp(this.sessionId);
    const minChars = recallLimits(this.deps.config().ai).minChars;
    const key = [stamp ? `${stamp.size}:${stamp.mtimeMs}` : '', this.images.size, minChars, imageStoreStamp()].join('\u0000');
    const cached = this.keptCache;
    if (cached && cached.key === key) return cached.items;
    const rows = this.journalRowsWhole(this.sessionId);
    const own: JournalOwn | null = this.kind === 'task' ? { task: this.label } : this.kind === 'subagent' && !this.subJournalId ? { subagent: this.label } : null;
    // The bytes stay out of the cache: an item resolves its content through this seam — a
    // journal read again — when a recall asks, one item's worth per ask.
    const load = (loc: RowLocator): string => rowBytes(this.journalRowsWhole(this.sessionId), loc);
    const items = [
      ...keptResultItems(rows, own, minChars, load),
      ...keptOutputItems(rows, own, load),
      ...keptImageItems([...this.images.values(), ...storedImageRefs()]),
    ];
    this.keptCache = { key, items };
    return items;
  }
  // The model's history as it is SENT: `apiHistory`'s shape with every stubbed item
  // replaced by its stub — for the request, the meter and /compact alike.
  sentHistory(): ChatMessage[] {
    const history = apiHistory(this.api);
    const ai = this.deps.config().ai;
    return recallLimits(ai).enabled ? applyRecall(history, this.recallItems(), this.recall.stubbed, ai) : history;
  }
  // The session's own thinking level, over the model's own `effort` default
  // (./thinking.ts): the third argument of the request's `thinkingOf` resolution. A
  // conversation that keeps none answers undefined and the model's own default runs; a
  // child keeps its parent's (startChild).
  thinkingOverride(): string | undefined { return this.effort; }
  // The model a request of this conversation carries — its own ref, else the first
  // model's.
  effectiveModel(): string | undefined { return this.model ?? baseModel(this.deps.config().ai); }
  // The provider this conversation's model vocabulary is scoped to: the provider its
  // model ref names, the marked-default provider when none is marked. Roles resolve
  // within it and a child never leaves it.
  providerOf(): string | undefined {
    const ai = this.deps.config().ai;
    const ref = this.model ?? baseModel(ai);
    return (ref ? resolveRef(ai, ref).provider : undefined) ?? markedDefaultId(ai);
  }
  contextWindow(): number { return modelWindow(this.deps.config().ai, this.effectiveModel()); }
  // What this conversation's requests end with as the person's screen: the host's
  // per-conversation screen when it keeps one (the daemon's upload, `screenOf`), else
  // the App's one list (`chatContext`). Read at request-build, never kept on the
  // conversation: not in `api`, not in the session, not in the journal.
  screenItems(): ContextItem[] {
    const own = this.deps.screenOf?.(this);
    return own ?? this.deps.screen();
  }
  // How full the model's context is (assistant/context-meter.ts). `extra` is what
  // the history will hold beyond `api` (a turn's transcript so far), and
  // `measure: false` asks for the estimate even when a figure was reported.
  contextReading(screen: ContextItem[] = this.screenItems(), extra: ChatMessage[] = [], measure = true): ContextReading {
    const cfg = this.deps.config();
    const u = measure ? this.usage : null;
    return readContext(
      // The tools the next request will CARRY — with tools on demand, the core ones,
      // what was loaded and the index; not every tool there is.
      // The history as it goes out: a stubbed item counts as its stub, not its content.
      { system: [baseStatic(cfg), this.screensBlock(), this.scope?.drop.includes('agents-md') ? '' : projectBlock(this.project), agentsNowOf(this), skillsNowOf(this)].filter(Boolean).join('\n\n'), memory: this.scope?.drop.includes('memory') ? '' : this.memoryBlock(false), plan: planBlock(this.plan.snapshot(), this.plan.promises()), summary: this.scope?.drop.includes('summary') ? '' : summaryBlock(this.summary), screen: screenBlock(screen), tools: requestTools(this.deps.pluginAiTools() as ToolDef[], toolLoadingMode(cfg.ai), this.toolSet), messages: [...this.sentHistory(), ...extra] },
      this.contextWindow(),
      u ? u.promptTokens + u.completionTokens : undefined,
    );
  }

  // ── what the system prompt reads
  // The plugins' screens the model can open, and the keys the person presses
  // (src/runtime/screens.ts): read from the plugins as they are before each round,
  // so a plugin that joined late, or one disabled or enabled in `:plugins`, is
  // in the next round's list as it now stands. '' with nothing to list.
  screensBlock(): string { return this.scope?.drop.includes('screens') ? '' : (this.deps.screens()?.promptBlock() ?? ''); }
  // The memory as the conversation sees it: its project's facts and the global
  // ones (src/assistant/memory-store.ts), read from the files each time, each
  // marked when the host did not write it (src/assistant/memory-trust.ts).
  memoryLists(): MemoryLists {
    const cfg = this.deps.config();
    const project = this.currentProject();
    const read = (ws: string) => markFacts(ws, readFacts(ws));
    return {
      project: project ? read(workspaceFor(cfg, project, 'project')) : [],
      global: read(workspaceFor(cfg, project, 'global')),
      projectLabel: project ? tildePath(project) : '',
    };
  }
  // The prompt's memory index (src/assistant/system-prompt.ts, `memoryBlock`), from the
  // facts as read now. `say` is false for a LOOK at the context (`contextReading`, the
  // meter and `/context`): a reading never plants a row in the conversation it reads.
  memoryBlock(say = true): string {
    if (say) this.sayMissingMemory();
    const l = this.memoryLists();
    return memoryBlock(l.project, l.global);
  }
  // The record gone missing while the app runs sends nothing, and is said once for the
  // host and once in each conversation that has not said it. A conversation the chat
  // left says it in its own rows only: nobody draws them, so the host's flag stays for
  // the one on screen. A child draws its rows for nobody: it says nothing and spends
  // nobody's flag.
  private sayMissingMemory(): void {
    const missing = memoryRecordNotes('later');
    if (missing.length && !this.parent && !this.memoryMissingSaid && !this.memoryNoteHere) {
      this.memoryNoteHere = true;
      if (!this.headless) this.memoryMissingSaid = true;
      for (const n of missing) this.pluginNote(n);
    }
    if (!missing.length) { this.memoryMissingSaid = false; this.memoryNoteHere = false; }
  }
  // A note is said once: not again when the list already ends in the same one
  // (a continued session that said it before the restart).
  pushProjectNote(note: string): void {
    const said = this.currentRows().findLast((m) => m.role === 'note' && String(m.content ?? '').startsWith('Project instructions:'));
    if (said?.content !== note) this.journal({ t: 'row', role: 'note', text: note });
    this.setRows((cur) => {
      const last = cur.findLast((m) => m.role === 'note' && String(m.content ?? '').startsWith('Project instructions:'));
      return last?.content === note ? cur : [...cur, { role: 'note', content: note }];
    });
    this.deps.notify();
  }
  // The shell's directory was set: read its instructions again and say so when
  // the files picked up changed.
  refreshProject(): void {
    const next = findInstructions(this.deps.config() as Record<string, unknown>, this.shell.cwd());
    const note = instructionsNote(this.project, next, this.contextWindow());
    this.project = next;
    // A scope that drops `agents-md` leaves the block out of the prompt: the note telling
    // the person what the model reads about the project has nothing to say here.
    if (!note || this.scope?.drop.includes('agents-md')) return;
    if (this.inTurn) this.projectNote = note;
    else this.pushProjectNote(note);
  }

  // A plugin's news: a note now, or under the turn's answer when one runs.
  // What a plugin says is redacted here (src/assistant/secrets.ts): a server's URL
  // or a header it names may hold a token.
  pluginNote(raw: string): void {
    const text = redactSecrets(raw);
    if (!text) return;
    if (this.inTurn) { this.laterNotes.push(text); return; }
    this.pushNote(text);
    this.deps.notify();
  }

  // ── images
  imagesInText(text: string): ImageRef[] { return imagesInText(text, this.images); }
  // The next `[Image #N]`: its number, given out on from the last one.
  attachImage(l: LoadedOk): number {
    const ref: ImageRef = { n: ++this.imageSeq, ...l.ref };
    this.images.set(ref.n, ref);
    // Read once, here: the bytes the person attached are the ones sent.
    this.imageData.set(imageKey(ref), dataUrl(ref.mime, l.data));
    // Every state-changing verb tells what it changed: the attachment moves `images` on
    // the pushed read side, and nothing depends on a note riding beside it.
    this.noticeStateChange();
    return ref.n;
  }
  // An image on its way to the provider: the bytes read when it was attached, or —
  // after a restart — read again from its path and checked against its hash. A file
  // gone or changed is said once, in a note (`notes`); the message then goes as its
  // text and `[image unavailable: name]`.
  resolveImage(ref: ImageRef, notes: string[]): ResolvedImage {
    const ai = this.deps.config().ai;
    if (!imageLimits(ai).enabled) return { ok: false, why: 'off' };
    // A model that takes no images: the wire says so in the message's own text (the
    // `off` path's pattern), never a note — the model's modalities are not a file's
    // problem, and nothing here can fix them.
    if (!modelTakesImages(ai, this.effectiveModel())) return { ok: false, why: 'model' };
    const key = imageKey(ref);
    const hit = this.imageData.get(key);
    if (hit) return { ok: true, url: hit };
    const r = readImageData(ref);
    if (r.ok) {
      const url = dataUrl(ref.mime, r.data);
      this.imageData.set(key, url);
      return { ok: true, url };
    }
    if (!this.imageNoted.has(key)) {
      this.imageNoted.add(key);
      // A tool's returned image has no token (`n` 0): it is named by its name.
      notes.push(`${ref.n ? `Image #${ref.n} (${ref.name})` : `The image ${ref.name} a tool returned`} ${r.why === 'missing' ? `is no longer at ${ref.path}` : 'has changed on disk since it was attached'} — the model gets the text of that message without it.`);
    }
    return { ok: false, why: r.why };
  }

  // ── The heavy window (./heavy-window.ts) ── what a live conversation keeps BESIDE the
  // text. A tool result's data and a view record's data stay for the turn they arrived in
  // and HEAVY_KEEP_TURNS finished ones; the text the person reads is never part of it.
  // The shed runs at the turn's boundary — the house's moment, beside the save its end
  // makes — and when a saved history is read in.
  // A turn begins: its place in `api` is the window's next cut.
  noteTurnStart(): void {
    this.apiStarts.push(this.api.length);
    while (this.apiStarts.length > HEAVY_KEEP_TURNS + 1) this.apiStarts.shift();
  }
  // The rows past the window lose their heavy fields: the lists are REPLACED and a shed
  // row is a new object, so a drawn layout keeps every field it was handed. `keepFrom` is
  // where the oldest kept turn begins in `api` — the conversation's own ring while it
  // lives; a list with no ring (a compaction's fresh history) derives it from the list
  // itself (`historyTurnStarts`).
  shedHeavy(keepFrom: number = this.apiStarts[0] ?? historyTurnStarts(this.api)[0] ?? 0): void {
    const api = shedHistory(this.api, keepFrom);
    if (api !== this.api) this.api = api;
    const messages = shedViews(this.messages);
    if (messages !== this.messages) this.setRows(messages);
  }

  // ── Live views (src/assistant/views.ts) ── placing what `turn`/`liveBuf`/`liveSeen`
  // collect.
  placeViews(recs: ViewRecord[]): void {
    this.setRows((cur) => {
      const next = cur.slice();
      for (const rec of recs) {
        const at = next.findLastIndex((m) => callOf(m) === rec.callId);
        // A discarded view keeps its message, drawing nothing: removing it would move
        // the fold id of every message after it.
        const gone = rec.phase === 'discarded';
        const views = gone ? [] : [{ ...rec, turn: this.turn }];
        // A new object every time — the row cache is keyed by the message object — and
        // the role it already has (a `!command` stays `shell`).
        if (at >= 0) next[at] = { ...next[at]!, views, ...(gone ? { discardedCallId: rec.callId } : {}) };
        else if (!gone) next.push({ role: 'view', content: '', views });
      }
      return next;
    });
  }
  flushLive(): void {
    if (this.liveTimer) { clearTimeout(this.liveTimer); this.liveTimer = null; }
    const recs = [...this.liveBuf.values()];
    this.liveBuf.clear();
    if (recs.length) { this.placeViews(recs); this.deps.notify(); }
  }
  // A change that arrives after the chat left this conversation (/clear, /new, /resume)
  // is dropped here, before it touches `liveBuf` / `liveSeen` or arms a flush.
  offerLive(rec: ViewRecord): void {
    if (this.isClosed) return;
    if (!rec.callId) return; // nothing to find this record by again
    this.liveBuf.set(rec.callId, rec);
    const first = !this.liveSeen.has(rec.callId);
    this.liveSeen.add(rec.callId);
    if (first || rec.phase !== 'live') { this.flushLive(); return; }
    this.liveTimer ??= setTimeout(() => this.flushLive(), LIVE_REDRAW_MS);
  }
}

// Who takes the result of a child that `from` started: the first conversation from `from`
// upward that is open and either a session or a child that stays — a living task takes its
// own children's results the way a subagent does, and no result climbs past a sleeper. null
// when none is left.
export function resultRecipient<T extends { parent: T | null | undefined; closed: boolean; staying: boolean }>(from: T | null | undefined): T | null {
  for (let c = from; c; c = c.parent) if (!c.closed && (!c.parent || c.staying)) return c;
  return null;
}

// Who a child's question goes to: the person for a child the person started, else the
// conversation that takes the child's result (`resultRecipient`). null when none is left.
export function parentAskDestination(c: Conversation): 'person' | Conversation | null {
  if ((c.spawnedBy ?? 'model') === 'person') return 'person';
  return resultRecipient(c.parent);
}

// The session the running work belongs to (src/runtime/background-work.ts): the
// owner itself, or for a child the nearest ancestor that is not one — where a plugin's post
// goes too. null outside any conversation's work.
export function workHome(): Conversation | null {
  const owner = workOwner();
  let home = owner instanceof Conversation ? owner : null;
  while (home?.parent) home = home.parent;
  return home;
}

// The line a declared outcome is drawn and journaled as: `Outcome: done · !123`, with
// the summary after the artifact — one line for the person, whatever the model sent.
function outcomeLine(o: Outcome): string {
  const what = [o.artifact, o.summary].filter(Boolean).join(' — ');
  return `Outcome: ${o.status}${what ? ` · ${what}` : ''}`;
}
