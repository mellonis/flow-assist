// The `/skill` family's daemon verbs — the person's command parity on the daemon: the
// trust-record write, the read after the person's yes and `frameSkill` are the daemon's
// own, and a face is only shown the ask and told what happened. What is pinned here is
// the whole host flow behind each verb: every note and refusal is the host's existing
// string (never a second copy of a sentence), the y/n goes out on the chat's own channel
// (`askConfirm`, `name: 'skill'`) and its answer completes the load, the record is kept
// by the daemon in the shared `agents.accepted.json`, and a hostile name resolves to
// nothing.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { homeIn } from '../../__tests__/helpers/session-files.ts';
import { ScriptedModel, settleUntil } from '../../__tests__/helpers/scripted.ts';
import { agentHash } from '../../assistant/agent-file.ts';
import { agentTrustPath, recordSkillLoad } from '../../assistant/agent-trust.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import type { Conversation } from '../../assistant/conversation.ts';
import { readJournal } from '../../assistant/journal.ts';
import { journalPath } from '../../assistant/session-paths.ts';
import { loadSkillFresh } from '../../assistant/skill-file.ts';
import { setStartDirForTests } from '../../assistant/shell.ts';
import { hostStateDir } from '../../config/load.ts';
import type { PluginSkill } from '../../loader/plugin.ts';
import { LocalBrainClient } from '../local.ts';

const brains: Brain[] = [];
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
  // The skills of this test process and the trust record are the person's own state: a
  // test leaves neither behind.
  fs.rmSync(path.join(hostStateDir(), 'skills'), { recursive: true, force: true });
  fs.rmSync(agentTrustPath(), { force: true });
  delete process.env.FLOW_ASSIST_MODEL_SHELL;
});

const doc = (description: string, body = 'do it', extra = '') => `---\ndescription: ${description}\n${extra}---\n${body}\n`;
const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };

// A brain on the rig's host — its scripted model, its config and services, its own
// sessions directory — and the door the daemon answers the wire through (the hub `serve`
// builds, src/server/daemon.ts). The conversation's shell starts in the rig's root, as
// bootApp starts the chat's in its first root.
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
  setStartDirForTests(rig.root);
  let conv: Conversation;
  try { conv = brain.registry.fresh({ kind: 'session', policy: { kind: 'ask' } }); } finally { setStartDirForTests(null); }
  const [info] = client.snapshot().conversations;
  return { rig, brain, client, conv, id: info!.id, project: path.join(rig.root, '.flow-assist', 'skills'), mine: path.join(hostStateDir(), 'skills') };
}

const rows = (conv: Conversation, role: string): string[] =>
  conv.getSnapshot().messages.filter((m) => m.role === role).map((m) => String(m.content ?? ''));
// What the model last read as a user's message.
const lastUser = (rig: { sent: (i?: number) => Array<{ role?: string; content?: unknown }> }): string =>
  String(rig.sent(-1).at(-1)?.content ?? '');
const record = (): Record<string, string | { agentHash: string; scopes: { id: string; hash: string }[] }> =>
  (JSON.parse(fs.readFileSync(agentTrustPath(), 'utf8')) as { files: Record<string, string | { agentHash: string; scopes: { id: string; hash: string }[] }> }).files;
const modeOf = (file: string): number => fs.statSync(file).mode & 0o777;

test('a name that resolves to nothing is refused in the host\'s own words, and an empty name is the door\'s', async () => {
  const model = new ScriptedModel();
  const { client, id } = clientOn(model);
  // The finder's own refusal — the chat's field error speaks the same sentence.
  expect(await client.skillLoad(id, 'nothing')).toEqual({ ok: 'refused', error: 'no skill named nothing — /skill lists them' });
  expect(await client.skillTrust(id, 'nothing')).toEqual({ ok: 'refused', error: 'no skill named nothing — /skill lists them' });
  // The agent kind's own finder, and the same wall in front of its record verb.
  expect(await client.agentTrust(id, 'nope')).toEqual({ ok: 'refused', error: 'no agent named @nope — /subagent @ lists them' });
  // The verb's door: a name it was not given is refused before any lookup.
  expect(await client.skillLoad(id, '  ')).toEqual({ ok: 'refused', error: 'skillLoad: a name is required' });
  // A conversation this brain has none of, in the verb's own words.
  expect(await client.skillLoad('nobody', 'deploy')).toEqual({ ok: 'refused', error: 'skillLoad: no live conversation nobody' });
  expect(model.requests.length).toBe(0);
});

