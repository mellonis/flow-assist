// Which agent files the person has started. A project's agent file is somebody else's
// instructions and the model can write files, so the host keeps, in its own state
// (`agents.accepted.json`, 0600), the content hash of each project or person file as the
// person last started it: the key is the source and the file's real path, the value the
// hash of its bytes (`Agent.hash`). A file with no record, or with another hash, is new or
// changed. A plugin's file follows the plugin (it is found only while the plugin is
// installed, trusted and enabled), so it has no record.
//
// Only the person's start writes a record: a host process started from a command the
// model runs (`FLOW_ASSIST_MODEL_SHELL=1`, src/config/load.ts) writes none. Like the other
// records this stops the accident, not intent: a command that rewrites the record forges
// it. A record that cannot be read trusts nothing; the next write keeps it beside the
// new one.
import fs from 'node:fs';
import path from 'node:path';
import { hostStateDir, inModelShell } from '../config/load.js';
import { paramsText, type Agent } from './agent-file.js';
import type { AutoMode } from './auto.js';

export const agentTrustPath = (): string => path.join(hostStateDir(), 'agents.accepted.json');

// `<source>:<real path>` -> the accepted hash.
type AgentRecord = { files: Record<string, string> };
type Recorded = Pick<Agent, 'path' | 'source' | 'hash'>;

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const realOr = (p: string): string => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
// The identity of an agent file: its source and real path, whatever it is called.
export const agentKey = (a: { path: string; source: { kind: string } }): string => `${a.source.kind}:${realOr(a.path)}`;

function readRecord(): { unreadable: boolean; rec: AgentRecord } {
  let raw: string;
  try { raw = fs.readFileSync(agentTrustPath(), 'utf8'); } catch (e) {
    return { unreadable: (e as NodeJS.ErrnoException).code !== 'ENOENT', rec: { files: {} } };
  }
  try {
    const v = JSON.parse(raw) as unknown;
    if (!isMap(v) || !isMap(v.files) || Object.values(v.files).some((h) => typeof h !== 'string')) return { unreadable: true, rec: { files: {} } };
    return { unreadable: false, rec: { files: v.files as Record<string, string> } };
  } catch { return { unreadable: true, rec: { files: {} } }; }
}

// Whether the model may start this agent: a plugin's always (the plugin's trust decided
// it was found), a project's or a person's only when its current hash is recorded.
export function agentTrusted(agent: Recorded): boolean {
  if (agent.source.kind === 'plugin') return true;
  const { unreadable, rec } = readRecord();
  return !unreadable && rec.files[agentKey(agent)] === agent.hash;
}

// The same check as `agentTrusted` against one read of the record, for a caller that
// asks about many agents at once.
export function trustedNow(): (agent: Recorded) => boolean {
  const { unreadable, rec } = readRecord();
  return (agent) => agent.source.kind === 'plugin' || (!unreadable && rec.files[agentKey(agent)] === agent.hash);
}

// Where a file stands against the record: started by the person with this content
// (`recorded`, a plugin's always), never started (`unrecorded`), or started with other
// content (`changed`). One read of the record for a caller that asks about many agents.
export type AgentStanding = 'recorded' | 'unrecorded' | 'changed';
export function standingNow(): (agent: Recorded) => AgentStanding {
  const { unreadable, rec } = readRecord();
  return (agent) => {
    if (agent.source.kind === 'plugin') return 'recorded';
    const was = unreadable ? undefined : rec.files[agentKey(agent)];
    return was === agent.hash ? 'recorded' : was === undefined ? 'unrecorded' : 'changed';
  };
}

// A record exists for the file under another hash.
export function agentChanged(agent: Recorded): boolean {
  if (agent.source.kind === 'plugin') return false;
  const { unreadable, rec } = readRecord();
  const was = rec.files[agentKey(agent)];
  return !unreadable && was !== undefined && was !== agent.hash;
}

