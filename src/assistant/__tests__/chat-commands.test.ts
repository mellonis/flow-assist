// The chat's `/pipeline`, `/schedule` and `/triggers`: the names are the chat's own (Tab
// completes them and a plugin's command cannot take them), every line reads to the client
// verb it names, and each answer is the note the person reads back.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { CHAT_COMMAND_DEFS, CHAT_COMMANDS } from '../chat-commands.ts';
import { commandClaims } from '../../loader/command-claims.ts';
import { HOST_CHAT_COMMANDS } from '../../config/commands.ts';
import { pipelineCommand, scheduleCommand, triggersCommand, type PipelineVerbs, type ScheduleVerbs } from '../pipeline-command.ts';
import type { FoundAgent } from '../agent-find.ts';
import type { PipelineDetailReply, PipelineEntry, PipelineRunOptions, RunRow, ScheduleEntryRow, ScheduleSpec, TriggerRow } from '../../server/protocol.ts';
import { closeRigs, conversationRig } from '../../__tests__/helpers/conversation.ts';
import { ScriptedModel } from '../../__tests__/helpers/scripted.ts';
import { createBrain, type Brain } from '../brain.ts';
import { LocalBrainClient } from '../../server/local.ts';
import { hostStateDir } from '../../config/load.ts';
import { schedulesFilePath } from '../schedule-file.ts';
import { agentTrustPath } from '../agent-trust.ts';

const brains: Brain[] = [];
// The person's files a test writes under the host settings directory. Under `bun test`
// that directory is one temp directory for the whole process, so a file left behind is a
// pipeline or an agent file every other test file in the process reads: each written file
// is removed when its test ends.
const written: string[] = [];
beforeEach(() => {
  // No test starts with a settings file, a schedule file or a trust record of another.
  fs.rmSync(path.join(hostStateDir(), 'config.local.json'), { force: true });
  fs.rmSync(schedulesFilePath(), { force: true });
  fs.rmSync(agentTrustPath(), { force: true });
});
afterEach(() => {
  for (const b of brains.splice(0)) b.closeAll('exit');
  closeRigs();
  for (const file of written.splice(0)) fs.rmSync(file, { force: true });
  // The settings file, the schedule file and the trust record leave with the test too:
  // the next test file in the process reads the same host settings directory.
  fs.rmSync(path.join(hostStateDir(), 'config.local.json'), { force: true });
  fs.rmSync(schedulesFilePath(), { force: true });
  fs.rmSync(agentTrustPath(), { force: true });
});

// A brain on the rig's host and the door the chat would drive it through.
function brainOn() {
  const rig = conversationRig(new ScriptedModel());
  const brain = createBrain({
    config: () => rig.config,
    services: () => rig.services as unknown as Record<string, unknown>,
    notify: () => {},
    sessionsDir: () => rig.sessionsDir,
    canAsk: true,
    exitHook: false,
  });
  brains.push(brain);
  return { rig, client: new LocalBrainClient(brain) };
}

// A person's agent file and the pipeline definition that names it, under the host's own
// state directory — the files a schedule's pipeline resolves through. Both files go into
// `written`, so `afterEach` takes them out of the shared state directory.
function pipelineFixtures(pipeline: string, agentName: string): void {
  fs.mkdirSync(path.join(hostStateDir(), 'agents'), { recursive: true });
  fs.mkdirSync(path.join(hostStateDir(), 'pipelines'), { recursive: true });
  const agentFile = path.join(hostStateDir(), 'agents', `${agentName}.md`);
  const pipelineFile = path.join(hostStateDir(), 'pipelines', `${pipeline}.yaml`);
  fs.writeFileSync(agentFile, `---\ndescription: ${agentName}\nauto: reads\nwrites: ask\n---\nDo the work of ${pipeline}.\n`);
  fs.writeFileSync(pipelineFile, `description: ${pipeline}\nagent: ${agentName}\n`);
  written.push(agentFile, pipelineFile);
}

