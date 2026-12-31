// The skills loaded plugins serve to the host's registry (`PluginShape.skills`). The
// collector applies the same filter `agentPluginsOf` applies — loaded from a directory,
// not built in, not disabled in this run, not waiting for the person's trust — and offers
// an entry only when its id is `mcp/<server>/<skill-path>` and its fields are all there.
// A hook that throws or an entry that fails gives nothing and is reported through
// `onError`, which the daemon and the App log as one line naming the plugin.
import type { PluginSkill } from '../loader/plugin.js';

// The id grammar of a served skill: `mcp`, the server key, and the skill's path — three
// segments or more, each a name a server or a resource can carry.
export const PLUGIN_SKILL_ID = /^mcp\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}){1,}$/;

const present = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

// Why an entry is not offered, or null when it is. `seen` holds the ids offered so far:
// the first plugin to serve an id keeps it.
function entryError(entry: unknown, seen: ReadonlySet<string>): string | null {
  if (!entry || typeof entry !== 'object') return 'an entry is not an object';
  const s = entry as Partial<PluginSkill>;
  const label = typeof s.id === 'string' ? s.id : '(no id)';
  if (typeof s.id !== 'string' || !PLUGIN_SKILL_ID.test(s.id)) return `${label}: id is not mcp/<server>/<skill-path>`;
  if (!present(s.name)) return `${label}: name is empty`;
  // The description is a string the listing and the block print as it is: a non-string would
  // throw in `skillsBlock` and `skillListing` rather than fail here.
  if (typeof s.description !== 'string') return `${label}: description is not a string`;
  if (!present(s.path)) return `${label}: path is empty`;
  if (!present(s.hash)) return `${label}: hash is empty`;
  if (!Array.isArray(s.filePaths) || s.filePaths.length === 0) return `${label}: filePaths is empty`;
  if (typeof s.read !== 'function') return `${label}: read is not a function`;
  if (seen.has(s.id)) return `${label}: duplicate id`;
  return null;
}

export function pluginSkillsOf(
  plugins: readonly { name: string; dir?: string; skills?: () => PluginSkill[] }[],
  skip: { builtins: readonly string[]; disabled: ReadonlySet<string>; untrusted: readonly { name: string }[] },
  onError?: (plugin: string, why: string) => void,
): PluginSkill[] {
  const kept: PluginSkill[] = [];
  const seen = new Set<string>();
  for (const p of plugins) {
    if (!p.dir || skip.builtins.includes(p.name) || skip.disabled.has(p.name) || skip.untrusted.some((u) => u.name === p.name)) continue;
    if (typeof p.skills !== 'function') continue;
    let list: unknown;
    try {
      list = p.skills();
    } catch (e) {
      onError?.(p.name, e instanceof Error ? e.message : String(e));
      continue;
    }
    if (!Array.isArray(list)) {
      onError?.(p.name, 'the skills hook answered something that is not a list');
      continue;
    }
    for (const entry of list) {
      const why = entryError(entry, seen);
      if (why) {
        onError?.(p.name, why);
        continue;
      }
      seen.add((entry as PluginSkill).id);
      kept.push(entry as PluginSkill);
    }
  }
  return kept;
}
