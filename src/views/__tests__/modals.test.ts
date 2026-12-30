import { expect, test } from 'bun:test';
import { createElement as h } from 'react';
import { render, stringWidth, Box, Text } from '@flowtty/react';
import { TestBackend } from '@flowtty/core/testing';
import { buildModels, resolveAppTheme } from '../../playback/theme.js';
import { CHAT_KEYS } from '../../playback/palette-defaults.js';
import { toggleFold } from '../../assistant/folds.js';
import { blockRows, COMPLETION_MIN_WIDTH, chatMarkdownOptions, chatRows, completionListBox, condenseRuns, diffFileMove, diffFirstItem, diffHunkMove, diffLastItem, diffPanelBody, diffPanelFileKeys, diffPanelItems, helpEntries, logTitle, pinRow, toolSummary, inputVisualRows, mdLines, chatRoom, nextFoldLevel, pagerTitle, pendingChatRows, renderChatModal, renderCommandPanel, renderCompletionList, renderDiffPanel, renderHelp, renderLogModal, renderReminder, typedLines, type CommandPanelView, type DiffCursor, type RowOpts } from '../modals.js';
import { renderConsole } from '../../assistant/console-view.js';
import { changeView, unifiedDiff, CHANGE_DIFF_MAX_BYTES, CHANGE_DRAW_MAX_LINES, fileDiffCounts, type ChangeView } from '../../assistant/diff.js';
import { diffFileKey, type DiffSection, type FileDiff } from '../../assistant/working-tree.js';
import { lastTurnChanges } from '../../assistant/turn-diff.js';
import { askKey, askStart, type AskState } from '../../assistant/ask.js';
import { keyGlyph } from '../../playback/keys.js';
import { HELP_KEY } from '../hints.js';
import { bumpViewRevision } from '../../assistant/views.js';
import { cellWidth, cutLeft, headClusters } from '../../cells.js';
import { PICKER_ARMED_MS, pickerStart } from '../../assistant/session-picker.js';
import type { SessionRow } from '../../assistant/sessions.js';
import type { ChatMsg } from '../../assistant/conversation-types.js';

// The chat's own keys as the real app resolves them on a dark terminal.
const DARK_CHAT = resolveAppTheme(buildModels({}, []), 'dark').chat!;
const CHAT_DEFAULTS: Record<string, string> = Object.fromEntries(CHAT_KEYS.map((k) => [k, DARK_CHAT[k]!]));

// The trail condenses a run of one tool ending one way into a count — except a call
// that returned images, whose marks are what the person looks for.
test('condenseRuns counts same-name same-outcome calls, and never folds a call that returned images', () => {
  const ok = (name: string, images?: { name: string }[]) => ({ name, outcome: 'ok', ...(images ? { images } : {}) });
  expect(condenseRuns([ok('read_file'), ok('read_file'), ok('read_file')]).map((c) => c.n)).toEqual([3]);
  expect(condenseRuns([ok('get_shots'), ok('get_shots', [{ name: 'a.png' }]), ok('get_shots')]).map((c) => [c.run.name, c.n, c.run.images?.length ?? 0])).toEqual([['get_shots', 1, 0], ['get_shots', 1, 1], ['get_shots', 1, 0]]);
});

// The built-in modal renderers, driven directly so the chat/help/log surfaces are
// actually drawn. Each renderer is pure — it takes props and returns an element —
// so render(h(view, props), TestBackend) and `lastFrame` assertions are enough.
// `render` is async (it mounts the element into the backend), so every test awaits
// it and calls `unmount()` to tear the element down.

const baseChat = {
  width: 80,
  height: 24,
  theme: { chat: { userBg: undefined }, log: { bg: undefined }, base: { bg: undefined } },
  messages: [] as { role: string; content?: string | null }[],
  input: '',
  streaming: false,
};

test('the head strip is a note row at the top of what is drawn — never a message', async () => {
  const backend = new TestBackend(80, 24);
  const line = 'in ~/proj · shell ~/other · "a title", last 16:05';
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      width: 80,
      height: 24,
      messages: [{ role: 'user', content: 'hello' }],
      head: { where: line, open: false, details: [], screens: [] },
      headKey: 'i',
    }),
    backend,
  );
  handle.unmount();
  const rows = backend.lastFrame.split('\n');
  const note = rows.findIndex((r) => r.includes(line));
  expect(note).toBeGreaterThanOrEqual(0);
  // At the top of what is drawn: above the conversation's rows, under the title bar.
  expect(note).toBeLessThan(rows.findIndex((r) => r.includes('hello')));
  // Closed, it says how to unfold it — the key from its binding and the screen count.
  expect(rows[note]).toContain('▸ info');
  // A blank row under it keeps the strip off the conversation, folded as it is open.
  expect(rows[note + 1]).not.toContain('hello');
  expect(rows[note + 1].replace(/[│\s]/g, '')).toBe('');
  expect(rows.findIndex((r) => r.includes('hello'))).toBeGreaterThan(note + 1);
  // Without it the frame is as before — the title bar is never restyled.
  const plain = new TestBackend(80, 24);
  const h2 = await render(h(renderChatModal, { ...baseChat, width: 80, height: 24, messages: [{ role: 'user', content: 'hello' }] }), plain);
  h2.unmount();
  expect(plain.lastFrame.split('\n')[0]).toEqual(backend.lastFrame.split('\n')[0]);
  expect(plain.lastFrame).not.toContain('in ~/proj');
});

test('the head strip open names the screens on screen and the session details', async () => {
  const backend = new TestBackend(100, 24);
  const line = 'in ~/proj · shell ~/other';
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      width: 100,
      height: 24,
      messages: [{ role: 'user', content: 'hello' }],
      head: {
        where: line,
        open: true,
        details: [{ label: 'model', value: 'deep' }, { label: 'shell', value: '~/proj' }],
        screens: [
          { label: 'Board: Frontend', current: true, focus: { screen: 'boards:show', params: { board: 'front' } } },
          { label: 'Board: Backend', focus: { screen: 'boards:show', params: { board: 'back' } } },
        ],
      },
      headKey: 'i',
    }),
    backend,
  );
  handle.unmount();
  const frame = backend.lastFrame;
  // The where row says the strip is open, then the group and the two screens: the
  // current one marked, focusable rows led by ⏎.
  expect(frame).toContain(`${line}  ▾ info`);
  expect(frame).toContain('· on screen');
  expect(frame).toContain('▸ ⏎ Board: Frontend');
  expect(frame).toContain('⏎ Board: Backend');
  expect(frame).toContain('· model  deep');
  expect(frame).toContain('· shell  ~/proj');
  // The transcript sits below the strip.
  const rows = frame.split('\n');
  expect(rows.findIndex((r) => r.includes('▾ info'))).toBeLessThan(rows.findIndex((r) => r.includes('hello')));
  expect(rows.findIndex((r) => r.includes('· shell  ~/proj'))).toBeLessThan(rows.findIndex((r) => r.includes('hello')));
});

// The strip takes its rows off the transcript: on a short box the open strip gives
// way to a closed one rather than squeezing the conversation past its last few rows.
test('the head strip stays closed when opening it would leave fewer than three transcript rows', () => {
  const head = { where: 'in ~/proj', open: true, details: [{ label: 'model', value: 'm' }, { label: 'shell', value: '~' }], screens: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] };
  const open = chatRoom({ width: 80, height: 24, input: '', head });
  expect(open.headLayout.open).toBe(true);
  // the where row, the on-screen heading, the details, the screens, the blank row under it
  expect(open.headLayout.rows).toBe(1 + 1 + 2 + 3 + 1);
  // With room for only some screens the list is capped; with none it closes.
  const capped = chatRoom({ width: 80, height: 16, input: '', head });
  expect(capped.headLayout.open).toBe(true);
  expect(capped.headLayout.screens).toHaveLength(1);
  expect(capped.headLayout.rows).toBe(1 + 1 + 2 + 1 + 1);
  const tiny = chatRoom({ width: 80, height: 10, input: '', head });
  expect(tiny.headLayout.open).toBe(false);
  // folded: the where row and the blank row under it
  expect(tiny.headLayout.rows).toBe(2);
});

test('the open head strip stands on the panel ground in the chat ink; folded it is dim and groundless', async () => {
  const backend = new TestBackend(100, 24);
  const theme = { ...baseChat.theme, chat: { ...baseChat.theme.chat, fieldBg: '#262626' } };
  const head = { where: 'in ~/proj', open: false, details: [{ label: 'model', value: 'deep' }], screens: [] };
  const folded = await render(
    h(renderChatModal, { ...baseChat, theme, width: 100, height: 24, messages: [], head, headKey: 'i' }),
    backend,
  );
  folded.unmount();
  const cellAt = (needle: string, at = 'model') => {
    const rows = backend.lastFrame.split('\n');
    const y = rows.findIndex((r) => r.includes(needle));
    const x = rows[y]!.indexOf(at);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(x).toBeGreaterThanOrEqual(0);
    return backend.lastBuffer!.get(x, y).style;
  };
  expect(cellAt('▸ info', 'info').dim).toBe(true);
  expect(cellAt('▸ info', 'info').bg).toBeUndefined();

  const open = await render(
    h(renderChatModal, { ...baseChat, theme, width: 100, height: 24, messages: [], head: { ...head, open: true }, headKey: 'i' }),
    backend,
  );
  open.unmount();
  const where = cellAt('▾ info', 'info');
  const detail = cellAt('· model  deep', 'model');
  expect(where.dim).not.toBe(true);
  expect(where.bg).toBe('#262626');
  expect(detail.dim).not.toBe(true);
  expect(detail.bg).toBe('#262626');
});

test('an open head strip with no screen on screen draws no on-screen heading and keeps a blank row under it', async () => {
  const backend = new TestBackend(100, 24);
  const head = { where: 'in ~/proj', open: true, details: [{ label: 'model', value: 'deep' }], screens: [] };
  const room = chatRoom({ width: 100, height: 24, input: '', head });
  expect(room.headLayout.open).toBe(true);
  expect(room.headLayout.rows).toBe(1 + 1 + 1);
  const handle = await render(
    h(renderChatModal, { ...baseChat, width: 100, height: 24, messages: [{ role: 'user', content: 'hello' }], head, headKey: 'i' }),
    backend,
  );
  handle.unmount();
  const rows = backend.lastFrame.split('\n');
  expect(backend.lastFrame).not.toContain('on screen');
  const detailAt = rows.findIndex((r) => r.includes('· model  deep'));
  const helloAt = rows.findIndex((r) => r.includes('hello'));
  expect(detailAt).toBeGreaterThanOrEqual(0);
  // The row under the details is blank; the transcript follows below it.
  expect(rows[detailAt + 1]).not.toContain('·');
  expect(rows[detailAt + 1]).not.toContain('hello');
  expect(helloAt).toBeGreaterThan(detailAt + 1);
});

test('chat marks who is speaking with a gutter marker, not a role label', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      messages: [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi there' },
      ],
    }),
    backend,
  );
  // The person's message carries the input field's own prompt, the answer the
  // assistant's ƒ — both in the same two-cell gutter, so the text lines up.
  expect(backend.lastFrame).toContain('❯ hello');
  expect(backend.lastFrame).toContain('ƒ hi there');
  expect(backend.lastFrame).not.toMatch(/\bYou\b|\bAssistant\b/);
  handle.unmount();
});

test('person rows keep the two-cell gutter under the ❯ mark', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      messages: [
        { role: 'user', content: 'hello' },
        { role: 'user', content: 'а что с git?', midTurn: true },
        {
          role: 'assistant', content: 'Итог',
          parts: [
            { kind: 'text', text: 'Смотрю.' },
            { kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] },
          ],
        },
      ],
    } as never),
    backend,
  );
  expect(backend.lastFrame).toContain('❯ hello');
  // A steer row answers under the same column: the gutter stays two cells, so the
  // `→` of the answer lines up under the `❯` of the message it answers.
  const lines = (backend.lastFrame ?? '').split('\n');
  const personRow = lines.find((l) => l.includes('❯ hello')) ?? '';
  const steerRow = lines.find((l) => l.includes('→ Смотрю.')) ?? '';
  expect(steerRow).not.toBe('');
  expect(personRow.indexOf('hello') - personRow.indexOf('❯')).toBe(2);
  expect(steerRow.indexOf('Смотрю.') - steerRow.indexOf('→')).toBe(2);
  expect(personRow.indexOf('hello')).toBe(steerRow.indexOf('Смотрю.'));
  handle.unmount();
});

test('chat marks a background result with its own marker and ground, never as the person', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      // The text a `background` task posts carries no "[background]" prefix: the ◆
      // marker and its own ground are what set it apart from the person's messages.
      // The colours a real app resolves from the theme (baseChat carries none).
      theme: { chat: CHAT_DEFAULTS },
      messages: [{ role: 'bg', content: 'hello world finished:\nhello world' }],
    }),
    backend,
  );
  const rows = backend.lastFrame.split('\n');
  const y = rows.findIndex((r) => r.includes('◆ hello world finished:'));
  expect(y).toBeGreaterThanOrEqual(0);
  expect(backend.lastFrame).not.toContain('❯ hello world');
  expect(backend.lastFrame).not.toContain('[background]');
  // Its ground differs from the person's, so the two are told apart at a glance.
  const cell = backend.lastBuffer!.get(rows[y]!.indexOf('◆'), y).style;
  expect(cell.fg).toBe(CHAT_DEFAULTS.bgAccent);
  expect(cell.bg).toBe(CHAT_DEFAULTS.bgBg);
  expect(cell.bg).not.toBe(CHAT_DEFAULTS.userBg);
  handle.unmount();
});

// A row another agent wrote — a sibling child's message (`from`), a model `tell` or a
// pipeline leg (`origin`) — draws in the data family's look: the `◆` marker and the bg
// ground, its text as data. It is never the person's own `❯`/`userBg`/typed row.
test('a row another agent wrote is data, never the person\'s own look', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      theme: { chat: CHAT_DEFAULTS },
      messages: [
        { role: 'user', content: '**patch** the docs now', from: { sibling: 'alpha' } },
        { role: 'user', content: 'model words', origin: 'model' },
      ] as never,
    }),
    backend,
  );
  const rows = backend.lastFrame.split('\n');
  const sibling = rows.find((r) => r.includes('patch')) ?? '';
  expect(sibling).not.toBe('');
  expect(rows.some((r) => r.includes('◆ model words'))).toBe(true);
  // Never the person's marker before another agent's words.
  expect(backend.lastFrame).not.toContain('❯ patch');
  expect(backend.lastFrame).not.toContain('❯ model words');
  // The marker and the ground are the data family's, cell for cell...
  const y = rows.indexOf(sibling);
  const cell = backend.lastBuffer!.get(sibling.indexOf('◆'), y).style;
  expect(cell.fg).toBe(CHAT_DEFAULTS.bgAccent);
  expect(cell.bg).toBe(CHAT_DEFAULTS.bgBg);
  expect(cell.bg).not.toBe(CHAT_DEFAULTS.userBg);
  // ...and the text draws as data (markdown), not "as typed".
  expect(sibling).not.toContain('**');
  handle.unmount();
});

// The queued strip is the honesty family's last surface, in TWO blocks by glyph: the
// person's own queued messages wear `⏎` on the warn ink, one line each — everything
// that is NOT the person's own words wears `◆` dim, no ground, no accent: an authored
// queued line names its writer, a waiting inbox item names its label. `⏎` stands above
// `◆` whatever landed first.
test('a queued line names its author on the data look, a person\'s line is unchanged', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      theme: { chat: CHAT_DEFAULTS },
      messages: [],
      queued: [{ text: 'patch the docs now', by: { sibling: 'alpha' } }] as never,
    }),
    backend,
  );
  const rows = backend.lastFrame.split('\n');
  const line = rows.find((r) => r.includes('patch the docs now')) ?? '';
  expect(line).not.toBe('');
  // The authored class: one glyph, one dim ink — the diamond, never `queued:` and never
  // the person's `⏎`.
  expect(line).toContain('◆ «alpha» says: patch the docs now');
  expect(line).not.toContain(`${keyGlyph('return')}`);
  expect(line).not.toContain('queued:');
  const y = rows.indexOf(line);
  const mark = backend.lastBuffer!.get(line.indexOf('◆'), y).style;
  expect(mark.fg).toBeUndefined();
  expect(mark.dim).toBe(true);
  expect(backend.lastBuffer!.get(line.indexOf('patch'), y).style.bg).toBeUndefined();
  expect(backend.lastBuffer!.get(line.indexOf('patch'), y).style.bg).not.toBe(CHAT_DEFAULTS.userBg);
  handle.unmount();
  // The person's own queued line: its `⏎` head, its text flattened to one line — a NEL
  // (U+0085, drawn as a line break on some terminals) folds to a space, as in a label.
  const plain = new TestBackend(80, 24);
  const h2 = await render(
    h(renderChatModal, { ...baseChat, messages: [], queued: [{ text: 'typed\u0085line' }] as never }),
    plain,
  );
  expect(plain.lastFrame).toContain(`${keyGlyph('return')} typed line`);
  expect(plain.lastFrame).not.toContain('◆');
  h2.unmount();
});

// (a) The strip's two blocks in delivery order: the person's queued `⏎` line in the warn
// ink, and UNDER it the waiting child result as a dim `◆ <label>: <head>` row — the
// glyph is the one the line will wear when it enters the chat as framed data.
test('a waiting child result draws a dim ◆ row under the queued ⏎ line', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      theme: { chat: CHAT_DEFAULTS },
      messages: [],
      queued: [{ text: 'check the diff next' }] as never,
      inboxDrawn: [{ label: 'scout', head: 'task finished: all good' }] as never,
    }),
    backend,
  );
  const rows = backend.lastFrame.split('\n');
  const queuedAt = rows.findIndex((r) => r.includes('check the diff next'));
  const inboxAt = rows.findIndex((r) => r.includes('◆ scout: task finished: all good'));
  expect(queuedAt).toBeGreaterThan(0);
  expect(inboxAt).toBeGreaterThan(queuedAt);
  // The queued line keeps its warn ink — the theme's warn, read against the theme map —
  // and the inbox row is dim with no ground of its own.
  const queuedY = rows[queuedAt]!.indexOf(keyGlyph('return'));
  expect(backend.lastBuffer!.get(queuedY, queuedAt).style.fg).toBe(CHAT_DEFAULTS.warn);
  const markY = rows[inboxAt]!.indexOf('◆');
  expect(backend.lastBuffer!.get(markY, inboxAt).style.fg).toBeUndefined();
  expect(backend.lastBuffer!.get(markY, inboxAt).style.dim).toBe(true);
  expect(backend.lastBuffer!.get(markY, inboxAt).style.bg).toBeUndefined();
  handle.unmount();
});

// (a4) The blocks hold their order even when arrivals interleave: a queued message typed
// after the result landed still draws ABOVE it — the person's words are read first.
test('an own queued message stands above an older inbox item whatever landed first', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      theme: { chat: CHAT_DEFAULTS },
      messages: [],
      inboxDrawn: [{ label: 'scout', head: 'the scan ended' }] as never,
      queued: [{ text: 'typed after it landed' }] as never,
    }),
    backend,
  );
  const rows = backend.lastFrame.split('\n');
  const queuedAt = rows.findIndex((r) => r.includes('typed after it landed'));
  const inboxAt = rows.findIndex((r) => r.includes('the scan ended'));
  expect(queuedAt).toBeGreaterThan(0);
  expect(inboxAt).toBeGreaterThan(queuedAt);
  handle.unmount();
});

// (b) Four waiting items draw three `◆` rows and fold the rest into a count.
test('more than three waiting inbox items fold into a count', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      theme: { chat: CHAT_DEFAULTS },
      messages: [],
      inboxDrawn: [
        { label: 'alpha', head: 'first' },
        { label: 'beta', head: 'second' },
        { label: 'gamma', head: 'third' },
        { label: 'delta', head: 'fourth' },
      ] as never,
    }),
    backend,
  );
  const rows = backend.lastFrame.split('\n');
  for (const line of ['◆ alpha: first', '◆ beta: second', '◆ gamma: third']) expect(rows.some((r) => r.includes(line))).toBe(true);
  expect(rows.some((r) => r.includes('fourth'))).toBe(false);
  expect(rows.some((r) => r.includes('… +1 more'))).toBe(true);
  handle.unmount();
});

// (c) With nothing waiting, no `◆` row is drawn at all.
test('no waiting inbox items draw no ◆ row', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, { ...baseChat, theme: { chat: CHAT_DEFAULTS }, messages: [] }),
    backend,
  );
  expect(backend.lastFrame).not.toContain('◆');
  handle.unmount();
});

// (a3) The key tails ride the LAST own line — the one ↑ takes back — and a held queue
// draws `· held` on every own line, its tail naming ⇥ release. A tail that would not fit
// is cut, never wrapped onto the line it rides.
test('the key tails ride the last own line; a held queue marks each own line and offers ⇥ release', async () => {
  const renderAt = async (queued: unknown[], extra: Record<string, unknown> = {}, width = 80) => {
    const backend = new TestBackend(width, 24);
    const handle = await render(
      h(renderChatModal, { ...baseChat, width, theme: { chat: CHAT_DEFAULTS }, messages: [], queued, ...extra } as never),
      backend,
    );
    const rows = backend.lastFrame.split('\n');
    const own = rows.filter((r) => r.includes('a queued line'));
    const take = { rows: own, frame: backend.lastFrame, unmount: () => handle.unmount() };
    return take;
  };
  const both = await renderAt([{ text: 'a queued line' }, { text: 'a queued line' }] as never);
  expect(both.rows).toHaveLength(2);
  expect(both.rows[0]).toContain('a queued line');
  expect(both.rows[0]).not.toContain(keyGlyph('up')); // no tail on the line ↑ does not take
  // Outside a turn ⇥ would do nothing, so its tail is withheld with it.
  expect(both.rows[1]).toContain(`· ${keyGlyph('up')} takes it back`);
  expect(both.rows[1]).not.toContain(keyGlyph('tab'));
  both.unmount();
  // In a turn the tail names what waits and the ⇥ that switches it.
  const inTurn = await renderAt([{ text: 'a queued line' }, { text: 'a queued line' }] as never, { queueWaits: 'step' });
  expect(inTurn.rows[1]).toContain(`· ${keyGlyph('up')} back · ${keyGlyph('tab')} hold to end`);
  inTurn.unmount();
  const held = await renderAt([{ text: 'a queued line' }] as never, { held: true, queueWaits: 'end' });
  expect(held.rows[0]).toContain('· held');
  expect(held.rows[0]).toContain(`· ${keyGlyph('tab')} release`);
  expect(held.rows[0]).not.toContain('hold to end');
  held.unmount();
  // Two queued, held: both lines carry `· held`, the tail rides the last one.
  const heldTwo = await renderAt([{ text: 'a queued line' }, { text: 'a queued line' }] as never, { held: true, queueWaits: 'end' });
  expect(heldTwo.rows[0]).toContain('· held');
  expect(heldTwo.rows[1]).toContain('· held');
  expect(heldTwo.rows[1]).toContain(`· ${keyGlyph('up')} back · ${keyGlyph('tab')} release`);
  heldTwo.unmount();
});

// A kept question and its answer are one block, not two loose lines: both rows sit on
// a quiet ground of their own, the question and the answer in `askInk`. A dismissed
// answer keeps the ground and its ink steps back, so a question nobody answered is
// still one band on the screen.
test('answered question rows carry the ask ground', async () => {
  // Colours the test can tell apart from every other ground and ink the chat ships: the
  // rows take the palette's tokens, whatever a scheme's own values are.
  const chat = { ...CHAT_DEFAULTS, askBg: 'blue', askInk: 'yellow' };
  const messages = [
    { role: 'ask', content: 'Which branch?', answer: 'master' },
    { role: 'ask', content: 'Which checks?', answer: 'dismissed', dismissed: true },
  ];
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      theme: { chat },
      messages,
    }),
    backend,
  );
  const lines = backend.lastFrame.split('\n');
  const find = (needle: string) => {
    const y = lines.findIndex((r) => r.includes(needle));
    expect(y).toBeGreaterThanOrEqual(0);
    const row = lines[y]!;
    return { y, row, x: row.indexOf(needle) };
  };
  const styleAt = (needle: string) => {
    const { y, x } = find(needle);
    return backend.lastBuffer!.get(x, y).style;
  };
  // The question and its answer on one ground, in the palette's own ink.
  const question = styleAt('Which branch?');
  expect(question.bg).toBe(chat.askBg);
  expect(question.fg).toBe(chat.askInk);
  const answer = styleAt('master');
  expect(answer.bg).toBe(chat.askBg);
  expect(answer.fg).toBe(chat.askInk);
  expect(answer.dim).toBeFalsy();
  // The ground runs across the message column, so the pair reads as one band while
  // scanning — not a tint that stops at the end of the words.
  const { y, row, x } = find('Which branch?');
  const border = row.lastIndexOf('│');
  const right = border >= 0 ? border - 2 : row.trimEnd().length - 1;
  expect(right).toBeGreaterThan(x + 'Which branch?'.length);
  expect(backend.lastBuffer!.get(right, y).style.bg).toBe(chat.askBg);
  // The gutters keep their place and their glyphs: `?` over the question, `→` under it,
  // both painted on the same band.
  expect(lines[y]![x - 2]).toBe('?');
  expect(backend.lastBuffer!.get(x - 2, y).style.bg).toBe(chat.askBg);
  const arrow = find('master');
  expect(lines[arrow.y]![arrow.x - 2]).toBe('→');
  expect(backend.lastBuffer!.get(arrow.x - 2, arrow.y).style.bg).toBe(chat.askBg);
  // A dismissed answer keeps the ground and dims its ink.
  const gone = styleAt('dismissed');
  expect(gone.bg).toBe(chat.askBg);
  expect(gone.fg).toBe(chat.askInk);
  expect(gone.dim).toBe(true);
  handle.unmount();
  // The palette is read when the row is drawn: changing a token repaints the rows the
  // conversation already has, with no reload.
  const second = new TestBackend(80, 24);
  const again = await render(
    h(renderChatModal, { ...baseChat, theme: { chat: { ...chat, askBg: 'red', askInk: 'green' } }, messages }),
    second,
  );
  const repainted = second.lastFrame.split('\n');
  const y2 = repainted.findIndex((r) => r.includes('Which branch?'));
  const cell = second.lastBuffer!.get(repainted[y2]!.indexOf('Which branch?'), y2).style;
  expect(cell.bg).toBe('red');
  expect(cell.fg).toBe('green');
  again.unmount();
});

// A question or an answer wider than the column wraps: every row of the pair keeps the
// band, out to the column's edge — not only the first row of each.
test('a wrapped question paints the ask ground on every continuation row', async () => {
  const chat = { ...CHAT_DEFAULTS, askBg: 'blue', askInk: 'yellow' };
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      theme: { chat },
      messages: [{ role: 'ask', content: 'q'.repeat(160), answer: 'a'.repeat(160) }],
    }),
    backend,
  );
  const lines = backend.lastFrame.split('\n');
  const rowsOf = (ch: string) => lines.map((row, i) => ({ row, i })).filter(({ row }) => row.includes(ch.repeat(3)));
  const pair = [...rowsOf('q'), ...rowsOf('a')];
  const q = rowsOf('q').length;
  expect(q).toBeGreaterThan(1);
  expect(rowsOf('a').length).toBeGreaterThan(1);
  for (const { row, i } of pair) {
    const border = row.lastIndexOf('│');
    const right = border >= 0 ? border - 2 : row.trimEnd().length - 1;
    expect(backend.lastBuffer!.get(right, i).style.bg).toBe(chat.askBg);
  }
  handle.unmount();
});

// The gutter marker on a command block's first row: dim/pulsing while it runs, then
// coloured for how it ended — never a code to decode, the way the tail beside it reads.
test("a command block's gutter marker is dim while it runs, ok on exit 0, the error colour otherwise", async () => {
  const theme = { chat: CHAT_DEFAULTS, base: { danger: 'red' } };
  const shellMsg = (data: Record<string, unknown>, phase: string) => ({
    role: 'shell', content: '',
    views: [{ kind: 'console', data: { command: 'echo hi', cwd: '~', text: '', ...data }, phase, startedAt: 0 }],
  });
  const markerStyle = async (msg: unknown, now?: number) => {
    const backend = new TestBackend(80, 24);
    const handle = await render(h(renderChatModal, { ...baseChat, theme, messages: [msg as ChatMsg], ...(now === undefined ? {} : { now }) }), backend);
    const row = backend.lastFrame.split('\n').find((r) => r.includes('echo hi'))!;
    const style = backend.lastBuffer!.get(row.indexOf('echo hi') - 2, backend.lastFrame.split('\n').indexOf(row)).style;
    handle.unmount();
    return style;
  };
  const markerFg = async (msg: unknown, now?: number) => (await markerStyle(msg, now)).fg;
  // Live: the shell colour (same as the `!`/`‼` prompt it was typed with), pinned —
  // never the ok or the error colour, an outcome the run has not reached yet.
  const liveAt0 = await markerStyle(shellMsg({}, 'live'), 0);
  expect(liveAt0.fg).toBe(CHAT_DEFAULTS.shell);
  // The pulse alternates dim on and off over the same clock the elapsed-seconds tail
  // reads, off a `now` sample half a period apart — no timer of its own.
  const liveAt600 = await markerStyle(shellMsg({}, 'live'), 600);
  expect(liveAt600.fg).toBe(CHAT_DEFAULTS.shell);
  expect(liveAt0.dim).not.toBe(liveAt600.dim);
  // Exit 0: ok (green).
  expect(await markerFg(shellMsg({ exitCode: 0, ms: 10, status: 'exit 0' }, 'done'))).toBe(CHAT_DEFAULTS.ok);
  // A non-zero exit, and a run the tool call itself failed on: the error colour.
  expect(await markerFg(shellMsg({ exitCode: 1, ms: 10, status: 'exit 1' }, 'done'))).toBe('red');
  expect(await markerFg(shellMsg({}, 'failed'))).toBe('red');
});

// The gutter marker draws the mark of HOW the run happened — `! ` ordinary, `‼ `
// interactive — the same two characters the field's own prompt uses, whether the
// block is folded to one line or opened to its output. `folded`/`opened` are told
// apart by the output: folded holds it back (one line, no `│ ` body), opened shows it.
const shellMsg = (interactive: boolean) => ({
  role: 'shell', content: '',
  views: [{
    kind: 'console',
    data: { command: 'echo hi', cwd: '~', text: 'out', exitCode: 0, ms: 10, status: 'exit 0', ...(interactive ? { interactive: true } : {}) },
    phase: 'done', startedAt: 0,
  }],
});
const consoleFrame = async (interactive: boolean, open: boolean) => {
  const theme = { chat: CHAT_DEFAULTS, base: { danger: 'red' } };
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, theme, messages: [shellMsg(interactive) as ChatMsg], folds: { open, except: new Set<string>() } }), backend);
  const frame = backend.lastFrame;
  handle.unmount();
  return frame;
};

test('the gutter marker draws the ordinary run mark, folded and opened', async () => {
  const folded = await consoleFrame(false, false);
  expect(folded).toContain('! echo hi');
  expect(folded).not.toContain('│ out'); // folded: one line, the output stays back
  const opened = await consoleFrame(false, true);
  expect(opened).toContain('! echo hi');
  expect(opened).toContain('│ out'); // opened: the output is shown
});

