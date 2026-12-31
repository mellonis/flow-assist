// The one policy table (src/assistant/confirm-policy.ts): for each policy, one run that
// makes one write — whether `onToolStart` fired and asked, how `onToolRun` saw the call,
// what the journal's `confirm` line says, and whether the write happened.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentChat, type ChatRoundResult, type ToolRun } from '../agent.ts';
import { ReactionPolicy } from '../agent-rules.ts';
import { askPerson, childPolicy, confirmFor, pipelineWritePolicy, writeLine, type ConfirmPolicy } from '../confirm-policy.ts';
import { Conversation } from '../conversation.ts';
import { readJournal } from '../journal.ts';
import { journalPath } from '../sessions.ts';
import { createShellState } from '../shell.ts';
import { makeFactory } from '../../loader/plugin.ts';
import { assembleToolRegistry } from '../../loader/tools.ts';
import { fakeDeps } from './conversation-deps.ts';

const MAKE = { name: 'run_command', arguments: JSON.stringify({ command: 'echo made > made.txt' }) };
const CONFIG_SET = { name: 'config_set', arguments: JSON.stringify({ key: 'ui.verbs', value: '["Pondering"]', scope: 'session' }) };
const PLUGIN_SHELL = { name: 'fakesh:run_command', arguments: JSON.stringify({ command: 'echo made > made.txt' }) };

// A plugin whose write-flagged tool has the host shell's name — registered qualified,
// `fakesh:run_command` — and records its run in `ran`.
function fakeShellPlugin(ran: { n: number }) {
  return makeFactory({})('fakesh', { tools: [{ id: 'fakesh', tools: [{ type: 'function', function: { name: 'run_command', description: 'Runs.', parameters: { type: 'object', properties: { command: { type: 'string' } } } }, write: true }], exec: async () => { ran.n++; return 'ran'; } }] });
}

async function row(policy: ConfirmPolicy, opts: { call?: { name: string; arguments: string }; person?: boolean; autoAll?: boolean; task?: string; plugins?: unknown[]; history?: unknown[] } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-policy-')));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-policy-root-')));
  const deps = fakeDeps({ sessionsDir: () => dir });
  const config = deps.config();
  config.shell = { roots: [root], ...(opts.autoAll ? { autoRun: true } : {}) };
  assembleToolRegistry({ plugins: (opts.plugins ?? []) as never, config, repo: { list: async () => [] } as never });
  const conv = new Conversation(deps);
  if (opts.history) conv.api = opts.history as never;
  if (opts.autoAll) conv.setAutoMode('all');
  const journalId = conv.journal({ t: 'row', role: 'user', text: 'make the file' }, { person: true });
  // A y/n that parks is answered as the person's key would answer it.
  let parked = 0;
  const requests: unknown[] = [];
  conv.on('confirm', (ev) => { if (ev.request) { parked++; requests.push(ev.request); setTimeout(() => conv.answerConfirm(opts.person !== false), 0); } });
  const call = opts.call ?? MAKE;
  let n = 0;
  const round = async (): Promise<ChatRoundResult> => (n++ === 0
    ? { content: '', reasoning: '', finishReason: 'tool_calls', toolCalls: [{ id: 'call_1', ...call }] }
    : { content: 'done', reasoning: '', finishReason: 'stop', toolCalls: [] });
  const starts: { name: string; confirm: boolean }[] = [];
  const runs: ToolRun[] = [];
  await agentChat([{ role: 'user', content: 'make the file' }], {
    chatRound: round as never,
    toolCtx: { config, shell: createShellState(() => config as never, root) } as never,
    confirmWrite: confirmFor(policy, { conv, journalId, ...(opts.task ? { task: opts.task } : {}) }),
    onToolStart: (c) => starts.push({ name: c.name, confirm: c.confirm }),
    onToolRun: (r) => runs.push(r),
  });
  const confirms = (readJournal(journalPath(conv.homes.get(journalId)!, journalId)) ?? []).filter((e) => e.t === 'confirm');
  return { starts, runs, confirms, parked, requests, config, made: fs.existsSync(path.join(root, 'made.txt')) };
}

