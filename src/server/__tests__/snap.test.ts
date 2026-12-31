// What the chat reads of the auto hold off the wire: `SnapData.autoHeld`
// (src/server/protocol.ts) is an optional field `snapOf` fills from the conversation's
// history, and an older brain's snapshot without it reads as not held.
import { afterEach, expect, test } from 'bun:test';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { LocalBrainClient } from '../local.ts';
import { emptyDraw, type SnapData } from '../protocol.ts';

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

test('a snapshot from an older brain, with no autoHeld field, reads as not held', () => {
  const { autoHeld: _dropped, ...older } = emptyDraw('c1');
  expect((older as SnapData).autoHeld === true).toBe(false);
  expect(emptyDraw('c1').autoHeld === true).toBe(false);
});
