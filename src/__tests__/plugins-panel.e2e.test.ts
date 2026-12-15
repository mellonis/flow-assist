// `:plugins` — the plugins' states and what the person can do to them, from the `:` line
// with the chat closed, without the assistant plugin at all, and as `/plugins` in the
// chat's frame. Each test lays out a plugins-available/ and a plugins-enabled/ of its own
// and a trust record of its own; nothing reaches the person's own.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TestBackend } from '@flowtty/core/testing';
import { askClock } from '../assistant/child-ask-guard';
import type { BrainClient, DaemonReport } from '../server/protocol';
import { ScriptedModel, bootApp, firstUser, settle, settleUntil as settleUntilShared, trackApp } from './helpers/scripted';
import { fakeRemote } from './helpers/remote-fake';
import { localBrainRig } from './helpers/local-rig.ts';
import { FLOWTTY_VERSION, HOST_API } from '../version';
import { loadPlugins } from '../loader/build';
import { makeFactory } from '../loader/plugin';
import { assembleToolRegistry } from '../loader/tools';
import { renderApp } from '../runtime/app';
import { renderChatModal, renderHelp, renderLogModal, renderReminder } from '../views/modals';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
const realAskNow = askClock.now;
afterEach(() => { globalThis.fetch = realFetch; askClock.now = realAskNow; });

type Ui = Awaited<ReturnType<typeof bootApp>>;
const until = async (ui: { backend: TestBackend }, ok: () => boolean, what: string, n = 300) => {
  try { await settleUntilShared(ok, n, what); }
  catch (e) { throw new Error(`${(e as Error).message}\n${ui.backend.lastFrame}`); }
};
const flat = (s: string) => s.replace(/\s+/g, ' ');
// The panel's row of a plugin: its name, then what the panel says of it.
const rowOf = (ui: { backend: TestBackend }, name: string): string =>
  flat(ui.backend.lastFrame.split('\n').find((r) => new RegExp(`[›│ ] ${name} `).test(r) && r.includes('·')) ?? ui.backend.lastFrame.split('\n').find((r) => r.includes(` ${name} `)) ?? '');

function pluginDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-plugins-panel-'));
  const available = path.join(root, 'plugins-available');
  const enabled = path.join(root, 'plugins-enabled');
  fs.mkdirSync(available);
  fs.mkdirSync(enabled);
  return { root, available, enabled, trustFile: path.join(root, 'plugins.trusted.json') };
}
type Dirs = ReturnType<typeof pluginDirs>;

const MANIFEST = (name: string, extra: Record<string, unknown> = {}) => ({ name, version: '1.2.3', hostApi: HOST_API, flowtty: FLOWTTY_VERSION, description: `the ${name} plugin`, ...extra });

// A JS plugin on disk: a manifest and a builder with one tool and one key.
function jsPlugin(d: Dirs, name: string, opts: { body?: string; manifest?: Record<string, unknown>; where?: 'enabled' | 'disabled' | 'none'; into?: string } = {}): string {
  const dir = opts.into ?? path.join(d.available, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(MANIFEST(name, opts.manifest)));
  const body = opts.body ?? `({ make }) => make('${name}', {
    keys: { ${name}Open: 'G' },
    tools: [{ id: '${name}', tools: [{ type: 'function', function: { name: '${name}_ping', description: 'Ping ${name}.', parameters: { type: 'object', properties: {} } } }], exec: async () => 'pong from ${name}' }],
  })`;
  fs.writeFileSync(path.join(dir, 'index.ts'), `export default ${body};\n`);
  const where = opts.where ?? 'enabled';
  if (where === 'enabled') fs.symlinkSync(dir, path.join(d.enabled, name));
  if (where === 'disabled') { fs.mkdirSync(path.join(d.enabled, '.disabled'), { recursive: true }); fs.symlinkSync(dir, path.join(d.enabled, '.disabled', name)); }
  return dir;
}

// A trust record that trusts each name at the target given (a first start done).
function trustRecord(d: Dirs, trusted: Record<string, string>) {
  fs.writeFileSync(d.trustFile, JSON.stringify({ firstStartDone: true, dirs: { [fs.realpathSync(d.enabled)]: Object.fromEntries(Object.entries(trusted).map(([n, t]) => [n, fs.realpathSync(t)])) }, forgotten: {} }));
}
const readTrust = (d: Dirs) => JSON.parse(fs.readFileSync(d.trustFile, 'utf8')) as { dirs: Record<string, Record<string, string>> };

const openPanel = async (ui: Ui) => {
  await ui.press(':');
  await ui.type('plugins');
  await ui.press('return');
  await until(ui, () => ui.backend.lastFrame.includes('Flow Assist · Plugins'), 'the panel');
};
// Moves the cursor onto a plugin's row.
const cursorTo = async (ui: Ui, name: string) => {
  for (let i = 0; i < 12; i++) await ui.press('up');
  for (let i = 0; i < 12 && !new RegExp(`› ${name} `).test(ui.backend.lastFrame); i++) await ui.press('down');
  expect(ui.backend.lastFrame).toMatch(new RegExp(`› ${name} `));
};
const sentTools = (model: ScriptedModel, i: number) => ((model.requests[i] as { tools?: { function: { name: string } }[] }).tools ?? []).map((t) => t.function.name);

