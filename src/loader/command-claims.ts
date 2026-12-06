// A bare command name is claimed once, as a tool name is (src/loader/tools.ts, `register`):
// the first plugin in load order keeps it, and a later plugin's command of the same name
// is a clash — said once, and never taught as a form that would run the other plugin.
//
// Pure: the claims in, the winners and the clashes out. The chat's list (the assistant
// plugin), the model's `## Commands` block (src/runtime/screens.ts) and the log's note
// (`renderApp`) all read this one rule, so they cannot disagree about who owns a name.
export interface CommandClaim {
  // The plugin the command belongs to (its own name, never namespaced).
  plugin: string;
  // The bare command name as the plugin declares it.
  name: string;
}

export interface CommandClash {
  name: string;
  winner: string;
  loser: string;
}

// `taken` — names already spoken for before the plugins (the chat's own commands, the
// host's): a plugin command there claims nothing and is not a clash between plugins.
export function commandClaims(commands: readonly CommandClaim[], taken: Iterable<string> = []): { winners: Map<string, string>; clashes: CommandClash[] } {
  const winners = new Map<string, string>();
  for (const name of taken) winners.set(String(name).toLowerCase(), '');
  const clashes: CommandClash[] = [];
  for (const c of commands) {
    const key = String(c.name ?? '').toLowerCase();
    if (!key) continue;
    const holder = winners.get(key);
    if (holder === undefined) { winners.set(key, c.plugin); continue; }
    // The chat's/host's own name wins silently (it is not a plugin's to take); two plugins
    // claiming one name is the clash worth saying.
    if (holder && holder !== c.plugin) clashes.push({ name: key, winner: holder, loser: c.plugin });
  }
  return { winners, clashes };
}

// What the log says of a clash, in the tools' own shape: who keeps the name, and the form
// the other plugin's command is still reachable by.
export const commandClashNote = (c: CommandClash): string =>
  `[command] "${c.name}" is declared by both ${c.winner} and ${c.loser} — ${c.winner} keeps /command ${c.name}; ${c.loser}'s is offered as :${c.loser}:${c.name} on the command panel`;
