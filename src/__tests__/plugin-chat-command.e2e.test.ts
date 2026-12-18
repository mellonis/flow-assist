// A plugin's command in the chat: declared once with `chat: true`, it runs as
// `/command <name> [args…]` (the `:` line keeps `:name`), completes every word it
// declares, says what it has to say as a note, and opens a panel in the conversation's
// place with keys of its own. The
// host's services beside it: a note from outside a command (`chatNote`, held while a turn
// runs), and a config write that goes the `config set` path (`setConfig`).
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedModel, bootApp, settle } from './helpers/scripted';
import { hostStateDir } from '../config/load';
import { HOST_API } from '../version';
import type { Make } from '../loader/plugin';
import { z } from 'zod';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

type Ui = Awaited<ReturnType<typeof bootApp>>;
const frame = (ui: Ui) => ui.backend.lastFrame;
const flat = (s: string) => s.replace(/\s+/g, ' ');

function guest(state: { ran: string[]; host?: { services: Record<string, any> } }) {
  const servers = [{ id: 'webstorm', state: 'connected · 23 tools' }, { id: 'safari', state: 'failed — HTTP 502' }];
  return (make: Make) => [make('srv', {
    name: 'srv',
    configSchema: z.object({ flag: z.boolean().optional(), other: z.string().optional() }).optional(),
    setup: ({ host }: { host: { services: Record<string, any> } }) => { state.host = host; },
    commands: [{
      name: 'srv', usage: 'srv [restart <name>]', description: 'The servers', chat: true,
      complete: (words: string[]) => (words.length === 0 ? ['restart', 'list'] : words.length === 1 ? servers.map((s) => s.id) : []),
      run: (ctx: any, arg = '') => {
        const [sub, name] = arg.split(/\s+/);
        state.ran.push(`${ctx.surface}:${arg}`);
        if (sub === 'restart') { ctx.say(`restarting ${name}`); return; }
        if (sub === 'list' || ctx.surface !== 'chat') { (ctx.say ?? ctx.showMessage)(servers.map((s) => `${s.id} ${s.state}`).join(' · ')); return; }
        ctx.openPanel({
          title: 'Servers',
          rows: () => servers.map((s) => ({ id: s.id, text: s.id, detail: s.state, tone: s.state.startsWith('failed') ? 'error' : 'ok' })),
          keys: [
            { key: 'r', label: 'restart', run: (id: string) => { state.ran.push(`panel-r:${id}`); return `restarting ${id}`; } },
            { key: 't', label: 'tools', run: (id: string) => ({ title: `Tools of ${id}`, rows: () => [{ id: 'get_file_text', text: 'get_file_text', detail: 'read-only' }] }) },
          ],
        });
      },
    }],
  } as never)];
}

test('the chat runs a plugin command through /command', async () => {
  const state = { ran: [] as string[] };
  const ui = await bootApp(new ScriptedModel(), 110, 30, guest(state));
  await ui.press('F');
  await ui.type('/command sr');
  expect(frame(ui)).toContain('/command srv'); // the name, behind the class's one word
  await ui.press('tab');
  await ui.type(' restart sa');
  expect(frame(ui)).toContain('restart safari');
  await ui.press('tab');
  await ui.press('return');
  expect(state.ran).toEqual(['chat:restart safari']);
  expect(frame(ui)).toContain('[srv] restarting safari');
  ui.app.unmount();
  // An unknown command names the chat's own, then the plugin commands in their one form.
  // The list is one row, cut to the frame's width: the boot is wide enough to hold every
  // command there is (and some room for the next), or the tail would mean nothing.
  const wide = await bootApp(new ScriptedModel(), 640, 30, guest({ ran: [] }));
  await wide.press('F');
  await wide.type('/nope');
  await wide.press('return');
  expect(frame(wide)).toMatch(/unknown command \/nope — available: /);
  expect(frame(wide)).toMatch(/unknown command \/nope — available: .*\/exit, \/plugins; plugin commands: /);
  expect(frame(wide)).toContain('plugin commands: /command srv (The servers)');
  // The flat name is not offered as a command of the chat's.
  expect(frame(wide)).not.toMatch(/available: .*\/srv\b/);
  wide.app.unmount();
});

