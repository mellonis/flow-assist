// The chat above an ask: every ask frame the menu reads carries `above` — the owner
// conversation's drawn rows just before the question, redacted, cut, and at most five.
import { afterEach, expect, test } from 'bun:test';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel, type RecordedRequest } from '../../__tests__/helpers/scripted.ts';
import { askKey } from '../../assistant/ask.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { scheduleChild } from '../../assistant/child-schedule.ts';
import type { Conversation } from '../../assistant/conversation.ts';
import type { ChildSpec } from '../../assistant/conversation-types.ts';
import { activeSecrets, buildSecretSet, setActiveSecrets } from '../../assistant/secrets.ts';
import { LocalBrainClient } from '../local.ts';
import type { BrainEvent, RowData } from '../protocol.ts';

const brains: Brain[] = [];
const children: Conversation[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.close('exit');
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
});

// A brain on the rig's host and the in-process client the chat drives it through, over
// one fresh conversation.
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
  return { rig, brain, client, conv, id: info!.id };
}

// The scripted model's answer to a child whose prompt is `job`.
const systemOf = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const subScript = (model: ScriptedModel) => model.when((req) => JSON.stringify(req.messages).includes("The person's task: job") && (req as { stream?: boolean }).stream === true);

// A child of `conv` whose route leaves its question parked for the session to offer.
function holding(brain: Brain, conv: Conversation, spec: ChildSpec = { kind: 'subagent', label: 'maker', prompt: 'job', by: 'person' }): Conversation {
  const journalId = conv.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const r = scheduleChild(spec, 0, {
    startChild: (sp) => conv.startChild(sp, journalId),
    slots: brain.registry.children,
    showMessage: () => {},
    pushLog: () => {},
  });
  if ('refused' in r) throw new Error(`refused: ${r.refused}`);
  children.push(r.child);
  r.child.routeParentAsk = () => null;
  return r.child;
}

// Six drawn rows, in the order the chat shows them.
const sixRows = (): RowData[] => ['one', 'two', 'three', 'four', 'five', 'six'].map((content) => ({ role: 'assistant', content }));

// The ask's own page walked to its answer, so a parked question never outlives the test.
async function settle(client: LocalBrainClient, id: string): Promise<void> {
  const ask = client.snapshot().conversations.find((c) => c.id === id)?.ask;
  if (!ask?.state) return;
  const submitted = askKey(askKey(ask.state, { name: 'paste', text: 'done' }), { name: 'return' });
  await client.answerQuestion(id, submitted);
}

const askEvent = (events: BrainEvent[], body: string): Extract<BrainEvent, { type: 'ask' }> | undefined =>
  events.find((e): e is Extract<BrainEvent, { type: 'ask' }> => e.type === 'ask' && e.body === body);

test('an ask frame carries the five chat rows above it', async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id } = clientOn(model);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));
  conv.setRows(sixRows());

  void client.askUser(id, [{ question: 'which one?', options: [] }]);
  await rig.until(() => !!askEvent(events, 'which one?'), 2_000);

  // The last five rows, chronological: the oldest row of the six is the one dropped.
  const want = ['two', 'three', 'four', 'five', 'six'];
  expect(askEvent(events, 'which one?')!.above).toEqual(want);
  expect(client.snapshot().conversations[0]!.ask!.above).toEqual(want);
  await settle(client, id);
});

test('the above tail is redacted at the daemon', async () => {
  const before = activeSecrets();
  setActiveSecrets(buildSecretSet({}, { SOMETHING_TOKEN: 'aardvark-secret-value' }));
  try {
    const model = new ScriptedModel();
    const { rig, client, conv, id } = clientOn(model);
    const events: BrainEvent[] = [];
    client.events((ev) => events.push(ev));
    conv.setRows([{ role: 'user', content: 'the token aardvark-secret-value leaked' }]);

    void client.askUser(id, [{ question: 'continue?', options: [] }]);
    await rig.until(() => !!askEvent(events, 'continue?'), 2_000);

    const redacted = 'the token ‹secret SOMETHING_TOKEN› leaked';
    expect(askEvent(events, 'continue?')!.above).toEqual([redacted]);
    expect(client.snapshot().conversations[0]!.ask!.above).toEqual([redacted]);
    await settle(client, id);
  } finally {
    setActiveSecrets(before);
  }
});

test('an empty tail sends no above at all', async () => {
  const model = new ScriptedModel();
  const { rig, client, id } = clientOn(model);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));

  void client.askUser(id, [{ question: 'anything?', options: [] }]);
  await rig.until(() => !!askEvent(events, 'anything?'), 2_000);

  // Absent, never an empty list: the card draws no window over a question nobody led to.
  expect(askEvent(events, 'anything?')).not.toHaveProperty('above');
  expect(client.snapshot().conversations[0]!.ask).not.toHaveProperty('above');
  await settle(client, id);
});

