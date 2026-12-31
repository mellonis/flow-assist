// Built-in modal renderers: chat, help, log — the host's own. A plugin's modals
// (a tracker's relation, tags, filters…) are the plugin's.
//
// Each renderer is a PURE function `(props) => ReactElement` — the owning plugin
// modal (assistant.chat / core.help / log.log) computes state and passes it here as
// props, so nothing reads or sets state from the render side. The file is written as
// `.ts` with explicit `h()` (createElement) calls — `tsconfig.json` includes `*.ts`
// only, so a `.tsx` view would silently bypass `bun run typecheck`.
//
//   - The chat's title names what the person's screens show — the labels of the
//     plugins' `chatContext` items (`services.chatContext`) — when there are any.
//   - `renderChatModal` accepts `completions { matches, sel }` and completes a
//     `/`-command inside the field.
//   - `theme` may be undefined or lack a surface, so every `theme.<surface>.<key>`
//     read is guarded (`m = theme?.chat ?? {}`).

import { askRows, askSubmitRows, askTabs, type AskRow, type AskState, type AskSubmitRow, type AskTab } from '../assistant/ask.js';
import { INTERRUPTED } from '../assistant/brain-lost.js';
import { autoBadge, type AutoMode } from '../assistant/auto.js';
import { forkableBtwId } from '../assistant/btw.js';
import { VERBS } from '../assistant/verbs.js';
import { END_LINES } from '../assistant/job-text.js';
import { todoMarker } from '../assistant/plan.js';
import { cellWidth, cutLeft, cutStep, headClusters } from '../cells.js';
import { answerText, readParts, reasoningSummary, shownText, trailTone, turnSegments, type NotesMode, type TrailTone } from '../assistant/step.js';
import { adopt, isClicked, isOpen, isRecordId, foldId, openInFull, toggleFold, type FoldState } from '../assistant/folds.js';
import { imageTokenRanges, splitTokens, type ImageBrief } from '../assistant/images.js';
import { attachPanelRows } from './attach-panel.js';
import { markText, type ImageMark } from '../assistant/tool-images.js';
import { changeCounts, changeMarkdown, diffRows, diffRowGroups, drawnDiff, fileDiffCounts, type ChangeView } from '../assistant/diff.js';
import { diffFileKey, type DiffSection, type FileDiff } from '../assistant/working-tree.js';
import { VIEW_CAPS, frameView, isConsoleKind, viewRevision, type ViewRecord, type ViewRenderers } from '../assistant/views.js';
import { viewGroups, type GroupMsg, type ViewGroup } from '../assistant/view-groups.js';
import { renderConsole } from '../assistant/console-view.js';
import { CELL_FREE, CELL_FULL, CONTEXT_WARN_AT, GRID_COLS, GRID_ROWS, contextFootnote, contextGrid, contextHeading, contextLegend, tokensBadge, type ContextReading, type GridCell } from '../assistant/context-meter.js';
import { PICKER_ARMED_MS, choiceMatches, formatBytes, nextScope, pickerGroups, rowStatus, sourceWords, type PickerScope, type PickerState } from '../assistant/session-picker.js';
import { runMark, tildePath } from '../assistant/shell.js';
import { formatDuration } from '../assistant/duration.js';
import { limitKeyName, type RoundLimitKey } from '../assistant/rounds.js';
import { sessionWhen } from '../assistant/session-text.js';
import { KEY_HELP_HINT, fitHints, keyHelpRows, type Hint } from './hints.js';
import { headLabel } from '../assistant/conversation-types.js';
import type { QueuedData, SessionRow } from '../server/protocol.js';
import type { InboxDrawn } from '../assistant/conversation-types.js';
import { outcomeStamps } from '../assistant/outcome.js';
import { Fragment, createContext, createElement as h, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { nextGrapheme, rowIndexAt, wrapText } from '@flowtty/core';
// The inline piece of ONE line of text (the `Span` named below is the local type of a
// laid-out markdown span, not the component).
import { Span as TextSpan } from '@flowtty/react';
import { bindingGlyph, drawnCaps, isFixedKeyCap, keyGlyph, splitHint } from '../playback/keys.js';
import { diffPanelLayout } from '../runtime/panel-layout.js';
import type { CompletionList } from '../config/commandline.js';
import { redactSecrets } from '../assistant/secrets.js';
import {
  Box,
  ScrollBox,
  ScrollList,
  Shimmer,
  Text,
  useHover,
  useInput,
  layoutMarkdown,
  layoutMarkdownDetailed,
  caretPosition,
  inputRows,
  windowAround,
  type MarkdownOptions,
  type ScrollBoxHandle,
  type ScrollMetrics,
  type WrapContinuation,
} from '@flowtty/react';

// ─── Shapes ────────────────────────────────────────────────────────────────────
// The chat message the assistant plugin hands over (role + optional fields).
interface ChatMsg {
  role: string;
  content?: string | null;
  // The round being written now, before anyone knows whether it is the answer.
  live?: string;
  // The round being written carries a tool call: it is a step, not the answer.
  liveQuiet?: boolean;
  // What happened before it, in order: the steps (the text of each round that went
  // on to call a tool) and the changes the writes reported (src/assistant/step.ts).
  parts?: unknown;
  reasoning?: string;
  // The turn ran out of rounds after this many, with no answer.
  roundLimit?: number;
  // The answer OR the thinking fell into a run and the guard stopped it: how many
  // characters were dropped (src/assistant/loop-guard.ts). The head above is the
  // answer; this line says what was cut and that the model never sees it.
  looped?: number;
  // The stream the guard cut — a record with no `channel` reads as `answer`.
  channel?: 'answer' | 'reasoning';
  // The last step of a turn that stopped at the cap — where it stopped.
  roundLimitAt?: string;
  // Set when it was the token budget (`ai.maxTurnTokens`) that stopped it: the tokens spent.
  roundLimitTokens?: number;
  // The config key whose round cap stopped it: a background task's `ai.taskRounds`, every
  // other turn's `ai.maxRounds` (absent, `ai.maxRounds`).
  roundLimitKey?: RoundLimitKey;
  duration?: number;
  stopped?: boolean;
  // The cap of the key that stopped the turn when it was not Esc (`^c`). A session
  // saved before it has none and reads `stopped (Esc)`, as it did.
  stoppedBy?: string;
  // The answer a lost brain cut off: the client's quiet mark, replaced by the brain's
  // own record on reconnect.
  interrupted?: boolean;
  // The blocks a tool asked the host to draw (role 'view'): a command's output.
  views?: ViewRecord[];
  [k: string]: unknown;
}
// One executed tool in a turn, for the persistent `▸ name (args) → outcome` trace.
interface ToolRun {
  name: string;
  args?: unknown;
  outcome: string;
  detail?: string;
  // The images the call returned, drawn as one row each under its line (`▣ shot.png
  // · 400×300`) — the mark, never the image (src/assistant/tool-images.ts).
  images?: ImageMark[];
}
// The assistant's task plan (the `todo` core tool). Rendered as a fixed block above
// the field: flowtty's checkbox glyphs (`todoMarker` — ☐ pending, ⊟ in progress, ☑
// done) in the plan's own order, the item's text and nothing else — no id, no
// position, since a number on screen is what the person and the model would each read
// differently. Up to MAX_VISIBLE_PLAN rows; a longer plan shows a window around the
// work and one summary line. Purely presentational — the render never mutates it (the
// plugin hands over a snapshot of its own plan, `Conversation.plan.snapshot()`).
interface PlanItem {
  id: string;
  text: string;
  status: 'pending' | 'in_progress' | 'done';
}
// An unassigned promise: a design source no plan item carries. The view needs the
// source alone; the full record (with its text and decision) belongs to the plan.
interface PlanPromise {
  source: string;
}
// How many plan rows are drawn before the rest fold into the summary line.
const MAX_VISIBLE_PLAN = 5;
// How many promise rows are drawn under the plan before the rest fold into a count.
const MAX_VISIBLE_PROMISES = 3;
// A styled span (matches StyledSpan: text + flowtty emphasis props). We widen with
// `link`/`[k: string]` so InlineSeg (parseInline) objects fit too.
interface Span {
  text: string;
  bold?: boolean;
  dim?: boolean;
  underline?: boolean;
  color?: string;
  background?: string;
  [k: string]: unknown;
}
// A laid-out row as flowtty's `layoutMarkdown` gives it. Besides the spans it says
// what a drag-selection needs (flowtty ≥ 1.0.0-alpha.15): `continues` — the row's text
// carries on in the row below (a soft wrap), so a copy rejoins them into the line that
// was written; `chrome` — how many leading spans are frame (a code block's `│ `, a
// quote's bar), painted but never copied; `frame` — the whole row is frame (a fence
// label).
interface Line {
  spans: Span[];
  continues?: WrapContinuation;
  chrome?: number;
  frame?: true;
}
// Where the conversation is on the terminal and how far it is scrolled: the cells a
// mouse key is reported in, so a click can be turned into the row under it. `pinned`
// says the pinned question is painted over the top row, which a click must not read as
// the row beneath it.
export interface Viewport {
  top: number;
  height: number;
  left: number;
  width: number;
  scrollTop: number;
  pinned: boolean;
  // The list is resting at the END of the conversation, following it as it grows.
  // Rows a fold adds are then all above the reader, and staying at the bottom IS
  // keeping their place — nothing must scroll.
  atEnd: boolean;
}

// What a folded stretch of the work counts, by kind — opencode's own five, which the
// summary line draws in this order (`activity-summary.ts`): a command (`run_command`
// and a console block), an edit (a write that is not a command), a thought, a read
// (`read_file`, `list_dir`), and a tool (everything else).
type GroupKind = 'command' | 'edit' | 'thought' | 'read' | 'tool';
const GROUP_KINDS: readonly GroupKind[] = ['command', 'edit', 'thought', 'read', 'tool'];
export type GroupCounts = Record<GroupKind, number>;

// A flattened chat row (one visual line / a label / a fold header / a gap).
interface ChatRow {
  role?: string;
  // The message the row came from (`messages`' index) — what the pin reads its text from.
  n?: number;
  // The foldable block this row belongs to (src/assistant/folds.ts), when a click on
  // it acts: the fold line of a folded block opens it, and any row of an OPEN block
  // closes it. A row without one is not clickable — a plain answer, the person's own
  // message, the chrome.
  fold?: string;
  // The row is a fold LINE — the one line a click on it is about: a folded block's
  // only row, the head of a trail or a command's block, the `… N earlier calls` /
  // `… N lines cut` rows. With hover on it is underlined under the pointer; the rows
  // of an open block's body close it too, and still never change.
  foldLine?: boolean;
  // The turn ended because the loop ran out of rounds. It stands where the answer
  // would be, in the warn colour: a wall of grey tool lines with nothing under it
  // said nothing about why.
  limit?: boolean;
  // The `✎ path · +N −M` line over a change. Not markdown: the path is drawn in the
  // chat's accent and the counts dim, which is what a title looks like.
  changeTitle?: boolean;
  // A row the model wrote on the way (a step, or a round not yet known to be the
  // answer): drawn where it happened, dim.
  quiet?: boolean;
  // The first row of the round being written: a live mark in the gutter, never the
  // answer's `ƒ`.
  liveMark?: boolean;
  // When the turn ended, said on its quiet line (`14:32`, or `27 Nov 14:32` on another day).
  endedLabel?: string;
  // `label` is overloaded in the source: `true` marks the role-label row, or a
  // string is the reason/fold-header text (`reasoning`, `reasoning + tools`).
  label?: boolean | string;
  // The first content row of a message: it carries the speaker's marker.
  first?: boolean;
  // The answer row of a question the person was asked and answered (role 'ask'): the
  // `→` in the gutter, under the question's `?`.
  askAnswer?: boolean;
  // The first row of the answer to a message steered in mid-turn: `→` in the same
  // two cells, under the `❯ ` of the message it answers. The turn's own answer keeps
  // its one `ƒ`.
  steerAnswer?: boolean;
  // The row's words are another agent's — a sibling child's message (`from` on the
  // message), a model `tell` or a pipeline leg (`origin`) — drawn on the data family's
  // mark and ground with its text as data: never the person's own look.
  authored?: boolean;
  // A view that is not a command draws no run mark.
  plainGutter?: boolean;
  // A console block's own state, read off its view record — resolved here, once,
  // rather than in the renderer, so the gutter marker never has to know a view's
  // shape: `live` while it runs (dim, pulsing), `ok` for exit 0 (green), `error` for
  // anything else it ended with (the error colour) — a stopped or timed-out run
  // included, which keeps its own wording in the tail text beside it. `interactive`
  // draws `‼ ` in place of `! `. Absent for a view that is not a console block.
  consoleMark?: { state: 'live' | 'ok' | 'error'; interactive?: boolean };
  // The quiet line under an answer: how long it took, which tools ran, what it cost.
  meta?: boolean;
  runs?: ToolRun[];
  duration?: number;
  tokens?: number;
  stopped?: boolean;
  stoppedBy?: string;
  // The quiet line says the answer was cut off by a lost brain (`INTERRUPTED`).
  interrupted?: boolean;
  reasonHeader?: boolean;
  open?: boolean;
  reason?: boolean;
  // The stretch of the work this row stands for, folded to one line where it began:
  // consecutive dim rows — a thought, a step's calls, a trail of calls, a console
  // block. `id` is the fold id the line is opened by, `counts` what is inside it by
  // kind, `durationMs` how long its commands took, `marks` the worst state it holds,
  // and `busy` whether anything inside still runs — its label is then the wording of
  // what runs, never a count.
  group?: { id: string; counts: GroupCounts; durationMs?: number; busy?: boolean; marks: string };
  // One record of a stretch's levelled expansion: a thought, a call or a console block
  // drawn as ONE line, its body a fold of its own below it (`fold`). `title` is what the
  // line says without its marker, `status` how a call or a command ended, `marks` the
  // `✗`/`✎`/`‼` a failed or interactive one keeps on the line.
  record?: { id: string; kind: 'thought' | 'tool' | 'console'; title: string; status?: string; marks?: string };
  toolRunsHdr?: boolean;
  toolRun?: boolean;
  spans?: Span[];
  gap?: boolean;
  // The row's indent, as chrome on its left: one cell per open nesting level — an open
  // group's records one cell right of its summary line, a record's body one cell right
  // of the record. It is painted like the gutters and never copied by a drag, never a
  // wrapped cell; the summary line itself carries none and stays at its column.
  indent?: number;
  // What a drag-selection needs of a content row — see `Line`.
  continues?: WrapContinuation;
  chrome?: number;
  frame?: true;
}
// The slash-command autocomplete state the assistant plugin computes.
// What the field's completion draws (`lineView` in src/config/commandline.ts): the
// untyped rest of the offer after the caret, what its label says, the other candidates.
interface Completion {
  ghost: string;
  label?: string;
  others: string[];
  // The candidates as a list over the field, while one is left to complete.
  list?: CompletionList | null;
}

// The least width a completion list keeps when the caret is far to the right. A taste
// constant, not a measure: past it a name and a few cells of detail still read.
export const COMPLETION_MIN_WIDTH = 12;

// Where the completion list sits over a line: at the caret's column, and as wide as the
// room left of it, so it never runs past the right edge. A caret too far right slides the
// list left, keeping COMPLETION_MIN_WIDTH.
export function completionListBox(available: number, anchor = 0): { left: number; width: number } {
  const width = Math.max(1, available);
  const left = Math.max(0, Math.min(anchor, width - Math.min(width, COMPLETION_MIN_WIDTH)));
  return { left, width: width - left };
}

// The completion list under or over a line (`openList` in src/config/commandline.ts):
// one row per candidate in view — the row's NAME as the row: a path row names its last
// segment (the segment being chosen), its value full and never drawn — the selected one
// inverted, its detail dim after the name; the count line when more exist than rows.
// `anchor` is the caret's column, so the list starts under what is being typed. Chrome:
// never copied by a drag.
//
// The rows alone: each caller places them over what is above the input row and paints
// their ground (`src/views/modals.ts`'s chat field pulls them up out of a zero-row box,
// `src/runtime/app.tsx`'s `:` line hangs them in the absolute pass that no content layer
// paints over). Rendered alone they are plain rows of the caller's column.
export function renderCompletionList(list: CompletionList, width: number, anchor = 0) {
  const box = completionListBox(width, anchor);
  const nameW = Math.min(Math.max(...list.rows.map((r) => cellWidth(r.name))), Math.max(8, Math.floor(box.width / 2)));
  const rows = list.rows.map((r, i) => {
    const name = cutStep(r.name, nameW);
    const pad = ' '.repeat(Math.max(0, nameW - cellWidth(name)));
    // The name is the row; a detail is what it does, so it steps back in the DIM role
    // the host gives secondary text, inside the selection's highlight as well. A name and
    // a detail are text from config and agent files: redacted as everything drawn is.
    const text = r.detail
      ? [h(TextSpan, { key: 'n' }, redactSecrets(` ${name}${pad}  `)), h(TextSpan, { key: 'd', dim: true }, redactSecrets(r.detail))]
      : redactSecrets(` ${name}`);
    return h(Text, { key: `r${i}`, wrap: 'truncate', ...(i === list.at ? { inverse: true } : {}) }, text);
  });
  return h(Box, { flexDirection: 'column', width: box.width, marginLeft: box.left, flexShrink: 0, selectable: false },
    rows,
    list.count ? h(Text, { key: 'n', dim: true, wrap: 'truncate' }, ` ${list.count}`) : null);
}

// The resolved theme (`host.config.theme`, src/playback/theme.ts): the base roles at
// `base`, and per surface (`chat`, `log`) every role plus the surface's own keys.
// Typed loosely so a missing key degrades to Flowtty defaults instead of throwing on
// `undefined`.
interface Theme {
  base?: Record<string, string | undefined>;
  chat?: Record<string, string | undefined>;
  log?: Record<string, string | undefined>;
  [k: string]: unknown;
}

// The full-screen layer every host modal is centred on. It paints nothing of its
// own; `backdrop: 'dim'` (flowtty ≥ 1.0.0-alpha.11) restyles the cells ALREADY
// painted under it — characters and colours stay, the screen behind the modal steps
// back. Dim is a flag on a cell, not an opacity, so a modal over a modal (a reminder
// over the chat) never darkens anything twice.
export const overlay = (width: number, height: number, zIndex = 10) => ({
  position: 'absolute' as const,
  top: 0,
  left: 0,
  width,
  height,
  flexDirection: 'column' as const,
  justifyContent: 'center' as const,
  alignItems: 'center' as const,
  backdrop: 'dim' as const,
  zIndex,
});

// The chat's own frames (the chat box, the session picker, a command panel): the side
// with the keys wears the accent, and a docked panel without them the idle border. A
// panel that is not the chat's own keeps the plain border.
export const chatFrameBorder = (m: Record<string, string | undefined>, focused: boolean, plain = false) =>
  plain ? m.border : focused ? m.accent : m.idleBorder;

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const spin = (ms: number) => SPINNER[Math.floor(ms / 120) % SPINNER.length];
// A band of light travels along the running tool's label — movement says "still
// working" where a static label reads as "stuck". The whole label changing colour
// four times a second would read as blinking; the band moves instead,
// and the label keeps one colour. The gradient is the chat's own inks, brightest at
// the band's leading edge: the window's ink, the palette's `pulse`, the accent. A key
// the palette does not name is left out of the gradient.
const TOOL_PULSE = (m: Record<string, string | undefined>) => [m.text, m.pulse, m.accent].filter((c): c is string => c !== undefined);
// ─── Markdown → styled lines ──────────────────────────────────────────────────
// flowtty's layoutMarkdown does the whole layout, GFM tables included; the host
// only softens the heading marker below.

// What a diff is drawn with in the chat: the palette's own inks and grounds, so the
// `✎` block, a fence the model wrote and the `/diff` panel read alike. A style names
// exactly what the palette names: what it leaves out is not drawn — an unnamed ink
// takes the layout's own, an unnamed band takes none at all (`default` is flowtty's
// "no background" sentinel). The panel draws no band either in that case, so a palette
// without a ground never leaves one drawer on flowtty's dark bands under the chat's ink.
export function chatMarkdownOptions(m: Record<string, string | undefined>): MarkdownOptions {
  const style = (ink?: string, band?: string) => ({
    ...(ink === undefined ? {} : { color: ink }),
    background: band ?? 'default',
  });
  // Prose roles: a role the palette does not name keeps flowtty's own colour.
  const prose: Record<string, string> = {};
  const role = (name: string, ink?: string) => { if (ink !== undefined) prose[name] = ink; };
  role('heading1', m.mdHeading);
  role('heading2', m.mdHeading);
  role('heading3', m.mdHeading);
  role('code', m.mdCode);
  role('link', m.mdLink);
  role('listMarker', m.mdList);
  role('quote', m.mdQuote);
  return {
    tokenColors: {
      added: style(m.add, m.addBg),
      removed: style(m.del, m.delBg),
      ...(m.accent === undefined ? {} : { hunk: m.accent }),
    },
    proseColors: prose,
  };
}

export function mdLines(text: string | null | undefined, wrap: number, palette?: Record<string, string | undefined>): Line[] {
  if (!text) return [{ spans: [] }];
  try {
    const out = layoutMarkdown(text, wrap, palette ? chatMarkdownOptions(palette) : undefined) as Line[];
    // Quiet the `###`-heading noise: layoutMarkdown renders them as dim-`###` + bold
    // colored text. Replace the hashes with a soft `▍` marker instead.
    return out.map((r) => {
      const sp = r.spans || [];
      const isHeading = sp.length >= 1 && /^#{1,6}\s*$/.test(sp[0].text || '') && sp.some((s) => s.bold);
      if (!isHeading) return r;
      const rest = sp.slice(1).filter((s) => (s.text ?? '') !== '');
      // The marker is decoration — out of a copy (`chrome`), where `##` would have been
      // copied. It is narrower than the hashes, so the row's `textWidth` now overshoots
      // its text by a cell or two; that is harmless, because the chat draws a row's
      // text in a box exactly as wide as the spans, and flowtty keeps the join inside
      // the box (a wrapped heading's copy is tested).
      return { ...r, spans: [{ text: '▍ ', dim: true, color: rest[0]?.color }, ...rest], chrome: 1 };
    });
  } catch {
    return [{ spans: [{ text }] }];
  }
}

// ─── A block the HOST built: the fence is ours, so its label row is noise ──────
// flowtty draws a dim language label over every fenced block. Over a block the host
// wrote itself that row says nothing: `diff` sits under a line that already says this
// is a change to a file, `console` under the `! command` line that says it better. The
// language stays ON the fence — it is what colours a diff green and red — and the row
// it produces is left out here, where the host's own markdown is laid out.
//
// `src` says, per row, which line of the fenced block it came from (−1 for a row that
// is not code at all): a long line is hard-wrapped into several rows, and both the
// line numbers of a diff and the click target of a folded console block have to know
// where one source line ends and the next begins.
function blockLines(md: string, width: number, palette?: Record<string, string | undefined>): { lines: Line[]; src: number[] } {
  let laid: { lines: Line[]; codeBlocks: { startLine: number; endLine: number }[] };
  try {
    laid = layoutMarkdownDetailed(md, Math.max(1, width), palette ? chatMarkdownOptions(palette) : undefined) as unknown as typeof laid;
  } catch {
    return { lines: [{ spans: [{ text: md }] }], src: [-1] };
  }
  const block = laid.codeBlocks[0];
  const lines: Line[] = [];
  const src: number[] = [];
  let at = 0;
  laid.lines.forEach((line, i) => {
    if (!block || i < block.startLine || i >= block.endLine) { lines.push(line); src.push(-1); return; }
    if (i === block.startLine) return; // the label row: ours, and not worth a row
    lines.push(line);
    src.push(at);
    // A row that says its text carries on below is the same source line as the next.
    if (!line.continues) at++;
  });
  return { lines, src };
}

// One change, as the chat draws it: a title of its own — plain text, the path in the
// accent colour — over the hunks in a ```diff fence carrying the FILE's line numbers.
// The numbers are chrome: dim, right-aligned in a narrow gutter before the `│ `, and
// out of a selection, so a drag copies the code alone.
function changeLines(v: ChangeView, inner: number, palette?: Record<string, string | undefined>): Line[] {
  const title: Line = {
    spans: [{ text: '✎ ' }, { text: cutLeft(v.title, Math.max(8, inner - changeCounts(v).length - 3)), accent: true }, { text: ` ${changeCounts(v)}`, dim: true }],
  };
  const md = changeMarkdown(v);
  if (!md) return [title];
  // The numbers of the rows the markdown draws — `src` indexes exactly those, and the
  // gutter is sized from them: a width read from the whole record would move the rows'
  // padding whenever a record keeps more than the draw takes.
  const rows = diffRows(drawnDiff(v));
  const width = Math.max(1, ...rows.map((r) => r.no.length));
  const { lines, src } = blockLines(md, inner - width - 1, palette);
  const numbered = lines.map((line, i) => {
    const at = src[i] ?? -1;
    // Only the row a source line STARTS on takes its number; a wrapped continuation
    // keeps the gutter's width and nothing in it.
    const first = at >= 0 && (i === 0 || (src[i - 1] ?? -1) !== at);
    const no = first ? (rows[at]?.no ?? '') : '';
    if (at < 0) return line;
    return { ...line, spans: [{ text: `${no.padStart(width)} `, dim: true }, ...line.spans], chrome: (line.chrome ?? 0) + 1 };
  });
  return [title, ...numbered];
}

// ─── The trail of tool calls ──────────────────────────────────────────────────
// One line per call earns nothing once there are more than a handful: a turn that ran
// to the round limit printed dozens of them and the screen was a sheet of grey. So
// consecutive calls of the same tool that ENDED the same way are one line with a count
// — a different argument is not a different line, the arguments are in the log. A call
// that failed keeps a line of its own with its reason: that is how a person knows why
// an answer is thin, and it is the one thing the grey was hiding.
// A call that returned images keeps a line of its own too: its marks are what the
// person looks for, and a count would hide them.
export function condenseRuns(runs: readonly ToolRun[]): { run: ToolRun; n: number }[] {
  const out: { run: ToolRun; n: number }[] = [];
  for (const run of runs) {
    const last = out[out.length - 1];
    if (last && last.run.name === run.name && last.run.outcome === run.outcome && !run.images?.length && !last.run.images?.length) last.n++;
    else out.push({ run, n: 1 });
  }
  return out;
}

// The rows under a call's line, one per image it returned: dim, indented under the
// `▸`, and one terminal row like every other.
function imageMarkRows(run: ToolRun, wrap: number): Span[] {
  return (run.images ?? []).map((m) => ({ text: cutStep(`  ${markText(m)}`, Math.max(20, (wrap || 80) - 1)), dim: true }));
}
// How many lines of an open trail stand before the rest fold into `… N earlier calls`.
export const TRAIL_ROWS = 12;

// ─── The person's own text, as typed ───────────────────────────────────────────
// What the person wrote is not markdown written for rendering: in markdown a single
// line break is a soft one, so two typed lines were drawn as one, an indented command
// lost its indent and `- a` became a bullet. It is laid out as the field laid it out
// while they typed (`inputRows`): every line break kept, blank lines and leading
// spaces too, a line wider than the chat broken at words. What a break drops is only
// ever spaces, so the row before it carries them in `continues.dropped` — `''` for
// a cut through a word — and a drag rejoins the line exactly, as typed, while a
// line break the person typed is left a line break in the copy.
//
// `images` — the numbers of the images the message carried: their `[Image #N]` tokens
// are spans of their own marked `token`, which the view draws in the accent colour.
// They are the person's text all the same, and copy as written.
export function typedLines(text: string | null | undefined, wrap: number, images: readonly number[] = []): Line[] {
  const value = String(text ?? '');
  const rows = inputRows(value, Math.max(1, wrap));
  const tokens = images.length ? imageTokenRanges(value, (n) => images.includes(n)) : [];
  return rows.map((row, i) => {
    const line: Line = { spans: row.text ? splitTokens(row.text, row.start, tokens).map((p) => (p.token ? { text: p.text, token: true } : { text: p.text })) : [] };
    const next = rows[i + 1];
    if (next?.continuation) line.continues = { dropped: value.slice(row.start + row.text.length, next.start), textWidth: cellWidth(row.text) };
    return line;
  });
}

// ─── Multiline input field with caret ─────────────────────────────────────────
// The field's visual rows, exactly one of them carrying the caret as
// `{ before, caret, after }`. The geometry is flowtty's (`inputRows` +
// `caretPosition`, ≥ 1.0.0-alpha.8) — the same functions its editor reducer moves
// the caret with, so what up/down do and what is drawn cannot drift apart. `cur` is a
// UTF-16 index into `input` resting on a grapheme-cluster boundary; the column is
// counted in display width, the grid's unit, so the caret cell holds a whole emoji
// and a wide one takes two columns.
export const CHAT_FIELD_MIN = 20;
// The box's width in an area `width` columns wide — `fullscreen` says the box IS the
// area (the chat fills the one it is given, panel or terminal), else it is the centred
// window a host modal opens (`renderCommandPanel`'s plain look).
export function chatBoxWidth(width: number, fullscreen = false): number {
  return fullscreen ? width : Math.min(width - 4, Math.max(90, Math.floor(width * 0.88)));
}
// The field's width for a chat `width` columns wide — shared with the key
// handler, which needs it for up/down across wrapped rows. The chat fills the area it
// is given, so the column is its whole width.
export function chatFieldWidth(width: number): number {
  return Math.max(CHAT_FIELD_MIN, width - 4 - GUTTER);
}
// The width everything inside the chat is laid out in — the conversation's rows and
// the blocks that take the field's place (the question, `/context`). Shared with the
// key handler, which needs it for the question's own field.
export function chatWrapWidth(width: number): number {
  return Math.max(20, width - 6);
}
// The rows' wrap budget when the panel stands beside the conversation in `/diff`'s
// split: the chat's half less the list's scrollbar and the deepest indent an open
// group gives a member row — one cell per open level, the group's own and a record
// body's, stacked (`groupedRows`, `recordRows`). A budget of the full half, with the
// indent laid afterwards, draws the indented row 1–2 cells wide of the half and clips
// its tail. The full chat keeps the wider `chatWrapWidth` above, which has room for
// the indent.
export function chatSplitWrap(chatWidth: number): number {
  const slack = 2 + 2; // the list's scrollbar, and the deepest open-group indent
  return Math.max(20, chatWidth - slack);
}
// `start` — where the row begins in `input`, so a piece of it can be matched against
// ranges of the whole value (the image tokens).
export function inputVisualRows(input: string, cur: number, fieldW: number): { before: string; caret: string; after: string; start: number }[] {
  const w = Math.max(1, fieldW);
  const rows = inputRows(input || '', w, cur);
  const at = caretPosition(input || '', cur, w);
  return rows.map((r, i) => {
    if (i !== at.row) return { before: r.text, caret: '', after: '', start: r.start };
    // The column is a display column, so it is turned back into an index the way the
    // editor does (`rowIndexAt`), and the caret cell is the whole cluster there.
    const off = rowIndexAt(r, at.col) - r.start;
    const end = nextGrapheme(r.text, off);
    return { before: r.text.slice(0, off), caret: r.text.slice(off, end) || ' ', after: r.text.slice(end), start: r.start };
  });
}


// ─── Chat rows ─────────────────────────────────────────────────────────────────
// Flatten messages into one list of visual rows: a role label, markdown content
// lines, a reasoning/tool fold, a persistent tool-run trace, and gaps. The chat then
// scrolls line-by-line without pushing the input off-screen on a long answer.
function toolRunText(run: ToolRun, wrap: number, n = 1): Span {
  const a = run.args && typeof run.args === 'object'
    ? Object.keys(run.args as Record<string, unknown>)
        .filter((k) => (run.args as Record<string, unknown>)[k] != null && (run.args as Record<string, unknown>)[k] !== '')
        .map((k) => {
          const v = (run.args as Record<string, unknown>)[k];
          // Array/list values (e.g. `todo`'s `todos`) must not String() to
          // "[object Object]" — render a readable count instead.
          if (Array.isArray(v)) {
            const n = v.length;
            return n === 1 ? '[1 item]' : `[${n} items]`;
          }
          if (typeof v === 'object') {
            try { return headClusters(JSON.stringify(v), 40); } catch { return '{…}'; }
          }
          return String(v);
        })
        .join(', ')
    : '';
  // A run that stands for several of its kind names the tool and the count and
  // nothing else: the arguments differed, and it is the shape of the turn that the
  // line is there to show.
  const info = n > 1 ? `${run.name} ×${n}` : [run.name, a ? `(${a})` : ''].filter(Boolean).join(' ');
  let text = `▸ ${info} → ${run.outcome}`;
  // A group shares its outcome, so one reason stands for all of it: a call that
  // failed is how a person knows why an answer is thin, count or no count.
  if ((run.outcome === 'error' || run.outcome === 'declined') && run.detail) {
    text += ` — ${headClusters(String(run.detail), 60)}`;
  }
  // One terminal row, cut by the cells it takes — a wide character counts two.
  return { text: cutStep(text, Math.max(20, (wrap || 80) - 1)), dim: true };
}

// Every content row is indented by a two-cell gutter: the speaker's marker sits in
// it on a message's first row (`❯ ` for the person, `◆ ` for a background result),
// so text lines up whoever is speaking and no role label is needed.
const GUTTER = 2;
// The assistant's mark: on its answers, and signing the chat's frame.
export const ASSISTANT_MARK = 'ƒ';
// The caps the chat's hints name. They come from the one glyph dictionary
// (`keyGlyph`), so a key reads the same here, in the footer and on the keycaps panel
// — spelling them out by hand here instead would mix `⏎`, `Enter` and `Space` for
// keys drawn elsewhere as ⏎ ␣.
// These keys are the chat's own and are not remappable; an action that IS bound
// through `config.keys` must be drawn with `host.keyCap(action)` instead.
// A token count for a line of text: 1220 → 1.2k, 2000000 → 2.0M.
const tokenCount = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

const CAP = {
  enter: keyGlyph('return'),
  esc: keyGlyph('escape'),
  tab: keyGlyph('tab'),
  space: keyGlyph(' '),
  upDown: `${keyGlyph('up')}${keyGlyph('down')}`,
  leftRight: `${keyGlyph('left')}${keyGlyph('right')}`,
  page: `${keyGlyph('pageup')}/${keyGlyph('pagedown')}`,
  // `details` is NOT here: it is a bound action (`config.keys.details`), so its cap is
  // drawn from the binding and handed in as a prop — the rule for every key a person
  // can remap.
  auto: keyGlyph({ name: 'tab', shift: true }),
  backspace: keyGlyph('backspace'),
  image: keyGlyph({ name: 'v', ctrl: true }),
  // The session picker's own keys: fixed while it is up, like ⏎ and Esc.
  pickNew: keyGlyph({ name: 'n', ctrl: true }),
  pickRename: keyGlyph({ name: 'r', ctrl: true }),
  pickMove: keyGlyph({ name: 'p', ctrl: true }),
  pickArchive: keyGlyph({ name: 'a', ctrl: true }),
  pickDelete: keyGlyph({ name: 'x', ctrl: true }),
} as const;
// The pager's own keys, shared by its hint row and its `?` key table.
const PAGER_HINTS: readonly Hint[] = [
  { cap: CAP.page, label: 'scroll' },
  { cap: CAP.esc, label: 'close' },
  { cap: 'the wheel', label: 'scrolls' },
];
// The chat's hint row while `/diff`'s panel takes the keys and the field is empty: the
// panel's own keys, the fold and the way out.
const diffComposerHints = (continueOffer: boolean): Hint[] => [
  { cap: CAP.upDown, label: 'file' },
  { cap: 'click', label: continueOffer ? 'fold' : `or ${CAP.enter} fold` },
  { cap: CAP.esc, label: 'close' },
];
// The keys the hints name for a new line, Shift+Enter first. The TTY backend asks
// the terminal for the kitty keyboard protocol, and a terminal that has it (kitty,
// Ghostty, WezTerm, foot, Alacritty, iTerm2 3.5+) tells Shift+Enter from Enter. One
// that does not (Terminal.app) sends a bare CR for it, which submits, so the hint
// names Alt+Enter beside it (⌥⏎ on a Mac, Alt+⏎ elsewhere), an ESC + CR every
// terminal with an Alt key sends. Backslash-then-Enter, which works everywhere, is
// left to docs/usage.md (new lines): a hint row has no room for a third key.
const SHIFT_ENTER = keyGlyph({ name: 'return', shift: true });
const ALT_ENTER = keyGlyph({ name: 'return', meta: true });
export const NEWLINE_KEY = `${SHIFT_ENTER}/${ALT_ENTER}`;

// `todo ×2, memory` — the tools of a turn, in the order first used, with what each of
// them cost in calls. The line is ONE terminal row like every other, so a turn of
// fifty tools ends in `…` rather than wrapping: what is worth reading there is which
// tools carried the turn, and those are the ones named first.
export function toolSummary(runs: ToolRun[], width = 0): string {
  const count = new Map<string, number>();
  for (const r of runs) count.set(r.name, (count.get(r.name) ?? 0) + 1);
  const parts = [...count].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name));
  const all = parts.join(', ');
  if (!width || cellWidth(all) <= width) return all;
  const kept: string[] = [];
  let used = 0;
  for (const part of parts) {
    const cost = cellWidth(part) + (kept.length ? 2 : 0);
    if (used + cost > width - 3) break;
    kept.push(part);
    used += cost;
  }
  return `${kept.join(', ')}${kept.length ? ', ' : ''}…`;
}

// The rows of ONE message. Laying markdown out is the expensive part of drawing the
// chat, and the whole conversation is handed to the scroll box on every frame — so
// the rows are remembered per message object. The chat replaces a message when it
// changes and never mutates one (see `Conversation.setRows`), which makes the
// object itself the right key: only the message that is streaming is laid out again.
const rowCache = new WeakMap<ChatMsg, Map<string, ChatRow[]>>();

// The layouts a message keeps at once. Only the current state — this second's clock,
// the open blocks, the width — is ever asked for again, so a layout older than these
// few goes when a new one arrives.
const ROW_CACHE_KEYS = 4;

// What the rows of a message depend on besides the message itself. `at` is its place
// among the messages that are DRAWN — the id of every block it owns (folds.ts).
export interface RowOpts {
  wrap: number;
  folds: FoldState;
  viewLines: number;
  notes: NotesMode;
  // The cap of whatever opens a block now, drawn from the binding and never spelled
  // here (`^o`, or what `config.keys.details` says instead).
  detailsKey: string;
  // The cap of the aside block's fork action, drawn on its quiet line the same way —
  // '' (or absent) draws no hint: a key nobody has is never promised on screen.
  forkKey?: string;
  // The aside whose exchange names that fork action — the one the key branches at
  // (src/assistant/btw.ts, `forkableBtwId`). Only its answer row's quiet line draws the
  // hint: a drawn key is an instruction, and the key acts on ONE exchange.
  forkBtwId?: string;
  // Every renderer the chat can draw a view with — the host's own `console` and each
  // plugin's, qualified by its name (src/loader/registry.ts's collectViewRenderers).
  renderers: ViewRenderers;
  // The clock a live view's seconds are read against, once per frame.
  now: number;
  palette: Record<string, string | undefined>;
  onViewFail?: (kind: string, why: string) => void;
}