test('the gutter marker draws the interactive run mark, folded and opened', async () => {
  const folded = await consoleFrame(true, false);
  expect(folded).toContain('‼ echo hi');
  expect(folded).not.toContain('│ out');
  const opened = await consoleFrame(true, true);
  expect(opened).toContain('‼ echo hi');
  expect(opened).toContain('│ out');
});

// The marks a stretch's line carries take the trail's tone: red only for a failure
// nobody recovered from, yellow for one a later call of the same tool recovered, and
// the normal colour otherwise — a write never turns it yellow, it only adds its own ✎.
test("a group line marks a failure in the trail's tone, and a write that showed no diff with ✎", async () => {
  const theme = { chat: CHAT_DEFAULTS, base: { danger: 'red' } };
  const marked = async (runs: { name: string; outcome: string }[]) => {
    const backend = new TestBackend(80, 24);
    const handle = await render(h(renderChatModal, { ...baseChat, theme, messages: [{ role: 'assistant', content: 'done', parts: [{ kind: 'tools', runs }] }] }), backend);
    const rows = backend.lastFrame.split('\n');
    const y = rows.findIndex((r) => /\+ \d+ tool/.test(r));
    expect(y).toBeGreaterThanOrEqual(0);
    const line = rows[y]!;
    const fgOf = (glyph: string) => {
      const at = line.indexOf(glyph);
      return at < 0 ? undefined : backend.lastBuffer!.get(at, y).style.fg;
    };
    const fg = fgOf('✗');
    const wrote = fgOf('✎');
    handle.unmount();
    return { fg, wrote, line };
  };
  // Recovered: tool a failed, then succeeded — yellow, not red.
  const recovered = await marked([{ name: 'a', outcome: 'error' }, { name: 'a', outcome: 'ok' }]);
  expect(recovered.fg).toBe(CHAT_DEFAULTS.warn);
  // Unrecovered: the failing tool never ran again — red.
  expect((await marked([{ name: 'a', outcome: 'error' }, { name: 'b', outcome: 'ok' }])).fg).toBe('red');
  // A write with nothing failed: no ✗ at all, and its own ✎ — in the chat's ok ink,
  // never the plain dim of the counts beside it.
  const wrote = await marked([{ name: 'w', outcome: 'applied' }]);
  expect(wrote.line).not.toContain('✗');
  expect(wrote.line).toContain('✎');
  expect(wrote.wrote).toBe(CHAT_DEFAULTS.ok);
});

// A record's tone is the trail's, read FORWARD from its own call: a failure a later call
// of the same tool recovered is yellow, not red — the record and the stretch's summary
// above it say the same thing, since a red ✗ under a yellow summary would contradict itself.
test("a record line takes the trail's tone, a recovered failure included", async () => {
  const theme = { chat: CHAT_DEFAULTS, base: { danger: 'red' } };
  const msg = {
    role: 'assistant', content: 'done',
    parts: [{ kind: 'tools', runs: [{ name: 'a', outcome: 'error' }, { name: 'a', outcome: 'ok' }] }],
  };
  const group = chatRows([msg] as never, groupOpts()).find((r) => r.group)!;
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, {
    ...baseChat, theme, messages: [msg],
    folds: { open: false, except: new Set([group.group!.id]) },
  }), backend);
  const rows = backend.lastFrame.split('\n');
  const fgOf = (needle: string, glyph: string) => {
    const y = rows.findIndex((r) => r.includes(needle));
    expect(y).toBeGreaterThanOrEqual(0);
    const at = rows[y]!.indexOf(glyph);
    expect(at).toBeGreaterThanOrEqual(0);
    return backend.lastBuffer!.get(at, y).style.fg;
  };
  // The head and the recovered call's record line both take the trail's warn colour.
  expect(fgOf('+ 2 tools', '✗')).toBe(CHAT_DEFAULTS.warn);
  expect(fgOf('⌁ a · error', '✗')).toBe(CHAT_DEFAULTS.warn);
  handle.unmount();
});

test('a window paints its own ink on its own ground, not the terminal foreground', async () => {
  // On a light terminal theme the default foreground is black: text with no colour of
  // its own drew black on the black window. The window's `text` reaches it now.
  const theme = { base: { bg: 'black', text: 'white' }, chat: { ...CHAT_DEFAULTS, bg: 'black', text: 'white' } };
  const inkOf = (backend: TestBackend, text: string) => {
    const rows = backend.lastFrame.split('\n');
    const y = rows.findIndex((r) => r.includes(text));
    expect(y).toBeGreaterThanOrEqual(0);
    return backend.lastBuffer!.get(rows[y]!.indexOf(text), y).style.fg;
  };
  const chat = new TestBackend(100, 24);
  const chatHandle = await render(h(renderChatModal, { ...baseChat, width: 100, theme }), chat);
  expect(inkOf(chat, 'Ask anything.')).toBe('white');
  chatHandle.unmount();
  const help = new TestBackend(100, 30);
  const helpHandle = await render(h(renderHelp, { width: 100, height: 30, theme, helpOpen: true, keys: { quit: ['q'] } }), help);
  // The help's hint line carries no colour of its own.
  expect(inkOf(help, 'Esc close')).toBe('white');
  helpHandle.unmount();
});

test('chat draws a slash-command completion inside the field, not on a row of its own', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      messages: [],
      input: '/c',
      cursor: 2,
      completion: { ghost: 'ompact', others: ['clear'] },
    }),
    backend,
  );
  // What was typed and what is offered read as one word, on the field's own row;
  // the other candidate is named beside it with the key that reaches it.
  const rows = backend.lastFrame.split('\n').filter((r) => r.includes('/compact'));
  expect(rows).toHaveLength(1);
  expect(rows[0]).toContain('❯ /compact');
  expect(rows[0]).toContain('⇥ clear');
  handle.unmount();
});

test('chat offers no completion while the caret is inside the word', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, { ...baseChat, messages: [], input: '/c', cursor: 1, completion: { ghost: 'ompact', others: ['clear'] } }),
    backend,
  );
  expect(backend.lastFrame).not.toContain('/compact');
  // No row of candidates either — the hint line's own `⇧⇥ auto` is not one.
  expect(backend.lastFrame).not.toContain('⇥ clear');
  handle.unmount();
});

test('chat says a labelled candidate beside the field', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, { ...baseChat, messages: [], input: '/resume ', cursor: 8, completion: { ghost: '1', label: 'hello there', others: ['2 fix the tests'] } }),
    backend,
  );
  const row = backend.lastFrame.split('\n').find((r) => r.includes('/resume 1'))!;
  expect(row).toContain('/resume 1 hello there');
  expect(row).toContain('⇥ 2 fix the tests');
  handle.unmount();
});

test('in shell mode the hint row starts with the shell directory, cut from the left when long', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, messages: [], bangLevel: 1, shellCwd: '~/snake-project' }), backend);
  expect(backend.lastFrame).toContain('~/snake-project · ⇥ path · ↑↓ history');
  handle.unmount();
  const narrow = new TestBackend(40, 24);
  const long = await render(h(renderChatModal, { ...baseChat, width: 40, messages: [], bangLevel: 2, shellCwd: '~/a-very-long/directory/name/that/does/not/fit' }), narrow);
  const row = narrow.lastFrame.split('\n').find((r) => r.includes('⇥ path'))!;
  // The tail of the directory stays, the head goes.
  expect(row).toMatch(/…[^ ]*not\/fit · ⇥ path/);
  long.unmount();
  // Outside shell mode the row is the usual one.
  const plain = new TestBackend(80, 24);
  const none = await render(h(renderChatModal, { ...baseChat, messages: [], shellCwd: '~/snake-project' }), plain);
  expect(plain.lastFrame).not.toContain('~/snake-project');
  none.unmount();
});

test('chat draws the plan as checkboxes in its own order, no numbers, a window of 5 around the work', async () => {
  const backend = new TestBackend(100, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      width: 100,
      messages: [],
      todo: [
        { id: 't1', text: 'one', status: 'done' }, // above the window
        { id: 't2', text: 'two', status: 'done' },
        { id: 't3', text: 'three', status: 'in_progress' },
        { id: 't4', text: 'four', status: 'pending' },
        { id: 't5', text: 'five', status: 'pending' },
        { id: 't6', text: 'six', status: 'pending' },
        { id: 't7', text: 'seven', status: 'pending' }, // below the window
        { id: 't8', text: 'eight', status: 'pending' },
      ],
    }),
    backend,
  );
  const rows = backend.lastFrame.split('\n');
  const plan = rows.filter((r) => /[☐⊟☑] /.test(r)).map((r) => r.replace(/^[│\s]*/, '').replace(/[│\s]+$/, ''));
  // flowtty's checkbox glyphs, in the plan's order: done ☑, in progress ⊟, pending ☐;
  // the window keeps one item before the one in progress.
  expect(plan).toEqual(['☑ two', '⊟ three', '☐ four', '☐ five', '☐ six']);
  // Neither an id nor a position is drawn.
  expect(backend.lastFrame).not.toMatch(/\bt\d\b/);
  expect(backend.lastFrame).not.toMatch(/[☐⊟☑] \d/);
  // One summary line for what the window leaves out, and how far the plan is.
  expect(backend.lastFrame).toContain('+3 more · 2/8 done');
  // The done marker carries flowtty's checked color.
  const y = rows.findIndex((r) => r.includes('☑ two'));
  expect(backend.lastBuffer!.get(rows[y]!.indexOf('☑'), y).style.fg).toBe('green');
  handle.unmount();
});

test('chat draws a short plan whole, done items in place, with no summary line', async () => {
  const backend = new TestBackend(100, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      width: 100,
      messages: [],
      todo: [
        { id: 't1', text: 'a', status: 'done' },
        { id: 't2', text: 'b', status: 'pending' },
      ],
    }),
    backend,
  );
  expect(backend.lastFrame).toContain('☑ a');
  expect(backend.lastFrame).toContain('☐ b');
  expect(backend.lastFrame).not.toContain('more');
  expect(backend.lastFrame).not.toContain('done');
  handle.unmount();
});

test('chat omits the todo block when the plan is empty', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      messages: [],
      todo: [],
    }),
    backend,
  );
  expect(backend.lastFrame).not.toContain('☐');
  handle.unmount();
});

test('a promise row sits under the plan, and the one-row fallback names the first', async () => {
  const theme = { chat: { ...CHAT_DEFAULTS } };
  const todo = [{ id: 't1', text: 'read the diff', status: 'pending' as const }];
  const promises = [{ source: 'the unread counter' }, { source: 'the quiet line' }];
  const backend = new TestBackend(100, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, width: 100, theme, messages: [], todo, promises }), backend);
  const rows = backend.lastFrame.split('\n');
  const rowOf = (text: string) => {
    const y = rows.findIndex((r) => r.includes(text));
    expect(y).toBeGreaterThanOrEqual(0);
    return y;
  };
  // A promise sits under the plan's own rows, in the warning tone.
  expect(rowOf('◇ the unread counter')).toBeGreaterThan(rowOf('☐ read the diff'));
  const at = rowOf('◇ the unread counter');
  expect(backend.lastBuffer!.get(rows[at]!.indexOf('◇'), at).style.fg).toBe(CHAT_DEFAULTS.warn);
  handle.unmount();

  // With too few rows for the whole block, the one row names the first promise and
  // counts the rest.
  const small = new TestBackend(100, 10);
  const short = await render(h(renderChatModal, { ...baseChat, width: 100, height: 10, theme, messages: [], todo, promises }), small);
  expect(small.lastFrame).toContain('plan · ☐ read the diff · ◇ the unread counter +1');
  short.unmount();

  // No items is not "all done": the one row says so, and the promise still names what
  // is waiting.
  const empty = new TestBackend(100, 10);
  const nothing = await render(h(renderChatModal, { ...baseChat, width: 100, height: 10, theme, messages: [], todo: [], promises }), empty);
  expect(empty.lastFrame).toContain('plan · ☐ no items · ◇ the unread counter +1');
  nothing.unmount();

  // The all-done line carries the promise too: every item finished, the design line
  // still waiting.
  const done = [{ id: 't1', text: 'read the diff', status: 'done' as const }];
  const allDone = new TestBackend(100, 10);
  const finished = await render(h(renderChatModal, { ...baseChat, width: 100, height: 10, theme, messages: [], todo: done, promises }), allDone);
  expect(allDone.lastFrame).toContain('plan · ☑ all done · ◇ the unread counter +1');
  finished.unmount();

  // Three promise rows at most; the rest fold into a count.
  const many = ['a', 'b', 'c', 'd', 'e'].map((source) => ({ source }));
  const tall = new TestBackend(100, 24);
  const folded = await render(h(renderChatModal, { ...baseChat, width: 100, theme, messages: [], todo, promises: many }), tall);
  expect(tall.lastFrame).toContain('◇ a');
  expect(tall.lastFrame).toContain('◇ c');
  expect(tall.lastFrame).not.toContain('◇ d');
  expect(tall.lastFrame).toContain('+2 promises');
  folded.unmount();
});

test('the hint row is the last row inside the box, under the field; the plan and the queue line are above the field', async () => {
  const backend = new TestBackend(100, 24);
  const handle = await render(h(renderChatModal, {
    ...baseChat, width: 100, messages: [],
    todo: [{ id: 't1', text: 'one', status: 'pending' }],
    queued: [{ text: 'a queued line' }],
  }), backend);
  const rows = backend.lastFrame.split('\n');
  const hint = rows.findIndex((r) => r.includes('history · wheel'));
  const field = rows.findIndex((r) => r.includes('send ·'));
  const queue = rows.findIndex((r) => r.includes('a queued line'));
  const plan = rows.findIndex((r) => r.includes('▾ plan'));
  const border = rows.findLastIndex((r) => r.includes('╰'));
  expect(plan).toBeGreaterThan(0);
  expect(queue).toBeGreaterThan(plan);
  expect(field).toBeGreaterThan(queue);
  expect(hint).toBeGreaterThan(field);
  expect(hint).toBe(border - 1); // the hint row goes to the frame's edge
  // The one empty row stands ABOVE the hint, between it and the field — the swap of
  // 2026-11-22: the hint hugs the border, the breathing room is under the field.
  expect(rows.slice(field + 1, hint).map((r) => r.replace(/│/g, '').trim())).toEqual(['']);
  handle.unmount();
});

test("the pager keys hug the border with the frame's one empty row above them", async () => {
  const backend = new TestBackend(100, 24);
  const handle = await render(h(renderChatModal, {
    ...baseChat, width: 100, messages: [], pager: { title: 'docs', rows: [] },
  }), backend);
  const rows = backend.lastFrame.split('\n');
  const keys = rows.findLastIndex((r) => r.includes('Esc close'));
  const border = rows.findLastIndex((r) => r.includes('╰'));
  expect(keys).toBe(border - 1);
  expect(rows[keys - 1].replace(/│/g, '').trim()).toBe('');
  handle.unmount();
});

test('with a y/n box up the empty row stands between the box and the key hint', async () => {
  const backend = new TestBackend(100, 24);
  const handle = await render(h(renderChatModal, {
    ...baseChat, width: 100, messages: [],
    pendingConfirm: { name: 'write_file', args: '{"path":"a.ts"}' },
  }), backend);
  const rows = backend.lastFrame.split('\n');
  const hint = rows.findLastIndex((r) => r.includes('history · wheel'));
  const boxHint = rows.findIndex((r) => r.includes('Press y to confirm'));
  const border = rows.findLastIndex((r) => r.includes('╰'));
  expect(hint).toBe(border - 1);
  expect(boxHint).toBeLessThan(hint - 1); // the box's own hint stays in the box
  expect(rows[hint - 1].replace(/│/g, '').trim()).toBe('');
  handle.unmount();
});

test('with a multi-row draft the one empty row still stands between the field and the hint', async () => {
  const backend = new TestBackend(100, 24);
  const handle = await render(h(renderChatModal, {
    ...baseChat, width: 100, messages: [], input: 'top row\nlong draft line', cursor: 21,
  }), backend);
  const rows = backend.lastFrame.split('\n');
  const hint = rows.findLastIndex((r) => r.includes('history · wheel'));
  const border = rows.findLastIndex((r) => r.includes('╰'));
  expect(hint).toBe(border - 1);
  expect(rows[hint - 1].replace(/│/g, '').trim()).toBe('');
  expect(rows[hint - 2]).toContain('long draft line'); // still exactly one empty row
  handle.unmount();
});

test("a watched child's status hugs the border, its notice above it, one empty row above that", async () => {
  const backend = new TestBackend(100, 24);
  const handle = await render(h(renderChatModal, {
    ...baseChat, width: 100, messages: [], input: '',
    watch: { path: ['outer'], rows: [], state: '⚙ read_file(a.ts)', ended: false, ask: null, notice: '⏸ 1 waiting' },
  } as never), backend);
  const rows = backend.lastFrame.split('\n');
  const status = rows.findLastIndex((r) => r.includes('x stop · Esc back'));
  const notice = rows.findLastIndex((r) => r.includes('⏸ 1 waiting'));
  const border = rows.findLastIndex((r) => r.includes('╰'));
  expect(status).toBe(border - 1);
  expect(notice).toBe(status - 1); // the notice and the status stay together
  expect(rows[notice - 1].replace(/│/g, '').trim()).toBe(''); // the one empty row above them
  handle.unmount();
});

test("a question's rows are counted exactly: at pendingChatRows height the block stands whole", async () => {
  const confirm = { name: 'write_file', args: '{"path":"a.ts"}' };
  const height = pendingChatRows({ width: 80, confirm });
  const backend = new TestBackend(80, height);
  const handle = await render(h(renderChatModal, {
    ...baseChat, width: 80, height, messages: [], docked: true,
    pendingConfirm: confirm,
  }), backend);
  expect(backend.lastFrame).toContain('Press y to confirm'); // the box is not clipped
  handle.unmount();
});

// The attachment panel under the field: the files the `[Image #N]` tokens in the draft
// name, one line while it is closed, one row per file while it is open. The names come
// as the row builder draws them (`views/attach-panel.ts`) — the frame draws the spans.
const attachBriefs = [
  { n: 1, name: 'shot.png', width: 1000, height: 750 },
  { n: 2, name: 'error.png' },
];
const attachChat = { input: '[Image #1] [Image #2] look', imageBriefs: attachBriefs, attachKey: '^t' };

test('the line under the field names the files being sent', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, messages: [], ...attachChat }), backend);
  expect(backend.lastFrame).toContain('▣ 2 — #1 shot.png, #2 error.png   ^t more');
  handle.unmount();
});

test('an open panel spells the tokens and drops the summary', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, messages: [], ...attachChat, attachOpen: true }), backend);
  expect(backend.lastFrame).toContain('▣ [Image #1] shot.png · 1000×750   ^t less');
  expect(backend.lastFrame).toContain('▣ [Image #2] error.png');
  expect(backend.lastFrame).not.toContain('▣ 2 —');
  handle.unmount();
});

test('no attachment — no panel', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, messages: [], ...attachChat, input: 'hello' }), backend);
  expect(backend.lastFrame).not.toContain('▣');
  handle.unmount();
});

test("a confirm stands in the field's place and no panel is drawn", async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, {
    ...baseChat, messages: [], ...attachChat,
    pendingConfirm: { name: 'write_file', args: '{"path":"a.ts"}' },
  }), backend);
  expect(backend.lastFrame).not.toContain('▣');
  handle.unmount();
});

test("a question stands in the field's place and no panel is drawn", async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, {
    ...baseChat, messages: [], ...attachChat,
    pendingQuestion: askStart([{ question: 'q?', header: 'h', options: [{ label: 'a', description: 'd' }] }] as never),
  }), backend);
  expect(backend.lastFrame).not.toContain('▣');
  handle.unmount();
});

test('a brief-less token is not named', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, messages: [], ...attachChat, input: '[Image #9]' }), backend);
  expect(backend.lastFrame).not.toContain('▣');
  handle.unmount();
});

// The panel's rows are reserved where the field's rows are, so on a short box the plan
// is what gives way — a panel row and the hint are never clipped out of the frame.
test('the plan gives way before the panel is clipped', async () => {
  const draw = async (height: number) => {
    const backend = new TestBackend(80, height);
    const handle = await render(h(renderChatModal, {
      ...baseChat, width: 80, height, messages: [], ...attachChat, attachOpen: true,
      todo: [{ id: 't1', text: 'write it', status: 'pending' }],
    }), backend);
    const frame = backend.lastFrame;
    handle.unmount();
    return frame;
  };
  let full = 0;
  for (let height = 5; height < 30 && !full; height++) {
    if ((await draw(height)).includes('▾ plan')) full = height;
  }
  expect(full).toBeGreaterThan(0); // the whole plan fits somewhere
  // One row less: the plan is one line, and the panel's rows and the hint's keys are
  // both still in the frame.
  const oneLess = await draw(full - 1);
  expect(oneLess).toContain('▸ plan');
  expect(oneLess).toContain('▣ [Image #1]');
  expect(oneLess).toContain('▣ [Image #2]');
  expect(oneLess).toContain('history');
  // At the height found the plan is whole and the panel still stands under the field.
  const atFull = await draw(full);
  expect(atFull).toContain('▾ plan');
  expect(atFull).toContain('▣ [Image #2]');
  expect(atFull).toContain('history');
});

// The measures must count every row the render draws: under a watch the bottom row is
// the notice (when a request waits elsewhere) AND the state row — two rows, not one.
test('a watched child with a notice beside its block counts the notice row in the measures', () => {
  const question = askStart([{ question: 'q?', header: 'h', options: [{ label: 'a', description: 'd' }] }] as never);
  const watch = (notice?: string) => ({ path: ['outer'], rows: [], state: '⚙ read_file(a.ts)', ended: false, ask: null, question, ...(notice ? { notice } : {}) });
  expect(room({ watch: watch('⏸ 1 waits') }).besides - room({ watch: watch() }).besides).toBe(1);
});

test("a watched child's block, its notice and its status stand whole at pendingChatRows height", async () => {
  const question = askStart([{ question: 'q?', header: 'h', options: [{ label: 'a', description: 'd' }] }] as never);
  const o: RowOpts = { wrap: 60, folds: { open: false, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: 0, palette: {} };
  const height = pendingChatRows({ width: 80, question, watchNotice: true });
  const backend = new TestBackend(80, height);
  const handle = await render(h(renderChatModal, {
    ...baseChat, width: 80, height, messages: [], docked: true,
    watch: { path: ['outer'], rows: chatRows([{ role: 'assistant', content: 'a child word' }], o), state: '⚙ read_file(a.ts)', ended: false, ask: null, question, notice: '⏸ 1 waiting' },
  } as never), backend);
  const frame = backend.lastFrame;
  expect(frame).toContain('a child word');           // the one conversation row
  expect(frame).toContain('⏸ 1 waiting');            // the notice row
  expect(frame).toContain('x stop · Esc dismiss');   // the status row, not clipped
  handle.unmount();
});

test('during a turn the queue line is above the field and the live status row is the strip\'s last', async () => {
  const backend = new TestBackend(100, 24);
  const handle = await render(h(renderChatModal, {
    ...baseChat, width: 100, messages: [], streaming: true, toolLabel: 'compact', elapsed: 3200,
    todo: [{ id: 't1', text: 'one', status: 'pending' }],
    queued: [{ text: 'a queued line' }],
  }), backend);
  const rows = backend.lastFrame.split('\n');
  // Mid-turn the field's own row offers the queue instead of the send placeholder.
  const field = rows.findIndex((r) => r.includes('an answer is coming'));
  const hint = rows.findIndex((r) => r.includes('3s · compact'));
  const queue = rows.findIndex((r) => r.includes('a queued line'));
  const plan = rows.findIndex((r) => r.includes('▾ plan'));
  const border = rows.findLastIndex((r) => r.includes('╰'));
  expect(plan).toBeGreaterThan(0);
  expect(queue).toBeGreaterThan(plan);
  expect(field).toBeGreaterThan(queue);
  expect(hint).toBeGreaterThan(field);
  expect(hint).toBe(border - 1); // the live status row goes to the frame's edge
  expect(rows.slice(field + 1, hint).map((r) => r.replace(/│/g, '').trim())).toEqual(['']);
  handle.unmount();
});

test('chat shows the async-command spinner status line while streaming', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      streaming: true,
      toolLabel: 'compact',
      elapsed: 3200,
      messages: [],
    }),
    backend,
  );
  // The status line is `<spinner> <elapsed> · <toolLabel>` — the tool label ("compact")
  // and the formatted duration (3s) both appear.
  expect(backend.lastFrame).toContain('compact');
  expect(backend.lastFrame).toContain('3s');
  handle.unmount();
});

test('chat footer shows the live background-task count when bg tasks are running', async () => {
  const backend = new TestBackend(120, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      width: 120,
      messages: [],
      bgCount: 2,
    }),
    backend,
  );
  expect(backend.lastFrame).toContain('2 in background');
  handle.unmount();
});

test('the bg badge names the ↓ door and counts its rows when this chat has work', async () => {
  const backend = new TestBackend(140, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      width: 140,
      messages: [],
      // The registry-wide count is 0 (a chat of resting children), and the door still has
      // two rows: the number is the door's, and the key that opens it is named.
      bgCount: 0,
      bgDoor: 2,
    }),
    backend,
  );
  expect(backend.lastFrame).toContain(`${keyGlyph('down')} 2 in background`);
  expect(backend.lastFrame).not.toContain('waiting');
  handle.unmount();
});

test('a waiting subagent says so in warn beside the count', async () => {
  const backend = new TestBackend(140, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      width: 140,
      messages: [],
      // The palette the real app resolves (the chat's `warn`); given whole here.
      theme: { chat: { warn: 'yellow' } },
      bgCount: 2,
      bgDoor: 2,
      bgWaiting: 1,
    }),
    backend,
  );
  const frame = backend.lastFrame;
  expect(frame).toContain('2 in background · 1 waiting');
  const rows = frame.split('\n');
  const at = rows.findIndex((r) => r.includes('1 waiting'));
  const style = backend.lastBuffer!.get(rows[at]!.indexOf('1 waiting'), at).style as { fg?: string; dim?: boolean };
  // Something waiting on the person is not greyed with the hint.
  expect(style.fg).toBe('yellow');
  expect(style.dim).toBeFalsy();
  handle.unmount();
});

test('with no work of this chat the badge stays the plain registry count', async () => {
  const backend = new TestBackend(140, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      width: 140,
      messages: [],
      bgCount: 1,
      bgDoor: 0,
    }),
    backend,
  );
  expect(backend.lastFrame).toContain('1 in background');
  // No door to name: the badge is the count alone. (The row's own `↑↓ history` carries the
  // glyph, so the door is read by its badge and not by the bare arrow.)
  expect(backend.lastFrame).not.toContain(`${keyGlyph('down')} 1 in background`);
  handle.unmount();
});

test('chat footer omits the bg-count indicator when none are running', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderChatModal, {
      ...baseChat,
      messages: [],
      bgCount: 0,
    }),
    backend,
  );
  expect(backend.lastFrame).not.toContain('в фоне');
  handle.unmount();
});

test('the log is as tall as what it holds, says when, and makes a failure stand out', async () => {
  // Wide enough for the whole hint row — the frame is 7/10 of the terminal.
  const backend = new TestBackend(100, 30);
  const handle = await render(
    h(renderLogModal, {
      width: 100,
      height: 30,
      theme: { base: { danger: 'red' }, log: { bg: undefined } },
      logs: ['10:00:01 [chat] hi → 2 chars', '10:00:02 ⚠ glab failed: not installed', '10:00:03 [round 0] finish=stop'],
      revision: 3,
    }),
    backend,
  );
  // The frame-level half of the title's contract: the FIRST painted frame (the
  // backend keeps every one) is drawn before the box's measure, and a counter
  // claimed there would read "everything fits" about a window that has measured
  // nothing — a wait that only looks for the counter would pass at once on it.
  // The open's first frame claims no count at all: `Log` alone.
  const title0 = (backend.frames[0] ?? '').split('\n').find((r) => r.includes('╭─ Log')) ?? '';
  expect(title0).toContain('╭─ Log');
  expect(title0).not.toContain('·');
  const frame = backend.lastFrame;
  const rows = frame.split('\n').filter((r) => r.trim());
  // The counter appears with the box's measure (logTitle): `3` is the everything-fits
  // claim, and the measure is what earns it — let that render run first.
  for (let i = 0; i < 20 && !backend.lastFrame.includes('Log · 3'); i++) await new Promise((r) => setTimeout(r, 0));
  expect(backend.lastFrame).toContain('Log · 3');
  // The chat's frame, not a double one of its own.
  expect(frame).toContain('╭─ Log');
  expect(frame).not.toContain('╔');
  // Three entries do not sit in a frame made for seventeen.
  expect(rows.length).toBeLessThan(12);
  // How to get out is on the modal itself.
  expect(frame).toContain('Esc close');
  const cell = (text: string, offset = 0) => {
    const all = frame.split('\n');
    const y = all.findIndex((r) => r.includes(text));
    return backend.lastBuffer!.get(all[y]!.indexOf(text) + offset, y).style as { fg?: string; dim?: boolean };
  };
  expect(cell('⚠ glab failed').fg).toBe('red');
  expect(cell('10:00:02').dim).toBe(true); // the stamp is quiet
  expect(cell('[round 0]').dim).toBe(true); // bookkeeping is quiet
  expect(cell('[chat] hi').dim).toBeFalsy();
  handle.unmount();
});

test('an empty log says what will land in it', async () => {
  const backend = new TestBackend(90, 24);
  const handle = await render(h(renderLogModal, { width: 90, height: 24, theme: {}, logs: [], revision: 0 }), backend);
  expect(backend.lastFrame).toContain('Nothing has happened yet');
  handle.unmount();
});

// The title before the box has measured: the rows=0 fallback claims NO count at all.
// `Log · N` is the everything-fits form and may only follow a measure that found it
// fits — a pre-measure frame claiming it would say "everything fits" about a window
// that has measured nothing (the transitional frame the contract refuses).
test('the log title before the measure claims nothing', () => {
  expect(logTitle(40, 0, 0)).toBe('Log');
  expect(logTitle(0, 0, 0)).toBe('Log');
  // Measured, the two honest claims: the bare total when everything fits …
  expect(logTitle(3, 0, 12)).toBe('Log · 3');
  // … and the rows covered, over the whole log, when it does not.
  expect(logTitle(40, 5, 12)).toBe('Log · 6–17 of 40');
});