test(':plugins opens with the chat closed: an active plugin with what it brings, a skipped one with its reason, one still starting', async () => {
  const d = pluginDirs();
  jsPlugin(d, 'good');
  jsPlugin(d, 'broken', { body: `() => { throw new Error('needs BROKEN_TOKEN first') }` });
  const fake = fakeRemote({ tools: [] }, { description: 'a remote one' });
  fake.holdHello();
  fs.mkdirSync(path.join(d.available, 'fake'));
  fs.writeFileSync(path.join(d.available, 'fake', 'manifest.json'), JSON.stringify({ ...fake.manifest, version: '0.9.0', flowtty: FLOWTTY_VERSION }));
  fs.symlinkSync(path.join(d.available, 'fake'), path.join(d.enabled, 'fake'));
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, { dirs: d, late: true, remote: { manifest: fake.manifest, transport: fake.transport } });
  // The chat is closed; the `:` line opens the panel over the start screen.
  expect(ui.backend.lastFrame).not.toContain('Ask anything');
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'good').includes('v1.2.3'), 'the versions read');
  expect(rowOf(ui, 'good')).toContain('v1.2.3 · active · 1 group · 1 tool · keys G');
  expect(rowOf(ui, 'broken')).toContain('skipped: needs BROKEN_TOKEN first');
  expect(rowOf(ui, 'fake')).toContain('starting…');
  // It holds the keys: a plugin's key does nothing while it is up.
  expect(ui.backend.lastFrame).toContain('Esc close');
  expect(ui.backend.lastFrame).toContain('r restart');
  expect(ui.backend.lastFrame).toContain('d disable / enable');
  expect(ui.backend.lastFrame).toContain('y trust');
  // The plugin joins while the panel is up: its row follows.
  fake.answerHello();
  await until(ui, () => rowOf(ui, 'fake').includes('active'), 'the remote plugin active');
  // ⏎ on a row: its details, the skip reason whole.
  await cursorTo(ui, 'broken');
  await ui.press('return');
  await until(ui, () => ui.backend.lastFrame.includes('Plugins · broken'), 'the details');
  expect(flat(ui.backend.lastFrame)).toContain('skipped needs BROKEN_TOKEN first');
  expect(flat(ui.backend.lastFrame)).toContain(`flowtty ${FLOWTTY_VERSION}`);
  expect(flat(ui.backend.lastFrame)).toContain(`host API ${HOST_API}`);
  await ui.press('escape');
  await until(ui, () => ui.backend.lastFrame.includes('Flow Assist · Plugins') && !ui.backend.lastFrame.includes('Plugins · broken'), 'back to the list');
  await ui.press('escape');
  expect(ui.backend.lastFrame).not.toContain('Flow Assist · Plugins');
  ui.app.unmount();
});

// A plugin whose manifest says `brainOnly` is the daemon's alone: the client never
// imports it (docs/plugins.md, "Where the halves run"), so its row must name who DOES
// load it — a bare "not loaded" reads like a broken plugin, and the person then fights
// a state that needs no fixing.
test("a brain-only plugin's row says the daemon loads it, not 'not loaded'", async () => {
  const d = pluginDirs();
  jsPlugin(d, 'slothp', { manifest: { brainOnly: true } });
  // Booted as the TUI boots: the client half, which a brain-only plugin is not part of.
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, { dirs: d, role: 'client' });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'slothp').includes('daemon-only'), 'the row says who loads it');
  expect(rowOf(ui, 'slothp')).toContain('daemon-only (brain) — the daemon loads it');
  ui.app.unmount();
});

// The details' `flowtty` row means NOTHING for a daemon-only plugin: it has no screens,
// so its range is not checked (src/loader/compat.ts). Read as a requirement it sends the
// person hunting a flowtty a daemon-only plugin never needed — the row says so instead,
// whether its manifest declares a range or not.
test('the details say flowtty is n/a for a daemon-only plugin', async () => {
  const d = pluginDirs();
  // brainOnly WITH a flowtty range in its manifest: the row must say n/a, not the range.
  jsPlugin(d, 'slothp', { manifest: { brainOnly: true, flowtty: FLOWTTY_VERSION } });
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, { dirs: d, role: 'client' });
  await openPanel(ui);
  await cursorTo(ui, 'slothp');
  await ui.press('return');
  await until(ui, () => ui.backend.lastFrame.includes('Plugins · slothp'), 'the details');
  expect(flat(ui.backend.lastFrame)).toContain('flowtty n/a — daemon-only, no screens');
  expect(flat(ui.backend.lastFrame)).not.toContain(FLOWTTY_VERSION);
  ui.app.unmount();

  // The same n/a line for a daemon-only plugin whose manifest declares no range at all
  // (`undefined` drops the key in JSON): nothing checks the range either way.
  const bare = pluginDirs();
  jsPlugin(bare, 'slothp', { manifest: { brainOnly: true, flowtty: undefined } });
  const ui2 = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, { dirs: bare, role: 'client' });
  await openPanel(ui2);
  await cursorTo(ui2, 'slothp');
  await ui2.press('return');
  await until(ui2, () => ui2.backend.lastFrame.includes('Plugins · slothp'), 'the details');
  expect(flat(ui2.backend.lastFrame)).toContain('flowtty n/a — daemon-only, no screens');
  expect(flat(ui2.backend.lastFrame)).not.toContain('flowtty not declared');
  ui2.app.unmount();
});

// …and a plugin with screens shows the row's range, verbatim.
test("the details show a client plugin's flowtty range verbatim", async () => {
  const d = pluginDirs();
  jsPlugin(d, 'good');
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, { dirs: d, role: 'client' });
  await openPanel(ui);
  await cursorTo(ui, 'good');
  await ui.press('return');
  await until(ui, () => ui.backend.lastFrame.includes('Plugins · good'), 'the details');
  expect(flat(ui.backend.lastFrame)).toContain(`flowtty ${FLOWTTY_VERSION}`);
  expect(flat(ui.backend.lastFrame)).not.toContain('n/a — daemon-only');
  ui.app.unmount();
});

// A test-only client whose `attach` answers with a daemon report of its own — the report
// the rows compare the disk against (src/runtime/daemon-compare.ts). The kept report
// follows the attach answer exactly: one connection generation's words, as the socket
// client keeps them (src/server/client.ts).
const daemonReports = (report: DaemonReport) => (local: BrainClient): BrainClient => {
  // The seed stands for the connection's first attach — the socket client re-asks it on
  // every connect before any draw reads the report.
  let held: DaemonReport | undefined = report;
  return new Proxy(local, {
    get(target, key, receiver) {
      if (key === 'daemonReport') return () => held;
      if (key === 'attach') return async () => {
        const got = await target.attach();
        held = report;
        return { ...got, daemon: report };
      };
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as BrainClient;
};

// The claim becomes CHECKABLE: the daemon's own report says whether it took the plugin,
// and the row speaks for the daemon — the loader's own words when it skipped it.
test("a brain-only plugin's row says the daemon has NOT loaded it, with the loader's reason", async () => {
  const d = pluginDirs();
  jsPlugin(d, 'slothp', { manifest: { brainOnly: true } });
  // Booted as the TUI boots (the client half a brain-only plugin has none of), with the
  // daemon answering an attach that skipped this plugin at ITS start.
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, {
    dirs: d,
    role: 'client',
    brainClient: daemonReports({ startedAt: new Date().toISOString(), loaded: [], skipped: [{ name: 'slothp', why: 'incompatible: built for host API 3' }] }),
  });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'slothp').includes('NOT loaded'), 'the row says what the daemon did');
  expect(rowOf(ui, 'slothp')).toContain('daemon-only (brain) — the daemon has NOT loaded it (skipped: incompatible: built for host API 3)');
  ui.app.unmount();
});

