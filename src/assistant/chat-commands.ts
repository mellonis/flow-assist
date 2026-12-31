// The chat's own commands — a single source for runChatCommand, Tab-completion, and the
// names a plugin command may not take: a plugin command named `compact` is not the chat's
// `/compact`, and the model's `## Commands` block must not teach it as one
// (src/runtime/screens.ts seeds its chat claim with `CHAT_COMMANDS`).
//
// `history: false` would keep a command out of the ↑/↓ history, which is saved with the
// session — for a command whose argument may carry a secret
// (src/assistant/prompt-history.ts). None of these takes one: a path, a number, a
// mode word, a session's name.
// `values` is what a command's argument may be, and Tab completes it from them
// (src/config/fieldcomplete.ts). `/resume`'s are the saved sessions, read where the
// sessions directory is known (`chatCommandDefs` in the chat).
import { type ChatCommandDef } from '../config/fieldcomplete.js';
import type { HistoryCommand } from './prompt-history.js';
import { NOTES_MODES } from './step.js';
import { CHAT_MODES } from '../runtime/panel-layout.js';

export type ChatCommand = HistoryCommand & ChatCommandDef;

export const CHAT_COMMAND_DEFS: ChatCommand[] = [
  { name: 'compact', description: 'fold the conversation into a handoff summary' },
  { name: 'context', description: 'what fills the model\'s context' },
  { name: 'info', description: 'the head strip: what is on screen and the session\'s details' },
  { name: 'usage', description: 'tokens spent — this session and by day/model', values: ['export', 'all', 'days:N', 'since:YYYY-MM-DD'] },
  { name: 'btw', description: 'ask a side question without entering the conversation' },
  { name: 'diff', description: 'working-tree changes in a split panel' },
  { name: 'subagent', description: 'start a subagent from an agent file' },
  { name: 'sub', description: 'start a subagent from an agent file' },
  { name: 'scope', description: 'the scope the next /subagent start uses' },
  { name: 'status', description: 'the session\'s status: the tree of what runs beside it' },
  { name: 'work', description: 'the subagents and shells running beside the chat' },
  { name: 'pipeline', description: 'the pipelines: list, show, run, status, enable or disable one', values: ['list', 'show', 'run', 'status', 'enable', 'disable'] },
  { name: 'schedule', description: 'the schedules that start pipelines: list, add, pause, resume or remove one', values: ['list', 'add', 'pause', 'resume', 'remove'] },
  { name: 'triggers', description: 'the bindings that start pipelines on a plugin\'s event: list, pause or resume one', values: ['list', 'pause', 'resume'] },
  { name: 'command', description: 'run a plugin\'s command: /command <name> [args…]' },
  { name: 'skill', description: 'list the skills, or send a turn with one' },
  { name: 'copy', description: 'copy an answer to the clipboard' },
  { name: 'image', description: 'attach an image' },
  { name: 'resume', description: 'continue a saved session' },
  { name: 'sessions', description: 'pick a saved session' },
  { name: 'new', description: 'start a new session, without a scope or @@<scope> for one under it' },
  { name: 'fork', description: 'branch the conversation from here' },
  { name: 'title', description: 'name this session' },
  { name: 'export', description: 'save the conversation to a file' },
  { name: 'clear', description: 'clear the conversation' },
  { name: 'memory', description: 'what the assistant remembers', values: ['project', 'global', 'forget', 'accept'] },
  { name: 'workspace', description: 'the project\'s workspace and its files' },
  // `cd`'s own argument is a path, not a fixed set of values — its completion is
  // special-cased in `chatComplete`, the way shell mode's own path completion is.
  { name: 'cd', description: 'change the shell\'s directory' },
  { name: 'auto', description: 'what runs without asking', values: ['reads', 'all', 'off'] },
  { name: 'notes', description: 'how the steps between tool calls are drawn', values: NOTES_MODES },
  { name: 'mode', description: 'the chat\'s layout', values: CHAT_MODES },
  { name: 'model', description: 'the model this conversation runs' },
  { name: 'effort', description: 'the thinking effort this conversation sends' },
  { name: 'log', description: 'share the tail of the host log' },
  { name: 'exit', description: 'close the chat' },
];

export const CHAT_COMMANDS: string[] = CHAT_COMMAND_DEFS.map((c) => c.name);
