// Scope resolution: an include chain flattened into one ResolvedScope (issue #185). A scope
// is composition, not a prompt: `include` names other scopes, walked depth-first in the
// order they are written, the including file itself last. The chain merges field by field:
//
// - `tools` and `drop` are sets: the union of every scope in the chain plus the file's own,
//   then the `exclude` of every scope in that chain removes from the union — a tool a
//   parent brought in and one the file itself lists alike. `exclude` is gathered over the
//   whole chain and applied once at the end, so the order of `include` says nothing about
//   it. An `exclude` item is a tool name or a prompt part; an item that is both (`memory`)
//   leaves both sets.
// - `skills-list` is a set too: the union of every scope's names, includes first and the
//   file last, a name both a parent and the file give once.
// - `skills`, `model`, `auto` and `writes` are last-wins: the last scope in the chain that
//   states one, the file itself last.
// - `global` and `bare` are built-ins, not files: `global` allows every tool, has
//   `skills: preload` and drops nothing; `bare` allows no tool, has `skills: none` and
//   drops every part. A scope whose `include` is absent or empty is `bare` plus its own
//   keys: each field no scope in the chain states takes bare's value.
//
// A cycle in `include` answers a readable error naming the chain it walked and the file
// the cycle was found at — never a hang; a name no place offers answers
// `scope "x" is not found`. Scope names resolve across the whole FoundScopes: one
// namespace, project > person > plugin, and a shadowed scope is never resolved by its
// plain name.
//
// `tools` encodes the tool set of the run: tool names as the model sees them (bare, or
// `plugin:name`), `*` for every tool (what `global` allows), and `!<name>` for a tool
// removed from that every-tool set by the chain's `exclude`. A list without `*` is exactly
// its names — plus the skill tool when the chain names skills (`finalize`); an empty list
// allows no tool.
//
// `preload` is the skill names the chain's `skills-list:` states, unioned. `skills` is the
// mode the run reads them under: a `skills:` stated anywhere in the chain wins; with none
// stated, a chain that names skills is `preload` and one that names none is `bare`'s
// `none`. The names stay on `preload` under every mode — the mode decides whether a caller
// preloads them or only notes that they were named and not preloaded.
import type { AgentAuto } from './agent-file.js';
import type { TaskWrites } from './conversation-types.js';
import { DROP_PARTS, type DropPart, type Scope, type SkillsMode } from './scope-file.js';
import { resolveScopeName, type FoundScopes } from './scope-find.js';
import { SKILL_TOOL } from './skill-file.js';

// The marker in `ResolvedScope.tools` standing for every tool.
export const ALL_TOOLS = '*';

export interface ResolvedScope {
  name: string;
  tools: string[];
  skills: SkillsMode;
  preload: string[];
  drop: DropPart[];
  model?: string;
  auto: AgentAuto | null;
  writes: TaskWrites | null;
}

// The two built-ins, for tests and for a caller that compares a resolution to one of them.
export const GLOBAL_SCOPE: ResolvedScope = {
  name: 'global',
  tools: [ALL_TOOLS],
  skills: 'preload',
  preload: [],
  drop: [],
  auto: null,
  writes: null,
};
export const BARE_SCOPE: ResolvedScope = {
  name: 'bare',
  tools: [],
  skills: 'none',
  preload: [],
  drop: [...DROP_PARTS],
  auto: null,
  writes: null,
};

export type ScopeResolution = { ok: true; scope: ResolvedScope } | { ok: false; message: string };

// What the chain holds so far. `null` marks a field no scope in the chain has stated, so a
// nested scope that states nothing never overrides an earlier one with a default.
interface State {
  all: boolean; // a scope in the chain allows every tool
  names: string[]; // tool names allowed, in the order they were met
  not: string[]; // tool names removed from the every-tool set
  excludes: string[]; // every `exclude` in the chain, applied once after the union
  drop: DropPart[] | null;
  skills: SkillsMode | null;
  preload: string[]; // the chain's `skills-list:` names, in the order they were met
  model?: string;
  auto: AgentAuto | null;
  writes: TaskWrites | null;
}

const emptyState = (): State => ({ all: false, names: [], not: [], excludes: [], drop: null, skills: null, preload: [], auto: null, writes: null });

const add = <T>(list: T[], item: T): void => { if (!list.includes(item)) list.push(item); };
const remove = <T>(list: T[], item: T): void => { const i = list.indexOf(item); if (i >= 0) list.splice(i, 1); };

