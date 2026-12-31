// What a conversation's model may load: the skills and agents its own prompt build would
// list — the very finders (`conversation-turn.ts`, at the conversation's shell root) and
// nothing else, so a client's menus promise exactly that conversation's world. Each row
// carries its standing against the person's trust record, read at the moment of the ask:
// the daemon answers its `loadedList` verb from here.
import type { Conversation } from './conversation.js';
import { agentStarterOf, skillsFinderOf } from './conversation-turn.js';
import { standingOf } from './agent-model.js';
import { skillChanged, skillTrusted, standingNow, type AgentStanding } from './agent-trust.js';
import type { FoundAgent, FoundAgents } from './agent-find.js';
import type { DiskFoundSkill, FoundSkill, FoundSkills } from './skill-find.js';

// One row of the answer: a found skill or agent, and where it stands — `recorded` (a
// plugin's always), `changed` (a record under another content), `unrecorded` (never
// started by the person).
export type LoadedSkill = FoundSkill & { standing: AgentStanding };
// A row that stands on a directory: the flows that read a skill's directory again take
// this, never a served row — a served skill has no directory here.
export type DiskLoadedSkill = DiskFoundSkill & { standing: AgentStanding };
export type LoadedAgent = FoundAgent & { standing: AgentStanding };
export type LoadedSkills = Omit<FoundSkills, 'skills' | 'shadowed'> & { skills: LoadedSkill[]; shadowed: LoadedSkill[] };
export type LoadedAgents = Omit<FoundAgents, 'agents' | 'shadowed'> & { agents: LoadedAgent[]; shadowed: LoadedAgent[] };
export type LoadedList = { skills: LoadedSkills; agents: LoadedAgents };
// What a `loadedList` ask answered: the list, or the refusal in the verb's own words.
export type LoadedOutcome = { ok: true; list: LoadedList } | { ok: 'refused'; error: string };

// The skills and agents this conversation may load now. Every field but the rows'
// standing passes through untouched: the answer is the finders' own reading, one run per
// ask.
export function loadedListOf(c: Conversation): LoadedList {
  const skill = (s: FoundSkill): LoadedSkill => ({ ...s, standing: skillTrusted(s) ? 'recorded' : skillChanged(s) ? 'changed' : 'unrecorded' });
  const starter = agentStarterOf(c);
  // An agent's standing covers the scope files its `scope:` resolves through, as its record does.
  const standing = standingOf(standingNow(), starter.scopes?.());
  const found = skillsFinderOf(c)();
  const files = starter.found();
  return {
    skills: { ...found, skills: found.skills.map(skill), shadowed: found.shadowed.map(skill) },
    agents: {
      ...files,
      agents: files.agents.map((a) => ({ ...a, standing: standing(a) })),
      shadowed: files.shadowed.map((a) => ({ ...a, standing: standing(a) })),
    },
  };
}
