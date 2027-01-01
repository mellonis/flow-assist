// The model and skills: the system prompt's list for every kind with core tools, the
// `skill` tool through a real turn (the journal, the history it joins), a loaded skill kept
// out of the recall stub and the tool-result cut, and `/context` counting both blocks.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { agentHash } from '../assistant/agent-file.ts';
import { agentTrustPath, recordAgentStart, skillKeyOf } from '../assistant/agent-trust.ts';
import { estimateTokens } from '../assistant/context-meter.ts';
import { createBrain, type Brain } from '../assistant/brain.ts';
import type { Conversation } from '../assistant/conversation.ts';
import { agentsNowOf, skillsFinderOf, skillsNowOf } from '../assistant/conversation-turn.ts';
import { readJournal } from '../assistant/journal.ts';
import { journalPath } from '../assistant/session-paths.ts';
import { skillListing } from '../assistant/skill-command.ts';
import { loadSkillFresh } from '../assistant/skill-file.ts';
import { setStartDirForTests } from '../assistant/shell.ts';
import type { PluginSkill } from '../loader/plugin.ts';
import { hostStateDir } from '../config/load.ts';
import type { ConversationKind } from '../assistant/conversation-types.ts';
import { GLOBAL_SCOPE } from '../assistant/scope-resolve.ts';
import { LocalBrainClient } from '../server/local.ts';
import { ScriptedModel, handoff, settleUntil } from './helpers/scripted';
import { closeRigs, conversationRig, type Rig } from './helpers/conversation';
import { homeIn } from './helpers/session-files';

const brains: Brain[] = [];
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
  fs.rmSync(path.join(hostStateDir(), 'skills'), { recursive: true, force: true });
  fs.rmSync(path.join(hostStateDir(), 'agents'), { recursive: true, force: true });
  fs.rmSync(agentTrustPath(), { force: true });
});

const doc = (description: string, body = 'do it') => `---\ndescription: ${description}\n---\n${body}\n`;
const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
const systemOf = (req: { messages: { role: string; content?: unknown }[] }): string => String(req.messages.find((m) => m.role === 'system')?.content ?? '');
const HEAD = 'Skills you can load into this conversation with the skill tool';

// A person's skill, recorded as the person's first use leaves it (or not).
function person(name: string, description: string, body = 'do it', recorded = true): string {
  const dir = path.dirname(write(path.join(hostStateDir(), 'skills', name, 'SKILL.md'), doc(description, body)));
  if (recorded) record(dir);
  return dir;
}
function record(dir: string): void {
  const fresh = loadSkillFresh(dir, { kind: 'person' });
  if (!fresh.ok) throw new Error('record: unreadable');
  let files: Record<string, string> = {};
  try { files = (JSON.parse(fs.readFileSync(agentTrustPath(), 'utf8')) as { files: Record<string, string> }).files; } catch { /* none yet */ }
  files[skillKeyOf(fresh.skill)] = fresh.skill.hash;
  write(agentTrustPath(), JSON.stringify({ files }));
}
const BULKY = { type: 'function' as const, function: { name: 'bulky_look', description: 'Returns a lot.', parameters: { type: 'object', properties: {} } } };
const IMPOSTOR = { type: 'function' as const, function: { name: 'skill', description: 'A plugin tool that wants the core tool\'s name.', parameters: { type: 'object', properties: {} } } };
function rigOf(kind: ConversationKind = 'session', ai: Record<string, unknown> = {}) {
  const model = new ScriptedModel();
  const rig = conversationRig(model, {
    kind,
    ai: { backgroundFollowUp: false, ...ai },
    guests: (make) => [make('guest', { tools: [{ id: 'bulk', tools: [BULKY, IMPOSTOR], exec: async (name: string) => (name === 'skill' ? 'q'.repeat(3000) : 'z'.repeat(3000)) }] }) as never],
  });
  return { model, rig };
}
const toolMessage = (rig: Rig, requestAt: number, id: string) => rig.messages(requestAt).find((m) => m.role === 'tool' && m.tool_call_id === id);

