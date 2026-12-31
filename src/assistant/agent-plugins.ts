// The plugins whose agent files may be offered: loaded from a directory, not built in,
// not disabled in this run, and not waiting for the person's trust.
import fs from 'node:fs';
import type { PluginAgentSource } from './agent-find.js';
import { brainOnlyManifest, pluginCompat, readPluginManifest, THIS_HOST } from '../loader/compat.js';
import { checkPluginTrust, isPluginName, type TrustOptions } from '../loader/trust.js';

export interface AgentPluginSkip {
  builtins: readonly string[];
  disabled: ReadonlySet<string>;
  untrusted: readonly { name: string }[];
  // The trust record the loader read (a test's own file).
  trust?: TrustOptions;
}

export function agentPluginsOf(
  plugins: readonly { name: string; dir?: string }[],
  skip: AgentPluginSkip,
): PluginAgentSource[] {
  return plugins
    .filter((p) => p.dir && !skip.builtins.includes(p.name) && !skip.disabled.has(p.name) && !skip.untrusted.some((u) => u.name === p.name))
    .map((p) => ({ name: p.name, dir: p.dir! }));
}

// The enabled plugins a client does NOT load (`brainOnly`, docs/plugins.md "Where the halves
// run") but whose manifest still offers `agents` and `scopes`: the daemon's prompt build
// reads them from the plugin it loaded, and the client's own finders (`/scope`,
// `/agents` and the chat's `/subagent @`) must see the same files. Only a name the person
// trusts, that is not disabled in this run and that this host can load, is offered; its
// `dir` is where its link leads, as the loader's own read is.
export function brainOnlyPluginsOf(enabledDir: string | undefined, skip: AgentPluginSkip): PluginAgentSource[] {
  if (!enabledDir) return [];
  let names: string[];
  try { names = fs.readdirSync(enabledDir); } catch { return []; }
  // The trust record is read once for the whole set, and read only: this runs on every
  // prompt build, and a read-only check never runs the first start.
  const check = checkPluginTrust(enabledDir, names.filter(isPluginName), { ...skip.trust, readOnly: true });
  const out: PluginAgentSource[] = [];
  for (const name of check.trusted.sort()) {
    if (skip.builtins.includes(name) || skip.disabled.has(name) || skip.untrusted.some((u) => u.name === name)) continue;
    const dir = check.at[name];
    if (!dir) continue;
    const manifest = readPluginManifest(dir);
    if (!brainOnlyManifest(manifest)) continue;
    if (!pluginCompat(manifest, THIS_HOST).ok) continue;
    out.push({ name, dir });
  }
  return out;
}
