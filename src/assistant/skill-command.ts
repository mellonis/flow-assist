// `/skill`: what the person's line means, how the skills read as a listing, and what the
// person is asked before a project skill is loaded or trusted. Pure text in, text out; the
// chat resolves, asks, records and sends.
import type { FoundSkill, FoundSkills } from './skill-find.js';
import type { Skill, SkillSource } from './skill-file.js';
import { formatBytes } from './session-picker.js';

export type SkillLine =
  | { kind: 'list' }
  | { kind: 'trust'; name: string }
  | { kind: 'load'; name: string; text: string }
  | { kind: 'error'; text: string };

// The rest of the line after `/skill` as the person typed it: the first word is a skill's
// name (`<plugin>/<name>` for a plugin's), what follows it is the text that goes with the
// body, its spacing and line breaks kept. `trust` as the first word is the command that
// records a skill without loading it (a skill of that name is loaded another way: by its
// plugin's prefix).
export function parseSkillLine(raw: string): SkillLine {
  const rest = raw.trim();
  if (!rest) return { kind: 'list' };
  const trust = /^trust(?:\s+([\s\S]*))?$/.exec(rest);
  if (trust) {
    const name = (trust[1] ?? '').trim();
    if (!name || /\s/.test(name)) return { kind: 'error', text: '/skill trust takes one skill name — /skill lists them' };
    return { kind: 'trust', name };
  }
  const at = rest.search(/\s/);
  return at < 0 ? { kind: 'load', name: rest, text: '' } : { kind: 'load', name: rest.slice(0, at), text: rest.slice(at).trim() };
}

// What the body is sent with when the person gives no text.
export const SKILL_DEFAULT_TEXT = 'apply this skill';

// ── the words the `/skill` flow says ─────────────────────────────────────────
// One home for every note and refusal of the flow — the chat's
// (`src/plugins/assistant.ts`'s `case 'skill'`) and the daemon's
// (`src/server/local.ts`) — so no sentence is ever forked into a second copy.

// The flow is refused while a y/n or a question waits for the person.
export const skillOpenQuestion = 'answer the open question first';
// … and while an answer is coming.
export const skillBusy = '/skill: an answer is coming — try again when it ends';
// The send did not take: the person's line is given back to them.
export const skillSendFailed = '/skill: the send did not take — an answer is coming, or the connection went away';
// The person said no at the y/n (`trust` — one recorded, not sent).
export const skillNotTrustedNote = (id: string, trust: boolean): string =>
  `skill «${id}» was not ${trust ? 'trusted' : 'loaded'}: its content is not trusted.`;
// The directory's bytes moved while the y/n stood: nothing was recorded and nothing was
// sent, and the person runs the command again.
export const skillMovedNote = (id: string, trust: boolean): string =>
  `skill «${id}» changed while you were asked — nothing was recorded; run /skill ${trust ? 'trust ' : ''}${id} again.`;
// A plugin's skill needs no record of its own.
export const skillPluginTrustNote = (id: string): string =>
  `skill «${id}» follows its plugin's trust — nothing to record.`;
// The record stands: the model may load this content.
export const skillTrustedNote = (id: string, files: number): string =>
  `skill «${id}» is trusted: the model may load this content (${files} file${files === 1 ? '' : 's'}).`;

// The screen's and the journal's form of the person's line: what they typed, with the
// default text left out (it is the host's, not theirs).
export const skillTyped = (id: string, text: string): string => (text ? `/skill ${id} ${text}` : `/skill ${id}`);

export type SkillState = 'trusted' | 'changed' | 'new' | 'plugin';

const sourceText = (s: Pick<Skill, 'source'> & { plugin?: string | null }): string =>
  s.source.kind === 'plugin' ? `plugin ${s.plugin ?? s.source.plugin ?? ''}`.trim()
  : s.source.kind === 'mcp' ? `MCP server ${s.source.server}`
  : s.source.kind;

