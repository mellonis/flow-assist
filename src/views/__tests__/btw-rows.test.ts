// The `/btw` aside in the chat rows: the `‡ ` mark on the question and the answer,
// the answer's quiet line (`btw · 1s`) with the fork action's hint beside it, the error
// row, the live mark of a running answer, and the fold boundary the aside pair draws
// across a stretch of the work. Pure `chatRows` output (the gutter is `marker()`'s,
// drawn at render) plus one frame for the hint strip's spin.
import { expect, test } from 'bun:test';
import { createElement as h } from 'react';
import { render } from '@flowtty/react';
import { TestBackend } from '@flowtty/core/testing';
import { chatRows, groupableRow, renderChatModal, splitGroups, type RowOpts } from '../modals.js';
import { cellWidth } from '../../cells.js';

const rowText = (r: { spans?: { text?: unknown }[] }) => (r.spans ?? []).map((sp) => String(sp.text ?? '')).join('');
const opts = (now = 0): RowOpts => ({
  wrap: 60, folds: { open: false, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now, palette: {},
});

test('the aside rows carry the ‡ mark', () => {
  const question = { role: 'btw', content: 'а что с фикстурой во 2 шаге?', btwId: 'btw-1', cut: { api: 0, mark: '' }, askedAt: 1000 };
  const answer = { role: 'btw-answer', content: 'Fixture is late.', btwId: 'btw-1', duration: 1000, tokens: 1220 };
  // A collapsed stretch beside the aside: its rows must read as they did.
  const work = {
    role: 'assistant', content: 'Done.',
    parts: [{ kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] }],
  };
  const rows = chatRows([work as never, question as never, answer as never], opts(0));
  const text = rows.map(rowText);
  const q = text.find((t) => t.includes('а что с фикстурой'));
  const a = text.find((t) => t.includes('Fixture is late.'));
  // The question is the person's, its text prefixed `‡ `.
  expect(q!.startsWith('‡ ')).toBe(true);
  // The answer's quiet part reads `btw · 1s`, the token count beside it, then the
  // answer itself. The stored `content` is exactly the text — nothing is marked up.
  expect(a!.startsWith('‡ btw · 1s · 1.2k tok')).toBe(true);
  expect(a!.includes('Fixture is late.')).toBe(true);
  // No tokens: the quiet part is `btw · 1s` alone.
  const spare = chatRows([question as never, { role: 'btw-answer', content: 'Fixture is late.', btwId: 'btw-1', duration: 1000 } as never], opts(0)).map(rowText);
  expect(spare.find((t) => t.includes('Fixture is late.'))!.startsWith('‡ btw · 1s   Fixture')).toBe(true);
  // The collapsed run beside the aside is unaffected by it.
  expect(text.filter((t) => t.startsWith('+ '))).toEqual(['+ 1 tool']);
});

test('the aside pair spans the gap: no quiet row falls out under the answer', () => {
  const question = { role: 'btw', content: 'why?', btwId: 'btw-1', cut: { api: 0, mark: '' }, askedAt: 1000 };
  const answer = { role: 'btw-answer', content: 'Fixture is late.', btwId: 'btw-1', duration: 1000 };
  const rows = chatRows([question as never, answer as never], opts(0));
  // The exchange is its two rows (and the gap between messages) — the quiet line is
  // the answer row's own head, never a row beneath it.
  expect(rows.map(rowText).filter((t) => t.includes('btw · 1s'))).toHaveLength(1);
});

test('an error answer draws ‡ btw and the failing thing\'s words, no quiet line', () => {
  const answer = { role: 'btw-answer', content: '', btwId: 'btw-1', duration: 1200, error: 'the model sent no answer' };
  const rows = chatRows([answer as never], opts(0));
  const row = rows.find((r) => rowText(r).includes('the model sent no answer'))!;
  expect(rowText(row)).toBe('‡ btw   the model sent no answer');
  // The error text is the error colour; the quiet parts (` · 1s · …`) are absent.
  const mark = (row.spans ?? []).find((sp) => String(sp.text ?? '').includes('the model'))!;
  expect(mark.mark).toBe('error');
  expect(rowText(row)).not.toContain(' · 1');
  expect(rowText(row)).not.toContain('tok');
});

