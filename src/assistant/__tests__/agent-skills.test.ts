// The skills an agent file or a scope names, resolved when a run starts: one skill framed
// once however many names reach it, and every refusal and the preloaded note naming who
// named the skill — the file, or the scope it came from (`(scope <name>)`).
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PRELOAD_MAX_CHARS, preloadNames, preloadNote, preloadSkills } from '../agent-skills.ts';
import { parseAgentFile } from '../agent-file.ts';
import { agentTrustPath, skillKeyOf } from '../agent-trust.ts';
import { parseScopeFile } from '../scope-file.ts';
import { loadSkillFresh } from '../skill-file.ts';
import { findSkills, type FoundSkills } from '../skill-find.ts';
import type { PluginSkill } from '../../loader/plugin.ts';

const made: string[] = [];
const tmp = (p: string) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(agentTrustPath(), { force: true }); });

const doc = (description: string, body = 'do it') => `---\ndescription: ${description}\n---\n${body}\n`;
const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };

// The person's record of a skill directory as it is now.
function record(dir: string): void {
  const fresh = loadSkillFresh(dir, { kind: 'person' });
  if (!fresh.ok) throw new Error('record: unreadable');
  const file = agentTrustPath();
  let files: Record<string, string> = {};
  try { files = (JSON.parse(fs.readFileSync(file, 'utf8')) as { files: Record<string, string> }).files; } catch { /* none yet */ }
  files[skillKeyOf(fresh.skill)] = fresh.skill.hash;
  write(file, JSON.stringify({ files }));
}

// A world of skills: the person's (recorded, or not), one plugin's, and a finder over both.
function world(pluginName = 'tk', pluginSkills: PluginSkill[] = []) {
  const root = tmp('fa-preload-root-');
  const personDir = path.join(tmp('fa-preload-person-'), 'skills');
  const plug = tmp('fa-preload-plug-');
  const listed: string[] = [];
  const person = (name: string, body: string, recorded = true): void => {
    const dir = path.join(personDir, name);
    write(path.join(dir, 'SKILL.md'), doc(name, body));
    if (recorded) record(dir);
  };
  const pluginSkill = (name: string, body: string): void => {
    write(path.join(plug, 'skills', name, 'SKILL.md'), doc(name, body));
    listed.push(`skills/${name}`);
    write(path.join(plug, 'manifest.json'), JSON.stringify({ name: pluginName, skills: listed }));
  };
  const finder = (): FoundSkills => findSkills({ config: { shell: { roots: [root] } }, cwd: root, plugins: [{ name: pluginName, dir: plug }], pluginSkills, personDir });
  return { person, pluginSkill, finder };
}

// ── the names ──────────────────────────────────────────────────────────────────
test('preloadNames gives the file\'s skills with no origin, then the scope\'s under the scope\'s name', () => {
  expect(preloadNames(['alpha', 'beta'], { name: 'journal', preload: ['plainlog/plainlog', 'notes/base'] })).toEqual([
    { name: 'alpha' },
    { name: 'beta' },
    { name: 'plainlog/plainlog', scope: 'journal' },
    { name: 'notes/base', scope: 'journal' },
  ]);
  expect(preloadNames(['alpha'], null)).toEqual([{ name: 'alpha' }]);
  expect(preloadNames(['alpha'], { name: 'journal', preload: [] })).toEqual([{ name: 'alpha' }]);
  expect(preloadNames([], { name: 'journal', preload: ['plainlog/plainlog'] })).toEqual([{ name: 'plainlog/plainlog', scope: 'journal' }]);
});

// ── the wording ────────────────────────────────────────────────────────────────
test('a file-named skill keeps the existing words and its bare id in the note', () => {
  const w = world();
  w.person('alpha', 'ALPHA-BODY');
  const r = preloadSkills(['alpha'], 'job', w.finder);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.skills).toHaveLength(1);
  expect(r.skills[0]).toMatchObject({ id: 'alpha', source: 'person' });
  expect('scope' in r.skills[0]!).toBe(false);
  expect(r.text).toContain('ALPHA-BODY');
  expect(preloadNote('job', r.skills)).toBe('@job: skills preloaded — alpha');
});

test('a missing skill fails the start in the existing words; a scope origin says which scope named it', () => {
  const w = world();
  expect(preloadSkills(['ghost'], 'job', w.finder)).toEqual({ ok: false, message: '@job names the skill «ghost»: no skill named ghost — /skill lists them' });
  expect(preloadSkills(preloadNames([], { name: 'journal', preload: ['tk/ghost'] }), 'job', w.finder)).toEqual({
    ok: false,
    message: '@job names the skill «tk/ghost» (scope journal): no skill named tk/ghost — /skill lists them',
  });
});

test('an untrusted skill names its origin beside the id', () => {
  const w = world();
  w.person('secret', 'S', false);
  expect(preloadSkills(['secret'], 'job', w.finder)).toEqual({
    ok: false,
    message: '@job: the skill «secret» is not trusted (new or changed) — ask the person to run /skill secret once',
  });
  expect(preloadSkills(preloadNames([], { name: 'journal', preload: ['secret'] }), 'job', w.finder)).toEqual({
    ok: false,
    message: '@job: the skill «secret» (scope journal) is not trusted (new or changed) — ask the person to run /skill secret once',
  });
});