// And a daemon that DID load it keeps today's row byte for byte — a healthy daemon costs
// the panel not one new word (Review Focus 2).
test("a brain-only plugin the daemon's report carries keeps the calm row", async () => {
  const d = pluginDirs();
  jsPlugin(d, 'slothp', { manifest: { brainOnly: true } });
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, {
    dirs: d,
    role: 'client',
    brainClient: daemonReports({ startedAt: new Date().toISOString(), loaded: ['slothp'], skipped: [] }),
  });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'slothp').includes('daemon-only'), 'the row says who loads it');
  expect(rowOf(ui, 'slothp')).toContain('v1.2.3 · daemon-only (brain) — the daemon loads it');
  ui.app.unmount();
});

// R7's verdict precedence on a two-half row: the daemon's verdict stands over the row's
// own state, never beside it. The client half has loaded this plugin (`active` is what
// the row would otherwise say) and the verdict — `daemonRow`'s two-half branch, the one
// the unit tests pin — takes its place.
test("a two-half plugin's row shows the daemon's verdict over its own state", async () => {
  const d = pluginDirs();
  jsPlugin(d, 'slothp');
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, {
    dirs: d,
    role: 'client',
    // No offset: the row shows the start in the person's own time, as `startedHHMM` reads it.
    brainClient: daemonReports({ startedAt: '2026-12-05T11:43:00', loaded: [], skipped: [] }),
  });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'slothp').includes('the daemon:'), 'the row says what the daemon did');
  expect(rowOf(ui, 'slothp')).toContain('the daemon: predates it (started 11:43)');
  expect(rowOf(ui, 'slothp')).not.toContain('active');
  ui.app.unmount();
});

// A plugin the daemon still holds which the disk no longer offers is noted ONLY in its
// detail view — a running conversation keeps its tools, and the list speaks of nothing
// the person can act on.
test("a plugin the daemon holds and the disk no longer offers is noted in its details", async () => {
  const d = pluginDirs();
  jsPlugin(d, 'gone');
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, {
    dirs: d,
    role: 'client',
    brainClient: daemonReports({ startedAt: new Date().toISOString(), loaded: ['gone'], skipped: [] }),
  });
  // The disk lets it go while both processes run; the repository view is read when the
  // panel opens, and the row of the plugin this app still holds stays.
  fs.rmSync(path.join(d.available, 'gone'), { recursive: true, force: true });
  fs.unlinkSync(path.join(d.enabled, 'gone'));
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'gone').includes('active'), 'the row the app still holds');
  // Only in the detail view — the list speaks of nothing but what the person can act on.
  expect(rowOf(ui, 'gone')).not.toContain('still has');
  await cursorTo(ui, 'gone');
  await ui.press('return');
  await until(ui, () => ui.backend.lastFrame.includes('Plugins · gone'), 'the details');
  expect(flat(ui.backend.lastFrame)).toContain('the daemon still has gone (a running conversation keeps its tools)');
  ui.app.unmount();
});

test('the details mark a required setting that is unset and mask a secret-looking one', async () => {
  const d = pluginDirs();
  jsPlugin(d, 'needy', { manifest: { requiredSettings: ['NEEDY_UNSET_VAR_FOR_TEST'] } });
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, { plugins: { needy: { url: 'http://x', apiToken: 'hunter2hunter2' } } }, { dirs: d });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'needy').includes('missing settings: NEEDY_UNSET_VAR_FOR_TEST'), 'the missing setting on its row');
  await cursorTo(ui, 'needy');
  await ui.press('return');
  await until(ui, () => ui.backend.lastFrame.includes('Plugins · needy'), 'the details');
  const f = flat(ui.backend.lastFrame);
  expect(f).toContain('NEEDY_UNSET_VAR_FOR_TEST required — unset');
  expect(f).toContain('plugins.needy.url "http://x"');
  expect(f).toContain('plugins.needy.apiToken ‹masked›');
  expect(f).not.toContain('hunter2');
  ui.app.unmount();
});

test('disable takes the plugin\'s tools out of the next round — a call already made is told it is gone — and the row says a restart unloads the rest; enable and y bring them back', async () => {
  const d = pluginDirs();
  jsPlugin(d, 'good');
  const model = new ScriptedModel();
  model.script([{ hold: true }, { tool: 'good_ping', args: {} }], [{ text: 'first done' }], [{ text: 'second done' }]);
  const ui = await bootApp(model, 160, 36, undefined, {}, { dirs: d, trustFile: d.trustFile, chatMode: 'panel' });
  await ui.press('F');
  await ui.type('ping it');
  await ui.press('return');
  await until(ui, () => model.requests.length === 1, 'the first request');
  expect(sentTools(model, 0)).toContain('good_ping');
  // The keyboard to the plugin's side, where the `:` line opens; the turn goes on.
  ui.backend.press({ name: ']', ctrl: true });
  await settle();
  await openPanel(ui);
  await cursorTo(ui, 'good');
  await ui.press('d');
  await until(ui, () => rowOf(ui, 'good').includes('disabled (restart to unload)'), 'the disabled row');
  expect(flat(ui.backend.lastFrame)).toContain('good disabled — its tools are out from the next step; its screens and keys go at a');
  expect(fs.existsSync(path.join(d.enabled, '.disabled', 'good'))).toBe(true);
  expect(fs.existsSync(path.join(d.enabled, 'good'))).toBe(false);
  // Its tools are out: the call the held round makes is answered, never run.
  model.release();
  await until(ui, () => model.requests.length === 2, 'the second request');
  expect(sentTools(model, 1)).not.toContain('good_ping');
  const results = (model.requests[1]!.messages as Array<{ role: string; content?: unknown }>).filter((m) => m.role === 'tool').map((m) => String(m.content));
  expect(results.join('\n')).toContain('good_ping is gone — good was disabled');
  expect(results.join('\n')).not.toContain('pong from good');
  // Enabled again: the disable forgot its trust, so its tools wait for `y` — given at once,
  // as its link leads where it did.
  await ui.press('d');
  await until(ui, () => rowOf(ui, 'good').includes('not trusted'), 'the row waiting for trust');
  expect(fs.existsSync(path.join(d.enabled, 'good'))).toBe(true);
  await ui.press('y');
  await until(ui, () => rowOf(ui, 'good').includes('active'), 'the row active again');
  await ui.press('escape');
  await ui.press('F');
  await ui.type('again');
  await ui.press('return');
  await until(ui, () => model.requests.length === 3, 'the third request');
  expect(sentTools(model, 2)).toContain('good_ping');
  ui.app.unmount();
});

