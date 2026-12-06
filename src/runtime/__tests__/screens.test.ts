// The screens' rules that need no app (src/runtime/screens.ts): a stopped turn drops
// what it deferred whatever still waits, background work opens nothing, and the model's
// list is bounded.
import { expect, test } from 'bun:test';
import { createRemoteScreens, createScreens, drawnConversationId, isDrawnConversation, replyForOpen } from '../screens';
import { asBackgroundWork } from '../background-work';
import { coreTools } from '../../loader/tools-core';
import { skippedCoach } from '../../server/screen-broker';

type St = { opened: number; asking: boolean; busy: boolean; blocker: string | null };
const one = (st: St) => [{ name: 'a', screens: { main: { entry: true, open: () => { st.opened++; } } } }];
const mk = (plugins: (st: St) => any[] = one) => {
  const st: St = { opened: 0, asking: false, busy: true, blocker: 'a question waits' };
  const s = createScreens({
    plugins: plugins(st),
    builtins: ['core'], disabled: new Set(), untrusted: () => [], starting: () => [], keys: { go: ['G'] }, apiOf: () => ({}),
    busy: () => st.busy, blocker: () => st.blocker, asking: () => st.asking, covered: () => false, notify: () => {}, log: () => {}, say: () => {},
  });
  return { s, st };
};

test('a stopped turn drops what it deferred even while a y/n still waits (a settings question asked as the turn ends)', async () => {
  const m = mk();
  expect((await m.s.uiOpen('a')).deferred).toBe(true);
  m.st.asking = true;
  m.s.afterTurn(false);
  expect(m.s.pending()).toEqual([]);
  m.st.asking = false; m.st.busy = false; m.st.blocker = null;
  m.s.settle();
  await Bun.sleep(1);
  expect(m.st.opened).toBe(0);
});

test('background work opens no screen — through host.open or ui_open', async () => {
  const m = mk();
  m.st.blocker = null; m.st.busy = false;
  const viaTool = await asBackgroundWork(async () => { await Bun.sleep(1); return m.s.open('a', 'main'); });
  expect(viaTool).toEqual({ ok: false, text: 'Not opened: screens are not opened from background work.' });
  expect((await asBackgroundWork(() => m.s.uiOpen('a'))).ok).toBe(false);
  expect(m.st.opened).toBe(0);
  expect((await m.s.uiOpen('a')).ok).toBe(true);
  expect(m.st.opened).toBe(1);
});

test('the model\'s list caps the screens and tools of a line, and the whole block', () => {
  const screens = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`s${i}`, { title: `screen ${i}`, tools: [`open_s${i}`], open: () => undefined }]));
  const many = Array.from({ length: 60 }, (_, i) => ({ name: `plugin${i}`, entry: ['go'], screens }));
  const block = mk(() => many).s.promptBlock();
  const first = block.split('\n').find((l) => l.startsWith('- plugin0 —'))!;
  expect(first).toContain('screen 7, +4 more');
  expect(first).toContain('open_s7, +4 more');
  expect(first).not.toContain('screen 8');
  expect(block.length).toBeLessThan(4600);
  expect(block).toMatch(/- \+\d+ more plugins$/);
});

