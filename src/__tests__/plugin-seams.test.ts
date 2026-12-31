// The plugin contract's two seams: `skills()` serves skills to the host's registry (read
// under the same filter agent files are), and `host.services.pluginStateDir()` gives a
// plugin a directory of its own under the host's state directory, made on the call.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir } from '../config/load.ts';
import { makeFactory, type Plugin, type PluginSkill } from '../loader/plugin.ts';
import { brainPluginApi } from '../server/brain-plugins.ts';
import { PLUGIN_SKILL_ID, pluginSkillsOf } from '../assistant/plugin-skills.ts';
import { pluginStateDirFor } from '../runtime/plugin-state.ts';
import { createServices } from '../runtime/services.ts';

afterEach(() => {
  fs.rmSync(path.join(hostStateDir(), 'plugins'), { recursive: true, force: true });
});

const skill = (id: string, extra: Partial<PluginSkill> = {}): PluginSkill => ({
  id,
  name: id.split('/').at(-1) ?? id,
  description: 'one line',
  path: `skill://${id.split('/').at(-1)}/SKILL.md`,
  hash: 'a'.repeat(64),
  filePaths: ['SKILL.md'],
  read: async () => ({ ok: true, text: 'body' }),
  ...extra,
});

// A plugin built through `make`, as the host holds it: loaded from a directory, so the
// collector offers what it serves.
const pluginOf = (name: string, skills: () => PluginSkill[]): Plugin => {
  const p = makeFactory({})('notes', { name: 'notes', skills });
  p.name = name;
  p.dir = `/plugins/${name}`;
  return p;
};

test('the brain half gets a state directory of its own, made on the call and the same every time', () => {
  const plugin = makeFactory({})('notes', { name: 'notes' });
  const api = brainPluginApi(plugin, { config: {}, services: {}, plugins: [plugin] });
  const services = api.host.services as unknown as { pluginStateDir?: () => string };
  const dir = services.pluginStateDir?.();
  expect(dir).toBe(path.join(hostStateDir(), 'plugins', 'notes'));
  expect(fs.statSync(dir!).isDirectory()).toBe(true);
  expect(services.pluginStateDir?.()).toBe(dir);
  // A second view answers the same directory — resolved on every call, as hostStateDir is.
  const again = brainPluginApi(plugin, { config: {}, services: {}, plugins: [plugin] });
  expect((again.host.services as unknown as { pluginStateDir?: () => string }).pluginStateDir?.()).toBe(dir);
});

test('a name that is not a plugin name makes no directory', () => {
  expect(() => pluginStateDirFor('../x')).toThrow('not a plugin name');
  expect(fs.existsSync(path.join(hostStateDir(), 'plugins'))).toBe(false);
});

test('the base services carry neither seam — the per-plugin views bind the state directory', () => {
  const services = createServices({ config: {}, tools: [], repo: {} as never, onExit: () => {} } as never);
  expect(services.pluginStateDir).toBeUndefined();
  expect(services.pluginSkills).toBeUndefined();
  expect('pluginStateDir' in services).toBe(false);
  expect('pluginSkills' in services).toBe(false);
});

test('the collector reads a plugin\'s skills hook', () => {
  const served = skill('mcp/notes/notes-style');
  const plugin = pluginOf('notes', () => [served]);
  expect(pluginSkillsOf([plugin], { builtins: [], disabled: new Set(), untrusted: [] })).toEqual([served]);
});

test('a builtin, disabled, untrusted or directoryless plugin\'s skills are not offered', () => {
  const plugin = pluginOf('notes', () => [skill('mcp/notes/notes-style')]);
  const skip = { builtins: [] as string[], disabled: new Set<string>(), untrusted: [] as { name: string }[] };
  expect(pluginSkillsOf([plugin], { ...skip, builtins: ['notes'] })).toEqual([]);
  expect(pluginSkillsOf([plugin], { ...skip, disabled: new Set(['notes']) })).toEqual([]);
  expect(pluginSkillsOf([plugin], { ...skip, untrusted: [{ name: 'notes' }] })).toEqual([]);
  expect(pluginSkillsOf([{ ...plugin, dir: undefined }], skip)).toEqual([]);
});

test('an entry with a bad id or a missing field is dropped and reported', () => {
  const good = skill('mcp/notes/notes-style');
  const badId = skill('notes/style');
  const tooShort = skill('mcp/a');
  const noRead = skill('mcp/notes/unreadable', { read: undefined as never });
  const noHash = skill('mcp/notes/hashless', { hash: '' });
  const noFiles = skill('mcp/notes/fileless', { filePaths: [] });
  const noDescription = skill('mcp/notes/describeless', { description: 7 as never });
  const plugin = pluginOf('notes', () => [good, badId, tooShort, noRead, noHash, noFiles, noDescription]);
  const errors: Array<{ plugin: string; why: string }> = [];
  const kept = pluginSkillsOf([plugin], { builtins: [], disabled: new Set(), untrusted: [] }, (p, why) => errors.push({ plugin: p, why }));
  expect(kept).toEqual([good]);
  expect(errors.map((e) => e.plugin)).toEqual(['notes', 'notes', 'notes', 'notes', 'notes', 'notes']);
  expect(errors[0]!.why).toContain('notes/style');
  expect(errors[1]!.why).toContain('mcp/a');
  expect(errors[2]!.why).toContain('mcp/notes/unreadable');
  expect(errors[3]!.why).toContain('mcp/notes/hashless');
  expect(errors[4]!.why).toContain('mcp/notes/fileless');
  expect(errors[5]!.why).toBe('mcp/notes/describeless: description is not a string');
});

test('a throwing skills hook gives nothing for that plugin and is named through onError', () => {
  const ok = pluginOf('other', () => [skill('mcp/other/tool')]);
  const broken = pluginOf('broken', () => { throw new Error('boom'); });
  const errors: string[] = [];
  const kept = pluginSkillsOf([broken, ok], { builtins: [], disabled: new Set(), untrusted: [] }, (p, why) => errors.push(`${p}: ${why}`));
  expect(kept.map((s) => s.id)).toEqual(['mcp/other/tool']);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain('broken');
  expect(errors[0]).toContain('boom');
});

test('the first of two equal ids keeps it; the later one is dropped and reported', () => {
  const first = skill('mcp/notes/notes-style');
  const duplicate = skill('mcp/notes/notes-style');
  const a = pluginOf('notes', () => [first]);
  const b = pluginOf('other', () => [duplicate]);
  const errors: string[] = [];
  const kept = pluginSkillsOf([a, b], { builtins: [], disabled: new Set(), untrusted: [] }, (p, why) => errors.push(`${p}: ${why}`));
  expect(kept).toEqual([first]);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain('other');
  expect(errors[0]).toContain('mcp/notes/notes-style');
});

test('an id is mcp/<server>/<skill-path> — three segments or more', () => {
  expect(PLUGIN_SKILL_ID.test('mcp/notes/notes-style')).toBe(true);
  expect(PLUGIN_SKILL_ID.test('mcp/webstorm/git-workflow')).toBe(true);
  expect(PLUGIN_SKILL_ID.test('mcp/webstorm/acme/billing/refunds')).toBe(true);
  expect(PLUGIN_SKILL_ID.test('notes/style')).toBe(false);
  expect(PLUGIN_SKILL_ID.test('mcp/a')).toBe(false);
  expect(PLUGIN_SKILL_ID.test('mcp//a')).toBe(false);
  expect(PLUGIN_SKILL_ID.test('mcp/a/../b')).toBe(false);
});