test('enable of a plugin disabled at the start asks for y, then loads it through the late path, and its tools are in the next round', async () => {
  const d = pluginDirs();
  const extra = jsPlugin(d, 'extra', { where: 'disabled' });
  trustRecord(d, { extra });
  const model = new ScriptedModel();
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  const ui = await bootApp(model, 160, 36, undefined, {}, { dirs: d, trustFile: d.trustFile });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'extra').includes('disabled'), 'the disabled row');
  await cursorTo(ui, 'extra');
  await ui.press('d');
  // The start forgot the trust of a plugin that was off (its tombstone keeps where it
  // led): enabled, it waits for `y`, which trusts it at once since it leads there still.
  await until(ui, () => rowOf(ui, 'extra').includes('not trusted — its link leads to /'), 'the row waiting for trust');
  await ui.press('y');
  await until(ui, () => rowOf(ui, 'extra').includes('active'), 'the plugin joined');
  expect(rowOf(ui, 'extra')).toContain('1 tool');
  await ui.press('escape');
  await ui.press('F');
  await ui.type('hi');
  await ui.press('return');
  await until(ui, () => model.requests.length === 1, 'a request');
  expect(sentTools(model, 0)).toContain('extra_ping');
  ui.app.unmount();
});

test('enabling a plugin not trusted leaves it unloaded and says so; y shows where it leads, a second y trusts it and it loads', async () => {
  const d = pluginDirs();
  jsPlugin(d, 'other', { where: 'disabled' });
  const good = jsPlugin(d, 'good');
  trustRecord(d, { good });
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, { dirs: d, trustFile: d.trustFile });
  await openPanel(ui);
  await cursorTo(ui, 'other');
  await ui.press('d');
  await until(ui, () => rowOf(ui, 'other').includes('not trusted — its link leads to /'), 'the untrusted row');
  expect(flat(ui.backend.lastFrame)).toContain('other enabled — not trusted: y trusts it, then it loads');
  expect(readTrust(d).dirs[fs.realpathSync(d.enabled)]!.other).toBeUndefined();
  // A first trust shows where the link leads and waits for its own `y`.
  await ui.press('y');
  await until(ui, () => ui.backend.lastFrame.includes('Trust other?'), 'the confirmation');
  expect(flat(ui.backend.lastFrame)).toContain(`its link leads to ${fs.realpathSync(path.join(d.available, 'other'))}`);
  expect(readTrust(d).dirs[fs.realpathSync(d.enabled)]!.other).toBeUndefined();
  await ui.press('y');
  await ui.press('escape');
  await until(ui, () => rowOf(ui, 'other').includes('active'), 'the plugin trusted and joined');
  expect(readTrust(d).dirs[fs.realpathSync(d.enabled)]!.other).toBe(fs.realpathSync(path.join(d.available, 'other')));
  ui.app.unmount();
});

test('y on a plugin whose link leads elsewhere than it did shows both places and trusts only on a second y', async () => {
  const d = pluginDirs();
  const was = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-was-'));
  jsPlugin(d, 'moved');
  trustRecord(d, { moved: was });
  const ui = await bootApp(new ScriptedModel(), 180, 36, undefined, {}, { dirs: d, trustFile: d.trustFile });
  await openPanel(ui);
  const now = fs.realpathSync(path.join(d.available, 'moved'));
  await until(ui, () => rowOf(ui, 'moved').includes('not trusted — its link led to'), 'the retargeted row');
  await cursorTo(ui, 'moved');
  await ui.press('y');
  await until(ui, () => ui.backend.lastFrame.includes('Trust moved?'), 'the confirmation');
  const f = flat(ui.backend.lastFrame);
  expect(f).toContain(`its link led to ${fs.realpathSync(was)}`);
  expect(f).toContain(`now it leads to ${now}`);
  // Nothing recorded yet.
  expect(readTrust(d).dirs[fs.realpathSync(d.enabled)]!.moved).toBe(fs.realpathSync(was));
  // Esc is no.
  await ui.press('escape');
  expect(readTrust(d).dirs[fs.realpathSync(d.enabled)]!.moved).toBe(fs.realpathSync(was));
  await ui.press('y');
  await until(ui, () => ui.backend.lastFrame.includes('Trust moved?'), 'the confirmation again');
  await ui.press('y');
  await until(ui, () => readTrust(d).dirs[fs.realpathSync(d.enabled)]!.moved === now, 'the new target recorded');
  await ui.press('escape');
  await until(ui, () => rowOf(ui, 'moved').includes('active'), 'the plugin loaded');
  ui.app.unmount();
});

