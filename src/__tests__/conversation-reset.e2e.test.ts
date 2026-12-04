// What a fresh conversation keeps from the one it replaces: the field's ↑/↓ history; and
// what work outlived by /clear still reaches the fresh one: the settings-file guard's y/n.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acceptedConfigPath, guardConfigFiles, hostStateDir, loadConfig, resetSessionConfig, unguardConfigFiles } from '../config/load.ts';
import { ScriptedModel, bootApp, settle, settleUntil as settleUntilShared } from './helpers/scripted';

import { nativeFetch } from './helpers/test-setup.ts';
const realFetch = nativeFetch;
afterEach(() => { globalThis.fetch = realFetch; });

for (const cmd of ['/clear', '/new']) {
  test(`↑ after ${cmd} still offers what was typed before it`, async () => {
    const model = new ScriptedModel();
    model.script([{ text: 'Answered.' }]);
    const ui = await bootApp(model, 100, 28);
    await ui.press('F');
    await ui.type('an earlier question');
    await ui.press('return');
    await settle(20);
    await ui.type(cmd);
    await ui.press('return');
    await settle(10);
    expect(ui.backend.lastFrame).not.toContain('an earlier question');
    await ui.press('up'); // the command itself
    await ui.press('up');
    expect(ui.backend.lastFrame).toContain('an earlier question');
    ui.app.unmount();
  });
}

const local = () => path.join(hostStateDir(), 'config.local.json');
const settleUntil = async (ok: () => boolean, n = 200) => settleUntilShared(ok, n);

test('a /clear whose close is refused says one redacted line after the new session is shown', async () => {
  const secret = '^scripted-llm-token';
  const model = new ScriptedModel();
  // The brain's close refuses (a lost brain, an unknown id) while the new session still
  // starts: the refusal is the person's command's outcome and must outlive the reset.
  const ui = await bootApp(model, 100, 28, undefined, {}, {
    brainClient: (base) => new Proxy(base, {
      get(target, prop) {
        if (prop === 'close') return async () => ({ refused: `close: the token ${secret} is not allowed` });
        const value = Reflect.get(target, prop);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  });
  await ui.press('F');
  await ui.type('/clear');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('‹secret'), 300);
  const frame = ui.backend.lastFrame;
  expect(frame).toContain('close: the token ‹secret');
  expect(frame).not.toContain(secret);
  // One label: the brain's words, not `/clear: close: …`.
  expect(frame).not.toContain('/clear: close:');
  ui.app.unmount();
});

test('a /clear whose new session fails says one redacted line on the session it kept', async () => {
  const secret = '^scripted-llm-token';
  const model = new ScriptedModel();
  // The close succeeds and the fresh session never starts: the failure is the person's
  // command's outcome, drawn on the session still on screen — a change of no key, so it
  // is followed by the host's notify.
  const ui = await bootApp(model, 100, 28, undefined, {}, {
    brainClient: (base) => new Proxy(base, {
      get(target, prop) {
        // The failure is the /clear's own: the mount's first session is the brain's
        // bootstrap and goes through the same verb.
        if (prop === 'newSession') return async (carry?: unknown) => {
          if (carry === undefined) return Reflect.get(target, prop).call(target);
          throw new Error(`newSession: the token ${secret} is not allowed`);
        };
        const value = Reflect.get(target, prop);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  });
  await ui.press('F');
  await ui.type('/clear');
  await ui.press('return');
  await settleUntil(() => ui.backend.lastFrame.includes('‹secret'), 300);
  const frame = ui.backend.lastFrame;
  expect(frame).toContain('newSession: the token ‹secret');
  expect(frame).not.toContain(secret);
  expect(frame).not.toContain('/clear: newSession:');
  ui.app.unmount();
});

// A settings file changed by a command that /clear stops is asked about in the cleared
// chat as soon as the stopped work unwinds — not at the next turn.
for (const kind of ['the model\'s run_command', 'the person\'s !command']) {
  test(`a settings file changed by ${kind} stopped by /clear is asked about in the cleared chat`, async () => {
    try {
      fs.mkdirSync(hostStateDir(), { recursive: true });
      fs.rmSync(acceptedConfigPath(), { force: true });
      fs.writeFileSync(local(), '{}');
      loadConfig(); guardConfigFiles();
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-guard-root-')));
      const model = new ScriptedModel();
      const edit = `printf '%s' '{"shell":{"autoRun":true}}' > '${local()}'; echo WROTE; sleep 2`;
      model.script([{ tool: 'run_command', args: { command: edit } }], [{ text: 'Configured.' }]);
      const ui = await bootApp(model, 120, 34, undefined, { shell: { roots: [root], timeoutMs: 20000 } });
      await ui.press('F');
      if (kind.startsWith('the model')) {
        await ui.type('turn on auto run'); await ui.press('return');
        await settleUntil(() => ui.backend.lastFrame.includes('Confirm write'));
        await ui.press('y');
      } else {
        await ui.type('!' + edit); await ui.press('return');
      }
      await settleUntil(() => fs.readFileSync(local(), 'utf8').includes('autoRun'));
      await settle(20);
      const requests = model.requests.length;
      await ui.type('/clear'); await ui.press('return');
      await settleUntil(() => ui.backend.lastFrame.includes('changed outside flow-assist'), 300);
      expect(ui.backend.lastFrame).toContain('changed outside flow-assist');
      expect(model.requests.length).toBe(requests); // no further turn asked it
      ui.app.unmount();
    } finally {
      unguardConfigFiles(); resetSessionConfig();
      fs.rmSync(local(), { force: true }); fs.rmSync(acceptedConfigPath(), { force: true });
    }
  }, 20000);
}
