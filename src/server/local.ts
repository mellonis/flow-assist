// The brain client that runs in this process: the read/write surface of `./protocol.ts`
// over a live `Brain` (`src/assistant/brain.ts`). The chat drives its conversations
// through it; a socket client implements the same interface over a daemon, and the chat
// is put behind one or the other when it is built.
//
// The client adds no policy of its own: a verb is the conversation's own method, and what
// waits, what runs and how a run's end moves the queue stay in the brain
// (`Conversation.afterTurn`). Its work is to name conversations by a stable id, to tell
// the read side when one of them changes, and to turn what a conversation reports into
// data events.
import fs from 'node:fs';
import path from 'node:path';
import type { Brain } from '../assistant/brain.js';
import { loadedListOf } from '../assistant/loaded-list.js';
import { agentKey, agentMovedNote, recordAgentStart, recordRefusedNote, recordSkillLoad, skillChanged, skillTrusted } from '../assistant/agent-trust.js';
import { findAgents, resolveAgent, type FoundAgent, type PluginAgentSource } from '../assistant/agent-find.js';
import { findScopes } from '../assistant/scope-find.js';
import { canRunPipeline, runPipeline, type PipelineCaller, type PipelineDoorEnv } from '../assistant/pipeline-door.js';
import { findPipelines, personPipelinesDir, removePersonPipeline, writePersonPipeline, type PipelineEntry } from '../assistant/pipeline-defs.js';
import { scopeChainOf } from '../assistant/scope-resolve.js';
import { AGENT_NAME, type AgentSource } from '../assistant/agent-file.js';
import { resolveSkill } from '../assistant/skill-find.js';
import { frameSkill, readSkillBody } from '../assistant/skill-model.js';
import { SKILL_DEFAULT_TEXT, skillBusy, skillMovedNote, skillNotTrustedNote, skillOpenQuestion, skillPluginTrustNote, skillSendFailed, skillSourceWire, skillTrustedNote, skillTrustRequest, skillTyped } from '../assistant/skill-command.js';
import { agentStarterOf } from '../assistant/conversation-turn.js';
import { liveStatus } from '../assistant/registry.js';
import { isStubbed } from '../assistant/recall.js';
import type { Conversation } from '../assistant/conversation.js';
import type { AskIdentity, AskQuestion, AskState } from '../assistant/ask.js';
import { AUTO_CYCLE, type AutoMode } from '../assistant/auto.js';
import { leakBytes, leakCountsOn, leakRegister } from '../assistant/leak-counts.js';
import { telemetryGauge } from '../assistant/memory-telemetry.js';
import { askClock } from '../assistant/child-ask-guard.js';
import { imagesInText } from '../assistant/images.js';
import { pushHistory } from '../assistant/prompt-history.js';
import type { ChatMsg, Outcome, PendingConfirm } from '../assistant/conversation-types.js';
import { outcomeStamps } from '../assistant/outcome.js';
import { archiveSession, bySomeone, closeSession, cutTitle, dropEmptyDirs, JOURNAL_DAYS, KEEP_SESSIONS, listSessions, loadSession, moveSessionToProject, pruneSessions, removeSession, renameSession, searchText, sessionFingerprint, sessionRows, sessionTitle, sweepJournals, acquireLock, unarchiveSession, type ArchiveOutcome, type MoveOutcome, type RemoveOutcome, type RenameOutcome, type SessionInfo, type SessionRow, type UnarchiveOutcome } from '../assistant/sessions.js';
import { cleanCutApi, closeOpenTurn } from '../assistant/btw.js';
import { backgroundCommand } from '../assistant/background-bang.js';
import { abortInteractiveRun, landInteractiveRun, startBackgroundShell, startInteractiveRun } from '../assistant/conversation-shell.js';
import { redactSecrets } from '../assistant/secrets.js';
import { imageLimits, loadImageFile, modelTakesImages } from '../assistant/images.js';
import { capItems, cleanItem, type ContextItem } from '../assistant/screen-context.js';
import { scheduleChild } from '../assistant/child-schedule.js';
import { acceptFact } from '../assistant/memory-trust.js';
import { readFacts, removeFact, writeIndex } from '../assistant/memory-store.js';
import { purgePluginMemories } from '../runtime/services/memory.js';
import { pluginListing, pluginRemoveNote, pluginTrustNote, pluginsDirUnknown } from '../loader/plugin-words.js';
import type { PluginRepo } from '../loader/repo.js';
import { shownName, trustPlugin, untrustPlugin } from '../loader/trust.js';
import { hostStateDir, inConfigJson, inModelShell, setConfigValue, unsetConfigValue } from '../config/load.js';
import { workspaceFor } from '../assistant/workspace.js';
import { cdChatTarget, createShellState, realOf, shellRoots } from '../assistant/shell.js';
import { keepSpoke } from '../assistant/conversation-session.js';
import { exportDest, exportDoc, exportDone, exportNothing, exportRefusal, writeExport } from '../assistant/export-command.js';
import { readJournal, type JournalEvent } from '../assistant/journal.js';
import { journalPath, subJournalPath } from '../assistant/session-paths.js';
import type { ViewRenderers } from '../assistant/views.js';
import { jobConsoleData } from '../assistant/console-view.js';
import { modelChoice, modelPanelRows, modelRows } from '../assistant/model-roles.js';
import { EFFORT_RESET, NO_THINKING_SHAPE, effortChoices, effortLevel, effortPanelRows } from '../assistant/thinking.js';
import type { AgentTrustOutcome, AnswerOutcome, AttachImageOutcome, Attached, BrainClient, BrainEvent, BrainSnapshot, AskData, CdOutcome, CdTarget, ChildDraw, ChildrenData, ChildRow, ConnectionState, ContextData, ConversationInfo, ConversationStatus, ConvDraw, DaemonReport, EngineState, ExportSessionOutcome, ForkOutcome, InteractiveRecord, JobOutput, JobRow, LoadedOutcome, LoadedSkill, MaintenanceOutcome, MarkReadOutcome, MemoryData, MemoryRow, NewSessionCarry, OpenOutcome, PathCompleteOutcome, PluginListOutcome, PluginRemoveOutcome, PluginTrustOutcome, QueuedData, RestoreQueueOutcome, RowData, ScreenItem, ScreenOpenedResult, ShellData, ShellWorld, SkillLoadOutcome, StartChildOutcome, StartChildSpec, SnapData, TakeBackAllOwnOutcome, TakeBackOutcome, WriteOrigin, WriteOutcome } from './protocol.js';
import type { FactRow } from '../assistant/memory-store.js';
import { IMAGE_TOKENS_MAX, WATCH_CHILDREN_MAX, WATCH_ROWS_BYTES, WATCH_ROWS_MAX, emptyDraw } from './protocol.js';
import { reloadConfig } from '../config/reload.js';
import { completePath as completeWord, lastWord, listDirectory } from '../config/fieldcomplete.js';
import type { ReloadOutcome } from './protocol.js';
import { PipelineRuns } from '../assistant/pipeline-runs.js';
import { ScheduleEngine, listEntries, scheduleAdd as addEntry, schedulePause as pauseEntry, scheduleRemove as removeEntry, scheduleResume as resumeEntry } from '../assistant/schedules.js';
import { listTriggers, RULE_NAME } from '../assistant/triggers.js';
import { fireTrigger, type TriggerOutcome, type TriggerRunHost } from '../assistant/trigger-engine.js';
import type { CanRun, PipelineDetailReply, PipelineLaunchOutcome, PipelineLaunchSpec, PipelineListReply, PipelineRecoverOutcome, PipelineRunOptions, PipelineRunResult, PipelineRunsReply, PipelineTriggerOutcome, PipelineTriggerSpec, ScheduleEntryRow, ScheduleSpec, TriggerRow } from './protocol.js';

// The longest a rule name the verbs take may be: a plain word a person types, never a
// pasted paragraph parked in their config.
const TRIGGER_RULE_MAX = 64;

// A rule name shown in a refusal: control characters flattened, and clipped so a long
// name is never echoed whole.
const shownRule = (rule: string): string => {
  const flat = rule.replace(/[\u0000-\u001f\u007f]/g, ' ');
  return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat;
};

// The line a y/n puts in front of the person: the host's own title when it has one, else
// the command the call stands for, else the tool and its arguments.
const confirmBody = (r: PendingConfirm): string =>
  r.title ?? r.command ?? r.line ?? `${r.name}(${r.args})`;

// The question on the page the person is on: a wizard past its last page shows the
// submit page, whose own words are the last question's.
const questionBody = (s: AskState): string =>
  s.questions[Math.min(Math.max(s.index, 0), s.questions.length - 1)]?.question ?? '';

// The chat above an ask, as the menu's card draws it: the owner's drawn rows just before
// the question, non-empty content only, each passed through `redactSecrets` at the door
// and flattened to one line, cut to 200 code points with an ellipsis, and the last five
// kept in the order the chat shows them. Absent when the tail is empty — never an empty
// list.
const ABOVE_ROWS = 5;
const ABOVE_CHARS = 200;
function aboveTail(rows: readonly RowData[]): string[] | undefined {
  const tail: string[] = [];
  for (let i = rows.length - 1; i >= 0 && tail.length < ABOVE_ROWS; i--) {
    const content = rows[i]?.content;
    if (typeof content !== 'string' || !content.trim()) continue;
    // A drawn row is a whole message: one entry is one LINE, so runs of whitespace
    // (newlines included) collapse to a single space before the cut.
    const line = redactSecrets(content).replace(/\s+/g, ' ').trim();
    if (!line) continue;
    // Cut by CODE POINT, never by UTF-16 unit: a half surrogate would make the whole
    // payload unreadable to a client's JSON decoder. 199 code points + `…` = 200.
    const points = [...line];
    tail.push(points.length > ABOVE_CHARS ? `${points.slice(0, ABOVE_CHARS - 1).join('')}…` : line);
  }
  return tail.length ? tail.reverse() : undefined;
}

// The field an ask gains from its owner's rows: present only when a tail exists, so an
// empty chat sends no `above` at all.
const aboveOf = (rows: readonly RowData[]): { above?: string[] } => {
  const above = aboveTail(rows);
  return above ? { above } : {};
};

// The pipeline names the person's own settings turn off: `pipelines.disabled`, read as
// the list the door reads it.
const disabledPipelinesOf = (config: Record<string, unknown>): readonly string[] => {
  const raw = (config as { pipelines?: { disabled?: unknown } }).pipelines?.disabled;
  return Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string') : [];
};

// Which lever turns a definition off, as the daemon's own config reads it: the definition's
// `disabled: true` first (it stands whatever the list says), else the person's
// `pipelines.disabled` list; undefined when the pipeline is on.
function pipelineOffOf(entry: PipelineEntry, config: Record<string, unknown>): 'file' | 'you' | undefined {
  if (entry.def?.disabled) return 'file';
  return disabledPipelinesOf(config).includes(entry.name) ? 'you' : undefined;
}

// The entry as the daemon's reply carries it: its `off` mark is the daemon's word from the
// config it holds, so a client's own copy of the list never decides the state.
function withPipelineOff(entry: PipelineEntry, config: Record<string, unknown>): PipelineEntry {
  const off = pipelineOffOf(entry, config);
  return off === undefined ? entry : { ...entry, off };
}

// Two reads of one conversation's ask say the same thing: the same kind, the same words
// and the same node and path (the event carries no path, but a second child at the same
// depth asking the same words is a different wait).
const sameAsk = (a: AskData | null, b: AskData | null): boolean =>
  a === b || (!!a && !!b && a.kind === b.kind && a.body === b.body && a.owner === b.owner
    && a.path.length === b.path.length && a.path.every((label, i) => label === b.path[i])
    // An identity is the ask's own name: a redraw of the same wizard is not a new ask.
    && (a.identity?.askId ?? null) === (b.identity?.askId ?? null));

// Whether an answer that presents an `askId` names the waiting ask. A client that
// presents nothing answers the wait as it stands (a wagon-1 client); one that presents
// another ask's id — or the id of one already settled — settles nothing.
const answeredAsk = (askId: string | undefined, identity: AskIdentity | undefined): boolean =>
  askId === undefined || identity?.askId === askId;

// What the brain reads of the host: the host's services, live, with the channels that are
// a TOAST copied into the client's stream as they are raised. `showMessage` and `alert`
// are toasts; a log line is the log's — except the registry's failed park, the one line
// the plan sends to a client too (`registry.ts`, the park watch), which nothing else says.
// The view is the host's object as its prototype, so every channel the App rebinds is read
// at call time.
export function servicesForBrain(host: Record<string, unknown>, toast: (text: string) => void): Record<string, unknown> {
  const call = (name: string, ...args: unknown[]): void => {
    try { (host[name] as ((...a: unknown[]) => void) | undefined)?.(...args); } catch { /* a service is never fatal */ }
  };
  // A toast leaves the brain: redact it HERE, so a local client (which has no wire's own
  // redaction) hears the same line a socket client does. The host's own channel keeps its
  // raw text — it draws this process's screens.
  const said = (text: unknown): void => toast(redactSecrets(String(text)));
  const view = Object.create(host) as Record<string, unknown>;
  view.showMessage = (text: unknown) => { call('showMessage', String(text)); said(text); };
  view.alert = (title: string, body?: string) => { call('alert', title, body); said(body ?? title); };
  view.pushLog = (line: unknown) => {
    const text = String(line);
    call('pushLog', text);
    if (text.startsWith('registry.park:')) said(text);
  };
  return view;
}

// The refusal an answer verb gives for the conversation it names: an id it was not given
// is refused before any lookup (never a message ending in a bare space), and one no live
// conversation holds says so in the verb's own name.
const notLive = (verb: string, id: string): { ok: 'refused'; error: string } => ({
  ok: 'refused',
  error: id ? `${verb}: no live conversation ${id}` : `${verb}: an id is required`,
});

// The one word a `completePath` asks a listing for. A value that could read as a flag is
// never a value, and two words make a line rather than the word this seam takes (a name's
// space is written `a\ b` — the field's own escape, the one `lastWord` keeps). Both are
// refused before any listing: the verb runs no shell, so a word is only ever a name to
// look up, and these two refusals are the whole wall in front of that.
const pathWordWall = (word: string): string | null =>
  word.startsWith('-')
    ? `completePath: a value is required, not another flag (met "${word}")`
    : lastWord(word) !== word
      ? 'completePath: the word is one word — a name\'s space is written "a\\ b"'
      : null;

// The picker's write verbs that go to the session store, and the word a refusal names the
// act by. A verb the table lacks has no word of its own — a compile error, not a fallback.
type PickerVerb = 'rename' | 'moveToProject' | 'remove' | 'archive' | 'unarchive';
const VERB_DONE: Record<PickerVerb, string> = { rename: 'renamed', moveToProject: 'moved', remove: 'deleted', archive: 'archived', unarchive: 'unarchived' };
// What the session store's picker writes answer besides the success words no refusal
// carries (`renamed`, `moved`, `deleted`, `unarchived`; `archived` is also a move's
// refusal): the outcomes `sessionRefusal` words, each of them — a refusal the store adds
// fails to compile there, never a bare `${verb}: ${outcome}` line on screen.
type RefusalOutcome = Exclude<RenameOutcome | MoveOutcome | RemoveOutcome | ArchiveOutcome | UnarchiveOutcome, 'renamed' | 'moved' | 'deleted' | 'unarchived'>;

// A question's state with the person's words as the answer of the page on screen: the
// free-text answer a client gives a question it does not step key by key.
function answeredBy(state: AskState, text: string): AskState {
  const at = Math.min(Math.max(state.index, 0), state.questions.length - 1);
  const question = state.questions[at];
  if (!question) return { ...state, done: true };
  return { ...state, done: true, answers: [{ question: question.question, labels: [], other: text }] };
}

// Every brain this process's in-process door was built over, for a test's teardown: the
// chat keeps no registry of its own, so the door that talks to the brain closes them the
// way a program exit does (`closeAll`, which stops children and releases locks).
const localBrains = new Set<Brain>();
export const closeLocalBrainsForTests = (): void => {
  for (const brain of localBrains) {
    try { brain.stateFiles.stop(); } catch { /* a mirror is never fatal */ }
    // A rig may hand the door a double with no registry (src/server/__tests__/client.ts):
    // closing it is nothing, never a throw that would keep the next test's fetch mocked.
    try { (brain.registry as { closeAll?: (reason: 'exit') => void } | undefined)?.closeAll?.('exit'); } catch { /* a double is never fatal */ }
  }
  localBrains.clear();
};

// How many in-process doors this process has built: the counted reading's name carries the
// number, so two live doors never share one reading.
let leakDoors = 0;
// The same count for the memory telemetry's gauges, which are registered without the
// counted reading's flag.
let gaugedDoors = 0;

// How many uploaded screens this door keeps for names the brain's live list does not hold:
// the person's last few sessions to leave, so a client that reopens one under the same
// name reads its screen at its first request, until its own upload replaces it. A name a
// live conversation answers to is always kept (`screenItems`); beyond the overflow, the
// name that left longest ago is dropped first.
export const SCREENS_OVERFLOW = 64;

// What the `/plugins` family verbs need of the host's install: the plugin repository the
// loader discovered (`createPluginRepo` over the install root's own `plugins-available/`
// and `plugins-enabled/` — `src/install.ts`'s root rule) and where its enabled links
// live. The trust record (`plugins.trusted.json`, beside the brain's own host state) is
// written by these verbs and by nothing else; a brain with no install around it answers
// the plugins panel's own sentence.
export interface PluginCommandDeps {
  repo: Pick<PluginRepo, 'list' | 'enabledPlugins' | 'remove'>;
  enabledDir: string;
}