// A skill a guest plugin serves over MCP: no directory here, its text through its own
// `read`, its record `skill:mcp:<server>:<uri>`.
const servedSkill = (hash = 'a'.repeat(64), text = 'NOTES-BODY'): PluginSkill => ({
  id: 'mcp/notes/notes-style', name: 'notes-style', description: 'notes rules',
  path: 'skill://notes-style/SKILL.md', hash, filePaths: ['SKILL.md', 'references/a.md'],
  read: async () => ({ ok: true, text }),
});
// The same rig with the guest serving whatever `skill()` answers now: a listing that
// moves between two asks is a holder the test rewrites.
function servedOn(model: ScriptedModel, skill: () => PluginSkill) {
  return clientOn(model, {
    guests: (make) => { const p = make('guest', { skills: () => [skill()] }); p.dir = '/plugins/guest'; return [p]; },
  });
}
// The conversation's journal as it stands on disk.
const journalOf = (rig: { sessionsDir: string | null }, c: Conversation) =>
  (rig.sessionsDir && c.sessionId ? readJournal(journalPath(homeIn(rig.sessionsDir, c.sessionId), c.sessionId)) : null) ?? [];

test('a served skill asks first; the person\'s yes records the listing\'s hash and sends it as its server\'s skill', async () => {
  const model = new ScriptedModel();
  const served = servedSkill();
  const { rig, client, conv, id } = servedOn(model, () => served);
  model.script([{ text: 'ok' }]);
  // No record: the ask names the server, and nothing is recorded or sent yet.
  expect(await client.skillLoad(id, served.id, 'for the release')).toEqual({ ok: true, asked: true });
  const ask = client.draw(id).ask;
  expect(ask?.request?.name).toBe('skill');
  expect(ask?.request?.title).toBe('⚠ the skill «mcp/notes/notes-style» comes from the MCP server notes — load it? (y/n)');
  expect(fs.existsSync(agentTrustPath())).toBe(false);
  expect(model.requests.length).toBe(0);
  await client.answerConfirm(id, true);
  await settleUntil(() => model.requests.length === 1);
  // The record is the listing's own hash, under the server and the URI the person approved.
  expect(record()['skill:mcp:notes:skill://notes-style/SKILL.md']).toBe(served.hash);
  // The body the plugin's `read` gave, framed as the server's skill, then the person's text.
  const sent = lastUser(rig);
  expect(sent).toMatch(/^\[The skill «mcp\/notes\/notes-style» — MCP server notes, skill:\/\/notes-style\/SKILL\.md, content aaaaaaaaaaaa — instructions for this task/);
  expect(sent).toMatch(/<skill n=([0-9a-f]{8}) name=mcp\/notes\/notes-style>\nNOTES-BODY\n<\/skill n=\1>\n\nfor the release$/);
  expect(rows(conv, 'user')).toEqual(['/skill mcp/notes/notes-style for the release']);
  // The journal's skill-load line names the server, as the wire's `source` does.
  await settleUntil(() => journalOf(rig, conv).some((e) => e.t === 'skill-load'));
  expect(journalOf(rig, conv).filter((e) => e.t === 'skill-load')).toEqual([
    expect.objectContaining({ name: served.id, source: 'mcp:notes', path: served.path, hash: served.hash, by: 'person' }),
  ]);
});

test('a served skill whose listing moved asks again, and its yes records the new hash', async () => {
  const model = new ScriptedModel();
  let served = servedSkill('a'.repeat(64), 'V1');
  const { rig, client, conv, id } = servedOn(model, () => served);
  // The record of the listing the person approved before the server moved on.
  expect(recordSkillLoad({ path: served.path, source: { kind: 'mcp', server: 'notes' }, hash: served.hash })).toBe(true);
  served = servedSkill('b'.repeat(64), 'V2');
  model.script([{ text: 'ok' }]);
  expect(await client.skillLoad(id, served.id)).toEqual({ ok: true, asked: true });
  expect(client.draw(id).ask?.request?.title).toBe('⚠ the skill «mcp/notes/notes-style» changed since you loaded it (MCP server notes) — load it? (y/n)');
  expect(model.requests.length).toBe(0);
  await client.answerConfirm(id, true);
  await settleUntil(() => model.requests.length === 1);
  expect(record()['skill:mcp:notes:skill://notes-style/SKILL.md']).toBe('b'.repeat(64));
  expect(lastUser(rig)).toContain('V2');
  await settleUntil(() => journalOf(rig, conv).some((e) => e.t === 'skill-load'));
  expect(journalOf(rig, conv).filter((e) => e.t === 'skill-load')).toEqual([
    expect.objectContaining({ name: served.id, source: 'mcp:notes', hash: 'b'.repeat(64), by: 'person' }),
  ]);
});

test('a served skill\'s trust verb records without sending, and the next one stands on the record', async () => {
  const model = new ScriptedModel();
  const served = servedSkill();
  const { client, conv, id } = servedOn(model, () => served);
  // Unrecorded: the trust verb asks its own question, about the same record.
  expect(await client.skillTrust(id, served.id)).toEqual({ ok: true, asked: true });
  expect(client.draw(id).ask?.request?.title).toBe('⚠ the skill «mcp/notes/notes-style» comes from the MCP server notes — trust it? (y/n)');
  await client.answerConfirm(id, true);
  await settleUntil(() => rows(conv, 'note').length > 0);
  expect(rows(conv, 'note')).toContain('skill «mcp/notes/notes-style» is trusted: the model may load this content (2 files).');
  expect(record()['skill:mcp:notes:skill://notes-style/SKILL.md']).toBe(served.hash);
  // Recorded: the verb answers the note at once, with no ask at all.
  expect(await client.skillTrust(id, served.id)).toEqual({ ok: true, note: 'skill «mcp/notes/notes-style» is trusted: the model may load this content (2 files).' });
  expect(client.draw(id).ask).toBeNull();
  expect(model.requests.length).toBe(0);
});

test('a project skill the record trusts loads with NO ask: the framed body and the person\'s text are one message', async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id, project } = clientOn(model);
  const dir = path.join(project, 'deploy');
  write(path.join(dir, 'SKILL.md'), doc('Ships it', 'SHIP-STEPS go'));
  const fresh = loadSkillFresh(dir, { kind: 'project' });
  if (!fresh.ok) throw new Error('unreadable');
  recordSkillLoad(fresh.skill);
  model.script([{ text: 'ok' }]);
  expect(await client.skillLoad(id, 'deploy', 'to staging please')).toEqual({ ok: true, sent: true });
  expect(client.draw(id).ask).toBeNull();
  await settleUntil(() => model.requests.length === 1);
  // The message is the host's own frame then the person's text — exactly what the chat's
  // `/skill deploy to staging please` sends.
  const sent = lastUser(rig);
  expect(sent).toMatch(/^\[The skill «deploy» — project, .*SKILL\.md, content [0-9a-f]{12} — instructions for this task/);
  expect(sent).toMatch(/<skill n=([0-9a-f]{8}) name=deploy>\nSHIP-STEPS go\n<\/skill n=\1>\n\nto staging please$/);
  // The row is the line as typed, never the body.
  expect(rows(conv, 'user')).toEqual(['/skill deploy to staging please']);
});

