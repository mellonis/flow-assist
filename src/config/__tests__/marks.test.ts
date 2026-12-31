// Which keys the model may change: two marks on the schema node (`modelMaySet`,
// `modelMaySave`), never under the model's own leash, seen through every zod wrapper,
// and a plugin marks its own keys the same way.
import { expect, test } from 'bun:test';
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { appliesOnRestart, hostConfigSchema, isDaemonKey, isLeashKey, modelMaySave, modelMaySet } from '../schema';
import { configMarks } from '../load';

// Every node of a schema with its dot path, each wrapper layer included — the way a
// mark could hide from a walk that only looked at the outer layer.
function nodes(schema: unknown, path = ''): { path: string; node: any }[] {
  const out: { path: string; node: any }[] = [];
  let cur = schema as any;
  while (cur) {
    out.push({ path, node: cur });
    if (cur.type === 'optional' || cur.type === 'nullable' || cur.type === 'default') { cur = cur.unwrap(); continue; }
    break;
  }
  if (cur?.shape) for (const [k, v] of Object.entries(cur.shape)) out.push(...nodes(v, path ? `${path}.${k}` : k));
  else if (cur?.type === 'record') out.push(...nodes(cur.valueType, path ? `${path}.*` : '*'));
  else if (cur?.type === 'array') out.push(...nodes(cur.element, path));
  return out;
}

const builtinSchemas = async () => {
  const { buildAssistantPlugin } = await import('../../plugins/assistant');
  const { buildKeycapsPlugin } = await import('../../plugins/keycaps');
  const make = ((_: string, shape: unknown) => shape) as never;
  const assistant = buildAssistantPlugin({ renders: {}, config: {}, make, z } as never) as { configSchema: unknown };
  const keycaps = buildKeycapsPlugin({ renders: {}, config: {}, make, z } as never) as { configSchema: unknown };
  return { assistant: assistant.configSchema, keycaps: keycaps.configSchema };
};

test('the host schema carries no mark under the model\'s leash, and may-save is always may-set', async () => {
  const all = [
    ...nodes(hostConfigSchema),
    ...Object.entries(await builtinSchemas()).flatMap(([name, s]) => nodes(s, `plugins.${name}`)),
  ];
  const marked = all.filter(({ node }) => modelMaySet.has(node) || modelMaySave.has(node));
  expect(marked.length).toBeGreaterThan(0);
  for (const { path } of marked) expect({ path, leash: isLeashKey(path) }).toEqual({ path, leash: false });
  // A save mark on a node without the set mark would be a key the model may write to
  // the file but not for the session — the narrower change refused, the wider allowed.
  const savedPaths = new Set(all.filter(({ node }) => modelMaySave.has(node)).map(({ path }) => path));
  const setPaths = new Set(all.filter(({ node }) => modelMaySet.has(node)).map(({ path }) => path));
  for (const p of savedPaths) expect({ p, set: setPaths.has(p) }).toEqual({ p, set: true });
});

test('the leash: ai, shell, web, the legacy fs roots, pipelines, triggers, schedules, a plugin\'s roots — and every key holding one', () => {
  for (const key of ['ai', 'ai.disabledTools', 'ai.baseUrl', 'ai.tokenEnv', 'shell.roots', 'shell.autoRun', 'shell.maxBackground', 'shell.jobChars', 'shell', 'agents.maxAuto', 'web.allowlist', 'fs.roots', 'pipelines', 'pipelines.disabled', 'pipelines.maxConcurrent', 'triggers', 'triggers.commits', 'schedules', 'schedules.disabled', 'plugins.repo.roots', 'plugins.repo.roots.0', 'plugins.repo', 'plugins']) {
    expect({ key, leash: isLeashKey(key) }).toEqual({ key, leash: true });
  }
  for (const key of ['ui.verbs', 'ui.mouse', 'sessions.keep', 'plugins.assistant.mode', 'plugins.repo.rootsNote']) {
    expect({ key, leash: isLeashKey(key) }).toEqual({ key, leash: false });
  }
});

