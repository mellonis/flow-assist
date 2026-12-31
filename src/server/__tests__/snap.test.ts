// What the chat reads of the auto hold off the wire: `SnapData.autoHeld`
// (src/server/protocol.ts) is an optional field `snapOf` fills from the conversation's
// history, and a snapshot from an older brain, with no field, draws as not held.
import { afterEach, expect, test } from 'bun:test';
import { createElement as h } from 'react';
import { render } from '@flowtty/react';
import { TestBackend } from '@flowtty/core/testing';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { renderChatModal } from '../../views/modals.ts';
import { LocalBrainClient } from '../local.ts';

const brains: Brain[] = [];
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
});

const HELD = [{ role: 'user', content: 'load it', skill: 'mcp/webstorm/acme/x' }];

function clientOn(model: ScriptedModel) {
  const rig = conversationRig(model);
  const brain = createBrain({
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    notify: () => {},
    sessionsDir: () => rig.sessionsDir,
    canAsk: true,
    exitHook: false,
  });
  brains.push(brain);
  const client = new LocalBrainClient(brain);
  const conv = brain.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
  const [info] = client.snapshot().conversations;
  return { rig, client, conv, id: info!.id };
}

test('snapOf carries autoHeld from the conversation\'s history, in the list, the draw and the engine read', async () => {
  const { client, conv, id } = clientOn(new ScriptedModel());
  expect(client.draw(id).autoHeld).toBe(false);
  conv.api = HELD as never;
  conv.setRows((cur) => [...cur, { role: 'user', content: 'load it' }]);
  expect(client.draw(id).autoHeld).toBe(true);
  expect(client.snapshot().conversations[0]!.snap.autoHeld).toBe(true);
  expect(await client.engine(id)).toMatchObject({ autoHeld: true });
});

// The composer draws the badge off the hold it is handed: an older brain's snapshot
// carries no `autoHeld`, and the chat passes nothing — the plain `auto: writes`.
const frameOf = async (props: Record<string, unknown>): Promise<string> => {
  const backend = new TestBackend(80, 24);
  const handle = await render(h(renderChatModal, {
    width: 80, height: 24,
    theme: { chat: { userBg: undefined }, log: { bg: undefined }, base: { bg: undefined } },
    messages: [], input: '', streaming: false, autoMode: 'all',
    ...props,
  } as never), backend);
  const frame = backend.lastFrame ?? '';
  handle.unmount();
  return frame;
};

test('a snapshot from an older brain, with no autoHeld field, draws the plain badge — the held text only while held', async () => {
  const older = await frameOf({ autoHeld: undefined });
  expect(older).toContain('auto: writes');
  expect(older).not.toContain('held: mcp skill');
  const held = await frameOf({ autoHeld: true });
  expect(held).toContain('auto: writes (held: mcp skill)');
  // With shell.autoRun on, the plain badge says commands too and the held one still says held.
  const run = await frameOf({ autoHeld: false, autoRun: true });
  expect(run).toContain('auto: writes + commands');
  const runHeld = await frameOf({ autoHeld: true, autoRun: true });
  expect(runHeld).toContain('auto: writes (held: mcp skill)');
  expect(runHeld).not.toContain('writes + commands');
});