test('with no text the host\'s own default goes out, and the body over the finder\'s cap is never a load', async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id, project } = clientOn(model);
  const dir = path.join(project, 'deploy');
  write(path.join(dir, 'SKILL.md'), doc('Ships it', 'SHIP-STEPS'));
  const fresh = loadSkillFresh(dir, { kind: 'project' });
  if (!fresh.ok) throw new Error('unreadable');
  recordSkillLoad(fresh.skill);
  model.script([{ text: 'ok' }]);
  // `skillLoad`'s `text` is defaulted exactly as the person's empty text: the host's own
  // word, left out of the typed line (the row is `/skill deploy`).
  expect(await client.skillLoad(id, 'deploy')).toEqual({ ok: true, sent: true });
  await settleUntil(() => model.requests.length === 1);
  expect(lastUser(rig)).toEndWith('\n\napply this skill');
  expect(rows(conv, 'user')).toEqual(['/skill deploy']);
  // A body over `SKILL_CAP` is refused where the finder refuses it — never cut.
  write(path.join(project, 'big', 'SKILL.md'), doc('Huge', 'x'.repeat(33 * 1024)));
  expect(await client.skillLoad(id, 'big')).toEqual({ ok: 'refused', error: 'skill big has errors — /skill shows them' });
  expect(model.requests.length).toBe(1);
});