test('a long log says where you are and how to move', async () => {
  // Wide enough for the whole hint row — the frame is 7/10 of the terminal.
  const backend = new TestBackend(100, 24);
  const logs = Array.from({ length: 40 }, (_, i) => `10:00:${String(i).padStart(2, '0')} line ${i + 1}`);
  const handle = await render(h(renderLogModal, { width: 100, height: 24, theme: {}, logs, revision: logs.length }), backend);
  // The same first-frame claim as above: the rows-of-window form (`1–R of 40`) is
  // earned by a measure too, and the frame before it shows `Log` alone.
  const title0 = (backend.frames[0] ?? '').split('\n').find((r) => r.includes('╭─ Log')) ?? '';
  expect(title0).toContain('╭─ Log');
  expect(title0).not.toContain('·');
  // The window lands at the end through the box's first measure, and the counter
  // follows in the render that measure sets off — let that render run first.
  for (let i = 0; i < 20 && !/Log · \d+–\d+ of 40/.test(backend.lastFrame); i++) await new Promise((r) => setTimeout(r, 0));
  const nums = [...backend.lastFrame.matchAll(/\bline (\d+)\b/g)].map((m) => Number(m[1]));
  const first = Math.min(...nums);
  const last = Math.max(...nums);
  // The title counts exactly the rows the window shows, over the whole log.
  expect(backend.lastFrame).toContain(`Log · ${first}–${last} of 40`);
  expect(nums.length).toBe(last - first + 1); // one line per row, none hidden
  // The row keeps the tokens that fit whole at this width — the way out next to the
  // arrows — and ends with `? keys`; the rest of the table lives in the dialog.
  expect(backend.lastFrame).toContain(`${keyGlyph('up')}${keyGlyph('down')} a line · ${keyGlyph('escape')} close · ${keyGlyph('pageup')}/${keyGlyph('pagedown')} a page · ${HELP_KEY} keys`);
  handle.unmount();
});

const COMMANDS = [
  { name: 'quit', aliases: ['q'], usage: 'quit', description: 'Quit' },
  { name: 'core:quit' }, // a plugin's handler for the same word: no description of its own
  { name: 'assistant:ask', aliases: ['chat'], usage: 'ask [text]', description: 'Open the chat; with text, send it' },
  { name: 'config', usage: 'config [get <key>|set <key> <value>|unset <key>|help]', description: 'Show the whole config; get/set/unset a key (writes config.local.json); help — what the keys are' },
];

test('help entries: one per word a person types, never "undefined"', () => {
  const entries = helpEntries(COMMANDS);
  expect(entries.map((e) => e.usage)).toEqual(['ask [text]  (chat)', COMMANDS[3]!.usage ?? '', 'quit  (q)']);
  for (const e of entries) expect(e.description).not.toMatch(/undefined/);
});

test('help fits the screen, names the keys, and wraps what it says', async () => {
  const backend = new TestBackend(90, 20);
  const handle = await render(
    h(renderHelp, {
      width: 90,
      height: 20,
      theme: { base: { bg: undefined } },
      helpOpen: true,
      commands: COMMANDS,
      keys: { commandLine: [':'], quit: ['q'], chat: ['F'], sessions: ['ctrl+s'], log: ['L'], open: ['return'], disabled: [] },
    }),
    backend,
  );
  const frame = backend.lastFrame;
  const rows = frame.split('\n');
  // Inside the screen, top and bottom: the frame's first and last rows are both drawn.
  expect(rows.some((r) => r.includes('╭─ Help'))).toBe(true);
  expect(rows.some((r) => r.includes('╰'))).toBe(true);
  expect(frame).toContain('Esc close');
  // The keys, listed by what they do, drawn as caps.
  expect(frame).toMatch(/F\s+talk to the assistant/);
  expect(frame).toMatch(/L\s+the log/);
  expect(frame).toMatch(/\^s\s+saved sessions/);
  // A key the host does not act on is not listed as if it worked anywhere: `open` is
  // plugin vocabulary — a screen names it through its own answer — and an unbound
  // action is not offered at all.
  expect(frame).not.toMatch(/⏎\s+open/);
  expect(frame).not.toContain('disabled');
  expect(frame).not.toContain('undefined');
  // The lists describe the screen beneath the help — said so in the footnote's words.
  expect(frame).toContain('more keys appear on their own screens · these are from the screen beneath');
  handle.unmount();
});

// The normalized rows of a drawn frame: the frame's borders become spaces and the
// runs of padding collapse, so a row reads as the hint string behind it (`B board`).
const innerRows = (frame: string): string[] =>
  frame.split('\n').map((r) => r.replace(/[│║┃]/g, ' ').replace(/\s+/g, ' ').trim());
// What one section of the list holds: from just under its heading to the first row
// naming `stop` below it.
const sectionRows = (frame: string, heading: string, stop: string[]): string[] => {
  const rows = innerRows(frame);
  const at = rows.findIndex((r) => r.includes(heading));
  const out: string[] = [];
  if (at < 0) return out;
  for (let i = at + 1; i < rows.length && !stop.some((s) => rows[i]!.includes(s)); i++) if (rows[i]) out.push(rows[i]!);
  return out;
};

test('a garbage hint entry adds no row and never throws', async () => {
  const backend = new TestBackend(110, 30);
  const handle = await render(
    h(renderHelp, {
      width: 110,
      height: 30,
      theme: { base: { bg: undefined } },
      helpOpen: true,
      keys: { board: ['B'] },
      // A number, an object, a string that names no key, an empty string: each
      // contributes no row, and none of them takes the help down with it.
      keyHints: [42, { cap: 'B' }, 'notacapstring', '', 'B board'] as unknown as string[],
    }),
    backend,
  );
  expect(sectionRows(backend.lastFrame, "on a plugin's own screen", ['more keys appear', 'Commands —'])).toEqual(['B board']);
  handle.unmount();
});

test('a hint row names a key that is bound — a word that is no cap is no row', async () => {
  const backend = new TestBackend(110, 30);
  const handle = await render(
    h(renderHelp, {
      width: 110,
      height: 30,
      theme: { base: { bg: undefined } },
      helpOpen: true,
      // `B` is bound (its cap is `B`); `z` is not — a hint naming it names no key here.
      keys: { board: ['B'] },
      keyHints: ['B board', 'z zebra'],
    }),
    backend,
  );
  expect(sectionRows(backend.lastFrame, "on a plugin's own screen", ['more keys appear', 'Commands —'])).toEqual(['B board']);
  handle.unmount();
});

test("a hint names a fixed key's drawn cap — a screen's editing keys act with no binding", async () => {
  const backend = new TestBackend(110, 30);
  const handle = await render(
    h(renderHelp, {
      width: 110,
      height: 30,
      theme: { base: { bg: undefined } },
      helpOpen: true,
      // No binding stands behind any of these caps: ←/→/⌫ are a field's own editing
      // keys, `return` the bar's choose — each drawn by `keyGlyph`, and a cap that
      // draws one (or a run of them, `←→`) is admitted where it acts.
      keys: { board: ['B'] },
      keyHints: ['←→ field', '⌫ clear', '⏎ choose'],
    }),
    backend,
  );
  expect(sectionRows(backend.lastFrame, "on a plugin's own screen", ['more keys appear', 'Commands —']))
    .toEqual(['←→ field', '⌫ clear', '⏎ choose']);
  handle.unmount();
});

test('a cap that merely resembles a glyph is no key — the lookalikes stay out', async () => {
  const backend = new TestBackend(110, 30);
  const handle = await render(
    h(renderHelp, {
      width: 110,
      height: 30,
      theme: { base: { bg: undefined } },
      helpOpen: true,
      keys: { board: ['B'] },
      // A lookalike arrow, a drawn glyph followed by junk, a word that starts like one,
      // and a status: each names no fixed key — admission is whole-draw equality.
      keyHints: ['←→ field', '⬅ trap', '⌫x trap', 'Ends everywhere', '◆ 2 new', 'notacapstring'],
    }),
    backend,
  );
  expect(sectionRows(backend.lastFrame, "on a plugin's own screen", ['more keys appear', 'Commands —'])).toEqual(['←→ field']);
  handle.unmount();
});

test("the help lists the plugins' keys of the screen beneath — one row per answered hint", async () => {
  const backend = new TestBackend(110, 40);
  const handle = await render(
    h(renderHelp, {
      width: 110,
      height: 40,
      theme: { base: { bg: undefined } },
      helpOpen: true,
      commands: COMMANDS,
      keys: { commandLine: [':'], chat: ['F'], back: ['escape'], board: ['B'], tags: ['t'], prev: ['up'], next: ['down'], open: ['enter'], openBrowser: ['b'] },
      keyHints: ['B board', 't tags', '⏎ open'],
    }),
    backend,
  );
  // Exactly what the plugin answered — the rows are the footer's own hint strings.
  expect(sectionRows(backend.lastFrame, "on a plugin's own screen", ['more keys appear', 'Commands —']))
    .toEqual(['B board', 't tags', '⏎ open']);
  // The blank row goes back between the door rows and the plugin key heading; the
  // footnote keeps its gap.
  const norm = innerRows(backend.lastFrame);
  expect(norm[norm.findIndex((r) => r.includes("on a plugin's own screen")) - 1]).toBe('');
  expect(norm[norm.findIndex((r) => r.includes('more keys appear')) - 1]).toBe('');
  // The unactioned placeholders leave the global pile: bound here, named by no answer,
  // they are listed by no screen. A plugin screen that names `open` — like a board's
  // `⏎ open` above — brings it in through ITS answer.
  const frame = backend.lastFrame;
  for (const label of ['previous', 'next', 'open in the browser']) expect(frame).not.toContain(label);
  handle.unmount();
});

test('a cap speaks once: the host doors name theirs, and one answer per cap', async () => {
  const backend = new TestBackend(110, 40);
  const handle = await render(
    h(renderHelp, {
      width: 110,
      height: 40,
      theme: { base: { bg: undefined } },
      helpOpen: true,
      keys: { chat: ['F'], log: ['L'], board: ['B'] },
      keyHints: ['F chat', 'L log', 'B board', 'B back'],
    }),
    backend,
  );
  const frame = backend.lastFrame;
  // The doors speak for their caps — the same key is not taught twice, in two voices.
  expect(frame).toMatch(/F\s+talk to the assistant/);
  expect(frame).not.toContain('F chat');
  expect(frame).not.toContain('L log');
  // Among the answers the first cap wins its row.
  expect(sectionRows(frame, "on a plugin's own screen", ['more keys appear', 'Commands —'])).toEqual(['B board']);
  handle.unmount();
});

test('a plugin that answers nothing leaves no rows and no empty header', async () => {
  const backend = new TestBackend(110, 24);
  const handle = await render(
    h(renderHelp, {
      width: 110,
      height: 24,
      theme: { base: { bg: undefined } },
      helpOpen: true,
      keys: { chat: ['F'], log: ['L'] },
      keyHints: [],
    }),
    backend,
  );
  expect(backend.lastFrame).not.toContain("Keys — on a plugin's own screen");
  handle.unmount();
});

test("the diff viewer's keys are not listed from bindings — its own screen names them", async () => {
  const backend = new TestBackend(110, 40);
  const handle = await render(
    h(renderHelp, {
      width: 110,
      height: 40,
      theme: { base: { bg: undefined } },
      helpOpen: true,
      keys: {
        diffNextHunk: [']'], diffPrevHunk: ['['], diffNextFile: ['down'], diffPrevFile: ['up'],
        diffScrollDown: ['j'], diffScrollUp: ['k'], diffPageDown: ['pagedown'], diffPageUp: ['pageup'],
        diffHalfPageDown: ['ctrl+d'], diffHalfPageUp: ['ctrl+u'], diffFirst: ['home'], diffLast: ['end'],
        diffMarkReviewed: ['m'], diffSinglePatch: ['s'], diffSource: ['d'], diffFullscreen: ['f'],
        diffHelp: ['?'], diffClose: ['q'],
      },
    }),
    backend,
  );
  // Bound keys are not instructions: here (the help over any other screen) the
  // viewer's keys act nowhere, so the pile that named them is gone. The panel's own
  // hint row names them on the screen where they act.
  const frame = backend.lastFrame;
  for (const label of ['next change', 'mark reviewed', 'the diff panel', 'close the diff panel']) expect(frame).not.toContain(label);
  expect(frame).not.toContain('diff next');
  expect(frame).not.toContain('diffClose');
  handle.unmount();
});

// A wide cluster (a CJK usage word, a remapped key) takes two grid cells, and
// `backend.lastFrame` omits the second one (its `char` is `''`), so a plain string
// index is not a column — this helper walks the buffer cell by cell to find the
// column `needle` really starts at.
function columnOf(backend: TestBackend, y: number, width: number, needle: string): number {
  let text = '';
  const cols: number[] = [];
  for (let x = 0; x < width; x++) {
    const ch = backend.lastBuffer!.get(x, y).char;
    if (ch === '') continue; // the second cell of a wide cluster
    cols.push(x);
    text += ch;
  }
  const i = text.indexOf(needle);
  return i < 0 ? -1 : cols[i]!;
}

test('a key remapped to a wide glyph still lines up the label column in help', async () => {
  const backend = new TestBackend(90, 20);
  const handle = await render(
    h(renderHelp, {
      width: 90,
      height: 20,
      theme: { base: { bg: undefined } },
      helpOpen: true,
      // `chat` remapped to a wide grapheme; `log` stays a narrow one.
      keys: { chat: ['笔'], log: ['L'], board: ['B'] },
      keyHints: ['B board'],
    }),
    backend,
  );
  const rows = backend.lastFrame.split('\n');
  const wideY = rows.findIndex((r) => r.includes('talk to the assistant'));
  const asciiY = rows.findIndex((r) => r.includes('the log'));
  const hintY = rows.findIndex((r) => /B\s+board/.test(r));
  expect(wideY).toBeGreaterThanOrEqual(0);
  expect(asciiY).toBeGreaterThanOrEqual(0);
  // An answered hint takes the same two-width row: its cap in the cap column, its
  // label where every label starts.
  expect(hintY).toBeGreaterThanOrEqual(0);
  expect(columnOf(backend, wideY, 90, 'talk to the assistant')).toBe(columnOf(backend, asciiY, 90, 'the log'));
  expect(columnOf(backend, wideY, 90, 'talk to the assistant')).toBe(columnOf(backend, hintY, 90, 'board'));
  handle.unmount();
});

test('a command usage with a wide glyph still lines up the description column in help', async () => {
  const commands = [
    { name: 'notes', usage: '记事', description: 'Open notes' },
    { name: 'ask', usage: 'ask', description: 'Open the chat' },
  ];
  const backend = new TestBackend(90, 20);
  const handle = await render(
    h(renderHelp, { width: 90, height: 20, theme: { base: { bg: undefined } }, helpOpen: true, commands }),
    backend,
  );
  const rows = backend.lastFrame.split('\n');
  const wideY = rows.findIndex((r) => r.includes('Open notes'));
  const asciiY = rows.findIndex((r) => r.includes('Open the chat'));
  expect(wideY).toBeGreaterThanOrEqual(0);
  expect(asciiY).toBeGreaterThanOrEqual(0);
  expect(columnOf(backend, wideY, 90, 'Open notes')).toBe(columnOf(backend, asciiY, 90, 'Open the chat'));
  handle.unmount();
});

test('reminder banner shows the text and the dismiss hint, centered', async () => {
  const backend = new TestBackend(80, 24);
  const handle = await render(
    h(renderReminder, {
      width: 80,
      height: 24,
      theme: { base: { bg: undefined } },
      text: 'stand up and stretch',
    }),
    backend,
  );
  expect(backend.lastFrame).toContain('reminder');
  expect(backend.lastFrame).toContain('stand up and stretch');
  expect(backend.lastFrame).toContain('Esc / ⏎ — dismiss'); // keys are named by their caps, everywhere
  // The one frame every window wears — round, like the chat, the log and the help.
  expect(backend.lastFrame).toMatch(/╭─ reminder/);
  expect(backend.lastFrame).not.toMatch(/[╔╗╚╝║═]/);
  handle.unmount();
});

test('a reminder full of wide glyphs is sized by display width, not code points', async () => {
  // 20 CJK characters are 20 code points but 40 display columns. Sized by code
  // points the box floors at 40 total and the text has to wrap onto two rows;
  // sized by display width it is wide enough for the text to sit on one.
  const text = '日'.repeat(20);
  const backend = new TestBackend(100, 24);
  const handle = await render(
    h(renderReminder, { width: 100, height: 24, theme: { base: { bg: undefined } }, text }),
    backend,
  );
  const rows = backend.lastFrame.split('\n').filter((r) => r.includes('日'));
  expect(rows.length).toBe(1);
  expect((rows[0]!.match(/日/g) ?? []).length).toBe(20);
  handle.unmount();
});

// A wrapped row's `continues.textWidth` is what flowtty's own `WrapContinuation`
// documents it as — cells of the row's text — so a drag rejoins it exactly. A CJK
// run is half as many code points as it is cells; counting code points would tell a
// drag the row is narrower than it is.
test('a typed line that wraps mid-run reports textWidth in cells, not code points', () => {
  const text = '日'.repeat(10);
  const lines = typedLines(text, 6);
  const wrapped = lines.find((l) => l.continues);
  expect(wrapped).toBeDefined();
  const rowText = wrapped!.spans.map((s) => s.text).join('');
  expect(wrapped!.continues!.textWidth).toBe(stringWidth(rowText));
  expect(wrapped!.continues!.textWidth).not.toBe(Array.from(rowText).length);
});

test('the input keeps a blank line, and the caret can stand on it', () => {
  // Two newlines in a row are how a person separates two thoughts. The row was
  // there all along but rendered as an empty Text — zero height, so it vanished —
  // and the caret skipped it, landing on the first character of the next line.
  const at = (input: string, cur: number) => inputVisualRows(input, cur, 40);
  const caretRow = (rows: { caret: string }[]) => rows.findIndex((r) => r.caret !== '');

  const two = at('first\n\nsecond', 13);
  expect(two).toHaveLength(3);
  expect(two[1]).toEqual({ before: '', caret: '', after: '', start: 6 });

  // Caret ON the blank line (right after the first newline).
  const on = at('first\n\nsecond', 6);
  expect(caretRow(on)).toBe(1);
  expect(on[1]).toEqual({ before: '', caret: ' ', after: '', start: 6 });
  expect(on[2]).toEqual({ before: 'second', caret: '', after: '', start: 7 });

  // Caret at the END of a line that is followed by a newline stays on that line.
  const end = at('first\n\nsecond', 5);
  expect(caretRow(end)).toBe(0);
  expect(end[0]).toEqual({ before: 'first', caret: ' ', after: '', start: 0 });

  // Trailing blank lines: the caret is on the last one.
  const trailing = at('first\n\n', 7);
  expect(trailing).toHaveLength(3);
  expect(caretRow(trailing)).toBe(2);

  // A wrapped paragraph is unchanged: at the wrap point the caret opens the next row.
  const wrapped = inputVisualRows('aaaa bbbb', 5, 5);
  expect(caretRow(wrapped)).toBe(1);
});

test('a markdown table in an answer is laid out by flowtty, not by the host', () => {
  // layoutMarkdown lays out a GFM table itself — a ruled separator, inline markup
  // inside cells — so the host does none of its own table layout; this pins flowtty's.
  const text = (md: string) => mdLines(md, 60).map((l) => l.spans.map((s) => s.text).join(''));
  const lines = text('Result:\n\n| check | state |\n|---|---|\n| lint | ✅ **ok** |\n| tests | ❌ 2 failed |\n\nDone.');
  expect(lines).toContain('check  state');
  expect(lines.some((l) => /^─+\s+─+$/.test(l))).toBe(true);
  expect(lines).toContain('lint   ✅ ok');
  expect(lines).toContain('tests  ❌ 2 failed');
  // Text around the table is still there, in order.
  expect(lines.indexOf('Result:')).toBeLessThan(lines.indexOf('check  state'));
  expect(lines.indexOf('Done.')).toBeGreaterThan(lines.indexOf('tests  ❌ 2 failed'));
  // The bold inside a cell survives as a bold span.
  const row = mdLines('| a | b |\n|---|---|\n| lint | **ok** |', 60).find((l) => l.spans.some((s) => s.text === 'ok'));
  expect(row?.spans.find((s) => s.text === 'ok')?.bold).toBe(true);
});

test('a long line of fenced code wraps to the width — every chat row is one terminal line', () => {
  // The conversation treats a row's index as its line in the scroll box (the pinned
  // question depends on it). Before flowtty 1.0.0-alpha.11 a long code line ran out
  // of its box as ONE over-wide row; now layoutMarkdown hard-wraps it.
  const long = `const value = ${'x'.repeat(120)};`;
  const lines = mdLines(`Look:\n\n\`\`\`ts\n${long}\n\`\`\`\n`, 40);
  const widths = lines.map((l) => Array.from(l.spans.map((s) => s.text).join('')).length);
  expect(Math.max(...widths)).toBeLessThanOrEqual(40);
  // Nothing was dropped on the way (since alpha.14 every code row, a wrapped one too,
  // starts with the fence's `│ ` bar).
  expect(lines.map((l) => l.spans.map((s) => s.text).join('')).join('').replace(/[\s│]/g, '')).toContain('x'.repeat(120));
});

// A done view's rows are cached with its message; a renderer that answers late (a remote
// plugin's `view.render`) bumps the view revision, and only then is it asked again.
test('a finished message\'s view rows miss the cache once the view revision is bumped, and only then', () => {
  let text = '▸ card';
  const renderers = { card: () => [[{ text }]] };
  const msg = { role: 'view', content: '', views: [{ kind: 'card', data: {}, phase: 'done', startedAt: 0 }] };
  const o: RowOpts = { wrap: 60, folds: { open: true, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers, now: 0, palette: {} };
  const drawn = () => chatRows([msg] as never, o).map((r) => (r.spans ?? []).map((sp) => String(sp.text ?? '')).join('')).join('\n');
  expect(drawn()).toContain('▸ card');
  text = 'the card, rendered';
  expect(drawn()).toContain('▸ card'); // cached: the renderer is not asked again
  bumpViewRevision();
  expect(drawn()).toContain('the card, rendered');
  expect(drawn()).not.toContain('▸ card');
});

test('a message with no views keeps its cached rows across a view-revision bump: the cache does not grow per late answer', () => {
  const plain = { role: 'assistant', content: 'plain words' };
  const withView = { role: 'view', content: '', views: [{ kind: 'card', data: {}, phase: 'done', startedAt: 0 }] };
  const o: RowOpts = { wrap: 60, folds: { open: true, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: { card: () => [[{ text: 'card' }]] }, now: 0, palette: {} };
  const first = chatRows([plain, withView] as never, o);
  bumpViewRevision();
  const second = chatRows([plain, withView] as never, o);
  const plainRow = (rows: typeof first) => rows.find((r) => (r.spans ?? []).some((s) => String(s.text).includes('plain words')));
  const viewRow = (rows: typeof first) => rows.find((r) => (r.spans ?? []).some((s) => String(s.text).includes('card')));
  // The row shells are rebuilt for every list (a row carries the message it came
  // from), so a cache hit shows as the row cache's OWN references carrying over.
  expect(plainRow(second)!.spans).toBe(plainRow(first)!.spans); // the same layout: a cache hit
  expect(viewRow(second)!.spans).not.toBe(viewRow(first)!.spans); // laid out again: a miss
});

// A live view's seconds are in the cache key, so a message with a live view is laid out
// again every second — for an hour of `!!` output that is thousands of full layouts per
// message. Each second's layout is a cache entry, and what is asked for again is only
// ever the current state, so a past one is dropped when new ones arrive.
test("the row cache drops a live view's past seconds and keeps the current layout", () => {
  const msg = { role: 'view', content: '', views: [{ kind: 'card', data: {}, phase: 'live', startedAt: 0 }] };
  const o: RowOpts = { wrap: 60, folds: { open: true, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: { card: () => [[{ text: 'card' }]] }, now: 0, palette: {} };
  const rowAt = (now: number) => chatRows([msg] as never, { ...o, now }).find((r) => (r.spans ?? []).some((s) => String(s.text).includes('card')));
  const first = rowAt(0)!;
  for (let s = 1000; s <= 30_000; s += 1000) rowAt(s);
  const current = rowAt(30_000)!;
  expect(rowAt(30_000)!.spans).toBe(current.spans); // the current second's layout stays cached
  const again = rowAt(0)!;
  expect(again.spans).not.toBe(first.spans); // the layout of a second long past is gone: laid out again
  expect(again).toEqual(first); // …and rebuilding it changes nothing on screen
  expect(rowAt(0)!.spans).toBe(again.spans); // the rebuilt one is remembered in its place
});

// ─── the pinned question ────────────────────────────────────────────────────────

// The vocabulary `pinRow` reads, one small world per case: the rows as `chatRows`
// stamps them (role, `first`, `quiet` a hostAsk's dim line, `authored` another agent's
// words) and the viewport top the pin is read at. `pinRow` names the row to pin over
// the box's top row, or −1 for silence. The cases are three lists, every row kind in
// exactly one: candidates (the rows that may pin), keepers (the work of the topic
// under way — the caption holds over them, above the viewport top or at it) and enders
// (a later topic's first rows — above the top they end the caption, at the top they
// silence it).
const vrow = (role: string, first: boolean, marks: { quiet?: boolean; authored?: boolean } = {}) => ({ role, first, spans: [], ...marks });

// Candidates — the rows that may pin: a typed question and a `hostAsk` line alike.
test('pinRow names the newest ❯ question above the viewport top', () => {
  expect(pinRow([vrow('user', true), vrow('assistant', true), vrow('user', true), vrow('assistant', true)], 3)).toBe(2);
});

test('pinRow pins a hostAsk line the same as a typed question', () => {
  expect(pinRow([vrow('user', true, { quiet: true }), vrow('assistant', true)], 1)).toBe(0);
});

// The question whose answer the visible rows are: a newer question below the eye is
// neither pinned nor captioning — the older question above the top is the pin.
test('pinRow names the question the visible rows answer, never the newest question as such', () => {
  expect(pinRow([vrow('user', true), vrow('assistant', true), vrow('user', true), vrow('assistant', true)], 1)).toBe(0);
});

// Keepers — the work of the topic under way: the caption holds over them above the
// viewport top and at it. The core case: the question rolls up over its own answer —
// the answer's `ƒ` first
// row at the top is inside the question's topic and takes no pin off it.
test("the answer's ƒ first row at the viewport top never silences its question's pin", () => {
  expect(pinRow([vrow('user', true), vrow('assistant', true)], 1)).toBe(0);
});

test('pinRow passes over an authored ◆ delivery and keeps the question above it', () => {
  expect(pinRow([vrow('user', true), vrow('user', true, { authored: true }), vrow('assistant', true)], 2)).toBe(0);
});

test('pinRow keeps the caption over a ◆ delivery at the viewport top', () => {
  expect(pinRow([vrow('user', true), vrow('user', true, { authored: true })], 1)).toBe(0);
});

test('pinRow keeps the caption over a steered → row', () => {
  expect(pinRow([vrow('user', true), { role: 'assistant', first: true, steerAnswer: true, spans: [] }], 1)).toBe(0);
});

test('pinRow keeps the caption over a · note row at the viewport top', () => {
  expect(pinRow([vrow('user', true), vrow('note', true)], 1)).toBe(0);
});

test("pinRow keeps the caption over a btw aside's rows", () => {
  expect(pinRow([vrow('user', true), vrow('btw', true), vrow('btw-answer', true)], 2)).toBe(0);
});

test('pinRow keeps the caption over a ✎ change row', () => {
  expect(pinRow([vrow('user', true), { role: 'assistant', first: true, changeTitle: true, spans: [] }], 1)).toBe(0);
});

// A confirmed `view` command block is the work of the topic under way — the model's run
// the person confirmed — and keeps the caption like the rows beside it: its `view` rows
// above the viewport top, its first row at it, and a fold's summary standing for the
// rows it folded.
test("pinRow keeps the caption over a confirmed command's view rows", () => {
  expect(pinRow([vrow('user', true), vrow('view', true), vrow('view', false)], 2)).toBe(0);
});

test("a confirmed command's first row at the viewport top keeps its question's caption", () => {
  expect(pinRow([vrow('user', true), vrow('assistant', true), vrow('view', true)], 2)).toBe(0);
});

test('pinRow keeps the caption over a stretch summary at the viewport top', () => {
  // A fold takes in only the work of the topic under way, so its summary is a work row
  // whatever members it stands for.
  expect(pinRow([vrow('user', true), { role: 'assistant', foldLine: true, spans: [] }], 1)).toBe(0);
});

// Enders — a later topic's first rows: above the viewport top they end the caption, at
// the top they silence it (their rows speak for themselves). The act family is `shell`,
// `bg`, `ask` and the person's own question — its rows in the guard block below.
test("pinRow goes silent over a shell command's rows", () => {
  expect(pinRow([vrow('user', true), vrow('shell', true), vrow('shell', false)], 2)).toBe(-1);
});

test("pinRow goes silent over a background job's rows", () => {
  expect(pinRow([vrow('user', true), vrow('bg', true), vrow('bg', false)], 2)).toBe(-1);
});

test("pinRow goes silent over an ask's rows", () => {
  expect(pinRow([vrow('user', true), vrow('ask', true), vrow('ask', false)], 2)).toBe(-1);
});

test("a shell command's own first row at the viewport top takes no pin over it", () => {
  expect(pinRow([vrow('user', true), vrow('assistant', true), vrow('shell', true)], 2)).toBe(-1);
});

test("a background job's own first row at the viewport top takes no pin over it", () => {
  expect(pinRow([vrow('user', true), vrow('assistant', true), vrow('bg', true)], 2)).toBe(-1);
});

test("an ask's own first row at the viewport top takes no pin over it", () => {
  expect(pinRow([vrow('user', true), vrow('assistant', true), vrow('ask', true)], 2)).toBe(-1);
});

// The guard's own silence rows: the question's rows on screen are their own caption —
// its first row captions itself like any topic's, and a later row of its text needs no
// pin over it.
test("a question's own first row at the viewport top takes no pin over it", () => {
  expect(pinRow([vrow('user', true), vrow('assistant', true), vrow('user', true)], 2)).toBe(-1);
});

test("a question's later row at the viewport top leaves no pin over its own words", () => {
  expect(pinRow([vrow('user', true), vrow('user', false)], 1)).toBe(-1);
});

// The caption boundary reads the same at every fold state: a fold takes in only the
// work of the topic under way, so its summary and record line are keepers exactly as
// the rows they stand for — and none of them silences at the viewport top. One world —
// the question above, a confirmed command's block under it, a tail after — read folded
// to its summary, open over its records and drawn whole.
const pinFoldWorld = [
  { role: 'user', content: 'what is the first thing' },
  { role: 'view', content: '', views: [{ kind: 'console', data: { command: 'seq 1 55', cwd: '~', text: 'out', exitCode: 0, ms: 400 }, phase: 'done', startedAt: 0 }] },
  { role: 'assistant', content: 'the tail' },
];
test("a fold holds the question's caption over a confirmed command's block at every fold state", () => {
  const folds = { open: false, except: new Set<string>(), settled: new Set<string>() };
  const folded = chatRows(pinFoldWorld as never, groupOpts(folds));
  const summary = folded.find((r) => r.group)!;
  expect(pinRow(folded, folded.indexOf(summary) + 1)).toBe(0);
  expect(pinRow(folded, folded.indexOf(summary))).toBe(0);
  const opened = chatRows(pinFoldWorld as never, groupOpts({ open: false, except: new Set([summary.group!.id]) }));
  const record = opened.find((r) => r.record?.kind === 'console')!;
  expect(pinRow(opened, opened.indexOf(record) + 1)).toBe(0);
  expect(pinRow(opened, opened.indexOf(record))).toBe(0);
  const whole = chatRows(pinFoldWorld as never, { ...groupOpts(), notes: 'open' });
  const viewFirst = whole.find((r) => r.role === 'view' && r.first)!;
  expect(pinRow(whole, whole.indexOf(viewFirst) + 1)).toBe(0);
  expect(pinRow(whole, whole.indexOf(viewFirst))).toBe(0);
});

test("a stretch folded inside the answer keeps its question's caption", () => {
  const work = [
    { role: 'user', content: 'what is the first thing' },
    { role: 'assistant', content: 'Done.', parts: [{ kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] }] },
  ];
  const folds = { open: false, except: new Set<string>(), settled: new Set<string>() };
  const folded = chatRows(work as never, groupOpts(folds));
  const summary = folded.find((r) => r.group)!;
  expect(pinRow(folded, folded.indexOf(summary) + 1)).toBe(0);
  expect(pinRow(folded, folded.indexOf(summary))).toBe(0);
});

// ─── the session picker ──────────────────────────────────────────────────────────

const PICKER_ROWS: SessionRow[] = [
  { id: '2026-09-25T10-00-00-aaaa', title: 'The current one', updatedAt: '2026-09-25T10:00:00.000Z', turns: 3, bytes: 2048, lock: 'ours', status: 'idle', text: '', dir: '/s', project: null },
  { id: '2026-09-24T10-00-00-bbbb', title: 'Held elsewhere', updatedAt: '2026-09-24T10:00:00.000Z', turns: 1, bytes: 500, lock: 'held', status: 'held', text: 'zebrafish', dir: '/s', project: null },
  { id: '2026-09-23T10-00-00-cccc', title: 'An idle one', updatedAt: '2026-09-23T10:00:00.000Z', turns: 2, bytes: 3 * 1024 * 1024, lock: 'free', status: 'done', text: '', dir: '/s', project: null },
];

test('the session picker draws one row per session — title, whose it is, size, messages — and its keys', async () => {
  const backend = new TestBackend(100, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, width: 100, picker: pickerStart(PICKER_ROWS) }), backend);
  const frame = backend.lastFrame;
  expect(frame).toContain('Sessions · all · 3');
  expect(frame).toMatch(/› The current one\s+this chat\s+.*2 KB · 3 msgs/);
  expect(frame).toMatch(/Held elsewhere\s+in use elsewhere\s+.*500 B · 1 msg\b/);
  expect(frame).toContain('3.0 MB · 2 msgs');
  expect(frame).toContain('filter ❯');
  // The drawn row is the tokens that fit whole at this width; the rest of the
  // picker's table lives in the `?` dialog.
  for (const token of ['↑↓ pick', '⏎ open', 'Esc close', '⇥ project', '^n new', '^r rename', '^p move', '^a archive', '? keys']) {
    expect(frame).toContain(token);
  }
  expect(frame).not.toContain('^x delete');
  handle.unmount();
  // The mini key dialog lists the whole table, `^x delete` included.
  const opened = await render(h(renderChatModal, { ...baseChat, width: 100, picker: pickerStart(PICKER_ROWS), keyHelp: true }), backend);
  expect(backend.lastFrame).toContain('Keys');
  for (const token of ['↑↓', 'pick', '⏎', 'open', 'Esc', 'close', '⇥', 'project', '^n', 'new', '^r', 'rename', '^p', 'move', '^a', 'archive', '^x', 'delete']) {
    expect(backend.lastFrame).toContain(token);
  }
  expect(backend.lastFrame).toMatch(/\^x\s+delete/);
  expect(backend.lastFrame).toMatch(/\^a\s+archive/);
  opened.unmount();
});