// Merge a resolved state into the one being built.
function absorb(into: State, from: State): void {
  if (from.all) into.all = true;
  for (const n of from.names) add(into.names, n);
  for (const n of from.not) add(into.not, n);
  for (const e of from.excludes) add(into.excludes, e);
  if (from.drop !== null) {
    if (into.drop === null) into.drop = [];
    for (const p of from.drop) add(into.drop, p);
  }
  for (const n of from.preload) add(into.preload, n);
  if (from.skills !== null) into.skills = from.skills;
  if (from.model !== undefined) into.model = from.model;
  if (from.auto !== null) into.auto = from.auto;
  if (from.writes !== null) into.writes = from.writes;
}

// One scope's own stated fields, with no inherited default.
function ownState(s: Scope): State {
  const st = emptyState();
  if (s.tools !== null) for (const t of s.tools) add(st.names, t);
  if (s.drop !== null) st.drop = s.drop === 'all' ? [...DROP_PARTS] : [...s.drop];
  st.skills = s.skills;
  for (const n of s.preload) add(st.preload, n);
  if (s.model !== undefined) st.model = s.model;
  st.auto = s.auto;
  st.writes = s.writes;
  return st;
}

// A built-in as a state: `global` and `bare` both state their drop and skills.
function builtinState(name: 'global' | 'bare'): State {
  const st = emptyState();
  if (name === 'global') {
    st.all = true;
    st.skills = GLOBAL_SCOPE.skills;
    st.drop = [];
  } else {
    st.skills = BARE_SCOPE.skills;
    st.drop = [...DROP_PARTS];
  }
  return st;
}

// `exclude` removes from the resolved union: from the tools (a name, or from the every-tool
// set) and from the drop parts when the item is one. It runs once, over the whole chain's
// gathered `exclude`, so the order of `include` never decides what survives. A drop set no
// scope in the chain stated is the bare one — every part — before the removal.
function applyExclude(st: State): void {
  for (const item of st.excludes) {
    remove(st.names, item);
    remove(st.not, item);
    if (st.all) add(st.not, item);
    if ((DROP_PARTS as readonly string[]).includes(item)) {
      if (st.drop === null) st.drop = [...DROP_PARTS];
      remove(st.drop, item as DropPart);
    }
  }
}

// The file a scope id stands for, for an error that names it.
function scopePath(id: string, found: FoundScopes): string | null {
  const s = found.scopes.find((x) => x.id === id);
  return s && s.path ? s.path : null;
}

// Resolve one scope and its includes into the accumulated state. `seen` is the chain being
// walked above this scope.
function walk(id: string, found: FoundScopes, seen: readonly string[]): { ok: true; state: State } | { ok: false; message: string } {
  const at = seen.indexOf(id);
  if (at >= 0) {
    const chain = [...seen.slice(at), id].join(' → ');
    const file = scopePath(seen[seen.length - 1]!, found);
    return { ok: false, message: `include cycle: ${chain}${file ? ` — at ${file}` : ''}` };
  }
  if (id === 'global' || id === 'bare') return { ok: true, state: builtinState(id) };
  const named = resolveScopeName(id, found);
  if (!named.ok) {
    return { ok: false, message: named.reason === 'unknown' ? `scope "${id}" is not found` : named.message };
  }
  const scope = named.scope;
  if (scope.source.kind === 'builtin') return { ok: true, state: builtinState(scope.name as 'global' | 'bare') };

  const st = emptyState();
  for (const inc of scope.include) {
    const child = walk(inc, found, [...seen, id]);
    if (!child.ok) return child;
    absorb(st, child.state);
  }
  absorb(st, ownState(scope));
  for (const item of scope.exclude) add(st.excludes, item);
  return { ok: true, state: st };
}

