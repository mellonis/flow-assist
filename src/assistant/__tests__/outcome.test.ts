// `set_outcome` — how the agent's work ended, declared as a field of the session
// (docs/flow-assist-server-client-design-2026-12-01.md, "Done is an artifact"): the
// declaration lives on the Conversation, the conversation journals one note row, and
// the `at` stamp is the conversation's own. The model's arguments are hostile input
// like every other tool's and are checked against the schema before the call runs.
import { afterEach, expect, test } from 'bun:test';
import { execChatTool, assembleToolRegistry, chatToolDefs } from '../../loader/tools.ts';
import { toolArgsError } from '../tool-args.ts';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { firstUser, type RecordedRequest, ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { homeIn } from '../../__tests__/helpers/session-files.ts';
import { loadSession, saveSession } from '../sessions.ts';
import { buildSecretSet, setActiveSecrets } from '../secrets.ts';
import { OUTCOME_TEXT_MAX, outcomeStamps } from '../outcome.ts';
import { MEMORY_TEXT_MAX } from '../../runtime/services/memory.ts';

afterEach(() => { closeRigs(); });

// A session whose model declares its outcome through the real core tool, then answers.
async function declared(...calls: { status: string; artifact?: string; summary?: string }[]) {
  const model = new ScriptedModel();
  model.script(...calls.map((args) => [{ tool: 'set_outcome', args }]), [{ text: 'Declared.' }]);
  const rig = conversationRig(model, { ai: { backgroundFollowUp: false } });
  rig.registry.show(rig.conv);
  const before = Date.now();
  await rig.conv.send('finish the job');
  await rig.idle();
  return { rig, before };
}

const noteLines = (rig: ReturnType<typeof conversationRig>) =>
  rig.journal().filter((e) => e.t === 'row' && e.role === 'note').map((e) => String(e.text));

test('set_outcome records the declaration on the conversation and journals one note', async () => {
  const { rig } = await declared({ status: 'done', artifact: '!123' });
  expect(rig.conv.outcome).toMatchObject({ status: 'done', artifact: '!123' });
  // The stamp is the conversation's: a full ISO instant, never the model's words.
  expect(rig.conv.outcome!.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  // ONE note row in the journal — the conversation's own record of the declaration.
  expect(noteLines(rig)).toEqual(['Outcome: done · !123']);
  // The person reads the line; the model reads only the tool's result.
  expect(rig.conv.currentRows().filter((m) => m.role === 'note').map((m) => String(m.content))).toEqual(['Outcome: done · !123']);
  const results = rig.conv.api.filter((m) => m.role === 'tool');
  expect(String(results.at(-1)?.content)).toContain('Outcome recorded: done');
  // Display-only: the note never joins the model's history.
  expect(rig.conv.api.some((m) => m.role === 'note')).toBe(false);
});

test('a second declaration wins; the at-stamp is the conversation\'s own', async () => {
  const { rig, before } = await declared(
    { status: 'done', artifact: '!123' },
    { status: 'failed', summary: 'npm login refused' },
  );
  // The later word replaces the earlier one whole, artifact included.
  expect(rig.conv.outcome).toMatchObject({ status: 'failed', summary: 'npm login refused' });
  expect(rig.conv.outcome!.artifact).toBeUndefined();
  // The conversation stamped it, at the moment it was declared.
  const at = Date.parse(rig.conv.outcome!.at);
  expect(at).toBeGreaterThanOrEqual(before);
  expect(at).toBeLessThanOrEqual(Date.now());
  // One note row per declaration, the later one last.
  expect(noteLines(rig)).toEqual(['Outcome: done · !123', 'Outcome: failed · npm login refused']);
});

test('the outcome rides the session file: save and reload keeps it', async () => {
  const { rig } = await declared({ status: 'done', artifact: '!123', summary: 'all green' });
  const id = rig.conv.sessionId;
  rig.conv.save();
  const saved = rig.sessionFile(id);
  expect(saved?.outcome).toEqual(rig.conv.outcome);
  // Opened again — a restart — the session still says how its work ended.
  const again = rig.open(id);
  expect(again.outcome).toEqual(saved!.outcome);
  expect(again.outcome).toMatchObject({ status: 'done', artifact: '!123', summary: 'all green' });
});

test('a save-fingerprint fork keeps the latest declaration and leaves the parent its own', async () => {
  const { rig } = await declared({ status: 'done', artifact: '!123' });
  const id = rig.conv.sessionId;
  rig.conv.save();
  // The file moves under the conversation: the next save forks instead of overwriting.
  const home = homeIn(rig.sessionsDir!, id)!;
  saveSession(home, { ...rig.sessionFile(id)!, title: 'someone else' });
  rig.conv.setOutcome({ status: 'failed', summary: 'npm login refused' });
  rig.conv.save();
  expect(rig.conv.sessionId).not.toBe(id);
  // The fork holds the conversation as it is — the latest declaration, never the one
  // the parent file stood at.
  expect(rig.sessionFile(rig.conv.sessionId!)?.outcome).toMatchObject({ status: 'failed', summary: 'npm login refused' });
  // The parent keeps what it last said; nothing of the fork's declaration reaches it.
  expect(rig.sessionFile(id)?.outcome).toMatchObject({ status: 'done', artifact: '!123' });
});

test('hostile arguments are refused by the schema before the tool runs', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as never });
  const def = chatToolDefs().find((t) => t.function.name === 'set_outcome');
  expect(def).toBeDefined();
  const schema = def!.function.parameters;
  // The status union is closed and required; a time is never the model's to send.
  expect(toolArgsError('set_outcome', schema, { status: 'maybe' })).toContain('status');
  expect(toolArgsError('set_outcome', schema, {})).toContain('missing required parameter `status`');
  expect(toolArgsError('set_outcome', schema, { status: 'done', at: '1999-01-01T00:00:00.000Z' })).toContain('unknown parameter `at`');
  expect(toolArgsError('set_outcome', schema, { status: 'done', artifact: '!123', summary: 'ok' })).toBeNull();
});

