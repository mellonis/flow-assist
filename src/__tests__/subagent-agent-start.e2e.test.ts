// `/subagent @<name> <arguments>`: the arguments, the questions for what is missing, the
// start as a staying subagent, the cap on its auto mode, its tool groups and what the
// journal keeps. The real app on the scripted model.
import { afterEach, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Conversation } from '../assistant/conversation.ts';
import { READ_ONLY_TASK_DECLINE } from '../assistant/confirm-policy.ts';
import { exportMarkdown, readJournal, type JournalEvent } from '../assistant/journal.ts';
import { agentHash } from '../assistant/agent-file.ts';
import { recordAgentStart } from '../assistant/agent-trust.ts';
import { scopeHash } from '../assistant/scope-file.ts';
import { refreshToolRegistry } from '../loader/tools.ts';
import { hostStateDir } from '../config/load.ts';
import { ScriptedModel, bootApp, firstUser, handoff, settle, settleUntil } from './helpers/scripted';
import { askUp } from './helpers/ask-block';
import { listTree } from './helpers/session-files';

const made: string[] = [];
import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const doc = (header: string, body: string) => `---\ndescription: A test agent\n${header}---\n${body}\n`;
// The files these tests start are project files the person has started before: written
// with their trust recorded, so a start asks nothing (the trust question has its own file).
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  recordAgentStart({ path: file, source: { kind: 'project' }, hash: agentHash(text) });
};
type UI = Awaited<ReturnType<typeof bootApp>>;
const frameOf = (ui: UI) => ui.backend.lastFrame ?? '';
async function ask(ui: UI, text: string) { await ui.type(text); await ui.press('return'); }
const toolNames = (req: { tools?: unknown; [k: string]: unknown }): string[] => ((req.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);

const BAND = { type: 'function' as const, function: { name: 'band_look', description: 'Looks at the band.', parameters: { type: 'object', properties: {} } } };
const OTHER = { type: 'function' as const, function: { name: 'other_look', description: 'Looks elsewhere.', parameters: { type: 'object', properties: {} } } };
const LATE = { type: 'function' as const, function: { name: 'late_look', description: 'Arrives late.', parameters: { type: 'object', properties: {} } } };

// A booted chat in a git project under a shell root. The agent files are written by the
// test; `mark` tells the child's requests from the session's by its first user message.
async function chat(mark: string, opts: { agents?: Record<string, unknown>; guests?: boolean; nested?: ScriptedModel[]; ai?: Record<string, unknown>; skillPlugin?: { name: string; dir: string } } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-ag-start-')));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-ag-sessions-'));
  made.push(root, dir);
  fs.mkdirSync(path.join(root, '.git'));
  const model = new ScriptedModel();
  const child = model.when((req) => firstUser(req).includes(mark));
  const groups: { id: string; tools: unknown[]; exec: (name: string, args: unknown, ctx: Record<string, unknown>) => Promise<string> }[] = [
    { id: 'notes', tools: [BAND], exec: async (_n, _a, ctx) => {
      const llm = (ctx as { chatLLM?: (m: unknown[], o: object) => Promise<unknown> }).chatLLM;
      if (llm) await llm([{ role: 'user', content: 'NESTED-Q' }], {});
      return 'band seen';
    } },
    { id: 'other', tools: [OTHER], exec: async () => 'elsewhere' },
  ];
  let plugin: { tools?: unknown[] } | null = null;
  const extra = { sessions: { dir }, shell: { roots: [root] }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false, ...opts.ai }, ...(opts.agents ? { agents: opts.agents } : {}) };
  const ui = await bootApp(model, 140, 40, (make) => [
    (plugin = make('guest', { tools: groups })) as never,
    ...(opts.skillPlugin ? [Object.assign(make(opts.skillPlugin.name, { name: opts.skillPlugin.name }), { dir: opts.skillPlugin.dir }) as never] : []),
  ], extra, { toastMs: 10_000, startDir: root });
  await ui.press('F');
  const agents = path.join(root, '.flow-assist', 'agents');
  return { root, dir, model, child, ui, agents, groups, plugin: () => plugin! };
}