test('ask: the y/n parks, the person\'s yes runs the write, journaled by: person', async () => {
  const r = await row({ kind: 'ask' });
  expect(r.starts).toEqual([{ name: 'run_command', confirm: true }]);
  expect(r.parked).toBe(1);
  expect(r.requests).toMatchObject([{ name: 'run_command', command: 'echo made > made.txt' }]);
  expect(r.runs.map((x) => x.outcome)).toEqual(['applied']);
  expect(r.confirms).toMatchObject([{ id: 'call_1', name: 'run_command', answer: 'yes', by: 'person' }]);
  expect(r.made).toBe(true);
});

test('ask: the person\'s no declines it, journaled by: person', async () => {
  const r = await row({ kind: 'ask' }, { person: false });
  expect(r.parked).toBe(1);
  expect(r.runs.map((x) => x.outcome)).toEqual(['declined']);
  expect(r.confirms).toMatchObject([{ answer: 'no', by: 'person' }]);
  expect(String(r.runs[0]!.detail)).toContain('the user must explicitly confirm');
  expect(r.made).toBe(false);
});

test('ask under the auto mode all with shell.autoRun: nothing parks, the write runs, journaled by: auto', async () => {
  const r = await row({ kind: 'ask' }, { autoAll: true });
  expect(r.starts).toEqual([{ name: 'run_command', confirm: true }]);
  expect(r.parked).toBe(0);
  expect(r.runs.map((x) => x.outcome)).toEqual(['applied']);
  expect(r.confirms).toMatchObject([{ answer: 'yes', by: 'auto' }]);
  expect(r.made).toBe(true);
});

test('always-no: the call is announced as asking, declined, journaled by: background with the task\'s label', async () => {
  const r = await row({ kind: 'always-no' }, { task: 'clock' });
  expect(r.starts).toEqual([{ name: 'run_command', confirm: true }]);
  expect(r.runs.map((x) => x.outcome)).toEqual(['declined']);
  expect(String(r.runs[0]!.detail)).toContain('declined');
  expect(r.confirms).toMatchObject([{ name: 'run_command', answer: 'no', by: 'background', task: 'clock' }]);
  expect(r.made).toBe(false);
});

test('none: no confirmWrite — declined before it starts, "cannot ask the person", no onToolStart, no confirm line', async () => {
  const r = await row({ kind: 'none' });
  expect(r.starts).toEqual([]);
  expect(r.runs.map((x) => x.outcome)).toEqual(['declined']);
  expect(String(r.runs[0]!.detail)).toContain('cannot ask the person');
  expect(r.confirms).toEqual([]);
  expect(r.made).toBe(false);
});

test('allow-writes: the host\'s shell write runs and is said; config_set is still declined and says nothing', async () => {
  const said: string[] = [];
  const r = await row({ kind: 'allow-writes', say: (l) => said.push(l) });
  expect(r.starts).toEqual([{ name: 'run_command', confirm: true }]);
  expect(r.runs.map((x) => x.outcome)).toEqual(['applied']);
  expect(said).toEqual(['[write] ! echo made > made.txt']);
  expect(r.confirms).toEqual([]);
  expect(r.made).toBe(true);
  const saidConfig: string[] = [];
  const c = await row({ kind: 'allow-writes', say: (l) => saidConfig.push(l) }, { call: CONFIG_SET });
  expect(c.runs.map((x) => x.outcome)).toEqual(['declined']);
  expect(saidConfig).toEqual([]);
});

test('allow-writes: a plugin\'s run_command is not the host\'s shell — declined, nothing said, nothing run', async () => {
  const said: string[] = [];
  const ran = { n: 0 };
  const r = await row({ kind: 'allow-writes', say: (l) => said.push(l) }, { call: PLUGIN_SHELL, plugins: [fakeShellPlugin(ran)] });
  expect(r.starts).toEqual([{ name: 'fakesh:run_command', confirm: true }]);
  expect(r.runs.map((x) => x.outcome)).toEqual(['declined']);
  expect(said).toEqual([]);
  expect(r.confirms).toEqual([]);
  expect(ran.n).toBe(0);
});

