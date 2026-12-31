// A plugin asks the host for a pipeline run. The daemon's plugin surface carries the
// launch (`host.services.pipelines.launch`) over the same seam the person and a schedule
// use, with the source the plugin's own event: a plugin never speaks as the person, and a
// plugin's launch may only use an agent file the person's record already trusts. Beside
// it is the named-pipeline door (`host.services.pipelines.run` and `.canRun`): a plugin
// runs a pipeline by name as its own caller, so the definition's `allow` list decides and
// a refusal answers the door's reason and words. A host without the capability (an older
// one, or the client half of a two-half plugin) has no member at all, so a plugin checks
// for it instead of assuming it.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { closeRigs, conversationRig } from './helpers/conversation.ts';
import { ScriptedModel } from './helpers/scripted.ts';
import { createBrain, type Brain } from '../assistant/brain.ts';
import { findAgents, resolveAgent } from '../assistant/agent-find.ts';
import { recordAgentStart } from '../assistant/agent-trust.ts';
import { readDedupe, readRuns } from '../assistant/runs-ledger.ts';
import { buildSecretSet, setActiveSecrets } from '../assistant/secrets.ts';
import { hostStateDir } from '../config/load.ts';
import { makeFactory, type Plugin } from '../loader/plugin.ts';
import { brainPluginApi, pipelineLaunchSpec, pipelineTriggerSpec, setupBrainPlugins } from '../server/brain-plugins.ts';
import { canRunPipeline, runPipeline, type PipelineCaller } from '../assistant/pipeline-door.ts';
import { LocalBrainClient } from '../server/local.ts';
import type { PipelineLaunchOutcome } from '../server/protocol.ts';
import type { PipelinesService, PluginPipelineSpec, PluginTriggerSpec } from '../runtime/services.ts';

const brains: Brain[] = [];
// The agent files a test writes live under the process's host state: the NEXT test in
// this process lists them, so each is removed when its test ends.
const agentFiles: string[] = [];
const pipelineFiles: string[] = [];
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
  for (const file of agentFiles.splice(0)) fs.rmSync(file, { force: true });
  for (const file of pipelineFiles.splice(0)) fs.rmSync(file, { force: true });
});

// A person's agent file under the host's own state directory (a temp directory of this
// test process), as the launch is given it by name.
function agentFile(name: string, body = 'Tidy the workspace and report what changed.'): string {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n---\n${body}\n`);
  agentFiles.push(file);
  return file;
}

// The person started the file once, for these bytes: the record a schedule or an event
// (or a plugin) may launch under. A plugin's own launch never writes this.
function trust(rig: ReturnType<typeof conversationRig>, name: string): void {
  const found = findAgents({ config: rig.config as never, cwd: rig.root, plugins: [] });
  const hit = resolveAgent(name, found);
  if (!hit.ok) throw new Error(hit.message);
  if (!recordAgentStart(hit.agent)) throw new Error(`could not record trust for @${name}`);
}

// A brain on the rig's host, the door the plugin's launch rides, and the daemon's own
// plugin setup over that door.
function brainOn(model: ScriptedModel) {
  const rig = conversationRig(model);
  const brain = createBrain({
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    notify: () => {},
    sessionsDir: () => rig.sessionsDir,
    canAsk: true,
    exitHook: false,
  });
  brains.push(brain);
  const client = new LocalBrainClient(brain);
  return { rig, brain, client };
}

// The stub plugin the loader would make: its `setup` sees the plugin surface exactly as a
// brain half does.
function watcher(capture: (pipelines: PipelinesService | undefined) => void, name = 'watcher'): Plugin {
  return makeFactory({})(name, {
    name,
    setup: (api: any) => capture(api.host.services.pipelines as PipelinesService | undefined),
  });
}

// A person's pipeline definition under the host's own state directory: the definition the
// plugin door reads by name, with the `allow` list that gates a plugin.
function pipeline(name: string, agent: string, allow: string[] | '*' = []): string {
  const dir = path.join(hostStateDir(), 'pipelines');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.yaml`);
  const allowYaml = allow === '*' ? 'allow: "*"' : allow.length ? `allow:\n${allow.map((p) => `  - ${p}`).join('\n')}` : '';
  fs.writeFileSync(file, [`description: ${name} pipeline`, `agent: ${agent}`, allowYaml].filter(Boolean).join('\n') + '\n');
  pipelineFiles.push(file);
  return file;
}