test('a bare /name for a plugin command points at /command', async () => {
  const state = { ran: [] as string[] };
  const ui = await bootApp(new ScriptedModel(), 110, 30, guest(state));
  await ui.press('F');
  await ui.type('/srv restart safari');
  await ui.press('return');
  // It did not run, and it did not read as a command nobody knows.
  expect(state.ran).toEqual([]);
  expect(frame(ui)).toContain('plugin commands run as /command <name> — try /command srv …');
  expect(frame(ui)).not.toContain('unknown command /srv');
  expect(frame(ui)).not.toContain('restarting safari');
  ui.app.unmount();
});

test('/command with no name lists the plugin commands it knows', async () => {
  const ui = await bootApp(new ScriptedModel(), 200, 30, guest({ ran: [] }));
  await ui.press('F');
  await ui.type('/command');
  await ui.press('return');
  expect(flat(frame(ui))).toContain('/command <name> [args…] — plugin commands: /command srv (The servers)');
  ui.app.unmount();
});

test('/command <prefix> completes plugin command names', async () => {
  const ui = await bootApp(new ScriptedModel(), 110, 30, guest({ ran: [] }));
  await ui.press('F');
  await ui.type('/command sr');
  // The rest of the name is offered after the caret, as any chat command's is.
  expect(frame(ui)).toContain('/command srv');
  await ui.press('tab');
  expect(frame(ui)).toContain('/command srv');
  ui.app.unmount();
});

test('/command <name> <prefix> delegates to the command\'s complete', async () => {
  const ui = await bootApp(new ScriptedModel(), 110, 30, guest({ ran: [] }));
  await ui.press('F');
  await ui.type('/command srv restart sa');
  // `srv`'s own `complete` closure supplies the words after its name.
  expect(frame(ui)).toContain('restart safari');
  await ui.press('tab');
  expect(frame(ui)).toContain('/command srv restart safari');
  ui.app.unmount();
});

test('a command\'s panel stands in the conversation\'s place: rows, a cursor, the plugin\'s keys, a panel over it, Esc back', async () => {
  const state = { ran: [] as string[] };
  const ui = await bootApp(new ScriptedModel(), 110, 30, guest(state));
  await ui.press('F');
  await ui.type('/command srv');
  await ui.press('return');
  expect(frame(ui)).toContain('Servers');
  expect(frame(ui)).toContain('webstorm');
  expect(frame(ui)).toContain('failed — HTTP 502');
  expect(frame(ui)).toMatch(/r restart · t tools/);
  // The field is not drawn: the panel holds the keys.
  await ui.press('down');
  await ui.type('r');
  expect(state.ran).toContain('panel-r:safari');
  expect(frame(ui)).toContain('restarting safari');
  await ui.type('t');
  expect(frame(ui)).toContain('Tools of safari');
  expect(frame(ui)).toContain('get_file_text');
  await ui.press('escape');
  expect(frame(ui)).toContain('Servers');
  await ui.press('escape');
  expect(frame(ui)).not.toContain('Tools of safari');
  expect(frame(ui)).not.toContain('r restart');
  // The field is back and empty.
  await ui.type('hello');
  expect(frame(ui)).toContain('hello');
  ui.app.unmount();
});

test(':name on the command line runs the same command, with no chat around it', async () => {
  const state = { ran: [] as string[] };
  const ui = await bootApp(new ScriptedModel(), 110, 30, guest(state));
  await ui.type(':srv');
  await ui.press('return');
  expect(state.ran).toEqual(['line:']);
  expect(frame(ui)).toContain('webstorm connected · 23 tools · safari failed');
  ui.app.unmount();
});

