// `/command mcp` in the chat, `:mcp` on the command line: the servers and what can be
// done to them, by the person — never a tool for the model (config is the person's).
//
//   /command mcp                              the list: in the chat a panel with keys, on the line text
//   /command mcp disable|enable <name>        off or on at once, saved (`--session`: this run only)
//   /command mcp restart <name>               tried now, the backoff started over
//   /command mcp add <name> <url | command…>  a new server, saved to config.local.json
//   /command mcp remove <name>                gone from config.local.json and from the run
//   /command mcp tools <name>                 its tools, the read-only ones marked
//
// `headers` and `env` are never taken here: they hold tokens, and a line typed in the
// chat is kept in its history and its session. They are set with `config set`, which
// keeps no history.

import type { ServerManager, ServerView } from './servers.ts';
import { extensionsSuffix, inSeconds, toolName, type ServerSpec } from './index.ts';

type Services = {
  setConfig?: (key: string, value: unknown, opts?: { session?: boolean }) => { ok: boolean; error?: string; value?: unknown };
  unsetConfig?: (key: string, opts?: { session?: boolean }) => { ok: boolean; error?: string; value?: unknown };
  pushLog?: (line: string) => void;
  chatNote?: (text: string) => void;
};
type Ctx = {
  surface?: 'chat' | 'line';
  // The `:` line's: opens the chat, where a text of several lines is said as a note.
  openChat?: () => void;
  say?: (text: string) => void;
  showMessage?: (text: string) => void;
  error?: (text: string) => void;
  openPanel?: (spec: unknown) => void;
};

export const SUBCOMMANDS = ['disable', 'enable', 'restart', 'add', 'remove', 'tools', 'help'] as const;
const NAMED = new Set(['disable', 'enable', 'restart', 'remove', 'tools']);
const NAME = /^[A-Za-z0-9_-]+$/;

// The command's METADATA, declared here once and read two ways: `mcpCommand` spreads it
// into the command the loader registers, and the generator that writes `manifest.json`
// reads it without calling the builder (scripts/gen-plugin-manifests.ts). The client never
// imports this plugin (it is brain-only), so its manifest is how the person's and the
// model's command lists learn that `mcp` exists at all.
export type CommandMeta = {
  name: string;
  usage: string;
  description: string;
  chat?: boolean;
};

export const MCP_COMMAND_META: CommandMeta = {
  name: 'mcp',
  usage: 'mcp [disable|enable|restart|add|remove|tools|help] …',
  description: 'MCP servers: list, disable/enable, restart, add, remove, tools',
  chat: true,
};

// What the manifest's `commands` is generated from — a list, as a plugin may have several.
export const commandMeta: CommandMeta[] = [MCP_COMMAND_META];

export const MCP_HELP = [
  '/command mcp — the servers; in the chat a list with keys',
  '/command mcp disable|enable <name> [--session] — off or on at once, saved (--session: this run only)',
  '/command mcp restart <name> — try it now, the backoff started over',
  '/command mcp add <name> <url | command args…> [--session] — a new server (a command is split on spaces, no shell)',
  '/command mcp remove <name> — out of config.local.json and this run',
  '/command mcp tools <name> — its tools, the read-only ones marked',
  'headers and env are never taken here — they hold secrets: config set plugins.mcp.servers.<name>.headers \'{…}\'',
].join('\n');

// What a server is doing, in a few words.
export function stateText(v: ServerView, now: number): string {
  if (v.state === 'connected') return `connected · ${v.tools.length} tools`;
  if (v.state === 'disabled') return 'disabled';
  if (v.state === 'connecting') return 'connecting…';
  return `failed — ${v.reason ?? 'no answer'}${v.nextAt !== undefined ? ` · retrying in ${inSeconds(v.nextAt, now)}` : ''}`;
}

export function serverRow(v: ServerView, now: number) {
  const readOnly = v.state === 'connected' && v.readOnly ? ` · ${v.readOnly} read-only` : '';
  // The version and the extensions describe a connection that answered: a server that is
  // gone, off or still starting draws none of them, though its entry may still carry the
  // last answer's.
  const spoke = v.state === 'connected' ? `${v.protocolVersion ? ` · ${v.protocolVersion}` : ''}${extensionsSuffix(v, ' · ')}` : '';
  return {
    id: v.name,
    text: v.name,
    // The version and the extensions a connection supports ride the same ` · ` family
    // the rest of the row is built from.
    detail: `${v.transport} · ${stateText(v, now)}${readOnly}${spoke}`,
    ...(v.state === 'connected' ? { tone: 'ok' as const } : v.state === 'failed' ? { tone: 'error' as const } : {}),
  };
}