// The model's command list (src/runtime/screens.ts, `commandsBlockOf`): a plugin command's
// REAL form — `/command <name>` in the chat when the command is marked for it, `:name` on
// the command panel — and, for a brain-only plugin, no form at all: its `run` closes over
// what the daemon holds, and no screen here can call it.
test('the model\'s Command block names a plugin command\'s real form, and gives a brain-only one none', () => {
  const plugins = [
    { name: 'tracker', commands: [{ name: 'open', usage: 'open <what>', description: 'open a board or card', chat: true }] },
    { name: 'notes', commands: [{ name: 'note', usage: 'note <text>', description: 'save a note' }] },
    { name: 'mcp', brainOnly: true, commands: [{ name: 'mcp', usage: 'mcp [restart <name>]', description: 'MCP servers', chat: true }] },
    { name: 'off', commands: [{ name: 'hidden', usage: 'hidden' }] },
  ];
  const s = createScreens({
    plugins: plugins as never, builtins: [], disabled: new Set(['off']), untrusted: () => [], starting: () => [], keys: {}, apiOf: () => ({}),
    busy: () => false, blocker: () => null, asking: () => false, covered: () => false, notify: () => {}, log: () => {}, say: () => {},
  });
  const block = s.promptBlock();
  expect(block).toContain('## Commands');
  // The chat's one form for a plugin command is the `/command` class; the panel's `:name`
  // is named beside it, never offered as a chat command.
  expect(block).toContain('- tracker:open — `/command open [args]` in the chat, `:open` on the command panel — `open <what>` — open a board or card');
  // A command the chat does not run has the panel's form only.
  expect(block).toContain('- notes:note — `:note [args]` on the command panel — `note <text>` — save a note');
  expect(block).toContain("- mcp:mcp — daemon-only; the person's screen cannot run it (`mcp [restart <name>]` — MCP servers)");
  // No flat `/name` and no form the screen cannot run.
  expect(block).not.toContain('`/open`');
  expect(block).not.toContain('`:mcp`');
  expect(block).not.toContain('`/mcp`');
  expect(block).not.toContain('hidden');
});

test('the model\'s Command block claims a bare name once and names the clash', () => {
  const plugins = [
    { name: 'alpha', commands: [{ name: 'open', usage: 'open <what>', description: 'Alpha open', chat: true }] },
    { name: 'beta', commands: [{ name: 'open', usage: 'open <what>', description: 'Beta open', chat: true }] },
  ];
  const block = mk(() => plugins).s.promptBlock();
  // The first claimant keeps the chat class and the bare panel form.
  expect(block).toContain('- alpha:open — `/command open [args]` in the chat, `:open` on the command panel — `open <what>` — Alpha open');
  // The second is reachable only by its namespaced panel form, and the line says whose
  // the bare name is — the same rule the tools' own name clash follows.
  expect(block).toContain("- beta:open — `:beta:open [args]` on the command panel (the bare `:open` is alpha's) — `open <what>` — Beta open");
  expect(block).not.toContain('`/command open [args]` in the chat, `:open` on the command panel — `open <what>` — Beta open');
});

test('a chat:false first claimant does not hide the chat claimant\'s /command form', () => {
  // The panel's bare `:open` is alpha's (it declares it first, chat or not); the chat's
  // `/command open` is beta's (only chat commands claim there). Both truths are taught.
  const plugins = [
    { name: 'alpha', commands: [{ name: 'open', usage: 'open <what>', description: 'Alpha open' }] },
    { name: 'beta', commands: [{ name: 'open', usage: 'open <what>', description: 'Beta open', chat: true }] },
  ];
  const block = mk(() => plugins).s.promptBlock();
  expect(block).toContain('- alpha:open — `:open [args]` on the command panel — `open <what>` — Alpha open');
  expect(block).toContain('- beta:open — `/command open [args]` in the chat, `:beta:open [args]` on the command panel (the bare `:open` is alpha\'s) — `open <what>` — Beta open');
});

test('a plugin command named like a chat command is not taught as /command <name>', () => {
  const plugins = [{ name: 'notes', commands: [{ name: 'compact', usage: 'compact', description: 'Notes compact', chat: true }] }];
  const block = mk(() => plugins).s.promptBlock();
  // The chat's own `/compact` keeps the name; the plugin's command runs on the panel.
  expect(block).toContain("- notes:compact — `:compact [args]` on the command panel (the chat's `/compact` is its own command) — `compact` — Notes compact");
  expect(block).not.toContain('`/command compact');
});