// The step that answers a message steered in mid-turn, as the row builder finds it:
// the run's place among the message's segments, and its place among the run's steps.
interface SteerAnswer { seg: number; step: number }

// The step that answers each steered-in message of the list: the LAST text written
// after the steered-in row and before either the turn's answer or the person's next
// message. One mark per steer. When that text IS the turn's answer, `ƒ` alone marks it —
// the stretch has no step of its own to mark. A message of the work (a view, a note) does
// not end the stretch; the person's next message does, and so does the turn's answer.
function steerAnswers(drawn: readonly ChatMsg[]): Map<number, SteerAnswer> {
  const out = new Map<number, SteerAnswer>();
  // The last step found in the stretch open now, and where it is; `open` says whether a
  // steered-in row began one.
  let found: { at: number; seg: number; step: number } | null = null;
  let open = false;
  // The stretch is over: the step found by now is the steer's answer.
  const settle = () => {
    if (found) out.set(found.at, { seg: found.seg, step: found.step });
    found = null;
    open = false;
  };
  for (const [at, m] of drawn.entries()) {
    if (m.role === 'user') {
      settle();
      open = m.midTurn === true;
      continue;
    }
    if (!open || m.role !== 'assistant') continue;
    turnSegments(readParts(m.parts)).forEach((seg, segIndex) => {
      if (seg.kind !== 'run') return;
      seg.steps.forEach((_step, step) => { found = { at, seg: segIndex, step }; });
    });
    // The turn's answer is the last text there is: nothing written after it can be the
    // steer's answer.
    if (answerText(String(m.content ?? ''))) settle();
  }
  settle();
  return out;
}

// `last` is the list's last message (its trailing gap). `steer` is the step that answers
// a message steered in mid-turn, when this message holds it (`steerAnswers`).
function messageRows(m: ChatMsg, at: number, last: boolean, o: RowOpts, steer?: SteerAnswer): ChatRow[] {
  const views = (Array.isArray(m.views) ? m.views : []) as ViewRecord[];
  // A live view's seconds are part of its rows: without them in the key a cached
  // `12 s` stands still through a silent `sleep 30`. A finished view's time is in
  // its data, so it adds nothing.
  const clock = views.filter((v) => v.phase === 'live').map((v) => Math.floor((o.now - v.startedAt) / 1000)).join(',');
  // Everything the rows depend on is in the key — which of this message's blocks are
  // open as much as the width, and how the narration is drawn — or a message would
  // keep the rows it was first laid out with, and a click would move nothing.
  // A thought and a stretch of calls are numbered within their message, and a message
  // may hold several — bits for each, up to the number it could hold (one per part, and
  // the live round).
  const blocks = Array.from({ length: (Array.isArray(m.parts) ? m.parts.length : 0) + 1 }, (_b, n) => n);
  const open = [
    isOpen(o.folds, foldId(at, 'thinking')) ? 1 : 0,
    isOpen(o.folds, foldId(at, 'summary')) ? 1 : 0,
    ...blocks.map((n) => (isOpen(o.folds, foldId(at, 'reasoning', n)) ? 1 : 0)),
    ...blocks.map((n) => (isOpen(o.folds, foldId(at, 'tools', n)) ? 1 : 0)),
    ...blocks.map((n) => (isClicked(o.folds, foldId(at, 'calls', n)) ? 1 : 0)),
    ...views.map((_v, vi) => (isOpen(o.folds, foldId(at, 'view', vi)) ? 1 : 0)),
    isOpen(o.folds, foldId(at, 'job')) ? 1 : 0,
  ].join('');
  // The global fold flag on its own: a view open because it was CLICKED and a view
  // open because EVERYTHING is (`^o`) both read `isOpen` as open, but the two draw
  // different amounts of text (a click's capped tail vs. `^o`'s "all of it kept") —
  // without this bit in the key, whichever was cached first would stick.
  // The whole palette, not just `ok`/`warn`: `frameView` resolves whatever token a
  // renderer names (`accent`, `shell`, `text`, a plugin's own…), so a scheme change
  // that moved any of them — not only the two console-tail colours — must still miss
  // the cache.
  // `viewRevision()`: a renderer's late answer (views.ts) — a done view's rows are
  // otherwise laid out once, and its placeholder would stay. Only a message that has
  // views reads it: every other message would gain a cache entry per late answer.
  // A steer's answer: only the message that holds it gains a new entry, when the
  // person's next message settles the stretch it is in. A stretch's summary is not in
  // the key: it is drawn over these rows, and it changes none of them.
  // The day: the quiet line's end time gains its day once midnight has passed, and the
  // same message drawn on the next day must not keep the label it was cached with.
  const key = `${new Date(o.now).toDateString()}:${o.wrap}:${open}:${o.folds.open ? 1 : 0}:${views.length ? viewRevision() : ''}:${last ? 1 : 0}:${o.viewLines}:${o.notes}:${o.detailsKey}:${o.forkKey ?? ''}:${o.forkBtwId && o.forkBtwId === String(m.btwId ?? '') ? 1 : 0}:${at}:${clock}:${steer ? `${steer.seg}.${steer.step}` : ''}:${Object.values(o.palette).join(',')}`;
  let byKey = rowCache.get(m);
  if (!byKey) rowCache.set(m, (byKey = new Map()));
  let rows = byKey.get(key);
  if (!rows) {
    byKey.set(key, (rows = buildMessageRows(m, at, last, o, steer)));
    while (byKey.size > ROW_CACHE_KEYS) {
      const oldest = byKey.keys().next().value;
      if (oldest === undefined) break;
      byKey.delete(oldest);
    }
  }
  return rows;
}

// The rows each DRAWN message contributes: a stretch's summary stands where its first
// member begins, and every message that stretch took in contributes none. One walk, so
// the rows drawn and the rows a click or an anchor counts agree.
// `chatRows`, `rowAnchor` and `anchorRow` below all read this instead of each walking
// the messages on its own, which is what keeps grouping decided in exactly one place.
function rowsPerDrawn(messages: ChatMsg[], o: RowOpts): ChatRow[][] {
  const drawn = messages.filter((m) => m.role !== 'system');
  // Which exchange the fork action branches at (../assistant/btw.ts): the quiet line of
  // ONE answer row — the newest finished aside — names the key, never any other's, since
  // a drawn key is an instruction and the key branches at one exchange. Set only where
  // the key is named at all (`forkKey`); a list drawn without it (a watched child's
  // rows) offers no fork. Read here so the rows drawn and the rows a click or an anchor
  // counts lay out alike.
  if (o.forkKey) o = { ...o, forkBtwId: forkableBtwId(drawn) ?? '' };
  const steerAt = steerAnswers(drawn);
  // One message's rows, laid out with the fold state asked for: the rows a record's body
  // opens to are the rows the block itself has when it is open.
  const layout = (at: number, folds: FoldState): ChatRow[] =>
    messageRows(drawn[at]!, at, at === drawn.length - 1, { ...o, folds }, steerAt.get(at));
  // The rounds a stretch of commands took in (`viewGroups`) say nothing but the plan of
  // the next command — a `Next:` line the command itself carries out — so they draw no
  // rows at all. The stretch's head (`ƒ Ran N commands · ✓ 34s`) is not drawn either:
  // the activity group counts the same blocks (`+ N commands`) and opens into their
  // records, and a second fold over one stretch would put a second `ƒ` down the gutter.
  // The grouping stays in `viewGroups` for the rounds it takes in (`hidden`) and the
  // module's unit tests; no drawn row carries a group id any more, so the plugin's
  // `…:group` click branch is unreachable today. The chat's own way into a stretch is
  // the group's summary line.
  const takenIn = new Set<number>();
  for (const g of viewGroups(drawn as GroupMsg[], o.notes)) for (const at of g.hidden) takenIn.add(at);
  const per = drawn.map((_m, at) => (takenIn.has(at) ? [] : layout(at, o.folds)));
  // A stretch of the work folds to one line where it begins, and opens into one line per
  // record. `open` notes draw everything in full and fold nothing; the fold key (`^o`)
  // is levelled too — it opens the stretches first, their records a line each — so the
  // grouping stands whatever the global flag says.
  return o.notes === 'step' ? groupedRows(per, drawn, o, layout) : per;
}

// The whole conversation as rows. The system prompt is not drawn and is not counted
// either: it is unshifted onto the list again with every question, and an id that
// moved with it would carry a click's exception to another message.
export function chatRows(messages: ChatMsg[], o: RowOpts): ChatRow[] {
  const per = rowsPerDrawn(messages, o);
  // Every row is stamped with the message it came from, by `messages`' own index (the
  // system prompt counted). The row objects are cached per message and a message's index
  // moves as the system prompt is unshifted on again, so the stamp goes on the rows of
  // THIS list, per call.
  const drawnAt: number[] = [];
  messages.forEach((m, n) => { if (m.role !== 'system') drawnAt.push(n); });
  const flat: ChatRow[] = [];
  per.forEach((rows, at) => { for (const row of rows) flat.push({ ...row, n: drawnAt[at] }); });
  return flat;
}

// The fold key's next state — ONE level down from where the screen is, never the whole
// way: with anything folded it opens the stretches and holds every record's body for
// the next level (the level, not the block), the press after that opens the bodies, and
// with nothing folded it closes everything. Every level is a fresh set — the exceptions
// and the latches go — so the state a person is left in is one they can describe. A
// trail's cap follows none of this (`isClicked`): it is never what a level is about.
export function nextFoldLevel(folds: FoldState, rows: readonly ChatRow[]): FoldState {
  const lines = rows.filter((r) => r.foldLine === true && !!r.fold);
  const cap = (r: ChatRow) => String(r.fold ?? '').split(':')[1] === 'calls';
  const shut = (r: ChatRow) => !isOpen(folds, r.fold!);
  // Every record body the level holds back, by id: the records the draw numbered
  // (`recordIdsOf` — what the draw latches each at) and those still inside a closed
  // stretch (`stretchRecordIds` — the counts' own list, which drifts with the counts
  // where counts and `rowRecords` disagree).
  const recordIds = (r: ChatRow): string[] => (r.record ? [r.fold!] : r.group ? stretchRecordIds(r) : []);
  // A block — a stretch, a trail, a view — still folded while the global state is open:
  // opening that is the level, and the records wait beneath it.
  if (!folds.open || lines.some((r) => !cap(r) && !r.record && shut(r))) {
    return { open: true, except: new Set(lines.filter((r) => !cap(r)).flatMap(recordIds)), settled: new Set() };
  }
  // Every block open but the records' bodies: those are the next level.
  if (lines.some((r) => !cap(r) && shut(r))) return { open: true, except: new Set(), settled: new Set() };
  return { open: false, except: new Set(), settled: new Set() };
}

// The clock a turn ended at, local 24-hour: `14:32` on the day of `now`, `27 Nov 14:32`
// on any other. `now` is passed in, so what "today" means is the caller's.
function endedClock(ms: number, now: number): string {
  const d = new Date(ms);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === new Date(now).toDateString() ? hm : `${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`;
}

// ─── A stretch of the work, folded to one line ───────────────────────────────
// Consecutive dim rows — a thought, a step's calls, a trail of calls, a console block's
// rows, the gaps between them — are ONE collapsible line: what it counted by kind, how
// long its commands took, and the worst state it holds. This is how opencode
// reads a stretch (`activity-summary.ts`), and it is what the chat does in `step` notes:
// `open` draws everything in full and folds nothing. A step's text is never a member: it
// is drawn in full and ends the stretch before it.
//
// The summary is a fold of its own standing where its stretch begins, so the existing
// click path and the fold key open it — and what it opens to is the levelled list of
// records (`recordRows`), one line each, a click below each to its body.
const GROUP_FOLD = 'group:';

// A call's kind: what a summary line says happened. `run_command` is a command, the two
// readers are reads, a write that is not a command is an edit, and the rest is a tool.
function toolKind(run: { name: string; write?: boolean }): GroupKind {
  if (run.name === 'run_command') return 'command';
  if (run.name === 'read_file' || run.name === 'list_dir') return 'read';
  if (run.write === true) return 'edit';
  return 'tool';
}

// Whether a row belongs to the work a group covers — the dim rows, and the folds that
// stand for them. Anything else ends the stretch before it: a step's text, the person's
// own `❯ `, the answer's `ƒ`, a steer's `→ `, a background result's `◆ `, a `✎` change
// title with the hunks under it — a `hostAsk` row, which is drawn dim and is still
// the person's side — and a `/btw` aside, whose exchange is never folded and ends the
// stretch around it. A gap is not a row of its own here: it joins the stretch it sits in.
export function groupableRow(r: ChatRow): boolean {
  if (r.gap) return true;
  // The person's side, the aside exchange, and the host speaking: never inside a fold.
  if (r.role === 'user' || r.role === 'shell' || r.role === 'bg' || r.role === 'ask' || r.role === 'note') return false;
  if (r.role === 'btw' || r.role === 'btw-answer') return false;
  // A console block is the work: one line folded, several opened. A view that is not a
  // command is the host's own block and stands on its own (`plainGutter`).
  if (r.role === 'view') return !r.plainGutter;
  if (r.reasonHeader || r.reason) return true;  // a thought, and its body
  if (r.toolRun) return true;                   // a call line inside an open trail
  return r.meta === true && (r.runs ?? []).length > 0; // a trail's own head
}

// The stretches a group covers: each a maximal run of groupable rows. A gap carries the
// stretch it sits in and never opens one, and a trailing gap stays out of it — the
// blank line before what follows a group is not the group's to take away.
export function splitGroups(rows: readonly ChatRow[]): { start: number; members: ChatRow[] }[] {
  const found: { start: number; end: number }[] = [];
  let cur: { start: number; end: number } | null = null;
  rows.forEach((r, i) => {
    if (!groupableRow(r)) { cur = null; return; }
    if (r.gap) return;
    // A thought starts a stretch of its own: the work folds between thoughts.
    if (r.reasonHeader) cur = null;
    if (!cur) found.push((cur = { start: i, end: i }));
    else cur.end = i;
  });
  return found.map(({ start, end }) => ({ start, members: rows.slice(start, end + 1) }));
}

// What a stretch holds, by kind: a thought once per thought (its header — its body rows
// are that thought), a console block once per block, and a call by its tool. The runs
// come off the row that stands for them: a step's call lines carry their calls, and an
// open trail's head its whole stretch, so a call is never counted twice.
function groupCounts(members: readonly ChatRow[]): GroupCounts {
  const counts: GroupCounts = { command: 0, edit: 0, thought: 0, read: 0, tool: 0 };
  for (const r of members) {
    if (r.reasonHeader) counts.thought++;
    if (r.consoleMark || (r.role === 'view' && r.first === true)) counts.command++;
    for (const run of r.runs ?? []) counts[toolKind(run)]++;
  }
  return counts;
}

// The summary line's own text: `+ 2 thoughts, 3 tools`, then how long the stretch's
// commands took. The state marks are spans of their own — a mark carries the colour of
// what it reports — so this draws none. `busy` is the wording of what still runs: it
// stands in place of the counts, since a count of work not yet finished would lie.
function groupLabel(counts: GroupCounts, durationMs = 0, busy = ''): string {
  if (busy) return busy;
  const parts = GROUP_KINDS.filter((k) => counts[k] > 0).map((k) => `${counts[k]} ${k}${counts[k] === 1 ? '' : 's'}`);
  const took = Number(durationMs) > 0 ? formatDuration(Number(durationMs)) : '';
  return [`+ ${parts.join(', ')}`, took].filter(Boolean).join(' · ');
}

// What the stretch still waits on, in opencode's shape (`busyLabel`): the fact that
// something runs, never its details, so the line does not flicker as they arrive.
function groupRunning(members: readonly ChatRow[]): string {
  return members.some((r) => r.consoleMark?.state === 'live') ? 'Running command…' : '';
}

// How long a stretch's own commands took: what its console blocks report, by the
// message that holds them — a block's rows are several, and its message is one.
function groupDuration(rows: readonly { at: number }[], drawn: readonly ChatMsg[], now: number): number {
  const seen = new Set<number>();
  let ms = 0;
  for (const { at } of rows) {
    if (seen.has(at)) continue;
    seen.add(at);
    const views = (Array.isArray(drawn[at]?.views) ? drawn[at]!.views : []) as ViewRecord[];
    for (const v of views) {
      if (!isConsoleKind(v.kind)) continue;
      if (v.phase === 'live') ms += Math.max(0, now - v.startedAt);
      else ms += Math.max(0, Number((v.data as { ms?: unknown } | undefined)?.ms ?? 0) || 0);
    }
  }
  return ms;
}

// The marks a stretch carries so what happened inside it is seen without opening it:
// `✗` a failure — in the trail's own tone, warn for one a later call of the same tool
// recovered — `✎` a write that reported no diff, and `‼` a command that asked the
// person something. `after` is the row the stretch ends at: a write whose diff is drawn
// right there needs no mark saying it showed none.
function groupMarks(members: readonly ChatRow[], after: ChatRow | undefined): { marks: string; tone: TrailTone } {
  const runs = members.flatMap((r) => r.runs ?? []);
  const failedBlock = members.some((r) => r.consoleMark?.state === 'error');
  const tone: TrailTone = failedBlock ? 'error' : trailTone(runs);
  const interactive = members.some((r) => r.consoleMark?.interactive === true);
  // `applied` is a write that landed — the same rule the trail's own header marks by.
  const wrote = runs.some((r) => r.outcome === 'applied') && after?.changeTitle !== true;
  return { marks: [tone !== 'ok' ? '✗' : '', wrote ? '✎' : '', interactive ? '‼' : ''].filter(Boolean).join(' '), tone };
}

// ─── A record: one line per thought, call and console block ───────────────────
// Opening a stretch opens it ONE level: each thought, each call and each console block
// is a line of its own, and a click on that line opens its body where it stands — the
// thought's text, the call's arguments and result, the console's output. opencode reads
// a stretch this way, and the chat's own `fold`/`foldLine` nesting draws it: a record is
// a fold INSIDE the group's fold, so it is the same click path and the same key, not a
// second disclosure model.
type RecordKind = 'thought' | 'tool' | 'console';
// One record a member row stands for: a trail head of three calls is three records, and
// so is a condensed call of `×3` — a call is read one at a time.
interface RowRecord { kind: RecordKind; run?: ToolRun }

// What a member row is a record of, one entry per record, or none for a row that is not
// one: narration, a gap, a call's image mark. A trail's head carries its calls whether
// its own body is drawn or not, so it is their records either way; the body's rows are
// consumed as those records' bodies, and the cap of earlier calls is lifted — every call
// is a line a person can read now.
function rowRecords(row: ChatRow): RowRecord[] {
  if (row.reasonHeader) return [{ kind: 'thought' }];
  if (row.meta && (row.runs ?? []).length) return row.runs!.map((run) => ({ kind: 'tool' as const, run }));
  // A call that is a row of its own — a run's steps drawn in full.
  if (row.toolRun === true && (row.runs ?? []).length) return row.runs!.map((run) => ({ kind: 'tool' as const, run }));
  // A console block's head is its folded line; every row of it is the same fold id.
  if (row.role === 'view' && row.first === true && !row.plainGutter) return [{ kind: 'console' }];
  return [];
}

// Whether a row belongs to the record its head began: a thought's own text, a console
// block's output, the rows a trail's head draws its calls with — its cap of earlier
// calls too — and a call's image marks. Those open with the record, never beside it. A
// row that carries runs of its own is a call — a record in its own right — not a body.
function recordCovers(kind: RecordKind, head: ChatRow, row: ChatRow): boolean {
  if (kind === 'thought') return row.reason === true && !!head.fold && row.fold === head.fold;
  if (kind === 'console') return row.role === 'view' && !!head.fold && row.fold === head.fold;
  if (row.toolRun !== true || (row.runs ?? []).length) return false;
  const [at, part] = String(head.fold ?? '').split(':');
  const [rowAt, rowPart] = String(row.fold ?? '').split(':');
  return !!at && rowAt === at && (rowPart === part || rowPart === 'calls');
}

// The ONE line a record is. `head` is the member row it was read off — a thought's
// header (its own label, `thought: <title>`), a console block's folded line — and `run`
// the call when the record is one. `trail` is the rest of the trail from this call on,
// which is how the tone is read: recovery looks forward only. The console's marker
// (`! `/`‼ `) is a span of its own so the renderer can keep `consoleMark`'s state colour
// and its pulse.
function recordLine(kind: RecordKind, run: ToolRun | undefined, head: ChatRow, id: string, open: boolean, wrap: number, trail: readonly ToolRun[] = []): ChatRow {
  const room = Math.max(10, wrap - GUTTER - 2);
  const record = (title: string, status?: string, marks?: string): ChatRow['record'] =>
    ({ id, kind, title: cutStep(title, room), ...(status ? { status } : {}), ...(marks ? { marks } : {}) });
  if (kind === 'thought') {
    const label = typeof head.label === 'string' && head.label ? head.label : 'thought';
    return { role: head.role, fold: id, foldLine: true, open, record: record(label), spans: [{ text: cutStep(label, room) }] };
  }
  if (kind === 'console') {
    const cm = head.consoleMark;
    const marks = cm?.interactive ? '‼' : cm?.state === 'error' ? '✗' : '';
    return {
      role: head.role, fold: id, foldLine: true, open, consoleMark: cm,
      record: record(String(head.spans?.[0]?.text ?? 'output'), undefined, marks),
      spans: [{ text: `${runMark(cm?.interactive)} ` }, ...(head.spans ?? [])],
    };
  }
  const call = run ?? { name: 'tool', outcome: 'ok' };
  // The trail's tone, read from this call forward: a failure a later call of the same
  // tool recovered is the trail's yellow, not a red of its own, so the record agrees with
  // the stretch's summary it sits under. A failure still waiting on its recovery stays
  // red.
  const tone = trailTone(trail.length ? trail : [call]);
  const wrote = (call as { write?: boolean }).write === true && call.outcome === 'applied';
  // A command is read by what it ran, not by the tool that ran it: `run_command · ok`
  // hides the one fact the line exists for. A command can carry line breaks (a short
  // string arg is kept verbatim), and this is ONE row: flatten them here, as the
  // console's own folded line does, or the row count and the screen drift apart.
  const command = call.args ? (call.args as Record<string, unknown>).command : undefined;
  const label = toolKind(call) === 'command' && command ? String(command).replace(/\n+/g, ' ') : call.name;
  return {
    role: head.role, fold: id, foldLine: true, open,
    record: record(label, call.outcome, [tone !== 'ok' ? '✗' : '', wrote ? '✎' : ''].filter(Boolean).join(' ')),
    spans: [
      { text: '⌁ ' },
      { text: cutStep(`${label} · ${call.outcome}`, room - 2) },
      ...(tone !== 'ok' ? [{ text: ' ✗', mark: tone }] : []),
      ...(wrote ? [{ text: ' ✎', mark: tone }] : []),
    ],
  };
}

// How many of a call's result lines its record shows.
const RESULT_ROWS = 8;

// What a record opens to. A thought and a console block open to the rows the message was
// laid out with for them — laid out here with the block's own fold open, so the body is
// there whether or not the person had opened that block before. A call opens to what it
// was given and what it answered: the trail keeps the call's line, its record the detail.
function recordBody(kind: RecordKind, run: ToolRun | undefined, head: ChatRow, id: string, at: number, o: RowOpts, layout: (at: number, folds: FoldState) => ChatRow[]): ChatRow[] {
  const room = Math.max(10, o.wrap - GUTTER);
  if (kind === 'tool') {
    const rows: ChatRow[] = [];
    const args = run?.args && typeof run.args === 'object' ? JSON.stringify(run.args) : '';
    if (args && args !== '{}') rows.push({ role: head.role, fold: id, spans: [{ text: cutStep(`args: ${args}`, room), dim: true }] });
    // The result as the model got it: its first lines, one terminal row each, the
    // `OK: ` tag dropped. An empty result is the `→ <outcome>` line alone.
    const resultLines = String(run?.detail ?? '').replace(/^OK:\s*/, '').split(/\r?\n/).filter((l) => l.trim());
    rows.push({ role: head.role, fold: id, spans: [{ text: cutStep(`→ ${run?.outcome ?? 'ok'}`, room), dim: true }] });
    for (const l of resultLines.slice(0, RESULT_ROWS)) rows.push({ role: head.role, fold: id, spans: [{ text: cutStep(`  ${l}`, room), dim: true }] });
    if (resultLines.length > RESULT_ROWS) rows.push({ role: head.role, fold: id, spans: [{ text: `  … +${resultLines.length - RESULT_ROWS} lines`, dim: true }] });
    for (const mark of imageMarkRows(run ?? { name: '', outcome: '' }, o.wrap)) rows.push({ role: head.role, fold: id, spans: [mark] });
    return rows;
  }
  const block = head.fold;
  if (!block) return [];
  const drawn = layout(at, openInFull(o.folds, block));
  const rowsOfBlock = kind === 'thought'
    ? drawn.filter((r) => r.reason === true && r.fold === block)
    : drawn.filter((r) => r.fold === block);
  // The console's body is the open block's rows, from where the record line stops
  // speaking. The record line above is the folded one-line summary — the command line
  // too: when it carries the command WHOLE, the block's first wrapped row only repeats
  // it, so that row goes and the body starts at the output's first row; when the summary
  // could show only a cut head, the body keeps every wrapped row of the command from its
  // first, so the whole command reads instead of its cut head over its own second row.
  // A thought's body is its rows as they stand. The body belongs to the record: its rows
  // close it, and the console's marker is the record line's, never a second one down
  // the gutter.
  const said = String(head.spans?.[0]?.text ?? '');
  const wrapped = String(rowsOfBlock[0]?.spans?.[0]?.text ?? '');
  const kept = kind === 'console' && said === wrapped ? rowsOfBlock.slice(1) : rowsOfBlock;
  return kept.map((r) => ({ ...r, fold: id, first: false, foldLine: false, consoleMark: undefined }));
}

// Whether a stretch's family has ever latched (the summary's id, its arrival anchor
// `<group id>:0`, or one of its records' ids is in `settled`): the mark of a real
// arrival on an earlier draw. A peek removes only the id it presses (`toggleFold`) and
// leaves the family its anchor; a latch (`flipFolds`, `nextFoldLevel`) throws every
// anchor away and the next draw stamps them again. A state a caller built by hand, its
// `except` naming a summary nothing has stamped, holds no mark and draws no arrivals of
// its own.
function familySettled(folds: RowOpts['folds'], groupId: string): boolean {
  const settled = folds.settled ?? new Set<string>();
  return settled.has(groupId) || [...settled].some((id) => id.startsWith(`${groupId}:`));
}

// A stretch's record ids, in the order `recordRows` walks its covered rows: one per
// record the rows hold (`rowRecords`), a record's body rows counted as that record's
// and not as records of their own (the same `recordCovers` walk). The draw latches with
// these ids (`groupedRows`) and `recordRows` names its records with them, so the
// numbering and the latch can never disagree.
function recordIdsOf(covered: readonly { at: number; row: ChatRow }[], groupId: string): string[] {
  const ids: string[] = [];
  for (let i = 0; i < covered.length; i++) {
    const row = covered[i]!.row;
    if (row.gap) continue;
    const recs = rowRecords(row);
    if (!recs.length) continue;
    let end = i + 1;
    while (end < covered.length) {
      const nextRow = covered[end]!.row;
      if (nextRow.gap || !recordCovers(recs[0]!.kind, row, nextRow)) break;
      end++;
    }
    for (let j = 0; j < recs.length; j++) ids.push(`${groupId}:${ids.length + 1}`);
    i = end - 1;
  }
  return ids;
}

// A stretch's members as the levelled list: one record line per thought, call and
// console block, each with its body under it only while its own fold is open. The gaps
// between the members go — a list of records is read a line at a time, not a block at a
// time — and a row that is not a record (narration) stays where it was, dim. A record
// body resolves like every other block (folds.ts) and latches at arrival like one;
// closing the stretch keeps its records' entries, so reopening the stretch brings back
// exactly the bodies that were open.
function recordRows(covered: readonly { at: number; row: ChatRow }[], groupId: string, o: RowOpts, layout: (at: number, folds: FoldState) => ChatRow[]): { at: number; row: ChatRow }[] {
  const out: { at: number; row: ChatRow }[] = [];
  const ids = recordIdsOf(covered, groupId);
  let n = 0;
  // A console block's record line is its FOLDED line — `! <command> · <status>` — even
  // when the block itself is open (a global `^o` draws it so): the record is the line its
  // body hangs under, never the body's own first row.
  const consoleHead = (head: ChatRow, at: number): ChatRow => {
    const block = head.fold;
    if (!block || !isOpen(o.folds, block)) return head;
    return layout(at, toggleFold(o.folds, block)).find((r) => r.fold === block) ?? head;
  };
  for (let i = 0; i < covered.length; i++) {
    const item = covered[i]!;
    const { at, row } = item;
    if (row.gap) continue;
    const recs = rowRecords(row);
    if (!recs.length) { out.push(item); continue; }
    // The block's own rows are the record's body: they are consumed here, open or shut.
    let end = i + 1;
    while (end < covered.length) {
      const nextRow = covered[end]!.row;
      if (nextRow.gap || !recordCovers(recs[0]!.kind, row, nextRow)) break;
      end++;
    }
    for (let j = 0; j < recs.length; j++) {
      const rec = recs[j]!;
      // Air between the records of an open group.
      if (n > 0) out.push({ at, row: { gap: true } });
      const id = ids[n]!;
      n++;
      const open = isOpen(o.folds, id);
      const head = rec.kind === 'console' ? consoleHead(row, at) : row;
      // The tone reads the trail from this call on, so a recovered failure is yellow here
      // exactly as it is on the group's own line.
      out.push({ at, row: recordLine(rec.kind, rec.run, head, id, open, o.wrap, (row.runs ?? []).slice(j)) });
      // One cell of indent per open nesting level (chrome, never copied): a record's
      // body starts one cell right of the record's line — the group's own level over
      // all of this is added in `groupedRows`.
      if (open) for (const body of recordBody(rec.kind, rec.run, head, id, at, o, layout)) out.push({ at, row: { ...body, indent: (body.indent ?? 0) + 1 } });
    }
    i = end - 1;
  }
  return out;
}

// The record ids a stretch's COUNTS name: `<group id>:<n>`, one per record the stretch
// counts (one thought, one console block or one call each) — the list `nextFoldLevel`'s
// hold level reads. The draw latches and numbers from the covered rows instead
// (`recordIdsOf`, `groupedRows`); where counts and `rowRecords` disagree the two lists
// drift apart, and this one drifts with the counts.
function stretchRecordIds(group: ChatRow): string[] {
  const count = GROUP_KINDS.reduce((t, k) => t + (group.group?.counts[k] ?? 0), 0);
  return Array.from({ length: count }, (_v, i) => `${group.group!.id}:${i + 1}`);
}

// The rows with every stretch of the work folded to its summary: the summary stands
// where its first member was, and the members are drawn under it only while its fold is
// open — each of them a record, one line, opening to its own body. The rows come back
// grouped by the message they are drawn with, so a click and a scroll are still counted
// per message (`rowAnchor`). `layout` lays ONE message's rows out with a given fold
// state: the record bodies are the rows that state would draw.
function groupedRows(per: ChatRow[][], drawn: readonly ChatMsg[], o: RowOpts, layout: (at: number, folds: FoldState) => ChatRow[]): ChatRow[][] {
  const flat: { at: number; row: ChatRow }[] = [];
  per.forEach((rows, at) => { for (const row of rows) flat.push({ at, row }); });
  const placed: { at: number; row: ChatRow }[] = [];
  let from = 0;
  for (const { start, members } of splitGroups(flat.map((r) => r.row))) {
    const end = start + members.length;
    const first = flat[start]!;
    const covered = flat.slice(start, end);
    // The summary's id is the fold id of the row it stands for: stable across draws,
    // because a row's fold id never moves. A row with none of its own — a shape this
    // builder does not know yet — falls back to its message's place.
    const id = `${GROUP_FOLD}${first.row.fold ?? `${first.at}:work`}`;
    const running = groupRunning(members);
    const counts = groupCounts(members);
    for (let i = from; i < start; i++) placed.push(flat[i]!);
    from = end;
    // A stretch that counts nothing and waits on nothing says nothing: a run of
    // narration alone is not work to fold away, and its rows stay as they are.
    if (!running && GROUP_KINDS.every((k) => counts[k] === 0)) {
      for (let i = start; i < end; i++) placed.push(flat[i]!);
      continue;
    }
    const durationMs = groupDuration(covered, drawn, o.now);
    const { marks, tone } = groupMarks(members, flat.slice(end).find((r) => !r.row.gap)?.row);
    const summary: ChatRow = {
      role: first.row.role, fold: id, foldLine: true,
      group: { id, counts, ...(durationMs ? { durationMs } : {}), ...(running ? { busy: true } : {}), marks },
      spans: [
        { text: groupLabel(counts, durationMs, running), dim: true },
        ...(marks ? [{ text: ` ${marks}`, mark: tone }] : []),
      ],
    };
    // A stretch and its records latch where their rows arrive (folds.ts): one arriving
    // block — the summary's line and its records together, one level, whatever the room
    // reads on that draw — while a record whose rows reach the covered set on a LATER
    // draw is its own arrival and latches on THAT draw, to the room as it reads then: a
    // dark room shuts it (its record line's click opens it), a peek holding its stretch
    // open lights the room like any open block. The family's ARRIVAL ANCHOR is stamped
    // with the summary (`<group id>:0`, never a record's — the numbering runs from 1),
    // a settled-only mark that is never an exception and never a row's fold. A peek
    // takes only the ids it presses, so the anchor is what a family that has arrived
    // keeps once its every latch is peeked away — and what a state a caller built by
    // hand, its `except` naming a summary nothing stamped, never gains. Stamping the
    // latch is a layout side effect: a draw the chat discards still commits its
    // latches, and `adopt` leaves what is already decided as it is.
    const recordIds = recordIdsOf(covered, id);
    const known = (o.folds.settled ?? new Set()).has(id) || o.folds.except.has(id);
    if (!known) {
      (o.folds.settled ?? (o.folds.settled = new Set<string>())).add(`${id}:0`);
      adopt(o.folds, [id, ...recordIds]);
    } else if (familySettled(o.folds, id)) adopt(o.folds, recordIds);
    const open = isOpen(o.folds, id);
    placed.push({ at: first.at, row: { ...summary, open } });
    // One cell of indent per open nesting level (chrome, never copied): what an open
    // group draws beneath its summary line — its records and anything kept beside them
    // — starts one cell right of the line; `recordRows` takes a record's body one more.
    if (open) placed.push(...recordRows(covered, id, o, layout).map(({ at, row }) => ({ at, row: { ...row, indent: (row.indent ?? 0) + 1 } })));
  }
  for (let i = from; i < flat.length; i++) placed.push(flat[i]!);
  const out: ChatRow[][] = per.map(() => []);
  for (const { at, row } of placed) out[at]!.push(row);
  return out;
}

// The `ViewGroup` a `…:group` fold id names — built from the SAME `viewGroups` call
// `rowsPerDrawn` makes (the drawn messages, the current notes mode), so the click
// handler that resolves a head's id and the render that drew it can never disagree
// about which members that click folds. `undefined` for anything else, group ids
// that no longer form one included (a message arriving mid-click, say). Unreachable
// while no drawn row carries a `…:group` id — the chat draws a stretch as its activity
// group — and kept because the plan keeps `viewGroups`.
export function viewGroupFor(messages: ChatMsg[], o: RowOpts, id: string): ViewGroup | undefined {
  const m = /^(\d+):group$/.exec(id);
  if (!m) return undefined;
  const at = Number(m[1]);
  const drawn = messages.filter((msg) => msg.role !== 'system');
  return viewGroups(drawn as GroupMsg[], o.notes).find((g) => g.head === at);
}

// One record's rows laid out on their own: the record's line and its body, and only
// those. A stretch starts in one message and can take in the messages after it (a
// call's output is a message of its own), so the messages are laid out from the
// stretch's start, one more at a time, until the record is among them — never the
// conversation after the stretch.
function recordBlockRows(messages: ChatMsg[], o: RowOpts, id: string): ChatRow[] {
  const drawn = messages.filter((msg) => msg.role !== 'system');
  const from = Number(id.split(':')[1]);
  if (!Number.isInteger(from) || from < 0 || from >= drawn.length) return [];
  const folds = openInFull(o.folds, id);
  const groupId = id.slice(0, id.lastIndexOf(':'));
  const steerAt = steerAnswers(drawn);
  const layout = (at: number, f: FoldState): ChatRow[] =>
    messageRows(drawn[at]!, at, at === drawn.length - 1, { ...o, folds: f }, steerAt.get(at));
  // The window the stretch has taken in so far, by message index; the rest stays holes.
  const per: ChatRow[][] = new Array(drawn.length);
  for (let to = from; to < drawn.length; to++) {
    per[to] = layout(to, folds);
    const rows = groupedRows(per, drawn, { ...o, folds }, layout).flat();
    const own = rows.filter((r) => r.fold === id);
    if (own.length) return own;
    // The stretch's summary has appeared and the message just added holds nothing that
    // can extend it: no later message can carry the record, so the id is stale.
    if (rows.some((r) => r.group?.id === groupId) && !per[to]!.some((r) => !r.gap && groupableRow(r))) return [];
  }
  return [];
}

// The rows of ONE block, laid out on their own — the pure layout behind anything that
// reads a single block apart from the conversation (the pager's rows). Only the
// messages that carry the block are laid out (a whole conversation laid out again at
// another width would cost what the row cache saves): the one that owns the block, or
// for a stretch's record the stretch's messages up to the one that owns the record.
// Only the rows with the block's id are kept.
export function blockRows(messages: ChatMsg[], o: RowOpts, id: string): ChatRow[] {
  // A record of a stretch is a fold of its own inside it, laid out by the group that
  // draws it; a reader of the block reads the line and the body under it, one level
  // down.
  if (isRecordId(id)) return recordBlockRows(messages, o, id);
  const at = Number(id.split(':')[0]);
  const m = messages.filter((msg) => msg.role !== 'system')[at];
  if (!Number.isInteger(at) || !m) return [];
  return messageRows(m, at, true, o).filter((r) => r.fold === id);
}

// The first row of a block, so opening one can put it at the top of the screen: the
// fold line itself, with its body under it. −1 when the block is not on the list.
export function firstFoldRow(rows: readonly ChatRow[], id: string): number {
  return rows.findIndex((r) => r.fold === id);
}

// Where a row sits, said in a way that survives a fold opening or closing: which
// message it belongs to, and how far into that message's rows it is. The key is
// clamped, so a row that a fold has taken away resolves to the nearest one left.
export function rowAnchor(messages: ChatMsg[], o: RowOpts, row: number): { at: number; within: number } {
  const per = rowsPerDrawn(messages, o);
  let seen = 0;
  for (let at = 0; at < per.length; at++) {
    const n = per[at]!.length;
    if (row < seen + n) return { at, within: row - seen };
    seen += n;
  }
  return { at: Math.max(0, per.length - 1), within: 0 };
}

// The same place, counted again over rows laid out with another fold state — what the
// list has to be scrolled to for the person to keep reading the line they were on.
export function anchorRow(messages: ChatMsg[], o: RowOpts, anchor: { at: number; within: number }): number {
  const per = rowsPerDrawn(messages, o);
  let seen = 0;
  for (let at = 0; at < per.length; at++) {
    const n = per[at]!.length;
    if (at === anchor.at) return seen + Math.min(anchor.within, Math.max(0, n - 1));
    seen += n;
  }
  return seen;
}

