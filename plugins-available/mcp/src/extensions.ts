// The MCP extensions the plugin can negotiate — SEP-2640 skills, SEP-2663 tasks and
// SEP-3415 events: the wire ids, the person's defaults, what the client declares in each
// era, what a server's answer narrows that to, and the lines a `plugins.mcp.extensions`
// entry earns. Pure: no client, no config file, no logging of its own.

// The two protocol eras the plugin speaks: the modern one (which defines all three
// extensions) and the legacy one. `PROTOCOL_LEGACY` is the version `client.ts` sends as
// its `PROTOCOL_VERSION`; the tests pin the two equal.
export type Era = 'modern' | 'legacy';
export const PROTOCOL_MODERN = '2026-07-28';
export const PROTOCOL_LEGACY = '2025-06-18';

// An extension's id, as the wire spells it in `capabilities.extensions`.
export const EXT = {
  skills: 'io.modelcontextprotocol/skills',
  tasks: 'io.modelcontextprotocol/tasks',
  events: 'io.modelcontextprotocol/events',
} as const;
export type ExtensionName = keyof typeof EXT;

// The fixed order an extension list is said in: what the client declares, and what a
// line names.
export const EXTENSION_ORDER: readonly ExtensionName[] = ['skills', 'tasks', 'events'];

// Whether the person lets the client offer each extension.
export type McpExtensions = { skills: boolean; tasks: boolean; events: boolean };
// Skills and tasks are Final and on unless the person turns them off; events is Beta and
// arrives only when asked for.
export const DEFAULT_EXTENSIONS: McpExtensions = { skills: true, tasks: true, events: false };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

// The person's `extensions` as the plugin uses it: each `enabled` that is a boolean
// keeps it, and anything else falls to the default.
export function cleanExtensions(raw: unknown): McpExtensions {
  const ext: McpExtensions = { ...DEFAULT_EXTENSIONS };
  if (!isRecord(raw)) return ext;
  for (const name of EXTENSION_ORDER) {
    const entry = raw[name];
    if (isRecord(entry) && typeof entry.enabled === 'boolean') ext[name] = entry.enabled;
  }
  return ext;
}

// One line per value that is not a boolean or not an object, naming the default that
// stands in its place — the shape `capWarnings` has for a server's own keys.
export function extensionWarnings(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!isRecord(raw)) return ['extensions must be an object — the defaults apply'];
  const lines: string[] = [];
  for (const name of EXTENSION_ORDER) {
    const entry = raw[name];
    if (entry === undefined) continue;
    const fallback = DEFAULT_EXTENSIONS[name];
    if (!isRecord(entry)) {
      lines.push(`extensions.${name} must be an object — the default (${fallback}) applies`);
      continue;
    }
    if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean')
      lines.push(`extensions.${name}.enabled is not a boolean — the default (${fallback}) applies`);
  }
  return lines;
}

// What the client declares in `capabilities.extensions` for a connection of this era:
// skills in both, tasks and events only in the modern one (SEP-2663 and SEP-3415 are
// defined for 2026-07-28 and later). Each value is an empty object.
export function declaredExtensions(ext: McpExtensions, era: Era): Record<string, Record<string, never>> {
  const out: Record<string, Record<string, never>> = {};
  if (ext.skills) out[EXT.skills] = {};
  if (ext.tasks && era === 'modern') out[EXT.tasks] = {};
  if (ext.events && era === 'modern') out[EXT.events] = {};
  return out;
}

// The extensions this connection supports: declared by the client, advertised by the
// server in its `capabilities.extensions`, and allowed by the era. Named in the fixed
// order skills, tasks, events.
export function supportedExtensions(era: Era, ext: McpExtensions, advertised: Record<string, unknown> | undefined): ExtensionName[] {
  const declared = declaredExtensions(ext, era);
  const keys = isRecord(advertised) ? advertised : {};
  return EXTENSION_ORDER.filter((name) => Object.hasOwn(declared, EXT[name]) && Object.hasOwn(keys, EXT[name]));
}

// The notice the person is shown once at start when they turn events on: the extension
// is Beta and the wire format may still move.
export const EVENTS_BANNER = [
  'Events extension enabled (experimental/Beta).',
  '      SEP-3415 is Final, but the extension is in Beta and its wire format',
  '      may change in a minor release. Requires MCP protocol 2026-07-28.',
  '      A cursor the server rejects is dropped and the subscription starts over.',
].join('\n');
