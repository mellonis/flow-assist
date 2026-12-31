// The trust seam's own words: the agent kind's twin of the skill family's moved-content
// note, and the record-refusal sentence both kinds speak. One home each
// (`src/assistant/agent-trust.ts`), each cited against the twin it follows. Beside them the
// record over a scope chain (#185): the agent file's hash and every scope file its
// `scope:` resolves through.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentChanged, agentKey, agentMovedNote, agentTrustPath, agentTrustRequest, agentTrusted, recordAgentStart, recordRefusedNote, recordSkillLoad, skillChanged, skillKeyOf, skillTrusted, standingNow, trustedSkillsNow } from '../agent-trust.ts';
import { parseAgentFile } from '../agent-file.ts';
import { findScopes } from '../scope-find.ts';
import { resolveAgentScope, scopeChainOf } from '../scope-resolve.ts';
import { planAgentStart } from '../agent-model.ts';

const made: string[] = [];
afterEach(() => {
  fs.rmSync(agentTrustPath(), { force: true });
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
const doc = (header: string) => `---\ndescription: d\n${header}---\nbody\n`;

// A project whose scopes and agents are written by the test, and the finder a start reads.
function world() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-trust-scopes-')));
  made.push(root);
  fs.mkdirSync(path.join(root, '.git'));
  const config = { shell: { roots: [root] } };
  const scopesDir = path.join(root, '.flow-assist', 'scopes');
  const agentsDir = path.join(root, '.flow-assist', 'agents');
  return {
    root,
    scope: (name: string, text: string) => write(path.join(scopesDir, `${name}.md`), text),
    found: () => findScopes({ config, cwd: root, personDir: path.join(root, 'person') }),
    agent: (name: string, text: string) => {
      const file = write(path.join(agentsDir, `${name}.md`), text);
      const r = parseAgentFile(file, fs.readFileSync(file), { kind: 'project' });
      if (!r.ok) throw new Error(JSON.stringify(r.errors));
      return { ...r.agent, id: r.agent.name };
    },
  };
}

test('the agent kind\'s moved-content refusal is the skill twin\'s own sentence in the agent\'s voice', () => {
  // The twin of `skillMovedNote` (src/assistant/skill-command.ts:51): the bytes the record
  // would cover moved away from the ones the person was asked about (or the start ran) —
  // nothing was recorded and nothing started, and running the command again is the way
  // back. The file is named the agent kind's way (`@<id>`), the sentence is the twin's.
  expect(agentMovedNote('nightly')).toBe('@nightly changed while you were asked — nothing was recorded and nothing started; run /subagent @nightly again.');
  expect(agentMovedNote('tk/ticket')).toBe('@tk/ticket changed while you were asked — nothing was recorded and nothing started; run /subagent @tk/ticket again.');
});

test('the record refusal names the file in its own kind\'s spelling', () => {
  // One sentence (`recordRefusedNote`), the subject naming the kind: `skill «deploy»`,
  // `@nightly`.
  expect(recordRefusedNote('@nightly')).toBe('@nightly was not recorded: the trust record cannot be written here.');
  expect(recordRefusedNote('skill «deploy»')).toBe('skill «deploy» was not recorded: the trust record cannot be written here.');
});

// ── the record covers the scope chain (#185)
test('an agent with a scope records its chain: editing the scope file makes it changed until recorded again', () => {
  const w = world();
  w.scope('local', doc('include: global\ntools: todo\n'));
  const agent = w.agent('job', doc('scope: local\n'));
  const chain = scopeChainOf(agent, w.found());
  expect(chain.map((s) => s.id)).toEqual(['local']);
  expect(chain[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
  expect(agentTrusted({ ...agent, scopes: chain })).toBe(false);
  expect(standingNow()({ ...agent, scopes: chain })).toBe('unrecorded');
  expect(recordAgentStart(agent, chain)).toBe(true);
  expect(agentTrusted({ ...agent, scopes: chain })).toBe(true);
  expect(standingNow()({ ...agent, scopes: chain })).toBe('recorded');
  expect(agentChanged({ ...agent, scopes: chain })).toBe(false);

  // The scope file's bytes move under the record: the model would run a different tool
  // list, leash and model without the agent file itself ever changing.
  w.scope('local', doc('include: global\ntools: repo\n'));
  const edited = scopeChainOf(agent, w.found());
  expect(edited[0]!.hash).not.toBe(chain[0]!.hash);
  expect(agentTrusted({ ...agent, scopes: edited })).toBe(false);
  expect(standingNow()({ ...agent, scopes: edited })).toBe('changed');
  expect(agentChanged({ ...agent, scopes: edited })).toBe(true);
  // The person starts it once more and the record covers the new bytes.
  expect(recordAgentStart(agent, edited)).toBe(true);
  expect(agentTrusted({ ...agent, scopes: edited })).toBe(true);
  expect(agentChanged({ ...agent, scopes: edited })).toBe(false);
});

test('a scope the chain includes is covered too, and a scope the record never held', () => {
  const w = world();
  w.scope('base', doc('include: global\ntools: todo\n'));
  w.scope('local', doc('include: base\n'));
  const agent = w.agent('job', doc('scope: local\n'));
  const chain = scopeChainOf(agent, w.found());
  expect(chain.map((s) => s.id)).toEqual(['local', 'base']);
  expect(recordAgentStart(agent, chain)).toBe(true);
  expect(agentTrusted({ ...agent, scopes: chain })).toBe(true);

  // The included file moves.
  w.scope('base', doc('include: global\ntools: repo\n'));
  const afterBase = scopeChainOf(agent, w.found());
  expect(agentTrusted({ ...agent, scopes: afterBase })).toBe(false);
  expect(agentChanged({ ...agent, scopes: afterBase })).toBe(true);

  // A record made before the chain held `base` leaves the new scope uncovered.
  expect(recordAgentStart(agent, afterBase.filter((s) => s.id === 'local'))).toBe(true);
  expect(agentTrusted({ ...agent, scopes: afterBase })).toBe(false);
  expect(standingNow()({ ...agent, scopes: afterBase })).toBe('changed');
});

test('a record written as a bare hash reads as trusted for an unscoped file, and covers no scope', () => {
  const w = world();
  w.scope('local', doc('include: global\n'));
  const agent = w.agent('job', doc(''));
  // A record entry that is a bare hash — `"<key>": "<sha>"` — covers the file alone.
  write(agentTrustPath(), JSON.stringify({ files: { [agentKey(agent)]: agent.hash } }));
  expect(agentTrusted(agent)).toBe(true);
  expect(standingNow()(agent)).toBe('recorded');
  expect(agentChanged(agent)).toBe(false);
  // The same file under a scope chain is not covered by that record: `local` has no entry.
  const chain = scopeChainOf({ ...agent, scope: 'local' }, w.found());
  expect(chain.map((s) => s.id)).toEqual(['local']);
  expect(agentTrusted({ ...agent, scopes: chain })).toBe(false);
  expect(agentChanged({ ...agent, scopes: chain })).toBe(true);
  // …and a skill's bare-hash entry still reads as a string beside the agent objects.
  const mixed = JSON.parse(fs.readFileSync(agentTrustPath(), 'utf8'));
  mixed.files['skill:/x/deploy'] = 'skill-hash';
  write(agentTrustPath(), JSON.stringify(mixed));
  expect(agentTrusted(agent)).toBe(true);
});

test('an agent with no scope records and checks as it does: the entry carries an empty chain', () => {
  const w = world();
  const agent = w.agent('job', doc(''));
  expect(agentTrusted(agent)).toBe(false);
  expect(standingNow()(agent)).toBe('unrecorded');
  expect(recordAgentStart(agent)).toBe(true);
  expect(agentTrusted(agent)).toBe(true);
  expect(standingNow()(agent)).toBe('recorded');
  expect(agentChanged(agent)).toBe(false);
  const rec = JSON.parse(fs.readFileSync(agentTrustPath(), 'utf8')) as { files: Record<string, unknown> };
  expect(rec.files[agentKey(agent)]).toEqual({ agentHash: agent.hash, scopes: [] });
});

test('a start refuses a scoped agent whose scope changed since the person recorded it', () => {
  const w = world();
  w.scope('local', doc('include: global\ntools: todo\n'));
  const agent = w.agent('job', doc('scope: local\n'));
  recordAgentStart(agent, scopeChainOf(agent, w.found()));
  const starter = {
    found: () => ({ agents: [agent], shadowed: [], failed: [], errors: [], projectRead: true, projectDir: null, personDir: path.join(w.root, 'person') }),
    scopes: () => w.found(),
    cap: () => 'all' as const,
    loaded: () => new Set<string>(),
    labels: () => [],
  };
  const before = planAgentStart(starter, { agent: 'job', args: undefined, prompt: '' });
  expect(before.ok).toBe(true);
  w.scope('local', doc('include: global\ntools: repo\n'));
  expect(planAgentStart(starter, { agent: 'job', args: undefined, prompt: '' })).toEqual({
    ok: false, message: 'subagent: @job is not trusted here — ask the person to start @job once',
  });
});

test('a plugin scope is not a file of the trust record — a plugin\'s scope follows the plugin\'s trust', () => {
  // Ruling 13: a plugin's scope has no record, like a plugin's agent file. The chain holds
  // the project and person files the scope resolves through, and names no plugin scope.
  const w = world();
  const plug = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-trust-plug-')));
  made.push(plug);
  write(path.join(plug, 'manifest.json'), JSON.stringify({ name: 'tk', scopes: ['scopes/base.md'] }));
  write(path.join(plug, 'scopes', 'base.md'), '---\ninclude: global\n---\n');
  w.scope('local', '---\ninclude: tk/base\n---\n');
  const agent = w.agent('job', doc('scope: local\n'));
  const found = findScopes({ config: { shell: { roots: [w.root] } }, cwd: w.root, plugins: [{ name: 'tk', dir: plug }], personDir: path.join(w.root, 'person') });
  const chain = scopeChainOf(agent, found);
  expect(chain.map((c) => c.id)).toEqual(['local']);
});

// ── a skill a plugin serves: its own record, never its plugin's trust
test('a served skill\'s record is keyed by its server and URI, and trusts only the listing\'s hash', () => {
  // The record names the resource the person approved — `skill:mcp:<server>:<uri>`, the
  // format docs/plugins.md describes — and never the plugin's own trust.
  const served = (hash: string) => ({ path: 'skill://git-workflow/SKILL.md', source: { kind: 'mcp' as const, server: 'webstorm' }, hash });
  expect(skillKeyOf(served('a'.repeat(64)))).toBe('skill:mcp:webstorm:skill://git-workflow/SKILL.md');
  // No record at all: nothing is trusted and nothing reads as changed.
  expect(trustedSkillsNow()(served('a'.repeat(64)))).toBe(false);
  expect(skillTrusted(served('a'.repeat(64)))).toBe(false);
  expect(skillChanged(served('a'.repeat(64)))).toBe(false);
  // The person's record of this very listing: the one hash it holds is trusted.
  expect(recordSkillLoad(served('a'.repeat(64)))).toBe(true);
  const files = (JSON.parse(fs.readFileSync(agentTrustPath(), 'utf8')) as { files: Record<string, string> }).files;
  expect(files['skill:mcp:webstorm:skill://git-workflow/SKILL.md']).toBe('a'.repeat(64));
  expect(trustedSkillsNow()(served('a'.repeat(64)))).toBe(true);
  expect(skillTrusted(served('a'.repeat(64)))).toBe(true);
  expect(skillChanged(served('a'.repeat(64)))).toBe(false);
  // The listing moved to another hash: the record trusts nothing and the skill reads as changed.
  expect(trustedSkillsNow()(served('b'.repeat(64)))).toBe(false);
  expect(skillTrusted(served('b'.repeat(64)))).toBe(false);
  expect(skillChanged(served('b'.repeat(64)))).toBe(true);
});

// ── the trust ask names the scope's skills-list beside the file's own
test('the trust ask lists the file\'s skills first, then the scope\'s with (scope <name>)', () => {
  const w = world();
  w.scope('journal', doc('include: global\nskills: preload\nskills-list: plainlog/plainlog\n'));
  const agent = w.agent('job', doc('scope: journal\nskills: notes/base\n'));
  const scope = resolveAgentScope('journal', w.found());
  if (!scope.ok) throw new Error(scope.message);
  const { line } = agentTrustRequest(agent, 'job', 'ask', false, scope.scope);
  expect(line).toContain('skills: notes/base, plainlog/plainlog (scope journal) (loaded into its system prompt)');
});

test('the trust ask has no skills line when neither the file nor the scope names one', () => {
  const w = world();
  w.scope('journal', doc('include: global\n'));
  const agent = w.agent('job', doc('scope: journal\n'));
  const scope = resolveAgentScope('journal', w.found());
  if (!scope.ok) throw new Error(scope.message);
  expect(agentTrustRequest(agent, 'job', 'ask', false, scope.scope).line).not.toContain('skills:');
  expect(agentTrustRequest(agent, 'job', 'ask', false).line).not.toContain('skills:');
});

test('the trust ask lists the scope\'s names even when its mode is none or listed, and says they are not loaded', () => {
  const w = world();
  w.scope('off', doc('skills: none\n'));
  w.scope('quiet', doc('include: global\nskills: listed\n'));
  w.scope('journal-none', doc('include: off\nskills-list: plainlog/plainlog\n'));
  w.scope('journal-listed', doc('include: quiet\nskills-list: plainlog/plainlog\n'));
  const a = w.agent('a', doc('scope: journal-none\n'));
  const b = w.agent('b', doc('scope: journal-listed\n'));
  const none = resolveAgentScope('journal-none', w.found());
  const listed = resolveAgentScope('journal-listed', w.found());
  if (!none.ok || !listed.ok) throw new Error('the scope did not resolve');
  expect(none.scope.skills).toBe('none');
  expect(none.scope.preload).toEqual(['plainlog/plainlog']);
  expect(listed.scope.skills).toBe('listed');
  expect(agentTrustRequest(a, 'a', 'ask', false, none.scope).line)
    .toContain('skills: plainlog/plainlog (scope journal-none) (not loaded — the scope\'s mode is none)');
  expect(agentTrustRequest(b, 'b', 'ask', false, listed.scope).line)
    .toContain('skills: plainlog/plainlog (scope journal-listed) (not loaded — the scope\'s mode is listed)');
});