test('a running answer carries the streaming live mark', () => {
  const pending = { role: 'btw-answer', content: '', btwId: 'btw-1', live: '…' };
  const rows = chatRows([pending as never], opts(0));
  const row = rows.find((r) => rowText(r).includes('…'))!;
  expect(row.liveMark).toBe(true);
  expect(rowText(row).startsWith('‡ btw')).toBe(true);
  // Once the answer lands the live mark is the answer's own `ƒ ` again (mark drawn
  // at render): the row is `first` and carries no live mark.
  const done = chatRows([{ role: 'btw-answer', content: 'Done.', btwId: 'btw-1', duration: 2000 } as never], opts(0));
  const finished = done.find((r) => rowText(r).includes('Done.'))!;
  expect(finished.liveMark).toBeUndefined();
  expect(finished.first).toBe(true);
});

test('the aside rows are never groupable', () => {
  const question = { role: 'btw', content: 'why?', btwId: 'btw-1', cut: { api: 0, mark: '' }, askedAt: 1000 };
  const answer = { role: 'btw-answer', content: 'Because.', btwId: 'btw-1', duration: 1000 };
  const rows = chatRows([question as never, answer as never], opts(0));
  for (const row of rows.filter((r) => r.role === 'btw' || r.role === 'btw-answer')) expect(groupableRow(row)).toBe(false);
  // A run of groupable rows split by an aside yields two groups.
  const work = (n: number) => ({
    role: 'assistant', content: '',
    parts: Array.from({ length: n }, () => ({ kind: 'tools' as const, runs: [{ name: 'read_file', outcome: 'ok' }] })),
  });
  const mixed = chatRows([work(1) as never, question as never, answer as never, work(2) as never], opts(0));
  expect(mixed.filter((r) => r.group).map(rowText)).toEqual(['+ 1 read', '+ 2 reads']);
  // The same split under the walk that makes the stretches: two runs, the aside pair
  // between them. `open` notes draw the members in full (the grouping has not run),
  // so the walk sees the runs before they fold.
  const open = chatRows([work(1) as never, question as never, answer as never, work(2) as never], { ...opts(), notes: 'open' });
  const runs = splitGroups(open);
  expect(runs).toHaveLength(2);
  const qAt = open.findIndex((r) => r.role === 'btw');
  const aAt = open.findIndex((r) => r.role === 'btw-answer');
  expect(runs[0]!.start + runs[0]!.members.length).toBeLessThan(qAt);
  expect(runs[1]!.start).toBeGreaterThan(aAt);
  // Without the aside the same work is ONE stretch.
  const whole = chatRows([work(1) as never, work(2) as never], opts(0));
  expect(whole.filter((r) => r.group).map(rowText)).toEqual(['+ 3 reads']);
});

test('the quiet line hosts the fork action, named by its bound cap', () => {
  const question = { role: 'btw', content: 'why?', btwId: 'btw-1', cut: { api: 0, mark: '' }, askedAt: 1000 };
  const answer = { role: 'btw-answer', content: 'Because.', btwId: 'btw-1', duration: 1000 };
  // The cap comes from the binding (`host.keyCap('btwFork')`), never a key spelled in
  // the hint itself.
  const rows = chatRows([question as never, answer as never], { ...opts(0), forkKey: '^f' });
  const a = rows.map(rowText).find((t) => t.includes('Because.'))!;
  expect(a.startsWith('‡ btw · 1s · ^f fork   Because.')).toBe(true);
  // Unbound: the hint is not drawn at all — a key nobody has is never promised.
  const plain = chatRows([question as never, answer as never], opts(0)).map(rowText).find((t) => t.includes('Because.'))!;
  expect(plain).not.toContain('fork');
  // A running answer is not there to branch at yet: no hint beside its live mark.
  const pending = chatRows([{ role: 'btw-answer', content: '', btwId: 'btw-1', live: '…' } as never], { ...opts(0), forkKey: '^f' }).map(rowText);
  expect(pending.join('\n')).not.toContain('fork');
});

test('only the newest finished aside names the fork action', () => {
  const pair = (id: string, answer: string) => [
    { role: 'btw', content: `why ${id}?`, btwId: id, cut: { api: 0, mark: '' }, askedAt: 1000 },
    { role: 'btw-answer', content: answer, btwId: id, duration: 1000 },
  ];
  const rows = chatRows([...pair('btw-1', 'First.'), ...pair('btw-2', 'Second.')] as never[], { ...opts(0), forkKey: '^f' });
  const text = rows.map(rowText);
  // The fork key acts on ONE exchange — the newest one — so only its quiet line may
  // say so; the older answer names no key that would branch at another exchange.
  expect(text.find((t) => t.includes('Second.'))!.startsWith('‡ btw · 1s · ^f fork   Second.')).toBe(true);
  const older = text.find((t) => t.includes('First.'))!;
  expect(older.startsWith('‡ btw · 1s   First.')).toBe(true);
  expect(older).not.toContain('fork');
});

