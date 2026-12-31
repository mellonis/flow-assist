// The skills an MCP server serves (SEP-2640): the listing's validation into the host's
// skill shape, the id grammar, the listing hash and the verified read. The host's
// `PluginSkill` (src/loader/plugin.ts:17) and `PLUGIN_SKILL_ID`
// (src/assistant/plugin-skills.ts:9) are restated here as this plugin's own — structurally
// identical, never imported: the plugin is a guest.
import { createHash } from 'node:crypto';
import type { ResRead } from './client.ts';
import { parseFrontmatter } from './frontmatter.ts';

// The shape the host's `PluginSkill` names: what `PluginShape.skills` returns.
export type PluginSkill = {
  id: string;
  name: string;
  description: string;
  path: string;
  hash: string;
  filePaths: string[];
  read(file?: string): Promise<{ ok: true; text: string } | { ok: false; message: string }>;
};

export type SkillResource = { uri: string; digest: string; size: number };

// A validated skill before its `read` is bound to a server's client.
export type SkillRecord = Omit<PluginSkill, 'read'> & {
  resources: SkillResource[];
  frontmatter: Record<string, unknown>;
};

// One segment of a served skill's id: a server key or a skill-path segment.
export const SKILL_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// The spec's per-skill limits (512 resources, 16 MiB in all) and the host's 32 KiB
// SKILL.md cap (`src/assistant/skill-file.ts:43`).
export const SKILL_LIMITS = { resources: 512, bytes: 16 * 1024 * 1024, skillCap: 32 * 1024 };
// A skill file's text is cut here, as the host cuts one (`src/assistant/skill-model.ts:18`).
export const SKILL_FILE_MAX_CHARS = 40_000;

const SKILL_FILE = 'SKILL.md';
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

// sha256 (lowercase hex) over every resource's uri and digest, in listing order. Each
// pair is `${uri}\0${digest}\0`: a NUL separates the two fields and ends the pair, so no
// uri or digest can run into the next one's.
export function listingHash(resources: ReadonlyArray<{ uri: string; digest: string; size: number }>): string {
  const h = createHash('sha256');
  for (const r of resources) h.update(`${r.uri}\0${r.digest}\0`);
  return h.digest('hex');
}

type ParsedUri = { root: string; segments: string[] };

// The skill-path of `uri`: the URI without its scheme and final `/SKILL.md`, as one or
// more valid segments. Null when the URI is not a SKILL.md under a valid skill path.
function parseSkillUri(uri: string): ParsedUri | null {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/.exec(uri);
  if (!m) return null;
  const rest = m[2]!;
  const suffix = `/${SKILL_FILE}`;
  if (!rest.endsWith(suffix)) return null;
  const path = rest.slice(0, -suffix.length);
  if (!path) return null;
  const segments = path.split('/');
  if (segments.some((s) => s === '.' || s === '..' || !SKILL_SEGMENT.test(s))) return null;
  return { root: `${m[1]}://${path}`, segments };
}

// A listed resource's path relative to the skill's root, or null when it is not under it.
function underRoot(root: string, uri: string): string | null {
  if (!uri.startsWith(`${root}/`)) return null;
  const rel = uri.slice(root.length + 1);
  if (!rel) return null;
  if (rel.split('/').some((p) => !p || p === '.' || p === '..')) return null;
  return rel;
}

