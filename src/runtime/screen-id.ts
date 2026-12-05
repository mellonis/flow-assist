// The one parser for the screen-id spelling `<plugin>:<screen>` (a qualified tool reads
// the same way). Every place that splits that spelling splits it here.
export interface ScreenId {
  // Before the first `:`.
  plugin: string;
  // Everything the first `:` leaves — `a:b:c` names plugin `a` the screen `b:c`.
  screen: string;
}

// A spelled name into its two halves, or `null` for a bare name — one noun with no
// plugin in it, whose plugin is the caller's own question (its caller's, its own, or
// the name itself). A leading colon splits nothing: `:x` is a bare name `:x`.
export function parseScreenId(spelled: string): ScreenId | null {
  const at = spelled.indexOf(':');
  return at > 0 ? { plugin: spelled.slice(0, at), screen: spelled.slice(at + 1) } : null;
}
