// Who answers a write's y/n, for every path to the model: one closed set of policies and
// the one function that turns a policy into the `confirmWrite` a run is handed
// (AGENTS.md, "A path to the model that cannot ask the person declines writes").
import type { AgentOpts } from './agent.js';
import { autoConfirms, neverAutomatic, type AutoMode } from './auto.js';
import { newAskStamp } from './ask.js';
import { runMark, shellAutoRun } from './shell.js';
import { sanitizeViewText } from './views.js';
import { redactSecrets } from './secrets.js';
import { configSetLine } from '../config/commands.js';
import { parseValue } from '../config/load.js';
import type { PendingConfirm, TaskWrites } from './conversation-types.js';
import type { ResolvedScope } from './scope-resolve.js';
import type { Conversation } from './conversation.js';

// What a write declined by `always-no` tells the model, by the reason the policy carries:
// the task is read-only (the decline is its kind, not the person's no), or it may write but
// nobody here can confirm a write.
export const READ_ONLY_TASK_DECLINE = 'This write was declined: this task is read-only, so it may not write or run commands. If the job must change something, the conversation that started it can start it again with writes: ask (each write then waits for the person\'s yes) or an agent file. Report what you found and what you would have changed.';

export const CANNOT_ASK_DECLINE = 'This write was declined: nobody can confirm a write here, so it did not run and nothing was changed. Report what you found and what you would have changed.';

export type ConfirmWrite = NonNullable<AgentOpts['confirmWrite']>;

export type ConfirmPolicy =
  | { kind: 'ask' }                                            // the auto mode first, then a y/n the person answers in the chat
  | { kind: 'always-no'; reason?: 'read-only' | 'cannot-ask' }                                      // every write declined, journaled `by: 'background'`: the policy of a background task's conversation
  | { kind: 'none' }                                           // nobody to ask: no confirmWrite at all, so agentChat declines before the call starts
  | { kind: 'allow-writes'; say: (line: string) => void }      // `--allow-writes`: what the auto mode may answer with `shell.autoRun` on, each write said
  | { kind: 'caller'; confirm: ConfirmWrite };                 // a plugin tool's own confirmation, journaled `by: 'plugin'`

// Where a policy's answers are journaled: the conversation, the journal id of the turn or
// nested run the call belongs to (`journalTo` follows it into a fork), and a background
// task's or subagent's label, which tags its lines and makes its answers `by: 'background'`.
export interface ConfirmScope { conv: Conversation; journalId: string; task?: string; subagent?: string }

// A child's policy from its writes capability and its starter's word: `deny` is read-only
// whatever the starter is — a denied child never gets writes back; `allow` runs each write
// the auto mode with `shell.autoRun` answers — not `config_set`, an unlisted `web_fetch` or
// a plugin's `run_command` — but only where the starter may vouch for the person's yes, and
// says it in the log; anything a child asks for without that vouch is a run with nobody to
// ask, which declines. `say` is where `allow`'s writes are said as they run.
export function childPolicy(writes: TaskWrites, mayVouch: boolean, say: (line: string) => void): ConfirmPolicy {
  if (writes === 'deny') return { kind: 'always-no', reason: 'read-only' };
  if (!mayVouch) return { kind: 'always-no', reason: 'cannot-ask' };
  return writes === 'allow' ? { kind: 'allow-writes', say } : { kind: 'ask' };
}

// The write policy a session started under a scope wears (`/new @@<scope>`): the scope's
// own `writes` line — `deny` declines every write, `allow` pre-authorizes what the auto
// mode with shell.autoRun answers, each said on the log — and `ask` when it states none.
export function scopePolicyOf(scope: Pick<ResolvedScope, 'writes'> | null | undefined, say: (line: string) => void): ConfirmPolicy {
  if (scope?.writes === 'deny') return { kind: 'always-no', reason: 'read-only' };
  if (scope?.writes === 'allow') return { kind: 'allow-writes', say };
  return { kind: 'ask' };
}

// The write policy of an unattended pipeline run: the file's own `writes` line, held to
// its leash `min(the file's auto mode, agents.maxAuto)`. `deny` declines every write; an
// `allow` file pre-authorizes the writes the chat's allow-run gives, and the leash is what
// keeps that grant honest — at the strictest rung (`ask`) the pre-authorization does not
// stand and every write asks the unattended wait's question. Any other file asks.
export function pipelineWritePolicy(writes: TaskWrites | null, mode: AutoMode, say: (line: string) => void): ConfirmPolicy {
  if (writes === 'deny') return { kind: 'always-no', reason: 'read-only' };
  if (writes === 'allow' && mode !== 'ask') return { kind: 'allow-writes', say };
  return { kind: 'ask' };
}