// One server's `skills/list` entries, validated into skill records. Every entry that is
// not offered is said once through `log`, naming the server, the skill and why.
export function listSkills(server: string, entries: readonly unknown[], log: (line: string) => void): SkillRecord[] {
  if (!SKILL_SEGMENT.test(server)) {
    log(`${server}: skills not offered — the server's name is not a valid skill-id segment`);
    return [];
  }
  const out: SkillRecord[] = [];
  const seen = new Map<string, string>();
  const refuse = (label: string, why: string) => log(`${server}: skill «${label}» not offered — ${why}`);
  for (const raw of entries) {
    if (!isRecord(raw)) { refuse('(no uri)', 'its entry is not an object'); continue; }
    const uri = raw.uri;
    const label = typeof uri === 'string' ? uri : '(no uri)';
    if (typeof uri !== 'string' || !uri) { refuse(label, 'its uri is not a string'); continue; }
    const frontmatter = isRecord(raw.frontmatter) ? raw.frontmatter : {};
    const name = frontmatter.name;
    if (typeof name !== 'string' || !name) { refuse(label, 'its frontmatter names no skill'); continue; }
    const description = frontmatter.description;
    if (typeof description !== 'string' || !description.trim()) { refuse(label, 'its frontmatter has no description'); continue; }
    const rawResources = raw.resources;
    if (rawResources === 'dynamic') {
      refuse(label, 'its resources are dynamic, so there is no fixed content to approve');
      continue;
    }
    if (!Array.isArray(rawResources)) { refuse(label, 'its resources are not a list'); continue; }
    const parsed = parseSkillUri(uri);
    if (!parsed) { refuse(label, 'its path is not a valid skill id'); continue; }
    if (rawResources.length > SKILL_LIMITS.resources) {
      refuse(label, `it lists ${rawResources.length} resources — the limit is ${SKILL_LIMITS.resources}`);
      continue;
    }
    let total = 0;
    let malformed = false;
    const resources: SkillResource[] = [];
    for (const r of rawResources) {
      if (!isRecord(r) || typeof r.uri !== 'string' || typeof r.digest !== 'string' || typeof r.size !== 'number' || !Number.isFinite(r.size)) {
        malformed = true;
        break;
      }
      resources.push({ uri: r.uri, digest: r.digest, size: r.size });
      total += r.size;
    }
    if (malformed) { refuse(label, 'a resource is not { uri, digest, size }'); continue; }
    if (total > SKILL_LIMITS.bytes) {
      refuse(label, `its resources total ${total} bytes — the limit is ${SKILL_LIMITS.bytes}`);
      continue;
    }
    const own = resources.filter((r) => r.uri === uri);
    if (own.length === 0) { refuse(label, 'its own SKILL.md is not listed in its resources'); continue; }
    if (own.length > 1) { refuse(label, 'its SKILL.md is listed twice'); continue; }
    const outside = resources.find((r) => r.uri !== uri && underRoot(parsed.root, r.uri) === null);
    if (outside) {
      refuse(label, `a resource is not this skill's SKILL.md or a file under its root: ${outside.uri}`);
      continue;
    }
    if (own[0]!.size > SKILL_LIMITS.skillCap) {
      refuse(label, `its SKILL.md is larger than ${SKILL_LIMITS.skillCap / 1024} KiB`);
      continue;
    }
    const last = parsed.segments[parsed.segments.length - 1]!;
    if (last !== name) {
      refuse(label, `its uri names «${last}», its frontmatter names «${name}»`);
      continue;
    }
    const id = `mcp/${server}/${parsed.segments.join('/')}`;
    const earlier = seen.get(id);
    if (earlier !== undefined) {
      refuse(label, `another skill of this server serves the same path: ${earlier}`);
      continue;
    }
    seen.set(id, uri);
    const filePaths = [SKILL_FILE, ...resources.filter((r) => r.uri !== uri).map((r) => r.uri.slice(parsed.root.length + 1))];
    out.push({
      id,
      name,
      description: description.replace(/\s+/g, ' ').trim(),
      path: uri,
      hash: listingHash(resources),
      filePaths,
      resources,
      frontmatter,
    });
  }
  return out;
}

// Binds a record's `read` to the client of the server that listed it — the only client a
// read of this skill ever reaches.
export function bindSkill(record: SkillRecord, client: { readResource(uri: string): Promise<ResRead> }): PluginSkill {
  const { id, name, description, path, hash, filePaths } = record;
  return { id, name, description, path, hash, filePaths, read: (file) => readSkill(record, file, client) };
}

const uriRoot = (uri: string): string => {
  const suffix = `/${SKILL_FILE}`;
  return uri.endsWith(suffix) ? uri.slice(0, -suffix.length) : uri;
};

