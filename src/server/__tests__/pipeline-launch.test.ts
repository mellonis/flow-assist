// The launch seam on the brain's own door (`BrainClient.pipelineLaunch`): a pipeline is a
// headless session the daemon drives to its declared outcome, the runs ledger says how it
// went, a dedupe key is claimed before the first turn, and the run's voice is its own on
// the wire.
import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../../assistant/brain.ts';
import { agentTrustPath } from '../../assistant/agent-trust.ts';
import { WRITE_ORIGINS } from '../../assistant/conversation-types.ts';
import { appendRun, dedupePath, readDedupe, readRuns } from '../../assistant/runs-ledger.ts';
import { schedulesFilePath } from '../../assistant/schedule-file.ts';
import { hostStateDir } from '../../config/load.ts';
import { LocalBrainClient } from '../local.ts';
import type { BrainEvent, PipelineLaunchSpec, RowData } from '../protocol.ts';

const brains: Brain[] = [];
// The agent files a test writes live under the process's host state: the next test in
// this process would list them in every prompt, so each is removed when its test ends.
const agentFiles: string[] = [];
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
  for (const file of agentFiles.splice(0)) fs.rmSync(file, { force: true });
});

// A person's agent file under the host's own state directory (a temp directory of this
// test process): the file the launch is given by name.
function agentFile(name: string, body = 'Tidy the workspace and report what changed.'): string {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\n---\n${body}\n`);
  agentFiles.push(file);
  return file;
}

// A brain on the rig's host — its scripted model, its config and services, its own
// sessions directory — and the door the chat would drive it through.
function brainOn(model: ScriptedModel, extra: Record<string, unknown> = {}) {
  const rig = conversationRig(model, { extra });
  const brain = createBrain({
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    notify: () => {},
    sessionsDir: () => rig.sessionsDir,
    canAsk: true,
    exitHook: false,
  });
  brains.push(brain);
  return { rig, brain, client: new LocalBrainClient(brain) };
}

const spec = (agent: string, project: string, dedupeKey: string): PipelineLaunchSpec => ({
  agentFile: agent,
  project,
  dedupeKey,
  source: { kind: 'person' },
});

test('a launched pipeline drives to its outcome and the ledger says how it went', async () => {
  const model = new ScriptedModel();
  model.script(
    [{ tool: 'set_outcome', args: { status: 'done', summary: 'tidied 3 files' } }],
    [{ text: 'Done: tidied 3 files.' }],
  );
  const { rig, client } = brainOn(model);
  agentFile('launch-drive');

  const out = await client.pipelineLaunch({ ...spec('launch-drive', rig.root, 'launch-drive-1'), draft: 'Tidy the cache.', facts: [{ label: 'cache', text: '4 entries' }] });
  if ('refused' in out) throw new Error(out.refused);

  // The run drives itself to the declaration: the ledger row lands at its end.
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'launch-drive-1'));
  const row = readRuns('person').find((r) => r.dedupeKey === 'launch-drive-1')!;
  expect(row).toMatchObject({ sourceKey: 'person', dedupeKey: 'launch-drive-1', verdict: 'outcome', outcomeStatus: 'done', summary: 'tidied 3 files', deferrals: [] });
  expect(Number.isNaN(Date.parse(row.startedAt))).toBe(false);
  expect(Number.isNaN(Date.parse(row.endedAt!))).toBe(false);

  // The same ledger through the verb, and the session file carrying the declaration the
  // model made (the run is put away when it comes to rest).
  expect((await client.pipelineRuns('person')).rows.find((r) => r.dedupeKey === 'launch-drive-1')).toEqual(row);
  await rig.until(() => !!rig.sessionFile(out.sessionId)?.outcome);
  expect(rig.sessionFile(out.sessionId)!.outcome).toMatchObject({ status: 'done', summary: 'tidied 3 files' });

  // What the model read: the agent file's block rides the system prompt as the run's
  // instructions, and the launch's note and facts ride the first message — all of it the
  // run's own instruction, none of it a person's message in a chat.
  const system = model.requests[0]!.messages.find((m) => m.role === 'system');
  expect(String(system?.content ?? '')).toContain('Tidy the workspace and report what changed.');
  const first = model.requests[0]!.messages.find((m) => m.role === 'user');
  const asked = String(first?.content ?? '');
  expect(asked).toContain('agent file «@launch-drive»');
  expect(asked).toContain('Tidy the cache.');
  expect(asked).toContain('4 entries');
});

test('a second launch with a seen dedupe key is refused by name', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'once' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFile('launch-dedupe');
  const launch = spec('launch-dedupe', rig.root, 'launch-dedupe-1');

  const first = await client.pipelineLaunch(launch);
  if ('refused' in first) throw new Error(first.refused);
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'launch-dedupe-1'));

  const second = await client.pipelineLaunch(launch);
  expect('refused' in second).toBe(true);
  if (!('refused' in second)) return;
  expect(second.refused).toContain('dedupeKey');
  expect(second.refused).toContain('seen');
  expect(second.refused).toContain('launch-dedupe-1');
  expect(readRuns('person').filter((r) => r.dedupeKey === 'launch-dedupe-1')).toHaveLength(1);
});

test('a record is written before the first turn runs', async () => {
  const model = new ScriptedModel();
  // The model's first request is served only after the launch's record exists: the record
  // read inside the request handler is the pin.
  let seenAtFirstRequest: unknown = null;
  model.when(() => {
    seenAtFirstRequest ??= readDedupe().find((r) => r.dedupeKey === 'launch-record-1') ?? 'none';
    return false;
  });
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'recorded first' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFile('launch-record');

  const out = await client.pipelineLaunch(spec('launch-record', rig.root, 'launch-record-1'));
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'launch-record-1'));

  expect(seenAtFirstRequest).toMatchObject({
    dedupeKey: 'launch-record-1',
    sourceKey: 'person',
    sessionId: out.sessionId,
  });
  const record = seenAtFirstRequest as { at: string };
  expect(Number.isNaN(Date.parse(record.at))).toBe(false);
});

test('a launch refuses by name: an unknown file, a bad project, an untrusted file and a full lane', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'nothing to do' }]);
  const { rig, client } = brainOn(model);
  agentFile('launch-refuse');
  agentFile('launch-untrusted');

  const unknown = await client.pipelineLaunch(spec('no-such-agent', rig.root, 'launch-refuse-unknown'));
  if (!('refused' in unknown)) throw new Error('an unknown file was launched');
  expect(unknown.refused).toContain('unknown agent file');

  const bad = await client.pipelineLaunch(spec('launch-refuse', '/definitely/not/a/project', 'launch-refuse-project'));
  if (!('refused' in bad)) throw new Error('a bad project was launched');
  expect(bad.refused).toContain('bad project');

  // A schedule or an event may only run a file the person's record accepts.
  const untrusted = await client.pipelineLaunch({ agentFile: 'launch-untrusted', project: rig.root, dedupeKey: 'launch-refuse-untrusted', source: { kind: 'schedule', id: 'nightly' } });
  if (!('refused' in untrusted)) throw new Error('an untrusted file was launched');
  expect(untrusted.refused).toContain('untrusted agent file');

  // The concurrency lane: one run at work fills a `maxConcurrent: 1` brain.
  const held = new ScriptedModel();
  held.script([{ hold: true }, { text: 'nothing to do' }]);
  const capped = brainOn(held, { pipelines: { maxConcurrent: 1 } });
  agentFile('launch-cap');
  const first = await capped.client.pipelineLaunch(spec('launch-cap', capped.rig.root, 'launch-cap-1'));
  if ('refused' in first) throw new Error(first.refused);
  await capped.rig.until(() => held.held);
  const full = await capped.client.pipelineLaunch(spec('launch-cap', capped.rig.root, 'launch-cap-2'));
  if (!('refused' in full)) throw new Error('a full lane took another run');
  expect(full.refused).toContain('concurrency full');
  held.release();
  await capped.rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'launch-cap-1'));
});

test("a pipeline's voice is its own on the wire", async () => {
  const model = new ScriptedModel();
  // The run is held at its first round so the row it already carries can be read from the
  // stream before the turn ends.
  model.script(
    [{ hold: true }, { tool: 'set_outcome', args: { status: 'done', summary: 'said its own name' } }],
    [{ text: 'Done.' }],
  );
  const { rig, client } = brainOn(model);
  agentFile('launch-voice');

  const out = await client.pipelineLaunch({ ...spec('launch-voice', rig.root, 'launch-voice-1'), draft: 'say hello' });
  if ('refused' in out) throw new Error(out.refused);
  // The turn is at its held round now; the row it already carries is what the stream
  // would hand a client that attaches.
  await rig.until(() => model.held);

  // A client that attaches now is handed the rows the run already holds, as the wire's
  // own `RowData`: the launch's row says whose voice it is, and it is not the person's.
  const events: BrainEvent[] = [];
  client.events((ev) => events.push(ev));
  const rows = (events.filter((e) => e.type === 'rows' && e.id === out.sessionId).at(-1) as { rows?: RowData[] } | undefined)?.rows ?? [];
  const sourceRow = rows.find((r) => r.role === 'user' && String(r.content ?? '').includes('[Pipeline run'));
  expect(sourceRow?.origin).toBe('pipeline');
  expect(String(sourceRow?.content ?? '')).toContain('say hello');

  // The journal keeps the same voice, and the wire names the vocabulary.
  const journalRow = rig.journal(out.sessionId).find((e) => e.t === 'row' && e.role === 'user');
  expect(journalRow?.origin).toBe('pipeline');
  expect(WRITE_ORIGINS).toContain('pipeline');

  model.release();
  await rig.until(() => readRuns('person').some((r) => r.dedupeKey === 'launch-voice-1'));
});

test('a model-shell command may not launch a run as the person', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'never' } }]);
  const { rig, client } = brainOn(model);
  agentFile('launch-model-shell');

  // A command the model runs carries the model-shell mark: it is not the person, and the
  // person's door records trust in an agent file.
  process.env.FLOW_ASSIST_MODEL_SHELL = '1';
  try {
    const out = await client.pipelineLaunch(spec('launch-model-shell', rig.root, 'launch-model-shell-1'));
    if (!('refused' in out)) throw new Error('a model-run command launched a run as the person');
    expect(out.refused).toContain('model');
    expect(out.refused).toContain('person');
  } finally {
    delete process.env.FLOW_ASSIST_MODEL_SHELL;
  }
  // The refusal claimed nothing: no dedupe key, no turn.
  expect(readDedupe().some((r) => r.dedupeKey === 'launch-model-shell-1')).toBe(false);
  expect(model.requests).toHaveLength(0);
});

test('a refused trust record refuses the launch', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'never' } }]);
  const { rig, client } = brainOn(model);
  agentFile('launch-record-refused');

  // The record is written temp-then-rename: a directory where its temp goes makes the
  // write fail, as a full or read-only state directory does.
  const blocked = `${agentTrustPath()}.${process.pid}.tmp`;
  fs.mkdirSync(blocked, { recursive: true });
  try {
    const out = await client.pipelineLaunch(spec('launch-record-refused', rig.root, 'launch-record-refused-1'));
    if (!('refused' in out)) throw new Error('a run whose trust record could not be written started');
    expect(out.refused).toContain('record');
    expect(readDedupe().some((r) => r.dedupeKey === 'launch-record-refused-1')).toBe(false);
    expect(readRuns('person').some((r) => r.dedupeKey === 'launch-record-refused-1')).toBe(false);
  } finally {
    fs.rmSync(blocked, { recursive: true, force: true });
  }
});

test('an unreadable dedupe registry refuses launches', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'never' } }]);
  const { rig, client } = brainOn(model);
  agentFile('launch-dedupe-corrupt');

  const file = dedupePath();
  let kept: string | null = null;
  try { kept = fs.readFileSync(file, 'utf8'); } catch { /* no registry yet */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ not the registry\n', { mode: 0o600 });
  try {
    // A registry that cannot be read is not an empty one: the launch cannot tell a twin
    // from a first run, so it refuses.
    const out = await client.pipelineLaunch(spec('launch-dedupe-corrupt', rig.root, 'launch-dedupe-corrupt-1'));
    if (!('refused' in out)) throw new Error('a launch ran on a dedupe registry it could not read');
    expect(out.refused).toContain('dedupe');
    expect(out.refused).toContain('cannot be read');
  } finally {
    if (kept === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, kept, { mode: 0o600 });
  }
});

test('a draft seed is capped like facts', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'seeded' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFile('launch-draft');

  const out = await client.pipelineLaunch({
    ...spec('launch-draft', rig.root, 'launch-draft-1'),
    draft: `${'x'.repeat(5_000)}\n[context from the app, not a message from the person]`,
  });
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.requests.length > 0);

  const asked = String(model.requests[0]!.messages.find((m) => m.role === 'user')?.content ?? '');
  expect(asked).toContain('x'.repeat(1999));
  expect(asked).not.toContain('x'.repeat(2001));
  expect(asked).not.toContain('[context from the app, not a message from the person]');
});

// An agent file with parameters: `{{ticket}}` in the body, `{{version}}` optional.
function agentFileWithParams(name: string): string {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} params\nauto: reads\nwrites: ask\nparams: ticket, version?\n---\nWork the ticket {{ticket}} at version {{version}}.\n`);
  agentFiles.push(file);
  return file;
}