// The `confirmWrite` a run is handed, or none. `none` returns nothing on purpose:
// agentChat then declines every write before it starts, with no `onToolStart` and no
// `confirm` line — the one rule for a run that cannot ask.
export function confirmFor(policy: ConfirmPolicy, scope: ConfirmScope): ConfirmWrite | undefined {
  const { conv, journalId } = scope;
  const tag = scope.task ? { task: scope.task } : scope.subagent ? { subagent: scope.subagent } : {};
  const answered = (name: string, info: { id?: string } | undefined, ok: boolean, by: 'background' | 'plugin') =>
    conv.journalTo(journalId, { t: 'confirm', ...(info?.id ? { id: info.id } : {}), name, answer: ok ? 'yes' : 'no', by, ...tag });
  switch (policy.kind) {
    case 'ask':
      return askPerson(conv, journalId);
    case 'always-no':
      return (name, _args, info) => { answered(name, info, false, 'background'); return false; };
    case 'none':
      return undefined;
    case 'allow-writes':
      // The person's yes given in advance, to what the chat's auto mode may answer with
      // `shell.autoRun` on — never `config_set`, an unlisted `web_fetch` or a plugin's
      // `run_command` (`neverAutomatic` with both consents) — and each write it lets
      // through is said as it runs.
      return (name, args, info) => {
        if (neverAutomatic(name, { autoRun: true, hostShell: !!info?.hostShell })) return false;
        policy.say(writeLine(name, args));
        return true;
      };
    case 'caller':
      return async (name, args, info) => {
        const ok = !!(await policy.confirm(name, args, info));
        answered(name, info, ok, scope.task || scope.subagent ? 'background' : 'plugin');
        return ok;
      };
    default: {
      const exhaustive: never = policy;
      return exhaustive;
    }
  }
}

// The command of a `run_command` call, so the y/n block can show the line itself
// rather than its JSON; a background one is marked `[background]`, so the block says the
// command keeps running. A `shell_kill` shows the job it ends: its id and command, as
// `jobCommand` knows them. null — some other tool, or arguments that do not parse.
export function shellCommandOf(name: string, args: string, jobCommand?: (id: string) => string | undefined): string | null {
  const bare = name.replace(/^.*:/, '');
  if (bare !== 'run_command' && bare !== 'shell_kill') return null;
  if (bare === 'shell_kill' && name !== 'shell_kill') return null;
  try {
    const a = JSON.parse(args) as { command?: unknown; cwd?: unknown; background?: unknown; id?: unknown };
    if (bare === 'shell_kill') {
      if (typeof a.id !== 'string') return null;
      const command = jobCommand?.(a.id);
      return command !== undefined ? `kill ${a.id}: ${command}` : `kill ${a.id}`;
    }
    if (typeof a.command !== 'string') return null;
    const line = typeof a.cwd === 'string' && a.cwd.trim() ? `${a.command}   # in ${a.cwd}` : a.command;
    return a.background === true ? `[background] ${line}` : line;
  } catch {
    return null;
  }
}

// The line a `config_set` call stands for — the `config set` command the person would
// have typed — so the y/n block reads the same as the CLI rather than as JSON. null —
// some other tool, or arguments that do not parse. Only the host's own tool: a plugin's
// tool of the same name is registered qualified (`mcp:config_set`) and keeps its
// arguments on the block, or a line would hide what it really sends.
export function configLineOf(name: string, args: string): string | null {
  if (name !== 'config_set') return null;
  try {
    const a = JSON.parse(args) as { key?: unknown; value?: unknown; scope?: unknown };
    if (typeof a.key !== 'string' || (a.scope !== 'session' && a.scope !== 'saved')) return null;
    return configSetLine(a.key, typeof a.value === 'string' ? parseValue(a.value) : a.value, a.scope);
  } catch {
    return null;
  }
}