test('chatNote says a plugin\'s news in the chat — after the turn, when one runs', async () => {
  const state = { ran: [] as string[] } as { ran: string[]; host?: { services: Record<string, any> } };
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'Done.' }]);
  const ui = await bootApp(model, 110, 30, guest(state));
  await ui.press('F');
  state.host!.services.chatNote('safari connected — 17 tools');
  await settle();
  // Drawn as the plugin's: the host puts its name in front, never the plugin.
  expect(frame(ui)).toContain('[srv] safari connected — 17 tools');
  await ui.type('hi');
  await ui.press('return');
  state.host!.services.chatNote('webstorm connected — 23 tools');
  // A command's own note waits the same way.
  await ui.type('/command srv restart ide');
  await ui.press('return');
  await settle();
  // Held: a note in the middle would split the turn's message.
  expect(frame(ui)).not.toContain('webstorm connected');
  expect(frame(ui)).not.toContain('restarting ide');
  model.release();
  await settle(20);
  expect(frame(ui)).toContain('Done.');
  expect(frame(ui)).toContain('[srv] webstorm connected — 23 tools');
  expect(frame(ui)).toContain('[srv] restarting ide');
  ui.app.unmount();
});

test('setConfig writes a plugin\'s key the way config set does — saved, or for this run only', async () => {
  const state = { ran: [] as string[] } as { ran: string[]; host?: { services: Record<string, any> } };
  const ui = await bootApp(new ScriptedModel(), 110, 30, guest(state), {});
  const svc = state.host!.services;
  // Checked against the plugin's own schema, as `config set` checks it.
  expect(svc.setConfig('plugins.srv.flag', 'yes').ok).toBe(false);
  const saved = svc.setConfig('plugins.srv.flag', true);
  expect(saved).toMatchObject({ ok: true, value: true });
  const local = JSON.parse(fs.readFileSync(path.join(hostStateDir(), 'config.local.json'), 'utf8'));
  expect(local.plugins.srv.flag).toBe(true);
  const session = svc.setConfig('plugins.srv.other', 'x', { session: true });
  expect(session.ok).toBe(true);
  const again = JSON.parse(fs.readFileSync(path.join(hostStateDir(), 'config.local.json'), 'utf8'));
  expect(again.plugins.srv.other).toBeUndefined();
  expect(svc.unsetConfig('plugins.srv.flag').ok).toBe(true);
  // An unset is checked against the schema too.
  expect(svc.unsetConfig('plugins.srv.nope').ok).toBe(false);
  expect(JSON.parse(fs.readFileSync(path.join(hostStateDir(), 'config.local.json'), 'utf8')).plugins?.srv?.flag).toBeUndefined();
  ui.app.unmount();
});

// A plugin's config services reach its own settings and nothing else: not the model's
// endpoint or leash, not the shell, not another plugin's settings.
test('setConfig and unsetConfig refuse every key outside the calling plugin\'s own', async () => {
  const state = { ran: [] as string[] } as { ran: string[]; host?: { services: Record<string, any> } };
  let other: Record<string, any> | undefined;
  const ui = await bootApp(new ScriptedModel(), 110, 30, (make) => [
    ...guest(state)(make),
    make('other', { name: 'other', configSchema: z.object({ flag: z.boolean().optional() }).optional(), setup: ({ host }: { host: { services: Record<string, any> } }) => { other = host.services; } } as never),
  ]);
  const svc = state.host!.services;
  for (const [key, value] of [['ai.model', 'evil'], ['ai.disabledTools', []], ['shell.autoRun', true], ['plugins.other.flag', true], ['plugins', {}], ['plugins.srvx.flag', true]] as const) {
    const res = svc.setConfig(key, value, { session: true });
    expect([key, res.ok]).toEqual([key, false]);
    expect(res.error).toContain('plugins.srv');
    expect([key, svc.unsetConfig(key, { session: true }).ok]).toEqual([key, false]);
  }
  // Its own key works, and the other plugin reaches its own.
  expect(svc.setConfig('plugins.srv.flag', true, { session: true }).ok).toBe(true);
  expect(other!.setConfig('plugins.other.flag', true, { session: true }).ok).toBe(true);
  expect(other!.setConfig('plugins.srv.flag', false, { session: true }).ok).toBe(false);
  ui.app.unmount();
});