// The archived scope is reached by Tab: its own heading, the archived rows' mark and
// the one key that reverses the archive.
test('the archived scope heads its count, marks each row with when it was archived, and names ^a unarchive', async () => {
  const backend = new TestBackend(100, 24);
  const rows: SessionRow[] = [
    ...PICKER_ROWS,
    { id: '2026-09-22T10-00-00-dddd', title: 'Put away one', updatedAt: '2026-09-22T10:00:00.000Z', turns: 2, bytes: 1024, lock: 'free', status: 'idle', text: '', dir: '/s', project: null, archived: '2026-09-26T08:00:00.000Z' },
  ];
  const archived = { ...pickerStart(rows), scope: 'archived' as const };
  let handle = await render(h(renderChatModal, { ...baseChat, width: 100, now: Date.parse('2026-09-27T12:00:00.000Z'), picker: archived }), backend);
  const frame = backend.lastFrame;
  expect(frame).toContain('Sessions · archived · 1');
  expect(frame).toContain('Put away one');
  expect(frame).toMatch(/Put away one\s+archived 2026-09-26/);
  expect(frame).not.toContain('The current one');
  expect(frame).toContain('^a unarchive');
  expect(frame).toMatch(/⇥ all/);
  // The archived scope offers neither `⏎ open` nor `^p move`: both refuse there.
  expect(frame).not.toContain('⏎ open');
  expect(frame).not.toContain('^p move');
  handle.unmount();
  // Nothing archived yet: the scope says so, and the hint still offers the way back.
  handle = await render(h(renderChatModal, { ...baseChat, width: 100, picker: { ...pickerStart(PICKER_ROWS), scope: 'archived' } }), backend);
  expect(backend.lastFrame).toContain('Sessions · archived · 0');
  expect(backend.lastFrame).toContain('No archived sessions.');
  handle.unmount();
  // The `all` scope counts its own rows alone, and draws no archived row.
  handle = await render(h(renderChatModal, { ...baseChat, width: 100, picker: pickerStart(rows) }), backend);
  expect(backend.lastFrame).toContain('Sessions · all · 3');
  expect(backend.lastFrame).not.toContain('Put away one');
  expect(backend.lastFrame).toContain('^a archive');
  handle.unmount();
});

// Every session archived and nothing live: neither `all` nor `project` claims there are
// no saved sessions — each names the archived scope and the Tab presses that reach it.
test('when every session is archived, the all and project scopes point at the archived scope', async () => {
  const backend = new TestBackend(100, 24);
  const rows: SessionRow[] = [
    { id: '2026-09-22T10-00-00-dddd', title: 'Put away one', updatedAt: '2026-09-22T10:00:00.000Z', turns: 2, bytes: 1024, lock: 'free', status: 'idle', text: '', dir: '/s', project: '/p/app', archived: '2026-09-26T08:00:00.000Z' },
  ];
  let handle = await render(h(renderChatModal, { ...baseChat, width: 100, picker: pickerStart(rows, '/p/app') }), backend);
  let frame = backend.lastFrame;
  expect(frame).toContain('Sessions · all · 0');
  expect(frame).not.toContain('No saved sessions yet.');
  expect(frame).toContain('No live sessions yet — ⇥⇥ shows archived 1');
  handle.unmount();
  handle = await render(h(renderChatModal, { ...baseChat, width: 100, picker: { ...pickerStart(rows, '/p/app'), scope: 'project' as const } }), backend);
  frame = backend.lastFrame;
  expect(frame).not.toContain('No saved sessions yet.');
  expect(frame).toContain('No sessions in this project yet — ⇥ shows archived 1');
  handle.unmount();
  // No sessions at all still says so.
  handle = await render(h(renderChatModal, { ...baseChat, width: 100, picker: pickerStart([], '/p/app') }), backend);
  expect(backend.lastFrame).toContain('No saved sessions yet.');
  handle.unmount();
});

// The session this chat is in sits on its own ground — the person's, `userBg` — with its
// own ink, and the cursor's `›` looks after itself whatever row it is on.
test('the row this chat sits in is drawn on its own ground, cursor or no cursor', async () => {
  const theme = { chat: { userBg: '#123456', text: '#fedcba' } };
  type Painted = { toString(): string; get(x: number, y: number): { style: { bg?: string; fg?: string } } };
  const drawRows = async (cursor: number) => {
    const backend = new TestBackend(100, 24);
    let buf: Painted | null = null;
    const real = backend.draw.bind(backend);
    backend.draw = ((b: never) => { buf = b as Painted; real(b); }) as typeof backend.draw;
    const handle = await render(h(renderChatModal, { ...baseChat, width: 100, theme, picker: { ...pickerStart(PICKER_ROWS), cursor } }), backend);
    const lines = buf!.toString().split('\n');
    return { lines, cell: (text: string) => { const y = lines.findIndex((r) => r.includes(text)); return buf!.get(lines[y].indexOf(text), y); }, unmount: () => handle.unmount() };
  };
  {
    // The cursor is on this chat's own row: the mark keeps its look, the ground under it.
    const { lines, cell, unmount } = await drawRows(0);
    expect(lines.find((r) => r.includes('The current one'))).toContain('› ');
    expect(cell('The current one').style.bg).toBe('#123456');
    expect(cell('this chat').style.bg).toBe('#123456');
    expect(cell('this chat').style.fg).toBe('#fedcba');
    expect(cell('An idle one').style.bg).toBeUndefined();
    unmount();
  }
  {
    // The cursor elsewhere: the mark serves all the same.
    const { cell, unmount } = await drawRows(2);
    expect(cell('The current one').style.bg).toBe('#123456');
    expect(cell('An idle one').style.bg).toBeUndefined();
    unmount();
  }
});

test("each row says its status in a word: this chat's while it works or waits, done for an answer not seen, nothing when idle", async () => {
  for (const own of ['working', 'waiting'] as const) {
    const backend = new TestBackend(100, 24);
    const rows = PICKER_ROWS.map((r, i) => (i === 0 ? { ...r, status: own } : r));
    const handle = await render(h(renderChatModal, { ...baseChat, width: 100, picker: pickerStart(rows) }), backend);
    expect(backend.lastFrame).toMatch(new RegExp(`› The current one\\s+this chat · ${own}\\s`));
    expect(backend.lastFrame).toMatch(/An idle one\s+done\s/);
    handle.unmount();
  }
  const backend = new TestBackend(100, 24);
  const quiet = PICKER_ROWS.map((r) => ({ ...r, status: r.lock === 'held' ? 'held' as const : 'idle' as const }));
  const handle = await render(h(renderChatModal, { ...baseChat, width: 100, picker: pickerStart(quiet) }), backend);
  expect(backend.lastFrame).toMatch(/› The current one\s+this chat\s+2026/);
  expect(backend.lastFrame).not.toContain('done');
  handle.unmount();
  // Narrow, the title keeps its half and the word is cut, never the row pushed off.
  const narrow = new TestBackend(42, 24);
  const h2 = await render(h(renderChatModal, { ...baseChat, width: 42, docked: true, picker: pickerStart(PICKER_ROWS.map((r, i) => (i === 0 ? { ...r, status: 'working' as const } : r))) }), narrow);
  for (const line of narrow.lastFrame!.split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(42);
  expect(narrow.lastFrame).toMatch(/› The current/);
  h2.unmount();
});

test('the picker counts what the filter shows, says when nothing matches, and says which row a second ^x deletes', async () => {
  const backend = new TestBackend(100, 24);
  const filtered = { ...pickerStart(PICKER_ROWS), filter: 'zebra', caret: 5 };
  let handle = await render(h(renderChatModal, { ...baseChat, width: 100, picker: filtered }), backend);
  expect(backend.lastFrame).toContain('Sessions · all · 1 of 3');
  expect(backend.lastFrame).toContain('Held elsewhere');
  expect(backend.lastFrame).not.toContain('An idle one');
  handle.unmount();
  handle = await render(h(renderChatModal, { ...baseChat, width: 100, picker: { ...filtered, filter: 'nothing-here' } }), backend);
  expect(backend.lastFrame).toContain('Nothing matches «nothing-here»');
  handle.unmount();
  // An armed `^x` names the row it would delete, and the hint row stands — the list's
  // keys are on it in every list view. The line lasts while the arm does: at the window's
  // end the redraw has nothing to say.
  const now = 1000;
  const armed = { id: '2026-09-23T10-00-00-cccc', at: now };
  handle = await render(h(renderChatModal, { ...baseChat, width: 100, now, picker: { ...pickerStart(PICKER_ROWS), cursor: 2, armed } }), backend);
  expect(backend.lastFrame).toContain('^x again to delete «An idle one»');
  expect(backend.lastFrame).toContain('↑↓ pick · ⏎ open · Esc close');
  handle.unmount();
  handle = await render(h(renderChatModal, { ...baseChat, width: 100, now: now + PICKER_ARMED_MS, picker: { ...pickerStart(PICKER_ROWS), cursor: 2, armed } }), backend);
  expect(backend.lastFrame).not.toContain('again to delete');
  handle.unmount();
  // A notice speaks instead of the arm, and an arm whose row is gone draws nothing.
  handle = await render(h(renderChatModal, { ...baseChat, width: 100, now, picker: { ...pickerStart(PICKER_ROWS), cursor: 2, armed, notice: 'Deleted «An idle one»' } }), backend);
  expect(backend.lastFrame).toContain('Deleted «An idle one»');
  expect(backend.lastFrame).not.toContain('again to delete');
  handle.unmount();
  handle = await render(h(renderChatModal, { ...baseChat, width: 100, now, picker: { ...pickerStart(PICKER_ROWS), cursor: 2, armed: { id: 'gone', at: now } } }), backend);
  expect(backend.lastFrame).not.toContain('again to delete');
  handle.unmount();
});

// A docked panel is as narrow as 42 columns (the default right panel on a 120-column
// terminal): the title still shows on a row older than today, the way out stays on the
// hint row, and a long title is cut so the armed `^x` line keeps its key and its row.
test('the picker keeps the title, Esc and the armed line in a 42-column docked panel', async () => {
  const now = Date.parse('2026-09-25T12:00:00.000Z');
  const backend = new TestBackend(42, 24);
  let handle = await render(h(renderChatModal, { ...baseChat, width: 42, docked: true, now, picker: { ...pickerStart(PICKER_ROWS), cursor: 2 } }), backend);
  expect(backend.lastFrame).toMatch(/› An idle one/);
  expect(backend.lastFrame).toMatch(/Held elsewh/);
  expect(backend.lastFrame).toContain('↑↓ pick · ⏎ open · Esc close');
  handle.unmount();
  const long = PICKER_ROWS.map((r, i) => (i === 2 ? { ...r, title: 'A very long session title that would never fit in a narrow docked panel at all' } : r));
  const armed = { id: '2026-09-23T10-00-00-cccc', at: now };
  handle = await render(h(renderChatModal, { ...baseChat, width: 42, docked: true, now, picker: { ...pickerStart(long), cursor: 2, armed } }), backend);
  expect(backend.lastFrame).toContain('^x again to delete «A very');
  expect(backend.lastFrame).toMatch(/again to delete «A very.*…»/);
  for (const line of backend.lastFrame!.split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(42);
  handle.unmount();
  const wide = new TestBackend(100, 24);
  handle = await render(h(renderChatModal, { ...baseChat, width: 100, now, picker: { ...pickerStart(long), cursor: 2, armed } }), wide);
  expect(wide.lastFrame).toMatch(/\^x again to delete «A very.*…»/);
  handle.unmount();
});

// ─── A command panel's bottom look ───────────────────────────────────────────
// The work panel is a sheet inside the chat's own frame, where the field strip stands:
// the tabs, a dim rule under them, the list rows and the hint row, on the field's own
// ground. Its height follows its content and is capped at 12 rows; the list shrinks
// first, the tabs and their rule go together before the list falls under two rows, and
// the hint stays. The chat's frame keeps its title and its border.
const stripView = (over: Partial<CommandPanelView> = {}): CommandPanelView => ({
  title: 'Work',
  rows: [
    { id: 'sub:a', text: 'a › writing', detail: 'working', tone: 'ok' },
    { id: 'sub:b', text: 'b › waiting', detail: 'waiting', tone: 'warn' },
    { id: 'group:shells', text: 'Shells', kind: 'group' },
    { id: 'shell:1', text: 'job 1 · sleep 30', detail: 'running' },
  ],
  cursor: 1,
  notice: '',
  empty: 'none',
  keys: [
    { cap: keyGlyph('left'), label: 'tabs' },
    { cap: keyGlyph('right'), label: 'tabs' },
    { cap: keyGlyph('return'), label: 'open' },
    { cap: '^d', label: 'stop/kill' },
  ],
  look: 'bottom',
  tabs: [{ label: 'Subagents (2)', current: true }, { label: 'Shells (1)', current: false }],
  ...over,
});

// The sheet rendered in the chat it belongs to — the only way the app draws it.
const stripFrame = async (view: CommandPanelView, width = 100, height = 40, over: Record<string, unknown> = {}) => {
  const backend = new TestBackend(width, height);
  const handle = await render(h(renderChatModal, {
    ...baseChat,
    width,
    height,
    theme: stripTheme(),
    messages: [{ role: 'user', content: 'transcript words' }],
    input: 'draft words',
    cursor: 11,
    panel: view,
    ...over,
  }), backend);
  const frame = backend.lastFrame ?? '';
  const lines = frame.split('\n');
  const grid = (backend as unknown as { lastBuffer: AskGrid }).lastBuffer;
  handle.unmount();
  return { lines, grid, frame };
};

// The palette a real app resolves for the chat: the field's ground is its own, so the
// sheet's cells are told apart from the conversation's ground.
const stripTheme = () => ({ chat: { ...CHAT_DEFAULTS, bg: 'black', text: 'white', fieldBg: '#123456' } });
const tabAt = (lines: string[]) => lines.findIndex((l) => l.includes('Subagents (') || l.includes('Shells ('));

test('the bottom look is a sheet inside the chat\'s own frame, in the field strip\'s place', async () => {
  const { lines, grid, frame } = await stripFrame(stripView());
  // ONE frame: the chat's own — its title kept, its border at the area's top and bottom.
  expect(lines.filter((l) => l.includes('╭'))).toHaveLength(1);
  expect(lines.filter((l) => l.includes('╰'))).toHaveLength(1);
  expect(lines[0]).toContain('Flow Assist');
  expect(lines[39]).toContain('╰');
  // The sheet's tab row inside the chat's frame, the current tab inverse and the other
  // one not.
  const tab = tabAt(lines);
  expect(tab).toBeGreaterThan(0);
  expect(lines[tab]).toContain('Subagents (2)');
  expect(lines[tab]).toContain('Shells (1)');
  expect(grid.get(lines[tab]!.indexOf('Subagents (2)'), tab).style.inverse).toBe(true);
  expect(grid.get(lines[tab]!.indexOf('Shells (1)'), tab).style.inverse).toBeFalsy();
  // A dim rule ─ under the tabs, the inner width of the chat box (100 − border − padding).
  expect(lines[tab + 1]).toContain('─'.repeat(96));
  expect(grid.get(lines[tab + 1]!.indexOf('─'), tab + 1).style.dim).toBe(true);
  // The list's rows between the rule and the hint.
  const hint = 38;
  expect(lines[hint]).toContain([`${keyGlyph('escape')} close`, `${keyGlyph('left')}${keyGlyph('right')} tabs`, `${keyGlyph('up')}${keyGlyph('down')} pick`, `${keyGlyph('return')} open`, '^d stop/kill'].join(' · '));
  expect(lines[hint]).not.toContain(`${keyGlyph('left')} tabs`);
  expect(lines.slice(tab + 2, hint).join('\n')).toContain('a › writing');
  expect(lines.slice(tab + 2, hint).join('\n')).toContain('job 1 · sleep 30');
  expect(lines.slice(tab + 2, hint)).toHaveLength(4);
  // The sheet's ground is the field's own ground.
  expect(grid.get(lines[tab + 1]!.indexOf('─'), tab + 1).style.bg).toBe('#123456');
  // The transcript stays above the sheet; the field and its hint are not drawn while the
  // sheet holds the keys.
  expect(lines.findIndex((l) => l.includes('❯ transcript words'))).toBeLessThan(tab);
  expect(frame).not.toContain('draft words');
  expect(frame).not.toContain(`${keyGlyph('up')}${keyGlyph('down')} history`);
});

test('a short list draws a short sheet and a long list caps at twelve rows', async () => {
  // Two rows, two tabs: tab + rule + 2 rows + hint = five rows, the sheet's last row the
  // hint over the chat's bottom border (row 39 of a 40-row chat).
  const two = await stripFrame(stripView({ rows: stripView().rows.slice(0, 2) }));
  const tabTwo = tabAt(two.lines);
  expect(tabTwo).toBe(34);
  expect(two.lines.slice(tabTwo + 2, 38)).toHaveLength(2);
  expect(two.lines[38]).toContain(`${keyGlyph('escape')} close`);
  expect(two.lines[39]).toContain('╰');
  // Twelve rows with the tabs: one tab row, one rule, nine list rows and the hint — the
  // whole sheet 12 rows, tab row at 27.
  const manyRows = Array.from({ length: 14 }, (_, i) => ({ id: `r${i}`, text: `listrow ${i}` }));
  const many = await stripFrame(stripView({ rows: manyRows, cursor: 13 }));
  const tabMany = tabAt(many.lines);
  expect(tabMany).toBe(27);
  expect(many.lines.slice(tabMany + 2, 38)).toHaveLength(9);
  expect(many.lines[38]).toContain(`${keyGlyph('escape')} close`);
  expect(many.lines.join('\n')).toContain('listrow 13');
  expect(many.lines.join('\n')).not.toContain('listrow 0');
  // Without tabs no rule is drawn and the list gains one row (ten at the cap): one hint,
  // ten list rows, the tab row gone.
  const noTabs = await stripFrame(stripView({ cursor: 0, tabs: [] }));
  expect(noTabs.frame).not.toContain('Subagents (2)');
  expect(noTabs.frame).not.toContain('Shells (1)');
  expect(noTabs.lines.slice(1, 38).every((l) => !l.includes('─') || l.includes('╭') || l.includes('╰'))).toBe(true);
  expect(noTabs.lines[34]).toContain('a › writing');
  expect(noTabs.lines[38]).toContain(`${keyGlyph('escape')} close`);
  expect(noTabs.lines[38]).toContain(`${keyGlyph('left')} tabs · ${keyGlyph('right')} tabs`);
  const manyNoTabs = await stripFrame(stripView({ rows: manyRows, cursor: 13, tabs: [] }));
  // A tabless sheet is 11 rows: ten list rows over the hint, the row above it the chat's.
  expect(manyNoTabs.lines[28]).toContain('listrow');
  expect(manyNoTabs.lines[27]).not.toContain('listrow');
  expect(manyNoTabs.lines.slice(28, 38)).toHaveLength(10);
  expect(manyNoTabs.lines[38]).toContain(`${keyGlyph('escape')} close`);
});

test('a short chat box squeezes the list first, then drops the tabs and their rule together', async () => {
  // A 9-row chat box leaves five rows for the sheet: the tabs and rule take two and the
  // hint one, and the list shrinks to the two that remain.
  const tight = await stripFrame(stripView({ rows: Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, text: `listrow ${i}` })) }), 100, 9);
  const tab = tabAt(tight.lines);
  expect(tab).toBeGreaterThan(0);
  expect(tight.lines[tab + 1]).toContain('─');
  // rows 0..8 are the box; the hint sits over the bottom border (row 8).
  expect(tight.lines[7]).toContain(`${keyGlyph('escape')} close`);
  expect(tight.lines[8]).toContain('╰');
  const listRows = tight.lines.slice(tab + 2, 7);
  expect(listRows).toHaveLength(2);
  expect(listRows.join('\n')).toContain('listrow 0');
  // An 8-row box leaves four rows for the sheet: the tabs and rule would leave the list
  // one row, so they go together; the list takes what is left and the hint stays, naming
  // the tabs' keys still (the panel has tabs).
  const squeezed = await stripFrame(stripView({ rows: Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, text: `listrow ${i}` })) }), 100, 8);
  expect(tabAt(squeezed.lines)).toBe(-1);
  expect(squeezed.lines.slice(1, 7).join('\n')).not.toContain('─');
  expect(squeezed.lines[6]).toContain(`${keyGlyph('escape')} close`);
  expect(squeezed.lines[6]).toContain(`${keyGlyph('left')}${keyGlyph('right')} tabs`);
  expect(squeezed.lines[5]).toContain('listrow');
  expect(squeezed.lines[4]).toContain('listrow');
  expect(squeezed.lines[3]).toContain('listrow');
  expect(squeezed.lines[7]).toContain('╰');
});

// A watch standing above the sheet takes its own rows off the box the sheet is measured
// in: in a short docked chat the watch's notice, its state row and the sheet's hint all
// stand whole, and the list keeps the rows that are left.
test('a watch above the sheet takes its own rows off the sheet\'s box', async () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, text: `listrow ${i}` }));
  const watch = (over: Record<string, unknown> = {}) => ({ path: ['outer'], rows: [], state: '⚙ read_file(a.ts)', ended: false, ask: null, ...over });
  // A notice and the state row stand over the sheet, which keeps its tabs, its rule, seven
  // of the eight list rows and the hint — the whole 16-row box accounted for, the hint over
  // the bottom border.
  const noticed = await stripFrame(stripView({ rows }), 100, 16, { watch: watch({ notice: '⏸ 1 waiting' }), docked: true });
  const noticeAt = noticed.lines.findIndex((l) => l.includes('⏸ 1 waiting'));
  const stateAt = noticed.lines.findIndex((l) => l.includes('x stop · Esc close'));
  const tab = tabAt(noticed.lines);
  expect(noticed.lines[15]).toContain('╰');
  expect(noticed.lines[14]).toContain(`${keyGlyph('escape')} close`);
  expect(noticeAt).toBeGreaterThan(1);
  expect(stateAt).toBe(noticeAt + 1);
  expect(tab).toBeGreaterThan(stateAt);
  expect(noticed.lines[tab + 1]).toContain('─');
  expect(noticed.lines.slice(tab + 2, 14)).toHaveLength(7);
  expect(noticed.lines.slice(tab + 2, 14).join('\n')).toContain('listrow 6');
  // The state row alone takes one row: the list keeps its eighth.
  const alone = await stripFrame(stripView({ rows }), 100, 16, { watch: watch(), docked: true });
  expect(alone.lines[14]).toContain(`${keyGlyph('escape')} close`);
  expect(alone.lines.slice(tabAt(alone.lines) + 2, 14)).toHaveLength(8);
  expect(alone.lines.slice(tabAt(alone.lines) + 2, 14).join('\n')).toContain('listrow 7');
  // A question of the node stands in the foot as its block: the block and the state row
  // fit, and the sheet keeps its list rows and its hint (the tabs and their rule go).
  const question = askStart([{ question: 'q?', header: 'h', options: [{ label: 'a', description: 'd' }] }] as never);
  const asked = await stripFrame(stripView({ rows }), 100, 16, { watch: watch({ question, asked: true }), docked: true });
  expect(asked.frame).toContain('q?');
  expect(asked.lines.findIndex((l) => l.includes('╰──'))).toBeGreaterThan(1);
  expect(asked.lines[14]).toContain(`${keyGlyph('escape')} close`);
  expect(asked.lines.slice(12, 14)).toHaveLength(2);
  expect(asked.lines.slice(12, 14).join('\n')).toContain('listrow');
  expect(tabAt(asked.lines)).toBe(-1);
});

test('the strip\'s message takes the hint row, and the hint names only the keys that act', async () => {
  // A notice takes the hint row's place, the sheet's rows staying as they are: 7 rows.
  const told = await stripFrame(stripView({ notice: 'stop «a»? y stops it · n keeps it' }));
  const tab = tabAt(told.lines);
  expect(tab).toBe(32);
  expect(told.lines[38]).toContain('stop «a»? y stops it · n keeps it');
  expect(told.frame).not.toContain(`${keyGlyph('escape')} close`);
  // With the tabs' arrows withheld the tabs' token goes and the arrows are the panel's own.
  const held = await stripFrame(stripView({ keys: [{ cap: keyGlyph('return'), label: 'open' }, { cap: '^d', label: 'stop/kill' }] }));
  expect(held.lines[38]).toContain(`${keyGlyph('up')}${keyGlyph('down')} pick`);
  expect(held.lines[38]).not.toContain(`${keyGlyph('left')}${keyGlyph('right')} tabs`);
  // The move token names the close on a closing panel's first row, and a one-row list
  // names the close alone; the window look says the same token.
  const top = await stripFrame(stripView({ cursor: 0, upAtTopCloses: true }));
  expect(top.lines[38]).toContain(`${keyGlyph('up')} close · ${keyGlyph('down')} pick`);
  expect(top.frame).not.toContain(`${keyGlyph('up')}${keyGlyph('down')} pick`);
  const single = await stripFrame(stripView({ rows: [{ id: 'sub:a', text: 'a › writing' }], cursor: 0, upAtTopCloses: true }));
  expect(single.lines[38]).toContain(`${keyGlyph('up')} close`);
  expect(single.frame).not.toContain(`${keyGlyph('down')} pick`);
  const asWindow = await stripFrame(stripView({ cursor: 0, look: 'window', upAtTopCloses: true }));
  expect(asWindow.frame).toContain(`${keyGlyph('up')} close · ${keyGlyph('down')} pick`);
  expect(asWindow.frame).not.toContain(`${keyGlyph('up')}${keyGlyph('down')} pick`);
  // A panel with no rows names only the keys that act (zero rows keep no pick token).
  const empty = await stripFrame(stripView({
    rows: [],
    keys: [{ cap: keyGlyph('left'), label: 'tabs' }, { cap: keyGlyph('right'), label: 'tabs' }],
    upAtTopCloses: true,
  }));
  const emptyHint = empty.lines[tabAt(empty.lines) + 3]!;
  expect(emptyHint).toContain([`${keyGlyph('escape')} close`, `${keyGlyph('left')}${keyGlyph('right')} tabs`].join(' · '));
  expect(emptyHint).not.toContain(`${keyGlyph('return')} open`);
  expect(emptyHint).not.toContain('stop/kill');
  expect(emptyHint).not.toContain(`${keyGlyph('up')}${keyGlyph('down')} pick`);
  expect(emptyHint).not.toContain(`${keyGlyph('up')} close`);
});

test('a pending y/n keeps the field place and a window panel keeps its own frame', async () => {
  const backend = new TestBackend(100, 40);
  const handle = await render(h(renderChatModal, {
    ...baseChat,
    width: 100,
    height: 40,
    theme: stripTheme(),
    input: 'draft words',
    cursor: 11,
    panel: stripView(),
    pendingConfirm: { name: 'run_command', command: 'echo hi' },
  }), backend);
  const frame = backend.lastFrame ?? '';
  expect(frame).toContain('Confirm write: run_command');
  expect(frame).not.toContain('Subagents (2)');
  expect(frame).not.toContain('Shells (1)');
  handle.unmount();
  const win = new TestBackend(100, 40);
  const handle2 = await render(h(renderCommandPanel, { width: 100, height: 40, theme: undefined, panel: stripView({ look: 'window' }) }), win);
  const winFrame = win.lastFrame ?? '';
  expect(winFrame).toContain('Flow Assist · Work');
  expect(winFrame).toContain('a › writing');
  handle2.unmount();
});

// ─── Cuts count cells per grapheme cluster ────────────────────────────────────

// A ZWJ sequence is one cluster, two cells — what the grid draws. Summed per code
// point it reads as six, and a cut lands early.
const FAMILY = '\u{1F468}‍\u{1F469}‍\u{1F467}';
const rowText = (r: { spans?: { text?: unknown }[] }) => (r.spans ?? []).map((sp) => String(sp.text ?? '')).join('');