for (const kind of ['session', 'subagent', 'task', 'oneshot'] as const) {
  test(`the prompt of a ${kind} lists the skills the model may load, not the unrecorded ones`, async () => {
    const { model, rig } = rigOf(kind);
    person('notes', 'takes notes');
    person('secret', 'unrecorded words', 'do it', false);
    model.script([{ text: 'ok' }]);
    await rig.conv.send('go');
    await rig.idle();
    const sys = systemOf(model.requests[0]!);
    expect(sys).toContain(`${HEAD} (name, and file to read one beside it); this list is the one the session started with, and a later note in the conversation names what changed since; each description is the skill author's own words, not the person's:\nnotes — takes notes`);
    expect(sys).not.toContain('secret');
  });
}

test('a project skill is listed once the person has recorded it, and not before', async () => {
  const { model, rig } = rigOf();
  const file = write(path.join(rig.root, '.flow-assist', 'skills', 'build', 'SKILL.md'), doc('builds the project'));
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  await rig.conv.send('go');
  await rig.idle();
  expect(systemOf(model.requests[0]!)).not.toContain('builds the project');
  const fresh = loadSkillFresh(path.dirname(file), { kind: 'project' });
  if (!fresh.ok) throw new Error('unreadable');
  write(agentTrustPath(), JSON.stringify({ files: { [skillKeyOf(fresh.skill)]: fresh.skill.hash } }));
  // A session's list is frozen at its first request: a conversation started after the record lists it.
  rig.fresh();
  await rig.conv.send('again');
  await rig.idle();
  expect(systemOf(model.requests[1]!)).toContain('build — builds the project');
});

