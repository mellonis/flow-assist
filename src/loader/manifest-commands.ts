// A plugin's commands as its manifest declares them: the metadata a list needs, with no
// plugin code run to get it. The manifest's `commands` is GENERATED from the plugin's own
// `commandMeta` export (scripts/gen-plugin-manifests.ts) and a pin test keeps the two the
// same, so this is one source of truth read statically — the same door `readPluginSchemas`
// takes for settings (src/loader/build.ts).
//
// It matters most for a brain-only plugin: the client never imports such a plugin
// (docs/plugins.md, "Where the halves run"), so its manifest is the ONLY way the client's
// lists — the chat's "available:" line, the `:` line, the model's `## Commands` block — can
// name its commands at all.

/** One command, as `{ name, usage, description, chat }` in a manifest. */
export type DeclaredCommand = {
  name: string;
  usage?: string;
  description?: string;
  // `true` — the chat runs the same command as `/name` (`Command.chat`, src/loader/plugin.ts).
  chat?: boolean;
};

/** What a brain-only plugin declares of its commands: the plugin it belongs to, and them. */
export type DaemonOnlyCommand = {
  plugin: string;
  commands: DeclaredCommand[];
};

const text = (raw: unknown): string | undefined => {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  return s ? s : undefined;
};

// A manifest's `commands` field, as far as it is readable: entries without a name are
// dropped, and a field that is not a list reads as none — a hand-edited manifest says
// nothing rather than a wrong name. The generator writes only well-formed entries.
export function declaredCommands(raw: unknown): DeclaredCommand[] {
  if (!Array.isArray(raw)) return [];
  const out: DeclaredCommand[] = [];
  const seen = new Set<string>();
  for (const one of raw) {
    if (!one || typeof one !== 'object' || Array.isArray(one)) continue;
    const { name, usage, description, chat } = one as Record<string, unknown>;
    const n = text(name);
    if (!n || seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    out.push({
      name: n,
      ...(text(usage) !== undefined ? { usage: text(usage)! } : {}),
      ...(text(description) !== undefined ? { description: text(description)! } : {}),
      ...(chat === true ? { chat: true } : {}),
    });
  }
  return out;
}
