// The model starts an agent file by name through its `subagent` tool: the arguments it
// gave are checked against the file's parameters and every refusal is worded for the
// model to read (never a question to the person). Also the block of the system prompt
// that lists the agents it may start. Pure but for the trust record the check reads.
import { agentKey, agentTrusted, standingNow, type AgentStanding, type Recorded } from './agent-trust.js';
import { fillPrompt, paramsText } from './agent-file.js';
import { resolveAgent, type FoundAgent, type FoundAgents } from './agent-find.js';
import { agentRef, agentToolGroups, leashOf } from './agent-start.js';
import { resolveAgentScope, scopeChainHashes, scopeChainOf, type ResolvedScope } from './scope-resolve.js';
import type { FoundScopes } from './scope-find.js';
import { parseModelRef, resolveModelRef, roleStart } from './model-roles.js';
import type { AutoMode } from './auto.js';
import type { AgentRef, TaskWrites } from './conversation-types.js';
import type { OnAsk } from './agent-rules.js';
import { uniqueLabel } from './subagent-command.js';
import { ignoredSkillsNote, preloadNames, preloadNote, type Preload, type PreloadName, type PreloadedSkill } from './agent-skills.js';

// What the host gives a `subagent` call so it can start an agent: the agent files as of
// now, the cap on their auto mode, the tool groups loaded, the labels of the live children.
export interface AgentStarter {
  found: () => FoundAgents;
  cap: () => AutoMode;
  loaded: () => ReadonlySet<string>;
  labels: () => string[];
  // The scope files as of now, for a file whose `scope:` names one. Absent: no scope is
  // found here, so a file that names one cannot start.
  scopes?: () => FoundScopes;
  // The identities (`agentKey`) of the agent files the asking conversation and every
  // conversation above it run: none of them can be started again below. Absent: none.
  running?: () => ReadonlySet<string>;
  // The agent's `skills:` and the scope's `skills-list:` resolved now (agent-skills.ts),
  // each name with the scope that named it; absent: no skill can be preloaded.
  preload?: (names: readonly PreloadName[], agentId: string) => Preload;
  // `config.ai` as it stands: where a role is resolved to a model ref. Absent: no
  // catalogue, so a role is never held here.
  ai?: () => unknown;
  // The provider the starting conversation's vocabulary is scoped to (its
  // `providerOf()`): a role resolves WITHIN it, and a child never leaves it. Absent:
  // the marked-default provider.
  provider?: () => string | undefined;
}

export const AGENT_FOLLOW_UP = 'Additional instructions from the conversation that started you:';
export const AGENTS_LISTED_MAX = 20;