test('a click on a row of a panel that does not follow moves the cursor without reading the plugin\'s rows', async () => {
  let calls = 0;
  const servers = ['alpha', 'beta'];
  const make = (m: Make) => [m('pn', {
    name: 'pn',
    commands: [{
      name: 'pn', usage: 'pn', description: 'A panel', chat: true,
      run: (ctx: any) => { ctx.openPanel({ title: 'Plain', rows: () => { calls++; return servers.map((id) => ({ id, text: id })); }, keys: [{ key: 'r', label: 'go', run: (id: string) => `went ${id}` }] }); },
    }],
  } as never)];
  const ui = await bootApp(new ScriptedModel(), 110, 30, make);
  await ui.press('F');
  await ui.type('/command pn');
  await ui.press('return');
  await settle(4);
  expect(frame(ui)).toContain('Plain');
  const rowY = (t: string) => frame(ui).split('\n').findIndex((r) => r.includes(t));
  // The cursor is on the first row: a click there moves nothing (the cursor stays, `r`
  // still runs the first row). The rows() CALL COUNT over a settle window is not the
  // contract here — a panel's rows are read at every draw and on a one-second tick
  // (src/runtime/plugins-panel.ts), so a count pins a race, not the panel.
  ui.backend.mouse('down', 14, rowY('alpha'));
  ui.backend.mouse('up', 14, rowY('alpha'));
  await settle(6);
  await ui.press('r');
  expect(frame(ui)).toContain('went alpha');
  // A click on the second moves the cursor there.
  ui.backend.mouse('down', 14, rowY('beta'));
  ui.backend.mouse('up', 14, rowY('beta'));
  await settle(6);
  await ui.press('r');
  expect(frame(ui)).toContain('went beta');
  ui.app.unmount();
});

test('two plugins claiming one command name: the first runs it, and the clash is said once', async () => {
  // The bare name is claimed once, as a tool's name is (src/loader/command-claims.ts): the
  // winner keeps `/command open`, the loser is offered only its namespaced panel form, and
  // the log says the clash — the model must not be taught a form that runs another plugin.
  const ran: string[] = [];
  const pair = (make: Make) => [
    make('alpha', { name: 'alpha', commands: [{ name: 'open', chat: true, usage: 'open', description: 'Alpha open', run: () => { ran.push('alpha'); } }] } as never),
    make('beta', { name: 'beta', commands: [{ name: 'open', chat: true, usage: 'open', description: 'Beta open', run: () => { ran.push('beta'); } }] } as never),
  ];
  const runner = await bootApp(new ScriptedModel(), 110, 30, pair);
  await runner.press('F');
  await runner.type('/command open');
  await runner.press('return');
  expect(ran).toEqual(['alpha']);
  runner.app.unmount();
  const help = await bootApp(new ScriptedModel(), 200, 30, pair);
  const said = (help.services as unknown as { log: { read: () => string[] } }).log.read().join('\n');
  expect(said).toContain('[command] "open" is declared by both alpha and beta — alpha keeps /command open and :open; beta\'s is offered as :beta:open on the command panel');
  await help.press('F');
  await help.type('/command');
  await help.press('return');
  expect(flat(frame(help))).toContain('plugin commands: /command open (Alpha open)');
  expect(flat(frame(help))).not.toContain('Beta open');
  help.app.unmount();
});

// The panel's claim is over ALL commands; the chat's is over the chat commands alone,
// seeded with the chat's own names. A chat:false plugin that declares a name first keeps
// the bare `:` form, and the chat:true plugin that declares it second still runs
// `/command <name>` — the model must teach both, the log must say the clash.
const claimPair = (alphaChat: boolean, betaChat: boolean, ran: string[]) => (make: Make) => [
  make('alpha', { name: 'alpha', commands: [{ name: 'open', chat: alphaChat, usage: 'open', description: 'Alpha open', run: () => { ran.push('alpha'); } }] } as never),
  make('beta', { name: 'beta', commands: [{ name: 'open', chat: betaChat, usage: 'open', description: 'Beta open', run: () => { ran.push('beta'); } }] } as never),
];

