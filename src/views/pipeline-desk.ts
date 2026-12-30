// The pipeline desk's view: the chat's own frame in the conversation's place, as the
// session picker is — a tab row (Pipelines · Schedules · Triggers), the scoped and
// filtered rows grouped by project, the detail an open row draws over its ledger rows,
// one notice line, the filter field and the hint row. The state and what a key does are
// ../assistant/pipeline-desk.ts; this file draws it and maps a terminal key to the
// DeskKey the state machine reads.
import { wrapText } from '@flowtty/core';
import { Box, ScrollBox, Text, windowAround } from '@flowtty/react';
import { Fragment, createElement as h, type ReactNode } from 'react';
import { cellWidth, cutLeft, cutStep } from '../cells.js';
import { keyGlyph } from '../playback/keys.js';
import { deskGroups, deskRows, type DeskData, type DeskKey, type DeskRow, type DeskScope, type DeskState, type DeskTab } from '../assistant/pipeline-desk.js';
import { agentLine, allowLine, argsLine, scheduleRow } from '../assistant/pipeline-command.js';
import type { PipelineDetailReply } from '../server/protocol.js';
import { tildePath } from '../assistant/shell.js';
import { fitHints, type Hint } from './hints.js';
import { ASSISTANT_MARK, chatFrameBorder, overlay, renderKeyHelp } from './modals.js';

// What `/pipeline show` and the desk's detail panel draw: the definition, the agent file
// it names, the schedules that start it and the runs that carry its name.
export interface PipelineDeskDetail {
  name: string;
  reply: PipelineDetailReply;
}

export interface PipelineDeskView {
  state: DeskState;
  data: DeskData;
  // The pipeline whose detail is open, as `pipelineDetail` answered it: the panel draws
  // its lines over the ledger rows the open row carries.
  detail?: PipelineDeskDetail | null;
}

// The caps the desk's own keys draw. Every one is a fixed key of the screen, drawn by
// `keyGlyph` — a bound action's cap is never written here.
const CAP = {
  enter: keyGlyph('return'),
  esc: keyGlyph('escape'),
  tab: keyGlyph('tab'),
  upDown: `${keyGlyph('up')}${keyGlyph('down')}`,
  run: keyGlyph('r'),
  enable: keyGlyph('e'),
  disable: keyGlyph('p'),
  new: keyGlyph({ name: 'n', ctrl: true }),
  remove: keyGlyph({ name: 'x', ctrl: true }),
} as const;

const TABS: readonly DeskTab[] = ['pipelines', 'schedules', 'triggers'];
const TAB_LABELS: Record<DeskTab, string> = { pipelines: 'Pipelines', schedules: 'Schedules', triggers: 'Triggers' };

// The scope Tab walks to, in the word the hint names it by.
const nextScope = (scope: DeskScope): string => (scope === 'on' ? 'off' : scope === 'off' ? 'all' : 'on');

// One terminal key as the desk's state machine names it. A chord that is none of the
// desk's keys is null, and the chat swallows it while the desk is up.
export function deskKey(key: { name?: string; ctrl?: boolean; meta?: boolean; shift?: boolean; text?: string }): DeskKey | null {
  const name = key.name ?? '';
  if (key.ctrl && !key.meta) {
    if (name === 'x') return 'remove';
    if (name === 'n') return 'new';
    return null;
  }
  if (key.meta) return null;
  if (name === 'up') return 'up';
  if (name === 'down') return 'down';
  if (name === 'tab') return key.shift ? null : 'tab';
  if (name === 'return') return 'enter';
  if (name === 'escape') return 'escape';
  if (name === 'backspace') return 'backspace';
  if (name === 'r') return 'r';
  if (name === 'e') return 'e';
  if (name === 'p') return 'p';
  // A pasted text lands in the filter one line at a time, as a typed character does; an
  // empty paste is no key at all.
  if (name === 'paste') {
    const text = (key.text ?? '').replace(/\s+/g, ' ');
    return text ? { char: text } : null;
  }
  if (Array.from(name).length === 1) return { char: name };
  return null;
}