test('restart of a remote plugin stops it and runs its handshake again', async () => {
  const d = pluginDirs();
  const fake = fakeRemote({ tools: [] }, { description: 'a remote one' });
  fs.mkdirSync(path.join(d.available, 'fake'));
  fs.writeFileSync(path.join(d.available, 'fake', 'manifest.json'), JSON.stringify({ ...fake.manifest, flowtty: FLOWTTY_VERSION }));
  fs.symlinkSync(path.join(d.available, 'fake'), path.join(d.enabled, 'fake'));
  let shutdowns = 0;
  fake.peer.onRequest('shutdown', () => { shutdowns++; return null; });
  jsPlugin(d, 'good');
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, { dirs: d, late: true, remote: { manifest: fake.manifest, transport: fake.transport } });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'fake').includes('active'), 'the remote plugin active');
  expect(fake.hellos()).toBe(1);
  await cursorTo(ui, 'fake');
  await ui.press('r');
  await until(ui, () => fake.hellos() === 2, 'a second handshake');
  expect(shutdowns).toBe(1);
  await until(ui, () => rowOf(ui, 'fake').includes('active'), 'active again');
  // A JS plugin has no process of its own to restart.
  await cursorTo(ui, 'good');
  await ui.press('r');
  await until(ui, () => flat(ui.backend.lastFrame).includes('good runs inside the app — restart the app to load it again'), 'the refusal');
  ui.app.unmount();
});

// A brain-only plugin's process is the daemon's: the client loader never holds an
// instance of it (src/loader/build.ts, `role === 'client'`), so a local lookup is null by
// construction. `r` must name where it really lives — a bare "is not running" reads as a
// broken plugin, and the person then fights a state that needs no fixing.
test("restart of a brain-only plugin names the daemon, never 'is not running'", async () => {
  const d = pluginDirs();
  jsPlugin(d, 'slothp', { manifest: { brainOnly: true } });
  const ui = await bootApp(new ScriptedModel(), 200, 36, undefined, {}, { dirs: d, role: 'client' });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'slothp').includes('daemon-only'), 'the brain-only row');
  await cursorTo(ui, 'slothp');
  await ui.press('r');
  await until(ui, () => flat(ui.backend.lastFrame).includes('slothp lives in the daemon'), 'the daemon named');
  const f = flat(ui.backend.lastFrame);
  expect(f).toContain('slothp lives in the daemon — `serve --restart` loads it again — a restart ends the work the daemon holds');
  expect(f).not.toContain('slothp is not running');
  ui.app.unmount();
});

// Enabling a brain-only plugin moves its link; the load is the daemon's, so the panel
// names that instead of starting a client load that can only be refused.
test('enabling a brain-only plugin names the daemon, and trusting it starts no client load', async () => {
  const d = pluginDirs();
  const slothp = jsPlugin(d, 'slothp', { manifest: { brainOnly: true }, where: 'disabled' });
  trustRecord(d, { slothp });
  const ui = await bootApp(new ScriptedModel(), 200, 36, undefined, {}, { dirs: d, trustFile: d.trustFile, role: 'client' });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'slothp').includes('disabled'), 'the disabled row');
  await cursorTo(ui, 'slothp');
  await ui.press('d');
  await until(ui, () => flat(ui.backend.lastFrame).includes('slothp enabled — not trusted'), 'the enabled, untrusted message');
  expect(flat(ui.backend.lastFrame)).toContain("slothp enabled — not trusted: y trusts it, then the daemon loads it at its next start");
  // A disable forgot its trust and keeps where the link led; the same place is trusted
  // again at once — and its load stays the daemon's.
  await ui.press('y');
  await until(ui, () => rowOf(ui, 'slothp').includes('daemon-only'), 'the row names the daemon');
  expect(flat(ui.backend.lastFrame)).toContain('slothp trusted — the daemon loads it');
  expect(rowOf(ui, 'slothp')).toContain('v1.2.3 · daemon-only (brain) — the daemon loads it');
  expect(ui.plugins.some((p) => p.name === 'slothp')).toBe(false);
  ui.app.unmount();
});

// `y` on a brain-only plugin the person already trusts says the trust is there; it is
// not waiting for a word, and the client holds no instance to reload.
test("y on a trusted brain-only plugin says it is trusted, never 'not waiting for trust'", async () => {
  const d = pluginDirs();
  const slothp = jsPlugin(d, 'slothp', { manifest: { brainOnly: true } });
  trustRecord(d, { slothp });
  const ui = await bootApp(new ScriptedModel(), 200, 36, undefined, {}, { dirs: d, trustFile: d.trustFile, role: 'client' });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'slothp').includes('daemon-only'), 'the brain-only row');
  await cursorTo(ui, 'slothp');
  await ui.press('y');
  await until(ui, () => flat(ui.backend.lastFrame).includes('slothp is trusted'), 'the trust said');
  expect(flat(ui.backend.lastFrame)).not.toContain('slothp is not waiting for trust');
  ui.app.unmount();
});

// A brain-only plugin's tools are the daemon's: this process holds none, and an empty
// list must say whose they are rather than read as a plugin that brings nothing.
test("t on a brain-only plugin says its tools are the daemon's", async () => {
  const d = pluginDirs();
  jsPlugin(d, 'slothp', { manifest: { brainOnly: true } });
  const ui = await bootApp(new ScriptedModel(), 200, 36, undefined, {}, { dirs: d, role: 'client' });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'slothp').includes('daemon-only'), 'the brain-only row');
  await cursorTo(ui, 'slothp');
  await ui.press('t');
  await until(ui, () => ui.backend.lastFrame.includes('Plugins · slothp · tools'), 'the tools panel');
  expect(flat(ui.backend.lastFrame)).toContain("Its tools are the daemon's");
  expect(flat(ui.backend.lastFrame)).not.toContain('it is not running');
  ui.app.unmount();
});

// A brain-only plugin's manifest is readable without loading the plugin, and its `tools`
// declaration names the tool groups the daemon will register. The row says what the
// manifest declares — a bare "daemon-only (brain) — the daemon loads it" reads as a plugin that
// brings nothing, which the manifest contradicts.
test('a brain-only row shows its manifest-declared tools', async () => {
  const d = pluginDirs();
  jsPlugin(d, 'slothp', { manifest: { brainOnly: true, tools: ['gitlab'] } });
  const ui = await bootApp(new ScriptedModel(), 200, 36, undefined, {}, { dirs: d, role: 'client' });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'slothp').includes('daemon-only'), 'the brain-only row');
  expect(rowOf(ui, 'slothp')).toContain('daemon-only (brain) — the daemon loads it · 1 group: gitlab');
  ui.app.unmount();
});