test('the quiet head and the error head are chrome: a drag copies the answer, never the ‡ btw head', async () => {
  const question = { role: 'btw', content: 'why?', btwId: 'btw-1', cut: { api: 0, mark: '' }, askedAt: 1000 };
  const answer = { role: 'btw-answer', content: 'Because.', btwId: 'btw-1', duration: 1000 };
  const base = {
    width: 80, height: 24,
    theme: { chat: { userBg: undefined }, log: { bg: undefined }, base: { bg: undefined } },
    input: '', streaming: false,
  };
  // The frame with the exchange: the copied text must start at the content — the
  // `‡ btw · 1s` head is chrome (the row's first span), never part of a drag's copy.
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, { ...base, messages: [question as never, answer as never] } as never), backend);
  const lines = (backend.lastFrame ?? '').split('\n');
  const y = lines.findIndex((l) => l.includes('Because.'));
  expect(y).toBeGreaterThanOrEqual(0);
  const line = lines[y]!;
  const x = line.indexOf('‡');
  expect(x).toBeGreaterThanOrEqual(0);
  const copy = handle.select({ x, y }, { x: line.length, y });
  expect(copy.startsWith('‡')).toBe(false);
  expect(copy).toBe('Because.');
  handle.unmount();

  // The error row's `‡ btw ` head is chrome the same way.
  const failed = { role: 'btw-answer', content: '', btwId: 'btw-2', duration: 1200, error: 'the model sent no answer' };
  const backend2 = new TestBackend(80, 24);
  const handle2 = await render(h(renderChatModal, { ...base, messages: [failed as never] } as never), backend2);
  const lines2 = (backend2.lastFrame ?? '').split('\n');
  const y2 = lines2.findIndex((l) => l.includes('the model sent no answer'));
  expect(y2).toBeGreaterThanOrEqual(0);
  const line2 = lines2[y2]!;
  const copy2 = handle2.select({ x: line2.indexOf('‡'), y: y2 }, { x: line2.length, y: y2 });
  expect(copy2).toBe('the model sent no answer');
  handle2.unmount();
});

test('narrow width: the answer row never exceeds the inner width', () => {
  const question = { role: 'btw', content: 'why?', btwId: 'btw-1', cut: { api: 0, mark: '' }, askedAt: 1000 };
  const answer = { role: 'btw-answer', content: 'Because the fixture is late.', btwId: 'btw-1', duration: 1000, tokens: 1220 };
  // The narrow case: `‡ btw · 1s · 1.2k tok   ` (24 cells) leaves under ten cells of
  // the inner width — a wrap budget floored at ten draws the head row past the inner
  // width and clips its tail. The row's text is head plus the answer's first
  // line and may never exceed the inner width (wrap less the gutter).
  const wrap = 32;
  const inner = wrap - 2;
  const rows = chatRows([question as never, answer as never], { ...opts(0), wrap });
  for (const row of rows) expect(cellWidth(rowText(row))).toBeLessThanOrEqual(inner);
  // Deeper narrow still: the head itself is cut to leave the answer one cell, and the
  // row still fits the inner width.
  const tiny = chatRows([question as never, answer as never], { ...opts(0), wrap: 20 });
  for (const row of tiny) expect(cellWidth(rowText(row))).toBeLessThanOrEqual(18);
});

test('the hint strip spins ‡ btw while an aside runs', async () => {
  const boot = async (btwPending: number) => {
    const backend = new TestBackend(120, 30);
    const handle = await render(h(renderChatModal, {
      width: 120, height: 30, theme: undefined, messages: [], input: '', streaming: false, btwPending,
    } as never), backend);
    const frame = backend.lastFrame ?? '';
    handle.unmount();
    return frame;
  };
  expect(await boot(1)).toContain('‡ btw');
  expect(await boot(2)).toContain('‡ btw');
  expect(await boot(0)).not.toContain('‡ btw');
});
