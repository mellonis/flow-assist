// The local brain client: the read/write surface the chat sits behind, in process over a
// live brain (src/server/protocol.ts). A message sent through the client runs a turn on
// the brain, what the chat draws comes back as data events, and a y/n round-trips through
// the same door.
import { afterEach, expect, test } from 'bun:test';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { LocalBrainClient } from '../local.ts';
import type { BrainEvent, RowData } from '../protocol.ts';

const brains: Brain[] = [];
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
});

// A brain on the rig's host — its scripted model, its config and services, its own
// sessions directory — and the client the chat would drive it through, over one fresh
// conversation.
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
  // The list the read side answers: the one live conversation, under its id.
  const [info] = client.snapshot().conversations;
  return { rig, brain, client, conv, id: info!.id };
}

// The rows the last `rows` event of a conversation carried, and their text.
const rowsOf = (events: BrainEvent[], id: string): RowData[] => {
  const last = events.filter((e) => e.type === 'rows' && e.id === id).at(-1);
  return last?.type === 'rows' ? last.rows : [];
};
const textOf = (rows: RowData[]): string => rows.map((r) => String(r.content ?? '')).join('\n');

test('LocalBrainClient round-trips: send runs a turn on the brain and rows arrive as data events', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the brain answers' }]);
  const { rig, client, conv, id } = clientOn(model);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));

  await client.send(id, 'hello brain');
  // The verb answers as the turn is ACCEPTED: the brain still runs it.
  expect(conv.busy).toBe(true);
  await rig.until(() => !conv.busy);

  expect(textOf(rowsOf(events, id))).toContain('hello brain');
  expect(textOf(rowsOf(events, id))).toContain('the brain answers');
  expect(events.some((e) => e.type === 'turn-end' && e.id === id && e.end.outcome === 'answer')).toBe(true);
  // The read side lists the conversation the rows belong to, and what waits in it.
  const [info] = client.snapshot().conversations;
  expect(info!.id).toBe(id);
  // Nobody has read the answer, so the picker would say it is there (`done`).
  expect(info!.status).toBe('done');
  expect(info!.queue).toEqual([]);
  expect(info!.ask).toBeNull();
});

test('a confirm ask arrives as an ask event and answerConfirm resolves it', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'echo ask-round-trip' } }], [{ text: 'not run' }]);
  const { rig, client, conv, id } = clientOn(model);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));

  await client.send(id, 'run the command');
  await rig.until(() => events.some((e) => e.type === 'ask'));
  const ask = events.find((e) => e.type === 'ask')!;
  expect(ask).toMatchObject({ type: 'ask', id, kind: 'confirm' });
  expect(ask.type === 'ask' ? ask.body : '').toContain('echo ask-round-trip');
  expect(conv.confirm).not.toBeNull();
  // The read side shows the question waiting in the conversation.
  expect(client.snapshot().conversations[0]!.ask).toMatchObject({ kind: 'confirm' });

  client.answerConfirm(id, false);
  expect(conv.confirm).toBeNull();
  await rig.until(() => !conv.busy);
  expect(conv.lastEnd?.outcome).toBe('answer');
  // The model read the declined call: the answer finished a whole turn.
  expect(model.requests).toHaveLength(2);
});
