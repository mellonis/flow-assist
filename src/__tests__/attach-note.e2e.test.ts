// The one line at the daemon's attach: when its world and the disk disagree, the start
// screen and the log say so and offer the one word that picks the plugins up
// (`src/runtime/daemon-compare.ts`'s notes, composed at the `pluginsNote` seam in
// `src/runtime/app.tsx`). Silence is the feature here: a report that matches, and a
// daemon that reports nothing at all, add no line anywhere — and a re-attach with a
// fresh report replaces or clears the line.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOST_API, FLOWTTY_VERSION } from '../version';
import type { BrainClient, DaemonReport } from '../server/protocol';
import { ScriptedModel, bootApp, settle, settleUntil } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

type Ui = Awaited<ReturnType<typeof bootApp>>;
const until = async (ui: Ui, ok: () => boolean, what: string) => {
  try { await settleUntil(ok, 400, what); }
  catch (e) { throw new Error(`${(e as Error).message}\n${ui.backend.lastFrame}`); }
};
const once = (s: string, needle: string) => s.split(needle).length - 1;

// A boot's own plugins directory: a plugins-available/ and a plugins-enabled/ of the
// test's own — this suite never reaches the person's own files.
function pluginDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-attach-note-'));
  const available = path.join(root, 'plugins-available');
  const enabled = path.join(root, 'plugins-enabled');
  fs.mkdirSync(available);
  fs.mkdirSync(enabled);
  return { available, enabled };
}
type Dirs = ReturnType<typeof pluginDirs>;

// A brain-only plugin on disk: the client half has none and loads none (the daemon is
// its loader), so the start screen's guest list stays empty and the note stands in the
// plugins' place.
function brainOnly(d: Dirs, name: string) {
  const dir = path.join(d.available, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name, version: '1.2.3', hostApi: HOST_API, flowtty: FLOWTTY_VERSION, description: `the ${name} plugin`, brainOnly: true }));
  fs.symlinkSync(dir, path.join(d.enabled, name));
}