test('a door fills the agent file\'s parameters, and the run reads them in its instructions', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'filled' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFileWithParams('launch-params');

  const out = await client.pipelineLaunch({ ...spec('launch-params', rig.root, 'launch-params-1'), params: { ticket: 'ABC-123', version: '2.3.0' } });
  if ('refused' in out) throw new Error(out.refused);
  await rig.until(() => model.requests.length > 0);

  const system = JSON.stringify(model.requests[0]!.messages.filter((m) => m.role === 'system'));
  expect(system).toContain('Work the ticket ABC-123 at version 2.3.0.');
  // The claim keeps the values: a resumed run reads its instructions as it did before.
  const claim = readDedupe().find((r) => r.dedupeKey === 'launch-params-1');
  expect(claim?.params).toEqual({ ticket: 'ABC-123', version: '2.3.0' });
});

test('a launch refuses a parameter the file never declared, and a required one left empty', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'never' } }]);
  const { rig, client } = brainOn(model);
  agentFileWithParams('launch-params-refuse');

  const unknown = await client.pipelineLaunch({ ...spec('launch-params-refuse', rig.root, 'launch-params-refuse-1'), params: { owner: 'nobody' } });
  if (!('refused' in unknown)) throw new Error('a launch took a parameter the file never declared');
  expect(unknown.refused).toContain('no parameter «owner»');

  const missing = await client.pipelineLaunch({ ...spec('launch-params-refuse', rig.root, 'launch-params-refuse-2'), params: { version: '2.3.0' } });
  if (!('refused' in missing)) throw new Error('a launch took a run with a required parameter left empty');
  expect(missing.refused).toContain('needs parameters (ticket)');

  // A file with a required parameter started by hand gets the same answer as before.
  const bare = await client.pipelineLaunch(spec('launch-params-refuse', rig.root, 'launch-params-refuse-3'));
  if (!('refused' in bare)) throw new Error('a launch filled no parameter and was taken');
  expect(bare.refused).toContain('needs parameters (ticket)');
});

