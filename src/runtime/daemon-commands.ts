// What the person's lists say of a brain-only plugin's command: it exists, and the
// person's screen cannot run it. The command's `run` closes over what the DAEMON holds
// (an MCP server manager, say), and the daemon has no command surface of its own — the
// command line and the chat are the CLIENT's (src/runtime/app.tsx, the assistant plugin).
// Naming a form like `:mcp` would be a lie: typed, it is `Unknown command`.
//
// One sentence, two places (the chat's unknown-command line and the `:` line's toast), so
// the two can never drift — and the route out (`serve --restart`) is `restartCost`'s own
// clause, beside every other offer of it (src/runtime/daemon-compare.ts).
import { restartCost } from './daemon-compare.js';
import type { DaemonOnlyCommand } from '../loader/manifest-commands.js';

/** A completion row's detail for a daemon-only name: the one honest sentence, one copy
 * for the chat's `/command` list and the `:` line's. */
export const DAEMON_ONLY_COMPLETION = 'the daemon holds it — this screen cannot run it';

/** The short, true sentence: what it is, and that this screen cannot run it. */
export const daemonOnlyCommand = (plugin: string): string =>
  `${plugin} is a daemon-only plugin's command — this screen cannot run it`;

/** The same sentence and the way out: a restart of the daemon reloads it, at its cost. */
export const daemonOnlyCommandRoute = (plugin: string): string =>
  `${daemonOnlyCommand(plugin)}; \`serve --restart\` reloads it${restartCost}`;

/** The declared command a name (typed on the `:` line or after `/`) belongs to, if any. */
export function daemonOnlyCommandNamed(
  declared: readonly DaemonOnlyCommand[],
  name: string,
): DaemonOnlyCommand | undefined {
  const wanted = String(name ?? '').trim().toLowerCase();
  if (!wanted) return undefined;
  return declared.find((d) => d.commands.some((c) => c.name.toLowerCase() === wanted));
}