// The vocabulary the pin's rule reads: which rows start a topic of their own and which
// of those are the person's own question (the rows drawn `❯ `). One notion, read three
// ways — the scan below, the `rows[viewTop]` guard and the drawn face — so they can
// never disagree. A topic start is the person's own act family and nothing else: the
// first rows of `user` (its own un-authored rows), `shell`, `bg` and `ask`. A confirmed
// `view` command block is not one: it is the model's run the person confirmed — the
// work of the topic under way, with no ground of its own (`groundOf`) — so it keeps the
// caption beside the rest of the work, folded to a summary or open over its record
// lines. An `assistant` row (`ƒ`, `→`), an authored `◆` delivery, a `note` (`·`), a
// `btw` aside or a `✎` change row is the work of the topic under way: it keeps the
// caption above it and never ends one.
function topicStart(r: ChatRow): boolean {
  return !!r.first && (r.role === 'shell' || r.role === 'bg' || r.role === 'ask' || (r.role === 'user' && !r.authored));
}
// A `❯` candidate: a typed question and a dim `hostAsk` line alike (its `quiet` face),
// never an authored row — another agent's words draw `◆`, never the person's prompt.
function questionRow(r: ChatRow): boolean {
  return !!r.first && r.role === 'user' && !r.authored;
}

// The row the pinned question stands over the box's top row for: the newest `❯`
// question whose own first row is already above the viewport and whose topic owns the
// rows on screen. Every row is one terminal line, so a row's index is its line in the
// content. Silence (−1) whenever no question may caption what the reader sees: a newer
// topic start above the top ends the caption (its rows are never an older question's
// words), and two rows at the top silence it outright — a topic's own first row there
// (it captions itself) and any later row of the question's own text (its rows are on
// screen and speak for themselves).
export function pinRow(rows: ChatRow[], viewTop: number): number {
  // The guard reads the row the pin would paint over — `ƒ`, `◆`, `note` and a folded
  // work row here are inside the question's topic and never silence it (the question
  // rolls up over its own answer).
  const at = rows[viewTop];
  if (at && (topicStart(at) || (at.role === 'user' && !at.authored))) return -1;
  // The bound is the rows there are: the metrics are one render behind a list that
  // shrank (a fold closing, a conversation replaced).
  for (let i = Math.min(viewTop, rows.length) - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (!topicStart(r)) continue;
    return questionRow(r) ? i : -1;
  }
  return -1;
}

// A thought is done once the turn has moved on from it: the turn ended, text is being
// written after it, a later part follows it, or another message does. Whichever way the
// thought was sent, one rule.
function thoughtDone(m: ChatMsg, last: boolean, followed: boolean): boolean {
  return m.duration != null || !!m.live || followed || !last;
}

function buildMessageRows(m: ChatMsg, at: number, last: boolean, o: RowOpts, steer?: SteerAnswer): ChatRow[] {
  const { wrap, folds, viewLines, notes, detailsKey } = o;
  const rows: ChatRow[] = [];
  const inner = Math.max(10, wrap - GUTTER);
  {
    const role = m.role;
    // A block a tool described and a renderer draws (src/assistant/views.ts): a
    // message of its own, so it reads where it happened. A `!command` carries one too,
    // on the person's ground. Every row is the block's fold line — folded it is ONE
    // row and a click there opens it; open, a click anywhere on it closes it.
    if (role === 'view' || (role === 'shell' && Array.isArray(m.views) && m.views.length)) {
      const views = (m.views ?? []) as ViewRecord[];
      views.forEach((v, vi) => {
        const id = foldId(at, 'view', vi);
        const open = isOpen(folds, id);
        // A block a CLICK opened shows its capped tail, same as any other click; the
        // GLOBAL key (`^o`) means "open everything IN FULL" — every view kept its
        // whole text (VIEW_CAPS.lines is the cap at collection, so this is never
        // actually unbounded), so `^o for all` is true rather than a hint that opens
        // a second, still-capped state.
        const framed = frameView(v, o.renderers, {
          width: inner, folded: !open, live: v.phase === 'live', failed: v.phase === 'failed',
          elapsedMs: Math.max(0, o.now - v.startedAt), lines: o.folds.open ? VIEW_CAPS.lines : viewLines, moreKey: detailsKey,
        }, o.palette, o.onViewFail);
        const isConsole = isConsoleKind(v.kind);
        // The gutter marker's own state, read straight off the record — a discarded
        // view (kept only so its message is not silently missing a block) draws the
        // ordinary `! `.
        const data = v.data as { exitCode?: number | null; interactive?: boolean } | undefined;
        // A block past the heavy window kept no outcome to draw: its stub takes no mark
        // (`consoleMark` would read a missing exit code as a failure).
        const consoleMark: ChatRow['consoleMark'] = isConsole && v.phase !== 'discarded' && typeof v.shed !== 'number'
          ? {
              state: v.phase === 'live' ? 'live' : v.phase === 'failed' ? 'error' : data?.exitCode === 0 ? 'ok' : 'error',
              interactive: !!data?.interactive,
            }
          : undefined;
        framed.forEach((line, li) => rows.push({
          role, spans: line.spans, first: vi === 0 && li === 0, fold: id,
          ...(li === 0 || line.spans.some((sp) => sp.dim && String(sp.text ?? '').startsWith('… ')) ? { foldLine: true } : {}),
          ...(line.chrome ? { chrome: line.chrome } : {}),
          ...(isConsole ? {} : { plainGutter: true }),
          ...(vi === 0 && li === 0 && consoleMark ? { consoleMark } : {}),
        }));
      });
      if (views.length && !last) rows.push({ gap: true });
      return rows;
    }
    // The system prompt (instructions + task context) is CONTEXT, not conversation —
    // it is not drawn in history (as a system prompt in Claude Code). It stays
    // role:'system' in the API; here it is just not rendered. `/context` says how
    // much room it takes.
    if (role === 'system') return rows;
    if (role === 'assistant') {
      // A turn in TIME ORDER (src/assistant/step.ts): its reasoning, then its parts as
      // they happened — the text of each round that went on to call a tool (a step)
      // and each change a write reported — then the round being written now, then the
      // answer. Nothing a round drew ever moves or is hidden: a step stays in full where
      // it was drawn, only the work between steps folds, and the answer is only ever
      // added to.
      const row = (line: Line, extra: Partial<ChatRow> = {}): ChatRow => ({ role, spans: line.spans, continues: line.continues, chrome: line.chrome, frame: line.frame, ...extra });
      const live = shownText(String(m.live ?? ''));
      // A round known to carry a tool call is a step already, streaming or not: it
      // joins its run where it stands rather than waiting for the round to end.
      const liveStep = m.liveQuiet === true && !!live;
      const parts = [...readParts(m.parts), ...(liveStep ? [{ kind: 'text' as const, text: live }] : [])];
      const reasoning = String(m.reasoning ?? '').trim();
      // One thought block: its header (a leading bold title names it), its body while the
      // block is open, and the gap under it. `done` says the round that wrote it is over:
      // the header then reads `thought`, else `thinking…`.
      const thought = (id: string, done: boolean, text: string) => {
        const foldable = notes !== 'open';
        const opened = !foldable || isOpen(folds, id);
        const summary = reasoningSummary(text);
        const label = `${done ? 'thought' : 'thinking…'}${summary.title ? `: ${summary.title}` : ''}`;
        rows.push({ role, reasonHeader: true, open: opened, label, ...(foldable ? { fold: id, foldLine: true } : {}) });
        if (opened) for (const line of mdLines(summary.body, inner, o.palette)) rows.push(row(line, { reason: true, ...(foldable ? { fold: id } : {}) }));
        rows.push({ gap: true });
      };
      // A message whose reasoning comes only as one field draws it here, above the
      // turn's parts; one with reasoning parts draws each thought where it happened.
      if (reasoning && !parts.some((p) => p.kind === 'reasoning')) thought(foldId(at, 'thinking'), thoughtDone(m, last, parts.length > 0), reasoning);
      // Calls: one quiet line (`▸ 2 tools: read_file ×2`) that opens to the trail, a
      // line per call. A command a block already shows is not among them — its block
      // is (the chat leaves it out).
      const trail = (n: number, runs: ToolRun[]) => {
        const toolsId = foldId(at, 'tools', n);
        const opened = isOpen(folds, toolsId);
        rows.push({ role, meta: true, runs, open: opened, fold: toolsId, foldLine: true });
        if (!opened) return;
        const condensed = condenseRuns(runs);
        // The open trail is capped: the LAST calls are the ones a person is looking
        // for, and what came before them is one line that opens the rest. A stretch of
        // sixty calls is thirteen rows, not sixty. The cap holds whatever the global
        // state is: only a click on that line lifts it.
        const callsId = foldId(at, 'calls', n);
        const earlier = isClicked(folds, callsId) ? 0 : Math.max(0, condensed.length - TRAIL_ROWS);
        if (earlier) rows.push({ role, toolRun: true, fold: callsId, foldLine: true, spans: [{ text: `… ${earlier} earlier call${earlier === 1 ? '' : 's'}`, dim: true }] });
        for (const { run, n: times } of condensed.slice(earlier)) {
          rows.push({ role, toolRun: true, fold: toolsId, spans: [toolRunText(run, inner, times)] });
          for (const mark of imageMarkRows(run, inner)) rows.push({ role, toolRun: true, fold: toolsId, spans: [mark] });
        }
      };
      const segs = turnSegments(parts);
      // The run that answers a message steered in mid-turn, when this message holds it.
      const steerRun = steer?.seg ?? -1;
      for (const [si, seg] of segs.entries()) {
        if (seg.kind === 'reasoning') {
          // Each thought is its own block where the model wrote it: folded in `step`,
          // open in `open`. It is `thinking` until the turn moves on, then `thought`;
          // a leading bold title becomes the header's name. Its round is over once
          // another message follows it (a tool's view is one), since nothing lands
          // above a message that is still being written.
          thought(foldId(at, 'reasoning', seg.n), thoughtDone(m, last, si < segs.length - 1), seg.text);
          continue;
        }
        if (seg.kind === 'change') {
          // What a write changed: always open (not foldable) — it is the part of the
          // turn the person most needs to see. The hunks are laid out as markdown, so
          // the ```diff fence is coloured, wrapped and copied like any other; the
          // title and the line numbers are the chat's own.
          changeLines(seg.change, inner, o.palette).forEach((line, li) => rows.push(row(line, li === 0 ? { changeTitle: true } : {})));
          rows.push({ gap: true });
          continue;
        }
        if (seg.kind === 'tools') {
          trail(seg.n, seg.runs);
          rows.push({ gap: true });
          continue;
        }
        // Every step in full, where it happened, in the normal colour and outside any
        // fold: it is what the model said, read where it said it. A blank row, then the
        // calls it went on to make — in `step` a line per call, numbered as a trail is
        // (`foldId(at, 'tools', n)`), so each step's calls are a stretch of their own
        // that folds to one line (`groupedRows`); in `open` the trail line the calls
        // have anywhere else. The step that answers a message steered in mid-turn
        // carries the answer's mark on its first row.
        seg.steps.forEach((text, step) => {
          if (step) rows.push({ gap: true });
          const steerAnswer = si === steerRun && step === steer?.step;
          mdLines(text, inner, o.palette).forEach((line, li) => rows.push(row(line, steerAnswer && li === 0 ? { steerAnswer: true } : {})));
          const calls = seg.calls[step];
          if (!calls) return;
          rows.push({ gap: true });
          if (notes === 'step') {
            const toolsId = foldId(at, 'tools', calls.n);
            for (const { run, n } of condenseRuns(calls.runs)) {
              // The calls ride on their rows: they are what a group counts by kind.
              const runs = Array.from({ length: n }, () => run);
              rows.push({ role, toolRun: true, fold: toolsId, runs, spans: [toolRunText(run, inner, n)] });
              for (const mark of imageMarkRows(run, inner)) rows.push({ role, toolRun: true, fold: toolsId, spans: [mark] });
            }
          } else trail(calls.n, calls.runs);
        });
        rows.push({ gap: true });
      }
      // The round being written, while nobody knows yet what it is: in full and in the
      // normal colour from its first token, a live mark in the gutter and never the
      // answer's `ƒ` — a round that turns out to carry a tool call must not have been
      // drawn as the answer, and whether it is a step or the answer, nothing it drew
      // is hidden again.
      if (live && !liveStep) mdLines(live, inner, o.palette).forEach((line, li) => rows.push(row(line, li === 0 ? { liveMark: true } : {})));
      // A turn that ran out of rounds says so where the answer would be: a dim line
      // under the field would instead be hidden by a wall of grey tool lines.
      const answer = answerText(String(m.content ?? ''));
      if (Number(m.roundLimit) > 0 && !answer) {
        // The key comes before the last step, so a narrow row cuts the step, never the key.
        const last = typeof m.roundLimitAt === 'string' && m.roundLimitAt ? ` · last: ${m.roundLimitAt}` : '';
        const spent = Number(m.roundLimitTokens);
        const limit = Number.isFinite(spent) && m.roundLimitTokens !== undefined ? `${tokenCount(spent)} tokens (ai.maxTurnTokens)` : `${Number(m.roundLimit)} rounds (${limitKeyName(m.roundLimitKey)})`;
        rows.push({ role, limit: true, first: true, spans: [{ text: cutStep(`stopped after ${limit} — ${CAP.enter} continue${last}`, inner) }] });
      }
      // The answer, exactly as written — the rows the round was drawn with while it
      // streamed (a `Next:` it held reflows by a word), now in the normal colour
      // under `ƒ`.
      if (answer) mdLines(answer, inner, o.palette).forEach((line, li) => rows.push(row(line, { first: li === 0 })));
      // The run the guard stopped — the answer's loop or the thinking's runaway, said
      // in the channel's own words — right under the head the person read, where the
      // round-cap line is: the dropped repetition is the journal's, never the model's
      // history.
      if (Number(m.looped) > 0) {
        rows.push({ role, limit: true, first: true, spans: [{ text: cutStep(`⚠ stopped — ${m.channel === 'reasoning' ? `the thinking ran away (${Number(m.looped)} chars dropped); the debris is not kept in the model's history` : `the answer was looping (${Number(m.looped)} chars dropped); it is not kept in the model's history`}`, inner) }] });
      }
    } else if (role === 'note' && typeof m.summary === 'string') {
      // /compact's note: ONE separator row, the summary the model now sees folded
      // under it (a click or the key opens it). A note saved before carries the
      // summary in its text and is drawn as it always was, below.
      const id = foldId(at, 'summary');
      const opened = isOpen(folds, id);
      rows.push({ role, first: true, fold: id, foldLine: true, spans: [{ text: cutStep(String(m.content ?? ''), Math.max(1, inner - 10)) }, { text: ` ${opened ? '▾' : '▸'} summary`, dim: true }] });
      if (opened) for (const line of mdLines(m.summary, inner, o.palette)) rows.push({ role, spans: line.spans, continues: line.continues, chrome: line.chrome, frame: line.frame, fold: id });
    } else if (role === 'ask') {
      // A question the person answered stays where it was asked: the title the block
      // was shown under, then the answer under it. Display only — the model already has
      // the answer as the tool's result (role 'ask' never reaches it).
      const dismissed = m.dismissed === true;
      typedLines(String(m.content ?? ''), inner).forEach((line, li) => rows.push({ role, spans: line.spans, first: li === 0, continues: line.continues, chrome: line.chrome, frame: line.frame }));
      typedLines(String(m.answer ?? ''), inner).forEach((line, li) => rows.push({
        role, askAnswer: li === 0, spans: dismissed ? line.spans.map((s) => ({ ...s, dim: true })) : line.spans,
        continues: line.continues, chrome: line.chrome, frame: line.frame,
      }));
    } else if (role === 'btw' || role === 'btw-answer') {
      // The `/btw` aside (src/assistant/btw.ts): the person's side question and the
      // answer beside it, drawn as one exchange — never folded, and a boundary across
      // any folded stretch (`groupableRow`). The `‡ ` prefix and the quiet line's `btw`
      // label are drawn here; the stored `content` stays exactly as the ask wrote it.
      if (role === 'btw') {
        typedLines(`‡ ${String(m.content ?? '')}`, inner).forEach((line, li) => rows.push({ role, spans: line.spans, first: li === 0, continues: line.continues, chrome: line.chrome, frame: line.frame }));
      } else {
        const error = typeof m.error === 'string' && m.error ? m.error : '';
        // A failed ask draws `‡ btw` and the failing thing's own words in the error
        // colour, with no quiet line beside them.
        if (error) {
          rows.push({ role, first: true, chrome: 1, spans: [{ text: '‡ btw   ', dim: true }, { text: error, mark: 'error' }] });
        } else {
          // The answer row opens with its quiet line — `btw · 6s · 1.2k tok`, dim —
          // and the answer itself follows at the room that is left. A running answer
          // has no clock yet and carries the streaming live mark in the gutter.
          const duration = Number(m.duration) > 0 ? Number(m.duration) : 0;
          const tokens = Number(m.tokens) > 0 ? Number(m.tokens) : 0;
          const live = typeof m.live === 'string' && m.live !== '' ? m.live : undefined;
          // The exchange hosts its fork action on that same line, named by the bound
          // cap of `btwFork` (never a key spelled here) — and only on the ONE answer
          // row whose exchange the key branches at (`forkBtwId`, chosen among the
          // finished ones), so a drawn key promises exactly what pressing it does.
          const forkHint = o.forkKey && o.forkBtwId && o.forkBtwId === String(m.btwId ?? '') ? ` · ${o.forkKey} fork` : '';
          // The head rides on the answer's first row and its chrome: head and text
          // together never exceed the inner width. The head is cut — one row of
          // chrome, ellipsis and all — to leave the answer at least one cell, and the
          // answer is laid out in what is left. A head wide of the inner width or near
          // it (under ~34 text columns) leaves the row no room: without both clamps it
          // runs past the inner width and clips the answer's tail.
          const head = cutStep(`‡ btw${duration ? ` · ${formatDuration(duration)}` : ''}${tokens ? ` · ${tokenCount(tokens)} tok` : ''}${forkHint}   `, Math.max(1, inner - 1));
          mdLines(live ?? String(m.content ?? ''), Math.max(1, inner - cellWidth(head)), o.palette).forEach((line, li) => rows.push({
            role,
            spans: li === 0 ? [{ text: head, dim: true }, ...line.spans] : line.spans,
            ...(li === 0 ? (live ? { liveMark: true } : { first: true }) : {}),
            continues: line.continues,
            // The `‡ btw …` head spacing is chrome, one span of it (`chrome: 1` per the
            // house rule) — never part of a drag's copy. Only the first row carries the
            // head; the rest keep the markdown line's own chrome as it is.
            chrome: li === 0 ? (line.chrome ?? 0) + 1 : line.chrome,
            frame: line.frame,
          }));
        }
      }
    } else {
      const text = String(m.content ?? '');
      // The person's message is drawn as typed. A background result and a
      // `!command`'s block keep markdown: the first is the model's writing, the second
      // the host's own (a ```console fence under the command).
      const images = Array.isArray(m.images) ? (m.images as unknown[]).filter((n): n is number => typeof n === 'number') : [];
      // The host's own ask sent as the person's message (after an interactive
      // `!!command`) is theirs in the conversation but not their words: it steps back,
      // dim, gutter and all.
      const hostAsk = role === 'user' && m.hostAsk === true;
      // Another agent's words — a sibling child's (`from`), a model `tell` or a pipeline
      // leg (`origin`) — draw as data on the data family's mark and ground, never as the
      // person's own typed row.
      const authored = role === 'user' && !hostAsk && (m.origin === 'model' || m.origin === 'pipeline' || !!m.from);
      // A background shell's end (`jobEndText`) is one line, its head and how many lines of
      // output it holds; the output shows under it once the fold is open. A job that did
      // not exit 0 takes the error tone on that line.
      const job = role === 'bg' ? jobEndParts(text, Number.isFinite(Number(m.jobLines)) && m.jobLines != null ? Number(m.jobLines) : undefined) : null;
      const jobId = foldId(at, 'job');
      if (job && !isOpen(folds, jobId)) {
        // A narrow row cuts the head, never the count.
        const count = ` · ${job.lines} ${job.lines === '1' ? 'line' : 'lines'}`;
        rows.push({ role, first: true, fold: jobId, foldLine: true, spans: [{ text: `${cutStep(job.head, Math.max(1, inner - cellWidth(count)))}${count}`, ...(job.failed ? { mark: 'error' } : {}) }] });
      } else if (job) {
        // Opened: the head on its own row (the line a click closes), the output under it.
        const body = text.slice(text.indexOf('\n') + 1);
        [...mdLines(job.head, inner, o.palette).map((l) => ({ ...l, head: true })), ...mdLines(body, inner, o.palette).map((l) => ({ ...l, head: false }))].forEach((line, li) => rows.push({
          role, spans: job.failed && line.head ? line.spans.map((s) => ({ ...s, mark: 'error' })) : line.spans, first: li === 0, continues: line.continues, chrome: line.chrome, frame: line.frame,
          fold: jobId, ...(li === 0 ? { foldLine: true } : {}),
        }));
      } else ((role === 'user' && !authored) ? typedLines(text, inner, images) : mdLines(text, inner, o.palette)).forEach((line, li) => rows.push({ role, spans: line.spans, first: li === 0, continues: line.continues, chrome: line.chrome, frame: line.frame, ...(hostAsk ? { quiet: true } : {}), ...(authored ? { authored: true } : {}) }));
    }
    const duration = role === 'assistant' && Number(m.duration) >= 1000 ? m.duration : undefined;
    // What the turn cost, where it is read after the fact — the status line said it
    // while the turn ran.
    const tokens = role === 'assistant' && Number(m.tokens) > 0 ? Number(m.tokens) : undefined;
    // One quiet line under the answer: how long the turn took, whether it was
    // stopped, what it cost. The calls are in the turn, where they were made.
    const stopped = role === 'assistant' && m.stopped === true;
    const stoppedBy = stopped && typeof m.stoppedBy === 'string' && m.stoppedBy ? m.stoppedBy : undefined;
    // The loss cut this answer off: the client's mark, in the quiet line's family.
    const interrupted = role === 'assistant' && m.interrupted === true;
    // A blank row above the quiet line, never a doubled one.
    if ((duration || stopped || tokens || interrupted) && rows.length && !rows.at(-1)!.gap) rows.push({ gap: true });
    const endedAt = role === 'assistant' && Number(m.endedAt) > 0 ? Number(m.endedAt) : undefined;
    if (duration || stopped || tokens || interrupted) rows.push({ role, meta: true, duration, tokens, runs: [], stopped, ...(stoppedBy ? { stoppedBy } : {}), ...(interrupted ? { interrupted, spans: [{ text: INTERRUPTED }] } : {}), ...(endedAt ? { endedLabel: endedClock(endedAt, o.now) } : {}) });
    // One blank row between messages — not two after a block that ends in its own,
    // and none for a message that drew nothing at all (a round whose only text was
    // its `Next:` line).
    if (!last && rows.length && !rows.at(-1)!.gap) rows.push({ gap: true });
  }
  return rows;
}

// One row of the conversation as the screen draws it — shared by the conversation
// and the pager, so a block read in the pager keeps every mark a drag reads: the gutter
// and a code block's bar are chrome, a wrapped paragraph copies as one line.
// The clock the live marks of the conversation are drawn by — the spinner of the round
// being written, the pulse of a command still running. A context, not a prop of the
// renderer: only those marks read it, so a moving clock re-renders them and no row
// around them (`ChatRowItem` is memoized on the renderer).
const ChatClock = createContext(0);
function LiveMark({ color }: { color?: string }) {
  const now = useContext(ChatClock);
  return h(Text, { dim: true, color }, `${spin(now) ?? '·'} `);
}
// Pulsing slowly while the command runs — the same clock the elapsed-seconds tail
// already redraws by, so no timer of its own is needed.
function PulseMark({ color, glyph }: { color?: string; glyph: string }) {
  const pulse = Math.floor(useContext(ChatClock) / 600) % 2 === 0;
  return h(Text, { bold: !pulse, dim: pulse, color }, glyph);
}
// The person's prompt face — `❯ ` on the person's accent, dim for a quiet row (a
// `hostAsk`) and bold for a typed question. The row's own gutter (`marker()`) and the
// pinned question's stand-in both read it here, so a pin can never wear a face its row
// does not have.
function markerFace(row: { quiet?: boolean }, m: Record<string, string | undefined>): ReactNode {
  return h(Text, { ...(row.quiet ? { dim: true } : { bold: true }), color: m.accent }, '❯ ');
}
function chatRowRenderer({ palette: m, errorColor, wrap, detailsKey, hover = false }: {
  palette: Record<string, string | undefined>;
  errorColor?: string;
  wrap: number;
  detailsKey: string;
  // Whether a fold line is underlined under the pointer: the backend reports hover, and
  // these rows are the conversation's — never the pager's, where a click folds nothing.
  hover?: boolean;
}): (row: ChatRow, i: number) => ReactNode {
  // Who is speaking is said by a marker in the gutter and by the ground under the
  // message — not by a label. The person's marker is the input field's own prompt.
  // A `!command` is the person's own action, so it sits on the person's ground. A kept
  // question and its answer share a ground of their own, so the pair reads as one band.
  // A row another agent wrote (`authored`) is data: the `bg` ground, never the person's.
  const groundOf = (row: { role?: string; authored?: boolean }) => (row.authored ? m.bgBg : row.role === 'user' || row.role === 'shell' ? m.userBg : row.role === 'bg' ? m.bgBg : row.role === 'ask' ? m.askBg : undefined);
  // The gutter is frame, never copied: a drag across an answer returns its text
  // without the `ƒ ` (or `❯ `, `! `/`‼ `, `◆ `) in front of it. A row's indent (one
  // cell per open nesting level) sits in front of the marker as the same frame —
  // layout padding, so it is no text run at all: never copied, never a wrapped cell.
  const gutter = (row: ChatRow) =>
    h(Box, { selectable: false, flexShrink: 0, ...(row.indent ? { paddingLeft: row.indent } : {}) }, marker(row));
  const marker = (row: ChatRow) => {
    // Another agent's words take the data family's mark, in the same two cells — the
    // frame chat marks a background result with (`frameItem`'s family).
    if (row.first && row.authored) return h(Text, { bold: true, color: m.bgAccent }, '◆ ');
    if (row.first && row.role === 'user') return markerFace(row, m);
    // Same colour as the shell-mode prompt below while it runs — a command reads as
    // one thing from the `! `/`‼ ` it was typed with to the moment its own marker
    // takes over. A `view` is a command the MODEL ran and the person confirmed: the
    // same marker, on no ground of its own, so whose command it was is still told
    // apart at a glance. A view that is not a command (`plainGutter`, e.g. a plugin's
    // own block) draws no marker — it falls through to the blank gutter below.
    if (row.first && (row.role === 'shell' || row.role === 'view') && !row.plainGutter) {
      const cm = row.consoleMark;
      const glyph = `${runMark(cm?.interactive)} `;
      if (cm?.state === 'ok') return h(Text, { bold: true, color: m.ok }, glyph);
      if (cm?.state === 'error') return h(Text, { bold: true, color: errorColor }, glyph);
      // Live (or a shape this host does not classify, e.g. a discarded view read
      // back from an older session): the shell colour, pulsing while it runs.
      if (cm?.state === 'live') return h(PulseMark, { color: m.shell, glyph });
      return h(Text, { bold: true, color: m.shell }, glyph);
    }
    if (row.first && row.role === 'bg') return h(Text, { bold: true, color: m.bgAccent }, '◆ ');
    // A note is the HOST speaking to the person (what /memory found, what /clear kept).
    // It is not part of the conversation and is never sent to the model.
    if (row.first && row.role === 'note') return h(Text, { dim: true }, '· ');
    // A question the person was asked and answered: `?` for the question, `→` under it
    // for the answer. The two cells line up as every other marker does.
    if (row.first && row.role === 'ask') return h(Text, { bold: true, color: m.accent }, '? ');
    if (row.askAnswer && row.role === 'ask') return h(Text, { dim: true, color: m.accent }, '→ ');
    // The answer to a message steered in mid-turn: `→` in the same two cells, under
    // the `❯ ` of the message it answers, dim like the ask's own answer mark. The
    // turn's own answer keeps its one `ƒ`.
    if (row.steerAnswer && row.role === 'assistant') return h(Text, { dim: true, color: m.accent }, '→ ');
    // ƒ — F for Flow, and a function. A narrow code point every monospace font has;
    // ∮ reads well as "a loop" but is East-Asian-ambiguous width — flowtty reads it as
    // one cell, so it would shift the row in a terminal that draws it two cells wide.
    if (row.first && row.role === 'assistant') return h(Text, { bold: true, color: m.assistantAccent }, `${ASSISTANT_MARK} `);
    // The `/btw` aside: the question is the person's (the same `❯ `), the answer the
    // assistant's; the `‡ ` that marks the aside is on the text, drawn in the row
    // builder. A running answer substitutes the live mark's spinner for the `ƒ`.
    if (row.first && row.role === 'btw') return markerFace(row, m);
    if (row.first && row.role === 'btw-answer') return h(Text, { bold: true, color: m.assistantAccent }, `${ASSISTANT_MARK} `);
    // The round being written: nobody knows yet whether it is the answer, so it gets
    // a live mark instead of the answer's `ƒ`.
    if (row.liveMark) return h(LiveMark, { color: m.assistantAccent });
    return h(Text, null, ' '.repeat(GUTTER));
  };

  // A row's text in a box of its own, beside the gutter — the box flowtty's
  // `<Markdown>` draws a row as, so the layout's selection marks mean the same here:
  // `wrapContinues` rejoins a soft-wrapped paragraph into one line on copy (without
  // it every row pastes as its own line), and the leading `chrome` spans (a code
  // block's bar) are painted but never copied.
  const content = (row: ChatRow, span: (s: Span, j: number) => ReactNode) =>
    h(Box, { flexDirection: 'row', flexShrink: 0, wrapContinues: row.continues }, (row.spans || []).map(span));
  // A row that is frame from edge to edge (a fence label) leaves the selection WHOLE —
  // its blank cells to the right included, or a copy returns it as an empty line.
  const frameRow = (row: ChatRow) => (row.frame === true ? { selectable: false } : {});

  // One row of the conversation. `<ScrollList>` calls it only for the rows near the
  // screen, so a long conversation costs what a short one costs. A fold line, with
  // hover on, is drawn by `FoldLine`, which asks flowtty whether the pointer is over
  // it: entering or leaving it redraws that row alone — nothing above it, and not the
  // row cache, which never hears of the pointer.
  const renderRow = (row: ChatRow, i: number): ReactNode => {
    const key = `chat-${i}`;
    if (hover && row.foldLine && row.fold) return h(FoldLine, { key, draw: (lit: boolean, hp: HoverProps) => drawRow(row, key, lit, hp) });
    return drawRow(row, key, false, NO_HOVER);
  };
  // `lit`: the pointer is over this fold line, and its text is underlined — flowtty's
  // own hover look for its components, the gutter left as it is. `hp` goes on the row's
  // own outer box, never a wrapper, so a drag's marks on it mean what they did.
  const drawRow = (row: ChatRow, key: string, lit: boolean, hp: HoverProps): ReactNode => {
      if (row.gap) return h(Box, { key, height: 1, flexShrink: 0 });
      // A stretch of the work, folded to one line: the fold marker its own state says,
      // what it counted, how long its commands took and the worst state inside it — or,
      // while one of its commands still runs, a spinner in the marker's place and the
      // wording of what runs. Chrome, like the `N tools` line: a drag copies what the
      // model SAID, never the host's account of the work.
      if (row.group) return h(Box, { key, ...hp, flexDirection: 'row', flexShrink: 0, selectable: false },
        h(Text, null, ' '.repeat(GUTTER)),
        row.group.busy ? h(LiveMark, { color: m.accent }) : h(Text, { dim: true }, `${row.open ? '▾' : '▸'} `),
        h(Box, { flexDirection: 'row', flexShrink: 1, overflow: 'hidden' },
          (row.spans || []).map((s, j) => h(Text, {
            key: j, wrap: 'truncate', underline: lit && j === 0,
            // A mark carries the colour of what it reports; the counts stay dim.
            ...(s.mark === 'error' ? { color: errorColor } : s.mark === 'warn' ? { color: m.warn } : s.mark === 'ok' ? { dim: true, color: m.ok } : { dim: true }),
          }, String(s.text ?? '')))));
      // One record of a stretch — a thought, a call, a console block — as the one line
      // it is folded to: the marker says whether its body is under it, a console block's
      // `! `/`‼ ` keeps the state colour (and the pulse) its gutter mark has, and a
      // thought keeps the magenta its own header is drawn in. Chrome, like the stretch's
      // own line: a drag copies what the model SAID, never the host's account of the work.
      if (row.record) {
        const rec = row.record;
        const cm = row.consoleMark;
        const spans = row.spans ?? [];
        const pulsing = cm?.state === 'live' && spans.length > 0;
        const parts: ReactNode[] = [h(Text, { key: 'm', dim: true }, `${row.open ? '▾' : '▸'} `)];
        if (pulsing) parts.push(h(PulseMark, { key: 'p', color: m.shell, glyph: String(spans[0]?.text ?? '') }));
        spans.forEach((s, j) => {
          if (pulsing && j === 0) return;
          const ink = rec.kind === 'thought' ? { dim: true, color: m.thought }
            : s.mark === 'error' ? { color: errorColor }
            : s.mark === 'warn' ? { color: m.warn }
            : s.mark === 'ok' ? { dim: true, color: m.ok }
            : j === 0 && rec.kind === 'console' && cm
              ? (cm.state === 'ok' ? { bold: true, color: m.ok } : cm.state === 'error' ? { bold: true, color: errorColor } : { bold: true, color: m.shell })
            : { dim: true };
          parts.push(h(Text, { key: j, wrap: 'truncate', underline: lit && j === 0, ...ink }, String(s.text ?? '')));
        });
        return h(Box, { key, ...hp, flexDirection: 'row', flexShrink: 0, selectable: false, ...(row.indent ? { paddingLeft: row.indent } : {}) },
          h(Text, null, ' '.repeat(GUTTER)), ...parts);
      }
      if (row.reasonHeader) return h(Text, { key, ...hp, dim: true, underline: lit, color: m.thought, selectable: false, wrap: 'truncate' }, `${' '.repeat(GUTTER)}${row.open ? '▾' : '▸'} ${row.label}`);
      if (row.reason) return h(Box, { key, flexDirection: 'row', flexShrink: 0, ...frameRow(row) },
        gutter(row),
        content(row, (s, j) => h(Text, { key: j, dim: true, bold: s.bold, underline: s.underline, color: s.color, backgroundColor: s.background, selectable: j < (row.chrome ?? 0) ? false : undefined }, String(s.text ?? ''))));
      if (row.toolRun) return h(Box, { key, ...hp, flexDirection: 'row', flexShrink: 0, ...(row.indent ? { paddingLeft: row.indent } : {}) },
        h(Text, null, ' '.repeat(GUTTER)),
        (row.spans || []).map((s, j) => h(Text, { key: j, dim: true, underline: lit, wrap: 'truncate' }, String(s.text ?? ''))));
      // The turn ran out of rounds: said in the warn colour, where the answer it never
      // wrote would have been. Chrome — it is the host's account of the turn, not
      // something the model said.
      if (row.limit) return h(Box, { key, flexDirection: 'row', flexShrink: 0, selectable: false },
        h(Text, { bold: true, color: m.assistantAccent }, `${ASSISTANT_MARK} `),
        h(Text, { color: m.warn, wrap: 'truncate' }, String(row.spans?.[0]?.text ?? '')));
      if (row.meta) {
        const runs = row.runs ?? [];
        const wrote = runs.some((r) => r.outcome === 'applied');
        const tone = trailTone(runs);
        // How long it took and which tools ran — about the answer, not part of it.
        return h(Box, { key, ...hp, flexDirection: 'row', flexShrink: 0, selectable: false },
          h(Text, null, ' '.repeat(GUTTER)),
          row.duration ? h(Text, { dim: true }, `${formatDuration(row.duration)}${runs.length || row.stopped || row.interrupted ? ' · ' : ''}`) : null,
          row.stopped ? h(Text, { color: m.warn }, `stopped (${row.stoppedBy ?? CAP.esc})${runs.length || row.interrupted ? ' · ' : ''}`) : null,
          row.interrupted ? h(Text, { color: m.warn }, `${String(row.spans?.[0]?.text ?? INTERRUPTED)}${runs.length ? ' · ' : ''}`) : null,
          runs.length ? h(Text, { dim: tone === 'ok', underline: lit, color: tone === 'error' ? errorColor : tone === 'warn' ? m.warn : m.ok }, `${row.open ? '▾' : '▸'} ${runs.length} tool${runs.length === 1 ? '' : 's'}${wrote ? ' ✎' : ''}: `) : null,
          // The summary is a row like any other: cut it to what is left of the width,
          // or a turn of fifty tools takes a second line and the list's arithmetic
          // (one terminal line per row) is wrong.
          runs.length ? h(Text, { dim: true, underline: lit, wrap: 'truncate' }, `${toolSummary(runs, Math.max(10, wrap - 30 - (row.endedLabel ? row.endedLabel.length + 3 : 0)))}${row.open || !detailsKey ? '' : ` · ${detailsKey}`}`) : null,
          // What the turn cost the provider — the turn's, not the conversation's.
          row.tokens ? h(Text, { dim: true }, `${row.duration || runs.length || row.stopped ? ' · ' : ''}${tokensBadge(row.tokens)}`) : null,
          row.endedLabel ? h(Text, { dim: true }, ` · ${row.endedLabel}`) : null);
      }
      const ground = groundOf(row);
      const groundStyle = ground ? { width: '100%', backgroundColor: ground } : {};
      // A kept question and its answer take the ask ink on that ground; a span's own
      // colour (a token, an accent) still wins, and a dismissed answer's dims are on
      // its spans, so it keeps the ground while its ink steps back.
      const ink = row.role === 'ask' ? m.askInk : undefined;
      if (row.spans && row.spans.length) {
        return h(Box, { key, ...hp, flexDirection: 'row', flexShrink: 0, ...groundStyle, ...frameRow(row) }, gutter(row),
          content(row, (s, j) => h(Text, {
            key: j,
            bold: s.bold,
            // A note is the host's; what the model wrote on the way stays where it
            // was drawn but steps back, so the answer under it is what the eye lands on.
            dim: s.dim || row.role === 'note' || row.quiet === true,
            // Lit, the text is underlined and a code block's bar (chrome) is not.
            underline: s.underline || (lit && j >= (row.chrome ?? 0)),
            color: s.token || s.accent ? m.accent : s.color ?? (s.mark === 'error' ? errorColor : ink),
            // A diff row's band, from the palette the row was laid out with. It wins
            // over the ground of the message it sits in: a change reads the same in a
            // background result's bubble as on the assistant's own rows.
            backgroundColor: s.background,
            selectable: j < (row.chrome ?? 0) ? false : undefined,
          }, String(s.text ?? ''))));
      }
      // A blank line inside a message keeps the message's ground.
      return h(Box, { key, height: 1, flexShrink: 0, ...groundStyle });
  };
  return renderRow;
}

