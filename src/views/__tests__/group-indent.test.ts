// An opened group indents its contents one cell per open nesting level: a record one
// cell right of the stretch's summary line, a record's body one cell right of the
// record. The indent is CHROME on the row's left — painted like the gutters, never
// copied by a drag, never a wrapped cell — and the summary line itself stays at its
// column. Pure `chatRows` output (the rows' `indent`) plus one rendered frame for the
// drawn columns and a drag for the copy rule.
import { expect, test } from 'bun:test';
import { createElement as h } from 'react';
import { render } from '@flowtty/react';
import { TestBackend } from '@flowtty/core/testing';
import { chatRows, renderChatModal, type RowOpts } from '../modals.js';

const rowText = (r: { spans?: { text?: unknown }[] }) => (r.spans ?? []).map((sp) => String(sp.text ?? '')).join('');
const opts = (except: Iterable<string>): RowOpts => ({
  wrap: 60, folds: { open: false, except: new Set(except) }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: 0, palette: {},
});

// A turn of one call: its stretch folds to `+ 1 command`; opening the stretch gives one
// record line, opening the record its body (`args: …`, `→ ok`, the result's lines).
const msg = {
  role: 'assistant', content: 'Done.',
  parts: [{ kind: 'tools', runs: [{ name: 'run_command', outcome: 'ok', args: { command: 'bun test' }, detail: 'ok' }] }],
};
const closed = chatRows([msg as never], opts([]));
const groupId = closed.find((r) => r.group)!.group!.id;
const recordId = `${groupId}:1`;

test('an open group indents its records one cell, and an open record its body one more', () => {
  // The closed group draws its summary alone and no indent at all.
  expect(closed.some((r) => r.group)).toBe(true);
  expect(closed.every((r) => !r.indent)).toBe(true);
  // The same summary line at the same column once the group is open — only members
  // indent; the group line itself stays where it was.
  const open = chatRows([msg as never], opts([groupId]));
  expect(open.find((r) => r.group)!.indent).toBeFalsy();
  expect(rowText(closed.find((r) => r.group)!)).toBe(rowText(open.find((r) => r.group)!));
  // A record line is one open level below the summary: one cell.
  const record = open.find((r) => r.record)!;
  expect(record.indent).toBe(1);
  // With the record closed there is no body under it at all.
  expect(open.some((r) => r.fold === recordId && !r.record)).toBe(false);
  // The record's body is one level below the record: cumulative, one cell per open
  // level — one cell right of the record the body hangs under.
  const both = chatRows([msg as never], opts([groupId, recordId]));
  const recordRow = both.find((r) => r.record)!;
  expect(recordRow.indent).toBe(1);
  const body = both.filter((r) => r.fold === recordId && !r.record);
  expect(body.length).toBeGreaterThan(0);
  for (const row of body) expect(row.indent).toBe((recordRow.indent ?? 0) + 1);
  // The body's rows hold their own text and nothing of the indent: the indent is
  // chrome on the row's left (drawn at render), never part of its spans' text.
  expect(rowText(body[0]!)).toBe('args: {"command":"bun test"}');
  expect(String(body[0]!.spans![0]!.text)).not.toMatch(/^\s/);
});

test('the drawn rows start one cell right per open level, and the indent is never copied', async () => {
  const base = {
    width: 80, height: 24,
    theme: { chat: { userBg: undefined }, log: { bg: undefined }, base: { bg: undefined } },
    messages: [msg as never], input: '', streaming: false,
  };
  const frameOf = async (except: string[]) => {
    const backend = new TestBackend(80, 24);
    const handle = await render(h(renderChatModal, { ...base, folds: { open: false, except: new Set(except) } } as never), backend);
    return { lines: (backend.lastFrame ?? '').split('\n'), handle };
  };
  const at = (lines: string[], text: string) => {
    const y = lines.findIndex((l) => l.includes(text));
    expect(y).toBeGreaterThanOrEqual(0);
    return y;
  };
  // A row's start is its first ink: the fold marker on a fold line, the text on a body
  // row. Each glyph below is the first ink of its own row.
  const ink = (lines: string[], text: string, glyph: string) => lines[at(lines, text)]!.indexOf(glyph);
  const open = await frameOf([groupId, recordId]);
  const sum = ink(open.lines, '+ 1 command', '▾');
  const rec = ink(open.lines, '⌁ bun test · ok', '▾');
  const body = ink(open.lines, 'args: {"command":"bun test"}', 'args');
  // The record row starts one cell right of the group line, and the body one cell
  // right of the record — one column per open level.
  expect(rec).toBe(sum + 1);
  expect(body).toBe(rec + 1);
  // The group line keeps its column whatever is open under it: the folded screen's
  // `▸ + 1 command` starts where the open screen's `▾ + 1 command` does.
  const folded = await frameOf([]);
  expect(ink(folded.lines, '+ 1 command', '▸')).toBe(sum);
  folded.handle.unmount();

  // The indent is chrome: a drag over a member row copies its content and none of the
  // indent — the copied text starts at the content, with no leading spaces.
  const yBody = at(open.lines, 'args: {"command":"bun test"}');
  const bodyLine = open.lines[yBody]!;
  const drag = open.handle.select({ x: body - 4, y: yBody }, { x: bodyLine.length, y: yBody });
  expect(drag).toBe('args: {"command":"bun test"}');
  // Over the indent and gutter cells alone there is nothing selectable at all.
  expect(open.handle.select({ x: body - 4, y: yBody }, { x: body - 1, y: yBody })).toBe('');
  // A record line is host chrome all through: a drag over it copies nothing.
  const yRecord = at(open.lines, '⌁ bun test · ok');
  expect(open.handle.select({ x: rec - 3, y: yRecord }, { x: rec + 12, y: yRecord })).toBe('');
  open.handle.unmount();
});