test('a plugin command named like a host base command keeps the host\'s name', () => {
  // `:help`, `:clear` … are the host's own (findIn prefers an exact base match):
  // the model is taught the plugin\'s namespaced form, never the bare one as the
  // plugin\'s — and the note says whose the bare name is.
  const plugins = [
    { name: 'notes', commands: [{ name: 'help', usage: 'help', description: 'Notes help', chat: true }] },
    { name: 'jot', commands: [{ name: 'clear', usage: 'clear', description: 'Jot clear' }] },
  ];
  const block = mk(() => plugins).s.promptBlock();
  expect(block).toContain("- notes:help — `/command help [args]` in the chat, `:notes:help [args]` on the command panel (the bare `:help` is the host's) — `help` — Notes help");
  expect(block).toContain("- jot:clear — `:jot:clear [args]` on the command panel (the bare `:clear` is the host's) — `clear` — Jot clear");
  expect(block).not.toContain('`:help [args]`');
  expect(block).not.toContain('`:clear [args]`');
});

test('a plugin with no commands adds no Command block', () => {
  const block = mk(() => [{ name: 'a', screens: { main: { entry: true, open: () => undefined } } }]).s.promptBlock();
  expect(block).toContain('## Screens');
  expect(block).not.toContain('## Commands');
});

// A client draws the screens when the brain is apart (src/runtime/screens.ts,
// `createRemoteScreens`): the brain validates the plugin and the params, then asks the
// client, and the model reads the client's own sentence — never a brain-made one.
const notes = { name: 'notes', entry: ['go'], screens: { board: { entry: true, title: 'the board', open: () => 'board' } } } as any;
const remote = (request: (screen: string, params: Record<string, unknown>) => Promise<{ ok: boolean; text: string; screen?: string; deferred?: boolean }>) =>
  createRemoteScreens({ plugins: [notes], builtins: [], disabled: new Set(), untrusted: () => [], starting: () => [], keys: {}, request, log: () => {} });

test('the model\'s ui_open answer is the client\'s own sentence, never a rephrasing', async () => {
  const said = 'notes:board is not open yet: the person is typing in the chat. It opens once the chat is free.';
  const asked: Array<{ screen: string; params: Record<string, unknown> }> = [];
  const screens = remote(async (screen, params) => {
    asked.push({ screen, params });
    return { ok: true, deferred: true, screen, text: said };
  });
  const core = coreTools({}, undefined, undefined, { uiOpen: true });
  const got = await core.exec('ui_open', { screen: 'notes' }, { screens } as any);
  expect(got).toBe(said);
  expect(asked).toEqual([{ screen: 'notes:board', params: {} }]);
});

test('a typed draft defers the open on the client, and the reply says exactly that', async () => {
  const client = createScreens({
    plugins: [notes], builtins: [], disabled: new Set(), untrusted: () => [], starting: () => [], keys: {}, apiOf: () => ({}),
    busy: () => false, blocker: () => 'the person is typing in the chat', asking: () => false, covered: () => false,
    notify: () => {}, log: () => {}, say: () => {},
  });
  const opened = await client.uiOpen('notes');
  expect(opened).toMatchObject({ ok: true, deferred: true });
  expect(opened.text).toBe('notes:board is not open yet: the person is typing in the chat. It opens once the chat is free.');
  expect(await replyForOpen(client, { plugin: 'notes:board', params: {} })).toEqual({ ok: true, deferred: true, text: opened.text });
});

test('background work opens no screen through the remote door either', async () => {
  const screens = remote(async () => ({ ok: true, text: 'should never be asked' }));
  const viaTool = await asBackgroundWork(async () => { await Bun.sleep(1); return screens.open(null, 'notes:board', {}); });
  expect(viaTool).toEqual({ ok: false, text: 'Not opened: screens are not opened from background work.' });
  expect(await asBackgroundWork(() => screens.uiOpen('notes'))).toEqual({ ok: false, text: 'Not opened: screens are not opened from background work.' });
});