// A row of the session picker or a command panel: one terminal line that a click puts
// the cursor on (`onClick` on its own box — flowtty's mouse controller takes the press
// before any key handler). With hover on, what it is picked by is underlined while the
// pointer is over it, as flowtty's own lists do; it asks for hover only then, so with
// hover off it holds no subscription for it. `onClick` is always a present key, its
// value toggled, so the row is never remounted for it.
function ListRow({ hover, onClick, draw, style }: { hover: boolean; onClick: (() => void) | undefined; draw: (lit: boolean) => ReactNode[]; style?: Record<string, unknown> }) {
  const box = { flexDirection: 'row' as const, width: '100%', flexShrink: 0, onClick, ...style };
  return hover ? h(HoveredListRow, { box, draw }) : h(Box, box, ...draw(false));
}
function HoveredListRow({ box, draw }: { box: Record<string, unknown>; draw: (lit: boolean) => ReactNode[] }) {
  const [lit, hp] = useHover();
  return h(Box, { ...box, ...hp }, ...draw(lit));
}

// What `useHover` hands a row to spread on its own outer box.
type HoverProps = ReturnType<typeof useHover>[1];
const NO_HOVER = {} as HoverProps;
// A fold line that knows whether the pointer is over it. Its own component, so a
// move onto it or off it re-renders this row and nothing else.
function FoldLine({ draw }: { draw: (lit: boolean, hp: HoverProps) => ReactNode }) {
  const [lit, hp] = useHover();
  return draw(lit, hp) as ReturnType<typeof h>;
}
// The conversation's `↓` / `↓ new`: painted over the list's bottom-right corner, a
// click on it (flowtty's `onClick` on its own box, taken before any key handler, so
// the row under it never hears the press) brings the list to its end. Chrome: a drag
// never copies it. Underlined under the pointer as a fold line is, with hover on.
function JumpControl({ label, hover, onClick, ground, color }: { label: string; hover: boolean; onClick: () => void; ground?: string; color?: string }) {
  const box = { position: 'absolute' as const, bottom: 0, right: 0, flexDirection: 'row' as const, backgroundColor: ground, selectable: false, onClick };
  return hover ? h(HoveredJump, { box, label, color }) : h(Box, box, h(Text, { bold: true, color }, ` ${label} `));
}
function HoveredJump({ box, label, color }: { box: Record<string, unknown>; label: string; color?: string }) {
  const [lit, hp] = useHover();
  return h(Box, { ...box, ...hp }, h(Text, { bold: true, color }, ' '), h(Text, { bold: true, color, underline: lit }, label), h(Text, null, ' '));
}

// ─── The conversation: a scroll box, anchored to its bottom ───────────────────
// flowtty's <ScrollBox> takes whatever height the column leaves and follows new
// rows until the person scrolls up — or a long answer's first row reaches the top,
// where the list stops it (below); PgUp/PgDn and the wheel are its own. Before
// 1.0.0-alpha.7 this view added up the heights of everything around the messages
// (error, status, plan, queue, input field, question block, the gaps between them)
// to know how many rows fit, and sliced the list by hand — every block added to the
// chat was one more term to forget, and twice was.
// Below this many rows the conversation keeps every row for itself.
const MIN_ROWS_TO_PIN = 4;
// Two rows are one when every field is the same one. A rebuilt list hands each row as
// its own object (it carries the message it came from), while the fields are the row
// cache's own references — a spread copies references, not values — so equal fields are
// the same layout of the same message and its draw can be skipped.
function sameRow(a: ChatRow, b: ChatRow): boolean {
  if (a === b) return true;
  const ka = Object.keys(a) as (keyof ChatRow)[];
  return ka.length === Object.keys(b).length && ka.every((k) => Object.is(a[k], b[k]));
}
// A row of the conversation, drawn again only when the row itself, its place or the
// renderer changed: a keystroke, a wheel step or a new message leaves every row already
// in view alone. `sameRow` is the comparison — over the fields and their place, never
// over the row object's identity (`spans`, `runs` hold still with the cache).
const ChatRowItem = memo(function ChatRowItem({ row, i, draw }: { row: ChatRow; i: number; draw: (row: ChatRow, i: number) => ReactNode }) {
  return draw(row, i) as ReturnType<typeof h>;
}, (a, b) => a.i === b.i && a.draw === b.draw && sameRow(a.row, b.row));
const chatRowKey = (_row: ChatRow, i: number) => `chat-${i}`;
// The watched child's rows are their own list: the same key rule, apart from the
// conversation's rows.
const watchRowKey = (_row: ChatRow, i: number) => `watch-${i}`;
// The conversation's list, rendered again only when a prop changed — its own scroll
// state aside. A keystroke in the field changes none of them (`ChatMessages` keeps the
// rows, the renderer, the callbacks and the pin the same objects), so typing never
// touches the list.
const ChatList = memo(ScrollList<ChatRow>) as unknown as typeof ScrollList<ChatRow>;
// The same object back while every value in it is the same — for a table rebuilt on
// every render of its owner with the same functions in it.
function useShallowStable<T extends object>(value: T): T {
  const kept = useRef(value);
  const a = kept.current as Record<string, unknown>;
  const b = value as Record<string, unknown>;
  const ka = Object.keys(a);
  if (a !== b && (ka.length !== Object.keys(b).length || ka.some((k) => a[k] !== b[k]))) kept.current = value;
  return kept.current;
}
// Where a bottom-anchored list sits on the terminal and how far it is scrolled — the
// protocol both lists speak to their owner, the conversation's and a watched child's
// alike: `onViewport` reports the rect and the scroll so a click can be turned into the
// row under it, and `scrollTo` names a row to put at the top once the rows have changed
// (the nonce makes a repeat ask again). The box counts its offset from the bottom. The
// callbacks are the same functions for the list's life and read the latest render's
// refs, so a render that changes none of these never re-renders the list.
function useListGeometry(box: { current: ScrollBoxHandle | null }, onViewport?: (v: Viewport) => void, scrollTo?: { row: number; n: number; pin?: boolean } | null, rules?: {
  // Whether a pinned row is painted over the list's top row as it stands.
  pinned?: () => boolean;
  // What the list's own state reads from a fresh measure, before any ask is carried
  // out (the conversation's `view`, which the pin is decided from).
  observe?: (x: ScrollMetrics) => void;
  // The list's own rule for the measure once no ask is waiting — the conversation's
  // first line of a long answer. True means the rule took the measure with a scroll of
  // its own, so no viewport is told.
  measure?: (x: ScrollMetrics) => boolean | void;
  // What the list reports when its rect on the terminal changed (the conversation's
  // view is the source of the scroll it names).
  layout?: (tell: (scrollTop: number, atEnd: boolean) => void) => void;
}) {
  // The ask that has not been carried out yet, and the last one that was: a ref, so
  // asking again costs no render and a repaint never repeats an old ask.
  const wanted = useRef<{ row: number; n: number; pin?: boolean } | null>(null);
  const done = useRef(-1);
  if (scrollTo && scrollTo.n !== done.current) wanted.current = scrollTo;
  // Where the list sits on the terminal and how far it is scrolled, in the coordinates
  // a mouse key is reported in.
  const rect = useRef<{ top: number; height: number; left: number; width: number } | null>(null);
  const metrics = useRef<ScrollMetrics | null>(null);
  const tell = (scrollTop: number, atEnd: boolean) => {
    const r = rect.current;
    if (r) onViewport?.({ ...r, scrollTop, pinned: rules?.pinned?.() ?? false, atEnd });
  };
  // The ask turned into an offset the box understands (it counts from the bottom): a
  // block opened to its top (`pin`) lands its own first row under the pin, a restored
  // screen position wants the literal row.
  const carry = (x: ScrollMetrics, want: { row: number; n: number; pin?: boolean }) => {
    done.current = want.n;
    const lead = x.viewportHeight >= MIN_ROWS_TO_PIN ? 1 : 0;
    box.current?.scrollTo(Math.max(0, x.maxScrollTop - (want.row - (want.pin ? lead : 0))));
  };
  const latest = useRef({
    see: (_x: ScrollMetrics) => {},
    layout: (_r: { top: number; height: number; left: number; width: number }) => {},
  });
  latest.current = {
    see: (x) => {
      metrics.current = x;
      rules?.observe?.(x);
      // The metrics are fresh HERE — the box has just measured the rows a fold added or
      // took away — so this is where an ask is turned into an offset the box
      // understands without guessing at the new height.
      const want = wanted.current;
      if (want) { wanted.current = null; carry(x, want); return; }
      if (rules?.measure?.(x)) return;
      tell(x.scrollTop, x.scrollTop >= x.maxScrollTop);
    },
    layout: (r) => {
      const had = rect.current;
      if (had && had.top === r.top && had.height === r.height && had.left === r.left && had.width === r.width) return;
      rect.current = { top: r.top, height: r.height, left: r.left, width: r.width };
      if (rules?.layout) { rules.layout(tell); return; }
      const x = metrics.current;
      if (x) tell(x.scrollTop, x.scrollTop >= x.maxScrollTop);
    },
  };
  const onScroll = useCallback((_o: number, x: ScrollMetrics) => latest.current.see(x), []);
  const onMetrics = useCallback((x: ScrollMetrics) => latest.current.see(x), []);
  const onLayout = useCallback((r: { top: number; height: number; left: number; width: number }) => latest.current.layout(r), []);
  // An ask whose rows did not change the list's geometry (a conversation taken back at
  // a place, its rows already counted): no measure follows the render, so the ask is
  // carried here from the last one. A measure that does come consumes it in `see`.
  useEffect(() => {
    const want = wanted.current;
    const x = metrics.current;
    if (!want || !x) return;
    wanted.current = null;
    carry(x, want);
  }, [scrollTo]);
  const jumpToEnd = useCallback(() => { box.current?.scrollToEnd(); }, []);
  return { onScroll, onMetrics, onLayout, jumpToEnd, tell, metrics };
}

function ChatMessages({ messages, rowOpts, palette: m, errorColor, onViewport, scrollTo, keysActive = true, wheel, toEnd, hidden = false, streaming = false, hover = false }: {
  messages: ChatMsg[];
  // The backend reports hover: a fold line is underlined under the pointer.
  hover?: boolean;
  // Not drawn, and still mounted: the pager stands in its place, and the list keeps
  // its scroll for when the pager closes.
  hidden?: boolean;
  // A turn is being written: the answer it brings is the one a long answer's first
  // row stops the list for.
  streaming?: boolean;
  // Whether PgUp/PgDn (and the wheel) reach the list through its own input: not while a
  // docked chat has given the keyboard to the plugin — those keys are the plugin's then.
  keysActive?: boolean;
  // Filled with a function that scrolls the list by a wheel step, for the chat's own
  // handler to call with the wheel over the list while the list does not hear it.
  // `count` is the number of notches the step stands for (default 1).
  wheel?: { current: ((up: boolean, count?: number) => void) | null };
  // Filled with a function that brings the list to the conversation's end — the chat's
  // `toEnd` key; the `↓` control over the list does the same on a click.
  toEnd?: { current: (() => void) | null };
  rowOpts: RowOpts;
  palette: Record<string, string | undefined>;
  errorColor?: string;
  // Where the conversation is on the screen and how far it is scrolled, so the owner
  // of the state can work out which ROW a click landed on. A callback, not a read of
  // the render: the view reports its geometry, the chat does the arithmetic.
  onViewport?: (v: Viewport) => void;
  // A row the list should be scrolled to once the rows have changed — how a block
  // that opens puts its first row under the pinned question (`pin`, so a reader
  // never starts on a row the pin covers), and how one that closes leaves the eye on
  // the line it was on (no `pin`: that row IS the literal scrollTop wanted, whether
  // or not the pin covers it — anchoring to a screen position, not to what is read).
  // The nonce is what makes a repeat ask again.
  scrollTo?: { row: number; n: number; pin?: boolean } | null;
}) {
  const { wrap, viewLines, notes } = rowOpts;
  const box = useRef<ScrollBoxHandle>(null);
  const [view, setView] = useState<{ top: number; height: number; atEnd: boolean } | null>(null);
  // Whether the list was resting at the end with the answer's first row in view when
  // it last measured; false until it has measured once.
  const following = useRef(false);
  const answerRow = useRef(-1);
  // The message whose turn this list saw being written.
  const turn = useRef<ChatMsg | null>(null);
  const pinnedRef = useRef(false);
  const { metrics, jumpToEnd, tell, onScroll, onMetrics, onLayout } = useListGeometry(box, onViewport, scrollTo, {
    pinned: () => pinnedRef.current,
    observe: (x) => {
      const end = x.scrollTop >= x.maxScrollTop;
      setView((v) => (v && v.top === x.scrollTop && v.height === x.viewportHeight && v.atEnd === end ? v : { top: x.scrollTop, height: x.viewportHeight, atEnd: end }));
    },
    // A long answer is read from its first line: the list follows it only while that
    // line stays in view (under the pinned question). The moment the rows arriving at
    // the end would carry it past the top, the list stops with it as the top row, and
    // the rest grows below. Only that crossing stops it — the list was following, the
    // line was in view — so a person who scrolled away is left where they are, one
    // who comes back to the end past that line is followed from there, and a list
    // mounted anew only looks first. A row a pin would cover sits one row down
    // (`lead`), the same row the ask above leaves for it.
    measure: (x) => {
      const lead = x.viewportHeight >= MIN_ROWS_TO_PIN ? 1 : 0;
      const atEnd = x.scrollTop >= x.maxScrollTop;
      const answer = answerRow.current;
      if (following.current && atEnd && answer >= 0 && answer < x.scrollTop + lead) {
        following.current = false;
        box.current?.scrollTo(Math.max(0, x.maxScrollTop - (answer - lead)));
        return true;
      }
      following.current = atEnd && (answer < 0 || answer >= x.scrollTop + lead);
      return false;
    },
    layout: (report) => report(view?.top ?? 0, view === null),
  });
  if (toEnd) toEnd.current = jumpToEnd;
  if (wheel) {
    wheel.current = (up: boolean, count = 1) => {
      const x = metrics.current;
      if (!x) return;
      // The box counts its offset from the bottom (it is anchored there). A flick's
      // key carries the run length as `count` — the same wheel step ScrollBox takes
      // on its own, one notch scrolling 3 rows.
      const top = Math.max(0, Math.min(x.maxScrollTop, x.scrollTop + (up ? -3 : 3) * count));
      box.current?.scrollTo(x.maxScrollTop - top);
    };
  }
  // A message the person sends brings the view back to the bottom, wherever they had
  // scrolled to: they want to see the answer to what they just asked. Rows appearing
  // ABOVE the view — a block opening — is not that, and must never trip it.
  const asked = messages.reduce((n, x) => n + (x.role === 'user' || x.role === 'shell' ? 1 : 0), 0);
  useEffect(() => { box.current?.scrollToEnd(); }, [asked]);

  // What the rows are built from, kept the same object across a render that changed
  // none of it — a keystroke in the field below re-renders this list, and a fresh
  // `items` or `renderItem` would re-render every row in view (`ChatRowItem` above is
  // memoized on them). The rows read the clock only for the whole seconds of a view
  // still running (a finished view's time is in its data; the live marks read
  // `ChatClock`), so they are built again when one of those seconds turns, not on
  // every render while something is live.
  const liveSeconds = messages.flatMap((x) => (Array.isArray(x.views) ? (x.views as ViewRecord[]) : []))
    .filter((v) => v.phase === 'live').map((v) => Math.floor((rowOpts.now - v.startedAt) / 1000)).join(',');
  const paletteKey = Object.values(m).join(',');
  const rowPaletteKey = Object.values(rowOpts.palette).join(',');
  const renderers = useShallowStable(rowOpts.renderers);
  // Read when a view fails to draw, never a reason to build the rows again.
  const onViewFailRef = useRef(rowOpts.onViewFail);
  onViewFailRef.current = rowOpts.onViewFail;
  const rows = useMemo(
    () => chatRows(messages, { ...rowOpts, renderers, onViewFail: (kind, why) => onViewFailRef.current?.(kind, why) }),
    // The palette by its values: the theme object is updated in place. A renderer's
    // late answer bumps `viewRevision()` (views.ts) and changes nothing else.
    [messages, wrap, rowOpts.folds, viewLines, notes, rowOpts.detailsKey, renderers, liveSeconds, rowPaletteKey, new Date(rowOpts.now).toDateString(), viewRevision()],
  );
  // The first row of the answer to what the person last sent: the round streaming now,
  // else the answer's own first row. Only for a turn this list saw being written — a
  // whole answer can arrive in the very render that ends its turn, while a session
  // opened or resumed is no answer arriving — and only while that answer is the last
  // message: a background result landing under it is not the answer growing. Never a
  // row from before the turn's question — the person's last message (a question, a
  // `!command`) or a landed result's `bg` row, which is what a follow-up turn's
  // question is — so a command's output never stops on an older answer and a
  // follow-up turn never stops above the result it follows. The steps and the trail
  // of the turn above it scroll away with the question.
  let sent: ChatMsg | null = null;
  for (let mi = messages.length - 1; mi >= 0 && !sent; mi--) if (messages[mi]!.role === 'user' || messages[mi]!.role === 'shell') sent = messages[mi]!;
  if (streaming) turn.current = sent;
  answerRow.current = -1;
  if (sent && turn.current === sent && messages.at(-1)?.role === 'assistant') {
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i]!;
      if ((r.role === 'user' || r.role === 'shell' || r.role === 'bg') && r.first) break;
      if (r.liveMark || (r.role === 'assistant' && r.first && !r.limit)) { answerRow.current = i; break; }
    }
  }
  // The question pinned over the box's top row is the one the visible rows are: the
  // newest `❯` question whose topic owns the rows on screen, or nothing (`pinRow`)
  // — its own rule, which the click path reads the same way through `Viewport.pinned`.
  const pinKey = view ? pinRow(rows, view.top) : -1;
  const pinFace = pinKey < 0 ? null : rows[pinKey]!;
  // The pin is one row: a question typed over several lines is shown on one there,
  // with every whitespace and control character (NEL among them) folded to one space,
  // as a label is.
  const pinText = !pinFace ? '' : String(messages[pinFace.n!]?.content ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  // Pinned over the box's top row while the question's own rows are scrolled out of
  // view — but only while the conversation has rows to spare: on a short screen the pin
  // would cover the one row the newest answer has. A row at the top that captions
  // itself takes no pin over it (`pinRow`'s guard).
  const pinned = !!view && view.height >= MIN_ROWS_TO_PIN && pinKey >= 0;
  // The pin is painted OVER the box's top row, so a click there lands on the pin and
  // not on the row under it — what the chat is told, so it leaves that row alone. A
  // report from `see` or `layout` carries the pin as it stood at the last render, so a
  // change of it is told again right here: a click just after a scroll that flipped the
  // pin answers the pin as it is painted.
  if (pinnedRef.current !== pinned) {
    pinnedRef.current = pinned;
    tell(view?.top ?? 0, view?.atEnd ?? true);
  }

  // One renderer while nothing it draws with changes, so a row in view whose data did
  // not change is not drawn again (`ChatRowItem`).
  const draw = useMemo(
    () => chatRowRenderer({ palette: m, errorColor, wrap, detailsKey: rowOpts.detailsKey, hover }),
    // The palette by its values.
    [paletteKey, errorColor, wrap, rowOpts.detailsKey, hover],
  );
  const renderRow = useCallback((row: ChatRow, i: number) => h(ChatRowItem, { row, i, draw }), [draw]);

  // An absolute child of a scroll box is an overlay: it stays put while the rows move
  // under it, so pinning does not shift what the person is reading. Needs flowtty
  // ≥ 1.0.0-alpha.9 — before it an overlay vanished under a padded ancestor (this
  // modal has padding).
  const stickyHead = pinned ? headClusters(pinText, 60) : '';
  const stickyText = pinned ? (stickyHead !== pinText ? `${stickyHead}…` : pinText || '…') : null;
  // The pin's face is the marker of the row it names (`markerFace`, the row's own
  // shape: quiet as dim `❯ `, else bold) on the person's ground — a `hostAsk` pins on
  // its dim face.
  const pinQuiet = !!pinFace?.quiet;
  const sticky = useMemo(() => stickyText === null ? null
    // Painted over the rows, so a drag would pick it up in place of the row under it.
    : h(Box, { key: 'chat-sticky', position: 'absolute', top: 0, left: 0, width: '100%', flexDirection: 'row', backgroundColor: m.userBg ?? m.bg, selectable: false },
        markerFace({ quiet: pinQuiet }, m),
        h(Text, { dim: true, wrap: 'truncate' }, stickyText)),
  // The palette by its values.
  [stickyText, pinQuiet, m.userBg ?? m.bg, m.accent]);
  // Away from the end — scrolled up, or a long answer resting at its first line — a
  // control at the bottom-right corner brings the list back there: `↓`, or `↓ new`
  // once something arrived since the list left the end (a message, or more of the one
  // being written). A click on it or the `toEnd` key jumps; at the end it is gone.
  // Where the list left the end is kept while the pager hides it, so what arrived under
  // the pager is `new` once Esc brings the list back.
  const away = !!view && !view.atEnd;
  const leftAt = useRef<{ n: number; last: ChatMsg | undefined } | null>(null);
  if (!away) leftAt.current = null;
  else if (!leftAt.current) leftAt.current = { n: messages.length, last: messages.at(-1) };
  const fresh = away && (messages.length !== leftAt.current!.n || messages.at(-1) !== leftAt.current!.last);
  const shown = away && !hidden;
  const jump = useMemo(() => !shown ? null
    : h(JumpControl, { key: 'chat-jump', label: fresh ? '↓ new' : '↓', hover, onClick: jumpToEnd, ground: m.userBg ?? m.bg, color: fresh ? m.accent : undefined }),
  // The palette by its values.
  [shown, fresh, hover, jumpToEnd, m.userBg ?? m.bg, m.accent]);
  // The list's overlays as ONE child that stays the same object while neither changes,
  // so a keystroke still leaves the list's props as they were.
  const overlays = useMemo(() => (sticky || jump ? h(Fragment, null, sticky, jump) : null), [sticky, jump]);
  // The list's callbacks and renderer are the same objects for the list's life: with
  // its props unchanged the list is not rendered again at all (`ChatList`).
  const scroll = {
    ref: box, anchor: 'bottom' as const, isActive: keysActive, ...(hidden ? { display: 'none' as const } : {}), flexGrow: 1, flexShrink: 1, flexDirection: 'column' as const,
    onScroll, onMetrics, onLayout,
  };
  // Nothing said yet: the box holds the invitation instead of rows.
  if (!rows.length) {
    return h(ScrollBox, scroll,
      h(Text, { dim: true, selectable: false }, `Ask anything. ${CAP.enter} sends, ${SHIFT_ENTER} or ${ALT_ENTER} starts a new line, / opens the commands, !command runs one in the shell.`));
  }
  // Every chat row is exactly ONE terminal line (the pin's arithmetic relies on it),
  // which is what lets the list lay out only the rows in view: the content is exactly
  // as tall as the conversation, so anchoring, the scrollbar and the metrics the pin
  // reads stay exact. Laying out every row of a long conversation on every keystroke
  // was what made typing slower the longer the chat got.
  // The clock of this render reaches the live marks alone (`ChatClock`).
  return h(ChatClock.Provider, { value: rowOpts.now }, h(ChatList, {
    ...scroll,
    items: rows,
    // Rows are rebuilt (and cached) per message; a row's place in the conversation is
    // what identifies it, as it did when every row was a child with a `chat-i` key.
    keyOf: chatRowKey,
    rowHeight: 1,
    renderItem: renderRow,
  }, overlays));
}

// ─── The watched child's list ─────────────────────────────────────────────────
// The watched child's rows, sitting in the conversation's place while a child is
// watched: its own scroll, its own folds. It reports its geometry (`onViewport`) so the
// plugin turns a click into a row of the watch, and takes a row to put at the top once
// the rows have changed (`scrollTo`) — a block that opens lands on its first row.
function WatchList({ view, palette: m, errorColor, wrap, detailsKey, hover, isActive, now }: {
  view: WatchView;
  palette: Record<string, string | undefined>;
  errorColor?: string;
  wrap: number;
  detailsKey: string;
  hover: boolean;
  isActive: boolean;
  now: number;
}) {
  const box = useRef<ScrollBoxHandle>(null);
  const { onScroll, onMetrics, onLayout, jumpToEnd } = useListGeometry(box, view.onViewport, view.scrollTo);
  if (view.toEnd) view.toEnd.current = jumpToEnd;
  // One renderer while nothing it draws with changes, as in the conversation's list.
  const paletteKey = Object.values(m).join(',');
  const draw = useMemo(
    () => chatRowRenderer({ palette: m, errorColor, wrap, detailsKey, hover }),
    // The palette by its values.
    [paletteKey, errorColor, wrap, detailsKey, hover],
  );
  const renderRow = useCallback((row: ChatRow, i: number) => h(ChatRowItem, { row, i, draw }), [draw]);
  return h(ChatClock.Provider, { value: now }, h(ChatList, {
    ref: box, anchor: 'bottom', isActive, flexGrow: 1, flexShrink: 1, flexDirection: 'column',
    onScroll, onMetrics, onLayout,
    items: view.rows, rowHeight: 1, scrollbar: true,
    keyOf: watchRowKey,
    renderItem: renderRow,
  }));
}

// ─── The pager ────────────────────────────────────────────────────────────────
// A background shell's kept output is read here: that output alone, with a scroll of
// its own, drawn in the conversation's place inside
// the chat's own frame — so it is the same wherever the chat is, and a docked
// chat's pager leaves the plugin's screen beside it in view. The chat's title names
// the shell, the pager's keys take the hint row, and the field is not drawn while it
// is up. It draws the block's rows with the conversation's own renderer, so a drag
// copies the text and leaves the gutter and the bars. It is a reader: the chat's key
// handler swallows every key while it is up and Esc brings the conversation back as
// it was left — the conversation's list stays mounted under it, hidden. A chat block
// opens where it is and never enters here: the row that leads in is the shell's, in
// the work strip or `/status`.
export interface PagerView {
  rows: ChatRow[];
  title: string;
}

// A watched child (ask-children-spec.md (watching a child)): its rows in the conversation's place, the
// labels from the session's child down to it for the frame title, `state` what it does
// (the hint row's left text), `ended` whether it has ended, `ask` the stop question that
// takes the left text's place (null — none). `request` is the y/n of the node or of one
// below it, drawn as the confirm block at the bottom; `notice` is one line above the hint
// row (a y/n that waits elsewhere, or one whose block has no room); `asked` is whether the
// node's own subtree has a y/n parked, which keeps `x stop` out of the hint. `toEnd` is
// filled with the jump to the rows' end, for the End key. `question` is a question to the
// person from the node or one below it, drawn as the `ask_user` block at the bottom (it
// takes `request`'s place; the watch has no field).
export interface WatchView {
  path: string[];
  rows: ChatRow[];
  state: string;
  ended: boolean;
  working?: boolean;
  ask: string | null;
  request?: ConfirmAsk | null;
  question?: AskState | null;
  notice?: string | null;
  asked?: boolean;
  toEnd?: { current: (() => void) | null };
  // Where the watched rows are on the screen and how far the list is scrolled, so the
  // plugin turns a click into a row of the watch (`Viewport`). A callback, not a read
  // of the render: the view reports its geometry, the plugin does the arithmetic.
  onViewport?: (v: Viewport) => void;
  // A row the watch's list puts at the top once its rows have changed — how a block
  // that opens lands on its first row. The nonce is what makes a repeat ask again.
  scrollTo?: { row: number; n: number } | null;
}

