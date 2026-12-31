// The auto mode: how much of a turn runs without the person answering y/n. A long
// working session is a long series of confirmations, and there are stretches — a batch
// of edits, a clean-up — where the person wants to stop confirming for a while.
//
// It belongs to a CONVERSATION and is saved with its session: `/resume` and the session
// picker bring it back, and say so in a note
// (`autoRestored`), since a mode that survives is a standing permission the person may
// not remember granting. `/clear` and `/new` start a new session, which asks. A
// subagent's or a task's mode has no state file to be saved in.
//
// The three rungs:
//   - `ask`    — today's behaviour, and the state every conversation starts in.
//   - `reads`  — only what the host itself considers a read runs unasked. That is a
//     tool with no `write` flag, and the tools of an MCP server the person put on its
//     `readOnly` list: such a call never reaches the chat's confirmation in the first
//     place, so this rung skips no pause of its own. It is the rung the cycle passes
//     THROUGH — one keypress must not land on "every write runs" — and it is what the
//     hint line says while it is on.
//   - `all`    — a write runs without asking too, except for what can never be
//     automatic (below).
//
// Three calls are not automatic in any mode on their own:
//   - `run_command` and `shell_kill` — the y/n is the only guard of the first, and the
//     command may have been written
//     from a page or a ticket the model read a minute ago. The person may lift that
//     on purpose with `shell.autoRun: true` (read by the chat and passed in here, as
//     `autoRun`): then `all` answers it like any other write. Both consents are
//     needed — the key alone changes nothing under `ask` or `reads`, and `all` alone
//     still asks. Only the host's own shell tool is lifted, known by the def the
//     host's shell group made (`hostShell`, from `isHostShellTool` in
//     src/loader/tools-shell.ts), never by the name: a plugin's tool called
//     `run_command` — qualified, or holding the bare name while the host's shell is
//     off — is not the host's shell. `shell_kill` ends a process the person may be
//     relying on (a dev server), and is lifted by the same key and the same def check;
//   - `web_fetch` — a fetch that reaches the confirmation at all is one to a host
//     outside `web.allowlist` (that is exactly what its `write` flag tests), and a URL
//     can carry out anything the model has seen. Should that flag ever become a plain
//     `true`, this degrades to "never automatic", which is the safe direction;
//   - `config_set` — config is the person's, and even a key the model may change
//     changes only with their yes.
// `web_fetch` and `config_set` are never automatic, whatever is set.
// A background task keeps its own auto mode: it starts as the one of the conversation that
// started it (a `writes: 'deny'` child at `ask`), and the chat's `/auto` never changes it
// afterwards. A `deny` child declines writes by construction — it is given a confirmation
// that always answers no. Nor is the person's own `!command`: they typed it.
// A loaded MCP-served skill in a conversation's history holds it at ask: `all` answers
// nothing while the skill's text is in context (`held`, read from the history by
// `autoHeldNow` in src/assistant/conversation.ts), and the badge and the sentences say so.

export type AutoMode = 'ask' | 'reads' | 'all';

// The order the key walks: ask → reads → all → ask.
export const AUTO_CYCLE: readonly AutoMode[] = ['ask', 'reads', 'all'];

export function nextAutoMode(mode: AutoMode): AutoMode {
  const at = AUTO_CYCLE.indexOf(mode);
  return AUTO_CYCLE[(at + 1) % AUTO_CYCLE.length] as AutoMode;
}

// What `/auto <arg>` asked for: a mode, `'cycle'` for the bare command (the key's own
// step), or null for a word that means nothing here.
export function autoCommand(arg: string): AutoMode | 'cycle' | null {
  const word = arg.trim().toLowerCase();
  if (!word) return 'cycle';
  if (word === 'off' || word === 'ask') return 'ask';
  if (word === 'reads' || word === 'read') return 'reads';
  if (word === 'all' || word === 'writes' || word === 'write') return 'all';
  return null;
}

// What the hint line shows — '' while the mode is `ask`, since there is nothing
// unusual to say then. `all` is called "writes" on screen: what it changes is that
// writes stop asking, and that is the word the person is looking for. With
// `shell.autoRun` as well, commands stop asking too, and the line says so — short
// enough to stay whole on a narrow row, and no wider than the truth: an unlisted
// web_fetch and config_set still ask. While a loaded MCP-served skill holds the
// conversation (`held`), `all` asks for every write and command, and the line says so;
// `reads` and `ask` are untouched by the hold.
export function autoBadge(mode: AutoMode, autoRun: boolean, held = false): string {
  if (mode === 'reads') return 'auto: reads';
  if (mode === 'all') {
    if (held) return 'auto: writes (held: mcp skill)';
    return autoRun ? 'auto: writes + commands' : 'auto: writes';
  }
  return '';
}

// The note said when a saved session is opened in a mode other than `ask`.
export function autoRestored(mode: AutoMode, autoRun: boolean, held = false): string {
  return `${autoBadge(mode, autoRun, held)} — restored with this session`;
}

// The sentence said when the mode changes.
export function autoSaid(mode: AutoMode, autoRun: boolean, held = false): string {
  if (mode === 'reads') return 'auto: reads — reads run, every write still asks';
  if (mode === 'all') {
    if (held) return 'auto: writes (held: mcp skill) — an MCP-served skill is loaded in this conversation, so every write and command still asks';
    return autoRun
      ? 'auto: writes + commands — writes and commands run without asking (shell.autoRun); an unlisted web_fetch and config_set still ask'
      : 'auto: writes — writes run without asking; run_command, shell_kill, an unlisted web_fetch and config_set still ask';
  }
  return 'auto off — every write asks again';
}

// A tool the mode may never answer for. The name is the host's own (`plugin:tool`),
// the one `agentChat` resolves before it asks — a plugin that declared a tool of the
// same name gets the qualified spelling, and it is covered too. `autoRun` (the
// person's `shell.autoRun`) lifts `run_command` only when `hostShell` says the call is
// the host's own shell tool.
const NEVER_AUTO = ['run_command', 'shell_kill', 'web_fetch', 'config_set'];
// `held`: the conversation's history holds a loaded MCP-served skill (`autoHeldNow`,
// src/assistant/conversation.ts), so `all` asks for every write as `ask` does — the
// hold short-circuits before `neverAutomatic`, and the `shell.autoRun` lift never
// applies while it stands.
export type AutoRun = { autoRun: boolean; hostShell: boolean; held?: boolean };
export function neverAutomatic(name: string, { autoRun, hostShell }: AutoRun): boolean {
  if (autoRun && hostShell && (name === 'run_command' || name === 'shell_kill')) return false;
  return NEVER_AUTO.some((n) => name === n || name.endsWith(`:${n}`));
}

// Does the mode answer this confirmation for the person? Only a write ever reaches
// here (the host asks about nothing else), so only `all` can say yes — and not for the
// calls above, nor while a loaded MCP-served skill holds the conversation.
export function autoConfirms(mode: AutoMode, name: string, run: AutoRun): boolean {
  if (run.held === true) return false;
  return mode === 'all' && !neverAutomatic(name, run);
}
