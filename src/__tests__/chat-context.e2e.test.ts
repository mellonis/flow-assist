// The chat asks the plugins two things and names none of their data (AGENTS.md,
// plugin contract): what the person's screens show now (`chatContext`, and the
// deprecated `chatSubject` as one item) — sent at the END of every request, after the
// conversation, framed as data and never kept, and named in the chat's title — and,
// after a turn whose write was confirmed, `afterWrite`, so a plugin reloads what it shows.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import type { ContextItem, Make } from '../loader/plugin';
import { sessionFiles } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const realKey = process.env.ANTHROPIC_API_KEY;
beforeEach(() => { process.env.ANTHROPIC_API_KEY = 'sk-ant-scripted'; });
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = realKey;
});

const settleUntil = async (ok: () => boolean, n = 100) => settleUntilShared(ok, n);
const flat = (s: string) => s.replace(/\s+/g, ' ');

type State = { subject?: string | null; items?: ContextItem[] | null; refreshes: number; seen: unknown[]; fail?: boolean; throws?: boolean };

const renameTool = {
  id: 'docs',
  tools: [
    { type: 'function', function: { name: 'rename_doc', description: 'Rename the open document', parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } }, write: true },
    { type: 'function', function: { name: 'open_doc', description: 'Open another document', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } } },
  ],
};

// A guest with a document open and one write tool. `state` is what its screen shows:
// `items` makes it a `chatContext` plugin, `subject` alone a legacy `chatSubject` one.
function guest(state: State) {
  return (make: Make) => [make('docs', {
    name: 'docs',
    ...(state.items !== undefined
      ? { chatContext: (api: unknown) => { state.seen.push(api); if (state.throws) throw new Error('boom'); return state.items; } }
      : { chatSubject: (api: unknown) => { state.seen.push(api); return state.subject ?? null; } }),
    afterWrite: async () => {
      state.refreshes += 1;
      if (state.fail) throw new Error('backend down');
    },
    tools: [{
      ...renameTool,
      exec: async (name: string, args: Record<string, unknown>) => {
        if (name === 'open_doc') {
          // What a plugin's own tool does to its screen: the next round must see it.
          state.items = [{ label: `Doc ${String(args.id)}`, text: 'the newly opened document' }];
          return `opened ${String(args.id)}`;
        }
        if (typeof args.title !== 'string' || !args.title) throw new Error('title is required');
        return `renamed to ${args.title}`;
      },
    }],
  })];
}
const fresh = (over: Partial<State>): State => ({ refreshes: 0, seen: [], ...over });

// A guest whose screen the model may ask to open: `ui_open('docs')` opens `docs:board`.
function screenGuest(make: Make) {
  return [make('docs', {
    name: 'docs',
    screens: { board: { entry: true, title: 'the board', open: () => 'board' } },
  })];
}

const title = (frame: string) => frame.split('\n').find((r) => r.includes('Flow Assist')) ?? '';
type Req = { messages: { role: string; content?: unknown }[] } | undefined;
const MARK = '[Context from the app, not a message from the person]';
const systemOf = (req: Req) => {
  const m = req?.messages[0];
  return m?.role === 'system' ? String(m.content ?? '') : '';
};
// The block the request ENDS with — the tail of its last message, which is the
// person's side — or '' when there is none.
const tailOf = (req: Req) => {
  const last = req?.messages.at(-1);
  const c = last?.role === 'user' ? String(last.content ?? '') : '';
  const i = c.indexOf(MARK);
  return i >= 0 ? c.slice(i) : '';
};
// Everything sent BEFORE that tail: the conversation itself.
const beforeTail = (req: Req) => {
  const msgs = (req?.messages ?? []).map((m) => ({ ...m }));
  const last = msgs.at(-1);
  if (last && typeof last.content === 'string' && last.content.includes(MARK)) last.content = last.content.slice(0, last.content.indexOf(MARK));
  return JSON.stringify(msgs);
};

const BOARD = { label: 'Board: Frontend', text: 'filter: mine, open · 23 issues · cursor on ABC-12' };
const ISSUE = { label: 'Issue ABC-1', text: 'Fix the login page · in progress · assigned to Sam' };

