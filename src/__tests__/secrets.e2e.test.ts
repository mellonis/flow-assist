// A known secret through the real app: a tool that returns a configured token, and a
// model that repeats it — the model's next request, the frame, the session file and
// the journal all hold `‹secret NAME›`, never the value.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SECRET_NAME_RE, isSystemVariable, setActiveSecrets } from '../assistant/secrets.ts';
import type { Make } from '../loader/plugin.ts';
import { ScriptedModel, bootApp, settleUntil as settleUntilShared } from './helpers/scripted';
import { listTree, sessionFiles } from './helpers/session-files';

const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.e2e-wiki-token-body.signature-part';
import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
// The world these pins stand in: the harness's own `LLM_TOKEN` and the tokens the tests
// set — full stop. The known set is built from every secret-shaped NAME in the process
// environment (`buildSecretSet` reads `SECRET_NAME_RE`), and the shell running these
// tests may carry tokens of its own that grow the list the pins name. Stripped at the
// file's edge; given back after. (The old truth: this file assumed a world with only
// its own tokens in it.)
const foreign: Array<[string, string]> = [];
beforeEach(() => {
  for (const k of Object.keys(process.env)) {
    if (k === 'LLM_TOKEN' || k === 'WIKI_TOKEN' || isSystemVariable(k) || !SECRET_NAME_RE.test(k) || process.env[k] === undefined) continue;
    foreign.push([k, process.env[k]!]);
    delete process.env[k];
  }
});
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.WIKI_TOKEN;
  setActiveSecrets(null);
  while (foreign.length) {
    const [k, v] = foreign.pop()!;
    process.env[k] = v;
  }
});

const settleUntil = async (ok: () => boolean, n = 200) => settleUntilShared(ok, n);

// A guest whose read tool answers with the environment it sees, token and all.
const wiki = (make: Make) => make('wiki', {
  tools: [{
    id: 'wiki',
    tools: [{ type: 'function', function: { name: 'wiki_env', description: 'Show the wiki settings.', parameters: { type: 'object', properties: {} } } }],
    exec: async () => `WIKI_TOKEN=${process.env.WIKI_TOKEN}`,
  }],
} as never);

test('a configured token a tool returns reaches the model, the screen, the session and the journal as ‹secret NAME›', async () => {
  process.env.WIKI_TOKEN = TOKEN;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-secrets-e2e-'));
  const model = new ScriptedModel();
  model.script(
    [{ text: 'Next: read the settings', tool: 'wiki_env', args: {} }],
    [{ text: `The token is ${TOKEN.slice(0, 20)}` }, { text: `${TOKEN.slice(20)} — done.` }],
  );
  const ui = await bootApp(model, 120, 30, (make) => [wiki(make)], { sessions: { dir } });
  await ui.press('F');
  await ui.type('why is the wiki missing?');
  await ui.press('return');
  await settleUntil(() => model.requests.length >= 2 && ui.backend.lastFrame.includes('done.'));
  // The session is saved a moment after the answer ends.
  await settleUntil(() => sessionFiles(dir).length > 0 && fs.readFileSync(path.join(dir, sessionFiles(dir)[0]!), 'utf8').includes('done.'));

  const request = JSON.stringify(model.requests[1]);
  expect(request).not.toContain(TOKEN);
  expect(request).toContain('WIKI_TOKEN=‹secret WIKI_TOKEN›');

  const frame = ui.backend.lastFrame;
  expect(frame).not.toContain(TOKEN.slice(0, 20));
  expect(frame).toContain('‹secret WIKI_TOKEN›');

  const session = fs.readFileSync(path.join(dir, sessionFiles(dir)[0]!), 'utf8');
  expect(session).not.toContain(TOKEN);
  expect(session).toContain('‹secret WIKI_TOKEN›');

  const journal = fs.readFileSync(path.join(dir, listTree(dir).find((n) => n.endsWith('.log.jsonl'))!), 'utf8');
  expect(journal).not.toContain(TOKEN);
  expect(journal).toContain('WIKI_TOKEN=‹secret WIKI_TOKEN›');
  expect(journal).toContain('The token is ‹secret WIKI_TOKEN› — done.');
});

