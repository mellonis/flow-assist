// `/subagent tell <n|name> <text>`: the person writes to a subagent they started (ask-children-spec.md
// (subagent command)). The real app on the scripted model; a child's requests are told
// from the session's by the first user message, which is its task for its whole life.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
// Everything on screen as one line: a message that wraps across rows (an error in the
// chat, a toast) is one sentence to a test.
const chatText = (ui: UI) => frameOf(ui).split('\n')
  .map((l) => l.replace(/[╭-╯│]/g, ' ').trim())
  .filter(Boolean).join(' ');
const rowsOf = (ui: UI) => frameOf(ui).split('\n');
// The last `/subagent` listing's line for a node: the transcript keeps every listing above.
const lastListing = (ui: UI, label: string) => rowsOf(ui).filter((r) => r.includes(`· ${label} ·`)).at(-1) ?? '';
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
// A refused command stays in the field to be fixed: this takes it out.
async function wipe(ui: UI, text: string) { for (let i = 0; i < text.length; i++) ui.backend.press({ name: 'backspace' }); await settle(); }
const dirOf = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fa-tell-'));

// A booted chat, open. `marks` each get a scripted child; `main` is the session's script.
async function chat(marks: { mark: string; turns: Parameters<ScriptedModel['script']> }[], main?: Parameters<ScriptedModel['script']>) {
  const model = new ScriptedModel();
  const children = marks.map(({ mark, turns }) => {
    const child = model.when((req) => firstUser(req).includes(mark));
    child.script(...turns);
    return child;
  });
  if (main) model.script(...main);
  // Docked on the right: a chat with the whole terminal covers the line a toast draws
  // on, and these tests read the message a `/subagent tell` says on it.
  const ui = await bootApp(model, 140, 34, undefined, { sessions: { dir: dirOf() }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false }, plugins: { assistant: { mode: 'panel', panel: { side: 'right' } } } }, { toastMs: 10_000 });
  await ui.press('F');
  return { model, children, ui };
}

test('a message to an idle subagent runs a turn of it: the answer is another row of the session, and the resting child folds until list all shows it', async () => {
  const { children: [child], ui } = await chat([{ mark: 'TALK-ONE', turns: [[{ text: 'the first reply' }], [{ text: 'the second reply' }]] }]);
  await ask(ui, '/subagent TALK-ONE go');
  await settleUntil(() => chatText(ui).includes('◆ talk-one-go finished:'));
  await ask(ui, '/subagent');
  // The child's first run delivered an answer: it rests folded behind the summary line,
  // and `list all` draws the row with its number.
  await settleUntil(() => chatText(ui).includes('◦ 1 children resting'));
  await ask(ui, '/subagent list all');
  await settleUntil(() => lastListing(ui, 'talk-one-go').includes('sleeping'));
  await ask(ui, '/subagent tell 1 and once more?');
  await settleUntil(() => child!.requests.length === 2);
  // Its second answer rides up like the first: another `◆` row of the session, and the
  // `done` toast is what is left of the tell's notice.
  await settleUntil(() => chatText(ui).includes('◆ talk-one-go finished: the second reply'));
  expect(frameOf(ui).match(/◆ talk-one-go finished:/g)).toHaveLength(2);
  await ask(ui, '/subagent');
  // The second run delivered too: the child rests folded on.
  await settleUntil(() => chatText(ui).includes('◦ 1 children resting'));
  // The task is the first message in both requests; the tell is a turn of the person's.
  expect(firstUser(child!.requests[1]!)).toBe("The person's task: TALK-ONE go");
  const said = (child!.requests[1]!.messages as Array<{ role: string; content?: unknown }>).filter((m) => m.role === 'user');
  expect(said.map((m) => m.content)).toEqual(["The person's task: TALK-ONE go", 'and once more?']);
  // Its sleeping row is folded in the strip until `a` shows every row, and ⏎ on it opens
  // the watch: the answer is read there.
  await ui.press('down');
  await ui.press('a');
  await ui.press('return');
  await settleUntil(() => frameOf(ui).includes('Flow Assist (scripted) · talk-one-go'));
  await settleUntil(() => chatText(ui).includes('the second reply'));
  expect(chatText(ui)).toContain('and once more?');
  await ui.press('escape');
  await settle(4);
  await ask(ui, '/subagent list all');
  // The read cleared the `answered` badge, never the fold: the drawn row says sleeping.
  await settleUntil(() => lastListing(ui, 'talk-one-go').includes('sleeping'));
  expect(lastListing(ui, 'talk-one-go')).toContain('sleeping');
  ui.app.unmount();
});