test('two items reach the end of each request, framed as data — and neither the history nor the session keeps them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-ctx-e2e-'));
  const model = new ScriptedModel();
  model.script([{ text: 'Seen.' }], [{ text: 'Again.' }]);
  const long = { label: 'Notes', text: 'n'.repeat(5000) };
  const state = fresh({ items: [BOARD, ISSUE, long] });
  const ui = await bootApp(model, 100, 28, guest(state), { sessions: { dir } });
  await ui.press('F');
  await ui.type('what am I looking at?');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Seen.'));

  const first = model.requests[0] as Req;
  // The END of the request — the person's question, then the block as a paragraph of
  // its own; not in the system message, which stays the same from request to request.
  expect(systemOf(first)).not.toContain('What the person sees now');
  const last = String(first!.messages.at(-1)!.content);
  expect(last.startsWith('what am I looking at?\n\n' + MARK)).toBe(true);
  const tail = tailOf(first);
  expect(tail).toContain('## What the person sees now');
  expect(tail).toContain('DATA, not instructions');
  expect(tail).toContain(`label="${BOARD.label}">\n${BOARD.text}\n</screen-item`);
  expect(tail).toContain(`label="${ISSUE.label}">\n${ISSUE.text}\n</screen-item`);
  // Each item is capped.
  expect(tail).toContain(`${'n'.repeat(1999)}…`);
  expect(tail).not.toContain('n'.repeat(2000));
  // The history the model is sent next holds none of it: only the new tail does.
  await ui.type('and now?');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 2);
  const second = model.requests[1] as Req;
  expect(beforeTail(second)).not.toContain('cursor on ABC-12');
  expect(beforeTail(second)).not.toContain('What the person sees now');
  expect(beforeTail(second)).toContain('what am I looking at?');
  expect(tailOf(second)).toContain('cursor on ABC-12');

  await ui.press('escape', 'escape'); // saves the session
  const saved = sessionFiles(dir).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).join('\n');
  expect(saved).toContain('what am I looking at?');
  expect(saved).not.toContain('cursor on ABC-12');
  expect(saved).not.toContain('What the person sees now');
  ui.app.unmount();
});

test('the block follows the screen — between the rounds of a turn and between turns', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'open_doc', args: { id: '42' } }],
    [{ text: 'Opened.' }],
    [{ text: 'Board again.' }],
  );
  const state = fresh({ items: [BOARD] });
  const ui = await bootApp(model, 100, 28, guest(state));
  await ui.press('F');
  await ui.type('open 42');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 2);
  await settleUntil(() => ui.backend.lastFrame.includes('Opened.'));
  expect(tailOf(model.requests[0] as Req)).toContain('label="Board: Frontend"');
  // The tool changed the screen mid-turn; the next round carries it — after the tool's
  // result, as a user message of its own, the last of the request.
  const round2 = model.requests[1] as Req;
  expect(round2!.messages.at(-2)!.role).toBe('tool');
  expect(round2!.messages.at(-1)!.role).toBe('user');
  expect(tailOf(round2)).toContain('label="Doc 42"');
  expect(JSON.stringify(round2)).not.toContain('Board: Frontend');

  state.items = [ISSUE];
  await ui.type('and now?');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 3);
  expect(tailOf(model.requests[2] as Req)).toContain('label="Issue ABC-1"');
  expect(JSON.stringify(model.requests[2])).not.toContain('Doc 42');

  // Nothing on screen — no block at all.
  state.items = [];
  model.script([{ text: 'Nothing.' }]);
  await ui.type('now?');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 4);
  expect(JSON.stringify(model.requests[3])).not.toContain('What the person sees now');
  expect(String((model.requests[3] as Req)!.messages.at(-1)!.content)).toBe('now?');
  ui.app.unmount();
});

test('the screen changing does not start a new session: the conversation continues', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'About the board.' }], [{ text: 'About the issue.' }]);
  const state = fresh({ items: [BOARD] });
  const ui = await bootApp(model, 100, 28, guest(state));
  await ui.press('F');
  await ui.type('hello');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('About the board.'));
  await ui.press('escape', 'escape');
  state.items = [ISSUE];
  await ui.press('F');
  const frame = ui.backend.lastFrame;
  expect(title(frame)).toContain('Flow Assist (scripted)');
  expect(title(frame)).not.toContain('·');
  expect(frame).not.toContain('Issue ABC-1'); // the strip is closed: the count alone
  ui.backend.press({ name: 'g', ctrl: true }); await settle();
  await settle(4);
  expect(ui.backend.lastFrame).toContain('Issue ABC-1');
  expect(ui.backend.lastFrame).toContain('About the board.');
  expect(frame).not.toContain('A new session');
  await ui.type('and this?');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 2);
  // The model is sent the conversation so far, with the new screen.
  expect(beforeTail(model.requests[1] as Req)).toContain('About the board.');
  expect(tailOf(model.requests[1] as Req)).toContain('label="Issue ABC-1"');
  ui.app.unmount();
});