// ── arguments
test('positional values fill the parameters in the declared order; an optional one left over is empty', async () => {
  const { agents, child, ui } = await chat('POS-A');
  write(path.join(agents, 'job.md'), doc('params: ticket, branch?\n', 'POS-A ticket={{ticket}} branch=[{{branch}}]'));
  child.script([{ text: 'ok' }], [{ text: 'ok' }]);
  await ask(ui, '/subagent @job T-1');
  await settleUntil(() => child.requests.length === 1);
  expect(firstUser(child.requests[0]!)).toBe("The person's task: POS-A ticket=T-1 branch=[]");
  await ask(ui, '/subagent @job T-2 feature');
  await settleUntil(() => child.requests.length === 2);
  expect(firstUser(child.requests[1]!)).toBe("The person's task: POS-A ticket=T-2 branch=[feature]");
  ui.app.unmount();
});

test('the last parameter takes the rest of the line, spaces and line break kept', async () => {
  const { agents, child, ui } = await chat('REST-A');
  write(path.join(agents, 'job.md'), doc('params: ticket, text\n', 'REST-A {{ticket}}|{{text}}'));
  child.script([{ text: 'ok' }]);
  await ui.type('/subagent @job T-1 fix  the export');
  ui.backend.press({ name: 'return', shift: true });
  await ui.type('second line');
  await ui.press('return');
  await settleUntil(() => child.requests.length === 1);
  expect(firstUser(child.requests[0]!)).toBe("The person's task: REST-A T-1|fix  the export\nsecond line");
  ui.app.unmount();
});

test('name=value pairs come first, a value one word or "quoted", positional values fill what is left', async () => {
  const { agents, child, ui } = await chat('NAMED-A');
  write(path.join(agents, 'job.md'), doc('params: ticket, branch, note?\n', 'NAMED-A {{ticket}}|{{branch}}|{{note}}'));
  child.script([{ text: 'ok' }], [{ text: 'ok' }]);
  await ask(ui, '/subagent @job branch="feat x" T-5');
  await settleUntil(() => child.requests.length === 1);
  expect(firstUser(child.requests[0]!)).toBe("The person's task: NAMED-A T-5|feat x|");
  await ask(ui, '/subagent @job note=hello ticket=T-6 branch=b');
  await settleUntil(() => child.requests.length === 2);
  expect(firstUser(child.requests[1]!)).toBe("The person's task: NAMED-A T-6|b|hello");
  ui.app.unmount();
});

test('an unknown name= and a value with no parameter left are refusals: nothing starts, the line stays', async () => {
  const { agents, child, model, ui } = await chat('REFUSE-A');
  write(path.join(agents, 'job.md'), doc('params: a, b\n', 'REFUSE-A {{a}} {{b}}'));
  await ask(ui, '/subagent @job nope=1 x y');
  await settleUntil(() => frameOf(ui).includes('no parameter «nope»'));
  expect(frameOf(ui)).toContain('/subagent @job: no parameter «nope»');
  expect(frameOf(ui)).toContain('/subagent @job nope=1 x y');
  for (let i = 0; i < '/subagent @job nope=1 x y'.length; i++) ui.backend.press({ name: 'backspace' });
  await settle();
  await ask(ui, '/subagent @job b=1 one two');
  await settleUntil(() => frameOf(ui).includes('too many values'));
  expect(frameOf(ui)).toContain('/subagent @job: too many values');
  await settle(10);
  expect(child.requests).toHaveLength(0);
  expect(model.requests).toHaveLength(0);
  ui.app.unmount();
});

