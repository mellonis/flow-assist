// The skills an agent file names in its `skills:` key and a scope names in its
// `skills-list:` key, resolved when the run starts: the same rule as the model's own `skill`
// tool (a project or person skill must be recorded at its current content, a plugin's
// follows the plugin), each body read fresh and framed. A skill that is missing, broken or
// not trusted fails the start and says which, naming the scope when a scope named it. A
// skill a plugin serves over MCP is refused here: it is loaded on demand, never preloaded. One
// skill is framed once however many names reach it — the file's names first, then the
// scope's. The text goes after the agent's prompt, in the order the names are met.
import { skillTrusted } from './agent-trust.js';
import { loadSkillFresh } from './skill-file.js';
import { isServedSkill, resolveSkill, type DiskFoundSkill, type FoundSkills } from './skill-find.js';
import { frameSkill } from './skill-model.js';
import type { ResolvedScope } from './scope-resolve.js';

// One skill to preload: the name as written, and the scope that named it when a scope did.
// No `scope`: the agent file named it.
export interface PreloadName { name: string; scope?: string }

// One preloaded skill as the child and the journal record it. `scope` is the scope that
// named it; absent for a skill the agent file named (or that the file named first).
export interface PreloadedSkill { id: string; source: string; path: string; hash: string; scope?: string }
export type Preload = { ok: true; skills: PreloadedSkill[]; text: string } | { ok: false; message: string };

// The framed text of all the skills together is at most this many characters.
export const PRELOAD_MAX_CHARS = 64 * 1024;

// The names a run preloads: the agent file's first, with no origin, then the scope's under
// the scope's name. No dedupe here — two names can be one skill, which `preloadSkills`
// settles by the resolved id.
export function preloadNames(file: readonly string[], scope: Pick<ResolvedScope, 'name' | 'preload'> | null): PreloadName[] {
  const names: PreloadName[] = file.map((name) => ({ name }));
  if (!scope) return names;
  const scopeName = scope.name;
  for (const name of scope.preload) names.push({ name, scope: scopeName });
  return names;
}

// A plain string is a name with no origin, so a caller that names no scope keeps working.
const nameOf = (n: string | PreloadName): PreloadName => (typeof n === 'string' ? { name: n } : n);

export function preloadSkills(names: readonly (string | PreloadName)[], agentId: string, finder: () => FoundSkills): Preload {
  if (!names.length) return { ok: true, skills: [], text: '' };
  let found: FoundSkills;
  try { found = finder(); } catch { return { ok: false, message: `@${agentId} names skills, and the skills cannot be read now` }; }
  const skills: PreloadedSkill[] = [];
  const framed: string[] = [];
  let total = 0;
  for (const { name, scope } of names.map(nameOf)) {
    // Where the skill came from, after the name, in every message about it.
    const origin = scope ? ` (scope ${scope})` : '';
    const hit = resolveSkill(name, found);
    if (!hit.ok) return { ok: false, message: `@${agentId} names the skill «${name}»${origin}: ${hit.message}` };
    const listed = hit.skill;
    // A skill a plugin serves is loaded on demand, reading through the plugin's own hand:
    // it is never preloaded, and its body is not asked for here at all.
    if (isServedSkill(listed)) return { ok: false, message: `@${agentId} names the skill «${listed.id}»${origin}: a skill served over MCP is loaded on demand, not preloaded` };
    // A skill another name already framed is that one skill: the first name keeps it.
    if (skills.some((s) => s.id === listed.id)) continue;
    const fresh = loadSkillFresh(listed.dir, listed.source, listed.name);
    // Unreadable now and not recorded answer in the same words, and never echo the files.
    const refusal = `@${agentId}: the skill «${listed.id}»${origin} is not trusted (new or changed) — ask the person to run /skill ${listed.id} once`;
    if (!fresh.ok) return { ok: false, message: refusal };
    const skill: DiskFoundSkill = { ...listed, ...fresh.skill, source: listed.source };
    if (!skillTrusted(skill)) return { ok: false, message: refusal };
    const frame = frameSkill(skill, skill.body);
    total += frame.length + 2;
    if (total > PRELOAD_MAX_CHARS) return { ok: false, message: `@${agentId}: the skill «${skill.id}»${origin} takes the preload past ${PRELOAD_MAX_CHARS / 1024} KiB — name fewer or smaller skills` };
    skills.push({ id: skill.id, source: skill.source.kind, path: skill.path, hash: skill.hash, ...(scope ? { scope } : {}) });
    framed.push(frame);
  }
  return { ok: true, skills, text: framed.join('\n\n') };
}

// The prompt with the skills' text after it.
export const withPreload = (prompt: string, text: string): string => (text ? `${prompt}\n\n${text}` : prompt);

// The line a start gives when skills were named and the scope's mode preloads none: the
// scope's own list speaks when it named skills, a file's `skills:` alone in the second
// wording. '' when the run preloads them or nothing was named.
export function ignoredSkillsNote(
  agentId: string,
  wantsPreload: boolean,
  names: readonly PreloadName[],
  scope: Pick<ResolvedScope, 'preload' | 'skills'> | null | undefined,
): string {
  if (wantsPreload || !names.length || !scope) return '';
  return scope.preload.length
    ? `@${agentId}: the scope's skills list was ignored — the scope's mode is ${scope.skills}`
    : `@${agentId}: skills ignored — the scope's mode is ${scope.skills}`;
}

// What a start says of them: each skill by its id, and by the scope that named it.
export const preloadNote = (agentId: string, skills: readonly PreloadedSkill[]): string =>
  skills.length ? `@${agentId}: skills preloaded — ${skills.map((s) => (s.scope ? `${s.id} (scope ${s.scope})` : s.id)).join(', ')}` : '';