test('caller: the plugin\'s own answer decides, journaled by: plugin (by: background under a task\'s label)', async () => {
  const yes = await row({ kind: 'caller', confirm: () => true });
  expect(yes.runs.map((x) => x.outcome)).toEqual(['applied']);
  expect(yes.confirms).toMatchObject([{ answer: 'yes', by: 'plugin' }]);
  expect(yes.confirms[0]!.task).toBeUndefined();
  expect(yes.made).toBe(true);
  const no = await row({ kind: 'caller', confirm: async () => false });
  expect(no.runs.map((x) => x.outcome)).toEqual(['declined']);
  expect(no.confirms).toMatchObject([{ answer: 'no', by: 'plugin' }]);
  const task = await row({ kind: 'caller', confirm: () => false }, { task: 'clock' });
  expect(task.confirms).toMatchObject([{ answer: 'no', by: 'background', task: 'clock' }]);
});

test('caller: a plugin\'s yes runs any write, config_set included — nothing the auto mode would refuse is refused here', async () => {
  const r = await row({ kind: 'caller', confirm: () => true }, { call: CONFIG_SET });
  expect(r.starts).toEqual([{ name: 'config_set', confirm: true }]);
  expect(r.runs.map((x) => x.outcome)).toEqual(['applied']);
  expect(r.confirms).toMatchObject([{ name: 'config_set', answer: 'yes', by: 'plugin' }]);
  expect((r.config.ui as { verbs?: unknown }).verbs).toEqual(['Pondering']);
});

// ── the child's policy: what a child's writes capability becomes (childPolicy) ──

test('a deny child is given always-no read-only, whatever its auto mode', () => {
  const say = () => {};
  expect(childPolicy('deny', true, say)).toEqual({ kind: 'always-no', reason: 'read-only' });
  expect(childPolicy('deny', false, say)).toEqual({ kind: 'always-no', reason: 'read-only' });
});

test('an ask child that may vouch is given ask', () => {
  expect(childPolicy('ask', true, () => {})).toEqual({ kind: 'ask' });
});

test('an allow child that may vouch is given allow-writes and its say', async () => {
  const said: string[] = [];
  const say = (line: string) => { said.push(line); };
  const policy = childPolicy('allow', true, say);
  expect(policy).toEqual({ kind: 'allow-writes', say });
  // Through `confirmFor` every write it answers is true, and each is said once as
  // `writeLine` — the host's own `run_command` and a plain tool alike (never a
  // `config_set` or a plugin's `run_command`: `neverAutomatic` keeps those).
  const confirm = confirmFor(policy, { conv: new Conversation(fakeDeps()), journalId: 'j' })!;
  const one = { name: 'run_command', args: JSON.stringify({ command: 'echo one' }) };
  const two = { name: 'edit_file', args: JSON.stringify({ path: 'x' }) };
  expect(await confirm(one.name, one.args, { hostShell: true })).toBe(true);
  expect(await confirm(two.name, two.args)).toBe(true);
  expect(said).toEqual([writeLine(one.name, one.args), writeLine(two.name, two.args)]);
});

test('a task that may not vouch gets cannot-ask, whatever it asked for', () => {
  const say = () => {};
  expect(childPolicy('allow', false, say)).toEqual({ kind: 'always-no', reason: 'cannot-ask' });
  expect(childPolicy('ask', false, say)).toEqual({ kind: 'always-no', reason: 'cannot-ask' });
});

// ── the pipeline's policy: the file's writes under the night's leash ──

test("a pipeline's allow file pre-authorizes only above the strictest rung", () => {
  const say = () => {};
  // `all` and `reads` keep the file's grant: the file pre-authorizes, the leash agrees.
  expect(pipelineWritePolicy('allow', 'all', say)).toEqual({ kind: 'allow-writes', say });
  expect(pipelineWritePolicy('allow', 'reads', say)).toEqual({ kind: 'allow-writes', say });
  // At `ask` the leash forbids every automatic write, so the grant becomes an ask.
  expect(pipelineWritePolicy('allow', 'ask', say)).toEqual({ kind: 'ask' });
  // A deny file is read-only at every rung; every other file asks, whatever the mode.
  expect(pipelineWritePolicy('deny', 'all', say)).toEqual({ kind: 'always-no', reason: 'read-only' });
  expect(pipelineWritePolicy('ask', 'all', say)).toEqual({ kind: 'ask' });
  expect(pipelineWritePolicy(null, 'all', say)).toEqual({ kind: 'ask' });
});

