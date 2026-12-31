// The local brain client: the read/write surface the chat sits behind, in process over a
// live brain (src/server/protocol.ts). A message sent through the client runs a turn on
// the brain, what the chat draws comes back as data events, and a y/n round-trips through
// the same door.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { png } from '../../__tests__/helpers/image-fixtures.ts';
import { homeIn } from '../../__tests__/helpers/session-files.ts';
import { ScriptedModel, type RecordedRequest } from '../../__tests__/helpers/scripted.ts';
import { askKey } from '../../assistant/ask.ts';
import { ReactionPolicy } from '../../assistant/agent-rules.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { scheduleChild } from '../../assistant/child-schedule.ts';
import type { Conversation } from '../../assistant/conversation.ts';
import type { ChildSpec } from '../../assistant/conversation-types.ts';
import type { Make } from '../../loader/plugin.ts';
import { acquireLock, journalPath, projectHome, releaseLock } from '../../assistant/sessions.ts';
import { LocalBrainClient, servicesForBrain } from '../local.ts';
import { activeSecrets, buildSecretSet, setActiveSecrets } from '../../assistant/secrets.ts';
import { WATCH_ROWS_BYTES, WATCH_ROWS_MAX, type BrainEvent, type RowData, type StartChildSpec, type WriteOutcome } from '../protocol.ts';

const brains: Brain[] = [];
const children: Conversation[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.close('exit');
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
});

// A brain on the rig's host — its scripted model, its config and services, its own
// sessions directory — and the client the chat would drive it through, over one fresh
// conversation.
function clientOn(model: ScriptedModel, opts: Parameters<typeof conversationRig>[1] = {}) {
  const rig = conversationRig(model, opts);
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

// The scripted model's answer to the subagent the held child starts: the child's prompt is
// its system, as the ask-parent tests route theirs.
const systemOf = (req: RecordedRequest): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const subScript = (model: ScriptedModel) =>
  model.when((req) => JSON.stringify(req.messages).includes("The person's task: job") && (req as { stream?: boolean }).stream === true);

// A child of `conv` whose question stays parked, as a route that settles it later leaves
// it: the session offers the ask with the child's label as its path.
function holding(brain: Brain, conv: Conversation, spec: ChildSpec = { kind: 'subagent', label: 'maker', prompt: 'job', by: 'person' }, delayMs = 0): Conversation {
  const journalId = conv.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const r = scheduleChild(spec, delayMs, {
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

// The tool results a request carried, without the `OK: ` the loop puts in front of one.
const resultsOf = (req: RecordedRequest | undefined): string[] =>
  (req?.messages ?? []).filter((m) => m.role === 'tool').map((m) => String(m.content).replace(/^OK: /, ''));

test('a conversation named by its client still names its session id for the list', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'named by the brain' }]);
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
  // The client's own name for the conversation, as a daemon-side start pins it; the
  // session's id is the brain's and only the list carries it.
  client.start('desk');
  expect(client.snapshot().conversations[0]!.id).toBe('desk');
  await client.send('desk', 'the question');
  const conv = brain.registry.live()[0]!;
  await rig.until(() => !!conv.sessionId && !conv.busy);
  const info = client.snapshot().conversations[0]!;
  expect(info.id).toBe('desk');
  expect(info.sessionId).toBe(conv.sessionId);
  expect((await client.sessions()).map((r) => r.id)).toContain(info.sessionId!);
});

// An in-process brain loads its plugins in this very process: there is no daemon whose
// load is worth reporting, and `daemonReport()` answers `undefined` — silence is honest
// where the surfaces in use are the tools' own.
test('the in-process door reports no daemon of its own', async () => {
  const model = new ScriptedModel();
  const { client } = clientOn(model);
  expect(client.daemonReport()).toBeUndefined();
  const got = await client.attach();
  expect(got.daemon).toBeUndefined();
  expect(client.daemonReport()).toBeUndefined();
});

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

test('mark read turns a done session idle and leaves its outcome alone', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the answer to read' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  await client.send(id, 'hello brain');
  await rig.until(() => !conv.busy);

  // The answer nobody has shown reads `done`, and the answer it carries is what the read
  // mark must leave alone.
  expect(client.snapshot().conversations[0]!.status).toBe('done');
  const answeredAt = conv.answeredAt;
  const messages = conv.messages;
  const answer = conv.lastAnswer();

  // A client that has read the end marks the session read: the picker's `done` moves to
  // `idle` and the answer, its time and the transcript stay as they were.
  expect(await client.markRead(id)).toEqual({ ok: true });
  expect(client.snapshot().conversations[0]!.status).toBe('idle');
  expect(brain.registry.statusOf(conv.sessionId)).toBe('idle');
  expect(conv.answeredAt).toBe(answeredAt);
  expect(conv.messages).toBe(messages);
  expect(conv.lastAnswer()).toBe(answer);

  // The session file says so too: seen past answered, and the answer's own time untouched.
  await rig.until(() => {
    const saved = rig.sessionFile(conv.sessionId);
    return !!saved && !!saved.seenAt && saved.seenAt >= (saved.answeredAt ?? '') && saved.answeredAt === answeredAt;
  }, 5_000);
  const saved = rig.sessionFile(conv.sessionId)!;
  expect(saved.answeredAt).toBe(answeredAt);
  expect((saved.messages as Array<{ role?: string; content?: unknown }>).some((m) => m.role === 'assistant' && m.content === answer)).toBe(true);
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

  await client.answerConfirm(id, false);
  expect(conv.confirm).toBeNull();
  await rig.until(() => !conv.busy);
  expect(conv.lastEnd?.outcome).toBe('answer');
  // The model read the declined call: the answer finished a whole turn.
  expect(model.requests).toHaveLength(2);
});

test('an ask carries its identity: a wrong askId is stale and the one it names answers the same ask', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'ask_user', args: { questions: [{ question: 'which one?', options: [{ label: 'alpha' }, { label: 'beta' }] }] } }],
    [{ text: 'beta it is' }],
  );
  const { rig, client, conv, id } = clientOn(model);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));

  await client.send(id, 'ask me');
  await rig.until(() => !!client.snapshot().conversations[0]?.ask, 5_000);
  const ask = client.snapshot().conversations[0]!.ask!;
  expect(ask).toMatchObject({ kind: 'question', identity: { askId: expect.any(String), at: expect.any(String) } });
  // The event says the same identity the read side does: a client that caught only one of
  // them can present the ask back.
  const event = events.find((e): e is Extract<BrainEvent, { type: 'ask' }> => e.type === 'ask' && e.kind === 'question')!;
  expect(event.identity).toEqual(ask.identity);

  const submitted = askKey(ask.state!, { name: '2' });
  // An askId that is not the waiting ask settles nothing, and the ask stays.
  expect(await client.answerQuestion(id, submitted, { askId: 'ask-not-this-one' })).toEqual({ ok: 'stale' });
  expect(client.snapshot().conversations[0]!.ask?.identity?.askId).toBe(ask.identity!.askId);
  // The id the ask carries answers it; first submit wins, and the second is stale.
  expect(await client.answerQuestion(id, submitted, { askId: ask.identity!.askId })).toEqual({ ok: 'applied' });
  expect(await client.answerQuestion(id, submitted, { askId: ask.identity!.askId })).toEqual({ ok: 'stale' });
  await rig.until(() => !conv.busy, 5_000);
  const result = (model.requests[1]!.messages as { role: string; content?: string }[]).find((m) => m.role === 'tool');
  expect(String(result?.content)).toContain('beta');
});

test('a y/n carries its identity too: a stale askId leaves it waiting and one mark settles it', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'run_command', args: { command: 'echo once-for-ask-id' } }], [{ text: 'done' }]);
  const { rig, client, conv, id } = clientOn(model);

  await client.send(id, 'run it');
  await rig.until(() => !!client.snapshot().conversations[0]?.ask, 5_000);
  const ask = client.snapshot().conversations[0]!.ask!;
  expect(ask).toMatchObject({ kind: 'confirm', identity: { askId: expect.any(String), at: expect.any(String) } });

  expect(await client.answerConfirm(id, true, { askId: 'ask-not-this-one' })).toEqual({ ok: 'stale' });
  expect(conv.confirm).not.toBeNull();
  // One ask, one mark: the id it carries settles it, and a second answer is stale.
  expect(await client.answerConfirm(id, true, { askId: ask.identity!.askId })).toEqual({ ok: 'applied' });
  expect(await client.answerConfirm(id, true, { askId: ask.identity!.askId })).toEqual({ ok: 'stale' });
  await rig.until(() => !conv.busy, 5_000);
  expect(model.requests).toHaveLength(2);
});

test('askUser parks a question with its identity and resolves when the ask is answered', async () => {
  const model = new ScriptedModel();
  const { rig, client, id } = clientOn(model);

  const asked = client.askUser(id, [{ question: 'your own words?', options: [] }]);
  await rig.until(() => !!client.snapshot().conversations[0]?.ask, 5_000);
  const ask = client.snapshot().conversations[0]!.ask!;
  expect(ask).toMatchObject({ kind: 'question', identity: { askId: expect.any(String) } });

  const submitted = askKey(askKey(ask.state!, { name: 'paste', text: 'mine' }), { name: 'return' });
  expect(await client.answerQuestion(id, submitted, { askId: ask.identity!.askId })).toEqual({ ok: 'applied' });
  const done = await asked;
  expect(done.done).toBe(true);
  expect(done.answers[0]?.other).toBe('mine');
});

test("the askUser door is the person's: a rule never answers what the TUI asks", async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id } = clientOn(model);
  // The run carries a question rule; the verb the TUI's `/subagent` prompt uses is the
  // person speaking, so the rule's words never fill in the parameter.
  conv.reaction = new ReactionPolicy([{ match: { kind: 'question' }, do: { answer: 'deploy' } }]);

  const asked = client.askUser(id, [{ question: 'Value for «target»', options: [] }]);
  await rig.until(() => !!client.snapshot().conversations[0]?.ask, 5_000);
  const ask = client.snapshot().conversations[0]!.ask!;
  expect(ask).toMatchObject({ kind: 'question' });

  const submitted = askKey(askKey(ask.state!, { name: 'paste', text: 'staging' }), { name: 'return' });
  expect(await client.answerQuestion(id, submitted, { askId: ask.identity!.askId })).toEqual({ ok: 'applied' });
  const done = await asked;
  expect(done.rule).toBeUndefined();
  expect(done.answers[0]?.other).toBe('staging');
});

