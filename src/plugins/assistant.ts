// Plugin «assistant»: a chat with the LLM about the current task. A self-sufficient
// modal: owns the messages, input, streaming and scroll. THE HOST does the network
// (host.services.chatLLM) — the plugin never touches it; the endpoint is read from
// host.config.ai through `llmOpts` (provider, baseUrl, model, the token's variable).
//   - what the person's screens show and the refresh after a write are asked of the
//     plugins through two generic hooks (`services.chatContext` / `services.afterWrite`,
//     see AGENTS.md, plugin contract) — the chat names no plugin's data.
//   - the reply language is the host's fixed English anchor
//     (src/assistant/system-prompt.ts); no config key steers it.

import fs from 'node:fs';
import { useSyncExternalStore } from 'react';
import os from 'node:os';
import path from 'node:path';
import { addTrigger } from '../loader/registry.js';
import { leakCountsOn, leakTrack } from '../assistant/leak-counts.js';
import { autoBadge, autoCommand, autoSaid, nextAutoMode, type AutoMode } from '../assistant/auto.js';
import { NOTES_MODES, notesCommand, notesMode, notesSaid, type NotesMode } from '../assistant/step.js';
import { lineTab, lineViewWithList, listKey, newListState, type TabWalk } from '../config/commandline.js';
import { completePath, completeSlash, listDirectory, type ChatCommandDef } from '../config/fieldcomplete.js';
import type { CompleteResult } from '../config/commands.js';
import { redactDeep, redactSecrets } from '../assistant/secrets.js';
import { copyTarget, copyToClipboard } from '../assistant/copy.js';
import { cdChatTarget, realOf, shellAutoRun, shellLimits, shellRoots, startNote, tildePath } from '../assistant/shell.js';
import { runTerminalInteractive, type InteractiveDeps } from '../assistant/interactive.js';
import { cutTitle, headNotesOf, sessionTitle, sessionWhen, whereNote } from '../assistant/session-text.js';
import { projectSessions } from '../assistant/session-choice.js';
import { journalPath, lockPath, subJournalPath } from '../assistant/session-paths.js';
import { exportDest, exportDoc, exportDone, exportNoCwd, exportNothing, exportRefusal, writeExport } from '../assistant/export-command.js';
import { readJournal, type JournalEvent } from '../assistant/journal.js';
import { liveRows as livePickerRows, pickerKey, pickerReload, pickerStart, scopeChoices, type PickerAction, type PickerState } from '../assistant/session-picker.js';
import type { ChangeView } from '../assistant/diff.js';
import { defaultBaseRef, diffScopeOf, gitTops, listBaseRefs, workingTreeDiff, type DiffMode, type DiffSection } from '../assistant/working-tree.js';
import { lastTurnChanges } from '../assistant/turn-diff.js';
import { VIEW_CAPS, fence, type ViewRenderers } from '../assistant/views.js';
import { jobConsoleData, renderConsole } from '../assistant/console-view.js';
import { backgroundCommand } from '../assistant/background-bang.js';
import { formatDuration } from '../assistant/duration.js';
import type { ShellJob } from '../assistant/shell-job.js';
import { editorReducer } from '@flowtty/core';
import { z } from 'zod';
import { appliesOnRestart, modelMaySave, modelMaySet } from '../config/schema.js';
import { endedWord, watchPath, watchState } from '../assistant/watch.js';
import { agentsPanelRows, hiddenResting, stopQuestion, stopQuestionYesNo } from '../assistant/agent-tree.js';
import { ARM_MS, armStep } from '../runtime/exit-keys.js';
import { anchorRow, askFieldWidth, blockRows, chatFieldWidth, chatRoom, chatRows, chatSplitWrap, chatWrapWidth, diffFileMove, diffFirstItem, diffHunkMove, diffLastItem, diffPanelItems, firstFoldRow, inputVisualRows, liveChatStatus, nextFoldLevel, pagerTitle, pendingChatRows, queueStripRows, renderBtwDialog, renderDiffFull, type ChatHeadScreen, type ConfirmAsk, type DiffBodyScroll, type DiffCursor, type DiffPanelView, type WatchView, renderChatStatus, renderChatStrip, rowAnchor, viewGroupFor, type RowOpts, type Viewport } from '../views/modals.js';
import { HELP_KEY } from '../views/hints.js';
import { CHAT_MODES, PLUGIN_MIN_ROWS, chatModeOf, inRect, type ChatMode, type PanelLayout, type Rect } from '../runtime/panel-layout.js';
import { KEEP_VIEWS, emptyDiffView, recalledFolds, rememberView, type DiffViewState, type ViewMemory } from '../assistant/view-memory.js';
import { allFolded, clickFold, openInFull, type FoldState } from '../assistant/folds.js';
import { groupOpen, toggleGroup } from '../assistant/view-groups.js';
import { bindingGlyph, canonicalBinding, firstGlyph, isKey, isMouseButton, isMouseKey, keyGlyph } from '../playback/keys.js';
import { hoverEnabled } from '../config/mouse.js';
import { askKey, type AskState } from '../assistant/ask.js';
import { memoryCommand, type Shown } from '../assistant/memory-command.js';
import { migrateMemoryJson, removeFact, writeIndex } from '../assistant/memory-store.js';
import { acceptFact, firstStart, firstStartPending } from '../assistant/memory-trust.js';
import { memoryFilePath } from '../runtime/services/memory.js';
import { ensureWorkspace, workspaceFor, workspaceNote, workspaceRoot } from '../assistant/workspace.js';
import { CONTEXT_WARN_AT, cacheLine, contextBadge, short, type ContextReading } from '../assistant/context-meter.js';
import { recallLine } from '../assistant/recall.js';
import { sameFocus, type ContextItem } from '../assistant/screen-context.js';
import { replyForOpen } from '../runtime/screens.js';
import { ChatTarget } from '../runtime/chat-target.js';
import { backgroundInFlight, workOwner } from '../runtime/background-work.js';
import {
  imageLimits, imagesNamed, insertToken, loadImageFile, pastedPaths, readClipboardImage, removeTokenAt,
  type ClipboardImage, type ImageBrief,
} from '../assistant/images.js';
import type { Make } from '../loader/plugin.js';
import { decodeBangLine, encodeBangLine, keptInHistory, type HistoryCommand } from '../assistant/prompt-history.js';
import type { Plugin } from '../loader/plugin.js';
import type { PluginApi } from '../runtime/plugin-api.js';
import { isPanelSpec, panelAnswer, panelCursor, panelDrop, panelKey as commandPanelKey, panelKeys, panelRows, panelStart, panelTakesKey, panelTop, type PanelKeyDef, type PanelRow, type PanelSpec, type PanelState } from '../assistant/command-panel.js';
import { quietWorkRow, workRows, workTabLabel, type WorkJob, type WorkRow, type WorkSub } from '../assistant/work-panel.js';
import type { Command as PluginCommand } from '../loader/plugin.js';
import { type ChildQuestion, type ChatMsg, type PendingConfirm, type SendOptions } from '../assistant/conversation-types.js';
import type { AnswerOutcome, AskData, BrainClient, CdTarget, ChildrenData, ConnectionState, ContextData, ConvDraw, JobOutput, JobRow, RowData, RunRow, SessionRow, SkillLoadOutcome, WriteOutcome } from '../server/protocol.js';
import type { PromiseItem, TodoItem } from '../assistant/plan.js';
import { queueWait } from '../assistant/queue-wait.js';
import { brainLostLine, interruptedRows } from '../assistant/brain-lost.js';
import { forkableBtwId } from '../assistant/btw.js';
import { keepSpoke } from '../assistant/conversation-session.js';
import { configLineOf, shellCommandOf } from '../assistant/confirm-policy.js';
import { ASK_ARM_MS, ASK_GRACE_MS, askClock, createAskGuard } from '../assistant/child-ask-guard.js';
import { resolveAgent, type FoundAgent, type PluginAgentSource } from '../assistant/agent-find.js';
import { BUILTIN_SCOPES, findScopes, resolveScopeName } from '../assistant/scope-find.js';
import { allowToolsOf, resolveAgentScope, resolveScope, scopeChainOf, type ResolvedScope } from '../assistant/scope-resolve.js';
import { parseAgentArgs } from '../assistant/agent-args.js';
import { absentGroupsNote, askBlockedBy, agentRef, agentToolGroups, leashOf, maxAutoOf } from '../assistant/agent-start.js';
import { fillPrompt } from '../assistant/agent-file.js';
import { baseModel, markedDefaultId, modelChoice, modelPanelRows, modelRows, parseModelRef, providerNameOf, providersOf, resolveModelRef, roleStart } from '../assistant/model-roles.js';
import { EFFORT_RESET, NO_THINKING_SHAPE, effortChoices, effortField, effortPanelRows, thinkingBody, thinkingOf } from '../assistant/thinking.js';
import { ignoredSkillsNote, preloadNames, preloadNote, preloadSkills, type Preload } from '../assistant/agent-skills.js';
import { agentChanged, agentTrusted, agentTrustRequest, recordAgentStart, recordRefusedNote, recordSkillLoad, skillChanged, skillTrusted, type AgentStanding } from '../assistant/agent-trust.js';
import { resolveSkill, type FoundSkill } from '../assistant/skill-find.js';
import type { DiskLoadedSkill, LoadedAgents, LoadedSkills, LoadedList } from '../assistant/loaded-list.js';
import { rereadSkill } from '../assistant/skill-file.js';
import { frameSkill } from '../assistant/skill-model.js';
import { parseSkillLine, SKILL_DEFAULT_TEXT, skillBusy, skillListing, skillMovedNote, skillNotTrustedNote, skillOpenQuestion, skillPluginTrustNote, skillSendFailed, skillTrustedNote, skillTrustRequest, skillTyped, type SkillState } from '../assistant/skill-command.js';
import { chatToolGroupOf } from '../loader/tools.js';
import type { ChildSpec } from '../assistant/conversation-types.js';
import type { HostServices } from '../runtime/services.js';
import { DAEMON_ONLY_COMPLETION, daemonOnlyCommandNamed, daemonOnlyCommandRoute } from '../runtime/daemon-commands.js';
import { commandClaims } from '../loader/command-claims.js';
import { HOST_CHAT_COMMANDS } from '../config/commands.js';
import { agentCompletions, agentListing, baseSubagentLabel, closeTargetIndex, failedLabelRefusal, listedChildren, parseSubagentLine, stopTargetIndex, subagentLabel, subagentListing, tellTargetIndex, uniqueLabel } from '../assistant/subagent-command.js';
// The chat's own commands: one list for the dispatcher, completion, history and the names
// a plugin command may not take.
import { CHAT_COMMANDS, CHAT_COMMAND_DEFS } from '../assistant/chat-commands.js';
import { scopeClearNote, scopeCompletions, scopeListing, scopeSetNote } from '../assistant/scope-command.js';
import { parsePipelineLine, parseScheduleWords, parseTriggersLine, pipelineCommand, scheduleCommand, triggersCommand } from '../assistant/pipeline-command.js';
// The pipeline desk: the pure state machine (`pipeline-desk.ts`) and its drawn view
// (`views/pipeline-desk.ts`), drawn in the chat's own frame as the session picker is.
import { deskStep, openDesk, type DeskData, type DeskIntent, type DeskRow, type DeskState, type DeskTab } from '../assistant/pipeline-desk.js';
import { deskKey, renderPipelineDesk, type PipelineDeskDetail } from '../views/pipeline-desk.js';
import { hostStateDir } from '../config/load.js';

// `/log [N]`: the person shares the tail of the host log with the model, as their
// own message. The model has no log tool — what it sees of the log is what the
// person chose to show, when they chose to show it.
export const LOG_SHARE_DEFAULT = 20;
export const LOG_SHARE_MAX = 200;
export function logShareMessage(lines: readonly string[], arg = ''): string | null {
  const asked = Number.parseInt(arg, 10);
  const n = Math.min(Number.isFinite(asked) && asked > 0 ? asked : LOG_SHARE_DEFAULT, LOG_SHARE_MAX);
  const tail = lines.slice(-n);
  if (!tail.length) return null;
  return `Host log, last ${tail.length} line${tail.length === 1 ? '' : 's'}:\n\`\`\`\n${tail.join('\n')}\n\`\`\``;
}

// The mark the frame's title carries for the model: the id the conversation runs, with
// the thinking level beside it (`model · level`) while one is named — the word
// `thinkingOf` resolves (`on`/`off` where the shape is a toggle, a level's own word
// where it is an effort). A model that declares no shape, or names no level, marks the
// model alone.
function modelMark(ai: unknown, model: string | undefined, effort: string | undefined): string | undefined {
  const t = thinkingOf(ai, model, effort);
  const word = !t ? undefined : t.shape === 'toggle' ? (t.on ? 'on' : 'off') : t.level;
  return model ? (word ? `${model} · ${word}` : model) : model;
}

// The request field a thinking level sends lives with the thinking vocabulary
// (`thinking.ts`'s `effortField`) — the daemon's wire draw shares it.

// The bare `/model` panel's rows live with the model vocabulary they draw
// (`model-roles.ts`'s `modelPanelRows`) — the daemon's wire draw shares the builder.

// What ⏎ on the empty field sends after a turn stopped at a turn limit
// (`ai.maxRounds`, `ai.maxTurnTokens`).
export const CONTINUE_WORD = 'continue';
export { STOPPED_TURN, failedTurn, loopTurn, roundCapTurn } from '../assistant/system-prompt.js';
export { allServices } from '../assistant/conversation-turn.js';
export { configLineOf, shellCommandOf } from '../assistant/confirm-policy.js';

// What the loaded-list projection keeps for a conversation the brain does not list:
// nothing. The map is a projection of the conversations the brain runs now — one entry
// each, behind the synchronous menus — and a conversation that left it (closed, parked,
// cleared) takes its entry with it.
export const LOADED_CACHE_OVERFLOW = 0;

// Drops every entry of the projection whose conversation is not in `live` — the names
// the brain lists now, a conversation's own id and its session's alike — keeping at most
// `keepLeft` of the newest others (LOADED_CACHE_OVERFLOW: none).
export function pruneLoaded<T>(cache: Map<string, T>, live: Iterable<string>, keepLeft = LOADED_CACHE_OVERFLOW): void {
  const keep = new Set(live);
  let excess = [...cache.keys()].filter((id) => !keep.has(id)).length - Math.max(0, keepLeft);
  for (const id of [...cache.keys()]) {
    if (keep.has(id) || excess <= 0) continue;
    cache.delete(id);
    excess--;
  }
}

// What waits for the person, as the screen draws it: the same two kinds the conversation
// carried, with the asking node named by its id and label (the live objects stay behind
// the door).
type AskOwner = { key: string; label: string };
type AskOffered =
  | { kind: 'confirm'; request: PendingConfirm; owner: AskOwner; path: string[] }
  | { kind: 'ask'; request: ChildQuestion; owner: AskOwner; path: string[] };

// One offer object per ask, however many draws carry it: the ask guard and the
// typed-into identity compare requests by reference, and the live conversation keeps one
// `ChildQuestion` while its wizard steps. A step updates that request's state in place,
// as the conversation's own `stepParentAsk` does. The map is bounded by the newest
// (`KEEP_VIEWS`' own ceiling): an ask settled or gone is nobody's to compare again.
const offersByData = new WeakMap<AskData, AskOffered>();
const offersByAsk = new Map<string, AskOffered>();
const OFFERS_KEPT = 100;
const askFrom = (a: AskData): AskOffered => {
  const heldData = offersByData.get(a);
  if (heldData) return heldData;
  const owner = { key: a.owner, label: a.path.at(-1) ?? '' };
  if (a.kind === 'confirm' && a.request) {
    const made: AskOffered = { kind: 'confirm', request: a.request, owner, path: a.path };
    offersByData.set(a, made);
    return made;
  }
  const identity = a.identity ?? a.state?.identity ?? { askId: a.owner, at: '' };
  const heldAsk = offersByAsk.get(identity.askId);
  if (heldAsk && heldAsk.kind === 'ask') {
    if (a.state && heldAsk.request.state !== a.state) heldAsk.request.state = a.state;
    heldAsk.request.text = a.body;
    offersByData.set(a, heldAsk);
    return heldAsk;
  }
  const made: AskOffered = {
    kind: 'ask',
    request: { id: identity.askId, text: a.body, at: 0, identity, state: a.state ?? { questions: [], index: 0, drafts: [], answers: [], done: false, cancelled: true, identity } },
    owner,
    path: a.path,
  };
  offersByAsk.set(identity.askId, made);
  while (offersByAsk.size > OFFERS_KEPT) offersByAsk.delete(offersByAsk.keys().next().value!);
  offersByData.set(a, made);
  return made;
};

// What the person is told when a `/btw` fork cannot branch where it was asked: its
// question's context is gone (the brain answers reason 'gone': a front
// trim moved the point it was asked at) — `/fork` branches from here instead — or the
// exchange has no answer yet to branch with (reason 'unfinished': still coming, a
// failed ask, or no text). The caller pushes the note its refusal names.
export const BTW_GONE_NOTE = 'the context this question was asked in is gone — /fork branches from here instead';
export const BTW_UNFINISHED_NOTE = 'only a finished aside can be forked — this one has no answer';

// The empty reading a menu draws for a conversation the daemon has not answered for yet:
// no rows, and no claim about what is not read — the note of a real answer says that.
const NO_SKILLS: LoadedSkills = { skills: [], shadowed: [], failed: [], errors: [], projectRead: true, projectDir: null, personDir: '' };
const NO_AGENTS: LoadedAgents = { agents: [], shadowed: [], failed: [], errors: [], projectRead: true, projectDir: null, personDir: '' };

// The app-glue dispatched to by the :ask command.
interface AssistantCtx {
  openChat?(text?: string): void;
}

// config.plugins.assistant, as the chat reads it.
const assistantConfig = (host: { config?: unknown }) =>
  ((host as { config?: { plugins?: Record<string, Record<string, unknown> | undefined> } }).config?.plugins?.assistant ?? {}) as Record<string, unknown>;

type BuildAssistantParams = {
  renders: Record<string, unknown>;
  config: Record<string, unknown>;
  make: Make;
};

// The pager of a background shell: the one block of the synthetic list its output stands in.
const JOB_PAGER_ID = '0:view:0';
// A draw of the chat slower than this says in the log what its work cost
// (`[perf] chat draw: …`), so a lagging chat is measured and not guessed at.
const DRAW_SLOW_MS = 50;
// Every `/diff` viewer action the plugin's `keys` table binds. The dispatcher matches
// them on their bindings alone (`isKey` — `config.keys.<action>` moves any) and the
// caps the hint draws come from these same names (`host.keyCap`).
const DIFF_ACTIONS = [
  'diffNextHunk', 'diffPrevHunk', 'diffNextFile', 'diffPrevFile', 'diffFirst', 'diffLast',
  'diffScrollDown', 'diffScrollUp', 'diffHalfPageDown', 'diffHalfPageUp', 'diffPageDown', 'diffPageUp',
  'diffMarkReviewed', 'diffSinglePatch', 'diffSource', 'diffFullscreen', 'diffHelp', 'diffClose',
] as const;
// What a `/diff` key does, in the plain words its `keycaps` answers say — the rows the
// help lists over the viewer ("these are from the screen beneath"). The viewer's own hint
// row speaks the short form of the same. `toEnd` joins behind the vocabulary: while
// the viewer holds the keyboard its `End` is `diffLast` (one key, the act that wins),
// and a hint names the act, never the key twice.
const DIFF_KEY_WORDS: Record<string, string> = {
  diffNextHunk: 'next change', diffPrevHunk: 'previous change',
  diffNextFile: 'next file', diffPrevFile: 'previous file',
  diffFirst: 'to the first change', diffLast: 'to the last change',
  diffScrollDown: 'scroll down', diffScrollUp: 'scroll up',
  diffHalfPageDown: 'half page down', diffHalfPageUp: 'half page up',
  diffPageDown: 'page down', diffPageUp: 'page up',
  diffMarkReviewed: 'mark reviewed', diffSinglePatch: 'one file / all files',
  diffSource: 'diff source', diffFullscreen: 'full screen',
  diffHelp: 'keys', diffClose: 'close the diff panel',
  toEnd: 'to the end of the conversation',
};
// What `d`'s dialog offers: the sources the walk reads — the three git modes and
// the turn's own write reports — each with the plain phrase its row says.
const DIFF_SOURCES: ReadonlyArray<{ mode: DiffMode | 'turn'; text: string; detail: string }> = [
  { mode: 'branch-local', text: 'branch + local', detail: 'commits and local changes' },
  { mode: 'committed', text: 'committed only', detail: 'commits since the base' },
  { mode: 'worktree', text: 'working tree only', detail: 'uncommitted changes' },
  { mode: 'turn', text: 'last turn', detail: 'what write tools reported' },
];
// That list: one `!command`-like message with a console view of what the job has printed
// (its tail, as a view keeps it), live while it runs. The data is the brain's answer to
// `jobOutput`, never a live job's object. The view is keyed by the JOB ID (`id`, the name
// the request named), never the command — two jobs of one command are two blocks.
function jobMessages(id: string, job: JobOutput): ChatMsg[] {
  const data = job.data;
  const rows = data.text.split('\n').length + VIEW_CAPS.commandRows + 4;
  return [{ role: 'shell', content: '', command: data.command, views: [{ kind: 'console', data, phase: data.exitCode === undefined ? 'live' : 'done', startedAt: job.startedAt, callId: `job#${id}`, turn: 0, rows }] } as unknown as ChatMsg];
}

// The child the chat is watching (ask-children-spec.md (watching a child)): `path` the labels from the
// session's child down to it; `ended` how it ended (null while it runs) and `finalRows` its
// drawn rows at that moment; `ask` whether the stop question is up, `stopped` whether the
// person answered it with a yes — the ended word's fallback when the node leaves the tree
// with no end record of its own.
interface Watching { node: string; label: string; path: string[]; ended: string | null; finalRows: readonly RowData[] | null; ask: boolean; stopped: boolean }

export function buildAssistantPlugin({ renders, config, make }: BuildAssistantParams): Plugin {
  return make('assistant', {
    name: 'assistant',
    commands: [
      {
        name: 'ask', aliases: ['chat'],
        run: (ctx, arg) => (ctx as AssistantCtx).openChat?.(arg),
        usage: 'ask [text]', minArgs: 0, maxArgs: -1,
        description: 'Open the chat; with text, send it',
      },
    ],
    // `details` opens what the chat folds — the runs of steps, the reasoning, a turn's
    // tool calls, a command's capped output — and closes it again. It is an ACTION, not a key
    // written into the handler, so `config.keys.details` moves it and every hint
    // draws the cap of whatever it is bound to. `^r` stays beside `^o`: it is in
    // every hint people have read so far, and a key that quietly stopped working
    // would be the worst way to learn about the new one.
    // `chatFocus` (Ctrl+]) moves the keyboard between the chat and the plugin, and
    // `chatCollapse` (Ctrl+\) folds a docked chat away and brings it back. Both are
    // taken by the App before any handler (src/runtime/app.tsx), so no plugin can keep
    // them from the person.
    // `sessions` (Ctrl+S) opens the session picker from anywhere — a chord, since the
    // chat's field would type a letter; the terminal's raw mode leaves Ctrl+S to the app,
    // not to flow control.
    // `work` (J) opens the work picker — every live subagent and background shell of the
    // session in one list to jump between. A capital, as `chat`'s F and `log`'s L: it
    // acts where the chat does not have the keyboard (a letter would type into the
    // field), and `/work` opens the same panel from inside the chat.
    // `pipelineDesk` (P) opens the pipeline desk on its Pipelines tab — the same capital
    // rule as `work`, and `/pipeline list`, `/schedule list` and `/triggers list` open it
    // on their tab from inside the chat.
    // `toEnd` (End) brings the conversation back to its end from wherever it was
    // scrolled to — when End has nothing to do in the field (see the chat's handler).
    // `attachPanel` (Ctrl+T) opens the attachment panel under the field — one row per
    // image the draft names, each with its `[Image #N]` — and folds the rows back into
    // one summary line. The chord is claimed only while the panel has rows (the chat's
    // handler): with nothing named there it is the person's. A hint names it from its
    // binding (`host.keyCap`), and `config.keys.attachPanel` moves it as `details` does.
    // `headInfo` (Ctrl+G) folds the head strip: the rows on screen and the session's details.
    // A chord, not a letter: a plain letter is typed into the field first. It acts on an
    // empty field and no open modal, and its hint names the binding (`host.keyCap`).
    // The `diff*` actions are the `/diff` viewer's keyboard, over its own panel while
    // the field is empty (the chat's handler decides both — and its diff block runs
    // before `toEnd`, so `end` over a drawn panel goes to the walk's last row).
    // `btwFork` (Ctrl+F) branches the conversation at the question the newest finished
    // `/btw` aside asked — that tangent becomes a session of its own and what the main
    // line did after the question stays behind. It acts where the aside's quiet line
    // names it: on an empty field (the editor keeps the key while there is text) with a
    // finished exchange to branch at — and on the `/btw` dialog (`ui.btw dialog`),
    // which is what its fork hint names.
    // `btwCopy` (c) copies the answer of the `/btw` dialog to the clipboard. It is the
    // dialog's own action: with no dialog up it is nobody's key.
    // `escape` is no action of its own: it stops a running turn first and closes the
    // panel from an idle chat.
    keys: {
      chat: 'F', sessions: 'ctrl+s', work: 'J', pipelineDesk: 'P', details: ['ctrl+o', 'ctrl+r'], headInfo: 'ctrl+g', toEnd: 'end', attachPanel: 'ctrl+t', chatFocus: 'ctrl+]', chatCollapse: 'ctrl+\\',
      btwFork: 'ctrl+f', btwCopy: 'c',
      diffNextHunk: ']', diffPrevHunk: '[', diffNextFile: 'down', diffPrevFile: 'up',
      diffScrollDown: 'j', diffScrollUp: 'k', diffPageDown: 'pagedown', diffPageUp: 'pageup',
      diffHalfPageDown: 'ctrl+d', diffHalfPageUp: 'ctrl+u', diffFirst: 'home', diffLast: 'end',
      diffMarkReviewed: 'm', diffSinglePatch: 's', diffSource: 'd', diffFullscreen: 'f', diffHelp: '?', diffClose: 'q',
    },
    // config.plugins.assistant: `mode` — where the chat is (src/runtime/panel-layout.ts):
    // `panel` divides the terminal with the plugin's screen (the default), `full` gives
    // the chat the whole terminal while nothing sits on the plugin's side; `/mode`
    // switches it for the session, and an old `fullscreen: true` reads as `full`.
    // `panel.side` (`right`, or `bottom`; a right panel goes to the
    // bottom by itself on a terminal under 120 columns) and `panel.size` (percent of the
    // width on the right, of the height at the bottom). `notes` — how the
    // text the model writes between tool calls is drawn (`/notes` switches it for the
    // conversation); `runOutputLines` — how many lines of a command's output
    // a click on its block shows (a display cap of its own, quite apart from
    // `shell.maxChars`, which is how much the MODEL is given); `^o` opens it in full.
    // The model may change where the chat opens and which side the panel docks on — a
    // layout the person undoes with one command. `mode` is read when the chat mounts
    // (`/mode` moves it for the run); `panel.side` on every draw.
    configSchema: z.object({
      // A config file that still says `window` is read as `panel`.
      mode: z.enum(['panel', 'full'])
        .register(modelMaySet, { reason: 'where the chat opens — a layout, undone with one command' })
        .register(modelMaySave, { reason: 'where the chat opens — a layout, undone with one command' })
        .register(appliesOnRestart, {})
        .optional(),
      panel: z.object({
        side: z.enum(['right', 'bottom'])
          .register(modelMaySet, { reason: 'which side the chat\'s panel docks on — a layout, undone with one command' })
          .register(modelMaySave, { reason: 'which side the chat\'s panel docks on — a layout, undone with one command' })
          .optional(),
        size: z.number().int().min(10).max(90).optional(),
      }).optional(),
      // Read as `mode: full` (true) — a legacy key; there is no `/fullscreen` command.
      fullscreen: z.boolean().optional(),
      // `fold` and `hidden` were dropped; a config file that still says one is read as
      // `step` (`notesMode`) — the plugin's config is checked only when it is written.
      notes: z.enum(['step', 'open']).optional(),
      runOutputLines: z.number().int().positive().optional(),
      // `^N` in the sessions picker: `true` opens the scope chooser (the new session may
      // be started under a scope), `false` (the default) starts the session at once.
      // `/new @@<scope>` is the other door and needs no flag.
      pickerScope: z.boolean().optional(),
    }).optional(),
    // The footer's word for the chat while it is closed: the key that opens it and,
    // when background results landed meanwhile, how many are waiting. Open, the
    // chat says its own keys inside its frame.
    usesCache: false,
    keycaps: (api) => {
      const p = (api as PluginApi).host as { keyCap?: (action: string) => string; store?: { chat?: { open?: boolean; unread?: number; layout?: ChatMode; focus?: string; footerStatus?: boolean; diffKeys?: boolean } } };
      const chat = p.store?.chat;
      // While the `/diff` viewer takes the keyboard (its gate, published with the chat's
      // store), its keys and the one the conversation jumps with are what acts on the
      // screen beneath — each drawn from its binding NOW (`host.keyCap`), one row per
      // act, the act that wins the key first (the viewer's `End` is `diffLast`: one cap,
      // one instruction). The help lists them over the viewer; the footer names them.
      if (chat?.diffKeys) {
        const hints: string[] = [];
        const spoken = new Set<string>();
        for (const action of [...DIFF_ACTIONS, 'toEnd']) {
          const cap = p.keyCap?.(action) ?? '';
          const word = DIFF_KEY_WORDS[action];
          if (!cap || !word || spoken.has(cap)) continue;
          spoken.add(cap);
          hints.push(`${cap} ${word}`);
        }
        return hints;
      }
      // The collapsed chat's status is on the footer row and already says `^] chat`:
      // only what it does not say — the unread count — is left to add.
      if (!chat?.open && chat?.footerStatus) return chat.unread ? [`◆ ${chat.unread} new`] : [];
      // Docked and open with the plugin at the keys: the footer says how to get back.
      if (chat?.open && chat.layout === 'panel' && chat.focus === 'plugin') {
        const cap = p.keyCap?.('chatFocus') ?? '';
        return [...(cap ? [`${cap} chat`] : []), ...(p.keyCap?.('work') ? [`${p.keyCap('work')} work`] : [])];
      }
      if (chat?.open) return [];
      // The cap of whatever `chat` is bound to now — not a letter written here.
      const cap = p.keyCap?.('chat') ?? '';
      if (!cap) return [];
      return [`${cap} chat${chat?.unread ? ` · ◆ ${chat.unread} new` : ''}`, ...(p.keyCap?.('work') ? [`${p.keyCap('work')} work`] : [])];
    },
    views: { chat: renders.chat },
    // Where the chat is, before anything renders: the App lays the screen out by it on
    // its very first frame, before the chat has published anything of its own.
    setup: (api) => {
      const { host } = api as PluginApi;
      const store = host.store as Record<string, any>;
      store.chat = { ...(store.chat ?? {}), mode: chatModeOf(assistantConfig(host)), open: false, focus: 'plugin' };
    },
    components: {
      chat: (api) => {
        const { ui, host } = api as PluginApi;
        return function ChatModal() {
          // The room the chat has: its panel when docked, the terminal otherwise (the App
          // gives each side of the screen its own area).
          const { width, height } = host.useTerminalSize();
          // Open: shown — with the whole terminal, or as a panel expanded. A docked
          // chat that is not open is COLLAPSED: out of the way on the right (its turn's
          // status on the plugin's bottom row), one row at the bottom.
          const [open, setOpen] = ui.useState(false);
          // Where the chat is (src/runtime/panel-layout.ts): config.plugins.assistant.mode
          // to start with, `/mode` for the session.
          const [mode, setModeState] = ui.useState<ChatMode>(chatModeOf(assistantConfig(host)));
          const modeRef = ui.useRef(mode); modeRef.current = mode;
          // Which side has the keyboard: the pointer's last press decides it (`pointer`
          // below), and Ctrl+] answers it wherever the two sides are.
          const [focus, setFocusState] = ui.useState<'chat' | 'plugin'>('plugin');          const focusRef = ui.useRef(focus); focusRef.current = focus;
          // Where the App docked the chat, this frame (null unless it is a panel).
          const dock = (host.services as { chatDock?: PanelLayout | null }).chatDock ?? null;
          // Where the chat's frame is at the last draw, in the terminal's coordinates:
          // a press tells which pane it landed in (`pointer`, below) and the keyboard
          // follows it. Filled by every draw of the chat.
          const chatRectRef = ui.useRef<Rect | null>(null);
          // How the chat is DRAWN: beside the plugin's side whenever the App hands over a
          // dock (src/runtime/panel-layout.ts) — the mode's request, or a plugin screen up
          // that the chat never covers — and the whole terminal otherwise. Every check of
          // how the chat behaves reads this; `mode` stays what was asked for.
          const layout: ChatMode = dock ? 'panel' : 'full';
          const layoutRef = ui.useRef(layout); layoutRef.current = layout;
          // Which side has the keyboard while the chat is docked and open. With the whole
          // terminal the chat always has it.
          const focused = open && (layout !== 'panel' || focus === 'chat');
          const focusedRef = ui.useRef(focused); focusedRef.current = focused;
          // The wheel over the conversation while the plugin has the keys (the list does
          // not hear its own keys then) — ChatMessages fills it. `count` is the run
          // length a flick over one read carries (TtyBackend collapses it into one key).
          const wheelRef = ui.useRef<((up: boolean, count?: number) => void) | null>(null);
          // What brings the conversation's list to its end (`toEnd`), filled by the view.
          const toEndRef = ui.useRef<(() => void) | null>(null);
          // `openRef` is what the detached background flush reads (a timer's closure
          // would see a stale `open`); `unread` counts results that landed while the
          // chat was closed — the footer shows it, opening the chat clears it.
          const openRef = ui.useRef(open); openRef.current = open;
          const [unread, setUnread] = ui.useState(0);
          const unreadRef = ui.useRef(unread); unreadRef.current = unread;
          // The host draws its footer BEFORE this component re-renders, so what the
          // footer reads (`host.store.chat.open` / `.unread`) is patched synchronously at
          // the moment it changes — otherwise the footer runs one render behind and
          // "F chat" vanishes on close.
          const publish = (patch: { open?: boolean; unread?: number; mode?: ChatMode; focus?: 'chat' | 'plugin' }) => {
            const store = host.store as Record<string, any>;
            store.chat = { ...(store.chat ?? {}), ...patch };
          };
          // The client the chat drives its conversations through (`src/server/protocol.ts`).
          // The App makes it (`renderApp`, `host.services.brainClient`); a chat runs in the
          // App's shell, so a mount without it is a host bug, said here rather than as a
          // null dereference. The chat never holds the brain's live objects: what it draws
          // is the pushed read side and what it does is a verb.
          const clientRef = ui.useRef<BrainClient | null>(null);
          if (!clientRef.current) {
            const brainClient = host.services.brainClient as BrainClient | undefined;
            if (!brainClient) throw new Error('the assistant needs the App’s brain client');
            clientRef.current = brainClient;
          }
          const client = clientRef.current!;
          // The conversation this chat draws, as a handle (`ChatTarget`): its id, the
          // snapshot's fields and the verbs. It is null until the brain names the first
          // session — the mount asks for one (`newSession` + `show`) and adopts it when the
          // answer lands. A switch bumps `switchSeq`, so an opening that answers after the
          // screen has moved on adopts nothing.
          const convRef = ui.useRef<ChatTarget | null>(null);
          const switchSeq = ui.useRef(0);
          const [, setScreenEpoch] = ui.useState(0);
          // The labels of the last `/subagent` listing and the conversation it described:
          // `/subagent stop <n>` reads a number against that listing, not the live list.
          const listedRef = ui.useRef<{ id: string; labels: string[] } | null>(null);
          // A y/n of a subagent is read from the tree, not from the snapshot: this counts the
          // changes the tree reports, so the chat draws again for each. The guard decides
          // when a key may answer such a y/n (ask-children-spec.md (subagent y/n)).
          const [, setAskTick] = ui.useState(0);
          const askGuard = ui.useRef(createAskGuard());
          const ownSeenRef = ui.useRef<unknown>(null);
          const ownArmedAt = ui.useRef<number | null>(null);
          // The conversation's own question that ended a watch, or came over a holder,
          // takes no key for the pause from its appearing (ask-children-spec.md (subagent y/n)).
          // The pause runs from the block's draw, which the grace may put a sentence's while
          // after the arrival: `questionOverHolder` records that it took a holder's keys over
          // at all, and `questionArmedAt` is stamped at the draw.
          const questionSeenRef = ui.useRef<unknown>(null);
          const questionArmedAt = ui.useRef<number | null>(null);
          const questionOverHolder = ui.useRef(false);
          // The typing grace: the last key the chat took, and a tick that re-arms the
          // one-shot claim when a key pushes it back (ask-children-spec.md (subagent y/n)).
          const lastKeyAt = ui.useRef(Number.NEGATIVE_INFINITY);
          const graceTimer = ui.useRef<ReturnType<typeof setTimeout> | null>(null);
          const [graceTick, setGraceTick] = ui.useState(0);
          const childBlockRef = ui.useRef(false);
          // The question of a subagent whose answer has begun: the pause guards the first key,
          // and the rest of the answer is typed without it.
          const childTypedRef = ui.useRef<object | null>(null);
          // The conversation this render's handlers act on. A key taken before the next
          // render reaches the new one through `adopt`; what outlives a render (a timer, an
          // effect, a service) reads `convRef` instead.
          const target = (): ChatTarget => {
            const held = convRef.current;
            if (!held) throw new Error('the chat has no conversation yet');
            return held;
          };
          // What the chat draws of its conversation comes from the client
          // (`src/server/protocol.ts`), never from a live conversation object: the same
          // screen served in process over the local brain and over a daemon's socket — one
          // code path. It is one object until something drawn in it moves (`draw`), so the
          // hook re-renders exactly then; the getter reads the conversation this chat draws
          // NOW, so a switch moves the view on the next movement. The pair is made once —
          // the hook needs one stable subscription — and closed over the client, which is
          // the App's for the chat's whole life.
          const drawHook = ui.useRef<{ subscribe: (fn: () => void) => () => void; get: () => ConvDraw } | null>(null);
          if (!drawHook.current) drawHook.current = {
            subscribe: (fn) => client.subscribe(fn),
            get: () => client.draw(convRef.current?.id ?? ''),
          };
          const snap = useSyncExternalStore(drawHook.current.subscribe, drawHook.current.get);
          // The mount: a fresh session of the brain's own, then the pointer the toasts and
          // the wake rules read. The chat draws nothing but the empty screen until it
          // answers; a switch that happened meanwhile owns the screen and this one is
          // dropped.
          ui.useEffect(() => {
            let live = true;
            const seq = ++switchSeq.current;
            void client.newSession().then(async (made) => {
              if (!live || switchSeq.current !== seq) return;
              const fresh = new ChatTarget(client, made.id);
              await fresh.show();
              if (!live || switchSeq.current !== seq) { fresh.dispose(); return; }
              convRef.current = fresh;
              setScreenEpoch((n) => n + 1);
              startNotes();
            }, (e) => {
              if (!live) return;
              setError(redactSecrets((e as Error).message));
              host.notify();
            });
            return () => { live = false; };
          }, []);
          // Component unmount is the chat's own leaving (exit, a host that drops the
          // screen): the session on screen is parked — written and its lock released —
          // and the handle disposed. A session with work still running refuses the park
          // and stays live on the brain for a later open.
          ui.useEffect(() => () => {
            const held = convRef.current;
            convRef.current = null;
            if (!held) return;
            void held.retire().catch(() => { /* still at work: the brain keeps it */ });
            held.dispose();
          }, []);
          // The id the screen draws now — '' until the brain names the first session. Every
          // verb goes through the handle; this is for a read that only needs the name.
          const convId = (): string => convRef.current?.id ?? '';
          // The image tokens the conversation holds, as the push names them (the most
          // recent ones): the field's edits and the frame's attachment row read this.
          const imageNumbers = (): readonly number[] => convRef.current?.images ?? [];
          // What each of those tokens stands for — its file's name and size, the same
          // window as the numbers above — so a panel names the attachment behind an
          // `[Image #N]` the model is about to receive.
          const imageBriefs = (): readonly ImageBrief[] => convRef.current?.imageBriefs ?? [];
          const imageIds = (): ReadonlySet<number> => new Set(imageNumbers());
          // The work picker's ONE shell list, read from the brain (`client.jobs`): the
          // panel and both stop routes read this cache, so they agree on the intended set
          // the tree draws — the kept jobs that run and the ends
          // nobody has opened (a probe never joins it; a read end leaves it). It is asked
          // again whenever the tree moves (the effect below; the tree is where a job's
          // start and end land) and after every job verb.
          const jobCache = ui.useRef<{ id: string; rows: JobRow[] }>({ id: '', rows: [] });
          const jobRows = (id = convRef.current?.id ?? ''): JobRow[] => (jobCache.current.id === id ? jobCache.current.rows : []);
          // A read of the brain's job list of ONE conversation, landed into the cache under
          // its own id. An id that is not the screen's own (the picker's subtree rows — a
          // child's among them — or the conversation a leave verdict just left) is a
          // one-off: a read is the brain's truth whatever the screen shows now — the old
          // hand-guard at this read dropped every row a child ever had.
          const fetchJobs = (id: string): void => {
            if (!id) return;
            void client.jobs(id).then((rows) => {
              const moved = jobCache.current.id !== id || JSON.stringify(jobCache.current.rows) !== JSON.stringify(rows);
              jobCache.current = { id, rows };
              if (moved) host.notify();
            }, () => { /* a read: the next movement asks again */ });
          };
          // …and the CURRENT conversation's, through its target: the answer is taken out
          // with the screen that asked when it has left (the drop rule).
          const refreshJobs = (): void => {
            const t = convRef.current;
            if (!t) return;
            void t.jobs().then((rows) => {
              if (rows === null) return;
              const moved = jobCache.current.id !== t.id || JSON.stringify(jobCache.current.rows) !== JSON.stringify(rows);
              jobCache.current = { id: t.id, rows };
              if (moved) host.notify();
            }, () => { /* a read: the next movement asks again */ });
          };
          ui.useEffect(() => { refreshJobs(); }, [snap.tree, snap.busy]);
          // The engine state a screen draws rides the read side: the plan and its open
          // promises, the ↑/↓ history and the shell's directory come with every pushed
          // snapshot, beside the queue and the auto mode the snapshot already carries. The
          // display reads them here. A field the brain has not answered yet is "not known"
          // — the chat never fills one from its own config, and a site that cannot work
          // without it refuses in its words. Read through a ref, not the render's `snap`:
          // a callback that outlives its render (the diff panel's poll, a debounce) reads
          // the same value a fresh render would, never the one it closed over.
          const engineSeen = ui.useRef<{ plan: TodoItem[]; promises: PromiseItem[]; prompts: string[]; shellCwd: string | undefined }>({ plan: [], promises: [], prompts: [], shellCwd: undefined });
          engineSeen.current = { plan: snap.plan ?? [], promises: snap.promises ?? [], prompts: snap.prompts ?? [], shellCwd: snap.shellCwd };
          const planNow = (): TodoItem[] => engineSeen.current.plan;
          const promisesNow = (): PromiseItem[] => engineSeen.current.promises;
          const promptsNow = (): string[] => engineSeen.current.prompts;
          const cwdNow = (): string | undefined => engineSeen.current.shellCwd;
          const scopesNow = () => findScopes({
            config: host.config as Record<string, unknown>,
            cwd: cwdNow() ?? null,
            plugins: (host.services as { agentPlugins?: () => PluginAgentSource[] }).agentPlugins?.() ?? [],
          });
          // What `^N` in the sessions picker offers as scopes: nothing unless the person
          // turned the chooser on (`plugins.assistant.pickerScope`), so the key starts the
          // session at once by default.
          const pickerChoicesNow = (): ReturnType<typeof scopeChoices> =>
            (host.config.plugins as Record<string, { pickerScope?: unknown } | undefined> | undefined)?.assistant?.pickerScope === true
              ? scopeChoices(scopesNow()) : [];
          // `/scope <name>` names the scope the next `/subagent @name` start in this
          // conversation uses. It is display state of the chat's own, never written to the
          // config or the session, keyed to the conversation it was set in so a switch
          // leaves it behind; a start that uses it clears it, a message or a tool round
          // never does.
          const pendingScopeRef = ui.useRef<{ of: string; name: string } | null>(null);
          const pendingScopeNow = (): string | null => (pendingScopeRef.current?.of === convId() ? pendingScopeRef.current.name : null);
          const setPendingScope = (name: string | null): void => {
            pendingScopeRef.current = name === null ? null : { of: convId(), name };
          };
          const clearPendingScope = (name: string): void => {
            if (pendingScopeRef.current?.of === convId() && pendingScopeRef.current.name === name) pendingScopeRef.current = null;
          };
          // The display's auto mode is the read side's (`snap.autoMode`); the engine verb's
          // `autoMode` carries the same value in a fresh read outside a push. A key may
          // move it before the push that says it moved, so the last target a key asked for
          // stands in until the read side agrees — two ⇧⇥ in one tick count twice.
          const autoWanted = ui.useRef<{ of: string; mode: AutoMode } | null>(null);
          if (autoWanted.current !== null) {
            // A target belongs to the conversation it was pressed in: a switch drops it,
            // and the read side's own value clears it when the brain agrees.
            if (autoWanted.current.of !== convId()) autoWanted.current = null;
            else if (snap.autoMode === autoWanted.current.mode) autoWanted.current = null;
          }
          const shownAuto = (): AutoMode =>
            autoWanted.current?.of === convId() ? autoWanted.current.mode : snap.autoMode;
          // The same for ⇥'s hold, scoped to the QUEUE it was pressed on: a delivery that
          // empties the queue of own items, a switch or the brain's own push drops the
          // target, so a later ⇥ asks about the queue it sees, not the one that is gone.
          const holdWanted = ui.useRef<{ of: string; at: number; text: string; held: boolean } | null>(null);
          if (holdWanted.current !== null) {
            const want = holdWanted.current;
            const last = snap.queued.at(-1);
            if (want.of !== convId()) holdWanted.current = null;
            else if (!last || snap.queued.length - 1 !== want.at || last.text !== want.text) holdWanted.current = null;
            else if (snap.held === want.held) holdWanted.current = null;
          }
          const shownHeld = (): boolean => {
            const want = holdWanted.current;
            const last = snap.queued.at(-1);
            return want !== null && want.of === convId() && snap.queued.length - 1 === want.at && last?.text === want.text
              ? want.held
              : snap.held === true;
          };
          // A `/command` the chat runs itself joins the brain's ↑/↓ history: the verb
          // appends it with `pushHistory`'s dedup and tells the clients. The pushed read
          // catches up when the answer lands — over a socket that is one round trip — so an
          // ↑ pressed in between may still offer the history without it; the line itself
          // stands as typed.
          const rememberPrompt = (line: string): void => {
            void client.pushPrompt(convId(), line).catch(() => { /* the line stands as typed */ });
          };
          // The auto mode is the conversation's and moves through the brain; a refusal (a
          // mode the vocabulary does not hold, a lost brain) is the brain's own words in
          // the error line, and the mode on screen stays where it was. The line that says
          // what the mode now is comes with the brain's answer, never before it.
          const setAutoMode = (mode: AutoMode): Promise<void> => {
            const id = convId();
            autoWanted.current = { of: id, mode };
            return target().setAutoMode(mode).then((fate) => {
              // The answer belongs to the conversation that asked: the drop rule takes it
              // out when a /resume moved the screen first. The wish keyed to the asking
              // id goes with the draw that follows (it reaps a wish of another name).
              if (fate === null) return;
              if ('refused' in fate) {
                if (autoWanted.current?.of === id && autoWanted.current.mode === mode) autoWanted.current = null;
                setError(fate.refused);
                host.notify();
                return;
              }
              (host.services as Record<string, any>).showMessage?.(autoSaid(mode, shellAutoRun(host.config as { shell?: unknown }), snap.autoHeld === true));
            });
          };
          // The child the chat is watching, if any: its rows are drawn where the list is, and
          // the session's values below stay the session's. One more subscription, always
          // made: the watched child rides the push as a `ChildDraw` (its rows and its ask),
          // and what the session draws when no child is watched is the client's screen.
          const [watching, setWatching] = ui.useState<Watching | null>(null);
          const watchRef = ui.useRef<Watching | null>(null);
          // The child the push carries: its rows and the ask parked in it (or below it).
          // A child that ended left the carrier; `finalRows` is what it last drew, kept
          // when the watch was open on it.
          const watchChild = watching ? convRef.current?.child(watching.node) : undefined;
          const watchLastRows = ui.useRef<readonly RowData[] | null>(null);
          if (watching && watchChild) watchLastRows.current = watchChild.rows;
          const watchRows: readonly RowData[] = watching ? (watching.finalRows ?? watchChild?.rows ?? watchLastRows.current ?? []) : snap.messages;
          // The brain's connection, read synchronously for what the field may do and heard
          // on the stream for what the screen draws. A brain that went away while a turn
          // ran leaves its answer marked; a reconnect's own rows replace the mark.
          const [connection, setConnection] = ui.useState<ConnectionState>(client.connection);
          const cutRef = ui.useRef<{ src: unknown; rows: ChatMsg[] } | null>(null);
          // The quiet line an answer got back when the brain did not take it: the ask was
          // settled by another hand (`stale`), the verb refused it, or the reply died with
          // the connection — in which case nothing is known and the line says so. Display
          // only and transient, keyed to the ask it names and to the surface whose answer
          // it was: it clears for a new ask, for an applied answer and when another fate
          // replaces it, and no save or journal keeps it — `conv.drawnRows` holds the
          // conversation's own rows alone, and the line is added beside the list at draw.
          const fateRef = ui.useRef<{ node: string; askId?: string; text: string } | null>(null);
          const liveRows = snap.messages as ChatMsg[];
          const cut = interruptedRows(connection, snap.busy, snap.messages);
          let messages = liveRows;
          if (cut !== snap.messages) {
            if (cutRef.current?.src !== snap.messages) {
              cutRef.current = { src: snap.messages, rows: cut as ChatMsg[] };
            }
            messages = cutRef.current.rows;
          }
          // The head strip takes the notes that say where the session is (model, project
          // instructions, shell, cleared memory) out of the transcript: they stay in the
          // conversation and the journal, and the transcript keeps the rest. Kept by input
          // reference so an unrelated keystroke leaves the list's rows untouched.
          const headNotesRef = ui.useRef<{ src: ChatMsg[]; visible: ChatMsg[]; details: Array<{ label: string; value: string }> } | null>(null);
          if (!headNotesRef.current || headNotesRef.current.src !== messages) {
            const split = headNotesOf(messages);
            headNotesRef.current = { src: messages, visible: split.visible, details: split.details };
          }
          const headNotes = headNotesRef.current;
          // What a lost brain says on screen is a line of the host's, redacted like every
          // other line it draws from something outside.
          const lostLine = brainLostLine(connection);
          const standing = lostLine ? redactSecrets(lostLine) : null;
          const streaming = snap.busy !== null;
          const { label: toolLabel, phase, verb, toolCount, turnTokens } = snap.activity;
          const { continueOffer, queued, autoMode } = snap;
          // A snapshot from an older brain carries no `autoHeld`: absent reads as not held.
          const autoHeld = snap.autoHeld === true;
          const pendingAsk = snap.pendingConfirm;
          const pendingQuestion = snap.pendingQuestion;
          // The empty-answer line names the key that opens the reasoning, as bound when drawn.
          const detailsCap = firstGlyph(host.keys.details);
          const emptyNotice = snap.emptyAnswer ? `The turn ended without a final answer — only reasoning came back${detailsCap ? ` (${detailsCap} shows it)` : ''}. Narrow the question, or say "continue".` : '';
          // What the chat drew: its clicks map rows of this list, and the conversation's saves and
          // notes read it (the drawn list).
          const drawnRef = ui.useRef<ChatMsg[]>([]);
          drawnRef.current = headNotes.visible;
          // The last `/memory` listing the person saw: what `/memory accept <n>` may accept.
          const memoryShownRef = ui.useRef<Shown[] | null>(null);
          // `/context` opens a panel in the field's place, like a write confirmation — it
          // is a look at the conversation, not a line of it. The ref is for the key
          // handler; the state is for the render.
          const contextOpenRef = ui.useRef(false);
          const [contextOpen, setContextOpenState] = ui.useState(false);
          // The `/btw` dialog the person closed: the brain keeps the aside's state for a
          // fork, and a later dialog (a new btwId) shows on its own.
          const [btwDismissed, setBtwDismissed] = ui.useState<string | null>(null);
          const setContextOpen = (v: boolean) => { contextOpenRef.current = v; setContextOpenState(v); host.notify(); };
          // The context reading (`ctx ~N%`, `/context`) kept across draws: it is measured
          // where the history, its tools and the plugins' screens are — the brain — and a
          // keystroke in the field draws the chat again with none of that moved. Read
          // again when what it was made of differs — the usage, the summary, or the
          // panel's being open — one frame behind the push that moved it.
          const contextReadingRef = ui.useRef<{ usage: unknown; summary: unknown; open: boolean; data: ContextData } | null>(null);
          ui.useEffect(() => {
            const held = convRef.current;
            if (!held) return;
            let live = true;
            void held.context().then((data) => {
              if (!live || !data) return;
              contextReadingRef.current = { usage: snap.usage, summary: snap.summary, open: contextOpen, data };
              host.notify();
            }, () => { /* the next movement asks again */ });
            return () => { live = false; };
          }, [snap.usage, snap.summary, contextOpen]);
          // The costs of the last draw's own work, and when a slow draw was last said:
          // a frame's slow line names no part (`src/runtime/frame-stats.ts`), and this is
          // only where the chat spends its half of it. At most one line a second.
          const drawCosts = ui.useRef<{ screen: number; context: number; at: number }>({ screen: 0, context: 0, at: 0 });
          // `/diff`: the working tree in a panel of the chat's own, beside the conversation
          // or under the field. The refs are the key handler's and the walk's; the states are
          // the render's. The folded files are keyed `diffFileKey(root, path)`, the cursor is
          // that key plus its hunk — both outlive a refresh and a toggle: a file that stays
          // changed stays folded where the person put it.
          const diffOpenRef = ui.useRef(false);
          const [diffOpen, setDiffOpenState] = ui.useState(false);
          const diffSectionsRef = ui.useRef<DiffSection[]>([]);
          const [diffSections, setDiffSections] = ui.useState<DiffSection[]>([]);
          const diffCollapsedRef = ui.useRef<ReadonlySet<string>>(new Set<string>());
          const [diffCollapsed, setDiffCollapsed] = ui.useState<ReadonlySet<string>>(new Set<string>());
          // The files marked reviewed (`diffMarkReviewed`'s `✓`), keyed
          // `diffFileKey(root, path)` like the folds — the key carries across sources and
          // no walk rebuilds the set, so a refresh keeps every mark. The mark is what was
          // REVIEWED and the fold is display: a file `⏎` reopens keeps its `✓`. Per-process
          // like the folds: nothing here is written to a session.
          const diffReviewedRef = ui.useRef<ReadonlySet<string>>(new Set<string>());
          const [diffReviewed, setDiffReviewed] = ui.useState<ReadonlySet<string>>(new Set<string>());
          // The one-file view (`diffSinglePatch`'s `s`): just the cursor's file under a
          // header counting its place over the files. The mode follows the cursor —
          // every move may land on another file and the view shows that one — and the
          // toggle puts the cursor on its file's row, which is the move the
          // scroll-into-view carry follows. Per-process like the folds: nothing here is
          // written to a session.
          const diffSingleRef = ui.useRef(false);
          const [diffSingle, setDiffSingle] = ui.useState(false);
          // The toggle's move-event counter: every `s` bumps it, telling the
          // scroll-into-view carry the person MOVED — a mode toggle is deliberate and
          // the cursor's row comes back under the eye even where its identity holds.
          const [diffScrollNonce, setDiffScrollNonce] = ui.useState(0);
          // What the walk reads, chosen in `d`'s dialog: the source — the git modes
          // and the turn's own write reports — and the base each top compares
          // against. Both are the person's preference for the life of the process,
          // never session state, and the walk reads them at walk time: a choice
          // needs no second wiring.
          const diffSourceRef = ui.useRef<DiffMode | 'turn'>('branch-local');
          const diffBaseRef = ui.useRef(new Map<string, string>());
          // A source switch's cursor rule, read by the walk that follows it: the
          // cursor's file keeps its place where the new source has it, and where it
          // does not the cursor falls on the first item of the new source. Every
          // other walk clears the cursor where the file went and leaves it so.
          const diffCarryRef = ui.useRef(false);
          // What a base row names where nothing was picked for a root: that root's
          // own default branch (`defaultBaseRef`), asked at most once per root and
          // kept; the dialog is drawn again when the answer lands. A repository with
          // no default is recorded as none — the row reads `not picked`, "no base
          // resolved".
          const diffBaseDefaults = ui.useRef(new Map<string, string | null>());
          const resolveBaseDefault = (root: string): void => {
            if (diffBaseDefaults.current.has(root)) return;
            void defaultBaseRef(root).then((ref) => {
              diffBaseDefaults.current.set(root, ref);
              if (panelRef.current) host.notify();
            });
          };
          const diffCursorRef = ui.useRef<DiffCursor | null>(null);
          const [diffCursor, setDiffCursor] = ui.useState<DiffCursor | null>(null);
          const [diffLoading, setDiffLoading] = ui.useState(false);
          // Whether the scope stands outside git entirely: the empty panel's answer is
          // `not a git repository`, not `no changes in the working tree`.
          const [diffGitless, setDiffGitless] = ui.useState(false);
          // Whether git could not read a top the walk found: the panel says so rather
          // than draw what it did read as the whole tree.
          const [diffFailed, setDiffFailed] = ui.useState(false);
          // Whether the walk this open started has landed. Only a panel with nothing on
          // screen yet says a walk is running: a 1 s refresh of a tree already shown lands
          // the same rows, and flipping the line back and forth each second reads as work.
          const diffLoadedRef = ui.useRef(false);
          // Whether the panel is drawn at all this render: `chatRoom` gives it no rows when
          // the terminal is too small for the split, and its keys wait for the rows. With the
          // panel fullscreen over the terminal (`diffFullRef`) the split says nothing — the
          // keys' drawn condition is either shape.
          const diffShownRef = ui.useRef(false);
          // The fullscreen view (`f`): the panel grown over the chat's whole area. The
          // ref is what the keys and the draw read; the state is what re-renders for it.
          // A toggle changes no draft — the field's text is untouched by either shape.
          const diffFullRef = ui.useRef(false);
          const [diffFull, setDiffFullState] = ui.useState(false);
          // The rows the panel's body draws in — the split's height less its frame and hint
          // row, or the fullscreen's whole body. The half-page key is half of it: rows,
          // computed in the key handler from this draw's measure (`renderDiffPanel`'s scroll
          // seam is rows and pages).
          const diffBodyRowsRef = ui.useRef(0);
          // The one channel from the key handler to the panel's list scroll. The chat hands
          // the object over and the body fills it with the list's live methods (the seam
          // `renderDiffPanel` calls `bodyRef`).
          const diffBodyRef = ui.useRef<DiffBodyScroll>({ scrollBy: () => {}, scrollPage: () => {} });
          // `/sessions` and the `sessions` key: the picker, drawn in the conversation's
          // place (src/assistant/session-picker.ts). The ref is for the key handler, the
          // state for the render; null — closed.
          const pickerRef = ui.useRef<PickerState | null>(null);
          const [picker, setPickerState] = ui.useState<PickerState | null>(null);
          // The mini key dialog (`?`): one boolean for the screen that holds the keys
          // (picker, panel, diff, btw dialog, ask/y-n block, chat field). Esc or `?`
          // closes it; every other key is swallowed while it is up.
          const [keyHelp, setKeyHelp] = ui.useState(false);
          // Closed, it gives the conversation back: an answer that came behind it is seen
          // (`markSeen`, through a ref — it is defined further down).
          const markSeenRef = ui.useRef<() => void>(() => {});
          // A brain list change while a rename is typed or a delete confirmed is not read
          // then (a reload would drop it); the list catches up on the return to its list
          // mode by asking the brain again (`refreshPickerRows`, defined below).
          const missedRef = ui.useRef(false);
          // A list read started before the picker closes must not open it again.
          const pickerOpenSeq = ui.useRef(0);
          const setPicker = (value: PickerState | null) => {
            const next = value;
            if (!next) { missedRef.current = false; pickerOpenSeq.current++; }
            else if (next.mode === 'list' && missedRef.current) {
              missedRef.current = false;
              // The brain's list moved while the list was not being drawn: read it
              // again rather than draw the rows the last read left behind.
              const seq = pickerOpenSeq.current;
              void refreshPickerRows().then((rows) => {
                const cur = pickerRef.current;
                if (!cur || cur.mode !== 'list' || pickerOpenSeq.current !== seq) return;
                const reloaded = pickerReload(cur, rows, cur.notice);
                pickerRef.current = reloaded; setPickerState(reloaded); host.notify();
              }, pickerReadFailed);
            }
            pickerRef.current = next; setPickerState(next); if (!next) markSeenRef.current(); host.notify();
          };
          // The pipeline desk: the definitions, the schedule entries, the trigger bindings
          // and the runs the brain read for it when it opened, drawn in the conversation's
          // place as the picker is (../assistant/pipeline-desk.ts holds the state, the
          // view draws it). The ref is for the key handler, the state for the render; the
          // data is a ref because the render reads it through `desk` alone. `deskDetail`
          // is the open pipeline's `pipelineDetail` answer — the detail panel's lines.
          // null — closed.
          const deskRef = ui.useRef<DeskState | null>(null);
          const [desk, setDeskState] = ui.useState<DeskState | null>(null);
          const deskDataRef = ui.useRef<DeskData | null>(null);
          const [deskDetail, setDeskDetail] = ui.useState<PipelineDeskDetail | null>(null);
          // A read started before the desk closes (or another opening) must not reopen it.
          const deskOpenSeq = ui.useRef(0);
          const setDesk = (value: DeskState | null) => {
            if (!value) { deskOpenSeq.current++; deskDataRef.current = null; setDeskDetail(null); }
            deskRef.current = value; setDeskState(value); host.notify();
          };
          // The brain's session list, what the attention badge counts: every row carries
          // the brain's own attention state — `unseen` (a put-away answer nobody here has
          // read) and the status of a session that waits. A PARKED session has no live
          // conversation to read it off, which is exactly the one the badge exists for.
          // Filled by every read of the list (the picker's own, and the loader's) and
          // re-read on the brain's movements, coalesced: one read per burst, never one
          // per row.
          const badgeRowsRef = ui.useRef<SessionRow[]>([]);
          const [, setBadgeTick] = ui.useState(0);
          ui.useEffect(() => {
            let live = true;
            let timer: ReturnType<typeof setTimeout> | null = null;
            const load = (): void => {
              if (timer !== null) return;
              timer = setTimeout(() => {
                timer = null;
                void client.sessions().then((rows) => {
                  if (!live) return;
                  badgeRowsRef.current = rows;
                  setBadgeTick((n) => n + 1);
                  host.notify();
                }, () => { /* a read; the next movement asks again */ });
              }, 250);
            };
            load();
            const off = client.subscribe(load);
            return () => { live = false; if (timer !== null) clearTimeout(timer); off(); };
          }, []);
          // The list as the picker draws it, as the BRAIN lists it (`client.sessions`): the
          // brain's statuses (its running work, a genuine foreign lock, its
          // seen-mark) and the outcome a session declared. The only thing this process adds
          // is the lock word `here` — a session the brain runs that is not the one on screen.
          const mapPickerRows = (read: SessionRow[]): SessionRow[] => {
            // Read at call time: a listener outlives the render whose `snap` it closed
            // over, and the id mints the rows of the very conversation it names. The chat's
            // own conversation is spared by EVERY name its list gives it: one first
            // snapshotted before its session existed keeps the key id the client pinned,
            // and the row that stands for it carries the session id.
            const mine = new Set<string>();
            const own = client.draw(convId()).sessionId;
            if (own) mine.add(own);
            for (const c of client.snapshot().conversations) {
              if (c.id !== convId() && c.sessionId !== convId()) continue;
              mine.add(c.id);
              if (c.sessionId) mine.add(c.sessionId);
            }
            // The mapping moves only the lock word: every other field a row carries — a
            // run's `source` among them — travels as the brain listed it.
            return read.map((r) => (r.lock === 'ours' && !mine.has(r.id) ? { ...r, lock: 'here' } : r));
          };
          // The brain's list, as the picker draws it; every read is a fresh answer — and
          // the badge counts the very rows the read returned (`sessions` reconciles what
          // the brain owes at every read).
          const refreshPickerRows = async (): Promise<SessionRow[]> => {
            const rows = mapPickerRows(await client.sessions());
            badgeRowsRef.current = rows;
            setBadgeTick((n) => n + 1);
            return rows;
          };
          // A read that fails (a brain gone, an old daemon that cannot list sessions) is
          // said in the chat's own error line rather than disappearing into a rejection.
          const pickerReadFailed = (e: unknown): void => {
            setError(e instanceof Error ? e.message : String(e));
            host.notify();
          };
          // An open picker follows the brain: when a session held here is put away (or one
          // is left to run headless), the list is read again — in its list mode only,
          // since a reload would drop a rename being typed; the return to the list catches
          // up (`setPicker`).
          ui.useEffect(() => client.subscribe(() => {
            const p = pickerRef.current;
            if (!p) return;
            if (p.mode !== 'list') { missedRef.current = true; return; }
            const seq = pickerOpenSeq.current;
            void refreshPickerRows().then((rows) => {
              const cur = pickerRef.current;
              if (!cur || cur.mode !== 'list' || pickerOpenSeq.current !== seq) return;
              const reloaded = pickerReload(cur, rows, cur.notice);
              pickerRef.current = reloaded; setPickerState(reloaded); host.notify();
            }, pickerReadFailed);
          }), []);
          // The statuses of the sessions the brain runs now, from its read side — the
          // list is read when the picker opens and after a write, but a turn that ends
          // while the picker covers the chat must move its row at once. A conversation is
          // matched by its session id first: a client's own `id` may be the process key
          // it pinned before the session had one.
          const pickerLive = (state: PickerState): PickerState => {
            const rows = livePickerRows(state.rows, client.snapshot().conversations);
            return rows === state.rows ? state : { ...state, rows: [...rows] };
          };
          // A plugin command's panel (`ctx.openPanel`, src/assistant/command-panel.ts),
          // drawn in the conversation's place as the picker is; null — none. Its rows are
          // the plugin's and read at every draw, and a tick redraws it every second while
          // it is up, so what it says of time (`retrying in 12 s`) moves.
          const panelRef = ui.useRef<PanelState | null>(null);
          const [panel, setPanelState] = ui.useState<PanelState | null>(null);
          const setPanel = (next: PanelState | null) => { panelRef.current = next; setPanelState(next); if (!next) markSeenRef.current(); host.notify(); };
          // The ONE way a panel goes WITHOUT a decision — Esc, the chat closing, a
          // session change, another panel taking its place. Its spec's `onDrop` puts back
          // whatever it previewed; a key's `run` that closes a panel is a decision and
          // calls `setPanel(null)` itself. See command-panel.ts, `panelDrop`.
          const dropPanel = () => setPanel(panelDrop(panelRef.current));
          const [, setPanelTick] = ui.useState(0);
          ui.useEffect(() => {
            if (!panel) return;
            const t = setInterval(() => { setPanelTick((n: number) => n + 1); host.notify(); }, 1000);
            (t as { unref?: () => void }).unref?.();
            return () => clearInterval(t);
          }, [!!panel]);
          const [input, setInput] = ui.useState('');
          const [error, setError] = ui.useState<string | null>(null);
          // The client's connection reaches the screen on its own stream: the standing
          // line and the refusal are drawn from it, and a return clears the line it left.
          ui.useEffect(() => {
            setConnection(client.connection);
            // Whether the brain named the conversation this chat draws: the id the brain
            // gave, never one re-derived from the live object (a conversation first seen
            // by its key keeps that name after it gains a session id).
            const owned = (id: string): boolean => id === convId() || id === client.draw(convId()).sessionId;
            return client.events((ev) => {
              if (ev.type === 'up') {
                setConnection('up');
                // A reconnected client re-asserts the screen it draws: the daemon cleared
                // this peer's presence when the socket went, so an idle person who never
                // left would otherwise lose the wheel after the hand-back clock.
                endClaimedRef.current = null;
                host.notify();
              } else if (ev.type === 'down') {
                setConnection('down');
                host.notify();
              } else if (ev.type === 'refused') {
                setConnection(`refused(${ev.dialect})`);
                host.notify();
              } else if (ev.type === 'openScreen') {
                // The brain apart asks this client to open a screen: the client's own
                // screens service decides (never over a draft, a `: line or a waiting
                // ask), and its answer is what the model reads. A request for a
                // conversation this screen does not draw opens nothing.
                if (!owned(ev.id)) {
                  void client.screenOpened(ev.id, ev.request, { refused: 'Not opened: this session is not on screen — the person is in another one.' });
                  return;
                }
                const screens = (host.services as { screens?: import('../runtime/screens.js').Screens }).screens;
                void replyForOpen(screens, ev).then((result) => client.screenOpened(ev.id, ev.request, result));
              } else if (ev.type === 'inbox') {
                // An outcome (or a recovered run) announces itself wherever the person is:
                // one alert, carrying the same line the menubar reads — the declaration and
                // the agent file it ran under, already redacted at the door. It is not a
                // landing, so the unread count and the "is it my screen" rule do not apply.
                if (ev.kind === 'outcome' || ev.kind === 'recovered') {
                  (host.services as { alert?: (title: string, body?: string) => void }).alert?.('flow-assist', ev.key);
                  return;
                }
                // What landed in the conversation this chat draws while its chat is
                // closed: counted unread on the footer, and said once per landing beyond
                // the counter — the first line of the first item and how many more
                // (AGENTS.md, the inbox contract). One the chat shows needs neither: its
                // own `◆` rows are the news, and one the chat has left drives nothing.
                if (!owned(ev.id) || openRef.current) return;
                unreadRef.current += ev.count;
                setUnread(unreadRef.current);
                publish({ unread: unreadRef.current });
                (host.services as { alert?: (title: string, body?: string) => void }).alert?.('flow-assist', ev.count > 1 ? `${ev.key} (+${ev.count - 1} more)` : ev.key);
                host.notify();
              } else if (ev.type === 'writeApplied') {
                // One marker per chat turn that applied a write: every plugin reloads
                // what it shows, once. A write of a session this screen does not draw
                // changes nothing on it.
                if (owned(ev.id)) void (host.services as { afterWrite?: () => Promise<void> }).afterWrite?.();
              }
            });
          }, [client]);
          // The attachment panel under the field (src/views/attach-panel.ts): what the
          // `[Image #N]` tokens in the draft stand for — one summary line while it is
          // folded, one row per file while it is open. `attachPanel`'s key flips it.
          const [attachOpen, setAttachOpen] = ui.useState(false);
          // The head strip's folded state and the last screen its rows focused: the strip
          // draws the current screen from that key, else the first focusable row.
          const [headOpen, setHeadOpen] = ui.useState(false);
          const lastFocusedRef = ui.useRef<{ screen: string; params?: Record<string, unknown> } | null>(null);
          // The strip's keyboard cursor: the screen row under it while the strip is open,
          // or -1. ↑/↓ walk the rows and ⏎ opens the one under the cursor.
          const [headCursor, setHeadCursor] = ui.useState(-1);
          // What the head strip drew in the last frame: the rows and the screens a click
          // maps to (filled from `chatRoom`'s layout on every draw).
          const headLayoutRef = ui.useRef<{ rows: number; open: boolean; screens: ChatHeadScreen[] }>({ rows: 0, open: false, screens: [] });
          // What is open and what is folded (src/assistant/folds.ts): one global
          // state, plus the blocks a click has made an exception of. `details` (^o)
          // is the master switch; a click opens the block under it alone. The
          // conversation's and never saved: `/clear` and a session this chat has never
          // seen come back to everything folded, a session switched back to keeps them.
          const [folds, setFoldsState] = ui.useState<FoldState>(allFolded());
          const foldsRef = ui.useRef(folds);
          const setFolds = (s: FoldState) => { foldsRef.current = s; setFoldsState(s); };
          // The view of each conversation the chat has left (`leave`), read back for the
          // session's own id (`applySessionView`) — whether the brain took it back live
          // or read it from its file. Bounded by `KEEP_VIEWS`'s own ceiling in the order
          // the sessions were left: a screen the person no longer returns to has no
          // memory to keep.
          const viewMemory = ui.useRef<Map<string, ViewMemory>>(new Map());
          // The place a session was left at, held until that session's own rows are drawn:
          // a session read from its file answers its rows after the switch, so its anchor
          // is counted over them and never over the conversation being left. Resolved by
          // the render that draws them, and cleared by every switch.
          const pendingPlace = ui.useRef<{ of: string; place: NonNullable<ViewMemory['place']> } | null>(null);
          // What the conversation last said about where it is on the screen — the
          // view reports it, and a click is turned into a row with it.
          const viewportRef = ui.useRef<Viewport | null>(null);
          // A row the list should be put at the top of once the rows have changed, and
          // the nonce that makes a repeat of the same row ask again.
          const [scrollTo, setScrollTo] = ui.useState<{ row: number; n: number; pin?: boolean } | null>(null);
          const scrollSeq = ui.useRef(0);
          // The mouse press a click may still come out of: the cell it landed on and
          // when. A drag clears it — a drag is a selection and never a fold.
          const pressRef = ui.useRef<{ x: number; y: number; at: number } | null>(null);
          // The watch's own fold state, the node's rows' end (`toEnd`) and the listeners it holds.
          const [watchFolds, setWatchFoldsState] = ui.useState<FoldState>(allFolded());
          const watchFoldsRef = ui.useRef(watchFolds);
          const setWatchFolds = (s: FoldState) => { watchFoldsRef.current = s; setWatchFoldsState(s); };
          const watchToEndRef = ui.useRef<(() => void) | null>(null);
          // Where the watch's rows are on the screen, reported by its list: a click is
          // turned into a row of the watch with it.
          const watchViewportRef = ui.useRef<Viewport | null>(null);
          // A row the watch's list is put at the top of once its rows have changed, and
          // the nonce that makes a repeat ask again.
          const [watchScrollTo, setWatchScrollTo] = ui.useState<{ row: number; n: number } | null>(null);
          const watchScrollSeq = ui.useRef(0);
          // The pager on screen, or null. The pager reads one thing: a background
          // shell's kept output, opened from the shell's row in the work strip or
          // `/status` (`openJobView`) — never from a chat block, which opens where it
          // is. The conversation's, like the folds: Esc closes it, and closing the
          // chat, /clear, a session read from its file and a session taken back drop
          // it. `pagerShownRef` says whether the last render drew it: only a pager on
          // screen holds the keys.
          const [pager, setPagerState] = ui.useState<string | null>(null);
          const pagerRef = ui.useRef<string | null>(null);
          const pagerShownRef = ui.useRef(false);
          // The background shell whose output the pager shows, if it is the pager of one:
          // the job's name and the brain's last answer, read again while the pager grows.
          const jobPagerRef = ui.useRef<{ name: string; output: JobOutput } | null>(null);
          const setPager = (id: string | null) => { pagerRef.current = id; if (!id) { pagerShownRef.current = false; jobPagerRef.current = null; } setPagerState(id); if (!id) markSeenRef.current(); };
          ui.useEffect(() => {
            if (!pager || !jobPagerRef.current) return;
            const t = setInterval(() => {
              const held = jobPagerRef.current;
              if (!held) return;
              void target().jobOutput(held.name).then((out) => {
                if (!out) return;
                jobPagerRef.current = { name: held.name, output: out };
                host.notify();
              }, () => { /* the next tick asks again */ });
            }, 250);
            (t as { unref?: () => void }).unref?.();
            return () => clearInterval(t);
          }, [pager]);
          // Process indicator: spinner + the seconds of whatever is running NOW.
          // `conv.turnStartedAt` — when the turn started, which is what the finished answer's quiet
          // line says (`· 12.4s`). `conv.segmentStartedAt` — when the thing on the status line started:
          // a tool the moment it was called, the model's round the moment the tool
          // ended. A turn that runs a build sat at `3m 12s`, which says nothing about
          // what is happening; the number a person wants there is how long the RUNNING
          // thing has taken. tickRef ticks elapsedMs off `conv.segmentStartedAt`.
          const [elapsedMs, setElapsedMs] = ui.useState(0);
          const tickRef = ui.useRef<ReturnType<typeof setInterval> | null>(null);
          // Tab-completion cycle: { base, idx, cmd } — by which prefix the matches were
          // built, the last selected command in that list and its text. Repeat Tab cycles;
          // changing the prefix (typed/deleted) restarts.
          // The Tab walk through the field's completion candidates — the `:` line's own
          // (src/config/commandline.ts); over as soon as the field is anything else.
          const tabRef = ui.useRef<TabWalk | null>(null);
          // The completion list's selection, its Esc and its height (the same file).
          const listRef = ui.useRef(newListState());
          const inputRef = ui.useRef(input); inputRef.current = input;
          // Input field caret — an index (codepoint) in `input`. Kept in a ref so the
          // handler reads a fresh value.
          const [cursor, setCursor] = ui.useState(0);
          const cursorRef = ui.useRef(cursor); cursorRef.current = cursor;
          // Messages sent while an answer was coming. During a turn each reaches the
          // model at the turn's next request boundary — after the current tool results —
          // as the person's message (`beforeRequest` in `send`); one HELD (⇥ on the empty
          // field) waits for the turn's end instead, and one naming an image waits with
          // everything behind it (`queueWait`).
          // What is left when the turn ends goes out in order then — the run's end
          // boundary takes the head up in a new turn at once (`afterTurn`); a failed
          // turn puts the texts back into the field instead (`restoreQueue`); ↑ on an empty
          // field takes the last one back until it is delivered. The read side's `queued`
          // is what the handlers act on and what the render draws; the delivery boundary
          // is the one pure rule (`queueWait`).
          // Prompt history for ↑/↓. `histAt` is the entry on screen (null = the draft),
          // `histShown` is its text — an arrow only replaces the field while it still
          // shows exactly that, so a draft being typed is never lost to a keypress.
          const histAt = ui.useRef<number | null>(null);
          const histShown = ui.useRef<string>('');
          const setField = (t: string) => { setInput(t); inputRef.current = t; setCursor(t.length); host.notify(); };
          // Bang LEVEL — `!` typed into an EMPTY field steps it UP: 0 (normal) → 1
          // (shell mode, `! ` in the shell colour replaces `❯ `) → 2 (interactive
          // mode, `!!`, the same colour — see src/views/modals.ts). Enter at level 1
          // runs the field text as a plain shell command; at level 2 it hands the
          // terminal over (runShellCommand below). Backspace and Esc on an empty
          // field each step the level back DOWN by one. It is UI state of the field
          // only: never saved with the session (the chat's `ViewPort.draft`, below)
          // and never restored on a restart.
          const [bangLevel, setBangLevelState] = ui.useState<0 | 1 | 2>(0);
          const bangLevelRef = ui.useRef(bangLevel);
          const setBangLevel = (v: 0 | 1 | 2) => { bangLevelRef.current = v; setBangLevelState(v); };
          // A failed turn sends no queue: the queued messages come back into the field —
          // in order, joined by blank lines, AHEAD of whatever was typed meanwhile (the
          // order they would have gone out in) — and the person decides what to send. A
          // failed request would most likely fail again. A stopped turn needs none of
          // this: the run's end boundary takes its queue up in a new turn (`afterTurn`).
          // The bang level goes to 0, as a message is not a command; a `!`/`!!` draft keeps
          // its bang(s).
          const restoreQueue = () => {
            // The queue is the brain's: it hands the lines back and empties itself, and the
            // field takes them when the verb answers — ahead of whatever was typed meanwhile.
            // The answer belongs to the conversation that asked: the drop rule takes it out
            // when a /resume in between put another session's field in front — these lines
            // are not its.
            void target().restoreQueue().then((fate) => {
              if (fate === null) return;
              if ('refused' in fate || !fate.texts.length) return;
              const draft = bangLevelRef.current && inputRef.current ? encodeBangLine(bangLevelRef.current as 1 | 2, inputRef.current) : inputRef.current;
              const text = [...fate.texts, draft].filter((t) => t.trim()).join('\n\n');
              setBangLevel(0);
              histAt.current = null;
              histShown.current = '';
              setField(text);
            });
          };
          // ── The auto mode (src/assistant/auto.ts) — how much of a turn runs without
          // the y/n. This conversation's and nothing else's: it rides the session file
          // and comes back with `/resume`, and `/clear` and `/new` start a fresh one on
          // `ask`. It is the brain conversation's one value — the confirmation closure
          // reads it when it runs — and the render draws it from the read side.
          // ── The steps (src/assistant/step.ts) — how the text the model writes between
          // tool calls is drawn. `plugins.assistant.notes` is where a conversation
          // starts, `/notes` moves it for this one only, and `/clear` puts it back
          // where the config says. The ref is for the key handler and the command,
          // which are closures made before the state they would read.
          const configNotes = (): NotesMode => notesMode((host.config.plugins as Record<string, { notes?: unknown }> | undefined)?.assistant?.notes);
          const [notes, setNotesState] = ui.useState<NotesMode>(configNotes());
          const notesRef = ui.useRef<NotesMode>(notes);
          const setNotes = (m: NotesMode) => { notesRef.current = m; setNotesState(m); };
          // ── Folds ── the rows a click lands on, and what opening one does to the
          // scroll. The rows are laid out by the view and cached per message object,
          // so asking for them here is a lookup, not a second layout.
          // The display list as the view's own functions read it — the same objects,
          // and so the same cached rows.
          const drawn = () => drawnRef.current as Parameters<typeof chatRows>[0];
          // A renderer that cannot draw is said once per kind in the log, not once per
          // frame. `onViewFail` fires from INSIDE `ChatMessages`' render (`frameView`,
          // called while laying out a message's rows) — `pushLog` ends in `notify()`
          // (App's own setState), and calling that while a different component is
          // still rendering is exactly what React refuses ("Cannot update a component
          // … while rendering a different component"). The set is updated synchronously
          // (so the next render in the same pass still sees the kind as said), and the
          // log write itself is pushed past the current render/commit with a microtask.
          const failedKinds = ui.useRef(new Set<string>());
          const onViewFail = (kind: string, why: string) => {
            if (failedKinds.current.has(kind)) return;
            failedKinds.current.add(kind);
            queueMicrotask(() => (host.services as Record<string, any>).pushLog?.(`[view] ${kind}: ${why} — drawn as one line`));
          };
          // Every renderer the chat can draw a view with — the host's own `console`
          // (collected at boot, src/loader/registry.ts) plus each plugin's, qualified
          // by its name; the same default the view's own `renderChatModal` falls back
          // to, so a host that somehow boots with no `services.viewRenderers` draws
          // views identically whichever of the two places below reads it.
          const viewRenderers: ViewRenderers = (host.services as { viewRenderers?: ViewRenderers }).viewRenderers ?? { console: renderConsole };
          // The width the conversation's rows are laid out at: its half beside the panel, the
          // chat's whole width otherwise. The render sets it, the keys and the pager measure by it.
          const chatWrapRef = ui.useRef(0);
          const rowOpts = (state: FoldState): RowOpts => ({
            wrap: chatWrapRef.current || chatWrapWidth(width),
            folds: state,
            viewLines: Number((host.config.plugins as Record<string, { runOutputLines?: unknown }> | undefined)?.assistant?.runOutputLines) || VIEW_CAPS.folded,
            notes: notesRef.current,
            // Empty when the action is unbound — every hint that names it then
            // leaves it out, rather than teaching a key that does nothing.
            detailsKey: firstGlyph(host.keys.details),
            // The aside block's fork action, as the draw has it (the cache and the
            // anchor depend on the rows being laid out alike). A list of ANOTHER
            // conversation (a watched child's) drops it: the key branches at this
            // chat's exchange.
            forkKey: host.keyCap('btwFork'),
            renderers: viewRenderers,
            now: Date.now(),
            palette: ((host.config.theme as { chat?: Record<string, string | undefined> } | undefined)?.chat ?? {}),
            onViewFail,
          });
          // Put a row at the top of the conversation, once the rows have changed —
          // under the pin (`pin: true`) so an opened block's own first row is never
          // the one it covers, or at the literal row otherwise (a fold closing keeps
          // the screen position the eye was already at, pin or no pin).
          const askScroll = (row: number, pin = false) => setScrollTo({ row: Math.max(0, row), n: ++scrollSeq.current, pin });
          // A fold changed. Opening a block puts its FIRST row at the top of the
          // screen — landing on its last line instead would show the end of what the
          // person opened it to read. Anything else keeps
          // the line they were on where it was: the rows a fold adds or takes away
          // above the view would otherwise slide the whole conversation under them.
          const applyFolds = (next: FoldState, opened: string | null) => {
            const before = foldsRef.current;
            const v = viewportRef.current;
            const rows = opened ? chatRows(drawn(), rowOpts(next)) : [];
            setFolds(next);
            if (opened) {
              const at = firstFoldRow(rows, opened);
              if (at >= 0) askScroll(at, true);
            } else if (v && v.atEnd) {
              // Resting at the end of the conversation: the rows a fold adds or takes
              // away are all above the reader, and the list follows the bottom by
              // itself. Asking it to scroll would move exactly what is staying put.
            } else if (v) {
              const where = rowAnchor(drawn(), rowOpts(before), v.scrollTop);
              askScroll(anchorRow(drawn(), rowOpts(next), where));
            }
            host.notify();
          };
          // The key: one level at a time, from wherever the screen is — the stretches,
          // then their records' bodies, then it all folds back (`nextFoldLevel`). There
          // is no one block to anchor on, so the person keeps the text they were reading.
          const flipAllFolds = () => applyFolds(nextFoldLevel(foldsRef.current, chatRows(drawn(), rowOpts(foldsRef.current))), null);
          // Which block a click landed on — null for a cell that is not a fold line and
          // not inside an open block, which is most of the screen and does nothing.
          const foldRow = (x: number, y: number) => {
            const v = viewportRef.current;
            if (!v || x < v.left || x >= v.left + v.width) return null;
            const line = y - v.top;
            if (line < 0 || line >= v.height) return null;
            // The pinned question is painted over the top row: a click there is on the
            // pin, not on the row beneath it.
            if (v.pinned && line === 0) return null;
            const rows = chatRows(drawn(), rowOpts(foldsRef.current));
            return rows[v.scrollTop + line] ?? null;
          };
          // A click: a press and a release on the SAME cell, with no drag between them
          // and inside the quarter second a finger takes. Anything else is a drag, and
          // a drag is flowtty's selection — it copies, and it must never fold.
          const CLICK_MS = 250;
          const mouse = (key: { name?: string; x?: number; y?: number }): boolean => {
            // While the pager, the help or the fullscreen viewer stands in for the
            // conversation a click folds nothing in the rows it covers, and a drag is
            // flowtty's selection of what is drawn. A watch's rows fold in the watch's
            // own state, below.
            if (pagerShownRef.current || diffFullRef.current || (host.store as { help?: { helpModal?: boolean } }).help?.helpModal) { pressRef.current = null; return false; }
            if (key.name === 'mousedrag') { pressRef.current = null; return false; }
            if (key.name === 'mousedown') { pressRef.current = { x: Number(key.x), y: Number(key.y), at: Date.now() }; return false; }
            const down = pressRef.current;
            pressRef.current = null;
            if (!down || down.x !== Number(key.x) || down.y !== Number(key.y) || Date.now() - down.at > CLICK_MS) return false;
            // The head strip sits at the top of the conversation's column, above the list's
            // viewport: a click on its where row folds the strip, and a click on a focusable
            // screen row while open opens that screen.
            const stripLayout = headLayoutRef.current;
            const stripView = viewportRef.current;
            if (stripLayout.rows > 0 && stripView) {
              const stripTop = stripView.top - stripLayout.rows;
              if (down.x >= stripView.left && down.x < stripView.left + stripView.width && down.y >= stripTop && down.y < stripView.top) {
                const at = down.y - stripTop;
                if (at === 0) {
                  setHeadOpen((v) => !v);
                  host.notify();
                  return true;
                }
                if (stripLayout.open && at >= 2 && at < 2 + stripLayout.screens.length) {
                  const focus = stripLayout.screens[at - 2]?.focus;
                  if (focus) {
                    lastFocusedRef.current = focus;
                    const screensSvc = (host.services as { screens?: { open: (from: string | null, screen: string, params?: unknown) => Promise<{ ok: boolean; text?: string; screen?: string; deferred?: boolean }> } }).screens;
                    const pending = screensSvc?.open(null, focus.screen, focus.params ?? {});
                    host.notify();
                    void pending?.then((res) => {
                      if (res.screen) lastFocusedRef.current = focus;
                      if ((!res.ok || res.deferred) && res.text) (host.services as Record<string, any>).showMessage?.(res.text);
                      host.notify();
                    });
                    return true;
                  }
                }
              }
            }
            // A watched child's rows fold in the watch's own state (`watchFoldsRef`), never
            // in the session's: a click toggles the fold under it, and opening a block puts
            // its first row at the top of the watch's list.
            if (watchRef.current) {
              const v = watchViewportRef.current;
              if (!v || down.x < v.left || down.x >= v.left + v.width || down.y < v.top || down.y >= v.top + v.height) return false;
              const rows = chatRows(watchRows as Parameters<typeof chatRows>[0], { ...rowOpts(watchFoldsRef.current), forkKey: '' });
              const hit = rows[v.scrollTop + (down.y - v.top)] ?? null;
              const id = hit?.fold;
              if (id == null) return false;
              const { next, opening } = clickFold(watchFoldsRef.current, id);
              setWatchFolds(next);
              if (opening) {
                const at = firstFoldRow(chatRows(watchRows as Parameters<typeof chatRows>[0], { ...rowOpts(next), forkKey: '' }), id);
                if (at >= 0) setWatchScrollTo({ row: at, n: ++watchScrollSeq.current });
              }
              host.notify();
              return true;
            }
            const row = foldRow(down.x, down.y);
            const id = row?.fold;
            if (id == null) return false;
            // The retired head's click is never a plain toggle: whether its group read
            // open depends on its members too (src/assistant/view-groups.ts), so
            // `toggleGroup` decides the whole group's next state, not `id` alone.
            // Unreachable while no drawn row carries a `…:group` id — the chat draws a
            // stretch as its activity group — and kept because the plan keeps `viewGroups`.
            if (id.endsWith(':group')) {
              const g = viewGroupFor(drawn(), rowOpts(foldsRef.current), id);
              if (!g) return false;
              const next = toggleGroup(foldsRef.current, g);
              applyFolds(next, groupOpen(next, g) ? id : null);
              return true;
            }
            // Every block opens where it is — a body taller than the chat runs down
            // under the scroll — and the eye lands its first row under the pinned
            // question (`applyFolds`).
            const click = clickFold(foldsRef.current, id);
            applyFolds(click.next, click.opening ? id : null);
            return true;
          };

          // ── Sessions (src/assistant/sessions.ts) ───────────────────────────────
          // The conversation is written to disk after every change, so nothing is lost
          // and `/resume` picks it up later. A session gets its id — and its ownership
          // lock — when it first has something to keep; `/clear` starts a new one and
          // leaves the old for `/resume`.
          // What `/resume` numbers: the current project's sessions, newest first — the
          // top level's when there is no project — as the BRAIN lists them
          // (`client.sessions`, the same read the picker draws and the badge counts). The
          // picker's Tab reaches the other projects.
          const resumeList = () => projectSessions(badgeRowsRef.current, snap.project ?? null);
          // The chat's commands with `/resume`'s values filled in: the saved sessions,
          // newest first, numbered as `/resume` lists them, each number labelled with
          // its title. Read when the field is drawn, from the brain's latest list.
          // The chat's plugin commands, two kinds the registry holds apart: the HOST's own
          // marked for the chat (`plugins` — no namespace, typed flat, as it always was) and
          // a PLUGIN's (`<plugin>:<command>`, typed `/command <name>` — the one named class
          // a flat plugin command needed). A name the chat's own commands have stays the
          // chat's, and the first plugin to claim a name keeps it.
          const registryChatCommands = (): PluginCommand[] => {
            const reg = (Array.isArray(host.commandRegistry) ? host.commandRegistry : []) as PluginCommand[];
            return reg.filter((c) => c && c.chat === true && typeof c.run === 'function' && typeof c.name === 'string');
          };
          const hostChatCommands = (): Array<{ name: string; cmd: PluginCommand }> =>
            registryChatCommands()
              .filter((c) => !c.name.includes(':'))
              .map((c) => ({ name: c.name.toLowerCase(), cmd: c }));
          const pluginChatCommands = (): Array<{ name: string; cmd: PluginCommand }> => {
            // The bare name is claimed once (src/loader/command-claims.ts): the chat's own
            // commands and the host's keep their names, and of two plugins claiming one
            // name the first in load order keeps it — the second is not offered here.
            const mine = registryChatCommands().filter((c) => c.name.includes(':'));
            const claims = commandClaims(
              mine.map((c) => ({ plugin: c.name.slice(0, c.name.lastIndexOf(':')), name: c.name.slice(c.name.lastIndexOf(':') + 1) })),
              [...CHAT_COMMANDS, ...HOST_CHAT_COMMANDS, ...hostChatCommands().map((h) => h.name)],
            );
            const out: Array<{ name: string; cmd: PluginCommand }> = [];
            for (const c of mine) {
              const bare = c.name.slice(c.name.lastIndexOf(':') + 1).toLowerCase();
              const plugin = c.name.slice(0, c.name.lastIndexOf(':'));
              if (!bare || claims.winners.get(bare) !== plugin) continue;
              out.push({ name: bare, cmd: c });
            }
            return out;
          };
          // A brain-only plugin's declared commands: the manifest is all this process
          // knows of them (src/loader/manifest-commands.ts) — they run where the daemon
          // holds them, and this screen cannot.
          const daemonOnlyDeclared = () => (host.services as Pick<HostServices, 'daemonOnlyCommands'>).daemonOnlyCommands?.() ?? [];
          const commandOneLine = (text: string, max = 70): string => {
            const s = String(text ?? '').replace(/\s+/g, ' ').trim();
            return s.length <= max ? s : `${s.slice(0, Math.max(0, max - 1))}…`;
          };
          // The one chat form of a plugin command, and the line that names them: `/command`
          // bare asks for it, an unknown name gets the same list, and the unknown-command
          // error closes with it. `/name` is never offered — a flat plugin command was
          // indistinguishable from the chat's own, and `/command <name>` says whose it is
          // at a glance.
          const pluginCommandHelp = (lead = ''): string => {
            const runnable = pluginChatCommands().map(({ name, cmd }) => `/command ${name}${cmd.description ? ` (${commandOneLine(cmd.description)})` : ''}`);
            const held = daemonOnlyDeclared().flatMap((d) => d.commands.map((c) => `/command ${c.name}`));
            const list = runnable.length ? `plugin commands: ${runnable.join(', ')}` : 'no plugin command is loaded here';
            return `${lead}${list}${held.length ? `; the daemon holds ${held.join(', ')} — this screen cannot run ${held.length === 1 ? 'it' : 'them'}` : ''}`;
          };
          // The plugin command a name belongs to, runnable or daemon-only: the two lists
          // above are what `/command`, the bare `/name` hint and the error's list all read.
          const pluginCommandNamed = (name: string): { cmd?: PluginCommand; daemon?: string } | null => {
            const wanted = String(name ?? '').toLowerCase();
            const run = pluginChatCommands().find((p) => p.name === wanted);
            if (run) return { cmd: run.cmd };
            const d = daemonOnlyCommandNamed(daemonOnlyDeclared(), wanted);
            return d ? { daemon: d.plugin } : null;
          };
          // What this conversation's model may load, as the daemon answered it
          // (`loadedList`, src/assistant/loaded-list.ts): a per-conversation projection —
          // behind the synchronous menus, one fetch per run. The daemon holds truth; this
          // screen shows the answer and scans nothing itself.
          const loadedCache = ui.useRef<Map<string, LoadedList>>(new Map());
          // The counted reading's handle on this cache (`FLOW_ASSIST_LEAK_COUNTS=1`,
          // src/assistant/leak-counts.ts): a weak track, so measuring never extends the
          // cache's life.
          if (leakCountsOn()) leakTrack('assistantPlugin.loadedCache', loadedCache.current);
          const skillsFound = (): LoadedSkills => loadedCache.current.get(convId())?.skills ?? NO_SKILLS;
          const agentsFound = (): LoadedAgents => loadedCache.current.get(convId())?.agents ?? NO_AGENTS;
          // The answer's rows carry the standing the daemon read (`row.standing`); the
          // listing helpers ask for it per row over the finders' own row shape. A plugin's
          // skill is displayed as its plugin's, whatever the row stands.
          const skillState = (s: FoundSkill & { standing?: AgentStanding }): SkillState =>
            s.source.kind === 'plugin' ? 'plugin' : s.standing === 'recorded' ? 'trusted' : s.standing === 'changed' ? 'changed' : 'new';
          const agentRowStanding = (a: FoundAgent & { standing?: AgentStanding }): AgentStanding => a.standing ?? 'unrecorded';
          // The daemon's answer for one conversation: stored and returned. A refused or
          // lost ask serves the entry still cached; with none cached it throws the line
          // the consumers say — the daemon holds truth, and a silence is not a list.
          const loadedFresh = async (id: string = convId()): Promise<LoadedList> => {
            const got = await client.loadedList(id);
            if (got.ok === true) {
              loadedCache.current.set(id, got.list);
              host.notify();
              return got.list;
            }
            const held = loadedCache.current.get(id);
            if (held) return held;
            throw new Error('the daemon did not answer what is loaded');
          };
          // A menu read cannot await, so it kicks one refetch — one ask in flight at a
          // time — and shows the cached answer meanwhile.
          const loadedAsking = ui.useRef(false);
          const loadedRefresh = (): void => {
            if (loadedAsking.current) return;
            loadedAsking.current = true;
            void loadedFresh().catch(() => { /* the menu shows the last answer */ }).then(() => { loadedAsking.current = false; });
          };
          // The projection is dropped and read again after anything that can move its
          // rows: a trust write (the record the rows stand against) and a run that acted.
          const loadedDrop = (id: string = convId()): void => {
            loadedCache.current.delete(id);
            void loadedFresh(id).catch(() => { /* the next run says so */ });
          };
          // A conversation that left the brain's list — closed, parked, cleared — takes
          // its projection with it: the map keeps the conversations the brain runs now
          // (`pruneLoaded`). A name answers under the pinned id and the session's alike.
          ui.useEffect(() => client.subscribe(() => {
            if (!loadedCache.current.size) return;
            const live: string[] = [];
            for (const c of client.snapshot().conversations) {
              live.push(c.id);
              if (c.sessionId) live.push(c.sessionId);
            }
            pruneLoaded(loadedCache.current, live);
          }), []);
          // The warm read: a conversation and its shell's directory decide the world the
          // daemon lists, so either changing asks again.
          ui.useEffect(() => { void loadedFresh().catch(() => { /* the runs ask again */ }); }, [convId(), snap.shellCwd]);
          const chatCommandDefs: ChatCommandDef[] = [
            ...CHAT_COMMAND_DEFS.map((c) => (c.name === 'resume'
              ? { ...c, values: () => resumeList().slice(0, 15).map((s, i) => ({ value: String(i + 1), label: s.title || '(untitled)' })) }
              : c.name === 'model'
                // What the config knows, read when the field is drawn: a FLAT list in
                // `modelRows` order, each labelled as `/model` says it. The bare
                // command's panel groups these rows by provider; the completion list has
                // no group to draw.
                ? { ...c, values: () => modelRows(host.config.ai, target().providerOf()).map((r) => ({ value: r.name, label: r.label })) }
                : c.name === 'scope'
                  // The scopes found now: the built-ins, the files in the three places, and
                  // `none` to clear the pending choice.
                  ? { ...c, values: () => scopeCompletions(scopesNow(), pendingScopeNow()) }
                : c.name === 'new'
                  // `/new @@<scope>`: the scope names written `@@name`, so a `@@` prefix
                  // narrows them; the list is read when the field is drawn.
                  ? { ...c, values: () => [...BUILTIN_SCOPES.map((n) => ({ name: n, note: 'built-in' })), ...scopesNow().scopes.map((s) => ({ name: s.id, note: [String(s.description ?? '').replace(/\s+/g, ' ').trim(), s.source.kind === 'plugin' ? `plugin ${s.source.plugin}` : s.source.kind].filter(Boolean).join(' · ') }))]
                    .map((s) => ({ value: `@@${s.name}`, label: `${s.name} — ${s.note}` })) }
                : c.name === 'subagent' || c.name === 'sub'
                // Only the first word completes, and only an agent: `@` and its names.
                ? { ...c, complete: (before: string[]): Array<{ value: string; label: string }> => {
                  if (before.length) return [];
                  loadedRefresh();
                  return agentCompletions(agentsFound(), agentRowStanding);
                } }
                : c.name === 'skill'
                  // The first word: `trust` or a skill's name; after `trust`, a name.
                  ? { ...c, complete: (before: string[]): Array<{ value: string; label: string }> => {
                    if (before.length > 1 || (before.length === 1 && before[0] !== 'trust')) return [];
                    loadedRefresh();
                    return [...(before.length ? [] : [{ value: 'trust', label: 'record a project skill without loading it' }]), ...skillsFound().skills.map((s) => ({ value: s.id, label: s.description }))];
                  } }
                : c.name === 'command'
                  // The name of a plugin command, then that command's own words — the same
                  // completions the flat form offered, now behind the class's one name.
                  // The NAME completes from both lists the dispatcher reads: a client's
                  // own command and a brain-only manifest's declared one, the latter
                  // labelled with where it lives. One name, one row — a runnable command
                  // keeps its name and its detail.
                  ? { ...c, complete: (before: string[]) => {
                    if (!before.length) {
                      const runnable = pluginChatCommands().map(({ name, cmd }) => ({ value: name, label: cmd.description }));
                      const seen = new Set(runnable.map((r) => r.value.toLowerCase()));
                      const held: Array<{ value: string; label: string }> = [];
                      for (const d of daemonOnlyDeclared()) {
                        for (const one of d.commands) {
                          const key = one.name.toLowerCase();
                          if (!key || seen.has(key)) continue;
                          seen.add(key);
                          held.push({ value: one.name, label: DAEMON_ONLY_COMPLETION });
                        }
                      }
                      return [...runnable, ...held];
                    }
                    // After a name, only a command this screen can run has words to offer:
                    // a daemon-only one has no `complete` here, and none is faked.
                    const hit = pluginCommandNamed(before[0]!);
                    if (!hit?.cmd) return [];
                    const more = before.slice(1);
                    if (hit.cmd.complete) return hit.cmd.complete(more);
                    const values = hit.cmd.values;
                    return typeof values === 'function' ? values() : (values ?? []);
                  } }
                  : c)),
            // The host's own chat commands (`/plugins`) keep their flat names — they are
            // the host's, not a plugin's, and `/command` is the plugin class alone.
            ...hostChatCommands().map(({ name, cmd }) => ({ name, values: cmd.values, complete: cmd.complete, description: cmd.description })),
          ];
          // What the ↑/↓ history asks of a command, by name: the chat's own, the host's, and
          // — for a `/command <name>` line — the NAMED plugin command's own word. One entry
          // per name, the named command's last, so its `history: false` (a secret-bearing
          // argument) wins over `/command`'s own entry in `CHAT_COMMAND_DEFS`.
          const historyCommands = (line = '') => {
            const byName = new Map<string, HistoryCommand>();
            for (const c of CHAT_COMMAND_DEFS) byName.set(c.name, c);
            for (const { name, cmd } of hostChatCommands()) byName.set(name, { name, history: cmd.history });
            const named = /^\/command\s+(\S+)/i.exec(line)?.[1];
            const hit = named ? pluginChatCommands().find((p) => p.name === named.toLowerCase()) : undefined;
            if (hit) byName.set('command', { name: 'command', history: hit.cmd.history });
            return [...byName.values()];
          };
          // What the field completes, from its text alone: in shell mode the word being
          // typed as a path under the shell's directory (nothing outside the roots by
          // real path — `dirAllowed`'s own rule); `/cd`'s own argument the same way, but
          // directories only — a file is never where it goes; otherwise a `/command` and
          // its argument. Drawn and taken through `lineView` / `openList`, exactly as the
          // `:` line is.
          const CD_ARG = /^\/cd(?:\s([\s\S]*))?$/i;
          const chatComplete = (text: string): CompleteResult => {
            // A path candidate is resolved against the shell's directory the brain gave;
            // until it answers, a path offers nothing (a `/command` still completes).
            const cwd = cwdNow();
            const pathDeps = cwd === undefined ? null : { cwd, roots: shellRoots(host.config as Record<string, unknown>).map(realOf), list: listDirectory, real: realOf };
            const noPaths = { head: '', hasSpace: false, best: '', candidates: [] };
            if (bangLevelRef.current) return pathDeps ? completePath(text, pathDeps) : noPaths;
            const cd = CD_ARG.exec(text);
            if (cd && cd[1] !== undefined) {
              // `/cd` offers what this session's shell has been — the list beside
              // `shellCwd` in the snapshot. The bang path keeps the listing alone.
              const recent = client.draw(convId()).recentCwd ?? [];
              return pathDeps ? completePath(cd[1], { ...pathDeps, dirsOnly: true, recent }) : noPaths;
            }
            return completeSlash(text, chatCommandDefs);
          };
          // Sessions are pruned once a launch, and a fresh run's first chat is a NEW
          // session — an earlier one is never resumed silently. Continuation is one key
          // away: the picker, `/resume` and `/sessions` reach the old sessions, their
          // rows carrying status and last-time. What waits is said once, at the start:
          // this project's own count, or where another project's sessions are.
          const startedRef = ui.useRef(false);
          function startNotes(): void {
            if (startedRef.current) return;
            startedRef.current = true;
            // The records are the brain's: it prunes the old sessions and sweeps journals
            // in its own process, on the occasion a launch prunes (src/server/local.ts,
            // `maintain`). A read-only session root is not fatal. The chat starts a new
            // session whatever the list says.
            void client.maintain().catch(() => { /* not fatal */ });
            if (drawnRef.current.length) return;
            void client.sessions().then((all) => {
              const here = client.draw(convId()).project ?? null;
              const mine = projectSessions(all, here);
              if (mine.length) {
                // This project's own sessions: how many wait, and the command that lists
                // them.
                const n = mine.length;
                (host.services as Record<string, any>).showMessage?.(`${n} session${n === 1 ? '' : 's'} — /resume to pick one`);
              } else if (all.length) {
                // Sessions of other projects, and none here: say where the others are —
                // one key and Tab away.
                const key = firstGlyph(host.keys.sessions ?? []);
                (host.services as Record<string, any>).showMessage?.(`No session in this project yet — ${key || '/sessions'} shows every session`);
              }
              host.notify();
            }, () => { /* a read; the next opening of the picker says it */ });
          }
          // Exit «arming» by Esc: 0 — not armed; else ms when the first Esc was pressed.
          // A second Esc within the window closes the chat; any other key disarms.
          const [escArmAt, setEscArmAt] = ui.useState(0);
          const escTimer = ui.useRef<ReturnType<typeof setTimeout> | null>(null);
          // y/n pause on a writing operation (write-flag tool → agentChat →
          // confirmWrite): while the promise hangs, input pauses and a confirmation
          // block renders. `conv.confirm` holds { name, args, resolve } — read by the
          // input-handler (always current); the snapshot's `pendingConfirm` is what the
          // render draws.
          // `ask_user`: the same kind of pause, but the person picks among options.
          // `conv.question` is what the input handler steps key by key (always current);
          // the snapshot's `pendingQuestion` is what the render draws.
          // The field's draft, as the session keeps it: a /command or !command being run
          // is not a draft (it was "/clear" itself); a non-zero bang-level field has no
          // leading `!`/`!!` left to catch by that regex, so its own flag is checked too.
          const fieldDraft = (): string => ((bangLevelRef.current || /^\s*[/!]/.test(inputRef.current)) ? '' : inputRef.current);
          // The draft is the session's, as a save keeps it: a short pause after the last
          // keystroke sends what the field holds, so a restart restores it.
          ui.useEffect(() => {
            const held = convRef.current;
            if (!held) return;
            const timer = setTimeout(() => { void held.setDraft(fieldDraft()); }, 150);
            return () => clearTimeout(timer);
          }, [input, bangLevel]);
          markSeenRef.current = () => { void convRef.current?.markSeen(); };
          // Whether the screen shows this conversation's END right now — the chat is open
          // and no picker, pager, panel or watch stands in the list's place — and the
          // brain's claim of it (`show`'s `end`): what lands while the end is on screen is
          // seen AT its landing; what lands behind a cover or a closed chat stays unread
          // until the screen shows it again. Re-said when the claim flips and whenever the
          // drawn conversation changes (an adoption claims its end before the covers are
          // known).
          const endClaimedRef = ui.useRef<{ id: string; end: boolean } | null>(null);
          ui.useEffect(() => {
            const end = openRef.current && !pickerRef.current && !deskRef.current && !pagerRef.current && !panelRef.current && !watchRef.current;
            const id = convRef.current?.id ?? '';
            const held = endClaimedRef.current;
            if (held && held.id === id && held.end === end) return;
            endClaimedRef.current = { id, end };
            void convRef.current?.show({ end });
          });
          // The watch (ask-children-spec.md (watching a child)): the chat keeps drawing the session, and
          // draws `node`'s rows in the list's place. The child is not on the read side as a
          // conversation: its `ChildDraw` rides the session's push, and a node that leaves
          // the carrier is looked up in the brain's ended list for the verdict it ended in.
          const setWatch = (next: Watching | null) => { watchRef.current = next; setWatching(next); };
          ui.useEffect(() => {
            const w = watchRef.current;
            if (!w || w.ended !== null) return;
            const child = convRef.current?.child(w.node);
            if (child) return;
            let live = true;
            void target().childListing().then((data) => {
              if (!live) return;
              const cur = watchRef.current;
              if (!cur || cur.node !== w.node || cur.ended !== null) return;
              const ended = data?.ended.find((e) => (e.node !== undefined ? e.node === cur.node : e.label === cur.label)) ?? null;
              // The end record words how the child ended; the person's stop is the
              // fallback for a node that leaves the tree with no record of its own.
              setWatch({ ...cur, ended: ended ? endedWord({ outcome: ended.outcome }, null) : cur.stopped ? endedWord({ outcome: 'stopped' }, null) : endedWord(null, null), ask: false });
              host.notify();
            }, () => { /* the next push asks again */ });
            return () => { live = false; };
          }, [snap.version]);
          // The watch follows its node in the tree: a task that ends hands its children
          // up, and the breadcrumb is the node's own path then, not the one it opened on.
          // An answer that lands while the watch is open is read here.
          ui.useEffect(() => {
            const w = watchRef.current;
            if (!w) return;
            const node = snap.tree.find((n) => n.key === w.node);
            if (!node) return;
            const path = treePathOf(snap.tree, w.node);
            if (path.length && (node.label !== w.label || path.join('\u0000') !== w.path.join('\u0000'))) {
              setWatch({ ...w, label: node.label, path });
            }
            if (w.ended === null && node.answered) void target().answerSeen(w.node);
          }, [snap.version, snap.tree]);
          // A watched node's state line carries its spent seconds, so the watch redraws on a
          // tick while it lives: the timer clears when the watch ends, the node ends, the
          // session changes (the watch is dropped there) and the component unmounts.
          ui.useEffect(() => {
            if (!watching || watching.ended !== null) return;
            const t = setInterval(() => host.notify(), 600);
            (t as { unref?: () => void }).unref?.();
            return () => clearInterval(t);
          }, [watching?.node ?? null, watching?.ended ?? null]);
          // A background shell opened: its output as a console block in the pager, growing
          // while the job prints (the pager asks the brain again on a tick). Opening it reads it.
          const openJobView = (name: string) => {
            if (watchRef.current) endWatch();
            void target().jobOutput(name).then((out) => {
              if (!out) return;
              jobPagerRef.current = { name, output: out };
              setPager(JOB_PAGER_ID);
              host.notify();
            }, (e) => { setError(redactSecrets((e as Error).message)); host.notify(); });
          };
          const startWatch = (node: string, label: string, path: string[]) => {
            if (watchRef.current) endWatch();
            const state: Watching = { node, label, path, ended: null, finalRows: null, ask: false, stopped: false };
            watchLastRows.current = null;
            watchRef.current = state;
            setWatch(state);
            setWatchFolds(allFolded());
            setPager(null);
            // A later answer of the node is read here: its row stops saying `answered`.
            void client.answerSeen(convId(), node);
            host.notify();
          };
          // Ends the watch. `stepBack`: the person's Esc, which lands in the field and counts
          // the session's end as seen.
          const endWatch = (stepBack = false) => {
            const w = watchRef.current;
            if (!w) return;
            watchToEndRef.current = null;
            setWatch(null);
            // A request the watch drew is drawn by the session's view from here on: the guard
            // sees none in between, so the block arms afresh.
            askGuard.current.show(null);
            if (stepBack) markSeenRef.current();
            host.notify();
          };
          // The session's own y/n or question ends the watch, takes the keys with the 600 ms
          // pause an own request over a holder has, and counts the session's end seen.
          // The y/n draws at once and is armed here; the question's window starts when its
          // block draws and takes the keys.
          const endWatchForOwnAsk = () => {
            endWatch();
            ownSeenRef.current = snap.pendingConfirm;
            ownArmedAt.current = snap.pendingConfirm ? askClock.now() : null;
            questionSeenRef.current = snap.pendingQuestion;
            questionOverHolder.current = !!snap.pendingQuestion;
            questionArmedAt.current = null;
            // As the pager's close: the session's end is on screen.
            markSeenRef.current();
          };
          // The notes mode, the folds and the place of a conversation the chat shows: its
          // remembered ones when it left them (`leave`), else a conversation's start —
          // the config's notes mode, everything folded and the end. The pager is closed
          // either way. `of` is the SESSION's own id, for a session the brain took back
          // live and one read from its file alike.
          const restoreView = (of?: string) => {
            pendingPlace.current = null;
            const entry = of ? { id: of, m: viewMemory.current.get(of) } : undefined;
            if (entry?.m) {
              setNotes(entry.m.notes);
              setFolds(recalledFolds(entry.m));
              // The place is handed to the list, never counted here: the rows drawn now
              // are still the conversation being left's, and a row of them says nothing
              // about where this session's rows lie. The render that draws this session's
              // rows resolves it (below).
              if (entry.m.place) pendingPlace.current = { of: entry.id, place: entry.m.place };
              else toEndRef.current?.(); // left at its end: the list opens at its end
            } else {
              setNotes(configNotes()); // its own answer to how the steps are drawn
              setFolds(allFolded()); // and the exceptions pointed into a conversation that is gone
              toEndRef.current?.(); // a conversation's start is its end
            }
            setPager(null);
          };
          // The remembered place, applied once the session it belongs to has drawn its own
          // rows: the anchor is resolved over the rows this render draws (`drawn`), laid out
          // with the folds the render just restored, and taken once — the list's own scroll
          // goes on from there.
          ui.useEffect(() => {
            const want = pendingPlace.current;
            if (!want || want.of !== convId()) return;
            // A draw that has not answered this session's rows yet (a file-read session's
            // snapshot comes after the switch) is no place to count a row over.
            if (!drawn().some((m) => m.role !== 'system')) return;
            pendingPlace.current = null;
            askScroll(anchorRow(drawn(), rowOpts(foldsRef.current), want.place));
          }, [messages, folds]);
          // The `/diff` panel's own place, per session (`src/assistant/view-memory.ts`):
          // the cursor, the folds and the review marks belong to the conversation on
          // screen and reach no other — remembered when a session is left and applied
          // when one comes on screen. `restoreDiffView` reads one session's own entry
          // (a session this chat has not seen holds none, and gets the fresh default —
          // its cursor on the first row the first walk draws); `resetDiffView` is the
          // fresh default itself, for a conversation that starts new.
          const diffViewState = (): DiffViewState => ({
            cursor: diffCursorRef.current,
            folded: [...diffCollapsedRef.current],
            reviewed: [...diffReviewedRef.current],
            single: diffSingleRef.current,
          });
          const applyDiffView = (d: DiffViewState) => {
            diffCursorRef.current = d.cursor; setDiffCursor(d.cursor);
            const folded = new Set(d.folded); diffCollapsedRef.current = folded; setDiffCollapsed(folded);
            const reviewed = new Set(d.reviewed); diffReviewedRef.current = reviewed; setDiffReviewed(reviewed);
            diffSingleRef.current = d.single; setDiffSingle(d.single);
            // The move counter tells the scroll-into-view carry that the cursor RESTORED:
            // its row comes under the eye however the panel was left.
            setDiffScrollNonce((n: number) => n + 1);
          };
          const restoreDiffView = (of: string) => { applyDiffView(viewMemory.current.get(of)?.diff ?? emptyDiffView()); };
          const resetDiffView = () => { applyDiffView(emptyDiffView()); };
          // The chat's half of opening a saved session.
          // `of` is the session's own id: every switch to another session names it —
          // taken back live or read from its file — so its remembered view (folds, notes
          // mode, place, caret, and the diff panel's own place) comes back with it. No
          // `of` is a session's start: a fresh conversation, or `/resume` of the session
          // already on screen.
          const applySessionView = (s: { draft?: string }, of?: string) => {
            restoreView(of);
            if (of !== undefined) restoreDiffView(of);
            dropPanel();
            histAt.current = null;
            setBangLevel(0); // the level is never saved — a restored draft is plain text
            setField(s.draft ?? '');
            // The caret goes back only into the draft it was in: one that grew while the
            // conversation was away has the caret at its end, as any restored draft has.
            const caret = of ? viewMemory.current.get(of)?.caret : null;
            if (caret && caret.text === s.draft) setCursor(caret.at);
          };
          // ── Esc-exit logic (double Esc) ─────────────────────────────────────────
          // The arm is read from a ref as well as the state: the second Esc of a pair
          // may arrive before the render that carries the first, and a key pair must
          // not need a frame between its presses.
          const escArmRef = ui.useRef(0);
          const armEsc = () => {
            if (escTimer.current) clearTimeout(escTimer.current);
            escArmRef.current = Date.now();
            setEscArmAt(escArmRef.current);
            // Self-disarm: if after the first Esc nothing is pressed for a while, the
            // arm fades so a stray Esc later does not eject from the chat unintentionally.
            escTimer.current = setTimeout(() => { escArmRef.current = 0; setEscArmAt(0); escTimer.current = null; host.notify(); }, 3200);
          };
          const disarmEsc = () => {
            if (escTimer.current) { clearTimeout(escTimer.current); escTimer.current = null; }
            escArmRef.current = 0;
            setEscArmAt(0);
          };
          const escArmedNow = () => escArmRef.current > 0 && (Date.now() - escArmRef.current) < 3200;
          const escArmed = escArmedNow();

          // What the person's screens show now, as the plugins describe it
          // (src/assistant/screen-context.ts). Read fresh for every request — every
          // round of a turn — and never kept in the session.
          const screenNow = (): ContextItem[] => {
            try { return (host.services as { chatContext?: () => ContextItem[] }).chatContext?.() ?? []; } catch { return []; }
          };
          // Said once per launch, before the project note: the app's start directory —
          // the one the shell captures, not the one the shell ended up in — was outside
          // every configured root, so the first one took over. A TOAST (`showMessage`),
          // not a note: a continued session that starts outside the roots every time it
          // is opened — restarted daily, say — would otherwise gain one more permanent
          // row and journal line per launch, forever; the toast is seen and gone, never
          // part of what a save keeps.
          const startNoteSaid = ui.useRef(false);
          ui.useEffect(() => {
            if (startNoteSaid.current || snap.shellStart === undefined) return;
            startNoteSaid.current = true;
            // One toast line shows one message: the note is said past the launch's own
            // continuations (the start-up continue greets in the same slot), so the
            // note is the toast the person is left with — every launch, continued or not.
            const timer = setTimeout(() => {
              const note = startNote(host.config as Record<string, unknown>, snap.shellStart);
              if (note) (host.services as Record<string, any>).showMessage?.(note);
            }, 0);
            return () => clearTimeout(timer);
          }, [snap.shellStart]);
          // The memory an older host kept in one list moves into the global workspace once
          // (src/assistant/memory-store.ts), and the person is told — what was one list for
          // every project is every project's now, and some of it may belong to one project
          // only. The moved facts are the host's only as part of the first start
          // (src/assistant/memory-trust.ts): a memory.json that turns up after it is a file
          // a command could have written, and its facts wait for the person.
          const memoryMigrated = ui.useRef(false);
          ui.useEffect(() => {
            if (memoryMigrated.current || !convRef.current) return;
            memoryMigrated.current = true;
            try {
              const firstLook = firstStartPending();
              const { moved } = migrateMemoryJson(memoryFilePath(host.config), workspaceFor(host.config, null, 'global'));
              if (firstLook) firstStart(workspaceRoot(host.config));
              if (moved) {
                void convRef.current.note(`Moved ${moved} ${moved === 1 ? 'memory' : 'memories'} from ${tildePath(memoryFilePath(host.config))} into the global workspace, as files — ${moved === 1 ? 'it is' : 'they are'} every project's now. /memory lists them; ask the assistant to move one that belongs to a single project into it.${firstLook ? '' : ` ${moved === 1 ? 'It is' : 'They are'} not sent until you accept ${moved === 1 ? 'it' : 'them'}: /memory accept.`}`);
                host.notify();
              }
            } catch (e) { (host.services as Record<string, any>).pushLog?.(`[memory] moving memory.json failed: ${(e as Error).message}`); }
          }, [snap.version]);

          // A brain this client cannot reach refuses the person's work. The standing line
          // already says it in the contract's words (drawn above), so the refusal is one
          // line: the message stays in the field and no local turn is ever started.
          const refusedGone = (): boolean => brainLostLine(client.connection) !== null;
          // What an answer the brain did not take says, quietly and near the answer: the ask
          // was settled by another hand, the verb refused it — or the reply died with the
          // connection, in which case the truth is that NOTHING is known (the brain may have
          // applied the answer with only its reply dead). The line repeats the reply — the
          // client never invents an outcome, and nothing is sent twice.
          const answerFate = (fate: AnswerOutcome): string | null =>
            fate.ok === 'applied' ? null
              : fate.ok === 'stale' ? 'That answer arrived after the ask was settled — nothing was sent twice.'
                : fate.ok === 'lost' ? 'The brain did not say whether that answer was taken — the reply died with the connection.'
                  : `That answer was not taken: ${fate.error}`;
          // The fate drawn on one surface: it stands beside the list while that surface
          // holds the ask it names, or none at all — a NEW ask clears it (a fate line never
          // stands beside one), as an applied answer does.
          const fateOn = (node: string, openAskId: string | undefined): string | null => {
            const f = fateRef.current;
            if (!f || f.node !== node) return null;
            if (openAskId && openAskId !== f.askId) { fateRef.current = null; return null; }
            return f.text;
          };
          // A reply is written only where the answer was given: the chat's own list for the
          // conversation's key, the watch panel of the node a scoped answer settled — and
          // keyed to the ask the answer named.
          const answered = (node: string, askId: string | undefined, call: Promise<AnswerOutcome>): void => {
            void call.then((fate) => {
              if (fate.ok === 'applied') {
                if (fateRef.current?.node === node) { fateRef.current = null; host.notify(); }
                return;
              }
              const text = answerFate(fate);
              if (!text) return;
              fateRef.current = { node, ...(askId ? { askId } : {}), text: redactSecrets(text) };
              host.notify();
            }, () => { /* a frame that never left is the standing line's matter, not an answer's fate */ });
          };
          // The brain writes a session (the write a turn's end coalesces, asked for at
          // once). A refusal is the log's, never a line in the person's field: the save is
          // the chat's bookkeeping, and a fork the write made is the brain's own row. The
          // id is captured at the call, so the write names the session whose key was
          // pressed, whatever the screen shows when it lands.
          const persist = (id: string): void => {
            // The save writes the field as it is now: send it first when it is this screen's.
            if (id === convId()) void client.setDraft(id, fieldDraft());
            void client.persist(id).then((fate) => {
              if ('refused' in fate) (host.services as Record<string, any>).pushLog?.(`[session] not saved: ${fate.refused}`);
            }, () => { /* the brain is gone; its standing line says so */ });
          };
          // A message: the field's text, or the text a caller brings (the host's ask
          // after a `!!command`, `/log`, a queued message); the client starts the turn on
          // the brain and answers as it is accepted. The field goes as the turn starts,
          // the person's line and a caller's alike, while a follow-up from outside
          // (`fromInbox`/`hostAsk`) leaves whatever is being typed.
          const send = (text: string | null = null, opts: SendOptions = {}) => {
            if (refusedGone()) return Promise.resolve(false);
            const fromField = text === null;
            const asked = text ?? inputRef.current;
            if (fromField) {
              histAt.current = null;
              histShown.current = '';
            }
            if (fromField || (!opts.fromInbox && !opts.hostAsk)) {
              setInput(''); inputRef.current = ''; setCursor(0);
            }
            setError(null);
            disarmEsc();
            const held = convRef.current;
            if (!held) return Promise.resolve(false);
            startTicker();
            return held.send(asked, opts).then((ok) => ok === true, () => false);
          };
          // A verb the brain client refuses — a chat off a daemon that cannot carry it
          // says so in the field's place, never in silence.
          const refused = (e: unknown): void => {
            setError(e instanceof Error ? e.message : String(e));
            host.notify();
          };
          // Tick the indicator every 120ms: spinner frame + tenths of a second of
          // whatever is running now (`conv.segmentStartedAt`), not of the whole turn.
          const startTicker = () => {
            if (tickRef.current) clearInterval(tickRef.current);
            tickRef.current = setInterval(() => setElapsedMs(Date.now() - (convRef.current?.segmentStartedAt ?? Date.now())), 120);
          };
          // A run's edges, read off the pushed snapshot: a `!`/`!!`/slash command takes
          // the field the moment it starts (it is in ↑ already), and a run's end stops
          // the clock, refreshes the diff panel and hands a failed turn's queue back.
          const prevBusyRef = ui.useRef(snap.busy);
          ui.useEffect(() => {
            const before = prevBusyRef.current;
            const now = snap.busy;
            prevBusyRef.current = now;
            if (now !== null && before === null) {
              if (now === 'shell' || now === 'interactive' || now === 'command') {
                setField('');
                setError(null);
                setBangLevel(0);
              }
              startTicker();
              disarmEsc();
            }
            if (now === null && before !== null) {
              if (tickRef.current) { clearInterval(tickRef.current); tickRef.current = null; }
              refreshDiff();
              setElapsedMs(snap.lastEnd && snap.lastEnd.kind !== 'turn' ? snap.lastEnd.ms : 0);
              if (snap.lastEnd?.outcome === 'failed' && (before === 'turn' || before === 'command')) restoreQueue();
            }
          }, [snap.busy, snap.lastEnd]);
          // A failure the brain said: the field's error line, once per notice. A session
          // adopted with an older notice of its own does not flash it.
          const noticeSeenRef = ui.useRef<{ id: string; seq: number }>({ id: convId(), seq: snap.notice?.seq ?? 0 });
          ui.useEffect(() => {
            const said = snap.notice;
            const seen = noticeSeenRef.current;
            const sameSession = seen.id === convId();
            if (!said) { noticeSeenRef.current = { id: convId(), seq: 0 }; return; }
            noticeSeenRef.current = { id: convId(), seq: said.seq };
            if (!sameSession || said.seq === seen.seq) return;
            setError(redactSecrets(said.text));
            host.notify();
          }, [snap.notice, snap.id]);
          // ── `/diff` ──────────────────────────────────────────────────────────────
          // The one tree the panel reads: the repository the shell stands in — its git
          // top at or above the shell's directory, the whole working tree as `git status`
          // shows it from wherever in it the shell is. Outside git there is nothing to
          // diff, and the panel says so. A move (`!cd`, `/cd`, a tool's own) changes the
          // scope on the next walk.
          const diffScope = (): string | null => { const cwd = cwdNow(); return cwd === undefined ? null : diffScopeOf(cwd); };
          // One walk of the tree. A walk that is still running takes no second one: the
          // request is remembered and made when it ends, so a burst of events costs one
          // read. An answer from a walk the panel has moved past — closed, or a newer walk
          // started — is dropped.
          const diffWalked = ui.useRef(0);
          const diffBusy = ui.useRef(false);
          const diffAgain = ui.useRef(false);
          const diffTimer = ui.useRef<ReturnType<typeof setTimeout> | null>(null);
          const walkDiff = async () => {
            if (diffBusy.current) { diffAgain.current = true; return; }
            // A directory the brain has not named yet is no walk at all: the check stands
            // before the busy flag, so a refused walk leaves no latch behind (`diffAgain`
            // is only ever set while a walk exists to clear it).
            const scope = diffScope();
            if (scope === null) { setDiffLoading(false); return; }
            diffBusy.current = true;
            const seq = ++diffWalked.current;
            if (!diffLoadedRef.current) setDiffLoading(true);
            try {
              // The walk reads the person's choices at walk time — the source and
              // the base map above — so a picker's choice is just another walk.
              // `last turn` is no git walk at all: what the write tools reported
              // IS the source (`src/assistant/turn-diff.ts`), matched against the
              // walk's own tops.
              const source = diffSourceRef.current;
              const { sections: raw, gitless, failed } = source === 'turn'
                ? { sections: lastTurnChanges(snap.messages as ChatMsg[], await gitTops(scope)), gitless: false, failed: false }
                : await workingTreeDiff([scope], { base: (top) => diffBaseRef.current.get(top), mode: source });
              if (seq !== diffWalked.current || !diffOpenRef.current) return;
              // A diff is text a token may sit in — a config, a script, a log — so it is
              // redacted before it reaches the state the panel draws from.
              const sections = redactDeep(raw);
              // Where the cursor rests is re-found on every walk: the same pair while the
              // walk still draws it, the file's row when only its hunk went, and nothing at
              // all when the file itself is gone. The first walk of an open panel — nothing
              // to re-find — puts it on the first file's row. A source switch is the one
              // walk with its own rule (`diffCarryRef`): its file where the new source has
              // it, the first item of the new source where it does not.
              const at = diffCursorRef.current;
              const items = diffPanelItems(sections, diffCollapsedRef.current);
              const carried = diffCarryRef.current;
              if (carried) diffCarryRef.current = false;
              const first = diffFirstItem(items);
              const cursor = at === null
                ? (diffLoadedRef.current ? (carried ? first : null) : first)
                : items.some((it) => it.fileKey === at.fileKey && it.hunk === at.hunk) ? at
                : items.some((it) => it.fileKey === at.fileKey && it.hunk === -1) ? { fileKey: at.fileKey, hunk: -1 }
                : (carried ? first : null);
              diffSectionsRef.current = sections;
              setDiffSections(sections);
              setDiffGitless(gitless);
              setDiffFailed(failed);
              if (cursor !== at) { diffCursorRef.current = cursor; setDiffCursor(cursor); }
              diffLoadedRef.current = true;
              setDiffLoading(false);
            } catch (e) {
              if (seq === diffWalked.current) setDiffLoading(false);
              (host.services as Record<string, any>).pushLog?.(`[diff] ${(e as Error).message}`);
            } finally {
              diffBusy.current = false;
              // A request remembered while the panel was open is not made once it closed.
              if (diffAgain.current) { diffAgain.current = false; if (diffOpenRef.current) void walkDiff(); }
              host.notify();
            }
          };
          // A refresh waits for the tree to settle: a turn's rounds and a command's writes
          // come in bursts, and each round should cost one read, not one per key.
          const refreshDiff = () => {
            if (!diffOpenRef.current) return;
            if (diffTimer.current) clearTimeout(diffTimer.current);
            diffTimer.current = setTimeout(() => { diffTimer.current = null; void walkDiff(); }, 300);
          };
          const closeDiff = () => {
            if (!diffOpenRef.current) return;
            diffOpenRef.current = false;
            diffShownRef.current = false;
            diffFullRef.current = false;
            setDiffFullState(false);
            setDiffOpenState(false);
            setDiffLoading(false);
            if (diffTimer.current) { clearTimeout(diffTimer.current); diffTimer.current = null; }
            // The tree a closed panel showed is not the tree the next one opens on (a session
            // switch changes the shell's directory, and the scope with it): it goes with the
            // panel, and the walk the next open starts says `reading the working tree…` until
            // it lands. The folds stay — a file the person folded stays folded where they put it.
            diffSectionsRef.current = [];
            setDiffSections([]);
            setDiffGitless(false);
            setDiffFailed(false);
            diffCursorRef.current = null;
            setDiffCursor(null);
            // What a walk in flight answers is dropped: the panel was closed under it.
            diffWalked.current++;
            host.notify();
          };
          const openDiff = () => {
            if (diffOpenRef.current) return;
            if (cwdNow() === undefined) { setError("the shell's directory is not known yet — the brain has not answered"); host.notify(); return; }
            diffOpenRef.current = true;
            setDiffOpenState(true);
            // The rows are read at once; `loading` covers the wait — the walk runs git
            // and takes a moment, and a walk a closed panel left in flight answers
            // nothing, so the wait is the remembered walk's, not this one's. Without it
            // a reopened panel over an empty list would claim the tree is clean.
            diffLoadedRef.current = false;
            setDiffLoading(true);
            void walkDiff();
            host.notify();
          };
          const toggleDiff = () => (diffOpenRef.current ? closeDiff() : openDiff());
          // Where the cursor rests next: ONE walk over the rows it rests on (a file's row,
          // then one per hunk start), moved by Task 1's helpers from where it is.
          const setDiffCursorTo = (cursor: DiffCursor | null) => {
            if (cursor === diffCursorRef.current) return;
            diffCursorRef.current = cursor;
            setDiffCursor(cursor);
            host.notify();
          };
          // ↑/↓ walk the file rows and ]/[ the hunk starts, over the items `diffPanelItems`
          // answers — the rows of interest in the order the panel draws them. A move past
          // either end stays put.
          const moveDiffCursor = (kind: 'file' | 'hunk', step: number) => {
            const items = diffPanelItems(diffSectionsRef.current, diffCollapsedRef.current);
            setDiffCursorTo(kind === 'file' ? diffFileMove(items, diffCursorRef.current, step) : diffHunkMove(items, diffCursorRef.current, step));
          };
          // A click on a file's block folds it — the fold a person reaches for without
          // knowing a key — and puts the cursor on that file, so ↑/↓ walk on from where
          // they are looking.
          const foldDiffFile = (key: string) => {
            setDiffCursorTo({ fileKey: key, hunk: -1 });
            const next = new Set(diffCollapsedRef.current);
            if (next.has(key)) next.delete(key); else next.add(key);
            diffCollapsedRef.current = next;
            setDiffCollapsed(next);
            host.notify();
          };
          // ⏎ folds the file the cursor is on, or opens it again.
          const toggleDiffFile = () => {
            const at = diffCursorRef.current;
            if (at) foldDiffFile(at.fileKey);
          };
          // `m` marks the file the cursor rests in reviewed — its file row or one of its
          // hunks, the mark's scope is the FILE. The mark takes the fold with it: the
          // hunks leave the rows and the cursor steps to the next file row
          // (`diffFileMove`, clamped at the end). The mark is what was reviewed and the
          // fold is display — `foldDiffFile` (⏎, a click) takes no mark away. `m` on a
          // marked file takes both back and leaves the cursor where it rests: the person
          // is on that file.
          const markDiffReviewed = () => {
            const at = diffCursorRef.current;
            if (!at) return;
            const marking = !diffReviewedRef.current.has(at.fileKey);
            const reviewed = new Set(diffReviewedRef.current);
            if (marking) reviewed.add(at.fileKey); else reviewed.delete(at.fileKey);
            diffReviewedRef.current = reviewed;
            setDiffReviewed(reviewed);
            const folded = new Set(diffCollapsedRef.current);
            if (marking) folded.add(at.fileKey); else folded.delete(at.fileKey);
            diffCollapsedRef.current = folded;
            setDiffCollapsed(folded);
            if (marking) {
              // The cursor may rest in the marked file's hunks, which the fold takes
              // away: the step is from the file's own row either way.
              const items = diffPanelItems(diffSectionsRef.current, folded);
              setDiffCursorTo(diffFileMove(items, { fileKey: at.fileKey, hunk: -1 }, 1));
            }
            host.notify();
          };
          // `s` swaps the whole list for the cursor's file alone (`diffSinglePatch`).
          // The cursor keeps its file and takes its file's row — or the first item's
          // file when it has none — so the toggle is a cursor move and the carry
          // scrolls that row into view whether the one-file view opens or closes.
          const toggleDiffSingle = () => {
            const at = diffCursorRef.current;
            const items = diffPanelItems(diffSectionsRef.current, diffCollapsedRef.current);
            setDiffCursorTo(at ? { fileKey: at.fileKey, hunk: -1 } : diffFirstItem(items));
            diffSingleRef.current = !diffSingleRef.current;
            setDiffSingle(diffSingleRef.current);
            setDiffScrollNonce((n: number) => n + 1);
            host.notify();
          };
          // `f` grows the panel over the chat's whole area and back (`diffFullscreen`).
          // The fullscreen holds the viewer's keys whatever the draft holds; the toggle
          // itself never touches the draft.
          const toggleDiffFull = () => {
            if (!diffOpenRef.current) return;
            diffFullRef.current = !diffFullRef.current;
            setDiffFullState(diffFullRef.current);
            host.notify();
          };
          // A panel the layout gave no rows is open and invisible: a chat docked beside a
          // plugin has the field's strip and nothing left over, and a terminal too small
          // for either shape leaves none. Say what would give it room, once, when the
          // panel is asked for — and with the chat open, since a collapsed chat draws no
          // panel for another reason and the way out is its own key.
          ui.useEffect(() => {
            if (!diffOpen || !open || diffShownRef.current) return;
            // Said in the chat, not as a toast: a chat with the whole terminal covers the
            // line a toast is drawn on, so it would answer `/diff` with nothing. The
            // terminal is the chat's only where nothing sits on the plugin's side (the
            // give-way rule), so the way out names the condition, not the mode alone.
            void target().note(layout === 'panel'
              ? 'no room for the diff panel here — /mode full with no plugin\'s screen up'
              : 'the terminal is too small for the diff panel');
          }, [diffOpen, open, layout]);
          // A tree that changes while the panel is open is read again: once a second, so a
          // write lands in the panel as it happens, and after every round of a turn.
          // A panel nobody can see costs no git call: collapsed where it is a panel or
          // closed where it has the terminal, the chat is not drawn and the interval rests. The 300 ms refresh a
          // turn's events ask for still keeps it warm, and opening or expanding the chat
          // starts the interval again.
          ui.useEffect(() => {
            if (!diffOpen || !open) return;
            const t = setInterval(() => refreshDiff(), 1000);
            (t as unknown as { unref?: () => void }).unref?.();
            return () => clearInterval(t);
          }, [diffOpen, open]);
          // The debounce is not an effect's: it must not fire into a component that is gone.
          ui.useEffect(() => () => { if (diffTimer.current) { clearTimeout(diffTimer.current); diffTimer.current = null; } }, []);
          // A new segment on the status line: its seconds start from 0; and a round that
          // just ended may have written to the tree the panel draws.
          ui.useEffect(() => { setElapsedMs(0); refreshDiff(); }, [snap.segmentStartedAt]);
          // The live tree moved: the work strip's rows and the job list are read again. The
          // key is the drawn tree, so a push that changed nothing else costs no read.
          const treeKey = JSON.stringify(snap.tree);
          ui.useEffect(() => { setAskTick((t) => t + 1); refreshJobs(); refreshChildren(); }, [treeKey]);
          // The session's own y/n ends a watch and takes the pager and `/context` with it:
          // nothing else may stand where the person must answer.
          const prevConfirm = ui.useRef(snap.pendingConfirm);
          ui.useEffect(() => {
            const moved = snap.pendingConfirm !== prevConfirm.current;
            prevConfirm.current = snap.pendingConfirm;
            if (!moved || !snap.pendingConfirm) return;
            if (watchRef.current) endWatchForOwnAsk();
            // The settings file's y/n closes neither a pager nor `/context`: the change
            // is not the conversation's own work and waits behind what the person reads.
            if (snap.pendingConfirm.name === 'config') return;
            if (contextOpenRef.current) setContextOpen(false);
            if (pagerRef.current) setPager(null);
          }, [snap.pendingConfirm]);
          // A question is answered in the conversation: a pager over it closes.
          const prevQuestion = ui.useRef(snap.pendingQuestion);
          ui.useEffect(() => {
            const moved = snap.pendingQuestion !== prevQuestion.current;
            prevQuestion.current = snap.pendingQuestion;
            if (!moved || !snap.pendingQuestion) return;
            if (pagerRef.current) setPager(null);
            if (watchRef.current) endWatchForOwnAsk();
          }, [snap.pendingQuestion]);

          // `!command` / `!!command`: refused while anything runs, and said how to use when empty
          // (the chat's own words). `!` and `!cmd &` run on the brain (`client.shell`); `!!`
          // hands the TERMINAL to the program, with the brain's directory and environment
          // (`shellEnv`) and its recording uploaded as data (`recordInteractive`).
          const runShellCommand = (cmd: string, interactive = false): void => {
            // The name the `!!` run keeps: its terminal drives the client's own pair
            // (`shellEnv` / `recordInteractive`, `src/runtime/chat-target.ts`) at the
            // terminal's own pace — no one verb to drop — so its completion is keyed like
            // a one-off call, and is the one hand-guard left in this chat. A plain `!`
            // never needs the name: its answer is the target's.
            const id = convId();
            // The gate is the READ side, never a local conversation: `snap.busy` is what the
            // brain pushed, and a brain that is gone refuses instead of running anything here.
            if (client.connection !== 'up') { setError(brainLostLine(client.connection) ?? 'the brain is gone'); return; }
            if (snap.busy !== null && (interactive || backgroundCommand(cmd) === null)) { setError('an answer or a command is still running — wait, or stop it with Esc'); return; }
            if (!cmd) { setError(interactive ? '!! runs an interactive program with the terminal — e.g. !!git add -p' : '! runs a shell command — e.g. !git status'); return; }
            // A refused terminal run gives the command back to an UNTOUCHED field (the person
            // typed nothing since it left); anything typed meanwhile is theirs and stays.
            // Both of its callers have kept the screen first, so the field it puts back is
            // the one it took the command from.
            const restore = (level: 1 | 2): void => {
              if (inputRef.current !== '' || bangLevelRef.current !== 0) return;
              setField(cmd);
              setBangLevel(level);
            };
            // A trailing `&` starts a background shell: the field is free at once. A start the
            // brain refuses keeps the typed line, as a foreground refusal does.
            const background = interactive ? null : backgroundCommand(cmd);
            if (background !== null) {
              void target().shell(cmd, { background: true }).then((fate) => {
                // The answer belongs to the conversation that ASKED: the drop rule takes it
                // out when a /resume in between left another session's field in front —
                // this refusal is not its.
                if (fate === null) return;
                if ('refused' in fate) { setError(fate.refused); return; }
                setField(''); setError(null); setBangLevel(0);
                refreshJobs();
              });
              return;
            }
            if (interactive) {
              // The terminal is the program's from here; the brain holds the conversation busy
              // from `interactiveStart` until the recording lands. The terminal caps what it
              // uploads by the CLIENT's `shell.maxChars`; the brain re-caps with its own and
              // that copy is the model's — configs may diverge.
              setField(''); setError(null); setBangLevel(0);
              const svc = host.services as { suspend?: <T>(fn: () => T | Promise<T>) => Promise<T>; interactive?: InteractiveDeps };
              void runTerminalInteractive(client, id, cmd, {
                maxChars: shellLimits(host.config as { shell?: unknown }).maxChars,
                suspend: svc.suspend ?? (async (fn) => fn()),
                ...(svc.interactive ? { deps: svc.interactive } : {}),
              }).then((fate) => {
                if ((convRef.current?.id ?? '') !== id) return;
                if ('refused' in fate) { restore(2); setError(fate.refused); host.notify(); return; }
                refreshJobs();
              });
              return;
            }
            void target().shell(cmd).then((fate) => {
              if (fate === null) return;
              if ('refused' in fate) { restore(1); setError(fate.refused); host.notify(); }
            });
          };

          // ── in-chat commands ── `/context` says how full the model's context is,
          // `/compact` replaces the history with a summary (a one-shot non-streaming
          // call), `/clear` starts over. There is no `/refresh-context`: the system
          // prompt is assembled anew for every message, so there was nothing to refresh.

          const compactNow = (): void => {
            void target().compact().then((fate) => {
              // The answer belongs to the conversation that asked: the drop rule.
              if (fate === null) return;
              if ('refused' in fate) { setError(redactSecrets(fate.refused)); host.notify(); }
            }, () => { /* a lost brain says so in its own line */ });
          };

          // ── Attaching an image ── a dropped or pasted path, `/image`, Ctrl+V. What the
          // person attaches goes into the field as a token, `[Image #N]`; a refusal says
          // why — in the brain's own words — and nothing is attached or lost: never a file
          // shrunk or dropped quietly, never the person's own words overwritten.
          type ImagesRead = { images: false; error: string } | { images: true; paths: string[] };
          // The pre-read keeps ONLY the image-vs-text discrimination: a pasted path that is
          // not an image stays typed text. Every refusal a real image can earn — too big,
          // a decode failure, images off — is the BRAIN's alone (`attachImage` reads the
          // file and answers), in its own words: one owner for the policy.
          const readImages = (paths: string[]): ImagesRead => {
            const cwd = cwdNow();
            // A relative path is resolved against the brain's shell directory; before it
            // answers there is nothing to resolve against, and the paste stays text.
            if (cwd === undefined) return { images: false, error: "the shell's directory is not known yet — the brain has not answered" };
            const lim = imageLimits(host.config.ai);
            const probed = paths.map((p) => loadImageFile(p, cwd, lim.maxBytes));
            // A file that is not there, or not an image: these are not images being
            // attached — a paste of them is text, `/image` names the first. A file too big
            // to load IS one (it sniffed as an image): the brain refuses it, with the
            // words that own the policy.
            const other = probed.find((l) => !l.ok && l.reason !== 'too-big');
            if (other && !other.ok) return { images: false, error: other.error };
            return { images: true, paths };
          };
          // Each token lands in the field AS THE FIELD IS when the brain's answer arrives —
          // the field is the person's while a reply is on its way (identity at send), so a
          // typed line is never clobbered by a round trip. `keep` is the person's own text
          // a refusal puts back: a paste of a path refused is never lost.
          const attach = (paths: string[], keep: string[] = []) => {
            // The per-message cap is the MESSAGE's own boundary — the field text it is
            // counted against exists here and nowhere on the brain.
            const lim = imageLimits(host.config.ai);
            const count = imagesNamed(inputRef.current, imageIds()).length + paths.length;
            const putBack = () => {
              if (!keep.length) return;
              // The space of the paste that carried it; the caret follows the words.
              const text = `${keep.join(' ')} `;
              const value = inputRef.current.slice(0, cursorRef.current) + text + inputRef.current.slice(cursorRef.current);
              setInput(value); inputRef.current = value;
              const at = cursorRef.current + text.length;
              setCursor(at); cursorRef.current = at;
            };
            if (count > lim.maxPerMessage) {
              setError(`not attached: a message carries at most ${lim.maxPerMessage} image${lim.maxPerMessage === 1 ? '' : 's'} (ai.images.maxPerMessage) — this one would have ${count}`);
              putBack();
              host.notify();
              return;
            }
            // The attachment is the brain's: the PATH the person chose goes over the
            // door, and the brain reads the file and answers the token the field inserts.
            // The reply belongs to the conversation it was asked of — the drop rule takes
            // it out when the screen has left it — and lands in the field AS IT IS THEN.
            const t = target();
            void (async () => {
              for (const p of paths) {
                const fate = await t.attachImage(p);
                if (fate === null) return;
                if ('refused' in fate) {
                  setError(`not attached: ${redactSecrets(fate.refused)}`);
                  putBack();
                  host.notify();
                  return;
                }
                const at = insertToken(inputRef.current, cursorRef.current, fate.n);
                setInput(at.value); inputRef.current = at.value;
                setCursor(at.cursor); cursorRef.current = at.cursor;
                tabRef.current = null;
                histAt.current = null;
              }
              setError(null);
              disarmEsc();
              host.notify();
            })();
          };
          // A paste that is paths, all of them images, attaches them. true — handled; false
          // — the paste is text and goes in as it is: a path that is not an image stays
          // typed text, and a refused one is put back as text too, so nothing the person
          // pasted is lost.
          const pasteImages = (text: string): boolean => {
            for (const paths of pastedPaths(text)) {
              const r = readImages(paths);
              if (!r.images) continue;
              attach(r.paths, paths);
              return true;
            }
            return false;
          };
          // The image on the clipboard. From a key (Ctrl+V, an empty paste) an empty
          // clipboard is a short hint and nothing else; from `/image` it is said in the chat.
          const attachClipboard = (from: 'key' | 'command') => {
            const read = (host.services as { clipboardImage?: () => ClipboardImage }).clipboardImage ?? (() => readClipboardImage());
            const clip = read();
            if (!clip.ok) {
              if (from === 'key' && clip.none) (host.services as Record<string, any>).showMessage?.(clip.error);
              else setError(`not attached: ${clip.error}`);
              return;
            }
            const r = readImages([clip.path]);
            if (!r.images) { setError('not attached: what the clipboard gave is not an image'); return; }
            // From `/image` the field held the command: the token starts a fresh one.
            if (from === 'command') { setField(''); cursorRef.current = 0; }
            // The clipboard has no word of the person's to put back on a refusal: the
            // brain's own words say why, and nothing lands in the field.
            attach(r.paths);
          };
          // A field that is a /command or a !command, or in shell mode, is not a message:
          // an image has nowhere to go there, and a pasted path is the command's argument.
          const fieldTakesImages = () => !bangLevelRef.current && !/^\s*[/!]/.test(inputRef.current);

          // Switches this chat to a saved session — `/resume <n>` and the picker's ⏎. The
          // one being left is written first, so it is on the list to come back to; the
          // brain opens the file (or takes back a live session) under its own lock, and
          // the screen adopts the id it answers with. A refusal is the brain's own words.
          // The session already on screen stays as it is: only the view is refreshed.
          // true — the switch is taken up.
          // `dir` — the directory its file is in (a list's row says).
          const openSession = (id: string, title: string, dir: string, fromPicker = false, remember = ''): boolean => {
            const prev = convRef.current;
            if (!prev) return false;
            persist(prev.id);
            if (id === snap.sessionId) {
              // No second conversation on its file and no park: its turn and its tasks go on
              // in it, and its lock stays where it is.
              setPendingScope(null);
              setError(null);
              applySessionView({ draft: fieldDraft() });
              (host.services as Record<string, any>).showMessage?.(`Resumed «${snap.title || 'session'}»`);
              host.notify();
              return true;
            }
            const seq = ++switchSeq.current;
            void client.openSession(id).then((fate) => {
              if (switchSeq.current !== seq) return;
              if ('refused' in fate) {
                const held = /is open in another flow-assist process/.test(fate.refused);
                if (held) {
                  // A session another process holds is said as a note, naming the lock
                  // a person can go and clear — and a `/resume` line is done.
                  void target().note(`Session "${title || id}" is open in another flow-assist process. (lock: ${lockPath(dir, id)})`);
                  if (/^\s*\//.test(inputRef.current)) setField('');
                } else setError(redactSecrets(fate.refused));
                if (fromPicker) {
                  void refreshPickerRows().then((rows) => {
                    // The row's own title names the session — a brain refusal names its
                    // id. A held one is the picker's own sentence.
                    const notice = held ? `"${title || id}" is open in another flow-assist process — it cannot be opened here` : redactSecrets(fate.refused);
                    setPicker(pickerReload(pickerStart(rows, snap.project ?? null, pickerChoicesNow()), rows, notice));
                  }, pickerReadFailed);
                }
                host.notify();
                return;
              }
              const left = convRef.current;
              if (left) leave(left.id);
              adopt(id);
              // The session comes back as it was left — its folds, notes mode, place in
              // the list, caret and the diff panel's place — by its own id, whether the
              // brain still held it live or read it from its file. The draft is the
              // brain's: a live session saved it when it was left, and a parked one
              // carries it in `openSession`'s answer (a failed turn's queue comes back
              // ahead of it while it is away).
              applySessionView({ draft: fate.draft ?? '' }, id);
              // The `/resume <n>` that led here is ↑'s, in the session it resumed.
              if (remember) void client.pushPrompt(id, remember);
              (host.services as Record<string, any>).showMessage?.(`Resumed «${title || 'session'}»`);
              host.notify();
            }, (e) => { setError(redactSecrets((e as Error).message)); host.notify(); });
            return true;
          };
          // The picker: the list is read here, after a rename or a delete, and when the
          // brain's list changes (above) — never per keystroke; the filter runs over what was
          // read. The conversation in this chat is written first, so it is listed as it is
          // now. A pending y/n or question is answered before anything else: the chat opens
          // on it, and the key is pressed again once it is answered.
          const openPicker = () => {
            // Closed, collapsed, or docked with the plugin at the keys: the chat opens and
            // takes the keyboard, or the picker would draw where no key reaches it.
            if (!focusedRef.current) openChat();
            if (snap.pendingConfirm || snap.pendingQuestion) return;
            persist(convId());
            // An error left from before would stand in the picker's notice line and hide
            // every notice it gives.
            setError(null);
            // The picker takes the conversation's place, where a pager left open while
            // the plugin had the keys stands: the pager goes, and so does a panel. The
            // pipeline desk that stood there before it goes too.
            setDesk(null);
            setPager(null);
            dropPanel();
            closeDiff();
            // The list is the brain's, read when it opens — never per keystroke; the
            // filter runs over what was read. A picker closed before the answer comes
            // back stays closed.
            const seq = pickerOpenSeq.current;
            void refreshPickerRows().then((rows) => {
              if (pickerOpenSeq.current === seq) setPicker(pickerStart(rows, snap.project ?? null, pickerChoicesNow()));
            }, pickerReadFailed);
          };
          // What a picker key asked for (session-picker.ts' `PickerAction`).
          const pickerAction = (a: PickerAction) => {
            const p = pickerRef.current;
            if (!p) return;
            const titleOf = (id: string) => p.rows.find((r) => r.id === id)?.title || id;
            const dirOf = (id: string) => p.rows.find((r) => r.id === id)?.dir ?? '';
            // The list the brain changed, read again, then drawn with what happened. A
            // read that fails is the chat's error line, never a silent lost notice.
            const showPickerNotice = (notice: string) => {
              void refreshPickerRows().then((rows) => {
                const cur = pickerRef.current;
                if (cur) setPicker(pickerReload(cur, rows, notice));
              }, pickerReadFailed);
            };
            // The brain names no session it cannot find; the picker's row still knows the
            // title, so a file gone reads as one sentence rather than a bare id.
            const refusal = (message: string, title: string): string =>
              /: no session /.test(message) ? `"${title}" is gone — its file was removed` : message;
            // A write's fate, drawn: refused by a live brain in its own words, or — when
            // the connection is what went away — the lost-brain contract's own line.
            const showWrite = (fate: WriteOutcome, done: string, title: string): void => {
              if ('refused' in fate) showPickerNotice(brainLostLine(client.connection) ?? refusal(fate.refused, title));
              else showPickerNotice(done);
            };
            switch (a.kind) {
              case 'close': setPicker(null); return;
              case 'new': {
                // A scope chosen in the `^N` chooser: resolved now, as `/new @@<name>`
                // does; a refusal keeps the picker up with the reason in its notice.
                if (a.scope === undefined) { if (startNew()) setPicker(null); return; }
                const got = scopeForNew(a.scope);
                if (!got.ok) { setPicker(pickerReload(p, p.rows, got.message)); return; }
                if (startNew(got.scope, got.note)) setPicker(null);
                return;
              }
              case 'open': {
                if (openSession(a.id, titleOf(a.id), dirOf(a.id), true)) { setPicker(null); return; }
                // Taken by another process since the list was read: the picker stays,
                // re-read.
                void refreshPickerRows().then((rows) => {
                  const cur = pickerRef.current;
                  if (!cur) return;
                  const now = rows.find((r) => r.id === a.id);
                  setPicker(pickerReload(cur, rows, now?.lock === 'held' ? `"${titleOf(a.id)}" is open in another flow-assist process — it cannot be opened here` : ''));
                }, pickerReadFailed);
                return;
              }
              case 'rename': {
                // The brain owns the title: a live session's own conversation carries it,
                // a parked session's file is written under its lock. A refusal is the
                // brain's own words, drawn as the notice.
                const title = cutTitle(a.title);
                void client.rename(a.id, title).then(
                  (fate) => showWrite(fate, `Renamed to «${title}»`, titleOf(a.id)),
                  pickerReadFailed,
                );
                return;
              }
              case 'delete': {
                void client.remove(a.id).then(
                  (fate) => showWrite(fate, `Deleted «${titleOf(a.id)}»`, titleOf(a.id)),
                  pickerReadFailed,
                );
                return;
              }
              case 'move': {
                // The picker itself already refused a held row, this chat's own, and one
                // already here (session-picker.ts, purely, off the row it read); the brain
                // re-checks all three with the lock, since that row can be stale by the
                // time the key lands, and does the actual move.
                const dest = snap.project ?? null;
                void client.moveToProject(a.id, dest).then(
                  (fate) => showWrite(fate, `Moved «${titleOf(a.id)}» to ${dest ? tildePath(dest) : 'no project'}`, titleOf(a.id)),
                  pickerReadFailed,
                );
                return;
              }
              case 'archive': {
                // The picker refuses a held row, this chat's own and one this process
                // runs; the brain re-checks them with the lock and compresses the
                // journals.
                void client.archive(a.id).then(
                  (fate) => showWrite(fate, `Archived «${titleOf(a.id)}»`, titleOf(a.id)),
                  pickerReadFailed,
                );
                return;
              }
              case 'unarchive': {
                void client.unarchive(a.id).then(
                  (fate) => showWrite(fate, `Unarchived «${titleOf(a.id)}»`, titleOf(a.id)),
                  pickerReadFailed,
                );
                return;
              }
            }
          };
          // ── The pipeline desk (../assistant/pipeline-desk.ts) ─────────────────────
          // Where the chat is: the session's project is where the definitions are read
          // and where a run starts — read off the draw, not a render's snapshot, so a
          // read that answers after a switch belongs to the session on screen then.
          const deskProject = (): string | null => client.draw(convId()).project ?? null;
          // One read of everything the desk draws: the definitions (for the project the
          // session is in), the person's schedule entries and bindings, every run the
          // ledger keeps (grouped by the pipeline each carries) and the person's own
          // disabled lists. It is asked when the desk opens and after an intent that
          // changes what it shows — never per keystroke, never once per row.
          const readDeskData = async (): Promise<DeskData> => {
            const project = deskProject();
            const [list, schedules, triggers, runs] = await Promise.all([
              client.pipelineList(project ?? undefined),
              client.scheduleList(),
              client.triggersList(),
              client.pipelineRuns(),
            ]);
            const byPipeline: Record<string, RunRow[]> = {};
            for (const run of runs.rows) {
              if (typeof run.pipeline === 'string' && run.pipeline) (byPipeline[run.pipeline] ??= []).push(run);
            }
            const cfg = host.config as { pipelines?: { disabled?: unknown }; schedules?: { disabled?: unknown } };
            const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
            return {
              pipelines: list.rows,
              schedules,
              triggers,
              runs: byPipeline,
              project,
              disabled: { pipelines: names(cfg.pipelines?.disabled), schedules: names(cfg.schedules?.disabled) },
            };
          };
          // The definition the detail panel shows, read once from the brain when its row
          // opens: the entry, the agent file it names, the schedules that start it and the
          // runs it carries. A read that answers for another row (the desk closed, another
          // opened) is dropped.
          const readDeskDetail = (row: DeskRow): void => {
            if (row.tab !== 'pipelines') return;
            const name = row.id;
            const project = deskProject();
            void client.pipelineDetail(name, project ?? undefined).then((reply) => {
              if (deskRef.current?.open?.id !== name) return;
              setDeskDetail({ name, reply });
              host.notify();
            }, () => { /* a read: the row's own detail still draws */ });
          };
          // Opens the desk on a tab: the chat takes the keyboard (as the picker's opening
          // does), the picker, the pager and a plugin's panel go, and the data is read
          // once — a desk closed (or opened again) before the answer comes back stays as
          // it is. A brain that is gone runs nothing here: the chat's own error line says
          // so, as the `/pipeline` commands do.
          const openDeskOn = (tab: DeskTab) => {
            if (!focusedRef.current) openChat();
            if (snap.pendingConfirm || snap.pendingQuestion) return;
            if (client.connection !== 'up') { setError(brainLostLine(client.connection) ?? 'the brain is gone'); host.notify(); return; }
            setError(null);
            setPicker(null);
            setPager(null);
            dropPanel();
            closeDiff();
            const seq = ++deskOpenSeq.current;
            void readDeskData().then((data) => {
              if (deskOpenSeq.current !== seq) return;
              deskDataRef.current = data;
              setDesk(openDesk(tab, data));
            }, (e) => { setError(redactSecrets(e instanceof Error ? e.message : String(e))); host.notify(); });
          };
          // The data read again after an intent that changed something: the state stays
          // (its tab, scope, filter, cursor and open row), the rows come from the new
          // read, and the notice names what happened. An open detail is read again beside
          // it. An empty character is what `deskStep` reads as no key at all: the state
          // is kept and the notice is settled from the rows just read.
          const reloadDesk = (notice: string) => {
            const seq = ++deskOpenSeq.current;
            void readDeskData().then((data) => {
              if (deskOpenSeq.current !== seq) return;
              const cur = deskRef.current;
              if (!cur) return;
              deskDataRef.current = data;
              const base = deskStep({ ...cur, notice: '' }, { char: '' }, data).state;
              const settled: DeskState = notice ? { ...base, notice } : base;
              setDesk(settled);
              if (settled.open) readDeskDetail(settled.open);
            }, (e) => { setError(redactSecrets(e instanceof Error ? e.message : String(e))); host.notify(); });
          };
          // What a desk key asked for (a DeskIntent): the client verbs carry out the
          // write, and the read after it puts what happened in the desk's notice — a
          // verb's refusal in its own words.
          const deskIntent = (intent: DeskIntent): void => {
            const fail = (e: unknown) => { setError(redactSecrets(e instanceof Error ? e.message : String(e))); host.notify(); };
            switch (intent.kind) {
              case 'close': setDesk(null); return;
              case 'openSession': {
                // The ledger row names the session; the chat's own switch takes it (true —
                // the switch is under way) and the desk closes at once, as the picker's
                // Enter does, while the brain opens the session behind it.
                const row = badgeRowsRef.current.find((r) => r.id === intent.sessionId);
                if (openSession(intent.sessionId, row?.title ?? '', row?.dir ?? '')) setDesk(null);
                return;
              }
              case 'run': {
                const project = deskProject();
                const entry = deskDataRef.current?.pipelines.find((p) => p.name === intent.pipeline);
                // The defaults the definition declares are what a bare run passes; an
                // argument without one is the definition's own to refuse.
                const args: Record<string, unknown> = {};
                for (const [name, spec] of Object.entries(entry?.def?.args ?? {})) if (spec.default !== undefined) args[name] = spec.default;
                void client.pipelineRun(intent.pipeline, args, project ? { project } : {}).then((result) => {
                  reloadDesk(result.ok ? `pipeline ${intent.pipeline} started — session ${result.sessionId}` : result.message);
                }, fail);
                return;
              }
              case 'runAgain': {
                const run = intent.row;
                if (!run.pipeline) { reloadDesk('the run carries no pipeline name'); return; }
                const project = deskProject();
                void client.pipelineRun(run.pipeline, { ...(run.params ?? {}) }, project ? { project } : {}).then((result) => {
                  reloadDesk(result.ok ? `pipeline ${run.pipeline} started — session ${result.sessionId}` : result.message);
                }, fail);
                return;
              }
              case 'toggle': {
                const project = deskProject();
                const verb: Promise<WriteOutcome> = intent.tab === 'pipelines'
                  ? (intent.on ? client.pipelineEnable(intent.id, project ?? undefined) : client.pipelineDisable(intent.id, project ?? undefined))
                  : intent.tab === 'schedules'
                    ? (intent.on ? client.scheduleResume(intent.id) : client.schedulePause(intent.id))
                    : (intent.on ? client.triggersResume(intent.id) : client.triggersPause(intent.id));
                const done = intent.tab === 'pipelines'
                  ? `pipeline ${intent.id} is ${intent.on ? 'on' : 'off'}`
                  : intent.tab === 'schedules'
                    ? `schedule ${intent.id} ${intent.on ? 'resumed' : 'paused'}`
                    : `binding ${intent.id} ${intent.on ? 'resumed' : 'paused'}`;
                void verb.then((fate) => reloadDesk('refused' in fate ? fate.refused : done), fail);
                return;
              }
              case 'remove': {
                const project = deskProject();
                const verb: Promise<WriteOutcome> = intent.tab === 'pipelines'
                  ? client.pipelineRemove(intent.id, project ?? undefined)
                  : intent.tab === 'schedules' ? client.scheduleRemove(intent.id)
                  : client.triggersRemove(intent.id);
                const done = intent.tab === 'pipelines' ? `removed pipeline ${intent.id}`
                  : intent.tab === 'schedules' ? `removed schedule ${intent.id}`
                  : `removed binding ${intent.id}`;
                void verb.then((fate) => reloadDesk('refused' in fate ? fate.refused : done), fail);
                return;
              }
              case 'new': {
                if (intent.tab === 'schedules') {
                  // The entry's own command, the chat's field: the person writes the line
                  // and the pipeline after it and the command adds the entry.
                  setDesk(null);
                  if (!focusedRef.current) openChat();
                  setField('/schedule add ');
                  return;
                }
                // A pipeline is a file the desk writes: the name came from the desk's own
                // field (`^N`), and the daemon writes the stub at
                // `<host state>/pipelines/<name>.yaml`. The notice names the file to edit;
                // a refusal (a file already there, a name the grammar refuses) is the
                // verb's own words.
                const name = intent.name ?? '';
                if (!name) { reloadDesk('a pipeline needs a name'); return; }
                const project = deskProject();
                void client.pipelineNew(name, project ?? undefined).then((fate) => {
                  reloadDesk('refused' in fate ? fate.refused : `added pipeline ${name} — edit ${tildePath(path.join(hostStateDir(), 'pipelines', `${name}.yaml`))}`);
                }, fail);
                return;
              }
            }
          };
          // The caret with the text the chat keeps as the draft (nothing for a /command or
          // a `!` line), or null when there is none to place it in.
          const draftCaret = (): ViewMemory['caret'] => {
            const text = fieldDraft();
            return text ? { text, at: cursorRef.current } : null;
          };
          // The chat leaves `prev` for another: its clock, listings and panels go, and its
          // folds, notes mode, place, caret and diff panel's place are remembered for when
          // the same session comes back. The key is the SESSION's own id — what the picker
          // and `/resume` name it by — not the handle's, which is pinned to a process key
          // before a session has one; read from the target, so it is the id of the session
          // on screen now.
          const leave = (prev: string) => {
            endWatch();
            // The clock, the `/memory` listing, an open `/context` and the diff panel are the
            // session on screen's.
            if (tickRef.current) { clearInterval(tickRef.current); tickRef.current = null; }
            setElapsedMs(0);
            memoryShownRef.current = null;
            if (contextOpenRef.current) setContextOpen(false);
            // The diff panel is the session on screen's too: its place is remembered
            // before the panel goes with the conversation it showed.
            const diffWas = diffViewState();
            closeDiff();
            // A place still waiting for the rows it was to be counted over goes with the
            // session it belonged to: they never arrived.
            pendingPlace.current = null;
            viewMemory.current.set(convRef.current?.sessionId ?? prev, rememberView(foldsRef.current, notesRef.current, viewportRef.current && !viewportRef.current.atEnd ? rowAnchor(drawn(), rowOpts(foldsRef.current), viewportRef.current.scrollTop) : null, draftCaret(), diffWas));
            while (viewMemory.current.size > KEEP_VIEWS) viewMemory.current.delete(viewMemory.current.keys().next().value!);
            void client.setDraft(prev, fieldDraft());
            // A session left at rest is parked — written and its lock released. One with a
            // turn, a command or a shell still running stays live and headless, shown as
            // working in the picker, and is parked once that work is done.
            void client.retire(prev).catch(() => { /* the brain's own list says it moved */ });
          };
          // Leaves the conversation on screen for the id the brain answered with: the
          // handle the screen held is disposed (its answers drop), the new one is what the
          // chat draws from the next render on (and what this render's handler reaches at
          // once), and the brain's on-screen pointer follows.
          const adopt = (id: string) => {
            endWatch();
            setPendingScope(null);
            convRef.current?.dispose();
            const next = new ChatTarget(client, id);
            convRef.current = next;
            switchSeq.current++;
            // The session left's geometry is not the session come on's: the list mounted
            // for it reports its own before any key reads one.
            viewportRef.current = null;
            // A scroll ask belongs to the session that made it — a fold it clicked. The
            // list mounted for the session come on starts at its own place, never where
            // the one left asked the eye to go.
            setScrollTo(null);
            void next.show();
            setScreenEpoch((n) => n + 1);
            // One taken back while it works shows its clock again, from its segment.
            if (next.busy) { setElapsedMs(Date.now() - (next.segmentStartedAt ?? Date.now())); startTicker(); }
          };
          // A fresh conversation in this chat — `/clear` and `/new` both. `/clear` closes the one
          // left (what it ran is stopped; a late callback journals where it happened and draws
          // nothing); `/new` leaves it (`leave`). The person's ↑/↓ history carries over — it is
          // the chat's field's and status line's. After `/new` the history is a copy: the
          // session left still pushes what it delivers mid-turn, which is not this one's.
          const renew = (prev: ChatTarget, reason: 'clear' | 'new', scope?: ResolvedScope, note?: string) => {
            // The ↑/↓ history the fresh conversation opens with is the brain's, read the
            // way the field reads it; `/new` copies it. The brain sets it on the session it
            // makes — the screen writes none of it into a live object.
            const history = promptsNow();
            const at = prev.id;
            // `/clear` keeps the lens the session was started under, read from what the
            // brain draws of it now; `/new` takes the scope it was named (`/new @@name`,
            // the picker) or none at all.
            const lens = scope ?? (reason === 'clear' ? drawHook.current?.get().scope : undefined);
            const carry = { prompts: reason === 'new' ? [...history] : history, carryFrom: at, ...(lens ? { scope: lens } : {}) };
            // A fresh session of the brain's own; the chat adopts the id its answer names
            // while the screen still shows the session left above. A second switch that
            // happened meanwhile owns the screen, and the drop rule keeps this answer from
            // it. A /clear's refusal is said after the reset: the screen it happened to is
            // gone, and resetView clears the field's error line.
            const start = (closeFate: WriteOutcome | null) => {
              void prev.newSession(carry).then((made) => {
                // The answer adopts the id it names for the screen that ASKED.
                if (made === null) return;
                adopt(made.id);
                resetView();
                if (note) void convRef.current?.pluginNote(note);
                if (closeFate && 'refused' in closeFate) { setError(redactSecrets(closeFate.refused)); host.notify(); }
              }, (e) => {
                // The session stays on screen, and the failure is its outcome: the
                // screen is reset (the field and the error line were the one left's)
                // and ONE redacted line says what happened, after the reset that would
                // otherwise clear it. A rejection for a screen that left is dropped by
                // the same rule (the verb answers null then, never a rejection).
                resetView();
                setError(redactSecrets((e as Error).message));
                host.notify();
              });
            };
            // `/new` leaves the session as it is (parked, or kept while it works or waits);
            // `/clear` writes it, marks its file closed and releases its lock — the brain's
            // close verb — and its tasks stop with it. The new session follows the close on
            // the same door, so the brain has put the one away before the other begins.
            if (reason === 'new') { leave(at); start(null); }
            else {
              void prev.close('clear').then((fate) => start(fate), (e) => start({ refused: redactSecrets((e as Error).message) }));
            }
          };
          // The chat's half of a fresh conversation: the field, its bang level, the notes mode, the
          // folds, the pager, the diff panel, the error line, the clock.
          const resetView = () => {
            endWatch();
            if (tickRef.current) { clearInterval(tickRef.current); tickRef.current = null; }
            setInput(''); inputRef.current = '';
            setCursor(0);
            setBangLevel(0); // a fresh conversation opens on a plain prompt
            setError(null);
            setPendingScope(null);
            setElapsedMs(0);
            restoreView();
            // A fresh conversation opens the panel as its own: no cursor, no folds, no
            // marks of the session left.
            resetDiffView();
            dropPanel();
            closeDiff();
            disarmEsc();
            host.notify();
          };
          // `/new`: a fresh session, the one being left written and kept as it is — not
          // closed (what `/clear` does), on the picker's list for `/resume`. A turn or a
          // `!command` still running goes on in the session left.
          // The scope a `/new @@<name>` (or the picker's choice) names, resolved now: the
          // name first (a built-in, the exact name, a plugin's short one), then its include
          // chain into one flat lens. An unknown, ambiguous or broken scope is the chat's
          // own refusal and no session starts.
          const scopeForNew = (raw: string): { ok: true; scope: ResolvedScope; note?: string } | { ok: false; message: string } => {
            const found = scopesNow();
            const named = resolveScopeName(raw, found);
            if (!named.ok) return { ok: false, message: named.reason === 'unknown' ? `scope "${raw}" is not found — /scope lists them` : named.message };
            const resolved = resolveScope(named.scope.id, found);
            if (!resolved.ok) return { ok: false, message: resolved.message };
            // A scope with `skills: preload` preloads its skills-list bodies into the
            // session's prompt; another mode lists them only when the allow-list keeps the
            // skill tool, and says so when it does not.
            const list = resolved.scope.preload;
            const name = resolved.scope.name;
            const skillTool = allowToolsOf(resolved.scope.tools, ['skill']).includes('skill');
            const note = !list.length
              ? ''
              : resolved.scope.skills === 'preload'
                ? `scope ${name}: skills ${list.join(', ')} preloaded`
                : skillTool
                  ? `scope ${name}: skills ${list.join(', ')} are not preloaded — the index lists them`
                  : `scope ${name}: skills ${list.join(', ')} are not preloaded — its tools leave out the skill tool`;
            return { ok: true, scope: resolved.scope, ...(note ? { note } : {}) };
          };
          const startNew = (scope?: ResolvedScope, note?: string): boolean => {
            const prev = convRef.current;
            if (!prev) return false;
            persist(prev.id);
            renew(prev, 'new', scope, note);
            (host.services as Record<string, any>).showMessage?.(scope ? `New session · scope ${scope.name} — /sessions lists the others` : 'New session — /sessions lists the others');
            return true;
          };
          // A fork's switch, one flow for `/fork` and the aside's fork key: the chat
          // leaves the session for the branch the brain made and adopts it, then the view
          // resets.
          const forkTo = (prev: string, branch: string): boolean => {
            leave(prev);
            adopt(branch);
            resetView();
            return true;
          };
          // A `/btw` fork, one flow for the aside's fork key and the dialog's fork
          // action (`ui.btw dialog`): the brain builds the branch at the question of the
          // exchange `id` names and the switch above adopts the id it answers with. A
          // fork that refuses says why, in the brain's own words.
          const forkAside = (id: string): void => {
            const at = convId();
            persist(at);
            // The aside's id is what the brain forks at; a gone or unfinished aside is
            // refused in the brain's own words, drawn as the chat's error line.
            void target().fork('btw', id).then((fate) => {
              if (fate === null) return;
              if ('refused' in fate) { setError(redactSecrets(fate.refused)); host.notify(); return; }
              forkTo(at, fate.id);
            }, (e) => { setError(redactSecrets((e as Error).message)); });
          };

          // A plugin's panel takes the conversation's place, as the picker does: the chat
          // opens and takes the keyboard for it, and a pending y/n or question is answered
          // first.
          const openPanel = (spec: PanelSpec) => {
            if (!isPanelSpec(spec)) return;
            if (!focusedRef.current) openChat();
            if (snap.pendingConfirm || snap.pendingQuestion) return;
            setError(null);
            setPager(null);
            setPicker(null);
            // A panel already up is replaced without a decision: its preview is put back.
            dropPanel();
            setPanel(panelStart(spec));
          };
          // A panel key's answer: a line for its notice, or a panel over it — laid on the
          // panel it ran in, and dropped when that one has gone meanwhile (an answer that
          // came after Esc).
          const panelStep = (step: ReturnType<typeof commandPanelKey>) => {
            // Esc closed the last panel: its preview is put back (`dropPanel`), not kept.
            if (!step.state) { dropPanel(); return; }
            setPanel(step.state);
            if (!step.run) return;
            // The key's own cursor rule (`PanelKeyDef.reset`): the answer lands, and the
            // cursor goes back to the first row a key can run on — never for a panel
            // opened over this one, which starts on its own row.
            const reset = step.run.def.reset;
            const at = panelTop(step.state);
            const apply = (answer: unknown) => {
              const cur = panelRef.current;
              if (!cur || panelTop(cur) !== at) return;
              setPanel(panelAnswer(cur, answer, reset));
            };
            const fail = (e: unknown) => apply(`⚠ ${(e as Error)?.message ?? String(e)}`);
            try {
              const r = step.run.def.run(step.run.id);
              if (r && typeof (r as Promise<unknown>).then === 'function') (r as Promise<unknown>).then(apply, fail);
              else apply(r);
            } catch (e) { fail(e); }
          };
          // The base picker a `base:` row opens (`Base branch`), over the source
          // dialog: one group per side of `listBaseRefs` — the local branches and
          // the remote refs. ⏎ takes the ref under the cursor for that root and
          // drops BOTH panels (the choice is made), then the walk runs against it;
          // Esc goes back to the source dialog, the panel stack's own way.
          const openBasePicker = (root: string): Promise<PanelSpec> =>
            listBaseRefs(root).then(({ local, remote }) => ({
              title: 'Base branch',
              rows: () => [
                { id: 'group:local', text: 'local', kind: 'group' as const },
                ...local.map((r) => ({ id: `ref:${r}`, text: r })),
                { id: 'group:remote', text: 'remote', kind: 'group' as const },
                ...remote.map((r) => ({ id: `ref:${r}`, text: r })),
              ],
              keys: [{
                key: 'return', label: 'use',
                run: (id: string | null) => {
                  if (!id || !id.startsWith('ref:')) return undefined;
                  diffBaseRef.current.set(root, id.slice('ref:'.length));
                  setPanel(null);
                  diffWalked.current++; // a walk in flight answers the old base
                  void walkDiff();
                  return undefined;
                },
              }],
            }));
          // `d`'s source dialog: what the walk reads — the sources in `DIFF_SOURCES`,
          // then, for a git source, one `base` row per top the last walk read. The
          // row names what compares there, clause by clause: the person's pick for
          // the root, else the root's own default branch, else `not picked` — "no
          // base resolved", never a silent HEAD. Every git source names it so,
          // `worktree` included: its tail already says what it compares against.
          // Rows are read at every draw, so a section the walk adds or takes away is
          // seen while the dialog is open.
          const openDiffSource = () => {
            const current = diffSourceRef.current;
            const rows = (): PanelRow[] => {
              const sources: PanelRow[] = DIFF_SOURCES.map((s) => ({
                id: `source:${s.mode}`,
                text: s.text,
                detail: s.detail,
                ...(s.mode === current ? { tone: 'ok' as const } : {}),
              }));
              if (current === 'turn') return sources;
              const tops: DiffSection[] = [];
              const seen = new Set<string>();
              for (const s of diffSectionsRef.current) {
                if (s.kind === 'reported' || seen.has(s.root)) continue;
                seen.add(s.root);
                tops.push(s);
              }
              if (!tops.length) return sources;
              return [
                ...sources,
                { id: 'group:base', text: 'base', kind: 'group' },
                ...tops.map((s) => {
                  resolveBaseDefault(s.root);
                  const ref = diffBaseRef.current.get(s.root) ?? diffBaseDefaults.current.get(s.root) ?? 'not picked';
                  // One top talks of itself alone; several must say which is which.
                  return { id: `base:${s.root}`, text: tops.length > 1 ? `base · ${path.basename(s.root)} · ${ref}` : `base · ${ref}` };
                }),
              ];
            };
            const spec: PanelSpec = {
              title: 'Diff source',
              // The rows are read at every draw; the cursor stays on its row by id.
              follow: true,
              rows,
              keys: [{
                key: 'return', label: 'use',
                run: (id: string | null) => {
                  if (!id) return undefined;
                  if (id.startsWith('source:')) {
                    const mode = id.slice('source:'.length) as DiffMode | 'turn';
                    if (mode !== diffSourceRef.current) {
                      diffSourceRef.current = mode;
                      // The switch's own cursor rule (the carry), and what a walk in
                      // flight answers is the old source's — dropped.
                      diffCarryRef.current = true;
                      diffWalked.current++;
                      void walkDiff();
                    }
                    setPanel(null);
                    return undefined;
                  }
                  if (id.startsWith('base:')) return openBasePicker(id.slice('base:'.length));
                  return undefined;
                },
              }],
            };
            openPanel(spec);
            // The dialog opens on the source the walk reads now — the row the
            // person is choosing from, not the first one.
            const cur = panelRef.current;
            if (cur && panelTop(cur) === spec) {
              const found = panelRows(cur).rows;
              const at = found.findIndex((r) => r.id === `source:${current}`);
              if (at > 0) setPanel({ ...cur, cursor: at, at: found[at]!.id });
            }
          };
          // The work picker (`/work`, its `work` key and `↓` on an empty field): the
          // session's live subagents and background shells as ONE bottom strip, one tab
          // each (docs/usage.md). The rows are read at every draw — a tab that is empty
          // says `none`, a row's state is what is true now, and the tab labels count what
          // each holds. The picker is ONE-SHOT: a key closes it and opens what is under
          // the cursor — Enter watches a subagent (a waiting one just closes: its request
          // block takes the keyboard), Enter opens a shell's output in the pager, and
          // `ctrl+d` twice kills a shell or stops a subagent: the first press arms the row
          // and the question stands in its place (`stopQuestion`, the strip's own words
          // and its own stop route), the second press stops it.
          // The live tree's subagent rows, in the tree's own order: the listing, the work
          // strip and the agents panel all count the same nodes by the same node key.
          const runningNodes = (tree: readonly import('../server/protocol.js').TreeNodeData[]): Array<{ key: string; node: string; label: string; kind: 'task' | 'subagent'; status: 'working' | 'waiting' | 'asks' | 'queued' | 'delayed' | 'idle'; startedAt: number | null; until: number | null; answered?: boolean; resting?: boolean; failed?: boolean }> =>
            tree.filter((n) => n.kind !== 'shell').map((n) => ({
              key: n.key, node: n.key, label: n.label, kind: n.kind as 'task' | 'subagent', status: n.status,
              startedAt: n.startedAt, until: n.until, ...(n.answered ? { answered: true } : {}), ...(n.resting ? { resting: true } : {}), ...(n.failed ? { failed: true } : {}),
            }));
          // The labels from the session down to one tree node (the watch's breadcrumb).
          const treePathOf = (tree: readonly import('../server/protocol.js').TreeNodeData[], key: string): string[] => {
            const stack: Array<{ depth: number; label: string }> = [];
            for (const n of tree) {
              while (stack.length && stack[stack.length - 1]!.depth >= n.depth) stack.pop();
              stack.push({ depth: n.depth, label: n.label });
              if (n.key === key) return stack.map((s) => s.label);
            }
            return [];
          };
          // Every shell of a conversation's subtree the brain lists: the running ones and
          // the ends nobody has opened yet.
          const workShells = (asked: string): Map<string, JobRow> => {
            fetchJobs(asked);
            return new Map(jobRows(asked).map((r) => [r.id, r]));
          };
          // The children that ended and the shells whose rows left the tree: the `children`
          // read, kept for the listing and the `/status` panel and asked again when the
          // tree moves. The live rows come from the push carrier.
          const endedChildrenRef = ui.useRef<ChildrenData>({ running: [], ended: [], endedShells: [] });
          const refreshChildren = (): void => {
            const held = convRef.current;
            if (!held) return;
            void held.childListing().then((data) => {
              if (!data) return;
              endedChildrenRef.current = data;
              host.notify();
            }, () => { /* the next tree movement asks again */ });
          };
          // An ended child's row keeps the end's own numbers: `ms`/`tokens` are the brain's
          // (absent when the end reported none), never a zero the screen writes over them.
          const endedChildRows = () => endedChildrenRef.current.ended;
          // The picker's rows over a conversation's subtree — the subagent tree and the
          // session's background shells, as `workRows` lays them out — and, from the same
          // walk, how many of them wait on the PERSON. The picker draws the rows, the `↓`
          // door asks whether there are any, and the hint's badge counts both: one
          // predicate, so the badge can never claim a wait the strip's rows do not show.
          // `asking` is that predicate — `offeredWithin`, which takes a y/n below and an
          // ask routed to the person, and NOT a question routed to a model (a child of a
          // subagent asks its parent's chain, not the person).
          // `activeOnly` leaves out the quiet rows — a subagent asleep or answered, a shell
          // that has ended — the rows the strip folds while it shows work only. Without it
          // every row is the session's work, which is what the `↓` door and the hint's badge
          // count: a session of quiet rows still has a strip to open.
          const workRowsOf = (asked: ChatTarget, activeOnly = false): { rows: WorkRow[]; waiting: number } => {
            // The subagents: the live tree as rows, with the label path each node sits on
            // (the depth-first walk rebuilds it from the stack) and its state words. One
            // that waits on the person — its own y/n or a question put to it — is flagged,
            // and its row says so.
            const subs: WorkSub[] = [];
            const stack: { depth: number; label: string }[] = [];
            for (const n of asked.tree) {
              if (n.shell) continue;
              while (stack.length && stack[stack.length - 1]!.depth >= n.depth) stack.pop();
              stack.push({ depth: n.depth, label: n.label });
              // One row's `asking` is the SAME predicate Enter closes on: a request parked
              // in the node or below it reaching the person — a row marked `? waiting for
              // you` always lands the keyboard on that request, and an unmarked one always
              // watches. The tree's own `asks` flag answers where the watch's draw budget
              // leaves the node without a `ChildDraw`.
              const child = asked.child(n.key);
              const asking = !!n.asks || !!child?.ask;
              subs.push({
                key: n.key,
                path: stack.map((s) => s.label),
                asking,
                state: asking ? 'waiting for you'
                  : n.status === 'working' ? 'running'
                  : n.status === 'waiting' ? 'waiting for you'
                  : n.status === 'asks' ? 'asking'
                  : n.status === 'queued' ? 'queued'
                  : n.status === 'delayed' ? 'delayed'
                  : n.answered ? 'answered' : 'sleeping',
                ...(n.status === 'working' && n.latest ? { title: n.latest } : {}),
              });
            }
            // The shells: one row each, `<state> — <owner>`; the conversation's own are
            // the chat's.
            const jobs: WorkJob[] = [...workShells(asked.id).values()].map((job) => ({
              id: job.id,
              command: job.command.replace(/\s+/g, ' ').trim(),
              state: job.state,
              owner: job.owner ?? 'this chat',
            }));
            return { rows: workRows(subs, jobs, Date.now(), { activeOnly }), waiting: subs.filter((s) => s.asking).length };
          };
          const openWork = () => {
            // The work strip is a panel of the chat's own: a pipeline desk that held the
            // conversation's place goes, as it does when the picker opens.
            setDesk(null);
            const asked = target();
            // The tab the strip shows: Subagents, or Shells for a session with no
            // subagent and shells to show. `←`/`→` switch between the two, and the cursor
            // lands on the new tab's first row (`PanelKeyDef.reset`).
            type WorkTab = 'subagents' | 'shells';
            const first = workRowsOf(asked).rows;
            let tab: WorkTab = first.some((r) => r.group === 'subagents') || !first.length ? 'subagents' : 'shells';
            // The strip shows work, not the quiet rows: a subagent asleep or answered and a
            // shell that has ended are folded away and counted beside the tabs. `a` shows
            // every row and folds them back; the strip opens on work again each time.
            let activeOnly = true;
            // The stop question up, naming the row it stands for: a background shell to
            // kill, or a subagent to stop with what it started. `label`/`below` are the
            // tree's own words, kept for a row that ends while its question is up.
            // `armed` stands until a `^d` fires on it, Esc, or a key of the strip's that
            // moves the cursor or the list; `armedAt` is when the key armed it, and
            // `ARM_MS` decides whether a second `^d` on the same row fires or arms afresh.
            type Pending = { kind: 'shell'; id: string } | { kind: 'sub'; key: string; label: string; below: number };
            let armed: Pending | null = null;
            let armedAt = 0;
            const shells = () => workShells(asked.id);
            const rowId = (p: Pending): string => (p.kind === 'shell' ? `shell:${p.id}` : `sub:${p.key}`);
            // What the question says about the row below it: the tree's count as it is
            // now, read off the live node — a child that ended under the question is not
            // something the second `^d` would stop. A node gone since keeps the count
            // frozen from when the key armed it.
            const belowNow = (p: Pending): number => (p.kind === 'sub'
              ? asked.tree.find((n) => n.key === p.key)?.below ?? p.below
              : 0);
            const question = (p: Pending): string => stopQuestion(p.kind === 'shell'
              ? { label: p.id, below: 0, kind: 'shell' }
              : { label: p.label, below: belowNow(p) });
            // The open tab's rows, read at every draw. The question stands in place of the
            // row it is about for as long as `armed` stands; the `ARM_MS` window belongs to
            // the key (`armStep`), never to the draw — the strip has no timer at the
            // window's end, and the question on screen and the arm a `^d` reads must agree.
            // A press past the window arms again. A row that has gone since (a node ended
            // by its own answer, a job the brain dropped) leaves its question standing on
            // its own, so the second `^d` is still answered — and finds nothing to stop.
            const rows = (): PanelRow[] => {
              const p = armed;
              const out: PanelRow[] = workRowsOf(asked, activeOnly).rows.filter((r) => r.group === tab).map((r) => (p && rowId(p) === r.id
                ? { id: r.id, text: question(p), tone: 'warn' as const }
                : { id: r.id, text: r.text, ...(r.detail !== undefined ? { detail: r.detail } : {}), ...(r.tone ? { tone: r.tone } : {}) }));
              // A question stands for its row whatever the strip folds: the row it names
              // has gone quiet since the key armed it, and the second `^d` is still
              // answered.
              if (p && !out.some((r) => r.id === rowId(p))) out.push({ id: rowId(p), text: question(p), tone: 'warn' });
              // An empty tab has no rows at all: the strip draws the panel's dim `none`
              // message in their place, and every key (the tabs' included) still runs, on
              // no row.
              return out;
            };
            // The tab strip: each tab with what it holds now — the rows it shows, and the
            // quiet ones it folds beside them — the open one current.
            const tabs = () => {
              const all = workRowsOf(asked).rows;
              const label = (name: string, g: WorkTab) => {
                const rowsOf = all.filter((r) => r.group === g);
                const hidden = activeOnly ? rowsOf.filter(quietWorkRow).length : 0;
                return { label: workTabLabel(name, rowsOf.length - hidden, hidden), current: tab === g };
              };
              return [label('Subagents', 'subagents'), label('Shells', 'shells')];
            };
            // Whether the strip folds any row now: the key that shows them exists only while
            // it would show something, and the hint names it.
            const foldsRows = () => workRowsOf(asked).rows.some(quietWorkRow);
            // Enter opens what is under the cursor — an empty tab has no row to open. The
            // strip stays up under the watch or the job view; a row already on screen does
            // nothing, and a subagent that waits on the person needs no watch: closing the
            // strip is all it takes, and its request block takes the keyboard.
            const openKey: PanelKeyDef = {
              key: 'return', label: 'open',
              run: (id) => {
                armed = null;
                if (!id) return undefined;
                if (id.startsWith('sub:')) {
                  const key = id.slice('sub:'.length);
                  const node = asked.tree.find((n) => n.key === key);
                  if (!node) return 'it has ended — nothing to open';
                  if (watchRef.current?.node === key) return undefined;
                  const child = asked.child(key);
                  if (child?.ask) { setPanel(null); return undefined; }
                  startWatch(key, node.label, child?.path ?? treePathOf(asked.tree, key));
                  return undefined;
                }
                const name = id.slice('shell:'.length);
                if (!shells().has(name)) return 'it is gone — nothing to open';
                if (pagerRef.current === JOB_PAGER_ID && jobPagerRef.current?.name === name) return undefined;
                openJobView(name);
                return undefined;
              },
            };
            // `ctrl+d`: a shell is killed, a subagent is stopped with what it started —
            // the strip's own stop, its words in the row's place. The first press arms the
            // row it names and the question stands there until the arm goes (a cursor
            // move, Esc, another row, a key of the strip's); a second press on that row
            // inside `ARM_MS` stops it, and one past the window arms it again.
            const stopKey: PanelKeyDef = {
              key: 'ctrl+d', label: 'stop/kill',
              run: (id) => {
                const row = id ?? '';
                if (!row) return undefined;
                let next: Pending;
                if (row.startsWith('shell:')) {
                  const found = shells().get(row.slice('shell:'.length));
                  if (!found) { armed = null; return 'it is gone — nothing to kill'; }
                  if (!found.running) { armed = null; return 'it has ended — nothing to kill'; }
                  next = { kind: 'shell', id: found.id };
                } else if (row.startsWith('sub:')) {
                  const key = row.slice('sub:'.length);
                  const node = asked.tree.find((n) => n.key === key);
                  if (!node) { armed = null; return 'it has ended — nothing to stop'; }
                  next = { kind: 'sub', key, label: node.label, below: node.below };
                } else return undefined;
                // The arm's key is the row it names: a press on another row arms that
                // row, and an arm the window has passed arms again.
                const step = armStep(armed ? { key: rowId(armed), at: armedAt } : null, rowId(next), askClock.now(), ARM_MS);
                if (!step.fire) {
                  armed = next;
                  armedAt = step.arm!.at;
                  host.notify();
                  return undefined;
                }
                const p = next;
                armed = null;
                if (p.kind === 'shell') {
                  // The kill runs for the ASK's owner — one-off id, whatever the screen
                  // shows (the owner is often a child, whose key is not the screen's).
                  // What its answer touches is keyed to that owner: the rows it refreshes
                  // and the brain's own words on the screen the person pressed the key on.
                  void client.killJob(asked.id, p.id).then((fate) => {
                    if ('refused' in fate) setError(fate.refused);
                    fetchJobs(asked.id);
                    host.notify();
                  });
                  host.notify();
                  return undefined;
                }
                if (!asked.tree.some((n) => n.key === p.key)) return `${p.label} has ended — nothing to stop`;
                void asked.stopChild(p.key).then((fate) => {
                  if (fate && 'refused' in fate) setError(fate.refused);
                  host.notify();
                });
                host.notify();
                return undefined;
              },
            };
            // The two tabs, both keys stepping to the other one. A tab switch lands the
            // cursor on another list of rows, so the arm goes with the move.
            const tabKeys: PanelKeyDef[] = (['left', 'right'] as const).map((key) => ({
              key, label: 'tabs', reset: true,
              run: () => { armed = null; tab = tab === 'subagents' ? 'shells' : 'subagents'; return undefined; },
            }));
            // `a` shows every row and folds the quiet ones back. The key exists only while
            // there is a row to fold (the keys getter), and its word says what pressing it
            // shows: `a all` while anything is hidden, `a work` while every row is up.
            const allKey: PanelKeyDef = {
              key: 'a',
              get label() { return activeOnly ? 'all' : 'work'; },
              run: () => { armed = null; activeOnly = !activeOnly; host.notify(); return undefined; },
            };
            openPanel({
              title: 'Work',
              look: 'bottom',
              follow: true,
              empty: 'none',
              // ↑ on the first row closes the strip, as Esc does — the ↓ door shut by the
              // key that led in, while the list has more than one row to walk.
              upAtTopCloses: true,
              rows,
              tabs,
              // A cursor move takes the arm away: the second `^d` acts on the row it
              // armed, never on another row the cursor walked to.
              onCursor: () => { armed = null; },
              // The armed row is the strip's question: Esc that closes the strip over a
              // watch closes the strip alone.
              asking: () => armed !== null,
              get keys() {
                // `a` only while it would show something: a key on screen acts.
                const showAll = foldsRows() ? [allKey] : [];
                // A tab with no row has nothing to open and nothing to stop, so the two
                // keys are withheld and the hint names only what acts. The armed row
                // counts as the tab's own: it is drawn there.
                return rows().length ? [openKey, stopKey, ...tabKeys, ...showAll] : [...tabKeys, ...showAll];
              },
            });
            host.notify();
          };
          // A plugin's command run from the chat: what it says is a note (display only,
          // never sent), a failure the chat's error line, and it may open a panel.
          const runPluginCommand = (name: string, cmd: PluginCommand, arg: string) => {
            setField('');
            // A plugin's failure names the class it was typed in (`/command mcp: …`); the
            // host's own `plugins` command is still its flat `/plugins: …`.
            const label = cmd.name.includes(':') ? `/command ${name}` : `/${name}`;
            const fail = (e: unknown) => { setError(redactSecrets(`${label}: ${(e as Error)?.message ?? String(e)}`)); host.notify(); };
            const ctx = {
              surface: 'chat',
              // The command's plugin speaks: its name in front, held while a turn runs.
              say: (text: string) => { void convRef.current?.pluginNote(`[${cmd.name.includes(':') ? cmd.name.slice(0, cmd.name.indexOf(':')) : name}] ${String(text ?? '')}`); },
              showMessage: (text: string) => (host.services as Record<string, any>).showMessage?.(text),
              error: (text: string) => { setError(redactSecrets(String(text ?? ''))); host.notify(); },
              openPanel,
              config: host.config,
            };
            try {
              const r = cmd.run?.(ctx, arg) as unknown;
              if (r && typeof (r as Promise<unknown>).then === 'function') (r as Promise<unknown>).catch(fail);
            } catch (e) { fail(e); }
            host.notify();
          };
          // The one set path of `/effort` and of the picker's level panel: the vocabulary
          // is the current model's own (`effortChoices`/`EFFORT_LEVELS`), `default` puts
          // the model's own back. A level the shape cannot say is refused whatever
          // `thinkingOf` would make of it, and the line is left as typed.
          const setEffort = (asked: string): boolean => {
            const ai = host.config.ai;
            const key = asked.trim().toLowerCase();
            // The model the conversation runs NOW, not the one the render that made this
            // panel drew: a model pick's push can land between the panel's rows and its
            // key (`ConvDraw.model` is the EFFECTIVE model the panel must judge).
            const levels = effortChoices(ai, convRef.current?.model ?? snap.model);
            if (key !== EFFORT_RESET && !levels?.includes(key)) {
              // A typo leaves the line as typed, as /auto, /notes and /mode do.
              setError(levels ? `/effort takes ${levels.join(', ')} or default (the model's own)` : NO_THINKING_SHAPE);
              return false;
            }
            setField('');
            // The brain sets the level, says it as a note and saves the session.
            void target().setEffort(key === EFFORT_RESET ? null : key).then((fate) => {
              if (fate && 'refused' in fate) setError(redactSecrets(fate.refused));
              host.notify();
            }, (e) => { setError(redactSecrets((e as Error).message)); host.notify(); });
            return true;
          };
          const runChatCommand = async (cmd: string) => {
            const [name, ...rest] = cmd.split(/\s+/);
            const arg = rest.join(' ');
            switch (name) {
              case 'auto': {
                // How much runs without a y/n, for this conversation. `reads`, `all` or
                // `off`; the bare command takes the next rung, as the key does.
                const want = autoCommand(arg);
                if (!want) { setError('/auto takes reads, all or off — or nothing to step to the next one'); return; }
                const next = want === 'cycle' ? nextAutoMode(shownAuto()) : want;
                void setAutoMode(next);
                setField('');
                host.notify();
                return;
              }
              case 'notes': {
                // How the steps are drawn, for THIS conversation. The config key is where
                // a conversation starts; this moves it from there and nothing is saved —
                // /clear comes back to the config's own answer. The bare command says
                // where things stand rather than toggling.
                const want = notesCommand(arg);
                if (!want) { setError('/notes takes step or open — or nothing to say which is on'); return; }
                const next = want === 'say' ? notesRef.current : want;
                setNotes(next);
                setField('');
                (host.services as Record<string, any>).showMessage?.(notesSaid(next));
                host.notify();
                return;
              }
              case 'mode': {
                // For the person; nothing is sent. `/mode panel|full` moves the
                // chat now, gives it the keyboard and remembers the choice; `/mode` alone says
                // where it is — in the chat, as a note (display only, like /memory's
                // list): a toast is drawn under a chat that covers the whole terminal.
                const v = arg.trim().toLowerCase();
                // `window` is answered with what happened, and nothing is saved: the word
                // stands for a drawing the two modes take on their own.
                if (v === 'window') {
                  setField('');
                  void target().note(`window is gone — the chat never covers a plugin's screen · /mode ${CHAT_MODES.join('|')}`);
                  host.notify();
                  return;
                }
                if (v && !(CHAT_MODES as readonly string[]).includes(v)) { setError(`/mode takes ${CHAT_MODES.join(', ')} — or nothing to say which is on`); return; }
                setField('');
                if (!v) {
                  // The mode says what was asked for and the drawing says the rest: `full`
                  // beside a plugin's screen it never covers, `panel` on a terminal with no
                  // room to divide.
                  const drawn = modeRef.current === 'panel' && layoutRef.current === 'full'
                    ? ' (no room for a panel — the chat has the terminal)'
                    : modeRef.current === 'full' && layoutRef.current === 'panel'
                      ? ' (sharing the terminal with the plugin\'s screen)'
                      : '';
                  void target().note(`the chat is in ${modeRef.current} mode${drawn} · /mode ${CHAT_MODES.join('|')}`);
                  host.notify();
                  return;
                }
                setMode(v as ChatMode);
                // The layout is remembered: saved the way `config set plugins.assistant.mode`
                // saves it (config.local.json), so the next start opens in it. The move
                // above is the session's either way; a write that fails says so.
                const saved = (host.services as Pick<HostServices, 'setConfig'>).setConfig('plugins.assistant.mode', v);
                if (!saved.ok) setError(`the chat moved, but the layout was not saved — ${saved.error}`);
                return;
              }
              // `/models` is `/model` under the spelling the comparator hosts split
              // (Claude Code says `/model`, OpenCode `/models`): one command, two
              // spellings — a person's fingers remember both.
              case 'models':
              case 'model': {
                // Whose model this conversation runs. The config defines the names; the
                // choice is the session's and is saved with it, never written back to the
                // config. `/model <name>` takes one, the bare command opens the panel; both
                // go through ONE set path (`set`), so the note, the save and the field are
                // the same. A switch drops the session's own thinking level as well: it
                // named a level of the OLD model's shape, and a new model may speak
                // another one — so the request asks the new model's own default.
                const ai = host.config.ai;
                const set = (asked: string): boolean => {
                  const key = asked.trim();
                  // The vocabulary is the conversation's own: a role word and a bare
                  // id resolve within the provider it is scoped to.
                  const got = modelChoice(ai, key, target().providerOf());
                  // A typo leaves the line as typed, as /auto, /notes and /mode do.
                  if ('error' in got) { setError(got.error); return false; }
                  setField('');
                  // The brain is told the CHOICE the person named — the word as typed —
                  // and the model itself is the brain's own to resolve (the same
                  // `modelChoice`), keep and save; its note names the row the word landed
                  // on. `null` is the reset — the config's own.
                  void target().setModel(got.model === null ? null : key).then((fate) => {
                    if (fate && 'refused' in fate) setError(redactSecrets(fate.refused));
                    host.notify();
                  }, (e) => { setError(redactSecrets((e as Error).message)); host.notify(); });
                  return true;
                };
                // The picker's second question, on a model that declares a thinking
                // shape: the model's own vocabulary (`effortChoices`/`EFFORT_LEVELS`) plus
                // the reset, with the row the session runs marked — the model pick just
                // reset the level to the model's own, so the reset is it. A pick goes
                // through `/effort`'s one set path. The gate is the declared shape, not a
                // level being named: a shape model that names no level is exactly when
                // the question matters.
                const question = (model = snap.model): PanelSpec | null => {
                  const rows = effortPanelRows(ai, model, snap.effortSet ?? null);
                  if (!rows) return null;
                  return {
                    title: 'Effort',
                    rows: (): PanelRow[] => rows,
                    keys: [{ key: 'return', label: 'use', run: (id) => { if (id !== null && setEffort(id)) setPanel(null); return undefined; } }],
                  };
                };
                const name = arg.trim();
                if (!name) {
                  // The panel over the conversation's place (`/status`, `/mcp`): the
                  // reset first, then per provider — the marked-default one first — a
                  // dim group header and that provider's models (`modelPanelRows`). The
                  // mark is the choice the session names (`modelSet`): the reset row
                  // while it names no model of its own. `return` takes the row under the
                  // cursor and closes.
                  setField('');
                  openPanel({
                    title: 'Model',
                    rows: () => modelPanelRows(ai, target().providerOf(), snap.modelSet),
                    keys: [{ key: 'return', label: 'use', run: (id) => {
                      if (id === null || !set(id)) return undefined;
                      // The picker asks for the effort next — over this panel, Esc back
                      // to it. A switch that skips the picker takes the model's own
                      // silently, and closes here. The shape is the picked model's, not
                      // the one the last push drew.
                      const next = question(modelRows(ai, target().providerOf()).find((r) => r.name === id)?.model ?? baseModel(ai) ?? snap.model);
                      if (next) return next;
                      setPanel(null);
                      return undefined;
                    } }],
                  });
                  host.notify();
                  return;
                }
                set(name);
                return;
              }
              case 'effort': {
                // The thinking effort this session's requests ask for, over the model's
                // own `effort` default (src/assistant/thinking.ts). The vocabulary is the
                // shape's own (`effortChoices`/`EFFORT_LEVELS`) and both paths go through
                // ONE set path (`setEffort`), so the note, the save and the field are the
                // same. `/effort <level>` takes one; the bare command opens the panel over
                // the conversation's place.
                const ai = host.config.ai;
                const levels = effortChoices(ai, snap.model);
                const name = arg.trim();
                if (!name) {
                  setField('');
                  // A model that declares no shape sends no thinking field at all: one
                  // note instead of a panel with nothing in it.
                  if (!levels) { void target().note(NO_THINKING_SHAPE); host.notify(); return; }
                  openPanel({
                    title: 'Effort',
                    rows: () => levels.map((level) => ({ id: level, text: level })),
                    keys: [{ key: 'return', label: 'use', run: (id) => { if (id !== null && setEffort(id)) setPanel(null); return undefined; } }],
                  });
                  host.notify();
                  return;
                }
                setEffort(name);
                return;
              }
              case 'log': {
                const svc = host.services as Record<string, any>;
                const shared = logShareMessage((svc.log?.read?.() ?? svc.logs ?? []) as string[], arg);
                if (shared) void send(shared); else setError('the log is empty — nothing to share');
                return;
              }
              case 'cd': {
                // The person's own move — like `!cd`, not the model's `cd` tool: free to
                // go anywhere with no roots configured, held to them by the real path
                // otherwise. It goes through the SAME `setCwd` as `!cd`, run_command's own
                // `cd` and the `cd` tool, so the project's instructions are read again
                // (`conv.onShellSet` → `refreshProject`) and the hint row shows it at once.
                const asked = arg.trim();
                setField('');
                const config = host.config as Record<string, unknown>;
                // The directory is the brain's: the verb moves it and answers where it is
                // now, so the note names the brain's answer, never a guess of ours. The
                // move and the note are one conversation's: the same target is asked twice
                // (identity at send) and its drop rule takes both out.
                const move = (to: CdTarget): void => {
                  const t = target();
                  void t.setCwd(to).then((fate) => {
                    if (fate === null) return;
                    if ('refused' in fate) { setError(redactSecrets(fate.refused)); host.notify(); return; }
                    void t.note(`now in ${fate.cwd}`);
                    host.notify();
                  }, () => { /* a lost brain says so in its own line */ });
                };
                if (!asked) {
                  // Bare `/cd`: back to the start directory (or the first root) — the
                  // same default `/clear` and `/new` reset to.
                  move({ kind: 'default' });
                  return;
                }
                if (asked === '-') { move({ kind: 'previous' }); return; }
                const here = cwdNow();
                if (here === undefined) { setError("/cd: the shell's directory is not known yet — the brain has not answered"); return; }
                try {
                  // The client resolves and checks the path against the roots as the brain
                  // holds it; the brain checks again by real path before it moves.
                  move({ kind: 'dir', dir: cdChatTarget(config, asked, here) });
                } catch (e) {
                  setError(`/cd: ${(e as Error).message}`);
                }
                return;
              }
              case 'workspace': {
                // The person's own look into the project's workspace — a note, never a
                // message: what the model wrote there is not the person's to send back.
                const ws = workspaceFor(host.config, snap.project ?? null, 'project');
                ensureWorkspace(ws);
                void target().note(workspaceNote(arg, ws, fence));
                setField('');
                host.notify();
                return;
              }
              case 'memory': {
                // The person's own view of the model's memory; nothing here reaches the
                // model. A `note` is a display-only message: `conv.api` — the model's
                // history — is not touched.
                // An accept is checked against the last listing the person saw (`shown`).
                // The lists and both writes are the brain's (its files are the session's
                // project's); the command decides what to show and what to remove from
                // them, here. A listing's numbers and hashes are what the person saw.
                // The whole flow is one conversation's: one target is asked every verb
                // (identity at send) and the drop rule takes each answer out when the
                // screen has left. What the brain WROTE stands — the verbs ran — but no
                // answer and no field is applied to the conversation now on screen.
                const t = target();
                void t.memory().then(async (data) => {
                  if (data === null) return;
                  // The rows cross the wire as they name themselves — the list reads the
                  // fact's words and its accept checks, and nothing of the file beside it.
                  const lists = { project: data.project, global: data.global, projectLabel: data.projectLabel };
                  const res = memoryCommand(arg, lists, memoryShownRef.current);
                  if (res.shown) memoryShownRef.current = res.shown;
                  if (res.forget?.length) {
                    memoryShownRef.current = null;
                    const fate = await t.forgetMemory(res.forget);
                    if (fate === null) return;
                    if ('refused' in fate) { setError(redactSecrets(fate.refused)); host.notify(); return; }
                  }
                  for (const a of res.accept ?? []) {
                    const fate = await t.acceptMemory([a]);
                    if (fate === null) return;
                    if ('refused' in fate) { setError(redactSecrets(fate.refused)); host.notify(); return; }
                  }
                  // The listing note is the target's too: its drop rule keeps the answer with the
                  // screen that asked.
                  void t.note(res.note);
                  setField('');
                  host.notify();
                }, () => { /* a lost brain says so in its own line */ });
                return;
              }
              case 'export': {
                // `/export [path]`: this session as a markdown document, rendered from its
                // journal (src/assistant/journal.ts, `exportMarkdown`), each subagent's journal
                // folded where it began — or, for a session that has none, from what its state
                // holds, saying the beginning may be missing. The path is the shell's directory's (`~` the home), a file named
                // after the session's own id when none is given. The person typed it, so there is no
                // y/n — that pause is for what the MODEL writes; what is there already is
                // never overwritten, and the file is the person's alone, as the session is.
                // The journal files are read here where they lie (the client is as entitled
                // to read them as the text editor is): no document crosses a wire and none
                // is cut to one, so the person's file is whole. Every rule the command runs
                // and every word it says is the host's own (src/assistant/export-command.ts,
                // the home the daemon's own `exportSession` runs).
                setField('');
                const msgs = (messages as unknown as Record<string, unknown>[]).filter((m) => m.role !== 'system');
                if (!msgs.some((m) => keepSpoke(String(m.role)))) { setError(exportNothing); return; }
                const id = snap.sessionId;
                const savedId = id ?? '';
                const title = snap.title || sessionTitle(msgs);
                let events: JournalEvent[] | null = null;
                // The brain names the journal's directory with the draw; a session with
                // none yet has no journal, and the command says what it exports instead.
                const home = snap.journalHome ?? null;
                try { events = home && savedId ? readJournal(journalPath(home, savedId)) : null; } catch { /* not an id — no journal */ }
                const { md, fromRows } = exportDoc({ title, id: savedId, events, rows: msgs, child: (childId) => { try { return readJournal(subJournalPath(home!, savedId, childId)); } catch { return null; } }, renderers: viewRenderers });
                const here = cwdNow();
                if (here === undefined) { setError(exportNoCwd); return; }
                const dest = exportDest(here, arg, savedId);
                try {
                  writeExport(dest, md);
                } catch (e) {
                  setError(exportRefusal(e, dest));
                  return;
                }
                // The line that says where it went is the brain's row, like every note;
                // the file the person asked for was written here.
                void target().note(exportDone(dest, fromRows));
                host.notify();
                return;
              }
              case 'title': {
                // `/title <text>` names this session — kept in its file, so a restart keeps
                // it; `/title` alone says what it is called, as a note (display only, like
                // `/mode`'s): a toast is drawn under a chat that covers the whole terminal.
                // Nothing is sent.
                const text = cutTitle(arg);
                setField('');
                if (!text) {
                  const now = snap.title || sessionTitle(messages as unknown as Record<string, unknown>[]);
                  const said = now ? `This session is «${now}» — /title <text> renames it` : 'This session has no title yet — /title <text> gives it one';
                  void target().note(said);
                  host.notify();
                  return;
                }
                // The brain owns the title: a live session's own conversation carries it
                // and its save keeps it, exactly as the picker's rename does. The answer
                // belongs to the session named at the call; one that moved is dropped.
                void target().rename(text).then((fate) => {
                  if (fate === null) return;
                  if ('refused' in fate) { setError(redactSecrets(fate.refused)); host.notify(); return; }
                  (host.services as Record<string, any>).showMessage?.(`Renamed to «${text}»`);
                  host.notify();
                }, (e) => { setError(redactSecrets((e as Error).message)); });
                return;
              }
              case 'resume': {
                // The saved sessions; with a number — go back to that one. The session
                // being left is written first, so it is on the list to come back to, and
                // the list is the brain's own read.
                setPendingScope(null);
                persist(convId());
                // A read that fails is the chat's own error line, as at every other call:
                // `/resume` awaited here, so a rejection would otherwise be unhandled.
                let all: SessionRow[];
                try { all = await refreshPickerRows(); } catch (e) { pickerReadFailed(e); return; }
                const list = projectSessions(all, snap.project ?? null);
                const n = Number(arg.trim());
                if (!arg.trim()) {
                  const lines = list.slice(0, 15).map((s, i) => `${i + 1}. ${s.title || '(untitled)'} — ${sessionWhen(s.updatedAt)}, ${s.turns} message${s.turns === 1 ? '' : 's'}${s.id === snap.sessionId ? ' · this one' : ''}`);
                  void target().note(lines.length ? `Sessions (newest first) — /resume <number> opens one:\n${lines.join('\n')}` : `No saved sessions in this project yet — ${firstGlyph(host.keys.sessions ?? []) || '/sessions'} shows every session`);
                  setField('');
                  host.notify();
                  return;
                }
                const pick = Number.isInteger(n) && n >= 1 ? list[n - 1] : undefined;
                if (!pick) { setError(`/resume takes a number from the list (1–${list.length})`); return; }
                openSession(pick.id, pick.title, pick.dir, false, `/${cmd.trim()}`);
                return;
              }
              case 'sessions':
                setField('');
                openPicker();
                return;
              case 'work':
                // For the person; nothing is sent. The picker of the subagents and
                // background shells that run beside the conversation.
                setField('');
                openWork();
                return;
              case 'pipeline':
              case 'schedule':
              case 'triggers': {
                // The person's own words for the pipelines, the schedules that start them
                // and the trigger bindings: nothing is sent, and each answer is a note (a
                // refusal the chat's error line), read through the brain's client verbs.
                // A `list` — the bare command too — opens the pipeline desk on its tab;
                // the desk draws the rows. The answer belongs to the conversation that
                // asked (the target is taken before the call), and a brain that is gone
                // runs nothing here.
                if (client.connection !== 'up') { setError(brainLostLine(client.connection) ?? 'the brain is gone'); return; }
                setField('');
                const deskTab: DeskTab | null = name === 'pipeline'
                  ? (parsePipelineLine(arg).kind === 'list' ? 'pipelines' : null)
                  : name === 'schedule'
                    ? (parseScheduleWords(arg).kind === 'list' ? 'schedules' : null)
                    : (parseTriggersLine(arg).kind === 'list' ? 'triggers' : null);
                if (deskTab !== null) { openDeskOn(deskTab); return; }
                const t = target();
                const project = snap.project ? { project: snap.project } : {};
                const answer = name === 'pipeline'
                  ? pipelineCommand(client, arg, { ...project, config: host.config })
                  : name === 'schedule'
                    ? scheduleCommand(client, arg, project)
                    : triggersCommand(client, arg);
                void answer.then((a) => {
                  if ('refused' in a) setError(redactSecrets(a.refused));
                  else void t.note(a.note);
                  host.notify();
                }, (e) => { setError(redactSecrets((e as Error).message)); host.notify(); });
                return;
              }
              case 'clear': {
                // The session is written and left for /resume — closed, so a restart does
                // not bring back what was just cleared; what follows is a new one. Both
                // are the brain's verbs: its close writes the file closed and releases the
                // lock, its new session makes the one the chat adopts.
                const prev = convRef.current;
                if (prev) renew(prev, 'clear');
                return;
              }
              case 'new': {
                // `/new` alone starts the chat's own fresh session; `/new @@<name>` starts
                // one that runs under that scope — the lens frozen at the start and saved
                // with the session. Anything else after `/new` is refused before any
                // session is left.
                const wanted = arg.trim();
                if (!wanted) { startNew(); return; }
                if (!wanted.startsWith('@@')) { setError('/new takes nothing, or @@<scope> — e.g. /new @@plainlog-journal'); return; }
                const name = wanted.slice(2).trim();
                if (!name) { setError('/new @@ needs a scope name — /scope lists them'); return; }
                const got = scopeForNew(name);
                if (!got.ok) { setError(`/new: ${got.message}`); return; }
                setField('');
                startNew(got.scope, got.note);
                return;
              }
              case 'fork': {
                // `/fork`: branch the conversation from here. What is said and sent so
                // far is copied into a session of its own (`… (fork)`), the chat goes
                // on in the branch, and the session left is written and kept as it is
                // — a running turn keeps going there (`leave`'s retire), the branch
                // starts from what is complete, its history's open turn closed the way
                // a stop closes it. Mid-turn is allowed.
                const at = convId();
                persist(at);
                // The branch is the brain's copy, built from the conversation as it
                // stands; its answer names the id the chat adopts while it still shows
                // the session the fork was asked for — the drop rule keeps it from a
                // screen that has moved on.
                void target().fork('fork').then((fate) => {
                  if (fate === null) return;
                  if ('refused' in fate) { setError(redactSecrets(fate.refused)); host.notify(); return; }
                  forkTo(at, fate.id);
                }, (e) => { setError(redactSecrets((e as Error).message)); });
                return;
              }
              case 'context':
                // For the person; nothing is sent and nothing joins the conversation.
                setField('');
                setContextOpen(true);
                return;
              case 'info':
                // `/info` is the head strip's own door: the same rows Ctrl+G unfolds, for a
                // person who would rather type the word than press the chord. It toggles the
                // strip and puts the keyboard on its rows (↑/↓, ⏎, Esc) — the field is empty
                // by the time a command runs, so the strip holds them until Esc folds it.
                setField('');
                setHeadOpen((v) => !v);
                setHeadCursor(-1);
                host.notify();
                return;
              case 'usage': {
                // `/usage [export]`: tokens spent — this session's live line over the
                // day/model tables. `export` copies the day × model block instead and
                // says what `services.copy` answered. Nothing is sent and nothing
                // joins the conversation.
                setField('');
                target().usageBlock(arg).then((text: string | null) => {
                  // The drop rule's own word: a reply for a screen that has left is
                  // dropped — nothing copied, nothing noted onto the screen that is up.
                  if (text === null) return;
                  if (arg.trim() === 'export') {
                    const done = (host.services as { copy?: (t: string) => { ok: boolean; error?: string } }).copy?.(text) ?? copyToClipboard(text);
                    if (!done.ok) { setError(`/usage: ${done.error}`); host.notify(); return; }
                    (host.services as Record<string, any>).showMessage?.(`Copied usage report — ${Array.from(text).length} chars`);
                  } else {
                    void target().note(text);
                  }
                  host.notify();
                }, (e: unknown) => { setError(redactSecrets((e as Error).message)); host.notify(); });
                return;
              }
              case 'diff':
                // For the person; nothing is sent and nothing joins the conversation.
                setField('');
                toggleDiff();
                return;
              case 'btw': {
                // `/btw <question>`: a quick side question about the conversation,
                // answered from it without joining it (src/assistant/btw.ts). The line
                // stays in ↑/↓ like every other — the question is ordinary prose — and
                // the ask runs at once, even while a turn is working.
                setField('');
                if (!arg) { void target().note('add a question after /btw'); host.notify(); return; }
                void target().btw(arg).then((fate) => {
                  if (fate === null) return;
                  if ('refused' in fate) { setError(redactSecrets(fate.refused)); host.notify(); }
                }, () => { /* a lost brain says so in its own line */ });
                return;
              }
              case 'copy': {
                // For the person; nothing is sent and nothing joins the conversation.
                const target = copyTarget(messages as { role?: string; content?: unknown }[], arg);
                if ('error' in target) { setError(target.error); return; }
                // The terminal's clipboard sequence where there is one, the platform's tool
                // where not (`services.copy`); what was copied is said here, once.
                const done = (host.services as { copy?: (t: string) => { ok: boolean; error?: string } }).copy?.(target.text) ?? copyToClipboard(target.text);
                if (!done.ok) { setError(`/copy: ${done.error}`); return; }
                setField('');
                (host.services as Record<string, any>).showMessage?.(`Copied ${target.what} — ${Array.from(target.text).length} chars`);
                host.notify();
                return;
              }
              case 'image': {
                // `/image <path>` attaches a file; `/image` alone, the clipboard's image. The
                // field held the command, so the token starts a fresh one.
                const raw = cmd.slice('image'.length).trim();
                if (!raw) { attachClipboard('command'); return; }
                const readings = pastedPaths(raw, { anyPath: true });
                let first: ImagesRead | null = null;
                for (const paths of readings) {
                  const r = readImages(paths);
                  first ??= r;
                  if (!r.images) continue;
                  setField(''); cursorRef.current = 0; // the token starts on a fresh field
                  attach(r.paths);
                  return;
                }
                const why = first && !first.images ? first.error : undefined;
                setError(`not attached: ${why ?? `no image at ${raw}`}`);
                return;
              }
              case 'status': {
                // The whole tree in the conversation's place (ask-children-spec.md (agent tree)): the
                // live nodes, then the ended ones. `x` asks to stop the node under the cursor
                // and `y` stops it, as the work strip's ctrl+d does; the question stands in
                // place of that row's text. The cursor follows its node. The resting rows
                // fold behind one summary line until `a` shows them. The live rows are
                // the push carrier's; the ended children and shells come from the `children`
                // verb, read again as the tree moves.
                setField('');
                const asked = target();
                refreshChildren();
                const shells = () => workShells(asked.id);
                let asking: string | null = null;
                // The resting rows stay folded until `a` shows them; the toggle lives as
                // long as this panel does — reopening folds again.
                const showResting = { current: false };
                // The question about a node that has ended is dropped where it is read, so the
                // hint and `x` come back.
                const pending = (): string | null => {
                  if (asking !== null && !asked.tree.some((n) => n.key === asking) && !(asking.startsWith('endedjob:') || shells().get(asking.replace(/^job:/, ''))?.running)) asking = null;
                  return asking;
                };
                const stopKeys: PanelKeyDef[] = [{
                  key: 'x', label: 'stop',
                  run: (id) => {
                    // The summary row is no node: nothing to stop there.
                    if (id === null || id === 'resting') return undefined;
                    if (id.startsWith('ended:') || id.startsWith('endedjob:')) return 'it has ended — nothing to stop';
                    if (id.startsWith('job:') && !shells().get(id.slice('job:'.length))?.running) return 'it has ended — nothing to stop';
                    asking = id;
                    return undefined;
                  },
                }];
                // ⏎ on a live row closes the panel and watches that node.
                const watchKey: PanelKeyDef = {
                  key: 'return', label: 'watch',
                  run: (id) => {
                    // The summary row is no node: nothing to watch there.
                    if (id === null || id === 'resting') return undefined;
                    if (id.startsWith('endedjob:')) { openJobView(id.slice('endedjob:'.length)); setPanel(null); return undefined; }
                    if (id.startsWith('job:')) { openJobView(id.slice('job:'.length)); setPanel(null); return undefined; }
                    if (id.startsWith('ended:')) return 'it has ended — nothing to watch';
                    const node = asked.tree.find((n) => n.key === id);
                    if (!node) return 'it has ended — nothing to watch';
                    const child = asked.child(id);
                    startWatch(id, node.label, child?.path ?? treePathOf(asked.tree, id));
                    setPanel(null);
                    return undefined;
                  },
                };
                // `a` shows the resting rows the summary line folds away, and folds them
                // back; the key exists only while there are rows to fold (the keys getter).
                const restingKey: PanelKeyDef = {
                  key: 'a', label: 'resting',
                  run: () => { showResting.current = !showResting.current; return undefined; },
                };
                const answerKeys: PanelKeyDef[] = [
                  { key: 'y', label: 'yes', run: (id) => {
                    const key = asking; asking = null;
                    if (key !== null && key === id) {
                      if (key.startsWith('job:')) {
                        const name = key.slice('job:'.length);
                        // The kill is the ask owner's — a one-off id: its answer lands
                        // keyed to that owner, never dropped whole by a guard meant for
                        // the screen's own conversation.
                        void client.killJob(asked.id, name).then((fate) => {
                          if ('refused' in fate) setError(fate.refused);
                          fetchJobs(asked.id);
                          host.notify();
                        });
                      } else {
                        void asked.stopChild(key).then((fate) => {
                          if (fate && 'refused' in fate) setError(fate.refused);
                          host.notify();
                        });
                      }
                    }
                    host.notify();
                    return undefined;
                  } },
                  { key: 'n', label: 'no', run: () => { asking = null; return undefined; } },
                ];
                openPanel({
                  title: 'Agents',
                  follow: true,
                  empty: 'no subagents here',
                  rows: () => agentsPanelRows(asked.tree, endedChildRows(), Date.now(), pending(), endedChildrenRef.current.endedShells, snap.model, { all: showResting.current }),
                  // The stop row stands: Esc that closes the panel over a watch closes
                  // the panel alone.
                  asking: () => pending() !== null,
                  get keys() {
                    if (pending() !== null) return answerKeys;
                    const keys = [...stopKeys, watchKey];
                    // `a` only while the fold would hide something: a key on screen acts.
                    if (hiddenResting(asked.tree, pending()).length > 0) keys.push(restingKey);
                    return keys;
                  },
                });
                return;
              }
              case 'scope': {
                // The scope the next `/subagent @name` start uses, in this chat only. Bare
                // lists the built-ins and the scopes found; none/off clears it; a name it
                // cannot resolve is an error and leaves the field and the pending choice.
                const wanted = arg.trim();
                if (!wanted) {
                  setField('');
                  void target().note(scopeListing(scopesNow(), pendingScopeNow()));
                  host.notify();
                  return;
                }
                const lower = wanted.toLowerCase();
                if (lower === 'none' || lower === 'off') {
                  setPendingScope(null);
                  setField('');
                  void target().note(scopeClearNote());
                  host.notify();
                  return;
                }
                const got = resolveScopeName(wanted, scopesNow());
                if (!got.ok) {
                  setError(`/scope: ${got.message}${got.reason === 'unknown' ? ' — /scope lists them' : ''}`);
                  return;
                }
                const name = got.scope.id;
                setPendingScope(name);
                setField('');
                void target().note(scopeSetNote(name));
                host.notify();
                return;
              }
              case 'subagent':
              case 'sub': {
                // A job of the person's beside the chat: each write asks, its answer a row of the
                // session. The prompt is the line's raw rest — its spacing and line breaks
                // reach the model — not the whitespace-split `arg`. Nothing here is a turn:
                // it is allowed while one runs.
                const line = parseSubagentLine(cmd.replace(/^\S+\s*/, ''));
                const say = (text: string) => (host.services as Record<string, any>).showMessage?.(text);
                if (line.kind === 'error') { setError(line.text); return; }
                const running = () => runningNodes(snap.tree);
                if (line.kind === 'list') {
                  setField('');
                  refreshChildren();
                  const now = running();
                  // The numbers name the rows the listing drew: the resting ones it folds
                  // away leave the labels too (unless `list all` drew every row), and are
                  // reached by label until shown.
                  listedRef.current = { id: convId(), labels: listedChildren(now, line.all === true).map((c) => c.label) };
                  void target().note(subagentListing(now, endedChildRows(), Date.now(), line.all ? { all: true } : undefined));
                  host.notify();
                  return;
                }
                if (line.kind === 'agents') {
                  setField('');
                  void (async () => {
                    let list: LoadedAgents;
                    try { list = (await loadedFresh()).agents; }
                    catch (e) { setError(redactSecrets((e as Error).message)); host.notify(); return; }
                    void target().note(agentListing(list, agentRowStanding));
                    host.notify();
                  })();
                  return;
                }
                if (line.kind === 'stop') {
                  const now = running();
                  const listed = listedRef.current?.id === convId() ? listedRef.current.labels : null;
                  const at = stopTargetIndex(now, line.target, listed);
                  const child = at < 0 ? undefined : now[at];
                  if (!child) { setError(`/subagent stop: no running subagent ${/^\d+$/.test(line.target) ? `numbered ${line.target}` : `«${line.target}»`} — /subagent lists them`); return; }
                  setField('');
                  void target().stopChild(child.node).then((fate) => {
                    if (fate && 'refused' in fate) setError(redactSecrets(fate.refused));
                    host.notify();
                  });
                  host.notify();
                  return;
                }
                if (line.kind === 'close') {
                  const now = running();
                  const listed = listedRef.current?.id === convId() ? listedRef.current.labels : null;
                  const at = closeTargetIndex(now, line.target, listed);
                  const child = at < 0 ? undefined : now[at];
                  if (!child) { setError(`/subagent close: no subagent ${/^\d+$/.test(line.target) ? `numbered ${line.target}` : `«${line.target}»`} — /subagent lists them`); return; }
                  setField('');
                  void target().closeChild(child.node).then((fate) => {
                    if (fate === null) { host.notify(); return; }
                    // The close's own refusal (a subtree that works) is printed as it words
                    // it; the end names the child it ended — a failed one hands over its
                    // last words (`said`, the brain's one line).
                    if ('refused' in fate) setError(redactSecrets(fate.refused));
                    else say(redactSecrets(fate.said ?? `«${child.label}» closed`));
                    host.notify();
                  }, (e) => { setError(redactSecrets((e as Error).message)); host.notify(); });
                  host.notify();
                  return;
                }
                if (line.kind === 'tell') {
                  const now = running();
                  const listed = listedRef.current?.id === convId() ? listedRef.current.labels : null;
                  const hit = tellTargetIndex(now, line.target, listed);
                  const numbered = /^\d+$/.test(line.target);
                  if (hit && 'many' in hit) { setError(`/subagent tell: «${line.target}» names more than one subagent — use a number: ${hit.many.join(', ')}`); return; }
                  if (!hit) {
                    const name = numbered ? listed?.[Number(line.target) - 1] : line.target;
                    const gone = name !== undefined && endedChildrenRef.current.ended.some((e) => e.label.toLowerCase() === name.toLowerCase());
                    setError(gone ? `/subagent tell: «${name}» has ended — it takes no more messages` : `/subagent tell: no subagent ${numbered ? `numbered ${line.target}` : `«${line.target}»`} — /subagent lists them`);
                    return;
                  }
                  const child = now[hit.at]!;
                  setField('');
                  void target().tellChild(child.node, line.text).then((fate) => {
                    if (fate === null) return;
                    if ('refused' in fate) { setError(`/subagent tell: ${redactSecrets(fate.refused)}`); host.notify(); return; }
                    // A child in the middle of something reads the message at its next
                    // step; an idle one starts a turn on it at once.
                    say(child.status === 'idle'
                      ? `message sent to «${child.label}»`
                      : `«${child.label}» is working — your message reaches it at its next step`);
                    host.notify();
                  }, (e) => { setError(redactSecrets((e as Error).message)); host.notify(); });
                  return;
                }
                if (line.kind === 'agent' && line.auto) { setError('--auto is refused for an agent: the agent\'s file says what it may do'); return; }
                if (line.withContext && !(snap.summary ?? '').trim()) { setError('no summary to hand over yet — /compact makes one, or start it without --with-context'); return; }
                // The start, for a prompt and for an agent file: the brain owns the
                // parent's journal line, the child's slot and its first turn. What the
                // child may change is the agent file's own `writes` (omitted — `ask`); a
                // plain prompt starts one that may write under each write's y/n. The
                // `--auto` flag or the agent file's capped mode is the spec's `autoMode`.
                const begin = (spec: Pick<ChildSpec, 'label' | 'prompt' | 'agent' | 'toolGroups' | 'skills' | 'preloadText' | 'model' | 'writes' | 'scope'>, mode: AutoMode | null, notes: string, onStarted?: () => void): boolean => {
                  const t = target();
                  void t.startChild({
                    kind: 'subagent', label: spec.label, prompt: spec.prompt, journalLine: `/${cmd.trim()}`,
                    ...(line.withContext ? { summary: snap.summary ?? '' } : {}),
                    ...(spec.agent ? { agent: spec.agent } : {}),
                    ...(spec.toolGroups ? { toolGroups: [...spec.toolGroups] } : {}),
                    ...(spec.skills ? { skills: [...spec.skills] } : {}),
                    ...(spec.preloadText ? { preloadText: spec.preloadText } : {}),
                    ...(spec.model ? { model: spec.model } : {}),
                    ...(spec.scope ? { scope: spec.scope } : {}),
                    writes: spec.writes ?? 'ask',
                    ...(mode ? { autoMode: mode } : {}),
                  }).then((fate) => {
                    if (fate === null) return;
                    if ('refused' in fate) { setError(`/subagent: ${redactSecrets(fate.refused)}`); host.notify(); return; }
                    setField('');
                    say(`subagent «${spec.label}» started`);
                    if (notes) void t.note(notes);
                    onStarted?.();
                    host.notify();
                  }, (e) => { setError(redactSecrets((e as Error).message)); host.notify(); });
                  return true;
                };
                if (line.kind === 'agent') {
                  void (async () => {
                    let found: LoadedAgents;
                    try { found = (await loadedFresh()).agents; }
                    catch (e) { setError(`/subagent @${line.name}: ${redactSecrets((e as Error).message)}`); host.notify(); return; }
                    const hit = resolveAgent(line.name, found);
                    if (!hit.ok) { setError(`/subagent @${line.name}: ${hit.message}`); host.notify(); return; }
                    const agent = hit.agent;
                    const id = agent.id;
                    const parsed = parseAgentArgs(agent.params, line.args);
                    if (!parsed.ok) { setError(`/subagent @${id}: ${parsed.message}`); host.notify(); return; }
                    const blocked = askBlockedBy(snap.pendingQuestion, parsed.missing);
                    if (blocked) { setError(blocked); host.notify(); return; }
                    // The scope files the effective scope resolves through now: the person's
                    // start records them beside the agent file, and the record covers both.
                    // A pending `/scope` choice overrides the file's own `scope:` for this
                    // start; an unknown one refuses the start and stays pending to be fixed.
                    const foundScopes = scopesNow();
                    const pending = pendingScopeNow();
                    const scopeName = pending ?? agent.scope;
                    const chain = scopeChainOf(scopeName ? { scope: scopeName } : {}, foundScopes);
                    let scope: ResolvedScope | undefined;
                    if (pending !== null) {
                      const resolved = resolveAgentScope(pending, foundScopes);
                      if (!resolved.ok) { setError(`/subagent: pending scope — ${resolved.message}`); host.notify(); return; }
                      scope = resolved.scope;
                    } else if (agent.scope) {
                      const resolved = resolveAgentScope(agent.scope, foundScopes);
                      if (!resolved.ok) { setError(`/subagent: @${id} ${resolved.message}`); host.notify(); return; }
                      scope = resolved.scope;
                    }
                    const recorded = { ...agent, scopes: chain };
                    // A scope's tool names replace the file's groups (#185): no group is
                    // named when a scope is resolved.
                    const groups = scope ? { groups: null, absent: [] as string[] } : agentToolGroups(agent, new Set(chatToolGroupOf().values()));
                    const mode = leashOf(agent.auto, scope?.auto ?? null, maxAutoOf(host.config));
                    // The file's role names the model the child runs, resolved within the
                    // conversation's provider; one that provider does not hold is a note,
                    // and the work starts on the conversation's model. A scope's `model:` is a
                    // model ref — a class climbs the ladder within that provider and a
                    // `<provider>/<id>` ref resolves against the provider it names.
                    const started = scope?.model
                      ? resolveModelRef(host.config.ai, parseModelRef(scope.model), target().providerOf())
                      : roleStart(host.config.ai, agent.model, target().providerOf());
                    const typed = `/${cmd.trim()}`;
                    // The file's `skills:` first, then the scope's `skills-list:`; they preload
                    // only under the scope's `preload` mode (or with no scope): `listed` shows
                    // the index alone and `none` drops both.
                    const names = preloadNames(agent.skills, scope ?? null);
                    const wantsPreload = !scope || scope.skills === 'preload';
                    const readPreload = (): Preload => (wantsPreload ? preloadSkills(names, id, skillsFound) : { ok: true, skills: [], text: '' });
                    // The person's start is what trusts a file: their own file is recorded at
                    // the start, a project's after a y/n on its first start (or its change).
                    const launch = async (values: Record<string, string>): Promise<void> => {
                      // A skill the file names that is missing or not trusted fails the start before anything is asked.
                      const early = readPreload();
                      if (!early.ok) { setError(`/subagent: ${early.message}`); host.notify(); return; }
                      const asks = agent.source.kind === 'project' && !agentTrusted(recorded);
                      if (asks) {
                        if (snap.pendingConfirm || snap.pendingQuestion) { setError('answer the open question first'); return; }
                        setField('');
                        let yes: boolean | null;
                        try { yes = await target().askConfirm(agentTrustRequest(agent, id, mode, agentChanged(recorded), scope)); }
                        catch (e) { setField(typed); refused(e); return; }
                        if (yes === null) { setField(typed); host.notify(); return; }
                        if (!yes) { void target().note(`@${id} was not started: its file is not trusted.`); host.notify(); return; }
                      }
                      // The bodies are read again after the question: what starts is what is trusted now.
                      const loaded = asks ? readPreload() : early;
                      if (!loaded.ok) { setError(`/subagent: ${loaded.message}`); host.notify(); return; }
                      // The file is recorded once the start took place: a refused start trusts nothing,
                      // and the record covers THIS object's bytes — one read pair, the law line at `recordAgentStart`.
                      const refusedByFailed = failedLabelRefusal(running(), id);
                      if (refusedByFailed) { setError(refusedByFailed); host.notify(); return; }
                      begin({ label: uniqueLabel(id, running().map((c) => c.label)), prompt: fillPrompt(agent, values), agent: agentRef(agent, id), ...(groups.groups ? { toolGroups: groups.groups } : {}), ...(loaded.skills.length ? { skills: loaded.skills } : {}), ...(loaded.text ? { preloadText: loaded.text } : {}), ...(started.model ? { model: started.model } : {}), ...(scope ? { scope } : {}), writes: scope?.writes ?? agent.writes ?? 'ask' }, mode, [absentGroupsNote(id, groups.absent), preloadNote(id, loaded.skills), ignoredSkillsNote(id, wantsPreload, names, scope), started.note ?? '', scope ? `scope: ${scope.name}` : ''].filter(Boolean).join('\n'), () => { recordAgentStart(agent, chain); loadedDrop(); if (pending !== null) clearPendingScope(pending); });
                    };
                    if (!parsed.missing.length) { void launch(parsed.values); return; }
                    // One free-text block per missing parameter, in the declared order: the
                    // session's question slot, drawn in the field's place. Esc, or a dismissed
                    // question, cancels the start and gives the typed line back.
                    setField('');
                    void (async () => {
                      const values = { ...parsed.values };
                      for (const name of parsed.missing) {
                        let done: AskState | null;
                        try { done = await target().askUser([{ question: `Value for «${name}»`, header: `@${id}: ${name}`, options: [] }]); }
                        catch (e) { refused(e); setField(typed); host.notify(); return; }
                        if (done === null) { setField(typed); host.notify(); return; }
                        const text = done.cancelled ? '' : (done.answers[0]?.other ?? '').trim();
                        if (!text) { setField(typed); host.notify(); return; }
                        values[name] = text;
                      }
                      await launch(values);
                    })();
                  })();
                  return;
                }
                // A live failed child holding the label this line would take refuses the
                // start: the same brief re-run as a duplicate is what `tell` resumes
                // instead. The check is the base cut, before `subagentLabel` suffixes;
                // every other collision keeps today's suffixing.
                const refusedByFailed = failedLabelRefusal(running(), baseSubagentLabel(line.prompt));
                if (refusedByFailed) { setError(refusedByFailed); return; }
                const label = subagentLabel(line.prompt, running().map((c) => c.label));
                begin({ label, prompt: line.prompt }, line.auto ? 'all' : null, '');
                return;
              }
              case 'skill': {
                // The person's load: the skill's body, framed, goes to the model
                // with the person's text as one message. A project skill asks first unless
                // it stands recorded and the record holds the bytes read; the bytes recorded
                // and sent come from a second read after the yes, and must hash equal to the
                // content the person was asked about.
                const line = parseSkillLine(cmd.replace(/^\S+\s*/, ''));
                if (line.kind === 'error') { setError(line.text); return; }
                void (async () => {
                  let found: LoadedSkills;
                  try { found = (await loadedFresh()).skills; }
                  catch (e) { setError(`/skill: ${redactSecrets((e as Error).message)}`); host.notify(); return; }
                  if (line.kind === 'list') {
                    setField('');
                    void target().note(skillListing(found, skillState));
                    host.notify();
                    return;
                  }
                  const hit = resolveSkill(line.name, found);
                  if (!hit.ok) { setError(`/skill ${line.name}: ${hit.message}`); host.notify(); return; }
                  const trust = line.kind === 'trust';
                  const listed = hit.skill;
                  const id = listed.id;
                  if (snap.pendingConfirm || snap.pendingQuestion) { setError(skillOpenQuestion); host.notify(); return; }
                  if (snap.busy) { setError(skillBusy); host.notify(); return; }
                  // A skill a plugin serves over MCP reads through the plugin's own hand,
                  // never a directory here: the daemon's verbs own the record, the ask and
                  // the frame, and the person's line goes to them as it stands.
                  if (listed.source.kind === 'mcp') {
                    let out: SkillLoadOutcome;
                    try { out = trust ? await client.skillTrust(convId(), id) : await client.skillLoad(convId(), id, line.text); }
                    catch (e) { setError(`/skill ${id}: ${redactSecrets((e as Error).message)}`); host.notify(); return; }
                    // A refusal keeps the line as typed, as every other refusal here does.
                    if (out.ok === 'refused') { setError(redactSecrets(out.error)); host.notify(); return; }
                    if ('note' in out) void target().note(out.note);
                    setField('');
                    loadedDrop();
                    host.notify();
                    return;
                  }
                  // A disk skill below: its directory is read again, and the flow is the
                  // local one (a served skill never reaches it). The row is the list's own —
                  // `resolveSkill` answers the row it matched, whose `standing` the list
                  // stamped — and its type widens that field away.
                  const disk = listed as DiskLoadedSkill;
                  const typed = `/${cmd.trim()}`;
                  const read = () => {
                    const r = rereadSkill(disk);
                    return r.ok ? { ok: true as const, skill: { ...disk, ...r.skill } as DiskLoadedSkill } : { ok: false as const, message: r.message };
                  };
                  const first = read();
                  if (!first.ok) { setError(`/skill ${id}: ${first.message}`); host.notify(); return; }
                  let skill = first.skill;
                  // The gate guards the bytes it sends: the row's standing (what the daemon
                  // listed) AND the record against the content read just now — a row that
                  // stands recorded while the directory has moved still asks.
                  if (skill.source.kind === 'project' && (skill.standing !== 'recorded' || !skillTrusted(skill))) {
                    setField('');
                    let yes: boolean | null;
                    try { yes = await target().askConfirm(skillTrustRequest(skill, id, skillChanged(skill), trust), 'skill'); }
                    catch (e) { setField(typed); refused(e); return; }
                    if (yes === null) { setField(typed); host.notify(); return; }
                    if (!yes) { void target().note(skillNotTrustedNote(id, trust)); host.notify(); return; }
                    const again = read();
                    if (!again.ok || again.skill.hash !== skill.hash) {
                      void target().note(skillMovedNote(id, trust));
                      host.notify();
                      return;
                    }
                    skill = again.skill;
                    if (!recordSkillLoad(skill)) { void target().note(recordRefusedNote(`skill «${id}»`)); host.notify(); return; }
                    loadedDrop();
                  } else if (skill.source.kind === 'person') { recordSkillLoad(skill); loadedDrop(); }
                  if (trust) {
                    setField('');
                    void target().note(skill.source.kind === 'plugin' ? skillPluginTrustNote(id) : skillTrustedNote(id, skill.files));
                    host.notify();
                    return;
                  }
                  const framed = `${frameSkill(skill, skill.body)}\n\n${line.text || SKILL_DEFAULT_TEXT}`;
                  // The line is the command, and it is in ↑ already: a send takes the
                  // field, as a message typed there does.
                  setField('');
                  const sent = await send(skillTyped(id, line.text), { skill: { id, source: skill.source.kind, path: skill.path, hash: skill.hash, framed } });
                  if (sent) loadedDrop();
                  if (!sent) {
                    setField(typed);
                    // A lost brain already says its own line above: the dictated words are
                    // not overwritten by this path's own account of the send.
                    if (!brainLostLine(client.connection)) setError(skillSendFailed);
                    host.notify();
                  }
                })();
                return;
              }
              case 'command': {
                // The chat's ONE door to a plugin command: `/command <name> [args…]`.
                // A flat `/name` is not one of the chat's commands: the default case below
                // points it here. A
                // client-loaded command runs through the same code the flat form used
                // (`runPluginCommand`, byte for byte); a brain-only one says where it
                // lives; an unknown name and a bare `/command` get the list, in this form.
                const [want = '', ...more] = arg.trim().split(/\s+/).filter(Boolean);
                if (!want) { setError(`/command <name> [args…] — ${pluginCommandHelp()}`); return; }
                const hit = pluginCommandNamed(want);
                if (hit?.cmd) { runPluginCommand(want.toLowerCase(), hit.cmd, more.join(' ')); return; }
                if (hit?.daemon) { setError(redactSecrets(daemonOnlyCommandRoute(hit.daemon))); return; }
                setError(`/command: no plugin command «${want}» — ${pluginCommandHelp()}`);
                return;
              }
              case 'compact': compactNow(); return;
              case 'exit': closeChat(); return;
              default: {
                const wanted = String(name ?? '');
                // The host's own chat command (`/plugins`) keeps its flat name and runs as
                // it always did — it is the host's, not a plugin's.
                const own = hostChatCommands().find((p) => p.name === wanted.toLowerCase());
                if (own) { runPluginCommand(own.name, own.cmd, arg); return; }
                // A bare `/name` for a known plugin command — runnable or daemon-only —
                // points at the class instead of running or reading as unknown.
                const hit = pluginCommandNamed(wanted);
                if (hit) {
                  const form = hit.cmd ? wanted.toLowerCase() : hit.daemon!;
                  setError(`plugin commands run as /command <name> — try /command ${form} …`);
                  return;
                }
                const available = [...CHAT_COMMANDS, ...hostChatCommands().map((p) => p.name)].map(c => `/${c}`).join(', ');
                setError(`unknown command /${name} — available: ${available}; ${pluginCommandHelp()}`);
                return;
              }
            }
          };

          // Which side has the keyboard (docked and open). Patched into the store at once,
          // like `open`: the App reads it for the footer and the title bar's mark.
          const setFocus = (next: 'chat' | 'plugin') => {
            if (next !== 'chat') disarmEsc();
            setFocusState(next);
            focusRef.current = next;
            publish({ focus: next });
            host.notify();
          };

          // Closing does NOT abort the stream: the chat component is always mounted, the
          // answer finishes «in the background» and is visible on re-open. Session is not
          // cleared. Closing via Esc//exit just disarms the exit and hides the panel.
          // Docked, "closed" is COLLAPSED: the panel folds away and the plugin gets the
          // keyboard; the conversation and a running turn carry on.
          // A pending y/n or question is NOT answered by closing — folding the chat away
          // (Ctrl+], the collapse key) is not a "no". It stays pending, the closed chat
          // says it is waiting (`statusRow`), and opening it shows it again. Esc still
          // declines or dismisses it first, in the handler, before Esc Esc can close;
          // `/exit` cannot be typed while one is up.
          const closeChat = () => {
            disarmEsc();
            setPager(null);
            setPicker(null); // its rows were read for this visit; the key reads them anew
            setDesk(null); // its data was read for this visit; the key reads it anew
            dropPanel();
            persist(convId()); // the draft too
            setOpen(false);
            openRef.current = false; // the background flush may fire before the next render
            publish({ open: false });
            setFocus('plugin');
          };

          // Opening the chat continues the conversation whatever the screen shows: what
          // is on screen reaches the model at the end of every request
          // (`screenNow`), and a person who wants a fresh conversation says /clear.
          // Docked, opening is expanding — and the keyboard comes with it.
          const openChat = (initialText?: string) => {
            setOpen(true);
            openRef.current = true;
            setUnread(0);
            unreadRef.current = 0;
            setFocusState('chat');
            focusRef.current = 'chat';
            publish({ open: true, unread: 0, focus: 'chat' });
            // A session that never began has no line of its own to clear: the mount's
            // failure stays where the person can read it.
            if (convRef.current) setError(null);
            // Only a caller that brings text replaces the field: re-opening the chat
            // keeps the draft the person left in it.
            if (initialText !== undefined) {
              setInput(initialText);
              inputRef.current = initialText;
              setCursor(Array.from(initialText).length);
            }
            // A watch whose node ended while the chat was away opens on the session.
            if (watchRef.current?.ended != null) endWatch();
            void convRef.current?.markSeen(); // the session's end is on screen now
            disarmEsc();
            host.notify();
            // The text a caller brought is sent, not left in the field: an `:ask` line
            // takes the field as a message typed there does.
            if (initialText?.trim()) {
              setInput('');
              inputRef.current = '';
              setCursor(0);
              send(initialText);
            }
          };

          // `/mode`: the chat moves and keeps everything it holds (the App's slots do not
          // change with it — src/runtime/app.tsx); it comes up open, with the keyboard.
          const setMode = (next: ChatMode) => {
            setModeState(next);
            modeRef.current = next;
            publish({ mode: next });
            openChat();
          };

          // Ctrl+] (`chatFocus`) and the collapse key (`chatCollapse`), taken by the App
          // before any handler. Docked: Ctrl+] brings a collapsed panel back with the
          // keyboard, else moves the keyboard to the other side; the collapse key folds
          // the panel away (the plugin gets the keys) and brings it back. With the whole
          // terminal Ctrl+] opens the chat or closes it — the plugin has the keyboard
          // whenever the chat is not over it — and the collapse key is nobody's. A panel
          // asked for on a terminal with no room to divide answers both keys: the person
          // asked for a panel, and the key that folds one must not go dead.
          const panelKey = (which: 'focus' | 'collapse'): boolean => {
            if (layoutRef.current !== 'panel') {
              if (which === 'collapse' && modeRef.current !== 'panel') return false;
              if (openRef.current) closeChat(); else openChat();
              return true;
            }
            if (!openRef.current) { openChat(); return true; }
            if (which === 'collapse') { closeChat(); return true; }
            setFocus(focusRef.current === 'chat' ? 'plugin' : 'chat');
            return true;
          };
          // A press on the screen tells the chat which pane it landed in: a docked
          // panel's keys follow it — inside the panel the chat's, outside it the
          // plugin's. With the whole terminal the chat IS the screen: no handoff.
          const pointer = (x: number, y: number) => {
            const at = chatRectRef.current;
            if (!openRef.current || !at || layoutRef.current !== 'panel') {
              const why = !openRef.current ? 'the chat is closed' : !at ? 'no dock' : 'the chat has the terminal';
              (host.services as Record<string, any>).pushLog?.(`[pointer] (${x},${y}) ignored: ${why}`);
              return;
            }
            const next = inRect(at, x, y) ? 'chat' : 'plugin';
            if (next !== focusRef.current) setFocus(next);
            (host.services as Record<string, any>).pushLog?.(`[pointer] (${x},${y}) → ${next}`);
          };

          // Ctrl+C / Ctrl+D / Ctrl+Z are the App's (src/runtime/exit-keys.ts: a second
          // press exits or suspends), taken before any handler — a pending y/n or an
          // open question would swallow them. The open chat speaks first:
          // - Ctrl+C with a turn or a `!command` running stops it, exactly as Esc does
          //   (a pending y/n is declined and a question dismissed first, or the turn
          //   would wait on them forever) — 'handled', and nothing is armed; while a
          //   child is watched it stops nothing and arms the exit, as with no turn running;
          // - Ctrl+D in a field with text is the editor's forward delete — 'field', and
          //   the key goes to the handler below; in an empty field it arms the exit.
          // Any of the three disarms Esc's own exit, as every other key does.
          const ctrlKey = (key: { name?: string; ctrl?: boolean; meta?: boolean }): 'handled' | 'field' | undefined => {
            // Docked with the plugin at the keys, these are the plugin's side's, as with
            // the chat closed.
            if (!openRef.current || (layoutRef.current === 'panel' && focusRef.current !== 'chat')) return undefined;
            disarmEsc();
            // Ctrl+C stops what can be stopped — exactly as Esc does and nothing armed.
            // The claim is `snap.canStop`, the same field the hint row draws, never
            // `snap.busy`: a run that goes on after its abort holds NO keys (the person
            // can always leave). Not while a watch is up: the session's turn is not what
            // the person is looking at.
            if (key.name === 'c' && snap.canStop && !watchRef.current) { client.stop(convId(), keyGlyph({ name: 'c', ctrl: true })); return 'handled'; }
            // A plugin's panel holds every key while it is drawn: a chord one of its keys
            // spells — the work picker's `ctrl+d` kill — is the panel's key, never the
            // exit arm's, and goes on to the panel below. Everything else arms as ever.
            if (panelRef.current && panelKeys(panelRef.current).some((def) => def.key.includes('+') && isKey(canonicalBinding(def.key), key))) return 'field';
            // The diff panel's own chord — the half-page `^d` — is the panel's key whenever
            // the panel takes the keyboard: it scrolls the panel and never arms the exit,
            // as a plugin panel's chord does.
            if (diffTakesKeys() && DIFF_ACTIONS.some((a) => isKey(host.keys[a] ?? [], key))) return 'field';
            if (key.name === 'd' && inputRef.current !== '') return 'field';
            return undefined;
          };
          // What the app itself holds, and what the chat shows: read before the strip, the
          // grace and every key decide anything. A subagent's y/n counts only while it is
          // drawn: the conversation list is what the chat shows, and the conversation
          // itself asks nothing. Its block stands in the field's place when the field is
          // empty, else as the notice line above the field. Under the runtime's own panel
          // (`:plugins`) it is not drawn either: that panel holds the keys, and a `y`
          // meant for the block would go to the panel's row.
          const hostKeys = () => (host.services as { hostKeys?: () => { panel: boolean; line: boolean } }).hostKeys?.() ?? { panel: false, line: false };
          const childAskNow = (): AskOffered | null => {
            if (snap.pendingConfirm || snap.pendingQuestion || pickerRef.current || deskRef.current || panelRef.current || contextOpenRef.current || pagerShownRef.current || watchRef.current || hostKeys().panel) return null;
            return snap.ask && snap.ask.path.length ? askFrom(snap.ask) : null;
          };
          const fieldEmpty = () => inputRef.current === '' && bangLevelRef.current === 0;
          // The `?` key: no chord, a character.
          const isHelpKey = (key: { name?: string; ctrl?: boolean; meta?: boolean }): boolean => key.name === HELP_KEY && !key.ctrl && !key.meta;
          // Whether core's help modal is up: `?` opens the help's own key dialog there,
          // so the chat's screens never open a second one that the help's copy of the
          // frame would cover.
          const helpModalUp = (): boolean => !!(host.store as { help?: { helpModal?: boolean } }).help?.helpModal;
          // `?` opens the question block's dialog only while its typing field is empty
          // (or absent: the option list, the submit page); with text there it types.
          const askHelpOpens = (state: AskState, key: { name?: string; ctrl?: boolean; meta?: boolean }): boolean => {
            if (!isHelpKey(key) || helpModalUp()) return false;
            const q = state.questions[state.index];
            const d = state.drafts[state.index];
            return !q || !d || !d.typing || d.text === '';
          };
          // Whether the diff panel takes the keyboard now — the ONE gate its keys share:
          // the viewer is drawn (its split, or its fullscreen shape) and nobody else wants
          // the keyboard — the field is empty (the fullscreen drops that clause: its frame
          // shows no field and holds its keys whatever a draft holds), and no y/n, question
          // or `:` line stands over the panel. The dispatcher reads it and so do the exit
          // keys: a key the panel takes never arms them.
          const diffTakesKeys = (): boolean =>
            diffOpenRef.current && (diffShownRef.current || diffFullRef.current)
            && (fieldEmpty() || diffFullRef.current) && !snap.pendingConfirm && !snap.pendingQuestion && !childAskNow() && !hostKeys().line;
          // The typing grace a question owes the person's sentence (ask-children-spec.md
          // (subagent y/n)): it takes the keyboard only once the last key the chat took is
          // older than ASK_GRACE_MS, and never while the `:` line is open — a half-written
          // command is a long thought.
          const graceLeft = (): number => ASK_GRACE_MS - (askClock.now() - lastKeyAt.current);
          // The grace takes the keyboard only once the last key the chat took is older than
          // `ASK_GRACE_MS` (ask-children-spec.md (subagent y/n)) — every key the chat takes
          // while editing counts, Tab, ↑/↓ recall and token-Backspace included, whatever the
          // field holds after it. Only a half-written `:` command is a sentence of its own,
          // held in its line's place.
          const claimHeld = (): boolean => hostKeys().line || graceLeft() > 0;
          // The session's own question, held.
          const ownHeld = (): boolean => claimHeld() && !!snap.pendingQuestion;
          // Any question the grace holds back — the session's own or a subagent's.
          const questionHeld = (): boolean => claimHeld() && (!!snap.pendingQuestion || childAskNow()?.kind === 'ask');
          // A key the chat took for the person's own composition is typing: it puts the
          // claim a further ASK_GRACE_MS away, and the tick re-arms the one-shot timer. A
          // key another holder took — a block, a picker, a panel, the pager, a watch —
          // reaches neither (the handler stamps after those branches, before its own).
          const stampTyping = (): void => {
            lastKeyAt.current = askClock.now();
            if (snap.pendingQuestion || childAskNow()) setGraceTick((n) => n + 1);
          };
          // What the collapsed panel says of the running turn — on the plugin's bottom row
          // (the App draws it there) or on the one row a bottom panel keeps. The key that
          // brings the panel back, from its binding.
          // A y/n or a question left pending when the chat was closed says so wherever the
          // chat was — on the footer row where it had the terminal too (Ctrl+] closes
          // there, and the question must not be forgotten behind it).
          const focusCap = bindingGlyph(host.keys.chatFocus);
          const waiting = !open && !!snap.ask;
          const statusRow = !open && (layout === 'panel' || waiting)
            ? renderChatStatus({ theme: host.config.theme as never, streaming, toolLabel, phase, verb, elapsed: elapsedMs, keyHint: focusCap ? `${focusCap} chat` : '', waiting, question: questionHeld() })
            : null;
          // The App draws that status on the plugin's footer row as a component that ticks
          // by itself (`liveChatStatus`), reading what this render built — so the seconds
          // move without the whole App, the plugin's surface with it, being redrawn for
          // them. The App is asked to redraw only when the status comes or goes: a turn
          // starts or ends collapsed, or starts or stops waiting on the person.
          const collapsedBusy = layout === 'panel' && !open && !waiting && (streaming || !!toolLabel);
          const statusRef = ui.useRef<unknown>(null);
          statusRef.current = statusRow;
          ui.useEffect(() => { host.notify(); }, [collapsedBusy, waiting]);
          // `footerStatus`: the status goes on the plugin's footer row (not on a bottom
          // panel's own strip), and it names the key that brings the chat back — the
          // footer's `F chat` beside it would say "chat" twice.
          // With Ctrl+]'s action unbound the status names no key, and the footer's own
          // hint is the only way back that is said.
          const footerStatus = statusRow != null && dock?.side !== 'bottom' && !!focusCap;
          // What the block of a subagent's request is made of: a y/n or a question.
          const blockOf = (o: AskOffered) => o.kind === 'confirm' ? { confirm: { ...o.request, path: o.path } } : { question: o.request.state };
          // The identity of the ask a block or a watch draws: the y/n's request, or the
          // child question's state, carries the one the brain parked.
          const offeredAskId = (o: AskOffered | null): string | undefined =>
            o?.kind === 'confirm' ? o.request.identity?.askId : o?.request.identity?.askId ?? o?.request.state.identity?.askId;
          // The line that says a request waits outside the field, and how it is answered.
          const waitsText = (o: AskOffered, how: string): string =>
            o.kind === 'ask' ? `⏸ a question from «${o.owner.label}» waits — ${how} to answer` : `⏸ ${o.path.join(' › ')} waits for a y/n — ${how} to answer`;
          // An answer to a subagent's question counts after the pause (`askGuard`) for its first
          // key; once a key has counted, the rest of the answer is typed without it.
          const askTaken = (req: object, armed: boolean): boolean => {
            if (childTypedRef.current === req) return true;
            if (!armed) return false;
            childTypedRef.current = req;
            return true;
          };
          // The rows a subagent's block needs at a width, with the session's plan or without.
          // The queue's share is the strip's real row count (`queueStripRows`): one per
          // own and one per authored queued line, plus the `◆` rows the waiting inbox
          // items draw — the same rule `chatRoom` measures by.
          const childBlockRows = (child: AskOffered, w: number, plan: boolean): number =>
            pendingChatRows({ width: w, ...blockOf(child), todo: plan && child.kind === 'confirm' ? planNow() : [], promises: plan && child.kind === 'confirm' ? promisesNow() : [], queued: queueStripRows(queued, snap.inboxDrawn ?? []) });
          // The most rows a docked panel can be given: past it the plugin has less than its
          // least. A chat that is not docked has no such limit.
          const dockLimit = (): number => !dock ? Infinity : dock.side === 'bottom' ? dock.region.height + dock.panel.height - PLUGIN_MIN_ROWS : dock.panel.height;
          // How a subagent's y/n is shown at a width: the block in the field's place when the
          // field is empty and it fits the rows a docked panel can be given (it may grow the
          // panel, never so far that the chat leaves the dock; the plan gives way first), else
          // the notice line above the field.
          const childShape = (w: number): 'block' | 'notice' | null => {
            const child = childAskNow();
            if (!child) return null;
            if (!fieldEmpty()) return 'notice';
            return childBlockRows(child, w, false) > dockLimit() ? 'notice' : 'block';
          };
          // A subagent's question that would stand in the field's place, held.
          const childHeldNow = (child: AskOffered | null = childAskNow(), w = dock?.panel.width ?? width): boolean =>
            claimHeld() && !!child && child.kind === 'ask' && childShape(w) === 'block';
          // Read once for the whole render: a question stands in the field's place only
          // once the grace lets it through.
          const ownHeldNow = ownHeld();
          const childHeld = childHeldNow();
          // The y/n the watch shows: the oldest parked in the watched node or below it. None once
          // the node has ended.
          const watchAskNow = (): AskOffered | null => {
            const w = watchRef.current;
            if (!w || w.ended !== null) return null;
            const child = convRef.current?.child(w.node);
            return child?.ask ? askFrom(child.ask) : null;
          };
          // A request parked OUTSIDE the watched node's subtree waits elsewhere: the watch
          // strip carries its notice beside the state row — under its block too — so both
          // the render's `notice` and `needRows` count that extra row from here.
          const watchElsewhere = (): boolean => {
            const w = watchRef.current;
            if (!w) return false;
            const asked = snap.ask ? askFrom(snap.ask) : null;
            if (!asked || !asked.owner.key) return false;
            // Both ends are node KEYS: `asked.owner.key` names the node whose wait it is,
            // and a wait inside the watched node's subtree belongs to the watch; a label
            // repeats among siblings, a key does not.
            const at = snap.tree.findIndex((n) => n.key === w.node);
            if (at < 0) return false;
            const depth = snap.tree[at]!.depth;
            let within = asked.owner.key === w.node;
            for (let i = at + 1; i < snap.tree.length && snap.tree[i]!.depth > depth; i++) {
              if (snap.tree[i]!.key === asked.owner.key) within = true;
            }
            return !within;
          };
          // The watch's request as a block, or as a notice where the block cannot be given the
          // rows a docked panel may have.
          const watchAskShape = (w: number): 'block' | 'notice' | null => {
            const asked = watchAskNow();
            return asked ? (childBlockRows(asked, w, false) > dockLimit() ? 'notice' : 'block') : null;
          };
          // The notice for a block that cannot be shown: the path is cut to leave the
          // instruction whole, which names the label `/subagent stop` takes.
          const tooSmall = (c: AskOffered): string => {
            const label = c.path[c.path.length - 1]!;
            const ask = c.kind === 'ask';
            const tail = ask ? ` waits — no room to show it; /subagent stop ${label} declines it` : ` waits for a y/n — no room to show it; /subagent stop ${label} declines it`;
            const room = (dock?.panel.width ?? width) - 6 - 2 - tail.length;
            const path = ask ? `a question from «${label}»` : c.path.join(' › ');
            if (room >= path.length) return `${path}${tail}`;
            if (room > 1) return `…${path.slice(path.length - room + 1)}${tail}`;
            return `no room for ${label}'s ${ask ? 'question' : 'y/n'}; /subagent stop ${label} declines it`;
          };
          // The rows a pending question or y/n needs at a panel's width (the App grows a
          // bottom panel to it, or gives the chat the terminal while it waits — see
          // `pendingChatRows`). Read from the refs: the App asks before this re-renders.
          const needRows = (w: number): number => {
            const asked = watchAskNow();
            if (asked) return watchAskShape(w) === 'block' ? pendingChatRows({ width: w, ...blockOf(asked), todo: [], queued: 0, watchNotice: watchElsewhere() }) : 0;
            // The asks the App sizes this chat for are read from the CLIENT's current
            // draw, never this render's snapshot: the App asks for the rows before the
            // chat has re-rendered for the ask it is about to show.
            const nowDraw = client.draw(convId());
            const c = nowDraw.pendingConfirm;
            const child = childAskNow();
            if (child) {
              // A block the grace holds back needs the field and the strip, as a notice does.
              const block = childShape(w) === 'block' && !childHeldNow(child, w);
              const draft = inputVisualRows(inputRef.current, cursorRef.current, chatFieldWidth(w)).length;
              // With the plan when the block fits beside it, else the plan gives way.
              const plan = !block || childBlockRows(child, w, true) <= dockLimit();
              return pendingChatRows({
                width: w,
                ...(block ? blockOf(child) : { confirm: null }),
                notice: block ? 0 : Math.min(5, draft) + 1,
                todo: plan ? planNow() : [],
                promises: plan ? promisesNow() : [],
                queued: queueStripRows(queued, nowDraw.inboxDrawn ?? []),
              });
            }
            // A held question stands in the field's place no more than its block would:
            // the field and the strip above it are what the person sees. A y/n up at the
            // same time keeps that place instead — the question is drawn nowhere while the
            // grace holds it, and the keys go to the y/n — so `pendingChatRows` counts its
            // block and drops this notice, which is the shape the render draws.
            const held = !!nowDraw.pendingQuestion && ownHeld();
            const draft = held ? Math.min(5, inputVisualRows(inputRef.current, cursorRef.current, chatFieldWidth(w)).length) : 0;
            return pendingChatRows({
              width: w,
              question: held ? null : nowDraw.pendingQuestion,
              notice: held ? draft + 1 : 0,
              confirm: c ? { name: c.name, args: c.args, command: shellCommandOf(c.name, c.args, (id) => jobRows(convId()).find((r) => r.id === id)?.command) ?? undefined, line: configLineOf(c.name, c.args) ?? undefined, ...(c.input ? { input: c.input } : {}) } : null,
              todo: planNow(),
              promises: promisesNow(),
              queued: queueStripRows(queued, nowDraw.inboxDrawn ?? []),
            });
          };
          // The block in the pager. Drawn while the block resolves (a list replaced under
          // it shows nothing, and holds no key); a docked chat that gives the keys to the
          // plugin keeps it on screen, as it keeps the picker, and gets it back live. It is
          // drawn in the conversation's place inside the chat's own frame, laid out at the
          // conversation's width — the width it was measured against.
          const pagerMessages = jobPagerRef.current ? jobMessages(jobPagerRef.current.name, jobPagerRef.current.output) : messages;
          const pagerRows = pager && !picker && open
            ? blockRows(pagerMessages as Parameters<typeof blockRows>[0], { ...rowOpts(openInFull(folds, pager)), viewLines: VIEW_CAPS.lines }, pager)
            : [];
          const pagerShown = !!pager && pagerRows.length > 0;
          pagerShownRef.current = pagerShown;
          // The subagent's y/n this render draws, if any; the guard learns it is on screen.
          const shownChild = open ? childAskNow() : null;
          // The guard counts a block only while the chat has the keyboard: with the plugin,
          // the runtime's panel or the `:` line holding the keys, it is told nothing is
          // shown, and getting the keyboard back arms afresh.
          // What it is shown is the request whose block owns the field's place — the shape
          // `block`: beside an empty field that is true whatever the typing grace draws (a
          // held ask keeps only the strip on screen and is shown to the guard all the
          // same), while beside a draft the notice line stands instead and the guard is
          // shown none, so the pause is owed again where the notice ends (ask-children-spec.md
          // (subagent y/n)).
          const guardSees = (c: AskOffered | null, from: 'session' | 'watch' = 'session'): object | null => {
            if (!c || !focusedRef.current || hostKeys().panel || hostKeys().line) return null;
            const w = dock?.panel.width ?? width;
            const drawn = from === 'watch' ? watchAskShape(w) === 'block' : childShape(w) === 'block';
            return drawn ? c.request : null;
          };
          const shownShape = shownChild ? childShape(dock?.panel.width ?? width) : null;
          // A watched child's request is shown the same way: one request at a time.
          // A watch is never up over the session's own y/n or question: it ends here if one
          // got through, and the session's y/n is never drawn inside it.
          if (watchRef.current && (snap.pendingConfirm || snap.pendingQuestion)) endWatchForOwnAsk();
          if (watchRef.current?.ask && watchAskNow()) setWatch({ ...watchRef.current, ask: false });
          askGuard.current.show(shownChild ? guardSees(shownChild, 'session') : guardSees(open ? watchAskNow() : null, 'watch'));
          // The pause an answer needs is owed again whenever the question has not been on
          // screen as a block: what was typed is kept (it lives in the question), but a key
          // right behind whatever took the keys over must not send it.
          const seenAsBlock = shownShape === 'block' && shownChild?.kind === 'ask' ? shownChild.request : open && watchAskNow()?.kind === 'ask' && watchAskShape(dock?.panel.width ?? width) === 'block' ? watchAskNow()!.request : null;
          if (childTypedRef.current && childTypedRef.current !== seenAsBlock) childTypedRef.current = null;
          // Something that holds the keys the person is typing on: a command panel. A request
          // of the session's own that takes the keys over it is armed, as it is over a
          // subagent's block. The picker, `/context` and a pager give way to the request at
          // once: its first key answers it.
          const keysHeld = () => !!panelRef.current;
          // The conversation's own y/n that takes a subagent's block's place is armed too:
          // the keys already on their way to the block must not answer it.
          const ownNow = snap.pendingConfirm;
          if (ownNow !== ownSeenRef.current) {
            ownSeenRef.current = ownNow;
            // A y/n has no grace: it draws and takes the keys at once, so its takeover IS
            // this moment ("for 600 ms from that moment" — it takes a block's place, or the
            // keys a holder held).
            ownArmedAt.current = ownNow && (childBlockRef.current || keysHeld()) ? askClock.now() : null;
          }
          const wasChildBlock = childBlockRef.current;
          childBlockRef.current = !!shownChild && childShape(dock?.panel.width ?? width) === 'block';
          // Its own question that takes the keys over a holder, or over a subagent's
          // block the person may be typing into, is armed too — from the moment it APPEARS
          // (every key is swallowed for 600 ms from its appearing), which the grace may put
          // a sentence's while after the arrival: the first key behind the DRAWN block is
          // what the pause swallows. The arrival records only that the question took a
          // holder's keys over at all; with no holder its first key answers it at once, and
          // the draw stamps the window.
          const questionNow = snap.pendingQuestion;
          if (questionNow !== questionSeenRef.current) {
            questionSeenRef.current = questionNow;
            questionOverHolder.current = !!questionNow && (wasChildBlock || keysHeld());
            questionArmedAt.current = null;
          }
          if (questionNow && !ownHeldNow && questionArmedAt.current === null && questionOverHolder.current) questionArmedAt.current = askClock.now();
          // The typing grace, read once for the whole render: the request a question would
          // claim the field's place with, held while the person is still in the sentence.
          const heldQuestion = ownHeldNow ? questionNow : childHeld && shownChild ? shownChild.request : null;
          // The grace is a clock, not an event: one timer re-runs the claim when the person
          // goes quiet, and every key the chat takes while a question waits re-arms it.
          ui.useEffect(() => {
            if (!heldQuestion || hostKeys().line) return;
            const left = graceLeft();
            if (left <= 0) return;
            const t = setTimeout(() => { graceTimer.current = null; host.notify(); }, left);
            (t as { unref?: () => void }).unref?.();
            graceTimer.current = t;
            return () => { if (graceTimer.current === t) graceTimer.current = null; clearTimeout(t); };
          }, [heldQuestion, graceTick, hostKeys().line]);
          // What a plugin says — a note or a message to the model — goes to the session whose
          // work it is: the one the plugin runs in when it names one (a left turn's tool),
          // else the one on screen. The brain frames a post as data from a plugin.
          const pluginHome = (): string => {
            const owner = workOwner();
            return owner && !owner.closed && owner.key ? owner.key : convId();
          };
          (host.store as Record<string, any>).chat = { open, unread, mode, focus, openChat, closeChat, send, messages, streaming, toolLabel, cursor, escArmed, pendingConfirm: pendingAsk, ctrlKey, panelKey, pointer, noteKey: () => askGuard.current.note(), note: (text: string) => { void client.pluginNote(pluginHome(), text); }, post: (text: string) => { void client.post(pluginHome(), text); }, statusRow: statusRow ? liveChatStatus(() => statusRef.current as never, collapsedBusy) : null, footerStatus, layout, needRows, diffKeys: diffTakesKeys(),
            // What holds back a screen a plugin or the model opens (src/runtime/screens.ts),
            // read from the refs at the moment it is asked.
            // The draft counts while the chat has the keys: folded away, or with the keys on
            // the plugin's side, nobody is typing into it.
            busy: () => snap.busy !== null, typing: () => focusedRef.current && inputRef.current.trim() !== '', asking: () => !!snap.pendingConfirm || !!snap.pendingQuestion,
            // The host panels drawn over the conversation — the session picker, the work
            // picker, the pager — what `ui.modalActive` counts (src/runtime/app.tsx): a
            // host panel has the keyboard while drawn. A picker a drawn y/n or question
            // stands over is not the one on screen.
            pickerUp: !!pickerRef.current && !snap.pendingConfirm && !snap.pendingQuestion,
            // The pipeline desk is drawn in the conversation's place as the picker is: a
            // host panel with the keyboard while it is up.
            deskUp: !!deskRef.current && !snap.pendingConfirm && !snap.pendingQuestion,
            workUp: !!panelRef.current && !snap.pendingConfirm && !snap.pendingQuestion,
            pagerUp: !!pagerShownRef.current };
          // A host-reachable channel to put a message into the chat from OUTSIDE (a
          // plugin's), into the session on screen. Registered per render (idempotent). This
          // one writes the assistant's OWN services view — every OTHER plugin's view would
          // not see the assignment; what makes the channel host-reachable is the shared
          // binding the App gives `services.postToChat` (src/runtime/app.tsx), which asks
          // this store's `post`.
          (host.services as Record<string, any>).postToChat = (text: string) => { void client.post(pluginHome(), text); };
          // The chat is one consumer among the host's: above a plugin's own trigger (10),
          // below a DRAWN host modal (180 — the log, the help) and below the reminder
          // banner (200), whose Esc dismisses it first whatever is below. Over this
          // focused field the modal keeps Esc alone — it closes the modal and the
          // keyboard stays with the typing — and every letter is the field's: `L` types
          // into the field while the log reads on beside it. The modal's window hears
          // its own scroll keys before any handler.
          host.useInputHandler({
            mode: 'consume',
            // Docked with the plugin at the keys, the chat asks for none — only for what
            // nobody else took (priority 1), which is the wheel over its conversation.
            priority: (ui) => ui.cmdOpen ? 0 : (focused ? 150 : open ? 1 : 0),
            // A mouse button reaches THIS handler and no other (`twoPhaseDispatch`
            // drops one before every handler that was written for keys). It is read
            // here alone because the conversation is the only thing on screen that
            // knows what is under the pointer.
            mouse: true,
            handler: (key) => {
              if (!open) return false;
              // The mount has not named a conversation yet: a key has nowhere to go, and
              // the screen says it is starting rather than throwing from the handle.
              if (!convRef.current) { setError('starting…'); host.notify(); return true; }
              // The key dialog swallows every key, a mouse button included: a click on
              // it must fold nothing in the conversation behind.
              if (keyHelp && isMouseKey(key.name)) return true;
              // The picker or a window panel stands in the conversation's place: a button
              // or the wheel must not reach the list it hides. A bottom-look sheet takes
              // the field strip's place and leaves the conversation visible, so the
              // watch's rows above it still hear the pointer. A pending y/n or question
              // is drawn with the conversation instead (the render's own condition).
              const overlayPanel = !!panelRef.current && panelTop(panelRef.current).look !== 'bottom';
              // The desk stands in the conversation's place as the picker does: a press
              // over it is its own rows' (the row boxes carry `onClick`), never the
              // list's behind it.
              const pickerDrawn = (!!pickerRef.current || !!deskRef.current || overlayPanel) && !snap.pendingConfirm && !snap.pendingQuestion;
              if (pickerDrawn && isMouseKey(key.name)) return false;
              if (pickerDrawn && (key.name === 'wheelup' || key.name === 'wheeldown')) return true;
              // A press, a drag or a release. It is consumed only when it actually
              // folded something: a drag that reported "handled" per dragged cell
              // would cost a re-render a cell, and every other click must be free.
              // A click in the panel folds whichever side has the keyboard. A move or
              // the pointer leaving is flowtty's hover, already drawn: nothing here, and
              // a press waiting for its release keeps waiting.
              if (isMouseKey(key.name)) return isMouseButton(key.name) && mouse(key);
              // A subagent's y/n: an answer counts only after a pause (ask-children-spec.md (subagent
              // y/n)). Every key is noted, whoever takes it; the pause is read as of before it.
              const liveChild = childAskNow();
              askGuard.current.show(liveChild ? guardSees(liveChild, 'session') : guardSees(watchAskNow(), 'watch'));
              const askArmed = askGuard.current.press();
              // A question that arrived over a holder took its keys over;
              // its window is stamped when the block draws (or at the claim below).
              if (snap.pendingQuestion && snap.pendingQuestion !== questionSeenRef.current) {
                questionSeenRef.current = snap.pendingQuestion;
                questionOverHolder.current = childBlockRef.current || keysHeld();
                questionArmedAt.current = null;
              }
              // A request that took a block's place under this key is armed from this key.
              if (snap.pendingConfirm && snap.pendingConfirm !== ownSeenRef.current) {
                ownSeenRef.current = snap.pendingConfirm;
                ownArmedAt.current = childBlockRef.current || keysHeld() ? askClock.now() : null;
              }
              // The work strip's own keys act on it while it is up over a watch or the
              // job view: its cursor, Esc, ↑ at the first row and the keys its defs name.
              // A key the strip does not take is what stands beneath it to read. While a
              // request of the watched node stands (`nodeAsk`), the strip claims only its
              // movement keys — a confirm's Esc too (Esc never answers it), an ask's Esc
              // never (the ask's keys are the question's, after the pause) — and never
              // `y`/`n`/`ctrl+d`/⏎, so a `y` means one thing.
              const stripKey = (nodeAsk: 'none' | 'ask' | 'confirm'): 'closed' | 'kept' | null => {
                const cur = panelRef.current;
                if (!cur) return null;
                const move = key.name === 'up' || key.name === 'down' || key.name === 'left' || key.name === 'right';
                const nav = nodeAsk === 'ask' ? move : move || key.name === 'escape';
                if (!nav && (nodeAsk !== 'none' || !panelTakesKey(cur, key))) return null;
                // The strip's own stop question stands while its spec says so
                // (`PanelSpec.asking`).
                const panelAsking = panelTop(cur).asking?.() === true;
                // Esc while it stands is the panel's Esc (the strip closes), and the watch
                // beneath the strip stays — never both closed.
                const cancel = key.name === 'escape' && panelAsking;
                setError(null);
                panelStep(commandPanelKey(cur, key));
                if (panelRef.current) return 'kept';
                return cancel ? 'kept' : 'closed';
              };
              // The mini key dialog holds the keyboard over whatever it draws on — the
              // pager and the watch included: Esc or `?` closes it, every other key is
              // swallowed.
              if (keyHelp) {
                if (key.name === 'escape' || isHelpKey(key)) { setKeyHelp(false); return true; }
                return true;
              }
              // The pager is a reader: Esc brings the conversation back, and every other
              // key stops here — nothing reaches the field, the folds or the model.
              // PgUp/PgDn and the wheel are its own list's, which hears them first. A strip
              // under it keeps its own keys, and Esc on the strip closes both.
              if (focused && pagerShownRef.current) {
                const strip = stripKey('none');
                if (strip) {
                  if (strip === 'closed') setPager(null);
                  return true;
                }
                if (isHelpKey(key) && !helpModalUp()) { setKeyHelp(true); return true; }
                if (key.name === 'escape') { setPager(null); host.notify(); }
                return true;
              }
              // A watched child is a reader too (ask-children-spec.md (watching a child)): its rows scroll
              // with PgUp/PgDn and the wheel, which the list hears first. The sessions key
              // opens the picker and the pipelineDesk key the pipeline desk, Esc steps
              // back, the details key and End act on the watched rows, `x` asks to stop
              // the node and `y` stops it with what it started; every other key stops
              // here, so nothing is typed, sent, queued or continued.
              if (focused && watchRef.current) {
                let w = watchRef.current;
                if (isKey(host.keys.sessions ?? [], key)) { endWatch(); openPicker(); return true; }
                if (isKey(host.keys.pipelineDesk ?? [], key)) { endWatch(); openDeskOn('pipelines'); return true; }
                // A request of the node (or one below it) is answered here by `y` / `n`, armed;
                // ⏎ and Esc never answer. While one stands the watch's stop question is gone,
                // `x` is swallowed and the strip below claims none of `y`/`n`/`ctrl+d`, so a
                // `y` means one thing — the node's request's, never the strip's stop question's.
                const asked = watchAskNow();
                if (asked && w.ask) { w = { ...w, ask: false }; setWatch(w); }
                // The strip stays while the watch is on, and its own keys act on it: its
                // cursor, tabs, ⏎, ctrl+d and Esc — before the watch's own stop question.
                // Esc and ↑ at the first row close the strip and end the watch; Esc on the
                // strip's own armed stop question closes the strip alone and keeps the
                // watch. The strip's armed question is answered by its own keys over the
                // watch's own stop question, and any strip key drops the watch's question
                // as the watch's other keys do. While the node's own request stands the
                // strip claims only its movement keys.
                const strip = stripKey(asked?.kind === 'ask' ? 'ask' : asked ? 'confirm' : 'none');
                if (strip) {
                  if (strip !== 'closed' && w.ask) setWatch({ ...w, ask: false });
                  if (strip === 'closed') endWatch(key.name === 'escape');
                  return true;
                }
                if (asked?.kind === 'confirm' && askArmed && watchAskShape(dock?.panel.width ?? width) === 'block' && (key.name === 'y' || key.name === 'n') && !key.ctrl && !key.meta) {
                  // The owner's y/n, settled through the client: the same scope the watch
                  // drew it from (`node`), answered in the brain that owns the wait. The
                  // answer's fate draws in the watch, where the person gave it.
                  if (refusedGone()) return true;
                  answered(w.node, offeredAskId(asked), client.answerConfirm(convId(), key.name === 'y', { node: w.node, ...(offeredAskId(asked) ? { askId: offeredAskId(asked) } : {}) }));
                  return true;
                }
                // A question of the node: its keys are the question's, after the pause; the
                // watch swallows every key besides.
                if (asked?.kind === 'ask') {
                  if (watchAskShape(dock?.panel.width ?? width) === 'block' && askTaken(asked.request, askArmed)) {
                    // The wizard the ask carries, stepped with the chat's own key machine
                    // and taken back to the brain in one verb.
                    if (refusedGone()) return true;
                    answered(w.node, offeredAskId(asked), client.stepParentAsk(convId(), askKey(asked.request.state, key, askFieldWidth(chatWrapWidth(width))), { node: w.node, ...(offeredAskId(asked) ? { askId: offeredAskId(asked) } : {}) }));
                  }
                  return true;
                }
                if (w.ask) {
                  if (key.name === 'y' && !key.ctrl && !key.meta) {
                    // The stop pauses the node and what it started. The flag is the ended
                    // word's fallback — a node that later leaves the tree with an end
                    // record words itself from that record.
                    setWatch({ ...w, ask: false, stopped: true });
                    void target().stopChild(w.node);
                    host.notify();
                  } else if (key.name === 'n' || key.name === 'escape') { setWatch({ ...w, ask: false }); host.notify(); }
                  return true;
                }
                // ↓ on the empty field opens the strip over the watch as it does over the
                // session (a watch begun elsewhere — /status, a resumed watch — has none).
                if (key.name === 'down' && inputRef.current === '' && histAt.current === null && bangLevelRef.current === 0 && !snap.pendingQuestion) {
                  if (workRowsOf(target()).rows.length) { openWork(); disarmEsc(); return true; }
                }
                if (key.name === 'escape') endWatch(true);
                // One level at a time, as in the conversation: the child's stretches, then
                // their records' bodies, then it all folds back.
                else if (isKey(host.keys.details ?? [], key)) {
                  const rows = chatRows(watchRows as Parameters<typeof chatRows>[0], { ...rowOpts(watchFoldsRef.current), forkKey: '' });
                  setWatchFolds(nextFoldLevel(watchFoldsRef.current, rows));
                  host.notify();
                }
                else if (isKey(host.keys.toEnd ?? [], key)) watchToEndRef.current?.();
                else if (key.name === 'x' && !key.ctrl && !key.meta && w.ended === null && !asked) { setWatch({ ...w, ask: true }); host.notify(); }
                return true;
              }
              if (!focused) {
                // The conversation's own list does not hear the wheel while the plugin
                // has the keys; over the list it still scrolls it. Over the pager (drawn
                // in the list's place) the wheel scrolls nothing — the conversation it
                // hides stays where it was left — and reaches no one else either.
                const v = viewportRef.current;
                if ((key.name === 'wheelup' || key.name === 'wheeldown') && v && typeof key.x === 'number' && typeof key.y === 'number'
                  && key.x >= v.left && key.x < v.left + v.width && key.y >= v.top && key.y < v.top + v.height) {
                  if (!pagerShownRef.current && !watchRef.current) wheelRef.current?.(key.name === 'wheelup', key.count ?? 1);
                  return true;
                }
                return false;
              }
              // While awaiting a write confirmation (y/n pause), the chat consumes ALL
              // keys: 'y'/⏎ — confirm, 'n'/Esc — decline; normal field input is paused.
              // An open question consumes every key too: arrows/digits/Space/⏎ answer it,
              // Esc dismisses it, and in the free-text field every printable key is text.
              // While the typing grace holds it, the field has the keys instead.
              if (snap.pendingQuestion && !ownHeld()) {
                // The window runs from the block's appearance: this key is the first one
                // behind a block that just claimed the keys, and owes the pause itself.
                if (questionArmedAt.current === null && questionOverHolder.current) questionArmedAt.current = askClock.now();
                if (questionArmedAt.current !== null && askClock.now() - questionArmedAt.current < ASK_ARM_MS) return true;
                if (askHelpOpens(snap.pendingQuestion, key)) { setKeyHelp(true); return true; }
                // The same width the block draws its field in, so the caret moves the
                // way it is shown to move.
                const next = askKey(snap.pendingQuestion, key, askFieldWidth(chatWrapWidth(width)));
                // The wizard's own verbs over the client: a step redraws the block where
                // the brain keeps it, a submit settles it — the first one (a later is
                // refused `stale` at the wire and records nothing).
                if (refusedGone()) return true;
                const askId = snap.pendingQuestion.identity?.askId;
                if (next.done) answered(convId(), askId, client.answerQuestion(convId(), next, { askId }));
                else answered(convId(), askId, client.setQuestion(convId(), next, { askId }));
                return true;
              }
              // The context panel holds the keys while it is up; Esc or ⏎ put it away.
              if (contextOpenRef.current) {
                if (key.name === 'escape' || key.name === 'return') setContextOpen(false);
                return true;
              }
              if (snap.pendingConfirm) {
                if (ownArmedAt.current !== null && askClock.now() - ownArmedAt.current < ASK_ARM_MS) return true;
                if (refusedGone()) return true;
                if (isHelpKey(key) && !helpModalUp()) { setKeyHelp(true); return true; }
                const askId = snap.pendingConfirm.identity?.askId;
                if (key.name === 'escape' && snap.pendingConfirm.name === 'skill') { answered(convId(), askId, client.answerConfirm(convId(), false, { by: 'dismiss', ...(askId ? { askId } : {}) })); return true; }
                if (key.name === 'escape' || key.name === 'n') { answered(convId(), askId, client.answerConfirm(convId(), false, { ...(askId ? { askId } : {}) })); return true; }
                if (key.name === 'y' || key.name === 'return') { answered(convId(), askId, client.answerConfirm(convId(), true, { ...(askId ? { askId } : {}) })); return true; }
                return true;
              }
              // A subagent's y/n, offered while the list is what the chat shows: `y` or `n`
              // alone, on an empty field, after the pause, and only the owner's. Every other
              // key — ⏎ and Esc included — goes on to its usual handler, and a `y` that does
              // not count types its letter.
              const childAsk = childAskNow();
              if (childAsk?.kind === 'confirm' && askArmed && childShape(dock?.panel.width ?? width) === 'block' && (key.name === 'y' || key.name === 'n') && !key.ctrl && !key.meta) {
                if (refusedGone()) return true;
                answered(convId(), offeredAskId(childAsk), client.answerConfirm(convId(), key.name === 'y', { ...(offeredAskId(childAsk) ? { askId: offeredAskId(childAsk) } : {}) }));
                return true;
              }
              // A subagent's question, drawn on an empty field: its keys are the question's.
              // A key before the pause goes on to the field, as a `y` does — and so does
              // every key while the typing grace holds the block back.
              if (childAsk?.kind === 'ask' && childShape(dock?.panel.width ?? width) === 'block' && !childHeldNow(childAsk) && askTaken(childAsk.request, askArmed)) {
                // The wizard steps from the live offer (`childAskNow`'s own read of
                // `c.offered()`, its `request.state`), and is answered where the brain keeps
                // the wait — through the client. A submit carries the person's own words,
                // one line (`answerAsk`); a step or a dismissal carries the state itself.
                if (refusedGone()) return true;
                if (askHelpOpens(childAsk.request.state, key)) { setKeyHelp(true); return true; }
                const next = askKey(childAsk.request.state, key, askFieldWidth(chatWrapWidth(width)));
                const askId = offeredAskId(childAsk);
                if (next.done && !next.cancelled) answered(convId(), askId, client.answerAsk(convId(), (next.answers[0]?.other ?? '').trim(), { ...(askId ? { askId } : {}) }));
                else answered(convId(), askId, client.stepParentAsk(convId(), next, { ...(askId ? { askId } : {}) }));
                return true;
              }
              // The `/btw` dialog (`ui.btw dialog`, docs/usage.md): the answered aside
              // up as a modal — it has the keyboard while it is open, after a pending
              // question or y/n (drawn over it) are answered first. Its actions act on
              // their bindings (`config.keys.<action>`, the caps the hint draws) and on
              // nothing else. Esc closes it — and `keys.back`'s key, for a person who
              // moved it — except where Esc is the stop's: with an answer or a
              // `!command` coming it goes on to the stop below and the dialog stays, as
              // the diff panel's Esc does. Every other key stops here — nothing reaches
              // the field, the folds or the model beneath it.
              // The dialog a DISMISSAL hid holds no keys: the same filter the draw uses,
              // so a dismissed answer is closed to the keys as it is to the eye.
              const btwUp = snap.btwDialog && snap.btwDialog.btwId !== btwDismissed ? snap.btwDialog : null;
              if (btwUp) {
                const d = btwUp;
                if (isKey(host.keys.btwFork ?? [], key)) { forkAside(d.btwId); return true; }
                if (isKey(host.keys.btwCopy ?? [], key)) {
                  const out = (host.services as Pick<HostServices, 'copy'>).copy(d.answer);
                  if (!out.ok) setError(redactSecrets(out.error));
                  return true;
                }
                if (isHelpKey(key) && !helpModalUp()) { setKeyHelp(true); return true; }
                const closeKey = key.name === 'escape' || isKey(host.keys.back ?? [], key);
                if (!closeKey) return true;
                if (!(key.name === 'escape' && snap.canStop)) {
                  setBtwDismissed(d.btwId);
                  host.notify();
                  return true;
                }
              }
              // A plugin's panel holds the keys while it is up, as the picker does: ↑/↓, Esc
              // and the plugin's own keys, nothing else — after a pending question or y/n.
              if (panelRef.current) {
                if (isHelpKey(key) && !helpModalUp()) { setKeyHelp(true); return true; }
                setError(null);
                panelStep(commandPanelKey(panelRef.current, key));
                return true;
              }
              // The pipeline desk holds the keys while it is up — after a pending
              // question or y/n, which are drawn over it and answered first, as the
              // picker's are. Every key it does not name is swallowed: nothing reaches
              // the field.
              if (deskRef.current) {
                const d = deskRef.current;
                const data = deskDataRef.current;
                if (isHelpKey(key) && d.filter === '' && !helpModalUp()) { setKeyHelp(true); return true; }
                setError(null); // a new key makes the last error stale; the key may set another
                if (data) {
                  const mapped = deskKey(key);
                  if (mapped !== null) {
                    const out = deskStep(d, mapped, data);
                    setDesk(out.state);
                    // A tab row opened the detail panel: the definition is read once
                    // (`pipelineDetail`) and drawn over the ledger rows the row carries.
                    if (mapped === 'enter' && out.state.open && out.state.open !== d.open) readDeskDetail(out.state.open);
                    if (out.intent) deskIntent(out.intent);
                  }
                }
                return true;
              }
              // The picker holds the keys while it is up — after a pending question or
              // y/n, which are drawn over it and answered first.
              if (pickerRef.current) {
                const p = pickerRef.current;
                // `?` opens the key dialog while the filter (or the rename field) is
                // empty; with text in it the character is the field's.
                const pickerFieldEmpty = p.mode === 'rename' ? p.name === '' : p.mode === 'scope' ? p.choiceFilter === '' : p.filter === '';
                if (isHelpKey(key) && pickerFieldEmpty && !helpModalUp()) { setKeyHelp(true); return true; }
                setError(null); // a new key makes the last error stale; the action may set another
                const step = pickerKey(p, key, chatWrapWidth(width));
                setPicker(step.state);
                if (step.action) pickerAction(step.action);
                return true;
              }
              // The diff panel: one walk of its rows under the cursor — ]/[ the hunk
              // starts, ↑/↓ the file rows, Home/End the ends of the walk — and a free
              // scroll beside it (j/k a row, ^d/^u half a body, the page keys a page),
              // `m` marking the file the cursor rests in reviewed (it folds and the
              // cursor steps to the next file row; marked again, the mark goes and the
              // file reopens), `s` swapping the whole list for the cursor's file under
              // its place in the count (a second `s` gives the list back), `d` opening
              // the dialog of sources and base branches, ⏎ folding the file the cursor
              // is on and `q` closing the viewer. Only while the panel
              // takes the keyboard (the gate its keys share with the exit keys: the
              // viewer is drawn and the field is empty, no y/n, question or `:` line
              // wants it), and only on the panel's OWN bindings — a bound action acts
              // on its binding and no literal glyph. Every other key falls through to
              // its usual handler untouched, so a typed message stays the field's.
              // Esc while something runs also stops it, on the first press (the rule the
              // completion list's Esc follows above): the panel is a display and the stop
              // is the person's, so the key goes on to the stop below and the panel stays.
              // ↑/↓ and ⏎ are consumed while the panel is drawn even when it has no row to
              // move to: the panel owns them, and falling through would walk the history
              // under a panel that says `↑↓ file`.
              if (diffOpenRef.current) {
                if (key.name === 'escape' && !snap.canStop) { closeDiff(); return true; }
                if (diffTakesKeys()) {
                  const moveHunk = (step: number) => { moveDiffCursor('hunk', step); return true; };
                  const moveFile = (step: number) => { moveDiffCursor('file', step); return true; };
                  if (isKey(host.keys.diffNextHunk ?? [], key)) return moveHunk(1);
                  if (isKey(host.keys.diffPrevHunk ?? [], key)) return moveHunk(-1);
                  if (isKey(host.keys.diffNextFile ?? [], key)) return moveFile(1);
                  if (isKey(host.keys.diffPrevFile ?? [], key)) return moveFile(-1);
                  if (isKey(host.keys.diffFirst ?? [], key)) {
                    setDiffCursorTo(diffFirstItem(diffPanelItems(diffSectionsRef.current, diffCollapsedRef.current)));
                    return true;
                  }
                  if (isKey(host.keys.diffLast ?? [], key)) {
                    setDiffCursorTo(diffLastItem(diffPanelItems(diffSectionsRef.current, diffCollapsedRef.current)));
                    return true;
                  }
                  // The free scroll goes through the seam the render fills with the list's
                  // own methods (`bodyRef`); `scrollBy`'s unit is rows, `scrollPage`'s a
                  // viewport. The page keys reach a drawn list natively first (a ScrollList
                  // hears `pagedown`/`pageup` itself) — the bindings exist for a person who
                  // rebinds them to a key the list does not know, where only this
                  // forwarding reaches the scroll at all.
                  // Half a body in rows: the split's height less the frame's border and its
                  // hint row, halved — the measure this draw made of the panel.
                  const half = Math.max(1, Math.floor(Math.max(0, diffBodyRowsRef.current) / 2));
                  if (isKey(host.keys.diffScrollDown ?? [], key)) { diffBodyRef.current.scrollBy(1); return true; }
                  if (isKey(host.keys.diffScrollUp ?? [], key)) { diffBodyRef.current.scrollBy(-1); return true; }
                  if (isKey(host.keys.diffHalfPageDown ?? [], key)) { diffBodyRef.current.scrollBy(half); return true; }
                  if (isKey(host.keys.diffHalfPageUp ?? [], key)) { diffBodyRef.current.scrollBy(-half); return true; }
                  if (isKey(host.keys.diffPageDown ?? [], key)) { diffBodyRef.current.scrollPage(1); return true; }
                  if (isKey(host.keys.diffPageUp ?? [], key)) { diffBodyRef.current.scrollPage(-1); return true; }
                  if (isKey(host.keys.diffClose ?? [], key)) { closeDiff(); return true; }
                  // `f` grows the panel over the chat's whole area and back — the
                  // fullscreen holds these keys whatever the draft holds.
                  if (isKey(host.keys.diffFullscreen ?? [], key)) { toggleDiffFull(); return true; }
                  // `?` opens the viewer's mini key dialog — the same one the other
                  // screens open, over the modal whose keys it lists.
                  if (isKey(host.keys.diffHelp ?? [], key) && !helpModalUp()) { setKeyHelp(true); return true; }
                  // The mark is the panel's own: `m` marks the file the cursor rests in
                  // reviewed, on its binding alone.
                  if (isKey(host.keys.diffMarkReviewed ?? [], key)) { markDiffReviewed(); return true; }
                  // The one-file view is the panel's own too: `s` swaps the list for
                  // the cursor's file, on its binding alone.
                  if (isKey(host.keys.diffSinglePatch ?? [], key)) { toggleDiffSingle(); return true; }
                  // `d` opens the source dialog — what the walk reads, and the base
                  // picker under a git source — on its binding alone.
                  if (isKey(host.keys.diffSource ?? [], key)) { openDiffSource(); return true; }
                  // The offer is the host's recovery from a limit and outranks a fold: the
                  // field's own row says `⏎ continue`, so ⏎ is the field's then.
                  if (key.name === 'return' && !key.ctrl && !key.meta && !snap.continueOffer) { toggleDiffFile(); return true; }
                  // In the fullscreen the viewer holds EVERY key while it is drawn: its
                  // frame shows no field, so a key that is none of the viewer's goes
                  // nowhere here — never into the draft behind it. Esc is the one key
                  // that falls through: it keeps stopping a running turn first, on the
                  // order set above its close clause.
                  if (diffFullRef.current && key.name !== 'escape') return true;
                }
              }
              if (isKey(host.keys.sessions ?? [], key)) { openPicker(); return true; }
              // The head strip's own keys, while it is open on an empty field: ↑/↓ walk
              // the `on screen` rows, ⏎ opens the one under the cursor — the keyboard way
              // to what a click does — and Esc folds the strip back. The list is what
              // `chatRoom` drew last frame, so the cursor never names a row the strip does
              // not show. While it is open the field is empty and the strip holds these
              // keys, so opening it is handing it the keyboard (`headInfo`).
              if (headOpen && inputRef.current === '' && !snap.pendingQuestion && !snap.pendingConfirm && !helpModalUp()
                && (key.name === 'up' || key.name === 'down' || key.name === 'escape' || (key.name === 'return' && !key.ctrl && !key.meta))) {
                if (key.name === 'escape') {
                  setHeadOpen(false);
                  setHeadCursor(-1);
                  host.notify();
                  return true;
                }
                const rows = headLayoutRef.current.screens;
                if (rows.length && (headCursor >= 0 || key.name !== 'return')) {
                  if (key.name === 'return') {
                    const focus = rows[headCursor]?.focus;
                    if (focus) {
                      lastFocusedRef.current = focus;
                      const screensSvc = (host.services as { screens?: { open: (from: string | null, screen: string, params?: unknown) => Promise<{ ok: boolean; text?: string; screen?: string; deferred?: boolean }> } }).screens;
                      const pending = screensSvc?.open(null, focus.screen, focus.params ?? {});
                      host.notify();
                      void pending?.then((res) => {
                        if (res.screen) lastFocusedRef.current = focus;
                        if ((!res.ok || res.deferred) && res.text) (host.services as Record<string, any>).showMessage?.(res.text);
                        host.notify();
                      });
                      return true;
                    }
                    return false;
                  }
                  const step = key.name === 'down' ? 1 : -1;
                  const at = headCursor < 0 ? (step === 1 ? 0 : rows.length - 1) : (headCursor + step + rows.length) % rows.length;
                  setHeadCursor(at);
                  host.notify();
                  return true;
                }
              }
              // ↓ on an empty field with no history entry shown opens the work panel, when
              // the session's subtree has work to show. A handoff to another holder, not
              // editing — the panel keeps the key and nothing here re-arms the grace. The
              // key still was the person's, so it disarms an Esc-Esc arm like every field
              // key below. The session's own question owns the field's place: the key does
              // nothing until it clears (it goes on to the walk, which opens nothing).
              if (key.name === 'down' && inputRef.current === '' && histAt.current === null && bangLevelRef.current === 0 && !snap.pendingQuestion) {
                if (workRowsOf(target()).rows.length) { openWork(); disarmEsc(); return true; }
              }
              // ── ↑/↓ — prompt history, but only while the field is empty or still shows
              // the history entry untouched; in a draft they move the caret between its rows
              // (the editor below), so a draft is never replaced. A `!cmd`/`!!cmd` entry (how
              // a shell command is stored, see `runShell`, src/assistant/conversation-shell.ts)
              // is shown the way it was typed: the matching bang level, the field holding
              // `cmd` with its bang(s) stripped. A recall edits the field and owes the grace
              // like every key below; a walk that lands where it started recalls nothing and
              // re-arms nothing.
              if (key.name === 'up' || key.name === 'down') {
                // ↑ on an EMPTY field takes the person's queued messages back for editing,
                // before history — which it reaches once the queue is empty. With own
                // items queued (no `by`) it takes ALL of them, joined by a blank line —
                // the way a held ('end') or image-behind ('behind') message returns to the
                // next step; re-Enter re-queues it unheld. With none own, today's
                // takeBackLast stands (an authored last item comes back whole). The bang
                // level goes to 0: a message is not a command.
                if (key.name === 'up' && inputRef.current === '' && queued.length) {
                  histAt.current = null;
                  histShown.current = '';
                  setBangLevel(0);
                  stampTyping();
                  disarmEsc();
                  // The lines leave the brain's queue; the field takes them when the verb
                  // answers (the brain's own copy, redacted at a socket's boundary). A
                  // /resume before the answer moves the field to another session, whose
                  // text this is not — the drop rule takes the answer out whole then.
                  const ownQueued = queued.some((m) => !m.by);
                  const ask = ownQueued ? target().takeBackAllOwn() : target().takeBackLast();
                  void ask.then((fate) => {
                    if (fate === null) return;
                    if ('refused' in fate) { setError(fate.refused); host.notify(); return; }
                    if (ownQueued) {
                      const texts = (fate as { ok: true; texts: string[] | null }).texts;
                      if (texts !== null && texts.length) setField(texts.join('\n\n'));
                    } else {
                      const text = (fate as { ok: true; text: string | null }).text;
                      if (text !== null) setField(text);
                    }
                  });
                  return true;
                }
                const hist = promptsNow();
                const untouched = inputRef.current === '' || (histAt.current != null && inputRef.current === histShown.current);
                if (untouched) {
                  if (!hist.length) { disarmEsc(); return true; }
                  const at = histAt.current;
                  const next = key.name === 'up' ? (at == null ? hist.length - 1 : Math.max(0, at - 1)) : (at == null ? null : at + 1 >= hist.length ? null : at + 1);
                  histAt.current = next;
                  const raw = next == null ? '' : hist[next]!;
                  const { level, cmd: shown } = decodeBangLine(raw);
                  histShown.current = shown;
                  setBangLevel(level);
                  // No list and no rest on a recalled line (`ListState.fromHistory`).
                  if (shown !== inputRef.current) {
                    listRef.current.fromHistory = true;
                    // A recall — or the walk off history's end, which empties the field —
                    // is the person editing and owes the grace; a walk back onto the line
                    // it already holds is not.
                    stampTyping();
                  }
                  setField(histShown.current);
                  disarmEsc();
                  return true;
                }
              }
              // ── From here the key is the person's own composition: the bang level, an
              // attached image, completion, the folds, the field's editing and its
              // Esc. Every one of them is typing and re-arms the grace a waiting question
              // owes the sentence; the holders above — a question, a y/n, the tree, a
              // subagent's ask, a panel, the picker, the pager, a watch, the
              // other side — returned before this line and re-arm nothing. The ↑/↓ group
              // between them and this line splits: its recall is typing and stamps where it
              // edits above, its walk back onto the line it already holds is not.
              stampTyping();
              // Any key except the second Esc disarms the exit.
              if (key.name !== 'escape' && escArmRef.current > 0) disarmEsc();
              // ── Bang level: `!` on an EMPTY field steps it UP (0 → 1 shell mode →
              // 2 interactive mode) instead of being typed — the field never holds the
              // bang itself, unlike the legacy path below. After other text, or
              // already at level 2 (the top), `!` falls through to the editor as a
              // plain character (a shell command may start with one, and so may text
              // typed at level 2). Backspace on an empty field steps the level back
              // DOWN by one, without deleting anything else — there is nothing there
              // to delete.
              if (key.name === '!' && !key.ctrl && !key.meta && bangLevel < 2 && inputRef.current === '') {
                setBangLevel((bangLevel + 1) as 1 | 2);
                return true;
              }
              if (key.name === 'backspace' && bangLevel > 0 && inputRef.current === '') {
                setBangLevel((bangLevel - 1) as 0 | 1);
                return true;
              }
              // ── Images. A paste is ONE key and is matched as one — never decoded into
              // characters. An empty paste is the only thing a terminal sends for Cmd+V
              // when the clipboard holds an image and no text (most send nothing at all),
              // so it means "the clipboard's image", as Ctrl+V does. A paste that is the
              // path of an image file (a file dragged onto the terminal arrives as one)
              // attaches it; any other paste goes to the editor below as text.
              if (key.name === 'paste') {
                const pasted = String(key.text ?? '');
                if (!pasted.trim()) { if (fieldTakesImages()) attachClipboard('key'); return true; }
                if (fieldTakesImages() && pasteImages(pasted)) return true;
              }
              if (key.name === 'v' && key.ctrl && !key.meta) {
                if (fieldTakesImages()) attachClipboard('key');
                return true;
              }
              // A token goes whole: Backspace right after it, Delete right before it.
              if ((key.name === 'backspace' || key.name === 'delete') && !key.ctrl && !key.meta) {
                const cut = removeTokenAt(inputRef.current, cursorRef.current, key.name === 'backspace' ? 'back' : 'forward', (n) => imageNumbers().includes(n));
                if (cut) {
                  tabRef.current = null;
                  disarmEsc();
                  setInput(cut.value); inputRef.current = cut.value;
                  setCursor(cut.cursor); cursorRef.current = cut.cursor;
                  host.notify();
                  return true;
                }
              }
              // ── The completion list over the field, while candidates are left to
              // complete — a lone one included: ↑/↓ and ⇧⇥ move
              // its selection, ⇥ and ⏎ take it (⏎ never sends then), Esc closes it until
              // the text changes. Only with the caret at the end of a one-line field,
              // where the list is drawn; with no list open every one of these keys is
              // the field's own, below.
              if (!key.ctrl && !key.meta && !(key.name === 'return' && key.shift)
                && (key.name === 'up' || key.name === 'down' || key.name === 'tab' || key.name === 'return' || key.name === 'escape')) {
                const text = inputRef.current;
                if (!text.includes('\n') && cursorRef.current >= text.length) {
                  const step = listKey(text, listRef.current, key, chatComplete);
                  // Esc while something runs also stops it, on the first press: the list is
                  // closed (above) and the key goes on to the stop below.
                  if (step.handled && key.name === 'escape' && snap.canStop) { host.notify(); }
                  else if (step.handled) {
                    disarmEsc();
                    if (step.input !== undefined) {
                      tabRef.current = null;
                      setInput(step.input); inputRef.current = step.input;
                      setCursor(step.input.length); cursorRef.current = step.input.length;
                    }
                    host.notify();
                    return true;
                  }
                }
              }
              // ── Esc: a turn (or a `!command`) running and still stoppable → stop it, on
              // the FIRST press. The claim is `snap.canStop` — the field the hint row
              // draws — never `snap.busy`: a run that goes on after its abort holds NO
              // keys and Esc goes on to its idle steps below, so the person can always
              // leave. The stop touches neither the field nor the queue — the run's end
              // takes the queue up in a new turn, and a failed run puts it back into the
              // field (see `restoreQueue`). Clearing the
              // field and taking the queue back first instead would mean, with a message
              // queued, that the second Esc throws the message
              // away and only the third stops the tool. Idle: non-empty field → clear; empty field at a non-zero bang
              // level → step the level DOWN by one, same as Backspace (closest thing
              // first, before Esc starts arming a chat-wide exit) — leaving `!!` for
              // good this way takes two Escs, one per level; armed → close (docked, that
              // is collapse: closeChat folds the panel and hands the plugin the keys);
              // otherwise arm + hint «Esc again to exit» («… to collapse» docked).
              if (key.name === 'escape') {
                if (snap.canStop) { client.stop(convId(), ''); disarmEsc(); return true; }
                if (inputRef.current.length > 0) {
                  setInput(''); inputRef.current = '';
                  setCursor(0);
                  disarmEsc();
                  return true;
                }
                if (bangLevel > 0) {
                  setBangLevel((bangLevel - 1) as 0 | 1);
                  disarmEsc();
                  return true;
                }
                if (escArmedNow()) { closeChat(); return true; }
                armEsc();
                return true;
              }
              // ── Shift+Tab steps the auto mode (ask → reads → all → ask), the way
              // Claude Code's auto-accept is stepped. It is the chat's own fixed key,
              // not a bound action: the chat owns the keyboard while it is open, and
              // Shift+Tab was doing the plain Tab's completion — a completion nobody
              // asked for by holding Shift.
              if (key.name === 'tab' && key.shift && !key.meta && !key.ctrl) {
                const next = nextAutoMode(shownAuto());
                void setAutoMode(next);
                host.notify();
                return true;
              }
              // ── Tab on the EMPTY field with own messages queued in a turn: the QUEUE is
              // held for the turn's end, or let go at the next step again.
              if (key.name === 'tab' && !key.shift && !key.meta && !key.ctrl && inputRef.current === '' && snap.busy === 'turn' && queued.length) {
                // ⇥ holds the queue to the turn's end, or lets it go at the next step
                // again: the queue is the brain's, so the key asks it to move. The
                // target stands until the brain's push agrees, so two ⇥ in one tick count.
                const held = shownHeld();
                const id = convId();
                const at = queued.length - 1;
                holdWanted.current = { of: id, at, text: queued[at]!.text, held: !held };
                void (held ? target().releaseQueue() : target().holdQueue()).then((fate) => {
                  if (fate === null) return;
                  if (!('refused' in fate)) return;
                  const want = holdWanted.current;
                  if (want?.of === id && want.at === at && want.text === queued[at]!.text) holdWanted.current = null;
                  // A refusal goes to the screen that asked: the drop rule above takes
                  // out one that arrived after the person pressed the key on another.
                  setError(fate.refused);
                  host.notify();
                });
                return true;
              }
              // ── Tab with no list open (Esc closed it, or the line was recalled from
              // history):
              // completion — a `/command`, its argument, a path in shell mode
              // (`chatComplete`). It takes the offer drawn after the caret and then walks
              // the other candidates, the `:` line's way; only with the caret at the end
              // of a one-line field, where the offer is drawn.
              if (key.name === 'tab' && !key.meta && !key.ctrl) {
                const text = inputRef.current;
                if (!text.includes('\n') && cursorRef.current >= text.length) {
                  const next = lineTab(text, tabRef.current, chatComplete);
                  tabRef.current = next.walk;
                  if (next.input !== text) {
                    setInput(next.input); inputRef.current = next.input;
                    setCursor(next.input.length); cursorRef.current = next.input.length;
                    host.notify();
                  }
                } else tabRef.current = null;
                return true;
              }
              // `attachPanel` — the attachment panel under the field: one row per image
              // the draft names, each with its token, and pressed again the rows fold
              // back into the one summary line. A bound action, so
              // `config.keys.attachPanel` moves it and the panel's hint draws whatever
              // it is bound to (`host.keyCap`). The chord is claimed only while the
              // panel has rows and the field's place is free — the pager, a watch and a
              // y/n took their keys before this — and no question waits (a question the
              // typing grace holds back waits too). Otherwise the chord is the person's
              // and goes on untouched. The rows are the builder's membership
              // (`attachPanelRows`): a token whose brief the snapshot carries, so the
              // claim counts briefs, never bare token numbers — a draw with numbers and
              // no briefs has no row to open.
              if (isKey(host.keys.attachPanel ?? [], key) && !snap.pendingConfirm && !snap.pendingQuestion
                && imagesNamed(inputRef.current, new Set(imageBriefs().map((b) => b.n))).length > 0) {
                setAttachOpen((v) => !v);
                host.notify();
                return true;
              }
              // `details` — the master switch: with anything folded it opens
              // everything, pressed again it closes everything, and either way the
              // blocks a click made an exception of go back to following it. A bound
              // action, so `config.keys.details` moves it; it answers to ^o and still
              // to ^r, which every hint written before it named.
              if (isKey(host.keys.details ?? [], key)) { flipAllFolds(); return true; }
              // `headInfo` — folds the head strip in place: the screens on screen and the
              // session's details. A chord (a letter would be typed into the field), acted on
              // an empty field and no open modal like the keys above.
              if (isKey(host.keys.headInfo ?? [], key) && inputRef.current === '' && !snap.pendingQuestion && !snap.pendingConfirm && !helpModalUp()) {
                setHeadOpen((v) => !v);
                setHeadCursor(-1);
                host.notify();
                return true;
              }
              // `toEnd` — back to the conversation's end, what the `↓` control over it
              // does on a click. End is the field's own key too (the end of the line), so
              // the field keeps it while there is text after the caret — a later line of
              // a draft included: only an End on an empty field, or with the caret at the
              // very end of the draft, jumps, and only while the list is away from the end.
              if (isKey(host.keys.toEnd ?? [], key) && viewportRef.current && !viewportRef.current.atEnd
                && cursorRef.current >= inputRef.current.length) { toEndRef.current?.(); return true; }
              // `btwFork` — branch at the question of the `/btw` aside the hint names:
              // the newest one whose answer is finished (src/assistant/btw.ts), never
              // another exchange than the one whose quiet line offers the key. The
              // tangent becomes a session of its own and what the main line did after
              // the question stays behind (the brain's own `btwFork`); the switch is the
              // `/fork` flow. The field holds the key while it has text (the editor's
              // own), and with no aside on screen there is nothing to branch at. A fork
              // that refuses says why, in its note.
              if (isKey(host.keys.btwFork ?? [], key) && inputRef.current === '') {
                // An aside still waiting for its answer is not the key's target — but
                // with asides on screen and none finished, the fork is asked of it and
                // refused, so the person hears why nothing branched.
                const lastAside = snap.messages.findLast((m) => m.role === 'btw' && typeof m.btwId === 'string');
                const id = forkableBtwId(snap.messages as ChatMsg[]) ?? (lastAside ? String(lastAside.btwId) : null);
                if (id) { forkAside(id); return true; }
              }
              // PgUp/PgDn and the wheel belong to the conversation's own scroll box (the
              // view's <ScrollBox> hears them itself).
              // `?` on an empty field opens the chat's mini key dialog; with a draft it
              // is the editor's own character.
              if (isHelpKey(key) && inputRef.current === '' && bangLevelRef.current === 0 && !helpModalUp()) { setKeyHelp(true); return true; }
              // ── Everything else is EDITING, and that is flowtty's editor reducer: caret
              // motion by character, word and visual row, Home/End and the kill bindings
              // per line, a paste going in as ONE key with its line breaks kept (so a
              // pasted newline does not send and pasted letters fire no binding), and
              // the newline keys — Shift+Enter, Alt+Enter, backslash-then-Enter. It says
              // `submit` for a plain Enter; what that means here is the chat's business.
              // The typing itself was stamped at `stampTyping` above.
              const act = editorReducer(
                { value: inputRef.current, cursor: cursorRef.current },
                key as unknown as Parameters<typeof editorReducer>[1],
                { multiline: true, width: chatFieldWidth(width) },
              );
              if (act.kind === 'submit') {
                // The sentence went, and so did the field's text: a question that parked
                // behind it takes the keys at once rather than a grace later. An Enter on
                // an empty field ends it too — the person pressed it to send, and a
                // question waiting has nothing to lose from the field's place.
                lastKeyAt.current = Number.NEGATIVE_INFINITY;
                if (snap.pendingQuestion || childAskNow()) setGraceTick((n) => n + 1);
                const cmd = inputRef.current.trim();
                disarmEsc();
                if (bangLevel > 0) {
                  // One command per bang, like Claude Code's bash mode — but only once
                  // it actually SUBMITS: while something else is still running,
                  // runShellCommand refuses without touching the field (the same
                  // "refused, not queued" contract `!command` always had), and a
                  // retried Enter must go through that same refusal again, not fall
                  // into a mode-less field where the text queues as a chat message
                  // instead. An empty command still drops the level — it did submit,
                  // runShellCommand's own check just has nothing to run.
                  if (!snap.busy) setBangLevel(0);
                  // Enter runs the field text exactly as it reads — level 1 as the
                  // plain command, level 2 handed to the terminal — with no
                  // inspecting it for a leading `!`, which would force an interactive
                  // run and eat the bang a literal shell negation needs.
                  void runShellCommand(cmd, bangLevel === 2);
                } else if (cmd.startsWith('/')) {
                  // A command goes into ↑/↓ like any line (unless it says `history:
                  // false`) — before it runs, and again after if it replaced the
                  // history: `/resume 2` loads that session's own, and ↑ there should
                  // still offer the `/resume` that led to it.
                  const kept = keptInHistory(cmd, historyCommands(cmd));
                  if (kept) rememberPrompt(cmd);
                  histAt.current = null;
                  histShown.current = '';
                  void runChatCommand(cmd.slice(1));
                  // A command that loaded another history (`/resume`) takes the line
                  // behind it; the brain's own dedup makes the common case add nothing.
                  if (kept) rememberPrompt(cmd);
                }
                // A `!command`/`!!command` typed as plain text (not via the bang
                // level — e.g. pasted whole into an empty field, since a paste is
                // never decoded into a level change, or a queued draft restored with
                // its bang(s) still on it) still runs, the legacy way, read with the
                // same decoder history uses. Refused while something runs rather than
                // queued: a command fired later, into a state nobody is looking at,
                // is a surprise.
                else if (cmd.startsWith('!')) {
                  const { level, cmd: decoded } = decodeBangLine(cmd);
                  void runShellCommand(decoded.trim(), level === 2);
                }
                else if (snap.busy !== null) {
                  // An answer is coming: queue instead of dropping the keypress. A gone
                  // brain takes neither: the line is refused and the text stays.
                  if (cmd && !refusedGone()) { client.enqueue(convId(), cmd); setField(''); }
                } else if (!cmd && snap.continueOffer) void send(CONTINUE_WORD);
                else send();
                return true;
              }
              if (act.kind === 'edit') {
                // A content edit ends the history recall (`ListState.fromHistory`); a
                // moved caret alone brings no list back.
                if (act.state.value !== inputRef.current) { tabRef.current = null; disarmEsc(); listRef.current.fromHistory = false; }
                setInput(act.state.value); inputRef.current = act.state.value;
                setCursor(act.state.cursor); cursorRef.current = act.state.cursor;
                host.notify();
              }
              return true;
            },
          });
          // Trigger-open: `F` (Shift+f) opens the chat from any base state (a domain-
          // agnostic host has no task-detail overlay, so a gate checking
          // `overlay === 'detail'` would always be false and the key would never
          // fire). triggerOpenable still guards the
          // command line / an open modal and when the chat is
          // already open; closed is not handled by the base consumer (priority 0).
          addTrigger({ host, action: 'chat', isOpen: () => focused, open: () => openChat() });
          // The `sessions`, `work` and `pipelineDesk` keys wherever the chat does not
          // have the keyboard (the start screen, a plugin's screen). A chord:
          // `addTrigger` compares the bare name, so the whole key is compared here.
          host.useInputHandler({
            mode: 'consume',
            priority: (u) => (u.cmdOpen || u.modalActive || focused ? 0 : 10),
            handler: (key) => {
              if (focused) return false;
              if (isKey(host.keys.sessions ?? [], key)) { openPicker(); return true; }
              if (isKey(host.keys.work ?? [], key)) { openWork(); return true; }
              if (isKey(host.keys.pipelineDesk ?? [], key)) { openDeskOn('pipelines'); return true; }
              return false;
            },
          });
          if (!open) {
            // Collapsed at the bottom, the panel keeps one row: the turn's status, or how
            // to bring it back.
            if (layout !== 'panel' || dock?.side !== 'bottom') return null;
            const cap = focusCap || bindingGlyph(host.keys.chatCollapse);
            return renderChatStrip({ width, theme: host.config.theme as never, status: statusRow, keyHint: cap ? `${cap} chat` : '', unread });
          }
          // What the screens show, asked once per draw: the title names it and the meter
          // counts it, as the next request will carry it. Timed, as the reading below is:
          // the two cost every draw of the chat, a keystroke among them.
          const drawStart = performance.now();
          const screen = screenNow();
          drawCosts.current.screen = performance.now() - drawStart;
          // The field's completion: the part of the offer not typed yet right after the
          // caret and its label, and the candidates left to complete — a lone one
          // included — as the list over the field
          // (`listRef`) — a `/command`, its argument, or a path in shell mode
          // (`chatComplete`), through the `:` line's own `lineViewWithList`. With the list
          // closed by Esc, Tab walks the candidates: the field then holds a whole one,
          // and the view takes the others from where the walk started (`tabRef`). Only
          // with the caret at the end of a one-line field, where the offer can be drawn.
          const shown = !input.includes('\n') && cursor >= input.length ? lineViewWithList(input, cursor, tabRef.current, listRef.current, chatComplete) : null;
          const completion = shown ? { ...shown.view, list: shown.list } : null;
          // The watched child as the chat draws it: its own rows and folds, never the session's.
          const watchedNode = watching ? snap.tree.find((n) => n.key === watching.node) : undefined;
          const watchAsk = watching ? watchAskNow() : null;
          const watchAskIsBlock = watchAsk ? watchAskShape(dock?.panel.width ?? width) === 'block' : false;
          const offeredNow = watching && snap.ask ? askFrom(snap.ask) : null;
          const elsewhere = watchElsewhere();
          // The fate line where the person answered: the watch panel of the node a scoped
          // answer settled, its row added beside the drawn list — never into it.
          const watchFate = watching ? fateOn(watching.node, offeredAskId(watchAsk)) : null;
          // A live child past `WATCH_CHILDREN_MAX` has no `ChildDraw`: the watch says why
          // its list is empty instead of drawing nothing — every time the push left its
          // rows out, whatever waits in it (the tree's `asks` flag keeps a request counted
          // in the work strip either way). Rows the watch kept are rows drawn: no notice
          // stands over them, and the notice names a request only when one waits.
          const watchCapped = watching && watching.ended === null && !watchChild && !watchRows.length
            ? `past the screen's 20-child budget — its rows are not carried${watchedNode?.asks ? '; its request still waits' : ''}`
            : null;
          const watchView: WatchView | null = watching ? {
            // The labels from the session down to the node, as the watch recorded them.
            path: watching.path,
            rows: chatRows(((watchFate ?? watchCapped) ? [...(watchRows as ChatMsg[]), { role: 'note', content: (watchFate ?? watchCapped)! }] : watchRows) as Parameters<typeof chatRows>[0], { ...rowOpts(watchFolds), forkKey: '' }),
            state: watchState(watchedNode, watching.ended),
            ended: watching.ended !== null,
            working: watchedNode?.status === 'working',
            ask: watching.ask ? stopQuestionYesNo({ label: watching.label, below: watchedNode?.below ?? 0 }) : null,
            request: watchAsk?.kind === 'confirm' && watchAskIsBlock ? { ...watchAsk.request, path: watchAsk.path } : null,
            question: watchAsk?.kind === 'ask' && watchAskIsBlock ? watchAsk.request.state : null,
            notice: watchAsk && !watchAskIsBlock ? `⏸ ${tooSmall(watchAsk)}` : elsewhere ? waitsText(offeredNow!, keyGlyph('escape')) : null,
            asked: !!watchAsk,
            toEnd: watchToEndRef,
            // Where the watch's rows are on the screen, and which row to put at the top
            // once its folds have changed its rows — the two channels a click needs.
            onViewport: (v: Viewport) => { watchViewportRef.current = v; },
            scrollTo: watchScrollTo,
          } : null;
          // The chat's own work, read ONCE for the door's count and for who waits on the
          // person — the hint's badge and the strip's rows come from the same walk.
          const chatHome = convRef.current;
          const chatWork = chatHome ? workRowsOf(chatHome) : { rows: [] as WorkRow[], waiting: 0 };
          // The chat's fate line stands at the end of what is drawn, keyed to the ask that
          // surface shows now (`childAskNow` included — the child's block standing in the
          // field's place is a chat ask). It is ADDED beside the list at draw: `messages`,
          // `conv.drawnRows` and everything a save or the journal keeps stay the
          // conversation's own rows.
          const chatFate = fateOn(convId(), snap.pendingQuestion?.identity?.askId ?? snap.pendingConfirm?.identity?.askId ?? offeredAskId(childAskNow()));
          // The note line the chat opens each time on: where the session sits — the
          // project, the shell's directory, and — for a session the person is back in —
          // its title and when it last worked (assistant/session-text.ts). The row the
          // brain's list carries is the source of the title and the time; a session
          // nothing saved yet has neither and says just the place. Redacted like every
          // line the chat draws from something outside.
          const whereRow = badgeRowsRef.current.find((r) => r.id === (snap.sessionId ?? convId())) ?? null;
          const where = redactSecrets(whereNote(snap.project ?? cwdNow() ?? null, cwdNow() ?? null, whereRow?.title ?? '', whereRow ? sessionWhen(whereRow.updatedAt) : ''));
          // The head strip's details: the notes the host already said (the model, the
          // project's instructions, the shell's directory, what `/clear` kept) with live
          // fallbacks for what no note has said yet. The current screen is the last row a
          // click focused, else the first focusable one.
          const headDetails: Array<{ label: string; value: string }> = (() => {
            const noted = new Map(headNotes.details.map((d) => [d.label, d.value]));
            const out: Array<{ label: string; value: string }> = [];
            const add = (label: string, value: string | undefined) => {
              const text = value ? redactSecrets(value) : '';
              if (text) out.push({ label, value: text });
            };
            add('model', noted.get('model') ?? modelMark(host.config.ai, snap.model, snap.effort));
            if (snap.project) add('project', tildePath(snap.project));
            add('shell', noted.get('shell') ?? (cwdNow() !== undefined ? tildePath(cwdNow()!) : undefined));
            add('Project instructions', noted.get('Project instructions'));
            return out;
          })();
          const headScreens: ChatHeadScreen[] = (() => {
            const items: ChatHeadScreen[] = screen.map((it) => ({ label: it.label, ...(it.focus ? { focus: it.focus } : {}), ...(it.current ? { current: true as const } : {}) }));
            // A plugin that knows what the person is looking at marks its own row (`current`);
            // only when none does does the host fall back to the last row a click opened,
            // and failing that the first focusable one.
            let currentAt = items.findIndex((s) => s.current === true);
            if (currentAt < 0) {
              const focused = lastFocusedRef.current;
              currentAt = focused ? items.findIndex((s) => sameFocus(s.focus, focused)) : -1;
            }
            if (currentAt < 0) currentAt = items.findIndex((s) => !!s.focus);
            return items.map((s, i) => (i === currentAt ? { ...s, current: true } : s));
          })();
          const head = where
            ? { where, open: headOpen, details: headDetails, screens: headScreens, ...(headOpen && headCursor >= 0 && headCursor < headScreens.length ? { cursor: headCursor } : {}) }
            : null;
          // The mini key dialog draws over the screen that holds the keys: the btw
          // dialog and the fullscreen viewer draw their own copy over it instead.
          const keyHelpOnChat = keyHelp
            && !(snap.btwDialog && snap.btwDialog.btwId !== btwDismissed)
            && !(diffOpenRef.current && diffFullRef.current)
            && !(layout !== 'panel' && !!(host.store as { help?: { helpModal?: boolean } }).help?.helpModal);
          const chatProps: Record<string, unknown> = {
            width, height, theme: host.config.theme, keyHelp: keyHelpOnChat, messages: chatFate ? [...headNotes.visible, { role: 'note', content: chatFate }] : headNotes.visible, input, streaming, error, standing, toolLabel, phase, verb, cursor, escArmed,
            // An armed Ctrl+C / Ctrl+D / Ctrl+Z (the App's, `^c again to exit`) — drawn
            // where `Esc again to exit` is.
            armedHint: (host.services as { armedHint?: string }).armedHint ?? '',
            // `Esc stops` only while there is something it stops — the same `canStop`
            // field the key handler claims on (`SnapData.canStop`), so the hint and the
            // key can never disagree. And not while a docked chat has given the keyboard
            // to the plugin: Esc is its then.
            stoppable: snap.canStop && focused,
            // What is open and what is folded, the cap of the key that changes it, and
            // the two channels a click needs: where the conversation is on the screen,
            // and which row to put at the top once a fold has changed the rows.
            folds,
            // The session on screen, as the list's own key: another session mounts a list
            // of its own (its offset, follow flag and measured height are its own). The
            // handle's id is the session's own id once it has one — a session opened from
            // its file or taken back is adopted under that id — and its process key
            // before; either way it is the same for the session's whole life.
            sessionKey: convId(),
            detailsKey: firstGlyph(host.keys.details),
            // The aside block's fork action, drawn as the cap of what it is bound to — a
            // hint names no key of its own (host.keyCap).
            forkKey: host.keyCap('btwFork'),
            onViewport: (v: Viewport) => { viewportRef.current = v; },
            scrollTo,
            bangLevel,
            // Where `!` / `!!` will run, for the hint row in shell mode — the brain's
            // shell directory, read from its engine state.
            shellCwd: bangLevel && cwdNow() !== undefined ? tildePath(cwdNow()!) : '',
            // The sticky head strip at the top of the conversation column.
            head,
            headKey: head ? host.keyCap('headInfo') : '',
            // How much runs without a y/n — said on the hint line, so the mode is never
            // a hidden state, while an answer is coming as much as between turns.
            // `autoRun` (the person's `shell.autoRun`, read per draw) changes what `all`
            // is called: commands run unasked too.
            autoMode,
            autoRun: shellAutoRun(host.config as { shell?: unknown }),
            autoHeld,
            ...(snap.scope ? { scopeName: snap.scope.name } : {}),
            // The numbers the conversation's images carry — their tokens are drawn as
            // attachments — what each of them stands for (the panel under the field
            // names the files), and whether attaching is on (the hint names Ctrl+V then).
            imageNumbers: [...imageNumbers()],
            imageBriefs: [...imageBriefs()],
            // The panel's state — the summary line or a row per file — and the cap of
            // the key that flips it, drawn from its binding (host.keyCap).
            attachOpen,
            attachKey: host.keyCap('attachPanel'),
            imagesOn: imageLimits(host.config.ai).enabled,
            pager: pagerShown && pager ? { rows: pagerRows, title: pagerTitle(pagerRows, pager) } : null,
            watch: watchView,
            // Docked beside the plugin's screen: the frame marks which side has the keys.
            docked: layout === 'panel',
            focused,
            wheel: wheelRef,
            toEnd: toEndRef,
            escWord: layout === 'panel' ? 'collapse' : 'close',
            pendingConfirm: watching ? null : pendingAsk ?? (shownChild?.kind === 'confirm' && shownShape === 'block' ? { ...shownChild.request, path: shownChild.path } : null),
            // A question the grace holds back is not drawn in the field's place: the field
            // keeps its draft and a strip above it says what waits (ask-children-spec.md
            // (subagent y/n)).
            askNotice: ownHeldNow || childHeld
              ? '? a question is waiting'
              : shownChild && shownShape === 'notice' && !pendingAsk
              ? (!fieldEmpty()
                ? (shownChild.kind === 'ask'
                  ? `⏸ a question from «${shownChild.owner.label}» waits — ${bangLevel > 0 ? 'leave shell mode' : 'clear the field'} to answer it`
                  : `⏸ ${shownChild.path.join(' › ')} waits for a y/n — ${bangLevel > 0 ? 'leave shell mode' : 'clear the line'} to answer`)
                : `⏸ ${tooSmall(shownChild)}`)
              : null,
            pendingQuestion: ownHeldNow ? null : pendingQuestion ?? (!watching && shownChild?.kind === 'ask' && shownShape === 'block' && !childHeld ? shownChild.request.state : null),
            picker: picker ? pickerLive(picker) : null,
            // A plugin command's panel: its rows as the plugin gives them now, its keys
            // with their caps.
            panel: panel ? (() => {
              const { rows, error: rowsError } = panelRows(panel);
              const top = panelTop(panel);
              // The strip's tabs are read at every draw, like its rows; a `tabs()` that
              // throws draws no strip rather than taking the chat down.
              const tabs = (() => { try { return top.tabs?.() ?? []; } catch { return []; } })();
              // Everything the plugin put in it is redacted before it is drawn.
              return redactDeep({
                title: top.title, rows: rows.map((r) => ({ ...r })), cursor: panelCursor(panel, rows),
                notice: rowsError ? `⚠ ${rowsError}` : panel.notice, empty: top.empty ?? '',
                keys: panelKeys(panel).map((k) => ({ cap: keyGlyph(k.key), label: k.label })), nested: panel.stack.length > 1,
                look: top.look ?? 'window', tabs,
                // ↑ closes on the first row when the panel says so — the same rule
                // `panelKey` reads, so the hint can never offer a close the key refuses.
                upAtTopCloses: top.upAtTopCloses,
              });
            })() : null,
            // `/diff`: the working tree as the panel draws it — what the last walk answered,
            // the files the person folded and the files they marked reviewed. The cursor
            // rests on a file's own row; the source, the marks, the one-file view and the
            // key caps are what the chat holds for the viewer.
            diffPanel: diffOpen ? {
              sections: diffSections,
              collapsed: diffCollapsed,
              cursor: diffCursor,
              source: diffSourceRef.current,
              reviewed: diffReviewed,
              single: diffSingle,
              scrollNonce: diffScrollNonce,
              // Every action's own cap — what `config.keys` moved it to, if anything —
              // keyed as the panel's hint reads them (`host.keyCap` per action), plus the
              // one fixed key the hint names: `escape` closes the viewer from an idle chat
              // and is no action of its own, so its glyph is `keyGlyph`'s — the hint's
              // close segment reads it, and draws `esc close` as the design has it.
              caps: {
                ...Object.fromEntries(DIFF_ACTIONS.map((a) => [a, host.keyCap(a)])),
                escape: keyGlyph({ name: 'escape' }),
              },
              loading: diffLoading, gitless: diffGitless, failed: diffFailed, onFold: foldDiffFile,
            } : null,
            // The key handler's one channel to the panel's list scroll, handed over for
            // the render to fill (`renderDiffPanel`'s `bodyRef`).
            diffBody: diffBodyRef.current,
            // What a click acts on is underlined under the pointer when the backend
            // reports hover (`ui.mouse` and `ui.hover`, read at start like the backend).
            hover: hoverEnabled(host.config as Record<string, unknown>),
            // A click on a row of the picker or a panel puts the cursor there, as ↑/↓
            // would; ⏎ still opens. A click that moves the cursor takes an armed `^x`
            // away with it, as ↑/↓ do: the arm names the row it was set on.
            onPickRow: (index: number) => {
              // The desk's rows take a click as the picker's do; a click that moves the
              // cursor takes an armed `^X` away with it, as ↑/↓ do.
              const deskHere = deskRef.current;
              if (deskHere) { if (index !== deskHere.cursor) setDesk({ ...deskHere, cursor: index, armed: undefined }); return; }
              const p = pickerRef.current;
              if (p) {
                if (p.mode === 'scope') { if (index !== p.choiceCursor) setPicker({ ...p, choiceCursor: index, notice: '' }); return; }
                if (p.mode === 'list' && index !== p.cursor) setPicker({ ...p, cursor: index, notice: '', armed: null });
                return;
              }
              const q = panelRef.current;
              if (!q) return;
              const top = panelTop(q);
              // A move is observed as a key's is (`onCursor`): a preview, never a
              // decision. A throw is no click's business.
              const observe = (id: string | undefined) => {
                if (id === undefined) return;
                try { top.onCursor?.(id, index); } catch { /* observation only */ }
              };
              // Only a panel that follows its rows reads them here, to remember the clicked
              // row by id; any other keeps the index alone — and reads them only for an
              // observer, so a click that decides nothing costs the plugin no rows.
              if (top.follow) {
                const { rows } = panelRows(q);
                if (index === panelCursor(q, rows)) return;
                const id = rows[index]?.id;
                setPanel({ ...q, cursor: index, at: id });
                observe(id);
              } else if (index !== q.cursor) {
                setPanel({ ...q, cursor: index });
                if (top.onCursor) observe(panelRows(q).rows[index]?.id);
              }
            },
            queued: queued.map((m) => ({ text: m.text, ...(m.by ? { by: m.by } : {}) })),
            // The queue's ⇥ hold: ONE flag over the person's own lines, read from the
            // drawn snapshot (absent = not held, or an older brain).
            held: snap.held === true,
            // The waiting inbox items, drawn dim under the queued lines: a child's result,
            // a peer's message, a plugin's post — never the kinds that speak for
            // themselves elsewhere (a pipeline trigger, a shell end).
            inboxDrawn: snap.inboxDrawn ?? [],
            // What the last queued message waits for: the turn's next step, or its end
            // (held, ⇥) — none outside a turn, where it goes when the command ends.
            // By the delivery's own rule (`queueWait`), with the queue's held flag.
            queueWaits: queued.length && snap.busy === 'turn' ? queueWait(queued, queued.length - 1, (q) => q.image === true, snap.held === true) : null,
            // The model this conversation runs, after the chat's own name, with the
            // thinking level it sends beside it; the watch's path or the pager's title
            // (the shell's command) follows it after ` · `.
            model: modelMark(host.config.ai, snap.model, snap.effort),
            elapsed: elapsedMs, emptyNotice, toolCount, completion, continueOffer,
            // What the turn has cost so far, as the provider reported it (0 — nothing
            // reported, and nothing is drawn).
            turnTokens,
            // How many lines a block a CLICK opens shows; `^o` opens it in full.
            viewLines: Number((host.config.plugins as Record<string, { runOutputLines?: unknown }> | undefined)?.assistant?.runOutputLines) || VIEW_CAPS.folded,
            // How the work between the steps is drawn — folded by default; a step is always in full.
            notes,
            // Every renderer the chat can draw a view with (the host's own `console`
            // plus each plugin's, collected at boot — src/loader/registry.ts). The
            // same value `rowOpts` above reads, and the same fallback `renderChatModal`
            // itself defaults to.
            viewRenderers,
            now: Date.now(),
            onViewFail,
            // Background work in flight: this chat's own rows, and the work of the
            // conversations it left (`backgroundInFlight`). The count outlives `/new`
            // and a switch.
            bgCount: chatWork.rows.length + backgroundInFlight(client.snapshot().conversations, convId()),
            // This chat's own work — the same walk the `↓` key opens on (`workRowsOf`):
            // the door's rows, and how many of them wait on the PERSON (the strip's own
            // `asking` — a question a task put to its parent's chain is not one). The hint's
            // badge counts the door's rows while the door has work and says who waits.
            bgDoor: chatWork.rows.length,
            bgWaiting: chatWork.waiting,
            // The `/btw` asides that run now: the hint strip pulses `‡ btw` while one does.
            btwPending: snap.btwPending ?? 0,
            // The other sessions that wait for an answer or ended unread — the LIST's
            // rows carry it (the brain's `unseen` mark and its waiting status), so a
            // session put away unread counts although no live conversation stands for
            // it. The one on screen never counts itself.
            ...(() => {
              const others = badgeRowsRef.current.filter((r) => r.id !== convId() && r.id !== snap.sessionId);
              return {
                waitingElsewhere: others.filter((r) => r.status === 'waiting').length,
                unreadElsewhere: others.filter((r) => r.unseen === true).length,
              };
            })(),
            ...(() => {
              // The badge of how full the model's context is is a READING, kept until the
              // next time it is measured: at a turn's end (its usage moves), at a
              // compaction (the summary moves) and on demand (the panel opening). It is
              // drawn as what it last read, never re-measured per streamed chunk — the
              // measure walks the whole history and lives on the brain.
              const kept = contextReadingRef.current;
              const r = kept?.data.reading ?? { used: 0, window: 0, ratio: 0, measured: false, parts: [] };
              return {
                contextBadge: contextBadge(r),
                contextWarn: r.ratio >= CONTEXT_WARN_AT,
                contextPanel: contextOpen ? r : null,
                contextCacheLine: contextOpen ? cacheLine(snap.usage ?? null) : '',
                contextRecallLine: contextOpen && kept ? recallLine(kept.data.stubbed, kept.data.recalled) : '',
              };
            })(),
            // The assistant's task plan (todo tool), read from the brain's engine state:
            // a snapshot, so the render never mutates the tool's module state. A change
            // the tool makes moves the conversation, and the next read replaces it. The
            // open promises are the plan's own records; a closed one is its audit trail,
            // not a row.
            todo: planNow(),
            promises: promisesNow(),
          };
          // The measures the keys read: whether `/diff`'s panel is drawn, and the width the
          // conversation's rows are laid out at.
          const room = chatRoom(chatProps as unknown as Parameters<typeof chatRoom>[0]);
          headLayoutRef.current = room.headLayout;
          // The chat's frame in terminal coordinates, for the pointer's press (above).
          chatRectRef.current = layout === 'panel'
            ? (dock && !dock.collapsed ? dock.panel : null)
            : { left: 0, top: 0, width, height };
          // Whether the panel is drawn: the split the layout gave, which the key handlers read.
          diffShownRef.current = !!room.split && (room.split.mode === 'side' || room.split.diff.height > 0);
          // The rows the panel's body draws in this layout — the pane's height less its
          // frame and the hint row — for the half-page key's rows. The fullscreen draws at
          // the chat's whole area: its frame and hint row take the same three rows.
          diffBodyRowsRef.current = diffFull ? height - 3 : room.split ? room.split.diff.height - 3 : 0;
          // The conversation's rows are laid out at its half while the panel stands beside
          // them — the measure `renderChatModal` draws them at (`chatSplitWrap`) — so a
          // click's row arithmetic, an anchor and the pager's `blockRows` act on what the
          // screen shows.
          chatWrapRef.current = room.split && room.split.mode === 'side'
            ? chatSplitWrap(room.split.chat.width)
            : chatWrapWidth(width);
          // The pipeline desk drawn in the conversation's place, as the session picker is
          // (`renderChatModal`'s own rule: a pending question or y/n is drawn with the
          // chat instead, and answered first). The chat's node is the chat.
          const deskData = deskDataRef.current;
          const deskNode = desk && deskData && !snap.pendingQuestion && !snap.pendingConfirm
            ? renderPipelineDesk({
                width, height, theme: host.config.theme as never,
                desk: { state: desk, data: deskData, detail: deskDetail },
                error, docked: layout === 'panel', focused, onPickRow: chatProps.onPickRow as (index: number) => void, keyHelp,
              })
            : null;
          const chatNode = deskNode ?? (host.viewRegistry.chat as (p: Record<string, unknown>) => unknown)(chatProps);
          // A draw slower than a frame's worth of work says where its time went: the
          // screens' contexts and the context reading are the chat's own per-draw costs,
          // the rest is the frame itself. Once a second, as one log line (`[perf]`, the
          // log `L` shows) — a lagging chat is one line after another otherwise.
          const drawMs = performance.now() - drawStart;
          if (drawMs >= DRAW_SLOW_MS && performance.now() - drawCosts.current.at >= 1000) {
            drawCosts.current.at = performance.now();
            const { screen: screenMs, context: contextMs } = drawCosts.current;
            const line = `[perf] chat draw: screen ${screenMs.toFixed(1)} · context ${contextMs.toFixed(1)} · rest ${(drawMs - screenMs - contextMs).toFixed(1)} · total ${drawMs.toFixed(1)} ms`;
            queueMicrotask(() => (host.services as Record<string, any>).pushLog?.(line));
          }
          // `f`'s fullscreen grown over the chat's whole area — with the rows of a pending
          // y/n or question drawn over it at a higher zIndex. The viewer's own dialog
          // takes the screen instead of it while it is up, as it takes the chat's place
          // in the split — and so does the `/btw` dialog (`ui.btw dialog`), which holds
          // the keyboard while it is open. Modals at one zIndex paint one over the
          // other, so they are exclusive: the dialog draws, the fullscreen draws again
          // when the dialog closes.
          // The `/btw` dialog (`ui.btw dialog`): the exchange the answer opened, drawn
          // over the chat for as long as its state is up (the key block above closes it).
          const btwDialog = snap.btwDialog && snap.btwDialog.btwId !== btwDismissed ? snap.btwDialog : null;
          const diffFullDrawn = diffOpenRef.current && diffFullRef.current && !panel && !btwDialog;
          // Core's help is drawn in the host's own layer (the plugin side), which the
          // chat's slot is painted over — with the chat up its help would open behind the
          // chat. While its flag is set the chat draws the very render the help is made
          // of over itself, at the chat area's own origin: what the person sees is here,
          // and the host's own copy is painted beneath it, the same frame, pixel for
          // pixel (the dim backdrop flags cells; two draws of it darken nothing twice).
          // Docked (`panel`) the chat's slot holds only its panel and the host's own help
          // is fully visible beside it — drawing this copy there would put a SECOND help
          // window over the chat. So it is drawn only where the slot covers the whole
          // screen (`layout`, src/runtime/panel-layout.ts).
          const helpOpen = layout !== 'panel' && !!(host.store as { help?: { helpModal?: boolean } }).help?.helpModal;
          if (!diffFullDrawn && !helpOpen && !btwDialog) return chatNode;
          return ui.h(ui.Fragment, undefined,
            chatNode,
            diffFullDrawn ? renderDiffFull({
              width,
              height,
              theme: host.config.theme as never,
              view: chatProps.diffPanel as DiffPanelView,
              bodyRef: diffBodyRef.current,
              question: chatProps.pendingQuestion as AskState | null,
              confirm: chatProps.pendingConfirm as ConfirmAsk | null,
              askWrap: room.wrap,
              keyHelp,
            }) : null,
            btwDialog
              ? renderBtwDialog({
                  width,
                  height,
                  theme: host.config.theme as never,
                  question: btwDialog.question,
                  answer: btwDialog.answer,
                  copyKey: host.keyCap('btwCopy'),
                  forkKey: host.keyCap('btwFork'),
                  askQuestion: chatProps.pendingQuestion as AskState | null,
                  askConfirm: chatProps.pendingConfirm as ConfirmAsk | null,
                  askWrap: room.wrap,
                  keyHelp,
                })
              : null,
            helpOpen
              ? ui.h(ui.Box, { position: 'absolute', top: 0, left: 0, width, height, zIndex: 16, flexDirection: 'column', justifyContent: 'center', alignItems: 'center' },
                  // The key rows: the SAME snapshot the modal took at open (`store.help`,
                  // set by core's help component) — one open, one list, however many
                  // copies of the frame draw it.
                  (host.viewRegistry.help as (p: Record<string, unknown>) => unknown)({ width, height, theme: host.config.theme, helpOpen: true, commands: host.commandRegistry, keys: host.keys, keyHints: (host.store as { help?: { keyHints?: string[] } }).help?.keyHints ?? [], keyHelp: !!(host.store as { help?: { keyHelp?: boolean } }).help?.keyHelp }))
              : null);
        };
      },
    },
  });
}

export default buildAssistantPlugin;