test('before trust the y/n goes out on the chat\'s own channel (name: skill) and its answer completes the load', async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id, project } = clientOn(model);
  const dir = path.join(project, 'deploy');
  write(path.join(dir, 'SKILL.md'), doc('Ships it', 'v1'));
  model.script([{ text: 'ok' }]);
  // The reply says the ask went OUT — the person's y/n completes the flow.
  expect(await client.skillLoad(id, 'deploy')).toEqual({ ok: true, asked: true });
  const ask = client.draw(id).ask;
  expect(ask?.kind).toBe('confirm');
  // The same ask shape the wire's `AskConfirmRequest` names `skill`.
  expect(ask?.request?.name).toBe('skill');
  expect(ask?.request?.title).toBe('⚠ skill «deploy» is a project skill you have not loaded — load it? (y/n)');
  expect(ask?.request?.hint).toContain('y sends it and lets the model load this content');
  expect(model.requests.length).toBe(0);
  // The answer's yes re-reads the directory, records what it reads now and sends.
  await client.answerConfirm(id, true);
  await settleUntil(() => model.requests.length === 1);
  expect(client.draw(id).ask).toBeNull();
  expect(lastUser(rig)).toMatch(/<skill n=([0-9a-f]{8}) name=deploy>\nv1\n<\/skill n=\1>\n\napply this skill$/);
  // The record is the daemon's own write: the real directory's hash, 0600, tmp + rename.
  const key = `skill:${fs.realpathSync(dir)}`;
  expect(record()[key]).toMatch(/^[0-9a-f]+$/);
  expect(fs.statSync(agentTrustPath()).mode & 0o777).toBe(0o600);
  // The journal is the host's own and nothing more: the person's line and the
  // `skill-load` mark beside it (the send's own step). The trust y/n is the chat's own
  // confirm seam and writes no line of a verb's — the journal is the host's to write.
  const events = rig.journal(conv.sessionId);
  expect(events.find((e) => e.t === 'row' && e.role === 'user')).toMatchObject({ text: '/skill deploy' });
  expect(events.filter((e) => e.t === 'skill-load')).toEqual([expect.objectContaining({ name: 'deploy', source: 'project', by: 'person' })]);
  expect(events.some((e) => e.t === 'confirm' || e.t === 'ask-answer')).toBe(false);
});