// What a message's and the journal's `source` says of a skill: its kind, or `mcp:<server>`
// for a skill a plugin serves.
export const skillSourceWire = (s: SkillSource): string => (s.kind === 'mcp' ? `mcp:${s.server}` : s.kind);

const STATE_TEXT: Record<SkillState, string> = {
  trusted: 'trusted',
  changed: 'changed since you loaded it — /skill <name> asks again',
  new: 'not loaded yet — /skill <name> or /skill trust <name>',
  plugin: 'trusted with its plugin',
};

// Your own skill is recorded again without a question, so its changed text says that.
const PERSON_CHANGED = 'changed since you loaded it — /skill <name> records it again';

// The skills found, as a note. A note is drawn as markdown, where single line breaks join,
// so each skill and each error is a list item: the skill with its description, where it
// comes from, whether the model may load it, and the header keys that are read and
// ignored; a person's skill hidden by the project's marked; every file with errors as
// `path:line: message`. With `shell.roots` unset it says the project's skills are not read.
export function skillListing(found: FoundSkills, stateOf: (s: FoundSkill) => SkillState): string {
  const item = (s: FoundSkill, extra = ''): string => {
    const notes = s.notes.length ? ` · ignored: ${s.notes.join(', ')}` : '';
    return `- /skill ${s.id} — ${s.description.replace(/\s+/g, ' ').trim()} · ${sourceText(s)} · ${s.shadowed ? 'not offered' : (s.source.kind === 'person' && stateOf(s) === 'changed' ? PERSON_CHANGED : STATE_TEXT[stateOf(s)]).replaceAll('<name>', s.id)}${notes}${extra}`;
  };
  const blocks: string[] = [];
  const skills = [...found.skills.map((s) => item(s)), ...found.shadowed.map((s) => item(s, ' (shadowed by the project\'s skill of this name)'))];
  blocks.push(skills.length ? skills.join('\n') : 'no skills found');
  if (found.errors.length) blocks.push(found.errors.map((e) => `- ${e.path}:${e.line}: ${e.message}`).join('\n'));
  if (!found.projectRead) blocks.push('the project\'s skills are not read — shell.roots is not set');
  return blocks.join('\n\n');
}

// What the person is asked before a project skill, or a served one, is loaded (`trust`
// false) or recorded without loading (`trust` true). A disk skill: where it is, how many
// files and how much. A served one: its MCP server, its URI and its file count — the
// plugin holds the bytes, so there is no size here.
export type SkillForAsk =
  | { source?: SkillSource; description: string; path: string; files: number; bytes: number }
  | { source: { kind: 'mcp'; server: string }; description: string; path: string; files: number };

export function skillTrustRequest(skill: SkillForAsk, id: string, changed: boolean, trust: boolean): { title: string; line: string; hint: string } {
  const verb = trust ? 'trust it' : 'load it';
  const hint = trust ? 'y lets the model load this content · n records nothing · Esc keeps the line' : 'y sends it and lets the model load this content · n sends nothing · Esc keeps the line';
  const files = `${skill.files} file${skill.files === 1 ? '' : 's'}`;
  if (!('bytes' in skill)) {
    const server = skill.source.server;
    return {
      title: changed
        ? `⚠ the skill «${id}» changed since you loaded it (MCP server ${server}) — ${verb}? (y/n)`
        : `⚠ the skill «${id}» comes from the MCP server ${server} — ${verb}? (y/n)`,
      line: [`${id} — ${skill.description}`, `source: MCP server ${server}`, `path: ${skill.path}`, files].join('\n'),
      hint,
    };
  }
  return {
    title: `⚠ ${changed ? `skill «${id}» changed since you last loaded it` : `skill «${id}» is a project skill you have not loaded`} — ${verb}? (y/n)`,
    line: [
      `${id} — ${skill.description}`,
      'source: project',
      `path: ${skill.path}`,
      `${files}, ${formatBytes(skill.bytes)}`,
    ].join('\n'),
    hint,
  };
}
