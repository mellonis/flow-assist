// `/fork` — a branch of the conversation (conversationRig): `forkOf` copies what the
// conversation holds into a session of its own beside it, says where it came from (the
// branch's journal opens `fork-of: <the session it left>`, its chat one note, the person
// one toast in the original), and never disturbs what it branches from — a turn in
// flight goes on there, and the branch starts from what is complete (`closeOpenTurn` of
// a `cleanCutApi` tail: no call without its result, the turn closed the way a stop
// closes it).
import { afterEach, expect, test } from 'bun:test';
import { scheduleChild } from '../assistant/child-schedule';
import { cleanCutApi, closeOpenTurn } from '../assistant/btw';
import { STOPPED_TURN } from '../assistant/system-prompt';
import { ScriptedModel } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';

afterEach(() => closeRigs());

// A row as a save writes it: without the streaming marks a live round carries
// (`saveSession` drops them on the way to the file).
const savedLike = (ms: readonly unknown[]): Record<string, unknown>[] =>
  ms.map((m) => {
    const { live: _live, liveQuiet: _quiet, ...rest } = m as Record<string, unknown>;
    return rest;
  });

// The parts `case 'fork'` hands `forkOf` at the call.
const forkParts = (rig: Rig) => ({
  title: `${rig.conv.title} (fork)`,
  messages: rig.conv.currentRows(),
  api: closeOpenTurn(cleanCutApi(rig.conv.api)),
});

// The call ids a history message declares; [] when it carries none.
const callIds = (m: Record<string, unknown>): string[] =>
  ((m.tool_calls ?? []) as { id?: unknown }[]).map((c) => String(c.id));

test('fork copies the conversation and both go on', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ text: 'The fixture races in step two.' }],
    [{ text: 'The branch answers.' }],
    [{ text: 'The original answers.' }],
  );
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  const prev = rig.conv;
  prev.save();
  const rows = prev.currentRows();
  const api = closeOpenTurn(cleanCutApi(prev.api));
  const title = prev.title;
  expect(title).not.toBe('');

  const branch = rig.registry.forkOf(prev, forkParts(rig));
  expect(branch).not.toBe(prev);

  // The file the fork wrote is the copy, exactly what it took.
  const first = rig.sessionFile(branch.sessionId)!;
  expect(first.title).toBe(`${title} (fork)`);
  expect(savedLike(first.messages)).toEqual(savedLike(rows));
  expect(savedLike(first.api)).toEqual(savedLike(api));

  // The branch's own save (the chat saves as things change) keeps the copy whole — the
  // fork note, the one row the branch adds, at its end.
  branch.save();
  const saved = rig.sessionFile(branch.sessionId)!;
  expect(saved.title).toBe(`${title} (fork)`);
  expect(savedLike(saved.messages)).toEqual(savedLike([...rows, { role: 'note', content: `Forked from "${title}"` }]));
  expect(savedLike(saved.api)).toEqual(savedLike(api));

  // Its journal opens where it came from.
  expect(rig.journal(branch.sessionId)[0]).toMatchObject({ t: 'start', id: branch.sessionId, 'fork-of': prev.sessionId });

  // The original is untouched: same session, same rows, same history.
  expect(prev.sessionId).not.toBe(branch.sessionId);
  expect(savedLike(prev.currentRows())).toEqual(savedLike(rows));
  expect(prev.api).toEqual(api);

  // Both go on — the branch runs a turn of its own, and so does the session left.
  await branch.send('and the branch?');
  expect(branch.api.at(-1)).toMatchObject({ role: 'assistant', content: 'The branch answers.' });
  await prev.send('and the original?');
  expect(prev.api.at(-1)).toMatchObject({ role: 'assistant', content: 'The original answers.' });
});

