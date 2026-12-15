// What `/export` makes of the session's journal (src/assistant/journal.ts), through the
// real app: markdown in the shell's directory, every call and the summaries in place, a
// framed result's data and a command's whole output stitched back. What the journal
// holds, and when it is written, is journal.rig.test.ts.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJournal, type JournalEvent } from '../assistant/journal.ts';
import { usageRows } from '../assistant/usage-log.ts';
import { projectHome } from '../assistant/sessions.ts';
import { ScriptedModel, bootApp, firstUser, handoff, settle, settleUntil as settleUntilShared } from './helpers/scripted';
import type { Make } from '../loader/plugin.ts';
import { listTree } from './helpers/session-files';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

const settleUntil = async (ok: () => boolean, n = 200) => settleUntilShared(ok, n);
const dirOf = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fa-journal-e2e-'));
const rootOf = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-journal-root-')));
const journals = (dir: string) => listTree(dir).filter((n) => n.endsWith('.log.jsonl'));
const journalOf = (dir: string, name = journals(dir)[0]!): JournalEvent[] => readJournal(path.join(dir, name))!;

async function ask(ui: Awaited<ReturnType<typeof bootApp>>, q: string, n = 30) {
  await ui.type(q);
  await ui.press('return');
  await settle(n);
}

test('/export renders the journal to markdown in the shell\'s directory — every call of the session, the summaries in place', async () => {
  const dir = dirOf();
  const root = rootOf();
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'datetime', args: {} }, { tool: 'config_schema', args: {} }], [{ text: 'Первый ответ.' }],
    // Long enough for what it replaces (a config_schema result among it).
    [{ text: handoff(`Итог беседы. ${'подробно '.repeat(200)}`) }],
    [{ tool: 'todo', args: { action: 'add', text: 'проверить', source: '<no source>' } }], [{ text: 'Второй ответ.' }],
  );
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir }, shell: { roots: [root] } });
  await ui.press('F');
  await ask(ui, 'первый вопрос');
  await ask(ui, '/compact');
  await ask(ui, 'второй вопрос');
  await ask(ui, '/export notes/out.md', 6);
  expect(fs.existsSync(path.join(root, 'notes'))).toBe(false); // a directory that is not there is not made
  expect(ui.backend.lastFrame).toContain('/export');
  await ask(ui, '/export out.md', 6);
  const file = path.join(root, 'out.md');
  const md = fs.readFileSync(file, 'utf8');
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(md.match(/<details>/g)).toHaveLength(3);
  for (const name of ['datetime', 'config_schema', 'todo']) expect(md).toContain(`<summary>${name} · `);
  expect(md).toContain('"text": "проверить"');
  expect(md).toContain('первый вопрос');
  expect(md).toContain('Второй ответ.');
  expect(md.indexOf('Итог беседы.')).toBeGreaterThan(md.indexOf('Первый ответ.'));
  expect(md.indexOf('Итог беседы.')).toBeLessThan(md.indexOf('второй вопрос'));
  expect(ui.backend.lastFrame).toContain('Exported');
  // A file that is there already is never overwritten.
  await ask(ui, '/export out.md', 6);
  expect(fs.readFileSync(file, 'utf8')).toBe(md);
  expect(ui.backend.lastFrame).toContain('already exists');
  // With no path: a file named after the session, in the shell's directory.
  await ask(ui, '/export', 6);
  const named = fs.readdirSync(root).filter((n) => /^session-.*\.md$/.test(n));
  expect(named).toHaveLength(1);
  ui.app.unmount();
});