test('an artifact or a summary over the cap is refused, and nothing is recorded', async () => {
  assembleToolRegistry({ plugins: [], config: {}, repo: { list: async () => [] } as never });
  const ran: unknown[] = [];
  const setOutcome = (o: unknown) => { ran.push(o); };
  const long = 'x'.repeat(301);
  // 151 emoji are 302 characters to the measure memory counts by and 151 code points:
  // one measure of "one short line" runs through the host, and this holds the cap to it.
  for (const args of [{ status: 'done', summary: long }, { status: 'done', artifact: long }, { status: 'done', summary: '👍'.repeat(151) }]) {
    const res = await execChatTool('set_outcome', args, { setOutcome });
    expect(String(res)).toContain('300');
  }
  expect(ran).toEqual([]);
  // A caller with no session to record in (a bare run) is told so, not left guessing.
  expect(String(await execChatTool('set_outcome', { status: 'done' }, {}))).toContain('no session');
  // One measure of "one short line" runs through the host: the outcome's cap IS the
  // memory entry's, so the two never drift apart.
  expect(OUTCOME_TEXT_MAX).toBe(MEMORY_TEXT_MAX);
});

// The tool names a request offered the model — the wire is the boundary the
// withholding draws (`withholdTools` keeps a name out of `toolByName`, the catalog
// and the request).
const offered = (req: RecordedRequest) => ((req.tools ?? []) as { function: { name: string } }[]).map((t) => t.function.name);

test('a task child is not offered set_outcome at all, and records no outcome', async () => {
  const model = new ScriptedModel();
  const task = model.when((req) => firstUser(req).includes('TASK:'));
  // The model tries to declare anyway; nothing may come of it.
  task.script([{ tool: 'set_outcome', args: { status: 'done', artifact: '!123' } }], [{ text: 'Ran.' }]);
  model.script([{ text: 'Starting.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('start the task');
  await rig.idle();
  const started = rig.conv.startChild({ kind: 'task', label: 'job', prompt: 'TASK: run the linter', by: 'person' }, 'job');
  if ('refused' in started) throw new Error(started.refused);
  await started.child.send('TASK: run the linter');
  await rig.until(() => !started.child.busy);
  // The session the work is for keeps the declaration's tool; the child is offered
  // none of it — a tool that can never work is not offered.
  expect(offered(model.requests[0]!)).toContain('set_outcome');
  expect(offered(task.requests[0]!)).not.toContain('set_outcome');
  // A call the tool list never held answers so, without running.
  const tried = started.child.api.find((m) => m.role === 'tool');
  expect(String(tried?.content)).toContain('Unknown tool');
  // A child's word about its work is its report — never the session's outcome.
  expect(started.child.outcome).toBeUndefined();
});

test('a one-shot run is not offered set_outcome at all, and records no outcome', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', artifact: '!123' } }], [{ text: 'Ran.' }]);
  const rig = conversationRig(model, { kind: 'oneshot', policy: { kind: 'none' } });
  await rig.conv.send('run the linter once');
  await rig.idle();
  // A one-shot run keeps no session — there is nowhere to record one.
  expect(offered(model.requests[0]!)).not.toContain('set_outcome');
  expect(rig.conv.outcome).toBeUndefined();
});

test('the conversation owns the declaration\'s shape: one clean line within the cap', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Hi.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go');
  await rig.idle();
  // A break the caller wrote becomes a space — the note row and the mirror draw a line.
  rig.conv.setOutcome({ status: 'done', artifact: 'a\nb' });
  expect(rig.conv.outcome).toMatchObject({ status: 'done', artifact: 'a b' });
  expect(noteLines(rig)).toEqual(['Outcome: done · a b']);
  // A value over the cap is refused whole, and the declaration earlier stands as it did.
  expect(() => rig.conv.setOutcome({ status: 'failed', summary: 'x'.repeat(301) })).toThrow('300');
  expect(rig.conv.outcome).toMatchObject({ status: 'done', artifact: 'a b' });
  expect(rig.conv.outcome!.summary).toBeUndefined();
});

test('the note row redacts a secret and carries no control character', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Hi.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go');
  await rig.idle();

  // The note row is a display choke point like every other: a secret the model wrote
  // into a declaration is marked on the screen, never printed.
  const token = 'sk-live-0123456789abcdef';
  setActiveSecrets(buildSecretSet({}, { WIKI_TOKEN: token }));
  try {
    rig.conv.setOutcome({ status: 'done', artifact: `draft ${token}`, summary: `use ${token}` });
    const line = String(rig.conv.currentRows().filter((m) => m.role === 'note').at(-1)?.content);
    expect(line).toContain('‹secret');
    expect(line).not.toContain(token);
    // The journal keeps the same line the screen drew.
    expect(noteLines(rig).at(-1)).toBe(line);
  } finally {
    setActiveSecrets(null);
  }

  // A control character is stripped when the declaration enters, so a terminal never
  // receives the row the model tried to write.
  rig.conv.setOutcome({ status: 'done', summary: '\u001b[31mred\u001b[0m' });
  expect(rig.conv.outcome!.summary).toBe('[31mred [0m');
  const line = String(rig.conv.currentRows().filter((m) => m.role === 'note').at(-1)?.content);
  expect(line).not.toContain('\u001b');
  expect(line).toContain('[31mred');
});