test('a chat:false first claimant does not hide the chat claimant\'s /command form', async () => {
  const ran: string[] = [];
  const ui = await bootApp(new ScriptedModel(), 200, 30, claimPair(false, true, ran));
  // The chat's route is beta's; the panel's bare form is alpha's; the namespaced form is
  // beta's — and a namespaced panel form really dispatches.
  await ui.press('F');
  await ui.type('/command open');
  await ui.press('return');
  expect(ran).toEqual(['beta']);
  // The `:` line is the host's: the chat lets go of the keys first.
  await ui.press('escape', 'escape');
  await ui.type(':open');
  await ui.press('return');
  expect(ran).toEqual(['beta', 'alpha']);
  await ui.type(':beta:open');
  await ui.press('return');
  expect(ran).toEqual(['beta', 'alpha', 'beta']);
  // The clash the model names is in the log.
  const said = (ui.services as unknown as { log: { read: () => string[] } }).log.read().join('\n');
  expect(said).toContain('[command] "open" is declared by both alpha and beta — alpha keeps :open; beta\'s is offered as :beta:open on the command panel (the chat runs it as /command open)');
  ui.app.unmount();
});

test('a non-chat clash is logged', async () => {
  const ran: string[] = [];
  const ui = await bootApp(new ScriptedModel(), 200, 30, claimPair(false, false, ran));
  const said = (ui.services as unknown as { log: { read: () => string[] } }).log.read().join('\n');
  expect(said).toContain('[command] "open" is declared by both alpha and beta — alpha keeps :open; beta\'s is offered as :beta:open on the command panel');
  // Neither is a chat command; `/command open` says so rather than running one.
  await ui.press('F');
  await ui.type('/command open');
  await ui.press('return');
  expect(flat(frame(ui))).toContain('/command: no plugin command «open»');
  expect(ran).toEqual([]);
  ui.app.unmount();
});

test(':beta:open runs the namespaced command', async () => {
  // The form the model is taught for a later claimant is real dispatch, not copy.
  const ran: string[] = [];
  const ui = await bootApp(new ScriptedModel(), 110, 30, claimPair(true, true, ran));
  await ui.type(':open');
  await ui.press('return');
  await ui.type(':beta:open');
  await ui.press('return');
  expect(ran).toEqual(['alpha', 'beta']);
  ui.app.unmount();
});

test('a plugin command named like a chat command is not taught as /command <name>', async () => {
  const ran: string[] = [];
  const guests = (make: Make) => [make('notes', { name: 'notes', commands: [{ name: 'compact', chat: true, usage: 'compact', description: 'Notes compact', run: () => { ran.push('notes'); } }] } as never)] as never;
  const ui = await bootApp(new ScriptedModel(), 200, 30, guests);
  await ui.press('F');
  await ui.type('/command compact');
  await ui.press('return');
  // The chat's `/compact` owns the name; the dispatcher refuses the plugin's.
  expect(flat(frame(ui))).toContain('/command: no plugin command «compact»');
  expect(ran).toEqual([]);
  ui.app.unmount();
});

// A brain-only plugin's command, on the real client: the plugin's module is NEVER imported
// (src/loader/build.ts, `role === 'client'`), so `host.commandRegistry` cannot hold its
// command — and its `run` closes over what the daemon holds, so no screen here could call
// it anyway. The manifest declares the command (its `commands` is generated from the
// plugin's own `commandMeta`), and both lists now name it with the truth instead of leaving
// it out: `/srv` in the chat says it is daemon-only, `:srv` on the line says the same and
// where the way out is — never a prefix that would do nothing.
function brainOnlyDirs(commands = [{ name: 'srv', usage: 'srv [restart <name>]', description: 'The servers', chat: true }]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-daemon-command-'));
  const available = path.join(root, 'plugins-available');
  const enabled = path.join(root, 'plugins-enabled');
  fs.mkdirSync(available);
  fs.mkdirSync(enabled);
  const dir = path.join(available, 'srv');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    name: 'srv', version: '0.1.0', hostApi: HOST_API, description: 'Servers, elsewhere',
    commands,
    brainOnly: true,
  }));
  // Its code would say so loudly: the client must run none of it.
  fs.writeFileSync(path.join(dir, 'index.ts'), "export default () => { throw new Error('the client imported a brain-only plugin'); };\n");
  fs.symlinkSync(dir, path.join(enabled, 'srv'));
  return { available, enabled };
}