// One record line written: read, set, write tmp + rename. False when nothing was written:
// a process the model's command started, a failed write.
function writeRecord(key: string, hash: string): boolean {
  if (inModelShell()) return false;
  const { unreadable, rec } = readRecord();
  rec.files[key] = hash;
  const file = agentTrustPath();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (unreadable) {
      try { fs.renameSync(file, `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`); } catch { /* gone meanwhile */ }
    }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

// The person started this agent file with this content. False when nothing was written:
// a plugin's file (no record), a process the model's command started, a failed write.
// The record and the started bytes are one read pair: what is written is the hash of the
// content the start ran (`Agent.hash` of the object the start carried), never a fresh
// read's — the file may have moved since, and its new bytes stand unrecorded.
export function recordAgentStart(agent: Recorded): boolean {
  if (agent.source.kind === 'plugin') return false;
  return writeRecord(agentKey(agent), agent.hash);
}

// The agent kind's moved-content refusal — the twin of `skillMovedNote`
// (`src/assistant/skill-command.ts:51`) in its own kind's spelling (`@<id>`, never a
// skill's): the bytes the record would cover moved away from the ones the person was
// asked about (or the start ran), so nothing was recorded and nothing started, and
// running the command again is the way back.
export const agentMovedNote = (id: string): string =>
  `@${id} changed while you were asked — nothing was recorded and nothing started; run /subagent @${id} again.`;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

// What the person is asked before the first start of a project agent file: the file, what
// it will be allowed (its tool groups, its auto mode after the cap, the writes its file
// states) and what it takes.
export function agentTrustRequest(agent: Pick<Agent, 'description' | 'path' | 'tools' | 'params' | 'body' | 'model' | 'writes'> & { skills?: readonly string[] }, id: string, mode: AutoMode, changed: boolean): { title: string; line: string; hint: string } {
  const writes = agent.writes ?? 'ask';
  const writesGloss = writes === 'allow'
    ? 'its writes run without asking — the auto mode with shell.autoRun answers each — and each is said in the log'
    : writes === 'deny'
      ? 'read-only: no write tools are offered, and a write behind another name is declined'
      : 'each write and command waits for your y/n';
  return {
    title: `⚠ ${changed ? `@${id} changed since you last started it` : `@${id} is a project file you have not started`} — start it? (y/n)`,
    line: [
      `@${id} — ${agent.description}`,
      `file: ${agent.path}`,
      `tool groups: ${agent.tools ? ['core', ...agent.tools.filter((g) => g !== 'core')].join(', ') : 'every group'}`,
      `auto mode: ${mode}`,
      `writes: ${writes}${agent.writes ? '' : ' (the key is omitted)'} (${writesGloss})`,
      ...(agent.model ? [`model: ${agent.model} (a role your config marks on a model)`] : []),
      ...(agent.skills?.length ? [`skills: ${agent.skills.join(', ')} (loaded into its first message)`] : []),
      `parameters: ${agent.params.length ? paramsText(agent.params) : 'none'}`,
      `prompt: ${plural(agent.body.split('\n').length, 'line')}, ${plural(agent.body.length, 'character')}`,
    ].join('\n'),
    hint: 'y starts it and remembers this content · n starts nothing',
  };
}

// A skill's record is kept in the same file under `skill:<real path of its directory>`, the
// value the hash of the whole directory (`Skill.hash`). A plugin's skill follows the
// plugin, so it has no record. Recording is the person's act: `recordSkillLoad`.
type RecordedSkill = { dir: string; source: { kind: string }; hash: string };
export const skillKeyOf = (s: Pick<RecordedSkill, 'dir'>): string => `skill:${realOr(s.dir)}`;

export function skillTrusted(skill: RecordedSkill): boolean {
  return trustedSkillsNow()(skill);
}

// One read of the record for a caller that asks about many skills at once.
export function trustedSkillsNow(): (skill: RecordedSkill) => boolean {
  const { unreadable, rec } = readRecord();
  return (skill) => skill.source.kind === 'plugin' || (!unreadable && rec.files[skillKeyOf(skill)] === skill.hash);
}

// A record exists for the directory under another hash.
export function skillChanged(skill: RecordedSkill): boolean {
  if (skill.source.kind === 'plugin') return false;
  const { unreadable, rec } = readRecord();
  const was = rec.files[skillKeyOf(skill)];
  return !unreadable && was !== undefined && was !== skill.hash;
}

// The person loaded this skill directory with this content (or trusted it). False when
// nothing was written: a plugin's skill (no record), a process the model's command started,
// a failed write.
export function recordSkillLoad(skill: RecordedSkill): boolean {
  if (skill.source.kind === 'plugin') return false;
  return writeRecord(skillKeyOf(skill), skill.hash);
}

// The record's own words when the write refuses — the load and the trust verbs, for a
// skill and for an agent file alike, say this one sentence (`subject` names the file in
// its kind's own spelling: `skill «deploy»`, `@nightly`).
export const recordRefusedNote = (subject: string): string =>
  `${subject} was not recorded: the trust record cannot be written here.`;