const spec = (agent: string, project: string, dedupeKey: string, key = 'release-2.1.0'): PluginPipelineSpec => ({
  agentFile: agent,
  project,
  dedupeKey,
  key,
});

test('a plugin launches a run through the host\'s seam and hears its refusal by name', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'updated the library' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFile('plugin-launch');
  trust(rig, 'plugin-launch');

  let pipelines: PipelinesService | undefined;
  setupBrainPlugins({
    config: rig.config,
    services: rig.services as unknown as Record<string, unknown>,
    plugins: [watcher((p) => { pipelines = p; })],
    launchPipeline: (s) => client.pipelineLaunch(s),
  });
  const launch: ((s: PluginPipelineSpec) => Promise<PipelineLaunchOutcome>) | undefined = pipelines?.launch;
  if (!launch) throw new Error('the plugin surface has no pipelines capability');

  const out = await launch(spec('plugin-launch', rig.root, 'plugin-launch-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => readRuns('event:watcher:release-2.1.0').some((r) => r.dedupeKey === 'plugin-launch-1'));

  // The run's source is the plugin's own event, never the person's: its ledger lane and
  // its first message both say so.
  const row = readRuns('event:watcher:release-2.1.0').find((r) => r.dedupeKey === 'plugin-launch-1')!;
  expect(row).toMatchObject({ sourceKey: 'event:watcher:release-2.1.0', verdict: 'outcome', outcomeStatus: 'done' });
  const first = String(model.requests[0]!.messages.find((m) => m.role === 'user')?.content ?? '');
  expect(first).toContain('an event from watcher (release-2.1.0)');
  expect(first).not.toContain('the person —');

  // A second launch of the same work is refused in the seam's own words, naming the key.
  const twice = await launch(spec('plugin-launch', rig.root, 'plugin-launch-1'));
  if (!('refused' in twice)) throw new Error('a second launch of one key was taken');
  expect(twice.refused).toContain('dedupeKey');
  expect(twice.refused).toContain('plugin-launch-1');
  expect(twice.refused).toContain('seen');
  expect(readRuns('event:watcher:release-2.1.0').filter((r) => r.dedupeKey === 'plugin-launch-1')).toHaveLength(1);
});

test('a plugin may not launch an untrusted agent file', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, client } = brainOn(model);
  agentFile('plugin-untrusted');

  let pipelines: PipelinesService | undefined;
  setupBrainPlugins({
    config: rig.config,
    services: rig.services as unknown as Record<string, unknown>,
    plugins: [watcher((p) => { pipelines = p; })],
    launchPipeline: (s) => client.pipelineLaunch(s),
  });
  const launch = pipelines?.launch;
  if (!launch) throw new Error('the plugin surface has no pipelines capability');

  // The plugin is not the person: the file was never started, so its launch records no
  // trust and the seam refuses by name — the record, not a person's voice, is the gate.
  const out = await launch(spec('plugin-untrusted', rig.root, 'plugin-untrusted-1'));
  if (!('refused' in out)) throw new Error('a plugin launched an untrusted agent file');
  expect(out.refused).toContain('untrusted agent file');
  expect(out.refused).toContain('agents.accepted.json');
  expect(out.refused).toContain('only the person');
  // A refusal claimed nothing: no dedupe key, no agent record, no turn.
  expect(readDedupe().some((r) => r.dedupeKey === 'plugin-untrusted-1')).toBe(false);
  expect(model.requests).toHaveLength(0);
  const recorded = fs.existsSync(path.join(hostStateDir(), 'agents.accepted.json'))
    ? fs.readFileSync(path.join(hostStateDir(), 'agents.accepted.json'), 'utf8')
    : '';
  expect(recorded).not.toContain('plugin-untrusted');

  // A file the person started once and that changed since is untrusted again: the record
  // is by content hash, not by name.
  trust(rig, 'plugin-untrusted');
  fs.appendFileSync(agentFile('plugin-untrusted'), '\nOne more instruction.\n');
  const changed = await launch(spec('plugin-untrusted', rig.root, 'plugin-untrusted-2'));
  if (!('refused' in changed)) throw new Error('a plugin launched a changed agent file');
  expect(changed.refused).toContain('untrusted agent file');
  expect(changed.refused).toContain('agents.accepted.json');
  expect(readDedupe().some((r) => r.dedupeKey === 'plugin-untrusted-2')).toBe(false);
  expect(model.requests).toHaveLength(0);
});

