import { afterEach, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentsBlock, AGENT_DESCRIPTION_MAX, planAgentStart, type AgentStartPlan, type AgentStarter } from '../agent-model.ts';
import { agentKey, agentTrustPath, agentTrustRequest } from '../agent-trust.ts';
import { findScopes, type FoundScopes } from '../scope-find.ts';
import type { FoundAgent } from '../agent-find.ts';
import type { PreloadName, PreloadedSkill } from '../agent-skills.ts';

const made: string[] = [];
afterEach(() => {
  fs.rmSync(agentTrustPath(), { force: true });
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const agent = (name: string, description: string, kind: 'project' | 'plugin' = 'plugin', model?: string): FoundAgent => ({
  id: name, name, description, params: [], tools: null, skills: [], auto: 'ask', writes: null, onAsk: [], body: 'b', path: path.join('/x', `${name}.md`),
  source: kind === 'plugin' ? { kind: 'plugin', plugin: 'p' } : { kind: 'project' }, hash: 'h', ...(model ? { model } : {}),
});

const scopeDoc = (header: string) => `---\ndescription: d\n${header}---\n`;

// The scopes found: `<name>.md` written under a project's `.flow-assist/scopes`, read back
// through the finder a start uses.
function scopesWith(files: Record<string, string>): FoundScopes {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-model-scopes-')));
  made.push(root);
  fs.mkdirSync(path.join(root, '.git'));
  const dir = path.join(root, '.flow-assist', 'scopes');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, `${name}.md`), text);
  return findScopes({ config: { shell: { roots: [root] } }, cwd: root, personDir: path.join(root, 'person') });
}

// The starter a start runs with, under the test's own scopes, cap and loaded groups.
const starterOf = (a: FoundAgent, extra: Partial<AgentStarter> = {}): AgentStarter => ({
  found: () => ({ agents: [a], shadowed: [], failed: [], errors: [], projectRead: true, projectDir: null, personDir: '/x' }),
  cap: () => 'all',
  loaded: () => new Set<string>(),
  labels: () => [],
  ai: () => AI,
  ...extra,
});

// A plan over the test's own scopes (the finder stands in for the conversation's) and cap.
const planFor = (a: FoundAgent, extra: Omit<Partial<AgentStarter>, 'scopes' | 'cap'> & { scopes?: FoundScopes; cap?: 'ask' | 'reads' | 'all' } = {}, call: { model?: string } = {}): AgentStartPlan => {
  const { scopes, cap, ...rest } = extra;
  return planAgentStart(starterOf(a, { ...(cap ? { cap: () => cap } : {}), ...(scopes ? { scopes: () => scopes } : {}), ...rest }), { agent: a.id, args: undefined, prompt: '', ...call });
};

test('a long description is clipped to one line of at most 200 characters with an ellipsis', () => {
  const block = agentsBlock({ agents: [agent('a', `first line\n${'x'.repeat(500)}`)] });
  const line = block.split('\n')[1]!;
  expect(line.startsWith('@a — first line xxx')).toBe(true);
  expect(line.endsWith('…')).toBe(true);
  expect(line.length).toBe('@a — '.length + AGENT_DESCRIPTION_MAX);
  expect(agentsBlock({ agents: [agent('b', 'short')] })).toContain('@b — short');
});