test('askUser refuses while a question waits: the first ask keeps its promise', async () => {
  const model = new ScriptedModel();
  const { rig, client, id } = clientOn(model);

  const first = client.askUser(id, [{ question: 'first?', options: [] }]);
  await rig.until(() => !!client.snapshot().conversations[0]?.ask, 5_000);
  // The ask slot holds one question: a second one is refused in the verb's own words and
  // parks nothing — the first asker's promise is the one that must survive.
  const second = await Promise.race([
    client.askUser(id, [{ question: 'second?', options: [] }]).then(() => 'parked', (e: Error) => e.message),
    new Promise<string>((r) => setTimeout(() => r('still waiting'), 1_000)),
  ]);
  expect(second).toBe('askUser: a question is already waiting for its answer');
  const ask = client.snapshot().conversations[0]!.ask!;
  expect(ask.body).toBe('first?');

  const submitted = askKey(askKey(ask.state!, { name: 'paste', text: 'mine' }), { name: 'return' });
  expect(await client.answerQuestion(id, submitted, { askId: ask.identity!.askId })).toEqual({ ok: 'applied' });
  const done = await first;
  expect(done.answers[0]?.other).toBe('mine');
});

test('one name for one ask: the ask event, the parent ask and its identity all say the same id', async () => {
  const model = new ScriptedModel();
  subScript(model).script([{ tool: 'ask_parent', args: { question: 'which one?' } }], [{ text: 'done' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));
  const child = holding(brain, conv);
  await rig.until(() => child.parentAsk !== null, 5_000);
  await rig.until(() => events.some((e) => e.type === 'ask' && e.kind === 'user'), 2_000);

  // One ask, one name and one clock: what the events carry, what the parent ask shows and
  // what the identity holds are all the same id — never a second family beside it.
  const ask = child.parentAsk!;
  expect(ask.id).toBe(ask.identity!.askId);
  expect(ask.at).toBe(Date.parse(ask.identity!.at));
  const said = events.find((e): e is Extract<BrainEvent, { type: 'ask' }> => e.type === 'ask' && e.kind === 'user')!;
  expect(said.identity?.askId).toBe(ask.identity!.askId);

  // The answer verbs name that same id: a wrong one is stale, the named one applies.
  expect(await client.answerAsk(id, 'not this one', { askId: 'ask-not-this-one' })).toEqual({ ok: 'stale' });
  await client.answerAsk(id, 'the blue one', { askId: ask.identity!.askId });
  await rig.until(() => child.parentAsk === null, 5_000);
  await rig.until(() => model.requests.some((r) => resultsOf(r).some((t) => t.includes('the blue one'))), 5_000);
});

test('a child’s tree move and parked question invalidate the cached snapshot and reach the client', async () => {
  const model = new ScriptedModel();
  subScript(model).script([{ tool: 'ask_parent', args: { question: 'which one?' } }], [{ text: 'done' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  // A snapshot read while the session is alone: this is what a stale cache would keep.
  const before = client.snapshot();
  expect(before.conversations[0]!.tree).toEqual([]);
  expect(before.conversations[0]!.status).toBe('idle');
  let told = 0;
  client.subscribe(() => told++);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));

  const child = holding(brain, conv);
  await rig.until(() => child.parentAsk !== null, 5_000);
  // The ask is heard as it is parked, with the child's words.
  await rig.until(() => events.some((e) => e.type === 'ask' && e.id === id && e.kind === 'user' && e.body === 'which one?'), 2_000);
  // The subscription was told, the cached list was dropped, and the fresh read carries
  // the child's tree and the wait (a session with a waiting child reads `waiting`).
  expect(told).toBeGreaterThan(0);
  const now = client.snapshot();
  expect(now).not.toBe(before);
  const info = now.conversations.find((c) => c.id === id)!;
  expect(info.status).toBe('waiting');
  // The wire's read side and the registry's own `statusOf` are one clause table: a session
  // the registry holds by its id reads exactly as the list draws it.
  expect(brain.registry.statusOf(conv.sessionId)).toBe(info.status);
  expect(info.ask).toMatchObject({ kind: 'user', body: 'which one?', path: ['maker'] });
  expect(info.tree).toMatchObject([{ label: 'maker', status: 'asks', asks: true }]);

  // A conversation joining the brain is read-side news too, even though `create`/`fresh`
  // never call the registry's own notify.
  told = 0;
  brain.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
  await rig.until(() => told > 0, 500);
  expect(client.snapshot().conversations).toHaveLength(2);
});

test('a child’s parked question and y/n are answered through the client by its offered path', async () => {
  const model = new ScriptedModel();
  subScript(model).script([{ tool: 'ask_parent', args: { question: 'which one?' } }], [{ text: 'done' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  const child = holding(brain, conv);
  await rig.until(() => child.parentAsk !== null, 5_000);

  // The snapshot names the child as the ask's owner; the client's verb walks that path.
  expect(client.snapshot().conversations.find((c) => c.id === id)!.ask).toMatchObject({ kind: 'user', body: 'which one?', path: ['maker'] });
  await client.answerAsk(id, 'the blue one');
  await rig.until(() => child.parentAsk === null, 5_000);
  await rig.until(() => model.requests.some((r) => resultsOf(r).some((t) => t.includes('the blue one'))), 5_000);
  // The child is between turns now; a y/n parked there is offered by the session and the
  // same client id answers it at its owner.
  await rig.until(() => !child.busy, 5_000);
  const seen: { answered: boolean | null } = { answered: null };
  const request = { name: 'run_command', args: 'echo hi', at: Date.now() };
  child.confirm = { name: 'run_command', args: 'echo hi', resolve: (ok) => { seen.answered = ok; } };
  child.drawConfirm(request);
  child.emit({ type: 'confirm', request });
  expect(client.snapshot().conversations.find((c) => c.id === id)!.ask).toMatchObject({ kind: 'confirm', path: ['maker'] });

  await client.answerConfirm(id, false);
  expect(seen.answered).toBe(false);
  expect(child.confirm).toBeNull();
});

test('a send to the id a closed conversation held starts a fresh conversation and runs its turn', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the first one answers' }], [{ text: 'from the fresh one' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  await client.send(id, 'hello');
  await rig.until(() => !conv.busy);

  // The conversation the id was born to dies: a client's id is only a name, and the name
  // is free again.
  conv.close('exit');
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));
  client.start(id);
  await client.send(id, 'again');

  // The re-pinned conversation runs its turn and reports under the same name — never a
  // send into the closed one, which answers nothing back and would wait forever.
  await rig.until(() => events.some((e) => e.type === 'turn-end' && e.id === id), 5_000);
  expect(textOf(rowsOf(events, id))).toContain('from the fresh one');
  const live = brain.registry.live().filter((c) => !c.closed);
  expect(live).toHaveLength(1);
  expect(live[0]).not.toBe(conv);
  expect(model.requests).toHaveLength(2);
});

test('resolve never names a closed conversation a registry still lists', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'from the fresh one' }]);
  const { rig, brain, client, conv } = clientOn(model);
  // The state the resolver must survive: a registry that answers `live()` with a closed
  // conversation still listed beside the live ones — a closed object is dead, whatever a
  // registry happens to hold.
  const registry = brain.registry as unknown as { live: () => Conversation[] };
  const realLive = registry.live;
  const name = conv.key;
  conv.close('exit');
  registry.live = () => [conv, ...realLive.call(brain.registry).filter((c) => c !== conv)];

  client.start(name);
  const fresh = brain.registry.live().find((c) => !c.closed && c !== conv)!;
  await client.send(name, 'hello');

  // The re-pinned conversation is the one that runs — never the closed one, whose turn
  // nothing hears and whose answer would go nowhere.
  expect(fresh.busy).toBe(true);
  expect(conv.busy).toBe(false);
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));
  await rig.until(() => !fresh.busy, 5_000);
  expect(textOf(rowsOf(events, name))).toContain('from the fresh one');
});

test('the brain’s services send its toasts and the registry’s failed park to the stream, and a chat log line only to the log', () => {
  const said: string[] = [];
  const logged: string[] = [];
  const toasts: string[] = [];
  const host: Record<string, unknown> = {
    live: 'inherited',
    showMessage: (t: string) => said.push(`msg:${t}`),
    alert: (t: string, body?: string) => said.push(`alert:${t}:${body ?? ''}`),
    pushLog: (line: string) => logged.push(line),
  };
  const view = servicesForBrain(host, (t) => toasts.push(t));
  const call = (name: string, ...args: unknown[]) => (view[name] as (...a: unknown[]) => void)(...args);

  call('showMessage', 'saved');
  call('alert', 'flow-assist', 'the body');
  call('pushLog', '[chat] a message → 3 chars');
  call('pushLog', 'registry.park: s1: the disk is full');

  // The host's own channels still ran — the view is the host's object as its prototype.
  expect(said).toEqual(['msg:saved', 'alert:flow-assist:the body']);
  expect(logged).toEqual(['[chat] a message → 3 chars', 'registry.park: s1: the disk is full']);
  expect(view.live).toBe('inherited');
  // Only the toasts and the plan's one log line reached the client; the chat log did not.
  expect(toasts).toEqual(['saved', 'the body', 'registry.park: s1: the disk is full']);
});

// A local (non-wire) client has no socket's own redaction: the toast leaves the brain
// through this door, so the secret is taken out HERE, before any listener draws it.
test('a secret-shaped toast reaches a local listener redacted', () => {
  const before = activeSecrets();
  setActiveSecrets(buildSecretSet({}, { SOMETHING_TOKEN: 'aardvark-secret-value' }));
  try {
    const toasts: string[] = [];
    const view = servicesForBrain({}, (t) => toasts.push(t));
    (view.showMessage as (t: string) => void)('the token aardvark-secret-value leaked');
    (view.alert as (t: string, body?: string) => void)('flow-assist', 'again aardvark-secret-value');
    expect(toasts).toEqual(['the token ‹secret SOMETHING_TOKEN› leaked', 'again ‹secret SOMETHING_TOKEN›']);
  } finally {
    setActiveSecrets(before);
  }
});

// The transcript replay a late client hears is guarded as a live event is: a listener's
// throw is its own, never the caller's and never the rest of the stream's.
test('a throwing listener does not break the rows a late client replays', () => {
  const model = new ScriptedModel();
  const { client, conv } = clientOn(model);
  conv.setRows((cur) => [...cur, { role: 'user', content: 'a row the late client missed' }]);
  const heard: BrainEvent[] = [];
  expect(() => client.events(() => { throw new Error('a listener is nobody’s failure'); })).not.toThrow();
  client.events((ev) => heard.push(ev));
  expect(heard.length).toBeGreaterThan(0);
});