test('/export folds a subagent\'s conversation under the line that started it', async () => {
  const dir = dirOf();
  const root = rootOf();
  const model = new ScriptedModel();
  const child = model.when((req) => firstUser(req).includes('FOLD-ME'));
  child.script([{ text: 'The clock is in the third file.' }]);
  model.script([{ text: 'Hello.' }]);
  const ui = await bootApp(model, 140, 34, undefined, { sessions: { dir }, shell: { roots: [root] }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false } }, { toastMs: 10_000 });
  await ui.press('F');
  await ask(ui, 'hi');
  await ask(ui, '/subagent FOLD-ME find the clock');
  await settleUntil(() => (ui.backend.lastFrame ?? '').includes('finished:'));
  await ask(ui, '/export out.md', 6);
  const md = fs.readFileSync(path.join(root, 'out.md'), 'utf8');
  // The subagent stays after its answer, so it has said `answered` and has no end yet.
  expect(md).toContain('*Subagent «fold-me-find» answered*');
  const from = md.indexOf('<summary>fold-me-find · did not finish</summary>');
  expect(from).toBeGreaterThan(md.indexOf('*Subagent «fold-me-find» started'));
  expect(md.indexOf('The clock is in the third file.', from)).toBeGreaterThan(from);
  expect(md.indexOf('</details>', from)).toBeGreaterThan(md.indexOf('The clock is in the third file.', from));
  expect(md.indexOf('FOLD-ME find the clock', from)).toBeGreaterThan(from); // its task is its first row
  ui.app.unmount();
});

test('/export of a session with no journal renders it from its saved state and says the beginning may be missing', async () => {
  const dir = dirOf();
  const root = rootOf();
  const model = new ScriptedModel();
  model.script([{ text: 'старый ответ' }]);
  const first = await bootApp(model, 100, 28, undefined, { sessions: { dir }, shell: { roots: [root] } });
  await first.press('F');
  await ask(first, 'старый вопрос');
  await first.press('escape', 'escape');
  first.app.unmount();
  for (const n of journals(dir)) fs.unlinkSync(path.join(dir, n)); // as an older host left it

  const ui = await bootApp(new ScriptedModel(), 100, 28, undefined, { sessions: { dir }, shell: { roots: [root] } });
  await settle(6);
  await ui.press('F');
  // The old truth: the restart's first chat WAS the saved session, so /export rendered
  // it at once. Now `/resume 1` picks it up and /export renders the same state — the
  // beginning may be missing (the journal was cut).
  await ui.type('/resume 1');
  await ui.press('return');
  await settle(6);
  await ask(ui, '/export old.md', 6);
  const md = fs.readFileSync(path.join(root, 'old.md'), 'utf8');
  expect(md).toContain('beginning may be missing');
  expect(md).toContain('старый вопрос');
  expect(md).toContain('старый ответ');
  ui.app.unmount();

  // A chat where nothing was said has nothing to export.
  const empty = await bootApp(new ScriptedModel(), 100, 28, undefined, { sessions: { dir: dirOf() }, shell: { roots: [root] } });
  await empty.press('F');
  await ask(empty, '/export none.md', 6);
  expect(fs.existsSync(path.join(root, 'none.md'))).toBe(false);
  expect(empty.backend.lastFrame).toContain('nothing to export');
  empty.app.unmount();
});

// A tool that frames its result for the model, as the mcp plugin does: the model reads
// the frame, cut; the data behind it is `raw`.
const BIG = Array.from({ length: 800 }, (_, i) => `row ${i}: ${'data '.repeat(9)}`).join('\n');
const framed = (make: Make) => make('framed', {
  tools: [{
    id: 'framed',
    tools: [
      { type: 'function', function: { name: 'get_big', description: 'Big data, framed.', parameters: { type: 'object', properties: {} } } },
      { type: 'function', function: { name: 'get_none', description: 'A failure answered in words.', parameters: { type: 'object', properties: {} } } },
    ],
    exec: async (name: string) => {
      if (name === 'get_big') return { text: `Result of framed:get — data from a server.\n${BIG.slice(0, 2000)}\n… (clipped)`, raw: BIG };
      if (name === 'get_none') return { text: 'ERROR from framed:get — not found', raw: null };
      throw new Error(`Unknown tool: ${name}`);
    },
  }],
});

test('a framed result: the export keeps the data behind the frame, whole', async () => {
  expect(BIG.length).toBeGreaterThan(40_000);
  const dir = dirOf();
  const root = rootOf();
  const model = new ScriptedModel();
  model.script([{ tool: 'get_big', args: {} }, { tool: 'get_none', args: {} }], [{ text: 'ок' }]);
  const ui = await bootApp(model, 100, 28, (make) => [framed(make)], { sessions: { dir }, shell: { roots: [root] } });
  await ui.press('F');
  await ask(ui, 'дай данные');
  await ask(ui, '/export out.md', 6);
  const md = fs.readFileSync(path.join(root, 'out.md'), 'utf8');
  expect(md).toContain('Data:');
  expect(md).toContain(BIG.split('\n').at(-1)!);
  ui.app.unmount();
});