test('an answer that lands while its subagent is watched is read there: the listing does not say answered afterwards', async () => {
  const { children: [child], ui } = await chat([{ mark: 'SEEN-ONE', turns: [[{ text: 'first' }], [{ hold: true }, { text: 'read as it came' }]] }]);
  await ask(ui, '/subagent SEEN-ONE go');
  await settleUntil(() => chatText(ui).includes('◆ seen-one-go finished:'));
  await ask(ui, '/subagent tell seen-one-go next please');
  await settleUntil(() => child!.held);
  // Its row is in the strip while it works: ⏎ there watches it.
  await ui.press('down');
  await ui.press('return');
  await settle(4);
  child!.release();
  await settleUntil(() => chatText(ui).includes('read as it came'));
  await settle(6);
  await ui.press('escape');
  await settle(4);
  await ask(ui, '/subagent');
  // Its last run delivered an answer: the child rests folded. The landing was read on
  // screen, so the row `list all` draws says sleeping, never answered.
  await settleUntil(() => chatText(ui).includes('◦ 1 children resting'));
  await ask(ui, '/subagent list all');
  await settleUntil(() => lastListing(ui, 'seen-one-go').includes('sleeping'));
  expect(lastListing(ui, 'seen-one-go')).toContain('sleeping');
  ui.app.unmount();
});

test('a message to a working subagent is queued, a notice says so, and it reaches the subagent at its next step', async () => {
  const { children: [child], ui } = await chat([{ mark: 'BUSY-ONE', turns: [[{ hold: true }, { tool: 'datetime', args: {} }], [{ text: 'saw the note' }]] }]);
  await ask(ui, '/subagent BUSY-ONE go');
  await settleUntil(() => child!.held);
  await ask(ui, '/subagent tell busy-one-go mind the clock');
  await settleUntil(() => chatText(ui).includes('«busy-one-go» is working — your message reaches it at its next step'));
  child!.release();
  await settleUntil(() => chatText(ui).includes('◆ busy-one-go finished:'));
  expect(child!.requests).toHaveLength(2);
  expect(JSON.stringify(child!.requests[1]!.messages)).toContain('mind the clock');
  ui.app.unmount();
});

test('a message to an unknown is refused with a notice, an empty one with the usage; a task and a stopped subagent take it', async () => {
  const { children: [sub, task], ui } = await chat([
    { mark: 'REFU-SUB', turns: [[{ text: 'ok' }], [{ text: 'woken' }]] },
    { mark: 'REFU-TASK', turns: [[{ hold: true }, { text: 'task ok' }]] },
  ], [[{ tool: 'subagent', args: { task: 'REFU-TASK go', label: 'refu-task' } }], [{ text: 'started' }]]);
  await ask(ui, '/subagent REFU-SUB go');
  await settleUntil(() => chatText(ui).includes('◆ refu-sub-go finished:'));
  await ask(ui, 'run it');
  await settleUntil(() => task!.held);
  // Unknown name, and a number with no listing.
  await ask(ui, '/subagent tell nobody hello');
  await settleUntil(() => chatText(ui).includes('no subagent «nobody»'));
  expect(chatText(ui)).toContain('no subagent «nobody»');
  await wipe(ui, '/subagent tell nobody hello');
  await ask(ui, '/subagent tell 7 hello');
  await settleUntil(() => chatText(ui).includes('no subagent numbered 7'));
  expect(chatText(ui)).toContain('no subagent numbered 7');
  await wipe(ui, '/subagent tell 7 hello');
  // No text, no target.
  await ask(ui, '/subagent tell refu-sub-go');
  await settleUntil(() => chatText(ui).includes('takes a number from the list or a name, then the message'));
  expect(chatText(ui)).toContain('takes a number from the list or a name, then the message');
  await wipe(ui, '/subagent tell refu-sub-go');
  // A task takes the message for its next step.
  await ask(ui, '/subagent tell refu-task hello');
  await settleUntil(() => chatText(ui).includes('«refu-task» is working — your message reaches it at its next step'));
  expect(chatText(ui)).toContain('«refu-task» is working — your message reaches it at its next step');
  await wipe(ui, '/subagent tell refu-task hello');
  // A stopped subagent sleeps and takes the message at once, waking on it; its answer
  // rides up as a row of the session.
  await ask(ui, '/subagent stop refu-sub-go');
  await settle(6);
  await ask(ui, '/subagent tell refu-sub-go hello');
  expect(frameOf(ui)).not.toContain('has ended');
  await settleUntil(() => sub!.requests.length === 2);
  await settleUntil(() => chatText(ui).includes('refu-sub-go finished: woken'));
  task!.release();
  ui.app.unmount();
});

test('a name that two live children answer to is refused, naming their numbers', async () => {
  const { children: [a, b], ui } = await chat([
    { mark: 'DUPA', turns: [[{ hold: true }, { text: 'a ok' }]] },
    { mark: 'DUPB', turns: [[{ hold: true }, { text: 'b ok' }]] },
  ], [[{ tool: 'subagent', args: { task: 'DUPB go', label: 'dupa-go' } }], [{ text: 'started' }]]);
  await ask(ui, '/subagent DUPA go');
  await ask(ui, 'run it');
  await settleUntil(() => a!.held && b!.held);
  await ask(ui, '/subagent tell dupa-go hello');
  await settleUntil(() => chatText(ui).includes('«dupa-go» names more than one subagent — use a number: 1, 2'));
  expect(chatText(ui)).toContain('«dupa-go» names more than one subagent — use a number: 1, 2');
  a!.release(); b!.release();
  ui.app.unmount();
});