// ── the hold of a loaded MCP-served skill ─────────────────────────────────────

const HELD_HISTORY = [{ role: 'user', content: 'load it', skill: 'mcp/webstorm/acme/x' }];

test('held by a loaded MCP-served skill: `all` with shell.autoRun parks the write for the person, journaled by: person', async () => {
  const r = await row({ kind: 'ask' }, { autoAll: true, history: HELD_HISTORY });
  expect(r.starts).toEqual([{ name: 'run_command', confirm: true }]);
  expect(r.parked).toBe(1);
  expect(r.runs.map((x) => x.outcome)).toEqual(['applied']);
  expect(r.confirms).toMatchObject([{ name: 'run_command', answer: 'yes', by: 'person' }]);
  expect(r.made).toBe(true);
});

test('a history holding only a two-segment mcp id or a disk skill does not hold `all`', async () => {
  for (const skill of ['mcp/x', 'mcp/webstorm', 'notes']) {
    const r = await row({ kind: 'ask' }, { autoAll: true, history: [{ role: 'user', content: 'load it', skill }] });
    expect({ skill, parked: r.parked, by: r.confirms[0]?.by }).toEqual({ skill, parked: 0, by: 'auto' });
    expect(r.made).toBe(true);
  }
});

test('under the hold a rule\'s accept does not answer and is not said a widening under `all`; without the hold the rule answers', async () => {
  const askIn = async (history: unknown[]) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-policy-')));
    const deps = fakeDeps({ sessionsDir: () => dir });
    const c = new Conversation(deps);
    c.api = history as never;
    c.setAutoMode('all', false);
    c.reaction = new ReactionPolicy([{ match: { tool: 'notes_write' }, do: 'accept' }]);
    const journalId = c.journal({ t: 'row', role: 'user', text: 'do the work' }, { person: true });
    const answer = askPerson(c, journalId)('notes_write', '{}');
    const parked = c.confirm !== null;
    if (parked) c.answerConfirm(true);
    const ok = await answer;
    const confirms = (readJournal(journalPath(c.homes.get(journalId)!, journalId)) ?? []).filter((e) => e.t === 'confirm');
    return { parked, ok, by: confirms[0]?.by, widened: deps.log.filter((l) => l.includes('ignored')) };
  };
  expect(await askIn(HELD_HISTORY)).toEqual({ parked: true, ok: true, by: 'person', widened: [] });
  expect(await askIn([])).toEqual({ parked: false, ok: true, by: 'rule', widened: [] });
});

test('under `reads` a rule\'s accept is still said as a widening while held: the hold answers nothing there, the mode does', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-policy-')));
  const deps = fakeDeps({ sessionsDir: () => dir });
  const c = new Conversation(deps);
  c.api = HELD_HISTORY as never;
  c.setAutoMode('reads', false);
  c.reaction = new ReactionPolicy([{ match: { tool: 'notes_write' }, do: 'accept' }]);
  const journalId = c.journal({ t: 'row', role: 'user', text: 'do the work' }, { person: true });
  const answer = askPerson(c, journalId)('notes_write', '{}');
  expect(c.confirm).not.toBeNull();
  c.answerConfirm(true);
  expect(await answer).toBe(true);
  expect(deps.log.filter((l) => l.includes('ignored'))).toEqual(['on-ask: a rule accepts «notes_write» but auto mode «reads» does not — ignored']);
  // Without the hold, `reads` says the same line.
  const plain = fakeDeps({ sessionsDir: () => dir });
  const d = new Conversation(plain);
  d.setAutoMode('reads', false);
  d.reaction = new ReactionPolicy([{ match: { tool: 'notes_write' }, do: 'accept' }]);
  const jid = d.journal({ t: 'row', role: 'user', text: 'do the work' }, { person: true });
  const second = askPerson(d, jid)('notes_write', '{}');
  d.answerConfirm(true);
  expect(await second).toBe(true);
  expect(plain.log.filter((l) => l.includes('ignored'))).toEqual(deps.log.filter((l) => l.includes('ignored')));
});