test('a node-scoped step settles the wait it names, and a second submit is stale', async () => {
  const model = new ScriptedModel();
  subScript(model).script([{ tool: 'ask_parent', args: { question: 'which one?' } }], [{ text: 'done' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  const child = holding(brain, conv);
  await rig.until(() => child.parentAsk !== null, 5_000);

  // The ask the read side names carries the node whose wait it is and the wizard to step —
  // what a scoped answer (the chat's watch) settles.
  const info = client.snapshot().conversations.find((c) => c.id === id)!;
  expect(info.ask!.owner).toBe(child.key);
  const state = info.ask!.state!;
  expect(state.questions[0]?.question).toBe('which one?');
  const submitted = askKey(askKey(state, { name: 'paste', text: 'the other one' }), { name: 'return' });
  expect(submitted.done).toBe(true);
  // The child's ask carries its identity, and another id settles nothing.
  expect(info.ask!.identity).toMatchObject({ askId: expect.any(String), at: expect.any(String) });
  expect(await client.stepParentAsk(id, submitted, { node: child.key, askId: 'ask-not-this-one' })).toEqual({ ok: 'stale' });
  expect(child.parentAsk).not.toBeNull();

  expect(await client.stepParentAsk(id, submitted, { node: child.key })).toEqual({ ok: 'applied' });
  await rig.until(() => model.requests.some((r) => resultsOf(r).some((t) => t.includes('The person answered: the other one'))), 5_000);
  // First submit wins: the wait it settled is gone, and a second submit settles nothing.
  expect(await client.stepParentAsk(id, submitted, { node: child.key })).toEqual({ ok: 'stale' });
  // A scope nothing waits in is stale too — never a silent no-op.
  expect(await client.answerConfirm(id, true, { node: 'a-node-that-is-not-there' })).toEqual({ ok: 'stale' });
});

test('a screen stands while nothing in it moves: another conversation’s work touches only its own', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the brain answers' }], [{ text: 'the other one' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  // The screen of a conversation nothing names is one object too.
  expect(client.draw('nothing-here')).toBe(client.draw('nothing-here'));

  const first = client.draw(id);
  expect(client.draw(id)).toBe(first);
  // Its transcript is the conversation's own list — never a copy the rows' memo would
  // re-key — until the conversation replaces it.
  expect(first.messages).toBe(conv.getSnapshot().messages as readonly unknown[] as typeof first.messages);

  // Another conversation's work moves its own screen and nobody else's — not even when
  // one joins the list beside it.
  const other = brain.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
  expect(client.draw(id)).toBe(first);
  void client.send(other.key, 'carry on there');
  await rig.until(() => other.busy, 2_000);
  expect(client.draw(id)).toBe(first);
  await rig.until(() => !other.busy, 5_000);

  await client.send(id, 'hello brain');
  await rig.until(() => !conv.busy);
  const after = client.draw(id);
  expect(after).not.toBe(first);
  expect(after.messages).toBe(conv.getSnapshot().messages as readonly unknown[] as typeof after.messages);
  expect(client.draw(id)).toBe(after);
}, 15_000);

test('every local verb names itself when it names no conversation', () => {
  const model = new ScriptedModel();
  const { client } = clientOn(model);
  const refusal = (run: () => unknown): string => {
    try { run(); return 'did not throw'; } catch (e) { return e instanceof Error ? e.message : String(e); }
  };
  const request = { title: 'skill «demo»', line: '/skill demo', hint: 'the person may load it' };

  // An empty id is refused before any lookup, in the verb's own name — never
  // `no live conversation ` with a trailing space.
  expect(refusal(() => client.send('', 'hello'))).toBe('send: an id is required');
  expect(refusal(() => client.stop('', 'Esc'))).toBe('stop: an id is required');
  expect(refusal(() => client.enqueue('', 'next'))).toBe('enqueue: an id is required');
  expect(refusal(() => client.askConfirm('', request))).toBe('askConfirm: an id is required');
  expect(refusal(() => client.askUser('', []))).toBe('askUser: an id is required');
  // A named conversation no live one holds says so, naming the verb as well.
  expect(refusal(() => client.stop('nothing-here', 'Esc'))).toBe('stop: no live conversation nothing-here');
  expect(refusal(() => client.enqueue('nothing-here', 'next'))).toBe('enqueue: no live conversation nothing-here');
  expect(refusal(() => client.askConfirm('nothing-here', request))).toBe('askConfirm: no live conversation nothing-here');
  expect(refusal(() => client.askUser('nothing-here', []))).toBe('askUser: no live conversation nothing-here');
});

test('a dismissal settles a y/n as nobody consented — whatever the key said', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'kept' }]);
  const { rig, client, conv, id } = clientOn(model);
  const settled: Array<boolean | null> = [];
  void client.askConfirm(id, { title: 'skill «demo»', line: '/skill demo', hint: 'the person may load it' }, 'skill').then((ok) => settled.push(ok));
  await rig.until(() => conv.confirm !== null, 2_000);
  expect(conv.confirm?.name).toBe('skill');

  // A dismissal arrives with `y` still on the key: the promise the flow waits on resolves
  // nobody's consent (null), never true.
  expect(await client.answerConfirm(id, true, { by: 'dismiss' })).toEqual({ ok: 'applied' });
  await rig.until(() => settled.length > 0, 2_000);
  expect(settled[0]).toBeNull();
  // First submit wins here as well: the wait is gone.
  expect(await client.answerConfirm(id, true)).toEqual({ ok: 'stale' });
  await rig.until(() => !conv.busy);
});

// The text a request carried as the person's own message: the last `user` message, framed
// or not.
const lastUser = (req: RecordedRequest | undefined): string => {
  const m = [...(req?.messages ?? [])].reverse().find((x) => x.role === 'user');
  return typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '');
};

test('resume an idle session: the text runs as the person\'s own turn', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the resumed answer' }]);
  const { rig, client, conv, id } = clientOn(model);

  expect(await client.resume(id, 'carry on from outside')).toEqual({ ok: true });
  await rig.until(() => !conv.busy);

  // The model reads the person's own words, and the screen draws them as the person's.
  expect(lastUser(model.requests[0])).toBe('carry on from outside');
  expect(conv.messages.some((m) => m.role === 'user' && m.content === 'carry on from outside')).toBe(true);
  // The journal says which origin wrote: one note row, never a fake turn.
  const notes = rig.journal(conv.sessionId).filter((e) => e.role === 'note' && String(e.text).includes('asked to resume from outside'));
  expect(notes).toHaveLength(1);
  expect(String(notes[0]!.text)).toContain('origin: person');
  expect(String(notes[0]!.text)).not.toContain('queued');
});

test('resume a working session: the text queues and follows the run (plan-queue policy)', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the first answer' }, { hold: true }], [{ text: 'the queued answer' }]);
  const { rig, client, conv, id } = clientOn(model);

  await client.send(id, 'begin');
  await rig.until(() => conv.busy && model.held, 5_000);
  expect(await client.resume(id, 'the follow-up')).toEqual({ ok: true });

  // A working session takes the text into the person's queue; no second turn starts now.
  expect(conv.queue.map((q) => q.text)).toEqual(['the follow-up']);
  expect(model.requests).toHaveLength(1);

  model.release();
  await rig.until(() => model.requests.length === 2, 10_000);
  await rig.until(() => !conv.busy);
  expect(lastUser(model.requests[1])).toContain('the follow-up');
  const notes = rig.journal(conv.sessionId).filter((e) => e.role === 'note' && String(e.text).includes('asked to resume from outside'));
  expect(notes).toHaveLength(1);
  // The note says what actually happened: the request is queued, not run yet.
  expect(String(notes[0]!.text)).toContain('queued');
});

test('resume a closed session: an honest refusal, nothing half-started, no journal row', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the answer before the close' }]);
  const { rig, client, conv, id } = clientOn(model);
  await client.send(id, 'begin');
  await rig.until(() => !conv.busy);
  conv.close('park');
  const journalBefore = rig.journal(conv.sessionId).length;

  const refused = await client.resume(id, 'anyone home?');
  expect('refused' in refused).toBe(true);
  const why = String((refused as { refused: string }).refused);
  expect(why).toContain('resume: no live conversation');
  expect(why).toContain(id);
  // Nothing was started, nothing reached the model, and no note claims a write.
  expect(model.requests).toHaveLength(1);
  expect(rig.journal(conv.sessionId)).toHaveLength(journalBefore);
  expect(rig.journal(conv.sessionId).some((e) => e.role === 'note' && String(e.text).includes('resume'))).toBe(false);
});

test('post lands as framed plugin data and never as the person\'s words', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'read the data' }]);
  const { rig, client, conv, id } = clientOn(model);

  expect(await client.post(id, 'outside data, not the person')).toEqual({ ok: true });
  await rig.until(() => !conv.busy);

  // The model reads it inside the plugin frame — data, not the person's message.
  const sent = lastUser(model.requests[0]);
  expect(sent).toContain('[A message from a plugin');
  expect(sent).toContain('<plugin-message');
  expect(sent).toContain('outside data, not the person');
  expect(sent).not.toBe('outside data, not the person');
  // The screen keeps it on a background row, never on the person's.
  expect(conv.messages.some((m) => m.role === 'bg' && m.content === 'outside data, not the person')).toBe(true);
  expect(conv.messages.some((m) => m.role === 'user' && m.content === 'outside data, not the person')).toBe(false);
  // The journal names the origin that wrote, once.
  const notes = rig.journal(conv.sessionId).filter((e) => e.role === 'note' && String(e.text).includes('posted from outside'));
  expect(notes).toHaveLength(1);
  expect(String(notes[0]!.text)).toContain('origin: plugin');
});

test('post a working session waits for its end and never enters the running turn', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the first answer' }, { hold: true }], [{ text: 'read the data' }]);
  const { rig, client, conv, id } = clientOn(model);

  await client.send(id, 'begin');
  await rig.until(() => conv.busy && model.held, 5_000);
  expect(await client.post(id, 'outside while working')).toEqual({ ok: true });

  // It waits outside the running turn: the open request never carries the data.
  expect(model.requests).toHaveLength(1);
  expect(lastUser(model.requests[0])).not.toContain('outside while working');

  model.release();
  await rig.until(() => model.requests.length === 2, 10_000);
  // The follow-up turn reads it framed as a plugin's message, never as the person's.
  const sent = lastUser(model.requests[1]);
  expect(sent).toContain('[A message from a plugin');
  expect(sent).toContain('<plugin-message');
  expect(sent).toContain('outside while working');
  await rig.until(() => !conv.busy);
});

test('post a closed session: an honest refusal, no row of any kind', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the answer before the close' }]);
  const { rig, client, conv, id } = clientOn(model);
  await client.send(id, 'begin');
  await rig.until(() => !conv.busy);
  conv.close('park');
  const journalBefore = rig.journal(conv.sessionId).length;

  const refused = await client.post(id, 'outside after close');
  expect('refused' in refused).toBe(true);
  const why = String((refused as { refused: string }).refused);
  expect(why).toContain('post: no live conversation');
  expect(why).toContain(id);
  expect(model.requests).toHaveLength(1);
  expect(rig.journal(conv.sessionId)).toHaveLength(journalBefore);
  expect(rig.journal(conv.sessionId).some((e) => e.role === 'note' && String(e.text).includes('posted'))).toBe(false);
});

test('resume and post name a session, never another kind of conversation', async () => {
  const model = new ScriptedModel();
  const { brain, client } = clientOn(model);
  const others = [
    brain.registry.fresh({ kind: 'task', policy: { kind: 'ask' } }),
    // A subagent is the child branch of `Conversation.receive`: without the session guard
    // it would take the message with no outside origin at all.
    brain.registry.fresh({ kind: 'subagent', policy: { kind: 'ask' } }),
  ];

  for (const other of others) {
    expect(await client.resume(other.key, 'hello')).toEqual({ refused: `resume: ${other.key} is not a session` });
    expect(await client.post(other.key, 'data')).toEqual({ refused: `post: ${other.key} is not a session` });
  }
  expect(model.requests).toHaveLength(0);
});