// The state as a ResolvedScope: a field no scope in the chain states takes bare's value.
// A chain that names skills — a `skills-list:` name, or a `preload` / `listed` mode — carries
// the skill tool beside the tools it lists: a scope that named a skill it may not load would
// be a scope with a hole in it. An `exclude:` of the tool still takes it away.
function finalize(name: string, st: State): ResolvedScope {
  applyExclude(st);
  const skills = st.skills ?? (st.preload.length ? 'preload' : BARE_SCOPE.skills);
  const namesSkills = skills === 'preload' || skills === 'listed';
  const tools: string[] = [];
  if (st.all) {
    tools.push(ALL_TOOLS);
    for (const n of st.not) if (!st.names.includes(n)) tools.push(`!${n}`);
  } else {
    for (const n of st.names) add(tools, n);
    if (namesSkills && !st.excludes.includes(SKILL_TOOL)) add(tools, SKILL_TOOL);
  }
  return {
    name,
    tools,
    skills,
    preload: [...st.preload],
    drop: st.drop ?? [...DROP_PARTS],
    ...(st.model !== undefined ? { model: st.model } : {}),
    auto: st.auto,
    writes: st.writes,
  };
}

// The concrete allow-list a scope's encoded `tools` stands for, against the
// model-facing names the registry holds now: `*` is every name minus the `!name`
// removals; a list without `*` is its plain names. A name the registry does not know
// stays in the list harmlessly.
export function allowToolsOf(tools: readonly string[], allNames: readonly string[]): string[] {
  if (!tools.includes(ALL_TOOLS)) return tools.filter((t) => !t.startsWith('!'));
  const removed = new Set(tools.filter((t) => t.startsWith('!')).map((t) => t.slice(1)));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of allNames) {
    if (removed.has(n) || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  for (const t of tools) {
    if (t === ALL_TOOLS || t.startsWith('!') || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

// Resolve the scope `id` — a name, `<plugin>/<name>`, or a built-in — with its include
// chain. `opts.seen` is the chain a caller is already walking (a cycle check).
export function resolveScope(id: string, found: FoundScopes, opts: { seen?: readonly string[] } = {}): ScopeResolution {
  const name = id.trim();
  const r = walk(name, found, opts.seen ?? []);
  if (!r.ok) return r;
  return { ok: true, scope: finalize(name, r.state) };
}

// The scope an agent file's `scope:` names, resolved as of now: the name first (a built-in,
// the exact name, a plugin's short one), then the include chain into one flat scope. The
// message is the clause after the `@id` a caller names the start with — a missing finder,
// an unknown or ambiguous name, a broken file and a cycle each answer their own words.
export function resolveAgentScope(raw: string, found: FoundScopes | undefined): { ok: true; scope: ResolvedScope } | { ok: false; message: string } {
  if (!found) return { ok: false, message: `names scope "${raw}", which is not found here` };
  const named = resolveScopeName(raw, found);
  if (!named.ok) {
    return { ok: false, message: named.reason === 'unknown'
      ? `names scope "${raw}", which is not found here`
      : `names scope "${raw}": ${named.message}` };
  }
  const resolved = resolveScope(named.scope.id, found);
  if (!resolved.ok) return { ok: false, message: `names scope "${raw}": ${resolved.message}` };
  return { ok: true, scope: resolved.scope };
}

// The chain an agent file's `scope:` resolves through now: the hashes its trust record
// covers beside the agent file's own. [] when the file names no scope or no scopes were
// found.
export function scopeChainOf(agent: { scope?: string }, found: Pick<FoundScopes, 'scopes' | 'failed'> | undefined): { id: string; hash: string }[] {
  return agent.scope && found ? scopeChainHashes(agent.scope, found) : [];
}

// The scope files the scope `id` resolves through, itself first, then its includes in
// order: each found scope's id and the sha-256 of its bytes — what the trust record covers
// beside the agent file's own hash (#185). A built-in, the `global`/`bare` markers a
// chain names and a plugin's scope stand on no record (a plugin's scope follows the
// plugin's trust, like its agent file) and are skipped; so is a name no place offers and a
// scope the chain already holds (a cycle terminates here). [] when the id names no file at
// all.
export function scopeChainHashes(id: string, found: Pick<FoundScopes, 'scopes' | 'failed'>): { id: string; hash: string }[] {
  const out: { id: string; hash: string }[] = [];
  const seen = new Set<string>();
  const walkChain = (raw: string): void => {
    const name = raw.trim();
    if (name === 'global' || name === 'bare') return;
    const named = resolveScopeName(name, found);
    if (!named.ok) return;
    const scope = named.scope;
    if (scope.source.kind === 'builtin' || scope.source.kind === 'plugin' || !scope.hash || seen.has(scope.id)) return;
    seen.add(scope.id);
    out.push({ id: scope.id, hash: scope.hash });
    for (const inc of scope.include) walkChain(inc);
  };
  walkChain(id);
  return out;
}