// A test-only client whose `daemonReport()` reads a slot the test moves, so one boot
// walks through several attach answers; `stir` stands for the `subscribe` tick an
// answer lands with (src/server/client.ts calls its listeners after `applyAttached`).
function movingReport(slot: { report: DaemonReport | undefined }): { brainClient: (local: BrainClient) => BrainClient; stir: () => void } {
  const listeners = new Set<() => void>();
  const brainClient = (local: BrainClient): BrainClient => new Proxy(local, {
    get(target, key, receiver) {
      if (key === 'daemonReport') return () => slot.report;
      if (key === 'subscribe') return (fn: () => void) => {
        listeners.add(fn);
        const off = target.subscribe(fn);
        return () => { listeners.delete(fn); off(); };
      };
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as BrainClient;
  return { brainClient, stir: () => { for (const fn of [...listeners]) fn(); } };
}

// No offset in `startedAt`: read in the person's own time (as `startedHHMM` does), so the
// words hold wherever the suite runs.
const BOOT = '2026-12-05T11:43:00';
const report = (extra: Partial<DaemonReport> = {}): DaemonReport => ({ startedAt: BOOT, loaded: [], skipped: [], ...extra });
const NOTE1 = 'the daemon started 11:43 — it has not loaded 1 plugin: slothp — to pick them up ask the person to run `serve --restart` — a restart ends the work the daemon holds';
const NOTE2 = 'the daemon started 11:43 — it has not loaded 2 plugins: owlp, slothp — to pick them up ask the person to run `serve --restart` — a restart ends the work the daemon holds';
const BINARY = "the daemon's own file has changed since it started — to pick up what is on disk now, ask the person to run `serve --restart` — a restart ends the work the daemon holds";

test('a mismatching report says its piece at attach — the start screen and the log', async () => {
  const d = pluginDirs();
  brainOnly(d, 'slothp');
  const rig = movingReport({ report: report({ loaded: ['owlp'] }) });
  const ui = await bootApp(new ScriptedModel(), 320, 40, undefined, {}, { dirs: d, role: 'client', brainClient: rig.brainClient });
  await until(ui, () => ui.backend.lastFrame.includes(NOTE1), 'the attach note');
  await ui.press('L');
  expect(ui.backend.lastFrame).toContain(`[plugins] ${NOTE1}`);
  ui.app.unmount();
});

// Review Focus 2 (a matching report) and Review Focus 1 (one carrying nothing — the
// daemon's words are absent): zero new words anywhere.
test('a matching report — and one carrying no report at all — adds no line anywhere', async () => {
  const d = pluginDirs();
  brainOnly(d, 'slothp');
  const matching = movingReport({ report: report({ loaded: ['slothp', 'owlp'] }) });
  let ui = await bootApp(new ScriptedModel(), 320, 40, undefined, {}, { dirs: d, role: 'client', brainClient: matching.brainClient });
  await settle();
  expect(ui.backend.lastFrame).not.toContain('serve --restart');
  await ui.press('L');
  expect(ui.backend.lastFrame).not.toContain('serve --restart');
  expect(ui.backend.lastFrame).not.toContain('the daemon started');
  expect(ui.backend.lastFrame).not.toContain('[plugins]');
  ui.app.unmount();
  ui = await bootApp(new ScriptedModel(), 320, 40, undefined, {}, { dirs: d, role: 'client' });
  await settle();
  expect(ui.backend.lastFrame).not.toContain('serve --restart');
  await ui.press('L');
  expect(ui.backend.lastFrame).not.toContain('serve --restart');
  expect(ui.backend.lastFrame).not.toContain('the daemon started');
  expect(ui.backend.lastFrame).not.toContain('[plugins]');
  ui.app.unmount();
});

// The note follows each attach answer: a fresh report replaces the line, a matching one
// clears it, and the log keeps the record (one line per wording, silence after).
test('a fresh report replaces the line, a matching one clears it — the log keeps what it said', async () => {
  const d = pluginDirs();
  brainOnly(d, 'owlp');
  brainOnly(d, 'slothp');
  const slot = { report: report({ loaded: ['owlp'] }) as DaemonReport | undefined };
  const rig = movingReport(slot);
  const ui = await bootApp(new ScriptedModel(), 320, 40, undefined, {}, { dirs: d, role: 'client', brainClient: rig.brainClient });
  await until(ui, () => ui.backend.lastFrame.includes(NOTE1), 'the attach note');
  slot.report = report({ loaded: [] });
  rig.stir();
  await until(ui, () => ui.backend.lastFrame.includes(NOTE2), 'the line replaced');
  expect(ui.backend.lastFrame).not.toContain(NOTE1);
  slot.report = report({ loaded: ['owlp', 'slothp'] });
  rig.stir();
  await until(ui, () => !ui.backend.lastFrame.includes(NOTE2), 'the line cleared');
  await ui.press('L');
  const log = () => once(ui.backend.lastFrame, '[plugins] the daemon started');
  expect(log()).toBe(2);
  ui.app.unmount();
});

// Both sayings — a mismatch AND a changed binary file — are one note, one line; the two
// texts stand verbatim, separated by a single space.
test('a mismatch and a changed binary file compose into one line', async () => {
  const d = pluginDirs();
  brainOnly(d, 'slothp');
  const rig = movingReport({ report: report({ loaded: ['owlp'], binaryChanged: true }) });
  // Wide enough for the log's one entry — both sayings end to end, never cut.
  const ui = await bootApp(new ScriptedModel(), 640, 40, undefined, {}, { dirs: d, role: 'client', brainClient: rig.brainClient });
  await until(ui, () => ui.backend.lastFrame.includes(BINARY), 'the composed note');
  expect(ui.backend.lastFrame).toContain(`${NOTE1} ${BINARY}`);
  await ui.press('L');
  expect(ui.backend.lastFrame).toContain(`[plugins] ${NOTE1} ${BINARY}`);
  ui.app.unmount();
});

// With a guest list on screen the plugins' empty place has yielded to it — the note's
// home is gone there — but the disagreement must reach the person regardless: its own
// quiet line stands beside the list (R10). A matching report in the same state says
// nothing at all.
test('the note stands beside a drawn guest list, and a matching report says nothing there', async () => {
  const d = pluginDirs();
  brainOnly(d, 'slothp');
  const slot = { report: undefined as DaemonReport | undefined };
  const rig = movingReport(slot);
  slot.report = report({ loaded: [] });
  const ui = await bootApp(new ScriptedModel(), 320, 40, (make: any) => [make('boards', { name: 'boards', description: 'Boards and cards' })], {}, { dirs: d, role: 'client', brainClient: rig.brainClient });
  await until(ui, () => ui.backend.lastFrame.includes(NOTE1), 'the note beside the guest list');
  expect(ui.backend.lastFrame).toContain('Boards and cards');
  slot.report = report({ loaded: ['slothp'] });
  rig.stir();
  await until(ui, () => !ui.backend.lastFrame.includes('the daemon started'), 'the silence beside the guest list');
  expect(ui.backend.lastFrame).not.toContain('serve --restart');
  ui.app.unmount();
});

// A recomputation that cannot be read leaves NO note — silence beats a stale claim —
// and a note standing from an earlier answer is cleared with it (R20). The repository
// read (`site.repo.list`) is the recompute's one fallible step; a `plugins-available`
// that is a plain file of that name fails it.
test('a recompute that throws leaves no note, and clears a standing one', async () => {
  const d = pluginDirs();
  brainOnly(d, 'slothp');
  const slot = { report: report({ loaded: ['slothp'] }) as DaemonReport | undefined };
  const rig = movingReport(slot);
  const ui = await bootApp(new ScriptedModel(), 320, 40, undefined, {}, { dirs: d, role: 'client', brainClient: rig.brainClient });
  const brk = () => { fs.renameSync(d.available, `${d.available}.dir`); fs.writeFileSync(d.available, 'not a directory'); };
  const heal = () => { fs.rmSync(d.available); fs.renameSync(`${d.available}.dir`, d.available); };
  brk();
  slot.report = report({ loaded: ['owlp'] });
  rig.stir();
  await settle();
  expect(ui.backend.lastFrame).not.toContain('the daemon started');
  expect(ui.backend.lastFrame).not.toContain('serve --restart');
  // The read works again: the same disagreement would have said its piece.
  heal();
  slot.report = report({ loaded: ['owlp'] });
  rig.stir();
  await until(ui, () => ui.backend.lastFrame.includes(NOTE1), 'the attach note once the read works');
  // And a recompute that throws takes the standing note away with it.
  brk();
  slot.report = report({ loaded: [] });
  rig.stir();
  await until(ui, () => !ui.backend.lastFrame.includes('the daemon started'), 'the note cleared by a failing recompute');
  expect(ui.backend.lastFrame).not.toContain('serve --restart');
  ui.app.unmount();
});