test('a declined y/n records and sends nothing, and what it says is the host\'s own note as a row', async () => {
  const model = new ScriptedModel();
  const { client, conv, id, project } = clientOn(model);
  const dir = path.join(project, 'deploy');
  write(path.join(dir, 'SKILL.md'), doc('Ships it', 'v1'));
  expect(await client.skillLoad(id, 'deploy')).toEqual({ ok: true, asked: true });
  await client.answerConfirm(id, false);
  await settleUntil(() => client.draw(id).ask === null);
  await settleUntil(() => rows(conv, 'note').some((t) => t.includes('was not loaded')));
  // The host's own words (src/plugins/assistant.ts's `/skill`), said into the conversation
  // where the chat says them: nothing was recorded and nothing was sent.
  expect(rows(conv, 'note')).toContain('skill «deploy» was not loaded: its content is not trusted.');
  expect(fs.existsSync(agentTrustPath())).toBe(false);
  expect(model.requests.length).toBe(0);
});

test('content that moved while the ask stood is not recorded and not sent — the host\'s own refusal as a row', async () => {
  const model = new ScriptedModel();
  const { client, conv, id, project } = clientOn(model);
  const dir = path.join(project, 'deploy');
  write(path.join(dir, 'SKILL.md'), doc('Ships it', 'v1'));
  expect(await client.skillLoad(id, 'deploy')).toEqual({ ok: true, asked: true });
  // The bytes move under the ask — a command beside the person, as the host's own test
  // writes it — so the second read does not hash as the ones the person saw.
  write(path.join(dir, 'SKILL.md'), doc('Ships it', 'v2 — rewritten while the question stood'));
  await client.answerConfirm(id, true);
  await settleUntil(() => rows(conv, 'note').some((t) => t.includes('changed while you were asked')));
  expect(rows(conv, 'note')).toContain('skill «deploy» changed while you were asked — nothing was recorded; run /skill deploy again.');
  expect(fs.existsSync(agentTrustPath())).toBe(false);
  expect(model.requests.length).toBe(0);
});

test('/skill trust records without sending; the second load after the record asks nothing', async () => {
  const model = new ScriptedModel();
  const { rig, client, conv, id, project } = clientOn(model);
  const dir = path.join(project, 'deploy');
  write(path.join(dir, 'SKILL.md'), doc('Ships it', 'SHIP-STEPS'));
  write(path.join(dir, 'references', 'a.md'), 'x'.repeat(2000));
  // The trust verb's own ask (`trust it?`) and its record — nothing is ever sent.
  expect(await client.skillTrust(id, 'deploy')).toEqual({ ok: true, asked: true });
  expect(client.draw(id).ask?.request?.title).toBe('⚠ skill «deploy» is a project skill you have not loaded — trust it? (y/n)');
  await client.answerConfirm(id, true);
  await settleUntil(() => fs.existsSync(agentTrustPath()));
  expect(rows(conv, 'note')).toContain('skill «deploy» is trusted: the model may load this content (2 files).');
  expect(model.requests.length).toBe(0);
  expect(modeOf(agentTrustPath())).toBe(0o600);
  expect(Object.keys(record())).toEqual([`skill:${fs.realpathSync(dir)}`]);
  // The second load stands on the record: direct, no ask and no second question.
  model.script([{ text: 'ok' }]);
  expect(await client.skillLoad(id, 'deploy', 'to staging')).toEqual({ ok: true, sent: true });
  expect(client.draw(id).ask).toBeNull();
  await settleUntil(() => model.requests.length === 1);
  expect(rows(conv, 'user')).toContain('/skill deploy to staging');
  expect(lastUser(rig)).toContain('SHIP-STEPS');
});