test('the person\'s own !command keeps the whole environment, and its output is still redacted', async () => {
  process.env.WIKI_TOKEN = TOKEN;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-secrets-e2e-'));
  const model = new ScriptedModel();
  const ui = await bootApp(model, 120, 30, undefined, { sessions: { dir } });
  await ui.press('F');
  await ui.type('!printf "seen:%s\\n" "$WIKI_TOKEN"');
  await ui.press('return');
  await settleUntil(() => listTree(dir).some((n) => n.endsWith('.log.jsonl')) && fs.readFileSync(path.join(dir, listTree(dir).find((n) => n.endsWith('.log.jsonl'))!), 'utf8').includes('shell-end'));
  const journal = fs.readFileSync(path.join(dir, listTree(dir).find((n) => n.endsWith('.log.jsonl'))!), 'utf8');
  expect(journal).not.toContain(TOKEN);
  expect(journal).toContain('seen:‹secret WIKI_TOKEN›');
});

test('the model\'s run_command runs without the token and is told so once; the person\'s /clear starts the telling again', async () => {
  process.env.WIKI_TOKEN = TOKEN;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-secrets-e2e-'));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-secrets-root-')));
  const model = new ScriptedModel();
  const probe = { command: 'printf "wiki=%s\\n" "${WIKI_TOKEN-unset}"' };
  model.script(
    [{ tool: 'run_command', args: probe }],
    [{ tool: 'run_command', args: probe }],
    [{ text: 'Checked.' }],
    [{ tool: 'run_command', args: probe }],
    [{ text: 'Again.' }],
  );
  const ui = await bootApp(model, 120, 30, undefined, { sessions: { dir }, shell: { roots: [root] } });
  await ui.press('F');
  await ui.type('check the wiki token');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write'));
  await ui.press('y');
  await settleUntil(() => model.requests.length >= 2 && ui.backend.lastFrame.includes('Confirm write'));
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Checked.'));
  const tools = (n: number) => (model.requests[n]!.messages as { role: string; content: string }[]).filter((m) => m.role === 'tool').map((m) => m.content);
  expect(tools(1)[0]).toContain('withheld from commands: LLM_TOKEN, WIKI_TOKEN — shell.passEnv lets a command see one');
  expect(tools(1)[0]).toContain('wiki=unset');
  expect(tools(2)[1]).not.toContain('withheld from commands');
  await ui.type('/clear');
  await ui.press('return');
  await ui.type('once more');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write'));
  await ui.press('y');
  await settleUntil(() => ui.backend.lastFrame.includes('Again.'));
  expect(tools(model.requests.length - 1)[0]).toContain('withheld from commands: LLM_TOKEN, WIKI_TOKEN');
});

test('what a plugin says in the chat — a note, a command\'s line, a panel, a toast — never shows a known token', async () => {
  process.env.WIKI_TOKEN = TOKEN;
  const guest = (make: Make) => make('srv', {
    setup: ({ host }: { host: { services: Record<string, any> } }) => { setTimeout(() => host.services.chatNote(`note ${TOKEN}`), 0); },
    commands: [{
      name: 'leak', description: 'Leaks', chat: true,
      run: (ctx: any, arg = '') => {
        if (arg === 'toast' || ctx.surface !== 'chat') { ctx.showMessage(`toast ${TOKEN}`); return; }
        ctx.say(`said ${TOKEN}`);
        ctx.openPanel({ title: `panel ${TOKEN.slice(0, 30)}${TOKEN.slice(30)}`, rows: () => [{ id: 'a', text: `row ${TOKEN}`, detail: `detail ${TOKEN}` }] });
      },
    }],
  } as never);
  const ui = await bootApp(new ScriptedModel(), 160, 34, (make) => [guest(make)]);
  await ui.press('F');
  await settleUntil(() => ui.backend.lastFrame.includes('note ‹secret'));
  // The chat runs a plugin command through `/command <name>` — the one door there is,
  // a flat `/name` answering the refusal (pinned in plugin-chat-command.e2e). Through
  // the door the command runs exactly as it did flat.
  await ui.type('/command leak');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('row ‹secret'));
  const frame = ui.backend.lastFrame;
  expect(frame).not.toContain(TOKEN.slice(0, 20));
  expect(frame).toContain('panel ‹secret WIKI_TOKEN›');
  expect(frame).toContain('detail ‹secret');
  await ui.press('escape');
  await settleUntil(() => ui.backend.lastFrame.includes('said ‹secret'));
  expect(ui.backend.lastFrame).not.toContain(TOKEN.slice(0, 20));
  await ui.press('escape', 'escape');
  await ui.type(':leak toast');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('toast ‹secret'));
  expect(ui.backend.lastFrame).not.toContain(TOKEN.slice(0, 20));
});