// The URI of `file` under the skill's root: the root and the relative path joined with
// `/` — never `path.join`, which collapses `skill://` to `skill:/`.
const fileUri = (skill: SkillRecord, file: string | undefined): string =>
  file === undefined || file === SKILL_FILE ? skill.path : `${uriRoot(skill.path)}/${file.replace(/^\/+/, '')}`;

const mismatch = (skill: SkillRecord, file: string, detail = ''): { ok: false; message: string } => ({
  ok: false,
  message: `the file «${file}» does not match its listing — the server's skill has changed; run /skill ${skill.id} again${detail}`,
});

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  // A YAML plain scalar in a SKILL.md is text; the listing's JSON may carry the same
  // number or boolean. They match when `String` of it is the text exactly.
  const scalar = (v: unknown): v is number | boolean => typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
  if (typeof a === 'string' && scalar(b) && a === String(b)) return true;
  if (typeof b === 'string' && scalar(a) && b === String(a)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao).sort();
  const bk = Object.keys(bo).sort();
  return ak.length === bk.length && ak.every((k, i) => k === bk[i] && sameJson(ao[k], bo[k]));
}

// The first difference between the listing's frontmatter and the file's, or null.
function frontmatterDiff(listed: Record<string, unknown>, parsed: Record<string, unknown>): string | null {
  const keys = [...new Set([...Object.keys(listed), ...Object.keys(parsed)])].sort();
  for (const key of keys) {
    if (!Object.hasOwn(listed, key)) return `key «${key}» is in the file and not in the listing`;
    if (!Object.hasOwn(parsed, key)) return `key «${key}» is in the listing and not in the file`;
    if (!sameJson(listed[key], parsed[key])) return `key «${key}» differs`;
  }
  return null;
}

// Reads one file of a listed skill from the server that listed it: listed-only, its
// bytes checked against the listing's size and `sha256:` digest, the SKILL.md's
// frontmatter compared field by field with the entry's, a supporting file over 40000
// characters cut with the host's note. Nothing is cached: every call reaches the client.
export async function readSkill(
  skill: SkillRecord,
  file: string | undefined,
  client: { readResource(uri: string): Promise<ResRead> },
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  const label = file ?? SKILL_FILE;
  const uri = fileUri(skill, file);
  const listed = skill.resources.find((r) => r.uri === uri);
  if (!listed) return { ok: false, message: `the file «${label}» is not in the server's listing of this skill — not read` };
  let answer: ResRead;
  try {
    answer = await client.readResource(uri);
  } catch (e) {
    return { ok: false, message: `the file «${label}» was not read — ${(e as Error)?.message ?? String(e)}` };
  }
  const contents = Array.isArray(answer?.contents) ? answer.contents : [];
  if (!contents.length) return { ok: false, message: `the file «${label}» was not read — the server returned no content` };
  const item = contents.find((c) => c.uri === uri) ?? contents[0]!;
  if (item.text === undefined && item.blob !== undefined) {
    return { ok: false, message: `the file «${label}» came back as base64, not text — not read` };
  }
  if (typeof item.text !== 'string') return { ok: false, message: `the file «${label}» was not read — the server returned no content` };
  const text = item.text;
  const bytes = Buffer.from(text, 'utf8');
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  if (bytes.length !== listed.size || digest !== listed.digest) return mismatch(skill, label);
  if (file === undefined || file === SKILL_FILE) {
    const parsed = parseFrontmatter(text);
    if (!parsed.ok) return mismatch(skill, label, ` (frontmatter: ${parsed.message})`);
    const diff = frontmatterDiff(skill.frontmatter, parsed.frontmatter);
    if (diff) return mismatch(skill, label, ` (frontmatter: ${diff})`);
  }
  if (text.length <= SKILL_FILE_MAX_CHARS) return { ok: true, text };
  let end = SKILL_FILE_MAX_CHARS;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return { ok: true, text: `${text.slice(0, end)}\n… [cut: ${text.length} characters in all]` };
}