// The pipeline verbs a test answers itself: a verb it did not hand in is a failure, so a
// command that calls one it should not is said here rather than silently answered.
function verbs(over: Partial<PipelineVerbs> = {}): PipelineVerbs {
  return {
    pipelineList: async () => { throw new Error('pipelineList is not asked here'); },
    pipelineDetail: async () => { throw new Error('pipelineDetail is not asked here'); },
    pipelineRun: async () => { throw new Error('pipelineRun is not asked here'); },
    pipelineEnable: async () => { throw new Error('pipelineEnable is not asked here'); },
    pipelineDisable: async () => { throw new Error('pipelineDisable is not asked here'); },
    ...over,
  };
}

const entry: PipelineEntry = {
  name: 'release-notes',
  agent: 'release-writer',
  def: {
    name: 'release-notes',
    description: 'Write the notes for a release',
    agent: 'release-writer',
    args: { version: { type: 'string' }, ticket: { type: 'string', required: false } },
    allow: '*',
    disabled: false,
    origin: { kind: 'person', path: '/me/pipelines/release-notes.yaml' },
  },
};

const agent: FoundAgent = {
  id: 'release-writer',
  name: 'release-writer',
  description: 'writes the release notes',
  params: [{ name: 'version', optional: true }],
  tools: null,
  scope: 'local',
  skills: ['deploy'],
  auto: 'reads',
  model: 'fast',
  writes: 'ask',
  onAsk: [],
  body: 'Write the notes for version {{version}}.',
  path: '/me/agents/release-writer.md',
  source: { kind: 'person' },
  hash: 'h',
};

const schedule: ScheduleEntryRow = {
  id: 'morning-digest', pipeline: 'release-notes', cron: '0 9 * * *', timezone: 'UTC', enabled: true,
  nextAt: '2026-12-31T06:00:00.000Z',
};

const run: RunRow = {
  sourceKey: 'person', dedupeKey: 'person:1', startedAt: '2026-12-30T10:00:00.000Z', endedAt: '2026-12-30T10:02:00.000Z',
  verdict: 'outcome', outcomeStatus: 'done', summary: 'tidied 3 files', deferrals: [], pipeline: 'release-notes', sessionId: 'sess-1',
};

const detail: PipelineDetailReply = { ok: true, entry, agent, schedules: [schedule], runs: [run] };

test('the three commands are in the chat command list and cannot be taken by a plugin', () => {
  expect(CHAT_COMMANDS).toContain('pipeline');
  expect(CHAT_COMMANDS).toContain('schedule');
  expect(CHAT_COMMANDS).toContain('triggers');
  const defs = new Map(CHAT_COMMAND_DEFS.map((d) => [d.name, d]));
  expect(defs.get('pipeline')?.values).toEqual(['list', 'show', 'run', 'status', 'enable', 'disable']);
  expect(defs.get('schedule')?.values).toEqual(['list', 'add', 'pause', 'resume', 'remove']);
  expect(defs.get('triggers')?.values).toEqual(['list', 'pause', 'resume']);
  for (const name of ['pipeline', 'schedule', 'triggers']) expect(defs.get(name)?.description).toBeTruthy();
  // A plugin's chat command of one of these names claims nothing: the chat's own names
  // are seeded into the claim, and the plugin neither keeps the bare name nor clashes.
  const claims = commandClaims(
    ['pipeline', 'schedule', 'triggers'].map((name) => ({ plugin: 'plug', name })),
    [...CHAT_COMMANDS, ...HOST_CHAT_COMMANDS],
  );
  for (const name of ['pipeline', 'schedule', 'triggers']) expect(claims.winners.get(name)).toBe('');
  expect(claims.clashes).toEqual([]);
});