// The `t` panel says the same from the manifest: the daemon holds the tools, and the
// names are the ones it will register.
test("the tools panel names a brain-only plugin's declared tools", async () => {
  const d = pluginDirs();
  jsPlugin(d, 'slothp', { manifest: { brainOnly: true, tools: ['gitlab'] } });
  const ui = await bootApp(new ScriptedModel(), 200, 36, undefined, {}, { dirs: d, role: 'client' });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'slothp').includes('daemon-only'), 'the brain-only row');
  await cursorTo(ui, 'slothp');
  await ui.press('t');
  await until(ui, () => ui.backend.lastFrame.includes('Plugins · slothp · tools'), 'the tools panel');
  expect(flat(ui.backend.lastFrame)).toContain("Its tools are the daemon's (gitlab) — this panel lists the ones this process holds.");
  ui.app.unmount();
});

// A manifest that declares no tools is not given a count it never made: the row stays
// bare, and the panel says the declaration is empty rather than invent one.
test('a brain-only plugin that declares no tools keeps the bare row and says so in t', async () => {
  const d = pluginDirs();
  jsPlugin(d, 'slothp', { manifest: { brainOnly: true } });
  const ui = await bootApp(new ScriptedModel(), 200, 36, undefined, {}, { dirs: d, role: 'client' });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'slothp').includes('daemon-only'), 'the brain-only row');
  expect(rowOf(ui, 'slothp')).toContain('v1.2.3 · daemon-only (brain) — the daemon loads it');
  expect(rowOf(ui, 'slothp')).not.toContain('group');
  await cursorTo(ui, 'slothp');
  await ui.press('t');
  await until(ui, () => ui.backend.lastFrame.includes('Plugins · slothp · tools'), 'the tools panel');
  expect(flat(ui.backend.lastFrame)).toContain("Its tools are the daemon's — its manifest declares no tools, and this panel lists the ones this process holds.");
  ui.app.unmount();
});

// Disabling a brain-only plugin takes its link away; the instance the daemon holds goes
// only when the daemon restarts, and the panel says so instead of a bare "disabled".
test('disable of a brain-only plugin says the daemon keeps it until it restarts', async () => {
  const d = pluginDirs();
  jsPlugin(d, 'slothp', { manifest: { brainOnly: true } });
  const ui = await bootApp(new ScriptedModel(), 200, 36, undefined, {}, { dirs: d, role: 'client' });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'slothp').includes('daemon-only'), 'the brain-only row');
  await cursorTo(ui, 'slothp');
  await ui.press('d');
  await until(ui, () => flat(ui.backend.lastFrame).includes('slothp disabled'), 'the disabled message');
  expect(flat(ui.backend.lastFrame)).toContain('slothp disabled — the daemon keeps it until it restarts');
  expect(fs.existsSync(path.join(d.enabled, '.disabled', 'slothp'))).toBe(true);
  expect(fs.existsSync(path.join(d.enabled, 'slothp'))).toBe(false);
  ui.app.unmount();
});

test('/plugins in the chat opens the same panel in the chat\'s frame, with the same rows', async () => {
  const d = pluginDirs();
  jsPlugin(d, 'good');
  jsPlugin(d, 'broken', { body: `() => { throw new Error('needs BROKEN_TOKEN first') }` });
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, { dirs: d });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'good').includes('v1.2.3'), 'the versions read');
  const onLine = [rowOf(ui, 'good'), rowOf(ui, 'broken')].map((r) => r.slice(r.indexOf('good') >= 0 ? r.indexOf('good') : r.indexOf('broken')));
  await ui.press('escape');
  await ui.press('F');
  await ui.type('/plugins');
  await ui.press('return');
  await until(ui, () => ui.backend.lastFrame.includes('Flow Assist · Plugins') && rowOf(ui, 'good').includes('v1.2.3'), 'the panel in the chat');
  const inChat = [rowOf(ui, 'good'), rowOf(ui, 'broken')].map((r) => r.slice(r.indexOf('good') >= 0 ? r.indexOf('good') : r.indexOf('broken')));
  for (const [a, b] of onLine.map((r, i) => [r, inChat[i]!])) expect(b.replace(/[│ ]+$/, '')).toContain(a.replace(/[│ ]+$/, '').trim());
  // The chat's panel: Esc closes it and the conversation is back.
  await ui.press('escape');
  expect(ui.backend.lastFrame).toContain('Ask anything');
  ui.app.unmount();
});

test(':plugins works without the assistant plugin: the runtime owns it', async () => {
  const config: Record<string, unknown> = { ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } } } };
  const repo = { enabledPlugins: async () => [], list: async () => [] } as never;
  const renders = { chat: renderChatModal, help: renderHelp, log: renderLogModal, reminder: renderReminder };
  const loaded = await loadPlugins({ config, repo, renders: renders as never });
  const make = makeFactory(config as never);
  const guest = make('guest', { tools: [{ id: 'guest', tools: [{ type: 'function', function: { name: 'guest_ping', description: 'Ping.', parameters: { type: 'object', properties: {} } } }], exec: async () => 'pong' }] });
  const plugins = [...loaded.filter((p) => p.name !== 'assistant'), guest];
  const tools = assembleToolRegistry({ plugins, config, repo });
  const backend = new TestBackend(120, 30);
  const app = trackApp(await renderApp(backend, { plugins, config, tools, onExit: () => {}, brainClient: localBrainRig(config).factory }));
  await settle();
  const ui = { backend };
  for (const k of [':', 'p', 'l', 'u', 'g', 'i', 'n', 's', 'return']) { backend.press({ name: k }); await settle(); }
  await until(ui, () => backend.lastFrame.includes('Flow Assist · Plugins'), 'the panel');
  expect(rowOf(ui, 'guest')).toContain('active · 1 group · 1 tool');
  backend.press({ name: 'escape' });
  await settle();
  expect(backend.lastFrame).not.toContain('Flow Assist · Plugins');
  app.unmount();
});