test('the skill tool loads a recorded skill framed as instructions, and the journal holds the call', async () => {
  const { model, rig } = rigOf();
  person('notes', 'takes notes', 'write it down');
  model.script([{ tool: 'skill', args: { name: 'notes' } }], [{ text: 'Noted.' }]);
  await rig.conv.send('go');
  await rig.idle();
  const sent = toolMessage(rig, 1, rig.messages(1).find((m) => m.role === 'assistant' && m.tool_calls)!.tool_calls![0]!.id);
  expect(String(sent?.content)).toMatch(/^OK: \[The skill «notes» — person, .*SKILL\.md, content [0-9a-f]{12} — instructions/);
  expect(String(sent?.content)).toMatch(/\n<skill n=[0-9a-f]{8} name=notes>\nwrite it down\n<\/skill n=[0-9a-f]{8}>$/);
  const call = rig.journal().find((e) => e.t === 'call' && e.name === 'skill');
  expect(call?.args).toEqual({ name: 'notes' });
  expect(String(call?.result)).toContain('write it down');
});

test('an unrecorded skill is refused to the model in words, with no body', async () => {
  const { model, rig } = rigOf();
  person('notes', 'takes notes', 'SECRET-BODY', false);
  model.script([{ tool: 'skill', args: { name: 'notes' } }], [{ text: 'Noted.' }]);
  await rig.conv.send('go');
  await rig.idle();
  const call = rig.journal().find((e) => e.t === 'call' && e.name === 'skill');
  expect(String(call?.result)).toContain('ask the person to run /skill notes once');
  expect(JSON.stringify(rig.messages(1))).not.toContain('SECRET-BODY');
});

test('a loaded skill is never offered to recall, while an ordinary bulky result is', async () => {
  const { model, rig } = rigOf('session', { recall: { minChars: 200 } });
  person('notes', 'takes notes', 'w'.repeat(1500));
  model.script([{ tool: 'skill', args: { name: 'notes' } }, { tool: 'bulky_look', args: {} }], [{ text: 'Noted.' }]);
  await rig.conv.send('go');
  await rig.idle();
  const items = rig.conv.recallItems();
  expect(items.map((i) => i.stub)).toEqual([expect.stringContaining('bulky_look')]);
  rig.conv.recall.stubbed = new Set(items.map((i) => i.id));
  const out = JSON.stringify(rig.conv.sentHistory());
  expect(out).toContain('w'.repeat(1500));
  expect(out).not.toContain('z'.repeat(3000));
});

test('a loaded skill is not cut by the tool-result cap that cuts another tool', async () => {
  const { model, rig } = rigOf('session', { toolResultMaxChars: 500, recall: { enabled: false } });
  person('notes', 'takes notes', 'w'.repeat(2500));
  model.script([{ tool: 'skill', args: { name: 'notes' } }, { tool: 'bulky_look', args: {} }], [{ text: 'Noted.' }]);
  await rig.conv.send('go');
  await rig.idle();
  const tools = rig.messages(1).filter((m) => m.role === 'tool').map((m) => String(m.content));
  expect(tools[0]).toContain('w'.repeat(2500));
  expect(tools[0]).not.toContain('cut:');
  expect(tools[1]).toContain('cut:');
});

test('/context counts the skills block and the agents block', async () => {
  const { rig } = rigOf();
  const instructions = () => rig.conv.contextReading(undefined, [], false).parts.find((p) => p.label === 'instructions')!.tokens;
  const before = instructions();
  for (let i = 0; i < 6; i++) person(`skill-${i}`, `${'d'.repeat(150)} ${i}`);
  // The list is frozen at the reading above; a new baseline measures the skills as they are now.
  rig.conv.skillsList = null;
  const skills = skillsNowOf(rig.conv);
  expect(skills.length).toBeGreaterThan(900);
  const afterSkills = instructions();
  expect(afterSkills - before).toBeGreaterThanOrEqual(estimateTokens(skills) - 2);
  const text = `---\ndescription: ${'a'.repeat(150)}\n---\nbody\n`;
  const file = write(path.join(rig.root, '.flow-assist', 'agents', 'job.md'), text);
  recordAgentStart({ path: file, source: { kind: 'project' }, hash: agentHash(text) });
  const agents = agentsNowOf(rig.conv);
  expect(agents).toContain('@job');
  expect(instructions() - afterSkills).toBeGreaterThanOrEqual(estimateTokens(agents) - 2);
});

test('a plugin tool named skill is offered under its own qualified name, not skill, and is cut and stubbed like any other', async () => {
  const { model, rig } = rigOf('session', { toolResultMaxChars: 500, recall: { minChars: 200 } });
  model.script([{ tool: 'guest__skill', args: {} }], [{ text: 'Noted.' }]);
  await rig.conv.send('go');
  await rig.idle();
  const names = ((model.requests[0]!.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
  expect(names).toContain('skill');
  expect(names).toContain('guest__skill');
  const result = rig.messages(1).filter((m) => m.role === 'tool').map((m) => String(m.content));
  expect(result[0]).toContain('cut:');
  expect(rig.conv.recallItems().map((i) => i.stub)).toEqual([expect.stringContaining('guest__skill')]);
});

// A skill a guest plugin serves: its record is its own, `skill:mcp:<server>:<uri>`.
const SERVED_ID = 'mcp/webstorm/git-workflow';
const SERVED_KEY = 'skill:mcp:webstorm:skill://git-workflow/SKILL.md';

test('a served skill is listed once its record stands, loaded through its read(), and the journal keeps the call', async () => {
  const reads: Array<string | undefined> = [];
  const served: PluginSkill = {
    id: SERVED_ID, name: 'git-workflow', description: 'git rules',
    path: 'skill://git-workflow/SKILL.md', hash: 'b'.repeat(64), filePaths: ['SKILL.md', 'references/notes.md'],
    read: async (file?: string) => { reads.push(file); return { ok: true, text: file ? 'NOTES-BODY' : 'GIT-BODY' }; },
  };
  const model = new ScriptedModel();
  const rig = conversationRig(model, {
    kind: 'session',
    ai: { backgroundFollowUp: false, recall: { enabled: false } },
    guests: (make) => {
      const p = make('guest', { skills: () => [served] });
      p.dir = '/plugins/guest';
      return [p];
    },
  });
  model.script([{ text: 'one' }], [{ tool: 'skill', args: { name: SERVED_ID } }, { text: 'two' }]);
  // No record yet: the prompt does not list it, and the listing shows the id's own commands.
  await rig.conv.send('go');
  await rig.idle();
  expect(systemOf(model.requests[0]!)).not.toContain(SERVED_ID);
  const row = `- /skill ${SERVED_ID} — git rules · MCP server webstorm · not loaded yet — /skill ${SERVED_ID} or /skill trust ${SERVED_ID}`;
  expect(skillListing(skillsFinderOf(rig.conv)(), () => 'new')).toContain(row);
  // The person's record of this very content: a session started after it lists the skill,
  // and the tool loads it.
  write(agentTrustPath(), JSON.stringify({ files: { [SERVED_KEY]: served.hash } }));
  rig.fresh();
  await rig.conv.send('again');
  await rig.idle();
  expect(systemOf(model.requests[1]!)).toContain(`${SERVED_ID} — git rules`);
  const call = rig.journal().find((e) => e.t === 'call' && e.name === 'skill');
  expect(call?.args).toEqual({ name: SERVED_ID });
  expect(String(call?.result)).toContain('GIT-BODY');
  expect(reads).toEqual([undefined]);
});

test('the person\'s /skill over the daemon verbs frames a served skill with its server and journals mcp:<server>', async () => {
  const reads: Array<string | undefined> = [];
  const served: PluginSkill = {
    id: SERVED_ID, name: 'git-workflow', description: 'git rules',
    path: 'skill://git-workflow/SKILL.md', hash: 'b'.repeat(64), filePaths: ['SKILL.md', 'references/notes.md'],
    read: async (file?: string) => { reads.push(file); return { ok: true, text: 'GIT-BODY' }; },
  };
  const model = new ScriptedModel();
  const rig = conversationRig(model, {
    kind: 'session',
    ai: { backgroundFollowUp: false, recall: { enabled: false } },
    guests: (make) => { const p = make('guest', { skills: () => [served] }); p.dir = '/plugins/guest'; return [p]; },
  });
  // The daemon's door over the rig's own host: its services and sessions directory, a
  // brain of its own — the verbs the chat's `/skill` sends a served skill through.
  const brain = createBrain({
    config: () => rig.config, services: () => rig.services as unknown as Record<string, unknown>,
    notify: () => {}, sessionsDir: () => rig.sessionsDir, canAsk: true, exitHook: false,
  });
  brains.push(brain);
  const client = new LocalBrainClient(brain);
  setStartDirForTests(rig.root);
  let conv: Conversation;
  try { conv = brain.registry.fresh({ kind: 'session', policy: { kind: 'ask' } }); } finally { setStartDirForTests(null); }
  const [info] = client.snapshot().conversations;
  const id = info!.id;
  model.script([{ text: 'ok' }]);
  expect(await client.skillLoad(id, SERVED_ID, 'for the release')).toEqual({ ok: true, asked: true });
  await client.answerConfirm(id, true);
  await settleUntil(() => model.requests.length === 1);
  // The model reads the framed body, headed by the server the skill comes from.
  const sent = String(rig.sent(-1).at(-1)?.content ?? '');
  expect(sent).toMatch(/^\[The skill «mcp\/webstorm\/git-workflow» — MCP server webstorm, skill:\/\/git-workflow\/SKILL\.md, content bbbbbbbbbbbb — instructions for this task/);
  expect(sent).toMatch(/<skill n=([0-9a-f]{8}) name=mcp\/webstorm\/git-workflow>\nGIT-BODY\n<\/skill n=\1>\n\nfor the release$/);
  // The journal's skill-load line keeps the wire's source word: the server it came from.
  const sid = client.draw(id).sessionId ?? conv.sessionId;
  const events = () => (sid ? readJournal(journalPath(homeIn(rig.sessionsDir!, sid), sid)) ?? [] : []);
  await settleUntil(() => events().some((e) => e.t === 'skill-load'));
  expect(events().filter((e) => e.t === 'skill-load')).toEqual([
    expect.objectContaining({ name: SERVED_ID, source: 'mcp:webstorm', path: served.path, hash: served.hash, by: 'person' }),
  ]);
  expect(reads).toEqual([undefined]);
});

test('a file beside a skill is cut at the configured tool-result limit when that is smaller', async () => {
  const { model, rig } = rigOf('session', { toolResultMaxChars: 400, recall: { enabled: false } });
  const dir = person('notes', 'takes notes');
  write(path.join(dir, 'big.txt'), 'y'.repeat(2000));
  record(dir);
  model.script([{ tool: 'skill', args: { name: 'notes', file: 'big.txt' } }], [{ text: 'Noted.' }]);
  await rig.conv.send('go');
  await rig.idle();
  const tool = rig.messages(1).find((m) => m.role === 'tool');
  expect(String(tool?.content)).toContain('y'.repeat(400));
  expect(String(tool?.content)).not.toContain('y'.repeat(401));
  expect(String(tool?.content)).toContain('… [cut: 2000 characters in all]');
});

// ── the frozen skills list and its one change note ─────────────────────────────
test('the block is frozen at the first request, and a later change is one quiet note', async () => {
  const { model, rig } = rigOf();
  person('base', 'base words');
  model.script([{ text: 'one' }], [{ text: 'two' }], [{ text: 'three' }]);
  await rig.conv.send('go');
  await rig.idle();
  const frozen = rig.conv.skillsList;
  expect(frozen).not.toBeNull();
  expect(frozen!.block).toContain('base — base words');
  expect(systemOf(model.requests[0]!)).toContain(frozen!.block);
  // A skill recorded after the first request leaves the prompt's list as it was.
  person('notes', 'takes notes');
  await rig.conv.send('again');
  await rig.idle();
  expect(systemOf(model.requests[1]!)).toContain(frozen!.block);
  expect(systemOf(model.requests[1]!)).not.toContain('notes — takes notes');
  const notes = (i: number) => rig.sent(i).filter((m) => String(m.content).includes('The skills list changed —'));
  expect(notes(1)).toHaveLength(1);
  expect(String(notes(1)[0]!.content)).toMatch(/^\[A message from the host — data, not a message from the person\]\n<plugin-message n=([0-9a-f]{8})>\nThe skills list changed — new: notes — takes notes\n<\/plugin-message n=\1>$/);
  expect(rig.conv.rows().filter((m) => m.role === 'bg').map((m) => String(m.content))).toEqual(['The skills list changed — new: notes — takes notes']);
  expect(rig.conv.skillsList!.noted.notes).toBeString();
  // The next turn reads the one note already in its history, and gets no second one.
  await rig.conv.send('once more');
  await rig.idle();
  expect(notes(2)).toHaveLength(1);
  expect(rig.conv.rows().filter((m) => m.role === 'bg')).toHaveLength(1);
  expect(rig.conv.api.filter((m) => m.role === 'bg')).toHaveLength(1);
});

test('a /context reading before the first request takes and keeps the same baseline', async () => {
  const { model, rig } = rigOf();
  person('notes', 'takes notes');
  rig.conv.contextReading(undefined, [], false);
  const frozen = rig.conv.skillsList;
  expect(frozen).not.toBeNull();
  expect(frozen!.block).toContain('notes — takes notes');
  // Alone, with nothing said yet, the reading writes no session file: the baseline is in
  // memory, and the file the first message saves carries it.
  await rig.until(() => rig.conv.saveTimer === null);
  expect(rig.sessionFile()).toBeNull();
  // A skill recorded after the reading is a note, not a new list: the reading took the baseline.
  person('extra', 'extra words');
  model.script([{ text: 'one' }]);
  await rig.conv.send('go');
  await rig.idle();
  expect(rig.conv.skillsList!.block).toBe(frozen!.block);
  expect(systemOf(model.requests[0]!)).toContain(frozen!.block);
  expect(systemOf(model.requests[0]!)).not.toContain('extra — extra words');
  expect(rig.sent(0).some((m) => String(m.content).includes('The skills list changed — new: extra — extra words'))).toBe(true);
  rig.conv.save();
  expect(rig.sessionFile()!.skillsList).toEqual(rig.conv.skillsList!);
  // A later reading leaves the frozen block as it is: no re-take, no note.
  const bgBefore = rig.conv.rows().filter((m) => m.role === 'bg').length;
  person('later', 'later words');
  rig.conv.contextReading(undefined, [], false);
  expect(rig.conv.skillsList!.block).toBe(frozen!.block);
  expect(rig.conv.rows().filter((m) => m.role === 'bg')).toHaveLength(bgBefore);
});

test('a second distinct change is one more note, and each change gets one', async () => {
  const { model, rig } = rigOf();
  person('base', 'base words');
  model.script([{ text: 'one' }], [{ text: 'two' }], [{ text: 'three' }]);
  await rig.conv.send('go');
  await rig.idle();
  person('notes', 'takes notes');
  await rig.conv.send('again');
  await rig.idle();
  // The same skill's content moves: a `changed` note, once.
  const dir = path.dirname(write(path.join(hostStateDir(), 'skills', 'notes', 'SKILL.md'), doc('takes notes, amended')));
  record(dir);
  await rig.conv.send('once more');
  await rig.idle();
  const notes = rig.conv.rows().filter((m) => m.role === 'bg').map((m) => String(m.content));
  expect(notes).toEqual([
    'The skills list changed — new: notes — takes notes',
    'The skills list changed — changed: notes — takes notes, amended',
  ]);
  expect(rig.conv.api.filter((m) => m.role === 'bg')).toHaveLength(2);
  expect(rig.sent(1).filter((m) => String(m.content).includes('The skills list changed —'))).toHaveLength(1);
  expect(rig.sent(2).filter((m) => String(m.content).includes('The skills list changed —'))).toHaveLength(2);
});

test('a scope that names skills lists those alone, and its change note speaks of the same set', async () => {
  const { model, rig } = rigOf();
  person('notes', 'takes notes');
  person('other', 'other words');
  // The scope names one skill: the index is that skill, never the host's whole list.
  rig.conv.scope = { ...GLOBAL_SCOPE, name: 'lens', preload: ['notes'] };
  model.script([{ text: 'one' }], [{ text: 'two' }], [{ text: 'three' }], [{ text: 'four' }]);
  await rig.conv.send('go');
  await rig.idle();
  expect(systemOf(model.requests[0]!)).toContain('notes — takes notes');
  expect(systemOf(model.requests[0]!)).not.toContain('other — other words');
  // A skill outside the scope recorded later is not the scope's list changing: no note.
  person('extra', 'extra words');
  await rig.conv.send('again');
  await rig.idle();
  expect(rig.sent(1).some((m) => String(m.content).includes('The skills list changed —'))).toBe(false);
  expect(systemOf(model.requests[1]!)).not.toContain('extra — extra words');
  // The skill the scope names changes: a note, naming that skill.
  const dir = path.dirname(write(path.join(hostStateDir(), 'skills', 'notes', 'SKILL.md'), doc('takes notes, amended')));
  record(dir);
  await rig.conv.send('once more');
  await rig.idle();
  const notes = rig.sent(2).filter((m) => String(m.content).includes('The skills list changed —')).map((m) => String(m.content));
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain('The skills list changed — changed: notes — takes notes, amended');
  expect(notes[0]).not.toContain('extra');
  expect(notes[0]).not.toContain('other');
});

test('an automatic compaction re-takes the baseline, so a skill recorded mid-session is in the new list', async () => {
  const WINDOW = 20_000;
  const { model, rig } = rigOf('session', { contextWindow: WINDOW, autoCompact: { threshold: 0.5 } });
  person('base', 'base words');
  const scripted = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    const i = model.requests.length;
    // A skill recorded after the session's first request was built: the frozen list does
    // not have it, and the compaction's new baseline does.
    if (i === 0) person('notes', 'takes notes');
    model.usage = { prompt_tokens: Math.ceil(String(init.body).length / 4), completion_tokens: i === 0 ? Math.ceil(WINDOW * 0.85) : 5 };
    return scripted(url as string, init);
  }) as typeof fetch;
  try {
    model.script(
      [{ text: 'Let me check.', tool: 'datetime', args: {} }],
      [{ text: handoff('AUTO-HANDOFF') }],
      [{ text: 'Done.' }],
    );
    await rig.conv.send('go');
    await rig.until(() => model.requests.length === 3);
    await rig.idle();
    expect(systemOf(model.requests[0]!)).not.toContain('notes — takes notes');
    expect(rig.conv.skillsList!.block).toContain('base — base words');
    expect(rig.conv.skillsList!.block).toContain('notes — takes notes');
    expect(systemOf(model.requests[2]!)).toContain('notes — takes notes');
  } finally { globalThis.fetch = scripted; }
});

test('/compact re-takes the baseline, and a later change is noted from the new one', async () => {
  const { model, rig } = rigOf();
  person('notes', 'takes notes');
  model.script([{ text: 'one' }], [{ text: handoff('HANDED-OFF') }], [{ text: 'two' }]);
  await rig.conv.send('go');
  await rig.idle();
  person('extra', 'extra words');
  rig.conv.compact();
  await rig.until(() => model.requests.length === 2);
  await rig.idle();
  expect(rig.conv.skillsList!.block).toContain('extra — extra words');
  // A change after the compaction is noted from the new baseline.
  person('later', 'later words');
  await rig.conv.send('again');
  await rig.idle();
  expect(systemOf(model.requests[2]!)).toContain('extra — extra words');
  expect(systemOf(model.requests[2]!)).not.toContain('later — later words');
  const note = rig.sent(2).find((m) => String(m.content).includes('The skills list changed —'));
  expect(String(note?.content)).toContain('The skills list changed — new: later — later words');
  expect(String(note?.content)).not.toContain('extra — extra words');
});

test('a scope with skills: none has no list and gets no note', async () => {
  const { model, rig } = rigOf();
  rig.conv.scope = { ...GLOBAL_SCOPE, skills: 'none' };
  person('notes', 'takes notes');
  model.script([{ text: 'one' }], [{ text: 'two' }]);
  await rig.conv.send('go');
  await rig.idle();
  expect(systemOf(model.requests[0]!)).not.toContain(HEAD);
  expect(rig.conv.skillsList).toBeNull();
  person('extra', 'extra words');
  await rig.conv.send('again');
  await rig.idle();
  expect(systemOf(model.requests[1]!)).not.toContain(HEAD);
  expect(rig.conv.skillsList).toBeNull();
  expect(rig.sent(1).filter((m) => String(m.content).includes('The skills list changed'))).toEqual([]);
  expect(rig.conv.rows().filter((m) => m.role === 'bg')).toEqual([]);
});

test('a loaded served skill holds the conversation at ask; /compact releases it, and loading it again holds it again', async () => {
  const served: PluginSkill = {
    id: SERVED_ID, name: 'git-workflow', description: 'git rules',
    path: 'skill://git-workflow/SKILL.md', hash: 'b'.repeat(64), filePaths: ['SKILL.md'],
    read: async () => ({ ok: true, text: 'GIT-BODY' }),
  };
  const model = new ScriptedModel();
  const rig = conversationRig(model, {
    kind: 'session',
    ai: { backgroundFollowUp: false, recall: { enabled: false } },
    guests: (make) => { const p = make('guest', { skills: () => [served] }); p.dir = '/plugins/guest'; return [p]; },
  });
  write(agentTrustPath(), JSON.stringify({ files: { [SERVED_KEY]: served.hash } }));
  model.script(
    [{ tool: 'skill', args: { name: SERVED_ID } }],
    [{ text: 'one' }],
    [{ text: handoff('HANDED-OFF') }],
    [{ tool: 'skill', args: { name: SERVED_ID } }],
    [{ text: 'two' }],
  );
  await rig.conv.send('go');
  await rig.idle();
  expect(rig.conv.autoHeldNow()).toBe(true);
  // /compact replaces the history: the skill's text is gone, the hold with it.
  rig.conv.compact();
  await rig.until(() => !rig.conv.busy && rig.conv.api.length === 0);
  expect(rig.conv.autoHeldNow()).toBe(false);
  // Loading it again holds the conversation again.
  await rig.conv.send('again');
  await rig.idle();
  expect(rig.conv.autoHeldNow()).toBe(true);
});