test('/pipeline show prints the detail the daemon read', async () => {
  const asked: Array<{ name: string; project: string | undefined }> = [];
  const client = verbs({
    pipelineDetail: async (name, project) => { asked.push({ name, project }); return detail; },
  });
  const answer = await pipelineCommand(client, 'show release-notes', { project: '/p/here', config: {} });
  expect(asked).toEqual([{ name: 'release-notes', project: '/p/here' }]);
  if (!('note' in answer)) throw new Error(`refused: ${answer.refused}`);
  expect(answer.note.split('\n')).toEqual([
    'release-notes — Write the notes for a release',
    'agent: release-writer · person · [version] · scope local · skills deploy · model fast',
    'args: version (string), ticket (string, optional)',
    'allow: any plugin',
    'state: on',
    'schedules (1):',
    '- morning-digest — 0 9 * * * · release-notes · next 2026-12-31T06:00:00.000Z',
    'runs (1, newest first):',
    '- outcome done «tidied 3 files» · 2026-12-30T10:00:00.000Z · session sess-1',
  ]);

  // `status` is the same read; a name no definition holds is the daemon's refusal.
  const status = await pipelineCommand(verbs({ pipelineDetail: async () => detail }), 'status release-notes', { config: {} });
  expect('note' in status).toBe(true);
  const missing = await pipelineCommand(verbs({ pipelineDetail: async () => ({ refused: 'no pipeline named «gone»' }) }), 'show gone', { config: {} });
  expect(missing).toEqual({ refused: 'no pipeline named «gone»' });
});

test('/pipeline list draws the definitions the daemon read, with their state and the files it could not read', async () => {
  const offInFile = { ...entry, name: 'off-in-file', def: { ...entry.def!, name: 'off-in-file', disabled: true } };
  const broken: PipelineEntry = { name: 'broken-one', broken: 'agent: is required' };
  const reply = {
    ok: true as const,
    rows: [entry, broken, offInFile],
    shadowed: [{ name: 'mine', origin: { kind: 'person' as const, path: '/me/pipelines/mine.yaml' } }],
    errors: [{ path: '/me/pipelines/bad.yaml', message: 'the file could not be read' }],
  };
  const projects: Array<string | undefined> = [];
  const answer = await pipelineCommand(
    verbs({ pipelineList: async (project) => { projects.push(project); return reply; } }),
    'list', { project: '/p/here', config: { pipelines: { disabled: ['release-notes'] } } },
  );
  expect(projects).toEqual(['/p/here']);
  if (!('note' in answer)) throw new Error(`refused: ${answer.refused}`);
  expect(answer.note.split('\n')).toEqual([
    'Pipelines — /pipeline show <name> reads one, /pipeline run <name> starts one:',
    '- /pipeline release-notes — Write the notes for a release · agent release-writer · args version, ticket · off by you',
    '- /pipeline broken-one — broken: agent: is required',
    '- /pipeline off-in-file — Write the notes for a release · agent release-writer · args version, ticket · off in the file',
    '- /pipeline mine — not offered (shadowed by the project\'s pipeline of this name)',
    '',
    '- /me/pipelines/bad.yaml: the file could not be read',
  ]);

  // Nothing found: what makes one, and where.
  const none = await pipelineCommand(verbs({ pipelineList: async () => ({ ok: true as const, rows: [], shadowed: [], errors: [] }) }), '', { project: '/p/here', config: {} });
  if (!('note' in none)) throw new Error(`refused: ${none.refused}`);
  expect(none.note).toContain('no pipelines for /p/here yet');
  expect(none.note).toContain('pipelines/<name>.yaml');
});