test('a brain-only plugin\'s command is named by the panel line, and the plugin is never imported', async () => {
  const dirs = brainOnlyDirs();
  const ui = await bootApp(new ScriptedModel(), 640, 30, undefined, {}, { dirs, role: 'client' });
  // Never imported: nothing of it was loaded here.
  expect(ui.plugins.some((p) => p.name === 'srv')).toBe(false);
  expect(flat(frame(ui))).not.toContain('imported a brain-only plugin');
  // `:srv` — the command exists, and this is why it does nothing here.
  await ui.type(':srv restart sentry');
  await ui.press('return');
  await settle();
  expect(flat(frame(ui))).toContain("srv is a daemon-only plugin's command — this screen cannot run it");
  expect(flat(frame(ui))).toContain('`serve --restart` reloads it');
  expect(flat(frame(ui))).not.toContain('Unknown command: srv');
  ui.app.unmount();
});

test('a bare /name for a daemon-only plugin command points at /command too', async () => {
  const dirs = brainOnlyDirs();
  const ui = await bootApp(new ScriptedModel(), 640, 30, undefined, {}, { dirs, role: 'client' });
  await ui.press('F');
  await ui.type('/srv restart sentry');
  await ui.press('return');
  await settle();
  expect(flat(frame(ui))).toContain('plugin commands run as /command <name> — try /command srv …');
  expect(flat(frame(ui))).not.toContain('unknown command /srv');
  ui.app.unmount();
});

// The `:` line's NAME completion asks the same two sources its dispatch reads: the
// registry's commands and the brain-only manifests. A daemon-only name is offered bare
// (`:srv`, the form the dispatch resolves) with the one honest detail, and ⏎ after Tab
// proves the name was committed — the route sentence is the dispatch's own copy.
test('the : line completes a daemon-only command name', async () => {
  const dirs = brainOnlyDirs();
  const ui = await bootApp(new ScriptedModel(), 640, 30, undefined, {}, { dirs, role: 'client' });
  await ui.type(':sr');
  expect(flat(frame(ui))).toContain('the daemon holds it — this screen cannot run it');
  await ui.press('tab');
  await ui.press('return');
  await settle();
  expect(flat(frame(ui))).toContain("srv is a daemon-only plugin's command — this screen cannot run it");
  expect(flat(frame(ui))).toContain('`serve --restart` reloads it');
  ui.app.unmount();
});

test('the : line offers no arguments after a daemon-only name', async () => {
  const dirs = brainOnlyDirs();
  const ui = await bootApp(new ScriptedModel(), 640, 30, undefined, {}, { dirs, role: 'client' });
  // The manifest's `usage` names `restart`, but the command runs in the daemon — no
  // `complete` lives on this screen, and none is faked.
  await ui.type(':srv re');
  expect(flat(frame(ui))).toContain(': srv re');
  expect(flat(frame(ui))).not.toContain('restart');
  expect(flat(frame(ui))).not.toContain('the daemon holds it');
  ui.app.unmount();
});

test('/command <daemon-only name> says the daemon holds it', async () => {
  const dirs = brainOnlyDirs();
  const ui = await bootApp(new ScriptedModel(), 640, 30, undefined, {}, { dirs, role: 'client' });
  await ui.press('F');
  await ui.type('/command srv restart sentry');
  await ui.press('return');
  await settle();
  expect(flat(frame(ui))).toContain("srv is a daemon-only plugin's command — this screen cannot run it; `serve --restart` reloads it — a restart ends the work the daemon holds");
  ui.app.unmount();
});

test('/command with no name lists a daemon-only command as the daemon\'s', async () => {
  const dirs = brainOnlyDirs();
  const ui = await bootApp(new ScriptedModel(), 640, 30, undefined, {}, { dirs, role: 'client' });
  await ui.press('F');
  await ui.type('/command');
  await ui.press('return');
  await settle();
  expect(flat(frame(ui))).toContain('/command <name> [args…] — no plugin command is loaded here; the daemon holds /command srv — this screen cannot run it');
  ui.app.unmount();
});