test('the fork says so', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'The fixture races.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  const prev = rig.conv;
  prev.save();
  const title = prev.title;

  const branch = rig.registry.forkOf(prev, forkParts(rig));

  // The branch's chat opens on where it came from — a fork is never silent.
  const notes = branch.currentRows().filter((m) => m.role === 'note').map((m) => String(m.content));
  expect(notes).toContain(`Forked from "${title}"`);
  expect(branch.currentRows().at(-1)).toMatchObject({ role: 'note', content: `Forked from "${title}"` });

  // And the person is told, in the original.
  expect(rig.toasts).toContain('Forked — /sessions lists both.');
});

test('a mid-turn fork leaves no orphaned pair and closes the turn', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'datetime', args: {} }], // turn 1: a call …
    [{ text: 'First done.' }], // … and the answer after its result
    // Turn 2 freezes mid-call: the call streamed, its result never came.
    [{ text: 'Looking closer.', tool: 'datetime', args: {} }, { hold: true }],
    [{ text: 'The fixture races.' }], // the original's answer, when its turn goes on
  );
  const rig = conversationRig(model);
  // Turn 1 leaves a whole call/result pair in the history; turn 2 freezes mid-call.
  await rig.conv.send('tell me about the fixture');
  const send = rig.conv.send('and now?');
  await rig.until(() => model.held);
  const prev = rig.conv;
  prev.save();

  const branch = rig.registry.forkOf(prev, forkParts(rig));
  const api = branch.api as unknown as Record<string, unknown>[];

  // The buried pair is there — and the check below is not vacuous.
  const asked = api.flatMap((m) => callIds(m));
  expect(asked.length).toBeGreaterThan(0);
  // Every call has its reply: the cut left no orphan of the call in flight.
  const answered = new Set(api.filter((m) => m.role === 'tool').map((m) => String(m.tool_call_id)));
  for (const id of asked) expect(answered.has(id)).toBe(true);
  // The pair that IS complete was kept, and the open turn is closed the way a stop
  // closes it — in the model's own voice.
  expect(api.some((m) => m.role === 'tool')).toBe(true);
  expect(api.at(-1)).toMatchObject({ role: 'assistant', content: STOPPED_TURN });

  // The original's turn still completes — the fork left it running where it ran, and
  // the branch stays where the fork took it.
  expect(prev.busy).toBe(true);
  const branchJson = JSON.stringify(branch.api);
  model.release();
  await send;
  expect(prev.api.at(-1)).toMatchObject({ role: 'assistant', content: 'The fixture races.' });
  expect(JSON.stringify(branch.api)).toBe(branchJson);
});

// The aside's rows are paired by `btwId` (btw.rig.test.ts keeps the same look-up).
const asideAnswerRow = (rig: Rig, btwId: string) =>
  rig.conv.messages.find((m) => m.role === 'btw-answer' && m.btwId === btwId) as Record<string, unknown> | undefined;

// The ask, and when its answer row has arrived (`duration` — or `error`).
function asideAsked(rig: Rig, question: string) {
  const { btwId } = rig.conv.askBtw(question);
  return {
    btwId,
    done: () => {
      const a = asideAnswerRow(rig, btwId);
      return !!a && (typeof a.duration === 'number' || typeof a.error === 'string');
    },
  };
}

// `btwFork`'s branch, failing the test where the call refused.
const forked = (rig: Rig, btwId: string) => {
  const out = rig.conv.btwFork(btwId);
  if (!out.ok) throw new Error(`btwFork refused: ${out.reason}`);
  return out.branch;
};