// ── missing parameters
test('a missing required parameter is asked in a block titled @name: parameter; its answer fills the prompt and the start happens', async () => {
  const { agents, child, ui } = await chat('ASK-A');
  write(path.join(agents, 'job.md'), doc('params: ticket, branch\n', 'ASK-A {{ticket}}|{{branch}}'));
  child.script([{ text: 'ok' }]);
  await ask(ui, '/subagent @job T-1');
  await settleUntil(() => frameOf(ui).includes('@job: branch'));
  expect(frameOf(ui)).toContain('@job: branch');
  expect(child.requests).toHaveLength(0);
  await ask(ui, 'main');
  await settleUntil(() => child.requests.length === 1);
  expect(firstUser(child.requests[0]!)).toBe("The person's task: ASK-A T-1|main");
  ui.app.unmount();
});

test('two missing parameters are asked one after the other, in the declared order', async () => {
  const { agents, child, ui } = await chat('ASK-B');
  write(path.join(agents, 'job.md'), doc('params: ticket, branch\n', 'ASK-B {{ticket}}|{{branch}}'));
  child.script([{ text: 'ok' }]);
  await ask(ui, '/subagent @job');
  await settleUntil(() => askUp(frameOf(ui)));
  expect(frameOf(ui)).toContain('@job: ticket');
  expect(frameOf(ui)).not.toContain('@job: branch');
  await ask(ui, 'T-9');
  await settleUntil(() => askUp(frameOf(ui)) && frameOf(ui).includes('@job: branch'));
  // The one just answered stays above, its answer under it.
  expect(frameOf(ui)).toContain('@job: ticket');
  expect(frameOf(ui)).toContain('→ T-9');
  await ask(ui, 'dev');
  await settleUntil(() => child.requests.length === 1);
  expect(firstUser(child.requests[0]!)).toBe("The person's task: ASK-B T-9|dev");
  ui.app.unmount();
});

test('Esc on the block cancels the start and puts the typed line back in the field', async () => {
  const { agents, child, model, ui } = await chat('ASK-C');
  write(path.join(agents, 'job.md'), doc('params: ticket, branch\n', 'ASK-C {{ticket}}|{{branch}}'));
  await ask(ui, '/subagent @job T-1');
  await settleUntil(() => askUp(frameOf(ui)));
  expect(frameOf(ui)).toContain('@job: branch');
  await ui.press('escape');
  await settleUntil(() => !askUp(frameOf(ui)));
  expect(frameOf(ui)).toContain('/subagent @job T-1');
  await settle(10);
  expect(child.requests).toHaveLength(0);
  expect(model.requests).toHaveLength(0);
  ui.app.unmount();
});

// ── the start
test('the child receives the filled prompt, is labeled by the agent\'s id, and stays after its answer; a second start is deduplicated', async () => {
  const { agents, child, ui } = await chat('START-A');
  write(path.join(agents, 'job.md'), doc('params: ticket\n', 'START-A {{ticket}}'));
  child.script([{ text: 'first answer' }], [{ hold: true }, { text: 'second answer' }]);
  await ask(ui, '/subagent @job T-1');
  // The start's own toast is replaced by the answer's before a frame can show it; the
  // drawn fact that the subagent is here is the door's badge.
  await settleUntil(() => frameOf(ui).includes('↓ 1 in background'));
  await settleUntil(() => frameOf(ui).includes('first answer'));
  expect(firstUser(child.requests[0]!)).toBe("The person's task: START-A T-1");
  // The task is the first message; the system prompt holds the standing rules only.
  expect(String((child.requests[0]!.messages as Array<{ role: string; content: string }>)[0]!.content)).not.toContain('START-A T-1');
  await ask(ui, '/subagent');
  // The child stays after its answer: its last run delivered, so the default listing
  // folds it, and `list all` draws the row with its number.
  await settleUntil(() => frameOf(ui).includes('◦ 1 children resting'));
  await ask(ui, '/subagent list all');
  await settleUntil(() => /1 · job · sleeping/.test(frameOf(ui)));
  expect(frameOf(ui)).toMatch(/1 · job · sleeping/);
  await ask(ui, '/subagent @job T-2');
  await settleUntil(() => child.requests.length === 2);
  await ask(ui, '/subagent');
  await settleUntil(() => /job-2 · working/.test(frameOf(ui)));
  expect(frameOf(ui)).toMatch(/1 · job-2 · working/);
  expect(frameOf(ui)).toContain('◦ 1 children resting');
  ui.app.unmount();
});

