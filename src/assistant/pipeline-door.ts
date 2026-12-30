// The one door every pipeline caller goes through — the person, a plugin, a schedule entry
// and an event binding alike. `canRunPipeline` answers whether a pipeline may run for a
// caller now; `runPipeline` asks the same, binds the caller's arguments to the
// definition's `args`, derives the dedupe key and hands the launch seam one spec.
//
// The definition is read through `findPipelines` with `env.cwd`, the agent and its scope
// chain through `findAgents` and `findScopes` with the project the run starts in (the
// caller's own, `caller.project ?? null`), and the trust record through `agentTrusted` —
// the same reads a launch makes — and nothing else here touches the disk.
import { createHash, randomUUID } from 'node:crypto';
import { findAgents, resolveAgent, type FoundAgent, type PluginAgentSource } from './agent-find.js';
import { agentTrusted } from './agent-trust.js';
import { findScopes } from './scope-find.js';
import { scopeChainOf } from './scope-resolve.js';
import { argsMatchParams, bindArgs, checkArgSpecs } from './pipeline-args.js';
import { findPipelines, type PipelineDef } from './pipeline-defs.js';
import { pipelineBounds } from './pipeline-runs.js';
import type {
  CanRun,
  PipelineFact,
  PipelineLaunchOutcome,
  PipelineLaunchSpec,
  PipelineRunResult,
  PipelineSource,
} from '../server/protocol.js';

// Who asks the door to run a pipeline. The caller is also the run's source (`sourceOf`),
// and `project` is the project the run starts in — absent, the run has no project.
export type PipelineCaller =
  | { kind: 'person'; project?: string }
  | { kind: 'plugin'; name: string; project?: string }
  | { kind: 'schedule'; id: string; project?: string }
  | { kind: 'event'; plugin: string; rule: string; project?: string };

// The run's source as the launch spec carries it: an event binding's rule is the source's
// `key`.
export function sourceOf(caller: PipelineCaller): PipelineSource {
  switch (caller.kind) {
    case 'person': return { kind: 'person' };
    case 'plugin': return { kind: 'plugin', plugin: caller.name };
    case 'schedule': return { kind: 'schedule', id: caller.id };
    case 'event': return { kind: 'event', plugin: caller.plugin, key: caller.rule };
  }
}

// The seam the door runs over: the settings and project the definitions and agents are
// read from, the launch itself, the lane's occupancy and the person's trust record.
export interface PipelineDoorEnv {
  config: Record<string, unknown>;
  // The project the definitions are read for; null or absent — the person's and the
  // plugins' definitions only. Passed straight to `findPipelines`; the agent and its scope
  // chain resolve in the caller's project instead.
  cwd?: string | null;
  // Where the person's pipeline definitions live; absent — the host state's `pipelines`.
  personDir?: string;
  plugins?: PluginAgentSource[];
  launch: (spec: PipelineLaunchSpec) => Promise<PipelineLaunchOutcome>;
  activeCount: () => number;
  // The observe seam for the trust record: the door calls it with the agent instance the
  // launch used when the person's own start succeeds. The host records the file as
  // accepted (`recordAgentStart`, with the scope chain the file resolves through), so a
  // schedule, an event or a plugin may start it.
  recordTrust: (agent: FoundAgent) => void;
}

export interface PipelineRunOpts {
  dryRun?: boolean;
  dedupeKey?: string;
  facts?: PipelineFact[];
  caughtUp?: boolean;
  draft?: string;
}

// A stable short hash of the arguments a run is given: the first 16 hex characters of
// sha-256 over the sorted `k=v` pairs joined by a newline.
export function hashArgs(values: Record<string, string>): string {
  const pairs = Object.keys(values).sort().map((k) => `${k}=${values[k]}`).join('\n');
  return createHash('sha256').update(pairs).digest('hex').slice(0, 16);
}