// A background shell's end as `jobEndText` writes it: the head (`sh-1 · <command> — exited 0
// after 41s`), then `(no output)` or `last N lines:` and a fence around them. The head,
// how many output lines the text holds, and whether the job did not exit 0 (a non-zero
// code, a kill, a program that would not start). Null for any other background text.
export function jobEndParts(text: string, total?: number): { head: string; lines: string; failed: boolean } | null {
  if (!/^sh-\d+ · /.test(text)) return null;
  const [head = '', ...rest] = text.split('\n');
  const how = /^.* — (exited(?: (\d+))?|killed \(|could not start: )/.exec(head);
  if (!how) return null;
  const body = rest[0]?.startsWith('last ') ? rest.slice(1) : [];
  const out = body.length >= 2 && body[0]!.startsWith('```') && body.at(-1)!.startsWith('```') ? body.slice(1, -1) : [];
  // The job's own total when the message carries it; else the tail's count, `20+` at the cap.
  const lines = total != null ? String(total) : out.length >= END_LINES ? `${out.length}+` : String(out.length);
  return { head, lines, failed: how[1] !== 'exited 0' };
}

// What the pager's title says: a command's own line, else what the block is.
export function pagerTitle(rows: readonly ChatRow[], id: string): string {
  // A record of a levelled stretch names itself: the kind of block its line stands for.
  const record = rows.find((r) => r.record?.id === id)?.record;
  if (record) return record.kind === 'thought' ? 'thought' : record.kind === 'tool' ? 'tool call' : 'output';
  const kind = id.split(':')[1];
  if (kind === 'view') return (rows[0]?.spans ?? []).map((sp) => String(sp.text ?? '')).join('').trim() || 'output';
  if (kind === 'tools') {
    const n = rows[0]?.runs?.length ?? 0;
    return `${n} tool call${n === 1 ? '' : 's'}`;
  }
  // A thought names itself: the header's own label (`thought`, `thinking`, or the
  // title it carries), so the pager reads as the row that opened it.
  if (kind === 'thinking' || kind === 'reasoning') return String(rows[0]?.label ?? '').trim() || 'thinking';
  if (kind === 'job') return (rows[0]?.spans ?? []).map((sp) => String(sp.text ?? '')).join('').trim() || 'output';
  return kind === 'summary' ? 'summary' : 'output';
}

// ─── Chat modal (pure render) ──────────────────────────────────────────────────
// The wide chat: nearly all the terminal width (with an inset from the frame), so
// markdown answers unroll to the width. The conversation is <ChatMessages> above — a
// scroll box that takes the rows the rest of the column leaves; under it sit the
// error, the status line, the plan, the queue line and the field (or the question /
// y-n block that replaces it). Palette: theme.chat.
// The item the plan is at: the first in progress, else the first pending, else the
// last (all done).
const planFocus = (list: PlanItem[]): number => {
  const at = list.findIndex((t) => t.status === 'in_progress');
  if (at >= 0) return at;
  const next = list.findIndex((t) => t.status === 'pending');
  return next >= 0 ? next : list.length - 1;
};
// What the plan block shows: the plan in its own order, done items in place. A plan
// longer than MAX_VISIBLE_PLAN shows that many consecutive items — the one it is at,
// with one before it for context — and a summary line: how many are left out, and how
// many of all are done.
function planView(list: PlanItem[]): { shown: PlanItem[]; summary: string } {
  if (list.length <= MAX_VISIBLE_PLAN) return { shown: list, summary: '' };
  const from = Math.max(0, Math.min(planFocus(list) - 1, list.length - MAX_VISIBLE_PLAN));
  const shown = list.slice(from, from + MAX_VISIBLE_PLAN);
  const done = list.filter((t) => t.status === 'done').length;
  return { shown, summary: `+${list.length - shown.length} more · ${done}/${list.length} done` };
}
// The promise rows the plan block draws, and how many fold into a count.
const promiseRows = (promises: readonly PlanPromise[]) => promises.slice(0, MAX_VISIBLE_PROMISES);
const promiseRest = (promises: readonly PlanPromise[]) => Math.max(0, promises.length - MAX_VISIBLE_PROMISES);
// What the one-row fallback adds after the item: the first promise's source, and how
// many more promise rows the whole block would draw.
const promiseSuffix = (promises: readonly PlanPromise[]) =>
  promises.length ? ` · ◇ ${promises[0]!.source}${promises.length > 1 ? ` +${promises.length - 1}` : ''}` : '';
// How many rows the whole plan block takes: its `▾ plan` head, the items shown, the
// summary line and the promise rows with their count.
const planBlockRows = (plan: { shown: PlanItem[]; summary: string; promises?: readonly PlanPromise[] }) => {
  const promises = plan.promises ?? [];
  const shown = promiseRows(promises).length;
  return plan.shown.length || plan.summary || shown ? 1 + plan.shown.length + (plan.summary ? 1 : 0) + shown + (promiseRest(promises) ? 1 : 0) : 0;
};
// The plan on ONE row, for a chat with too few rows for the whole block: `plan ·` and
// the item it is at — the one in progress, else the first pending — with its checkbox,
// and the first unassigned promise after it.
export function planLine(list: PlanItem[], promises: readonly PlanPromise[] = []): { head: string; marker: { text: string; color?: string }; text: string; inProgress: boolean } {
  const suffix = promiseSuffix(promises);
  const at = planFocus(list);
  const t = list[at];
  // No items is not "all done": nothing was done, the line owns up to that and lets the
  // promise suffix name what remains.
  if (!t) return { head: 'plan · ', marker: todoMarker('pending'), text: `no items${suffix}`, inProgress: false };
  if (t.status === 'done') return { head: 'plan · ', marker: todoMarker('done'), text: `all done${suffix}`, inProgress: false };
  return { head: 'plan · ', marker: todoMarker(t.status), text: `${t.text}${suffix}`, inProgress: t.status === 'in_progress' };
}
// How the plan is drawn in a chat column of `rows` rows, `others` of which everything but
// the conversation and the plan takes (the gaps between those pieces included). The
// field never gives up a row and the conversation keeps at least one, so the plan is
// what gives way: whole when it fits, ONE row when that fits, else not drawn at all.
export function planFit(rows: number, others: number, full: number): 'full' | 'line' | 'none' {
  if (full === 0) return 'none';
  // The conversation's row and the gap the plan brings with it.
  const room = rows - others - 1 - 1;
  return full <= room ? 'full' : room >= 1 ? 'line' : 'none';
}

// The box's height in a `height`-row area: the whole area when it fills one (the
// chat's), else the 82% window a host modal opens.
export function chatBoxHeight(height: number, fullscreen: boolean): number {
  return fullscreen ? height : Math.min(Math.floor(height * 0.82), height - 4);
}

// The bottom strip's rows: a sheet INSIDE the chat's own box, in the field strip's place.
// The box's border (2), its top padding (1) and the gap above the sheet (1) are the
// chat's own; what is left of the box, up to STRIP_ROWS, is the sheet's. `boxH` is the
// box the sheet is measured in — the chat's own, less the rows that stand above the
// sheet in the chat's column (`stripFootRows`). A short list draws a short sheet. The
// list shrinks first; the tabs and the rule under them go together before the list could
// fall under two rows; the hint row stays unless the box has not even one row for it.
export const STRIP_ROWS = 12;
export function stripSheetRows(boxH: number, tabs: number, rows: number): { tabs: boolean; rule: boolean; listRows: number; hint: boolean; height: number } {
  const avail = Math.min(STRIP_ROWS, Math.max(0, boxH - 4));
  const want = Math.max(1, rows);
  const hint = avail >= 1 ? 1 : 0;
  const keepTabs = tabs > 0 && avail - hint - 2 >= Math.min(2, want);
  const chrome = (keepTabs ? 2 : 0) + hint;
  const cap = STRIP_ROWS - (keepTabs ? 3 : 2);
  const listRows = Math.min(want, cap, Math.max(0, avail - chrome));
  return { tabs: keepTabs, rule: keepTabs, listRows, hint: hint === 1, height: chrome + listRows };
}

// The rows the watch's own block stands above a bottom-look sheet (`watch-foot` in
// `renderChatModal`): its ask or y/n block, the gap under that block, its notice line and
// its state row. 0 with no watch.
export function watchFootRows(watch: WatchView | null, confirmAsk: ReturnType<typeof confirmView> | null, wrap: number): number {
  if (!watch) return 0;
  const head = watch.question ? askBlockRows(watch.question, wrap) : confirmAsk ? confirmBlockRows(confirmAsk, wrap) : 0;
  return (head ? head + 1 : 0) + (watch.notice ? 1 : 0) + 1;
}

// The rows a bottom-look sheet gives up to what stands above it inside the chat's column:
// the pager's hint row, or the watch's block (`watchFootRows`). `chatRoom` measures the
// sheet on the box less these rows and `renderChatModal` hands the sheet the same box, so
// the measure and the draw cannot disagree.
export function stripFootRows({ pager, watch, confirmAsk, wrap }: { pager: PagerView | null; watch: WatchView | null; confirmAsk: ReturnType<typeof confirmView> | null; wrap: number }): number {
  return (pager ? 1 : 0) + watchFootRows(watch, confirmAsk, wrap);
}

// One row of the chat's sticky head strip: a screen the plugins report on screen, or
// one detail (the model, the project, the shell, the project's instructions, memory).
export interface ChatHeadDetail { label: string; value: string }
export interface ChatHeadScreen {
  label: string;
  current?: boolean;
  focus?: { screen: string; params?: Record<string, unknown> };
}
export interface ChatHead {
  where: string;
  open: boolean;
  details: ChatHeadDetail[];
  screens: ChatHeadScreen[];
  // The `on screen` row the keyboard cursor is on (↑/↓ while the strip is open), or
  // absent — a click still reaches every focusable row.
  cursor?: number;
}
// How the strip is laid out in a box of `boxH` rows with `besides` taken by the rest
// of the column. `rows` is what the transcript gives up; when the box is too short for
// the open strip to leave the conversation a few rows, the screens list is capped and,
// failing that, the strip stays closed.
export interface HeadStripLayout { rows: number; open: boolean; screens: ChatHeadScreen[] }
const HEAD_MIN_TRANSCRIPT_ROWS = 3;
export function headStripLayout(head: ChatHead | null | undefined, boxH: number, besides: number): HeadStripLayout {
  if (!head || head.where === '') return { rows: 0, open: false, screens: [] };
  // A blank row under the strip keeps it off the conversation under it, folded or not.
  if (!head.open) return { rows: 2, open: false, screens: [] };
  const room = boxH - 3 - besides;
  const allowance = room - HEAD_MIN_TRANSCRIPT_ROWS;
  // Where the session is, the details, and the blank row under them. The on-screen group
  // is its heading plus one row per screen, and is drawn only when there is a screen to
  // list — an empty group says nothing and costs a row.
  const fixed = 1 + head.details.length + 1;
  const groupHeading = head.screens.length > 0 ? 1 : 0;
  const cap = Math.max(0, allowance - fixed - groupHeading);
  const screens = head.screens.slice(0, Math.min(head.screens.length, cap));
  const rows = fixed + (screens.length ? 1 + screens.length : 0);
  return rows <= allowance ? { rows, open: true, screens } : { rows: 2, open: false, screens: [] };
}

// What `renderChatModal` reads to measure its column; the chat's key handler passes the
// same values to `chatRoom` to learn what is drawn.
export interface ChatRoomInput {
  width: number;
  height: number;
  error?: string | null;
  // The quiet standing line of a lost brain (`BRAIN_GONE` / `BRAIN_REFUSED`): ONE row
  // above the field, in the strip, never a marker or a colour. It is cut to the width,
  // so it measures as one row and draws as one.
  standing?: string | null;
  // The sticky head strip at the top of the conversation column: where the session is,
  // its details and the screens the plugins report. Null or an empty `where` draws
  // nothing; the strip takes its rows from the conversation's own.
  head?: ChatHead | null;
  input: string;
  cursor?: number;
  queued?: QueuedData[];
  // The waiting inbox rows the strip draws under the queued ones (`InboxDrawn`), counted
  // the same way the render draws them — at most three rows and a count.
  inboxDrawn?: InboxDrawn[];
  pendingQuestion?: AskState | null;
  pendingConfirm?: ConfirmAsk | null;
  askNotice?: string | null;
  contextPanel?: ContextReading | null;
  contextCacheLine?: string;
  contextRecallLine?: string;
  todo?: PlanItem[] | null;
  // The open unassigned promises: the design sources no plan item carries, drawn under
  // the plan. A closed promise is the plan's audit trail and never reaches the view.
  promises?: PlanPromise[];
  pager?: PagerView | null;
  watch?: WatchView | null;
  picker?: PickerState | null;
  panel?: CommandPanelView | null;
  // `/diff`: the panel's data (null — closed). Where the split stands is measured from
  // the same numbers the render uses, so the keys cannot act on a panel that is not drawn.
  diffPanel?: DiffPanelView | null;
  // Only the completion list's height is read: its rows sit in the field's place.
  completion?: { list?: { height: number } | null } | null;
  // What each `[Image #N]` token in `input` stands for: the attachment panel under the
  // field names them (`attachPanelRows`). A token with no brief is skipped.
  imageBriefs?: ImageBrief[];
  // The panel is open — one row per file, each spelling its token as the field does;
  // closed it is one summary line naming every file.
  attachOpen?: boolean;
  // The panel toggle's drawn keycap, its `more` / `less` suffix; '' draws no suffix.
  attachKey?: string;
}

// The strip's rows, ONE COUNTER for every reader: one row per own queued message, one
// per authored queued message, and at most three `◆` rows for the waiting inbox items
// (the rest fold into the count row the last `◆` line carries). `chatRoom` measures
// with it and the App's panel sizing asks it with the snapshot's numbers — the measure
// and the draw cannot drift.
export const queueStripRows = (queued: readonly QueuedData[], inboxDrawn: readonly InboxDrawn[]): number =>
  (queued ? queued.filter((q) => !q.by).length + queued.filter((q) => !!q.by).length : 0) + Math.min(inboxDrawn?.length ?? 0, 3);

// The measures of the chat's column, in one place so what is drawn and what a key may
// act on cannot disagree. `besides` is everything in the column but the conversation and
// the plan — the error, the queue line, the field strip (the field's place, the strip's
// own empty row and the hint row under it) — each child with the gap above it (the
// frame's border and its top padding take 3 rows more); `planFull` is the rows of the
// whole plan block.
// `hidden`: a question, a y/n, `/context`, the pager, a watched child, the picker or a
// command panel takes the column.
export function chatRoom(p: ChatRoomInput) {
  const { width, height, error = null, standing = null, head = null, input, cursor = 0, queued = [], inboxDrawn = [], pendingQuestion = null, pendingConfirm = null, askNotice = null, contextPanel = null, contextCacheLine = '', contextRecallLine = '', todo = null, promises = [], pager = null, watch = null, picker = null, panel = null, completion = null, diffPanel = null, imageBriefs = [], attachOpen = false, attachKey = '' } = p;
  // The frame fills the area it is given — the panel, or the whole terminal.
  const boxW = width;
  const boxH = height;
  const wrap = chatWrapWidth(width);
  const fieldW = chatFieldWidth(width); // the prompt lives in the gutter
  const fieldRows = inputVisualRows(input, cursor, fieldW);
  const caretLi = Math.max(0, fieldRows.findIndex((r) => r.caret !== ''));
  const MAX_INPUT_LINES = 5;
  const visible = windowAround(fieldRows, caretLi, MAX_INPUT_LINES).items;
  // The conversation is a scroll box that takes what the column leaves, so the plan,
  // the queue line, the field and the question block (each `flexShrink: 0`) take their
  // own rows. Heights are added up for one thing only: whether the plan fits whole.
  // The todo plan block: in-progress items first, then pending, capped at
  // MAX_VISIBLE_PLAN active rows; done items are counted, not listed.
  // An open question takes the plan's room: the person is answering, not planning.
  const planList = (pendingQuestion ? [] : (todo ?? [])) as PlanItem[];
  const planPromises = pendingQuestion ? [] : promises;
  const { shown: planShown, summary: planSummary } = planView(planList);
  const confirmAsk = pendingConfirm ? confirmView(pendingConfirm, wrap) : watch?.request ? confirmView(watch.request, wrap) : null;
  // The attachment panel under the field: the files the `[Image #N]` tokens in the
  // draft name, rows pre-cut to the width the box draws them at. Computed here once —
  // the field's place reserves what these rows are, and the render draws the same.
  const attachRows = attachPanelRows(input, imageBriefs, { expanded: attachOpen, cap: attachKey, wrap: boxW - 4 });
  // What the field's place holds: the question, `/context`, the y/n, or the field and
  // its attachment panel.
  const fieldPlace = pendingQuestion
    ? askBlockRows(pendingQuestion, wrap)
    : watch?.question
    ? askBlockRows(watch.question, wrap)
    : contextPanel
    ? contextPanelRows(contextPanel, wrap, contextCacheLine, contextRecallLine)
    : confirmAsk
    ? confirmBlockRows(confirmAsk, wrap)
    : visible.length + (askNotice ? 1 : 0) + (completion?.list?.height ?? 0) + attachRows.length;
  // The strip's rows: the field's place, the strip's own gap row and the bottom row, all
  // under one gap from the column above. The render leaves the field's place `null` under
  // the pager and under a plain watch — the gap draws nothing then; the column's gap above
  // the strip is the one empty row there. The bottom row is the hint alone, or under a
  // watch its notice (when a request waits elsewhere) and the state row — exactly what
  // `renderChatModal` draws in the strip.
  const stripHolds = !(pager || (watch && !confirmAsk && !watch.question));
  const bottomRow = pager ? 1 : watch ? (watch.notice ? 2 : 1) : 1;
  // A bottom-look panel takes the field strip's place with its own sheet, measured the
  // same way it draws: its own rows, not the field's. What stands above the sheet inside
  // the chat's column takes its own rows off the box the sheet is measured in, so the
  // sheet's cap applies to what is left.
  const sheetPanel = panel?.look === 'bottom' && !pendingQuestion && !pendingConfirm ? panel : null;
  const stripFoot = sheetPanel ? stripFootRows({ pager, watch, confirmAsk, wrap }) : 0;
  const stripSheet = sheetPanel ? stripSheetRows(boxH - stripFoot, sheetPanel.tabs?.length ?? 0, sheetPanel.rows.length) : null;
  const fieldStrip = stripSheet ? stripSheet.height + stripFoot : stripHolds ? fieldPlace + 1 + bottomRow : bottomRow;
  // The error banner wraps: its rows are the rows the frame draws for it (the same
  // helper), so the room kept and the room used cannot disagree. The standing line is
  // cut to the width, never wrapped: it measures as the one row the strip draws. The
  // head strip is drawn inside the conversation's own column (chatColumn), at its top,
  // so it is not among the rows apart from it — the transcript gives it its rows — and
  // it is not in the strip (`stripRows` below reads past it). But the plan may not count
  // on those rows: the conversation keeps a row of its OWN below them, so the strip's
  // rows join the room the plan is measured against.
  // The strip's rows: one per own queued message and one per `◆` line the data block
  // draws — the shared counter below, the same lines the render draws, so the room kept
  // and the room used cannot disagree.
  const stripLines = queueStripRows(queued, inboxDrawn);
  const besides = [error ? errorBannerRows(error, boxW - 4).length : 0, standing ? 1 : 0, stripLines ? stripLines : 0, fieldStrip]
    .filter((n) => n > 0).reduce((a, n) => a + n + 1, 0);
  const headLayout = headStripLayout(head, boxH, besides);
  const planFull = planBlockRows({ shown: planShown, summary: planSummary, promises: planPromises });
  const hidden = !!(pager || watch || picker || panel || contextPanel || pendingQuestion || pendingConfirm);
  const planShape = planFit(boxH - 3, besides + headLayout.rows, planFull);
  // `/diff`'s split. The rows it may use are the content less the strip that stays full
  // width below it — the error, the hint row, the queue line and the field's place (each
  // with its gap), and the plan as it is drawn — less the one gap the split's own row
  // brings. `fieldRows: 0`: the field is in that strip, not the split's.
  const stripRows = besides + (planShape === 'full' ? planFull + 1 : planShape === 'line' ? 2 : 0);
  const split = diffPanel ? diffPanelLayout({ width: boxW - 4, height: Math.max(0, boxH - 3 - stripRows - 1), fieldRows: 0, minChatRows: 4 }) : null;
  return { boxW, boxH, wrap, fieldRows, visible, attachRows, planList, planShown, planSummary, planPromises, confirmAsk, fieldPlace, besides, headLayout, planFull, planShape, split, hidden };
}

export function renderChatModal({
  width,
  height,
  theme,
  messages,
  input,
  streaming,
  error,
  standing = null,
  head = null,
  subject,
  headKey = '',
  toolLabel = '',
  phase = 'writing',
  verb = '',
  folds = { open: false, except: new Set<string>() },
  detailsKey = '^o',
  forkKey = '',
  onViewport,
  scrollTo = null,
  cursor = 0,
  escArmed = false,
  armedHint = '',
  stoppable = true,
  bangLevel = 0,
  shellCwd = '',
  autoMode = 'ask',
  autoRun = false,
  autoHeld = false,
  scopeName,
  pendingConfirm = null,
  askNotice = null,
  pendingQuestion = null,
  queued = [],
  queueWaits = null,
  inboxDrawn = [],
  held = false,
  elapsed = 0,
  emptyNotice = '',
  continueOffer = false,
  toolCount = 0,
  turnTokens = 0,
  viewLines = VIEW_CAPS.folded,
  notes = 'step',
  viewRenderers = { console: renderConsole },
  now = Date.now(),
  onViewFail,
  completion = null,
  bgCount = 0,
  bgDoor = 0,
  bgWaiting = 0,
  btwPending = 0,
  waitingElsewhere = 0,
  unreadElsewhere = 0,
  contextBadge = '',
  contextWarn = false,
  contextPanel = null,
  contextCacheLine = '',
  contextRecallLine = '',
  todo = null,
  promises = [],
  docked = false,
  focused = true,
  wheel,
  toEnd,
  escWord = 'close',
  imageNumbers = [],
  imagesOn = false,
  imageBriefs = [],
  attachOpen = false,
  attachKey = '',
  pager = null,
  watch = null,
  picker = null,
  panel = null,
  diffPanel = null,
  diffBody,
  model,
  hover = false,
  onPickRow,
  sessionKey,
  keyHelp = false,
}: {
  // The backend reports hover: what a click acts on is underlined under the pointer.
  hover?: boolean;
  // The session whose conversation is drawn. The list is mounted anew for it — its own
  // offset, follow flag and measured height, never the session left's — and the session
  // id itself is the key, so a render inside one session never mounts it again. Absent:
  // a view that names no session draws one list for its life.
  sessionKey?: string;
  // The mini key dialog is up over the chat (or the picker, panel or viewer it draws).
  keyHelp?: boolean;
  // A click on a row of the session picker or a command panel: the cursor goes there,
  // as ↑/↓ would take it — the index among the rows the list shows.
  onPickRow?: (index: number) => void;
  // The model this conversation runs, named after the chat's own name in the frame's
  // title (none — no model is known, and the title is the bare name).
  model?: string;
  // What the pager reads, drawn in the conversation's place (null — none).
  pager?: PagerView | null;
  // The child being watched, drawn in the conversation's place (null — none).
  watch?: WatchView | null;
  width: number;
  height: number;
  theme: Theme | undefined;
  messages: ChatMsg[];
  input: string;
  streaming: boolean;
  error?: string | null;
  // A quiet line above the field while the brain is gone (`BRAIN_GONE`): no marker.
  standing?: string | null;
  // The sticky head strip at the top of the conversation column: where the session is
  // (assistant/session-text.ts), the details and the screens the plugins report. Null or
  // an empty `where` draws nothing.
  head?: ChatHead | null;
  // The cap of the key that folds the head strip (`config.keys.headInfo`); '' draws no
  // hint for it.
  headKey?: string;
  subject?: string | null; // the labels of what is on screen, joined
  toolLabel?: string;
  // What the model is doing while no tool runs — see the status line.
  phase?: 'thinking' | 'writing';
  // The word the line says for it — one per model request (src/assistant/verbs.ts).
  verb?: string;
  // What is open and what is folded (src/assistant/folds.ts): the global state plus
  // the blocks a click has made an exception of. The chat owns it.
  folds?: FoldState;
  // The cap of the key that opens a block, from its binding (`config.keys.details`).
  detailsKey?: string;
  // The cap of the aside block's fork action, from its binding (`config.keys.btwFork`) —
  // drawn on the exchange's quiet line; empty draws no hint.
  forkKey?: string;
  // The conversation's place on the terminal and how far it is scrolled — what turns
  // a click's cell into a row.
  onViewport?: (v: Viewport) => void;
  // Put this row at the top of the conversation once the rows have changed — under
  // the pin (`pin: true`, opening a block) or at the literal row (closing one).
  scrollTo?: { row: number; n: number; pin?: boolean } | null;
  cursor?: number;
  escArmed?: boolean;
  // An armed Ctrl+C / Ctrl+D / Ctrl+Z says so (`^c again to exit`) where Esc's arm is
  // said — over a running turn's status too, since Ctrl+Z arms while one runs.
  armedHint?: string;
  // Whether Esc has something to stop — not once the run was stopped and still has
  // not let go (a tool that ignores its signal): the status line then drops `Esc stops`.
  stoppable?: boolean;
  // The field's bang level (assistant.ts owns the state machine): 0 normal, 1 shell
  // mode (prompt `! `, Enter runs the text as a command), 2 interactive mode (prompt
  // `‼ `, Enter hands the terminal over) — both non-zero levels in the shell colour.
  bangLevel?: 0 | 1 | 2;
  // The shell's directory, `~`-shortened, as the hint row starts in shell mode — so
  // where `!` / `‼` will run is seen while the command is typed, not only in the
  // block after it ran. Drawn at a non-zero bang level only.
  shellCwd?: string;
  // How much of a turn runs without a y/n (src/assistant/auto.ts). Drawn beside the
  // context badge, in the warn colour, in every state the hint row can be in: the
  // person must be able to see it while the answer they did not confirm is arriving.
  autoMode?: AutoMode;
  // The person's `shell.autoRun`: with `all`, commands run unasked too, and the badge
  // says so.
  autoRun?: boolean;
  // A loaded MCP-served skill in the conversation's history: `all` asks for every write
  // and command while it stands, and the badge says so. `held` is the queue's flag.
  autoHeld?: boolean;
  // The scope the session was started under (`/new @@<scope>`): drawn beside the mode so
  // the lens in force is always on screen; absent — the chat's own shape.
  scopeName?: string;
  // `command`: a run_command call — shown whole and wrapped, since the person is
  // deciding on exactly that line.
  pendingConfirm?: ConfirmAsk | null;
  // One line above the field: a subagent waits for a y/n that a field with a draft cannot
  // take (ask-children-spec.md (subagent y/n)). It is a row of the field's place.
  askNotice?: string | null;
  pendingQuestion?: AskState | null;
  // Messages sent while an answer was coming; they go out, in order, when the turn ends
  // (a stopped or failed turn puts them back into the field). ↑ on an empty field takes
  // the LAST one back, so the last one is what the line shows.
  queued?: QueuedData[];
  // What the last queued message waits for in a running turn: its next step (it then
  // reaches the model) or its end — held with ⇥ (`end`), naming an image (`image`) or
  // queued behind one that does (`behind`), neither of which ⇥ changes; null outside
  // a turn.
  queueWaits?: 'step' | 'end' | 'image' | 'behind' | null;
  // The waiting inbox items, drawn dim under the queued lines: one `◆` row each, at most
  // three and then a count. Same fields, same names as the snapshot's.
  inboxDrawn?: InboxDrawn[];
  // ⇥'s hold: ONE flag over the person's own queued lines, whatever their number — the
  // queue's state (the snapshot's `held`, beside `queued`), never a line's.
  held?: boolean;
  // The seconds of what is running NOW — a tool while one runs, the model's round
  // otherwise. The turn's own total is on the finished answer's quiet line.
  elapsed?: number;
  emptyNotice?: string;
  // The last turn stopped at a turn limit: Enter on the empty field sends "continue".
  continueOffer?: boolean;
  toolCount?: number;
  // What the provider has reported this TURN costing (0 — nothing reported, and no
  // figure is drawn: an invented one would be worse than none).
  turnTokens?: number;
  // How many lines a block a CLICK opens shows (`plugins.assistant.runOutputLines`);
  // `^o` (the global fold key) opens every block in full, past this cap.
  viewLines?: number;
  // How the text written between tool calls is drawn (`plugins.assistant.notes`,
  // `/notes` for the conversation): every step in full with the work between steps
  // folded, or everything in full (src/assistant/step.ts).
  notes?: NotesMode;
  // Every renderer the chat can draw a view with — the host's own `console` by
  // default, and each plugin's, qualified by its name (services.viewRenderers).
  viewRenderers?: ViewRenderers;
  // The clock a live view's seconds are read against, once per frame.
  now?: number;
  // A renderer that cannot draw a kind — missing, throws, or returns something odd.
  onViewFail?: (kind: string, why: string) => void;
  completion?: Completion | null;
  bgCount?: number;
  // This chat's own work rows, the ones the `↓` door opens (`workRowsOf` in the assistant
  // plugin — the same walk the key reads), and how many of THOSE ROWS wait on the person:
  // the strip's own `asking` (`offeredWithin`), so a question a task put to its parent's
  // chain is not counted, and a shell waits on no one. While the door has rows the badge
  // counts them and names the key: a chat of resting children still has a door, and the
  // registry-wide `bgCount` would say 0.
  bgDoor?: number;
  bgWaiting?: number;
  // How many `/btw` asides run now (`Conversation.btwPending`): the hint strip pulses
  // `‡ btw` while one does — whatever `ui.btw` presents the answer with.
  btwPending?: number;
  // Other sessions of this host that wait for an answer (`⏸`) and ones put away with an
  // answer nobody read (`●`), drawn beside the badges, which no state of the hint hides.
  waitingElsewhere?: number;
  unreadElsewhere?: number;
  // `ctx 12%` (assistant/context-meter.ts); yellow once it is time to /compact.
  contextBadge?: string;
  contextWarn?: boolean;
  // `/context`: the reading to draw as a panel in the field's place (null — closed).
  contextPanel?: ContextReading | null;
  // The last request's cache breakdown, in the provider's own words
  // (`assistant/context-meter.ts`' `cacheLine`) — '' draws nothing (the panel is
  // closed, or nothing has been sent yet).
  contextCacheLine?: string;
  // How many bulky items go as stubs, and how many `recall` brought back this turn
  // (`assistant/recall.ts`' `recallLine`) — '' draws nothing.
  contextRecallLine?: string;
  todo?: PlanItem[] | null;
  // The open unassigned promises (the plan's own rows carry the item text; a promise
  // needs only its source here).
  promises?: PlanPromise[];
  // Docked beside the plugin's screen: the chat is the panel, laid
  // out where the host put it — not an overlay — and its frame says whether it has the
  // keyboard (the accent colour) or the plugin has.
  docked?: boolean;
  focused?: boolean;
  wheel?: { current: ((up: boolean, count?: number) => void) | null };
  // Filled with what brings the conversation to its end (the `toEnd` key).
  toEnd?: { current: (() => void) | null };
  // What a second Esc does to the chat: `close` where it has the terminal, `collapse`
  // where it is a panel.
  escWord?: 'close' | 'collapse';
  // The numbers of the conversation's images: an `[Image #N]` in the field with one of
  // them behind it is an attachment, drawn in the accent colour. Typed by hand with
  // nothing behind it, the same text is just text.
  imageNumbers?: number[];
  // Attaching is on (`ai.images.enabled`): the hint names the key that pastes an image.
  imagesOn?: boolean;
  // What each `[Image #N]` token in `input` stands for: the attachment panel under the
  // field names them (`attachPanelRows` in `src/views/attach-panel.ts`). A token with
  // no brief is skipped — the panel never invents a name.
  imageBriefs?: ImageBrief[];
  // The panel is open — one row per file, each spelling its token as the field does;
  // closed it is one summary line naming every file.
  attachOpen?: boolean;
  // The panel toggle's drawn keycap (its `more` / `less` suffix); '' draws no suffix.
  attachKey?: string;
  // `/sessions`: the picker, drawn in the conversation's place (null — closed).
  picker?: PickerState | null;
  // A plugin command's panel, drawn in the conversation's place (null — none).
  panel?: CommandPanelView | null;
  // `/diff`: the working tree in a panel of its own — beside the conversation, or below
  // the field strip on a terminal too narrow for two halves (null — closed).
  diffPanel?: DiffPanelView | null;
  // The chat's key handler reaches the panel's list scroll through this object: the
  // render hands it on and the list fills it with its live methods (`bodyRef`).
  diffBody?: DiffBodyScroll;
}) {
  // A y/n or a question that arrives while the picker is up wins: the chat is drawn with
  // it, and the picker comes back once it is answered. So for a plugin's panel.
  if (picker && !pendingQuestion && !pendingConfirm) return renderSessionPicker({ width, height, theme, picker, now, error, docked, focused, hover, onPickRow, keyHelp });
  // A panel in the window look takes the conversation's place. A bottom look does not: it
  // is a sheet inside the chat's own box, in the field strip's place, so everything above
  // keeps drawing.
  if (panel && panel.look !== 'bottom' && !pendingQuestion && !pendingConfirm) return renderCommandPanel({ width, height, theme, panel, error, fullscreen: true, docked, focused, hover, onPickRow, keyHelp });
  // The column's measures, shared with whoever must know what this draws (`chatRoom`).
  const props = { width, height, error, standing, head, input, cursor, queued, inboxDrawn, pendingQuestion, pendingConfirm, askNotice, contextPanel, contextCacheLine, contextRecallLine, todo, promises, pager, watch, picker, panel, completion, diffPanel, imageBriefs, attachOpen, attachKey };
  const base = chatRoom(props);
  const { boxW, boxH, wrap, fieldRows, visible, attachRows, planList, planShown, planSummary, planPromises, confirmAsk, besides, headLayout } = base;
  // The bottom look is a sheet inside this chat's own frame, in the field strip's place.
  // A pending question or y/n keeps the field place instead.
  const strip = panel?.look === 'bottom' && !pendingQuestion && !pendingConfirm ? panel : null;
  // The completion list starts under the caret: the gutter plus the field text before it
  // on the caret's visual row.
  const caretRow = visible.find((r) => r.caret !== '');
  const completionAnchor = GUTTER + cellWidth(caretRow?.before ?? '');
  const m = theme?.chat ?? {};
  const tokens = imageNumbers.length ? imageTokenRanges(input, (n) => imageNumbers.includes(n)) : [];
  // The field's own text, a token among it drawn as an attachment. Not dim: in the field
  // dim means "offered, not yours yet".
  const typed = (text: string, from: number, key: string) =>
    splitTokens(text, from, tokens).map((p, j) => h(Text, { key: `${key}${j}`, wrap: 'truncate', ...(p.token ? { color: m.accent } : {}) }, p.text));
  // The conversation is a scroll box that takes what the column leaves, so the plan,
  // the queue line, the field and the question block (each `flexShrink: 0`) take their
  // own rows. Heights are added up for one thing only: whether the plan fits whole.
  // The todo plan block: in-progress items first, then pending, capped at
  // MAX_VISIBLE_PLAN active rows; done items are counted, not listed.
  // Inline completion: the part of the offer not typed yet, drawn right after the
  // caret, what its label says, and the other candidates named beside it. Only while
  // the caret is at the end of a one-line field — there is nothing to continue from
  // the middle of a word.
  const atEnd = cursor >= input.length && !input.includes('\n');
  const ghost = atEnd ? completion?.ghost ?? '' : '';
  const label = atEnd ? completion?.label ?? '' : '';
  const others = atEnd ? completion?.others ?? [] : [];
  const planShape = base.planShape;
  const oneLine = planShape === 'line' ? planLine(planList, planPromises) : null;
  // The chat's own name, with the model it runs after it; what is on screen follows
  // after ` · `, and the whole title is cut to the border, never wrapped.
  const chatName = `${ASSISTANT_MARK} Flow Assist${model ? ` (${model})` : ''}`;
  // `/diff`'s split: where the panel stands. A panel the layout gave no rows
  // (`diff.height === 0`) is not drawn — it stays open and comes back when room does.
  const split = base.split;
  const diffShown = !!split && (split.mode === 'side' || split.diff.height > 0);
  // Side by side the conversation's rows are laid out at its half, less the scrollbar
  // and the deepest open-group indent (`chatSplitWrap`); the field strip below keeps
  // the chat's full width. The panel's rows are cut to its own box less the border,
  // the padding and the body's scrollbar.
  const chatHalf = split && split.mode === 'side' ? chatSplitWrap(split.chat.width) : wrap;
  const panelWrap = split && split.mode === 'side' ? Math.max(10, split.diff.width - 6) : Math.max(10, boxW - 10);
  const panelBox = diffPanel && split && diffShown
    ? h(Box, {
        width: split.mode === 'side' ? split.diff.width : '100%',
        height: split.mode === 'side' ? '100%' : split.diff.height,
        flexShrink: 0,
      },
        renderDiffPanel({
          sections: diffPanel.sections,
          collapsed: diffPanel.collapsed,
          cursor: diffPanel.cursor,
          source: diffPanel.source,
          reviewed: diffPanel.reviewed,
          single: diffPanel.single,
          scrollNonce: diffPanel.scrollNonce,
          caps: diffPanel.caps,
          loading: diffPanel.loading,
          gitless: diffPanel.gitless,
          failed: diffPanel.failed,
          onFold: diffPanel.onFold,
          wrap: panelWrap,
          bg: m.bg,
          palette: m,
          // The body hears PgUp/PgDn and the wheel while the chat has the keyboard and
          // nothing stands in the conversation's place.
          scroll: { isActive: !!focused && !pager && !watch && !base.hidden },
          // The chat's key handler reaches this list's scroll through `diffBody`: the
          // body fills it with the list's live methods.
          bodyRef: diffBody,
        }))
    : null;
  // The background badge of the hint row: the `↓` door and the number of rows it opens
  // while this chat has work (the same walk the key reads), the registry-wide count
  // otherwise, and `· N waiting` while a row of the door waits on the person (`bgWaiting`,
  // the strip's own `asking`). The whole badge is drawn in the warn colour then, its count
  // with it, bright: a thing waiting on a person is not a hint about a key, and it must
  // not be greyed with the rest of the row.
  const bgShown = bgDoor > 0 ? bgDoor : bgCount;
  const bgBadge = bgShown > 0
    ? `${bgDoor > 0 ? `${keyGlyph('down')} ` : ''}${bgShown} in background${bgWaiting > 0 ? ` · ${bgWaiting} waiting` : ''}`
    : '';
  // The hint row's own keys, the badge appended to them as a span. Said apart from the
  // badge because the hint can stand for a status instead (`Esc stops`, a notice), and
  // neither of those ends with the badge.
  const composerHints: Hint[] = [
    { cap: CAP.upDown, label: 'history' },
    { cap: 'wheel', label: 'scroll' },
    { cap: CAP.page, label: 'scroll' },
    ...(detailsKey ? [{ cap: detailsKey, label: 'details' }] : []),
    ...(headKey ? [{ cap: headKey, label: 'info' }] : []),
    { cap: '/', label: 'commands' },
    ...(imagesOn ? [{ cap: CAP.image, label: 'image' }] : []),
    { cap: CAP.auto, label: 'auto' },
  ];
  // The badges that stand to the right of the hint row take their cells from the same
  // line: the tokens fit in what they leave, so a longer table never pushes a badge
  // off the row.
  const autoText = autoBadge(autoMode, autoRun, autoHeld);
  const scopeText = scopeName ? `scope ${scopeName}` : '';
  const rowTail = (bgBadge ? cellWidth(` · ${bgBadge}`) : 0)
    + (scopeText ? cellWidth(`  ${scopeText}`) : 0)
    + (waitingElsewhere > 0 ? cellWidth(`  ⏸ ${waitingElsewhere}`) : 0)
    + (unreadElsewhere > 0 ? cellWidth(`  ● ${unreadElsewhere}`) : 0)
    + (btwPending > 0 ? cellWidth('  ‡ btw') : 0)
    + (autoText ? cellWidth(`  ${autoText}`) : 0)
    + (contextBadge ? cellWidth(`  ${contextBadge}`) : 0);
  const hintKeys = fitHints(composerHints, Math.max(0, wrap - rowTail)).row;
  // The conversation and whatever stands in its place, in a column of their own: the
  // split stands beside them, and the pager keeps their half. One parent whether or not
  // the panel is open — a list moved to another parent is mounted anew, and `/diff`
  // would then lose the conversation's place on every toggle. Its first rows are the
  // head strip: where the chat is, quiet, cut to the width — never a message and never
  // the title bar's own. The transcript gives it its rows and nothing beside the
  // conversation moves.
  // The strip's rows stand on the panel ground (`fieldBg`) unfolded, in the chat's own
  // ink — a strip that is asking to be read is not dimmed — and on the chat's own ground
  // folded. The blank row under it is the CHAT's ground in both states, so it reads as a
  // gap and never as part of the strip; `headStripLayout` counts it. The ground paints
  // its own ink, so it sets it.
  const headStrip = head && headLayout.rows > 0
    ? h(Box, { key: 'head', flexDirection: 'column', width: '100%', flexShrink: 0, selectable: false },
        h(Box, {
          key: 'head-rows',
          flexDirection: 'column',
          width: '100%',
          selectable: false,
          ...(headLayout.open ? { backgroundColor: m.fieldBg, color: m.text } : {}),
        },
          h(Text, { key: 'head-where', ...(headLayout.open ? {} : { dim: true }), wrap: 'truncate', selectable: false },
            `${head.where}  ${headLayout.open ? '▾' : '▸'} info${!headLayout.open && head.screens.length ? `  ▸ ${head.screens.length} ${head.screens.length === 1 ? 'screen' : 'screens'}` : ''}`),
          ...(headLayout.open ? [
            // The group of screens the plugins report on screen is drawn only when there is
            // one: an empty heading says nothing and reads as a promise of a list.
            ...(headLayout.screens.length ? [
              h(Text, { key: 'head-on-screen', wrap: 'truncate', selectable: false }, ' · on screen'),
              ...headLayout.screens.map((s, i) => h(Text, {
                key: `head-screen-${i}`,
                wrap: 'truncate',
                selectable: false,
                ...(s.current ? { color: m.accent } : {}),
                ...(s.focus ? {} : { dim: true }),
                ...(head.cursor === i ? { inverse: true } : {}),
              }, ` ${s.current ? '▸' : ' '} ${s.focus ? '⏎' : ' '} ${s.label}`)),
            ] : []),
            ...head.details.map((d, i) => h(Text, { key: `head-detail-${i}`, wrap: 'truncate', selectable: false }, ` · ${d.label}  ${d.value}`)),
          ] : [])),
        // The gap: the chat's own ground in both states (the window paints `m.bg`).
        h(Text, { key: 'head-gap', selectable: false }, ''))
    : null;
  const chatColumn = h(Box, { key: 'chat-column', flexDirection: 'column', flexGrow: 1, flexShrink: 1, overflow: 'hidden' },
    headStrip,
    // Under the pager the conversation is not drawn and hears no key: PgUp/PgDn and the
    // wheel are the pager's, and the conversation stays where it was left. With `/diff`
    // drawn they are the panel's body's. The key is the session's own: another session
    // comes on screen as a list of its own (a fresh mount starts at its end and follows),
    // and nothing of the session left's scroll or measured height reaches it.
    h(ChatMessages, { key: `chat:${sessionKey ?? ''}`, messages, rowOpts: { wrap: chatHalf, folds, viewLines, notes, detailsKey, forkKey, renderers: viewRenderers, now, palette: m, onViewFail }, palette: m, errorColor: theme?.base?.danger, onViewport, scrollTo, keysActive: focused && !pager && !watch && !diffShown, wheel, toEnd, hidden: !!pager || !!watch, streaming, hover }),
    // The pager, in the conversation's place: the block's rows at the conversation's
    // width, with a scroll of their own.
    pager
      ? h(ChatClock.Provider, { value: now }, h(ScrollList<ChatRow>, {
          // Its keys and the wheel only while the chat has the keyboard.
          isActive: focused,
          items: pager.rows, rowHeight: 1, scrollbar: true, flexGrow: 1, flexShrink: 1, flexDirection: 'column',
          keyOf: (_row: ChatRow, i: number) => `pager-${i}`,
          renderItem: chatRowRenderer({ palette: m, errorColor: theme?.base?.danger, wrap: chatHalf, detailsKey }),
        }))
      : null,
    // A watched child, in the same place: its rows follow the end while the list rests
    // there, and PgUp/PgDn and the wheel are the list's own. The session's list stays
    // mounted under it, hidden.
    watch
      ? h(WatchList, { view: watch, palette: m, errorColor: theme?.base?.danger, wrap: chatHalf, detailsKey, hover, isActive: focused, now })
      : null,
    // The pager's own hint, kept above a strip that takes the field strip's place: the
    // pager's keys are read here while the strip below names its own.
    pager && strip ? h(Text, { key: 'pager-hint', dim: true, selectable: false, wrap: 'truncate' }, fitHints(PAGER_HINTS, wrap).row) : null,
    // The strip below takes the field strip's place (a sheet in this frame); the watch's
    // own block (its y/n or question) and its state row stand above it, in the watch's
    // place, so a stop question or a request still shows while the strip is up. Esc there
    // is the strip's own (`stripKey`): it closes the sheet and ends the watch, or goes
    // back to the panel under it — and the state row says that word.
    watch && strip ? h(Box, { key: 'watch-foot', flexDirection: 'column', width: '100%', flexShrink: 0, gap: 1 },
      ...(watch.question ? [renderAsk(watch.question, m, wrap)]
        : confirmAsk ? [confirmBox(confirmAsk, m, theme?.base?.danger)]
        : []),
      watchStateBox(watch, m, panelEscWord(strip))) : null,
  );
  // The row both halves stand in, or the column alone: it takes what the strip below
  // leaves, and never a height of its own.
  const chatRow = h(Box, { key: 'chat-row', flexDirection: 'row', gap: 1, flexGrow: 1, flexShrink: 1, width: '100%' }, chatColumn, split?.mode === 'side' ? panelBox : null);

  const chat = h(
    Box,
    docked ? { width, height, flexDirection: 'column' } : overlay(width, height),
    h(
      Box,
      {
        border: 'round',
        backgroundColor: m.bg,
        // The window paints its own ground, so it sets its own ink too: text with no
        // color of its own inherits it (flowtty ≥ 1.0.0-alpha.16). Left to the
        // terminal's foreground, a light terminal theme drew black on black.
        color: m.text,
        borderBackgroundColor: m.bg,
        borderColor: chatFrameBorder(m, focused),
        // What is on screen, after the name and the model — cut to the border, never
        // wrapped. With the pager up, what it holds.
        borderTitle: cutStep(watch ? `${chatName} · ${watch.path.join(' › ')}`
          : pager ? `${chatName} · ${pager.title}`
          : subject ? `${chatName} · ${subject}` : chatName, Math.max(0, boxW - 4)),
        width: boxW,
        height: boxH,
        // The bottom row (the hint, the status) goes to the frame's edge — the empty row
        // that used to stand under it is the strip's now, above it (2026-11-22, by request).
        paddingX: 1,
        paddingTop: 1,
        flexDirection: 'column',
        gap: 1,
        overflow: 'hidden',
        // A drag that starts in the chat stays in it — inside the frame, never onto the
        // border or the screen behind. The conversation is a scope of its own (a
        // <ScrollBox> is one), so a drag there stays in the conversation.
        selectionScope: true,
      },
      chatRow,
      // The banner's rows, pre-wrapped and capped by the same helper `chatRoom` measures
      // with: `wrap: 'none'` keeps the pre-cut rows exactly as reserved.
      error ? h(Text, { color: m.danger, wrap: 'none' }, errorBannerRows(error, boxW - 4).join('\n')) : null,
      // The lost brain's standing line: the person's wording, quiet, where the field's
      // refusal would stand.
      standing ? h(Text, { dim: true, wrap: 'truncate' }, standing) : null,
      // The task plan sits ABOVE the input (not above the messages) — the newest
      // answer stays pinned just above it, so a growing plan never hides it. In a chat
      // with too few rows for it (a small docked panel) it gives way first: ONE row,
      // `plan · ⊟ <item>`, cut to the width, and whole again once there is room. The
      // field never shrinks and the conversation keeps a row (`planFit`).
      pager || watch ? null : oneLine
        ? h(Box, { key: 'plan', flexDirection: 'row', width: '100%', flexShrink: 0, overflow: 'hidden' },
            h(Text, { dim: true, color: m.plan, wrap: 'truncate' }, `▸ ${oneLine.head}`),
            h(Text, { color: oneLine.inProgress ? m.warn : oneLine.marker.color }, `${oneLine.marker.text} `),
            h(Text, { wrap: 'truncate', color: oneLine.inProgress ? m.warn : undefined }, oneLine.text))
        : planShape === 'full'
        ? h(Box, { key: 'plan', flexDirection: 'column', width: '100%', flexShrink: 0 },
            h(Text, { dim: true, color: m.plan }, '▾ plan'),
            planShown.map((t) => {
              const marker = todoMarker(t.status);
              return h(Box, { key: `plan-${t.id}`, flexDirection: 'row' },
                h(Text, { color: t.status === 'in_progress' ? m.warn : marker.color }, `${marker.text} `),
                h(Text, { wrap: 'truncate', dim: t.status === 'done', color: t.status === 'in_progress' ? m.warn : undefined }, t.text));
            }),
            planSummary ? h(Text, { dim: true, color: m.warn }, planSummary) : null,
            promiseRows(planPromises).map((p) => h(Text, { key: `promise-${p.source}`, color: m.warn, wrap: 'truncate' }, `◇ ${p.source}`)),
            promiseRest(planPromises) ? h(Text, { dim: true, color: m.warn }, `+${promiseRest(planPromises)} promises`) : null,
          )
        : null,
      !pager && !watch && (queued.length > 0 || inboxDrawn.length > 0)
        ? (() => {
            // The strip's TWO blocks, the screen's mirror of what will be delivered: the
            // person's own queued words first — one `⏎` line each, warn ink — and UNDER
            // them everything that is not the person's own words, one dim `◆` line each
            // (an authored queued message with its writer named, a waiting inbox item
            // with its label). The diamond is the glyph the line wears as a framed data
            // row when it enters the chat. The blocks hold their order however the
            // arrivals interleaved: the person's words are read first.
            // ↑ and ⇥ act only on an empty field (in a draft they move the caret and
            // complete), so their tails are offered only there, on the LAST own line —
            // the one ↑ takes back. In a turn the tail says when the line reaches the
            // model — after the current step, or held to the turn's end (⇥ switches).
            const own = queued.filter((q) => !q.by);
            const authored = queued.filter((q) => !!q.by);
            // The queue's ⇥ hold: ONE flag over the person's own lines, carried on the
            // snapshot beside `queued`. The tail rides the LAST `⏎` line — the one
            // ↑ takes back — and `· held` rides EVERY one while the queue is held. The
            // mark and the tails are DIM (they are chrome, not the person's words): each
            // line is the text in its own ink, then the dim pieces in Text nodes of
            // their own. A tail that would not fit the line is cut with it, never
            // wrapped onto a second row.
            const waits = queueWaits === 'end' ? ' · held to the turn\'s end' : queueWaits === 'image' ? ' · at the end of the turn (it names an image)' : queueWaits === 'behind' ? ' · at the end of the turn (behind an image)' : queueWaits === 'step' ? ' · reaches the model after this step' : '';
            // The ⇥ tail is offered exactly where the ⇥ handler acts — a running turn.
            // `queueWaits` is null outside one, where the key would do nothing: a drawn
            // key must never be a dead one.
            const keys = input ? '' : queueWaits === 'image' || queueWaits === 'behind'
              ? ` · ${keyGlyph('up')} back`
              : queueWaits
              ? ` · ${keyGlyph('up')} back · ${CAP.tab} ${queueWaits === 'step' && !held ? 'hold to end' : 'release'}`
              : held
              ? ` · ${keyGlyph('up')} back`
              : ` · ${keyGlyph('up')} takes it back`;
            // The dim pieces of an own line: `· held` while the queue is held, and on the
            // LAST line (the one ↑ takes back) the waits note and the key tails.
            const ownTail = (i: number): string => (held ? ' · held' : '') + (i === own.length - 1 ? `${waits}${keys}` : '');
            const inboxCap = 3;
            const inboxRows = inboxDrawn.slice(0, inboxCap);
            const more = inboxDrawn.length > inboxCap ? ` · … +${inboxDrawn.length - inboxCap} more` : '';
            // The room a line's text has: the wrap less the strip's own margins, never
            // less than the old floor of 20 cells — a long tail must never push the cap
            // to 0 and the text off the line.
            const room = Math.max(20, wrap - 12);
            const cut = (t: string, tail: string): string =>
              headClusters(t.replace(/[\s\p{Cc}]+/gu, ' '), Math.max(20, room - cellWidth(tail)));
            const line = (key: string, text: string, tail: string, opts?: { color?: string; dim?: boolean }) =>
              h(Box, { key, flexDirection: 'row', width: '100%', flexShrink: 0 },
                h(Text, { wrap: 'truncate', ...(opts?.color ? { color: opts.color } : {}), ...(opts?.dim ? { dim: true } : {}) }, text),
                tail ? h(Text, { dim: true, wrap: 'truncate' }, tail) : null);
            return h(Box, { flexDirection: 'column', width: '100%', flexShrink: 0 },
              ...own.map((q, i) => line(`o${i}`, cut(`${CAP.enter} ${q.text}`, ownTail(i)), ownTail(i), { color: m.warn })),
              ...authored.map((q, i) => line(`a${i}`, cut(`◆ ${q.by === 'model' ? 'the model: ' : q.by ? `«${headLabel(q.by.sibling)}» says: ` : ''}${q.text}`, ''), '', { dim: true })),
              ...inboxRows.map((r, i) => line(`i${i}`, cut(`◆ ${r.label}: ${r.head}`, i === inboxRows.length - 1 ? more : ''), i === inboxRows.length - 1 ? more : '', { dim: true })));
          })()
        : null,

      // The field strip: the field (or the y/n or the question that stands in its place),
      // one empty row, and the hint that says what its keys do. The empty row BETWEEN the
      // two is deliberate (2026-11-22, by request — before it the hint hung on the field
      // and the empty row sat under the hint): the hint hugs the frame's bottom edge and
      // the breathing room is under the field's place. With the field's place `null` (the
      // pager, a plain watch) there is no gap to draw — the column's own gap above the
      // strip is the one empty row. The strip never shrinks: in a small panel the plan
      // gives way (`planFit`), the field and its hint keep their rows. The field is not
      // drawn under the pager; the hint is.
      strip
        ? renderCommandStrip({ panel: strip, error, m, inner: Math.max(1, boxW - 4), boxH: boxH - stripFootRows({ pager, watch, confirmAsk, wrap }), hover, onPickRow })
        : h(Box, { key: 'field-strip', flexDirection: 'column', width: '100%', flexShrink: 0, gap: 1 },
        pager || (watch && !confirmAsk && !watch.question) ? null : h(Box, { flexDirection: 'column', width: '100%', flexShrink: 0 },
          pendingQuestion
            ? renderAsk(pendingQuestion, m, wrap)
            : watch?.question
            ? renderAsk(watch.question, m, wrap)
            : contextPanel
            ? renderContextPanel(contextPanel, m, wrap, contextCacheLine, contextRecallLine)
            : confirmAsk
            ? confirmBox(confirmAsk, m, theme?.base?.danger)
            // The field is where the person types — its caret, prompt and placeholder are
            // not text to copy, and a drag over it must not pick them up.
            : h(Box, { flexDirection: 'column', width: '100%' },
                askNotice ? h(Text, { color: m.warn, wrap: 'truncate', selectable: false }, askNotice) : null,
                // The list over the field: its rows sit in a zero-row box pulled up out
                // of it, so their bottom row lands just above the field and nothing
                // beside it moves — and its ground covers what they land on.
                completion?.list
                  ? h(Box, { height: 0, width: '100%', flexDirection: 'column', selectable: false },
                      h(Box, { marginTop: -completion.list.height, width: '100%', flexDirection: 'column', flexShrink: 0, selectable: false, ...(m.bg ? { backgroundColor: m.bg } : {}) },
                        renderCompletionList(completion.list, boxW - 4, completionAnchor)))
                  : null,
                h(Box, { flexDirection: 'column', width: '100%', backgroundColor: m.fieldBg, selectable: false },
                visible.map((row, i) => {
                  // The prompt marks the field's first line; it dims while an answer is
                  // coming, when ⏎ queues instead of sending. A non-zero bang level swaps
                  // both the glyph and the colour — `! ` or `‼ ` in m.shell, the same
                  // colour at both levels — so the field itself says what Enter will do,
                  // the way Claude Code's bash mode does. Every glyph is exactly GUTTER
                  // (2) columns wide: `‼` (U+203C) is one cell (`stringWidth`), so it
                  // takes a trailing space of its own, same as `! `, to line up a
                  // wrapped command's continuation rows under the first.
                  const bangGlyph = bangLevel ? `${runMark(bangLevel === 2)} ` : '❯ ';
                  const prompt = h(Text, { bold: !streaming, dim: streaming, color: bangLevel ? m.shell : m.accent }, visible[i] === fieldRows[0] ? bangGlyph : ' '.repeat(GUTTER));
                  // A blank line is a real '' — flowtty ≥ 1.0.0-alpha.5 gives an empty Text
                  // its row; a collapsed one instead is how "two newlines" would vanish.
                  if (row.caret === '') return h(Box, { key: i, flexDirection: 'row' }, prompt, row.before ? typed(row.before, row.start, 'b') : h(Text, { wrap: 'truncate' }, ''));
                  // The caret sits ON the first suggested character, as a shell's
                  // autosuggestion does, so what was typed and what is offered read as one
                  // word: `/co` + `mpact`. The offer is the accent colour, dimmed; the
                  // other candidates follow, and ⇥ says which key takes them.
                  const caretAt = row.start + row.before.length;
                  const ghostHead = ghost ? nextGrapheme(ghost, 0) : 0;
                  const offer = ghost
                    ? [h(Text, { key: 'g0', inverse: true, dim: true, color: m.accent }, ghost.slice(0, ghostHead)),
                       h(Text, { key: 'g1', dim: true, color: m.accent }, ghost.slice(ghostHead))]
                    : [h(Text, { key: 'c', inverse: true, ...(tokens.some((t) => t.start <= caretAt && caretAt < t.end) ? { color: m.accent } : {}) }, row.caret)];
                  return h(Box, { key: i, flexDirection: 'row' },
                    prompt,
                    ...(row.before ? typed(row.before, row.start, 'b') : []),
                    ...offer,
                    // The offered candidate's label (a session's title beside its
                    // number): said, dim, never part of the text.
                    label ? h(Text, { wrap: 'truncate', dim: true }, ` ${redactSecrets(label)}`) : null,
                    others.length ? h(Text, { wrap: 'truncate', dim: true }, `  ${CAP.tab} ${others.join(' · ')}`) : null,
                    input === ''
                      ? h(Text, { wrap: 'truncate', dim: true }, bangLevel === 2
                          ? ` ${CAP.enter} run with the terminal · ${CAP.backspace} on empty back to !`
                          : bangLevel === 1
                          ? ` ${CAP.enter} run · ! again gets the terminal · ${CAP.backspace} on empty leaves ! mode`
                          : streaming ? ` an answer is coming — ${CAP.enter} queues your next message` : ` ${CAP.enter} ${continueOffer ? 'continue' : 'send'} · ${NEWLINE_KEY} new line · ${CAP.esc} ${CAP.esc} ${escWord}`)
                      // Text after the caret is the person's own text — drawn like the rest
                      // of it, never the placeholder's dim, or it would grey out whenever
                      // the caret moved back.
                      : row.after ? typed(row.after, caretAt + row.caret.length, 'a') : null);
                }),
                // The attachment panel rows, at the end of the field's ground: the files
                // the tokens in the draft name, under the field's rows and above the
                // strip's empty row. Spans draw as the builder cut them (a name is
                // already redacted there) — accent for the `▣ ` and the token anchors,
                // text for the names, dim for the size and the keycap — and every row is
                // chrome.
                attachRows.map((spans, i) => h(Box, { key: `attach-${i}`, flexDirection: 'row', selectable: false },
                  spans.map((span, j) => h(Text, {
                    key: j,
                    wrap: 'none',
                    selectable: false,
                    ...(span.tone === 'dim' ? { dim: true } : { color: span.tone === 'accent' ? m.accent : m.text }),
                  }, span.text)))),
                )),
        ),
        // The last row of the field strip: the field keeps the keys, this says what they are.
        // The hint on the left, how full the model's context is on the right — it stays
        // put while the hint changes, and turns yellow when it is time to /compact.
        // Chrome, not conversation: out of every selection. The pager's keys, while it is up.
        pager ? h(Text, { dim: true, selectable: false, wrap: 'truncate' }, fitHints(PAGER_HINTS, wrap).row) :
        // A watched child: what it does (or the stop question) on the left, the keys on the
        // right; a y/n that waits elsewhere is one line above, and `x stop` is not offered
        // while a y/n of the node stands (a `y` means one thing).
        watch ? watchStateBox(watch, m, 'back') :
        h(Box, { flexDirection: 'row', width: '100%', flexShrink: 0, selectable: false },
        h(Box, { flexGrow: 1, flexShrink: 1, overflow: 'hidden' },
        (!escArmed && !armedHint && (streaming || toolLabel))
          // Working: what is happening NOW is the bright part. A tool that is running
          // pulses through the accent colours; with none running the model is either
          // thinking (waiting for its first token, reasoning, working out the next tool
          // call) or writing (its text is arriving) — never the name of the last tool.
          // The seconds are that running thing's, not the turn's: a turn that runs a
          // build sat at `3m 12s`, which says nothing about what is happening now. What
          // the turn has cost so far stands beside them, when the provider says.
          ? h(Box, { flexDirection: 'row', overflow: 'hidden' },
              h(Text, { dim: true, wrap: 'truncate' }, `${spin(elapsed)} ${formatDuration(elapsed)}${toolCount ? ` · ${toolCount} tool call${toolCount === 1 ? '' : 's'}` : ''}${turnTokens ? ` · ${tokensBadge(turnTokens)}` : ''} · `),
              toolLabel
                // `Shimmer` takes the label as a string and colours it per character, so
                // it is the label itself that is handed over, not a styled child.
                ? h(Box, { overflow: 'hidden' }, h(Shimmer, { color: m.accent, highlight: TOOL_PULSE(m), width: 4, interval: 70, direction: 'ltr', running: true, children: toolLabel }))
                // No tool: the request's own word, with the tool's shimmer — the colour
                // says which phase, the thought colour while the model thinks, the assistant's
                // accent while its text arrives.
                : h(Box, { overflow: 'hidden' }, h(Shimmer, {
                    color: phase === 'thinking' ? m.thought : m.assistantAccent,
                    highlight: TOOL_PULSE(m), width: 4, interval: 70, direction: 'ltr', running: true,
                    children: `${verb || VERBS[0]}…`,
                  })),
              stoppable ? h(Text, { dim: true, wrap: 'truncate' }, ` · ${CAP.esc} stops`) : null)
          : h(Text, (emptyNotice && !streaming && !toolLabel && !escArmed && !armedHint) ? { color: m.warn, wrap: 'truncate' } : { dim: true, wrap: 'truncate' },
          armedHint
            ? armedHint
            : escArmed
            ? `${CAP.esc} again to ${escWord === 'collapse' ? 'collapse' : 'exit'}`
            : emptyNotice
                ? `⚠ ${emptyNotice}`
                // `⇧⇥ auto` goes LAST of the keys: the row is cut at the window's width,
                // and a hint that has been there all along must not be the one to fall
                // off for a newcomer. The mode itself is stated beside the row, not in
                // it, so nothing about the mode is lost to the cut.
                // A hint for an action nobody has a key for is not shown at all — a key
                // on screen is an instruction, and `config.keys.details: []` disables it.
                // In shell mode the row starts with the shell's directory — where the
                // command will run — cut from the left when long, so its tail stays; the
                // field's own row says what ⏎ does there, this one the other keys.
                : bangLevel && shellCwd
                ? (() => { const rest = [`${CAP.tab} path`, `${CAP.upDown} history`].join(' · '); return `${cutLeft(shellCwd, Math.max(8, wrap - rest.length - 3))} · ${rest}`; })()
                // `/diff` drawn and nothing typed: ↑/↓ and ⏎ are the panel's, so the row
                // names them instead of the history it does not walk here. A click folds
                // too, and the row says so: a fold a person finds by clicking needs no
                // manual. With the field offering `⏎ continue` after a limit, ⏎ is the
                // field's and is not a fold.
                // A y/n, a question or the `/context` panel takes the keys, and the
                // panel's keys are not offered then.
                : diffShown && !input && !pendingConfirm && !pendingQuestion && !askNotice && !contextPanel
                ? fitHints(diffComposerHints(continueOffer), Math.max(0, wrap - rowTail), diffHelpHint(diffPanel?.caps)).row
                // The badge ends the row as a span, so the hint is ONE paragraph: measured
                // and cut as a single line, the string around it untouched. With nothing
                // to say the row is that string alone: a second child — even an empty
                // string — leaves the row blank (flowtty lays text and children apart).
                : [hintKeys, ...(bgBadge ? [h(TextSpan, bgWaiting > 0 ? { color: m.warn, dim: false } : {}, ` · ${bgBadge}`)] : [])])),
        waitingElsewhere > 0 || unreadElsewhere > 0 ? h(Text, { wrap: 'truncate' },
          waitingElsewhere > 0 ? h(Text, { color: m.warn }, `  ⏸ ${waitingElsewhere}`) : null,
          unreadElsewhere > 0 ? h(Text, { color: m.assistantAccent }, `  ● ${unreadElsewhere}`) : null) : null,
        // A `/btw` aside asking now: `‡ btw`, pulsing as the running command's mark
        // does. A sibling of the hint like the badges — no state of the hint hides it.
        btwPending > 0 ? h(ChatClock.Provider, { value: now }, h(PulseMark, { color: m.assistantAccent, glyph: '  ‡ btw' })) : null,
        // A sibling of the hint, not part of it: the left cell is the hint OR the status
        // of a running turn, and the mode has to stay on screen through both.
        scopeText ? h(Text, { color: m.assistantAccent, bold: true }, `  ${scopeText}`) : null,
        autoText ? h(Text, { color: m.warn, bold: true }, `  ${autoText}`) : null,
        contextBadge ? h(Text, contextWarn ? { color: m.warn } : { dim: true }, `  ${contextBadge}`) : null)
      ),
      // `/diff` on a terminal too narrow to stand beside the conversation: the panel
      // takes its rows below the field strip, the column above keeps the rest. Its last
      // row is the frame's own bottom, so it is the last child.
      split?.mode === 'stacked' ? panelBox : null,
    ),
  );
  if (!keyHelp) return chat;
  // The mini key dialog lists the same screen's table the hint row is drawn from.
  const keyHints: Hint[] = pendingQuestion ? askView(pendingQuestion, wrap).hints
    : strip ? commandPanelHintTable(strip, true)
    : pager ? [...PAGER_HINTS]
    : confirmAsk ? confirmAsk.hints
    : diffShown && !input && !pendingConfirm && !pendingQuestion && !askNotice && !contextPanel
      ? (diffPanel ? diffHintTable(diffPanel.caps) : diffComposerHints(continueOffer))
    : composerHints;
  return h(Fragment, null, chat, renderKeyHelp({ width, height, theme, hints: keyHints, docked }));
}

// ─── The session picker (pure render) ─────────────────────────────────────────
// `/sessions` in the chat's own frame, in the conversation's place — so it is the same
// wherever the chat is. One row per session, each ONE terminal line: the title (cut),
// the source line when it is a pipeline run's, whose it is, when it was last used, its
// size, how many messages. The state and what a key does are src/assistant/session-picker.ts.
const pickerField = (prompt: string, value: string, caret: number, m: Record<string, string | undefined>) => {
  // The caret cell is the whole cluster at the caret — a flag, an emoji with its
  // modifiers — never one code point of it.
  const at = value.slice(caret, nextGrapheme(value, caret));
  return h(Box, { flexDirection: 'row', width: '100%', selectable: false },
    h(Text, { bold: true, color: m.accent }, prompt),
    h(Text, { wrap: 'truncate' }, value.slice(0, caret)),
    h(Text, { inverse: true }, at || ' '),
    h(Text, { wrap: 'truncate' }, value.slice(caret + at.length)));
};

// The session picker's key table: the scope decides what acts. An archived row is
// never opened or moved (both refuse there), so the archived scope's table names
// neither. The drawn row is `fitHints(table, inner)`; the `?` dialog lists the table.
export function pickerHintTable(picker: PickerState): Hint[] {
  if (picker.mode === 'rename') return [
    { cap: CAP.enter, label: 'save' },
    { cap: CAP.esc, label: 'back' },
  ];
  if (picker.mode === 'scope') return [
    { cap: CAP.upDown, label: 'pick' },
    { cap: CAP.enter, label: 'start the session' },
    { cap: CAP.esc, label: 'back' },
  ];
  const archived = picker.scope === 'archived';
  return [
    { cap: CAP.upDown, label: 'pick' },
    ...(archived ? [] : [{ cap: CAP.enter, label: 'open' }]),
    { cap: CAP.esc, label: 'close' },
    { cap: CAP.tab, label: nextScope(picker.scope) },
    { cap: CAP.pickNew, label: 'new' },
    { cap: CAP.pickRename, label: 'rename' },
    ...(archived ? [] : [{ cap: CAP.pickMove, label: 'move' }]),
    { cap: CAP.pickArchive, label: archived ? 'unarchive' : 'archive' },
    { cap: CAP.pickDelete, label: 'delete' },
  ];
}

// The `^N` scope chooser: the session picker's frame, its rows the scope choices the
// filter leaves (`session-picker.ts` `scopeChoices`); a click moves the cursor as ↑/↓ do.
function renderScopeChooser({ width, height, theme, picker, error, docked, focused, hover, onPickRow, keyHelp }: {
  width: number;
  height: number;
  theme: Theme | undefined;
  picker: PickerState;
  error: string | null;
  docked: boolean;
  focused: boolean;
  hover: boolean;
  onPickRow?: (index: number) => void;
  keyHelp: boolean;
}) {
  const boxW = width;
  const boxH = height;
  const m = theme?.chat ?? {};
  const inner = Math.max(1, boxW - 4);
  const choices = choiceMatches(picker);
  const line = error ? `⚠ ${error}` : picker.notice;
  const listRows = Math.max(1, boxH - 4 - 4 - (line ? 1 + textRows(line, inner) : 0));
  const rows = choices.map((c, i) => {
    const active = i === picker.choiceCursor;
    return h(ListRow, { key: c.name ?? '(none)', hover: hover && !!onPickRow, onClick: onPickRow ? () => onPickRow(i) : undefined,
      draw: (lit: boolean) => [
        h(Text, { key: 'mark', bold: true, color: m.accent, selectable: false }, active ? '› ' : '  '),
        h(Box, { key: 'title', flexShrink: 0, overflow: 'hidden', minWidth: Math.min(cellWidth(c.label), Math.floor((inner - 2) / 2)) },
          h(Text, { wrap: 'truncate', bold: active, underline: lit, color: active ? m.accent : undefined }, c.label)),
        c.note ? h(Box, { key: 'note', flexShrink: 1000, overflow: 'hidden' }, h(Text, { dim: true, selectable: false, wrap: 'truncate' }, `  ${c.note}`)) : null] });
  });
  const offset = windowAround(rows, picker.choiceCursor, listRows).start;
  const heading = `${ASSISTANT_MARK} Flow Assist · New session · scope`;
  const field = pickerField('filter ❯ ', picker.choiceFilter, picker.choiceCaret, m);
  const hintTable = pickerHintTable(picker);
  const hint = fitHints(hintTable, inner).row;
  const box = h(Box, docked ? { width, height, flexDirection: 'column' } : overlay(width, height),
    h(Box, {
      border: 'round', backgroundColor: m.bg, color: m.text, borderBackgroundColor: m.bg,
      borderColor: chatFrameBorder(m, focused), borderTitle: cutStep(heading, Math.max(0, boxW - 4)),
      width: boxW, height: boxH, padding: 1, flexDirection: 'column', gap: 1, overflow: 'hidden', selectionScope: true,
    },
      h(ScrollBox, { flexGrow: 1, flexShrink: 1, flexDirection: 'column', scrollbar: true, isActive: false, offset },
        rows.length ? rows : h(Text, { dim: true }, picker.choiceFilter ? `Nothing matches «${picker.choiceFilter}»` : 'No scopes to choose.')),
      line ? h(Text, { color: error ? m.danger : m.warn, wrap: 'wrap' }, line) : null,
      h(Box, { flexDirection: 'column', width: '100%', flexShrink: 0, backgroundColor: m.fieldBg }, field),
      hint ? h(Text, { dim: true, wrap: 'truncate', selectable: false }, hint) : null));
  return keyHelp ? h(Fragment, null, box, renderKeyHelp({ width, height, theme, hints: hintTable, docked })) : box;
}

export function renderSessionPicker({ width, height, theme, picker, now = Date.now(), error = null, docked = false, focused = true, hover = false, onPickRow, keyHelp = false }: {
  width: number;
  height: number;
  theme: Theme | undefined;
  picker: PickerState;
  now?: number;
  error?: string | null;
  docked?: boolean;
  focused?: boolean;
  hover?: boolean;
  // A click on a row (list mode only): the cursor goes there.
  onPickRow?: (index: number) => void;
  // The mini key dialog is up over the picker (`?` on an empty filter).
  keyHelp?: boolean;
}) {
  // The `^N` chooser: which scope the new session runs under. The same frame as the list,
  // its rows the choices the filter leaves.
  if (picker.mode === 'scope') return renderScopeChooser({ width, height, theme, picker, error, docked, focused, hover, onPickRow, keyHelp });
  // The picker takes the conversation's place: the whole area it is given.
  const boxW = width;
  const boxH = height;
  const m = theme?.chat ?? {};
  const groups = pickerGroups(picker);
  // A row takes a click only while the list is what the keys move — not while the
  // rename field holds them.
  const pick = picker.mode === 'list' ? onPickRow : undefined;
  const shown = groups.flatMap((g) => g.rows);
  const archived = picker.scope === 'archived';
  const grouped = picker.scope !== 'project';
  // How many the scope holds before the filter: its own rows, archived ones apart.
  const total = pickerGroups({ ...picker, filter: '' }).reduce((n, g) => n + g.rows.length, 0);
  const inner = Math.max(1, boxW - 4);
  const projectName = (p: string | null) => (p ? tildePath(p) : 'no project');
  const message = error ? `⚠ ${error}` : picker.notice;
  // The arm `^x` set, said in the notice's own row: which row the second `^x` deletes.
  // The line is the renderer's — the state holds only the row's id and the time — and
  // the notice, when there is one, speaks instead. The arm is drawn only inside its
  // window: past it the second `^x` would only arm afresh, so the line is gone.
  const armLive = !!picker.armed && now - picker.armed.at < PICKER_ARMED_MS;
  const armedRow = !message && armLive ? picker.rows.find((r) => r.id === picker.armed!.id) : undefined;
  const armedLine = armedRow
    ? `${CAP.pickDelete} again to delete «${cutStep(armedRow.title || '(untitled)', Math.max(1, inner - cellWidth(`${CAP.pickDelete} again to delete «»`)))}»`
    : null;
  const line = message || armedLine;
  // The rows the list gets: the frame's border and padding (4), the field and the hint,
  // and the notice when there is one (as many rows as it wraps to) — each with the gap
  // above it. The list scrolls so the cursor stays in view; the bar says there is more.
  const listRows = Math.max(1, boxH - 4 - 4 - (line ? 1 + textRows(line, inner) : 0));
  const today = new Date(now);
  const sessionRow = (r: SessionRow, i: number) => {
    const active = i === picker.cursor;
    const meta = `${sessionWhen(r.updatedAt, today)} · ${formatBytes(r.bytes)} · ${r.turns} msg${r.turns === 1 ? '' : 's'}`;
    const title = r.title || '(untitled)';
    // Whose it is and what it is doing, in a word: archived (and when), this chat's own
    // (and what it is doing), one held here for its background tasks (and what it is
    // doing), another process's, an answer not seen yet; nothing when it is idle.
    const status = rowStatus(r);
    // The declaration, as it is: the run's late stamps first (`recovered —`, `caught up
    // —`), then `done`/`failed` and the summary's first words. A declaration is not a
    // terminal state — while the row's status is `working` the cell says `working —`
    // FIRST, so `done` is never drawn as "finished now".
    const declared = r.outcome
      ? {
          text: `${status === 'working' ? 'working — ' : ''}${outcomeStamps(r.outcome)}${r.outcome.status}${r.outcome.summary ? ` — ${redactSecrets(r.outcome.summary)}` : ''}`,
          style: r.outcome.status === 'failed' ? { color: m.warn } : { color: m.assistantAccent },
        }
      : null;
    const mark = r.archived ? { text: `archived ${sessionWhen(r.archived, today)}`, style: { dim: true } }
      : status === 'held' ? { text: 'in use elsewhere', style: { color: m.warn } }
      : r.lock === 'ours' ? { text: status === 'idle' ? 'this chat' : `this chat · ${status}`, style: status === 'waiting' ? { color: m.warn } : { dim: true } }
      : r.lock === 'here' ? { text: status === 'idle' ? 'here' : `here · ${status}`, style: status === 'waiting' ? { color: m.warn } : { dim: true } }
      : status === 'done' ? { text: 'done', style: { color: m.assistantAccent } }
      : null;
    // A run's row names where it came from — `pipeline · schedule 09:00` and the like;
    // an ordinary session's row has no source line.
    const source = sourceWords(r.source);
    // The title is what a person picks by, so it keeps up to half the row; the meta gives
    // way first (it shrinks far faster), then the declaration, then the source line, then
    // whose it is — each cut, never pushed off.
    return h(ListRow, { key: r.id, hover: hover && !!pick, onClick: pick ? () => pick(i) : undefined,
      // This chat's own row sits on the person's ground with its own ink (a row that
      // paints a ground sets its ink) — with the cursor's `›` and title over it as ever.
      style: r.lock === 'ours' ? { backgroundColor: m.userBg, color: m.text } : undefined,
      draw: (lit: boolean) => [
      h(Text, { key: 'mark', bold: true, color: m.accent, selectable: false }, active ? '› ' : '  '),
      h(Box, { key: 'title', flexGrow: 1, flexShrink: 1, overflow: 'hidden', minWidth: Math.min(cellWidth(title), Math.floor((inner - 2) / 2)) },
        h(Text, { wrap: 'truncate', bold: active, underline: lit, color: active ? m.accent : undefined }, title)),
      source ? h(Box, { key: 'source', flexShrink: 10, overflow: 'hidden' }, h(Text, { dim: true, selectable: false, wrap: 'truncate' }, `  ${source}`)) : null,
      declared ? h(Box, { key: 'outcome', flexShrink: 20, overflow: 'hidden' }, h(Text, { ...declared.style, selectable: false, wrap: 'truncate' }, `  ${declared.text}`)) : null,
      mark ? h(Box, { key: 'whose', flexShrink: 1, overflow: 'hidden' }, h(Text, { ...mark.style, selectable: false, wrap: 'truncate' }, `  ${mark.text}`)) : null,
      h(Box, { key: 'meta', flexShrink: 1000, overflow: 'hidden' }, h(Text, { dim: true, selectable: false, wrap: 'truncate' }, `  ${meta}`))] });
  };
  // Every session: each project's rows under its path, a dim header (its end kept when
  // it is cut — the end says which project). The offset counts drawn lines, headers
  // too, so the cursor's row stays in view.
  const lines: ReactNode[] = [];
  let cursorLine = 0;
  let at = 0;
  for (const g of groups) {
    if (grouped) lines.push(h(Text, { key: `project:${g.project ?? ''}`, dim: true, bold: true, selectable: false, wrap: 'truncate' }, cutLeft(projectName(g.project), inner)));
    for (const r of g.rows) {
      if (at === picker.cursor) cursorLine = lines.length;
      lines.push(sessionRow(r, at++));
    }
  }
  const offset = windowAround(lines, cursorLine, listRows).start;
  const count = shown.length === total ? `${total}` : `${shown.length} of ${total}`;
  // The project's path gives way first, from its start: its end names the project.
  const headRoom = Math.max(0, boxW - 4);
  const headStart = `${ASSISTANT_MARK} Flow Assist · Sessions · ${count} · `;
  const heading = picker.scope === 'project' ? `${headStart}${cutLeft(projectName(picker.project), Math.max(8, headRoom - cellWidth(headStart)))}`
    : `${ASSISTANT_MARK} Flow Assist · Sessions · ${archived ? 'archived' : 'all'} · ${count}`;
  // The rows the `all` scope holds — what the project scope's way out counts.
  const live = picker.rows.filter((r) => !r.archived).length;
  const archivedCount = picker.rows.length - live;
  // The Tab glyphs for walking the scope ring from one scope to another, so an empty
  // scope's way out names the exact presses that lead there.
  const tabSteps = (from: PickerScope, to: PickerScope): string => {
    let steps = 0;
    for (let s = from; s !== to; s = nextScope(s)) steps++;
    return CAP.tab.repeat(steps);
  };
  // `No saved sessions yet.` only when there are none at all: a scope emptied by the
  // archive says where its rows went instead of denying them.
  const empty = picker.filter && total ? `Nothing matches «${picker.filter}»`
    : archived ? 'No archived sessions.'
    : picker.scope === 'project'
      ? live ? `No sessions in this project yet — ${tabSteps('project', 'all')} shows all ${live}`
        : archivedCount ? `No sessions in this project yet — ${tabSteps('project', 'archived')} shows archived ${archivedCount}`
        : 'No saved sessions yet.'
      : archivedCount ? `No live sessions yet — ${tabSteps('all', 'archived')} shows archived ${archivedCount}`
      : 'No saved sessions yet.';
  const field = picker.mode === 'rename'
    ? pickerField('title ❯ ', picker.name, picker.nameCaret, m)
    : pickerField('filter ❯ ', picker.filter, picker.caret, m);
  // The drawn row keeps the tokens that fit whole; `Esc close` comes before the
  // picker's own keys, so the way out is not what falls off in a narrow panel.
  const hintTable = pickerHintTable(picker);
  const hint = fitHints(hintTable, inner).row;
  const pickerBox = h(Box, docked ? { width, height, flexDirection: 'column' } : overlay(width, height),
    h(Box, {
      border: 'round',
      backgroundColor: m.bg,
      color: m.text,
      borderBackgroundColor: m.bg,
      borderColor: chatFrameBorder(m, focused),
      borderTitle: cutStep(heading, headRoom),
      width: boxW,
      height: boxH,
      padding: 1,
      flexDirection: 'column',
      gap: 1,
      overflow: 'hidden',
      selectionScope: true,
    },
      // Keys are the picker's (`isActive: false`): the offset follows the cursor.
      h(ScrollBox, { flexGrow: 1, flexShrink: 1, flexDirection: 'column', scrollbar: true, isActive: false, offset },
        shown.length ? lines : h(Text, { dim: true }, empty)),
      line ? h(Text, { color: error ? m.danger : m.warn, wrap: 'wrap' }, line) : null,
      h(Box, { flexDirection: 'column', width: '100%', flexShrink: 0, backgroundColor: m.fieldBg }, field),
      hint ? h(Text, { dim: true, wrap: 'truncate', selectable: false }, hint) : null));
  return keyHelp
    ? h(Fragment, null, pickerBox, renderKeyHelp({ width, height, theme, hints: hintTable, docked }))
    : pickerBox;
}

// ─── A plugin command's panel (pure render) ────────────────────────────────────
// `/mcp` and the like: a plugin's list in the chat's own frame — the same wherever the
// chat is, as the session picker. One row per item, each ONE terminal line: the
// cursor mark, the text, the detail dim (or in its tone's colour) and cut first; a group
// header row is dim throughout and no key runs on it. The notice under the list, then the
// keys: the panel's own and the plugin's. The window look stands in the conversation's
// place; a spec with `look: 'bottom'` is the same panel drawn as a sheet inside the chat's
// own frame, in the field strip's place. The state and what a key does are
// src/assistant/command-panel.ts.
export type CommandPanelView = {
  title: string;
  rows: Array<{ id: string; text: string; detail?: string; tone?: 'ok' | 'warn' | 'error'; kind?: 'group' }>;
  cursor: number;
  notice: string;
  empty: string;
  keys: Array<{ cap: string; label: string }>;
  // A panel opened over another: Esc goes back rather than closing.
  nested?: boolean;
  // Where it is drawn: the window in the conversation's place (the default), or a sheet
  // inside the chat's frame, in the field strip's place.
  look?: 'window' | 'bottom';
  // The sheet's tabs, drawn at its head when there are any.
  tabs?: Array<{ label: string; current: boolean }>;
  // ↑ on the first row is the way out (`PanelSpec.upAtTopCloses`): the hint names the
  // close there instead of only the move.
  upAtTopCloses?: boolean;
};

// The list's rows for a command panel — the window look and the bottom sheet share
// them, so their marks, tones and text column cannot drift apart.
function commandPanelLines(panel: CommandPanelView, m: Record<string, string | undefined>, inner: number, hover: boolean, onPickRow?: (index: number) => void) {
  const toneColor = (tone?: string) => (tone === 'ok' ? m.ok : tone === 'warn' ? m.warn : tone === 'error' ? m.danger : undefined);
  // The texts form a column as wide as the widest, up to half the row, so the details
  // line up.
  const textCol = Math.min(Math.max(0, ...panel.rows.map((r) => cellWidth(r.text))), Math.floor((inner - 2) / 2));
  return panel.rows.map((r, i) => {
    const active = i === panel.cursor;
    const color = toneColor(r.tone);
    return h(ListRow, { key: r.id, hover: hover && !!onPickRow, onClick: onPickRow ? () => onPickRow(i) : undefined, draw: (lit: boolean) => [
      h(Text, { key: 'mark', bold: true, color: m.accent, selectable: false }, active ? '› ' : '  '),
      h(Box, { key: 'text', flexShrink: 0, overflow: 'hidden', width: textCol },
        h(Text, { wrap: 'truncate', bold: active, underline: lit, dim: r.kind === 'group', color: active ? m.accent : undefined }, r.text)),
      r.detail ? h(Box, { key: 'detail', flexShrink: 1000, overflow: 'hidden' }, h(Text, { ...(color ? { color } : { dim: true }), wrap: 'truncate' }, `  ${r.detail}`)) : null] });
  });
}

// What Esc does on a command panel: back to the panel under it, else out of the panel —
// the word the panel's hint gives it, and the one a watch's foot above the sheet uses.
const panelEscWord = (panel: CommandPanelView): string => (panel.nested ? 'back' : 'close');

// The panel's key table. A strip says `←→ tabs` when both arrows are declared and
// folds them into that token; the tabs' arrows are said once, never twice. A panel
// that closes on ↑ names the close on its first row, and the plain move everywhere
// else. The drawn row is `fitHints(table, inner)`; the `?` dialog lists the table.
function commandPanelHintTable(panel: CommandPanelView, strip: boolean): Hint[] {
  const tabs = panel.tabs ?? [];
  const keys = panel.keys;
  const tabArrows = tabs.length > 0 && keys.some((k) => k.cap === keyGlyph('left')) && keys.some((k) => k.cap === keyGlyph('right'));
  const closes = !!panel.upAtTopCloses && panel.cursor === 0;
  const pickHints: Hint[] = panel.rows.length === 0 ? []
    : closes ? (panel.rows.length > 1 ? [{ cap: keyGlyph('up'), label: 'close' }, { cap: keyGlyph('down'), label: 'pick' }] : [{ cap: keyGlyph('up'), label: 'close' }])
    : panel.rows.length > 1 ? [{ cap: CAP.upDown, label: 'pick' }] : [];
  const out: Hint[] = [{ cap: CAP.esc, label: panelEscWord(panel) }];
  if (strip && tabArrows) out.push({ cap: CAP.leftRight, label: 'tabs' });
  out.push(...pickHints);
  for (const k of keys) {
    if (strip && tabArrows && (k.cap === keyGlyph('left') || k.cap === keyGlyph('right'))) continue;
    out.push({ cap: k.cap, label: k.label });
  }
  return out;
}

function commandPanelHint(panel: CommandPanelView, strip: boolean, inner: number): string {
  return fitHints(commandPanelHintTable(panel, strip), inner).row;
}

// The bottom look's sheet: the panel drawn inside the chat's own box in the field strip's
// place — the tabs, a dim rule under them, the list (a ScrollBox following the cursor
// with `isActive: false`), and the hint (the panel's message takes its row). No frame of
// its own: the chat's border and title already stand around it. The ground is the
// field's own. `boxH` is the box the sheet is measured in: the chat's box less the rows
// that stand above the sheet inside its column (`stripFootRows`).
function renderCommandStrip({ panel, error = null, m, inner, boxH, hover, onPickRow }: {
  panel: CommandPanelView;
  error?: string | null;
  m: Record<string, string | undefined>;
  inner: number;
  boxH: number;
  hover: boolean;
  onPickRow?: (index: number) => void;
}) {
  const tabs = panel.tabs ?? [];
  const sheet = stripSheetRows(boxH, tabs.length, panel.rows.length);
  if (sheet.height <= 0) return null;
  const message = error ? `⚠ ${error}` : panel.notice;
  const lines = commandPanelLines(panel, m, inner, hover, onPickRow);
  const offset = windowAround(lines, panel.cursor, Math.max(1, sheet.listRows)).start;
  const hint = commandPanelHint(panel, true, inner);
  return h(Box, {
    key: 'command-strip',
    flexDirection: 'column',
    width: '100%',
    height: sheet.height,
    flexShrink: 0,
    overflow: 'hidden',
    ...(m.fieldBg ? { backgroundColor: m.fieldBg } : {}),
  },
    sheet.tabs ? tabRow(tabs, inner, 'strip') : null,
    sheet.rule ? h(Text, { key: 'strip-rule', dim: true, wrap: 'truncate', selectable: false }, '─'.repeat(inner)) : null,
    // Keys are the panel's (`isActive: false`): the offset follows the cursor. A sheet
    // with no row for its list draws none, so the hint keeps its place.
    sheet.listRows > 0 ? h(ScrollBox, { flexGrow: 1, flexShrink: 1, flexDirection: 'column', scrollbar: true, isActive: false, offset },
      lines.length ? lines : h(Text, { dim: true }, panel.empty || 'Nothing to show.')) : null,
    sheet.hint ? h(Text, message
      ? { color: error || message.startsWith('⚠') ? m.danger : m.warn, wrap: 'truncate', selectable: false }
      : { dim: true, wrap: 'truncate', selectable: false }, message || hint) : null,
  );
}

export function renderCommandPanel({ width, height, theme, panel, error = null, fullscreen = false, docked = false, focused = true, plain = false, hover = false, onPickRow, keyHelp = false }: {
  width: number;
  height: number;
  theme: Theme | undefined;
  panel: CommandPanelView;
  error?: string | null;
  fullscreen?: boolean;
  docked?: boolean;
  focused?: boolean;
  // A panel that is not the chat's own (the `:` line's over the plugin's side): its
  // frame keeps the plain border rather than the chat's accent.
  plain?: boolean;
  hover?: boolean;
  // A click on a row: the cursor goes there.
  onPickRow?: (index: number) => void;
  // The mini key dialog is up over the panel.
  keyHelp?: boolean;
}) {
  const boxW = chatBoxWidth(width, fullscreen);
  const boxH = chatBoxHeight(height, fullscreen);
  const m = theme?.chat ?? {};
  const inner = Math.max(1, boxW - 4);
  const message = error ? `⚠ ${error}` : panel.notice;
  // The bottom look is the chat's own sheet (`renderCommandStrip`): no frame, no title,
  // no overlay — the chat draws it inside its own box.
  if (panel.look === 'bottom') {
    return renderCommandStrip({ panel, error, m, inner, boxH, hover, onPickRow });
  }
  const listRows = Math.max(1, boxH - 4 - 2 - (message ? 1 + textRows(message, inner) : 0));
  const lines = commandPanelLines(panel, m, inner, hover, onPickRow);
  const offset = windowAround(lines, panel.cursor, listRows).start;
  const hintTable = commandPanelHintTable(panel, false);
  const hint = fitHints(hintTable, inner).row;
  // The window's frame: the chat box's frame, with the panel's own title on it.
  const framed = h(Box, {
    border: 'round',
    backgroundColor: m.bg,
    color: m.text,
    borderBackgroundColor: m.bg,
    borderColor: chatFrameBorder(m, focused, plain),
    borderTitle: cutStep(`${ASSISTANT_MARK} Flow Assist · ${panel.title}`, Math.max(0, boxW - 4)),
    width: boxW,
    height: boxH,
    padding: 1,
    flexDirection: 'column',
    gap: 1,
    overflow: 'hidden',
    selectionScope: true,
  },
    h(ScrollBox, { flexGrow: 1, flexShrink: 1, flexDirection: 'column', scrollbar: true, isActive: false, offset },
      lines.length ? lines : h(Text, { dim: true }, panel.empty || 'Nothing to show.')),
    message ? h(Text, { color: error || message.startsWith('⚠') ? m.danger : m.warn, wrap: 'wrap' }, message) : null,
    h(Text, { dim: true, wrap: 'truncate', selectable: false }, hint));
  const box = h(Box, docked ? { width, height, flexDirection: 'column' as const } : overlay(width, height), framed);
  return keyHelp ? h(Fragment, null, box, renderKeyHelp({ width, height, theme, hints: hintTable, docked })) : box;
}

// ─── The chat, collapsed ──────────────────────────────────────────────────────
// A docked chat folded away still says what its turn is doing: on the plugin's bottom
// row when the panel was on the right, on the one row a bottom panel keeps. The same
// facts as the chat's own status line — the spinner, the seconds of what runs now, the
// tool or the request's word with the same shimmer — and the key that brings it back.
// Null when nothing runs. A y/n or a question the turn is waiting on wins over all of
// it: folding the chat away is not an answer, and the person is the one holding it up.
export function renderChatStatus({ theme, streaming, toolLabel = '', phase = 'writing', verb = '', elapsed = 0, keyHint = '', waiting = false, question = false }: {
  theme: Theme | undefined;
  streaming: boolean;
  toolLabel?: string;
  phase?: 'thinking' | 'writing';
  verb?: string;
  elapsed?: number;
  // `^] chat` — from the binding, empty when it is unbound.
  keyHint?: string;
  // A y/n or a question is pending.
  waiting?: boolean;
  // The question that waits is still held by the person's typing: it has not taken the
  // field's place yet, and the strip says which of the two it waits on.
  question?: boolean;
}) {
  const m = theme?.chat ?? {};
  if (waiting) {
    return h(Text, { key: 'chat-status', color: m.warn, wrap: 'truncate', selectable: false }, `? ${question ? 'a question is waiting' : 'waiting for you'}${keyHint ? ` · ${keyHint}` : ''}`);
  }
  if (!streaming && !toolLabel) return null;
  return h(Box, { key: 'chat-status', flexDirection: 'row', flexShrink: 0, selectable: false },
    h(Text, { dim: true }, `${spin(elapsed)} ${formatDuration(elapsed)} · `),
    h(Shimmer, {
      color: toolLabel ? m.accent : phase === 'thinking' ? m.thought : m.assistantAccent,
      highlight: TOOL_PULSE(m), width: 4, interval: 70, direction: 'ltr', running: true,
      children: toolLabel || `${verb || VERBS[0]}…`,
    }),
    keyHint ? h(Text, { dim: true }, ` · ${keyHint}`) : null);
}

// The collapsed chat's status as the App draws it on the plugin's footer row: a
// component that redraws ITSELF as the seconds tick, reading the chat's latest status
// through `read` — so a running turn does not redraw the whole App, the plugin's
// surface with it, several times a second. `live` false (a status that does not change
// by itself: waiting on the person) sets no timer. Module-level, so its type is stable
// and it is never mounted anew.
function LiveStatus({ read, live }: { read: () => ReactNode; live: boolean }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => tick((n) => n + 1), 120);
    return () => clearInterval(t);
  }, [live]);
  return (read() ?? null) as never;
}
export const liveChatStatus = (read: () => ReactNode, live: boolean) => h(LiveStatus, { key: 'chat-status', read, live });