export type AgentStartPlan =
  | { ok: false; message: string }
  | { ok: true; id: string; label: string; prompt: string; mode: AutoMode; agent: AgentRef; toolGroups: string[] | null; absent: string[]; skills: PreloadedSkill[]; preloadText: string; note: string; writes: TaskWrites; onAsk: OnAsk[]; model?: string; roleNote: string; scope?: ResolvedScope };

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function planAgentStart(starter: AgentStarter, call: { agent: string; args: unknown; prompt: string; model?: string }): AgentStartPlan {
  const found = starter.found();
  const hit = resolveAgent(call.agent, found);
  if (!hit.ok) return { ok: false, message: `subagent: ${hit.message}` };
  const agent = hit.agent;
  const id = agent.id;
  if (starter.running?.().has(agentKey(agent))) {
    return { ok: false, message: `subagent: you are already running @${id} (or you were started below it) — do this work yourself instead of starting it again` };
  }
  // The scope the file names, resolved as of now: the name first (a built-in, the exact
  // name, a plugin's short one), then the include chain into one flat scope. A name no
  // place offers, an ambiguous one, a file with errors and a cycle each refuse the start
  // in the model's own words, as a missing finder does — a start with no way to find
  // scopes finds none.
  let scope: ResolvedScope | undefined;
  let chain: { id: string; hash: string }[] = [];
  if (agent.scope) {
    const scopes = starter.scopes?.();
    if (!scopes) return { ok: false, message: `subagent: @${id} names scope "${agent.scope}", which is not found here` };
    const resolved = resolveAgentScope(agent.scope, scopes);
    if (!resolved.ok) return { ok: false, message: `subagent: @${id} ${resolved.message}` };
    scope = resolved.scope;
    chain = scopeChainHashes(agent.scope, scopes);
  }
  // The record covers the agent file and every scope file its chain stands on: a start
  // is trusted only while both are the ones the person started.
  if (!agentTrusted(scope ? { ...agent, scopes: chain } : agent)) return { ok: false, message: `subagent: @${id} is not trusted here — ask the person to start @${id} once` };
  // The call's role wins over the scope's and the file's. The call and the file name a
  // ROLE, resolved within the starting conversation's provider; a scope's `model:` is a
  // model ref (`parseModelRef`) — a class climbs the ladder within that provider, and a
  // `<provider>/<id>` ref resolves against the provider it names whatever the chat runs.
  // Anything unresolved is one note and the agent runs on the conversation's model.
  const ai = starter.ai?.() ?? {};
  const fromCall = call.model?.trim();
  const started = fromCall
    ? roleStart(ai, fromCall, starter.provider?.())
    : scope?.model
      ? resolveModelRef(ai, parseModelRef(scope.model), starter.provider?.())
      : agent.model
        ? roleStart(ai, agent.model, starter.provider?.())
        : {};
  if (call.args !== undefined && !isMap(call.args)) return { ok: false, message: `subagent: args must be an object of parameter values for @${id}` };
  const given = (call.args ?? {}) as Record<string, unknown>;
  const declared = agent.params.map((p) => p.name);
  const unknown = Object.keys(given).filter((k) => !declared.includes(k));
  if (unknown.length) {
    return { ok: false, message: `subagent: @${id} has no parameter ${unknown.map((k) => `«${k}»`).join(', ')}${declared.length ? ` — it takes ${paramsText(agent.params)}` : ' — it takes none'}` };
  }
  const values: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [k, v] of Object.entries(given)) values[k] = typeof v === 'string' ? v : v === null || v === undefined ? '' : JSON.stringify(v);
  const missing = agent.params.filter((p) => !p.optional && !(Object.hasOwn(values, p.name) ? values[p.name]! : '').trim()).map((p) => p.name);
  if (missing.length) return { ok: false, message: `subagent: @${id} needs ${missing.join(', ')}` };
  const extra = call.prompt.trim();
  // The file's own `skills:` first, then the scope's `skills-list:`; the scope's mode
  // decides whether either preloads, and a run that preloads neither says what it ignored.
  const names = preloadNames(agent.skills, scope ?? null);
  const wantsPreload = !scope || scope.skills === 'preload';
  const loaded: Preload = wantsPreload && names.length ? (starter.preload ? starter.preload(names, id) : { ok: false, message: `@${id} names skills, which cannot be loaded here` }) : { ok: true, skills: [], text: '' };
  if (!loaded.ok) return { ok: false, message: `subagent: ${loaded.message}` };
  const filled = fillPrompt(agent, values);
  // The prompt is the task the child reads as its first message; the preloaded skill bodies
  // ride the child's system prompt (`skillsNowOf`, after the skills index), so the prompt
  // stays the same whatever the files say and `head` and `prompt` are one text.
  const prompt = extra ? `${filled}\n\n${AGENT_FOLLOW_UP}\n${extra}` : filled;
  // A scope's tool names replace the file's groups (#185): the plan carries the scope
  // and names no group — the groups belong to a file with no `scope:`.
  const groups = scope ? { groups: null, absent: [] as string[] } : agentToolGroups(agent, starter.loaded());
  return {
    ok: true,
    id,
    label: uniqueLabel(id, starter.labels()),
    prompt,
    mode: leashOf(agent.auto, scope?.auto ?? null, starter.cap()),
    // What a run of the agent may change: the scope's `writes` when it states one (the
    // last scope in its chain wins), else the file's own, the worker default where both
    // are omitted.
    writes: scope?.writes ?? agent.writes ?? 'ask',
    agent: agentRef(agent, id),
    onAsk: agent.onAsk,
    toolGroups: groups.groups,
    absent: groups.absent,
    skills: loaded.skills,
    preloadText: loaded.text,
    note: [preloadNote(id, loaded.skills), ignoredSkillsNote(id, wantsPreload, names, scope)].filter(Boolean).join('\n'),
    ...(started.model ? { model: started.model } : {}),
    roleNote: started.note ?? '',
    ...(scope ? { scope } : {}),
  };
}

// Where an agent file stands against the person's record, the scope files its `scope:`
// resolves through counted in: the record covers the chain as well as the file, so a
// standing read from the file alone would call every scoped agent changed.
export function standingOf(standing: (a: Recorded) => AgentStanding, found: Pick<FoundScopes, 'scopes' | 'failed'> | undefined): (a: FoundAgent) => AgentStanding {
  return (a) => standing({ ...a, scopes: scopeChainOf(a, found) });
}

export const AGENT_DESCRIPTION_MAX = 200;

// One line, at most 200 characters, an ellipsis where it was cut.
export const clip = (text: string): string => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > AGENT_DESCRIPTION_MAX ? `${one.slice(0, AGENT_DESCRIPTION_MAX - 1).trimEnd()}…` : one;
};

const lineOf = (a: FoundAgent): string => {
  const params = a.params.length ? ` (${paramsText(a.params)})` : '';
  return `@${a.id} — ${clip(a.description)}${params}`;
};

// The system prompt's list of the agents the model may start: the recorded ones only, minus
// the ones its own chain runs (`running`, agent identities), at most twenty. Under it one
// line names, with no description, the agents found that are not recorded (never started by
// the person, or changed since), at most twenty too, and says to ask the person to start
// one once. '' when there is nothing to say.
export function agentsBlock(found: Pick<FoundAgents, 'agents'>, standing: (a: FoundAgent) => AgentStanding = standingNow(), running: ReadonlySet<string> = new Set()): string {
  const here = found.agents.filter((a) => !running.has(agentKey(a)));
  const lines = here.filter((a) => standing(a) === 'recorded').slice(0, AGENTS_LISTED_MAX).map(lineOf);
  const held = here.filter((a) => standing(a) !== 'recorded').slice(0, AGENTS_LISTED_MAX).map((a) => `@${a.id} (${standing(a) === 'changed' ? 'changed since recorded' : 'unrecorded'})`);
  const out: string[] = [];
  if (lines.length) out.push(['Agents you can start by name with the subagent tool (agent, args):', ...lines].join('\n'));
  if (held.length) out.push(`Agents found that you cannot start yet: ${held.join(', ')}. If you need one, ask the person to start it once with /subagent @name.`);
  return out.join('\n');
}