test("the picker's statuses come from the brain — held is the brain's lock truth", async () => {
  const model = new ScriptedModel();
  model.script([{ hold: true }, { text: 'the picker sees work' }], [{ tool: 'run_command', args: { command: 'echo brain-status' } }], [{ text: 'after the y/n' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  await client.send(id, 'the first question');
  await rig.until(() => conv.busy);
  const sid = conv.sessionId!;

  // A live conversation at work is the brain's `working`, whatever its file last said.
  let row = (await client.sessions()).find((r) => r.id === sid)!;
  expect(row.lock).toBe('ours');
  expect(row.status).toBe('working');

  model.release();
  await rig.until(() => !conv.busy);
  // The answer landed and nobody has shown it: the brain's seen-mark says `done`.
  row = (await client.sessions()).find((r) => r.id === sid)!;
  expect(row.status).toBe('done');

  // A y/n waiting is `waiting` (not the file's `done`), and the answer settles it.
  await client.send(id, 'the second question');
  await rig.until(() => !!conv.confirm);
  row = (await client.sessions()).find((r) => r.id === sid)!;
  expect(row.status).toBe('waiting');
  await client.answerConfirm(id, false);
  await rig.until(() => !conv.busy);

  // Reading the end is the brain's one seen-mark: `done` becomes `idle` everywhere.
  expect(await client.markRead(sid)).toEqual({ ok: true });
  row = (await client.sessions()).find((r) => r.id === sid)!;
  expect(row.status).toBe('idle');

  // A session another live process holds is `held` — the brain's lock truth, never a
  // guess from a file that says idle.
  await rig.idle();
  expect(brain.registry.retire(conv)).toBe('parked');
  const home = homeIn(rig.sessionsDir!, sid);
  expect(acquireLock(home, sid, 'another-process').status).toBe('acquired');
  row = (await client.sessions()).find((r) => r.id === sid)!;
  expect(row.lock).toBe('held');
  expect(row.status).toBe('held');
  expect(brain.registry.bySession(sid)).toBeUndefined();
});

test('an outcome rides the session list without changing any status', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the declared work' }]);
  const { rig, client, conv, id } = clientOn(model);
  await client.send(id, 'do the work');
  await rig.until(() => !conv.busy);
  const sid = conv.sessionId!;

  // The answer is unread: `done`, with nothing declared yet.
  let row = (await client.sessions()).find((r) => r.id === sid)!;
  expect(row.status).toBe('done');
  expect(row.outcome).toBeUndefined();

  // The declaration rides the row and moves no status — it is not a read mark.
  conv.setOutcome({ status: 'done', artifact: 'artifact.txt', summary: 'the work is done' });
  row = (await client.sessions()).find((r) => r.id === sid)!;
  expect(row.outcome).toMatchObject({ status: 'done', artifact: 'artifact.txt', summary: 'the work is done' });
  expect(typeof row.outcome!.at).toBe('string');
  expect(row.status).toBe('done');

  // The read mark is what moves the status; the outcome stays.
  expect(await client.markRead(sid)).toEqual({ ok: true });
  row = (await client.sessions()).find((r) => r.id === sid)!;
  expect(row.status).toBe('idle');
  expect(row.outcome).toMatchObject({ status: 'done', artifact: 'artifact.txt' });
});

test('rename and move go through the brain and a locked busy session is refused', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'a session to move' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  await client.send(id, 'the session to move');
  await rig.until(() => !conv.busy);
  const sid = conv.sessionId!;

  // A live session is renamed through its conversation, so its own saves keep the title —
  // by its session id, and by the id the screen knows it by.
  expect(await client.rename(sid, 'renamed by the brain')).toEqual({ ok: true });
  expect(conv.title).toBe('renamed by the brain');
  expect(rig.sessionFile(sid)?.title).toBe('renamed by the brain');
  expect(await client.rename(id, 'renamed by its screen id')).toEqual({ ok: true });
  expect(conv.title).toBe('renamed by its screen id');
  expect(rig.sessionFile(sid)?.title).toBe('renamed by its screen id');

  // Parked, it is moved into another project's mirror by the brain.
  await rig.idle();
  expect(brain.registry.retire(conv)).toBe('parked');
  expect(brain.registry.bySession(sid)).toBeUndefined();
  const dest = path.join(rig.root, 'project-b');
  fs.mkdirSync(dest, { recursive: true });
  expect(await client.moveToProject(sid, dest)).toEqual({ ok: true });
  const movedHome = projectHome(rig.sessionsDir!, dest);
  expect(fs.existsSync(path.join(movedHome, `${sid}.json`))).toBe(true);
  expect(JSON.parse(fs.readFileSync(path.join(movedHome, `${sid}.json`), 'utf8')).project).toBe(dest);

  // A session another live process holds is refused by the brain, for every write — the
  // write family's fate, not a throw, so a lost brain stays distinguishable.
  expect(acquireLock(movedHome, sid, 'another-process').status).toBe('acquired');
  for (const refused of [
    await client.rename(sid, 'too late'),
    await client.moveToProject(sid, null),
    await client.archive(sid),
    await client.unarchive(sid),
    await client.remove(sid),
  ]) {
    expect(refused).toMatchObject({ refused: expect.stringMatching(/open in another flow-assist process/) });
  }
  expect(rig.sessionFile(sid)?.title).toBe('renamed by its screen id');

  // Released, it is the brain's to delete — file and journal together.
  releaseLock(movedHome, sid, 'another-process');
  expect(await client.remove(sid)).toEqual({ ok: true });
  expect(fs.existsSync(path.join(movedHome, `${sid}.json`))).toBe(false);
});

test('archive and unarchive go through the brain: a live session is refused, and an archived one leaves the attention and the peers', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the answer left unread' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  await client.send(id, 'the question to archive');
  await rig.until(() => !!conv.sessionId && !conv.busy);
  const sid = conv.sessionId!;
  const home = conv.homes.get(sid)!;
  const liveName = `"${conv.title || sid}"`;

  // A session this brain holds live is refused in the live-here words, both ways.
  expect(await client.archive(sid)).toEqual({ refused: `${liveName} is still open here — it cannot be archived until its work has ended` });
  expect(await client.unarchive(sid)).toEqual({ refused: `${liveName} is still open here — it cannot be unarchived until its work has ended` });

  // Parked with its answer unread, it is owed: the list says so and the badge counts it,
  // and the project's other sessions name it as a peer.
  await client.close(id, 'park');
  const other = brain.registry.fresh({ kind: 'session', policy: { kind: 'ask' } });
  const peerNames = () => brain.registry.peers(other).map((p) => p.row.id);
  let row = (await client.sessions()).find((r) => r.id === sid)!;
  expect(row.unseen).toBe(true);
  expect(row.archived).toBeUndefined();
  expect(brain.registry.attention().done).toBe(1);
  expect(peerNames()).toContain(sid);

  // A session that is not archived has nothing to unarchive.
  expect(await client.unarchive(sid)).toEqual({ refused: `"${row.title}" is not archived` });

  // Archived: the journal is the `.gz` beside the stamped state file, the row still lists
  // — flagged — while the attention forgets it and no peer names it.
  const journal = journalPath(home, sid);
  const bytes = fs.readFileSync(journal);
  expect(await client.archive(sid)).toEqual({ ok: true });
  expect(fs.existsSync(journal)).toBe(false);
  expect(fs.existsSync(`${journal}.gz`)).toBe(true);
  expect(typeof JSON.parse(fs.readFileSync(path.join(home, `${sid}.json`), 'utf8')).archivedAt).toBe('string');
  row = (await client.sessions()).find((r) => r.id === sid)!;
  expect(typeof row.archived).toBe('string');
  expect(row.unseen).toBeUndefined();
  expect(brain.registry.attention().done).toBe(0);
  expect(peerNames()).not.toContain(sid);

  // Unarchived: the journal is back with its own bytes, the stamp is gone and the row
  // rejoins the list, the peers and the attention's reach.
  expect(await client.unarchive(sid)).toEqual({ ok: true });
  expect(fs.existsSync(`${journal}.gz`)).toBe(false);
  expect(fs.readFileSync(journal)).toEqual(bytes);
  expect(JSON.parse(fs.readFileSync(path.join(home, `${sid}.json`), 'utf8')).archivedAt).toBeUndefined();
  row = (await client.sessions()).find((r) => r.id === sid)!;
  expect(row.archived).toBeUndefined();
  expect(peerNames()).toContain(sid);

  // Archiving an archived session answers `{ ok: true }` as it stands (idempotent): the
  // stamp is rewritten and the journals are the `.gz` already.
  expect(await client.archive(sid)).toEqual({ ok: true });
  expect(await client.archive(sid)).toEqual({ ok: true });
  expect(fs.existsSync(journal)).toBe(false);
  expect(fs.existsSync(`${journal}.gz`)).toBe(true);
  expect(await client.unarchive(sid)).toEqual({ ok: true });

  // A disk error in the store is the verb's refusal naming the session and the store's
  // own message — never a throw, never a stack. The state file's temp file is a
  // directory, so the patch cannot land.
  const tmp = path.join(home, `${sid}.json.${process.pid}.tmp`);
  fs.mkdirSync(tmp);
  let failed: WriteOutcome;
  try {
    failed = await client.archive(sid);
  } finally {
    fs.rmdirSync(tmp);
  }
  const refused = 'refused' in failed ? failed.refused : '';
  expect(refused).toContain(`"${row.title}" could not be archived — `);
  expect(refused).toMatch(/EISDIR|illegal operation on a directory/);
});

// The engine state one conversation holds, as a screen reads it: the plan snapshot, the
// prompt history, the queued texts, the auto mode and the shell's directory. Not the
// environment — that is the shell verb's, and a status line never reads it.
test('the engine verb reads what the conversation holds: plan, prompts, queue, auto mode and where the shell has been', async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id } = clientOn(model);
  conv.plan.exec({ action: 'add', items: ['write the test', 'read the code'] });
  conv.plan.exec({ action: 'start', id: 't2' });
  conv.prompts.push('a question', '!pwd');
  conv.enqueue('next');
  conv.enqueue('and then');
  conv.setAutoMode('reads');
  conv.shell.setCwd(rig.root);

  expect(await client.engine(id)).toEqual({
    plan: conv.plan.snapshot(),
    prompts: ['a question', '!pwd'],
    queue: ['next', 'and then'],
    autoMode: 'reads',
    autoHeld: false,
    shellCwd: rig.root,
    recentCwd: [rig.root],
  });
  expect(conv.autoMode).toBe('reads');
  // The environment is never part of the read, under any spelling.
  expect(Object.keys(await client.engine(id)).sort()).toEqual(['autoHeld', 'autoMode', 'plan', 'prompts', 'queue', 'recentCwd', 'shellCwd']);
});