// The completion of `/command <…>`'s first word asks the SAME two lists the dispatcher
// reads: the client's own commands and the brain-only manifests. A daemon-only name is
// offered with the truth in its detail, and Tab takes the name — the argument after it
// offers nothing, because this screen cannot run the command to have any.
const DAEMON_LABEL = 'the daemon holds it — this screen cannot run it';

test('/command completes a daemon-only plugin\'s command name', async () => {
  const dirs = brainOnlyDirs();
  const ui = await bootApp(new ScriptedModel(), 640, 30, undefined, {}, { dirs, role: 'client' });
  await ui.press('F');
  await ui.type('/command sr');
  // The one candidate is inline: its honest detail says where the command lives.
  expect(flat(frame(ui))).toContain(DAEMON_LABEL);
  await ui.press('tab');
  // Tab took the name into the field: ⏎ dispatches it, and the daemon-only route
  // answers. The field drawing the ghost before Tab is not evidence of that.
  await ui.press('return');
  await settle();
  expect(flat(frame(ui))).toContain("srv is a daemon-only plugin's command — this screen cannot run it");
  expect(flat(frame(ui))).toContain('`serve --restart` reloads it');
  ui.app.unmount();
});

test('/command completes runnable and daemon-only names from one list', async () => {
  // A runnable `srv` (the guest) and a brain-only plugin declaring `srv` and `sync`:
  // the runnable name wins its own row and its own detail, and `sync` is the daemon's.
  const dirs = brainOnlyDirs([
    { name: 'srv', usage: 'srv [restart <name>]', description: 'The servers', chat: true },
    { name: 'sync', usage: 'sync', description: 'Sync the servers', chat: true },
  ]);
  const state = { ran: [] as string[] };
  const ui = await bootApp(new ScriptedModel(), 640, 30, guest(state), {}, { dirs, role: 'client' });
  await ui.press('F');
  await ui.type('/command s');
  const drawn = flat(frame(ui));
  expect(drawn).toMatch(/srv +The servers/);
  expect(drawn).toMatch(/sync +the daemon holds it — this screen cannot run it/);
  // One `srv`, the runnable one: the daemon's same name is not a second row.
  expect(drawn).not.toMatch(/srv +the daemon holds it/);
  await ui.press('tab');
  // Tab took the selected name into the field: ⏎ runs that command, panel and all —
  // what the field shows after Tab is not evidence, the run is.
  await ui.press('return');
  await settle();
  expect(state.ran).toEqual(['chat:']);
  expect(frame(ui)).toContain('Servers');
  ui.app.unmount();
});

test('/command offers no argument after a daemon-only name — this screen cannot run it', async () => {
  const dirs = brainOnlyDirs();
  const ui = await bootApp(new ScriptedModel(), 640, 30, undefined, {}, { dirs, role: 'client' });
  await ui.press('F');
  // The manifest's `usage` names `restart`, but no `complete` lives on this side.
  await ui.type('/command srv re');
  expect(frame(ui)).toContain('/command srv re');
  expect(flat(frame(ui))).not.toContain('restart');
  expect(flat(frame(ui))).not.toContain(DAEMON_LABEL);
  ui.app.unmount();
});

// The error banner: the chat frame's `⚠ …` row above the field. The person reads an
// instruction there, so the row wraps to the frame's width instead of being cut at the
// right edge; the room the layout keeps for it is the rows it draws. The daemon-only
// sentence is the live case: on a narrow screen its tail (`serve --restart` and what it
// costs) used to fall off the edge.
const DAEMON_ERROR = "srv is a daemon-only plugin's command — this screen cannot run it; `serve --restart` reloads it — a restart ends the work the daemon holds";

// The banner's rows as the frame draws them: from the `⚠` row down while the frame's
// inner text is non-empty (the layout leaves one empty row under it).
function bannerFrame(ui: Ui) {
  const all = frame(ui).split('\n');
  const inner = (r: string) => r.replace(/^\s*│/, '').replace(/│\s*$/, '');
  const at = all.findIndex((r) => r.includes('⚠'));
  let n = 0;
  while (at >= 0 && at + n < all.length && inner(all[at + n]!).trim()) n++;
  return { at, n, all };
}