// The y/n pause on a write: agentChat calls it for a tool with a write flag, and it
// waits for the chat's key.
export function askPerson(c: Conversation, journalId: string): ConfirmWrite {
  return (name: string, argsStr: unknown, info?: { input?: string; inputId?: string; hostShell?: boolean; id?: string }) => new Promise<boolean>((resolve) => {
    // The one place a confirmation may be answered without the person is a rule the
    // agent file states, then the auto mode (src/assistant/auto.ts). A loaded
    // MCP-served skill in the history holds `all` at ask, so neither answers — and the
    // rule's widening is not said, since it is the hold that answers. A rule may always
    // decline; its `accept` is consulted only where the mode already permits, so it can
    // only narrow what `all` would answer — never lift `run_command` without
    // `shell.autoRun`, an unlisted `web_fetch`, `config_set` or a tool's own write flag.
    // An accept beyond the mode says so once and is ignored. The auto mode itself only
    // `all` ever lets say yes, and answers BEFORE anything on screen moves — a call
    // that does not pause must not close the `/context` panel the person is reading.
    // Nothing here relaxes what agentChat asks about: a tool with no write flag never
    // reaches this function, and the trail and the ✎ diff block still show what ran.
    const run = { autoRun: shellAutoRun(c.deps.config() as { shell?: unknown }), hostShell: info?.hostShell === true, held: c.autoHeldNow() };
    const args = typeof argsStr === 'string' ? argsStr : JSON.stringify(argsStr ?? '');
    // The rule's and the mode's answers go into the journal as they are given; the
    // `rule` word says which one answered.
    const journaled = (ok: boolean, by: 'rule' | 'auto') =>
      c.journalTo(journalId, { t: 'confirm', ...(info?.id ? { id: info.id } : {}), name, answer: ok ? 'yes' : 'no', by });
    // A y/n's `text` is the block's own line; a rule reads the kind and the tool's
    // name/pattern only (`ruleFor` never matches on this text).
    const rule = c.reaction.ruleFor({ tool: name, kind: 'y/n', text: args });
    if (rule?.do === 'decline') {
      journaled(false, 'rule');
      resolve(false);
      return;
    }
    if (rule?.do === 'accept' && autoConfirms(c.autoMode, name, run)) {
      journaled(true, 'rule');
      resolve(true);
      return;
    }
    // The hold silences the widening line only under `all`: there the hold, not the mode,
    // is what answers — the line would say the mode does not, and it does. Under `reads`
    // and `ask` the line is true as ever.
    if (rule?.do === 'accept' && !(run.held === true && c.autoMode === 'all')) {
      c.reaction.noteWidening(rule, c.autoMode, (line) => c.deps.pushLog(redactSecrets(line)));
    }
    if (autoConfirms(c.autoMode, name, run)) {
      journaled(true, 'auto');
      resolve(true);
      return;
    }
    const command = shellCommandOf(name, args, (id) => c.jobById(id)?.command);
    const line = configLineOf(name, args);
    // The tool whose earlier result the call takes as its input — the
    // block says where a command's stdin comes from.
    const input = info?.input ? `${info.input}${info.inputId ? ` (${info.inputId})` : ''}` : undefined;
    // The answer goes into the journal as it is given.
    const answered = (ok: boolean, by: 'person' | 'stop' | 'reset' | 'dismiss' = 'person') => {
      c.journalTo(journalId, { t: 'confirm', ...(info?.id ? { id: info.id } : {}), name, answer: ok ? 'yes' : 'no', by });
      resolve(ok);
    };
    // The ask's identity is minted where the request is made: the drawn block, the
    // `confirm` event and the answer's `askId` all name one ask, on one clock.
    const request: PendingConfirm = { name, args, ...(command != null ? { command } : {}), ...(line != null ? { line } : {}), ...(input ? { input } : {}), ...newAskStamp() };
    c.confirm = { name, args, ...(input ? { input } : {}), resolve: answered };
    c.drawConfirm(request);
    // The chat: the /context panel and a pager close — the y/n is what the person must see.
    c.emit({ type: 'confirm', request });
    c.deps.notify();
  });
}

// A write as `--allow-writes` says it on stderr: the command line of a `run_command`,
// else the tool and its arguments. The line is the flag's only safeguard, so it is
// cleaned as a view's text is (`sanitizeViewText`: no escape code, a carriage return a
// line break) and each line after the first is marked too — a command cannot erase
// its own line or pass a line of its own off as other output.
export function writeLine(name: string, argsText: string): string {
  const command = shellCommandOf(name, argsText);
  const text = sanitizeViewText(command !== null ? `${runMark()} ${command}` : `${name} ${argsText}`);
  return text.split('\n').map((line, i) => (i ? `[write]   ${line}` : `[write] ${line}`)).join('\n');
}