// The keys the running daemon reads: a client's `:config set` writes its own file, which
// the daemon never sees, so a key the daemon reads is refused on screen and named for the
// CLI. `triggers` and `schedules` hold the person's levers over what the daemon fires.
test('the daemon\'s keys: ai, shell, web, sessions, pipelines, triggers, schedules — and a plugin\'s roots', () => {
  for (const key of ['ai.model', 'shell.roots', 'web.allowlist', 'sessions.keep', 'memory.file', 'project.instructionsCap', 'workspace.dir', 'user.name', 'cache.enabled', 'debug.logTools', 'pipelines', 'pipelines.disabled', 'pipelines.keepRuns', 'triggers', 'triggers.commits', 'schedules', 'schedules.disabled', 'plugins.repo.roots', 'plugins.repo', 'plugins']) {
    expect({ key, daemon: isDaemonKey(key) }).toEqual({ key, daemon: true });
  }
  for (const key of ['ui.verbs', 'ui.mouse', 'keys.chat', 'theme.dark', 'plugins.assistant.mode', 'plugins.repo.rootsNote']) {
    expect({ key, daemon: isDaemonKey(key) }).toEqual({ key, daemon: false });
  }
});

test('the background shell keys are in the schema as positive whole numbers, and the model may not set either', () => {
  const ok = hostConfigSchema.safeParse({ shell: { maxBackground: 2, jobChars: 1000 } });
  expect(ok.success).toBe(true);
  for (const bad of [{ maxBackground: 0 }, { maxBackground: 1.5 }, { jobChars: -1 }, { jobChars: '10' }]) {
    expect({ bad, ok: hostConfigSchema.safeParse({ shell: bad }).success }).toEqual({ bad, ok: false });
  }
  const walked = nodes(hostConfigSchema);
  for (const key of ['shell.maxBackground', 'shell.jobChars']) {
    const hits = walked.filter((n) => n.path === key);
    expect(hits.length).toBeGreaterThan(0);
    for (const { node } of hits) { expect(modelMaySet.has(node)).toBe(false); expect(modelMaySave.has(node)).toBe(false); }
  }
});

test('schedules.disabled is a list of entry ids, unmarked and a daemon root', () => {
  expect(hostConfigSchema.safeParse({ schedules: { disabled: ['morning-digest'] } }).success).toBe(true);
  expect(hostConfigSchema.safeParse({ schedules: { disabled: 'morning-digest' } }).success).toBe(false);
  const walked = nodes(hostConfigSchema);
  const hits = walked.filter((n) => n.path === 'schedules.disabled');
  expect(hits.length).toBeGreaterThan(0);
  for (const { node } of hits) { expect(modelMaySet.has(node)).toBe(false); expect(modelMaySave.has(node)).toBe(false); }
  expect(isLeashKey('schedules.disabled')).toBe(true);
  expect(isDaemonKey('schedules.disabled')).toBe(true);
});

// The person's trigger bindings: a rule name is a config path segment (`config set
// triggers.<rule>.pipelines …` reaches it) and the subtree is the person's alone.
test('triggers binds a rule to pipelines — unmarked, on the leash and a daemon root', () => {
  expect(hostConfigSchema.safeParse({ triggers: { 'release-watcher': { pipelines: ['release-notes'], project: '/repo' } } }).success).toBe(true);
  expect(hostConfigSchema.safeParse({ triggers: { 'release-watcher': { pipelines: ['release-notes'], paused: true } } }).success).toBe(true);
  expect(hostConfigSchema.safeParse({ triggers: { 'release-watcher': { pipelines: 'release-notes' } } }).success).toBe(false);
  // A rule with a dot or a slash is refused: the record's key is a plain word.
  expect(hostConfigSchema.safeParse({ triggers: { 'a.b': { pipelines: ['p'] } } }).success).toBe(false);
  expect(hostConfigSchema.safeParse({ triggers: { 'a/b': { pipelines: ['p'] } } }).success).toBe(false);
  const hits = nodes(hostConfigSchema).filter((n) => n.path.startsWith('triggers'));
  expect(hits.length).toBeGreaterThan(0);
  for (const { node } of hits) { expect(modelMaySet.has(node)).toBe(false); expect(modelMaySave.has(node)).toBe(false); }
  expect(isLeashKey('triggers.release-watcher.pipelines')).toBe(true);
  expect(isDaemonKey('triggers.release-watcher.pipelines')).toBe(true);
});

test('the host\'s own marks: what the model may set, save, and what waits for a restart', async () => {
  const plugins = await builtinSchemas();
  const marks = (key: string) => {
    const m = configMarks(hostConfigSchema, key, plugins);
    return { set: !!m.maySet, save: !!m.maySave, restart: m.restart };
  };
  expect(marks('ui.verbs')).toEqual({ set: true, save: true, restart: false });
  expect(marks('ui.mouse')).toEqual({ set: true, save: true, restart: true });
  expect(marks('sessions.keep')).toEqual({ set: false, save: false, restart: true });
  expect(marks('plugins.assistant.mode')).toEqual({ set: true, save: true, restart: true });
  expect(marks('plugins.assistant.panel.side')).toEqual({ set: true, save: true, restart: false });
  expect(marks('plugins.keycaps.enabled')).toEqual({ set: true, save: true, restart: true });
  // Unmarked: the default is read-only.
  expect(marks('ai.model')).toEqual({ set: false, save: false, restart: false });
  expect(marks('user.name')).toEqual({ set: false, save: false, restart: false });
  expect(marks('keys.chat')).toEqual({ set: false, save: false, restart: true });
  expect(marks('ui')).toEqual({ set: false, save: false, restart: false });
  // A mark says why, and the model is shown the reason.
  expect(configMarks(hostConfigSchema, 'ui.verbs', plugins).maySet?.reason).toBeTruthy();
});