// A row's weight against `WATCH_ROWS_BYTES`: its own text and its views' data — a
// console view carries a command's whole output. Measured without serialising a row that
// has no views: its content is nearly all it holds.
const rowWeight = (row: RowData): number =>
  128 + (typeof row.content === 'string' ? row.content.length : 0)
  + (Array.isArray(row.views) && row.views.length ? JSON.stringify(row.views).length : 0);

// A child's transcript as the snapshot carries it: its newest `WATCH_ROWS_MAX` rows, cut
// from the front while their weight stays over `WATCH_ROWS_BYTES`. The newest row is
// always kept, so the watch has the child's latest line whatever its size.
export function childRows(child: Conversation): RowData[] {
  const recent = child.getSnapshot().messages.slice(-WATCH_ROWS_MAX) as RowData[];
  let bytes = 0;
  let from = recent.length;
  for (let i = recent.length - 1; i >= 0; i--) {
    const weight = rowWeight(recent[i]!);
    if (from < recent.length && bytes + weight > WATCH_ROWS_BYTES) break;
    bytes += weight;
    from = i;
  }
  return recent.slice(from);
}

export class LocalBrainClient implements BrainClient {
  // Each live conversation's id for as long as it lives here: its session id once it has
  // one, its process key before. Pinned at first sight, so a conversation that gains its
  // session id mid-turn does not change its name under a client.
  private readonly ids = new Map<Conversation, string>();
  // The last screen each client handed over for a conversation, by the id the client
  // names it with: last write wins, cleaned and capped once on the way in
  // (`cleanItem`/`capItems`, the same pipeline `chatContext` uses). Never saved and never
  // a message — the request build reads it at the very end of every request. Bounded to
  // the live conversations' names plus SCREENS_OVERFLOW (`pruneScreens`).
  private readonly screens = new Map<string, ContextItem[]>();
  // What tells the client a conversation moved: its own subscription (rows, queue, ask,
  // busy) and the events it reports.
  private readonly watched = new Map<Conversation, () => void>();
  // The children each watched conversation runs, subscribed while they run: a child's
  // rows and ask ride its session's snapshot, and a child is not in the registry's list,
  // so its own `tell` must reach the session's client (`syncTree`).
  private readonly treeWatched = new Map<Conversation, Map<Conversation, () => void>>();
  // The display rows last sent for a conversation, to send them once per change.
  private readonly lastRows = new WeakMap<Conversation, readonly ChatMsg[]>();
  // The ask last said for a conversation, to say a new one once (`offerChanged`).
  private readonly lastOffered = new WeakMap<Conversation, AskData | null>();
  private readonly listeners = new Set<() => void>();
  private readonly eventListeners = new Set<(ev: BrainEvent) => void>();
  private snap: BrainSnapshot | null = null;
  // Each conversation's drawn screen, kept while nothing in it moves (`tell` drops every
  // screen of the conversation that moved — an id is a name, and a conversation answers
  // to several): a view holding one re-renders exactly when its conversation changes.
  private readonly draws = new Map<string, { conv: Conversation | null; draw: ConvDraw }>();
  // A closing conversation's held plugin news, waiting for the fresh one its carry names:
  // `find` sees only live conversations, so the notes are kept here between the close
  // and the `newSession` that follows it on the same door. One slot — the carry is the
  // session just left, and a newer clear replaces it.
  private carriedNotes: { from: string; notes: string[] } | null = null;
  // The pipeline driver: the launches and the ledger, over this brain's own registry.
  private readonly pipelines: PipelineRuns;
  // The schedule tick: the registry's due occurrences and the catch-up packs, launched on
  // this brain. The daemon calls it on its interval; a test moves the clock and asks.
  private readonly schedules: ScheduleEngine;
  // The bytes a person's start ran, by the record key the file stands under: `startChild`
  // carries `spec.agent.hash` — the object the face's own read made — and a record of
  // those bytes is what a start leaves behind. A record with no hash of its own (an older
  // face) binds to this, never to a fresh read's bytes.
  private readonly startedAgentHash = new Map<string, string>();

  // The sample's view of this door's caches — entry counts only, cheap enough to read at
  // every telemetry sample (src/assistant/memory-telemetry.ts). The counted reading below
  // reports bytes, on demand; these say whether a cache keeps growing at all.
  private installMemoryGauges(): void {
    const name = `localBrain${++gaugedDoors}`;
    telemetryGauge(`${name}.conversations`, this, (d) => d.ids.size);
    telemetryGauge(`${name}.live`, this, (d) => d.brain.registry.live().length);
    telemetryGauge(`${name}.children`, this, (d) => {
      let n = 0;
      for (const c of d.brain.registry.live()) n += c.children.size;
      return n;
    });
    telemetryGauge(`${name}.draws`, this, (d) => d.draws.size);
    telemetryGauge(`${name}.screens`, this, (d) => d.screens.size);
  }

  // The counted reading of this door's caches (`FLOW_ASSIST_LEAK_COUNTS=1`,
  // src/assistant/leak-counts.ts): per name held, the JSON bytes the screen and draw
  // caches keep. A measurement run asks for it through the inspector.
  private installLeakReading(): void {
    const name = `localBrain${++leakDoors}`;
    leakRegister(`${name}.caches`, () => ({
      screens: {
        count: this.screens.size,
        per: [...this.screens.entries()].map(([id, items]) => ({ id, items: items.length, bytes: leakBytes(items) })),
      },
      draws: {
        count: this.draws.size,
        per: [...this.draws.entries()].map(([id, entry]) => ({ id, rows: entry.draw.messages.length, bytes: leakBytes(entry.draw) })),
      },
      ids: this.ids.size,
    }));
  }

  constructor(private readonly brain: Brain, private readonly pluginCommands?: PluginCommandDeps) {
    localBrains.add(brain);
    if (leakCountsOn()) this.installLeakReading();
    this.installMemoryGauges();
    this.pipelines = new PipelineRuns(brain);
    this.schedules = new ScheduleEngine({
      // Every launch goes through the pipeline door: the entry's own project is laid on
      // this env per tick, and the door holds the definitions, the trust and the lane.
      door: () => this.pipelineDoor(),
      log: (line) => this.logLine(line),
    });
    // The registry's own changes — a session parked, a kept one moved to waiting, a
    // conversation joining — move the list and what ids name; the conversations' own
    // changes are watched below.
    brain.registry.onChange((reason) => {
      // An unread mark is not a drawn state: the readers are told (the picker's list reads
      // the attention itself), but the snapshot and every kept screen stand.
      if (reason === 'attention') { this.tellReaders(); return; }
      this.sync();
      this.tell();
    });
  }

  // A brain in this process is never away: the seam says so for the one code path the
  // chat and a socket client share, and no connection event is ever raised here.
  get connection(): ConnectionState { return 'up'; }

  // The brain's settings re-read onto the running config: `ai.*` applies at once (the
  // per-request read sees it), and every structural key is named for a restart.
  reload(): Promise<ReloadOutcome> {
    const fate = reloadConfig(this.brain.config());
    return Promise.resolve('refused' in fate ? fate : { ok: true, ...fate });
  }

  // ── the read side
  snapshot(): BrainSnapshot {
    this.sync();
    return (this.snap ??= { conversations: this.brain.registry.live().filter((c) => !c.closed).map((c) => this.info(c)) });
  }

