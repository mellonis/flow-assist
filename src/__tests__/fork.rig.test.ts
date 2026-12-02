// `/fork` — a branch of the conversation (conversationRig): `forkOf` copies what the
// conversation holds into a session of its own beside it, says where it came from (the
// branch's journal opens `parent: <the session it left>`, its chat one note, the person
// one toast in the original), and never disturbs what it branches from — a turn in
// flight goes on there, and the branch starts from what is complete (`closeOpenTurn` of
// a `cleanCutApi` tail: no call without its result, the turn closed the way a stop
// closes it).
import { afterEach, expect, test } from 'bun:test';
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
  expect(rig.journal(branch.sessionId)[0]).toMatchObject({ t: 'start', id: branch.sessionId, parent: prev.sessionId });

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