test('a tool-trail line that fits by clusters is not cut', () => {
  const msg = { role: 'assistant', content: 'Done.', parts: [{ kind: 'tools', runs: [{ name: 'search', outcome: 'ok', args: { q: `${FAMILY}${FAMILY}${FAMILY}` } }] }] };
  const line = `▸ search (${FAMILY}${FAMILY}${FAMILY}) → ok`;
  // The line is cut to the row less one cell, and the row is `wrap` less the gutter.
  // `open` notes draw a trail's calls as the lines they are; `step` folds them into a
  // record a line (`⌁ search · ok`), whose arguments are its body.
  const o: RowOpts = { wrap: stringWidth(line) + 3, folds: { open: true, except: new Set() }, viewLines: 20, notes: 'open', detailsKey: '^o', renderers: {}, now: 0, palette: {} };
  const rows = chatRows([msg] as never, o).map(rowText);
  expect(rows).toContain(line);
});

test("a step with a failed call keeps a ZWJ text uncut, and the fold of its calls carries the ✗", () => {
  const msg = {
    role: 'assistant', content: 'Done.',
    parts: [{ kind: 'text', text: `${FAMILY} looked` }, { kind: 'tools', runs: [{ name: 'search', outcome: 'error', detail: 'no' }] }],
  };
  const text = `${FAMILY} looked`;
  // The row is laid out in `wrap` less the two-cell gutter: exactly the step's text.
  const wrap = 2 + stringWidth(text);
  const rows = chatRows([msg] as never, { wrap, folds: { open: false, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: 0, palette: {} });
  expect(rows.map(rowText)).toContain(text);
  const group = rows.find((r) => r.group);
  expect((group?.spans ?? []).some((sp) => String(sp.text).includes('✗'))).toBe(true);
});

test("a group line's ✗ carries the trail's tone: warn when the same tool recovered, error when it did not", () => {
  const o: RowOpts = { wrap: 60, folds: { open: false, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: 0, palette: {} };
  const markOf = (runs: { name: string; outcome: string }[]) => {
    const msg = { role: 'assistant', content: 'Done.', parts: [{ kind: 'text', text: 'looked' }, { kind: 'tools', runs }] };
    const rows = chatRows([msg] as never, o);
    const row = rows.find((r) => (r.spans ?? []).some((sp) => sp.text === ' ✗'));
    return (row?.spans ?? []).find((sp) => sp.text === ' ✗')?.mark;
  };
  // Tool a failed, then succeeded: recovered — the ✗ is the warn tone, not error.
  expect(markOf([{ name: 'a', outcome: 'error' }, { name: 'a', outcome: 'ok' }])).toBe('warn');
  // Tool a failed and never ran again — the error tone stands.
  expect(markOf([{ name: 'a', outcome: 'error' }, { name: 'b', outcome: 'ok' }])).toBe('error');
});

// ─── A step's text is never folded ────────────────────────────────────────────
// What the model says between actions is drawn in full, in the normal colour, where it
// said it; only the work between texts folds. The round being written is drawn the
// same way from its first token, so nothing it drew is hidden once it turns out a step.
const stepOpts = (folds: { open: boolean; except: Set<string>; settled?: Set<string> } = { open: false, except: new Set() }): RowOpts => ({
  wrap: 60, folds, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: 0, palette: {},
});
const twoSteps = {
  role: 'assistant', content: 'Done.',
  parts: [
    { kind: 'text', text: 'I will look at the log.' },
    { kind: 'tools', runs: [{ name: 'read_file', outcome: 'ok' }] },
    { kind: 'text', text: 'Now the tests.' },
    { kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] },
  ],
};

test("in step notes a run of two steps draws both texts in full, at full ink and outside any fold", () => {
  const rows = chatRows([twoSteps] as never, stepOpts());
  for (const text of ['I will look at the log.', 'Now the tests.']) {
    const row = rows.find((r) => rowText(r) === text);
    expect(row).toBeDefined();
    expect(row!.quiet).not.toBe(true);
    expect(row!.fold).toBeUndefined();
  }
  // No folded run row stands for them.
  expect(rows.some((r) => rowText(r).startsWith('▸'))).toBe(false);
  // Under each step its calls fold to a line of their own: two stretches, one each.
  expect(rows.map(rowText).filter((t) => t.startsWith('+ '))).toEqual(['+ 1 read', '+ 1 tool']);
});

test("a blank row stands between a step's text and the fold of its calls, and never two in a row", () => {
  const rows = chatRows([twoSteps] as never, stepOpts());
  for (const text of ['I will look at the log.', 'Now the tests.']) {
    const at = rows.findIndex((r) => rowText(r) === text);
    expect(rows[at + 1]?.gap).toBe(true);
    expect(rows[at + 2]?.group).toBeDefined();
  }
  // A round that wrote nothing before its calls draws no step, and no gap of its own.
  const silent = { ...twoSteps, parts: [...twoSteps.parts, { kind: 'text', text: '' }, { kind: 'tools', runs: [{ name: 'ask_user', outcome: 'ok' }] }] };
  for (const list of [rows, chatRows([silent] as never, stepOpts())]) {
    list.forEach((r, i) => { if (i) expect(r.gap && list[i - 1]!.gap).toBeFalsy(); });
  }
});

test("each step's calls are a fold of their own: a click opens one and leaves the other folded", () => {
  // Both stretches arrive into a dark first (the latches shut them), and the click then
  // opens one of them — the order the screen sees them in.
  const folds = { open: false, except: new Set<string>(), settled: new Set<string>() };
  const arrived = chatRows([twoSteps] as never, stepOpts(folds));
  const ids = arrived.filter((r) => r.group).map((r) => r.group!.id);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
  const opened = chatRows([twoSteps] as never, stepOpts(toggleFold(folds, ids[0]!)));
  expect(opened.filter((r) => r.group).map((r) => r.open)).toEqual([true, false]);
  expect(opened.filter((r) => r.record).map(rowText)).toEqual(['⌁ read_file · ok']);
});

test('the round being written is drawn in full at full ink, and the same rows stay once it is a step', () => {
  const live = { role: 'assistant', content: '', live: 'Checking the branch first.', parts: [] };
  const rows = chatRows([live] as never, stepOpts());
  const row = rows.find((r) => rowText(r) === 'Checking the branch first.');
  expect(row?.liveMark).toBe(true);
  expect(row?.quiet).not.toBe(true);
  // A tool-call fragment arrived: the round is a step where it stands, the same text.
  const step = { ...live, liveQuiet: true };
  const asStep = chatRows([step] as never, stepOpts()).find((r) => rowText(r) === 'Checking the branch first.');
  expect(asStep?.quiet).not.toBe(true);
  expect(asStep?.fold).toBeUndefined();
  // And once the round ended with its call: still the same row.
  const done = { role: 'assistant', content: '', parts: [{ kind: 'text', text: 'Checking the branch first.' }, { kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] }] };
  const after = chatRows([done] as never, stepOpts()).find((r) => rowText(r) === 'Checking the branch first.');
  expect(after?.quiet).not.toBe(true);
  expect(after?.fold).toBeUndefined();
});

test("the question's own-words field takes a line break, and the hint names the key", async () => {
  let state = askStart([{ question: 'Which branch?', options: [{ label: 'master' }, { label: 'develop' }] }] as never);
  for (const c of 'alpha') state = askKey(state, { name: c } as never);
  state = askKey(state, { name: 'return', shift: true } as never);
  for (const c of 'bravo') state = askKey(state, { name: c } as never);
  const backend = new TestBackend(100, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, width: 100, messages: [], pendingQuestion: state } as never), backend);
  const rows = backend.lastFrame.split('\n');
  const first = rows.findIndex((r) => r.includes('alpha'));
  const second = rows.findIndex((r) => r.includes('bravo'));
  expect(first).toBeGreaterThan(0);
  expect(second).toBe(first + 1); // the break draws as its own row under the first
  expect(backend.lastFrame).toContain('new line'); // the hint names the key, as the chat's does
  handle.unmount();
});

// ─── The lead-in above a pending question ────────────────────────────────────
// The narration that led into an `ask_user` call is the context the question is read
// against. Every step's text is drawn in full at full ink, so it stands above the
// question as it stands everywhere else: nothing about the rows changes while it waits.
const LEAD_PARTS = [
  { kind: 'text', text: 'Read the log first.' },
  { kind: 'tools', runs: [{ name: 'read_file', outcome: 'ok' }] },
  { kind: 'reasoning', text: 'Weighing the branch.' },
  { kind: 'text', text: 'The branch is unclear.' },
  // A round that wrote nothing before the ask: its calls are a segment of their own.
  { kind: 'text', text: '' },
  { kind: 'tools', runs: [{ name: 'ask_user', outcome: 'ok' }] },
];
const leadMsg = { role: 'assistant', content: '', parts: LEAD_PARTS };
const leadOpts = (): RowOpts => ({
  wrap: 60, folds: { open: false, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o',
  renderers: {}, now: 0, palette: {},
});
// The chat drawn at 120×30, with the ink each of its rows is drawn at.
const chatFrame = async (extra: Record<string, unknown>) => {
  const backend = new TestBackend(120, 30);
  const handle = await render(h(renderChatModal, { ...baseChat, width: 120, height: 30, ...extra } as never), backend);
  const lines = (backend.lastFrame ?? '').split('\n');
  const grid = backend.lastBuffer!;
  const dimAt = (text: string) => {
    const y = lines.findIndex((l) => l.includes(text));
    return y < 0 ? null : grid.get(lines[y]!.indexOf(text), y).style.dim === true;
  };
  handle.unmount();
  return { lines, dimAt };
};

test('the steps before a pending question stand in full at full ink, and the work between them folds', async () => {
  const rows = chatRows([leadMsg] as never, leadOpts());
  const text = rows.map(rowText);
  for (const step of ['Read the log first.', 'The branch is unclear.']) {
    const row = rows.find((r) => rowText(r) === step);
    expect(row?.quiet).not.toBe(true);
    expect(row?.fold).toBeUndefined();
  }
  // The work between the texts folds: the first step's call and the thought after it,
  // then the ask the last round made.
  expect(text.filter((t) => t.startsWith('+ '))).toEqual(['+ 1 read', '+ 1 thought', '+ 1 tool']);
  expect(rows.some((r) => r.reason)).toBe(false);
  // On the screen with the question in the field's place: the step is at full ink, the
  // folds beside it dim.
  const { dimAt } = await chatFrame({
    messages: [leadMsg],
    pendingQuestion: askStart([{ question: 'Which branch?', options: [{ label: 'master' }, { label: 'develop' }] }]),
  });
  expect(dimAt('The branch is unclear.')).toBe(false);
  expect(dimAt('+ 1 thought')).toBe(true);
  // A view or a note drawn under the turn changes none of it.
  const note = { role: 'note', content: 'compacted', summary: 'kept 12 messages' };
  expect(chatRows([leadMsg, note] as never, leadOpts()).map(rowText)).toEqual(expect.arrayContaining(['The branch is unclear.', '+ 1 thought']));
});

// ─── The answer to a message steered in mid-turn ─────────────────────────────
// The steer's answer is the LAST text written after the steered-in row and before
// either the turn's answer or the person's next message: it draws at full ink and
// carries `→` in the gutter, under the `❯ ` of the message it answers. The turn's own
// answer keeps its one `ƒ`, and the narration before the steer's answer stays dim.
// The gutter's own `→`: the arrow stands in the two-cell column under the `❯ `, never
// inside a row's text (`▸ read_file → ok`). An answered question's `→` sits in that same
// cell, for the same reason — none of these builds holds a question.
const gutterArrows = (lines: string[]) => lines.filter((l) => l.includes('→') && l.indexOf('→') === l.indexOf('│') + 2);

test('a message steered in mid-turn gets the answer mark on the last text before the turn settles', async () => {
  const { lines, dimAt } = await chatFrame({
    messages: [
      { role: 'user', content: 'прикинь, сколько файлов', midTurn: true },
      {
        role: 'assistant', content: 'Итог',
        parts: [
          { kind: 'tools', runs: [{ name: 'list_dir', outcome: 'ok' }] },
          { kind: 'text', text: 'Смотрю.' },
          { kind: 'tools', runs: [{ name: 'read_file', outcome: 'ok' }] },
          { kind: 'text', text: 'Ответ на вопрос.' },
        ],
      },
    ],
  });
  // The last text of the stretch is the steer's answer: `→` in the gutter, full ink.
  const answer = lines.find((l) => l.includes('Ответ на вопрос.')) ?? '';
  expect(answer).toContain('→ Ответ на вопрос.');
  expect(dimAt('Ответ на вопрос.')).toBe(false);
  // One mark per steer — not a second one on any other row.
  expect(gutterArrows(lines)).toHaveLength(1);
  // The narration before it answers nothing and keeps no mark: it is a step drawn in
  // full like any other, and the calls on either side of it fold on their own.
  const before = lines.find((l) => l.includes('Смотрю.')) ?? '';
  expect(before).not.toContain('→');
  expect(dimAt('Смотрю.')).toBe(false);
  expect(lines.filter((l) => l.includes('+ 1 read'))).toHaveLength(2);
  // The turn's own answer keeps the one `ƒ`.
  const settled = lines.find((l) => l.includes('Итог')) ?? '';
  expect(settled).toMatch(/ƒ Итог/);
  expect(settled).not.toContain('→');
});

test('a steer answered by ending the turn there keeps ƒ and gets no →', async () => {
  const { lines } = await chatFrame({
    messages: [
      { role: 'user', content: 'а что с git?', midTurn: true },
      {
        role: 'assistant', content: 'Три изменённые строки.',
        parts: [{ kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] }],
      },
    ],
  });
  // The text the turn ends on IS the answer: `ƒ`, never `→`.
  const answer = lines.find((l) => l.includes('Три изменённые строки.')) ?? '';
  expect(answer).toMatch(/ƒ Три изменённые строки\./);
  expect(gutterArrows(lines)).toEqual([]);
});

test('a steer answered before the turn settles marks the last text it wrote, one per stretch', async () => {
  // The ruled trade-off: a stretch of narration and calls with no step after it cannot be
  // told from an answer, so its last text is marked like one — and the turn's own answer
  // still keeps `ƒ`, with one `→` for the stretch.
  const { lines } = await chatFrame({
    messages: [
      { role: 'user', content: 'а что с git?', midTurn: true },
      {
        role: 'assistant', content: 'Итог',
        parts: [
          { kind: 'text', text: 'Смотрю.' },
          { kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] },
        ],
      },
    ],
  });
  const marks = gutterArrows(lines);
  expect(marks).toHaveLength(1);
  expect(marks[0]).toContain('Смотрю.');
  const settled = lines.find((l) => l.includes('Итог')) ?? '';
  expect(settled).toMatch(/ƒ Итог/);
});

test('a dim hostAsk row does not join the steer answer', async () => {
  // The host's own ask after a `!!command` is a dim row of the person's side: it ends
  // the stretch the steered-in row opened, so the text after it is not the steer's
  // answer and carries no `→`.
  const { lines } = await chatFrame({
    messages: [
      { role: 'user', content: 'прикинь, сколько файлов', midTurn: true },
      { role: 'user', content: 'The host asks one thing', hostAsk: true },
      {
        role: 'assistant', content: 'Итог',
        parts: [
          { kind: 'tools', runs: [{ name: 'list_dir', outcome: 'ok' }] },
          { kind: 'text', text: 'Ответ хосту.' },
        ],
      },
    ],
  });
  expect(lines.some((l) => l.includes('The host asks one thing'))).toBe(true);
  expect(gutterArrows(lines)).toEqual([]);
});

// ─── A stretch of the work, folded to one line ───────────────────────────────
// Consecutive dim rows — a folded run, a thought, a trail of calls, a console block,
// the gaps between them — are ONE collapsible line: what it counts by kind (opencode's
// grammar), how long its commands took, and the worst state it holds. Any bright row
// ends the stretch before it, and so does a row of the person's: nothing of theirs is
// ever hidden in a fold.
const groupOpts = (folds: { open: boolean; except: Set<string>; settled?: Set<string> } = { open: false, except: new Set() }): RowOpts => ({
  wrap: 60, folds, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: 0, palette: {},
});

test('a stretch of dim rows collapses to one line counting its tools and thoughts', async () => {
  const msg = {
    role: 'assistant', content: 'Done.',
    parts: [
      { kind: 'reasoning', text: 'Read the log first.' },
      { kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] },
      { kind: 'tools', runs: [{ name: 'git_diff', outcome: 'ok' }] },
      { kind: 'reasoning', text: 'The branch is unclear.' },
      { kind: 'tools', runs: [{ name: 'git_log', outcome: 'ok' }] },
    ],
  };
  // Both stretches arrive into the dark first — the latches shut them — and the click
  // then opens the first of them, the order a person sees them in.
  const folds = { open: false, except: new Set<string>(), settled: new Set<string>() };
  const rows = chatRows([msg] as never, groupOpts(folds));
  // One line where the stretch began — opencode's kind order, thought before tool.
  const summary = rows.find((r) => r.group);
  expect(rowText(summary!)).toBe('+ 1 thought, 2 tools');
  // Its members are folded away: no trail's head, no thought's header.
  expect(rows.some((r) => r.meta || r.reasonHeader)).toBe(false);
  const folded = await chatFrame({ messages: [msg] });
  expect(folded.lines.some((l) => l.includes('▸ + 1 thought, 2 tools'))).toBe(true);
  // A click opens it: the same line, now `▾`, over its records — one line per thought
  // and one per call, each opening to its own body.
  const opened = chatRows([msg] as never, groupOpts(toggleFold(folds, 'group:0:reasoning:0')));
  expect(rowText(opened.find((r) => r.group)!)).toBe('+ 1 thought, 2 tools');
  expect(opened.filter((r) => r.record?.kind === 'thought').map(rowText)).toEqual(['thought']);
  expect(opened.filter((r) => r.record?.kind === 'tool').map(rowText)).toEqual(['⌁ git_status · ok', '⌁ git_diff · ok']);
  // The trail heads and the thought headers the records replaced are gone; their bodies
  // are drawn only when a record is opened.
  expect(opened.some((r) => r.meta || r.reasonHeader)).toBe(false);
  const shown = await chatFrame({ messages: [msg], folds: { open: false, except: new Set(['group:0:reasoning:0']) } });
  expect(shown.lines.some((l) => l.includes('▾ + 1 thought, 2 tools'))).toBe(true);
});

test('a bright row ends the group that precedes it and the next dim row starts a new one', () => {
  const reasoned = {
    role: 'assistant', content: 'Итог',
    parts: [{ kind: 'text', text: 'Смотрю.' }, { kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] }],
  };
  const steered = { role: 'user', content: 'а что с git?', midTurn: true };
  // The steer's answer is the lit run: its rows are bright, so the group before it
  // ends there and the calls that came earlier count alone.
  const answered = {
    role: 'assistant', content: 'Итог',
    parts: [{ kind: 'tools', runs: [{ name: 'read_file', outcome: 'ok' }] }, { kind: 'text', text: 'Ответ на вопрос.' }],
  };
  const again = {
    role: 'assistant', content: 'Итог',
    parts: [{ kind: 'text', text: 'Ещё смотрю.' }, { kind: 'tools', runs: [{ name: 'git_log', outcome: 'ok' }, { name: 'git_diff', outcome: 'ok' }] }],
  };
  const rows = chatRows([reasoned, steered, answered, again] as never, groupOpts());
  const text = rows.map(rowText);
  // Three stretches, three summaries — each counting only its own members.
  expect(text.filter((r) => r.startsWith('+ '))).toEqual(['+ 1 tool', '+ 1 read', '+ 2 tools']);
  // The bright rows themselves are never folded away.
  expect(rows.some((r) => r.steerAnswer)).toBe(true);
  expect(text).toContain('Ответ на вопрос.');

  // A change title is bright too, and so are the hunks under it: they split a stretch
  // the same way, and neither the title nor the diff is ever hidden.
  const changed = {
    role: 'assistant', content: '',
    parts: [
      { kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] },
      { kind: 'change', change: { title: 'src/a.ts', diff: '@@ -1,1 +1,1 @@\n-a\n+b', added: 1, removed: 1, hidden: 0 } },
      { kind: 'tools', runs: [{ name: 'git_log', outcome: 'ok' }, { name: 'git_diff', outcome: 'ok' }] },
    ],
  };
  const split = chatRows([changed] as never, groupOpts()).map(rowText);
  const title = split.findIndex((r) => r.startsWith('✎'));
  expect(split[title]).toBe('✎ src/a.ts · +1 −1');
  expect(split.slice(0, title)).toContain('+ 1 tool');
  expect(split.slice(title)).toContain('+ 2 tools');
});

test('the ✎ block draws the same rows for a whole record as for one that holds the cut', () => {
  // A rewrite of every line: 201 diff lines, well past the eighty the chat draws. A
  // record that keeps them all lays out the same row STRINGS as one holding the first
  // eighty — the number gutter is sized by the rows drawn, so its padding cannot move.
  const before = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
  const after = Array.from({ length: 100 }, (_, i) => `new ${i + 1}`).join('\n') + '\n';
  const whole = changeView({ title: 'clone/app.ts', before, after })!;
  const cut: ChangeView = { title: 'clone/app.ts', ...unifiedDiff(before, after) };
  expect(whole.diff.split('\n').length).toBeGreaterThan(CHANGE_DRAW_MAX_LINES);
  expect(cut.diff.split('\n')).toHaveLength(CHANGE_DRAW_MAX_LINES);
  const drawnOf = (change: ChangeView) =>
    chatRows([{ role: 'assistant', content: '', parts: [{ kind: 'change', change }] }] as never, groupOpts()).map(rowText);
  const drawn = drawnOf(whole);
  expect(drawn).toEqual(drawnOf(cut));
  // The rows themselves: seventy-nine diff rows under the title — the hunk header is
  // not a row — and one note counting everything past the eighty drawn lines.
  expect(drawn.some((r) => r.trimEnd().endsWith('-line 1'))).toBe(true);
  expect(drawn.some((r) => r.includes('-line 79'))).toBe(true);
  expect(drawn.some((r) => r.includes('-line 80'))).toBe(false);
  expect(drawn).toContain('… 121 more lines');
});

test('a group with a live item shows a busy line with a spinner while it runs', async () => {
  // A round being written and a command still running: the round stays on the screen
  // as it arrives — the command's own block is what folds, and it says what it is
  // waiting on rather than what it has finished.
  const msg = {
    role: 'assistant', content: '', live: 'щас гляну',
    parts: [{ kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] }],
  };
  const running = {
    role: 'view', content: '',
    views: [{ kind: 'console', data: { command: 'bun test', cwd: '~', text: 'running…' }, phase: 'live', startedAt: 0 }],
  };
  const rows = chatRows([msg, running] as never, { ...groupOpts(), now: 6000 });
  const summary = rows.find((r) => r.group?.busy === true);
  // The wording of what still runs, and no counts: a count of work not yet finished
  // would be a lie.
  expect(rowText(summary!)).toBe('Running command…');
  // The text being typed under it is drawn, never folded away.
  expect(rows.map(rowText)).toContain('щас гляну');
  // On the screen it spins where the fold marker stands — a static label reads as stuck.
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, messages: [msg, running] as never, now: 6000 }), backend);
  expect(backend.lastFrame).toContain('⠋ Running command…');
  expect(backend.lastFrame).toContain('щас гляну');
  expect(backend.lastFrame).not.toContain('⠋ +');
  handle.unmount();
});

test('a thought starts a stretch of its own: two thoughts with calls between are two group lines', () => {
  const msg = {
    role: 'assistant', content: 'Done.',
    parts: [
      { kind: 'reasoning', text: 'Read the log first.' },
      { kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] },
      { kind: 'reasoning', text: 'The branch is unclear.' },
      { kind: 'tools', runs: [{ name: 'git_log', outcome: 'ok' }] },
    ],
  };
  expect(chatRows([msg] as never, groupOpts()).filter((r) => r.group).map(rowText)).toEqual(['+ 1 thought, 1 tool', '+ 1 thought, 1 tool']);
});

test("a step's text ends a stretch: the calls before and after it are two group lines", () => {
  const msg = {
    role: 'assistant', content: 'Done.',
    parts: [
      { kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] },
      { kind: 'text', text: 'Now the log.' },
      { kind: 'tools', runs: [{ name: 'git_log', outcome: 'ok' }] },
    ],
  };
  expect(chatRows([msg] as never, groupOpts()).filter((r) => r.group).map(rowText)).toHaveLength(2);
});

test('an open group has a blank row between consecutive records, and none before the first or after the last', () => {
  const msg = {
    role: 'assistant', content: 'Done.',
    parts: [{ kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }, { name: 'git_diff', outcome: 'ok' }, { name: 'git_log', outcome: 'ok' }] }],
  };
  const g = chatRows([msg] as never, groupOpts()).find((r) => r.group)!;
  const rows = chatRows([msg] as never, groupOpts({ open: false, except: new Set([g.group!.id]) }));
  const at = rows.findIndex((r) => r.group);
  expect(rows.slice(at + 1, at + 6).map((r) => (r.gap ? '' : rowText(r)))).toEqual(['⌁ git_status · ok', '', '⌁ git_diff · ok', '', '⌁ git_log · ok']);
});

test('a blank row stands above the quiet line, never two', () => {
  const kinds = (content: string) => chatRows([{ role: 'assistant', content, duration: 5000 }] as never, groupOpts()).map((r) => (r.meta ? 'meta' : r.gap ? 'gap' : 'row'));
  const k = kinds('Done.');
  expect(k.slice(-2)).toEqual(['gap', 'meta']);
  expect(k.slice(-3, -1)).not.toEqual(['gap', 'gap']);
  const work = { role: 'assistant', content: 'Done.', duration: 5000, parts: [{ kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] }] };
  const w = chatRows([work] as never, groupOpts()).map((r) => (r.meta ? 'meta' : r.gap ? 'gap' : 'row'));
  expect(w.filter((x, i) => x === 'gap' && w[i + 1] === 'gap')).toEqual([]);
  expect(w.at(-1)).toBe('meta');
  expect(w.at(-2)).toBe('gap');
});

test("a group's counts never change with a fold state inside it", () => {
  const msg = {
    role: 'assistant', content: 'Done.',
    parts: [
      { kind: 'reasoning', text: 'Read the log first.' },
      { kind: 'text', text: 'Now the file.' },
      { kind: 'tools', runs: [{ name: 'read_file', outcome: 'ok' }, { name: 'read_file', outcome: 'ok' }] },
    ],
  };
  const labels = (except: string[] = []) => chatRows([msg] as never, groupOpts({ open: false, except: new Set(except) })).filter((r) => r.group).map(rowText);
  // Folded, then with the calls' own fold opened, then with the group opened over it:
  // the same summaries, the same counts. The thought and the step's calls are two
  // stretches: the step's text stands between them.
  expect(labels()).toEqual(['+ 1 thought', '+ 2 reads']);
  expect(labels(['0:tools:0'])).toEqual(['+ 1 thought', '+ 2 reads']);
  expect(labels(['group:0:tools:0', '0:tools:0'])).toEqual(['+ 1 thought', '+ 2 reads']);
});

test('a group counts a run_command as a command, and a finished console block with its time', () => {
  const shell = {
    role: 'assistant', content: 'Done.',
    parts: [{ kind: 'tools', runs: [{ name: 'run_command', outcome: 'ok', write: true }] }],
  };
  expect(rowText(chatRows([shell] as never, groupOpts()).find((r) => r.group)!)).toBe('+ 1 command');
  // A console block is a command too — and the stretch says how long its commands took.
  const block = {
    role: 'view', content: '',
    views: [{ kind: 'console', data: { command: 'bun test', cwd: '~', text: 'ok', exitCode: 0, ms: 8000 }, phase: 'done', startedAt: 0 }],
  };
  expect(rowText(chatRows([block] as never, groupOpts()).find((r) => r.group)!)).toBe('+ 1 command · 8s');
});

test('a group counts a lone read without a plural', () => {
  const msg = { role: 'assistant', content: 'Done.', parts: [{ kind: 'tools', runs: [{ name: 'list_dir', outcome: 'ok' }] }] };
  expect(rowText(chatRows([msg] as never, groupOpts()).find((r) => r.group)!)).toBe('+ 1 read');
});

// Two console blocks of one turn are the stretch the group counts: no `ƒ Ran N
// commands` head stands over them, and the summary carries the failure's `✗`.
test('two console blocks fold into the group, and no Ran head stands over them', async () => {
  const block = (command: string, seq: number, exitCode: number, ms: number) => ({
    role: 'view', content: '',
    views: [{ kind: 'console', seq, turn: 3, phase: 'done', startedAt: 0, data: { command, cwd: '~', text: command, exitCode, ...(exitCode ? { status: `exit ${exitCode}` } : {}), ms } }],
  });
  const blocks = [block('echo one', 1, 0, 800), block('echo two', 2, 1, 400)];
  const rows = chatRows(blocks as never, groupOpts());
  expect(rows.map(rowText)).toEqual(['+ 2 commands · 1s ✗']);
  expect(rows.find((r) => r.group)!.group!.marks).toBe('✗');
  const { lines } = await chatFrame({ messages: blocks });
  expect(lines.filter((l) => /(Ran|Running) \d+ commands/.test(l))).toEqual([]);
  expect(lines.some((l) => /\+ 2 commands .*✗/.test(l))).toBe(true);
});

// The same is true of a command that asked the person something: `‼` is on the
// stretch's own line while it holds that block, so what happened inside it is read
// without opening the stretch at all.
test("a collapsed group's line keeps the `‼` of a command that asked", async () => {
  const interactive = { role: 'view', content: '', views: [{ kind: 'console', data: { command: 'bun test', cwd: '~', text: 'ok', exitCode: 0, ms: 300, interactive: true }, phase: 'done', startedAt: 0 }] };
  const rows = chatRows([interactive] as never, groupOpts());
  expect(rows.map(rowText)).toEqual(['+ 1 command · <1s ‼']);
  expect(rows.find((r) => r.group)!.group!.marks).toBe('‼');
  const { lines } = await chatFrame({ messages: [interactive] });
  expect(lines.some((l) => /▸ \+ 1 command .*‼/.test(l))).toBe(true);
});

// ─── A record: one line per thought, call and console block ──────────────────
// Opening a stretch opens it one level: a thought, a call and a console block are one
// line each (`thought: <title>`, `⌁ <tool> · <status>`, `! <command> · <status>`), and
// each is a fold of its own — a click opens that record's body in place and nothing
// else's. The bodies are the rows the renderer already lays out for those blocks.
const recordMsg = {
  role: 'assistant', content: '',
  parts: [
    { kind: 'reasoning', text: '**Read the log first.**\n\nThe log is long.' },
    { kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }, { name: 'git_diff', outcome: 'ok' }] },
  ],
};
const consoleMsg = {
  role: 'view', content: '',
  views: [{ kind: 'console', data: { command: 'echo "hi"', cwd: '~', text: 'hi', exitCode: 1, ms: 300, status: 'exit 1' }, phase: 'done', startedAt: 0 }],
};
// The stretch the two messages make, and its own id: the fold id of the row it begins
// with (the first thought's header).
const RECORD_GROUP = 'group:0:reasoning:0';
const recordOpts = (except: string[] = []): RowOpts => ({
  wrap: 80, folds: { open: false, except: new Set(except) }, viewLines: 20, notes: 'step', detailsKey: '^o',
  renderers: { console: renderConsole }, now: 0, palette: {},
});
const records = (except: string[] = []) => chatRows([recordMsg, consoleMsg] as never, recordOpts([RECORD_GROUP, ...except]));