// The list as one line, for the `:` line's toast.
export const listLine = (views: ServerView[], now: number) =>
  views.length ? `${views.map((v) => `${v.name} (${v.transport}) ${stateText(v, now)}`).join(' · ')}` : 'no servers — /command mcp add <name> <url | command…>';

export function mcpCommand(manager: ServerManager, deps: { services: () => Services | undefined; now?: () => number }) {
  const now = deps.now ?? (() => Date.now());
  const names = () => manager.list().map((v) => v.name);

  const toolsPanel = (name: string) => ({
    title: `MCP · ${name} · tools`,
    empty: 'No tools — the server is not connected.',
    rows: () => {
      const v = manager.list().find((x) => x.name === name);
      if (!v) return [];
      const ro = readOnlyNames(manager, name);
      const caps = capNames(manager, name);
      return v.tools.map((t) => {
        const cap = caps.get(t.name);
        return {
          id: t.name,
          text: t.name,
          detail: `${ro.has(t.name) ? 'read-only · ' : ''}${(t.description ?? '').replace(/\s+/g, ' ').slice(0, 120)}${cap === undefined ? '' : ` · cap ${cap}`}`,
          ...(ro.has(t.name) ? { tone: 'ok' as const } : {}),
        };
      });
    },
  });

  const toggle = (name: string, on: boolean, session: boolean): string => {
    const svc = deps.services();
    if (!svc?.setConfig) throw new Error('this needs the app — config set plugins.mcp.servers.' + name + '.enabled ' + on);
    const res = svc.setConfig(`plugins.mcp.servers.${name}.enabled`, on, { session });
    if (!res.ok) throw new Error(res.error ?? 'could not save it');
    if (on) void manager.enable(name); else manager.disable(name);
    return `${name} ${on ? 'enabled — connecting' : 'disabled'}${session ? ' for this run' : ' (saved)'}`;
  };

  const panel = () => ({
    title: `MCP servers · ${manager.list().length}`,
    empty: 'No servers — /command mcp add <name> <url | command…>',
    rows: () => { const t = now(); return manager.list().map((v) => serverRow(v, t)); },
    keys: [
      { key: 'd', label: 'disable / enable', run: (id: string | null) => {
        if (!id) return '';
        const v = manager.list().find((x) => x.name === id);
        return toggle(id, v?.state === 'disabled', false);
      } },
      { key: 'r', label: 'restart', run: (id: string | null) => (id ? (manager.restart(id) ? `restarting ${id}` : `${id} is disabled — d enables it`) : '') },
      { key: 't', label: 'tools', run: (id: string | null) => (id ? toolsPanel(id) : '') },
    ],
  });

  // A refusal is said where the command ran: the chat's error line, the `:` line's toast.
  const run = (ctx: Ctx = {}, arg = ''): void => {
    try { act(ctx, arg); } catch (e) {
      const message = (e as Error).message;
      if (ctx.surface === 'chat' && ctx.error) ctx.error(`/command mcp: ${message}`); else ctx.showMessage?.(`mcp: ${message}`);
    }
  };
  const act = (ctx: Ctx, arg: string): void => {
    const chat = ctx.surface === 'chat';
    // In the chat the host puts the plugin's name in front of a note; the `:` line's
    // toast says it here. The toast is one row: a text of several lines (the help) is
    // said in the chat, opened for it, as a note.
    const say = (text: string) => {
      if (chat) { ctx.say?.(text); return; }
      const note = deps.services()?.chatNote;
      if (text.includes('\n') && note) { ctx.openChat?.(); note(text); return; }
      ctx.showMessage?.(`mcp: ${text.split('\n')[0]!}`);
    };
    const words = arg.trim().split(/\s+/).filter(Boolean);
    const session = words.includes('--session');
    const [sub, name, ...rest] = words.filter((w) => w !== '--session');
    if (!sub) {
      if (chat && ctx.openPanel) { ctx.openPanel(panel()); return; }
      const t = now();
      for (const v of manager.list()) deps.services()?.pushLog?.(`[mcp] ${v.name} (${v.transport}): ${stateText(v, t)}`);
      say(listLine(manager.list(), t));
      return;
    }
    const verb = sub.toLowerCase();
    if (verb === 'help' || !(SUBCOMMANDS as readonly string[]).includes(verb)) { say(verb === 'help' ? MCP_HELP : `no such action "${sub}"\n${MCP_HELP}`); return; }
    if (!name) throw new Error(`${verb} takes a server's name — /command mcp help`);
    if (NAMED.has(verb) && !manager.has(name)) throw new Error(`no server "${name}"${names().length ? ` — there are ${names().join(', ')}` : ''}`);
    switch (verb) {
      case 'disable': say(toggle(name, false, session)); return;
      case 'enable': say(toggle(name, true, session)); return;
      case 'restart':
        if (!manager.restart(name)) throw new Error(`${name} is disabled — /command mcp enable ${name}`);
        say(`restarting ${name}`);
        return;
      case 'tools': {
        if (chat && ctx.openPanel) { ctx.openPanel(toolsPanel(name)); return; }
        const v = manager.list().find((x) => x.name === name)!;
        const ro = readOnlyNames(manager, name);
        say(v.tools.length ? `${name} — ${v.tools.map((t) => `${t.name}${ro.has(t.name) ? ' (read-only)' : ''}`).join(', ')}` : `${name} has no tools — ${stateText(v, now())}`);
        return;
      }
      case 'add': {
        if (!NAME.test(name)) throw new Error(`a server's name is letters, digits, - and _ — "${name}" is not`);
        if (manager.has(name)) throw new Error(`"${name}" is there already — /command mcp remove ${name} first`);
        if (!rest.length) throw new Error(`add ${name} <url | command args…>`);
        const spec: ServerSpec = /^https?:\/\//i.test(rest[0]!) && rest.length === 1 ? { url: rest[0]! } : { command: rest[0]!, ...(rest.length > 1 ? { args: rest.slice(1) } : {}) };
        const svc = deps.services();
        if (!svc?.setConfig) throw new Error('this needs the app — config set plugins.mcp.servers.<name>.url …');
        const res = svc.setConfig(`plugins.mcp.servers.${name}`, spec, { session });
        if (!res.ok) throw new Error(res.error ?? 'could not save it');
        void manager.add(name, spec);
        say(`added ${name}${session ? ' for this run' : ' (saved)'} — connecting; headers and env are set with config set`);
        return;
      }
      case 'remove': {
        // A remove is of the saved entry: for this run only, a server is turned off.
        if (session) throw new Error(`remove takes no --session — /command mcp disable ${name} --session turns it off for this run`);
        const svc = deps.services();
        if (!svc?.unsetConfig) throw new Error(`this needs the app — config unset plugins.mcp.servers.${name}`);
        const wasOff = manager.list().find((v) => v.name === name)?.state === 'disabled';
        const res = svc.unsetConfig(`plugins.mcp.servers.${name}`, { session });
        if (!res.ok) throw new Error(res.error ?? 'could not remove it');
        // What is left is config.json's, which this command does not write. The unset took
        // the server's own overrides with it — a disable among them, which is put back.
        if (res.value !== undefined) {
          if (wasOff) svc.setConfig?.(`plugins.mcp.servers.${name}.enabled`, false, { session });
          throw new Error(`${name} is set in config.json — remove it there, or /command mcp disable ${name}`);
        }
        manager.remove(name);
        say(`removed ${name}`);
        return;
      }
    }
  };

  // Completion: the actions, then a server's name, then `--session` where it means something.
  const complete = (words: string[]) => {
    if (words.length === 0) return [...SUBCOMMANDS];
    const verb = words[0]!.toLowerCase();
    if (words.length === 1 && NAMED.has(verb)) { const t = now(); return manager.list().map((v) => ({ value: v.name, label: stateText(v, t) })); }
    if (words.length === 2 && (verb === 'disable' || verb === 'enable')) return ['--session'];
    return [];
  };

  return {
    ...MCP_COMMAND_META,
    minArgs: 0,
    maxArgs: -1,
    complete,
    run,
  };
}

// The cap each of a server's tools carries — the very number its def gives the host:
// the tool's own, else the server's. Read off the def, never the config a second time.
function capNames(manager: ServerManager, name: string): Map<string, number> {
  const caps = new Map<string, number>();
  const group = manager.groups().find((g) => g.id === `mcp:${name}`);
  const v = manager.list().find((x) => x.name === name);
  if (!group || !v) return caps;
  const byWire = new Map(group.tools.map((t) => [t.function.name, t.maxResultChars] as const));
  for (const t of v.tools) {
    const cap = byWire.get(toolName(name, t.name));
    if (cap !== undefined) caps.set(t.name, cap);
  }
  return caps;
}

// The names of a server's tools that run without asking, as the group marks them.
function readOnlyNames(manager: ServerManager, name: string): Set<string> {
  const group = manager.groups().find((g) => g.id === `mcp:${name}`);
  const v = manager.list().find((x) => x.name === name);
  if (!group || !v) return new Set();
  const free = new Set(group.tools.filter((t) => !t.write).map((t) => t.function.name));
  return new Set(v.tools.filter((t) => free.has(toolName(name, t.name))).map((t) => t.name));
}
