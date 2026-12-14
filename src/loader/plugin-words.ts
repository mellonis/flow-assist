// The `/plugins` words' home: what `plugins ls|trust|remove` say. The CLI
// (`src/main.ts`'s subcommand) and the daemon's `/plugins` family verbs (src/server)
// speak from this one place, so a face hears the CLI's own sentences and never a copy.
// The listing is assembled here too — both callers hand it the repository and the
// enabled directory and say what it returns — so its rows and its notes cannot drift
// apart.
//
// The state words are the loader's own (`src/loader/trust.ts`, `src/loader/repo.ts`'s
// entries): `active`, `inactive`, `disabled`, `not trusted — …`, and the provenance the
// entry carries. Nothing here invents one.
import { existsSync } from 'node:fs';
import { noPluginsNote } from './install-root.js';
import type { PluginRepo, RepoEntry } from './repo.js';
import { isPluginName, shownName, untrustedText, unreadableTrustText, checkPluginTrust, type TrustCheck, type TrustOptions, type Untrusted } from './trust.js';

// One plugin row of the listing: the name and the manifest's version for a face that
// acts on a name, and the row itself — `pluginLsRow`'s line, the CLI's own.
export interface PluginListRow {
  name: string;
  version: string;
  line: string;
}

export interface PluginListing {
  // The listing as `plugins ls` prints it: its notes in their place, one row per plugin.
  lines: string[];
  // The plugin rows alone, for a face that acts on a name.
  plugins: PluginListRow[];
}

export interface PluginListingDeps {
  repo: Pick<PluginRepo, 'list' | 'enabledPlugins'>;
  enabledDir: string;
  // The trust record the listing reads; the host's own when absent.
  trust?: TrustOptions;
  exists?: (path: string) => boolean;
}

// One `plugins ls` row: the name, the version (a plugin without one reads `v-`), the
// state words in their brackets, the provenance of the plugin's directory, and what is
// missing or wrong. A name that is not a plugin name is never loaded and never named in
// a command line — it is shown quoted and nothing else.
export function pluginLsRow(e: RepoEntry, u?: Untrusted): string {
  if (u?.refused || !isPluginName(e.name)) return `${shownName(e.name)}  [${untrustedText({ name: e.name, refused: true })}]`;
  const state = e.disabled ? 'disabled' : e.active ? (u ? `active, ${untrustedText(u)}` : 'active') : 'inactive';
  const source = e.source && e.source !== 'git' ? ` (${e.source})` : '';
  const missing = e.missingDeps.length ? `  missing: ${e.missingDeps.join(',')}` : '';
  const settingMiss = e.missingSettings?.length ? `  missing settings: ${e.missingSettings.join(',')}` : '';
  const incompatible = e.broken ? '  broken link' : e.incompatible ? `  ${e.incompatible}` : '';
  return `${e.name}  v${e.version || '-'}  [${state}]${source}${incompatible}${missing}${settingMiss}`;
}

// The `plugins ls` listing, whole. Read only: the listing never runs the first start and
// forgets nothing (the trust check reads as `readOnly`).
export async function pluginListing(deps: PluginListingDeps): Promise<PluginListing> {
  const entries = await deps.repo.list();
  const enabled = await deps.repo.enabledPlugins();
  const check: TrustCheck = checkPluginTrust(deps.enabledDir, enabled, { ...deps.trust, readOnly: true });
  const untrusted = new Map(check.untrusted.map((u) => [u.name, u]));
  const lines: string[] = [];
  const plugins: PluginListRow[] = [];
  if (check.unreadable) lines.push(unreadableTrustText(check.unreadable));
  for (const e of entries) {
    const line = pluginLsRow(e, untrusted.get(e.name));
    lines.push(line);
    plugins.push({ name: e.name, version: e.version, line });
  }
  const note = noPluginsNote(deps.enabledDir, enabled.length, deps.exists ?? existsSync);
  if (note) lines.push(note);
  return { lines, plugins };
}

// What `plugins trust <name>` prints on success, and `plugins remove <name>` likewise —
// the deed and the restart it waits for.
export const pluginTrustNote = (name: string, target: string, was?: string): string =>
  `plugin '${name}' trusted: ${target}${was ? ` (was ${was})` : ''} — restart the assistant for the change to take effect`;
export const pluginRemoveNote = (name: string): string =>
  `plugin '${name}' removed — restart the assistant for the change to take effect`;

// What a face hears whose process holds no plugin install (no `plugins-enabled/` beside
// it to speak of): the `:plugins` panel's own sentence (src/runtime/plugins-panel.ts).
export const pluginsDirUnknown = 'the plugins directory is not known here';