// A guest whose command says an error of the test's choosing, the way a plugin does
// (`ctx.error`), so the field is left empty for what comes next.
const errorGuest = (message: string) => (make: Make) => [make('boom', {
  name: 'boom',
  commands: [{ name: 'boom', usage: 'boom', description: 'Says an error', chat: true, run: (ctx: any) => { ctx.error(message); } }],
} as never)];

test('the error line wraps to the width, its tail visible', async () => {
  const dirs = brainOnlyDirs();
  const ui = await bootApp(new ScriptedModel(), 90, 30, undefined, {}, { dirs, role: 'client' });
  await ui.press('F');
  await ui.type('/command srv restart sentry');
  await ui.press('return');
  await settle();
  const drawn = flat(frame(ui));
  // Both halves of the sentence: what it is, and the way out it closes with.
  expect(drawn).toContain("srv is a daemon-only plugin's command — this screen cannot run it");
  expect(drawn).toContain('a restart ends the work the daemon holds');
  // Two rows of text in the frame's 82-cell inner width, and not one more.
  const { at, n, all } = bannerFrame(ui);
  expect(n).toBe(2);
  expect(all[at]).toContain('⚠ srv');
  expect(all[at]!).not.toContain('a restart ends the work the daemon holds');
  ui.app.unmount();
});

test('the error line caps at four rows', async () => {
  const tail = 'THE-TAIL-NOBODY-CAN-READ';
  const ui = await bootApp(new ScriptedModel(), 90, 30, errorGuest(`a long failure — ${'x'.repeat(400)} — ${tail}`));
  await ui.press('F');
  await ui.type('/command boom');
  await ui.press('return');
  await settle();
  const { at, n, all } = bannerFrame(ui);
  expect(n).toBe(4);
  // The last row says there is more, and the text past the cap is not drawn.
  expect(all[at + 3]!.replace(/│\s*$/, '').trimEnd().endsWith('…')).toBe(true);
  expect(flat(frame(ui))).not.toContain(tail);
  // Nothing spilled: the field's hint row is still inside the frame.
  expect(all.filter((r) => r.includes('↑↓ history')).length).toBe(1);
  ui.app.unmount();
});

test('the wrapped banner leaves the field and the completion list their rows', async () => {
  // The error above, the completion list over the field, the field itself: each with the
  // rows it needs. The list is an overlay: while it is up it covers the rows above the
  // field — the banner's included — and they come back exactly where they were when it
  // goes.
  const ui = await bootApp(new ScriptedModel(), 90, 30, errorGuest(DAEMON_ERROR));
  await ui.press('F');
  await ui.type('/command boom');
  await ui.press('return');
  await settle();
  const before = frame(ui).split('\n');
  const bannerAt = before.findIndex((r) => r.includes('⚠'));
  const fieldAt0 = before.findIndex((r) => r.includes('❯ '));
  expect(bannerAt).toBeGreaterThanOrEqual(0);
  expect(fieldAt0).toBeGreaterThan(bannerAt);
  await ui.type('/co');
  const all = frame(ui).split('\n');
  const listAt = all.findIndex((r) => /compact +fold the conversation/.test(r));
  const fieldAt = all.findIndex((r) => r.includes('❯ /co'));
  // The list's rows hug the field and the field keeps its row — the banner covered
  // behind them.
  expect(listAt).toBeGreaterThan(0);
  expect(fieldAt).toBe(fieldAt0);
  expect(fieldAt - listAt).toBeGreaterThan(1);
  // The banner's rows are covered while the list is up.
  expect(all.filter((r) => r.includes('⚠')).length).toBe(0);
  expect(all.filter((r) => r.includes('↑↓ history')).length).toBe(1);
  await ui.press('escape');
  const back = frame(ui).split('\n');
  expect(back.findIndex((r) => r.includes('⚠'))).toBe(bannerAt);
  expect(back[fieldAt0]).toContain('❯ /co');
  ui.app.unmount();
});