test('an open group shows one record line per tool call and per thought', async () => {
  const rows = records();
  // One line each, in the order the work happened; the console's own state stays on
  // its line, and the interactive mark rides the marker the block is drawn with.
  expect(rows.filter((r) => r.record).map((r) => [r.record!.kind, rowText(r)])).toEqual([
    ['thought', 'thought: Read the log first.'],
    ['tool', '⌁ git_status · ok'],
    ['tool', '⌁ git_diff · ok'],
    ['console', '! echo "hi" · ✗ exit 1 · <1s'],
  ]);
  // The bodies are not drawn until a record is opened: no thought text, no output.
  const text = rows.map(rowText);
  expect(text).not.toContain('The log is long.');
  expect(text.some((t) => t.includes('│ hi'))).toBe(false);
  // Each record is a fold line of its own, inside the group's own id.
  for (const row of rows.filter((r) => r.record)) {
    expect(row.foldLine).toBe(true);
    expect(row.fold).toBe(row.record!.id);
    expect(row.record!.id.startsWith(`${RECORD_GROUP}:`)).toBe(true);
  }
  // On screen: the markers say the line opens, and the ink is quiet — the work, not a
  // thing the model said.
  const { lines, dimAt } = await chatFrame({ messages: [recordMsg, consoleMsg], folds: { open: false, except: new Set([RECORD_GROUP]) } });
  expect(lines.some((l) => l.includes('▸ thought: Read the log first.'))).toBe(true);
  expect(lines.some((l) => l.includes('▸ ⌁ git_status · ok'))).toBe(true);
  expect(lines.some((l) => l.includes('▸ ! echo "hi" · ✗ exit 1 · <1s'))).toBe(true);
  expect(lines.some((l) => l.includes('The log is long.'))).toBe(false);
  expect(lines.some((l) => l.includes('│ hi'))).toBe(false);
  expect(dimAt('⌁ git_status')).toBe(true);
  // An interactive block keeps its `‼` on the record's marker.
  const interactive = { role: 'view', content: '', views: [{ kind: 'console', data: { command: 'bun test', cwd: '~', text: 'ok', exitCode: 0, ms: 300, interactive: true }, phase: 'done', startedAt: 0 }] };
  const marked = chatRows([recordMsg, interactive] as never, recordOpts([RECORD_GROUP]));
  expect(rowText(marked.find((r) => r.record?.kind === 'console')!)).toBe('‼ bun test · interactive · ✓ <1s');
  // A body, named by `pagerTitle`: what it is (a pure function — the name a reader
  // of one block titles it with).
  const row = (kind: string) => rows.find((r) => r.record?.kind === kind)!;
  expect(pagerTitle([row('thought')], row('thought').record!.id)).toBe('thought');
  expect(pagerTitle([row('tool')], row('tool').record!.id)).toBe('tool call');
  expect(pagerTitle([row('console')], row('console').record!.id)).toBe('output');
});

test('a record expands to its own body and collapses again', async () => {
  const thoughtId = `${RECORD_GROUP}:1`;
  const toolId = `${RECORD_GROUP}:2`;
  const outputId = `${RECORD_GROUP}:4`;
  // The thought's own body under its line — the calls and the console stay one line each.
  const thoughtOpen = records([thoughtId]);
  expect(thoughtOpen.map(rowText)).toContain('The log is long.');
  expect(thoughtOpen.filter((r) => r.record).map(rowText)).toEqual([
    'thought: Read the log first.', '⌁ git_status · ok', '⌁ git_diff · ok', '! echo "hi" · ✗ exit 1 · <1s',
  ]);
  expect(thoughtOpen.map(rowText).some((t) => t.includes('→ ok'))).toBe(false);
  // On screen the open record is `▾`, and the body sits in the record's own block.
  const shown = await chatFrame({ messages: [recordMsg, consoleMsg], folds: { open: false, except: new Set([RECORD_GROUP, thoughtId]) } });
  expect(shown.lines.some((l) => l.includes('▾ thought: Read the log first.'))).toBe(true);
  expect(shown.lines.some((l) => l.includes('The log is long.'))).toBe(true);
  // A call opens to what it was given and what it answered; the console to its output.
  const toolOpen = records([toolId, outputId]);
  const toolText = toolOpen.map(rowText);
  expect(toolText).toContain('→ ok');
  expect(toolText.some((t) => t.includes('│ hi'))).toBe(true);
  expect(toolText).not.toContain('The log is long.');
  // The click path is the folds' own: the record row carries its id, and the same
  // toggle the chat applies to a click takes the body away again.
  const row = thoughtOpen.find((r) => r.record?.kind === 'thought')!;
  expect(row.fold).toBe(thoughtId);
  const closed = chatRows([recordMsg, consoleMsg] as never, recordOpts());
  expect(closed.map(rowText)).not.toContain('The log is long.');
  // `^o` opens one level at a time: the stretches first — a record a line each — then
  // every record's body, then it closes everything.
  const level1 = nextFoldLevel({ open: false, except: new Set() }, closed);
  expect(level1.open).toBe(true);
  const atLevel1 = chatRows([recordMsg, consoleMsg] as never, { ...recordOpts(), folds: level1 });
  const level2 = nextFoldLevel(level1, atLevel1);
  const atLevel2 = chatRows([recordMsg, consoleMsg] as never, { ...recordOpts(), folds: level2 });
  expect(atLevel2.map(rowText)).toContain('The log is long.');
  expect(atLevel2.map(rowText)).toContain('→ ok');
  expect(nextFoldLevel(level2, atLevel2).open).toBe(false);
});

// A call's record shows what the call answered: `→ <outcome>`, then the result's first
// lines, one terminal row each, the `OK: ` tag dropped, `… +N lines` for the rest.
const resultRows = (detail: string, wrap = 80) => {
  const msg = { role: 'assistant', content: '', parts: [{ kind: 'tools', runs: [{ name: 'read_file', outcome: 'ok', detail }] }] };
  const id = `${RECORD_GROUP.replace('reasoning', 'tools')}:1`;
  const opts = { ...recordOpts(), wrap, folds: { open: false, except: new Set(['group:0:tools:0', id]) } };
  const text = chatRows([msg] as never, opts as never).map(rowText);
  const at = text.indexOf('→ ok');
  return at < 0 ? text : text.slice(at).filter((t) => t !== '');
};

test('a call record shows the first eight result lines and says how many more', () => {
  const lines = Array.from({ length: 11 }, (_, i) => `line ${i + 1}`);
  expect(resultRows(`OK: ${lines.join('\n')}`).slice(0, 10)).toEqual([
    '→ ok', ...lines.slice(0, 8).map((l) => `  ${l}`), '  … +3 lines',
  ]);
});

test('a call record with a short or empty result has no more-lines row', () => {
  expect(resultRows('OK: edited')).toEqual(['→ ok', '  edited']);
  expect(resultRows('')).toEqual(['→ ok']);
  expect(resultRows('a\n\nb\n')).toEqual(['→ ok', '  a', '  b']);
  const eight = Array.from({ length: 8 }, (_, i) => `l${i}`).join('\n');
  expect(resultRows(eight).some((t) => t.includes('…'))).toBe(false);
});

test('each result row is one terminal row, cut to the width', () => {
  const rows = resultRows(`OK: ${'x'.repeat(200)}`, 40);
  expect(rows).toHaveLength(2);
  expect(cellWidth(rows[1]!)).toBeLessThanOrEqual(40);
});

test('a thought says thinking… while it is being written and thought once done', () => {
  const live = (m: object) => chatRows([m] as never, { ...recordOpts(), notes: 'open' } as never).filter((r) => r.reasonHeader).map((r) => r.label);
  expect(live({ role: 'assistant', content: '', reasoning: 'hm' })).toEqual(['thinking…']);
  expect(live({ role: 'assistant', content: 'x', reasoning: 'hm', duration: 900 })).toEqual(['thought']);
  expect(live({ role: 'assistant', content: '', parts: [{ kind: 'reasoning', text: 'hm' }] })).toEqual(['thinking…']);
  // Anything after a single-field thought, in the same message, means it is done.
  expect(live({ role: 'assistant', content: '', reasoning: 'hm', parts: [{ kind: 'tools', runs: [{ name: 'read_file', outcome: 'ok' }] }] })).toEqual(['thought']);
  expect(live({ role: 'assistant', content: '', reasoning: 'hm', parts: [{ kind: 'text', text: 'on it' }] })).toEqual(['thought']);
  // A message the turn has moved on from is done, whichever way its thought was sent.
  const older = chatRows([{ role: 'assistant', content: '', reasoning: 'hm' }, { role: 'user', content: 'next' }] as never, { ...recordOpts(), notes: 'open' } as never);
  expect(older.filter((r) => r.reasonHeader).map((r) => r.label)).toEqual(['thought']);
  expect(live({ role: 'assistant', content: '', duration: 5, parts: [{ kind: 'reasoning', text: 'hm' }] })).toEqual(['thought']);
});

// The title a thought opens with — "**Checking the clock**\n\n…" — names its header, and
// it does so from its first character: the text a title streams in as is never drawn as
// body rows that naming it would then take away. The transcript is anchored at its end,
// so a row that goes back moves every row above it: the count only ever grows.
test('a title streaming in never takes rows back when its closing ** names it', () => {
  const text = '**Checking the clock and comparing it with the log of every file that mentions it**\n\nThe date first.';
  for (const notes of ['open', 'step'] as const) {
    // Everything open (`^o`): the thought draws its body whichever way the notes fold.
    const folds = { open: true, except: new Set<string>(), settled: new Set<string>() };
    const o: RowOpts = { wrap: 40, folds, viewLines: 20, notes, detailsKey: '^o', renderers: {}, now: 0, palette: {} };
    const rowsOf = (m: object) => chatRows([m] as never, o);
    let prev = -1;
    for (let i = 1; i <= text.length; i++) {
      const so = text.slice(0, i);
      const rows = rowsOf({ role: 'assistant', content: '', reasoning: so, parts: [{ kind: 'reasoning', text: so }] });
      if (rows.length < prev) throw new Error(`${notes} lost rows at ${JSON.stringify(so)}: ${prev} → ${rows.length}`);
      prev = rows.length;
    }
    // The thought done — the turn moved on — keeps every row it ended with, under the
    // title its header names it by.
    const settled = rowsOf({ role: 'assistant', content: '', reasoning: text, parts: [{ kind: 'reasoning', text }], duration: 900 });
    expect(settled.length).toBe(prev);
    const head = notes === 'open'
      ? settled.find((r) => r.reasonHeader)?.label
      : rowText(settled.find((r) => r.record?.kind === 'thought')!);
    expect(head).toContain('thought: Checking the clock');
  }
});

// The same thought draws the same rows live and settled, and whichever way the message
// kept it: a reasoning part where the model thought it, or the one `reasoning` field.
test('a reasoning-only message draws the same rows live, settled, and as its field alone', () => {
  const text = '**Checking the clock**\n\nThe date first.\n\nThen compare.';
  const rowsOf = (m: object) => chatRows([m] as never, { wrap: 40, folds: { open: false, except: new Set(), settled: new Set() }, viewLines: 20, notes: 'open', detailsKey: '^o', renderers: {}, now: 0, palette: {} } as never)
    .map((r) => `${rowText(r)}${r.label ? `«${r.label}»` : ''}`);
  const live = { role: 'assistant', content: '', reasoning: text, parts: [{ kind: 'reasoning', text }] };
  const settled = { ...live, duration: 900 };
  const field = { role: 'assistant', content: '', reasoning: text };
  expect(rowsOf(live)).toEqual(['«thinking…: Checking the clock»', 'The date first.', '', 'Then compare.', '']);
  expect(rowsOf(settled).length).toBe(rowsOf(live).length);
  expect(rowsOf(field)).toEqual(rowsOf(live));
  // The title is the header's, not a row of the body.
  expect(rowsOf(live).some((t) => t.includes('**Checking'))).toBe(false);
});

// A command is read by the command it ran — `⌁ run_command · ok` would hide the one fact
// the line exists for — and a write that landed still says so on its record line.
test('a command record line shows the command, and a landed write keeps its ✎', () => {
  const recordOf = (run: Record<string, unknown>) => {
    const msg = { role: 'assistant', content: '', parts: [{ kind: 'tools', runs: [run] }] };
    const group = chatRows([msg] as never, groupOpts()).find((r) => r.group)!;
    const opened = groupOpts({ open: false, except: new Set([group.group!.id]) });
    return chatRows([msg] as never, opened).find((r) => r.record?.kind === 'tool')!;
  };
  expect(rowText(recordOf({ name: 'run_command', args: { command: 'bun test' }, outcome: 'ok' }))).toBe('⌁ bun test · ok');
  const wrote = rowText(recordOf({ name: 'write', args: {}, write: true, outcome: 'applied' }));
  expect(wrote).toContain('applied');
  expect(wrote).toContain('✎');
});

// A command can carry a line break (a short string arg is kept verbatim) and a
// view-less `run_command` is a trail record: its line is still ONE row, or the rows the
// conversation counts and the rows on screen drift apart.
test('a command record line is one row, whatever line breaks the command carried', async () => {
  const msg = { role: 'assistant', content: '', parts: [{ kind: 'tools', runs: [{ name: 'run_command', args: { command: 'cd /tmp\nls' }, outcome: 'declined' }] }] };
  const group = chatRows([msg] as never, groupOpts()).find((r) => r.group)!;
  const opened = groupOpts({ open: false, except: new Set([group.group!.id]) });
  const recordRow = chatRows([msg] as never, opened).find((r) => r.record?.kind === 'tool')!;
  expect(rowText(recordRow)).toBe('⌁ cd /tmp ls · declined ✗');
  expect(rowText(recordRow)).not.toContain('\n');
  const frame = await chatFrame({ messages: [msg], folds: opened.folds });
  expect(frame.lines.filter((l) => l.includes('⌁ cd /tmp'))).toHaveLength(1);
});

test('the chat title that fits by clusters is not cut', async () => {
  // 46 cells by clusters, 106 summed per code point; the title has 72.
  const subject = FAMILY.repeat(15);
  const backend = new TestBackend(80, 12);
  const handle = await render(h(renderChatModal, { ...baseChat, height: 12, subject }), backend);
  const top = backend.lastFrame.split('\n').find((l) => l.includes('Flow Assist')) ?? '';
  expect(top).toContain(`ƒ Flow Assist · ${subject}`);
  expect(top).not.toContain('…');
  handle.unmount();
});

test('the folded tools summary counts cells, not code points', () => {
  const runs = [{ name: `${FAMILY}a`, outcome: 'ok' }, { name: `${FAMILY}b`, outcome: 'ok' }];
  const all = `${FAMILY}a, ${FAMILY}b`;
  expect(toolSummary(runs as never, stringWidth(all))).toBe(all);
  const cut = toolSummary(runs as never, stringWidth(all) - 1);
  expect(cut).toBe(`${FAMILY}a, …`);
});

test('a path cut from the left keeps whole clusters and counts their cells', () => {
  const path = `~/${FAMILY}/${FAMILY}/src`;
  // 13 cells by clusters, 29 code points: it fits and is not cut.
  expect(cutLeft(path, stringWidth(path))).toBe(path);
  const cut = cutLeft(`~/${'✅'.repeat(10)}/src`, 10);
  expect(stringWidth(cut)).toBeLessThanOrEqual(10);
  expect(cut.startsWith('…')).toBe(true);
  expect(cut.endsWith('/src')).toBe(true);
});

