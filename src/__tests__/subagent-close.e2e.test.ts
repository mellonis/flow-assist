// `/subagent close`: the person ends a sleeping subagent and everything it started, and a
// working one is refused naming it — stop it first (ask-children-spec.md (subagent
// command)). The listing reads a paused child `sleeping` and a closed one `closed`
// under ended: one story from the pause to the end. The real app on the scripted model;
// a child is held with `{ hold: true }` until the test lets it go.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil, type Turn } from './helpers/scripted';
import { stripUp } from './helpers/work-panel';
import { parseSubagentLine } from '../assistant/subagent-command.ts';
import { unguardConfigFiles, resetSessionConfig } from '../config/load.ts';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  unguardConfigFiles();
  resetSessionConfig();
});

type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
const rowsOf = (ui: UI) => frameOf(ui).split('\n');
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
// Every journal under a sessions directory, joined: the end rows a pause and a close keep.
const journalOf = (sessions: string) => {
  const out: string[] = [];
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (f.endsWith('.log.jsonl')) out.push(fs.readFileSync(f, 'utf8')) } };
  walk(sessions);
  return out.join('\n');
};

// A booted chat with one held child per mark, told apart by the prompt it was given.
// Docked on the right of a terminal 60 columns wider: a chat with the whole terminal
// covers the line a toast draws on, and these tests read the notices a close and a stop
// toast there. The panel is clamped to 140 columns, so the chat keeps the area its rows
// were written against.
async function chatWith(marks: string[]) {
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-close-s-'));
  const model = new ScriptedModel();
  const children = marks.map((mark) => {
    const child = model.when((req) => firstUser(req).includes(mark));
    child.script([{ hold: true }, { text: `${mark} said it` }]);
    return child;
  });
  const ui = await bootApp(model, 200, 34, undefined, { sessions: { dir: sessions }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false }, plugins: { assistant: { mode: 'panel', panel: { side: 'right', size: 80 } } } }, { toastMs: 10_000 });
  await ui.press('F');
  return { children, ui, sessions };
}