test('/pipeline list and show take the off state from the entry the daemon read', async () => {
  // The daemon's read carries which lever turns the pipeline off: a socket TUI holds a
  // copy of the config list that the daemon's write never reached.
  const offEntry: PipelineEntry = { ...entry, off: 'you' };
  const shown = await pipelineCommand(
    verbs({ pipelineDetail: async () => ({ ok: true, entry: offEntry, schedules: [], runs: [] }) }),
    'show release-notes', { config: {} },
  );
  if (!('note' in shown)) throw new Error(`refused: ${shown.refused}`);
  expect(shown.note).toContain('state: off by you');

  const listed = await pipelineCommand(
    verbs({ pipelineList: async () => ({ ok: true, rows: [offEntry], shadowed: [], errors: [] }) }),
    'list', { config: {} },
  );
  if (!('note' in listed)) throw new Error(`refused: ${listed.refused}`);
  expect(listed.note).toContain('- /pipeline release-notes — Write the notes for a release · agent release-writer · args version, ticket · off by you');

  // The entry's mark wins over a config list that disagrees; an entry without one keeps
  // the list as the fallback.
  const overList = await pipelineCommand(
    verbs({ pipelineDetail: async () => ({ ok: true, entry: { ...entry, off: 'file' }, schedules: [], runs: [] }) }),
    'show release-notes', { config: { pipelines: { disabled: ['release-notes'] } } },
  );
  if (!('note' in overList)) throw new Error(`refused: ${overList.refused}`);
  expect(overList.note).toContain('state: off in the file');
  const fallback = await pipelineCommand(
    verbs({ pipelineDetail: async () => ({ ok: true, entry, schedules: [], runs: [] }) }),
    'show release-notes', { config: { pipelines: { disabled: ['release-notes'] } } },
  );
  if (!('note' in fallback)) throw new Error(`refused: ${fallback.refused}`);
  expect(fallback.note).toContain('state: off by you');
});

test('/pipeline run passes the args and the dry-run flag through', async () => {
  const asked: Array<{ name: string; args: Record<string, unknown>; opts: PipelineRunOptions | undefined }> = [];
  const client = verbs({
    pipelineRun: async (name, args, opts) => { asked.push({ name, args, opts }); return { ok: true, sessionId: 'sess-9' }; },
  });
  const answer = await pipelineCommand(client, 'run release-notes version=1.2.3 ticket=ABC-1 --dry-run', { project: '/p/here', config: {} });
  expect(asked).toEqual([{ name: 'release-notes', args: { version: '1.2.3', ticket: 'ABC-1' }, opts: { dryRun: true, project: '/p/here' } }]);
  expect(answer).toEqual({ note: 'pipeline release-notes started as a rehearsal — session sess-9' });

  // A session with no project: the options say nothing of one. A value holding `=` keeps
  // the rest after the first one.
  asked.length = 0;
  await pipelineCommand(client, 'run release-notes version=1.2.3=beta', { config: {} });
  expect(asked).toEqual([{ name: 'release-notes', args: { version: '1.2.3=beta' }, opts: {} }]);

  // `--dry-run` stands anywhere on the line, and a quoted value keeps its space.
  asked.length = 0;
  const dry = await pipelineCommand(client, 'run --dry-run release-notes version="1 2 3"', { config: {} });
  expect(asked).toEqual([{ name: 'release-notes', args: { version: '1 2 3' }, opts: { dryRun: true } }]);
  expect(dry).toEqual({ note: 'pipeline release-notes started as a rehearsal — session sess-9' });

  // The door's refusal is the command's refusal, in the door's own words.
  const refused = await pipelineCommand(
    verbs({ pipelineRun: async () => ({ ok: false, reason: 'cap-reached', message: 'the pipeline lane is full — 1 of 1 runs work now (pipelines.maxConcurrent 1)' }) }),
    'run release-notes', { config: {} },
  );
  expect(refused).toEqual({ refused: 'the pipeline lane is full — 1 of 1 runs work now (pipelines.maxConcurrent 1)' });

  // A word that is not `k=v`, and a flag the command does not take, refuse before any call.
  expect(await pipelineCommand(client, 'run release-notes version', { config: {} }))
    .toEqual({ refused: '/pipeline run: an argument is written k=v (met «version»)' });
  expect(await pipelineCommand(client, 'run release-notes --force', { config: {} }))
    .toEqual({ refused: '/pipeline run: unknown flag "--force" — it takes k=v arguments and --dry-run' });
});