test('a role the file names is the model the child runs', async () => {
  const { agents, child, ui } = await chat('MODEL-A', { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' }, 'small-model': { role: 'fast', contextWindow: 256_000 } } } } } });
  write(path.join(agents, 'job.md'), doc('model: fast\n', 'MODEL-A go'));
  child.script([{ text: 'ok' }]);
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 1);
  expect(child.requests[0]!.model).toBe('small-model');
  ui.app.unmount();
});

test('--auto with an agent is refused; --with-context hands the summary over as it does for a prompt', async () => {
  const { agents, child, model, ui } = await chat('FLAG-A');
  write(path.join(agents, 'job.md'), doc('params: ticket\n', 'FLAG-A {{ticket}}'));
  await ask(ui, '/subagent @job --auto T-1');
  await settleUntil(() => frameOf(ui).includes('the agent\'s file says what it may do'));
  expect(frameOf(ui)).toContain('the agent\'s file says what it may do');
  expect(child.requests).toHaveLength(0);
  for (let i = 0; i < '/subagent @job --auto T-1'.length; i++) ui.backend.press({ name: 'backspace' });
  await settle();
  child.script([{ text: 'used it' }]);
  model.script([{ text: 'Sure.' }], [{ text: handoff('SUMMARY-MARK the goal') }]);
  await ask(ui, 'an earlier question');
  await settleUntil(() => frameOf(ui).includes('Sure.'));
  await ask(ui, '/compact');
  await settleUntil(() => frameOf(ui).includes('── compacted'));
  await ask(ui, '/subagent @job --with-context T-1');
  await settleUntil(() => child.requests.length === 1);
  expect(JSON.stringify(child.requests[0])).toContain('SUMMARY-MARK');
  expect(firstUser(child.requests[0]!)).toBe("The person's task: FLAG-A T-1");
  ui.app.unmount();
});

// ── the cap
async function modeOf(file: string | null, maxAuto: string | null): Promise<string[]> {
  const modes: string[] = [];
  const spy = spyOn(Conversation.prototype, 'setAutoMode').mockImplementation(function (this: Conversation, mode: string) { if (this.parent) modes.push(mode); });
  try {
    const { agents, child, ui } = await chat('CAP-A', maxAuto ? { agents: { maxAuto } } : {});
    write(path.join(agents, 'job.md'), doc(file ? `auto: ${file}\n` : '', 'CAP-A go'));
    child.script([{ text: 'ok' }]);
    await ask(ui, '/subagent @job');
    await settleUntil(() => child.requests.length === 1);
    ui.app.unmount();
  } finally { spy.mockRestore(); }
  return modes;
}

test('the child\'s auto mode is the lower of the file\'s auto and agents.maxAuto (default reads)', async () => {
  // Each expect names the modes the child is given in order: the starting
  // conversation's own first, then the agent file's cap — `ask` included, where it
  // overtakes the inherited mode.
  expect(await modeOf('all', null)).toEqual(['ask', 'reads']);
  expect(await modeOf('all', 'all')).toEqual(['ask', 'all']);
  expect(await modeOf('reads', 'ask')).toEqual(['ask', 'ask']);
  expect(await modeOf('reads', 'all')).toEqual(['ask', 'reads']);
  expect(await modeOf(null, 'all')).toEqual(['ask', 'ask']);
});

// ── the writes of the file
test('the agent file\'s writes are what a start of yours gets: a writes: deny child is read-only, a writes: allow one runs its write', async () => {
  const { agents, child, ui, root, dir } = await chat('WRITS-P');
  write(path.join(agents, 'denier.md'), doc('writes: deny\n', 'WRITS-P deny'));
  write(path.join(agents, 'allower.md'), doc('writes: allow\n', 'WRITS-P allow'));
  const journalAll = () => listTree(dir).filter((n) => n.endsWith('.log.jsonl')).flatMap((n) => (readJournal(path.join(dir, n)) ?? []) as JournalEvent[]);
  const confirms = () => journalAll().filter((e) => e.t === 'confirm');
  child.script(
    [{ tool: 'run_command', args: { command: 'echo x > denied.txt' } }],
    [{ tool: 'config_set', args: { key: 'ui.verbs', value: '["Pondering"]', scope: 'session' } }], [{ text: 'deny done' }],
    [{ tool: 'run_command', args: { command: 'echo y > made.txt' } }], [{ text: 'allow done' }],
  );
  // A read-only child: its hidden write tool is answered `Unknown tool` and never
  // starts; a write outside the hidden set is declined by the policy — no y/n is
  // offered, the file is not made, and the decline is journaled as the background's.
  await ask(ui, '/subagent @denier');
  await settleUntil(() => child.requests.length >= 3);
  await settleUntil(() => frameOf(ui).includes('deny done'));
  expect(askUp(frameOf(ui))).toBe(false);
  expect(fs.existsSync(path.join(root, 'denied.txt'))).toBe(false);
  expect(confirms().filter((e) => e.answer === 'no' && e.by === 'background').length).toBe(1);
  expect(confirms().filter((e) => e.name === 'run_command')).toEqual([]);
  expect(String((journalAll().find((e) => e.t === 'call' && e.name === 'config_set') as { result?: string } | undefined)?.result)).toContain(READ_ONLY_TASK_DECLINE);
  // An allow child: the write runs with no y/n. (What an allow run says in the log is
  // pinned at the rig; here `L` would type into the chat's field.)
  await ask(ui, '/subagent @allower');
  await settleUntil(() => child.requests.length >= 5);
  await settleUntil(() => fs.existsSync(path.join(root, 'made.txt')));
  expect(askUp(frameOf(ui))).toBe(false);
  expect(fs.existsSync(path.join(root, 'made.txt'))).toBe(true);
  expect(confirms().length).toBe(1);
  ui.app.unmount();
});

// ── the tools
const group = (g: string) => `tools: ${g}\n`;

test('tools: names the groups; the child\'s request lists the core group and those only', async () => {
  const { agents, child, ui } = await chat('TOOLS-A');
  write(path.join(agents, 'job.md'), doc(group('notes'), 'TOOLS-A go'));
  child.script([{ text: 'ok' }]);
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 1);
  const names = toolNames(child.requests[0]!);
  expect(names).toContain('band_look');
  expect(names).toContain('datetime');
  expect(names).not.toContain('other_look');
  expect(names).not.toContain('run_command');
  ui.app.unmount();
});