test('setAutoMode takes the three rungs and refuses another, in the verb\'s own words', async () => {
  const model = new ScriptedModel();
  const { client, conv, id } = clientOn(model);
  expect(conv.autoMode).toBe('ask');
  expect(await client.setAutoMode(id, 'all')).toEqual({ ok: true });
  expect(conv.autoMode).toBe('all');
  expect(await client.setAutoMode(id, 'reads')).toEqual({ ok: true });
  expect(conv.autoMode).toBe('reads');
  expect(await client.setAutoMode(id, 'everything' as never)).toEqual({ refused: 'setAutoMode: mode must be ask, reads or all' });
  expect(conv.autoMode).toBe('reads');
  // A mode is a conversation's own state: a page it never held is refused, not guessed.
  expect(await client.setAutoMode(id, 'off' as never)).toMatchObject({ refused: expect.stringMatching(/^setAutoMode: mode must be/) });
  expect(conv.autoMode).toBe('reads');
});

test('holdQueue and releaseQueue flip the queue flag, and say so when nothing own is queued', async () => {
  const model = new ScriptedModel();
  const { client, conv, id } = clientOn(model);
  expect(await client.holdQueue(id)).toEqual({ refused: 'holdQueue: nothing of yours is queued' });
  expect(await client.releaseQueue(id)).toEqual({ refused: 'releaseQueue: nothing of yours is queued' });

  conv.enqueue('first');
  conv.enqueue('second');
  expect(await client.holdQueue(id)).toEqual({ ok: true });
  expect(conv.held).toBe(true);
  // Holding a queue already held is a no-op, not a let-go.
  expect(await client.holdQueue(id)).toEqual({ ok: true });
  expect(conv.held).toBe(true);
  expect(conv.queueWait(conv.queue, 1)).toBe('end');

  expect(await client.releaseQueue(id)).toEqual({ ok: true });
  expect(conv.held).toBe(false);
  expect(conv.queueWait(conv.queue, 1)).toBe('step');
  expect(await client.releaseQueue(id)).toEqual({ refused: 'releaseQueue: the queue is not held' });
});

test('takeBackAllOwn hands every own queued line back, in order, authored ones stay', async () => {
  const model = new ScriptedModel();
  const { client, conv, id } = clientOn(model);
  // Nothing own queued is the queue's own state, not a failure.
  expect(await client.takeBackAllOwn(id)).toEqual({ ok: true, texts: null });

  conv.enqueue('first');
  conv.enqueue('second');
  conv.enqueue('model words', 'model');
  expect(await client.takeBackAllOwn(id)).toEqual({ ok: true, texts: ['first', 'second'] });
  expect(conv.queue.map((q) => q.text)).toEqual(['model words']);
  // The held flag died with the last own item.
  conv.toggleHold();
  expect(conv.held).toBe(false);
});

test('pushPrompt appends a submitted line to the conversation\'s history once, as ↑ reads it', async () => {
  const model = new ScriptedModel();
  const { client, conv, id } = clientOn(model);
  expect(await client.pushPrompt(id, '/notes open')).toEqual({ ok: true });
  expect(conv.prompts).toEqual(['/notes open']);
  // The same line twice in a row is the same entry (pushHistory's own rule).
  expect(await client.pushPrompt(id, '/notes open')).toEqual({ ok: true });
  expect(conv.prompts).toEqual(['/notes open']);
  expect(await client.pushPrompt(id, 'a question')).toEqual({ ok: true });
  expect((await client.engine(id)).prompts).toEqual(['/notes open', 'a question']);
});

test('the engine verbs name a session, never another kind of conversation', async () => {
  const model = new ScriptedModel();
  const { brain, client } = clientOn(model);
  const task = brain.registry.fresh({ kind: 'task', policy: { kind: 'always-no', reason: 'read-only' } });
  const key = task.key;
  const thrown = async (run: () => Promise<unknown>): Promise<string> => {
    try { await run(); return 'did not reject'; } catch (e) { return e instanceof Error ? e.message : String(e); }
  };

  expect(await thrown(() => client.engine(key))).toBe(`engine: ${key} is not a session`);
  expect(await client.setAutoMode(key, 'reads')).toEqual({ refused: `setAutoMode: ${key} is not a session` });
  expect(await client.holdQueue(key)).toEqual({ refused: `holdQueue: ${key} is not a session` });
  expect(await client.releaseQueue(key)).toEqual({ refused: `releaseQueue: ${key} is not a session` });
  expect(await client.pushPrompt(key, 'a line')).toEqual({ refused: `pushPrompt: ${key} is not a session` });
  // Nothing of the task's state moved.
  expect(task.autoMode).toBe('ask');
  expect(task.prompts).toEqual([]);
});

// The read side a screen draws from carries the engine state with every pushed snapshot:
// the plan, the ↑/↓ history and the shell's directory. The engine VERB is for a fresh
// read outside a push; the chat's per-movement drawing never needs a round trip.
test("the pushed read side carries the plan, the prompt history and the shell's cwd", async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id } = clientOn(model);
  conv.plan.exec({ action: 'add', items: [{ text: 'write the test', source: '<no source>' }] });
  conv.plan.exec({ action: 'start', id: 't1' });
  conv.prompts.push('a question', '/notes open');
  conv.shell.setCwd(rig.root);
  conv.enqueue('next');
  conv.noticeStateChange();

  const draw = client.draw(id);
  expect(draw.plan).toEqual([{ id: 't1', text: 'write the test', status: 'in_progress' }]);
  expect(draw.prompts).toEqual(['a question', '/notes open']);
  expect(draw.shellCwd).toBe(rig.root);
  expect(draw.queued.map((q) => q.text)).toEqual(['next']);
  // The list's entry and the screen are one read: both carry the same engine state.
  expect(client.snapshot().conversations[0]!.snap.plan).toEqual(draw.plan);
});

test("the pushed read side carries the session's name, its model, effort, usage and its images", async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id } = clientOn(model);
  conv.sessionId = 'sess-1';
  conv.title = 'A named session';
  conv.model = 'the-model';
  conv.effort = 'high';
  conv.summary = 'the handoff so far';
  conv.usage = { promptTokens: 120, completionTokens: 30 };
  conv.segmentStartedAt = 1_700_000_000_000;
  conv.noticeStateChange();
  // The image is attached by its own verb, end to end: the PUSH it makes carries
  // `images: [1]` with NO note in between — a state-changing verb tells what it changed
  // itself, and a subscription hears exactly that.
  const shot = path.join(rig.root, 'shot.png');
  fs.writeFileSync(shot, png(4, 4));
  // Let the registry's own join news (deferred so a joining conversation lands after the
  // render that moved) pass first: the push seen below is the attachment's own.
  await null;
  const pushed: string[] = [];
  client.subscribe(() => {
    const d = client.draw(id);
    pushed.push(JSON.stringify({ images: d.images ?? [], imageBriefs: d.imageBriefs ?? [], notes: d.messages.filter((r) => r.role === 'note').length }));
  });
  expect(await client.attachImage(id, shot)).toEqual({ ok: true, n: 1 });
  expect(pushed).toEqual([JSON.stringify({ images: [1], imageBriefs: [{ n: 1, name: 'shot.png', width: 4, height: 4 }], notes: 0 })]);

  const draw = client.draw(id);
  expect(draw).toMatchObject({
    title: 'A named session',
    sessionId: 'sess-1',
    project: conv.currentProject(),
    model: 'the-model',
    modelSet: 'the-model',
    effort: 'high',
    effortSet: 'high',
    summary: 'the handoff so far',
    usage: { promptTokens: 120, completionTokens: 30 },
    segmentStartedAt: 1_700_000_000_000,
    images: [1],
    imageBriefs: [{ n: 1, name: 'shot.png', width: 4, height: 4 }],
    canStop: false,
  });
  // One source per name: the name and the session id ride the list's entry
  // (`ConversationInfo`) — the snapshot's own fields carry them no more.
  const info = client.snapshot().conversations.find((c) => c.id === id)!;
  expect(info.title).toBe('A named session');
  expect(info.sessionId).toBe('sess-1');
  expect(info.snap).toMatchObject({ modelSet: 'the-model', effortSet: 'high', canStop: false });
  expect(info.snap).not.toHaveProperty('title');
  expect(info.snap).not.toHaveProperty('sessionId');
});

test("the model and the effort are the session's own, set by their verbs and pushed", async () => {
  const model = new ScriptedModel();
  const { client, conv, id } = clientOn(model, { ai: { providers: { default: { default: true, models: { 'fast-model': { reasoning: 'effort', effort: 'low' } } } } } });
  // A switch names a config model, saves it and says it as a note; the effort naming the
  // old model's shape is dropped with it.
  conv.effort = 'high';
  expect(await client.setModel(id, 'fast-model')).toEqual({ ok: true });
  expect(conv.model).toBe('fast-model');
  expect(conv.effort).toBeUndefined();
  expect(client.draw(id).model).toBe('fast-model');
  expect(client.draw(id).messages.some((r) => r.content === 'model: fast-model')).toBe(true);

  expect(await client.setEffort(id, 'high')).toEqual({ ok: true });
  expect(conv.effort).toBe('high');
  expect(client.draw(id).effort).toBe('high');
  expect(client.draw(id).messages.some((r) => r.content === 'effort: high')).toBe(true);
  // ONE convention on the snapshot: `model`/`effort` are the EFFECTIVE values — what a
  // turn will run — and `modelSet`/`effortSet` are the person's own choice over the
  // default, absent when the session names no choice of its own.
  expect(client.draw(id)).toMatchObject({ model: 'fast-model', modelSet: 'fast-model', effort: 'high', effortSet: 'high' });

  // A level the model's shape cannot say, and a model the config does not name, are
  // refused in the commands' own words — the session keeps what it had.
  expect(await client.setEffort(id, 'max')).toEqual({ refused: "/effort takes low, medium, high or default (the model's own)" });
  expect(await client.setEffort(id, null)).toEqual({ ok: true });
  expect(conv.effort).toBeUndefined();
  // No override of its own: the effort that runs is the model's own default, and the
  // person's choice reads absent — never the default spelled as a choice.
  expect(client.draw(id).effort).toBe('low');
  expect(client.draw(id).effortSet).toBeUndefined();
  expect(await client.setModel(id, 'no-such-model')).toEqual({ refused: 'no model or role "no-such-model" here (/model lists them)' });
  expect(conv.model).toBe('fast-model');
  expect(await client.setModel(id, null)).toEqual({ ok: true });
  expect(conv.model).toBeUndefined();
  expect(client.draw(id).modelSet).toBeUndefined();
  // The bare commands take a session, never another kind of conversation.
  expect(await client.setModel('', 'fast-model')).toEqual({ refused: 'setModel: an id is required' });
  expect(await client.setEffort('', 'high')).toEqual({ refused: 'setEffort: an id is required' });
});