test('a refusal the capability answers is redacted at the door', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'once' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFile('plugin-redact');
  trust(rig, 'plugin-redact');

  const secret = 'sk-plugin-redact-value-123456';
  setActiveSecrets(buildSecretSet(rig.config, { ...process.env, PLUGIN_TEST_TOKEN: secret }));
  try {
    let pipelines: PipelinesService | undefined;
    setupBrainPlugins({
      config: rig.config,
      services: rig.services as unknown as Record<string, unknown>,
      plugins: [watcher((p) => { pipelines = p; })],
      launchPipeline: (s) => client.pipelineLaunch(s),
    });
    const launch = pipelines?.launch;
    if (!launch) throw new Error('the plugin surface has no pipelines capability');
    const key = `plugin-redact-${secret}`;
    const first = await launch(spec('plugin-redact', rig.root, key));
    if ('refused' in first) throw new Error(first.refused);

    // The refusal repeats the caller's own key: the capability answers it with the secret
    // taken out, as every line leaving the daemon is.
    const twice = await launch(spec('plugin-redact', rig.root, key));
    if (!('refused' in twice)) throw new Error('a second launch of one key was taken');
    expect(twice.refused).not.toContain(secret);
    expect(twice.refused).toContain('‹secret PLUGIN_TEST_TOKEN›');
  } finally {
    setActiveSecrets(null);
  }
});

test('a launch after the brain began closing is refused by name and claims nothing', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, brain, client } = brainOn(model);
  agentFile('plugin-late');
  trust(rig, 'plugin-late');

  let pipelines: PipelinesService | undefined;
  setupBrainPlugins({
    config: rig.config,
    services: rig.services as unknown as Record<string, unknown>,
    plugins: [watcher((p) => { pipelines = p; })],
    launchPipeline: (s) => client.pipelineLaunch(s),
  });
  if (!pipelines?.launch) throw new Error('the plugin surface has no pipelines capability');

  // The one ordered shutdown has begun: the plugin's async code may still fire inside the
  // settle window, and nothing new is let into the brain.
  brain.closeAll('exit');
  const out = await pipelines.launch(spec('plugin-late', rig.root, 'plugin-late-1'));
  if (!('refused' in out)) throw new Error('a launch after the close was taken');
  expect(out.refused).toContain('the daemon is stopping');
  // A refusal claims nothing: no dedupe key, no ledger row, no turn.
  expect(readDedupe().some((r) => r.dedupeKey === 'plugin-late-1')).toBe(false);
  expect(readRuns('event:watcher:release-2.1.0').filter((r) => r.dedupeKey === 'plugin-late-1')).toHaveLength(0);
  expect(model.requests).toHaveLength(0);
});