test('/pipeline disable and enable speak the daemon\'s lever, after the definition is found', async () => {
  const asked: Array<{ verb: string; name: string; project: string | undefined }> = [];
  const client = verbs({
    pipelineDetail: async (name, project) => { asked.push({ verb: 'detail', name, project }); return detail; },
    pipelineDisable: async (name, project) => { asked.push({ verb: 'disable', name, project }); return { ok: true }; },
    pipelineEnable: async (name, project) => { asked.push({ verb: 'enable', name, project }); return { ok: true }; },
  });
  const off = await pipelineCommand(client, 'disable release-notes', { project: '/p/here', config: {} });
  expect(off).toEqual({ note: 'pipeline release-notes is off: pipelines.disabled names it' });
  const on = await pipelineCommand(client, 'enable release-notes', { project: '/p/here', config: {} });
  expect(on).toEqual({ note: 'pipeline release-notes is on: pipelines.disabled does not name it' });
  expect(asked).toEqual([
    { verb: 'detail', name: 'release-notes', project: '/p/here' },
    { verb: 'disable', name: 'release-notes', project: '/p/here' },
    { verb: 'detail', name: 'release-notes', project: '/p/here' },
    { verb: 'enable', name: 'release-notes', project: '/p/here' },
  ]);

  // A name no definition carries is the detail's refusal, and nothing is written.
  const missing = await pipelineCommand(
    verbs({ pipelineDetail: async () => ({ refused: 'no pipeline named «gone»' }) }),
    'disable gone', { config: {} },
  );
  expect(missing).toEqual({ refused: 'no pipeline named «gone»' });

  // An enable over a definition that says `disabled: true` claims no more than the list:
  // the file keeps the pipeline off.
  const inFile = await pipelineCommand(
    verbs({
      pipelineDetail: async () => ({ ok: true, entry: { ...entry, def: { ...entry.def!, disabled: true } }, schedules: [], runs: [] }),
      pipelineEnable: async () => ({ ok: true }),
    }),
    'enable release-notes', { config: {} },
  );
  expect(inFile).toEqual({
    note: 'pipeline release-notes is off in the file: pipelines.disabled does not name it, and its definition says disabled: true',
  });
});

test('/schedule pause writes the id into the person list', async () => {
  const { rig, client } = brainOn();
  const answer = await scheduleCommand(client, 'pause morning-digest');
  expect(answer).toEqual({ note: 'schedule morning-digest paused' });
  expect(rig.config.schedules).toEqual({ disabled: ['morning-digest'] });
  // Resume takes it back out; the shared entry file is never touched.
  const back = await scheduleCommand(client, 'resume morning-digest');
  expect(back).toEqual({ note: 'schedule morning-digest resumed' });
  expect(rig.config.schedules).toEqual({ disabled: [] });
});

test('/triggers pause writes paused on the binding, and the listing reads the bindings', async () => {
  const { rig, client } = brainOn();
  rig.config.triggers = { 'release-watcher': { pipelines: ['release-notes'] } };
  const answer = await triggersCommand(client, 'pause release-watcher');
  expect(answer).toEqual({ note: 'trigger release-watcher paused' });
  expect(rig.config.triggers).toEqual({ 'release-watcher': { pipelines: ['release-notes'], paused: true } });
  const rows: TriggerRow[] = await client.triggersList();
  const listed = await triggersCommand(client, 'list');
  if (!('note' in listed)) throw new Error(`refused: ${listed.refused}`);
  expect(rows).toEqual([{ rule: 'release-watcher', pipelines: ['release-notes'], paused: true }]);
  expect(listed.note.split('\n')).toEqual([
    'Triggers — /triggers pause <rule> pauses a binding, /triggers resume <rule> resumes it:',
    '- release-watcher — release-notes · paused',
  ]);
  const back = await triggersCommand(client, 'resume release-watcher');
  expect(back).toEqual({ note: 'trigger release-watcher resumed' });
  expect((rig.config.triggers as Record<string, { paused?: boolean }>)['release-watcher']?.paused).toBe(false);
});