test('a role word is set and the note names the row it resolved to', async () => {
  const model = new ScriptedModel();
  const { client, conv, id } = clientOn(model, {
    ai: {
      providers: {
        default: {
          default: true,
          models: {
            fast: { contextWindow: 100_000 },
            'small-model': { role: 'fast', contextWindow: 256_000 },
            'big-model': { role: 'deep', contextWindow: 512_000 },
          },
        },
      },
    },
  });
  expect(await client.setModel(id, 'fast')).toEqual({ ok: true });
  expect(conv.model).toBe('small-model');
  // The word the person typed names no row — rows are catalogue ids — so the note names
  // the row the word landed on, the same label the panel draws for it.
  expect(client.draw(id).messages.some((r) => r.content === 'model: small-model · fast')).toBe(true);
  // A direct id pick whose entry carries a role: the row's own label — role mark
  // included — is the note, the same one the row's word would get.
  expect(await client.setModel(id, 'big-model')).toEqual({ ok: true });
  expect(conv.model).toBe('big-model');
  expect(client.draw(id).messages.some((r) => r.content === 'model: big-model · deep')).toBe(true);
});

test('a role the scope holds none of is refused in the list\'s words, and an id a role maps to notes its label', async () => {
  const model = new ScriptedModel();
  const { client, conv, id } = clientOn(model, {
    ai: { providers: { default: { default: true, models: { 'small-model': { role: 'fast', contextWindow: 256_000 }, 'big-model': { contextWindow: 512_000 } } } } },
  });
  expect(await client.setModel(id, 'deep')).toEqual({ refused: 'no model or role "deep" here (/model lists them)' });
  expect(conv.model).toBeUndefined();
  expect(client.draw(id).messages.some((r) => r.content?.startsWith('model: '))).toBe(false);
  expect(await client.setModel(id, 'big-model')).toEqual({ ok: true });
  expect(client.draw(id).messages.some((r) => r.content === 'model: big-model')).toBe(true);
});

test('a run whose abort has not been noticed holds no keys: canStop is false while it goes on', async () => {
  const model = new ScriptedModel();
  const { client, conv, id } = clientOn(model);
  // A `!!` the terminal is running: the conversation stays busy until its recording
  // lands or the terminal reports it gone — whatever the program does with the abort.
  expect(await client.interactiveStart(id, './keep-going')).toEqual({ ok: true });
  let draw = client.draw(id);
  expect(draw.busy).toBe('interactive');
  // Esc / Ctrl+C claim while there is something to stop.
  expect(draw.canStop).toBe(true);
  // The person stops it and the program has not noticed: the run goes on and holds NO
  // keys — the claim is `canStop`, never `busy` — so the person can always leave.
  expect(conv.stop('^c')).toBe(true);
  draw = client.draw(id);
  expect(draw.busy).toBe('interactive');
  expect(draw.canStop).toBe(false);
});

test("a child the person starts is the brain's own work: its journal line and its auto mode", async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id } = clientOn(model);
  // The WHOLE spec passes over one verb, and what the brain does with it is its own
  // work: a screen keeping any of the bookkeeping — the person's line, the slot, the
  // child's mode — is a second brain. Drive the verb alone and read the brain's state.
  const spec: StartChildSpec = { kind: 'subagent', label: 'helper', prompt: 'look at it', journalLine: '/subagent look at it', writes: 'ask', autoMode: 'reads' };
  const started = await client.startChild(id, spec);
  expect(started).toMatchObject({ ok: true });
  // The person's line is their own row and the journal's — kept where the work runs.
  expect(conv.currentRows().some((m) => m.role === 'user' && m.content === '/subagent look at it')).toBe(true);
  // And the child runs under the mode the spec named, set by the brain itself.
  await rig.until(() => conv.children.size > 0, 5_000);
  const child = [...conv.children][0];
  expect(child!.getSnapshot().autoMode).toBe('reads');
});

test("the context read is the brain's own: its reading and the recall line's counts", async () => {
  const model = new ScriptedModel();
  const { client, conv, id } = clientOn(model);
  conv.summary = 'a handoff that takes room';
  conv.prompts.push('an earlier question');
  const got = await client.context(id);
  expect(got.reading.window).toBeGreaterThan(0);
  expect(got.reading.used).toBeGreaterThan(0);
  expect(got.reading.ratio).toBeGreaterThanOrEqual(0);
  expect(typeof got.reading.measured).toBe('boolean');
  expect(Array.isArray(got.reading.parts)).toBe(true);
  // A history of stubs reads its own count; a fresh conversation has nothing to bring back.
  expect(got.stubbed).toBe(0);
  expect(got.recalled).toBe(0);
  await expect(client.context('nope')).rejects.toThrow('context: no live conversation nope');
});

test("the pushed read side carries a child's rows and the ask that reaches the person from it", async () => {
  const model = new ScriptedModel();
  subScript(model).script([{ tool: 'ask_parent', args: { question: 'which one?' } }], [{ text: 'done' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  const child = holding(brain, conv);
  await rig.until(() => child.parentAsk !== null, 5_000);

  const held = (client.draw(id).children ?? []).find((c) => c.node === child.key);
  expect(held).toBeDefined();
  expect(held!.path).toEqual(['maker']);
  // The node's own read: the ask parked in it (or below it), never the session's own.
  expect(held!.ask).toMatchObject({ kind: 'user', body: 'which one?', path: ['maker'], owner: child.key });
  // A row the child draws reaches the parent's push, so the watch needs no live object.
  child.pushNote('a line from the child');
  await rig.until(() => (client.draw(id).children ?? [])
    .some((c) => c.node === child.key && c.rows.some((r) => r.content === 'a line from the child')), 2_000);
  // One channel: the list's own entry carries the same children.
  expect((client.snapshot().conversations.find((c) => c.id === id)!.snap.children ?? [])
    .some((c) => c.node === child.key)).toBe(true);
});

test("the watch's draw budget is named on the wire: a child's transcript draws its LAST rows only", async () => {
  const model = new ScriptedModel();
  const { brain, client, conv, id } = clientOn(model);
  const child = holding(brain, conv);
  await null;
  await new Promise((r) => setImmediate(r));
  // A transcript longer than the budget: the watch draws its most recent rows, bounded
  // however long a child runs — one named budget on the wire, one source per name.
  child.setRows(Array.from({ length: WATCH_ROWS_MAX + 5 }, (_, i) => ({ role: 'note', content: `row ${i}` })));
  let held: { rows: RowData[] } | undefined;
  for (let i = 0; i < 50 && held?.rows.length !== WATCH_ROWS_MAX; i++) {
    await new Promise((r) => setImmediate(r));
    held = (client.draw(id).children ?? []).find((c) => c.node === child.key);
  }
  expect(held!.rows).toHaveLength(WATCH_ROWS_MAX);
  expect(held!.rows.at(-1)!.content).toBe(`row ${WATCH_ROWS_MAX + 4}`);
  expect(held!.rows[0]!.content).toBe(`row 5`);
});

test("a child's rows are bounded by bytes as well as by count: a big row pushes its older rows out", async () => {
  const model = new ScriptedModel();
  const { brain, client, conv, id } = clientOn(model);
  const child = holding(brain, conv);
  await null;
  await new Promise((r) => setImmediate(r));
  // Each row's own text is half the byte budget: the newest two fit, the rest do not.
  const half = 'x'.repeat(Math.floor(WATCH_ROWS_BYTES / 2));
  child.setRows(Array.from({ length: 4 }, (_, i) => ({ role: 'note', content: `${i}${half}` })));
  let held: { rows: RowData[] } | undefined;
  for (let i = 0; i < 50 && !held; i++) {
    await new Promise((r) => setImmediate(r));
    held = (client.draw(id).children ?? []).find((c) => c.node === child.key);
  }
  expect(held!.rows.length).toBeLessThan(4);
  expect(held!.rows.at(-1)!.content).toStartWith('3');
  // The newest row always rides, whatever it weighs.
  child.setRows([{ role: 'note', content: `${'y'.repeat(WATCH_ROWS_BYTES * 2)}` }]);
  held = undefined;
  for (let i = 0; i < 50 && !held; i++) {
    await new Promise((r) => setImmediate(r));
    held = (client.draw(id).children ?? []).find((c) => c.node === child.key);
  }
  expect(held!.rows).toHaveLength(1);
});

test("a child's stream pushes once per event-loop turn, not once per row", async () => {
  const model = new ScriptedModel();
  const { brain, client, conv, id } = clientOn(model);
  // A child whose turn has not begun yet (its schedule delay holds it): the rows below
  // land alone, with no engine movement of a run in the window to blur the count.
  const child = holding(brain, conv, undefined, 60_000);
  await null;
  await new Promise((r) => setImmediate(r));
  let pushes = 0;
  client.subscribe(() => pushes++);
  // One event-loop turn of a stream: rows landing back to back.
  child.pushNote('one');
  child.pushNote('two');
  child.pushNote('three');
  await new Promise((r) => setImmediate(r));
  // ONE push carries the whole burst — the rows as they are at the turn's end. Every push
  // rebuilds each drawn screen and serializes the whole snapshot for every client, so a
  // child's stream coalesces; a verb's own push is immediate as ever (it tells what it
  // changed).
  expect(pushes).toBe(1);
  const held = (client.draw(id).children ?? []).find((c) => c.node === child.key);
  expect(held!.rows.map((r) => r.content).slice(-3)).toEqual(['one', 'two', 'three']);
  // The delay's timer goes with the child the harness closes below (its schedule is
  // behind `startChild`, and a close takes an armed child out of it).
});

test('the pending child-stream push dies with the watch: a conversation it left hears no re-read', async () => {
  const model = new ScriptedModel();
  const { brain, client, conv } = clientOn(model);
  const child = holding(brain, conv, undefined, 60_000);
  await null;
  await new Promise((r) => setImmediate(r));
  let pushes = 0;
  client.subscribe(() => pushes++);
  // A child's row arms one coalesced push for the end of the event-loop turn; the
  // conversation closes before that turn runs. The watch dies with it and the pending
  // push with the watch: no re-read and no notify stands behind a conversation nothing
  // watches.
  child.pushNote('one');
  conv.close('clear');
  await null;
  const heard = pushes;
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  expect(pushes).toBe(heard);
});

test('takeBackLast hands the last queued line back, restoreQueue hands them all', async () => {
  const model = new ScriptedModel();
  const { client, conv, id } = clientOn(model);
  // Nothing queued is the queue's own state, not a failure.
  expect(await client.takeBackLast(id)).toEqual({ ok: true, text: null });
  expect(await client.restoreQueue(id)).toEqual({ ok: true, texts: [] });

  conv.enqueue('first');
  conv.enqueue('second');
  expect(await client.takeBackLast(id)).toEqual({ ok: true, text: 'second' });
  expect(conv.queue.map((q) => q.text)).toEqual(['first']);
  expect(await client.restoreQueue(id)).toEqual({ ok: true, texts: ['first'] });
  expect(conv.queue).toEqual([]);
  // A third line, queued meanwhile, is the only one left.
  conv.enqueue('third');
  expect(await client.takeBackLast(id)).toEqual({ ok: true, text: 'third' });
});

test('the queue exits name a session, never a task, and an empty id first', async () => {
  const model = new ScriptedModel();
  const { brain, client } = clientOn(model);
  const task = brain.registry.fresh({ kind: 'task', policy: { kind: 'always-no', reason: 'read-only' } });
  expect(await client.takeBackLast(task.key)).toEqual({ refused: `takeBackLast: ${task.key} is not a session` });
  expect(await client.takeBackAllOwn(task.key)).toEqual({ refused: `takeBackAllOwn: ${task.key} is not a session` });
  expect(await client.restoreQueue(task.key)).toEqual({ refused: `restoreQueue: ${task.key} is not a session` });
  expect(await client.takeBackLast('')).toEqual({ refused: 'takeBackLast: an id is required' });
  expect(await client.restoreQueue('')).toEqual({ refused: 'restoreQueue: an id is required' });
});

test('the doors validate in one order: an id first, then the mode, then the conversation', async () => {
  const model = new ScriptedModel();
  const { client, conv } = clientOn(model);
  expect(await client.setAutoMode('', 'everything' as never)).toEqual({ refused: 'setAutoMode: an id is required' });
  expect(await client.setAutoMode('', 'reads')).toEqual({ refused: 'setAutoMode: an id is required' });
  expect(await client.setAutoMode(conv.key, 'everything' as never)).toEqual({ refused: 'setAutoMode: mode must be ask, reads or all' });
  // A runtime value that is not a line is refused, as the daemon refuses it — the id
  // still checked before the line, so both wrong answers the same on either door.
  expect(await client.pushPrompt('', 42 as never)).toEqual({ refused: 'pushPrompt: an id is required' });
  expect(await client.pushPrompt(conv.key, 42 as never)).toEqual({ refused: 'pushPrompt: a line is required' });
});

// A tool's plan edit tells the clients from inside the round, through the ctx's own
// notify — before the tool returns and the round commits. The tool waits for its own
// call's start to be drawn first, so a tell between the edit and the return can only come
// from that line.
test('newSession starts a fresh session the same client sends to, under the id it answers', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the fresh one answers' }]);
  const { rig, brain, client } = clientOn(model);

  const { id } = await client.newSession();
  // The brain made a session of the session kind, under the name the client was given.
  const conv = brain.registry.live().find((c) => c.key === id)!;
  expect(conv).toBeDefined();
  expect(conv.kind).toBe('session');
  expect(client.snapshot().conversations.map((c) => c.id)).toContain(id);

  // The same id starts its first turn — no second conversation appears.
  await client.send(id, 'hello fresh');
  await rig.until(() => !conv.busy);
  expect(conv.messages.some((m) => m.role === 'user' && m.content === 'hello fresh')).toBe(true);
  expect(brain.registry.live().filter((c) => !c.closed)).toHaveLength(2);
  // The engine state is the session's from its first turn on.
  await rig.until(() => !!conv.sessionId);
  expect((await client.engine(id)).autoMode).toBe('ask');
});

test("a fork keeps the branch's outcome empty and answers the row it made", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the work to branch from' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  await client.send(id, 'do the work');
  await rig.until(() => !conv.busy);
  conv.setOutcome({ status: 'done', artifact: '!123', summary: 'the parent finished' });
  conv.save();

  const fate = await client.fork(id, 'fork');
  expect(fate).toEqual({ ok: true, id: expect.any(String) });
  if ('refused' in fate) return;
  expect(fate.id).not.toBe(id);
  const branch = brain.registry.live().find((c) => c.sessionId === fate.id || c.key === fate.id)!;
  expect(branch).toBeDefined();
  expect(branch.title).toBe(`${conv.title} (fork)`);
  // The branch's own work has declared nothing; the parent keeps what it declared.
  expect(branch.outcome).toBeUndefined();
  expect(rig.sessionFile(branch.sessionId!)?.outcome).toBeUndefined();
  expect(conv.outcome).toMatchObject({ status: 'done', artifact: '!123', summary: 'the parent finished' });
  // The read side and the engine carry the branch under the id the verb answered.
  expect(client.snapshot().conversations.map((c) => c.id)).toContain(fate.id);
  expect((await client.engine(fate.id)).plan).toEqual([]);
  // The screen owns which conversation is shown; a verb never moves that pointer.
  expect(brain.registry.shown()).toBeNull();
});

test('a btw fork branches at the aside its text names, and a gone aside is refused', async () => {
  const model = new ScriptedModel();
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why does the fixture race?'));
  aside.script([{ text: 'Because the fixture races.' }]);
  model.script([{ text: 'The fixture races in step two.' }]);
  const { rig, client, conv, id } = clientOn(model);
  await client.send(id, 'tell me about the fixture');
  await rig.until(() => !conv.busy);

  const { btwId } = conv.askBtw('why does the fixture race?');
  await rig.until(() => {
    const answer = conv.messages.find((m) => m.role === 'btw-answer' && m.btwId === btwId);
    return !!answer && (typeof answer.duration === 'number' || typeof answer.error === 'string');
  }, 5_000);

  // An aside the conversation does not hold is refused in the verb's own words.
  expect(await client.fork(id, 'btw', 'no-such-aside')).toEqual({
    refused: 'fork: the context this question was asked in is gone',
  });
  // The aside's own id branches at the exchange; the branch is a new session.
  const fate = await client.fork(id, 'btw', btwId);
  expect('refused' in fate).toBe(false);
});

test("close on a conversation with work is refused in the brain's own words, and a quiescent park puts it away", async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the first answer' }, { hold: true }], [{ text: 'after the hold' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  await client.send(id, 'begin');
  await rig.until(() => conv.busy && model.held, 5_000);

  // A turn still running is work of its own: the park throws, in the registry's words,
  // and the conversation stays live.
  expect(await client.close(id, 'park')).toEqual({
    refused: 'registry.park: the conversation still has work of its own',
  });
  expect(brain.registry.live().some((c) => c === conv)).toBe(true);

  model.release();
  await rig.until(() => !conv.busy);
  const sid = conv.sessionId!;
  expect(await client.close(id, 'park')).toEqual({ ok: true });
  // Put away: gone from the live list, its file still there, its lock released.
  expect(brain.registry.live().some((c) => c === conv)).toBe(false);
  expect(rig.sessionFile(sid)).not.toBeNull();
  expect(acquireLock(homeIn(rig.sessionsDir!, sid), sid, 'another-process').status).toBe('acquired');
});