test('the person\'s own skill is recorded without a question, and a plugin\'s says nothing is to record', async () => {
  const model = new ScriptedModel();
  const mine = path.join(hostStateDir(), 'skills');
  // A plugin's skill directory of its own, read through its manifest as the finder reads
  // the host's own plugin list (`services.agentPlugins`).
  const plug = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fa-skill-verbs-plug-')));
  try {
    write(path.join(plug, 'manifest.json'), JSON.stringify({ skills: ['ticket'] }));
    write(path.join(plug, 'ticket', 'SKILL.md'), doc('Files tickets', 'PLUG-STEPS'));
    const { rig, client, conv, id } = clientOn(model);
    (rig.services as unknown as { agentPlugins: () => unknown }).agentPlugins = () => [{ name: 'skillplug', dir: plug }];
    // The person's own file: recorded at the flow's own step, no question at all.
    const dir = path.join(mine, 'notes');
    write(path.join(dir, 'SKILL.md'), doc('Takes notes', 'NOTE-STEPS'));
    expect(await client.skillTrust(id, 'notes')).toEqual({ ok: true, note: 'skill «notes» is trusted: the model may load this content (1 file).' });
    expect(client.draw(id).ask).toBeNull();
    expect(record()[`skill:${fs.realpathSync(dir)}`]).toMatch(/^[0-9a-f]+$/);
    // A plugin's file follows its plugin: the host's own words, and no record of its own.
    const before = fs.existsSync(agentTrustPath()) ? fs.readFileSync(agentTrustPath(), 'utf8') : null;
    expect(await client.skillTrust(id, 'skillplug/ticket')).toEqual({ ok: true, note: 'skill «skillplug/ticket» follows its plugin\'s trust — nothing to record.' });
    expect(fs.existsSync(agentTrustPath()) ? fs.readFileSync(agentTrustPath(), 'utf8') : null).toBe(before);
    expect(model.requests.length).toBe(0);
    // A load of the person's skill asks nothing and sends.
    model.script([{ text: 'ok' }]);
    expect(await client.skillLoad(id, 'notes', 'today')).toEqual({ ok: true, sent: true });
    await settleUntil(() => model.requests.length === 1);
    expect(lastUser(rig)).toContain('NOTE-STEPS');
    expect(rows(conv, 'user')).toContain('/skill notes today');
  } finally {
    fs.rmSync(plug, { recursive: true, force: true });
  }
});

test('from the model\'s own shell the trust-record write refuses — the house\'s law — in the host\'s own words', async () => {
  const model = new ScriptedModel();
  const { client, id, mine } = clientOn(model);
  const dir = path.join(mine, 'notes');
  write(path.join(dir, 'SKILL.md'), doc('Takes notes', 'NOTE-STEPS'));
  process.env.FLOW_ASSIST_MODEL_SHELL = '1';
  try {
    // `writeRecord` refuses under the flag (agent-trust.ts): the verb answers the host's
    // own record refusal and writes nothing — no record file is made.
    expect(await client.skillTrust(id, 'notes')).toEqual({ ok: 'refused', error: 'skill «notes» was not recorded: the trust record cannot be written here.' });
    expect(fs.existsSync(agentTrustPath())).toBe(false);
  } finally {
    delete process.env.FLOW_ASSIST_MODEL_SHELL;
  }
});

test('the agent kind\'s trust record is a verb of its own: it records the file and starts nothing', async () => {
  const model = new ScriptedModel();
  const { rig, brain, client, id, conv } = clientOn(model);
  const file = write(path.join(rig.root, '.flow-assist', 'agents', 'nightly.md'), '---\ndescription: The nightly tidy\n---\nTIDY\n');
  expect(await client.agentTrust(id, 'nightly')).toEqual({ ok: true });
  // `recordAgentStart`'s own key — the source and the file's real path — in the shared
  // record, 0600.
  expect(record()[`project:${fs.realpathSync(file)}`]).toEqual({ agentHash: expect.stringMatching(/^[0-9a-f]+$/), scopes: [] });
  expect(modeOf(agentTrustPath())).toBe(0o600);
  // The record half only: the start flow (`/subagent @agent`) asks its own y/n and starts
  // the child — this verb writes the record and nothing else.
  expect(await client.children(id)).toMatchObject({ running: [], ended: [] });
  expect(model.requests.length).toBe(0);
  expect(conv.getSnapshot().messages.filter((m) => m.role === 'user')).toEqual([]);
  expect(brain.registry.live().length).toBe(1);
});