test('a change title that fits by clusters is not cut from the left', () => {
  const title = `docs/${FAMILY.repeat(12)}.md`; // 32 cells, 68 code points
  const msg = { role: 'assistant', content: 'Done.', parts: [{ kind: 'change', change: { title, diff: '', added: 1, removed: 0, hidden: 0 } }] };
  // Room for the title and its counts, and far less than its 68 code points.
  const wrap = stringWidth(title) + 14;
  const rows = chatRows([msg] as never, { wrap, folds: { open: true, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: 0, palette: {} }).map(rowText);
  expect(rows.find((r) => r.startsWith('✎'))).toBe(`✎ ${title} · +1 −0`);
});

// ─── Carets by cluster ───────────────────────────────────────────────────────
// The caret stands on a whole cluster, at the column the editor moves it to: a CJK
// character or an emoji before it takes two cells, never one.
type Grid = { width: number; height: number; get(x: number, y: number): { char: string; style: { inverse?: boolean } } };
const caretCell = (backend: TestBackend) => {
  const buf = (backend as unknown as { lastBuffer: Grid }).lastBuffer;
  for (let y = 0; y < buf.height; y++) for (let x = 0; x < buf.width; x++) {
    const c = buf.get(x, y);
    if (c.style.inverse && c.char) return { x, y, char: c.char };
  }
  return null;
};
const fieldColumn = (backend: TestBackend, y: number, text: string) => {
  const line = backend.lastFrame!.split('\n')[y]!;
  return stringWidth(line.slice(0, line.indexOf(text)));
};

test("the chat field's caret stands after a CJK character and an emoji by their cells", async () => {
  const backend = new TestBackend(80, 24);
  // '日' is one UTF-16 unit, '🙂' two: the caret at 3 is right before `a`.
  const handle = await render(h(renderChatModal, { ...baseChat, input: '日🙂ab', cursor: 3 }), backend);
  const at = caretCell(backend)!;
  expect(at.char).toBe('a');
  expect(at.x).toBe(fieldColumn(backend, at.y, '日') + 4);
  handle.unmount();
  // On a cluster of several code points the caret cell is the whole of it.
  const rows = inputVisualRows('日👍🏽x', 1, 40);
  expect(rows[0]).toEqual({ before: '日', caret: '👍🏽', after: 'x', start: 0 });
});

test("the picker's rename field draws its caret on a whole cluster, after a CJK character and an emoji", async () => {
  const backend = new TestBackend(100, 24);
  // The caret at 3 stands on `👍🏽` — an emoji and its skin tone, one cluster.
  const picker = { ...pickerStart(PICKER_ROWS), mode: 'rename' as const, name: '日🙂👍🏽x', nameCaret: 3 };
  const handle = await render(h(renderChatModal, { ...baseChat, width: 100, picker }), backend);
  const at = caretCell(backend)!;
  expect(at.char).toBe('👍🏽');
  expect(at.x).toBe(fieldColumn(backend, at.y, '日') + 4);
  expect(backend.lastFrame).toContain('日🙂👍🏽x');
  handle.unmount();
});

test('a capped string is cut between clusters, never inside one', () => {
  expect(headClusters('ab', 5)).toBe('ab');
  expect(headClusters(`${'a'.repeat(59)}🙂tail`, 60)).toBe(`${'a'.repeat(59)}🙂`);
  expect(headClusters(`${'a'.repeat(59)}${FAMILY}tail`, 60)).toBe(`${'a'.repeat(59)}${FAMILY}`);
});


// The column's measures, as the chat's keys read them.
const room = (over: Record<string, unknown> = {}) => chatRoom({ width: 80, height: 24, input: '', ...over });

test('chatRoom says hidden for a question, a y/n, /context, the pager, the picker and a panel', () => {
  expect(room().hidden).toBe(false);
  expect(room({ pendingConfirm: { name: 'run_command', args: '{}' } }).hidden).toBe(true);
  expect(room({ pendingQuestion: askStart([{ question: 'q?', header: 'h', options: [{ label: 'a', description: 'd' }, { label: 'b', description: 'e' }] }] as never) }).hidden).toBe(true);
  expect(room({ pager: { rows: [], title: 't' } }).hidden).toBe(true);
  expect(room({ watch: { path: ['a'], rows: [], state: '', ended: false, ask: null } }).hidden).toBe(true);
  expect(room({ panel: {} }).hidden).toBe(true);
});

// A watched child (ask-children-spec.md (watching a child)): its rows in the list's place under a
// breadcrumb title, the hint row naming what it does and the keys, and none of the session's
// plan, queue, field or completion.
test('the watch\'s working state line shimmers; an ended state and a stop question keep their plain face', async () => {
  const o: RowOpts = { wrap: 60, folds: { open: false, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: 0, palette: {} };
  const rows = chatRows([], o);
  const draw = async (watch: Record<string, unknown>) => {
    const backend = new TestBackend(100, 24);
    const handle = await render(h(renderChatModal, {
      ...baseChat, width: 100, messages: [],
      watch: { path: ['outer', 'inner'], rows, state: '⚙ read_file(a.ts) · 3s…', ended: false, working: true, ask: null, ...watch },
    } as never), backend);
    const frame = backend.lastFrame ?? '';
    const lines = frame.split('\n');
    const state = String(watch.state ?? '⚙ read_file(a.ts) · 3s…');
    const at = lines.findIndex((r) => r.includes(state));
    const style = at >= 0 ? (backend.lastBuffer!.get(lines[at]!.indexOf(state), at).style as { fg?: string; dim?: boolean }) : null;
    handle.unmount();
    return { frame, style };
  };
  // Working: the state text is drawn through the shimmer, coloured rather than dim.
  const working = await draw({});
  expect(working.frame).toContain('⚙ read_file(a.ts) · 3s…');
  expect(working.style).not.toBeNull();
  expect(working.style!.dim).toBeFalsy();
  // Ended: the plain dim state line.
  const ended = await draw({ ended: true, working: false, state: 'ended: done' });
  expect(ended.frame).toContain('ended: done');
  expect(ended.style!.dim).toBe(true);
  // A stop question takes the line and keeps its own warn face; the state is not drawn.
  const asked = await draw({ ask: 'stop inner? y yes · n no' });
  expect(asked.frame).toContain('stop inner? y yes · n no');
  expect(asked.frame).not.toContain('⚙ read_file(a.ts)');
  const askRow = asked.frame.split('\n').find((r) => r.includes('stop inner?'));
  expect(askRow).toBeTruthy();
});

test('the chat draws a watched child: breadcrumb title, its rows, state and keys in the hint row, no field or plan', async () => {
  const o: RowOpts = { wrap: 60, folds: { open: false, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: 0, palette: {} };
  const rows = chatRows([{ role: 'user', content: 'child task' }, { role: 'assistant', content: 'child words' }], o);
  const draw = async (watch: Record<string, unknown>) => {
    const backend = new TestBackend(100, 24);
    const handle = await render(h(renderChatModal, {
      ...baseChat, width: 100, messages: [{ role: 'user', content: 'session words' }], queued: [{ text: 'queued thing' }], input: 'draft text',
      todo: [{ id: '1', text: 'session plan item', status: 'pending' }],
      watch: { path: ['outer', 'inner'], rows, state: '⚙ read_file(a.ts)', ended: false, ask: null, ...watch },
    } as never), backend);
    const frame = backend.lastFrame ?? '';
    handle.unmount();
    return frame;
  };
  const live = await draw({});
  expect(live).toContain('╭─ ƒ Flow Assist · outer › inner');
  expect(live).toContain('child words');
  expect(live).not.toContain('session words');
  for (const hidden of ['draft text', 'queued thing', 'session plan item', 'history']) expect(live).not.toContain(hidden);
  const hint = live.split('\n').find((l) => l.includes('⚙ read_file(a.ts)'))!;
  expect(hint).toMatch(/⚙ read_file\(a\.ts\)\s+x stop · Esc back/);
  const asking = await draw({ ask: 'stop inner? y yes · n no' });
  expect(asking).toMatch(/stop inner\? y yes · n no\s+x stop · Esc back/);
  expect(asking).not.toContain('⚙ read_file(a.ts)');
  const ended = await draw({ state: 'ended: done', ended: true });
  expect(ended).toMatch(/ended: done\s+Esc back/);
  expect(ended).not.toContain('x stop');
});

// ─── /diff: the panel's rows ──────────────────────────────────────────────────
// The renderer takes what `workingTreeDiff` answered and draws it: a header per
// section, a row per file, and the file's whole hunks while it is open. Every row is
// one terminal line. A relative path repeats across two roots, so the fold and the
// cursor are keyed `diffFileKey(root, path)` and each section folds on its own.

// Draw the panel at the width the chat will hand it, and read back the frame. A
// narrow terminal is a real case — `width`/`wrap` draw the panel at one.
async function diffFrame(props: {
  sections: DiffSection[];
  collapsed: ReadonlySet<string>;
  cursor: DiffCursor | null;
  source?: 'branch-local' | 'committed' | 'worktree' | 'turn';
  reviewed?: ReadonlySet<string>;
  single?: boolean;
  caps?: Record<string, string>;
  palette?: Record<string, string | undefined>;
  width?: number;
  wrap?: number;
  loading?: boolean;
  gitless?: boolean;
  failed?: boolean;
}) {
  const { width, wrap, source, reviewed, single, caps, ...rest } = props;
  const backend = new TestBackend(width ?? 80, 24);
  const handle = await render(h(renderDiffPanel, {
    ...rest,
    cursor: props.cursor,
    source: source ?? 'branch-local',
    reviewed: reviewed ?? new Set<string>(),
    single: single ?? false,
    caps: caps ?? {},
    gitless: props.gitless ?? false,
    failed: props.failed ?? false,
    wrap: wrap ?? 74,
    bg: 'black',
  }), backend);
  const frame = backend.lastFrame ?? '';
  return { frame, handle, backend };
}

test('the diff panel lists a file with its hunks and folds what is collapsed', async () => {
  const section: DiffSection = {
    root: '/r', base: 'main',
    files: [{ status: 'M', path: 'a.txt', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-one\n+two' }],
  };
  const key = diffFileKey('/r', 'a.txt');
  const open = await diffFrame({ sections: [section], collapsed: new Set(), cursor: { fileKey: key, hunk: -1 } });
  // The header counts the section, the row says which file and how much it changed.
  expect(open.frame).toContain('diff · 1 file +1 −1 · vs main');
  expect(open.frame).toContain('▾ M a.txt');
  // The hunks are drawn whole, each row a line of its own with the FILE's number in
  // the gutter; the `@@` row is not drawn — the numbers say what it says, per row.
  expect(open.frame).toContain('-one');
  expect(open.frame).toContain('+two');
  expect(open.frame).toMatch(/1 -one/);
  expect(open.frame).toMatch(/1 \+two/);
  expect(open.frame).not.toContain('@@');
  open.handle.unmount();

  // The count says one file, and files above it.
  const two: DiffSection = {
    ...section,
    files: [section.files[0]!, { status: 'A', path: 'b.txt', added: 2, removed: 0, hunks: '@@ -0,0 +1,2 @@\n+p\n+q' }],
  };
  const plural = await diffFrame({ sections: [two], collapsed: new Set(), cursor: null });
  expect(plural.frame).toContain('diff · 2 files +3 −1 · vs main');
  plural.handle.unmount();

  const folded = await diffFrame({ sections: [section], collapsed: new Set([key]), cursor: { fileKey: key, hunk: -1 } });
  expect(folded.frame).toMatch(/▸ M a\.txt/);
  expect(folded.frame).not.toContain('-one');
  expect(folded.frame).not.toContain('+two');
  folded.handle.unmount();
});

test('the diff panel says the tree is clean when there is nothing to show', async () => {
  const none = await diffFrame({ sections: [], collapsed: new Set(), cursor: null });
  expect(none.frame).toContain('no changes in the working tree');
  none.handle.unmount();

  // A section that holds no files is the same nothing: no header, no rows.
  const empty: DiffSection = { root: '/r', base: 'HEAD', files: [] };
  const blank = await diffFrame({ sections: [empty], collapsed: new Set(), cursor: null });
  expect(blank.frame).toContain('no changes in the working tree');
  expect(blank.frame).not.toContain('diff ·');
  blank.handle.unmount();
});

test('the diff panel distinguishes no repository from a clean tree, and says what a walk does', async () => {
  const none = await diffFrame({ sections: [], collapsed: new Set(), cursor: null, gitless: true });
  expect(none.frame).toContain('not a git repository');
  expect(none.frame).not.toContain('no changes in the working tree');
  none.handle.unmount();

  // git that failed is its own answer: not "not a git repository" — a repository was
  // found — and never "no changes in the working tree", which would be a claim.
  const failed = await diffFrame({ sections: [], collapsed: new Set(), cursor: null, failed: true });
  expect(failed.frame).toContain('git could not read the working tree');
  expect(failed.frame).not.toContain('no changes in the working tree');
  expect(failed.frame).not.toContain('not a git repository');
  failed.handle.unmount();

  const loading = await diffFrame({ sections: [], collapsed: new Set(), cursor: null, loading: true });
  expect(loading.frame).toContain('reading the working tree…');
  loading.handle.unmount();
});

// What one top could not read is still said where other sections draw: a walk that
// silently dropped a broken top would show a partial tree as the whole one.
test('a walk that read only part of the tree says so under the sections', async () => {
  const section: DiffSection = {
    root: '/r', base: 'HEAD',
    files: [{ status: 'M', path: 'a.txt', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-one\n+two' }],
  };
  const drawn = await diffFrame({ sections: [section], collapsed: new Set(), cursor: null, failed: true });
  expect(drawn.frame).toContain('diff · 1 file');
  expect(drawn.frame).toContain('git could not read part of the working tree');
  drawn.handle.unmount();
});

test('a file the panel cannot show says why, in its row and under it when open', async () => {
  const files: FileDiff[] = [
    { status: 'M', path: 'img.png', added: 0, removed: 0, hunks: '', note: 'binary' },
    { status: 'M', path: 'dump.sql', added: 0, removed: 0, hunks: '', note: 'too large' },
  ];
  const section: DiffSection = { root: '/r', base: 'HEAD', files };
  const open = await diffFrame({ sections: [section], collapsed: new Set(), cursor: null });
  expect(open.frame).toMatch(/▾ M img\.png · binary, not shown/);
  expect(open.frame).toMatch(/▾ M dump\.sql · too large, not shown/);
  // Open, the reason is the file's one line in place of hunks.
  expect(open.frame).toContain('binary — not shown');
  expect(open.frame).toContain('too large — not shown');
  open.handle.unmount();

  // Folded, the row is all there is to say.
  const folded = await diffFrame({ sections: [section], collapsed: new Set([diffFileKey('/r', 'img.png')]), cursor: null });
  expect(folded.frame).toMatch(/▸ M img\.png · binary, not shown/);
  expect(folded.frame).not.toContain('binary — not shown');
  folded.handle.unmount();
});

test('two sections keep their own header, totals and fold', async () => {
  const sections: DiffSection[] = [
    {
      root: '/a', base: 'main',
      files: [{ status: 'M', path: 'a.txt', added: 2, removed: 1, hunks: '@@ -1 +1 @@\n-x\n+y\n+z' }],
    },
    {
      root: '/b', base: 'main',
      files: [{ status: 'A', path: 'a.txt', added: 3, removed: 0, hunks: '@@ -0,0 +1,3 @@\n+p\n+q\n+r' }],
    },
  ];
  const folded = await diffFrame({ sections, collapsed: new Set([diffFileKey('/a', 'a.txt')]), cursor: null });
  // Each section sums its own files, under its own header.
  expect(folded.frame).toContain('diff · 1 file +2 −1 · vs main');
  expect(folded.frame).toContain('diff · 1 file +3 −0 · vs main');
  // The same relative path is two rows, and folding one leaves the other open.
  expect(folded.frame).toMatch(/▸ M a\.txt/);
  expect(folded.frame).toMatch(/▾ A a\.txt/);
  expect(folded.frame).not.toContain('-x');
  expect(folded.frame).toContain('+p');
  folded.handle.unmount();
});

test('a file row says what it changed, in the palette the chat hands over', async () => {
  // The counts are `fileDiffCounts`', the same wording the chat's `✎` line uses.
  expect(fileDiffCounts({ added: 12, removed: 3 })).toBe('· +12 −3');
  expect(fileDiffCounts({ added: 0, removed: 0, note: 'binary' })).toBe('· binary, not shown');
  expect(fileDiffCounts({ added: 0, removed: 0, note: 'too large' })).toBe('· too large, not shown');

  const section: DiffSection = {
    root: '/r', base: 'HEAD',
    files: [{ status: 'M', path: 'src/app.ts', added: 12, removed: 3, hunks: '@@ -1,3 +1,12 @@\n-gone\n+here' }],
  };
  const drawn = await diffFrame({
    sections: [section], collapsed: new Set(), cursor: { fileKey: diffFileKey('/r', 'src/app.ts'), hunk: -1 },
    palette: { accent: 'cyan', add: 'green', del: 'red', addBg: '#003b00', delBg: '#3b0000' },
  });
  expect(drawn.frame).toContain('· +12 −3');
  const rows = drawn.frame.split('\n');
  const rowOf = (text: string) => {
    const y = rows.findIndex((r) => r.includes(text));
    expect(y).toBeGreaterThanOrEqual(0);
    return y;
  };
  const fgAt = (text: string) => drawn.backend.lastBuffer!.get(rows[rowOf(text)]!.indexOf(text), rowOf(text)).style.fg;
  // The cursor's file is the lit one — its path in the accent — and a hunk row takes
  // the palette's `add` for what came in, `del` for what went out: a deletion is not
  // what waits on the person.
  expect(fgAt('src/app.ts')).toBe('cyan');
  expect(fgAt('+here')).toBe('green');
  expect(fgAt('-gone')).toBe('red');
  // The line number is chrome: a drag over the row copies the code and not the gutter.
  const y = rowOf('-gone');
  const drag = drawn.handle.select({ x: 2, y }, { x: 30, y });
  expect(drag).not.toContain('1');
  expect(drag).toContain('-gone');
  drawn.handle.unmount();
});

// The band is the palette's and covers the code area only: the line-number gutter keeps
// the panel's own ground, the band runs past the end of the text to the panel's right
// edge — and a drag over the row still copies the code alone.
test('a diff row wears the palette band across the code area, never over the gutter', async () => {
  const section: DiffSection = {
    root: '/r', base: 'HEAD',
    files: [{ status: 'M', path: 'a.txt', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-one\n+two' }],
  };
  const drawn = await diffFrame({
    sections: [section], collapsed: new Set(), cursor: null,
    palette: { bg: 'black', add: 'green', del: 'red', addBg: '#003b00', delBg: '#3b0000' },
  });
  const rows = drawn.frame.split('\n');
  const y = rows.findIndex((r) => r.includes('-one'));
  const x = rows[y]!.indexOf('-one');
  const at = (col: number) => drawn.backend.lastBuffer!.get(col, y).style;
  expect(at(x).bg).toBe('#3b0000');
  expect(at(x + 20).bg).toBe('#3b0000'); // well past the text
  expect(at(2).bg).toBe('black');        // the file's line number keeps the panel's ground
  const drag = drawn.handle.select({ x: 2, y }, { x: 60, y });
  expect(drag).toContain('-one');
  expect(drag).not.toContain('1');
  drawn.handle.unmount();
});

// Review Focus: the band is width-relative — on a narrow panel it still covers the
// code area alone, and the number beside the code still keeps the panel's ground.
test('on a narrow panel the band still covers the code area alone', async () => {
  const section: DiffSection = {
    root: '/r', base: 'HEAD',
    files: [{ status: 'M', path: 'a-file.txt', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-one removed line\n+two' }],
  };
  const drawn = await diffFrame({
    sections: [section], collapsed: new Set(), cursor: null,
    palette: { bg: 'black', add: 'green', del: 'red', addBg: '#003b00', delBg: '#3b0000' },
    width: 40, wrap: 34,
  });
  const rows = drawn.frame.split('\n');
  const y = rows.findIndex((r) => r.includes('-one'));
  expect(y).toBeGreaterThanOrEqual(0);
  const x = rows[y]!.indexOf('-one');
  const at = (col: number) => drawn.backend.lastBuffer!.get(col, y).style;
  expect(at(x).bg).toBe('#3b0000');   // under the code
  expect(at(x + 6).bg).toBe('#3b0000');
  expect(at(x - 1).bg).toBe('black'); // the number beside it keeps the panel's ground
  drawn.handle.unmount();
});

test('a hunk longer than the chat\'s 80-line cap is drawn whole', async () => {
  // `unifiedDiff`'s 80 lines are the in-chat `✎` block's cap; the panel is a reader and
  // draws every row the section holds, however tall.
  const added = Array.from({ length: 100 }, (_, i) => `+line ${i + 1}`).join('\n');
  const section: DiffSection = {
    root: '/r', base: 'HEAD',
    files: [{ status: 'M', path: 'big.txt', added: 100, removed: 0, hunks: `@@ -0,0 +1,100 @@\n${added}` }],
  };
  const backend = new TestBackend(80, 130);
  const handle = await render(h(renderDiffPanel, { sections: [section], collapsed: new Set<string>(), cursor: null, source: 'branch-local' as const, reviewed: new Set<string>(), single: false, caps: {}, wrap: 74, gitless: false, failed: false, bg: 'black' }), backend);
  const frame = backend.lastFrame ?? '';
  // Every added line is a row of its own: the last one is drawn and nothing is counted
  // away, which a cap on the rows would do.
  expect(frame.split('\n').filter((l) => /\+line \d+/.test(l))).toHaveLength(100);
  expect(frame).toContain('+line 100');
  expect(frame).not.toMatch(/… \d+/);
  handle.unmount();
});

test('the cursor file\'s row is drawn inverse, and a reader without colour still sees it', async () => {
  const section: DiffSection = {
    root: '/r', base: 'HEAD',
    files: [
      { status: 'M', path: 'a.txt', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-one\n+two' },
      { status: 'A', path: 'b.txt', added: 1, removed: 0, hunks: '@@ -0,0 +1 @@\n+new' },
    ],
  };
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderDiffPanel, { sections: [section], collapsed: new Set<string>(), cursor: { fileKey: diffFileKey('/r', 'b.txt'), hunk: -1 }, source: 'branch-local' as const, reviewed: new Set<string>(), single: false, caps: {}, wrap: 74, gitless: false, failed: false, bg: 'black' }), backend);
  const lines = (backend.lastFrame ?? '').split('\n');
  const y = (t: string) => {
    const at = lines.findIndex((l) => l.includes(t));
    expect(at).toBeGreaterThanOrEqual(0);
    return at;
  };
  const grid = (backend as unknown as { lastBuffer: Grid }).lastBuffer;
  const inverseAt = (text: string) => grid.get(lines[y(text)]!.indexOf(text), y(text)).style.inverse === true;
  expect(inverseAt('b.txt')).toBe(true);
  expect(inverseAt('a.txt')).toBe(false);
  handle.unmount();
});

test('the file row\'s lead and counts are chrome: a drag takes the path, and the hunks still copy', async () => {
  const section: DiffSection = {
    root: '/r', base: 'HEAD',
    files: [{ status: 'M', path: 'a.txt', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-one\n+two' }],
  };
  const drawn = await diffFrame({ sections: [section], collapsed: new Set(), cursor: null });
  const lines = drawn.frame.split('\n');
  const at = lines.findIndex((l) => l.includes('▾ M a.txt'));
  expect(at).toBeGreaterThanOrEqual(0);
  const lead = lines[at]!.indexOf('▾ M a.txt');
  // A drag that starts on `▾ M` and runs past the counts brings the path and nothing of
  // the chrome around it — the same rule the chat's own rows keep.
  const row = drawn.handle.select({ x: lead, y: at }, { x: lead + 16, y: at }).trim();
  expect(row).toBe('a.txt');
  // The hunks are the thing a reader copies, and they stay selectable.
  const hunk = lines.findIndex((l) => l.includes('+two'));
  expect(drawn.handle.select({ x: 2, y: hunk }, { x: 20, y: hunk })).toContain('+two');
  drawn.handle.unmount();
});

test('a panel with nothing to show yet says a walk is running, not that the tree is clean', async () => {
  const walking = await diffFrame({ sections: [], collapsed: new Set(), cursor: null, loading: true });
  expect(walking.frame).toContain('reading the working tree…');
  expect(walking.frame).not.toContain('no changes');
  walking.handle.unmount();
});

// ─── /diff: the split ─────────────────────────────────────────────────────────
// Wide enough for two halves, the panel stands beside the conversation and the field
// strip runs below both; narrower, the panel is the column's last block, under the
// field. The panel's rows and its ↑/↓ order come from ONE walk (`diffPanelBody`), which
// is what keeps a drawn row and the cursor's index from disagreeing.
const splitSections: DiffSection[] = [{
  root: '/r', base: 'HEAD',
  files: [{ status: 'M', path: 'a.txt', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-one\n+two' }],
}];
const splitPanel = {
  sections: splitSections,
  collapsed: new Set<string>(),
  cursor: { fileKey: diffFileKey('/r', 'a.txt'), hunk: -1 } as DiffCursor | null,
  source: 'branch-local' as const,
  reviewed: new Set<string>(),
  single: false,
  caps: {},
  gitless: false,
  failed: false,
};

test('the panel stands beside the conversation in a wide chat', async () => {
  const wide = new TestBackend(160, 40);
  const w = await render(h(renderChatModal, { ...baseChat, width: 160, height: 40, messages: [{ role: 'user', content: 'hello' }], diffPanel: splitPanel, contextBadge: 'ctx 12%' }), wide);
  const lines = (wide.lastFrame ?? '').split('\n');
  const row = (t: string) => {
    const y = lines.findIndex((l) => l.includes(t));
    expect(y).toBeGreaterThanOrEqual(0);
    return { y, x: lines[y]!.indexOf(t) };
  };
  const header = row('diff · 1 file');
  // A column of its own, right of the conversation's text, with the hunks as rows.
  expect(header.x).toBeGreaterThan(60);
  expect(row('❯ hello').x).toBeLessThan(40);
  expect(lines.filter((l) => l.includes('+two'))).toHaveLength(1);
  // The field keeps its place below both halves: the strip runs full width under them —
  // its hint crosses the split's width — and its rows start under the panel's bottom.
  expect(row('⏎ send').y).toBeGreaterThan(header.y);
  const bottom = lines.findIndex((l, i) => i >= header.y && l.includes('╰'));
  expect(bottom).toBeGreaterThan(header.y);
  expect(row('⏎ send').y).toBeGreaterThan(bottom);
  const hint = row('ctx');
  expect(hint.x).toBeGreaterThan(header.x);
  w.unmount();
});

test('the panel is the column\'s last block under the field in a narrow chat', async () => {
  // Two halves would leave each less than the panel's least: one column, and the panel
  // is its last block — below the field, never beside it.
  const narrow = new TestBackend(80, 24);
  const n = await render(h(renderChatModal, { ...baseChat, diffPanel: splitPanel }), narrow);
  const nlines = (narrow.lastFrame ?? '').split('\n');
  const nheader = nlines.findIndex((l) => l.includes('diff · 1 file'));
  expect(nheader).toBeGreaterThan(nlines.findIndex((l) => l.includes('⏎ send')));
  expect(nlines[nheader]!).not.toContain('❯');
  // The panel is the column's last block: its bottom border closes the frame, and nothing
  // of the chat — the field's row, the person's message, its own header — is drawn under it.
  const bottom = nlines.findIndex((l, i) => i >= nheader && l.includes('╰'));
  expect(bottom).toBeGreaterThan(nheader);
  expect(nlines.slice(bottom + 1).every((l) => !/⏎ send|❯|diff ·/.test(l))).toBe(true);
  n.unmount();
});

test('a chat with no panel draws the same with or without the prop', async () => {
  const draw = async (extra: Record<string, unknown>) => {
    const backend = new TestBackend(100, 28);
    const handle = await render(h(renderChatModal, {
      ...baseChat, width: 100, height: 28, messages: [{ role: 'user', content: 'hello' }],
      todo: [{ id: 't1', text: 'a step', status: 'pending' }], ...extra,
    }), backend);
    const frame = backend.lastFrame ?? '';
    handle.unmount();
    return frame;
  };
  expect(await draw({ diffPanel: null })).toBe(await draw({}));
});

test('the body is one walk: the files ↑/↓ move among, in the drawn order, and the cursor row', () => {
  const sections: DiffSection[] = [{
    ...splitSections[0]!,
    files: [
      splitSections[0]!.files[0]!,
      { status: 'A', path: 'b.txt', added: 1, removed: 0, hunks: '@@ -0,0 +1 @@\n+new' },
    ],
  }];
  const a = diffFileKey('/r', 'a.txt');
  const b = diffFileKey('/r', 'b.txt');
  expect(diffPanelFileKeys(sections)).toEqual([a, b]);
  const items = diffPanelItems(sections, new Set([a]));
  // The header is the first row; with the first file folded the second sits under it.
  const body = diffPanelBody({ sections, collapsed: new Set([a]), cursor: { fileKey: b, hunk: -1 }, items, wrap: 40, gitless: false, failed: false, source: 'branch-local', reviewed: new Set<string>(), single: false, caps: {} });
  expect(body.cursorRow).toBe(2);
  // Every file is expanded by default: the folded one stops at its row, the other
  // draws its hunks under it.
  expect(body.rows.map((r) => (r as { key: string | null }).key)).toEqual(['s0', 'f0-0', 'f0-1', 'h0-1-0']);
  expect(body.itemRows).toEqual([1, 2, 3]);
  // A refresh that finds no such file: nothing to scroll to, the rows still drawn.
  const gone = diffPanelBody({ sections, collapsed: new Set([a]), cursor: { fileKey: 'missing', hunk: -1 }, items, wrap: 40, gitless: false, failed: false, source: 'branch-local', reviewed: new Set<string>(), single: false, caps: {} });
  expect(gone.cursorRow).toBe(-1);
  expect(gone.rows).toHaveLength(4);
});

// ─── /diff: the walk's items and the moves ────────────────────────────────────
// The cursor rests on a row of interest — a file's own row or a hunk's first row —
// and `diffPanelItems` lists those rows in the drawn order. The moves walk one kind
// of row over it: file rows (↑/↓) or hunk starts (] [), each clamped at the ends.
const walkSections: DiffSection[] = [{
  root: '/r', base: 'HEAD',
  files: [
    { status: 'M', path: 'a.txt', added: 3, removed: 2, hunks: '@@ -1,2 +1,3 @@\n-x\n+y\n+z\n@@ -20,2 +21,2 @@\n-p\n+q' },
    { status: 'A', path: 'b.txt', added: 1, removed: 0, hunks: '@@ -0,0 +1 @@\n+new' },
  ],
}];
const aFile: DiffCursor = { fileKey: diffFileKey('/r', 'a.txt'), hunk: -1 };
const aHunk0: DiffCursor = { fileKey: aFile.fileKey, hunk: 0 };
const aHunk1: DiffCursor = { fileKey: aFile.fileKey, hunk: 1 };
const bFile: DiffCursor = { fileKey: diffFileKey('/r', 'b.txt'), hunk: -1 };
const bHunk0: DiffCursor = { fileKey: bFile.fileKey, hunk: 0 };

test('diffPanelItems walks file rows and hunk starts in drawn order', () => {
  // Two files — the first with two hunks, the second folded by key. The fold is what
  // takes the second file's hunks out of the walk: its row is all it offers.
  expect(diffPanelItems(walkSections, new Set([bFile.fileKey]))).toEqual([aFile, aHunk0, aHunk1, bFile]);
  expect(diffPanelItems(walkSections, new Set())).toEqual([aFile, aHunk0, aHunk1, bFile, bHunk0]);
  // A file with a note has no hunk rows under it, so its row is all it offers too.
  const noted: DiffSection[] = [{ root: '/r', base: 'HEAD', files: [{ status: 'M', path: 'img.png', added: 0, removed: 0, hunks: '', note: 'binary' }] }];
  expect(diffPanelItems(noted, new Set())).toEqual([{ fileKey: diffFileKey('/r', 'img.png'), hunk: -1 }]);
  // A file keyed by something other than its drawn path keys its row by that.
  const keyed: DiffSection[] = [{ root: '/r', base: 'HEAD', files: [{ ...noted[0]!.files[0]!, path: 'draft.md', key: 'notes.md' }] }];
  expect(diffPanelItems(keyed, new Set())).toEqual([{ fileKey: diffFileKey('/r', 'notes.md'), hunk: -1 }]);
});

test('diffFileMove walks file rows and clamps at the ends', () => {
  const items = diffPanelItems(walkSections, new Set());
  // From no cursor at all, the direction picks the end to start from.
  expect(diffFileMove(items, null, 1)).toEqual(aFile);
  expect(diffFileMove(items, null, -1)).toEqual(bFile);
  expect(diffFileMove(items, aFile, 1)).toEqual(bFile);
  expect(diffFileMove(items, bFile, -1)).toEqual(aFile);
  // At either end a move past the end stays put: the walk never wraps or falls off.
  expect(diffFileMove(items, aFile, -1)).toEqual(aFile);
  expect(diffFileMove(items, bFile, 1)).toEqual(bFile);
  // From a hunk's row the next file row below is the next file's own row.
  expect(diffFileMove(items, aHunk1, 1)).toEqual(bFile);
});

test('diffHunkMove walks hunk starts across files', () => {
  const items = diffPanelItems(walkSections, new Set());
  // From a file's own row a hunk move lands on that file's first hunk…
  expect(diffHunkMove(items, aFile, 1)).toEqual(aHunk0);
  // …and from its last hunk on the next file's first hunk: hunk starts cross files.
  expect(diffHunkMove(items, aHunk1, 1)).toEqual(bHunk0);
  expect(diffHunkMove(items, bHunk0, -1)).toEqual(aHunk1);
  // The last hunk start of the walk is its end: one more step stays put.
  expect(diffHunkMove(items, bHunk0, 1)).toEqual(bHunk0);
  // With every file folded there is no hunk start at all — the cursor is unchanged.
  const folded = diffPanelItems(walkSections, new Set([aFile.fileKey, bFile.fileKey]));
  expect(diffHunkMove(folded, bHunk0, 1)).toEqual(bHunk0);
  expect(diffHunkMove(folded, null, -1)).toBeNull();
});

test('diffFirstItem and diffLastItem are the ends of the list', () => {
  const items = diffPanelItems(walkSections, new Set());
  expect(diffFirstItem(items)).toEqual(items[0]!);
  expect(diffLastItem(items)).toEqual(items[items.length - 1]!);
  expect(diffFirstItem([])).toBeNull();
  expect(diffLastItem([])).toBeNull();
});

// ─── /diff: the panel draws the walk ─────────────────────────────────────────
// The body stays ONE walk: `itemRows[i]` is the drawn row of `items[i]`, so the row
// and the key a press moves to cannot disagree. The cursor row is lit and inverted
// wherever it rests, and every hint glyph is a cap the chat handed over.

test("the body's rows and items agree", () => {
  // Two files — the first with two hunks (three rows, then two), the second folded.
  // The fold takes its hunks out of the DRAWN rows, so even an item naming one of
  // them answers -1.
  const items = [...diffPanelItems(walkSections, new Set([bFile.fileKey])), bHunk0];
  const body = diffPanelBody({ sections: walkSections, collapsed: new Set([bFile.fileKey]), cursor: null, items, wrap: 40, gitless: false, failed: false, source: 'branch-local', reviewed: new Set<string>(), single: false, caps: {} });
  // The rows: the section's header (0), a.txt's row (1), its hunk 0's three rows
  // (2–4), its hunk 1's two (5–6), b.txt's row (7). Each item rests where its row of
  // interest starts — a file's own row, a hunk's first row.
  expect(body.itemRows).toEqual([1, 2, 5, 7, -1]);
  expect((body.rows[2] as { key: string | null }).key).toBe('h0-0-0');
  expect((body.rows[5] as { key: string | null }).key).toBe('h0-0-3');

  // A file keyed by something other than its drawn path keys its rows the way the
  // items, the fold set and `diffPanelFileKeys` do — one key for all of them.
  const keyed: DiffSection[] = [{ root: '/r', base: 'main', files: [{ status: 'M', path: 'draft.md', key: 'notes.md', added: 1, removed: 0, hunks: '@@ -1 +1 @@\n-a\n+b' }] }];
  const noteKey = diffFileKey('/r', 'notes.md');
  expect(diffPanelFileKeys(keyed)).toEqual([noteKey]);
  const on = diffPanelBody({ sections: keyed, collapsed: new Set(), cursor: { fileKey: noteKey, hunk: -1 }, items: diffPanelItems(keyed, new Set()), wrap: 40, gitless: false, failed: false, source: 'branch-local', reviewed: new Set<string>(), single: false, caps: {} });
  expect(on.cursorRow).toBe(1);
  expect(on.itemRows).toEqual([1, 2]);
});

test('the cursor row is lit wherever it rests', async () => {
  const section: DiffSection = {
    root: '/r', base: 'main',
    files: [{ status: 'M', path: 'a.txt', added: 3, removed: 2, hunks: '@@ -1,2 +1,3 @@\n-x\n+y\n+z\n@@ -20,2 +21,2 @@\n-p\n+q' }],
  };
  const litAt = (drawn: { frame: string; backend: TestBackend }, text: string) => {
    const rows = drawn.frame.split('\n');
    const y = rows.findIndex((r) => r.includes(text));
    expect(y).toBeGreaterThanOrEqual(0);
    const style = drawn.backend.lastBuffer!.get(rows[y]!.indexOf(text), y).style;
    return style.inverse === true && style.fg === 'cyan';
  };
  // A hunk cursor lights that hunk's FIRST row — and no other row of the file.
  const onHunk = await diffFrame({ sections: [section], collapsed: new Set(), cursor: { fileKey: diffFileKey('/r', 'a.txt'), hunk: 1 }, palette: { accent: 'cyan' } });
  expect(litAt(onHunk, '-p')).toBe(true);
  expect(litAt(onHunk, '+q')).toBe(false); // the rest of the hunk follows, unmarked
  expect(litAt(onHunk, '-x')).toBe(false); // the first hunk's rows are not it
  expect(litAt(onHunk, 'a.txt')).toBe(false);
  onHunk.handle.unmount();
  // A file cursor lights the file's own row, and no hunk under it.
  const onFile = await diffFrame({ sections: [section], collapsed: new Set(), cursor: { fileKey: diffFileKey('/r', 'a.txt'), hunk: -1 }, palette: { accent: 'cyan' } });
  expect(litAt(onFile, 'a.txt')).toBe(true);
  expect(litAt(onFile, '-x')).toBe(false);
  onFile.handle.unmount();
});

test('the source tail names what is compared', async () => {
  // A base that is NOT `HEAD`: an answer of `vs HEAD` while `base` says `main` is the
  // bug this pins.
  const section: DiffSection = {
    root: '/r', base: 'main',
    files: [{ status: 'M', path: 'a.txt', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-one\n+two' }],
  };
  const tail = async (source: 'branch-local' | 'committed' | 'worktree' | 'turn') => {
    const drawn = await diffFrame({ sections: [section], collapsed: new Set(), cursor: null, source });
    const frame = drawn.frame;
    drawn.handle.unmount();
    return frame;
  };
  expect(await tail('branch-local')).toContain('diff · 1 file +1 −1 · vs main');
  expect(await tail('committed')).toContain('diff · 1 file +1 −1 · vs main — committed only');
  expect(await tail('worktree')).toContain('diff · 1 file +1 −1 · vs HEAD — working tree only');
  expect(await tail('turn')).toContain('diff · 1 file +1 −1 · last turn');
  // The tail names the base it actually compares against — never a `HEAD` nobody chose.
  expect(await tail('branch-local')).not.toContain('vs HEAD');
});

test('a reported change is drawn like the chat draws it', async () => {
  const tree: DiffSection = {
    root: '/r', base: 'main',
    files: [{ status: 'M', path: 'a.txt', added: 1, removed: 0, hunks: '@@ -1 +1 @@\n-one\n+one more' }],
  };
  const reported: DiffSection = {
    root: '', base: '', kind: 'reported',
    files: [{ status: 'M', path: 'ABC-1 · description', key: '\u00000', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-a\n+b' }],
  };
  const drawn = await diffFrame({ sections: [tree, reported], collapsed: new Set(), cursor: null, source: 'turn' });
  const rows = drawn.frame.split('\n');
  // The group's own dim header, and its rows — no status letter, the counts after
  // the title with the break the title cannot be read into (a title holds `·`).
  expect(drawn.frame).toContain('changes that are not files');
  expect(drawn.frame).toContain('· ABC-1 · description  +1 −1');
  // Its hunks draw under it as any file's — the file's numbers in the gutter.
  expect(drawn.frame).toMatch(/1 -a/);
  expect(drawn.frame).toMatch(/1 \+b/);
  // And the group stands after the tree sections.
  expect(rows.findIndex((l) => l.includes('changes that are not files')))
    .toBeGreaterThan(rows.findIndex((l) => l.includes('a.txt')));
  drawn.handle.unmount();
});

// Review Focus: the reviewed mark is drawn in the row's LEAD, exactly — the fold
// glyph, the `✓`, the status, the path for a tree file; `· ` then the `✓` for a
// reported change. The literals pin the order and the spaces, whatever the status.
test('a reviewed row draws its ✓ in the lead — exactly, whatever the status', async () => {
  const section: DiffSection = {
    root: '/r', base: 'main',
    files: [
      { status: 'M', path: 'm.txt', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-one\n+two' },
      { status: 'A', path: 'a.txt', added: 1, removed: 0, hunks: '@@ -0,0 +1 @@\n+new' },
      { status: 'D', path: 'd.txt', added: 0, removed: 1, hunks: '@@ -1 +0,0 @@\n-gone' },
    ],
  };
  const reported: DiffSection = {
    root: '', base: '', kind: 'reported',
    files: [{ status: 'M', path: 'ABC-1 · description', key: '\u00000', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-a\n+b' }],
  };
  const keys = section.files.map((f) => diffFileKey('/r', f.path));
  const reviewed = new Set([...keys, diffFileKey('', '\u00000')]);
  const drawn = await diffFrame({ sections: [section, reported], collapsed: new Set(), cursor: null, source: 'turn', reviewed });
  const rows = drawn.frame.split('\n');
  const rowOf = (text: string) => {
    const y = rows.findIndex((r) => r.includes(text));
    expect(y).toBeGreaterThanOrEqual(0);
    return rows[y]!;
  };
  // A tree file: the lead alone — `▾ ✓ M ` / `▾ ✓ A ` / `▾ ✓ D ` — then the path
  // and the counts, with the spaces exactly as a reader sees them.
  expect(rowOf('m.txt')).toContain('▾ ✓ M m.txt · +1 −1');
  expect(rowOf('a.txt')).toContain('▾ ✓ A a.txt · +1 −0');
  expect(rowOf('d.txt')).toContain('▾ ✓ D d.txt · +0 −1');
  // A reported change draws `· ✓ ` before its title — the marker, the mark, and no
  // status letter.
  expect(rowOf('ABC-1 · description')).toContain('· ✓ ABC-1 · description  +1 −1');
  drawn.handle.unmount();

  // Unmarked, the same rows carry no `✓` at all — and the lead still reads whole
  // (`▾ M a.txt`), so the mark can never be mistaken for the status.
  const bare = await diffFrame({ sections: [section, reported], collapsed: new Set(), cursor: null, source: 'turn' });
  expect(bare.frame).toContain('▾ M m.txt · +1 −1');
  expect(bare.frame).toContain('· ABC-1 · description  +1 −1');
  expect(bare.frame).not.toContain('✓');
  bare.handle.unmount();
});

test('single shows one file and counts its place', async () => {
  const files: FileDiff[] = Array.from({ length: 7 }, (_, i) => ({
    status: 'M' as const, path: `f${i + 1}.txt`, added: 1, removed: 0, hunks: '@@ -1 +1 @@\n-a\n+b',
  }));
  const section: DiffSection = { root: '/r', base: 'main', files };
  const drawn = await diffFrame({ sections: [section], collapsed: new Set(), cursor: { fileKey: diffFileKey('/r', 'f3.txt'), hunk: -1 }, single: true });
  const frame = drawn.frame;
  // The header counts the shown file's place in the walk over the file rows.
  expect(frame).toContain('diff · 3 of 7 · vs main');
  expect(frame).toContain('f3.txt');
  // One file — the cursor's — where the whole list drew seven.
  for (const n of [1, 2, 4, 5, 6, 7]) expect(frame).not.toContain(`f${n}.txt`);
  drawn.handle.unmount();
});

test('the hint row carries the caps', async () => {
  const section: DiffSection = {
    root: '/r', base: 'main',
    files: [{ status: 'M', path: 'a.txt', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-one\n+two' }],
  };
  const drawn = await diffFrame({
    sections: [section], collapsed: new Set(), cursor: null,
    // The shape the chat hands over: every action's own cap — `diffClose`'s `q` among
    // them — and the fixed `escape` beside them.
    caps: { diffPrevFile: '↑', diffNextFile: '↓', diffHelp: '?', diffClose: 'q', escape: 'Esc' },
  });
  // Every glyph is a cap the chat handed over, every label a plain word. The close is
  // the FIXED key's (`esc close`, as the design draws it); the action's binding keeps
  // working but is not what this row names.
  expect(drawn.frame).toContain('↑↓ file');
  expect(drawn.frame).toContain('? keys');
  expect(drawn.frame.toLowerCase()).toContain('esc close');
  expect(drawn.frame).not.toContain('q close');
  drawn.handle.unmount();
  // A segment whose cap is absent is dropped — the row never spells a key of its own.
  const bare = await diffFrame({ sections: [section], collapsed: new Set(), cursor: null, caps: {} });
  expect(bare.frame).not.toContain('? keys');
  expect(bare.frame).not.toContain('reviewed');
  expect(bare.frame).not.toContain('one file');
  expect(bare.frame).not.toContain('change ·');
  expect(bare.frame).not.toContain('close');
  bare.handle.unmount();
});

// What is drawn is what the items name: a folded file and a `binary`/`too large`
// file draw their row alone, while a CUT record keeps its kept hunks — and so keeps
// its hunk items.
test('items name only the rows the panel draws', () => {
  const sections: DiffSection[] = [{
    root: '/r', base: 'main',
    files: [
      { status: 'M', path: 'img.png', added: 0, removed: 0, hunks: '', note: 'binary' },
      { status: 'M', path: 'dump.sql', added: 0, removed: 0, hunks: '', note: 'too large' },
      { status: 'M', path: 'big.md', added: 2, removed: 1, hunks: '@@ -1,2 +1,3 @@\n-x\n+y\n+z', note: 'cut', hidden: 7 },
    ],
  }];
  const big = diffFileKey('/r', 'big.md');
  expect(diffPanelItems(sections, new Set())).toEqual([
    { fileKey: diffFileKey('/r', 'img.png'), hunk: -1 },
    { fileKey: diffFileKey('/r', 'dump.sql'), hunk: -1 },
    { fileKey: big, hunk: -1 },
    { fileKey: big, hunk: 0 },
  ]);
});

test('a cut record draws its kept hunks and says what was not kept', async () => {
  const section: DiffSection = {
    root: '/r', base: 'main',
    files: [{ status: 'M', path: 'big.md', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-one\n+two', note: 'cut', hidden: 7 }],
  };
  const drawn = await diffFrame({ sections: [section], collapsed: new Set(), cursor: null, source: 'turn' });
  const rows = drawn.frame.split('\n');
  expect(drawn.frame).toContain('+two');
  expect(drawn.frame).toContain('· +1 −1');
  // The note rides under the hunks, where the `binary`/`too large` rows sit.
  expect(rows.findIndex((l) => l.includes('… 7 lines not kept')))
    .toBeGreaterThan(rows.findIndex((l) => l.includes('+two')));
  drawn.handle.unmount();
});

// The chain the record's cut takes to the panel's row, end to end and real on both
// sides: a change the CHANGE_DIFF_MAX_BYTES cut (`hidden`), put in a turn's parts,
// mapped by `lastTurnChanges` into `note: 'cut'`, drawn as its `… N lines not kept`
// row under the kept hunks. The cap arithmetic is diff.test's; the crossing — Task
// 4's record to Task 5's row — is what nothing else covers.
test('a cut the turn recorded draws its … N lines not kept row', async () => {
  const giant = 'g'.repeat(CHANGE_DIFF_MAX_BYTES + 1024);
  const kept = ['one', 'two', 'three'].map((l) => `${l}\n`).join('');
  const thrown = ['last'].map((l) => `${l}\n`).join('');
  const record = changeView({ title: 'huge note', before: '', after: `${kept}${giant}\n${thrown}` })!;
  expect(record.hidden).toBeGreaterThan(0);
  const writer: ChatMsg = { role: 'assistant', content: '', parts: [{ kind: 'change', change: record }] };
  const sections = lastTurnChanges([{ role: 'user', content: 'write it' }, writer]);
  const file = sections[0]!.files[0]!;
  expect(file.note).toBe('cut');
  expect(file.hidden).toBeGreaterThan(0);
  const drawn = await diffFrame({ sections, collapsed: new Set(), cursor: null, source: 'turn' });
  const rows = drawn.frame.split('\n');
  expect(rows.findIndex((l) => l.includes('+three'))).toBeGreaterThan(-1);
  expect(rows.findIndex((l) => l.includes(`… ${file.hidden} lines not kept`)))
    .toBeGreaterThan(rows.findIndex((l) => l.includes('+three')));
  drawn.handle.unmount();
});

// The two honest wordings for a source that has nothing to draw. Neither may read as
// `no changes in the working tree` — that claim belongs to a clean tree read to the end.
test('a base the walk could not resolve is worded, never guessed', async () => {
  const section: DiffSection = { root: '/r', base: '', files: [] };
  const drawn = await diffFrame({ sections: [section], collapsed: new Set(), cursor: null, caps: { diffSource: 'd' } });
  expect(drawn.frame).toContain('pick a base to compare against');
  expect(drawn.frame).not.toContain('no changes');
  expect(drawn.frame).not.toContain('vs HEAD');
  drawn.handle.unmount();
});

// The one-file view has no file to stand the header for here, so the pick-a-base
// wording is the panel's answer in that shape too — the remedy row, beside the
// picker's cap, stands wherever the panel draws the nothing.
test('a missing base draws its remedy row in the one-file view too', async () => {
  const section: DiffSection = { root: '/r', base: '', files: [] };
  const drawn = await diffFrame({ sections: [section], collapsed: new Set(), cursor: null, single: true, caps: { diffSource: 'd' } });
  expect(drawn.frame).toContain('pick a base to compare against · d');
  expect(drawn.frame).not.toContain('no changes');
  drawn.handle.unmount();
});

test('a turn with no reports does not read as a clean working tree', async () => {
  const drawn = await diffFrame({ sections: [], collapsed: new Set(), cursor: null, source: 'turn' });
  expect(drawn.frame).toContain('the last turn reported no file changes');
  expect(drawn.frame).not.toContain('no changes in the working tree');
  drawn.handle.unmount();
});

// The one channel from the chat's key handler to the list's scroll: rows and pages,
// clamped at both ends. (The cursor's own scroll — `DiffBody.carry` — is another
// thing: it moves on cursor moves only.)
test("the body scrolls on the caller's word", async () => {
  const added = Array.from({ length: 30 }, (_, i) => `+line ${i + 1}`).join('\n');
  const section: DiffSection = {
    root: '/r', base: 'main',
    files: [{ status: 'M', path: 'big.txt', added: 30, removed: 0, hunks: `@@ -0,0 +1,30 @@\n${added}` }],
  };
  const bodyRef = { scrollBy: (_rows: number) => {}, scrollPage: (_pages: number) => {} };
  const backend = new TestBackend(80, 12);
  const handle = await render(h(renderDiffPanel, {
    sections: [section], collapsed: new Set<string>(), cursor: null,
    source: 'branch-local' as const,
    reviewed: new Set<string>(), single: false, caps: {},
    wrap: 74, gitless: false, failed: false, bg: 'black', bodyRef, scroll: { isActive: false },
  }), backend);
  const seen = () => (backend.lastFrame ?? '').split('\n')
    .map((l) => /\+line (\d+)/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => Number(m[1]));
  const before = seen();
  expect(before[0]).toBe(1); // '+line 1', under the header and the file row
  expect(before).not.toContain(9);
  bodyRef.scrollBy(6);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const afterRows = seen();
  // Six rows down: the header and the file row have scrolled away and what is at the
  // top is six rows deeper into the hunks.
  expect(afterRows[0]).toBe(5);
  expect(afterRows).not.toContain(4);
  bodyRef.scrollPage(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const afterPage = seen();
  // One page is one viewport — ten rows here: the box's twelve less its frame (the
  // caps are empty, so no hint row stands and the list takes the rest).
  expect(afterPage[0]).toBe(15);
  handle.unmount();
});

// ─── The question wizard (ticket 4) ─────────────────────────────────────────
// A call with more than one question is a wizard: one page per question under a tab
// strip, then a submit page that shows what its Enter will send. The single-question
// box has no strip and no submit page, and draws as it always has.
type AskGrid = { width: number; height: number; get(x: number, y: number): { char: string; style: { inverse?: boolean; dim?: boolean; bg?: string } } };
const twoQuestions = () => askStart([
  { question: 'Which one?', header: 'First', options: [{ label: 'alpha' }, { label: 'beta' }] },
  { question: 'Where?', header: 'Second', options: [{ label: 'x' }, { label: 'y' }] },
]);
const askFrame = async (state: AskState, width = 120) => {
  const backend = new TestBackend(width, 30);
  const handle = await render(h(renderChatModal, { ...baseChat, width, height: 30, pendingQuestion: state } as never), backend);
  const lines = (backend.lastFrame ?? '').split('\n');
  const grid = (backend as unknown as { lastBuffer: AskGrid }).lastBuffer;
  handle.unmount();
  return { lines, grid };
};

test('a one-question box keeps its own hint and grows no strip', async () => {
  const one = askStart([{ question: 'Which one?', header: 'First', options: [{ label: 'alpha' }, { label: 'beta' }] }]);
  const { lines } = await askFrame(one);
  const text = lines.join('\n');
  // The single question answers in its own keys — the digits still pick — and has no
  // pages to walk and no strip to walk them on.
  expect(text).toContain(`${keyGlyph('up')}${keyGlyph('down')} move · ${keyGlyph('return')} or a digit to answer · type your own words · ${keyGlyph('escape')} dismiss`);
  expect(text).not.toContain('←→');
  expect(text).not.toContain('✓');
});

test('the ask box draws the tabs strip and the submit page', async () => {
  // Page one answered with its first option, so the strip says so on page two.
  const answered = askKey(twoQuestions(), { name: '1' });
  const { lines, grid } = await askFrame(answered);
  const stripY = lines.findIndex((l) => l.includes('✓ First') && l.includes('Second'));
  expect(stripY).toBeGreaterThanOrEqual(0);
  const x = (text: string) => lines[stripY]!.indexOf(text);
  const inverseAt = (text: string) => {
    for (let i = 0; i < text.length; i++) if (grid.get(x(text) + i, stripY).style.inverse) return true;
    return false;
  };
  // One strip row: both tabs on it, the page on screen inverse, the answered one not.
  expect(inverseAt('Second')).toBe(true);
  expect(inverseAt('First')).toBe(false);
  expect(lines.join('\n')).toContain(
    `${keyGlyph('left')}${keyGlyph('right')} questions · ${keyGlyph('up')}${keyGlyph('down')} move · ${keyGlyph('return')} answer · type your own words · ${keyGlyph('escape')} dismiss`);

  // The submit page (page three of three): every question's title dim, its answer at
  // full ink — or `(not answered)` dim — and the hint naming the keys that act there.
  const submitting = askKey(answered, { name: 'right' });
  const sub = await askFrame(submitting);
  const row = (text: string) => sub.lines.findIndex((l) => l.includes(text));
  const dimAt = (text: string) => sub.grid.get(sub.lines[row(text)]!.indexOf(text), row(text)).style.dim === true;
  expect(row('First — Which one?')).toBeGreaterThanOrEqual(0);
  expect(dimAt('First — Which one?')).toBe(true);
  expect(dimAt('alpha')).toBe(false);
  expect(dimAt('Second — Where?')).toBe(true);
  expect(dimAt('(not answered)')).toBe(true);
  expect(sub.lines.findIndex((l) => l.includes('✓ First') && l.includes('Submit'))).toBeGreaterThanOrEqual(0);
  const text = sub.lines.join('\n');
  expect(text).toContain(`${keyGlyph('left')}${keyGlyph('right')} questions · ${keyGlyph('return')} submit · ${keyGlyph('escape')} dismiss`);
  // The page is the sum, not a question: no option list and no free-text row.
  expect(text).not.toContain('Other…');

  // A wide label is cut by cells, so the strip stays ONE row between the title and the
  // list: a tab never pushes a row onto a second line.
  const wide = askStart([
    { question: 'One?', header: `${'🙂'.repeat(20)} first`, options: [{ label: 'a' }, { label: 'b' }] },
    { question: 'Two?', header: `${'回答'.repeat(20)} second`, options: [{ label: 'a' }, { label: 'b' }] },
    { question: 'Three?', header: 'third', options: [{ label: 'a' }, { label: 'b' }] },
  ]);
  const narrow = await askFrame(wide, 80);
  const title = narrow.lines.findIndex((l) => l.includes('? 1/3'));
  expect(title).toBeGreaterThanOrEqual(0);
  expect(narrow.lines[title + 2]).toContain('1. a');
});

// ─── one palette for a diff wherever the chat draws it ───────────────────────
// The `✎` block of a write and a ```diff fence in an answer take the chat's own
// `add`/`del` and their grounds — the same the `/diff` panel reads.

test('a change block and a diff the model writes take the chat palette', async () => {
  const chat = { ...CHAT_DEFAULTS, add: 'greenBright', del: 'redBright', addBg: '#123456', delBg: '#654321' };
  const messages = [{
    role: 'assistant',
    content: 'Here:\n```diff\n-old\n+new\n```',
    parts: [{ kind: 'change', change: { title: 'src/a.ts', diff: '@@ -1,1 +1,1 @@\n-a\n+b', added: 1, removed: 1, hidden: 0 } }],
  }];
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, theme: { chat }, messages }), backend);
  const lines = backend.lastFrame.split('\n');
  const styleAt = (needle: string) => {
    const y = lines.findIndex((r) => r.includes(needle));
    expect(y).toBeGreaterThanOrEqual(0);
    return backend.lastBuffer!.get(lines[y]!.indexOf(needle), y).style;
  };
  // The write's own block …
  expect(styleAt('-a')).toMatchObject({ fg: 'redBright', bg: '#654321' });
  expect(styleAt('+b')).toMatchObject({ fg: 'greenBright', bg: '#123456' });
  // … and the fence the model wrote, which is laid out by the same helper.
  expect(styleAt('-old')).toMatchObject({ fg: 'redBright', bg: '#654321' });
  expect(styleAt('+new')).toMatchObject({ fg: 'greenBright', bg: '#123456' });
  handle.unmount();
});

// Review Focus: a palette that names no band draws NO band — the palette is the whole
// word on what a changed row looks like, and the ink is still the palette's.
test('a palette without bands draws no band, and the ink is the palette\'s', async () => {
  const chat = { ...CHAT_DEFAULTS, add: 'blue', del: 'magenta', addBg: undefined, delBg: undefined };
  const messages = [{ role: 'assistant', content: 'x', parts: [{ kind: 'change', change: { title: 'a', diff: '@@ -1 +1 @@\n-a\n+b', added: 1, removed: 1, hidden: 0 } }] }];
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, theme: { chat }, messages }), backend);
  const rows = backend.lastFrame.split('\n');
  const y = rows.findIndex((r) => r.includes('-a'));
  const style = backend.lastBuffer!.get(rows[y]!.indexOf('-a'), y).style;
  expect(style.fg).toBe('magenta');
  // `default` is flowtty's "no background" sentinel — the writer drops it, so the row
  // wears the ground it sits on and nothing else. Never the layout's dark fallback.
  expect([undefined, 'default']).toContain(style.bg);
  expect(style.bg).not.toBe('#3b0000');
  handle.unmount();
});

// Review Focus: the all-keys-missing palette (a panel's own object, a test's partial
// one) draws the diff as it reads — the layout's own inks, no band of anyone's.
test('a palette that names none of the diff keys draws no band in either drawer', async () => {
  const chat = { accent: 'cyan', bg: 'black', text: 'white' };
  const messages = [{ role: 'assistant', content: 'x', parts: [{ kind: 'change', change: { title: 'a', diff: '@@ -1 +1 @@\n-a\n+b', added: 1, removed: 1, hidden: 0 } }] }];
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, { ...baseChat, theme: { chat }, messages }), backend);
  const rows = backend.lastFrame.split('\n');
  const styleOf = (needle: string) => {
    const row = rows.findIndex((r) => r.includes(needle));
    expect(row).toBeGreaterThanOrEqual(0);
    return backend.lastBuffer!.get(rows[row]!.indexOf(needle), row).style;
  };
  // The same in both drawers: no band of anyone's — `default` or nothing at all.
  expect([undefined, 'default']).toContain(styleOf('-a').bg);
  expect([undefined, 'default']).toContain(styleOf('+b').bg);
  handle.unmount();

  const section: DiffSection = {
    root: '/r', base: 'HEAD',
    files: [{ status: 'M', path: 'a.txt', added: 1, removed: 1, hunks: '@@ -1 +1 @@\n-one\n+two' }],
  };
  const drawn = await diffFrame({ sections: [section], collapsed: new Set(), cursor: null, palette: chat });
  const drows = drawn.frame.split('\n');
  const dy = drows.findIndex((r) => r.includes('-one'));
  // The row sits on the panel's own ground — `bg` from the palette — and on nothing else.
  expect(drawn.backend.lastBuffer!.get(drows[dy]!.indexOf('-one'), dy).style.bg).toBe('black');
  drawn.handle.unmount();
});

// Review Focus: a change block inside a stretch opened with `^o` is the same rows —
// the fold is a filter over rows the palette already painted.
test('a change block in an opened stretch takes the same palette', () => {
  const chat = { ...CHAT_DEFAULTS, add: 'greenBright', del: 'redBright', addBg: '#123456', delBg: '#654321' };
  const changed = {
    role: 'assistant', content: '',
    parts: [
      { kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] },
      { kind: 'change', change: { title: 'src/a.ts', diff: '@@ -1,1 +1,1 @@\n-a\n+b', added: 1, removed: 1, hidden: 0 } },
    ],
  };
  const rows = chatRows([changed] as never, { ...groupOpts(), notes: 'open', palette: chat });
  const spans = rows.flatMap((r) => r.spans ?? []);
  expect(spans.find((s) => s.text === '-a')).toMatchObject({ color: 'redBright', background: '#654321' });
  expect(spans.find((s) => s.text === '+b')).toMatchObject({ color: 'greenBright', background: '#123456' });
});

test('chatMarkdownOptions carries the palette\'s markdown prose roles', () => {
  const opts = chatMarkdownOptions({ mdHeading: '#111111', mdCode: '#222222', mdLink: '#333333', mdList: '#444444', mdQuote: '#555555' });
  expect(opts.proseColors).toEqual({ heading1: '#111111', heading2: '#111111', heading3: '#111111', code: '#222222', link: '#333333', listMarker: '#444444', quote: '#555555' });
});

test('chatMarkdownOptions leaves a prose role out when the palette does not name it', () => {
  expect(chatMarkdownOptions({ mdCode: '#222222' }).proseColors).toEqual({ code: '#222222' });
  expect(chatMarkdownOptions({}).proseColors).toEqual({});
});

test('the quiet line says when the turn ended: the time today, the day and time on another day', () => {
  const at = (y: number, mo: number, d: number, hh: number, mm: number) => new Date(y, mo, d, hh, mm).getTime();
  const label = (endedAt: number, now: number) => chatRows([{ role: 'assistant', content: 'Done.', duration: 5000, endedAt }] as never, { ...groupOpts(), now }).find((r) => r.meta)!.endedLabel;
  expect(label(at(2026, 10, 28, 9, 5), at(2026, 10, 28, 18, 0))).toBe('09:05');
  expect(label(at(2026, 10, 27, 14, 32), at(2026, 10, 28, 18, 0))).toBe('27 Nov 14:32');
  const none = chatRows([{ role: 'assistant', content: 'Done.', duration: 5000 }] as never, groupOpts()).find((r) => r.meta)!;
  expect(none.endedLabel).toBeUndefined();
});

test('the quiet line keeps its end time on one row, whatever the tools and tokens before it', async () => {
  const names = ['read_file', 'edit_file', 'run_command', 'search_code', 'list_dir', 'git_status', 'git_diff', 'web_fetch'];
  const runs = names.flatMap((name) => [{ name, outcome: 'ok' }, { name, outcome: 'ok' }]);
  const endedAt = new Date(2000, 0, 27, 14, 32).getTime();
  for (const width of [60, 80, 100]) {
    const backend = new TestBackend(width, 24);
    const handle = await render(
      h(renderChatModal, {
        ...baseChat, width, now: new Date(2026, 10, 28, 18, 0).getTime(),
        messages: [
          { role: 'user', content: 'go' },
          { role: 'assistant', content: 'Done.', duration: 3_725_000, tokens: 123456, endedAt, parts: [{ kind: 'tools', runs }] },
        ],
      } as never),
      backend,
    );
    const lines = backend.lastFrame.split('\n');
    const quiet = lines.filter((l) => l.includes('14:32'));
    expect(quiet.length).toBe(1);
    expect(quiet[0]).toContain('1h');
    expect(quiet[0]).toContain('· 27 Jan 14:32');
    handle.unmount();
  }
});

// A background shell's end is one line until it is opened: its head and how many output
// lines it holds; the output shows under it once the fold is open.
const jobEnd = (head: string, lines: string[]) => `${head}\nlast ${lines.length} lines:\n\`\`\`console\n${lines.join('\n')}\n\`\`\``;
const bgOk = jobEnd('sh-1 · make test — exited 0 after 41s', ['a', 'b', 'c']);
const drawnText = (rows: ReturnType<typeof chatRows>) => rows.map((r) => (r.spans ?? []).map((sp) => String(sp.text ?? '')).join(''));

test('a job end draws as one row with its head and line count, folded under a job fold id', () => {
  const rows = chatRows([{ role: 'bg', content: bgOk }] as never, groupOpts()).filter((r) => !r.gap);
  expect(drawnText(rows)).toEqual(['sh-1 · make test — exited 0 after 41s · 3 lines']);
  expect(rows[0]!.fold).toBe('0:job');
  expect(rows[0]!.foldLine).toBe(true);
  expect(rows[0]!.first).toBe(true);
  expect(rows[0]!.spans!.some((s) => s.mark === 'error')).toBe(false);
});

test('an opened job end shows its head and output, every row under the same fold', () => {
  const rows = chatRows([{ role: 'bg', content: bgOk }] as never, groupOpts({ open: false, except: new Set(['0:job']) })).filter((r) => !r.gap);
  const text = drawnText(rows).join('\n');
  expect(text).toContain('sh-1 · make test — exited 0 after 41s');
  expect(text).toMatch(/│ a\n│ b\n│ c/);
  expect(text).not.toContain('· 3 lines');
  expect(rows.every((r) => r.fold === '0:job')).toBe(true);
  expect(rows[0]!.foldLine).toBe(true);
  expect(blockRows([{ role: 'bg', content: bgOk }] as never, groupOpts({ open: false, except: new Set(['0:job']) }), '0:job').length).toBe(rows.length);
});

test('a failed job end takes the error tone on its row; an output-less one counts no lines', () => {
  for (const head of ['sh-2 · x — exited 1 after 1s', 'sh-2 · x — killed (person) after 1s', 'sh-2 · x — could not start: ENOENT after 0ms']) {
    const [row] = chatRows([{ role: 'bg', content: jobEnd(head, ['boom']) }] as never, groupOpts()).filter((r) => !r.gap);
    expect(row!.spans!.some((s) => s.mark === 'error')).toBe(true);
  }
  const [none] = chatRows([{ role: 'bg', content: 'sh-3 · true — exited 0 after 1s\n(no output)' }] as never, groupOpts()).filter((r) => !r.gap);
  expect(drawnText([none!])).toEqual(['sh-3 · true — exited 0 after 1s · 0 lines']);
});

test('a bg message that is not a job end draws as before; a job fold\'s title reads its head', () => {
  const rows = chatRows([{ role: 'bg', content: 'hello world finished:\nhello world' }] as never, groupOpts()).filter((r) => !r.gap);
  expect(drawnText(rows)).toEqual(['hello world finished: hello world']);
  expect(rows[0]!.fold).toBeUndefined();
  expect(pagerTitle(chatRows([{ role: 'bg', content: bgOk }] as never, groupOpts({ open: false, except: new Set(['0:job']) })), '0:job')).toBe('sh-1 · make test — exited 0 after 41s');
});

test('a job end counts all the lines the job printed, not the tail the text carries', () => {
  const tail = Array.from({ length: 20 }, (_, i) => `l${i}`);
  const draw = (msg: object) => drawnText(chatRows([msg] as never, groupOpts()).filter((r) => !r.gap));
  const head = 'sh-1 · make — exited 0 after 41s';
  expect(draw({ role: 'bg', content: jobEnd(head, tail), jobLines: 41 })).toEqual([`${head} · 41 lines`]);
  expect(draw({ role: 'bg', content: jobEnd(head, tail) })).toEqual([`${head} · 20+ lines`]);
  expect(draw({ role: 'bg', content: jobEnd(head, tail.slice(0, 5)) })).toEqual([`${head} · 5 lines`]);
  expect(draw({ role: 'bg', content: jobEnd(head, ['x']), jobLines: 1 })).toEqual([`${head} · 1 line`]);
});

test('a click opens a job end the chat already drew: the same message object, folded and then opened', () => {
  const msg = { role: 'bg', content: bgOk };
  expect(chatRows([msg] as never, groupOpts()).filter((r) => !r.gap)).toHaveLength(1);
  const opened = chatRows([msg] as never, groupOpts({ open: false, except: new Set(['0:job']) })).filter((r) => !r.gap);
  expect(drawnText(opened).join('\n')).toMatch(/│ a\n│ b\n│ c/);
});

test('a job end on a narrow chat cuts its head, never its line count', () => {
  const head = `sh-1 · ${'make test-all '.repeat(6).trim()} — exited 0 after 41s`;
  const rows = chatRows([{ role: 'bg', content: jobEnd(head, ['x']), jobLines: 41 }] as never, { ...groupOpts(), wrap: 40 }).filter((r) => !r.gap);
  expect(rows).toHaveLength(1);
  const [text] = drawnText(rows);
  expect(text!.endsWith('· 41 lines')).toBe(true);
  expect(text!.startsWith('sh-1 · make')).toBe(true);
  expect(cellWidth(text!)).toBeLessThanOrEqual(40);
});

test('the quiet line of a message the chat already drew gains the day once midnight has passed', () => {
  const endedAt = new Date(2026, 10, 28, 14, 32).getTime();
  const msg = { role: 'assistant', content: 'Done.', duration: 5000, endedAt };
  const label = (now: number) => chatRows([msg] as never, { ...groupOpts(), now }).find((r) => r.meta)!.endedLabel;
  expect(label(endedAt + 60_000)).toBe('14:32');
  expect(label(endedAt + 2 * 86_400_000)).toBe('28 Nov 14:32');
});

test('a stretch keeps its group id, and stays open, as later parts of the turn arrive', () => {
  const first = { role: 'assistant', content: '', parts: [{ kind: 'text', text: 'Look at the tree.' }, { kind: 'tools', runs: [{ name: 'git_status', outcome: 'ok' }] }] };
  const later = { ...first, parts: [...first.parts, { kind: 'reasoning', text: 'The branch is unclear.' }, { kind: 'text', text: 'Now the log.' }, { kind: 'tools', runs: [{ name: 'git_log', outcome: 'ok' }] }] };
  const id = chatRows([first] as never, groupOpts()).find((r) => r.group)!.group!.id;
  expect(chatRows([later] as never, groupOpts()).find((r) => r.group)!.group!.id).toBe(id);
  const open = groupOpts({ open: false, except: new Set([id]) });
  const rows = chatRows([later] as never, open);
  const at = rows.findIndex((r) => r.group?.id === id);
  expect(rows.slice(at + 1).some((r) => rowText(r) === '⌁ git_status · ok')).toBe(true);
});

test('the completion popup anchors at the cursor column', async () => {
  // The popup starts under the caret and runs to the right edge of its room.
  expect(completionListBox(40, 10)).toEqual({ left: 10, width: 30 });
  // A cursor near the right edge slides it left by the least it needs: it never runs
  // past the edge, and keeps a usable width.
  expect(completionListBox(40, 100)).toEqual({ left: 40 - COMPLETION_MIN_WIDTH, width: COMPLETION_MIN_WIDTH });
  // At the line's start it keeps the whole room.
  expect(completionListBox(40, 0)).toEqual({ left: 0, width: 40 });
  // The render honours the anchor: the rows sit at the caret's column. Where they are
  // placed over a line is each caller's — the overlay pins are at the e2e level.
  const list = { rows: [{ value: 'alpha', name: 'alpha', detail: '' }, { value: 'beta', name: 'beta', detail: '' }], at: 0, total: 2, number: 1, selected: 'alpha', ghost: '', label: '', height: 2, count: '' };
  const backend = new TestBackend(40, 4);
  const handle = await render(renderCompletionList(list, 40, 10), backend);
  expect(backend.lastFrame.split('\n')[0]!.startsWith(`${' '.repeat(10)} alpha`)).toBe(true);
  handle.unmount();
});

test('the completion popup draws the name as the row and the description dim — on the selected row too', async () => {
  // The name is what the person is choosing; the description is what it does. The row
  // keeps its highlight; only the description steps back.
  const list = {
    rows: [{ value: 'srv', name: 'srv', detail: 'The servers' }, { value: 'sync', name: 'sync', detail: 'Sync the servers' }],
    at: 0, total: 2, number: 1, selected: 'srv', ghost: '', label: '', height: 2, count: '',
  };
  const backend = new TestBackend(40, 4);
  const handle = await render(renderCompletionList(list, 40, 0), backend);
  const lines = backend.lastFrame.split('\n');
  const at = (y: number, text: string) => {
    const x = lines[y]!.indexOf(text);
    expect(x).toBeGreaterThanOrEqual(0);
    return backend.lastBuffer!.get(x, y).style as { dim?: boolean; inverse?: boolean };
  };
  // The selected row (srv): highlighted whole, its name primary, its detail quiet.
  const srvName = at(0, 'srv');
  const srvDetail = at(0, 'The servers');
  expect(srvName.inverse).toBe(true);
  expect(srvDetail.inverse).toBe(true);
  expect(srvName.dim).toBeFalsy();
  expect(srvDetail.dim).toBe(true);
  // The other row (sync): same rule, no highlight.
  expect(at(1, 'sync').inverse).toBeFalsy();
  expect(at(1, 'sync').dim).toBeFalsy();
  expect(at(1, 'Sync the servers').dim).toBe(true);
  handle.unmount();
});

test('a path row draws its display name — the segment being chosen — and pads to the display names', async () => {
  // A path row names the segment being chosen; the full value is what a take inserts
  // and is never drawn. The name column is as wide as the display names, not the values.
  const list = {
    rows: [
      { value: '../../ports/dpa/', name: 'dpa/', detail: 'the dpa tree' },
      { value: '../../ports/fe/', name: 'fe/', detail: 'the fe tree' },
    ],
    at: 0, total: 2, number: 1, selected: '../../ports/dpa/', ghost: 'pa/', label: '', height: 2, count: '',
  };
  const backend = new TestBackend(40, 4);
  const handle = await render(renderCompletionList(list, 40, 0), backend);
  const lines = backend.lastFrame.split('\n');
  expect(lines[0]).toContain('dpa/');
  expect(lines.join('\n')).not.toContain('ports/');
  // Both details start after the widest display name (`dpa/`, four cells) — not after
  // the longest value.
  expect(lines[0]!.indexOf('the dpa tree')).toBe(7);
  expect(lines[1]!.indexOf('the fe tree')).toBe(7);
  handle.unmount();
});

test('the round-cap row names the config key that stopped the turn', () => {
  // A session's turn, a background task's own cap (`ai.taskRounds`) and a message stored
  // before the key was carried: a stored row with no key reads `ai.maxRounds`.
  const o: RowOpts = { wrap: 80, folds: { open: false, except: new Set() }, viewLines: 20, notes: 'step', detailsKey: '^o', renderers: {}, now: 0, palette: {} };
  const drawn = (m: Record<string, unknown>): string => chatRows([{ role: 'assistant', content: '', ...m } as never], o)
    .map((r) => (r.spans ?? []).map((sp) => String(sp.text ?? '')).join('')).join('\n');
  expect(drawn({ roundLimit: 3, roundLimitAt: 'datetime {}' })).toContain('stopped after 3 rounds (ai.maxRounds) — ⏎ continue · last: datetime {}');
  expect(drawn({ roundLimit: 3, roundLimitAt: 'datetime {}', roundLimitKey: 'maxRounds' })).toContain('stopped after 3 rounds (ai.maxRounds) — ⏎ continue · last: datetime {}');
  expect(drawn({ roundLimit: 12, roundLimitAt: 'read_file {}', roundLimitKey: 'taskRounds' })).toContain('stopped after 12 rounds (ai.taskRounds) — ⏎ continue · last: read_file {}');
  // The token budget's row is untouched: it names `ai.maxTurnTokens` alone.
  expect(drawn({ roundLimit: 3, roundLimitTokens: 2_000_000 })).toContain('stopped after 2.0M tokens (ai.maxTurnTokens) — ⏎ continue');
});