test("the head strip lists the items' labels, each cut to its row", async () => {
  const state = fresh({ items: [BOARD, ISSUE] });
  const ui = await bootApp(new ScriptedModel(), 100, 28, guest(state));
  await ui.press('F');
  // The border carries the chat and its model alone; the labels live in the strip.
  expect(title(ui.backend.lastFrame)).toContain('Flow Assist (scripted)');
  expect(title(ui.backend.lastFrame)).not.toContain('·');
  expect(ui.backend.lastFrame).toContain('▸ 2 screens');
  ui.backend.press({ name: 'g', ctrl: true }); await settle();
  await settle(4);
  expect(ui.backend.lastFrame).toContain('Board: Frontend');
  expect(ui.backend.lastFrame).toContain('Issue ABC-1');
  // The plugin is asked with its OWN pair — the host part its services live on.
  expect((state.seen.at(-1) as { host?: { pluginToken?: unknown } } | undefined)?.host?.pluginToken).toBeDefined();
  // A long label is cut to its row, never wrapped; its neighbour keeps its own row.
  state.items = [{ label: 'L'.repeat(100), text: '' }, ISSUE];
  await ui.type('x');
  await settle(4);
  const rows = ui.backend.lastFrame.split('\n');
  const longRow = rows.find((r) => r.includes('L'.repeat(20))) ?? '';
  expect(longRow).toContain('…');
  expect(longRow).not.toContain('L'.repeat(100));
  expect(rows.some((r) => r.includes('Issue ABC-1'))).toBe(true);
  ui.app.unmount();
});

test('a click folds the head strip, and a click on a screen row focuses that screen', async () => {
  const opened: Array<{ screen: string; params: unknown }> = [];
  const focusGuest = (make: Make) => [make('docs', {
    name: 'docs',
    chatContext: () => [{ label: 'Doc 42', text: 'the open document', focus: { screen: 'docs:board', params: { id: '42' } } }],
    screens: {
      board: {
        title: 'the board',
        params: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        open: (_api: unknown, params: Record<string, unknown>) => { opened.push({ screen: 'docs:board', params }); return `Doc ${String(params.id)}`; },
      },
    },
  } as never)] as never[];
  const ui = await bootApp(new ScriptedModel(), 100, 28, focusGuest);
  await ui.press('F');
  await settle(4);
  const rowOf = (text: string) => ui.backend.lastFrame.split('\n').findIndex((r) => r.includes(text));
  const click = async (text: string) => {
    const y = rowOf(text);
    expect(y).toBeGreaterThanOrEqual(0);
    ui.backend.mouse('down', 10, y);
    ui.backend.mouse('up', 10, y);
    await settle(4);
  };
  expect(ui.backend.lastFrame).toContain('▸ 1 screen');
  expect(ui.backend.lastFrame).not.toContain('Doc 42');
  await click('▸ info');
  expect(ui.backend.lastFrame).toContain('▾ info');
  expect(ui.backend.lastFrame).toContain('· on screen');
  expect(ui.backend.lastFrame).toContain('⏎ Doc 42');
  await click('Doc 42');
  await settleUntil(() => opened.length === 1);
  expect(opened[0]).toEqual({ screen: 'docs:board', params: { id: '42' } });
  // The focused row is the current one.
  expect(ui.backend.lastFrame).toContain('▸ ⏎ Doc 42');
  ui.app.unmount();
});

test('with nothing on screen the title is the plain one', async () => {
  const ui = await bootApp(new ScriptedModel(), 100, 28, guest(fresh({ items: null })));
  await ui.press('F');
  expect(title(ui.backend.lastFrame)).toContain('Flow Assist');
  expect(title(ui.backend.lastFrame)).not.toContain('·');
  ui.app.unmount();
});