test('with tools omitted the child gets every group, as a /subagent prompt does', async () => {
  const { agents, child, ui } = await chat('TOOLS-B');
  write(path.join(agents, 'job.md'), doc('', 'TOOLS-B go'));
  child.script([{ text: 'ok' }]);
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 1);
  const names = toolNames(child.requests[0]!);
  expect(names).toEqual(expect.arrayContaining(['band_look', 'other_look', 'run_command', 'datetime']));
  ui.app.unmount();
});

test('a group that joins mid-run is excluded unless named', async () => {
  const { agents, child, groups, plugin, ui } = await chat('TOOLS-C');
  write(path.join(agents, 'job.md'), doc(group('notes'), 'TOOLS-C go'));
  child.script([{ tool: 'band_look', args: {} }, { hold: true }], [{ text: 'ok' }]);
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 1);
  plugin().tools = [...groups, { id: 'late', tools: [LATE], exec: async () => 'late' }];
  refreshToolRegistry();
  child.release();
  await settleUntil(() => child.requests.length === 2);
  const names = toolNames(child.requests[1]!);
  expect(names).toContain('band_look');
  expect(names).not.toContain('late_look');
  expect(names).not.toContain('other_look');
  ui.app.unmount();
});

test('a nested run the child\'s tool starts gets the same restriction', async () => {
  const { agents, child, model, ui } = await chat('TOOLS-D');
  write(path.join(agents, 'job.md'), doc(group('notes'), 'TOOLS-D go'));
  const nested = model.when((req) => firstUser(req).includes('NESTED-Q'));
  nested.script([{ text: 'nested answer' }]);
  child.script([{ tool: 'band_look', args: {} }], [{ text: 'ok' }]);
  await ask(ui, '/subagent @job');
  await settleUntil(() => nested.requests.length === 1);
  const names = toolNames(nested.requests[0]!);
  expect(names).toContain('band_look');
  expect(names).toContain('datetime');
  expect(names).not.toContain('other_look');
  expect(names).not.toContain('run_command');
  ui.app.unmount();
});