// The one row a collapsed bottom panel keeps: the chat's name, and either its running
// turn's status or how to bring it back.
export function renderChatStrip({ width, theme, status, keyHint = '', unread = 0 }: {
  width: number;
  theme: Theme | undefined;
  status: ReactNode;
  keyHint?: string;
  unread?: number;
}) {
  const m = theme?.chat ?? {};
  return h(Box, { width, height: 1, flexDirection: 'row', backgroundColor: m.bg, overflow: 'hidden', selectable: false },
    h(Text, { bold: true, color: m.assistantAccent }, ` ${ASSISTANT_MARK} `),
    h(Text, { bold: true }, 'Flow Assist'),
    unread ? h(Text, { color: m.bgAccent }, ` · ◆ ${unread} new`) : null,
    status
      ? [h(Text, { key: 'sep', dim: true }, ' · '), status]
      : keyHint ? h(Text, { dim: true, wrap: 'truncate' }, ` · ${keyHint}`) : null);
}

// `/context` — the window as a field of cells beside a legend, in the field's place
// like a write confirmation: a look at the conversation, not a message in it. The
// colours only tell the parts apart; the legend carries the same glyph in the same
// colour, so it reads without them too (each row names its part).
const PART_KEYS: Record<string, string> = {
  instructions: 'ctxInstructions', tools: 'ctxTools', memory: 'ctxMemory', plan: 'ctxPlan', summary: 'ctxSummary', 'on screen': 'ctxScreen', messages: 'ctxMessages', images: 'ctxImages',
};
function renderContextPanel(r: ContextReading, m: Record<string, string | undefined>, wrap: number, cacheLine = '', recallLine = '') {
  const bg = m.bg;
  const partColor = (label: string) => m[PART_KEYS[label]!];
  const cells = contextGrid(r);
  const warn = r.ratio >= CONTEXT_WARN_AT;
  const gridRows = Array.from({ length: GRID_ROWS }, (_, y) => cells.slice(y * GRID_COLS, (y + 1) * GRID_COLS));
  const cell = (c: GridCell, i: number) => h(Text, c.label ? { key: i, color: partColor(c.label) } : { key: i, dim: true }, `${c.glyph} `);
  const grid = h(Box, { flexDirection: 'column', flexShrink: 0 },
    gridRows.map((row, y) => h(Box, { key: y, flexDirection: 'row' }, row.map(cell))));
  const legend = h(Box, { flexDirection: 'column', flexShrink: 1 },
    contextLegend(r).map((l, i) => h(Box, { key: i, flexDirection: 'row' },
      h(Text, l.label ? { color: partColor(l.label) } : { dim: true }, `${l.label ? CELL_FULL : CELL_FREE} `),
      h(Text, { wrap: 'truncate' }, l.text))));
  // The grid is 40 cells wide; beside it the legend needs ~26. Narrower — stack them.
  const sideBySide = wrap >= GRID_COLS * 2 + 30;
  return h(Box, { flexDirection: 'column', width: '100%', gap: 1, border: 'round', paddingX: 1, borderColor: warn ? m.warn : undefined, backgroundColor: bg },
    h(Box, { flexDirection: 'row' },
      h(Text, { bold: true }, 'Context  '),
      h(Text, warn ? { color: m.warn } : {}, contextHeading(r))),
    h(Box, { flexDirection: sideBySide ? 'row' : 'column', gap: sideBySide ? 3 : 1 }, grid, legend),
    h(Text, { dim: true, wrap: 'truncate' }, contextFootnote(r)),
    cacheLine ? h(Text, { dim: true, wrap: 'truncate' }, cacheLine) : null,
    recallLine ? h(Text, { dim: true, wrap: 'truncate' }, recallLine) : null,
    h(Text, { dim: true, wrap: 'truncate', selectable: false }, `/compact summarises · /clear starts over · window: the model's · ${CAP.esc} / ${CAP.enter} close`));
}