test('a plugin\'s trigger walks into its running chain', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ hold: true }, { tool: 'datetime', args: {} }],
    [{ text: 'The trigger was read.' }],
  );
  const { rig, client } = brainOn(model);
  agentFile('plugin-trigger');
  trust(rig, 'plugin-trigger');

  let pipelines: PipelinesService | undefined;
  setupBrainPlugins({
    config: rig.config,
    services: rig.services as unknown as Record<string, unknown>,
    plugins: [watcher((p) => { pipelines = p; })],
    launchPipeline: (s) => client.pipelineLaunch(s),
    triggerPipeline: (s) => client.pipelineTrigger(s),
  });
  if (!pipelines?.launch || !pipelines.trigger) throw new Error('the plugin surface has no trigger capability');
  const trigger: (s: PluginTriggerSpec) => Promise<unknown> = pipelines.trigger;

  const launched = await pipelines.launch(spec('plugin-trigger', rig.root, 'plugin-trigger-1'));
  if ('refused' in launched) throw new Error(launched.refused);
  await rig.until(() => model.held);

  // The plugin re-observes the event it launched: the trigger lands in that run's chain,
  // not as a second launch and not as a refusal of a seen key.
  const delivered = await trigger({
    key: 'release-2.1.0',
    dedupeKey: 'plugin-trigger-1',
    facts: [{ label: 'release', text: '2.1.1 changed the feed' }],
  }) as { ok: true; deliveredTo: 'run' | 'queued'; deferrals: number } | { refused: string };
  if ('refused' in delivered) throw new Error(delivered.refused);
  expect(delivered.deliveredTo).toBe('run');

  model.release();
  // The next request of the SAME run carries the trigger, framed as data with its facts.
  await rig.until(() => model.requests.some((r) => JSON.stringify(r).includes('2.1.1 changed the feed')));
  const request = JSON.stringify(model.requests.at(-1));
  expect(request).toContain('needed again — the trigger');
  expect(request).toContain('the feed');
  // One claim, one run: the trigger started nothing.
  expect(readDedupe().filter((r) => r.dedupeKey === 'plugin-trigger-1')).toHaveLength(1);
  await rig.until(() => readRuns('event:watcher:release-2.1.0').some((r) => r.dedupeKey === 'plugin-trigger-1'));
});

test('a plugin\'s trigger with no live run refuses by name and redacts the key', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, client } = brainOn(model);

  const secret = 'sk-plugin-trigger-value-123456';
  setActiveSecrets(buildSecretSet(rig.config, { ...process.env, PLUGIN_TRIGGER_TOKEN: secret }));
  try {
    let pipelines: PipelinesService | undefined;
    setupBrainPlugins({
      config: rig.config,
      services: rig.services as unknown as Record<string, unknown>,
      plugins: [watcher((p) => { pipelines = p; })],
      launchPipeline: (s) => client.pipelineLaunch(s),
      triggerPipeline: (s) => client.pipelineTrigger(s),
    });
    if (!pipelines?.trigger) throw new Error('the plugin surface has no trigger capability');

    // A trigger never starts a run: the launcher is the only starter, in the seam's words.
    const out = await pipelines.trigger({ key: 'release-2.1.0', dedupeKey: `plugin-trigger-${secret}` });
    if (!('refused' in out)) throw new Error('a trigger with no live run started one');
    expect(out.refused).toContain('no live run');
    expect(out.refused).toContain('the launcher is the only starter');
    expect(out.refused).not.toContain(secret);
    expect(out.refused).toContain('‹secret PLUGIN_TRIGGER_TOKEN›');
    expect(readDedupe().some((r) => r.dedupeKey.includes(secret))).toBe(false);
    expect(readRuns('event:watcher:release-2.1.0').some((r) => r.dedupeKey.includes(secret))).toBe(false);
    expect(model.requests).toHaveLength(0);
  } finally {
    setActiveSecrets(null);
  }
});

test('the trigger door redacts a seam refusal the seam left raw', async () => {
  const secret = 'sk-trigger-door-value-123456';
  setActiveSecrets(buildSecretSet({}, { ...process.env, DOOR_TRIGGER_TOKEN: secret }));
  try {
    let pipelines: PipelinesService | undefined;
    setupBrainPlugins({
      config: {},
      services: {},
      plugins: [watcher((p) => { pipelines = p; })],
      // The seam hands the door its words raw: only the door's own pass takes the value out.
      triggerPipeline: async () => ({ refused: `pipelineTrigger: no live run for ${secret} — the launcher is the only starter` }),
    });
    if (!pipelines?.trigger) throw new Error('the plugin surface has no trigger capability');
    const out = await pipelines.trigger({ key: 'release-2.1.0', dedupeKey: 'door' });
    if (!('refused' in out)) throw new Error('the door took a refusal as a delivery');
    expect(out.refused).not.toContain(secret);
    expect(out.refused).toContain('‹secret DOOR_TRIGGER_TOKEN›');
  } finally {
    setActiveSecrets(null);
  }
});