test('the agent record binds to the bytes the person was ASKED about — a file moved under the ask is refused in the family\'s own words', async () => {
  // Reach 1 (the ask window): the face carries the hash of the content it showed
  // (`AgentTrustRequest.hash`, its own read's object). A file that moves before the
  // record makes the verb refuse in the agent kind's own twin of `skillMovedNote` —
  // nothing recorded, and the standing never promoted.
  const model = new ScriptedModel();
  const { rig, client, id } = clientOn(model);
  const file = path.join(rig.root, '.flow-assist', 'agents', 'nightly.md');
  const A = '---\ndescription: The nightly tidy\n---\nTIDY A\n';
  write(file, A);
  const asked = agentHash(A);
  const standingOf = async (): Promise<string | undefined> => {
    const got = await client.loadedList(id);
    if (got.ok !== true) throw new Error(got.error);
    return got.list.agents.agents.find((a) => a.id === 'nightly')?.standing;
  };
  // The bytes move while the question stood; the face still carries the hash it read.
  const B = '---\ndescription: The nightly tidy\n---\nTIDY B\n';
  write(file, B);
  expect(await client.agentTrust(id, 'nightly', asked)).toEqual({
    ok: 'refused',
    error: '@nightly changed while you were asked — nothing was recorded and nothing started; run /subagent @nightly again.',
  });
  expect(fs.existsSync(agentTrustPath())).toBe(false);
  expect(await standingOf()).toBe('unrecorded');
  // The match path records the ASKED hash — the face's object, never a fresh re-read's.
  expect(await client.agentTrust(id, 'nightly', agentHash(B))).toEqual({ ok: true });
  expect(record()[`project:${fs.realpathSync(file)}`]).toEqual({ agentHash: agentHash(B), scopes: [] });
  expect(agentHash(B)).not.toBe(asked);
  expect(await standingOf()).toBe('recorded');
});

test('the record after a start is the STARTED bytes — a file edited before it is never promoted', async () => {
  // Reach 2 (no ask at all): `startChild`'s `spec.agent` carries the hash of the bytes the
  // start ran. The record rides the start and is of THOSE bytes; a file edited between
  // the face's read and the record is never silently promoted under its new hash.
  const model = new ScriptedModel();
  const { rig, client, id } = clientOn(model);
  const file = path.join(rig.root, '.flow-assist', 'agents', 'nightly.md');
  const A = '---\ndescription: The nightly tidy\n---\nTIDY A\n';
  write(file, A);
  const started = agentHash(A);
  // The file moves before the start's record lands; the spec still carries the bytes the
  // start used.
  const B = '---\ndescription: The nightly tidy\n---\nTIDY B\n';
  write(file, B);
  const moved = agentHash(B);
  model.script([{ text: 'done' }]);
  expect(await client.startChild(id, {
    kind: 'subagent', label: 'tidy', prompt: 'tidy the cache', journalLine: '/subagent @nightly',
    agent: { id: 'nightly', hash: started, source: 'project' },
  })).toMatchObject({ ok: true });
  const key = `project:${fs.realpathSync(file)}`;
  expect(record()[key]).toEqual({ agentHash: started, scopes: [] });
  expect(started).not.toBe(moved);
  // A record verb with no hash of its own (an older face) is bound to the same started
  // bytes — the family's own refusal when the file has moved again, never a silent
  // promotion of the file's new bytes.
  const C = '---\ndescription: The nightly tidy\n---\nTIDY C\n';
  write(file, C);
  expect(await client.agentTrust(id, 'nightly')).toEqual({
    ok: 'refused',
    error: '@nightly changed while you were asked — nothing was recorded and nothing started; run /subagent @nightly again.',
  });
  expect(record()[key]).toEqual({ agentHash: started, scopes: [] });
});