  subscribe(fn: () => void): () => void {
    this.sync();
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  // The conversations the brain runs and the rows each holds, built here and now: a client
  // that reattaches asks the brain, never a cache and never a line that was pushed while
  // it was away.
  attach(): Promise<Attached> {
    this.sync();
    const live = this.brain.registry.live().filter((c) => !c.closed);
    return Promise.resolve({
      conversations: live.map((c) => this.info(c)),
      rows: live.map((c) => ({ id: this.idOf(c), rows: [...c.getSnapshot().messages] as RowData[] })),
    });
  }

  // An in-process brain's surfaces are the tools' own: there is no daemon whose loader
  // could have skipped anything, and silence is honest here.
  daemonReport(): DaemonReport | undefined { return undefined; }

  // What one conversation draws: built from the live conversation and KEPT until
  // something drawn in it moves (each conversation tells its own changes), so a view
  // holding it re-renders exactly then — the same object between movements, the same
  // `messages` array until the conversation replaces its list (chat-spec.md: "The chat
  // draws a `Conversation`'s snapshot"). An id nothing draws is the screen of a
  // conversation that has not begun.
  draw(id: string): ConvDraw {
    this.sync();
    return this.draws.get(id)?.draw ?? this.buildDraw(id);
  }

  // ── the live stream
  events(fn: (ev: BrainEvent) => void): () => void {
    this.sync();
    this.eventListeners.add(fn);
    // What a conversation already holds: a client that arrives mid-session draws the
    // transcript it missed, not only the rows that follow. Each replay is guarded like a
    // live event, so one listener's throw skips neither the rest nor the caller.
    for (const c of this.brain.registry.live()) {
      if (c.closed) continue;
      const rows = c.getSnapshot().messages;
      if (rows.length) {
        try { fn({ type: 'rows', id: this.idOf(c), rows: [...rows] as RowData[] }); } catch { /* a listener is never fatal */ }
      }
    }
    return () => { this.eventListeners.delete(fn); };
  }

  // A toast the host raised through the services the brain reads — a session left waiting,
  // a background shell's end, a session that finished, a child that answered: a client
  // that draws its own toasts hears it here.
  toast(text: string): void {
    this.fire({ type: 'toast', text });
  }

  // ── the write side
  send(id: string, text: string, opts?: { steered?: boolean; fromInbox?: boolean; skill?: { id: string; source: string; path: string; hash: string; framed: string } }): Promise<boolean> {
    const c = this.resolve('send', id);
    // A person's words into a pipeline run take the wheel: the driver stands down for
    // that session until a hand-back. This door is the person's (the daemon has already
    // checked the voice on its side).
    if (c.sessionId) this.pipelines.personWrite(c.sessionId);
    // `Conversation.send` starts the turn synchronously and its promise settles at the
    // turn's end; this verb answers as the turn is accepted, and the end arrives as an
    // event. A turn that fails says so in its own end, never as a rejected verb. The
    // acceptance is read where the turn makes its decision: `runTurn` refuses (nothing to
    // send, something running) before its first await, so that refusal settles on the
    // next microtask — anything still pending past it has been taken up.
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (accepted: boolean): void => { if (!settled) { settled = true; resolve(accepted); } };
      void c.send(text, opts).then((accepted) => done(accepted === true), () => done(false));
      queueMicrotask(() => done(true));
    });
  }

  stop(id: string, key: string): void {
    this.resolve('stop', id).stop(key);
  }

  // The y/n the person settled. `by: 'dismiss'` settles it as a dismissal: whatever the
  // key said, the call behind it does not run — a dismissal is never consent. `node`
  // scopes the answer to one subtree (the chat's watch): the oldest y/n parked in that
  // node or below it; without it, the conversation's own y/n first, then the child y/n
  // the snapshot names. First submit wins: an answer with nothing waiting there is
  // `stale`, and a conversation this client cannot name is refused by it.
  async answerConfirm(id: string, ok: boolean, opts?: { by?: 'person' | 'dismiss'; node?: string; askId?: string }): Promise<AnswerOutcome> {
    const dismiss = opts?.by === 'dismiss';
    const c = this.target(id);
    if (!c) return notLive('answerConfirm', id);
    this.personSpoke(c);
    if (opts?.node !== undefined) {
      const asked = this.offeredNode(c, opts.node);
      if (asked?.kind !== 'confirm' || !answeredAsk(opts.askId, asked.request.identity)) return { ok: 'stale' };
      asked.owner.answerConfirm(dismiss ? false : ok, dismiss ? 'dismiss' : 'person');
      return { ok: 'applied' };
    }
    if (c.confirm) {
      if (!answeredAsk(opts?.askId, c.confirmDrawn?.identity)) return { ok: 'stale' };
      c.answerConfirm(dismiss ? false : ok, dismiss ? 'dismiss' : 'person');
      return { ok: 'applied' };
    }
    // The y/n of a child, offered by the conversation: the owner settles it, and only the
    // oldest offered one — the same ask the snapshot names.
    const offered = c.offered();
    if (offered?.kind !== 'confirm' || !answeredAsk(opts?.askId, offered.request.identity)) return { ok: 'stale' };
    offered.owner.answerConfirm(dismiss ? false : ok, dismiss ? 'dismiss' : 'person');
    return { ok: 'applied' };
  }

  // The person's words instead of a step through the keys: the conversation's own question
  // (the model's `ask_user`), else the question a child parked below it (the owner answers
  // it). A session never asks up, so there is no fallback of its own.
  async answerAsk(id: string, text: string, opts?: { askId?: string }): Promise<AnswerOutcome> {
    const c = this.target(id);
    if (!c) return notLive('answerAsk', id);
    this.personSpoke(c);
    if (c.question) {
      if (!answeredAsk(opts?.askId, c.question.identity)) return { ok: 'stale' };
      c.answerQuestion(answeredBy(c.question.state, text));
      return { ok: 'applied' };
    }
    const offered = c.offered();
    if (offered?.kind === 'ask') {
      if (!answeredAsk(opts?.askId, offered.request.identity ?? offered.request.state.identity)) return { ok: 'stale' };
      offered.owner.stepParentAsk(answeredBy(offered.request.state, text));
      return { ok: 'applied' };
    }
    return { ok: 'stale' };
  }

  // The question wizard, stepped by the person's keys on the state the read side carries:
  // an unfinished state redraws the block, a done one settles the question and records it
  // — the FIRST one; a question already settled answers `stale` and records nothing.
  async setQuestion(id: string, state: AskState, opts?: { askId?: string }): Promise<AnswerOutcome> {
    const c = this.target(id);
    if (!c) return notLive('setQuestion', id);
    this.personSpoke(c);
    if (!c.question) return { ok: 'stale' };
    if (!answeredAsk(opts?.askId ?? state.identity?.askId, c.question.identity)) return { ok: 'stale' };
    c.setQuestion(state);
    return { ok: 'applied' };
  }

  async answerQuestion(id: string, state: AskState, opts?: { askId?: string }): Promise<AnswerOutcome> {
    const c = this.target(id);
    if (!c) return notLive('answerQuestion', id);
    this.personSpoke(c);
    if (!c.question) return { ok: 'stale' };
    if (!answeredAsk(opts?.askId ?? state.identity?.askId, c.question.identity)) return { ok: 'stale' };
    c.answerQuestion(state);
    return { ok: 'applied' };
  }

  // A question a child parked for the person: the owner node's own wait (`stepParentAsk`
  // settles a submitted state and steps the rest), scoped by `node` as `answerConfirm` is.
  async stepParentAsk(id: string, state: AskState, opts?: { node?: string; askId?: string }): Promise<AnswerOutcome> {
    const c = this.target(id);
    if (!c) return notLive('stepParentAsk', id);
    this.personSpoke(c);
    const asked = opts?.node !== undefined ? this.offeredNode(c, opts.node) : c.offered();
    if (asked?.kind !== 'ask') return { ok: 'stale' };
    if (!answeredAsk(opts?.askId ?? state.identity?.askId, asked.request.identity ?? asked.request.state.identity)) return { ok: 'stale' };
    asked.owner.stepParentAsk(state);
    return { ok: 'applied' };
  }

  // A client read a session's end: the picker's `done` moves to `idle`. The read mark is
  // the registry's (a session's status is the read side's); the id here is this client's
  // own name, so it is resolved first and the session id handed over.
  async answerSeen(id: string, node: string): Promise<WriteOutcome> {
    return this.write(() => {
      const c = this.target(id);
      if (!c) return { refused: notLive('answerSeen', id).error };
      const child = this.nodeIn(c, node);
      if (!child) return { refused: `answerSeen: no node ${node}` };
      child.seeAnswer();
      this.tell();
      return { ok: true };
    });
  }

  async markRead(id: string): Promise<MarkReadOutcome> {
    const c = this.target(id);
    if (!c) return notLive('markRead', id);
    if (c.sessionId) return this.brain.registry.markRead(c.sessionId);
    c.markRead();
    this.tell(c);
    return { ok: true };
  }

  // A client asks what its conversation may load: the skills and agents the model's own
  // prompt build lists at its shell root, read here at the moment of the ask. The id is
  // this client's own name for the conversation, resolved first.
  async loadedList(id: string): Promise<LoadedOutcome> {
    const c = this.target(id);
    if (!c) return notLive('loadedList', id);
    return { ok: true, list: loadedListOf(c) };
  }

  // ── the `/skill` family: the person's command, whole, on the daemon. Every note and
  // refusal below is the host's own sentence — one home, `src/assistant/skill-command.ts`
  // beside the chat's own flow (`src/plugins/assistant.ts`'s `case 'skill'`) — and the
  // notes land as rows where the chat says them (`note` journals, the send journals: an
  // answer path's own journal is inherited, never a line of a verb's own). The
  // trust-record write, the read after the person's yes and `frameSkill` stand here; a
  // face is shown the ask and told what the verb did. A skill a plugin serves over MCP
  // runs the same flow: its text comes through the plugin's own `read`, its record is its
  // own (`skill:mcp:<server>:<uri>`), and the journal's `source` is `mcp:<server>`.
  async skillLoad(id: string, name: string, text = ''): Promise<SkillLoadOutcome> {
    return this.skillFlow('skillLoad', id, name, text, false);
  }

  // `/skill trust <name>`: the same flow with the person's record as its whole act — the
  // content is recorded and nothing reaches the model.
  async skillTrust(id: string, name: string): Promise<SkillLoadOutcome> {
    return this.skillFlow('skillTrust', id, name, '', true);
  }

  private async skillFlow(verb: 'skillLoad' | 'skillTrust', id: string, name: string, text: string, trust: boolean): Promise<SkillLoadOutcome> {
    const c = this.target(id);
    if (!c) return notLive(verb, id);
    if (!name.trim()) return { ok: 'refused', error: `${verb}: a name is required` };
    // The name is resolved at THIS conversation's shell root — the world its model is
    // given. A name that resolves to nothing is refused in the finder's own words.
    const hit = resolveSkill(name, loadedListOf(c).skills);
    if (!hit.ok) return { ok: 'refused', error: hit.message };
    const key = hit.skill.id;
    const snap = c.getSnapshot();
    if (snap.pendingConfirm || snap.pendingQuestion) return { ok: 'refused', error: skillOpenQuestion };
    if (snap.busy) return { ok: 'refused', error: skillBusy };
    // The content as it stands NOW: a disk skill's bytes are read again, a served skill
    // through its plugin's own `read`. A read that fails refuses in its first error's own
    // message, and what is recorded and sent is what this read found.
    const first = await readSkillBody(hit.skill);
    if (!first.ok) return { ok: 'refused', error: first.message };
    // The body is the read's own (`first.body`); the row keeps the standing the list
    // stamped on it, which `readSkillBody` passes through.
    const found = first.skill as LoadedSkill;
    // What stands once the content is recorded (or follows its plugin): the trust note, or
    // the framed body beside the person's text as one message. `afterAsk` says a failure
    // is spoken where the flow already speaks — a row — never in a reply that left with
    // the ask.
    const land = async (skill: LoadedSkill, body: string, afterAsk: boolean): Promise<SkillLoadOutcome> => {
      if (trust) {
        const note = skill.source.kind === 'plugin' ? skillPluginTrustNote(key) : skillTrustedNote(key, skill.files);
        await this.note(id, note);
        return { ok: true, note };
      }
      const framed = `${frameSkill(skill, body)}\n\n${text || SKILL_DEFAULT_TEXT}`;
      const sent = await this.send(id, skillTyped(key, text), {
        skill: { id: key, source: skillSourceWire(skill.source), path: skill.path, hash: skill.hash, framed },
      });
      if (sent) return { ok: true, sent: true };
      if (afterAsk) await this.note(id, skillSendFailed);
      return { ok: 'refused', error: skillSendFailed };
    };
    // A project skill — and one a plugin serves over MCP, whose own record is the only
    // trust it has — asks first unless the record holds the content's hash as it is read
    // now; the person's own file is recorded without a question; a plugin's follows its
    // plugin and has no record.
    const asks = (found.source.kind === 'project' || found.source.kind === 'mcp') && (found.standing !== 'recorded' || !skillTrusted(found));
    if (asks) {
      // The y/n the chat's own flows open — `askConfirm` with `name: 'skill'`, the wire's
      // `AskConfirmRequest` channel. The reply says it went out at once; the person's
      // answer completes the flow below.
      void this.askConfirm(id, skillTrustRequest(found, key, skillChanged(found), trust), 'skill')
        .then(async (yes) => {
          // A dismissal grants nothing and says nothing: the chat hands the person their
          // line back, and a face keeps its own.
          if (yes === null) return;
          if (!yes) { await this.note(id, skillNotTrustedNote(key, trust)); return; }
          // The content is read AGAIN after the yes; what is recorded and sent must hash
          // as the content the person was asked about.
          const again = await readSkillBody(found);
          if (!again.ok || again.skill.hash !== found.hash) { await this.note(id, skillMovedNote(key, trust)); return; }
          const fresh = again.skill as LoadedSkill;
          if (!recordSkillLoad(fresh)) { await this.note(id, recordRefusedNote(`skill «${key}»`)); return; }
          await land(fresh, again.body, true);
        })
        .catch(() => { /* a flow whose ask died with its conversation says nothing more */ });
      return { ok: true, asked: true };
    }
    if (found.source.kind === 'person') {
      // The person's own file is recorded as the flow passes it. A record the write
      // refuses (`writeRecord`'s law: no record from a process the model's own command
      // started) takes `skillTrust` down — its whole act is the record, and a note
      // claiming trust over none would be a lie — while a LOAD sends all the same, the
      // body being the person's own message, as the chat does.
      const recorded = recordSkillLoad(found);
      if (!recorded && trust) return { ok: 'refused', error: recordRefusedNote(`skill «${key}»`) };
    }
    try {
      return await land(found, first.body, false);
    } catch (e) {
      return { ok: 'refused', error: e instanceof Error ? e.message : String(e) };
    }
  }

  // The trust record for an agent file (`agent-trust.ts`'s `recordAgentStart`): what
  // `/subagent @agent`'s person start records through — kept here so no face holds the
  // record. No ask and no start is in this verb: the start flow opens its own y/n
  // (`askConfirm`, `name: 'agent'`) and this records the content the person stood by. A
  // plugin's file follows its plugin and has no record; the write's own law (nothing from
  // a process the model's command started) refuses in the record's own words.
  //
  // The record BINDS to the bytes it covers. `hash` is the content the person was asked
  // about (or the bytes a start ran) — the face carries the object its own read made. A
  // `hash` the disk no longer hashes to is the ask window's drift: the family's own
  // refusal (`agentMovedNote`, the twin of `skillMovedNote`), nothing recorded. A match
  // records the ASKED hash — never a fresh re-read's. Without a `hash` (an older face)
  // the verb binds to the started object IT saw (`spec.agent.hash` of a start this daemon
  // ran, `startedAgentHash`) and refuses the same way when the file has moved since;
  // only with neither does it fall back to the one object its own read found — the ask
  // window then narrows to the round trip.
  async agentTrust(id: string, name: string, hash?: string): Promise<AgentTrustOutcome> {
    const c = this.target(id);
    if (!c) return notLive('agentTrust', id);
    if (!name.trim()) return { ok: 'refused', error: 'agentTrust: a name is required' };
    const hit = resolveAgent(name, agentStarterOf(c).found());
    if (!hit.ok) return { ok: 'refused', error: hit.message };
    const agent = hit.agent;
    if (agent.source.kind === 'plugin') return { ok: true };
    const asked = typeof hash === 'string' && hash ? hash : undefined;
    const started = asked === undefined ? this.startedAgentHash.get(agentKey(agent)) : undefined;
    if (asked !== undefined && asked !== agent.hash) return { ok: 'refused', error: agentMovedNote(agent.id) };
    if (asked === undefined && started !== undefined && started !== agent.hash) return { ok: 'refused', error: agentMovedNote(agent.id) };
    // The scope files the file's `scope:` resolves through now: the record covers them
    // beside the agent file's own bytes (#185).
    const chain = scopeChainOf(agent, agentStarterOf(c).scopes?.());
    return recordAgentStart({ path: agent.path, source: agent.source, hash: asked ?? started ?? agent.hash }, chain)
      ? { ok: true }
      : { ok: 'refused', error: recordRefusedNote(`@${agent.id}`) };
  }

  // ── the `/plugins` family: the person's own CLI over the plugin registry
  // (`plugins ls|trust|remove`), one logic here — the registry is the BRAIN's state, and
  // a face names a plugin and is told what the verb did. Every word is the CLI's own
  // (`src/loader/plugin-words.ts` and `src/loader/trust.ts`); the record
  // (`plugins.trusted.json`) is written here or refused here, never on a face.
  async pluginList(): Promise<PluginListOutcome> {
    const d = this.pluginCommands;
    if (!d) return { ok: 'refused', error: pluginsDirUnknown };
    return { ok: true, ...await pluginListing({ repo: d.repo, enabledDir: d.enabledDir }) };
  }

  // `plugins trust <name>`: the person's word that a link in `plugins-enabled/` may load
  // — its name and where its link leads now. A link that leads elsewhere than when it was
  // trusted is refused with both places (the CLI shows them and asks first); the face
  // asks and comes back with `yes`, the CLI's `--yes`. The record's own law stands before
  // any name: nothing a command the model runs started writes it, and the answer is the
  // family's record-refused shape (`recordRefusedNote`, one home, parameterized). Every
  // other refusal is `trustPlugin`'s own — the CLI's words.
  async pluginTrust(name: string, yes = false): Promise<PluginTrustOutcome> {
    const d = this.pluginCommands;
    if (!d) return { ok: 'refused', error: pluginsDirUnknown };
    const n = String(name ?? '').trim();
    if (!n) return { ok: 'refused', error: 'pluginTrust: a name is required' };
    if (inModelShell()) return { ok: 'refused', error: recordRefusedNote(`plugin «${shownName(n)}»`) };
    const res = trustPlugin(d.enabledDir, n, { yes });
    if (!res.ok) return res.confirm ? { ok: 'refused', error: res.error, confirm: res.confirm } : { ok: 'refused', error: res.error };
    return { ok: true, note: pluginTrustNote(name, res.target, res.was) };
  }

  // `plugins remove <name>`: the CLI's removal, as it does it — the link goes from
  // `plugins-enabled/` (a disabled one from `.disabled/`), the source directory stays
  // (re-install is instant), and the plugin's own memory facts go with it. The trust and
  // its tombstone are forgotten as the person's removal forgets them both; from a command
  // the model runs the tombstone STAYS, so a link put back elsewhere still shows where it
  // led before and its trust still asks. A bad name or an absent plugin is refused in the
  // repository's own words.
  async pluginRemove(name: string): Promise<PluginRemoveOutcome> {
    const d = this.pluginCommands;
    if (!d) return { ok: 'refused', error: pluginsDirUnknown };
    if (!String(name ?? '').trim()) return { ok: 'refused', error: 'pluginRemove: a name is required' };
    const res = await d.repo.remove(name);
    if (!res.ok) return { ok: 'refused', error: res.error ?? '' };
    purgePluginMemories(this.brain.config() as unknown as Record<string, unknown>, name);
    untrustPlugin(d.enabledDir, name, { clear: !inModelShell() });
    return { ok: true, note: pluginRemoveNote(name) };
  }

  // The agent file a person's start ran, recorded the moment the start took place ("a
  // refused start trusts nothing") under the hash the START used — the record and the
  // started bytes are one read pair (`recordAgentStart`'s own law). The write is the
  // start's bookkeeping alone, as the chat's own start's record is: `recordAgentStart`'s
  // own law decides (a plugin's file has none, a process the model's command started
  // writes none), and the honest verdicts belong to `agentTrust`, whose whole act the
  // write is.
  private recordStartedAgent(c: Conversation, ref: { id: string; hash: string; source: string; path?: string }): void {
    if (ref.source === 'plugin' || typeof ref.hash !== 'string' || !ref.hash) return;
    const starter = agentStarterOf(c);
    const hit = resolveAgent(ref.id, starter.found());
    const path = ref.path ?? (hit.ok ? hit.agent.path : undefined);
    if (!path) return;
    this.startedAgentHash.set(agentKey({ path, source: { kind: ref.source } }), ref.hash);
    // The scope files the file's `scope:` resolves through now: the record covers them
    // beside the started bytes.
    const chain = hit.ok ? scopeChainOf(hit.agent, starter.scopes?.()) : [];
    recordAgentStart({ path, source: { kind: ref.source } as AgentSource, hash: ref.hash }, chain);
  }

  // The brain's session list: what the picker draws, read from disk with this registry's
  // own lock token and from the live conversations it holds. A live session's status is
  // the brain's own (a turn, a `!command`, a child at work, a y/n or question waiting),
  // never the disk's last write; `held` is a genuinely foreign lock; `done` is the
  // brain's seen-mark as the file carries it. A live conversation whose file is not
  // written yet is listed too — the brain knows it before disk does. Every row carries
  // the brain's attention mark (`unseen`), and every read reconciles the mark against
  // what the list found: a put-away session another process holds now, or whose file
  // reads as read, is no longer owed here, nor is one whose file is gone
  // (`forget`/`keepUnseen`, the registry's own bookkeeping).
  async sessions(): Promise<SessionRow[]> {
    const root = this.brain.registry.sessionRoot();
    if (!root) return [];
    const rows = sessionRows(root, this.brain.registry.lockToken);
    const at = new Map(rows.map((r, i) => [r.id, i]));
    for (const c of this.brain.registry.live()) {
      const id = c.sessionId;
      if (c.closed || !id) continue;
      const status = this.statusOf(c);
      const i = at.get(id);
      if (i !== undefined) {
        rows[i] = { ...rows[i]!, status, lock: 'ours', ...(c.outcome ? { outcome: c.outcome } : {}), ...(c.runSource ? { source: c.runSource } : {}) };
        continue;
      }
      const messages = (c.getSnapshot().messages as unknown[]).filter((m): m is Record<string, unknown> => !!m && typeof m === 'object');
      rows.push({
        id, title: c.title || sessionTitle(messages), updatedAt: new Date(askClock.now()).toISOString(),
        turns: messages.filter(bySomeone).length, bytes: 0, lock: 'ours', status,
        ...(c.outcome ? { outcome: c.outcome } : {}),
        ...(c.runSource ? { source: c.runSource } : {}),
        text: searchText(messages), dir: c.homes.get(id) ?? root, project: c.sessionProject ?? null,
      });
    }
    rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    // An archived session is out of sight: the attention bookkeeping forgets it and its
    // id is kept out of `keepUnseen`, so an archive ends whatever the session was owed.
    for (const r of rows) if (r.archived || r.lock === 'held' || (r.lock === 'free' && r.status !== 'done')) this.brain.registry.forget(r.id);
    this.brain.registry.keepUnseen(rows.filter((r) => !r.archived).map((r) => r.id));
    return rows.map((r) => (this.brain.registry.owedUnread(r.id) ? { ...r, unseen: true } : r));
  }

  // The records the brain owns are maintained here, in the process that holds their
  // locks: the sessions past `sessions.keep` per project, the journals past
  // `sessions.journalDays`, and never one a live process holds. A screen asks; no
  // session file is removed under a client.
  maintain(): Promise<MaintenanceOutcome> {
    const root = this.brain.registry.sessionRoot();
    if (!root) return Promise.resolve({ ok: true, pruned: 0, swept: 0 });
    const conf = (this.brain.config().sessions ?? {}) as { keep?: unknown; journalDays?: unknown };
    let pruned = 0;
    let swept = 0;
    try { pruned = pruneSessions(root, Number.isInteger(conf.keep) ? Number(conf.keep) : KEEP_SESSIONS); } catch { /* not fatal */ }
    try { swept = sweepJournals(root, typeof conf.journalDays === 'number' ? conf.journalDays : JOURNAL_DAYS); } catch { /* not fatal */ }
    return Promise.resolve({ ok: true, pruned, swept });
  }

  // ── the `/export` verb: the person's command, whole, on the daemon — the journal read
  // and the file written HERE, where the machine's files are. The markdown is the host's
  // own (`exportMarkdown`, each subagent's journal folded where it began), and every note
  // and refusal is the host's sentence (src/assistant/export-command.ts, the home the
  // chat's own `case 'export'` speaks from). No y/n: the person typed it. The id is this
  // brain's own session universe — a live conversation first, else a session on disk — and
  // the journal paths are resolved at THIS call, so a session the picker moved is found
  // where it is. The path is what the person typed (`~` the home), resolved in the
  // session's shell directory; with none the document is `session-<id>.md` there.
  async exportSession(id: string, asked = ''): Promise<ExportSessionOutcome> {
    try {
      if (!id) return { ok: 'refused', error: 'exportSession: an id is required' };
      const live = this.target(id);
      let sid: string;
      let title: string;
      let rows: Record<string, unknown>[];
      let home: string | null;
      let here: string;
      let renderers: ViewRenderers;
      if (live) {
        if (live.kind !== 'session') return { ok: 'refused', error: `exportSession: ${id} is not a session` };
        // A live session exports as it stands: its drawn rows, its journal's home as the
        // snapshot names it, and the shell's directory its own commands run in.
        sid = live.sessionId ?? '';
        rows = (live.currentRows() as unknown as Record<string, unknown>[]).filter((m) => m.role !== 'system');
        title = live.title || sessionTitle(rows);
        home = sid ? live.homes.get(sid) ?? null : null;
        here = live.shell.cwd();
        renderers = live.deps.viewRenderers();
      } else {
        const root = this.rootOf('exportSession');
        const info = listSessions(root).find((s) => s.id === id);
        if (!info) throw new Error(`exportSession: no session ${id}`);
        const saved = loadSession(info.dir, id);
        if (!saved) throw new Error(`exportSession: ${id} cannot be read`);
        sid = info.id;
        rows = (saved.messages as Record<string, unknown>[]).filter((m) => m.role !== 'system');
        title = saved.title || sessionTitle(rows);
        home = info.dir;
        // A session on disk remembers its shell's directory as its file keeps it: a
        // remembered one that has gone or left the roots reads as the default, exactly as
        // a restore would set it.
        here = createShellState(() => this.brain.config(), saved.shellCwd ?? null).cwd();
        renderers = this.brain.registry.deps().viewRenderers();
      }
      if (!rows.some((m) => keepSpoke(String(m.role)))) return { ok: 'refused', error: exportNothing };
      let events: JournalEvent[] | null = null;
      try { events = home && sid ? readJournal(journalPath(home, sid)) : null; } catch { /* not an id — no journal */ }
      const { md, fromRows } = exportDoc({
        title,
        id: sid,
        events,
        rows,
        child: (childId) => { try { return readJournal(subJournalPath(home!, sid, childId)); } catch { return null; } },
        renderers,
      });
      const dest = exportDest(here, asked, sid);
      try {
        writeExport(dest, md);
      } catch (e) {
        return { ok: 'refused', error: exportRefusal(e, dest) };
      }
      // The line that says where it went is the chat's row, as the TUI's own `/export`
      // puts it; the reply carries the same sentence for a face that draws it.
      const note = exportDone(dest, fromRows);
      if (live) await this.note(id, note);
      return { ok: true, note };
    } catch (e) {
      return { ok: 'refused', error: e instanceof Error ? e.message : String(e) };
    }
  }

  // A pipeline's launch, and the runs ledger it writes. The launch claims its dedupe key
  // before the first turn runs (the driver's own order); the run goes on behind the reply.
  // The row the run already holds is pushed to a client that draws now, as `newSession`
  // sends its fresh rows.
  async pipelineLaunch(spec: PipelineLaunchSpec): Promise<PipelineLaunchOutcome> {
    const out = this.pipelines.launch(spec);
    this.sync();
    if ('ok' in out) {
      const c = this.target(out.sessionId);
      if (c) {
        this.fire({ type: 'rows', id: out.sessionId, rows: [...c.getSnapshot().messages] as RowData[] });
        this.tell();
      }
    }
    return out;
  }

  // A trigger for a live chain: the message lands in the run (mid-turn or at its next
  // boundary) and never starts a twin. A key with no live run refuses in its own words.
  async pipelineTrigger(spec: PipelineTriggerSpec): Promise<PipelineTriggerOutcome> {
    return this.pipelines.trigger(spec);
  }

  // The ledger's finished runs beside the runs this daemon drives now. The live rows are
  // the brain's own state (its run states and claims); the daemon's door is where they
  // pass the redaction every line leaving the process does.
  async pipelineRuns(sourceKey?: string, pipeline?: string): Promise<PipelineRunsReply> {
    const live = this.pipelines.liveRows(sourceKey, pipeline);
    return { ok: true, rows: this.pipelines.runs(sourceKey, pipeline), ...(live.length ? { live } : {}) };
  }

  // The pipeline definitions this brain reads: the project's, the person's and the
  // plugins', or the person's and the plugins' alone when no project is named. Nothing is
  // cached — the files are read at each call — and a broken definition is listed with its
  // reason beside the working ones.
  async pipelineList(project?: string): Promise<PipelineListReply> {
    const config = this.brain.config();
    const found = findPipelines({ config, cwd: project ?? null, plugins: this.agentPlugins() });
    return { ok: true, rows: found.pipelines.map((p) => withPipelineOff(p, config)), shadowed: found.shadowed, errors: found.errors };
  }

  // One pipeline: its definition, the agent file the definition names resolved in the
  // project the run would start in, the schedules the daemon has read that start it, and
  // the runs that carry its name across the lanes. A name no definition holds is refused.
  // An unreadable schedules registry is never shown as no schedules: the entry, the agent
  // and the runs still come back, and `scheduleError` says why none did.
  async pipelineDetail(name: string, project?: string): Promise<PipelineDetailReply> {
    const config = this.brain.config();
    const plugins = this.agentPlugins();
    const found = findPipelines({ config, cwd: project ?? null, plugins });
    const entry = found.pipelines.find((p) => p.name === name);
    if (!entry) return { refused: `no pipeline named «${name}»` };
    const named = entry.agent ?? entry.def?.agent;
    let agent: FoundAgent | undefined;
    if (named !== undefined) {
      const hit = resolveAgent(named, findAgents({ config: config as Parameters<typeof findAgents>[0]['config'], cwd: project ?? null, plugins }));
      if (hit.ok) agent = hit.agent;
    }
    // The schedules that start this pipeline: the entries naming it are its own.
    let schedules: ScheduleEntryRow[] = [];
    let scheduleError: string | undefined;
    try {
      schedules = (await this.scheduleList()).filter((s) => s.pipeline === name);
    } catch (e) {
      scheduleError = e instanceof Error ? e.message : String(e);
    }
    const runs = this.pipelines.runs(undefined, name);
    return { ok: true, entry: withPipelineOff(entry, config), ...(agent !== undefined ? { agent } : {}), schedules, ...(scheduleError !== undefined ? { scheduleError } : {}), runs };
  }

  // The person's explicit run of a pipeline by name: the door's checks, the arguments
  // bound to the definition's `args`, the launch and the trust the start records. The
  // door's result is the answer, reason and message alike.
  async pipelineRun(name: string, args: Record<string, unknown>, opts: PipelineRunOptions = {}): Promise<PipelineRunResult> {
    const caller: PipelineCaller = { kind: 'person', ...(opts.project !== undefined ? { project: opts.project } : {}) };
    return runPipeline(this.pipelineDoor(opts.project), caller, name, args, {
      ...(opts.dryRun ? { dryRun: true } : {}),
      ...(opts.dedupeKey !== undefined ? { dedupeKey: opts.dedupeKey } : {}),
    });
  }

  // Whether the person may run the pipeline now: the door's answer, its reason included.
  async pipelineCanRun(name: string, project?: string): Promise<CanRun> {
    const caller: PipelineCaller = { kind: 'person', ...(project !== undefined ? { project } : {}) };
    return canRunPipeline(this.pipelineDoor(project), caller, name);
  }

  // The person's own lever over a pipeline: `pipelines.disabled` in their config, written
  // through the writer `config set` uses. The definition is looked up first — in the
  // project named, else among the person's and the plugins' own — and a name none carries
  // is refused in the verb's own words, writing nothing: the list names pipelines that
  // exist. The definition file is never edited; its own `disabled: true` stands whatever
  // the list says.
  async pipelineDisable(name: string, project?: string): Promise<WriteOutcome> {
    return this.setPipelineOff('pipelineDisable', name, project, true);
  }

  async pipelineEnable(name: string, project?: string): Promise<WriteOutcome> {
    return this.setPipelineOff('pipelineEnable', name, project, false);
  }

  // A definition removed from the person's own files: the entry the list read must be a
  // person's own (`<host state>/pipelines/<name>.yaml`). A project's or a plugin's entry
  // is refused with the file to edit — the daemon never deletes a shared file — and a
  // name no definition carries is refused in the verb's words, writing nothing.
  async pipelineRemove(name: string, project?: string): Promise<WriteOutcome> {
    return this.removePipeline('pipelineRemove', name, project);
  }

  // A new definition in the person's own files: a stub `<host state>/pipelines/<name>.yaml`
  // the person edits (its agent, args, allow). A name outside the pipeline grammar is
  // refused before any path is made, a name a file of the person's, a project's or a
  // plugin's already carries is refused with that file, and the desk never overwrites one.
  async pipelineNew(name: string, project?: string): Promise<WriteOutcome> {
    return this.createPipeline('pipelineNew', name, project);
  }

  private createPipeline(verb: string, raw: string, project: string | undefined): WriteOutcome {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) return { refused: `${verb}: a name is required` };
    if (!AGENT_NAME.test(name)) return { refused: `${verb}: «${shownRule(name)}» is not a pipeline name — letters, digits and - only` };
    const file = path.join(personPipelinesDir(), `${name}.yaml`);
    if (fs.existsSync(file)) return { refused: `${verb}: ${file} already exists — the desk never overwrites a file` };
    const found = findPipelines({ config: this.brain.config(), cwd: project ?? null, plugins: this.agentPlugins() });
    const taken = found.pipelines.find((p) => p.name === name);
    if (taken) {
      const origin = taken.def?.origin ?? taken.origin;
      return { refused: `${verb}: a pipeline named «${name}» already exists${origin ? ` — ${origin.path}` : ''}` };
    }
    try {
      writePersonPipeline(name, { agent: name, args: {}, allow: [] });
    } catch (e) {
      return { refused: `${verb}: ${e instanceof Error ? e.message : String(e)}` };
    }
    return { ok: true };
  }

  private removePipeline(verb: string, raw: string, project: string | undefined): WriteOutcome {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) return { refused: `${verb}: a name is required` };
    const config = this.brain.config();
    const found = findPipelines({ config, cwd: project ?? null, plugins: this.agentPlugins() });
    const entry = found.pipelines.find((p) => p.name === name);
    if (!entry) return { refused: `${verb}: no pipeline named «${name}»` };
    const origin = entry.def?.origin ?? entry.origin;
    if (!origin) return { refused: `${verb}: «${name}» has no definition file to remove` };
    if (origin.kind !== 'person') {
      return { refused: `${verb}: «${name}» is not in the person files — remove it in ${origin.path}` };
    }
    const out = removePersonPipeline(name, origin.path);
    return 'ok' in out ? out : { refused: `${verb}: ${out.refused}` };
  }

  private setPipelineOff(verb: string, raw: string, project: string | undefined, off: boolean): WriteOutcome {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) return { refused: `${verb}: a name is required` };
    const config = this.brain.config();
    const found = findPipelines({ config, cwd: project ?? null, plugins: this.agentPlugins() });
    if (!found.pipelines.some((p) => p.name === name)) return { refused: `${verb}: no pipeline named «${name}»` };
    const cur = disabledPipelinesOf(config);
    const next = off ? (cur.includes(name) ? cur : [...cur, name]) : cur.filter((x) => x !== name);
    if (next.length === cur.length) return { ok: true };
    const set = setConfigValue(config, 'pipelines.disabled', next, { scope: 'saved' });
    return set.ok ? { ok: true } : { refused: `${verb}: ${set.error}` };
  }

  // The trigger engine's own start: a plugin's structured event names a rule, and this
  // brain starts the pipelines the person's config binds to it. The host is this brain's
  // door over the pipeline runs; the binding's project rides the caller, never the host.
  async fireTrigger(plugin: string, rule: string, payload: unknown): Promise<TriggerOutcome> {
    const host: TriggerRunHost = { ...this.pipelineDoor(), log: (line) => this.logLine(line) };
    return fireTrigger(host, { plugin, rule, payload });
  }

  // The one line the brain's log carries: redacted at the door, never fatal.
  private logLine(line: string): void {
    try { (this.brain.services() as { pushLog?: (line: string) => void }).pushLog?.(redactSecrets(line)); } catch { /* a log line is never fatal */ }
  }

  // The door's seam over this brain: the config every read takes, the project the
  // definitions are read for, the plugins' own definitions and agents, this brain's launch
  // (its sync and its fresh rows included), the lane's occupancy and the trust record a
  // person's start writes — the agent file with the scope chain it resolves through. The
  // daemon's brain-half plugin door runs a plugin's call through this same seam.
  pipelineDoor(project?: string): PipelineDoorEnv {
    const config = this.brain.config();
    const plugins = this.agentPlugins();
    const cwd = project ?? null;
    return {
      config,
      cwd,
      plugins,
      launch: (spec) => this.pipelineLaunch(spec),
      activeCount: () => this.pipelines.activeCount(),
      recordTrust: (agent) => {
        recordAgentStart(agent, scopeChainOf(agent, findScopes({ config: config as Parameters<typeof findScopes>[0]['config'], cwd, plugins })));
      },
    };
  }

  // The plugins' own definitions and agents, as the daemon's services offer them: a brain
  // with no plugin services reads none.
  private agentPlugins(): PluginAgentSource[] {
    return (this.brain.services() as { agentPlugins?: () => PluginAgentSource[] }).agentPlugins?.() ?? [];
  }

  // The pickup sweep: the driver resumes the runs its own record says are open. The daemon
  // calls this at boot and a client pokes it after a crash re-open; the read side is told
  // what changed so a screen drawing now sees the resumed conversations.
  async pipelineRecover(): Promise<PipelineRecoverOutcome> {
    const out = this.pipelines.recover();
    this.sync();
    this.tell();
    // A recovered run says so once, at the door: the resume is the news, and the sweep is
    // idempotent — a run already live is not recovered again, so a client's second poke
    // raises nothing. The line is the same one the alert speaks. The sweep resolved each
    // agent file while it resumed the run, so the name comes from there — one source,
    // never a second read of the registry that could fail and drop it.
    if ('ok' in out && out.recovered.length) {
      for (const id of out.recovered) {
        // The sweep's own name is the source; the conversation it started carries the same
        // one, so a reply that somehow lacked the map still names the file.
        const agent = out.agents?.[id] ?? this.target(id)?.agentName;
        const key = redactSecrets(`recovered${agent ? ` — @${agent}` : ''}`).slice(0, 120);
        this.fire({ type: 'inbox', id, count: 1, key, kind: 'recovered' });
      }
    }
    return out;
  }

  // A schedule entry's add is the person's act: it records trust in the agent file its
  // pipeline names before the entry lands in the person's schedule file.
  async scheduleAdd(spec: ScheduleSpec): Promise<{ ok: true; id: string } | { refused: string }> {
    return addEntry({
      config: () => this.brain.config(),
      agentPlugins: () => this.agentPlugins(),
    }, spec);
  }

  async scheduleRemove(id: string): Promise<WriteOutcome> {
    return removeEntry(id);
  }

  // The person's own pause lever: the entry's id goes into (or comes out of) their
  // `schedules.disabled` list through the writer `config set` uses. The shared entry
  // file is never edited.
  async schedulePause(id: string): Promise<WriteOutcome> {
    return pauseEntry(this.brain.config(), id);
  }

  async scheduleResume(id: string): Promise<WriteOutcome> {
    return resumeEntry(this.brain.config(), id);
  }

  // The entries as the person's file holds them, with the next instant the daemon's state
  // planned, the reason a broken one cannot fire, and which lever turned it off.
  async scheduleList(): Promise<ScheduleEntryRow[]> {
    return listEntries({ config: this.brain.config(), plugins: this.agentPlugins() });
  }

  // The person's trigger bindings, read from their own config: one row per rule, sorted
  // by rule, a missing or malformed subtree reading as none.
  async triggersList(): Promise<TriggerRow[]> {
    return listTriggers(this.brain.config());
  }

  // The person's own pause lever over a binding: `triggers.<rule>.paused` in their
  // config, written through the same writer `config set` uses. Pausing sets the flag,
  // resuming clears it; the binding's pipelines and project are left as they are.
  async triggersPause(rule: string): Promise<WriteOutcome> {
    return this.setTriggerPaused('triggersPause', rule, true);
  }

  async triggersResume(rule: string): Promise<WriteOutcome> {
    return this.setTriggerPaused('triggersResume', rule, false);
  }

  // A binding taken out of the person's own config: `triggers.<rule>` is unset from the
  // saved layer, the same writer `config set` uses. A rule name the pause grammar refuses
  // is refused here in the same words, and a rule the config does not bind is refused
  // rather than written.
  async triggersRemove(rule: string): Promise<WriteOutcome> {
    const clean = this.ruleName('triggersRemove', rule);
    if (typeof clean !== 'string') return clean;
    const config = this.brain.config();
    if (!listTriggers(config).some((r) => r.rule === clean)) {
      return { refused: `triggersRemove: no binding named «${shownRule(clean)}»` };
    }
    // A binding the person wrote in `config.json` is named before anything is written,
    // never touched: the daemon writes `config.local.json` alone (docs/config.md). A
    // config that has no files behind it (a test's own) is checked by the read after
    // the unset: the binding still reads there, and the refusal names the file.
    if (inConfigJson(config, `triggers.${clean}`)) {
      return { refused: `triggersRemove: the binding «${shownRule(clean)}» is in ${path.join(hostStateDir(), 'config.json')} — remove it there` };
    }
    const unset = unsetConfigValue(config, `triggers.${clean}`, { scope: 'saved' });
    if (!unset.ok) return { refused: `triggersRemove: ${unset.error}` };
    if (listTriggers(this.brain.config()).some((r) => r.rule === clean)) {
      return { refused: `triggersRemove: the binding «${shownRule(clean)}» is in ${path.join(hostStateDir(), 'config.json')} — remove it there` };
    }
    return { ok: true };
  }

  // The rule name is trimmed and held to the plain-word grammar a config path segment
  // needs before anything is written: the person types it and it lands as a key. The
  // grammar admits a newline or a control character, which no rule name is; and a name
  // longer than `TRIGGER_RULE_MAX` is a pasted paragraph, not a rule.
  private ruleName(verb: string, raw: string): string | { refused: string } {
    const rule = typeof raw === 'string' ? raw.trim() : '';
    if (!rule) return { refused: `${verb}: a rule name is required` };
    if (rule.length > TRIGGER_RULE_MAX) {
      return { refused: `${verb}: the rule «${shownRule(rule)}» is too long — ${rule.length} characters, at most ${TRIGGER_RULE_MAX}` };
    }
    if (/[\u0000-\u001f\u007f]/.test(rule) || !RULE_NAME.test(rule)) {
      return { refused: `${verb}: the rule «${shownRule(rule)}» is not a rule name — a plain word, no "." or "/" in it` };
    }
    return rule;
  }

  private setTriggerPaused(verb: string, raw: string, paused: boolean): WriteOutcome {
    const rule = this.ruleName(verb, raw);
    if (typeof rule !== 'string') return rule;
    const config = this.brain.config();
    // A resume of a binding that holds nothing but the pause flag (a rule no pipeline is
    // bound to) takes the entry out of the saved layer instead of writing `paused: false`
    // onto it: a pause of an unbound rule leaves no phantom row behind.
    const binding = listTriggers(config).find((r) => r.rule === rule);
    if (!paused && binding && binding.pipelines.length === 0 && binding.project === undefined) {
      const unset = unsetConfigValue(config, `triggers.${rule}`, { scope: 'saved' });
      return unset.ok ? { ok: true } : { refused: `${verb}: ${unset.error}` };
    }
    const set = setConfigValue(config, `triggers.${rule}.paused`, paused, { scope: 'saved' });
    return set.ok ? { ok: true } : { refused: `${verb}: ${set.error}` };
  }

  // The daemon's own tick, exposed for the brain's interval and a test that moves the
  // clock: every due schedule fires once, a slept window packs into one catch-up run.
  async tickSchedules(): Promise<void> {
    await this.schedules.tick();
  }

  // A picker write names a session no conversation here runs: its file and lock are the
  // brain's own domain, and a refusal is this verb's own words — a session another live
  // process holds, or one this brain's lock still covers, is never written under it.
  async rename(id: string, title: string): Promise<WriteOutcome> {
    return this.write(() => {
      // A live session answers to any of its names — its session id, or the id this
      // client pinned, or its process key (`find`'s search), so a screen's `/title` names
      // the conversation it draws. A task or a subagent has no title.
      const live = this.target(id);
      if (live) {
        if (live.kind !== 'session') return { refused: `rename: ${id} is not a session` };
        // The conversation's own save carries the new title, so its later writes keep it.
        live.title = cutTitle(title);
        live.save();
        return { ok: true };
      }
      const root = this.rootOf('rename');
      const info = this.parked('rename', root, id);
      const outcome = renameSession(info.dir, id, title, this.brain.registry.lockToken);
      return outcome === 'renamed' ? { ok: true } : { refused: this.sessionRefusal('rename', info, outcome) };
    });
  }

  async moveToProject(id: string, project: string | null): Promise<WriteOutcome> {
    return this.write(() => {
      const live = this.brain.registry.bySession(id);
      if (live) return { refused: this.heldLive(live, 'moved') };
      const root = this.rootOf('moveToProject');
      const info = this.parked('moveToProject', root, id);
      const outcome = moveSessionToProject(info.dir, id, root, project, this.brain.registry.lockToken);
      if (outcome !== 'moved') return { refused: this.sessionRefusal('moveToProject', info, outcome) };
      dropEmptyDirs(info.dir, root); // the project's last session there, its mirror dir too
      return { ok: true };
    });
  }

  async remove(id: string): Promise<WriteOutcome> {
    return this.write(() => {
      const live = this.brain.registry.bySession(id);
      if (live) return { refused: this.heldLive(live, 'deleted') };
      const root = this.rootOf('remove');
      const info = this.parked('remove', root, id);
      const outcome = removeSession(info.dir, id, this.brain.registry.lockToken);
      if (outcome !== 'deleted') return { refused: this.sessionRefusal('remove', info, outcome) };
      dropEmptyDirs(info.dir, root);
      return { ok: true };
    });
  }

  // Archive and its reverse on a parked session: `archive` compresses the journals and
  // stamps the state file archived (`archiveSession`), and `unarchive` puts the journals
  // back and drops the stamp. A session live here is refused in the live-here words. The
  // store's success word answers `{ ok: true }` and any other outcome comes back to be
  // worded, so the store's type is what keeps the two apart.
  async archive(id: string): Promise<WriteOutcome> {
    return this.archiveWrite('archive', id, (info) => {
      const outcome = archiveSession(info.dir, id, this.brain.registry.lockToken);
      return outcome === 'archived' ? null : outcome;
    });
  }

  async unarchive(id: string): Promise<WriteOutcome> {
    return this.archiveWrite('unarchive', id, (info) => {
      const outcome = unarchiveSession(info.dir, id, this.brain.registry.lockToken);
      return outcome === 'unarchived' ? null : outcome;
    });
  }

  // Both archive verbs on the class's own write seam. A throw before the session is
  // resolved (`rootOf`/`parked`) is the seam's own refusal, already in the verb's words;
  // a throw from the store itself (an IO or zlib error) is answered here, naming the
  // session as every sibling refusal does. Every refusal passes `redactSecrets`, as every
  // line leaving the brain does.
  private archiveWrite(verb: 'archive' | 'unarchive', id: string, run: (info: SessionInfo) => RefusalOutcome | null): WriteOutcome {
    const act = verb === 'archive' ? 'archived' : 'unarchived';
    const fate = this.write((): WriteOutcome => {
      const live = this.brain.registry.bySession(id);
      if (live) return { refused: this.heldLive(live, act) };
      const root = this.rootOf(verb);
      const info = this.parked(verb, root, id);
      let outcome: RefusalOutcome | null;
      try {
        outcome = run(info);
      } catch (e) {
        return { refused: `${this.nameOf(info)} could not be ${act} — ${e instanceof Error ? e.message : String(e)}` };
      }
      if (outcome !== null) return { refused: this.sessionRefusal(verb, info, outcome) };
      return { ok: true };
    });
    return 'refused' in fate ? { refused: redactSecrets(fate.refused) } : fate;
  }

  // A fresh session of the brain's own. The id is this client's own name for it — its
  // process key until it keeps a session id — so the first send, save and close all name
  // the one conversation. The carry is the chat it replaces (its ↑/↓ history, turn, last
  // verb and drawn rows), set on the conversation here so a screen that holds no live
  // object loses none of it. A fresh start carries the memory across a clear and the
  // default shell directory (`Conversation.startFresh`), as `/new` and `/clear` open.
  // The SCREEN owns which conversation is shown (`registry.show` at its adopt): a verb
  // never moves that pointer, so a reply the screen drops leaves it naming what it drew.
  async newSession(carry?: NewSessionCarry): Promise<{ id: string }> {
    this.sync();
    const c = this.brain.registry.create(carry);
    c.startFresh();
    // News the conversation left was holding for its turn's end follows the person to
    // the fresh one. A `/clear` closes the old conversation before this call, so its
    // notes come from the carry's own slot when `find` no longer names it.
    if (carry?.carryFrom) {
      const prev = this.find(carry.carryFrom);
      let held: string[] = [];
      if (prev) {
        held = prev.laterNotes;
        prev.laterNotes = [];
      } else if (this.carriedNotes?.from === carry.carryFrom) {
        held = this.carriedNotes.notes;
      }
      this.carriedNotes = null;
      for (const line of held) c.pluginNote(line);
    }
    const id = c.key;
    this.ids.set(c, id);
    this.watch(c);
    // The fresh rows (what the memory keeps across a clear) go to a client that draws now,
    // not only on its next attach.
    this.fire({ type: 'rows', id, rows: [...c.getSnapshot().messages] as RowData[] });
    this.tell();
    return { id };
  }

  // The live conversation an id names, by the same search every verb makes (`find`): the
  // chat adopts the row a lifecycle verb answered with through this, and an id the client
  // pinned (`start(id)`) is found as the verbs find it. A local-only bridge: a socket
  // client has no object to hand out.
  conversation(id: string): Conversation | undefined {
    return this.target(id);
  }

  // The session's end, as the person's own verbs ask for it. `park` is the registry's own
  // put-away: a conversation that still has work of its own is refused in the park's
  // words and stays live. `clear` writes the session, marks its file closed (a restart
  // does not continue it) and releases its lock before the conversation closes — the one
  // `/clear` does, so its rows are on disk for `/resume` and the file a watcher reads
  // goes. Marking the file closed is best-effort: a disk error there is one log line, and
  // the conversation still closes and its lock is still released — a save that succeeded
  // never makes the clear refusable.
  async close(id: string, kind: 'park' | 'clear'): Promise<WriteOutcome> {
    return this.write(() => {
      if (!id) return { refused: 'close: an id is required' };
      if (kind !== 'park' && kind !== 'clear') return { refused: 'close: kind must be park or clear' };
      const c = this.session('close', id);
      if (kind === 'park') {
        // A person's `/park` of a pipeline run ends it for good: the driver writes the
        // row as `cancelled` and never resumes. A run still at work refuses the park.
        if (c.sessionId) this.pipelines.personParked(c.sessionId);
        this.brain.registry.park(c);
        return { ok: true };
      }
      c.save({ silent: true });
      const sid = c.sessionId;
      const home = sid ? c.homes.get(sid) ?? this.brain.registry.sessionRoot() : null;
      if (sid && home) {
        try { closeSession(home, sid); } catch (e) {
          c.deps.pushLog(redactSecrets(`[session] not closed: ${e instanceof Error ? e.message : String(e)}`));
        }
      }
      c.releaseLock();
      // The notes it held for a turn's end follow the person to the fresh session the
      // clear's carry names — the conversation is closed and `find` cannot see it.
      if (c.laterNotes.length) this.carriedNotes = { from: id, notes: [...c.laterNotes] };
      c.close('clear');
      this.tell(c);
      return { ok: true };
    });
  }

  // The branch the person asks for. Both kinds are the registry's own fork: a session of
  // its own beside the original, opening `parent: …` in its journal, one note in its chat
  // and a toast in the original — and starting with no outcome, whatever the parent
  // declared (the branch's work declares its own). The wire carries ids and words only:
  // the copy is built here from the conversation, never shipped from a client.
  async fork(id: string, kind: 'fork' | 'btw', text?: string): Promise<ForkOutcome> {
    return this.write(() => {
      if (!id) return { refused: 'fork: an id is required' };
      if (kind !== 'fork' && kind !== 'btw') return { refused: 'fork: kind must be fork or btw' };
      if (kind === 'btw' && !text) return { refused: "fork: the aside's id is required" };
      const c = this.session('fork', id);
      let branch: Conversation;
      if (kind === 'fork') {
        branch = this.brain.registry.forkOf(c, {
          title: `${c.title} (fork)`,
          messages: c.currentRows(),
          api: closeOpenTurn(cleanCutApi(c.api)),
        });
      } else {
        const out = c.btwFork(text ?? '');
        if (!out.ok) {
          return {
            refused: out.reason === 'gone'
              ? 'fork: the context this question was asked in is gone'
              : 'fork: only a finished aside can be forked — this one has no answer',
          };
        }
        branch = out.branch;
      }
      this.sync();
      const bid = this.idOf(branch);
      // The copy's rows go to a client that draws the branch now, as a reattach's replay
      // would carry them.
      this.fire({ type: 'rows', id: bid, rows: [...branch.getSnapshot().messages] as RowData[] });
      this.tell();
      return { ok: true, id: bid };
    });
  }

  // The session as it stands now is written. The write is the session's own — a file
  // changed elsewhere forks it and says so, exactly as a turn's save does — and a
  // conversation that has said nothing writes nothing.
  async persist(id: string): Promise<WriteOutcome> {
    return this.write(() => {
      this.session('persist', id).save();
      return { ok: true };
    });
  }

  // A saved session is opened on the brain, under its own id. A live session answers as it
  // stands; one the brain's registry does not hold is read from its file — fingerprint
  // first, then content, the order every open takes — locked with the brain's own token,
  // and restored as a conversation the screen may show. A foreign lock or an unreadable
  // file is refused in this verb's own words.
  async openSession(id: string): Promise<OpenOutcome> {
    return this.write(() => {
      if (!id) return { refused: 'openSession: an id is required' };
      const live = this.find(id);
      if (live) {
        return live.kind === 'session' ? { ok: true, takenBack: true, draft: live.keptDraft } : { refused: `openSession: ${id} is not a session` };
      }
      const root = this.rootOf('openSession');
      const info = listSessions(root).find((s) => s.id === id);
      if (!info) return { refused: `openSession: no session ${id}` };
      const fp = sessionFingerprint(info.dir, id);
      const s = loadSession(info.dir, id);
      if (!s) return { refused: `openSession: ${id} cannot be read` };
      // An archived session's journals are `.gz` on disk: restoring it would come back
      // with no history, so the open is refused until the picker unarchives it. The
      // picker's `⏎` refuses an archived row itself; this is the brain's own backstop
      // for every other door (`/resume <n>` among them).
      if (info.archived || s.archivedAt) {
        return { refused: `openSession: «${info.title || id}» is archived — unarchive it in the picker (Tab to archived, ^a)` };
      }
      if (acquireLock(info.dir, id, this.brain.registry.lockToken).status === 'held') {
        return { refused: `openSession: «${s.title || id}» is open in another flow-assist process` };
      }
      const c = this.brain.registry.restore(s, fp, info.dir);
      this.sync();
      // The restored transcript goes to a client that draws NOW, not only on its next
      // attach — the same announcement `newSession` makes: a screen's rows are never its
      // memory of a push it happened to catch (R21).
      this.fire({ type: 'rows', id: this.idOf(c), rows: [...c.getSnapshot().messages] as RowData[] });
      this.tell(c);
      // A parked session's own draft, as its file kept it: the screen restores it without
      // reading the session store itself.
      return { ok: true, draft: s.draft };
    });
  }

  // The conversation the screen draws now moves the brain's on-screen pointer — the one the
  // result toasts and the wake rules read. Only a session is a screen's conversation. The
  // screen also says whether it shows the conversation's END (`end`, absent means yes):
  // an end that lands while it does is seen AT its landing, one that lands behind a cover
  // or a closed chat stays unread. Showing is also where an unread stops being owed: the
  // read clears the attention bookkeeping and marks the end seen.
  async show(id: string, opts?: { end?: boolean }): Promise<OpenOutcome> {
    const c = this.target(id);
    if (!c) return { refused: notLive('show', id).error };
    if (c.kind !== 'session') return { refused: `show: ${id} is not a session` };
    c.claimedEnd = opts?.end !== false;
    // On screen again: a session kept headless stops being the person's waiting work and
    // is nobody's to park when it comes to rest.
    this.brain.registry.reclaim(c);
    this.brain.registry.show(c);
    // A settings file changed while the host was off is asked about in the chat that
    // draws this conversation now (the App supplies the guard's service).
    void c.askConfigChanges();
    if (c.claimedEnd && c.sessionId) {
      c.markSeen();
      this.brain.registry.forget(c.sessionId);
      this.tell(c);
    }
    return { ok: true };
  }

  // `/compact`: the conversation's own compaction, run here where the model loop and the
  // history are. Acceptance only; the end arrives as a turn-end on the stream.
  async compact(id: string): Promise<WriteOutcome> {
    return this.write(() => {
      this.session('compact', id).compact();
      return { ok: true };
    });
  }

  // `/btw <question>`: the aside runs in the conversation, from its own history, without
  // joining it. Its block and its answer are rows the stream carries.
  async btw(id: string, text: string): Promise<WriteOutcome> {
    return this.write(() => {
      if (typeof text !== 'string' || !text.trim()) return { refused: 'btw: a question is required' };
      const c = this.session('btw', id);
      c.askBtw(text);
      return { ok: true };
    });
  }

  // `/cd`: the shell's directory moves here, under the same roots rule the person's move
  // takes (by real path). The answer names the directory the brain holds after the move.
  async setCwd(id: string, target: CdTarget): Promise<CdOutcome> {
    return this.write(() => {
      const c = this.session('setCwd', id);
      const kind = target?.kind;
      if (kind === 'dir') {
        const dir = String((target as { dir?: unknown }).dir ?? '');
        if (!dir) return { refused: 'setCwd: a directory is required' };
        try {
          c.shell.setCwd(cdChatTarget(c.deps.config() as Parameters<typeof cdChatTarget>[0], dir, c.shell.cwd()));
        } catch (e) {
          return { refused: `setCwd: ${e instanceof Error ? e.message : String(e)}` };
        }
      } else if (kind === 'previous') {
        const prev = c.shell.previous();
        if (!prev) return { refused: '/cd -: nowhere to go back to yet' };
        c.shell.setCwd(prev);
      } else if (kind === 'default') {
        c.shell.setCwd(null);
      } else {
        return { refused: 'setCwd: target must be default, previous or a directory' };
      }
      // Every state-changing verb calls noticeStateChange() itself: the moved `shellCwd`
      // reaches the pushed read side without leaning on any note said beside it.
      c.noticeStateChange();
      return { ok: true, cwd: c.shell.cwd() };
    });
  }

  // A path word's completion: the chat field's own completer (`completePath` over
  // `listDirectory`/`realOf`) run against this conversation's CURRENT shell directory and
  // the configured roots by real path — the wall `setCwd` and `run_command` keep, so a
  // word that walks out of the roots reads no listing out there and a link whose real
  // path leaves them is never offered. The word wall (`pathWordWall`) runs first, before
  // any listing. `/cd`'s recents are not added here: the list rides the read side
  // (`recentCwd`) and the client offers them itself.
  async completePath(id: string, word: string, dirsOnly?: boolean): Promise<PathCompleteOutcome> {
    try {
      const c = this.session('completePath', id);
      const wall = pathWordWall(word);
      if (wall) return { ok: 'refused', error: wall };
      const cwd = c.shell.cwd();
      const listing = completeWord(word, {
        cwd,
        roots: shellRoots(c.deps.config() as Parameters<typeof shellRoots>[0]).map(realOf),
        list: listDirectory,
        real: realOf,
        ...(dirsOnly === true ? { dirsOnly: true } : {}),
      });
      return { ok: true, candidates: listing.candidates ?? [], names: listing.names ?? {}, cwd };
    } catch (e) {
      return { ok: 'refused', error: e instanceof Error ? e.message : String(e) };
    }
  }

  // A child the person starts: the brain's own schedule, slot and first turn. The child
  // stays after its answer (a subagent the person started), so its node is what a later
  // message and a stop name it by.
  async startChild(id: string, spec: StartChildSpec): Promise<StartChildOutcome> {
    return this.write(() => {
      const c = this.session('startChild', id);
      const slots = c.deps.children;
      if (!slots) return { refused: 'startChild: subagents are unavailable here' };
      const journalId = c.keepPersonWork(spec.journalLine);
      const started = scheduleChild(
        {
          kind: spec.kind, label: spec.label, prompt: spec.prompt, by: 'person', writes: spec.writes ?? 'ask',
          ...(spec.summary ? { summary: spec.summary } : {}),
          ...(spec.agent ? { agent: spec.agent as never } : {}),
          ...(spec.toolGroups ? { toolGroups: spec.toolGroups } : {}),
          ...(spec.skills ? { skills: spec.skills as never } : {}),
          ...(spec.preloadText ? { preloadText: spec.preloadText } : {}),
          ...(spec.model ? { model: spec.model } : {}),
          ...(spec.scope ? { scope: spec.scope } : {}),
        },
        0,
        {
          startChild: (s) => c.startChild(s, journalId),
          slots,
          showMessage: (text) => (c.deps.services() as { showMessage?: (t: string) => void }).showMessage?.(text),
          pushLog: (line) => c.deps.pushLog(line),
          notify: () => c.deps.notify(),
        },
      );
      if ('refused' in started) return { refused: started.refused };
      // The record rides the start — a refused start trusts nothing — and it is of the
      // bytes the start ran (`spec.agent.hash`), never a fresh read's: a file edited
      // before this lands stands with its NEW hash unrecorded.
      if (spec.agent) this.recordStartedAgent(c, spec.agent as { id: string; hash: string; source: string; path?: string });
      if (spec.autoMode) started.child.setAutoMode(spec.autoMode);
      return { ok: true, node: started.child.key };
    });
  }

  // The children a conversation runs and the ones that ended — the listing's and the
  // panel's data, keyed by the node a stop or a message names.
  async children(id: string): Promise<ChildrenData> {
    const c = this.session('children', id);
    const states = c.runningChildren();
    const running: ChildRow[] = [...c.children].map((child, i) => ({
      node: child.key,
      label: child.label,
      kind: child.kind as ChildRow['kind'],
      status: states[i]!.status,
      ...(states[i]!.answered ? { answered: true } : {}),
    }));
    return {
      running,
      // The end each one carried: `ms`/`tokens` are what it reported, and absent is "not
      // reported" — the row never invents a duration or a count of 0.
      ended: c.endedChildren.map((e) => ({
        ...(e.node !== undefined ? { node: e.node } : {}), label: e.label, kind: e.kind, outcome: e.outcome,
        ...(e.ms !== undefined ? { ms: e.ms } : {}),
        ...(e.tokens !== undefined ? { tokens: e.tokens } : {}),
      })),
      endedShells: c.endedShellsListed().map((job) => this.shellData(job)),
    };
  }

  // A message to a child that stayed after its answer: the child's own `receive`, which a
  // working child queues and an idle one runs as a later turn.
  async tellChild(id: string, node: string, text: string): Promise<WriteOutcome> {
    return this.write(() => {
      if (!node) return { refused: 'tellChild: a child is required' };
      const c = this.session('tellChild', id);
      const child = c.nodeByKey(node);
      if (!child) return { refused: `tellChild: no child ${node}` };
      const sent = child.receive(text);
      return 'refused' in sent ? { refused: `tellChild: ${sent.refused}` } : { ok: true };
    });
  }

  // Stops a child's subtree, or every child of the conversation (`node` null). The stop is
  // the person's, so the child's own stop line says so.
  async stopChild(id: string, node: string | null): Promise<WriteOutcome> {
    return this.write(() => {
      const c = this.session('stopChild', id);
      if (node === null) {
        if (!c.children.size) return { refused: 'stopChild: no child runs here' };
        c.stopSubtree('/subagent stop');
        return { ok: true };
      }
      const child = c.nodeByKey(node);
      if (!child) return { refused: `stopChild: no child ${node}` };
      child.stopSubtree('/subagent stop');
      return { ok: true };
    });
  }

  // Ends a child's subtree — the person's `close`: refused while anything in it works, in
  // the words the close itself uses. The close is the person's, so its end lines say so.
  // A failed child's close hands over its last words: the outcome carries the one line
  // (`Conversation.closeWords`) the toast reads.
  async closeChild(id: string, node: string): Promise<WriteOutcome> {
    return this.write(() => {
      const c = this.session('closeChild', id);
      const child = c.nodeByKey(node);
      if (!child) return { refused: `closeChild: no child ${node}` };
      const done = child.closeSubtree('person');
      if ('refused' in done) return { refused: done.refused };
      const said = child.closeWords();
      return said ? { ok: true, said } : { ok: true };
    });
  }

  // The person's memory, as `/memory` reads it: the files are read now, each fact marked
  // when the host did not write it.
  async memory(id: string): Promise<MemoryData> {
    const lists = this.session('memory', id).memoryLists();
    const row = (scope: 'global' | 'project') => (f: FactRow): MemoryRow => ({
      scope, id: f.id, name: f.name, description: f.description, type: f.type, text: f.text,
      ...(f.hash ? { hash: f.hash } : {}), ...(f.outside ? { outside: true } : {}),
    });
    return {
      global: lists.global.map(row('global')),
      project: lists.project.map(row('project')),
      projectLabel: lists.projectLabel,
    };
  }

  // `/memory forget`: each named fact's file is removed in its own scope's workspace. A
  // file that cannot be removed is named in the refusal; the ones before it stay removed.
  async forgetMemory(id: string, facts: Array<{ scope: 'global' | 'project'; id: string }>): Promise<WriteOutcome> {
    return this.write(() => {
      const c = this.session('forgetMemory', id);
      const cfg = c.deps.config();
      const project = c.currentProject();
      const failed: string[] = [];
      for (const f of Array.isArray(facts) ? facts : []) {
        const scope = f.scope === 'global' ? 'global' : 'project';
        if (!removeFact(workspaceFor(cfg, project, scope), f.id)) failed.push(`memory/${f.id}.md`);
      }
      return failed.length ? { refused: `forgetMemory: not removed: ${failed.join(', ')}` } : { ok: true };
    });
  }

  // `/memory accept`: the hash the listing showed is recorded for each fact, and the index
  // is written again. A file that no longer hashes to what was shown is refused.
  async acceptMemory(id: string, facts: Array<{ scope: 'global' | 'project'; id: string; hash: string }>): Promise<WriteOutcome> {
    return this.write(() => {
      const c = this.session('acceptMemory', id);
      const cfg = c.deps.config();
      const project = c.currentProject();
      const refused: string[] = [];
      for (const f of Array.isArray(facts) ? facts : []) {
        const scope = f.scope === 'global' ? 'global' : 'project';
        const ws = workspaceFor(cfg, project, scope);
        // The person accepts what the listing showed: a file that changed since (or is
        // gone) is not what they read, so nothing is recorded for it.
        const now = readFacts(ws).find((x) => x.id === f.id)?.hash;
        if (now !== f.hash || !acceptFact(ws, f.id, f.hash)) refused.push(`memory/${f.id}.md`);
        else writeIndex(ws);
      }
      return refused.length ? { refused: `acceptMemory: changed since it was shown: ${refused.join(', ')}` } : { ok: true };
    });
  }

  // A note the screen says into the conversation: the brain appends the display-only row
  // (and journals it, as every note is), and the clients hear the list move.
  async note(id: string, text: string): Promise<WriteOutcome> {
    return this.write(() => {
      if (typeof text !== 'string' || !text) return { refused: 'note: a line is required' };
      const c = this.session('note', id);
      c.pushNote(text);
      c.noticeStateChange();
      return { ok: true };
    });
  }

  // The `/usage` body, composed where the session's home is known: the live line over
  // the report's tables, or the export block when `arg` says 'export'. Read-only.
  async usage(id: string, arg: string): Promise<string> {
    const c = this.session('usage', id);
    return c.usageBlock(arg);
  }

  // A plugin's news into a conversation: held to the turn's end while one runs.
  async pluginNote(id: string, text: string): Promise<WriteOutcome> {
    return this.write(() => {
      if (typeof text !== 'string' || !text) return { refused: 'pluginNote: a line is required' };
      const c = this.session('pluginNote', id);
      c.pluginNote(text);
      c.noticeStateChange();
      return { ok: true };
    });
  }

  // The chat's field, as the session keeps it: the text a save writes and a restart
  // restores. Not drawn, so no client is told; the next save reads it.
  async setDraft(id: string, text: string): Promise<WriteOutcome> {
    return this.write(() => {
      const c = this.session('setDraft', id);
      c.keptDraft = typeof text === 'string' ? text : '';
      return { ok: true };
    });
  }

  // The screen leaves a conversation: the registry parks it now when quiescent, else keeps
  // it headless and parks it when its work is done. The screen's claim to its end goes
  // with the leave — what lands after is nobody's to see at once.
  async retire(id: string): Promise<WriteOutcome> {
    return this.write(() => {
      const c = this.session('retire', id);
      c.claimedEnd = false;
      // A pipeline run is the driver's, not the chat's: leaving it ends a person's
      // presence and hands the wheel back on the hand-back clock; it is never parked as
      // a left chat would be. The run puts itself away when it comes to rest.
      if (c.sessionId && this.pipelines.personLeft(c.sessionId)) return { ok: true };
      this.brain.registry.retire(c);
      return { ok: true };
    });
  }

  // A screen that drew a conversation has died without saying it left (its terminal is
  // gone): the claim on the conversation's end goes with it, and a pipeline run reads the
  // loss as the person leaving. Nothing is parked here — a run puts itself away when its
  // work is done — so an ordinary chat keeps running headless, as after a leave.
  screenLeft(id: string): WriteOutcome {
    return this.write(() => {
      const c = this.find(id);
      if (!c || c.kind !== 'session') return { ok: true };
      c.claimedEnd = false;
      if (c.sessionId) this.pipelines.personLeft(c.sessionId);
      return { ok: true };
    });
  }

  // The person attached an image by its path: the brain reads the file the person chose,
  // checks its magic bytes and the limit, and keeps the ref in the conversation (the bytes
  // read once, here, are the ones sent). A path it cannot read as an image is refused in
  // the loader's own words.
  async attachImage(id: string, spelled: string): Promise<AttachImageOutcome> {
    return this.write(() => {
      if (typeof spelled !== 'string' || !spelled.trim()) return { refused: 'attachImage: a path is required' };
      const c = this.session('attachImage', id);
      const limits = imageLimits(c.deps.config().ai);
      if (!limits.enabled) return { refused: 'attachImage: images are off — config set ai.images.enabled true' };
      // The session's model: one whose `input` names no images refuses the attach in
      // its own words, before the file is read.
      const model = c.effectiveModel();
      if (!modelTakesImages(c.deps.config().ai, model)) return { refused: `attachImage: ${model} takes no images (input) — the image is not attached` };
      const loaded = loadImageFile(spelled, c.shell.cwd(), limits.maxBytes);
      if (!loaded.ok) return { refused: `attachImage: ${loaded.error}` };
      return { ok: true, n: c.attachImage(loaded) };
    });
  }

  // A picker write's fate: the caller's answer, or the failure's own words. Nothing is
  // half-applied behind a refusal — `renameSession`/`remove`/`moveSessionToProject` take
  // the lock first and write nothing a held session owns.
  private write<T extends { ok: true } | { refused: string }>(run: () => T): T | { refused: string } {
    try { return run(); } catch (e) { return { refused: e instanceof Error ? e.message : String(e) }; }
  }

  // A verb that writes and answers a value (a queue exit's line): the same fate shape as
  // `write`, and the same refusal in the verb's own name.
  private writeText<T extends { ok: true } | { refused: string }>(verb: string, id: string, run: (c: Conversation) => T): T | { refused: string } {
    try { return run(this.session(verb, id)); } catch (e) { return { refused: e instanceof Error ? e.message : String(e) }; }
  }

  private rootOf(verb: string): string {
    const root = this.brain.registry.sessionRoot();
    if (!root) throw new Error(`${verb}: sessions are not saved here (no sessions directory)`);
    return root;
  }

  private parked(verb: string, root: string, id: string): SessionInfo {
    const info = listSessions(root).find((s) => s.id === id);
    if (!info) throw new Error(`${verb}: no session ${id}`);
    return info;
  }

  // What a session is called in a refusal: its title, else its id.
  private nameOf(info: SessionInfo): string {
    return `"${info.title || info.id}"`;
  }

  private heldLive(c: Conversation, verb: 'moved' | 'deleted' | 'archived' | 'unarchived'): string {
    const name = `"${c.title || c.sessionId}"`;
    return `${name} is still open here — it cannot be ${verb} until its work has ended`;
  }

  private sessionRefusal(verb: PickerVerb, info: SessionInfo, outcome: RefusalOutcome): string {
    const name = this.nameOf(info);
    const done = VERB_DONE[verb];
    if (outcome === 'held') return `${name} is open in another flow-assist process — it cannot be ${verb === 'rename' ? 'renamed here' : done}`;
    if (outcome === 'ours') return `${name} is still open here — it cannot be ${done} until it is put away`;
    if (outcome === 'missing') return `${name} is gone — its file was removed`;
    if (outcome === 'archived') return `${name} is archived — unarchive it first`;
    if (outcome === 'not-archived') return `${name} is not archived`;
    if (outcome === 'here') return `${name} is already in this project`;
    if (outcome === 'exists') return `${name} could not be moved — a session already exists there`;
    // Every refusal outcome is worded above: a new one fails to compile here, never a bare
    // `${verb}: ${outcome}` line on screen.
    const unworded: never = outcome;
    return `${verb}: ${String(unworded)}`;
  }

  enqueue(id: string, text: string): void {
    const c = this.resolve('enqueue', id);
    // A queued person message is a person's word too: it takes the wheel.
    if (c.sessionId) this.pipelines.personWrite(c.sessionId);
    c.enqueue(text);
  }

  // An answer is person-voice activity without a takeover: it resets the hand-back clock
  // of a run a person already drives.
  private personSpoke(c: Conversation): void {
    if (c.sessionId) this.pipelines.personActivity(c.sessionId);
  }

  // The screen the person's plugins show now, handed over by the client that draws them:
  // last write wins, and the items are cleaned and capped HERE — before a model can ever
  // read them — by the same pipeline `chatContext` uses (`cleanItem`/`capItems`). The
  // screen is never a message and never the journal's: the brain keeps the upload across
  // a conversation's close, and only a later upload replaces it.
  setScreen(id: string, items: ScreenItem[]): void {
    if (!id) return;
    const clean = capItems((Array.isArray(items) ? items : []).map(cleanItem).filter((it): it is ContextItem => it !== null));
    // An upload is a use: the key is placed newest, so the overflow drops by last use.
    this.screens.delete(id);
    this.screens.set(id, clean);
    this.pruneScreens();
  }

  // The names a live conversation answers to as a screen's id: the pinned one, its
  // session's and its process key — the same three `screenItems` reads.
  private liveScreenNames(): Set<string> {
    const names = new Set<string>();
    for (const c of this.brain.registry.live()) {
      if (c.closed) continue;
      const pinned = this.ids.get(c);
      if (pinned) names.add(pinned);
      if (c.sessionId) names.add(c.sessionId);
      names.add(c.key);
    }
    return names;
  }

  // The uploaded screens a name no live conversation answers to are held to
  // SCREENS_OVERFLOW, the name that left longest ago dropped first.
  private pruneScreens(): void {
    const live = this.liveScreenNames();
    const left = [...this.screens.keys()].filter((id) => !live.has(id));
    for (const id of left.slice(0, Math.max(0, left.length - SCREENS_OVERFLOW))) this.screens.delete(id);
  }

  // The in-process door opens screens itself (`services.screens` is the App's): no
  // `openScreen` request ever crosses it, so an answer has nothing to settle and says so.
  async screenOpened(_id: string, _request: string, _result: ScreenOpenedResult): Promise<WriteOutcome> {
    return { refused: 'screenOpened: no screen request waits on the in-process door — the App opens its own screens' };
  }

  // The screen this conversation's requests end with, read at request-build time: the
  // last one its client handed over. A screen is uploaded under the id the client has —
  // the brain's pinned id, or one of the conversation's own names before it is pinned —
  // so the read asks all of them, the pinned id first. A child's screen is its session's.
  screenItems(c: Conversation): ContextItem[] {
    const root = this.rootSession(c);
    const ids = [this.ids.get(root), root.sessionId, root.key].filter((id): id is string => !!id);
    for (const id of ids) {
      const items = this.screens.get(id);
      if (items) return items;
    }
    return [];
  }

  // The id the client knows a conversation by (`idOf`), for the events the brain sends
  // back to that client: a screen request names the conversation its answer belongs to.
  idFor(c: Conversation): string { return this.idOf(c); }

  // A chat turn applied at least one write: the marker its client reloads its plugins
  // from (`afterWrite`). One per turn — the turn's own end is where it is raised — and
  // the conversation named is the session whose work it is, a child's writes included.
  writeApplied(c: Conversation): void {
    this.fire({ type: 'writeApplied', id: this.idOf(this.rootSession(c)) });
  }

  // The session at the top of a conversation's tree: a screen and a reload belong to the
  // session the person draws, never to a task or a subagent below it.
  private rootSession(c: Conversation): Conversation {
    let root = c;
    while (root.parent) root = root.parent;
    return root;
  }

  // The engine state one conversation holds. Every list is a copy: a client reads the
  // brain's plan, history and queue without holding the objects the brain still edits.
  // The environment is never read here: the terminal's `!!` is the only thing that reads
  // it, through the shell task's own verb.
  async engine(id: string): Promise<EngineState> {
    const c = this.session('engine', id);
    return {
      plan: c.plan.snapshot(),
      prompts: [...c.prompts],
      queue: c.queue.map((q) => q.text),
      autoMode: c.autoMode,
      autoHeld: c.autoHeldNow(),
      shellCwd: c.shell.cwd(),
      recentCwd: c.shell.recents(),
    };
  }

  // `/context`: how full this conversation's next request would be, read where its screens,
  // plan, summary and history are — the brain. The count of items that go as stubs and of
  // what `recall` brought back are the recall line's own figures.
  async context(id: string): Promise<ContextData> {
    const c = this.session('context', id);
    const items = c.recallItems();
    return {
      reading: c.contextReading(),
      stubbed: items.filter((i) => isStubbed(i, c.recall.stubbed, c.deps.config().ai)).length,
      recalled: c.recall.recalled.size,
    };
  }

  // `/model`: the model this conversation's requests carry, chosen from the config's own
  // names. A switch drops the effort that named the old model's shape, is said as a note
  // and is saved with the session — the same three steps the picker took on a live
  // conversation, now the brain's.
  async setModel(id: string, model: string | null): Promise<WriteOutcome> {
    return this.write(() => {
      const c = this.session('setModel', id);
      const asked = typeof model === 'string' ? model : 'default';
      // The vocabulary is the conversation's own: a role word and a bare id resolve
      // within the provider this conversation is scoped to.
      const got = modelChoice(c.deps.config().ai, asked, c.providerOf());
      if ('error' in got) return { refused: got.error };
      c.model = got.model ?? undefined;
      c.effort = undefined;
      // The note names the row the word landed on, the label the panel draws for it: the
      // row named as typed, or — a role word, which no row is named by — the row its
      // model is. A word that is both resolves as the role, so the name alone never
      // settles it: the model must match too.
      const rows = modelRows(c.deps.config().ai, c.providerOf());
      const row = rows.find((r) => r.name === asked.trim() && r.model === got.model)
        ?? rows.find((r) => r.model !== null && r.model === got.model);
      c.pushNote(`model: ${row?.label ?? asked.trim()}`);
      c.save();
      // Every state-changing verb calls noticeStateChange() itself: the note beside it is
      // a note, and may go its own way.
      c.noticeStateChange();
      return { ok: true };
    });
  }

  // `/effort`: the thinking effort this conversation's requests ask for, one of the
  // current model's own levels; null is the model's own. A level the shape cannot say is
  // refused in `/effort`'s words, and the effort is saved with the session as a model is.
  async setEffort(id: string, effort: string | null): Promise<WriteOutcome> {
    return this.write(() => {
      const c = this.session('setEffort', id);
      const ai = c.deps.config().ai;
      const key = typeof effort === 'string' ? effort.trim().toLowerCase() : EFFORT_RESET;
      const levels = effortChoices(ai, c.effectiveModel());
      if (key !== EFFORT_RESET && !levels?.includes(key)) {
        return { refused: levels ? `/effort takes ${levels.join(', ')} or default (the model's own)` : NO_THINKING_SHAPE };
      }
      c.effort = key === EFFORT_RESET ? undefined : key;
      c.pushNote(`effort: ${key}`);
      c.save();
      // Every state-changing verb calls noticeStateChange() itself (see `setModel`).
      c.noticeStateChange();
      return { ok: true };
    });
  }

  // ── the person's own shell, where the brain runs it
  // `!command` and `!cmd &`: the conversation's own directory, roots and process. The
  // foreground run is started and answered as accepted (its rows and end go down the
  // stream); a background one answers the job's start or the refusal its own words.
  async shell(id: string, cmd: string, opts: { background?: boolean } = {}): Promise<WriteOutcome> {
    return this.write(() => {
      if (!id) return { refused: 'shell: an id is required' };
      if (typeof cmd !== 'string' || !cmd.trim()) return { refused: 'shell: a command is required' };
      const c = this.session('shell', id);
      if (opts.background) {
        const command = backgroundCommand(cmd);
        if (command === null) return { refused: 'shell: a background command ends with &' };
        return startBackgroundShell(c, command, cmd);
      }
      // A foreground command is refused while the conversation works, as the field's own
      // check is; a background one is not — the field is free at once.
      if (c.busy) return { refused: 'shell: an answer or a command is still running — wait, or stop it with Esc' };
      void c.runShell(cmd);
      return { ok: true };
    });
  }

  // The background shells the work picker lists — the SAME set the tree draws: the kept
  // jobs that run and the ends nobody has opened, across the conversation's subtree. A
  // model probe that never settled into a job is not in it.
  async jobs(id: string): Promise<JobRow[]> {
    const c = this.session('jobs', id);
    return c.workJobs().map(({ job, owner }) => this.shellData(job, owner.parent ? owner.label : 'this chat'));
  }

  // One background shell's output as its pager draws it: the running job or an ended one,
  // here or below. The job keeps its own bounded buffer and the console data's caps are the
  // view's, so nothing is cut twice.
  async jobOutput(id: string, name: string): Promise<JobOutput> {
    const c = this.session('jobOutput', id);
    const found = c.jobByKey(`job:${name}`) ?? c.endedShellById(name);
    if (!found) throw new Error(`jobOutput: no job ${name} here`);
    return { data: jobConsoleData(found.job), startedAt: found.job.startedAt };
  }

  private shellData(job: import('../assistant/shell-job.js').ShellJob, owner?: string): ShellData {
    return {
      id: job.id,
      command: job.command,
      state: job.statusText,
      running: job.running,
      ms: job.ms,
      lines: job.lines,
      ...(owner ? { owner } : {}),
    };
  }

  // A job the person ends: the running one the subtree holds under that name, as their
  // own kill. A name nothing runs is refused, never a quiet success.
  async killJob(id: string, name: string): Promise<WriteOutcome> {
    return this.write(() => {
      if (!id) return { refused: 'killJob: an id is required' };
      if (typeof name !== 'string' || !name) return { refused: 'killJob: a job name is required' };
      const c = this.session('killJob', id);
      const found = c.jobByKey(`job:${name}`);
      if (!found) return { refused: `killJob: no job ${name} runs here` };
      if (!found.owner.killJob(found.job, 'person')) return { refused: `killJob: ${name} is not running` };
      return { ok: true };
    });
  }

  // The world a terminal's `!!` runs in: the brain's shell directory and the person's own
  // whole environment. This is the one reply that carries an environment; the engine
  // read beside it still names the directory alone.
  async shellEnv(id: string): Promise<ShellWorld> {
    const c = this.session('shellEnv', id);
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(process.env)) if (typeof value === 'string') env[name] = value;
    return { cwd: c.shell.cwd(), env };
  }

  // The terminal's `!!` begins here: the conversation is busy until its recording lands.
  async interactiveStart(id: string, line: string): Promise<WriteOutcome> {
    return this.write(() => {
      if (!id) return { refused: 'interactiveStart: an id is required' };
      return startInteractiveRun(this.session('interactiveStart', id), line);
    });
  }

  // The recording a terminal's `!!` made: landed exactly as an in-process run lands, its
  // turn and its outcome the brain's.
  async recordInteractive(id: string, record: InteractiveRecord): Promise<WriteOutcome> {
    try {
      const c = this.session('recordInteractive', id);
      return await landInteractiveRun(c, record);
    } catch (e) {
      return { refused: `recordInteractive: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  // The terminal's run did not return a recording: let the conversation go. An id no live
  // conversation holds has nothing to release, so a lost reply's late abort is a no-op.
  async interactiveAbort(id: string, reason: string): Promise<WriteOutcome> {
    return this.write(() => {
      if (!id) return { refused: 'interactiveAbort: an id is required' };
      const c = this.find(id);
      if (!c) return { ok: true };
      if (c.kind !== 'session') return { refused: `interactiveAbort: ${id} is not a session` };
      return abortInteractiveRun(c, String(reason ?? ''));
    });
  }

  // A `!!` window's terminal left for good: release the run and put the conversation
  // away, as a client leaving would; a run the returning client already landed or aborted
  // is left alone — only a run still in flight here is released and parked.
  releaseLeftInteractive(id: string, reason: string): WriteOutcome {
    return this.write(() => {
      const c = this.find(id);
      if (!c || c.kind !== 'session') return { ok: true };
      const had = c.interactiveRun !== null;
      const fate = abortInteractiveRun(c, reason);
      if (had && !('refused' in fate)) this.brain.registry.retire(c);
      return fate;
    });
  }

  // The auto mode is the conversation's (and rides its session file): the three rungs the
  // picker cycles, and nothing else — a mode the chat cannot draw is refused, not stored.
  async setAutoMode(id: string, mode: AutoMode): Promise<WriteOutcome> {
    return this.write(() => {
      // The id and the mode are checked before the lookup, in the order the daemon checks
      // them: a request with both wrong answers the same on either door.
      if (!id) return { refused: 'setAutoMode: an id is required' };
      if (!(AUTO_CYCLE as readonly string[]).includes(mode)) return { refused: 'setAutoMode: mode must be ask, reads or all' };
      const c = this.session('setAutoMode', id);
      c.setAutoMode(mode);
      return { ok: true };
    });
  }

  // ⇥'s hold on the person's own queued messages: held, every one of them waits for the
  // turn's end; let go, they reach the model at the next step again. A conversation's
  // queue is its own, and a queue already in the state the verb asks for is a no-op,
  // not a toggle.
  async holdQueue(id: string): Promise<WriteOutcome> {
    return this.write(() => {
      const c = this.session('holdQueue', id);
      if (!c.queue.some((q) => !q.by)) return { refused: 'holdQueue: nothing of yours is queued' };
      if (!c.held) c.toggleHold();
      return { ok: true };
    });
  }

  async releaseQueue(id: string): Promise<WriteOutcome> {
    return this.write(() => {
      const c = this.session('releaseQueue', id);
      if (!c.queue.some((q) => !q.by)) return { refused: 'releaseQueue: nothing of yours is queued' };
      if (!c.held) return { refused: 'releaseQueue: the queue is not held' };
      c.toggleHold();
      return { ok: true };
    });
  }

  // ↑'s exit: the last queued line, taken out of the brain's queue for the field. A queue
  // with nothing queued answers `text: null` — its own state, not a failure.
  async takeBackLast(id: string): Promise<TakeBackOutcome> {
    return this.writeText('takeBackLast', id, (c) => ({ ok: true, text: c.takeBackLast() }));
  }

  // ↑'s other exit: EVERY own queued line back at once, in order; authored items stay
  // queued. `texts: null` is a queue with nothing own queued — its own state, not a
  // failure. The hold dies with the queue it described.
  async takeBackAllOwn(id: string): Promise<TakeBackAllOwnOutcome> {
    return this.writeText('takeBackAllOwn', id, (c) => ({ ok: true, texts: c.takeBackAllOwn() }));
  }

  // A failed run's exit: the whole queue back to the field, in order, the queue emptied.
  async restoreQueue(id: string): Promise<RestoreQueueOutcome> {
    return this.writeText('restoreQueue', id, (c) => ({ ok: true, texts: c.restoreQueue() ?? [] }));
  }

  // A line the chat submitted that only the chat ran (a `/command`) goes into the
  // conversation's ↑/↓ history: `pushHistory` keeps it off an empty line and off a repeat
  // of the entry before it, so a replay is the same history the person saw.
  async pushPrompt(id: string, line: string): Promise<WriteOutcome> {
    return this.write(() => {
      if (!id) return { refused: 'pushPrompt: an id is required' };
      if (typeof line !== 'string') return { refused: 'pushPrompt: a line is required' };
      const c = this.session('pushPrompt', id);
      pushHistory(c.prompts, line);
      // The history is on the pushed read side: the clients hear the change, as they hear
      // a plan edit, so a screen's ↑ reads the line the session will save.
      c.noticeStateChange();
      return { ok: true };
    });
  }

  // The person's own words into a living session from outside: idle → a turn, working →
  // the queue. A closed or unknown session is refused in the verb's own words, and a
  // voice that is not the person's is refused before anything begins.
  async resume(id: string, text: string, origin: WriteOrigin = 'person'): Promise<WriteOutcome> {
    const c = this.target(id);
    if (!c) return { refused: notLive('resume', id).error };
    if (c.kind !== 'session') return { refused: `resume: ${id} is not a session` };
    const sent = c.receive(text, origin);
    return 'refused' in sent ? { refused: `resume: ${sent.refused}` } : { ok: true };
  }

  // Outside data into a living session: the inbox's framing, never the person's words.
  async post(id: string, text: string, origin: WriteOrigin = 'plugin'): Promise<WriteOutcome> {
    const c = this.target(id);
    if (!c) return { refused: notLive('post', id).error };
    if (c.kind !== 'session') return { refused: `post: ${id} is not a session` };
    const posted = c.post(text, origin);
    return 'refused' in posted ? { refused: `post: ${posted.refused}` } : { ok: true };
  }

  // A y/n the chat's own flows open on a conversation (the `/agent` and `/skill` trust
  // question). It settles however the person's y/n ends it — a dismissal resolves nobody's
  // consent (null), never true.
  askConfirm(id: string, request: { title: string; line: string; hint: string }, name: 'agent' | 'skill' = 'agent'): Promise<boolean | null> {
    const c = this.resolve('askConfirm', id);
    const asked = c.askAgentTrust(request, name);
    // The event that says the ask is done names the ASK: the same id the read side carries
    // and the answers present — one name, on the wire and off it.
    const askId = c.confirmDrawn?.identity?.askId;
    return asked.then((ok) => {
      this.fire({ type: 'ask-done', id: this.idOf(c), ...(askId ? { askId } : {}), ok });
      return ok;
    });
  }

  // A question the chat's own flows open on a conversation (`/agent`'s missing value),
  // the wizard the person answers as the state its `askUser` resolves with. This door is
  // the person speaking: the agent file's rules are skipped, so their words never fill in
  // what the person was asked for.
  askUser(id: string, questions: AskQuestion[]): Promise<AskState> {
    return this.resolve('askUser', id).askUser(questions, 'person');
  }

  // The wire's way to begin work: an id nobody names yet starts a conversation of its
  // own — a normal registry conversation, with its session, lock and mirror — kept under
  // the client's id, so a later send to that id continues it and its events carry one
  // name from the first row. An id already known (pinned, its session's or its process
  // key) leaves the conversation as it is.
  start(id: string): void {
    this.sync();
    if (this.find(id)) return;
    const c = this.brain.registry.create();
    this.ids.set(c, id);
    this.brain.registry.show(c);
    this.watch(c);
    this.tell();
  }

  // The conversation an id names: its pinned id, its session id or its process key, among
  // the LIVE ones — a closed conversation is dead and holds no name, whatever a registry
  // still lists. An empty id names nothing: a session that has none yet is never "the one
  // with no id". When several live ones match, the newest wins (`live()` lists them in the
  // order they were made). `start` and every verb answer from the same search, so a verb
  // can never land in a conversation `start` would not have named.
  private find(id: string): Conversation | undefined {
    if (!id) return undefined;
    const matches = this.brain.registry.live().filter((x) => !x.closed
      && (this.ids.get(x) === id || x.sessionId === id || x.key === id));
    return matches.at(-1);
  }

  // A verb's target: the client's own search over the brain's list as it stands now (a
  // conversation that joined since the last read is watched and named before it is used).
  private target(id: string): Conversation | undefined {
    this.sync();
    return this.find(id);
  }

  // The node within a conversation's tree whose key is `key` — the node a scoped answer
  // (`answerConfirm`'s and `stepParentAsk`'s `node`) names. The root is its own first
  // node; a closed or absent node answers none.
  private nodeIn(root: Conversation, key: string): Conversation | undefined {
    if (root.key === key) return root;
    for (const child of root.children) {
      const hit = this.nodeIn(child, key);
      if (hit) return hit;
    }
    return undefined;
  }

  // What a node-scoped answer settles: the oldest y/n or person-routed question parked
  // in the named node or below it (the chat's watch shows the same one). null for a node
  // this conversation's tree does not hold.
  private offeredNode(c: Conversation, key: string) {
    const node = this.nodeIn(c, key);
    return node ? c.offeredWithin(node) : null;
  }

  // ── the conversations this client knows
  // The id a conversation is known by: its session id once it has one, its process key
  // before — pinned when the client first meets it, so the events of one conversation
  // always carry one name.
  private idOf(c: Conversation): string {
    let id = this.ids.get(c);
    if (!id) {
      id = c.sessionId || c.key;
      this.ids.set(c, id);
    }
    return id;
  }

  // The live conversation a verb names — the one search `start` makes — refused in the
  // verb's own words: an empty id before any lookup, a named one it cannot find after.
  private resolve(verb: string, id: string): Conversation {
    this.sync();
    const c = this.find(id);
    if (!c) throw new Error(notLive(verb, id).error);
    return c;
  }

  // The live SESSION a verb names: the engine's state is a session's (a task's or a
  // subagent's belongs to the conversation that started it), and another kind is refused
  // by name rather than answered as if it had a session's file and history.
  private session(verb: string, id: string): Conversation {
    const c = this.resolve(verb, id);
    if (c.kind !== 'session') throw new Error(`${verb}: ${id} is not a session`);
    return c;
  }

  // Watches every live conversation and forgets a closed one: what the read side lists and
  // the stream reports.
  private sync(): void {
    const live = this.brain.registry.live().filter((c) => !c.closed);
    let moved = false;
    for (const c of live) {
      if (this.watched.has(c)) continue;
      this.watch(c);
      moved = true;
    }
    for (const c of [...this.watched.keys()]) {
      if (!c.closed) continue;
      this.unwatch(c);
      moved = true;
    }
    // A conversation joining or leaving moves the list. An id whose conversation moved
    // under it — a new one claims the name, or the one it had is gone — drops its drawn
    // screen with the list; a DRAWN screen this movement does not touch keeps the object
    // its view holds. Being called from a read, this does not tell the listeners — the
    // reader is holding the new list already.
    if (moved) { this.snap = null; this.dropRepointed(); }
  }

  // The DRAWN screens a list movement re-points: an id whose conversation is not the one
  // it drew under is dropped; every other keeps its object. The uploaded screen is not
  // this map's — it is the client's view state and is kept (see `unwatch`), read by
  // `screenItems`.
  private dropRepointed(): void {
    for (const [id, entry] of [...this.draws]) {
      if (this.find(id) !== (entry.conv ?? undefined)) this.draws.delete(id);
    }
  }

  private watch(c: Conversation): void {
    const offs: Array<() => void> = [];
    offs.push(c.subscribe(() => this.conversationChanged(c)));
    // What the list says of a conversation moves without a drawn change: `turn-start`
    // moves its status, and `tree` / `asking` / `children` are emitted by a child's
    // movement and the root's `notify` alone (no `changed()`). Each drops that screen and
    // the list.
    offs.push(c.on('turn-start', () => { this.syncTree(c); this.tell(c); }));
    offs.push(c.on('turn-end', (ev) => { this.tell(c); this.fire({ type: 'turn-end', id: this.idOf(c), end: ev.end }); }));
    // What landed together in the conversation's inbox: one event per landing, a count
    // and the key an alert names — the first line of the first item, cut where every
    // alert line is and redacted at the door. The items' text is the rows'.
    offs.push(c.on('inbox', (ev) => {
      this.tell(c);
      const key = redactSecrets(String(ev.items[0] ?? '').split('\n')[0] ?? '').slice(0, 120);
      this.fire({ type: 'inbox', id: this.idOf(c), count: ev.items.length, key });
    }));
    // A declared outcome announces itself once per declaration: the alert's line is the
    // wire's line, naming the declaration and the agent file the run worked under, and
    // both are redacted here — the door every line leaving the brain passes. A landing is
    // still a landing; this event is not one.
    offs.push(c.on('outcome', (ev) => this.announceOutcome(c, ev.outcome)));
    offs.push(c.on('tree', () => { this.syncTree(c); this.tell(c); }));
    offs.push(c.on('children', () => { this.syncTree(c); this.tell(c); }));
    // A y/n or question of the conversation, and a y/n or question of a descendant
    // (`asking`): both move what the read side lists as the ask, and a new one is said as
    // an `ask` event once.
    offs.push(c.on('confirm', () => { this.offerChanged(c); this.tell(c); }));
    offs.push(c.on('question', () => { this.offerChanged(c); this.tell(c); }));
    offs.push(c.on('asking', () => { this.offerChanged(c); this.tell(c); }));
    // A conversation that itself asks up (a child): the event names its own wait, and the
    // name it carries is the ask's identity — the one the answers present. A session never
    // asks up, and a child is not in the registry yet.
    offs.push(c.on('ask-parent', (ev) => { if (ev.ask) this.fire({ type: 'ask', id: this.idOf(c), kind: 'user', body: ev.ask.text, ...(ev.ask.identity ? { identity: ev.ask.identity } : {}), ...aboveOf(c.getSnapshot().messages) }); }));
    // A conversation leaving is everyone's news — its own screen goes with the list's
    // rebuild below.
    offs.push(c.on('closed', () => { this.unwatch(c); this.tell(); }));
    this.watched.set(c, () => { for (const off of offs) off(); });
    // Its rows are read from its own snapshot; nothing is sent until it moves. An ask it
    // already holds is not new — the snapshot a late client reads carries it.
    this.lastRows.set(c, c.getSnapshot().messages);
    this.lastOffered.set(c, this.askOf(c));
    // The children it already runs: their rows and asks ride its snapshot too.
    this.syncTree(c);
  }

  // The live descendants of a watched conversation, subscribed to its tell: a child's own
  // row, ask or end moves the session's snapshot, which is where a client that draws no
  // live object reads the child. Runs again whenever the tree moves, so a child that
  // started or ended joins or leaves the set. A child's STREAM is coalesced by
  // `tellCoalesced`: one push per event-loop turn, never one per row.
  private syncTree(root: Conversation): void {
    const held = this.treeWatched.get(root) ?? new Map<Conversation, () => void>();
    const live = new Set<Conversation>();
    const walk = (c: Conversation): void => {
      for (const child of c.children) {
        if (child.closed) continue;
        live.add(child);
        walk(child);
      }
    };
    walk(root);
    for (const [child, off] of [...held]) if (!live.has(child)) { off(); held.delete(child); }
    for (const child of live) if (!held.has(child)) held.set(child, child.subscribe(() => this.tellCoalesced(root)));
    this.treeWatched.set(root, held);
  }

  // A child's stream lands its rows in bursts, and every push rebuilds every drawn screen
  // and serializes the whole snapshot for every client. So a watched child's move does
  // not push by itself: it marks the session and one push leaves at the END of the
  // event-loop turn (`setImmediate`), carrying the rows as they are then — at most one
  // push per turn however many rows landed in it. A verb's own tell (and the events) are
  // immediate as ever: only the child stream coalesces.
  private tellSoonRoots = new Set<Conversation>();
  private tellQueued = false;
  private tellCoalesced(root: Conversation): void {
    this.tellSoonRoots.add(root);
    if (this.tellQueued) return;
    this.tellQueued = true;
    setImmediate(() => {
      this.tellQueued = false;
      const moved = [...this.tellSoonRoots];
      this.tellSoonRoots.clear();
      for (const c of moved) this.tell(c);
    });
  }

  private unwatch(c: Conversation): void {
    this.watched.get(c)?.();
    this.watched.delete(c);
    for (const off of this.treeWatched.get(c)?.values() ?? []) off();
    this.treeWatched.delete(c);
    // A conversation that left the brain's list: its screens become the newest of the
    // overflow names, whatever order they were uploaded in — the session the person has
    // only now put away is the one a reopen is most likely to read — and the cap then
    // drops the oldest names, not this one.
    const names = [this.ids.get(c), c.sessionId, c.key].filter((id): id is string => !!id);
    this.ids.delete(c);
    for (const name of names) {
      const held = this.screens.get(name);
      if (!held) continue;
      this.screens.delete(name);
      this.screens.set(name, held);
    }
    this.pruneScreens();
    // A coalesced child push this conversation armed goes with its watch: the flush that
    // carries it never re-reads or notifies for a conversation nothing watches.
    this.tellSoonRoots.delete(c);
    // The uploaded screen stays — the client's view state, not the conversation's — while
    // it is one of the SCREENS_OVERFLOW names no live conversation holds; a resume under
    // the same id reads it at its first request, and a later upload replaces it (or it is
    // read under another name; `screenItems`).
    this.lastOffered.delete(c);
  }

  // A conversation's ask moved: say the one it holds now, once. The offered ask can be
  // its own y/n or question, or one a child parked below it (`path`).
  private offerChanged(c: Conversation): void {
    const ask = this.askOf(c);
    const prev = this.lastOffered.get(c) ?? null;
    this.lastOffered.set(c, ask);
    if (ask && !sameAsk(prev, ask)) this.fire({ type: 'ask', id: this.idOf(c), kind: ask.kind, body: ask.body, ...(ask.identity ? { identity: ask.identity } : {}), ...(ask.replyBy ? { replyBy: ask.replyBy } : {}), ...(ask.above ? { above: ask.above } : {}) });
  }

  // What waits for the person in a conversation: its own y/n first, then its own
  // question, then the oldest y/n or question a child parked below it. The y/n's own
  // data and the question's wizard ride along (`request`, `state`), with the node whose
  // wait it is — what a scoped answer settles.
  private askOf(c: Conversation): AskData | null {
    if (c.confirmDrawn) return { kind: 'confirm', body: confirmBody(c.confirmDrawn), path: [], owner: c.key, request: c.confirmDrawn, ...this.askIdentityOf(c, c.confirmDrawn.identity, true), ...aboveOf(c.getSnapshot().messages) };
    if (c.questionDrawn) return { kind: 'question', body: questionBody(c.questionDrawn), path: [], owner: c.key, state: c.questionDrawn, ...this.askIdentityOf(c, c.questionDrawn.identity, true), ...aboveOf(c.getSnapshot().messages) };
    const offered = c.offered();
    if (!offered) return null;
    if (offered.kind === 'confirm') {
      return { kind: 'confirm', body: confirmBody(offered.request), path: offered.path, owner: offered.owner.key, request: offered.request, ...this.askIdentityOf(c, offered.request.identity, false), ...aboveOf(offered.owner.getSnapshot().messages) };
    }
    const identity = offered.request.identity ?? offered.request.state.identity;
    return { kind: 'user', body: offered.request.text, path: offered.path, owner: offered.owner.key, state: offered.request.state, ...this.askIdentityOf(c, identity, false), ...aboveOf(offered.owner.getSnapshot().messages) };
  }

  // The identity a frame carries and, for the run's own ask, the instant its window
  // closes. A child's ask is offered up, never armed by the run's driver, so it carries
  // no deadline — the absence is the honest answer.
  private askIdentityOf(c: Conversation, identity: AskIdentity | undefined, own: boolean): { identity?: AskIdentity; replyBy?: string } {
    if (!identity) return {};
    const replyBy = own ? this.pipelines.askDeadline(c.sessionId, identity.at) : undefined;
    return { identity, ...(replyBy ? { replyBy } : {}) };
  }

  // The drawn state beyond the list: the `ConversationSnapshot` fields the chat renders,
  // the transcript aside (rows ride their own channel), same fields, same names — and what
  // the frame reads of the session itself, so a client with no live object draws them.
  private snapOf(c: Conversation): SnapData {
    const s = c.getSnapshot();
    return {
      version: s.version,
      busy: s.busy,
      activity: s.activity,
      pendingConfirm: s.pendingConfirm,
      pendingQuestion: s.pendingQuestion,
      queued: s.queued.map((q) => this.queuedOf(c, q)),
      // The queue's ⇥ hold, one flag over the person's own lines, true or false as the
      // queue stands — a client from before the flag (and one from before the queue
      // rule) reads absent as "not held".
      held: c.held,
      // The waiting inbox items the strip draws, beside `queued`. A copy: the snapshot's
      // list is readonly and the SnapData field is not.
      inboxDrawn: [...s.inboxDrawn],
      autoMode: s.autoMode,
      autoHeld: s.autoHeld,
      continueOffer: s.continueOffer,
      emptyAnswer: s.emptyAnswer,
      ...(s.scope ? { scope: s.scope } : {}),
      // The engine state a screen draws, pushed with the read side: a render reads it
      // without a round trip, and a plan edit tells the clients through the conversation.
      plan: c.plan.snapshot(),
      promises: c.plan.openPromises(),
      prompts: [...c.prompts],
      shellCwd: c.shell.cwd(),
      recentCwd: c.shell.recents(),
      // The directory the shell captured at creation — the app's own start — beside the
      // one it ended up in: the start-up note is about the captured one.
      shellStart: c.shell.start(),
      ...(() => { const home = c.sessionId ? c.homes.get(c.sessionId) : undefined; return home ? { journalHome: home } : {}; })(),
      project: c.currentProject(),
      // `canStop` is the stop semantic the keys and the hint row agree on: a run whose
      // abort has already fired holds no keys, however long it goes on.
      canStop: c.canStop(),
      // `model`/`effort` are the EFFECTIVE values a turn runs; `modelSet`/`effortSet` are
      // the person's own choice over the default (absent = the default, and a picker
      // marks the choice the session names).
      ...(c.effectiveModel() !== undefined ? { model: c.effectiveModel() } : {}),
      ...(c.providerOf() !== undefined ? { provider: c.providerOf() } : {}),
      ...(c.model !== undefined ? { modelSet: c.model } : {}),
      ...(() => { const level = effortLevel(c.deps.config().ai, c.effectiveModel(), c.effort); return level !== undefined ? { effort: level } : {}; })(),
      ...(c.effort !== undefined ? { effortSet: c.effort } : {}),
      // The command panels the conversation's own vocabulary fills — the same rows the
      // TUI's panels draw (`modelPanelRows`/`effortPanelRows`), the web's pickers with
      // them. The effort panel is ABSENT for a model that declares no thinking shape:
      // the client answers the host's own sentence instead of drawing an empty list.
      modelPanel: modelPanelRows(c.deps.config().ai, c.providerOf(), c.model),
      ...(() => { const rows = effortPanelRows(c.deps.config().ai, c.effectiveModel(), c.effort); return rows ? { effortPanel: rows } : {}; })(),
      summary: c.summary,
      usage: c.usage,
      segmentStartedAt: c.segmentStartedAt,
      images: [...c.images.keys()].slice(-IMAGE_TOKENS_MAX),
      // What each `[Image #N]` token stands for — its file's name and pixel size, the
      // same window as the numbers above (the size rides only when the ref has one).
      imageBriefs: [...c.images.values()].slice(-IMAGE_TOKENS_MAX).map((r) => ({ n: r.n, name: r.name, ...(r.width ? { width: r.width, height: r.height } : {}) })),
      btwPending: c.btwPending,
      btwDialog: c.btwDialog ? { ...c.btwDialog } : null,
      lastEnd: c.lastEnd ?? null,
      notice: c.lastNotice,
      children: this.childDraws(c),
    };
  }

  // The live children a conversation's screen draws, depth first, each with its own rows
  // and the ask that reaches the person from it or below it. Both bounds are the read
  // side's: a deep tree and a long child transcript stay finite on the wire.
  private childDraws(root: Conversation): ChildDraw[] {
    const out: ChildDraw[] = [];
    const walk = (c: Conversation, path: string[]): void => {
      for (const child of c.children) {
        if (child.closed || out.length >= WATCH_CHILDREN_MAX) continue;
        const at = [...path, child.label];
        out.push({
          node: child.key,
          label: child.label,
          path: at,
          rows: childRows(child),
          ask: this.askWithin(root, child),
          ...(child.lastEnd ? { end: child.lastEnd } : {}),
          ...(child.closeReason ? { closeReason: child.closeReason } : {}),
        });
        walk(child, at);
      }
    };
    walk(root, []);
    return out;
  }

  // The ask a watched child draws: the oldest y/n or person-routed question parked in it
  // or below it, as `offeredWithin` reads it. The same object the whole-tree offer names,
  // scoped to the node — the watch asks one child, never the session's own wait.
  private askWithin(root: Conversation, node: Conversation): AskData | null {
    const offered = root.offeredWithin(node);
    if (!offered) return null;
    if (offered.kind === 'confirm') {
      return { kind: 'confirm', body: confirmBody(offered.request), path: offered.path, owner: offered.owner.key, request: offered.request, ...(offered.request.identity ? { identity: offered.request.identity } : {}), ...aboveOf(offered.owner.getSnapshot().messages) };
    }
    const identity = offered.request.identity ?? offered.request.state.identity;
    return { kind: 'user', body: offered.request.text, path: offered.path, owner: offered.owner.key, state: offered.request.state, ...(identity ? { identity } : {}), ...aboveOf(offered.owner.getSnapshot().messages) };
  }

  // One queued line as the wire carries it: its text, who wrote it (the wire's
  // author field — absent for the person's own line) and whether it names an
  // image the conversation holds (the line then waits for the turn's end, and so does
  // every line behind it — `queueWait`'s rule). ⇥'s hold is the QUEUE's flag
  // (`Conversation.held`), carried on the snapshot beside `queued`, never per line.
  private queuedOf(c: Conversation, q: { text: string; by?: 'model' | 'person' | { sibling: string } }): QueuedData {
    return {
      text: q.text,
      ...(q.by && q.by !== 'person' ? { by: q.by } : {}),
      ...(imagesInText(q.text, c.images).length ? { image: true } : {}),
    };
  }

  private conversationChanged(c: Conversation): void {
    const snap = c.getSnapshot();
    if (this.eventListeners.size && snap.messages !== this.lastRows.get(c)) {
      this.lastRows.set(c, snap.messages);
      this.fire({ type: 'rows', id: this.idOf(c), rows: [...snap.messages] as RowData[] });
    }
    this.tell(c);
  }

  // A declared outcome as the wire and the person hear it: ONE event per declaration,
  // carrying the same line the alert speaks. The declaration's summary and the agent
  // file's name are model/file words, so the whole line passes `redactSecrets` here; the
  // payload's summary does too. The run's late stamps LEAD the line and ride the payload,
  // both from the declaration's own fields (set from the ledger flags at launch or
  // recovery) — never inferred from the summary. `kind` is absent on a landing (an old
  // client reads this event as the landing it always was) and only a notification names
  // itself.
  private announceOutcome(c: Conversation, o: Outcome): void {
    const summary = o.summary ? redactSecrets(o.summary) : '';
    const key = redactSecrets(`${outcomeStamps(o)}${summary || o.status}${c.agentName ? ` — @${c.agentName}` : ''}`).slice(0, 120);
    this.tell(c);
    this.fire({
      type: 'inbox',
      id: this.idOf(c),
      count: 1,
      key,
      kind: 'outcome',
      outcome: { status: o.status, ...(summary ? { summary } : {}), ...(o.caughtUp ? { caughtUp: true } : {}), ...(o.recovered ? { recovered: true } : {}) },
    });
  }

  // Something changed: the list is rebuilt by its next reader, and the screens the change
  // moved are dropped — the conversation named one, or an id whose conversation moved
  // under it — while every screen it does not touch keeps the object its view holds (a
  // store told the same object is nobody's re-render). Every subscriber is told to ask
  // again.
  private tell(moved?: Conversation): void {
    this.snap = null;
    if (moved) {
      for (const [id, entry] of [...this.draws]) if (entry.conv === moved) this.draws.delete(id);
    } else {
      this.dropRepointed();
    }
    for (const fn of [...this.listeners]) {
      try { fn(); } catch { /* a listener is never fatal */ }
    }
  }

  // The readers hear it without the snapshot and the kept screens being rebuilt.
  private tellReaders(): void {
    for (const fn of [...this.listeners]) {
      try { fn(); } catch { /* a listener is never fatal */ }
    }
  }

  private fire(ev: BrainEvent): void {
    for (const fn of [...this.eventListeners]) {
      try { fn(ev); } catch { /* an event listener is never fatal */ }
    }
  }

  // One conversation as the read side lists it. The status comes from the registry's one
  // clause table (`liveStatus`), computed from the conversation itself because a
  // conversation that has no session id yet is not in the registry's map.
  private info(c: Conversation): ConversationInfo {
    return {
      id: this.idOf(c),
      ...(c.sessionId ? { sessionId: c.sessionId } : {}),
      title: c.title,
      status: this.statusOf(c),
      tree: c.tree(),
      queue: c.queue.map((q) => this.queuedOf(c, q)),
      ask: this.askOf(c),
      snap: this.snapOf(c),
    };
  }

  private statusOf(c: Conversation): ConversationStatus {
    // The registry's own clause table, so a conversation the registry has not named yet
    // (no session id) reads exactly as it would once it has one.
    return liveStatus(c.status, c.subtreeWaiting, c.hasWorkingChildren);
  }

  // One conversation's screen — the transcript, the snapshot's fields and the list's read
  // side of it — built now and kept until that conversation moves again. `messages` is
  // the conversation's own list, never a copy: it stays the SAME array until the list is
  // replaced, as the rows' memo keys need.
  private buildDraw(id: string): ConvDraw {
    const c = this.find(id);
    const draw: ConvDraw = c
      // The name and the session id are composed here from the same source the list's
      // entry names (`ConversationInfo`) — one source per name, never twice on the wire.
      ? { id, ...(c.sessionId ? { sessionId: c.sessionId } : {}), title: c.title, ...this.snapOf(c), messages: c.getSnapshot().messages, ask: this.askOf(c), tree: c.tree(), status: this.statusOf(c) }
      : emptyDraw(id);
    this.draws.set(id, { conv: c ?? null, draw });
    return draw;
  }
}