test('the export stitches a !command\'s whole output back from the journal', async () => {
  const dir = dirOf();
  const root = rootOf();
  const ui = await bootApp(new ScriptedModel(), 100, 28, undefined, { sessions: { dir }, shell: { roots: [root], maxChars: 100 } });
  await ui.press('F');
  await ui.type('!');
  await ui.type('seq 1 3000');
  await ui.press('return');
  await settleUntil(() => journals(dir).length > 0 && journalOf(dir).some((e) => e.t === 'shell-end'), 400);
  const whole = Array.from({ length: 3000 }, (_, i) => `${i + 1}\n`).join('');
  await ask(ui, '/export out.md', 6);
  const md = fs.readFileSync(path.join(root, 'out.md'), 'utf8');
  expect(md).toContain(whole.trimEnd());
  ui.app.unmount();
});

test('the export stitches a model run_command\'s whole output back from the journal', async () => {
  const dir = dirOf();
  const root = rootOf();
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'seq 1 3000' } }], [{ text: 'Готово.' }]);
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir }, shell: { roots: [root], maxChars: 100 } });
  await ui.press('F');
  await ui.type('посчитай');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('Confirm write: run_command'));
  await ui.press('y');
  await settleUntil(() => journalOf(dir).some((e) => e.t === 'end'), 400);
  const whole = Array.from({ length: 3000 }, (_, i) => `${i + 1}\n`).join('');
  await ask(ui, '/export out.md', 6);
  expect(fs.readFileSync(path.join(root, 'out.md'), 'utf8')).toContain(whole.trimEnd());
  ui.app.unmount();
});


// The journal's `end` row carries the model the turn ran and the turn's disjoint token
// buckets (usage-ledger.ts) summed over its rounds — a cache figure rides the sum only
// where a round reported it.
test('the end row carries the model and the turn\'s disjoint token split', async () => {
  const dir = dirOf();
  const model = new ScriptedModel();
  model.usage = { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 60 } };
  model.script([{ text: 'ок' }]);
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir } });
  await ui.press('F');
  await ask(ui, 'вопрос');
  await settleUntil(() => journalOf(dir).some((e) => e.t === 'end'), 400);
  const end = journalOf(dir).find((e) => e.t === 'end')!;
  // promptTokens 100 already includes cacheRead 60: input is what the cache did not
  // cover. This wire reports no cache-write figure — the sum carries none, never a 0.
  expect(end.model).toBe('scripted');
  expect(end.usage).toEqual({ input: 40, output: 7, cacheRead: 60 });
  ui.app.unmount();
});

test('a turn whose rounds reported no usage keeps model and usage absent, never zeros', async () => {
  const dir = dirOf();
  const model = new ScriptedModel();
  model.script([{ text: 'ок' }]);
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir } });
  await ui.press('F');
  await ask(ui, 'вопрос');
  await settleUntil(() => journalOf(dir).some((e) => e.t === 'end'), 400);
  const end = journalOf(dir).find((e) => e.t === 'end')!;
  expect('usage' in end).toBe(false);
  expect('model' in end).toBe(false);
  ui.app.unmount();
});

// The turn's round-end writer records exactly one row per model round, in the usage
// log of the session's home, with the disjoint split and the model the turn ran.
test('a turn records one usage row per round in the session home', async () => {
  const dir = dirOf();
  const model = new ScriptedModel();
  model.usage = { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 60 } };
  model.script([{ text: 'ок' }]);
  const ui = await bootApp(model, 100, 28, undefined, { sessions: { dir } });
  await ui.press('F');
  await ask(ui, 'вопрос');
  await settleUntil(() => journalOf(dir).some((e) => e.t === 'end'), 400);
  // The session's home mirrors its project path under the sessions root (sessions.ts).
  const rows = usageRows([projectHome(dir, process.cwd())]);
  expect(rows.length).toBe(1);
  expect(rows[0]).toEqual({ at: rows[0]!.at, model: 'scripted', source: 'turn', sessionId: rows[0]!.sessionId, rootSessionId: rows[0]!.rootSessionId, input: 40, output: 7, cacheRead: 60 });
  ui.app.unmount();
});