// As `chatWith`, on the ANTHROPIC wire — the wire a scripted child's turn fails on:
// the provider's error event ends the stream and the child's run reports `failed`. The
// wire's token variable is the test's to set around its whole body (a child's turn
// builds its request long after the boot).
// The turns of child i are `turns[i]` — a LIST of that child's turns, each a step list.
async function anthroChatWith(marks: string[], turns: Turn[][] = []) {
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-close-f-'));
  const model = new ScriptedModel();
  model.wire = 'anthropic';
  const children = marks.map((mark, i) => {
    const child = model.when((req) => firstUser(req).includes(mark));
    child.script(...(turns[i] ?? [{ error: { type: 'invalid_request_error', message: 'the provider refused' } }]));
    return child;
  });
  const ui = await bootApp(model, 200, 34, undefined, { sessions: { dir: sessions }, ai: { providers: { default: { default: true, wire: 'anthropic', models: { 'default-model': { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false }, plugins: { assistant: { mode: 'panel', panel: { side: 'right', size: 80 } } } }, { toastMs: 10_000 });
  await ui.press('F');
  return { children, ui, sessions };
}

test('`close` as the first word of the line is the close command', () => {
  expect(parseSubagentLine('close 2')).toEqual({ kind: 'close', target: '2' });
});

test('/subagent close 2 ends a sleeping subagent: the listing reads `sleeping` before and `closed` under ended after, and the journal keeps both end rows', async () => {
  const { children: [a, b], ui, sessions } = await chatWith(['CLOA', 'CLOB']);
  await ask(ui, '/subagent CLOA do it');
  await settleUntil(() => a!.held);
  await ask(ui, '/subagent CLOB do it');
  await settleUntil(() => b!.held);
  await ask(ui, '/subagent');
  await settleUntil(() => rowsOf(ui).some((r) => /2 · clob-do-it · working/.test(r)));
  // The pause: the second one sleeps and its row says `sleeping` — never the `stopped`
  // word, and never a bare `idle`.
  await ask(ui, '/subagent stop 2');
  await settleUntil(() => frameOf(ui).includes('clob-do-it stopped:'));
  await ask(ui, '/subagent');
  await settleUntil(() => rowsOf(ui).some((r) => /2 · clob-do-it · sleeping/.test(r)));
  const sleeping = rowsOf(ui).filter((r) => /clob-do-it/.test(r));
  expect(sleeping.some((r) => /2 · clob-do-it · sleeping/.test(r))).toBe(true);
  expect(sleeping.some((r) => /clob-do-it · (idle|stopped)/.test(r))).toBe(false);
  // The close ends it: the person's verb names the child, and the listing reads the end
  // it had — `closed`, under ended — while the working one goes on with its number.
  await ask(ui, '/subagent close 2');
  await settleUntil(() => frameOf(ui).includes('«clob-do-it» closed'));
  expect(frameOf(ui)).toContain('«clob-do-it» closed');
  await ask(ui, '/subagent');
  await settleUntil(() => rowsOf(ui).some((r) => /clob-do-it · closed/.test(r)));
  const rows = rowsOf(ui);
  expect(rows.some((r) => /^cloa-do-it · closed/.test(r.trim()))).toBe(false);
  expect(rows.some((r) => /1 · cloa-do-it · working/.test(r))).toBe(true);
  expect(rows.some((r) => /clob-do-it · closed/.test(r))).toBe(true);
  // The pause row and the close row both stay in the journal — the words on the surfaces
  // fold them; the record never loses either act.
  const journal = journalOf(sessions);
  expect(journal).toMatch(/"outcome":"stopped"/);
  expect(journal).toMatch(/"outcome":"closed"/);
  ui.app.unmount();
}, 20_000);

test('a node paused from the watch reads the end record when the close lands: the watch says `ended: closed`, never `ended: stopped`', async () => {
  // A task the model started (its own close may end it), held at its work; the person
  // watches it from the work strip. The chat docks as in `chatWith`, so its stop's toast
  // is read too.
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-close-w-'));
  const model = new ScriptedModel();
  const task = model.when((req) => firstUser(req).includes('CLOE'));
  task.script([{ hold: true }, { text: 'the report' }]);
  model.script(
    [{ tool: 'subagent', args: { task: 'CLOE do it', label: 'cloe-do-it' } }, { text: 'started' }],
    [{ hold: true }, { tool: 'subagent', args: { op: 'close', target: 'cloe-do-it' } }, { text: 'kept its word' }],
  );
  const ui = await bootApp(model, 200, 34, undefined, { sessions: { dir: sessions }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false }, plugins: { assistant: { mode: 'panel', panel: { side: 'right', size: 80 } } } }, { toastMs: 10_000 });
  await ui.press('F');
  await ask(ui, 'run it');
  await settleUntil(() => task.held);
  await ask(ui, 'close it when it sleeps');
  await settleUntil(() => model.held);
  // The watch on the task's row: x asks and y pauses — the stop answers the pause.
  await ui.press('down');
  await settleUntil(() => stripUp(ui));
  await ui.press('return');
  await settle(4);
  expect(frameOf(ui)).toContain('Flow Assist (scripted) · cloe-do-it');
  await ui.press('x');
  await settleUntil(() => frameOf(ui).includes('stop cloe-do-it? y yes · n no'));
  await ui.press('y');
  await settleUntil(() => frameOf(ui).includes('■ cloe-do-it stopped'));
  // The close comes from the turn already in flight; the watch reads where the child
  // ended — its end record — and never the pause it was closed from.
  model.release();
  await settleUntil(() => frameOf(ui).includes('ended: closed'));
  expect(frameOf(ui)).toContain('ended: closed');
  expect(frameOf(ui)).not.toContain('ended: stopped');
  ui.app.unmount();
}, 20_000);

test('/subagent close on a working one prints «label» is working — stop it first, and nothing ends', async () => {
  const { children: [a], ui } = await chatWith(['CLOD']);
  await ask(ui, '/subagent CLOD do it');
  await settleUntil(() => a!.held);
  await ask(ui, '/subagent');
  await settleUntil(() => rowsOf(ui).some((r) => /1 · clod-do-it · working/.test(r)));
  await ask(ui, '/subagent close 1');
  await settleUntil(() => frameOf(ui).includes('«clod-do-it» is working — stop it first'));
  expect(frameOf(ui)).toContain('«clod-do-it» is working — stop it first');
  // The refusal closed nothing: the child is at its work and the listing goes on naming it.
  expect(a!.held).toBe(true);
  await ask(ui, '/subagent');
  await settleUntil(() => rowsOf(ui).some((r) => /1 · clod-do-it · working/.test(r)));
  expect(frameOf(ui)).not.toMatch(/clod-do-it · closed/);
  ui.app.unmount();
}, 20_000);

// A failed child's close hands over its last words — the one line the person's toast
// and the model's op result both read. One that never said anything closes as today.
test('a failed child\'s close says what it last said; one that never spoke closes bare', async () => {
  const realKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-scripted';
  try {
    // CLOF answers its first turn, then fails the resume the person tells it; CLOG fails
    // its only turn, having said nothing. Each child's entry is the list of its turns.
    // An invalid_request error is a 400: it fails the turn at once, never retried.
    const refused = { error: { type: 'invalid_request_error', message: 'the provider refused' } };
    const { ui } = await anthroChatWith(['CLOF', 'CLOG'], [
      [[{ text: 'the report' }], [refused]],
      [[refused]],
    ]);    await ask(ui, '/subagent CLOF do it');
    await settleUntil(() => frameOf(ui).includes('◆ clof-do-it finished:'));
    await ask(ui, '/subagent tell clof-do-it again');
    await settleUntil(() => frameOf(ui).includes('◆ clof-do-it failed:'));
    await settleUntil(() => frameOf(ui).includes('◆ clof-do-it failed:'));
    await ask(ui, '/subagent CLOG fail');
    await settleUntil(() => frameOf(ui).includes('◆ clog-fail failed:'));
    // The failed child that spoke hands over its last words in the close's own toast.
    await ask(ui, '/subagent close clof-do-it');
    await settleUntil(() => frameOf(ui).includes('«clof-do-it» closed — last said: the report'));
    // The one that never spoke closes with today's one line.
    await ask(ui, '/subagent close clog-fail');
    await settleUntil(() => frameOf(ui).includes('«clog-fail» closed'));
    expect(frameOf(ui)).toContain('«clog-fail» closed');
    expect(frameOf(ui)).not.toContain('«clog-fail» closed — last said:');
    ui.app.unmount();
  } finally {
    if (realKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = realKey;
  }
}, 30_000);
