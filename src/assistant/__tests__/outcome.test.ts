// `set_outcome` — how the agent's work ended, declared as a field of the session
// (docs/flow-assist-server-client-design-2026-12-01.md, "Done is an artifact"): the
// declaration lives on the Conversation, the conversation journals one note row, and
// the `at` stamp is the conversation's own. The model's arguments are hostile input
// like every other tool's and are checked against the schema before the call runs.
import { afterEach, expect, test } from 'bun:test';
import { execChatTool, assembleToolRegistry, chatToolDefs } from '../../loader/tools.ts';
import { toolArgsError } from '../tool-args.ts';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { homeIn } from '../../__tests__/helpers/session-files.ts';
import { saveSession } from '../sessions.ts';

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
  for (const args of [{ status: 'done', summary: long }, { status: 'done', artifact: long }]) {
    const res = await execChatTool('set_outcome', args, { setOutcome });
    expect(String(res)).toContain('300');
  }
  expect(ran).toEqual([]);
  // A caller with no session to record in (a bare run) is told so, not left guessing.
  expect(String(await execChatTool('set_outcome', { status: 'done' }, {}))).toContain('no session');
});