test('fork of an aside drops what the main line did after it', async () => {
  const model = new ScriptedModel();
  // The aside is answered out of a request stream of its own, so the main script's
  // turns stay the main line's in order.
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why does the fixture race?'));
  aside.script([{ text: 'Because the fixture races.' }]);
  model.script(
    [{ text: 'The fixture races in step two.' }], // turn 1 — the history before the question
    [{ text: 'Looking closer.', tool: 'datetime', args: {} }, { hold: true }], // turn 2, held while the aside is asked
    [{ text: 'Step two lands.', tool: 'datetime', args: {} }], // the turn runs on after it …
    [{ text: 'The answer completes.' }], // … and does two more steps
  );
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  const send = rig.conv.send('and now?');
  await rig.until(() => model.held);
  const ask = asideAsked(rig, 'why does the fixture race?');
  await rig.until(ask.done);
  model.release();
  await send; // the turn ran its two steps after the question and ended

  // What the main line did after the question is on the record now — and stays behind.
  const apiAfter = JSON.stringify(rig.conv.api);
  const historyAfter = JSON.stringify(rig.conv.sentHistory());
  const rows = rig.conv.messages;
  const qRow = rows.find((m) => m.role === 'btw' && m.btwId === ask.btwId)!;
  const aRow = rows.find((m) => m.role === 'btw-answer' && m.btwId === ask.btwId)!;
  const qi = rows.indexOf(qRow);

  const branch = forked(rig, ask.btwId);
  expect(branch).not.toBe(rig.conv);
  // The branch's newest exchange is the Q&A itself — the question without its `/btw`
  // syntax — over the history as it stood at the question, the open turn closed the way
  // a stop closes it. Nothing the main line did after the question is in it.
  expect((branch.api as unknown as Record<string, unknown>[]).map((m) => [m.role, m.content])).toEqual([
    ['user', 'tell me about the fixture'],
    ['assistant', 'The fixture races in step two.'],
    ['user', 'and now?'],
    ['assistant', STOPPED_TURN],
    ['user', 'why does the fixture race?'],
    ['assistant', 'Because the fixture races.'],
  ]);
  // The pair is in the branch's history once — never a duplicate.
  expect(branch.api.filter((m) => m.role === 'user' && m.content === 'why does the fixture race?')).toHaveLength(1);
  const branchApi = JSON.stringify(branch.api);
  for (const after of ['Looking closer.', 'Step two lands.', 'The answer completes.']) expect(branchApi).not.toContain(after);

  // The display rows are the pre-question rows plus the two `‡` rows, exactly as the
  // chat draws them — and nothing the turn drew after them.
  expect(branch.title).toBe('why does the fixture race?');
  expect(savedLike(branch.messages)).toEqual(savedLike([
    ...rows.slice(0, qi), qRow, aRow,
    { role: 'note', content: `Forked from "${rig.conv.title}"` },
  ]));
  const branchRows = JSON.stringify(branch.messages);
  for (const after of ['Step two lands.', 'The answer completes.']) expect(branchRows).not.toContain(after);

  // The conversation the aside was asked in is left byte-untouched — its history goes
  // on exactly as the turn left it.
  expect(JSON.stringify(rig.conv.api)).toBe(apiAfter);
  expect(JSON.stringify(rig.conv.sentHistory())).toBe(historyAfter);
});

test('fork of an aside asked mid-call has no orphaned pair and a closed turn', async () => {
  const model = new ScriptedModel();
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why does the fixture race?'));
  aside.script([{ text: 'Because the fixture races.' }]);
  model.script(
    [{ tool: 'datetime', args: {} }], // turn 1: a call …
    [{ text: 'First done.' }], // … and its answer: a whole pair buried in the history
    [{ text: 'Looking closer.', tool: 'datetime', args: {} }, { hold: true }], // turn 2 freezes mid-call
    [{ text: 'The fixture races.' }], // its own answer, when the turn goes on
  );
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  const send = rig.conv.send('and now?');
  await rig.until(() => model.held);
  // The aside, asked while the turn's call is in flight, forks at once.
  const ask = asideAsked(rig, 'why does the fixture race?');
  await rig.until(ask.done);

  const branch = forked(rig, ask.btwId);
  const api = branch.api as unknown as Record<string, unknown>[];

  // The buried pair is there — and the check below is not vacuous.
  const asked = api.flatMap((m) => callIds(m));
  expect(asked.length).toBeGreaterThan(0);
  // Every call has its reply: the cut left no orphan of the call in flight.
  const answered = new Set(api.filter((m) => m.role === 'tool').map((m) => String(m.tool_call_id)));
  for (const id of asked) expect(answered.has(id)).toBe(true);
  // The open turn is closed in the model's own voice — above the exchange that follows.
  expect(api.at(-3)).toMatchObject({ role: 'assistant', content: STOPPED_TURN });
  expect(api.at(-2)).toMatchObject({ role: 'user', content: 'why does the fixture race?' });
  expect(api.at(-1)).toMatchObject({ role: 'assistant', content: 'Because the fixture races.' });

  // The original's turn still completes — the fork left it running where it ran, and
  // the branch stays where the fork took it.
  expect(rig.conv.busy).toBe(true);
  const branchJson = JSON.stringify(branch.api);
  model.release();
  await send;
  expect(rig.conv.api.at(-1)).toMatchObject({ role: 'assistant', content: 'The fixture races.' });
  expect(JSON.stringify(branch.api)).toBe(branchJson);
});