test('close clear writes the session closed and releases its lock', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the cleared answer' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  await client.send(id, 'begin');
  await rig.until(() => !conv.busy);
  const sid = conv.sessionId!;

  expect(await client.close(id, 'clear')).toEqual({ ok: true });
  // A restart does not continue it; its rows stay on disk for `/resume`, and the lock is
  // free for another process.
  expect(rig.sessionFile(sid)?.closed).toBe(true);
  expect(rig.sessionFile(sid)?.messages.some((m) => m.role === 'assistant' && m.content === 'the cleared answer')).toBe(true);
  expect(brain.registry.live().some((c) => c === conv)).toBe(false);
  expect(acquireLock(homeIn(rig.sessionsDir!, sid), sid, 'another-process').status).toBe('acquired');
});

test('persist writes the session as it stands', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'kept on disk' }]);
  const { rig, client, conv, id } = clientOn(model);
  await client.send(id, 'begin');
  await rig.until(() => !conv.busy);
  // Let a save the turn scheduled land first, so the change below is the verb's own.
  await new Promise((r) => setTimeout(r, 300));
  conv.title = 'kept by the persist verb';
  expect(rig.sessionFile(conv.sessionId)?.title).not.toBe('kept by the persist verb');

  expect(await client.persist(id)).toEqual({ ok: true });
  expect(rig.sessionFile(conv.sessionId)?.title).toBe('kept by the persist verb');
});

test('newSession carries what the chat it replaces showed, and never moves the shown pointer', async () => {
  const model = new ScriptedModel();
  const { brain, client } = clientOn(model);
  const rows = [{ role: 'note' as const, content: 'as drawn' }];
  expect(brain.registry.shown()).toBeNull();

  const { id } = await client.newSession({ prompts: ['a question', '/notes open'], turn: 7, verb: 'Reading', drawnRows: rows });
  const next = brain.registry.live().find((c) => c.key === id || c.sessionId === id)!;
  expect(next.prompts).toEqual(['a question', '/notes open']);
  expect(next.turn).toBe(7);
  expect(next.verb).toBe('Reading');
  expect(next.drawnRows).toEqual(rows);
  // The screen owns which conversation is shown; a lifecycle verb never moves that pointer.
  expect(brain.registry.shown()).toBeNull();
});

test('show moves the brain\'s on-screen pointer, and only a live session may be shown', async () => {
  const model = new ScriptedModel();
  const { brain, client, conv, id } = clientOn(model);
  expect(brain.registry.shown()).toBeNull();

  expect(await client.show(id)).toEqual({ ok: true });
  expect(brain.registry.shown()).toBe(conv);
  // A child is never the conversation a screen draws: the read side does not hold it.
  const child = holding(brain, conv);
  expect(await client.show(child.key)).toEqual({ refused: `show: no live conversation ${child.key}` });
  // A closed or unknown id is refused in the verb's own name, and the pointer stays.
  expect(await client.show('gone')).toEqual({ refused: 'show: no live conversation gone' });
  expect(brain.registry.shown()).toBe(conv);
});

test('openSession restores a parked session on the local door, and a live one opens as it stands', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the answer to keep' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  await client.send(id, 'keep this');
  await rig.until(() => !conv.busy);
  const sid = conv.sessionId!;
  expect(await client.persist(id)).toEqual({ ok: true });
  expect(await client.close(id, 'park')).toEqual({ ok: true });

  // Opening by its session id reads the file back, locks it and lists it again.
  // A parked session's draft travels with the open: the screen restores it without
  // reading the session store.
  expect(await client.openSession(sid)).toEqual({ ok: true, draft: '' });
  const live = brain.registry.bySession(sid);
  expect(live).toBeDefined();
  expect(live!.messages.some((m) => String(m.content ?? '').includes('the answer to keep'))).toBe(true);
  // A session already live opens as it stands — taken back with the draft the brain
  // kept — and an unknown one is refused by name.
  expect(await client.openSession(sid)).toMatchObject({ ok: true, takenBack: true });
  expect(await client.openSession('no-such-session')).toEqual({ refused: 'openSession: no session no-such-session' });
});

test('openSession refuses an archived session: its journals are .gz until the picker unarchives it', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the answer to keep' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  await client.send(id, 'keep this');
  await rig.until(() => !conv.busy);
  const sid = conv.sessionId!;
  const home = conv.homes.get(sid)!;
  expect(await client.persist(id)).toEqual({ ok: true });
  expect(await client.close(id, 'park')).toEqual({ ok: true });
  expect(await client.archive(sid)).toEqual({ ok: true });
  expect(fs.existsSync(journalPath(home, sid))).toBe(false);

  // Nothing is read back, locked or restored: the archived session stays where its
  // archive lies until the picker's archived scope unarchives it.
  const name = `«${conv.title || sid}»`;
  expect(await client.openSession(sid)).toEqual({ refused: `openSession: ${name} is archived — unarchive it in the picker (Tab to archived, ^a)` });
  expect(brain.registry.bySession(sid)).toBeUndefined();
  expect(acquireLock(home, sid, 'probe').status).toBe('acquired');
  releaseLock(home, sid, 'probe');

  // Unarchived, the same open restores it with its journal back in place.
  expect(await client.unarchive(sid)).toEqual({ ok: true });
  expect(await client.openSession(sid)).toEqual({ ok: true, draft: '' });
  expect(brain.registry.bySession(sid)).toBeDefined();
});

