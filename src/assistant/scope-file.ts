// A scope file: a named lens on what a run SEES (issue #185). A header between two `---`
// lines of plain `key: value` lines; there is no body — a scope is composition, not a
// prompt. The reader is the agent file's (./agent-file.ts): every error names the file
// and the 1-based line it stands on, and a file with any error is not a scope.
//
//   description: one line, optional
//   include:     comma-separated scope names this one inherits — a name, or plugin/name
//   exclude:     comma-separated tool names and prompt parts removed after the union
//   tools:       comma-separated tool names as the model sees them: bare, or plugin:name
//   skills:      none | listed | preload
//   skills-list: comma-separated skill names the scope preloads, each plugin/name
//   drop:        comma-separated prompt parts, or the single word `all`
//   model:       a model ref — a class name (fast), or <provider>/<id> (ollama/llama3)
//   auto:        ask | reads | all
//   writes:      allow | ask | deny
//
// `skills: none` or `skills: listed` beside a `skills-list:` in one file is a contradiction —
// the mode says nothing preloads, the list names what does; a blank `skills-list:` is the
// key omitted and contradicts nothing.
//
// `drop: screens` is accepted and does nothing for a child: only the chat has a screens
// block, and a scope applies to an agent start.
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { TaskWrites } from './conversation-types.js';
import type { AgentAuto } from './agent-file.js';

export type ScopeSource = { kind: 'project' } | { kind: 'person' } | { kind: 'plugin'; plugin: string } | { kind: 'builtin' };
export type SkillsMode = 'none' | 'listed' | 'preload';
export type DropPart = 'agents-md' | 'memory' | 'agents-list' | 'children' | 'summary' | 'screens';

export interface Scope {
  name: string; // the file name without `.md`
  description?: string;
  include: string[]; // scope names, in order; [] — the key is omitted
  exclude: string[]; // tool names and prompt parts removed after the union; [] — omitted
  tools: string[] | null; // null — the key is omitted
  skills: SkillsMode | null; // null — the key is omitted
  preload: string[]; // the skill names `skills-list:` states, in order; [] — the key is omitted
  drop: DropPart[] | 'all' | null; // null — the key is omitted
  model?: string; // a model ref, as written; absent — omitted
  auto: AgentAuto | null; // null — omitted
  writes: TaskWrites | null; // null — omitted
  path: string;
  source: ScopeSource;
  hash: string; // sha-256 of the file's bytes, hex
}
export interface ScopeError { path: string; line: number; message: string }
export type ParsedScope = { ok: true; scope: Scope } | { ok: false; errors: ScopeError[] };

export const SCOPE_KEYS = ['description', 'include', 'exclude', 'tools', 'skills', 'skills-list', 'drop', 'model', 'auto', 'writes'] as const;
export const SKILLS_MODES: readonly SkillsMode[] = ['none', 'listed', 'preload'];
export const DROP_PARTS: readonly DropPart[] = ['agents-md', 'memory', 'agents-list', 'children', 'summary', 'screens'];
const AGENT_AUTOS: readonly AgentAuto[] = ['ask', 'reads', 'all'];
const WRITES: Record<TaskWrites, true> = { allow: true, ask: true, deny: true };

const NAME = /^[A-Za-z0-9-]+$/;
// A scope reference: a plain name, or `<plugin>/<name>` (the plugin's own scope). The
// agent file's `scope:` key reads the same grammar from here.
export const SCOPE_REF = /^[A-Za-z0-9-]{1,64}(?:\/[A-Za-z0-9-]{1,64})?$/;
// A skill name in a scope: `<plugin>/<name>`, the slash required — a scope is shared, so it
// names only a plugin's own skill, never a person's or a project's.
export const SCOPE_SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// A tool's name as the model sees it: bare (`read_file`), or clash-qualified with a
// colon (`notes:card`) — never a slash; the group is not part of the name.
const TOOL_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/;
// A model ref: a class name, or `<provider>/<id>`.
const MODEL_REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

export const SCOPE_CAP = 32 * 1024;

export const scopeHash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

// The file name without its `.md`; null when the name does not end in it.
export function scopeNameOf(file: string): string | null {
  const base = path.basename(file);
  return base.endsWith('.md') ? base.slice(0, -3) : null;
}