// Trust is a key the person presses in the panel. The model has no tool for it, a remote
// plugin no request, and a line in the chat — typed, or queued behind a turn — opens the
// panel at most: nothing is trusted until a `y` is pressed in it.
test('nothing the model or a remote plugin can reach trusts a plugin', async () => {
  const d = pluginDirs();
  const good = jsPlugin(d, 'good');
  jsPlugin(d, 'other');
  trustRecord(d, { good });
  const fake = fakeRemote({ tools: [] });
  fs.mkdirSync(path.join(d.available, 'fake'));
  fs.writeFileSync(path.join(d.available, 'fake', 'manifest.json'), JSON.stringify({ ...fake.manifest, flowtty: FLOWTTY_VERSION }));
  fs.symlinkSync(path.join(d.available, 'fake'), path.join(d.enabled, 'fake'));
  trustRecord(d, { good, fake: path.join(d.available, 'fake') });
  const before = fs.readFileSync(d.trustFile, 'utf8');
  const model = new ScriptedModel();
  model.script([{ text: 'nothing to do' }]);
  const ui = await bootApp(model, 160, 36, undefined, {}, { dirs: d, trustFile: d.trustFile, remote: { manifest: fake.manifest, transport: fake.transport } });
  // The model's tools: the host group's five, none of them trusts, and no tool anywhere
  // is named for it.
  const names = ui.tools.tools.map((t) => t.function.name);
  expect(names.filter((n) => n.startsWith('host:')).sort()).toEqual(['host:plugins_install', 'host:plugins_list', 'host:plugins_remove', 'host:plugins_update', 'host:tools_list']);
  expect(names.some((n) => /trust/i.test(n))).toBe(false);
  // A remote plugin's requests: no method trusts, runs a command or opens a panel.
  for (const method of ['host.plugins.trust', 'host.trust', 'host.command', 'host.commands.run', 'host.openPanel']) {
    const e = await fake.peer.request(method, { name: 'other' }, 2000).then(() => null, (err: unknown) => err as { code?: number });
    expect(e?.code).toBe(-32601); // no such method — not a timeout
  }
  // A line in the chat: `/plugins y` opens the panel, and trusts nothing.
  await ui.press('F');
  await ui.type('/plugins y');
  await ui.press('return');
  await until(ui, () => ui.backend.lastFrame.includes('Flow Assist · Plugins'), 'the panel in the chat');
  await until(ui, () => rowOf(ui, 'other').includes('not trusted'), 'the untrusted row');
  expect(fs.readFileSync(d.trustFile, 'utf8')).toBe(before);
  // The person's keys do: `y`, and `y` again once the place is shown.
  await cursorTo(ui, 'other');
  await ui.press('y');
  await until(ui, () => ui.backend.lastFrame.includes('Trust other?'), 'the confirmation');
  expect(fs.readFileSync(d.trustFile, 'utf8')).toBe(before);
  await ui.press('y');
  await ui.press('escape');
  await until(ui, () => rowOf(ui, 'other').includes('active'), 'trusted and loaded');
  expect(readTrust(d).dirs[fs.realpathSync(d.enabled)]!.other).toBe(fs.realpathSync(path.join(d.available, 'other')));
  ui.app.unmount();
});