test('a mark is seen through optional, default and partial, at any depth', () => {
  const inner = z.boolean().register(modelMaySet, { reason: 'r' }).register(modelMaySave, { reason: 'r' });
  const root = z.object({
    a: z.object({ flag: inner.optional() }).optional(),
    b: z.object({ flag: z.boolean().register(modelMaySet, { reason: 'r' }) }).partial().optional(),
    c: z.object({ flag: z.number().register(modelMaySet, { reason: 'r' }).default(3) }).optional(),
    d: z.object({ slow: z.boolean() }).register(appliesOnRestart, {}).optional(),
  });
  expect(configMarks(root, 'a.flag')).toMatchObject({ maySet: { reason: 'r' }, maySave: { reason: 'r' } });
  expect(configMarks(root, 'b.flag').maySet).toEqual({ reason: 'r' });
  expect(configMarks(root, 'b.flag').maySave).toBeNull();
  expect(configMarks(root, 'c.flag').maySet).toEqual({ reason: 'r' });
  // A restart mark on a node counts for every key under it.
  expect(configMarks(root, 'd.slow').restart).toBe(true);
  // An unknown key has no marks.
  expect(configMarks(root, 'a.nope')).toEqual({ maySet: null, maySave: null, restart: false });
});

test('a save mark without the set mark saves nothing; a mark under the leash is inert', () => {
  const plugins = {
    repo: z.object({
      roots: z.array(z.string()).register(modelMaySet, { reason: 'x' }).register(modelMaySave, { reason: 'x' }).optional(),
      theme: z.string().register(modelMaySave, { reason: 'x' }).optional(),
      shown: z.boolean().register(modelMaySet, { reason: 'x' }).register(modelMaySave, { reason: 'x' }).optional(),
    }).optional(),
  };
  expect(configMarks(hostConfigSchema, 'plugins.repo.roots', plugins)).toMatchObject({ maySet: null, maySave: null });
  expect(configMarks(hostConfigSchema, 'plugins.repo.theme', plugins)).toMatchObject({ maySet: null, maySave: null });
  expect(configMarks(hostConfigSchema, 'plugins.repo.shown', plugins)).toMatchObject({ maySet: { reason: 'x' }, maySave: { reason: 'x' } });
  // A root schema of its own that marks a key under `ai`: still the leash.
  const root = z.object({ ai: z.object({ model: z.string().register(modelMaySet, { reason: 'x' }) }).optional() });
  expect(configMarks(root, 'ai.model').maySet).toBeNull();
});

// The bundled plugins' own schemas hold what the model must never touch — a repository's
// roots, a server's URL, command, headers and token variable. None of them carries a mark
// at all (docs/plugins.md: a key holding a path, a command, a URL or a token stays
// unmarked), and none under the leash. The walk takes whatever `plugins-available/` holds
// with a manifest, so the host suite still passes with it empty.
test('the bundled plugins mark none of their keys', async () => {
  const dir = path.join(import.meta.dir, '../../../plugins-available');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, 'manifest.json'))) : [];
  const make = ((_: string, shape: unknown) => shape) as never;
  for (const name of names) {
    const mod = await import(path.join(dir, name, 'src', 'index.ts'));
    const plugin = await (mod.default as (ctx: unknown) => unknown)({ renders: {}, config: {}, make, z, modelMaySet, modelMaySave, appliesOnRestart }) as { configSchema?: unknown };
    if (!plugin?.configSchema) continue;
    const walked = nodes(plugin.configSchema, `plugins.${name}`);
    expect(walked.length).toBeGreaterThan(1);
    const marked = walked.filter(({ node }) => modelMaySet.has(node) || modelMaySave.has(node)).map(({ path: p }) => p);
    expect({ name, marked }).toEqual({ name, marked: [] });
    // And a mark there would be inert where the leash is: repo's roots.
    for (const { path: p } of walked) if (/\.roots(\.|$)/.test(p)) expect(isLeashKey(p)).toBe(true);
  }
});