test("the brain's id, not a re-derived one, decides whose event it is", () => {
  // A conversation first seen by its process key keeps that name in the brain; the client
  // still knows its session id. The event carries the brain's name and must be accepted.
  const byKey = [{ id: 'K', sessionId: 'S' }];
  expect(drawnConversationId({ key: 'K', sessionId: 'S' }, byKey)).toBe('K');
  expect(isDrawnConversation('K', { key: 'K', sessionId: 'S' }, byKey)).toBe(true);
  expect(isDrawnConversation('S', { key: 'K', sessionId: 'S' }, byKey)).toBe(false);
  // First seen by its session id: the same list answers the session's name.
  const bySession = [{ id: 'S', sessionId: 'S' }];
  expect(drawnConversationId({ key: 'K', sessionId: 'S' }, bySession)).toBe('S');
  expect(isDrawnConversation('S', { key: 'K', sessionId: 'S' }, bySession)).toBe(true);
  // No id is never a free pass: another conversation's event opens nothing, and a chat
  // that draws nothing (or a list that has not arrived) refuses rather than opening over
  // whatever is on screen.
  expect(isDrawnConversation('OTHER', { key: 'K', sessionId: 'S' }, byKey)).toBe(false);
  expect(isDrawnConversation('K', null, byKey)).toBe(false);
  expect(isDrawnConversation('K', { key: 'K' }, [])).toBe(false);
  expect(drawnConversationId(undefined, byKey)).toBe('');
});

// The daemon's own skip, said under the remote door's missing-plugin refusal (the same
// coaching line the screen broker's answers carry, from the same words helper): appended
// after the finished refusal. A name no skip explains — and a door that was given no
// facts — keeps the text byte for byte.
const skipAt = '2026-12-05T11:43:00.000Z';
const at = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const skipLine = (name: string) => skippedCoach(
  { startedAt: skipAt, skipped: new Map([['slothp', 'incompatible: built for host API 3']]) },
  name,
);
const slothpCoach = `slothp is not loaded — skipped at ${at(skipAt)}: incompatible: built for host API 3. Ask the person to run \`serve --restart\` — a restart ends the work the daemon holds.`;
const remoteSkips = (line?: (name: string) => string) =>
  createRemoteScreens({
    plugins: [notes], builtins: [], disabled: new Set(), untrusted: () => [], starting: () => [], keys: {},
    request: async () => ({ ok: true, text: 'should never be asked' }), log: () => {},
    ...(line ? { skipLine: line } : {}),
  });

test("the missing-plugin refusal of a plugin the daemon skipped carries the daemon's own reason and the fix", async () => {
  const screens = remoteSkips(skipLine);
  // Every render of the missing-plugin refusal is coated — `open`, `ui_open` and `close`
  // name the missing plugin the same way, and all gain the line.
  expect(await screens.open(null, 'slothp:board', {})).toEqual({ ok: false, text: `Not opened: no plugin slothp is loaded.\n${slothpCoach}` });
  expect(await screens.uiOpen('slothp')).toEqual({ ok: false, text: `Not opened: no plugin slothp is loaded.\n${slothpCoach}` });
  expect(await screens.close(null, 'slothp:board')).toEqual({ ok: false, text: `Not closed: no plugin slothp is loaded.\n${slothpCoach}` });
});

test('the same refusal with no matching skip — and a door with no facts — change nothing', async () => {
  const screens = remoteSkips(skipLine);
  expect(await screens.open(null, 'other:board', {})).toEqual({ ok: false, text: 'Not opened: no plugin other is loaded.' });
  expect(await screens.close(null, 'other:board')).toEqual({ ok: false, text: 'Not closed: no plugin other is loaded.' });
  const bare = remoteSkips();
  expect(await bare.open(null, 'slothp:board', {})).toEqual({ ok: false, text: 'Not opened: no plugin slothp is loaded.' });
  expect(await bare.uiOpen('slothp')).toEqual({ ok: false, text: 'Not opened: no plugin slothp is loaded.' });
});