type Refusal = Extract<CanRun, { ok: false }>;
// The internal hit can carry a run-only reason: an args/params disagreement is `not-found`
// to `canRun` (its reason set has none) and `invalid-args` to a run.
type DoorHit = { ok: true; def: PipelineDef; agent: FoundAgent } | (Refusal & { runReason?: 'invalid-args' });

// The pipeline's name as the person's `pipelines.disabled` list holds it.
function disabledNames(config: Record<string, unknown>): readonly string[] {
  const raw = (config as { pipelines?: { disabled?: unknown } }).pipelines?.disabled;
  return Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string') : [];
}

// The door's checks, in order: the definition, `allow`, both disable levers for every
// caller but the person, the agent file and its trust, the agreement between `args` and
// the file's `params`, and the lane. A disabled pipeline answers `disabled` to the
// automatic doors — a plugin, a schedule entry, an event binding — while the person runs
// it explicitly.
function inspect(env: PipelineDoorEnv, caller: PipelineCaller, name: string): DoorHit {
  const config = env.config as Parameters<typeof findAgents>[0]['config'];
  const project = caller.project ?? null;
  const plugins = env.plugins ?? [];
  const found = findPipelines({
    config: env.config,
    cwd: env.cwd ?? null,
    plugins,
    ...(env.personDir !== undefined ? { personDir: env.personDir } : {}),
  });
  const entry = found.pipelines.find((p) => p.name === name);
  if (!entry) return { ok: false, reason: 'not-found', message: `no pipeline named «${name}»` };
  // A broken definition that names no agent is the agent missing; any other broken
  // document is a pipeline too broken to run, with its own reason.
  if (entry.broken !== undefined) {
    return entry.agent === undefined
      ? { ok: false, reason: 'agent-not-found', message: entry.broken }
      : { ok: false, reason: 'not-found', message: entry.broken };
  }
  const def = entry.def;
  if (!def) return { ok: false, reason: 'not-found', message: `the pipeline «${name}» has no definition` };

  // Only a plugin is gated by `allow`: a person, a schedule entry and an event binding are
  // the person's own files.
  if (caller.kind === 'plugin' && def.allow !== '*' && !def.allow.includes(caller.name)) {
    const allows = def.allow.length ? `allow names ${def.allow.join(', ')}` : 'allow names no plugin';
    return { ok: false, reason: 'not-allowed', message: `the plugin «${caller.name}» may not run the pipeline «${name}» — ${allows}` };
  }
  if (caller.kind !== 'person') {
    if (disabledNames(env.config).includes(name)) {
      return { ok: false, reason: 'disabled', message: `the pipeline «${name}» is disabled by pipelines.disabled` };
    }
    if (def.disabled) return { ok: false, reason: 'disabled', message: `the pipeline «${name}» is disabled in its definition` };
  }

  const hit = resolveAgent(def.agent, findAgents({ config, cwd: project, plugins }));
  if (!hit.ok) return { ok: false, reason: 'agent-not-found', message: hit.message };
  const agent = hit.agent;
  // A definition whose `args` disagree with the agent file's `params` is unusable: `canRun`
  // answers not-found with the sentence saying why, and a run answers invalid-args.
  const fault = checkArgSpecs(def.args) ?? argsMatchParams(def.args, agent.params);
  if (fault !== null) return { ok: false, reason: 'not-found', message: fault, runReason: 'invalid-args' };

  // The person's own start is the trust act: a person is not gated here, and the launch
  // records the trust. A schedule, an event and a plugin may start only a file the trust
  // record accepts; a plugin's own agent is trusted as it is found.
  if (caller.kind !== 'person') {
    const chain = agent.scope ? scopeChainOf(agent, findScopes({ config, cwd: project, plugins })) : [];
    if (!agentTrusted({ ...agent, scopes: chain })) {
      return {
        ok: false,
        reason: 'agent-not-found',
        message: `the agent file @${agent.id} is not trusted — only the person's own start records trust, so a schedule, an event or a plugin may start only a file agents.accepted.json accepts`,
      };
    }
  }

  const max = pipelineBounds(env.config).maxConcurrent;
  const active = env.activeCount();
  if (active >= max) {
    return { ok: false, reason: 'cap-reached', message: `the pipeline lane is full — ${active} of ${max} runs work now (pipelines.maxConcurrent ${max})` };
  }
  return { ok: true, def, agent };
}

