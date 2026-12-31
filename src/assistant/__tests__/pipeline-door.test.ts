import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { agentTrustPath } from '../agent-trust.ts';
import type { FoundAgent, PluginAgentSource } from '../agent-find.ts';
import { canRunPipeline, hashArgs, runPipeline, sourceOf, type PipelineCaller, type PipelineDoorEnv } from '../pipeline-door.ts';
import type { PipelineLaunchOutcome, PipelineLaunchSpec } from '../../server/protocol.ts';

const made: string[] = [];
const tmp = (p: string) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); made.push(d); return d; };
afterEach(() => {
  fs.rmSync(agentTrustPath(), { force: true });
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };

// A project inside a root: `<root>/proj` is a git repository (a `.git` directory). The
// person's pipelines live in a temp directory of their own, never the host state's.
function world() {
  const root = tmp('fa-door-root-');
  const proj = path.join(root, 'proj');
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  const personDir = path.join(tmp('fa-door-person-'), 'pipelines');
  return { root, proj, personDir, config: { shell: { roots: [root] } } };
}
const pipelineFile = (w: ReturnType<typeof world>, name: string, text: string) =>
  write(path.join(w.proj, '.flow-assist', 'pipelines', `${name}.yaml`), text);
const agentDoc = (header = '', body = 'Do it.') => `---\ndescription: d\n${header}---\n${body}\n`;
const agentFile = (w: ReturnType<typeof world>, name: string, header = '', body = 'Do it.') =>
  write(path.join(w.proj, '.flow-assist', 'agents', `${name}.md`), agentDoc(header, body));

function plugin(name: string, manifest: { pipelines?: string[]; agents?: string[] }, files: Record<string, string>) {
  const dir = path.join(tmp('fa-door-plug-'), name);
  fs.mkdirSync(dir, { recursive: true });
  write(path.join(dir, 'manifest.json'), JSON.stringify({ name, ...manifest }));
  for (const [f, text] of Object.entries(files)) write(path.join(dir, f), text);
  return { name, dir };
}
const sourcesOf = (...plugins: Array<{ name: string; dir: string }>): PluginAgentSource[] => plugins.map((p) => ({ name: p.name, dir: p.dir }));

// The seam: a fake launch that records every spec, a recordTrust spy, and the active count.
function door(w: ReturnType<typeof world>, extra: {
  launch?: (spec: PipelineLaunchSpec) => Promise<PipelineLaunchOutcome>;
  activeCount?: () => number;
  config?: Record<string, unknown>;
  plugins?: PluginAgentSource[];
} = {}) {
  const specs: PipelineLaunchSpec[] = [];
  const trusted: FoundAgent[] = [];
  const events: string[] = [];
  const env: PipelineDoorEnv = {
    config: extra.config ?? w.config,
    cwd: w.proj,
    personDir: w.personDir,
    ...(extra.plugins ? { plugins: extra.plugins } : {}),
    launch: async (spec) => {
      specs.push(spec);
      events.push('launch');
      return extra.launch ? extra.launch(spec) : { ok: true, sessionId: `s-${specs.length}` };
    },
    activeCount: extra.activeCount ?? (() => 0),
    recordTrust: (agent) => { trusted.push(agent); events.push('record'); },
  };
  return { env, specs, trusted, events };
}

test('an unknown pipeline is not-found', async () => {
  const w = world();
  pipelineFile(w, 'broken-named', 'agent: job\nbogus: 1\n');
  pipelineFile(w, 'broken-noagent', 'description: no agent here\n');
  const { env, specs } = door(w);
  expect(await canRunPipeline(env, { kind: 'person' }, 'nope')).toEqual({ ok: false, reason: 'not-found', message: expect.stringContaining('nope') });
  expect(await runPipeline(env, { kind: 'person' }, 'nope')).toEqual({ ok: false, reason: 'not-found', message: expect.stringContaining('nope') });
  // A broken definition that names an agent is not-found with its reason; one that names
  // no agent at all is the agent missing.
  expect(await canRunPipeline(env, { kind: 'person' }, 'broken-named')).toEqual({ ok: false, reason: 'not-found', message: 'unknown key "bogus"' });
  expect(await canRunPipeline(env, { kind: 'person' }, 'broken-noagent')).toEqual({ ok: false, reason: 'agent-not-found', message: 'agent not found: the document names no agent' });
  expect(specs).toEqual([]);
});

test('a plugin not in allow is not-allowed; a person, a schedule entry and an event binding are never', async () => {
  const w = world();
  const plug = plugin('tk', { pipelines: ['pipelines/release.yaml'], agents: ['agents/job.md'] }, {
    'pipelines/release.yaml': 'agent: tk/job\nallow:\n  - release-watcher\n',
    'agents/job.md': agentDoc(),
  });
  const { env } = door(w, { plugins: sourcesOf(plug) });
  expect(await canRunPipeline(env, { kind: 'plugin', name: 'stranger' }, 'tk/release')).toEqual({
    ok: false, reason: 'not-allowed', message: expect.stringContaining('stranger'),
  });
  expect(await canRunPipeline(env, { kind: 'plugin', name: 'release-watcher' }, 'tk/release')).toEqual({ ok: true });
  const bypass: PipelineCaller[] = [
    { kind: 'person' },
    { kind: 'schedule', id: 's1' },
    { kind: 'event', plugin: 'tk', rule: 'opened' },
  ];
  for (const caller of bypass) expect(await canRunPipeline(env, caller, 'tk/release')).toEqual({ ok: true });
});

test('each caller is its own source; an event source carries the rule as key', async () => {
  expect(sourceOf({ kind: 'person' })).toEqual({ kind: 'person' });
  expect(sourceOf({ kind: 'plugin', name: 'tk' })).toEqual({ kind: 'plugin', plugin: 'tk' });
  expect(sourceOf({ kind: 'schedule', id: 's1' })).toEqual({ kind: 'schedule', id: 's1' });
  expect(sourceOf({ kind: 'event', plugin: 'tk', rule: 'opened' })).toEqual({ kind: 'event', plugin: 'tk', key: 'opened' });

  const w = world();
  const plug = plugin('tk', { pipelines: ['pipelines/release.yaml'], agents: ['agents/job.md'] }, {
    'pipelines/release.yaml': 'agent: tk/job\nallow: "*"\n',
    'agents/job.md': agentDoc(),
  });
  const { env, specs } = door(w, { plugins: sourcesOf(plug) });
  await runPipeline(env, { kind: 'schedule', id: 's1' }, 'tk/release', {}, { dedupeKey: 'schedule:s1@2027-01-01T00:00:00.000Z' });
  await runPipeline(env, { kind: 'event', plugin: 'tk', rule: 'opened' }, 'tk/release', {}, { dedupeKey: 'event:tk:opened:tk/release:abc' });
  await runPipeline(env, { kind: 'plugin', name: 'tk' }, 'tk/release');
  await runPipeline(env, { kind: 'person' }, 'tk/release');
  expect(specs.map((s) => s.source)).toEqual([
    { kind: 'schedule', id: 's1' },
    { kind: 'event', plugin: 'tk', key: 'opened' },
    { kind: 'plugin', plugin: 'tk' },
    { kind: 'person' },
  ]);
  // None of the callers names a project, so every launch starts with none.
  expect(specs.every((s) => s.project === undefined)).toBe(true);
});

test('a disabled pipeline answers disabled to the automatic callers; the person still runs it explicitly', async () => {
  const w = world();
  const plug = plugin('tk', { pipelines: ['pipelines/off.yaml', 'pipelines/on.yaml'], agents: ['agents/job.md'] }, {
    'pipelines/off.yaml': 'agent: tk/job\ndisabled: true\nallow: "*"\n',
    'pipelines/on.yaml': 'agent: tk/job\nallow: "*"\n',
    'agents/job.md': agentDoc(),
  });
  const person: PipelineCaller = { kind: 'person' };
  const automatic: PipelineCaller[] = [
    { kind: 'plugin', name: 'tk' },
    { kind: 'schedule', id: 's1' },
    { kind: 'event', plugin: 'tk', rule: 'r' },
  ];
  const off = door(w, { plugins: sourcesOf(plug) });
  for (const caller of automatic) {
    expect(await canRunPipeline(off.env, caller, 'tk/off')).toEqual({ ok: false, reason: 'disabled', message: expect.stringContaining('disabled in its definition') });
    expect(await runPipeline(off.env, caller, 'tk/off')).toEqual({ ok: false, reason: 'disabled', message: expect.stringContaining('disabled in its definition') });
  }
  expect(off.specs).toEqual([]);
  expect(await canRunPipeline(off.env, person, 'tk/off')).toEqual({ ok: true });
  expect(await runPipeline(off.env, person, 'tk/off')).toEqual({ ok: true, sessionId: 's-1' });
  expect(off.specs).toHaveLength(1);
  expect(off.specs[0]!.source).toEqual({ kind: 'person' });

  // The person's own list turns off a definition that does not say so itself.
  const listed = door(w, { plugins: sourcesOf(plug), config: { ...w.config, pipelines: { disabled: ['tk/on'] } } });
  for (const caller of automatic) {
    expect(await canRunPipeline(listed.env, caller, 'tk/on')).toEqual({ ok: false, reason: 'disabled', message: expect.stringContaining('pipelines.disabled') });
  }
  expect(listed.specs).toEqual([]);
  expect(await canRunPipeline(listed.env, person, 'tk/on')).toEqual({ ok: true });
  expect(await runPipeline(listed.env, person, 'tk/on')).toEqual({ ok: true, sessionId: 's-1' });
  expect(listed.specs).toHaveLength(1);
  // The list silent about it, the pipeline it does not name still runs.
  expect(await canRunPipeline(off.env, { kind: 'person' }, 'tk/on')).toEqual({ ok: true });
});

test('a missing or untrusted agent file is agent-not-found, and a plugin never records trust', async () => {
  const w = world();
  pipelineFile(w, 'ghost', 'agent: ghost\n');
  agentFile(w, 'job');
  pipelineFile(w, 'nightly', 'agent: job\nallow: "*"\n');
  const { env } = door(w);
  expect(await canRunPipeline(env, { kind: 'schedule', id: 's1', project: w.proj }, 'ghost')).toEqual({ ok: false, reason: 'agent-not-found', message: expect.stringContaining('@ghost') });
  expect(await canRunPipeline(env, { kind: 'schedule', id: 's1', project: w.proj }, 'nightly')).toEqual({ ok: false, reason: 'agent-not-found', message: expect.stringContaining('not trusted') });
  expect(await canRunPipeline(env, { kind: 'event', plugin: 'tk', rule: 'r', project: w.proj }, 'nightly')).toEqual({ ok: false, reason: 'agent-not-found', message: expect.stringContaining('not trusted') });
  expect(await canRunPipeline(env, { kind: 'plugin', name: 'p', project: w.proj }, 'nightly')).toEqual({ ok: false, reason: 'agent-not-found', message: expect.stringContaining('not trusted') });

  // The agent resolves in the project the run starts in: the definition is read through
  // env.cwd, but a caller with no project cannot resolve a project-level agent file.
  expect(await canRunPipeline(env, { kind: 'person' }, 'nightly')).toEqual({ ok: false, reason: 'agent-not-found', message: expect.stringContaining('@job') });

  // A plugin's own agent is trusted as it is found, and a plugin's run records no trust.
  const plug = plugin('tk', { pipelines: ['pipelines/run.yaml'], agents: ['agents/job.md'] }, {
    'pipelines/run.yaml': 'agent: tk/job\nallow: "*"\n',
    'agents/job.md': agentDoc(),
  });
  const pl = door(w, { plugins: sourcesOf(plug) });
  expect(await runPipeline(pl.env, { kind: 'plugin', name: 'tk' }, 'tk/run')).toEqual({ ok: true, sessionId: 's-1' });
  expect(pl.trusted).toEqual([]);
});

test('the person may run an untrusted file: canRun passes and the launch records the trust', async () => {
  const w = world();
  agentFile(w, 'job');
  pipelineFile(w, 'nightly', 'agent: job\n');
  const { env, specs, trusted, events } = door(w);
  const person: PipelineCaller = { kind: 'person', project: w.proj };
  expect(await canRunPipeline(env, person, 'nightly')).toEqual({ ok: true });
  expect(await runPipeline(env, person, 'nightly')).toEqual({ ok: true, sessionId: 's-1' });
  expect(specs).toHaveLength(1);
  // The trust record names the agent instance the launch used: the project's own file.
  expect(specs[0]!.agentFile).toBe('job');
  expect(specs[0]!.project).toBe(w.proj);
  expect(trusted.map((a) => a.id)).toEqual(['job']);
  expect(trusted[0]!.source).toEqual({ kind: 'project' });
  expect(events).toEqual(['launch', 'record']);

  // A refused launch records nothing.
  const refused = door(w, { launch: async () => ({ refused: 'pipelineLaunch: concurrency full — 2 pipelines run now (pipelines.maxConcurrent 2)' }) });
  expect(await runPipeline(refused.env, person, 'nightly')).toEqual({ ok: false, reason: 'cap-reached', message: expect.stringContaining('concurrency full') });
  expect(refused.trusted).toEqual([]);
});

test('required args come from the caller, defaults fill, a bad one is invalid-args', async () => {
  const w = world();
  agentFile(w, 'job', 'params: ticket, channel?\n', 'Write about {{ticket}} in {{channel}}.');
  pipelineFile(w, 'release', [
    'agent: job',
    'args:',
    '  ticket:',
    '    type: string',
    '    required: true',
    '    pattern: "^[A-Z]+-[0-9]+$"',
    '  channel:',
    '    type: string',
    '    required: false',
    '    default: stable',
    '    enum:',
    '      - stable',
    '      - beta',
    '',
  ].join('\n'));
  const { env, specs } = door(w);
  const person: PipelineCaller = { kind: 'person', project: w.proj };
  expect(await runPipeline(env, person, 'release', { ticket: 'ABC-1' })).toEqual({ ok: true, sessionId: 's-1' });
  expect(specs[0]!.params).toEqual({ ticket: 'ABC-1', channel: 'stable' });
  // A required argument left out, a value off the pattern, an undeclared name and a value
  // off the enum are all invalid-args, and none of them reaches the launch.
  for (const given of [{}, { ticket: 'nope' }, { ticket: 'ABC-1', extra: 'x' }, { ticket: 'ABC-1', channel: 'nightly' }]) {
    expect(await runPipeline(env, person, 'release', given)).toEqual({ ok: false, reason: 'invalid-args', message: expect.any(String) });
  }
  expect(specs).toHaveLength(1);

  // A definition whose args disagree with the file's params is broken at the door: canRun
  // answers not-found with the sentence, and a run answers invalid-args.
  agentFile(w, 'other', 'params: ticket\n', 'Work on {{ticket}}.');
  pipelineFile(w, 'mismatch', 'agent: other\nargs:\n  channel:\n    type: string\n    required: false\n');
  expect(await canRunPipeline(env, person, 'mismatch')).toEqual({ ok: false, reason: 'not-found', message: expect.stringContaining('ticket') });
  expect(await runPipeline(env, person, 'mismatch')).toEqual({ ok: false, reason: 'invalid-args', message: expect.stringContaining('ticket') });
  expect(specs).toHaveLength(1);
});

test('a full lane is cap-reached', async () => {
  const w = world();
  agentFile(w, 'job');
  pipelineFile(w, 'nightly', 'agent: job\n');
  const person: PipelineCaller = { kind: 'person', project: w.proj };
  const two = door(w, { activeCount: () => 2 });
  expect(await canRunPipeline(two.env, person, 'nightly')).toEqual({ ok: false, reason: 'cap-reached', message: expect.stringContaining('pipelines.maxConcurrent 2') });
  expect(await runPipeline(two.env, person, 'nightly')).toEqual({ ok: false, reason: 'cap-reached', message: expect.any(String) });
  const one = door(w, { activeCount: () => 1 });
  expect(await canRunPipeline(one.env, person, 'nightly')).toEqual({ ok: true });
  // The person's own ceiling moves the line.
  const three = door(w, { activeCount: () => 2, config: { ...w.config, pipelines: { maxConcurrent: 3 } } });
  expect(await canRunPipeline(three.env, person, 'nightly')).toEqual({ ok: true });
  const full = door(w, { activeCount: () => 3, config: { ...w.config, pipelines: { maxConcurrent: 3 } } });
  expect(await canRunPipeline(full.env, person, 'nightly')).toEqual({ ok: false, reason: 'cap-reached', message: expect.stringContaining('maxConcurrent 3') });
});

test("a plugin's call uses its own source and a default dedupeKey over (pipeline, args)", async () => {
  const w = world();
  const plug = plugin('tk', { pipelines: ['pipelines/release.yaml'], agents: ['agents/job.md'] }, {
    'pipelines/release.yaml': [
      'agent: tk/job',
      'allow: "*"',
      'args:',
      '  ticket:',
      '    type: string',
      '    required: true',
      '',
    ].join('\n'),
    'agents/job.md': agentDoc('params: ticket\n', 'Work on {{ticket}}.'),
  });
  const { env, specs } = door(w, { plugins: sourcesOf(plug) });
  await runPipeline(env, { kind: 'plugin', name: 'tk' }, 'tk/release', { ticket: 'A-1' });
  await runPipeline(env, { kind: 'plugin', name: 'tk' }, 'tk/release', { ticket: 'A-1' });
  await runPipeline(env, { kind: 'plugin', name: 'tk' }, 'tk/release', { ticket: 'B-2' });
  expect(specs.map((s) => s.source)).toEqual([
    { kind: 'plugin', plugin: 'tk' },
    { kind: 'plugin', plugin: 'tk' },
    { kind: 'plugin', plugin: 'tk' },
  ]);
  const expected = `plugin:tk:tk/release:${hashArgs({ ticket: 'A-1' })}`;
  expect(specs[0]!.dedupeKey).toBe(expected);
  expect(specs[1]!.dedupeKey).toBe(expected);
  expect(specs[2]!.dedupeKey).not.toBe(expected);

  // hashArgs is order-free and a 16-hex sha-256 of the sorted pairs joined by a newline.
  expect(hashArgs({ b: '2', a: '1' })).toBe(hashArgs({ a: '1', b: '2' }));
  expect(hashArgs({ b: '2', a: '1' })).toBe(createHash('sha256').update('a=1\nb=2').digest('hex').slice(0, 16));
  expect(hashArgs({ a: '1' })).toMatch(/^[0-9a-f]{16}$/);
});

test('a fresh opts.dedupeKey overrides the default', async () => {
  const w = world();
  const plug = plugin('tk', { pipelines: ['pipelines/release.yaml'], agents: ['agents/job.md'] }, {
    'pipelines/release.yaml': 'agent: tk/job\nallow: "*"\n',
    'agents/job.md': agentDoc(),
  });
  const { env, specs } = door(w, { plugins: sourcesOf(plug) });
  await runPipeline(env, { kind: 'plugin', name: 'tk' }, 'tk/release', {}, { dedupeKey: 'plugin:tk:first' });
  await runPipeline(env, { kind: 'plugin', name: 'tk' }, 'tk/release', {}, { dedupeKey: 'plugin:tk:first' });
  expect(specs.map((s) => s.dedupeKey)).toEqual(['plugin:tk:first', 'plugin:tk:first']);
  // The person's own key rides through too.
  await runPipeline(env, { kind: 'person' }, 'tk/release', {}, { dedupeKey: 'person:cli:one' });
  expect(specs[2]!.dedupeKey).toBe('person:cli:one');
});

test('facts, caughtUp and draft ride the door into the launch spec', async () => {
  const w = world();
  agentFile(w, 'job');
  pipelineFile(w, 'seeded', "agent: job\nseed: the definition's seed\n");
  pipelineFile(w, 'plain', 'agent: job\n');
  const { env, specs } = door(w);
  const person: PipelineCaller = { kind: 'person', project: w.proj };
  const facts = [{ label: 'slot', text: '9:00 wanted a run' }];
  await runPipeline(env, person, 'plain', {}, { facts, caughtUp: true, draft: "the caller's draft", dryRun: true });
  expect(specs[0]).toMatchObject({
    agentFile: 'job',
    pipeline: 'plain',
    params: {},
    facts,
    caughtUp: true,
    draft: "the caller's draft",
    dryRun: true,
  });
  // A run with no draft of its own passes the definition's seed; nothing is passed when
  // the definition has none, and the caller's draft wins over the seed.
  await runPipeline(env, person, 'seeded');
  expect(specs[1]!.draft).toBe("the definition's seed");
  expect(specs[1]!.facts).toBeUndefined();
  expect(specs[1]!.caughtUp).toBeUndefined();
  expect(specs[1]!.dryRun).toBeUndefined();
  await runPipeline(env, person, 'plain');
  expect(specs[2]!.draft).toBeUndefined();
  await runPipeline(env, person, 'seeded', {}, { draft: 'mine' });
  expect(specs[3]!.draft).toBe('mine');
  // The project is the caller's own.
  expect(specs[3]!.project).toBe(w.proj);
  await runPipeline(env, person, 'plain');
  expect(specs[4]!.project).toBe(w.proj);
  // The definition is still read through env.cwd, but the agent resolves in the caller's
  // project: with no project the project-level agent file is not found and nothing launches.
  expect(await runPipeline(env, { kind: 'person' }, 'plain')).toEqual({ ok: false, reason: 'agent-not-found', message: expect.stringContaining('@job') });
  expect(specs).toHaveLength(5);
});

test('a person runs the same args twice; a plugin does not', async () => {
  const w = world();
  const plug = plugin('tk', { pipelines: ['pipelines/release.yaml', 'pipelines/every.yaml'], agents: ['agents/job.md'] }, {
    'pipelines/release.yaml': 'agent: tk/job\nallow: "*"\n',
    'pipelines/every.yaml': 'agent: tk/job\nallow: "*"\n',
    'agents/job.md': agentDoc(),
  });
  const seen = new Set<string>();
  const { env, specs } = door(w, {
    plugins: sourcesOf(plug),
    launch: async (spec) => {
      if (seen.has(spec.dedupeKey)) return { refused: `pipelineLaunch: dedupeKey ${spec.dedupeKey} seen — a run for it already started (s-1)` };
      seen.add(spec.dedupeKey);
      return { ok: true, sessionId: `s-${specs.length}` };
    },
  });
  const first = await runPipeline(env, { kind: 'person' }, 'tk/every');
  const second = await runPipeline(env, { kind: 'person' }, 'tk/every');
  expect(first.ok).toBe(true);
  expect(second.ok).toBe(true);
  expect(specs[0]!.dedupeKey).not.toBe(specs[1]!.dedupeKey);

  // A plugin's default key is its (pipeline, args) pair: the same call twice is refused
  // as a twin, and a fresh key runs the same work again.
  const pluginCaller: PipelineCaller = { kind: 'plugin', name: 'tk' };
  expect(await runPipeline(env, pluginCaller, 'tk/release')).toEqual({ ok: true, sessionId: expect.any(String) });
  const twin = await runPipeline(env, pluginCaller, 'tk/release');
  expect(twin.ok).toBe(false);
  if (!twin.ok) {
    expect(twin.reason).toBe('invalid-args');
    expect(twin.message).toContain('dedupeKey');
  }
  expect(await runPipeline(env, pluginCaller, 'tk/release', {}, { dedupeKey: 'plugin:tk:fresh' })).toEqual({ ok: true, sessionId: expect.any(String) });
});