test('/schedule list, add and remove read and write through the daemon', async () => {
  pipelineFixtures('release-notes', 'release-writer');
  const { client } = brainOn();
  const empty = await scheduleCommand(client, 'list');
  expect(empty).toEqual({ note: 'no schedule entries yet — /schedule add <line> <pipeline> adds one' });

  // The words after `add` are the CLI's own: a cron line and a pipeline, with its flags.
  const added = await scheduleCommand(client, 'add --every 1h --id digest-check release-notes');
  if (!('note' in added)) throw new Error(`refused: ${added.refused}`);
  expect(added.note).toBe('schedule digest-check added');
  const listed = await scheduleCommand(client, 'list');
  if (!('note' in listed)) throw new Error(`refused: ${listed.refused}`);
  expect(listed.note).toContain('- digest-check — every 1h · release-notes · ');
  const removed = await scheduleCommand(client, 'remove digest-check');
  expect(removed).toEqual({ note: 'schedule digest-check removed' });

  // A kind flag and no pipeline is refused in the CLI's own words, never a second form.
  const refused = await scheduleCommand(client, 'add --every 1h');
  expect('refused' in refused && refused.refused).toContain('--every');
});

// The chat's `add` reads the CLI's own words: a cron line typed as its five fields is one
// line again, the pipeline after it, and the flags keep their places. The entry the daemon
// is handed is the one the CLI builds.
function scheduleStub(added: ScheduleSpec[] = []): ScheduleVerbs {
  return {
    scheduleList: async () => [],
    scheduleAdd: async (spec) => { added.push(spec); return { ok: true, id: 'made-id' }; },
    schedulePause: async () => ({ ok: true }),
    scheduleResume: async () => ({ ok: true }),
    scheduleRemove: async () => ({ ok: true }),
  };
}

test('/schedule add reads a cron line typed as five words, its flags, and the session\'s project', async () => {
  const added: ScheduleSpec[] = [];
  const client = scheduleStub(added);
  const answer = await scheduleCommand(client, 'add 0 9 * * * release-notes');
  expect(answer).toEqual({ note: 'schedule made-id added' });
  expect(added).toEqual([{ pipeline: 'release-notes', cron: '0 9 * * *', catchUp: 'once', enabled: true, timezone: expect.any(String) }]);
  expect(added[0]?.project).toBeUndefined();

  // A quoted line is one word already; flags ride beside it, and `--arg` splits on the
  // first `=`.
  added.length = 0;
  await scheduleCommand(client, 'add --arg version=1.2.3 --id digest "0 9 * * *" release-notes');
  expect(added).toEqual([{ id: 'digest', pipeline: 'release-notes', cron: '0 9 * * *', args: { version: '1.2.3' }, catchUp: 'once', enabled: true, timezone: expect.any(String) }]);

  // A session with a project: the entry starts in it unless the line names its own.
  added.length = 0;
  await scheduleCommand(client, 'add 0 9 * * * release-notes --dry-run', { project: '/p/here' });
  expect(added).toEqual([{ pipeline: 'release-notes', cron: '0 9 * * *', project: '/p/here', catchUp: 'once', dryRun: true, enabled: true, timezone: expect.any(String) }]);
  added.length = 0;
  await scheduleCommand(client, 'add --at 2026-06-01T09:00:00+03:00 release-notes -p /p/else', { project: '/p/here' });
  expect(added[0]?.project).toBe('/p/else');

  // The builder's refusal is the command's, named as `/schedule add`.
  const bad = await scheduleCommand(client, 'add --every 1h');
  expect('refused' in bad && bad.refused.startsWith('/schedule add: ')).toBe(true);
});