test('the local client hands the screen the conversation an id pins, as its verbs find it', () => {
  const model = new ScriptedModel();
  const { brain, client } = clientOn(model);
  client.start('desk');
  // The client pinned 'desk' as its own name for the conversation; the object's key is
  // the process key, so a search by key or session id alone would miss it.
  const desk = brain.registry.live().at(-1)!;
  expect(desk.key).not.toBe('desk');
  expect(client.conversation('desk')).toBe(desk);
});

test('a clear whose session-file close fails still closes and releases, and says so once', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'the cleared answer' }]);
  const { rig, brain, client, conv, id } = clientOn(model);
  await client.send(id, 'begin');
  await rig.until(() => !conv.busy);
  const sid = conv.sessionId!;
  // The turn's own save must have landed, or the clear's failed save would leave no file
  // for `closeSession` to read and the disk error would never be reached.
  await rig.until(() => rig.sessionFile(sid) !== null);
  const home = homeIn(rig.sessionsDir!, sid);
  // The save's temp file is a directory: writing it fails, so `closeSession` throws — the
  // disk error the old path refused on, after the save and before the close.
  const tmp = path.join(home, `${sid}.json.${process.pid}.tmp`);
  fs.mkdirSync(tmp);
  const before = rig.log.length;
  try {
    expect(await client.close(id, 'clear')).toEqual({ ok: true });
  } finally {
    fs.rmdirSync(tmp);
  }
  // The conversation closed and its lock was released; the disk failure is one log line,
  // not a refusal the screen would have to draw over a session already gone.
  expect(brain.registry.live().some((c) => c === conv)).toBe(false);
  expect(acquireLock(home, sid, 'another-process').status).toBe('acquired');
  expect(rig.log.slice(before).filter((line) => line.startsWith('[session] not closed:'))).toHaveLength(1);
});

test('the lifecycle verbs name a session and refuse a kind they do not carry', async () => {
  const model = new ScriptedModel();
  const { brain, client, conv } = clientOn(model);
  const task = brain.registry.fresh({ kind: 'task', policy: { kind: 'always-no', reason: 'read-only' } });

  expect(await client.close('', 'park')).toEqual({ refused: 'close: an id is required' });
  // A session has no parent: the kind is refused as an unknown kind, never mapped onto a
  // close that would write a false task end.
  for (const kind of ['exit', 'parent']) {
    expect(await client.close(conv.key, kind as never)).toEqual({ refused: 'close: kind must be park or clear' });
  }
  expect(await client.close(task.key, 'park')).toEqual({ refused: `close: ${task.key} is not a session` });
  expect(await client.fork('', 'fork')).toEqual({ refused: 'fork: an id is required' });
  expect(await client.fork(conv.key, 'clear' as never)).toEqual({ refused: 'fork: kind must be fork or btw' });
  expect(await client.fork(conv.key, 'btw')).toEqual({ refused: "fork: the aside's id is required" });
  expect(await client.fork(task.key, 'fork')).toEqual({ refused: `fork: ${task.key} is not a session` });
  expect(await client.persist('')).toEqual({ refused: 'persist: an id is required' });
  expect(await client.persist(task.key)).toEqual({ refused: `persist: ${task.key} is not a session` });
});

test("a tool's plan edit tells the clients before the tool returns", async () => {
  let edit!: () => void;
  let finish!: () => void;
  const mayEdit = new Promise<void>((resolve) => { edit = resolve; });
  const held = new Promise<void>((resolve) => { finish = resolve; });
  const planner = (make: Make) => make('planner', {
    tools: [{
      id: 'planner',
      tools: [{ type: 'function', function: { name: 'plan_now', description: 'Write the plan, then wait.', parameters: { type: 'object', properties: {} } } }],
      exec: async (_name: string, _args: Record<string, unknown>, ctx: Record<string, unknown>) => {
        await mayEdit;
        (ctx.plan as { exec: (args: Record<string, unknown>, notify: () => void) => string }).exec({ action: 'add', items: [{ text: 'write it', source: '<no source>' }] }, ctx.notify as () => void);
        await held;
        return 'planned';
      },
    }],
  } as never);
  const model = new ScriptedModel();
  model.script([{ tool: 'plan_now', args: {} }], [{ text: 'Planned.' }]);
  const { rig, client, conv, id } = clientOn(model, { guests: (make) => [planner(make)] });
  const seen: string[][] = [];
  client.subscribe(() => {
    const info = client.snapshot().conversations.find((c) => c.id === id);
    seen.push((info?.snap.plan ?? []).map((t) => t.text));
  });

  await client.send(id, 'plan it');
  // The call's own start is drawn (its label) before the plan is written.
  await rig.until(() => client.draw(id).activity.label.includes('plan_now'), 5_000);
  edit();
  await rig.until(() => seen.some((plan) => plan.includes('write it')), 5_000);
  // The tool is still holding: the plan was pushed by the edit's notify, not by a movement
  // the tool's return would draw.
  expect(conv.busy).toBe(true);
  finish();
  await rig.until(() => !conv.busy);
  expect(conv.plan.snapshot().map((t) => t.text)).toEqual(['write it']);
});

test('a screen handed to the brain ends the request, capped as chatContext caps it', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Seen.' }], [{ text: 'Again.' }]);
  const rig = conversationRig(model);
  let client!: LocalBrainClient;
  const brain = createBrain({
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    notify: () => {},
    sessionsDir: () => rig.sessionsDir,
    canAsk: true,
    exitHook: false,
    screenOf: (c) => client.screenItems(c),
  });
  brains.push(brain);
  client = new LocalBrainClient(brain);
  client.start('desk');
  const conv = client.conversation('desk')!;

  // A screen uploaded under an alias the brain never pinned is still the conversation's:
  // the read falls back from the pinned id to the session's own names.
  client.setScreen(conv.key, [{ label: 'Alias', text: 'read by the key' }]);
  await client.send('desk', 'what is on screen?');
  await rig.until(() => model.requests.length === 1, 5_000);
  expect(String(model.requests[0]!.messages.at(-1)?.content ?? '')).toContain('label="Alias"');
  await rig.until(() => !conv.busy, 5_000);

  // The same ceilings `collectContext` applies (src/assistant/screen-context.ts): a label
  // 120 code points, a text 2000 — cleaned before it can reach a model.
  client.setScreen('desk', [{ label: 'L'.repeat(200), text: 'x'.repeat(3000) }]);
  const [capped] = client.screenItems(conv);
  expect(Array.from(capped!.label)).toHaveLength(120);
  expect(Array.from(capped!.text)).toHaveLength(2000);

  // The list its own 6000 code points, the tail behind one marker item.
  client.setScreen('desk', Array.from({ length: 5 }, (_, i) => ({ label: `i${i}`, text: 'y'.repeat(2000) })));
  const listed = client.screenItems(conv);
  expect(listed).toHaveLength(3);
  expect(listed.at(-1)!.label).toBe('… 3 more');

  client.setScreen('desk', [{ label: 'Board', text: 'cursor on ABC-12' }]);
  await client.send('desk', 'what is on screen?');
  await rig.until(() => model.requests.length === 2, 5_000);
  const last = String(model.requests[1]!.messages.at(-1)?.content ?? '');
  expect(last).toContain('label="Board"');
  expect(last).toContain('cursor on ABC-12');
});

test('the in-process door settles no screen request, and says so', async () => {
  const model = new ScriptedModel();
  const { client, id } = clientOn(model);
  expect(await client.screenOpened(id, 'screen-1', { ok: true, text: 'Opened.' }))
    .toEqual({ refused: expect.stringContaining('no screen request') });
});

test('a held plugin note follows a /clear carry across the closed conversation', async () => {
  const model = new ScriptedModel();
  const { client, conv, id } = clientOn(model);
  // News said while a turn runs waits for its end; a /clear closes the conversation
  // before the fresh one exists, so `find` can no longer name it.
  conv.inTurn = true;
  conv.pluginNote('[mcp] the server is back');
  expect(await client.close(id, 'clear')).toEqual({ ok: true });
  const made = await client.newSession({ carryFrom: id });
  expect(client.draw(made.id).messages.map((r) => String(r.content ?? ''))).toContain('[mcp] the server is back');
});

test('the draw carries the model and effort panels — the TUI\u2019s rows, both providers', async () => {
  const model = new ScriptedModel();
  const { client, id } = clientOn(model, { ai: { providers: {
    RWB: {
      default: true,
      models: {
        'coder-medium': { role: 'default', contextWindow: 512_000 },
        'coder-mini': { role: 'fast', contextWindow: 262_144, reasoning: 'toggle', effort: 'on' },
      },
    },
    RWB2: { wire: 'openai', models: { 'glm5.3': { contextWindow: 1_048_576 } } },
  } } });
  // The model panel: the reset first, then per provider — the scoped (default) one
  // first with its catalogue as bare ids, the other's as refs — a group header before
  // each, the cells the TUI's panel draws.
  expect(client.draw(id).modelPanel?.map((r) => r.id)).toEqual([
    'default', 'group:RWB', 'coder-medium', 'coder-mini', 'group:RWB2', 'RWB2/glm5.3',
  ]);
  expect(client.draw(id).modelPanel?.[0]).toMatchObject({ text: 'default (coder-medium · RWB)', detail: '512k', tone: 'ok' });
  expect(client.draw(id).modelPanel?.find((r) => r.id === 'coder-medium')?.detail).toBe('512k');
  expect(client.draw(id).modelPanel?.find((r) => r.id === 'group:RWB2')).toMatchObject({ text: 'RWB2', kind: 'group' });
  // The conversation runs the first model — no thinking shape, so no effort panel:
  // the client answers the host's own sentence instead of drawing an empty list.
  expect(client.draw(id).effortPanel).toBeUndefined();
  // A shaped model's panel: the reset (the model's own) and its shape's levels, the
  // session's choice marked.
  expect(await client.setModel(id, 'coder-mini')).toEqual({ ok: true });
  expect(client.draw(id).effortPanel?.map((r) => r.id)).toEqual(['default', 'off', 'on']);
  expect(client.draw(id).effortPanel?.[0]).toMatchObject({ text: "default (the model's own)" });
  expect(client.draw(id).effortPanel?.find((r) => r.id === 'on')).toMatchObject({ tone: undefined });
  expect(await client.setEffort(id, 'on')).toEqual({ ok: true });
  expect(client.draw(id).effortPanel?.find((r) => r.id === 'on')?.tone).toBe('ok');
});