// ── a skill served over MCP is never preloaded ─────────────────────────────────
test('a skill served over MCP is refused at preload in its own words, before its body is read', () => {
  let reads = 0;
  const served: PluginSkill = {
    id: 'mcp/webstorm/acme/billing', name: 'billing', description: 'billing rules', path: 'skill://acme/Billing/SKILL.md',
    hash: 'a'.repeat(64), filePaths: ['SKILL.md'],
    read: async () => { reads++; return { ok: true, text: 'BILLING-BODY' }; },
  };
  const w = world('tk', [served]);
  expect(preloadSkills(['mcp/webstorm/acme/billing'], 'job', w.finder)).toEqual({
    ok: false,
    message: '@job names the skill «mcp/webstorm/acme/billing»: a skill served over MCP is loaded on demand, not preloaded',
  });
  expect(preloadSkills(preloadNames([], { name: 'journal', preload: ['mcp/webstorm/acme/billing'] }), 'job', w.finder)).toEqual({
    ok: false,
    message: '@job names the skill «mcp/webstorm/acme/billing» (scope journal): a skill served over MCP is loaded on demand, not preloaded',
  });
  expect(reads).toBe(0);
});

test('an agent file\'s skills: and a scope\'s skills-list: still refuse an mcp id by their own grammar', () => {
  const agent = parseAgentFile('/a/job.md', '---\ndescription: d\nskills: mcp/webstorm/acme/billing\n---\nbody');
  expect(agent.ok).toBe(false);
  if (!agent.ok) expect(agent.errors[0]!.message).toBe('malformed skill name «mcp/webstorm/acme/billing» — a name, or plugin/name');
  const scope = parseScopeFile('/a/base.md', '---\nskills-list: mcp/webstorm/acme/billing\n---\n');
  expect(scope.ok).toBe(false);
  if (!scope.ok) expect(scope.errors[0]!.message).toBe('malformed skill name «mcp/webstorm/acme/billing» — plugin/name (letters, digits, - _ .)');
});

// Two skills of the largest a SKILL.md may be frame past the preload cap.
const BIG = 'x'.repeat(32_700);

test('the cap names the skill that crosses it and its origin', () => {
  const w = world();
  w.pluginSkill('one', BIG);
  w.pluginSkill('two', BIG);
  const first = preloadSkills(['tk/one'], 'job', w.finder);
  expect(first.ok).toBe(true);
  expect(preloadSkills(preloadNames(['tk/one'], { name: 'journal', preload: ['tk/two'] }), 'job', w.finder)).toEqual({
    ok: false,
    message: `@job: the skill «tk/two» (scope journal) takes the preload past ${PRELOAD_MAX_CHARS / 1024} KiB — name fewer or smaller skills`,
  });
  // The file's own name carries no origin suffix.
  w.person('big', BIG);
  expect(preloadSkills(['big', 'tk/one'], 'job', w.finder)).toEqual({
    ok: false,
    message: `@job: the skill «tk/one» takes the preload past ${PRELOAD_MAX_CHARS / 1024} KiB — name fewer or smaller skills`,
  });
});

// ── one skill, framed once ─────────────────────────────────────────────────────
test('a skill the file and a scope both name is framed once, by the file, with no scope suffix', () => {
  const w = world('plainlog');
  w.pluginSkill('plainlog', 'PLAINLOG-BODY');
  const names = preloadNames(['plainlog'], { name: 'journal', preload: ['plainlog/plainlog'] });
  const r = preloadSkills(names, 'job', w.finder);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.skills).toHaveLength(1);
  expect(r.skills[0]).toMatchObject({ id: 'plainlog/plainlog', source: 'plugin' });
  expect('scope' in r.skills[0]!).toBe(false);
  expect(r.text.split('PLAINLOG-BODY')).toHaveLength(2);
  expect(preloadNote('job', r.skills)).toBe('@job: skills preloaded — plainlog/plainlog');
});

test('a skill framed once counts once towards the cap', () => {
  const w = world();
  w.pluginSkill('huge', BIG);
  const r = preloadSkills([{ name: 'huge' }, { name: 'huge', scope: 'journal' }, { name: 'tk/huge', scope: 'ledger' }], 'job', w.finder);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.skills).toHaveLength(1);
  expect('scope' in r.skills[0]!).toBe(false);
});

test('a scope\'s skills are framed after the file\'s and the note names the scope', () => {
  const w = world();
  w.person('alpha', 'ALPHA-BODY');
  w.pluginSkill('ticket', 'TICKET-BODY');
  const names = preloadNames(['alpha'], { name: 'journal', preload: ['tk/ticket'] });
  const r = preloadSkills(names, 'job', w.finder);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.skills).toHaveLength(2);
  expect(r.skills[0]).toMatchObject({ id: 'alpha', source: 'person' });
  expect('scope' in r.skills[0]!).toBe(false);
  expect(r.skills[1]).toMatchObject({ id: 'tk/ticket', source: 'plugin', scope: 'journal' });
  expect(r.text.indexOf('ALPHA-BODY')).toBeLessThan(r.text.indexOf('TICKET-BODY'));
  expect(preloadNote('job', r.skills)).toBe('@job: skills preloaded — alpha, tk/ticket (scope journal)');
});

test('a scope\'s skill alone preloads under the scope\'s name, and an empty list loads nothing', () => {
  const w = world();
  w.pluginSkill('ticket', 'TICKET-BODY');
  const r = preloadSkills(preloadNames([], { name: 'journal', preload: ['tk/ticket'] }), 'job', w.finder);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.skills).toEqual([expect.objectContaining({ id: 'tk/ticket', scope: 'journal' })]);
  expect(r.text).toContain('TICKET-BODY');
  expect(preloadNote('job', r.skills)).toBe('@job: skills preloaded — tk/ticket (scope journal)');
  expect(preloadSkills([], 'job', w.finder)).toEqual({ ok: true, skills: [], text: '' });
  expect(preloadNote('job', [])).toBe('');
});