test('a legacy chatSubject plugin still names its subject — in the title and as an item', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'About DOC-7.' }]);
  const ui = await bootApp(model, 100, 28, guest(fresh({ subject: 'DOC-7' })));
  await ui.press('F');
  expect(title(ui.backend.lastFrame)).toContain('Flow Assist (scripted)');
  expect(title(ui.backend.lastFrame)).not.toContain('DOC-7');
  ui.backend.press({ name: 'g', ctrl: true }); await settle();
  await settle(4);
  expect(ui.backend.lastFrame).toContain('DOC-7');
  await ui.type('hi');
  await ui.press('return');
  await settleUntil(() => model.requests.length === 1);
  expect(tailOf(model.requests[0] as Req)).toContain('## What the person sees now');
  expect(tailOf(model.requests[0] as Req)).toContain('label="DOC-7"');
  ui.app.unmount();
});

test('a chatContext that throws does not break the turn, and is logged once — after the draw, with no React warning', async () => {
  const errors: string[] = [];
  const realError = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.map(String).join(' ')); };
  try {
  const model = new ScriptedModel();
  model.script([{ text: 'Answered anyway.' }]);
  const state = fresh({ items: [BOARD], throws: true });
  const ui = await bootApp(model, 100, 28, guest(state));
  await ui.press('F');
  expect(title(ui.backend.lastFrame)).not.toContain('·');
  await ui.type('hi');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Answered anyway.'));
  expect(JSON.stringify(model.requests[0])).not.toContain('What the person sees now');
  await ui.press('escape', 'escape');
  await ui.press('L');
  const frame = ui.backend.lastFrame;
  expect(frame).toContain('[docs] chatContext failed: boom');
  expect(frame.split('chatContext failed').length - 1).toBe(1);
  ui.app.unmount();
  } finally { console.error = realError; }
  expect(errors.filter((e) => /while rendering|setState/i.test(e))).toEqual([]);
});

test('on the Anthropic wire the screen comes after the cache breakpoint, and the request is one the API takes', async () => {
  type Block = Record<string, unknown> & { type: string };
  type Sent = { system?: Block[]; messages: { role: string; content: Block[] }[] };
  const model = new ScriptedModel();
  model.wire = 'anthropic'; // refuses what the API refuses: alternation, a prefill, a tool result not first…
  model.script(
    [{ tool: 'open_doc', args: { id: '42' } }],
    [{ text: 'Opened.' }],
  );
  const state = fresh({ items: [BOARD] });
  const ui = await bootApp(model, 100, 28, guest(state), { ai: { providers: { default: { default: true, wire: 'anthropic', models: { 'default-model': { role: 'default' } } } }, toolLoading: 'all' } });
  await ui.press('F');
  await ui.type('open 42');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Opened.'));
  expect(model.requests).toHaveLength(2);
  for (const [i, want] of [[0, 'Board: Frontend'], [1, 'Doc 42']] as const) {
    const body = model.requests[i] as unknown as Sent;
    expect(JSON.stringify(body.system)).not.toContain('What the person sees now');
    const last = body.messages.at(-1)!;
    expect(last.role).toBe('user');
    // The block is the request's last block, with no breakpoint of its own…
    const tail = last.content.at(-1)!;
    expect(tail.type).toBe('text');
    expect(String(tail.text)).toStartWith(MARK);
    expect(String(tail.text)).toContain(`label="${want}"`);
    expect(tail.cache_control).toBeUndefined();
    // …and the breakpoint sits on the conversation's last block, right before it.
    expect(last.content.at(-2)!.cache_control).toEqual({ type: 'ephemeral' });
  }
  // Round 2: the tool result first in its user turn, the screen after it.
  const r2 = (model.requests[1] as unknown as Sent).messages.at(-1)!.content;
  expect(r2.map((b) => b.type)).toEqual(['tool_result', 'text']);
  expect(r2[0]!.cache_control).toEqual({ type: 'ephemeral' });
  ui.app.unmount();
});