test('a brain plugin sees run and canRun and they reach the door', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'ran from a plugin door' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFile('plugin-door-agent');
  trust(rig, 'plugin-door-agent');
  pipeline('plugin-door', 'plugin-door-agent', ['watcher']);

  let pipelines: PipelinesService | undefined;
  setupBrainPlugins({
    config: rig.config,
    services: rig.services as unknown as Record<string, unknown>,
    plugins: [watcher((p) => { pipelines = p; })],
    runPipeline: (plugin, name, args, opts) => {
      const caller: PipelineCaller = { kind: 'plugin', name: plugin, ...(opts?.project !== undefined ? { project: opts.project } : {}) };
      return runPipeline(client.pipelineDoor(opts?.project), caller, name, args, opts);
    },
    canRunPipeline: (plugin, name, project) => {
      const caller: PipelineCaller = { kind: 'plugin', name: plugin, ...(project !== undefined ? { project } : {}) };
      return canRunPipeline(client.pipelineDoor(project), caller, name);
    },
  });
  if (!pipelines?.run || !pipelines.canRun) throw new Error('the plugin surface has no pipeline door');

  // The door answers before a run: the definition and its trusted agent are there, and
  // the plugin is named in `allow`.
  expect(await pipelines.canRun('plugin-door', { project: rig.root })).toEqual({ ok: true });

  // `run` reaches the door with the plugin as its caller: the run's lane is the plugin's
  // own, the pipeline's name rides the spec, and both options arrive (the rehearsal and
  // the key this occurrence is claimed under).
  const out = await pipelines.run('plugin-door', {}, { project: rig.root, dryRun: true, dedupeKey: 'plugin-door-1' });
  if (!out.ok) throw new Error(out.message);
  expect(out.sessionId).toBeTruthy();
  await rig.until(() => readRuns('plugin:watcher').some((r) => r.dedupeKey === 'plugin-door-1'));
  const row = readRuns('plugin:watcher').find((r) => r.dedupeKey === 'plugin-door-1')!;
  expect(row).toMatchObject({ sourceKey: 'plugin:watcher', pipeline: 'plugin-door', dryRun: true, verdict: 'outcome', outcomeStatus: 'done' });
});

test('a host without the door leaves the members absent, not throwing', () => {
  const plugin = makeFactory({})('watcher', { name: 'watcher' });
  // An older host passes neither input: the capability carries neither member, and a
  // plugin's presence check finds nothing rather than a call that throws.
  const oldHost = brainPluginApi(plugin, { config: {}, services: {}, plugins: [plugin] });
  const oldServices = oldHost.host.services as unknown as { pipelines?: PipelinesService };
  expect(oldServices.pipelines).toBeUndefined();
  expect(oldServices.pipelines?.run).toBeUndefined();
  expect(oldServices.pipelines?.canRun).toBeUndefined();

  // A host with the launch and trigger seams but no door carries only those two.
  const partial = brainPluginApi(plugin, {
    config: {},
    services: {},
    plugins: [plugin],
    launchPipeline: async () => ({ ok: true, sessionId: 's1' }),
    triggerPipeline: async () => ({ ok: true, deliveredTo: 'run', deferrals: 0 }),
  });
  const partialPipelines = (partial.host.services as unknown as { pipelines?: PipelinesService }).pipelines!;
  expect(typeof partialPipelines.launch).toBe('function');
  expect(typeof partialPipelines.trigger).toBe('function');
  expect(partialPipelines.run).toBeUndefined();
  expect(partialPipelines.canRun).toBeUndefined();

  // Each member is attached only when its own seam is passed.
  const runOnly = brainPluginApi(plugin, {
    config: {},
    services: {},
    plugins: [plugin],
    runPipeline: async () => ({ ok: true, sessionId: 's2' }),
  });
  const runPipelines = (runOnly.host.services as unknown as { pipelines?: PipelinesService }).pipelines!;
  expect(typeof runPipelines.run).toBe('function');
  expect(runPipelines.canRun).toBeUndefined();
});