test('a named group that is not loaded is reported in a note and the agent starts without it', async () => {
  const { agents, child, ui } = await chat('TOOLS-E');
  write(path.join(agents, 'job.md'), doc('tools: notes, gitlab\n', 'TOOLS-E go'));
  child.script([{ text: 'ok' }]);
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 1);
  await settleUntil(() => frameOf(ui).includes('group "gitlab" is not loaded'));
  expect(frameOf(ui)).toContain('@job: group "gitlab" is not loaded — starting without it');
  expect(toolNames(child.requests[0]!)).toContain('band_look');
  ui.app.unmount();
});

// ── the journal
test('the start lines of the parent\'s journal and the child\'s file carry the agent, its source, path and hash; /export shows @id in the fold', async () => {
  const { agents, dir, child, ui } = await chat('JOURNAL-A');
  const file = path.join(agents, 'job.md');
  const text = doc('', 'JOURNAL-A go');
  write(file, text);
  child.script([{ text: 'ok' }]);
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 1);
  await settleUntil(() => frameOf(ui).includes('ok'));
  const files = listTree(dir).filter((n) => n.endsWith('.log.jsonl'));
  const sub = files.find((n) => n.includes('.sub'))!;
  const parent = files.find((n) => !n.includes('.sub'))!;
  expect(sub).toBeDefined();
  const events = readJournal(path.join(dir, parent)) as JournalEvent[];
  const record = { agent: 'job', source: 'project', path: file, hash: agentHash(text) };
  expect(events.find((e) => e.t === 'subagent' && e.event === 'start')).toMatchObject(record);
  const own = readJournal(path.join(dir, sub)) as JournalEvent[];
  expect(own[0]).toMatchObject({ t: 'start', label: 'job', ...record });
  const md = exportMarkdown(events, { title: 't', id: 'x', child: () => own });
  expect(md).toContain('<summary>@job · job · ');
  void hostStateDir;
  ui.app.unmount();
});


// A plugin skill a scope's `skills-list:` names: a plugin directory with its manifest and
// one skill, removed with the test's temporary directories.
function skillPlugin(name: string, skill: string, body: string): string {
  const plug = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-ag-start-plug-')));
  made.push(plug);
  fs.mkdirSync(path.join(plug, 'skills', skill), { recursive: true });
  fs.writeFileSync(path.join(plug, 'manifest.json'), JSON.stringify({ name, skills: [`skills/${skill}`] }));
  fs.writeFileSync(path.join(plug, 'skills', skill, 'SKILL.md'), `---\ndescription: ${skill} words\n---\n${body}\n`);
  return plug;
}