// `/diff` — the working tree in a panel of its own: a header per section, a row per
// file, and the whole hunks of every file that is open. Each row is ONE terminal line
// (`wrap: 'truncate'`, the house rule for the chat's chrome): a hunk is drawn row by
// row and never laid out as markdown, which would wrap a long line into a second row.
//
// Pure: the chat hands over what `workingTreeDiff` answered, what the person folded and
// which file the cursor is on; nothing here reads the tree, the clock or the config.
//
// What the chat hands over for `/diff`: the sections of the walk, the files the person
// folded and the files they marked reviewed (both `diffFileKey(root, path)` of them),
// where the cursor rests, which source the walk reads, the one-file view, the caps of
// the panel's own keys, whether a walk is still running, and the two honest nothings
// (`gitless`, `failed`).
// What a walk reads: the three git modes and the turn's own reports.
export type DiffSource = 'branch-local' | 'committed' | 'worktree' | 'turn';
export interface DiffPanelView {
  sections: DiffSection[];
  collapsed: ReadonlySet<string>;
  cursor: DiffCursor | null;
  // A deliberate move-event the cursor's identity does not show: the one-file
  // toggle bumps it on either flip, and `DiffBody` scrolls the cursor's row into
  // view the same path a cursor move takes. A refresh bumps it never, so the view
  // stays where the person reads.
  scrollNonce?: number;
  source: DiffSource;
  reviewed: ReadonlySet<string>;
  single: boolean;
  // What `host.keyCap` answered per action of the panel's keys, plus the fixed keys'
  // own glyphs (`escape`'s from `keyGlyph`) — the only spellings of a key the hint row
  // ever draws.
  caps: Record<string, string>;
  loading?: boolean;
  gitless: boolean;
  failed: boolean;
  // A click on a file's block folds it: `foldDiffFile` in the chat, which also puts
  // the cursor on the file. Absent — the rows take no click.
  onFold?: (fileKey: string) => void;
}

// The one key a file is known by everywhere in the panel — the items, the drawn rows,
// the fold set and the reviewed marks all read it. `key` is the name the file is known
// by when the drawn path is not it (`turn-diff.ts`'s index keys).
const fileItemKey = (s: DiffSection, f: FileDiff): string => diffFileKey(s.root, f.key ?? f.path);

// The files the panel shows, in the order ↑/↓ walk them: root by root, as drawn.
export function diffPanelFileKeys(sections: DiffSection[]): string[] {
  const keys: string[] = [];
  for (const s of sections) for (const f of s.files) keys.push(fileItemKey(s, f));
  return keys;
}

// Where the cursor rests: a file's own row (`hunk: -1`) or a hunk's first row
// (`hunk >= 0`, its index among the groups of `diffRowGroups`). `fileKey` is
// `diffFileKey(root, f.key ?? f.path)`, the same key the fold set and the body read.
export type DiffCursor = { fileKey: string; hunk: number };

// Every row the cursor rests on, in the drawn order: a file's item, then one item per
// hunk start under it. A folded file and a file with nothing drawn under it
// (`binary`, `too large`) draw their row alone, so that row is all they offer the
// cursor. A cut record keeps its kept hunks drawn — so they are its items. The rule
// is the draw's own: an item per drawn row of interest, so rows and items never
// disagree.
export function diffPanelItems(sections: DiffSection[], collapsed: ReadonlySet<string>): DiffCursor[] {
  const items: DiffCursor[] = [];
  for (const s of sections) for (const f of s.files) {
    const fileKey = fileItemKey(s, f);
    items.push({ fileKey, hunk: -1 });
    if (collapsed.has(fileKey) || f.note === 'binary' || f.note === 'too large') continue;
    diffRowGroups(f.hunks).forEach((_, hunk) => items.push({ fileKey, hunk }));
  }
  return items;
}

// One kind of cursor row over `diffPanelItems`' order: one row of the kind per call,
// `step`'s sign the direction — the next (`step > 0`) or previous (`step < 0`) row of
// that kind from where the cursor rests. Its own row is the anchor, so from a file's
// row a hunk move lands on that file's first hunk. The walk is clamped at both ends —
// a move past the end stays put — and from no cursor at all it goes to the end the
// step points toward. A row `items` no longer holds (a refresh took it away) leaves
// the cursor where it is.
function moveCursor(items: DiffCursor[], kind: (c: DiffCursor) => boolean, at: DiffCursor | null, step: number): DiffCursor | null {
  const rows = items.filter(kind);
  if (!rows.length || !step) return at;
  if (at === null) return step > 0 ? rows[0]! : rows[rows.length - 1]!;
  const anchor = items.findIndex((c) => c.fileKey === at.fileKey && c.hunk === at.hunk);
  const way = anchor < 0 ? [] : step > 0 ? items.slice(anchor + 1).filter(kind) : items.slice(0, anchor).filter(kind).reverse();
  return way[0] ?? at;
}

// The move over the file rows.
export function diffFileMove(items: DiffCursor[], at: DiffCursor | null, step: number): DiffCursor | null {
  return moveCursor(items, (c) => c.hunk === -1, at, step);
}

// The move over the hunk starts; with none in the walk the cursor is unchanged.
export function diffHunkMove(items: DiffCursor[], at: DiffCursor | null, step: number): DiffCursor | null {
  return moveCursor(items, (c) => c.hunk >= 0, at, step);
}

// The ends of the walk.
export function diffFirstItem(items: DiffCursor[]): DiffCursor | null {
  return items[0] ?? null;
}
export function diffLastItem(items: DiffCursor[]): DiffCursor | null {
  return items[items.length - 1] ?? null;
}

// What is compared, in the words the header's tail carries. The provider answers
// `base`; this is what the panel calls it.
function sourceTail(source: DiffSource, base: string): string {
  if (source === 'turn') return 'last turn';
  if (source === 'worktree') return 'vs HEAD — working tree only';
  return source === 'committed' ? `vs ${base} — committed only` : `vs ${base}`;
}

// The panel's ONE walk: the rows it draws, which row the cursor rests on (-1 — that
// row is not drawn, as a refresh that took it away leaves it), and where each of the
// caller's items draws (`itemRows[i]` — -1 when the body does not draw it). The drawn
// rows, the panel's list and the chat's keys all read this, so a row and a key cannot
// disagree.
export function diffPanelBody(p: {
  sections: DiffSection[];
  collapsed: ReadonlySet<string>;
  cursor: DiffCursor | null;
  // The rows of interest in the drawn order — the caller computes them with
  // `diffPanelItems`. `itemRows` answers per item where it rests among `rows`.
  items: DiffCursor[];
  source: DiffSource;
  reviewed: ReadonlySet<string>;
  single: boolean;
  caps: Record<string, string>;
  wrap: number; // the panel's inner width
  loading?: boolean;
  gitless: boolean;
  failed: boolean;
  // A click on a file's block folds it, as ⏎ does: the fold a person reaches for
  // without knowing a key. Absent — the rows simply take no click.
  onFold?: (fileKey: string) => void;
  palette?: Record<string, string | undefined>;
}): { rows: ReactNode[]; cursorRow: number; itemRows: number[] } {
  const m = p.palette ?? {};
  const inner = Math.max(10, p.wrap || 10);
  const rows: ReactNode[] = [];
  // Where each item draws, and where the cursor rests. Both are recorded where the
  // row of interest is pushed — ONE walk, so neither can point at another row.
  const itemRows = p.items.map(() => -1);
  const itemAt = new Map<string, number[]>();
  p.items.forEach((it, i) => {
    const at = itemAt.get(`${it.fileKey}\u0000${it.hunk}`) ?? [];
    at.push(i);
    itemAt.set(`${it.fileKey}\u0000${it.hunk}`, at);
  });
  let cursorRow = -1;
  const rests = (fileKey: string, hunk: number) => {
    for (const i of itemAt.get(`${fileKey}\u0000${hunk}`) ?? []) itemRows[i] = rows.length;
    if (p.cursor && p.cursor.fileKey === fileKey && p.cursor.hunk === hunk) cursorRow = rows.length;
  };
  const total = p.sections.reduce((n, s) => n + s.files.length, 0);
  // A top whose base the walk could not resolve is worded where its rows would go —
  // the baseline is unknown, and that is never a clean tree.
  const noBase = p.source !== 'turn' && p.sections.some((s) => s.kind !== 'reported' && s.base === '');
  if (!total && !noBase) {
    // A walk still running says what it is doing; a place with no repository at all
    // says so; a repository git could not read says that; a turn with no reports says
    // that — never `no changes in the working tree`, which is a claim only a clean
    // tree read to the end may make.
    rows.push(h(Text, { key: 'none', dim: true, wrap: 'truncate', selectable: false },
      p.loading ? 'reading the working tree…'
        : p.source === 'turn' ? 'the last turn reported no file changes'
        : p.failed ? 'git could not read the working tree'
        : p.gitless ? 'not a git repository'
        : 'no changes in the working tree'));
    return { rows, cursorRow, itemRows };
  }
  // One file on screen: the cursor's, falling back to the first of the walk. The
  // header counts its place among the file rows (`hunk === -1` items).
  const fileItems = p.items.filter((it) => it.hunk === -1);
  const order = fileItems.length ? fileItems.map((it) => it.fileKey) : diffPanelFileKeys(p.sections);
  const shownKey = p.single ? (p.cursor && order.includes(p.cursor.fileKey) ? p.cursor.fileKey : order[0] ?? '') : '';
  const shownBase = p.sections.find((s) => s.files.some((f) => fileItemKey(s, f) === shownKey))?.base ?? '';
  if (p.single && order.length) {
    const place = Math.max(1, order.indexOf(shownKey) + 1);
    rows.push(h(Text, { key: 'single', dim: true, wrap: 'truncate', selectable: false },
      cutStep(`diff · ${place} of ${order.length} · ${sourceTail(p.source, shownBase)}`, inner)));
  }
  const drawnFiles = (s: DiffSection) => (p.single ? s.files.filter((f) => fileItemKey(s, f) === shownKey) : s.files);
  p.sections.forEach((s, si) => {
    const isReported = s.kind === 'reported';
    // A top with no base says what would fix it, in its header's place — and only
    // the picker's key beside it, its cap never spelled by hand.
    const noBaseHere = !isReported && s.base === '' && p.source !== 'turn';
    const drawn = drawnFiles(s);
    // In the one-file view the single header stands for the section headers — except
    // when there is no file at all to stand for: the pick-a-base wording is then the
    // whole panel's answer and draws in every shape.
    if ((!p.single || !order.length) && (drawn.length || noBaseHere)) {
      const added = s.files.reduce((n, f) => n + f.added, 0);
      const removed = s.files.reduce((n, f) => n + f.removed, 0);
      rows.push(h(Text, { key: `s${si}`, dim: true, wrap: 'truncate', selectable: false },
        cutStep(isReported
          ? 'changes that are not files'
          : noBaseHere
            ? `pick a base to compare against${p.caps.diffSource ? ` · ${p.caps.diffSource}` : ''}`
            // A section's header sums its own files: two roots are two answers, never one.
            : `diff · ${s.files.length} ${s.files.length === 1 ? 'file' : 'files'} +${added} −${removed} · ${sourceTail(p.source, s.base)}`, inner)));
    }
    drawn.forEach((f, fi) => {
      const key = fileItemKey(s, f);
      const folded = p.collapsed.has(key);
      const counts = fileDiffCounts(f);
      const mark = p.reviewed.has(key) ? '✓ ' : '';
      // A reported change is not a file: its row is `· <title>  +A −R` — the marker,
      // no status letter, and the counts after a break of two spaces, since a title
      // holds `·` of its own. A file's row is the fold glyph, the mark, the status
      // and the path.
      const lead = isReported ? `· ${mark}` : `${folded ? '▸' : '▾'} ${mark}${f.status} `;
      const atCounts = isReported ? `  ${counts.replace(/^· /, '')}` : ` ${counts}`;
      // A click anywhere on the file's block folds it — its row, its note, its hunks —
      // as a click folds a block in the conversation. A drag is still a selection: the
      // mouse controller takes only a press and a release on one cell.
      const fold = p.onFold ? { onClick: () => p.onFold!(key) } : {};
      // The tail of the path is the part that says where one is, so it is what a cut
      // keeps; a reported title is cut the other way — its head names the thing.
      const room = Math.max(8, inner - cellWidth(lead) - cellWidth(atCounts) - 1);
      // The cursor's row is lit AND inverted: colour alone is no mark for a reader who
      // cannot see it, and every other row the cursor rests on is drawn the same way.
      rests(key, -1);
      const lit = p.cursor && p.cursor.fileKey === key && p.cursor.hunk === -1 ? { color: m.accent, inverse: true } : {};
      rows.push(h(Box, { key: `f${si}-${fi}`, flexDirection: 'row', flexShrink: 0, ...fold },
        h(Text, { wrap: 'truncate', selectable: false }, lead),
        h(Text, { ...lit, wrap: 'truncate' }, isReported ? cutStep(f.path, room) : cutLeft(f.path, room)),
        h(Text, { dim: true, wrap: 'truncate', selectable: false }, atCounts)));
      if (folded) return;
      // A binary or too-large file draws nothing at all and says why where its hunks
      // would have been.
      if (f.note === 'binary' || f.note === 'too large') {
        const why = f.note === 'binary' ? 'binary' : 'too large';
        rows.push(h(Box, { key: `n${si}-${fi}`, flexDirection: 'row', flexShrink: 0, ...fold },
          h(Text, { dim: true, wrap: 'truncate', selectable: false }, `  ${why} — not shown`)));
        return;
      }
      // The hunks are drawn WHOLE — no cap on their lines: the panel is a reader, not a
      // summary. Each row carries the number it has in the FILE; the `@@` row is left
      // out, since these numbers say where one is on every row. A hunk is one group,
      // and its FIRST row is where the cursor rests on it.
      const groups = diffRowGroups(f.hunks);
      const all = groups.flat();
      const width = Math.max(1, ...all.map((r) => r.no.length));
      let ri = 0;
      groups.forEach((group, hunk) => group.forEach((r, gi) => {
        if (gi === 0) rests(key, hunk);
        // The number is chrome — dim, out of a drag — and the line is coloured by what
        // it does: what came in (`add`), what went out (`del`), or the context around it.
        // A palette without either key leaves those rows the terminal's own ink, never dim.
        const out = r.text.startsWith('-');
        const changed = r.text.startsWith('+') || out;
        const color = r.text.startsWith('+') ? m.add : out ? m.del : undefined;
        const band = r.text.startsWith('+') ? m.addBg : out ? m.delBg : undefined;
        // The cursor's hunk: its first row is lit AND inverted in the mark's own
        // colours, whatever the row itself draws.
        const onHunk = p.cursor && p.cursor.fileKey === key && p.cursor.hunk === hunk && gi === 0;
        // The band covers the code area only — the number gutter keeps the panel's own
        // ground — and is a box beside it rather than padded spaces, so it reaches the
        // panel's right edge while a drag still copies the code alone.
        const code = onHunk
          ? h(Text, { color: m.accent, inverse: true, wrap: 'truncate' }, r.text)
          : changed
            ? h(Text, { color, wrap: 'truncate' }, r.text)
            : h(Text, { dim: true, wrap: 'truncate' }, r.text);
        rows.push(h(Box, { key: `h${si}-${fi}-${ri}`, flexDirection: 'row', flexShrink: 0, ...fold },
          h(Text, { dim: true, selectable: false, wrap: 'truncate' }, `${r.no.padStart(width)} `),
          band === undefined || onHunk ? code : h(Box, { flexGrow: 1, backgroundColor: band }, code)));
        ri++;
      }));
      // What the record did not keep rides under the kept hunks — the same note slot
      // the `binary`/`too large` rows sit in.
      if (f.note === 'cut') {
        rows.push(h(Box, { key: `n${si}-${fi}`, flexDirection: 'row', flexShrink: 0, ...fold },
          h(Text, { dim: true, wrap: 'truncate', selectable: false }, `  … ${f.hidden ?? 0} lines not kept`)));
      }
    });
  });
  // What one top could not be read is said where what was read draws: a partial tree
  // shown as the whole one is the dishonesty this line is here for.
  if (p.failed) {
    rows.push(h(Text, { key: 'failed', dim: true, wrap: 'truncate', selectable: false },
      cutStep('git could not read part of the working tree', inner)));
  }
  return { rows, cursorRow, itemRows };
}

// The scroll one key handler reaches the list by: rows and pages (a page is a
// viewport), both clamped at the ends. The chat hands an object over and the body
// gives it the live methods.
export type DiffBodyScroll = { scrollBy(rows: number): void; scrollPage(pages: number): void };

// The panel's body as the chat draws it: a list that scrolls (only the rows near the
// viewport are laid out) and keeps the cursor's file in view as ↑/↓ move it. It scrolls
// only when the cursor MOVED — a refresh that finds the file where it was must not pull
// the panel back to it.
function DiffBody({ rows, cursorRow, cursor, isActive, bodyRef, scrollNonce }: {
  rows: ReactNode[];
  cursorRow: number;
  cursor: DiffCursor | null;
  isActive: boolean;
  bodyRef?: DiffBodyScroll;
  // A deliberate move-event (`DiffPanelView.scrollNonce`), beside the cursor above.
  scrollNonce?: number;
}) {
  const box = useRef<ScrollBoxHandle>(null);
  const metrics = useRef<ScrollMetrics | null>(null);
  // A cursor move is the cursor's IDENTITY changing (`fileKey` + hunk), never its drawn
  // row: a refresh that keeps the cursor re-lays the rows and may draw it at another
  // index, and that is the same cursor — scrolling to its new index would pull the view
  // away from where a free scroll left the person. `pendingKey` is the move awaiting a
  // measure to carry it with; `seenKey` is the identity last carried.
  const seenKey = useRef<string | null>(null);
  const pendingKey = useRef<string | null>(null);
  const seenNonce = useRef<number | undefined>(undefined);
  const cursorKey = cursor ? `${cursor.fileKey}\u0000${cursor.hunk}` : null;
  if (cursorKey !== null && cursorKey !== seenKey.current) pendingKey.current = cursorKey;
  // A cursor that went away takes a move that was not carried with it: there is no row
  // to put on screen any more.
  if (cursorKey === null) pendingKey.current = null;
  // A move-event arms the carry for the cursor's CURRENT identity all the same — a
  // toggle that puts the cursor on the row it already held is deliberate and owes the
  // scroll. A refresh bumps nothing and so keeps the identity rule above alone.
  if (scrollNonce !== seenNonce.current) {
    seenNonce.current = scrollNonce;
    if (cursorKey !== null) pendingKey.current = cursorKey;
  }
  // The one channel from the chat's key handler to this list's scroll, bound to the
  // handle and the metrics THIS body draws. Freely scrolling keys go through it —
  // `carry` below is the cursor's own scroll and moves on cursor moves only.
  if (bodyRef) {
    const to = (want: number) => {
      const x = metrics.current;
      if (x) box.current?.scrollTo(Math.max(0, Math.min(x.maxScrollTop, want)));
    };
    bodyRef.scrollBy = (n) => { const x = metrics.current; if (x) to(x.scrollTop + n); };
    bodyRef.scrollPage = (pages) => { const x = metrics.current; if (x) to(x.scrollTop + pages * x.viewportHeight); };
  }
  const carry = () => {
    const x = metrics.current;
    const k = pendingKey.current;
    // A move made before the first measure waits for one — `onMetrics` below calls this
    // again and the move is not lost. One the cursor no longer holds is dropped.
    if (!x || k === null || k !== cursorKey) return;
    pendingKey.current = null;
    seenKey.current = k;
    // The row is not drawn (the walk took it away under an unchanged cursor): there is
    // nothing on screen to scroll to, and a later render owes no scroll for it.
    if (cursorRow < 0) return;
    // One row of the block stays visible at either edge, so ↑/↓ never land on a row that
    // is off screen.
    const want = cursorRow < x.scrollTop ? cursorRow
      : cursorRow >= x.scrollTop + x.viewportHeight ? cursorRow - x.viewportHeight + 1
      : x.scrollTop;
    const top = Math.max(0, Math.min(x.maxScrollTop, want));
    if (top !== x.scrollTop) box.current?.scrollTo(top);
  };
  // A cursor move is carried at once, right after the commit: a move alone leaves the
  // metrics unchanged, and the `onMetrics` call below would hold the move back and play
  // it out late — under a refresh, away from where the person reads. `carry` reads the
  // move, so a render that made none scrolls nothing.
  useEffect(() => { carry(); });
  return h(ScrollList<ReactNode>, {
    ref: box,
    isActive,
    items: rows,
    rowHeight: 1,
    scrollbar: true,
    flexGrow: 1,
    flexShrink: 1,
    flexDirection: 'column',
    keyOf: (row: ReactNode, i: number) => {
      const k = row && typeof row === 'object' && 'key' in row ? (row as { key?: unknown }).key : null;
      return k == null ? `diff-${i}` : String(k);
    },
    renderItem: (row: ReactNode) => row,
    onMetrics: (x: ScrollMetrics) => { metrics.current = x; carry(); },
    // Every move of the view — a key, the wheel, a handle call this body made — says
    // where it landed, so `scrollTop` under the scroll channel is never a stale one.
    onScroll: (offset: number, x: ScrollMetrics) => { metrics.current = { ...x, scrollTop: offset }; },
  });
}

// The hint row's segments: the caps of one kind of move or action, then its plain
// word. Every glyph is a cap the chat handed over — none is spelled here — and a
// segment whose caps are all absent drops out of the row entirely. The help action
// is bound (`diffHelp`), so its row draws the cap the binding answers with; the
// fixed `? keys` is never appended here.
const DIFF_HINT: Array<{ actions: string[]; label: string }> = [
  { actions: ['diffPrevFile', 'diffNextFile'], label: 'file' },
  { actions: ['diffPrevHunk', 'diffNextHunk'], label: 'change' },
  { actions: ['diffMarkReviewed'], label: 'reviewed' },
  { actions: ['diffSinglePatch'], label: 'one file' },
  { actions: ['diffSource'], label: 'source' },
  { actions: ['diffFullscreen'], label: 'full' },
  // The close names the FIXED key: `escape` shuts the viewer from an idle chat and is
  // no action of its own, so its glyph is the one handed over in `caps`, while `q`
  // (diffClose's binding) keeps working in every handler.
  { actions: ['escape'], label: 'close' },
];
export function diffHintTable(caps: Record<string, string>): Hint[] {
  const out: Hint[] = [];
  for (const { actions, label } of DIFF_HINT) {
    const cap = actions.map((a) => caps[a] ?? '').join('');
    if (cap) out.push({ cap, label });
  }
  const help = diffHelpHint(caps);
  if (help) out.push(help);
  return out;
}
// The viewer's help key is its own bound action (`diffHelp`): the row and the dialog
// draw the cap the binding answers with, and no token sits there while it is unbound.
function diffHelpHint(caps: Record<string, string> | undefined): Hint | null {
  const cap = caps?.diffHelp ?? '';
  return cap ? { cap, label: KEY_HELP_HINT.label } : null;
}
function diffHint(caps: Record<string, string>, inner: number): string {
  return fitHints(diffHintTable(caps), inner, diffHelpHint(caps)).row;
}

// The panel's box. Without `scroll` every row is laid out at the box's natural height —
// what a panel with room for everything wants; the chat hands `scroll` over, and the box
// fills the height it is given and scrolls its body. The hint row stands under the body
// in either shape.
export function renderDiffPanel(p: {
  sections: DiffSection[];
  // Folded files, the reviewed marks and the cursor, keyed `diffFileKey(root, path)`:
  // a relative path repeats across roots, so each section's row folds and lights on
  // its own.
  collapsed: ReadonlySet<string>;
  cursor: DiffCursor | null;
  // The deliberate move-event, beside the cursor: `DiffPanelView.scrollNonce`.
  scrollNonce?: number;
  source: DiffSource;
  reviewed: ReadonlySet<string>;
  single: boolean;
  caps: Record<string, string>;
  wrap: number; // the panel's inner width
  gitless: boolean;
  failed: boolean;
  onFold?: (fileKey: string) => void;
  bg: string | undefined;
  palette?: Record<string, string | undefined>;
  loading?: boolean;
  scroll?: { isActive: boolean } | null;
  bodyRef?: DiffBodyScroll;
}) {
  const items = diffPanelItems(p.sections, p.collapsed);
  const { rows, cursorRow } = diffPanelBody({ ...p, items });
  const hint = diffHint(p.caps, Math.max(10, p.wrap || 10));
  return h(Box, {
    flexDirection: 'column',
    width: '100%',
    // A drag that starts in the panel stays in its content rect, as every pane's does.
    selectionScope: true,
    // The chat gives the box a height; the body takes what the border leaves.
    ...(p.scroll ? { height: '100%' as const } : {}),
    border: 'round',
    paddingX: 1,
    backgroundColor: p.bg,
  },
    p.scroll ? h(DiffBody, { rows, cursorRow, cursor: p.cursor, scrollNonce: p.scrollNonce, isActive: p.scroll.isActive, bodyRef: p.bodyRef }) : rows,
    hint ? h(Text, { key: 'hint', dim: true, wrap: 'truncate', selectable: false }, hint) : null);
}

// The question's free-text row: its prompt, indented under the options, and the width
// the field is drawn in. The key handler is given the same width, so what the caret
// does and what is drawn cannot drift apart (the chat's field keeps `chatFieldWidth`
// for the same reason).
const ASK_PROMPT = '     ❯ ';
export const askFieldWidth = (wrap: number) => Math.max(10, wrap - ASK_PROMPT.length - 2);

// The question block's key table: the hint row draws `fitHints(table, inner)` and the
// mini key dialog lists the table. The hint says the rule the list itself cannot: the
// digits pick, anything else typed starts an answer in the person's own words, and —
// with several questions — the arrows walk the pages (inside the field they are the
// caret's, so it is not said there).
export function askHintTable(state: AskState): Hint[] {
  const submitting = state.index >= state.questions.length;
  const many = state.questions.length > 1;
  const at = Math.min(state.index, state.questions.length - 1);
  const q = state.questions[at]!;
  const d = state.drafts[at]!;
  const page: Hint[] = many ? [{ cap: CAP.leftRight, label: 'questions' }] : [];
  if (submitting) return [...page, { cap: CAP.enter, label: 'submit' }, { cap: CAP.esc, label: 'dismiss' }];
  if (d.typing) {
    return [
      { cap: CAP.enter, label: 'submit' },
      { cap: NEWLINE_KEY, label: 'new line' },
      { cap: CAP.esc, label: q.options.length === 0 ? 'dismiss' : 'back to the list' },
    ];
  }
  if (q.multiSelect) {
    return [...page, { cap: CAP.upDown, label: 'move' }, { cap: CAP.space, label: 'toggle' }, { cap: CAP.enter, label: 'confirm' },
      { cap: 'type', label: 'your own words' }, { cap: CAP.esc, label: 'dismiss' }];
  }
  return [...page, { cap: CAP.upDown, label: 'move' }, { cap: CAP.enter, label: many ? 'answer' : 'or a digit to answer' },
    { cap: 'type', label: 'your own words' }, { cap: CAP.esc, label: 'dismiss' }];
}

// The question block's pieces, shared by its render and by the count of its rows
// (`pendingChatRows`), so the two cannot drift apart.
function askView(state: AskState, wrap: number) {
  // The page after the last is the submit page (several questions only): it sums the
  // drafts instead of holding one question's list.
  const submitting = state.index >= state.questions.length;
  const many = state.questions.length > 1;
  // The working state of the page on screen. On the submit page this is the last
  // question's — it draws no rows of its own, and its keys are the submit page's.
  const at = Math.min(state.index, state.questions.length - 1);
  const q = state.questions[at]!;
  const d = state.drafts[at]!;
  const page = many ? `${at + 1}/${state.questions.length} · ` : '';
  const hints = askHintTable(state);
  const hint = fitHints(hints, Math.max(1, wrap - 2)).row;
  return {
    q,
    d,
    title: submitting ? '? Submit' : `? ${page}${q.header ? `${q.header} — ` : ''}${q.question}`,
    // The wizard's page strip (nothing for a single question) and, on the submit page,
    // every question's title with the answer Enter will send under it.
    tabs: askTabs(state),
    submitRows: submitting ? askSubmitRows(state) : null,
    rows: submitting ? [] : askRows(state),
    hint,
    hints,
    // The field is an editor, so it has a caret of its own to draw — wherever it is in
    // the text, not always at the end.
    fieldRows: !submitting && d.typing ? inputVisualRows(d.text, d.caret, askFieldWidth(wrap)) : [],
  };
}

// The wizard's page strip: ONE row, a tab per page (`✓` once its draft holds an
// answer), the page on screen in inverse. The command panel's strip draws the same row
// (`tabRow`), so the two look alike.
function askTabRow(tabs: AskTab[], inner: number) {
  return tabRow(tabs, inner, 'tab');
}