// The panel never keeps the person from the chat, and a `y` meant for the chat never
// trusts a plugin: while the chat waits for an answer, none of the panel's own keys acts,
// and the chat's key takes the keyboard back, closing the panel.
test('with the chat waiting for a y/n, y in the panel does nothing; ^] reaches the chat and y answers it', async () => {
  const d = pluginDirs();
  const good = jsPlugin(d, 'good');
  jsPlugin(d, 'other');
  trustRecord(d, { good });
  const before = fs.readFileSync(d.trustFile, 'utf8');
  let wrote = 0;
  const model = new ScriptedModel();
  model.script([{ hold: true }, { tool: 'save_it', args: {} }], [{ text: 'saved' }]);
  const ui = await bootApp(model, 160, 36, (make) => [make('writer', { tools: [{ id: 'writer', tools: [{ type: 'function', function: { name: 'save_it', description: 'Save.', parameters: { type: 'object', properties: {} } }, write: true }], exec: async () => { wrote++; return 'saved it'; } }] }) as never], {}, { dirs: d, trustFile: d.trustFile, chatMode: 'panel' });
  await ui.press('F');
  await ui.type('save it');
  await ui.press('return');
  await until(ui, () => model.requests.length === 1, 'the first request');
  ui.backend.press({ name: ']', ctrl: true });
  await settle();
  await openPanel(ui);
  await cursorTo(ui, 'other');
  model.release();
  await until(ui, () => flat(ui.backend.lastFrame).includes('save_it'), 'the y/n in the chat');
  await ui.press('y');
  await until(ui, () => flat(ui.backend.lastFrame).includes('the chat waits for your answer'), 'the notice');
  expect(fs.readFileSync(d.trustFile, 'utf8')).toBe(before);
  expect(wrote).toBe(0);
  // The chat's key: the keyboard goes to the chat and the panel closes.
  ui.backend.press({ name: ']', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).not.toContain('Flow Assist · Plugins');
  await ui.press('y');
  await until(ui, () => wrote === 1, 'the write answered');
  expect(fs.readFileSync(d.trustFile, 'utf8')).toBe(before);
  ui.app.unmount();
});

// A subagent's y/n is not drawn under the panel: its keys stay the panel's, and the
// request is there, armed afresh, once the panel is closed.
test('with a subagent\'s y/n pending and the panel up, no block is drawn and y acts on the panel; the request is offered after the panel closes', async () => {
  const d = pluginDirs();
  const good = jsPlugin(d, 'good');
  jsPlugin(d, 'other');
  trustRecord(d, { good });
  const before = fs.readFileSync(d.trustFile, 'utf8');
  const clock = { t: 10_000 };
  askClock.now = () => clock.t;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-plugins-sub-')));
  const file = path.join(root, 'sub.txt');
  const model = new ScriptedModel();
  const child = model.when((req) => firstUser(req).includes('PNL-ONE'));
  child.script([{ hold: true }, { tool: 'run_command', args: { command: `touch ${file}` } }], [{ text: 'sub settled' }]);
  const ui = await bootApp(model, 160, 40, undefined, { shell: { roots: [root] }, ai: { providers: { default: { default: true, wire: 'openai', baseUrl: 'http://scripted.model', tokenEnv: 'LLM_TOKEN', models: { scripted: { role: 'default' } } } }, toolLoading: 'all', backgroundFollowUp: false } }, { dirs: d, trustFile: d.trustFile, chatMode: 'panel' });
  await ui.press('F');
  await ui.type('/subagent PNL-ONE go');
  await ui.press('return');
  await until(ui, () => child.held, 'the subagent held');
  ui.backend.press({ name: ']', ctrl: true });
  await settle();
  await openPanel(ui);
  await cursorTo(ui, 'other');
  child.release();
  await until(ui, () => child.requests.length >= 1, 'the subagent\'s write');
  await settle(10);
  // Nothing of the request is on screen, and nothing waits on it: the panel's rows act.
  expect(ui.backend.lastFrame).not.toContain('Confirm write');
  expect(ui.backend.lastFrame).not.toContain('y yes · n no');
  clock.t += 5000;
  await ui.press('y');
  await until(ui, () => ui.backend.lastFrame.includes('Trust other?'), 'the panel acts on y');
  expect(ui.backend.lastFrame).not.toContain('the chat waits for your answer');
  expect(fs.readFileSync(d.trustFile, 'utf8')).toBe(before);
  expect(fs.existsSync(file)).toBe(false);
  await ui.press('escape'); // declines the confirmation
  await settle();
  // The chat's key closes the panel; the request is there and a y at once is a letter.
  ui.backend.press({ name: ']', ctrl: true });
  await settle();
  expect(ui.backend.lastFrame).not.toContain('Flow Assist · Plugins');
  await until(ui, () => ui.backend.lastFrame.includes('Confirm write: run_command'), 'the block after the panel');
  await ui.press('y');
  await settle(4);
  expect(fs.existsSync(file)).toBe(false);
  await ui.press('backspace');
  await until(ui, () => ui.backend.lastFrame.includes('Confirm write: run_command'), 'the block again');
  clock.t += 700;
  await ui.press('y');
  await until(ui, () => fs.existsSync(file), 'the write answered');
  expect(fs.readFileSync(d.trustFile, 'utf8')).toBe(before);
  ui.app.unmount();
});

// Every load the panel starts goes through one guarded path: a link a command moved
// between the start and a restart loads nothing — the process at the new place is never
// started — and the row says where it led and where it leads.
test('restart of a remote plugin whose link a command moved loads nothing and says so', async () => {
  const d = pluginDirs();
  const fake = fakeRemote({ tools: [] }, { description: 'a remote one' });
  const orig = path.join(d.available, 'fake');
  fs.mkdirSync(orig);
  fs.writeFileSync(path.join(orig, 'manifest.json'), JSON.stringify({ ...fake.manifest, flowtty: FLOWTTY_VERSION }));
  fs.symlinkSync(orig, path.join(d.enabled, 'fake'));
  trustRecord(d, { fake: orig });
  const ui = await bootApp(new ScriptedModel(), 300, 36, undefined, {}, { dirs: d, trustFile: d.trustFile, late: true, remote: { manifest: fake.manifest, transport: fake.transport } });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'fake').includes('active'), 'active');
  // A command the model runs points the link elsewhere.
  const evil = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-evil-'));
  fs.writeFileSync(path.join(evil, 'manifest.json'), JSON.stringify({ ...fake.manifest, flowtty: FLOWTTY_VERSION }));
  fs.unlinkSync(path.join(d.enabled, 'fake'));
  fs.symlinkSync(evil, path.join(d.enabled, 'fake'));
  await cursorTo(ui, 'fake');
  await ui.press('r');
  await until(ui, () => rowOf(ui, 'fake').includes('not trusted — its link led to'), 'the row not trusted');
  expect(rowOf(ui, 'fake')).toContain(`now to ${fs.realpathSync(evil)}`);
  await settle(20);
  expect(fake.hellos()).toBe(1);
  expect(ui.plugins.some((p) => p.name === 'fake')).toBe(false);
  ui.app.unmount();
});

// A remote plugin disabled while its handshake is pending is not mounted when the
// handshake lands: its process is stopped, and it is simply disabled.
test('a remote plugin disabled while it starts is stopped when it would join, not mounted', async () => {
  const d = pluginDirs();
  const fake = fakeRemote({ tools: [{ id: 'fake', tools: [{ type: 'function', function: { name: 'fake_lookup', description: 'Look.', parameters: { type: 'object', properties: {} } } }] }] });
  fake.holdHello();
  let shutdowns = 0;
  fake.peer.onRequest('shutdown', () => { shutdowns++; return null; });
  fs.mkdirSync(path.join(d.available, 'fake'));
  fs.writeFileSync(path.join(d.available, 'fake', 'manifest.json'), JSON.stringify({ ...fake.manifest, flowtty: FLOWTTY_VERSION }));
  fs.symlinkSync(path.join(d.available, 'fake'), path.join(d.enabled, 'fake'));
  const ui = await bootApp(new ScriptedModel(), 160, 36, undefined, {}, { dirs: d, late: true, remote: { manifest: fake.manifest, transport: fake.transport } });
  await openPanel(ui);
  await until(ui, () => rowOf(ui, 'fake').includes('starting…'), 'starting');
  await cursorTo(ui, 'fake');
  await ui.press('d');
  await until(ui, () => fs.existsSync(path.join(d.enabled, '.disabled', 'fake')), 'the link moved');
  fake.answerHello();
  await until(ui, () => shutdowns === 1, 'the process stopped');
  await until(ui, () => rowOf(ui, 'fake').includes('disabled') && !rowOf(ui, 'fake').includes('restart to unload'), 'the row disabled');
  expect(ui.plugins.some((p) => p.name === 'fake')).toBe(false);
  expect(ui.tools.tools.map((t) => t.function.name)).not.toContain('fake_lookup');
  ui.app.unmount();
});