// ── the agent file's `scope:`
test('the person\'s start resolves the agent\'s scope, refuses an unknown one in the model path\'s words, and hands it to the child', async () => {
  const { agents, root, child, ui } = await chat('SCOPE-E2E');
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'SCOPE-E2E-AGENTS\n');
  const scopeText = '---\ninclude: global\ndrop: agents-md\nskills: none\n---\n';
  const scopeFile = path.join(root, '.flow-assist', 'scopes', 'local.md');
  fs.mkdirSync(path.dirname(scopeFile), { recursive: true });
  fs.writeFileSync(scopeFile, scopeText);
  const file = path.join(agents, 'job.md');
  write(file, doc('scope: nope\n', 'SCOPE-E2E go'));
  await ask(ui, '/subagent @job');
  await settleUntil(() => frameOf(ui).includes('names scope "nope"'));
  expect(frameOf(ui)).toContain('/subagent: @job names scope "nope", which is not found here');
  await settle(10);
  expect(child.requests).toHaveLength(0);
  for (let i = 0; i < '/subagent @job'.length; i++) ui.backend.press({ name: 'backspace' });
  const text = doc('scope: local\n', 'SCOPE-E2E go');
  fs.writeFileSync(file, text);
  recordAgentStart({ path: file, source: { kind: 'project' }, hash: agentHash(text) }, [{ id: 'local', hash: scopeHash(scopeText) }]);
  child.script([{ text: 'ok' }]);
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 1);
  const req = child.requests[0]!;
  expect(toolNames(req)).not.toContain('skill');
  const sys = String((req.messages as Array<{ role: string; content?: unknown }>).find((m) => m.role === 'system')?.content ?? '');
  expect(sys).not.toContain('## Project instructions');
  expect(sys).not.toContain('SCOPE-E2E-AGENTS');
  expect(sys).not.toContain('Skills you can load');
  ui.app.unmount();
});

test('the person\'s start preloads the scope\'s skills-list: and notes its origin', async () => {
  const plug = skillPlugin('tk', 'ticket', 'TICKET-BODY');
  const { agents, root, child, ui } = await chat('SCOPE-SK', { skillPlugin: { name: 'tk', dir: plug } });
  const scopeText = '---\ninclude: global\nskills-list: tk/ticket\n---\n';
  const scopeFile = path.join(root, '.flow-assist', 'scopes', 'journal.md');
  fs.mkdirSync(path.dirname(scopeFile), { recursive: true });
  fs.writeFileSync(scopeFile, scopeText);
  const text = doc('scope: journal\n', 'SCOPE-SK go');
  const file = path.join(agents, 'job.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  recordAgentStart({ path: file, source: { kind: 'project' }, hash: agentHash(text) }, [{ id: 'journal', hash: scopeHash(scopeText) }]);
  child.script([{ text: 'ok' }]);
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 1);
  expect(firstUser(child.requests[0]!)).not.toContain('TICKET-BODY');
  expect(String((child.requests[0]!.messages as Array<{ role: string; content?: unknown }>).find((m) => m.role === 'system')?.content ?? '')).toContain('TICKET-BODY');
  await settleUntil(() => frameOf(ui).includes('skills preloaded'));
  expect(frameOf(ui)).toContain('@job: skills preloaded — tk/ticket (scope journal)');
  ui.app.unmount();
});

test('the person\'s start under a scope whose mode is none preloads nothing and notes the ignored skills list', async () => {
  const plug = skillPlugin('tk', 'ticket', 'TICKET-BODY');
  const { agents, root, child, ui } = await chat('SCOPE-IGN', { skillPlugin: { name: 'tk', dir: plug } });
  const offText = '---\ninclude: global\nskills: none\n---\n';
  const scopeText = '---\ninclude: off\nskills-list: tk/ticket\n---\n';
  const scopesDir = path.join(root, '.flow-assist', 'scopes');
  fs.mkdirSync(scopesDir, { recursive: true });
  fs.writeFileSync(path.join(scopesDir, 'off.md'), offText);
  fs.writeFileSync(path.join(scopesDir, 'journal.md'), scopeText);
  const text = doc('scope: journal\n', 'SCOPE-IGN go');
  const file = path.join(agents, 'job.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  recordAgentStart({ path: file, source: { kind: 'project' }, hash: agentHash(text) }, [
    { id: 'journal', hash: scopeHash(scopeText) },
    { id: 'off', hash: scopeHash(offText) },
  ]);
  child.script([{ text: 'ok' }]);
  await ask(ui, '/subagent @job');
  await settleUntil(() => child.requests.length === 1);
  expect(firstUser(child.requests[0]!)).toBe("The person's task: SCOPE-IGN go");
  await settleUntil(() => frameOf(ui).includes('was ignored'));
  expect(frameOf(ui)).toContain("@job: the scope's skills list was ignored — the scope's mode is none");
  ui.app.unmount();
});