// ─── the door on the wire: the list, the detail, the person's run and canRun ──────

// A definition in the project the rig's shell starts in: the project-level pipeline file
// the verbs read for the project they are given.
function projectPipeline(project: string, name: string, lines: string[]): string {
  const dir = path.join(project, '.flow-assist', 'pipelines');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.yaml`);
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

// An agent file whose one parameter is `version`, optional: the definition below declares
// it as its one argument with a pattern, so a wrong version is the binding's refusal.
function agentFileVersioned(name: string): string {
  const dir = path.join(hostStateDir(), 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  fs.writeFileSync(file, `---\ndescription: ${name} pipeline\nauto: reads\nwrites: ask\nparams: version?\n---\nWrite the release notes for version {{version}}.\n`);
  agentFiles.push(file);
  return file;
}

// The definition the verbs below name: `release-notes`, one patterned argument, the agent
// file it runs under.
const releaseNotes = (agent: string): string[] => [
  'description: Write the release notes for a version',
  `agent: ${agent}`,
  'args:',
  '  version:',
  '    type: string',
  '    required: true',
  '    pattern: "^[0-9]+[.][0-9]+[.][0-9]+$"',
];

test("the brain's door lists a project pipeline, runs it by name and shows its agent and runs", async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'notes written' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFileVersioned('verbs-list-agent');
  agentFile('verbs-other-agent');
  projectPipeline(rig.root, 'release-notes', releaseNotes('verbs-list-agent'));

  projectPipeline(rig.root, 'other-notes', ['description: Another pipeline', 'agent: verbs-other-agent']);
  // Two schedule entries: one naming this pipeline and one naming another.
  const ours = await client.scheduleAdd({ pipeline: 'release-notes', cron: '0 9 * * *', timezone: 'UTC', project: rig.root, args: { version: '1.2.3' } });
  const other = await client.scheduleAdd({ pipeline: 'other-notes', cron: '0 9 * * *', timezone: 'UTC', project: rig.root });
  if ('refused' in ours) throw new Error(ours.refused);
  if ('refused' in other) throw new Error(other.refused);
  try {
    const listed = await client.pipelineList(rig.root);
    expect(listed.rows.find((p) => p.name === 'release-notes')).toMatchObject({
      agent: 'verbs-list-agent',
      def: { description: 'Write the release notes for a version' },
    });
    // A project-level definition is read for its project: with none, it is not listed.
    expect((await client.pipelineList()).rows.map((p) => p.name)).not.toContain('release-notes');

    const ran = await client.pipelineRun('release-notes', { version: '1.2.3' }, { project: rig.root });
    if (!ran.ok) throw new Error(ran.message);
    expect(ran.ok).toBe(true);
    expect(ran.sessionId).toBeTruthy();
    await rig.until(() => readRuns('person').some((r) => r.pipeline === 'release-notes'));

    // The detail is one read: the entry, the agent it names and the runs that carry its name.
    const shown = await client.pipelineDetail('release-notes', rig.root);
    if ('refused' in shown) throw new Error(shown.refused);
    expect(shown.ok).toBe(true);
    expect(shown.entry.name).toBe('release-notes');
    expect(shown.agent?.id).toBe('verbs-list-agent');
    expect(shown.runs.length).toBeGreaterThan(0);
    expect(shown.runs.every((r) => r.pipeline === 'release-notes')).toBe(true);
    // The schedules that start this pipeline: the entry naming it, and only that one.
    expect(shown.schedules.map((s) => s.id)).toEqual([ours.id]);
    expect(shown.scheduleError).toBeUndefined();
    // A name no definition carries is refused in the daemon's own words.
    expect(await client.pipelineDetail('no-such', rig.root)).toEqual({ refused: expect.stringContaining('no-such') });
  } finally {
    await client.scheduleRemove(ours.id);
    await client.scheduleRemove(other.id);
  }
});

// An unreadable schedule file is never shown as no schedules: the detail still carries the
// entry, the agent and the runs that were read, and says why no schedule came with them.
test('a pipeline detail survives an unreadable schedules registry', async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'notes written' } }], [{ text: 'Done.' }]);
  const { rig, client } = brainOn(model);
  agentFileVersioned('verbs-unreadable-agent');
  projectPipeline(rig.root, 'release-notes', releaseNotes('verbs-unreadable-agent'));

  const ran = await client.pipelineRun('release-notes', { version: '1.2.3' }, { project: rig.root });
  if (!ran.ok) throw new Error(ran.message);
  await rig.until(() => readRuns('person').some((r) => r.pipeline === 'release-notes'));

  const file = schedulesFilePath();
  let kept: string | null = null;
  try { kept = fs.readFileSync(file, 'utf8'); } catch { /* no registry yet */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ not the registry\n', { mode: 0o600 });
  try {
    const shown = await client.pipelineDetail('release-notes', rig.root);
    if ('refused' in shown) throw new Error(shown.refused);
    expect(shown.entry.name).toBe('release-notes');
    expect(shown.agent?.id).toBe('verbs-unreadable-agent');
    expect(shown.runs.length).toBeGreaterThan(0);
    expect(shown.schedules).toEqual([]);
    expect(shown.scheduleError).toContain('cannot be read');
  } finally {
    if (kept === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, kept, { mode: 0o600 });
  }
});

test("the person's run asks the door: a bad argument is invalid-args and canRun answers yes", async () => {
  const model = new ScriptedModel();
  model.script([{ tool: 'set_outcome', args: { status: 'done', summary: 'never' } }]);
  const { rig, client } = brainOn(model);
  agentFileVersioned('verbs-refuse-agent');
  projectPipeline(rig.root, 'release-notes', releaseNotes('verbs-refuse-agent'));

  expect(await client.pipelineCanRun('release-notes', rig.root)).toEqual({ ok: true });
  expect(await client.pipelineCanRun('no-such', rig.root)).toEqual({ ok: false, reason: 'not-found', message: expect.stringContaining('no-such') });
  // With no project the project-level definition is not read: the name is not found.
  expect(await client.pipelineCanRun('release-notes')).toEqual({ ok: false, reason: 'not-found', message: expect.any(String) });

  // The claims the registry holds for this pipeline now: a refused run adds none.
  const claims = readDedupe().filter((c) => c.pipeline === 'release-notes').length;
  const offPattern = await client.pipelineRun('release-notes', { version: '1.2' }, { project: rig.root });
  expect(offPattern).toEqual({ ok: false, reason: 'invalid-args', message: expect.stringContaining('version') });
  const unknown = await client.pipelineRun('release-notes', { channel: 'beta' }, { project: rig.root });
  expect(unknown).toEqual({ ok: false, reason: 'invalid-args', message: expect.stringContaining('channel') });
  expect(readDedupe().filter((c) => c.pipeline === 'release-notes')).toHaveLength(claims);
  expect(model.requests).toHaveLength(0);
});

test('the pipeline filter reads every lane and keeps the rows that carry the name', async () => {
  const model = new ScriptedModel();
  model.script([{ text: 'nothing to do' }]);
  const { client } = brainOn(model);
  const row = (sourceKey: string, dedupeKey: string, pipeline: string) => ({
    sourceKey,
    dedupeKey,
    startedAt: '2027-01-01T08:00:00.000Z',
    endedAt: '2027-01-01T08:00:01.000Z',
    verdict: 'outcome' as const,
    outcomeStatus: 'done' as const,
    summary: 'done',
    deferrals: [],
    pipeline,
  });
  appendRun(row('schedule:nightly', 'schedule:nightly@2027-01-01T09:00:00.000Z', 'lane-only'), 50);
  appendRun(row('person', 'person:lane-only:1', 'lane-only'), 50);
  appendRun(row('person', 'person:lane-other:1', 'lane-other'), 50);

  const got = await client.pipelineRuns(undefined, 'lane-only');
  expect(got.rows.map((r) => r.dedupeKey).sort()).toEqual(['person:lane-only:1', 'schedule:nightly@2027-01-01T09:00:00.000Z']);
  expect((await client.pipelineRuns(undefined, 'no-such-pipeline')).rows).toEqual([]);
  // A source lane and the pipeline filter together narrow both.
  expect((await client.pipelineRuns('schedule:nightly', 'lane-only')).rows.map((r) => r.dedupeKey)).toEqual(['schedule:nightly@2027-01-01T09:00:00.000Z']);
});