test('the trust record is read once for the whole block, not once per agent', () => {
  const real = fs.readFileSync;
  let reads = 0;
  const spy = spyOn(fs, 'readFileSync').mockImplementation(((p: unknown, ...rest: unknown[]) => {
    if (String(p) === agentTrustPath()) reads++;
    return (real as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof fs.readFileSync);
  try {
    agentsBlock({ agents: [agent('a', 'd', 'project'), agent('b', 'd', 'project'), agent('c', 'd', 'project')] });
  } finally { spy.mockRestore(); }
  expect(reads).toBe(1);
});

test('agents that are not recorded are named in one line, by name only, capped at twenty; a running one is left out', () => {
  const many = Array.from({ length: 25 }, (_, i) => agent(`p${String(i).padStart(2, '0')}`, 'SECRET description', 'project'));
  const block = agentsBlock({ agents: [agent('ok', 'fine'), ...many] }, (a) => (a.id === 'ok' ? 'recorded' : a.id === 'p01' ? 'changed' : 'unrecorded'));
  const [listed, held] = block.split('\n').slice(-2) as [string, string];
  expect(block).toContain('@ok — fine');
  expect(listed).toBe('@ok — fine');
  expect(held.startsWith('Agents found that you cannot start yet: @p00 (unrecorded), @p01 (changed since recorded), @p02 (unrecorded)')).toBe(true);
  expect(held).toContain('@p19 (unrecorded). If you need one, ask the person to start it once with /subagent @name.');
  expect(held).not.toContain('@p20');
  expect(block).not.toContain('SECRET');
  const running = new Set([agentKey(many[0]!)]);
  expect(agentsBlock({ agents: [many[0]!] }, () => 'unrecorded', running)).toBe('');
  expect(agentsBlock({ agents: [many[0]!] }, () => 'unrecorded')).toContain('@p00 (unrecorded)');
});

// ── a start resolves the role: RWB is the marked-default provider and holds both
// roles; RWB2 holds its OWN `fast`.
const AI = {
  providers: {
    RWB: { default: true, models: { 'small-model': { role: 'fast', contextWindow: 256_000 }, 'big-model': { role: 'deep', contextWindow: 512_000 } } },
    RWB2: { models: { second: { role: 'fast' } } },
  },
};

// The plan a start makes for one agent file; `call.model` is the role the tool call
// named, `provider` the starting conversation's scope.
const okPlan = (a: FoundAgent, call: { model?: string } = {}, provider?: () => string | undefined) => {
  const plan = planAgentStart({
    found: () => ({ agents: [a], shadowed: [], failed: [], errors: [], projectRead: true, projectDir: null, personDir: '/x' }),
    cap: () => 'all',
    loaded: () => new Set<string>(),
    labels: () => [],
    ai: () => AI,
    ...(provider ? { provider } : {}),
  }, { agent: a.id, args: undefined, prompt: '', ...call });
  if (!plan.ok) throw new Error(`plan refused: ${plan.message}`);
  return plan;
};

test('the role the agent file names is the model the child runs', () => {
  const plan = okPlan(agent('a', 'd', 'plugin', 'fast'));
  expect(plan.model).toBe('small-model');
  expect(plan.roleNote).toBe('');
});

test('the role the call names wins over the file\'s', () => {
  const plan = okPlan(agent('a', 'd', 'plugin', 'fast'), { model: 'deep' });
  expect(plan.model).toBe('big-model');
  expect(plan.roleNote).toBe('');
});

test('a role the provider does not hold is one note and no model', () => {
  const plan = okPlan(agent('a', 'd', 'plugin', 'nope'));
  expect(plan.model).toBeUndefined();
  expect(plan.roleNote).toBe('role "nope" is not held here (RWB) — using the conversation\'s model');
});

test('a model id in the file is not a role: the same one note', () => {
  const plan = okPlan(agent('a', 'd', 'plugin', 'small-model'));
  expect(plan.model).toBeUndefined();
  expect(plan.roleNote).toContain('role "small-model" is not held here');
});

test('the role resolves within the provider the caller scopes to', () => {
  // RWB2 holds its OWN `fast`: a start scoped to it runs that holder, never RWB's.
  const plan = okPlan(agent('a', 'd', 'plugin', 'fast'), {}, () => 'RWB2');
  expect(plan.model).toBe('RWB2/second');
  expect(plan.roleNote).toBe('');
});

test('no role anywhere: no model and no note', () => {
  const plan = okPlan(agent('a', 'd'));
  expect('model' in plan).toBe(false);
  expect(plan.roleNote).toBe('');
});

test('the start plan carries the writes of its file', () => {
  expect(okPlan({ ...agent('a', 'd'), writes: 'allow' }).writes).toBe('allow');
  expect(okPlan({ ...agent('a', 'd'), writes: 'deny' }).writes).toBe('deny');
});

test('the trust question names the role the file gives the work, and nothing when it names none', () => {
  expect(agentTrustRequest(agent('a', 'd', 'project', 'fast'), 'a', 'reads', false).line).toContain('model: fast (a role your config marks on a model)');
  expect(agentTrustRequest(agent('b', 'd', 'project'), 'b', 'reads', false).line).not.toContain('model: ');
});

// ── `scope:` in the agent file: the scope resolved at the start and carried on the plan.
test('the scope the file names is resolved into the plan and replaces the file\'s tool groups', () => {
  const scopes = scopesWith({ local: scopeDoc('tools: read_file, todo\n') });
  const plan = planFor({ ...agent('a', 'd', 'plugin'), tools: ['notes'], scope: 'local' }, { scopes });
  if (!plan.ok) throw new Error(`plan refused: ${plan.message}`);
  expect(plan.scope).toMatchObject({ name: 'local', tools: ['read_file', 'todo'] });
  // A scope's tool names replace the file's groups (#185): no group is named.
  expect(plan.toolGroups).toBeNull();
  expect(plan.absent).toEqual([]);
});

test('an agent file with no scope keeps its tool groups, its absent list and no scope', () => {
  const plan = planFor({ ...agent('a', 'd', 'plugin'), tools: ['notes', 'gitlab'] }, { loaded: () => new Set(['notes']) });
  if (!plan.ok) throw new Error(`plan refused: ${plan.message}`);
  expect(plan.toolGroups).toEqual(['notes', 'gitlab']);
  expect(plan.absent).toEqual(['gitlab']);
  expect(plan.scope).toBeUndefined();
  expect('scope' in plan).toBe(false);
});

test('a scope no place offers refuses the start with the readable line, and so does no finder at all', () => {
  const scopes = scopesWith({ local: scopeDoc('include: global\n') });
  expect(planFor({ ...agent('a', 'd', 'plugin'), scope: 'nope' }, { scopes })).toEqual({
    ok: false, message: 'subagent: @a names scope "nope", which is not found here',
  });
  expect(planFor({ ...agent('a', 'd', 'plugin'), scope: 'local' })).toEqual({
    ok: false, message: 'subagent: @a names scope "local", which is not found here',
  });
});

test('a scope that cannot be resolved — a cycle, a broken file — refuses the start with the resolution\'s message', () => {
  const cycle = scopesWith({ a: scopeDoc('include: b\n'), b: scopeDoc('include: a\n') });
  const plan = planFor({ ...agent('a', 'd', 'plugin'), scope: 'a' }, { scopes: cycle });
  expect(plan.ok).toBe(false);
  if (plan.ok) return;
  expect(plan.message).toContain('subagent: @a names scope "a"');
  expect(plan.message).toContain('include cycle: a → b → a');
});

test('the leash: the scope\'s auto wins over the file\'s, and the cap still holds', () => {
  const scopes = scopesWith({ wide: scopeDoc('include: global\nauto: all\n'), quiet: scopeDoc('include: global\n') });
  const wide = planFor({ ...agent('a', 'd', 'plugin'), auto: 'ask', scope: 'wide' }, { scopes, cap: 'all' });
  expect(wide.ok && wide.mode).toBe('all');
  // A scope never raises a run above the person's cap.
  const capped = planFor({ ...agent('a', 'd', 'plugin'), auto: 'ask', scope: 'wide' }, { scopes, cap: 'reads' });
  expect(capped.ok && capped.mode).toBe('reads');
  // A scope that states no auto leaves the file's own.
  const fromFile = planFor({ ...agent('a', 'd', 'plugin'), auto: 'reads', scope: 'quiet' }, { scopes });
  expect(fromFile.ok && fromFile.mode).toBe('reads');
});

test('the scope\'s model is the model the child runs, under a role the call itself names', () => {
  const scopes = scopesWith({ local: scopeDoc('include: global\nmodel: fast\n') });
  const fromScope = planFor({ ...agent('a', 'd', 'plugin', 'deep'), scope: 'local' }, { scopes });
  expect(fromScope.ok && fromScope.model).toBe('small-model');
  const fromCall = planFor({ ...agent('a', 'd', 'plugin', 'deep'), scope: 'local' }, { scopes }, { model: 'deep' });
  expect(fromCall.ok && fromCall.model).toBe('big-model');
});

// A catalogue for a scope's `model:` ref: RWB is the marked-default provider, holding
// the first model and a fast holder; ollama holds a local catalogue and no role.
const REF_AI = {
  providers: {
    RWB: { default: true, models: { coder: { role: 'default' }, mini: { role: 'fast' }, cheap: {} } },
    ollama: { models: { llama3: {}, mistral: {} } },
  },
};

test('a scope\'s <provider>/<id> model resolves against that provider, whatever the chat runs on', () => {
  const scopes = scopesWith({ local: scopeDoc('include: global\nmodel: ollama/llama3\n') });
  const plan = planFor({ ...agent('a', 'd', 'plugin', 'deep'), scope: 'local' }, { scopes, ai: () => REF_AI, provider: () => 'RWB' });
  if (!plan.ok) throw new Error(`plan refused: ${plan.message}`);
  expect(plan.model).toBe('ollama/llama3');
  expect(plan.roleNote).toBe('');
});

test('a scope\'s class climbs the ladder within the run\'s provider, its note in roleNote', () => {
  const scopes = scopesWith({ local: scopeDoc('include: global\nmodel: deep\n') });
  const plan = planFor({ ...agent('a', 'd', 'plugin'), scope: 'local' }, { scopes, ai: () => REF_AI, provider: () => 'RWB' });
  if (!plan.ok) throw new Error(`plan refused: ${plan.message}`);
  // RWB holds no deep: the nearest class held there is fast.
  expect(plan.model).toBe('mini');
  expect(plan.roleNote).toBe('model class "deep" is not held here — using "fast"');
});

test('a scope\'s model ref the catalogue does not hold is one note and the conversation\'s model', () => {
  const scopes = scopesWith({ local: scopeDoc('include: global\nmodel: ollama/nope\n') });
  const plan = planFor({ ...agent('a', 'd', 'plugin', 'deep'), scope: 'local' }, { scopes, ai: () => REF_AI, provider: () => 'RWB' });
  if (!plan.ok) throw new Error(`plan refused: ${plan.message}`);
  expect('model' in plan).toBe(false);
  expect(plan.roleNote).toBe('model "ollama/nope" is not held here — using the conversation\'s model');
});

test('the role the call names still wins over the scope\'s model ref', () => {
  const scopes = scopesWith({ local: scopeDoc('include: global\nmodel: ollama/llama3\n') });
  const plan = planFor({ ...agent('a', 'd', 'plugin'), scope: 'local' }, { scopes, ai: () => REF_AI, provider: () => 'RWB' }, { model: 'fast' });
  if (!plan.ok) throw new Error(`plan refused: ${plan.message}`);
  expect(plan.model).toBe('mini');
  expect(plan.roleNote).toBe('');
});

test('a built-in scope resolves with no file at all: global allows every tool and names no group', () => {
  const plan = planFor({ ...agent('a', 'd', 'plugin'), tools: ['notes'], scope: 'global' }, { scopes: scopesWith({}) });
  if (!plan.ok) throw new Error(`plan refused: ${plan.message}`);
  expect(plan.scope).toMatchObject({ name: 'global', tools: ['*'], skills: 'preload', drop: [] });
  expect(plan.toolGroups).toBeNull();
});

test('the scope\'s skills mode decides whether the file\'s skills preload: preload loads them, listed and none skip and note them', () => {
  const scopes = scopesWith({
    listed: scopeDoc('include: global\nskills: listed\n'),
    none: scopeDoc('include: global\nskills: none\n'),
    withIt: scopeDoc('include: global\nskills: preload\n'),
  });
  const alpha = { id: 'alpha', source: 'person', path: '/x/alpha/SKILL.md', hash: 'h' };
  const withSkills = { ...agent('a', 'd', 'plugin'), skills: ['alpha'] };
  const run = (scope?: string) => {
    const calls: PreloadName[][] = [];
    const plan = planFor({ ...withSkills, ...(scope ? { scope } : {}) }, {
      scopes,
      preload: (names, agentId) => { calls.push([...names]); return { ok: true, skills: [alpha], text: `PRELOAD-TEXT ${agentId}` }; },
    });
    if (!plan.ok) throw new Error(`plan refused: ${plan.message}`);
    return { plan, calls };
  };
  const plain = run();
  expect(plain.calls).toEqual([[{ name: 'alpha' }]]);
  expect(plain.plan.skills).toEqual([alpha]);
  expect(plain.plan.note).toBe('@a: skills preloaded — alpha');
  expect(plain.plan.prompt).toContain('PRELOAD-TEXT a');
  expect(plain.plan.head).not.toContain('PRELOAD-TEXT');
  // `global` and an explicit `preload` mode are today's behaviour.
  for (const name of ['global', 'withIt']) {
    const kept = run(name);
    expect(kept.calls).toEqual([[{ name: 'alpha' }]]);
    expect(kept.plan.skills).toEqual([alpha]);
    expect(kept.plan.note).toBe('@a: skills preloaded — alpha');
    expect(kept.plan.prompt).toContain('PRELOAD-TEXT a');
  }
  for (const name of ['listed', 'none']) {
    const skipped = run(name);
    expect(skipped.calls).toEqual([]);
    expect(skipped.plan.skills).toEqual([]);
    // The file names skills the mode does not preload: the start runs and says so.
    expect(skipped.plan.note).toBe(`@a: skills ignored — the scope's mode is ${name}`);
    expect(skipped.plan.prompt).not.toContain('PRELOAD-TEXT');
    expect(skipped.plan.head).not.toContain('PRELOAD-TEXT');
  }
});

test('a scope\'s skills-list: reaches the starter after the file\'s names, and the note names each origin', () => {
  const scopes = scopesWith({ journal: scopeDoc('skills-list: plainlog/plainlog, plainlog/notes\n') });
  const alpha: PreloadedSkill = { id: 'alpha', source: 'person', path: '/x/alpha/SKILL.md', hash: 'h' };
  const framed: PreloadedSkill[] = [
    alpha,
    { id: 'plainlog/plainlog', source: 'plugin', path: '/x/p/SKILL.md', hash: 'h', scope: 'journal' },
    { id: 'plainlog/notes', source: 'plugin', path: '/x/p/notes/SKILL.md', hash: 'h', scope: 'journal' },
  ];
  const calls: PreloadName[][] = [];
  const plan = planFor({ ...agent('a', 'd', 'plugin'), skills: ['alpha'], scope: 'journal' }, {
    scopes,
    preload: (names) => { calls.push([...names]); return { ok: true, skills: framed, text: 'PRELOAD-TEXT' }; },
  });
  if (!plan.ok) throw new Error(`plan refused: ${plan.message}`);
  expect(calls).toEqual([[
    { name: 'alpha' },
    { name: 'plainlog/plainlog', scope: 'journal' },
    { name: 'plainlog/notes', scope: 'journal' },
  ]]);
  expect(plan.skills).toEqual(framed);
  expect(plan.note).toBe('@a: skills preloaded — alpha, plainlog/plainlog (scope journal), plainlog/notes (scope journal)');
  expect(plan.prompt).toContain('PRELOAD-TEXT');
  expect(plan.head).not.toContain('PRELOAD-TEXT');
});

test('a scope that names skills while its mode is none preloads nothing and notes the ignored list', () => {
  const scopes = scopesWith({ journalNone: scopeDoc('include: bare\nskills-list: plainlog/plainlog\n') });
  const calls: unknown[] = [];
  const plan = planFor({ ...agent('a', 'd', 'plugin'), skills: ['alpha'], scope: 'journalNone' }, {
    scopes,
    preload: (names) => { calls.push(names); return { ok: true, skills: [], text: 'PRELOAD-TEXT' }; },
  });
  if (!plan.ok) throw new Error(`plan refused: ${plan.message}`);
  expect(plan.scope?.skills).toBe('none');
  expect(plan.scope?.preload).toEqual(['plainlog/plainlog']);
  expect(calls).toEqual([]);
  expect(plan.skills).toEqual([]);
  expect(plan.note).toBe("@a: the scope's skills list was ignored — the scope's mode is none");
  expect(plan.prompt).not.toContain('PRELOAD-TEXT');
});

test('a scope\'s include: bare with skills: preload preloads the names it lists', () => {
  const scopes = scopesWith({ journalPreload: scopeDoc('include: bare\nskills: preload\nskills-list: plainlog/plainlog\n') });
  const framed: PreloadedSkill[] = [{ id: 'plainlog/plainlog', source: 'plugin', path: '/x/p/SKILL.md', hash: 'h', scope: 'journalPreload' }];
  const calls: PreloadName[][] = [];
  const plan = planFor({ ...agent('a', 'd', 'plugin'), scope: 'journalPreload' }, {
    scopes,
    preload: (names) => { calls.push([...names]); return { ok: true, skills: framed, text: 'PRELOAD-TEXT' }; },
  });
  if (!plan.ok) throw new Error(`plan refused: ${plan.message}`);
  expect(calls).toEqual([[{ name: 'plainlog/plainlog', scope: 'journalPreload' }]]);
  expect(plan.note).toBe('@a: skills preloaded — plainlog/plainlog (scope journalPreload)');
  expect(plan.prompt).toContain('PRELOAD-TEXT');
});

test('the trust question carries the writes of its file — the loudest grant the person is consenting to', () => {
  expect(agentTrustRequest({ ...agent('a', 'd', 'project'), writes: 'allow' }, 'a', 'reads', false).line).toContain('writes: allow');
  expect(agentTrustRequest({ ...agent('b', 'd', 'project'), writes: 'deny' }, 'b', 'reads', false).line).toContain('writes: deny');
  // The key omitted reads as `ask`, and the request says that too.
  expect(agentTrustRequest(agent('c', 'd', 'project'), 'c', 'reads', false).line).toContain('writes: ask');
});

test('a scope\'s writes overrides the file\'s — the last scope in the chain wins, a file alone keeps its own', () => {
  const scopes = scopesWith({
    deny: scopeDoc('include: global\nwrites: deny\n'),
    ask: scopeDoc('include: global\nwrites: ask\n'),
  });
  const withAllow = { ...agent('a', 'd', 'plugin'), writes: 'allow' as const };
  const plain = planFor(withAllow, { scopes });
  expect(plain.ok && plain.writes).toBe('allow');
  const scoped = planFor({ ...withAllow, scope: 'deny' }, { scopes });
  expect(scoped.ok && scoped.writes).toBe('deny');
  const scopedAsk = planFor({ ...withAllow, scope: 'ask' }, { scopes });
  expect(scopedAsk.ok && scopedAsk.writes).toBe('ask');
  // A scope that states none leaves the file's own in place; a file that states none
  // falls to the worker default.
  const noWrites = scopeDoc('include: global\n');
  const quiet = planFor({ ...withAllow, scope: 'quiet' }, { scopes: scopesWith({ quiet: noWrites }) });
  expect(quiet.ok && quiet.writes).toBe('allow');
  const bare = planFor(agent('b', 'd', 'plugin'), { scopes });
  expect(bare.ok && bare.writes).toBe('ask');
});