test("a child ask carries its owner's tail", async () => {
  const model = new ScriptedModel();
  subScript(model).script([{ tool: 'ask_parent', args: { question: 'first?' } }], [{ text: 'done' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));

  // A real child parks its first question so the child id, rows and route are the host's.
  const child = holding(brain, conv);
  await rig.until(() => child.parentAsk !== null, 5_000);
  await client.answerAsk(id, 'first');
  await rig.until(() => child.parentAsk === null && !child.busy, 5_000);

  child.setRows(sixRows());
  void child.askParent('which one?');
  await rig.until(() => !!askEvent(events, 'which one?'), 2_000);

  // The owner is the child, and the rows are the child's own: the offered ask says it.
  const want = ['two', 'three', 'four', 'five', 'six'];
  const offered = client.snapshot().conversations.find((c) => c.id === id)!.ask!;
  expect(offered.owner).toBe(child.key);
  expect(offered.above).toEqual(want);
  expect(askEvent(events, 'which one?')!.above).toEqual(want);
  await client.answerAsk(id, 'second');

  // The watched conversation's own `ask-parent` composer reads its rows the same way —
  // one helper, so the event and the offered ask can never disagree.
  conv.setRows(sixRows());
  const identity = { askId: 'ask-owner', at: new Date().toISOString() };
  conv.emit({ type: 'ask-parent', ask: { id: identity.askId, text: 'from the owner', at: Date.now(), identity } });
  await rig.until(() => !!askEvent(events, 'from the owner'), 2_000);
  expect(askEvent(events, 'from the owner')!.above).toEqual(want);
});

test('a long row is cut to 200 with an ellipsis, and an empty row contributes nothing', async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id } = clientOn(model);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));
  const long = 'x'.repeat(250);
  conv.setRows([
    { role: 'assistant', content: long },
    { role: 'user', content: '' },
    { role: 'user', content: '   ' },
    { role: 'assistant', content: 'last line' },
  ]);

  void client.askUser(id, [{ question: 'read it?', options: [] }]);
  await rig.until(() => !!askEvent(events, 'read it?'), 2_000);

  const cut = askEvent(events, 'read it?')!.above!;
  expect(cut).toHaveLength(2);
  expect(cut[0]).toHaveLength(200);
  expect(cut[0]).toBe(`${'x'.repeat(199)}…`);
  expect(cut[1]).toBe('last line');
  await settle(client, id);
});

test('a multiline row is flattened to one line, and no entry carries a newline', async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id } = clientOn(model);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));
  conv.setRows([
    { role: 'user', content: 'line one\nline two  ' },
    { role: 'assistant', content: '  spaced\t\ttext  ' },
  ]);

  void client.askUser(id, [{ question: 'shape?', options: [] }]);
  await rig.until(() => !!askEvent(events, 'shape?'), 2_000);

  const above = askEvent(events, 'shape?')!.above!;
  expect(above).toEqual(['line one line two', 'spaced text']);
  expect(above.every((line) => !line.includes('\n') && !line.includes('\t'))).toBe(true);
  // One entry is one drawn row: the card draws five single rows, never a wrapped block.
  expect(client.snapshot().conversations[0]!.ask!.above).toEqual(above);
  await settle(client, id);
});

test('the cut never splits a surrogate pair', async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id } = clientOn(model);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));
  const emoji = '😀';
  // 198 x's put the emoji's high surrogate at UTF-16 index 198 and its low at 199 — the
  // unit slice that used to cut at 199 left a lone high surrogate, which a strict JSON
  // decoder rejects for the whole payload.
  const content = `${'x'.repeat(198)}${emoji}tail`;
  conv.setRows([{ role: 'assistant', content }]);

  void client.askUser(id, [{ question: 'glyph?', options: [] }]);
  await rig.until(() => !!askEvent(events, 'glyph?'), 2_000);

  const line = askEvent(events, 'glyph?')!.above![0]!;
  // 199 code points + `…`: the emoji is whole, never half.
  expect([...line]).toHaveLength(200);
  expect(line).toBe(`${'x'.repeat(198)}${emoji}…`);
  expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  expect(line).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  // The frame survives a JSON round trip exactly as the Swift decoder reads it.
  expect(JSON.parse(JSON.stringify({ above: [line] }))).toEqual({ above: [line] });
  await settle(client, id);
});