// The keys the desk's hint row and `?` dialog name, as the row under the cursor decides
// them. In the detail the cursor is a ledger row: `⏎ open` is named only when the row
// carries a session, `r run again` only when it carries the arguments the run had —
// a key the state machine would refuse is not offered. A tab with rows names its levers.
export function deskHintTable(state: DeskState, cursor: DeskRow | undefined): Hint[] {
  if (state.prompt) {
    return [
      { cap: CAP.enter, label: 'make' },
      { cap: CAP.esc, label: 'cancel' },
    ];
  }
  if (state.open) {
    const run = cursor?.runs?.length === 1 ? cursor.runs[0] : undefined;
    return [
      ...(cursor ? [{ cap: CAP.upDown, label: 'pick' }] : []),
      ...(run?.sessionId ? [{ cap: CAP.enter, label: 'open' }] : []),
      ...(run?.params !== undefined ? [{ cap: CAP.run, label: 'run again' }] : []),
      { cap: CAP.esc, label: state.filter ? 'clear' : 'back' },
    ];
  }
  const hasRow = cursor !== undefined;
  return [
    { cap: CAP.upDown, label: 'pick' },
    ...(hasRow ? [{ cap: CAP.enter, label: 'detail' }] : []),
    { cap: CAP.esc, label: state.filter ? 'clear' : 'close' },
    { cap: CAP.tab, label: nextScope(state.scope) },
    ...(hasRow ? [
      { cap: CAP.run, label: 'run' },
      { cap: CAP.enable, label: state.tab === 'pipelines' ? 'enable' : 'resume' },
      { cap: CAP.disable, label: state.tab === 'pipelines' ? 'disable' : 'pause' },
      { cap: CAP.remove, label: 'remove' },
    ] : []),
    // `^N` makes one: a tab with nothing in it is the one that needs the key most.
    ...(state.tab === 'triggers' ? [] : [{ cap: CAP.new, label: 'new' }]),
  ];
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

// The lines the detail panel draws of an open row: a pipeline's definition, its agent
// file, its arguments, who may run it, its state, the schedules and the bindings that
// start it — the facts the row's own table columns cannot hold. The ledger rows under it
// are the runs. A schedule entry or a binding carries its own detail lines.
export function deskDetailLines(open: DeskRow, data: DeskData, detail?: PipelineDeskDetail | null): string[] {
  if (open.tab !== 'pipelines') return [...open.detail];
  if (!detail || detail.name !== open.id) return [...open.detail];
  if ('refused' in detail.reply) return [`⚠ ${detail.reply.refused}`];
  const { entry, agent, schedules, scheduleError } = detail.reply;
  const def = entry.def;
  const lines: string[] = [];
  if (def?.description) lines.push(`description: ${oneLine(def.description)}`);
  if (entry.broken !== undefined) lines.push(`⚠ broken: ${entry.broken}`);
  if (def) {
    lines.push(`agent: ${agent ? agentLine(agent) : `${def.agent} — not found`}`);
    lines.push(`args: ${Object.keys(def.args).length ? argsLine(def.args) : 'none'}`);
    lines.push(`allow: ${allowLine(def)}`);
  }
  const off = data.disabled?.pipelines?.includes(open.id) ? 'by you' : def?.disabled ? 'in the file' : '';
  lines.push(`state: ${off ? `off ${off}` : 'on'}`);
  if (scheduleError !== undefined) lines.push(`schedules: none read — ${scheduleError}`);
  else if (schedules.length) {
    lines.push(`schedules (${schedules.length}):`);
    for (const s of schedules) lines.push(`  ${scheduleRow(s).replace(/^- /, '')}`);
  } else lines.push('schedules: none');
  const bindings = data.triggers.filter((t) => t.pipelines.includes(open.id)).map((t) => t.rule);
  lines.push(`bindings: ${bindings.length ? bindings.join(', ') : 'none'}`);
  return lines;
}

// The tab row's labels with what each tab holds, the current one inverse — the one
// terminal row a person reads the three tabs by.
function tabRow(state: DeskState, data: DeskData, inner: number) {
  const count = (tab: DeskTab): number => deskRows({ ...state, tab, scope: 'all', filter: '', open: undefined }, data).length;
  const tabs = TABS.map((tab) => ({ label: `${TAB_LABELS[tab]} (${count(tab)})`, current: state.tab === tab }));
  const room = Math.max(1, Math.floor((inner - 2 * (tabs.length - 1)) / tabs.length));
  return h(Box, { key: 'desk-tabs', flexDirection: 'row', width: '100%', overflow: 'hidden', flexShrink: 0, selectable: false },
    ...tabs.flatMap((t, i) => [
      i ? h(Text, { key: `desk-tabgap${i}`, selectable: false }, '  ') : null,
      h(Text, { key: `desk-tab${i}`, inverse: t.current, wrap: 'truncate', selectable: false }, cutStep(t.label, room)),
    ]));
}

// The filter field: the prompt, the text typed and the caret at its end.
const filterField = (prompt: string, value: string, m: Record<string, string | undefined>) =>
  h(Box, { flexDirection: 'row', width: '100%', selectable: false },
    h(Text, { bold: true, color: m.accent }, prompt),
    h(Text, { wrap: 'truncate' }, value),
    h(Text, { inverse: true }, ' '));

const textRows = (text: string, width: number) => Math.max(1, wrapText(text, Math.max(1, width), 'wrap').length);

const projectName = (p: string | null) => (p ? tildePath(p) : 'no project');

export function renderPipelineDesk({ width, height, theme, desk, error = null, docked = false, focused = true, onPickRow, keyHelp = false }: {
  width: number;
  height: number;
  theme?: Parameters<typeof renderKeyHelp>[0]['theme'];
  desk: PipelineDeskView;
  error?: string | null;
  docked?: boolean;
  focused?: boolean;
  // A click on a row: the cursor goes there.
  onPickRow?: (index: number) => void;
  // The mini key dialog is up over the desk (`?` on an empty filter).
  keyHelp?: boolean;
}) {
  const boxW = width;
  const boxH = height;
  const m = theme?.chat ?? {};
  const { state, data } = desk;
  const groups = deskGroups(state, data);
  const shown = groups.flatMap((g) => g.rows);
  const inner = Math.max(1, boxW - 4);
  const message = error ? `⚠ ${error}` : state.notice;
  // The rows the list gets: the frame's border and padding (4), the tab row, the field,
  // the hint, the gaps between them, and the notice when there is one.
  const listRows = Math.max(1, boxH - 4 - 6 - (message ? 1 + textRows(message, inner) : 0));
  const tabTotal = deskRows({ ...state, scope: 'all', filter: '', open: undefined }, data).length;
  const heading = state.prompt
    ? `${ASSISTANT_MARK} Flow Assist · Desk · ${TAB_LABELS[state.tab]} · new pipeline`
    : state.open
      ? `${ASSISTANT_MARK} Flow Assist · Desk · ${TAB_LABELS[state.tab]} · detail`
      : `${ASSISTANT_MARK} Flow Assist · Desk · ${state.scope} · ${shown.length === tabTotal ? tabTotal : `${shown.length} of ${tabTotal}`}`;
  const pick = onPickRow;
  const rowLine = (r: DeskRow, at: number) => {
    const active = at === state.cursor;
    return h(Box, {
      key: `row:${r.id}`,
      flexDirection: 'row',
      width: '100%',
      flexShrink: 0,
      ...(pick ? { onClick: () => pick(at) } : {}),
    },
      h(Text, { bold: true, color: m.accent, selectable: false }, active ? '› ' : '  '),
      h(Box, { flexGrow: 1, flexShrink: 1, overflow: 'hidden', minWidth: Math.min(cellWidth(r.label), Math.floor((inner - 2) / 2)) },
        h(Text, { wrap: 'truncate', bold: active, color: active ? m.accent : undefined }, r.label)),
      r.broken !== undefined || r.off !== undefined
        ? h(Box, { flexShrink: 20, overflow: 'hidden' },
            h(Text, { color: m.warn, selectable: false, wrap: 'truncate' }, `  ${r.broken !== undefined ? `⚠ ${r.broken}` : r.off === 'file' ? 'off in file' : 'off'}`))
        : null,
      h(Box, { flexShrink: 1000, overflow: 'hidden' },
        h(Text, { dim: true, selectable: false, wrap: 'truncate' }, `  ${r.detail.join(' · ')}`)));
  };
  const lines: ReactNode[] = [];
  let cursorLine = 0;
  let at = 0;
  if (state.open) {
    lines.push(h(Text, { key: 'desk-detail-head', bold: true, color: m.accent, wrap: 'truncate', selectable: false }, cutStep(state.open.label, inner)));
    for (const [i, line] of deskDetailLines(state.open, data, desk.detail).entries()) {
      lines.push(h(Text, { key: `desk-detail-${i}`, dim: true, wrap: 'truncate', selectable: false }, cutStep(`  ${line}`, inner)));
    }
    if (shown.length) {
      lines.push(h(Text, { key: 'desk-runs', dim: true, bold: true, wrap: 'truncate', selectable: false }, `runs (${shown.length}):`));
    }
  }
  for (const g of groups) {
    if (!state.open) {
      lines.push(h(Text, { key: `desk-project:${g.project ?? ''}`, dim: true, bold: true, selectable: false, wrap: 'truncate' }, cutLeft(projectName(g.project), inner)));
    }
    for (const r of g.rows) {
      if (at === state.cursor) cursorLine = lines.length;
      lines.push(rowLine(r, at++));
    }
  }
  const offset = windowAround(lines, cursorLine, listRows).start;
  const cursorRow = shown[state.cursor];
  const hintTable = deskHintTable(state, cursorRow);
  const hint = fitHints(hintTable, inner).row;
  // The field row: the filter, or — while `^N` asks a pipeline's name — the name field
  // that replaced it.
  const field = state.prompt
    ? filterField('name ❯ ', state.prompt.text, m)
    : filterField('filter ❯ ', state.filter, m);
  const box = h(Box, docked ? { width, height, flexDirection: 'column' } : overlay(width, height),
    h(Box, {
      border: 'round',
      backgroundColor: m.bg,
      color: m.text,
      borderBackgroundColor: m.bg,
      borderColor: chatFrameBorder(m, focused),
      borderTitle: cutStep(heading, Math.max(0, boxW - 4)),
      width: boxW,
      height: boxH,
      padding: 1,
      flexDirection: 'column',
      gap: 1,
      overflow: 'hidden',
      selectionScope: true,
    },
      tabRow(state, data, inner),
      h(ScrollBox, { flexGrow: 1, flexShrink: 1, flexDirection: 'column', scrollbar: true, isActive: false, offset },
        lines.length ? lines : h(Text, { dim: true }, '')),
      message ? h(Text, { color: error ? m.danger : m.warn, wrap: 'wrap' }, message) : null,
      h(Box, { flexDirection: 'column', width: '100%', flexShrink: 0, backgroundColor: m.fieldBg }, field),
      hint ? h(Text, { dim: true, wrap: 'truncate', selectable: false }, hint) : null));
  return keyHelp
    ? h(Fragment, null, box, renderKeyHelp({ width, height, theme, hints: hintTable, docked }))
    : box;
}