test('a saved outcome is read only where it holds the shape the mirror relies on', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Hi.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go');
  await rig.idle();
  rig.conv.setOutcome({ status: 'done', artifact: '!123' });
  rig.conv.save();
  const id = rig.conv.sessionId;
  const home = homeIn(rig.sessionsDir!, id)!;
  const file = rig.sessionFile(id)!;
  const at = new Date().toISOString();
  // A break in a hand-edited line becomes a space — clean symmetrical with the writer.
  saveSession(home, { ...file, outcome: { status: 'done', artifact: 'a\nb', at } });
  expect(loadSession(home, id)!.outcome).toMatchObject({ status: 'done', artifact: 'a b', at });
  // A value over the cap reads as no declaration at all...
  saveSession(home, { ...file, outcome: { status: 'done', summary: 'x'.repeat(301), at } });
  expect(loadSession(home, id)!.outcome).toBeUndefined();
  // ...and one within it, kept.
  saveSession(home, { ...file, outcome: { status: 'done', summary: 'x'.repeat(300), at } });
  expect(loadSession(home, id)!.outcome).toMatchObject({ summary: 'x'.repeat(300) });
  // The stamp is the conversation's own shape — any other reads as no declaration.
  saveSession(home, { ...file, outcome: { status: 'done', artifact: '!123', at: 'yesterday' } });
  expect(loadSession(home, id)!.outcome).toBeUndefined();
});

test('a fresh conversation starts with no outcome', async () => {
  const { rig } = await declared({ status: 'done', artifact: '!123' });
  expect(rig.conv.outcome).toBeDefined();
  // A conversation of its own (/clear, /new) carries none: the declaration lives on
  // its conversation, never in state riding into the next one.
  expect(rig.fresh().outcome).toBeUndefined();
});

test('the ledger stamps lead the line, recovered first', () => {
  expect(outcomeStamps({})).toBe('');
  expect(outcomeStamps({ caughtUp: true })).toBe('caught up — ');
  expect(outcomeStamps({ recovered: true })).toBe('recovered — ');
  // Both stamps: the order every renderer shares is `recovered`, then `caught up`.
  expect(outcomeStamps({ caughtUp: true, recovered: true })).toBe('recovered, caught up — ');
});

test('a run\'s stamps ride the declaration into the session file', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'Hi.' }]);
  const rig = conversationRig(model);
  await rig.conv.send('go');
  await rig.idle();
  // The launch's ledger flags reach the declaration through the conversation, and the
  // saved session keeps them beside the status — the picker reads the same stamp.
  rig.conv.caughtUp = true;
  rig.conv.recovered = true;
  rig.conv.setOutcome({ status: 'done', summary: 'done' });
  expect(rig.conv.outcome).toMatchObject({ status: 'done', caughtUp: true, recovered: true });
  rig.conv.save();
  const again = rig.open(rig.conv.sessionId!);
  expect(again.outcome).toMatchObject({ status: 'done', caughtUp: true, recovered: true });
});