// Whether the pipeline `name` may run for this caller now. A disabled pipeline answers
// `disabled` to the automatic doors; the person may still run it explicitly.
export async function canRunPipeline(env: PipelineDoorEnv, caller: PipelineCaller, name: string): Promise<CanRun> {
  const hit = inspect(env, caller, name);
  if (hit.ok) return { ok: true };
  return { ok: false, reason: hit.reason, message: hit.message };
}

// The key a caller that named none gets: a plugin's and an event's and a schedule's are
// over the pipeline and its bound arguments, so the same work once; a person's is fresh
// per call, since the person may run the same arguments twice. The schedule and event
// fallbacks are a door-local default, not the real slot or captures keys: a schedule
// passes its `schedule:<id>@<instant>` and an event its
// `event:<plugin>:<rule>:<pipeline>:<capturesHash>` through `opts.dedupeKey`.
function defaultKey(caller: PipelineCaller, name: string, values: Record<string, string>): string {
  const hash = hashArgs(values);
  switch (caller.kind) {
    case 'person': return `person:${name}:${randomUUID()}`;
    case 'plugin': return `plugin:${caller.name}:${name}:${hash}`;
    case 'schedule': return `schedule:${caller.id}:${name}:${hash}`;
    case 'event': return `event:${caller.plugin}:${caller.rule}:${name}:${hash}`;
  }
}

// The door's reason for a launch's refusal: the lane full and the agent file absent name
// themselves in the launch's words; any other refusal is read as arguments the launch did
// not take.
function refusalReason(refused: string): Extract<PipelineRunResult, { ok: false }>['reason'] {
  if (/concurrency full/i.test(refused)) return 'cap-reached';
  if (/unknown agent file|untrusted agent file/i.test(refused)) return 'agent-not-found';
  return 'invalid-args';
}

// Run the pipeline `name` for this caller. A run that starts under `{ kind: 'person' }`
// records the agent file as trusted; a refused launch records nothing.
export async function runPipeline(
  env: PipelineDoorEnv,
  caller: PipelineCaller,
  name: string,
  args: Record<string, unknown> = {},
  opts: PipelineRunOpts = {},
): Promise<PipelineRunResult> {
  const hit = inspect(env, caller, name);
  if (!hit.ok) return { ok: false, reason: hit.runReason ?? hit.reason, message: hit.message };
  const bound = bindArgs(hit.def.args, args);
  if (!bound.ok) return { ok: false, reason: 'invalid-args', message: bound.message };
  const values = bound.values;
  const dedupeKey = opts.dedupeKey ?? defaultKey(caller, name, values);
  // A run with no draft of its own passes the definition's seed.
  const draft = opts.draft ?? hit.def.seed;
  const spec: PipelineLaunchSpec = {
    agentFile: hit.agent.id,
    ...(caller.project !== undefined ? { project: caller.project } : {}),
    dedupeKey,
    source: sourceOf(caller),
    pipeline: name,
    params: values,
    ...(opts.dryRun ? { dryRun: true } : {}),
    ...(opts.facts ? { facts: opts.facts } : {}),
    ...(opts.caughtUp ? { caughtUp: true } : {}),
    ...(draft !== undefined ? { draft } : {}),
  };
  const outcome = await env.launch(spec);
  if ('refused' in outcome) return { ok: false, reason: refusalReason(outcome.refused), message: outcome.refused };
  if (caller.kind === 'person' && hit.agent.source.kind !== 'plugin') env.recordTrust(hit.agent);
  return { ok: true, sessionId: outcome.sessionId };
}