// ONE row of tabs: each label cut by cells to the share of the row it has, so a wide
// label never pushes the strip onto a second line, the current one inverse. The gap
// between two tabs belongs to neither, so it is never part of the inverse.
function tabRow(tabs: Array<{ label: string; current: boolean; answered?: boolean }>, inner: number, key: string) {
  const room = Math.max(1, Math.floor((inner - 2 * (tabs.length - 1)) / tabs.length));
  return h(Box, { key: `${key}s`, flexDirection: 'row', width: '100%', overflow: 'hidden' },
    ...tabs.flatMap((t, i) => [
      i ? h(Text, { key: `${key}gap${i}`, selectable: false }, '  ') : null,
      h(Text, { key: `${key}${i}`, inverse: t.current, wrap: 'truncate', selectable: false },
        cutStep(`${t.answered ? '✓ ' : ''}${t.label}`, room)),
    ]));
}

// What a y/n block is given: a write the model asked for, or — with `title` and `hint`
// of its own — a question the host asks (a settings file changed outside it); `whole`
// keeps its `line` uncut (the host's question bounds its own lines).
export interface ConfirmAsk { name: string; args?: string | unknown; command?: string; line?: string; input?: string; title?: string; hint?: string; whole?: boolean;
  // The labels of the subagent that asks, from the one the conversation started down to it:
  // the request is a subagent's, not the conversation's own. Its title names them and its
  // hint carries only the two keys that answer it (ask-children-spec.md (subagent y/n)).
  path?: string[] }

// The y/n block's pieces, the same way.
// `command` is a shell command, drawn behind the ordinary run mark — only
// `run_command` reaches this block, and the model's own run is never interactive;
// `line` is a line drawn as it is (the `config set` a `config_set` call stands for).
// Either takes the arguments' place.
// The y/n block's key table: a subagent's request names only y and n; the host's own
// hints arrive as words (`y applies it now · n puts …`) and split at each ` · ` into a
// cap and its label; the default is the three keys that answer.
export function confirmHintTable(c: ConfirmAsk): Hint[] {
  if (c.path?.length) return [{ cap: keyGlyph('y'), label: 'yes' }, { cap: keyGlyph('n'), label: 'no' }];
  if (c.hint) return c.hint.split(' · ').filter(Boolean).map((t) => splitHint(t));
  return [
    { cap: `Press ${keyGlyph('y')}`, label: 'to confirm' },
    { cap: keyGlyph('n'), label: 'to decline' },
    { cap: CAP.esc, label: 'to cancel' },
  ];
}
function confirmView(c: ConfirmAsk, wrap: number) {
  const cut = (t: string) => { const head = headClusters(t, 1000); return head !== t ? `${head}…` : t; };
  const hints = confirmHintTable(c);
  return {
    title: c.path?.length ? cutStep(`⚠ ${c.path.join(' › ')} · Confirm write: ${c.name}`, Math.max(10, wrap - 4)) : c.title ?? `⚠ Confirm write: ${c.name}`,
    command: c.command != null ? `${runMark()} ${cut(c.command)}` : c.line != null ? (c.whole ? c.line : cut(c.line)) : null,
    // Where the call's input comes from — a command's stdin, piped from an earlier
    // call's result (src/assistant/tool-results.ts); drawn under the command line.
    input: c.input ? `${c.command != null ? 'stdin' : 'input'}: result of ${c.input}` : null,
    args: typeof c.args === 'string'
      ? (headClusters(c.args, 120) !== c.args ? `${headClusters(c.args, 120)}…` : c.args)
      : JSON.stringify(c.args ?? ''),
    hint: fitHints(hints, Math.max(1, wrap - 2)).row,
    hints,
  };
}

// How many rows a wrapping text takes at `width` columns, as a Text lays it out.
const textRows = (text: string, width: number) => Math.max(1, wrapText(text, Math.max(1, width), 'wrap').length);

// The most rows the chat's error banner takes before it is cut: room for the
// daemon-only sentence and its way out, not so many that the conversation loses its
// room to a wall of text.
export const ERROR_BANNER_ROWS = 4;

// The error banner's rows: `⚠ ` and the message, word-wrapped to the width, at most
// ERROR_BANNER_ROWS — past that the last row is cut and ends with `…`. The frame's draw
// and the room `chatRoom` keeps for it both read this, so the height reserved is the
// height drawn. Continuation rows are flush with the first (no indent past `⚠ `), which
// keeps the whole width for the text.
export function errorBannerRows(error: string, width: number): string[] {
  const w = Math.max(1, width);
  const all = wrapText(`⚠ ${error}`, w, 'wrap');
  if (all.length <= ERROR_BANNER_ROWS) return all;
  const lines = all.slice(0, ERROR_BANNER_ROWS);
  lines[ERROR_BANNER_ROWS - 1] = `${cutStep(lines[ERROR_BANNER_ROWS - 1]!, w - 1)}…`;
  return lines;
}

// How many rows the chat needs to show a pending question or y/n WHOLE, in a frame
// `width` columns wide that fills its area (a docked panel): the frame's border and its
// top padding, one row of conversation, the status row, the plan and the queue line when
// they are up, the block — and the gaps between them. 0 when nothing is pending. The App
// grows a
// bottom panel to it, and gives the chat the terminal while it is pending when even that
// would leave the plugin less than its least (src/runtime/panel-layout.ts).
export function pendingChatRows({ width, question, confirm, notice = 0, watchNotice = false, todo, promises = [], queued = 0 }: {
  width: number;
  question?: AskState | null;
  confirm?: ConfirmAsk | null;
  // The rows of the field's place when a subagent's y/n waits behind a draft: the notice
  // line and the field. They stand where the block would, and are counted the same way.
  notice?: number;
  // The watch's own notice row (a request waiting elsewhere) sits above the state row at
  // the bottom of the strip — one more row than the hint row other states have.
  watchNotice?: boolean;
  todo?: PlanItem[] | null;
  promises?: PlanPromise[];
  queued?: number;
}): number {
  if (!question && !confirm && !notice) return 0;
  const wrap = chatWrapWidth(width);
  const block = question ? askBlockRows(question, wrap) : notice && !confirm ? notice : confirmBlockRows(confirmView(confirm!, wrap), wrap);
  const planRows = question ? 0 : planBlockRows({ ...planView(todo ?? []), promises });
  const parts = [1, 1 + (watchNotice ? 1 : 0), planRows, queued || 0 ? Math.max(1, queued) : 0, block].filter((n) => n > 0);
  // The frame's border and its top padding, the parts, a gap between each two — the block
  // and the status row are separate parts and the strip really carries the gap row
  // between them.
  return 3 + parts.reduce((a, b) => a + b, 0) + parts.length - 1;
}

// The rows of the blocks that take the field's place, counted from the pieces their
// renders draw. Inside a block: its border and its paddingX, two columns each side.
function askBlockRows(state: AskState, wrap: number): number {
  const v = askView(state, wrap);
  const inner = wrap - 2;
  // A submit row is a title and its answer, each one row; an option may carry a
  // description under it.
  const body = v.submitRows
    ? v.submitRows.reduce((n) => n + 2, 0)
    : v.rows.reduce((n, r) => n + 1 + (r.description ? 1 : 0), 0);
  return 2 + textRows(v.title, inner) + (v.tabs.length ? 1 : 0) + body + v.fieldRows.length + textRows(v.hint, inner);
}
function confirmBlockRows(v: ReturnType<typeof confirmView>, wrap: number): number {
  const inner = wrap - 2;
  // Three pieces with a gap between each — four, with the input line.
  return 2 + 1 + 1 + (v.command != null ? textRows(v.command, inner) : 1) + 1 + textRows(v.hint, inner) + (v.input != null ? 1 + textRows(v.input, inner) : 0);
}
// The y/n block's own rows — the chat's field place draws them, and the diff viewer's
// fullscreen draws the same rows over itself at a higher zIndex: what waits on the
// person is answered first in either shape.
function confirmBox(v: ReturnType<typeof confirmView>, m: Record<string, string | undefined>, errorColor?: string) {
  const bg = m.bg;
  return h(Box, { flexDirection: 'column', width: '100%', gap: 1, border: 'round', paddingX: 1, borderColor: m.warn, backgroundColor: bg },
    h(Text, { bold: true, color: m.warn }, v.title),
    v.command != null
      ? h(Text, { wrap: 'wrap' }, v.command)
      : h(Text, { dim: true, wrap: 'truncate' }, v.args),
    v.input != null ? h(Text, { dim: true, wrap: 'wrap' }, v.input) : null,
    h(Text, { color: errorColor, selectable: false }, v.hint));
}
function contextPanelRows(r: ContextReading, wrap: number, cacheLine: string, recallLine = ''): number {
  const legend = contextLegend(r).length;
  const body = wrap >= GRID_COLS * 2 + 30 ? Math.max(GRID_ROWS, legend) : GRID_ROWS + 1 + legend;
  // The heading, the grid with its legend, the footnote, the cache line, the recall
  // line, the hint — a gap between each two — inside a border.
  const parts = [1, body, 1, cacheLine ? 1 : 0, recallLine ? 1 : 0, 1].filter((n) => n > 0);
  return 2 + parts.reduce((a, b) => a + b, 0) + parts.length - 1;
}

function renderAsk(state: AskState, m: Record<string, string | undefined>, wrap: number) {
  const bg = m.bg;
  const { q, d, title, tabs, submitRows, rows, hint, fieldRows } = askView(state, wrap);
  const inner = Math.max(1, wrap - 2);
  const mark = (r: AskRow) => (q.multiSelect && !r.other ? (r.picked ? '[x]' : '[ ]') : r.active ? ' ❯ ' : '   ');
  // What Enter will send for one question: its title in the quiet ink, its answer under
  // it — unless there is none, which is said in the quiet ink too.
  const answerRow = (r: AskSubmitRow, i: number) => h(Box, { key: `s${i}`, flexDirection: 'column' },
    h(Text, { dim: true, wrap: 'truncate', selectable: false }, cutStep(r.title, inner)),
    h(Text, { dim: !r.answered, wrap: 'truncate' }, `  ${cutStep(r.answer, Math.max(1, inner - 2))}`));
  return h(Box, { flexDirection: 'column', width: '100%', border: 'round', paddingX: 1, borderColor: m.accent, backgroundColor: bg },
    h(Text, { bold: true, color: m.accent, wrap: 'wrap' }, title),
    tabs.length ? askTabRow(tabs, inner) : null,
    ...(submitRows
      ? submitRows.map(answerRow)
      : rows.map((r, i) => h(Box, { key: i, flexDirection: 'column' },
          h(Text, { bold: r.active, inverse: r.active && !d.typing, wrap: 'truncate' }, `${mark(r)} ${i + 1}. ${r.label}`),
          r.description ? h(Text, { dim: true, wrap: 'truncate' }, `       ${headClusters(r.description, Math.max(10, wrap - 8))}`) : null))),
    fieldRows.length
      ? h(Box, { flexDirection: 'column' }, fieldRows.map((row, i) =>
          h(Box, { key: `f${i}`, flexDirection: 'row' },
            h(Text, null, i === 0 ? ASK_PROMPT : ' '.repeat(ASK_PROMPT.length)),
            h(Text, { wrap: 'truncate' }, row.before),
            row.caret !== '' ? h(Text, { inverse: true }, row.caret) : null,
            h(Text, { wrap: 'truncate' }, row.after))))
      : null,
    h(Text, { dim: true, selectable: false }, hint));
}

// The watch's own two rows: its notice when one stands, and its state row — what the node
// does, or its stop question, on the left and the keys on the right. The field strip's
// bottom row, and the watch's foot above a bottom-look sheet: `escWord` is what the Esc
// key beside them does where they stand.
function watchStateBox(watch: WatchView, m: Record<string, string | undefined>, escWord: string) {
  return h(Box, { flexDirection: 'column', width: '100%', flexShrink: 0 },
    watch.notice ? h(Text, { color: m.warn, wrap: 'truncate', selectable: false }, watch.notice) : null,
    h(Box, { flexDirection: 'row', width: '100%', flexShrink: 0, selectable: false },
      h(Box, { flexGrow: 1, flexShrink: 1, overflow: 'hidden' },
        watch.working === true && watch.ask === null && !watch.ended
          ? h(Box, { overflow: 'hidden' }, h(Shimmer, { color: m.accent, highlight: TOOL_PULSE(m), width: 4, interval: 70, direction: 'ltr', running: true, children: watch.state }))
          : h(Text, watch.ask !== null ? { color: m.warn, wrap: 'truncate' } : { dim: true, wrap: 'truncate' }, watch.ask ?? watch.state)),
      h(Text, { dim: true, wrap: 'truncate' }, `  ${watch.ended || watch.asked ? '' : 'x stop · '}${CAP.esc} ${watch.question ? 'dismiss' : escWord}`)));
}

// One look for every host modal: the chat's — a round frame in the modal palette, a
// plain title, a quiet hint line at the bottom. A modal that draws its own frame
// instead doubles up, so one product looks like two.
const frame = (m: Record<string, string | undefined>, title: string, extra: Record<string, unknown>) => ({
  border: 'round' as const,
  backgroundColor: m.bg,
  // Its own ink on its own ground, as in the chat.
  color: m.text,
  borderBackgroundColor: m.bg,
  borderColor: m.border,
  borderTitle: title,
  paddingX: 1,
  flexDirection: 'column' as const,
  overflow: 'hidden' as const,
  // A drag inside the window stays inside it: never onto its border, never onto the
  // dimmed screen behind.
  selectionScope: true,
  ...extra,
});

// The mini key dialog: the screen's full table, one `cap  label` row each (the cap
// column padded to its widest cap) through a scroll box, with `Esc close` under it.
// It draws over the modal whose keys it lists; Esc or `?` closes it in the owner.
export function renderKeyHelp({
  width,
  height,
  theme,
  hints,
  docked = false,
}: {
  width: number;
  height: number;
  theme: Theme | undefined;
  hints: readonly Hint[];
  docked?: boolean;
}) {
  const m = theme?.base ?? {};
  const rows = keyHelpRows(hints);
  const capW = Math.max(0, ...rows.map((r) => cellWidth(r.cap)));
  const labelW = Math.max(0, ...rows.map((r) => cellWidth(r.label)));
  const boxW = Math.min(Math.max(16, width - 4), capW + 2 + labelW + 4);
  // Over its modal (zIndex 10): the same full-area layer, a step higher. Docked, the
  // layer is the column it is laid out in, so it never leaves the chat's panel.
  const layer = docked
    ? { position: 'absolute' as const, top: 0, left: 0, width, height, zIndex: 16, flexDirection: 'column' as const, justifyContent: 'center' as const, alignItems: 'center' as const }
    : overlay(width, height, 16);
  return h(Box, layer,
    h(Box, frame(m, 'Keys', { width: boxW, maxHeight: height - 4, paddingY: 1, gap: 1 }),
      h(ScrollBox, { flexGrow: 1, flexShrink: 1, flexDirection: 'column', scrollbar: true },
        rows.map((r, i) => h(Box, { key: `k${i}`, flexDirection: 'row', flexShrink: 0, selectable: false },
          h(Text, { bold: true, color: m.accent }, `${r.cap}${' '.repeat(Math.max(0, capW - cellWidth(r.cap)))}  `),
          h(Text, { wrap: 'truncate' }, r.label)))),
      h(Text, { dim: true, selectable: false }, `${CAP.esc} close`)));
}

// ─── Log modal (pure render) ───────────────────────────────────────────────────
// What a line is decides how loud it is: a failure is red, a background task's line
// carries the background's colour, the model-round bookkeeping is dim, and the time
// stamp is always quiet so the message is what the eye lands on.
function logLine(line: string, m: Record<string, string | undefined>, errorColor?: string, bgColor?: string) {
  // One entry is one row: a break inside an entry would split it across rows and the
  // counter's row arithmetic (a row is a line) with it. Cut the breaks to a space.
  const oneRow = line.replace(/[\r\n]+/g, ' ');
  const at = /^(\d\d:\d\d:\d\d) ([\s\S]*)$/.exec(oneRow);
  const stamp = at ? at[1] : '';
  const text = at ? at[2]! : oneRow;
  const failed = /error|failed|⚠|denied|declined/i.test(text);
  const quiet = /^\[round \d+\]/.test(text);
  const color = failed ? errorColor : /^\[bg\]/.test(text) ? bgColor : text.startsWith('⏰') ? m.warn : m.text;
  return [
    stamp ? h(Text, { key: 's', dim: true }, `${stamp} `) : null,
    h(Text, { key: 't', wrap: 'truncate', dim: quiet, color }, text),
  ];
}

// The log window's title — where the window stands over the whole log: `Log · 1–12 of
// 40` at the top-most scroll, `Log · 40` when everything fits and there is no window
// past the fold to count by rows. Before the box has measured — no rows of window yet —
// it claims nothing at all: `Log` alone.
export function logTitle(total: number, top: number, rows: number): string {
  if (!total || rows === 0) return 'Log';
  return total <= rows
    ? `Log · ${total}`
    : `Log · ${Math.min(top + 1, total)}–${Math.min(top + rows, total)} of ${total}`;
}

export function renderLogModal({
  width,
  height,
  theme,
  logs,
  revision,
  keyHelp = false,
}: {
  width: number;
  height: number;
  theme: Theme | undefined;
  logs: string[];
  // The log's append counter (`LogService.revision`): what says the log GREW. The
  // buffer's length stops rising at the ring's cap (`LOG_MAX_LINES`, the head dropped
  // from then on), and identical texts make a tail check guess — the counter counts
  // appends and never lies.
  revision: number;
  // The mini key dialog is up over the log (`?`).
  keyHelp?: boolean;
}) {
  // The window is one ScrollBox: PgUp/PgDn and the wheel are the box's own, and
  // ↑/↓/Home/End are this view's (`useInput` below) — one scroll engine under every
  // key the hint names. The plugin calls this view on every render whatever is open,
  // so these hooks keep one order: the box lives only in the tree the open modal shows.
  const box = useRef<ScrollBoxHandle | null>(null);
  const metrics = useRef<ScrollMetrics | null>(null);
  // The title's counter: which rows of the log the window covers. One log line per
  // terminal row, so the box's rows ARE the log's lines.
  const [view, setView] = useState<{ top: number; rows: number } | null>(null);
  // The window opens on the newest entries and rests there until the person scrolls.
  // `onMetrics` fires once after mount with the box's final measure, which is what
  // `scrollToEnd` needs to land on the last row.
  const landed = useRef(false);
  // The log revision the last measure saw: a rise since then is new lines arriving —
  // what following acts on. A scroll move reports through `onScroll`, not a measure,
  // so it never eats growth.
  const seen = useRef(0);
  // The rows the ring had dropped from its head at the last hold: at the cap
  // (`LOG_MAX_LINES`) every new line takes the oldest one with it.
  const heldDrop = useRef<number | null>(null);
  // Whether the view rides the newest lines. A scroll move sets it from the fresh
  // metrics: `scrollTop >= maxScrollTop` is resting at the end, and only there do new
  // lines pull the view with them. Anywhere else the person's place holds — which the
  // top-anchored box keeps by itself as the rows grow below (growth preservation is
  // the freeze's job, not a second scroll engine's).
  const follow = useRef(true);
  const see = (x: ScrollMetrics) => {
    metrics.current = x;
    follow.current = x.scrollTop >= x.maxScrollTop;
    setView((v) => (v && v.top === x.scrollTop && v.rows === x.viewportHeight ? v : { top: x.scrollTop, rows: x.viewportHeight }));
  };
  // A measure is where growth meets following: the rows below changed, or the box
  // mounted. Every branch leaves through `scrollToEnd`'s own `onScroll` or `see`,
  // so the view state is never left one move behind.
  const measured = (x: ScrollMetrics) => {
    metrics.current = x;
    const grew = revision > seen.current;
    seen.current = revision;
    if (!landed.current) {
      landed.current = true;
      box.current?.scrollToEnd();
      return;
    }
    if (grew && follow.current) {
      // New lines arrived while the view rests at the end: they pull it with them,
      // against THIS measure's maximum, so the newest line is in the next paint.
      box.current?.scrollToEnd();
      return;
    }
    see(x);
  };
  // Content-anchored hold: a frozen reading place keeps the identity of its first
  // visible row. The offset counts rows from the top of content that a drop just took
  // away from above, so without compensation the place creeps one row per arrival at
  // the ring's cap; the offset drops with the rows. It runs on every draw because at
  // the cap the row count never moves — no measure says anything happened.
  useEffect(() => {
    const dropped = Math.max(0, revision - logs.length);
    const k = heldDrop.current === null ? 0 : dropped - heldDrop.current;
    heldDrop.current = dropped;
    const x = metrics.current;
    if (!landed.current || !box.current || !x || k <= 0 || follow.current) return;
    box.current.scrollTo(Math.max(0, x.scrollTop - k));
  });
  // A closed window has no box mounted; the next open lands at the end again.
  useEffect(() => { if (!box.current) landed.current = false; });
  // The arrows and the ends, one row or one end per press — never while a modifier is
  // held (a chord is a different key). Unmounted box, no act and no key consumed:
  // a closed log hears nothing.
  useInput((key) => {
    if (!box.current || !metrics.current || key.ctrl || key.meta || key.shift) return;
    if (key.name === 'up') { box.current.scrollTo(Math.max(0, metrics.current.scrollTop - 1)); return true; }
    if (key.name === 'down') { box.current.scrollTo(Math.min(metrics.current.maxScrollTop, metrics.current.scrollTop + 1)); return true; }
    if (key.name === 'home') { box.current.scrollToStart(); return true; }
    if (key.name === 'end') { box.current.scrollToEnd(); return true; }
    return;
  });
  const m = theme?.log ?? {};
  // The title counts the window's place over the whole log (logTitle): `1–12 of 40` at
  // the top-most scroll, the bare total when everything fits, and `Log` alone until the
  // box has measured — a count claimed before the measure would say everything fits.
  const total = logs.length;
  const top = view?.top ?? 0;
  const rows = view?.rows ?? 0;
  const title = logTitle(total, top, rows);
  // The log's key table: the drawn row keeps the tokens that fit whole, the `?` dialog
  // lists the table. `Esc close` follows the arrows so the way out stays on a narrow
  // frame; the page keys, the wheel and the ends live beside it.
  const frameW = Math.max(40, Math.floor(width * 0.7));
  const hintTable = logHintTable();
  const hint = fitHints(hintTable, frameW - 4).row;
  const logBox = h(Box, overlay(width, height),
    // As tall as what it holds: a fixed frame would leave two lines sitting in a box made for forty.
    h(Box, frame(m, title, { width: frameW, maxHeight: height - 4, paddingY: 1, gap: 1 }),
      // The lines scroll inside the frame; the scrollbar is how a person learns the
      // log goes on above and below. Each line keeps its own row and its own colour.
      h(ScrollBox, { flexGrow: 1, flexShrink: 1, flexDirection: 'column', scrollbar: true, ref: box, onScroll: (_o: number, x: ScrollMetrics) => see(x), onMetrics: measured },
        logs.length
          ? logs.map((line, index) => h(Box, { key: index, flexDirection: 'row' }, logLine(line, m, theme?.base?.danger, theme?.chat?.bgAccent)))
          : h(Text, { dim: true }, 'Nothing has happened yet — tool calls, background tasks and errors land here.')),
      h(Text, { dim: true, selectable: false }, hint),
    ),
  );
  return keyHelp ? h(Fragment, null, logBox, renderKeyHelp({ width, height, theme, hints: hintTable })) : logBox;
}

// The log window's keys, as a table the hint row and the `?` dialog share.
export function logHintTable(): Hint[] {
  return [
    { cap: CAP.upDown, label: 'a line' },
    { cap: CAP.esc, label: 'close' },
    { cap: CAP.page, label: 'a page' },
    { cap: 'the wheel', label: 'scrolls' },
    { cap: `${keyGlyph('home')}/${keyGlyph('end')}`, label: 'the ends' },
  ];
}

// ─── Help modal (pure render) ──────────────────────────────────────────────────
// Two things a person asks of :help — which KEYS work, and which COMMANDS exist. It
// listed commands only (the keys were nowhere), listed the host's commands twice (the
// second time with `undefined` for a description), truncated what it said, put a
// blank row under every entry, and on an ordinary terminal ran off both ends of the
// screen with no way to scroll.
interface HelpCommand { name: string; usage?: string; aliases?: string[]; description?: string }

// One entry per command a person can TYPE: keyed by the bare name (a plugin's
// `core:quit` and the host's `quit` are the same word), the described one winning.
export function helpEntries(commands: HelpCommand[]): { usage: string; description: string }[] {
  const byName = new Map<string, HelpCommand>();
  for (const c of commands) {
    const bare = c.name.includes(':') ? c.name.slice(c.name.lastIndexOf(':') + 1) : c.name;
    const had = byName.get(bare);
    if (!had || (!had.description && c.description)) byName.set(bare, { ...c, name: bare });
  }
  return [...byName.values()]
    .filter((c) => c.description)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => {
      const alias = (c.aliases ?? []).filter((a) => a !== c.name).join(', ');
      return { usage: `${c.usage ?? c.name}${alias ? `  (${alias})` : ''}`, description: String(c.description) };
    });
}

// What an action does, in words. The host's own are named here; a plugin's action is
// named by the plugin itself — its `keycaps` answer is the row (`B board`), never a
// label written here.
const ACTION_LABELS: Record<string, string> = {
  commandLine: 'command line', quit: 'quit', back: 'back / close',
  chat: 'talk to the assistant', sessions: 'saved sessions', log: 'the log',
  work: 'the work picker — /work does the same',
};
// Keys the HOST acts on from anywhere — the assistant's `chat`, `sessions` and `work`
// included, whose keys work on every screen. Everything else a plugin binds belongs to
// its own screen and is named there — by the plugin's `keycaps` answer, through the
// footer's seam — because a key in a help list is an instruction, and on any other
// screen it is an instruction to nothing.
const HOST_ACTIONS = ['chat', 'work', 'sessions', 'commandLine', 'log', 'back', 'quit'];
const actionLabel = (action: string) => ACTION_LABELS[action] ?? action.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

// The help modal's own keys: the page keys and wheel scroll the list, `q` and Esc
// close. The hint row draws `fitHints(table, inner)` and the `?` dialog lists it.
export function helpHintTable(): Hint[] {
  return [
    { cap: CAP.page, label: 'or the wheel scroll' },
    { cap: CAP.esc, label: 'close' },
    { cap: keyGlyph('q'), label: 'close' },
  ];
}

export function renderHelp({
  width,
  height,
  theme,
  helpOpen,
  commands = [],
  keys = {},
  keyHints = [],
  keyHelp = false,
}: {
  width: number;
  height: number;
  theme: Theme | undefined;
  helpOpen: boolean;
  commands?: HelpCommand[];
  keys?: Record<string, string[]>;
  // The plugins' `keycaps` answers at the moment the help opened — the same strings
  // the footer composes (`src/loader/registry.ts`, `keycapHints`). The keys of the
  // screen beneath, one row per answer.
  keyHints?: string[];
  // The mini key dialog is up over the help (`?`).
  keyHelp?: boolean;
}) {
  if (!helpOpen) return null;
  const m = theme?.base ?? {};
  const boxW = Math.min(84, width - 8);
  const inner = boxW - 4;
  const bound = Object.entries(keys).map(([action, binding]) => ({ action, cap: bindingGlyph(binding), label: actionLabel(action) })).filter((k) => k.cap);
  const anywhere = HOST_ACTIONS.map((a) => bound.find((k) => k.action === a)).filter((k): k is (typeof bound)[number] => !!k);
  // Every cap a bound action draws (`drawnCaps`), plus the fixed keys' own draws
  // (`isFixedKeyCap`). A hint row names a KEY, so its leading cap must be one the key
  // map stands behind — a plugin's `host.keyCap` draw always is — or a fixed key
  // (`keyGlyph` over the fixed key-name vocabulary): a field's own editing keys
  // (←→, ⌫) act by themselves and have no binding anywhere. A status (`◆ 2 new`) or
  // a misspelled string names no key: the contract says a hint whose action is
  // unbound shows no hint at all, and neither does one here. Admission is exact — the
  // cap EQUALS a drawn cap or a whole run of fixed keys', never merely resembles one.
  const caps = drawnCaps(keys);
  // The screen's own keys: one row per answered hint string, as the footer draws it.
  // A cap speaks once and for one row — the doors above name theirs, and an answer
  // naming a door's cap again would teach the same key twice, in two voices. An entry
  // that is not a string (a plugin answered garbage) is no row and no throw.
  const spoken = new Set(anywhere.map((k) => k.cap));
  const hinted: { cap: string; label: string }[] = [];
  for (const hint of keyHints) {
    if (typeof hint !== 'string') continue;
    const { cap, label } = splitHint(hint);
    if (!cap || !(caps.has(cap) || isFixedKeyCap(cap)) || spoken.has(cap)) continue;
    spoken.add(cap);
    hinted.push({ cap, label });
  }
  const capW = Math.max(0, ...bound.map((k) => cellWidth(k.cap)), ...hinted.map((k) => cellWidth(k.cap)));
  const keyRow = (id: string, cap: string, label: string) => h(Box, { key: `k-${id}`, flexDirection: 'row', flexShrink: 0 },
    h(Text, { bold: true, color: m.accent }, `  ${cap}${' '.repeat(Math.max(0, capW - cellWidth(cap)))}  `),
    h(Text, null, label));
  const entries = helpEntries(commands);
  // The usage column is as wide as most usages need; one longer than that (`config
  // [get <key>|set …]`) takes a row of its own and its description goes beneath.
  const usageW = Math.min(26, Math.max(0, ...entries.map((e) => cellWidth(e.usage))));
  // −2: the scrollbar takes the last column, and a space keeps the text off it.
  const descW = Math.max(20, inner - usageW - 5);
  const heading = (text: string) => h(Text, { key: `h-${text}`, bold: true, color: m.border }, text);
  const hintTable = helpHintTable();
  const helpBox = h(Box, overlay(width, height),
    h(Box, frame(m, 'Help', { width: boxW, maxHeight: height - 4, paddingY: 1, gap: 1 }),
      // Everything scrolls as one page: PgUp/PgDn and the wheel are the scroll box's own.
      // The scrollbar is how a person learns the list goes on below the frame.
      h(ScrollBox, { flexGrow: 1, flexShrink: 1, flexDirection: 'column', scrollbar: true },
        heading('Keys — anywhere'),
        anywhere.map((k) => keyRow(k.action, k.cap, k.label)),
        // The blank row the door rows and the plugin key heading sit apart by.
        h(Box, { key: 'gap0', height: 1, flexShrink: 0 }),
        hinted.length ? heading("Keys — on a plugin's own screen") : null,
        hinted.map((k, i) => keyRow(`hint-${i}`, k.cap, k.label)),
        // …and the one the footnote keeps.
        hinted.length ? h(Box, { key: 'gapf', height: 1, flexShrink: 0 }) : null,
        // The lists are scoped: they name the screen beneath the help — not "while the
        // help is open", where its own handler eats every key — and each plugin's own
        // screen brings its own keys with it.
        h(Text, { key: 'footnote', dim: true, selectable: false }, 'more keys appear on their own screens · these are from the screen beneath'),
        h(Box, { key: 'gap1', height: 1, flexShrink: 0 }),
        heading('Commands — type : first'),
        entries.map((e) => (cellWidth(e.usage) > usageW
          ? h(Box, { key: `c-${e.usage}`, flexDirection: 'column', flexShrink: 0 },
              h(Text, { bold: true, wrap: 'truncate' }, `  ${e.usage}`),
              h(Box, { marginLeft: usageW + 4, width: descW }, h(Text, { dim: true, wrap: 'wrap' }, e.description)))
          : h(Box, { key: `c-${e.usage}`, flexDirection: 'row', flexShrink: 0 },
              h(Text, { bold: true }, `  ${e.usage}${' '.repeat(Math.max(0, usageW - cellWidth(e.usage)))}  `),
              h(Box, { width: descW }, h(Text, { dim: true, wrap: 'wrap' }, e.description)))))),
      h(Text, { dim: true, selectable: false }, fitHints(hintTable, inner).row),
    ),
  );
  return keyHelp ? h(Fragment, null, helpBox, renderKeyHelp({ width, height, theme, hints: hintTable })) : helpBox;
}

// ─── The /btw dialog (pure render) ────────────────────────────────────────────
// Where `ui.btw` is `dialog`, the answered aside opens here instead of joining the
// conversation's rows: the question as the title line, the answer as markdown under
// it, and the actions' caps on the quiet hint row — the caps of their BINDINGS
// (`host.keyCap`, handed in), never a key spelled here. One look — `frame`'s — and
// what does not fit scrolls. A pending y/n or question draws over it at a higher
// zIndex: what waits on the person is answered first while the dialog is up.
// The dialog's key table: the actions' bound caps (`copyKey`, `forkKey`) and Esc.
export function btwHintTable(copyKey: string, forkKey: string): Hint[] {
  return [
    ...(copyKey ? [{ cap: copyKey, label: 'copy' }] : []),
    ...(forkKey ? [{ cap: forkKey, label: 'fork' }] : []),
    { cap: CAP.esc, label: 'close' },
  ];
}

export function renderBtwDialog({
  width,
  height,
  theme,
  question,
  answer,
  copyKey,
  forkKey,
  askQuestion = null,
  askConfirm = null,
  askWrap,
  keyHelp = false,
}: {
  width: number;
  height: number;
  theme: Theme | undefined;
  // The exchange the dialog shows: the person's question and the answer's markdown.
  question: string;
  answer: string;
  // The caps of the dialog's actions, from their bindings. An action with no key draws
  // no hint — its cap is empty.
  copyKey: string;
  forkKey: string;
  // A pending y/n or question, drawn over the frame: the rows the chat's field place
  // draws, at the width it draws them (`askWrap`).
  askQuestion?: AskState | null;
  askConfirm?: ConfirmAsk | null;
  askWrap?: number;
  // The mini key dialog is up over the dialog (`?`).
  keyHelp?: boolean;
}) {
  const m = theme?.chat ?? {};
  const boxW = Math.min(Math.max(40, Math.floor(width * 0.7)), Math.max(20, width - 4));
  const inner = Math.max(10, boxW - 4);
  const hintTable = btwHintTable(copyKey, forkKey);
  const hint = fitHints(hintTable, inner).row;
  return h(Fragment, null,
    h(Box, overlay(width, height),
      // The question is the title line; the answer scrolls under it as one page —
      // PgUp/PgDn and the wheel are the scroll box's own.
      h(Box, frame(m, cutStep(question, Math.max(12, boxW - 4)), { width: boxW, maxHeight: height - 4, paddingY: 1, gap: 1 }),
        h(ScrollBox, { flexGrow: 1, flexShrink: 1, flexDirection: 'column', scrollbar: true },
          mdLines(answer, inner, m).map((line, li) => h(Box, { key: `a${li}`, flexDirection: 'row', flexShrink: 0, wrapContinues: line.continues },
            ...(line.spans ?? []).map((s, j) => h(Text, {
              key: j,
              bold: s.bold,
              dim: s.dim,
              underline: s.underline,
              color: s.color,
              backgroundColor: s.background,
              // A chrome span (a code block's bar) is painted but never copied.
              selectable: j < (line.chrome ?? 0) ? false : undefined,
            }, String(s.text ?? '')))))),
        h(Text, { dim: true, selectable: false }, hint))),
    askQuestion || askConfirm
      ? h(Box, overlay(width, height, 15),
          h(Box, { width: (askWrap ?? boxW) + 2 },
            askQuestion
              ? renderAsk(askQuestion, m, askWrap ?? boxW)
              : confirmBox(confirmView(askConfirm!, askWrap ?? boxW), m, theme?.base?.danger)))
      : null,
    keyHelp ? renderKeyHelp({ width, height, theme, hints: hintTable }) : null);
}

// ─── The diff viewer's fullscreen (pure render) ───────────────────────────────
// The viewer grown over the chat's whole area: the panel's own body and hint row in
// `frame`'s shape (renderHelp is the model), over the chat. A pending y/n or question
// draws over it at a higher zIndex — the same block rows the chat's field place draws —
// so what waits on the person is answered first while the viewer holds every other key.
export function renderDiffFull({
  width,
  height,
  theme,
  view,
  bodyRef,
  question = null,
  confirm = null,
  askWrap,
  keyHelp = false,
}: {
  width: number;
  height: number;
  theme: Theme | undefined;
  // What the chat hands the panel's draw already (`DiffPanelView`): the walk's rows as
  // they are now, the folds, the marks, the cursor and the caps the hint reads.
  view: DiffPanelView;
  bodyRef?: DiffBodyScroll;
  // A pending y/n or question, drawn over the frame: the rows the chat's field place
  // draws, at the width it draws them (`askWrap`).
  question?: AskState | null;
  confirm?: ConfirmAsk | null;
  askWrap?: number;
  // The mini key dialog is up over the viewer (`?`).
  keyHelp?: boolean;
}) {
  const m = theme?.chat ?? {};
  const items = diffPanelItems(view.sections, view.collapsed);
  // The panel's inner width — the frame's border, its padding and the body's scrollbar.
  const wrap = Math.max(10, width - 10);
  const { rows, cursorRow } = diffPanelBody({ ...view, items, wrap, palette: m });
  const hint = diffHint(view.caps, wrap);
  return h(Fragment, null,
    h(Box, overlay(width, height),
      h(Box, frame(m, 'Diff', { width, height }),
        h(DiffBody, { rows, cursorRow, cursor: view.cursor, scrollNonce: view.scrollNonce, isActive: true, bodyRef }),
        hint ? h(Text, { key: 'hint', dim: true, wrap: 'truncate', selectable: false }, hint) : null)),
    question || confirm
      ? h(Box, overlay(width, height, 15),
          h(Box, { width: (askWrap ?? wrap) + 2 },
            question
              ? renderAsk(question, m, askWrap ?? wrap)
              : confirmBox(confirmView(confirm!, askWrap ?? wrap), m, theme?.base?.danger)))
      : null,
    keyHelp ? renderKeyHelp({ width, height, theme, hints: diffHintTable(view.caps) }) : null);
}

// ─── Reminder banner (pure render) ─────────────────────────────────────────────
// The `remind` tool's delivery: a centered, top-most banner instead of the bottom
// toast. `core.reminder` gates on `services.reminder` (null → not rendered) and
// calls this with the active text. It is a FLOATING panel (like keycaps), not a
// blocking modal — it only consumes Esc/Enter to dismiss, and sits above the
// modals/keycaps (zIndex 20 > 10). Palette: theme.base, as the help's.
export function renderReminder({
  width,
  height,
  theme,
  text,
}: {
  width: number;
  height: number;
  theme: Theme | undefined;
  text: string;
}) {
  const m = theme?.base ?? {};
  // Size to the text (with a small inset), clamped to the terminal; a short note
  // stays small, a long one wraps rather than growing off-screen.
  const w = Math.min(Math.max(40, cellWidth(text) + 8), width - 8);
  // Above the other modals: a reminder may fire while the chat is open.
  return h(Box, overlay(width, height, 20),
    h(Box, {
      // Round, like every other window — it was the one double frame on screen.
      border: 'round',
      backgroundColor: m.bg,
      color: m.text,
      borderBackgroundColor: m.bg,
      borderColor: m.border,
      borderTitle: 'reminder',
      width: w,
      padding: 1,
      flexDirection: 'column',
      gap: 1,
      selectionScope: true,
    },
      h(Text, { wrap: 'wrap' }, text ?? ''),
      h(Text, { dim: true, selectable: false }, `${CAP.esc} / ${CAP.enter} — dismiss`),
    ),
  );
}