test('a plugin not in allow is told not-allowed, in the seam\'s own words', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'never runs' }]);
  const { rig, client } = brainOn(model);
  agentFile('plugin-allow-agent');
  trust(rig, 'plugin-allow-agent');
  pipeline('plugin-allow', 'plugin-allow-agent', ['allowed-one']);

  let pipelines: PipelinesService | undefined;
  setupBrainPlugins({
    config: rig.config,
    services: rig.services as unknown as Record<string, unknown>,
    plugins: [watcher((p) => { pipelines = p; })],
    runPipeline: (plugin, name, args, opts) => {
      const caller: PipelineCaller = { kind: 'plugin', name: plugin, ...(opts?.project !== undefined ? { project: opts.project } : {}) };
      return runPipeline(client.pipelineDoor(opts?.project), caller, name, args, opts);
    },
    canRunPipeline: (plugin, name, project) => {
      const caller: PipelineCaller = { kind: 'plugin', name: plugin, ...(project !== undefined ? { project } : {}) };
      return canRunPipeline(client.pipelineDoor(project), caller, name);
    },
  });
  if (!pipelines?.run || !pipelines.canRun) throw new Error('the plugin surface has no pipeline door');

  const own = 'the plugin «watcher» may not run the pipeline «plugin-allow» — allow names allowed-one';
  expect(await pipelines.canRun('plugin-allow')).toEqual({ ok: false, reason: 'not-allowed', message: own });
  expect(await pipelines.run('plugin-allow', {})).toEqual({ ok: false, reason: 'not-allowed', message: own });
  // A refusal claims nothing and starts no turn.
  expect(model.requests).toHaveLength(0);
  expect(readRuns('plugin:watcher').some((r) => r.pipeline === 'plugin-allow')).toBe(false);
  expect(readDedupe().some((r) => r.pipeline === 'plugin-allow')).toBe(false);
});

test('the capability is absent-checked, not assumed', () => {
  // The source is the plugin's own event whatever a spec carries: a plugin cannot speak
  // as the person through either capability's shape.
  const forced = pipelineLaunchSpec('watcher', { ...spec('x', '/p', 'k'), source: { kind: 'person' } } as never);
  expect(forced.source).toEqual({ kind: 'event', plugin: 'watcher', key: 'release-2.1.0' });
  const forcedTrigger = pipelineTriggerSpec('watcher', { key: 'release-2.1.0', dedupeKey: 'k', source: { kind: 'person' } } as never);
  expect(forcedTrigger).toEqual({ dedupeKey: 'k', source: { kind: 'event', plugin: 'watcher', key: 'release-2.1.0' } });

  // The parameters a plugin fills cross the bridge as they were written: the daemon's seam
  // reads a field it recognizes, and a dropped one leaves `{{ticket}}` unfilled in the run.
  const withParams = pipelineLaunchSpec('watcher', { ...spec('x', '/p', 'k'), params: { ticket: 'ABC-2' } } as never);
  expect(withParams.params).toEqual({ ticket: 'ABC-2' });

  const seen: string[] = [];
  const probe = (label: string) => watcher((pipelines) => {
    // The check a plugin writes: each member is either there or it is not, and an older
    // host (or the client half) must not be assumed to have it.
    seen.push([
      label,
      pipelines && typeof pipelines.launch === 'function' ? 'launch' : 'no-launch',
      pipelines && typeof pipelines.trigger === 'function' ? 'trigger' : 'no-trigger',
    ].join(':'));
  });

  setupBrainPlugins({ config: {}, services: {}, plugins: [probe('old-host')] });
  expect(seen).toEqual(['old-host:no-launch:no-trigger']);

  setupBrainPlugins({
    config: {},
    services: {},
    plugins: [probe('launch-only')],
    launchPipeline: async () => ({ ok: true, sessionId: 's1' }),
  });
  expect(seen).toEqual(['old-host:no-launch:no-trigger', 'launch-only:launch:no-trigger']);

  setupBrainPlugins({
    config: {},
    services: {},
    plugins: [probe('this-host')],
    launchPipeline: async () => ({ ok: true, sessionId: 's1' }),
    triggerPipeline: async () => ({ ok: true, deliveredTo: 'run', deferrals: 0 }),
  });
  expect(seen).toEqual(['old-host:no-launch:no-trigger', 'launch-only:launch:no-trigger', 'this-host:launch:trigger']);
});