export function parseScopeFile(file: string, content: string | Uint8Array, source: ScopeSource = { kind: 'person' }): ParsedScope {
  const text = (typeof content === 'string' ? content : Buffer.from(content).toString('utf8')).replace(/^\uFEFF/, '');
  const errors: ScopeError[] = [];
  const err = (line: number, message: string) => errors.push({ path: file, line, message });

  const name = scopeNameOf(file);
  if (name === null || !NAME.test(name)) err(1, `the file name «${path.basename(file)}» is not a scope name — letters, digits and - before .md`);

  const lines = text.split(/\r?\n/);
  if (lines[0]?.trimEnd() !== '---') {
    err(1, 'the file does not start with a header — the first line is ---');
    return { ok: false, errors };
  }
  const close = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  if (close < 0) {
    err(1, 'the header is not closed — a second --- line ends it');
    return { ok: false, errors };
  }

  const seen = new Map<string, { line: number; value: string }>();
  for (let i = 1; i < close; i++) {
    const raw = lines[i]!;
    if (!raw.trim()) continue;
    const m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*?)\s*$/.exec(raw);
    if (!m) { err(i + 1, `expected "key: value", found «${raw.trim()}»`); continue; }
    const key = m[1]!;
    if (!(SCOPE_KEYS as readonly string[]).includes(key)) { err(i + 1, `unknown key "${key}" — the keys are ${SCOPE_KEYS.join(', ')}`); continue; }
    if (seen.has(key)) { err(i + 1, `duplicate key "${key}" (first on line ${seen.get(key)!.line})`); continue; }
    seen.set(key, { line: i + 1, value: m[2]! });
  }

  // A comma-separated list value: the trimmed items, '' when the value holds nothing.
  const list = (line: number, value: string): string[] => {
    if (!value.trim()) return [];
    return value.split(',').map((p) => p.trim());
  };

  let description: string | undefined;
  const descAt = seen.get('description');
  if (descAt) {
    if (descAt.value) description = descAt.value;
    else err(descAt.line, 'description is empty');
  }

  const include: string[] = [];
  const includeAt = seen.get('include');
  if (includeAt) {
    for (const item of list(includeAt.line, includeAt.value)) {
      if (!item) { err(includeAt.line, 'empty name in include'); continue; }
      if (!SCOPE_REF.test(item)) { err(includeAt.line, `malformed scope name «${item}» — a name, or plugin/name`); continue; }
      if (include.includes(item)) { err(includeAt.line, `scope "${item}" is included twice`); continue; }
      include.push(item);
    }
  }

  const exclude: string[] = [];
  const excludeAt = seen.get('exclude');
  if (excludeAt) {
    for (const item of list(excludeAt.line, excludeAt.value)) {
      if (!item) { err(excludeAt.line, 'empty name in exclude'); continue; }
      const known = TOOL_NAME.test(item) || (DROP_PARTS as readonly string[]).includes(item);
      if (!known) { err(excludeAt.line, `malformed exclude «${item}» — a tool name or a prompt part (${DROP_PARTS.join(', ')})`); continue; }
      if (exclude.includes(item)) { err(excludeAt.line, `"${item}" is excluded twice`); continue; }
      exclude.push(item);
    }
  }

  let tools: string[] | null = null;
  const toolsAt = seen.get('tools');
  if (toolsAt) {
    tools = [];
    for (const item of list(toolsAt.line, toolsAt.value)) {
      if (!item || !TOOL_NAME.test(item)) { err(toolsAt.line, `malformed tool name «${item}» — a tool's own name, or plugin:name`); continue; }
      if (!tools.includes(item)) tools.push(item);
    }
  }

  let skills: SkillsMode | null = null;
  const skillsAt = seen.get('skills');
  if (skillsAt) {
    if ((SKILLS_MODES as readonly string[]).includes(skillsAt.value)) skills = skillsAt.value as SkillsMode;
    else err(skillsAt.line, `skills is «${skillsAt.value}» — none, listed or preload`);
  }

  // A blank value is the key omitted: it names no skill and states no mode.
  const preload: string[] = [];
  const skillsListAt = seen.get('skills-list');
  if (skillsListAt) {
    for (const item of list(skillsListAt.line, skillsListAt.value)) {
      if (!SCOPE_SKILL_NAME.test(item)) { err(skillsListAt.line, `malformed skill name «${item}» — plugin/name (letters, digits, - _ .)`); continue; }
      if (preload.includes(item)) { err(skillsListAt.line, `skill "${item}" is listed twice`); continue; }
      preload.push(item);
    }
    if (skills !== null && skills !== 'preload' && preload.length > 0)
      err(skillsAt!.line, `skills: ${skills} — the scope preloads nothing, so skills-list: contradicts it`);
  }

  let drop: DropPart[] | 'all' | null = null;
  const dropAt = seen.get('drop');
  if (dropAt) {
    if (dropAt.value === 'all') drop = 'all';
    else {
      drop = [];
      for (const item of list(dropAt.line, dropAt.value)) {
        if (!(DROP_PARTS as readonly string[]).includes(item)) { err(dropAt.line, `drop is «${item}» — a prompt part (${DROP_PARTS.join(', ')}) or all`); continue; }
        if (!(drop as DropPart[]).includes(item as DropPart)) (drop as DropPart[]).push(item as DropPart);
      }
    }
  }

  let model: string | undefined;
  const modelAt = seen.get('model');
  if (modelAt) {
    const value = modelAt.value.trim();
    if (!value) err(modelAt.line, 'model is empty — a class name, or <provider>/<id>');
    else if (!MODEL_REF.test(value)) err(modelAt.line, `model is «${value}» — a class name, or <provider>/<id>`);
    else model = value;
  }

  let auto: AgentAuto | null = null;
  const autoAt = seen.get('auto');
  if (autoAt) {
    if ((AGENT_AUTOS as readonly string[]).includes(autoAt.value)) auto = autoAt.value as AgentAuto;
    else err(autoAt.line, `auto is «${autoAt.value}» — ask, reads or all`);
  }

  let writes: TaskWrites | null = null;
  const writesAt = seen.get('writes');
  if (writesAt) {
    if (WRITES[writesAt.value as TaskWrites] === true) writes = writesAt.value as TaskWrites;
    else err(writesAt.line, `writes is «${writesAt.value}» — one of allow, ask, deny`);
  }

  if (errors.length || name === null) return { ok: false, errors };
  return {
    ok: true,
    scope: {
      name,
      ...(description ? { description } : {}),
      include,
      exclude,
      tools,
      skills,
      preload,
      drop,
      ...(model ? { model } : {}),
      auto,
      writes,
      path: file,
      source,
      hash: scopeHash(typeof content === 'string' ? Buffer.from(content, 'utf8') : content),
    },
  };
}