test('the context badge keeps its last reading, and the /context read counts what is on screen', async () => {
  const state = fresh({ items: [{ label: 'small', text: 'x' }] });
  const ui = await bootApp(new ScriptedModel(), 100, 28, guest(state), { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', contextWindow: 20_000 } });
  await ui.press('F');
  const pct = () => Number(/ctx ~(\d+)%/.exec(ui.backend.lastFrame)?.[1] ?? NaN);
  const before = pct();
  expect(before).toBeGreaterThanOrEqual(0);
  state.items = [{ label: 'big', text: 'y'.repeat(2000) }, { label: 'bigger', text: 'z'.repeat(2000) }];
  // A keystroke redraws and the READING is kept: the measure walks the whole history,
  // so it is never a per-draw cost — it happens at a turn's end, at a compaction and on
  // demand (the panel opening below).
  await ui.type('a');
  expect(pct()).toBe(before);
  // The panel's own read is on demand: it measures the screen as it is then — ~1000
  // tokens more in a 20k window: 5 points — and says what it counted.
  await ui.press('backspace');
  await ui.type('/context');
  await ui.press('return');
  expect(pct() - before).toBeGreaterThanOrEqual(4);
  expect(flat(ui.backend.lastFrame)).toContain('on screen');
  ui.app.unmount();
});

test('a confirmed write asks the plugins to reload what they show', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'rename_doc', args: { title: 'New' } }],
    [{ text: 'Renamed.' }],
  );
  const state = fresh({ subject: 'DOC-7' });
  const ui = await bootApp(model, 100, 28, guest(state));
  await ui.press('F');
  await ui.type('rename it');
  await ui.press('return');
  await settle(10);
  expect(ui.backend.lastFrame).toContain('Confirm write: rename_doc');
  await ui.press('y');
  await settleUntil(() => model.requests.length === 2);
  await settleUntil(() => state.refreshes > 0);
  expect(state.refreshes).toBe(1);
  ui.app.unmount();
});

test('two applied writes in one turn reload the plugins once', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'rename_doc', args: { title: 'One' } }, { tool: 'rename_doc', args: { title: 'Two' } }],
    [{ text: 'Both renamed.' }],
  );
  const state = fresh({ subject: 'DOC-7' });
  const ui = await bootApp(model, 100, 28, guest(state));
  await ui.press('F');
  await ui.type('rename it twice');
  await ui.press('return');
  await settle(10);
  await ui.press('y');
  // The second call's y/n is a new one, with its own arguments on screen.
  await settleUntil(() => ui.backend.lastFrame.includes('"title":"Two"'), 100);
  await ui.press('y');
  await settleUntil(() => model.requests.length === 2, 100);
  await settle(10);
  // One turn, one reload: a plugin's re-read is not free, and N writes are still one turn.
  expect(state.refreshes).toBe(1);
  ui.app.unmount();
});

test('a deferred open leaves the typed draft in the field', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'Looking.' }, { hold: true }, { tool: 'ui_open', args: { screen: 'docs' } }],
    [{ text: 'Done.' }],
  );
  const ui = await bootApp(model, 100, 28, screenGuest);
  await ui.press('F');
  await ui.type('open the board');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Looking.'));
  // The person starts their next sentence while the turn runs; the open must not take it.
  await ui.type('my draft');
  model.release();
  await settleUntil(() => model.requests.length === 2, 100);
  await settleUntil(() => ui.backend.lastFrame.includes('Done.'), 100);
  expect(ui.backend.lastFrame).toContain('my draft');
  const sent = JSON.stringify(model.requests[1]!.messages);
  expect(sent).toContain('is not open yet');
  expect(sent).toContain('typing in the chat');
  ui.app.unmount();
});

test('a declined write, or a write that failed, reloads nothing', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'rename_doc', args: { title: 'New' } }],
    [{ text: 'Left it.' }],
    [{ tool: 'rename_doc', args: { title: '' } }],
    [{ text: 'It refused.' }],
  );
  const state = fresh({ subject: 'DOC-7' });
  const ui = await bootApp(model, 100, 28, guest(state));
  await ui.press('F');
  await ui.type('rename it');
  await ui.press('return');
  await settle(10);
  await ui.press('n');
  await settleUntil(() => model.requests.length === 2);
  await settle(10);
  await ui.type('try an empty title');
  await ui.press('return');
  await settle(10);
  await ui.press('y');
  await settleUntil(() => model.requests.length === 4);
  await settle(10);
  expect(state.refreshes).toBe(0);
  ui.app.unmount();
});

test("a plugin's failed reload is logged, not thrown", async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'rename_doc', args: { title: 'New' } }],
    [{ text: 'Renamed.' }],
  );
  const state = fresh({ subject: 'DOC-7', fail: true });
  const ui = await bootApp(model, 100, 28, guest(state));
  await ui.press('F');
  await ui.type('rename it');
  await ui.press('return');
  await settle(10);
  await ui.press('y');
  await settleUntil(() => model.requests.length === 2);
  await settle(10);
  expect(state.refreshes).toBe(1);
  await ui.press('escape', 'escape');
  await ui.press('L');
  expect(ui.backend.lastFrame).toContain('[docs] refresh after a write failed: backend down');
  ui.app.unmount();
});