test('a fork starts with no outcome — the branch declares its own work, the parent keeps its', async () => {
  const model = new ScriptedModel();
  const aside = model.when((req) => String(req.messages.at(-1)?.content ?? '').includes('why does the fixture race?'));
  aside.script([{ text: 'Because the fixture races.' }]);
  model.script([{ text: 'The fixture races in step two.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('tell me about the fixture');
  const prev = rig.conv;
  prev.setOutcome({ status: 'done', artifact: '!123', summary: 'the parent finished' });
  prev.save();

  const ask = asideAsked(rig, 'why does the fixture race?');
  await rig.until(ask.done);
  const btwBranch = forked(rig, ask.btwId);
  const slashBranch = rig.registry.forkOf(prev, forkParts(rig));

  // The branch's own work has not declared anything: the parent's terminal state is not
  // the branch's, whatever the rows it copied said.
  for (const branch of [btwBranch, slashBranch]) {
    expect(branch.outcome).toBeUndefined();
    expect(rig.sessionFile(branch.sessionId!)?.outcome).toBeUndefined();
  }
  // The parent keeps what it declared.
  expect(prev.outcome).toMatchObject({ status: 'done', artifact: '!123', summary: 'the parent finished' });
  expect(rig.sessionFile(prev.sessionId!)?.outcome).toMatchObject({ status: 'done', artifact: '!123' });
});

// (final fixes, item 2) A fork carries the conversation's words and never the sleeping
// subtree: the children's saved ids claim the record where it lies, and a branch's id
// would orphan it. The original keeps its own.
test('a fork drops the sleeping subtree: the branch saves and restores with none', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'ok' }]);
  const w = model.when((req) => String(req.messages.find((m) => m.role === 'system')?.content ?? '').includes("The person's task: watch it") && (req as { stream?: boolean }).stream === true);
  w.script([{ hold: true }, { text: 'never' }]);
  const rig = conversationRig(model, { inbox: true, ai: { backgroundFollowUp: false } });
  await rig.conv.send('go');
  const journalId = rig.conv.journal({ t: 'row', role: 'user', text: 'q' }, { person: true });
  const r = scheduleChild({ kind: 'subagent', label: 'watcher', prompt: 'watch it', by: 'model' }, 0, {
    startChild: (sp) => rig.conv.startChild(sp, journalId), slots: rig.registry.children,
    showMessage: rig.services.showMessage, pushLog: rig.services.pushLog, notify: () => {},
  });
  if ('refused' in r) throw new Error(`refused: ${r.refused}`);
  const child = r.child;
  await rig.until(() => w.held, 5_000);
  child.stopSubtree('x');
  await rig.until(() => child.idle, 5_000);
  rig.conv.save();
  expect(rig.sessionFile(rig.conv.sessionId!)!.children).toHaveLength(1);

  const branch = rig.registry.forkOf(rig.conv, forkParts(rig));
  // The branch's file carries no subtree, and none is rebuilt under it...
  expect(rig.sessionFile(branch.sessionId!)!.children).toBeUndefined();
  expect(branch.children.size).toBe(0);
  // ...while the original keeps its sleeping one, saved and live.
  expect(rig.sessionFile(rig.conv.sessionId!)!.children).toHaveLength(1);
  expect(rig.conv.children.has(child)).toBe(true);
});
