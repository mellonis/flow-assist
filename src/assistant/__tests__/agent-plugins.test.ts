import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentPluginsOf, brainOnlyPluginsOf } from '../agent-plugins.ts';
import { trustPlugin } from '../../loader/trust.ts';
import { findScopes } from '../scope-find.ts';
import { resolveScope } from '../scope-resolve.ts';

const plugins = [
  { name: 'core', dir: '/p/core' },
  { name: 'kit', dir: '/p/kit' },
  { name: 'off', dir: '/p/off' },
  { name: 'wait', dir: '/p/wait' },
  { name: 'nodir' },
];

test('a plugin offers agents unless it is built in, disabled in this run, untrusted or has no directory', () => {
  const skip = { builtins: ['core'], disabled: new Set(['off']), untrusted: [{ name: 'wait' }] };
  expect(agentPluginsOf(plugins, skip)).toEqual([{ name: 'kit', dir: '/p/kit' }]);
  expect(agentPluginsOf(plugins, { ...skip, disabled: new Set() }).map((p) => p.name)).toEqual(['kit', 'off']);
});

// An enabled directory with a plugin in it, as the person's install has: the link in
// `enabled/` leads to the plugin's own directory.
function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-agent-plugins-'));
  const enabledDir = path.join(root, 'enabled');
  fs.mkdirSync(enabledDir);
  const trustFile = path.join(root, 'plugins.trusted.json');
  // A record the host's own first start has opened: from then on a plugin is trusted
  // only by its recorded word.
  fs.writeFileSync(trustFile, JSON.stringify({ firstStartDone: true, dirs: {}, forgotten: {} }));
  const put = (name: string, manifest: Record<string, unknown>, files: Record<string, string> = {}) => {
    const dir = path.join(root, 'available', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name, version: '0.1.0', hostApi: 4, ...manifest }));
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    fs.symlinkSync(dir, path.join(enabledDir, name));
    return dir;
  };
  const trust = (name: string) => {
    const ok = trustPlugin(enabledDir, name, { file: trustFile, modelShell: false, yes: true });
    if (!ok.ok) throw new Error(ok.error);
  };
  return { root, enabledDir, trustFile, put, trust };
}

test('a brain-only plugin the person trusts is offered to the client finders, at the directory its link leads to', () => {
  const w = world();
  const journal = w.put('journal', { brainOnly: true, scopes: ['scopes/base.md'] }, {
    'scopes/base.md': '---\ndescription: the journal\ntools: plainlog_day\nskills-list: journal/format\n---\n',
  });
  w.trust('journal');
  const skip = { builtins: [], disabled: new Set<string>(), untrusted: [], trust: { file: w.trustFile, modelShell: false } };
  expect(brainOnlyPluginsOf(w.enabledDir, skip)).toEqual([{ name: 'journal', dir: fs.realpathSync(journal) }]);
  // And the scope it ships is offered and resolves, which is what `/scope` and
  // `/subagent @<name>` read.
  const found = findScopes({ config: {}, cwd: null, plugins: brainOnlyPluginsOf(w.enabledDir, skip), personDir: path.join(w.root, 'no-scopes') });
  expect(found.scopes.map((s) => s.id)).toEqual(['journal/base']);
  const resolved = resolveScope('journal/base', found);
  // The scope names a skill, so the skill tool rides beside its own list.
  expect(resolved.ok && resolved.scope.tools).toEqual(['plainlog_day', 'skill']);
  // The scope's skills mode and dropped prompt parts resolve as the daemon resolves them.
  if (resolved.ok) {
    expect(resolved.scope.skills).toBe('preload');
    expect(resolved.scope.preload).toEqual(['journal/format']);
    expect(resolved.scope.drop).toContain('agents-md');
  }
});

test('a brain-only plugin that is untrusted, disabled in this run, refused, broken or incompatible is not offered', () => {
  const w = world();
  w.put('untrusted', { brainOnly: true, scopes: ['scopes/a.md'] });
  w.put('off', { brainOnly: true, scopes: ['scopes/a.md'] });
  w.put('named-off', { brainOnly: true, scopes: ['scopes/a.md'] });
  w.put('old', { brainOnly: true, hostApi: 1, scopes: ['scopes/a.md'] });
  w.put('both', { brainOnly: true, scopes: ['scopes/a.md'] });
  for (const name of ['off', 'named-off', 'old', 'both']) w.trust(name);
  const skip = {
    builtins: [], disabled: new Set(['off']), untrusted: [{ name: 'named-off' }],
    trust: { file: w.trustFile, modelShell: false },
  };
  expect(brainOnlyPluginsOf(w.enabledDir, skip).map((p) => p.name)).toEqual(['both']);
  // The loader's own filter still applies to the plugins this process DID load.
  expect(agentPluginsOf([{ name: 'off', dir: '/p/off' }, { name: 'both', dir: '/p/both' }], skip).map((p) => p.name)).toEqual(['both']);
});

test('a plugin the client loads is not listed as brain-only, and no enabled directory offers nothing', () => {
  const w = world();
  w.put('plain', { scopes: ['scopes/a.md'] });
  w.trust('plain');
  const skip = { builtins: [], disabled: new Set<string>(), untrusted: [], trust: { file: w.trustFile, modelShell: false } };
  expect(brainOnlyPluginsOf(w.enabledDir, skip)).toEqual([]);
  expect(brainOnlyPluginsOf(undefined, skip)).toEqual([]);
  expect(brainOnlyPluginsOf(path.join(w.root, 'missing'), skip)).toEqual([]);
});
